# Issue #123: Settings page and compact sidebar footer, settings saved per officer

## What's been built

- **A settings store in plg-api.** `GET /settings` and `PATCH /settings` read and save the signed-in officer's own
  settings, kept in a new `plg_settings` table in `threads.sqlite`. Each setting is its own row, so a save changes only
  the settings it names. Two browsers that change different settings never overwrite each other; for the same setting
  the last save wins. Another officer's settings are never read or written. An existing threads database gains the
  table when it is opened.
- **The theme follows the officer.** The Light / Dark / System choice has moved from the sidebar to a new
  **Settings** screen (`/settings`) and is saved per officer. It follows them to any browser, and each persona keeps
  their own.
- **A cookie copy for the first paint.** The BFF keeps an httpOnly `plg_settings` cookie with the officer's settings,
  so the server renders `<html data-theme>` in the first byte (no flash, no inline script). The copy is:
  - rewritten at sign-in from plg-api, so switching persona switches settings;
  - rewritten after every save and by the background check;
  - cleared at sign-out.
- **A background check on each page load.** The shell asks plg-api for the officer's settings and applies any that
  were changed in another browser. If plg-api can't be reached, the app keeps the cookie copy. A save that fails shows
  a quiet "Couldn't save settings" status (role=status, never an error page), and the choice stays applied until the
  next reload.
- **The old cookie is retired.** The per-browser `plg_theme` cookie is no longer read and is deleted whenever the
  settings cookie is written. A choice saved there is not carried over.
- **A compact sidebar footer.** It shows only the officer's name, with a cogwheel **Settings** link (marked as the
  current page while on it) and a small **Sign out** icon button. Each is named by a tooltip that shows on hover and
  on keyboard focus and is dismissed with Escape.
- **Smaller sidebar text.** Sidebar text is 13px (section links, headings, conversation titles, Search, New
  conversation). Badges and the ⌘K hint stay at 12px, and the phone drawer matches.

## How it contributes

This is the settings store that every later setting joins: chat fonts, colour scheme, sidebar visibility and width,
and folded sections. A new setting needs four changes:

1. Add a field with a default to `OfficerSettings`.
2. Add an optional field to `SettingsUpdate`.
3. Add it to the zod schema in `web/src/lib/settings.ts`.
4. Add a control that calls `useSettings().save({...})`.

Persistence, partial saves, the cookie copy, the first paint and the cross-browser check all come for free.

## Module breakdown

| Path | New / Modified | Role |
| --- | --- | --- |
| `src/plg/officer_settings.py` | New | `OfficerSettings` (defaults), `SettingsUpdate` (partial, unknown fields refused), `SettingsStore` (the `plg_settings` table, one row per officer and setting; upserts only the settings named) |
| `src/plg/api/app.py` | Modified | `GET /settings`, `PATCH /settings` for the signed-in officer |
| `tests/test_settings_api.py` | New | HTTP seam: defaults, save survives restart, partial save + last save wins, privacy + 401, 422 refusals, pre-#123 DB upgrade |
| `web/openapi.json`, `web/src/lib/api/schema.d.ts` | Modified (generated) | New endpoint and model types |
| `web/src/lib/settings.ts` | New | Shared (client-safe) settings types, `SETTINGS_COOKIE`, `DEFAULT_SETTINGS`, `THEMES`, lenient parsing (`parseSettings`, `settingsFromCookie`), `themeOf` |
| `web/src/lib/server/settings.ts` | New | `currentSettings()` for server components; `setSettingsCookie` / `clearSettingsCookie` (also delete the retired `plg_theme`) |
| `web/src/lib/server/session.ts` | Modified | Shared `COOKIE_OPTIONS` for the BFF's own cookies |
| `web/src/lib/server/plg-api.ts` | Modified | `getSettings`, `saveSettings` |
| `web/src/app/api/settings/route.ts` (+ test) | New | BFF: GET = background check, PATCH = save; a 200 rewrites the cookie copy, 502 when plg-api is unreachable leaves it |
| `web/src/app/api/session/route.ts` (+ test) | Modified | Sign-in loads that officer's settings into the cookie copy (unreadable → cleared); sign-out clears it |
| `web/src/app/layout.tsx` | Modified | `<html data-theme>` from the cookie copy |
| `web/src/app/(shell)/layout.tsx` | Modified | Wraps `AppShell` in `SettingsRoot` with the cookie copy |
| `web/src/app/shell/SettingsContext.tsx` | New | `SettingsRoot` / `useSettings()`: background check, apply theme, queued saves, `forget()` at sign-out |
| `web/src/app/shell/Footer.tsx` | New | Name + Settings link + Sign out button |
| `web/src/app/shell/Tooltip.tsx` | New | Tooltip that names an icon-only control (hover/focus, Escape) |
| `web/src/app/shell/AppShell.tsx` | Modified | Footer replaces the theme toggle and persona block |
| `web/src/app/shell/icons.tsx` | Modified | `SettingsIcon`, `SignOutIcon` |
| `web/src/app/shell/shell.module.css`, `web/src/app/globals.css` | Modified | 13px sidebar (`--text-sidebar`), footer and tooltip styles; old theme/persona styles removed |
| `web/src/app/settings/SettingsScreen.tsx`, `settings.module.css` (+ test) | New | The Settings screen: Appearance → Theme, "Couldn't save settings" status |
| `web/src/app/(shell)/settings/page.tsx` | New | `/settings` route inside the shell |
| `web/src/app/shell/ThemeToggle.tsx`, `web/src/lib/theme.ts`, `web/src/lib/server/theme.ts`, `web/src/app/SignOutButton.tsx` | Removed | Replaced by the above |
| `web/src/test/shell.tsx`, `web/src/test/msw.ts`, `web/src/test/cookies.ts` | Modified / New | `inShell(screen, user, settings)`, default GET `/api/settings` handler, Set-Cookie reader |
| `web/e2e/settings.spec.ts` (was `theme.spec.ts`), `web/e2e/accessibility.spec.ts`, `web/e2e/helpers.ts` | Modified | Cross-browser and cross-persona e2e, sidebar sizes, JS-off first paint, axe on Settings and the drawer footer; `resetSettings` |

## How it works

1. **Saving.** `PATCH /settings` takes `{theme?: ...}`. Each field that is present and not null is upserted as its own
   `(staff_id, name)` row with a JSON value, in one transaction. The reply is the officer's settings after the save:
   the saved values over the defaults.
2. **The cookie copy.** Only the BFF writes `plg_settings`. It is httpOnly and lasts as long as the session cookie. It
   is written from plg-api's reply:
   - at sign-in;
   - after each successful `PATCH /api/settings`;
   - on each successful background check (`GET /api/settings`).

   Sign-out expires it. The root layout reads it through `currentSettings()` and renders `data-theme` (Light or Dark;
   System renders none, so CSS follows `prefers-color-scheme`).
3. **The client.** `SettingsRoot` starts from the cookie copy that the server passed down. On mount it queues the
   background check. When the reply arrives it replaces the settings, unless the officer has saved since the page
   loaded, because a choice made here wins. A save:
   - applies the change at once (an effect sets `<html data-theme>`);
   - queues a PATCH behind any earlier request, so requests reach plg-api, and their cookie rewrites reach the
     browser, in the order they were made;
   - resolves `false` if plg-api couldn't save, and the screen then shows "Couldn't save settings".
4. **Sign out.** `forget()` waits for queued requests, so none can set the cookie copy again after it is cleared,
   and resets the page to the defaults. Then `DELETE /api/session` clears both cookies, and the sign-in page follows
   the OS.
5. **Switching persona.** Signing in as another persona rewrites the cookie copy from that officer's saved settings.
   The shell mounts fresh with them.

## Workflow map

```
Settings screen ──save({theme})──▶ SettingsRoot ──(queue)──▶ PATCH /api/settings (BFF) ──▶ PATCH /settings (plg-api)
      ▲                              │  apply <html data-theme>          │ 200: Set-Cookie plg_settings      │ SettingsStore.update
      │ useSettings()                │                                   ▼                                   ▼ plg_settings rows
      └──────────────────────────────┤                              browser cookie copy               threads.sqlite
                                     │
page load ── (shell) layout: currentSettings() ◀── plg_settings cookie ──▶ root layout <html data-theme> (first paint)
                                     │
                                     └──(queue) GET /api/settings (BFF) ──▶ GET /settings ──▶ SettingsStore.get
                                              200: Set-Cookie + apply (unless saved meanwhile); 502: keep the copy

sign-in  POST /api/session ──▶ GET /personas (known persona) + GET /settings ──▶ Set-Cookie plg_user + plg_settings (−plg_theme)
sign-out Footer ──▶ forget() (await queue, defaults) ──▶ DELETE /api/session ──▶ clear plg_user + plg_settings (−plg_theme)
```

## Notes and next steps

- A save that fails keeps the choice on screen until the next reload, which then returns to the saved value. This was
  a deliberate choice: the status says it wasn't saved, and the officer's click isn't undone under them.
- The tooltip's inverted colours (`--color-text` on `--color-bg`) are checked by axe in the e2e suite, in both themes.
  `tokens.test.ts` doesn't cover them.
- Later settings join `OfficerSettings` / `SettingsUpdate` and the zod schema in `web/src/lib/settings.ts`. Sidebar
  width or folded sections would replace today's per-browser `localStorage` for collapsed groups.
