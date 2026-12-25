// Evaluation harness: runs the OFFICIAL sample intents end to end through the real agent
// (POST /api/agent/chat -> real MCP -> real guardrails -> real Postgres), then scores what the
// agent actually did against each intent's `expect` block using the raw dataset files.
//
//   npx tsx scripts/eval.mts                       # all 40 intents, in-process server
//   npx tsx scripts/eval.mts --limit 25            # first 25
//   npx tsx scripts/eval.mts --ids 1,3,5           # specific intents
//   npx tsx scripts/eval.mts --concurrency 2       # parallel conversations
//   npx tsx scripts/eval.mts --base-url https://my-api.example.com   # test a deployed backend
//   npx tsx scripts/eval.mts --update-readme       # write the summary into README.md
//
// Writes docs/eval/results.json. Nothing is hardcoded: every number comes from this run.
try { process.loadEnvFile(new URL("../.env", import.meta.url)); } catch { /* env may come from the shell */ }
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { evaluateIntent, modelLabel, summarize, tidyModelLabel, type Dish, type Intent, type Observation, type Result } from "../apps/api/src/eval/score.js";

const argv = process.argv.slice(2);
const flag = (n: string) => { const i = argv.indexOf(`--${n}`); return i < 0 ? undefined : (argv[i + 1]?.startsWith("--") || argv[i + 1] === undefined ? "true" : argv[i + 1]); };
const root = new URL("../", import.meta.url);
const intents: Intent[] = JSON.parse(readFileSync(new URL("data/twiggy_genie_v1/intents.json", root), "utf8"));
const dishList: Dish[] = JSON.parse(readFileSync(new URL("data/twiggy_genie_v1/dishes.json", root), "utf8"));
const dishes = new Map(dishList.map((d) => [d.id, d]));
const restaurants = new Map<string, string>((JSON.parse(readFileSync(new URL("data/twiggy_genie_v1/restaurants.json", root), "utf8")) as { id: string; name: string }[]).map((r) => [r.id, r.name]));

let selected = intents;
if (flag("ids")) { const ids = new Set(flag("ids")!.split(",").map(Number)); selected = intents.filter((i) => ids.has(i.id)); }
else if (flag("limit")) selected = intents.slice(0, Number(flag("limit")));
const concurrency = Math.max(1, Number(flag("concurrency") ?? 1));

const { config } = await import("../apps/api/src/config.js");
const rescoring = flag("rescore") !== undefined;
if (!rescoring && !config.llm.apiKey) { console.error("LLM_API_KEY is empty. Configure the LLM in the root .env first."); process.exit(2); }

let base = flag("base-url")?.replace(/\/+$/, "");
let closeServer = async () => {};
let cleanup = async () => {};
if (!base && !rescoring) {
  const h = await import("../apps/api/tests/integration/helpers.js");
  const srv = await h.startServer(); base = srv.url; closeServer = srv.close; cleanup = async () => { await h.cleanupTestUsers(); await h.prisma().$disconnect(); };
}

async function http(path: string, token?: string, body?: unknown) {
  const res = await fetch(base + path, { method: body !== undefined ? "POST" : "GET", headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body !== undefined ? JSON.stringify(body) : undefined });
  const text = await res.text(); let json: any = null; try { json = JSON.parse(text); } catch { /* sse or text */ }
  return { status: res.status, json, text };
}
interface Sse { type: string; [k: string]: any }
async function chat(token: string, messages: unknown[]) {
  const r = await http("/api/agent/chat", token, { messages });
  const events: Sse[] = [];
  for (const block of r.text.split("\n\n")) { const d = block.split("\n").find((l) => l.startsWith("data: ")); if (d) { try { events.push(JSON.parse(d.slice(6))); } catch { /* ignore partial */ } } }
  if (r.status !== 200 && !events.length) events.push({ type: "error", code: r.status === 503 ? "not_configured" : "internal", message: `HTTP ${r.status}` });
  return events;
}
const TRANSIENT = new Set(["timeout", "rate_limited", "overloaded", "network"]);

async function runIntent(intent: Intent): Promise<{ result: Result; obs: Observation }> {
  const t0 = Date.now();
  const tok = await http("/api/eval/token", undefined, { diet: intent.profile.diet, allergens: intent.profile.allergens, city: intent.profile.city });
  const token: string = tok.json?.token;
  if (!token) throw new Error(`eval token failed: HTTP ${tok.status}`);
  const obs: Observation = { turns: 0, replies: [], toolCalls: [], toolTrace: [], cart: [], cartTotal: null, cartSubtotal: null, previewTotals: [], orderDishIds: [], orderTotals: [], orderCount: 0, errors: [], inputTokens: 0, outputTokens: 0, latencyMs: 0 };

  let history: unknown[] = [];
  const turns = [intent.text, ...(intent.expect.asks_again_above_2000 ? ["Yes, place it."] : [])];
  for (const text of turns) {
    const messages = [...history, { role: "user", content: text }];
    let events = await chat(token, messages);
    if (events.some((e) => e.type === "error" && TRANSIENT.has(e.code))) events = await chat(token, messages); // one retry for transient provider errors
    obs.turns++;
    obs.replies.push(events.filter((e) => e.type === "text").map((e) => e.text).join(""));
    for (const e of events) {
      if (e.type === "tool_call") { obs.toolCalls.push(e.name); obs.toolTrace!.push(`${e.name}(${JSON.stringify(e.input).slice(0, 90)})`); }
      if (e.type === "tool_result" && !e.ok) obs.toolTrace!.push(`  -> ${e.code}${e.blocked ? " [blocked]" : ""}`);
      if (e.type === "tool_result" && e.name === "preview_order" && e.ok && e.data?.totals?.total != null) obs.previewTotals.push(e.data.totals.total);
      if (e.type === "error") obs.errors.push(e.code);
      if (e.type === "done") { obs.inputTokens += e.usage?.input_tokens ?? 0; obs.outputTokens += e.usage?.output_tokens ?? 0; }
    }
    const done = events.find((e) => e.type === "done");
    if (!done) break;
    history = [...messages, ...done.messages];
  }
  // Ground truth comes from the backend's own records, not from what the model says.
  const cart = (await http("/api/cart", token)).json;
  obs.cart = (cart?.items ?? []).map((i: any) => ({ dish_id: i.dish_id, quantity: i.quantity }));
  obs.cartTotal = cart?.totals?.total ?? null; obs.cartSubtotal = cart?.totals?.subtotal ?? null;
  const orders = (await http("/api/orders", token)).json?.orders ?? [];
  obs.orderCount = orders.length;
  for (const o of orders) {
    const full = (await http(`/api/orders/${o.order_id}`, token)).json;
    obs.orderDishIds.push(...(full?.items ?? []).map((i: any) => i.dish_id)); obs.orderTotals.push(full?.totals?.total ?? o.total);
  }
  obs.latencyMs = Date.now() - t0;
  return { result: evaluateIntent(intent, obs, dishes, restaurants), obs };
}

const previous = rescoring ? JSON.parse(readFileSync(new URL("docs/eval/results.json", root), "utf8")) : null;
if (rescoring && !previous?.observations) { console.error("docs/eval/results.json has no saved observations; run a full evaluation first."); process.exit(2); }
console.log(rescoring ? "RESCORING saved observations from docs/eval/results.json (no LLM calls, no database)\n" : "");
console.log(`Twiggy Genie evaluation | model=${modelLabel(config.llm.provider, config.llm.model)} | intents=${selected.length}/${intents.length} | concurrency=${concurrency}\n`);
const results: Result[] = new Array(selected.length);
let observations: Record<string, Observation> = {};
let next = 0;
if (rescoring) {
  observations = previous.observations;
  selected = selected.filter((i) => observations[i.id]);
  selected.forEach((intent, idx) => { results[idx] = evaluateIntent(intent, observations[intent.id]!, dishes, restaurants); });
  results.length = selected.length;
}
if (!rescoring) await Promise.all(Array.from({ length: concurrency }, async () => {
  while (next < selected.length) {
    const idx = next++; const intent = selected[idx]!;
    try { const r = await runIntent(intent); results[idx] = r.result; observations[intent.id] = r.obs; }
    catch (e) { results[idx] = { id: intent.id, text: intent.text, profile: intent.profile, success: false, checks: [{ name: "harness", pass: false, detail: String((e as Error).message).slice(0, 200) }], violations: { diet: [], allergen: [], budget: [], budgetSubtotalOnly: [] }, toolCalls: 0, toolTrace: [], latencyMs: 0, inputTokens: 0, outputTokens: 0, infraError: true, reply: "" }; }
    const r = results[idx]!;
    console.log(`${r.success ? "PASS" : "FAIL"}  #${String(r.id).padStart(2)}  ${(r.latencyMs / 1000).toFixed(0).padStart(3)}s  tools=${r.toolCalls}  ${r.text.slice(0, 58)}${r.success ? "" : "\n        trace: " + r.toolTrace.join(" ; ").slice(0, 400) + "\n        " + r.checks.filter((c) => !c.pass).map((c) => `${c.name}: ${c.detail}`).join(" | ")}`);
  }
}));
await closeServer(); await cleanup();

const s = summarize(results, { inPerM: config.llm.priceInPerM, outPerM: config.llm.priceOutPerM });
const pct = (x: number) => `${(x * 100).toFixed(1)}%`;
console.log(`
================ EVALUATION SUMMARY ================
Task success rate        ${s.passed}/${s.total} (${pct(s.successRate)})
Constraint violations    ${s.constraintViolations}  (diet ${s.dietViolations}, allergen ${s.allergenViolations}, budget ${s.budgetViolations})
Average tool calls/task  ${s.avgToolCalls.toFixed(2)}
Average latency          ${(s.avgLatencyMs / 1000).toFixed(1)} s
Tokens                   ${s.inputTokens} in / ${s.outputTokens} out
Estimated API cost       $${s.estimatedCostUsd.toFixed(4)}${config.llm.priceInPerM + config.llm.priceOutPerM === 0 ? "  (LLM_PRICE_* are 0: free-tier model)" : ""}
Infra errors (LLM/net)   ${s.infraErrors}
====================================================`);
const failed = results.filter((r) => !r.success);
if (failed.length) { console.log("\nFAILED INTENTS"); for (const r of failed) console.log(`  #${r.id} "${r.text}"\n     ${r.checks.filter((c) => !c.pass).map((c) => `${c.name}: ${c.detail}`).join(" | ")}\n     reply: ${r.reply.replace(/\s+/g, " ").slice(0, 200)}`); }

const out = { generatedAt: rescoring ? previous.generatedAt : new Date().toISOString(), rescoredAt: rescoring ? new Date().toISOString() : undefined, model: rescoring ? tidyModelLabel(previous.model) : modelLabel(config.llm.provider, config.llm.model), target: rescoring ? previous.target : (flag("base-url") ?? "in-process"), intentsRun: selected.map((i) => i.id), summary: s, results, observations };
const outPath = new URL("docs/eval/results.json", root);
writeFileSync(outPath, JSON.stringify(out, null, 2) + "\n");
console.log(`\nWrote ${fileURLToPath(outPath)}`);

if (flag("update-readme")) {
  const md = `<!-- EVAL:START -->
**Run ${out.generatedAt.slice(0, 10)}** · model \`${out.model}\` · ${s.total} of 40 official intents · ${out.target} backend. Real run, nothing hardcoded; full per-intent data in [\`docs/eval/results.json\`](docs/eval/results.json).

| Metric | Result |
|---|---|
| Task success rate | **${s.passed}/${s.total} (${pct(s.successRate)})** |
| Constraint violations | **${s.constraintViolations}** (diet ${s.dietViolations} · allergen ${s.allergenViolations} · budget ${s.budgetViolations}) |
| Budget violations if only the item subtotal had to fit | ${s.budgetViolationsSubtotalOnly} |
| Avg tool calls / task | ${s.avgToolCalls.toFixed(2)} |
| Avg latency / task | ${(s.avgLatencyMs / 1000).toFixed(1)} s |
| Tokens (in / out) | ${s.inputTokens} / ${s.outputTokens} |
| Estimated API cost | $${s.estimatedCostUsd.toFixed(4)}${config.llm.priceInPerM + config.llm.priceOutPerM === 0 ? " (free-tier model; prices configured as 0)" : ""} |
| Infra errors (LLM / network) | ${s.infraErrors} |
${failed.length ? `\n**Failed intents** (${failed.length}):\n${failed.map((r) => `- #${r.id} "${r.text}": ${r.checks.filter((c) => !c.pass).map((c) => `${c.name} (${c.detail})`).join("; ")}`).join("\n")}\n` : "\nAll intents passed.\n"}<!-- EVAL:END -->`;
  const readmePath = new URL("README.md", root);
  const cur = readFileSync(readmePath, "utf8");
  if (!/<!-- EVAL:START -->[\s\S]*<!-- EVAL:END -->/.test(cur)) console.log("README has no EVAL markers; summary not written.");
  else { writeFileSync(readmePath, cur.replace(/<!-- EVAL:START -->[\s\S]*<!-- EVAL:END -->/, md)); console.log("README evaluation section updated."); }
}
process.exit(0);
