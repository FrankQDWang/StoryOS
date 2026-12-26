import { digestUpdateChapter, RELEASE_1_OPERATIONS, type StoryOSProtocolError, updateChapter }
  from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import type { UpdateChapterRequest, UpdateChapterResponse } from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import { uuidV7 } from "./client-identity.ts";
import { DECISION_RETRY_LIMIT_MS, DECISION_SEND_LIMIT_MS, limitedFetch } from "./decision-request-limit.ts";
import { type CommandFlight, type OwnedCommand, sendOwnedCommand, waitAfterRateLimit } from "./owned-command.ts";
import { commandRefusalCode } from "./refused-command.ts";

/** The title and the place of a Chapter after an Update Chapter, on one tree revision. */
export interface ChapterUpdate {
  projectId: string;
  chapterId: string;
  title: string;
  order: string;
  expectedTreeRevision: string;
}
type Destination = { baseUrl: string; fetchImpl: typeof fetch; cryptoImpl: Crypto };

const inFlightUpdates = new Map<string, CommandFlight>();

/** A 4xx answer. A rate limit (status 429) tells nothing about the command. */
const refusedByServer = (error: unknown): boolean => commandRefusalCode(error) !== undefined
  && (error as StoryOSProtocolError).status !== 429;

const command = (update: ChapterUpdate) => ({
  projectId: update.projectId,
  method: RELEASE_1_OPERATIONS.updateChapter.method,
  routeTemplate: RELEASE_1_OPERATIONS.updateChapter.routeTemplate,
  name: "Update Chapter",
  request: (envelope) => ({
    command_schema: RELEASE_1_OPERATIONS.updateChapter.requestSchema,
    update_chapter_input: {
      title: update.title,
      order: update.order,
      expected_tree_revision: update.expectedTreeRevision,
      ...envelope,
    },
  }),
  digest: digestUpdateChapter,
  send: (command) => updateChapter({ ...command, chapterId: update.chapterId }),
} satisfies Partial<OwnedCommand<UpdateChapterRequest, UpdateChapterResponse>>);

export async function updateOwnedChapter(options: Destination & ChapterUpdate): Promise<UpdateChapterResponse> {
  return sendOwnedCommand({
    ...options,
    ...command(options),
    flights: inFlightUpdates,
    identity: `${options.projectId}\n${options.chapterId}\n${options.expectedTreeRevision}\n${options.order}\n${options.title}`,
  });
}

/**
 * Sends the update of one entry of the queue of the page (ADR 0164). `key` is its idempotency key. After no answer, the
 * same request goes one more time, with the longer time limit, because the Server can drop the work of a stopped request.
 */
export function sendQueuedChapterUpdate({ baseUrl, fetchImpl, cryptoImpl }: Destination, update: ChapterUpdate,
  key: string): Promise<UpdateChapterResponse> {
  let limit = DECISION_SEND_LIMIT_MS;
  return sendOwnedCommand({
    ...command(update),
    baseUrl,
    cryptoImpl,
    fetchImpl: (input, init) => limitedFetch(fetchImpl, limit, () => {})(input, init),
    flights: new Map([[key, { idempotencyKey: key, correlationId: uuidV7(cryptoImpl) }]]),
    identity: key,
    endsCommand: refusedByServer,
    beforeRetry: (error, flight) => {
      limit = DECISION_RETRY_LIMIT_MS;
      return waitAfterRateLimit(error, flight);
    },
  });
}
