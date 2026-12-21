/// <reference types="vite/client" />
import type { ListItem, Nodes, Parent, TableRow } from "mdast";
import { fromMarkdown } from "mdast-util-from-markdown";
import { gfmTableFromMarkdown } from "mdast-util-gfm-table";
import { cjkFriendlyExtension } from "micromark-extension-cjk-friendly";
import { gfmTable } from "micromark-extension-gfm-table";
import { Fragment, useMemo, type ReactNode } from "react";
import { webAddressSyntax } from "./answer-address.ts";
import { growingSource } from "./growing-markdown.ts";
import { usePacedText } from "./paced-text.ts";
import type { InkBatch } from "./text-pacing.ts";
// The style sheet of the answer. Vite puts its rules in the style sheet of the build.
import "./assistant-answer.css";

/**
 * The answer text of the model with a small set of Markdown: paragraphs, line breaks, a heading as a bold line, block
 * quotes, unordered and ordered lists, bold, italic, inline code, links to `http` and `https` addresses, and tables
 * (GFM). A CommonMark parser reads the text. The CJK extension lets bold and italic end at Chinese punctuation, as in
 * `**注意：**内容`. This makes React elements only, so HTML in an answer shows as text. Each other node (a code block,
 * an image, HTML, a link to another address) shows as its text. `current` marks the result of the current turn.
 * With `pace`, the text grows while a Run works: its characters show at the pace of `usePacedText` and fade in, and
 * the incomplete marks at its end do not show (ADR 0145). `pace.key` is the Run, and `pace.ended` is true when the
 * text does not grow more.
 */
export function AnswerText({ text, className, current = false, pace }: { text: string; className: string;
  current?: boolean; pace?: { key: string; ended: boolean } | undefined }) {
  // A CR line end is a line feed, so that no CR shows as a space in the text.
  const shown = usePacedText(pace?.key, text.replace(/\r\n?/g, "\n"), pace?.ended ?? true);
  const parsed = useMemo(() => {
    const source = shown.growing ? growingSource(shown.text) : shown.text;
    const tree = fromMarkdown(source, {
      extensions: [gfmTable(), webAddressSyntax(), cjkFriendlyExtension()],
      mdastExtensions: [gfmTableFromMarkdown()],
    });
    return { tree, source };
  }, [shown.text, shown.growing]);
  const paced = pace !== undefined;
  const blocks = useMemo(() => children(parsed.tree, { source: parsed.source, lines: parsed.source.split("\n"),
    around: [], ...paced ? { ink: shown.batches } : {} }, true), [parsed, shown.batches, paced]);
  return <div className={`${className} assistant-answer`} data-assistant-result={current ? "" : undefined}
    data-answer-part="">{blocks}</div>;
}

/**
 * The source text and its lines, the steps that remove the marks of each quote and list around a node from a line, and
 * `inLink` inside the label of a link, and `ink`, the releases that fade, in a text that grows.
 * A step removes the marks of one container, from the outer container to the inner container.
 */
type Context = { source: string; lines: readonly string[]; around: Array<(line: string) => string>;
  inLink?: true; ink?: readonly InkBatch[] };

// The marks of one quote: up to three spaces, `>`, and one optional space. A lazy line has no marks.
const quoteMarks = (line: string) => line.replace(/^ {0,3}> ?/, "");

/** The children of `parent`. `blocks` is true when they are blocks: a node shown as text then gets a paragraph. */
function children(parent: Parent, context: Context, blocks: boolean, tight = false): ReactNode[] {
  return parent.children.map((child, key) => node(child, context, key, blocks, tight));
}

function node(shown: Nodes, context: Context, key: number, block: boolean, tight: boolean): ReactNode {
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
      const items = shown.children.map((item, at) => <li key={at}>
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
      return <div key={key} className="assistant-answer-table"><table>
        <thead><tr>{cells(head!, "th")}</tr></thead>
        {body.length === 0 ? null : <tbody>{body.map((row, at) => <tr key={at}>{cells(row, "td")}</tr>)}</tbody>}
      </table></div>;
    }
    case "inlineCode":
      return <code key={key}>{inked(shown.value, shown, context)}</code>;
    case "text":
      return context.ink === undefined ? shown.value : <Fragment key={key}>{inked(shown.value, shown, context)}</Fragment>;
    case "break":
      return "\n";
  }
  return block ? <p key={key}>{literal(shown, context)}</p> : literal(shown, context);
}

const webAddress = /^https?:\/\//i;

/**
 * `value`, the text of `shown`, with each part of a release that fades in its own element. The text of a node can skip
 * characters of the source (an escape, the indent of a line), so each character of the text goes with the next same
 * character of the source of the node.
 */
function inked(value: string, shown: Nodes, context: Context): ReactNode[] {
  const ink = context.ink;
  const start = shown.position?.start.offset;
  const end = shown.position?.end.offset;
  if (ink === undefined || ink.length === 0 || start === undefined || end === undefined || end <= ink[0]!.start) {
    return [value];
  }
  const parts: ReactNode[] = [];
  let from = 0;
  let batch = -1;
  let at = start;
  for (let index = 0; index <= value.length; index++) {
    let next = batch;
    if (index < value.length) {
      while (at < end && context.source[at] !== value[index]) at += 1;
      while (next + 1 < ink.length && ink[next + 1]!.start <= at) next += 1;
      at += 1;
    }
    if (index === value.length || next !== batch) {
      const part = value.slice(from, index);
      if (part !== "") {
        parts.push(batch === -1 ? part : <span key={ink[batch]!.start} className="answer-ink">{part}</span>);
      }
      from = index;
      batch = next;
    }
  }
  return parts;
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
