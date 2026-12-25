import { describe, expect, it } from "vitest";
import { AddToCartInput } from "../src/services/cart.js";

// PATCH /api/cart/items/:dishId forwards its body to addToCart with mode "set"; this is the contract for `max_total` there.
describe("quantity updates accept the stated limit (validated, bounded)", () => {
  const patch = (body: object) => AddToCartInput.safeParse({ ...body, dish_id: "D0001", mode: "set" });
  it("accepts a positive limit", () => { const r = patch({ quantity: 3, max_total: 250 }); expect(r.success && r.data.max_total).toBe(250); expect(r.success && r.data.mode).toBe("set"); });
  it("the limit is optional", () => expect(patch({ quantity: 3 }).success).toBe(true));
  it.each([0, -5, 1_000_001, "250", null, Number.NaN])("rejects max_total=%j", (v) => expect(patch({ quantity: 3, max_total: v }).success).toBe(false));
});
