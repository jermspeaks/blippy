import { drizzle as drizzleBetter } from "drizzle-orm/better-sqlite3";
import { drizzle as drizzleD1 } from "drizzle-orm/d1";
import { getCloudflareContext } from "@opennextjs/cloudflare";
import { cache } from "react";
import path from "path";
import type { D1Database } from "@cloudflare/workers-types";
import type DatabaseType from "better-sqlite3";
import * as schema from "./schema";

function getDbPath(): string {
  const url = process.env.DATABASE_URL ?? "file:./blippy.db";
  const filePath = url.replace(/^file:/, "").trim();
  return path.isAbsolute(filePath)
    ? filePath
    : path.join(/* turbopackIgnore: true */ process.cwd(), filePath);
}

/**
 * Local driver is created lazily and loaded through `eval("require")` so the
 * native better-sqlite3 module is never pulled into the Workers bundle.
 * The deployed Worker only ever takes the D1 branch (DB_DRIVER=d1).
 */
function createLocalDb() {
  const Database = eval("require")("better-sqlite3") as typeof DatabaseType;
  const sqlite = new Database(getDbPath());
  return drizzleBetter(sqlite, { schema });
}

export type Db = ReturnType<typeof createLocalDb>;

let localDb: Db | undefined;
function getLocalDb(): Db {
  if (!localDb) localDb = createLocalDb();
  return localDb;
}

const getD1Db = cache(() => {
  const { env } = getCloudflareContext<{ DB: D1Database }>();
  return drizzleD1(env.DB, { schema });
});

export function isD1(): boolean {
  return process.env.DB_DRIVER === "d1";
}

/**
 * Stable handle used by all call sites. Locally it forwards to better-sqlite3;
 * on Workers it forwards to a request-scoped Drizzle D1 client.
 */
export const db: Db = new Proxy({} as Db, {
  get(_target, prop) {
    const target = (isD1() ? getD1Db() : getLocalDb()) as unknown as Record<string | symbol, unknown>;
    const value = target[prop];
    return typeof value === "function" ? value.bind(target) : value;
  },
}) as Db;
