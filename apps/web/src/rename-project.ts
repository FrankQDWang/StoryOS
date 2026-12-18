import { digestUpdateProject, RELEASE_1_OPERATIONS, updateProject } from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import type { FirstLine, UpdateProjectResponse }
  from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import { type CommandFlight, sendOwnedCommand } from "./owned-command.ts";

export {
  HISTORICAL_ACKNOWLEDGEMENT_MESSAGE,
  historicalAcknowledgementUnavailable,
} from "./historical-acknowledgement.ts";

const inFlightRenames = new Map<string, CommandFlight>();

/**
 * Renames one Project, or with `archived` also archives it (`true`) or restores it (`false`) (ADR 0120). With
 * `paragraphFirstLine`, it also sets the default first line of the paragraphs of the Project (ADR 0126).
 */
export async function renameOwnedProject(options: {
  baseUrl: string;
  fetchImpl: typeof fetch;
  cryptoImpl: Crypto;
  projectId: string;
  title: string;
  expectedProjectRevision: string;
  archived?: boolean;
  paragraphFirstLine?: FirstLine;
  /** Gets the error of the first attempt before the one retry. */
  onRetry?: (error: unknown) => void;
}): Promise<UpdateProjectResponse> {
  return sendOwnedCommand({
    ...options,
    beforeRetry: (error) => {
      options.onRetry?.(error);
      return Promise.resolve();
    },
    flights: inFlightRenames,
    identity: `${options.projectId}\n${options.expectedProjectRevision}\n${options.title}\n${options.archived ?? ""}\n${
      options.paragraphFirstLine ?? ""}`,
    method: RELEASE_1_OPERATIONS.updateProject.method,
    routeTemplate: RELEASE_1_OPERATIONS.updateProject.routeTemplate,
    name: "Update Project",
    request: (envelope) => ({
      command_schema: RELEASE_1_OPERATIONS.updateProject.requestSchema,
      update_project_input: {
        title: options.title,
        ...(options.archived === undefined ? {} : { archived: options.archived }),
        ...(options.paragraphFirstLine === undefined ? {} : { paragraph_first_line: options.paragraphFirstLine }),
        expected_project_revision: options.expectedProjectRevision,
        ...envelope,
      },
    }),
    digest: digestUpdateProject,
    send: updateProject,
  });
}
