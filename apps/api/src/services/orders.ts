// Orders: preview -> confirmation -> place, tracking, cancellation, simulator.
//
// SECURITY MODEL for place_order (nothing here trusts the AI agent):
//   * A confirmation id is a 256-bit random secret; only its sha256 is stored.
//   * It is bound to: user, cart, exact cart fingerprint (restaurant + dish:qty + total), expiry.
//   * place_order re-validates EVERYTHING (diet, allergens, availability, closed
//     restaurant, prices) against the current DB state, inside one transaction,
//     then consumes the confirmation with an atomic conditional UPDATE (single use,
//     race-safe) and creates the order. Any cart mutation has already invalidated it.

import { randomBytes } from "node:crypto";
import { z } from "zod";
import { config } from "../config.js";
import { getPrisma, TX_OPTIONS } from "../db.js";
import { AppError } from "../errors.js";
import { cartFingerprint, randomSecret, sha256 } from "../domain/crypto.js";
import { etaMinutes } from "../domain/eta.js";
import { assessOut, assessTotals, computeTotals, effectiveLimit, HIGH_VALUE_THRESHOLD, maxItemPrice, totalsOut } from "../domain/pricing.js";
import type { OrderStatus } from "../generated/prisma/client.js";
import { parseOrThrow, type AuthUser } from "./auth.js";
import { bumpCart, loadCart, validateCartItems, type CartProblem } from "./cart.js";
import { deliveryPointFor } from "./profile.js";

const LIFECYCLE: OrderStatus[] = ["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"];
/** Cancellation rule: only before the kitchen starts cooking. */
const CANCELLABLE: OrderStatus[] = ["PLACED", "ACCEPTED"];

function problemError(problems: CartProblem[]): AppError {
  const pick = (c: string) => problems.find((p) => p.code === c);
  const first = pick("CART_EMPTY") ?? pick("GUARDRAIL_VIOLATION") ?? pick("RESTAURANT_CLOSED") ?? problems[0]!;
  const code = (["CART_EMPTY", "GUARDRAIL_VIOLATION", "RESTAURANT_CLOSED"].includes(first.code) ? first.code : "CART_INVALID") as "CART_EMPTY" | "GUARDRAIL_VIOLATION" | "RESTAURANT_CLOSED" | "CART_INVALID";
  return new AppError(code, problems.map((p) => p.message).join("; "), { problems });
}

// ------------------------------------------------------------------ preview

export const PreviewInput = z.object({
  // The customer's own limit for this order (grand total). A cart above it gets NO confirmation id.
  max_total: z.number().positive().max(1_000_000).optional(),
  allow_over_budget: z.boolean().default(false), // only after the customer agreed to exceed their limit
});

export async function previewOrder(user: AuthUser, raw: unknown = {}) {
  const input = parseOrThrow(PreviewInput, raw ?? {});
  const prisma = getPrisma();
  return prisma.$transaction(async (tx) => {
    const { cart, items, restaurant } = await loadCart(tx, user);
    const problems = validateCartItems(user, restaurant, items);
    if (problems.length) throw problemError(problems);
    const r = restaurant!;

    const totals = computeTotals(items.reduce((s, i) => s + i.dish.price * i.quantity, 0));
    if (input.max_total !== undefined && totals.total > input.max_total && !input.allow_over_budget) {
      throw new AppError("BUDGET_EXCEEDED", `The order total is ₹${totals.total} (items + delivery + GST), over the customer's limit of ₹${input.max_total}. Swap to cheaper dishes (about ₹${maxItemPrice(input.max_total)} of food or less), or ask the customer before exceeding it. No preview was created.`, { total: totals.total, limit: input.max_total, over_by: totals.total - input.max_total, max_item_price: maxItemPrice(input.max_total) });
    }
    // The STRICTER of the profile budget and the customer's stated limit decides whether an over-budget acknowledgement
    // is required (stored on the confirmation, so place_order enforces it even though it never sees the stated limit).
    const eff = effectiveLimit(user.defaultBudget, input.max_total);
    const assess = assessTotals(totals.total, eff.limit);
    const point = await deliveryPointFor(user, r.city);
    const eta = etaMinutes(items.map((i) => i.dish.prepMinutes), r, point);

    // A newer preview supersedes older ones: only one live confirmation per cart.
    await tx.orderConfirmation.updateMany({ where: { cartId: cart.id, consumedAt: null, invalidatedAt: null }, data: { invalidatedAt: new Date() } });

    const confirmationId = randomSecret("cnf");
    const expiresAt = new Date(Date.now() + config.confirmationTtlSeconds * 1000);
    await tx.orderConfirmation.create({
      data: {
        idHash: sha256(confirmationId), userId: user.id, cartId: cart.id,
        cartFingerprint: cartFingerprint(r.id, items, totals.total), total: totals.total,
        requiresHighValueAck: assess.highValue, requiresOverBudgetAck: assess.overBudget, expiresAt,
      },
    });

    const warnings: string[] = [];
    if (assess.highValue) warnings.push(`Order total ₹${totals.total} is above ₹${HIGH_VALUE_THRESHOLD}. Ask the user to explicitly confirm this high-value order again, then pass acknowledge_high_value=true.`);
    if (assess.overBudget) warnings.push(`Order total is ₹${assess.overBy} over the ₹${assess.budget} budget. Get explicit consent, then pass acknowledge_over_budget=true.`);

    return {
      confirmation_id: confirmationId,
      expires_at: expiresAt.toISOString(),
      expires_in_seconds: config.confirmationTtlSeconds,
      restaurant: { id: r.id, name: r.name, city: r.city },
      items: items.map((i) => ({ dish_id: i.dishId, name: i.dish.name, unit_price: i.dish.price, quantity: i.quantity, line_total: i.dish.price * i.quantity })),
      totals: totalsOut(totals),
      eta_minutes: eta,
      delivery_address: point.line1,
      requires_high_value_ack: assess.highValue,
      requires_over_budget_ack: assess.overBudget,
      budget: assessOut(assess, eff.source),
      warnings,
      next_step: "Show this preview to the user and wait for their explicit confirmation before calling place_order with confirmation_id.",
    };
  }, TX_OPTIONS);
}

// ------------------------------------------------------------------ place

export const PlaceOrderInput = z.object({
  confirmation_id: z.string().trim().min(1),
  acknowledge_high_value: z.boolean().default(false),
  acknowledge_over_budget: z.boolean().default(false),
});

export async function placeOrder(user: AuthUser, raw: unknown) {
  const a = parseOrThrow(PlaceOrderInput, raw);
  const prisma = getPrisma();
  const idHash = sha256(a.confirmation_id);

  // Errors that must PERSIST an invalidation are returned (tx commits), then thrown.
  const result = await prisma.$transaction(async (tx) => {
    const now = new Date();
    const c = await tx.orderConfirmation.findUnique({ where: { idHash } });
    // Unknown id and someone-else's id are indistinguishable (no oracle across users).
    if (!c || c.userId !== user.id) return { err: new AppError("CONFIRMATION_INVALID", "Invalid confirmation id. Call preview_order first.") };
    if (c.consumedAt) return { err: new AppError("CONFIRMATION_USED", "This confirmation was already used.") };
    if (c.invalidatedAt) return { err: new AppError("CONFIRMATION_STALE", "The cart changed after the preview. Call preview_order again and re-confirm with the user.") };
    if (c.expiresAt <= now) return { err: new AppError("CONFIRMATION_EXPIRED", "Confirmation expired. Call preview_order again and re-confirm with the user.") };

    const kill = () => tx.orderConfirmation.update({ where: { id: c.id }, data: { invalidatedAt: now } });
    const { cart, items, restaurant } = await loadCart(tx, user);
    if (cart.id !== c.cartId) { await kill(); return { err: new AppError("CONFIRMATION_INVALID", "Confirmation does not belong to your current cart.") }; }

    // AUTHORITATIVE final validation: diet, allergens, availability, open restaurant.
    const problems = validateCartItems(user, restaurant, items, now);
    if (problems.length) { await kill(); return { err: problemError(problems) }; }
    const r = restaurant!;

    const totals = computeTotals(items.reduce((s, i) => s + i.dish.price * i.quantity, 0));
    if (cartFingerprint(r.id, items, totals.total) !== c.cartFingerprint) {
      await kill();
      return { err: new AppError("CONFIRMATION_STALE", "Cart contents or prices changed since the preview. Preview again.") };
    }

    // Extra acknowledgements are re-derived from CURRENT state, not just stored flags.
    const assess = assessTotals(totals.total, user.defaultBudget);
    if ((assess.highValue || c.requiresHighValueAck) && !a.acknowledge_high_value) {
      return { err: new AppError("ACKNOWLEDGEMENT_REQUIRED", `Orders above ₹${HIGH_VALUE_THRESHOLD} need explicit extra confirmation. Ask the user, then retry with acknowledge_high_value=true.`, { required: "acknowledge_high_value", total: totals.total }) };
    }
    if ((assess.overBudget || c.requiresOverBudgetAck) && !a.acknowledge_over_budget) {
      return { err: new AppError("ACKNOWLEDGEMENT_REQUIRED", `Total ₹${totals.total} exceeds the ${assess.overBudget ? `₹${assess.budget} budget` : "limit the customer set for this order"}. Ask the user, then retry with acknowledge_over_budget=true.`, { required: "acknowledge_over_budget", total: totals.total, budget: assess.budget }) };
    }

    // Single-use, race-safe: only one concurrent caller can flip consumedAt.
    const consumed = await tx.orderConfirmation.updateMany({ where: { id: c.id, consumedAt: null, invalidatedAt: null }, data: { consumedAt: now } });
    if (consumed.count !== 1) return { err: new AppError("CONFIRMATION_USED", "This confirmation was already used.") };

    const point = await deliveryPointFor(user, r.city);
    const order = await tx.order.create({
      data: {
        id: `TW-${randomBytes(5).toString("hex").toUpperCase()}`,
        userId: user.id, restaurantId: r.id, status: "PLACED",
        subtotal: totals.subtotal, deliveryFee: totals.deliveryFee, tax: totals.tax, total: totals.total,
        etaMinutes: etaMinutes(items.map((i) => i.dish.prepMinutes), r, point),
        addressLine: point.line1, addressCity: point.city, addressLat: point.lat, addressLng: point.lng,
        items: { create: items.map((i) => ({ dishId: i.dishId, name: i.dish.name, unitPrice: i.dish.price, quantity: i.quantity })) },
        events: { create: [{ status: "PLACED", at: now }] },
      },
    });
    await tx.cartItem.deleteMany({ where: { cartId: cart.id } });
    await tx.cart.update({ where: { id: cart.id }, data: { restaurantId: null, version: { increment: 1 } } });
    return { orderId: order.id };
  }, TX_OPTIONS);

  if ("err" in result && result.err) throw result.err;
  return trackOrder(user, (result as { orderId: string }).orderId);
}

// ------------------------------------------------------------------ tracking / cancel / list

const STEP_MS = () => config.simStepSeconds * 1000;

/**
 * Lazy lifecycle simulation: derive how far an order should have progressed from
 * elapsed time and persist any missing steps (with their deterministic timestamps).
 * Works even if the server slept (Render free tier) since it doesn't rely on timers.
 */
export async function syncOrder(orderId: string, now = new Date()): Promise<void> {
  if (STEP_MS() <= 0) return;
  const prisma = getPrisma();
  const o = await prisma.order.findUnique({ where: { id: orderId } });
  if (!o || o.status === "CANCELLED" || o.status === "DELIVERED") return;
  const target = Math.min(LIFECYCLE.length - 1, Math.floor((now.getTime() - o.placedAt.getTime()) / STEP_MS()));
  for (let i = LIFECYCLE.indexOf(o.status) + 1; i <= target; i++) {
    const moved = await prisma.order.updateMany({ where: { id: o.id, status: LIFECYCLE[i - 1]! }, data: { status: LIFECYCLE[i]! } });
    if (moved.count === 1) {
      await prisma.orderEvent.create({ data: { orderId: o.id, status: LIFECYCLE[i]!, at: new Date(o.placedAt.getTime() + i * STEP_MS()) } });
    }
  }
}

export async function tickSimulator(): Promise<number> {
  const open = await getPrisma().order.findMany({ where: { status: { in: ["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY"] } }, select: { id: true } });
  for (const o of open) await syncOrder(o.id);
  return open.length;
}

export function startSimulator(): NodeJS.Timeout | null {
  if (STEP_MS() <= 0) return null;
  const t = setInterval(() => tickSimulator().catch((e) => console.error("simulator", e)), Math.min(5000, STEP_MS()));
  t.unref();
  return t;
}

async function findOwnedOrder(user: AuthUser, orderId: string) {
  // userId in WHERE: another user's order id is simply "not found".
  const o = await getPrisma().order.findFirst({
    where: { id: orderId.trim().toUpperCase(), userId: user.id },
    include: { items: true, events: { orderBy: { at: "asc" } }, restaurant: true },
  });
  if (!o) throw new AppError("NOT_FOUND", `Order ${orderId} not found`);
  return o;
}

export async function trackOrder(user: AuthUser, orderId: string) {
  await findOwnedOrder(user, orderId);
  await syncOrder(orderId.trim().toUpperCase());
  const o = await findOwnedOrder(user, orderId);
  const reached = new Map(o.events.map((e) => [e.status, e.at]));
  const elapsedMin = Math.floor((Date.now() - o.placedAt.getTime()) / 60000);
  return {
    order_id: o.id,
    status: o.status,
    restaurant: { id: o.restaurant.id, name: o.restaurant.name },
    items: o.items.map((i) => ({ dish_id: i.dishId, name: i.name, unit_price: i.unitPrice, quantity: i.quantity })),
    totals: { subtotal: o.subtotal, delivery_fee: o.deliveryFee, tax: o.tax, total: o.total },
    delivery_address: o.addressLine,
    placed_at: o.placedAt.toISOString(),
    eta_minutes: o.etaMinutes,
    eta_remaining_minutes: o.status === "DELIVERED" || o.status === "CANCELLED" ? 0 : Math.max(0, o.etaMinutes - elapsedMin),
    cancellable: CANCELLABLE.includes(o.status),
    cancel_reason: o.cancelReason,
    timeline: LIFECYCLE.map((s) => ({ status: s, reached_at: reached.get(s)?.toISOString() ?? null })),
    ...(o.status === "CANCELLED" ? { cancelled_at: reached.get("CANCELLED")?.toISOString() ?? null } : {}),
  };
}

export async function cancelOrder(user: AuthUser, orderId: string, reason?: string) {
  const id = orderId.trim().toUpperCase();
  await findOwnedOrder(user, id);
  await syncOrder(id); // account for simulated progress before deciding
  const prisma = getPrisma();
  const changed = await prisma.order.updateMany({
    where: { id, userId: user.id, status: { in: CANCELLABLE } }, // atomic rule check
    data: { status: "CANCELLED", cancelReason: reason?.slice(0, 200) ?? "Cancelled by customer" },
  });
  if (changed.count !== 1) {
    const o = await findOwnedOrder(user, id);
    throw new AppError("ORDER_NOT_CANCELLABLE",
      o.status === "CANCELLED" ? "Order is already cancelled." : `Order is ${o.status} and can no longer be cancelled (allowed only while PLACED or ACCEPTED).`,
      { status: o.status });
  }
  await prisma.orderEvent.create({ data: { orderId: id, status: "CANCELLED", note: reason?.slice(0, 200) } });
  return trackOrder(user, id);
}

export async function listOrders(user: AuthUser, opts: { activeOnly?: boolean } = {}) {
  const prisma = getPrisma();
  const mine = await prisma.order.findMany({ where: { userId: user.id }, select: { id: true } });
  for (const o of mine) await syncOrder(o.id);
  const rows = await prisma.order.findMany({
    where: { userId: user.id, ...(opts.activeOnly && { status: { notIn: ["DELIVERED", "CANCELLED"] } }) },
    orderBy: { placedAt: "desc" }, include: { restaurant: true, items: true }, take: 100,
  });
  return rows.map((o) => ({
    order_id: o.id, status: o.status, restaurant: o.restaurant.name, total: o.total,
    placed_at: o.placedAt.toISOString(), item_summary: o.items.map((i) => `${i.quantity}× ${i.name}`).join(", "),
  }));
}
