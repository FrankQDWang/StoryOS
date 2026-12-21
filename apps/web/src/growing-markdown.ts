// The start of a last line that can still become a list item, a heading, a quote, a setext line, a thematic break,
// or a fence.
const OPEN_LINE_START = /^(?: {0,3}> ?)*[ \t]*(?:[-*+][ \t]*|\d{1,9}(?:[.)][ \t]*)?|#{1,6}[ \t]*|>|[-=_*]+[ \t]*|`{1,2}|~{1,2})?$/;

/** `source` with no last line that has only a line start that can still change its block (ADR 0145). */
export function withoutOpenLine(source: string): string {
  const last = source.slice(source.lastIndexOf("\n") + 1);
  return last !== "" && OPEN_LINE_START.test(last) ? source.slice(0, source.length - last.length) : source;
}

const PUNCTUATION = /[!-/:-@[-`{-~]/;
const WORD = /[\p{L}\p{N}]/u;
const ENTITY = /^&(?:#\d{1,7}|#[xX][\da-fA-F]{1,6}|[A-Za-z][A-Za-z\d]{1,31});/;

/**
 * The place in `value`, the text of a text node at `start` to `end` of `source`, of the first character that a later
 * character of `source` can still make a mark, or -1. A star or an underscore that can open or close, a backtick, an
 * open bracket, `<`, an `&` that can still become an entity, and a backslash at the end can change. A line with `|`
 * can become the head of a table, so its first character can change.
 */
export function firstOpenMark(source: string, start: number, end: number, value: string): number {
  let at = start;
  for (let place = 0; place < value.length && at < end;) {
    const char = source[at]!;
    if (char === "\\" && PUNCTUATION.test(source[at + 1] ?? "") && value[place] === source[at + 1]) {
      at += 2;
      place += 1;
    } else if (char === "&" && value[place] !== "&") {
      const entity = ENTITY.exec(source.slice(at));
      // Only a numeric entity gives a known length of text.
      if (entity === null || !entity[0].startsWith("&#")) return place;
      const hex = /^&#x/i.test(entity[0]);
      const code = Number.parseInt(entity[0].slice(hex ? 3 : 2, -1), hex ? 16 : 10);
      at += entity[0].length;
      place += code > 0xffff && code <= 0x10ffff ? 2 : 1;
    } else if (char !== value[place]) at += 1;
    else if (canChange(source, at)) return char === "|" ? value.lastIndexOf("\n", place - 1) + 1 : place;
    else {
      at += 1;
      place += 1;
    }
  }
  return -1;
}

function canChange(source: string, at: number): boolean {
  const char = source[at]!;
  if (char === "`" || char === "[" || char === "<" || char === "|") return true;
  if (char === "\\") return at === source.length - 1;
  if (char === "&") return /^&#?[A-Za-z\d]*$/.test(source.slice(at));
  if (char !== "*" && char !== "_") return false;
  let last = at;
  while (source[last + 1] === char) last += 1;
  if (last === source.length - 1) return true;
  const before = source[at - 1] ?? " ";
  const after = source[last + 1]!;
  // A run with white space on its two sides, and an underscore inside a word, open and close nothing (CommonMark).
  if (/\s/.test(before) && /\s/.test(after)) return false;
  return !(char === "_" && WORD.test(before) && WORD.test(after));
}
