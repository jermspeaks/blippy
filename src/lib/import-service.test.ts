/* eslint-disable @typescript-eslint/no-require-imports */
import { beforeAll, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  const dir = require("fs").mkdtempSync(
    require("path").join(require("os").tmpdir(), "blippy-import-test-")
  );
  process.env.DATABASE_URL = `file:${require("path").join(dir, "t.db")}`;
});

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/og", () => ({
  fetchLinkMetadata: vi.fn(async () => ({
    title: "Remote title",
    description: "remote description",
    imageUrl: null,
    siteName: "remote.test",
  })),
}));
vi.mock("@/lib/ai/organize", () => ({ organizeLinks: vi.fn(async () => new Map()) }));
vi.mock("@/actions/settings", () => ({
  getAiConfig: vi.fn(async () => ({ provider: "openai", model: "m" })),
  getJevMode: vi.fn(async () => "off"),
}));
vi.mock("@/lib/ai/providers", () => ({
  getApiKey: () => "key",
  providerInfo: { openai: { envKey: "OPENAI_API_KEY" } },
}));

import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { blips, blipGroups, spaces } from "@/db/schema";
import { fetchLinkMetadata } from "@/lib/og";
import { organizeLinks } from "@/lib/ai/organize";
import { importItems, uuidFromUrl } from "./import-service";

beforeAll(() => {
  migrate(db, { migrationsFolder: "drizzle" });
  db.insert(spaces)
    .values({ id: "space-reading", name: "Reading", createdAt: new Date() })
    .run();
});

describe("structured agent import", () => {
  it("stores caller metadata with no OG fetch and no LLM call", async () => {
    vi.clearAllMocks();
    const result = await importItems([
      {
        id: "11111111-1111-4111-8111-111111111111",
        url: "https://example.com/a",
        title: "My title",
        summary: "My summary",
        group: "AI",
        space: "Reading",
      },
    ]);

    expect(result).toMatchObject({ ok: true, created: 1, duplicates: 0, failed: [] });
    expect(fetchLinkMetadata).not.toHaveBeenCalled();
    expect(organizeLinks).not.toHaveBeenCalled();

    const [row] = await db.select().from(blips).where(eq(blips.url, "https://example.com/a"));
    expect(row).toMatchObject({ title: "My title", summary: "My summary", spaceId: "space-reading" });
    expect(row.groupId).toBeTruthy();
    expect(row.routedReason).toContain("Imported by agent");
    const groups = await db.select().from(blipGroups).where(eq(blipGroups.label, "AI"));
    expect(groups).toHaveLength(1);
  });

  it("is idempotent by caller id and by URL", async () => {
    vi.clearAllMocks();
    const id = "22222222-2222-4222-8222-222222222222";
    const first = await importItems([{ id, url: "https://example.com/b", title: "B" }]);
    expect(first.ok && first.created).toBe(1);

    const second = await importItems([
      { id, url: "https://example.com/c", title: "C" },
      { url: "https://example.com/b", title: "B again" },
    ]);
    expect(second.ok && second.created).toBe(0);
    expect(second.ok && second.duplicates).toBe(2);
  });

  it("reports unknown spaces per item without losing the good ones", async () => {
    vi.clearAllMocks();
    const result = await importItems([
      { url: "https://example.com/good", title: "Good" },
      { url: "https://example.com/bad", title: "Bad", space: "Does not exist" },
    ]);
    expect(result.ok && result.created).toBe(1);
    expect(result.ok && result.failed).toEqual([
      { index: 1, error: 'Unknown space "Does not exist"' },
    ]);
  });

  it("derives a stable uuid from a URL", () => {
    const a = uuidFromUrl("https://example.com/stable");
    const b = uuidFromUrl("https://example.com/stable");
    expect(a).toBe(b);
    expect(a).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });
});
