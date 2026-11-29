"""Officer settings (#123): GET /settings and PATCH /settings save the signed-in officer's own app settings (the
Light / Dark / System theme so far) in plg-api, so they follow the officer to any browser. A save names only the
settings it changes; the rest keep their saved values. Another officer's settings are never read or written."""

from __future__ import annotations

import sqlite3
from collections.abc import Callable
from contextlib import closing
from pathlib import Path
from typing import Any

from tests.conftest import USER, Api
from tests.test_rename_delete_api import OTHER


def settings(api: Api, headers: dict[str, str] = USER) -> Any:
    response = api.client.get("/settings", headers=headers)
    assert response.status_code == 200
    return response.json()


def save(api: Api, changes: dict[str, object], headers: dict[str, str] = USER) -> Any:
    return api.client.patch("/settings", json=changes, headers=headers)


def test_an_officer_starts_from_the_defaults_and_a_save_is_kept(make_api: Callable[..., Api], tmp_path: Path) -> None:
    db = tmp_path / "settings.sqlite"
    first = make_api(threads_db=db)
    assert settings(first) == {"theme": "system"}

    response = save(first, {"theme": "dark"})

    assert response.status_code == 200
    assert response.json() == {"theme": "dark"}
    assert settings(first) == {"theme": "dark"}
    first.client.__exit__(None, None, None)
    assert settings(make_api(threads_db=db)) == {"theme": "dark"}


def test_a_save_changes_only_the_settings_it_names_and_the_last_save_wins(api: Api) -> None:
    """Each setting is saved on its own: a save that leaves one out (or sends null) keeps its saved value, so two
    browsers changing different settings don't overwrite each other."""
    save(api, {"theme": "dark"})

    assert save(api, {}).json() == {"theme": "dark"}
    assert save(api, {"theme": None}).json() == {"theme": "dark"}
    assert settings(api) == {"theme": "dark"}

    save(api, {"theme": "light"})
    save(api, {"theme": "system"})
    assert settings(api) == {"theme": "system"}


def test_officers_never_read_or_write_each_others_settings(api: Api) -> None:
    save(api, {"theme": "dark"})
    assert settings(api, OTHER) == {"theme": "system"}

    save(api, {"theme": "light"}, OTHER)

    assert settings(api) == {"theme": "dark"}
    assert settings(api, OTHER) == {"theme": "light"}
    assert api.client.get("/settings").status_code == 401
    assert api.client.patch("/settings", json={"theme": "dark"}).status_code == 401


def test_an_unknown_setting_or_value_is_refused(api: Api) -> None:
    save(api, {"theme": "dark"})

    assert save(api, {"theme": "blue"}).status_code == 422
    assert save(api, {"font": "large"}).status_code == 422
    assert settings(api) == {"theme": "dark"}


def test_a_threads_db_from_before_settings_is_upgraded(make_api: Callable[..., Api], tmp_path: Path) -> None:
    """A threads.sqlite written before #123 (no settings table) opens with the defaults; its conversations stay."""
    db = tmp_path / "pre123.sqlite"
    with closing(sqlite3.connect(db)) as conn, conn:
        conn.execute(
            "CREATE TABLE plg_threads (thread_id TEXT PRIMARY KEY, staff_id TEXT NOT NULL, title TEXT, "
            "updated_at TEXT NOT NULL, group_id TEXT, pinned INTEGER)"
        )
        conn.execute("INSERT INTO plg_threads VALUES ('t1', 'S05', 'Old', '2026-11-01T00:00:00+00:00', NULL, NULL)")

    api = make_api(threads_db=db)

    assert settings(api) == {"theme": "system"}
    assert save(api, {"theme": "dark"}).json() == {"theme": "dark"}
    assert [t["thread_id"] for t in api.client.get("/threads", headers=USER).json()] == ["t1"]
