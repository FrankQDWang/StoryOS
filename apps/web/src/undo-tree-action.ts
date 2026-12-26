import { RELEASE_1_OPERATIONS, undoLatestAuthorAction }
  from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import type { UndoLatestAuthorActionResponse }
  from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import { type CommandFlight, sendOwnedCommand } from "./owned-command.ts";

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
  /** False after the end of the view. A refused Undo then does not go again. */
  isLive: () => boolean;
}): Promise<UndoLatestAuthorActionResponse> {
  return sendOwnedCommand({
    ...options,
    flights: inFlightUndos,
    identity: `${options.projectId}\n${options.frontier}`,
    request: (envelope) => ({
      command_schema: RELEASE_1_OPERATIONS.undoLatestAuthorAction.requestSchema,
      undo_latest_author_action_input: { expected_author_undo_frontier_sequence: options.frontier, ...envelope },
    }),
    // This command has no header, also in the generated client.
    send: ({ antiForgery: _none, ...command }) => undoLatestAuthorAction(command),
    beforeRetry: (error) => options.isLive() ? Promise.resolve() : Promise.reject(error),
  });
}
