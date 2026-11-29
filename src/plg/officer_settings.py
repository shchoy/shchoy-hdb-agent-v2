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
from typing import Literal

from pydantic import BaseModel, ConfigDict, ValidationError

ThemeChoice = Literal["light", "dark", "system"]


class OfficerSettings(BaseModel):
    """Everything an officer can set, each with the value they saved, else its default."""

    theme: ThemeChoice = "system"
    """Light or Dark; System follows the device's setting."""


class SettingsUpdate(BaseModel):
    """The settings to change. One left out (or null) keeps its saved value; an unknown one is refused."""

    model_config = ConfigDict(extra="forbid")

    theme: ThemeChoice | None = None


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
