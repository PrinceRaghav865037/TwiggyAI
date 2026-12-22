import { afterEach, describe, expect, it, vi } from "vitest";
import { AnthropicProvider, buildClientOptions, mapLlmError, type MessagesClient } from "../../src/agent/llm/anthropic.js";
import { createProvider } from "../../src/agent/llm/index.js";
import { LlmError } from "../../src/agent/llm/types.js";

const SECRET = "sk-test-SECRET-key-123";
const cfg = { name: "freemodel", apiKey: SECRET, baseUrl: "https://cc.freemodel.dev", model: "claude-sonnet-5-5", timeoutMs: 5000, maxRetries: 0 };
afterEach(() => vi.restoreAllMocks());

describe("client configuration", () => {
  it("uses the FreeModel base URL, key, timeout and retries from config", () => {
    expect(buildClientOptions(cfg)).toEqual({ apiKey: SECRET, baseURL: "https://cc.freemodel.dev", timeout: 5000, maxRetries: 0, defaultHeaders: { "x-api-key": SECRET, authorization: null } });
  });
  it("official SDK really calls <base>/v1/messages with x-api-key (offline, fetch stubbed)", async () => {
    const seen: { url?: string; key?: string; bearer?: string | null; version?: string | null; model?: string; tools?: number } = {};
    vi.stubGlobal("fetch", async (input: any, init: any) => {
      seen.url = String(input?.url ?? input);
      const h = new Headers(init?.headers ?? input?.headers);
      seen.key = h.get("x-api-key") ?? undefined; seen.bearer = h.get("authorization"); seen.version = h.get("anthropic-version");
      const body = JSON.parse(init?.body ?? "{}");
      seen.model = body.model; seen.tools = body.tools?.length;
      return new Response(JSON.stringify({ type: "error", error: { type: "authentication_error", message: `bad key ${SECRET}` } }), { status: 401, headers: { "content-type": "application/json", "request-id": "req_abc" } });
    });
    try {
      const p = new AnthropicProvider(cfg); // REAL SDK client
      const e = await p.stream({ system: "s", messages: [{ role: "user", content: "hi" }], tools: [{ name: "t", description: "d", input_schema: { type: "object" } }], maxTokens: 50 }, () => {}).catch((x) => x);
      expect(e).toBeInstanceOf(LlmError);
      expect(e.code).toBe("auth");
      expect(seen.url).toBe("https://cc.freemodel.dev/v1/messages");
      expect(seen.key).toBe(SECRET); // documented Anthropic auth header
      expect(seen.bearer).toBeNull(); // no Authorization: Bearer fallback header
      expect(seen.version).toBeTruthy();
      expect(seen.model).toBe("claude-sonnet-5-5");
      expect(seen.tools).toBe(1);
      expect(e.message).not.toContain(SECRET); // provider body is never echoed
    } finally { vi.unstubAllGlobals(); }
  });
});

describe("mapLlmError", () => {
  const e = (o: Record<string, unknown>) => mapLlmError(o);
  it.each([[401, "auth"], [403, "auth"], [429, "rate_limited"], [500, "overloaded"], [502, "overloaded"], [529, "overloaded"], [400, "bad_request"], [404, "bad_request"]])("HTTP %i -> %s", (status, code) => expect(e({ status }).code).toBe(code));
  it("an empty account is reported as quota_exceeded, not as bad credentials (FreeModel: 401 'Insufficient balance')", () => {
    expect(e({ status: 401, message: '401 {"error":"Insufficient balance"}' }).code).toBe("quota_exceeded");
    expect(e({ status: 401, error: "Insufficient balance" }).code).toBe("quota_exceeded");
    expect(e({ status: 402, message: "Payment required: insufficient credit" }).code).toBe("quota_exceeded");
    expect(e({ status: 429, message: "You exceeded your current quota" }).code).toBe("quota_exceeded");
    expect(e({ status: 401, message: "invalid x-api-key" }).code).toBe("auth"); // genuine bad key stays "auth"
    expect(e({ status: 429, message: "rate limit reached" }).code).toBe("rate_limited");
    expect(e({ status: 401, message: "Insufficient balance for sk-LEAK" }).message).not.toContain("sk-LEAK");
  });
  it("reads retry-after on 429 (Headers object and plain object)", () => {
    expect(e({ status: 429, headers: new Headers({ "retry-after": "7" }) }).retryAfterSeconds).toBe(7);
    expect(e({ status: 429, headers: { "retry-after": "3" } }).retryAfterSeconds).toBe(3);
    expect(e({ status: 429 }).retryAfterSeconds).toBeUndefined();
  });
  it("timeouts, aborts, connection failures", () => {
    expect(e({ name: "APIConnectionTimeoutError", message: "Request timed out." }).code).toBe("timeout");
    expect(e({ name: "APIUserAbortError" }).code).toBe("aborted");
    expect(e({ name: "AbortError" }).code).toBe("aborted");
    expect(e({ name: "APIConnectionError", message: "Connection error." }).code).toBe("network");
    expect(e({ message: "fetch failed" }).code).toBe("network");
    expect(mapLlmError(new Error("weird")).code).toBe("unknown");
  });
  it("passes LlmError through and NEVER copies provider text (keys, payloads) into the message", () => {
    const keep = new LlmError("auth", "x");
    expect(mapLlmError(keep)).toBe(keep);
    const m = e({ status: 400, message: `invalid key ${SECRET} for prompt: my allergy is peanut`, requestID: "req_1" });
    expect(m.message).not.toContain(SECRET);
    expect(m.message).not.toContain("peanut");
    expect(m.requestId).toBe("req_1");
  });
});

describe("AnthropicProvider.stream", () => {
  const fake = (final: any, deltas: string[] = [], throwErr?: unknown): MessagesClient => ({
    messages: { stream: () => { let cb: (d: string) => void = () => {}; return { on: (_e: "text", f: (d: string) => void) => { cb = f; return undefined; }, finalMessage: async () => { if (throwErr) throw throwErr; deltas.forEach(cb); return final; } }; } },
  });
  it("streams text deltas, keeps only text/tool_use blocks, reports usage", async () => {
    const final = { content: [{ type: "thinking", thinking: "x" }, { type: "text", text: "Hello" }, { type: "tool_use", id: "tu1", name: "view_cart", input: {} }], stop_reason: "tool_use", usage: { input_tokens: 12, output_tokens: 7 } };
    const got: string[] = [];
    const r = await new AnthropicProvider(cfg, fake(final, ["Hel", "lo"])).stream({ system: "", messages: [], tools: [], maxTokens: 10 }, (d) => got.push(d));
    expect(got).toEqual(["Hel", "lo"]);
    expect(r.content).toEqual([{ type: "text", text: "Hello" }, { type: "tool_use", id: "tu1", name: "view_cart", input: {} }]);
    expect(r.usage).toEqual({ inputTokens: 12, outputTokens: 7 });
    expect(r.stopReason).toBe("tool_use");
  });
  it("maps failures to LlmError and logs only safe metadata (no key, no prompt)", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const p = new AnthropicProvider(cfg, fake(null, [], { status: 429, message: `key ${SECRET}`, headers: new Headers({ "retry-after": "2" }) }));
    const e = await p.stream({ system: "", messages: [{ role: "user", content: "I am allergic to peanuts" }], tools: [], maxTokens: 1 }, () => {}).catch((x) => x);
    expect(e).toBeInstanceOf(LlmError);
    expect(e.code).toBe("rate_limited");
    expect(e.retryAfterSeconds).toBe(2);
    const logged = JSON.stringify(log.mock.calls);
    expect(logged).toContain("rate_limited");
    expect(logged).not.toContain(SECRET);
    expect(logged).not.toContain("peanut");
  });
});

describe("createProvider factory", () => {
  const base = { provider: "freemodel", apiKey: SECRET, baseUrl: "https://cc.freemodel.dev", model: "claude-sonnet-5-5", timeoutMs: 1000, maxRetries: 0 };
  it("builds a freemodel/anthropic provider", () => {
    expect(createProvider(base)).toMatchObject({ name: "freemodel", model: "claude-sonnet-5-5" });
    expect(createProvider({ ...base, provider: "anthropic" }).name).toBe("anthropic");
  });
  it("refuses to start without a key, or with an unknown provider (clear errors, no key leak)", () => {
    expect(() => createProvider({ ...base, apiKey: "" })).toThrowError(/LLM_API_KEY/);
    try { createProvider({ ...base, provider: "nope" }); expect.unreachable(); } catch (e: any) { expect(e.code).toBe("not_configured"); expect(e.message).not.toContain(SECRET); }
  });
});
