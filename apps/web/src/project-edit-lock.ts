// ADR 0166: one tab of a browser edits a Project. That tab holds the Web Lock of the Project until its page ends, and each
// other tab waits for the lock and shows the Project read-only.

/** The name of the Web Lock of a Project. */
export const projectEditLock = (projectId: string): string => `storyos-project-editor:${projectId}`;

/** What this page knows of the lock of one Project. */
interface Asked { edits: boolean; readonly wait: AbortController }

const asked = new Map<string, Asked>();
const listeners = new Set<() => void>();

/** The mark of the tab that edits. Only a reload of the tab reads it, so a copy of the tab does not take the lock. */
const markKey = (projectId: string) => `edits_project:${projectId}`;
const reloads = () => (performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined)?.type
  === "reload";

function set(projectId: string, state: Asked): void {
  asked.set(projectId, state);
  if (state.edits) globalThis.sessionStorage?.setItem(markKey(projectId), "");
  else globalThis.sessionStorage?.removeItem(markKey(projectId));
  for (const listener of [...listeners]) listener();
}

/** Asks for the lock with `options`. The promise gives the answer of a request that does not wait. */
function request(projectId: string, options: LockOptions): Promise<boolean> {
  const state = { edits: true, wait: new AbortController() };
  return new Promise((answer) => {
    navigator.locks.request(projectEditLock(projectId), options, (lock) => {
      answer(lock !== null);
      if (lock === null) return undefined;
      asked.get(projectId)?.wait.abort();
      set(projectId, state);
      // The browser ends the lock with the page.
      return new Promise<never>(() => {});
    }).catch(() => {
      answer(false);
      // Another tab took the lock.
      if (asked.get(projectId) === state) waitToEdit(projectId);
    });
  });
}

/** This tab is read-only from now, until the lock is free. */
function waitToEdit(projectId: string): void {
  const wait = new AbortController();
  set(projectId, { edits: false, wait });
  void request(projectId, { signal: wait.signal });
}

/**
 * Asks for the lock at the open of a Project, and waits for it after the answer. The reload of the tab that edits takes
 * the lock back, because a waiting tab can get it between the two documents. A browser with no Web Locks gives each tab
 * the edit.
 */
export async function askToEdit(projectId: string): Promise<void> {
  if (asked.has(projectId)) return;
  if (globalThis.navigator?.locks === undefined) {
    asked.set(projectId, { edits: true, wait: new AbortController() });
    return;
  }
  const back = reloads() && globalThis.sessionStorage?.getItem(markKey(projectId)) === "";
  if (!await request(projectId, back ? { steal: true } : { ifAvailable: true }) && !asked.has(projectId)) {
    waitToEdit(projectId);
  }
}

/** Takes the lock from the tab that has it: the author chose to edit here. */
export const editHere = (projectId: string): Promise<boolean> => request(projectId, { steal: true });

/** Tells if this tab edits the Project. */
export const editsProject = (projectId: string): boolean => asked.get(projectId)?.edits !== false;

/** Calls `listener` when this tab gets or loses the lock of a Project, until the returned function runs. */
export function onProjectEdit(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
