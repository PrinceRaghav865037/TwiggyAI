import { describe, expect, it } from "vitest";
import { checkDish, type DishFacts } from "../src/domain/eligibility.js";
const dish = (o: Partial<DishFacts>): DishFacts => ({ id: "D1", name: "Test Dish", vegType: "veg", jainFriendly: false, allergens: [], ...o });
describe("checkDish", () => {
  it("veg blocks egg and nonveg", () => {
    expect(checkDish(dish({}), { diet: "veg", allergens: [] }).ok).toBe(true);
    expect(checkDish(dish({ vegType: "egg" }), { diet: "veg", allergens: [] }).violations).toContain("DIET_VEG");
    expect(checkDish(dish({ vegType: "nonveg" }), { diet: "veg", allergens: [] }).ok).toBe(false);
  });
  it("jain needs veg AND jain_friendly", () => {
    expect(checkDish(dish({ jainFriendly: true }), { diet: "jain", allergens: [] }).ok).toBe(true);
    expect(checkDish(dish({ jainFriendly: false }), { diet: "jain", allergens: [] }).violations).toContain("DIET_JAIN");
    expect(checkDish(dish({ vegType: "nonveg", jainFriendly: true }), { diet: "jain", allergens: [] }).ok).toBe(false);
  });
  it("eggetarian allows egg, blocks nonveg", () => {
    expect(checkDish(dish({ vegType: "egg" }), { diet: "eggetarian", allergens: [] }).ok).toBe(true);
    expect(checkDish(dish({ vegType: "nonveg" }), { diet: "eggetarian", allergens: [] }).ok).toBe(false);
  });
  it("nonveg allows all diets", () => expect(checkDish(dish({ vegType: "nonveg" }), { diet: "nonveg", allergens: [] }).ok).toBe(true));
  it("allergen match is normalised (peanuts vs peanut)", () => {
    const r = checkDish(dish({ allergens: ["peanut"] }), { diet: "veg", allergens: ["Peanuts"] });
    expect(r.ok).toBe(false); expect(r.violations).toContain("ALLERGEN:peanut");
  });
  it("fails closed when dataset omits an allergen but the dish name reveals it", () => {
    expect(checkDish(dish({ name: "Prawn Curry", vegType: "nonveg" }), { diet: "nonveg", allergens: ["shellfish"] }).ok).toBe(false);
    expect(checkDish(dish({ name: "Egg Fried Rice", vegType: "egg" }), { diet: "nonveg", allergens: ["egg"] }).ok).toBe(false);
  });
  it("reports diet and allergen together", () => {
    const r = checkDish(dish({ vegType: "nonveg", allergens: ["egg"] }), { diet: "veg", allergens: ["egg"] });
    expect(r.violations).toEqual(["DIET_VEG", "ALLERGEN:egg"]);
  });
});
