// The Genie agent loop: model <-> MCP tools, streaming events out.
// Guardrail layers (outermost first): this gate -> MCP tool schemas -> backend services.

import { checkToolCall, unwrapToolResult, wrapToolResult } from "./gate.js";
import { LlmError, type ContentBlock, type LlmMessage, type LlmProvider } from "./llm/types.js";
import type { McpConn } from "./mcpClient.js";
import { choosePrompt, lastUserText, minLimit, statedLimit, tightenOnlyHint } from "./policy.js";
const MAX_NUDGES = 2;                // "act, don't ask" corrections per user turn (each kind at most once)
import { buildSystemPrompt } from "./prompt.js";
import type { AuthUser } from "../services/auth.js";

export type AgentEvent =
  | { type: "text"; text: string }
  // `stated_limit` is set only when CODE attached the customer's limit to this call (never a value the model made up).
  | { type: "tool_call"; id: string; name: string; input: Record<string, unknown>; stated_limit?: number }
  | { type: "tool_result"; id: string; name: string; ok: boolean; code?: string; data: unknown; blocked?: boolean }
  | { type: "error"; code: string; message: string; retry_after_seconds?: number }
  | { type: "done"; messages: LlmMessage[]; usage: { input_tokens: number; output_tokens: number }; tool_calls: number; steps: number; stated_limit: number | null };

/**
 * After the backend refuses a dish on diet/allergen grounds (GUARDRAIL_VIOLATION) the refusal is
 * FINAL for that dish. The model may do ONE more lookup (search_restaurants / get_menu) to offer a
 * safe alternative, then it must explain and ask. Without this cap a model that keeps hunting for
 * "something similar" burns the whole step budget and the user only sees "too_many_steps".
 * Enforced in code per user turn; the prompt asks for the same behaviour.
 */
export const MAX_LOOKUPS_AFTER_REFUSAL = 1;
/**
 * Overall cap on discovery calls (search_restaurants + get_menu) in one user turn. Models that
 * cannot find an exact match (e.g. a shellfish dish for an allergic user, which the backend
 * filters out) otherwise try endless query variants and never answer. After the cap they must
 * decide: pick the best option found, or explain and ask ONE question.
 */
export const MAX_LOOKUPS_PER_TURN = 4;
const WRAP_UP = "\n\n# FINAL STEP\nYou have used your tool budget for this turn. Do NOT call any tool. In 2-4 short sentences tell the customer what you found or why you could not do it, and ask at most ONE clarifying question or offer ONE concrete next step.";
const EMPTY_FALLBACK = "Sorry, I didn't manage to put a reply together. Could you say that again, or tell me a dish, cuisine or budget?";
const MAX_RETRY_TOKENS = 8192;
const WRAP_UP_FALLBACK = "I couldn't find a match for that after a few searches. Could you tell me a dish, cuisine or budget you'd like, and I'll try again?";
const LOOKUP_TOOLS = new Set(["search_restaurants", "get_menu"]);
const REFUSAL_NEXT_STEP = "This refusal is final for this dish. Do not retry it or look for a way around it. Tell the customer briefly why it cannot be added, then offer at most ONE safe alternative (a single search) or ask what they would like instead, and stop.";

const hasDishes = (d: any): boolean => (Array.isArray(d?.dishes) && d.dishes.length > 0) || (Array.isArray(d?.restaurants) && d.restaurants.some((r: any) => r?.top_dishes?.length));
const isEmptyReply = (c: ContentBlock[]) => !c.some((b) => (b.type === "text" && b.text.trim() !== "") || b.type === "tool_use");

/** `baseLimit`: the customer's latest stated limit found in the FULL transcript, before old messages were trimmed away. */
/** `restoredLimit`: a limit the web app remembered from an earlier visit. A tighten-only hint (see tightenOnlyHint). */
export interface AgentOptions { maxSteps: number; maxTokens: number; signal?: AbortSignal; baseLimit?: number | null; restoredLimit?: number | null }

export async function runAgent(
  deps: { llm: LlmProvider; mcp: McpConn; user: AuthUser },
  history: LlmMessage[],
  emit: (e: AgentEvent) => void,
  opts: AgentOptions,
): Promise<void> {
  const { llm, mcp, user } = deps;
  const tools = await mcp.tools();
  const transcript: LlmMessage[] = [...history];
  // The customer's own limit ("budget 250"): the latest one in what the model can still see, else the latest one in the
  // full conversation. Old messages are trimmed from the front, and that must not silently drop the customer's limit.
  // The limit in force is the smallest of: this conversation's latest stated limit and the remembered hint. The server then
  // also takes the smaller of that and the profile budget (effectiveLimit), so nothing here can loosen the profile budget.
  const limit = minLimit(statedLimit(transcript) ?? opts.baseLimit ?? null, tightenOnlyHint(opts.restoredLimit, user.defaultBudget));
  const system = buildSystemPrompt(user, limit);
  const base = history.length;
  const usage = { input_tokens: 0, output_tokens: 0 };
  let toolCalls = 0;
  let steps = 0;
  let refused = false;          // a diet/allergen refusal happened earlier in THIS user turn
  let lookupsSinceRefusal = 0;
  let lookups = 0;
  const nudgesUsed = new Set<string>(); // each kind of correction at most once, MAX_NUDGES per user turn
  let previewed = false;        // a successful preview_order this turn
  let foundDishes = false;      // a search/menu call this turn returned dishes
  let addedToCart = false;      // a successful add_to_cart this turn

  try {
    for (; steps < opts.maxSteps; steps++) {
      // While a needless-question correction is still possible, hold this step's text back so a
      // retracted question is never shown to the customer. Otherwise stream normally.
      const holdText = nudgesUsed.size < MAX_NUDGES && !refused;
      const held: string[] = [];
      const onText = (t: string) => { if (holdText) held.push(t); else emit({ type: "text", text: t }); };
      let res = await llm.stream({ system, messages: transcript, tools, maxTokens: opts.maxTokens, signal: opts.signal }, onText);
      usage.input_tokens += res.usage.inputTokens;
      usage.output_tokens += res.usage.outputTokens;
      // Reasoning models can spend the whole token budget "thinking" and return NOTHING
      // (stop reason length / max_tokens). Retry once with a bigger budget instead of going silent.
      if (isEmptyReply(res.content) && (res.stopReason === "length" || res.stopReason === "max_tokens")) {
        res = await llm.stream({ system, messages: transcript, tools, maxTokens: Math.min(opts.maxTokens * 3, MAX_RETRY_TOKENS), signal: opts.signal }, onText);
        usage.input_tokens += res.usage.inputTokens;
        usage.output_tokens += res.usage.outputTokens;
      }
      if (holdText) {
        const text = res.content.filter((b): b is Extract<ContentBlock, { type: "text" }> => b.type === "text").map((b) => b.text).join("");
        const noTools = !res.content.some((b) => b.type === "tool_use");
        const nudge = noTools ? choosePrompt({ userText: lastUserText(transcript), reply: text, toolCalls, foundDishes, addedToCart, previewed, refused }) : null;
        if (nudge && !nudgesUsed.has(nudge)) {   // drop the text, re-ask the model once with a trusted reminder (no order can result from this)
          nudgesUsed.add(nudge);
          res = await llm.stream({ system: system + "\n\n" + nudge, messages: transcript, tools, maxTokens: opts.maxTokens, signal: opts.signal }, (t) => emit({ type: "text", text: t }));
          usage.input_tokens += res.usage.inputTokens;
          usage.output_tokens += res.usage.outputTokens;
        } else if (held.length) emit({ type: "text", text: held.join("") });
      }
      if (isEmptyReply(res.content)) { emit({ type: "text", text: EMPTY_FALLBACK }); res = { ...res, content: [{ type: "text", text: EMPTY_FALLBACK }] }; }
      const content: ContentBlock[] = res.content;
      transcript.push({ role: "assistant", content });

      const uses = res.content.filter((b): b is Extract<ContentBlock, { type: "tool_use" }> => b.type === "tool_use");
      if (!uses.length) { emit({ type: "done", messages: transcript.slice(base), usage, tool_calls: toolCalls, steps: steps + 1, stated_limit: limit }); return; }

      const results: ContentBlock[] = [];
      for (const use of uses) {
        toolCalls++;
        // The customer's own limit ("under 300") is attached IN CODE so the backend enforces it even if the model forgot it.
        // A max_total the MODEL supplies is never trusted as the customer's budget: it is dropped, so a number the model made
        // up (or misread from a dish price, a time, a headcount) can neither be enforced nor remembered. With no customer limit
        // nothing is attached, and the profile budget alone applies on the server.
        let attached: number | undefined;
        if (use.name === "add_to_cart" || use.name === "preview_order" || use.name === "view_cart") {
          const { max_total: _modelValue, ...rest } = use.input;
          use.input = limit !== null ? { ...rest, max_total: limit } : rest;
          if (limit !== null) attached = limit;
        }
        // `stated_limit` is the only thing the web app remembers from a tool call: it comes from the customer's words (or the
        // validated restored limit), never from the model's arguments.
        emit({ type: "tool_call", id: use.id, name: use.name, input: use.input, ...(attached !== undefined ? { stated_limit: attached } : {}) });

        // 1) in-code confirmation gate  2) MCP call (schema validation + auth + backend rules)
        const gate = checkToolCall(use.name, use.input, transcript);
        let text: string; let isError: boolean; let blocked = false;
        if (!gate.allow) {
          blocked = true; isError = true;
          text = JSON.stringify({ error: { code: gate.code, message: gate.message } });
        } else if (refused && LOOKUP_TOOLS.has(use.name) && lookupsSinceRefusal >= MAX_LOOKUPS_AFTER_REFUSAL) {
          // Backstop against search loops after a refusal (see MAX_LOOKUPS_AFTER_REFUSAL).
          blocked = true; isError = true;
          text = JSON.stringify({ error: { code: "LOOKUP_LIMIT_AFTER_REFUSAL", message: "Stop searching. Explain to the customer why the dish was refused, then ask what they would like instead." } });
        } else if (LOOKUP_TOOLS.has(use.name) && lookups >= MAX_LOOKUPS_PER_TURN) {
          blocked = true; isError = true;
          text = JSON.stringify({ error: { code: "LOOKUP_LIMIT_REACHED", message: "You have searched enough. Choose the best option you already found (add it and preview), or tell the customer nothing matched and ask ONE question." } });
        } else {
          if (LOOKUP_TOOLS.has(use.name)) lookups++;
          if (refused && LOOKUP_TOOLS.has(use.name)) lookupsSinceRefusal++;
          try { ({ text, isError } = await mcp.call(use.name, use.input)); }
          catch (e) { isError = true; text = JSON.stringify({ error: { code: "TOOL_FAILED", message: "The tool call failed." } }); console.error("[agent] mcp call failed:", (e as Error)?.message); }
        }
        let data: unknown = null;
        try { data = JSON.parse(text); } catch { data = { raw: text.slice(0, 500) }; }
        if (!isError && !blocked) {
          if (use.name === "add_to_cart") addedToCart = true;
          if (use.name === "preview_order") previewed = true;
          if (LOOKUP_TOOLS.has(use.name) && hasDishes(data)) foundDishes = true;
        }
        const code = isError ? (data as { error?: { code?: string } })?.error?.code : undefined;
        if (code === "GUARDRAIL_VIOLATION" && !blocked) {
          refused = true;
          // Trusted guidance from OUR code, added next to the backend's own refusal text.
          (data as { error: Record<string, unknown> }).error.next_step = REFUSAL_NEXT_STEP;
          text = JSON.stringify(data);
        }
        emit({ type: "tool_result", id: use.id, name: use.name, ok: !isError, code, data, ...(blocked ? { blocked: true } : {}) });
        // The model only ever sees tool output wrapped as untrusted data.
        results.push({ type: "tool_result", tool_use_id: use.id, content: wrapToolResult(unwrapToolResult(text)), ...(isError ? { is_error: true } : {}) });
      }
      transcript.push({ role: "user", content: results });
    }
    // Step budget exhausted: instead of failing with an error, make ONE last call whose tool calls
    // are ignored (so it cannot act) to give the customer an explanation and a next step.
    const last = await llm.stream({ system: system + WRAP_UP, messages: transcript, tools, maxTokens: opts.maxTokens, signal: opts.signal }, () => {});
    usage.input_tokens += last.usage.inputTokens;
    usage.output_tokens += last.usage.outputTokens;
    const reply = last.content.filter((b): b is Extract<ContentBlock, { type: "text" }> => b.type === "text").map((b) => b.text).join("").trim() || WRAP_UP_FALLBACK;
    emit({ type: "text", text: reply });
    transcript.push({ role: "assistant", content: [{ type: "text", text: reply }] });
    emit({ type: "done", messages: transcript.slice(base), usage, tool_calls: toolCalls, steps: steps + 1, stated_limit: limit });
  } catch (e) {
    if (e instanceof LlmError) emit({ type: "error", code: e.code, message: e.message, ...(e.retryAfterSeconds ? { retry_after_seconds: e.retryAfterSeconds } : {}) });
    else { console.error("[agent] unexpected:", (e as Error)?.message); emit({ type: "error", code: "internal", message: "Something went wrong." }); }
  }
}
