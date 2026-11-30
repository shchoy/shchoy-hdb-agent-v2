"""plg-api: adapts HTTP to the graph. No business logic of its own."""

from __future__ import annotations

import asyncio
import logging
import uuid
from collections.abc import AsyncIterator, Callable, Iterator
from contextlib import asynccontextmanager, contextmanager
from datetime import UTC, datetime
from typing import Annotated, Any, Literal, TypeVar

from fastapi import Depends, FastAPI, Header, HTTPException, Query, Request, Response
from fastapi.responses import FileResponse
from fastapi.openapi.utils import get_openapi
from langgraph.checkpoint.base import BaseCheckpointSaver
from langgraph.checkpoint.sqlite.aio import AsyncSqliteSaver
from pydantic import BaseModel, BeforeValidator, Field, TypeAdapter, model_validator
from sse_starlette import EventSourceResponse, ServerSentEvent

from plg.actions.audit import AuditEntry, AuditLog
from plg.audit.model import AuditReport, latest_report
from plg.audit.questions import QuestionLog
from plg.actions import glossary as glossary_actions
from plg.actions import tickets
from plg.actions.letters import unknown_slots
from plg.actions.model import (
    ApprovalDecision, Decision, ExamplePayload, GlossaryPayload, LetterPayload, ProposedAction, SqlExamplePayload,
    TeamFactPayload, TicketPayload,
)
from plg.actions.outbox import LocalOutbox, OutboxItem
from plg.categories.model import Categorisation, load_categorisation
from plg.config import Settings
from plg.defects.taxonomy import load_taxonomy
from plg.defects.tickets import LocalTicketSystem, Ticket
from plg.doccheck import flow as doc_flow
from plg.doccheck.checklists import load_checklists
from plg.doccheck.model import Submission
from plg.officer_settings import OfficerSettings, SettingsStore, SettingsUpdate
from plg.ontology.changes import GlossaryChanges
from plg.ontology.glossary import load_glossary
from plg.ontology.vocab import load_vocab
from plg.drafting.store import DraftStore
from plg.drafting.templates import TemplateLibrary
from plg.documents import ChunkLocation, DocumentLibrary, DocumentView
from plg.entities.local import LocalGraphStore
from plg.entities.open import LazyGraph, work_linker
from plg.entities.writer import GraphWriter
from plg.entities.store import GraphStore
from plg.feedback import curation as curation_rules
from plg.feedback.curation import Curation
from plg.feedback.langsmith import LangSmithFeedback
from plg.feedback.model import AnsweredTurn, Feedback, FeedbackLog, Score
from plg.events import CitationEvent, DoneEvent, InterruptEvent, ProposedActionEvent, RunEvent
from plg.data.sqlcheck import SqlRejected
from plg.data.warehouse import Warehouse
from plg.graph.build import build_graph
from plg.identity import UserCtx, load_personas
from plg.ingest.scans import SavedScans, TranscriptStore
from plg.llm import AnthropicLLMClient, LLMClient, Message
from plg.memory.service import MemoryService
from plg.search.embed import Embedder
from plg.uploads.library import Upload, UploadLibrary, UploadRefused
from plg.memory.store import FlaggedByPolicy, MemoryStore, MemoryView, view
from plg.search.embed import LazyEmbedder
from plg.search.rerank import LazySearcher, Retriever
from plg.search.store import SearchStore
from plg.tasks import rules as task_rules
from plg.tasks.rules import TaskDigest
from plg.threads import (
    Group,
    GroupList,
    GroupNotFound,
    NothingToStop,
    RunBuffer,
    RunInProgress,
    RunRegistry,
    StaleGroupOrder,
    ThreadNotFound,
    ThreadStore,
    ThreadSummary,
    UploadUse,
)
from plg.thread_search import ConversationHit
from plg.search import items as item_search
from plg.search.items import ApprovalHit, DecisionHit, MemoryHit
from plg.search.keyword import DocumentHit, words
from plg.tracing import Tracer, install_tracer, pii_masker


DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"

logger = logging.getLogger(__name__)

H = TypeVar("H", bound=BaseModel)
"""A search result model."""


class ThreadCreated(BaseModel):
    thread_id: str


class ThreadView(BaseModel):
    """A conversation rebuilt from its checkpoint: every exchange, and the summary standing in for older turns."""

    thread_id: str
    title: str
    messages: list[Message]
    summary: str
    running: str | None = None
    """The question still being answered, if a run is in progress: resume it with GET /threads/{id}/runs/latest."""
    pending: list[ProposedAction] = []
    """Actions waiting for the officer's decision (POST /threads/{id}/resume)."""
    turns: list[AnsweredTurn] = []
    """The answered turns and their run IDs (`message_index` = the answer's index in `messages`), for feedback."""


class SearchResults(BaseModel):
    """What GET /search found, by type: the officer's conversations (#107), Library documents and their own uploads
    (#108)."""

    conversations: list[ConversationHit]
    documents: list[DocumentHit] = []
    """Library documents, current versions first (superseded ones carry status `superseded`)."""
    uploads: list[DocumentHit] = []
    """The officer's own uploads only."""
    approvals: list[ApprovalHit] = []
    """Pending actions the officer may decide, as their Approvals inbox lists them (#109)."""
    decisions: list[DecisionHit] = []
    """The officer's own past decisions (their audit trail)."""
    memories: list[MemoryHit] = []
    """The officer's own memories."""


class TraceLink(BaseModel):
    """Where a run's LangSmith trace can be read."""

    url: str


class FeedbackRequest(BaseModel):
    """An officer's 👍/👎 on one answer of their own thread, named by the run ID its `done` event carried."""

    thread_id: str
    run_id: str
    score: Score
    comment: str = ""
    correction: str = ""
    """What the answer should have said (a 👎): proposed to curators as a corrected-answer example."""
    team_fact: str = ""
    """A fact about how the team works that the answer missed: proposed to curators as a team fact."""


class FeedbackReceipt(BaseModel):
    feedback_id: str
    forwarded: bool
    """Sent to LangSmith against the run."""
    queued: bool
    """A 👎 run added to the review annotation queue."""
    proposals: list[ProposedAction]
    """What it proposed to the curators (status pending until one of them decides)."""


class RunRequest(BaseModel):
    message: str
    attachments: list[str] = Field(default_factory=list)
    """IDs of the officer's own uploads (`POST /uploads`) sent with the question (#103); at most `upload_max_files`."""


def _tidy(value: object) -> object:
    return " ".join(value.split()) if isinstance(value, str) else value


Name = Annotated[str, BeforeValidator(_tidy), Field(min_length=1, max_length=80)]
"""A title or name the officer typed: runs of whitespace become one space; 1 to 80 characters."""


UploadTitle = Annotated[str, BeforeValidator(_tidy), Field(min_length=1, max_length=120)]
"""An upload's name as the officer typed it (#106): tidied like a title; up to 120 characters, as a filename."""


class UploadRename(BaseModel):
    title: UploadTitle


class MyDocument(Upload):
    """One of the officer's uploads in Library → My documents (#106)."""

    conversations: list[UploadUse] = []
    """The officer's conversations that used it (attached to a question or cited), most recent first."""


class MyDocuments(BaseModel):
    uploads: list[MyDocument]
    """Newest first."""
    used_bytes: int
    quota_bytes: int
    """The most the officer's uploads may take in all."""


class RenameRequest(BaseModel):
    """A conversation's new title."""

    title: Name


class GroupRequest(BaseModel):
    """A conversation group's name (#100)."""

    name: Name


class MoveRequest(BaseModel):
    """Which of the officer's groups a conversation goes in; null: none (back to Recent)."""

    group_id: str | None


class PinRequest(BaseModel):
    """Pin (true) or unpin (false) a conversation or group (#102)."""

    pinned: bool


class GroupOrderRequest(BaseModel):
    """Every one of the officer's groups and Recent conversations, once each, in the new order (#101, #130)."""

    group_ids: list[str] = Field(description='Group IDs, and "recent" at Recent conversations\' place.')


class ResumeRequest(BaseModel):
    """The officer's decision on the exact pending version of an action."""

    action_id: str
    version: int
    decision: Decision
    edits: dict[str, str] = {}
    """Slot → new value (a letter), ticket field → new value (category_code, severity, unit_id, description,
    feedback_id) or glossary term field → new value (definition, value, effective_from); required for `edit`, which
    sends, raises or adopts the edited version."""
    reason: str = ""
    """Why it was rejected; required for `reject`."""

    @model_validator(mode="after")
    def complete(self) -> ResumeRequest:
        if self.decision == "reject" and not self.reason.strip():
            raise ValueError("A rejection needs a reason")
        if self.decision == "edit" and not self.edits:
            raise ValueError("An edit needs at least one slot value")
        if self.decision != "edit" and self.edits:
            raise ValueError("Only an edit can change slot values")
        return self


class PendingApproval(ProposedAction):
    """A pending action and the conversation it waits in."""

    thread_id: str
    thread_title: str


class AuditRecord(AuditEntry):
    """A decision from the audit log and, unless it was a rejection, the outbox item it sent or the i-EMS ticket it
    raised."""

    sent: OutboxItem | None
    ticket: Ticket | None


class MemoryEdit(BaseModel):
    text: str | None = None
    """New wording. Editing makes the note yours and re-embeds it."""
    status: Literal["active", "retired"] | None = None
    """`retired` keeps the note but stops using it; `active` uses it again. A note flagged as conflicting with
    policy can't be switched back on (409): reword it (which clears the flag) or forget it."""


def current_user(
    request: Request,
    x_plg_user: Annotated[str | None, Header(description="Staff ID forwarded by the BFF")] = None,
) -> UserCtx:
    """POC identity: trusts the staff ID the BFF forwards over loopback."""
    personas: dict[str, UserCtx] = request.app.state.personas
    user = personas.get(x_plg_user or "")
    if user is None:
        raise HTTPException(status_code=401, detail="Unknown or missing X-PLG-User")
    return user


User = Annotated[UserCtx, Depends(current_user)]


def create_app(
    settings: Settings | None = None,
    llm: LLMClient | None = None,
    searcher: Retriever | None = None,
    store: SearchStore | None = None,
    entities: GraphStore | None = None,
    memory: MemoryStore | None = None,
    langsmith: Any | None = None,
    tracer: Tracer | None = None,
    embedder: Embedder | None = None,
) -> FastAPI:
    """`langsmith`: the LangSmith Client feedback goes to (default: the tracer's, else one opened on first use if
    LANGSMITH_API_KEY is set). `tracer`: runs are traced to LangSmith through it (None: not traced)."""
    settings = settings or Settings.from_env()
    llm = llm or AnthropicLLMClient(settings)
    entities = entities or LazyGraph(settings)
    embedder = embedder or LazyEmbedder(settings)
    memory = memory or MemoryStore(lambda: _open_store(settings), embedder)
    uploads = UploadLibrary(
        settings.uploads_dir, embedder, max_bytes=settings.upload_max_bytes, quota_bytes=settings.upload_quota_bytes,
        vector_weight=settings.vector_weight, llm=llm,
    )
    link_work = None
    if isinstance(entities, LazyGraph):
        link_work = work_linker(entities.writer)
    elif isinstance(entities, LocalGraphStore):
        local = entities
        link_work = work_linker(lambda: GraphWriter(settings.graph_dir, local))
    curation = Curation(memory)
    learner = MemoryService(memory, llm, link_work, curation)
    feedback_log = FeedbackLog(settings.feedback_log)
    feedback_sink = LangSmithFeedback(
        langsmith or (tracer.client if tracer else None), settings.annotation_queue, tracer.project if tracer else None,
    )
    drafts = DraftStore()
    threads = ThreadStore(settings.threads_db)
    officer_settings = SettingsStore(settings.threads_db)
    runs = RunRegistry(tracer)
    outbox = LocalOutbox(settings.outbox_dir)
    audit = AuditLog(settings.audit_log)
    ticket_system = LocalTicketSystem(settings.iems_dir)
    glossary_changes = GlossaryChanges(settings.glossary_changes)
    vocab = load_vocab()
    taxonomy = load_taxonomy(vocab)
    checklists = load_checklists(vocab)
    warehouse = Warehouse(settings.records_db, settings.trackers_db)
    graph = build_graph(
        llm, searcher or LazySearcher(settings), entities=entities,
        warehouse=warehouse, templates=TemplateLibrary(settings.corpus_dir), drafts=drafts,
        settings=settings, memory=learner, outbox=outbox, audit=audit,
        ticket_system=ticket_system, taxonomy=taxonomy, checklists=checklists, glossary_changes=glossary_changes,
        curation=curation, question_log=QuestionLog(settings.question_log, mask=pii_masker(settings.records_db)),
        uploads=uploads,
    )

    @asynccontextmanager
    async def lifespan(_: FastAPI) -> AsyncIterator[None]:
        # Checkpoints live beside thread ownership, so conversations survive a restart.
        async with AsyncSqliteSaver.from_conn_string(str(settings.threads_db)) as saver:
            graph.checkpointer = saver
            if threads.unindexed:  # a threads.sqlite from before #107: its answers become searchable
                for t in threads.all_asked():
                    await index_thread(t.thread_id)
                threads.unindexed = False
            yield
            await learner.drain()

    opened: list[SearchStore] = []

    def index() -> SearchStore:
        """The search index, opened on first use."""
        if not opened:
            opened.append(store or _open_store(settings))
        return opened[0]

    library = DocumentLibrary(index, settings.corpus_dir, SavedScans(TranscriptStore(settings.transcripts_dir)))

    app = FastAPI(title="plg-api", version="0.1.0", lifespan=lifespan)

    app.state.personas = load_personas(settings.records_db, settings.developer_ids)

    @app.get("/personas")
    async def list_personas(request: Request) -> list[UserCtx]:
        """Staff personas offered by the mock sign-in screen."""
        return list(request.app.state.personas.values())

    @app.get("/me")
    async def me(user: User) -> UserCtx:
        return user

    @app.get("/settings")
    async def get_settings(user: User) -> OfficerSettings:
        """Your own settings (#123): what you saved, else the defaults."""
        return officer_settings.get(user.staff_id)

    @app.patch("/settings")
    async def save_settings(body: SettingsUpdate, user: User) -> OfficerSettings:
        """Save the settings named (the others keep their saved values); your settings after the save."""
        return officer_settings.update(user.staff_id, body)

    def owned(thread_id: str, user: UserCtx) -> None:
        """Someone else's thread looks exactly like one that doesn't exist."""
        if not threads.owns(thread_id, user.staff_id):
            raise HTTPException(status_code=404, detail="Thread not found")

    @app.post("/threads", status_code=201)
    async def create_thread(user: User) -> ThreadCreated:
        return ThreadCreated(thread_id=threads.create(user.staff_id))

    @app.get("/threads")
    async def list_threads(user: User) -> list[ThreadSummary]:
        """The officer's own conversations, most recent first."""
        return threads.list(user.staff_id)

    @app.get("/threads/{thread_id}")
    async def get_thread(thread_id: str, user: User) -> ThreadView:
        owned(thread_id, user)
        values = (await graph.aget_state({"configurable": {"thread_id": thread_id}})).values
        title = next((t.title for t in threads.list(user.staff_id) if t.thread_id == thread_id), "")
        latest = runs.latest(thread_id)
        return ThreadView(
            thread_id=thread_id, title=title, messages=values.get("messages", []), summary=values.get("summary", ""),
            running=latest.question if latest and not latest.finished and latest.question else None,
            pending=await waiting(thread_id), turns=await asyncio.to_thread(mark_removed_sources, values.get("turns", []), user),
        )

    def mark_removed_sources(turns: list[AnsweredTurn], user: UserCtx) -> list[AnsweredTurn]:
        """Citations of uploads the officer has deleted since (#106) say so: the answer stays, the source is gone."""
        exists: dict[str, bool] = {}

        def gone(doc_id: str) -> bool:
            if doc_id not in exists:
                exists[doc_id] = uploads.get(user.staff_id, doc_id) is not None
            return not exists[doc_id]

        return [
            t.model_copy(update={"citations": [
                c.model_copy(update={"removed": True}) if c.upload and gone(c.doc_id) else c for c in t.citations
            ]})
            for t in turns
        ]

    @app.patch("/threads/{thread_id}", responses={404: {"description": "Thread not found"}})
    async def rename_thread(thread_id: str, body: RenameRequest, user: User) -> ThreadSummary:
        """Rename one of your conversations. Its new title is kept by later questions."""
        owned(thread_id, user)
        return threads.rename(thread_id, body.title)

    @app.delete(
        "/threads/{thread_id}", status_code=204,
        responses={404: {"description": "Thread not found"},
                   409: {"description": "The conversation is still answering, or has an action awaiting approval"}},
    )
    async def delete_thread(thread_id: str, user: User) -> Response:
        """Delete one of your conversations: its history (checkpoint) goes and it is not found anywhere after; the
        audit entries of decisions taken in it are kept. Refused while it is answering or has a pending action."""
        owned(thread_id, user)
        busy = HTTPException(status_code=409, detail="This conversation is still answering: stop it or wait, then delete it")
        if runs.running(thread_id):
            raise busy
        if await waiting(thread_id):
            raise HTTPException(
                status_code=409,
                detail="This conversation has an action awaiting approval: approve or reject it first, then delete it",
            )
        if runs.running(thread_id):  # started while the checkpoint was read
            raise busy
        threads.delete(thread_id)  # from here on the thread is 404, so nothing new can start in it
        runs.forget(thread_id)
        if isinstance(graph.checkpointer, BaseCheckpointSaver):
            await graph.checkpointer.adelete_thread(thread_id)
        return Response(status_code=204)

    group_missing: dict[int | str, dict[str, Any]] = {404: {"description": "Group not found"}}

    @contextmanager
    def group_found() -> Iterator[None]:
        """GroupNotFound (no such group, or someone else's) → 404."""
        try:
            yield
        except GroupNotFound:
            raise HTTPException(status_code=404, detail="Group not found") from None

    @app.put("/threads/{thread_id}/group", responses={404: {"description": "Thread or group not found"}})
    async def move_thread(thread_id: str, body: MoveRequest, user: User) -> ThreadSummary:
        """Move one of your conversations into one of your groups, or (group_id null) back to Recent."""
        owned(thread_id, user)
        with group_found():
            return threads.move(thread_id, user.staff_id, body.group_id)

    @app.put("/threads/{thread_id}/pin", responses={404: {"description": "Thread not found"}})
    async def pin_thread(thread_id: str, body: PinRequest, user: User) -> ThreadSummary:
        """Pin one of your conversations (last in Pinned; already pinned: it keeps its place) or unpin it. It keeps
        its group, so unpinning puts it back there."""
        owned(thread_id, user)
        try:
            return threads.pin(thread_id, user.staff_id, body.pinned)
        except ThreadNotFound:  # deleted since `owned`
            raise HTTPException(status_code=404, detail="Thread not found") from None

    @app.put("/groups/{group_id}/pin", responses=group_missing)
    async def pin_group(group_id: str, body: PinRequest, user: User) -> Group:
        """Pin one of your groups (last in Pinned; already pinned: it keeps its place) or unpin it."""
        with group_found():
            return threads.pin_group(group_id, user.staff_id, body.pinned)

    @app.get("/groups")
    async def list_groups(user: User) -> GroupList:
        """Your own conversation groups, in your order, and where Recent conversations goes among them."""
        return threads.groups(user.staff_id)

    @app.put(
        "/groups/order", responses={409: {"description": "The order doesn't name each of your groups and Recent once"}}
    )
    async def reorder_groups(body: GroupOrderRequest, user: User) -> GroupList:
        """Reorder your groups and Recent conversations ("recent"): name each of them once, in the new order."""
        try:
            return threads.reorder_groups(user.staff_id, body.group_ids)
        except StaleGroupOrder:
            raise HTTPException(status_code=409, detail="Your groups have changed: reload and try again") from None

    @app.post("/groups", status_code=201)
    async def create_group(body: GroupRequest, user: User) -> Group:
        return threads.create_group(user.staff_id, body.name)

    @app.patch("/groups/{group_id}", responses=group_missing)
    async def rename_group(group_id: str, body: GroupRequest, user: User) -> Group:
        with group_found():
            return threads.rename_group(group_id, user.staff_id, body.name)

    @app.delete("/groups/{group_id}", status_code=204, responses=group_missing)
    async def delete_group(group_id: str, user: User) -> Response:
        """Delete one of your groups: its conversations go back to Recent; none is deleted."""
        with group_found():
            threads.delete_group(group_id, user.staff_id)
        return Response(status_code=204)

    async def waiting(thread_id: str) -> list[ProposedAction]:
        """The actions the thread's checkpoint is paused on, so they survive a restart."""
        snapshot = await graph.aget_state({"configurable": {"thread_id": thread_id}})
        return [ProposedAction.model_validate(a) for i in snapshot.interrupts for a in i.value]

    @app.get("/approvals")
    async def list_approvals(user: User, status: Literal["pending"] = "pending") -> list[PendingApproval]:
        """The actions waiting for the officer's decision, oldest first: their own, across all their conversations,
        and, for a curator (a glossary term's owner), the changes to their terms proposed in anyone's."""
        found = [
            PendingApproval(**action.model_dump(), thread_id=thread_id, thread_title=title)
            for action, thread_id, title in await decidable(user)
        ]
        return sorted(found, key=lambda a: a.proposed_at)

    async def decidable(user: UserCtx) -> list[tuple[ProposedAction, str, str]]:
        """Each pending action the officer may decide, with its thread ID and the title their inbox shows for it."""
        return [
            (action, t.thread_id, t.title if action.proposed_by == user.staff_id else f"Proposed by {action.proposed_by}")
            for t in threads.all_asked() for action in await waiting(t.thread_id) if action.may_decide(user.staff_id)
        ]

    @app.get(
        "/threads/{thread_id}/runs/{run_id}/trace",
        responses={
            403: {"description": "Not a developer"}, 404: {"description": "No such answer in your conversations"},
            502: {"description": "LangSmith could not be reached"}, 503: {"description": "Tracing is off"},
        },
    )
    async def trace_link(thread_id: str, run_id: str, user: User) -> TraceLink:
        """The LangSmith trace of one of your answers (the run ID its `done` event carried). Developers only."""
        owned(thread_id, user)
        if not user.developer:
            raise HTTPException(status_code=403, detail="Only developers can open traces")
        values = (await graph.aget_state({"configurable": {"thread_id": thread_id}})).values
        if not any(t.run_id == run_id for t in values.get("turns", [])):
            raise HTTPException(status_code=404, detail="No such answer in this conversation")
        if tracer is None:
            raise HTTPException(status_code=503, detail="Tracing is off: set LANGSMITH_API_KEY and LANGSMITH_TRACING=true")
        try:
            return TraceLink(url=await asyncio.to_thread(tracer.url, run_id))
        except Exception:
            logger.exception("Looking up the trace of run %s failed", run_id)
            raise HTTPException(status_code=502, detail="LangSmith could not be reached") from None

    @app.post("/feedback", status_code=201, responses={404: {"description": "No such answer in your conversations"}})
    async def give_feedback(request: Request, body: FeedbackRequest, user: User) -> FeedbackReceipt:
        """Record a 👍/👎 on an answer and send it to LangSmith (`create_feedback` on the run); a 👎 run joins the
        review annotation queue. What it would teach the team waits for a curator (GET /curation)."""
        owned(body.thread_id, user)
        values = (await graph.aget_state({"configurable": {"thread_id": body.thread_id}})).values
        turn = next((t for t in values.get("turns", []) if t.run_id == body.run_id), None)
        if turn is None:
            raise HTTPException(status_code=404, detail="No such answer in this conversation")
        forwarded = await asyncio.to_thread(
            feedback_sink.send, body.run_id, body.score, body.comment, body.correction, turn.started_at,
        )
        queued = body.score == "down" and await feedback_sink.queue(body.run_id, turn.started_at)
        record = Feedback(
            feedback_id=str(uuid.uuid4()), staff_id=user.staff_id, at=datetime.now(UTC).isoformat(timespec="seconds"),
            forwarded=forwarded, queued=queued, proposals=[], **body.model_dump(),
        )
        personas: dict[str, UserCtx] = request.app.state.personas
        known = {a.action_id for a in curation.actions() if a.status != "rejected"}  # a rejected pair may come back
        proposed = curation_rules.proposals(turn, record, user, personas.values(), known)
        for action in proposed:
            curation.propose(action)
        feedback_log.record(record.model_copy(update={"proposals": [a.action_id for a in proposed]}))
        return FeedbackReceipt(feedback_id=record.feedback_id, forwarded=forwarded, queued=queued, proposals=proposed)

    @app.get("/curation")
    async def curation_queue(user: User, status: Literal["pending"] = "pending") -> list[ProposedAction]:
        """What answer feedback proposes to teach the team, waiting for review, oldest first: for a curator
        (team leads; data analysts for question → SQL examples) the ones they can decide, for the officer who
        proposed one, their own (to withdraw)."""
        return sorted(
            (a for a in curation.actions() if a.status == "pending" and a.may_decide(user.staff_id)),
            key=lambda a: a.proposed_at,
        )

    @app.post(
        "/curation/decide",
        responses={403: {"description": "Only a curator other than the proposer can approve it"},
                   404: {"description": "No such proposal for you"}, 409: {"description": "That version is not pending"}},
    )
    async def decide_curation(body: ResumeRequest, user: User) -> ProposedAction:
        """Approve (it goes live at once), edit then approve, or reject (with a reason) a pending team fact,
        corrected-answer example or question → SQL example. The proposer can only withdraw (reject) it."""
        action = curation.get(body.action_id)
        if action is None or not action.may_decide(user.staff_id):
            raise HTTPException(status_code=404, detail="Proposal not found")
        decision = ApprovalDecision(**body.model_dump(), approver=user.staff_id, approver_role=user.role)
        if body.decision != "reject" and user.staff_id == action.proposed_by:
            raise HTTPException(status_code=403, detail="Another curator must approve what your feedback proposed")
        if refusal := decision.refusal(action):
            status = 409 if (body.version != action.version or action.status != "pending") else 403
            raise HTTPException(status_code=status, detail=refusal)
        if body.decision == "edit":
            errors = curation_rules.edit_errors(action, body.edits)
            if not errors and (sql := body.edits.get("sql")):
                try:
                    await asyncio.to_thread(warehouse.dry_run, sql, settings.tasks_today)
                except SqlRejected as e:
                    errors.append(f"The SQL was rejected: {e}")
            if errors:
                raise HTTPException(status_code=422, detail="; ".join(errors))
        decided = await asyncio.to_thread(curation.decide, action, decision)
        payload = decided.payload
        assert isinstance(payload, TeamFactPayload | ExamplePayload | SqlExamplePayload)
        audit.record(AuditEntry(
            action_id=action.action_id, version=action.version, action_type=action.action_type, title=action.title,
            thread_id=payload.thread_id, decision=body.decision, edits=body.edits, reason=body.reason,
            approver=user.staff_id, approver_role=user.role, at=datetime.now(UTC).isoformat(timespec="seconds"),
            run_id=payload.run_id, outbox_id=None,
        ))
        return decided

    @app.get("/tasks/digest", responses={403: {"description": "Your role can't view this officer's tasks"}})
    def task_digest(
        request: Request, user: User, staff_id: str | None = None, limit: Annotated[int, Query(ge=1)] = task_rules.DEFAULT_LIMIT
    ) -> TaskDigest:
        """An officer's top open tasks (default: your own), ranked by urgency × impact, overdue ones marked. Team
        leads may view their department's officers; directors anyone's."""
        personas: dict[str, UserCtx] = request.app.state.personas
        officer = personas.get(staff_id or user.staff_id)
        if officer is None:
            raise HTTPException(status_code=404, detail="Unknown staff ID")
        if not task_rules.can_view(user, officer):
            raise HTTPException(status_code=403, detail="Your role can't view this officer's tasks")
        return task_rules.digest(settings.records_db, officer, settings.tasks_today, limit)

    @app.get("/tasks/team")
    def task_team(request: Request, user: User) -> list[UserCtx]:
        """The staff whose tasks you may view (GET /tasks/digest?staff_id=...), yourself first."""
        return task_rules.team(user, list(request.app.state.personas.values()))

    @app.get("/submissions")
    def list_submissions(user: User) -> list[Submission]:
        """Applications with a submission bundle, for the Document check screen to pick from (newest first)."""
        return doc_flow.submissions(settings.records_db, settings.submissions_dir, checklists)

    @app.get("/audit")
    async def audit_trail(user: User) -> list[AuditRecord]:
        """The officer's own decisions on proposed actions, newest first, each with the outbox item it sent or the
        i-EMS ticket it raised."""
        return [
            AuditRecord(
                **e.model_dump(), sent=outbox.item(e.outbox_id) if e.outbox_id else None,
                ticket=ticket_system.ticket(e.ticket_id) if e.ticket_id else None,
            )
            for e in audit.decided_by(user.staff_id)
        ]

    def memory_of(memory_id: str, user: UserCtx) -> MemoryView:
        """Someone else's memory looks exactly like one that doesn't exist."""
        item = memory.find(user.staff_id, memory_id)
        if item is None:
            raise HTTPException(status_code=404, detail="Memory not found")
        return view(item)

    @app.get("/memory")
    async def list_memory(user: User) -> list[MemoryView]:
        """The officer's own memories, with where each came from."""
        memory.seed_profile(user)
        return [view(i) for i in memory.items(user.staff_id)]

    @app.get("/memory/{memory_id}")
    async def get_memory(memory_id: str, user: User) -> MemoryView:
        return memory_of(memory_id, user)

    @app.patch("/memory/{memory_id}")
    async def edit_memory(memory_id: str, body: MemoryEdit, user: User) -> MemoryView:
        memory_of(memory_id, user)
        try:
            edited = memory.edit(user.staff_id, memory_id, text=body.text, status=body.status)
        except FlaggedByPolicy as flagged:
            raise HTTPException(status_code=409, detail=str(flagged)) from None
        assert edited is not None
        return view(edited)

    @app.delete("/memory/{memory_id}", status_code=204)
    async def forget_memory(memory_id: str, user: User) -> Response:
        memory_of(memory_id, user)
        memory.forget(user.staff_id, memory_id)
        return Response(status_code=204)

    def sse(buffer: RunBuffer, after: int = 0, only_actions: set[str] | None = None) -> EventSourceResponse:
        """The run's events; `only_actions`: a curator deciding in someone else's conversation sees no other
        action of it (its previews are the owner's)."""

        async def frames() -> AsyncIterator[ServerSentEvent]:
            async for event in buffer.follow(after):
                if only_actions is not None and isinstance(event, ProposedActionEvent | InterruptEvent) and (
                    event.action_id not in only_actions
                ):
                    continue
                yield ServerSentEvent(data=event.model_dump_json(), event=event.type, id=str(event.seq))

        return EventSourceResponse(frames(), ping=settings.heartbeat_seconds)

    async def index_thread(thread_id: str) -> None:
        """Makes the thread's answered turns, as checkpointed, searchable (#107)."""
        values = (await graph.aget_state({"configurable": {"thread_id": thread_id}})).values
        await asyncio.to_thread(threads.index_turns, thread_id, values.get("turns", []))

    async def index_on_done(thread_id: str, event: RunEvent) -> None:
        """At the end of a run, before the client sees `done`: so a search right after finds the new answer.
        Best-effort: indexing never fails the run."""
        if isinstance(event, DoneEvent):
            try:
                await index_thread(thread_id)
            except Exception:
                logger.exception("could not index %s for search", thread_id)

    @app.get("/search")
    async def search(user: User, q: str = "") -> SearchResults:
        """Keyword search (no model called): the officer's own conversations by title, question and answer, Library
        documents and their own uploads by title and content, matching every word as a prefix, so results come as they
        type. Each conversation or document once, best match first (current documents before superseded ones)."""
        conversations, documents, own, approvals, decisions, memories = await asyncio.gather(
            asyncio.to_thread(threads.search, user.staff_id, q),
            asyncio.to_thread(best_effort, "the Library", lambda: index().keyword_search(q)),
            asyncio.to_thread(best_effort, "uploads", lambda: uploads.index.keyword_search(user.staff_id, q)),
            search_approvals(user, q),
            asyncio.to_thread(
                best_effort, "decisions", lambda: item_search.decisions(q, audit.decided_by(user.staff_id)),
            ),
            asyncio.to_thread(
                best_effort, "memories",
                lambda: item_search.memories(q, (view(i) for i in memory.items(user.staff_id))),
            ),
        )
        return SearchResults(
            conversations=conversations, documents=documents, uploads=own, approvals=approvals, decisions=decisions,
            memories=memories,
        )

    async def search_approvals(user: UserCtx, q: str) -> list[ApprovalHit]:
        if not words(q):
            return []  # nothing to match: no checkpoint read
        try:
            return item_search.approvals(q, await decidable(user))
        except Exception:
            logger.exception("could not search approvals")
            return []

    def best_effort(what: str, find: Callable[[], list[H]]) -> list[H]:
        """A search that fails (e.g. no Library index yet) leaves the other results standing."""
        try:
            return find()
        except Exception:
            logger.exception("could not search %s", what)
            return []

    run_stream_docs: dict[int | str, dict[str, Any]] = {
        200: {
            "description": "Server-Sent Events; each frame's data is one RunEvent.",
            "content": {"text/event-stream": {"schema": {"$ref": "#/components/schemas/RunEvent"}}},
        }
    }

    @app.post("/threads/{thread_id}/runs", response_class=EventSourceResponse, responses=run_stream_docs)
    async def create_run(thread_id: str, body: RunRequest, user: User) -> EventSourceResponse:
        owned(thread_id, user)
        attached = list(dict.fromkeys(body.attachments))
        if len(attached) > settings.upload_max_files:
            raise HTTPException(status_code=422, detail=f"At most {settings.upload_max_files} files can go with one message.")
        if any(uploads.get(user.staff_id, a) is None for a in attached):
            raise HTTPException(status_code=404, detail="Upload not found")

        async def observe(event: RunEvent) -> None:
            """Best-effort: recording that the thread used an upload never fails the run."""
            if isinstance(event, CitationEvent) and event.upload:
                try:
                    threads.record_uses(thread_id, [event.doc_id])
                except Exception:
                    logger.exception("could not record that %s cited %s", thread_id, event.doc_id)
            await index_on_done(thread_id, event)

        try:
            buffer = runs.start(graph, thread_id, body.message, user, attachments=attached, observe=observe)
        except RunInProgress:
            raise HTTPException(status_code=409, detail="This conversation is still answering") from None
        threads.asked(thread_id, body.message)
        threads.record_uses(thread_id, attached)
        return sse(buffer)

    @app.post(
        "/threads/{thread_id}/resume", response_class=EventSourceResponse,
        responses={**run_stream_docs, 403: {"description": "Your role can't approve this action."},
                   409: {"description": "That version of the action isn't pending, or the thread is still answering."}},
    )
    async def resume_thread(thread_id: str, body: ResumeRequest, user: User) -> EventSourceResponse:
        """Approve, edit or reject the pending action. Only the thread's owner, holding an approver role for the
        action type, can decide (a glossary change: only the term owner approves it; its proposer can withdraw it),
        and only on the exact pending version; anything else changes nothing."""
        paused = await waiting(thread_id)
        if not threads.owns(thread_id, user.staff_id) and not any(a.may_decide(user.staff_id) for a in paused):
            raise HTTPException(status_code=404, detail="Thread not found")
        action = next((a for a in paused if a.action_id == body.action_id and a.may_decide(user.staff_id)), None)
        if action is None or action.version != body.version:
            raise HTTPException(status_code=409, detail="That version of the action is not pending")
        if body.decision != "reject" and user.staff_id not in action.deciders():
            raise HTTPException(status_code=403, detail="Only the term owner can approve this change")
        if body.decision != "reject" and user.role not in action.approver_roles:
            raise HTTPException(status_code=403, detail="Your role can't approve this action")
        if isinstance(action.payload, GlossaryPayload) and body.decision != "reject":
            if body.decision == "edit" and (errors := glossary_actions.edit_errors(action, body.edits)):
                raise HTTPException(status_code=422, detail="; ".join(errors))
            now = glossary_changes.glossary(load_glossary()).current(action.payload.term.concept)
            if now is None or now.id != action.payload.previous.id:
                raise HTTPException(
                    status_code=409,
                    detail=f"{action.payload.previous.id} is no longer current: the term changed after this was proposed. Reject it and propose again.",
                )
        if isinstance(action.payload, LetterPayload):
            if body.decision == "edit" and (unknown := unknown_slots(action, body.edits)):
                raise HTTPException(status_code=422, detail=f"The letter has no slot {', '.join(unknown)}")
            blanked = {s for s, v in body.edits.items() if not v.strip()}
            still_open = sorted(({u.slot for u in action.payload.unfilled} | blanked) - (set(body.edits) - blanked))
            if body.decision != "reject" and still_open:
                raise HTTPException(status_code=422, detail=f"Fill the open slots before sending the letter: {', '.join(still_open)}")
        elif isinstance(action.payload, TicketPayload) and body.decision == "edit" and (
            errors := tickets.edit_errors(action, body.edits, taxonomy)
        ):
            raise HTTPException(status_code=422, detail="; ".join(errors))
        decision = ApprovalDecision(**body.model_dump(), approver=user.staff_id, approver_role=user.role)
        try:
            buffer = runs.start(graph, thread_id, "", user, decision, observe=lambda event: index_on_done(thread_id, event))
        except RunInProgress:
            raise HTTPException(status_code=409, detail="This conversation is still answering") from None
        if threads.owns(thread_id, user.staff_id):
            return sse(buffer)
        return sse(buffer, only_actions={a.action_id for a in paused if a.may_decide(user.staff_id)})

    @app.get("/threads/{thread_id}/runs/latest", response_class=EventSourceResponse, responses=run_stream_docs)
    async def resume_run(
        thread_id: str, user: User, last_event_id: Annotated[str | None, Header()] = None
    ) -> EventSourceResponse:
        """Re-attach to the latest run: its events after the `Last-Event-ID` the client last saw (default: all)."""
        owned(thread_id, user)
        buffer = runs.latest(thread_id)
        if buffer is None:
            raise HTTPException(status_code=404, detail="No run to resume")
        after = int(last_event_id) if last_event_id and last_event_id.isdigit() else 0
        return sse(buffer, after)

    @app.post(
        "/threads/{thread_id}/runs/latest/cancel", status_code=204,
        responses={404: {"description": "Thread not found"},
                   409: {"description": "Nothing to stop: no question being answered (none running, already answered, or a decision being carried out)"}},
    )
    async def cancel_run(thread_id: str, user: User) -> Response:
        """Stop generating: the thread's question still being answered stops, its stream ends with a `cancelled` event
        and the turn leaves no trace (no history, no proposed action). Returns once it has stopped, so the thread can be
        asked again. Once merge has answered, or for a decision being carried out, there is nothing to stop (409)."""
        owned(thread_id, user)
        try:
            await runs.cancel(thread_id)
        except NothingToStop:
            raise HTTPException(status_code=409, detail="Nothing to stop on this thread") from None
        return Response(status_code=204)

    @app.get("/audit/reports/latest", dependencies=[Depends(current_user)])
    async def latest_audit_report() -> AuditReport:
        """The newest corpus audit report (`plg audit`): conflicting documents with both sides cited, duplicates, stale
        SOPs, figures using superseded definitions, PLG Records rule violations and gaps."""
        report = await asyncio.to_thread(latest_report, settings.audit_reports_dir)
        if report is None:
            raise HTTPException(status_code=404, detail="No corpus audit has run yet: run `plg audit`.")
        return report

    @app.get("/categories", dependencies=[Depends(current_user)])
    async def get_categories() -> Categorisation:
        """The Library's document categories from the last `plg categorise`, with each document's current title and
        status; documents indexed since then (or that no category took) are `uncategorised`."""
        saved = load_categorisation(settings.categories_file)
        return saved.overlay(await asyncio.to_thread(lambda: index().documents()))

    def is_upload(doc_id: str) -> bool:
        return doc_id.startswith("upload-")

    @app.get("/documents/{doc_id}")
    async def get_document(doc_id: str, user: User) -> DocumentView:
        """A source document as plain text blocks; markup in the file is never interpreted. An upload is shown only to
        the officer who uploaded it (anyone else: 404)."""
        if is_upload(doc_id):
            view = await asyncio.to_thread(uploads.view, user.staff_id, doc_id)
        else:
            view = library.view(doc_id)
        if view is None:
            raise HTTPException(status_code=404, detail="Document not found")
        return view

    @app.get(
        "/documents/{doc_id}/file",
        response_class=FileResponse,
        responses={200: {"description": "The source file.", "content": {"application/octet-stream": {}}}},
    )
    async def get_document_file(doc_id: str, user: User) -> Response:
        """The source file. Only PDFs are shown inline; anything else downloads, sandboxed."""
        source = uploads.file(user.staff_id, doc_id) if is_upload(doc_id) else library.file(doc_id)
        if source is None:
            raise HTTPException(status_code=404, detail="Document not found")
        return FileResponse(
            source.path, media_type=source.content_type, filename=source.filename,
            content_disposition_type="inline" if source.kind == "pdf" else "attachment",
            headers={"X-Content-Type-Options": "nosniff", "Content-Security-Policy": "sandbox"},
        )

    @app.get("/documents/{doc_id}/chunks/{chunk_id}")
    async def get_chunk_location(
        doc_id: str, chunk_id: str, user: User, start: int | None = None, end: int | None = None
    ) -> ChunkLocation:
        """Where the span `start:end` of a chunk's text (default: the whole chunk) sits in its document."""
        if is_upload(doc_id):
            located = await asyncio.to_thread(uploads.locate, user.staff_id, doc_id, chunk_id, start, end)
        else:
            located = library.locate(doc_id, chunk_id, start, end)
        if located is None:
            raise HTTPException(status_code=404, detail="Chunk not found")
        return located

    @app.post(
        "/uploads", status_code=201,
        openapi_extra={"requestBody": {"required": True, "content": {"application/octet-stream": {
            "schema": {"type": "string", "format": "binary"}}}}},
        responses={413: {"description": "The file is too large, or your uploads would exceed your space"},
                   415: {"description": "Not a type that can be uploaded"},
                   422: {"description": "The file can't be read (a scan Claude couldn't read, or over 100 pages)"}},
    )
    async def create_upload(
        request: Request, user: User,
        filename: Annotated[str, Query(min_length=1, max_length=255, description="The file's name, with its extension")],
    ) -> Upload:
        """Upload a document (the request body is the file's bytes) into your private library (#103). It is screened
        for prompt injection and indexed for your own searches only; attach it to a question by its `upload_id`."""
        received = bytearray()
        async for part in request.stream():  # refused as soon as it is too large, never read whole
            received += part
            if len(received) > uploads.max_bytes:
                raise HTTPException(status_code=413, detail=uploads.too_large(filename))
        try:
            return await uploads.add(user.staff_id, filename, bytes(received))
        except UploadRefused as refused:
            raise HTTPException(status_code=refused.status, detail=refused.detail) from None

    @app.get("/uploads")
    async def list_uploads(user: User) -> list[Upload]:
        """Your uploads, newest first. Nobody else's are ever listed."""
        return await asyncio.to_thread(uploads.of, user.staff_id)

    upload_missing: dict[int | str, dict[str, Any]] = {404: {"description": "No such upload of yours"}}

    @app.get("/my-documents")
    async def my_documents(user: User) -> MyDocuments:
        """Library → My documents (#106): your uploads with the conversations that used them, and your space."""
        items = await asyncio.to_thread(uploads.of, user.staff_id)
        used = await asyncio.to_thread(threads.uses, user.staff_id)
        return MyDocuments(
            uploads=[MyDocument(**u.model_dump(), conversations=used.get(u.upload_id, [])) for u in items],
            used_bytes=sum(u.size for u in items), quota_bytes=uploads.quota_bytes,
        )

    @app.patch("/uploads/{upload_id}", responses=upload_missing)
    async def rename_upload(upload_id: str, body: UploadRename, user: User) -> Upload:
        """Rename one of your uploads: My documents, the source viewer and new citations use the new name."""
        item = await asyncio.to_thread(uploads.rename, user.staff_id, upload_id, body.title)
        if item is None:
            raise HTTPException(status_code=404, detail="Upload not found")
        return item

    @app.delete("/uploads/{upload_id}", status_code=204, responses=upload_missing)
    async def delete_upload(upload_id: str, user: User) -> Response:
        """Delete one of your uploads: it leaves your searches (and, a workbook, the data agent's catalog) and can't be
        opened or attached; answers that cited it keep the citation, shown as removed. The conversations that used it
        are kept."""
        if not await asyncio.to_thread(uploads.delete, user.staff_id, upload_id):
            raise HTTPException(status_code=404, detail="Upload not found")
        threads.forget_upload(upload_id)
        return Response(status_code=204)

    @app.get(
        "/drafts/{draft_id}/file",
        response_class=Response,
        responses={200: {"description": "The draft as a DOCX file.", "content": {DOCX: {}}}},
    )
    async def get_draft_file(draft_id: str, user: User) -> Response:
        """The draft as a DOCX file. Only the officer who asked for it can download it."""
        stored = drafts.get(draft_id, user.staff_id)
        if stored is None:
            raise HTTPException(status_code=404, detail="Draft not found")
        return Response(
            stored.docx, media_type=DOCX,
            headers={"Content-Disposition": f'attachment; filename="{stored.filename}"', "X-Content-Type-Options": "nosniff"},
        )

    def openapi() -> dict[str, Any]:
        if app.openapi_schema is None:
            schema = get_openapi(
                title=app.title, version=app.version, openapi_version=app.openapi_version,
                routes=app.routes,
            )
            schema["components"]["schemas"].update(run_event_schemas())
            app.openapi_schema = schema
        return app.openapi_schema

    app.openapi = openapi  # type: ignore[method-assign]
    return app


def _open_store(settings: Settings) -> SearchStore:
    from plg.search.lance import LanceSearchStore

    return LanceSearchStore(settings.search_db, dim=settings.embed_dim, vector_weight=settings.vector_weight)


def run_event_schemas() -> dict[str, Any]:
    """`RunEvent` and its variants as OpenAPI components, so the web app can generate SSE types."""
    schema = TypeAdapter(RunEvent).json_schema(ref_template="#/components/schemas/{model}")
    defs: dict[str, Any] = schema.pop("$defs")
    return {**defs, "RunEvent": schema}


KEEP_ALIVE_SECONDS = 75
"""How long plg-api keeps an idle connection open (uvicorn's default is 5 s). The BFF's fetch (undici) pools
connections and drops idle ones after about 4 s; with the server closing at nearly the same moment, a request sent
on a pooled connection was sometimes met by ECONNRESET (a 502 from the BFF). Keeping the server's side open longer
means the client always closes first."""


def serve() -> None:
    """Entry point for `plg-api` and `plg serve`."""
    import uvicorn
    from dotenv import find_dotenv, load_dotenv

    load_dotenv(find_dotenv(usecwd=True))
    settings = Settings.from_env()
    uvicorn.run(
        create_app(settings, tracer=install_tracer(settings)), host=settings.api_host, port=settings.api_port,
        timeout_keep_alive=KEEP_ALIVE_SECONDS,
    )
