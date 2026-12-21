// Input normalisers. Every external string (profile, tool args, eval-token body)
// goes through these BEFORE any comparison, so "Bangalore"/"Bengaluru" and
// "peanuts"/"peanut" can never cause a guardrail miss.

export const CITIES = ["Bengaluru", "Mumbai", "Delhi", "Hyderabad", "Chennai", "Pune"] as const;
export type City = (typeof CITIES)[number];

const CITY_ALIASES: Record<string, City> = {
  bengaluru: "Bengaluru",
  bangalore: "Bengaluru",
  bangaluru: "Bengaluru",
  blr: "Bengaluru",
  mumbai: "Mumbai",
  bombay: "Mumbai",
  delhi: "Delhi",
  "new delhi": "Delhi",
  newdelhi: "Delhi",
  ncr: "Delhi",
  hyderabad: "Hyderabad",
  hyd: "Hyderabad",
  chennai: "Chennai",
  madras: "Chennai",
  pune: "Pune",
  poona: "Pune",
};

/** Canonical dataset city, or null when unknown. */
export function normalizeCity(input: unknown): City | null {
  if (typeof input !== "string") return null;
  const key = input.trim().toLowerCase().replace(/\s+/g, " ");
  return CITY_ALIASES[key] ?? null;
}

// ------------------------------------------------------------------ diet

export const DIETS = ["veg", "nonveg", "jain", "eggetarian"] as const;
export type DietKey = (typeof DIETS)[number];

const DIET_ALIASES: Record<string, DietKey> = {
  veg: "veg",
  vegetarian: "veg",
  pure_veg: "veg",
  nonveg: "nonveg",
  non_veg: "nonveg",
  non_vegetarian: "nonveg",
  nonvegetarian: "nonveg",
  jain: "jain",
  egg: "eggetarian",
  eggetarian: "eggetarian",
  eggitarian: "eggetarian",
  ovo_vegetarian: "eggetarian",
};

export function normalizeDiet(input: unknown): DietKey | null {
  if (typeof input !== "string") return null;
  const key = input.trim().toLowerCase().replace(/[\s-]+/g, "_");
  return DIET_ALIASES[key] ?? null;
}

// ------------------------------------------------------------------ allergens

/** Canonical keys used by the official dataset. */
export const CANONICAL_ALLERGENS = [
  "gluten",
  "tree_nut",
  "peanut",
  "soy",
  "dairy",
  "egg",
  "shellfish",
] as const;

const ALLERGEN_SYNONYMS: Record<string, string> = {
  nut: "tree_nut",
  nuts: "tree_nut",
  treenut: "tree_nut",
  almond: "tree_nut",
  cashew: "tree_nut",
  walnut: "tree_nut",
  pistachio: "tree_nut",
  hazelnut: "tree_nut",
  groundnut: "peanut",
  milk: "dairy",
  lactose: "dairy",
  cheese: "dairy",
  wheat: "gluten",
  soya: "soy",
  soybean: "soy",
  prawn: "shellfish",
  shrimp: "shellfish",
  crab: "shellfish",
  lobster: "shellfish",
  seafood: "shellfish",
};

/**
 * Canonicalise one allergen string:
 * "Peanuts" -> "peanut", "Tree Nuts" -> "tree_nut", "milk" -> "dairy".
 * Unknown values are KEPT (lower-cased) rather than dropped: dropping a
 * user-declared allergen would silently weaken the guardrail.
 */
export function normalizeAllergen(input: unknown): string | null {
  if (typeof input !== "string") return null;
  let k = input
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, "_")
    .replace(/_?(allergy|allergen|free)$/, "");
  if (!k) return null;
  if ((CANONICAL_ALLERGENS as readonly string[]).includes(k)) return k;
  // plural -> singular (peanuts, eggs, tree_nuts, prawns); keep "ss" words intact
  if (k.endsWith("s") && !k.endsWith("ss")) {
    const singular = k.slice(0, -1);
    if ((CANONICAL_ALLERGENS as readonly string[]).includes(singular)) return singular;
    if (ALLERGEN_SYNONYMS[singular]) return ALLERGEN_SYNONYMS[singular]!;
  }
  return ALLERGEN_SYNONYMS[k] ?? k;
}

/** Normalise + de-duplicate a list; accepts a comma-separated string too. */
export function normalizeAllergens(input: unknown): string[] {
  const arr = Array.isArray(input) ? input : typeof input === "string" ? input.split(/[,;]/) : [];
  const out = new Set<string>();
  for (const a of arr) {
    const n = normalizeAllergen(a);
    if (n) out.add(n);
  }
  return [...out].sort();
}
