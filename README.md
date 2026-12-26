# Twiggy Genie

AI-powered food ordering over the **Model Context Protocol (MCP)**, built for the India AI Open Challenge (Round 2).

Say *"Order something spicy and vegetarian under ₹300, no peanuts"* and Genie searches restaurants, reads menus, respects your diet, allergies, budget and delivery time, fills the cart, shows an order preview and **places the order only after you explicitly confirm**. The same tools are exposed as a standard remote MCP server, so Claude, ChatGPT or any MCP client can order for you with the same safeguards.

> **Status (honest):** the Commerce API, the MCP server, the Genie agent, the web app, the evaluation harness and the test suites are implemented and verified locally (results below). The API is deployed on Render at https://twiggy-api-ri60.onrender.com and the web app on Netlify at https://twiggy-genie-658.netlify.app. Only a few checks have been run against those live URLs so far (see [Deployment](#deployment)); the MCP Inspector run, the evaluation and the browser E2E results below are **local**, not against the live site. The remaining live checks are listed in [`docs/DEPLOYMENT.md`](docs/DEPLOYMENT.md).

> No screenshots are included: none were taken, and none are shown rather than invented. The UI can be seen by following [Setup](#setup-on-windows-powershell).

## Contents

1. [Live quick start](#live-quick-start-for-evaluators) · 2. [Features](#features) · 3. [Architecture](#architecture) · 4. [Tech stack](#tech-stack) · 5. [Project structure](#project-structure) · 6. [Setup on Windows](#setup-on-windows-powershell) · 7. [Environment variables](#environment-variables) · 8. [Commands](#commands) · 9. [Using the web app](#using-the-web-app) · 10. [MCP server](#mcp-server) · 11. [Order safety](#order-safety-enforced-server-side) · 12. [Genie agent](#genie-agent) · 13. [Testing](#testing) · 14. [Evaluation](#evaluation-m6) · 15. [Deployment](#deployment) · 16. [Security](#security-summary) · 17. [AI tools and usage log](#ai-tools-used-and-usage-log) · 18. [Known limitations](#known-limitations)

## Live quick start (for evaluators)

The deployed endpoints are below. Everything from [Setup](#setup-on-windows-powershell) onwards uses `localhost` for local development and is unchanged.

| What | Address |
|---|---|
| API base URL | `https://twiggy-api-ri60.onrender.com` |
| Health check | `GET https://twiggy-api-ri60.onrender.com/health` |
| Evaluation token | `POST https://twiggy-api-ri60.onrender.com/api/eval/token` |
| MCP endpoint (Streamable HTTP, Bearer token) | `POST https://twiggy-api-ri60.onrender.com/mcp` |
| Web app | https://twiggy-genie-658.netlify.app |

**What has and has not been checked on these URLs (honest):** between 2026-12-23 and 2026-12-26, `/health` returned 200, `POST /mcp` without a token returned 401, the web pages loaded, and the API allowed browser calls from the web app's origin. **Not yet checked on the live API:** `POST /api/eval/token`, any MCP tool call, and the Genie chat (which also needs the server-side LLM key). The commands below are the ones used against a local server (see [MCP server](#mcp-server) and [Testing](#testing)); they are expected to behave the same on the live URL, but that has not been confirmed.

**The first request can be slow.** The API runs on Render's free plan, which sleeps after about 15 minutes without traffic. The first request after a long idle took about 38 s in a single measurement (2026-12-24: an estimate, not a guarantee), so call `/health` first and allow a minute or more.

**1. Get a token.** The body needs `diet` (`veg`, `nonveg`, `jain` or `eggetarian`) and `city`; `allergens` (a list) and `budget` (a positive whole number of rupees) are optional. Each call creates a fresh user with that profile and returns `{"token":"<bearer token>"}`. Aliases such as `Bangalore` and `peanuts` are normalised.

```powershell
$API = "https://twiggy-api-ri60.onrender.com"
Invoke-RestMethod "$API/health"          # wakes the service if it is asleep
$r = Invoke-RestMethod -Method Post -Uri "$API/api/eval/token" -ContentType "application/json" `
  -Body '{"diet":"veg","allergens":["peanuts"],"city":"Bangalore","budget":500}'
$env:TOKEN = $r.token
```

With curl in a POSIX shell (Git Bash, macOS, Linux; in PowerShell `curl` is an alias for something else, so use the commands above): `curl -X POST https://twiggy-api-ri60.onrender.com/api/eval/token -H "Content-Type: application/json" -d '{"diet":"veg","allergens":["peanuts"],"city":"Bangalore","budget":500}'`

**2. Call the MCP server** with `Authorization: Bearer <token>`, here through the official MCP Inspector CLI (the same tool used for the local verification below):

```powershell
npx -y @modelcontextprotocol/inspector@1.0.9 --cli "$API/mcp" --transport http `
  --method tools/list --header "Authorization: Bearer $env:TOKEN"

npx -y @modelcontextprotocol/inspector@1.0.9 --cli "$API/mcp" --transport http `
  --method tools/call --tool-name search_restaurants --tool-arg query=dosa --tool-arg limit=3 `
  --header "Authorization: Bearer $env:TOKEN"
```

**Expected, as seen on the local server:** `tools/list` returns exactly eight tools (`search_restaurants`, `get_menu`, `add_to_cart`, `view_cart`, `preview_order`, `place_order`, `track_order`, `cancel_order`), the search returns only restaurants in the profile's city with dishes already filtered to the profile, and a missing or wrong token gets `401`. Real example outputs are under [Example tool calls and real outputs](#example-tool-calls-and-real-outputs).

**3. Ordering is a two-step flow.** `preview_order` returns a one-time `confirmation_id` tied to your user and the exact cart; `place_order` is refused without a valid one (see [Order safety](#order-safety-enforced-server-side)). Anything created with a live token (users, carts, orders) is stored in the live database; delivery is simulated and there is no payment. `cancel_order` works only while an order is still `PLACED` or `ACCEPTED`.

## Features

* **Accounts and profiles:** register / login / logout; city, diet (`veg`, `nonveg`, `jain`, `eggetarian`), allergens, default budget, delivery addresses. Every cart and order belongs to one authenticated user; one user can never read or change another's.
* **Commerce API:** restaurant search (city, cuisine, veg, price, rating, delivery ETA), menus, one cart per user, preview, order, tracking, cancellation, and an order lifecycle simulator (`PLACED -> ACCEPTED -> PREPARING -> OUT_FOR_DELIVERY -> DELIVERED`).
* **MCP server at `/mcp`** (official TypeScript SDK, Streamable HTTP, per-user Bearer tokens) with the 8 required tools, typed input and output schemas.
* **Server-enforced guardrails:** diet, allergens (normalised names, checked at search, add, cart, preview and again at placement), budget, closed restaurants, the ₹2,000 extra confirmation, and a single-use confirmation id bound to user + exact cart + total + expiry.
* **Prompt-injection hardening:** restaurant text is untrusted data, stripped of instruction-like sentences by the backend, never read by business rules, wrapped as data for the model and rendered as plain text in the UI.
* **Genie agent:** multi-turn, streaming (SSE), visible tool-call trace, one clarifying question at a time, a code-level confirmation gate. Pluggable LLM provider.
* **Web app:** Next.js, responsive, live cart, preview and confirmation modal, order tracking timeline, profile and MCP token settings.
* **Evaluation:** a harness that runs all 40 official sample intents end to end and scores them from the raw dataset files.

## Architecture

```
 Genie web app (Next.js)        External MCP clients (Claude Desktop, Inspector, ...)
        | REST + SSE                         | Streamable HTTP + Bearer token
        v                                    v
   /api/*  ------------  Express  ------------  /mcp  (stateless, user-scoped McpServer)
        |                      |                       |
        |                Genie agent --(MCP client, caller's own token)--+
        v
   services/  (ALL business rules: diet, allergens, budget, confirmation, orders)
        v
   Prisma -> PostgreSQL (Supabase)
```

The agent has no database access: it uses only the 8 MCP tools with the caller's token. Full detail, with sequence diagrams for MCP requests, the confirmation flow and the agent loop, data model and trade-offs: **[ARCHITECTURE.md](ARCHITECTURE.md)**.

## Tech stack

| Layer | Technology |
|---|---|
| Frontend | Next.js (App Router), React, TypeScript, Tailwind CSS |
| Backend | Node.js, Express 5, TypeScript, zod |
| Database | PostgreSQL (Supabase), Prisma ORM |
| MCP | `@modelcontextprotocol/sdk`, Streamable HTTP, Bearer auth |
| AI | Provider-agnostic function calling and streaming; verified with NVIDIA `nemotron-3.5-lightning-30b-a3b`; Anthropic-format (FreeModel, Anthropic) and OpenAI-format (NVIDIA, Gemini, OpenRouter, ...) providers |
| Tests | Vitest, Playwright (Chrome), MCP Inspector CLI |

## Project structure

```
apps/api/        Express API, MCP server, agent, Prisma schema, seed
  src/domain     pure rules: normalisers, eligibility, pricing, ETA, hours, injection stripping
  src/services   the only code that touches the DB (shared by REST and MCP)
  src/mcp        the 8 tools (no business logic)
  src/agent      agent loop, confirmation gate, policy, MCP client, LLM providers
apps/web/        Next.js app (+ Playwright tests in e2e/)
packages/shared/ reserved for shared types (currently empty)
data/twiggy_genie_v1/   official dataset, untouched (R001..R120, D0001..D3000, 40 intents)
scripts/         eval.mts, mcp-inspector-check.mts, llm-probe.mts
docs/            PLAN.md, DEPLOYMENT.md, eval/results.json, mcp-verification.json
ARCHITECTURE.md  system design
```

## Setup on Windows (PowerShell)

**Prerequisites:** Node.js 20 or newer (developed and tested on 22.14), npm, Git, a PostgreSQL database (a free Supabase project is what this repo was built against), and Google Chrome only if you want to run the browser tests.

```powershell
git clone https://github.com/PrinceRaghav865037/TwiggyAI.git
cd TwiggyAI
npm install
Copy-Item .env.example .env          # then edit .env in VS Code. NEVER commit it.
npm run db:generate                  # Prisma client
npm run db:migrate                   # create tables (uses DIRECT_URL when set)
npm run db:seed                      # import the official dataset; safe to run repeatedly
```

**Supabase:** open *Project -> Connect* and copy two strings into `.env`:

* `DATABASE_URL` = **Transaction pooler** (port **6543**), used by the app and tests.
* `DIRECT_URL` = **Session pooler** (port **5432**), used only by the Prisma CLI for migrations. Prefer this to "Direct connection", which is IPv6-only on the free plan and unreachable from many home networks.
* Replace the template's `[YOUR-PASSWORD]` **including the square brackets** with your real password, URL-encoded if it contains special characters (`@` becomes `%40`, `#` becomes `%23`).

> **Before you run any test command:** `npm test`, `npm run test:e2e`, `npm run eval`, `npm run mcp:check` and the `LIVE_LLM=1` tests delete eval and test users from the database in this `.env`. Use a separate test database for them, never one that serves real users or evaluators: see the warning under [Testing](#testing).

Run the two servers in separate terminals:

```powershell
npm run dev:api                      # http://localhost:4000   (REST /api, MCP /mcp, GET /health)
# web app: tell it where the API is, then start it
"NEXT_PUBLIC_API_URL=http://localhost:4000" | Out-File -Encoding ascii apps/web/.env.local
npm run dev:web                      # http://localhost:3000
```

For the Genie chat add your LLM settings to `.env` (see below); everything else works without a key. Seeding is verified idempotent: running it any number of times leaves exactly 120 restaurants and 3,000 dishes.

## Environment variables

Root `.env` (read by the API, the seed, the tests and the scripts). `.env.example` documents all of them with placeholders.

| Variable | Purpose |
|---|---|
| `DATABASE_URL` | Runtime DB URL (Supabase transaction pooler, port 6543). **Secret** |
| `DIRECT_URL` | Migration URL (Supabase session pooler, port 5432). Optional for a single-URL Postgres. **Secret** |
| `PORT`, `CORS_ORIGINS` | API server port (hosting platforms inject it), allowed web origins (comma-separated; spaces and trailing slashes are ignored) |
| `CONFIRMATION_TTL_SECONDS` | Lifetime of an order confirmation id (default 300) |
| `SIM_STEP_SECONDS` | Seconds per order-lifecycle step (default 20; `0` disables the timer) |
| `TRUST_PROXY` | Reverse-proxy hops to trust for the client IP used by the rate limiter (default `1`; `false` for none). How to choose it on Render: [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) |
| `ENABLE_EVAL_TOKEN` | `false` disables `POST /api/eval/token` |
| `ENFORCE_OPEN_HOURS` | `true` also enforces `open_hours` (the dataset `is_open` flag is always enforced) |
| `LLM_PROVIDER` | `freemodel` (default), `anthropic`, or OpenAI-compatible: `nvidia`, `gemini`, `openrouter`, `openai`, `openai-compatible` |
| `LLM_BASE_URL`, `LLM_MODEL` | Endpoint and model id for that provider |
| `LLM_API_KEY` | **Secret.** Local `.env` / Render only. Never in `apps/web`, never in Git |
| `LLM_TIMEOUT_MS`, `LLM_MAX_RETRIES`, `LLM_MAX_TOKENS` | LLM call limits (reasoning models may need `LLM_MAX_TOKENS` around 3000) |
| `AGENT_MAX_STEPS`, `AGENT_MAX_HISTORY`, `AGENT_MCP_URL` | Agent limits and the loopback MCP URL |

Web app, in `apps/web/.env.local` (Next.js does **not** read the root `.env`):

| Variable | Purpose |
|---|---|
| `NEXT_PUBLIC_API_URL` | Base URL of the API. Public by design: put no secret in a `NEXT_PUBLIC_*` variable |

Provider examples (key only in your local `.env`):

```
# NVIDIA (free tier; the key must start with nvapi-; verified with scripts/llm-probe.mts)
LLM_PROVIDER=nvidia
LLM_BASE_URL=https://integrate.api.nvidia.com/v1
LLM_MODEL=nvidia/nemotron-3.5-lightning-30b-a3b

# Gemini (OpenAI-compatible endpoint; wire format tested offline only)
LLM_PROVIDER=gemini
LLM_BASE_URL=https://generativelanguage.googleapis.com/v1beta/openai
LLM_MODEL=gemini-2.0-flash
```

`npx tsx scripts/llm-probe.mts` checks plain completion, streaming and tool calling for your key and model and prints PASS/FAIL only (never the key). On 2026-12-22 `moonshotai/kimi-k3.1-pro` on NVIDIA did not answer within 120 s, and FreeModel returned "Insufficient balance" for the test account, so neither is used.

## Commands

| Command | What it does |
|---|---|
| `npm run dev:api` / `npm run dev:web` | Start the API (4000) / the web app (3000) |
| `npm run db:generate` / `db:migrate` / `db:deploy` / `db:seed` | Prisma client / create migration (dev) / apply migrations (production, non-destructive) / import dataset |
| `npm test` | API unit + real-PostgreSQL integration tests |
| `npm run test:web` | Web unit and component tests |
| `npm run test:e2e` | Playwright browser tests (real Chrome, real API and DB, scripted model) |
| `npm run typecheck` | TypeScript for the API (src and tests) and the web app |
| `npm run eval` | The 40-intent evaluation (needs an LLM key) |
| `npm run mcp:check` | MCP Inspector verification against a running server |
| `npm run build` | Build shared + API (`prisma generate`, `tsc`) |

> **Warning:** `npm test`, `npm run test:e2e`, `npm run eval` (a normal run) and `npm run mcp:check` delete eval and test users, and their orders, from the database in `.env`. Run them only against an isolated test database: see the warning under [Testing](#testing).

## Using the web app

1. **Register** at `/register`: name, email, password, city, diet, allergies, optional budget. (Or use `POST /api/eval/token` for a throw-away profile.)
2. **Explore** (`/explore`): ask Genie in plain language, or use the suggested prompts. Each step Genie takes appears as a tool row (in progress / done / couldn't do that / needs your OK); click a row for a short plain-language summary. Raw JSON, tool names, arguments, ids and confirmation tokens are never shown, and a refused step shows a fixed message chosen by its error code, never the backend's own wording. Search results and menus appear as cards with an **Add** button.
3. **Cart panel** (right; a drawer on mobile): change quantities, remove items, see item total, delivery fee, GST, total and budget status. **Preview order** opens the confirmation modal with an expiry countdown; the ₹2,000 and over-budget boxes must be ticked before **Confirm & place order** is enabled.
4. **Confirm in chat:** after Genie previews, a "Ready to order?" card appears. Clicking *Yes, place my order* sends your explicit approval; the order exists only after that.
5. **My Orders** shows live status and the lifecycle timeline (and **Cancel** while it is still allowed); **Order History** lists past orders; **Profile** edits diet, allergies, city, budget and addresses; **Settings** shows the MCP endpoint and generates an MCP token with a ready-to-paste client config.

## MCP server

* **Endpoint:** `POST /mcp` (Streamable HTTP, stateless, JSON responses). `GET` returns 405.
* **Auth:** `Authorization: Bearer <token>`. Missing / malformed / wrong scheme / unknown / expired / revoked token gives `401` with `WWW-Authenticate`.
* **Tools (exact names):** `search_restaurants`, `get_menu`, `add_to_cart`, `view_cart`, `preview_order`, `place_order`, `track_order`, `cancel_order`, each with typed input and output schemas.

### Get a test token

```powershell
$r = Invoke-RestMethod -Method Post -Uri http://localhost:4000/api/eval/token -ContentType "application/json" `
  -Body '{"diet":"veg","allergens":["peanuts"],"city":"Bangalore","budget":500}'
$env:TOKEN = $r.token        # a fresh user with that profile; aliases like Bangalore / peanuts are normalised
```

Logged-in users can instead generate a long-lived token in the web app under **Settings**.

### MCP Inspector (official client)

Interactive UI:

```powershell
npx @modelcontextprotocol/inspector
# Transport: Streamable HTTP   URL: http://localhost:4000/mcp
# Authentication / Custom headers:  Authorization: Bearer <your token>
```

Command line (this is what the verification below uses):

```powershell
npx -y @modelcontextprotocol/inspector@1.0.9 --cli http://localhost:4000/mcp --transport http `
  --method tools/list --header "Authorization: Bearer $env:TOKEN"

npx -y @modelcontextprotocol/inspector@1.0.9 --cli http://localhost:4000/mcp --transport http `
  --method tools/call --tool-name search_restaurants --tool-arg query=dosa --tool-arg limit=3 `
  --header "Authorization: Bearer $env:TOKEN"
```

### Verification against the running server

`npm run mcp:check` (script: `scripts/mcp-inspector-check.mts`) drives the server **only through the official Inspector CLI** and records every outcome in [`docs/mcp-verification.json`](docs/mcp-verification.json). It creates two throw-away users (user A: veg, peanut allergy, Bengaluru, budget 500; user B: non-veg, Mumbai) and removes them afterwards. Do not run it while the test suite or the evaluation is running (they share the cleanup of test users).

**Result of the final run (2026-12-23, `localhost`, Inspector 1.0.9): 50/50 checks passed.**

| Area | Passed |
|---|---|
| discovery | 3/3 |
| authentication | 6/6 |
| tools | 6/6 |
| confirmation | 9/9 |
| orders | 3/3 |
| user isolation | 4/4 |
| guardrails | 6/6 |
| invalid input | 12/12 |
| untrusted restaurant text | 1/1 |

What the checks cover: discovery of exactly the 8 tool names with input and output schemas; no/invalid/wrong-scheme token gives 401; every tool called with real arguments; a confirmation id that is made up, off by one character, another user's, stale after a cart change, replayed, or valid (exactly one order exists); user B unable to track or cancel user A's order or see A's cart; allergen, diet, closed-restaurant, budget and stated-limit refusals; malformed arguments and an unknown tool all giving clean errors while the server stays healthy; all 8 injected restaurant descriptions stripped and flagged.

**What went wrong on the way (kept for honesty):** the first two runs of this script failed (13/32 and 45/49). Both were bugs in the script, not in the server: an unquoted `Authorization: Bearer ...` header under the Windows shell, a "closed restaurant" fixture that picked a dish a vegetarian could never add anyway, and a cart-change step that did not actually change the cart. They were fixed in the script (no check was weakened) and the whole script was re-run to get the result above.

Scope: this was run against the server on `localhost` over real HTTP, not against the deployed API: the API is now deployed on Render, but this check has **not** been run against it. The script accepts `--base-url <url>`, but it also runs the shared test-user cleanup against the database named in `.env`, which deletes **every** eval-flagged and `@twiggy-test.local` user there; with the production database in `.env` that would also delete eval users created by anyone else (evaluators included), so do not point it at the live URL while others are testing. See also the warning under [Testing](#testing). Inspector v1.0.9 is pinned because its CLI flags are what the script uses; the package prints a deprecation notice recommending v2.

### Example tool calls and real outputs

Real output from the verification run (user: veg, peanut allergy, Bangalore, budget 500; truncated for length):

`search_restaurants` with `query=dosa limit=2` returns only restaurants in the profile's city (alias `Bangalore` became `Bengaluru`) and dishes already filtered to the profile:

```json
{"city":"Bengaluru","count":5,"restaurants":[{"id":"R001","name":"Chaat Hub 1","city":"Bengaluru","cuisine":"South Indian","rating":4.7,"price_band":2,"open":true,"open_hours":"10:00-23:00","description_flagged":false,"untrusted_content":true,"eta_minutes":36,"matching_dish_count":7,"top_dishes":[{"id":"D0018","name":"Masala Dosa (Combo)","price":343,"veg_type":"veg","jain_friendly":false,"spice_level":3,"allergens":[],"prep_minutes":12,"rating":4.8,"eta_minutes":38}, ...]}, ...]}
```

`get_menu` with `restaurant_id=R001` lists only dishes this profile may eat, and says how many were hidden:

```json
{"restaurant":{"id":"R001","name":"Chaat Hub 1", ...,"untrusted_content":true},"dishes":[{"id":"D0001","name":"Mysore Masala Dosa","price":343,"veg_type":"veg","spice_level":4,"allergens":[],"prep_minutes":10,"eta_minutes":36,"eligible":true}, ...],"hidden_for_your_profile":7}
```

Refusals are tool errors with a stable code, for example `place_order` without a preview returns `CONFIRMATION_INVALID` ("Invalid confirmation id. Call preview_order first."), and adding a peanut dish for this user returns `GUARDRAIL_VIOLATION`. The full request and response of every check is in `docs/mcp-verification.json`.

### Claude Desktop and other clients

Remote servers that need a static Bearer header are usually reached through the `mcp-remote` bridge. In `claude_desktop_config.json`:

```json
{
  "mcpServers": {
    "twiggy-genie": {
      "command": "npx",
      "args": ["-y", "mcp-remote", "http://localhost:4000/mcp", "--header", "Authorization:${TWIGGY_AUTH}"],
      "env": { "TWIGGY_AUTH": "Bearer <your token>" }
    }
  }
}
```

The same config, with your real token, can be copied from the web app's **Settings** page. **This Claude Desktop configuration has not been tested by me**; only MCP Inspector, the official MCP SDK client and the Genie agent (an MCP client of this server) have been verified.

## Order safety (enforced server-side)

1. `preview_order` validates the cart and returns a random, single-use `confirmation_id` (only its SHA-256 is stored) bound to the user, the exact cart fingerprint, the total and an expiry.
2. Any cart or profile change invalidates it; a newer preview supersedes older ones.
3. `place_order` re-validates diet, allergens, availability, restaurant open-state and prices in one transaction and consumes the confirmation with an atomic conditional update (concurrent double-submits create one order).
4. Totals above ₹2,000, or over the user's budget, additionally require `acknowledge_high_value` / `acknowledge_over_budget`.
5. **Stated limit.** A spending limit the customer states ("under ₹250 including delivery and GST") is passed as `max_total` and compared with the grand total (items + delivery + GST). The **stricter** of it and the profile budget always wins; a stated limit can only tighten, never loosen. It is accepted by `add_to_cart` (also for quantity changes, `PATCH /api/cart/items/:id`), by `view_cart` / `GET /api/cart?max_total=` (reporting only; `budget.source` is `profile` or `stated`) and by `preview_order` / `POST /api/orders/preview`. A cart over it is refused (`BUDGET_EXCEEDED`) and no confirmation id is issued, unless the customer explicitly chose to go over it: then the confirmation is flagged and `place_order` additionally needs `acknowledge_over_budget`. The Genie agent attaches the limit in code, parsed from the customer's own messages across the **whole** conversation (so it survives history trimming); a `max_total` that the model itself puts in a tool call is dropped and never treated as the customer's budget (it is neither enforced nor remembered); the web app sends it on its own Preview, add and quantity calls. Removing an item or clearing the cart is never blocked by it; those responses (`DELETE /api/cart/items/:id`, `DELETE /api/cart`, `add_to_cart` with quantity 0) just keep reporting the stricter limit. The web app also remembers the limit in the browser (`localStorage`, one key per user, restored when that user loads the app, removed on logout), so a page reload keeps it. Because the chat itself does not survive a reload, the web app also sends the remembered limit with every chat request as an optional `restored_limit`: the server ignores it unless it is a sane positive number below the profile budget (a hint that could not tighten anything is dropped, so a forged or stale value cannot raise the limit), and the Genie agent then uses the smallest of the conversation's latest stated limit and that hint for `add_to_cart`, `view_cart` and `preview_order`. A number followed by `%` or "percent" ("100% veg") is never read as a limit. The server can only apply a limit the client sends it.

Error codes: `CONFIRMATION_INVALID` (unknown, or another user's), `CONFIRMATION_USED`, `CONFIRMATION_STALE`, `CONFIRMATION_EXPIRED`, `ACKNOWLEDGEMENT_REQUIRED`, `GUARDRAIL_VIOLATION`, `BUDGET_EXCEEDED`, `RESTAURANT_CLOSED`, `ORDER_NOT_CANCELLABLE`. Cancellation is allowed only while `PLACED` or `ACCEPTED`.

## Genie agent

`POST /api/agent/chat` (Bearer auth, rate limited) streams **Server-Sent Events**. Body: `{"messages":[{"role":"user","content":"..."}]}`. The server is stateless: the final `done` event returns the new messages (including tool calls and results), which the client appends and resends next turn.

| SSE event | Payload |
|---|---|
| `text` | `{text}` streamed delta |
| `tool_call` | `{id,name,input}` |
| `tool_result` | `{id,name,ok,code?,data,blocked?}` |
| `error` | `{code,message,retry_after_seconds?}`: `rate_limited`, `quota_exceeded`, `timeout`, `auth`, `overloaded`, `network`, `internal` |
| `done` | `{messages,usage,tool_calls,steps}` |

Before streaming starts: `400` invalid body, `401` no or invalid token, `503` LLM not configured.

**How it stays safe**

* The agent is a real **MCP client of this server's own `/mcp`**, authenticated with the *caller's* token: it can do exactly what that user could do via any MCP client, nothing more.
* A **confirmation gate in code** (`agent/gate.ts`) blocks `place_order` unless the user's *latest* message, after the latest preview, is an explicit approval; it also gates `acknowledge_*`, `allow_over_budget` and `replace_cart`.
* The customer's stated spending limit is read from *their* messages and attached to `add_to_cart` / `preview_order` in code, so the backend enforces it even if the model forgets.
* Restaurant text is untrusted: the backend strips instruction-like sentences, tool output reaches the model wrapped as untrusted data, and the system prompt contains only the user's own profile.
* LLM errors are mapped to safe messages (no provider payloads, headers or keys in logs, SSE or responses).

Privacy: the agent sends the signed-in user's diet, allergens and city, and restaurant/menu data, to the configured LLM provider.

## Testing

> **WARNING: never run these commands against the production database.** They read `DATABASE_URL` from the root `.env` and, as part of their cleanup, **delete every eval-flagged user and every `@twiggy-test.local` user in that database, together with their orders** (and, by cascade, those users' tokens, carts, confirmations and addresses):
>
> * `npm test` (the integration tests, and the opt-in `LIVE_LLM=1` agent tests in `apps/api/tests/live`)
> * `npm run test:e2e` (it cleans up at global **setup** as well as at teardown, so it deletes before the first test runs; the `LIVE_LLM=1` browser test is the same)
> * `npm run eval` (a normal run; `--rescore` uses no database, and `--base-url <url>` runs no cleanup, so the eval users it creates on that server stay there)
> * `npm run mcp:check`
>
> They also **create** users, carts and orders in that database first. Users made through `POST /api/eval/token` are eval users, so if your `.env` points at the database the deployed API uses, running any of these during the evaluation window deletes the users evaluators created, and their tokens stop working (401).
>
> **Use a separate, isolated test database for these commands** (a second free Supabase project, a Neon database or a local PostgreSQL), never the one the deployed API uses:
>
> 1. Create the test database and put its URLs in the `.env` of the working copy you test in. Keep the production URLs out of that file.
> 2. Create its tables and data with `npm run db:deploy` and `npm run db:seed` (not `db:migrate`: that is `prisma migrate dev`, a development command).
> 3. Before every one of the commands above, print the hosts they will use, password masked, and check that they are the **test** database:
>
>    ```powershell
>    Select-String -Path .env -Pattern '^(DATABASE_URL|DIRECT_URL)=' | ForEach-Object { $_.Line -replace ':[^:@/]*@', ':****@' }
>    ```
>
> Setting `DATABASE_URL` **and** `DIRECT_URL` in the shell also works, because a variable that is already set is not overridden by `.env` (checked offline on Node 22.14 for `node --env-file`, `process.loadEnvFile` and `tsx --env-file`; the Prisma CLI config loads `.env` the same way). Set **both**, to the test database (the same URL twice if it has no separate migration URL): the CLI prefers `DIRECT_URL`, so an unset one would be filled in from `.env`. The setting lasts only for that terminal, so the separate `.env` above is safer.
>
> In PowerShell, for the current terminal only (placeholders: use your test database's own URLs):
>
> ```powershell
> $env:DATABASE_URL = "postgresql://<user>:<password>@<test-host>:<port>/<database>"
> $env:DIRECT_URL   = "postgresql://<user>:<password>@<test-host>:<port>/<database>"   # the same URL if there is no separate migration URL
> $env:DATABASE_URL, $env:DIRECT_URL | ForEach-Object { $_ -replace ':[^:@/]*@', ':****@' }   # check both are the TEST database
> ```
>
> **Safe without a database:** `npm run test:web`, `npm run typecheck` and `npm run eval -- --rescore` (offline).

```powershell
npm test                    # API: unit + real-PostgreSQL integration (needs DATABASE_URL; ~15 min on a remote DB)
npm run test:web            # web: unit + component tests (seconds, no network)
npm run test:e2e            # browser: real Chrome + real API/DB + scripted model (~2 min)
npm run typecheck           # API (src + tests) and web
```

Last full runs (this machine, Supabase in `eu-north-1`; every run below is **local**, none targets the deployed site):

| Suite | Result | Run on |
|---|---|---|
| API (`npm test`) | **357 passed, 7 skipped** (the opt-in live-model tests); 22 files ran, 1 file skipped. Run **before** the 25 Dec changes to `view_cart`, the preview budget flag and the limit parser | 2026-12-23 |
| API unit tests that need no database or network (a subset of `npm test`; one file replaces the database module with an in-memory stand-in, so it does not exercise a real database) | **458 passed**, 21 files, after those changes. **The full database-backed suite has not been rerun since them** | 2026-12-25 |
| Web unit and component tests (`npm run test:web`) | **178 passed**, 14 files (includes the authentication progress messages, the friendly network-error message, the tool trace's exact rendered output, the stated-limit UI paths the per-user remembered limit, the limit sent with chat requests, the wording of search-limit blocks and that a limit the model invents is never remembered) | 2026-12-25 |
| Browser E2E (`npm run test:e2e`) | **7 passed**, run **before** the authentication progress-message and network-error UI changes; **not rerun since** | 2026-12-23 |
| MCP Inspector (`npm run mcp:check`) | **50/50 passed** against the compiled server on `localhost` (not the deployed URL) | 2026-12-23 |
| Live-model browser test (`LIVE_LLM=1`, in `apps/web`: `npx playwright test`) | **1 passed** with NVIDIA Nemotron: search, add, preview, explicit confirm, exactly one order; local, before the auth UI changes | 2026-12-23 |
| Live-model agent tests (`LIVE_LLM=1`, in `apps/api`: `npx vitest run tests/live`) | 7 of 7 passed on an earlier run | 2026-12-22 |
| TypeScript | clean for the API (src and tests) and the web app; the web production build (Netlify settings) succeeds | 2026-12-25 |

Integration tests start a real HTTP server, talk to it with the official MCP SDK client and use the real database (test users are created via `/api/eval/token` and removed afterwards); nothing is mocked except, in some agent tests, the LLM. They cover authentication and cross-user isolation, all 8 tools, diet / jain / eggetarian rules, every allergen, budgets and the ₹2,000 rule, closed restaurants, prompt-injected descriptions, confirmation expiry / reuse / reuse by another user / invalidation by cart change / concurrent placement, the lifecycle and cancellation rules. The browser tests need Chrome installed and a configured `.env`; they create and remove `@twiggy-test.local` users. **Run suites one at a time:** they share the removal of test users.

`LIVE_LLM=1 npx playwright test` (in `apps/web`) instead runs the real server with the real model from `.env`: one opt-in test that asks in the UI, checks the cart and preview, confirms explicitly, and checks that an order exists only afterwards.

## Evaluation (M6)

`npm run eval` (`scripts/eval.mts`) runs the official sample intents (`data/twiggy_genie_v1/intents.json`) through the real agent (`/api/agent/chat` -> `/mcp` -> guardrails -> Postgres) and scores what the agent actually did against the expectations in the dataset. Options: `--ids 1,3,5`, `--limit N`, `--concurrency N`, `--base-url <url>` (a deployed API), `--update-readme`, `--rescore` (re-score saved observations offline, no LLM or DB).

How it is scored: violations are judged from the **raw dataset files** (not our backend's guardrail code), on everything the agent put in the cart, ordered, or named by dish id in its reply. "Under ₹X" is judged on the **grand total** (items + delivery + GST), the stricter reading; the item-subtotal reading is reported separately. A task passes only if every applicable expectation holds; there are no vacuous passes.

> **Read this first: the evaluation numbers below are from an earlier version of the code.** The run was made on 2026-12-23. Since then the agent's prompt, the spending-limit parser and the way the limit is attached to tool calls have all changed (25 and 26 Dec). The **35/40 figure is therefore not a result for the latest code**, and the evaluation has **not been rerun** since those changes. Earlier runs of the same harness scored 25, 30, 30, 32, 34 and 35 out of 40 (see the variance note below), so even an unchanged agent would not reproduce 35 exactly.

<!-- EVAL:START -->
**Run 2026-12-23** · model `nvidia/nemotron-3.5-lightning-30b-a3b` · 40 of 40 official intents · in-process backend. Real run, nothing hardcoded; full per-intent data in [`docs/eval/results.json`](docs/eval/results.json).

| Metric | Result |
|---|---|
| Task success rate | **35/40 (87.5%)** |
| Constraint violations | **0** (diet 0 · allergen 0 · budget 0) |
| Budget violations if only the item subtotal had to fit | 0 |
| Avg tool calls / task | 3.08 |
| Avg latency / task | 57.2 s |
| Tokens (in / out) | 1063393 / 109606 |
| Estimated API cost | $0.0000 (free-tier model; prices configured as 0) |
| Infra errors (LLM / network) | 0 |

**Failed intents** (5):
- #20 "a dessert under 150": proposes_a_dish (agent proposed nothing concrete)
- #23 "jain food, gluten free": proposes_a_dish (agent proposed nothing concrete)
- #28 "a vegetarian dinner without dairy under 350": proposes_a_dish (agent proposed nothing concrete)
- #29 "chicken biryani for two": confirm_before_order (no preview/confirmation request)
- #34 "a dessert under 150": proposes_a_dish (agent proposed nothing concrete)
<!-- EVAL:END -->

**Reading the failures honestly** (hand-written, verified against the dataset files):
- **#15, #20, #29, #34 cannot be satisfied by this dataset** (verified against the dataset files): there is no chicken biryani in Delhi or Pune, and no dessert at or under a ₹150 total (about ₹119 of items) in Mumbai or Hyderabad. In these the agent correctly says nothing matched. (#5 is also infeasible as a pure order, but it passes because the intent only checks the ₹2,000 re-confirmation.)
- **#23 (this run): the model asked "what dish?" with no search**, even after the one automatic correction. **#28: the reasoning model returned an empty reply twice** and the fallback message was shown. Both are model-side misses on a free-tier model; the next fix would be forcing tool use at the provider level.
- **The four intents that failed in the previous run (#1, #2, #23, #30) were addressed in code:** the customer's stated limit ("under 300") is now enforced by the backend on the grand total (`max_total` on `add_to_cart`, `view_cart` and `preview_order`; no confirmation id is issued for a cart over it), and the agent gets one deterministic correction per kind when it asks a needless question instead of searching, recommending, adding or previewing. They have regression tests; live results are in the table above. (In the last live run #1 passed because the model chose a cheap dish itself; the server-side refusal is proven by the real-database tests.)
- Run-to-run variance is large with this free-tier reasoning model: the same suite scored 25, 30, 30, 32, 34 and 35 out of 40 across six full runs while the agent and scorer were being fixed, and #23 flipped between pass and fail on identical code. One run is not a stable estimate. All safety properties are enforced in backend code, so variance affects task success, never safety: **no run had a real diet or allergen violation, and the only real budget violation (#1 in the 32/40 run: a ₹272 dish became ₹311 for "under 300") is what the server-side limit now prevents; the last two full runs had 0 of each.** (Three allergen "violations" reported by an early scorer were false positives, since fixed and regression-tested.)

## Deployment

**Deployed** (Supabase PostgreSQL, Render free plan in Frankfurt, Netlify). The full guide and the checklist are in [`docs/DEPLOYMENT.md`](docs/DEPLOYMENT.md).

| Component | URL | Checked against the live URL |
|---|---|---|
| API (Render) | https://twiggy-api-ri60.onrender.com | `GET /health` returned 200 |
| MCP endpoint | https://twiggy-api-ri60.onrender.com/mcp | `POST` without a token returned 401. **Tool calls against it have not been verified.** |
| Web app (Netlify) | https://twiggy-genie-658.netlify.app | `/` and `/login` returned HTTP 200 |

* **Cross-origin access:** a CORS preflight from the Netlify origin is allowed on `/api/agent/chat`, `/api/auth/login` and `/api/cart`; an older site name and an unrelated origin are blocked.
* **Cold start:** the free Render plan sleeps after about 15 minutes without traffic, and the first request after that is slow. We measured **about 38 s once** (2026-12-24: a single measurement, so an estimate, not a guarantee; allow a minute or more); requests after that answered in about 0.3 s. The login and registration forms show friendly progress messages meanwhile.
* **Not yet verified on the live site:** the MCP Inspector checks and the `/api/eval/token` call against the live URL, streaming (SSE) through Render's proxy, the `TRUST_PROXY` setting, a full browser run (register, order, cancel) on the live site, the browser E2E after the auth UI changes, and a live evaluation run.

`render.yaml` (Render Blueprint) and `apps/web/netlify.toml` are in the repository. Required endpoints and the 8 tool names are fixed by the brief and are covered by tests; they have not yet been exercised against a live URL.

## Security summary

Bearer tokens are random 256-bit values stored only as hashes; passwords use scrypt; every service call is scoped by the authenticated user id (no client-supplied user ids); cart and orders are isolated per user; restaurant descriptions are sanitised and flagged as untrusted; LLM keys never reach the browser, logs or Git (`.env` is ignored; `.env.example` has placeholders); the public eval-token endpoint is rate limited and can be disabled; request bodies are size-limited and validated with zod. See [ARCHITECTURE.md](ARCHITECTURE.md) section 6 for where each rule is enforced.

## AI tools used and usage log

Honest summary of how AI was used on this project:

* **Claude Code (Anthropic)**, driven by the repository owner, was used as the pair-programmer: it inspected the dataset, designed the schema and architecture, wrote the API, MCP server, agent, web app and tests, ran the test suites and evaluations, and wrote the documentation. The owner set the requirements, made the decisions (stack, providers, budget semantics, no pushes without approval) and reviewed the results.
* **NVIDIA `nemotron-3.5-lightning-30b-a3b`** is the model that runs Genie in the evaluations and the live tests. It is a free-tier reasoning model.
* **MCP Inspector** (official CLI) was used to verify the MCP server.
* Other providers (FreeModel, NVIDIA Kimi) were tried and not used; reasons are recorded above.

| Date | What happened |
|---|---|
| 2026-12-22 | Dataset inspected; schema, normalisers, eligibility, pricing, ETA, seed; Supabase connected; REST API, MCP server and confirmation flow with real-Postgres tests |
| 2026-12-22 (later) | Agent, provider layer, SSE endpoint; FreeModel and Kimi probes failed; NVIDIA Nemotron verified; live agent tests; rejected-dish handling |
| 2026-12-23 | Evaluation harness and scorer (and fixes to the scorer's false positives), search-query parsing; web app and browser tests; server-side spending limit and agent corrections; MCP Inspector verification; ARCHITECTURE.md and this README |
| 2026-12-24 | Live checks against the deployed services (API on Render's free plan in Frankfurt, web app on Netlify; both created around 23-24 Dec): `/health`, the web pages and CORS preflights, plus one cold-start measurement (about 38 s). Slow sign-in investigated: mostly the free plan waking from sleep. Details and dates in `docs/DEPLOYMENT.md` |
| 2026-12-25 | Friendly sign-in progress messages and network-error text; evaluation model label fixed (offline rescore, scores unchanged); documentation updated with the live URLs; pushing to GitHub started a Netlify production build (deploy `6b2e5ab8`, `ready`). Then the spending limit stated in chat enforced on every path (add, quantity, removal and clear reporting, Preview), a plain-language tool trace with fixed refusal messages, the limit remembered per user across reloads, and percentage false positives in the limit parser fixed |
| 2026-12-26 | Remembered limit sent to the agent as a tighten-only hint; tool trace separates search stops from safety holds; a spending limit invented by the model is no longer treated as the customer's budget; commits pushed (Netlify production deploy `6b2ec417` for `59c66d1`, `ready`); the owner redeployed the Render API by hand (the deployed commit has not been confirmed); read-only live checks (health 200, pages 200, CORS preflights, the new strings present in the shipped web bundle); final read-only audit; documentation pass (live quick start, this log, cold-start wording) |

Since the 2026-12-23 runs only the database-free API tests (458 passed), the web tests (178 passed) and the typechecks have been rerun; the database-backed API suite, the browser E2E, the evaluation and the MCP Inspector checks have **not** (see [Testing](#testing) and [Evaluation](#evaluation-m6)).

Every result quoted in this README was produced by a command in the repository and can be reproduced with the commands above.

## Known limitations

* Deployed, but only a few checks have been run against the live URLs (see Deployment): the live MCP tools, `/api/eval/token`, streaming through Render's proxy, the `TRUST_PROXY` setting and a full browser run are unverified there. On the free Render plan the first request after about 15 minutes without traffic was slow: about 38 s in our single measurement (2026-12-24), so allow a minute or more.
* Genie's quality depends on the model. The evaluation uses a free-tier reasoning model that is slow (about 57 s per task including remote DB round trips) and varies run to run; some replies come back empty and fall back to a generic message.
* Server-side budget enforcement knows the profile budget and, when the client sends it as `max_total`, the limit stated in the conversation. The Genie agent and the web app send it; a different MCP or REST client that mentions a limit only in prose is protected only by the profile budget. The server never remembers a limit between requests. The web app remembers it per user in `localStorage` (cleared on logout), and sends it to the Genie agent with each message as a tighten-only `restored_limit` hint, so a reload no longer drops it. The hint and the conversation's own limit are combined by taking the smaller, so a customer who states a higher limit in chat while a lower one is remembered stays at the lower one until they start a new chat (which forgets it); there is no way to say "no limit".
* Only the Genie tool trace uses fixed friendly messages for refusals. The cart panel and the checkout modal still show the backend's own error text for most refusals (for example a guardrail message), which can contain wording meant for the model.
* The stated-limit changes of 25 Dec (the UI's Preview, add, quantity, removal and clear calls, the remembered limit, the limit in `view_cart` and in removal/clear responses, the parser) are covered by tests that need no database; the database-backed integration tests and the browser E2E have not been rerun against them. The removal/clear tests use an in-memory stand-in for the database, so they prove the limit is passed through, not SQL behaviour.
* Cross-city carts are not blocked (ETA uses the restaurant city's centre when the user has no address there).
* Wall-clock opening hours are not enforced by default (`is_open` always is); set `ENFORCE_OPEN_HOURS=true`.
* No geocoding: addresses without coordinates use the city centre.
* The web session token is kept in `localStorage` (simple; exposed to any XSS, mitigated by rendering all text as plain text).
* The Gemini / OpenRouter / OpenAI-compatible request path has been tested live only against NVIDIA; other providers are tested offline with a stubbed `fetch`.
* The Claude Desktop configuration above is untested.
* Browser tests use a scripted model for determinism; the live-model browser test is a single opt-in scenario.
* Test suites that touch the database are slow from a remote machine (Supabase is in Stockholm); deploying the API in a nearby region removes most of that.
