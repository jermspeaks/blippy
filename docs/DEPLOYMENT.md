# Deploying Blippy to Cloudflare

Status: **deployed 2026-12-01** at `https://blippy.05152024.xyz` (version `d6247bbc-10e8-47e0-94fb-bb0700a1a0aa` at last check). This page is the runbook for redeploys and operations.

See [discovery/cloudflare-deployment.md](discovery/cloudflare-deployment.md) for the decisions and cost analysis, and [CLI.md](CLI.md) for importing blips after deployment.

## What is already in the repo

- `@opennextjs/cloudflare`, `wrangler`, and `@cloudflare/workers-types` installed.
- `wrangler.jsonc`: Worker `blippy`, Node compatibility, static assets, self-reference binding, `DB` D1 binding, and `DB_DRIVER=d1`.
- `open-next.config.ts` and `initOpenNextCloudflareForDev()` in `next.config.ts`.
- `npm run preview` and `npm run deploy` scripts.
- `public/_headers` for immutable static assets, and ignored `.open-next/`, `.dev.vars`, `.wrangler/`.
- `src/db/index.ts` routes every DB call to D1 on Workers and to the existing local `blippy.db` under `next dev`. The native SQLite driver is not bundled into the Worker.
- Import writes go through `src/db/write.ts`, which uses D1 `batch()` on Workers and a local transaction otherwise.
- Verified: `npx tsc --noEmit`, all 187 tests, OpenNext build, and `wrangler deploy --dry-run` (bundle ~2.9 MB gzipped, no native SQLite code).

## One-time Cloudflare setup

### 1. Log in and create D1

```bash
npx wrangler login
npx wrangler d1 create blippy
```

Copy the printed `database_id` into `wrangler.jsonc`, replacing `REPLACE_WITH_D1_DATABASE_ID`.

### 2. Set secrets

```bash
npx wrangler secret put IMPORT_API_TOKEN
# Only set the keys you actually use:
npx wrangler secret put OPENAI_API_KEY
npx wrangler secret put ANTHROPIC_API_KEY
npx wrangler secret put GOOGLE_BOOKS_API_KEY
npx wrangler secret put GITHUB_TOKEN
npx wrangler secret put TYPESAFE_AI_API_KEY
```

`IMPORT_API_TOKEN` is required by `POST /api/import` and `GET /api/meta`. Provider/model settings live in D1 (`app_settings`), not in secrets.

### 3. Domain

Add the route to `wrangler.jsonc` (or attach the domain in the Cloudflare dashboard):

```jsonc
"routes": [{ "pattern": "blippy.example.com", "custom_domain": true }]
```

Cloudflare creates the DNS record and certificate. Decide whether the canonical host is the apex or `www`.

### 4. Cloudflare Access exception for the agent API

If you gate the site with Cloudflare Access email OTP, Hermes cannot complete that flow. Either:

- add an Access policy exception for `/api/import*` and `/api/meta` (the app-level bearer token still protects them — simplest), or
- use an Access service token. In that case the Access **policy for the application must include the service token** (creating a token alone is not enough), and the client must send both `CF-Access-Client-Id` / `CF-Access-Client-Secret` headers plus the app bearer token. The CLI reads these from `CF_ACCESS_CLIENT_ID` and `CF_ACCESS_CLIENT_SECRET` (see [CLI.md](CLI.md)).

## Schema bootstrap (deferred by request)

Blippy currently starts with an **empty D1 database**. Until the schema is applied, DB-backed pages will fail. When you are ready (no local data is touched by this step):

```bash
# Option A: apply the existing Drizzle SQL files in order
for f in drizzle/*.sql; do npx wrangler d1 execute blippy --remote --file="$f"; done

# Option B: point Wrangler at the Drizzle folder and apply migrations
# add "migrations_dir": "drizzle" to the D1 binding in wrangler.jsonc, then:
npx wrangler d1 migrations apply blippy --remote
```

## Data backfill (done 2026-11-30)

The schema is applied and the local `blippy.db` was backfilled into D1 with
`scripts/d1-backfill.ts`:

```bash
npx tsx scripts/d1-backfill.ts blippy.db .d1-backfill
# then, in FK-safe order:
for f in .d1-backfill/spaces.sql .d1-backfill/blip_groups.sql .d1-backfill/app_settings.sql \
         .d1-backfill/blips.sql .d1-backfill/book_details.sql .d1-backfill/repo_details.sql \
         .d1-backfill/reading_items.sql .d1-backfill/routing_events.sql; do
  npx wrangler d1 execute blippy --remote --file="$f" -y
done
```

`INSERT OR IGNORE` preserves any rows captured in the cloud before the backfill.
Result: 324 local blips (+ 3 cloud-captured), 24 spaces, 23 groups, book/repo/reading
details, and 217 routing events all migrated. The script can be rerun safely (idempotent).

## Deploy and verify

```bash
npm run deploy
# If you also keep variables in the dashboard, deploy with --keep-vars instead:
# npx opennextjs-cloudflare deploy -- --keep-vars
```

Smoke test:

```bash
export BLIPPY_BASE_URL="https://blippy.example.com"
export BLIPPY_TOKEN="<IMPORT_API_TOKEN>"

curl -H "Authorization: Bearer $BLIPPY_TOKEN" "$BLIPPY_BASE_URL/api/meta"
printf '%s' '{"items":[{"url":"https://example.com/smoke","title":"Smoke"}]}' | npm run import -- --dry-run
printf '%s' '{"items":[{"url":"https://example.com/smoke","title":"Smoke"}]}' | npm run import
```

Check the dashboard for CPU time per request. Workers Free allows **10 ms CPU/request**; SSR and article extraction are the likely offenders. If you see error 1102 (`exceededCpu`), upgrade to Workers Paid ($5/month) before considering code changes. Static assets are free and unlimited.

## Local development after deployment

`npm run dev` still uses your local `blippy.db` via `better-sqlite3` (`DB_DRIVER` is unset locally), so your local data and workflow are unchanged. `npm run preview` runs the built app in the Workers runtime with local D1 state; copy `.dev.vars.example` to `.dev.vars` first and apply the schema to the local D1 if you want data there.

## Rollback and operations

```bash
npx wrangler deployments list
npx wrangler rollback <version-id>
```

Notes and limitations:

- Article extraction originally crashed on Workers because `jsdom` reads a CSS file at module load. It now uses `linkedom`, and `@/lib/article` is dynamically imported in `reading.ts` so it is not loaded on every route.
- Warm requests measured ~40–170 ms CPU, above the documented 10 ms Workers Free allowance; requests still succeeded, but expect error 1102 under load. Upgrade to Workers Paid ($5/month) if that happens.
- `reprocessLinkBlips()` is disabled on D1 for now (it still uses a better-sqlite3 transaction).
- Markdown intake and MCP for the import API are deferred; structured JSON + CLI are built.
- `/api/feed` is currently public; decide whether to protect it with the same bearer token.
- `npm run cf-typegen` is intentionally not used: generated Wrangler types clash with DOM globals. Use `cloudflare-env.d.ts`.
