import { describe, expect, it, vi } from "vitest";
import { createProvider } from "../../src/agent/llm/index.js";
import { OpenAiCompatProvider, toOpenAiMessages, toOpenAiTools } from "../../src/agent/llm/openai-compat.js";
import { LlmError, type LlmMessage } from "../../src/agent/llm/types.js";

const KEY = "sk-gemini-SECRET";
const cfg = { name: "gemini", apiKey: KEY, baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai/", model: "gemini-2.0-flash", timeoutMs: 5000, maxRetries: 0 };
const sse = (lines: unknown[]) => new Response(new ReadableStream({ start(c) { const enc = new TextEncoder(); for (const l of lines) c.enqueue(enc.encode(`data: ${typeof l === "string" ? l : JSON.stringify(l)}\n\n`)); c.close(); } }), { status: 200, headers: { "content-type": "text/event-stream" } });
const req = { system: "SYS", messages: [{ role: "user", content: "hi" }] as LlmMessage[], tools: [{ name: "view_cart", description: "d", input_schema: { type: "object", properties: {} } }], maxTokens: 50 };

describe("translation to the OpenAI wire format", () => {
  it("maps system, text, tool_use and tool_result blocks", () => {
    const msgs: LlmMessage[] = [
      { role: "user", content: "order" },
      { role: "assistant", content: [{ type: "text", text: "Checking." }, { type: "tool_use", id: "c1", name: "view_cart", input: { a: 1 } }] },
      { role: "user", content: [{ type: "tool_result", tool_use_id: "c1", content: "{\"items\":[]}" }] },
    ];
    expect(toOpenAiMessages("SYS", msgs)).toEqual([
      { role: "system", content: "SYS" }, { role: "user", content: "order" },
      { role: "assistant", content: "Checking.", tool_calls: [{ id: "c1", type: "function", function: { name: "view_cart", arguments: '{"a":1}' } }] },
      { role: "tool", tool_call_id: "c1", content: '{"items":[]}' },
    ]);
  });
  it("maps tool definitions", () => expect(toOpenAiTools(req.tools)).toEqual([{ type: "function", function: { name: "view_cart", description: "d", parameters: { type: "object", properties: {} } } }]));
});

describe("OpenAiCompatProvider.stream", () => {
  it("sends Bearer auth to <base>/chat/completions with tools + stream, and streams text + usage", async () => {
    let seen: any;
    const f = vi.fn(async (url: any, init: any) => { seen = { url: String(url), auth: new Headers(init.headers).get("authorization"), body: JSON.parse(init.body) }; return sse([{ choices: [{ delta: { content: "Hel" } }] }, { choices: [{ delta: { content: "lo" }, finish_reason: "stop" }] }, { choices: [], usage: { prompt_tokens: 11, completion_tokens: 3 } }, "[DONE]"]); });
    const got: string[] = [];
    const r = await new OpenAiCompatProvider(cfg, f as any).stream(req, (d) => got.push(d));
    expect(seen.url).toBe("https://generativelanguage.googleapis.com/v1beta/openai/chat/completions");
    expect(seen.auth).toBe(`Bearer ${KEY}`);
    expect(seen.body).toMatchObject({ model: "gemini-2.0-flash", stream: true, max_tokens: 50 });
    expect(seen.body.messages[0]).toEqual({ role: "system", content: "SYS" });
    expect(seen.body.tools).toHaveLength(1);
    expect(got).toEqual(["Hel", "lo"]);
    expect(r).toMatchObject({ content: [{ type: "text", text: "Hello" }], stopReason: "stop", usage: { inputTokens: 11, outputTokens: 3 } });
  });
  it("reassembles tool calls whose JSON arguments arrive in fragments", async () => {
    const f = async () => sse([
      { choices: [{ delta: { tool_calls: [{ index: 0, id: "call_1", function: { name: "add_to_cart", arguments: '{"dish_' } }] } }] },
      { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: 'id":"D0001","quantity":2}' } }] } }] },
      { choices: [{ delta: { tool_calls: [{ index: 1, id: "call_2", function: { name: "view_cart", arguments: "{}" } }] }, finish_reason: "tool_calls" }] },
    ]);
    const r = await new OpenAiCompatProvider(cfg, f as any).stream(req, () => {});
    expect(r.stopReason).toBe("tool_use");
    expect(r.content).toEqual([
      { type: "tool_use", id: "call_1", name: "add_to_cart", input: { dish_id: "D0001", quantity: 2 } },
      { type: "tool_use", id: "call_2", name: "view_cart", input: {} },
    ]);
  });
  it("malformed tool arguments -> bad_request (never executed)", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const f = async () => sse([{ choices: [{ delta: { tool_calls: [{ index: 0, id: "c", function: { name: "view_cart", arguments: "{not json" } }] }, finish_reason: "tool_calls" }] }]);
    await expect(new OpenAiCompatProvider(cfg, f as any).stream(req, () => {})).rejects.toMatchObject({ code: "bad_request" });
  });
  it("HTTP errors map to safe LlmErrors without leaking the key or provider body", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const mk = (status: number, body: string, headers: Record<string, string> = {}) => async () => new Response(body, { status, headers });
    const rl = await new OpenAiCompatProvider(cfg, mk(429, `slow down ${KEY}`, { "retry-after": "4" }) as any).stream(req, () => {}).catch((e) => e);
    expect(rl).toMatchObject({ code: "rate_limited", retryAfterSeconds: 4 });
    expect(rl.message).not.toContain(KEY);
    expect((await new OpenAiCompatProvider(cfg, mk(401, "bad key") as any).stream(req, () => {}).catch((e) => e)).code).toBe("auth");
    expect((await new OpenAiCompatProvider(cfg, mk(503, "x") as any).stream(req, () => {}).catch((e) => e)).code).toBe("overloaded");
  });
  it("a hung provider times out", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const hang = (_u: any, init: any) => new Promise((_r, rej) => init.signal.addEventListener("abort", () => rej(init.signal.reason)));
    const e = await new OpenAiCompatProvider({ ...cfg, timeoutMs: 30 }, hang as any).stream(req, () => {}).catch((x) => x);
    expect(e).toBeInstanceOf(LlmError);
    expect(e.code).toBe("timeout");
  });
});

describe("provider factory extensibility", () => {
  const base = { apiKey: KEY, baseUrl: "https://x.test/v1", model: "m", timeoutMs: 1000, maxRetries: 0 };
  it.each(["gemini", "openrouter", "openai", "openai-compatible"])("%s -> OpenAI-compatible provider", (provider) => expect(createProvider({ ...base, provider })).toBeInstanceOf(OpenAiCompatProvider));
  it("nvidia -> OpenAI-compatible provider, but only with an nvapi- key (never forwards another provider's key)", () => {
    const nv = { ...base, provider: "nvidia", baseUrl: "https://integrate.api.nvidia.com/v1", model: "moonshotai/kimi-k3.1-pro" };
    expect(createProvider({ ...nv, apiKey: "nvapi-abc123" })).toMatchObject({ name: "nvidia", model: "moonshotai/kimi-k3.1-pro" });
    expect(createProvider({ ...nv, apiKey: "nvapi-abc123" })).toBeInstanceOf(OpenAiCompatProvider);
    try { createProvider({ ...nv, apiKey: "some-freemodel-key-123" }); expect.unreachable(); }
    catch (e: any) { expect(e.code).toBe("not_configured"); expect(e.message).not.toContain("some-freemodel-key-123"); }
  });
  it("sends the NVIDIA key as Bearer to https://integrate.api.nvidia.com/v1/chat/completions", async () => {
    let seen: any;
    const f = async (url: any, init: any) => { seen = { url: String(url), auth: new Headers(init.headers).get("authorization"), model: JSON.parse(init.body).model }; return sse([{ choices: [{ delta: { content: "ok" }, finish_reason: "stop" }] }]); };
    await new OpenAiCompatProvider({ ...cfg, name: "nvidia", apiKey: "nvapi-k", baseUrl: "https://integrate.api.nvidia.com/v1", model: "moonshotai/kimi-k3.1-pro" }, f as any).stream(req, () => {});
    expect(seen).toEqual({ url: "https://integrate.api.nvidia.com/v1/chat/completions", auth: "Bearer nvapi-k", model: "moonshotai/kimi-k3.1-pro" });
  });
  it.each(["freemodel", "anthropic"])("%s -> Anthropic-format provider", (provider) => expect(createProvider({ ...base, provider }).constructor.name).toBe("AnthropicProvider"));
});
