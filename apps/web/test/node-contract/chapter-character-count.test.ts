import assert from "node:assert/strict";
import { test } from "vitest";

import golden from "../../../../crates/storyos-core/src/statistics_unicode_16_0_0_v1.golden.json";
import { chapterCharacterCount } from "../../src/chapter-character-count.ts";

test("counts one block as the pinned cases of the Rust profile", () => {
  assert.equal(golden.profile, "storyos.statistics.unicode-16.0.0.v1");
  assert.deepEqual(golden.cases.map((entry) => [entry.name, chapterCharacterCount([entry.text])]),
    golden.cases.map((entry) => [entry.name, entry.character_count]));
});

test("counts one line feed between two blocks, also around an empty block, as the Rust profile does", () => {
  assert.deepEqual([
    chapterCharacterCount(["", "Hello", "", "world", ""]),
    chapterCharacterCount([]),
    chapterCharacterCount(["", ""]),
    chapterCharacterCount(["雨落在窗沿。", "🙂 好", "Hello world"]),
  ], [14, 0, 1, 6 + 1 + 3 + 1 + 11]);
});
