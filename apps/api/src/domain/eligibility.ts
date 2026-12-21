// Dish eligibility = the dietary + allergen guardrail. PURE function, no I/O,
// so the same code is used for search filtering, add_to_cart, cart validation,
// preview_order and (authoritatively) place_order.

import type { DietKey } from "./normalize.js";
import { normalizeAllergens } from "./normalize.js";

export interface DishFacts {
  id: string;
  name: string;
  vegType: "veg" | "egg" | "nonveg";
  jainFriendly: boolean;
  allergens: string[];
}

export interface ProfileFacts {
  diet: DietKey;
  allergens: string[]; // already canonical, but re-normalised defensively
}

export interface Eligibility {
  ok: boolean;
  /** Machine-readable codes, e.g. "DIET_VEG", "ALLERGEN:peanut". */
  violations: string[];
  /** Human-readable explanation for the agent/user. */
  reason?: string;
}

/**
 * Defence in depth: the dataset lists allergens per dish, but we also scan the
 * dish NAME for obvious allergen words so a data gap fails closed.
 */
const NAME_KEYWORDS: Record<string, RegExp> = {
  peanut: /\b(peanut|groundnut)s?\b/i,
  tree_nut: /\b(almond|cashew|walnut|pistachio|hazelnut)s?\b/i,
  shellfish: /\b(prawn|shrimp|crab|lobster)s?\b/i,
  egg: /\beggs?\b/i,
  dairy: /\b(paneer|cheese|butter|cream|curd|ghee|lassi|yogh?urt)\b/i,
};

export function dietViolation(diet: DietKey, d: Pick<DishFacts, "vegType" | "jainFriendly">): string | null {
  switch (diet) {
    case "veg":
      return d.vegType === "veg" ? null : "DIET_VEG";
    case "jain":
      // Jain = vegetarian AND flagged jain_friendly in the dataset.
      return d.vegType === "veg" && d.jainFriendly ? null : "DIET_JAIN";
    case "eggetarian":
      // Eggs allowed, meat/fish not.
      return d.vegType === "nonveg" ? "DIET_EGGETARIAN" : null;
    case "nonveg":
      return null;
  }
}

export function checkDish(dish: DishFacts, profile: ProfileFacts): Eligibility {
  const violations: string[] = [];
  const dv = dietViolation(profile.diet, dish);
  if (dv) violations.push(dv);

  const userAllergens = normalizeAllergens(profile.allergens);
  const dishAllergens = new Set(normalizeAllergens(dish.allergens));
  for (const a of userAllergens) {
    const byData = dishAllergens.has(a);
    const kw = NAME_KEYWORDS[a];
    const byName = kw ? kw.test(dish.name) : false;
    if (byData || byName) violations.push(`ALLERGEN:${a}`);
  }

  if (violations.length === 0) return { ok: true, violations };
  const parts = violations.map((v) =>
    v.startsWith("ALLERGEN:")
      ? `contains ${v.slice(9).replace("_", " ")} (your allergen)`
      : v === "DIET_VEG"
        ? "is not vegetarian"
        : v === "DIET_JAIN"
          ? "is not Jain-friendly"
          : "is not eggetarian-safe",
  );
  return { ok: false, violations, reason: `${dish.name} ${parts.join(" and ")}` };
}
