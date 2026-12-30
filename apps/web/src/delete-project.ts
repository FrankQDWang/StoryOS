import {
  deleteProject,
  listProjects,
  RELEASE_1_OPERATIONS,
  StoryOSProtocolError,
} from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import type {
  ListProjectsResponse,
  ProjectScope,
} from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import { proseRequestKey } from "./assistant-request-record.ts";
import { activeSessionKey, journalDatabaseName } from "./editor-session.ts";
import { lastPlacesKey } from "./last-place.ts";
import { type CommandFlight, sendOwnedCommand } from "./owned-command.ts";
import { announceProjectDeleted } from "./project-deleted.ts";
import { messageDraftKey } from "./message-draft.ts";
import { stoppedMessageKey } from "./message-send.ts";
import { leaveEdit } from "./project-edit-lock.ts";
import { reasoningEffortKey } from "./reasoning-effort-choice.ts";
import { runControlKey } from "./run-control-intent.ts";
import { runStopsKey } from "./run-stops.ts";
import { selectionReferencesKey } from "./selection-reference-draft.ts";

const inFlightDeletes = new Map<string, CommandFlight>();

/** The answer 404 `resource_unavailable`: the Project is not there for this author. */
function projectGone(error: unknown): boolean {
  if (!(error instanceof StoryOSProtocolError) || error.status !== 404) return false;
  try {
    return (JSON.parse(String(error.responseBody)) as { code?: unknown }).code === "resource_unavailable";
  } catch {
    return false;
  }
}

/**
 * Deletes one Project permanently (ADR 0120). The delete writes no Receipt, so a 404 for the retry after a lost
 * response, or for a Project that is already deleted, also means that the Project is deleted.
 */
export async function deleteOwnedProject(options: {
  baseUrl: string;
  fetchImpl: typeof fetch;
  cryptoImpl: Crypto;
  projectId: string;
  expectedProjectRevision: string;
}): Promise<"deleted" | "stale"> {
  try {
    const response = await sendOwnedCommand({
      ...options,
      flights: inFlightDeletes,
      identity: `${options.projectId}\n${options.expectedProjectRevision}`,
      request: (envelope) => ({
        command_schema: RELEASE_1_OPERATIONS.deleteProject.requestSchema,
        delete_project_input: { expected_project_revision: options.expectedProjectRevision, ...envelope },
      }),
      send: deleteProject,
    });
    return response.effect.kind === "deleted" ? "deleted" : "stale";
  } catch (error) {
    if (projectGone(error)) return "deleted";
    throw error;
  }
}

/** Removes the copies that this browser keeps of one deleted Project: its Local Edit Journal and its storage keys. */
export function removeProjectCopies(scope: ProjectScope, indexedDBImpl = globalThis.indexedDB): void {
  try {
    // An earlier client kept the name of the Session in `sessionStorage`.
    for (const key of [proseRequestKey, stoppedMessageKey, runControlKey, runStopsKey, selectionReferencesKey, messageDraftKey,
      activeSessionKey]) {
      globalThis.sessionStorage?.removeItem(key(scope));
    }
    for (const key of [activeSessionKey, reasoningEffortKey, lastPlacesKey]) globalThis.localStorage?.removeItem(key(scope));
  } catch {
    // A browser that blocks the site data has no copy in storage.
  }
  leaveEdit(scope.project_id);
  indexedDBImpl?.deleteDatabase(journalDatabaseName(scope));
}

// The other tabs of this browser hear of a delete here. A tab removes its own copies, because the tab that deletes
// cannot remove the `sessionStorage` of another tab.
const otherTabs = typeof BroadcastChannel === "function" ? new BroadcastChannel("storyos-project-deleted") : undefined;
otherTabs?.addEventListener("message", (event: MessageEvent<unknown>) => {
  const scope = event.data as Partial<ProjectScope> | null;
  if (typeof scope?.owner_user_id !== "string" || typeof scope.project_id !== "string") return;
  removeProjectCopies({ owner_user_id: scope.owner_user_id, project_id: scope.project_id });
  announceProjectDeleted(scope.project_id);
});

/** After this tab deleted a Project: removes the copies of this browser and tells the other tabs. */
export function forgetDeletedProject(scope: ProjectScope): void {
  removeProjectCopies(scope);
  otherTabs?.postMessage(scope);
  announceProjectDeleted(scope.project_id);
}

/**
 * After a list read, removes the copies of each Project of the owner that has a Journal in this browser and that
 * neither that list nor a second list read names. The second read starts after the Journals are listed, so a Project
 * that another tab created and opened meanwhile is in it.
 */
export async function sweepProjectCopies(
  listed: ListProjectsResponse,
  readAgain: () => Promise<ListProjectsResponse>,
  indexedDBImpl = globalThis.indexedDB,
): Promise<void> {
  const owner = listed.owner_user_id;
  const prefix = journalDatabaseName({ owner_user_id: owner, project_id: "" });
  const absent = (list: ListProjectsResponse) => {
    const named = new Set(list.projects.map((item) => item.project_scope.project_id));
    return (projectId: string) => !named.has(projectId);
  };
  const journals = (await indexedDBImpl?.databases?.() ?? [])
    .flatMap(({ name }) => name?.startsWith(prefix) === true ? [name.slice(prefix.length)] : []);
  const candidates = journals.filter(absent(listed));
  if (candidates.length === 0) return;
  const again = await readAgain();
  if (again.owner_user_id !== owner) return;
  for (const projectId of candidates.filter(absent(again))) {
    removeProjectCopies({ owner_user_id: owner, project_id: projectId }, indexedDBImpl);
  }
}

/**
 * Called when the Activity stream of an open Project answers 404 `resource_unavailable`. When the Project list does not
 * name the Project, the tab announces that the Project is deleted.
 */
export async function confirmProjectDeleted(options: {
  baseUrl: string;
  fetchImpl: typeof fetch;
  scope: ProjectScope;
}): Promise<void> {
  const list = await listProjects({ baseUrl: options.baseUrl, fetchImpl: options.fetchImpl });
  if (list.owner_user_id !== options.scope.owner_user_id) return;
  if (list.projects.some((item) => item.project_scope.project_id === options.scope.project_id)) return;
  announceProjectDeleted(options.scope.project_id);
}
