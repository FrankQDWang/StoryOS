import { digestExportHumanReadableManuscript, exportHumanReadableManuscript, RELEASE_1_OPERATIONS } from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import type { ExportHumanReadableManuscriptResponse } from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import { type CommandFlight, endsWithoutRetry, sendOwnedCommand, waitAfterRateLimit } from "./owned-command.ts";
import { refusedWith } from "./refused-command.ts";

// One flight for each Project and selection, so that two selections never share one idempotency key.
const inFlightExports = new Map<string, CommandFlight>();
const identityOf = (projectId: string, chapterIds: readonly string[] | undefined) =>
  `${projectId} ${chapterIds?.join(",") ?? "*"}`;

/** Whether the Server refused the selection: it is not a set of live Chapters of the Project. */
export const selectionChanged = (error: unknown): boolean => refusedWith(error, "export_selection_changed");

/** Exports each Chapter, or only `chapterIds` when they are given. */
export async function requestOwnedHumanReadableExport(options: {
  baseUrl: string;
  fetchImpl: typeof fetch;
  cryptoImpl: Crypto;
  projectId: string;
  chapterIds?: readonly string[] | undefined;
}): Promise<ExportHumanReadableManuscriptResponse> {
  const { chapterIds, ...command } = options;
  return sendOwnedCommand({
    ...command,
    flights: inFlightExports,
    identity: identityOf(options.projectId, chapterIds),
    method: RELEASE_1_OPERATIONS.exportHumanReadableManuscript.method,
    routeTemplate: RELEASE_1_OPERATIONS.exportHumanReadableManuscript.routeTemplate,
    name: "human-readable export",
    request: (envelope) => ({
      command_schema: RELEASE_1_OPERATIONS.exportHumanReadableManuscript.requestSchema,
      export_human_readable_manuscript_input: chapterIds === undefined ? envelope
        : { chapter_ids: [...chapterIds], ...envelope },
    }),
    digest: digestExportHumanReadableManuscript,
    send: exportHumanReadableManuscript,
    endsCommand: (error) => endsWithoutRetry(error) || selectionChanged(error),
    beforeRetry: waitAfterRateLimit,
  });
}

/** Ends the intent of each export of `projectId`: the next request has a new idempotency key. */
export function forgetHumanReadableExport(projectId: string): void {
  for (const identity of [...inFlightExports.keys()]) {
    if (identity.startsWith(`${projectId} `)) inFlightExports.delete(identity);
  }
}
