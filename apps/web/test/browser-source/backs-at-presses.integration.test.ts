import { expect, it } from "vitest";

import { createChapterHistories, OpenSaves } from "../../src/chapter-edit-history.ts";
import type { ManuscriptParagraph } from "../../src/manuscript-doc.ts";
import { backsAtPresses, type DecidedChange } from "../../src/undone-decision.ts";
import { CHAPTER_B } from "./chapter-arrival-harness.ts";
import { CHAPTER } from "./scenario.ts";

// ADR 0153: the presses of ⌘Z that show while the Server takes the first one back, up to the first unknown result.
const block = (id: string, text: string): ManuscriptParagraph => ({ manuscript_block_id: id, text });
const TEXT = [block("one", "One"), block("two", "Twoq"), block("three", "Three")];
const BEFORE = [TEXT[0]!, block("two", "Two"), TEXT[2]!];
const card = (blockId: string, operationId = `of-${blockId}`) => ({ blockId, operationId }) as DecidedChange["cards"][number];
const edit = (before: ManuscriptParagraph[], after: ManuscriptParagraph[], action: bigint, candidate = false) => ({ candidate,
  mark: { action }, before, after, selectedBefore: undefined, selectedAfter: undefined, run: false });

/** 拒绝 in the first paragraph, the letter `q` in the second one, and 拒绝 in the third one: the actions 1, 2, and 3. */
function chapter() {
  const histories = createChapterHistories();
  const history = histories.of(CHAPTER);
  history.saves.at(BEFORE).settled("2", TEXT, undefined);
  history.edits.record(edit(BEFORE, TEXT, 2n));
  for (const [action, id] of [[1n, "one"], [3n, "three"]] as const) {
    history.acts.add(action, CHAPTER);
    history.decisions.set(String(action), { cards: [card(id)] });
  }
  return { histories, history, blocks: TEXT, open: [] as { blockId: string; operationId: string }[], count: 9 };
}
type Chapter = ReturnType<typeof chapter>;
const shown = ({ history, count, blocks, open }: Chapter) => backsAtPresses(history, count, blocks, open, 0);

it("gives the change of each press on the text after the one before it", () => {
  expect(shown(chapter()).map((back) => [back.kind, back.blocks.map(({ text }) => text)])).toEqual([
    ["act", ["One", "Twoq", "Three"]], ["step", ["One", "Two", "Three"]], ["act", ["One", "Two", "Three"]]]);
});

it.each<[string, number, (chapter: Chapter) => unknown]>([
  ["the count of the presses", 2, (chapter) => { chapter.count = 2; }],
  ["a letter in a candidate", 0, ({ history }) => {
    history.edits.record(edit([block("p:o", "a")], [block("p:o", "ab")], 4n, true));
  }],
  ["a command of the tree", 0, ({ history }) => { history.acts.add(4n); }],
  ["a decision with no record", 2, ({ history }) => { history.decisions.delete("1"); }],
  ["a later act in another Chapter", 0, ({ history }) => { history.acts.add(4n, CHAPTER_B); }],
  ["a later letter in another Chapter", 0, ({ histories }) => {
    histories.of(CHAPTER_B).saves.at([block("b", "B")]).settled("4", [block("b", "Bx")], undefined);
  }],
  ["an earlier letter in another Chapter", 3, ({ histories }) => {
    histories.of(CHAPTER_B).saves.at([block("b", "B")]).settled("0", [block("b", "Bx")], undefined);
  }],
  ["a letter and its deletion in a candidate", 0, ({ history }) => {
    history.savesIn("p:o").at([block("p:o", "a")]).settled("4", [block("p:o", "ab")], undefined);
  }],
  ["a decision with no way back", 2, ({ history }) => { history.noWayBack.set("1", "barrier"); }],
  ["another open card in the paragraph of the decision", 2, ({ open }) => { open.push(card("one", "other")); }],
  ["the open card of the decision itself", 3, ({ open }) => { open.push(card("one")); }],
  ["an open card in the paragraph of the letter", 1, ({ open }) => { open.push(card("two")); }],
  ["a card of an earlier press in the paragraph of the letter", 1, ({ history }) => {
    history.decisions.set("3", { cards: [card("two")] });
  }],
  ["a letter below the card of a reversal, which holds each paragraph", 1, ({ history }) => {
    history.decisions.set("3", { cards: [{ ...card("three"), reversal: true }] });
  }],
  ["the act before an Acceptance and a letter, which it reaches", 4, ({ history }) => {
    history.acts.add(0n, CHAPTER);
    history.decisions.set("0", { cards: [card("zero")] });
    history.decisions.set("1", { cards: [card("one")], text: { before: [block("one", "Old")], after: [TEXT[0]!] } });
  }],
  ["a letter that is not in the text", 1, (chapter) => { chapter.blocks = [TEXT[0]!, block("two", "Other"), TEXT[2]!]; }],
  ["an accepted text that is not in the text", 0, ({ history }) => {
    history.decisions.set("3", { cards: [card("three")], text: { before: BEFORE, after: [block("three", "Gone")] } });
  }],
  ["a save after the decision with no way to take it back", 0, (chapter) => {
    chapter.blocks = [...TEXT.slice(0, 2), block("three", "Threez")];
    chapter.history.saves.settled("4", chapter.blocks, undefined);
  }],
  ["a letter and its deletion after the decision", 3, ({ history }) => {
    history.saves.settled("4", BEFORE, undefined);
    history.saves.settled("5", TEXT, undefined);
  }],
])("ends at %s: %i presses show", (_name, count, change) => {
  const now = chapter();
  change(now);
  expect(shown(now)).toHaveLength(count);
});

it("reaches an act only below saves that one save takes back", () => {
  const saves = new OpenSaves().at(BEFORE);
  saves.settled("5", TEXT, undefined);
  expect([saves.reaches(TEXT, 5n), saves.reaches(TEXT, 4n), saves.reaches(BEFORE, 4n)]).toEqual([true, false, true]);
});
