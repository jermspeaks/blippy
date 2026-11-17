/**
 * Space routing judgments from TypeSafe's Jev (a "decision model"). Jev answers small typed
 * questions with calibrated probabilities; the decision table below is plain code.
 * Question wording and thresholds live here. See docs/discovery/jev-routing.md.
 */

export const JEV_URL = "https://api.typesafe.ai/v1/systemone";
const TIMEOUT_MS = 10_000;

/** Both must hold to route: some space clearly fits, and one space clearly wins. */
export const ANY_FIT_MIN = 0.7;
export const SPACE_MIN = 0.6;

export type JevLink = {
  title: string | null;
  site: string | null;
  description: string | null;
  /** The text the link was pasted with. */
  note: string | null;
};
export type JevSpace = { name: string; description: string | null };

export type JevDecision = {
  /** The space Jev would route to, or null for "leave in the feed". */
  space: string | null;
  anyFit: number;
  top: { space: string; p: number } | null;
  second: { space: string; p: number } | null;
};

/** The call failed (network, rate limit, bad response): unknown, never to be read as "no". */
export class JevUnavailableError extends Error {
  constructor(detail: string) {
    super(`Jev unavailable (${detail})`);
  }
}

export function buildRequest(link: JevLink, spaces: JevSpace[]) {
  const names = spaces.map((s) => s.name).join(", ");
  return {
    model: "jev-latest",
    state: {
      link: {
        title: link.title,
        site: link.site,
        description: link.description?.slice(0, 400) ?? null,
        note: link.note,
      },
    },
    questions: {
      space: {
        type: "choice",
        instructions: "Which space does `link` belong in?",
        criteria: Object.fromEntries(
          spaces.map((s) => [s.name, s.description?.trim() || `Links about ${s.name}`])
        ),
      },
      any_fit: {
        type: "noul",
        instructions: `Does \`link\` clearly belong in at least one of these spaces: ${names}?`,
      },
    },
  };
}

/** The decision table: route only when a space fits at all AND one space clearly wins. */
export function decide(answers: unknown): JevDecision {
  const a = answers as {
    space?: { probabilities?: Record<string, number> };
    any_fit?: { noul?: number };
  };
  const anyFit = a?.any_fit?.noul;
  const probs = a?.space?.probabilities;
  if (typeof anyFit !== "number" || !probs) throw new JevUnavailableError("unexpected response");
  const ranked = Object.entries(probs)
    .filter(([, p]) => typeof p === "number")
    .sort((x, y) => y[1] - x[1])
    .map(([space, p]) => ({ space, p }));
  const [top = null, second = null] = ranked;
  const routes = !!top && anyFit >= ANY_FIT_MIN && top.p >= SPACE_MIN;
  return { space: routes ? top.space : null, anyFit, top, second };
}

export async function askJev(
  link: JevLink,
  spaces: JevSpace[],
  deps: { fetch?: typeof fetch; apiKey?: string | null } = {}
): Promise<JevDecision> {
  const key = deps.apiKey === undefined ? process.env.TYPESAFE_AI_API_KEY : deps.apiKey;
  if (!key) throw new JevUnavailableError("no API key");
  if (spaces.length === 0) throw new JevUnavailableError("no spaces");
  let res: Response;
  try {
    res = await (deps.fetch ?? fetch)(JEV_URL, {
      method: "POST",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: JSON.stringify(buildRequest(link, spaces)),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (err) {
    throw new JevUnavailableError(err instanceof Error ? err.message : "network");
  }
  if (!res.ok) throw new JevUnavailableError(`HTTP ${res.status}`);
  try {
    return decide(((await res.json()) as { answers?: unknown }).answers);
  } catch (err) {
    throw err instanceof JevUnavailableError ? err : new JevUnavailableError("bad response");
  }
}

const pct = (p: number) => `${Math.round(p * 100)}%`;

/** Log text for a decision, e.g. "Jev: Distributed Systems (fit 98%, space 100%)". */
export function describeDecision(d: JevDecision): string {
  if (d.space) return `Jev: ${d.space} (fit ${pct(d.anyFit)}, space ${pct(d.top!.p)})`;
  const best = d.top ? `; best guess ${d.top.space} ${pct(d.top.p)}` : "";
  return `Jev: no clear space (fit ${pct(d.anyFit)}${best}); left in the feed`;
}
