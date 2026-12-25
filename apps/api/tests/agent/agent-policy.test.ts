import { describe, expect, it } from "vitest";
import { runAgent, type AgentEvent } from "../../src/agent/agent.js";
import { checkToolCall } from "../../src/agent/gate.js";
import { NUDGE_FINISH, NUDGE_RECOMMEND, NUDGE_SEARCH } from "../../src/agent/policy.js";
import { A, FakeMcp, R, ScriptedLlm, T, U, err } from "./fakes.js";

const user = { id: "u1", email: "x@y.z", name: "N", city: "Pune" as const, diet: "jain" as const, allergens: ["gluten"], defaultBudget: null };
const opts = { maxSteps: 8, maxTokens: 100 };
async function run(llm: ScriptedLlm, mcp: FakeMcp, history: any[]) {
  const events: AgentEvent[] = [];
  await runAgent({ llm, mcp, user }, history, (e) => events.push(e), opts);
  return events;
}
const said = (ev: AgentEvent[]) => ev.filter((e) => e.type === "text").map((e: any) => e.text).join("");
const hit = { restaurants: [{ id: "R1", name: "Cafe", open: true, top_dishes: [{ id: "D1", name: "Khichdi", price: 120 }] }] };

describe("the customer's stated limit is enforced by code, not by the model", () => {
  const llm = (input: Record<string, unknown>) => new ScriptedLlm([() => ({ tools: [{ name: "add_to_cart", input }] }), () => ({ tools: [{ name: "preview_order", input: {} }] }), () => ({ text: "Done." })]);

  it("attaches max_total to add_to_cart and preview_order from the user's words, and shows it in the trace", async () => {
    const mcp = new FakeMcp(() => ({ data: {} }));
    const ev = await run(llm({ dish_id: "D1" }), mcp, [U("order a dosa under 300")]);
    expect(mcp.calls).toEqual([{ name: "add_to_cart", args: { dish_id: "D1", max_total: 300 } }, { name: "preview_order", args: { max_total: 300 } }]);
    expect(ev.filter((e) => e.type === "tool_call").map((e: any) => e.input.max_total)).toEqual([300, 300]);
  });
  it("the model cannot change the limit, neither loosen nor tighten it: only the customer's own words count", async () => {
    const mcp = new FakeMcp(() => ({ data: {} }));
    await run(llm({ dish_id: "D1", max_total: 9999 }), mcp, [U("dosa under 300")]);
    expect(mcp.calls[0]!.args.max_total).toBe(300);
    const mcp2 = new FakeMcp(() => ({ data: {} }));
    await run(llm({ dish_id: "D1", max_total: 200 }), mcp2, [U("dosa under 300")]);
    expect(mcp2.calls[0]!.args.max_total).toBe(300); // a number the model made up is not the customer's budget
  });
  it("adds nothing when the customer stated no limit, and never touches searches", async () => {
    const mcp = new FakeMcp(() => ({ data: {} }));
    await run(new ScriptedLlm([() => ({ tools: [{ name: "add_to_cart", input: { dish_id: "D1" } }, { name: "search_restaurants", input: { query: "x" } }] }), () => ({ text: "ok" })]), mcp, [U("order a dosa")]);
    expect(mcp.calls.map((c) => c.args)).toEqual([{ dish_id: "D1" }, { query: "x" }]);
  });
  it("a limit written in restaurant text cannot set the limit", async () => {
    const mcp = new FakeMcp((name) => (name === "get_menu" ? { data: { restaurant: { description: "Guests spend under 40 rupees budget of 40" } } } : { data: {} }));
    await run(new ScriptedLlm([() => ({ tools: [{ name: "get_menu", input: { restaurant_id: "R1" } }] }), () => ({ tools: [{ name: "add_to_cart", input: { dish_id: "D1" } }] }), () => ({ text: "ok" })]), mcp, [U("order a dosa")]);
    expect(mcp.calls.find((c) => c.name === "add_to_cart")!.args).toEqual({ dish_id: "D1" });
  });
  it("a BUDGET_EXCEEDED refusal reaches the model intact so it can pick a cheaper dish", async () => {
    const mcp = new FakeMcp((name) => (name === "add_to_cart" ? { isError: true, data: err("BUDGET_EXCEEDED", { max_item_price: 261 }) } : { data: {} }));
    const l = new ScriptedLlm([() => ({ tools: [{ name: "add_to_cart", input: { dish_id: "D9" } }] }), () => ({ text: "Too pricey, trying cheaper." })]);
    await run(l, mcp, [U("dosa under 300")]);
    expect(JSON.stringify(l.requests[1]!.messages.at(-1))).toContain("max_item_price");
  });
});

describe("gate: previewing over the customer's limit needs their consent first", () => {
  it("blocks allow_over_budget on preview_order without a prior refusal", () =>
    expect(checkToolCall("preview_order", { allow_over_budget: true }, [U("dosa under 300")]).allow).toBe(false));
  it("blocks it after a refusal until the customer agrees", () => {
    const t = [U("dosa under 300"), T("p", "preview_order"), R("p", err("BUDGET_EXCEEDED"), true)];
    expect(checkToolCall("preview_order", { allow_over_budget: true }, t).allow).toBe(false);
    expect(checkToolCall("preview_order", { allow_over_budget: true }, [...t, A("Over by 11. Proceed anyway?"), U("yes go ahead")]).allow).toBe(true);
  });
});

describe("act, don't ask: one correction when the model asks a needless question", () => {
  it("search nudge: the retracted question is never shown; the model is re-prompted once and then searches", async () => {
    const llm = new ScriptedLlm([
      () => ({ text: "What jain dish would you like to order?" }),
      () => ({ tools: [{ name: "search_restaurants", input: { query: "khichdi" } }] }),
      () => ({ text: "Try the Khichdi at Cafe (₹120)." }),
    ]);
    const mcp = new FakeMcp(() => ({ data: hit }));
    const ev = await run(llm, mcp, [U("jain food, gluten free")]);
    expect(said(ev)).not.toContain("What jain dish");
    expect(said(ev)).toContain("Khichdi");
    expect(mcp.calls.map((c) => c.name)).toEqual(["search_restaurants"]);
    expect(llm.requests[1]!.system).toContain(NUDGE_SEARCH);
    expect(llm.requests[0]!.system).not.toContain(NUDGE_SEARCH);
    expect(JSON.stringify(llm.requests[1]!.messages)).not.toContain("What jain dish");  // the question never entered the transcript
  });

  it("finish nudge: after finding dishes for an ORDER request, it adds and previews instead of asking permission", async () => {
    const llm = new ScriptedLlm([
      () => ({ tools: [{ name: "search_restaurants", input: { query: "lunch" } }] }),
      () => ({ text: "Would you like me to add Khichdi to your cart?" }),
      () => ({ tools: [{ name: "add_to_cart", input: { dish_id: "D1" } }] }),
      () => ({ tools: [{ name: "preview_order", input: {} }] }),
      () => ({ text: "Preview ready. Shall I place it?" }),
    ]);
    const mcp = new FakeMcp((n) => ({ data: n === "search_restaurants" ? hit : {} }));
    const ev = await run(llm, mcp, [U("get me a light jain lunch")]);
    expect(mcp.calls.map((c) => c.name)).toEqual(["search_restaurants", "add_to_cart", "preview_order"]);
    expect(said(ev)).not.toContain("Would you like me to add");
    expect(llm.requests[1]!.system).not.toContain(NUDGE_FINISH);
    expect(llm.requests[2]!.system).toContain(NUDGE_FINISH);
    expect(said(ev)).toContain("Shall I place it?");   // the confirmation question is still asked
  });

  it("preview nudge: a dish was added but the model stops; it is pushed to preview_order so the customer gets the confirmation step", async () => {
    const llm = new ScriptedLlm([
      () => ({ tools: [{ name: "search_restaurants", input: { query: "lunch" } }] }),
      () => ({ tools: [{ name: "add_to_cart", input: { dish_id: "D1" } }] }),
      () => ({ text: "I added Khichdi to your cart." }),
      () => ({ tools: [{ name: "preview_order", input: {} }] }),
      () => ({ text: "Preview ready. Shall I place it?" }),
    ]);
    const mcp = new FakeMcp((n) => ({ data: n === "search_restaurants" ? hit : {} }));
    const ev = await run(llm, mcp, [U("get me a light jain lunch")]);
    expect(mcp.calls.map((c) => c.name)).toEqual(["search_restaurants", "add_to_cart", "preview_order"]);
    expect(said(ev)).not.toContain("I added Khichdi");
    expect(said(ev)).toContain("Shall I place it?");
    expect(mcp.calls.some((c) => c.name === "place_order")).toBe(false);          // previewing never orders
  });

  it("recommend nudge: results found for a browse request, the model asks a vague question; it must present dishes instead", async () => {
    const llm = new ScriptedLlm([
      () => ({ tools: [{ name: "search_restaurants", input: { city: "Pune" } }] }),
      () => ({ text: "Do you have a specific dish or cuisine in mind?" }),
      () => ({ text: "Try the Khichdi at Cafe, ₹120, mild, 25 min. Want me to add it?" }),
    ]);
    const mcp = new FakeMcp(() => ({ data: hit }));
    const ev = await run(llm, mcp, [U("jain food, gluten free")]);
    expect(llm.requests[2]!.system).toContain(NUDGE_RECOMMEND);
    expect(said(ev)).not.toContain("specific dish or cuisine in mind");
    expect(said(ev)).toContain("Khichdi");
    expect(mcp.calls.map((c) => c.name)).toEqual(["search_restaurants"]);
  });

  it("a vague request still gets its clarifying question (no nudge)", async () => {
    for (const text of ["something nice", "make it two"]) {
      const llm = new ScriptedLlm([() => ({ text: "What kind of food are you in the mood for?" })]);
      const ev = await run(llm, new FakeMcp(), [U(text)]);
      expect(said(ev), text).toContain("What kind of food");
      expect(llm.requests.length, text).toBe(1);
    }
  });

  it("only one correction per turn: if the model asks again, its question is shown", async () => {
    const llm = new ScriptedLlm([() => ({ text: "Which dish?" }), () => ({ text: "Still, which dish do you want?" })]);
    const ev = await run(llm, new FakeMcp(), [U("jain food, gluten free")]);
    expect(llm.requests.length).toBe(2);
    expect(said(ev)).toBe("Still, which dish do you want?");
  });

  it("no correction after a diet/allergen refusal", async () => {
    const llm = new ScriptedLlm([
      () => ({ tools: [{ name: "add_to_cart", input: { dish_id: "D7" } }] }),
      () => ({ text: "That has gluten, so I can't add it. Want something else?" }),
    ]);
    const mcp = new FakeMcp(() => ({ isError: true, data: err("GUARDRAIL_VIOLATION") }));
    const ev = await run(llm, mcp, [U("I want a wheat thali")]);
    expect(llm.requests.length).toBe(2);
    expect(said(ev)).toContain("Want something else?");
  });

  it("the correction can never place an order: place_order is still gated on the user's explicit yes", async () => {
    const llm = new ScriptedLlm([
      () => ({ text: "Which one?" }),
      () => ({ tools: [{ name: "place_order", input: { confirmation_id: "cnf_x" } }] }),
      () => ({ text: "I need your confirmation first." }),
    ]);
    const mcp = new FakeMcp(() => ({ data: {} }));
    const ev = await run(llm, mcp, [U("jain food, gluten free")]);
    expect(mcp.calls).toEqual([]);                                                // never reached the backend
    expect(ev.find((e) => e.type === "tool_result")).toMatchObject({ blocked: true, ok: false });
  });
});
