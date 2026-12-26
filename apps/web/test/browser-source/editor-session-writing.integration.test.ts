import { expect, it } from "vitest";
import "../support/short-poll.ts";

import { digestApplyAuthorEdit } from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import { freezeOneIntentSubmission } from "../../src/author-edit-submission.ts";
import { createChapterHistories, type ChapterHistory } from "../../src/chapter-edit-history.ts";
import { createEditorSessionWritingController } from "../../src/editor-session-writing.ts";
import type { DecidedChange } from "../../src/undone-decision.ts";
import type { CandidateSelectionEdit } from "../../src/local-edit-journal.ts";
import { readJournalSnapshot, rebuildPendingProjection, validateJournalSnapshot } from "../../src/local-edit-journal.ts";
import { captureManuscriptChange } from "../../src/manuscript-doc.ts";
import {
  FIRST_APPEND_EDIT, SECOND_APPEND_EDIT, createPausableDigestCrypto, createPausedDigestCrypto, holdJournalStore,
  openJournalAppendTestWorkspace,
} from "./local-edit-journal-append-fixture.ts";
import { BLOCK, CHAPTER, createAppliedAuthorEditResponse, createBrowserScenario, jsonResponse, rateLimitedAnswer, requestHeaders }
  from "./scenario.ts";

const PROPOSAL = "018f0000-0000-7001-8000-000000000c01";
const OPERATION = "018f0000-0000-7001-8000-000000000c02";
const FIRST_REVISION = "018f0000-0000-7001-8000-000000000c03";
const CANDIDATE = { proposalId: PROPOSAL, revisionId: FIRST_REVISION };
const SECOND_REVISION = "018f0000-0000-7001-8000-000000000c04";
const THIRD_REVISION = "018f0000-0000-7001-8000-000000000c05";

const OTHER_OPERATION = "018f0000-0000-7001-8000-000000000c06";
const OTHER_REVISION = "018f0000-0000-7001-8000-000000000c07";

function candidateEdit(revision: string, priorText: string, text: string, operation = OPERATION): CandidateSelectionEdit {
  return { kind: "candidate_selection",
    target: { proposal_id: PROPOSAL, operation_id: operation, revision_id: revision, manuscript_block_id: BLOCK },
    expectedProposalHeads: [revision], priorText, from: priorText.length, to: priorText.length, text,
    resultingBody: `${priorText}${text}` };
}

async function revisedResponse(request: Record<string, unknown>, init: RequestInit | undefined, revision: string,
  sequence: string) {
  const applied = createAppliedAuthorEditResponse({ request, commandDigest: await digestApplyAuthorEdit(request as never),
    idempotencyKey: requestHeaders(init).get("idempotency-key")!, commandId: `018f0000-0000-7001-8000-0000000003${sequence}1`,
    authorCommandAdmissionId: `018f0000-0000-7001-8000-0000000003${sequence}2`,
    receiptId: `018f0000-0000-7001-8000-0000000003${sequence}3` });
  const head = request.expected_authoritative_revision_id as string;
  return { ...applied, effect: { kind: "proposal_revised", proposal_revision_id: revision, author_action_sequence: sequence },
    receipt: { ...applied.receipt, result: "proposal_revised", prior_heads: [head], resulting_heads: [head],
      proposal_revision_ids: [revision], authoritative_revision_ids: [], authoritative_commit_ids: [],
      author_action_sequence: sequence } };
}

async function conflictedResponse(request: Record<string, unknown>, init: RequestInit | undefined) {
  const applied = createAppliedAuthorEditResponse({ request, commandDigest: await digestApplyAuthorEdit(request as never),
    idempotencyKey: requestHeaders(init).get("idempotency-key")! });
  const head = request.expected_authoritative_revision_id as string;
  return { ...applied, effect: { kind: "conflicted", reason: "proposal_head_present", current_authoritative_revision_id: head },
    receipt: { ...applied.receipt, result: "conflicted", prior_heads: [head], resulting_heads: [head],
      proposal_revision_ids: [], authoritative_revision_ids: [], authoritative_commit_ids: [], author_action_sequence: null } };
}

type Respond = (request: Record<string, unknown>, init: RequestInit | undefined) => Promise<unknown>;

/** A Server whose Author Edit responses a test releases one at a time. */
async function openWriting(options: { rateLimits?: number; cryptoImpl?: Crypto; history?: ChapterHistory } = {}) {
  const test = await openJournalAppendTestWorkspace();
  const scenario = createBrowserScenario();
  const sent: Array<{ request: Record<string, unknown>; init: RequestInit | undefined }> = [];
  const waiting: Array<(respond: Respond) => Promise<void>> = [];
  const outcomes: Array<() => Promise<unknown>> = [];
  let limits = options.rateLimits ?? 0;
  const fetchImpl: typeof fetch = async (input, init) => {
    const path = new URL(input instanceof Request ? input.url : input).pathname;
    if (path.includes("/editor-sessions/")) {
      return jsonResponse({ ...scenario.session, schema_id: "storyos.query.editor-session.response.v2" });
    }
    if (path.includes("/manuscript/author-edit-outcomes/")) {
      return jsonResponse({ schema_id: "storyos.query.apply-author-edit-outcome.response.v1",
        correlation_id: "018f0000-0000-7001-8000-000000000081", project_scope: scenario.project.project_scope,
        outcome: await outcomes.shift()!() });
    }
    if (!path.endsWith("/manuscript/author-edits")) throw new Error(`No request handler: ${path}`);
    if (limits > 0) {
      limits -= 1;
      return rateLimitedAnswer();
    }
    const request = JSON.parse(String(init?.body)) as Record<string, unknown>;
    sent.push({ request, init });
    return new Promise<Response>((resolve, reject) => {
      waiting.push(async (respond) => {
        try { resolve(jsonResponse(await respond(request, init))); } catch (error) { reject(error); }
      });
    });
  };
  const timers: Array<{ callback: () => void; timeout: number; done: boolean }> = [];
  const failures: unknown[] = [];
  let clock = Date.parse("2026-08-15T08:00:00.000Z");
  const writing = createEditorSessionWritingController({ workspace: test.workspace, baseUrl: location.origin, fetchImpl,
    ...(options.cryptoImpl === undefined ? {} : { cryptoImpl: options.cryptoImpl }), history: options.history,
    onFailure: (error) => { failures.push(error); }, now: () => clock,
    setTimeoutImpl: (callback, timeout) => timers.push({ callback, timeout, done: false }) - 1,
    clearTimeoutImpl: (timer) => { if (typeof timer === "number" && timers[timer]) timers[timer].done = true; } });
  const bodies: string[] = [];
  writing.subscribe(() => { bodies.push(writing.snapshot().projection.body); });
  return {
    workspace: test.workspace, writing, sent, failures, bodies, outcomes,
    tick(milliseconds: number) { clock += milliseconds; },
    /** Runs every open timer with this timeout. */
    fire(timeout: number) {
      for (const timer of timers.filter((item) => !item.done && item.timeout === timeout)) {
        timer.done = true;
        timer.callback();
      }
    },
    waitTimer: (timeout: number) => expect.poll(() => timers.some((timer) => !timer.done && timer.timeout === timeout))
      .toBe(true),
    sentCount: (count: number) => expect.poll(() => sent.length).toBe(count),
    async reply(respond: Respond) {
      await expect.poll(() => waiting.length).toBe(1);
      await waiting.shift()!(respond);
    },
    candidate: () => writing.snapshot().candidates.get(`${PROPOSAL}:${OPERATION}`),
    async close() {
      writing.close();
      await test.close();
    },
  };
}

it("journals candidate input typed during its own edit and the wait of a rate limit against the new Proposal Revision", async () => {
  const session = await openWriting({ rateLimits: 1 });
  try {
    session.writing.capture(candidateEdit(FIRST_REVISION, "Candidate", "!"), "typing");
    await session.waitTimer(250);
    session.fire(250);
    await session.waitTimer(7_000);
    expect(session.writing.canAcceptInput(CANDIDATE)).toBe(true);
    session.tick(10);
    session.writing.capture(candidateEdit(FIRST_REVISION, "Candidate!", " More"), "typing");
    session.fire(7_000);
    await session.sentCount(1);
    session.tick(10);
    session.writing.capture(candidateEdit(FIRST_REVISION, "Candidate! More", "."), "typing");
    expect(session.candidate()).toEqual({ revisions: [FIRST_REVISION], text: "Candidate! More." });

    await session.reply((request, init) => revisedResponse(request, init, SECOND_REVISION, "1"));
    await session.waitTimer(250);
    session.fire(250);
    await session.sentCount(2);
    await session.reply((request, init) => revisedResponse(request, init, THIRD_REVISION, "2"));
    await session.writing.whenIdle();

    expect(session.sent.map(({ request }) => ({ target: request.proposal_target,
      heads: request.expected_proposal_head_revision_ids })))
      .toEqual([FIRST_REVISION, SECOND_REVISION].map((revision) => ({ heads: [revision],
        target: { proposal_id: PROPOSAL, operation_id: OPERATION, revision_id: revision, manuscript_block_id: BLOCK } })));
    expect({ candidate: session.candidate(), saveState: session.writing.snapshot().projection.save_state,
      failures: session.failures }).toEqual({ saveState: "saved", failures: [],
      candidate: { revisions: [FIRST_REVISION, SECOND_REVISION, THIRD_REVISION], text: "Candidate! More." } });
  } finally {
    await session.close();
  }
});

it("sends the Proposal heads of a rebound candidate edit in sorted order", async () => {
  // The head of the other Proposal sorts between the Revision and its successors, so a rebinding in place puts the
  // successor first. The Server compares the ordered list.
  const otherHead = "018f0000-0000-7001-8000-000000000c08";
  const [second, third] = ["018f0000-0000-7001-8000-000000000c09", "018f0000-0000-7001-8000-000000000c0a"];
  const edit = (text: string, prior: string) => ({ ...candidateEdit(FIRST_REVISION, prior, text),
    expectedProposalHeads: [FIRST_REVISION, otherHead] });
  const session = await openWriting();
  try {
    session.writing.capture(edit("!", "Candidate"), "typing");
    await session.waitTimer(250);
    session.fire(250);
    await session.sentCount(1);
    session.tick(10);
    // The input during the request follows the group in the Journal.
    session.writing.capture(edit(" More", "Candidate!"), "typing");
    await session.reply((request, init) => revisedResponse(request, init, second, "1"));
    await session.waitTimer(250);
    session.fire(250);
    await session.sentCount(2);
    await session.reply((request, init) => revisedResponse(request, init, third, "2"));
    await session.writing.whenIdle();
    // The editor still shows the first Revision, so the controller rebinds the edit.
    session.writing.capture(edit(".", "Candidate! More"), "typing");
    await session.waitTimer(250);
    session.fire(250);
    await session.sentCount(3);
    expect({ heads: session.sent.map(({ request }) => request.expected_proposal_head_revision_ids),
      failures: session.failures })
      .toEqual({ heads: [[FIRST_REVISION, otherHead], [otherHead, second], [otherHead, third]], failures: [] });
  } finally {
    await session.close();
  }
});

it.each([["revised its Proposal", "saved", 0], ["is conflicted", "saving", 1]] as const)(
  "counts a candidate follower group that %s by its settlement while the projection base is another Chapter",
  async (_effect, state, count) => {
    const session = await openWriting();
    try {
      session.writing.capture(candidateEdit(FIRST_REVISION, "Candidate", "!"), "typing");
      await session.waitTimer(250);
      session.fire(250);
      await session.sentCount(1);
      session.tick(10);
      session.writing.capture(candidateEdit(FIRST_REVISION, "Candidate!", " More"), "typing");
      await session.reply((request, init) => revisedResponse(request, init, SECOND_REVISION, "1"));
      await session.waitTimer(250);
      session.fire(250);
      await session.sentCount(2);
      await session.reply((request, init) => count === 0
        ? revisedResponse(request, init, THIRD_REVISION, "2") : conflictedResponse(request, init));
      await session.writing.whenIdle();
      const base = session.workspace.session.base_snapshot;
      const chapter = "018f0000-0000-7001-8000-000000000c0b";
      const other = { ...session.workspace, session: { ...session.workspace.session, base_snapshot: { ...base,
        snapshot_id: "018f0000-0000-7001-8000-000000000c0c", chapter_id: chapter, target_refs: [`manuscript:${chapter}`] } } };
      const read = await validateJournalSnapshot(session.workspace, await readJournalSnapshot(session.workspace));
      // A Proposal location of another Chapter writes a new base to the same partition, so the records stay.
      const projection = await rebuildPendingProjection(other, read);
      expect([projection.save_state, projection.unsettled_intent_count]).toEqual([state, count]);
    } finally {
      await session.close();
    }
  });

it("reads a stored group whose Proposal heads an earlier client froze in another order, and changes no byte", async () => {
  const otherHead = "018f0000-0000-7001-8000-000000000c08";
  const second = "018f0000-0000-7001-8000-000000000c09";
  const edit = (text: string, prior: string) => ({ ...candidateEdit(FIRST_REVISION, prior, text),
    expectedProposalHeads: [FIRST_REVISION, otherHead] });
  const session = await openWriting();
  try {
    session.writing.capture(edit("!", "Candidate"), "typing");
    await session.waitTimer(250);
    session.fire(250);
    await session.sentCount(1);
    session.tick(10);
    session.writing.capture(edit(" More", "Candidate!"), "typing");
    await session.reply((request, init) => revisedResponse(request, init, second, "1"));
    await session.waitTimer(250);
    session.fire(250);
    await session.sentCount(2);
    session.writing.close();
    // The rebinding of an earlier client put the successor in the place of the old head.
    const database = session.workspace.database;
    const groups = await new Promise<Record<string, unknown>[]>((resolve) => {
      const request = database.transaction("submission_groups").objectStore("submission_groups").getAll();
      request.onsuccess = () => resolve(request.result as Record<string, unknown>[]);
    });
    const open = groups.find((group) => (group.settlement as { kind: string }).kind === "unsettled")!;
    const body = { ...(open.frozen_request_body as Record<string, unknown>),
      expected_proposal_head_revision_ids: [second, otherHead] };
    const stored = { ...open, frozen_request_body: body,
      frozen_request_digest: await digestApplyAuthorEdit(body as never, crypto) };
    await new Promise<void>((resolve, reject) => {
      const transaction = database.transaction("submission_groups", "readwrite");
      transaction.objectStore("submission_groups").put(stored);
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error);
    });
    await validateJournalSnapshot(session.workspace, await readJournalSnapshot(session.workspace));
    const frozen = await freezeOneIntentSubmission(session.workspace, crypto);
    const after = (await readJournalSnapshot(session.workspace)).groups
      .find((group) => group.journal_submission_group_id === open.journal_submission_group_id);
    expect({ frozen: frozen.journal_submission_group_id, same: JSON.stringify(after) === JSON.stringify(stored) })
      .toEqual({ frozen: open.journal_submission_group_id, same: true });
  } finally {
    await session.close();
  }
});

it("journals a candidate paste after typing against the Revision that the typing settles", async () => {
  const session = await openWriting();
  try {
    session.writing.capture(candidateEdit(FIRST_REVISION, "Candidate", "!"), "typing");
    session.tick(10);
    // The paste is a hard boundary, so it submits the typing first.
    session.writing.capture(candidateEdit(FIRST_REVISION, "Candidate!", " pasted"), "paste");
    await session.reply((request, init) => revisedResponse(request, init, SECOND_REVISION, "1"));
    await session.reply((request, init) => revisedResponse(request, init, THIRD_REVISION, "2"));
    await session.writing.whenIdle();
    expect({ targets: session.sent.map(({ request }) =>
      (request.proposal_target as { revision_id: string }).revision_id), failures: session.failures })
      .toEqual({ targets: [FIRST_REVISION, SECOND_REVISION], failures: [] });
  } finally {
    await session.close();
  }
});

it("counts each settled save of a candidate, which moves no authoritative revision, while the next save waits",
  async () => {
    const session = await openWriting();
    try {
      const shown: [string, string, number][] = [];
      session.writing.subscribe(() => {
        const { projection, settlements } = session.writing.snapshot();
        shown.push([projection.save_state, projection.authoritative_revision_id, settlements]);
      });
      session.writing.capture(candidateEdit(FIRST_REVISION, "Candidate", "!"), "typing");
      session.tick(10);
      session.writing.capture(candidateEdit(FIRST_REVISION, "Candidate!", " pasted"), "paste");
      await session.reply((request, init) => revisedResponse(request, init, SECOND_REVISION, "1"));
      await session.reply((request, init) => revisedResponse(request, init, THIRD_REVISION, "2"));
      await session.writing.whenIdle();

      expect({ revisions: [...new Set(shown.map(([, revision]) => revision))].length,
        savingAfterFirst: shown.some(([state, , settlements]) => state === "saving" && settlements === 1),
        settlements: session.writing.snapshot().settlements })
        .toEqual({ revisions: 1, savingAfterFirst: true, settlements: 2 });
    } finally {
      await session.close();
    }
  });

it("accepts typing in a candidate right after a paste in it, before the Journal append completes", async () => {
  const session = await openWriting();
  try {
    session.writing.capture(candidateEdit(FIRST_REVISION, "Candidate", " pasted"), "paste");
    expect(session.writing.canAcceptInput(CANDIDATE)).toBe(true);
    session.writing.capture(candidateEdit(FIRST_REVISION, "Candidate pasted", "!"), "typing");
    await session.reply((request, init) => revisedResponse(request, init, SECOND_REVISION, "1"));
    await session.waitTimer(250);
    session.fire(250);
    await session.reply((request, init) => revisedResponse(request, init, THIRD_REVISION, "2"));
    await session.writing.whenIdle();
    expect({ targets: session.sent.map(({ request }) =>
      (request.proposal_target as { revision_id: string }).revision_id), text: session.candidate()?.text,
      failures: session.failures })
      .toEqual({ targets: [FIRST_REVISION, SECOND_REVISION], text: "Candidate pasted!", failures: [] });
  } finally {
    await session.close();
  }
});

it("keeps candidate input of the request in the Journal and does not send it after a conflicted candidate edit", async () => {
  const session = await openWriting();
  try {
    session.writing.capture(candidateEdit(FIRST_REVISION, "Candidate", "!"), "typing");
    await session.waitTimer(250);
    session.fire(250);
    await session.sentCount(1);
    session.tick(10);
    session.writing.capture(candidateEdit(FIRST_REVISION, "Candidate!", "?"), "typing");
    await session.reply(conflictedResponse);
    await session.writing.whenIdle();

    await session.writing.flush();
    const { records, groups } = await readJournalSnapshot(session.workspace);
    expect({ requests: session.sent.length, failures: session.failures.map(String),
      saveState: session.writing.snapshot().projection.save_state, held: session.writing.hasIncompleteInput(),
      records: records.length, unsent: records.filter((record) => !groups.some((group) =>
        (group.ordered_coverage ?? []).some((item) => item.local_intent_sequence === record.local_intent_sequence))).length, candidate: session.candidate()?.text,
      accepts: session.writing.canAcceptInput(CANDIDATE) })
      .toEqual({ requests: 1, failures: ["Error: Author Edit requires attention"], saveState: "needs_attention",
        held: false, records: 2, unsent: 1, candidate: "Candidate!?", accepts: false });
  } finally {
    await session.close();
  }
});

it("journals candidate input while the outcome of its earlier edit is unknown, as a record that follows that edit", async () => {
  const session = await openWriting();
  try {
    session.writing.capture(candidateEdit(FIRST_REVISION, "Candidate", "!"), "typing");
    await session.waitTimer(250);
    session.fire(250);
    await session.sentCount(1);
    let releaseQuery!: () => void;
    const query = new Promise<void>((resolve) => { releaseQuery = resolve; });
    let queried = false;
    session.outcomes.push(async () => {
      queried = true;
      await query;
      return STILL_UNKNOWN;
    });
    await session.reply(async () => { throw new TypeError("Failed to fetch"); });
    await expect.poll(() => queried).toBe(true);
    // The author types while the outcome query is in flight.
    session.tick(10);
    session.writing.capture(candidateEdit(FIRST_REVISION, "Candidate!", "?"), "typing");
    await expect.poll(() => session.writing.hasUnjournaledInput()).toBe(false);
    releaseQuery();
    await session.writing.whenIdle();
    // The input enters the Journal at once and follows the unsettled group.
    expect({ held: session.writing.hasIncompleteInput(), records: (await readJournalSnapshot(session.workspace)).records.length,
      saveState: session.writing.snapshot().projection.save_state }).toEqual({ held: false, records: 2, saveState: "saving" });

    const first = session.sent[0]!;
    session.outcomes.push(async () => ({ outcome_kind: "committed",
      response: await revisedResponse(first.request, first.init, SECOND_REVISION, "1") }));
    session.fire(250);
    await session.writing.whenIdle();
    await session.waitTimer(250);
    session.fire(250);
    await session.sentCount(2);
    expect({ held: session.writing.hasIncompleteInput(), target: session.sent[1]!.request.proposal_target, failures: session.failures })
      .toEqual({ held: false, failures: [], target: { proposal_id: PROPOSAL, operation_id: OPERATION,
        revision_id: SECOND_REVISION, manuscript_block_id: BLOCK } });
  } finally {
    await session.close();
  }
});

const ATTENTION = "Error: Author Edit requires attention";
const STILL_UNKNOWN = { outcome_kind: "still_unknown", observation: {
  observation_kind: "admission_committed", command_id: "018f0000-0000-7001-8000-000000000311",
  author_command_admission_id: "018f0000-0000-7001-8000-000000000312", reconciliation_required: true } };

// Each Journal step of an unknown outcome waits for an append that started before it, so the append finds the Journal
// as it read it. The test holds the append after its Journal read, then lets the step of the submission run. A query
// attempt changes only its own store, which an append does not read, so it has no row here.
it.each([
  { step: "the record of the unknown outcome", candidate: false, settlement: "unsettled", strongest: "admission_committed",
    failures: [] },
  { step: "the record of a still-unknown answer", candidate: false, settlement: "unsettled",
    strongest: "admission_committed", failures: [] },
  { step: "the record of a rejected answer", candidate: false, settlement: "outcome_query_rejected_no_admission",
    strongest: undefined, failures: [ATTENTION] },
  { step: "the record of a reconfirmation answer", candidate: false, settlement: "outcome_query_requires_reconfirmation",
    strongest: undefined, failures: [ATTENTION] },
  { step: "the settlement from the query", candidate: true, settlement: "zero_authority_receipt_settled",
    strongest: undefined, failures: [] },
] as const)("keeps an append that started first before $step", async ({ step, candidate, settlement, strongest,
  failures }) => {
  const digests = createPausableDigestCrypto(crypto);
  const session = await openWriting({ cryptoImpl: digests.cryptoImpl });
  try {
    session.writing.capture(candidate ? candidateEdit(FIRST_REVISION, "Candidate", "!") : FIRST_APPEND_EDIT, "typing",
      candidate ? undefined : [{ manuscript_block_id: BLOCK, text: "Base!" }]);
    await session.waitTimer(250);
    session.fire(250);
    await session.sentCount(1);
    let releaseQuery!: () => void;
    const query = new Promise<void>((resolve) => { releaseQuery = resolve; });
    let queried = false;
    const first = session.sent[0]!;
    session.outcomes.push(async () => {
      queried = true;
      await query;
      if (step === "the record of a rejected answer") {
        return { outcome_kind: "rejected", reason: "challenge_expired_unconsumed" };
      }
      if (step === "the record of a reconfirmation answer") {
        return { outcome_kind: "requires_reconfirmation", command_id: "018f0000-0000-7001-8000-000000000311",
          author_command_admission_id: "018f0000-0000-7001-8000-000000000312", reconfirmation_reason: "admission_expired" };
      }
      return step === "the settlement from the query" ? { outcome_kind: "committed",
        response: await revisedResponse(first.request, first.init, SECOND_REVISION, "1") } : STILL_UNKNOWN;
    });
    const refuse = async () => { await session.reply(async () => { throw new TypeError("Failed to fetch"); }); };
    // The record of the unknown outcome comes right after the refusal. The other steps come after the query.
    if (step !== "the record of the unknown outcome") {
      await refuse();
      await expect.poll(() => queried).toBe(true);
    }
    const append = digests.pauseNext();
    session.tick(10);
    session.writing.capture(candidate ? candidateEdit(FIRST_REVISION, "Candidate!", "?") : SECOND_APPEND_EDIT,
      "typing", candidate ? undefined : [{ manuscript_block_id: BLOCK, text: "Base!?" }]);
    await append.reached;
    if (step === "the record of the unknown outcome") await refuse();
    releaseQuery();
    // With no order, the step of the submission writes the Journal in this time.
    await new Promise((resolve) => { setTimeout(resolve, 300); });
    append.release();
    await session.writing.whenIdle();
    const [group] = (await readJournalSnapshot(session.workspace)).groups
      .sort((left, right) => left.covered_sequence_range.first - right.covered_sequence_range.first);
    expect({ failures: session.failures.map(String),
      unjournaled: session.writing.hasUnjournaledInput(), settlement: group?.settlement.kind,
      strongest: (group?.reconciliation as { strongest?: { kind?: string } } | undefined)?.strongest?.kind })
      .toEqual({ failures, unjournaled: false, settlement, strongest });
  } finally {
    await session.close();
  }
});

it("does not install a Journal read that started before newer input", async () => {
  const session = await openWriting();
  try {
    const read = session.writing.refresh();
    session.writing.capture(FIRST_APPEND_EDIT, "typing", [{ manuscript_block_id: BLOCK, text: "Base!" }]);
    await read;
    await session.writing.whenIdle();
    const shown = session.bodies.slice(session.bodies.indexOf("Base!"));
    expect({ shown: [...new Set(shown)], journal: session.writing.snapshot().projection.body, failures: session.failures })
      .toEqual({ shown: ["Base!"], journal: "Base!", failures: [] });
  } finally {
    await session.close();
  }
});

it("shows the first line of a captured edit at once, before the Journal has it", async () => {
  const session = await openWriting();
  try {
    const base = [{ manuscript_block_id: BLOCK, block_kind: "paragraph" as const, text: "Base" }];
    const flush = [{ ...base[0]!, first_line: "flush" as const }];
    session.writing.capture(captureManuscriptChange(base, flush)!, "set_first_line", flush);
    const shown = session.writing.snapshot().projection;
    // A first-line edit is a hard boundary, so its save starts at once.
    await session.sentCount(1);
    expect({ shown: [shown.save_state, shown.blocks], journal: (await rebuildPendingProjection(session.workspace)).blocks,
      failures: session.failures }).toEqual({ shown: ["saving", flush], journal: flush, failures: [] });
  } finally {
    await session.close();
  }
});

it("runs a journaled command after captured input enters the Journal, without a submission", async () => {
  const session = await openWriting();
  try {
    session.writing.setComposing(true);
    expect(await session.writing.runAfterQuiesce("journaled", async () => "ran"))
      .toEqual({ kind: "refused", reason: "incomplete_semantic_intent" });
    session.writing.setComposing(false);
    session.writing.capture(FIRST_APPEND_EDIT, "typing", [{ manuscript_block_id: BLOCK, text: "Base!" }]);
    const quiet = await session.writing.runAfterQuiesce("journaled", async (projection) => projection);
    expect({ quiet, sent: session.sent.length, records: (await readJournalSnapshot(session.workspace)).records.length })
      .toEqual({ quiet: { kind: "ran", result: expect.objectContaining({ body: "Base!", save_state: "saving" }) },
        sent: 0, records: 1 });
  } finally {
    await session.close();
  }
});

/** A letter in the Journal, and a paste that waits in memory for the group of the letter: no submission starts in a composition. */
async function openWithHeldPaste() {
  const session = await openWriting();
  session.writing.setComposing(true);
  session.writing.capture(FIRST_APPEND_EDIT, "typing", [{ manuscript_block_id: BLOCK, text: "Base!" }]);
  session.writing.capture(SECOND_APPEND_EDIT, "paste", [{ manuscript_block_id: BLOCK, text: "Base!?" }]);
  await session.writing.whenIdle();
  session.writing.setComposing(false);
  expect(session.writing.hasIncompleteInput()).toBe(true);
  return session;
}

it("writes the input that waits in memory to the Journal at a settled step (#2591)", async () => {
  const session = await openWithHeldPaste();
  const quiet = session.writing.runAfterQuiesce("settled", async () => "ran");
  // No idle timer fires.
  await session.sentCount(1);
  session.writing.close();
  await session.reply(async () => { throw new TypeError("Failed to fetch"); });
  expect([await quiet, session.writing.hasIncompleteInput()])
    .toEqual([{ kind: "refused", reason: "unsettled_input" }, false]);
  await session.close();
});

it("ends a settled step when a save stopped the editor and input stays in memory (#2591)", async () => {
  const session = await openWriting();
  session.writing.capture(candidateEdit(FIRST_REVISION, "Candidate", "!"), "typing");
  await session.waitTimer(250);
  session.fire(250);
  await session.sentCount(1);
  // The Journal has the answer, and the next step of the save fails. A letter and a paste wait behind that step.
  const { database } = session.workspace;
  const transaction = database.transaction.bind(database);
  database.transaction = ((stores, mode, options) => {
    if (mode !== "readwrite" || ![stores].flat().includes("partitions")) return transaction(stores, mode, options);
    database.transaction = transaction;
    session.writing.capture(FIRST_APPEND_EDIT, "typing", [{ manuscript_block_id: BLOCK, text: "Base!" }]);
    session.writing.capture(SECOND_APPEND_EDIT, "paste", [{ manuscript_block_id: BLOCK, text: "Base!?" }]);
    throw new DOMException("The Journal did not answer", "UnknownError");
  }) as IDBDatabase["transaction"];
  await session.reply((request, init) => revisedResponse(request, init, SECOND_REVISION, "1"));
  await expect.poll(() => session.failures.length).toBe(1);
  await session.writing.whenIdle();
  expect({ held: session.writing.hasIncompleteInput(), quiet: await session.writing.runAfterQuiesce("settled", async () => "ran") })
    .toEqual({ held: true, quiet: { kind: "refused", reason: "journal_unavailable" } });
  await session.close();
});

it.each(["fails", "closes"])("ends a settled step when the editor %s with input in memory (#2591)", async (then) => {
  const session = await openWithHeldPaste();
  if (then === "fails") session.writing.fail(new Error("The Journal took no write"));
  else session.writing.close();
  expect(await session.writing.runAfterQuiesce("settled", async () => "ran"))
    .toEqual({ kind: "refused", reason: "journal_unavailable" });
  await session.close();
});

it("ends input for a catch-up only after an open IME composition ends, and its confirmed text enters the Journal",
  async () => {
    const session = await openWriting();
    try {
      const order: string[] = [];
      session.writing.setComposing(true);
      const composed = session.writing.whenComposed().then(() => {
        order.push("composed");
        session.writing.endInput();
      });
      // An IndexedDB read ends while the composition is open.
      await readJournalSnapshot(session.workspace);
      const open = [...order];
      // The editor captures the confirmed text right after the end of the composition.
      session.writing.setComposing(false);
      session.writing.capture(FIRST_APPEND_EDIT, "typing", [{ manuscript_block_id: BLOCK, text: "Base!" }]);
      order.push("captured");
      await composed;
      await session.writing.whenIdle();
      expect({ open, order, sent: session.sent.length,
        records: (await readJournalSnapshot(session.workspace)).records.length })
        .toEqual({ open: [], order: ["captured", "composed"], sent: 0, records: 1 });
    } finally {
      await session.close();
    }
  });

it("runs a settled command only after the captured input settles", async () => {
  const session = await openWriting();
  try {
    session.writing.capture(candidateEdit(FIRST_REVISION, "Candidate", "!"), "typing");
    const order: string[] = [];
    const quiet = session.writing.runAfterQuiesce("settled", async (projection) => {
      order.push("command");
      return projection.save_state;
    });
    await session.reply(async (request, init) => {
      order.push("settlement");
      return revisedResponse(request, init, SECOND_REVISION, "1");
    });
    expect({ quiet: await quiet, order }).toEqual({ quiet: { kind: "ran", result: "saved" }, order: ["settlement", "command"] });
  } finally {
    await session.close();
  }
});

it("refuses a settled command while the outcome of the input is unknown", async () => {
  const session = await openWriting();
  try {
    session.writing.capture(FIRST_APPEND_EDIT, "typing", [{ manuscript_block_id: BLOCK, text: "Base!" }]);
    session.outcomes.push(async () => ({ outcome_kind: "still_unknown", observation: {
      observation_kind: "admission_committed", command_id: "018f0000-0000-7001-8000-000000000311",
      author_command_admission_id: "018f0000-0000-7001-8000-000000000312", reconciliation_required: true } }));
    const quiet = session.writing.runAfterQuiesce("settled", async () => "ran");
    await session.reply(async () => { throw new TypeError("Failed to fetch"); });
    expect(await quiet).toEqual({ kind: "refused", reason: "unsettled_input" });
  } finally {
    await session.close();
  }
});

it.each(["composition", "capture"] as const)("refuses a quiet command when a %s starts during its Journal read", async (input) => {
  const session = await openWriting();
  try {
    session.writing.capture(FIRST_APPEND_EDIT, "typing", [{ manuscript_block_id: BLOCK, text: "Base!" }]);
    await session.writing.whenIdle();
    const paused = createPausedDigestCrypto(crypto);
    session.workspace.cryptoImpl = paused.cryptoImpl;
    let ran = false;
    const quiet = session.writing.runAfterQuiesce("journaled", async () => { ran = true; });
    await paused.reached;
    if (input === "composition") session.writing.setComposing(true);
    else session.writing.capture(SECOND_APPEND_EDIT, "typing", [{ manuscript_block_id: BLOCK, text: "Base!?" }]);
    paused.release();
    expect({ quiet: await quiet, ran }).toEqual({ quiet: { kind: "refused", reason: "incomplete_semantic_intent" }, ran: false });
    // The Journal append of the later input completes before the test closes the Journal.
    await session.writing.whenIdle();
  } finally {
    await session.close();
  }
});

it("refuses a journaled command when input arrives while it waits for the queue", async () => {
  const session = await openWriting();
  try {
    session.writing.capture(FIRST_APPEND_EDIT, "typing", [{ manuscript_block_id: BLOCK, text: "Base!" }]);
    let ran = false;
    const quiet = session.writing.runAfterQuiesce("journaled", async () => { ran = true; });
    session.writing.capture(SECOND_APPEND_EDIT, "typing", [{ manuscript_block_id: BLOCK, text: "Base!?" }]);
    expect({ quiet: await quiet, ran }).toEqual({ quiet: { kind: "refused", reason: "incomplete_semantic_intent" }, ran: false });
    // The Journal append of the later input completes before the test closes the Journal.
    await session.writing.whenIdle();
  } finally {
    await session.close();
  }
});

/** The Proposal Revision of each request that the Server got. */
function sentRevisions(session: Awaited<ReturnType<typeof openWriting>>) {
  return session.sent.map(({ request }) => (request.proposal_target as { revision_id?: string } | undefined)?.revision_id);
}

/** Holds the submission groups of the Journal, then answers the request. The settlement write of the answer waits. */
async function replyDuringHeldSettlement(session: Awaited<ReturnType<typeof openWriting>>, respond: Respond) {
  const hold = await holdJournalStore(session.workspace.database.name, "submission_groups");
  await session.reply(respond);
  // The time in which the settlement write starts and waits for the hold.
  await new Promise((resolve) => { setTimeout(resolve, 100); });
  return hold;
}

it("writes input that arrives during the write of a conflicted settlement to the Journal, and the editor needs attention", async () => {
  const session = await openWriting();
  try {
    session.writing.capture(FIRST_APPEND_EDIT, "typing", [{ manuscript_block_id: BLOCK, text: "Base!" }]);
    await session.waitTimer(250);
    session.fire(250);
    await session.sentCount(1);
    const hold = await replyDuringHeldSettlement(session, (request, init) => conflictedResponse(request, init));
    session.tick(10);
    session.writing.capture(SECOND_APPEND_EDIT, "typing", [{ manuscript_block_id: BLOCK, text: "Base!?" }]);
    await hold.release();
    await session.writing.whenIdle();
    expect({ failures: session.failures.map(String), held: session.writing.hasIncompleteInput(),
      records: (await readJournalSnapshot(session.workspace)).records.length })
      .toEqual({ failures: [ATTENTION], held: false, records: 2 });
  } finally {
    await session.close();
  }
});

it("binds candidate input that arrives during the write of a proposal_revised settlement to the new Revision", async () => {
  const session = await openWriting();
  try {
    session.writing.capture(candidateEdit(FIRST_REVISION, "Candidate", "!"), "typing");
    await session.waitTimer(250);
    session.fire(250);
    await session.sentCount(1);
    const hold = await replyDuringHeldSettlement(session,
      (request, init) => revisedResponse(request, init, SECOND_REVISION, "1"));
    session.tick(10);
    session.writing.capture(candidateEdit(FIRST_REVISION, "Candidate!", "?"), "typing");
    await hold.release();
    await session.writing.whenIdle();
    await session.waitTimer(250);
    session.fire(250);
    await session.sentCount(2);
    await session.reply((request, init) => revisedResponse(request, init, THIRD_REVISION, "2"));
    await session.writing.whenIdle();
    expect({ failures: session.failures, revisions: sentRevisions(session),
      saveState: session.writing.snapshot().projection.save_state })
      .toEqual({ failures: [], revisions: [FIRST_REVISION, SECOND_REVISION], saveState: "saved" });
  } finally {
    await session.close();
  }
});

it("records the Revision pair of a candidate group that another candidate run follows", async () => {
  const session = await openWriting();
  try {
    session.writing.capture(candidateEdit(FIRST_REVISION, "Candidate", "!"), "typing");
    await session.waitTimer(250);
    session.fire(250);
    await session.sentCount(1);
    // A run of the candidate and then a run of another candidate follow the group in flight.
    session.tick(10);
    session.writing.capture(candidateEdit(FIRST_REVISION, "Candidate!", "?"), "typing");
    session.tick(10);
    session.writing.capture(candidateEdit(OTHER_REVISION, "Other", "!", OTHER_OPERATION), "typing");
    await expect.poll(() => session.writing.hasUnjournaledInput()).toBe(false);
    await session.reply((request, init) => revisedResponse(request, init, SECOND_REVISION, "1"));
    await session.sentCount(2);
    await session.reply((request, init) => revisedResponse(request, init, THIRD_REVISION, "2"));
    await session.waitTimer(250);
    session.fire(250);
    await session.sentCount(3);
    await session.reply((request, init) => revisedResponse(request, init, "018f0000-0000-7001-8000-000000000c08", "3"));
    await session.writing.whenIdle();
    // The editor shows the first Revision of the candidate. The controller binds it to the latest Revision.
    session.tick(10);
    session.writing.capture(candidateEdit(FIRST_REVISION, "Candidate!?", "."), "typing");
    await session.waitTimer(250);
    session.fire(250);
    await session.sentCount(4);
    expect({ failures: session.failures, revisions: sentRevisions(session) })
      .toEqual({ failures: [], revisions: [FIRST_REVISION, SECOND_REVISION, OTHER_REVISION, THIRD_REVISION] });
  } finally {
    await session.close();
  }
});

it("reports no failure of a request that ends after the controller closes", async () => {
  const session = await openWriting();
  try {
    session.writing.capture(FIRST_APPEND_EDIT, "typing", [{ manuscript_block_id: BLOCK, text: "Base!" }]);
    await session.waitTimer(250);
    session.fire(250);
    await session.sentCount(1);
    session.writing.close();
    // The answer does not converge, so the settlement fails.
    await session.reply(async () => ({}));
    await session.writing.whenIdle();
    expect(session.failures).toEqual([]);
  } finally {
    await session.close();
  }
});

// ADR 0153: a closed controller holds no command for a press that showed.
it("takes an ended press off the page, and does not wait for a press that showed after the controller closes", async () => {
  const history = createChapterHistories().of(CHAPTER);
  const session = await openWriting({ history });
  const { writing } = session;
  try {
    const card = (operationId: string) => ({ blockId: BLOCK, operationId, proposalId: PROPOSAL }) as DecidedChange["cards"][number];
    for (const action of ["1", "2"]) {
      history.acts.add(BigInt(action), CHAPTER);
      history.decisions.set(action, { cards: [card(OPERATION)] });
    }
    const undo = writing.undo(undefined, { blockId: BLOCK, candidates: [] });
    const press = () => {
      writing.waiting.hold({ move: "undo", pressed: null });
      writing.showHeld(() => [], () => {});
      expect([writing.waiting.shown, writing.snapshot().undone?.cards.length]).toEqual([1, 2]);
    };
    press();
    // The end of a press takes its change off the page, also when no editor looks at the list again.
    writing.waiting.end("told");
    await expect.poll(() => writing.snapshot().undone?.cards.length).toBe(1);
    press();
    writing.close();
    await undo.catch(() => {});
    writing.endInput();
    let idle = false;
    void writing.whenIdle().then(() => { idle = true; });
    await expect.poll(() => idle).toBe(true);
    // The next editor part has the press.
    expect([writing.waiting.shown, writing.waiting.undoWaits]).toEqual([0, true]);
  } finally {
    await session.close();
  }
});
