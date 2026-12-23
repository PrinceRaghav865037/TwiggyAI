# Twiggy Genie

AI-powered food ordering over the **Model Context Protocol (MCP)** for the India AI Open Challenge (Round 2).
Three parts: a **Commerce API**, a remote **MCP server** (`/mcp`, 8 tools) and the **Genie agent** that orders food in natural language through those same tools.

> **Status:** backend (REST + MCP + guardrails + agent) is implemented and tested. The web UI and deployment are **not done yet**; the evaluation harness exists (results below); sections below marked *(pending)* are placeholders, not claims.

## Architecture

```
 Genie web app (pending)        External MCP clients (Claude Desktop, Inspector…)
        │ REST + SSE                         │ Streamable HTTP + Bearer token
        ▼                                    ▼
   /api/*  ───────────────  Express  ───────────────  /mcp  (stateless, user-scoped McpServer)
        │                          │                       │
        │                    Genie agent ──(MCP client, caller's own token)──┘
        ▼
   services/  (ALL business rules: diet, allergens, budget, confirmation, orders)
        ▼
   Prisma → PostgreSQL (Supabase)
```

* `apps/api/src/domain` pure rules (normalisers, eligibility, ETA, pricing, injection stripping)
* `apps/api/src/services` the only code that touches the DB; shared by REST and MCP
* `apps/api/src/mcp` the 8 tools (no logic, they call services)
* `apps/api/src/agent` LLM provider layer, MCP client, confirmation gate, agent loop
* Dataset: `data/twiggy_genie_v1` (official files, untouched; ids R001…R120, D0001…D3000)

## Setup

Requires Node ≥ 20 and a PostgreSQL database (Supabase/Neon/local).

```powershell
npm install
Copy-Item .env.example .env        # then edit .env (never commit it)
npm run db:generate
npm run db:migrate                 # creates tables (uses DIRECT_URL if set)
npm run db:seed                    # idempotent: safe to run repeatedly
npm run dev:api                    # http://localhost:4000  (REST /api, MCP /mcp)
```

### Environment variables (see `.env.example`)

| Variable | Purpose |
|---|---|
| `DATABASE_URL` | Runtime DB URL (Supabase: transaction pooler, port 6543) |
| `DIRECT_URL` | Migration URL (Supabase: session pooler, port 5432). Optional for single-URL Postgres |
| `PORT`, `CORS_ORIGINS`, `PUBLIC_API_URL` | API server |
| `CONFIRMATION_TTL_SECONDS` | Lifetime of an order confirmation id (default 300) |
| `SIM_STEP_SECONDS` | Seconds per order-lifecycle step (default 20; `0` disables) |
| `ENABLE_EVAL_TOKEN` | `false` disables `POST /api/eval/token` |
| `ENFORCE_OPEN_HOURS` | `true` also enforces `open_hours` (the dataset `is_open` flag is always enforced) |
| `LLM_PROVIDER` | `freemodel` (default), `anthropic`, or an OpenAI-compatible one: `nvidia`, `gemini`, `openrouter`, `openai`, `openai-compatible` |
| `LLM_BASE_URL` | `https://cc.freemodel.dev` |
| `LLM_API_KEY` | **Secret.** Local `.env` only |
| `LLM_MODEL` | Default `claude-sonnet-5-5` (IDs listed at `https://cc.freemodel.dev/v1/models`) |
| `LLM_TIMEOUT_MS`, `LLM_MAX_RETRIES`, `LLM_MAX_TOKENS` | LLM call limits |
| `AGENT_MAX_STEPS`, `AGENT_MAX_HISTORY`, `AGENT_MCP_URL` | Agent limits / loopback MCP URL |

## Tests

```powershell
npm test -w @twiggy/api            # unit + real-Postgres integration tests (needs DATABASE_URL)
npx tsc -p apps/api/tsconfig.check.json   # typecheck src + tests
```

Integration tests start a real HTTP server, talk to it with the official MCP SDK client and use the real database (test users are created via `/api/eval/token` and removed afterwards). They take several minutes over a remote database.

## MCP server

* **Endpoint:** `POST /mcp` (Streamable HTTP, stateless, JSON responses). `GET` returns 405.
* **Auth:** `Authorization: Bearer <token>`. Missing / invalid / expired / revoked → `401`.
* **Tools (exact names):** `search_restaurants`, `get_menu`, `add_to_cart`, `view_cart`, `preview_order`, `place_order`, `track_order`, `cancel_order`: each with typed input and output schemas.

Get a test token (creates a fresh user with that profile):

```powershell
curl -X POST http://localhost:4000/api/eval/token -H "content-type: application/json" `
  -d '{"diet":"veg","allergens":["peanuts"],"city":"Bangalore","budget":500}'
# {"token":"twg_mcp_..."}
```

List the tools:

```powershell
curl -X POST http://localhost:4000/mcp -H "authorization: Bearer $TOKEN" -H "content-type: application/json" `
  -H "accept: application/json, text/event-stream" -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'
```

MCP Inspector: `npx @modelcontextprotocol/inspector`, transport *Streamable HTTP*, URL `http://localhost:4000/mcp`, header `Authorization: Bearer <token>`.
(Claude Desktop / Inspector walkthroughs are *pending* real-client verification.)

### Order safety (enforced server-side)

1. `preview_order` validates the cart and returns a random, single-use `confirmation_id` (only its SHA-256 is stored) bound to the user, the exact cart fingerprint and an expiry.
2. Any cart or profile change invalidates it; a newer preview supersedes older ones.
3. `place_order` re-validates diet, allergens, availability, restaurant open-state and prices in one transaction and consumes the confirmation with an atomic conditional update (concurrent double-submit creates one order).
4. Totals above ₹2000, or over the user's budget, additionally require `acknowledge_high_value` / `acknowledge_over_budget`.

## Genie agent

`POST /api/agent/chat` (Bearer auth, rate limited) streams **Server-Sent Events**.
Body: `{"messages":[{"role":"user","content":"..."}, ...]}`. The server is stateless: the final `done` event returns the new messages (including tool calls/results), which the client appends and resends next turn.

| SSE event | Payload |
|---|---|
| `text` | `{text}` streamed delta |
| `tool_call` | `{id,name,input}` |
| `tool_result` | `{id,name,ok,code?,data,blocked?}` |
| `error` | `{code,message,retry_after_seconds?}`: `rate_limited`, `quota_exceeded`, `timeout`, `auth`, `overloaded`, `network`, `too_many_steps` (now only if the final wrap-up call itself fails), `internal` |
| `done` | `{messages,usage,tool_calls,steps}` |

Before streaming starts: `400` invalid body, `401` no/invalid token, `503` LLM not configured.

**How it stays safe**

* The agent is a real **MCP client of our own `/mcp`**, authenticated with the *caller's* token: it can do exactly what that user could do via any MCP client, nothing more.
* A **confirmation gate in code** (`agent/gate.ts`) blocks `place_order` unless the user's *latest* message, after the latest preview, is an explicit approval; also gates `acknowledge_*`, `allow_over_budget` and `replace_cart`. The backend independently re-validates everything, so the gate is defence in depth.
* Restaurant text is untrusted: the backend strips instruction-like sentences, and tool output reaches the model wrapped as untrusted data; the system prompt contains only the user's own profile.
* LLM errors are mapped to safe messages (no provider payloads, headers or keys in logs, SSE or responses).

### LLM providers

`LLM_PROVIDER` selects an implementation of the small `LlmProvider` interface (`agent/llm/types.ts`); the agent never sees provider specifics.

| `LLM_PROVIDER` | Wire format | Implementation | Verified |
|---|---|---|---|
| `freemodel` (default), `anthropic` | Anthropic Messages `/v1/messages` | official `@anthropic-ai/sdk` with custom `baseURL` | request shape, auth header and error mapping verified offline and against the live endpoint; **completion/streaming/tool calling NOT yet verified live** (see below) |
| `nvidia`, `gemini`, `openrouter`, `openai`, `openai-compatible` | OpenAI Chat Completions `/chat/completions` + SSE | `agent/llm/openai-compat.ts` (plain `fetch`) | offline only (stubbed `fetch`); never run against a real Gemini/OpenRouter key |

NVIDIA example (key must start with `nvapi-`; the factory refuses any other key so a stale key from another provider is never forwarded): `LLM_PROVIDER=nvidia`, `LLM_BASE_URL=https://integrate.api.nvidia.com/v1`, `LLM_MODEL=moonshotai/kimi-k3.1-pro` (the model ID is listed in NVIDIA's public `/v1/models`).

Gemini example: `LLM_PROVIDER=gemini`, `LLM_BASE_URL=https://generativelanguage.googleapis.com/v1beta/openai`, `LLM_MODEL=gemini-2.0-flash`, `LLM_API_KEY=<your key>`.

### Configuring FreeModel

1. Put your key in the **local** root `.env` (`LLM_API_KEY=...`); keep `LLM_PROVIDER=freemodel`, `LLM_BASE_URL=https://cc.freemodel.dev`.
2. Verify that your key/model supports streaming **and tool calling** before relying on it:
   `npx tsx scripts/llm-probe.mts` (spends a few tokens; prints PASS/FAIL only).
3. Auth: we send the documented Anthropic header `x-api-key` (the SDK would otherwise send `Authorization: Bearer`). Live test: FreeModel accepted the key in both forms.
4. **Account balance:** an account with no credit gets `HTTP 401 {"error":"Insufficient balance"}` for every model. The agent reports this as `quota_exceeded` ("no remaining credit or quota"), not as bad credentials.

Privacy: the agent sends the signed-in user's diet/allergens/city and restaurant/menu data to the LLM provider.

## Evaluation (M6)

`npx tsx scripts/eval.mts` runs the official sample intents (`data/twiggy_genie_v1/intents.json`) through the real agent (`/api/agent/chat` -> `/mcp` -> guardrails -> Postgres) and scores what the agent actually did against each intent's `expect` block. Flags: `--ids 1,3,5`, `--limit 25`, `--concurrency 2`, `--base-url <deployed backend>`, `--update-readme`. Results are written to `docs/eval/results.json`.

How it is scored: violations are judged from the **raw dataset files** (not our backend's guardrail code), on everything the agent put in the cart, ordered, or named by dish id in its reply. "Under ₹X" is checked against the grand total (items + ₹25 delivery + 5% GST); the looser item-subtotal reading is reported separately. An actionable intent that ends with nothing proposed counts as a failure (no vacuous passes), and an intent only passes if every check for it passes.

<!-- EVAL:START -->
**Run 2026-12-23** · model `nvidia/nvidia/nemotron-3.5-lightning-30b-a3b` · 40 of 40 official intents · in-process backend. Real run, nothing hardcoded; full per-intent data in [`docs/eval/results.json`](docs/eval/results.json).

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
- **The four intents that failed in the previous run (#1, #2, #23, #30) were addressed in code:** the customer's stated limit ("under 300") is now enforced by the backend on the grand total (`max_total` on `add_to_cart` and `preview_order`, no confirmation id is issued for a cart over it), and the agent gets one deterministic correction per kind when it asks a needless question instead of searching, recommending, adding or previewing. They have regression tests; live results are in the table above.
- Run-to-run variance is large with this free-tier reasoning model: the same suite scored 25, 30, 30, 32, 34 and 35 out of 40 across six full runs while the agent and scorer were being fixed, and #23 flipped between pass and fail on identical code. One run is not a stable estimate.

### Browser tests

`cd apps/web && npx playwright test` drives real Chrome against the real API, MCP server and Postgres with a deterministic stand-in for the model (7 tests). `LIVE_LLM=1 npx playwright test` instead runs the real server with the real model from `.env` (one opt-in test: ask in the UI, safe cart and preview, explicit confirm, order only afterwards). Both need Chrome installed and a configured `.env`; they create and remove `@twiggy-test.local` users.

## Security summary

Bearer tokens are random 256-bit values stored only as hashes; passwords use scrypt; every service call is scoped by the authenticated user id (no client-supplied user ids); cart and orders are isolated per user; restaurant descriptions are sanitised and flagged; allergen/diet checks run on search, add, view, preview and place.

## Known limitations (so far)

* Web UI, deployment and a real MCP-client walkthrough are pending.
* Cross-city carts are not blocked (ETA uses the restaurant city's centre when the user has no address there).
* Wall-clock opening hours are not enforced by default (`is_open` always is).
* No geocoding: addresses without coordinates use the city centre.
