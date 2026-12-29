import { useRef, useState } from "react";

import { givesKeyToComposition } from "./composing.ts";
import type { ProjectChange } from "./project-change.ts";
import { useTitleField } from "./title-field-focus.ts";

/**
 * The rename of a Project title in its place, for the workspace and the home page. `begin` opens the form. Enter or
 * a blur sends the typed title, a blank title sends nothing, and Esc gives up the rename, but not during an IME
 * composition. A failed rename opens the form again with the typed title. `open` is true while the form shows.
 * `focusText` gives the focus to the text of the workspace after Enter or Esc.
 */
export function useProjectRename(change: ProjectChange, projectId: string, focusText?: () => void) {
  const [editing, setEditing] = useState(false);
  const cancelled = useRef(false);
  const { failure } = change;
  const submit = (typed: string, byKey = false) => {
    if (cancelled.current || change.waits || !typed.trim()) return;
    if (byKey) field.closesByKey();
    // The form closes at the click, so its blur sends nothing.
    setEditing(false);
    change.rename(typed);
  };
  const open = editing || failure?.typed !== undefined;
  const field = useTitleField(open, focusText);
  const begin = () => { cancelled.current = false; change.dismiss(); setEditing(true); };
  const form = open ? <form
    data-rename={projectId}
    onSubmit={(event) => {
      event.preventDefault();
      submit(String(new FormData(event.currentTarget).get("rename-title") ?? ""), true);
    }}
  >
    <input autoFocus={failure?.focus ?? true} name="rename-title" aria-label="项目标题" required
      maxLength={1024} defaultValue={failure?.typed ?? change.title}
      onFocus={failure?.typed === undefined ? field.selectsTitle : undefined}
      onBlur={(event) => submit(event.currentTarget.value)} onKeyDown={(event) => {
        if (givesKeyToComposition(event) || event.key !== "Escape" || change.waits) return;
        field.closesByKey();
        cancelled.current = true; setEditing(false); change.dismiss();
      }} />
  </form> : null;
  return { open, begin, form };
}
