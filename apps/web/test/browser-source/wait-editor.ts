/** The editor of the wait tests: a fake Server that can hold a request, and give a save no answer. */
import type { GetEditorSessionResponse } from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import { createEditorSessionWritingController } from "../../src/editor-session-writing.ts";
import { openEditorWorkspace } from "../../src/editor-session.ts";
import type { ReplaceSelectionEdit } from "../../src/editor-types.ts";
import type { CandidateSelectionEdit } from "../../src/local-edit-journal.ts";
import { FIRST_APPEND_EDIT } from "./local-edit-journal-append-fixture.ts";
import {
  BLOCK,
  OWNER,
  PROJECT,
  REVISION,
  SESSION,
  chapterRevision,
  closeTrackedDatabases,
  createAppliedAuthorEditResponse,
  createBrowserScenario,
  deleteJournal,
  jsonResponse,
  requestHeaders,
  requireEditorReady,
  requireRequestBody,
  trackDatabase,
  saveDigest,
} from "./scenario.ts";

export const ACTIVE_SESSION_KEY = `active_session:${OWNER}:${PROJECT}`;
export const T0 = Date.parse(FIRST_APPEND_EDIT.createdAt!);

type Timer = { callback: () => void; timeout: number; cleared: boolean };

export const PROPOSAL = "018f0000-0000-7001-8000-000000000c01";
export const OPERATION = "018f0000-0000-7001-8000-000000000c02";
export const CANDIDATE_REVISION = "018f0000-0000-7001-8000-000000000c03";

/** Candidate typing on the Revision that the editor shows. */
export function candidateTyped(priorText: string, text: string): CandidateSelectionEdit {
  return { kind: "candidate_selection", target: { proposal_id: PROPOSAL, operation_id: OPERATION,
    revision_id: CANDIDATE_REVISION, manuscript_block_id: BLOCK }, expectedProposalHeads: [CANDIDATE_REVISION],
  priorText, from: priorText.length, to: priorText.length, text, resultingBody: `${priorText}${text}` };
}

export function typed(body: string, text: string): ReplaceSelectionEdit {
  return { from: body.length, to: body.length, text, resultingBody: `${body}${text}`, inputOrigin: "typing" };
}

async function sha256Hex(body: string) {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(body)));
  return [...digest].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

/**
 * Each Author Edit applies on the current head.
 * A candidate Author Edit gives a new Proposal Revision and keeps the head.
 */
export async function openWaitEditor(options: {
  times: number[];
  /** The time of each input, in place of `times`. */
  now?: () => number;
  /** While it gives true, no save reaches the Server. */
  noAnswer?: () => boolean;
  /** The answer to the read of the outcome of a save, in place of 404 for a save that did not arrive. */
  outcome?: () => Promise<Response>;
  authorEditGate?: Promise<void>;
  secondAuthorEditGate?: Promise<void>;
}) {
  const scenario = createBrowserScenario();
  let head = REVISION;
  let body = scenario.session.base_snapshot.materialized_revision.body;
  let canonicalSession: GetEditorSessionResponse = { ...scenario.session, schema_id: "storyos.query.editor-session.response.v2" };
  const authorEdits: Array<{ key: string; expected: unknown; units: number; target?: unknown; heads?: unknown }> = [];
  /** The key of each request of an Author Edit, also of one that did not reach the Server. */
  const sends: string[] = [];
  /** The key of each read of the outcome of a save. */
  const reads: string[] = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    const path = new URL(input instanceof Request ? input.url : input).pathname;
    if (path.endsWith("/editor-sessions")) return jsonResponse(scenario.session);
    if (path.endsWith(`/editor-sessions/${SESSION}`)) {
      return jsonResponse(canonicalSession);
    }
    const key = sends.find((sent) => path === `/api/v1/projects/${PROJECT}/manuscript/author-edit-outcomes/${sent}`);
    if (key !== undefined && (init?.method ?? "GET") === "GET") {
      reads.push(key);
      if (options.outcome !== undefined) return options.outcome();
      if (options.noAnswer?.() === true) throw new TypeError("Failed to fetch");
      // The Server has no row of a save that did not arrive.
      if (authorEdits.every((edit) => edit.key !== key)) {
        return jsonResponse({ schema_id: "storyos.problem.v1", code: "resource_unavailable", message: "Not found." }, 404);
      }
    }
    if (path.endsWith("/manuscript/author-edits")) {
      sends.push(requestHeaders(init).get("idempotency-key") ?? "");
      if (options.noAnswer?.() === true) throw new TypeError("Failed to fetch");
      const digest = await saveDigest(init);
      const request = requireRequestBody(init);
      const key = requestHeaders(init).get("idempotency-key") ?? "";
      const units = request.author_edit_units as Array<{ normalized_primitives: Array<{ from: number; to: number;
        text: string; }> }>;
      const target = (request.proposal_target as { revision_id?: string } | undefined)?.revision_id;
      authorEdits.push({ key, expected: request.expected_authoritative_revision_id, units: units.length,
        ...(target === undefined ? {} : { target, heads: request.expected_proposal_head_revision_ids }) });
      await (authorEdits.length === 2 ? options.secondAuthorEditGate : options.authorEditGate);
      const index = authorEdits.length;
      const id = (lead: string) => `018f0000-0000-7001-8000-00000000${lead}${String(index).padStart(2, "0")}`;
      if (target !== undefined) {
        const applied = createAppliedAuthorEditResponse({ request, commandDigest: digest, idempotencyKey: key,
          commandId: id("b2"), authorCommandAdmissionId: id("b3"), receiptId: id("b4"), priorRevisionId: head });
        return jsonResponse({ ...applied, effect: { kind: "proposal_revised", proposal_revision_id: id("b1"),
          author_action_sequence: String(index) }, receipt: { ...applied.receipt, result: "proposal_revised",
          resulting_heads: [head], proposal_revision_ids: [id("b1")], authoritative_revision_ids: [],
          authoritative_commit_ids: [], author_action_sequence: String(index) } });
      }
      const before = body;
      for (const unit of units) {
        const { from, to, text } = unit.normalized_primitives[0]!;
        body = `${body.slice(0, from)}${text}${body.slice(to)}`;
      }
      // As the Server does, an edit that leaves the text as it is has no effect (`manuscript_payload.rs:117`).
      if (body === before) {
        const applied = createAppliedAuthorEditResponse({ request, commandDigest: digest, idempotencyKey: key,
          commandId: id("d2"), authorCommandAdmissionId: id("d3"), receiptId: id("d4"), priorRevisionId: head });
        return jsonResponse({ ...applied, effect: { kind: "no_effect", reason: "content_unchanged" },
          receipt: { ...applied.receipt, result: "no_effect", resulting_heads: [head], authoritative_revision_ids: [],
            authoritative_commit_ids: [], author_action_sequence: null } });
      }
      const prior = head;
      head = id("a1");
      canonicalSession = { ...canonicalSession, correlation_id: id("a5"), base_snapshot: {
        ...canonicalSession.base_snapshot, snapshot_id: id("a6"), project_activity_position: String(index),
        authoritative_head_revision_id: head, materialized_revision: chapterRevision(head, body),
        materialized_payload_digest: { algorithm: "sha256", profile: "storyos.canonical-payload.sha256.v1",
          value_hex_lowercase: await sha256Hex(body) },
        created_at: "2026-08-15T08:00:00.000Z" } };
      return jsonResponse(createAppliedAuthorEditResponse({ request, commandDigest: digest, idempotencyKey: key,
        commandId: id("a2"), authorCommandAdmissionId: id("a3"), receiptId: id("a4"),
        authoritativeRevisionId: head, authoritativeCommitId: id("a7"), projectActivityPosition: String(index),
        priorRevisionId: prior, body }));
    }
    throw new Error(`unexpected fetch ${init?.method ?? "GET"} ${path}`);
  };
  const openDatabases = new Set<IDBDatabase>();
  await deleteJournal(scenario.journalName);
  const open = async () => {
    const workspace = await openEditorWorkspace({ baseUrl: location.origin, project: scenario.project,
      chapter: scenario.chapter, profile: scenario.profile, fetchImpl, indexedDBImpl: indexedDB, cryptoImpl: crypto });
    requireEditorReady(workspace);
    trackDatabase(workspace.database, openDatabases);
    return workspace;
  };
  const workspace = await open();
  const timers: Timer[] = [];
  const failures: unknown[] = [];
  const times = [...options.times];
  const controller = (target: typeof workspace) => createEditorSessionWritingController({ workspace: target,
    baseUrl: location.origin, fetchImpl, onFailure: (error) => { failures.push(error); },
    now: options.now ?? (() => times.length > 1 ? times.shift()! : times[0]!),
    setTimeoutImpl: (callback, timeout) => timers.push({ callback, timeout, cleared: false }) - 1,
    clearTimeoutImpl: (timer) => { if (typeof timer === "number" && timers[timer]) timers[timer].cleared = true; } });
  const writing = controller(workspace);
  return {
    workspace, writing, timers, failures, authorEdits, sends, reads, open, controller,
    async close() {
      writing.close();
      closeTrackedDatabases(openDatabases);
      localStorage.removeItem(ACTIVE_SESSION_KEY);
      await deleteJournal(scenario.journalName);
    },
  };
}
