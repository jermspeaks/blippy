import { askJev, describeDecision, type JevLink, type JevSpace } from "@/lib/jev";

const CONCURRENCY = 4;

export type JevShadowResult = { spaceName: string | null; note: string };
export type JevShadowItem = { key: string; link: JevLink };

/**
 * Ask Jev where each link would go, for the routing log only (shadow mode). Never throws:
 * a failed call is logged as "Jev unavailable", never as "no space". Returns an empty map
 * when disabled or there is nothing to choose from.
 */
export async function shadowJev(
  items: JevShadowItem[],
  spaces: JevSpace[],
  opts: { enabled: boolean; fetch?: typeof fetch; apiKey?: string | null }
): Promise<Map<string, JevShadowResult>> {
  const out = new Map<string, JevShadowResult>();
  const key = opts.apiKey === undefined ? process.env.TYPESAFE_AI_API_KEY : opts.apiKey;
  if (!opts.enabled || !key || items.length === 0 || spaces.length === 0) return out;
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(CONCURRENCY, items.length) }, async () => {
      while (next < items.length) {
        const item = items[next++];
        try {
          const d = await askJev(item.link, spaces, { fetch: opts.fetch, apiKey: key });
          out.set(item.key, { spaceName: d.space, note: describeDecision(d) });
        } catch (err) {
          console.error("Jev shadow failed", err instanceof Error ? err.message : err);
          out.set(item.key, {
            spaceName: null,
            note: err instanceof Error ? `${err.message}; not compared` : "Jev unavailable; not compared",
          });
        }
      }
    })
  );
  return out;
}

/** A link routed to a space Jev was never offered (e.g. Videos) can't be compared with Jev's answer. */
export function markNotComparable(
  jev: JevShadowResult | undefined,
  routedSpaceId: string | null | undefined,
  offered: Set<string>
): JevShadowResult | undefined {
  if (!jev || !routedSpaceId || offered.has(routedSpaceId)) return jev;
  return { ...jev, note: `${jev.note}; not compared (routed to a space Jev isn't offered)` };
}
