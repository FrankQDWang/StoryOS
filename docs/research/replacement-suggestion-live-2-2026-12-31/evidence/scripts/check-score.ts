// Checks the score with no Server: node check-score.ts <checkout>
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { type Fixture, type Shown, known, score } from "./score.ts";
const fixture = JSON.parse(readFileSync(`${process.argv[2]}/crates/storyos-core/src/replacement_manuscript.json`, "utf8")) as Fixture;
const sides = { "换": "change", "不换": "keep", "拿不准": "unsure" } as const;
for (const { id, pairs } of fixture.requests) {
  const places = known(fixture, pairs);
  const right: Shown[] = places.map(({ answer, doubt: _doubt, ...place }) => ({ ...place, side: sides[answer] }));
  const all = score(fixture, pairs, right);
  assert.deepEqual([all.wrong_changes, all.stayed_by_mistake, all.right_changes], [[], [], places.filter(({ answer }) => answer === "换").length]);
  console.log(id, JSON.stringify(all.known_answers));
}
const title = fixture.requests.find(({ id }) => id === "title_of_two_persons")!;
const places = known(fixture, title.pairs);
// A longer name with the same result is the same change; another word is a wrong change; an absent place stays by mistake.
const first = places.find(({ chapter, start }) => chapter === 2 && start > 0)!;
const shown: Shown[] = [{ ...first, start: first.start, side: "change" }, { ...first, paragraph: 0, start: 0, text: "雨", replacement: "雪", side: "change" }];
const longer = score(fixture, title.pairs, [{ ...first, start: first.start - 1, text: `x${first.text}`, replacement: `x${first.replacement}`, side: "change" }]);
const one = score(fixture, title.pairs, shown);
assert.deepEqual([longer.right_changes, longer.wrong_changes.length, longer.pairs_not_known], [1, 0, []]);
assert.deepEqual(one.pairs_not_known, ["雨 → 雪"]);
assert.deepEqual([one.right_changes, one.wrong_changes.length, one.stayed_by_mistake.length], [1, 1, places.filter(({ answer }) => answer === "换").length - 1]);
console.log("the score is right");
