import { digestExportHumanReadableManuscript, exportHumanReadableManuscript, RELEASE_1_OPERATIONS } from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import type { ExportHumanReadableManuscriptResponse } from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import { type CommandFlight, sendOwnedCommand } from "./owned-command.ts";

const inFlightExports = new Map<string, CommandFlight>();

export async function requestOwnedHumanReadableExport(options: {
  baseUrl: string;
  fetchImpl: typeof fetch;
  cryptoImpl: Crypto;
  projectId: string;
}): Promise<ExportHumanReadableManuscriptResponse> {
  return sendOwnedCommand({
    ...options,
    flights: inFlightExports,
    identity: options.projectId,
    method: RELEASE_1_OPERATIONS.exportHumanReadableManuscript.method,
    routeTemplate: RELEASE_1_OPERATIONS.exportHumanReadableManuscript.routeTemplate,
    name: "human-readable export",
    request: (envelope) => ({
      command_schema: RELEASE_1_OPERATIONS.exportHumanReadableManuscript.requestSchema,
      export_human_readable_manuscript_input: envelope,
    }),
    digest: digestExportHumanReadableManuscript,
    send: exportHumanReadableManuscript,
  });
}

/** Ends the intent of the export of `projectId`: the next request has a new idempotency key. */
export function forgetHumanReadableExport(projectId: string): void {
  inFlightExports.delete(projectId);
}
