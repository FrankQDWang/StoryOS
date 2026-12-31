import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import proposalFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-proposal.json";
import treeFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-manuscript-tree.json";
import deleteChapterFixture from "../../../../generated/golden-wire/storyos-public-release-1/delete-chapter.json";
import updateChapterFixture from "../../../../generated/golden-wire/storyos-public-release-1/update-chapter.json";
import createChapterFixture from "../../../../generated/golden-wire/storyos-public-release-1/create-chapter.json";
import { type BlockProposalInspect, type CreateChapterResponse, type DeleteChapterResponse, StoryOSProtocolError, type UpdateChapterResponse } from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import { tryCommand } from "../../src/command-tries.ts";
import { DECISION_RETRY_LIMIT_MS } from "../../src/decision-request-limit.ts";
import { type ActEnd, createAuthorQueue, isCommand, isDecision, isUndo, type QueueView, type SentRequest, shownWith } from "../../src/author-queue.ts";
import type { Tree } from "../../src/tree-acts.ts";
import { sendTreeCommand, type TreeRequest, type TreeResponse } from "../../src/tree-command.ts";

// The queue of the acts of the author (ADR 0164): each state of an entry against each answer of the Server.

const created = createChapterFixture as CreateChapterResponse & { effect: { kind: "authoritative_applied" } };
const deleted = deleteChapterFixture as DeleteChapterResponse & { effect: { kind: "authoritative_applied" } };
type Titles = { a: string; b: string; c?: string };
const tree = ({ a, b, c }: Titles, revision: string): Tree => ({
  ...treeFixture, snapshot: { ...treeFixture.snapshot, snapshot_kind: "canonical" }, tree_revision: revision,
  volumes: [{ volume_id: "V", title: "V", order: "1", chapters: [
    { chapter_id: "a", title: a, order: "1" }, { chapter_id: "b", title: b, order: "2" },
    ...(c === undefined ? [] : [{ chapter_id: "c", title: c, order: "3" }])] }],
});
const titles = (shown: Tree) => shown.volumes[0]!.chapters.map((chapter) => chapter.title).join(" ");
const problem = (status: number, code: string) => Object.assign(new StoryOSProtocolError(), { code: "command_http_error",
  status, responseBody: JSON.stringify({ schema_id: "storyos.problem.v1", code }) });

type Answer = "applied" | "no_effect" | "refused" | "conflicted" | "4xx" | "no answer" | "lost" | "historical" | "id used";

/**
 * A page with the Chapters `a` and `b`, with their identities as titles, on a Server that gives `answers` in their order
 * and applies each command after them. "lost" applies it and gives no answer: the Server then gives the stored answer for
 * the same key. `other` changes the Server tree before the first answer. A read fails with `readFails`. With `holds`, each
 * send waits for `release`. `c` is the title of one more Chapter.
 */
function page({ answers = [], other, readFails = false, holds = false, c }: {
  answers?: Answer[]; other?: Partial<Titles>; readFails?: boolean; holds?: boolean; c?: string;
} = {}) {
  let now: Titles = { a: "a", b: "b", ...c === undefined ? {} : { c } };
  const stored = new Map<string, TreeResponse>();
  let revision = 3;
  let action = 40;
  let reads = 0;
  let keys = 0;
  const change = (next: Partial<Titles>) => { now = { ...now, ...next }; revision += 1; };
  const sent: string[] = [];
  const ends: Record<string, ActEnd["kind"] | string> = {};
  /** The titles whose end says that no tree came after the failure. */
  const unread: string[] = [];
  const gates: (() => void)[] = [];
  const send = async (request: TreeRequest, key: string, limitMs: number): Promise<TreeResponse> => {
    if (request.kind === "delete-chapter") {
      sent.push(`${key} delete ${request.chapterId} at ${request.expectedTreeRevision}`);
      await new Promise<void>((resolve) => { gates.push(resolve); });
      return { ...deleted, receipt: { ...deleted.receipt, author_action_sequence: String(action += 1) }, effect: { ...deleted.effect, chapter_id: request.chapterId, tree_revision: String(revision += 1) } };
    }
    if (request.kind !== "update-chapter" && request.kind !== "create-chapter") throw new Error(`unexpected ${request.kind}`);
    const target = request.kind === "update-chapter" ? request.chapterId : "c";
    sent.push(`${key} ${target}=${request.title} at ${request.expectedTreeRevision}${limitMs === DECISION_RETRY_LIMIT_MS ? " again" : ""}`);
    if (holds) await new Promise<void>((resolve) => { gates.push(resolve); });
    const answer = answers.shift() ?? (stored.has(key) || request.expectedTreeRevision === String(revision) ? "applied" : "conflicted");
    if (answer === "4xx") throw problem(400, "invalid_request");
    if (answer === "id used") throw problem(409, "identity_exists");
    if (answer === "historical") throw problem(409, "historical_acknowledgement_unavailable");
    if (answer === "no answer") throw new TypeError("Failed to fetch");
    const response = updateChapterFixture as UpdateChapterResponse;
    if (answer === "no_effect") return { ...response, effect: { kind: answer, reason: "unchanged" } };
    if (answer === "refused") return { ...response, effect: { kind: answer, reason: "invalid_title" } };
    if (answer === "conflicted") return { ...response, effect: { kind: answer, reason: "stale_tree_revision" } };
    if (!stored.has(key)) {
      change({ [target]: request.title });
      const receipt = { ...response.receipt, author_action_sequence: String(action += 1) };
      stored.set(key, request.kind === "create-chapter"
        ? { ...created, receipt: { ...created.receipt, author_action_sequence: String(action) },
          effect: { ...created.effect, chapter_id: request.chapterId, tree_revision: String(revision) } }
        : { ...response, receipt, effect: { kind: "authoritative_applied", chapter_id: target, title: request.title,
          order: request.order, tree_revision: String(revision), project_activity_position: "4" } });
    }
    if (answer === "lost") throw new TypeError("Failed to fetch");
    return stored.get(key)!;
  };
  const queue = createAuthorQueue({ started: () => reads, send, newKey: () => `k${keys += 1}`,
    read: () => ({ sequence: reads += 1,
      tree: readFails ? Promise.reject(new TypeError("Failed to fetch")) : Promise.resolve(tree(now, String(revision))) }) });
  queue.take(reads += 1, tree(now, "3"));
  if (other !== undefined) change(other);
  const shown = () => {
    const { confirmed, entries } = queue.snapshot();
    return titles(shownWith(confirmed!, entries));
  };
  /** The view of the page with these steps. It takes the end of each act. */
  const around = (steps: QueueView["steps"], ended: QueueView["ended"] = () => {}) => queue.around({ steps, ended });
  return {
    queue, around, sent, ends, unread, shown, change,
    /** The number of a tree read that starts now. */
    start: () => reads += 1,
    /** One good tree read. */
    read: () => queue.take(reads += 1, tree(now, String(revision))),
    rename: (target: string, before: string, after: string) =>
      queue.add({ kind: "rename", item: "chapter", target, before, after }, (end) => {
        ends[after] = end.kind === "applied" ? `applied ${end.action}` : end.kind;
        if ("treeRead" in end && !end.treeRead) unread.push(after);
      }),
    release: async () => { await vi.waitUntil(() => gates.length > 0); gates.shift()!(); },
    rest: () => vi.waitUntil(() => queue.snapshot().entries.length === 0),
  };
}

const GOES_AT = (revision: number) => ["k1 a=A at 3", `k2 b=B at ${revision}`];
const GOES_ON = (revision: number) => ["k1 a=A at 3", `k2 a=AA at ${revision}`];
/** The first entry renames `a` to `A`. The second one renames `a` to `AA`, which needs the first, or `b` to `B`. */
const ROWS: { name: string; setup: Parameters<typeof page>[0]; first: string;
  needs: { second: string; shown: string; sent: string[] }; free: { second: string; shown: string; sent: string[] } }[] = [
  { name: "applied", setup: {}, first: "applied 41",
    needs: { second: "applied 42", shown: "AA b", sent: GOES_ON(4) }, free: { second: "applied 42", shown: "A B", sent: GOES_AT(4) } },
  { name: "refused", setup: { answers: ["refused"] }, first: "refused",
    needs: { second: "refused", shown: "a b", sent: ["k1 a=A at 3"] }, free: { second: "applied 41", shown: "a B", sent: GOES_AT(3) } },
  { name: "refused with a status 4xx", setup: { answers: ["4xx"] }, first: "unconfirmed",
    needs: { second: "unconfirmed", shown: "a b", sent: ["k1 a=A at 3"] },
    free: { second: "applied 41", shown: "a B", sent: GOES_AT(3) } },
  { name: "conflicted with a later tree of another browser", setup: { other: { b: "b" } }, first: "conflicted",
    needs: { second: "conflicted", shown: "a b", sent: ["k1 a=A at 3"] }, free: { second: "applied 41", shown: "a B", sent: GOES_AT(4) } },
  { name: "conflicted, and the later tree has another title at the second target", setup: { other: { b: "X" } }, first: "conflicted",
    needs: { second: "conflicted", shown: "a X", sent: ["k1 a=A at 3"] },
    free: { second: "conflicted", shown: "a X", sent: ["k1 a=A at 3"] } },
  { name: "with no answer, and the Server does not have it", setup: { answers: ["no answer", "no answer", "no answer"] }, first: "unconfirmed",
    needs: { second: "unconfirmed", shown: "a b", sent: ["k1 a=A at 3", "k1 a=A at 3 again", "k1 a=A at 3 again"] },
    free: { second: "applied 41", shown: "a B", sent: ["k1 a=A at 3", "k1 a=A at 3 again", "k1 a=A at 3 again", "k2 b=B at 3"] } },
  { name: "with no answer, and applied by the request after the tree read", setup: { answers: ["no answer", "no answer"] }, first: "applied 41",
    needs: { second: "applied 42", shown: "AA b", sent: ["k1 a=A at 3", "k1 a=A at 3 again", "k1 a=A at 3 again", "k2 a=AA at 4"] },
    free: { second: "applied 42", shown: "A B", sent: ["k1 a=A at 3", "k1 a=A at 3 again", "k1 a=A at 3 again", "k2 b=B at 4"] } },
  // The request after the tree read gives the Author Action.
  { name: "with a lost answer", setup: { answers: ["lost", "no answer"] }, first: "applied 41",
    needs: { second: "applied 42", shown: "AA b", sent: ["k1 a=A at 3", "k1 a=A at 3 again", "k1 a=A at 3 again", "k2 a=AA at 4"] },
    free: { second: "applied 42", shown: "A B", sent: ["k1 a=A at 3", "k1 a=A at 3 again", "k1 a=A at 3 again", "k2 b=B at 4"] } },
  { name: "with no answer three times, and the read shows it", setup: { answers: ["lost", "no answer", "no answer"] }, first: "applied null",
    needs: { second: "applied 42", shown: "AA b", sent: ["k1 a=A at 3", "k1 a=A at 3 again", "k1 a=A at 3 again", "k2 a=AA at 4"] },
    free: { second: "applied 42", shown: "A B", sent: ["k1 a=A at 3", "k1 a=A at 3 again", "k1 a=A at 3 again", "k2 b=B at 4"] } },
  { name: "with no answer, and the read of the tree fails", setup: { answers: ["no answer", "no answer"], readFails: true }, first: "unconfirmed",
    needs: { second: "unconfirmed", shown: "a b", sent: ["k1 a=A at 3", "k1 a=A at 3 again"] },
    free: { second: "applied 41", shown: "a B", sent: ["k1 a=A at 3", "k1 a=A at 3 again", "k2 b=B at 3"] } },
  { name: "settled before, with an answer that the Server cannot give again", setup: { answers: ["historical"] }, first: "historical",
    needs: { second: "historical", shown: "a b", sent: ["k1 a=A at 3"] }, free: { second: "applied 41", shown: "a B", sent: GOES_AT(3) } },
];

describe("the queue of the acts of the author (ADR 0164)", () => {
  it.each(ROWS)("ends the first entry $name, and then the second one", async ({ setup, first, needs, free }) => {
    for (const [target, before, after, expected] of [["a", "A", "AA", needs], ["b", "b", "B", free]] as const) {
      const at = page(structuredClone(setup));
      at.rename("a", "a", "A");
      at.rename(target, before, after);
      expect(at.shown()).toBe(target === "a" ? "AA b" : "A B");
      await at.rest();
      expect({ first: at.ends.A, second: at.ends[after], shown: at.shown(), sent: at.sent }).toEqual({ first, ...expected });
    }
  });

  it("shows the last title at each moment, and sends one request at a time in the order of the presses", async () => {
    const at = page({ holds: true });
    at.rename("a", "a", "A");
    at.rename("b", "b", "B");
    at.rename("a", "A", "AA");
    const moments: [string, number, number][] = [];
    const look = () => moments.push([at.shown(), at.sent.length, at.queue.snapshot().entries.length]);
    look();
    for (const count of [1, 2, 3]) {
      await vi.waitUntil(() => at.sent.length === count);
      look();
      await at.release();
    }
    await at.rest();
    look();
    expect(moments).toEqual([["AA B", 0, 3], ["AA B", 1, 3], ["AA B", 2, 2], ["AA B", 3, 1], ["AA B", 3, 0]]);
  });

  // A decision is an entry with no title, so the acts of the tree do not see it. Each one has one end.
  it.each([
    { name: "with a result, and one with none", drops: false, view: true, log: ["one after 1 with a B", "one not_saved", "text of one",
      "two after 1 with a B", "two saved", "text of two"] },
    { name: "with no result that ends the ones that wait", drops: true, view: true, log: ["one after 1 with a B", "two not_saved", "text of two",
      "shows two", "one not_saved", "text of one"] },
    { name: "with no view", drops: false, view: false, log: ["one not_saved", "text of one", "two not_saved", "text of two"] },
  ])("does decisions between two commands of the tree $name", async ({ drops, view, log: expected }) => {
    const at = page({ answers: ["refused"] });
    const log: string[] = [];
    const decide = (name: string) => at.queue.decide({ kind: "accept", chapterId: name, operationIds: "*", cards: [],
      target: { proposalId: "p", operationId: "o", revisionId: "r" }, proposal: proposalFixture.proposal as BlockProposalInspect },
    { places: [], flush: async () => true, elsewhere: async () => undefined, end: () => { log.push(`text of ${name}`); } }, (end) => { log.push(`${name} ${end}`); });
    const stop = at.queue.deciding({ dropped: (entries) => { log.push(`shows ${entries.map(({ act }) => act.chapterId).join()}`); },
      run: async ({ act, key }) => {
        log.push(`${act.chapterId} after ${at.sent.length} with ${at.shown()}`);
        if (act.chapterId === "two") { at.queue.change(key, { phase: "released" }); at.queue.change(key, { phase: "applied" }); return; }
        if (drops) at.queue.dropDecisions();
        throw new Error("no result");
      } });
    if (!view) stop();
    at.rename("a", "a", "A");
    decide("one");
    decide("two");
    at.rename("b", "b", "B");
    expect(at.queue.snapshot().entries.map((entry) => isDecision(entry) && entry.phase)).toEqual([false, "waits", "waits", false]);
    await at.rest();
    expect({ log, sent: at.sent, ends: at.ends }).toEqual({ log: expected, sent: ["k1 a=A at 3", "k4 b=B at 3"],
      ends: { A: "refused", B: "applied 41" } });
  });

  // The decision on an Arriving Chapter waits while a display shows that Chapter as arriving, and the entries behind it wait with it.
  const TWO_ENDS = ["two runs", "two not_saved", "text of two"];
  it.each([
    { name: "the open", next: "a display", log: ["one runs", "one not_saved", "text of one", ...TWO_ENDS] },
    { name: "a failed open, or the delete of the Chapter", next: "a display with another Arriving Chapter", log: ["one runs", "one not_saved", "text of one", ...TWO_ENDS] },
    { name: "the last try of the open", next: "not_saved", log: ["one not_saved", "text of one", ...TWO_ENDS] },
    { name: "⌘Z", next: "gone", log: ["one gone", "text of one", ...TWO_ENDS] },
    { name: "the end of the last display", next: "no display", log: ["one not_saved", "text of one", "two not_saved", "text of two"] },
  ] as const)("holds a decision on an Arriving Chapter until $name", async ({ next, log: expected }) => {
    const at = page();
    const log: string[] = [];
    const view = { dropped: () => {}, run: async ({ act }: { act: { chapterId: string } }) => { log.push(`${act.chapterId} runs`); } };
    const waits = async () => { for (let step = 0; step < 9; step += 1) await Promise.resolve(); };
    let stop = at.queue.deciding({ ...view, arriving: "one" });
    for (const name of ["one", "two"]) {
      at.queue.decide({ kind: "accept", chapterId: name, operationIds: "*", cards: [], target: { proposalId: "p", operationId: "o", revisionId: "r" },
        proposal: proposalFixture.proposal as BlockProposalInspect },
      { places: [], flush: async () => true, elsewhere: async () => undefined, end: () => { log.push(`text of ${name}`); } }, (end) => { log.push(`${name} ${end}`); });
    }
    await waits();
    // Each draw ends the view of the one before it and gives a new view.
    stop();
    stop = at.queue.deciding({ ...view, arriving: "one" });
    await waits();
    expect([log, at.queue.snapshot().entries.length]).toEqual([[], 2]);
    if (next === "not_saved" || next === "gone") at.queue.dropDecision(at.queue.snapshot().entries[0]!.key, next);
    else {
      stop();
      if (next !== "no display") at.queue.deciding(next === "a display" ? view : { ...view, arriving: "three" });
    }
    await at.rest();
    expect(log).toEqual(expected);
  });

  it.each([["applied", ["run 41", "saved"]], ["refused", ["not_saved"]], ["no_effect", ["not_saved"]]] as const)(
    "takes a rename back that waited at the press, or nothing: %s", async (answer, expected) => {
    const at = page({ answers: [answer] });
    const log: string[] = [];
    at.queue.undoing(async (entry) => { if (isUndo(entry)) { log.push(`run ${entry.action}`); at.queue.dropUndo(entry.key, "saved"); } });
    at.rename("a", "a", "A");
    at.queue.undo({ move: "undo", at: 1, of: at.queue.snapshot().entries[0]!.key, chapterId: "a", since: 0, closes: false, pressed: null, ended: (end) => { log.push(end); } });
    await at.rest();
    expect(log).toEqual(expected);
  });

  /** Holds each Author Undo until `answer`: the Server took it back with a new state, or it did not. */
  const undoes = (at: ReturnType<typeof page>) => {
    const waiting: ((good: Partial<Titles> | "fails") => void)[] = [];
    at.queue.undoing((entry) => isUndo(entry) ? new Promise<void>((resolve) => {
      waiting.push((good) => {
        if (good !== "fails") {
          at.change(good);
          at.queue.undone(entry.key);
        }
        at.queue.dropUndo(entry.key, good === "fails" ? "not_saved" : "saved");
        resolve();
      });
    }) : Promise.resolve());
    return {
      press: (key: string) => {
        const entry = at.queue.snapshot().entries.filter(isCommand).find((each) => each.key === key);
        at.queue.undo({ move: "undo", at: 1, of: key, back: entry!.back, chapterId: "a", since: 0, closes: false, pressed: null, ended: () => {} });
      },
      answer: async (good: Partial<Titles> | "fails") => { await vi.waitUntil(() => waiting.length > 0); waiting.shift()!(good); },
    };
  };
  it("shows the title of before each of two Author Undos at its press, and an earlier tree read does not bring one back", async () => {
    const at = page({ holds: true });
    const { press, answer } = undoes(at);
    const shown: string[] = [];
    at.queue.subscribe(() => { if (shown.at(-1) !== at.shown()) shown.push(at.shown()); });
    at.rename("a", "a", "A");
    at.rename("a", "A", "AA");
    press("k2");
    press("k1");
    expect(at.shown()).toBe("a b");
    await at.release();
    await at.release();
    const early = at.start();
    await answer({ a: "A" });
    expect([at.queue.take(early, tree({ a: "AA", b: "b" }, "5")), at.shown()]).toEqual([false, "a b"]);
    await answer({ a: "a" });
    await at.rest();
    expect([shown, at.shown()]).toEqual([["A b", "AA b", "A b", "a b"], "a b"]);
  });

  it.each(["applies", "fails"])("does a later rename on the title that shows when the Undo before it %s", async (way) => {
    const at = page({ holds: true });
    const { press, answer } = undoes(at);
    at.rename("a", "a", "A");
    press("k1");
    at.rename("a", "a", "AA");
    expect(at.shown()).toBe("AA b");
    await at.release();
    await answer(way === "fails" ? "fails" : { a: "a" });
    expect(at.shown()).toBe("AA b");
    at.read();
    await at.release();
    await at.rest();
    expect([at.shown(), at.ends]).toEqual(["AA b", { A: "applied 41", AA: "applied 42" }]);
  });

  it("does a later rename when the command below the Undo fails", async () => {
    const at = page({ answers: ["refused"] });
    const { press } = undoes(at);
    at.rename("a", "a", "A");
    press("k1");
    at.rename("a", "a", "AA");
    await at.rest();
    expect([at.shown(), at.ends]).toEqual(["AA b", { A: "refused", AA: "applied 41" }]);
  });

  it.each([["applied", "applied 41", "A b"], ["refused", "refused", "a b"]] as const)(
    "ends a rename one time after its ⌘Z went away before the answer: %s", async (answer, end, shown) => {
      const at = page({ answers: [answer], holds: true });
      const ends: string[] = [];
      at.around((_act, go) => go(), (entry, each) => { ends.push(`${entry.key} ${each.kind}`); });
      const { press } = undoes(at);
      at.rename("a", "a", "A");
      await vi.waitUntil(() => at.sent.length === 1);
      press("k1");
      at.queue.dropUndo(at.queue.snapshot().entries.find(isUndo)!.key, "gone");
      await at.release();
      await at.rest();
      expect([at.sent, at.ends, at.shown(), ends]).toEqual([["k1 a=A at 3"], { A: end }, shown, [`k1 ${answer}`]]);
    });

  it("takes a rename back to the title that the Server had before it, after the Undo below it failed", async () => {
    const at = page();
    const backs: (Tree | undefined)[] = [];
    at.around((_act, go) => go(), ({ back }, end) => { if (end.kind === "applied") backs.push(back?.(at.queue.snapshot().confirmed!)); });
    const { press, answer } = undoes(at);
    at.rename("a", "a", "A");
    press("k1");
    at.rename("a", "a", "AA");
    await answer("fails");
    await at.rest();
    expect(backs.map((tree) => titles(tree!))).toEqual(["a b", "A b"]);
  });

  it("takes a delete back with the title that the Server had, also at a ⌘Z before the answers, after the rename below it failed", async () => {
    const at = page({ answers: ["refused"] });
    const { press } = undoes(at);
    at.rename("b", "b", "B");
    at.queue.add({ kind: "delete", item: "chapter", target: "b" }, () => {});
    press("k2");
    expect(at.shown()).toBe("a B");
    await at.release();
    await vi.waitUntil(() => at.queue.snapshot().entries.length === 1);
    expect([at.shown(), at.queue.snapshot().entries.map((entry) => isUndo(entry) && entry.action !== undefined)]).toEqual(["a b", [true]]);
  });

  it("shows the command again when its Undo goes or fails", async () => {
    const at = page({ holds: true });
    const { press, answer } = undoes(at);
    at.rename("a", "a", "A");
    press("k1");
    at.queue.dropUndo(at.queue.snapshot().entries.find(isUndo)!.key, "gone");
    expect(at.shown()).toBe("A b");
    press("k1");
    expect(at.shown()).toBe("a b");
    await at.release();
    await answer("fails");
    expect(at.shown()).toBe("A b");
  });

  it("rests when the decisions behind an Author Undo end before their turn", async () => {
    const at = page();
    let ends = () => {};
    at.queue.undoing(() => new Promise((resolve) => { ends = () => { resolve(); }; }));
    at.queue.undo({ move: "undo", at: 0, chapterId: undefined, since: 0, closes: true, pressed: null, ended: () => {} });
    at.queue.decide({ kind: "accept", chapterId: "one", operationIds: "*", cards: [], proposal: proposalFixture.proposal as BlockProposalInspect,
      target: { proposalId: "p", operationId: "o", revisionId: "r" } }, { places: [], flush: async () => true, elsewhere: async () => undefined, end: () => {} }, () => {});
    const runs = [at.queue.snapshot().runs];
    await Promise.resolve();
    at.queue.dropDecisions();
    runs.push(at.queue.snapshot().runs);
    ends();
    await at.rest();
    expect(runs).toEqual([true, false]);
  });

  it("ends an entry with no failure when the state after a refusal of the entry that it needs has it", async () => {
    const at = page({ answers: ["refused"] });
    at.rename("a", "a", "A");
    at.rename("a", "A", "a");
    await at.rest();
    expect({ ends: at.ends, sent: at.sent, shown: at.shown() })
      .toEqual({ ends: { A: "refused", a: "applied null" }, sent: ["k1 a=A at 3"], shown: "a b" });
  });

  it("ends an entry that needs an entry which does not fit the read after a failure", async () => {
    const at = page({ answers: ["refused"], other: { b: "X" } });
    at.rename("a", "a", "A");
    at.rename("b", "b", "B");
    // The other browser made the name of the third entry, so the last one fits, but it needs the second one.
    at.rename("b", "B", "X");
    at.rename("b", "X", "Y");
    await at.rest();
    expect({ ends: at.ends, sent: at.sent, shown: at.shown() }).toEqual({
      ends: { A: "refused", B: "conflicted", X: "applied null", Y: "conflicted" }, sent: ["k1 a=A at 3"], shown: "a X" });
  });

  it.each([{ readFails: false, unread: [] }, { readFails: true, unread: ["A"] }])(
    "tells that no tree came after a failure only when the read fails: $readFails", async ({ readFails, unread }) => {
      const at = page({ answers: ["refused"], readFails });
      at.rename("a", "a", "A");
      await at.rest();
      expect({ ends: at.ends, unread: at.unread }).toEqual({ ends: { A: "refused" }, unread });
    });

  it("ends an entry that the Server says changed nothing, with no Author Action", async () => {
    const at = page({ answers: ["no_effect"], other: { a: "A" } });
    at.rename("a", "a", "A");
    await at.rest();
    expect({ ends: at.ends, sent: at.sent }).toEqual({ ends: { A: "applied null" }, sent: ["k1 a=A at 3"] });
  });

  it("ends an entry that does not fit at the read after a refusal, before the entry in front of it goes", async () => {
    const at = page({ answers: ["refused"], holds: true, c: "c" });
    at.rename("a", "a", "A");
    at.rename("b", "b", "B");
    at.rename("c", "c", "C");
    // Another browser renames the third target. The read after the refusal shows it.
    at.change({ c: "X" });
    const shown = new Set<string>();
    at.queue.subscribe(() => { shown.add(at.shown()); });
    await at.release();
    await vi.waitUntil(() => at.sent.length === 2);
    expect({ ends: at.ends, shown: [...shown], sent: at.sent })
      .toEqual({ ends: { A: "refused", C: "conflicted" }, shown: ["a B X"], sent: GOES_AT(4) });
    await at.release();
    await at.rest();
    expect(at.shown()).toBe("a B X");
  });

  it("adds nothing for a title that shows already", async () => {
    const at = page();
    expect([at.rename("a", "a", "a"), at.rename("a", "a", "A"), at.rename("a", "a", "A")]).toEqual([false, true, false]);
    await at.rest();
    expect(at.sent).toEqual(["k1 a=A at 3"]);
  });

  it("ends an entry that another browser did before its turn, and one whose target it changed, with no request", async () => {
    const at = page();
    let begin!: () => void;
    let arrive!: () => void;
    const begins = new Promise<void>((resolve) => { begin = resolve; });
    const turn = new Promise<void>((resolve) => { arrive = resolve; });
    at.around(async (_act, go) => { arrive(); await begins; await go(); });
    at.rename("a", "a", "A");
    at.rename("b", "b", "B");
    await turn;
    expect([at.shown(), at.sent]).toEqual(["A B", []]);
    at.queue.take(at.start(), tree({ a: "A", b: "X" }, "5"));
    begin();
    await at.rest();
    expect({ ends: at.ends, sent: at.sent, shown: at.shown() }).toEqual({ ends: { A: "applied null", B: "conflicted" }, sent: [], shown: "A X" });
  });

  it("sends the next act after the steps of the view, and refuses an act that the view does not send", async () => {
    const at = page();
    const steps: string[] = [];
    at.around(async (act, go) => {
      if (act.kind !== "rename" || act.target === "b") return;
      steps.push(`${act.after} begins, ${at.sent.length} sent`);
      const end = await go();
      // Time for a send that must not go: the queue sends in the tasks after an end.
      for (let task = 0; task < 5; task += 1) await Promise.resolve();
      steps.push(`${act.after} ${end.kind}, ${at.sent.length} sent`);
    });
    at.rename("a", "a", "A");
    at.rename("b", "b", "B");
    at.rename("a", "A", "AA");
    await vi.waitUntil(() => !at.queue.snapshot().runs);
    expect({ steps, ends: at.ends, sent: at.sent, shown: at.shown() }).toEqual({
      steps: ["A begins, 0 sent", "A applied, 1 sent", "AA begins, 1 sent", "AA applied, 2 sent"],
      ends: { A: "applied 41", B: "refused", AA: "applied 42" }, sent: GOES_ON(4).map((line) => line.replace("k2", "k3")), shown: "AA b" });
  });

  it("goes on after steps of the view that fail before the send and after the end", async () => {
    const at = page();
    at.around(async (act, go) => {
      if (act.target === "a") throw new Error("the step before the send fails");
      await go();
      throw new Error("the step after the end fails");
    });
    at.rename("a", "a", "A");
    at.rename("b", "b", "B");
    await vi.waitUntil(() => !at.queue.snapshot().runs);
    expect({ ends: at.ends, shown: at.shown() }).toEqual({ ends: { A: "refused", B: "applied 41" }, shown: "a B" });
  });

  it("gives the end of an act to the view of that moment, and not to the view of the press", async () => {
    const at = page({ holds: true });
    const got: string[] = [];
    const view = (name: string) => at.around(async (_act, go) => { await go(); },
      ({ act }, end) => { got.push(`${name} ${act.target} ${end.kind}, press ${Object.keys(at.ends).length}`); });
    view("first");
    at.rename("a", "a", "A");
    await vi.waitUntil(() => at.sent.length === 1);
    view("second");
    await at.release();
    await at.rest();
    expect(got).toEqual(["second a applied, press 0"]);
  });

  it("takes no tree read during a request, and none from before the landing", async () => {
    const at = page({ holds: true });
    const early = at.start();
    at.rename("a", "a", "A");
    await vi.waitUntil(() => at.sent.length === 1);
    const during = [at.queue.take(early, tree({ a: "A", b: "X" }, "4")), at.queue.take(at.start(), tree({ a: "A", b: "X" }, "4"))];
    expect([during, at.shown()]).toEqual([[false, false], "A b"]);
    await at.release();
    await at.rest();
    expect([at.queue.take(early, tree({ a: "a", b: "b" }, "3")), at.shown()]).toEqual([false, "A b"]);
    expect([at.queue.take(at.start(), tree({ a: "A", b: "Y" }, "4")), at.shown()]).toEqual([true, "A Y"]);
  });

  it.each([
    { name: "a create", act: { kind: "create-chapter", target: "c", firstBlockId: "f", volumeId: "V", title: "New" } as const,
      later: { a: "a", b: "b", c: "New" }, rows: "a b New" },
    { name: "a delete", act: { kind: "delete", item: "chapter", target: "c" } as const, c: "c",
      later: { a: "a", b: "b", c: "c" }, rows: "a b" },
  ])("shows the rows of $name at each moment when a read starts after its send and comes before its answer", async ({ act, c, later, rows }) => {
    const at = page({ holds: true, ...c === undefined ? {} : { c } });
    const moments = new Set<string>();
    const look = () => moments.add(at.shown());
    at.queue.subscribe(look);
    at.queue.add(act, () => {});
    await vi.waitUntil(() => at.sent.length === 1);
    const [first, second] = [at.start(), at.start()];
    const taken = [at.queue.take(first, tree(later, "4"))];
    look();
    await at.release();
    await at.rest();
    // The second read started before the answer too, and it comes after it.
    taken.push(at.queue.take(second, tree(later, "4")));
    look();
    expect({ moments: [...moments], taken }).toEqual({ moments: [rows], taken: [false, false] });
  });

  const CREATE = { kind: "create-chapter", target: "c", firstBlockId: "f", volumeId: "V", title: "New" } as const;
  it.each<{ name: string; setup: Parameters<typeof page>[0]; sent: string[] }>([
    { name: "each answer is lost", setup: { answers: ["lost", "no answer", "no answer"] },
      sent: ["k1 c=New at 3", "k1 c=New at 3 again", "k1 c=New at 3 again"] },
    { name: "the Server has the id with another key", setup: { answers: ["id used"], other: { c: "New" } }, sent: ["k1 c=New at 3"] },
  ])("ends a create as applied when the tree read shows its id: $name", async ({ setup, sent }) => {
    const at = page(structuredClone(setup));
    const ends: ActEnd[] = [];
    at.queue.add(CREATE, (end) => { ends.push(end); });
    await at.rest();
    expect({ ends, sent: at.sent, shown: at.shown() }).toEqual({ ends: [{ kind: "applied", action: null }], sent, shown: "a b New" });
  });

  it("gives the request of a create with no answer to its end, and sends the same request again for it", async () => {
    // The Server applies the create after the tree read.
    const at = page({ answers: ["no answer", "no answer", "lost"] });
    const ends: ActEnd[] = [];
    at.queue.add(CREATE, (end) => { ends.push(end); });
    await at.rest();
    const lost: SentRequest = { key: "k1", request: { kind: "create-chapter", projectId: treeFixture.project_scope.project_id,
      expectedTreeRevision: "3", chapterId: "c", firstBlockId: "f", volumeId: "V", placement: undefined, title: "New" } };
    expect(ends).toEqual([{ kind: "unconfirmed", treeRead: true, lost }]);
    // Other commands go before the author sends the create again.
    at.rename("a", "a", "A");
    await at.rest();
    at.rename("a", "a", "AA");
    await at.rest();
    at.queue.add(CREATE, (end) => { ends.push(end); }, lost);
    await at.rest();
    // The stored answer has the tree revision 4, and the page has 5 and the Chapter.
    expect({ end: ends[1], shown: at.shown(), revision: at.queue.snapshot().confirmed?.tree_revision, sent: at.sent, ends: at.ends })
      .toEqual({ end: { kind: "applied", action: "41" }, shown: "AA b New", revision: "5",
        sent: ["k1 c=New at 3", "k1 c=New at 3 again", "k1 c=New at 3 again", "k2 a=A at 3", "k3 a=AA at 4", "k1 c=New at 3"],
        ends: { A: "conflicted", AA: "applied 42" } });
  });

  it("sends a kept request also when its place is gone from the tree, because only the Server knows its result", async () => {
    const at = page({ answers: ["refused"] });
    const lost: SentRequest = { key: "kept", request: { kind: "create-chapter", projectId: "p", expectedTreeRevision: "3",
      chapterId: "c", firstBlockId: "f", volumeId: "V", placement: { kind: "after", chapter_id: "gone" }, title: "New" } };
    at.rename("a", "a", "A");
    at.queue.add({ kind: "create-chapter", target: "c", firstBlockId: "f", volumeId: "V", placement: { kind: "after", chapter_id: "gone" }, title: "New" },
      (end) => { at.ends.New = end.kind; }, lost);
    await at.rest();
    expect({ sent: at.sent, ends: at.ends }).toEqual({ sent: ["k1 a=A at 3", "kept c=New at 3"], ends: { A: "refused", New: "applied" } });
  });

  it("keeps the lost request of a rename out of the end of the rename that needs it", async () => {
    const at = page({ answers: ["no answer", "no answer"], readFails: true });
    const ends: ActEnd[] = [];
    for (const [before, after] of [["a", "A"], ["A", "AA"]] as const) {
      at.queue.add({ kind: "rename", item: "chapter", target: "a", before, after }, (end) => { ends.push(end); });
    }
    await at.rest();
    expect(ends).toEqual([{ kind: "unconfirmed", treeRead: false, lost: { key: "k1", request: expect.objectContaining({ title: "A" }) as unknown } },
      { kind: "unconfirmed", treeRead: false }]);
  });
});

const realImmediate = setImmediate;
describe("the requests of one entry", () => {
  const unexpected: string[] = [];
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
    expect(unexpected.splice(0)).toEqual([]);
  });
  const REQUEST: TreeRequest = { kind: "update-chapter", projectId: "p", chapterId: "a", title: "A", order: "1", expectedTreeRevision: "3" };
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status,
    headers: { "content-type": "application/json" } });
  /**
   * Sends the entry. The command requests get `answers` in their order, and "hangs" gets no answer until its limit.
   */
  const sends = (answers: (Response | "hangs")[], { reads = false }: { reads?: boolean } = {}) => {
    const commands: { key: string | null; body: string; at: number }[] = [];
    const fetchImpl: typeof fetch = (input, init) => {
      const name = `${init?.method} ${new URL(String(input)).pathname}`;
      if (name !== "PATCH /api/v1/projects/p/chapters/a") {
        unexpected.push(name);
        throw new Error(`Unexpected request: ${name}`);
      }
      commands.push({ key: new Headers(init?.headers).get("idempotency-key"), body: String(init?.body), at: Date.now() });
      const answer = answers.shift()!;
      return answer === "hangs" ? new Promise(() => {}) : Promise.resolve(answer);
    };
    const result = tryCommand((limitMs) =>
      sendTreeCommand({ baseUrl: "https://storyos.test", fetchImpl, cryptoImpl: crypto }, REQUEST, "key", limitMs),
    () => Promise.resolve(reads)).then((end) => "answer" in end ? end.answer.effect.kind : end.lost ? "lost" : "failed");
    return { commands, result };
  };

  /** Waits for `done` with no move of the clock of the test. */
  const until = async (done: () => boolean) => { while (!done()) await new Promise((resolve) => { realImmediate(resolve); }); };
  /** The times of the commands from the start of the test, in seconds. */
  const seconds = (commands: { at: number }[]) => commands.map(({ at }) => at / 1000);
  beforeEach(() => { vi.useFakeTimers({ now: 0 }); });

  it("sends the same request again with the same key after no answer in 10 s, and ends 60 s later", async () => {
    const { commands, result } = sends(["hangs", "hangs"]);
    await until(() => commands.length === 1);
    let ended = false;
    void result.then(() => { ended = true; });
    await vi.advanceTimersByTimeAsync(10_000);
    await until(() => commands.length === 2);
    await vi.advanceTimersByTimeAsync(59_999);
    expect([seconds(commands), ended]).toEqual([[0, 10], false]);
    await vi.advanceTimersByTimeAsync(1);
    expect(await result).toBe("lost");
    expect(commands.map(({ key, body }) => [key, body])).toEqual([["key", commands[0]!.body], ["key", commands[0]!.body]]);
  });

  it("sends the request one more time after the read, with 60 s", async () => {
    const { commands, result } = sends([json({}, 503), json({}, 503), "hangs"], { reads: true });
    await until(() => commands.length === 3);
    let ended = false;
    void result.then(() => { ended = true; });
    await vi.advanceTimersByTimeAsync(59_999);
    expect(ended).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect([await result, commands.length]).toEqual(["lost", 3]);
  });

  it.each([
    { name: "takes the stored answer of the same key after a status 5xx", answers: () => [json({}, 503), json(updateChapterFixture)],
      result: "authoritative_applied", at: [0, 0] },
    { name: "takes the stored answer of the same key after a status 429, which is of another hop",
      answers: () => [json({}, 429), json(updateChapterFixture)], result: "authoritative_applied", at: [0, 0] },
    { name: "sends no second request after a refusal", answers: () => [json({}, 400)], result: "failed", at: [0] },
  ])("$name", async ({ answers, result: expected, at }) => {
    const { commands, result } = sends(answers());
    expect([await result, seconds(commands)]).toEqual([expected, at]);
  });
});
