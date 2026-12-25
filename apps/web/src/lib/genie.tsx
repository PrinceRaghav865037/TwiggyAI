"use client";
// Genie conversation provider. Lives above the pages so the chat survives navigation
// (Explore -> a menu -> back). It streams from /api/agent/chat, folds events into
// ChatState (lib/chat.ts) and refreshes the cart whenever a cart tool ran.

import { createContext, useCallback, useContext, useMemo, useRef, useState, type ReactNode } from "react";
import { ApiError } from "./api";
import { applyEvent, CART_TOOLS, failTurn, initialChat, requestMessages, startTurn, type AgentEvent, type ChatState } from "./chat";
import { useCart } from "./cart";
import { streamChat } from "./stream";

interface GenieCtx { chat: ChatState; send(text: string): Promise<void>; stop(): void; retry(): void; reset(): void }
const Ctx = createContext<GenieCtx | null>(null);

export function GenieProvider({ children }: { children: ReactNode }) {
  const [chat, setChat] = useState<ChatState>(initialChat);
  const ref = useRef<ChatState>(initialChat);      // latest state for the async loop
  const abort = useRef<AbortController | null>(null);
  const lastText = useRef<string>("");
  const { refresh, setLimit, getLimit } = useCart();

  const commit = useCallback((fn: (s: ChatState) => ChatState) => { ref.current = fn(ref.current); setChat(ref.current); }, []);

  const send = useCallback(async (raw: string) => {
    const text = raw.trim();
    if (!text || ref.current.busy) return;
    lastText.current = text;
    const body = requestMessages(ref.current, text);
    commit((s) => startTurn(s, text));
    const ac = new AbortController();
    abort.current = ac;
    try {
      await streamChat(body, (e: AgentEvent) => {
        commit((s) => applyEvent(s, e));
        // The agent attaches the customer's limit to cart calls in code and reports it as `stated_limit`. Only that field is
        // remembered: a max_total inside the tool's arguments can come from the model's own guess and is never read.
        if (e.type === "tool_call" && typeof e.stated_limit === "number") setLimit(e.stated_limit);
        // A number means the agent found a stated limit in this conversation. null means none was stated in it, which must NOT
        // wipe a limit restored from an earlier visit (the chat itself does not survive a reload; the limit does).
        if (e.type === "done" && typeof e.stated_limit === "number") setLimit(e.stated_limit);
        if (e.type === "tool_result" && CART_TOOLS.has(e.name)) void refresh();
      }, ac.signal, getLimit());
    } catch (e) {
      if ((e as Error)?.name === "AbortError") commit((s) => failTurn(s, "Stopped. Nothing was ordered.", "aborted"));
      else commit((s) => failTurn(s, e instanceof ApiError ? e.message : "Something went wrong talking to Genie.", e instanceof ApiError ? e.code : "network"));
    } finally {
      abort.current = null;
      void refresh();
    }
  }, [commit, refresh, setLimit, getLimit]);

  const value = useMemo<GenieCtx>(() => ({
    chat, send,
    stop: () => abort.current?.abort(),
    retry: () => { if (lastText.current) void send(lastText.current); },
    reset: () => { abort.current?.abort(); setLimit(null); commit(() => initialChat); },
  }), [chat, send, commit]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useGenie() {
  const c = useContext(Ctx);
  if (!c) throw new Error("useGenie outside GenieProvider");
  return c;
}
