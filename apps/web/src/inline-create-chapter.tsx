import { useRef, useState } from "react";
import type { CreateChapterPlacement } from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import { createOwnedChapter } from "./create-chapter.ts";
import { HISTORICAL_ACKNOWLEDGEMENT_MESSAGE, historicalAcknowledgementUnavailable } from "./historical-acknowledgement.ts";
import { focusIsFree, type TreeChanges } from "./tree-change.ts";

/**
 * The form of a new Chapter. At the click the form shows the row of the new Chapter in its place, and a failure gives
 * the form back with the typed title (ADR 0123).
 */
export function InlineCreateChapter(props: {
  projectId: string; volumeId: string; treeRevision: string; placement?: CreateChapterPlacement | undefined;
  onPendingChanged: (pending: boolean) => void; changes: TreeChanges;
  baseUrl: string; fetchImpl: typeof fetch; cryptoImpl: Crypto; onCreated: (chapterId: string) => void; onCancel: () => void;
}) {
  const pending = useRef(false);
  const closed = useRef(false);
  const [error, setError] = useState("");
  const [typed, setTyped] = useState<{ title: string; focus: boolean }>();
  const submit = (title: string) => {
    if (!title.trim() || pending.current || closed.current) return;
    const change = props.changes.begin({ kind: "create-chapter", volumeId: props.volumeId,
      placement: props.placement, title: title.trim() });
    if (change === undefined) return;
    pending.current = true; props.onPendingChanged(true); setError("");
    const fail = (sentence: string) => {
      change.end();
      setTyped({ title, focus: focusIsFree() });
      setError(sentence);
    };
    void createOwnedChapter({ ...props, title: title.trim(), expectedTreeRevision: props.treeRevision })
      .then((created) => {
        if (created.effect.kind === "authoritative_applied") {
          closed.current = true;
          change.applied(created.effect.chapter_id);
          props.onCreated(created.effect.chapter_id);
        } else fail(created.effect.kind === "conflicted" ? "目录已改变，请取消后重新选择位置。" : "无法在此位置创建章，请检查目录。" );
      }).catch((cause: unknown) => {
        fail(historicalAcknowledgementUnavailable(cause) ? HISTORICAL_ACKNOWLEDGEMENT_MESSAGE : "创建未确认，标题已保留。请按 Enter 重试。");
      }).finally(() => { pending.current = false; props.onPendingChanged(false); });
  };
  // The row has no identity before the answer, so it has no menu, and a click on it does nothing.
  const waiting = props.changes.newItem;
  if (waiting?.kind === "create-chapter") {
    return <li><button type="button" data-chapter-title>{waiting.title}</button></li>;
  }
  return <li className="inline-chapter-creation">
    <form data-create-chapter={props.volumeId} onSubmit={(event) => {
      event.preventDefault(); submit(String(new FormData(event.currentTarget).get("chapter-title") ?? ""));
    }}>
      <input autoFocus={typed?.focus ?? true} name="chapter-title" aria-label="章标题" placeholder="章标题"
        maxLength={1024} defaultValue={typed?.title} onBlur={(event) => submit(event.currentTarget.value)}
        onKeyDown={(event) => {
          if (event.key === "Escape" && !pending.current) { closed.current = true; props.onCancel(); }
        }} />
      {error ? <p data-create-chapter-error role="alert">{error}</p> : null}
    </form>
  </li>;
}
