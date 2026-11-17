"use server";

import { db } from "@/db";
import {
  blips,
  bookDetails,
  bookReading,
  readingStatuses,
  spaces,
  type Blip,
  type BookDetails,
  type ReadingStatus,
} from "@/db/schema";
import { and, desc, eq, sql } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { z } from "zod";

export type ShelfBook = { blip: Blip; book: BookDetails | null; status: ReadingStatus };

/** Active book blips in book spaces, joined with details and reading progress (no progress row = unread). */
function shelfQuery() {
  return db
    .select({
      blip: blips,
      book: bookDetails,
      status: sql<ReadingStatus>`coalesce(${bookReading.status}, 'unread')`,
    })
    .from(blips)
    .innerJoin(spaces, eq(blips.spaceId, spaces.id))
    .leftJoin(bookDetails, eq(bookDetails.blipId, blips.id))
    .leftJoin(bookReading, eq(bookReading.blipId, blips.id))
    .where(and(eq(spaces.kind, "book"), eq(blips.status, "active")));
}

export async function listShelfBooks(status: ReadingStatus): Promise<ShelfBook[]> {
  const rows = await shelfQuery().orderBy(desc(blips.createdAt));
  return rows.filter((r) => r.status === status);
}

export async function shelfCounts(): Promise<Record<ReadingStatus, number>> {
  const counts: Record<ReadingStatus, number> = { unread: 0, reading: 0, read: 0, archived: 0 };
  for (const r of await shelfQuery()) counts[r.status]++;
  return counts;
}

/** Set a book's reading status; "read" records when it was finished. */
export async function setBookReadingStatus(blipId: string, status: ReadingStatus) {
  const parsed = z.enum(readingStatuses).safeParse(status);
  if (!parsed.success) return { ok: false as const, error: "Invalid status" };
  const [blip] = await db.select({ id: blips.id }).from(blips).where(eq(blips.id, blipId)).limit(1);
  if (!blip) return { ok: false as const, error: "Book not found" };
  const now = new Date();
  const values = { status: parsed.data, updatedAt: now, finishedAt: parsed.data === "read" ? now : null };
  db.insert(bookReading)
    .values({ blipId, ...values })
    .onConflictDoUpdate({ target: bookReading.blipId, set: values })
    .run();
  revalidatePath("/reading/books");
  return { ok: true as const };
}
