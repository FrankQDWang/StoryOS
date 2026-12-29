import {
  RELEASE_1_OPERATIONS,
  setCurrentChapter,
  StoryOSProtocolError,
} from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import type { SetCurrentChapterResponse } from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import { DECISION_RETRY_LIMIT_MS, DECISION_SEND_LIMIT_MS, limitedFetch } from "./decision-request-limit.ts";
import { type CommandFlight, sendOwnedCommand } from "./owned-command.ts";

const inFlight = new Map<string, CommandFlight>();

/** The command and its repeat went out and got no answer of the Server, so the result of the command is not known. */
export class UnknownCurrentChapterResultError extends Error {}

export async function setOwnedCurrentChapter(options: {
  baseUrl: string;
  fetchImpl: typeof fetch;
  cryptoImpl: Crypto;
  projectId: string;
  chapterId: string;
  expectedCurrentChapterId: string;
  expectedTargetRevisionId: string;
  editorSessionId: string;
}): Promise<SetCurrentChapterResponse> {
  const input = { chapter_id: options.chapterId, expected_current_chapter_id: options.expectedCurrentChapterId,
    expected_target_revision_id: options.expectedTargetRevisionId, editor_session_id: options.editorSessionId };
  const identity = `${options.projectId}\n${Object.values(input).join("\n")}`;
  let repeated = false;
  return sendOwnedCommand({
    ...options,
    flights: inFlight,
    identity,
    request: (envelope) => ({
      command_schema: RELEASE_1_OPERATIONS.setCurrentChapter.requestSchema,
      set_current_chapter_input: { ...input, ...envelope },
    }),
    send: (command) => setCurrentChapter({ ...command,
      fetchImpl: limitedFetch(options.fetchImpl, repeated ? DECISION_RETRY_LIMIT_MS : DECISION_SEND_LIMIT_MS, () => {}) }),
    beforeRetry: () => {
      repeated = true;
      return Promise.resolve();
    },
  }).catch((error: unknown) => {
    if (!repeated || error instanceof StoryOSProtocolError) throw error;
    // The repeat got no answer and can have applied the command. A later intent must not get its replay.
    inFlight.delete(identity);
    throw new UnknownCurrentChapterResultError("the Set Current Chapter command got no answer");
  });
}
