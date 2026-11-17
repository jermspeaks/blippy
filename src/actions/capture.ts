"use server";

import { db } from "@/db";
import {
  blips,
  blipGroups,
  spaces,
  routingEvents,
  routingRules,
  bookDetails,
  type BlipGroup,
  type RoutingRule,
  type Space,
} from "@/db/schema";
import { and, asc, eq, inArray, isNotNull, isNull } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { randomUUID } from "crypto";
import { z } from "zod";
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

const MAX_LINKS = 50;
const FETCH_CONCURRENCY = 6;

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

function fallbackTitle(link: { text: string; url: string }, og: LinkMetadata) {
  if (og.title) return og.title;
  if (link.text) return link.text;
  try {
    return new URL(link.url).hostname.replace(/^www\./, "");
  } catch {
    return link.url;
  }
}

type Enriched = { og: LinkMetadata; ai: OrganizedBlip | undefined };

/** Fetch OG metadata, then ask the AI for titles/summaries/groups. Falls back to OG data. */
async function enrichLinks(
  links: { url: string; text: string; nested: boolean }[],
  warnings: string[]
): Promise<{
  enriched: Enriched[];
  usedAi: boolean;
  existingGroups: BlipGroup[];
  allSpaces: Space[];
  rules: RoutingRule[];
}> {
  const metas = await mapLimit(links, FETCH_CONCURRENCY, (l) => fetchLinkMetadata(l.url));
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
  if (getApiKey(config.provider)) {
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
  } else {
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
 * A new group whose label matches a space name is linked to that space, and
 * `spaceFor` says which space (if any) should store a blip in a given group.
 */
function makeGroupResolver(existingGroups: BlipGroup[], allSpaces: Space[], now: Date) {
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

export async function importMarkdown(markdown: string): Promise<ImportResult> {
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

  const { enriched, usedAi, existingGroups, allSpaces, rules } = await enrichLinks(fresh, warnings);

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
  const events: ReturnType<typeof routingEvent>[] = [];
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

  db.transaction((tx) => {
    if (groups.pending.length) tx.insert(blipGroups).values(groups.pending).run();
    tx.insert(blips).values(rows).run();
    tx.insert(routingEvents).values(events).run();
  });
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

  revalidatePath("/");
  revalidatePath("/feed");
  revalidatePath("/spaces");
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

export type ReprocessResult =
  | { ok: true; updated: number; groups: number; warnings: string[] }
  | { ok: false; error: string };

/** Count of active blips that came from a link (what reprocess would touch). */
export async function countLinkBlips(): Promise<number> {
  const rows = await db
    .select({ id: blips.id })
    .from(blips)
    .leftJoin(bookDetails, eq(bookDetails.blipId, blips.id))
    .where(and(isNotNull(blips.url), eq(blips.status, "active"), isNull(bookDetails.blipId)));
  return rows.length;
}

const REPROCESS_CAP = 200;

/**
 * Re-run metadata fetch + AI organization over existing link blips, overwriting
 * title, summary, image, site name and group. Works in chunks of MAX_LINKS; each
 * chunk reuses groups created by earlier ones. If the AI step can't run for a
 * chunk, it stops without touching that chunk, so failures never replace good
 * data with fallbacks.
 */
export async function reprocessLinkBlips(): Promise<ReprocessResult> {
  const warnings: string[] = [];
  // Blips with book details keep them: reprocess would overwrite the title and cover with page data.
  const targets = (
    await db
      .select({ blip: blips })
      .from(blips)
      .leftJoin(bookDetails, eq(bookDetails.blipId, blips.id))
      .where(and(isNotNull(blips.url), eq(blips.status, "active"), isNull(bookDetails.blipId)))
      .orderBy(asc(blips.createdAt))
      .limit(REPROCESS_CAP)
  ).map((r) => r.blip);
  if (targets.length === 0) return { ok: false, error: "No link blips to reprocess." };

  let updated = 0;
  let newGroups = 0;
  for (let start = 0; start < targets.length; start += MAX_LINKS) {
    const chunk = targets.slice(start, start + MAX_LINKS);
    const chunkWarnings: string[] = [];
    const { enriched, usedAi, existingGroups, allSpaces, rules } = await enrichLinks(
      chunk.map((b) => ({ url: b.url!, text: b.title ?? "", nested: false })),
      chunkWarnings
    );
    if (!usedAi) {
      const reason = chunkWarnings[0] ?? "AI step did not run.";
      if (updated === 0) return { ok: false, error: `${reason} Nothing was changed.` };
      warnings.push(`${reason} Stopped after ${updated} of ${targets.length}.`);
      break;
    }

    const now = new Date();
    const groups = makeGroupResolver(existingGroups, allSpaces, now);
    const confirmed = await confirmAiBooks(
      chunk.map((b, i) => ({
        key: String(i),
        url: b.url,
        book:
          b.spaceId || matchRule(b.url!, rules) || parseVideoUrl(b.url)
            ? null
            : (enriched[i].ai?.book ?? null),
      }))
    );
    const { videoSpaceId, bookSpaceId, codeSpaceId, bookSpaceIds, spaceById } = resolveKindSpaces(
      chunk.map((b) => b.url),
      allSpaces,
      { forceBook: confirmed.size > 0 }
    );
    const names = new Map([...spaceById].map(([id, sp]) => [id, sp.name]));
    const events: ReturnType<typeof routingEvent>[] = [];
    // Resolve groups first so new groups can be inserted before blips reference them.
    const updates = chunk.map((blip, i) => {
      const { og, ai } = enriched[i];
      const title =
        ai?.title || og.title || blip.title || fallbackTitle({ text: "", url: blip.url! }, og);
      const groupId = groups.resolve(ai?.group);
      const video = parseVideoUrl(blip.url);
      // Never move a blip out of a space it is already stored in.
      const route = blip.spaceId
        ? null
        : pickRoute({
            domainRule: matchRule(blip.url!, rules),
            videoSpaceId: video ? videoSpaceId : null,
            bookSpaceId: parseBookUrl(blip.url) || confirmed.has(String(i)) ? bookSpaceId : null,
            bookReason: parseBookUrl(blip.url) ? undefined : AI_BOOK_REASON,
            bookSpaceIds,
            codeSpaceId: parseRepoUrl(blip.url) ? codeSpaceId : null,
            groupSpaceId: groups.spaceFor(groupId),
            aiSpaceId: aiSpaceId(allSpaces, ai?.space),
            groupLabel: ai?.group,
            aiReason: ai?.reason,
          });
      if (!blip.spaceId) {
        events.push(
          routingEvent({
            blipId: blip.id,
            blipTitle: title,
            url: blip.url,
            route,
            usedAi,
            spaceName: (id) => names.get(id) ?? null,
            source: "reprocess",
            now,
          })
        );
      }
      return {
        id: blip.id,
        set: {
          title,
          content: `[${title}](${blip.url})`,
          summary: ai?.summary || og.description?.slice(0, 500) || blip.summary,
          imageUrl: video?.thumbnailUrl ?? og.imageUrl ?? blip.imageUrl,
          siteName: og.siteName ?? blip.siteName,
          groupId,
          spaceId: blip.spaceId ?? route?.spaceId ?? null,
          routedBy: blip.spaceId ? blip.routedBy : (route?.routedBy ?? null),
          routedReason: blip.spaceId ? blip.routedReason : (route?.reason ?? null),
          updatedAt: now,
        },
      };
    });
    db.transaction((tx) => {
      if (groups.pending.length) tx.insert(blipGroups).values(groups.pending).run();
      for (const u of updates) tx.update(blips).set(u.set).where(eq(blips.id, u.id)).run();
      if (events.length) tx.insert(routingEvents).values(events).run();
    });
    updates.forEach((u, i) => {
      const info = confirmed.get(String(i));
      if (info && u.set.spaceId === bookSpaceId) {
        saveBookDetails({ id: u.id, url: chunk[i].url, imageUrl: u.set.imageUrl, summary: u.set.summary }, { info, exact: false });
      }
    });
    if (updates.some((u) => u.set.spaceId && spaceById.get(u.set.spaceId)?.kind === "book")) {
      await hydratePendingBooks();
    }
    if (updates.some((u) => u.set.spaceId && spaceById.get(u.set.spaceId)?.kind === "code")) {
      await hydratePendingRepos();
    }
    updated += chunk.length;
    newGroups += groups.pending.length;
  }

  revalidatePath("/");
  revalidatePath("/feed");
  revalidatePath("/spaces");
  return { ok: true, updated, groups: newGroups, warnings };
}
