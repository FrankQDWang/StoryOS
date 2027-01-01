import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { TextSelection, type Transaction } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";
import type { Editor } from "@tiptap/react";

import type { InsertionPoint, ProjectScope } from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import { keptPlaceKey } from "./accepted-at-click.ts";
import { isRecord, readRecord, writeRecord } from "./browser-record.ts";
import { dropHeldKey, jumpOpens, opensForJump, showsLastPlace } from "./chapter-open-focus.ts";
import { ownerOf, type Place, positionOf } from "./kept-caret.ts";
import { readManuscriptParagraphs } from "./manuscript-doc.ts";
import { cardButton, isStoryosHydrateTransaction } from "./manuscript-tiptap-adapter.ts";
import { editsProject } from "./project-edit-lock.ts";
import { isProjectDeleted } from "./project-deleted.ts";
import { useReadOnlyTab } from "./read-only-line.tsx";

/**
 * The place of the author in a Chapter: the caret, and the first paragraph in view with its distance from the top of the view.
 * A caret with no `placed` is of an earlier release, which also kept a caret that the page put there.
 */
export interface LastPlace {
  readonly caret?: Place & { readonly placed?: true } | undefined;
  readonly view?: { readonly blockId: string; readonly top: number } | undefined;
}

/** The end of a paragraph, as a number that JSON has. */
const END = Number.MAX_SAFE_INTEGER;

/** The places of one Project, for each tab of this browser. */
export const lastPlacesKey = (scope: ProjectScope): string => `last_places:${scope.owner_user_id}:${scope.project_id}`;
const lastPlaces = (scope: ProjectScope) => readRecord("localStorage", lastPlacesKey(scope)) ?? {};

export function lastPlaceOf(scope: ProjectScope, chapterId: string): LastPlace | undefined {
  const place = lastPlaces(scope)[chapterId];
  if (!isRecord(place)) return undefined;
  const { caret, view } = place;
  return { caret: isRecord(caret) && typeof caret.owner === "string" && typeof caret.offset === "number"
    ? { owner: caret.owner, offset: Math.max(0, caret.offset), ...(caret.placed === true ? { placed: true } : {}) } : undefined,
  view: isRecord(view) && typeof view.blockId === "string" && typeof view.top === "number"
    ? { blockId: view.blockId, top: view.top } : undefined };
}

/**
 * Keeps the place when this tab edits the Project, and drops the ones of the Chapters that are not in `known`. A part that
 * `place` does not have stays as it was.
 */
export function keepLastPlace(scope: ProjectScope, chapterId: string, place: LastPlace, known: ReadonlyMap<string, unknown>): void {
  if (!editsProject(scope.project_id) || isProjectDeleted(scope.project_id)) return;
  const earlier = lastPlaceOf(scope, chapterId);
  const next = { caret: place.caret ?? earlier?.caret, view: place.view ?? earlier?.view };
  writeRecord("localStorage", lastPlacesKey(scope), Object.fromEntries(Object.entries({ ...lastPlaces(scope), [chapterId]: next })
    .filter(([id]) => known.size === 0 || known.has(id))));
}

const panelOf = (view: EditorView) => view.dom.closest<HTMLElement>(".editor-panel");

/** The caret of the editor in the text of the Chapter. */
function textCaret({ state }: EditorView): Place {
  const { parent, parentOffset } = state.selection.$head;
  // The candidate can be gone at the next open, so its paragraph has the caret.
  return parent.type.name === "blockProposal" ? { owner: String(parent.attrs.blockId), offset: END }
    : { owner: ownerOf(parent), offset: parentOffset };
}

/** The caret of the editor now. */
function caretIn(view: EditorView): Place {
  const kept = keptPlaceKey.getState(view.state);
  return kept === undefined ? textCaret(view) : { owner: kept.owner, offset: Math.min(kept.offset, END) };
}

/** The caret of the editor as the Insertion Point of a request, in the Chapter text of `revisionId`. */
export function insertionPointIn(view: EditorView, revisionId: string): InsertionPoint | undefined {
  const blocks = readManuscriptParagraphs(view.state.doc) ?? [];
  for (const { owner, offset } of [caretIn(view), textCaret(view)]) {
    const block = blocks.find((item) => item.manuscript_block_id === owner);
    if (block !== undefined) {
      return { base_authoritative_revision_id: revisionId, coordinate_profile: "storyos.editor.utf16-code-unit.v1",
        point: { manuscript_block_id: owner, offset: Math.min(offset, block.text.length) } };
    }
  }
  return undefined;
}

/** The first paragraph in view, or the last one when only a candidate after it is in view. */
function viewIn(view: EditorView): LastPlace["view"] {
  const top = panelOf(view)?.getBoundingClientRect().top ?? 0;
  let [found, inView]: [LastPlace["view"], boolean] = [undefined, false];
  view.state.doc.forEach((node, position) => {
    if (inView || node.type.name === "blockProposal") return;
    const block = view.nodeDOM(position);
    const box = block instanceof HTMLElement ? block.getBoundingClientRect() : undefined;
    if (box === undefined || box.height === 0) return;
    found = { blockId: String(node.attrs.id), top: box.top - top };
    inView = box.bottom > top;
  });
  return found;
}

/** Scrolls to the paragraph of `place` with its distance, and tells if the text has it. */
function showView(view: EditorView, place: LastPlace["view"]): boolean {
  const panel = panelOf(view);
  let block: Node | null = null;
  view.state.doc.forEach((node, position) => {
    if (node.type.name !== "blockProposal" && node.attrs.id === place?.blockId) block = view.nodeDOM(position);
  });
  const found = block as Node | null;
  if (panel === null || place === undefined || !(found instanceof HTMLElement)) return false;
  panel.scrollTop += found.getBoundingClientRect().top - panel.getBoundingClientRect().top - place.top;
  return true;
}

export function showStart(view: EditorView): void {
  const panel = panelOf(view);
  if (panel !== null) panel.scrollTop = 0;
}

/**
 * Who gives the place at the start of an editor (docs/design/ui-standards.md, "Manuscript"): a jump of the author, also one
 * that a later act ended (`jump`); the editor before it, when the same text goes on (`text`): only the view stays; or
 * the last place of the author. The editor keeps the place at its end. An editor of a read-only tab, or one whose caret no
 * act of the author gave, keeps only its view.
 *
 * `placed` tells if an act of the author gave the caret: this hook sets it for the last place and for an input in the text,
 * and the editor sets it for a jump.
 */
export function useLastPlace(editor: Editor | null, { placed, places, editable, jumps, goesOn, arrives }: {
  placed: { current: boolean };
  places: { readonly read: () => LastPlace | undefined; readonly keep: (place: LastPlace) => void } | undefined;
  editable: boolean;
  jumps: boolean;
  goesOn: boolean;
  /** The editor of an Arriving Chapter: another editor of the Chapter comes after it. */
  arrives: boolean;
}): void {
  const readOnlyTab = useReadOnlyTab();
  const [from] = useState(() => jumps ? "jump" : goesOn ? "text" : opensForJump() ? "jump" : "last");
  const [reads] = useState(readOnlyTab);
  const latest = useRef(places);
  latest.current = places;
  useLayoutEffect(() => {
    if (editor === null || places === undefined) return;
    const { view } = editor;
    const place = from === "jump" ? undefined : places.read();
    const caret = from === "last" && !reads && place?.caret !== undefined ? positionOf(view.state.doc, place.caret) : undefined;
    if (caret !== undefined) view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, caret)));
    if (from !== "jump" && !showView(view, place?.view) && from === "last") showStart(view);
    // A read-only editor takes no input, so its open is done here.
    if (reads && !arrives) jumpOpens();
    placed.current = caret !== undefined && place?.caret?.placed === true;
    const keep = () => { latest.current?.keep({ caret: placed.current && !reads ? { ...caretIn(view), placed: true } : undefined,
      view: viewIn(view) }); };
    const hides = () => { if (document.visibilityState === "hidden") keep(); };
    addEventListener("pagehide", keep);
    document.addEventListener("visibilitychange", hides);
    return () => {
      removeEventListener("pagehide", keep);
      document.removeEventListener("visibilitychange", hides);
      keep();
    };
  }, [editor]);
  useLayoutEffect(() => {
    if (editor === null) return;
    const { dom } = editor.view;
    let { selection } = editor.state;
    const presses = (event: Event) => {
      if (cardButton(event.target) === null) placed.current = true;
    };
    // A key counts only when it moves the caret or changes the text. The page marks the transactions that put the caret.
    const moves = ({ transaction }: { transaction: Transaction }) => {
      const moved = transaction.docChanged || !transaction.selection.eq(selection);
      ({ selection } = transaction);
      if (moved && !isStoryosHydrateTransaction(transaction) && transaction.getMeta(keptPlaceKey) === undefined) placed.current = true;
    };
    dom.addEventListener("pointerdown", presses);
    editor.on("transaction", moves);
    return () => {
      dom.removeEventListener("pointerdown", presses);
      editor.off("transaction", moves);
    };
  }, [editor]);
  // The caret of the last place shows when the text first takes input, so no caret shows that takes no letter.
  const started = useRef(false);
  useEffect(() => {
    if (editor === null || places === undefined || !editable || started.current) return;
    started.current = true;
    const shows = from === "last" && !reads && showsLastPlace();
    if (!arrives) jumpOpens();
    if (!shows) return;
    dropHeldKey();
    editor.view.focus();
  }, [editor, editable]);
}
