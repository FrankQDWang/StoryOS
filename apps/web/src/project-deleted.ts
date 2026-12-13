// A tab learns that a Project is deleted from the tab that deletes it, from its Local Edit Journal, or from the Server
// (ADR 0120). The tab keeps a mark for each deleted Project, so a view that starts later also knows it, and a late
// answer of an earlier request does not store a copy of the Project again.

const markKey = (projectId: string) => `deleted_project:${projectId}`;
// The marks of a tab whose storage refuses them.
const unstored = new Set<string>();
const listeners = new Set<(projectId: string) => void>();
const channel = typeof BroadcastChannel === "function" ? new BroadcastChannel("storyos-project-deleted") : undefined;
channel?.addEventListener("message", (event: MessageEvent<unknown>) => {
  if (typeof event.data === "string") markDeleted(event.data);
});

function markDeleted(projectId: string): void {
  try {
    globalThis.sessionStorage.setItem(markKey(projectId), "");
  } catch {
    unstored.add(projectId);
  }
  for (const listener of [...listeners]) listener(projectId);
}

export function isProjectDeleted(projectId: string): boolean {
  if (unstored.has(projectId)) return true;
  try {
    return globalThis.sessionStorage.getItem(markKey(projectId)) !== null;
  } catch {
    return false;
  }
}

/** Calls `listener` with the identity of each Project that this tab finds deleted, until the returned function runs. */
export function onProjectDeleted(listener: (projectId: string) => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** Marks the Project deleted in this tab, and with `tellOtherTabs` also in each other tab of this browser. */
export function announceProjectDeleted(projectId: string, tellOtherTabs = false): void {
  if (tellOtherTabs) channel?.postMessage(projectId);
  markDeleted(projectId);
}
