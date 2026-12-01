# Future phases

Completed work is recorded in [CHANGELOG.md](CHANGELOG.md).

## Next up

**Needs design first**

1. **Groups management page (`/groups`).** Topic groups are only triaged from the feed today. A page could add rename, merge, link/unlink a space, delete, and move a blip between groups. Revisit once the routing log shows how much cleanup is needed. See [routing plan](discovery/routing-command-center.md).
2. **Moves and maturity**, plus [lifecycle pathways](discovery/lifecycle-pathways.md):
   - *Moves:* scaffolded microtasks (e.g. "talk 2 min", "add link", "choose one") when a blip is in the feed; log completion.
   - *Maturity:* clear flow from captured to cultivating to project / matured or fizzled; UI and feed respect status.
   - Blips should progress, or die out, along paths that depend on what they are (knowledge base, recipe book, project seed), not one FSRS loop.
3. **Decisions API (TypeSafe Jev) for routing.** Shadow mode is built (logs Jev next to the AI on `/routing`); next: review disagreements, tune thresholds, then let Jev route. See [discovery/jev-routing.md](discovery/jev-routing.md).

## Follow-ups to shipped features

- **Routing:** log manual corrections as routing events and show the log in the capture result panel. Support spaces with multiple topics or aliases.
- **Books:** author check for ISBN-less URLs (e.g. HarperCollins product pages can match the wrong book); genre and price as stretch goals.
- **Videos:** automatic refresh (set at an interval) or after editing a card if we want to update the video link.
- **Code space:** scheduled refresh; manual edit of a card.
- **Reading list:** Obsidian-specific highlight export, local image caching.
- **Feed:** per-day quota; optional per-space feed limits; refine the SRS algorithm (intervals, streak).

## Planned specialized spaces

- **TV Shows:** a specialized space for TV shows only (links to a show's site, IMDb, TMDB and similar), like the book and code spaces. Today it is a general space; its description already says so, so Jev routes accordingly. Streaming apps and TV hardware links do not belong there.
- **Shopping:** a specialized space. Until then it stays general and may hold odd items (e.g. a book-recommendation thread); that is fine.
- **Retro Media** stays general: media from a different era (VHS, DVDs, classic TV, movies and games).

## Ideas not yet scheduled

- Undo / "wrong space?" re-route on a blip.
- Feed keyboard shortcuts, bulk actions, global search.
- Duplicate detection on capture (normalized URL), dead-link checks.
- Weekly digest, stats strip.
- Browser extension or bookmarklet capture.
- One-way Obsidian export.
- **Cloud → local export:** pull the D1 data back into a local `blippy.db` (the reverse of `scripts/d1-backfill.ts`). Until then the cloud DB is the live one and the local file is a frozen 2026-11-30 snapshot; the two are kept separate, and cloud-only captures do not sync back.
- AI summary of each space.
- In-app changelog page (in Settings) rendering [CHANGELOG.md](CHANGELOG.md).
- Different type of captures. Links vs. raw text
- Groups - break up because they don't actually fit in the recommended group
- Select items on feed - being able to route multiple blips at once

## Later phases

**Auth and sync (Swift)**
- Authentication (e.g. NextAuth) so data is per-user.
- Stable REST/JSON API for a Swift app: create/update blips, get feed, snooze. Same metadata for export (e.g. Obsidian).
- Swift app: capture and optional feed, server as source of truth.

**Workflows and agents**
- Predefined workflows (e.g. "book recommendation" to collection; "AT protocol" to key questions + summary).
- Agents only where "what next" is defined; human-in-the-loop for blip cultivation.
