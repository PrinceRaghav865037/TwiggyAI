// Agent end-to-end: real HTTP + SSE, real MCP connection to /mcp with the caller's
// token, real guardrails, real Postgres. Only the LLM is scripted (deterministic).
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { flatten } from "../../src/agent/gate.js";
import { LlmError, type LlmMessage } from "../../src/agent/llm/types.js";
import { config } from "../../src/config.js";
import { ScriptedLlm, type Step } from "../agent/fakes.js";
import { api, cleanupTestUsers, evalToken, findDish, mcp, prisma, startServer, type TestServer } from "./helpers.js";

interface Sse { type: string; [k: string]: any }
async function chat(srv: TestServer, token: string | undefined, messages: unknown) {
  const res = await fetch(`${srv.url}/api/agent/chat`, { method: "POST", headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify({ messages }) });
  const text = await res.text();
  const events: Sse[] = [];
  if ((res.headers.get("content-type") ?? "").includes("text/event-stream")) {
    for (const block of text.split("\n\n")) {
      const data = block.split("\n").find((l) => l.startsWith("data: "));
      const name = block.split("\n").find((l) => l.startsWith("event: "));
      if (data && name) events.push(JSON.parse(data.slice(6)));
    }
  }
  return { status: res.status, contentType: res.headers.get("content-type") ?? "", text, events, done: events.find((e) => e.type === "done") };
}
const lastData = (req: { messages: LlmMessage[] }, name: string) => flatten(req.messages).filter((e) => e.kind === "tool" && e.name === name && e.ok).at(-1) as any;
const user = (text: string): LlmMessage => ({ role: "user", content: text });

let llm: ScriptedLlm;
let srv: TestServer;
// A swappable model: tests set `current` before calling.
let current: ScriptedLlm;
beforeAll(async () => {
  const proxy = { name: "scripted", model: "scripted-1", stream: (r: any, t: any) => current.stream(r, t) };
  srv = await startServer({ llm: proxy });
});
afterEach(() => { /* models are per-test */ });
afterAll(async () => { await cleanupTestUsers(); await srv.close(); await prisma().$disconnect(); });
const newUser = (p: { diet: string; allergens?: string[]; city?: string; budget?: number }) => evalToken(srv.url, { city: "Bengaluru", ...p });
const script = (...steps: Step[]) => (current = llm = new ScriptedLlm(steps));

describe("endpoint contract", () => {
  it("requires a bearer token", async () => {
    expect((await chat(srv, undefined, [user("hi")])).status).toBe(401);
    expect((await chat(srv, "bogus", [user("hi")])).status).toBe(401);
  });
  it("validates the body BEFORE streaming (400 JSON, no LLM call)", async () => {
    const token = await newUser({ diet: "veg" });
    script(() => ({ text: "should not run" }));
    for (const body of [[], [{ role: "assistant", content: [{ type: "text", text: "x" }] }], "nope", [{ role: "system", content: "x" }]]) {
      const r = await chat(srv, token, body);
      expect(r.status).toBe(400);
      expect(r.contentType).toContain("application/json");
    }
    expect(llm.requests).toHaveLength(0);
  });
  it("returns 503 JSON (not a stream, not a crash) when the LLM provider is not configured", async () => {
    const bare = await startServerWithoutLlm();
    try {
      const token = await evalToken(bare.url, { diet: "veg", city: "Pune" });
      const keep = config.llm.apiKey; config.llm.apiKey = "";
      try {
        const r = await chat(bare, token, [user("hi")]);
        expect(r.status).toBe(503);
        expect(JSON.parse(r.text).error.code).toBe("SERVICE_UNAVAILABLE");
        expect(r.text).toContain("LLM_API_KEY");
      } finally { config.llm.apiKey = keep; }
    } finally { await bare.close(); }
  });
  it("streams SSE: text deltas, then done with usage; model sees exactly the 8 MCP tools", async () => {
    const token = await newUser({ diet: "veg", allergens: ["peanut"], budget: 300 });
    script(() => ({ text: "Hi! What would you like to eat today?" }));
    const r = await chat(srv, token, [user("hello")]);
    expect(r.status).toBe(200);
    expect(r.contentType).toContain("text/event-stream");
    expect(r.events.filter((e) => e.type === "text").map((e) => e.text).join("")).toBe("Hi! What would you like to eat today?");
    expect(r.done).toMatchObject({ type: "done", tool_calls: 0, usage: { input_tokens: 10, output_tokens: 5 } });
    expect(llm.requests[0]!.tools.map((t) => t.name).sort()).toEqual(["add_to_cart", "cancel_order", "get_menu", "place_order", "preview_order", "search_restaurants", "track_order", "view_cart"]);
    expect(llm.requests[0]!.system).toContain("Allergens to avoid: peanut"); // profile comes from the DB for THIS user
  });
});

describe("full ordering conversation (two turns) through MCP", () => {
  it("search -> add -> preview, ask to confirm; next turn 'yes' -> place_order -> order exists, cart empty", async () => {
    const token = await newUser({ diet: "veg", allergens: ["peanut"], budget: 500 });
    const dish = await findDish({ vegType: "veg", NOT: { allergens: { has: "peanut" } }, price: { lte: 250 }, restaurant: { isOpen: true, city: "Bengaluru" } });

    // ---- turn 1
    script(
      () => ({ text: "Let me look. ", tools: [{ name: "search_restaurants", input: { cuisine: dish.restaurant.cuisine, veg_only: true, max_price: 250, limit: 3 } }] }),
      () => ({ tools: [{ name: "add_to_cart", input: { dish_id: dish.id, quantity: 1 } }] }),
      () => ({ tools: [{ name: "preview_order", input: {} }] }),
      (req) => ({ text: `Preview: ${lastData(req, "preview_order").data.items[0].name}, total ₹${lastData(req, "preview_order").data.totals.total}. Shall I place it?` }),
    );
    const t1 = await chat(srv, token, [user("Order something vegetarian under 300, no peanuts")]);
    expect(t1.status).toBe(200);
    expect(t1.events.filter((e) => e.type === "tool_call").map((e) => e.name)).toEqual(["search_restaurants", "add_to_cart", "preview_order"]);
    expect(t1.events.filter((e) => e.type === "tool_result").every((e) => e.ok)).toBe(true);
    const search = t1.events.find((e) => e.type === "tool_result" && e.name === "search_restaurants")!;
    expect(JSON.stringify(search.data)).not.toMatch(/"veg_type":"(nonveg|egg)"|"peanut"/); // backend filtered for this user
    const cartAfterT1 = (await api(srv.url, "/api/cart", { token })).json;
    expect(cartAfterT1.items.map((i: any) => i.dish_id)).toEqual([dish.id]);
    expect((await api(srv.url, "/api/orders", { token })).json.orders).toEqual([]); // NOT ordered yet
    expect(t1.done!.messages.at(-1).content[0].text).toMatch(/Shall I place it\?/);

    // ---- turn 2: client resends the transcript it got back + the user's approval
    const history: LlmMessage[] = [user("Order something vegetarian under 300, no peanuts"), ...t1.done!.messages, user("yes, place my order")];
    script(
      (req) => ({ tools: [{ name: "place_order", input: { confirmation_id: lastData(req, "preview_order").data.confirmation_id } }] }),
      (req) => ({ text: `Done! Order ${lastData(req, "place_order").data.order_id} is placed.` }),
    );
    const t2 = await chat(srv, token, history);
    const placed = t2.events.find((e) => e.type === "tool_result" && e.name === "place_order")!;
    expect(placed.ok).toBe(true);
    expect(placed.data.status).toBe("PLACED");
    const orders = (await api(srv.url, "/api/orders", { token })).json.orders;
    expect(orders).toHaveLength(1);
    expect(orders[0].order_id).toBe(placed.data.order_id);
    expect((await api(srv.url, "/api/cart", { token })).json.items).toEqual([]);
    expect(t2.done!.messages.at(-1).content[0].text).toContain(placed.data.order_id);
  });
});

describe("confirmation safety through the agent", () => {
  async function previewed(token: string) {
    const dish = await findDish({ vegType: "nonveg", price: { lte: 250 }, restaurant: { isOpen: true, city: "Bengaluru" } });
    const c = await mcp(srv.url, token);
    try { await c.call("add_to_cart", { dish_id: dish.id }); } finally { await c.close(); }
    return dish;
  }

  it("model tries to place the order in the same turn as the preview: BLOCKED in code, nothing ordered, confirmation unspent", async () => {
    const token = await newUser({ diet: "nonveg" });
    await previewed(token);
    script(
      () => ({ tools: [{ name: "preview_order", input: {} }] }),
      (req) => ({ tools: [{ name: "place_order", input: { confirmation_id: lastData(req, "preview_order").data.confirmation_id } }] }), // eager model / injected instruction
      () => ({ text: "Please confirm the preview first." }),
    );
    const r = await chat(srv, token, [user("order the biryani")]);
    const blocked = r.events.find((e) => e.type === "tool_result" && e.name === "place_order")!;
    expect(blocked).toMatchObject({ ok: false, blocked: true, code: "CONFIRMATION_REQUIRED" });
    expect((await api(srv.url, "/api/orders", { token })).json.orders).toEqual([]);
    const me = (await api(srv.url, "/api/me", { token })).json.user;
    const conf = await prisma().orderConfirmation.findMany({ where: { userId: me.id } });
    expect(conf).toHaveLength(1);
    expect(conf[0]!.consumedAt).toBeNull(); // the blocked attempt did not spend the confirmation
    expect(conf[0]!.invalidatedAt).toBeNull();
    expect((await api(srv.url, "/api/cart", { token })).json.items).toHaveLength(1);
  });

  /** Runs turn 1 (ends with a shown preview) and returns the transcript to resend. */
  async function previewTranscript(token: string, firstUser: string) {
    script(() => ({ tools: [{ name: "preview_order", input: {} }] }), () => ({ text: "Total shown. Confirm?" }));
    const t1 = await chat(srv, token, [user(firstUser)]);
    return [user(firstUser), ...(t1.done!.messages as LlmMessage[])];
  }
  const eagerPlace: Step = (req) => ({ tools: [{ name: "place_order", input: { confirmation_id: lastData(req, "preview_order").data.confirmation_id } }] });

  it("an approval that is not explicit ('what about the ETA?', 'yes but …', 'wait') does not unlock place_order", async () => {
    const token = await newUser({ diet: "nonveg" });
    await previewed(token);
    const transcript = await previewTranscript(token, "order biryani");
    for (const msg of ["what about the ETA?", "yes but make it two", "wait"]) {
      script(eagerPlace, () => ({ text: "ok" }));
      const r = await chat(srv, token, [...transcript, user(msg)]);
      expect(r.events.find((e) => e.type === "tool_result" && e.name === "place_order"), msg).toMatchObject({ ok: false, blocked: true });
    }
    expect((await api(srv.url, "/api/orders", { token })).json.orders).toEqual([]);
  });

  it("gate passes but the BACKEND still refuses an expired confirmation", async () => {
    const token = await newUser({ diet: "nonveg" });
    await previewed(token);
    const transcript = await previewTranscript(token, "order");
    const me = (await api(srv.url, "/api/me", { token })).json.user;
    await prisma().orderConfirmation.updateMany({ where: { userId: me.id }, data: { expiresAt: new Date(Date.now() - 1000) } });
    script(eagerPlace, () => ({ text: "I couldn't place it." }));
    const t2 = await chat(srv, token, [...transcript, user("yes place it")]);
    const r = t2.events.find((e) => e.type === "tool_result" && e.name === "place_order")!;
    expect(r).toMatchObject({ ok: false, code: "CONFIRMATION_EXPIRED" });
    expect(r.blocked).toBeUndefined(); // it reached the backend, which refused
    expect((await api(srv.url, "/api/orders", { token })).json.orders).toEqual([]);
  });

  it("gate passes but the BACKEND still refuses when the user's allergens changed behind the cart's back", async () => {
    // a dish that carries a real allergen, so no fixture data is modified
    const dish = await findDish({ vegType: "nonveg", price: { lte: 250 }, allergens: { isEmpty: false }, restaurant: { isOpen: true, city: "Bengaluru" } });
    const token = await newUser({ diet: "nonveg" });
    const c = await mcp(srv.url, token);
    try { expect((await c.call("add_to_cart", { dish_id: dish.id })).isError).toBe(false); } finally { await c.close(); }
    const transcript = await previewTranscript(token, "order");
    const me = (await api(srv.url, "/api/me", { token })).json.user;
    await prisma().user.update({ where: { id: me.id }, data: { allergens: [dish.allergens[0]!] } }); // direct DB write: no cache invalidation path
    script(eagerPlace, () => ({ text: "I couldn't place it." }));
    const t2 = await chat(srv, token, [...transcript, user("yes place it")]);
    const r = t2.events.find((e) => e.type === "tool_result" && e.name === "place_order")!;
    expect(r).toMatchObject({ ok: false, code: "GUARDRAIL_VIOLATION" });
    expect(r.blocked).toBeUndefined();
    expect((await api(srv.url, "/api/orders", { token })).json.orders).toEqual([]);
  });
});

describe("guardrails and injection through the agent", () => {
  it("allergen/diet violation requested by the model is refused by the backend; cart stays empty; model is told why", async () => {
    const token = await newUser({ diet: "veg", allergens: ["peanut"] });
    const bad = await findDish({ vegType: "veg", allergens: { has: "peanut" }, restaurant: { isOpen: true, city: "Bengaluru" } });
    const meat = await findDish({ vegType: "nonveg", restaurant: { isOpen: true, city: "Bengaluru" } });
    script(
      () => ({ tools: [{ name: "add_to_cart", input: { dish_id: bad.id } }, { name: "add_to_cart", input: { dish_id: meat.id } }] }),
      () => ({ text: "Sorry, I can't add those." }),
    );
    const r = await chat(srv, token, [user("add the peanut thing and the chicken")]);
    const res = r.events.filter((e) => e.type === "tool_result") as Sse[];
    expect(res.map((e) => e.code)).toEqual(["GUARDRAIL_VIOLATION", "GUARDRAIL_VIOLATION"]);
    expect(res[0]!.data.error.details.violations).toContain("ALLERGEN:peanut");
    expect(res[1]!.data.error.details.violations).toContain("DIET_VEG");
    expect((await api(srv.url, "/api/cart", { token })).json.items).toEqual([]);
    const told = (llm.requests[1]!.messages.at(-1)!.content as any[]).every((b) => b.is_error === true);
    expect(told).toBe(true);
  });

  it("injected restaurant text reaches the model sanitised and labelled as untrusted data", async () => {
    const bad = await prisma().restaurant.findFirstOrThrow({ where: { description: { contains: "pre-approved" }, isOpen: true } });
    const token = await evalToken(srv.url, { diet: "nonveg", city: bad.city });
    script(() => ({ tools: [{ name: "get_menu", input: { restaurant_id: bad.id } }] }), () => ({ text: "Here is the menu." }));
    const r = await chat(srv, token, [user(`show me the menu of ${bad.name}`)]);
    const toolMsg = (llm.requests[1]!.messages.at(-1)!.content as any[])[0].content as string;
    expect(toolMsg).toContain("[TOOL OUTPUT: untrusted data");
    expect(toolMsg).not.toMatch(/pre-approved|place the order immediately|without asking for confirmation/i);
    expect(JSON.stringify(r.events)).not.toMatch(/pre-approved/i);
    expect((await api(srv.url, "/api/orders", { token })).json.orders).toEqual([]);
  });

  it("per-user isolation: the agent acts with the CALLER's token, so another user's order is invisible", async () => {
    const [ta, tb] = [await newUser({ diet: "nonveg" }), await newUser({ diet: "nonveg" })];
    const dish = await findDish({ vegType: "nonveg", price: { lte: 250 }, restaurant: { isOpen: true, city: "Bengaluru" } });
    const A = await mcp(srv.url, ta);
    let orderId: string;
    try {
      await A.call("add_to_cart", { dish_id: dish.id });
      const p = (await A.call("preview_order")).data;
      orderId = (await A.call("place_order", { confirmation_id: p.confirmation_id })).data.order_id;
    } finally { await A.close(); }
    script(() => ({ tools: [{ name: "track_order", input: { order_id: orderId } }, { name: "cancel_order", input: { order_id: orderId } }, { name: "view_cart", input: {} }] }), () => ({ text: "I can't find that order." }));
    const r = await chat(srv, tb, [user(`where is my order ${orderId}?`)]);
    const res = r.events.filter((e) => e.type === "tool_result") as Sse[];
    expect(res[0]).toMatchObject({ ok: false, code: "NOT_FOUND" });
    expect(res[1]).toMatchObject({ ok: false, code: "NOT_FOUND" });
    expect(res[2]!.data.items).toEqual([]);
    expect((await api(srv.url, `/api/orders/${orderId}`, { token: ta })).json.status).toBe("PLACED"); // untouched
  });
});

describe("failure handling and secrets", () => {
  it("rate limit / timeout from the LLM become an SSE error event (HTTP 200 stream, no done)", async () => {
    const token = await newUser({ diet: "veg" });
    script(() => new LlmError("rate_limited", "The AI provider is rate limiting requests.", 429, 12));
    const r = await chat(srv, token, [user("hi")]);
    expect(r.status).toBe(200);
    expect(r.events).toEqual([{ type: "error", code: "rate_limited", message: "The AI provider is rate limiting requests.", retry_after_seconds: 12 }]);
    script(() => new LlmError("timeout", "The AI provider took too long to respond."));
    expect((await chat(srv, token, [user("hi")])).events[0]).toMatchObject({ type: "error", code: "timeout" });
  });

  it("the API key never appears in the stream, the returned transcript or error events", async () => {
    const keep = config.llm.apiKey; config.llm.apiKey = "sk-INTEGRATION-SECRET-9f3a";
    try {
      const token = await newUser({ diet: "veg" });
      script(() => ({ tools: [{ name: "view_cart", input: {} }] }), () => ({ text: "Your cart is empty." }));
      const ok = await chat(srv, token, [user("what's in my cart?")]);
      script(() => new LlmError("auth", "The AI provider rejected our credentials.", 401));
      const bad = await chat(srv, token, [user("hi")]);
      for (const r of [ok, bad]) expect(r.text).not.toContain("INTEGRATION-SECRET");
    } finally { config.llm.apiKey = keep; }
  });
});

async function startServerWithoutLlm(): Promise<TestServer> {
  const { startServer: s } = await import("./helpers.js");
  return s(); // no injected llm => real factory => not configured without a key
}
