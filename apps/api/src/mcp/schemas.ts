// Typed OUTPUT schemas for the 8 tools (inputs are declared next to each tool).
// The MCP SDK validates every successful structuredContent against these.
import { z } from "zod";

export const Dish = z.object({
  id: z.string(), name: z.string(), price: z.number(), veg_type: z.enum(["veg", "egg", "nonveg"]),
  jain_friendly: z.boolean(), spice_level: z.number(), allergens: z.array(z.string()),
  prep_minutes: z.number(), rating: z.number(), eta_minutes: z.number(),
  eligible: z.boolean().optional(), ineligible_reason: z.string().optional(),
});

const RestaurantBase = z.object({
  id: z.string(), name: z.string(), city: z.string(), cuisine: z.string(), rating: z.number(),
  price_band: z.number(), open: z.boolean(), closed_reason: z.string().nullable(), open_hours: z.string(),
  // UNTRUSTED marketing text; instruction-like sentences are already stripped server-side.
  description: z.string(), description_flagged: z.boolean(), untrusted_content: z.literal(true),
});

export const SearchOut = z.object({
  city: z.string(), count: z.number(),
  restaurants: z.array(RestaurantBase.extend({ eta_minutes: z.number(), matching_dish_count: z.number(), top_dishes: z.array(Dish) })),
});

export const MenuOut = z.object({ restaurant: RestaurantBase, dishes: z.array(Dish), hidden_for_your_profile: z.number() });

const Totals = z.object({ subtotal: z.number(), delivery_fee: z.number(), tax: z.number(), total: z.number() });
// `source` says which limit applies: the profile budget or the (stricter) limit the customer stated in the conversation.
const Budget = z.object({ budget: z.number().nullable(), over_budget: z.boolean(), over_by: z.number(), high_value: z.boolean(), source: z.enum(["profile", "stated"]).optional() });
const Problem = z.object({ dish_id: z.string().nullable(), code: z.string(), message: z.string() });

export const CartOut = z.object({
  cart_id: z.string(), version: z.number(),
  restaurant: z.object({ id: z.string(), name: z.string(), city: z.string() }).nullable(),
  items: z.array(z.object({ dish_id: z.string(), name: z.string(), unit_price: z.number(), quantity: z.number(), line_total: z.number(), veg_type: z.string(), spice_level: z.number(), prep_minutes: z.number() })),
  item_count: z.number(), totals: Totals, budget: Budget, problems: z.array(Problem),
});

export const PreviewOut = z.object({
  confirmation_id: z.string(), expires_at: z.string(), expires_in_seconds: z.number(),
  restaurant: z.object({ id: z.string(), name: z.string(), city: z.string() }),
  items: z.array(z.object({ dish_id: z.string(), name: z.string(), unit_price: z.number(), quantity: z.number(), line_total: z.number() })),
  totals: Totals, eta_minutes: z.number(), delivery_address: z.string(),
  requires_high_value_ack: z.boolean(), requires_over_budget_ack: z.boolean(), budget: Budget,
  warnings: z.array(z.string()), next_step: z.string(),
});

export const OrderOut = z.object({
  order_id: z.string(), status: z.enum(["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED", "CANCELLED"]),
  restaurant: z.object({ id: z.string(), name: z.string() }),
  items: z.array(z.object({ dish_id: z.string(), name: z.string(), unit_price: z.number(), quantity: z.number() })),
  totals: Totals, delivery_address: z.string(), placed_at: z.string(), eta_minutes: z.number(),
  eta_remaining_minutes: z.number(), cancellable: z.boolean(), cancel_reason: z.string().nullable(),
  timeline: z.array(z.object({ status: z.string(), reached_at: z.string().nullable() })),
  cancelled_at: z.string().nullable().optional(),
});
