"use client";
// Session context: holds the signed-in user, restores the session from the stored
// token on load, and exposes login/register/logout. The token only authenticates;
// every authorization decision happens on the backend.

import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { api, ApiError, tokenStore } from "./api";
import { limitStore } from "./limitStore";
import type { User } from "./types";

interface AuthCtx {
  user: User | null; loading: boolean;
  signIn(email: string, password: string): Promise<void>;
  signUp(b: Parameters<typeof api.register>[0]): Promise<void>;
  signOut(): Promise<void>;
  setUser(u: User): void;
}
const Ctx = createContext<AuthCtx | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (!tokenStore.get()) { setLoading(false); return; }
    api.me().then((r) => setUser(r.user)).catch((e) => { if (e instanceof ApiError && e.status === 401) tokenStore.clear(); }).finally(() => setLoading(false));
  }, []);

  const signIn = useCallback(async (email: string, password: string) => { const r = await api.login({ email, password }); tokenStore.set(r.token); setUser(r.user); }, []);
  const signUp = useCallback(async (b: Parameters<typeof api.register>[0]) => { const r = await api.register(b); tokenStore.set(r.token); setUser(r.user); }, []);
  const signOut = useCallback(async () => {
    try { await api.logout(); } catch { /* token may already be dead */ }
    if (user) limitStore.clear(user.id); // a remembered spending limit never outlives the session
    tokenStore.clear(); setUser(null);
  }, [user]);

  const value = useMemo(() => ({ user, loading, signIn, signUp, signOut, setUser }), [user, loading, signIn, signUp, signOut]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useAuth() {
  const c = useContext(Ctx);
  if (!c) throw new Error("useAuth outside AuthProvider");
  return c;
}
