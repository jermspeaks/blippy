import { describe, expect, it, vi } from "vitest";
import { askJev, buildRequest, decide, describeDecision, JevUnavailableError } from "./jev";
import { markNotComparable, shadowJev } from "./jev-shadow";
import { jevAgreement } from "./route-helpers";

const spaces = [
  { name: "Distributed Systems", description: "Consensus and replication" },
  { name: "Recipes", description: null },
];
const link = { title: "Raft", site: "x.test", description: "d".repeat(500), note: "raft" };
const answers = (fit: number, probs: Record<string, number>) => ({
  space: { type: "choice", probabilities: probs },
  any_fit: { type: "noul", noul: fit },
});
const ok = (a: unknown) => vi.fn(async () => new Response(JSON.stringify({ answers: a }))) as unknown as typeof fetch;

describe("buildRequest", () => {
  it("sends named state, a choice over spaces and a companion noul", () => {
    const r = buildRequest(link, spaces);
    expect(r.state.link.description).toHaveLength(400);
    expect(r.questions.space.criteria).toEqual({
      "Distributed Systems": "Consensus and replication",
      Recipes: "Links about Recipes",
    });
    expect(r.questions.any_fit.instructions).toContain("Distributed Systems, Recipes");
  });
});

describe("decide", () => {
  it("routes only when something fits and one space clearly wins", () => {
    expect(decide(answers(0.98, { A: 0.9, B: 0.1 })).space).toBe("A");
    expect(decide(answers(0.5, { A: 0.9, B: 0.1 })).space).toBeNull(); // nothing fits
    expect(decide(answers(0.98, { A: 0.55, B: 0.45 })).space).toBeNull(); // ambiguous
    expect(decide(answers(0.03, { A: 0.42, B: 0.38 }))).toMatchObject({ space: null, top: { space: "A" }, second: { space: "B" } });
  });
  it("treats a malformed response as unavailable", () => {
    expect(() => decide({})).toThrow(JevUnavailableError);
  });
  it("describes both outcomes", () => {
    expect(describeDecision(decide(answers(0.98, { A: 1, B: 0 })))).toBe("Jev: A (fit 98%, space 100%)");
    expect(describeDecision(decide(answers(0.03, { A: 0.42, B: 0.38 })))).toContain("left in the feed");
  });
});

describe("askJev", () => {
  it("posts with the key and returns the decision", async () => {
    const f = ok(answers(0.9, { "Distributed Systems": 0.9, Recipes: 0.1 }));
    const d = await askJev(link, spaces, { fetch: f, apiKey: "k" });
    expect(d.space).toBe("Distributed Systems");
    const [, init] = vi.mocked(f).mock.calls[0] as unknown as [string, RequestInit];
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer k");
  });
  it("throws unavailable on HTTP errors, network errors and no key", async () => {
    const bad = (async () => new Response("", { status: 429 })) as unknown as typeof fetch;
    await expect(askJev(link, spaces, { fetch: bad, apiKey: "k" })).rejects.toBeInstanceOf(JevUnavailableError);
    const boom = (async () => { throw new Error("offline"); }) as unknown as typeof fetch;
    await expect(askJev(link, spaces, { fetch: boom, apiKey: "k" })).rejects.toBeInstanceOf(JevUnavailableError);
    await expect(askJev(link, spaces, { apiKey: null })).rejects.toBeInstanceOf(JevUnavailableError);
  });
});

describe("shadowJev", () => {
  const items = [{ key: "0", link }, { key: "1", link }];
  it("does nothing when disabled or without a key", async () => {
    expect((await shadowJev(items, spaces, { enabled: false, apiKey: "k" })).size).toBe(0);
    expect((await shadowJev(items, spaces, { enabled: true, apiKey: null })).size).toBe(0);
  });
  it("records a decision per link and an 'unavailable' note on failure, never a no-space answer", async () => {
    const f = vi
      .fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ answers: answers(0.9, { Recipes: 0.9, "Distributed Systems": 0.1 }) })))
      .mockResolvedValueOnce(new Response("", { status: 500 })) as unknown as typeof fetch;
    const out = await shadowJev(items, spaces, { enabled: true, apiKey: "k", fetch: f });
    expect(out.get("0")).toMatchObject({ spaceName: "Recipes" });
    expect(out.get("1")!.note).toMatch(/^Jev unavailable/);
    expect(jevAgreement({ spaceName: null, jevSpaceName: null, jevNote: out.get("1")!.note })).toBe("unavailable");
  });
});

describe("jevAgreement", () => {
  it("compares Jev with where the link actually went", () => {
    const n = "Jev: A (fit 90%, space 90%)";
    expect(jevAgreement({ spaceName: "A", jevSpaceName: "A", jevNote: n })).toBe("agree");
    expect(jevAgreement({ spaceName: null, jevSpaceName: "A", jevNote: n })).toBe("differ");
    expect(jevAgreement({ spaceName: null, jevSpaceName: null, jevNote: "Jev: no clear space" })).toBe("agree");
    expect(jevAgreement({ spaceName: "A", jevSpaceName: null, jevNote: null })).toBeNull();
  });
});

describe("markNotComparable", () => {
  it("flags links routed to a space Jev was not offered", () => {
    const jev = { spaceName: null, note: "Jev: no clear space (fit 19%); left in the feed" };
    const flagged = markNotComparable(jev, "videos", new Set(["a"]));
    expect(jevAgreement({ spaceName: "Videos", jevSpaceName: null, jevNote: flagged!.note })).toBe("unavailable");
    expect(markNotComparable(jev, "a", new Set(["a"]))).toBe(jev);
    expect(markNotComparable(jev, null, new Set(["a"]))).toBe(jev);
  });
});
