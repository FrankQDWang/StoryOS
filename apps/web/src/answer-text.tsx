/// <reference types="vite/client" />
import type { ReactNode } from "react";
// The style sheet of the answer. Vite puts its rules in the style sheet of the build.
import "./assistant-answer.css";

/**
 * The answer text of the model with the small set of Markdown of ADR 0108 section 1: paragraphs, line breaks, a
 * heading as a bold line, block quotes, unordered and ordered lists, bold, and italic. It makes React elements only,
 * so HTML in an answer shows as text. Each other Markdown (code, links, tables, images) shows as its text.
 * `result` marks the result of the current turn.
 */
export function AnswerText({ text, className, result = false }: { text: string; className: string; result?: boolean }) {
  return <div className={`${className} assistant-answer`} data-assistant-result={result ? "" : undefined}>
    {blocks(text.split(/\r\n|\r|\n/))}
  </div>;
}

const FENCE = /^ {0,3}(`{3,}|~{3,})/;
const HEADING = /^ {0,3}#{1,6}(?:[ \t]+(.*))?$/;
const QUOTE = /^ {0,3}> ?(.*)$/;
// The marker of a list item: its kind (a bullet character, or the delimiter after a number), and its text.
const ITEM = /^ {0,3}(?:([-*+])|(\d{1,9})([.)]))[ \t]+(.*)$/;
const TABLE_DELIMITER = /^ {0,3}\|?[ \t]*:?-+:?[ \t]*(?:\|[ \t]*:?-+:?[ \t]*)+\|?[ \t]*$/;
const blank = (line: string) => line.trim().length === 0;
const itemKind = (match: RegExpExecArray) => match[1] ?? match[3]!;

/** True when `lines[index]` starts a table: a line with a `|` and a delimiter row after it. */
const startsTable = (lines: readonly string[], index: number) => lines[index]!.includes("|")
  && TABLE_DELIMITER.test(lines[index + 1] ?? "");

/** True when `lines[index]` starts a block that is not a paragraph. */
function startsBlock(lines: readonly string[], index: number): boolean {
  return [FENCE, HEADING, QUOTE, ITEM].some((rule) => rule.test(lines[index]!)) || startsTable(lines, index);
}

/** The blocks of `lines`. A blank line ends a paragraph, a quote, a list, or a table. */
function blocks(lines: readonly string[]): ReactNode[] {
  const shown: ReactNode[] = [];
  let index = 0;
  while (index < lines.length) {
    const line = lines[index]!;
    const key = shown.length;
    const fence = FENCE.exec(line);
    const item = ITEM.exec(line);
    if (blank(line)) {
      index += 1;
    } else if (fence !== null) {
      // A code fence shows as its text, up to and with a closing fence of the same character that is not shorter.
      const marker = fence[1]!;
      const closing = new RegExp(`^ {0,3}\\${marker[0]}{${marker.length},}[ \\t]*$`);
      const end = lines.findIndex((next, at) => at > index && closing.test(next));
      const last = end === -1 ? lines.length - 1 : end;
      shown.push(<p key={key}>{lines.slice(index, last + 1).join("\n")}</p>);
      index = last + 1;
    } else if (startsTable(lines, index)) {
      // A table shows as its text.
      const end = lines.findIndex((next, at) => at > index && (blank(next) || !next.includes("|")));
      const last = end === -1 ? lines.length : end;
      shown.push(<p key={key}>{lines.slice(index, last).join("\n")}</p>);
      index = last;
    } else if (HEADING.test(line)) {
      // A closing sequence of `#` after white space is not part of the heading text.
      const heading = (HEADING.exec(line)![1] ?? "").replace(/(?:^|[ \t]+)#+[ \t]*$/, "").trim();
      shown.push(<p key={key}><strong>{inline(heading)}</strong></p>);
      index += 1;
    } else if (QUOTE.test(line)) {
      const quoted: string[] = [];
      for (; index < lines.length && QUOTE.test(lines[index]!); index += 1) quoted.push(QUOTE.exec(lines[index]!)![1]!);
      shown.push(<blockquote key={key}>{blocks(quoted)}</blockquote>);
    } else if (item !== null) {
      // The list ends at a blank line, at another block, and at an item of another kind.
      const items: string[][] = [[item[4]!]];
      for (index += 1; index < lines.length && !blank(lines[index]!); index += 1) {
        const next = ITEM.exec(lines[index]!);
        if (next !== null && itemKind(next) === itemKind(item)) items.push([next[4]!]);
        else if (next === null && !startsBlock(lines, index)) items.at(-1)!.push(lines[index]!.trim());
        else break;
      }
      const children = items.map((itemLines, at) => <li key={at}>{inline(itemLines.join("\n"))}</li>);
      shown.push(item[2] === undefined ? <ul key={key}>{children}</ul>
        : <ol key={key} start={Number(item[2])}>{children}</ol>);
    } else {
      const paragraph: string[] = [];
      for (; index < lines.length && !blank(lines[index]!) && !startsBlock(lines, index); index += 1) {
        paragraph.push(lines[index]!);
      }
      shown.push(<p key={key}>{inline(paragraph.join("\n"))}</p>);
    }
  }
  return shown;
}

const PUNCTUATION = /^[!-/:-@[-`{-~]$/;
// Only a Latin letter or digit keeps an `_` in a word, so `block_id` stays text and `和_斜体_` is italic.
const WORD = /[A-Za-z0-9]/;
// The spans that show as their text: a link or an image, an HTML comment or tag, and an address.
const LITERAL = [/^!?\[[^\]\n]*\]\([^)\n]*\)/, /^<!--[\s\S]*?-->/, /^<\/?[A-Za-z][^<>\n]*>/,
  /^https?:\/\/[^\s<>*\u3000-\u303f\uff00-\uffef]+/];

/** The end of the code span or the literal span at `index`, or -1. */
function literalEnd(text: string, index: number): number {
  if (text[index] === "`") {
    const run = /^`+/.exec(text.slice(index))![0];
    // A code span closes at the next run of the same backticks.
    const close = text.indexOf(run, index + run.length);
    return close === -1 ? -1 : close + run.length;
  }
  const rest = text.slice(index);
  for (const rule of LITERAL) {
    const match = rule.exec(rest);
    if (match !== null) return index + match[0].length;
  }
  return -1;
}

/**
 * Bold (`**` or `__`), italic (`*` or `_`), and both (`***` or `___`) in one block, also over a line feed. An opening
 * delimiter has no white space after it, and a closing delimiter has no white space before it. An `_` also has no
 * Latin letter or digit outside it. A backslash before an ASCII punctuation character shows that character. A code
 * span, a link, an image, an HTML tag, and an address show as their text.
 */
function inline(text: string): ReactNode[] {
  const shown: ReactNode[] = [];
  let plain = "";
  let index = 0;
  const flush = () => {
    if (plain.length > 0) shown.push(plain);
    plain = "";
  };
  while (index < text.length) {
    const character = text[index]!;
    if (character === "\\" && PUNCTUATION.test(text[index + 1] ?? "")) {
      plain += text[index + 1];
      index += 2;
      continue;
    }
    const literal = literalEnd(text, index);
    if (literal !== -1) {
      plain += text.slice(index, literal);
      index = literal;
      continue;
    }
    if (character !== "*" && character !== "_") {
      plain += character;
      index += 1;
      continue;
    }
    const size = Math.min(/^(?:\*+|_+)/.exec(text.slice(index))![0].length, 3);
    const close = closing(text, index, character, size);
    if (close === -1) {
      // A run with no closing run shows as its text.
      plain += text.slice(index, index + size);
      index += size;
      continue;
    }
    flush();
    const inner = inline(text.slice(index + size, close));
    const key = shown.length;
    shown.push(size === 1 ? <em key={key}>{inner}</em> : size === 2 ? <strong key={key}>{inner}</strong>
      : <strong key={key}><em>{inner}</em></strong>);
    index = close + size;
  }
  flush();
  return shown;
}

/** The index of the run of `size` delimiters that closes the run at `start`, or -1. */
function closing(text: string, start: number, character: string, size: number): number {
  const after = text[start + size] ?? "";
  if (after.length === 0 || /\s/.test(after)) return -1;
  if (character === "_" && WORD.test(text[start - 1] ?? "")) return -1;
  for (let index = start + size + 1; index < text.length;) {
    if (text[index] === "\\") {
      index += 2;
      continue;
    }
    const literal = literalEnd(text, index);
    if (literal !== -1) {
      index = literal;
      continue;
    }
    if (text[index] !== character) {
      index += 1;
      continue;
    }
    const run = (character === "*" ? /^\*+/ : /^_+/).exec(text.slice(index))![0].length;
    if (run === size && !/\s/.test(text[index - 1]!) && (character === "*" || !WORD.test(text[index + size] ?? ""))) {
      return index;
    }
    index += run;
  }
  return -1;
}
