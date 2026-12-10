# How the web app is tested: an overview and file map

Documents commit: 0b46218 (2026-12-09)

*A guide to the test suites of the PLG "Super-Librarian" web app (`web/`), written for someone learning AI
engineering. Companion to [web-overview.md](web-overview.md) (how the web app is built) and
[tests-overview.md](../tests-docs/tests-overview.md) (the Python tests). Checked against commit `0b46218` on `main`
(9 Dec 2026).*

**In numbers:** two layers. **Vitest** (component and BFF tests in jsdom/Node): 51 `*.test.ts(x)` files beside the code
they test, about 9,300 lines, **432 test cases**. **Playwright** (real browser, real web app, real plg-api, only Claude
scripted): 3 spec files in `web/e2e/`, about 2,500 lines with their helpers, **61 tests**. Plus 43 recorded fixture
files (SSE streams and JSON replies) in `src/test/fixtures/`.

---

## 1. The big picture in one paragraph

The web app is tested the same way the Python API is: **from the outside, by what a user would see or a client would
receive**. Component tests render a whole screen (usually inside the real app shell), click and type with
`user-event`, and assert on roles, names and text, never on React state. BFF tests call a route handler with a real
`NextRequest` and check what it forwarded to plg-api and what it relayed back. In both, **MSW (Mock Service Worker)
stands in for the network**, and the SSE streams it replays were **recorded from the real Python API** by
`scripts/record_sse_fixtures.py`, so the front end is tested against what the back end really sends. On top of that,
**Playwright** drives a real Chromium against the real Next.js dev server and a real plg-api, with only Claude
scripted, and runs **axe** accessibility checks in light and dark mode and at phone sizes.

## 2. The three layers, side by side

| Layer | Runs | What is real | What is fake | Proves |
|---|---|---|---|---|
| **BFF tests** (`src/app/api/**/*.test.ts`) | Vitest, Node environment (`// @vitest-environment node`) | The route handler, cookie reading, zod validation, `lib/server/plg-api.ts`, `relaySse` | plg-api (MSW at `http://plg-api.test`) | The officer's ID is forwarded from the cookie, refusals are relayed with their status, 401 without sign-in, 502 when plg-api is down, SSE streams through unchanged |
| **Component tests** (`src/app/**/*.test.tsx`) | Vitest + React Testing Library, jsdom | Every React component, the shell, `parseRunEvents`, settings logic | The BFF (MSW on relative `/api/...` URLs), `next/navigation` (mocked per file) | What the officer sees and can do: streamed answers, citations, cards, approvals, sidebar, keyboard and focus behaviour |
| **End-to-end** (`web/e2e/*.spec.ts`) | Playwright, Chromium | Browser, Next.js dev server, BFF, plg-api, LangGraph, LanceDB, DuckDB, SQLite | Claude (`ReplayingLLMClient` in `scripts/e2e_server.py`), embeddings (hashing) | Whole journeys across screens and browsers, persistence across reloads, first paint from cookies, accessibility (axe WCAG 2.1 A/AA) |

## 3. How a typical test is built

### A BFF test (trimmed from `src/app/api/threads/[id]/runs/route.test.ts`)

```ts
// @vitest-environment node
beforeEach(() => vi.stubEnv("PLG_API_URL", PLG_API));          // point the BFF at the fake plg-api

it("forwards the signed-in user and question to plg-api and streams the events through", async () => {
  const seen = [];
  server.use(                                                   // 1. fake plg-api: record what arrives
    http.post(`${PLG_API}/threads/t1/runs`, async ({ request }) => {
      seen.push({ user: request.headers.get("x-plg-user"), body: await request.json() });
      return sseResponse(fixture("answer"));                    //    reply with a recorded SSE stream
    }),
  );

  const response = await startRun("t1", "plg_user=S04");        // 2. call the handler with a session cookie

  expect(response.headers.get("content-type")).toMatch(/^text\/event-stream/);   // 3. assert on the relay
  expect(response.headers.get("x-accel-buffering")).toBe("no");
  expect(await response.text()).toBe(fixture("answer"));        //    byte-for-byte pass-through
  expect(seen).toEqual([{ user: "S04", body: { message: "Hi?" } }]);  // the cookie became X-PLG-User
});
```

### A component test (trimmed from `src/app/AskScreen.test.tsx`)

```tsx
it("streams the answer and shows the trajectory finished", async () => {
  server.use(threadsApi(), http.post("/api/threads/:id/runs", () => sseResponse(fixture("answer"))));

  await ask();                                   // render <AskScreen> in the shell, type a question, press Enter
  await runFinished();

  const answer = screen.getByRole("region", { name: "Answer" });
  expect(answer).toHaveTextContent("Under POL-003 v2.0, a letter of demand is issued once arrears reach 60 days [1].");
  await userEvent.setup().click(screen.getByText("Show steps"));
  expect(within(steps).getAllByRole("listitem").map((li) => li.textContent))
    .toEqual(["load_memory ✓ finished", "route ✓ finished", "knowledge ✓ finished", "merge ✓ finished", "write_memory ✓ finished"]);
});
```

What is real vs fake in that test:

| Part | Real or fake? |
|---|---|
| The SSE bytes | **Recorded** from the real plg-api (`answer.sse`), so the event shapes and order are genuine |
| SSE parsing and zod validation (`lib/events.ts`) | **Real** |
| `AskScreen`, `AnswerText` (markdown, `[n]` buttons), the app shell | **Real** |
| The BFF route `/api/threads/:id/runs` | **Fake** (MSW answers it in the browser test) |
| Next.js router (`usePathname`, `useRouter`) | **Mocked** with `vi.mock("next/navigation")` (no App Router under Vitest) |

## 4. Shared test helpers (`web/src/test/`)

| File | What it gives you |
|---|---|
| `setup.ts` | Loaded before every Vitest file: jest-dom matchers, starts MSW with `onUnhandledRequest: "error"` (any request a test didn't expect fails it), resets handlers and unmounts after each test. |
| `msw.ts` | The one MSW `server`. Default handlers every test keeps: no groups, default settings, settings saves accepted. `settingsSaves()` records PATCHes to `/api/settings`. |
| `sse.ts` | `fixture(name)` reads a recorded `.sse` file; `sseResponse(text)` wraps it as a streaming response; loaders for the JSON fixtures (submissions, categories, audit report, feedback, uploads, documents). |
| `plg-api.ts` | `PLG_API` (the fake plg-api base URL for BFF tests), `PERSONAS`, `personasApi`. |
| `shell.tsx` | `inShell(screen, user?, settings?)`: renders a screen inside the real `SettingsRoot` + `AppShell`, as the `(shell)` layout does; `OFFICER` = S05, the same persona as the Python tests. |
| `documents.ts` | `documentFixture(kind)`: recorded source-viewer responses per file type. |
| `chatText.ts` | `chatTextOf(element)`: reads the conversation's text size and font attributes. |
| `cookies.ts` | Reads `Set-Cookie` headers in BFF tests. |
| `server-only.ts` | Empty stub aliased for `server-only`, so BFF modules can be imported in tests. |
| `fixtures/` | **Generated** by `uv run python scripts/record_sse_fixtures.py` from the in-process plg-api with the corpus synced: `answer`, `not_covered`, `error`, `draft`, `policy_stance`, `data`, `multi_part`, `defect`, `doc_check`, `doc_check_problem`, `tasks`, `injection`, `injection_email`, `cancelled`, `upload` streams; `approvals/`, `feedback/`, `tasks/`, `documents/`, `uploads/` JSON; `categories.json`, `audit_report.json`, `submissions.json`. Re-record when the SSE stream changes. |

## 5. How tests are run

| What | Command (in `web/`) | Needs |
|---|---|---|
| All Vitest tests | `npm test` | `npm ci` |
| One file | `npx vitest run src/app/AskScreen.test.tsx` | |
| One test | `npx vitest run -t "streams the answer"` | |
| Type check (includes the zod ↔ OpenAPI drift check) | `npm run typecheck` | |
| Lint | `npm run lint` | |
| End-to-end | `npm run e2e` (once: `npx playwright install chromium`) | `uv sync` at the repo root; starts plg-api on :8100 and `next dev` on :3100, reusing running ones locally |
| One e2e spec | `npm run e2e -- e2e/settings.spec.ts` | |
| Bundle leak check | `npm run build && npm run check:bundle` | |
| Re-record fixtures | `uv run python scripts/record_sse_fixtures.py [scenario…]` (repo root) | Python env |

**Frameworks and libraries:** Vitest 5 (`vitest.config.mts`: jsdom, `@/` alias, `server-only` stub), React Testing
Library + `@testing-library/user-event` + `jest-dom`, MSW 2 (`msw/node`), Playwright 1.65 (`playwright.config.ts`),
`@axe-core/playwright`.

**In CI** (`.github/workflows/ci.yml`, on pull requests and pushes to `main`):

1. `web`: `npm ci` → `npm run gen:api` and **fail if `openapi.json` or `schema.d.ts` changed** (the front end's types
   must match plg-api) → `typecheck` → `lint` → `test` → `build` → `check:bundle`.
2. `e2e`: Playwright Chromium in **2 parallel shards** (split by spec file), each with its own plg-api and web server;
   the local cross-encoder model is cached; the HTML report is uploaded when a shard fails.

**External dependencies at a glance:**

| Dependency | Vitest | Playwright |
|---|---|---|
| plg-api | Never called (MSW) | **Real**, `scripts/e2e_server.py` on :8100, scratch stores deleted on exit |
| Claude | n/a | Scripted (`ReplayingLLMClient`: a node's script restarts each run, so a question can be asked again) |
| Embeddings / rerank | n/a | Hashing embedder + real local cross-encoder over the synced `poc-data` corpus |
| Next.js | Components rendered directly; router mocked | **Real** `next dev` with its own build folder (`.next-e2e`) |
| Browser | jsdom | Chromium |

## 6. Every test file, grouped by feature

Counts are test cases (`it`/`test`, including `.each`).

### 6.1 The Ask screen (the chat)

| File | Tests | Code | What it proves |
|---|---|---|---|
| `AskScreen.test.tsx` | 63 | `AskScreen.tsx` and everything under an answer | The biggest file. Streams the answer with its trajectory; each `[n]` is a button named by its source that opens the sources panel, Escape returns focus to it; cited spans highlighted; "not covered" answers; follow-ups reuse the thread; **every failure path** (error event + Retry, malformed frame, stream ends early, request fails, network down); Stop; drafts, classifications, doc checks, tasks, injections, policy stances, multi-part sections, the reasoning panel (SQL copy, CSV export of every row); reopening history; **reconnect from the last event** and pick-up after refresh; 👍/👎 with corrections; Copy with sources; developer-only trace link; bubbles, Enter/Shift+Enter, follow-the-answer scrolling and Jump to latest; removed upload citations; chat text size and font from settings |
| `Welcome.test.tsx` | 6 | `Welcome.tsx` | Greets by name; starter prompts per role (analysts get no letters or tickets, legal no tickets); a chosen prompt is asked at once; not shown once a conversation has turns |
| `Attachments.test.tsx` | 9 | `Attachments.tsx`, `uploads.ts` | Paperclip upload with progress then Ready; remove mid-upload; refusal shown; injection flag; at most 5; drag and drop (only drags carrying files); "Your upload" marker in panel and viewer |
| `SourceViewer.test.tsx` | 11 | `SourceViewer.tsx` | Cited span highlighted; uploads marked; PDF pages and link to the page; images open beside their transcript; raw HTML shown as inert text; falls back to the quote; load failure |
| `ApprovalCard.test.tsx` | 8 | `ApprovalCard.tsx`, `approvals/ActionCard.tsx` | A proposed action appears in the answer; reappears after reload and sends an edited letter; reject with a reason; raise an i-EMS ticket; plg-api's refusals shown; roles that can't send see who it went to; a glossary change's proposer can only withdraw |
| `InjectionAlert.test.tsx` | 3 | `InjectionAlert.tsx` | Planted excerpts shown as inert text, never markup; one alert lists every flag; nothing when nothing flagged |
| `Card.test.tsx` | 6 | `Card.tsx` | Cards are regions named by their heading; alert variant; tables in a focusable scrolling region; badges in words |
| `copyText.test.ts` | 3 | `copyText.ts` | Markdown dropped, `[n]` kept, sources listed once in marker order |
| `dates.test.ts` | 3 | `dates.ts` | "3 h ago" then a date after a week; clock skew; Singapore day |

### 6.2 The other screens

| File | Tests | Code | What it proves |
|---|---|---|---|
| `approvals/ApprovalsScreen.test.tsx` | 20 | `ApprovalsScreen.tsx`, `ActionCard.tsx` | Pending actions across conversations; edited letters as a diff, then result and audit trail; reject with a reason sends nothing; Approve only for a complete letter and a role that can send; refusals and failed runs; tickets (classification, edit as diff, required fields); glossary changes (owner adopts, proposer withdraws, edits); opened at a search result |
| `library/LibraryScreen.test.tsx` | 7 | `LibraryScreen.tsx` | Categories with counts, expand to summary and documents, superseded marked, uncategorised last, not-yet-categorised and error states |
| `library/AuditFindings.test.tsx` | 10 | `AuditFindings.tsx` | Every section with its count; conflicts with both quotes and the prevailing side; records sides don't open; document sides open highlighted; duplicates, stale docs, rule violations, gaps; "run plg audit" before the first audit |
| `library/MyDocuments.test.tsx` | 14 | `MyDocuments.tsx` | Listing against the space quota; "Used in" opens the conversation; open, rename (Enter/Escape), delete with confirmation starting on Cancel; refusals; upload without a conversation |
| `memory/MemoryScreen.test.tsx` | 5 | `MemoryScreen.tsx` | Provenance and policy-conflict flags; forget; edit; opened at a search result |
| `memory/CuratorQueue.test.tsx` | 7 | `CuratorQueue.tsx` | Proposals as plain text; approve; edit SQL then approve; reject needs a reason; proposer only withdraws |
| `tasks/TasksScreen.test.tsx` | 4 | `TasksScreen.tsx` | Own ranked tasks with overdue marked; team lead switches officer; role refusal; no picker for others |
| `doc-check/DocCheckScreen.test.tsx` | 4 | `DocCheckScreen.tsx` | Lists applications; checks one in a new conversation and shows checklist + notice + links; failures |
| `settings/SettingsScreen.test.tsx` | 13 | `SettingsScreen.tsx`, `SettingsContext.tsx` | Theme applied at once and saved; another browser's change applied after the background check; failed saves quiet; colour schemes; text size steps and fonts with a live preview |
| `sign-in/SignInForm.test.tsx` | 3 | `SignInForm.tsx` | Posts the persona, lists personas, refusal alert |

### 6.3 The app shell (sidebar)

| File | Tests | Code | What it proves |
|---|---|---|---|
| `shell/AppShell.test.tsx` | 30 | `AppShell.tsx`, `Footer.tsx`, `SidebarEdge.tsx` | Navigation and current page; footer and sign-out; approvals count (including one an answer just proposed); recent conversations open on Ask; phone drawer (focus moved in, trapped, Escape back to Menu); Hide/Show menu and Ctrl/⌘B; Ctrl/⌘K while hidden; resize edge by keyboard, pointer and double click, saved once |
| `shell/ConversationItem.test.tsx` | 7 | `ConversationItem.tsx` | Options menu by keyboard; rename; delete with confirmation; refused delete; works inside the drawer |
| `shell/ConversationGroups.test.tsx` | 21 | `GroupSection.tsx`, `menu.ts` | New group, Move to group…, rename, delete (members back to Recent), fold, Move up/down, **drag and drop** (conversations into groups, groups reordered, Recent placed among groups, drop targets highlighted, dragged rows carry no text) |
| `shell/Pins.test.tsx` | 7 | pins in `AppShell`, `menu.ts` | Pinned section appears only when needed; pin/unpin conversations and groups; pin order; refusals |
| `shell/Folds.test.tsx` | 11 | `FoldButton.tsx`, `SettingsContext.tsx` | Sections and groups fold, saved with the officer's settings; quick folds saved together; a waiting save sent on page hide; deleted groups dropped from folds; folded from first render |
| `shell/Workspace.test.tsx` | 5 | Workspace nav | The five screens under a foldable heading; when folded, the approvals count moves to the heading, named in words |
| `shell/SearchDialog.test.tsx` | 11 | `SearchDialog.tsx`, `SourceDialog.tsx` | Opens from the box or Ctrl/⌘K; arrows wrap across groups; opens a conversation at the matching turn, a document at its match, an approval/decision/memory on its screen |

### 6.4 Shared library code and design tokens

| File | Tests | Code | What it proves |
|---|---|---|---|
| `lib/events.test.ts` | 9 | `lib/events.ts` | SSE parsing: CRLF split across chunks, heartbeats ignored, multi-line data; citations (incl. uploads, removed uploads) and SQL traces read; non-RunEvent and non-JSON frames rejected |
| `tokens.test.ts` | 9 (+ one per scheme × theme) | `globals.css` | Every colour role has a dark value; **every text/background pair meets WCAG AA in every colour scheme and both themes**; text scaling and font swaps only inside the conversation; each scheme sets only the primary roles |

### 6.5 The BFF (`src/app/api/`)

23 files, 123 tests. They all check the same contract for each route: **forwards as the signed-in officer** (cookie →
`X-PLG-User`), **401 without a session** (and never calls plg-api), **400/422 for a bad body** before calling plg-api,
**relays plg-api's refusals** with status and detail, **502 when plg-api is unreachable**. Route-specific points:

| File | Tests | What else it proves |
|---|---|---|
| `threads/[id]/runs/route.test.ts` | 7 | SSE passed through byte for byte with no-buffering headers; attachments forwarded |
| `threads/conversations.test.ts` | 4 | Thread list and history as the user; another's thread 404; resume forwards `Last-Event-ID` |
| `threads/route.test.ts`, `threads/[id]/route.test.ts` | 3, 7 | Create, rename, delete |
| `threads/[id]/runs/latest/cancel/route.test.ts` | 3 | Stop |
| `threads/[id]/runs/[runId]/trace/route.test.ts` | 3 | Redirects to LangSmith, **only to an http(s) URL** |
| `approvals/routes.test.ts` | 7 | Pending list, audit trail, resume decision streamed through |
| `curation/routes.test.ts` | 8 | Feedback receipts, curation list and decisions |
| `session/route.test.ts` | 8 | httpOnly `plg_user` cookie only for a known persona; settings cookie copy loaded at sign-in; old theme cookie retired; sign-out clears both |
| `settings/route.test.ts` | 7 | Only the settings named are sent; cookie copy rewritten from plg-api's reply, left alone when plg-api is down; unknown values copied as defaults |
| `uploads/route.test.ts`, `uploads/[id]/route.test.ts` | 7, 7 | File bytes streamed to plg-api; 413 relayed; rename, delete |
| `groups/route.test.ts`, `pins.test.ts` | 11, 3 | Groups CRUD, order (incl. Recent), move conversation, pin |
| `documents/routes.test.ts`, `drafts/routes.test.ts` | 6, 3 | Source viewer relays (span location, chunk ID encoded); files with plg-api's safety headers; DOCX download |
| `tasks/routes.test.ts` | 9 | Limit must be a whole number; team list |
| others | 2–5 each | `memory`, `my-documents`, `search`, `submissions`, `categories`, `audit/reports/latest` |

### 6.6 End-to-end (`web/e2e/`)

| File | Tests | What it proves |
|---|---|---|
| `journeys.spec.ts` | 19 | Real user journeys: ask → open the cited source → follow up; attach a file and get it cited as "Your upload"; My documents upload/open/rename/delete, and a deleted upload shown as removed in an old answer; copy an answer by keyboard; approve one letter and reject another (from the inbox and from the chat, the inbox keeping in step); a planted email instruction shown as inert text; **another officer can't open or continue a conversation**; phone layout (pinned composer, bottom-sheet sources); rename/group/pin/drag seen **in a second browser**; Ctrl/⌘K finds an earlier answer, a Library policy (current before superseded), an upload, a waiting letter, a decision and a memory |
| `settings.spec.ts` | 20 | Theme, colour scheme, text size and font applied at once, kept after reload, seen in another browser, separate per persona; **first paint from the cookie copy** (no flash, and with JavaScript off); hide/resize/fold the sidebar, saved and server-rendered; sidebar text sizes |
| `accessibility.spec.ts` | 22 | axe (WCAG 2.1 A/AA, serious and critical) on every screen and state, in light and dark: sign-in, Ask (welcome, cited answer, sources, history, attachments, flagged document, draft letter), phone at 150% text with `layoutProblems` (nothing overlapping or cut off), search dialog, approvals, Library/Tasks/Doc check on a phone, every sidebar menu, rename and delete confirmation, Pinned, folded sections, the drawer, Settings, the resize edge, the hidden sidebar |
| `helpers.ts` | | `signIn` (POST `/api/session`, retried), `visit` (wait for hydration), `ask`, `seriousViolations` (axe), `resetSettings`, `saveSettings`, `fontOf`, `layoutProblems` |

`scripts/e2e_server.py` (repo root) scripts the questions the specs ask (a cited knowledge question and follow-up,
two reminder letters, the planted refund email, a data question), so their texts must match `e2e/helpers.ts`.

## 7. What is covered, and the gaps

### Well covered

* **Every BFF route** has a test for its forwarding, sign-in check and refusal relay; the secrets boundary is also
  checked after every build (`check:bundle`).
* **Every SSE event type** has a recorded fixture and a component that is tested against it; malformed frames,
  dropped streams, reconnection and Stop are all tested.
* **Front end ↔ back end agreement** at three levels: the generated types (CI fails on drift), the compile-time zod
  check in `events.ts`, and fixtures recorded from the real API.
* **Accessibility** is tested, not assumed: roles, names and focus in every component test; axe in e2e for light,
  dark and phone; colour contrast proven for every scheme in `tokens.test.ts`.
* **Persistence across browsers and reloads** (settings, groups, pins, renames) in e2e with two browser contexts.

### Gaps and limits (worth knowing)

| Gap | Why it matters | Notes |
|---|---|---|
| **No real model in any web test** | The UI is only seen with scripted answers | Model quality is the Python quality gate's job |
| **Fixtures can go stale** | A changed SSE stream isn't noticed until fixtures are re-recorded | The type checks catch shape changes; content changes need `record_sse_fixtures.py` |
| **Server components are not unit-tested** | `layout.tsx` and the `page.tsx` files (redirects, cookie-rendered attributes) are only exercised in e2e | By design: they are a few lines each |
| **Chromium only** | No Firefox/Safari runs | `playwright.config.ts` has one project |
| **Component files are large** | `AskScreen.test.tsx` is 1,600 lines; a failure can take time to localise | Mirrors `AskScreen.tsx` being the biggest component |
| **e2e is serial and shares one plg-api** | Tests can affect each other's state (pending approvals) | `workers: 1`; helpers reset settings; CI shards by file |
| **No visual-regression screenshots** | Layout is checked by `layoutProblems` and axe, not pixels | |

## 8. Quick reference: where to look when...

| You want to... | Look at |
|---|---|
| Test a new BFF route | Copy `src/app/api/threads/[id]/runs/route.test.ts`: `vi.stubEnv("PLG_API_URL", PLG_API)`, `server.use(http.…(`${PLG_API}/…`))`, call the exported handler with a `NextRequest` |
| Test a screen | Render it with `inShell(<Screen />)`, mock `next/navigation`, answer its `/api/...` calls with `server.use` |
| Feed a component a realistic stream | `sseResponse(fixture("answer"))`; add a scenario to `scripts/record_sse_fixtures.py` if none fits |
| Add an end-to-end journey | `e2e/journeys.spec.ts` + `helpers.ts`; script any new question in `scripts/e2e_server.py` |
| Check a screen's accessibility | Add a state to `e2e/accessibility.spec.ts` and assert `seriousViolations` is empty |
| Change colours or tokens | `globals.css`, then `tokens.test.ts` tells you if contrast broke |
