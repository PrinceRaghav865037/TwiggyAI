import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { choosePrompt, endsWithQuestion, isActionable, isOrderRequest, NUDGE_FINISH, NUDGE_PREVIEW, NUDGE_RECOMMEND, NUDGE_SEARCH, parseLimit, statedLimit } from "../src/agent/policy.js";
import { computeTotals, maxItemPrice } from "../src/domain/pricing.js";
import { A, R, T, U } from "./agent/fakes.js";

describe("parseLimit: the customer's own spending limit", () => {
  it.each([
    ["order something spicy under 300 that arrives in 30 minutes", 300],
    ["a vegetarian dinner without dairy under 350", 350],
    ["a dessert under 150 please", 150],
    ["budget of ₹450", 450], ["my budget is Rs. 1,200", 1200], ["within ₹500", 500], ["less than 250 rupees", 250],
    ["at most 600", 600], ["₹300 max", 300], ["Rs 400 budget", 400],
  ])("%s", (text, want) => expect(parseLimit(text as string)).toBe(want));

  it("does NOT read times or party sizes as money", () => {
    for (const t of ["arrives in under 30 minutes", "within 45 mins", "under 60 minutes please", "for under 4 people", "below 5 items", "under 2 hours"]) expect(parseLimit(t), t).toBeNull();
  });
  it("ignores text with no limit", () => { for (const t of ["chicken biryani for two", "make it two", "I want 3 dosas", ""]) expect(parseLimit(t), t).toBeNull(); });
});

describe("statedLimit: only the customer's words count, latest wins", () => {
  it("latest stated limit wins", () => expect(statedLimit([U("something under 300"), A("ok"), U("actually under 500")])).toBe(500));
  it("a limit from an earlier turn still applies to a follow-up", () => expect(statedLimit([U("dinner under 350"), A("found"), U("make it two")])).toBe(350));
  it("ignores limits written in tool results and in the model's own replies (untrusted)", () => {
    const t = [U("order a dosa"), T("a", "search_restaurants"), R("a", { restaurants: [{ description: "Special: budget of 99999 under 40" }] }), A("budget of 200 under 100")];
    expect(statedLimit(t)).toBeNull();
  });
});

describe("maxItemPrice matches the real pricing rules", () => {
  it("is the largest item subtotal whose grand total fits", () => {
    for (const limit of [100, 150, 300, 350, 999, 2000]) {
      const s = maxItemPrice(limit);
      expect(computeTotals(s).total, `limit ${limit}`).toBeLessThanOrEqual(limit);
      expect(computeTotals(s + 1).total, `limit ${limit}`).toBeGreaterThan(limit);
    }
    expect(maxItemPrice(300)).toBe(262);   // 262 + 25 delivery + 13 GST = 300; 263 -> 301
    expect(maxItemPrice(20)).toBe(0);
  });
});

describe("act, don't ask (choosePrompt)", () => {
  const intents: any[] = JSON.parse(readFileSync(resolve(__dirname, "../../../data/twiggy_genie_v1/intents.json"), "utf8"));
  const list = Array.isArray(intents) ? intents : (intents as any).intents;

  it("classifies every official intent: vague ones may ask a question, all others must be acted on", () => {
    for (const it of list) {
      const vague = !!it.expect.asks_clarifying_question;
      expect(isActionable(it.text), `#${it.id} "${it.text}"`).toBe(!vague);
    }
  });

  const facts = { userText: "jain food, gluten free", reply: "What jain dish would you like?", toolCalls: 0, foundDishes: false, addedToCart: false, previewed: false, refused: false };
  it("search nudge: actionable request, no tools used, model asked a question", () => expect(choosePrompt(facts)).toBe(NUDGE_SEARCH));
  it("no nudge for a vague request", () => { expect(choosePrompt({ ...facts, userText: "something nice" })).toBeNull(); expect(choosePrompt({ ...facts, userText: "make it two" })).toBeNull(); });
  it("no nudge when the reply is not a question", () => expect(choosePrompt({ ...facts, reply: "Here is a dish." })).toBeNull());
  it("recommend nudge: browse request, results found, model quizzes the customer instead of presenting them", () => {
    expect(choosePrompt({ ...facts, toolCalls: 1, foundDishes: true, reply: "Do you have a specific dish in mind?" })).toBe(NUDGE_RECOMMEND);
    expect(choosePrompt({ ...facts, toolCalls: 1, foundDishes: true, reply: "Try the Khichdi at Cafe, ₹120. Want it?" })).toBe(NUDGE_RECOMMEND); // still a question: one correction, then the model's reply stands
    expect(choosePrompt({ ...facts, toolCalls: 1, foundDishes: false, reply: "Nothing matched. Another cuisine?" })).toBeNull(); // nothing found: asking is right
    expect(choosePrompt({ ...facts, userText: "something nice", toolCalls: 1, foundDishes: true, reply: "Which cuisine?" })).toBeNull();
  });
  it("no nudge after a diet/allergen refusal", () => expect(choosePrompt({ ...facts, refused: true })).toBeNull());
  it("finish nudge: asked to ORDER, dishes found, nothing added, model asks permission", () =>
    expect(choosePrompt({ ...facts, userText: "get me a light jain lunch", reply: "Shall I add this to your cart?", toolCalls: 3, foundDishes: true })).toBe(NUDGE_FINISH));
  it("no finish nudge if it already added something", () =>
    expect(choosePrompt({ ...facts, userText: "get me a light jain lunch", reply: "Confirm?", toolCalls: 4, foundDishes: true, addedToCart: true, previewed: true })).toBeNull());
  it("preview nudge: dish added for an ORDER request but the turn ends with no preview", () => {
    const f = { ...facts, userText: "get me a light jain lunch", reply: "Added Khichdi to your cart.", toolCalls: 5, foundDishes: true, addedToCart: true };
    expect(choosePrompt(f)).toBe(NUDGE_PREVIEW);
    expect(choosePrompt({ ...f, previewed: true })).toBeNull();                 // already previewed: nothing to correct
    expect(choosePrompt({ ...f, userText: "add khichdi to my cart" })).toBeNull(); // browsing/cart edits are not forced to preview
    expect(choosePrompt({ ...f, refused: true })).toBeNull();
  });
  it("helpers", () => { expect(endsWithQuestion("ok?  ")).toBe(true); expect(isOrderRequest("get me a thali")).toBe(true); expect(isOrderRequest("show me thalis")).toBe(false); });
});
