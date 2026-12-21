import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sha256 } from "../../src/domain/crypto.js";
import { api, cleanupTestUsers, evalToken, findDish, mcp, prisma, startServer, type TestServer } from "./helpers.js";

let srv: TestServer;
beforeAll(async () => { srv = await startServer(); });
afterAll(async () => { await cleanupTestUsers(); await srv.close(); await prisma().$disconnect(); });

const rpc = (token: string | undefined, method = "POST", extra: Record<string, string> = {}) =>
  fetch(`${srv.url}/mcp`, {
    method,
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...(token ? { authorization: token } : {}), ...extra },
    body: method === "POST" ? JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) : undefined,
  });

describe("POST /api/eval/token (challenge contract)", () => {
  it("returns {token} for the exact contract body, and the profile is saved normalised", async () => {
    const r = await api(srv.url, "/api/eval/token", { body: { diet: "veg", allergens: ["peanuts"], city: "Bangalore", budget: 500 } });
    expect(r.status).toBe(200);
    expect(Object.keys(r.json)).toEqual(["token"]);
    expect(typeof r.json.token).toBe("string");
    const me = await api(srv.url, "/api/me", { token: r.json.token });
    expect(me.json.user).toMatchObject({ diet: "veg", city: "Bengaluru", allergens: ["peanut"], defaultBudget: 500 });
  });

  it("creates a FRESH user and a distinct unpredictable token for every call", async () => {
    const body = { diet: "veg", allergens: [], city: "Mumbai", budget: 200 };
    const a = (await api(srv.url, "/api/eval/token", { body })).json.token;
    const b = (await api(srv.url, "/api/eval/token", { body })).json.token;
    expect(a).not.toBe(b);
    expect(a.length).toBeGreaterThan(40);
    const [ua, ub] = [(await api(srv.url, "/api/me", { token: a })).json.user, (await api(srv.url, "/api/me", { token: b })).json.user];
    expect(ua.id).not.toBe(ub.id);
  });

  it("stores only a hash of the token, never the token itself", async () => {
    const t = await evalToken(srv.url, { diet: "veg", city: "Delhi" });
    expect(await prisma().apiToken.count({ where: { tokenHash: t } })).toBe(0);
    expect(await prisma().apiToken.count({ where: { tokenHash: sha256(t) } })).toBe(1);
  });

  it.each([
    ["unknown diet", { diet: "keto", allergens: [], city: "Pune" }],
    ["unknown city", { diet: "veg", allergens: [], city: "Atlantis" }],
    ["missing diet", { allergens: [], city: "Pune" }],
    ["negative budget", { diet: "veg", city: "Pune", budget: -5 }],
  ])("rejects %s with 400 INVALID_INPUT", async (_n, body) => {
    const r = await api(srv.url, "/api/eval/token", { body });
    expect(r.status).toBe(400);
    expect(r.json.error.code).toBe("INVALID_INPUT");
  });

  it("works without budget / allergens (optional)", async () => {
    expect((await api(srv.url, "/api/eval/token", { body: { diet: "jain", city: "Chennai" } })).status).toBe(200);
  });

  it("returns 400 (not 500) on malformed JSON", async () => {
    const res = await fetch(`${srv.url}/api/eval/token`, { method: "POST", headers: { "content-type": "application/json" }, body: "{nope" });
    expect(res.status).toBe(400);
  });
});

describe("/mcp bearer authentication", () => {
  let token: string;
  beforeAll(async () => { token = await evalToken(srv.url, { diet: "veg", city: "Bengaluru" }); });

  it("missing token -> 401 with WWW-Authenticate", async () => {
    const r = await rpc(undefined);
    expect(r.status).toBe(401);
    expect(r.headers.get("www-authenticate")).toMatch(/Bearer/);
  });
  it("invalid token -> 401", async () => expect((await rpc("Bearer twg_mcp_not_a_real_token")).status).toBe(401));
  it("wrong scheme -> 401", async () => expect((await rpc(`Basic ${token}`)).status).toBe(401));
  it("valid token -> tools/list works", async () => {
    const r = await rpc(`Bearer ${token}`);
    expect(r.status).toBe(200);
    expect(JSON.stringify(await r.json())).toContain("search_restaurants");
  });
  it("GET /mcp (no SSE in stateless mode) -> 405, still requires auth first", async () => {
    expect((await rpc(undefined, "GET")).status).toBe(401);
    expect((await rpc(`Bearer ${token}`, "GET")).status).toBe(405);
  });
  it("expired token -> 401", async () => {
    const t = await evalToken(srv.url, { diet: "veg", city: "Pune" });
    await prisma().apiToken.updateMany({ where: { tokenHash: sha256(t) }, data: { expiresAt: new Date(Date.now() - 1000) } });
    expect((await rpc(`Bearer ${t}`)).status).toBe(401);
  });
  it("revoked token (logout) -> 401 on /mcp and REST immediately", async () => {
    const t = await evalToken(srv.url, { diet: "veg", city: "Pune" });
    expect((await rpc(`Bearer ${t}`)).status).toBe(200);
    expect((await api(srv.url, "/api/auth/logout", { method: "POST", token: t, body: {} })).status).toBe(200);
    expect((await rpc(`Bearer ${t}`)).status).toBe(401);
    expect((await api(srv.url, "/api/me", { token: t })).status).toBe(401);
  });
  it("REST routes reject missing/invalid tokens", async () => {
    for (const p of ["/api/me", "/api/cart", "/api/orders", "/api/restaurants"]) {
      expect((await api(srv.url, p)).status).toBe(401);
      expect((await api(srv.url, p, { token: "bogus" })).status).toBe(401);
    }
  });
});

describe("register / login / logout (web auth)", () => {
  const email = `t${Date.now()}@twiggy-test.local`;
  it("register -> login -> use -> logout", async () => {
    const reg = await api(srv.url, "/api/auth/register", { body: { email, password: "correct-horse-1", name: "Tester", city: "Hyderabad", diet: "eggetarian", allergens: ["Soya"] } });
    expect(reg.status).toBe(201);
    expect(reg.json.user).toMatchObject({ city: "Hyderabad", diet: "eggetarian", allergens: ["soy"] });
    expect(reg.json.user.passwordHash).toBeUndefined();
    expect((await api(srv.url, "/api/auth/register", { body: { email, password: "correct-horse-1", name: "Dup", city: "Pune" } })).status).toBe(409);
    expect((await api(srv.url, "/api/auth/login", { body: { email, password: "wrong-password" } })).status).toBe(401);
    expect((await api(srv.url, "/api/auth/login", { body: { email: "nobody@twiggy-test.local", password: "whatever12" } })).json.error.message)
      .toBe((await api(srv.url, "/api/auth/login", { body: { email, password: "wrong-password" } })).json.error.message); // no account enumeration
    const login = await api(srv.url, "/api/auth/login", { body: { email, password: "correct-horse-1" } });
    expect(login.status).toBe(200);
    expect((await api(srv.url, "/api/me", { token: login.json.token })).status).toBe(200);
    await api(srv.url, "/api/auth/logout", { method: "POST", token: login.json.token, body: {} });
    expect((await api(srv.url, "/api/me", { token: login.json.token })).status).toBe(401);
  });
  it("rejects weak password / bad email", async () => {
    expect((await api(srv.url, "/api/auth/register", { body: { email, password: "short", name: "x", city: "Pune" } })).status).toBe(400);
    expect((await api(srv.url, "/api/auth/register", { body: { email: "not-an-email", password: "longenough1", name: "x", city: "Pune" } })).status).toBe(400);
  });
  it("a logged-in user can mint an MCP token that works on /mcp", async () => {
    const login = await api(srv.url, "/api/auth/login", { body: { email, password: "correct-horse-1" } });
    const m = await api(srv.url, "/api/me/mcp-token", { token: login.json.token, body: { label: "claude-desktop" } });
    expect(m.status).toBe(201);
    expect((await rpc(`Bearer ${m.json.token}`)).status).toBe(200);
  });
});

describe("strict user-level isolation", () => {
  it("B can never see, track, cancel or reuse A's cart / orders / confirmation", async () => {
    const [ta, tb] = [await evalToken(srv.url, { diet: "nonveg", city: "Bengaluru" }), await evalToken(srv.url, { diet: "nonveg", city: "Bengaluru" })];
    const [A, B] = [await mcp(srv.url, ta), await mcp(srv.url, tb)];
    try {
      const dish = await findDish({ vegType: "nonveg", restaurant: { isOpen: true, city: "Bengaluru" } });
      expect((await A.call("add_to_cart", { dish_id: dish.id, quantity: 2 })).isError).toBe(false);

      // A's cart is invisible to B
      expect((await B.call("view_cart")).data.items).toEqual([]);
      expect((await A.call("view_cart")).data.items).toHaveLength(1);

      const prevA = (await A.call("preview_order")).data;
      // B cannot use A's confirmation id (even with B's own cart ready) ...
      await B.call("add_to_cart", { dish_id: dish.id, quantity: 2 });
      const steal = await B.call("place_order", { confirmation_id: prevA.confirmation_id });
      expect(steal.isError).toBe(true);
      expect(steal.data.code).toBe("CONFIRMATION_INVALID");
      // ... and the failed attempt did not burn it: A can still place.
      const placed = await A.call("place_order", { confirmation_id: prevA.confirmation_id });
      expect(placed.isError).toBe(false);
      const orderId = placed.data.order_id;

      // B cannot see or touch A's order. Same "not found" as a non-existent id.
      for (const tool of ["track_order", "cancel_order"]) {
        const r = await B.call(tool, { order_id: orderId });
        expect(r.isError, tool).toBe(true);
        expect(r.data.code).toBe("NOT_FOUND");
      }
      expect((await B.call("track_order", { order_id: "TW-DOESNOTEXIST" })).data.code).toBe("NOT_FOUND");
      expect((await api(srv.url, "/api/orders", { token: tb })).json.orders).toEqual([]);
      expect((await api(srv.url, `/api/orders/${orderId}`, { token: tb })).status).toBe(404);
      expect((await api(srv.url, `/api/orders/${orderId}/cancel`, { token: tb, body: {} })).status).toBe(404);
      // A's order is untouched
      expect((await A.call("track_order", { order_id: orderId })).data.status).toBe("PLACED");
    } finally { await A.close(); await B.close(); }
  });
});
