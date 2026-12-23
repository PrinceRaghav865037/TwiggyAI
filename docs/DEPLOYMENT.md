# Deployment guide and checklist

**Status: nothing is deployed.** This file is the exact procedure. Every checkbox stays unchecked until it has really been done and verified; the README and the submission must not claim a live URL before section 6 is filled in.

Target: **Supabase** (PostgreSQL) -> **Render** (Express API + MCP at `/mcp`) -> **Netlify** (Next.js 16 web app).

## 0. What was verified locally, and what cannot be verified until a real deploy

| Verified on this machine (2026-12-23) | How |
|---|---|
| The API builds from a **clean checkout with no `.env` and no `node_modules`** using the Render commands below | Copied the tracked files to an empty directory, `npm ci --include=dev`, `NODE_ENV=production npm run build` with `DATABASE_URL`/`DIRECT_URL` unset |
| The compiled server (`node dist/server.js`, `NODE_ENV=production`) starts, honours `PORT`, answers `/health`, refuses `/mcp` without a token, and applies CORS | `curl` against it; unit tests in `apps/api/tests/deploy-config.test.ts` |
| A trailing slash or spaces in `CORS_ORIGINS` are tolerated; other origins get no CORS headers; the browser preflight for the streaming chat call succeeds | same |
| `/api/eval/token` works and the SSE chat stream arrives incrementally from the compiled server | `curl` against it |
| All 50 MCP Inspector checks pass against the compiled production server (50/50, 2026-12-23) | `npx tsx --env-file=.env scripts/mcp-inspector-check.mts --base-url http://localhost:4030` |
| The web app builds for production, and a hosted (Netlify) build **fails** if `NEXT_PUBLIC_API_URL` is missing | `next build`, with and without `NETLIFY=true` |

| **Not verifiable until deployed** | Why it matters |
|---|---|
| Netlify build settings (Package directory / build command) | The docs read say Netlify installs from the repository root and Package directory goes in the UI; they do not give Next.js values for a workspace. `apps/web/netlify.toml` uses a command that works from either directory, but a real build is the only proof. |
| Render's `TRUST_PROXY=1` giving the real client IP | If Render has two proxy hops, every client shares one rate-limit bucket (300 requests/min for `/api/eval/token`, 30/min for chat). Check after deploying (section 4). |
| Supabase pooler reachability from Render | Same provider network family, but untested. |
| Cold start and SSE through Render's proxy | The code sends `X-Accel-Buffering: no` and `Cache-Control: no-transform`; behaviour behind Render is unverified. |

## 1. Runtime requirements (answers "does the deployed app need anything else?")

* **No persistent disk.** All state is in PostgreSQL. The order simulator derives status from elapsed time and a timer, so a restart loses nothing.
* **The dataset is not read at runtime.** `data/twiggy_genie_v1/` is used only by the seed script (and the evaluation harness). The deployed API never opens it. It is in the repository, so it is also present on Render if you want to run the seed from there.
* **Single instance is enough** and the safest (the in-memory rate limiter is per instance).
* The agent calls its own `/mcp` over loopback (`http://127.0.0.1:$PORT`, derived from Render's `PORT`); no extra setting.
* Node 22 (`NODE_VERSION=22` on both platforms).

## 2. Database (Supabase)

Do this **first**, from your machine, because the API needs tables and data before it starts.

- [ ] Optional but advised: rotate the database password (it was typed into a local `.env` during development). Then update the local `.env` too.
- [ ] Confirm the project is **not paused** (free projects pause after inactivity; unpause before any test window).
- [ ] In *Project -> Connect* copy both strings. `DATABASE_URL` = **Transaction pooler** (port 6543). `DIRECT_URL` = **Session pooler** (port 5432). Replace `[YOUR-PASSWORD]` **including the brackets**, URL-encode special characters.
- [ ] Apply migrations to the production database (non-destructive; **this is the first production migration and has not been run**):
  ```powershell
  npm run db:deploy        # prisma migrate deploy, uses DIRECT_URL
  npm run db:seed          # idempotent import of the official dataset
  ```
  If your local `.env` already points at this same Supabase project, both commands were effectively already run during development (migration `init` applied, 120 restaurants / 3,000 dishes seeded). `migrate deploy` then reports "No pending migrations".
- [ ] Verify: 120 restaurants, 3,000 dishes, 0 users, 0 orders.

## 3. Backend + MCP (Render)

`render.yaml` in the repository root is a Blueprint with all of this filled in (plan `free`, so applying it cannot bill you). You can use it (*New -> Blueprint*) or enter the same values by hand (*New -> Web Service*).

| Dashboard setting | Value |
|---|---|
| Runtime | Node |
| Region | **Frankfurt** (nearest to Supabase eu-north-1) |
| Root directory | *(empty: repository root)* |
| Build command | `npm ci --include=dev && npm run build` |
| Start command | `npm run start -w @twiggy/api` |
| Health check path | `/health` |
| Auto-deploy | off (deploy deliberately) |
| Plan | `free` sleeps after ~15 min idle: the first request then takes tens of seconds. For the challenge's hidden tests use **Starter (always on)**, or warm the service just before. |

Environment variables (Render dashboard -> Environment; never in Git):

| Variable | Value | Secret? |
|---|---|---|
| `NODE_VERSION` | `22` | no |
| `NODE_ENV` | `production` | no |
| `PORT` | *do not set: Render injects it* | no |
| `DATABASE_URL` | Supabase transaction pooler string (6543) | **yes** |
| `DIRECT_URL` | Supabase session pooler string (5432); only needed if you run Prisma commands from Render | **yes** |
| `CORS_ORIGINS` | the exact Netlify origin, e.g. `https://your-site.netlify.app` (comma-separate several) | no |
| `LLM_PROVIDER` / `LLM_BASE_URL` / `LLM_MODEL` | `nvidia` / `https://integrate.api.nvidia.com/v1` / `nvidia/nemotron-3.5-lightning-30b-a3b` | no |
| `LLM_API_KEY` | your `nvapi-...` key | **yes** |
| `LLM_MAX_TOKENS` | `1500` (raise to ~3000 if replies come back empty) | no |
| `ENABLE_EVAL_TOKEN` | `true` (required by the challenge's tests) | no |
| `TRUST_PROXY` | `1` (see section 0 and 4) | no |
| `CONFIRMATION_TTL_SECONDS`, `SIM_STEP_SECONDS`, `AGENT_*`, `LLM_TIMEOUT_MS` | leave unset (defaults 300 / 20 / ... / 60000) | no |

On start the server logs, in production only, a warning (names only, never values) if `DATABASE_URL`, `CORS_ORIGINS` or `LLM_API_KEY` is missing.

## 4. Verify the live API (replace `$API`)

- [ ] `curl $API/health` returns `{"ok":true,"service":"twiggy-api"}`
- [ ] `curl -i -X POST $API/mcp` returns `401` with a `WWW-Authenticate` header
- [ ] `curl -X POST $API/api/eval/token -H "content-type: application/json" -d '{"diet":"veg","allergens":["peanuts"],"city":"Bangalore","budget":500}'` returns `{"token":"..."}`
- [ ] **`TRUST_PROXY` check.** A single request cannot show which address the server sees. Watch for the symptom instead: with a wrong hop count every client shares one rate-limit bucket, so `429` (code `INVALID_INPUT`, "Too many requests") appears after roughly 300 `/api/eval/token` calls per minute **in total**, not per client. If you see that, or want certainty first, set `TRUST_PROXY` to `2`, redeploy, and compare. The same applies to the 30 per minute chat limit.
- [ ] `npx tsx --env-file=.env scripts/mcp-inspector-check.mts --base-url $API` (all 50 checks, from your machine; needs `DATABASE_URL` locally because it removes its test users)
- [ ] SSE through Render's proxy: `curl -N -X POST $API/api/agent/chat -H "Authorization: Bearer <token>" -H "content-type: application/json" -d '{"messages":[{"role":"user","content":"hello"}]}'` must print `event:` lines **as they happen**, not all at the end.
- [ ] `npx tsx --env-file=.env scripts/eval.mts --base-url $API --update-readme` (the real deployed numbers; takes a long time)
- [ ] Render logs: no secrets, no stack traces on normal requests.

## 5. Frontend (Netlify)

Netlify runs Next.js 16 with its own OpenNext adapter automatically (docs: "zero configuration"). **Do not add `@netlify/plugin-nextjs`.** The web app talks to the API directly from the browser (REST and SSE), so no Netlify function is in the request path of the chat stream.

`apps/web/netlify.toml` already sets `NODE_VERSION=22` and the build command `npm run build -w @twiggy/web`.

| Netlify UI setting | Value |
|---|---|
| Repository | the GitHub repo (after you approve the push) |
| **Package directory** | `apps/web` (UI only; not settable in the toml) |
| Base directory | *(empty)* |
| Build command | taken from `apps/web/netlify.toml` |
| Publish directory | *(leave empty: the adapter sets it)* |
| Environment variable (Builds scope) | `NEXT_PUBLIC_API_URL` = the Render URL, **no trailing slash**. Public by design: never put a secret in a `NEXT_PUBLIC_*` variable. |

* `NEXT_PUBLIC_API_URL` is **inlined at build time**. Changing it requires a new build. A Netlify build without it **fails on purpose** (see `apps/web/next.config.mjs`) instead of shipping a site that calls `localhost`.
- [ ] After the first deploy, set Render's `CORS_ORIGINS` to the real Netlify origin and redeploy/restart the API. **Order matters:** the API URL is needed for the Netlify build, the Netlify URL is needed for CORS.
- [ ] Deploy previews have different origins; either add them to `CORS_ORIGINS` or test only on the production URL.
- [ ] **Incognito test:** register, Explore, ask Genie, add, preview, confirm, My Orders timeline, cancel.
- [ ] Settings shows the live `/mcp` URL and can generate an MCP token.

## 6. Record the facts here once they are true

| Item | Value | Verified on |
|---|---|---|
| API URL | _not deployed_ | |
| MCP URL | _not deployed_ | |
| Web URL | _not deployed_ | |
| `mcp:check` against the live URL | _not run_ | |
| Live evaluation run | _not run_ | |
| `TRUST_PROXY` value that works | _unknown_ | |

## 7. Pre-submission

- [ ] GitHub repository is public and contains no `.env`, key, token or DB host (search the history, not just the tree).
- [ ] `.env.example` has placeholders only.
- [ ] README states the real live URLs and real numbers from the live run.
- [ ] The 8 tool names and `POST /api/eval/token` match the brief exactly.
- [ ] `docs/mcp-verification.json` regenerated against the live URL.
- [ ] Walkthrough rehearsed (outline below).

## Walkthrough outline (20 minutes)

1. **The problem and the one rule** (2 min): the model is never trusted; rules live in backend code.
2. **Architecture** (3 min): `ARCHITECTURE.md` system diagram; REST and MCP share `services/`.
3. **Live demo** (5 min): profile with a peanut allergy and veg diet; ask Genie; tool trace; preview; explicit confirm; tracking and cancel.
4. **Confirmation security** (3 min): sequence diagram; the atomic consume; tests for expiry, reuse, cart change, other user, races.
5. **Guardrails and prompt injection** (3 min): eligibility function, each layer calling it, the 8 injected restaurants, plain-text rendering.
6. **MCP from an external client** (2 min): Inspector against `/mcp`, auth failures, the 8 tools.
7. **Evaluation honesty** (2 min): 35/40, 0 violations, the failures and why, variance across runs.
