// Free-text restaurant/dish search queries written by people (or by an LLM) often contain
// DIETARY words ("jain food, gluten free", "vegetarian dinner", "no dairy") that never appear in
// restaurant or dish NAMES. Matching them literally makes every such search return nothing.
// This turns them into the filters they mean. It can only NARROW results: the user's profile
// diet/allergen/closed-restaurant guardrails are applied separately and always.
import { normalizeAllergen } from "./normalize.js";

export interface ParsedQuery {
  terms: string[];          // words that must appear in restaurant name / cuisine / dish name
  requireJain: boolean;     // "jain"
  vegOnly: boolean;         // "vegetarian" / "vegan"
  excludeAllergens: string[]; // "gluten free", "no dairy", "without nuts" (canonical names)
}

// Words that never occur in the dataset's names (checked against all 120 restaurants / 3000 dishes)
// and carry no search meaning. NOTE: "veg" and "egg" are deliberately NOT here; they are in dish names.
const FILLER = new Set([
  "food", "foods", "meal", "meals", "dish", "dishes", "please", "some", "something", "any", "the", "a", "an", "and",
  "for", "with", "me", "i", "want", "need", "my", "to", "of", "in", "under", "near",
  "lunch", "dinner", "breakfast", "snack", "snacks", "free", "no", "without",
]);

export function parseSearchQuery(q: string | undefined | null): ParsedQuery {
  const words = (q ?? "").toLowerCase().replace(/[^a-z0-9\s'-]/g, " ").split(/\s+/).filter(Boolean);
  const out: ParsedQuery = { terms: [], requireJain: false, vegOnly: false, excludeAllergens: [] };
  const add = (a: string | null) => { if (a && !out.excludeAllergens.includes(a)) out.excludeAllergens.push(a); };
  const consumed = new Set<number>();

  words.forEach((w, i) => {
    // "<allergen> free" / "<allergen>-free"
    if (w === "free" && i > 0) { const a = normalizeAllergen(words[i - 1]); if (a) { add(a); consumed.add(i - 1); consumed.add(i); } }
    const m = /^([a-z]+)-free$/.exec(w);
    if (m) { const a = normalizeAllergen(m[1]); if (a) { add(a); consumed.add(i); } }
    // "no <allergen>" / "without <allergen>"
    if ((w === "no" || w === "without") && i + 1 < words.length) { const a = normalizeAllergen(words[i + 1]); if (a) { add(a); consumed.add(i); consumed.add(i + 1); } }
  });
  words.forEach((w, i) => {
    if (consumed.has(i)) return;
    if (w === "jain") out.requireJain = true;
    else if (w === "vegetarian" || w === "vegan") out.vegOnly = true;
    else if (/^[a-z]+-free$/.test(w) || FILLER.has(w)) return;
    else out.terms.push(w);
  });
  return out;
}
