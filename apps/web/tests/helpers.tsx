import { render } from "@testing-library/react";
import type { ReactElement, ReactNode } from "react";
import { vi } from "vitest";
import { AuthProvider } from "@/lib/auth";
import { CartProvider } from "@/lib/cart";
import { GenieProvider } from "@/lib/genie";
import { tokenStore } from "@/lib/api";
import type { Cart, Preview, User } from "@/lib/types";

export const push: ReturnType<typeof vi.fn> = (globalThis as any).__nav.push;

export const USER: User = { id: "u1", email: "a@b.co", name: "Asha Rao", city: "Pune", diet: "veg", allergens: ["peanut"], defaultBudget: 300 };
export const totals = (n: number) => ({ subtotal: n, delivery_fee: 25, tax: Math.round(n * 0.05 * 100) / 100, total: n + 25 + Math.round(n * 0.05 * 100) / 100 });
export const budget = { budget: 300, over_budget: false, over_by: 0, high_value: false };
export const CART: Cart = {
  cart_id: "c1", version: 1, restaurant: { id: "R001", name: "Spice Route", city: "Pune" }, item_count: 1, problems: [], budget,
  items: [{ dish_id: "D0001", name: "Paneer Tikka", unit_price: 200, quantity: 1, line_total: 200, veg_type: "veg", spice_level: 3, prep_minutes: 15 }],
  totals: totals(200),
};
export const PREVIEW: Preview = {
  confirmation_id: "cnf_abc", expires_at: new Date(Date.now() + 300_000).toISOString(), expires_in_seconds: 300,
  restaurant: { id: "R001", name: "Spice Route", city: "Pune" }, items: [{ dish_id: "D0001", name: "Paneer Tikka", unit_price: 200, quantity: 1, line_total: 200 }],
  totals: totals(200), eta_minutes: 32, delivery_address: "Centre of Pune", requires_high_value_ack: false, requires_over_budget_ack: false, budget, warnings: [], next_step: "",
};

/** Renders under the real providers; callers mock lib/api (the network boundary) with vi.spyOn. */
export function renderApp(ui: ReactElement) {
  tokenStore.set("test-token");
  const Wrap = ({ children }: { children: ReactNode }) => <AuthProvider><CartProvider><GenieProvider>{children}</GenieProvider></CartProvider></AuthProvider>;
  return render(ui, { wrapper: Wrap });
}
