// ADR 0166: one tab of a browser edits a Project. That tab holds the Web Lock of the Project until its page ends, and each
// other tab shows the Project read-only and waits for the lock only while the author is at it. `editsProject` is the one
// state of this: each entry of an act asks it, and the views draw it.

/** The name of the Web Lock of a Project. */
export const projectEditLock = (projectId: string): string => `storyos-project-editor:${projectId}`;

/** What this page knows of the lock of one Project. `free` gives a lock back. */
interface Asked { edits: boolean; free?: () => void }

const asked = new Map<string, Asked>();
const listeners = new Set<() => void>();

// The mark has the Project that this tab edits. The reload of its page takes the lock back.
const MARK = "edits_project";
function mark(): string | null {
  try {
    return globalThis.sessionStorage?.getItem(MARK) ?? null;
  } catch {
    // A browser that blocks the site data has no mark, so a reload asks as a new tab does.
    return null;
  }
}
function setMark(projectId: string | undefined): void {
  try {
    if (projectId === undefined) globalThis.sessionStorage?.removeItem(MARK);
    else globalThis.sessionStorage?.setItem(MARK, projectId);
  } catch {
    // As at the read.
  }
}
/** A page loads at the address of `projectId`, or of no Project. The mark of another page ends. */
export function pageLoadsAt(projectId: string | undefined): void {
  if (mark() !== projectId) setMark(undefined);
}
const reloads = () => (performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined)?.type
  === "reload";

function set(projectId: string, state: Asked): void {
  asked.set(projectId, state);
  if (state.edits) setMark(projectId);
  else if (mark() === projectId) setMark(undefined);
  for (const listener of [...listeners]) listener();
}

/** Asks for the lock with `options`. The promise gives the answer: true when this tab has the lock. */
function request(projectId: string, options: LockOptions): Promise<boolean> {
  let state: Asked | undefined;
  return new Promise((answer) => {
    navigator.locks.request(projectEditLock(projectId), options, (lock) => {
      answer(lock !== null);
      // The browser ends the lock with the page.
      return lock === null ? undefined : new Promise<void>((free) => { set(projectId, state = { edits: true, free }); });
    }).catch(() => {
      answer(false);
      // Another tab took the lock.
      if (state !== undefined && asked.get(projectId) === state) set(projectId, { edits: false });
    });
  });
}

/**
 * Asks for the lock at the first open of a Project. The reload of the page that edits takes the lock back, because the
 * browser can answer the new document before the lock of the earlier one ended. A browser with no Web Locks gives each tab
 * the edit. Gives false when an earlier open of this page asked.
 */
export async function askToEdit(projectId: string): Promise<boolean> {
  if (asked.has(projectId)) return false;
  if (globalThis.navigator?.locks === undefined) {
    asked.set(projectId, { edits: true });
    return true;
  }
  const back = reloads() && mark() === projectId;
  if (!await request(projectId, back ? { steal: true } : { ifAvailable: true }) && !asked.has(projectId)) {
    set(projectId, { edits: false });
  }
  return true;
}

/**
 * Waits for the lock while the author is at this read-only tab. The returned function ends the wait. The lock of a closed
 * tab can end after this tab came to the front, so a request that does not wait gets a refusal then.
 */
export function waitToEdit(projectId: string): () => void {
  const end = new AbortController();
  void request(projectId, { signal: end.signal });
  return () => { end.abort(); };
}

/** Takes the lock from the tab that has it: the author chose to edit here. */
export const editHere = (projectId: string): void => { void request(projectId, { steal: true }); };

/** This page does not show the Project, so another tab can edit it. */
export function leaveEdit(projectId: string): void {
  const state = asked.get(projectId);
  asked.delete(projectId);
  if (mark() === projectId) setMark(undefined);
  state?.free?.();
}

/** Tells if this tab edits the Project. */
export const editsProject = (projectId: string): boolean => asked.get(projectId)?.edits !== false;

/** Calls `listener` when this tab gets or loses the lock of a Project, until the returned function runs. */
export function onProjectEdit(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
