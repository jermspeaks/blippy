# Expandable side nav

- **Status:** Built
- **Date started:** 2026-11-19
- **Related:** `src/components/layout/Sidebar.tsx`, `src/components/layout/sidebar-nav.tsx`, `src/lib/sidebar-spaces.ts`, `src/actions/spaces.ts` (`listSidebarSpaces`), `src/app/spaces/[id]/page.tsx`, `src/components/sort-dialog.tsx`, [spaces.md](spaces.md)

## Goal

Spaces are where stored blips live, but the side nav only linked to `/spaces`. Once a space had topics (linked `blip_groups`), the only way to see what was in one was to open the space and scan the list.

The nav now shows each space with a chevron that expands its topics, so a topic is one click away from anywhere in the app.

Example: expanding "Reading" shows its linked topic groups (e.g. "Longreads", "Book reviews"); clicking one opens that space filtered to those blips.

## Decisions

- **Spaces list with topics, not a flat list of all groups:** groups only mean something inside their space, and unlinked groups belong to capture/AI, not navigation.
- **Topics are the space's linked `blip_groups`, sorted by label:** this is the same set the space page calls "linked groups", so the nav and the page never disagree.
- **Topic links are `/spaces/[id]?group=<groupId>`:** the space page already owns the blip list, its cards, and its kind-specific UI; a query param filters in place instead of adding a new route or duplicating the page.
- **Filtering happens on `groupId`, and the header names the active topic:** the chip ("Topic _label_ · Show all") keeps the filter visible and gives a one-click exit. Filtered-empty gets its own message so it does not read as "space is empty".
- **Sorting keeps the filter:** `SortDialog` now carries existing search params when it writes `?sort=`, so changing the sort does not silently drop `?group=`.
- **The data is fetched server-side in the sidebar shell:** `Sidebar` is an async server component that calls `listSidebarSpaces()` and passes plain data to a client nav. The nav needs the current route and query string, so only the tree is a client component.
- **`connection()` is awaited in the sidebar, not in the action:** better-sqlite3 is a sync driver, so the tree must render per request rather than be prerendered into the layout. Keeping `connection()` in the component leaves `listSidebarSpaces()` directly unit-testable.
- **Expansion is local state derived from the route:** the Spaces branch opens by default on `/spaces*`; the active space shows its topics unless the user hides them (tracked with opened/closed id lists, no effect). Landing on a topic link therefore reveals the branch without an extra render pass.
- **Collapsed sidebar shows icons only:** the whole tree is hidden, matching the other nav items; the Spaces row still links to `/spaces`.
- **Pure grouping helper:** `buildSidebarSpaces()` in `src/lib/sidebar-spaces.ts` turns space rows + group rows into the tree, so grouping/sorting is tested without a database.

## Open questions

- Should unlinked groups (not attached to any space) appear somewhere in the nav? Today they are invisible outside capture and routing.
- Should the nav show a per-space blip count? It was left out to keep rows light; `/spaces` already has counts.
- Should a topic link survive a page reload with the branch open? It does, because the active space is derived from the pathname.

## Design

Data flow: root layout renders `Sidebar` (server) → `connection()` → `listSidebarSpaces()` → two selects (`spaces` name-sorted; `blip_groups` with `space_id IS NOT NULL`, label-sorted) → `buildSidebarSpaces()` → `SidebarNav` (client).

`SidebarNav` keeps the existing top items (Feed, Capture) and bottom items (Reading, Routing, Settings) and puts the Spaces branch between them. Each space row is a link to the space plus, when it has topics, a chevron button with `aria-expanded` and a label like "Show topics in Reading". Topic rows link to the filtered space and set `aria-current="page"` when they match the route and `?group=`.

On the space page, `searchParams.group` is matched against `linkedGroups`; an unknown or unlinked id is ignored (the page shows everything). `getSpaceDetail()` already returns `groupId` per blip, so filtering is a plain `filter` after `sortBlips()`.

Files: `src/lib/sidebar-spaces.ts` (+ `sidebar-spaces.test.ts`), `src/components/layout/Sidebar.tsx`, `src/components/layout/sidebar-nav.tsx` (+ `sidebar-nav.test.tsx`), `src/actions/spaces.ts` (`listSidebarSpaces`, covered in `spaces.test.ts`), `src/app/spaces/[id]/page.tsx`, `src/components/sort-dialog.tsx`.

No schema changes and no migration.

Known limitation: blips moved into a space by `routeGroup()` / `createSpaceFromGroup()` are stored without a `groupId`, so a topic filter can show fewer blips than the space's total. The chip's "Show all" is the escape hatch; fixing it means writing the group id when those paths store blips.

## Out of scope / later

- Reordering or pinning spaces in the nav.
- Drag-and-drop of blips between topics.
- A nav for unlinked groups.

## Follow-ups

- [ ] Set `blips.group_id` in `routeGroup()` / `createSpaceFromGroup()` so topic filters count moved blips.
- [ ] Consider a per-space count or a subtle "N topics" hint on the space row.
