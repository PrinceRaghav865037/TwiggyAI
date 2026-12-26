# Deployment guide

Target: **Supabase** (PostgreSQL) -> **Render** (Express API + MCP server at `/mcp`) -> **Netlify** (Next.js 16 web app).

**Status (2026-12-25): the API is deployed on Render (https://twiggy-api-ri60.onrender.com) and the web app on Netlify (https://twiggy-genie-658.netlify.app), against the existing Supabase project. No production migration was run by this guide.** Only the checks marked done below have been run against the live URLs. Checkboxes stay unchecked until the step has really been done and verified, and the README must not claim more than section 7 records.

> **WARNING: do not run the repository's database-backed commands against the production database.**
> `npm run mcp:check`, `npm test`, `npm run test:e2e`, `npm run eval` (a normal run) and the `LIVE_LLM=1` tests read `DATABASE_URL` from the root `.env` and, in their cleanup, delete **every eval-flagged user and every `@twiggy-test.local` user in that database, together with their orders** (their tokens, carts, confirmations and addresses go with them). Users that evaluators create through `POST /api/eval/token` are eval users: if the deployed API shares that database, running any of these deletes their data mid-run and their tokens start returning 401. The commands also create test users, carts and orders there first.
>
> Use a separate, isolated test database for them (a second free Supabase project, a Neon database or a local PostgreSQL). The steps, a command that prints the host a run will use (password masked), the shell-variable alternative and the commands that are safe without a database are in [the README's Testing section](../README.md#testing). If your `.env` points at the database the deployed API uses, change it (or override both URLs in the shell) before any test run.

## Decisions (made by the project owner, 2026-12-23)

| Decision | Value |
|---|---|
| Route | Dashboard (no CLI or MCP integration, no tokens shared) |
| Render | Workspace **Personal**, plan **Free**, service name `twiggy-api`. Render added a suffix: the real URL is **https://twiggy-api-ri60.onrender.com** |
| Netlify | Team **Personal**. The name `twiggy-genie` was already taken (names are global), so the site is **`twiggy-genie-658`** at **https://twiggy-genie-658.netlify.app** |
| Database | The **existing** Supabase project (nothing to migrate or seed) |

## 1. Facts and evidence

### Verified locally (2026-12-23)

| Claim | Evidence |
|---|---|
| The API builds from a **clean checkout** (no `.env`, no `node_modules`, no database variables) with the Render build command | Tracked files copied to an empty folder; `npm ci --include=dev`, then `NODE_ENV=production npm run build` succeeded (Prisma client generated, `tsc` emitted `dist/`) |
| The **compiled** server (`node dist/server.js`, `NODE_ENV=production`) starts, honours `PORT`, answers `/health`, returns 401 without a token on `/mcp`, applies CORS (trailing slash in `CORS_ORIGINS` tolerated, other origins refused, chat preflight allowed) and streams SSE incrementally | `curl` runs; `apps/api/tests/deploy-config.test.ts` |
| **All 50 MCP Inspector checks pass against that compiled server** | [`docs/evidence/mcp-check-compiled-server.txt`](evidence/mcp-check-compiled-server.txt) (raw output, exact command, server started with `npm run start -w @twiggy/api`, exit code 0) and [`docs/mcp-verification.json`](mcp-verification.json). Scope: `localhost`, real HTTP, real Supabase database. **Not a deployed URL.** |
| The web app builds for production; a **Netlify** build without `NEXT_PUBLIC_API_URL` fails on purpose; the configured API URL is inlined and `localhost:4000` is absent from the client bundle | `next build` with and without `NETLIFY=true`; search of `.next/static` |
| `render.yaml` is syntactically valid YAML with the intended fields | Parsed locally. **Not validated by Render** (`render blueprints validate` was not run: the Render CLI is not installed here) |

### Open items after deployment

| Item | Status |
|---|---|
| Netlify build settings and deploys | Recorded in section 6 (read from the Netlify API on 2026-12-25 and again on 2026-12-26). Production is deploy `6b2e5ab8` for commit `a705cb7` on `main`, state `ready` (created 2026-12-25 11:59 UTC; it was started by pushing that commit, which was watched at the time). The deploy before it, `6b2c15cd`, is for `676dd79` (created 2026-12-23 18:41 UTC). Builds are not stopped, so a push to `main` starts a production build. The pages `/` and `/login` returned HTTP 200 on 2026-12-24; no browser flow has been run on the live site. |
| Render auto-deploy and deployed commit | **Unverified.** `render.yaml` says `autoDeployTrigger: "off"`, but the dashboard setting was not read (no Render CLI or API key here) and the service may not have been created from the Blueprint. Check the service's **Settings** page, setting **Auto-Deploy** (Render's documentation lists the values *On Commit*, *After CI Checks Pass* and *Off*), and its **Deploys** page for the live deploy. How to redeploy by hand is in section 4. |
| `TRUST_PROXY` on Render | Render's documentation (pages read on 2026-12-23) does **not** state how many proxy hops precede the service or which `X-Forwarded-For` entry is the client. Section 5 gives an empirical test instead of a guess. |
| `devDependencies` during Render's build | Not documented in the pages read, so the build command passes `--include=dev` explicitly. Render sets `NODE_ENV=production` at **runtime** only (per its environment-variable docs). |
| Streaming (SSE) through Render's proxy | **Untested.** The code sends `X-Accel-Buffering: no` and `Cache-Control: no-transform`. |
| Cold start on the free plan | **Measured once (2026-12-24): about 38 s** for the first request after a long idle; about 0.3 s afterwards. One measurement, not a guarantee: allow a minute or more. |
| Supabase reachability from Render | **Works:** a login with an unknown email returns `401` after its database lookup (not `500`), 2026-12-24. |

### Database: completed versus pending (read-only checks, 2026-12-23)

| Item | State |
|---|---|
| Prisma schema | `prisma validate`: valid |
| Migration history | One migration, `20261221181910_init`, applied and finished, none rolled back (`_prisma_migrations`). `prisma migrate status`: "Database schema is up to date!" |
| Schema versus live database | `prisma migrate diff --from-config-datasource --to-schema`: **no difference** |
| Seed | Live data equals the raw dataset: 120/120 restaurants, 9/9 closed, 3,000/3,000 dishes, price sum 866,205, prep-minutes sum 55,645; 0 dishes unavailable |
| Runtime tables | 0 users, 0 orders, 0 confirmations |
| **Pending** | **Nothing**, *if the deployed API uses this same Supabase project.* A **new** project needs `npm run db:deploy` and `npm run db:seed` (section 2). |

All of the above came from read-only queries against the Supabase project that `.env` points to. No migration, seed or write was run for this guide.

## 2. Database (Supabase)

- [x] Decision made: deploy against the **existing** Supabase project, so there is nothing to migrate or seed (the two commands below are only for a *new* project and must **not** be run for this deployment).
- [ ] Confirm the project is not paused (free projects pause after inactivity; unpause before any test window).
- [ ] *Optional, advised:* rotate the database password (it was typed into a local `.env`). Update the local `.env` and Render afterwards.
- [ ] In *Project -> Connect* copy two strings: `DATABASE_URL` = **Transaction pooler** (port 6543); `DIRECT_URL` = **Session pooler** (port 5432). Replace `[YOUR-PASSWORD]` **including the brackets**; URL-encode special characters.
- [ ] Only for a new project, from your machine (non-destructive; the seed is idempotent):
  ```powershell
  npm run db:deploy
  npm run db:seed
  ```
- [ ] Verify: 120 restaurants, 3,000 dishes, 0 users, 0 orders.

## 3. Runtime requirements

* **No persistent disk.** All state is in PostgreSQL; the order simulator derives status from elapsed time, so a restart loses nothing.
* **The dataset is not read at runtime.** `data/twiggy_genie_v1/` is used only by the seed script and the evaluation harness.
* **One instance** is enough and safest (the rate limiter is in memory, per instance).
* The agent calls its own `/mcp` over loopback (`http://127.0.0.1:$PORT`, derived from Render's `PORT`): no setting needed.
* Node 22 on both platforms. Render's default for new services is newer (26.x), so `NODE_VERSION=22` is set explicitly. The root `package.json` declares `"engines": ">=20 <25"`.

## 4. Backend + MCP (Render)

`render.yaml` (repository root) contains everything below. Use *New -> Blueprint*, or enter the same values by hand under *New -> Web Service*.

| Setting | Value |
|---|---|
| Runtime | Node |
| Region | **Frankfurt** (valid Blueprint value; nearest to Supabase eu-north-1) |
| Root directory | *(empty = repository root)* |
| Build command | `npm ci --include=dev && npm run build` |
| Start command | `npm run start -w @twiggy/api` |
| Health check path | `/health` |
| Auto-deploy | `autoDeployTrigger: "off"` in `render.yaml`. **The dashboard setting is unverified**: the file only applies if the service was created from the Blueprint, so confirm it on the service's **Settings** page under **Auto-Deploy**. If it is *Off*, a push does **not** redeploy the API: see "Redeploying the API by hand" below. |
| Plan | `free` in the file. A free service **spins down after about 15 minutes without traffic**, and the first request after that is slow: **about 38 s in our single measurement (2026-12-24)**, an estimate rather than a guarantee, so allow a minute or more. For the hidden tests either use a paid always-on instance type (pick it in the dashboard; plan IDs are in Render's Blueprint spec) or warm the service just before. |

Environment variables (Render dashboard; secrets never go in Git):

| Variable | Value | Secret |
|---|---|---|
| `NODE_VERSION` | `22` | no |
| `PORT` | *not set: Render injects it* | no |
| `DATABASE_URL` | Supabase transaction pooler (6543) | **yes** |
| `DIRECT_URL` | Supabase session pooler (5432); only needed to run Prisma CLI commands from Render | **yes** |
| `CORS_ORIGINS` | exact Netlify origin: `https://twiggy-genie-658.netlify.app` (comma-separate several; spaces and trailing slashes are tolerated) | no |
| `LLM_PROVIDER`, `LLM_BASE_URL`, `LLM_MODEL` | `nvidia`, `https://integrate.api.nvidia.com/v1`, `nvidia/nemotron-3.5-lightning-30b-a3b` | no |
| `LLM_API_KEY` | your `nvapi-...` key | **yes** |
| `LLM_MAX_TOKENS` | `1500` (about 3000 if replies come back empty) | no |
| `ENABLE_EVAL_TOKEN` | `true` (required by the challenge's tests) | no |
| `TRUST_PROXY` | `1` initially; see section 5 | no |
| `CONFIRMATION_TTL_SECONDS`, `SIM_STEP_SECONDS`, `AGENT_*`, `LLM_TIMEOUT_MS`, `ENFORCE_OPEN_HOURS`, `AGENT_MCP_URL` | leave unset (defaults) | no |

In production the server logs a warning (names only, never values) at start if `DATABASE_URL`, `CORS_ORIGINS` or `LLM_API_KEY` is missing.

### Redeploying the API by hand (when Auto-Deploy is off or unverified)

A push to `main` always builds the web app on Netlify (verified, section 6). It does **not** necessarily redeploy the API: `render.yaml` says `autoDeployTrigger: "off"`, and the dashboard setting was never read. After any push that changes `apps/api` or `packages/shared`, redeploy the API yourself. Steps, from Render's deploy documentation (https://render.com/docs/deploys, read 2026-12-26; the button names were not checked in the live dashboard):

1. **Push first.** Render builds from GitHub, not from your machine.
2. Render dashboard, workspace *Personal*, service `twiggy-api`, its **Deploys** page, then the **Manual Deploy** dropdown, then **Deploy latest commit** (deploys the newest commit on the linked branch).
   * **Deploy a specific commit** also works, but Render's page says it **disables automatic deploys** for the service: do not use it unless you mean that.
   * **Clear build cache & deploy** is the same with a clean build cache; use it if a build misbehaves.
   * **Restart service** redeploys the commit that is **already live**, so it does **not** pick up new code.
3. Wait until the Deploys page shows the new deploy as live, and check that the live deploy is the commit you pushed.
4. Verify (replace nothing; these are the real URLs):
   * `curl https://twiggy-api-ri60.onrender.com/health` returns 200 with `{"ok":true,"service":"twiggy-api"}`.
   * `curl -s -o /dev/null -w "%{http_code}" -X POST https://twiggy-api-ri60.onrender.com/mcp` prints `401` (no token).
   * On the free plan the first request after a deploy or a long idle was slow: about 38 s in our single measurement (2026-12-24), so allow a minute or more.
5. A deploy runs the build and start commands only. It runs **no** database migration.

Other ways, per the same page: the Render CLI (`render deploys create`), a deploy hook URL (Settings, **Deploy Hook**; that URL is a secret, treat it like a password) and the API. To make pushes deploy on their own, set **Auto-Deploy** to *On Commit*; that changes production configuration, and if the service is managed by the Blueprint, `autoDeployTrigger` in `render.yaml` should be changed to match. The page I read does not describe how Blueprint syncing treats a dashboard change, so that interaction is unverified.

**Both halves of a release.** The web app (Netlify) and the API (Render) are released separately. A newer web app can run against an older API: optional features fall back, but the pieces that need the new API are ignored until it is redeployed. For the 25 and 26 Dec commits that means the limit shown by `GET /api/cart?max_total=` and the `restored_limit` hint sent to the agent. Redeploy the API in the same sitting as the push.

## 5. Verify the live API (replace `$API`)

- [x] `curl $API/health` returns 200 (verified 2026-12-23 and 2026-12-24; the response body was not recorded here, the expected body is `{"ok":true,"service":"twiggy-api"}`)
- [x] `curl -i -X POST $API/mcp` returns `401` (verified 2026-12-23; the `WWW-Authenticate` header was not inspected live, it is covered by the local tests)
- [x] CORS preflight from `https://twiggy-genie-658.netlify.app` on `/api/agent/chat`, `/api/auth/login` and `/api/cart` returns 204 with the exact `access-control-allow-origin`; the old origin `https://twiggy-genie.netlify.app` and `https://evil.example.com` get none (verified by `curl` OPTIONS requests, 2026-12-23)
- [ ] `curl -X POST $API/api/eval/token -H "content-type: application/json" -d '{"diet":"veg","allergens":["peanuts"],"city":"Bangalore","budget":500}'` returns `{"token":"..."}` (this creates one eval user in the production database; do not remove it with the test cleanup, see the warning at the top)
- [ ] **Not to be run against production:** `npx tsx --env-file=.env scripts/mcp-inspector-check.mts --base-url $API`. The script creates its two users through `POST /api/eval/token` on the server it is pointed at, then removes users with the shared cleanup against the database named in `.env`, which deletes **every** eval and test user there, evaluators' included. If `.env` points at a different database, the users it created on the live server are never removed. To check the live MCP endpoint, make the two calls in the README's [Live quick start](../README.md#live-quick-start-for-evaluators) (`tools/list` and one `search_restaurants`): that leaves one eval user in the production database and runs no cleanup. Run the full 50 checks only against a server **and** a `.env` that both use an isolated test database.
- [ ] SSE through Render's proxy: `curl -N -X POST $API/api/agent/chat -H "Authorization: Bearer <token>" -H "content-type: application/json" -d '{"messages":[{"role":"user","content":"hello"}]}'` must print `event:` lines **as they happen**, not all at the end.
- [ ] `npx tsx --env-file=.env scripts/eval.mts --base-url $API --update-readme` (real deployed numbers; takes a long time; it creates one eval user per intent in the production database and, with `--base-url`, runs no cleanup, so they stay there; chat requests are limited to 30 per minute per client address)
- [ ] Render logs show no secrets and no stack traces for normal requests.

### Deciding `TRUST_PROXY` (do not assume)

The rate limiter (eval token 300/min, chat 30/min) keys on `req.ip`. Locally verified Express behaviour:

| `TRUST_PROXY` | header `X-Forwarded-For: client` | header `X-Forwarded-For: client, edge` |
|---|---|---|
| `1` | `req.ip = client` (correct) | `req.ip = edge` (**all users share one bucket**) |
| `2` | `req.ip = client` | `req.ip = client` (correct) |

Which case Render produces is not documented in the pages read, so test it once deployed. The chat limit (30/min) is counted per client address **after** authentication, and an invalid body is rejected with `400` **before** any LLM call, so the test needs one token and costs nothing (verified locally: thirty `400`, then `429`; another client address got its own bucket). It creates one throw-away eval user in the production database.

1. Get one token: `$TOKEN = (Invoke-RestMethod -Method Post -Uri $API/api/eval/token -ContentType "application/json" -Body '{"diet":"veg","allergens":[],"city":"Pune","budget":500}').token`
2. From network A (your PC) send 35 quick requests with an empty body: `1..35 | % { curl.exe -s -o NUL -w "%{http_code} " -X POST $API/api/agent/chat -H "Authorization: Bearer $TOKEN" -H "content-type: application/json" -d "{}" }`. Expect `400` about 30 times, then `429`.
3. Within the same minute, from network B (a phone on mobile data, same token) send one such request. **`400`** means each client has its own bucket: keep the value. **`429`** means everyone shares a bucket: set `TRUST_PROXY=2`, redeploy, repeat.

Trade-off: with `2` on a platform that really has one hop, a client can forge `X-Forwarded-For` to dodge the rate limit (this limiter is abuse protection, not authentication; every protected route still needs a bearer token).

## 6. Frontend (Netlify)

Netlify runs Next.js 16 through its own OpenNext adapter **automatically** ("zero configuration"; supports Next.js 13.5 and later). **Do not add `@netlify/plugin-nextjs`.** The browser calls the API directly (REST and SSE), so no Netlify function sits in the chat stream's path.

`apps/web/netlify.toml` sets `NODE_VERSION = "22"` and the build command `npm run build -w @twiggy/web` (resolves the workspace by name from the repository root or from `apps/web`).

| Netlify UI setting | Value |
|---|---|
| Repository | `PrinceRaghav865037/TwiggyAI`, branch `main` (linked; a push to `main` starts a production build) |
| **Package directory** | `apps/web` (UI only; cannot be set in the toml) |
| Base directory | *(empty)* |
| Build command | `npm run build -w @twiggy/web` (same as `apps/web/netlify.toml`) |
| Publish directory | `apps/web/.next` |
| Environment variable, **Builds** scope | `NEXT_PUBLIC_API_URL` = the Render URL, **no trailing slash**. Public by design: never put a secret in a `NEXT_PUBLIC_*` variable. |

The first five rows (repository, package directory, base directory, build command, publish directory) are the values actually configured on the site, read through the Netlify API on 2026-12-25 (`repo_url`, `repo_branch`, `package_path`, `base`, `cmd`, `dir`; builds not stopped). `NEXT_PUBLIC_API_URL` was set and read back with the Netlify CLI on 2026-12-23. Whether `apps/web/.next` is required or merely accepted alongside the adapter was not tested.

* `NEXT_PUBLIC_API_URL` is **inlined at build time**; changing it needs a new build. A Netlify build without it **fails on purpose** (`apps/web/next.config.mjs`) rather than shipping a site that calls `localhost`.
* **Order:** the Render URL is needed for the Netlify build; the Netlify URL is then needed for Render's `CORS_ORIGINS` (restart the API after setting it).
- [ ] Netlify deploy previews have different origins: add them to `CORS_ORIGINS` or test only the production URL.
- [ ] **Incognito test:** register, Explore, ask Genie, add, preview, confirm, My Orders timeline, cancel.
- [ ] Settings shows the live `/mcp` URL and can generate an MCP token.

## 7. Record the facts here once they are true

| Item | Value | Verified on |
|---|---|---|
| API URL | https://twiggy-api-ri60.onrender.com (`/health` returned 200) | 2026-12-23, 2026-12-24 |
| MCP URL | https://twiggy-api-ri60.onrender.com/mcp (`POST` without a token returned 401; **tool calls not verified**) | 2026-12-23 |
| Web URL | https://twiggy-genie-658.netlify.app (`/` and `/login` returned HTTP 200; no browser flow run on it). Production deploy `6b2e5ab8` = commit `a705cb7`, state `ready`, per the Netlify API | 2026-12-24 (pages), 2026-12-26 (deploy) |
| Cold start (free plan) | first request after a long idle about 38 s in a single measurement (an estimate: allow a minute or more), then about 0.3 s | 2026-12-24 |
| Production database | existing Supabase project (decision 2026-12-23); migration and seed already applied, see section 1 | 2026-12-23 (read-only checks) |
| `mcp-inspector-check` against the live URL | _not run_ | |
| Live evaluation run | _not run_ | |
| `TRUST_PROXY` value that works | _unknown_ | |

## 8. Pre-submission

- [ ] GitHub repository is public and contains no `.env`, key, token or database host (search the history, not just the tree).
- [x] `.env.example` has placeholders only (secret scans of the working tree and the pushed history found no real key, password, host or project reference, 2026-12-23 and 2026-12-25).
- [ ] README states the real live URLs and the real numbers from the live run.
- [ ] The 8 tool names and `POST /api/eval/token` match the brief exactly.
- [ ] `docs/mcp-verification.json` regenerated against the live URL.
- [ ] Walkthrough rehearsed (outline below).

## Walkthrough outline (20 minutes)

1. **The problem and the one rule** (2 min): the model is never trusted; rules live in backend code.
2. **Architecture** (3 min): `ARCHITECTURE.md` system diagram; REST and MCP share `services/`.
3. **Live demo** (5 min): peanut allergy and veg diet; ask Genie; tool trace; preview; explicit confirm; tracking and cancel.
4. **Confirmation security** (3 min): sequence diagram; the atomic consume; tests for expiry, reuse, cart change, other user, races.
5. **Guardrails and prompt injection** (3 min): eligibility function, each layer calling it, the 8 injected restaurants, plain-text rendering.
6. **MCP from an external client** (2 min): Inspector against `/mcp`, auth failures, the 8 tools.
7. **Evaluation honesty** (2 min): 35/40 on the 2026-12-23 run (earlier prompt and parser, **not rerun on the latest code**), 0 violations, the failures and why, variance across runs.
