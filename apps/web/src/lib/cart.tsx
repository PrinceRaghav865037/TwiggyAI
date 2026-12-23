"use client";
// Shared cart state. The server owns the cart; this context just caches the last
// response and refetches after any mutation (also when the Genie agent changes it).

import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { api, ApiError } from "./api";
import { useAuth } from "./auth";
import type { Cart } from "./types";

interface CartCtx {
  cart: Cart | null; error: string | null; busy: boolean; open: boolean; setOpen(v: boolean): void;
  refresh(): Promise<void>;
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

  const refresh = useCallback(async () => {
    try { setCart(await api.cart()); setError(null); } catch (e) { setError(errMsg(e)); }
  }, []);
  useEffect(() => { if (user) void refresh(); else setCart(null); }, [user, refresh]);

  const run = useCallback(async (fn: () => Promise<Cart>): Promise<Cart | null> => {
    setBusy(true);
    try { const c = await fn(); setCart(c); setError(null); return c; }
    catch (e) { setError(errMsg(e)); return null; }   // the backend's guardrail message is shown verbatim
    finally { setBusy(false); }
  }, []);

  const value = useMemo<CartCtx>(() => ({
    cart, error, busy, open, setOpen, refresh,
    add: (id, o) => run(() => api.addToCart({ dish_id: id, quantity: 1, replace_cart: o?.replace, allow_over_budget: o?.allowOverBudget })),
    setQty: async (id, q) => { await run(() => api.setQuantity(id, q)); },
    remove: async (id) => { await run(() => api.removeItem(id)); },
    clear: async () => { await run(() => api.clearCart()); },
  }), [cart, error, busy, open, refresh, run]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useCart() {
  const c = useContext(Ctx);
  if (!c) throw new Error("useCart outside CartProvider");
  return c;
}
