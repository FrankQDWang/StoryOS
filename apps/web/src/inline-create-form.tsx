import { useRef } from "react";

import type { CreateChapterPlacement } from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import { numberOnly } from "./chapter-number.ts";
import { givesKeyToComposition } from "./composing.ts";
import { leftField } from "./tree-change.ts";
import { TreeSentence } from "./tree-sentence.tsx";

/** Does `change` after the press that goes on now, so that its click finds each row at its place. With no press, at once. */
function afterPress(change: () => void): void {
  if (document.querySelector(":active") === null) return change();
  const press = new AbortController();
  for (const name of ["pointerup", "pointercancel"]) {
    addEventListener(name, () => { press.abort(); setTimeout(change); }, { capture: true, signal: press.signal });
  }
}

/** The form of a new Chapter or Volume. Its submit closes it, and the tree shows the row of the create (ADR 0123). */
export function InlineCreateForm({ place, projectId, number, failure, refuses, onSubmit, onCancel }: {
  place: { kind: "create-chapter"; volumeId: string; placement?: CreateChapterPlacement } | { kind: "create-volume" };
  projectId: string;
  /** The number of a new Chapter, which stands before the field. */
  number: number | undefined;
  failure?: { sentence: string | undefined; title: string; focus: boolean } | undefined;
  refuses: () => boolean;
  /** `toField`: the author went from the title to another control. */
  onSubmit: (title: string, toField: boolean) => void;
  onCancel: () => void;
}) {
  // The close of the form gives its field a blur, which sends nothing.
  const closed = useRef(false);
  const submit = (title: string, toField = false) => {
    if (place.kind === "create-volume" && !title.trim() || closed.current || refuses()) return;
    closed.current = true;
    onSubmit(title, toField);
  };
  /** The author did not use the field. A form that failed is in use. */
  const isUnused = (title: string) => failure === undefined && title.trim() === "";
  const [name, label, placeholder, data] = place.kind === "create-chapter"
    ? ["chapter-title", "章标题", "章节名", { "data-create-chapter": place.volumeId }] as const
    : ["volume-title", "卷标题", "卷标题", { "data-create-volume": projectId }] as const;
  return <li className={place.kind === "create-chapter" ? "inline-chapter-creation" : "inline-volume-creation"}>
    <form {...data} onSubmit={(event) => {
      event.preventDefault(); submit(String(new FormData(event.currentTarget).get(name) ?? ""));
    }}>
      <label>{number === undefined ? null : <span className="title-number">{numberOnly(number)}</span>}<input
        autoFocus={failure?.focus ?? true} name={name} aria-label={label} placeholder={placeholder}
        required={place.kind === "create-volume"} maxLength={1024} defaultValue={failure?.title}
        onBlur={(event) => {
          const { currentTarget, relatedTarget: to } = event;
          if (closed.current || !leftField(currentTarget)) return;
          if (!isUnused(currentTarget.value)) return submit(currentTarget.value, to !== null && to.closest("[data-manuscript-editor]") === null);
          // During this event no element has the focus. But when the window loses it, the field stays the active element.
          if (document.activeElement === currentTarget) return;
          closed.current = true;
          afterPress(onCancel);
        }}
        onKeyDown={(event) => {
          if (givesKeyToComposition(event)) return;
          if (event.key === "Escape") { closed.current = true; onCancel(); }
        }} /></label>
      {failure?.sentence === undefined ? null : place.kind === "create-chapter"
        ? <TreeSentence data-create-chapter-error role="alert">{failure.sentence}</TreeSentence>
        : <TreeSentence data-create-volume-error>{failure.sentence}</TreeSentence>}
    </form>
  </li>;
}
