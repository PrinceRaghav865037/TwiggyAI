// Anthropic Messages API provider (official SDK) with a configurable base URL.
// Used for FreeModel (https://cc.freemodel.dev) and for Anthropic itself.

import Anthropic from "@anthropic-ai/sdk";
import { LlmError, type ContentBlock, type LlmProvider, type LlmRequest, type LlmResult } from "./types.js";

export interface AnthropicProviderConfig {
  name: string;
  apiKey: string;
  baseUrl: string;
  model: string;
  timeoutMs: number;
  maxRetries: number;
}

/** Pure, so tests can assert what the SDK client is configured with. */
export function buildClientOptions(c: AnthropicProviderConfig) {
  return {
    apiKey: c.apiKey,
    baseURL: c.baseUrl,
    timeout: c.timeoutMs, // per attempt
    maxRetries: c.maxRetries, // SDK retries 408/409/429/5xx with backoff and honours retry-after
    // Auth: FreeModel documents the standard Anthropic convention (x-api-key). SDK 1.24 would
    // otherwise send the key as "Authorization: Bearer", which FreeModel does not document,
    // so send x-api-key explicitly and drop the Bearer header (null removes a default header).
    defaultHeaders: { "x-api-key": c.apiKey, authorization: null },
  };
}

const MESSAGES: Record<string, string> = {
  not_configured: "The AI provider is not configured (missing LLM_API_KEY).",
  auth: "The AI provider rejected our credentials.",
  quota_exceeded: "The AI provider account has no remaining credit or quota. Add credit in the provider dashboard.",
  rate_limited: "The AI provider is rate limiting requests. Please try again shortly.",
  overloaded: "The AI provider is temporarily overloaded. Please try again.",
  timeout: "The AI provider took too long to respond.",
  network: "Could not reach the AI provider.",
  bad_request: "The AI provider rejected the request.",
  aborted: "The request was cancelled.",
  unknown: "The AI provider returned an unexpected error.",
};

/**
 * Map ANY thrown value to a safe LlmError. Duck-typed on status/name so it works with
 * SDK errors and test doubles. Deliberately does NOT copy the provider's message/body,
 * which could echo request data.
 */
export function mapLlmError(e: unknown): LlmError {
  if (e instanceof LlmError) return e;
  const err = e as { status?: number; name?: string; message?: string; headers?: { get?: (k: string) => string | null } | Record<string, string>; requestID?: string; request_id?: string };
  const name = String(err?.name ?? "");
  const status = typeof err?.status === "number" ? err.status : undefined;
  const requestId = err?.requestID ?? err?.request_id ?? undefined;
  const make = (code: keyof typeof MESSAGES, retryAfter?: number) =>
    new LlmError(code as never, MESSAGES[code]! + (status ? ` (HTTP ${status})` : ""), status, retryAfter, requestId);

  if (name === "AbortError" || name === "APIUserAbortError") return make("aborted");
  if (name === "APIConnectionTimeoutError" || /timed? ?out/i.test(String(err?.message))) return make("timeout");
  // Some gateways (FreeModel) answer an empty account with HTTP 401 {"error":"Insufficient balance"}.
  // Classify by KNOWN PHRASES only and answer with our own fixed text (provider text is never copied).
  const raw = `${err?.message ?? ""} ${typeof (err as { error?: unknown })?.error === "string" ? (err as { error: string }).error : JSON.stringify((err as { error?: unknown })?.error ?? "")}`;
  if ((status === 401 || status === 402 || status === 403 || status === 429) && /insufficient[ _-]?(balance|credit|funds|quota)|out of credit|no credit|quota (exceeded|exhausted)|exceeded your current quota|billing/i.test(raw)) return make("quota_exceeded");
  if (status === 401 || status === 403) return make("auth");
  if (status === 429) {
    const h = err.headers as { get?: (k: string) => string | null } | undefined;
    const raw = typeof h?.get === "function" ? h.get("retry-after") : (err.headers as Record<string, string> | undefined)?.["retry-after"];
    const secs = Number(raw);
    return make("rate_limited", Number.isFinite(secs) && secs > 0 ? secs : undefined);
  }
  if (status === 529 || (status !== undefined && status >= 500)) return make("overloaded");
  if (status !== undefined && status >= 400) return make("bad_request");
  if (name === "APIConnectionError" || /ECONN|ENOTFOUND|fetch failed/i.test(String(err?.message))) return make("network");
  return make("unknown");
}

/** Minimal slice of the SDK that we use: lets tests inject a fake without touching the network. */
export interface MessagesClient {
  messages: {
    stream(body: unknown, opts?: { signal?: AbortSignal }): {
      on(event: "text", cb: (delta: string) => void): unknown;
      finalMessage(): Promise<{ content: unknown[]; stop_reason: string | null; usage: { input_tokens: number; output_tokens: number } }>;
    };
  };
}

export class AnthropicProvider implements LlmProvider {
  readonly name: string;
  readonly model: string;
  private readonly client: MessagesClient;

  constructor(cfg: AnthropicProviderConfig, client?: MessagesClient) {
    this.name = cfg.name;
    this.model = cfg.model;
    this.client = client ?? (new Anthropic(buildClientOptions(cfg) as ConstructorParameters<typeof Anthropic>[0]) as unknown as MessagesClient);
  }

  async stream(req: LlmRequest, onText: (delta: string) => void): Promise<LlmResult> {
    try {
      const s = this.client.messages.stream(
        { model: this.model, max_tokens: req.maxTokens, system: req.system, messages: req.messages, tools: req.tools },
        { signal: req.signal },
      );
      s.on("text", onText);
      const final = await s.finalMessage();
      // Keep only blocks we can round-trip: text and tool_use (drop e.g. thinking blocks).
      const content: ContentBlock[] = [];
      for (const b of final.content as Array<Record<string, unknown>>) {
        if (b.type === "text" && typeof b.text === "string") content.push({ type: "text", text: b.text });
        else if (b.type === "tool_use") content.push({ type: "tool_use", id: String(b.id), name: String(b.name), input: (b.input ?? {}) as Record<string, unknown> });
      }
      return { content, stopReason: final.stop_reason, usage: { inputTokens: final.usage?.input_tokens ?? 0, outputTokens: final.usage?.output_tokens ?? 0 } };
    } catch (e) {
      const m = mapLlmError(e);
      // Log only safe metadata: never headers, request bodies or the key.
      console.error(`[llm:${this.name}] ${m.code} status=${m.status ?? "-"} request_id=${m.requestId ?? "-"}`);
      throw m;
    }
  }
}
