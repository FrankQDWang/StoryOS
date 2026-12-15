import { digestUpdateProject, RELEASE_1_OPERATIONS, updateProject } from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import type { UpdateProjectResponse } from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import { type CommandFlight, sendOwnedCommand } from "./owned-command.ts";

export {
  HISTORICAL_ACKNOWLEDGEMENT_MESSAGE,
  historicalAcknowledgementUnavailable,
} from "./historical-acknowledgement.ts";

const inFlightRenames = new Map<string, CommandFlight>();

/** Renames one Project, or with `archived` also archives it (`true`) or restores it (`false`) (ADR 0120). */
export async function renameOwnedProject(options: {
  baseUrl: string;
  fetchImpl: typeof fetch;
  cryptoImpl: Crypto;
  projectId: string;
  title: string;
  expectedProjectRevision: string;
  archived?: boolean;
}): Promise<UpdateProjectResponse> {
  return sendOwnedCommand({
    ...options,
    flights: inFlightRenames,
    identity: `${options.projectId}\n${options.expectedProjectRevision}\n${options.title}\n${options.archived ?? ""}`,
    method: RELEASE_1_OPERATIONS.updateProject.method,
    routeTemplate: RELEASE_1_OPERATIONS.updateProject.routeTemplate,
    name: "Update Project",
    request: (envelope) => ({
      command_schema: RELEASE_1_OPERATIONS.updateProject.requestSchema,
      update_project_input: {
        title: options.title,
        ...(options.archived === undefined ? {} : { archived: options.archived }),
        expected_project_revision: options.expectedProjectRevision,
        ...envelope,
      },
    }),
    digest: digestUpdateProject,
    send: updateProject,
  });
}
