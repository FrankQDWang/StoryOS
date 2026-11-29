/// <reference types="vite/client" />
import type { Nodes, Parent } from "mdast";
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
    return children(tree, source, true);
  }, [text]);
  return <div className={`${className} assistant-answer`} data-assistant-result={current ? "" : undefined}>{shown}</div>;
}

/** The children of `parent`. `blocks` is true when they are blocks: a node shown as text then gets a paragraph. */
function children(parent: Parent, source: string, blocks: boolean, tight = false): ReactNode[] {
  return parent.children.map((child, key) => node(child, source, key, blocks, tight));
}

function node(shown: Nodes, source: string, key: number, block: boolean, tight: boolean): ReactNode {
  switch (shown.type) {
    case "paragraph":
      // The paragraph of an item of a tight list has no element of its own.
      return tight ? <Fragment key={key}>{children(shown, source, false)}</Fragment>
        : <p key={key}>{children(shown, source, false)}</p>;
    case "heading":
      return <p key={key}><strong>{children(shown, source, false)}</strong></p>;
    case "blockquote":
      return <blockquote key={key}>{children(shown, source, true)}</blockquote>;
    case "list": {
      // A list is tight when no blank line is between its items or in an item (CommonMark).
      const tight = shown.spread !== true && shown.children.every((item) => item.spread !== true);
      const items = shown.children.map((item, at) => <li key={at}>{children(item, source, true, tight)}</li>);
      return shown.ordered === true ? <ol key={key} start={shown.start ?? 1}>{items}</ol> : <ul key={key}>{items}</ul>;
    }
    case "strong":
      return <strong key={key}>{children(shown, source, false)}</strong>;
    case "emphasis":
      return <em key={key}>{children(shown, source, false)}</em>;
    case "text":
      return shown.value;
    case "break":
      return "\n";
    default:
      return block ? <p key={key}>{literal(shown, source)}</p> : literal(shown, source);
  }
}

/**
 * The source text of `shown`. A line after the first loses the white space and `>` marks of the quotes and lists
 * around the node, up to the column where the node starts.
 */
function literal(shown: Nodes, source: string): string {
  const { start, end } = shown.position!;
  const around = new RegExp(`^[ \\t>]{0,${start.column - 1}}`);
  return source.slice(start.offset, end.offset).split("\n")
    .map((line, at) => at === 0 ? line : line.replace(around, "")).join("\n");
}
