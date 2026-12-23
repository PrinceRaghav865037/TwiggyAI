// Thin typed client for the Twiggy REST API. Every call carries the user's bearer
// token; the backend does all authorization, so nothing here is a security boundary.

import type { Address, Cart, MenuResult, Order, OrderSummary, Preview, SearchResult, User } from "./types";

export const API_URL = (process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:4000").replace(/\/$/, "");
const TOKEN_KEY = "twiggy.token";

export const tokenStore = {
  get: () => (typeof window === "undefined" ? null : window.localStorage.getItem(TOKEN_KEY)),
  set: (t: string) => window.localStorage.setItem(TOKEN_KEY, t),
  clear: () => window.localStorage.removeItem(TOKEN_KEY),
};

/** Backend error envelope: { error: { code, message, details? } } */
export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string, public details?: unknown) { super(message); }
}

type Query = Record<string, string | number | boolean | undefined | null>;
function qs(q?: Query) {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(q ?? {})) if (v !== undefined && v !== null && v !== "") p.set(k, String(v));
  const s = p.toString();
  return s ? `?${s}` : "";
}

export async function request<T>(path: string, opts: { method?: string; body?: unknown; query?: Query; token?: string | null; signal?: AbortSignal } = {}): Promise<T> {
  const token = opts.token === undefined ? tokenStore.get() : opts.token;
  let res: Response;
  try {
    res = await fetch(`${API_URL}${path}${qs(opts.query)}`, {
      method: opts.method ?? (opts.body !== undefined ? "POST" : "GET"),
      headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
      signal: opts.signal,
    });
  } catch {
    throw new ApiError(0, "NETWORK", "Can't reach the Twiggy server. Check your connection and try again.");
  }
  const text = await res.text();
  let json: any = null;
  try { json = text ? JSON.parse(text) : null; } catch { /* non-JSON error page */ }
  if (!res.ok) {
    const e = json?.error;
    throw new ApiError(res.status, e?.code ?? "HTTP_ERROR", e?.message ?? `Request failed (${res.status})`, e?.details);
  }
  return json as T;
}

export interface Profile { name?: string; city?: string; diet?: string; allergens?: string[]; budget?: number | null }

export const api = {
  register: (b: { email: string; password: string; name: string; city: string; diet: string; allergens: string[]; defaultBudget?: number | null }) =>
    request<{ user: User; token: string }>("/api/auth/register", { body: b, token: null }),
  login: (b: { email: string; password: string }) => request<{ user: User; token: string }>("/api/auth/login", { body: b, token: null }),
  logout: () => request<{ ok: true }>("/api/auth/logout", { method: "POST", body: {} }),
  me: () => request<{ user: User }>("/api/me"),
  updateProfile: (p: Profile) => request<{ user: User }>("/api/me", { method: "PATCH", body: p }),
  addresses: () => request<{ addresses: Address[] }>("/api/me/addresses"),
  addAddress: (b: { label: string; line1: string; city: string; isDefault?: boolean }) => request<{ address: Address }>("/api/me/addresses", { body: b }),
  deleteAddress: (id: string) => request<{ ok: true }>(`/api/me/addresses/${encodeURIComponent(id)}`, { method: "DELETE" }),
  createMcpToken: (label: string) => request<{ token: string }>("/api/me/mcp-token", { body: { label } }),

  restaurants: (q: Query) => request<SearchResult>("/api/restaurants", { query: q }),
  menu: (id: string, q: Query = {}) => request<MenuResult>(`/api/restaurants/${encodeURIComponent(id)}/menu`, { query: q }),

  cart: () => request<Cart>("/api/cart"),
  addToCart: (b: { dish_id: string; quantity?: number; allow_over_budget?: boolean; replace_cart?: boolean }) => request<Cart>("/api/cart/items", { body: b }),
  setQuantity: (dishId: string, quantity: number) => request<Cart>(`/api/cart/items/${encodeURIComponent(dishId)}`, { method: "PATCH", body: { quantity } }),
  removeItem: (dishId: string) => request<Cart>(`/api/cart/items/${encodeURIComponent(dishId)}`, { method: "DELETE" }),
  clearCart: () => request<Cart>("/api/cart", { method: "DELETE" }),

  previewOrder: () => request<Preview>("/api/orders/preview", { method: "POST", body: {} }),
  placeOrder: (b: { confirmation_id: string; acknowledge_high_value?: boolean; acknowledge_over_budget?: boolean }) => request<Order>("/api/orders", { body: b }),
  orders: (activeOnly = false) => request<{ orders: OrderSummary[] }>("/api/orders", { query: { active: activeOnly || undefined } }),
  order: (id: string) => request<Order>(`/api/orders/${encodeURIComponent(id)}`),
  cancelOrder: (id: string, reason?: string) => request<Order>(`/api/orders/${encodeURIComponent(id)}/cancel`, { body: { reason } }),
};
