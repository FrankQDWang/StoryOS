import { useState, type RefObject } from "react";

import type { ProjectListItem } from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import { deleteOwnedProject, forgetDeletedProject } from "./delete-project.ts";
import { WorkspaceCard } from "./workspace-card.tsx";

/**
 * The one confirmation of a Project delete (ADR 0120). After the delete, this browser removes its copies of the Project.
 * A newer revision deletes nothing, and the list then shows the Project as it is now.
 */
export function ProjectDeleteDialog({ item, opener, baseUrl, fetchImpl, cryptoImpl, onClose, onSettled }: {
  item: ProjectListItem;
  /** The control of the Project row that the focus goes back to. */
  opener: RefObject<HTMLElement | null>;
  baseUrl: string;
  fetchImpl: typeof fetch;
  cryptoImpl: Crypto;
  onClose: () => void;
  onSettled: () => void;
}) {
  const [sending, setSending] = useState(false);
  const [failed, setFailed] = useState(false);
  const confirm = () => {
    if (sending) return;
    setSending(true);
    void deleteOwnedProject({ baseUrl, fetchImpl, cryptoImpl, projectId: item.project_scope.project_id,
      expectedProjectRevision: item.revision })
      .then((result) => {
        if (result === "deleted") forgetDeletedProject(item.project_scope);
        onSettled();
      })
      .catch(() => { setFailed(true); setSending(false); });
  };
  return (
    <WorkspaceCard title={`永久删除《${item.title}》？`} className="question-card" question mark="data-project-delete-confirm"
      opener={opener} onClose={() => { if (!sending) onClose(); }}
      foot={<>
        {/* The sentence of a delete that started shows at the click (ADR 0123), in the place of the failure. */}
        {sending ? <p role="status" data-project-delete-sending="">正在删除…</p>
          : failed ? <p data-project-delete-error="">无法删除项目。</p> : null}
        {/* During the delete the buttons do nothing and keep the focus. */}
        <button type="button" className="card-cancel" data-card-focus="" data-project-delete-cancel=""
          aria-disabled={sending || undefined} onClick={() => { if (!sending) onClose(); }}>取消</button>
        <button type="button" data-project-delete-permanently="" aria-disabled={sending || undefined}
          onClick={confirm}>永久删除</button>
      </>}>
      <p>正文、对话、记忆和导出都会删除，无法恢复。</p>
    </WorkspaceCard>
  );
}
