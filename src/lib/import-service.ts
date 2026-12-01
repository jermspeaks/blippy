import { db } from "@/db";
import { saveImportRows } from "@/db/write";
import {
  blips,
  blipGroups,
  spaces,
  routingEvents,
  routingRules,
  type BlipGroup,
  type RoutedBy,
  type RoutingRule,
  type Space,
} from "@/db/schema";
import { inArray } from "drizzle-orm";
import { createHash, randomUUID } from "crypto";
import { z } from "zod";
import { revalidatePath } from "next/cache";
import { extractLinks } from "@/lib/markdown-links";
import { fetchLinkMetadata, type LinkMetadata } from "@/lib/og";
import { organizeLinks, type OrganizedBlip } from "@/lib/ai/organize";
import { getApiKey, providerInfo } from "@/lib/ai/providers";
import { getAiConfig, getJevMode } from "@/actions/settings";
import { parseVideoUrl } from "@/lib/video";
import { parseBookUrl } from "@/lib/book";
import { parseRepoUrl } from "@/lib/repo";
import { hydratePendingRepos } from "@/lib/repo-hydrate";
import { resolveKindSpaces } from "@/lib/kind-spaces";
import { hydratePendingBooks, save as saveBookDetails } from "@/lib/book-hydrate";
import { confirmAiBooks, AI_BOOK_REASON } from "@/lib/book-ai";
import { pickRoute, matchRule, aiEligibleSpaces } from "@/lib/routing";
import { markNotComparable, shadowJev } from "@/lib/jev-shadow";
import { aiSpaceOptions, aiSpaceId, routingEvent } from "@/lib/route-helpers";
import type { ImportItemInput, ImportOptionsInput } from "@/lib/validations";

export const MAX_LINKS = 50;
const FETCH_CONCURRENCY = 6;
const UUID_NAMESPACE = "6ba7b811-9dad-11d1-80b4-00c04fd430c8"; // URL namespace

/** UI capture keeps today's behavior; the agent API opts out of both paid steps. */
export type ImportOptions = { fetchMetadata: boolean; organize: boolean };
const MARKDOWN_DEFAULTS: ImportOptions = { fetchMetadata: true, organize: true };
const API_DEFAULTS: ImportOptions = { fetchMetadata: false, organize: false };

const inputSchema = z.object({
  markdown: z.string().min(1, "Paste some notes first").max(200_000),
});

export type ImportResult =
  | {
      ok: true;
      created: number;
      storedInSpaces: number;
      skippedDuplicates: number;
      groups: number;
      usedAi: boolean;
      warnings: string[];
    }
  | { ok: false; error: string };

export type StructuredImportResult =
  | {
      ok: true;
      created: number;
      duplicates: number;
      failed: { index: number; error: string }[];
      groups: number;
      warnings: string[];
    }
  | { ok: false; error: string };

const EMPTY_META: LinkMetadata = {
  title: null,
  description: null,
  imageUrl: null,
  siteName: null,
};

type Enriched = { og: LinkMetadata; ai: OrganizedBlip | undefined };

async function mapLimit<T, R>(items: T[], limit: number, fn: (t: T) => Promise<R>) {
  const results: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        results[i] = await fn(items[i]);
      }
    })
  );
  return results;
}

/** Stable id for caller-supplied URLs, so retries are idempotent. */
export function uuidFromUrl(url: string): string {
  const bytes = createHash("sha1").update(UUID_NAMESPACE).update(url).digest().subarray(0, 16);
  bytes[6] = (bytes[6] & 0x0f) | 0x50;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = bytes.toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export function fallbackTitle(link: { text: string; url: string }, og: LinkMetadata) {
  if (og.title) return og.title;
  if (link.text) return link.text;
  try {
    return new URL(link.url).hostname.replace(/^www\./, "");
  } catch {
    return link.url;
  }
}

/** Fetch OG metadata (unless disabled), then optionally ask the AI to organize. */
export async function enrichLinks(
  links: { url: string; text: string; nested: boolean }[],
  warnings: string[],
  options: ImportOptions = MARKDOWN_DEFAULTS
): Promise<{
  enriched: Enriched[];
  usedAi: boolean;
  existingGroups: BlipGroup[];
  allSpaces: Space[];
  rules: RoutingRule[];
}> {
  const metas = options.fetchMetadata
    ? await mapLimit(links, FETCH_CONCURRENCY, (l) => fetchLinkMetadata(l.url))
    : links.map(() => EMPTY_META);
  const config = await getAiConfig();
  const existingGroups = await db.select().from(blipGroups);
  const allSpaces = await db.select().from(spaces);
  const rules = await db.select().from(routingRules);
  // Space names are preferred labels, so related links land in the matching space.
  const preferredLabels = Array.from(
    new Set([...existingGroups.map((g) => g.label), ...allSpaces.map((x) => x.name)])
  );
  let organized = new Map<number, OrganizedBlip>();
  let usedAi = false;
  if (options.organize && getApiKey(config.provider)) {
    try {
      organized = await organizeLinks(
        config,
        links.map((l, i) => ({
          id: i,
          url: l.url,
          linkText: l.text,
          nested: l.nested,
          og: metas[i],
        })),
        preferredLabels,
        aiSpaceOptions(allSpaces)
      );
      usedAi = true;
    } catch (err) {
      console.error("AI organize failed", err);
      warnings.push(
        `AI step failed (${err instanceof Error ? err.message.slice(0, 160) : "unknown error"}); used page metadata instead.`
      );
    }
  } else if (options.organize) {
    warnings.push(
      `No ${providerInfo[config.provider].envKey} set, so blips use page metadata without AI summaries or grouping.`
    );
  }
  return {
    enriched: metas.map((og, i) => ({ og, ai: organized.get(i) })),
    usedAi,
    existingGroups,
    allSpaces,
    rules,
  };
}

/**
 * Map AI group labels to group ids, creating (pending) groups for new labels.
 * A new group whose label matches a space name is linked to that space.
 */
export function makeGroupResolver(existingGroups: BlipGroup[], allSpaces: Space[], now: Date) {
  const idByLabel = new Map(existingGroups.map((g) => [g.label.toLowerCase(), g.id]));
  const spaceByGroup = new Map(existingGroups.map((g) => [g.id, g.spaceId]));
  const spaceById = new Map(allSpaces.map((x) => [x.id, x]));
  const spaceByName = new Map(allSpaces.map((x) => [x.name.toLowerCase(), x]));
  const pending: {
    id: string;
    label: string;
    spaceId: string | null;
    createdAt: Date;
  }[] = [];
  return {
    pending,
    resolve(label: string | null | undefined): string | null {
      if (!label) return null;
      const key = label.toLowerCase();
      if (!idByLabel.has(key)) {
        const id = randomUUID();
        const spaceId = spaceByName.get(key)?.id ?? null;
        idByLabel.set(key, id);
        spaceByGroup.set(id, spaceId);
        pending.push({ id, label, spaceId, createdAt: now });
      }
      return idByLabel.get(key)!;
    },
    /** Space that auto-intakes blips of this group, or null. */
    spaceFor(groupId: string | null): string | null {
      if (!groupId) return null;
      const space = spaceById.get(spaceByGroup.get(groupId) ?? "");
      return space?.autoIntake ? space.id : null;
    },
  };
}

function revalidateImportPaths() {
  revalidatePath("/");
  revalidatePath("/feed");
  revalidatePath("/spaces");
}

/** Existing UI capture path: markdown -> links -> optional OG/AI -> blips. */
export async function importMarkdown(
  markdown: string,
  options: ImportOptions = MARKDOWN_DEFAULTS
): Promise<ImportResult> {
  const parsed = inputSchema.safeParse({ markdown });
  if (!parsed.success) {
    return { ok: false, error: parsed.error.issues[0]?.message ?? "Invalid input" };
  }

  const warnings: string[] = [];
  let links = extractLinks(parsed.data.markdown);
  if (links.length === 0) return { ok: false, error: "No links found in the notes." };
  if (links.length > MAX_LINKS) {
    warnings.push(`Only the first ${MAX_LINKS} of ${links.length} links were imported.`);
    links = links.slice(0, MAX_LINKS);
  }

  // Skip URLs that are already blips.
  const existing = await db
    .select({ url: blips.url })
    .from(blips)
    .where(inArray(blips.url, links.map((l) => l.url)));
  const known = new Set(existing.map((e) => e.url));
  const fresh = links.filter((l) => !known.has(l.url));
  const skippedDuplicates = links.length - fresh.length;
  if (fresh.length === 0) {
    return {
      ok: true,
      created: 0,
      storedInSpaces: 0,
      skippedDuplicates,
      groups: 0,
      usedAi: false,
      warnings,
    };
  }

  const { enriched, usedAi, existingGroups, allSpaces, rules } = await enrichLinks(
    fresh,
    warnings,
    options
  );

  const now = new Date();
  const groups = makeGroupResolver(existingGroups, allSpaces, now);
  // Video and book links route to their specialized spaces regardless of AI topic group.
  // Pages the AI says are a book (URL alone doesn't show it) must be confirmed before they may enter the book space.
  const confirmed = await confirmAiBooks(
    fresh.map((l, i) => ({
      key: String(i),
      url: l.url,
      book:
        matchRule(l.url, rules) || parseVideoUrl(l.url) ? null : (enriched[i].ai?.book ?? null),
    }))
  );
  const { videoSpaceId, bookSpaceId, codeSpaceId, bookSpaceIds, spaceById } = resolveKindSpaces(
    fresh.map((l) => l.url),
    allSpaces,
    { forceBook: confirmed.size > 0 }
  );
  const names = new Map([...spaceById].map(([id, sp]) => [id, sp.name]));
  // Shadow mode: ask Jev where each undecided link would go, for the routing log only.
  const jev = await shadowJev(
    fresh.flatMap((l, i) =>
      matchRule(l.url, rules) || parseVideoUrl(l.url) || parseBookUrl(l.url) || parseRepoUrl(l.url)
        ? []
        : [
            {
              key: String(i),
              link: {
                title: enriched[i].ai?.title || enriched[i].og.title,
                site: enriched[i].og.siteName,
                description: enriched[i].og.description,
                note: l.text || null,
              },
            },
          ]
    ),
    aiSpaceOptions(allSpaces),
    { enabled: (await getJevMode()) === "shadow" }
  );
  const jevSpaceIds = new Set(aiEligibleSpaces(allSpaces).map((s) => s.id));
  const events: (typeof routingEvents.$inferInsert)[] = [];
  const rows = fresh.map((link, i) => {
    const { og, ai } = enriched[i];
    const title = ai?.title || fallbackTitle(link, og);
    const groupId = groups.resolve(ai?.group);
    const video = parseVideoUrl(link.url);
    const route = pickRoute({
      domainRule: matchRule(link.url, rules),
      videoSpaceId: video ? videoSpaceId : null,
      bookSpaceId: parseBookUrl(link.url) || confirmed.has(String(i)) ? bookSpaceId : null,
      bookReason: parseBookUrl(link.url) ? undefined : AI_BOOK_REASON,
      bookSpaceIds,
      codeSpaceId: parseRepoUrl(link.url) ? codeSpaceId : null,
      groupSpaceId: groups.spaceFor(groupId),
      aiSpaceId: aiSpaceId(allSpaces, ai?.space),
      groupLabel: ai?.group,
      aiReason: ai?.reason,
    });
    const blipId = randomUUID();
    events.push(
      routingEvent({
        blipId,
        blipTitle: title,
        url: link.url,
        route,
        usedAi,
        spaceName: (id) => names.get(id) ?? null,
        source: "capture",
        now,
        jev: markNotComparable(jev.get(String(i)), route?.spaceId, jevSpaceIds),
      })
    );
    return {
      id: blipId,
      content: `[${title}](${link.url})`,
      title,
      summary: ai?.summary || og.description?.slice(0, 500) || null,
      imageUrl: video?.thumbnailUrl ?? og.imageUrl,
      url: link.url,
      siteName: og.siteName,
      groupId,
      spaceId: route?.spaceId ?? null,
      routedBy: route?.routedBy ?? null,
      routedReason: route?.reason ?? null,
      status: "active" as const,
      nextReviewAt: null,
      createdAt: now,
      updatedAt: now,
    };
  });

  await saveImportRows({ groups: groups.pending, blips: rows, events });
  // Books the AI named were already looked up; save that instead of searching again.
  rows.forEach((r, i) => {
    const info = confirmed.get(String(i));
    if (info && r.spaceId === bookSpaceId) saveBookDetails(r, { info, exact: false });
  });
  // Book blips get their cover/author/etc. now; a failed lookup never fails the capture.
  if (rows.some((r) => r.spaceId && spaceById.get(r.spaceId)?.kind === "book")) {
    await hydratePendingBooks();
  }
  if (rows.some((r) => r.spaceId && spaceById.get(r.spaceId)?.kind === "code")) {
    await hydratePendingRepos();
  }

  revalidateImportPaths();
  return {
    ok: true,
    created: rows.length,
    storedInSpaces: rows.filter((r) => r.spaceId).length,
    skippedDuplicates,
    groups: groups.pending.length,
    usedAi,
    warnings,
  };
}

/** Structured import used by the agent API. No OG/LLM calls by default. */
export async function importItems(
  items: ImportItemInput[],
  options: ImportOptionsInput = API_DEFAULTS
): Promise<StructuredImportResult> {
  if (items.length === 0) return { ok: false, error: "No items to import." };

  const now = new Date();
  const warnings: string[] = [];

  // Dedupe against the DB and within the batch. Caller ids win; otherwise derive one from the URL.
  const ids = items.map((item) => item.id ?? uuidFromUrl(item.url));
  const [knownIds, knownUrls] = await Promise.all([
    db.select({ id: blips.id }).from(blips).where(inArray(blips.id, ids)),
    db.select({ url: blips.url }).from(blips).where(inArray(blips.url, items.map((i) => i.url))),
  ]);
  const seenIds = new Set(knownIds.map((r) => r.id));
  const seenUrls = new Set(knownUrls.map((r) => r.url));

  const fresh: { item: ImportItemInput; index: number; id: string }[] = [];
  items.forEach((item, index) => {
    const id = ids[index];
    if (seenIds.has(id) || seenUrls.has(item.url)) return;
    seenIds.add(id);
    seenUrls.add(item.url);
    fresh.push({ item, index, id });
  });
  const duplicates = items.length - fresh.length;
  if (fresh.length === 0) {
    return { ok: true, created: 0, duplicates, failed: [], groups: 0, warnings };
  }

  const { enriched } = await enrichLinks(
    fresh.map(({ item }) => ({ url: item.url, text: item.title ?? "", nested: false })),
    warnings,
    options
  );

  const [existingGroups, allSpaces] = await Promise.all([
    db.select().from(blipGroups),
    db.select().from(spaces),
  ]);
  const groups = makeGroupResolver(existingGroups, allSpaces, now);
  const spaceByName = new Map(allSpaces.map((s) => [s.name.toLowerCase(), s]));
  const spaceById = new Map(allSpaces.map((s) => [s.id, s]));

  const rows: (typeof blips.$inferInsert)[] = [];
  const events: (typeof routingEvents.$inferInsert)[] = [];
  const failed: { index: number; error: string }[] = [];

  fresh.forEach(({ item, index, id }, i) => {
    let explicitSpaceId: string | null = null;
    if (item.space) {
      explicitSpaceId = spaceByName.get(item.space.toLowerCase())?.id ?? null;
      if (!explicitSpaceId) {
        failed.push({ index, error: `Unknown space "${item.space}"` });
        return;
      }
    }

    const { og, ai } = enriched[i];
    const groupLabel = item.group ?? ai?.group ?? null;
    const groupId = groups.resolve(groupLabel);
    const groupSpaceId = groups.spaceFor(groupId);
    const suggestedSpaceId = aiSpaceId(allSpaces, ai?.space);
    const spaceId = explicitSpaceId ?? groupSpaceId ?? suggestedSpaceId ?? null;

    let routedBy: RoutedBy | null = null;
    let routedReason = "Imported by agent";
    if (explicitSpaceId) {
      routedReason = `Imported by agent into "${item.space}"`;
    } else if (groupSpaceId) {
      routedBy = "group";
      routedReason = `Topic group "${groupLabel}" is linked to this space`;
    } else if (suggestedSpaceId) {
      routedBy = "ai";
      routedReason = ai?.reason || "AI matched the space name and description";
    }

    const title = item.title ?? ai?.title ?? fallbackTitle({ text: "", url: item.url }, og);
    rows.push({
      id,
      content: item.content ?? `[${title}](${item.url})`,
      title,
      summary: item.summary ?? ai?.summary ?? og.description?.slice(0, 500) ?? null,
      imageUrl: item.imageUrl ?? og.imageUrl ?? null,
      url: item.url,
      siteName: item.siteName ?? og.siteName ?? null,
      groupId,
      spaceId,
      routedBy,
      routedReason,
      status: "active",
      nextReviewAt: null,
      createdAt: now,
      updatedAt: now,
    });
    events.push({
      id: randomUUID(),
      blipId: id,
      blipTitle: title,
      url: item.url,
      spaceId,
      spaceName: spaceId ? (spaceById.get(spaceId)?.name ?? null) : null,
      routedBy,
      reason: routedReason,
      jevSpaceName: null,
      jevNote: null,
      source: "capture",
      createdAt: now,
    });
  });

  if (rows.length) {
    await saveImportRows({ groups: groups.pending, blips: rows, events });
    revalidateImportPaths();
  }

  return {
    ok: true,
    created: rows.length,
    duplicates,
    failed,
    groups: groups.pending.length,
    warnings,
  };
}
