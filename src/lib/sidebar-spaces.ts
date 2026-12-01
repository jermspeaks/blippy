import type { SpaceKind } from "@/db/schema";

export type SidebarTopic = { id: string; label: string };

export type SidebarSpace = {
  id: string;
  name: string;
  kind: SpaceKind;
  topics: SidebarTopic[];
};

type SpaceRow = { id: string; name: string; kind: SpaceKind };
type GroupRow = { id: string; label: string; spaceId: string | null };

/**
 * Group linked topic groups under their space for the side nav.
 * Spaces keep the order they arrive in; topics are sorted by label.
 */
export function buildSidebarSpaces(
  spaceRows: SpaceRow[],
  groupRows: GroupRow[]
): SidebarSpace[] {
  const topicsBySpace = new Map<string, SidebarTopic[]>();
  for (const group of groupRows) {
    if (!group.spaceId) continue;
    const topics = topicsBySpace.get(group.spaceId) ?? [];
    topics.push({ id: group.id, label: group.label });
    topicsBySpace.set(group.spaceId, topics);
  }
  return spaceRows.map((space) => ({
    ...space,
    topics: (topicsBySpace.get(space.id) ?? []).sort((a, b) =>
      a.label.localeCompare(b.label)
    ),
  }));
}
