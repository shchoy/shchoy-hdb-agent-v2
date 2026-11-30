"""Officer settings (#123): GET /settings and PATCH /settings save the signed-in officer's own app settings (the
Light / Dark / System theme; the Ask conversation's text size and font, #124; the colour scheme, #125; the sidebar
shown or hidden, #126; its width, #127; the sidebar's sections and groups folded, #128, Workspace among them, #129)
in plg-api, so they follow the officer to any browser. A save names only the settings it changes; the rest keep their
saved values. Another officer's settings are never read or written."""

from __future__ import annotations

import sqlite3
from collections.abc import Callable
from contextlib import closing
from pathlib import Path
from typing import Any

from tests.conftest import USER, Api
from tests.test_rename_delete_api import OTHER


DEFAULTS = {
    "theme": "system",
    "chat_text_size": 100,
    "chat_font": "hanken",
    "color_scheme": "orange",
    "sidebar": "shown",
    "sidebar_width": 17,
    "folded_sections": [],
    "folded_groups": [],
}


def settings(api: Api, headers: dict[str, str] = USER) -> Any:
    response = api.client.get("/settings", headers=headers)
    assert response.status_code == 200
    return response.json()


def save(api: Api, changes: dict[str, object], headers: dict[str, str] = USER) -> Any:
    return api.client.patch("/settings", json=changes, headers=headers)


def test_an_officer_starts_from_the_defaults_and_a_save_is_kept(make_api: Callable[..., Api], tmp_path: Path) -> None:
    db = tmp_path / "settings.sqlite"
    first = make_api(threads_db=db)
    assert settings(first) == DEFAULTS

    response = save(first, {"theme": "dark"})

    assert response.status_code == 200
    assert response.json() == {**DEFAULTS, "theme": "dark"}
    assert settings(first) == {**DEFAULTS, "theme": "dark"}
    first.client.__exit__(None, None, None)
    assert settings(make_api(threads_db=db)) == {**DEFAULTS, "theme": "dark"}


def test_a_save_changes_only_the_settings_it_names_and_the_last_save_wins(api: Api) -> None:
    """Each setting is saved on its own: a save that leaves one out (or sends null) keeps its saved value, so two
    browsers changing different settings don't overwrite each other."""
    save(api, {"theme": "dark"})

    assert save(api, {}).json() == {**DEFAULTS, "theme": "dark"}
    assert save(api, {"theme": None}).json() == {**DEFAULTS, "theme": "dark"}
    assert settings(api) == {**DEFAULTS, "theme": "dark"}

    save(api, {"theme": "light"})
    save(api, {"theme": "system"})
    assert settings(api) == DEFAULTS


def test_officers_never_read_or_write_each_others_settings(api: Api) -> None:
    save(api, {"theme": "dark"})
    assert settings(api, OTHER) == DEFAULTS

    save(api, {"theme": "light"}, OTHER)

    assert settings(api) == {**DEFAULTS, "theme": "dark"}
    assert settings(api, OTHER) == {**DEFAULTS, "theme": "light"}
    assert api.client.get("/settings").status_code == 401
    assert api.client.patch("/settings", json={"theme": "dark"}).status_code == 401


def test_an_unknown_setting_or_value_is_refused(api: Api) -> None:
    save(api, {"theme": "dark"})

    assert save(api, {"theme": "blue"}).status_code == 422
    assert save(api, {"font": "large"}).status_code == 422
    assert settings(api) == {**DEFAULTS, "theme": "dark"}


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

    assert settings(api) == DEFAULTS
    assert save(api, {"theme": "dark"}).json() == {**DEFAULTS, "theme": "dark"}
    assert [t["thread_id"] for t in api.client.get("/threads", headers=USER).json()] == ["t1"]


def test_the_chat_text_size_steps_and_font_are_saved_with_the_theme(make_api: Callable[..., Api], tmp_path: Path) -> None:
    """#124: the Ask conversation's text size is one of the steps 87.5 / 100 / 112.5 / 125 / 150 (% of normal) and
    its font one of five; each is saved on its own, beside the theme, and kept across a restart."""
    db = tmp_path / "settings.sqlite"
    first = make_api(threads_db=db)
    save(first, {"theme": "dark"})

    for size in (87.5, 112.5, 125, 150, 100):
        assert save(first, {"chat_text_size": size}).json() == {**DEFAULTS, "theme": "dark", "chat_text_size": size}
    for font in ("system", "serif", "rounded", "mono", "hanken"):
        assert save(first, {"chat_font": font}).json()["chat_font"] == font

    save(first, {"chat_text_size": 112.5, "chat_font": "serif"})
    assert save(first, {"theme": "light"}).json() == {**DEFAULTS, "theme": "light", "chat_text_size": 112.5, "chat_font": "serif"}
    first.client.__exit__(None, None, None)
    assert settings(make_api(threads_db=db)) == {**DEFAULTS, "theme": "light", "chat_text_size": 112.5, "chat_font": "serif"}


def test_a_chat_text_size_between_the_steps_or_an_unknown_font_is_refused(api: Api) -> None:
    save(api, {"chat_text_size": 125, "chat_font": "rounded"})

    for size in (90, 0, 200, 112, "large"):
        assert save(api, {"chat_text_size": size}).status_code == 422
    assert save(api, {"chat_font": "comic-sans"}).status_code == 422
    assert settings(api) == {**DEFAULTS, "chat_text_size": 125, "chat_font": "rounded"}


def test_a_saved_value_no_longer_offered_falls_back_to_its_default(make_api: Callable[..., Api], tmp_path: Path) -> None:
    """A size or font dropped from a later release reads as the default; the officer's other settings stand."""
    db = tmp_path / "settings.sqlite"
    api = make_api(threads_db=db)
    save(api, {"theme": "dark", "chat_text_size": 150, "chat_font": "serif"})
    with closing(sqlite3.connect(db)) as conn, conn:
        conn.execute("UPDATE plg_settings SET value = '175' WHERE name = 'chat_text_size'")
        conn.execute("UPDATE plg_settings SET value = '\"fancy\"' WHERE name = 'chat_font'")

    assert settings(api) == {**DEFAULTS, "theme": "dark"}


def test_the_colour_scheme_is_orange_until_the_officer_picks_another_and_is_kept_beside_the_theme(
    make_api: Callable[..., Api], tmp_path: Path
) -> None:
    """#125: five colour schemes, Orange the default; each is saved on its own (Light / Dark stays as it was) and
    kept across a restart."""
    db = tmp_path / "settings.sqlite"
    first = make_api(threads_db=db)
    assert settings(first)["color_scheme"] == "orange"
    save(first, {"theme": "dark"})

    for scheme in ("teal", "blue", "violet", "graphite", "orange", "violet"):
        assert save(first, {"color_scheme": scheme}).json() == {**DEFAULTS, "theme": "dark", "color_scheme": scheme}

    first.client.__exit__(None, None, None)
    assert settings(make_api(threads_db=db)) == {**DEFAULTS, "theme": "dark", "color_scheme": "violet"}


def test_an_unknown_colour_scheme_is_refused_and_one_no_longer_offered_reads_as_orange(
    make_api: Callable[..., Api], tmp_path: Path
) -> None:
    db = tmp_path / "settings.sqlite"
    api = make_api(threads_db=db)
    save(api, {"color_scheme": "graphite"})

    for scheme in ("dark", "red", "Teal", "", 3):
        assert save(api, {"color_scheme": scheme}).status_code == 422
    assert settings(api)["color_scheme"] == "graphite"

    with closing(sqlite3.connect(db)) as conn, conn:
        conn.execute("UPDATE plg_settings SET value = '\"sepia\"' WHERE name = 'color_scheme'")
    assert settings(api) == DEFAULTS


def test_the_sidebar_is_shown_until_the_officer_hides_it_and_stays_hidden_after_a_restart(
    make_api: Callable[..., Api], tmp_path: Path
) -> None:
    """#126: on a desktop the officer can hide the sidebar; the choice is saved on its own, beside the others."""
    db = tmp_path / "settings.sqlite"
    first = make_api(threads_db=db)
    assert settings(first)["sidebar"] == "shown"
    save(first, {"theme": "dark", "color_scheme": "blue"})

    assert save(first, {"sidebar": "hidden"}).json() == {**DEFAULTS, "theme": "dark", "color_scheme": "blue", "sidebar": "hidden"}
    assert settings(first, OTHER)["sidebar"] == "shown"

    first.client.__exit__(None, None, None)
    again = make_api(threads_db=db)
    assert settings(again) == {**DEFAULTS, "theme": "dark", "color_scheme": "blue", "sidebar": "hidden"}
    assert save(again, {"sidebar": "shown"}).json() == {**DEFAULTS, "theme": "dark", "color_scheme": "blue"}


def test_an_unknown_sidebar_choice_is_refused_and_one_no_longer_offered_reads_as_shown(
    make_api: Callable[..., Api], tmp_path: Path
) -> None:
    db = tmp_path / "settings.sqlite"
    api = make_api(threads_db=db)
    save(api, {"sidebar": "hidden"})

    for choice in ("collapsed", "Hidden", True, 0, ""):
        assert save(api, {"sidebar": choice}).status_code == 422
    assert settings(api)["sidebar"] == "hidden"

    with closing(sqlite3.connect(db)) as conn, conn:
        conn.execute("UPDATE plg_settings SET value = '\"rail\"' WHERE name = 'sidebar'")
    assert settings(api) == DEFAULTS


def test_the_sidebar_is_17rem_wide_until_the_officer_drags_it_and_the_width_stays_after_a_restart(
    make_api: Callable[..., Api], tmp_path: Path
) -> None:
    """#127: the officer drags the sidebar's edge between 14rem and 28rem; the width is saved on its own, beside the
    others (and beside hiding it, which keeps the width for when it is shown again)."""
    db = tmp_path / "settings.sqlite"
    first = make_api(threads_db=db)
    assert settings(first)["sidebar_width"] == 17
    save(first, {"sidebar": "hidden"})

    for width in (14, 21.25, 28):
        assert save(first, {"sidebar_width": width}).json() == {**DEFAULTS, "sidebar": "hidden", "sidebar_width": width}
    assert settings(first, OTHER)["sidebar_width"] == 17

    first.client.__exit__(None, None, None)
    again = make_api(threads_db=db)
    assert settings(again) == {**DEFAULTS, "sidebar": "hidden", "sidebar_width": 28}
    assert save(again, {"sidebar": "shown"}).json() == {**DEFAULTS, "sidebar_width": 28}


def test_a_width_outside_the_limits_or_between_quarter_rems_is_refused_and_one_no_longer_offered_reads_as_17rem(
    make_api: Callable[..., Api], tmp_path: Path
) -> None:
    db = tmp_path / "settings.sqlite"
    api = make_api(threads_db=db)
    save(api, {"sidebar_width": 20})

    for width in (13.75, 28.25, 0, -17, 20.1, True, "20", "wide", [], {}):
        assert save(api, {"sidebar_width": width}).status_code == 422, width
    assert settings(api)["sidebar_width"] == 20

    for stored in ("40", "\"wide\"", "20.3"):
        with closing(sqlite3.connect(db)) as conn, conn:
            conn.execute("UPDATE plg_settings SET value = ? WHERE name = 'sidebar_width'", (stored,))
        assert settings(api) == DEFAULTS


GROUP_A = "0b9f3c4e-5d1a-4f6b-8c2d-7e9a1b3c5d7f"
GROUP_B = "f1e2d3c4-b5a6-4978-8a6b-5c4d3e2f1a0b"


def test_nothing_is_folded_until_the_officer_folds_a_section_or_group_and_the_folds_stay_after_a_restart(
    make_api: Callable[..., Api], tmp_path: Path
) -> None:
    """#128: the sidebar's Pinned, Groups and Recent conversations sections, and each conversation group, fold from
    their headings; what is folded is saved beside the other settings (sections and groups each on their own)."""
    db = tmp_path / "settings.sqlite"
    first = make_api(threads_db=db)
    assert settings(first)["folded_sections"] == []
    assert settings(first)["folded_groups"] == []
    save(first, {"sidebar_width": 20})

    folds = {"folded_sections": ["recent", "pinned"], "folded_groups": [GROUP_A, GROUP_B]}
    assert save(first, folds).json() == {**DEFAULTS, "sidebar_width": 20, **folds}
    assert save(first, {"folded_sections": ["groups"]}).json() == {**DEFAULTS, "sidebar_width": 20, **folds, "folded_sections": ["groups"]}
    assert settings(first, OTHER)["folded_groups"] == []

    first.client.__exit__(None, None, None)
    again = make_api(threads_db=db)
    assert settings(again) == {**DEFAULTS, "sidebar_width": 20, "folded_sections": ["groups"], "folded_groups": [GROUP_A, GROUP_B]}
    assert save(again, {"folded_sections": [], "folded_groups": []}).json() == {**DEFAULTS, "sidebar_width": 20}


def test_the_workspace_section_folds_like_the_others_and_stays_folded_after_a_restart(
    make_api: Callable[..., Api], tmp_path: Path
) -> None:
    """#129: Approvals, Tasks, Document check, Library and Memory sit under a Workspace heading that folds too."""
    db = tmp_path / "settings.sqlite"
    first = make_api(threads_db=db)
    assert save(first, {"folded_sections": ["workspace", "recent"]}).json() == {
        **DEFAULTS,
        "folded_sections": ["workspace", "recent"],
    }
    assert save(first, {"folded_sections": ["workspace", "workspace"]}).status_code == 422
    assert settings(first, OTHER)["folded_sections"] == []

    first.client.__exit__(None, None, None)
    again = make_api(threads_db=db)
    assert settings(again)["folded_sections"] == ["workspace", "recent"]


def test_an_unknown_section_a_fold_named_twice_or_too_many_groups_are_refused_and_folds_no_longer_offered_read_as_none(
    make_api: Callable[..., Api], tmp_path: Path
) -> None:
    """At most 50 folded groups are kept (the settings' copy in the browser's cookie must fit), each a group ID."""
    db = tmp_path / "settings.sqlite"
    api = make_api(threads_db=db)
    save(api, {"folded_sections": ["recent"], "folded_groups": [GROUP_A]})

    for sections in (["archive"], ["Recent"], ["recent", "recent"], "recent", [3], [None], {}):
        assert save(api, {"folded_sections": sections}).status_code == 422, sections
    many = [f"{n:08x}-5d1a-4f6b-8c2d-7e9a1b3c5d7f" for n in range(51)]
    for groups in ([GROUP_A, GROUP_A], ["g1"], [GROUP_A.upper()], [GROUP_A + "0"], GROUP_A, [7], many):
        assert save(api, {"folded_groups": groups}).status_code == 422, groups
    assert save(api, {"folded_groups": many[:50]}).status_code == 200
    assert settings(api)["folded_sections"] == ["recent"]

    for name, stored in (("folded_sections", '["archive"]'), ("folded_groups", '["g1"]')):
        with closing(sqlite3.connect(db)) as conn, conn:
            conn.execute("UPDATE plg_settings SET value = ? WHERE name = ?", (stored, name))
    assert settings(api) == DEFAULTS
