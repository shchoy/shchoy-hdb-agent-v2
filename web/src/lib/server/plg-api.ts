/** BFF client for plg-api, typed from its OpenAPI document. Server only: never bundled for the browser. */
import "server-only";
import { NextResponse } from "next/server";
import createClient from "openapi-fetch";
import type { components, paths } from "@/lib/api/schema";
import type { UserCtx } from "@/lib/events";

export type { UserCtx };
export type RunRequest = components["schemas"]["RunRequest"];

const DEFAULT_PLG_API_URL = "http://127.0.0.1:8000";
/** plg-api trusts this header because it is only ever sent by the BFF over loopback. */
const USER_HEADER = "X-PLG-User";

/** The BFF's reply when plg-api can't be reached. */
export function plgApiUnavailable(): NextResponse {
  return NextResponse.json({ detail: "plg-api is unavailable" }, { status: 502 });
}

/**
 * plg-api's SSE reply passed straight through to the browser, unbuffered; a refusal (or any non-stream reply) is
 * relayed with its status and body.
 */
export function relaySse(upstream: Response): Response {
  if (upstream.status !== 200 || !upstream.body) {
    return new Response(upstream.body, {
      status: upstream.status,
      headers: { "Content-Type": upstream.headers.get("content-type") ?? "application/json" },
    });
  }
  return new Response(upstream.body, {
    status: 200,
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      "X-Accel-Buffering": "no",
    },
  });
}

export function plgApiUrl(): string {
  return process.env.PLG_API_URL ?? DEFAULT_PLG_API_URL;
}

// Built per call so the base URL (and, in tests, the patched fetch) is read at request time.
function client() {
  return createClient<paths>({ baseUrl: plgApiUrl(), cache: "no-store" });
}

export async function listPersonas(): Promise<UserCtx[]> {
  const { data, error } = await client().GET("/personas");
  if (!data) throw new Error(`plg-api /personas failed: ${JSON.stringify(error)}`);
  return data;
}

/** The staff member for `staffId`, or null if plg-api doesn't recognise them. */
export async function getMe(staffId: string): Promise<UserCtx | null> {
  const { data, response } = await client().GET("/me", {
    params: { header: { "x-plg-user": staffId } },
  });
  if (data) return data;
  if (response.status === 401) return null;
  throw new Error(`plg-api /me failed with ${response.status}`);
}

/** Creates a thread; returns plg-api's status and JSON body so the BFF can relay them. */
export async function createThread(staffId: string): Promise<{ status: number; body: unknown }> {
  const { data, error, response } = await client().POST("/threads", {
    params: { header: { "x-plg-user": staffId } },
  });
  return { status: response.status, body: data ?? error };
}

/** The officer's own conversations; plg-api's status and JSON body, for the BFF to relay. */
export async function listThreads(staffId: string): Promise<{ status: number; body: unknown }> {
  const { data, error, response } = await client().GET("/threads", {
    params: { header: { "x-plg-user": staffId } },
  });
  return { status: response.status, body: data ?? error };
}

/** One conversation rebuilt from its checkpoint. */
export async function getThread(staffId: string, threadId: string): Promise<{ status: number; body: unknown }> {
  const { data, error, response } = await client().GET("/threads/{thread_id}", {
    params: { path: { thread_id: threadId }, header: { "x-plg-user": staffId } },
  });
  return { status: response.status, body: data ?? error };
}

/** Renames one of the officer's conversations; plg-api's status and JSON body (the ThreadSummary or a refusal). */
export async function renameThread(
  staffId: string,
  threadId: string,
  title: string,
): Promise<{ status: number; body: unknown }> {
  const { data, error, response } = await client().PATCH("/threads/{thread_id}", {
    params: { path: { thread_id: threadId }, header: { "x-plg-user": staffId } },
    body: { title },
  });
  return { status: response.status, body: data ?? error };
}

/** Deletes one of the officer's conversations; plg-api's status (204) or its refusal (404, 409 with a detail). */
export async function deleteThread(staffId: string, threadId: string): Promise<{ status: number; body: unknown }> {
  const { error, response } = await client().DELETE("/threads/{thread_id}", {
    params: { path: { thread_id: threadId }, header: { "x-plg-user": staffId } },
  });
  return { status: response.status, body: error ?? null };
}

/** Moves one of the officer's conversations into one of their groups (null: back to Recent); the ThreadSummary or a refusal. */
export async function moveThread(
  staffId: string,
  threadId: string,
  groupId: string | null,
): Promise<{ status: number; body: unknown }> {
  const { data, error, response } = await client().PUT("/threads/{thread_id}/group", {
    params: { path: { thread_id: threadId }, header: { "x-plg-user": staffId } },
    body: { group_id: groupId },
  });
  return { status: response.status, body: data ?? error };
}

/** Pins (true) or unpins one of the officer's conversations (#102); the ThreadSummary or a refusal (404). */
export async function pinThread(staffId: string, threadId: string, pinned: boolean): Promise<{ status: number; body: unknown }> {
  const { data, error, response } = await client().PUT("/threads/{thread_id}/pin", {
    params: { path: { thread_id: threadId }, header: { "x-plg-user": staffId } },
    body: { pinned },
  });
  return { status: response.status, body: data ?? error };
}

/** Pins (true) or unpins one of the officer's groups (#102); the Group or a refusal (404). */
export async function pinGroup(staffId: string, groupId: string, pinned: boolean): Promise<{ status: number; body: unknown }> {
  const { data, error, response } = await client().PUT("/groups/{group_id}/pin", {
    params: { path: { group_id: groupId }, header: { "x-plg-user": staffId } },
    body: { pinned },
  });
  return { status: response.status, body: data ?? error };
}

/** The officer's own conversation groups, and Recent conversations' place among them (#130). */
export async function listGroups(staffId: string): Promise<{ status: number; body: unknown }> {
  const { data, error, response } = await client().GET("/groups", {
    params: { header: { "x-plg-user": staffId } },
  });
  return { status: response.status, body: data ?? error };
}

export async function createGroup(staffId: string, name: string): Promise<{ status: number; body: unknown }> {
  const { data, error, response } = await client().POST("/groups", {
    params: { header: { "x-plg-user": staffId } },
    body: { name },
  });
  return { status: response.status, body: data ?? error };
}

export async function renameGroup(
  staffId: string,
  groupId: string,
  name: string,
): Promise<{ status: number; body: unknown }> {
  const { data, error, response } = await client().PATCH("/groups/{group_id}", {
    params: { path: { group_id: groupId }, header: { "x-plg-user": staffId } },
    body: { name },
  });
  return { status: response.status, body: data ?? error };
}

/** Puts the officer's groups and Recent conversations ("recent", #130) in this order (every one of them, once): the
 * reordered GroupList or a refusal (409 stale). */
export async function reorderGroups(staffId: string, groupIds: string[]): Promise<{ status: number; body: unknown }> {
  const { data, error, response } = await client().PUT("/groups/order", {
    params: { header: { "x-plg-user": staffId } },
    body: { group_ids: groupIds },
  });
  return { status: response.status, body: data ?? error };
}

/** Deletes one of the officer's groups (its conversations go back to Recent): 204 or a refusal (404). */
export async function deleteGroup(staffId: string, groupId: string): Promise<{ status: number; body: unknown }> {
  const { error, response } = await client().DELETE("/groups/{group_id}", {
    params: { path: { group_id: groupId }, header: { "x-plg-user": staffId } },
  });
  return { status: response.status, body: error ?? null };
}

/** Re-attaches to a thread's latest run, from after `lastEventId`. The SSE body is returned unread. */
export function resumeRun(
  staffId: string,
  threadId: string,
  lastEventId: string | null,
  signal?: AbortSignal,
): Promise<Response> {
  const path = "/threads/{thread_id}/runs/latest";
  return fetch(plgApiUrl() + path.replace("{thread_id}", encodeURIComponent(threadId)), {
    headers: {
      Accept: "text/event-stream",
      [USER_HEADER]: staffId,
      ...(lastEventId ? { "Last-Event-ID": lastEventId } : {}),
    },
    cache: "no-store",
    signal,
  });
}

type RunPath = "/threads/{thread_id}/runs";
type RunBody = paths[RunPath]["post"]["requestBody"]["content"]["application/json"];

/**
 * Starts a run. Uses fetch directly so the SSE body can be streamed through unread;
 * the request shape is still typed from the OpenAPI `paths`.
 */
export function startRun(
  staffId: string,
  threadId: string,
  body: RunBody,
  signal?: AbortSignal,
): Promise<Response> {
  const path: RunPath = "/threads/{thread_id}/runs";
  const url = plgApiUrl() + path.replace("{thread_id}", encodeURIComponent(threadId));
  return fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "text/event-stream",
      [USER_HEADER]: staffId,
    },
    body: JSON.stringify(body),
    cache: "no-store",
    signal,
  });
}

/** A source document as plain text blocks; plg-api's status and JSON body, for the BFF to relay. */
export async function getDocument(staffId: string, docId: string): Promise<{ status: number; body: unknown }> {
  const { data, error, response } = await client().GET("/documents/{doc_id}", {
    params: { path: { doc_id: docId }, header: { "x-plg-user": staffId } },
  });
  return { status: response.status, body: data ?? error };
}

/** Where a cited span (`start`:`end` of the chunk's text) sits in its document. */
export async function getChunkLocation(
  staffId: string,
  docId: string,
  chunkId: string,
  span: { start?: number; end?: number },
): Promise<{ status: number; body: unknown }> {
  const { data, error, response } = await client().GET("/documents/{doc_id}/chunks/{chunk_id}", {
    params: {
      path: { doc_id: docId, chunk_id: chunkId },
      query: span,
      header: { "x-plg-user": staffId },
    },
  });
  return { status: response.status, body: data ?? error };
}

/** A draft's DOCX file, unread, so the BFF can stream it through. */
export function getDraftFile(staffId: string, draftId: string): Promise<Response> {
  const path = "/drafts/{draft_id}/file";
  return fetch(plgApiUrl() + path.replace("{draft_id}", encodeURIComponent(draftId)), {
    headers: { [USER_HEADER]: staffId },
    cache: "no-store",
  });
}

/** The source file, unread, so the BFF can stream it through. */
export function getDocumentFile(staffId: string, docId: string): Promise<Response> {
  const path = "/documents/{doc_id}/file";
  return fetch(plgApiUrl() + path.replace("{doc_id}", encodeURIComponent(docId)), {
    headers: { [USER_HEADER]: staffId },
    cache: "no-store",
  });
}

export type MemoryEdit = components["schemas"]["MemoryEdit"];

/** The officer's own memories; plg-api's status and JSON body, for the BFF to relay. */
export async function listMemory(staffId: string): Promise<{ status: number; body: unknown }> {
  const { data, error, response } = await client().GET("/memory", {
    params: { header: { "x-plg-user": staffId } },
  });
  return { status: response.status, body: data ?? error };
}

export async function editMemory(
  staffId: string,
  memoryId: string,
  edit: MemoryEdit,
): Promise<{ status: number; body: unknown }> {
  const { data, error, response } = await client().PATCH("/memory/{memory_id}", {
    params: { path: { memory_id: memoryId }, header: { "x-plg-user": staffId } },
    body: edit,
  });
  return { status: response.status, body: data ?? error };
}

export async function forgetMemory(staffId: string, memoryId: string): Promise<{ status: number; body: unknown }> {
  const { error, response } = await client().DELETE("/memory/{memory_id}", {
    params: { path: { memory_id: memoryId }, header: { "x-plg-user": staffId } },
  });
  return { status: response.status, body: error ?? null };
}

/** The officer's own actions waiting for a decision, across conversations. */
export async function listApprovals(staffId: string): Promise<{ status: number; body: unknown }> {
  const { data, error, response } = await client().GET("/approvals", {
    params: { query: { status: "pending" }, header: { "x-plg-user": staffId } },
  });
  return { status: response.status, body: data ?? error };
}

/** Keyword search over the officer's own conversations (#107). */
export async function search(staffId: string, q: string): Promise<{ status: number; body: unknown }> {
  const { data, error, response } = await client().GET("/search", {
    params: { query: { q }, header: { "x-plg-user": staffId } },
  });
  return { status: response.status, body: data ?? error };
}

/** Applications with a submission bundle, newest first, for the Document check screen. */
export async function listSubmissions(staffId: string): Promise<{ status: number; body: unknown }> {
  const { data, error, response } = await client().GET("/submissions", {
    params: { header: { "x-plg-user": staffId } },
  });
  return { status: response.status, body: data ?? error };
}

/** The Library's document categories from the last `plg categorise`, with the documents in each. */
export async function listCategories(staffId: string): Promise<{ status: number; body: unknown }> {
  const { data, error, response } = await client().GET("/categories", {
    params: { header: { "x-plg-user": staffId } },
  });
  return { status: response.status, body: data ?? error };
}

/** The latest corpus audit report (`plg audit`); 404 until one has run. */
export async function getLatestAuditReport(staffId: string): Promise<{ status: number; body: unknown }> {
  const { data, error, response } = await client().GET("/audit/reports/latest", {
    params: { header: { "x-plg-user": staffId } },
  });
  return { status: response.status, body: data ?? error };
}

/** The officer's own decisions on proposed actions, newest first, with what each sent. */
export async function getAuditTrail(staffId: string): Promise<{ status: number; body: unknown }> {
  const { data, error, response } = await client().GET("/audit", {
    params: { header: { "x-plg-user": staffId } },
  });
  return { status: response.status, body: data ?? error };
}

type ResumePath = "/threads/{thread_id}/resume";
export type ResumeRequest = paths[ResumePath]["post"]["requestBody"]["content"]["application/json"];

/** Approves, edits or rejects a pending action; the SSE body (or plg-api's refusal) is returned unread. */
export function resumeThread(staffId: string, threadId: string, body: ResumeRequest): Promise<Response> {
  const path: ResumePath = "/threads/{thread_id}/resume";
  return fetch(plgApiUrl() + path.replace("{thread_id}", encodeURIComponent(threadId)), {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "text/event-stream", [USER_HEADER]: staffId },
    body: JSON.stringify(body),
    cache: "no-store",
  });
}

/** An officer's top open tasks (default: the caller's own), ranked; plg-api's status and JSON body, for the BFF to relay. */
export async function getTaskDigest(
  staffId: string,
  query: { staff_id?: string; limit?: number },
): Promise<{ status: number; body: unknown }> {
  const { data, error, response } = await client().GET("/tasks/digest", {
    params: { query, header: { "x-plg-user": staffId } },
  });
  return { status: response.status, body: data ?? error };
}

/** The staff whose tasks the caller may view, themselves first. */
export async function getTaskTeam(staffId: string): Promise<{ status: number; body: unknown }> {
  const { data, error, response } = await client().GET("/tasks/team", {
    params: { header: { "x-plg-user": staffId } },
  });
  return { status: response.status, body: data ?? error };
}

/** The LangSmith trace URL of one of a developer's answers; plg-api's status and JSON body (the link or a refusal). */
export async function getTraceLink(
  staffId: string,
  threadId: string,
  runId: string,
): Promise<{ status: number; body: unknown }> {
  const { data, error, response } = await client().GET("/threads/{thread_id}/runs/{run_id}/trace", {
    params: { header: { "x-plg-user": staffId }, path: { thread_id: threadId, run_id: runId } },
  });
  return { status: response.status, body: data ?? error };
}

/** Stop generating: cancels the thread's running run (204 once stopped; 404 not the officer's thread; 409 nothing running). */
export async function cancelRun(staffId: string, threadId: string): Promise<{ status: number; body: unknown }> {
  const { error, response } = await client().POST("/threads/{thread_id}/runs/latest/cancel", {
    params: { header: { "x-plg-user": staffId }, path: { thread_id: threadId } },
  });
  return { status: response.status, body: error ?? null };
}

export type FeedbackRequest = components["schemas"]["FeedbackRequest"];

/** An officer's 👍/👎 on one of their answers; plg-api's status and JSON body (the receipt or a refusal). */
export async function sendFeedback(staffId: string, body: FeedbackRequest): Promise<{ status: number; body: unknown }> {
  const { data, error, response } = await client().POST("/feedback", {
    params: { header: { "x-plg-user": staffId } },
    body,
  });
  return { status: response.status, body: data ?? error };
}

/** What answer feedback proposes to teach the team, waiting for a decision the caller may make. */
export async function listCuration(staffId: string): Promise<{ status: number; body: unknown }> {
  const { data, error, response } = await client().GET("/curation", {
    params: { query: { status: "pending" }, header: { "x-plg-user": staffId } },
  });
  return { status: response.status, body: data ?? error };
}

/** A curator's approve / edit / reject (or the proposer's withdrawal) of a pending team fact or example. */
export async function decideCuration(staffId: string, body: ResumeRequest): Promise<{ status: number; body: unknown }> {
  const { data, error, response } = await client().POST("/curation/decide", {
    params: { header: { "x-plg-user": staffId } },
    body,
  });
  return { status: response.status, body: data ?? error };
}

/**
 * Uploads a file into the officer's private library (#103): `body` (the browser's request body) is streamed straight
 * through to plg-api, never buffered here. plg-api's reply (the Upload, or a refusal: 413 / 415 / 422) is returned unread.
 */
export function uploadFile(
  staffId: string,
  filename: string,
  body: ReadableStream<Uint8Array> | null,
  { contentType, contentLength, signal }: { contentType?: string | null; contentLength?: string | null; signal?: AbortSignal } = {},
): Promise<Response> {
  const url = `${plgApiUrl()}/uploads?${new URLSearchParams({ filename })}`;
  return fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": contentType || "application/octet-stream",
      ...(contentLength ? { "Content-Length": contentLength } : {}),
      [USER_HEADER]: staffId,
    },
    body,
    // A streamed request body (Node's fetch needs it said).
    duplex: "half",
    cache: "no-store",
    signal,
  } as RequestInit & { duplex: "half" });
}

/** The officer's own uploads, newest first. */
export async function listUploads(staffId: string): Promise<{ status: number; body: unknown }> {
  const { data, error, response } = await client().GET("/uploads", {
    params: { header: { "x-plg-user": staffId } },
  });
  return { status: response.status, body: data ?? error };
}

/** Library → My documents (#106): the officer's uploads with the conversations that used them, and their space. */
export async function getMyDocuments(staffId: string): Promise<{ status: number; body: unknown }> {
  const { data, error, response } = await client().GET("/my-documents", {
    params: { header: { "x-plg-user": staffId } },
  });
  return { status: response.status, body: data ?? error };
}

/** Renames one of the officer's uploads; the Upload or a refusal (404 not theirs, 422 blank or too long). */
export async function renameUpload(
  staffId: string,
  uploadId: string,
  title: string,
): Promise<{ status: number; body: unknown }> {
  const { data, error, response } = await client().PATCH("/uploads/{upload_id}", {
    params: { path: { upload_id: uploadId }, header: { "x-plg-user": staffId } },
    body: { title },
  });
  return { status: response.status, body: data ?? error };
}

/** Deletes one of the officer's uploads (it leaves their searches): 204 or a refusal (404). */
export async function deleteUpload(staffId: string, uploadId: string): Promise<{ status: number; body: unknown }> {
  const { error, response } = await client().DELETE("/uploads/{upload_id}", {
    params: { path: { upload_id: uploadId }, header: { "x-plg-user": staffId } },
  });
  return { status: response.status, body: error ?? null };
}

/** The officer's own settings (#123); plg-api's status and JSON body. */
export async function getSettings(staffId: string): Promise<{ status: number; body: unknown }> {
  const { data, error, response } = await client().GET("/settings", {
    params: { header: { "x-plg-user": staffId } },
  });
  return { status: response.status, body: data ?? error };
}

/** Saves the settings `changes` names (the others keep their saved values); plg-api's status and JSON body (the
 * officer's settings after the save, or a 422). */
export async function saveSettings(
  staffId: string,
  changes: components["schemas"]["SettingsUpdate"],
): Promise<{ status: number; body: unknown }> {
  const { data, error, response } = await client().PATCH("/settings", {
    params: { header: { "x-plg-user": staffId } },
    body: changes,
  });
  return { status: response.status, body: data ?? error };
}
