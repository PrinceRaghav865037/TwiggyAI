// LIVE compatibility probe for the configured LLM provider (FreeModel by default).
// NOT part of the automatic test suite: it spends a few tokens and needs a real key.
//
//   node scripts/llm-probe.mjs                 # uses LLM_MODEL from .env
//   node scripts/llm-probe.mjs claude-haiku-5-5   # try another model id
//
// Checks, in order: (1) plain completion, (2) streaming, (3) tool calling with a tool
// result round trip. Prints PASS/FAIL per check, never the API key or request headers.
import Anthropic from "@anthropic-ai/sdk";

try { process.loadEnvFile(new URL("../.env", import.meta.url)); } catch {}
const apiKey = process.env.LLM_API_KEY ?? "";
const baseURL = process.env.LLM_BASE_URL ?? "https://cc.freemodel.dev";
const model = process.argv[2] ?? process.env.LLM_MODEL ?? "claude-sonnet-5-5";
if (!apiKey) { console.error("LLM_API_KEY is empty. Add it to the root .env first."); process.exit(2); }

const client = new Anthropic({ apiKey, baseURL, timeout: 60000, maxRetries: 1, defaultHeaders: { "x-api-key": apiKey, authorization: null } });
const tool = { name: "get_weather", description: "Get the current weather for a city.", input_schema: { type: "object", properties: { city: { type: "string" } }, required: ["city"] } };
const safe = (e) => `${e?.status ?? ""} ${e?.name ?? "Error"}`.trim(); // status + class only: no bodies, no headers
let failed = 0;
const check = async (name, fn) => {
  const t0 = Date.now();
  try { const note = await fn(); console.log(`PASS  ${name}  (${Date.now() - t0} ms)${note ? "  " + note : ""}`); }
  catch (e) { failed++; console.log(`FAIL  ${name}  -> ${e.message?.startsWith("EXPECT") ? e.message : safe(e)}`); }
};
const expect = (c, m) => { if (!c) throw new Error("EXPECT " + m); };
console.log(`provider base=${baseURL} model=${model}`);

await check("1. plain completion", async () => {
  const r = await client.messages.create({ model, max_tokens: 40, messages: [{ role: "user", content: "Reply with the single word: pong" }] });
  expect(r.content.some((b) => b.type === "text" && b.text.trim()), "no text block");
  return `usage in=${r.usage?.input_tokens} out=${r.usage?.output_tokens}`;
});
await check("2. streaming", async () => {
  let chunks = 0, text = "";
  const s = client.messages.stream({ model, max_tokens: 60, messages: [{ role: "user", content: "Count from 1 to 5 separated by spaces." }] });
  s.on("text", (d) => { chunks++; text += d; });
  await s.finalMessage();
  expect(text.trim().length > 0, "no streamed text");
  return `${chunks} text events`;
});
await check("3. tool calling (tool_use + tool_result round trip)", async () => {
  const messages = [{ role: "user", content: "What's the weather in Pune? Use the tool." }];
  const first = await client.messages.create({ model, max_tokens: 200, tools: [tool], messages });
  const use = first.content.find((b) => b.type === "tool_use");
  expect(use, "model did not call the tool (tool calling unsupported or ignored)");
  expect(use.name === "get_weather" && typeof use.input?.city === "string", "tool_use args malformed");
  const second = await client.messages.create({ model, max_tokens: 200, tools: [tool], messages: [...messages, { role: "assistant", content: first.content }, { role: "user", content: [{ type: "tool_result", tool_use_id: use.id, content: JSON.stringify({ temp_c: 31, sky: "clear" }) }] }] });
  expect(second.content.some((b) => b.type === "text" && b.text.trim()), "no final answer after tool_result");
  return `called ${use.name}(${JSON.stringify(use.input)})`;
});

console.log(failed ? `\n${failed} check(s) FAILED: do not rely on this model for the agent.` : "\nAll checks passed: provider supports completion, streaming and tool calling.");
process.exit(failed ? 1 : 0);
