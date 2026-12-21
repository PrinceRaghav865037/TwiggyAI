import { createHash, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";

/** Unpredictable 256-bit bearer token / confirmation id (base64url). */
export function randomSecret(prefix: string): string {
  return `${prefix}_${randomBytes(32).toString("base64url")}`;
}

/** Only hashes of tokens are stored; a DB leak does not leak usable credentials. */
export function sha256(s: string): string {
  return createHash("sha256").update(s).digest("hex");
}

export function hashPassword(password: string): string {
  const salt = randomBytes(16).toString("hex");
  const hash = scryptSync(password, salt, 64).toString("hex");
  return `${salt}:${hash}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  const [salt, hash] = stored.split(":");
  if (!salt || !hash) return false;
  const candidate = scryptSync(password, salt, 64);
  const expected = Buffer.from(hash, "hex");
  return candidate.length === expected.length && timingSafeEqual(candidate, expected);
}

/**
 * Binds a confirmation to the EXACT cart: restaurant, every dish+quantity
 * (sorted, so order-insensitive) and the total. Any change => different hash.
 */
export function cartFingerprint(
  restaurantId: string | null,
  items: { dishId: string; quantity: number }[],
  total: number,
): string {
  const body = [...items]
    .sort((a, b) => a.dishId.localeCompare(b.dishId))
    .map((i) => `${i.dishId}x${i.quantity}`)
    .join(",");
  return sha256(`${restaurantId ?? "-"}|${body}|${total}`);
}
