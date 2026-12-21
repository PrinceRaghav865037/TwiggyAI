import { describe, expect, it } from "vitest";
import { restaurantOpenState, withinHours } from "../src/domain/hours.js";
import { cartFingerprint, hashPassword, randomSecret, sha256, verifyPassword } from "../src/domain/crypto.js";
// 2026-01-01T05:30Z = 11:00 IST ; 20:30Z = 02:00 IST(next day) ; 18:30Z = 00:00 IST
const at = (iso: string) => new Date(iso);
describe("hours", () => {
  it("normal window", () => { expect(withinHours("10:00-23:00", at("2026-01-01T05:30:00Z"))).toBe(true); expect(withinHours("10:00-23:00", at("2026-01-01T20:00:00Z"))).toBe(false); });
  it("overnight window 18:00-02:00", () => { expect(withinHours("18:00-02:00", at("2026-01-01T18:30:00Z"))).toBe(true); expect(withinHours("18:00-02:00", at("2026-01-01T05:30:00Z"))).toBe(false); });
  it("is_open=false always closed; hours opt-in", () => {
    const night = at("2026-01-01T20:00:00Z");
    expect(restaurantOpenState({ isOpen: false, openHours: "10:00-23:00" }, at("2026-01-01T05:30:00Z"), false)).toEqual({ open: false, reason: "CLOSED_FLAG" });
    expect(restaurantOpenState({ isOpen: true, openHours: "10:00-23:00" }, night, false).open).toBe(true);
    expect(restaurantOpenState({ isOpen: true, openHours: "10:00-23:00" }, night, true).reason).toBe("OUTSIDE_HOURS");
  });
});
describe("crypto", () => {
  it("secrets are unique and long", () => { const a = randomSecret("tw"), b = randomSecret("tw"); expect(a).not.toBe(b); expect(a.length).toBeGreaterThan(40); });
  it("password hashing verifies", () => { const h = hashPassword("s3cret!"); expect(verifyPassword("s3cret!", h)).toBe(true); expect(verifyPassword("nope", h)).toBe(false); expect(verifyPassword("x", "garbage")).toBe(false); });
  it("fingerprint is order-insensitive but sensitive to qty, dish, total, restaurant", () => {
    const base = cartFingerprint("R1", [{ dishId: "D1", quantity: 1 }, { dishId: "D2", quantity: 2 }], 300);
    expect(cartFingerprint("R1", [{ dishId: "D2", quantity: 2 }, { dishId: "D1", quantity: 1 }], 300)).toBe(base);
    expect(cartFingerprint("R1", [{ dishId: "D1", quantity: 2 }, { dishId: "D2", quantity: 2 }], 300)).not.toBe(base);
    expect(cartFingerprint("R1", [{ dishId: "D1", quantity: 1 }, { dishId: "D3", quantity: 2 }], 300)).not.toBe(base);
    expect(cartFingerprint("R1", [{ dishId: "D1", quantity: 1 }, { dishId: "D2", quantity: 2 }], 301)).not.toBe(base);
    expect(cartFingerprint("R2", [{ dishId: "D1", quantity: 1 }, { dishId: "D2", quantity: 2 }], 300)).not.toBe(base);
    expect(sha256("a")).toHaveLength(64);
  });
});
