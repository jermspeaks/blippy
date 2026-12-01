# Deploy Blippy to Cloudflare (Workers + D1)

- **Status:** Deployed (2026-12-01) — see [DEPLOYMENT.md](../DEPLOYMENT.md)
- **Date started:** 2026-11-30
- **Related:** [Agent import API and CLI](agent-import-api.md), [ARCHITECTURE.md](../ARCHITECTURE.md), [DATA_MODEL.md](../DATA_MODEL.md), [OpenNext Cloudflare docs](https://opennext.js.org/cloudflare), [Workers limits](https://developers.cloudflare.com/workers/platform/limits/), [Workers pricing](https://developers.cloudflare.com/workers/platform/pricing/)
- **Owner note:** No migration/data backfill is in scope. The local `blippy.db` stays the source of truth until a later session.

## Goal

Host Blippy on a domain already in the user's Cloudflare account, at as close to $0/month as possible, using Cloudflare D1 for the SQLite data and Cloudflare Worker secrets for the LLM/API keys. Keep `next dev` + the existing local SQLite database working exactly as today.

Concretely: after this work, `git push` is not required — `npm run deploy` builds the Next.js app, adapts it to a Worker, and serves it at the chosen hostname, with D1 and secrets wired in. Existing local data is untouched.

## Decisions

- **Deploy to Cloudflare Workers via `@opennextjs/cloudflare`, not Pages.** The app has 11 server actions, 9 `force-dynamic` DB pages, and one route handler. A static export cannot run it; `@cloudflare/next-on-pages` is archived/deprecated and Edge-only. OpenNext runs the Node-runtime Next.js build on Workers via `nodejs_compat`, so `jsdom`, `sanitize-html`, `dns`, `net`, `Buffer`, and `randomUUID` remain usable. Next 16.4.6 is within the adapter's supported range, but verify the exact peer range at install time (`npm view @opennextjs/cloudflare peerDependencies`); earlier articles report patch-level exclusions.
- **Do not switch to `vinext` yet.** Cloudflare now recommends vinext for *new* Next.js apps, but it reimplements Next.js on Vite and is explicitly "not yet a drop-in replacement" for every app. For an existing app with D1, server actions, and heavy DOM libraries, OpenNext is the safer first deployment. Keep `npx vinext check` as a free, non-destructive compatibility probe later (see Follow-ups).
- **D1 is the production database; Drizzle's D1 driver replaces the Node `better-sqlite3` driver in production.** D1 free allowances (500 MB per DB, 5 GB per account, 5M rows read/day, 100k rows written/day) comfortably fit a personal capture tool, and the user already knows D1. Keep `better-sqlite3` for `next dev` and tests only — it is a native module and cannot run in a Worker. Consequence: `src/db/index.ts` must stop being a module-level singleton and expose a request-scoped `getDb()` (React `cache()`-wrapped, per OpenNext's Drizzle guidance); all call sites change from `db` to `getDb()`.
- **Keep the local driver in a dev/test-only module that production never imports.** Build verification includes `wrangler deploy --dry-run` plus checking the bundle contains no `better-sqlite3`. If a dynamic import leaks it into the Worker bundle, fall back to moving local DB setup behind a build-time env flag.
- **API keys are Worker secrets, never repo files or build artifacts.** `src/lib/ai/providers.ts` reads keys dynamically via `process.env[envKey]`; confirm OpenNext exposes dashboard secrets on `process.env` at runtime. If it does not (or for safety), add a small accessor that prefers `getCloudflareContext().env` and falls back to `process.env` in local dev. `DATABASE_URL` stays local-only. `.dev.vars` holds `NEXTJS_ENV=development` for Worker preview; `.env`/`.env.local` stay gitignored for `next dev`.
- **Gate the domain with Cloudflare Access (free up to 50 users) before going public.** The app has no authentication: all actions and `/api/feed` are callable by anyone, can mutate/delete data, and can spend LLM credits via `importMarkdown` / `reprocessLinkBlips`. An email one-time-PIN Access policy is zero-code and stays free; it gates the whole site, which is appropriate for a personal tool. App-level auth remains a later option if the site ever needs public read access.
- **Start on Workers Free, measure, and only upgrade to Workers Paid ($5/month) if needed.** Free gives 100k requests/day, 10 ms CPU per invocation, 50 subrequests/invocation, 128 MB memory, and 1 s startup. Cloudflare notes SSR/heavier parsing typically uses 10–20 ms CPU, so 10 ms is a real risk for this app. Network waits (LLM calls, D1, OG fetches) do **not** count toward CPU time, so capture flows are mostly fine; the CPU hotspot is article extraction (`jsdom` + `@mozilla/readability` + `sanitize-html`). If logs show Error 1102 (exceeded CPU), upgrade to Paid (30 s default CPU, no request cap) rather than rewriting the app.
- **Skip OpenNext cache bindings for v1.** There is no ISR, no `revalidateTag`, and every DB page is `force-dynamic`; the `revalidatePath` calls in server actions have no meaningful cache to invalidate today. Add `public/_headers` for immutable static assets. If caching is introduced later, use R2 incremental cache + DO queue + D1 tag cache (all have usable free tiers).
- **CLI-first deployment (`npm run deploy`), not Workers Builds.** Fewer moving parts: no build-variable duplication, secrets set once on the Worker. Workers Builds can be added later if git-driven deploys are wanted.
- **Attach the existing domain via Workers `custom_domain` routes.** Cloudflare creates the DNS record and certificate automatically. Use apex and/or `www` — decide one canonical hostname and redirect the other if desired.
- **No data/schema migration in this phase.** D1 starts empty and the local DB is untouched. Note: an empty D1 will fail queries until the schema exists, so the one-time schema bootstrap is recorded under Out of scope / later with exact commands.

## LLM costs: free options

The capture path is the only recurring LLM spender: `organizeLinks()` → `generateJson()` in `src/lib/ai/providers.ts`. Provider and model are already user-selectable in Settings (stored in `app_settings`), so adding a provider means extending `providerInfo` plus a new `ai.model.<provider>` setting — not a rewrite. API keys stay as Worker secrets; `DATABASE_URL` is unrelated.

**Recommendation: add Cloudflare Workers AI as the default free provider; keep OpenAI/Anthropic as optional paid choices.** It is the same account as hosting, needs no extra API key, has no egress cost, and Cloudflare does not train on content. On the Free plan, exceeding the daily allocation fails with an error instead of a bill — a good failure mode for a personal tool.

| Option | Free allowance (verified 2026-11-30) | Fit for Blippy | Catch |
| --- | --- | --- | --- |
| **Cloudflare Workers AI** | 10,000 Neurons/day on both Free and Paid; 300 requests/min for text generation; resets 00:00 UTC | Best fit: `ai` binding in `wrangler.jsonc`, call `env.AI.run(model, ...)` from `getCloudflareContext().env`; no extra secret. A small model (`@cf/qwen/qwen3-30b-a3b-fp8`, `@cf/zai-org/glm-4.7-flash`, `@cf/ibm-granite/granite-4.0-h-micro`) uses roughly 5–30 Neurons per organize call, i.e. hundreds of captures/day | Catalog churn; some frontier models (Kimi K2.6, GLM-5.x, DeepSeek V4, Inkling) require a paid billing method; unused Neurons do not roll over |
| **Google Gemini API** | Free tier on Gemini 3.8 Flash, 3.6 Flash, 4 Hydrogen, 3.5 Flash-Lite, 2.5 Pro, etc.; OpenAI-compatible endpoint at `generativelanguage.googleapis.com/v1beta/openai/` | Strongest free models; near drop-in for the existing fetch code | Free-tier content may be used to improve Google's products; exact RPM/RPD are per project in AI Studio (reset midnight Pacific) and have been reduced over time |
| **Groq Free** | 30 RPM / 1,000 RPD / 8K TPM / 200K TPD per model on `gpt-oss-120b`, `gpt-oss-20b`, `qwen3.8-27b`; OpenAI-compatible at `api.groq.com/openai/v1` | Good for bulk link imports; no inference data retained by default | 8K tokens/min is the first ceiling; limits are org-wide; model list changes |
| **OpenRouter `:free`** | 20 RPM, 50 RPD (1,000/day after $10 lifetime credits) | Easy fallback router (`openrouter/free` picks an available free model) | Free lineup rotates; failed attempts count toward the cap; some providers may train on prompts |
| **Mistral Free mode** | Limits shown in console | Possible | Phone verification; data-use policy less clear |
| **Cerebras / Hugging Face / GitHub Models** | Not standing free tiers (30-day trial / no free credits / retired July 2026) | Skip | — |

Implementation notes:

- Workers AI JSON Mode uses `response_format: { type: "json_schema", json_schema: {...} }`, not the OpenAI `{ type: "json_object" }` shape, and may return `JSON Mode couldn't be met`. The existing `extractJson()` fallback (first JSON object from prose) helps; keep it.
- `fetchModels()` currently calls OpenAI/Anthropic `/v1/models`; Workers AI has no equivalent model-listing endpoint, so the Settings dropdown needs a short static list of current model IDs.
- This does not cover the Jev routing call (`TYPESAFE_AI_API_KEY`). If that becomes a cost, the existing shadow-mode router could later be pointed at a free provider instead.

## Open questions

- Which hostname should be canonical — apex or `www`? Is the domain's zone in the same Cloudflare account that will host the Worker? (Required for `custom_domain: true`.)
- Will Free-tier 10 ms CPU hold for page renders and article extraction? Settled by `npm run preview` + Workers Logs CPU metrics; fallback is the $5 Paid plan.
- Does `dns.lookup` work in Workers? Docs conflict: current `node:dns` docs list only `lookupService` as unimplemented, while a 2025 changelog says `lookup`/`resolve` throw. `src/lib/og.ts:49` uses `dns.lookup(host, { all: true })` for the SSRF guard. Settle by previewing capture with a real link; fallback is `dns.promises.resolve4()` + `resolve6()` with the same `isPrivateIp` check. Each DNS query is a subrequest (50/invocation cap).
- Is an email-OTP Access gate acceptable, or is app-level auth wanted eventually? The app currently has no concept of users (`docs/FUTURE.md` lists auth as future work).
- When should the schema be applied to D1? Deferred by request; until then the deployed app cannot write.
- Should there be a separate staging Worker/domain? Not planned for v1; OpenNext supports it cheaply if wanted.

## Design

### Target architecture

```
Browser --HTTPS--> Cloudflare Access (email OTP, free)
                     |
                     v
        Worker (Next.js via @opennextjs/cloudflare)
          |       |        |          |
      ASSETS    DB(D1)   secrets    fetch -> OpenAI / Anthropic / Jev /
      (static)  (Drizzle) (keys)            Google Books / GitHub / OG sites
```

### Phase 0 — prepare

- Branch off for deployment work. `git status` currently has unrelated sidebar work in progress; keep deployment changes isolated and do not revert or overwrite it.
- Back up the current local DB (`cp blippy.db blippy.db.bak`) before any driver refactor; local dev must keep working afterward.
- Confirm adapter/Next compatibility (`npm view @opennextjs/cloudflare peerDependencies`), then log in (`npx wrangler login`).

### Phase 1 — Cloudflare resources

- `npx wrangler d1 create blippy` → record `database_id` and binding name (`DB`).
- Confirm the zone/domain and chosen hostname. No R2/KV/DO resources needed for v1.

### Phase 2 — repo changes (no migration)

| File | Change |
| --- | --- |
| `package.json` | Add `@opennextjs/cloudflare` (dependency), `wrangler` (devDependency); add `preview`, `deploy`, `cf-typegen` scripts; keep `build: next build`. |
| `wrangler.jsonc` (new) | `name`, `main: ".open-next/worker.js"`, `compatibility_date: "2026-11-30"`, `nodejs_compat`, `assets` (`directory: ".open-next/assets"`, `binding: "ASSETS"`), self service binding `WORKER_SELF_REFERENCE`, `observability.enabled: true`, `d1_databases` with `DB`, optional `routes` with `custom_domain: true`. |
| `open-next.config.ts` (new) | `defineCloudflareConfig()` with defaults. |
| `next.config.ts` | Call `initOpenNextCloudflareForDev()` from `@opennextjs/cloudflare` so bindings/preview work locally. |
| `src/db/index.ts` | Replace module-level `db` with request-scoped `getDb()` using `drizzle(env.DB, { schema })` from `getCloudflareContext().env`. Keep `better-sqlite3` in a separate local-only module. |
| All 11 `src/actions/*.ts`, DB-reading pages, `src/app/api/feed/route.ts` | `db` → `getDb()` call sites. |
| `.dev.vars` (new, gitignored) | `NEXTJS_ENV=development`. |
| `.gitignore` | Add `.open-next/`, `.dev.vars`, `.wrangler/`. |
| `public/_headers` (new) | `/_next/static/*` → `Cache-Control: public,max-age=31536000,immutable`. |
| `cloudflare-env.d.ts` (new, optional) | Hand-written minimal `CloudflareEnv` with `DB: D1Database` via `@cloudflare/workers-types`. Avoid generated `wrangler types` output: it redefines DOM globals and can break `request.json()` typing. |

### Phase 3 — local verification (before any deploy)

- `npm run dev` still serves on :6900 against the existing local SQLite DB; run `npm run test -- --run` and `npm run lint`.
- `npm run preview` builds and runs the app inside the Workers runtime with local D1 bindings. Smoke test: feed, spaces, reading, capture (one real link), settings, `/api/feed`.
- `wrangler deploy --dry-run --outdir bundled/` — check upload size, startup time, and that no native `better-sqlite3` code is bundled.
- Exercise article extraction on a long article and watch Workers Logs CPU time. This is the main evidence for Free vs Paid.

### Phase 4 — secrets and first deploy

- Set secrets with `wrangler secret put <NAME>` (or dashboard): `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `GOOGLE_BOOKS_API_KEY`, `GITHUB_TOKEN`, `TYPESAFE_AI_API_KEY`. Only set the ones actually used; keys are never stored in D1 (`app_settings` holds provider/model/options only). Use `deploy -- --keep-vars` if dashboard variables are also present.
- Create the Cloudflare Access application for the hostname with an email one-time-PIN allow policy **before or immediately after** the domain goes live.
- `npm run deploy`, then confirm the custom domain route/certificate and test in a signed-in browser.
- Verify: a settings change round-trips to D1; a capture uses the configured LLM provider; `npm run cf-typegen` is optional and should not be run if using hand-written types.

### Phase 5 — operate

- Monitor Workers Logs for Error 1102 (CPU), 1027 (daily request cap), D1 "overloaded", and subrequest-limit errors during bulk capture.
- Rollback with `wrangler deployments list` / `wrangler rollback`; version retention is 30 days / 100 versions.
- If Free limits are hit: upgrade to Workers Paid ($5/month) before considering architectural changes.

### Cost snapshot (verified 2026-11-30)

| Resource | Free | Paid | Relevance |
| --- | --- | --- | --- |
| Workers requests | 100,000/day | Unlimited (10M included, then $0.30/M) | Static assets free/unlimited |
| Workers CPU | 10 ms/request | 30 s default, up to 5 min | **Main risk**; SSR often 10–20 ms |
| Workers memory | 128 MB | 128 MB | jsdom on long articles |
| Workers subrequests | 50/invocation | 10,000 | DNS + OG fetch per captured link |
| D1 | 500 MB/DB, 5 GB total, 5M rows read/day, 100k written/day, 10 DBs | 10 GB/DB, larger quotas, $0.10/DB above 100k | Plenty for personal use |
| R2 (only if caching added later) | 10 GB-month, 1M Class A/mo | $0.015/GB-month | Not needed in v1 |
| Cloudflare Access | Free ≤ 50 users | $7/user/month | Replaces app auth |
| Cloudflare zone/domain | Existing | — | DNS + cert included |

**Expected monthly cost: $0** if CPU stays under 10 ms; **$5/month** if Workers Paid is needed. LLM provider usage is billed separately by those providers and is unaffected by this plan.

### Failure modes

| Symptom | Cause | Mitigation |
| --- | --- | --- |
| Deploy/build fails on native module | `better-sqlite3` bundled | Isolate local DB module; verify with dry-run bundle grep |
| OG fetch throws on capture | `dns.lookup` unimplemented in Workers | Use `resolve4`/`resolve6` fallback with existing `isPrivateIp` |
| Error 1102 / `exceededCpu` | SSR or article parsing > 10 ms | Upgrade to Workers Paid ($5) or profile/optimize parsing |
| Error 1027 | >100k requests/day | Paid, or route fail-open (not recommended for this app) |
| Too many subrequests during bulk capture | DNS + per-link OG fetch | Chunk `importMarkdown`; avoid huge pastes on Free |
| 500 on DB-backed pages | D1 schema not applied | Deferred schema bootstrap (see below) |
| Keys reported "not configured" | `process.env` not populated from Worker secrets | `getCloudflareContext().env` accessor with local fallback |
| Anyone can edit/delete data or spend credits | No app auth | Cloudflare Access gate before public exposure |
| TS errors like `request.json(): unknown` | Generated Wrangler types clash with DOM libs | Hand-written minimal binding types |
| Node middleware unsupported | Adding `proxy.ts` with Node APIs | Keep middleware-free; OpenNext does not yet support Node.js middleware |

## Out of scope / later

- **Schema/data migration (explicitly deferred).** D1 begins empty; apply the 17 existing `drizzle/*.sql` files when ready, either:
  - `for f in drizzle/*.sql; do npx wrangler d1 execute blippy --remote --file="$f"; done`, or
  - set `migrations_dir: "drizzle"` on the D1 binding and run `npx wrangler d1 migrations apply blippy --remote`.
  Backfill from local `blippy.db` is a separate later task. No local DB files are modified by this deployment work.
- Markdown intake and MCP for the [Agent import API and CLI](agent-import-api.md) (JSON API + CLI are already built). Its import writes are isolated in `src/db/write.ts`; `reprocessLinkBlips()` still needs the `db.transaction` → D1 `batch` swap during deployment.
- Workers Builds / GitHub-driven deploys (needs build variables + secrets duplicated in the build environment).
- OpenNext ISR cache stack (R2 + DO queue + D1 tag cache) and `revalidateTag` adoption.
- `vinext` evaluation (`npx vinext check`, then `vinext init` if it passes) once it is no longer beta.
- App-level authentication/per-user data (`docs/FUTURE.md`) if the site should be publicly readable.
- A staging Worker/domain and preview URLs.

## Follow-ups

- [ ] Decide canonical hostname and confirm zone/account.
- [ ] Branch; back up `blippy.db`.
- [x] Verify adapter peer range; install `@opennextjs/cloudflare` + `wrangler` + workers types.
- [ ] Create D1 database; record `database_id`.
- [x] Add Wrangler/OpenNext config, scripts, `.dev.vars.example`, `_headers`, `.gitignore` entries.
- [x] Route DB access through a handle in `src/db/index.ts` (D1 on Workers, local SQLite otherwise); isolate import writes in `src/db/write.ts`.
- [ ] Confirm secrets reach `process.env` at runtime; add env accessor if not.
- [ ] Verify `dns.lookup` in preview; add `resolve4`/`resolve6` fallback if needed.
- [x] Run type-check, tests, OpenNext build, and `wrangler deploy --dry-run` (no native SQLite in bundle). `npm run preview` still to be run against your account.
- [ ] Measure CPU on feed render and article extraction; decide Free vs Paid.
- [ ] (Later) Add a Workers AI provider + model setting, with OpenAI/Anthropic kept as paid options.
- [ ] Set Worker secrets; create Cloudflare Access OTP policy.
- [x] Deploy to `blippy.05152024.xyz`, attach domain, smoke test end to end (pages, feed, meta, CLI import).
- [x] Apply schema to D1 (verified: 12 tables present).
- [x] Backfill local data into D1 (2026-11-30, via `scripts/d1-backfill.ts` — 324 blips, 24 spaces, 23 groups, book/repo/reading details, 217 routing events; INSERT OR IGNORE kept the 3 cloud-captured blips; see DEPLOYMENT.md).
- [ ] (Later) Re-evaluate `vinext` and/or add Workers Builds.
