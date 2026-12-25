import { API_URL, ApiError, networkError, tokenStore } from "./api";
import type { AgentEvent, WireMessage } from "./chat";
import { readSse } from "./sse";

/**
 * POST /api/agent/chat and stream its SSE events. Pre-stream failures (400 bad body,
 * 401 bad token, 429 rate limit, 503 LLM not configured) come back as JSON and are
 * thrown as ApiError; failures after streaming starts arrive as an `error` event.
 */
export async function streamChat(messages: WireMessage[], onEvent: (e: AgentEvent) => void, signal?: AbortSignal, restoredLimit?: number | null): Promise<void> {
  const token = tokenStore.get();
  let res: Response;
  try {
    res = await fetch(`${API_URL}/api/agent/chat`, {
      method: "POST", signal,
      headers: { "content-type": "application/json", accept: "text/event-stream", ...(token ? { authorization: `Bearer ${token}` } : {}) },
      // `restored_limit`: the spending limit the customer stated earlier (kept in this browser). The server treats it as a hint
      // that can only tighten, never loosen. Omitted when there is none, so the request body is unchanged in that case.
      body: JSON.stringify(restoredLimit ? { messages, restored_limit: restoredLimit } : { messages }),
    });
  } catch (e) {
    if ((e as Error)?.name === "AbortError") throw e;
    throw networkError("POST", "/api/agent/chat", e);
  }
  if (!res.ok || !res.body) {
    let msg = `Genie is unavailable (${res.status}).`, code = "HTTP_ERROR";
    try { const j = await res.json(); msg = j?.error?.message ?? msg; code = j?.error?.code ?? code; } catch { /* ignore */ }
    throw new ApiError(res.status, code, msg);
  }
  let finished = false;
  for await (const ev of readSse(res.body)) {
    let data: AgentEvent;
    try { data = JSON.parse(ev.data) as AgentEvent; } catch { continue; }
    if (data.type === "done" || data.type === "error") finished = true;
    onEvent(data);
  }
  if (!finished) throw new ApiError(0, "STREAM_CUT", "The connection dropped before Genie finished. Your cart is safe; try again.");
}
