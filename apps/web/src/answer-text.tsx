/// <reference types="vite/client" />
import type { ListItem, Nodes, Parent } from "mdast";
import { fromMarkdown } from "mdast-util-from-markdown";
import { gfmAutolinkLiteralFromMarkdown } from "mdast-util-gfm-autolink-literal";
import { gfmTableFromMarkdown } from "mdast-util-gfm-table";
import { cjkFriendlyExtension } from "micromark-extension-cjk-friendly";
import { gfmAutolinkLiteral } from "micromark-extension-gfm-autolink-literal";
import { gfmTable } from "micromark-extension-gfm-table";
import { Fragment, useMemo, type ReactNode } from "react";
// The style sheet of the answer. Vite puts its rules in the style sheet of the build.
import "./assistant-answer.css";

/**
 * The answer text of the model with the small set of Markdown of ADR 0108 section 1: paragraphs, line breaks, a
 * heading as a bold line, block quotes, unordered and ordered lists, bold, and italic. A CommonMark parser reads the
 * text. The parser also knows tables and addresses, so that they show as their text. The CJK extension lets bold and
 * italic end at Chinese punctuation, as in `**注意：**内容`. This makes React elements only, so HTML in an answer
 * shows as text. Each other node (code, links, images, tables, HTML) shows as its text. `current` marks the result of
 * the current turn.
 */
export function AnswerText({ text, className, current = false }: { text: string; className: string;
  current?: boolean }) {
  const shown = useMemo(() => {
    // A CR line end is a line feed, so that no CR shows as a space in the text.
    const source = text.replace(/\r\n?/g, "\n");
    const tree = fromMarkdown(source, {
      extensions: [gfmTable(), gfmAutolinkLiteral(), cjkFriendlyExtension()],
      mdastExtensions: [gfmTableFromMarkdown(), gfmAutolinkLiteralFromMarkdown()],
    });
    return children(tree, { source, lines: source.split("\n"), around: [] }, true);
  }, [text]);
  return <div className={`${className} assistant-answer`} data-assistant-result={current ? "" : undefined}>{shown}</div>;
}

/**
 * The source text and its lines, and the steps that remove the marks of each quote and list around a node from a line.
 * A step removes the marks of one container, from the outer container to the inner container.
 */
type Context = { source: string; lines: readonly string[]; around: Array<(line: string) => string> };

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
    case "text":
      return shown.value;
    case "break":
      return "\n";
    default:
      return block ? <p key={key}>{literal(shown, context)}</p> : literal(shown, context);
  }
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
