// A tab learns that a Project is deleted from its Local Edit Journal or from its Activity stream (ADR 0120).

const listeners = new Set<(projectId: string) => void>();

/** Calls `listener` with the identity of each Project that this tab finds deleted, until the returned function runs. */
export function onProjectDeleted(listener: (projectId: string) => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function announceProjectDeleted(projectId: string): void {
  for (const listener of [...listeners]) listener(projectId);
}
