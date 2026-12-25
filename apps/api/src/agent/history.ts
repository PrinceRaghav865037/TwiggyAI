import { z } from "zod";
import { AppError } from "../errors.js";
import type { LlmMessage } from "./llm/types.js";
import { statedLimit } from "./policy.js";

const Block = z.discriminatedUnion("type", [
  z.object({ type: z.literal("text"), text: z.string().max(8000) }),
  z.object({ type: z.literal("tool_use"), id: z.string().max(100), name: z.string().max(60), input: z.record(z.string(), z.unknown()) }),
  z.object({ type: z.literal("tool_result"), tool_use_id: z.string().max(100), content: z.string().max(60_000), is_error: z.boolean().optional() }),
]);
const Message = z.object({ role: z.enum(["user", "assistant"]), content: z.union([z.string().max(4000), z.array(Block).min(1).max(30)]) });
export const ChatBody = z.object({ messages: z.array(Message).min(1).max(200) });

const isPlainUser = (m: LlmMessage) =>
  m.role === "user" && (typeof m.content === "string" || m.content.every((b) => b.type === "text"));

/**
 * Validate + trim the client-supplied transcript:
 *  - must end with a plain user message (the new request)
 *  - every tool_use must be answered by the next message's tool_result (providers reject orphans)
 *  - trimmed from the FRONT to `max` messages, always starting at a plain user message
 */
/**
 * The customer's latest stated spending limit across the WHOLE client transcript. prepareHistory() trims old messages
 * from the front, so call this on the raw body first: otherwise "my budget is 250" is forgotten once the conversation
 * (tool calls included) outgrows the window. Returns null for an invalid body (prepareHistory reports that).
 */
export function statedLimitFromRaw(raw: unknown): number | null {
  const parsed = ChatBody.safeParse(raw);
  return parsed.success ? statedLimit(parsed.data.messages as LlmMessage[]) : null;
}

/**
 * The optional `restored_limit` of the chat body: the limit the web app remembered from an earlier visit (the chat itself
 * does not survive a reload, the limit does). Anything that is not a finite number in (0, 1,000,000] is ignored rather than
 * rejected, so a stale or corrupt value can never break the chat. The agent additionally keeps it only if it tightens.
 */
export function restoredLimitFromRaw(raw: unknown): number | null {
  const v = (raw as { restored_limit?: unknown } | null | undefined)?.restored_limit;
  const ok = z.number().finite().positive().max(1_000_000).safeParse(v);
  return ok.success ? ok.data : null;
}

export function prepareHistory(raw: unknown, max: number): LlmMessage[] {
  const parsed = ChatBody.safeParse(raw);
  if (!parsed.success) throw new AppError("INVALID_INPUT", "Invalid chat body: " + parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).slice(0, 3).join("; "));
  let msgs = parsed.data.messages as LlmMessage[];
  if (!isPlainUser(msgs[msgs.length - 1]!)) throw new AppError("INVALID_INPUT", "The last message must be a user text message");

  for (let i = 0; i < msgs.length; i++) {
    const m = msgs[i]!;
    const uses = Array.isArray(m.content) && m.role === "assistant" ? m.content.filter((b) => b.type === "tool_use").map((b) => (b as { id: string }).id) : [];
    if (!uses.length) continue;
    const next = msgs[i + 1];
    const results = new Set(next && next.role === "user" && Array.isArray(next.content) ? next.content.filter((b) => b.type === "tool_result").map((b) => (b as { tool_use_id: string }).tool_use_id) : []);
    if (!uses.every((u) => results.has(u))) throw new AppError("INVALID_INPUT", "Malformed history: every tool_use needs a matching tool_result");
  }

  if (msgs.length > max) {
    let start = msgs.length - max;
    while (start < msgs.length - 1 && !isPlainUser(msgs[start]!)) start++; // never begin on an orphan tool_result
    msgs = msgs.slice(start);
  }
  return msgs;
}
