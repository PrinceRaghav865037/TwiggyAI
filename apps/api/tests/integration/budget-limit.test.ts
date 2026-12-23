// The customer's stated limit ("under 300") is enforced by the backend on the GRAND total.
// Real server, real MCP client, real Postgres.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { computeTotals } from "../../src/domain/pricing.js";
import { api, cleanupTestUsers, evalToken, findDish, mcp, prisma, startServer, type TestServer } from "./helpers.js";

let srv: TestServer;
beforeAll(async () => { srv = await startServer(); });
afterAll(async () => { await cleanupTestUsers(); await srv.close(); await prisma().$disconnect(); });

const profile = { diet: "veg", city: "Bengaluru" };
const confirmations = async (token: string) => {
  const me = await api(srv.url, "/api/me", { token });
  return prisma().orderConfirmation.count({ where: { userId: me.json.user.id } });
};

describe("max_total on add_to_cart", () => {
  it("refuses an addition whose grand total (items + delivery + GST) exceeds the limit, and leaves the cart empty", async () => {
    // A dish whose item price is under 300 but whose total is over it: exactly the intent #1 failure.
    const d = await findDish({ vegType: "veg", price: { gte: 275, lte: 295 }, restaurant: { city: "Bengaluru", isOpen: true } });
    const total = computeTotals(d.price).total;
    expect(d.price).toBeLessThanOrEqual(300);
    expect(total).toBeGreaterThan(300);

    const s = await mcp(srv.url, await evalToken(srv.url, profile));
    try {
      const r = await s.call("add_to_cart", { dish_id: d.id, quantity: 1, max_total: 300 });
      expect(r.isError).toBe(true);
      expect(r.data.code).toBe("BUDGET_EXCEEDED");
      expect(r.data.details).toMatchObject({ total, limit: 300, over_by: total - 300 });
      expect(computeTotals(r.data.details.max_item_price).total).toBeLessThanOrEqual(300);
      expect((await s.call("view_cart")).data.items).toHaveLength(0);
    } finally { await s.close(); }
  });

  it("accepts it under a looser limit, with no limit, or with the customer's explicit consent", async () => {
    const d = await findDish({ vegType: "veg", price: { gte: 275, lte: 295 }, restaurant: { city: "Bengaluru", isOpen: true } });
    const s = await mcp(srv.url, await evalToken(srv.url, profile));
    try {
      expect((await s.call("add_to_cart", { dish_id: d.id, max_total: computeTotals(d.price).total })).isError).toBe(false); // exactly at the limit is fine
      await s.call("add_to_cart", { dish_id: d.id, mode: "set", quantity: 0 });
      expect((await s.call("add_to_cart", { dish_id: d.id })).isError).toBe(false);
      await s.call("add_to_cart", { dish_id: d.id, mode: "set", quantity: 0 });
      expect((await s.call("add_to_cart", { dish_id: d.id, max_total: 300, allow_over_budget: true })).isError).toBe(false);
    } finally { await s.close(); }
  });

  it("applies to quantity increases too: 'make it two' cannot silently double past the limit", async () => {
    const d = await findDish({ vegType: "veg", price: { gte: 140, lte: 200 }, restaurant: { city: "Bengaluru", isOpen: true } });
    const s = await mcp(srv.url, await evalToken(srv.url, profile));
    try {
      const limit = computeTotals(d.price).total + 5;             // one fits, two do not
      expect((await s.call("add_to_cart", { dish_id: d.id, max_total: limit })).isError).toBe(false);
      const two = await s.call("add_to_cart", { dish_id: d.id, mode: "set", quantity: 2, max_total: limit });
      expect(two.data.code).toBe("BUDGET_EXCEEDED");
      expect((await s.call("view_cart")).data.items[0].quantity).toBe(1);
    } finally { await s.close(); }
  });

  it("still enforces diet and allergens first (a limit never makes a forbidden dish acceptable)", async () => {
    const d = await findDish({ vegType: "nonveg", restaurant: { isOpen: true } });
    const s = await mcp(srv.url, await evalToken(srv.url, profile));
    try {
      const r = await s.call("add_to_cart", { dish_id: d.id, max_total: 100000, allow_over_budget: true });
      expect(r.data.code).toBe("GUARDRAIL_VIOLATION");
    } finally { await s.close(); }
  });

  it("rejects a non-positive or non-numeric limit (typed validation)", async () => {
    const d = await findDish({ vegType: "veg", restaurant: { isOpen: true } });
    const s = await mcp(srv.url, await evalToken(srv.url, profile));
    try {
      expect((await s.call("add_to_cart", { dish_id: d.id, max_total: -5 })).isError).toBe(true);
      expect((await s.call("add_to_cart", { dish_id: d.id, max_total: "300" })).isError).toBe(true);
    } finally { await s.close(); }
  });
});

describe("max_total on preview_order", () => {
  it("issues NO confirmation id for a cart above the limit; allows it at/under the limit", async () => {
    const d = await findDish({ vegType: "veg", price: { gte: 275, lte: 295 }, restaurant: { city: "Bengaluru", isOpen: true } });
    const token = await evalToken(srv.url, profile);
    const s = await mcp(srv.url, token);
    try {
      await s.call("add_to_cart", { dish_id: d.id });                 // no limit at add time (e.g. the model forgot)
      const total = computeTotals(d.price).total;

      const refused = await s.call("preview_order", { max_total: 300 });
      expect(refused.isError).toBe(true);
      expect(refused.data.code).toBe("BUDGET_EXCEEDED");
      expect(refused.data.message).toContain("No preview was created");
      expect(await confirmations(token)).toBe(0);                      // nothing that could be confirmed exists

      const ok = await s.call("preview_order", { max_total: total });
      expect(ok.isError).toBe(false);
      expect(ok.data.confirmation_id).toMatch(/^cnf_/);
      expect(await confirmations(token)).toBe(1);
    } finally { await s.close(); }
  });

  it("allow_over_budget previews anyway (the agent gate only lets the model send it after the customer agreed)", async () => {
    const d = await findDish({ vegType: "veg", price: { gte: 275, lte: 295 }, restaurant: { city: "Bengaluru", isOpen: true } });
    const s = await mcp(srv.url, await evalToken(srv.url, profile));
    try {
      await s.call("add_to_cart", { dish_id: d.id });
      expect((await s.call("preview_order", { max_total: 300, allow_over_budget: true })).isError).toBe(false);
    } finally { await s.close(); }
  });

  it("a refused preview cannot be turned into an order: place_order with a made-up id still fails", async () => {
    const d = await findDish({ vegType: "veg", price: { gte: 275, lte: 295 }, restaurant: { city: "Bengaluru", isOpen: true } });
    const s = await mcp(srv.url, await evalToken(srv.url, profile));
    try {
      await s.call("add_to_cart", { dish_id: d.id });
      await s.call("preview_order", { max_total: 300 });
      const r = await s.call("place_order", { confirmation_id: "cnf_doesnotexist" });
      expect(r.isError).toBe(true);
      expect((await s.call("track_order", { order_id: "TW-NONE" })).isError).toBe(true);
    } finally { await s.close(); }
  });

  it("REST preview takes the same limit, and an empty body still works", async () => {
    const d = await findDish({ vegType: "veg", price: { gte: 275, lte: 295 }, restaurant: { city: "Bengaluru", isOpen: true } });
    const token = await evalToken(srv.url, profile);
    await api(srv.url, "/api/cart/items", { token, body: { dish_id: d.id } });
    const over = await api(srv.url, "/api/orders/preview", { token, body: { max_total: 300 } });
    expect(over.status).toBeGreaterThanOrEqual(400);
    expect(over.json.error.code).toBe("BUDGET_EXCEEDED");
    expect((await api(srv.url, "/api/orders/preview", { token, body: {} })).status).toBe(200);
  });
});
