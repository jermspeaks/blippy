# Agent import API and CLI

- **Status:** Built (v1: JSON API + CLI; markdown/MCP later)
- **Date started:** 2026-11-30
- **Related:** [Cloudflare deployment](cloudflare-deployment.md), [AI link import](ai-link-import.md), [DATA_MODEL.md](../DATA_MODEL.md), `src/actions/capture.ts`, `src/app/api/feed/route.ts`
- **Owner note:** Alternative/complement to the hosting plan. No schema changes or data migration are in scope.

## Goal

Give an external agent harness (Hermes) a stable, authenticated way to add blips to Blippy — over HTTP and through a thin CLI — **without requiring a paid LLM call on the Blippy side**. The agent supplies titles/summaries/group labels itself; Blippy validates and stores them. Keep the existing UI capture flow working unchanged.

Concrete example: Hermes collects links during a session, writes `links.json` with titles and group names, then runs `blippy-import --file links.json`. Blippy returns per-item results; no OpenAI/Anthropic call is made.

## Decisions

- **The public surface is route handlers under `/api`, not server actions.** Server action IDs are build-specific, not a stable external contract, and today's actions are unauthenticated. The only existing handler (`GET /api/feed`) stays, but new ingest endpoints get explicit auth.
- **Confirmed integration style: Hermes invokes shell commands and emits structured JSON.** So v1 priority is the CLI + `POST /api/import` with JSON items; markdown intake and MCP are deferred.
- **Two intake modes, one shared service:**
  - `POST /api/import` (v1) — structured JSON items. Default `options.fetchMetadata: false` and `options.organize: false`, so no OG fetch and no LLM call. The caller provides `title`, `summary`, `group`, `space`, etc.
  - `POST /api/import/markdown` (later) — raw markdown, reusing today's `extractLinks` + enrichment path. Opt-in `fetchMetadata`/`organize` flags; defaults off for cost control. This is for parity with UI capture.
  - Both call a new `src/lib/import-service.ts`; the UI action `importMarkdown()` delegates to the same service. No DB writes in route handlers.
- **Bearer-token auth: `IMPORT_API_TOKEN`.** Set as a Worker secret (and in `.env.local` for local runs), compared with a timing-safe SHA-256 digest. One token in v1; rotation = replace the secret. Apply to `/api/import*` and `/api/meta`, and ideally to `/api/feed` too (it currently exposes data to anyone).
- **Cloudflare Access needs an API exception.** The hosting plan gates the whole domain with Access email OTP, which an agent cannot complete. Recommended: exclude `/api/import*`, `/api/meta`, and `/api/feed` from the Access policy and rely on the app-level bearer token. Alternative: issue an Access service token to Hermes and send `CF-Access-Client-Id` / `CF-Access-Client-Secret` headers in addition to the bearer token (defense in depth, more setup).
- **Idempotent, per-item results.** Caller may supply `id` (UUID); otherwise a deterministic UUID derived from the URL is used. Dedupe by `id` first, then exact `url`. Batch limit 100 items / 1 MB payload. Response reports `created`, `duplicates`, and per-item `failed` entries so one bad link doesn't discard the batch.
- **No schema changes.** Reuse `blips`, `blipGroups`, `spaces`, and `routingEvents`. Caller-supplied group/space names resolve against existing rows, creating a pending group when new (same resolver as UI capture). An optional `blips.source` column to distinguish agent imports is a later idea, not v1.
- **Refactor the transaction boundary.** Import writes go through `src/db/write.ts` (`saveImportRows`), which isolates the `db.transaction(...)` call so deployment can swap it for Drizzle's D1 `db.batch(...)`. `reprocessLinkBlips()` in `src/actions/capture.ts` still calls `db.transaction` directly; that is the remaining D1 work.
- **CLI is the primary interface and a thin client, not a second implementation.** `scripts/blippy-import.ts` runs with `tsx` (already a devDependency), uses global `fetch`, reads JSON from a file or stdin, and prints a JSON summary to stdout. Config: `BLIPPY_BASE_URL`, `BLIPPY_TOKEN`. Flags: `--dry-run`, `--organize`, `--fetch-metadata`; markdown input is a later flag. Publishable `bin` later if Hermes benefits.
- **MCP is an optional later phase, not part of v1.** A small server could expose `blippy_import` and `blippy_list_groups` over the same HTTP API, but Hermes uses shell commands, so there is no need yet.
- **Cost controls are defaults, not suggestions.** Structured imports skip OG fetch and AI unless explicitly requested. A hard cap on batch size, payload size, and optional AI use keeps Free-tier subrequests/CPU predictable. When organization is wanted, point Blippy at the free Workers AI provider from the hosting plan, or let Hermes do it with its own model.

## Open questions

- Should `/api/feed` become token-protected? It is currently public; protecting it is safer but might break any existing consumer.
- Access exception vs. Access service token for the agent (see Decisions).
- Are per-agent tokens needed, or is one rotating token enough for v1?
- Should `GET /api/meta` (spaces + group labels) be included so the agent can pick valid names without guessing? Recommended yes — small and cheap.
- URL normalization for dedupe: exact match only in v1, or normalize trailing slash/case/query? Exact is simpler; note as a possible follow-up.

## Design

### Wire format

```
POST /api/import
Authorization: Bearer <IMPORT_API_TOKEN>
Content-Type: application/json

{
  "items": [
    {
      "id": "3f2b1c80-...",
      "url": "https://example.com/article",
      "title": "An article worth keeping",
      "summary": "Short reason it matters",
      "content": "[An article worth keeping](https://example.com/article)",
      "group": "AI",
      "space": "Reading",
      "imageUrl": null,
      "siteName": "example.com"
    }
  ],
  "options": { "fetchMetadata": false, "organize": false }
}
```

Response (HTTP 200 even with partial failures):

```
{
  "ok": true,
  "created": 1,
  "duplicates": 0,
  "failed": [],
  "warnings": []
}
```

`GET /api/meta` (same auth) returns `spaces: [{id, name, kind}]` and `groups: [{id, label, spaceId}]` so the agent can choose valid names.

### Files

| File | Change |
| --- | --- |
| `src/lib/validations.ts` | Add Zod schemas: `importItemSchema`, `importBatchSchema` (max 100, 1 MB), `importOptionsSchema`. |
| `src/lib/api-auth.ts` (new) | Bearer-token check against `env.IMPORT_API_TOKEN` / `process.env`, timing-safe digest compare, 401 response helper. |
| `src/lib/import-service.ts` (new) | Shared ingest logic: dedupe, group/space resolution, DB adapter (`transaction` locally, `batch` on D1), per-item errors. |
| `src/actions/capture.ts` | `importMarkdown(markdown, options?)` delegates to the service; UI behavior unchanged. |
| `src/app/api/import/route.ts` (new) | `POST` handler: auth → Zod → service → JSON result. |
| `src/app/api/import/markdown/route.ts` (new, later) | Same for raw markdown input; deferred behind the JSON path. |
| `src/app/api/meta/route.ts` (new) | Authenticated spaces/groups lookup. |
| `scripts/blippy-import.ts` (new) | CLI client; `npm run import` alias. |
| `.env.example` | Add `BLIPPY_BASE_URL`, `BLIPPY_TOKEN` (client side) and note `IMPORT_API_TOKEN` (server side). |
| `wrangler.jsonc` (from hosting plan) | Add `IMPORT_API_TOKEN` secret; no new bindings. |

### Phases

1. **Contract (decided).** CLI + structured JSON; Access exception vs. service token remains to be chosen.
2. **Extract the shared service.** Move ingest logic out of `capture.ts`, add the DB adapter, keep all existing capture tests green.
3. **Add the JSON API.** Auth helper, Zod schemas, `POST /api/import` + `GET /api/meta`, per-item results. Unit tests mock `fetchLinkMetadata` and `generateJson` to assert zero calls with default options.
4. **Add the CLI.** `--dry-run` prints the validated payload without posting; stdin/file support; non-zero exit if any item fails. Test against `npm run dev`.
5. **Wire Hermes.** Example invocation/prompt in `docs/`; verify a real end-to-end import with no LLM key configured.
6. **Later:** markdown route, MCP server, published CLI package, per-token rate limiting, `blips.source`, URL normalization.

### Failure modes

| Symptom | Cause | Mitigation |
| --- | --- | --- |
| Agent gets 302/403 from Cloudflare | Access policy covers `/api/*` | Add path exception or use Access service token headers |
| 401 from app | Missing/wrong `IMPORT_API_TOKEN` | Set Worker secret and CLI `BLIPPY_TOKEN`; rotate deliberately |
| "Transaction not available" on Workers | `db.transaction` in shared code | Use the D1 `batch` adapter |
| Unexpected LLM/OG calls on import | Defaults not enforced | Assert in tests that mocks are untouched; keep options opt-in |
| Batch partially fails | Bad item or unknown group | Per-item `failed` array; caller retries only failures |
| Payload/subrequest limit hit | Too many links or `fetchMetadata: true` | 100-item and 1 MB caps; keep metadata off by default |
| Duplicate blips | URL variants (case, trailing slash) | Exact-match dedupe in v1; normalization later |

## Out of scope / later

- Data migration from local `blippy.db` (unchanged from hosting plan; still deferred).
- Full CRUD API (update/delete blips), webhooks, or public unauthenticated reads.
- App-level user auth for the UI (Cloudflare Access remains the UI gate).
- MCP server, published npm CLI, per-agent tokens, rate limiting, `blips.source`, URL normalization.
- Schema changes in v1 — no `drizzle` migration work.

## Follow-ups

- [x] Lock the v1 contract: CLI + structured JSON from Hermes.
- [x] Use a Cloudflare Access service token for agent calls (CLI sends `CF-Access-Client-Id` / `CF-Access-Client-Secret` in addition to the app bearer token).
- [x] Extract `import-service.ts` and put import writes behind `src/db/write.ts`; capture tests stay green.
- [x] Add Zod import schemas and `api-auth.ts`.
- [x] Add `/api/import` and `/api/meta` with auth and per-item results.
- [x] Add tests asserting no AI/OG calls under default options.
- [x] Add `scripts/blippy-import.ts` and `npm run import` alias.
- [x] Smoke-test API + CLI against `next dev` with no LLM key used (401, 400, 200, CLI round-trip).
- [ ] End-to-end test from Hermes to the deployed domain.
- [ ] (Later) Markdown route, MCP tool server, published CLI, rate limiting, source column.
