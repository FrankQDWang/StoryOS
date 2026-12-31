import assert from "node:assert/strict";
import { test } from "vitest";

import { isOnlyNumber, nextNumber } from "../../src/chapter-number.ts";

// The title of the Chapter before, the title of the Chapter after, and the start of the new title.
const NEXT: [string | undefined, string | undefined, string][] = [
  ["第3章", undefined, "第4章 "], ["第3章 三月来信", undefined, "第4章 "], ["第3章三月来信", "尾声", "第4章 "],
  ["第9回", undefined, "第10回 "], ["第099节", undefined, "第100节 "], ["第007章", undefined, "第008章 "],
  ["第零章", undefined, "第一章 "], ["第三章 渡口", undefined, "第四章 "], ["第九回", undefined, "第十回 "], ["第十章", undefined, "第十一章 "],
  ["第十九章", undefined, "第二十章 "], ["第九十九章", undefined, "第一百章 "], ["第一百章", undefined, "第一百零一章 "],
  ["第一百零九章", undefined, "第一百一十章 "], ["第九百九十九章", undefined, "第一千章 "], ["第一千零九章", undefined, "第一千零一十章 "],
  ["第九千九百九十九章", undefined, "第一万章 "], ["第一万零九十九章", undefined, "第一万零一百章 "],
  ["第3章", "第5章", "第4章 "], ["第3章", "第4章 雨夜", ""], ["第三章", "第4章", ""],
  [undefined, "第1章", ""], ["楔子", undefined, ""], ["番外 第3章", undefined, ""], ["第3卷", undefined, ""], ["第一二章", undefined, ""], ["第章", undefined, ""],
];
test("a new Chapter starts with the number after the one of the Chapter before it, in the same form", () => {
  assert.deepEqual(NEXT.map(([before, after]) => [before, after, nextNumber(before, after)]), NEXT);
});

test("a title is only a number when nothing stands before or after the number", () => {
  const only = ["第1章", "第一章", "第十二回", "第3节"];
  const other = ["第1章 鹤鸣观", "第1章 ", "序 第1章", "第1卷", "楔子", "第一二章", ""];
  assert.deepEqual([...only, ...other].filter(isOnlyNumber), only);
});
