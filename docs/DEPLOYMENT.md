# Deployment checklist

**Status: nothing is deployed yet.** This is the plan and the checklist. Every item below is unchecked until it has been done and verified; the README and the submission must not claim a live URL before section 5 is complete.

Target (from the brief): database on Supabase, backend and MCP server on Render, frontend on Vercel.

## 0. Decisions to make first

| Decision | Recommendation | Why |
|---|---|---|
| Render region | **Frankfurt** | The Supabase project is in `eu-north-1` (Stockholm); every request makes several database round trips. From the developer's machine the integration tests are slow (~10-16 min) for exactly this reason. Frankfurt is the nearest Render region. |
| Render plan | Free is possible, **a paid always-on instance is safer** | Free instances sleep after ~15 min and the first request then takes tens of seconds. Hidden tests that call `POST /api/eval/token` and `/mcp` could hit the cold start. If free is used, warm it up right before the test window. |
| LLM for the live site | NVIDIA `nvidia/nemotron-3.5-lightning-30b-a3b` (free, probed) | Set as env vars on Render. The key is a secret on Render only; it never goes to Vercel or Git. |
| `ENABLE_EVAL_TOKEN` | `true` | Required by the challenge's automated tests. It is rate limited; revisit after judging. |

## 1. Database (Supabase)

- [ ] Confirm the project is on the plan/limits you expect (free projects pause after inactivity: unpause before the test window).
- [ ] Rotate the database password (it was typed into a local `.env` during development).
- [ ] Prisma needs two URLs: `DATABASE_URL` = **transaction pooler** (port 6543, runtime) and `DIRECT_URL` = **session pooler** (port 5432, migrations; works over IPv4).
- [ ] From a machine with both URLs set: `npm run db:deploy` (applies existing migrations, non-destructive) then `npm run db:seed` (idempotent).
- [ ] Verify counts: 120 restaurants, 3,000 dishes, 0 users.

## 2. Backend + MCP (Render web service)

Settings (Blueprint or dashboard):

| Setting | Value |
|---|---|
| Root directory | repository root (npm workspaces) |
| Build command | `npm ci && npm run build` (runs `prisma generate` then `tsc`) |
| Start command | `npm run start -w @twiggy/api` (`node dist/server.js`) |
| Health check path | `/health` |
| Node version | 22 (`NODE_VERSION=22`) |

Environment variables (set in the Render dashboard, never in Git):

| Variable | Value |
|---|---|
| `DATABASE_URL`, `DIRECT_URL` | Supabase pooler URLs (secret) |
| `CORS_ORIGINS` | the exact Vercel origin(s), comma-separated, no trailing slash |
| `PUBLIC_API_URL` | the Render service URL |
| `AGENT_MCP_URL` | `http://127.0.0.1:$PORT` (loopback; this is the default) |
| `LLM_PROVIDER`, `LLM_BASE_URL`, `LLM_MODEL`, `LLM_API_KEY` | e.g. `nvidia`, `https://integrate.api.nvidia.com/v1`, `nvidia/nemotron-3.5-lightning-30b-a3b`, the `nvapi-` key (secret) |
| `LLM_MAX_TOKENS` | 1500 (raise to ~3000 if reasoning replies come back empty) |
| `ENABLE_EVAL_TOKEN` | `true` |
| `CONFIRMATION_TTL_SECONDS`, `SIM_STEP_SECONDS` | defaults (300, 20) |

Already handled in code: `trust proxy` is set (client IP for rate limiting behind Render), CORS for `/api`, open CORS for `/mcp` (authentication is the Bearer token), body size limit, `/health`.

Verify after the first deploy (replace `$API`):

- [ ] `curl $API/health` returns `{"ok":true,...}`
- [ ] `curl -X POST $API/api/eval/token -H "content-type: application/json" -d '{"diet":"veg","allergens":["peanuts"],"city":"Bangalore","budget":500}'` returns `{"token":"..."}`
- [ ] `curl -i -X POST $API/mcp` without a token returns `401` with `WWW-Authenticate`
- [ ] `npx tsx --env-file=.env scripts/mcp-inspector-check.mts --base-url $API` (all checks pass against the **live** URL; this also tests auth over the public internet). Needs `DATABASE_URL` locally because it cleans up its test users.
- [ ] `npx tsx --env-file=.env scripts/eval.mts --base-url $API` against the live backend (reports latency from the real deployment)
- [ ] Look at the Render logs: no secrets, no stack traces for normal requests

## 3. Frontend (Vercel)

| Setting | Value |
|---|---|
| Framework | Next.js |
| Root directory | `apps/web` |
| Install / build | defaults (`npm install`, `next build`), with "Include source files outside of the Root Directory" enabled so the workspace installs |
| Env var | `NEXT_PUBLIC_API_URL` = the Render URL (this is **public** by design; put no secret in any `NEXT_PUBLIC_*` variable) |

- [ ] Add the Vercel production URL to `CORS_ORIGINS` on Render and redeploy the API.
- [ ] Preview deployments get different origins: either add them to `CORS_ORIGINS` or test only on the production URL.
- [ ] In an **incognito window**: register -> Explore -> ask Genie -> add -> preview -> confirm -> My Orders shows the timeline -> cancel.
- [ ] Settings page shows the live `/mcp` URL and generates an MCP token.

## 4. Pre-submission checks

- [ ] GitHub repository is **public**, contains no `.env`, no keys, no tokens (`git log -p | grep` for the key prefixes and the DB host).
- [ ] `.env.example` has placeholders only.
- [ ] README states the real live URLs and the real evaluation numbers from the run against the live API.
- [ ] The 8 tool names and `POST /api/eval/token` match the brief exactly.
- [ ] MCP Inspector verification file (`docs/mcp-verification.json`) regenerated against the live URL.
- [ ] The 20-minute walkthrough: see the outline below.

## 5. Deployed: record the facts here once true

| Item | Value | Verified on |
|---|---|---|
| API URL | _not deployed_ | |
| MCP URL | _not deployed_ | |
| Web URL | _not deployed_ | |
| Live `mcp-inspector-check` | _not run_ | |
| Live eval run | _not run_ | |

## Walkthrough outline (20 minutes)

1. **The problem and the one rule** (2 min): the model is never trusted; rules live in backend code.
2. **Architecture** (3 min): `ARCHITECTURE.md` system diagram; REST and MCP share `services/`.
3. **Live demo** (5 min): profile with peanut allergy and veg diet; ask Genie; show the tool trace; the preview; the explicit confirm; tracking and cancel.
4. **Confirmation security** (3 min): sequence diagram; show the atomic consume and the tests for expiry, reuse, cart change, other user, races.
5. **Guardrails and prompt injection** (3 min): eligibility function, where each layer calls it, the 8 injected restaurants, plain-text rendering.
6. **MCP from an external client** (2 min): Inspector against `/mcp`, auth failures, the 8 tools.
7. **Evaluation honesty** (2 min): 35/40, 0 violations, the five failures and why, variance across runs.
