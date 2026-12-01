import { db } from "@/db";
import { blips, blipGroups, routingEvents } from "@/db/schema";

/**
 * The single write boundary for imports. Locally this is a better-sqlite3
 * transaction; on Cloudflare/D1 it will become a Drizzle `db.batch()` call.
 * Keeping it here means the import service does not depend on either driver.
 */
export type ImportWrite = {
  groups: (typeof blipGroups.$inferInsert)[];
  blips: (typeof blips.$inferInsert)[];
  events: (typeof routingEvents.$inferInsert)[];
};

export function saveImportRows(data: ImportWrite): void {
  db.transaction((tx) => {
    if (data.groups.length) tx.insert(blipGroups).values(data.groups).run();
    if (data.blips.length) tx.insert(blips).values(data.blips).run();
    if (data.events.length) tx.insert(routingEvents).values(data.events).run();
  });
}
