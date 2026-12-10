# Overview docs

Hand-written guides to the code, for people learning the codebase:

| Doc | Describes |
| --- | --- |
| `src-plg-overview/` (overview + architecture maps) | `src/plg/` |
| `tests-docs/tests-overview.md` | `tests/` |
| `plg-data-docs/` (data sources + data map) | the code that lays out and writes `.plg/` (list in `scripts/check_doc_drift.py`) |
| `ontology-docs/ontology-er.md` (Mermaid) and `ontology-er.html` (interactive) | `ontology/plg.yaml` |
| `ontology-docs/ontology-card-map.html` (+ PDF) | `ontology/`, `src/plg/ontology/`, `scripts/build_ontology.py` |
| `web-docs/web-overview.md` + `web-architecture-map.html` (interactive) | `web/` (its tests excluded) |
| `web-docs/web-tests-overview.md` | the web tests: `web/src/**/*.test.ts(x)`, `web/src/test/`, `web/e2e/`, their configs, `scripts/e2e_server.py`, `scripts/record_sse_fixtures.py` |

Each doc says which commit it was written against: a `Documents commit: <hash> (<date>)` line under the
title of a Markdown file, and a `<meta name="documents-commit">` tag plus a footer in an HTML file. The PNGs and the
PDF are pictures of the HTML maps and carry no stamp of their own; refresh them with their map.

## Check for drift

```sh
uv run python scripts/check_doc_drift.py
```

For each doc it runs `git diff --stat <stamp>..HEAD -- <the code it describes>`. `OK` means nothing changed
since; `DRIFT` lists the changed files and the script exits 1 (2 if a doc has no stamp, isn't mapped, or names a
commit your clone doesn't have, e.g. a shallow clone).

## Refresh a stamp

After bringing a doc up to date with the code, stamp it with the current commit:

```sh
uv run python scripts/check_doc_drift.py --stamp docs/overviews/tests-docs/tests-overview.md
```

`--commit <hash>` stamps with another commit. A new doc needs an entry in `MAPPING` in the script.

## Refresh the ontology diagrams

After editing `ontology/plg.yaml`:

```sh
uv run gen-erdiagram ontology/plg.yaml   # paste below the stamp in ontology-er.md
uv run python scripts/ontology_er_data.py # rewrites the data inside ontology-er.html
uv run python scripts/check_doc_drift.py --stamp docs/overviews/ontology-docs/ontology-er.md docs/overviews/ontology-docs/ontology-er.html
```

The interactive diagram's layout is hand-placed (`POS` in the page); a new class shows in a "Not placed yet" lane
until it is given a position.
