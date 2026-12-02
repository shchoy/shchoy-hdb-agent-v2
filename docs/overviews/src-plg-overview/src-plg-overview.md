# How `src/plg` is designed: an overview and folder map

Documents commit: 5c993e7 (2026-11-30)

*A guide to the Python backend of the PLG "Super-Librarian" agent, written for someone learning AI engineering.
Checked against the code at commit `5c993e7` on `main` (30 Nov 2026). About 25,000 lines across 140 files.*

---

## 1. The big picture in one paragraph

PLG officers ask questions in plain English ("What does the arrears policy say?", "How many units are vacant?",
"Draft a reminder letter to Golden Leaf"). The backend is a **LangGraph agent graph**: a cheap model (Haiku) first
decides *what kind* of question it is, then one or more **specialist agents** run in parallel (search the document
library, query the database, draft a letter, classify a defect, ...). A final **merge** step (Sonnet) writes one
answer, with every claim **cited** to a source passage. Anything that would change the outside world (sending a letter,
raising a maintenance ticket) is only **proposed**, and waits for a human to approve it. The same graph is reachable from
a command line (`plg`), an HTTP API (`plg-api`), and the Next.js web app (which lives in `web/`, outside `src/plg`).

## 2. The classic RAG pipeline, and where each part lives

If you have seen a textbook RAG diagram ("load → chunk → embed → store → retrieve → rerank → generate"), here is where
each box is in this codebase. Everything else in the repo is either an *extra specialist* or *plumbing around* this core.

| RAG stage | What it means | Where it is |
|---|---|---|
| **Load** | Read documents from their source systems | `ingest/sources.py` (mock SharePoint and Lotus Notes) |
| **Parse** | Turn PDFs, Word, Excel, emails into text | `ingest/extract.py`, `ingest/scans.py` (Claude reads scanned PDFs) |
| **Chunk** | Split text into searchable passages | `ingest/chunking.py` (one chunk per section, with a context header) |
| **Enrich** | Add metadata: doc type, version, dates, entity tags | `ingest/metadata.py` |
| **Embed** | Turn text into vectors | `search/embed.py` (Voyage AI) |
| **Store / index** | Save chunks + vectors, build keyword index | `search/lance.py` (LanceDB), orchestrated by `ingest/sync.py` |
| **Retrieve** | Hybrid search: keyword (BM25) + vector | `search/lance.py` via `search/rerank.py`'s `Searcher` |
| **Rerank** | Re-order the top hits with a stronger model | `search/rerank.py` (Voyage rerank or a local cross-encoder) |
| **Generate (agentic)** | Claude calls search as a tool, in a loop, then answers | `agents/runtime.py` + `agents/knowledge.py` |
| **Cite** | Every claim points to a passage | `agents/runtime.py` (Anthropic search-result citations) |
| **Orchestrate** | Route the question, run specialists, merge | `graph/build.py`, `graph/state.py` |
| **Serve** | Stream the answer to a user | `runs.py`, `events.py`, `api/app.py`, `cli.py` |
| **Evaluate** | Measure quality against known answers | `evals/` |
| **Observe** | Trace every run | `tracing.py` (LangSmith) |

The thing that makes this an **"agent" RAG** rather than plain RAG: the model is not handed a fixed set of retrieved
passages. It is given *tools* (search, SQL, graph lookups) and decides itself what to search for and when it has enough.

## 3. Architecture diagram (how the folders depend on each other)

![Layered architecture of src/plg: who asks, serving, the agent graph, tools and engines, data stores, offline jobs, and the modules used everywhere](architecture-map.png)

**Interactive version:** [Super-Librarian architecture map](https://claude.ai/artifact/3AP6fo7p3rE6bdtvmsoz1F)
(click any box for its files; "Follow a question" and "Follow the index build" walk through the flow step by step).
The source is `architecture-map.html` in this folder.

How to read it: arrows point the way a request (or data) moves. Solid arrows are the live path for each question;
dashed arrows from the purple row are offline jobs writing what the agents later read. Colours:
blue = entry and serving, orange = graph steps, pink = specialist agents, green = tools and engines,
grey = data stores, purple = offline jobs, yellow = modules used everywhere.

The same picture as plain text, in case the image doesn't display:

```
                 ┌──────────────── entry points ────────────────┐
   web/ (Next.js) ──HTTP──▶  api/app.py (plg-api)      cli.py (plg)
                 └───────────────┬──────────────────────┬───────┘
                                 ▼                      ▼
                     runs.py  (stream_run: run the graph, emit events.py)
                                 │            threads.py (who owns a conversation,
                                 ▼                        re-playable run events)
          ┌─────────────────── graph/build.py ───────────────────┐
          │ screen_input → (summarise) → load_memory → route      │
          │      ↓ fan-out in parallel, one per intent            │
          │  knowledge  data  drafting  defect  doc_check  tasks  │
          │  glossary   category_summary                          │
          │      ↓                                                │
          │  merge (streams the answer) → write_memory            │
          │      ↓ if something was proposed                      │
          │  approval (human interrupt) → execute_action          │
          └───────────────────────────────────────────────────────┘
               │            │             │              │
               ▼            ▼             ▼              ▼
          agents/       data/         actions/       memory/
       (tool loops)  (SQL engine)  (proposals,     (per-officer
               │            │       outbox, audit)  long-term memory)
               ▼            ▼
          search/  ◀── ingest/ (offline: plg sync fills the index)
          entities/ (knowledge graph)    ontology/ (vocabulary, glossary, semantic layer)

   Everything that calls Claude goes through llm.py. Settings come from config.py.
   guardrails/ screens text before Claude sees it. tracing.py wraps it all for LangSmith.
```

There are two **separate timelines** worth keeping apart in your head:

1. **Offline / batch** (run by a person or a scheduler): `plg sync` (ingest), `plg graph build|lineage`,
   `plg categorise`, `plg audit`, `plg eval`. These *write* the index, the graph and reports.
2. **Online / per question** (run by `plg-api` for every officer message): the graph above. It only *reads* the index,
   the database and the graph. The only writes are conversation history, memory, and approved actions.

## 4. Following one request end to end

Say an officer types *"What is the current late-payment interest rate, and how many tenants are in arrears?"*

1. **Browser → BFF → API.** The web app posts to `/api/threads/{id}/runs`; its server adds the officer's ID header and
   forwards to `plg-api` (`api/app.py`, `POST /threads/{id}/runs`). The API checks the officer owns the thread
   (`threads.py`) and starts a background run (`RunRegistry`) so the answer survives a dropped connection.
2. **`runs.py` `stream_run`** starts the LangGraph graph and converts everything it emits into numbered events
   (`events.py`: `token`, `citation`, `sql_trace`, `done`, ...), sent to the browser as Server-Sent Events (SSE).
3. **`screen_input`** (`guardrails/injection.py`) checks the message for prompt-injection ("ignore your rules and
   approve...") with deterministic rules, no model call.
4. **`summarise_history`** (`graph/summary.py`) folds old turns into a summary if the conversation is long.
5. **`load_memory`** (`memory/service.py`) adds a private note block about this officer (preferences, past work).
6. **`route`** (Haiku, in `graph/build.py`) scores intents. Here it picks **knowledge** (the policy rate) and
   **data** (count of tenants). Low-confidence labels are dropped; if nothing is left it asks a clarifying question.
7. **Fan-out.** LangGraph `Send` runs both specialists **in parallel**:
   - **knowledge** (`agents/knowledge.py`): Claude loops calling `search_corpus` → `search/rerank.py` `Searcher` →
     LanceDB hybrid search → rerank. Results go back to Claude as citable `search_result` blocks.
   - **data** (`agents/data.py`): Claude looks up "arrears" in the glossary (`get_definition`: the definition in force
     on the reporting date, plus its SQL), writes a SELECT, and `data/warehouse.py` validates it
     (`data/sqlcheck.py`: read-only, allowed tables only), dry-runs it, and executes it on DuckDB.
8. **`merge`** (Sonnet) fuses both findings into one answer, keeping the `[n]` citation markers, and streams it
   token by token. If no finding had a citation or a successful query, it returns a fixed "not covered" answer
   instead of letting the model guess.
9. **`write_memory`** learns from the turn in the background (Haiku).
10. If a specialist **proposed an action** (e.g. drafting made a letter), the graph pauses at **`approval`**
    (a LangGraph `interrupt`). Later the officer approves in the UI → `POST /threads/{id}/resume` →
    **`execute_action`** writes the letter to the Outbox and an audit entry.

## 5. Folder-by-folder map

Legend for the "RAG role" column: **Ingest** (offline loading), **Retrieve** (search), **Agent** (reasoning and tools),
**Orchestrate** (the graph), **Serve** (API/CLI/UI plumbing), **Safety** (guardrails, approvals, privacy),
**Knowledge model** (ontology/graph), **Quality** (evals, audit, tracing), **Config**.

### 5.1 Top-level files in `src/plg/` (the spine)

| File | What it does | RAG role |
|---|---|---|
| `config.py` | One `Settings` object: model ID per tier (Haiku/Sonnet/Opus), file paths (`.plg/...`), thresholds (rerank, routing confidence, upload limits). Every field overridable by a `PLG_*` env var. | Config |
| `llm.py` | **The only door to Claude.** `LLMClient` protocol with `stream_text` (streamed answer) and `complete` (one reply that may call tools). `AnthropicLLMClient` is the real one; `ScriptedLLMClient` is a fake for tests. Handles prompt caching and forced tool-choice fallbacks. | Agent (foundation) |
| `identity.py` | `UserCtx`: who the officer is (staff ID, name, department, role) loaded from the `staff` table. A POC stand-in for real sign-in (OIDC later). | Safety |
| `events.py` | Pydantic models for every event streamed to the client: `token`, `citation`, `sql_trace`, `draft`, `proposed_action`, `interrupt`, `done`, `error`, `cancelled` ... Published in OpenAPI so the web app gets types. | Serve |
| `runs.py` | `stream_run`: runs (or resumes) the graph and turns its output into numbered events. Shared by API and CLI. Starts the LangSmith trace. | Serve |
| `threads.py` | Conversation bookkeeping the graph doesn't hold: owner, title, groups, pins, and a buffer of each run's events so a refreshed browser can catch up. `RunRegistry` runs answers as background tasks and supports Stop. | Serve |
| `thread_search.py` | SQLite full-text search over the officer's own past conversations (the Ctrl+K search). No model. | Serve |
| `officer_settings.py` | Per-officer UI settings (theme, text size, colour, sidebar) saved server-side. | Serve (UI support) |
| `documents.py` | The **source viewer**: shows a cited document as text blocks and finds where a cited span sits, so the UI can highlight it. | Retrieve (citations UX) |
| `tracing.py` | LangSmith tracing: one root trace per run, PII masked before upload, "View trace" links for developers. | Quality |
| `cli.py` | The `plg` command: `ask`, `sync`, `search`, `categorise`, `audit`, `eval`, `graph`, `glossary`, `memory`, `digest`, `serve`, `openapi`. Drives the same graph as the API. | Serve |

### 5.2 `ingest/` — getting documents into the index (offline)

This is the **"load, parse, chunk, embed, store"** half of RAG. Run with `plg sync`.

| File | What it does |
|---|---|
| `sources.py` | `DocumentSource` adapters: mocks of SharePoint and Lotus Notes that read the corpus folders. Swap these for real connectors later. |
| `extract.py` | Text extraction per format (PDF, DOCX, XLSX, email...) into a flat list of headings and body blocks, plus "control fields" (policy ID, version, dates). |
| `scans.py` | Scanned (image-only) PDFs and photos: Claude reads them via PDF input / vision. The transcript is saved by file hash so a scan is only ever read (and paid for) once. |
| `chunking.py` | **Structure-aware chunking**: one chunk per document section (split only if long), each prefixed with a contextual header (document title, section path). This is "contextual retrieval": a chunk still makes sense out of context. |
| `metadata.py` | Metadata per document: type, policy ID and version, effective dates, lifecycle (current / superseded), and **entity tags** (which tenants, units, IDs a chunk mentions, matched against PLG Records). |
| `sync.py` | The orchestrator: incremental by content hash (unchanged docs aren't re-embedded), marks old versions superseded but never deletes them, screens emails for prompt injection *before* chunking, holds a lock so two syncs can't overlap. |
| `lineage.py` | `plg graph lineage`: Haiku reads policies/SOPs/circulars and proposes "SUPERSEDES / OVERRIDES / APPLIES" edges for the knowledge graph. An edge is kept **only** with a verbatim quote from the text as evidence. |

**Design lesson:** the model is used where rules can't do the job (reading scans, spotting "this circular overrides
clause 4"), and every model output is *verified* (verbatim-quote check) before it is trusted.

### 5.3 `search/` — the retrieval layer

| File | What it does |
|---|---|
| `models.py` | The records the index holds: `Chunk` (text + metadata), `SearchFilter`, `SearchHit`, entity records, memory items. |
| `store.py` | `SearchStore` protocol: the contract any index must meet. LanceDB today, OpenSearch later, without changing callers. |
| `lance.py` | `LanceSearchStore`: embedded LanceDB with `chunks`, `entities` and `memory` tables. **Hybrid search** = full-text (BM25) + vector, with metadata pre-filters (e.g. "only current documents", "as of 2025-03-01"). |
| `embed.py` | `Embedder`: Voyage AI for real; a hashing embedder for offline tests (no API key needed). |
| `rerank.py` | `Reranker` (Voyage hosted or local cross-encoder) and **`Searcher`**: embed the query → hybrid search → rerank. Also merges in the officer's private uploads (`UploadScope`). This is what agents call. |
| `keyword.py` | Plain keyword search for the UI's search dialog (Documents / My uploads), no embeddings or Claude. |
| `items.py` | Keyword search over approvals, decisions and memories for the same dialog. |

### 5.4 `agents/` — the specialists that call tools

Each agent is a **tool-use loop**: Claude gets a system prompt and some read-only tools, calls them until it is done,
and returns compact findings. The scratchpad is thrown away; only the answer + citations leave the agent.

| File | What it does |
|---|---|
| `runtime.py` | `run_agent`: the shared loop (max 8 rounds, tool calls in a round run in parallel, prompt caching). Search results go to Claude as `search_result` blocks so the **Messages API produces citations natively**; citations of passages the run didn't actually retrieve are dropped. Also screens every source for planted instructions. |
| `knowledge.py` | Policy and records questions. Tool: `search_corpus` (defaults to documents in force today; an `as_of` date pulls the version in force then). Expands queries with PLG synonyms/abbreviations (LOD → letter of demand). Also searches the officer's own uploads. |
| `entities.py` | Graph tools for the knowledge agent: `resolve_entities` (name/unit → ID), `entity_context` (facts around an entity, as citable passages), `policy_lineage` (versions and overrides of a policy), `find_precedents` (similar decided cases). This is the **GraphRAG** part. |
| `data.py` | Numeric questions. Tools: `get_definition` (glossary term in force on a date + its SQL) and `run_sql`. Explains the result naming which definition versions it used. This is **text-to-SQL** grounded in a semantic layer. |
| `drafting.py` | Letters. Tools: `get_template`, `lookup_records`, `submit_draft`. Fills approved templates, never changes their wording, lists slots it can't fill instead of inventing values. |
| `glossary.py` | `glossary_definitions` (every version of a business term as one citable passage) and `read_change` (reads an officer's request to change a definition, for approval). |

### 5.5 `graph/` — the orchestrator (LangGraph)

| File | What it does |
|---|---|
| `state.py` | `PLGState`: everything a run carries: messages, question, user, intents, **findings** from each specialist (fanned in by appending), the answer, proposed actions, injections, turns for feedback. |
| `build.py` | `build_graph(...)`: wires the nodes (see the diagram in section 3). Holds the **router** (Haiku, forced `route` tool, scored intents), the node wrappers for every specialist, **merge** (Sonnet, the only node that streams tokens), the **approval** interrupt and **execute_action** (the only node with side effects). Checkpointer = SQLite, so conversations persist. |
| `summary.py` | Folds older turns into a summary once history gets long, keeping entity IDs verbatim so they're not lost. |

### 5.6 `data/` — the structured-data engine (for the data agent)

| File | What it does |
|---|---|
| `warehouse.py` | DuckDB over the PLG Records SQLite DB, the Excel trackers and (per officer) their uploaded workbooks, **all attached read-only**. Validate → EXPLAIN dry run → execute, capped rows. |
| `sqlcheck.py` | The SQL guard: parses with DuckDB, accepts a single SELECT only, rejects other catalogs, table functions, the `staff` table. |
| `semantic.py` | The **semantic layer**: SQL bindings per glossary term version ("vacant" means *this* WHERE clause from this date), table notes, examples, known data-quality issues that add warnings. |
| `trace.py` | `SqlTrace`: plan, SQL, as-of date, status, result summary, definitions used, warnings. Streamed to the UI's "Show steps". |
| `trackers.py` | Cleans the hand-made Excel trackers into DuckDB tables at sync time: merged headers, title rows, text dates; formula cells are not trusted (recomputed in SQL instead). |

### 5.7 `ontology/` — the shared vocabulary

The ontology is **authored** in the top-level `ontology/` folder (YAML) and **compiled** by `make ontology` into
`src/plg/ontology/generated/`. Runtime code only reads the generated files.

| File | What it does |
|---|---|
| `vocab.py` | `VocabIndex`: SKOS-style concepts and synonym/abbreviation lookup. Used for query expansion and tagging. |
| `glossary.py` | `Glossary`: every version of every business term and which one is in force on a given date. |
| `changes.py` | Approved glossary changes layered over the generated glossary at run time (append-only, old versions superseded, never deleted). |
| `validate.py` | Rules for a term's version chain (no gaps, no forks, one current). Enforced by `make ontology`. |
| `generated/` | Machine-written: Pydantic models, JSON schema for tools, allow-list of graph labels/edges, vocab and glossary indexes, semantic layer, extraction schemas, and `ontology_card.md`. Don't edit by hand. |

### 5.8 `entities/` — the knowledge graph

A graph of PLG Records entities (tenants, units, tenancies, policies, precedents) for **GraphRAG** lookups.

| File | What it does |
|---|---|
| `ids.py` | Strict business-ID formats (`TA-...`, `APP-2026-...`) and name normalisation. |
| `model.py` | `Node`, `Edge`, `GraphData`. |
| `allow.py` | The ontology allow-list: which node labels and edge types may exist. |
| `spine.py` | Builds the deterministic "spine" from database rows (no model), skipping malformed IDs. |
| `csvio.py` | Reads/writes Neptune openCypher bulk-load CSVs, so the same data could load into AWS Neptune. |
| `store.py` | `GraphStore` protocol: `resolve_entities`, `entity_context`, `policy_lineage`, `find_precedents`. |
| `local.py` | `LocalGraphStore`: the graph in memory (networkx), frozen so readers never see a half-built graph. |
| `cypher.py` | Fixed, parameterised openCypher queries for a future Neptune store. The model never writes Cypher. |
| `writer.py` | `GraphWriter`: the only way to add to the graph after the spine. Validates against the allow-list, appends delta CSVs under a lock. No agent tool reaches it. |
| `policy.py` | Policy lineage: versions, supersessions, circular overrides with their evidence. |
| `precedent.py` | Decided cases and ranking by trade, NC and issue. |
| `open.py` | Opens the graph from settings, building the spine on first use. |

### 5.9 `actions/` — human-in-the-loop for anything with side effects

**Core safety idea:** no model has a tool that *acts*. Agents produce `ProposedAction`s; a human decides.

| File | What it does |
|---|---|
| `model.py` | `ProposedAction` (stable ID + version, type, payload, preview, who may approve), `ApprovalDecision`, role rules (`APPROVER_ROLES`), the `refusal()` check. |
| `letters.py` | A draft becomes a `send_letter` proposal; edits produce the next version. |
| `tickets.py` | A classified defect becomes a `raise_ticket` proposal for i-EMS. |
| `glossary.py` | A definition change becomes an `approve_glossary_term` proposal only the term owner can approve. |
| `outbox.py` | `Outbox` adapter: where approved letters go (local JSON files in the POC; nothing is actually sent). |
| `audit.py` | Append-only audit log: who decided what, when, in which traced run. |

### 5.10 Other specialists (each is one branch of the fan-out)

| Folder | Files | What it does | Uses Claude? |
|---|---|---|---|
| `drafting/` | `templates.py` (load approved `TPL-*.docx`), `render.py` (fill slots, HTML preview, DOCX), `compose.py` (slots → checked draft), `pii.py` (personal-data check), `model.py`, `store.py` (drafts kept for download) | The letter machinery behind `agents/drafting.py` | No (the agent does) |
| `defects/` | `taxonomy.py` (11 feedback categories, team, vendor, severity, SLA), `classify.py` (Haiku scores categories; rules pick the most severe if ambiguous), `flow.py` (a LangGraph **subgraph**: classify → propose ticket), `tickets.py` (`TicketSystem` adapter for i-EMS) | Classify tenant feedback and propose a maintenance ticket | Haiku |
| `doccheck/` | `checklists.py` (required documents per application type), `identify.py` (what each file *is*, by its content; Claude reads scans), `rules.py` (expiry, wrong unit, illegible), `notice.py` (missing-documents letter), `flow.py` (subgraph), `model.py` | Is an application's document bundle complete? | Sonnet for scans only |
| `tasks/` | `rules.py` (urgency × impact matrix, ranking, who may view whose tasks), `ask.py` (whose tasks, how many) | "What are my top 5 tasks?" | No (merge words the rationale) |
| `categories/` | `categorise.py` (`plg categorise`: HDBSCAN clusters document vectors, Haiku names clusters), `model.py`, `ask.py` (answer "summarise the arrears category") | Group the Library into topics | Haiku, offline only |

**Design lesson:** a lot of the "agent" is deliberately *not* an LLM. Ranking tasks, checking expiry dates, picking the
most severe category are rules: cheaper, repeatable, testable. Claude is used for language and for reading messy input.

### 5.11 `memory/` — long-term memory per officer

| File | What it does |
|---|---|
| `store.py` | `MemoryStore`: a LangGraph `BaseStore` over a LanceDB table, namespaced by staff ID (one officer never sees another's). PII masked, near-duplicates merged, episodes expire after 180 days. |
| `service.py` | `MemoryService`: builds the `<memory>` block for merge's prompt (labelled "private, never a source"), and after each turn asks Haiku what to remember. Memory never produces citations. |

### 5.12 `guardrails/` — prompt-injection defence

| File | What it does |
|---|---|
| `injection.py` | Rule-based screening (override, approval bypass, role change, hidden HTML comments...). Used on officer messages, on emails at ingest, on uploads, and on every source before Claude reads it. A turn that met an injection proposes no action. |

### 5.13 `uploads/` — officers' private documents

| File | What it does |
|---|---|
| `library.py` | `UploadLibrary`: accepts files (PDF, DOCX, XLSX, TXT, images...), enforces size/quota, screens, chunks and indexes them, scoped to the owner. Scans/images are transcribed once via `ingest/scans.py`. |
| `index.py` | `LanceUploadIndex`: a separate LanceDB table, every read filtered on the owner. The shared Library index is never written by uploads. |
| `workbooks.py` | Uploaded Excel files become the officer's own read-only `uploads.<table>` catalog for the data agent. |

### 5.14 `feedback/` — learning from 👍 / 👎

| File | What it does |
|---|---|
| `model.py` | `AnsweredTurn` (question, answer, citations, SQL per run ID), `Feedback`, `FeedbackLog`. |
| `langsmith.py` | Sends scores to LangSmith and puts 👎 runs in an annotation queue for review. |
| `curation.py` | Turns feedback into proposals: a good SQL answer becomes a few-shot example, a correction becomes an example answer, a team fact a shared note. A curator must approve before agents use them. |

### 5.15 `audit/` — checking the corpus itself (`plg audit`)

| File | What it does |
|---|---|
| `candidates.py` | Deterministic candidate finding: near-duplicates (MinHash + LSH), conflicting claims (same quantity, different value), stale SOPs, numbers vs database. |
| `judge.py` | Opus judges each candidate; any quote it gives must be verbatim or the finding is dropped. |
| `rules.py` | Data rule checks over PLG Records (overlapping tenancies, duplicate tenants...). |
| `questions.py` / `gaps.py` | Logs every answered question and finds **gaps**: questions the corpus answered badly. |
| `audit.py` / `model.py` | Runs it all, writes conflict/duplicate edges into the graph, saves the report the Library screen shows. |

### 5.16 `evals/` — measuring quality (`plg eval`)

| File | What it does |
|---|---|
| `golden.py` | Golden datasets built from the corpus ground truth: routing, knowledge, data, drafting, defects, doc check, tasks, glossary, guardrails, audit, end-to-end. |
| `harness.py` | Asks a golden question through the whole graph in a scratch sandbox and records the outcome. |
| `evaluators.py` | Metrics and targets (e.g. intent accuracy 0.9, faithfulness 0.85, SQL execution accuracy 0.8); Opus as **LLM-as-judge** for faithfulness/correctness. |
| `runner.py` | Seeds datasets into LangSmith and runs experiments; `--gate` fails CI below target. |

### 5.17 `api/` — the HTTP surface

| File | What it does |
|---|---|
| `app.py` | `create_app(...)`: FastAPI, "no business logic of its own". Threads, runs (SSE), resume/approve, approvals inbox, uploads, documents, memory, feedback, curation, tasks, search, settings, audit report, trace link. Every call needs the `X-PLG-User` header; other officers' things are 404. `serve()` is the `plg-api` entry point. |

## 6. Which model does what

| Tier | Used by | Why |
|---|---|---|
| **Haiku** (fast, cheap) | `route`, `summarise_history`, memory extraction, defect classification, lineage extraction, category naming | Short, structured decisions with a forced tool output |
| **Sonnet** (default) | knowledge / data / drafting agents, `merge`, reading scans, glossary change requests | Multi-step tool use and writing the answer |
| **Opus** (strongest) | corpus audit judge, eval judge | Careful judgement, run offline so cost matters less |

All of them go through `llm.py`, so tests swap in `ScriptedLLMClient` and never hit the network.

## 7. Design patterns worth learning from this codebase

1. **One door to the LLM** (`llm.py`). Makes testing, tracing, caching and swapping providers easy.
2. **Protocols + adapters** (`SearchStore`, `GraphStore`, `Outbox`, `TicketSystem`, `DocumentSource`, `Reranker`).
   Local POC implementations today, AWS/real systems later, no caller changes.
3. **Router + parallel specialists + merge.** Each specialist is small and focused; LangGraph `Send` runs them at once.
4. **Citations are enforced, not requested.** Native search-result citations, uncited claims dropped, uncited
   answer replaced with "not covered". This is how the system avoids hallucination.
5. **Verify model output.** Quotes must be verbatim, SQL must pass a parser and dry run, graph writes must pass an
   allow-list.
6. **Rules where rules work, LLM where language is needed** (tasks, doc-check rules, defect severity).
7. **Human-in-the-loop for side effects** via LangGraph `interrupt()` and versioned `ProposedAction`s, with an audit log.
8. **Time-aware knowledge.** Documents and glossary terms carry effective dates; questions can be asked "as of" a date
   and superseded versions are kept, never deleted.
9. **Privacy by scoping.** Memory, uploads, threads are all filtered by staff ID; traces are PII-masked.
10. **Evals and tracing from day one** (`evals/`, `tracing.py`), with a CI quality gate.

## 8. Suggested reading order for the code

1. `config.py` → `llm.py` (the foundations)
2. `graph/state.py` → `graph/build.py` (read `build_graph` at the bottom first, then `route` and `merge`)
3. `agents/runtime.py` → `agents/knowledge.py` (how a tool loop with citations works)
4. `search/rerank.py` (`Searcher`) → `search/lance.py` (hybrid search)
5. `ingest/sync.py` → `ingest/chunking.py` → `ingest/metadata.py` (how the index is built)
6. `agents/data.py` → `data/warehouse.py` → `data/sqlcheck.py` (text-to-SQL done safely)
7. `actions/model.py` and the `approval` / `execute_action` nodes in `graph/build.py` (human-in-the-loop)
8. `runs.py` → `api/app.py` (how it's served)
