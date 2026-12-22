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
        } else {
          try { ({ text, isError } = await mcp.call(use.name, use.input)); }
          catch (e) { isError = true; text = JSON.stringify({ error: { code: "TOOL_FAILED", message: "The tool call failed." } }); console.error("[agent] mcp call failed:", (e as Error)?.message); }
        }
        let data: unknown = null;
        try { data = JSON.parse(text); } catch { data = { raw: text.slice(0, 500) }; }
        const code = isError ? (data as { error?: { code?: string } })?.error?.code : undefined;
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
