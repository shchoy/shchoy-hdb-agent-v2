"""Conversations: who owns which thread, and runs that outlive their HTTP connection.

The conversation itself lives in the LangGraph checkpoint (same SQLite file); this module holds only what the
checkpoint doesn't: thread ownership, title, group and pin (the officer's own groups too), and the events of the latest run per thread, so a browser that
dropped or refreshed can pick the answer up again from the last event sequence number it saw.
"""

from __future__ import annotations

import asyncio
import sqlite3
import uuid
from collections.abc import AsyncIterator, Awaitable, Callable, Iterable, Iterator
from contextlib import closing, contextmanager
from datetime import UTC, datetime
from pathlib import Path

from pydantic import BaseModel

from plg import thread_search
from plg.actions.model import ApprovalDecision
from plg.feedback.model import AnsweredTurn
from plg.events import CancelledEvent, DoneEvent, ErrorEvent, NodeEvent, RunEvent
from plg.graph.state import PLGGraph
from plg.identity import UserCtx
from plg.runs import stream_run
from plg.thread_search import ConversationHit
from plg.tracing import Tracer


class ThreadSummary(BaseModel):
    thread_id: str
    title: str
    updated_at: str
    group_id: str | None = None
    """The officer's group it is in (#100); None: under Recent."""
    pinned: int | None = None
    """Its place in the officer's Pinned section (#102: lower first, in the order pinned, shared with groups); None:
    not pinned. A pinned conversation keeps its group_id, so unpinning puts it back there."""


class UploadUse(BaseModel):
    """A conversation that used an upload (#106)."""

    thread_id: str
    title: str


class Group(BaseModel):
    """One of an officer's own, flat conversation groups (#100)."""

    group_id: str
    name: str
    pinned: int | None = None
    """Its place in the officer's Pinned section (#102, shared with conversations); None: not pinned."""


RECENT = "recent"
"""Recent conversations in an officer's group order (#130): a fixed group, placed among theirs (group IDs are UUIDs)."""


class GroupList(BaseModel):
    """An officer's groups and where Recent conversations goes among them (#130)."""

    groups: list[Group]
    """In the officer's order (#101), pinned ones too: they keep their slot, which is theirs again once unpinned."""
    recent: int
    """Recent conversations' place: how many of `groups` come before it (0: first; all of them, the default: last)."""


class GroupNotFound(Exception):
    """No such group, or someone else's."""


class ThreadNotFound(Exception):
    """No such thread, or someone else's (e.g. deleted meanwhile)."""


class StaleGroupOrder(Exception):
    """An order that doesn't name each of the officer's groups and Recent conversations exactly once (e.g. a group
    created in another browser)."""


class ThreadStore:
    """Thread ownership in SQLite. A thread is listed once it has been asked something."""

    def __init__(self, path: Path) -> None:
        path.parent.mkdir(parents=True, exist_ok=True)
        self.path = path
        with self._db() as db:
            db.execute(
                "CREATE TABLE IF NOT EXISTS plg_threads (thread_id TEXT PRIMARY KEY, staff_id TEXT NOT NULL, "
                "title TEXT, updated_at TEXT NOT NULL)"
            )
            columns = {row[1] for row in db.execute("PRAGMA table_info(plg_threads)")}
            if "group_id" not in columns:  # a threads.sqlite from before #100
                db.execute("ALTER TABLE plg_threads ADD COLUMN group_id TEXT")
            if "pinned" not in columns:  # before #102
                db.execute("ALTER TABLE plg_threads ADD COLUMN pinned INTEGER")
            db.execute(
                "CREATE TABLE IF NOT EXISTS plg_groups (group_id TEXT PRIMARY KEY, staff_id TEXT NOT NULL, "
                "name TEXT NOT NULL, created_at TEXT NOT NULL, position INTEGER)"
            )
            if "position" not in {row[1] for row in db.execute("PRAGMA table_info(plg_groups)")}:  # before #101
                db.execute("ALTER TABLE plg_groups ADD COLUMN position INTEGER")
            if "pinned" not in {row[1] for row in db.execute("PRAGMA table_info(plg_groups)")}:  # before #102
                db.execute("ALTER TABLE plg_groups ADD COLUMN pinned INTEGER")
            db.execute(  # #130: Recent conversations' place, numbered like the groups' positions; no row: last
                "CREATE TABLE IF NOT EXISTS plg_recent (staff_id TEXT PRIMARY KEY, position INTEGER NOT NULL)"
            )
            db.execute(  # #106: which conversations used which upload (attached to a question or cited)
                "CREATE TABLE IF NOT EXISTS plg_upload_uses (upload_id TEXT NOT NULL, thread_id TEXT NOT NULL, "
                "PRIMARY KEY (upload_id, thread_id))"
            )
            self.unindexed = thread_search.create_schema(db)
            """Created now in an older file (before #107): its conversations' turns still need indexing (index_turns)."""
            # Groups from before #101 take their creation order.
            db.execute(
                "UPDATE plg_groups SET position = (SELECT COUNT(*) FROM plg_groups o WHERE o.staff_id = plg_groups.staff_id "
                "AND (o.created_at, o.rowid) < (plg_groups.created_at, plg_groups.rowid)) WHERE position IS NULL"
            )

    @contextmanager
    def _db(self) -> Iterator[sqlite3.Connection]:
        with closing(sqlite3.connect(self.path, timeout=30)) as db, db:
            yield db

    def create(self, staff_id: str) -> str:
        thread_id = str(uuid.uuid4())
        with self._db() as db:
            db.execute(
                "INSERT INTO plg_threads (thread_id, staff_id, title, updated_at) VALUES (?, ?, NULL, ?)",
                (thread_id, staff_id, _now()),
            )
        return thread_id

    def owns(self, thread_id: str, staff_id: str) -> bool:
        with self._db() as db:
            row = db.execute("SELECT 1 FROM plg_threads WHERE thread_id = ? AND staff_id = ?", (thread_id, staff_id)).fetchone()
        return row is not None

    def asked(self, thread_id: str, question: str) -> None:
        title = " ".join(question.split())[:80]
        with self._db() as db:
            db.execute(
                "UPDATE plg_threads SET title = COALESCE(title, ?), updated_at = ? WHERE thread_id = ?",
                (title, _now(), thread_id),
            )
            thread_search.set_title(db, thread_id)

    def rename(self, thread_id: str, title: str) -> ThreadSummary:
        """The officer's own title: later questions keep it (`asked` only fills a missing title)."""
        with self._db() as db:
            db.execute("UPDATE plg_threads SET title = ? WHERE thread_id = ?", (title, thread_id))
            thread_search.set_title(db, thread_id)
        return self._summary(thread_id)

    def move(self, thread_id: str, staff_id: str, group_id: str | None) -> ThreadSummary:
        """Put the officer's thread in one of their groups (None: back to Recent). Raises GroupNotFound."""
        with self._db() as db:
            # One statement, so a group deleted meanwhile can't be left as a dangling group_id.
            moved = db.execute(
                "UPDATE plg_threads SET group_id = ? WHERE thread_id = ? AND (? IS NULL OR EXISTS "
                "(SELECT 1 FROM plg_groups WHERE group_id = ? AND staff_id = ?))",
                (group_id, thread_id, group_id, group_id, staff_id),
            ).rowcount
        if not moved:
            raise GroupNotFound
        return self._summary(thread_id)

    def pin(self, thread_id: str, staff_id: str, pinned: bool) -> ThreadSummary:
        """Pin the officer's thread last in Pinned (pinned already: it keeps its place), or unpin it. Raises ThreadNotFound."""
        with self._db() as db:
            if not _set_pin(db, "plg_threads", "thread_id", thread_id, staff_id, pinned):
                raise ThreadNotFound
        return self._summary(thread_id)

    def _summary(self, thread_id: str) -> ThreadSummary:
        with self._db() as db:
            row = db.execute(
                "SELECT thread_id, COALESCE(title, ''), updated_at, group_id, pinned FROM plg_threads WHERE thread_id = ?",
                (thread_id,),
            ).fetchone()
        return ThreadSummary(thread_id=row[0], title=row[1], updated_at=row[2], group_id=row[3], pinned=row[4])

    def groups(self, staff_id: str) -> GroupList:
        """The officer's groups, in their order (#101; a new group goes last), and Recent conversations' place (#130)."""
        with self._db() as db:
            db.execute("BEGIN")  # the groups and Recent's place read as of one moment, not either side of a reorder
            return _group_list(db, staff_id)

    def create_group(self, staff_id: str, name: str) -> Group:
        """A new group goes last, but just above Recent conversations (#130) while Recent is last among the unpinned
        groups, so it stays last under Groups; the slots of pinned groups after it stay after it."""
        group = Group(group_id=str(uuid.uuid4()), name=name)
        with self._db() as db:
            db.execute("BEGIN IMMEDIATE")  # Recent's place read and moved in the same write
            recent = db.execute("SELECT position FROM plg_recent WHERE staff_id = ?", (staff_id,)).fetchone()
            if recent is not None and db.execute(
                "SELECT 1 FROM plg_groups WHERE staff_id = ? AND pinned IS NULL AND position > ?", (staff_id, recent[0])
            ).fetchone() is None:
                db.execute(
                    "UPDATE plg_groups SET position = position + 1 WHERE staff_id = ? AND position >= ?", (staff_id, recent[0])
                )
                db.execute("UPDATE plg_recent SET position = position + 1 WHERE staff_id = ?", (staff_id,))
                position = recent[0]
            else:  # no place stored: Recent is last of all, and stays so
                position = db.execute(
                    "SELECT COALESCE(MAX(position), -1) + 1 FROM plg_groups WHERE staff_id = ?", (staff_id,)
                ).fetchone()[0]
            db.execute(
                "INSERT INTO plg_groups (group_id, staff_id, name, created_at, position) VALUES (?, ?, ?, ?, ?)",
                (group.group_id, staff_id, name, _now(), position),
            )
        return group

    def reorder_groups(self, staff_id: str, order: list[str]) -> GroupList:
        """Put the officer's groups and Recent conversations (RECENT, #130) in this order, which must name each of them
        once. Raises StaleGroupOrder."""
        with self._db() as db:
            db.execute("BEGIN IMMEDIATE")  # no group created or deleted between the check and the update
            if sorted(order) != sorted([RECENT, *(g.group_id for g in _groups(db, staff_id))]):
                raise StaleGroupOrder
            db.executemany(
                "UPDATE plg_groups SET position = ? WHERE group_id = ? AND staff_id = ?",
                [(i, g, staff_id) for i, g in enumerate(order) if g != RECENT],
            )
            if order[-1] == RECENT:  # last, as by default: a group created later goes above it
                db.execute("DELETE FROM plg_recent WHERE staff_id = ?", (staff_id,))
            else:
                db.execute(
                    "INSERT INTO plg_recent (staff_id, position) VALUES (?, ?) "
                    "ON CONFLICT (staff_id) DO UPDATE SET position = excluded.position",
                    (staff_id, order.index(RECENT)),
                )
            return _group_list(db, staff_id)

    def rename_group(self, group_id: str, staff_id: str, name: str) -> Group:
        """Raises GroupNotFound."""
        with self._db() as db:
            if not _owns_group(db, group_id, staff_id):
                raise GroupNotFound
            db.execute("UPDATE plg_groups SET name = ? WHERE group_id = ?", (name, group_id))
            return _group(db, group_id)

    def pin_group(self, group_id: str, staff_id: str, pinned: bool) -> Group:
        """Pin the officer's group last in Pinned (pinned already: it keeps its place), or unpin it. Raises GroupNotFound."""
        with self._db() as db:
            if not _set_pin(db, "plg_groups", "group_id", group_id, staff_id, pinned):
                raise GroupNotFound
            return _group(db, group_id)

    def delete_group(self, group_id: str, staff_id: str) -> None:
        """Its conversations go back to Recent; none is deleted. Raises GroupNotFound."""
        with self._db() as db:
            if not _owns_group(db, group_id, staff_id):
                raise GroupNotFound
            db.execute("UPDATE plg_threads SET group_id = NULL WHERE group_id = ?", (group_id,))
            db.execute("DELETE FROM plg_groups WHERE group_id = ?", (group_id,))

    def delete(self, thread_id: str) -> None:
        """Forget the thread's owner and title: from now on it is not found, for everyone. Its uploads are kept."""
        with self._db() as db:
            db.execute("DELETE FROM plg_threads WHERE thread_id = ?", (thread_id,))
            db.execute("DELETE FROM plg_upload_uses WHERE thread_id = ?", (thread_id,))
            thread_search.drop(db, thread_id)

    def index_turns(self, thread_id: str, turns: Iterable[AnsweredTurn]) -> None:
        """Makes the conversation's answered turns (all of them, from its checkpoint) searchable (#107). A thread
        deleted meanwhile stays out of the index."""
        with self._db() as db:
            if db.execute("SELECT 1 FROM plg_threads WHERE thread_id = ?", (thread_id,)).fetchone():
                thread_search.set_turns(db, thread_id, turns)

    def search(self, staff_id: str, q: str) -> list[ConversationHit]:
        """The officer's own conversations matching `q` by keyword (#107)."""
        with self._db() as db:
            return thread_search.search(db, staff_id, q)

    def record_uses(self, thread_id: str, upload_ids: Iterable[str]) -> None:
        """Record that the thread used these uploads (#106): attached to a question, or cited in an answer."""
        with self._db() as db:
            db.executemany(
                "INSERT OR IGNORE INTO plg_upload_uses (upload_id, thread_id) VALUES (?, ?)",
                [(u, thread_id) for u in dict.fromkeys(upload_ids)],
            )

    def forget_upload(self, upload_id: str) -> None:
        with self._db() as db:
            db.execute("DELETE FROM plg_upload_uses WHERE upload_id = ?", (upload_id,))

    def uses(self, staff_id: str) -> dict[str, list[UploadUse]]:
        """The officer's own asked conversations that used each upload, most recent first."""
        with self._db() as db:
            rows = db.execute(
                "SELECT u.upload_id, t.thread_id, t.title FROM plg_upload_uses u JOIN plg_threads t USING (thread_id) "
                "WHERE t.staff_id = ? AND t.title IS NOT NULL ORDER BY t.updated_at DESC, t.rowid DESC",
                (staff_id,),
            ).fetchall()
        found: dict[str, list[UploadUse]] = {}
        for upload_id, thread_id, title in rows:
            found.setdefault(upload_id, []).append(UploadUse(thread_id=thread_id, title=title))
        return found

    def all_asked(self) -> list[ThreadSummary]:
        """Every asked thread, whoever owns it: only for finding actions others decide on (glossary curators)."""
        with self._db() as db:
            rows = db.execute(
                "SELECT thread_id, title, updated_at FROM plg_threads WHERE title IS NOT NULL ORDER BY rowid"
            ).fetchall()
        return [ThreadSummary(thread_id=r[0], title=r[1], updated_at=r[2]) for r in rows]

    def list(self, staff_id: str) -> list[ThreadSummary]:
        with self._db() as db:
            rows = db.execute(
                "SELECT thread_id, title, updated_at, group_id, pinned FROM plg_threads WHERE staff_id = ? AND title IS NOT NULL "
                "ORDER BY updated_at DESC, rowid DESC",
                (staff_id,),
            ).fetchall()
        return [ThreadSummary(thread_id=r[0], title=r[1], updated_at=r[2], group_id=r[3], pinned=r[4]) for r in rows]


def _groups(db: sqlite3.Connection, staff_id: str) -> list[Group]:
    rows = db.execute(
        "SELECT group_id, name, pinned FROM plg_groups WHERE staff_id = ? ORDER BY position, created_at, rowid", (staff_id,)
    ).fetchall()
    return [Group(group_id=r[0], name=r[1], pinned=r[2]) for r in rows]


def _group_list(db: sqlite3.Connection, staff_id: str) -> GroupList:
    groups = _groups(db, staff_id)
    row = db.execute("SELECT position FROM plg_recent WHERE staff_id = ?", (staff_id,)).fetchone()
    if row is None:
        return GroupList(groups=groups, recent=len(groups))
    before = db.execute(
        "SELECT COUNT(*) FROM plg_groups WHERE staff_id = ? AND position < ?", (staff_id, row[0])
    ).fetchone()[0]
    return GroupList(groups=groups, recent=before)


def _group(db: sqlite3.Connection, group_id: str) -> Group:
    row = db.execute("SELECT group_id, name, pinned FROM plg_groups WHERE group_id = ?", (group_id,)).fetchone()
    return Group(group_id=row[0], name=row[1], pinned=row[2])


def _set_pin(db: sqlite3.Connection, table: str, key: str, item_id: str, staff_id: str, pinned: bool) -> bool:
    """Pin (after every pinned conversation and group of the officer's; one already pinned keeps its place) or unpin
    an item of `table` ("plg_threads" | "plg_groups", keyed by `key`). False when the officer has no such item."""
    if not pinned:
        return db.execute(
            f"UPDATE {table} SET pinned = NULL WHERE {key} = ? AND staff_id = ?", (item_id, staff_id)
        ).rowcount > 0
    # Two pins at once never share a place. Must be the connection's first statement (sqlite3 opens no implicit
    # transaction before it), so callers check nothing in the same `with` beforehand: the UPDATE checks ownership.
    db.execute("BEGIN IMMEDIATE")
    return db.execute(
        f"UPDATE {table} SET pinned = COALESCE(pinned, (SELECT COALESCE(MAX(p), -1) + 1 FROM ("
        "SELECT pinned AS p FROM plg_threads WHERE staff_id = ? UNION ALL SELECT pinned FROM plg_groups WHERE staff_id = ?"
        f"))) WHERE {key} = ? AND staff_id = ?",
        (staff_id, staff_id, item_id, staff_id),
    ).rowcount > 0


def _owns_group(db: sqlite3.Connection, group_id: str, staff_id: str) -> bool:
    return db.execute(
        "SELECT 1 FROM plg_groups WHERE group_id = ? AND staff_id = ?", (group_id, staff_id)
    ).fetchone() is not None


def _now() -> str:
    return datetime.now(UTC).isoformat()


class RunBuffer:
    """Every event of one run, kept so that any number of clients can follow it, or join late."""

    def __init__(self, question: str) -> None:
        self.question = question
        self.events: list[RunEvent] = []
        self.finished = False
        self.answered = False
        """merge has finished: the turn (and anything it proposed) is checkpointed, so the run can't be undone."""
        self.task: asyncio.Task[None] | None = None
        """The background task producing the events."""
        self._changed = asyncio.Condition()

    @property
    def stoppable(self) -> bool:
        """A question still being answered: stopping it now leaves no trace. A decision (empty question) never is: its
        side effect and audit entry must not be split."""
        return bool(self.question) and not self.answered and not self.finished

    async def add(self, event: RunEvent) -> None:
        async with self._changed:
            self.events.append(event)
            self.finished = isinstance(event, DoneEvent | ErrorEvent | CancelledEvent)
            if isinstance(event, NodeEvent) and event.node == "merge" and event.status == "finished":
                self.answered = True
            self._changed.notify_all()

    async def close(self) -> None:
        async with self._changed:
            self.finished = True
            self._changed.notify_all()

    async def follow(self, after: int = 0) -> AsyncIterator[RunEvent]:
        """Events with a sequence number above `after`, live until the run ends."""
        position = 0
        while True:
            async with self._changed:
                await self._changed.wait_for(lambda: position < len(self.events) or self.finished)
                batch = self.events[position:]
                position = len(self.events)
                finished = self.finished
            for event in batch:
                if event.seq > after:
                    yield event
            if finished and position >= len(self.events):
                return


class RunInProgress(Exception):
    """The thread is still answering its last question."""


class NothingToStop(Exception):
    """The thread has no run that can still be stopped: none running, already answered, or carrying out a decision."""


class RunRegistry:
    """The latest run of each thread. A run goes on when its client goes away."""

    def __init__(self, tracer: Tracer | None = None) -> None:
        """`tracer`: each run is traced to LangSmith through it (None: not traced)."""
        self._tracer = tracer
        self._runs: dict[str, RunBuffer] = {}
        self._tasks: set[asyncio.Task[None]] = set()

    def latest(self, thread_id: str) -> RunBuffer | None:
        return self._runs.get(thread_id)

    def running(self, thread_id: str) -> bool:
        current = self._runs.get(thread_id)
        return current is not None and not current.finished

    def forget(self, thread_id: str) -> None:
        """Drop a deleted thread's finished run, so its events can't be replayed."""
        self._runs.pop(thread_id, None)

    def start(
        self, graph: PLGGraph, thread_id: str, message: str, user: UserCtx, decision: ApprovalDecision | None = None,
        attachments: list[str] | None = None, observe: Callable[[RunEvent], Awaitable[None]] | None = None,
    ) -> RunBuffer:
        """Answer `message` (or carry out `decision`, with an empty `message`) in the background; `observe` sees each
        event before it is buffered (so followers see `done` only once it has handled it)."""
        if self.running(thread_id):
            raise RunInProgress
        buffer = self._runs[thread_id] = RunBuffer(message)
        run_id = uuid.uuid4()

        async def pump() -> None:
            try:
                async for event in stream_run(
                    graph, thread_id, message, user, decision=decision, tracer=self._tracer, run_id=run_id,
                    attachments=attachments,
                ):
                    if observe is not None:
                        await observe(event)
                    await buffer.add(event)
            except asyncio.CancelledError:
                # Stopped by the officer before merge answered (`cancel` checks), so the checkpoint holds no turn and
                # no proposal, as with a failed run. The stream ends saying so.
                seq = buffer.events[-1].seq + 1 if buffer.events else 1
                await buffer.add(CancelledEvent(seq=seq, run_id=str(run_id)))
            finally:
                await buffer.close()  # followers never hang, and the thread can be asked again

        task = buffer.task = asyncio.get_running_loop().create_task(pump())
        self._tasks.add(task)
        task.add_done_callback(self._tasks.discard)
        return buffer

    async def cancel(self, thread_id: str) -> None:
        """Stop the thread's question still being answered, and wait until it has stopped, so the thread can be asked
        again at once. Raises NothingToStop otherwise (see RunBuffer.stoppable)."""
        buffer = self._runs.get(thread_id)
        if buffer is None or buffer.task is None or not buffer.stoppable:
            raise NothingToStop
        buffer.task.cancel()  # no await since the check: merge can't have finished in between
        await asyncio.wait({buffer.task})
