# Issue #129: Workspace group with the approvals count

## What's been built

- The sidebar's **Ask** link is gone. New conversation and picking a conversation still open the Ask screen.
- **Approvals, Tasks, Document check, Library and Memory** sit under a foldable **Workspace** heading in the `Main` nav,
  a disclosure button like the Pinned, Groups and Recent conversations headings (#128).
- Its folded state is saved per officer: `folded_sections` now takes `"workspace"` beside `pinned | groups | recent`
  (plg-api `OfficerSettings`, the web's `SIDEBAR_SECTIONS`), so it is folded from the first paint (cookie copy) and in
  any browser.
- **Folding never hides that approvals are waiting.** While Workspace is folded and approvals are pending, its heading
  shows the count as a red number in a circle. The button is named "Workspace, N pending approvals" ("1 pending approval"
  for one). Hovering the heading, or focusing its button by keyboard, shows a tooltip in the same words, and Escape hides
  it (WCAG 1.4.13). Nothing shows at 0.
- Unfolded, the count stays on the Approvals link as before ("Approvals, N pending").

## How it contributes

The sidebar now leads with what officers act on (their conversations) and keeps the screens together in one group that
can be folded out of the way, like the conversation sections. Pending approvals are the one thing that must never be
folded away, so the count follows the officer: on Approvals when the group is open, on its heading when it is folded.

## Module breakdown

| Path | New / modified | Role |
|---|---|---|
| `src/plg/officer_settings.py` | modified | `SidebarSection` adds `"workspace"`; `folded_sections` accepts it (each once) |
| `web/src/lib/settings.ts` | modified | `SIDEBAR_SECTIONS` = workspace, pinned, groups, recent (top to bottom) |
| `web/openapi.json`, `web/src/lib/api/schema.d.ts` | regenerated | the new enum value |
| `web/src/app/shell/AppShell.tsx` | modified | no Ask link; Workspace heading (FoldButton) over the five links; `workspaceBadge` while folded with approvals pending; the tooltip beside the heading in an always-present `.tipped` wrapper |
| `web/src/app/shell/FoldButton.tsx` | modified | optional `badge` {count, words}: a red count in place of the conversations count, named "<name>, <words>" |
| `web/src/app/shell/Tooltip.tsx` | modified | `useDismissible()`: Escape hides a tooltip until the pointer or focus leaves; shared by Tooltip and the Workspace heading |
| `web/src/app/shell/icons.tsx` | modified | `AskIcon` removed (unused) |
| `web/src/app/shell/shell.module.css` | modified | Workspace heading not sticky, its row holds the tooltip, the heading-sized red badge |
| `tests/test_settings_api.py` | modified | `workspace` saved beside the others, kept across a restart, named twice → 422 |
| `web/src/app/shell/Workspace.test.tsx` | new | fold + save, folded count, tooltip words, accessible name (button and heading), singular, none at 0, first render folded |
| `web/src/app/shell/AppShell.test.tsx` | modified | the five links, no Ask link, nothing current on Ask |
| `web/e2e/settings.spec.ts` | modified | fold Workspace with a pending letter: red count, name, hover tooltip, Escape, another browser; New conversation replaces the Ask link |
| `web/e2e/accessibility.spec.ts` | modified | axe with Workspace folded and its tooltip shown, also in the phone drawer; the drawer has no Ask link |
| `web/e2e/helpers.ts` | modified | `pendingApprovals(page)`, `waitingWords(n)` |

## How it works

1. `AppShell` reads `folded` (folded_sections + folded_groups from `useSettings()`, server-rendered from the cookie copy).
   `workspaceOpen = !folded.has("workspace")`.
2. The Workspace `FoldButton` toggles `"workspace"` through `toggle` → `saveFolds` → `save(…, {together: true})`: one
   debounced `PATCH /api/settings` → plg-api `PATCH /settings` (validated by `FoldedSections`).
3. `refresh()` (on every screen change, and after a run or decision via `useShell().refresh()`) reads `/api/approvals`
   into `pending`.
4. Folded with `pending > 0` → `workspaceBadge = {count, words}` → the button shows the red badge, named
   "Workspace, <words>", and the wrapper renders a `role=tooltip` with `<words>`, shown by CSS (`.tipped:hover`,
   `:has(:focus-visible)`) unless `useDismissible` marked it dismissed (Escape).
5. The wrapper and the button are always rendered, so the button is never remounted as the count comes and goes
   (focus stays on it). The tooltip sits beside the `h2`, so the heading's name is never read twice.

## Workflow map

```
officer clicks Workspace ──► FoldButton.onToggle ──► AppShell.toggle("workspace") ──► saveFolds
                                                                                        │
                                                         useSettings().save({folded_sections}, {together: true})
                                                                                        │ (debounced 800 ms)
                                                           BFF PATCH /api/settings ──► plg-api PATCH /settings
                                                                 │ rewrites plg_settings cookie      │ SettingsStore (threads.sqlite)
                                                                 ▼                                   ▼
                                            next page / other browser: first paint folded     GET /settings → folded_sections

answer proposes a letter ──► shell.refresh() ──► GET /api/approvals ──► pending
                                                                          │
                       Workspace open ──► Approvals link badge "Approvals, N pending"
                       Workspace folded ─► FoldButton badge "Workspace, N pending approvals" + role=tooltip (hover/focus; Escape hides)
```
