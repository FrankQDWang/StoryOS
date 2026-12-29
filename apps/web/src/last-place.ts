import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { TextSelection } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";
import type { Editor } from "@tiptap/react";

import type { ProjectScope } from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import { keptPlaceKey } from "./accepted-at-click.ts";
import { isRecord, readRecord, writeRecord } from "./browser-record.ts";
import { dropHeldKey, jumpOpens, opensForJump, showsLastPlace } from "./chapter-open-focus.ts";
import { ownerOf, type Place, positionOf } from "./kept-caret.ts";
import { editsProject } from "./project-edit-lock.ts";
import { isProjectDeleted } from "./project-deleted.ts";
import { useReadOnlyTab } from "./read-only-line.tsx";
import type { Tree } from "./tree-acts.ts";

/** The place of the author in a Chapter: the caret, and the first paragraph in view with its distance from the top of the view. */
export interface LastPlace {
  readonly caret?: Place | undefined;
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
    ? { owner: caret.owner, offset: Math.max(0, caret.offset) } : undefined,
  view: isRecord(view) && typeof view.blockId === "string" && typeof view.top === "number"
    ? { blockId: view.blockId, top: view.top } : undefined };
}

/**
 * Keeps the place when this tab edits the Project, and drops the ones of the Chapters that `tree` does not have. A part
 * that `place` does not have stays as it was.
 */
export function keepLastPlace(scope: ProjectScope, chapterId: string, place: LastPlace, tree: Tree | undefined): void {
  if (!editsProject(scope.project_id) || isProjectDeleted(scope.project_id)) return;
  const inTree = tree && new Set(tree.volumes.flatMap((volume) => volume.chapters.map((chapter) => chapter.chapter_id)));
  const earlier = lastPlaceOf(scope, chapterId);
  const next = { caret: place.caret ?? earlier?.caret, view: place.view ?? earlier?.view };
  writeRecord("localStorage", lastPlacesKey(scope), Object.fromEntries(Object.entries({ ...lastPlaces(scope), [chapterId]: next })
    .filter(([id]) => inTree?.has(id) !== false)));
}

const panelOf = (view: EditorView) => view.dom.closest<HTMLElement>(".editor-panel");

/** The caret of the editor now. */
function caretIn({ state }: EditorView): Place {
  const { parent, parentOffset } = state.selection.$head;
  const kept = keptPlaceKey.getState(state);
  return kept !== undefined ? { owner: kept.owner, offset: Math.min(kept.offset, END) }
    // The candidate can be gone at the next open, so its paragraph has the caret.
    : parent.type.name === "blockProposal" ? { owner: String(parent.attrs.blockId), offset: END }
      : { owner: ownerOf(parent), offset: parentOffset };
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
 * the last place of the author. The editor keeps the place at its end. An editor of a read-only tab, or one that never
 * had the focus, has no caret of the author, so it keeps only its view.
 */
export function useLastPlace(editor: Editor | null, { places, editable, jumps, goesOn, arrives }: {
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
    let focused = false;
    const focuses = () => { focused = true; };
    const keep = () => { latest.current?.keep({ caret: focused && !reads ? caretIn(view) : undefined, view: viewIn(view) }); };
    const hides = () => { if (document.visibilityState === "hidden") keep(); };
    editor.on("focus", focuses);
    addEventListener("pagehide", keep);
    document.addEventListener("visibilitychange", hides);
    return () => {
      editor.off("focus", focuses);
      removeEventListener("pagehide", keep);
      document.removeEventListener("visibilitychange", hides);
      keep();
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
