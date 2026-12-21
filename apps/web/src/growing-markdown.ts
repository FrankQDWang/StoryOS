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
 * open bracket that can still open a link (also with `!` before it), `<`, an `&` that can still become an entity, the
 * start of an address at the end, and a backslash or `!` at the end can change. Each character from `from` can change.
 */
export function firstOpenMark(source: string, start: number, end: number, value: string, from = Infinity): number {
  let at = start;
  for (let place = 0; place < value.length && at < end;) {
    if (at >= from) return place;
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
    else if (canChange(source, at)) return place;
    else {
      at += 1;
      place += 1;
    }
  }
  return -1;
}

/**
 * Whether the bracket at `at` can still open a link. With no definitions, only a closed pair before `(` can be a link.
 * A backtick or `<` in the pair can hide its end, so such a pair can change.
 */
function canLink(source: string, at: number): boolean {
  let depth = 0;
  for (let next = at; next < source.length; next += 1) {
    const char = source[next]!;
    if (char === "\\") next += 1;
    else if (char === "`" || char === "<") return true;
    else if (char === "[") depth += 1;
    else if (char === "]" && (depth -= 1) === 0) return next === source.length - 1 || source[next + 1] === "(";
  }
  return true;
}

function canChange(source: string, at: number): boolean {
  const char = source[at]!;
  if (char === "`" || char === "<") return true;
  if (char === "h" && !/[A-Za-z\d]/.test(source[at - 1] ?? "")) {
    const rest = source.slice(at);
    return "https://".startsWith(rest) || "http://".startsWith(rest);
  }
  if (char === "!") return at === source.length - 1 || (source[at + 1] === "[" && canChange(source, at + 1));
  if (char === "[") return canLink(source, at);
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

/**
 * The place in `source` from which the paragraph at `start`, the last block, can still change into a table. The last
 * line, or the line before a last line that can still be a delimiter row, can become the head of a table: the line
 * ending before it goes, and the white space before the first `|` of a first line goes (GFM).
 */
export function tableHold(source: string, start: number): number {
  const lines: string[] = source.slice(start).split("\n");
  let head = lines.length - 1;
  if (head > 0 && /^[ \t>|:-]*$/.test(lines[head]!) && lines[head - 1]!.includes("|")) head -= 1;
  if (head > 0) {
    const before = lines.slice(0, head - 1).join("\n").length + (head > 1 ? 1 : 0);
    return start + before + lines[head - 1]!.replace(/[ \t]+$/, "").replace(/\\$/, "").length;
  }
  const bar = lines[0]!.indexOf("|");
  return bar < 0 ? Infinity : start + lines[0]!.slice(0, bar).replace(/[ \t]+$/, "").length;
}
