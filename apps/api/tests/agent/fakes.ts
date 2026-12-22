import type { ContentBlock, LlmMessage, LlmProvider, LlmRequest, LlmResult } from "../../src/agent/llm/types.js";
import type { McpConn } from "../../src/agent/mcpClient.js";
import { wrapToolResult } from "../../src/agent/gate.js";

// ---- transcript builders ----
export const U = (text: string): LlmMessage => ({ role: "user", content: text });
export const A = (text: string): LlmMessage => ({ role: "assistant", content: [{ type: "text", text }] });
export const T = (id: string, name: string, input: Record<string, unknown> = {}): LlmMessage => ({ role: "assistant", content: [{ type: "tool_use", id, name, input }] });
export const R = (id: string, data: unknown, isError = false): LlmMessage => ({
  role: "user",
  content: [{ type: "tool_result", tool_use_id: id, content: wrapToolResult(JSON.stringify(data)), ...(isError ? { is_error: true } : {}) }],
});
export const err = (code: string, details?: unknown) => ({ error: { code, message: code, ...(details ? { details } : {}) } });

// ---- scripted model ----
export type Step = (req: LlmRequest) => { text?: string; tools?: Array<{ name: string; input: Record<string, unknown> }> } | Error;
export class ScriptedLlm implements LlmProvider {
  readonly name = "scripted";
  readonly model = "scripted-1";
  requests: LlmRequest[] = [];
  private i = 0;
  constructor(private steps: Step[]) {}
  async stream(req: LlmRequest, onText: (d: string) => void): Promise<LlmResult> {
    this.requests.push({ ...req, messages: JSON.parse(JSON.stringify(req.messages)) }); // snapshot
    const step = this.steps[Math.min(this.i++, this.steps.length - 1)]!;
    const out = step(req);
    if (out instanceof Error) throw out;
    const content: ContentBlock[] = [];
    if (out.text) { for (const w of out.text.split(/(?<= )/)) onText(w); content.push({ type: "text", text: out.text }); }
    (out.tools ?? []).forEach((t, k) => content.push({ type: "tool_use", id: `tu_${this.i}_${k}`, name: t.name, input: t.input }));
    return { content, stopReason: out.tools?.length ? "tool_use" : "end_turn", usage: { inputTokens: 10, outputTokens: 5 } };
  }
}

// ---- fake MCP (for unit tests that must not touch the DB) ----
export const EIGHT = ["search_restaurants", "get_menu", "add_to_cart", "view_cart", "preview_order", "place_order", "track_order", "cancel_order"];
export class FakeMcp implements McpConn {
  calls: Array<{ name: string; args: Record<string, unknown> }> = [];
  constructor(private handler: (name: string, args: Record<string, unknown>) => { isError?: boolean; data: unknown } | Error = () => ({ data: {} })) {}
  async tools() { return EIGHT.map((name) => ({ name, description: name, input_schema: { type: "object", properties: {} } })); }
  async call(name: string, args: Record<string, unknown>) {
    this.calls.push({ name, args });
    const r = this.handler(name, args);
    if (r instanceof Error) throw r;
    return { isError: !!r.isError, text: JSON.stringify(r.data) };
  }
  async close() {}
}
