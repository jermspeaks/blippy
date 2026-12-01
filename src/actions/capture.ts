"use server";

import { db, isD1 } from "@/db";
import { blips, blipGroups, bookDetails, routingEvents } from "@/db/schema";
import { and, asc, eq, isNotNull, isNull } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { confirmAiBooks, AI_BOOK_REASON } from "@/lib/book-ai";
import { parseVideoUrl } from "@/lib/video";
import { parseBookUrl } from "@/lib/book";
import { parseRepoUrl } from "@/lib/repo";
import { hydratePendingRepos } from "@/lib/repo-hydrate";
import { resolveKindSpaces } from "@/lib/kind-spaces";
import { hydratePendingBooks, save as saveBookDetails } from "@/lib/book-hydrate";
import { pickRoute, matchRule } from "@/lib/routing";
import { aiSpaceId, routingEvent } from "@/lib/route-helpers";
import {
  MAX_LINKS,
  enrichLinks,
  fallbackTitle,
  makeGroupResolver,
  importMarkdown as runImportMarkdown,
  type ImportResult,
} from "@/lib/import-service";

export type { ImportResult };

/** UI capture entry point. The shared implementation lives in import-service. */
export async function importMarkdown(markdown: string): Promise<ImportResult> {
  return runImportMarkdown(markdown);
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
  // Reprocess still uses a better-sqlite3 transaction; add a D1 batch path before enabling it.
  if (isD1()) return { ok: false, error: "Reprocess is not available on D1 yet." };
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
        saveBookDetails(
          { id: u.id, url: chunk[i].url, imageUrl: u.set.imageUrl, summary: u.set.summary },
          { info, exact: false }
        );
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
