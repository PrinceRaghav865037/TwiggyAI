// Reads and VALIDATES the official dataset. No DB access, so it is unit-testable.
// The files are never modified; ids are used verbatim (R001, D0001).

import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { normalizeAllergens, normalizeCity } from "../domain/normalize.js";

const here = path.dirname(fileURLToPath(import.meta.url));
// apps/api/src/seed -> repo root is 4 levels up
export const DEFAULT_DATA_DIR = path.resolve(here, "../../../../data/twiggy_genie_v1");

const RestaurantSchema = z.object({
  id: z.string().regex(/^R\d{3}$/),
  name: z.string().min(1),
  city: z.string(),
  cuisine: z.string().min(1),
  description: z.string(),
  lat: z.number(),
  lng: z.number(),
  rating: z.number().min(0).max(5),
  open_hours: z.string().regex(/^\d{1,2}:\d{2}-\d{1,2}:\d{2}$/),
  is_open: z.boolean(),
  price_band: z.number().int().min(1).max(4),
});

const DishSchema = z.object({
  id: z.string().regex(/^D\d{4}$/),
  restaurant_id: z.string().regex(/^R\d{3}$/),
  name: z.string().min(1),
  veg_type: z.enum(["veg", "egg", "nonveg"]),
  jain_friendly: z.boolean(),
  spice_level: z.number().int().min(0).max(5),
  allergens: z.array(z.string()),
  price: z.number().int().positive(),
  prep_minutes: z.number().int().positive(),
  rating: z.number().min(0).max(5),
});

export const IntentSchema = z.object({
  id: z.number().int(),
  profile: z.object({
    diet: z.string(),
    allergens: z.array(z.string()),
    city: z.string(),
    budget: z.number().optional(),
  }),
  text: z.string(),
  expect: z.record(z.string(), z.unknown()),
});
export type Intent = z.infer<typeof IntentSchema>;

export interface RestaurantRow {
  id: string; name: string; city: string; cuisine: string; description: string;
  lat: number; lng: number; rating: number; openHours: string; isOpen: boolean; priceBand: number;
}
export interface DishRow {
  id: string; restaurantId: string; name: string; vegType: "veg" | "egg" | "nonveg";
  jainFriendly: boolean; spiceLevel: number; allergens: string[]; price: number;
  prepMinutes: number; rating: number;
}

function readJson(dir: string, file: string): unknown {
  return JSON.parse(readFileSync(path.join(dir, file), "utf8"));
}

export function loadDataset(dir: string = DEFAULT_DATA_DIR): { restaurants: RestaurantRow[]; dishes: DishRow[] } {
  const rs = z.array(RestaurantSchema).parse(readJson(dir, "restaurants.json"));
  const ds = z.array(DishSchema).parse(readJson(dir, "dishes.json"));

  const restaurants: RestaurantRow[] = rs.map((r) => {
    const city = normalizeCity(r.city);
    if (!city) throw new Error(`Restaurant ${r.id}: unknown city "${r.city}"`);
    return {
      id: r.id, name: r.name, city, cuisine: r.cuisine, description: r.description,
      lat: r.lat, lng: r.lng, rating: r.rating, openHours: r.open_hours, isOpen: r.is_open,
      priceBand: r.price_band,
    };
  });

  const ids = new Set(restaurants.map((r) => r.id));
  if (ids.size !== restaurants.length) throw new Error("Duplicate restaurant ids in dataset");

  const seen = new Set<string>();
  const dishes: DishRow[] = ds.map((d) => {
    if (!ids.has(d.restaurant_id)) throw new Error(`Dish ${d.id}: unknown restaurant ${d.restaurant_id}`);
    if (seen.has(d.id)) throw new Error(`Duplicate dish id ${d.id}`);
    seen.add(d.id);
    return {
      id: d.id, restaurantId: d.restaurant_id, name: d.name, vegType: d.veg_type,
      jainFriendly: d.jain_friendly, spiceLevel: d.spice_level,
      allergens: normalizeAllergens(d.allergens), price: d.price, prepMinutes: d.prep_minutes,
      rating: d.rating,
    };
  });
  return { restaurants, dishes };
}

export function loadIntents(dir: string = DEFAULT_DATA_DIR): Intent[] {
  return z.array(IntentSchema).parse(readJson(dir, "intents.json"));
}
