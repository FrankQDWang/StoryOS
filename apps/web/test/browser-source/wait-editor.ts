/** The editor of the wait tests: a fake Server that can refuse a save with 429 and hold a request. */
import type {
  FirstLine,
  GetEditorSessionResponse,
} from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import type { submitOnePendingAuthorEdit } from "../../src/author-edit-submission.ts";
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
  rateLimitedAnswer,
} from "./scenario.ts";

export const ACTIVE_SESSION_KEY = `active_session:${OWNER}:${PROJECT}`;
export const T0 = Date.parse(FIRST_APPEND_EDIT.createdAt!);

type Timer = { callback: () => void; timeout: number; cleared: boolean };

export const PROPOSAL = "018f0000-0000-7001-8000-000000000c01";
export const OPERATION = "018f0000-0000-7001-8000-000000000c02";
export const CANDIDATE_REVISION = "018f0000-0000-7001-8000-000000000c03";
export const OTHER_CHAPTER = "018f0000-0000-7001-8000-000000000c04";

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
 * The Server refuses the first save with HTTP 429 and `Retry-After` 7. Each later save is admitted. Each Author Edit applies on the current head, or the first is conflicted.
 * A candidate Author Edit gives a new Proposal Revision and keeps the head.
 */
export async function openWaitEditor(options: {
  firstResult: "applied" | "conflicted";
  /** The index of one more Author Edit that is conflicted, from 1. */
  conflictedEdit?: number;
  times: number[];
  /** The time of each input, in place of `times`. */
  now?: () => number;
  /** With a function, each save gets HTTP 429 while it gives true. */
  rateLimit?: boolean | (() => boolean);
  /** While it gives true, no save reaches the Server. */
  noAnswer?: () => boolean;
  /** The answer to the read of the outcome of a save, in place of 404 for a save that did not arrive. */
  outcome?: () => Promise<Response>;
  /** Holds the first save on its way to the Server until it resolves. */
  sendGate?: Promise<void>;
  authorEditGate?: Promise<void>;
  secondAuthorEditGate?: Promise<void>;
  /** Holds the Editor Session read after the first Author Edit until it resolves. */
  sessionReadGate?: Promise<void>;
  /** The crypto of the writing controller. */
  cryptoImpl?: Crypto;
  submitGroup?: typeof submitOnePendingAuthorEdit;
  /** The first line of the Block of the base. */
  firstLine?: FirstLine;
}) {
  const scenario = createBrowserScenario();
  const firstLine = options.firstLine;
  if (firstLine !== undefined) {
    for (const revision of [scenario.chapter.chapter.current_revision, scenario.session.base_snapshot.materialized_revision]) {
      revision.blocks = revision.blocks.map((block) => ({ ...block, first_line: firstLine }));
    }
  }
  let head = REVISION;
  let body = scenario.session.base_snapshot.materialized_revision.body;
  let canonicalSession: GetEditorSessionResponse = { ...scenario.session, schema_id: "storyos.query.editor-session.response.v2" };
  let sessionReads = 0;
  const authorEdits: Array<{ key: string; expected: unknown; units: number; target?: unknown; heads?: unknown }> = [];
  /** The key of each request of an Author Edit, also of one that did not reach the Server. */
  const sends: string[] = [];
  /** The key of each read of the outcome of a save. */
  const reads: string[] = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    const path = new URL(input instanceof Request ? input.url : input).pathname;
    if (path.endsWith("/anti-forgery-challenges")) {
      return jsonResponse({ nonce: "a".repeat(64), expires_at: "2026-08-15T08:05:00.000Z",
        limit_profile_revision: "storyos.foundation.absolute.v1" });
    }
    if (path.endsWith("/editor-sessions")) return jsonResponse(scenario.session);
    if (path.endsWith(`/editor-sessions/${SESSION}`)) {
      const session = canonicalSession;
      if (authorEdits.length > 0) {
        sessionReads += 1;
        if (sessionReads === 1) await options.sessionReadGate;
      }
      return jsonResponse(session);
    }
    if (path.includes("/manuscript/author-edit-outcomes/")) {
      const key = path.split("/").at(-1)!;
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
      if (sends.length === 1) await options.sendGate;
      if (typeof options.rateLimit === "function" ? options.rateLimit()
        : sends.length === 1 && options.rateLimit !== false) return rateLimitedAnswer();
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
      if ((index === 1 && options.firstResult === "conflicted") || index === options.conflictedEdit) {
        const current = "018f0000-0000-7001-8000-000000000064";
        return jsonResponse({ schema_id: "storyos.command.apply-author-edit.response.v2",
          correlation_id: request.correlation_id, project_scope: scenario.project.project_scope,
          command_id: id("c1"), author_command_admission_id: id("c2"),
          receipt: { receipt_id: id("c3"), project_scope: scenario.project.project_scope, command_kind: "applyAuthorEdit",
            command_digest: digest, idempotency_key: key, producer_cause: "author_command_admission",
            author_command_admission_id: id("c2"), expected_heads: [head], prior_heads: [current], resulting_heads: [current],
            authoritative_revision_ids: [], proposal_revision_ids: [], authoritative_commit_ids: [],
            author_action_sequence: null, draft_artifact_refs: [], artifact_lifecycle_event_refs: [], condition_refs: [],
            result: "conflicted", created_at: "2026-08-15T08:00:00.000Z" },
          effect: { kind: "conflicted", reason: "stale_authoritative_head", current_authoritative_revision_id: current },
          completed_intent_record_id: request.completed_intent_record_id, local_intent_sequence: request.local_intent_sequence });
      }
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
        authoritative_head_revision_id: head, materialized_revision: chapterRevision(head, body, undefined, firstLine),
        materialized_payload_digest: { algorithm: "sha256", profile: "storyos.canonical-payload.sha256.v1",
          value_hex_lowercase: await sha256Hex(body) },
        created_at: "2026-08-15T08:00:00.000Z" } };
      return jsonResponse(createAppliedAuthorEditResponse({ request, commandDigest: digest, idempotencyKey: key,
        commandId: id("a2"), authorCommandAdmissionId: id("a3"), receiptId: id("a4"),
        authoritativeRevisionId: head, authoritativeCommitId: id("a7"), projectActivityPosition: String(index),
        priorRevisionId: prior, body, ...firstLine === undefined ? {} : { firstLine } }));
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
    baseUrl: location.origin, fetchImpl, ...(options.cryptoImpl === undefined ? {} : { cryptoImpl: options.cryptoImpl }),
    ...(options.submitGroup === undefined ? {} : { submitGroup: options.submitGroup }),
    onFailure: (error) => { failures.push(error); },
    now: options.now ?? (() => times.length > 1 ? times.shift()! : times[0]!),
    setTimeoutImpl: (callback, timeout) => timers.push({ callback, timeout, cleared: false }) - 1,
    clearTimeoutImpl: (timer) => { if (typeof timer === "number" && timers[timer]) timers[timer].cleared = true; } });
  const writing = controller(workspace);
  return {
    workspace, writing, timers, failures, authorEdits, sends, reads, open, controller,
    sessionReads: () => sessionReads,
    async fireIdle() {
      for (const timer of timers.filter((item) => item.timeout === 250 && !item.cleared)) {
        timer.cleared = true;
        timer.callback();
      }
      await writing.whenIdle();
    },
    async close() {
      writing.close();
      closeTrackedDatabases(openDatabases);
      sessionStorage.removeItem(ACTIVE_SESSION_KEY);
      await deleteJournal(scenario.journalName);
    },
  };
}
