// Cart rules. Isolation: every query is keyed by user.id (one cart per user,
// Cart.userId is unique) so there is no cart id a caller could substitute.
// Invalidation: EVERY mutation calls bumpCart(), which bumps Cart.version and
// kills any outstanding order confirmation for that cart.

import { z } from "zod";
import { config } from "../config.js";
import { getPrisma, TX_OPTIONS } from "../db.js";
import { AppError } from "../errors.js";
import { checkDish } from "../domain/eligibility.js";
import { restaurantOpenState } from "../domain/hours.js";
import { assessOut, assessTotals, computeTotals, DELIVERY_FEE, effectiveLimit, maxItemPrice, totalsOut } from "../domain/pricing.js";
import type { Prisma, PrismaClient } from "../generated/prisma/client.js";
import { parseOrThrow, type AuthUser } from "./auth.js";

export type Db = PrismaClient | Prisma.TransactionClient;
export const MAX_LINE_QTY = 50;

export async function bumpCart(db: Db, userId: string): Promise<void> {
  const cart = await db.cart.findUnique({ where: { userId } });
  if (!cart) return;
  await db.cart.update({ where: { id: cart.id }, data: { version: { increment: 1 } } });
  await db.orderConfirmation.updateMany({
    where: { cartId: cart.id, consumedAt: null, invalidatedAt: null },
    data: { invalidatedAt: new Date() },
  });
}

export async function getOrCreateCart(db: Db, userId: string) {
  return db.cart.upsert({ where: { userId }, create: { userId }, update: {} });
}

export interface CartProblem { dish_id: string | null; code: string; message: string }

type ItemWithDish = Prisma.CartItemGetPayload<{ include: { dish: true } }>;
type RestaurantRow = Prisma.RestaurantGetPayload<object>;

/**
 * Full re-validation of cart contents against the user's CURRENT profile and
 * the CURRENT catalogue. Used by view_cart, preview_order and (authoritatively)
 * place_order. Returns every problem found; empty array = safe to order.
 */
export function validateCartItems(user: AuthUser, restaurant: RestaurantRow | null, items: ItemWithDish[], now = new Date()): CartProblem[] {
  const problems: CartProblem[] = [];
  if (items.length === 0) return [{ dish_id: null, code: "CART_EMPTY", message: "Cart is empty" }];
  if (!restaurant) return [{ dish_id: null, code: "CART_INVALID", message: "Cart has no restaurant" }];
  const open = restaurantOpenState(restaurant, now, config.enforceOpenHours);
  if (!open.open) problems.push({ dish_id: null, code: "RESTAURANT_CLOSED", message: `${restaurant.name} is closed and cannot accept orders` });
  for (const it of items) {
    if (it.dish.restaurantId !== restaurant.id) problems.push({ dish_id: it.dishId, code: "CART_INVALID", message: `${it.dish.name} is from a different restaurant` });
    if (!it.dish.available) problems.push({ dish_id: it.dishId, code: "UNAVAILABLE", message: `${it.dish.name} is currently unavailable` });
    if (it.quantity < 1 || it.quantity > MAX_LINE_QTY) problems.push({ dish_id: it.dishId, code: "INVALID_QUANTITY", message: `Invalid quantity for ${it.dish.name}` });
    const e = checkDish(it.dish, user);
    if (!e.ok) problems.push({ dish_id: it.dishId, code: "GUARDRAIL_VIOLATION", message: e.reason! });
  }
  return problems;
}

export async function loadCart(db: Db, user: AuthUser) {
  const cart = await getOrCreateCart(db, user.id);
  const items = await db.cartItem.findMany({ where: { cartId: cart.id }, include: { dish: true }, orderBy: { id: "asc" } });
  const restaurant = cart.restaurantId ? await db.restaurant.findUnique({ where: { id: cart.restaurantId } }) : null;
  return { cart, items, restaurant };
}

/** `statedLimit`: the limit the customer stated in the conversation (optional). It can only tighten the profile budget. */
export async function viewCart(user: AuthUser, db: Db = getPrisma(), statedLimit?: number | null) {
  const { cart, items, restaurant } = await loadCart(db, user);
  const subtotal = items.reduce((s, i) => s + i.dish.price * i.quantity, 0);
  const totals = computeTotals(subtotal);
  return {
    cart_id: cart.id,
    version: cart.version,
    restaurant: restaurant ? { id: restaurant.id, name: restaurant.name, city: restaurant.city } : null,
    items: items.map((i) => ({
      dish_id: i.dishId, name: i.dish.name, unit_price: i.dish.price, quantity: i.quantity,
      line_total: i.dish.price * i.quantity, veg_type: i.dish.vegType, spice_level: i.dish.spiceLevel,
      prep_minutes: i.dish.prepMinutes,
    })),
    item_count: items.reduce((n, i) => n + i.quantity, 0),
    totals: totalsOut(totals),
    budget: (() => { const e = effectiveLimit(user.defaultBudget, statedLimit); return assessOut(assessTotals(totals.total, e.limit), e.source); })(),
    // Empty cart is not a "problem" for viewing, only for ordering.
    problems: items.length === 0 ? [] : validateCartItems(user, restaurant, items),
  };
}

export const AddToCartInput = z.object({
  dish_id: z.string().trim().min(1),
  quantity: z.number().int().min(0).max(MAX_LINE_QTY).default(1),
  mode: z.enum(["add", "set"]).default("add"), // add: +quantity   set: exactly quantity (0 removes)
  allow_over_budget: z.boolean().default(false), // explicit user consent to exceed budget
  replace_cart: z.boolean().default(false), // explicit consent to drop items from another restaurant
  // The customer's own spending limit for THIS order, stated in the conversation ("under 300").
  // Compared against the grand total (items + delivery + GST). Enforced here, not by the model.
  max_total: z.number().positive().max(1_000_000).optional(),
});

export async function addToCart(user: AuthUser, raw: unknown) {
  const a = parseOrThrow(AddToCartInput, raw);
  const prisma = getPrisma();
  const dish = await prisma.dish.findUnique({ where: { id: a.dish_id.toUpperCase() }, include: { restaurant: true } });
  if (!dish) throw new AppError("NOT_FOUND", `Dish ${a.dish_id} not found`);

  return prisma.$transaction(async (tx) => {
    const cart = await getOrCreateCart(tx, user.id);
    const current = await tx.cartItem.findMany({ where: { cartId: cart.id }, include: { dish: true } });
    const existing = current.find((i) => i.dishId === dish.id);
    const newQty = a.mode === "add" ? (existing?.quantity ?? 0) + a.quantity : a.quantity;

    // Removal never needs guardrails.
    if (newQty === 0) {
      if (existing) await tx.cartItem.delete({ where: { id: existing.id } });
      if (current.length <= 1) await tx.cart.update({ where: { id: cart.id }, data: { restaurantId: null } });
      await bumpCart(tx, user.id);
      return viewCart(user, tx, a.max_total); // the response must keep reporting the stricter (stated) limit
    }
    if (newQty > MAX_LINE_QTY) throw new AppError("INVALID_INPUT", `Maximum ${MAX_LINE_QTY} of one dish per order`);

    // ---- guardrails (same functions that run again at preview and place) ----
    if (!dish.available) throw new AppError("CART_INVALID", `${dish.name} is currently unavailable`, { dish_id: dish.id });
    const open = restaurantOpenState(dish.restaurant, new Date(), config.enforceOpenHours);
    if (!open.open) throw new AppError("RESTAURANT_CLOSED", `${dish.restaurant.name} is closed and cannot accept orders`, { restaurant_id: dish.restaurantId });
    const e = checkDish(dish, user);
    if (!e.ok) throw new AppError("GUARDRAIL_VIOLATION", e.reason!, { dish_id: dish.id, violations: e.violations });

    // ---- single-restaurant cart ----
    let others = current.filter((i) => i.dishId !== dish.id);
    if (cart.restaurantId && cart.restaurantId !== dish.restaurantId && current.length > 0) {
      if (!a.replace_cart) {
        throw new AppError("CART_RESTAURANT_CONFLICT", "Your cart has items from another restaurant. Clear it or set replace_cart=true.", { cart_restaurant_id: cart.restaurantId });
      }
      await tx.cartItem.deleteMany({ where: { cartId: cart.id } });
      others = [];
    }

    // ---- budget: block silently exceeding it; user must explicitly consent ----
    const subtotal = others.reduce((s, i) => s + i.dish.price * i.quantity, 0) + dish.price * newQty;
    const oldSubtotal = current.reduce((s, i) => s + i.dish.price * i.quantity, 0);
    const total = computeTotals(subtotal).total;
    const assess = assessTotals(total, user.defaultBudget);
    if (assess.overBudget && subtotal > oldSubtotal && !a.allow_over_budget) {
      throw new AppError("BUDGET_EXCEEDED", `This would bring your total to ₹${total}, ₹${assess.overBy} over your ₹${assess.budget} budget. Ask the user before exceeding it.`, { total, budget: assess.budget, over_by: assess.overBy });
    }

    if (a.max_total !== undefined && total > a.max_total && subtotal > oldSubtotal && !a.allow_over_budget) {
      throw new AppError("BUDGET_EXCEEDED", `This would bring the total (items + ₹${DELIVERY_FEE} delivery + GST) to ₹${total}, over the customer's limit of ₹${a.max_total}. Pick a cheaper dish (about ₹${maxItemPrice(a.max_total)} or less for the whole food order), or ask the customer before exceeding it.`, { total, limit: a.max_total, over_by: total - a.max_total, max_item_price: maxItemPrice(a.max_total) });
    }

    await tx.cartItem.upsert({
      where: { cartId_dishId: { cartId: cart.id, dishId: dish.id } },
      create: { cartId: cart.id, dishId: dish.id, quantity: newQty },
      update: { quantity: newQty },
    });
    await tx.cart.update({ where: { id: cart.id }, data: { restaurantId: dish.restaurantId } });
    await bumpCart(tx, user.id);
    return viewCart(user, tx, a.max_total);
  }, TX_OPTIONS);
}

/** `statedLimit` only affects the budget the response reports; removing items is never blocked. */
export async function removeFromCart(user: AuthUser, dishId: string, statedLimit?: number | null) {
  return addToCart(user, { dish_id: dishId, quantity: 0, mode: "set", ...(statedLimit ? { max_total: statedLimit } : {}) });
}

export async function clearCart(user: AuthUser, statedLimit?: number | null) {
  const prisma = getPrisma();
  return prisma.$transaction(async (tx) => {
    const cart = await getOrCreateCart(tx, user.id);
    await tx.cartItem.deleteMany({ where: { cartId: cart.id } });
    await tx.cart.update({ where: { id: cart.id }, data: { restaurantId: null } });
    await bumpCart(tx, user.id);
    return viewCart(user, tx, statedLimit);
  }, TX_OPTIONS);
}
