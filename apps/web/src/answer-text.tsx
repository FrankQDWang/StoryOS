/// <reference types="vite/client" />
import { createElement, type ReactNode } from "react";
// The style sheet of the answer. Vite puts its rules in the style sheet of the build.
import "./assistant-answer.css";

/**
 * The answer text of the assistant with the small set of Markdown of ADR 0108 section 1: paragraphs, line breaks, a
 * heading as a bold line, block quotes, unordered and ordered lists, bold, and italic. It makes React elements only,
 * so HTML in an answer shows as text. Each other Markdown (code, links, tables, images) shows as its text.
 */
export function AnswerText({ text, current }: { text: string; current: boolean }) {
  return <div className="assistant-result assistant-answer" data-assistant-result={current ? "" : undefined}>
    {blocks(text.split("\n"))}
  </div>;
}

const HEADING = /^ {0,3}#{1,6}[ \t]+(.*?)[ \t#]*$/;
const QUOTE = /^ {0,3}> ?(.*)$/;
const UNORDERED = /^ {0,3}[-*+][ \t]+(.*)$/;
const ORDERED = /^ {0,3}(\d{1,9})[.)][ \t]+(.*)$/;
const FENCE = /^ {0,3}(```|~~~)/;
const blank = (line: string) => line.trim().length === 0;

/** The blocks of `lines`. A blank line ends a paragraph, a quote, or a list. */
function blocks(lines: readonly string[]): ReactNode[] {
  const shown: ReactNode[] = [];
  let index = 0;
  while (index < lines.length) {
    const line = lines[index]!;
    const key = shown.length;
    if (blank(line)) {
      index += 1;
    } else if (FENCE.test(line)) {
      // A code fence shows as its text, up to and with its closing fence.
      const marker = FENCE.exec(line)![1]!;
      const end = lines.findIndex((next, at) => at > index && next.trimStart().startsWith(marker));
      const last = end === -1 ? lines.length - 1 : end;
      shown.push(<p key={key}>{lines.slice(index, last + 1).join("\n")}</p>);
      index = last + 1;
    } else if (HEADING.test(line)) {
      shown.push(<p key={key}><strong>{inline(HEADING.exec(line)![1]!)}</strong></p>);
      index += 1;
    } else if (QUOTE.test(line)) {
      const quoted: string[] = [];
      for (; index < lines.length && QUOTE.test(lines[index]!); index += 1) quoted.push(QUOTE.exec(lines[index]!)![1]!);
      shown.push(<blockquote key={key}>{blocks(quoted)}</blockquote>);
    } else if (UNORDERED.test(line) || ORDERED.test(line)) {
      const ordered = ORDERED.exec(line);
      const marker = ordered === null ? UNORDERED : ORDERED;
      const items: string[][] = [];
      for (; index < lines.length && !blank(lines[index]!); index += 1) {
        const item = marker.exec(lines[index]!);
        if (item !== null) items.push([item.at(-1)!]);
        // A line with no marker continues the item before it.
        else items.at(-1)!.push(lines[index]!.trim());
      }
      const children = items.map((item, at) => <li key={at}>{lineBreaks(item)}</li>);
      shown.push(ordered === null ? <ul key={key}>{children}</ul>
        : <ol key={key} start={Number(ordered[1])}>{children}</ol>);
    } else {
      const paragraph: string[] = [];
      for (; index < lines.length && !blank(lines[index]!) && !startsBlock(lines[index]!); index += 1) {
        paragraph.push(lines[index]!);
      }
      shown.push(<p key={key}>{lineBreaks(paragraph)}</p>);
    }
  }
  return shown;
}

const startsBlock = (line: string) => [FENCE, HEADING, QUOTE, UNORDERED, ORDERED].some((rule) => rule.test(line));

/** The lines with the inline Markdown of each line, and a line feed between two lines. */
function lineBreaks(lines: readonly string[]): ReactNode[] {
  return lines.flatMap((line, at) => at === 0 ? inline(line) : ["\n", ...inline(line)]);
}

const PUNCTUATION = /[!-/:-@[-`{-~]/;
// Only a Latin letter or digit keeps an `_` in a word, so `block_id` stays text and `和_斜体_` is italic.
const WORD = /[A-Za-z0-9]/;

/**
 * Bold (`**` or `__`) and italic (`*` or `_`) in one line. An opening delimiter has no white space after it, and a
 * closing delimiter has no white space before it. An `_` also has no Latin letter or digit outside it. A backslash
 * before a punctuation character shows that character, and a code span shows as its text.
 */
function inline(text: string): ReactNode[] {
  const shown: ReactNode[] = [];
  let plain = "";
  let index = 0;
  while (index < text.length) {
    const character = text[index]!;
    if (character === "\\" && PUNCTUATION.test(text[index + 1] ?? "")) {
      plain += text[index + 1];
      index += 2;
      continue;
    }
    if (character === "`") {
      const end = text.indexOf("`", index + 1);
      if (end !== -1) {
        plain += text.slice(index, end + 1);
        index = end + 1;
        continue;
      }
    }
    if (character === "*" || character === "_") {
      const size = text[index + 1] === character ? 2 : 1;
      const close = closing(text, index, character, size);
      if (close !== -1) {
        if (plain.length > 0) shown.push(plain);
        plain = "";
        shown.push(createElement(size === 2 ? "strong" : "em", { key: shown.length },
          ...inline(text.slice(index + size, close))));
        index = close + size;
        continue;
      }
    }
    plain += character;
    index += 1;
  }
  if (plain.length > 0) shown.push(plain);
  return shown;
}

/** The index of the delimiter that closes the one of `size` characters at `start`, or -1. */
function closing(text: string, start: number, character: string, size: number): number {
  const after = text[start + size] ?? "";
  if (after.length === 0 || /\s/.test(after) || after === character) return -1;
  if (character === "_" && WORD.test(text[start - 1] ?? "")) return -1;
  for (let index = start + size + 1; index < text.length; index += 1) {
    if (text[index] === "\\") {
      index += 1;
      continue;
    }
    if (text[index] !== character) continue;
    const run = text.slice(index).match(character === "*" ? /^\*+/ : /^_+/)![0].length;
    const closes = run === size && !/\s/.test(text[index - 1]!)
      && (character === "*" || !WORD.test(text[index + size] ?? ""));
    if (closes) return index;
    index += run - 1;
  }
  return -1;
}
