import type { PageTimers } from "./page-timers.ts";
import { createTextOwner, type UnsavedTexts } from "./text-owner.ts";
import { leaveEdit } from "./project-edit-lock.ts";
import type { UnsavedTextsOptions } from "./texts-view.ts";

// The one owner of the text that the Server does not have yet (#2689). It lives from the moment when the page gets the edit
// of the Project to the loss of that edit. An open of the Project only reads. An editor part adopts at its first render, and then
// the texts go on the text of the Server. So no letter moves between two editor parts, because no part has one.

/** The state of this page. A test gives `timers`, and it ends the page by a new `last`. */
export const pageTexts: { last: Promise<{ readonly id: string; readonly texts: UnsavedTexts } | undefined>;
  timers: PageTimers } = { last: Promise.resolve(undefined), timers: {} };

/**
 * The owner of the texts of the Project. The one of another Project closes first. This fails, and that one goes on, when no
 * place takes its last letters.
 */
export function openUnsavedTexts(options: UnsavedTextsOptions): Promise<UnsavedTexts> {
  const id = `${options.scope.owner_user_id}:${options.scope.project_id}`;
  const before = pageTexts.last;
  const opened = before.then(async (shown) => {
    if (shown?.id === id && !shown.texts.closes) return shown;
    if (shown !== undefined && !await shown.texts.close()) throw new Error("No place took the unsaved text of the open Project");
    return { id, texts: await createTextOwner({ ...pageTexts.timers, ...options }) };
  });
  pageTexts.last = opened.catch(() => before);
  return opened.then(({ texts }) => texts);
}

/**
 * The page shows no Project now, or another tab edits it. False when no place takes the last letters: the page is their one
 * place, so the owner goes on. The texts of a `deleted` Project go with it.
 */
export async function closeUnsavedTexts(deleted = false): Promise<boolean> {
  return await (await pageTexts.last)?.texts.close(deleted) ?? true;
}

/** The page shows the Project no more, so another tab can edit it. */
export async function leaveProject(projectId: string): Promise<void> {
  if (await closeUnsavedTexts()) leaveEdit(projectId);
}
