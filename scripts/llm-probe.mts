// LIVE compatibility probe for the configured LLM provider (any LLM_PROVIDER).
// NOT part of the automatic suite: spends a few tokens, needs a real key in the root .env.
//
//   npx tsx scripts/llm-probe.mts                 # uses LLM_* from .env
//   npx tsx scripts/llm-probe.mts <model-id>      # try another model
//
// It exercises OUR provider code (same path as the agent) plus one raw non-streaming call:
//   1. plain (non-streaming) completion      2. streaming (multiple text deltas)
//   3. tool calling: tool_use -> tool_result -> final answer
// Prints PASS/FAIL only. Never prints the key, headers or provider response bodies.
try { process.loadEnvFile(new URL("../.env", import.meta.url)); } catch { /* use process env */ }

const { createProvider, LlmError } = await import("../apps/api/src/agent/llm/index.js");
const { config } = await import("../apps/api/src/config.js");

const cfg = { ...config.llm, model: process.argv[2] ?? config.llm.model, maxRetries: 1 };
if (!cfg.apiKey) { console.error("LLM_API_KEY is empty. Add it to the root .env first."); process.exit(2); }
console.log(`provider=${cfg.provider} base=${cfg.baseUrl} model=${cfg.model}`);

let provider;
try { provider = createProvider(cfg); } catch (e) { console.error("Cannot create provider:", e instanceof LlmError ? e.message : "unknown error"); process.exit(2); }

const reason = (e: unknown) => (e instanceof LlmError ? `${e.code}${e.status ? ` (HTTP ${e.status})` : ""}: ${e.message}` : String((e as Error)?.message ?? e).slice(0, 160));
let failed = 0;
async function check(name: string, fn: () => Promise<string | void>) {
  const t0 = Date.now();
  try { const note = await fn(); console.log(`PASS  ${name}  (${Date.now() - t0} ms)${note ? "  " + note : ""}`); }
  catch (e) { failed++; console.log(`FAIL  ${name}  -> ${reason(e)}`); }
}
const must = (c: unknown, m: string) => { if (!c) throw new Error(m); };
const tool = { name: "get_weather", description: "Get the current weather for a city.", input_schema: { type: "object", properties: { city: { type: "string" } }, required: ["city"] } };

await check("1. plain non-streaming completion (raw HTTP)", async () => {
  const anthropicFormat = cfg.provider === "freemodel" || cfg.provider === "anthropic";
  const url = anthropicFormat ? `${cfg.baseUrl.replace(/\/+$/, "")}/v1/messages` : `${cfg.baseUrl.replace(/\/+$/, "")}/chat/completions`;
  const headers: Record<string, string> = { "content-type": "application/json", ...(anthropicFormat ? { "x-api-key": cfg.apiKey, "anthropic-version": "2023-06-01" } : { authorization: `Bearer ${cfg.apiKey}` }) };
  const res = await fetch(url, { method: "POST", headers, signal: AbortSignal.timeout(60_000), body: JSON.stringify({ model: cfg.model, max_tokens: 1500, /* reasoning models spend part of the budget thinking; 200 yields empty content */ messages: [{ role: "user", content: "Reply with one short sentence about food." }] }) });
  must(res.ok, `HTTP ${res.status}`);
  const j: any = await res.json();
  const text = anthropicFormat ? j.content?.find((b: any) => b.type === "text")?.text : j.choices?.[0]?.message?.content;
  must(typeof text === "string" && text.trim(), "no text in response");
  return `${text.trim().length} chars`;
});

await check("2. streaming (our provider)", async () => {
  const deltas: string[] = [];
  const r = await provider.stream({ system: "Be brief.", messages: [{ role: "user", content: "Count from 1 to 8 separated by spaces." }], tools: [], maxTokens: 300 }, (d: string) => deltas.push(d));
  must(deltas.join("").trim(), "no streamed text");
  must(deltas.length >= 2, `only ${deltas.length} text delta(s): not incrementally streamed`);
  return `${deltas.length} text deltas, usage in=${r.usage.inputTokens} out=${r.usage.outputTokens}`;
});

await check("3. tool calling round trip (our provider)", async () => {
  const user = { role: "user" as const, content: "What's the weather in Pune right now? You must use the get_weather tool." };
  const first = await provider.stream({ system: "Use tools when asked.", messages: [user], tools: [tool], maxTokens: 400 }, () => {});
  const use: any = first.content.find((b: any) => b.type === "tool_use");
  must(use, "model did not call the tool (tool calling unsupported or ignored)");
  must(use.name === "get_weather" && typeof use.input?.city === "string", "tool_use arguments malformed");
  const second = await provider.stream({
    system: "Use tools when asked.", tools: [tool], maxTokens: 400,
    messages: [user, { role: "assistant", content: first.content }, { role: "user", content: [{ type: "tool_result", tool_use_id: use.id, content: JSON.stringify({ temp_c: 31, sky: "clear" }) }] }],
  }, () => {});
  must(second.content.some((b: any) => b.type === "text" && b.text.trim()), "no final answer after tool_result");
  return `called ${use.name}(${JSON.stringify(use.input)})`;
});

console.log(failed ? `\n${failed} check(s) FAILED.` : "\nAll checks passed: completion, streaming and tool calling work.");
process.exit(failed ? 1 : 0);
