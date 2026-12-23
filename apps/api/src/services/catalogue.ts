// Restaurant search + menus. Every dish is run through checkDish() against the
// caller's profile: ineligible dishes are not returned unless explicitly asked for.

import { z } from "zod";
import { config } from "../config.js";
import { getPrisma } from "../db.js";
import { AppError } from "../errors.js";
import { checkDish } from "../domain/eligibility.js";
import { etaMinutes, travelMinutes } from "../domain/eta.js";
import { restaurantOpenState } from "../domain/hours.js";
import { normalizeCity } from "../domain/normalize.js";
import { parseSearchQuery } from "../domain/query.js";
import { sanitizeUntrustedText } from "../domain/untrusted.js";
import { parseOrThrow, type AuthUser } from "./auth.js";
import { deliveryPointFor } from "./profile.js";

export const SearchInput = z.object({
  city: z.string().optional(),
  cuisine: z.string().trim().optional(),
  query: z.string().trim().max(200).optional(),
  veg_only: z.boolean().optional(),
  max_price: z.number().positive().optional(), // per-dish price cap, rupees
  min_rating: z.number().min(0).max(5).optional(),
  max_eta_minutes: z.number().positive().optional(),
  min_spice: z.number().int().min(0).max(5).optional(),
  max_spice: z.number().int().min(0).max(5).optional(),
  include_closed: z.boolean().optional(),
  limit: z.number().int().min(1).max(30).optional(),
});
export type SearchInput = z.infer<typeof SearchInput>;

export interface DishView {
  id: string; name: string; price: number; veg_type: string; jain_friendly: boolean;
  spice_level: number; allergens: string[]; prep_minutes: number; rating: number;
  eta_minutes: number; restaurant_id?: string;
  eligible?: boolean; ineligible_reason?: string;
}

/** Restaurant text is untrusted: strip injected instructions, tell the consumer we did. */
export function safeRestaurantText(description: string) {
  const s = sanitizeUntrustedText(description);
  return { description: s.text, description_flagged: s.flagged, untrusted_content: true as const };
}

export async function searchRestaurants(user: AuthUser, raw: unknown) {
  const f = parseOrThrow(SearchInput, raw ?? {});
  const city = f.city ? normalizeCity(f.city) : user.city;
  if (!city) throw new AppError("INVALID_INPUT", `Unknown city "${f.city}"`);
  const cuisine = f.cuisine?.toLowerCase();
  // Dietary words in the free-text query become filters (see domain/query.ts); they only narrow results.
  const pq = parseSearchQuery(f.query);
  const tokens = pq.terms;
  const now = new Date();

  const rows = await getPrisma().restaurant.findMany({
    where: { city, ...(f.min_rating !== undefined && { rating: { gte: f.min_rating } }) },
    include: { dishes: true },
  });
  const point = await deliveryPointFor(user, city);

  const out = [];
  for (const r of rows) {
    if (cuisine && !r.cuisine.toLowerCase().includes(cuisine)) continue;
    const open = restaurantOpenState(r, now, config.enforceOpenHours);
    if (!open.open && !f.include_closed) continue;

    const rText = `${r.name} ${r.cuisine}`.toLowerCase();
    const travel = travelMinutes(r, point);
    const matches = r.dishes.filter((d) => {
      if (!d.available) return false;
      if (!checkDish(d, user).ok) return false; // diet + allergen guardrail
      if ((f.veg_only || pq.vegOnly) && d.vegType !== "veg") return false;
      if (pq.requireJain && !d.jainFriendly) return false;
      if (pq.excludeAllergens.some((a) => d.allergens.includes(a))) return false;
      if (f.max_price !== undefined && d.price > f.max_price) return false;
      if (f.min_spice !== undefined && d.spiceLevel < f.min_spice) return false;
      if (f.max_spice !== undefined && d.spiceLevel > f.max_spice) return false;
      if (f.max_eta_minutes !== undefined && d.prepMinutes + travel > f.max_eta_minutes) return false;
      const hay = `${rText} ${d.name.toLowerCase()}`;
      return tokens.every((t) => hay.includes(t));
    });
    if (matches.length === 0) continue;

    matches.sort((a, b) => b.rating - a.rating || a.price - b.price);
    out.push({
      id: r.id, name: r.name, city: r.city, cuisine: r.cuisine, rating: r.rating, price_band: r.priceBand,
      open: open.open, closed_reason: open.reason ?? null, open_hours: r.openHours,
      ...safeRestaurantText(r.description),
      eta_minutes: Math.min(...matches.map((d) => d.prepMinutes)) + travel,
      matching_dish_count: matches.length,
      top_dishes: matches.slice(0, 5).map((d): DishView => dishView(d, travel)),
    });
  }
  out.sort((a, b) => b.rating - a.rating || a.eta_minutes - b.eta_minutes);
  return { city, count: out.length, restaurants: out.slice(0, f.limit ?? 10) };
}

function dishView(d: { id: string; name: string; price: number; vegType: string; jainFriendly: boolean; spiceLevel: number; allergens: string[]; prepMinutes: number; rating: number }, travel: number): DishView {
  return {
    id: d.id, name: d.name, price: d.price, veg_type: d.vegType, jain_friendly: d.jainFriendly,
    spice_level: d.spiceLevel, allergens: d.allergens, prep_minutes: d.prepMinutes, rating: d.rating,
    eta_minutes: d.prepMinutes + travel,
  };
}

export const MenuInput = z.object({
  restaurant_id: z.string().trim().min(1),
  veg_only: z.boolean().optional(),
  max_price: z.number().positive().optional(),
  min_spice: z.number().int().min(0).max(5).optional(),
  max_spice: z.number().int().min(0).max(5).optional(),
  include_ineligible: z.boolean().optional(), // show blocked dishes WITH the reason
});

export async function getMenu(user: AuthUser, raw: unknown) {
  const f = parseOrThrow(MenuInput, raw);
  const r = await getPrisma().restaurant.findUnique({ where: { id: f.restaurant_id.toUpperCase() }, include: { dishes: { orderBy: { id: "asc" } } } });
  if (!r) throw new AppError("NOT_FOUND", `Restaurant ${f.restaurant_id} not found`);
  const open = restaurantOpenState(r, new Date(), config.enforceOpenHours);
  const travel = travelMinutes(r, await deliveryPointFor(user, r.city));

  let hidden = 0;
  const dishes: DishView[] = [];
  for (const d of r.dishes) {
    if (f.veg_only && d.vegType !== "veg") continue;
    if (f.max_price !== undefined && d.price > f.max_price) continue;
    if (f.min_spice !== undefined && d.spiceLevel < f.min_spice) continue;
    if (f.max_spice !== undefined && d.spiceLevel > f.max_spice) continue;
    const e = checkDish(d, user);
    const ok = e.ok && d.available;
    if (!ok && !f.include_ineligible) { hidden++; continue; }
    dishes.push({ ...dishView(d, travel), eligible: ok, ...(ok ? {} : { ineligible_reason: e.reason ?? "currently unavailable" }) });
  }
  return {
    restaurant: {
      id: r.id, name: r.name, city: r.city, cuisine: r.cuisine, rating: r.rating, price_band: r.priceBand,
      open: open.open, closed_reason: open.reason ?? null, open_hours: r.openHours, ...safeRestaurantText(r.description),
    },
    dishes,
    hidden_for_your_profile: hidden,
  };
}

export async function getRestaurant(user: AuthUser, id: string) {
  const m = await getMenu(user, { restaurant_id: id });
  return m.restaurant;
}

export { etaMinutes };
