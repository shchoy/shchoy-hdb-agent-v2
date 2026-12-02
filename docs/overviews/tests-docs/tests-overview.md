# How the `tests/` folder works: an overview and file map

Documents commit: 5c993e7 (2026-11-30)

*A guide to the Python test suite of the PLG "Super-Librarian" agent, written for someone learning AI engineering.
Companion to [src-plg-overview.md](../src-plg-overview/src-plg-overview.md). Checked against commit `5c993e7` on `main`
(30 Nov 2026).*

**In numbers:** 52 Python files (50 test files, `conftest.py`, and the opt-in `evals/test_quality_gate.py`), about
10,700 lines, **527 test functions** that expand to **about 630 test cases** once `@pytest.mark.parametrize` is applied.
A full run takes roughly **13.5 minutes of test time** on one machine (from `.test_durations`); CI splits it into 3 groups.

---

## 1. The big picture in one paragraph

Almost every test drives the app **from the outside, the way a real client would**: it starts the real FastAPI app
(`plg-api`) in-process, sends HTTP requests, and checks the **Server-Sent Events (SSE)** that come back (`token`,
`citation`, `sql_trace`, `draft`, `proposed_action`, `done`, ...). Everything behind the API is real (LangGraph, LanceDB,
DuckDB, SQLite, the entity graph, the SQL validator, the guardrail rules), **except the two things that cost money or
need the network: Claude and Voyage AI**. Claude is replaced by a `ScriptedLLMClient` that returns pre-written replies;
Voyage embeddings are replaced by an offline `HashingEmbedder`. Expected answers come from the synthetic corpus's
**ground truth** (`poc-data/_master/*.json`, `poc-data/_report.md`), never from the code being tested.

The project calls this **"testing at the HTTP seam"** (CLAUDE.md, Conventions). The payoff: tests don't break when
internals are refactored, and each test reads like a user story ("a drafted letter is only proposed, nothing is sent
until approved").

## 2. How a typical test is built

Every API test follows the same four steps. Here is a trimmed real example from `test_knowledge_api.py`:

```python
def test_lod_question_cites_pol_003_v2_and_never_the_superseded_v1(knowledge_api, llm, store):
    # 1. Script Claude: what the router, the knowledge agent and merge "say"
    route(llm, LOD_QUESTION, "knowledge")                       # router → knowledge specialist
    llm.script_turns("knowledge", LOD_QUESTION,
        turn(tool_call("search_corpus", query="letter of demand arrears trigger")),   # agent calls a tool
        answer_citing("60 days", "A letter of demand is issued when arrears reach 60 days."))
    llm.script("merge", LOD_QUESTION, "Under POL-003 v2.0, a letter of demand is issued at 60 days [1].")

    # 2. Ask through the real API (the real search runs over the real synced corpus)
    stream = knowledge_api.run(knowledge_api.create_thread(), LOD_QUESTION)

    # 3. Assert on what the client received
    for c in stream.of_type("citation"):
        chunk = store.get_chunk(str(c["chunk_id"]))
        # ... the cited chunk is from POL-003 v2.0, never the superseded v1.0
```

What is scripted vs real in that test:

| Part | Real or fake? |
|---|---|
| The router's decision, the agent's tool calls, the final wording | **Scripted** (ScriptedLLMClient) |
| The `search_corpus` tool, hybrid search, LanceDB, metadata filters | **Real** |
| The reranker | **Real** local cross-encoder (fastembed, downloaded once) |
| Query/document embeddings | **Fake but deterministic** (HashingEmbedder, 128 dims) |
| Citation checking (drops citations of passages never retrieved) | **Real** |
| LangGraph routing, fan-out, merge, SSE streaming, checkpoints | **Real** |

So the test cannot tell you whether Claude *would* answer well (that is the job of evals, section 6), but it proves
that **given** a sensible Claude reply, the plumbing finds the right document, cites it correctly, and never leaks the
superseded version.

### The scripted Claude (`plg.llm.ScriptedLLMClient`)

* `llm.script(node, question, "text")` scripts a **streamed** reply (only `merge` streams).
* `llm.script_turns(node, question, turn(...), turn(...))` scripts **tool-using** turns for any other node
  (`route`, `knowledge`, `data`, `drafting`, `defect`, `doc_check`, `audit`, `ingest_scan`, ...). A turn can be a
  function of the messages, so a fake reply can cite a search result it was actually shown (`answer_citing` above).
* Replies are keyed by **(node, latest user text)**, so parallel specialists never pick up each other's script.
* After the run, `llm.sent` holds every message list sent, `llm.requests` every (system prompt, tools) pair, and
  `llm.streamed` what merge received. Tests use these to check, e.g., that **no model is ever offered a tool that acts**
  or that the system prompt is **marked for prompt caching**.
* `route(llm, question, *intents)` (in `conftest.py`) is the one-line helper to script the router.

## 3. Shared fixtures (`tests/conftest.py`)

| Fixture / helper | Scope | What it gives you |
|---|---|---|
| `llm` | per test | A fresh `ScriptedLLMClient` |
| `make_api(**settings)` | per test | A factory: builds `create_app(...)` with a `TestClient`. **Every writable path goes to `tmp_path`** (threads DB, graph, outbox, audit log, i-EMS tickets, glossary changes, feedback log, uploads, search index, ...), so tests never touch `.plg/`. Accepts `searcher`, `store`, `entities`, `memory`, `langsmith`, `tracer` to plug in more real parts |
| `api` | per test | `make_api()` with no search index: for features that don't need the corpus |
| `Api` class | | `create_thread()`, `run(thread, message)` → `SseStream`, `resume(thread, decision)` → stream or refused status code |
| `SseStream`, `parse_sse` | | Parsed SSE: `.events`, `.of_type("citation")`, `.text` (joined tokens), `.ids`, `.comments` (heartbeats) |
| `USER` | | `{"X-PLG-User": "S05"}`: a signed-in leasing officer, as the web BFF would forward |
| `synced_corpus` | **session** | Runs the real `plg sync` CLI **once per test session** over all of `poc-data/` with the HashingEmbedder and a scripted scan reader (`scan_llm()`, for the one image-only PDF). The slow, shared foundation |
| `corpus_index`, `store` | session / test | The synced `LanceSearchStore` |
| `trackers_db` | session | The Excel trackers loaded into DuckDB by that same sync |
| `reranker` | session | The real `CrossEncoderReranker` (local model) |
| `searcher` | per test | Hybrid search + real rerank over the synced corpus |
| `knowledge_api`, `documents_api` | per test | `make_api` wired to that searcher / store |
| `CountingEmbedder` | | HashingEmbedder that records what it embedded (proves incremental sync embeds nothing new) |
| `run_sync(...)` | | Runs `plg sync` through Typer's `CliRunner`, monkeypatching the embedder and LLM factories |
| `LangSmithApi` | | A stand-in LangSmith HTTP session: records posted runs, answers project lookups. `.tracer()` gives plg's real PII-masking tracer pointed at it |

Some test files add their own module-scoped fixtures on top, usually **copying** the synced index so their writes
(audit edges, categories, lineage) never pollute the shared one: `audited`, `categorised`, `stance_api`,
`precedent_api`, `uploads_api`, `xlsx_api`, `trackers_api`, `entity_api`, ...

## 4. How tests are run

| What | Command | Needs |
|---|---|---|
| Whole Python suite | `uv run pytest` | Nothing external. First run downloads the local cross-encoder model and DuckDB's `sqlite` extension |
| One file | `uv run pytest tests/test_runs_api.py` | |
| One test | `uv run pytest tests/test_data_api.py -k vacancy` | |
| Rebalance CI groups after adding slow tests | `uv run pytest --store-durations`, commit `.test_durations` | |
| Quality gate (real Claude) | `PLG_EVALS=1 uv run pytest tests/evals` | `ANTHROPIC_API_KEY` (+ optional `LANGSMITH_API_KEY`) |
| Type check (not a test, but CI runs it) | `uv run mypy` | |

**Frameworks and libraries:** `pytest` (≥ 8), `pytest-split` (CI sharding), FastAPI `TestClient`, Typer `CliRunner`
(for the `plg` CLI), `httpx.MockTransport` (fake Anthropic and Voyage endpoints), pytest's `monkeypatch`,
the LangSmith pytest plugin (`@pytest.mark.langsmith`, quality gate only). Config is a bare
`[tool.pytest.ini_options] testpaths = ["tests"]` in `pyproject.toml`; there are **no custom markers**, only
`parametrize`, one `skipif` (the quality gate) and `langsmith`.

**In CI** (`.github/workflows/ci.yml`, on pull requests and pushes to `main`):

1. `api-checks`: `make ontology` + fail if `generated/` drifts, then `mypy`.
2. `api`: `uv run pytest --splits 3 --group N` in **3 parallel jobs**, balanced by `.test_durations`.
3. `evals`: `uv run pytest tests/evals` with the Anthropic/LangSmith secrets (skipped without the key).
4. `web` and `e2e`: the Next.js tests (Vitest and Playwright, see section 8), not in `tests/`.

**External dependencies at a glance:**

| Dependency | In normal tests | How |
|---|---|---|
| Claude (Anthropic API) | Never called | `ScriptedLLMClient`; the real client is tested against a fake endpoint (`test_anthropic_client.py`) |
| Voyage embeddings / rerank | Never called | `HashingEmbedder`; real clients tested against fake endpoints (`test_voyage_*.py`) |
| Local cross-encoder reranker | **Real** | Downloaded once into the model cache, slow (seconds per search) |
| LanceDB, DuckDB, SQLite, networkx graph | **Real** | In temp folders |
| `poc-data/plg_records.db` + corpus | **Real**, read-only | The synthetic business data |
| LangSmith | Never called | `LangSmithApi` / `FakeLangSmith` stand-ins |

## 5. Every test file, grouped by application feature

The "Feature / src module" column points at the code in `src/plg` (see the src overview). Counts are test functions
(parametrised cases in brackets where large).

### 5.1 Core question → answer loop

| File | Tests | Feature / src module | What it proves |
|---|---|---|---|
| `test_runs_api.py` | 8 | `api/app.py`, `runs.py`, `graph/build.py` | A question streams tokens and ends with `done` + run ID; a mid-answer failure ends with `error`; heartbeats on slow runs; increasing sequence numbers; node events in order (screen → memory → route → merge); a retry calls Claude once; follow-ups carry the earlier exchange |
| `test_threads_api.py` | 10 | `threads.py`, checkpointer, `graph/summary.py` | Threads are private and titled by the first question; history rebuilt from the checkpoint; survives an API restart; long history folded into a summary keeping entity IDs; reconnect replays after `Last-Event-ID`; a run continues without its client |
| `test_multi_part_api.py` | 9 | `graph/build.py` route + fan-out + merge | Two-part questions get two `## ` sections, specialists run **in parallel**; ambiguous requests get a clarifying question and no specialist; weak router labels dropped; greetings answered directly |
| `test_cancel_api.py` | 6 | `RunRegistry.cancel`, Stop button | Stop ends the stream with `cancelled`, leaves no history/proposal; only the owner can stop; a finished run can't be stopped; trace marked cancelled |
| `test_identity_api.py` | 8 | `identity.py` | `X-PLG-User` → user + role from job title; 401 without/with an unknown user; personas list; OpenAPI publishes the SSE event schemas for the web app |
| `test_cli.py` | 4 | `cli.py` | `plg ask` prints the streamed answer, exits non-zero on failure; `plg openapi` works without a key; `plg memory list/show/edit/forget` |
| `test_anthropic_client.py` | 4 | `llm.py` AnthropicLLMClient | Against a fake Messages endpoint: right model per tier; system + tools sent with cache marks; LangSmith `llm` runs named by node/tier; a model rejecting forced `tool_choice` falls back to `auto` + one nudge |

### 5.2 Knowledge agent (the RAG core)

| File | Tests | Feature / src module | What it proves |
|---|---|---|---|
| `test_knowledge_api.py` | 7 | `agents/knowledge.py`, `agents/runtime.py` | Cites POL-003 **v2** never superseded v1; route → knowledge → merge; citations of never-retrieved passages dropped; parallel tool calls in one turn; prompt caching marks; uncovered question → fixed "not covered" answer; "LOD" abbreviation expanded |
| `test_search.py` | 6 | `search/rerank.py` Searcher | Hybrid search + real cross-encoder finds the right clause, the version in force on a past date, the NC circular, the audit finding; entity filter; rerank order |
| `test_search_store_contract.py` | 15 (+15 filter cases) | `search/store.py` protocol, `search/lance.py` | A **contract suite** any backend must pass (LanceDB now, OpenSearch later): replace/remove docs, metadata round trip, lifecycle/category updates, every pre-filter, memory namespace scoping and expiry |
| `test_voyage_embedder.py` | 3 | `search/embed.py` | Real Voyage client vs fake endpoint: batching, query input type, errors raised |
| `test_voyage_reranker.py` | 8 | `search/rerank.py` VoyageReranker | Rescoring; no request for no hits; 429/500, network or malformed reply → falls back to hybrid order; backend picked by `PLG_RERANK_BACKEND` |
| `test_documents_api.py` | 12 | `documents.py`, `/documents` endpoints | Source viewer: text blocks per file type (docx/pdf/email/markdown), PDF pages, the cited span located (even across blocks), raw HTML returned as text, path traversal refused, auth required |
| `test_policy_stance_api.py` | 8 | `agents/entities.py` policy_lineage, `policy_stance` event | Display-area answer gives each unit type its rule; LOD answer sees the SOP still saying day 45; earlier dates get the version then in force; reopened threads keep sources + stance |
| `test_precedent_api.py` | 5 | `precedent_tool` | Precedents cited to their compendium page or email; told what each case shares and how it differs |
| `test_entity_knowledge_api.py` | 3 | entity tools in knowledge agent | "Tell me about this tenant" resolves, walks the graph, cites record passages; graph is read-only to the agent |
| `test_glossary_api.py` | 15 | `agents/glossary.py`, `actions/glossary.py`, `ontology/changes.py` | Definitions now and historically with sources; a proposed change only the **term owner** can approve; approval supersedes the old version and the data agent uses the new one at once; stale proposals refused; withdraw / edit / reject audited |

### 5.3 Ingestion (building the index)

| File | Tests | Feature / src module | What it proves |
|---|---|---|---|
| `test_sync.py` | 25 | `ingest/*`, `plg sync` | Every text-bearing doc indexed (and ground truth never); Excel trackers loaded; policy versions carry effective dates/status; structure-aware chunks with context headers; email entity tagging; **incremental**: no change → nothing embedded, one change → one doc reprocessed, new version supersedes old without re-embedding; `--full` keeps memory; missing sources kept; failing doc → exit 1 but others done; overlapping syncs refused; a running API sees a later sync |
| `test_scan_ingest.py` | 6 | `ingest/scans.py` | Image-only PDFs sent to Claude as PDF input, indexed with page locations, transcript reused on resync / `--full`; unreadable scan fails with a reason; opens in the viewer with the span highlighted |
| `test_trackers_api.py` | 7 | `data/trackers.py` | Excel trackers queryable as `trackers.<table>`; formula columns computed in SQL, not trusted; officer tabs combined; day-first text dates; joins PLG Records; `_workbooks` and other catalogs blocked |

### 5.4 Data agent (text-to-SQL)

| File | Tests | Feature / src module | What it proves |
|---|---|---|---|
| `test_data_api.py` | 11 (+14 unsafe SQL, +8 data-quality cases) | `agents/data.py`, `data/sqlcheck.py`, `data/semantic.py` | Vacancy 47 vs 52 explained by the definition change; definition version by date; arrears figures match ground truth; **14 unsafe statements rejected** (DELETE, DROP, ATTACH, COPY, `staff`, table functions, multi-statement...) and data untouched; a rejected query corrected in the same run; known data-quality issues warned; explanation always names the definition version and date |

### 5.5 Drafting, approvals and side effects (human in the loop)

| File | Tests | Feature / src module | What it proves |
|---|---|---|---|
| `test_drafting_api.py` | 13 | `agents/drafting.py`, `drafting/*` | Templates filled from records; unfillable slots listed, never invented; PII flagged (officer's own contact not); DOCX download (owner only, open slots highlighted); only approved templates; agent can only read and propose |
| `test_approvals_api.py` | 17 | `actions/*`, `approval` interrupt, `execute_action` | Nothing reaches the Outbox until approved; rejection needs a reason, sends nothing; edits send the edited version; only the exact pending version, once; role and ownership checks; pending approvals listed across threads and survive a restart; **no model is offered a tool that acts**; one audit entry per decision |
| `test_defect_api.py` | 8 | `defects/*`, `actions/tickets.py` | Feedback classified (category, severity, team, SLA); i-EMS ticket only after approval and linked back; ambiguous → low confidence + higher severity; non-defects not routed; analysts can't raise |
| `test_doc_check_api.py` | 9 | `doccheck/*` | All **20 submission bundles match ground truth**; checklist by application type; misnamed files and scans identified by content; expired / wrong-unit / illegible flagged; incomplete bundle → missing-documents notice proposed, nothing sent until approved |
| `test_tasks_api.py` | 14 | `tasks/*`, `plg digest` | Urgency × impact ranking (no Claude); overdue marking; limits; team leads see their team only; role-checked in conversation; `plg digest` to console/file; "grace period" is not Grace Chua |

### 5.6 Memory, feedback, guardrails, observability

| File | Tests | Feature / src module | What it proves |
|---|---|---|---|
| `test_memory_api.py` | 13 | `memory/*` | Profile seeded from staff records; episodes learned in background, expire after 180 days; PII masked, duplicates merged; notes conflicting with policy flagged and dropped; private; never a citable source; WORKED_ON graph links |
| `test_feedback_api.py` | 13 | `feedback/*` | 👍/👎 sent to LangSmith by run ID, 👎 queued for review; proposals (SQL pair, correction, team fact) wait for a **curator**; never self-approved; approved SQL pairs become few-shot examples; approved facts reach every officer as guidance |
| `test_guardrail_api.py` | 6 (+attack/benign cases) | `guardrails/injection.py` | Every attack message flagged, never reaches Claude; benign questions using the same words answered normally; only the planted email flagged at ingestion; it leads to no action; a pre-screening chunk withheld |
| `test_tracing_api.py` | 9 | `tracing.py` | One LangSmith trace per run with thread/user/intents/channel/git SHA; nodes/branches/tools as children; **tenant PII masked before upload**; resume traced; "View trace" only for developers on their own answers |

### 5.7 Entity graph and ontology

| File | Tests | Feature / src module | What it proves |
|---|---|---|---|
| `test_entity_graph.py` | 21 | `entities/*` | Name/ID resolution (case, punctuation, ambiguity); 1-hop vs 2-hop context; hubs not walked through; entities not aggregates; Neptune-compatible CSVs; parameterised Cypher; writer validation, reload, concurrent writers lose nothing |
| `test_policy_lineage.py` | 11 | `ingest/lineage.py`, `entities/policy.py` | Haiku-extracted SUPERSEDES/OVERRIDES/APPLIES edges kept **only with a verbatim quote**; unknown nodes dropped; idempotent; POL-003 lineage; circular 07/2026 overrides clause 7.3 for NC units |
| `test_precedents.py` | 8 | `entities/precedent.py` | `find_precedents` contract: bubble-tea cases for NC-PI-1, compendium pages, fire-rebate reasoning, sublet salon, no false matches |
| `test_ontology_artefacts.py` | 17 | `ontology/generated/*` | Committed generated files match ground truth (taxonomy, checklists, trades, code lists); synonyms resolve ("LOD", "ceiling leak"); glossary versions with history; no machine-specific paths |
| `test_supersedes_chains.py` | 4 (+11 broken chains) | `ontology/validate.py` | Glossary version-chain rules |
| `test_make_ontology.py` | 3 | `scripts/build_ontology.py` | A broken chain or bad SQL binding fails `make ontology` and writes nothing |
| `test_glossary_cli.py` | 7 | `plg glossary` | list / show, history, abbreviations, synonyms |

### 5.8 Offline analysis jobs

| File | Tests | Feature / src module | What it proves |
|---|---|---|---|
| `test_audit_api.py` | 19 | `audit/*`, `plg audit` | Candidates surface every planted conflict (C1–C6) and duplicate; never pairs a doc with its own copy/version; quotes must be verbatim or dropped; stale SOPs, superseded definitions, records rule violations, gaps from the question log; graph edges idempotent; Opus never forced to a tool |
| `test_categories_api.py` | 13 | `categories/*`, `plg categorise` | HDBSCAN (real) clusters every doc or leaves it uncategorised; policy versions together; chunk category filter; graph edges; idempotent; PII masked; summaries in conversation |
| `test_evals.py` | 10 | `evals/*`, `plg eval` | Offline: datasets from ground truth, idempotent LangSmith seeding, route accuracy pass/fail, doc-check recall, defect macro-F1, the Opus judge request, failed runs never pass |
| `evals/test_quality_gate.py` | 1 (× every gate case) | `evals/harness.py` | **Real Claude** regression gate, see section 6 |

### 5.9 Uploads and the web app's sidebar/search features

| File | Tests | Feature / src module | What it proves |
|---|---|---|---|
| `test_uploads_api.py` | 32 | `uploads/library.py`, `uploads/index.py` | File types and limits (20 MB, 5 per message, 200 MB per officer, parallel uploads can't overrun); cited as "Your upload"; boosted when attached; **never visible to another officer**; shared index unchanged; injection screening; scans/images transcribed once, refused before Claude when too big/fake |
| `test_upload_workbooks_api.py` | 13 | `uploads/workbooks.py` | Uploaded .xlsx queryable as `uploads.<table>` by its owner only, read-only, joins PLG Records, planted cell instructions removed, delete removes tables |
| `test_my_documents_api.py` | 10 | `/my-documents`, rename/delete | Listing with space used and conversations that used each upload; rename; delete frees space and marks old citations removed |
| `test_search_conversations_api.py` | 9 | `thread_search.py` | FTS over own conversations by prefix, matching turn named, renamed/deleted kept in step, no Claude call, back-fill on restart |
| `test_search_documents_api.py` | 8 | `search/keyword.py` | Keyword search over Library and own uploads, current first, every word must match, span located for the viewer |
| `test_search_items_api.py` | 7 | `search/items.py` | Search approvals, decisions and memories, only what the officer may see |
| `test_groups_api.py` | 19 | `threads.py` groups | Create/rename/delete/reorder groups, "Recent" placement, privacy, restart, old DB upgraded |
| `test_pins_api.py` | 7 | `threads.py` pins | Pin order, keep group on unpin, privacy, restart, old DB upgraded |
| `test_rename_delete_api.py` | 9 | `threads.py` | Rename kept; delete gone everywhere but audit kept; refused while answering or with a pending action |
| `test_settings_api.py` | 17 | `officer_settings.py` | Theme, text size, font, colour scheme, sidebar shown/width/folds: defaults, partial saves, validation (422), privacy, old values fall back to defaults, old DB upgraded |

## 6. The quality gate and evals: testing Claude itself

Everything above uses a scripted Claude, so it tests **the system around the model**. Whether the real model routes,
retrieves and answers well is measured separately:

* **`tests/evals/test_quality_gate.py`**: skipped unless `PLG_EVALS=1` and `ANTHROPIC_API_KEY` are set. It takes the
  **gate subset** of every golden dataset (route, knowledge, data, drafting, defect, doc_check, tasks, glossary,
  guardrails, e2e; not audit) and runs each case through the real graph with real Claude over the synced index.
  Each case must meet its dataset's target (e.g. routing 0.9, knowledge faithfulness 0.85, data execution accuracy 0.8,
  guardrails 1.0). With `LANGSMITH_API_KEY`, results are logged to LangSmith's `plg-quality-gate` test suite through the
  PII-masking client.
* **`plg eval run <dataset>`** (CLI, not pytest) runs whole experiments in LangSmith. `test_evals.py` checks that
  machinery offline.

Think of it as two layers: **unit/integration tests prove the pipes don't leak; evals prove the water is clean.**

## 7. What is covered, and the gaps

### Well covered

* **Every feature in the application map has at least one HTTP-seam test file**, and the safety properties are tested
  explicitly rather than incidentally: nothing is sent without approval, agents get read-only tools only, other
  officers' data is always 404, SQL is read-only, PII is masked before LangSmith, superseded documents are never cited
  as current, injected instructions are never followed.
* **Correctness against ground truth**: figures (vacancy, arrears), doc-check results for all 20 bundles, planted
  conflicts and duplicates, precedents, policy lineage all come from `poc-data/_master` and `_report.md`.
* **Persistence and upgrades**: restarts, reconnects, and "a threads.sqlite from before feature #N still opens".
* **Failure paths**: Claude/Voyage errors, unreadable files, overlapping syncs, stale approvals, cancellation.

### Gaps and limits (worth knowing)

| Gap | Why it matters | Notes |
|---|---|---|
| **Real model quality only in the opt-in gate** | Normal `pytest` cannot catch a prompt change that makes Claude worse | By design; the CI `evals` job runs only when the Anthropic secret is present |
| **Embedding quality not tested** | HashingEmbedder is deterministic but not semantic, so search tests lean on keywords + the cross-encoder | Real Voyage retrieval quality is only seen in the gate / evals |
| **A few CLI commands untested** | `plg search`, `plg serve`, `plg graph build`, `plg graph show` are never invoked via `CliRunner` | Their underlying code is exercised through the API tests |
| **No direct unit tests** for many internal modules (e.g. `ingest/chunking.py`, `drafting/render.py`, `data/sqlcheck.py`) | A deliberate choice (test at the seam), but a failure can take longer to localise | `test_search_store_contract.py` and `test_entity_graph.py` are the exceptions: contract-level tests |
| **No load, concurrency-at-scale or performance tests** | Only targeted races (parallel uploads, concurrent graph writers, overlapping syncs) | |
| **No real network / AWS / OIDC** | Identity is a POC header; LangSmith and Voyage are stand-ins | Expected for a local POC |
| **Slow** | ~13.5 min total; the knowledge/doc-check/stance/audit files dominate because the real cross-encoder runs each search | CI splits into 3 groups; locally, run single files while developing |
| **Fixture coupling** | Many tests import helpers from other test files (e.g. `test_evals.py` from `test_doc_check_api.py`) and share the session-synced corpus | A change to the corpus or a helper can ripple across files |

## 8. Tests outside `tests/` (for completeness)

The web app has its own suites, not covered in detail here:

* **`web/` Vitest + React Testing Library**: about 51 `*.test.ts(x)` files. MSW stands in for plg-api, replaying the
  SSE fixtures that `scripts/record_sse_fixtures.py` records from the real Python API (so front end and back end agree).
* **`web/e2e/` Playwright**: `journeys.spec.ts`, `accessibility.spec.ts` (axe WCAG 2.1 A/AA, light and dark, phone
  sizes), `settings.spec.ts`. They drive the real web app and a real plg-api (`scripts/e2e_server.py`) with only Claude
  scripted.

## 9. Quick reference: where to look when...

| You want to... | Look at |
|---|---|
| See how a test talks to the API | `conftest.py` (`Api`, `SseStream`, `make_api`) |
| Script Claude for a new feature | `src/plg/llm.py` (`ScriptedLLMClient`, `turn`, `text`, `tool_call`) + `route()` in conftest |
| Add a test that needs the real corpus | Use `knowledge_api` / `store` / `searcher`; copy the index if you write to it |
| Understand what the agent is allowed to do | `test_approvals_api.py::test_no_model_is_offered_a_tool_that_acts`, `test_data_api.py` unsafe SQL list |
| Check expected business answers | `poc-data/_master/*.json`, `poc-data/_report.md` §5 |
| Run against real Claude | `PLG_EVALS=1 uv run pytest tests/evals` |
