// Pure chat state machine for the Genie conversation. No React, no network:
// `applyEvent` folds the backend's SSE events into UI items, which makes the
// streaming/tool-trace behaviour unit-testable.
//
// Trust model: the model's text and every tool result are rendered as plain text
// by React (never as HTML), so restaurant text can't inject markup into the page.

import type { Cart, MenuResult, Order, Preview, SearchResult } from "./types";

export type ToolStatus = "running" | "ok" | "error" | "blocked";

export type ChatItem =
  | { kind: "user"; id: string; text: string }
  | { kind: "assistant"; id: string; text: string; streaming: boolean }
  | { kind: "tool"; id: string; name: string; input: Record<string, unknown>; status: ToolStatus; code?: string; data?: unknown }
  | { kind: "error"; id: string; code: string; message: string; retryAfter?: number };

/** Wire format of the transcript the server expects back each turn (stateless server). */
export type WireMessage = { role: "user" | "assistant"; content: string | unknown[] };

export interface ChatState {
  items: ChatItem[];
  history: WireMessage[];     // committed transcript, resent with every request
  busy: boolean;
  pendingUser: string | null; // the in-flight user text, kept for Retry on failure
}
export const initialChat: ChatState = { items: [], history: [], busy: false, pendingUser: null };

export type AgentEvent =
  | { type: "text"; text: string }
  | { type: "tool_call"; id: string; name: string; input: Record<string, unknown>; stated_limit?: number }
  | { type: "tool_result"; id: string; name: string; ok: boolean; code?: string; data: unknown; blocked?: boolean }
  | { type: "error"; code: string; message: string; retry_after_seconds?: number }
  | { type: "done"; messages: WireMessage[]; stated_limit?: number | null };

let seq = 0;
export const nextId = (p: string) => `${p}-${++seq}`;

export function startTurn(s: ChatState, text: string): ChatState {
  return {
    ...s, busy: true, pendingUser: text,
    items: [...s.items.filter((i) => i.kind !== "error"), { kind: "user", id: nextId("u"), text }, { kind: "assistant", id: nextId("a"), text: "", streaming: true }],
  };
}

/** The request body for this turn: committed history + the new user message. */
export const requestMessages = (s: ChatState, text: string): WireMessage[] => [...s.history, { role: "user", content: text }];

export function applyEvent(s: ChatState, e: AgentEvent): ChatState {
  const items = [...s.items];
  const last = items[items.length - 1];
  switch (e.type) {
    case "text": {
      if (last?.kind === "assistant") items[items.length - 1] = { ...last, text: last.text + e.text };
      else items.push({ kind: "assistant", id: nextId("a"), text: e.text, streaming: true });
      return { ...s, items };
    }
    case "tool_call": {
      // Seal the current assistant bubble; the tool row sits between text segments.
      if (last?.kind === "assistant") items[items.length - 1] = { ...last, streaming: false };
      items.push({ kind: "tool", id: e.id, name: e.name, input: e.input, status: "running" });
      return { ...s, items };
    }
    case "tool_result": {
      const i = items.findIndex((x) => x.kind === "tool" && x.id === e.id);
      const status: ToolStatus = e.blocked ? "blocked" : e.ok ? "ok" : "error";
      if (i >= 0) items[i] = { ...(items[i] as Extract<ChatItem, { kind: "tool" }>), status, code: e.code, data: e.data };
      else items.push({ kind: "tool", id: e.id, name: e.name, input: {}, status, code: e.code, data: e.data });
      items.push({ kind: "assistant", id: nextId("a"), text: "", streaming: true });
      return { ...s, items };
    }
    case "error":
      return { ...s, busy: false, items: [...dropEmptyBubbles(items), { kind: "error", id: nextId("e"), code: e.code, message: e.message, retryAfter: e.retry_after_seconds }] };
    case "done": {
      // Commit: the user's message + everything the agent produced this turn.
      const history = [...s.history, { role: "user" as const, content: s.pendingUser ?? "" }, ...e.messages];
      return { items: dropEmptyBubbles(items).map((x) => (x.kind === "assistant" ? { ...x, streaming: false } : x)), history, busy: false, pendingUser: null };
    }
  }
}

const dropEmptyBubbles = (items: ChatItem[]) => items.filter((x) => !(x.kind === "assistant" && !x.text.trim()));

/** Network/stream failure that produced no `error` event of its own. */
export const failTurn = (s: ChatState, message: string, code = "network"): ChatState => applyEvent(s, { type: "error", code, message });

// ---------- helpers that read structured tool results for rich cards ----------

const toolData = <T,>(i: ChatItem, name: string): T | null => (i.kind === "tool" && i.name === name && i.status === "ok" ? (i.data as T) : null);
export const asSearch = (i: ChatItem) => toolData<SearchResult>(i, "search_restaurants");
export const asMenu = (i: ChatItem) => toolData<MenuResult>(i, "get_menu");
export const asCart = (i: ChatItem) => toolData<Cart>(i, "view_cart");
export const asPreview = (i: ChatItem) => toolData<Preview>(i, "preview_order");
export const asOrder = (i: ChatItem) => toolData<Order>(i, "place_order");

/** Cart tools mean the cart panel is stale and should refetch. */
export const CART_TOOLS = new Set(["add_to_cart", "place_order", "cancel_order", "preview_order"]);

/**
 * The preview card is actionable only while it is the most recent cart-affecting step:
 * any later add_to_cart, or a placed order, makes it stale (the backend would reject it
 * anyway, since changing the cart invalidates the confirmation id).
 */
export function pendingPreview(items: ChatItem[]): Preview | null {
  for (let i = items.length - 1; i >= 0; i--) {
    const it = items[i]!;
    if (it.kind !== "tool") continue;
    if (it.name === "preview_order" && it.status === "ok") {
      const p = it.data as Preview;
      return Date.parse(p.expires_at) > Date.now() ? p : null;
    }
    if (it.status !== "running" && (it.name === "add_to_cart" || it.name === "place_order")) return null;
  }
  return null;
}
