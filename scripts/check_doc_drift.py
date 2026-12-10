"""Check whether the overview docs in docs/overviews/ have drifted from the code they describe.

Each doc carries the commit it was written against:

- Markdown: a line ``Documents commit: <short-hash> (<YYYY-MM-DD>)``
- HTML: ``<meta name="documents-commit" content="<hash>">`` plus a visible footer
  ``<footer data-documents-commit>...</footer>``

For every doc the checker runs ``git diff --stat <hash>..HEAD -- <paths the doc covers>``
and reports any doc whose code has changed since. Exit code: 0 no drift, 1 drift, 2 a doc
is unstamped, unmapped or names a commit git doesn't know.

    uv run python scripts/check_doc_drift.py            # check every doc
    uv run python scripts/check_doc_drift.py --stamp docs/overviews/tests-docs/tests-overview.md
                                                        # after updating a doc: stamp it with HEAD
"""

from __future__ import annotations

import argparse
import re
import subprocess
import sys
from pathlib import Path

REPO = Path(__file__).resolve().parent.parent
DOCS_DIR = Path("docs/overviews")

SRC_PLG = ["src/plg"]
TESTS = ["tests"]
# The code that lays out and writes the .plg/ working-data folder.
PLG_DATA = [
    "src/plg/config.py",
    "src/plg/ingest",
    "src/plg/search",
    "src/plg/entities",
    "src/plg/data/trackers.py",
    "src/plg/threads.py",
    "src/plg/thread_search.py",
    "src/plg/officer_settings.py",
    "src/plg/memory/store.py",
    "src/plg/actions/outbox.py",
    "src/plg/actions/audit.py",
    "src/plg/defects/tickets.py",
    "src/plg/feedback/model.py",
    "src/plg/uploads",
    "src/plg/categories/model.py",
    "src/plg/audit/model.py",
    "src/plg/audit/questions.py",
    "src/plg/ontology/changes.py",
]

# The ER diagrams show only the LinkML model; the card map shows the whole ontology pipeline.
ONTOLOGY_MODEL = ["ontology/plg.yaml"]
ONTOLOGY = ["ontology", "src/plg/ontology", "scripts/build_ontology.py"]
# The data docs also explain what the knowledge agent reads and who reads each ontology file.
PLG_DATA_DOCS = [
    *PLG_DATA,
    "src/plg/agents/knowledge.py",
    "src/plg/agents/entities.py",
    "src/plg/agents/glossary.py",
    *ONTOLOGY,
]

# The web app minus its tests; the web tests doc covers the tests and what they run against.
WEB_TEST_FILES = [":(glob)web/src/**/*.test.ts", ":(glob)web/src/**/*.test.tsx"]
WEB = [
    "web",
    ":(exclude)web/src/test",
    ":(exclude)web/e2e",
    *(":(exclude," + p[2:] for p in WEB_TEST_FILES),
]
WEB_TESTS = [
    *WEB_TEST_FILES,
    "web/src/test",
    "web/e2e",
    "web/vitest.config.mts",
    "web/playwright.config.ts",
    "scripts/e2e_server.py",
    "scripts/record_sse_fixtures.py",
]

# Doc (relative to DOCS_DIR) -> the repo paths it describes.
MAPPING: dict[str, list[str]] = {
    "src-plg-overview/src-plg-overview.md": SRC_PLG,
    "src-plg-overview/architecture-map.html": SRC_PLG,
    "src-plg-overview/super-librarian-architecture-map.html": SRC_PLG,
    "tests-docs/tests-overview.md": TESTS,
    "plg-data-docs/plg-data-sources.md": PLG_DATA_DOCS,
    "plg-data-docs/plg-data-map.html": PLG_DATA_DOCS,
    "plg-data-docs/plg-data-map-download.html": PLG_DATA_DOCS,
    "ontology-docs/ontology-er.md": ONTOLOGY_MODEL,
    "ontology-docs/ontology-er.html": ONTOLOGY_MODEL,
    "ontology-docs/ontology-card-map.html": ONTOLOGY,
    "web-docs/web-overview.md": WEB,
    "web-docs/web-architecture-map.html": WEB,
    "web-docs/web-tests-overview.md": WEB_TESTS,
}

MD_STAMP = re.compile(
    r"^Documents commit: ([0-9a-f]{7,40}) \((\d{4}-\d{2}-\d{2})\)$", re.MULTILINE
)
HTML_META = re.compile(r'<meta name="documents-commit" content="([0-9a-f]{7,40})">')
HTML_FOOTER = re.compile(r"<footer data-documents-commit[^>]*>.*?</footer>", re.DOTALL)
FOOTER_STYLE = "margin:24px 16px;color:var(--muted,#5b6676);font-size:12px"


class DocError(Exception):
    pass


def git(*args: str) -> str:
    done = subprocess.run(
        ["git", *args], cwd=REPO, capture_output=True, text=True, check=False
    )
    if done.returncode != 0:
        raise DocError(done.stderr.strip() or f"git {' '.join(args)} failed")
    return done.stdout


def read_stamp(path: Path) -> str:
    text = path.read_text(encoding="utf-8")
    match = (MD_STAMP if path.suffix == ".md" else HTML_META).search(text)
    if match is None:
        raise DocError("no Documents commit stamp")
    return match.group(1)


def write_stamp(path: Path, commit: str) -> None:
    short = git("rev-parse", "--short", commit).strip()
    date = git("show", "-s", "--format=%cs", commit).strip()
    text = path.read_text(encoding="utf-8")
    if path.suffix == ".md":
        line = f"Documents commit: {short} ({date})"
        if MD_STAMP.search(text):
            text = MD_STAMP.sub(line, text, count=1)
        elif text.startswith("# "):  # below the first heading
            title, _, rest = text.partition("\n")
            text = f"{title}\n\n{line}\n{rest}"
        else:
            text = f"{line}\n\n{text}"
    else:
        meta = f'<meta name="documents-commit" content="{short}">'
        footer = (
            f'<footer data-documents-commit style="{FOOTER_STYLE}">'
            f"Documents commit: <code>{short}</code> ({date})</footer>"
        )
        if HTML_META.search(text):
            text = HTML_META.sub(meta, text, count=1)
        else:
            text = re.sub(r"(<title>.*?</title>\n?)", rf"\g<1>{meta}\n", text, count=1)
        if HTML_FOOTER.search(text):
            text = HTML_FOOTER.sub(footer, text, count=1)
        elif "</body>" in text:
            text = text.replace("</body>", f"{footer}\n</body>", 1)
        elif (
            "<script>" in text
        ):  # an Artifact fragment: put it before the page's script
            text = re.sub(r"(<script>)", rf"{footer}\n\g<1>", text, count=1)
        else:
            text = text.rstrip("\n") + f"\n{footer}\n"
        if not HTML_META.search(text) or not HTML_FOOTER.search(text):
            raise DocError("couldn't place the stamp")
    path.write_text(text, encoding="utf-8")
    print(f"Stamped {path.relative_to(REPO)} with {short} ({date})")


def check() -> int:
    errors = drifted = 0
    found = {
        p.relative_to(REPO / DOCS_DIR).as_posix()
        for p in (REPO / DOCS_DIR).rglob("*")
        if p.suffix in {".md", ".html"}
    }
    for doc in sorted(found - MAPPING.keys() - {"README.md"}):
        print(f"ERROR  {DOCS_DIR / doc}: not in MAPPING (add the code paths it covers)")
        errors += 1
    for doc, paths in MAPPING.items():
        path = REPO / DOCS_DIR / doc
        try:
            if not path.exists():
                raise DocError("missing (remove it from MAPPING or restore it)")
            commit = read_stamp(path)
            git("cat-file", "-e", f"{commit}^{{commit}}")
            stat = git("diff", "--stat", f"{commit}..HEAD", "--", *paths)
        except DocError as e:
            print(f"ERROR  {DOCS_DIR / doc}: {e}")
            errors += 1
            continue
        if stat.strip():
            drifted += 1
            print(f"DRIFT  {DOCS_DIR / doc} (stamped {commit})")
            print(
                "".join(f"         {line}\n" for line in stat.rstrip().splitlines()),
                end="",
            )
        else:
            print(f"OK     {DOCS_DIR / doc} (stamped {commit})")
    if errors:
        return 2
    if drifted:
        print(
            f"\n{drifted} doc(s) describe code that has changed. Update them, then re-stamp with --stamp."
        )
        return 1
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter
    )
    parser.add_argument(
        "--stamp",
        nargs="+",
        metavar="DOC",
        help="stamp these docs with --commit and exit",
    )
    parser.add_argument(
        "--commit", default="HEAD", help="commit to stamp with (default HEAD)"
    )
    args = parser.parse_args()
    if args.stamp:
        try:
            for doc in args.stamp:
                write_stamp(Path(doc).resolve(), args.commit)
        except DocError as e:
            print(f"ERROR  {e}")
            return 2
        return 0
    return check()


if __name__ == "__main__":
    sys.exit(main())
