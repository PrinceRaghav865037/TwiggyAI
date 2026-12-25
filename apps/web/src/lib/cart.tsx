"use client";
// Shared cart state. The server owns the cart; this context just caches the last
// response and refetches after any mutation (also when the Genie agent changes it).

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { api, ApiError } from "./api";
import { useAuth } from "./auth";
import { limitStore } from "./limitStore";
import type { Cart } from "./types";

interface CartCtx {
  cart: Cart | null; error: string | null; busy: boolean; open: boolean; setOpen(v: boolean): void;
  refresh(): Promise<void>;
  /** The spending limit the customer stated in the conversation; the cart then reports the stricter of it and the profile budget. */
  setLimit(n: number | null): void;
  getLimit(): number | null;
  add(dishId: string, opts?: { replace?: boolean; allowOverBudget?: boolean }): Promise<Cart | null>;
  setQty(dishId: string, qty: number): Promise<void>;
  remove(dishId: string): Promise<void>;
  clear(): Promise<void>;
}
const Ctx = createContext<CartCtx | null>(null);
export const errMsg = (e: unknown) => (e instanceof ApiError ? e.message : "Something went wrong. Please try again.");

export function CartProvider({ children }: { children: ReactNode }) {
  const { user } = useAuth();
  const [cart, setCart] = useState<Cart | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState(false);

  const limit = useRef<number | null>(null); // a ref so refresh() never reads a stale value from an older render
  const uid = useRef<string | null>(null);   // whose limit `limit` is: it is only ever stored under this user's key
  const setLimit = useCallback((n: number | null) => {
    limit.current = n;
    if (uid.current) { if (n) limitStore.set(uid.current, n); else limitStore.clear(uid.current); }
  }, []);
  const getLimit = useCallback(() => limit.current, []); // stable identity: callers list it as a dependency
  const refresh = useCallback(async () => {
    try { setCart(await api.cart(limit.current)); setError(null); } catch (e) { setError(errMsg(e)); }
  }, []);
  useEffect(() => {
    // Restore THIS user's remembered limit (and nobody else's) before the first cart fetch, so a page reload keeps it.
    // Only on a change of user, so editing the profile doesn't reset a limit held in memory.
    const id = user?.id ?? null;
    if (uid.current !== id) {
      // A limit set while nobody was identified yet (same session, before the profile finished loading) is kept and then
      // remembered for this user; any other change of user starts from THAT user's own stored value, or none.
      const carried = uid.current === null ? limit.current : null;
      uid.current = id;
      limit.current = id ? (carried ?? limitStore.get(id)) : null;
      if (id && carried) limitStore.set(id, carried);
    }
    if (user) void refresh(); else setCart(null);
  }, [user, refresh]);

  const run = useCallback(async (fn: () => Promise<Cart>): Promise<Cart | null> => {
    setBusy(true);
    try {
      const c = await fn();
      // A REST response is computed without the customer's stated limit unless we sent it, so with a limit set we re-fetch
      // (the refresh carries the limit) rather than show a budget line that silently falls back to the profile budget.
      if (limit.current !== null) await refresh(); else { setCart(c); setError(null); }
      return c;
    }
    catch (e) { setError(errMsg(e)); return null; }   // the backend's guardrail message is shown verbatim
    finally { setBusy(false); }
  }, [refresh]);

  const value = useMemo<CartCtx>(() => ({
    cart, error, busy, open, setOpen, refresh, setLimit, getLimit,
    add: (id, o) => run(() => api.addToCart({ dish_id: id, quantity: 1, replace_cart: o?.replace, allow_over_budget: o?.allowOverBudget, ...(limit.current ? { max_total: limit.current } : {}) })),
    setQty: async (id, q) => { await run(() => (limit.current ? api.setQuantity(id, q, limit.current) : api.setQuantity(id, q))); },
    remove: async (id) => { await run(() => (limit.current ? api.removeItem(id, limit.current) : api.removeItem(id))); },
    clear: async () => { await run(() => (limit.current ? api.clearCart(limit.current) : api.clearCart())); },
  }), [cart, error, busy, open, refresh, setLimit, getLimit, run]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useCart() {
  const c = useContext(Ctx);
  if (!c) throw new Error("useCart outside CartProvider");
  return c;
}
