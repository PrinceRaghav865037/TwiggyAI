// Delivery ETA. Deterministic and documented (also in README/ARCHITECTURE):
//
//   ETA (minutes) = max(prep_minutes of items)  +  travel_minutes
//   travel_minutes = ceil( haversine_km(restaurant, address) * ROAD_FACTOR / SPEED_KMPH * 60 )
//
// - Items are cooked in parallel by one kitchen, so prep = the slowest item.
// - ROAD_FACTOR 1.3 converts straight-line distance to approximate road distance.
// - SPEED_KMPH 25 is a fixed average city rider speed. No live traffic => repeatable tests.
// - For browsing (no items yet) a restaurant's "base ETA" uses the minimum dish prep time.

export const ROAD_FACTOR = 1.3;
export const SPEED_KMPH = 25;

export interface LatLng {
  lat: number;
  lng: number;
}

export function haversineKm(a: LatLng, b: LatLng): number {
  const R = 6371;
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const h =
    Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

export function travelMinutes(from: LatLng, to: LatLng): number {
  return Math.ceil(((haversineKm(from, to) * ROAD_FACTOR) / SPEED_KMPH) * 60);
}

export function etaMinutes(prepMinutes: number[], from: LatLng, to: LatLng): number {
  const prep = prepMinutes.length ? Math.max(...prepMinutes) : 0;
  return prep + travelMinutes(from, to);
}

/** City centres, used as the default delivery point when a user has no saved address. */
export const CITY_CENTRES: Record<string, LatLng> = {
  Bengaluru: { lat: 12.9716, lng: 77.5946 },
  Mumbai: { lat: 19.076, lng: 72.8777 },
  Delhi: { lat: 28.6139, lng: 77.209 },
  Hyderabad: { lat: 17.385, lng: 78.4867 },
  Chennai: { lat: 13.0827, lng: 80.2707 },
  Pune: { lat: 18.5204, lng: 73.8567 },
};
