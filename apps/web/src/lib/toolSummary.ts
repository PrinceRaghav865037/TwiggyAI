// Turns a tool step (what Genie asked the backend to do, and how it ended) into short, plain-language lines.
// The raw tool name, its arguments, the backend's JSON and the backend's error text are never shown to customers: they carry internal ids,
// confirmation tokens and implementation details that mean nothing to a person ordering dinner.

import type { ChatItem } from "./chat";

type Tool = Extract<ChatItem, { kind: "tool" }>;

export const TOOL_TITLE: Record<string, string> = {
  search_restaurants: "Searching restaurants", get_menu: "Reading the menu", add_to_cart: "Adding to cart", view_cart: "Checking your cart",
  preview_order: "Preparing your order summary", place_order: "Placing your order", track_order: "Tracking your order", cancel_order: "Cancelling your order",
};

const rupees = (n: unknown) => (typeof n === "number" && Number.isFinite(n) ? `₹${Math.round(n * 100) / 100}` : null);
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const rec = (v: unknown): Record<string, any> | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, any>) : null);

/**
 * What a customer sees when a step is refused. Fixed sentences keyed by the backend's error CODE. The backend's own message
 * is deliberately never shown: it is written for the model and mentions tool names, parameters, ids and instructions.
 * Exported so a test can check every backend ErrorCode has a mapping.
 */
export const ERROR_TEXT: Record<string, string> = {
  BUDGET_EXCEEDED: "That would go over your budget, so it wasn't added. Genie can look for a cheaper option.",
  GUARDRAIL_VIOLATION: "That dish doesn't fit your diet or allergy settings, so it wasn't added.",
  RESTAURANT_CLOSED: "That restaurant is closed right now.",
  CART_EMPTY: "Your cart is empty.",
  CART_INVALID: "Something in your cart isn't available right now.",
  CART_RESTAURANT_CONFLICT: "Your cart already has items from another restaurant. An order can only come from one restaurant.",
  CONFIRMATION_REQUIRED: "Held back for your safety: Genie needs your clear OK before doing this.",
  CONFIRMATION_INVALID: "This order summary isn't valid. Genie will prepare a fresh one for you to confirm.",
  CONFIRMATION_EXPIRED: "This order summary has expired. Genie will prepare a fresh one for you to confirm.",
  CONFIRMATION_STALE: "Your cart changed after the order summary. Genie will prepare a fresh one for you to confirm.",
  CONFIRMATION_USED: "This order was already placed.",
  ACKNOWLEDGEMENT_REQUIRED: "This order needs an extra confirmation from you before it can be placed.",
  ORDER_NOT_CANCELLABLE: "This order can't be cancelled any more.",
  NOT_FOUND: "Genie couldn't find that.",
  INVALID_INPUT: "Genie couldn't understand that request and will try again.",
  UNAUTHENTICATED: "Your session has ended. Please sign in again.",
  SERVICE_UNAVAILABLE: "This isn't available right now. Please try again in a moment.",
  CONFLICT: "That conflicts with something already in progress. Please try again.",
  INTERNAL: "Something went wrong on our side. Please try again.",
  TOOL_FAILED: "Something went wrong on our side. Please try again.",
  LOOKUP_LIMIT_AFTER_REFUSAL: "Genie stopped searching and will explain what it found.",
  LOOKUP_LIMIT_REACHED: "Genie stopped searching and will pick the best option it found.",
};
const GENERIC_ERROR = "That wasn't possible right now. Genie will suggest another option.";

const hasText = (code: string | undefined): code is string => !!code && Object.prototype.hasOwnProperty.call(ERROR_TEXT, code);
function codeOf(tool: Tool): string | undefined {
  const fromData = rec(rec(tool.data)?.error)?.code;
  return tool.code ?? (typeof fromData === "string" ? fromData : undefined);
}

/**
 * A step Genie itself stopped because it had searched enough (the per-turn search caps). It is marked "blocked" like a
 * confirmation hold, but it has nothing to do with safety or the customer's OK, so it gets its own wording and badge.
 */
export const isSearchLimit = (tool: Tool): boolean => tool.status === "blocked" && (codeOf(tool) ?? "").startsWith("LOOKUP_LIMIT_");

function reason(tool: Tool): string {
  const code = codeOf(tool);
  if (isSearchLimit(tool)) return hasText(code) ? ERROR_TEXT[code]! : ERROR_TEXT.LOOKUP_LIMIT_REACHED!;
  // Every other blocked step is the in-code confirmation gate holding something back until the customer says OK.
  if (tool.status === "blocked") return ERROR_TEXT.CONFIRMATION_REQUIRED!;
  // hasOwn: a code such as "constructor" or "__proto__" must fall back to the generic text, not an inherited property.
  return hasText(code) ? ERROR_TEXT[code]! : GENERIC_ERROR;
}

/** Short readable lines for the expanded view. Empty = nothing useful to show beyond the status. */
export function summarizeTool(tool: Tool): string[] {
  if (tool.status === "running") return [];
  if (tool.status !== "ok") return [reason(tool)];
  const d = rec(tool.data);
  if (!d) return [];
  const lines: string[] = [];
  switch (tool.name) {
    case "search_restaurants": {
      const n = typeof d.count === "number" ? d.count : Array.isArray(d.restaurants) ? d.restaurants.length : null;
      if (n !== null) lines.push(n === 0 ? "No matching restaurants found." : `Found ${plural(n, "restaurant")}${d.city ? ` in ${d.city}` : ""}.`);
      const top = Array.isArray(d.restaurants) ? d.restaurants.slice(0, 3).map((r: any) => r?.name).filter((x: unknown): x is string => typeof x === "string") : [];
      if (top.length) lines.push(`Top matches: ${top.join(", ")}.`);
      break;
    }
    case "get_menu": {
      const name = rec(d.restaurant)?.name;
      const n = Array.isArray(d.dishes) ? d.dishes.length : null;
      if (n !== null) lines.push(`${typeof name === "string" ? name : "This restaurant"}: ${plural(n, "dish", "dishes")} that suit you.`);
      if (typeof d.hidden_for_your_profile === "number" && d.hidden_for_your_profile > 0) lines.push(`${plural(d.hidden_for_your_profile, "dish", "dishes")} hidden because of your diet or allergies.`);
      break;
    }
    case "add_to_cart":
    case "view_cart": {
      const n = typeof d.item_count === "number" ? d.item_count : null;
      const total = rupees(rec(d.totals)?.total);
      lines.push(n === 0 ? "Your cart is empty." : `${n !== null ? plural(n, "item") : "Items"} in your cart${total ? `, total ${total} including delivery and taxes` : ""}.`);
      const b = rec(d.budget);
      if (b && typeof b.budget === "number") {
        const label = b.source === "stated" ? "your limit for this order" : "your budget";
        lines.push(b.over_budget ? `${rupees(b.over_by)} over ${label} of ${rupees(b.budget)}.` : `Within ${label} of ${rupees(b.budget)}.`);
      }
      break;
    }
    case "preview_order": {
      const total = rupees(rec(d.totals)?.total);
      if (total) lines.push(`Order summary ready: ${total} including delivery and taxes.`);
      if (typeof d.eta_minutes === "number") lines.push(`Estimated delivery in about ${d.eta_minutes} min.`);
      lines.push("Nothing is ordered until you confirm.");
      break;
    }
    case "place_order": {
      const total = rupees(rec(d.totals)?.total);
      lines.push(total ? `Order placed: ${total}.` : "Order placed.");
      break;
    }
    case "track_order": {
      if (typeof d.status === "string") lines.push(`Status: ${d.status.toLowerCase().replace(/_/g, " ")}.`);
      break;
    }
    case "cancel_order": lines.push("Order cancelled."); break;
  }
  return lines;
}
