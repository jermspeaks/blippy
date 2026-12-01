import { describe, it, expect } from "vitest";
import { buildSidebarSpaces } from "./sidebar-spaces";

const spaces = [
  { id: "s1", name: "Books", kind: "book" as const },
  { id: "s2", name: "Videos", kind: "video" as const },
];

describe("buildSidebarSpaces", () => {
  it("attaches linked groups to their space and sorts them by label", () => {
    const result = buildSidebarSpaces(spaces, [
      { id: "g2", label: "Zebra", spaceId: "s1" },
      { id: "g1", label: "Apple", spaceId: "s1" },
      { id: "g3", label: "Clips", spaceId: "s2" },
    ]);
    expect(result.map((s) => s.name)).toEqual(["Books", "Videos"]);
    expect(result[0].topics.map((t) => t.label)).toEqual(["Apple", "Zebra"]);
    expect(result[1].topics.map((t) => t.label)).toEqual(["Clips"]);
  });

  it("drops groups with no space and keeps spaces with no topics", () => {
    const result = buildSidebarSpaces(spaces, [
      { id: "g1", label: "Loose", spaceId: null },
      { id: "g2", label: "Orphan", spaceId: "missing" },
    ]);
    expect(result[0].topics).toEqual([]);
    expect(result[1].topics).toEqual([]);
  });

  it("preserves the order of the space rows", () => {
    const result = buildSidebarSpaces(
      [
        { id: "s2", name: "Videos", kind: "video" },
        { id: "s1", name: "Books", kind: "book" },
      ],
      []
    );
    expect(result.map((s) => s.id)).toEqual(["s2", "s1"]);
  });
});
