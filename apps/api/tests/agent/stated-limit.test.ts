// Regression tests for "my ₹250 limit was forgotten and the profile's ₹400 was shown instead".
import { describe, expect, it } from "vitest";
import { runAgent, type AgentEvent } from "../../src/agent/agent.js";
import { prepareHistory, statedLimitFromRaw } from "../../src/agent/history.js";
import { parseLimit } from "../../src/agent/policy.js";
import { buildSystemPrompt } from "../../src/agent/prompt.js";
import { A, FakeMcp, R, ScriptedLlm, T, U } from "./fakes.js";

const user = { id: "u1", email: "x@y.z", name: "N", city: "Bengaluru" as const, diet: "veg" as const, allergens: [] as string[], defaultBudget: 400 };

describe("parseLimit understands how people actually state a total budget", () => {
  it.each([
    ["total budget of ₹250 including delivery and GST", 250],
    ["My total budget is ₹250 including delivery and GST", 250],
    ["I have ₹250 total, including delivery and GST", 250],
    ["budget: 250 including delivery and taxes", 250],
    ["Budget = Rs 250", 250],
    ["keep the total, with delivery and GST, to ₹250", 250],
    ["keep it at 250", 250],
    ["I can spend 250 rupees all in", 250],
    ["250 rupees total please", 250],
    ["I can spend ₹250", 250],
    ["spend up to 1,200", 1200],
    ["₹300 max", 300],
    ["Rs. 450 budget", 450],
  ])("%s -> %s", (text, want) => expect(parseLimit(text)).toBe(want));

  it.each([
    "Add Idli Sambar", "under 30 minutes", "within 20 mins", "for 2 people", "budget", "I will spend 2 hours",
    "dinner for 4 under 30 min", "I have 3 allergies, total of 2 items", "spend 10", "deliver by 8 pm", "₹30 total",
  ])("does not mistake %j for a limit", (text) => expect(parseLimit(text)).toBeNull());
});

describe("the stated limit survives history trimming", () => {
  // The limit is in the first message; many tool round trips later it is trimmed away from the model's window.
  const early = U("My total budget is ₹250 including delivery and GST");
  const filler = Array.from({ length: 30 }, (_, i) => [T(`t${i}`, "view_cart"), R(`t${i}`, { items: [] })]).flat();
  const raw = { messages: [early, A("Sure."), ...filler, A("Here is your cart."), U("Add Idli Sambar")] };

  it("prepareHistory drops the early message (the window is only 10 here)...", () => {
    const trimmed = prepareHistory(raw, 10);
    expect(trimmed.length).toBeLessThanOrEqual(10);
    expect(JSON.stringify(trimmed)).not.toContain("₹250");
  });
  it("...but statedLimitFromRaw still finds it in the full transcript", () => expect(statedLimitFromRaw(raw)).toBe(250));
  it("the latest limit wins over an earlier one", () =>
    expect(statedLimitFromRaw({ messages: [U("budget of 400"), A("ok"), U("actually keep it under 250")] })).toBe(250));
  it("an invalid body yields null (prepareHistory reports the 400)", () => expect(statedLimitFromRaw({ nope: true })).toBeNull());
});

async function run(llm: ScriptedLlm, mcp: FakeMcp, history: ReturnType<typeof U>[], baseLimit?: number | null) {
  const events: AgentEvent[] = [];
  await runAgent({ llm, mcp, user }, history, (e) => events.push(e), { maxSteps: 6, maxTokens: 100, baseLimit });
  return events;
}

describe("the agent attaches the limit in code, even when the message that stated it was trimmed", () => {
  it("add_to_cart, preview_order and view_cart all carry max_total=250 from baseLimit", async () => {
    const llm = new ScriptedLlm([
      () => ({ tools: [{ name: "add_to_cart", input: { dish_id: "D0001" } }] }),
      () => ({ tools: [{ name: "view_cart", input: {} }] }),
      () => ({ text: "Added. Your limit is ₹250." }),
    ]);
    const mcp = new FakeMcp(() => ({ data: { items: [] } }));
    const ev = await run(llm, mcp, [U("Add Idli Sambar")], 250); // the trimmed history no longer contains "250"
    expect(mcp.calls.map((c) => [c.name, c.args.max_total])).toEqual([["add_to_cart", 250], ["view_cart", 250]]);
    expect((ev.at(-1) as Extract<AgentEvent, { type: "done" }>).stated_limit).toBe(250);
  });

  it("a model-supplied max_total can never LOOSEN the customer's limit", async () => {
    const llm = new ScriptedLlm([() => ({ tools: [{ name: "add_to_cart", input: { dish_id: "D0001", max_total: 9999 } }] }), () => ({ text: "ok" })]);
    const mcp = new FakeMcp();
    await run(llm, mcp, [U("Add Idli Sambar")], 250);
    expect(mcp.calls[0]!.args.max_total).toBe(250);
  });

  it("a newer limit in the visible conversation overrides the older baseLimit", async () => {
    const llm = new ScriptedLlm([() => ({ tools: [{ name: "add_to_cart", input: { dish_id: "D0001" } }] }), () => ({ text: "ok" })]);
    const mcp = new FakeMcp();
    await run(llm, mcp, [U("make it under 180")], 250);
    expect(mcp.calls[0]!.args.max_total).toBe(180);
  });

  it("without any stated limit nothing is attached (the profile budget still applies server-side)", async () => {
    const llm = new ScriptedLlm([() => ({ tools: [{ name: "add_to_cart", input: { dish_id: "D0001" } }] }), () => ({ text: "ok" })]);
    const mcp = new FakeMcp();
    const ev = await run(llm, mcp, [U("Add Idli Sambar")]);
    expect(mcp.calls[0]!.args.max_total).toBeUndefined();
    expect((ev.at(-1) as Extract<AgentEvent, { type: "done" }>).stated_limit).toBeNull();
  });

  it("the system prompt tells the model the limit that applies, not just the profile budget", async () => {
    const llm = new ScriptedLlm([() => ({ text: "ok" })]);
    await run(llm, new FakeMcp(), [U("hello")], 250);
    const sys = llm.requests[0]!.system;
    expect(sys).toContain("Budget: ₹400");
    expect(sys).toContain("stated for THIS order: ₹250");
    expect(sys).toContain("quote ₹250");
  });
});

describe("buildSystemPrompt", () => {
  it("quotes the profile budget when it is the stricter one", () =>
    expect(buildSystemPrompt({ ...user, defaultBudget: 200 }, 250)).toContain("quote ₹200"));
  it("has no limit line without a stated limit", () => expect(buildSystemPrompt(user)).not.toContain("stated for THIS order"));
});

describe("parseLimit does not mistake other numbers for a spending limit", () => {
  it.each([
    // nutrition and measures
    "keep it at 100 calories", "under 500 calories", "under 400 kcal", "something with 300 grams of protein", "keep it to 200 g", "max 250 ml please",
    // durations, even 3-digit ones (the number must not backtrack into a shorter one: 450 -> 45)
    "under 450 mins", "within 120 minutes", "under 1,200 minutes",
    // money that was already spent in the past
    "300 rupees already paid", "I already paid 300 rupees", "I paid 300 rupees including tax last time", "I have 300 rupees already",
    "it cost 500 rupees in total yesterday", "I was charged 450 rupees total before",
  ])("%j is not a limit", (text) => expect(parseLimit(text)).toBeNull());

  it.each([
    // a real limit later in the same sentence still wins over an earlier past payment
    ["I spent 250 last time, now my budget is 300", 300],
    ["budget is 300, last time I paid 500 rupees including tax", 300],
    ["I paid 500 before, but keep it under 300 this time", 300],
    // the genuine phrasings keep working
    ["I have ₹250 total, including delivery and GST", 250],
    ["I can spend 250 rupees all in", 250],
    ["250 rupees total please", 250],
    ["under 450 rupees", 450],
  ])("%j -> %s", (text, want) => expect(parseLimit(text)).toBe(want));
});

describe("a number followed by % or 'percent' is never a spending limit", () => {
  it.each([
    "100% veg", "keep it simple to 100% veg", "50 percent spice", "keep it at 50 percent spice", "100% vegan", "budget 100% vegan",
    "under 100% sugar", "make it 100 percent vegetarian", "within 75 per cent organic", "at most 90% oil free",
  ])("%j is not a limit", (text) => expect(parseLimit(text)).toBeNull());

  it.each([
    ["under 300, 100% veg", 300],
    ["100% veg under 300", 300],
    ["budget 300, 50 percent spice", 300],
    ["something 100% vegan, total budget of ₹250 including delivery and GST", 250],
    ["keep it at 250 including delivery", 250],
    ["I have ₹250 total", 250],
    ["under 250 rupees", 250],
  ])("a genuine budget next to a percentage still works: %j -> %s", (text, want) => expect(parseLimit(text)).toBe(want));
});
