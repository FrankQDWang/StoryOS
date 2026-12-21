import { createElement, Fragment } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { answerShape, renderShape } from "../../src/answer-text.tsx";

// Each Markdown construct of the answer (the case table of ADR 0145). Each prefix puts the release edge in an opening
// mark, in the text, in a closing mark, or after it.
const CASES = {
  bold: "前面**粗体**后面。",
  emphasis: "前面*斜体*和_斜体_后面。",
  "bold in emphasis": "*斜与**粗***。",
  "emphasis in bold": "**粗与*斜***。",
  code: "用 `a********b` 和 ``a`b`` 表示。",
  "link with brackets in its address": "看[渡口](https://example.org/a(b)c)。",
  address: "见 https://example.org/a 页。",
  entity: "author&#64;example.org 与 &amp; 号，&#x20BB7;。",
  quote: "> **甲\n> 乙**\n\n后文。",
  list: "- 一\n- **二**\n\n1. 三\n2. 四\n\n后文。",
  heading: "# 标题 *斜*\n\n正文。",
  table: "| 列 a | 列 b |\n| --- | --- |\n| *一* | 二 |\n\n后文。",
  "table with no first bar": "列 a | 列 b\n--- | ---\n一 | 二\n\n后文。",
  "line that starts with digits": "1994 年。\n\n2024. 年份\n\n后文。",
  "code point outside the basic plane": "𠮷野家的**𠮷**字。",
  escape: "价格 5\\*3 元，\\[不是链接]。",
  "line breaks": "第一行  \n第二行\n第三行。",
  "star that is no mark": "5*3 元，a * b，snake_case_name。",
  "setext heading": "标题\n===\n\n正文。",
  "list that becomes loose": "- 一\n- 二\n\n- 三",
};

/** The text of a static markup. */
const textOf = (markup: string) => markup.replace(/<[^>]*>/g, "").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
  .replace(/&quot;/g, "\"").replace(/&#x27;/g, "'").replace(/&amp;/g, "&");

describe("the text that shows of a growing answer", () => {
  it.each(Object.entries(CASES))("is a start of the complete text at each prefix: %s", (_, text) => {
    const complete = answerShape(text, true).text;
    const wrong: string[] = [];
    let before = "";
    const points = Array.from(text);
    for (let length = 0; length <= points.length; length++) {
      const shape = answerShape(points.slice(0, length).join(""), false);
      const shown = shape.text.slice(0, shape.bound);
      const rendered = textOf(renderToStaticMarkup(createElement(Fragment, null, ...renderShape(shape, shape.bound))));
      const low = shape.text.charCodeAt(shape.bound);
      // The text that showed stays: the text of each later prefix starts with it.
      if (!complete.startsWith(shown) || rendered !== shown || (low >= 0xdc00 && low <= 0xdfff)
        || !shape.text.startsWith(before)) wrong.push(`${length}: ${JSON.stringify(shown)}`);
      if (shown.length > before.length) before = shown;
    }

    expect(wrong).toEqual([]);
    expect(answerShape(text, false).text.length).toBeLessThanOrEqual(complete.length);
  });

  it.each([
    ["这是**重", "这是"],
    ["这是**重点**", "这是"],
    ["这是**重点**。", "这是重点。"],
    ["看[渡口](https://example.org/a(b)", "看"],
    ["author&#6", "author"],
    ["- 一\n-", "一"],
  ])("holds %j before a mark that can still change", (text, shown) => {
    const shape = answerShape(text, false);

    expect(shape.text.slice(0, shape.bound)).toBe(shown);
  });
});
