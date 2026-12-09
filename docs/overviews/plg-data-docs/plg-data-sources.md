# The `.plg/` folder: every data source the app keeps, and how they fit together

Documents commit: 1d39959 (2026-12-02)

*A guide to the hidden working-data folder of the PLG "Super-Librarian" agent, written for someone learning AI
engineering. Checked against the code at commit `1d39959` on `main` (9 Dec 2026). `.plg/` is gitignored, so it only
exists on a machine that has run the app. The numbers below come from a fresh `plg sync` + `plg graph build` of
`poc-data/` that I ran in a clean cloud copy of the repo (with a stand-in embedder instead of Voyage), so your own
folder will match in shape but its sizes, versions and runtime files (conversations, memories, letters...) will differ.*

Companion docs: [src-plg-overview.md](../src-plg-overview/src-plg-overview.md) (the backend's design) and
[tests-overview.md](../tests-docs/tests-overview.md) (the tests).

---

## 1. The big picture in one paragraph

`poc-data/` is the **source of truth**: the synthetic document corpus (Word, PDF, Excel, emails) plus the PLG Records
SQLite database (`plg_records.db`). Nothing in the app ever writes to it. `.plg/` is everything the app **derives from
it** (a search index, a knowledge graph, cleaned spreadsheet tables, Claude's transcripts of scans) and everything the
app **accumulates while people use it** (conversations, memories, approved letters, tickets, audit trail, feedback).
Every path is a field in `src/plg/config.py` (`Settings`), defaulting to `<repo root>/.plg/...`, and each can be moved with
a `PLG_<FIELD>` environment variable (e.g. `PLG_SEARCH_DB=/elsewhere/lancedb`). Tests, evals, the Playwright server and the
fixture recorder all point these at temporary folders, so **only a real `plg ...` command or `plg-api` touches your
`.plg/`.**

The single most important thing to know: **`.plg/` mixes rebuildable caches with precious user data, sometimes in the
same database.** The LanceDB index holds both the document chunks (rebuildable) and every officer's memories (not
rebuildable). Section 8 says what is safe to delete. Sections 5 and 6 explain what the knowledge agent reads and
who reads each ontology file, and why.

## 2. The folder at a glance

![The .plg folder grouped by what happens if you delete it: rebuildable from poc-data, caches, mixed, and data made by people using the app](plg-folder-at-a-glance.png)

**Interactive version:** [PLG data sources map](https://claude.ai/artifact/6rYG95pPWcKaBT38VDRoPy) (click any card or box for its details; tours follow a document,
an approval and the feedback loop). The source is `plg-data-map.html` in this folder.

<details>
<summary>The same folder as a text tree</summary>

```
.plg/
├── lancedb/                    LanceDB: the Library search index + memory     ← plg sync (chunks, entities); plg-api (memory)
│   ├── chunks.lance/             every document passage + 1024-d vector + metadata
│   ├── entities.lance/           names of tenants, towns, NCs, trades, staff (for tagging/resolving)
│   └── memory.lance/             officers' personal memories + team-curated facts/examples/SQL   ⚠ precious
├── lancedb.sync.lock           empty lock file: one plg sync / categorise / audit at a time
├── lancedb-transcripts/        Claude's transcript of each scanned PDF, by file hash  (saves money on re-syncs)
├── trackers.duckdb             the corpus's Excel trackers as clean SQL tables        ← plg sync
├── graph/                      the entity graph (Neptune bulk-load CSV format)
│   ├── spine/                    nodes_<Label>.csv + edges.csv built from PLG Records  ← plg graph build / first use
│   ├── delta/                    everything added later (lineage, categories, audit, WORKED_ON)   ⚠ partly costly
│   └── .lock                     file lock for GraphWriter
├── threads.sqlite              conversations: LangGraph checkpoints, owners, titles, groups, pins,
│                               conversation search (FTS5), officer settings, upload uses        ⚠ precious
├── uploads/                    officers' private uploaded files                                  ⚠ precious
│   ├── <staff ID>/upload-<hex>/  the file, upload.json (+ tables.duckdb, workbook.json for .xlsx)
│   ├── <staff ID>/workbooks.duckdb   that officer's uploaded spreadsheets combined (rebuilt)
│   ├── index/                    LanceDB `uploads` table: passages of every upload, filtered by owner
│   └── transcripts/              Claude's transcripts of uploaded scans/images, by file hash
├── outbox/                     letters "sent" after approval, one JSON each  (mock email/post)  ⚠ precious
├── iems/                       maintenance tickets "raised" after approval, one JSON each (mock i-EMS)  ⚠ precious
├── audit.jsonl                 every approve/edit/reject decision, append-only                  ⚠ precious
├── glossary_changes.jsonl      approved glossary definition changes, append-only                ⚠ precious
├── feedback.jsonl              👍/👎 on answers, corrections, team facts, append-only            ⚠ precious
├── questions.jsonl             every answered question + best retrieval score (PII masked)      (analytics)
├── categories.json             Library document categories                                     ← plg categorise
├── audit/                      corpus audit reports, <timestamp>.json, newest is served         ← plg audit
└── models/                     the downloaded local cross-encoder (reranker) model             (download cache)
```

</details>

Not every entry appears straight away: each is created the first time something writes to it (for example `outbox/`
only after the first approved letter, `audit/` only after the first `plg audit`).

## 3. How the sources relate to each other

![Data flow from poc-data through the offline commands into .plg, read by plg-api at runtime, and the stores officers fill while using the app](plg-data-flow.png)

Read it left to right: the read-only sources in `poc-data/` and git, the offline commands that build from them, what
those commands write into `.plg/`, the running app that reads it, and the stores the app fills while officers use it.
Two arrows loop back: `plg audit` reads the question and feedback logs, and the memory step adds `WORKED_ON` edges to
the graph. In the [interactive version](https://claude.ai/artifact/6rYG95pPWcKaBT38VDRoPy), clicking a box highlights only its own connections.

<details>
<summary>The same flow as a text diagram</summary>

```
                         poc-data/  (read-only source of truth)
        ┌───────────────────────┬───────────────┴──────────┬───────────────────────────┐
  docs/ pdfs/ decks/ emails/    sheets/*.xlsx        plg_records.db (SQLite)     ontology/ → src/plg/ontology/generated/
  exports/sharepoint_listing                                (tenants, units,        (vocab, glossary, semantic layer,
        │                            │                       tenancies, staff...)     allow-list: committed to git)
        │ plg sync                   │ plg sync                 │                         │
        ▼                            ▼                          │                         │
  lancedb/chunks ◄── tags ── lancedb/entities ◄─────────────────┤                         │
  (+ lancedb-transcripts         trackers.duckdb                │ plg graph build          │
     for scans)                      │                          ▼                         │
        │                            │                     graph/spine ◄── allow-list ────┤
        │ plg graph lineage (Haiku)  │                          │                         │
        │ plg categorise  (Haiku) ───┼──────────────► graph/delta  ◄── WORKED_ON (plg-api memory)
        │ plg audit       (Opus)  ───┘   + categories.json, audit/<ts>.json               │
        │                                                                                 │
        ▼                       ▼                         ▼                               ▼
   ─────────────────────────────  plg-api / plg ask  (the agent graph)  ──────────────────────────────
     knowledge agent: lancedb/chunks (+ uploads/index), graph, glossary (+ glossary_changes.jsonl)
     data agent:      plg_records.db + trackers.duckdb (+ uploads/<staff>/workbooks.duckdb), semantic layer
     memory:          lancedb/memory          conversations: threads.sqlite
     approvals:       outbox/, iems/, audit.jsonl, glossary_changes.jsonl
     feedback:        feedback.jsonl (+ LangSmith), questions.jsonl → read back by plg audit as "gaps"
```

</details>

Three relationships matter most:

1. **IDs tie everything together.** The same IDs (`T-10003` tenant, `TA-2024-00451` tenancy, `PLG-POL-003` policy,
   staff `S05`...) appear in PLG Records, in the graph's node IDs, in each chunk's `entity_ids` tag list, and in
   memories. That is how the knowledge agent can jump from a passage to a graph neighbourhood, or a search can be
   filtered to "chunks that mention this tenant".
2. **The ontology is the contract.** `src/plg/ontology/generated/` (committed, built by `make ontology` from
   `ontology/`) decides which node labels and edge types the graph may hold, which document types and vocab exist, and
   what each business term means in SQL. It is not in `.plg/`, but almost everything in `.plg/` is validated against it.
   Section 6 lists each generated file, who reads it and why.
3. **Approved changes are layered, never merged in.** The glossary in git is the base; `glossary_changes.jsonl` is laid
   over it at every run. The graph spine is the base; `delta/` is laid over it every time it is read. Old versions are
   superseded, not deleted, in both.

## 4. Each data source in detail

### 4.1 `lancedb/` — the Library search index (and memory)

**What it is.** An embedded [LanceDB](https://lancedb.com) database (a folder of columnar Lance files, no server).
Opened by `search/lance.py` `LanceSearchStore`, with three tables:

| Table | One row per | Key columns | Written by |
|---|---|---|---|
| `chunks` | passage of a document | `chunk_id` (`<doc_id>#003`), `doc_id`, `seq`, `doc_type`, `title`, `source_system` (sharepoint / lotus_notes), `source_path`, `policy_id`, `version`, `effective_from/to`, `status` (current / superseded), `category`, `content_hash`, `header`, `text`, `location`, tag lists `town` `nc` `trade` `entity_ids`, `fts_text`, `vector` (1024 floats) | `plg sync`; `category` by `plg categorise` |
| `entities` | named thing in PLG Records | `entity_id`, `entity_type` (Tenant, Trade, NeighbourhoodCentre, Staff, Town), `name`, `variants` | `plg sync` (replaced whole each run) |
| `memory` | memory note | `namespace` (`memory/<staff>/profile|preference|episode`, or `memory/team/fact|example|sql`), `key`, `value` (JSON), `text`, `status` (active / pending_review / retired), `provenance`, `confidence`, timestamps, `expires_at` (episodes: 180 days), `vector` | plg-api only: `memory/store.py` `MemoryStore`, `feedback/curation.py` |

Indexes: a stemmed full-text index on `fts_text` (for hybrid search) plus two n-gram indexes on `title` and `text`
(for the search dialog's keyword search, `search/keyword.py`). The vector column is searched brute force (small corpus,
no ANN index).

**Sample numbers** (fresh sync of `poc-data`): 64 documents → 314 chunks (30 Lotus Notes emails; 34 SharePoint items:
policies, SOPs, circulars, reports, decks, FAQs, templates, notes, minutes, the precedent compendium, a tender notice, a
letter, one scanned tenancy agreement); 62 current, 2 superseded (`PLG-SOP-011 v1.0`, `PLG-POL-003 v1.0`); 1,919
entities (1,858 tenants, 25 trades, 18 NCs, 12 staff, 6 towns). About 5 MB on disk.

**How it is built** (`plg sync`, `ingest/sync.py`):

1. *Load* through two mock sources (`ingest/sources.py`): `SharePointSource` reads
   `poc-data/exports/sharepoint_document_listing.json` (doc ID = SharePoint `itemId`, e.g. `SP-888995`) and
   `LotusNotesSource` reads `poc-data/emails/**.eml` (doc ID = `LN-` + hash of the Message-ID).
2. *Skip unchanged*: SHA-256 of the file vs the stored `content_hash`. Only new or changed files are re-read and
   re-embedded (`--full` forces all, in place).
3. *Parse* (`ingest/extract.py`); a PDF with no text layer is sent to Claude once (`ingest/scans.py`) and the
   transcript is cached in `lancedb-transcripts/` (4.2).
4. *Screen* emails for prompt injection (`guardrails/injection.py`): planted instructions are replaced by a marker
   before chunking (the sample sync flags `emails/suspicious_refund_request/01_20260925.eml`).
5. *Chunk* by document section, each chunk prefixed with a context header ("title | Type | policy vN | Effective from |
   Section"), *tag* with entity IDs/towns/NCs/trades found in the text (`ingest/metadata.py`, using PLG Records), and
   *embed* header + text with Voyage (`voyage-3.5`, 1024-d).
6. `replace_document` deletes the document's old chunks and adds the new ones.
7. *Lifecycle pass*: versions of the same policy are compared and older ones marked `superseded` with an
   `effective_to`. **Nothing is ever deleted**: a document that disappeared from its source is reported as
   "No longer available from its source (kept)".
8. Entities replaced from PLG Records; indexes rebuilt (`optimize`).

**How it is used.** The knowledge agent's `search_corpus` tool (`agents/knowledge.py` → `search/rerank.py` `Searcher`):
embed the query → hybrid FTS + vector search in LanceDB with metadata pre-filters (current only by default, or "in force
on date X") → rerank the top 50 with Voyage `rerank-2.5` (or the local cross-encoder, 4.12) → Claude reads the passages
as citable search results (section 5 has everything the knowledge agent reads). Also read by: the source viewer (`GET /documents/...`), the search dialog (`GET /search`),
`plg categorise`, `plg audit`, `plg graph lineage`, evals, and memory recall. plg-api opens it with
`read_consistency_interval=0`, so **a `plg sync` in another terminal is visible to a running plg-api immediately.**

**Staleness.** The index is only as fresh as your last `plg sync`; nothing watches `poc-data/`. The sync is designed to
be scheduled (cron) and takes `lancedb.sync.lock` so two runs can't overlap.

**Gotchas.**
- Changing `embed_dim` or embedding model breaks it: the store refuses to open a table with a different vector size
  ("move the folder aside (it also holds officers' memories) and run `plg sync`").
- LanceDB keeps every table version. Each changed document is a delete + add, so `_versions/` grows (135 versions after
  one fresh sync). Nothing in the app compacts or cleans old versions; on a long-lived index you can do it by hand with
  LanceDB's `table.optimize()` / `cleanup_old_versions()` while nothing else is running.

### 4.2 `lancedb-transcripts/` — Claude's reading of scanned PDFs

One JSON per scan, named by the SHA-256 of the PDF: `{title, fields, pages: [{page, text}]}`. Written by `plg sync`
the first time it meets an image-only PDF (only `pdfs/Scan_TA_TA-2024-00451_HengAnn.pdf` in this corpus; application
bundle scans are deliberately excluded). Read back by every later sync (including `--full`) and by plg-api's source
viewer, so a scan is paid for **once**. Deleting it is safe but costs a Claude (Sonnet, PDF input) call per scan at the
next full sync. The location is derived from the index path (`<search_db>-transcripts`).

### 4.3 `trackers.duckdb` — the Excel trackers as SQL tables

**What it is.** A DuckDB file holding the eight `poc-data/sheets/*.xlsx` workbooks, cleaned into 14 typed tables (8,544
rows), e.g. `rent_roll_fy2026_rent_roll` (1,587), `rent_roll_fy2026_units` (1,645), `inspection_tracker_2026_tracker`
(1,865), `renewals_pipeline_fy2026_pipeline` (546), `arrears_ageing_sep2026_unpaid_invoices` (268),
`officer_task_tracker` (527), plus `_workbooks` (one JSON spec per workbook: sheets, columns, notes, skipped formula
columns). About 4.6 MB.

**How it is built.** At the end of every `plg sync`, `data/trackers.py` `load_trackers` reads every `.xlsx` under the
corpus (outside `_` folders): merged multi-row headers become one snake_case column name, text dates are read day-first,
title/note rows are kept as notes, same-header tabs are combined with a `sheet` column, and formula cells (which have no
cached value) are left out, with the formula recorded so the agent can compute it in SQL. It is written to a temp file and
swapped in atomically: a **full rebuild every sync**, never incremental.

**How it is used.** The data agent's `run_sql` (`data/warehouse.py`): one DuckDB connection with PLG Records attached
read-only and this file attached read-only as catalog `trackers`, so queries say `trackers.rent_roll_fy2026_units` and can
join PLG Records tables. `describe()` of each workbook goes into the data agent's system prompt.

**Staleness.** plg-api opens the warehouse once and keeps it, so after a sync **restart plg-api** to see new tracker
tables (the sync output says so). Safe to delete; the next `plg sync` recreates it (no API cost).

### 4.4 `graph/` — the entity graph

**What it is.** A property graph stored as CSVs in the Amazon Neptune openCypher bulk-load format (`:ID`, `:LABEL`,
`name:String`..., `edges.csv` with `:START_ID,:END_ID,:TYPE`), so it could be loaded into Neptune later. At runtime it
is read into an in-memory frozen networkx graph (`entities/local.py` `LocalGraphStore`).

- **`spine/`** — built deterministically from PLG Records by `entities/spine.py`. Sample: 18,209 nodes in 19 files
  (Letter 4,151, Inspection 2,532, Tenancy 2,397, RentInvoice 1,902, Tenant 1,858, Unit 1,645, Task 1,315,
  FeedbackCase 1,180, IemsTicket 590, Application 410, Block 150, Trade 25, NC 18, Staff 12, DefectCategory 11, Town
  6, Team 4, Vendor 3) and 39,594 edges (e.g. `WORKED_ON`, `ISSUED_FOR`, `HELD_BY`, `OF_UNIT`, `IN_BLOCK`, `IN_NC`,
  `INSPECTED`, `BILLED_TO`, `ROUTED_TO`). About 5 MB. Malformed IDs in the records are skipped and reported.
- **`delta/`** — the same CSV format, appended to only through `entities/writer.py` `GraphWriter`, which validates
  every node/edge against the ontology allow-list (known label, strict ID format, permitted edge type and endpoints)
  and rejects the whole batch on any problem. Writers:

  | Writer | Adds | Cost to recreate |
  |---|---|---|
  | `plg graph lineage` (`ingest/lineage.py`) | Policy / Sop / Circular / Clause / Precedent nodes; `SUPERSEDES`, `OVERRIDES`, `APPLIES` edges (each with an evidence quote from a chunk), `CONCERNS_TRADE`, `IN_NC` | Haiku calls over the index |
  | `plg categorise` | `LibraryDocument`, `DocumentCategory` nodes; `IN_CATEGORY` edges | Haiku + HDBSCAN |
  | `plg audit` | `CONFLICTS_WITH`, `DUPLICATE_OF` edges between `LibraryDocument` nodes | Opus calls |
  | plg-api memory (`memory/service.py` work linker) | `WORKED_ON` staff → entity the officer asked about | not recreatable (comes from real use) |

- **`.lock`** — a file lock so two writers can't interleave.

**How it is used.** The knowledge agent's graph tools (`agents/entities.py`): `resolve_entities`, `entity_context` (up
to 2 hops, returned as citable `record:<id>` passages), `policy_lineage` (versions, supersessions, circular overrides:
the "policy stance" card) and `find_precedents`. Opened lazily on first use (`entities/open.py` `LazyGraph`): if `spine/`
has no node files it is **built automatically** from PLG Records, so you rarely need `plg graph build`.

**Staleness.** The spine is not rebuilt when PLG Records changes; run `plg graph build` (it rewrites `spine/` only and
leaves `delta/` alone). Lineage edges reflect the index at the time `plg graph lineage` ran. A writer swaps the new graph
into the running process; other processes see `delta/` changes when they next open the graph.

### 4.5 `threads.sqlite` — conversations and per-officer state

One SQLite file shared by several owners (plg-api only; `plg ask` keeps its conversation in memory):

| Table(s) | Holds | Owner |
|---|---|---|
| `checkpoints`, `writes` | LangGraph's saved graph state per thread: every message, the summary of folded history, findings, `turns` (answered turns with run ID, citations, SQL), proposed actions and pending approval interrupts | `AsyncSqliteSaver` (langgraph-checkpoint-sqlite), wired in `api/app.py` lifespan |
| `plg_threads` | thread → owner staff ID, title, updated_at, group_id, pinned position | `threads.py` `ThreadStore` |
| `plg_groups`, `plg_recent` | an officer's conversation groups, their order, pins, where "Recent conversations" sits | `ThreadStore` |
| `plg_upload_uses` | which conversation attached or cited which upload | `ThreadStore` |
| `plg_search` | FTS5 index of titles, questions and answers, for the sidebar search | `thread_search.py` |
| `plg_settings` | per-officer UI settings (theme, colour scheme, text size, font, sidebar width/folds) | `officer_settings.py` |

**Why it matters.** The checkpoints are what make conversations survive a restart, and what makes approvals durable:
a pending letter is a LangGraph `interrupt()` saved here, and `GET /approvals` reads pending actions **from the
checkpoints**. Deleting this file loses every conversation, every pending approval, groups, pins and settings.

**Changes over time.** Each table creates or upgrades itself on open (`CREATE TABLE IF NOT EXISTS`, `ALTER TABLE ADD
COLUMN` for older files; an old file's answers are back-filled into `plg_search` at startup). Deleting a conversation
(`DELETE /threads/{id}`) removes its row, run buffer, checkpoint and search rows; the audit trail is kept.

### 4.6 `uploads/` — officers' private libraries

Created by `POST /uploads` (`uploads/library.py` `UploadLibrary`). Per officer and upload:
`uploads/<staff>/upload-<16 hex>/` holds the original file and `upload.json` (ID, filename, title, kind, size,
chunks, injection flag, tables). Text is screened for injection, chunked and embedded like the Library, but into a
**separate** LanceDB at `uploads/index/` (table `uploads`, same chunk schema plus `owner`; every read is filtered by
owner). The shared Library index is never written by plg-api.

Spreadsheets (`.xlsx`) are also cleaned like the trackers into `tables.duckdb` + `workbook.json` in the upload folder,
and all of an officer's workbooks are combined into `uploads/<staff>/workbooks.duckdb` (rebuilt after each add/delete),
which the data agent attaches as `uploads.<table>` for that officer only. Scans and images are transcribed once by
Claude and cached by file hash in `uploads/transcripts/`.

Limits from `Settings`: 20 MB per file, 5 files per message, 200 MB per officer. Rename and delete come from the My
documents tab (`PATCH` / `DELETE /uploads/{id}`): delete removes passages first, then the folder and tables. Precious:
these are the officers' own files.

### 4.7 The approval side effects: `outbox/`, `iems/`, `audit.jsonl`

Side effects only happen in the graph's `execute_action` node, after a human approves in the `approval` interrupt.
Each has a local mock adapter standing in for the real system:

| Source | Format | One record = | Written when |
|---|---|---|---|
| `outbox/<action_id>-v<version>.json` | pretty JSON (`OutboxItem`: template, recipient, slots, html, approver, sent_at) | a letter "sent" | a `send_letter` action is approved or edited (edit = next version) |
| `iems/IEMS-<yymm>-<action id>.json` | pretty JSON (`Ticket`: category, severity, team, vendor, SLA, due date, status) | a maintenance ticket "raised" in i-EMS | a `raise_ticket` action is approved |
| `audit.jsonl` | one JSON line per decision (`AuditEntry`: action, version, decision, edits, reason, approver + role, run_id, outbox/ticket/term ID) | an approve / edit / reject, including curation decisions | every decision, append-only |

Files are written to a temp name and renamed, and named by action ID + version, so re-running a decision overwrites the
same file instead of sending twice (idempotent). Read by the Approvals screen's audit trail (`GET /audit`), the search
dialog's Decisions group, and the defect flow (existing tickets for a feedback case). Precious: the audit log is the
record of who approved what.

### 4.8 `glossary_changes.jsonl` — approved changes to business definitions

The glossary of business terms (what "vacant", "arrears" etc. mean, versioned, with SQL bindings) lives in git:
`ontology/glossary.yaml` + `ontology/semantic.yaml`, generated into `src/plg/ontology/generated/`. When an officer
proposes a new definition in chat and the term owner approves it, `ontology/changes.py` `GlossaryChanges.approve` appends
one line: the new current version, the previous version (now superseded, `effective_to` = the day before), its SQL
binding and who approved it. Every run of the knowledge and data agents overlays these lines on the generated glossary
and semantic layer, so **an approval takes effect on the next question, with no restart and no `make ontology`**.
Precious; it is the only record of definitions changed at runtime. To make a change permanent in git, copy it into
`ontology/glossary.yaml` and run `make ontology`.

### 4.9 `feedback.jsonl` and `questions.jsonl` — quality signals

- **`feedback.jsonl`** (`feedback/model.py` `FeedbackLog`): one line per 👍/👎 (`POST /feedback`), with comment,
  correction, team fact, whether it reached LangSmith and the annotation queue, and the IDs of curation proposals it
  created (a 👍 on a data answer proposes its SQL as a verified example; a 👎 with a correction proposes a corrected
  answer; a team fact proposes a team fact). Approved proposals land in `lancedb/memory` under `memory/team/...`.
- **`questions.jsonl`** (`audit/questions.py` `QuestionLog`, written by merge in plg-api only): every answered
  question, PII-masked, with its routing intents, best retrieval score and whether it was "not covered".

Both are append-only. `plg audit` joins them by run ID to report **gaps**: questions the Library could not answer, scored
too low, or got a 👎.

### 4.10 `categories.json` — Library categories

Written atomically by `plg categorise` (`categories/categorise.py`): document vectors (mean of chunk vectors) clustered
with HDBSCAN (at least 3 documents a cluster), then one Haiku call names, describes and summarises each cluster. It also
sets each chunk's `category` column in `lancedb/chunks` and adds graph nodes/edges (4.4). Read by `GET /categories`
(the Library screen, overlaid with live titles; documents indexed since are listed as uncategorised) and by the
`category_summary` specialist. Stale after a sync adds documents until you re-run `plg categorise`; re-running over an
unchanged index changes nothing.

### 4.11 `audit/` — corpus audit reports

One `<YYYYMMDDTHHMMSSffffff>.json` (`AuditReport`) per `plg audit` run; the newest is served by
`GET /audit/reports/latest` (Library → Audit findings). Contents: conflicting statements between documents (judged by
Opus, every quote verified verbatim), near-duplicates, stale SOPs, superseded definitions still quoted, rule violations
in PLG Records, and gaps from 4.9. Earlier reports are kept (a history you can diff). Safe to delete but costly to
recreate (Opus).

### 4.12 `models/` — local reranker cache

The fastembed download of `Xenova/ms-marco-MiniLM-L-6-v2`, used only when `PLG_RERANK_BACKEND=local` (the default is
Voyage's hosted reranker, which falls back to the hybrid order on error). A pure cache: delete freely, it is downloaded
again on first use.

## 5. What the knowledge agent reads, and why

The knowledge agent (`agents/knowledge.py`) answers policy, procedure and "tell me about this tenant" questions, and
cites every claim. It is one Claude (Sonnet) tool-use loop (`agents/runtime.py` `run_agent`, at most 8 rounds), started
by the graph's `knowledge` node (`graph/build.py:372-377`). The key idea for a learner: **Claude is never handed a whole
data file.** Python code decides what to fetch and passes Claude a few small, labelled pieces, most of them citable.

### 5.1 What Claude sees, in three layers

| Layer | What it is | Where it comes from |
|---|---|---|
| **Always there** | The fixed system prompt (`SYSTEM`, `knowledge.py:34`: search first, cite everything, use `as_of` for past dates, the policy prevails over other documents and uploads); the conversation so far (summary of older turns + recent turns + the question); the tool definitions; a short per-run context | Code and the thread's checkpoint in `threads.sqlite` |
| **Per run, only if relevant** | "PLG terms in the question" (only the terms found, `describe_terms`, `knowledge.py:79,:178`) and the list of files the officer attached (`describe_attached`, `:97`) | `vocab_index.json`, `uploads/<staff>/.../upload.json` |
| **Only when Claude calls a tool** | Passages, sent as Messages API `search_result` blocks (one text block per sentence, citations on), plus plain-text notes that are never citable | The index, the graph, the glossary (table below) |

The system prompt and tool list are marked for prompt caching (`run_agent`), so the fixed part costs little after the
first call; the variable part is kept small on purpose.

### 5.2 Each source, the tool that reads it, and why

| Source | Read through | What Claude gets back | Why the agent needs it |
|---|---|---|---|
| `lancedb/chunks` (the Library index, 4.1) | `search_corpus` (`knowledge.py:117`) → `expand()` adds vocab labels to the query (`:128`) → `Searcher.search` (`search/rerank.py:138`): hybrid FTS + vector, 50 candidates, rerank, **top 8** | Up to 8 passages, each titled `<title> v<version> (<doc type>, current|superseded, effective <from> to <to>) - <section>` | The only place policy and procedure text lives, and the only thing citations can point at. Metadata filters let it default to documents **current today** (`status="current"`) or ask what was **in force on a date** (`as_of`, superseded versions included, `:123-127`), and limit `doc_types` |
| `uploads/index/` (the asker's own uploads, 4.6) | The same `search_corpus` call, given the officer's `UploadScope` (`graph/build.py:370-372`) | Passages titled "(Your upload)"; files attached to this question are boosted into up to half of the 8 | Officers ask about their own files. Filtered by owner, so nobody else's uploads can ever appear |
| Voyage rerank, or `models/` (4.12) | Inside `Searcher` | Nothing directly: it only orders the candidates | Hybrid search finds roughly the right 50; the cross-encoder picks the 8 that actually answer the question |
| `graph/spine/` (4.4) | `resolve_entities`, `entity_context` (`agents/entities.py:249`; names matched on graph nodes, `entities/local.py:48`) | Record passages `record:<ID>` (a tenant, unit or tenancy and its neighbours up to 2 hops: tenancies, letters, feedback, tickets, inspections) | Answers "tell me about Golden Leaf" or "what's on TA-2024-00542" from PLG Records **without SQL**, and makes those facts citable like a document |
| `graph/delta/` lineage edges (from `plg graph lineage`) | `policy_lineage(policy_id, as_of?)` (`agents/entities.py:119`) | One passage `lineage:<policy_id>`: versions with effective dates, what superseded what, circulars that override a clause and for which units, each with its evidence quote. Also streamed as the policy stance card | "What is PLG's current stance?" needs more than the newest text: which version is in force, what it replaced, and where a circular changes the rule for some units only |
| `graph/delta/` precedent nodes + `lancedb/chunks` | `find_precedents(trade?, nc?, issue?)` (`agents/entities.py:189`): ranks cases in the graph, then searches the index filtered on the case's `entity_ids` | A note per match (what it shares with the case, how it differs; not citable) + the case's compendium page and emails naming it (citable) | Precedent questions need structured matching (same trade, NC, issue) that plain text search does badly, but the answer must still cite the page or email |
| `glossary_index.json` + `glossary_changes.jsonl` (4.8) | `glossary_definitions(term)` (`agents/glossary.py:134`), which re-reads the live glossary on **every call** (`graph/build.py:259-261`) | One passage `glossary:<concept>`: every approved version of that one term, its dates in force, value, source document + quote, owner | Business terms (vacant, arrears, LOD trigger) have **versioned** definitions; the agent must give the one in force now, or on the date asked, and cite it. Re-reading means an approved change applies to the next question |
| `vocab_index.json` | `expand()` (`knowledge.py:89`), `describe_terms()` (`:79`), the `doc_types` enum of `search_corpus` (`:172`) | No passages. The query is rewritten, one context line is added, and the tool schema lists the 17 document type codes | Officers write "LOD" or "A&A"; the documents say "Letter of Demand" and "Alteration & addition". Without expansion, the search misses. The enum stops Claude inventing a doc type the index doesn't have |

**A worked example** (real output of the code at this commit). For *"When should an LOD be sent for arrears?"*:

```
context line   PLG terms in the question:
               - "LOD" means Letter of Demand (plg:letter_type/letter-of-demand); Letter of Demand trigger (plg:LodTrigger)
search query   When should an LOD be sent for arrears? (Letter of Demand; Letter of Demand trigger)
```

and for *"Can a tenant do A&A works at an NC void deck?"* the query gains `(Alteration & addition; Neighbourhood
Centre)`. `find_terms` only matches abbreviations written in capitals and multi-word labels, because single lower-case
words ("lease", "unit") are too often everyday words.

### 5.3 What the knowledge agent does **not** read, and why

| Not read | Why not | Who reads it instead |
|---|---|---|
| `lancedb/memory` (officers' notes, team facts) | Memory is private guidance, never a source: it must not be cited as if it were policy | `merge` appends a labelled `<memory>` block to its own prompt (`graph/build.py:710`) |
| `plg_records.db` by SQL, `trackers.duckdb` | Counting, summing and listing rows is the data agent's job, with checked, dry-run SQL. The knowledge agent sees records only as graph passages | Data agent (4.3) |
| `lancedb/entities` table | Written by `plg sync` for tagging, but no runtime code queries it: `resolve_entities` matches graph node names instead | Nothing at runtime |
| `lancedb-transcripts/` | The agent reads the chunks made from a scan's transcript, not the transcript file | The source viewer (`GET /documents/...`) and later syncs |
| `categories.json` | Categories answer "what kinds of documents do we have?", a separate specialist | `category_summary` node (no Claude call) and the Library screen |
| `semantic_layer.json`, `allow_list.json`, `extraction/*.json` | They describe SQL, graph shape and lineage extraction, none of which the knowledge agent does | Section 6 |

### 5.4 Guardrails on what it reads

- Every passage is screened before Claude sees it (`runtime._guarded`): a chunk carrying the ingestion marker gets a
  warning note, an email still carrying a planted instruction is withheld, and the document is reported as an
  `injection` event (section 4.1 step 4).
- A citation of a chunk the run didn't actually retrieve is dropped, and an answer with no surviving citation becomes
  the fixed "not covered" answer, with no further Claude call. So the agent can only ever cite what it was shown.
- All its tools are read-only; nothing the knowledge agent reads can change `.plg/`.

## 6. The ontology: each generated file, who reads it, and why

The ontology is PLG's shared vocabulary: what kinds of things exist (tenants, units, policies...), how they may be
linked, what the coded values and their synonyms are, and what each business term means, version by version. It is
written by hand in `ontology/` (`plg.yaml` LinkML schema, `vocab/*.yaml` SKOS-style schemes, `glossary.yaml`,
`semantic.yaml`), checked and compiled by `make ontology` (`scripts/build_ontology.py`) into
`src/plg/ontology/generated/`, and **committed to git** (CI fails if the two drift). It is not in `.plg/`.

Two rules shape how it is used:

1. **Nothing reads `ontology/*.yaml` at runtime**; every reader loads a generated file. The build validates everything
   (references, glossary chains, owners, SQL dry runs) *before* writing, so a reader can trust what it loads.
2. **No generated file is pasted into a prompt.** They are loaded into Python objects once (`load_vocab`,
   `load_glossary`, `load_semantic_layer`, `load_allow_list`) and code hands Claude only the slice a question needs:
   one context line, one glossary passage, one SQL binding. `vocab_index.json` alone is 106 KB, roughly 30,000 tokens,
   almost all of it irrelevant to any one question.

### 6.1 The generated files

| File | Size | Holds |
|---|---|---|
| `vocab_index.json` | 106 KB | 11 SKOS-style schemes (application types 5, defect categories 11, document types 17, letter types 5, place types 2, submission document types 19, teams 6, trades 25, unit statuses 4, unit types 5, vendors 3) and 351 normalised labels, synonyms and abbreviations → the concepts they name, glossary terms included (so "LOD" finds both the letter type and `plg:LodTrigger`) |
| `glossary_index.json` | 15 KB | 23 versions of 19 business terms (`plg:Vacant`, `plg:Arrears`, `plg:OccupancyRate`...): definition, value, effective dates, status current / superseded, source document + quote, owner |
| `semantic_layer.json` | 8 KB | `as_of_default` (2026-09-30), 8 SQL bindings (one per glossary term version that can be computed), table notes, 3 worked question → SQL examples, 4 known data-quality issues |
| `allow_list.json` | 14 KB | The 27 node labels and 37 edge rules (33 edge types, each with its allowed source and target labels) the graph may hold |
| `extraction/supersedes.json`, `overrides.json`, `applies.json` | 2 KB each | JSON Schemas for the edges Haiku may propose, with the allowed endpoint labels per edge type |
| `models.py` | 52 KB | Pydantic classes generated from the LinkML schema (`GlossaryTerm`, `Trade`, `DefectCategory`, `ApplicationType`...) |
| `plg.schema.json` | 40 KB | The same classes as one JSON Schema (for tool input/output) |
| `ontology_card.md` | 9 KB | A compact human-readable summary of the whole ontology |

### 6.2 Who reads which file

| File | Knowledge agent | Data agent | Other specialists | Ingest | Graph | Audit | Build / tests |
|---|---|---|---|---|---|---|---|
| `vocab_index.json` | ✓ | ✓ | ✓ defect, doc check | ✓ sync | ✓ spine | ✓ rules | ✓ |
| `glossary_index.json` (+ `glossary_changes.jsonl`) | ✓ | ✓ | ✓ glossary change | | | ✓ candidates | ✓ evals |
| `semantic_layer.json` | | ✓ | ✓ glossary change | | | | ✓ `make ontology` |
| `allow_list.json` | | | | | ✓ spine + GraphWriter | (via GraphWriter) | ✓ |
| `extraction/*.json` | | | | ✓ lineage | | | ✓ |
| `models.py` | (types) | (types) | ✓ | ✓ | | ✓ | ✓ |
| `plg.schema.json`, `ontology_card.md` | | | | | | | ✓ only |

### 6.3 Each file: who reads it and why

**`vocab_index.json` — one set of names and synonyms for everything.** Loaded once per process (`load_vocab`,
`graph/build.py:246`, `api/app.py:335`).

- *Knowledge agent*: query expansion, the "PLG terms in the question" line and the `doc_types` enum (5.2). Why: the
  officer's words and the documents' words differ.
- *Data agent*: the same "PLG terms in the question" line in its per-run context (`agents/data.py:241`). Why: so
  "NC" or "A&A" in a data question maps to the right codes in SQL.
- *Defect classification*: `load_taxonomy(vocab)` (`defects/taxonomy.py:54-63`) builds the 11 feedback categories with
  their team, vendor, default severity and i-EMS flag. Why: a classified defect must route to a real team and vendor.
- *Document check*: `load_checklists(vocab)` (`doccheck/checklists.py:39,:50`) builds each application type's required
  documents. Why: what "complete" means for a renewal or an A&A application is ontology, not code.
- *`plg sync`*: the document type's label in each chunk's context header (`ingest/sync.py:185`) and the 25 trades as
  taggable entities (`ingest/metadata.py:193`). Why: chunks carry the same labels the agents search with.
- *Graph spine*: defect category names for `DefectCategory` nodes (`entities/spine.py:69`).
- *Audit rules*: each trade's allowed unit types for `trade_not_allowed` (`audit/rules.py:65`).

**`glossary_index.json` — what business terms mean, version by version.** Always read with
`glossary_changes.jsonl` laid over it (`GlossaryChanges.glossary`, `graph/build.py:259-261`), in plg-api and in
`plg ask` alike.

- *Knowledge agent*: `glossary_definitions` returns every approved version of one term as a citable passage (5.2).
  Why: "what does vacant mean?" must be answered from the approved definition, with its dates, not from memory.
- *Data agent*: `get_definition` (`agents/data.py:135`) gives the version in force on the reporting date with its SQL
  binding, and `run_sql` (`:182`) refuses a query that names a term version not in force on its `as_of`. Why: "how
  many units were vacant on 30 Sep?" must use the definition in force on that day, and say which one it used.
- *Glossary change specialist*: `read_change` lists the terms, `propose_change` (`actions/glossary.py:42`) checks the
  term exists and the new version starts after the current one. Why: a change is a proposal against a known version.
- *`plg audit`*: `definition_candidates` (`audit/candidates.py:545-556`) finds report and deck figures next to a term
  whose definition has since been superseded.
- *CLI and evals*: `plg glossary list | show`; the glossary golden dataset checks every version on a day in force.

**`semantic_layer.json` — how a business term becomes SQL.** Data side only (`load_semantic_layer`,
`graph/build.py:248`, overlaid with approved changes by `GlossaryChanges.layer`).

- *Data agent*: table notes, worked examples and `as_of_default` go into its system prompt (`agents/data.py:296-306`);
  the binding SQL comes back from `get_definition`; `layer.warnings` flags known data-quality issues in a result
  (`:209`). Why: Claude writes better, consistent SQL when the approved formula for "occupancy rate" is given, not
  re-invented each time.
- *Glossary change specialist*: dry-runs a proposed SQL binding, or inherits the previous version's
  (`actions/glossary.py:61-85`).
- *`make ontology`*: dry-runs every binding against PLG Records before writing (`data/semantic.py:77`).
- Not the knowledge agent: it answers from text and never runs SQL.

**`allow_list.json` — the graph's shape.** Read only where the graph is written, never at query time.

- *Spine builder* (`entities/spine.py:68`, checks at `:36,:53`) and *`GraphWriter`* (`entities/writer.py:38`, checks at
  `:66-88`) reject any node with an unknown label and any edge whose type or endpoints aren't permitted. Every
  `graph/delta/` writer goes through `GraphWriter`: `plg graph lineage`, `plg categorise`, `plg audit` and the memory
  step's `WORKED_ON` edges. Why: the graph stays loadable into Neptune and the agent's graph tools can trust labels.
  Because validation happens on the way in, the knowledge agent's graph tools don't need the file.

**`extraction/*.json` — the shape of what Haiku may extract.** Read only by `plg graph lineage`:
`record_edges_tool` (`ingest/lineage.py:73`) merges the three schemas into Haiku's forced `record_edges` tool, and
`_allowed_labels` (`:103`) re-checks each proposed endpoint. Why: Haiku can only propose `SUPERSEDES`, `OVERRIDES` and
`APPLIES` edges between the node kinds the ontology allows, and each must carry a verbatim evidence quote.

**`models.py` — typed access.** Imported wherever a concept is turned into a typed object
(`vocab.concepts("plg:trades", Trade)`, `GlossaryTerm` in the data agent, glossary tools, audit, CLI, validation).
`make ontology` also validates the YAML against these classes before writing anything.

**`plg.schema.json` and `ontology_card.md` — for people and checks.** At this commit no runtime code reads either.
`make ontology` writes them and `tests/test_ontology_artefacts.py` checks them (the card must stay compact and
current).

### 6.4 Why the graph doesn't replace these files

The entity graph (`graph/spine/` + `graph/delta/`) holds **things and links**: tenant T-10003 holds tenancy
TA-2024-00451, a newer PLG-POL-003 supersedes v1.0. It has no abbreviations or synonyms, no list of document types, no
versioned definitions and no SQL. So it can't expand "LOD", fill the `doc_types` enum, define "vacant" on a date or
compute it. The ontology files hold the **meaning and rules**; the graph holds the **facts**, and its shape is itself
checked against `allow_list.json`.

## 7. What reads the sources outside `.plg/`

For completeness, the read-only inputs every `.plg/` source is derived from or checked against:

| Source | Used for |
|---|---|
| `poc-data/plg_records.db` (SQLite) | The data agent's SQL (attached read-only; `staff` table blocked), sign-in personas (`staff`), entity tagging and the `entities` table, the graph spine, task ranking, the document check, PII masking for traces |
| `poc-data/` documents + `exports/sharepoint_document_listing.json` | `plg sync` → `lancedb/` |
| `poc-data/sheets/*.xlsx` | `plg sync` → `trackers.duckdb` |
| `poc-data/docs/TPL-*.docx` | letter templates, read directly by the drafting agent (not indexed separately) |
| `poc-data/pdfs/submissions/<APP-ID>/*.pdf` | application bundles read directly by the document check (not indexed) |
| `src/plg/ontology/generated/*` (from `ontology/`) | vocabularies and synonyms (knowledge + data agents, sync tagging, defect routing, document checklists), the versioned glossary (both agents, glossary changes, audit), the semantic layer (data agent only), the graph allow-list and extraction schemas (graph writes only); see section 6 |
| `poc-data/_master/`, `_report.md` | ground truth for tests and evals only |

Drafts of letters live only in plg-api's memory (`DraftStore`) until proposed; the DuckDB `sqlite` extension is
downloaded to DuckDB's own cache in your home folder, not `.plg/`.

## 8. Safe to delete? A quick table

| Path | Kind | If deleted | Rebuild with | Cost |
|---|---|---|---|---|
| `lancedb/` | **mixed** | lose index **and all memories + team-curated facts/examples/SQL** | `plg sync` (memories are gone for good) | Voyage embeddings; scans free if transcripts kept |
| `lancedb-transcripts/` | cache | next full sync re-reads scans | automatic | one Claude call per scan |
| `lancedb.sync.lock` | lock | nothing | automatic | none (delete only if no sync is running) |
| `trackers.duckdb` | derived | data agent loses tracker tables | `plg sync`, then restart plg-api | free |
| `graph/spine/` | derived | rebuilt automatically on next use | `plg graph build` | free |
| `graph/delta/` | **mixed** | lose lineage, category, audit edges and `WORKED_ON` history | `plg graph lineage`, `plg categorise`, `plg audit` (WORKED_ON not recoverable) | Haiku + Opus |
| `threads.sqlite` | **precious** | lose all conversations, pending approvals, groups, pins, settings | none | — |
| `uploads/` | **precious** | lose officers' files (and leaves dangling citations) | none | — |
| `outbox/`, `iems/`, `audit.jsonl` | **precious** | lose the record of what was sent, raised and approved | none | — |
| `glossary_changes.jsonl` | **precious** | approved definitions revert to the git version | none (unless copied into `ontology/`) | — |
| `feedback.jsonl`, `questions.jsonl` | history | lose feedback/gap history (LangSmith keeps its copy of feedback) | none | — |
| `categories.json` | derived | Library shows "not categorised" | `plg categorise` | Haiku |
| `audit/` | derived | Audit findings tab says to run `plg audit` | `plg audit` | Opus |
| `models/` | cache | re-downloaded | automatic | download |

**Clean reset for a demo:** stop plg-api, move `.plg/` aside (don't delete, in case you want something back), then
`uv run plg sync` → (optional) `uv run plg graph lineage` → `uv run plg categorise` → `uv run plg audit` → `uv run plg serve`.
**Re-index only, keeping people's data:** `uv run plg sync --full` (re-embeds in place, keeps memory, status and
categories) rather than deleting `lancedb/`.

## 9. Commands and when each source changes

| Command / trigger | Writes | Typical cadence |
|---|---|---|
| `plg sync [--full]` | `lancedb/` (chunks, entities), `lancedb-transcripts/`, `trackers.duckdb` | whenever `poc-data` changes; schedulable |
| `plg graph build` | `graph/spine/` | when PLG Records changes (also auto on first use) |
| `plg graph lineage` | `graph/delta/` | after syncs that add or change policies/circulars |
| `plg categorise` | `categories.json`, `lancedb/chunks.category`, `graph/delta/` | after syncs that add documents |
| `plg audit` | `audit/<ts>.json`, `graph/delta/` | periodically (it reads the logs too) |
| `plg memory edit/forget --user` | `lancedb/memory` | by hand |
| plg-api, during a question | `threads.sqlite`, `lancedb/memory` (in the background), `graph/delta/` (WORKED_ON), `questions.jsonl` | every turn |
| plg-api, on a decision | `outbox/` or `iems/`, `audit.jsonl`, `glossary_changes.jsonl`, `threads.sqlite` | each approval |
| plg-api, other | `uploads/`, `feedback.jsonl`, `lancedb/memory` (curation), `threads.sqlite` (settings, groups) | as officers use the web app |
| `plg ask` | nothing: it only reads the index, graph and trackers (no memory, in-memory checkpoints, no Outbox/i-EMS/audit wired in; it does overlay `glossary_changes.jsonl`, because `build_graph` opens it from `Settings` by default) | — |

The three offline jobs (`sync`, `categorise`, `audit`) share `lancedb.sync.lock`, so only one runs at a time; a second
one exits with code 1 straight away.

## 10. Formats in one place

| Format | Files | Inspect with |
|---|---|---|
| LanceDB (Lance columnar + versions) | `lancedb/`, `uploads/index/` | `uv run python -c "import lancedb; t=lancedb.connect('.plg/lancedb').open_table('chunks'); print(t.count_rows())"`, `uv run plg search "<query>"` |
| DuckDB | `trackers.duckdb`, `uploads/**/*.duckdb` | `duckdb -readonly .plg/trackers.duckdb` then `SHOW TABLES;` |
| SQLite | `threads.sqlite` | `sqlite3 .plg/threads.sqlite '.tables'` (stop plg-api first or open read-only) |
| CSV (Neptune bulk load) | `graph/spine`, `graph/delta` | any spreadsheet; `uv run plg graph show <ID>` |
| JSON | `outbox/`, `iems/`, `categories.json`, `audit/`, transcripts, `upload.json` | any editor; `jq` |
| JSON Lines (append-only) | `audit.jsonl`, `feedback.jsonl`, `questions.jsonl`, `glossary_changes.jsonl` | `jq -c . .plg/audit.jsonl` |

## 11. Things worth knowing (observations)

- **Memory lives in the search index.** It reuses the LanceDB connection and embedder, which is convenient but is the
  reason a "just rebuild the index" instinct is dangerous. The code guards it: `sync --full` never drops tables, and a
  dimension mismatch refuses to open rather than wipe.
- **Two upload worlds.** Officer uploads have their own index, transcripts and DuckDB files under `uploads/`; nothing an
  officer uploads ever enters the shared Library index, and every read is filtered by owner.
- **Append-only by design.** Logs are JSONL appended under a lock, graph changes go to `delta/`, superseded documents and
  definitions stay with an end date. This keeps an audit trail and lets "as of date X" questions work, but it also means
  these files only grow.
- **Cross-process freshness differs per source.** The LanceDB index is re-checked on every read; `trackers.duckdb`
  needs a plg-api restart; `graph/delta` written by another process is seen when the graph is next opened (in practice,
  a plg-api restart); `glossary_changes.jsonl` and `categories.json` are re-read every run.
- **The mocks are the seams for production.** `outbox/`, `iems/` and the SharePoint/Lotus Notes sources are local
  adapters behind protocols (`Outbox`, `TicketSystem`, `DocumentSource`); the graph is already in Neptune's bulk-load
  format; checkpoints could move to Postgres. Moving to AWS would mostly swap these adapters, not the data model.
- **No backups are made.** If your local `.plg/` holds demo conversations or approvals you care about, copy the folder
  (with plg-api stopped, so SQLite and LanceDB are consistent).
