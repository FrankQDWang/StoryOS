import { describe, expect, it } from "vitest";

import type { Entry } from "../../src/author-queue.ts";
import type { AuthorAct } from "../../src/tree-acts.ts";
import { closedReplacements } from "../../src/replacement-card.tsx";
import { createReplacementCards } from "../../src/replacement-cards.ts";
import { appliedReplacement, replacedAt } from "../../src/undone-decision.ts";
import { afterReplace, type PlaceRow, placeRows, reasonOf, replacedPlaces, replacementCounts, type ReplacementPlaces, type Side, waitingLine, withChoice } from "../../src/replacement-view.ts";

// The card of a replacement that the assistant suggests (ADR 0170): its counts, and what it shows at each press.

type Block = ReplacementPlaces["chapters"][number]["blocks"][number];
/** A paragraph with one place of the pair `pair` for each side. */
const block = (id: string, sides: readonly Side[], { pair = 0, held = false } = {}): Block => ({
  manuscript_block_id: id, text: "小舟".repeat(sides.length), text_digest: `digest of ${id}`, held,
  places: sides.map((side, at) => ({ pair, start: at * 2, end: at * 2 + 2, sentence_start: 0, sentence_end: sides.length * 2, side, chosen: false })),
});
const PLACES: ReplacementPlaces = {
  state: "waiting", replaced_counts: [],
  pairs: [{ text: "林舟", replacement: "林晚" }, { text: "小舟", replacement: "小晚" }],
  chapters: [
    { chapter_id: "one", blocks: [block("a", ["change", "change"]), block("b", ["change", "keep", "unsure"], { pair: 1 })] },
    { chapter_id: "two", blocks: [block("c", ["change"], { pair: 1, held: true })] },
    { chapter_id: "three", blocks: [block("d", ["keep"], { pair: 1 })] },
  ],
};

describe("the counts of a replacement", () => {
  it("has the counts of each pair, of each side, and of the Chapters that change", () => {
    expect(replacementCounts(PLACES)).toEqual({ pairs: [2, 2], change: 4, held: 1, heldBlocks: 1, keep: 2, unsure: 1, chapters: 2 });
  });
  it.each<[string, Partial<ReturnType<typeof replacementCounts>>, string]>([
    ["each part", {}, "2 章，要换 4 处。2 处不换，1 处拿不准。"],
    ["no place that is not sure", { unsure: 0 }, "2 章，要换 4 处。2 处不换。"],
    ["no place that stays", { keep: 0, unsure: 0 }, "2 章，要换 4 处。"],
    ["no place that changes", { change: 0, chapters: 0 }, "2 处不换，1 处拿不准。"],
  ])("says %s in one line", (_name, counts, line) => {
    expect(waitingLine({ ...replacementCounts(PLACES), ...counts })).toBe(line);
  });
  it("keeps only the paragraphs with an open suggestion after the press, and adds the counts", () => {
    const part = afterReplace(PLACES);
    expect([part.state, part.replaced_counts, placeRows(part).map(({ block: { manuscript_block_id: id } }) => id)])
      .toEqual(["partly_replaced", ["2", "1"], ["c"]]);
    const free = { ...part, chapters: part.chapters.map((chapter) => ({ ...chapter, blocks: chapter.blocks.map((each) => ({ ...each, held: false })) })) };
    expect(afterReplace(free)).toEqual({ ...PLACES, state: "replaced", replaced_counts: ["2", "2"], chapters: [] });
  });
  it("gives the reason of the assistant, or the one of the page for a paragraph with no result", () => {
    const [place] = PLACES.chapters[0]!.blocks[0]!.places;
    expect([undefined, { kind: "assistant" as const, text: "说的是船" }, { kind: "paragraph_changed" as const }, { kind: "paragraph_new" as const },
      { kind: "paragraph_after_caret" as const }].map((reason) => reasonOf({ ...place!, ...reason && { reason } })))
      .toEqual([undefined, "说的是船", "这一段后来改过", "这一段是后来写的", "这一段在光标之后，助手没有读"]);
  });
});

describe("the change of the open Chapter at the press", () => {
  const [open] = PLACES.chapters;
  const texts = (keeps: string) => {
    const paragraph = (id: string, text: string) => ({ manuscript_block_id: id, block_kind: "paragraph" as const, text });
    // The author wrote in the paragraph `later` after the read.
    const { before, after } = replacedPlaces(PLACES, [...open!.blocks.map(({ manuscript_block_id: id, text }) => paragraph(id, text)),
      paragraph("later", "林舟")], (id) => id === keeps);
    return [before.map((block) => block.manuscript_block_id), after.map((block) => block.text)];
  };
  it("changes only the places that change, and no paragraph with an open suggestion", () => {
    expect([texts(""), texts("a")]).toEqual([[["a", "b"], ["林晚林晚", "小晚小舟小舟"]], [["b"], ["小晚小舟小舟"]]]);
  });
});

describe("the text of a Chapter from before a press that the page did not show there", () => {
  /** The text after a press of `pairs` in `text`, and the text that the page shows at ⌘Z. `other` adds words that the list does not have. */
  const undone = (pairs: readonly (readonly [string, string])[], text: string, other = "") => {
    const source = { kind: "suggestion" as const, tool_call_id: "call" };
    const own = pairs.map(([old, replacement]) => ({ text: old, replacement }));
    const longest = own.map((pair) => pair.text).sort((left, right) => right.length - left.length);
    const matches = [...text.matchAll(new RegExp(longest.join("|"), "g"))].map(({ 0: old, index }) =>
      ({ chapterId: "one", blockId: "a", start: index, pair: own.findIndex((pair) => pair.text === old) }));
    const after = matches.reduceRight((now, { start, pair }) => `${now.slice(0, start)}${own[pair]!.replacement}${now.slice(start + own[pair]!.text.length)}`, text) + other;
    const applied = appliedReplacement({ kind: "replace", target: "two", source, pairs: own, matches, text: { before: [], after: [] } },
      { kind: "authoritative_applied", author_action_sequence: "1", project_activity_position: "1", replaced_count: String(matches.length), kept_block_ids: [] });
    return [after, replacedAt([{ manuscript_block_id: "a", block_kind: "paragraph", text: after }], applied, "one")?.text?.before.map((block) => block.text)];
  };
  it.each<[string, string, string]>([["end", "温砚秋", "温砚冬"], ["start", "砚秋白", "砚冬白"], ["middle", "温砚秋白", "温砚冬白"]])(
    "has a full name with its short name at the %s", (_where, full, name) => {
      const [pairs, text] = [[[full, name], ["砚秋", "砚冬"]] as const, `${full}和砚秋，${full}。`];
      expect(undone(pairs, text)).toEqual([`${name}和砚冬，${name}。`, [text]]);
      // The new short name stands at one more place, which the page cannot explain.
      expect(undone(pairs, text, "砚冬来了。")).toEqual([`${name}和砚冬，${name}。砚冬来了。`, undefined]);
    });
  it("does not take new words that start in a replaced name and end behind it as a part of it", () => {
    expect(undone([["甲", "温砚"], ["乙", "砚冬"]], "甲冬")).toEqual(["温砚冬", undefined]);
  });
});

describe("the cards with no buttons (case 15)", () => {
  const result = (id: string, ...words: string[]) => ({ kind: "replacement" as const, decision_id: "", tool_call_id: id, summary: "", state: "waiting" as const,
    counts: [], pairs: words.map((text) => ({ text, replacement: "" })) });
  it("are the ones with a newer card for one equal word, and the ones of an earlier version", () => {
    expect([...closedReplacements([{ results: [result("first", "林舟", "小舟")], newest: true }, { results: [result("other", "船长")], newest: true },
      { results: [result("version", "剑")], newest: false }, { results: undefined, newest: true }, { results: [result("last", "小舟")], newest: true }])])
      .toEqual([["first", "newer_card"], ["version", "newer_version"]]);
  });
});

const REPLACE: AuthorAct = { kind: "replace", target: "one", source: { kind: "suggestion", tool_call_id: "call" }, pairs: [], matches: [], text: { before: [], after: [] } };
const REFUSE: AuthorAct = { kind: "refuse-replacement", target: "call" };
/** The cards of a page whose queue, whose acts of the Server, and whose reads the test gives. */
function page() {
  let entries: Entry[] = [];
  let listener = () => {};
  const applied = new Set<number>();
  let last = 0;
  const reads: { resolve: (places: ReplacementPlaces) => void; reject: () => void }[] = [];
  const cards = createReplacementCards({
    queue: { snapshot: () => ({ entries }), subscribe: (each) => { listener = each; return () => { listener = () => {}; }; } },
    acts: () => ({ last, at: (place) => applied.has(place) ? { action: BigInt(place), place } : undefined }),
    read: () => new Promise((resolve, reject) => { reads.push({ resolve, reject }); }),
  });
  const set = (next: Entry[]) => { entries = next; listener(); };
  return {
    cards, reads,
    shown: () => cards.of("call"),
    /** Puts one act into the queue, as the page does at a press. */
    press: (act: AuthorAct) => (began: () => void) => {
      last += 1;
      entries = [...entries, { key: `act ${last}`, place: last, needs: [], act }];
      began();
      listener();
    },
    /** The Server answers the first entry. */
    answer: (result: "applied" | "refused") => {
      const [{ place }, ...rest] = entries as [Entry, ...Entry[]];
      if (result === "applied") applied.add(place);
      set(rest);
    },
    /** One ⌘Z of the act at `at`, and its answer. */
    undo: (at: number) => { set([...entries, { key: `undo ${at}`, place: last + 1, at, since: last, closes: false,
      move: "undo", chapterId: "one", pressed: null, ended: () => {} }]); },
    undone: (at: number) => { applied.delete(at); last = at - 1; set(entries.slice(1)); },
    /** A letter of the author in the manuscript. */
    letter: () => { last += 1; applied.add(last); },
  };
}
const settled = () => new Promise((resolve) => { setTimeout(resolve); });

describe("a card at each press", () => {
  const open = async () => {
    const own = page();
    own.cards.comes("call");
    own.reads[0]!.resolve(PLACES);
    await settled();
    return own;
  };

  it("reads one time until something is saved", async () => {
    const { cards, reads, shown } = page();
    expect(shown().places).toBeUndefined();
    cards.comes("call");
    cards.comes("call");
    expect(reads).toHaveLength(1);
    reads[0]!.resolve(PLACES);
    await settled();
    cards.comes("call");
    expect([reads.length, shown().places]).toEqual([1, PLACES]);
    cards.saved();
    cards.comes("call");
    expect(reads).toHaveLength(2);
    // A read with no answer: the next look of the author reads again.
    reads[1]!.reject();
    await settled();
    cards.comes("call");
    expect(reads).toHaveLength(3);
  });

  it("shows the replacement at the press, waits for its answer, and gives its Undo", async () => {
    const { cards, reads, shown, press, answer } = await open();
    cards.replace("call", press(REPLACE));
    expect([shown().places!.state, shown().waits, shown().undoes]).toEqual(["partly_replaced", true, true]);
    answer("applied");
    expect([shown().places!.state, shown().waits]).toEqual(["partly_replaced", true]);
    const read = { ...afterReplace(PLACES), replaced_counts: ["2", "0"] };
    reads[1]!.resolve(read);
    await settled();
    expect(shown()).toEqual({ places: read, waits: false, undoes: true });
  });

  it("goes back to the earlier card at ⌘Z, and also when the Server refuses the press", async () => {
    const own = await open();
    own.cards.replace("call", own.press(REPLACE));
    own.answer("applied");
    own.reads[1]!.resolve(afterReplace(PLACES));
    await settled();
    own.undo(1);
    expect([own.shown().places, own.shown().undoes]).toEqual([PLACES, false]);
    own.undone(1);
    expect(own.shown().places).toEqual(PLACES);
    own.reads[2]!.resolve(PLACES);
    await settled();
    expect(own.shown()).toEqual({ places: PLACES, waits: false, undoes: false });

    own.cards.replace("call", own.press(REPLACE));
    own.answer("refused");
    expect(own.shown().places).toEqual(PLACES);
  });

  it("has no 撤销 after a refusal, and none after a later act of the author", async () => {
    const own = await open();
    own.cards.refuse("call", own.press(REFUSE));
    expect([own.shown().places!.state, own.shown().undoes, own.shown().refused]).toEqual(["refused", false, [2, 2]]);

    const other = await open();
    other.cards.replace("call", other.press(REPLACE));
    other.answer("applied");
    other.letter();
    expect(other.shown().undoes).toBe(false);
  });

  it("keeps the counts of the press on a refused card, and not after its ⌘Z", async () => {
    const own = await open();
    const [first] = placeRows(PLACES) as [PlaceRow];
    own.cards.choose("call", first, false, (ended) => { ended(true); });
    own.cards.refuse("call", own.press(REFUSE));
    own.answer("applied");
    expect(own.shown().refused).toEqual([1, 2]);
    own.reads.at(-1)!.resolve({ ...PLACES, state: "refused", chapters: [] });
    await settled();
    expect([own.shown().places!.state, own.shown().refused]).toEqual(["refused", [1, 2]]);
    own.undo(1);
    expect([own.shown().places!.state, own.shown().refused]).toEqual(["waiting", undefined]);
  });

  it("puts a place on the other side at the press, and reads again when the Server does not have it", async () => {
    const { cards, reads, shown } = await open();
    const unsure = placeRows(PLACES).find(({ place }) => place.side === "unsure")!;
    const ends: ((applied: boolean) => void)[] = [];
    cards.choose("call", unsure, true, (ended) => { ends.push(ended); });
    expect([replacementCounts(shown().places!), shown().waits]).toEqual([
      { pairs: [2, 3], change: 5, held: 1, heldBlocks: 1, keep: 2, unsure: 0, chapters: 2 }, false]);
    ends[0]!(true);
    expect(reads).toHaveLength(1);
    cards.choose("call", unsure, false, (ended) => { ends.push(ended); });
    expect(replacementCounts(shown().places!)).toMatchObject({ change: 4, keep: 3, unsure: 0 });
    ends[1]!(false);
    reads[1]!.resolve(PLACES);
    await settled();
    expect(shown().places).toEqual(PLACES);
  });

  it("reads again when the Server refuses a choice while a second one waits", async () => {
    const own = await open();
    const [first, second] = placeRows(PLACES).filter(({ place }) => place.side === "keep") as [PlaceRow, PlaceRow];
    const ends: ((applied: boolean) => void)[] = [];
    const choose = (row: PlaceRow) => { own.cards.choose("call", row, true, (ended) => {
      ends.push(ended);
      own.press({ kind: "choose-place", target: "call", chapterId: row.chapterId, blockId: row.block.manuscript_block_id, digest: "", place: row.at, change: true })(() => {});
    }); };
    choose(first);
    choose(second);
    expect(replacementCounts(own.shown().places!)).toMatchObject({ change: 6, keep: 0 });
    own.answer("refused");
    ends[0]!(false);
    expect(own.reads).toHaveLength(1);
    own.answer("applied");
    ends[1]!(true);
    expect(own.reads).toHaveLength(2);
    const now = withChoice(PLACES, { blockId: second.block.manuscript_block_id, digest: second.block.text_digest, at: second.at, change: true });
    own.reads[1]!.resolve(now);
    await settled();
    expect(own.shown()).toEqual({ places: now, waits: false, undoes: false });
  });

  it("does not take a read of before a press", async () => {
    const own = await open();
    own.cards.saved();
    own.cards.comes("call");
    own.cards.refuse("call", own.press(REFUSE));
    own.reads[1]!.resolve(PLACES);
    await settled();
    expect(own.shown().places!.state).toBe("refused");
  });
});
