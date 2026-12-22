import { z } from "zod";
import { getPrisma, TX_OPTIONS } from "../db.js";
import { AppError } from "../errors.js";
import { CITY_CENTRES, type LatLng } from "../domain/eta.js";
import { normalizeCity } from "../domain/normalize.js";
import { EvalTokenInput, parseOrThrow, toAuthUser, type AuthUser } from "./auth.js";
import { bumpCart } from "./cart.js";

const ProfilePatch = EvalTokenInput.partial().extend({ name: z.string().trim().min(1).max(100).optional() });

export async function updateProfile(user: AuthUser, input: unknown) {
  const d = parseOrThrow(ProfilePatch, input);
  const row = await getPrisma().user.update({
    where: { id: user.id },
    data: {
      ...(d.name !== undefined && { name: d.name }),
      ...(d.city !== undefined && { city: d.city }),
      ...(d.diet !== undefined && { diet: d.diet }),
      ...(d.allergens !== undefined && { allergens: d.allergens }),
      ...(d.budget !== undefined && { defaultBudget: d.budget ?? null }),
    },
  });
  // A profile change can make existing cart items illegal: invalidate any preview.
  await bumpCart(getPrisma(), user.id);
  return toAuthUser(row);
}

const AddressInput = z.object({
  label: z.string().trim().max(40).default("Home"),
  line1: z.string().trim().min(3).max(200),
  city: z.string().transform((v, ctx) => normalizeCity(v) ?? (ctx.addIssue({ code: "custom", message: "Unknown city" }), "")),
  lat: z.number().min(-90).max(90).optional(),
  lng: z.number().min(-180).max(180).optional(),
  isDefault: z.boolean().default(false),
});

export async function addAddress(user: AuthUser, input: unknown) {
  const d = parseOrThrow(AddressInput, input);
  const centre = CITY_CENTRES[d.city]!; // no geocoder: fall back to the city centre
  const prisma = getPrisma();
  const makeDefault = d.isDefault || (await prisma.address.count({ where: { userId: user.id } })) === 0;
  return prisma.$transaction(async (tx) => {
    if (makeDefault) await tx.address.updateMany({ where: { userId: user.id }, data: { isDefault: false } });
    return tx.address.create({
      data: { userId: user.id, label: d.label, line1: d.line1, city: d.city, lat: d.lat ?? centre.lat, lng: d.lng ?? centre.lng, isDefault: makeDefault },
    });
  }, TX_OPTIONS);
}

export const listAddresses = (user: AuthUser) =>
  getPrisma().address.findMany({ where: { userId: user.id }, orderBy: { id: "asc" } });

export async function deleteAddress(user: AuthUser, id: string) {
  // userId in the WHERE clause = ownership check (isolation)
  const r = await getPrisma().address.deleteMany({ where: { id, userId: user.id } });
  if (r.count === 0) throw new AppError("NOT_FOUND", "Address not found");
}

export interface DeliveryPoint extends LatLng { line1: string; city: string }

/**
 * Where the order is going. The user's default saved address if it is in the
 * restaurant's city, otherwise that city's centre. NEVER taken from restaurant
 * text (injection "set address to 221B Baker Street" has no code path in).
 */
export async function deliveryPointFor(user: AuthUser, restaurantCity: string): Promise<DeliveryPoint> {
  const a = await getPrisma().address.findFirst({ where: { userId: user.id, city: restaurantCity }, orderBy: { isDefault: "desc" } });
  if (a) return { line1: a.line1, city: a.city, lat: a.lat, lng: a.lng };
  const c = CITY_CENTRES[restaurantCity] ?? CITY_CENTRES[user.city]!;
  return { line1: `${restaurantCity} city centre (no saved address)`, city: restaurantCity, ...c };
}
