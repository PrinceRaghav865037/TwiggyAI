import { describe, expect, it } from "vitest";
import { parseSearchQuery } from "../src/domain/query.js";

describe("parseSearchQuery: dietary words become filters, never literal name matches", () => {
  it("'jain food gluten free' -> jain filter + gluten exclusion, no literal terms", () => {
    expect(parseSearchQuery("jain food gluten free")).toEqual({ terms: [], requireJain: true, vegOnly: false, excludeAllergens: ["gluten"] });
  });
  it("vegetarian / vegan -> veg-only", () => {
    expect(parseSearchQuery("vegetarian dinner")).toMatchObject({ terms: [], vegOnly: true });
    expect(parseSearchQuery("vegan thali")).toMatchObject({ terms: ["thali"], vegOnly: true });
  });
  it("'no dairy', 'without nuts', 'soy-free', 'dairy free' -> canonical allergen exclusions", () => {
    expect(parseSearchQuery("dessert no dairy").excludeAllergens).toEqual(["dairy"]);
    expect(parseSearchQuery("dessert without nuts")).toMatchObject({ terms: ["dessert"], excludeAllergens: ["tree_nut"] });
    expect(parseSearchQuery("chinese soy-free")).toMatchObject({ terms: ["chinese"], excludeAllergens: ["soy"] });
    expect(parseSearchQuery("dairy free dinner").excludeAllergens).toEqual(["dairy"]);
  });
  it("'egg' and 'veg' stay normal search words (they are part of dish names)", () => {
    expect(parseSearchQuery("egg fried rice").terms).toEqual(["egg", "fried", "rice"]);
    expect(parseSearchQuery("veg biryani").terms).toEqual(["veg", "biryani"]);
  });
  it("'no egg' / 'egg free' exclude the allergen but 'egg fried rice' does not", () => {
    expect(parseSearchQuery("fried rice no egg")).toMatchObject({ terms: ["fried", "rice"], excludeAllergens: ["egg"] });
    expect(parseSearchQuery("egg fried rice").excludeAllergens).toEqual([]);
  });
  it("filler and meal-time words are ignored; real words stay", () => {
    expect(parseSearchQuery("some light lunch please").terms).toEqual(["light"]);
    expect(parseSearchQuery("paneer biryani for the office").terms).toEqual(["paneer", "biryani", "office"]);
  });
  it("empty / undefined / punctuation-only queries are no-ops", () => {
    for (const q of [undefined, null, "", "   ", "!!!"]) expect(parseSearchQuery(q as any)).toEqual({ terms: [], requireJain: false, vegOnly: false, excludeAllergens: [] });
  });
  it("can only narrow: it never produces a filter that widens beyond the profile", () => {
    const p = parseSearchQuery("jain vegetarian gluten free no dairy");
    expect(p.requireJain && p.vegOnly).toBe(true);
    expect(p.excludeAllergens.sort()).toEqual(["dairy", "gluten"]);
  });
});
