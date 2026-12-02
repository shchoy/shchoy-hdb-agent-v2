"""Refresh the data inside docs/overviews/ontology-docs/ontology-er.html from ontology/plg.yaml.

The diagram's layout (where each class sits) is hand-placed in the HTML; its classes, attributes and relations come
from the JSON block this script rewrites. A class added to the YAML shows up in a "Not placed yet" lane until it is
given a position in POS. Run it after editing ontology/plg.yaml, then re-stamp the page:

    uv run python scripts/ontology_er_data.py
    uv run python scripts/check_doc_drift.py --stamp docs/overviews/ontology-docs/ontology-er.html
"""

from __future__ import annotations

import json
import re
from pathlib import Path
from typing import Any

import yaml  # type: ignore[import-untyped]

REPO = Path(__file__).resolve().parent.parent
SCHEMA = REPO / "ontology" / "plg.yaml"
PAGE = REPO / "docs" / "overviews" / "ontology-docs" / "ontology-er.html"
BLOCK = re.compile(
    r'(<script type="application/json" id="schema">\n).*?(\n</script>)', re.DOTALL
)


def schema_data(schema: dict[str, Any]) -> dict[str, Any]:
    classes_in, slots_in = schema["classes"], schema["slots"]

    def chain(name: str | None) -> list[str]:
        out = []
        while name:
            out.append(name)
            name = classes_in[name].get("is_a")
        return out

    def slot(cls: str, name: str) -> dict[str, Any]:
        merged = dict(slots_in.get(name) or {})
        for ancestor in reversed(chain(cls)):
            merged.update(
                (classes_in[ancestor].get("slot_usage") or {}).get(name) or {}
            )
        return merged

    classes: dict[str, Any] = {}
    rels: list[dict[str, Any]] = []
    for cls, spec in classes_in.items():
        attrs: list[dict[str, Any]] = []
        for ancestor in reversed(chain(cls)):
            for name in classes_in[ancestor].get("slots") or []:
                if any(a["name"] == name for a in attrs):
                    continue
                s = slot(cls, name)
                ann = s.get("annotations") or {}
                rng = s.get("range", "string")
                own = ancestor == cls
                if "edge" in ann or rng in classes_in:
                    if own:
                        rels.append(
                            {
                                "src": cls,
                                "slot": name,
                                "type": ann.get("edge"),
                                "dst": rng,
                                "req": bool(s.get("required")),
                                "multi": bool(s.get("multivalued")),
                                "extracted": bool(ann.get("extracted")),
                                "desc": (s.get("description") or "").strip(),
                            }
                        )
                    elif "edge" in ann:
                        attrs.append(
                            {
                                "name": name,
                                "range": rng,
                                "edge": ann["edge"],
                                "inherited_from": ancestor,
                            }
                        )
                    continue
                attrs.append(
                    {
                        "name": name,
                        "range": rng,
                        "req": bool(s.get("required")),
                        "multi": bool(s.get("multivalued")),
                        "vocab": ann.get("vocabulary"),
                        "from_": None if own else ancestor,
                        "desc": (s.get("description") or "").strip(),
                        "ident": bool(s.get("identifier")),
                    }
                )
        classes[cls] = {
            "is_a": spec.get("is_a"),
            "abstract": bool(spec.get("abstract")),
            "node": bool((spec.get("annotations") or {}).get("node")),
            "desc": (spec.get("description") or "").strip(),
            "attrs": attrs,
        }
    enums = {name: list(e["permissible_values"]) for name, e in schema["enums"].items()}
    return {"classes": classes, "rels": rels, "enums": enums}


def main() -> None:
    data = schema_data(yaml.safe_load(SCHEMA.read_text(encoding="utf-8")))
    payload = json.dumps(data, separators=(",", ":")).replace("</", "<\\/")
    page = PAGE.read_text(encoding="utf-8")
    if not BLOCK.search(page):
        raise SystemExit(f"No schema block in {PAGE}")
    PAGE.write_text(
        BLOCK.sub(lambda m: m.group(1) + payload + m.group(2), page, count=1),
        encoding="utf-8",
    )
    print(
        f"Wrote {len(data['classes'])} classes and {len(data['rels'])} relations into {PAGE.relative_to(REPO)}"
    )


if __name__ == "__main__":
    main()
