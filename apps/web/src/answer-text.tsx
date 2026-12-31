/// <reference types="vite/client" />
import type { ListItem, Nodes, Parent, Root, TableRow } from "mdast";
import { fromMarkdown } from "mdast-util-from-markdown";
import { gfmTableFromMarkdown } from "mdast-util-gfm-table";
import { cjkFriendlyExtension } from "micromark-extension-cjk-friendly";
import { gfmTable } from "micromark-extension-gfm-table";
import { Fragment, useMemo, type ReactNode } from "react";
import { webAddressSyntax } from "./answer-address.ts";
import { firstOpenMark, tableHold, withoutOpenLine } from "./growing-markdown.ts";
import { type ShownText, usePacedText } from "./paced-text.ts";
import type { InkBatch } from "./text-pacing.ts";
// The style sheet of the answer. Vite puts its rules in the style sheet of the build.
import "./assistant-answer.css";

/**
 * The answer text of the model with a small set of Markdown: paragraphs, line breaks, a heading as a bold line, block
 * quotes, unordered and ordered lists, bold, italic, inline code, links to `http` and `https` addresses, and tables
 * (GFM). A CommonMark parser reads the text. The CJK extension lets bold and italic end at Chinese punctuation, as in
 * `**注意：**内容`. This makes React elements only, so HTML in an answer shows as text. Each other node (a code block,
 * an image, HTML, a link to another address) shows as its text. `current` marks the result of the current turn.
 * With `pace`, the text grows at the pace of its key until `pace.ended`.
 */
export function AnswerText({ text, className, current = false, pace }: { text: string; className: string;
  current?: boolean; pace?: AnswerPace | undefined }) {
  const { blocks, busy } = useTextBlocks(text, pace);
  return <div className={`${className} assistant-answer text-blocks`} data-assistant-result={current ? "" : undefined}
    data-answer-part="" aria-busy={busy ? true : undefined}>{blocks}</div>;
}

/**
 * The blocks of a text of the model in the Markdown of `AnswerText`, for an element with the class `text-blocks`, and
 * `busy` while characters wait. A Work Note has them too.
 */
export function useTextBlocks(text: string, pace: AnswerPace | undefined): { blocks: ReactNode[]; busy: boolean } {
  // A CR line end is a line feed, so that no CR shows as a space in the text.
  const source = text.replace(/\r\n?/g, "\n");
  const ended = pace?.ended ?? true;
  const shape = useMemo(() => answerShape(source, ended), [source, ended]);
  const shown = usePacedText(pace?.key, shape.text, shape.bound, ended, pace?.group);
  const paced = pace !== undefined;
  const blocks = useMemo(() => renderShape(shape, shown.released, paced ? shown.batches : undefined),
    [shape, shown.released, shown.batches, paced]);
  return { blocks, busy: shown.busy };
}

/** The pace of one answer text or Work Note: its key, the group of its key, and whether more text comes. */
export type AnswerPace = { readonly key: string; readonly group: string; readonly ended: boolean };

/**
 * The pace of the answer at `place` among the answers of the Run `runId` (`nextAnswer`). Its own key keeps the pace of
 * that answer from its Run Preview to its result, and a text that leaves the page takes its pace away with it: the key
 * of the Run only groups the texts of the Run (issue 2524).
 */
export const answerPace = (runId: string, place: number, ended: boolean): AnswerPace =>
  ({ key: `${runId} answer ${place}`, group: runId, ended });

/** The shown part of the plain `text`, with each release that fades in its own element. */
export function InkedText({ text, shown }: { text: string; shown: ShownText }) {
  return leaf(text, { type: "text", value: text }, { source: text, lines: [], around: [],
    walk: { at: 0, limit: shown.released, ink: shown.batches } }, 0);
}

/** The parsed text, the text that the author sees of it, and the length of that text that can show now. */
export type AnswerShape = { readonly tree: Root; readonly source: string; readonly lines: readonly string[];
  readonly text: string; readonly bound: number };

/**
 * The shape of `text`. Before the end, the parser reads the text with no last line start that can still change. The
 * text that can show stops before an inline part that ends in the marks at the end of the text, and before the first
 * character of the last block that a later character can make a mark. So each part that shows is a start of the text
 * that the author sees of the complete answer.
 */
export function answerShape(text: string, ended: boolean): AnswerShape {
  const source = ended ? text : withoutOpenLine(text);
  const tree = fromMarkdown(source, {
    // A later definition line would make a reference of an earlier text, so the answer has no definitions.
    extensions: [gfmTable(), webAddressSyntax(), cjkFriendlyExtension(), { disable: { null: ["definition"] } }],
    mdastExtensions: [gfmTableFromMarkdown()],
  });
  const walk: Walk = { at: 0, limit: Infinity, leaves: [], spans: [] };
  const lines = source.split("\n");
  children(tree, { source, lines, around: [], walk }, true);
  const shown = walk.leaves!.map((leaf) => leaf.value).join("");
  let bound = shown.length;
  if (!ended) {
    // A mark run at the end can still change the parts that end in it, and an address can still take its last marks.
    const tail = source.length - /[*_`]*$/.exec(source)![0].length;
    const linkTail = source.length - /[*_`!"',.:;?\]~]*$/.exec(source)![0].length;
    for (const span of walk.spans!) {
      const end = span.node.position?.end.offset ?? -1;
      if (end >= (span.node.type === "link" ? linkTail : tail)) bound = Math.min(bound, span.start);
    }
    const block = openBlock(tree, source);
    const blockStart = block?.position?.start.offset ?? Infinity;
    const from = block?.type === "paragraph" ? tableHold(source, blockStart) : Infinity;
    for (const leaf of block === undefined ? [] : walk.leaves!) {
      const start = leaf.node.position?.start.offset;
      const end = leaf.node.position?.end.offset;
      if (start === undefined || end === undefined || start < blockStart) continue;
      if (leaf.node.type === "break" && start >= from) {
        bound = Math.min(bound, leaf.start);
        break;
      }
      if (leaf.node.type !== "text") continue;
      const at = firstOpenMark(source, start, end, leaf.value, from);
      if (at >= 0) {
        bound = Math.min(bound, leaf.start + at);
        break;
      }
    }
  }
  return { tree, source, lines, text: shown, bound };
}

/** The last block of `tree` when more text can still go into it. */
function openBlock(tree: Root, source: string): Nodes | undefined {
  let last: Nodes = tree;
  while ((last.type === "root" || last.type === "blockquote" || last.type === "list" || last.type === "listItem")
    && last.children.length > 0) last = last.children.at(-1)!;
  if (last.type === "root" || last.position === undefined) return undefined;
  const after = source.slice(last.position.end.offset);
  return /\n[ \t]*\n/.test(after) || (last.type === "heading" && after.includes("\n")) ? undefined
    : last;
}

/** The elements of the first `limit` characters that the author sees of `shape`. */
export function renderShape(shape: AnswerShape, limit: number, ink?: readonly InkBatch[]): ReactNode[] {
  return children(shape.tree, { source: shape.source, lines: shape.lines, around: [],
    walk: { at: 0, limit, ...ink === undefined ? {} : { ink } } }, true);
}

/**
 * The fade of a release continues from its release time, also in an element that takes the place of another one, as
 * the settled answer of a Run does.
 */
const fadeFrom = (batch: InkBatch) => (element: HTMLElement | null) => {
  for (const fade of element?.getAnimations?.() ?? []) fade.currentTime = Math.max(0, performance.now() - batch.at);
};

/**
 * The walk of the tree in the order of the text that the author sees: `at` is the length of that text before the
 * next leaf, and only the text before `limit` shows. The measure of a shape keeps each leaf and each inline part.
 */
type Walk = { at: number; readonly limit: number; readonly ink?: readonly InkBatch[];
  readonly leaves?: Array<{ start: number; node: Nodes; value: string }>;
  readonly spans?: Array<{ start: number; node: Nodes }> };

/**
 * The source text and its lines, the steps that remove the marks of each quote and list around a node from a line,
 * `inLink` inside the label of a link, and the walk.
 * A step removes the marks of one container, from the outer container to the inner container.
 */
type Context = { source: string; lines: readonly string[]; around: Array<(line: string) => string>;
  inLink?: true; walk: Walk };

// The marks of one quote: up to three spaces, `>`, and one optional space. A lazy line has no marks.
const quoteMarks = (line: string) => line.replace(/^ {0,3}> ?/, "");

/** The children of `parent`. `blocks` is true when they are blocks: a node shown as text then gets a paragraph. */
function children(parent: Parent, context: Context, blocks: boolean, tight = false): ReactNode[] {
  return parent.children.map((child, key) => node(child, context, key, blocks, tight));
}

function node(shown: Nodes, context: Context, key: number, block: boolean, tight: boolean): ReactNode {
  const { walk } = context;
  if (walk.at >= walk.limit) return null;
  if (!block && shown.type !== "text" && shown.type !== "break") walk.spans?.push({ start: walk.at, node: shown });
  switch (shown.type) {
    case "paragraph":
      // The paragraph of an item of a tight list has no element of its own.
      return tight ? <Fragment key={key}>{children(shown, context, false)}</Fragment>
        : <p key={key}>{children(shown, context, false)}</p>;
    case "heading":
      return <p key={key}><strong>{children(shown, context, false)}</strong></p>;
    case "blockquote":
      return <blockquote key={key}>
        {children(shown, { ...context, around: [...context.around, quoteMarks] }, true)}
      </blockquote>;
    case "list": {
      // A list is tight when no blank line is between its items or in an item (CommonMark).
      const tight = shown.spread !== true && shown.children.every((item) => item.spread !== true);
      const items = Array.from(reached(shown.children, walk), (item, at) => <li key={at}>
        {children(item, { ...context, around: [...context.around, itemIndent(item, context)] }, true, tight)}
      </li>);
      return shown.ordered === true ? <ol key={key} start={shown.start ?? 1}>{items}</ol> : <ul key={key}>{items}</ul>;
    }
    case "strong":
      return <strong key={key}>{children(shown, context, false)}</strong>;
    case "emphasis":
      return <em key={key}>{children(shown, context, false)}</em>;
    case "link":
      // Only a web address is a link, and an address in the label of a link is text.
      if (context.inLink === true || !webAddress.test(shown.url)) break;
      // The page opens a link in a new tab with no access to this page.
      return <a key={key} href={shown.url} target="_blank" rel="noopener noreferrer">
        {children(shown, { ...context, inLink: true }, false)}</a>;
    case "table": {
      // Each row has the cells of the head row (GFM): a missing cell is empty, and an excess cell does not show.
      const [head, ...body] = shown.children;
      const cells = (row: TableRow, Cell: "th" | "td") => Array.from({ length: head!.children.length }, (_, at) =>
        <Cell key={at}>{row.children[at] === undefined ? null : children(row.children[at], context, false)}</Cell>);
      // A table that is wider than the panel moves inside its own box.
      return <div key={key} className="text-blocks-table"><table>
        <thead><tr>{cells(head!, "th")}</tr></thead>
        {body.length === 0 ? null
          : <tbody>{Array.from(reached(body, walk), (row, at) => <tr key={at}>{cells(row, "td")}</tr>)}</tbody>}
      </table></div>;
    }
    case "inlineCode":
      return <code key={key}>{leaf(shown.value, shown, context, key)}</code>;
    case "text":
      return leaf(shown.value, shown, context, key);
    case "break":
      return leaf("\n", shown, context, key);
  }
  const text = leaf(literal(shown, context), shown, context, key);
  return block ? <p key={key}>{text}</p> : text;
}

const webAddress = /^https?:\/\//i;

/**
 * The items of `nodes` that the walk reaches, one at a time, so the walk of an item ends before the next item. An item
 * or a row with text shows when its first character shows, and one with no character when the text reached its place.
 */
function* reached<T extends Nodes>(nodes: readonly T[], walk: Walk): Generator<T> {
  for (const item of nodes) {
    if (walk.at > walk.limit || (walk.at === walk.limit && hasText(item))) return;
    yield item;
  }
}

/** True when `node` gives a character to the text that the author sees. */
function hasText(node: Nodes): boolean {
  if ("children" in node) return node.children.some((child) => hasText(child as Nodes));
  return !("value" in node) || node.value !== "";
}

/** The part of `value` before the limit of the walk, with each release that fades in its own element. */
function leaf(value: string, shown: Nodes, context: Context, key: number): ReactNode {
  const { walk } = context;
  const start = walk.at;
  walk.at += value.length;
  walk.leaves?.push({ start, node: shown, value });
  const end = Math.min(walk.at, walk.limit);
  const batches = walk.ink ?? [];
  if (batches.length === 0 || end <= batches[0]!.start) return value.slice(0, end - start);
  const parts: ReactNode[] = [];
  let from = start;
  batches.forEach((batch, index) => {
    const first = Math.max(batch.start, from);
    const last = Math.min(batches[index + 1]?.start ?? end, end);
    if (first >= last) return;
    if (first > from) parts.push(value.slice(from - start, first - start));
    parts.push(<span key={batch.start} className="answer-ink" ref={fadeFrom(batch)}>
      {value.slice(first - start, last - start)}</span>);
    from = last;
  });
  if (from < end) parts.push(value.slice(from - start, end - start));
  return <Fragment key={key}>{parts}</Fragment>;
}

/** `line` with the marks of the containers of `context` removed. */
const inside = (line: string, context: Context) => context.around.reduce((rest, step) => step(rest), line);

/**
 * The step that removes the indent of the content of `item` from a line: the spaces before the marker, the marker,
 * and the spaces up to the first child (one space when the first child starts on a later line).
 */
function itemIndent(item: ListItem, context: Context): (line: string) => string {
  const { start } = item.position!;
  const line = inside(context.lines[start.line - 1]!, context);
  const marker = /^( *)([-*+]|\d{1,9}[.)])/.exec(line);
  const first = item.children[0]?.position?.start;
  const width = first !== undefined && first.line === start.line ? (marker?.[1]!.length ?? 0) + first.column - start.column
    : (marker?.[0].length ?? 0) + 1;
  const indent = new RegExp(`^ {0,${width}}`);
  return (rest) => rest.replace(indent, "");
}

/**
 * The source text of `shown`. A line after the first loses only the marks of the quotes and lists around the node.
 * A node that a transform of the parser made (an email address) has no position: it shows the text in it.
 */
function literal(shown: Nodes, context: Context): string {
  if (shown.position === undefined) return plain(shown);
  const { start, end } = shown.position;
  return context.source.slice(start.offset, end.offset).split("\n")
    .map((line, at) => at === 0 ? line : inside(line, context)).join("\n");
}

/** The text in `shown`. */
function plain(shown: Nodes): string {
  return "value" in shown ? shown.value : "children" in shown ? shown.children.map(plain).join("") : "";
}
