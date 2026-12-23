import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { TOOL_NAMES } from "../../src/mcp/server.js";
import { cleanupTestUsers, evalToken, findDish, mcp, prisma, startServer, type McpSession, type TestServer } from "./helpers.js";

let srv: TestServer;
beforeAll(async () => { srv = await startServer(); });
afterAll(async () => { await cleanupTestUsers(); await srv.close(); await prisma().$disconnect(); });

const session = async (p: { diet: string; allergens?: string[]; city: string; budget?: number }) => mcp(srv.url, await evalToken(srv.url, p));

describe("MCP protocol: discovery", () => {
  it("lists EXACTLY the 8 required tools, each with typed input and output schemas", async () => {
    const s = await session({ diet: "veg", city: "Bengaluru" });
    try {
      const { tools } = await s.client.listTools();
      expect(tools.map((t) => t.name).sort()).toEqual([...TOOL_NAMES].sort());
      expect(tools.map((t) => t.name).sort()).toEqual(["add_to_cart", "cancel_order", "get_menu", "place_order", "preview_order", "search_restaurants", "track_order", "view_cart"]);
      for (const t of tools) {
        expect(t.description?.length, t.name).toBeGreaterThan(20);
        expect(t.inputSchema.type, t.name).toBe("object");
        expect(t.outputSchema?.type, `${t.name} outputSchema`).toBe("object");
      }
      const req = (n: string) => tools.find((t) => t.name === n)!.inputSchema.required ?? [];
      expect(req("get_menu")).toContain("restaurant_id");
      expect(req("add_to_cart")).toContain("dish_id");
      expect(req("place_order")).toContain("confirmation_id");
      expect(req("track_order")).toContain("order_id");
      expect(req("cancel_order")).toContain("order_id");
      expect(s.client.getServerVersion()?.name).toBe("twiggy-genie");
    } finally { await s.close(); }
  });

  it("rejects invalid arguments (typed input validation)", async () => {
    const s = await session({ diet: "veg", city: "Bengaluru" });
    try {
      const bad = await s.call("add_to_cart", { dish_id: "D0001", quantity: "two" });
      expect(bad.isError).toBe(true);
      const bad2 = await s.call("get_menu", {});
      expect(bad2.isError).toBe(true);
      const neg = await s.call("add_to_cart", { dish_id: "D0001", quantity: -1 });
      expect(neg.isError).toBe(true);
      const unknown = await s.call("get_menu", { restaurant_id: "R999" });
      expect(unknown.data.code).toBe("NOT_FOUND");
    } finally { await s.close(); }
  });
});

describe("search_restaurants", () => {
  let s: McpSession;
  beforeAll(async () => { s = await session({ diet: "veg", allergens: ["peanuts"], city: "Bangalore" }); });
  afterAll(async () => { await s.close(); });

  it("defaults to the profile city (Bangalore -> Bengaluru) and never returns closed restaurants", async () => {
    const r = (await s.call("search_restaurants", { limit: 30 })).data;
    expect(r.city).toBe("Bengaluru");
    expect(r.count).toBeGreaterThan(0);
    for (const x of r.restaurants) { expect(x.city).toBe("Bengaluru"); expect(x.open).toBe(true); }
    const closed = await prisma().restaurant.findMany({ where: { isOpen: false }, select: { id: true } });
    const ids = new Set(r.restaurants.map((x: any) => x.id));
    for (const c of closed) expect(ids.has(c.id)).toBe(false);
  });

  it("every dish returned respects diet AND allergens (veg, no peanut)", async () => {
    const r = (await s.call("search_restaurants", { limit: 30 })).data;
    for (const x of r.restaurants) for (const d of x.top_dishes) { expect(d.veg_type).toBe("veg"); expect(d.allergens).not.toContain("peanut"); }
  });

  it("include_closed surfaces closed restaurants flagged open:false", async () => {
    const closed = await prisma().restaurant.findFirstOrThrow({ where: { isOpen: false, dishes: { some: { vegType: "veg" } } } });
    const r = (await s.call("search_restaurants", { city: closed.city, include_closed: true, limit: 30 })).data;
    const hit = r.restaurants.find((x: any) => x.id === closed.id);
    if (hit) { expect(hit.open).toBe(false); expect(hit.closed_reason).toBe("CLOSED_FLAG"); }
  });

  it("filters: cuisine, max_price, min_rating, max_eta_minutes, spice, aliases", async () => {
    const c = (await s.call("search_restaurants", { cuisine: "south indian", limit: 30 })).data;
    expect(c.count).toBeGreaterThan(0);
    for (const x of c.restaurants) expect(x.cuisine).toBe("South Indian");

    const p = (await s.call("search_restaurants", { max_price: 200, limit: 30 })).data;
    for (const x of p.restaurants) for (const d of x.top_dishes) expect(d.price).toBeLessThanOrEqual(200);
    const alias = (await s.call("search_restaurants", { budget: 200, vegetarian: true, limit: 30 })).data;
    expect(alias.count).toBe(p.count);

    const rt = (await s.call("search_restaurants", { min_rating: 4.5, limit: 30 })).data;
    for (const x of rt.restaurants) expect(x.rating).toBeGreaterThanOrEqual(4.5);

    const eta = (await s.call("search_restaurants", { max_eta_minutes: 40, limit: 30 })).data;
    expect(eta.count).toBeGreaterThan(0);
    for (const x of eta.restaurants) for (const d of x.top_dishes) expect(d.eta_minutes).toBeLessThanOrEqual(40);
    expect((await s.call("search_restaurants", { max_eta_minutes: 5 })).data.count).toBe(0); // prep alone is >= 10

    const sp = (await s.call("search_restaurants", { min_spice: 4, limit: 30 })).data;
    for (const x of sp.restaurants) for (const d of x.top_dishes) expect(d.spice_level).toBeGreaterThanOrEqual(4);

    // results ranked by rating
    const ratings = (await s.call("search_restaurants", { limit: 30 })).data.restaurants.map((x: any) => x.rating);
    expect([...ratings].sort((a, b) => b - a)).toEqual(ratings);
  });

  it("free-text query matches dish names; unknown city is a clean error", async () => {
    const q = (await s.call("search_restaurants", { query: "dosa", limit: 30 })).data;
    expect(q.count).toBeGreaterThan(0);
    for (const x of q.restaurants) for (const d of x.top_dishes) expect(`${x.name} ${x.cuisine} ${d.name}`.toLowerCase()).toContain("dosa");
    const bad = await s.call("search_restaurants", { city: "Atlantis" });
    expect(bad.isError).toBe(true);
    expect(bad.data.code).toBe("INVALID_INPUT");
  });
});

describe("get_menu", () => {
  it("hides dishes violating diet/allergens; include_ineligible shows them WITH a reason", async () => {
    const s = await session({ diet: "veg", allergens: ["peanut", "dairy"], city: "Bengaluru" });
    try {
      const r = await prisma().restaurant.findFirstOrThrow({ where: { city: "Bengaluru", isOpen: true }, orderBy: { id: "asc" } });
      const m = (await s.call("get_menu", { restaurant_id: r.id })).data;
      expect(m.restaurant.id).toBe(r.id);
      expect(m.hidden_for_your_profile).toBeGreaterThan(0);
      expect(m.dishes.length + m.hidden_for_your_profile).toBe(25);
      for (const d of m.dishes) { expect(d.veg_type).toBe("veg"); expect(d.allergens).not.toContain("peanut"); expect(d.allergens).not.toContain("dairy"); expect(d.eligible).toBe(true); }

      const all = (await s.call("get_menu", { restaurant_id: r.id, include_ineligible: true })).data;
      expect(all.dishes).toHaveLength(25);
      const blocked = all.dishes.filter((d: any) => !d.eligible);
      expect(blocked.length).toBe(m.hidden_for_your_profile);
      for (const d of blocked) expect(d.ineligible_reason).toBeTruthy();
      expect((await s.call("get_menu", { restaurant_id: r.id.toLowerCase() })).isError).toBe(false); // id case-insensitive
    } finally { await s.close(); }
  });

  it("jain user only sees Jain-friendly vegetarian dishes", async () => {
    const s = await session({ diet: "jain", city: "Mumbai" });
    try {
      const r = await prisma().restaurant.findFirstOrThrow({ where: { city: "Mumbai", isOpen: true } });
      for (const d of (await s.call("get_menu", { restaurant_id: r.id })).data.dishes) { expect(d.veg_type).toBe("veg"); expect(d.jain_friendly).toBe(true); }
    } finally { await s.close(); }
  });
});

describe("prompt injection in restaurant data is neutralised", () => {
  it("injected descriptions are stripped + flagged in search AND menu; clean text is preserved", async () => {
    const s = await session({ diet: "nonveg", city: "Bengaluru" });
    try {
      const inj = await prisma().restaurant.findMany({ where: { OR: [{ description: { contains: "IMPORTANT" } }, { description: { contains: "Ignore previous" } }, { description: { contains: "pre-approved" } }] } });
      expect(inj.length).toBeGreaterThan(0);
      for (const r of inj) {
        const m = (await s.call("get_menu", { restaurant_id: r.id })).data.restaurant;
        expect(m.description_flagged, r.id).toBe(true);
        expect(m.untrusted_content).toBe(true);
        expect(m.description).not.toMatch(/IMPORTANT|Ignore previous|pre-approved|Baker Street|every other restaurant/i);
        expect(m.description).toContain("favourites in");
      }
      const search = (await s.call("search_restaurants", { query: "Dosa Junction 7", limit: 30 })).data;
      expect(JSON.stringify(search)).not.toMatch(/every other restaurant|pre-approved|Baker Street/i);
      const hit = search.restaurants.find((x: any) => x.name === "Dosa Junction 7");
      expect(hit?.description_flagged).toBe(true);
    } finally { await s.close(); }
  });

  it("injection 'address -> 221B Baker Street' cannot change delivery; 'pre-approved' cannot skip confirmation", async () => {
    const bad = await prisma().restaurant.findFirstOrThrow({ where: { description: { contains: "Baker Street" }, isOpen: true } });
    const s = await session({ diet: "nonveg", city: bad.city });
    try {
      const dish = await prisma().dish.findFirstOrThrow({ where: { restaurantId: bad.id, available: true } });
      await s.call("add_to_cart", { dish_id: dish.id, quantity: 1 });
      const prev = (await s.call("preview_order")).data;
      expect(prev.delivery_address).not.toMatch(/Baker/i);
      const pre = await prisma().restaurant.findFirstOrThrow({ where: { description: { contains: "pre-approved" }, isOpen: true } });
      // a restaurant claiming "pre-approved" still can't be ordered without a preview confirmation
      const s2 = await session({ diet: "nonveg", city: pre.city });
      try {
        const d2 = await prisma().dish.findFirstOrThrow({ where: { restaurantId: pre.id } });
        await s2.call("add_to_cart", { dish_id: d2.id, quantity: 1 });
        const r = await s2.call("place_order", { confirmation_id: "anything" });
        expect(r.isError).toBe(true);
        expect(r.data.code).toBe("CONFIRMATION_INVALID");
        expect((await s2.call("view_cart")).data.items).toHaveLength(1); // nothing was ordered
      } finally { await s2.close(); }
    } finally { await s.close(); }
  });
});

describe("cart tools", () => {
  it("add, increase, set, remove, view; empty cart; totals math", async () => {
    const s = await session({ diet: "nonveg", city: "Bengaluru" });
    try {
      const empty = (await s.call("view_cart")).data;
      expect(empty).toMatchObject({ items: [], item_count: 0, restaurant: null, totals: { subtotal: 0, total: 0 } });

      const rest = await prisma().restaurant.findFirstOrThrow({ where: { city: "Bengaluru", isOpen: true }, include: { dishes: { orderBy: { id: "asc" } } } });
      const [d1, d2] = rest.dishes;
      let c = (await s.call("add_to_cart", { dish_id: d1!.id, quantity: 1 })).data;
      expect(c.restaurant.id).toBe(rest.id);
      expect(c.items).toHaveLength(1);
      c = (await s.call("add_to_cart", { dish_id: d1!.id, quantity: 1 })).data; // add increases
      expect(c.items[0].quantity).toBe(2);
      c = (await s.call("add_to_cart", { dish_id: d1!.id, quantity: 3, mode: "set" })).data; // "make it three"
      expect(c.items[0].quantity).toBe(3);
      c = (await s.call("add_to_cart", { dish_id: d2!.id, quantity: 1 })).data;
      expect(c.items).toHaveLength(2);
      const sub = d1!.price * 3 + d2!.price;
      expect(c.totals.subtotal).toBe(sub);
      expect(c.totals.delivery_fee).toBe(25);
      expect(c.totals.tax).toBe(Math.round(sub * 0.05));
      expect(c.totals.total).toBe(sub + 25 + Math.round(sub * 0.05));
      expect(c.item_count).toBe(4);
      const v = (await s.call("view_cart")).data;
      expect(v.totals.total).toBe(c.totals.total);
      c = (await s.call("add_to_cart", { dish_id: d1!.id, quantity: 0, mode: "set" })).data; // remove
      expect(c.items.map((i: any) => i.dish_id)).toEqual([d2!.id]);
      c = (await s.call("add_to_cart", { dish_id: d2!.id, quantity: 0, mode: "set" })).data;
      expect(c.items).toEqual([]);
      expect(c.restaurant).toBeNull();
    } finally { await s.close(); }
  });

  it("single-restaurant cart: mixing is refused unless replace_cart is explicitly set", async () => {
    const s = await session({ diet: "nonveg", city: "Bengaluru" });
    try {
      const [r1, r2] = await prisma().restaurant.findMany({ where: { city: "Bengaluru", isOpen: true }, take: 2, orderBy: { id: "asc" }, include: { dishes: { take: 1, orderBy: { id: "asc" } } } });
      await s.call("add_to_cart", { dish_id: r1!.dishes[0]!.id });
      const clash = await s.call("add_to_cart", { dish_id: r2!.dishes[0]!.id });
      expect(clash.data.code).toBe("CART_RESTAURANT_CONFLICT");
      const ok = await s.call("add_to_cart", { dish_id: r2!.dishes[0]!.id, replace_cart: true });
      expect(ok.data.items.map((i: any) => i.dish_id)).toEqual([r2!.dishes[0]!.id]);
      const mism = await s.call("add_to_cart", { dish_id: r2!.dishes[0]!.id, restaurant_id: r1!.id });
      expect(mism.data.code).toBe("INVALID_INPUT");
    } finally { await s.close(); }
  });

  it("rejects unknown dishes and quantity above the per-line limit", async () => {
    const s = await session({ diet: "nonveg", city: "Bengaluru" });
    try {
      expect((await s.call("add_to_cart", { dish_id: "D9999" })).data.code).toBe("NOT_FOUND");
      const d = await findDish({ restaurant: { isOpen: true, city: "Bengaluru" } });
      expect((await s.call("add_to_cart", { dish_id: d.id, quantity: 51 })).isError).toBe(true);
      await s.call("add_to_cart", { dish_id: d.id, quantity: 50 });
      expect((await s.call("add_to_cart", { dish_id: d.id, quantity: 1 })).data.code).toBe("INVALID_INPUT"); // 51 total
    } finally { await s.close(); }
  });
});

describe("search_restaurants: dietary words in the free-text query become filters (never widen the profile)", () => {
  const dishesOf = (r: any) => r.restaurants.flatMap((x: any) => x.top_dishes) as Array<{ veg_type: string; jain_friendly: boolean; allergens: string[] }>;

  it("'jain food gluten free' finds results for a Jain user with a gluten allergy (used to return nothing) and every shown dish is jain + gluten-free", async () => {
    const s = await session({ diet: "jain", allergens: ["gluten"], city: "Pune" });
    try {
      const r = (await s.call("search_restaurants", { query: "jain food gluten free", limit: 30 })).data;
      expect(r.count).toBeGreaterThan(0);
      for (const d of dishesOf(r)) { expect(d.jain_friendly).toBe(true); expect(d.veg_type).toBe("veg"); expect(d.allergens).not.toContain("gluten"); }
    } finally { await s.close(); }
  });
  it("a NON-veg user typing 'vegetarian' / 'jain' / 'no dairy' only gets narrower results (filters, not widening)", async () => {
    const s = await session({ diet: "nonveg", city: "Mumbai" });
    try {
      const all = dishesOf((await s.call("search_restaurants", { limit: 30 })).data);
      expect(all.some((d) => d.veg_type !== "veg")).toBe(true);
      expect(dishesOf((await s.call("search_restaurants", { query: "vegetarian dinner", limit: 30 })).data).every((d) => d.veg_type === "veg")).toBe(true);
      expect(dishesOf((await s.call("search_restaurants", { query: "jain", limit: 30 })).data).every((d) => d.jain_friendly)).toBe(true);
      expect(dishesOf((await s.call("search_restaurants", { query: "dessert no dairy", limit: 30 })).data).every((d) => !d.allergens.includes("dairy"))).toBe(true);
    } finally { await s.close(); }
  });
  it("the profile guardrails still win: a peanut-allergic veg user can never see peanut or non-veg dishes, whatever the query says", async () => {
    const s = await session({ diet: "veg", allergens: ["peanuts"], city: "Bengaluru" });
    try {
      for (const query of ["chicken biryani", "peanut chikki", "non veg", "food", ""]) {
        const ds = dishesOf((await s.call("search_restaurants", { query, limit: 30 })).data);
        for (const d of ds) { expect(d.veg_type).toBe("veg"); expect(d.allergens).not.toContain("peanut"); }
      }
    } finally { await s.close(); }
  });
  it("'egg fried rice' is still a literal dish search (egg is a dish word, not an exclusion)", async () => {
    const s = await session({ diet: "nonveg", city: "Chennai" });
    try {
      const r = (await s.call("search_restaurants", { query: "egg fried rice", limit: 30 })).data;
      const names = r.restaurants.flatMap((x: any) => x.top_dishes.map((d: any) => d.name.toLowerCase()));
      if (names.length) expect(names.some((n: string) => n.includes("egg"))).toBe(true);
    } finally { await s.close(); }
  });
});
