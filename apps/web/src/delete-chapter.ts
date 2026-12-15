import { deleteChapter, digestDeleteChapter, RELEASE_1_OPERATIONS } from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import type { DeleteChapterResponse } from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import { type CommandFlight, sendOwnedCommand, waitAfterRateLimit } from "./owned-command.ts";

const inFlightDeletes = new Map<string, CommandFlight>();

function deleteChapterIdentity(options: {
  projectId: string;
  chapterId: string;
  expectedTreeRevision: string;
}): string {
  return `${options.projectId}\n${options.chapterId}\n${options.expectedTreeRevision}`;
}

export async function deleteOwnedChapter(options: {
  baseUrl: string;
  fetchImpl: typeof fetch;
  cryptoImpl: Crypto;
  projectId: string;
  chapterId: string;
  expectedTreeRevision: string;
}): Promise<DeleteChapterResponse> {
  return sendOwnedCommand({
    ...options,
    flights: inFlightDeletes,
    identity: deleteChapterIdentity(options),
    method: RELEASE_1_OPERATIONS.deleteChapter.method,
    routeTemplate: RELEASE_1_OPERATIONS.deleteChapter.routeTemplate,
    name: "Delete Chapter",
    request: (envelope) => ({
      command_schema: RELEASE_1_OPERATIONS.deleteChapter.requestSchema,
      delete_chapter_input: {
        expected_tree_revision: options.expectedTreeRevision,
        ...envelope,
      },
    }),
    digest: digestDeleteChapter,
    send: (command) => deleteChapter({ ...command, chapterId: options.chapterId }),
    // A Challenge rate limit gets a new Challenge after Retry-After.
    beforeRetry: waitAfterRateLimit,
  });
}
