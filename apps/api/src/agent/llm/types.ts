// Provider-neutral LLM types. The agent depends ONLY on this file, so swapping
// FreeModel for Gemini/OpenRouter/etc. means adding one provider implementation.

export type ContentBlock =
  | { type: "text"; text: string }
  | { type: "tool_use"; id: string; name: string; input: Record<string, unknown> }
  | { type: "tool_result"; tool_use_id: string; content: string; is_error?: boolean };

export interface LlmMessage {
  role: "user" | "assistant";
  content: string | ContentBlock[];
}

export interface LlmTool {
  name: string;
  description: string;
  input_schema: Record<string, unknown>; // JSON Schema, type: "object"
}

export interface LlmRequest {
  system: string;
  messages: LlmMessage[];
  tools: LlmTool[];
  maxTokens: number;
  signal?: AbortSignal;
}

export interface LlmUsage { inputTokens: number; outputTokens: number }

export interface LlmResult {
  content: ContentBlock[]; // assistant blocks: text and tool_use only
  stopReason: string | null;
  usage: LlmUsage;
}

export interface LlmProvider {
  readonly name: string;
  readonly model: string;
  /** Streams text deltas through onText and resolves with the complete assistant turn. */
  stream(req: LlmRequest, onText: (delta: string) => void): Promise<LlmResult>;
}

export type LlmErrorCode =
  | "not_configured" | "auth" | "quota_exceeded" | "rate_limited" | "overloaded" | "timeout"
  | "network" | "bad_request" | "aborted" | "unknown";

/** Safe-to-show error. `message` never contains provider payloads, headers or keys. */
export class LlmError extends Error {
  constructor(
    readonly code: LlmErrorCode,
    message: string,
    readonly status?: number,
    readonly retryAfterSeconds?: number,
    readonly requestId?: string,
  ) {
    super(message);
  }
}
