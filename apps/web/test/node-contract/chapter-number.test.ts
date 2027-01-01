import assert from "node:assert/strict";
import { test } from "vitest";

import books from "../../../../fixtures/chapter-titles/books.json" with { type: "json" };
import { chapterNameOf, chapterTitles } from "../../src/chapter-number.ts";

test.each(books)("$case", ({ chapters }) => {
  const ids = chapters.map((chapter, index) => ({ chapter_id: String(index), title: chapter.stored }));
  // The numbers go on over the border of two Volumes.
  const tree = { volumes: [{ chapters: ids.slice(0, 2) }, { chapters: [] }, { chapters: ids.slice(2) }] };

  assert.deepEqual([...chapterTitles(tree).values()].map(({ shown, name }) => ({ shown, name })),
    chapters.map(({ shown, name }) => ({ shown, name })));
  assert.deepEqual(chapters.map(({ stored }) => chapterNameOf(stored)), chapters.map(({ name }) => name));
});
