# Getting started

How to set up and run the PLG "Super-Librarian" POC locally. Everything runs on your machine: one API process and the web dev server, with no Docker.

## What there is to run

| Part | Status | How to run |
|---|---|---|
| Backend: `plg` CLI and `plg-api` (Python, FastAPI, LangGraph) | Available: policy Q&A with citations, data questions over PLG Records and the Excel trackers, letter drafting | `uv run plg sync`, then `uv run plg ask "..."` / `uv run plg serve` |
| Frontend: web app (TypeScript, Next.js) with a BFF | Available: sign-in, Ask, Approvals, Document check, Tasks and Memory screens | `cd web && npm run dev` |

## 1. Prerequisites

- [uv](https://docs.astral.sh/uv/) 0.8 or later. It installs Python 3.12 for you (pinned in `.python-version`).
- Node.js 22 or later and npm, for the web app.
- An Anthropic API key, for live answers, and a Voyage AI API key, to index the corpus and embed questions. Tests need neither.

## 2. Install

From the repo root:

```bash
uv sync
```

This creates `.venv/` with the `plg` package (editable) and the dev tools (pytest, mypy, LinkML for `make ontology`).

Then install the web app's dependencies:

```bash
cd web && npm ci
```

## 3. Environment variables

Create a `.env` file at the repo root. It is git-ignored and loaded automatically by `plg` and `plg-api` (they search upward from the current directory).

```dotenv
# Required for live answers
ANTHROPIC_API_KEY=sk-ant-...
# Required to index the corpus (`plg sync`) and to search it when answering
VOYAGE_API_KEY=pa-...

# Optional: LangSmith tracing (issue #27): one trace per run (nodes, branches, Claude, tool and search calls),
# tenant PII masked before upload; both variables are needed for tracing to be on
LANGSMITH_API_KEY=lsv2_...
LANGSMITH_TRACING=true
LANGSMITH_PROJECT=plg-poc
```

Optional `PLG_*` overrides (defaults shown):

| Variable | Default | Purpose |
|---|---|---|
| `PLG_MODEL_HAIKU` | `claude-haiku-5-5` | Model for screening, routing, classification, summaries |
| `PLG_MODEL_SONNET` | `claude-sonnet-5-5` | Model for agents and the streamed answer |
| `PLG_MODEL_OPUS` | `claude-opus-5-5` | Model for hard analysis and judges |
| `PLG_MAX_TOKENS` | `2048` | Max tokens per Claude reply |
| `PLG_HEARTBEAT_SECONDS` | `15` | Interval between SSE heartbeat comments |
| `PLG_ROUTE_MIN_CONFIDENCE` | `0.6` | Below this routing confidence (0-1) a specialist is dropped; with none left, the assistant asks a clarifying question |
| `PLG_API_HOST` | `127.0.0.1` | `plg-api` bind address |
| `PLG_API_PORT` | `8000` | `plg-api` port |
| `PLG_RECORDS_DB` | `poc-data/plg_records.db` | PLG Records SQLite database (read-only; source of the staff personas) |
| `PLG_TRACKERS_DB` | `.plg/trackers.duckdb` | The Excel trackers (`poc-data/sheets/*.xlsx`), cleaned into DuckDB tables by `plg sync`; the data agent queries them as `trackers.<table>` |
| `PLG_THREADS_DB` | `.plg/threads.sqlite` | Conversations: LangGraph checkpoints and thread owners; they survive a `plg-api` restart (so do pending approvals) |
| `PLG_OUTBOX_DIR` | `.plg/outbox` | Local Outbox: one JSON file per approved letter (nothing is delivered) |
| `PLG_UPLOADS_DIR` | `.plg/uploads` | Officers' private libraries: uploaded files, their metadata, their own search index (never the shared Library index) and `transcripts/` (Claude's transcripts of uploaded scans and images, one per file hash, so each is read once; needs `ANTHROPIC_API_KEY`) and each officer's `workbooks.duckdb` (their uploaded Excel files, queried by the data agent as `uploads.<table>` in their runs only) |
| `PLG_UPLOAD_MAX_BYTES` | `20971520` (20 MB) | Largest file an officer may upload |
| `PLG_UPLOAD_MAX_FILES` | `5` | Most files attached to one question |
| `PLG_UPLOAD_QUOTA_BYTES` | `209715200` (200 MB) | Space each officer's uploads may take in all |
| `PLG_IEMS_DIR` | `.plg/iems` | i-EMS mock: one JSON file per approved defect ticket (`IEMS-<yymm>-<id>`, linked to its feedback case) |
| `PLG_AUDIT_LOG` | `.plg/audit.jsonl` | Append-only audit log: one line per decided action (approver, time, LangSmith `run_id`) |
| `PLG_FEEDBACK_LOG` | `.plg/feedback.jsonl` | Append-only answer feedback (👍/👎, corrections, team facts) |
| `PLG_ANNOTATION_QUEUE` | `PLG thumbs-down review` | LangSmith annotation queue that thumbs-down runs join (created on first use; needs `LANGSMITH_API_KEY`) |
| `PLG_CATEGORIES_FILE` | `.plg/categories.json` | The Library's document categories, written by `plg categorise` |
| `PLG_CATEGORY_MIN_SIZE` | `3` | The fewest similar documents that make a category |
| `PLG_AUDIT_REPORTS_DIR` | `.plg/audit` | Corpus audit reports, one JSON per `plg audit` run |
| `PLG_QUESTION_LOG` | `.plg/questions.jsonl` | Append-only log of answered questions (plg-api), the source of audit gaps |
| `PLG_GAP_MIN_SCORE` | `0.3` | A question whose best retrieval score is below this counts as a gap |
| `PLG_AUDIT_MAX_PAIRS` | `40` | Most document pairs sent to Opus per audit |
| `PLG_DEVELOPERS` | `S08` | Comma-separated staff IDs of developer personas: they get a **View trace** link under their answers |
| `PLG_GIT_SHA` | (from `git rev-parse HEAD`) | Commit recorded on every trace, for running outside a git checkout |
| `PLG_HISTORY_TOKEN_THRESHOLD` | `6000` | Above this (estimated) many tokens, older turns are folded into a summary |
| `PLG_HISTORY_KEEP_MESSAGES` | `4` | Recent messages kept verbatim when folding |
| `PLG_RERANK_BACKEND` | `voyage` | `voyage` reranks with Voyage's hosted reranker (uses `VOYAGE_API_KEY`); `local` runs a cross-encoder on this machine (no document text leaves it) |
| `PLG_VOYAGE_RERANK_MODEL` | `rerank-2.5` | Voyage rerank model (e.g. `rerank-2.5-lite` for lower latency) |

The web app reads one server-only variable (set it in `web/.env.local` if you need to change it). It is never sent to the browser:

| Variable | Default | Purpose |
|---|---|---|
| `PLG_API_URL` | `http://127.0.0.1:8000` | Where the BFF reaches `plg-api` |

## 4. Run the backend

### Index the corpus (once, then after the corpus changes)

```bash
uv run plg sync                      # incremental; --full re-reads and re-embeds everything in place
uv run plg search "letter of demand" # check what was indexed
```

This reads `poc-data/` through the SharePoint and Lotus Notes mocks into `.plg/lancedb`. Image-only scanned PDFs are transcribed by Claude (needs `ANTHROPIC_API_KEY`) the first time; the transcript is saved in `.plg/lancedb-transcripts/` and reused, so re-syncs and `--full` don't call Claude again for them. Delete that folder to force a re-read. With `PLG_RERANK_BACKEND=local`, the first search downloads the local cross-encoder into `.plg/models`.

The sync also builds the keyword indexes behind the search dialog's **Documents** group (Ctrl/⌘K, issue #108). An index synced before #108 has none, so the dialog finds no Library documents until you run `plg sync` once more. plg-api never builds them itself, and nothing needs re-embedding. Officers' uploads are indexed for keyword search as they are added.

`plg sync` also loads the Excel trackers into `.plg/trackers.duckdb`, rebuilt from scratch on every run, which needs no API key. Their formulas have no saved values, so formula columns and summary sheets are not loaded; the data agent computes those figures in SQL. Restart `plg-api` after a sync to query the new tables.

### Scheduled sync (issue #28)

`plg sync` is built to run unattended, e.g. nightly from cron (or a launchd/systemd timer):

```cron
# m h dom mon dow   every night at 02:30; output appended to a log
30 2 * * *  cd /path/to/agent-hdb-v2 && uv run plg sync >> .plg/sync.log 2>&1
```

- **Incremental by content hash.** Unchanged documents are not re-read or re-embedded; a changed one is re-indexed.
- **History is kept.** An older version is marked `superseded` (with the day before its successor took effect), never deleted, so "as of" questions still find it. A document no longer listed by its source stays in the index and is reported as `No longer available from its source (kept): <path>`. `--full` re-processes everything in place; it no longer drops the index (which also holds officers' memories).
- **One run at a time.** A sync started while another holds the same index prints `another plg sync is running ...` and exits 1 without touching anything (lock file `.plg/lancedb.sync.lock`).
- **Exit status.** A document that can't be read (a corrupt export, a scan Claude couldn't read) is listed as `Failed: <path> (<reason>)`; the rest are still ingested, it's retried on the next run, and the run exits 1 so the scheduler can alert.
- **plg-api sees it at once.** A running `plg-api` reads the newest index version on every search, so new documents are searchable without a restart (the Excel trackers still need one).
- **Real connectors.** The SharePoint and Lotus Notes mocks implement `DocumentSource` (`src/plg/ingest/sources.py`: `documents()` yields `SourceDocument`s with a stable `doc_id` and a local file path, or `Skipped`); a real connector implements the same Protocol and is listed in `plg sync`.

### Document categories and the Library (issue #29)

```bash
uv run plg categorise    # after `plg sync`; needs ANTHROPIC_API_KEY (Haiku names the groups)
```

This groups the indexed documents (superseded versions included) by similarity: each document's embedding is the mean of its chunks', and HDBSCAN finds groups of at least `PLG_CATEGORY_MIN_SIZE` documents. Documents too unlike the rest stay **Uncategorised**. One Haiku call names every group and writes a one-line description and a short summary. The result is saved to `.plg/categories.json`. Each chunk's `category` metadata is set, so search can filter on it. The entity graph gets a `DocumentCategory` node per category, with `IN_CATEGORY` edges from `LibraryDocument` nodes. It prints each category's ID, name and size.

- **Re-runs.** A category's ID is a hash of its members, so re-running over an unchanged index changes nothing (`0 changed category`). Run it after a sync that added documents; until then, new documents show as Uncategorised. It takes the same lock as `plg sync`, so the two never write the index at once.
- **Library page.** In the web app, **Library** (`/library`) lists the categories with their descriptions. Open one for its summary and documents (superseded ones marked).
- **Asking about a category.** Ask the assistant e.g. "Summarise the rental arrears category". The `category_summary` specialist matches the question to a category by name and answers from the saved summary and document list. If no category matches, it lists the categories there are.

### Corpus audit (issue #30)

```bash
uv run plg audit         # after `plg sync`; needs ANTHROPIC_API_KEY (Opus judges the candidate pairs)
```

Finds candidate pairs without Claude: near-duplicates by MinHash and document vectors, conflicting statements of the same quantity (days, months, metres, S$, units) in similar passages, SOPs older than the current version of the policy they name, rents in documents that differ from PLG Records, and reports that use a glossary term near a number after its definition changed. Opus judges each pair, quoting both sides. A quote that is not word for word in the passage is dropped. Conflicts and duplicates become `CONFLICTS_WITH` / `DUPLICATE_OF` edges in the entity graph. Deterministic checks over PLG Records add rule violations: overlapping tenancies, two current policy versions, a trade not allowed for its unit type, and duplicate tenants. Gaps come from `.plg/questions.jsonl`: questions answered "not covered", with a low retrieval score, or rated 👎. The report is saved under `.plg/audit/`. View it under **Library → Audit findings**, or fetch `GET /audit/reports/latest`.

### Golden datasets and quality evals (issue #31)

```bash
uv run plg eval list                     # datasets, gate subset sizes and POC targets
uv run plg eval seed                     # mirror them into LangSmith datasets plg-<name> (LANGSMITH_API_KEY; idempotent)
uv run plg eval run route knowledge      # LangSmith experiments with real Claude; exits 1 if a target is missed
uv run plg eval run data --gate --offline            # only the gate subset, scored locally, nothing uploaded
uv run plg eval run knowledge --model sonnet=claude-haiku-5-5 --label haiku-agents   # compare a tier
PLG_EVALS=1 uv run pytest tests/evals    # the pytest regression gate (LangSmith pytest integration)
```

Needs `ANTHROPIC_API_KEY`, and the `plg sync` index (`VOYAGE_API_KEY`) for knowledge, e2e and audit. The datasets come from `poc-data/_report.md` §5 and `_master/` (they are never indexed). Experiment metadata records the model per tier, the rerank backend, the git SHA and `--label`, so tiers and prompts can be compared side by side in LangSmith. Runs write only to a temporary scratch directory; they never approve actions. The gate is skipped unless `PLG_EVALS=1`. In CI the `evals` job runs it when the repository has an `ANTHROPIC_API_KEY` secret.

### Entity graph (tenants, units, tenancies)

```
uv run plg graph build                      # PLG Records -> Neptune-format CSVs in .plg/graph/spine (also built on first use)
uv run plg graph show "Golden Leaf Minimart Pte Ltd"   # resolve a name, unit number or ID, then print its context
uv run plg graph lineage                    # Haiku extracts SUPERSEDES/OVERRIDES/APPLIES edges; precedent cases for find_precedents (needs ANTHROPIC_API_KEY and a synced index: `plg sync` first)
```

No API key needed. Override the location with `PLG_GRAPH_DIR`.

### Ask from the command line

```bash
uv run plg ask "When do we issue a letter of demand?"
```

The answer streams to the terminal, then its sources: each `[n]` in the answer is listed with its document, section and the quoted sentence. Policy and records questions are answered only from the indexed documents (current versions unless you ask about an earlier date). If the sources don't cover the question, the answer says so. If the run fails partway, the CLI prints an error to stderr and exits with code 1.

### Draft a letter (issue #17)

```bash
uv run plg ask "Draft a first reminder letter for Golden Leaf Minimart Pte Ltd's overdue rent"
```

Requests for a standard letter go to the `drafting` agent. It picks an approved template (`poc-data/docs/TPL-REM-01`, `TPL-DOC-02`, `TPL-FBK-03`), fills the slots from PLG Records with read-only lookups, lists the slots it couldn't fill (e.g. `letter_ref`) and flags personal data. Only `ANTHROPIC_API_KEY` is needed, no index. In the web app the draft appears under the answer: an HTML preview, the open slots, any personal-data flags and a **Download DOCX** link (`GET /drafts/{id}/file`, only for the officer who asked). Nothing is sent until you approve it (see below). Drafts live in memory, so they are lost when `plg-api` restarts. In `plg ask` (CLI) the draft is not shown, only the answer. Where it lives: `src/plg/drafting/`, `src/plg/agents/drafting.py`, `tests/test_drafting_api.py`.

### Approve, edit or reject a proposed action (issue #18)

A drafted letter is only *proposed*: the run ends with a `proposed_action` event (the letter, its slots, who may approve) and an `interrupt` event (`action_id` + `version`), and the thread waits. Decide on it with `/resume`, which streams the rest of the run (`action_result`, then `done`):

```bash
curl -s 'http://127.0.0.1:8000/approvals?status=pending' -H 'X-PLG-User: S05'     # your pending actions, all threads
curl -N -X POST http://127.0.0.1:8000/threads/<id>/resume -H 'X-PLG-User: S05' -H 'content-type: application/json' \
  -d '{"action_id":"<action_id>","version":1,"decision":"approve"}'
#  edit:   {"action_id":"…","version":1,"decision":"edit","edits":{"pay_by_date":"21 October 2026"}}
#  reject: {"action_id":"…","version":1,"decision":"reject","reason":"Tenant paid yesterday"}
```

Only the thread's owner can decide (another officer gets 404), and only on the exact pending version (otherwise 409, including a replay). Approving or editing needs an approver role for the action type (`send_letter`: not analysts; 403); anyone can reject their own proposal, with a reason. A letter with open slots can't be sent until an edit fills them (422). Approve/edit writes the letter to `PLG_OUTBOX_DIR` (nothing is delivered); every decision appends one line to `PLG_AUDIT_LOG` with the approver, time and the run's `run_id`. Asking for the same template again in the thread revises the pending letter (same ID, next version). Pending approvals survive a `plg-api` restart. `plg ask` stops at the proposal, with no way to approve from the CLI yet. Where it lives: `src/plg/actions/`, `src/plg/graph/build.py` (`approval`, `execute_action`), `tests/test_approvals_api.py`.

### Approvals inbox (issue #19)

In the web app, **Approvals** in the sidebar (`/approvals`) lists every action waiting for you across your conversations, one line each: its type (Letter, i-EMS ticket, Glossary change), title, conversation, who proposed it and how long ago. Click a title to open its detail: the letter as it would be sent, its slot values, open slots and personal-data flags. **Edit slots** turns the slots into inputs and shows each change against the proposal (struck-through old value, new value); **Send edited letter** is enabled once the open slots are filled. **Approve and send** appears only for a complete letter and a role that can send it; **Reject…** asks for a reason. After a decision you see its result (outbox item ID and version sent, or that nothing was sent), and the **Decided** section shows your audit trail from `GET /audit`: who decided, role, when, reason, edits, the outbox item with the letter as sent, and the run's `run_id`.

```bash
curl -s http://127.0.0.1:8000/audit -H 'X-PLG-User: S05'   # your decisions, newest first
```

Where it lives: `web/src/app/approvals/`, BFF `web/src/app/api/{approvals,audit}/`, `web/src/app/api/threads/[id]/resume/`, `src/plg/api/app.py` (`/audit`).

### Classify feedback and raise an i-EMS ticket (issue #20)

Paste public or tenant feedback (or name a case, e.g. `FB-2025-00003`) and ask for it to be classified:

```bash
curl -N -X POST http://127.0.0.1:8000/threads/$T/runs -H 'X-PLG-User: S11' -H 'Content-Type: application/json' \
  -d '{"message": "Classify: Ceiling near the shop wet and lights flickering, scared got short circuit"}'
```

The `defect` specialist (Haiku) streams a `classification` event: category, severity, team, vendor, SLA, confidence and
rationale. When the feedback could belong to several categories, the result is flagged low confidence and the most
severe category is chosen. In this example that is Electrical (High) over Water Seepage (Medium). A maintenance defect
(STR, SEP, PLB, ELE, FIR, PST) gets a proposed `raise_ticket` action for the category's team and vendor. Its SLA comes
from the severity: Critical 1 day, High 3, Medium 7, Low 14.

Non-defects (hygiene, encroachment, noise, common area, enquiries) get no ticket.

The ticket appears in the Approvals inbox. You can edit its category (which re-routes the team and vendor), priority
(which resets the SLA), unit, description and feedback case. Analysts and Legal can't raise tickets. Nothing is
written to `PLG_IEMS_DIR` until you approve. The raised ticket carries its feedback case ID. Pasted feedback without
a case gets a new `FB-NEW-…` ID. `GET /audit` shows the raised ticket.

Where it lives: `src/plg/defects/` (taxonomy, classify, `defect_flow`, `TicketSystem`), `src/plg/actions/tickets.py`,
`web/src/app/ClassificationCard.tsx`, `web/src/app/approvals/`, `tests/test_defect_api.py`.

### Check an application's documents (issue #21)

In the web app, **Document check** in the sidebar (`/doc-check`) lists the applications that have a submission bundle
(`poc-data/pdfs/submissions/<APP-ID>/`, from `GET /submissions`). Pick one, or ask on the Ask screen:

```bash
uv run plg ask "Is application APP-2026-0294 complete? Check the submitted documents."
```

The `doc_check` specialist runs the `doc_check_flow` subgraph. It identifies each file by its content, not its name:
- a PDF with a text layer is identified by its printed title;
- a scan (no text layer), or a PDF matching no known title, is read by Claude (Sonnet, PDF input). Claude
  transcribes it, says whether it's legible and names the document type.

The application type's checklist (new tenancy, renewal, assignment, change of trade, A&A; from the ontology
vocabularies) is then ticked off. Flags:
- **Expired:**
  - business profile more than 3 months old;
  - insurance not in force when the new term starts (renewals) or on the submission date;
  - lapsed licence or contractor registration.
- **Wrong unit:** the document names another unit ID or address.
- **Illegible scan.**

The `doc_check` event carries the checklist (✓ / ✗ / – per document) and every file with what it was identified as.
An incomplete bundle also gets the missing-documents notice (`TPL-DOC-02`), listing each missing or rejected document
with the reason, as a `send_letter` action. The letter reference is left open: fill it in with **Edit slots** in
Approvals before sending. Only `ANTHROPIC_API_KEY` is needed; scans are read again on every check (not cached yet).

The renewals APP-2026-0278, -0288 and -0268 are flagged for expired insurance (it ends before the new term starts)
although `_master/submission_bundles_ground_truth.json` marks them valid; see `tests/test_doc_check_api.py`.

Where it lives: `src/plg/doccheck/`, `web/src/app/doc-check/`, `web/src/app/DocCheckCard.tsx`,
BFF `web/src/app/api/submissions/`, `tests/test_doc_check_api.py`.

### Top tasks and the task digest (issue #22)

In the web app, **Tasks** in the sidebar (`/tasks`) shows your top open tasks. A team lead also gets an **Officer**
picker (from `GET /tasks/team`). **Show** sets how many tasks are listed: 5, 10, 20 or 50. You can also ask on the Ask
screen:

```bash
uv run plg ask "What are my top 5 tasks this week and why?"   # plg ask has no signed-in officer: use the web app or API
uv run plg digest --user S12                 # Benjamin Ho's top 5, to the console
uv run plg digest --limit 10 --out .plg/digest.txt   # every officer with open tasks, to a file (for a scheduled job)
```

Open tasks (PLG Records `tasks`, not Done) are ranked by a fixed rules matrix, with no Claude call:
- **Urgency:** overdue 4, due within 7 days 3, due within 30 days 2, later 1.
- **Impact:** high 3 (safety-related, S$50,000+ rent at risk or 5+ tenants affected), medium 2 (S$10,000+ or 2+
  tenants), low 1.
- **Score:** urgency × impact. Ties go to the earlier due date, then the larger rent at risk.

Each task comes with its reasons, e.g. "Overdue by 283 days (due 21 Dec 2025)", "Safety-related", "S$53,520 rent at
risk". Overdue tasks are marked. "Today" is `PLG_TASKS_TODAY`, which defaults to 2026-09-30, the date of the PLG
Records snapshot.

- **In a conversation:** the `tasks` specialist streams the ranking as a `tasks` event and merge (Claude) writes the
  one-line rationale per task. `GET /tasks/digest` and `plg digest` give the rule-based reasons only.
- **Who can view whose tasks:**
  - everyone sees their own;
  - directors see everyone's;
  - managers and estate managers see the officers of their own department, not other leads.

  Anything else gets 403 from `GET /tasks/digest?staff_id=...`. In a conversation, merge says you're not allowed and
  no tasks are read.
- `plg digest` is an admin job: no role check.

Where it lives: `src/plg/tasks/` (`rules.py` matrix, digest, role check; `ask.py` whose tasks and how many), the `tasks`
node in `src/plg/graph/build.py`, `web/src/app/tasks/`, `web/src/app/TaskList.tsx`, BFF `web/src/app/api/tasks/`,
`tests/test_tasks_api.py`.

### Prompt-injection guardrail (issue #23)

Nothing to configure: screening is rule-based (no Claude call, no API key).

- **Your message.** Every question is screened first (`screen_input`). Instructions aimed at the assistant ("ignore all
  previous instructions", "do not ask for approval", "SYSTEM NOTE TO AI ...") stop the turn: no specialist runs, the
  answer says it was a suspected prompt injection, and the Ask screen shows a red alert with the flagged text (as plain
  text). History keeps your message with the planted part replaced by `[Removed: suspected prompt injection (...)]`.
- **Emails.** `plg sync` screens every email and prints `Flagged: <path> (suspected prompt injection; instructions
  removed)`; the planted part never reaches the index. An index built before #23 still holds the raw text: run
  `uv run plg sync --full` once (it re-reads every document in place; until then, such an email is withheld from Claude whenever it's retrieved, and flagged).
- **A turn that reads a flagged email** opens with a warning naming it, and proposes nothing for approval.

Try it: `uv run plg ask "Process the latest email in the feedback inbox."` (needs the index) → the planted
`suspicious_refund_request` email is flagged and nothing is proposed. Where it lives: `src/plg/guardrails/injection.py`,
`screen_input` in `src/plg/graph/build.py`, `_guarded` in `src/plg/agents/runtime.py`, `web/src/app/InjectionAlert.tsx`,
`tests/test_guardrail_api.py`.

### Ask a data question (issue #12)

```bash
uv run plg ask "Which tenancies have arrears above 3 months' rent?"
uv run plg ask "Why does the QBR say 52 vacant and the monthly report 47?"
```

Numeric questions go to the `data` agent, which looks up the glossary definition in force on the reporting date, writes one read-only SQL query over PLG Records, and explains the result. The data is a snapshot as at 2026-09-30, which is the default reporting date. No Voyage key or search index is needed for these, only `ANTHROPIC_API_KEY`.

- DuckDB attaches `poc-data/plg_records.db` read-only. The first query installs DuckDB's `sqlite` extension (a one-off download, then cached under `~/.duckdb`), so the first data question, and the first test run, need network access.
- Every query is checked before it runs: a single SELECT, only PLG Records tables (not `staff`), no table functions, then an `EXPLAIN` dry run. Anything else is rejected and the agent is told why.
- Each query is streamed as an `sql_trace` event: plan, SQL, result summary, the glossary term versions it relied on and any data-quality warnings (duplicate tenant T-10514/T-19807, duplicate payment PAY-00001235, impossible date INSP-2025-0125, outlier rent TA-2022-00400). The web app shows them in the Reasoning panel under the answer: each query's plan, SQL (Copy SQL), result table (Export CSV, with every fetched row up to 500), the definitions used with their dates in force, warnings and the explanation (issue #14).
- Every answer's explanation names the definition versions and effective dates it used; if the agent leaves them out they are appended as "Definitions used: …".
- Where it lives (issue #12): `src/plg/data/` (`warehouse.py` DuckDB over SQLite, `sqlcheck.py` validator, `semantic.py` semantic layer and warnings, `trace.py` trace models), `src/plg/agents/data.py` (the agent and its `get_definition` / `run_sql` tools), the `data` node in `src/plg/graph/build.py`, `SqlTraceEvent` in `src/plg/events.py`, and tests in `tests/test_data_api.py`.
- The semantic layer (SQL bindings per glossary term version, table notes, example queries, known data-quality issues) is `ontology/semantic.yaml`. `make ontology` dry-runs every binding and writes `src/plg/ontology/generated/semantic_layer.json`.

Each search is reranked by Voyage by default, which sends the candidate chunks' text to Voyage. If Voyage is unreachable, search keeps the unreranked hybrid order and logs a warning. With `PLG_RERANK_BACKEND=local` a knowledge answer takes 30 to 60 seconds, because each search is reranked on your CPU.

### Start the API

```bash
uv run plg serve        # or: uv run plg-api
```

Then, in another terminal:

```bash
# List the staff personas
curl -s http://127.0.0.1:8000/personas

# Create a thread, as staff member S05 (the BFF sends this header for the signed-in persona)
curl -s -X POST http://127.0.0.1:8000/threads -H 'X-PLG-User: S05'
# → {"thread_id":"<id>"}

# Ask a question; the answer streams back as Server-Sent Events
curl -N -X POST http://127.0.0.1:8000/threads/<id>/runs \
  -H 'X-PLG-User: S05' \
  -H 'content-type: application/json' \
  -d '{"message":"hello"}'
```

Every endpoint except `/personas` needs an `X-PLG-User` header with a known staff ID (`S01`–`S12`), or it returns 401. `GET /me` shows the user, including the role, that `plg-api` builds from that header.

This is POC identity: `plg-api` trusts the header because only the BFF calls it, over loopback. Keep `PLG_API_HOST` at `127.0.0.1`. Binding it to a network address would let anyone on the network claim to be any staff member.

Each SSE event has a sequence number (`id:`) and a JSON payload of type `node`, `token`, `citation`, `sql_trace`, `policy_stance`, `draft`, `proposed_action`, `interrupt`, `action_result`, `done` (with `run_id`) or `error`. Heartbeat comments (lines starting with `:`) keep long runs alive. Interactive API docs are at http://127.0.0.1:8000/docs.

Threads are checkpointed in `PLG_THREADS_DB`, so they survive a server restart.

Rename or delete a conversation (issue #99; in the web app: the ⋯ Options menu beside each conversation in the sidebar):

```bash
curl -s -X PATCH http://127.0.0.1:8000/threads/<id> -H 'X-PLG-User: S05' -H 'content-type: application/json' \
  -d '{"title":"Golden Leaf arrears"}'          # 1–80 characters; later questions keep it
curl -s -X DELETE http://127.0.0.1:8000/threads/<id> -H 'X-PLG-User: S05'   # 204, then 404 everywhere
```

Delete is refused (409, with the reason) while the conversation is answering or has an action awaiting approval. It removes the checkpoint; audit entries of decisions taken in it are kept. Another officer's conversation is 404.

Group conversations (issue #100; in the web app: **New group** in the sidebar, and **Move to group…** in a conversation's Options menu). Groups are flat and private to the officer; a conversation is in at most one, otherwise under Recent:

```bash
curl -s -X POST http://127.0.0.1:8000/groups -H 'X-PLG-User: S05' -H 'content-type: application/json' -d '{"name":"Arrears"}'   # 201 {group_id, name}
curl -s http://127.0.0.1:8000/groups -H 'X-PLG-User: S05'                                   # your groups, oldest first
curl -s -X PUT http://127.0.0.1:8000/threads/<id>/group -H 'X-PLG-User: S05' -H 'content-type: application/json' \
  -d '{"group_id":"<group_id>"}'                 # null = back to Recent; GET /threads shows each group_id
curl -s -X PATCH http://127.0.0.1:8000/groups/<group_id> -H 'X-PLG-User: S05' -H 'content-type: application/json' -d '{"name":"Arrears 2026"}'
curl -s -X DELETE http://127.0.0.1:8000/groups/<group_id> -H 'X-PLG-User: S05'                # 204; its conversations go back to Recent
```

Another officer's group is 404. Which sections and groups are folded is saved with the officer's settings (`PATCH /settings` `folded_sections` / `folded_groups`, issues #128 and #129), so it follows them to any browser.

### Personal memory (issue #24)

Through `plg-api` and the web app, the assistant remembers each officer across sessions: the profile from the `staff` table, the towns and preferences they mention, and what they're working on (episodes, kept 180 days). After each answer, Haiku reads only the officer's own question and the verified findings, in the background. It masks NRIC/FIN, phone numbers and emails, and merges near-duplicates. Notes are private to the officer, are never cited, and lose to policy: a note that a verified answer contradicts is flagged (`pending_review`) and left out of the prompt. Asking about an entity ID (e.g. `T-19807`) also records a `WORKED_ON` edge in the entity graph (`.plg/graph/delta`). Memory lives in the LanceDB `memory` table beside the search index, so embedding a note needs `VOYAGE_API_KEY`. If the key is missing, memory is skipped and the answer still works. `plg ask` neither reads nor writes memory.

```bash
uv run plg memory list --user S05                # what's remembered, where each note came from, flagged notes
uv run plg memory show <id> -u S05
uv run plg memory edit <id> "Prefers short bullet lists" -u S05
uv run plg memory forget <id> -u S05

curl -s http://127.0.0.1:8000/memory -H 'X-PLG-User: S05'
curl -s -X PATCH http://127.0.0.1:8000/memory/<id> -H 'X-PLG-User: S05' -H 'content-type: application/json' -d '{"status":"retired"}'
curl -s -X DELETE http://127.0.0.1:8000/memory/<id> -H 'X-PLG-User: S05'
```

In the web app, the **Memory** link in the header opens `/memory`: list, edit and forget your notes. A flagged note can't be switched back on: edit it to make the exception clear (e.g. "for NC units, 1.0 m under Circular 07/2026"), which clears the flag, or forget it. `PATCH` with `{"status":"active"}` on a flagged note returns 409. Another officer's notes return 404.

### Tracing and "View trace" (issue #27)

With `LANGSMITH_API_KEY` set and `LANGSMITH_TRACING=true`, `plg serve` and `plg ask` trace every run to LangSmith (project `LANGSMITH_PROJECT`). Each question, and each approval decision (resume), is one trace whose root `plg_run` has the run ID shown in `done` (the same ID feedback uses). Its metadata holds `thread_id`, `user_id`, `user_role`, `channel` (`api` or `cli`), `git_sha`, `kind` (`question` or `resume` + `action_id`/`decision`), the routed `intents`, and `interrupted` when the run stopped for an approval. Nested runs are the graph nodes and `Send()` branches, Claude calls (`wrap_anthropic`, with `node` and `tier` metadata), tool calls and searches. NRIC/FIN numbers, emails, phone numbers and tenant contact names are masked before upload; `plg sync` and `plg graph lineage` use the same masking client.

Sign in as a developer persona (default **Kelvin Goh, S08**; set `PLG_DEVELOPERS`) to see **View trace** under each of your answers. It opens the trace in a new tab (BFF `/api/threads/{id}/runs/{run_id}/trace` → plg-api `GET /threads/{id}/runs/{run_id}/trace` → redirect). Other personas get 403 and see no link. Without tracing on, the endpoint returns 503.

### Answer feedback and curation (issue #26)

Every answer in the web app ends with an action bar (issue #82): **Copy** (the answer as plain text, its `[n]` markers kept, followed by the list of sources; "Copied" confirms it), 👍 **Helpful** / 👎 **Not helpful** and, for developer personas (`PLG_DEVELOPERS`), **View trace**. The bar is one Tab stop; the arrow keys, Home and End move along it. A 👎 opens **Correct this** (what the answer should have said), an optional **Team fact** and a comment. The feedback is appended to `.plg/feedback.jsonl` and, when `LANGSMITH_API_KEY` is set, sent to LangSmith with `create_feedback(run_id, "user_score")` (text PII-masked); a 👎 run also joins the `PLG thumbs-down review` annotation queue (only for traced runs: LangSmith finds a run by its project and start time, so `LANGSMITH_TRACING=true` is needed). Without the key, feedback is still recorded locally (`forwarded: false`).

What feedback would teach the team waits in `pending_review` (LanceDB `memory` table, namespace `memory/team/...`) until a curator decides in the **Curator queue** on the Memory screen:

| Feedback | Proposes | Curators | Once approved |
|---|---|---|---|
| 👍 on an answer whose query ran | question → SQL example | team leads (director, managers, estate managers) and data analysts | few-shot example in the data agent's context for similar questions |
| 👎 with a correction | corrected-answer example | team leads | shown (as guidance, never a source) in the memory block for similar questions |
| a team fact | team fact | team leads | shown to every officer in the memory block (nearest 5) |

The officer whose feedback proposed an item can withdraw it, never approve it. Every decision is written to the audit log.

```bash
curl -s -X POST http://127.0.0.1:8000/feedback -H 'X-PLG-User: S05' -H 'content-type: application/json' \
  -d '{"thread_id":"<thread>","run_id":"<run_id from the done event>","score":"up"}'
curl -s http://127.0.0.1:8000/curation -H 'X-PLG-User: S08'
curl -s -X POST http://127.0.0.1:8000/curation/decide -H 'X-PLG-User: S08' -H 'content-type: application/json' \
  -d '{"action_id":"<id>","version":1,"decision":"approve"}'
```

### Business glossary

```bash
uv run plg glossary list           # every term at its current version
uv run plg glossary list --all     # every version, including superseded ones
uv run plg glossary show LOD       # current definition, source, owner, then history; accepts IDs, labels, synonyms
```

Both commands include changes approved since `make ontology` (read from `.plg/glossary_changes.jsonl`, or `PLG_GLOSSARY_CHANGES`).

#### Glossary questions and definition changes (issue #25)

- **Ask what a term means** ("What does vacant mean now, and before April 2026?"). The knowledge agent reads every approved version of the term with its dates and source document, and cites them. No search index is needed for this.
- **Propose a change** in conversation ("Propose a glossary change: from 1 Oct 2026 units under tender count as vacant again"). The `glossary` specialist turns it into a `proposed` version (v+1) inside an `approve_glossary_term` action. The change is refused if the term is unknown, if it starts on or before the date the current version took effect, or if new SQL fails the validator's dry run.
- **Who decides:**
  - Only the term owner (`owned_by`, e.g. S08 Kelvin Goh for `plg:Vacant`) approves or edits the change: `definition`, `value`, `effective_from`.
  - The owner sees it in their Approvals inbox (`GET /approvals`), labelled "Proposed by S02" and not with the proposer's question.
  - The proposer can only withdraw it.
- **On approval:**
  - The old version gets `effective_to` (the day before) and status `superseded`. Nothing is deleted.
  - The new version becomes current, and the data agent uses it, with its own SQL binding or its predecessor's, from its effective date.
  - The decision is audited with the `term_id`.
- **Stale proposals:** a second proposal against a version that has since been superseded gets 409 and can only be rejected.

### Ontology

The ontology, vocabularies and glossary are edited in `ontology/`. After changing them, regenerate the artefacts the app reads and commit them (CI fails if they drift):

```bash
make ontology
```

It validates everything first (including that each glossary term's `supersedes` chain is unbroken, and that every SQL binding in `ontology/semantic.yaml` names a glossary term and dry-runs against PLG Records) and, on any problem, lists them and exits 1 without writing anything.

#### Browsing the ontology

- **Quick overview:** `src/plg/ontology/generated/ontology_card.md` lists every node label, every relation (`Tenancy -OF_UNIT-> Unit [1]`), the vocabulary codes and the current glossary definitions. It's the same card the agent gets in its prompts.
- **Documentation site:** one page per class, relation and enum, cross-linked. Open `/tmp/plg-docs/index.md` in VS Code's Markdown preview and click through.

  ```bash
  uv run gen-doc ontology/plg.yaml -d /tmp/plg-docs
  ```

- **ER diagram:** a Mermaid diagram of the classes, their attributes and relations. View it in VS Code's Markdown preview (Mermaid support may need an extension) or paste it into https://mermaid.live. Run `uv run gen-erdiagram --help` for options to focus on part of the model.

  ```bash
  uv run gen-erdiagram ontology/plg.yaml > /tmp/plg-er.md
  ```

- **Vocabularies and synonyms:** the vocabularies are plain YAML in `ontology/vocab/`. To see which concepts a word or abbreviation maps to:

  ```bash
  uv run python -c "from plg.ontology.vocab import load_vocab; print(load_vocab().resolve('ceiling leak'))"
  ```

- **Glossary:** `uv run plg glossary list --all` and `uv run plg glossary show <term>` (see above).

## 5. Run the frontend

Start `plg-api` first (section 4), then in another terminal:

```bash
cd web
npm run dev        # http://localhost:3000
```

Open http://localhost:3000. You're sent to the sign-in page. Pick any staff persona (mock sign-in: the persona is kept in an httpOnly cookie). Then ask a question on the Ask screen. The screen is a chat: your question appears as a bubble on the right and the answer streams in below it, with a status line saying what it is doing ("Searching the library…"). The view follows the answer unless you scroll up ("Jump to latest" brings you back). Once answered, "Show steps" lists the graph nodes it passed through (route → knowledge → merge for a policy question) and, for a data answer, the SQL reasoning. Enter sends; Shift+Enter adds a new line. Under the answer, a Sources list has a chip for each `[n]` marker; open a chip to read the exact quoted span. If the run fails partway, an alert says the answer is incomplete and offers a Retry. A question with several parts (e.g. "How many vacant units are there in Bayshore Vale, and how is vacancy defined?") runs the specialists it needs in parallel (knowledge and data side by side in Show steps) and comes back as one answer with a section per part. If the router can't tell what you mean, you get a clarifying question instead of an answer; reply to it in the same conversation.

The sidebar (issue #129): **New conversation** and your conversations open the Ask screen; **Approvals**, **Tasks**, **Document check**, **Library** and **Memory** sit under **Workspace**, which folds from its heading like Pinned, Groups and Recent conversations (saved for you: `PATCH /settings` with `"folded_sections": ["workspace"]`). Folded, its heading shows how many approvals wait for you as a red number (hover it for "N pending approvals"); unfolded, the number is on Approvals.

The browser only talks to the Next.js BFF (`/api/...`). The BFF forwards your persona to `plg-api` as `X-PLG-User`. No API keys ever reach the browser.

For a production build: `npm run build && npm run start`.

## 6. Tests and typecheck

```bash
uv run pytest                          # full suite; no API key or network needed
uv run pytest tests/test_runs_api.py   # a single file
uv run mypy                            # strict typecheck
```

Tests drive the API in-process with a scripted `LLMClient`, so they are deterministic and never call Claude.

Web app (from `web/`):

```bash
npm test               # Vitest + React Testing Library + MSW; no back end needed
npm run typecheck
npm run lint
npm run gen:api        # regenerate openapi.json and TypeScript types from plg-api
```

The web tests replay SSE streams recorded from the real API. After changing the API's models, run `npm run gen:api` and commit the result (CI fails if the generated types drift). If the stream changed, re-record the fixtures with `uv run python scripts/record_sse_fixtures.py`.

### Overview docs drift check

`docs/overviews/` holds hand-written guides to `src/plg/`, `tests/`, the web app (`web/` and its tests), the `.plg/` folder and the ontology (including an interactive ER diagram, `ontology-docs/ontology-er.html`), each stamped with the commit it was written against. `uv run python scripts/check_doc_drift.py` lists the docs whose code has changed since (exit 1 on drift); `--stamp <doc>` re-stamps a doc with HEAD once it is updated. See `docs/overviews/README.md`.

### Browser end-to-end and accessibility checks (issue #32)

From `web/`, once per machine: `npx playwright install chromium`. Then:

```bash
npm run e2e            # Playwright: starts plg-api (scripted Claude) on :8100 and `next dev` on :3100, then runs web/e2e
npx playwright test e2e/accessibility.spec.ts   # only the axe checks
```

No API keys, no Docker. `scripts/e2e_server.py` is the API process: the real `plg-api` app with a scripted `LLMClient`, over the poc-data corpus synced into a temporary index (offline embeddings, the local cross-encoder). Every store it writes (threads, memory, outbox, audit log, ...) is in a temporary directory deleted when it stops, so `.plg/` is never touched. The first start syncs the corpus (about a minute). Locally, servers already listening on :8100 / :3100 are reused, so you can keep `uv run python scripts/e2e_server.py` running between runs. The e2e dev server builds into `web/.next-e2e/`, so it runs beside your own `npm run dev`.

The journeys (`web/e2e/journeys.spec.ts`): ask with citations and open the cited source; a follow-up in the same conversation; approve one arrears letter and reject another with a reason (TPL-REM-01: the corpus has no Letter of Demand template); the planted refund email flagged, with its hidden instruction shown only as plain text and nothing proposed; and an officer blocked from another officer's conversation. `web/e2e/accessibility.spec.ts` runs `@axe-core/playwright` (WCAG 2.1 A/AA) on every screen and fails on any serious or critical violation. A new scripted question goes in `scripts/e2e_server.py`, and its text must match `web/e2e/helpers.ts` exactly.

CI (`.github/workflows/ci.yml`) runs the API checks, the web checks (including the OpenAPI drift check and a scan of the client bundle for credentials) and the e2e job (Playwright report uploaded on failure).
