import { useLayoutEffect, useRef } from "react";

import type { CreateChapterPlacement } from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import { givesKeyToComposition } from "./composing.ts";
import { leftField } from "./tree-change.ts";
import { TreeSentence } from "./tree-sentence.tsx";

/** The form of a new Chapter or Volume. Its submit closes it, and the tree shows the row of the create (ADR 0123). */
export function InlineCreateForm({ place, projectId, number, failure, refuses, onSubmit, onCancel }: {
  place: { kind: "create-chapter"; volumeId: string; placement?: CreateChapterPlacement } | { kind: "create-volume" };
  projectId: string;
  /** The number that the field starts with, or nothing. A blur with nothing more in the field makes no Chapter. */
  number: string;
  failure?: { sentence: string | undefined; title: string; focus: boolean } | undefined;
  refuses: () => boolean;
  /** `toField`: the author went from the title to another control. */
  onSubmit: (title: string, toField: boolean) => void;
  onCancel: () => void;
}) {
  // The close of the form gives its field a blur, which sends nothing.
  const closed = useRef(false);
  const submit = (title: string, toField = false) => {
    if (!title.trim() || closed.current || refuses()) return;
    closed.current = true;
    onSubmit(title, toField);
  };
  const field = useRef<HTMLInputElement>(null);
  const startsWithNumber = failure === undefined && number !== "";
  useLayoutEffect(() => { if (startsWithNumber) field.current?.setSelectionRange(number.length, number.length); }, []);
  const isUntouched = (title: string) => startsWithNumber && title.trim() === number.trim();
  const [name, label, data] = place.kind === "create-chapter"
    ? ["chapter-title", "章标题", { "data-create-chapter": place.volumeId }] as const
    : ["volume-title", "卷标题", { "data-create-volume": projectId }] as const;
  return <li className={place.kind === "create-chapter" ? "inline-chapter-creation" : "inline-volume-creation"}>
    <form {...data} onSubmit={(event) => {
      event.preventDefault(); submit(String(new FormData(event.currentTarget).get(name) ?? ""));
    }}>
      <input ref={field} autoFocus={failure?.focus ?? true} name={name} aria-label={label} placeholder={label}
        required maxLength={1024} defaultValue={failure?.title ?? number}
        onBlur={(event) => {
          // During this event no element has the focus.
          const { currentTarget, relatedTarget: to } = event;
          if (leftField(currentTarget) && !isUntouched(currentTarget.value)) submit(currentTarget.value, to !== null && to.closest("[data-manuscript-editor]") === null);
        }}
        onKeyDown={(event) => {
          if (givesKeyToComposition(event)) return;
          if (event.key === "Escape") { closed.current = true; onCancel(); }
        }} />
      {failure?.sentence === undefined ? null : place.kind === "create-chapter"
        ? <TreeSentence data-create-chapter-error role="alert">{failure.sentence}</TreeSentence>
        : <TreeSentence data-create-volume-error>{failure.sentence}</TreeSentence>}
    </form>
  </li>;
}
