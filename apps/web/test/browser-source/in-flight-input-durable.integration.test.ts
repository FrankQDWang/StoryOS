import { afterAll, expect, it } from "vitest";
import "../support/short-poll.ts";

import { FIRST_APPEND_EDIT } from "./local-edit-journal-append-fixture.ts";
import { ACTIVE_SESSION_KEY, CANDIDATE_REVISION, PROPOSAL, T0, candidateTyped, openWaitEditor, typed } from "./wait-editor.ts";

const CANDIDATE = { proposalId: PROPOSAL, revisionId: CANDIDATE_REVISION };

afterAll(() => {
  expect(localStorage.getItem(ACTIVE_SESSION_KEY)).toBeNull();
});

it("resolves a flush only after each run that followed a held request is saved", async () => {
  let release!: () => void;
  const authorEditGate = new Promise<void>((resolve) => { release = resolve; });
  const editor = await openWaitEditor({ times: [T0, T0 + 1, T0 + 2],
    authorEditGate });
  try {
    editor.writing.capture(FIRST_APPEND_EDIT, "typing");
    void editor.writing.flush();
    await expect.poll(() => editor.authorEdits.length).toBe(1);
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

// Issue 2561: a record of a candidate after unsaved text of the Chapter stops the catch-up of that text (ADR 0107).
it("accepts the first input in a candidate only while no text of the Chapter waits, also after a reload", async () => {
  const release: (() => void)[] = [];
  const [authorEditGate, secondAuthorEditGate] = [0, 1].map(() =>
    new Promise<void>((resolve) => { release.push(resolve); })) as [Promise<void>, Promise<void>];
  const editor = await openWaitEditor({ times: [T0], authorEditGate,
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
  const editor = await openWaitEditor({ times: [T0],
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
