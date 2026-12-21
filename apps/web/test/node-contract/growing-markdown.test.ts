import { expect, it } from "vitest";

import { growingSource, silentLength } from "../../src/growing-markdown.ts";

// Each case: the part of the text that shows, and the source that the page parses for it.
it.each([
  ["a bold text with no end gets its end", "这是**重点", "这是**重点**"],
  ["an emphasis and inline code get their ends", "先看 *斜体 和 `code", "先看 *斜体 和 `code`*"],
  ["the end goes before the white space at the end", "**重点\n", "**重点**\n"],
  ["a bold text that ended stays", "**重点**和", "**重点**和"],
  ["a star in inline code is code", "`a*b", "`a*b`"],
  ["a star with a space after it is text", "2 * 3 = 6", "2 * 3 = 6"],
  ["an underscore in a word is text", "snake_case", "snake_case"],
  ["a mark at the end waits for the next character", "文字**", "文字"],
  ["a backtick at the end waits", "命令 `", "命令 "],
  ["a backslash at the end waits", "价格\\", "价格"],
  ["the label of a link with no end shows as text", "看[链接](https://a.example/", "看链接"],
  ["the label of a bracket with no end shows as text", "看[链接", "看链接"],
  ["a label at the end shows as text", "看[链接]", "看链接"],
  ["a bracket with no link after it is text", "看[注]后面", "看[注]后面"],
  ["a complete link shows", "看[链接](https://a.example/)。", "看[链接](https://a.example/)。"],
  ["the start of a list item waits", "前文\n1", "前文\n"],
  ["a list marker waits for the text of the item", "前文\n- ", "前文\n"],
  ["a heading mark waits", "前文\n##", "前文\n"],
  ["the item of a list gets its end", "- 第一项 **重", "- 第一项 **重**"],
  ["a star list marker is not a mark", "* 第一项 *斜", "* 第一项 *斜*"],
  ["a blank line ends the marks of a paragraph", "**a\n\nb", "**a\n\nb"],
  ["a table waits for its delimiter row", "说明：\n\n| 人物 | 动机 |\n|---", "说明：\n\n"],
  ["the delimiter row of a table waits for its line end", "| a | b |\n|---|---|", ""],
  ["a row of a table shows as it grows", "| a | b |\n|---|---|\n| 1 | 2", "| a | b |\n|---|---|\n| 1 | 2"],
  ["a complete row of a table shows", "| a | b |\n|---|---|\n| 1 | 2 |\n", "| a | b |\n|---|---|\n| 1 | 2 |\n"],
  ["a code fence gets no end", "```\ncode", "```\ncode"],
])("%s", (_name, shown, source) => {
  expect(growingSource(shown)).toBe(source);
});

// Each case: a text, a place in it, and the characters from that place that show no character on the page.
it.each([
  ["a bold mark", "这是**重点**", 2, 2],
  ["inline code marks", "用 `a` 和", 2, 1],
  ["the start of a link", "看[链接](https://a.example/)。", 1, 1],
  ["the address of a link", "看[链接](https://a.example/)。", 4, 21],
  ["the address of a link with no end", "看[链接](https://a.ex", 4, 14],
  ["a line end and a list marker", "前文\n\n1. 第一项", 2, 5],
  ["a list marker at the start", "- 第一项", 0, 2],
  ["a backslash before a mark", "价格\\*", 2, 1],
  ["a character", "这是**重点**", 0, 0],
])("silent: %s", (_name, text, at, length) => {
  expect(silentLength(text, at)).toBe(length);
});
