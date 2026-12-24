import { digestUndoLatestAuthorAction, RELEASE_1_OPERATIONS, undoLatestAuthorAction }
  from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import type { UndoLatestAuthorActionResponse }
  from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import { type CommandFlight, sendOwnedCommand, waitAfterRateLimit } from "./owned-command.ts";

const inFlightUndos = new Map<string, CommandFlight>();

/**
 * Takes the command of the tree at `frontier` back in a Project with no Chapter, so with no Editor Session (ADR 0155).
 * After an Undo with no answer, the next Undo at the same frontier is the same command.
 */
export async function undoOwnedTreeAction(options: {
  baseUrl: string;
  fetchImpl: typeof fetch;
  cryptoImpl: Crypto;
  projectId: string;
  frontier: string;
}): Promise<UndoLatestAuthorActionResponse> {
  return sendOwnedCommand({
    ...options,
    flights: inFlightUndos,
    identity: `${options.projectId}\n${options.frontier}`,
    method: RELEASE_1_OPERATIONS.undoLatestAuthorAction.method,
    routeTemplate: RELEASE_1_OPERATIONS.undoLatestAuthorAction.routeTemplate,
    name: "Author Undo",
    request: (envelope) => ({
      command_schema: RELEASE_1_OPERATIONS.undoLatestAuthorAction.requestSchema,
      undo_latest_author_action_input: { expected_author_undo_frontier_sequence: options.frontier, ...envelope },
    }),
    digest: digestUndoLatestAuthorAction,
    send: undoLatestAuthorAction,
    beforeRetry: waitAfterRateLimit,
  });
}
