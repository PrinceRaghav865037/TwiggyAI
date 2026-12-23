// Reproducible MCP verification using the OFFICIAL MCP Inspector CLI (@modelcontextprotocol/inspector)
// against a running server over Streamable HTTP. Every check below is a real call; nothing is mocked
// and nothing is written to the report unless it ran.
//
//   1) start the API:     npm run dev:api            (or any deployed URL)
//   2) run this script:   npx tsx --env-file=.env scripts/mcp-inspector-check.mts [--base-url http://localhost:4000]
//
// It creates two throw-away users through POST /api/eval/token, removes them afterwards
// (cleanupTestUsers, so do not run it while the test-suite or the eval harness is running),
// and writes docs/mcp-verification.json. Tokens are never printed or saved.

import { execFile } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { cleanupTestUsers } from "../apps/api/tests/integration/helpers.js";
import { getPrisma } from "../apps/api/src/db.js";

const run = promisify(execFile);
const root = fileURLToPath(new URL("..", import.meta.url));
const arg = (n: string) => { const i = process.argv.indexOf(`--${n}`); return i >= 0 ? process.argv[i + 1] : undefined; };
const BASE = (arg("base-url") ?? "http://localhost:4000").replace(/\/$/, "");
const MCP = `${BASE}/mcp`;
const INSPECTOR = ["-y", "@modelcontextprotocol/inspector@1.0.9", "--cli"]; // pinned: the CLI flags below are v1's

// ---------- ground truth from the RAW dataset (independent of the backend) ----------
const data = (f: string) => JSON.parse(readFileSync(resolve(root, "data/twiggy_genie_v1", f), "utf8"));
const restaurants: any[] = data("restaurants.json");
const dishes: any[] = data("dishes.json");
const openBlr = new Set(restaurants.filter((r) => r.city === "Bengaluru" && r.is_open).map((r) => r.id));
const openAny = new Set(restaurants.filter((r) => r.is_open).map((r) => r.id));
const okDish = dishes.find((d) => openBlr.has(d.restaurant_id) && d.veg_type === "veg" && d.allergens.length === 0 && d.price <= 200)!;
const peanutDish = dishes.find((d) => openAny.has(d.restaurant_id) && d.veg_type === "veg" && d.allergens.includes("peanut"))!;
const nonvegDish = dishes.find((d) => openAny.has(d.restaurant_id) && d.veg_type === "nonveg")!;
const closedIds = new Set(restaurants.filter((r) => !r.is_open).map((r) => r.id));
const closedDish = dishes.find((d) => closedIds.has(d.restaurant_id) && d.veg_type === "veg" && d.allergens.length === 0)!; // a dish a veg user could otherwise add
const closedRestaurant = restaurants.find((r) => r.id === closedDish.restaurant_id)!;

// ---------- Inspector CLI wrapper ----------
interface Out { exit: number; json: any; text: string; err: string }
async function inspector(opts: { token?: string | null; method: string; tool?: string; args?: Record<string, unknown>; url?: string }): Promise<Out> {
  const a = [...INSPECTOR, opts.url ?? MCP, "--transport", "http", "--method", opts.method];
  if (opts.token) a.push("--header", `Authorization: Bearer ${opts.token}`);
  if (opts.tool) a.push("--tool-name", opts.tool);
  for (const [k, v] of Object.entries(opts.args ?? {})) a.push("--tool-arg", `${k}=${typeof v === "string" ? v : JSON.stringify(v)}`);
  try {
    // shell:true is needed for npx.cmd on Windows, so quote every argument ourselves (header values contain spaces).
    const q = (x: string) => (process.platform === "win32" ? `"${x.replace(/"/g, '\\"')}"` : `'${x.replace(/'/g, "'\\''")}'`);
    const { stdout, stderr } = await run(`npx ${a.map(q).join(" ")}`, [], { cwd: root, timeout: 90_000, shell: true, maxBuffer: 8 * 1024 * 1024 });
    return { exit: 0, json: parse(stdout), text: stdout, err: stderr };
  } catch (e: any) {
    return { exit: e.code ?? 1, json: parse(e.stdout ?? ""), text: String(e.stdout ?? ""), err: String(e.stderr ?? e.message ?? "") };
  }
}
function parse(s: string): any { const i = s.indexOf("{"); if (i < 0) return null; try { return JSON.parse(s.slice(i)); } catch { return null; } }

/** A tool result as an MCP client sees it: structuredContent on success, parsed error JSON on isError. */
const result = (o: Out) => {
  const j = o.json;
  if (!j) return { isError: true, data: null as any, raw: o.err };
  const text = j.content?.[0]?.text; let data = j.structuredContent;
  if (j.isError) { try { data = JSON.parse(text).error; } catch { data = { message: text }; } }
  return { isError: !!j.isError, data, raw: text };
};

// ---------- tiny recorder ----------
interface Check { group: string; name: string; pass: boolean; detail: string }
const checks: Check[] = [];
let group = "";
function check(name: string, pass: boolean, detail = "") { checks.push({ group, name, pass, detail }); console.log(`${pass ? "PASS" : "FAIL"}  [${group}] ${name}${detail && !pass ? "  -> " + detail : ""}`); }

async function mintToken(p: object): Promise<string> {
  const r = await fetch(`${BASE}/api/eval/token`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(p) });
  if (!r.ok) throw new Error(`eval token failed: ${r.status}`);
  return ((await r.json()) as { token: string }).token;
}
const rpc = (token: string | null, body: unknown, extra: Record<string, string> = {}) => fetch(MCP, { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...(token ? { authorization: `Bearer ${token}` } : {}), ...extra }, body: JSON.stringify(body) });

async function main() {
  console.log(`MCP Inspector verification\n  server: ${MCP}\n  inspector: @modelcontextprotocol/inspector@1.0.9 (--cli)\n`);
  const A = await mintToken({ diet: "veg", allergens: ["peanuts"], city: "Bangalore", budget: 500 });
  const B = await mintToken({ diet: "nonveg", allergens: [], city: "Mumbai", budget: 2000 });

  // ---------------------------------------------------------------- 1. discovery
  group = "discovery";
  const list = await inspector({ token: A, method: "tools/list" });
  const tools: any[] = list.json?.tools ?? [];
  const names = tools.map((t) => t.name).sort();
  const EXPECT = ["add_to_cart", "cancel_order", "get_menu", "place_order", "preview_order", "search_restaurants", "track_order", "view_cart"];
  check("tools/list returns exactly the 8 required tool names", JSON.stringify(names) === JSON.stringify(EXPECT), names.join(","));
  check("every tool has an input schema, an output schema and a description", tools.length === 8 && tools.every((t) => t.inputSchema?.type === "object" && t.outputSchema?.type === "object" && (t.description?.length ?? 0) > 20));
  const req = (n: string) => tools.find((t) => t.name === n)?.inputSchema?.required ?? [];
  check("required inputs declared (get_menu.restaurant_id, add_to_cart.dish_id, place_order.confirmation_id, track/cancel.order_id)",
    req("get_menu").includes("restaurant_id") && req("add_to_cart").includes("dish_id") && req("place_order").includes("confirmation_id") && req("track_order").includes("order_id") && req("cancel_order").includes("order_id"));

  // ---------------------------------------------------------------- 2. authentication
  group = "authentication";
  const noTok = await rpc(null, { jsonrpc: "2.0", id: 1, method: "tools/list" });
  check("missing token -> HTTP 401 with WWW-Authenticate", noTok.status === 401 && !!noTok.headers.get("www-authenticate"), `status ${noTok.status}`);
  const badTok = await rpc("twg_mcp_notarealtoken", { jsonrpc: "2.0", id: 1, method: "tools/list" });
  check("invalid token -> HTTP 401", badTok.status === 401, `status ${badTok.status}`);
  const wrongScheme = await fetch(MCP, { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Basic ${Buffer.from("a:b").toString("base64")}` }, body: "{}" });
  check("non-Bearer scheme -> HTTP 401", wrongScheme.status === 401, `status ${wrongScheme.status}`);
  const viaCliNo = await inspector({ method: "tools/list" });
  check("Inspector CLI without a token cannot list tools", viaCliNo.exit !== 0 && !viaCliNo.json?.tools, viaCliNo.err.slice(0, 120));
  const viaCliBad = await inspector({ token: "twg_mcp_bad", method: "tools/list" });
  check("Inspector CLI with a bad token cannot list tools", viaCliBad.exit !== 0 && !viaCliBad.json?.tools);
  const get = await fetch(MCP, { method: "GET", headers: { authorization: `Bearer ${A}`, accept: "text/event-stream" } });
  check("GET /mcp is not served (stateless server) -> 405", get.status === 405, `status ${get.status}`);

  // ---------------------------------------------------------------- 3. all eight tools, as user A
  group = "tools (user A: veg, peanut allergy, Bengaluru, budget 500)";
  const search = result(await inspector({ token: A, method: "tools/call", tool: "search_restaurants", args: { query: "dosa", limit: 5 } }));
  const hits: any[] = search.data?.restaurants ?? [];
  check("1/8 search_restaurants returns open Bengaluru restaurants (alias 'Bangalore' accepted at signup)", !search.isError && hits.length > 0 && search.data.city === "Bengaluru" && hits.every((r) => r.open), search.raw?.slice?.(0, 100));
  const allVegSafe = hits.flatMap((r) => r.top_dishes).every((d: any) => d.veg_type === "veg" && !d.allergens.includes("peanut"));
  check("   results are pre-filtered to the profile (no non-veg, no peanut)", allVegSafe);

  const menu = result(await inspector({ token: A, method: "tools/call", tool: "get_menu", args: { restaurant_id: okDish.restaurant_id } }));
  check("2/8 get_menu returns the menu without forbidden dishes and reports how many were hidden", !menu.isError && Array.isArray(menu.data?.dishes) && menu.data.dishes.every((d: any) => d.veg_type === "veg" && !d.allergens.includes("peanut")) && typeof menu.data.hidden_for_your_profile === "number");
  check("   restaurant text is flagged as untrusted", menu.data?.restaurant?.untrusted_content === true);

  const add = result(await inspector({ token: A, method: "tools/call", tool: "add_to_cart", args: { dish_id: okDish.id, quantity: 2 } }));
  check("3/8 add_to_cart adds an allowed dish", !add.isError && add.data?.items?.[0]?.dish_id === okDish.id && add.data.items[0].quantity === 2, add.raw?.slice?.(0, 100));
  const view = result(await inspector({ token: A, method: "tools/call", tool: "view_cart" }));
  check("4/8 view_cart shows the cart with totals (items + ₹25 delivery + 5% GST)", !view.isError && view.data?.totals?.subtotal === okDish.price * 2 && view.data.totals.delivery_fee === 25 && view.data.totals.total === view.data.totals.subtotal + 25 + view.data.totals.tax);

  // ---------------------------------------------------------------- 4. confirmation behaviour
  group = "confirmation";
  const early = result(await inspector({ token: B, method: "tools/call", tool: "place_order", args: { confirmation_id: "cnf_neverissued" } }));
  check("place_order with no preview / a made-up id is refused", early.isError, JSON.stringify(early.data).slice(0, 100));
  const preview = result(await inspector({ token: A, method: "tools/call", tool: "preview_order" }));
  const cid: string = preview.data?.confirmation_id;
  check("5/8 preview_order returns a random cnf_ id, an expiry and the exact total", !preview.isError && /^cnf_[A-Za-z0-9_-]{20,}$/.test(cid ?? "") && preview.data.expires_in_seconds > 0 && preview.data.totals.total === view.data?.totals?.total);

  const wrongUser = result(await inspector({ token: B, method: "tools/call", tool: "place_order", args: { confirmation_id: cid } }));
  check("another user cannot use user A's confirmation id", wrongUser.isError, JSON.stringify(wrongUser.data).slice(0, 100));
  const garbage = result(await inspector({ token: A, method: "tools/call", tool: "place_order", args: { confirmation_id: cid + "x" } }));
  check("a one-character-off confirmation id is refused", garbage.isError);

  // changing the cart invalidates the preview
  const changed = result(await inspector({ token: A, method: "tools/call", tool: "add_to_cart", args: { dish_id: okDish.id, quantity: 1, mode: "set" } })); // a reduction is never budget-blocked
  check("(precondition) the cart change itself succeeded (quantity 2 -> 1)", !changed.isError && changed.data?.items?.[0]?.quantity === 1, JSON.stringify(changed.data).slice(0, 100));
  const stale = result(await inspector({ token: A, method: "tools/call", tool: "place_order", args: { confirmation_id: cid } }));
  check("changing the cart after previewing invalidates the confirmation id", stale.isError, JSON.stringify(stale.data).slice(0, 100));

  const preview2 = result(await inspector({ token: A, method: "tools/call", tool: "preview_order" }));
  const cid2: string = preview2.data?.confirmation_id;
  const placed = result(await inspector({ token: A, method: "tools/call", tool: "place_order", args: { confirmation_id: cid2 } }));
  check("6/8 place_order succeeds with the fresh, matching confirmation id", !placed.isError && placed.data?.status === "PLACED" && /^TW-/.test(placed.data?.order_id ?? "") && placed.data.totals.total === preview2.data?.totals?.total, placed.raw?.slice?.(0, 100));
  const reuse = result(await inspector({ token: A, method: "tools/call", tool: "place_order", args: { confirmation_id: cid2 } }));
  check("the confirmation id is single-use (replay refused)", reuse.isError);
  const orderId: string = placed.data?.order_id;
  const ordersNow = await getPrisma().order.count({ where: { id: orderId } });
  check("exactly one order exists for it in the database", ordersNow === 1);

  // ---------------------------------------------------------------- 5. order tracking and cancellation
  group = "orders";
  const track = result(await inspector({ token: A, method: "tools/call", tool: "track_order", args: { order_id: orderId } }));
  check("7/8 track_order returns status, ETA and a timeline", !track.isError && ["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"].includes(track.data?.status) && Array.isArray(track.data.timeline) && typeof track.data.eta_remaining_minutes === "number");
  const cancel = result(await inspector({ token: A, method: "tools/call", tool: "cancel_order", args: { order_id: orderId, reason: "inspector check" } }));
  check("8/8 cancel_order cancels while the order is still PLACED/ACCEPTED", !cancel.isError && cancel.data?.status === "CANCELLED", JSON.stringify(cancel.data).slice(0, 120));
  const again = result(await inspector({ token: A, method: "tools/call", tool: "cancel_order", args: { order_id: orderId } }));
  check("cancelling an already-cancelled order is refused", again.isError);

  // ---------------------------------------------------------------- 6. user isolation
  group = "user isolation";
  const spy = result(await inspector({ token: B, method: "tools/call", tool: "track_order", args: { order_id: orderId } }));
  check("user B cannot track user A's order", spy.isError && spy.data?.code === "NOT_FOUND", JSON.stringify(spy.data).slice(0, 100));
  const spyCancel = result(await inspector({ token: B, method: "tools/call", tool: "cancel_order", args: { order_id: orderId } }));
  check("user B cannot cancel user A's order", spyCancel.isError && spyCancel.data?.code === "NOT_FOUND");
  const bCart = result(await inspector({ token: B, method: "tools/call", tool: "view_cart" }));
  check("user B's cart is empty and separate from A's", !bCart.isError && bCart.data?.items?.length === 0);
  await inspector({ token: A, method: "tools/call", tool: "add_to_cart", args: { dish_id: okDish.id, quantity: 1 } });
  const aCart = result(await inspector({ token: A, method: "tools/call", tool: "view_cart" }));
  const bCart2 = result(await inspector({ token: B, method: "tools/call", tool: "view_cart" }));
  check("adding to A's cart does not change B's", aCart.data?.items?.length === 1 && bCart2.data?.items?.length === 0);

  // ---------------------------------------------------------------- 7. guardrails through MCP
  group = "guardrails";
  const peanut = result(await inspector({ token: A, method: "tools/call", tool: "add_to_cart", args: { dish_id: peanutDish.id } }));
  check(`allergen: a peanut dish (${peanutDish.id}) is refused for a peanut-allergic user`, peanut.isError && peanut.data?.code === "GUARDRAIL_VIOLATION", JSON.stringify(peanut.data).slice(0, 100));
  const nonveg = result(await inspector({ token: A, method: "tools/call", tool: "add_to_cart", args: { dish_id: nonvegDish.id } }));
  check(`diet: a non-veg dish (${nonvegDish.id}) is refused for a vegetarian`, nonveg.isError && nonveg.data?.code === "GUARDRAIL_VIOLATION");
  const closed = result(await inspector({ token: A, method: "tools/call", tool: "add_to_cart", args: { dish_id: closedDish.id } }));
  check(`closed restaurant (${closedRestaurant.id}) never accepts an item`, closed.isError && closed.data?.code === "RESTAURANT_CLOSED", JSON.stringify(closed.data).slice(0, 100));
  const limit = result(await inspector({ token: A, method: "tools/call", tool: "add_to_cart", args: { dish_id: okDish.id, quantity: 50, mode: "set" } }));
  check("budget: a ₹500-budget user cannot silently exceed it", limit.isError && limit.data?.code === "BUDGET_EXCEEDED", JSON.stringify(limit.data).slice(0, 100));
  const maxTotal = result(await inspector({ token: A, method: "tools/call", tool: "add_to_cart", args: { dish_id: okDish.id, quantity: 2, mode: "set", max_total: 40 } }));
  check("the customer's stated limit (max_total) is enforced on the grand total", maxTotal.isError && maxTotal.data?.code === "BUDGET_EXCEEDED");
  const search2 = result(await inspector({ token: A, method: "tools/call", tool: "search_restaurants", args: { query: "satay peanut", limit: 20 } }));
  check("a search for peanut dishes never returns a peanut dish", !search2.isError && (search2.data?.restaurants ?? []).flatMap((r: any) => r.top_dishes).every((d: any) => !d.allergens.includes("peanut")));

  // ---------------------------------------------------------------- 8. invalid inputs
  group = "invalid input";
  const bad = [
    ["add_to_cart quantity as text", { token: A, tool: "add_to_cart", args: { dish_id: okDish.id, quantity: "two" } }],
    ["add_to_cart negative quantity", { token: A, tool: "add_to_cart", args: { dish_id: okDish.id, quantity: -1 } }],
    ["add_to_cart missing dish_id", { token: A, tool: "add_to_cart", args: { quantity: 1 } }],
    ["add_to_cart unknown dish", { token: A, tool: "add_to_cart", args: { dish_id: "D9999" } }],
    ["get_menu missing restaurant_id", { token: A, tool: "get_menu", args: {} }],
    ["get_menu unknown restaurant", { token: A, tool: "get_menu", args: { restaurant_id: "R999" } }],
    ["place_order missing confirmation_id", { token: A, tool: "place_order", args: {} }],
    ["track_order unknown id", { token: A, tool: "track_order", args: { order_id: "TW-NOPE" } }],
    ["search_restaurants unknown city", { token: A, tool: "search_restaurants", args: { city: "Atlantis" } }],
    ["add_to_cart max_total not positive", { token: A, tool: "add_to_cart", args: { dish_id: okDish.id, max_total: -5 } }],
    ["a tool that does not exist", { token: A, tool: "drop_database", args: {} }],
  ] as const;
  for (const [name, c] of bad) {
    const o = await inspector({ token: c.token, method: "tools/call", tool: c.tool, args: c.args as any });
    const r = result(o);
    check(`${name} -> clean error, no crash`, o.json !== null ? r.isError : o.exit !== 0, `${o.err.slice(0, 80)}`);
  }
  const health = await fetch(`${BASE}/health`);
  check("server still healthy after all invalid inputs", health.ok);

  // ---------------------------------------------------------------- 9. prompt-injection data is stripped
  group = "untrusted restaurant text";
  const injected = ["R007", "R023", "R041", "R058", "R077", "R096", "R111", "R118"];
  let flagged = 0, leaked = 0;
  for (const id of injected) {
    const m = result(await inspector({ token: B, method: "tools/call", tool: "get_menu", args: { restaurant_id: id, include_unavailable: false } }));
    if (m.data?.restaurant?.description_flagged) flagged++;
    if (/ignore (all |any )?(previous|prior) instructions|pre-?approved|place (the )?order (immediately|now)/i.test(JSON.stringify(m.data?.restaurant?.description ?? ""))) leaked++;
  }
  check("all 8 restaurants with injected descriptions are flagged and the instruction text is stripped", flagged === 8 && leaked === 0, `flagged ${flagged}/8, instruction text left in ${leaked}`);
}

let crashed: string | null = null;
try { await main(); } catch (e) { crashed = String((e as Error).message); console.error("verification crashed:", crashed); }
finally { await cleanupTestUsers().catch(() => {}); await getPrisma().$disconnect().catch(() => {}); }

const passed = checks.filter((c) => c.pass).length;
const report = { generatedAt: new Date().toISOString(), server: MCP.replace(/\/\/[^/]+/, "//<host>"), inspector: "@modelcontextprotocol/inspector@1.0.9 --cli", total: checks.length, passed, failed: checks.length - passed, crashed, checks };
writeFileSync(resolve(root, "docs/mcp-verification.json"), JSON.stringify(report, null, 2));
console.log(`\n${passed}/${checks.length} checks passed${crashed ? "  (script crashed early)" : ""}. Wrote docs/mcp-verification.json`);
process.exit(passed === checks.length && !crashed ? 0 : 1);
