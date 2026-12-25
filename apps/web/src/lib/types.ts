// Shapes returned by the Twiggy REST API / MCP tools. They mirror the backend's
// zod output schemas (apps/api/src/mcp/schemas.ts); the backend stays authoritative.

export type Diet = "veg" | "nonveg" | "jain" | "eggetarian";
export const DIETS: { value: Diet; label: string; hint: string }[] = [
  { value: "veg", label: "Vegetarian", hint: "No meat, fish or egg" },
  { value: "eggetarian", label: "Eggetarian", hint: "Vegetarian plus egg" },
  { value: "jain", label: "Jain", hint: "Vegetarian, Jain-friendly dishes only" },
  { value: "nonveg", label: "Non-vegetarian", hint: "Everything" },
];
export const CITIES = ["Bengaluru", "Mumbai", "Delhi", "Hyderabad", "Chennai", "Pune"] as const;
export const ALLERGENS = ["gluten", "tree_nut", "peanut", "soy", "dairy", "egg", "shellfish"] as const;
export const allergenLabel = (a: string) => a.replace("_", " ");

export interface User { id: string; email: string; name: string; city: string; diet: Diet; allergens: string[]; defaultBudget: number | null }

export interface Dish {
  id: string; name: string; price: number; veg_type: "veg" | "egg" | "nonveg"; jain_friendly: boolean;
  spice_level: number; allergens: string[]; prep_minutes: number; rating: number; eta_minutes: number;
  eligible?: boolean; ineligible_reason?: string;
}
export interface Restaurant {
  id: string; name: string; city: string; cuisine: string; rating: number; price_band: number; open: boolean;
  closed_reason: string | null; open_hours: string; description: string; description_flagged: boolean;
}
export interface RestaurantHit extends Restaurant { eta_minutes: number; matching_dish_count: number; top_dishes: Dish[] }
export interface SearchResult { city: string; count: number; restaurants: RestaurantHit[] }
export interface MenuResult { restaurant: Restaurant; dishes: Dish[]; hidden_for_your_profile: number }

export interface Totals { subtotal: number; delivery_fee: number; tax: number; total: number }
/** `budget` is the limit that applies (the stricter of the profile budget and the limit stated in chat); `source` says which one. */
export interface BudgetInfo { budget: number | null; over_budget: boolean; over_by: number; high_value: boolean; source?: "profile" | "stated" }
export interface CartItem { dish_id: string; name: string; unit_price: number; quantity: number; line_total: number; veg_type: string; spice_level: number; prep_minutes: number }
export interface Cart {
  cart_id: string; version: number; restaurant: { id: string; name: string; city: string } | null;
  items: CartItem[]; item_count: number; totals: Totals; budget: BudgetInfo; problems: { dish_id: string | null; code: string; message: string }[];
}
export interface Preview {
  confirmation_id: string; expires_at: string; expires_in_seconds: number;
  restaurant: { id: string; name: string; city: string };
  items: { dish_id: string; name: string; unit_price: number; quantity: number; line_total: number }[];
  totals: Totals; eta_minutes: number; delivery_address: string;
  requires_high_value_ack: boolean; requires_over_budget_ack: boolean; budget: BudgetInfo; warnings: string[]; next_step: string;
}
export type OrderStatus = "PLACED" | "ACCEPTED" | "PREPARING" | "OUT_FOR_DELIVERY" | "DELIVERED" | "CANCELLED";
export const LIFECYCLE: OrderStatus[] = ["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"];
export interface Order {
  order_id: string; status: OrderStatus; restaurant: { id: string; name: string };
  items: { dish_id: string; name: string; unit_price: number; quantity: number }[];
  totals: Totals; delivery_address: string; placed_at: string; eta_minutes: number; eta_remaining_minutes: number;
  cancellable: boolean; cancel_reason: string | null; timeline: { status: string; reached_at: string | null }[]; cancelled_at?: string | null;
}
export interface OrderSummary { order_id: string; status: OrderStatus; restaurant: string; total: number; placed_at: string; item_summary: string }
export interface Address { id: string; label: string; line1: string; city: string; isDefault: boolean }

export const rupees = (n: number) => `₹${Number.isInteger(n) ? n : n.toFixed(2)}`;
