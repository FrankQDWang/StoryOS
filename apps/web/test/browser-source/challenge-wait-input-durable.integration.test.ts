import { afterAll, expect, it } from "vitest";
import "../support/short-poll.ts";

import type { GetManuscriptTreeResponse }
  from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import treeFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-manuscript-tree.json";
import type { EditorWorkspace } from "../../src/editor-types.ts";
import { candidateTextsFromJournal, journalHasOpenWork, readJournalSnapshot, rebuildPendingProjection }
  from "../../src/local-edit-journal.ts";
import { MAX_WORKING_JOURNAL_ITEMS } from "../../src/journal-working-set.ts";
import { readLocalRecovery, type RemovedChapterText } from "../../src/local-edit-recovery.ts";
import { RECOVERY_PAGE_SIZE, removedChapterKey } from "../../src/local-recovery-record.ts";
import { closeRemovedChapterWork } from "../../src/removed-chapter-work.ts";
import { FIRST_APPEND_EDIT, SECOND_APPEND_EDIT } from "./local-edit-journal-append-fixture.ts";
import { CHAPTER, REVISION } from "./scenario.ts";
import {
  ACTIVE_SESSION_KEY, CANDIDATE_REVISION, OPERATION, OTHER_CHAPTER, PROPOSAL, T0, candidateTyped, openWaitEditor, typed,
} from "./wait-editor.ts";

/** Captures "!?", gets the 429 wait, and then captures "x" and, after an idle pause, "y" during the wait. */
async function typeDuringWait(editor: Awaited<ReturnType<typeof openWaitEditor>>) {
  editor.writing.capture(FIRST_APPEND_EDIT, "typing");
  editor.writing.capture(SECOND_APPEND_EDIT, "typing");
  const flushed = editor.writing.flush();
  await expect.poll(() => editor.timers.some((timer) => timer.timeout === 7_000)).toBe(true);
  editor.writing.capture(typed("Base!?", "x"), "typing");
  editor.writing.capture(typed("Base!?x", "y"), "typing");
  await expect.poll(async () => (await readJournalSnapshot(editor.workspace)).records.length, { timeout: 2_000 }).toBe(4);
  // An async function that returns a promise waits for it, so return the flush in an object.
  return { flushed };
}

const WAIT_TIMES = [T0, T0 + 1, T0 + 2_000, T0 + 4_000];

afterAll(() => {
  expect(sessionStorage.getItem(ACTIVE_SESSION_KEY)).toBeNull();
});

it("saves input of a Challenge wait in the Journal at once and submits it in intent order on the installed base", async () => {
  const editor = await openWaitEditor({ firstResult: "applied", times: WAIT_TIMES });
  try {
    const { flushed } = await typeDuringWait(editor);
    const journal = await readJournalSnapshot(editor.workspace);
    const frozen = journal.groups.map((group) => group.journal_submission_group_id);
    expect({ frozen: frozen.length, follows: journal.records.map((record) => record.follows_submission_group) })
      .toEqual({ frozen: 1, follows: [undefined, undefined,
        { journal_submission_group_id: frozen[0] }, { journal_submission_group_id: frozen[0] }] });

    // A reload during the wait recovers the input of the wait and sends no request.
    const reopened = await editor.open();
    expect({ projection: await rebuildPendingProjection(reopened), challenges: editor.challengeKeys.length,
      authorEdits: editor.authorEdits.length })
      .toEqual({ projection: expect.objectContaining({ body: "Base!?xy", save_state: "saving", unsettled_intent_count: 4 }),
        challenges: 1, authorEdits: 0 });
    reopened.database.close();

    editor.timers.find((timer) => timer.timeout === 7_000)!.callback();
    await flushed;
    for (let round = 0; round < 4 && editor.writing.snapshot().projection.save_state !== "saved"; round += 1) {
      await editor.fireIdle();
    }
    const keys = editor.authorEdits.map((edit) => edit.key);
    expect({ failures: editor.failures, projection: editor.writing.snapshot().projection,
      authorEdits: editor.authorEdits, challengeKeys: editor.challengeKeys })
      .toEqual({ failures: [],
        projection: expect.objectContaining({ body: "Base!?xy", save_state: "saved", unsettled_intent_count: 0 }),
        // Each later group binds the installed head of the group before it.
        authorEdits: [
          { key: editor.challengeKeys[0], expected: REVISION, units: 2 },
          { key: keys[1], expected: "018f0000-0000-7001-8000-00000000a101", units: 1 },
          { key: keys[2], expected: "018f0000-0000-7001-8000-00000000a102", units: 1 },
        ],
        challengeKeys: [keys[0], keys[0], keys[1], keys[2]] });
    expect(new Set(keys).size).toBe(3);
  } finally {
    await editor.close();
  }
});

it("keeps the input of a wait in the Journal with needs_attention when the earlier group is conflicted", async () => {
  const editor = await openWaitEditor({ firstResult: "conflicted", times: WAIT_TIMES });
  try {
    const { flushed } = await typeDuringWait(editor);
    editor.timers.find((timer) => timer.timeout === 7_000)!.callback();
    await flushed;
    await editor.fireIdle();
    expect({ projection: editor.writing.snapshot().projection, authorEdits: editor.authorEdits.length,
      records: (await readJournalSnapshot(editor.workspace)).records.length })
      .toEqual({ projection: expect.objectContaining({ body: "Base!?xy", save_state: "needs_attention" }),
        authorEdits: 1, records: 4 });

    // After a reload, the records of the wait stay in local recovery, and no request sends them.
    editor.writing.close();
    const reopened = await editor.open();
    const recovered = editor.controller(reopened);
    await recovered.flush();
    for (const timer of editor.timers.filter((item) => !item.cleared)) timer.callback();
    await recovered.whenIdle();
    expect({ projection: recovered.snapshot().projection, authorEdits: editor.authorEdits.length,
      challenges: editor.challengeKeys.length })
      .toEqual({ projection: expect.objectContaining({ body: "Base!?xy", save_state: "needs_attention" }),
        authorEdits: 1, challenges: 2 });
    recovered.close();
  } finally {
    await editor.close();
  }
});

// Guard: the bound counts the Journal records only during a wait or while records follow a group.
it("keeps input open when a 240-unit group is in flight without a Challenge wait", async () => {
  let release!: () => void;
  const authorEditGate = new Promise<void>((resolve) => { release = resolve; });
  const editor = await openWaitEditor({ firstResult: "applied", times: [T0], rateLimit: false, authorEditGate });
  try {
    let body = "Base";
    for (let index = 0; index < 240; index += 1) {
      editor.writing.capture(typed(body, "x"), "typing");
      body = `${body}x`;
    }
    await expect.poll(() => editor.authorEdits.length, { timeout: 30_000 }).toBe(1);
    editor.writing.capture(typed(body, "y"), "typing");
    release();
    await editor.writing.flush();
    expect({ failures: editor.failures, projection: editor.writing.snapshot().projection,
      authorEdits: editor.authorEdits.map((edit) => edit.units) })
      .toEqual({ failures: [],
        projection: expect.objectContaining({ body: `${body}y`, save_state: "saved", unsettled_intent_count: 0 }),
        authorEdits: [240, 1] });
  } finally {
    await editor.close();
  }
}, 60_000);

/**
 * Candidate typing "!" gets the 429 wait. During the wait the author types "x" in the candidate, "y" in the Chapter,
 * and "z" in the candidate. Each run follows the candidate group.
 */
async function typeCandidateDuringWait(editor: Awaited<ReturnType<typeof openWaitEditor>>) {
  editor.writing.capture(candidateTyped("Candidate", "!"), "typing");
  const flushed = editor.writing.flush();
  await expect.poll(() => editor.timers.some((timer) => timer.timeout === 7_000)).toBe(true);
  editor.writing.capture(candidateTyped("Candidate!", "x"), "typing");
  editor.writing.capture(typed("Base", "y"), "typing");
  editor.writing.capture(candidateTyped("Candidate!x", "z"), "typing");
  await expect.poll(async () => (await readJournalSnapshot(editor.workspace)).records.length, { timeout: 2_000 }).toBe(4);
  return { flushed };
}

it("saves candidate input of a Challenge wait in the Journal at once and submits it on the Revision of each settlement", async () => {
  const editor = await openWaitEditor({ firstResult: "applied", times: WAIT_TIMES });
  try {
    await typeCandidateDuringWait(editor);
    const journal = await readJournalSnapshot(editor.workspace);
    const frozen = journal.groups.map((group) => group.journal_submission_group_id);
    expect({ frozen: frozen.length, follows: journal.records.map((record) => record.follows_submission_group),
      targets: journal.records.map((record) => record.proposal_target?.revision_id) })
      .toEqual({ frozen: 1, follows: [undefined, ...Array(3).fill({ journal_submission_group_id: frozen[0] })],
        targets: [CANDIDATE_REVISION, CANDIDATE_REVISION, undefined, CANDIDATE_REVISION] });

    // A reload during the wait recovers the candidate and Chapter input of the wait and sends no request.
    editor.writing.close();
    const reopened = await editor.open();
    expect({ projection: await rebuildPendingProjection(reopened), candidates: await candidateTextsFromJournal(reopened),
      challenges: editor.challengeKeys.length, authorEdits: editor.authorEdits.length })
      .toEqual({ projection: expect.objectContaining({ body: "Basey", save_state: "saving", unsettled_intent_count: 4 }),
        candidates: new Map([[`${PROPOSAL}:${OPERATION}`, { revisions: [CANDIDATE_REVISION], text: "Candidate!xz" }]]),
        challenges: 1, authorEdits: 0 });

    // The reopened controller binds each run from the Journal only.
    const recovered = editor.controller(reopened);
    for (let round = 0; round < 8 && recovered.snapshot().projection.save_state !== "saved"; round += 1) {
      for (const timer of editor.timers.filter((item) => item.timeout === 250 && !item.cleared)) {
        timer.cleared = true;
        timer.callback();
      }
      await recovered.whenIdle();
    }
    const keys = editor.authorEdits.map((edit) => edit.key);
    const revised = (index: number) => `018f0000-0000-7001-8000-00000000b1${String(index).padStart(2, "0")}`;
    expect({ failures: editor.failures, projection: recovered.snapshot().projection, authorEdits: editor.authorEdits })
      .toEqual({ failures: [],
        projection: expect.objectContaining({ body: "Basey", save_state: "saved", unsettled_intent_count: 0 }),
        authorEdits: [
          { key: editor.challengeKeys[0], expected: REVISION, units: 1, target: CANDIDATE_REVISION, heads: [CANDIDATE_REVISION] },
          { key: keys[1], expected: REVISION, units: 1, target: revised(1), heads: [revised(1)] },
          { key: keys[2], expected: REVISION, units: 1 },
          { key: keys[3], expected: "018f0000-0000-7001-8000-00000000a103", units: 1, target: revised(2), heads: [revised(2)] },
        ] });
    expect(new Set(keys).size).toBe(4);
    recovered.close();
  } finally {
    await editor.close();
  }
});

// "Not known" 2 of issue 2227: a `proposal_revised` follower does not have the gap of a `no_effect` follower. The last
// candidate follower expects the head after the Chapter group, and the checkpoint of its payload chain keeps the head
// before the wait. The projection resolves a `proposal_revised` group by its effect, with no proof against a head, so
// the save state is `saved`, also in a projection that the Journal builds again.
it("resolves the proposal_revised follower groups of a wait whose chain checkpoint has an earlier head", async () => {
  const editor = await openWaitEditor({ firstResult: "applied", times: WAIT_TIMES });
  try {
    const { flushed } = await typeCandidateDuringWait(editor);
    editor.timers.find((timer) => timer.timeout === 7_000)!.callback();
    await flushed;
    for (let round = 0; round < 8 && editor.writing.snapshot().projection.save_state !== "saved"; round += 1) {
      await editor.fireIdle();
    }
    const journal = await readJournalSnapshot(editor.workspace);
    const last = journal.groups.at(-1)!;
    const lastRecord = journal.records.find((record) =>
      record.local_intent_sequence === last.covered_sequence_range.last)!;
    const chain = journal.payloadChains.find((item) => item.payload_chain_id === lastRecord.payload_chain_ref)!;

    expect({ groups: journal.groups.map((group) => group.settlement.kind === "zero_authority_receipt_settled"
      ? group.settlement.effect.kind : group.settlement.kind),
    follower: lastRecord.follows_submission_group !== undefined,
    heads: { expected: last.frozen_request_body.expected_authoritative_revision_id,
      checkpoint: chain.checkpoint_ref.source_heads },
    save: editor.writing.snapshot().projection.save_state,
    rebuilt: (await rebuildPendingProjection(editor.workspace)).save_state }).toEqual({
      groups: ["proposal_revised", "proposal_revised", "applied_receipt_settled", "proposal_revised"],
      follower: true,
      heads: { expected: "018f0000-0000-7001-8000-00000000a103", checkpoint: [REVISION] },
      save: "saved",
      rebuilt: "saved" });
  } finally {
    await editor.close();
  }
});

it("keeps candidate input of a wait in the Journal with needs_attention when the candidate group is conflicted", async () => {
  const editor = await openWaitEditor({ firstResult: "conflicted", times: WAIT_TIMES });
  try {
    const { flushed } = await typeCandidateDuringWait(editor);
    editor.timers.find((timer) => timer.timeout === 7_000)!.callback();
    await flushed;
    await editor.fireIdle();
    expect({ projection: editor.writing.snapshot().projection, authorEdits: editor.authorEdits.length,
      records: (await readJournalSnapshot(editor.workspace)).records.length })
      .toEqual({ projection: expect.objectContaining({ save_state: "needs_attention" }), authorEdits: 1, records: 4 });

    // After a reload, the records of the wait stay in local recovery, and no request sends them.
    editor.writing.close();
    const reopened = await editor.open();
    const recovered = editor.controller(reopened);
    await recovered.flush();
    for (const timer of editor.timers.filter((item) => !item.cleared)) timer.callback();
    await recovered.whenIdle();
    expect({ projection: recovered.snapshot().projection, authorEdits: editor.authorEdits.length,
      challenges: editor.challengeKeys.length })
      .toEqual({ projection: expect.objectContaining({ body: "Basey", save_state: "needs_attention" }),
        authorEdits: 1, challenges: 2 });
    recovered.close();
  } finally {
    await editor.close();
  }
});

/** A manuscript tree that lists the given Chapters, in one Volume. The test gives it with no request. */
async function tree(chapterIds: string[]): Promise<GetManuscriptTreeResponse> {
  return { ...treeFixture, snapshot: { ...treeFixture.snapshot, snapshot_kind: "canonical" },
    volumes: [{ volume_id: "018f0000-0000-7001-8000-000000000c05", title: "Volume", order: "1",
      chapters: chapterIds.map((chapter_id, index) => ({ chapter_id, title: `Chapter ${index}`, order: String(index + 1) })) }] };
}

/** Installs the base of `workspace` as the active base of its partition, as a catch-up does. */
async function putActiveBase(workspace: EditorWorkspace) {
  const transaction = workspace.database.transaction("metadata", "readwrite");
  transaction.objectStore("metadata").put({ key: `active_base:${workspace.partition.journal_partition_id}`,
    value: workspace.session.base_snapshot });
  await new Promise<void>((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onabort = () => reject(transaction.error);
  });
}

// The settled follower groups of a Chapter change stay open work, and the working set must not keep them for ever.
it("retires the settled candidate follower groups of a Chapter that the tree lists while the base is on another Chapter",
  async () => {
    const editor = await openWaitEditor({ firstResult: "applied", times: WAIT_TIMES });
    try {
      const { flushed } = await typeCandidateDuringWait(editor);
      editor.timers.find((timer) => timer.timeout === 7_000)!.callback();
      await flushed;
      for (let round = 0; round < 8 && editor.writing.snapshot().projection.save_state !== "saved"; round += 1) {
        await editor.fireIdle();
      }
      editor.writing.close();
      // The author goes to Chapter B in the same partition.
      const base = editor.workspace.session.base_snapshot;
      const moved = { ...editor.workspace, session: { ...editor.workspace.session,
        base_snapshot: { ...base, chapter_id: OTHER_CHAPTER } } };
      await putActiveBase(moved);
      const kind = (group: { settlement: { kind: string; effect?: { kind: string } } }) =>
        group.settlement.effect?.kind ?? group.settlement.kind;
      const other = editor.controller(moved);
      // Each append retires the prefix of the working set before it writes its record.
      const append = async (text: string, count: number) => {
        other.capture(typed(`Basey${text.slice(0, -1)}`, text.at(-1)!), "typing");
        await expect.poll(async () => (await readJournalSnapshot(moved)).records
          .filter((record) => record.chapter_object_id === OTHER_CHAPTER).length).toBe(count);
        const { groups, records, workingBoundary } = await readJournalSnapshot(moved);
        return { groups: groups.map(kind), records: records.map((record) => record.chapter_object_id === OTHER_CHAPTER),
          boundary: workingBoundary?.last_sequence };
      };
      // No tree read proves that the Chapter exists, so the closure of a removed Chapter can still need the groups.
      expect(await append("w", 1)).toEqual({ boundary: undefined, records: [false, false, false, false, true],
        groups: ["proposal_revised", "proposal_revised", "applied_receipt_settled", "proposal_revised"] });
      // The open of B reads the tree, which lists the Chapter. The text of the revised Proposal is on the Server.
      expect(await closeRemovedChapterWork(moved, { readTree: () => tree([CHAPTER, OTHER_CHAPTER]) })).toBe(false);
      expect(await append("ww", 2)).toEqual({ boundary: 4, records: [true, true], groups: [] });
      other.close();
      expect(editor.failures).toEqual([]);
    } finally {
      await editor.close();
    }
  });

it("keeps the first line of a lone paragraph in the input of a wait after a reload and after the save", async () => {
  // The run after the frozen group starts from a checkpoint of the text, which keeps the first line (ADR 0126).
  const editor = await openWaitEditor({ firstResult: "applied", times: WAIT_TIMES, firstLine: "flush" });
  try {
    const { flushed } = await typeDuringWait(editor);
    const reopened = await editor.open();
    const reloaded = await rebuildPendingProjection(reopened);
    reopened.database.close();
    editor.timers.find((timer) => timer.timeout === 7_000)!.callback();
    await flushed;
    for (let round = 0; round < 4 && editor.writing.snapshot().projection.save_state !== "saved"; round += 1) {
      await editor.fireIdle();
    }
    const saved = editor.writing.snapshot().projection;
    expect({ reloaded: [reloaded.body, reloaded.blocks.map((block) => block.first_line)],
      saved: [saved.save_state, saved.body, saved.blocks.map((block) => block.first_line)],
      rebuilt: (await rebuildPendingProjection(editor.workspace)).blocks.map((block) => block.first_line) })
      .toEqual({ reloaded: ["Base!?xy", ["flush"]], saved: ["saved", "Base!?xy", ["flush"]], rebuilt: ["flush"] });
  } finally {
    await editor.close();
  }
});

// A Proposal Revision leaves the Chapter as it is, so a no_effect Chapter run after a candidate run of a wait takes
// its head from the group before the candidate group (review of PR 2244).
it("resolves a no_effect Chapter run that follows a candidate run of a wait", async () => {
  const editor = await openWaitEditor({ firstResult: "applied", times: WAIT_TIMES });
  try {
    editor.writing.capture(FIRST_APPEND_EDIT, "typing");
    editor.writing.capture(SECOND_APPEND_EDIT, "typing");
    const flushed = editor.writing.flush();
    await expect.poll(() => editor.timers.some((timer) => timer.timeout === 7_000)).toBe(true);
    editor.writing.capture(candidateTyped("Candidate", "!"), "typing");
    editor.writing.capture(typed("Base!?", "x"), "typing");
    editor.writing.capture({ from: 6, to: 7, text: "", resultingBody: "Base!?", inputOrigin: "deletion" }, "deletion");
    await expect.poll(async () => (await readJournalSnapshot(editor.workspace)).records.length, { timeout: 2_000 })
      .toBe(5);
    editor.timers.find((timer) => timer.timeout === 7_000)!.callback();
    await flushed;
    for (let round = 0; round < 8 && editor.writing.snapshot().projection.save_state !== "saved"; round += 1) {
      await editor.fireIdle();
    }
    const journal = await readJournalSnapshot(editor.workspace);
    // Two later batches: the first group leaves the working set before the second, and the run stays resolved.
    const later = [];
    for (const [text, at] of [["y", T0 + 6_000], ["z", T0 + 8_000]] as const) {
      const body = editor.writing.snapshot().projection.body;
      editor.writing.capture({ ...typed(body, text), createdAt: new Date(at).toISOString() }, "typing");
      await editor.writing.flush();
      later.push([editor.writing.snapshot().projection.body, editor.writing.snapshot().projection.save_state]);
    }

    expect({ later, groups: journal.groups.map((group) => [group.covered_sequence_range,
      group.settlement.kind === "zero_authority_receipt_settled" ? group.settlement.effect.kind : group.settlement.kind,
      group.frozen_request_body.expected_authoritative_revision_id]),
    failures: editor.failures, save: editor.writing.snapshot().projection.save_state,
    rebuilt: (await rebuildPendingProjection(editor.workspace)).save_state }).toEqual({
      groups: [[{ first: 1, last: 2 }, "applied_receipt_settled", REVISION],
        [{ first: 3, last: 3 }, "proposal_revised", "018f0000-0000-7001-8000-00000000a101"],
        [{ first: 4, last: 5 }, "no_effect", "018f0000-0000-7001-8000-00000000a101"]],
      failures: [], save: "saved", rebuilt: "saved", later: [["Base!?y", "saved"], ["Base!?yz", "saved"]] });
  } finally {
    await editor.close();
  }
});

it("closes the proposal_revised follower groups of a wait when the Server removed their Chapter", async () => {
  const editor = await openWaitEditor({ firstResult: "applied", times: WAIT_TIMES, conflictedEdit: 6 });
  try {
    const { flushed } = await typeCandidateDuringWait(editor);
    editor.timers.find((timer) => timer.timeout === 7_000)!.callback();
    await flushed;
    for (let round = 0; round < 8 && editor.writing.snapshot().projection.save_state !== "saved"; round += 1) {
      await editor.fireIdle();
    }
    editor.writing.close();
    // The Server deleted the Chapter and moved the Editor Session to Chapter B (issue 2211).
    const base = editor.workspace.session.base_snapshot;
    const moved = { ...editor.workspace, session: { ...editor.workspace.session,
      base_snapshot: { ...base, chapter_id: OTHER_CHAPTER } } };
    await putActiveBase(moved);
    const read = () => Promise.all([rebuildPendingProjection(moved), candidateTextsFromJournal(moved),
      readJournalSnapshot(moved), readLocalRecovery(moved)]);
    const [openProjection, openCandidates, { groups }] = await read();
    expect({ save: openProjection.save_state, unsettled: openProjection.unsettled_intent_count,
      candidates: [...openCandidates.keys()],
      groups: groups.map((group) => group.settlement.kind === "zero_authority_receipt_settled"
        ? group.settlement.effect.kind : group.settlement.kind) })
      // The groups revised their Proposal, so no record of them waits for a request. They stay open work, and the
      // closure reads them (ADR 0036).
      .toEqual({ save: "saved", unsettled: 0, candidates: [`${PROPOSAL}:${OPERATION}`],
        groups: ["proposal_revised", "proposal_revised", "applied_receipt_settled", "proposal_revised"] });
    expect(await journalHasOpenWork(moved)).toBe(true);

    // A tree that lists the Chapter is an ordinary switch and changes nothing.
    await closeRemovedChapterWork(moved, { readTree: () => tree([CHAPTER, OTHER_CHAPTER]) });
    expect((await read())[3]).toEqual([]);

    await closeRemovedChapterWork(moved, { readTree: () => tree([OTHER_CHAPTER]) });
    const [projection, candidates, , recovery] = await read();
    expect({ save: projection.save_state, unsettled: projection.unsettled_intent_count, candidates: candidates.size,
      open: await journalHasOpenWork(moved),
      recovery: recovery.map((item) => item.disposition === "retained_from_removed_chapter"
        ? [item.chapter_id, item.proposal_target?.proposal_id, item.text] : item.disposition) })
      // The Server collected the Chapter text "Basey", so only the candidate text shows.
      .toEqual({ save: "saved", unsettled: 0, candidates: 0, open: false,
        recovery: [[CHAPTER, PROPOSAL, "Candidate!xz"]] });

    // An Author Undo restores the Chapter, and the author types in it again. The closure closed only the records that
    // it read, so the new input is saved.
    await putActiveBase(editor.workspace);
    const restored = editor.controller(editor.workspace);
    restored.capture(typed("Basey", "w"), "typing");
    for (let round = 0; round < 4 && restored.snapshot().projection.save_state !== "saved"; round += 1) {
      for (const timer of editor.timers.filter((item) => item.timeout === 250 && !item.cleared)) {
        timer.cleared = true;
        timer.callback();
      }
      await restored.whenIdle();
    }
    expect({ failures: editor.failures, projection: restored.snapshot().projection, authorEdits: editor.authorEdits.length })
      .toEqual({ failures: [], projection: expect.objectContaining({ body: "Baseyw", save_state: "saved" }),
        authorEdits: 5 });

    // The author edits the candidate again and gets a conflict, and another Editor Session deletes the Chapter again.
    // The second closure keeps the text of the first closure.
    restored.capture(candidateTyped("Candidate!xz", "q"), "typing");
    for (let round = 0; round < 4 && editor.authorEdits.length < 6; round += 1) {
      for (const timer of editor.timers.filter((item) => item.timeout === 250 && !item.cleared)) {
        timer.cleared = true;
        timer.callback();
      }
      await restored.whenIdle();
    }
    restored.close();
    await putActiveBase(moved);
    await closeRemovedChapterWork(moved, { readTree: () => tree([OTHER_CHAPTER]) });
    expect((await readLocalRecovery(moved)).map((item) => item.disposition === "retained_from_removed_chapter"
      ? [item.closed_through_sequence, item.proposal_target?.proposal_id, item.text] : item.disposition))
      .toEqual([[4, PROPOSAL, "Candidate!xz"], [6, PROPOSAL, "Candidate!xzq"]]);

    // The rows of removed Chapters stay after their records leave, and more of them than the working set limit do not
    // stop a read of the Journal or of the recovery list.
    const transaction = moved.database.transaction("metadata", "readwrite");
    for (let index = 0; index <= MAX_WORKING_JOURNAL_ITEMS; index += 1) {
      const row: RemovedChapterText = { disposition: "retained_from_removed_chapter", format_version: 1,
        project_scope: moved.partition.project_scope, journal_partition_id: moved.partition.journal_partition_id,
        chapter_id: `018f0000-0000-7001-8000-${String(index).padStart(12, "0")}`, text: String(index),
        closed_through_sequence: 1 };
      transaction.objectStore("metadata").put({ key: removedChapterKey(row), value: row });
    }
    await new Promise<void>((resolve, reject) => {
      transaction.oncomplete = () => resolve();
      transaction.onabort = () => reject(transaction.error);
    });
    expect({ save: (await rebuildPendingProjection(moved)).save_state, open: await journalHasOpenWork(moved),
      page: (await readLocalRecovery(moved)).length }).toEqual({ save: "saved", open: false, page: RECOVERY_PAGE_SIZE });
  } finally {
    await editor.close();
  }
});
