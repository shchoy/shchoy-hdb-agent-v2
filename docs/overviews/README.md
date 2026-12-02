# Overview docs

Hand-written guides to the code, for people learning the codebase:

| Doc | Describes |
| --- | --- |
| `src-plg-overview/` (overview + architecture maps) | `src/plg/` |
| `tests-docs/tests-overview.md` | `tests/` |
| `plg-data-docs/` (data sources + data map) | the code that lays out and writes `.plg/` (list in `scripts/check_doc_drift.py`) |

Each doc says which commit it was written against: a `Documents commit: <hash> (<date>)` line under the
title of a Markdown file, and a `<meta name="documents-commit">` tag plus a footer in an HTML file. The PNGs are
pictures of the HTML maps and carry no stamp of their own; refresh them with their map.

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
