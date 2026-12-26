import {
  createChapter, createVolume, deleteChapter, deleteVolume, digestCreateChapter, digestCreateVolume, digestDeleteChapter,
  digestDeleteVolume, digestUpdateChapter, digestUpdateVolume, RELEASE_1_OPERATIONS, type StoryOSProtocolError,
  updateChapter, updateVolume,
} from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import type {
  CreateChapterPlacement, CreateChapterRequest, CreateChapterResponse, CreateVolumeRequest, CreateVolumeResponse,
  DeleteChapterRequest, DeleteChapterResponse, DeleteVolumeRequest, DeleteVolumeResponse, UpdateChapterRequest,
  UpdateChapterResponse, UpdateVolumeRequest, UpdateVolumeResponse,
} from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import { DECISION_RETRY_LIMIT_MS, DECISION_SEND_LIMIT_MS, limitedFetch } from "./decision-request-limit.ts";
import { type OwnedCommand, sendOwnedCommand, waitAfterRateLimit } from "./owned-command.ts";
import { commandRefusalCode } from "./refused-command.ts";

/** One command of the tree on one tree revision. */
export type TreeRequest = { projectId: string; expectedTreeRevision: string } & (
  | { kind: "create-chapter"; volumeId: string; title: string; placement?: CreateChapterPlacement | undefined }
  | { kind: "create-volume"; title: string }
  | { kind: "update-chapter"; chapterId: string; title: string; order: string }
  | { kind: "update-volume"; volumeId: string; title: string; order: string }
  | { kind: "delete-chapter"; chapterId: string }
  | { kind: "delete-volume"; volumeId: string });
export type TreeResponse = CreateChapterResponse | CreateVolumeResponse | UpdateChapterResponse | UpdateVolumeResponse
  | DeleteChapterResponse | DeleteVolumeResponse;
export type TreeEffect = Extract<TreeResponse["effect"], { kind: "authoritative_applied" }>;

export type SendTries = "once" | "twice";

/** A 4xx answer. A rate limit (status 429) tells nothing about the command. */
export const refusedByServer = (error: unknown): boolean => commandRefusalCode(error) !== undefined
  && (error as StoryOSProtocolError).status !== 429;

/**
 * Sends one entry of the queue of the page (ADR 0164). `key` is its idempotency key and its correlation, so each send of it
 * has the same digest: the Server refuses a key with another digest. After no answer, the same request
 * goes one more time, with the longer time limit, because the Server can drop the work of a stopped request. With "once",
 * it goes one time, with the longer limit.
 */
export function sendTreeCommand({ baseUrl, fetchImpl, cryptoImpl }: { baseUrl: string; fetchImpl: typeof fetch; cryptoImpl: Crypto },
  request: TreeRequest, key: string, tries: SendTries = "twice"): Promise<TreeResponse> {
  let limit = tries === "once" ? DECISION_RETRY_LIMIT_MS : DECISION_SEND_LIMIT_MS;
  const send = <Request extends { command_schema: string }, Response>(name: string,
    operation: { method: string; routeTemplate: string },
    command: Pick<OwnedCommand<Request, Response>, "request" | "digest" | "send">): Promise<Response> => sendOwnedCommand({
    ...command, name, method: operation.method as OwnedCommand<Request, Response>["method"],
    routeTemplate: operation.routeTemplate, projectId: request.projectId, baseUrl, cryptoImpl,
    fetchImpl: (input, init) => limitedFetch(fetchImpl, limit, () => {})(input, init),
    flights: new Map([[key, { idempotencyKey: key, correlationId: key }]]),
    identity: key,
    endsCommand: (error) => tries === "once" || refusedByServer(error),
    beforeRetry: (error, flight) => {
      limit = DECISION_RETRY_LIMIT_MS;
      return waitAfterRateLimit(error, flight);
    },
  });
  const revision = { expected_tree_revision: request.expectedTreeRevision };
  switch (request.kind) {
    case "create-chapter": {
      const { title, placement, volumeId } = request;
      return send<CreateChapterRequest, CreateChapterResponse>("Create Chapter", RELEASE_1_OPERATIONS.createChapter, {
        request: (envelope) => ({ command_schema: RELEASE_1_OPERATIONS.createChapter.requestSchema,
          create_chapter_input: { title, ...placement === undefined ? {} : { placement }, ...revision, ...envelope } }),
        digest: digestCreateChapter, send: (command) => createChapter({ ...command, volumeId }) });
    }
    case "create-volume": {
      const { title } = request;
      return send<CreateVolumeRequest, CreateVolumeResponse>("Create Volume", RELEASE_1_OPERATIONS.createVolume, {
        request: (envelope) => ({ command_schema: RELEASE_1_OPERATIONS.createVolume.requestSchema,
          create_volume_input: { title, ...revision, ...envelope } }),
        digest: digestCreateVolume, send: createVolume });
    }
    case "update-chapter": {
      const { title, order, chapterId } = request;
      return send<UpdateChapterRequest, UpdateChapterResponse>("Update Chapter", RELEASE_1_OPERATIONS.updateChapter, {
        request: (envelope) => ({ command_schema: RELEASE_1_OPERATIONS.updateChapter.requestSchema,
          update_chapter_input: { title, order, ...revision, ...envelope } }),
        digest: digestUpdateChapter, send: (command) => updateChapter({ ...command, chapterId }) });
    }
    case "update-volume": {
      const { title, order, volumeId } = request;
      return send<UpdateVolumeRequest, UpdateVolumeResponse>("Update Volume", RELEASE_1_OPERATIONS.updateVolume, {
        request: (envelope) => ({ command_schema: RELEASE_1_OPERATIONS.updateVolume.requestSchema,
          update_volume_input: { title, order, ...revision, ...envelope } }),
        digest: digestUpdateVolume, send: (command) => updateVolume({ ...command, volumeId }) });
    }
    case "delete-chapter": {
      const { chapterId } = request;
      return send<DeleteChapterRequest, DeleteChapterResponse>("Delete Chapter", RELEASE_1_OPERATIONS.deleteChapter, {
        request: (envelope) => ({ command_schema: RELEASE_1_OPERATIONS.deleteChapter.requestSchema,
          delete_chapter_input: { ...revision, ...envelope } }),
        digest: digestDeleteChapter, send: (command) => deleteChapter({ ...command, chapterId }) });
    }
    case "delete-volume": {
      const { volumeId } = request;
      return send<DeleteVolumeRequest, DeleteVolumeResponse>("Delete Volume", RELEASE_1_OPERATIONS.deleteVolume, {
        request: (envelope) => ({ command_schema: RELEASE_1_OPERATIONS.deleteVolume.requestSchema,
          delete_volume_input: { ...revision, ...envelope } }),
        digest: digestDeleteVolume, send: (command) => deleteVolume({ ...command, volumeId }) });
    }
  }
}
