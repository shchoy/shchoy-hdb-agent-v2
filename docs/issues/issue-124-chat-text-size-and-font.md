# Issue #124: Chat font size and font type

GitHub: https://github.com/shchoy/shchoy-hdb-agent-v2/issues/124 (blocked by #123, the Settings page)

## What's been built

On the Settings screen a new **Conversation text** card lets an officer choose how large the Ask conversation's
text is, and which font it uses:

- **Text size**: *A− Smaller* and *A+ Larger* step through 87.5%, 100%, 112.5%, 125% and 150% (default 100%).
  The current size is shown (a live `<output>`). Each button is unavailable at its end, and Reset returns to 100%.
  The buttons use `aria-disabled`, so keyboard focus is never lost.
- **Font**: Hanken Grotesk (the app's own, the default), System sans, Serif, Rounded and Monospace. The four extra
  ones are the device's own font stacks, so nothing is downloaded. Each name is shown in its own font.
- **Preview**: a sample sentence in the chosen size and font, updated as either changes.

Both settings apply to the whole Ask screen: question bubbles, answers, the cards under answers, Show steps (with
its SQL), the composer and the sources panel. Code and SQL scale with the text but stay monospace. These stay as
they were:

- the sidebar (13px);
- the page heading;
- every other screen;
- the sandboxed letter preview, whose frame is its own document.

A change applies at once. It is saved per officer in plg-api beside the theme, and is right on the first paint
(server-rendered from the settings cookie copy).

## How it fits the project

Officers read long cited answers, letters and SQL in the Ask conversation. A larger text size, or a font they find
easier to read (serif, rounded), helps legibility and accessibility without zooming the whole app. The sidebar
stays compact (#123) and the other screens keep their dense layouts.

The feature reuses the #123 plumbing end to end:

- plg-api `GET/PATCH /settings`, with one row per setting (partial saves, last save wins);
- the BFF's httpOnly cookie copy for the first paint;
- `SettingsRoot`'s optimistic, queued saves and its background check for changes made in another browser.

Only two new settings and one CSS mechanism were added.

## Module breakdown

| Path | New / modified | Role |
| --- | --- | --- |
| `src/plg/officer_settings.py` | modified | `chat_text_size`: a float restricted to `CHAT_TEXT_SIZES`, listed as an enum in the OpenAPI. `chat_font`: a Literal. Both are added to `OfficerSettings` (with their defaults) and `SettingsUpdate`. A stored value no longer offered reads as its default. |
| `tests/test_settings_api.py` | modified | Defaults now include the two settings. Steps and fonts are saved beside the theme and kept across a restart. A size between the steps or an unknown font gets 422. An old stored value falls back to its default. |
| `web/openapi.json`, `web/src/lib/api/schema.d.ts` | modified (generated) | `chat_text_size: 87.5 \| 100 \| 112.5 \| 125 \| 150` and `chat_font: "hanken" \| …`. |
| `web/src/lib/settings.ts` | modified | `CHAT_TEXT_SIZES`, `CHAT_FONTS`, `stepChatTextSize`, and `chatTextAttributes` (the `data-chat-size` / `data-chat-font` attributes). The zod cookie/API parser falls back per setting. |
| `web/src/app/globals.css` | modified | The `--text-*` sizes are `calc(rem * var(--text-scale, 1))`, declared for `:root, [data-chat-size]`. A `--text-scale` rule per size. A `[data-chat-font]` rule swaps `--font-sans` for a system stack (`--font-system`, `--font-serif`, `--font-rounded`, `--font-mono`). `button[aria-disabled="true"]` looks like a disabled button. |
| `web/src/app/AskScreen.tsx` | modified | The screen's root carries `chatTextAttributes(useSettings().settings)`. |
| `web/src/app/ask.module.css` | modified | Fixes needed at 150% on a phone:<br>- The composer is `min-width: 0` with a `minmax(0, 1fr)` column, so the textarea's own width can't widen the screen.<br>- Show steps is `min-width: 0`, so a result table can't widen the turn.<br>- SQL uses `overflow-wrap: anywhere`.<br>- The source viewer header uses `overflow-wrap: anywhere`, so a long underscore-joined file name can't widen the sources panel. |
| `web/src/app/ReasoningPanel.tsx` | modified | The result table sits in `TableScroll` ("Query n result": a named, focusable region), so a keyboard can scroll it sideways on a phone. axe flagged the old plain scroll box at 150%. |
| `web/src/app/settings/SettingsScreen.tsx`, `settings.module.css` | modified | The Conversation text card: size stepper, font radiogroup and preview. |
| `web/src/test/chatText.ts` | new | `chatTextOf(element)`: the size and font an element is rendered with, for jsdom tests. |
| `web/src/app/settings/SettingsScreen.test.tsx`, `AskScreen.test.tsx`, `tokens.test.ts`, `api/settings/route.test.ts`, `api/session/route.test.ts`, `shell/AppShell.test.tsx`, `src/test/msw.ts` | modified | Web tests:<br>- steps, ends, reset, font choice, preview;<br>- the Ask screen's parts follow the setting and the sidebar doesn't;<br>- the background check;<br>- a CSS contract: each size and font has its rule;<br>- the cookie copy carries the new settings. |
| `scripts/e2e_server.py` | modified | Scripts `DATA_QUESTION` (a rejected then a successful query) so e2e can check SQL in Show steps. |
| `web/e2e/helpers.ts` | modified | `DATA_QUESTION`, `saveSettings`, `fontOf`, `layoutProblems`; `resetSettings` resets every setting. |
| `web/e2e/settings.spec.ts` | modified | Change size and font on Settings, then check computed sizes and fonts on Ask, Show steps and SQL. The sidebar and Library are unchanged. Still applied after a reload and in the first byte; Reset works; first paint with JS off. |
| `web/e2e/accessibility.spec.ts` | modified | The Ask screen at 150% on a 390px phone in both themes: the welcome, a cited answer with the sources panel and a source open, a data answer's Reasoning, a draft letter. Checks: axe, no page overflow, `layoutProblems` empty, the letter frame still 416px. |
| `CLAUDE.md` | modified | Map updated. |

## How it works

1. **Saving.** Settings calls `useSettings().save({ chat_text_size })` or `save({ chat_font })`. The context applies the
   change at once and queues `PATCH /api/settings`. The BFF forwards it to plg-api `PATCH /settings`, which stores only
   that setting's row. The BFF then rewrites the httpOnly `plg_settings` cookie copy from plg-api's reply. If the save
   fails, a quiet "Couldn't save settings" status appears.
2. **Rendering.** The `(shell)` layout passes the cookie copy to `SettingsRoot`. `AskScreen` reads `useSettings()` and
   puts `data-chat-size="125" data-chat-font="serif"` on its root element. This is server-rendered, so the first paint
   is already right. The background check then applies plg-api's values if another browser changed them.
3. **Scaling.** A CSS custom property is resolved where it is declared. So `globals.css` declares the type sizes for both
   `:root` and `[data-chat-size]`:
   - On `:root`, `--text-scale` is unset, so everything stays at its normal size.
   - On the Ask root, `[data-chat-size="125"]` sets `--text-scale: 1.25`, so every `var(--text-sm)` etc. inside the
     conversation is 1.25× larger.
   - Spacing (rem) doesn't scale, and the sidebar's `--text-sidebar` isn't part of the scale.
4. **Font.** `[data-chat-font="serif"]` sets `--font-sans: var(--font-serif)`, and the region uses `var(--font-sans)`.
   Buttons and inputs inherit it (`font: inherit`). Code and SQL keep the browser's monospace and scale with their parent.
5. **Letter preview.** It is a sandboxed iframe with its own stylesheet (15px system-ui) and a 26rem frame, so it never
   changes.

## Workflow map

```
Settings screen (SettingsScreen.tsx: ConversationText)
  │  Smaller / Larger / Reset / Font radio
  ▼
SettingsContext.save(changes) ──► applies at once (React state)
  │                                   │
  │ queued PATCH /api/settings        ▼
  ▼                                 AskScreen root  {...chatTextAttributes(settings)}
BFF /api/settings (route.ts)          │  data-chat-size / data-chat-font
  │  X-PLG-User                       ▼
  ▼                                 globals.css  [data-chat-size] → --text-* × --text-scale
plg-api PATCH /settings                           [data-chat-font] → --font-sans = system stack
  │  SettingsUpdate (422 if not a step / unknown font)   │
  ▼                                                      ▼
SettingsStore (threads.sqlite plg_settings)        bubbles, answers, cards, Show steps (SQL mono),
  │                                                composer, sources panel; NOT sidebar, h1,
  ▼                                                other screens, letter iframe
reply → BFF rewrites httpOnly plg_settings cookie
  │
  ▼
next page load: (shell) layout currentSettings() → SettingsRoot initial → server-rendered attributes (first paint)
               then background GET /api/settings → newer values from another browser
```

## Next steps

- The Rounded stack has no real rounded face on most Windows machines, where it ends at Calibri and looks close to
  System sans. A self-hosted rounded font would need a download, which the issue ruled out.
- plg-api's lax float parsing also accepts a numeric string such as `"150"`. That is harmless; it could be made strict
  if wanted.
- The label reads "Font" where the issue says "Font type". Rename it if the product wording should match.
