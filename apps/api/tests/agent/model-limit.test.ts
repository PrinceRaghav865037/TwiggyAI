// A spending limit is only ever the CUSTOMER's: their own words (parsed in code), or the validated limit the web app
// remembered for them. A max_total that the MODEL puts in a tool call is never trusted as the customer's budget: it is
// dropped before the call, so a guessed number can neither be enforced nor remembered. The profile budget is enforced
// by the server either way, and nothing here can loosen it.
//
// No database, no network: a scripted model and a fake MCP connection.
import { describe, expect, it } from "vitest";
import { runAgent, type AgentEvent } from "../../src/agent/agent.js";
import { FakeMcp, ScriptedLlm, U } from "./fakes.js";

const user = { id: "u1", email: "x@y.z", name: "N", city: "Bengaluru" as const, diet: "veg" as const, allergens: [] as string[], defaultBudget: 400 };
type Call = { name: string; input: Record<string, unknown> };

async function turn(calls: Call[], history: ReturnType<typeof U>[], opts: { restoredLimit?: unknown; baseLimit?: number | null } = {}) {
  const mcp = new FakeMcp();
  const llm = new ScriptedLlm([() => ({ tools: calls }), () => ({ text: "ok" })]);
  const ev: AgentEvent[] = [];
  await runAgent({ llm, mcp, user }, history, (e) => ev.push(e), { maxSteps: 6, maxTokens: 100, ...opts } as never);
  const toolCalls = ev.filter((e): e is Extract<AgentEvent, { type: "tool_call" }> => e.type === "tool_call");
  const done = ev.at(-1) as Extract<AgentEvent, { type: "done" }>;
  return { mcp, toolCalls, done };
}
const has = (o: object, k: string) => Object.prototype.hasOwnProperty.call(o, k);
const THREE = (max_total: unknown): Call[] => [
  { name: "add_to_cart", input: { dish_id: "D0001", max_total } },
  { name: "view_cart", input: { max_total } },
  { name: "preview_order", input: { max_total } },
];

describe("with no customer limit, a max_total the model invents is dropped and nothing is remembered", () => {
  it("add_to_cart, view_cart and preview_order reach the server WITHOUT it; the trace and done event carry no limit", async () => {
    const r = await turn(THREE(150), [U("add the idli sambar and show me the summary")]);
    expect(r.mcp.calls.map((c) => has(c.args, "max_total"))).toEqual([false, false, false]);
    expect(r.toolCalls.map((e) => has(e.input, "max_total"))).toEqual([false, false, false]);
    expect(r.toolCalls.map((e) => has(e, "stated_limit"))).toEqual([false, false, false]);
    expect(r.done.stated_limit).toBeNull();
  });

  it.each([150, 1, 5000, 1e9, 0, -5, "50", "under 100", null, true, { n: 1 }, [250]])("model value %j is dropped", async (v) => {
    const r = await turn([{ name: "add_to_cart", input: { dish_id: "D0001", max_total: v } }], [U("add the idli sambar")]);
    expect(has(r.mcp.calls[0]!.args, "max_total")).toBe(false);
    expect(has(r.toolCalls[0]!, "stated_limit")).toBe(false);
    expect(r.done.stated_limit).toBeNull();
  });

  it("the model's other arguments are kept exactly", async () => {
    const r = await turn([{ name: "add_to_cart", input: { dish_id: "D0001", quantity: 2, allow_over_budget: false, max_total: 100 } }], [U("two idli sambar")]);
    expect(r.mcp.calls[0]!.args).toEqual({ dish_id: "D0001", quantity: 2, allow_over_budget: false });
  });

  it.each([
    "order something spicy", "I'm so hungry", "add 2 idli sambar", "make it 100% veg", "keep it under 30 minutes",
    "I paid 300 rupees including tax last week", "dinner for 4 people", "something under 500 calories please", "50 percent spice",
  ])("a message with no budget (%j) leaves the model's guess dropped and nothing stored", async (msg) => {
    const r = await turn([{ name: "add_to_cart", input: { dish_id: "D0001", max_total: 120 } }], [U(msg)]);
    expect(has(r.mcp.calls[0]!.args, "max_total")).toBe(false);
    expect(r.done.stated_limit).toBeNull();
  });
});

describe("with an explicit customer budget, only THAT number is used, whatever the model passes", () => {
  it.each([
    "something under 250", "my total budget is ₹250 including delivery and GST", "budget: 250", "keep it at 250 including delivery", "I have ₹250 total",
  ])("%j -> 250 on all three tools, reported as the stated limit", async (msg) => {
    const r = await turn(THREE(100), [U(msg)]);
    expect(r.mcp.calls.map((c) => c.args.max_total)).toEqual([250, 250, 250]);
    expect(r.toolCalls.map((e) => e.stated_limit)).toEqual([250, 250, 250]);
    expect(r.done.stated_limit).toBe(250);
  });

  it.each([100, 9999, "50", null, -1])("a model value %j neither loosens nor tightens it", async (v) => {
    const r = await turn([{ name: "add_to_cart", input: { dish_id: "D0001", max_total: v } }], [U("dosa under 250")]);
    expect(r.mcp.calls[0]!.args.max_total).toBe(250);
    expect(r.toolCalls[0]!.stated_limit).toBe(250);
    expect(r.toolCalls[0]!.input.max_total).toBe(250);
  });

  it("the latest explicit statement wins, not the model's number", async () => {
    const r = await turn([{ name: "preview_order", input: { max_total: 500 } }], [U("budget 400"), { role: "assistant", content: [{ type: "text", text: "ok" }] }, U("actually keep it under 180")]);
    expect(r.mcp.calls[0]!.args.max_total).toBe(180);
    expect(r.done.stated_limit).toBe(180);
  });
});

describe("a validated restored limit is trusted; a forged one and the model's guess are not", () => {
  it("restored 250 + model 100 -> 250", async () => {
    const r = await turn(THREE(100), [U("add the idli sambar")], { restoredLimit: 250 });
    expect(r.mcp.calls.map((c) => c.args.max_total)).toEqual([250, 250, 250]);
    expect(r.toolCalls.map((e) => e.stated_limit)).toEqual([250, 250, 250]);
    expect(r.done.stated_limit).toBe(250);
  });
  it.each([5000, 400, 401, "250", -250, null])("forged restored %j + model 100 -> nothing attached, nothing remembered", async (forged) => {
    const r = await turn([{ name: "add_to_cart", input: { dish_id: "D0001", max_total: 100 } }], [U("add the idli sambar")], { restoredLimit: forged });
    expect(has(r.mcp.calls[0]!.args, "max_total")).toBe(false);
    expect(has(r.toolCalls[0]!, "stated_limit")).toBe(false);
    expect(r.done.stated_limit).toBeNull();
  });
  it("a limit trimmed out of the history (baseLimit) still counts, and the model still cannot change it", async () => {
    const r = await turn([{ name: "add_to_cart", input: { dish_id: "D0001", max_total: 90 } }], [U("add the idli sambar")], { baseLimit: 300 });
    expect(r.mcp.calls[0]!.args.max_total).toBe(300);
    expect(r.done.stated_limit).toBe(300);
  });
});

describe("only the three limit-aware tools are touched", () => {
  it("search_restaurants, get_menu and track_order pass through unchanged and never report a limit", async () => {
    const calls: Call[] = [
      { name: "search_restaurants", input: { query: "dosa", max_total: 99 } },
      { name: "get_menu", input: { restaurant_id: "R001", max_total: 99 } },
      { name: "track_order", input: { order_id: "TW-1" } },
    ];
    const r = await turn(calls, [U("find a dosa under 250")]);
    expect(r.mcp.calls.map((c) => c.args)).toEqual(calls.map((c) => c.input));
    expect(r.toolCalls.map((e) => has(e, "stated_limit"))).toEqual([false, false, false]);
    expect(r.done.stated_limit).toBe(250); // the customer's own limit is still known for the cart calls that follow
  });
});
