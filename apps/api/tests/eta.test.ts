import { describe, expect, it } from "vitest";
import { CITY_CENTRES, etaMinutes, haversineKm, travelMinutes } from "../src/domain/eta.js";

describe("ETA", () => {
  it("haversine: zero distance and known distance", () => {
    expect(haversineKm(CITY_CENTRES.Delhi!, CITY_CENTRES.Delhi!)).toBe(0);
    // Delhi -> Mumbai is ~1150 km great-circle
    const d = haversineKm(CITY_CENTRES.Delhi!, CITY_CENTRES.Mumbai!);
    expect(d).toBeGreaterThan(1100); expect(d).toBeLessThan(1200);
  });
  it("travel minutes = ceil(km*1.3/25*60)", () => {
    const a = { lat: 12.9716, lng: 77.5946 }, b = { lat: 13.0716, lng: 77.5946 }; // ~11.12 km
    const km = haversineKm(a, b);
    expect(travelMinutes(a, b)).toBe(Math.ceil((km * 1.3) / 25 * 60));
    expect(travelMinutes(a, a)).toBe(0);
  });
  it("ETA = slowest item prep + travel; deterministic", () => {
    const a = { lat: 12.9716, lng: 77.5946 }, b = { lat: 13.0716, lng: 77.5946 };
    const t = travelMinutes(a, b);
    expect(etaMinutes([10, 30, 18], a, b)).toBe(30 + t);
    expect(etaMinutes([10, 30, 18], a, b)).toBe(etaMinutes([18, 10, 30], a, b));
    expect(etaMinutes([], a, a)).toBe(0);
  });
});
