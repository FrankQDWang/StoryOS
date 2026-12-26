import { afterAll, expect, it } from "vitest";
import "../support/short-poll.ts";

import type { InputOrigin, PendingEditProjection } from "../../src/editor-types.ts";
import { candidateTextsFromJournal, digestJournalValue, readJournalSnapshot, rebuildPendingProjection, validatePayloadChains }
  from "../../src/local-edit-journal.ts";
import { submitOnePendingAuthorEdit } from "../../src/author-edit-submission.ts";
import { FIRST_APPEND_EDIT, createPausableDigestCrypto, holdJournalStore } from "./local-edit-journal-append-fixture.ts";
import { BLOCK, REVISION } from "./scenario.ts";
import {
  ACTIVE_SESSION_KEY, CANDIDATE_REVISION, OPERATION, OTHER_CHAPTER, PROPOSAL, T0, candidateTyped, openWaitEditor, typed,
} from "./wait-editor.ts";

const CANDIDATE = { proposalId: PROPOSAL, revisionId: CANDIDATE_REVISION };

type WaitEditor = Awaited<ReturnType<typeof openWaitEditor>>;

// These limits only end a hang. A test with 240 Journal records or more needs up to 18 s, and more than 54 s on a busy host.
const JOURNAL_LIMIT = 120_000;
const JOURNAL_TEST_LIMIT = 300_000;

afterAll(() => {
  expect(sessionStorage.getItem(ACTIVE_SESSION_KEY)).toBeNull();
});

/** The projection of a second open of the workspace: the text that a reload, a closed tab, or a crash keeps. */
async function reopenedProjection(editor: WaitEditor): Promise<PendingEditProjection> {
  const reopened = await editor.open();
  try {
    return await rebuildPendingProjection(reopened);
  } finally {
    reopened.database.close();
  }
}

/** The candidate text that a second open of the workspace shows. */
async function reopenedCandidate(editor: WaitEditor): Promise<string | undefined> {
  const reopened = await editor.open();
  try {
    return new Map(await candidateTextsFromJournal(reopened)).get(`${PROPOSAL}:${OPERATION}`)?.text;
  } finally {
    reopened.database.close();
  }
}

/** Fires the idle timers until the editor saved each input, as the time of a pause does. */
async function saveAll(editor: WaitEditor) {
  for (let round = 0; round < 4 && editor.writing.snapshot().projection.save_state !== "saved"; round += 1) {
    await editor.fireIdle();
  }
}

const HELD_REQUESTS = [
  { request: "Command Challenge", gate: "sendGate" },
  { request: "Author Edit", gate: "authorEditGate" },
  { request: "Editor Session", gate: "sessionReadGate" },
] as const;
type Gate = (typeof HELD_REQUESTS)[number]["gate"];

/** True when the held request of `gate` reached the Server. */
function reached(editor: WaitEditor, gate: Gate): boolean {
  if (gate === "sendGate") return editor.sends.length === 1;
  if (gate === "authorEditGate") return editor.authorEdits.length === 1;
  return editor.sessionReads() === 1;
}
const SECOND_INPUTS: { input: string; origin: InputOrigin; text: string }[] = [
  { input: "typing", origin: "typing", text: "乙" },
  { input: "a composition confirmation", origin: "composition_confirmation", text: "乙" },
  { input: "a paste", origin: "paste", text: "粘贴" },
  { input: "a structural command", origin: "split_block", text: "乙" },
];

it.each(HELD_REQUESTS.flatMap((held) => SECOND_INPUTS.map((input) => ({ ...held, ...input }))))(
  "puts $input into the Journal while the $request request is held, and sends each input one time",
  async ({ gate, origin, text }) => {
    let release!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    const editor = await openWaitEditor({ firstResult: "applied", times: [T0, T0 + 1], rateLimit: false, [gate]: held });
    try {
      editor.writing.capture(FIRST_APPEND_EDIT, "typing");
      const flushed = editor.writing.flush();
      await expect.poll(() => reached(editor, gate)).toBe(true);
      editor.writing.capture(typed("Base!", text), origin);

      // Before the release, a second open of the workspace has the two inputs, and no second request went out.
      // During the Editor Session read, the fake Server already has the new head, so a second open finds the Journal
      // behind the Server. There the test reads the Journal of the same workspace.
      await expect.poll(() => gate === "sessionReadGate" ? rebuildPendingProjection(editor.workspace)
        : reopenedProjection(editor), { timeout: 2_000 })
        .toEqual(expect.objectContaining({ body: `Base!${text}`, save_state: "saving", unsettled_intent_count: 2 }));
      expect({ challenges: editor.sends.length, authorEdits: editor.authorEdits.length })
        .toEqual({ challenges: 1, authorEdits: gate === "sendGate" ? 0 : 1 });
      expect(editor.writing.snapshot().projection.save_state).toBe("saving");

      release();
      await flushed;
      await saveAll(editor);
      const keys = editor.authorEdits.map((edit) => edit.key);
      expect({ failures: editor.failures, projection: editor.writing.snapshot().projection,
        authorEdits: editor.authorEdits, sends: editor.sends })
        .toEqual({ failures: [],
          projection: expect.objectContaining({ body: `Base!${text}`, save_state: "saved", unsettled_intent_count: 0 }),
          authorEdits: [
            { key: keys[0], expected: REVISION, units: 1 },
            { key: keys[1], expected: "018f0000-0000-7001-8000-00000000a101", units: 1 },
          ],
          sends: keys });
      expect(new Set(keys).size).toBe(2);
    } finally {
      await editor.close();
    }
  });

it.each(HELD_REQUESTS.slice(0, 2))("puts candidate input into the Journal while the $request request of the "
  + "candidate is held, and sends it one time against the new Proposal Revision", async ({ gate }) => {
  let release!: () => void;
  const held = new Promise<void>((resolve) => { release = resolve; });
  const editor = await openWaitEditor({ firstResult: "applied", times: [T0, T0 + 1], rateLimit: false, [gate]: held });
  try {
    editor.writing.capture(candidateTyped("Candidate", "!"), "typing");
    const flushed = editor.writing.flush();
    await expect.poll(() => reached(editor, gate)).toBe(true);
    editor.writing.capture(candidateTyped("Candidate!", "?"), "typing");

    await expect.poll(() => reopenedCandidate(editor), { timeout: 2_000 }).toBe("Candidate!?");
    expect(editor.authorEdits.length).toBe(gate === "sendGate" ? 0 : 1);

    release();
    await flushed;
    await saveAll(editor);
    const revised = "018f0000-0000-7001-8000-00000000b101";
    expect({ failures: editor.failures, saveState: editor.writing.snapshot().projection.save_state,
      targets: editor.authorEdits.map(({ target, heads }) => ({ target, heads })) })
      .toEqual({ failures: [], saveState: "saved", targets: [
        { target: CANDIDATE_REVISION, heads: [CANDIDATE_REVISION] }, { target: revised, heads: [revised] }] });
  } finally {
    await editor.close();
  }
});

// Each Journal step of a submission waits for an append that started before it, so the append finds the Journal as
// it read it. The test holds the append after its Journal read, then lets the step of the submission run. The applied
// settlement also installs the new base of the session in the same step, after the Editor Session read.
const ORDER_STEPS = [
  { step: "an applied settlement", gate: "sessionReadGate", candidate: false, result: "applied",
    settlement: "applied_receipt_settled" },
  { step: "a proposal_revised settlement", gate: "authorEditGate", candidate: true, result: "applied",
    settlement: "zero_authority_receipt_settled" },
  { step: "a conflicted settlement", gate: "authorEditGate", candidate: false, result: "conflicted",
    settlement: "zero_authority_receipt_settled" },
] as const;

it.each(ORDER_STEPS)("keeps an append that started first before $step", async ({ gate, candidate, result, settlement }) => {
  const digests = createPausableDigestCrypto(crypto);
  let release!: () => void;
  const held = new Promise<void>((resolve) => { release = resolve; });
  const editor = await openWaitEditor({ firstResult: result, times: [T0, T0 + 1], rateLimit: false,
    cryptoImpl: digests.cryptoImpl, [gate]: held });
  try {
    editor.writing.capture(candidate ? candidateTyped("Candidate", "!") : FIRST_APPEND_EDIT, "typing");
    const flushed = editor.writing.flush();
    await expect.poll(() => reached(editor, gate)).toBe(true);
    const append = digests.pauseNext();
    editor.writing.capture(candidate ? candidateTyped("Candidate!", "?") : typed("Base!", "乙"), "typing");
    await append.reached;
    release();
    // With no order, the step of the submission writes the Journal in this time.
    await new Promise((resolve) => { setTimeout(resolve, 300); });
    append.release();
    await flushed;
    await editor.writing.whenIdle();
    const groups = (await readJournalSnapshot(editor.workspace)).groups
      .sort((left, right) => left.covered_sequence_range.first - right.covered_sequence_range.first);
    expect({ failures: editor.failures.map(String), unjournaled: editor.writing.hasUnjournaledInput(),
      settlement: groups[0]?.settlement.kind })
      .toEqual({ failures: result === "conflicted" ? ["Error: Author Edit requires attention"] : [],
        unjournaled: false, settlement });
  } finally {
    await editor.close();
  }
});

it("keeps the input of a held request in the Journal when the controller closes, and the group settles", async () => {
  let release!: () => void;
  const authorEditGate = new Promise<void>((resolve) => { release = resolve; });
  const editor = await openWaitEditor({ firstResult: "applied", times: [T0, T0 + 1], rateLimit: false, authorEditGate });
  try {
    editor.writing.capture(FIRST_APPEND_EDIT, "typing");
    void editor.writing.flush();
    await expect.poll(() => reached(editor, "authorEditGate")).toBe(true);
    editor.writing.capture(typed("Base!", "乙"), "typing");
    await expect.poll(() => editor.writing.hasUnjournaledInput()).toBe(false);
    editor.writing.close();
    release();
    // The Journal steps of the request still run after the close: the group settles, and the input follows it.
    // The fake Server opens a session on the first base only, so the test reads the Journal of the same workspace.
    await expect.poll(() => rebuildPendingProjection(editor.workspace), { timeout: 2_000 })
      .toEqual(expect.objectContaining({ body: "Base!乙", save_state: "saving", unsettled_intent_count: 1,
        authoritative_revision_id: "018f0000-0000-7001-8000-00000000a101" }));
    expect({ failures: editor.failures, authorEdits: editor.authorEdits.length }).toEqual({ failures: [], authorEdits: 1 });
  } finally {
    await editor.close();
  }
});

it("counts only the input in memory in the input bound, and not the group in flight or the records that follow it", async () => {
  let release!: () => void;
  const authorEditGate = new Promise<void>((resolve) => { release = resolve; });
  const editor = await openWaitEditor({ firstResult: "applied", times: [T0], rateLimit: false, authorEditGate });
  try {
    editor.writing.capture(FIRST_APPEND_EDIT, "typing");
    void editor.writing.flush();
    await expect.poll(() => reached(editor, "authorEditGate")).toBe(true);
    let body = "Base!";
    // The Journal writes nothing between two inputs of one call.
    const type = (count: number) => {
      for (let index = 0; index < count; index += 1) {
        const edit = typed(body, "x");
        body = edit.resultingBody;
        editor.writing.capture(edit, "typing", [{ manuscript_block_id: BLOCK, block_kind: "paragraph", text: body }]);
      }
    };
    const inJournal = async () => {
      await expect.poll(() => editor.writing.hasUnjournaledInput(), { timeout: JOURNAL_LIMIT }).toBe(false);
      return (await readJournalSnapshot(editor.workspace)).records.length;
    };
    type(240);
    expect(await inJournal()).toBe(241);
    // The group in flight has 1 record, and 240 records follow it. The bound of 240 starts again at the memory.
    const state = () => [editor.writing.snapshot().inputStopped, editor.writing.snapshot().projection.save_state];
    const [takes, stops] = [[false, "saving"], [true, "needs_attention"]];
    type(240);
    expect(state()).toEqual(takes);
    // Input that comes after the stop, for example the end of a composition, keeps the sign of the stop.
    for (let index = 0; index < 2; index += 1) {
      type(1);
      expect([state(), editor.writing.snapshot().projection.body]).toEqual([stops, body]);
    }
    expect(editor.writing.canAcceptInput(CANDIDATE)).toBe(false);
    const states: unknown[] = [];
    const end = editor.writing.subscribe(() => { states.push(state()); });
    // The input over the bound also enters the Journal, and then the editor takes input again. The stop shows until then.
    expect(await inJournal()).toBe(483);
    end();
    expect([states.slice(0, -1).every((each) => JSON.stringify(each) === JSON.stringify(stops)), states.at(-1)]).toEqual([true, takes]);
    type(1);
    expect([state(), editor.failures]).toEqual([takes, []]);
    release();
    await editor.writing.flush();
    expect([editor.writing.snapshot().projection.body, editor.authorEdits.map((edit) => edit.units)])
      .toEqual([body, [1, 240, 240, 3]]);
  } finally {
    release();
    await editor.close();
  }
}, JOURNAL_TEST_LIMIT);

// Issue 2597: an accepted letter shows, and after the input bound the editor takes no more until the Journal has the input.
it("accepts no letter in a candidate after the input bound", async () => {
  const editor = await openWaitEditor({ firstResult: "applied", times: [T0], rateLimit: false });
  try {
    const accepts: boolean[] = [];
    const stops: boolean[] = [];
    for (let index = 0, body = "Candidate"; index <= 240; index += 1, body = `${body}x`) {
      editor.writing.capture(candidateTyped(body, "x"), "typing");
      accepts.push(editor.writing.canAcceptInput(CANDIDATE));
      stops.push(editor.writing.snapshot().inputStopped);
    }
    expect({ stopped: stops.indexOf(true), refused: accepts.indexOf(false) }).toEqual({ stopped: 240, refused: 240 });
  } finally {
    await editor.close();
  }
}, 60_000);

// Issue 2597: the rule for the text before a run is the same for the Chapter. The head before the run is a save earlier here.
it.each([["the text before it", "Base!?", undefined], ["another text", "BASE!?", "Local Edit Journal is corrupt"]])(
  "checks the start of a run after an applied save: %s", async (_name, start, problem) => {
    const release: (() => void)[] = [];
    const [authorEditGate, secondAuthorEditGate] = [0, 1].map(() =>
      new Promise<void>((resolve) => { release.push(resolve); })) as [Promise<void>, Promise<void>];
    const editor = await openWaitEditor({ firstResult: "applied", times: [T0], rateLimit: false, authorEditGate,
      secondAuthorEditGate });
    try {
      editor.writing.capture(FIRST_APPEND_EDIT, "typing");
      void editor.writing.flush();
      await expect.poll(() => editor.authorEdits.length).toBe(1);
      editor.writing.capture(typed("Base!", "?"), "typing");
      await expect.poll(() => editor.writing.hasUnjournaledInput()).toBe(false);
      release[0]!();
      void editor.writing.flush();
      await expect.poll(() => editor.authorEdits.length).toBe(2);
      editor.writing.capture(typed("Base!?", "."), "typing");
      await expect.poll(() => editor.writing.hasUnjournaledInput()).toBe(false);
      const { records, payloadChains, groups } = await readJournalSnapshot(editor.workspace);
      expect(records.slice(-2).map((record) => record.expected_authoritative_heads[0]))
        .toEqual([REVISION, "018f0000-0000-7001-8000-00000000a101"]);
      const run = payloadChains.find((chain) => chain.payload_chain_id === records.at(-1)!.payload_chain_ref)!;
      run.checkpoint_ref.materialized_payload = start;
      run.ordered_patch_refs[0]!.resulting_payload_digest = await digestJournalValue(`${start}.`, crypto);
      expect(await validatePayloadChains(editor.workspace, records, payloadChains, groups)
        .then(() => undefined, (error: Error) => error.message)).toBe(problem);
    } finally {
      for (const end of release) end();
      await editor.close();
    }
  });

/** Types `count` characters at the end of `body` with no pause, and gives the new body. */
function typeRun(editor: WaitEditor, body: string, count: number, text = "x"): string {
  let current = body;
  for (let index = 0; index < count; index += 1) {
    editor.writing.capture(typed(current, text), "typing");
    current = `${current}${text}`;
  }
  return current;
}

it("keeps typing during the request of a 240-unit group in one undo group and one later request", async () => {
  let release!: () => void;
  const authorEditGate = new Promise<void>((resolve) => { release = resolve; });
  const editor = await openWaitEditor({ firstResult: "applied", times: [T0], rateLimit: false, authorEditGate });
  try {
    const body = typeRun(editor, "Base", 240);
    await expect.poll(() => editor.authorEdits.length, { timeout: JOURNAL_LIMIT }).toBe(1);
    typeRun(editor, body, 3, "y");
    await expect.poll(() => editor.writing.hasUnjournaledInput(), { timeout: JOURNAL_LIMIT }).toBe(false);
    const followers = (await readJournalSnapshot(editor.workspace)).records
      .sort((left, right) => left.local_intent_sequence - right.local_intent_sequence).slice(240);
    release();
    await editor.writing.flush();
    expect({ failures: editor.failures, authorEdits: editor.authorEdits.map((edit) => edit.units),
      undoGroups: new Set(followers.map((record) => record.undo_group_binding.undo_group_id)).size })
      .toEqual({ failures: [], authorEdits: [240, 3], undoGroups: 1 });
  } finally {
    await editor.close();
  }
}, JOURNAL_TEST_LIMIT);

it("does not count a 240-unit group in the input bound while its freeze runs", async () => {
  const digests = createPausableDigestCrypto(crypto);
  let release!: () => void;
  const authorEditGate = new Promise<void>((resolve) => { release = resolve; });
  const editor = await openWaitEditor({ firstResult: "applied", times: [T0], rateLimit: false, authorEditGate,
    cryptoImpl: digests.cryptoImpl });
  try {
    let body = typeRun(editor, "Base", 238);
    await expect.poll(() => editor.writing.hasUnjournaledInput(), { timeout: JOURNAL_LIMIT }).toBe(false);
    const before = digests.count();
    body = typeRun(editor, body, 1);
    await expect.poll(() => editor.writing.hasUnjournaledInput(), { timeout: JOURNAL_LIMIT }).toBe(false);
    // The 240th append makes the digests of one append, and the freeze of the group starts after them.
    const freeze = digests.pauseNext(digests.count() - before);
    body = typeRun(editor, body, 1);
    await freeze.reached;
    editor.writing.capture(typed(body, "y"), "typing");
    const failures = editor.failures.map(String);
    freeze.release();
    release();
    await editor.writing.flush();
    expect({ failures, authorEdits: editor.authorEdits.map((edit) => edit.units),
      saveState: editor.writing.snapshot().projection.save_state })
      .toEqual({ failures: [], authorEdits: [240, 1], saveState: "saved" });
  } finally {
    await editor.close();
  }
}, JOURNAL_TEST_LIMIT);

it("does not count a settled group in the input bound before the controller installs its result", async () => {
  let release!: () => void;
  const authorEditGate = new Promise<void>((resolve) => { release = resolve; });
  let holdNext = false;
  let hold: Awaited<ReturnType<typeof holdJournalStore>> | undefined;
  let held!: () => void;
  const holding = new Promise<void>((resolve) => { held = resolve; });
  const editor = await openWaitEditor({ firstResult: "applied", times: [T0], rateLimit: false, authorEditGate,
    // After the request of the group, the hold stops each Journal read of the controller.
    submitGroup: async (options) => {
      const result = await submitOnePendingAuthorEdit(options);
      if (holdNext) {
        holdNext = false;
        hold = await holdJournalStore(options.workspace.database.name, "intents");
        held();
      }
      return result;
    } });
  try {
    let body = typeRun(editor, "Base", 200);
    await expect.poll(() => editor.writing.hasUnjournaledInput(), { timeout: JOURNAL_LIMIT }).toBe(false);
    const flushed = editor.writing.flush();
    await expect.poll(() => editor.authorEdits.length).toBe(1);
    body = typeRun(editor, body, 40);
    await expect.poll(() => editor.writing.hasUnjournaledInput(), { timeout: JOURNAL_LIMIT }).toBe(false);
    holdNext = true;
    release();
    await holding;
    // The time in which the controller can read the Journal before it installs the result.
    await new Promise((resolve) => { setTimeout(resolve, 100); });
    editor.writing.capture(typed(body, "y"), "typing");
    const failures = editor.failures.map(String);
    await hold!.release();
    await flushed;
    await editor.writing.flush();
    expect({ failures, saveState: editor.writing.snapshot().projection.save_state,
      units: editor.authorEdits.reduce((sum, edit) => sum + edit.units, 0) })
      .toEqual({ failures: [], saveState: "saved", units: 241 });
  } finally {
    await hold?.release();
    await editor.close();
  }
}, JOURNAL_TEST_LIMIT);

it("resolves a flush only after each run that followed a held request is saved", async () => {
  let release!: () => void;
  const authorEditGate = new Promise<void>((resolve) => { release = resolve; });
  const editor = await openWaitEditor({ firstResult: "applied", times: [T0, T0 + 1, T0 + 2], rateLimit: false,
    authorEditGate });
  try {
    editor.writing.capture(FIRST_APPEND_EDIT, "typing");
    void editor.writing.flush();
    await expect.poll(() => reached(editor, "authorEditGate")).toBe(true);
    editor.writing.capture(typed("Base!", "乙"), "composition_confirmation");
    editor.writing.capture(typed("Base!乙", "丙"), "composition_confirmation");
    const flushed = editor.writing.flush();
    release();
    await flushed;
    expect({ failures: editor.failures, projection: editor.writing.snapshot().projection })
      .toEqual({ failures: [],
        projection: expect.objectContaining({ body: "Base!乙丙", save_state: "saved", unsettled_intent_count: 0 }) });
  } finally {
    await editor.close();
  }
});

it("ends the stop of the input bound when a Journal append fails", async () => {
  const digests = createPausableDigestCrypto(crypto);
  const editor = await openWaitEditor({ firstResult: "applied", times: [T0], rateLimit: false, cryptoImpl: digests.cryptoImpl });
  try {
    digests.failNext();
    for (let body = "Base"; body.length < 4 + 241; body += "x") editor.writing.capture(typed(body, "x"), "typing");
    expect(editor.writing.snapshot().inputStopped).toBe(true);
    await expect.poll(() => [...editor.failures.map(String), editor.writing.snapshot().inputStopped]).toEqual(["Error: digest failed", false]);
  } finally {
    await editor.close();
  }
});

it("sends no Author Edit after a Journal append fails between the freeze and the send", async () => {
  const digests = createPausableDigestCrypto(crypto);
  const editor = await openWaitEditor({ firstResult: "applied", times: [T0, T0 + 1], rateLimit: false,
    cryptoImpl: digests.cryptoImpl });
  const { add } = IDBObjectStore.prototype;
  try {
    editor.writing.capture(FIRST_APPEND_EDIT, "typing");
    await expect.poll(() => editor.writing.hasUnjournaledInput()).toBe(false);
    const freeze = digests.pauseNext();
    void editor.writing.flush();
    await freeze.reached;
    IDBObjectStore.prototype.add = function fails(this: IDBObjectStore, ...values: Parameters<typeof add>) {
      if (this.name === "intents") throw new Error("append failed");
      return add.apply(this, values);
    };
    editor.writing.capture(typed("Base!", "乙"), "typing");
    freeze.release();
    await expect.poll(() => editor.failures.length).toBe(1);
    await editor.writing.whenIdle();
    const groups = (await readJournalSnapshot(editor.workspace)).groups.length;
    expect({ failures: editor.failures.map(String), sends: editor.sends.length, groups })
      .toEqual({ failures: ["Error: append failed"], sends: 0, groups: 1 });
  } finally {
    IDBObjectStore.prototype.add = add;
    await editor.close();
  }
});

it("starts a new undo group for input during the request of a run that followed a group", async () => {
  let release!: () => void;
  const authorEditGate = new Promise<void>((resolve) => { release = resolve; });
  let releaseSecond!: () => void;
  const secondAuthorEditGate = new Promise<void>((resolve) => { releaseSecond = resolve; });
  const editor = await openWaitEditor({ firstResult: "applied", times: [T0], rateLimit: false, authorEditGate,
    secondAuthorEditGate });
  try {
    editor.writing.capture(FIRST_APPEND_EDIT, "typing");
    // The flush is a boundary during the request, so the run that follows the group goes right after it.
    const flushed = editor.writing.flush();
    await expect.poll(() => reached(editor, "authorEditGate")).toBe(true);
    editor.writing.capture(typed("Base!", "乙"), "typing");
    await expect.poll(() => editor.writing.hasUnjournaledInput()).toBe(false);
    release();
    // The run that followed the group is the last run. When it waits after the settlement, a pause submits it.
    await expect.poll(() => {
      if (editor.authorEdits.length === 1
        && editor.writing.snapshot().projection.authoritative_revision_id === "018f0000-0000-7001-8000-00000000a101") {
        for (const timer of editor.timers.filter((item) => item.timeout === 250 && !item.cleared)) {
          timer.cleared = true;
          timer.callback();
        }
      }
      return editor.authorEdits.length;
    }).toBe(2);
    editor.writing.capture(typed("Base!乙", "丙"), "typing");
    await expect.poll(() => editor.writing.hasUnjournaledInput()).toBe(false);
    const undoGroups = (await readJournalSnapshot(editor.workspace)).records
      .sort((left, right) => left.local_intent_sequence - right.local_intent_sequence)
      .map((record) => record.undo_group_binding.undo_group_id);
    releaseSecond();
    await flushed;
    await editor.writing.flush();
    expect({ failures: editor.failures, undoGroups: new Set(undoGroups).size }).toEqual({ failures: [], undoGroups: 3 });
  } finally {
    release();
    releaseSecond();
    await editor.close();
  }
});

// Issue 2561: a record of a candidate after unsaved text of the Chapter stops the catch-up of that text (ADR 0107).
it("accepts the first input in a candidate only while no text of the Chapter waits, also after a reload", async () => {
  const release: (() => void)[] = [];
  const [authorEditGate, secondAuthorEditGate] = [0, 1].map(() =>
    new Promise<void>((resolve) => { release.push(resolve); })) as [Promise<void>, Promise<void>];
  const editor = await openWaitEditor({ firstResult: "applied", times: [T0], rateLimit: false, authorEditGate,
    secondAuthorEditGate });
  /** Whether text of the Chapter waits, and whether a candidate takes input. */
  const gate = (writing = editor.writing) => [writing.chapterTextWaits(), writing.canAcceptInput(CANDIDATE)];
  try {
    const gates: Record<string, boolean[]> = { opened: gate() };
    editor.writing.capture(FIRST_APPEND_EDIT, "typing");
    gates.captured = gate();
    await expect.poll(() => editor.writing.hasUnjournaledInput()).toBe(false);
    gates.journaled = gate();
    const later = editor.controller(await editor.open());
    gates.reloaded = gate(later);
    later.close();
    void editor.writing.flush();
    await expect.poll(() => editor.authorEdits.length).toBe(1);
    gates.sent = gate();
    release[0]!();
    await expect.poll(() => editor.writing.snapshot().projection.save_state).toBe("saved");
    gates.saved = gate();
    editor.writing.capture(candidateTyped("Candidate", "!"), "typing");
    gates.candidate = gate();
    // The group of the candidate stays open until the text of the Chapter is in the Journal.
    await expect.poll(() => editor.writing.hasUnjournaledInput()).toBe(false);
    editor.writing.capture(typed("Base!", "?"), "typing");
    gates.after = gate();
    void editor.writing.flush();
    await expect.poll(() => editor.authorEdits.length).toBe(2);
    gates.candidateSent = gate();
    const none = [true, false];
    expect(gates).toEqual({ opened: [false, true], captured: none, journaled: none, reloaded: none, sent: none,
      saved: [false, true], candidate: [false, true], after: none, candidateSent: none });
  } finally {
    for (const end of release) end();
    await editor.close();
  }
});

it("keeps the text of the Chapter unsettled in the Journal through a later record of a candidate", async () => {
  const editor = await openWaitEditor({ firstResult: "applied", times: [T0], rateLimit: false,
    authorEditGate: new Promise<void>(() => {}) });
  try {
    editor.writing.capture(FIRST_APPEND_EDIT, "typing");
    editor.writing.capture(candidateTyped("Candidate", "!"), "typing");
    await expect.poll(() => editor.writing.hasUnjournaledInput()).toBe(false);
    expect(editor.writing.chapterTextWaits()).toBe(true);
  } finally {
    await editor.close();
  }
});
