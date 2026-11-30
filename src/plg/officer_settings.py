"""An officer's own app settings (#123), saved per staff ID so they follow the officer to any browser.

One row per officer and setting (in threads.sqlite, beside thread ownership): a save writes only the settings it
names, so two browsers changing different settings never overwrite each other; for the same setting the last save
wins. Every later setting joins OfficerSettings (with its default) and SettingsUpdate.
"""

from __future__ import annotations

import json
import sqlite3
from collections.abc import Iterator
from contextlib import closing, contextmanager
from datetime import UTC, datetime
from pathlib import Path
from typing import Annotated, Literal, TypeVar

from pydantic import AfterValidator, BaseModel, ConfigDict, Field, StringConstraints, ValidationError

ThemeChoice = Literal["light", "dark", "system"]

CHAT_TEXT_SIZES = (87.5, 100.0, 112.5, 125.0, 150.0)
"""The Ask conversation's text sizes (#124), in % of the normal size: Smaller / Larger step through them."""


def _offered_size(size: float) -> float:
    if size not in CHAT_TEXT_SIZES:
        raise ValueError(f"must be one of {', '.join(f'{s:g}' for s in CHAT_TEXT_SIZES)}")
    return size


ChatTextSize = Annotated[
    float, AfterValidator(_offered_size), Field(json_schema_extra={"enum": list(CHAT_TEXT_SIZES)})
]

ChatFont = Literal["hanken", "system", "serif", "rounded", "mono"]
"""The Ask conversation's font (#124): Hanken Grotesk (the app's own), else one of the device's system font stacks."""

ColorScheme = Literal["orange", "teal", "blue", "violet", "graphite"]
"""The app's colour scheme (#125): its primary colour on every screen, in Light and Dark alike (not the theme)."""

SidebarChoice = Literal["shown", "hidden"]
"""The sidebar on a desktop (#126): hidden gives the screen the full width; below a tablet width it is a drawer either way."""

SIDEBAR_WIDTH_MIN = 14.0
SIDEBAR_WIDTH_MAX = 28.0
SIDEBAR_WIDTH_DEFAULT = 17.0
"""The sidebar's width on a desktop (#127), in rem: dragged (or stepped by keyboard) between the limits, in quarter rems."""


def _quarter_rem(width: float) -> float:
    if width * 4 != int(width * 4):
        raise ValueError("must be a whole number of quarter rems")
    return width


SidebarWidth = Annotated[
    float,
    Field(strict=True, ge=SIDEBAR_WIDTH_MIN, le=SIDEBAR_WIDTH_MAX, allow_inf_nan=False),
    AfterValidator(_quarter_rem),
]

SidebarSection = Literal["workspace", "pinned", "groups", "recent"]
"""The sidebar's sections that fold from their headings: Workspace (#129: Approvals, Tasks, Document check, Library and
Memory), Pinned, Groups and Recent conversations (#128)."""

FOLDED_GROUPS_MAX = 50
"""The most conversation groups kept folded (#128): the settings' copy in the browser's cookie must fit in 4 KB."""

GroupId = Annotated[str, StringConstraints(pattern=r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$")]
"""A conversation group's ID, as ThreadStore.create_group makes it (a UUID)."""

_Fold = TypeVar("_Fold")


def _named_once(folds: list[_Fold]) -> list[_Fold]:
    if len(set(folds)) != len(folds):
        raise ValueError("must name each one once")
    return folds


FoldedSections = Annotated[list[SidebarSection], AfterValidator(_named_once)]
FoldedGroups = Annotated[list[GroupId], Field(max_length=FOLDED_GROUPS_MAX), AfterValidator(_named_once)]


class OfficerSettings(BaseModel):
    """Everything an officer can set, each with the value they saved, else its default."""

    theme: ThemeChoice = "system"
    """Light or Dark; System follows the device's setting."""
    chat_text_size: ChatTextSize = 100.0
    """The Ask conversation's text size (#124), in % of the normal size; the rest of the app keeps its own."""
    chat_font: ChatFont = "hanken"
    """The Ask conversation's font (#124); code and SQL stay monospace."""
    color_scheme: ColorScheme = "orange"
    """The colour of buttons, links, focus and the current item (#125); red, green and amber keep their meaning."""
    sidebar: SidebarChoice = "shown"
    """The sidebar on a desktop (#126), shown beside the screen or hidden (Show menu brings it back)."""
    sidebar_width: SidebarWidth = SIDEBAR_WIDTH_DEFAULT
    """The sidebar's width on a desktop (#127), in rem, set by dragging its edge; kept while it is hidden."""
    folded_sections: FoldedSections = []
    """The sidebar's sections folded (#128), so only their headings show; the others are unfolded."""
    folded_groups: FoldedGroups = []
    """The conversation groups folded (#128), by group ID; a deleted group is dropped from them by the sidebar."""


class SettingsUpdate(BaseModel):
    """The settings to change. One left out (or null) keeps its saved value; an unknown one is refused."""

    model_config = ConfigDict(extra="forbid")

    theme: ThemeChoice | None = None
    chat_text_size: ChatTextSize | None = None
    chat_font: ChatFont | None = None
    color_scheme: ColorScheme | None = None
    sidebar: SidebarChoice | None = None
    sidebar_width: SidebarWidth | None = None
    folded_sections: FoldedSections | None = None
    folded_groups: FoldedGroups | None = None


class SettingsStore:
    """Officers' settings in SQLite (`plg_settings`, created in an existing file on open)."""

    def __init__(self, path: Path) -> None:
        path.parent.mkdir(parents=True, exist_ok=True)
        self.path = path
        with self._db() as db:
            db.execute(
                "CREATE TABLE IF NOT EXISTS plg_settings (staff_id TEXT NOT NULL, name TEXT NOT NULL, "
                "value TEXT NOT NULL, updated_at TEXT NOT NULL, PRIMARY KEY (staff_id, name))"
            )

    @contextmanager
    def _db(self) -> Iterator[sqlite3.Connection]:
        with closing(sqlite3.connect(self.path, timeout=30)) as db, db:
            yield db

    def get(self, staff_id: str) -> OfficerSettings:
        with self._db() as db:
            return _read(db, staff_id)

    def update(self, staff_id: str, changes: SettingsUpdate) -> OfficerSettings:
        """Save the settings `changes` names (the others are untouched); the officer's settings after it."""
        now = datetime.now(UTC).isoformat()
        with self._db() as db:
            db.executemany(
                "INSERT INTO plg_settings (staff_id, name, value, updated_at) VALUES (?, ?, ?, ?) "
                "ON CONFLICT (staff_id, name) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
                [(staff_id, name, json.dumps(value), now) for name, value in changes.model_dump(exclude_none=True).items()],
            )
            return _read(db, staff_id)


def _read(db: sqlite3.Connection, staff_id: str) -> OfficerSettings:
    saved: dict[str, object] = {}
    for name, value in db.execute("SELECT name, value FROM plg_settings WHERE staff_id = ?", (staff_id,)):
        if name not in OfficerSettings.model_fields:
            continue  # a setting no longer offered
        try:
            saved[name] = getattr(OfficerSettings.model_validate({name: json.loads(value)}), name)
        except (ValidationError, ValueError):
            continue  # a value no longer offered: the default again
    return OfficerSettings.model_validate(saved)
