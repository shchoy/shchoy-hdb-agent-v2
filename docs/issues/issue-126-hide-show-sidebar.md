# Issue #126: Hide and show the sidebar

## What was built

On a desktop (48rem and wider), an officer can now hide the sidebar so the screen gets the window's full width, and show it again.

- A **Hide menu** icon button sits at the left of the sidebar's brand row.
- While the sidebar is hidden, a small pill at the top left holds **Show menu**, **Search** and **New conversation**. It sits where Hide menu was and stays in place as the page scrolls.
- **Ctrl+B** (⌘B on a Mac) hides or shows the sidebar from anywhere in the app. Each toggle's tooltip shows the shortcut after its name, and `aria-keyshortcuts` announces it.
- **Focus:**
  - When the officer hides the sidebar, focus moves to Show menu.
  - When they show it, focus moves to Hide menu, inside the sidebar.
  - If the sidebar disappears any other way while focus is in it, focus moves to Show menu instead of falling to the page. This happens when the background check finds it hidden in another browser, or when the phone drawer closes as the window widens.
  - If Show menu has focus and the window narrows to a phone's width, focus moves to the Menu button.
- **Search:** Ctrl/⌘K opens search while the sidebar is hidden, as does the Search button in the pill.
- **Below 48rem nothing changes.** The Menu button opens the same drawer, the drawer has no Hide menu button, and Ctrl+B is left to the browser.
- **Saving:** the choice is saved per officer in plg-api with their other settings (`sidebar: "shown" | "hidden"`). The server renders it from the settings cookie copy, so the sidebar never flashes on first paint, even with JavaScript off.

## How it fits the project

This is the fourth setting built on the per-officer settings from #123, after the theme (#123), the conversation's text size and font (#124) and the colour scheme (#125). It needed no new plumbing:

- the field joins `OfficerSettings` and `SettingsUpdate`;
- the BFF's cookie copy carries it through the shared `parseSettings`;
- the app shell reads it from `useSettings()`.

It gives officers more room on smaller desktop screens, and while the sidebar is hidden it keeps the two main sidebar actions (Search, New conversation) one click away.

## Modules

| Path | New / modified | Role |
| --- | --- | --- |
| `src/plg/officer_settings.py` | modified | `SidebarChoice` (`shown` / `hidden`, default `shown`) on `OfficerSettings` and `SettingsUpdate` |
| `tests/test_settings_api.py` | modified | Shown by default; hidden is saved beside the other settings and kept across a restart; an unknown value gets 422; a stored value no longer offered reads as shown |
| `web/openapi.json`, `web/src/lib/api/schema.d.ts` | regenerated | `sidebar` in the settings schemas |
| `web/src/lib/settings.ts` | modified | `SidebarChoice`, `SIDEBAR_CHOICES`, default `shown`, falls back on its own in `parseSettings` |
| `web/src/app/shell/AppShell.tsx` | modified | Hide menu, the Show menu / Search / New conversation pill, `data-sidebar` and the sidebar's `hidden` attribute, the Ctrl/⌘B shortcut, focus handling |
| `web/src/app/shell/Tooltip.tsx` | modified | Optional `<kbd>` shortcut hint; placement `above` / `below`; the label in its own span for `aria-labelledby`; new `IconButton`, an icon-only button named by its tooltip (`unavailable` sets `aria-disabled` and keeps it focusable) |
| `web/src/app/shell/Footer.tsx` | modified | Sign out uses `IconButton`; the shared `.iconControl` class (was `.footerAction`) |
| `web/src/app/shell/icons.tsx` | modified | `SidebarIcon` (a window with its left panel) |
| `web/src/app/shell/shell.module.css` | modified | `.sidebar[hidden]`, the `.collapsed` sticky pill and one-column grid at 48rem and wider, `.iconControl`, the tooltip's below placement and its hint |
| `web/src/app/shell/AppShell.test.tsx` | modified | Buttons and tooltips; Ctrl+B and ⌘B; focus both ways; first render from the cookie copy; Ctrl/⌘K and Search while hidden; focus kept when the background check hides it; New conversation still focusable while answering; phone drawer unchanged; narrowing hands focus to Menu |
| `web/src/app/api/settings/route.test.ts`, `web/src/app/api/session/route.test.ts` | modified | The cookie copy carries `sidebar`, and an unknown value is copied as `shown` |
| `web/e2e/settings.spec.ts` | modified | Hide → full width → reload → first byte → another browser → shown there and then here on the next load; Ctrl/⌘B and Ctrl/⌘K; the 768px layout and the 390px drawer; JS-off first paint |
| `web/e2e/accessibility.spec.ts` | modified | axe with the sidebar hidden, in light and dark: tooltip shown, a cited answer, search opened from the pill, Library |
| `web/e2e/helpers.ts` | modified | `DEFAULT_SETTINGS` gains `sidebar`; `signIn` checks the persona's name is attached, since the footer may be hidden |
| `CLAUDE.md` | modified | Map updated |

## How it works

1. **Saving.** `toggleSidebar()` returns at once below 48rem (`sidebarIsDrawer()`). Otherwise it marks the toggle as asked for and calls `useSettings().save({ sidebar })`. `save` applies the change at once and queues a `PATCH /api/settings`. The BFF relays it to plg-api `PATCH /settings` and rewrites the httpOnly `plg_settings` cookie copy.
2. **Rendering.** `AppShell` reads `settings.sidebar`, which the server takes from the cookie copy through the `(shell)` layout's `SettingsRoot initial`.
   - The shell root carries `data-sidebar`.
   - The sidebar carries `hidden` while the setting says hidden and the phone drawer isn't open.
   - The pill is rendered only while the sidebar is hidden.
   - From 48rem up, CSS makes the grid one column with the pill's row on top. Below 48rem the pill is not displayed, and the phone's top bar and drawer work as before.
3. **Keyboard.** The shell's window `keydown` listener handles Ctrl/⌘K as before. It also handles Ctrl/⌘B, without Shift or Alt, ignoring key repeats. It skips that key behind the search or source dialog and below 48rem; in all other cases it calls `preventDefault` and toggles.
4. **Focus.** A layout effect on `sidebarGone` (hidden and drawer closed) and on `sidebarHidden` handles two cases:
   - the officer's own toggle, where focus goes to the other toggle;
   - the sidebar disappearing while it holds focus, where focus goes to Show menu.
   It runs before the browser drops focus from the hidden element. The media-query listener moves focus from the pill to the Menu button when the window narrows.

## Workflow map

```
Hide menu / Show menu click ─┐
Ctrl/⌘B (window keydown) ────┴─► toggleSidebar() ──(below 48rem: no-op)
                                        │
                                        ▼
                     useSettings().save({ sidebar })  ── applies at once ──► AppShell re-renders
                                        │                                   (data-sidebar, sidebar `hidden`,
                                        ▼                                    .collapsed pill, focus effect)
                     PATCH /api/settings (BFF) ──► plg-api PATCH /settings ──► SettingsStore (threads.sqlite)
                                        │
                                        ▼
                     plg_settings cookie copy rewritten
                                        │
next page load ─► (shell) layout currentSettings() ─► SettingsRoot initial ─► AppShell SSR: hidden from the first byte
                                        │
                                        ▼
                     background check GET /api/settings ─► choice made in another browser applied (focus rescued)
```

## Next steps / open points

- While the sidebar is hidden, the red count of pending approvals isn't visible, and nothing in the pill shows it. One option is a small Approvals link with the count in the pill.
- Ctrl+B is taken on every platform, as Ctrl+K already is. On a Mac this overrides Ctrl+B (move back one character) in text fields. Taking only ⌘B on a Mac would avoid this.
- With JavaScript off, a hidden sidebar can't be shown, because Show menu needs script. That is acceptable, since the rest of the app needs JavaScript too.
