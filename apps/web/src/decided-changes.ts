import { useSyncExternalStore } from "react";

/**
 * The changes that the author decided on this page, `proposalId:operationId`. The rows of the conversation have the state of
 * the last read of their Run, and a change with no card in the manuscript has no jump.
 */
let decided: ReadonlySet<string> = new Set();
const listeners = new Set<() => void>();
const put = (next: ReadonlySet<string>) => {
  decided = next;
  for (const listener of listeners) listener();
};

export const changesDecided = (changes: readonly string[]): void => { put(new Set([...decided, ...changes])); };

export const changesShow = (changes: readonly string[]): void => {
  if (changes.some((change) => decided.has(change))) put(new Set([...decided].filter((change) => !changes.includes(change))));
};

/** The page ends. */
export const forgetChanges = (): void => { put(new Set()); };

export const useDecidedChanges = (): ReadonlySet<string> => useSyncExternalStore((listener) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}, () => decided);
