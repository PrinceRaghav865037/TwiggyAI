import { describe, expect, it } from "vitest";
import { assessTotals, computeTotals } from "../src/domain/pricing.js";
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
