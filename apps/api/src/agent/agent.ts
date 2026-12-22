// The Genie agent loop: model <-> MCP tools, streaming events out.
// Guardrail layers (outermost first): this gate -> MCP tool schemas -> backend services.

import { checkToolCall, unwrapToolResult, wrapToolResult } from "./gate.js";
import { LlmError, type ContentBlock, type LlmMessage, type LlmProvider } from "./llm/types.js";
import type { McpConn } from "./mcpClient.js";
import { buildSystemPrompt } from "./prompt.js";
import type { AuthUser } from "../services/auth.js";

export type AgentEvent =
  | { type: "text"; text: string }
  | { type: "tool_call"; id: string; name: string; input: Record<string, unknown> }
  | { type: "tool_result"; id: string; name: string; ok: boolean; code?: string; data: unknown; blocked?: boolean }
  | { type: "error"; code: string; message: string; retry_after_seconds?: number }
  | { type: "done"; messages: LlmMessage[]; usage: { input_tokens: number; output_tokens: number }; tool_calls: number; steps: number };

/**
 * After the backend refuses a dish on diet/allergen grounds (GUARDRAIL_VIOLATION) the refusal is
 * FINAL for that dish. The model may do ONE more lookup (search_restaurants / get_menu) to offer a
 * safe alternative, then it must explain and ask. Without this cap a model that keeps hunting for
 * "something similar" burns the whole step budget and the user only sees "too_many_steps".
 * Enforced in code per user turn; the prompt asks for the same behaviour.
 */
export const MAX_LOOKUPS_AFTER_REFUSAL = 1;
const LOOKUP_TOOLS = new Set(["search_restaurants", "get_menu"]);
const REFUSAL_NEXT_STEP = "This refusal is final for this dish. Do not retry it or look for a way around it. Tell the customer briefly why it cannot be added, then offer at most ONE safe alternative (a single search) or ask what they would like instead, and stop.";

export interface AgentOptions { maxSteps: number; maxTokens: number; signal?: AbortSignal }

export async function runAgent(
  deps: { llm: LlmProvider; mcp: McpConn; user: AuthUser },
  history: LlmMessage[],
  emit: (e: AgentEvent) => void,
  opts: AgentOptions,
): Promise<void> {
  const { llm, mcp, user } = deps;
  const tools = await mcp.tools();
  const system = buildSystemPrompt(user);
  const transcript: LlmMessage[] = [...history];
  const base = history.length;
  const usage = { input_tokens: 0, output_tokens: 0 };
  let toolCalls = 0;
  let steps = 0;
  let refused = false;          // a diet/allergen refusal happened earlier in THIS user turn
  let lookupsSinceRefusal = 0;

  try {
    for (; steps < opts.maxSteps; steps++) {
      const res = await llm.stream({ system, messages: transcript, tools, maxTokens: opts.maxTokens, signal: opts.signal }, (t) => emit({ type: "text", text: t }));
      usage.input_tokens += res.usage.inputTokens;
      usage.output_tokens += res.usage.outputTokens;
      const content: ContentBlock[] = res.content.length ? res.content : [{ type: "text", text: "" }];
      transcript.push({ role: "assistant", content });

      const uses = res.content.filter((b): b is Extract<ContentBlock, { type: "tool_use" }> => b.type === "tool_use");
      if (!uses.length) { emit({ type: "done", messages: transcript.slice(base), usage, tool_calls: toolCalls, steps: steps + 1 }); return; }

      const results: ContentBlock[] = [];
      for (const use of uses) {
        toolCalls++;
        emit({ type: "tool_call", id: use.id, name: use.name, input: use.input });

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
        } else {
          if (refused && LOOKUP_TOOLS.has(use.name)) lookupsSinceRefusal++;
          try { ({ text, isError } = await mcp.call(use.name, use.input)); }
          catch (e) { isError = true; text = JSON.stringify({ error: { code: "TOOL_FAILED", message: "The tool call failed." } }); console.error("[agent] mcp call failed:", (e as Error)?.message); }
        }
        let data: unknown = null;
        try { data = JSON.parse(text); } catch { data = { raw: text.slice(0, 500) }; }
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
    emit({ type: "error", code: "too_many_steps", message: "I couldn't finish that in a reasonable number of steps. Please try rephrasing." });
  } catch (e) {
    if (e instanceof LlmError) emit({ type: "error", code: e.code, message: e.message, ...(e.retryAfterSeconds ? { retry_after_seconds: e.retryAfterSeconds } : {}) });
    else { console.error("[agent] unexpected:", (e as Error)?.message); emit({ type: "error", code: "internal", message: "Something went wrong." }); }
  }
}
