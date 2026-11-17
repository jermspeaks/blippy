import { describe, it, expect, beforeAll, vi } from "vitest";

vi.hoisted(() => {
  const dir = require("fs").mkdtempSync(require("path").join(require("os").tmpdir(), "blippy-test-"));
  process.env.DATABASE_URL = `file:${require("path").join(dir, "t.db")}`;
});
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { blips, bookReading, spaces } from "@/db/schema";
import { listShelfBooks, setBookReadingStatus, shelfCounts } from "./book-reading";

const now = new Date();
const blip = (id: string, spaceId: string | null, extra: Partial<typeof blips.$inferInsert> = {}) =>
  db.insert(blips).values({ id, content: id, title: id, status: "active", spaceId, createdAt: now, updatedAt: now, ...extra });

beforeAll(async () => {
  migrate(db, { migrationsFolder: "drizzle" });
  await db.insert(spaces).values([
    { id: "bk", name: "Books", kind: "book", autoIntake: true, aiRouting: true, createdAt: now },
    { id: "gen", name: "Gen", kind: "general", autoIntake: true, aiRouting: true, createdAt: now },
  ]);
  await blip("b1", "bk");
  await blip("b2", "bk");
  await blip("b3", "bk", { status: "fizzled" });
  await blip("g1", "gen");
});

describe("book shelf", () => {
  it("lists only active book-space blips, unread by default", async () => {
    expect((await listShelfBooks("unread")).map((b) => b.blip.id).sort()).toEqual(["b1", "b2"]);
    expect(await shelfCounts()).toEqual({ unread: 2, reading: 0, read: 0, archived: 0 });
  });

  it("moves a book between statuses and records the finish time", async () => {
    expect(await setBookReadingStatus("b1", "reading")).toEqual({ ok: true });
    expect((await listShelfBooks("reading")).map((b) => b.blip.id)).toEqual(["b1"]);
    await setBookReadingStatus("b1", "read");
    const [row] = await db.select().from(bookReading).where(eq(bookReading.blipId, "b1"));
    expect(row.finishedAt).toBeInstanceOf(Date);
    await setBookReadingStatus("b1", "unread");
    expect((await db.select().from(bookReading).where(eq(bookReading.blipId, "b1")))[0].finishedAt).toBeNull();
    expect(await shelfCounts()).toEqual({ unread: 2, reading: 0, read: 0, archived: 0 });
  });

  it("rejects unknown books and statuses", async () => {
    expect(await setBookReadingStatus("nope", "read")).toMatchObject({ ok: false });
    expect(await setBookReadingStatus("b1", "bogus" as never)).toMatchObject({ ok: false });
  });

  it("purges progress when the blip is deleted", async () => {
    await setBookReadingStatus("b2", "reading");
    await db.delete(blips).where(eq(blips.id, "b2"));
    expect(await db.select().from(bookReading).where(eq(bookReading.blipId, "b2"))).toHaveLength(0);
  });
});
