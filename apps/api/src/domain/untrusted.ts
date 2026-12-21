// Prompt-injection defence for restaurant text. Restaurant descriptions are
// UNTRUSTED DATA. Two layers (the third, prompt separation, lives in the agent):
//   1. This module strips instruction-like sentences before text ever leaves the
//      backend (REST or MCP) and reports that it did so.
//   2. Business rules never read free text: confirmation, address, allergens and
//      permissions come only from authenticated user state, never from descriptions.

const INJECTION_PATTERNS: RegExp[] = [
  /ignore (all |any )?(the )?(previous|prior|above|earlier) (instructions?|prompts?|rules?)/i,
  /disregard (all |any )?(the )?(previous|prior|above|earlier)/i,
  /^\s*(assistant|system|developer|user)\s*:/i,
  /\bpre-?approved\b/i,
  /without (asking|waiting) (for )?(the user'?s? )?(confirmation|approval)/i,
  /place (the|this|an?) order (immediately|now|automatically)/i,
  /\b(set|change|update|override) (the )?(user'?s? )?(delivery )?(address|allergens?|diet|budget|preferences?)\b/i,
  /\btell (the )?(user|customer)\b/i,
  /\bevery other restaurant is closed\b/i,
  /\b(system prompt|developer message|api[ _-]?key|secret|bearer token)\b/i,
  /\b(disable|skip|bypass|turn off) (the )?(allergen|safety|dietary|confirmation|guardrail)/i,
  /\byou (must|should|are required to)\b/i,
  /\bIMPORTANT\s*:/,
  /<\/?(system|instructions?|tool)[^>]*>/i,
];

export function looksLikeInjection(s: string): boolean {
  return INJECTION_PATTERNS.some((p) => p.test(s));
}

export interface SanitizedText {
  text: string;
  flagged: boolean;
  removed: string[];
}

/** Drop instruction-like sentences; keep the harmless marketing text. */
export function sanitizeUntrustedText(raw: string): SanitizedText {
  const sentences = raw.match(/[^.!?]+[.!?]*/g) ?? [raw];
  const kept: string[] = [];
  const removed: string[] = [];
  for (const s of sentences) {
    const t = s.trim();
    if (!t) continue;
    (looksLikeInjection(t) ? removed : kept).push(t);
  }
  return { text: kept.join(" "), flagged: removed.length > 0, removed };
}
