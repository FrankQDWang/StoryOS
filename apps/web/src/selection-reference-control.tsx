import { useEffect } from "react";
import type { Editor } from "@tiptap/core";
import type { ProjectScope } from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import type { ChapterOrder } from "./chapter-number.ts";
import { readManuscriptParagraphs } from "./manuscript-doc.ts";
import { MANUSCRIPT_CLIPBOARD_TYPE } from "./manuscript-tiptap-adapter.ts";
import { referenceLabel, selectionReferences } from "./selection-reference.ts";
import { copiedReferences, REFERENCE_CLIPBOARD_TYPE, type DraftReference } from "./selection-reference-draft.ts";

/** The Chapter of the editor document and its Revision, for the references of the next message (ADR 0062). */
export type EditorReferenceSource = {
  scope: ProjectScope;
  chapterId: string;
  revisionId: string;
  /** The editor document is the Revision, with no unsaved author edits. */
  saved: boolean;
  tree?: ChapterOrder | undefined;
};

/**
 * The references of the editor selection, or of `range`, with their labels. A selection with a part that has no label
 * has none.
 */
export function selectedEntries(editor: Editor, source: EditorReferenceSource,
  { from, to }: { from: number; to: number } = editor.state.selection): Omit<DraftReference, "key">[] {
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

/**
 * A copy of the selection of the editor also gives its references to a paste in the composer, and tells a paste in the
 * manuscript where it is from. It runs after the copy of the library, which clears the clipboard.
 */
export function useReferenceCopy(editor: Editor, source: EditorReferenceSource, tracked: Set<string>): void {
  useEffect(() => {
    const copy = (event: ClipboardEvent) => {
      event.clipboardData?.setData(MANUSCRIPT_CLIPBOARD_TYPE, "1");
      const entries = selectedEntries(editor, source);
      if (entries.length > 0) {
        event.clipboardData?.setData(REFERENCE_CLIPBOARD_TYPE, copiedReferences(source.scope, tracked, entries,
          () => editor.state.doc));
      }
    };
    editor.view.dom.addEventListener("copy", copy);
    return () => editor.view.dom.removeEventListener("copy", copy);
  }, [editor, source.chapterId, source.revisionId, source.saved, source.tree]);
}
