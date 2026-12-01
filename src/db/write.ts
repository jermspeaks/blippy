import { db, isD1 } from "@/db";
import { blips, blipGroups, routingEvents } from "@/db/schema";

/**
 * The single write boundary for imports. Locally this is a better-sqlite3
 * transaction; on Cloudflare/D1 it uses Drizzle's `batch()`.
 */
export type ImportWrite = {
  groups: (typeof blipGroups.$inferInsert)[];
  blips: (typeof blips.$inferInsert)[];
  events: (typeof routingEvents.$inferInsert)[];
};

type BatchDb = { batch: (statements: unknown[]) => Promise<unknown> };

export async function saveImportRows(data: ImportWrite): Promise<void> {
  if (isD1()) {
    const statements: unknown[] = [];
    if (data.groups.length) statements.push(db.insert(blipGroups).values(data.groups));
    if (data.blips.length) statements.push(db.insert(blips).values(data.blips));
    if (data.events.length) statements.push(db.insert(routingEvents).values(data.events));
    if (statements.length) await (db as unknown as BatchDb).batch(statements);
    return;
  }

  db.transaction((tx) => {
    if (data.groups.length) tx.insert(blipGroups).values(data.groups).run();
    if (data.blips.length) tx.insert(blips).values(data.blips).run();
    if (data.events.length) tx.insert(routingEvents).values(data.events).run();
  });
}
