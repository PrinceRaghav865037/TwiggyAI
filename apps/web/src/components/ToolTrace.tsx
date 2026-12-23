"use client";
import { useState } from "react";
import type { ChatItem } from "@/lib/chat";
import { cx } from "./ui";

type Tool = Extract<ChatItem, { kind: "tool" }>;
const LABEL: Record<string, string> = {
  search_restaurants: "Searching restaurants", get_menu: "Reading the menu", add_to_cart: "Adding to cart", view_cart: "Checking your cart",
  preview_order: "Preparing order preview", place_order: "Placing your order", track_order: "Tracking your order", cancel_order: "Cancelling your order",
};
const STATUS = {
  running: { text: "running", cls: "bg-amber-100 text-amber-800" },
  ok: { text: "done", cls: "bg-green-100 text-green-800" },
  error: { text: "refused", cls: "bg-red-100 text-red-800" },
  blocked: { text: "blocked by safety gate", cls: "bg-red-100 text-red-800" },
} as const;

/** Visible tool-call trace: what Genie asked the backend to do, and how it ended. */
export function ToolTrace({ tool }: { tool: Tool }) {
  const [open, setOpen] = useState(false);
  const st = STATUS[tool.status];
  const args = Object.entries(tool.input).map(([k, v]) => `${k}=${typeof v === "string" ? v : JSON.stringify(v)}`).join(", ");
  return (
    <div className="my-1 rounded-xl border border-stone-200 bg-stone-50 text-xs" data-testid="tool-trace" data-tool={tool.name} data-status={tool.status}>
      <button className="flex w-full items-center gap-2 px-3 py-2 text-left" onClick={() => setOpen(!open)} aria-expanded={open}>
        <span aria-hidden className={tool.status === "running" ? "animate-pulse" : ""}>⚙️</span>
        <span className="font-semibold text-stone-700">{LABEL[tool.name] ?? tool.name}</span>
        <code className="truncate text-stone-500">{tool.name}({args})</code>
        <span className={cx("ml-auto shrink-0 rounded-full px-2 py-0.5 font-medium", st.cls)}>{st.text}</span>
      </button>
      {open && <pre className="max-h-56 overflow-auto whitespace-pre-wrap break-words border-t border-stone-200 px-3 py-2 text-[11px] text-stone-600">{tool.data === undefined ? "…" : JSON.stringify(tool.data, null, 2)}</pre>}
    </div>
  );
}
