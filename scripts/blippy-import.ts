#!/usr/bin/env -S npx tsx
/**
 * Thin CLI for the Blippy agent import API.
 *
 *   export BLIPPY_BASE_URL=https://blippy.example.com
 *   export BLIPPY_TOKEN=<IMPORT_API_TOKEN>
 *   npx tsx scripts/blippy-import.ts --file links.json
 *   cat links.json | npx tsx scripts/blippy-import.ts --dry-run
 *
 * The server validates the payload; this script only shapes the request.
 */

type Args = {
  file?: string;
  dryRun: boolean;
  organize: boolean;
  fetchMetadata: boolean;
};

const USAGE = `Usage: blippy-import [--file <path>] [--dry-run] [--organize] [--fetch-metadata]

Reads a JSON body of { "items": [...] } (or a bare array) from --file or stdin.
Env: BLIPPY_BASE_URL (default http://localhost:6900), BLIPPY_TOKEN (required).
`;

function parseArgs(argv: string[]): Args {
  const args: Args = { dryRun: false, organize: false, fetchMetadata: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--file") {
      if (!argv[i + 1]) fail("--file needs a path");
      args.file = argv[++i];
    } else if (arg === "--dry-run") {
      args.dryRun = true;
    } else if (arg === "--organize") {
      args.organize = true;
    } else if (arg === "--fetch-metadata") {
      args.fetchMetadata = true;
    } else if (arg === "--help" || arg === "-h") {
      process.stdout.write(USAGE);
      process.exit(0);
    } else {
      fail(`Unknown argument: ${arg}`);
    }
  }
  return args;
}

function fail(message: string): never {
  console.error(`blippy-import: ${message}`);
  console.error(USAGE);
  process.exit(1);
}

async function readInput(file?: string): Promise<string> {
  if (file) {
    const { readFile } = await import("node:fs/promises");
    return readFile(file, "utf8");
  }
  if (process.stdin.isTTY) fail("No input: pass --file or pipe JSON to stdin.");
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks).toString("utf8");
}

function toPayload(text: string): { items: unknown[] } {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    fail("Input is not valid JSON");
  }
  const items = Array.isArray(json)
    ? json
    : json && typeof json === "object" && Array.isArray((json as { items?: unknown }).items)
      ? (json as { items: unknown[] }).items
      : null;
  if (!items) fail('Expected a JSON array or an object with an "items" array');
  if (items.length === 0) fail("No items to import");
  if (items.length > 100) fail("At most 100 items per request");
  return { items };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const payload = toPayload(await readInput(args.file));
  const body = {
    items: payload.items,
    options: { fetchMetadata: args.fetchMetadata, organize: args.organize },
  };

  if (args.dryRun) {
    console.log(JSON.stringify({ dryRun: true, ...body }, null, 2));
    return;
  }

  const token = process.env.BLIPPY_TOKEN;
  if (!token) fail("BLIPPY_TOKEN is required");
  const base = (process.env.BLIPPY_BASE_URL ?? "http://localhost:6900").replace(/\/$/, "");

  // Cloudflare Access service token, if the hostname is behind Zero Trust.
  // These are Access credentials, distinct from BLIPPY_TOKEN (the app bearer token).
  const accessId = process.env.CF_ACCESS_CLIENT_ID;
  const accessSecret = process.env.CF_ACCESS_CLIENT_SECRET;
  if (Boolean(accessId) !== Boolean(accessSecret)) {
    fail("Set both CF_ACCESS_CLIENT_ID and CF_ACCESS_CLIENT_SECRET, or neither");
  }
  const accessHeaders: Record<string, string> =
    accessId && accessSecret
      ? { "CF-Access-Client-Id": accessId, "CF-Access-Client-Secret": accessSecret }
      : {};

  let response: Response;
  try {
    response = await fetch(`${base}/api/import`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        ...accessHeaders,
      },
      body: JSON.stringify(body),
    });
  } catch (err) {
    console.error(`blippy-import: request failed: ${err instanceof Error ? err.message : err}`);
    process.exit(1);
  }

  const text = await response.text();
  let result: unknown;
  try {
    result = JSON.parse(text);
  } catch {
    result = text;
  }

  if (!response.ok) {
    console.error(`blippy-import: server returned ${response.status}`);
    console.error(typeof result === "string" ? result : JSON.stringify(result, null, 2));
    process.exit(1);
  }

  console.log(JSON.stringify(result, null, 2));
  const failed = (result as { failed?: unknown[] })?.failed;
  if (Array.isArray(failed) && failed.length > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
