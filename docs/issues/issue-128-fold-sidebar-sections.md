# Issue #128: foldable sidebar sections, saved per officer

GitHub: https://github.com/shchoy/shchoy-hdb-agent-v2/issues/128 (blocked by #123, officer settings).

## What's been built

- The sidebar's **Pinned**, **Groups** and **Recent conversations** headings are now disclosure buttons. Each has a
  chevron and announces whether it is expanded, and each folds what is under it. Folding Groups also hides **New group**.
- **Recent conversations' heading shows its count**, like a group's. Its name is "Recent conversations, 5 conversations".
  The count appears once the conversations have been listed, so a page load never shows a "0" that isn't true.
- **What is folded follows the officer.** That covers these three sections and every conversation group. It is saved in
  plg-api with the other settings, as two new settings: `folded_sections` and `folded_groups`. It replaces the
  per-browser localStorage memory from #100 (`shell/collapsedGroups.ts`, now deleted). Folds saved in a browser before
  are not carried over.
- **The first paint is right.** The sections are rendered from the settings' cookie copy. A group is rendered folded as
  soon as the groups are listed.
- **Several quick folds are saved together.** Each fold applies at once. The save waits until 800 ms pass with no
  further fold, then goes as one PATCH. If the page is hidden or closed, or the officer signs out, a waiting save is sent
  at once.
- **A deleted group is dropped from the saved folds.** The browser that deletes it saves the folds without it. Any later
  fold save also drops the folds of groups that are no longer listed, such as one deleted in another browser.
- **Dropping a conversation on a folded group or a folded Recent still moves it there.** The target stays folded and
  its count goes up.
- Moving by the menu, pinning or unpinning, and opening a conversation from search all unfold whatever hides the item,
  so focus can follow it as in #100, #102 and #107.

## How it contributes

The sidebar holds Pinned items, every group and every recent conversation. An officer with many conversations can now
fold away what they don't need, and get the same sidebar in any browser they sign in from. This works like the theme,
text size, colour scheme and sidebar width settings (#123 to #127). The headings work by keyboard and screen reader
like the group toggles do.

## Module breakdown

| Path | New / modified | Role |
| --- | --- | --- |
| `src/plg/officer_settings.py` | modified | `SidebarSection`, `FOLDED_GROUPS_MAX` (50), `GroupId` (UUID pattern). `OfficerSettings` / `SettingsUpdate` gain `folded_sections` and `folded_groups`, each fold named once. |
| `tests/test_settings_api.py` | modified | Defaults; folds saved beside the other settings and kept across a restart; refusals (unknown section, a fold named twice, a non-UUID group, more than 50 groups); stored folds no longer offered read as `[]`. |
| `web/openapi.json`, `web/src/lib/api/schema.d.ts` | regenerated | The two new settings. |
| `web/src/lib/settings.ts` | modified | `SidebarSection`, `SIDEBAR_SECTIONS`, `FOLDED_GROUPS_MAX`, the defaults, and the zod parse (each setting falls back on its own). |
| `web/src/app/shell/SettingsContext.tsx` | modified | `save(changes, { together })` batches changes: debounced by `SAVE_TOGETHER_MS`, flushed on pagehide, on visibilitychange to hidden and on unmount (keepalive, not queued), and before `forget()`. |
| `web/src/app/shell/FoldButton.tsx` | new | The shared disclosure button: chevron, name and optional count, named "<name>, <n> conversations". |
| `web/src/app/shell/GroupSection.tsx` | modified | Uses FoldButton for a group's toggle. |
| `web/src/app/shell/AppShell.tsx` | modified | Section headings as FoldButtons; folds read from the settings. `saveFolds` (only what changed, listed groups only, newest 50), `toggle`, `unfold`, `foldsOver`, `sectionOf`; Recent's count once listed. |
| `web/src/app/shell/collapsedGroups.ts` | deleted | The per-browser localStorage memory. |
| `web/src/app/shell/shell.module.css` | modified | Section headings: the fold button in the heading's small capitals, on the heading's own background, chevrons lined up with the groups'. Toggles get an inset focus ring, which the scrolling list no longer clips. |
| `web/src/test/msw.ts` | modified | Accepts settings PATCHes by default; `settingsSaves()` records them, shared by the shell tests. |
| `web/src/app/shell/Folds.test.tsx` | new | Recent fold, count, Groups and Pinned folds, first render, quick folds saved as one, flush on pagehide, deleted group, a group deleted elsewhere, only changed folds saved, drops onto folded targets, pinning into a folded Pinned. |
| `web/src/app/shell/ConversationGroups.test.tsx`, `SearchDialog.test.tsx`, `AppShell.test.tsx`, `web/src/app/api/*/route.test.ts` | modified | Settings-backed folds instead of localStorage; heading names; search unfolding a folded Groups section; the new settings in the route fixtures. |
| `web/e2e/settings.spec.ts`, `journeys.spec.ts`, `accessibility.spec.ts`, `helpers.ts` | modified | Folding saved as one PATCH, after a reload, in the first byte and in another browser; the groups journey's fold seen in another browser; axe with sections folded, also in the drawer. `savedAfter` is shared. |

## How it works

1. plg-api stores each setting as one row per officer in `plg_settings`. A save writes only the settings it names, so
   section folds and group folds never overwrite each other's row.
2. The (shell) layout renders `AppShell` inside `SettingsRoot`, using the cookie copy of the settings. AppShell builds
   one set of folds from `folded_sections` and `folded_groups` (group IDs are UUIDs, so they never clash with a section
   name). Every heading and group renders folded or unfolded from that set during server rendering.
3. A click on a heading or group calls `toggle(fold)`, which calls `saveFolds(next)`. That works out the sections, the
   listed groups' folds (newest 50) and what changed, then calls `save(changes, { together: true })`.
4. `SettingsContext` applies the change at once, so the officer sees the fold, and merges it into the waiting batch. The
   batch goes as one PATCH through the BFF (`/api/settings`). The BFF relays it to plg-api and rewrites the cookie copy
   from the reply, so the next page's first paint is right.
5. In another browser, the server renders from that browser's own cookie copy. The background check (GET
   `/api/settings`) then applies what plg-api holds. A fresh sign-in writes the cookie copy from plg-api, so a new
   browser is right from its first paint.

## Workflow map

```
click heading / group ─▶ AppShell.toggle ─▶ saveFolds ─▶ useSettings().save(changes, {together})
                                                            │ applied at once (re-render, folded)
                                                            ▼
                                     waiting batch ──(800 ms quiet | pagehide | hidden | unmount | sign-out)──▶ PATCH /api/settings (BFF)
                                                                                                         │
                                       plg_settings cookie copy ◀── rewritten from reply ◀── PATCH /settings (plg-api, SettingsStore)
                                                │
next page load ─▶ (shell) layout currentSettings() ─▶ SettingsRoot initial ─▶ AppShell folds (first paint)
                                                                         └─▶ background check GET /api/settings

menu move / pin / unpin / search open ─▶ foldsOver(item) ─▶ unfold(...) ─▶ saveFolds (focus can follow)
group deleted ─▶ unfold(group) ─▶ saveFolds (dropped)        conversation dropped ─▶ moved(focus: false): folds kept
```

## Known limits and decisions

- At most 50 groups stay folded: the settings' cookie copy has to fit in 4 KB. If an officer folds a 51st, the oldest
  fold is unfolded.
- A group deleted in another browser stays in the saved folds until the next fold save in any browser drops it. It is
  never shown, because the folds are only applied to listed groups.
- A conversation dropped on a folded group or folded Recent leaves it folded (its count goes up). Moving it by the menu
  unfolds the destination, because focus follows the moved conversation there.
