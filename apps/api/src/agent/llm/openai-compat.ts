// OpenAI-compatible Chat Completions provider (plain fetch, no SDK).
// Works with any endpoint that speaks POST {base}/chat/completions with tools + SSE:
// Gemini (https://generativelanguage.googleapis.com/v1beta/openai), OpenRouter, OpenAI, vLLM…
// The agent never sees the difference: this class translates our Anthropic-style
// blocks to/from the OpenAI wire format.

import { mapLlmError, type AnthropicProviderConfig } from "./anthropic.js";
import { LlmError, type ContentBlock, type LlmMessage, type LlmProvider, type LlmRequest, type LlmResult, type LlmTool } from "./types.js";

type OaiMessage =
  | { role: "system" | "user"; content: string }
  | { role: "assistant"; content: string | null; tool_calls?: Array<{ id: string; type: "function"; function: { name: string; arguments: string } }> }
  | { role: "tool"; tool_call_id: string; content: string };

/** Pure translation (unit-tested): our transcript -> OpenAI messages. */
export function toOpenAiMessages(system: string, messages: LlmMessage[]): OaiMessage[] {
  const out: OaiMessage[] = [{ role: "system", content: system }];
  for (const m of messages) {
    if (typeof m.content === "string") { out.push({ role: m.role, content: m.content } as OaiMessage); continue; }
    if (m.role === "assistant") {
      const text = m.content.filter((b): b is Extract<ContentBlock, { type: "text" }> => b.type === "text").map((b) => b.text).join("");
      const calls = m.content.filter((b): b is Extract<ContentBlock, { type: "tool_use" }> => b.type === "tool_use")
        .map((b) => ({ id: b.id, type: "function" as const, function: { name: b.name, arguments: JSON.stringify(b.input) } }));
      out.push({ role: "assistant", content: text || null, ...(calls.length ? { tool_calls: calls } : {}) });
    } else {
      for (const b of m.content) {
        if (b.type === "tool_result") out.push({ role: "tool", tool_call_id: b.tool_use_id, content: b.content });
        else if (b.type === "text") out.push({ role: "user", content: b.text });
      }
    }
  }
  return out;
}

export const toOpenAiTools = (tools: LlmTool[]) => tools.map((t) => ({ type: "function", function: { name: t.name, description: t.description, parameters: t.input_schema } }));

export class OpenAiCompatProvider implements LlmProvider {
  readonly name: string;
  readonly model: string;
  constructor(private cfg: AnthropicProviderConfig, private fetchImpl: typeof fetch = fetch) {
    this.name = cfg.name;
    this.model = cfg.model;
  }

  async stream(req: LlmRequest, onText: (d: string) => void): Promise<LlmResult> {
    try {
      const timeout = AbortSignal.timeout(this.cfg.timeoutMs);
      const signal = req.signal ? AbortSignal.any([req.signal, timeout]) : timeout;
      const res = await this.fetchImpl(`${this.cfg.baseUrl.replace(/\/+$/, "")}/chat/completions`, {
        method: "POST",
        signal,
        headers: { "content-type": "application/json", authorization: `Bearer ${this.cfg.apiKey}` },
        body: JSON.stringify({
          model: this.model, max_tokens: req.maxTokens, stream: true, stream_options: { include_usage: true },
          messages: toOpenAiMessages(req.system, req.messages), ...(req.tools.length ? { tools: toOpenAiTools(req.tools) } : {}),
        }),
      });
      if (!res.ok) {
        const body = await res.text().catch(() => "");
        throw Object.assign(new Error(body.slice(0, 300)), { status: res.status, headers: res.headers });
      }
      return await this.readStream(res, onText);
    } catch (e) {
      const err = e as { name?: string };
      const m = err?.name === "TimeoutError" ? new LlmError("timeout", "The AI provider took too long to respond.") : mapLlmError(e);
      console.error(`[llm:${this.name}] ${m.code} status=${m.status ?? "-"}`); // never log bodies/headers/keys
      throw m;
    }
  }

  private async readStream(res: Response, onText: (d: string) => void): Promise<LlmResult> {
    let text = "";
    let stop: string | null = null;
    const usage = { inputTokens: 0, outputTokens: 0 };
    const calls = new Map<number, { id: string; name: string; args: string }>();
    const decoder = new TextDecoder();
    let buf = "";
    const handle = (line: string) => {
      if (!line.startsWith("data:")) return;
      const payload = line.slice(5).trim();
      if (!payload || payload === "[DONE]") return;
      let j: any;
      try { j = JSON.parse(payload); } catch { return; }
      if (j.usage) { usage.inputTokens = j.usage.prompt_tokens ?? usage.inputTokens; usage.outputTokens = j.usage.completion_tokens ?? usage.outputTokens; }
      const ch = j.choices?.[0];
      if (!ch) return;
      if (ch.finish_reason) stop = ch.finish_reason;
      const d = ch.delta ?? {};
      if (typeof d.content === "string" && d.content) { text += d.content; onText(d.content); }
      for (const tc of d.tool_calls ?? []) {
        const cur = calls.get(tc.index ?? 0) ?? { id: "", name: "", args: "" };
        if (tc.id) cur.id = tc.id;
        if (tc.function?.name) cur.name += tc.function.name;
        if (tc.function?.arguments) cur.args += tc.function.arguments;
        calls.set(tc.index ?? 0, cur);
      }
    };
    for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
      buf += decoder.decode(chunk, { stream: true });
      let nl: number;
      while ((nl = buf.indexOf("\n")) >= 0) { handle(buf.slice(0, nl).trim()); buf = buf.slice(nl + 1); }
    }
    handle(buf.trim());

    const content: ContentBlock[] = [];
    if (text) content.push({ type: "text", text });
    for (const [, c] of [...calls.entries()].sort((a, b) => a[0] - b[0])) {
      let input: Record<string, unknown> = {};
      try { input = c.args ? JSON.parse(c.args) : {}; } catch { throw new LlmError("bad_request", "The AI provider returned malformed tool arguments."); }
      content.push({ type: "tool_use", id: c.id || `call_${content.length}`, name: c.name, input });
    }
    return { content, stopReason: stop === "tool_calls" ? "tool_use" : stop, usage };
  }
}
