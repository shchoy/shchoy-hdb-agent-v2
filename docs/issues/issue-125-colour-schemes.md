# Issue #125: Colour schemes, Orange by default

## What's been built

Settings gains a **Colour** choice beside Light / Dark / System. There are five schemes: **Orange** (the new default), **Teal** (the palette before this change), **Blue**, **Violet** and **Graphite**. Each option is a chip with a swatch of its own colours and its name, and no brand names appear.

A scheme recolours the app's primary colour on every screen, in both light and dark mode. That covers filled and outlined buttons, the current item, links, focus rings and tints. Red (alerts, overdue, problems, danger buttons), green (success) and amber (warnings) stay the same in every scheme.

- **Who sees Orange:** officers who never chose, and the sign-in page.
- **Orange's colours:** `#FF9900` fills with dark navy `#232F3E` text, and a deeper orange `#A64D00` for links, focus and button edges. Dark mode has its own lightened values.
- **The other schemes:** Blue, Violet and Graphite use the issue's starting values (`#1D5FBF`, `#6D3FC0`, `#3D4A5C`) unchanged, because all of them meet AA. Teal keeps its old values exactly.

A choice applies at once, is saved per officer in plg-api with the other settings, and is right on the first paint. The server renders it on `<html data-color-scheme>` from the settings cookie copy. The sandboxed letter preview keeps its own paper-white look: its frame is a separate document with fixed colours.

## How it fits the project

This is the third setting in the per-officer settings that #123 introduced, after the theme and the conversation text from #124. It reuses the same path end to end:

- plg-api's `SettingsStore` saves each setting separately.
- The BFF keeps a cookie copy, and the root layout renders it for the first paint.
- `SettingsRoot` applies a change at once, then runs a background check.

Splitting the primary colour into a *fill* role and a *text and lines* role also makes the design tokens ready for any scheme whose fill is too light to use as text, as Orange's is.

## Modules

| Path | New / modified | Role |
| --- | --- | --- |
| `src/plg/officer_settings.py` | modified | `ColorScheme` literal; `OfficerSettings.color_scheme` (default `orange`) and `SettingsUpdate.color_scheme` |
| `tests/test_settings_api.py` | modified | Covers: Orange by default, each scheme saved separately beside the theme, kept across a restart, unknown scheme 422, one no longer offered reads as Orange |
| `web/openapi.json`, `web/src/lib/api/schema.d.ts` | regenerated | The new field |
| `web/src/lib/settings.ts` | modified | `ColorScheme`, `COLOR_SCHEMES` (Orange first), default, per-setting fallback in `parseSettings` |
| `web/src/app/globals.css` | modified | Scheme palettes; the scheme rules `:root, [data-color-scheme="orange"]` then Teal, Blue, Violet, Graphite; new roles `--color-primary-fill` / `-fill-hover`; buttons filled with the fill role and edged in the line colour |
| `web/src/app/tokens.test.ts` | modified | AA contrast for every scheme × theme; each scheme sets exactly the primary roles; Orange's literals; Teal unchanged; red/green/amber the same everywhere; focus on tints |
| `web/src/app/layout.tsx` | modified | Renders `data-color-scheme` from the cookie copy (Orange when signed out) |
| `web/src/app/shell/SettingsContext.tsx` | modified | `applyAppearance` sets `data-theme` and `data-color-scheme` on `<html>` |
| `web/src/app/settings/SettingsScreen.tsx`, `settings.module.css` | modified | The Colour radiogroup with swatches; the chosen Theme segment is edged in the line colour (3:1 on a light fill), and its focus ring takes the fill's text colour |
| `web/src/app/shell/shell.module.css`, `doc-check/doc-check.module.css`, `ask.module.css` | modified | Solid fills use the fill role; comments no longer say teal |
| `web/src/app/settings/SettingsScreen.test.tsx`, `shell/AppShell.test.tsx`, `api/settings/route.test.ts`, `api/session/route.test.ts` | modified | The choice, default, saved, applied at once, background check, sign-out back to Orange, cookie copy fallback |
| `web/e2e/settings.spec.ts`, `accessibility.spec.ts`, `helpers.ts` | modified | Orange by default (light and dark fills, sign-in page); Blue switched, on other screens, in the first byte, after Dark and a reload; Violet first paint with JS off; accessibility checks on the default Orange |

## How it works

- **The roles a scheme sets.** Each scheme rule in `globals.css` sets only these:
  - `--color-primary` and `--color-primary-hover`: the colour as text and lines (links, outlined buttons, button edges, accents).
  - `--color-primary-fill`, `--color-primary-fill-hover` and `--color-on-primary`: solid fills and the text on them.
  - `--color-primary-tint` and `--color-primary-tint-strong`: the current item, a picked row, hovers.
  - `--color-focus`: the focus ring.
- **Why Orange is the default without an attribute.** Orange's rule also matches `:root`. The other schemes' rules come after it with the same specificity, so `<html data-color-scheme="teal">` takes Teal's values.
- **How a swatch shows its own scheme.** A swatch carries its scheme's `data-color-scheme`, so inside it the roles resolve to that scheme whatever the app is in.
- **Light and dark.** Every role is `light-dark(light, dark)`, so a scheme follows the theme. The dark values are lightened to read on dark surfaces.

## Workflow

```
Settings (Colour radio) ── save({color_scheme}) ──► SettingsRoot
   │                                                  │ applyAppearance: <html data-color-scheme="blue"> (at once)
   │                                                  ▼
   │                                       PATCH /api/settings (BFF) ──► PATCH /settings (plg-api)
   │                                                  │                       SettingsStore (threads.sqlite)
   │                                                  ◄── settings ───────────┘
   │                                       cookie copy plg_settings rewritten
   ▼
next page load: RootLayout reads the cookie copy → <html data-theme data-color-scheme> (first byte)
   → globals.css scheme rule recolours the --color-primary* roles → every screen's CSS (tokens only)
sign-out: cookie cleared → sign-in page Orange (the :root default)
```

## Next steps

- Check the Orange tints by eye. Their hue (about 34–36°) is close to amber's warning background and `<mark>` highlight (about 46–51°). Warnings always carry words, so colour is never the only cue, but the tints could move toward peach if they read as warnings.
