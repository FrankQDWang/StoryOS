import type { EditorView } from "@tiptap/pm/view";

import type { ProjectScope } from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import { keptPlaceKey } from "./accepted-at-click.ts";
import { ownerOf, type Place } from "./kept-caret.ts";
import { editsProject } from "./project-edit-lock.ts";
import { isProjectDeleted } from "./project-deleted.ts";
import type { Tree } from "./tree-acts.ts";

/** The place of the author in a Chapter: the caret, and the first paragraph in view with its distance from the top of the view. */
export interface LastPlace {
  readonly caret: Place | undefined;
  readonly view: { readonly blockId: string; readonly top: number } | undefined;
}

/** The end of a paragraph, as a number that JSON has. */
const END = Number.MAX_SAFE_INTEGER;

/** The places of one Project, for each tab of this browser (`localStorage`). */
export const lastPlacesKey = (scope: ProjectScope): string => `last_places:${scope.owner_user_id}:${scope.project_id}`;

function lastPlaces(scope: ProjectScope): Record<string, LastPlace | undefined> {
  try {
    return JSON.parse(globalThis.localStorage.getItem(lastPlacesKey(scope)) ?? "{}") as Record<string, LastPlace>;
  } catch {
    // A browser that blocks the site data opens each Chapter at its start.
    return {};
  }
}

export const lastPlaceOf = (scope: ProjectScope, chapterId: string): LastPlace | undefined => lastPlaces(scope)[chapterId];

/** Keeps the place when this tab edits the Project, and drops the ones of the Chapters that `tree` does not have. */
export function keepLastPlace(scope: ProjectScope, chapterId: string, place: LastPlace, tree: Tree | undefined): void {
  if (!editsProject(scope.project_id) || isProjectDeleted(scope.project_id)) return;
  const inTree = tree && new Set(tree.volumes.flatMap((volume) => volume.chapters.map((chapter) => chapter.chapter_id)));
  const places = Object.entries({ ...lastPlaces(scope), [chapterId]: place }).filter(([id]) => inTree?.has(id) !== false);
  try {
    globalThis.localStorage.setItem(lastPlacesKey(scope), JSON.stringify(Object.fromEntries(places)));
  } catch {
    // As at the read.
  }
}

const panelOf = (view: EditorView) => view.dom.closest<HTMLElement>(".editor-panel");

/** The place of the author in this editor now. */
export function placeIn(view: EditorView): LastPlace {
  const { doc, selection } = view.state;
  const { parent, parentOffset } = selection.$head;
  const kept = keptPlaceKey.getState(view.state);
  const caret = kept !== undefined ? { owner: kept.owner, offset: Math.min(kept.offset, END) }
    // The candidate can be gone at the next open, so its paragraph has the caret.
    : parent.type.name === "blockProposal" ? { owner: String(parent.attrs.blockId), offset: END }
      : { owner: ownerOf(parent), offset: parentOffset };
  const top = panelOf(view)?.getBoundingClientRect().top ?? 0;
  let first: LastPlace["view"];
  doc.forEach((node, position) => {
    if (first !== undefined || node.type.name === "blockProposal") return;
    const block = view.nodeDOM(position);
    const box = block instanceof HTMLElement ? block.getBoundingClientRect() : undefined;
    if (box !== undefined && box.height > 0 && box.bottom > top) first = { blockId: String(node.attrs.id), top: box.top - top };
  });
  return { caret, view: first };
}

/** Scrolls to the paragraph of `place` with its distance, or to the start of the text. */
export function showView(view: EditorView, place: LastPlace | undefined): void {
  const panel = panelOf(view);
  if (panel === null) return;
  let block: Node | null = null;
  view.state.doc.forEach((node, position) => {
    if (node.type.name !== "blockProposal" && node.attrs.id === place?.view?.blockId) block = view.nodeDOM(position);
  });
  const found = block as Node | null;
  panel.scrollTop = !(found instanceof HTMLElement) || place?.view === undefined ? 0
    : panel.scrollTop + found.getBoundingClientRect().top - panel.getBoundingClientRect().top - place.view.top;
}
