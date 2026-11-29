import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { Editor } from "@tiptap/core";
import type { ProjectScope } from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import { readManuscriptParagraphs } from "./manuscript-doc.ts";
import { referenceLabel, selectionReferences, type ChapterOrder } from "./selection-reference.ts";
import {
  addDraftReferences, copiedReferences, draftCanAdd, REFERENCE_CLIPBOARD_TYPE, useReferenceDraft,
  type DraftReference,
} from "./selection-reference-draft.ts";

/** The Chapter of the editor document and its Revision, for the references of the next message (ADR 0062). */
export type EditorReferenceSource = {
  scope: ProjectScope;
  chapterId: string;
  revisionId: string;
  /** The editor document is the Revision, with no unsaved author edits. */
  saved: boolean;
  tree?: ChapterOrder | undefined;
};

/** The references of the editor selection with their labels. A selection with a part that has no label has none. */
function selectedEntries(editor: Editor, source: EditorReferenceSource): Omit<DraftReference, "key">[] {
  const { from, to } = editor.state.selection;
  const blocks = readManuscriptParagraphs(editor.state.doc);
  if (blocks === undefined || source.tree === undefined) return [];
  const entries: Omit<DraftReference, "key">[] = [];
  for (const selected of selectionReferences(editor.state.doc, { from, to }, source.chapterId, source.revisionId)) {
    const label = referenceLabel(source.tree, blocks, selected);
    if (label === undefined) return [];
    entries.push({ ...selected, label, moved: selected.reference.kind === "chapter_text" && !source.saved });
  }
  return entries;
}

/** The space between the bubble and the line of text next to it. */
const BUBBLE_GAP = 6;

/** The edges of a selection in the viewport, and the top of the panel that shows it. */
type SelectionAnchor = { first: number; last: number; firstLeft: number; lastLeft: number; panelTop: number };

/**
 * The bubble goes above the first line of the selection, so that it covers no selected line and not the next line.
 * When the top of the panel has no room for it, it goes below the last line.
 */
function bubblePosition(anchor: SelectionAnchor, height: number): { top: number; left: number } {
  const above = anchor.first - BUBBLE_GAP - height;
  return above >= anchor.panelTop ? { top: above, left: anchor.firstLeft }
    : { top: anchor.last + BUBBLE_GAP, left: anchor.lastLeft };
}

/**
 * The control at the selection of an editor that adds its text to the next assistant message. A copy
 * of the selection also gives its references to a paste in the composer.
 */
export function AddReferenceControl({ editor, source, tracked }: {
  editor: Editor;
  source: EditorReferenceSource;
  tracked: Set<string>;
}) {
  const draft = useReferenceDraft(source.scope);
  const [anchor, setAnchor] = useState<SelectionAnchor>();
  const bubble = useRef<HTMLButtonElement>(null);
  const [height, setHeight] = useState<number>();
  // The bubble is measured before the paint, so that its first frame is at its place.
  useLayoutEffect(() => {
    const shown = bubble.current?.offsetHeight;
    if (shown !== undefined && shown !== height) setHeight(shown);
  });
  useEffect(() => {
    const update = () => {
      const { from, to, empty } = editor.state.selection;
      if (empty || !editor.isFocused || selectedEntries(editor, source).length === 0) {
        setAnchor(undefined);
        return;
      }
      const start = editor.view.coordsAtPos(from, 1);
      const end = editor.view.coordsAtPos(to, -1);
      const panel = editor.view.dom.closest(".editor-panel");
      setAnchor({ first: start.top, last: end.bottom, firstLeft: start.left, lastLeft: end.left,
        panelTop: panel === null ? 0 : panel.getBoundingClientRect().top });
    };
    const hide = () => setAnchor(undefined);
    const copy = (event: ClipboardEvent) => {
      const entries = selectedEntries(editor, source);
      if (entries.length > 0) {
        event.clipboardData?.setData(REFERENCE_CLIPBOARD_TYPE, copiedReferences(source.scope, tracked, entries,
          () => editor.state.doc));
      }
    };
    editor.on("selectionUpdate", update);
    editor.on("focus", update);
    // A new tree or Revision can give a label to the selection that is already there.
    update();
    editor.on("blur", hide);
    editor.view.dom.addEventListener("copy", copy);
    globalThis.addEventListener("scroll", update, true);
    // A new width of the editor wraps the selected lines again.
    const resize = new ResizeObserver(update);
    resize.observe(editor.view.dom);
    return () => {
      resize.disconnect();
      editor.off("selectionUpdate", update);
      editor.off("focus", update);
      editor.off("blur", hide);
      editor.view.dom.removeEventListener("copy", copy);
      globalThis.removeEventListener("scroll", update, true);
    };
  }, [editor, source.chapterId, source.revisionId, source.saved, source.tree]);
  const entries = anchor === undefined ? [] : selectedEntries(editor, source);
  if (entries.length === 0 || !draftCanAdd(draft, entries.map((entry) => entry.reference))) return null;
  return <button type="button" className="add-selection-reference" data-add-selection-reference=""
    ref={bubble}
    style={height === undefined ? { visibility: "hidden" } : bubblePosition(anchor!, height)}
    // The editor keeps its selection while the author clicks the control.
    onMouseDown={(event) => event.preventDefault()}
    onClick={() => {
      addDraftReferences(source.scope, selectedEntries(editor, source), tracked);
      setAnchor(undefined);
    }}>添加到对话</button>;
}
