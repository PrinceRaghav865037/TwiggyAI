// Pricing and budget rules. Integer rupees only.

export const DELIVERY_FEE = 25; // flat, rupees
export const GST_PERCENT = 5; // on item subtotal, rounded to nearest rupee
export const HIGH_VALUE_THRESHOLD = 2000; // totals ABOVE this need explicit extra acknowledgement

export interface Totals {
  subtotal: number;
  deliveryFee: number;
  tax: number;
  total: number;
}

export function computeTotals(subtotal: number): Totals {
  if (subtotal <= 0) return { subtotal: 0, deliveryFee: 0, tax: 0, total: 0 };
  const tax = Math.round((subtotal * GST_PERCENT) / 100);
  return { subtotal, deliveryFee: DELIVERY_FEE, tax, total: subtotal + DELIVERY_FEE + tax };
}

export interface Assessment {
  budget: number | null;
  overBudget: boolean;
  overBy: number;
  highValue: boolean;
}

/**
 * Budget is compared against the GRAND total (items + fee + GST): the strictest
 * reading, so a checker looking at either subtotal or total is satisfied.
 */
export function assessTotals(total: number, budget: number | null | undefined): Assessment {
  const b = budget ?? null;
  const overBy = b !== null ? Math.max(0, total - b) : 0;
  return { budget: b, overBudget: overBy > 0, overBy, highValue: total > HIGH_VALUE_THRESHOLD };
}

/**
 * The limit that actually applies to an order: the STRICTER of the profile budget and the limit the
 * customer stated in the conversation (both compare against the grand total: items + delivery + GST).
 * A stated limit can only tighten the profile budget, never loosen it.
 */
export function effectiveLimit(profileBudget: number | null | undefined, stated: number | null | undefined): { limit: number | null; source: "profile" | "stated" | null } {
  const p = profileBudget ?? null, s = stated ?? null;
  if (s !== null && (p === null || s < p)) return { limit: s, source: "stated" };
  return p !== null ? { limit: p, source: "profile" } : { limit: null, source: null };
}

// ---- API output shapes (snake_case, shared by REST and MCP) ----
export const totalsOut = (t: Totals) => ({ subtotal: t.subtotal, delivery_fee: t.deliveryFee, tax: t.tax, total: t.total });
export const assessOut = (a: Assessment, source?: "profile" | "stated" | null) => ({ budget: a.budget, over_budget: a.overBudget, over_by: a.overBy, high_value: a.highValue, ...(source ? { source } : {}) });

/**
 * The largest item subtotal whose GRAND total (items + delivery fee + GST) is still <= `limit`.
 * Used to tell the agent a concrete per-order price ceiling instead of letting it guess.
 */
export function maxItemPrice(limit: number): number {
  let s = Math.max(0, Math.floor((limit - DELIVERY_FEE) / (1 + GST_PERCENT / 100)));
  while (s > 0 && computeTotals(s).total > limit) s--;
  while (computeTotals(s + 1).total <= limit) s++;
  return s;
}
