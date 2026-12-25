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

/** The only network-failure text a user ever sees. No hostnames or technical detail. */
export const NETWORK_ERROR_MESSAGE = "We couldn't connect right now. Please check your connection and try again.";

/**
 * Builds the user-facing NETWORK error. The technical cause goes to the developer console only, and only
 * the method, path and error text: never headers, the bearer token, the request body or the query string.
 */
export function networkError(method: string, path: string, cause: unknown): ApiError {
  console.warn(`[twiggy] network request failed: ${method} ${path}`, cause instanceof Error ? `${cause.name}: ${cause.message}` : "unknown error");
  return new ApiError(0, "NETWORK", NETWORK_ERROR_MESSAGE);
}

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
  const method = opts.method ?? (opts.body !== undefined ? "POST" : "GET");
  try {
    res = await fetch(`${API_URL}${path}${qs(opts.query)}`, {
      method,
      headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
      signal: opts.signal,
    });
  } catch (e) {
    throw networkError(method, path, e);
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

  /** `maxTotal`: the limit the customer stated in chat. It can only tighten the budget the server reports. */
  cart: (maxTotal?: number | null) => request<Cart>("/api/cart", { query: { max_total: maxTotal ?? undefined } }),
  addToCart: (b: { dish_id: string; quantity?: number; allow_over_budget?: boolean; replace_cart?: boolean; max_total?: number }) => request<Cart>("/api/cart/items", { body: b }),
  // `maxTotal`: the limit the customer stated in chat. The server refuses a quantity INCREASE that pushes the grand total over it.
  setQuantity: (dishId: string, quantity: number, maxTotal?: number | null) => request<Cart>(`/api/cart/items/${encodeURIComponent(dishId)}`, { method: "PATCH", body: { quantity, ...(maxTotal ? { max_total: maxTotal } : {}) } }),
  // `maxTotal` never blocks a removal; it only keeps the budget in the response the stricter (stated) one.
  removeItem: (dishId: string, maxTotal?: number | null) => request<Cart>(`/api/cart/items/${encodeURIComponent(dishId)}`, { method: "DELETE", query: { max_total: maxTotal ?? undefined } }),
  clearCart: (maxTotal?: number | null) => request<Cart>("/api/cart", { method: "DELETE", query: { max_total: maxTotal ?? undefined } }),

  // `maxTotal` is the customer's stated limit; the server refuses to issue a confirmation above it unless `allowOverBudget` (the customer's own explicit click).
  previewOrder: (maxTotal?: number | null, allowOverBudget = false) => request<Preview>("/api/orders/preview", { method: "POST", body: { ...(maxTotal ? { max_total: maxTotal } : {}), ...(allowOverBudget ? { allow_over_budget: true } : {}) } }),
  placeOrder: (b: { confirmation_id: string; acknowledge_high_value?: boolean; acknowledge_over_budget?: boolean }) => request<Order>("/api/orders", { body: b }),
  orders: (activeOnly = false) => request<{ orders: OrderSummary[] }>("/api/orders", { query: { active: activeOnly || undefined } }),
  order: (id: string) => request<Order>(`/api/orders/${encodeURIComponent(id)}`),
  cancelOrder: (id: string, reason?: string) => request<Order>(`/api/orders/${encodeURIComponent(id)}/cancel`, { body: { reason } }),
};
