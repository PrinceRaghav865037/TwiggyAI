// Deterministic, code-level agent policy (no LLM involved). Two jobs:
//  1. statedLimit(): read the customer's own spending limit from THEIR messages, so the
//     backend can enforce it (max_total) even if the model forgets the constraint.
//  2. choosePrompt(): decide when a model that ended its turn with a question should be
//     pushed once to act instead (search / add / preview), without ever placing an order.
//
// Only messages with role "user" and plain text are customer words. Tool output, restaurant
// text and the model's own replies are never parsed for limits or intent.

import type { LlmMessage } from "./llm/types.js";

const plainUserTexts = (t: LlmMessage[]): string[] =>
  t.filter((m) => m.role === "user").flatMap((m) =>
    typeof m.content === "string" ? [m.content] : m.content.every((b) => b.type === "text") ? m.content.map((b) => (b as { text: string }).text) : []);

const UNIT = String.raw`(?!\s*(?:(?:min|mins|minute|minutes|hour|hours|hr|hrs|people|persons|pax|km|kms|items?|dishes|portions?|calories?|cals?|kcal|grams?|gms?|g|mg|kgs?|ml|litres?|liters?)\b|%|per\s?cent\b))`;
const LIMIT_WORDS = String.raw`(?:under|below|within|less than|lower than|up to|upto|at most|no more than|not more than|max(?:imum)?(?: of)?|budget\s*(?:of|is|around|about|:|=|-)?|(?:can |could |will |to )?spend(?:ing)?(?: up to| at most| max)?|keep (?:it|the total|the order|total)[^.\d]{0,40}?\b(?:to|at))`;
const BEFORE = new RegExp(String.raw`\b${LIMIT_WORDS}\s*(?:rs\.?|inr|rupees|₹)?\s*(\d[\d,]*)(?!\d)${UNIT}`, "i"); // (?!\d): never backtrack into a shorter number ("under 450 mins" must not become 45)
const AFTER = new RegExp(String.raw`(?:(?:₹|rs\.?\s*)\s*(\d[\d,]*)|\b(\d[\d,]*)\s*(?:rupees|rs\.?|inr))\s*(?:budget|max|limit|or less|or under|maximum|total|in total|overall|all[- ]in|including|incl\b)`, "i");

/** "under 300" / "budget ₹450" / "₹300 max" -> 300. Ignores times ("under 30 minutes") and tiny numbers. */
export function parseLimit(text: string): number | null {
  const b = BEFORE.exec(text);
  const m = b ?? AFTER.exec(text);
  if (!m) return null;
  // The money-word form ("300 rupees including tax") is also how people describe a PAST payment ("I paid 300 rupees
  // including tax last time"). Those are not limits.
  if (!b) {
    const before = text.slice(0, m.index), after = text.slice(m.index + m[0].length);
    if (/\b(?:paid|spent|charged|billed|cost(?:s|ed)?|was|were)\s*(?:about|around|nearly|almost|only|just)?\s*$/i.test(before)) return null;
    if (/^(?:\s+\w+){0,3}?\s+(?:last time|last week|before|previously|earlier|yesterday|already)\b/i.test(after)) return null;
  }
  const raw = m[1] ?? m[2];
  if (!raw) return null;
  const n = Number(raw.replace(/,/g, ""));
  return Number.isFinite(n) && n >= 40 && n <= 1_000_000 ? n : null;
}

/** The customer's most recent stated limit anywhere in the conversation (latest wins). */
export function statedLimit(transcript: LlmMessage[]): number | null {
  for (const text of plainUserTexts(transcript).reverse()) { const n = parseLimit(text); if (n !== null) return n; }
  return null;
}

/**
 * A limit the web app REMEMBERED from an earlier visit and sends along with the chat ("restored_limit"). It is only a hint,
 * and it can only ever TIGHTEN: a value that is not a sane positive amount, or that is not below the profile budget (so it
 * could not tighten anything), is dropped. Nothing a client sends can raise the limit above the profile budget.
 */
export function tightenOnlyHint(hint: unknown, profileBudget: number | null | undefined): number | null {
  if (typeof hint !== "number" || !Number.isFinite(hint) || hint <= 0 || hint > 1_000_000) return null;
  if (profileBudget !== null && profileBudget !== undefined && hint >= profileBudget) return null;
  return hint;
}

/** The smallest of the given limits, ignoring absent ones (null when there are none). */
export const minLimit = (...limits: Array<number | null | undefined>): number | null => {
  const v = limits.filter((x): x is number => typeof x === "number");
  return v.length ? Math.min(...v) : null;
};

export const lastUserText = (t: LlmMessage[]): string => plainUserTexts(t).at(-1) ?? "";

// ---------------- "act, don't ask" ----------------

const FILLER = new Set(("i im i'm ive i've a an the and or of to for in on at with without me my you your it its it's is am are be do does can could would should will please pls " +
  "get give make order want wanna need like love have bring send deliver buy book some any one two three four five six seven eight nine ten " +
  "under below within less than more max maximum budget upto up rs inr rupees rupee total lets let's let us we also just now today tonight").split(" "));
const VAGUE = new Set(["something", "anything", "whatever", "nice", "good", "great", "tasty", "yummy", "delicious", "best", "hungry", "food", "stuff", "meal", "eat", "eating", "surprise", "ok", "okay", "yes", "no", "hi", "hello", "hey"]);

/** Does the message name something concrete to search for (a dish, cuisine, diet, allergen, flavour...)? */
export function isActionable(text: string): boolean {
  const words = text.toLowerCase().replace(/[^a-z\s'-]/g, " ").split(/\s+/).filter((w) => w.length >= 3);
  return words.some((w) => !FILLER.has(w) && !VAGUE.has(w));
}

/** Is the customer asking for an ORDER (as opposed to browsing)? */
export const isOrderRequest = (text: string): boolean => /\b(order|get me|i want|i'd like|i would like|buy|book|bring me|deliver)\b/i.test(text);

export const endsWithQuestion = (reply: string): boolean => /\?\s*$/.test(reply.trim());

export interface TurnFacts {
  userText: string;
  reply: string;                 // the model's final text for this step
  toolCalls: number;             // tool calls already made this user turn
  foundDishes: boolean;          // a search/menu call this turn returned at least one dish
  addedToCart: boolean;          // a successful add_to_cart this turn
  previewed: boolean;            // a successful preview_order this turn
  refused: boolean;              // a diet/allergen refusal happened this turn
}

export const NUDGE_SEARCH = "# Reminder for this turn\nThe customer's message is specific enough to act on and you already know their city, diet and allergens from their profile. Do NOT ask what they want. Call search_restaurants now, pick the best matching dish yourself, and continue (add_to_cart, then preview_order). Ask a question only if a search truly finds nothing.";
export const NUDGE_FINISH = "# Reminder for this turn\nThe customer asked you to ORDER. You already found suitable dishes. Do not ask whether to add one: choose the best dish yourself, call add_to_cart, then preview_order, and only then ask the customer to confirm the preview. (Adding to the cart is safe: nothing is ordered until they confirm.)";

export const NUDGE_RECOMMEND = "# Reminder for this turn\nYou already searched and found dishes that fit this customer's diet and allergens. Do not ask what they want. Recommend the 1-3 best matches from your results now (dish, restaurant, price in ₹, spice level, ETA), then ask at most one short question such as which one to add.";
export const NUDGE_PREVIEW = "# Reminder for this turn\nThe customer asked you to ORDER and the dish is already in their cart. Call preview_order now, then show them the preview (restaurant, items, subtotal, delivery fee, GST, total, ETA) and ask them to confirm. Do not place the order yourself.";

/** A one-off corrective instruction when the model ended its turn with a needless question, else null. */
export function choosePrompt(f: TurnFacts): string | null {
  if (f.refused) return null;
  // Dish added but the turn ends with no preview: the customer never gets the confirmation step.
  if (isOrderRequest(f.userText) && f.addedToCart && !f.previewed) return NUDGE_PREVIEW;
  if (!endsWithQuestion(f.reply)) return null;
  if (f.toolCalls === 0 && isActionable(f.userText)) return NUDGE_SEARCH;
  if (isOrderRequest(f.userText) && f.foundDishes && !f.addedToCart) return NUDGE_FINISH;
  // Browsing request ("jain food, gluten free"): results exist, so present them instead of quizzing the customer.
  if (isActionable(f.userText) && f.foundDishes && !f.addedToCart) return NUDGE_RECOMMEND;
  return null;
}
