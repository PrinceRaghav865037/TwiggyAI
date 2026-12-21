import { describe, expect, it } from "vitest";
import { normalizeAllergen, normalizeAllergens, normalizeCity, normalizeDiet } from "../src/domain/normalize.js";

describe("normalizeCity", () => {
  it.each([["Bangalore","Bengaluru"],["  bengaluru ","Bengaluru"],["BOMBAY","Mumbai"],["New  Delhi","Delhi"],["madras","Chennai"],["Pune","Pune"],["hyderabad","Hyderabad"]])("%s -> %s", (i, o) => expect(normalizeCity(i)).toBe(o));
  it("rejects unknown / non-strings", () => { expect(normalizeCity("Atlantis")).toBeNull(); expect(normalizeCity(42)).toBeNull(); expect(normalizeCity(undefined)).toBeNull(); });
});
describe("normalizeDiet", () => {
  it.each([["veg","veg"],["Vegetarian","veg"],["non-veg","nonveg"],["Non Vegetarian","nonveg"],["JAIN","jain"],["egg","eggetarian"],["eggetarian","eggetarian"]])("%s -> %s", (i, o) => expect(normalizeDiet(i)).toBe(o));
  it("rejects unknown", () => { expect(normalizeDiet("keto")).toBeNull(); expect(normalizeDiet(null)).toBeNull(); });
});
describe("normalizeAllergen", () => {
  it.each([["peanuts","peanut"],["Peanut","peanut"],["Tree Nuts","tree_nut"],["tree-nut","tree_nut"],["nuts","tree_nut"],["eggs","egg"],["Milk","dairy"],["prawns","shellfish"],["shrimp","shellfish"],["wheat","gluten"],["soya","soy"],["peanut allergy","peanut"],["gluten","gluten"],["soy","soy"]])("%s -> %s", (i, o) => expect(normalizeAllergen(i)).toBe(o));
  it("keeps unknown allergens (fail closed) instead of dropping them", () => expect(normalizeAllergen("Mustard")).toBe("mustard"));
  it("returns null for empty / non-string", () => { expect(normalizeAllergen("  ")).toBeNull(); expect(normalizeAllergen(3)).toBeNull(); });
  it("list: dedupes, sorts, accepts comma string", () => {
    expect(normalizeAllergens(["Peanuts","peanut","Eggs"])).toEqual(["egg","peanut"]);
    expect(normalizeAllergens("peanuts, tree nuts")).toEqual(["peanut","tree_nut"]);
    expect(normalizeAllergens(undefined)).toEqual([]);
  });
});
