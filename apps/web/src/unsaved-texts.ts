import { createTextOwner, type UnsavedTexts } from "./text-owner.ts";
import type { UnsavedTextsOptions } from "./texts-view.ts";

// The one owner of the text that the Server does not have yet (#2689). It lives from the moment when the page gets the edit
// of the Project to the loss of that edit. An open of the Project only reads. An editor part adopts at its mount, and then
// the texts go on the text of the Server. So no letter moves between two editor parts, because no part has one.

let last: Promise<{ readonly id: string; readonly texts: UnsavedTexts } | undefined> = Promise.resolve(undefined);

/**
 * The owner of the texts of the Project. The one of another Project closes first. This fails, and that one goes on, when no
 * place takes its last letters.
 */
export function openUnsavedTexts(options: UnsavedTextsOptions): Promise<UnsavedTexts> {
  const id = `${options.scope.owner_user_id}:${options.scope.project_id}`;
  const before = last;
  const opened = before.then(async (shown) => {
    if (shown?.id === id && !shown.texts.closes) return shown;
    if (shown !== undefined && !await shown.texts.close()) throw new Error("No place took the unsaved text of the open Project");
    return { id, texts: await createTextOwner(options) };
  });
  last = opened.catch(() => before);
  return opened.then(({ texts }) => texts);
}
