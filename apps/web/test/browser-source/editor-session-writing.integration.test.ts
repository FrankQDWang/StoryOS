import { expect, it } from "vitest";
import "../support/short-poll.ts";

import { digestApplyAuthorEdit } from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import { createChapterHistories, type ChapterHistory } from "../../src/chapter-edit-history.ts";
import { createEditorSessionWritingController } from "../../src/editor-session-writing.ts";
import type { DecidedChange } from "../../src/undone-decision.ts";
import type { CandidateSelectionEdit } from "../../src/local-edit-journal.ts";
import { captureManuscriptChange } from "../../src/manuscript-doc.ts";
import {
  FIRST_APPEND_EDIT, SECOND_APPEND_EDIT, openJournalAppendTestWorkspace,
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

it("shows the first line of a captured edit at once", async () => {
  const session = await openWriting();
  try {
    const base = [{ manuscript_block_id: BLOCK, block_kind: "paragraph" as const, text: "Base" }];
    const flush = [{ ...base[0]!, first_line: "flush" as const }];
    session.writing.capture(captureManuscriptChange(base, flush)!, "set_first_line", flush);
    const shown = session.writing.snapshot().projection;
    // A first-line edit is a hard boundary, so its save starts at once.
    await session.sentCount(1);
    expect({ shown: [shown.save_state, shown.blocks], failures: session.failures }).toEqual({ shown: ["saving", flush], failures: [] });
  } finally {
    await session.close();
  }
});

it("runs a journaled command after the browser stored the captured input, without a submission", async () => {
  const session = await openWriting();
  try {
    session.writing.setComposing(true);
    expect(await session.writing.runAfterQuiesce("journaled", async () => "ran"))
      .toEqual({ kind: "refused", reason: "incomplete_semantic_intent" });
    session.writing.setComposing(false);
    session.writing.capture(FIRST_APPEND_EDIT, "typing", [{ manuscript_block_id: BLOCK, text: "Base!" }]);
    const quiet = await session.writing.runAfterQuiesce("journaled", async (projection) => projection);
    expect({ quiet, sent: session.sent.length, onlyOnPage: session.writing.hasInputOnlyOnPage() })
      .toEqual({ quiet: { kind: "ran", result: expect.objectContaining({ body: "Base!", save_state: "saving" }) },
        sent: 0, onlyOnPage: false });
  } finally {
    await session.close();
  }
});

/** A letter and a paste that wait: no submission starts in a composition. */
async function openWithPaste() {
  const session = await openWriting();
  session.writing.setComposing(true);
  session.writing.capture(FIRST_APPEND_EDIT, "typing", [{ manuscript_block_id: BLOCK, text: "Base!" }]);
  session.writing.capture(SECOND_APPEND_EDIT, "paste", [{ manuscript_block_id: BLOCK, text: "Base!?" }]);
  await session.writing.whenIdle();
  session.writing.setComposing(false);
  return session;
}

it("sends the input that waits at a settled step, and refuses the step when the save gets no answer (#2591)", async () => {
  const session = await openWithPaste();
  const quiet = session.writing.runAfterQuiesce("settled", async () => "ran");
  // No idle timer fires.
  await session.sentCount(1);
  session.writing.close();
  await session.reply(async () => { throw new TypeError("Failed to fetch"); });
  expect(await quiet).toEqual({ kind: "refused", reason: "unsettled_input" });
  await session.close();
});

it.each(["fails", "closes"])("ends a settled step when the editor %s with input that waits (#2591)", async (then) => {
  const session = await openWithPaste();
  if (then === "fails") session.writing.fail(new Error("The Journal took no write"));
  else session.writing.close();
  expect(await session.writing.runAfterQuiesce("settled", async () => "ran"))
    .toEqual({ kind: "refused", reason: "journal_unavailable" });
  await session.close();
});

it("ends input for a catch-up only after an open IME composition ends, and keeps its confirmed text",
  async () => {
    const session = await openWriting();
    try {
      const order: string[] = [];
      session.writing.setComposing(true);
      const composed = session.writing.whenComposed().then(() => {
        order.push("composed");
        session.writing.endInput();
      });
      await new Promise((resolve) => { setTimeout(resolve, 20); });
      const open = [...order];
      // The editor captures the confirmed text right after the end of the composition.
      session.writing.setComposing(false);
      session.writing.capture(FIRST_APPEND_EDIT, "typing", [{ manuscript_block_id: BLOCK, text: "Base!" }]);
      order.push("captured");
      await composed;
      await session.writing.whenIdle();
      expect({ open, order, sent: session.sent.length, body: session.writing.snapshot().projection.body,
        onlyOnPage: session.writing.hasInputOnlyOnPage() })
        .toEqual({ open: [], order: ["captured", "composed"], sent: 0, body: "Base!", onlyOnPage: false });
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
    const quiet = session.writing.runAfterQuiesce("settled", async () => "ran");
    await session.reply(async () => { throw new TypeError("Failed to fetch"); });
    expect(await quiet).toEqual({ kind: "refused", reason: "unsettled_input" });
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
