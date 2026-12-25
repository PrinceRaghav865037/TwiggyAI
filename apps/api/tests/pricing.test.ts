import { describe, expect, it } from "vitest";
import { assessTotals, computeTotals, effectiveLimit } from "../src/domain/pricing.js";
describe("pricing", () => {
  it("empty cart is free", () => expect(computeTotals(0).total).toBe(0));
  it("adds flat fee and 5% GST", () => expect(computeTotals(200)).toEqual({ subtotal: 200, deliveryFee: 25, tax: 10, total: 235 }));
  it("budget compares grand total", () => {
    expect(assessTotals(235, 200)).toMatchObject({ overBudget: true, overBy: 35 });
    expect(assessTotals(200, 200).overBudget).toBe(false);
    expect(assessTotals(200, null).overBudget).toBe(false);
  });
  it("high value is strictly above 2000", () => { expect(assessTotals(2000, null).highValue).toBe(false); expect(assessTotals(2001, null).highValue).toBe(true); });
});

describe("effectiveLimit: the stricter of profile budget and the stated limit", () => {
  it("a stated limit below the profile budget wins (₹250 beats ₹400)", () => expect(effectiveLimit(400, 250)).toEqual({ limit: 250, source: "stated" }));
  it("a stated limit can never loosen the profile budget", () => expect(effectiveLimit(400, 900)).toEqual({ limit: 400, source: "profile" }));
  it("equal limits count as the profile budget", () => expect(effectiveLimit(400, 400)).toEqual({ limit: 400, source: "profile" }));
  it("works with only one of them", () => {
    expect(effectiveLimit(null, 250)).toEqual({ limit: 250, source: "stated" });
    expect(effectiveLimit(400, null)).toEqual({ limit: 400, source: "profile" });
    expect(effectiveLimit(undefined, undefined)).toEqual({ limit: null, source: null });
  });
  it("is judged against the GRAND total (items + delivery + GST), not the item subtotal", () => {
    const eff = effectiveLimit(400, 250);
    expect(assessTotals(computeTotals(200).total, eff.limit).overBudget).toBe(false); // 200 -> 235 total
    expect(assessTotals(computeTotals(220).total, eff.limit).overBudget).toBe(true);  // 220 -> 256 total, over 250 though items < 250
  });
});
