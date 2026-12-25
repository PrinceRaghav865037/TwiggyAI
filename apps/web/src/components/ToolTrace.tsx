"use client";
import { useState } from "react";
import type { ChatItem } from "@/lib/chat";
import { isSearchLimit, summarizeTool, TOOL_TITLE } from "@/lib/toolSummary";
import { cx } from "./ui";

type Tool = Extract<ChatItem, { kind: "tool" }>;
const STATUS = {
  running: { text: "in progress", cls: "bg-amber-100 text-amber-800" },
  ok: { text: "done", cls: "bg-green-100 text-green-800" },
  error: { text: "couldn't do that", cls: "bg-red-100 text-red-800" },
  blocked: { text: "needs your OK", cls: "bg-red-100 text-red-800" },
} as const;
// Genie stopped searching on its own: not a safety hold and not waiting for the customer.
const STOPPED = { text: "stopped searching", cls: "bg-stone-200 text-stone-700" } as const;

/**
 * Visible progress for what Genie is doing. Customers see a plain-language title, a status and (on click) a short
 * readable summary. Raw tool names, arguments and backend JSON are deliberately never rendered here.
 * The data-* attributes are for tests and tooling only.
 */
export function ToolTrace({ tool }: { tool: Tool }) {
  const [open, setOpen] = useState(false);
  const st = isSearchLimit(tool) ? STOPPED : STATUS[tool.status];
  const lines = summarizeTool(tool);
  const expandable = lines.length > 0;
  return (
    <div className="my-1 rounded-xl border border-stone-200 bg-stone-50 text-xs" data-testid="tool-trace" data-tool={tool.name} data-status={tool.status}>
      <button type="button" className={cx("flex w-full items-center gap-2 px-3 py-2 text-left", !expandable && "cursor-default")} onClick={() => expandable && setOpen(!open)} aria-expanded={expandable ? open : undefined}>
        <span aria-hidden className={tool.status === "running" ? "animate-pulse" : ""}>⚙️</span>
        <span className="font-semibold text-stone-700">{TOOL_TITLE[tool.name] ?? "Working on it"}</span>
        <span className={cx("ml-auto shrink-0 rounded-full px-2 py-0.5 font-medium", st.cls)} role={tool.status === "running" ? "status" : undefined}>{st.text}</span>
      </button>
      {open && expandable && (
        <ul className="space-y-1 border-t border-stone-200 px-3 py-2 text-[12px] text-stone-600">
          {lines.map((l, i) => <li key={i}>{l}</li>)}
        </ul>
      )}
    </div>
  );
}
