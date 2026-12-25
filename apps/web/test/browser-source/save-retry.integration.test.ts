import { expect, it } from "vitest";

import type { InputOrigin } from "../../src/editor-types.ts";
import type { InputMark } from "../../src/chapter-edit-history.ts";
import { commitStrongerGroup } from "../../src/author-edit-outcome-reconciliation.ts";
import { readJournalSnapshot } from "../../src/local-edit-journal.ts";
import { beginExactRetry } from "../../src/protected-transport-capsule.ts";
import "../support/short-poll.ts";
import { jsonResponse, requestResult, PROJECT, OWNER } from "./scenario.ts";
import { OPERATION, PROPOSAL, T0, candidateTyped, openWaitEditor, typed } from "./wait-editor.ts";

// Issue 2579: the tries of a save that gets no answer, and the saves of the input that waits behind it.

/**
 * An editor whose Challenge gets no answer while `lost` is true, or HTTP 429 while `limited` is true. The author waits
 * one second before each input, or the time of `after`. The input goes into the Chapter, or into a candidate.
 */
async function openLostEditor(options: Partial<Parameters<typeof openWaitEditor>[0]> = {}, candidate = false, waits429 = false) {
  const network = { lost: true, limited: false };
  let time = T0;
  let pause = 1_000;
  const editor = await openWaitEditor({ firstResult: "applied", noAnswer: () => network.lost,
    rateLimit: () => network.limited, times: [], now: () => time, ...options });
  let body = candidate ? "Candidate" : "Base";
  const live = () => editor.timers.filter((timer) => !timer.cleared);
  return { ...editor, network, live, body: () => body,
    /** The text that the controller shows. */
    shown: () => candidate ? editor.writing.snapshot().candidates.get(`${PROPOSAL}:${OPERATION}`)?.text
      : editor.writing.snapshot().projection.body,
    /** The time that the author waits before the next inputs. */
    after(milliseconds: number) { pause = milliseconds; },
    type(text: string, origin: InputOrigin = "typing", mark?: InputMark) {
      time += pause;
      editor.writing.capture(candidate ? candidateTyped(body, text) : typed(body, text), origin, undefined, mark);
      body = `${body}${text}`;
    },
    /** Takes the last letter back with ⌘Z. */
    undo() {
      const resultingBody = body.slice(0, -1);
      time += pause;
      const edit = { from: resultingBody.length, to: body.length, text: "", resultingBody, inputOrigin: "deletion" as const };
      editor.writing.capture(candidate ? { ...candidateTyped(body, ""), ...edit } : edit, "deletion", undefined, { move: "undo" });
      body = resultingBody;
    },
    /** Runs the one timer that waits, and gives its pause. */
    async next() {
      await editor.writing.whenIdle();
      // During the wait of a 429, input has its own timer, which comes first and sends nothing.
      const [timer, ...others] = live().sort((left, right) => left.timeout - right.timeout);
      expect(others.length).toBeLessThanOrEqual(waits429 ? 1 : 0);
      if (timer === undefined) throw new Error("no timer waits");
      timer.cleared = true;
      timer.callback();
      await editor.writing.whenIdle();
      return timer.timeout;
    } };
}
type LostEditor = Awaited<ReturnType<typeof openLostEditor>>;
const pauses = async (editor: LostEditor, count: number) => {
  const all: number[] = [];
  while (all.length < count) all.push(await editor.next());
  return all;
};
/** With the network, saves all input, and gives the count of the inputs in each save. */
async function saves(editor: LostEditor) {
  Object.assign(editor.network, { lost: false, limited: false });
  await expect.poll(async () => {
    await editor.next();
    return editor.writing.snapshot().projection.save_state;
  }, { timeout: 20_000 }).toBe("saved");
  expect([editor.failures, editor.shown()]).toEqual([[], editor.body()]);
  return editor.authorEdits.map((edit) => edit.units);
}

it("waits longer after each try that gets no answer, and starts again at the short pause after a save and at the event online", async () => {
  const editor = await openLostEditor();
  try {
    editor.type("a");
    // The first pause is that of the input. Then come the pauses between two tries.
    expect(await pauses(editor, 9)).toEqual([250, 250, 500, 1_000, 2_000, 4_000, 5_000, 5_000, 5_000]);
    // Input does not move the next try, and it does not start one more.
    const before = [editor.live(), editor.challengeKeys.length];
    editor.type("b");
    editor.type("c", "composition_confirmation");
    await editor.writing.whenIdle();
    expect([editor.live(), editor.challengeKeys.length]).toEqual(before);

    window.dispatchEvent(new Event("online"));
    await editor.writing.whenIdle();
    expect(editor.challengeKeys.length).toBe(10);
    expect(await pauses(editor, 2)).toEqual([250, 500]);
    expect(new Set(editor.challengeKeys).size).toBe(1);

    expect(await saves(editor)).toEqual([1, 2]);
    editor.network.lost = true;
    editor.type("d");
    expect(await pauses(editor, 3)).toEqual([250, 250, 500]);
  } finally {
    await editor.close();
  }
});

it("sends nothing at the event online when no save waits, and after the close of the editor", async () => {
  const editor = await openLostEditor();
  try {
    window.dispatchEvent(new Event("online"));
    editor.type("a");
    await editor.writing.whenIdle();
    window.dispatchEvent(new Event("online"));
    await editor.writing.whenIdle();
    expect(editor.challengeKeys.length).toBe(0);
    await editor.next();
    editor.writing.close();
    window.dispatchEvent(new Event("online"));
    await editor.writing.whenIdle();
    expect(editor.challengeKeys.length).toBe(1);
  } finally {
    await editor.close();
  }
});

it("tries again while the author writes with an input method, which composes most of the time", async () => {
  const editor = await openLostEditor();
  try {
    editor.type("a");
    expect(await pauses(editor, 3)).toEqual([250, 250, 500]);
    const waiting = editor.live();
    editor.writing.setComposing(true);
    expect(editor.live()).toEqual(waiting);
    expect(await pauses(editor, 1)).toEqual([1_000]);
    expect(editor.challengeKeys.length).toBe(4);
    const next = editor.live();
    editor.type("字", "composition_confirmation");
    editor.writing.setComposing(false);
    editor.writing.setComposing(true);
    await editor.writing.whenIdle();
    expect(editor.live()).toEqual(next);
    // The save that waited settles during the composition. The input after it goes after the composition.
    editor.network.lost = false;
    await editor.next();
    expect([editor.authorEdits.length, editor.live()]).toEqual([1, []]);
    editor.writing.setComposing(false);
    expect(await saves(editor)).toEqual([1, 1]);
  } finally {
    await editor.close();
  }
});

it("saves 300 compositions that waited as two saves of at most 240 inputs", async () => {
  const editor = await openLostEditor();
  try {
    editor.type("a");
    await editor.next();
    for (let index = 0; index < 300; index += 1) {
      editor.type("字", "composition_confirmation");
      // The author types no faster than the Journal writes.
      if (index % 100 === 99) await editor.writing.whenIdle();
    }
    await editor.writing.whenIdle();
    expect([editor.writing.snapshot().projection.save_state, editor.failures,
      (await readJournalSnapshot(editor.workspace)).records.length]).toEqual(["saving", [], 301]);
    expect(await saves(editor)).toEqual([1, 240, 60]);
  } finally {
    await editor.close();
  }
}, 90_000);

/** The inputs after the first save got no answer. The end is the count of the inputs in each save. */
const ORDERS: Record<string, readonly [(editor: LostEditor) => Promise<void> | void, number[]]> = {
  "letters with a pause": [(editor) => { editor.type("b"); editor.type("c"); }, [1, 2]],
  "a paste between letters": [(editor) => { editor.type("b"); editor.type("cd", "paste"); editor.type("e"); }, [1, 3]],
  "a step of ⌘Z between letters": [(editor) => { editor.type("b"); editor.undo(); editor.type("c"); }, [1, 1, 1, 1]],
  "a step of ⌘Z at once after a paste": [(editor) => {
    editor.type("b");
    editor.after(0);
    editor.type("cd", "paste");
    editor.undo();
  }, [1, 2, 1]],
  "a step of ⌘Z, a letter at once, and a letter after a pause": [(editor) => {
    editor.type("b");
    editor.undo();
    editor.after(100);
    editor.type("c");
    editor.after(1_000);
    editor.type("d");
  }, [1, 1, 2, 1]],
  "a step of ⌘Z after a pause when a save of 300 letters started": [async (editor) => {
    editor.after(0);
    for (let index = 0; index < 300; index += 1) {
      editor.type("b");
      if (index % 100 === 99) await editor.writing.whenIdle();
    }
    editor.after(1_000);
    editor.network.lost = false;
    await editor.next();
    expect([editor.authorEdits.length, editor.live().map((timer) => timer.timeout)]).toEqual([1, [250]]);
    editor.undo();
  }, [1, 240, 60, 1]],
  "a step of ⌘Z and a composition with a pause in it, after the first save": [async (editor) => {
    editor.type("b");
    editor.undo();
    editor.network.lost = false;
    await editor.next();
    editor.writing.setComposing(true);
    editor.type("字", "composition_confirmation");
    await editor.writing.whenIdle();
    editor.writing.setComposing(false);
  }, [1, 1, 1, 1]],
};
it.each(Object.keys(ORDERS).flatMap((name) => ["the Chapter", "a candidate"].map((place) => [name, place] as const)))(
  "gives each save its inputs for %s in %s", async (name, place) => {
  const editor = await openLostEditor({}, place === "a candidate");
  try {
    const [act, units] = ORDERS[name]!;
    editor.type("a");
    await editor.next();
    await act(editor);
    expect(await saves(editor)).toEqual(units);
  } finally {
    await editor.close();
  }
}, 60_000);

// A save that changes the text moves the base, so the Journal itself starts a new run after it. A save with no change does not.
it.each(Object.keys(ORDERS).filter((name) => name.includes("save")))("gives each save its inputs after a save with no change for %s", async (name) => {
  const editor = await openLostEditor();
  try {
    const [act, units] = ORDERS[name]!;
    editor.type("");
    await editor.next();
    await act(editor);
    expect(await saves(editor)).toEqual(units);
  } finally {
    await editor.close();
  }
}, 60_000);

// The orders with no save between their inputs.
it.each(Object.keys(ORDERS).filter((name) => !name.includes("save")))("gives each save its inputs during the wait of HTTP 429 for %s", async (name) => {
  const editor = await openLostEditor({}, false, true);
  try {
    const [act, units] = ORDERS[name]!;
    Object.assign(editor.network, { lost: false, limited: true });
    editor.type("a");
    await editor.next();
    expect(editor.live().map((timer) => timer.timeout)).toEqual([7_000]);
    await act(editor);
    await editor.writing.whenIdle();
    expect([editor.challengeKeys.length, (await readJournalSnapshot(editor.workspace)).records.length])
      .toEqual([1, units.reduce((sum, count) => sum + count)]);
    expect(await saves(editor)).toEqual(units);
  } finally {
    await editor.close();
  }
}, 60_000);

it("starts again at the short pause after HTTP 429, which is an answer", async () => {
  const editor = await openLostEditor();
  try {
    editor.type("a");
    expect(await pauses(editor, 4)).toEqual([250, 250, 500, 1_000]);
    Object.assign(editor.network, { lost: false, limited: true });
    expect(await pauses(editor, 1)).toEqual([2_000]);
    Object.assign(editor.network, { lost: true, limited: false });
    // The wait of `Retry-After`, and then the pauses from the start.
    expect(await pauses(editor, 3)).toEqual([7_000, 250, 500]);
  } finally {
    await editor.close();
  }
});

it("tells from the first try with no answer to the answer that the save waits, also while a try runs or ends", async () => {
  const editor = await openLostEditor();
  try {
    editor.type("a");
    await editor.next();
    const waits = [editor.writing.waitsForAnswer()];
    const end = editor.writing.subscribe(() => { waits.push(editor.writing.waitsForAnswer()); });
    await pauses(editor, 2);
    end();
    expect([waits.length > 2, new Set(waits)]).toEqual([true, new Set([true])]);
    await saves(editor);
    expect(editor.writing.waitsForAnswer()).toBe(false);
  } finally {
    await editor.close();
  }
});

it("tries one time at once when an action of the author needs the saved text, and answers that the input is not saved", async () => {
  const editor = await openLostEditor();
  try {
    editor.type("a");
    expect(await pauses(editor, 3)).toEqual([250, 250, 500]);
    const before = editor.challengeKeys.length;
    editor.type("b");
    expect(await editor.writing.runAfterQuiesce("settled", async () => {})).toEqual({ kind: "refused", reason: "unsettled_input" });
    expect([editor.live().map((timer) => timer.timeout), editor.challengeKeys.length]).toEqual([[2_000], before + 1]);
    expect((await readJournalSnapshot(editor.workspace)).records.length).toBe(2);
  } finally {
    await editor.close();
  }
});

type Attempt = { transport_attempt_id: string; attempt_ordinal: number; outcome: { kind: string; evidence?: string };
  attempt_kind: { kind: string; replay_of_transport_attempt_id?: string } };
const attempts = async ({ workspace }: LostEditor) => (await requestResult(workspace.database
  .transaction("transport_attempts", "readonly").objectStore("transport_attempts").getAll()) as Attempt[])
  .sort((left, right) => left.attempt_ordinal - right.attempt_ordinal);
const onlyChallenge = () => jsonResponse({ schema_id: "storyos.query.apply-author-edit-outcome.response.v2",
  correlation_id: "018f0000-0000-7001-8000-000000257901", project_scope: { owner_user_id: OWNER, project_id: PROJECT },
  outcome: { outcome_kind: "still_unknown", observation: { observation_kind: "challenge_issued", expires_at: "2026-08-15T08:05:00.000Z" } } });
/** An editor whose first save did not reach the Server, and whose read of the outcome is held. */
async function openLostSave() {
  let lost = true;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  let asked = 0;
  const editor = await openLostEditor({ noAnswer: () => false, loseEdit: () => lost,
    outcome: async () => { asked += 1; await gate; return onlyChallenge(); } });
  editor.type("a");
  await expect.poll(() => editor.live().length).toBe(1);
  const timer = editor.live()[0]!;
  timer.cleared = true;
  timer.callback();
  await expect.poll(() => asked).toBe(1);
  return { ...editor, release, reach: () => { lost = false; } };
}

it("records each send of the stored request with its first attempt and its end", async () => {
  const editor = await openLostSave();
  try {
    editor.release();
    await editor.writing.whenIdle();
    expect((await attempts(editor)).at(-1)!.outcome).toMatchObject({ kind: "delivery_unknown", evidence: "connection_lost" });
    // A page that closes during a send leaves the attempt with no end.
    const open = { ...(await attempts(editor)).at(-1), outcome: { kind: "in_flight" } };
    await requestResult(editor.workspace.database.transaction("transport_attempts", "readwrite")
      .objectStore("transport_attempts").put(open));
    editor.reach();
    await saves(editor);
    expect(new Set(editor.sends).size).toBe(1);
    const rows = await attempts(editor);
    const first = rows[0]!.transport_attempt_id;
    expect(rows.map(({ attempt_kind, outcome }) => [attempt_kind.kind, attempt_kind.replay_of_transport_attempt_id, outcome.kind, outcome.evidence]))
      .toEqual([["initial", undefined, "delivery_unknown", "connection_lost"],
        ["exact_retry", first, "delivery_unknown", "connection_lost"], ["exact_retry", first, "response_observed", undefined]]);
  } finally {
    await editor.close();
  }
});

it("does not send the stored request again after a failed write of the Journal", async () => {
  const editor = await openLostSave();
  try {
    editor.writing.fail(new Error("The Journal does not write"));
    editor.reach();
    editor.release();
    await editor.writing.whenIdle();
    expect([editor.sends.length, editor.authorEdits.length, (await attempts(editor)).length]).toEqual([1, 0, 1]);
  } finally {
    await editor.close();
  }
});

it("does not send the stored request again when another reader recorded the Admission of the save", async () => {
  const editor = await openLostSave();
  try {
    editor.release();
    await editor.writing.whenIdle();
    const [group] = (await readJournalSnapshot(editor.workspace)).groups;
    expect(group!.reconciliation?.strongest.kind).toBe("challenge_issued");
    await commitStrongerGroup(editor.workspace, { ...group!, reconciliation: { kind: "outcome_query_unresolved", strongest: {
      kind: "admission_committed", command_id: "018f0000-0000-7001-8000-000000257902",
      author_command_admission_id: "018f0000-0000-7001-8000-000000257903", reconciliation_required: true } } });
    const before = await attempts(editor);
    expect(await beginExactRetry(editor.workspace, group!)).toBeUndefined();
    expect(await attempts(editor)).toEqual(before);
  } finally {
    await editor.close();
  }
});
