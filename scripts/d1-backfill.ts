#!/usr/bin/env -S npx tsx
/**
 * Dump local SQLite data to SQL files for a one-time backfill into remote D1.
 *
 *   npx tsx scripts/d1-backfill.ts [dbPath] [outDir] [--since today|YYYY-MM-DD]
 *   for f in .d1-backfill/*.sql; do npx wrangler d1 execute blippy --remote --file="$f" -y; done
 *
 * Emits one file per table in FK-safe order, using INSERT OR IGNORE so rows
 * that already exist in D1 (e.g. blips captured in the cloud before the
 * backfill) are preserved. Does not emit schema or __drizzle_migrations.
 *
 * --since limits blips (and their child rows) to those created on/after the
 * given local date. Spaces, groups and settings are still emitted in full
 * (INSERT OR IGNORE, so harmless) to satisfy foreign keys.
 */

import Database from "better-sqlite3";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

const args = process.argv.slice(2);
const sinceIdx = args.indexOf("--since");
const sinceArg = sinceIdx >= 0 ? args.splice(sinceIdx, 2)[1] : undefined;
const dbPath = args[0] ?? "blippy.db";
const outDir = args[1] ?? ".d1-backfill";

// created_at is stored as unix seconds (drizzle timestamp mode).
let sinceSecs: number | null = null;
if (sinceArg) {
  const d = new Date();
  if (sinceArg !== "today") {
    const [y, m, day] = sinceArg.split("-").map(Number);
    d.setFullYear(y!, m! - 1, day!);
  }
  d.setHours(0, 0, 0, 0);
  sinceSecs = Math.floor(d.getTime() / 1000);
  console.log(`Only blips created since ${d.toString()}`);
}

// Per-table WHERE clause when --since is set.
const BLIP_IDS = `SELECT id FROM blips WHERE created_at >= ${sinceSecs}`;
const SINCE_FILTER: Record<string, string> = {
  blips: `created_at >= ${sinceSecs}`,
  book_details: `blip_id IN (${BLIP_IDS})`,
  repo_details: `blip_id IN (${BLIP_IDS})`,
  reading_items: `blip_id IN (${BLIP_IDS})`,
  reading_highlights: `reading_item_id IN (SELECT id FROM reading_items WHERE blip_id IN (${BLIP_IDS}))`,
  book_reading: `blip_id IN (${BLIP_IDS})`,
  routing_events: `created_at >= ${sinceSecs}`,
};

// Parents before children (see src/db/schema.ts foreign keys).
const TABLES = [
  "spaces",
  "blip_groups",
  "app_settings",
  "routing_rules",
  "blips",
  "book_details",
  "repo_details",
  "reading_items",
  "reading_highlights",
  "book_reading",
  "routing_events",
];

function sqlValue(value: unknown): string {
  if (value === null || value === undefined) return "NULL";
  if (typeof value === "number" || typeof value === "bigint") return String(value);
  if (Buffer.isBuffer(value)) return `X'${value.toString("hex")}'`;
  return `'${String(value).replaceAll("'", "''")}'`;
}

const db = new Database(dbPath, { readonly: true });
mkdirSync(outDir, { recursive: true });

let total = 0;
for (const table of TABLES) {
  const where = sinceSecs !== null ? SINCE_FILTER[table] : undefined;
  const rows = db.prepare(`SELECT * FROM "${table}"${where ? ` WHERE ${where}` : ""}`).all() as Record<string, unknown>[];
  if (rows.length === 0) {
    console.log(`${table}: 0 rows, skipped`);
    continue;
  }
  const cols = Object.keys(rows[0]!);
  const colList = cols.map((c) => `"${c}"`).join(", ");
  const statements = rows.map(
    (row) =>
      `INSERT OR IGNORE INTO "${table}" (${colList}) VALUES (${cols
        .map((c) => sqlValue(row[c]))
        .join(", ")});`,
  );
  const file = path.join(outDir, `${table}.sql`);
  writeFileSync(file, statements.join("\n") + "\n");
  total += rows.length;
  console.log(`${table}: ${rows.length} rows -> ${file}`);
}
console.log(`Done: ${total} rows across ${TABLES.length} tables in ${outDir}/`);
