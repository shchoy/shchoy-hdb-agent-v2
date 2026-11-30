# Issue #127: Resize the sidebar by dragging its edge

## What's been built

On a desktop, the officer can drag the sidebar's right edge to make it wider or narrower, so long conversation titles fit or the screen gets more room.

- **Limits.** The width runs from 14rem to 28rem. Dragging snaps it to the nearest quarter rem.
- **Reflow.** The screen beside the sidebar reflows as the edge moves.
- **Keyboard.** The edge is a focusable vertical separator named "Resize menu", and its width is announced (for example "19 rem wide"):
  - the arrow keys step it by half a rem;
  - Page Up / Page Down step it by 2rem;
  - Home / End go to the limits.
- **Visible states.** A line in the colour scheme's primary colour shows on hover, on keyboard focus and while dragging. The edge also has a focus outline.
- **Reset.** Double-clicking the edge puts the width back to 17rem.
- **Saving.** The width is saved per officer in plg-api, with the other settings (`sidebar_width`):
  - a drag saves once, when it ends, and only if the edge moved;
  - each keyboard step saves as it is made.
- **First paint.** The width is rendered from the settings cookie copy, so the first paint is right.
- **Hidden sidebar (#126).** While the sidebar is hidden there is no edge. Showing it restores the saved width.
  - If the sidebar is hidden in the middle of a drag, the drag is dropped and nothing is saved.
- **Phones.** Below 48rem the drawer is unchanged: it stays 17rem wide and has no edge.

## How it contributes

This continues the per-officer settings work (#123–#126). The officer's layout follows them to any browser in the same way as the theme, the colour scheme, the conversation text and the hidden sidebar.

Long conversation titles, group names and pinned items fit when the sidebar is wider. A narrower sidebar gives the screens (answers, tables, the sources panel) more room.

## Module breakdown

| Path | New / modified | Role |
|---|---|---|
| `src/plg/officer_settings.py` | modified | `sidebar_width` setting, validated by the `SidebarWidth` type: strict float, 14–28, quarter rems; default 17. A stored value that is no longer offered reads as 17. |
| `tests/test_settings_api.py` | modified | Default, save beside `sidebar: hidden`, survives a restart, refusals with 422, stale stored values. |
| `web/openapi.json`, `web/src/lib/api/schema.d.ts` | modified (generated) | The new setting in the API types. |
| `web/src/lib/settings.ts` | modified | Default 17; `SIDEBAR_WIDTH` limits; `clampSidebarWidth` (limits + nearest quarter rem); zod check (an invalid value falls back to 17). |
| `web/src/app/shell/SidebarEdge.tsx` | new | The `role=separator`: pointer drag (window listeners and pointer capture), key steps, double-click reset, cleanup when unmounted mid-drag. |
| `web/src/app/shell/AppShell.tsx` | modified | Holds `dragWidth` while a drag is under way and puts the width in `--sidebar-chosen-width` on `.shell`. Renders the edge only when the sidebar is shown and the drawer is closed. Saves through `useSettings().save`. |
| `web/src/app/shell/shell.module.css` | modified | The grid column reads `--sidebar-chosen-width`. The `.edgeZone` strip is fixed in place and hidden below 48rem. Hover/focus line, resize cursor while dragging, reduced-motion opt-out. |
| `web/src/app/shell/AppShell.test.tsx` | modified | Separator attributes, first render, keyboard steps and limits, drag saved once, a press without a move saves nothing, double-click reset, hidden state, hiding mid-drag. |
| `web/src/app/api/{session,settings}/route.test.ts` | modified | The cookie copy carries the width; an invalid width falls back to 17. |
| `web/e2e/settings.spec.ts`, `web/e2e/helpers.ts` | modified | Drag (limits, one PATCH, reflow), reload and first byte, keyboard, double-click, hidden → shown, phone drawer. Default settings reset. |
| `web/e2e/accessibility.spec.ts` | modified | axe check with the edge focused and stepped, on Ask and the Library. |

## How it works

1. **On the server.** The (shell) layout reads the settings cookie copy and renders `.shell` with `style="--sidebar-chosen-width:<w>rem"`. The grid's first column is `var(--sidebar-chosen-width, var(--sidebar-width))`. The phone drawer keeps using `--sidebar-width`.
2. **Dragging.**
   - On pointer down, `SidebarEdge` records where the pointer and the width started and captures the pointer.
   - On each pointer move, it computes `clampSidebarWidth(from + dx / rem)` and reports it through `onResize`. `AppShell` keeps it in `dragWidth`, so the layout follows the pointer without saving.
   - On pointer up, if the edge moved, `onCommit` calls `save({ sidebar_width })`. That applies the width at once (so it doesn't jump), then sends one PATCH. `dragWidth` is then cleared.
3. **Keyboard.** A key step clamps the new width and calls `onCommit` straight away. The edge keeps focus.
4. **Hiding.** When the sidebar is hidden (or the drawer opens), the edge unmounts. If a drag was under way, it is dropped and the saved width shows again.

## Workflow map

```
officer drags / presses keys on the edge
        │
        ▼
SidebarEdge (role=separator) ──onResize(w)──► AppShell dragWidth ──► .shell --sidebar-chosen-width (grid reflows)
        │ drag ends (moved) / key step / double click
        ▼
onCommit(w) ──► useSettings().save({sidebar_width}) ──► applied at once
                                   │
                                   ▼
                    BFF PATCH /api/settings ──► plg-api PATCH /settings ──► SettingsStore (plg_settings, threads.sqlite)
                                   │
                                   ▼
                    plg_settings cookie copy rewritten ──► next page load: server renders the width (first paint right)
```

## Next steps

- A keyboard user holding an arrow key sends one save per key repeat. The saves are queued and the last one wins. Waiting for a pause before saving would cut the requests.
- The limits (14, 28, 17) are written in Python, in TypeScript, and (the default) in CSS. If they change, all three must change together.
