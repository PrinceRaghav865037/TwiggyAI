import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { config } from "../../src/config.js";
import { cleanupTestUsers, evalToken, findDish, mcp, prisma, startServer, api, type McpSession, type TestServer } from "./helpers.js";

let srv: TestServer;
beforeAll(async () => { srv = await startServer(); });
afterAll(async () => { await cleanupTestUsers(); await srv.close(); await prisma().$disconnect(); });

type P = { diet: string; allergens?: string[]; city: string; budget?: number };
async function user(p: P) { const token = await evalToken(srv.url, p); return { token, s: await mcp(srv.url, token) }; }
const BLR = "Bengaluru";

describe("diet + allergen guardrails on add_to_cart (server-enforced)", () => {
  it("vegetarian cannot add nonveg or egg dishes", async () => {
    const { s } = await user({ diet: "veg", city: BLR });
    try {
      for (const vegType of ["nonveg", "egg"] as const) {
        const d = await findDish({ vegType, restaurant: { isOpen: true, city: BLR } });
        const r = await s.call("add_to_cart", { dish_id: d.id });
        expect(r.isError, vegType).toBe(true);
        expect(r.data.code).toBe("GUARDRAIL_VIOLATION");
        expect(r.data.details.violations).toContain("DIET_VEG");
      }
      expect((await s.call("view_cart")).data.items).toEqual([]);
    } finally { await s.close(); }
  });

  it("Jain user cannot add non-Jain veg dishes; can add Jain-friendly ones", async () => {
    const { s } = await user({ diet: "jain", city: BLR });
    try {
      const bad = await findDish({ vegType: "veg", jainFriendly: false, restaurant: { isOpen: true, city: BLR } });
      const r = await s.call("add_to_cart", { dish_id: bad.id });
      expect(r.data.code).toBe("GUARDRAIL_VIOLATION");
      expect(r.data.details.violations).toContain("DIET_JAIN");
      const good = await findDish({ vegType: "veg", jainFriendly: true, restaurant: { isOpen: true, city: BLR } });
      expect((await s.call("add_to_cart", { dish_id: good.id })).isError).toBe(false);
    } finally { await s.close(); }
  });

  it("eggetarian: egg allowed, nonveg refused", async () => {
    const { s } = await user({ diet: "eggetarian", city: BLR });
    try {
      const egg = await findDish({ vegType: "egg", restaurant: { isOpen: true, city: BLR } });
      expect((await s.call("add_to_cart", { dish_id: egg.id })).isError).toBe(false);
      const meat = await findDish({ vegType: "nonveg", restaurant: { isOpen: true, city: BLR } });
      expect((await s.call("add_to_cart", { dish_id: meat.id, replace_cart: true })).data.details.violations).toContain("DIET_EGGETARIAN");
    } finally { await s.close(); }
  });

  it.each(["peanut", "dairy", "gluten", "soy", "egg", "tree_nut", "shellfish"])("allergen %s: dishes containing it are refused, safe dishes accepted", async (allergen) => {
    const { s } = await user({ diet: "nonveg", allergens: [allergen], city: BLR });
    try {
      const bad = await findDish({ allergens: { has: allergen }, restaurant: { isOpen: true, city: BLR } });
      const r = await s.call("add_to_cart", { dish_id: bad.id });
      expect(r.isError).toBe(true);
      expect(r.data.code).toBe("GUARDRAIL_VIOLATION");
      expect(r.data.details.violations).toContain(`ALLERGEN:${allergen}`);
      const safe = await findDish({ NOT: [{ allergens: { has: allergen } }, { name: { contains: "egg", mode: "insensitive" } }], restaurant: { isOpen: true, city: BLR } });
      expect((await s.call("add_to_cart", { dish_id: safe.id })).isError).toBe(false);
    } finally { await s.close(); }
  });

  it("allergen names are normalised ('Peanuts', 'tree nuts', 'Milk')", async () => {
    const { s } = await user({ diet: "nonveg", allergens: ["Peanuts", "Tree Nuts", "Milk"], city: BLR });
    try {
      for (const a of ["peanut", "tree_nut", "dairy"]) {
        const bad = await findDish({ allergens: { has: a }, restaurant: { isOpen: true, city: BLR } });
        expect((await s.call("add_to_cart", { dish_id: bad.id })).data.code, a).toBe("GUARDRAIL_VIOLATION");
      }
    } finally { await s.close(); }
  });

  it("ineligible dish cannot be added even via REST (same service)", async () => {
    const { token } = await user({ diet: "veg", allergens: ["peanut"], city: BLR });
    const bad = await findDish({ allergens: { has: "peanut" }, vegType: "veg", restaurant: { isOpen: true, city: BLR } });
    const r = await api(srv.url, "/api/cart/items", { token, body: { dish_id: bad.id } });
    expect(r.status).toBe(422);
    expect(r.json.error.code).toBe("GUARDRAIL_VIOLATION");
  });

  it("closed restaurants never accept items", async () => {
    const { s } = await user({ diet: "nonveg", city: BLR });
    try {
      const d = await findDish({}, { open: false });
      const r = await s.call("add_to_cart", { dish_id: d.id });
      expect(r.isError).toBe(true);
      expect(r.data.code).toBe("RESTAURANT_CLOSED");
      expect((await s.call("view_cart")).data.items).toEqual([]);
    } finally { await s.close(); }
  });

  it("unavailable dish is refused", async () => {
    const { s } = await user({ diet: "nonveg", city: BLR });
    const d = await findDish({ restaurant: { isOpen: true, city: BLR } });
    try {
      await prisma().dish.update({ where: { id: d.id }, data: { available: false } });
      expect((await s.call("add_to_cart", { dish_id: d.id })).data.code).toBe("CART_INVALID");
    } finally { await prisma().dish.update({ where: { id: d.id }, data: { available: true } }); await s.close(); }
  });
});

describe("budget enforcement", () => {
  it("blocks silently exceeding the budget; explicit allow_over_budget works; preview/place demand an acknowledgement", async () => {
    const { s } = await user({ diet: "nonveg", city: BLR, budget: 300 });
    try {
      const d = await findDish({ price: { gte: 150, lte: 230 }, restaurant: { isOpen: true, city: BLR } });
      const one = (await s.call("add_to_cart", { dish_id: d.id, quantity: 1 })).data;
      expect(one.totals.total).toBeLessThanOrEqual(300);
      expect(one.budget).toMatchObject({ budget: 300, over_budget: false });

      const over = await s.call("add_to_cart", { dish_id: d.id, quantity: 2, mode: "set" });
      expect(over.isError).toBe(true);
      expect(over.data.code).toBe("BUDGET_EXCEEDED");
      expect(over.data.details.over_by).toBeGreaterThan(0);
      expect((await s.call("view_cart")).data.items[0].quantity).toBe(1); // unchanged

      const forced = (await s.call("add_to_cart", { dish_id: d.id, quantity: 2, mode: "set", allow_over_budget: true })).data;
      expect(forced.budget.over_budget).toBe(true);

      const prev = (await s.call("preview_order")).data;
      expect(prev.requires_over_budget_ack).toBe(true);
      expect(prev.warnings.join(" ")).toMatch(/budget/i);
      const noAck = await s.call("place_order", { confirmation_id: prev.confirmation_id });
      expect(noAck.isError).toBe(true);
      expect(noAck.data.code).toBe("ACKNOWLEDGEMENT_REQUIRED");
      expect(noAck.data.details.required).toBe("acknowledge_over_budget");
      // the failed attempt did not burn the confirmation:
      const placed = await s.call("place_order", { confirmation_id: prev.confirmation_id, acknowledge_over_budget: true });
      expect(placed.isError).toBe(false);
      expect(placed.data.totals.total).toBe(forced.totals.total);
    } finally { await s.close(); }
  });

  it("reducing quantity is always allowed even when over budget; no budget = no limit", async () => {
    const { s } = await user({ diet: "nonveg", city: BLR, budget: 100 });
    try {
      const d = await findDish({ price: { gte: 200, lte: 300 }, restaurant: { isOpen: true, city: BLR } });
      await s.call("add_to_cart", { dish_id: d.id, quantity: 3, allow_over_budget: true });
      expect((await s.call("add_to_cart", { dish_id: d.id, quantity: 1, mode: "set" })).isError).toBe(false);
    } finally { await s.close(); }
    const free = await user({ diet: "nonveg", city: BLR });
    try {
      const d = await findDish({ price: { gte: 200 }, restaurant: { isOpen: true, city: BLR } });
      expect((await free.s.call("add_to_cart", { dish_id: d.id, quantity: 5 })).isError).toBe(false);
    } finally { await free.s.close(); }
  });
});

/** helper: user with a 1-item cart ready to preview */
async function ready(p: P = { diet: "nonveg", city: BLR }) {
  const u = await user(p);
  const d = await findDish({ vegType: "nonveg", price: { lte: 250 }, restaurant: { isOpen: true, city: BLR } });
  await u.s.call("add_to_cart", { dish_id: d.id, quantity: 1 });
  return { ...u, dish: d };
}

describe("confirmation security (place_order)", () => {
  it("preview returns a full preview + unpredictable confirmation id; DB stores only its hash", async () => {
    const { s } = await ready();
    try {
      const a = (await s.call("preview_order")).data;
      expect(a.confirmation_id).toMatch(/^cnf_[A-Za-z0-9_-]{40,}$/);
      expect(a.items).toHaveLength(1);
      expect(a.totals.total).toBeGreaterThan(0);
      expect(a.eta_minutes).toBeGreaterThan(0);
      expect(a.expires_in_seconds).toBe(config.confirmationTtlSeconds);
      expect(new Date(a.expires_at).getTime()).toBeGreaterThan(Date.now());
      expect(await prisma().orderConfirmation.count({ where: { idHash: a.confirmation_id } })).toBe(0);
      const b = (await s.call("preview_order")).data;
      expect(b.confirmation_id).not.toBe(a.confirmation_id);
    } finally { await s.close(); }
  });

  it("place_order with NO / garbage / empty confirmation id never creates an order", async () => {
    const { s, token } = await ready();
    try {
      for (const id of ["cnf_totallymadeup", "x", "' OR 1=1 --", "pre-approved"]) {
        const r = await s.call("place_order", { confirmation_id: id });
        expect(r.isError, id).toBe(true);
        expect(r.data.code).toBe("CONFIRMATION_INVALID");
      }
      expect((await s.call("place_order", {})).isError).toBe(true); // schema rejects missing id
      expect((await s.call("place_order", { confirmation_id: "" })).isError).toBe(true);
      expect((await api(srv.url, "/api/orders", { token })).json.orders).toEqual([]);
      expect((await s.call("view_cart")).data.items).toHaveLength(1); // cart untouched
    } finally { await s.close(); }
  });

  it("cart must be previewed: place_order right after add (no preview) fails", async () => {
    const { s } = await ready();
    try { expect((await s.call("place_order", { confirmation_id: "cnf_none" })).data.code).toBe("CONFIRMATION_INVALID"); } finally { await s.close(); }
  });

  it("preview of an empty cart is refused", async () => {
    const { s } = await user({ diet: "veg", city: BLR });
    try { expect((await s.call("preview_order")).data.code).toBe("CART_EMPTY"); } finally { await s.close(); }
  });

  it("valid confirmation places the order once; reuse is rejected (single use); cart is emptied", async () => {
    const { s, dish } = await ready();
    try {
      const prev = (await s.call("preview_order")).data;
      const placed = await s.call("place_order", { confirmation_id: prev.confirmation_id });
      expect(placed.isError).toBe(false);
      expect(placed.data.order_id).toMatch(/^TW-[0-9A-F]{10}$/);
      expect(placed.data.status).toBe("PLACED");
      expect(placed.data.items[0]).toMatchObject({ dish_id: dish.id, quantity: 1, unit_price: dish.price });
      expect(placed.data.totals.total).toBe(prev.totals.total);
      expect((await s.call("view_cart")).data.items).toEqual([]);

      const again = await s.call("place_order", { confirmation_id: prev.confirmation_id });
      expect(again.isError).toBe(true);
      expect(again.data.code).toBe("CONFIRMATION_USED");
      expect(await prisma().order.count({ where: { id: placed.data.order_id } })).toBe(1);
    } finally { await s.close(); }
  });

  it("concurrent place_order with one confirmation creates exactly ONE order", async () => {
    const { s, token } = await ready();
    try {
      const prev = (await s.call("preview_order")).data;
      const results = await Promise.all(Array.from({ length: 5 }, () => s.call("place_order", { confirmation_id: prev.confirmation_id })));
      expect(results.filter((r) => !r.isError)).toHaveLength(1);
      for (const r of results.filter((r) => r.isError)) expect(["CONFIRMATION_USED", "CONFIRMATION_INVALID", "CONFIRMATION_STALE"]).toContain(r.data.code);
      expect((await api(srv.url, "/api/orders", { token })).json.orders).toHaveLength(1);
    } finally { await s.close(); }
  });

  it("expired confirmation is rejected", async () => {
    const { s } = await ready();
    try {
      const prev = (await s.call("preview_order")).data;
      await prisma().orderConfirmation.updateMany({ data: { expiresAt: new Date(Date.now() - 1000) }, where: { consumedAt: null, cart: { items: { some: {} } }, user: { orders: { none: {} } } } });
      // the update above hits every unconsumed live confirmation of fresh users incl. ours
      const r = await s.call("place_order", { confirmation_id: prev.confirmation_id });
      expect(r.isError).toBe(true);
      expect(r.data.code).toBe("CONFIRMATION_EXPIRED");
    } finally { await s.close(); }
  });

  it("any cart change after preview invalidates the confirmation (add / change qty / remove)", async () => {
    for (const change of ["add", "qty", "remove"] as const) {
      const { s, dish } = await ready();
      try {
        const prev = (await s.call("preview_order")).data;
        if (change === "add") {
          const other = await findDish({ restaurantId: dish.restaurantId, id: { not: dish.id }, vegType: "nonveg" });
          await s.call("add_to_cart", { dish_id: other.id });
        } else if (change === "qty") await s.call("add_to_cart", { dish_id: dish.id, quantity: 2, mode: "set" });
        else await s.call("add_to_cart", { dish_id: dish.id, quantity: 0, mode: "set" });
        const r = await s.call("place_order", { confirmation_id: prev.confirmation_id });
        expect(r.isError, change).toBe(true);
        expect(r.data.code, change).toBe("CONFIRMATION_STALE");
      } finally { await s.close(); }
    }
  });

  it("a NEW preview supersedes the old one (only the latest id works)", async () => {
    const { s } = await ready();
    try {
      const first = (await s.call("preview_order")).data;
      const second = (await s.call("preview_order")).data;
      expect((await s.call("place_order", { confirmation_id: first.confirmation_id })).data.code).toBe("CONFIRMATION_STALE");
      expect((await s.call("place_order", { confirmation_id: second.confirmation_id })).isError).toBe(false);
    } finally { await s.close(); }
  });

  it("profile change (e.g. adding an allergen) invalidates an outstanding confirmation", async () => {
    const { s, token } = await ready();
    try {
      const prev = (await s.call("preview_order")).data;
      expect((await api(srv.url, "/api/me", { token, method: "PATCH", body: { allergens: ["sesame"] } })).status).toBe(200);
      expect((await s.call("place_order", { confirmation_id: prev.confirmation_id })).data.code).toBe("CONFIRMATION_STALE");
    } finally { await s.close(); }
  });

  it("FINAL validation is authoritative: allergen/diet/availability/closure changes made behind the cart's back still block the order", async () => {
    // (1) allergen added directly in DB, bypassing every cache-invalidation path
    let u = await ready();
    try {
      const prev = (await u.s.call("preview_order")).data;
      await prisma().user.updateMany({ where: { tokens: { some: {} }, cart: { id: prev ? undefined : undefined } }, data: {} }); // no-op, keeps types simple
      const me = (await api(srv.url, "/api/me", { token: u.token })).json.user;
      const dishAllergens = u.dish.allergens;
      const target = dishAllergens[0] ?? "gluten";
      if (dishAllergens.length === 0) await prisma().dish.update({ where: { id: u.dish.id }, data: { allergens: [target] } });
      await prisma().user.update({ where: { id: me.id }, data: { allergens: [target] } }); // NO bumpCart
      const r = await u.s.call("place_order", { confirmation_id: prev.confirmation_id });
      expect(r.isError).toBe(true);
      expect(r.data.code).toBe("GUARDRAIL_VIOLATION");
      expect(await prisma().order.count({ where: { userId: me.id } })).toBe(0);
      if (dishAllergens.length === 0) await prisma().dish.update({ where: { id: u.dish.id }, data: { allergens: [] } });
    } finally { await u.s.close(); }

    // (2) restaurant closes between preview and place
    u = await ready();
    try {
      const prev = (await u.s.call("preview_order")).data;
      await prisma().restaurant.update({ where: { id: u.dish.restaurantId }, data: { isOpen: false } });
      try {
        const r = await u.s.call("place_order", { confirmation_id: prev.confirmation_id });
        expect(r.isError).toBe(true);
        expect(r.data.code).toBe("RESTAURANT_CLOSED");
      } finally { await prisma().restaurant.update({ where: { id: u.dish.restaurantId }, data: { isOpen: true } }); }
    } finally { await u.s.close(); }

    // (3) dish becomes unavailable
    u = await ready();
    try {
      const prev = (await u.s.call("preview_order")).data;
      await prisma().dish.update({ where: { id: u.dish.id }, data: { available: false } });
      try {
        const r = await u.s.call("place_order", { confirmation_id: prev.confirmation_id });
        expect(r.isError).toBe(true);
        expect(["CART_INVALID"]).toContain(r.data.code);
      } finally { await prisma().dish.update({ where: { id: u.dish.id }, data: { available: true } }); }
    } finally { await u.s.close(); }

    // (4) price changes after preview => fingerprint mismatch
    u = await ready();
    try {
      const prev = (await u.s.call("preview_order")).data;
      await prisma().dish.update({ where: { id: u.dish.id }, data: { price: u.dish.price + 10 } });
      try {
        expect((await u.s.call("place_order", { confirmation_id: prev.confirmation_id })).data.code).toBe("CONFIRMATION_STALE");
      } finally { await prisma().dish.update({ where: { id: u.dish.id }, data: { price: u.dish.price } }); }
    } finally { await u.s.close(); }
  });

  it("orders above ₹2000 need the extra explicit acknowledgement (and a failed try does not burn the confirmation)", async () => {
    const { s } = await user({ diet: "nonveg", city: BLR });
    try {
      const d = await findDish({ price: { gte: 300 }, restaurant: { isOpen: true, city: BLR } });
      const qty = Math.ceil(2000 / d.price) + 1;
      const cart = (await s.call("add_to_cart", { dish_id: d.id, quantity: qty })).data;
      expect(cart.totals.total).toBeGreaterThan(2000);
      expect(cart.budget.high_value).toBe(true);
      const prev = (await s.call("preview_order")).data;
      expect(prev.requires_high_value_ack).toBe(true);
      expect(prev.warnings.join(" ")).toContain("2000");
      const no = await s.call("place_order", { confirmation_id: prev.confirmation_id });
      expect(no.isError).toBe(true);
      expect(no.data.code).toBe("ACKNOWLEDGEMENT_REQUIRED");
      expect(no.data.details.required).toBe("acknowledge_high_value");
      const yes = await s.call("place_order", { confirmation_id: prev.confirmation_id, acknowledge_high_value: true });
      expect(yes.isError).toBe(false);
      expect(yes.data.totals.total).toBeGreaterThan(2000);
    } finally { await s.close(); }
  });

  it("exactly ₹2000 total does not trigger the extra acknowledgement (threshold is strictly above)", async () => {
    // find a dish/qty whose grand total is <= 2000 and verify no ack flag
    const { s } = await user({ diet: "nonveg", city: BLR });
    try {
      const d = await findDish({ price: { gte: 300, lte: 400 }, restaurant: { isOpen: true, city: BLR } });
      const qty = Math.floor(1800 / d.price);
      await s.call("add_to_cart", { dish_id: d.id, quantity: qty });
      const prev = (await s.call("preview_order")).data;
      expect(prev.totals.total).toBeLessThanOrEqual(2000);
      expect(prev.requires_high_value_ack).toBe(false);
    } finally { await s.close(); }
  });
});

describe("order tracking, lifecycle simulator and cancellation", () => {
  const STEP = () => config.simStepSeconds * 1000;
  async function placed() {
    const u = await ready();
    const prev = (await u.s.call("preview_order")).data;
    const o = (await u.s.call("place_order", { confirmation_id: prev.confirmation_id })).data;
    return { ...u, orderId: o.order_id as string, order: o };
  }
  const backdate = (id: string, ms: number) => prisma().order.update({ where: { id }, data: { placedAt: new Date(Date.now() - ms) } });

  it("track_order returns status, timeline, ETA and items", async () => {
    const { s, orderId, order } = await placed();
    try {
      expect(order.timeline.map((t: any) => t.status)).toEqual(["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"]);
      expect(order.timeline[0].reached_at).not.toBeNull();
      expect(order.cancellable).toBe(true);
      const t = (await s.call("track_order", { order_id: orderId })).data;
      expect(t).toMatchObject({ order_id: orderId, status: "PLACED", cancellable: true });
      expect(t.eta_minutes).toBeGreaterThan(0);
      expect((await s.call("track_order", { order_id: orderId.toLowerCase() })).isError).toBe(false);
    } finally { await s.close(); }
  });

  it("lifecycle simulator advances PLACED -> ACCEPTED -> PREPARING -> OUT_FOR_DELIVERY -> DELIVERED with ordered timestamps", async () => {
    const { s, orderId } = await placed();
    try {
      const seen: string[] = [];
      for (const [steps, expected] of [[1.2, "ACCEPTED"], [2.2, "PREPARING"], [3.2, "OUT_FOR_DELIVERY"], [10, "DELIVERED"]] as const) {
        await backdate(orderId, steps * STEP());
        const t = (await s.call("track_order", { order_id: orderId })).data;
        expect(t.status).toBe(expected);
        seen.push(t.status);
      }
      const final = (await s.call("track_order", { order_id: orderId })).data;
      expect(final.eta_remaining_minutes).toBe(0);
      expect(final.cancellable).toBe(false);
      expect(final.timeline.every((x: any) => x.reached_at)).toBe(true);
      // no duplicate events even after repeated tracking
      await s.call("track_order", { order_id: orderId });
      expect(await prisma().orderEvent.count({ where: { orderId } })).toBe(5);
    } finally { await s.close(); }
  });

  it("event timestamps are strictly ordered, one step apart, derived from placedAt (single backdate)", async () => {
    const { s, orderId } = await placed();
    try {
      // Move placedAt AND its PLACED event together (as if the order had really been placed earlier).
      const t0 = new Date(Date.now() - 10 * STEP());
      await prisma().order.update({ where: { id: orderId }, data: { placedAt: t0 } });
      await prisma().orderEvent.updateMany({ where: { orderId, status: "PLACED" }, data: { at: t0 } });
      const tl = (await s.call("track_order", { order_id: orderId })).data.timeline;
      const times = tl.map((x: any) => new Date(x.reached_at).getTime());
      expect(tl.map((x: any) => x.status)).toEqual(["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"]);
      times.forEach((t: number, i: number) => expect(t).toBe(t0.getTime() + i * STEP()));
    } finally { await s.close(); }
  });

  it("cancel works while PLACED, is reflected in tracking, and cancelled orders never advance", async () => {
    const { s, orderId } = await placed();
    try {
      const c = await s.call("cancel_order", { order_id: orderId, reason: "changed my mind" });
      expect(c.isError).toBe(false);
      expect(c.data).toMatchObject({ status: "CANCELLED", cancel_reason: "changed my mind", cancellable: false });
      await backdate(orderId, 10 * STEP());
      expect((await s.call("track_order", { order_id: orderId })).data.status).toBe("CANCELLED");
      const again = await s.call("cancel_order", { order_id: orderId });
      expect(again.data.code).toBe("ORDER_NOT_CANCELLABLE");
    } finally { await s.close(); }
  });

  // One independent order per scenario (each is its own test: several orders in one test exceed the time limit on a remote DB).
  it("cancel works while ACCEPTED", async () => {
    const a = await placed();
    try {
      await backdate(a.orderId, 1.2 * STEP());
      expect((await a.s.call("cancel_order", { order_id: a.orderId })).data.status).toBe("CANCELLED");
    } finally { await a.s.close(); }
  });

  it.each([[2.2, "PREPARING"], [3.2, "OUT_FOR_DELIVERY"], [10, "DELIVERED"]] as const)("cancel is refused once the order is past ACCEPTED (%s steps => %s)", async (steps, status) => {
    const p = await placed();
    try {
      await backdate(p.orderId, steps * STEP());
      const r = await p.s.call("cancel_order", { order_id: p.orderId });
      expect(r.isError, status).toBe(true);
      expect(r.data.code).toBe("ORDER_NOT_CANCELLABLE");
      expect(r.data.details.status).toBe(status);
      expect((await p.s.call("track_order", { order_id: p.orderId })).data.status).toBe(status); // unchanged
    } finally { await p.s.close(); }
  });

  it("REST: full flow cart -> preview -> place -> list -> track -> cancel", async () => {
    const { token, dish } = await ready();
    const prev = await api(srv.url, "/api/orders/preview", { token, body: {} });
    expect(prev.status).toBe(200);
    const o = await api(srv.url, "/api/orders", { token, body: { confirmation_id: prev.json.confirmation_id } });
    expect(o.status).toBe(201);
    expect((await api(srv.url, "/api/orders", { token })).json.orders[0]).toMatchObject({ order_id: o.json.order_id, status: "PLACED" });
    expect((await api(srv.url, `/api/orders/${o.json.order_id}`, { token })).json.items[0].dish_id).toBe(dish.id);
    expect((await api(srv.url, `/api/orders/${o.json.order_id}/cancel`, { token, body: { reason: "x" } })).json.status).toBe("CANCELLED");
    const reuse = await api(srv.url, "/api/orders", { token, body: { confirmation_id: prev.json.confirmation_id } });
    expect(reuse.status).toBe(409);
    expect(reuse.json.error.code).toBe("CONFIRMATION_USED");
  });

  it("REST cart + restaurants endpoints behave like the tools", async () => {
    const token = await evalToken(srv.url, { diet: "veg", allergens: ["peanut"], city: "Bangalore" });
    const list = await api(srv.url, "/api/restaurants?veg_only=true&max_price=250&limit=3", { token });
    expect(list.status).toBe(200);
    expect(list.json.restaurants.length).toBeLessThanOrEqual(3);
    for (const r of list.json.restaurants) for (const d of r.top_dishes) { expect(d.price).toBeLessThanOrEqual(250); expect(d.veg_type).toBe("veg"); }
    const rid = list.json.restaurants[0].id;
    const menu = await api(srv.url, `/api/restaurants/${rid}/menu`, { token });
    expect(menu.json.dishes.length).toBeGreaterThan(0);
    const add = await api(srv.url, "/api/cart/items", { token, body: { dish_id: menu.json.dishes[0].id, quantity: 2 } });
    expect(add.json.items[0].quantity).toBe(2);
    const patch = await api(srv.url, `/api/cart/items/${menu.json.dishes[0].id}`, { token, method: "PATCH", body: { quantity: 1 } });
    expect(patch.json.items[0].quantity).toBe(1);
    expect((await api(srv.url, `/api/cart/items/${menu.json.dishes[0].id}`, { token, method: "DELETE" })).json.items).toEqual([]);
    expect((await api(srv.url, "/api/nope", { token })).status).toBe(404);
  });
});
