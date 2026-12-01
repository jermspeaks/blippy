#!/usr/bin/env -S npx tsx
/**
 * Dump local SQLite data to SQL files for a one-time backfill into remote D1.
 *
 *   npx tsx scripts/d1-backfill.ts [dbPath] [outDir]
 *   for f in .d1-backfill/*.sql; do npx wrangler d1 execute blippy --remote --file="$f" -y; done
 *
 * Emits one file per table in FK-safe order, using INSERT OR IGNORE so rows
 * that already exist in D1 (e.g. blips captured in the cloud before the
 * backfill) are preserved. Does not emit schema or __drizzle_migrations.
 */

import Database from "better-sqlite3";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

const dbPath = process.argv[2] ?? "blippy.db";
const outDir = process.argv[3] ?? ".d1-backfill";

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
  const rows = db.prepare(`SELECT * FROM "${table}"`).all() as Record<string, unknown>[];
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
