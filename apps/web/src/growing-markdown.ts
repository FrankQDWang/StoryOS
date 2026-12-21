/**
 * The source that the page parses for the part of a Markdown text that shows while the text grows (ADR 0145). The
 * page shows no source mark of an incomplete bold, emphasis, or code text: an open mark gets its end, so the text after
 * it has its form at once, and the tree of the parser only grows when the real end comes. The label of a link with no
 * end shows as text. A tail that can still become a mark or a block waits for the next characters: a mark at the end,
 * a backslash, the start of a list item or a heading, and a table with no line end after its delimiter row.
 */
export function growingSource(shown: string): string {
  let kept = shown;
  for (;;) {
    const next = keptText(kept);
    if (next === kept) break;
    kept = next;
  }
  const closers = openMarks(kept).reverse().map((mark) => mark.mark.repeat(mark.count)).join("");
  // An end mark after white space does not close, so the ends go before the white space at the end.
  const space = /\s*$/.exec(kept)![0].length;
  return kept.slice(0, kept.length - space) + closers + kept.slice(kept.length - space);
}

type Mark = { mark: "*" | "_" | "`"; count: number };

// A line start that can still become a list item, a heading, a quote, a setext underline, or a blank line.
const OPEN_LINE_START = /^ {0,3}(?:[-*+] *|\d{1,9}(?:[.)] *)?|#{1,6} *|>|[-=]+ *)?$/;
const TABLE_LINE = /^ {0,3}\|/;
// The marks at the start of a line of a new block: a list marker, a heading mark, or a quote mark.
const BLOCK_START = /^ {0,3}(?:(?:[-*+]|\d{1,9}[.)])[ \t]+|#{1,6}[ \t]+|(?:> ?)+)/;
const FENCE = /^ {0,3}(?:`{3,}|~{3,})/;

/** The part of `text` that shows now: the tail that waits is cut, and a link with no end loses its marks. */
function keptText(text: string): string {
  const lines = text.split("\n");
  const last = lines.at(-1)!;
  if (last !== "" && OPEN_LINE_START.test(last)) return text.slice(0, text.length - last.length);
  // A table shows from the line end of its delimiter row, and then a row shows as it grows.
  const end = last === "" ? lines.length - 1 : lines.length;
  let first = end;
  while (first > 0 && TABLE_LINE.test(lines[first - 1]!)) first -= 1;
  const rows = end - first;
  if (rows > 0 && rows <= (last === "" ? 1 : 2)) {
    return text.slice(0, lines.slice(0, first).reduce((length, line) => length + line.length + 1, 0));
  }
  const { kept, link } = scan(text);
  if (link !== undefined) return text.slice(0, link.start) + text.slice(link.start + 1, link.labelEnd);
  return text.slice(0, kept);
}

/** The marks that are open at the end of `text`, the outer mark first. */
function openMarks(text: string): Mark[] {
  return scan(text).open;
}

const WHITE = /\s/u;
const WORD = /[\p{L}\p{N}]/u;

/**
 * One read of `text` from the start: the open marks at its end, the length that shows (the start of a mark, a
 * backtick, or a backslash at the end), and the first link with no end: the place of its `[`, and the end of its label
 * when the label ended.
 */
function scan(text: string): { open: Mark[]; kept: number; link?: { start: number; labelEnd?: number } } {
  let open: Mark[] = [];
  let brackets: number[] = [];
  let fenced = false;
  let at = 0;
  while (at < text.length) {
    // A line start: a blank line, a code fence, and the start of a new block end the marks of a paragraph.
    if (at === 0 || text[at - 1] === "\n") {
      const end = text.indexOf("\n", at);
      const line = text.slice(at, end === -1 ? text.length : end);
      if (FENCE.test(line)) fenced = !fenced;
      if (fenced || FENCE.test(line)) {
        open = [];
        brackets = [];
        if (end === -1) return { open, kept: text.length };
        at = end + 1;
        continue;
      }
      const start = BLOCK_START.exec(line);
      if (line.trim() === "" || start !== null || TABLE_LINE.test(line)) {
        open = [];
        brackets = [];
      }
      at += start?.[0].length ?? 0;
      if (at >= text.length) break;
    }
    const c = text[at]!;
    const top = open.at(-1);
    if (top?.mark === "`") {
      if (c === "`") {
        const count = runLength(text, at);
        if (at + count === text.length) return { open, kept: at };
        if (count === top.count) open.pop();
        at += count;
      } else at += 1;
      continue;
    }
    if (c === "\\") {
      if (at + 1 === text.length) return { open, kept: at };
      at += 2;
      continue;
    }
    if (c === "`" || c === "*" || c === "_") {
      const count = runLength(text, at);
      if (at + count === text.length) return { open, kept: at };
      if (c === "`") open.push({ mark: "`", count });
      else open = delimiters(open, c, count, text[at - 1], text[at + count]!);
      at += count;
      continue;
    }
    if (c === "[") brackets.push(at);
    if (c === "]" && brackets.length > 0) {
      if (at + 1 === text.length) return { open, kept: text.length, link: { start: brackets.at(-1)!, labelEnd: at } };
      if (text[at + 1] === "(") {
        const end = text.indexOf(")", at + 2);
        if (end === -1) return { open, kept: text.length, link: { start: brackets.at(-1)!, labelEnd: at } };
        brackets.pop();
        at = end + 1;
        continue;
      }
      brackets.pop();
    }
    at += 1;
  }
  return { open, kept: text.length, ...brackets.length > 0 ? { link: { start: brackets[0]! } } : {} };
}

// The marks at a line start that show no character: a list marker, a heading mark, or a quote mark.
const LINE_MARKS = /^ {0,3}(?:[-*+]|\d{1,9}[.)]|#{1,6}|>)[ \t]+/;

/**
 * The number of the characters of `text` from `at` that show no character on the page: the marks of bold, emphasis,
 * and code, a backslash before a mark, the marks and the address of a link, line ends, and the marks at a line start.
 * The pacing releases them with the next character that shows.
 */
export function silentLength(text: string, at: number): number {
  let end = at;
  for (;;) {
    const lineStart = end === 0 || text[end - 1] === "\n" ? LINE_MARKS.exec(text.slice(end, end + 16)) : null;
    const c = text[end];
    if (lineStart !== null) end += lineStart[0].length;
    else if (c === "*" || c === "`" || c === "[" || c === "\n") end += 1;
    else if (c === "\\" && /[!-/:-@[-`{-~]/.test(text[end + 1] ?? "")) return end + 1 - at;
    else if (c === "]" && text[end + 1] === "(") {
      const close = text.indexOf(")", end + 2);
      end = close === -1 ? text.length : close + 1;
    } else return end - at;
  }
}

/** The open marks after a run of `count` stars or underscores between `before` and `after`. */
function delimiters(open: Mark[], mark: "*" | "_", count: number, before: string | undefined, after: string): Mark[] {
  const canClose = before !== undefined && !WHITE.test(before) && (mark === "*" || !WORD.test(after));
  const canOpen = !WHITE.test(after) && (mark === "*" || before === undefined || !WORD.test(before));
  const marks = open.map((entry) => ({ ...entry }));
  let rest = count;
  if (canClose) {
    while (rest > 0 && marks.at(-1)?.mark === mark) {
      const top = marks.at(-1)!;
      const taken = Math.min(top.count, rest);
      top.count -= taken;
      rest -= taken;
      if (top.count === 0) marks.pop();
    }
  }
  if (rest > 0 && canOpen) marks.push({ mark, count: rest });
  return marks;
}

function runLength(text: string, at: number): number {
  let end = at;
  while (text[end] === text[at]) end += 1;
  return end - at;
}
