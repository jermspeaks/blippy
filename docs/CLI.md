# Blippy import CLI

Use this from an agent harness (Claude Code, Codex, OpenCode, or anything that can run a shell command) to add blips without using the web UI or spending money on LLM calls. The agent supplies the title, summary, and group; Blippy only validates and stores them.

## How it works

```
agent harness  --JSON-->  scripts/blippy-import.ts  --HTTP-->  POST /api/import  -->  D1 / SQLite
```

- The CLI is a thin client. All validation happens on the server.
- **By default no OG metadata is fetched and no LLM is called.** Opt in with `--fetch-metadata` / `--organize` only if you want Blippy to enrich the links.
- Retries are safe: pass a stable `id`, or omit it and one is derived from the URL.

## Server setup

Set the bearer token where Blippy runs:

```bash
# Local next dev
echo 'IMPORT_API_TOKEN="a-long-random-string"' >> .env.local

# Deployed Worker (do this once)
npx wrangler secret put IMPORT_API_TOKEN
```

The token is never stored in the database or sent to the browser. The same value is used by the CLI as `BLIPPY_TOKEN`.

## Client setup

```bash
export BLIPPY_BASE_URL="https://blippy.05152024.xyz"   # or http://localhost:6900 locally
export BLIPPY_TOKEN="a-long-random-string"

# Only if the hostname is behind Cloudflare Access / Zero Trust:
export CF_ACCESS_CLIENT_ID="<access-service-token-client-id>"
export CF_ACCESS_CLIENT_SECRET="<access-service-token-client-secret>"
```

`BLIPPY_TOKEN` is the app's `IMPORT_API_TOKEN`. The `CF_ACCESS_*` pair is the **Access service token**, a different credential that gets you through the Zero Trust login wall. Set both or neither.

See `.env.example` and `.dev.vars.example` for templates.

## JSON payload

A bare array or an object with an `items` array both work:

```json
{
  "items": [
    {
      "id": "9c2d0cd4-6f1e-4a1b-9d8f-1a2b3c4d5e6f",
      "url": "https://example.com/article",
      "title": "A useful article",
      "summary": "Why it matters to me",
      "content": "[A useful article](https://example.com/article)",
      "group": "AI",
      "space": "Reading",
      "imageUrl": "https://example.com/cover.jpg",
      "siteName": "example.com"
    }
  ],
  "options": { "fetchMetadata": false, "organize": false }
}
```

| Field | Required | Notes |
| --- | --- | --- |
| `id` | no | UUID. Use a stable one (e.g. derived from the URL) so retries are idempotent. |
| `url` | yes | http(s) only. Duplicate URLs are skipped. |
| `title` | no | If omitted, the hostname is used unless enrichment is enabled. |
| `summary` | no | Max 2000 chars. |
| `content` | no | Markdown; defaults to `[title](url)`. |
| `group` | no | Existing group label, or a new one (created automatically). |
| `space` | no | **Must already exist.** Get valid names from `GET /api/meta`; unknown names fail only that item. |
| `imageUrl`, `siteName` | no | Optional link-card metadata. |

Limits: 1–100 items per request, 1 MB payload.

## CLI usage

```bash
# From a file
npm run import -- --file links.json

# From stdin (handy for agents)
cat links.json | npm run import

# Preview without writing anything
cat links.json | npm run import -- --dry-run

# Optional paid/network enrichment
npm run import -- --file links.json --fetch-metadata --organize
```

Flags: `--file <path>`, `--dry-run`, `--fetch-metadata`, `--organize`, `--help`.

Response (stdout):

```json
{
  "ok": true,
  "created": 1,
  "duplicates": 0,
  "failed": [],
  "groups": 0,
  "warnings": []
}
```

Exit code is `0` on success, `1` on request failure or if **any item failed**. Partial failures are reported per item in `failed` — retry only those.

## Direct HTTP (for harnesses without a shell tool)

```bash
curl -X POST "$BLIPPY_BASE_URL/api/import" \
  -H "Authorization: Bearer $BLIPPY_TOKEN" \
  -H "CF-Access-Client-Id: $CF_ACCESS_CLIENT_ID" \
  -H "CF-Access-Client-Secret: $CF_ACCESS_CLIENT_SECRET" \
  -H 'Content-Type: application/json' \
  -d '{"items":[{"url":"https://example.com/article","title":"A useful article"}]}'
```

Useful endpoints:

- `GET /api/meta` — spaces and group labels (bearer token required).
- `GET /api/feed` — current feed blips (currently public).
- `POST /api/import` — the ingestion endpoint described above.

## Using it from specific harnesses

All harnesses follow the same pattern:

1. Read credentials from the environment (`BLIPPY_BASE_URL`, `BLIPPY_TOKEN`). Never write the token into a file, prompt, or commit.
2. Build the JSON payload with the fields above. Check group/space names with `/api/meta` if needed.
3. Run `--dry-run` first if you want to review the payload.
4. Run the import and report `created` / `duplicates` / `failed` back to the user.

### Claude Code

Add this to the project's `CLAUDE.md` (or a project memory) so Claude knows the workflow:

```md
## Saving links to Blippy

When the user asks to save links to Blippy:

1. Read `BLIPPY_BASE_URL` and `BLIPPY_TOKEN` from the environment. Never print or commit the token.
2. Build a JSON object with an `items` array. Each item needs `url`; add `title`, `summary`, `group`, and `space` when known.
3. Use `GET /api/meta` with `Authorization: Bearer $BLIPPY_TOKEN` to check valid space/group names.
4. Run `npm run import -- --dry-run`, then `npm run import` with the same JSON piped to stdin.
5. Report created, duplicates, and failed items. Do not pass --organize or --fetch-metadata unless asked.
```

Optional reusable slash command — `.claude/commands/blippy-import.md`:

```md
---
description: Save the links from this conversation to Blippy
---

Collect the links we discussed into a JSON `items` array (url, title, summary, group, space).
Check `GET /api/meta` for valid space names. Run `npm run import -- --dry-run` first, then
`npm run import`. Report the created/duplicates/failed counts. Never print BLIPPY_TOKEN.
```

Invoke with `/blippy-import`.

### OpenAI Codex CLI

Codex reads project instructions from `AGENTS.md` (this repo already has one). Add a short section:

```md
## Blippy import CLI

To save links to Blippy, write a temporary JSON file in the system temp directory with an
`items` array, then run:

  npm run import -- --file /tmp/blippy-links.json

Use environment variables BLIPPY_BASE_URL and BLIPPY_TOKEN; never inline the token in the file
or command output. Check `GET /api/meta` for valid space names. Delete the temp file afterward.
```

You can also put the same instructions in `~/.codex/instructions.md` for global use (check your installed Codex version's supported instruction paths).

### OpenCode

This repo already has `AGENTS.md`. Add the same "Blippy import CLI" section there, or save it as a skill so it can be invoked explicitly. OpenCode can run shell commands, so the stdin pattern works directly:

```bash
printf '%s' '{"items":[{"url":"https://example.com/x","title":"X"}]}' | npm run import
```

If you use a subagent, give it the same constraints: read env vars, don't print the token, use `--dry-run` first, report per-item failures.

### Other harnesses (Cursor, Windsurf, Aider, custom agents)

- **Shell-capable:** use the CLI commands above. Put the workflow in the harness's project instructions (`AGENTS.md`, `.cursorrules`, `.windsurfrules`, etc.).
- **HTTP-only:** call `POST /api/import` directly with the bearer header; no CLI needed.
- **Tool/function-calling harness:** expose a single `blippy_import(items)` tool whose implementation writes the JSON to a temp file and runs `npm run import -- --file`, returning the JSON result.
- **MCP-capable:** an MCP tool server is a planned follow-up; until then, use the HTTP endpoint from the tool implementation.

## Troubleshooting

| Symptom | Likely cause | Fix |
| --- | --- | --- |
| `302` to a `cloudflareaccess.com` login page | Cloudflare Access is gating the hostname | Set both `CF_ACCESS_CLIENT_ID` and `CF_ACCESS_CLIENT_SECRET`, and make sure the Access policy for the app includes that service token |
| `401 Unauthorized` | Missing/wrong `IMPORT_API_TOKEN` or `BLIPPY_TOKEN` | Set both to the same value; on Workers, `wrangler secret put IMPORT_API_TOKEN` |
| `400 Invalid payload` | Bad URL, empty `space`, >100 items, or malformed JSON | Check the `issues` array in the response |
| `Unknown space "X"` in `failed` | Space name doesn't exist | Call `/api/meta` and use an exact name, or leave `space` out |
| `duplicates > 0` | Same id or URL already imported | Expected; pass a new `id` only if it really is a new blip |
| CLI exits 1 with a JSON result | Some items failed | Inspect `failed`, fix those items, re-run |
| Empty feed after a successful import | Wrong `BLIPPY_BASE_URL` | Point it at the running dev server or deployed domain |
