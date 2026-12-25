// The limit a customer stated on an earlier visit is remembered by the web app and sent with the chat as `restored_limit`.
// It is a HINT that can only tighten: the limit in force is the smallest of the profile budget (applied by the server),
// this conversation's latest stated limit and the hint. Nothing a client sends can raise the limit above the profile budget.
//
// No database, no network: a scripted model and a fake MCP connection (the same ones the other agent tests use).
import { describe, expect, it } from "vitest";
import { runAgent, type AgentEvent } from "../../src/agent/agent.js";
import { prepareHistory, restoredLimitFromRaw } from "../../src/agent/history.js";
import { minLimit, tightenOnlyHint } from "../../src/agent/policy.js";
import { effectiveLimit } from "../../src/domain/pricing.js";
import { A, FakeMcp, R, ScriptedLlm, T, U } from "./fakes.js";

const profile = (defaultBudget: number | null) => ({ id: "u1", email: "x@y.z", name: "N", city: "Bengaluru" as const, diet: "veg" as const, allergens: [] as string[], defaultBudget });
const user = profile(400);

async function run(llm: ScriptedLlm, mcp: FakeMcp, history: ReturnType<typeof U>[], opts: { baseLimit?: number | null; restoredLimit?: unknown } = {}, u = user) {
  const events: AgentEvent[] = [];
  await runAgent({ llm, mcp, user: u }, history, (e) => events.push(e), { maxSteps: 6, maxTokens: 100, ...opts } as never);
  return events;
}
const doneOf = (ev: AgentEvent[]) => ev.at(-1) as Extract<AgentEvent, { type: "done" }>;
/** One turn in which the model calls all three tools the limit applies to. */
const threeTools = () => new ScriptedLlm([
  () => ({ tools: [{ name: "add_to_cart", input: { dish_id: "D0001" } }] }),
  () => ({ tools: [{ name: "view_cart", input: {} }] }),
  () => ({ tools: [{ name: "preview_order", input: {} }] }),
  () => ({ text: "done" }),
]);
const limitsSent = (mcp: FakeMcp) => mcp.calls.map((c) => [c.name, c.args.max_total]);

describe("tightenOnlyHint: only a sane value that is BELOW the profile budget survives", () => {
  it("keeps a hint below the profile budget", () => expect(tightenOnlyHint(250, 400)).toBe(250));
  it("keeps any sane hint when the profile has no budget", () => { expect(tightenOnlyHint(250, null)).toBe(250); expect(tightenOnlyHint(250, undefined)).toBe(250); });
  it.each([400, 401, 5000, 999_999])("drops %s (it would not tighten a ₹400 profile budget: a forged raise does nothing)", (h) => expect(tightenOnlyHint(h, 400)).toBeNull());
  it.each([0, -1, -250, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, 1_000_001, 1e12, "250", "abc", null, undefined, {}, [250], true])(
    "drops the invalid value %j", (h) => expect(tightenOnlyHint(h, 400)).toBeNull());
  it("minLimit takes the smallest present value", () => {
    expect(minLimit(300, 250)).toBe(250);
    expect(minLimit(180, 250)).toBe(180);
    expect(minLimit(null, 250)).toBe(250);
    expect(minLimit(300, null)).toBe(300);
    expect(minLimit(null, undefined)).toBeNull();
  });
});

describe("restoredLimitFromRaw validates the optional chat-body field", () => {
  it("reads a valid number", () => expect(restoredLimitFromRaw({ messages: [U("hi")], restored_limit: 250 })).toBe(250));
  it.each([0, -5, 1_000_001, "250", "250; DROP TABLE", null, true, {}, [250], Number.NaN])("ignores %j instead of failing the chat", (v) =>
    expect(restoredLimitFromRaw({ messages: [U("hi")], restored_limit: v })).toBeNull());
  it("is null when absent, and for a body that is not an object", () => {
    expect(restoredLimitFromRaw({ messages: [U("hi")] })).toBeNull();
    expect(restoredLimitFromRaw(null)).toBeNull();
    expect(restoredLimitFromRaw(undefined)).toBeNull();
    expect(restoredLimitFromRaw("250")).toBeNull();
  });
  it("does not change how the transcript is validated: a bogus hint never produces a 400", () => {
    expect(() => prepareHistory({ messages: [U("hi")], restored_limit: "not a number" }, 40)).not.toThrow();
    expect(() => prepareHistory({ messages: [U("hi")], restored_limit: 250 }, 40)).not.toThrow();
  });
});

describe("the agent applies the remembered limit to add_to_cart, view_cart and preview_order", () => {
  it("a customer who reloaded the page (no limit anywhere in the new chat) still gets ₹250 on all three", async () => {
    const mcp = new FakeMcp(() => ({ data: { items: [] } }));
    const ev = await run(threeTools(), mcp, [U("add the idli sambar and show me the summary")], { restoredLimit: 250 });
    expect(limitsSent(mcp)).toEqual([["add_to_cart", 250], ["view_cart", 250], ["preview_order", 250]]);
    expect(doneOf(ev).stated_limit).toBe(250);
  });

  it("the model is told the limit that applies, so it can quote it", async () => {
    const llm = new ScriptedLlm([() => ({ text: "ok" })]);
    await run(llm, new FakeMcp(), [U("hello")], { restoredLimit: 250 });
    const sys = llm.requests[0]!.system;
    expect(sys).toContain("Budget: ₹400");
    expect(sys).toContain("stated for THIS order: ₹250");
  });

  it("works together with a limit that was trimmed out of the history (baseLimit)", async () => {
    const mcp = new FakeMcp();
    await run(new ScriptedLlm([() => ({ tools: [{ name: "add_to_cart", input: { dish_id: "D0001" } }] }), () => ({ text: "ok" })]), mcp, [U("add idli")], { baseLimit: 300, restoredLimit: 250 });
    expect(mcp.calls[0]!.args.max_total).toBe(250);
  });
});

describe("the limit in force is the MINIMUM of the conversation's limit and the hint", () => {
  const first = async (history: ReturnType<typeof U>[], restoredLimit: unknown) => {
    const mcp = new FakeMcp();
    const ev = await run(new ScriptedLlm([() => ({ tools: [{ name: "add_to_cart", input: { dish_id: "D0001" } }] }), () => ({ text: "ok" })]), mcp, history, { restoredLimit });
    return { sent: mcp.calls[0]!.args.max_total, stated: doneOf(ev).stated_limit };
  };
  it("a looser limit in the conversation (300) cannot override a tighter remembered one (250)", async () =>
    expect(await first([U("my budget is 300")], 250)).toEqual({ sent: 250, stated: 250 }));
  it("a tighter limit in the conversation (180) wins over a looser remembered one (250)", async () =>
    expect(await first([U("keep it under 180")], 250)).toEqual({ sent: 180, stated: 180 }));
  it("equal limits stay as they are", async () =>
    expect(await first([U("budget 250")], 250)).toEqual({ sent: 250, stated: 250 }));
});

describe("a FORGED hint can never raise the limit above the profile budget", () => {
  const sendWith = async (restoredLimit: unknown, history = [U("add idli sambar")]) => {
    const mcp = new FakeMcp();
    const ev = await run(new ScriptedLlm([() => ({ tools: [{ name: "add_to_cart", input: { dish_id: "D0001" } }] }), () => ({ text: "ok" })]), mcp, history, { restoredLimit });
    return { sent: mcp.calls[0]!.args.max_total, stated: doneOf(ev).stated_limit, ev };
  };
  it.each([5000, 401, 400, 1e9, 999_999])("hint %s with a ₹400 profile budget: dropped, no limit attached, nothing reported as stated", async (h) => {
    const r = await sendWith(h);
    expect(r.sent).toBeUndefined();
    expect(r.stated).toBeNull();
  });
  it.each([-250, 0, Number.NaN, "250", "9999", null, { n: 1 }])("invalid hint %j is ignored", async (h) => {
    const r = await sendWith(h);
    expect(r.sent).toBeUndefined();
    expect(r.stated).toBeNull();
  });
  it("a forged hint cannot loosen a limit the customer really stated", async () => {
    const r = await sendWith(5000, [U("budget 250")]);
    expect(r.sent).toBe(250);
    expect(r.stated).toBe(250);
  });
  it("the model cannot loosen the remembered limit by passing a bigger max_total itself", async () => {
    const mcp = new FakeMcp();
    await run(new ScriptedLlm([() => ({ tools: [{ name: "preview_order", input: { max_total: 9999 } }] }), () => ({ text: "ok" })]), mcp, [U("preview it")], { restoredLimit: 250 });
    expect(mcp.calls[0]!.args.max_total).toBe(250);
  });
  it("with no profile budget at all, a sane hint still applies (nothing to be looser than)", async () => {
    const mcp = new FakeMcp();
    await run(new ScriptedLlm([() => ({ tools: [{ name: "add_to_cart", input: { dish_id: "D0001" } }] }), () => ({ text: "ok" })]), mcp, [U("add idli")], { restoredLimit: 250 }, profile(null));
    expect(mcp.calls[0]!.args.max_total).toBe(250);
  });
  it("end to end with the server's own rule: the effective limit is never above the profile budget", () => {
    const effective = (profileBudget: number | null, conversation: number | null, hint: unknown) =>
      effectiveLimit(profileBudget, minLimit(conversation, tightenOnlyHint(hint, profileBudget)));
    expect(effective(400, null, 250)).toEqual({ limit: 250, source: "stated" });
    expect(effective(400, 300, 250)).toEqual({ limit: 250, source: "stated" });
    expect(effective(400, 180, 250)).toEqual({ limit: 180, source: "stated" });
    expect(effective(400, null, 5000)).toEqual({ limit: 400, source: "profile" });
    expect(effective(400, 900, 5000)).toEqual({ limit: 400, source: "profile" });
    expect(effective(null, null, 250)).toEqual({ limit: 250, source: "stated" });
  });
});

describe("the hint changes nothing about confirmation", () => {
  it("place_order without a preview and the customer's OK is still blocked in code and never reaches MCP", async () => {
    const mcp = new FakeMcp();
    const llm = new ScriptedLlm([() => ({ tools: [{ name: "place_order", input: { confirmation_id: "cnf_made_up" } }] }), () => ({ text: "ok" })]);
    const ev = await run(llm, mcp, [U("order idli sambar")], { restoredLimit: 250 });
    expect(mcp.calls.map((c) => c.name)).not.toContain("place_order");
    expect(ev.find((e) => e.type === "tool_result" && e.name === "place_order")).toMatchObject({ ok: false, blocked: true, code: "CONFIRMATION_REQUIRED" });
  });
  it("place_order carries no max_total of its own: the over-limit acknowledgement is stored on the confirmation at preview time", async () => {
    const mcp = new FakeMcp((name) => (name === "preview_order" ? { data: { confirmation_id: "cnf_abc", totals: { total: 200 } } } : { data: { order_id: "TW-1" } }));
    const llm = new ScriptedLlm([
      () => ({ tools: [{ name: "preview_order", input: {} }] }),
      () => ({ text: "Here is your summary. Shall I place it?" }),
    ]);
    await run(llm, mcp, [U("preview my order")], { restoredLimit: 250 });
    expect(limitsSent(mcp)).toEqual([["preview_order", 250]]); // the preview is where the limit decides whether acknowledgement is required
  });
  it("a customer's real OK after a preview still lets place_order through (the hint adds no extra block)", async () => {
    const mcp = new FakeMcp((name) => (name === "preview_order" ? { data: { confirmation_id: "cnf_abc" } } : { data: { order_id: "TW-1" } }));
    const history = [U("order idli"), T("t1", "preview_order"), R("t1", { confirmation_id: "cnf_abc" }), A("Total ₹200. Shall I place it?"), U("yes, place it")];
    const llm = new ScriptedLlm([() => ({ tools: [{ name: "place_order", input: { confirmation_id: "cnf_abc" } }] }), () => ({ text: "Placed." })]);
    await run(llm, mcp, history, { restoredLimit: 250 });
    expect(mcp.calls.map((c) => c.name)).toEqual(["place_order"]);
  });
});
