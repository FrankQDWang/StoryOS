import {
  chooseReplacementPlace, createChapter, createVolume, deleteChapter, deleteVolume, refuseReplacement, RELEASE_1_OPERATIONS, replaceAllMatches,
  restoreManuscriptObject,
  updateChapter, updateVolume,
} from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import type {
  ChooseReplacementPlaceRequest, ChooseReplacementPlaceResponse, CreateChapterPlacement, CreateChapterRequest, CreateChapterResponse, CreateVolumeRequest, CreateVolumeResponse,
  DeleteChapterRequest, DeleteChapterResponse, DeleteVolumeRequest, DeleteVolumeResponse,
  RefuseReplacementRequest, RefuseReplacementResponse, ReplaceAllMatchesRequest,
  ReplaceAllMatchesResponse, RestoreManuscriptObjectRequest,
  RestoreManuscriptObjectResponse, UpdateChapterRequest,
  UpdateChapterResponse, UpdateVolumeRequest, UpdateVolumeResponse,
} from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import { DECISION_SEND_LIMIT_MS, limitedFetch } from "./decision-request-limit.ts";
import { type OwnedCommand, sendOwnedCommand } from "./owned-command.ts";
import type { ReplacementSource } from "./tree-acts.ts";

/** One command of the tree on one tree revision. The last three kinds change no tree, and their command does not have the revision. */
export type TreeRequest = { projectId: string; expectedTreeRevision: string } & (
  | { kind: "create-chapter"; chapterId: string; firstBlockId: string; volumeId: string; title: string; placement?: CreateChapterPlacement | undefined }
  | { kind: "create-volume"; volumeId: string; title: string }
  | { kind: "update-chapter"; chapterId: string; title: string; order: string; volumeId?: string | undefined }
  | { kind: "update-volume"; volumeId: string; title: string; order: string }
  | { kind: "delete-chapter"; chapterId: string }
  | { kind: "delete-volume"; volumeId: string }
  | { kind: "restore"; objectId: string }
  | { kind: "replace"; editorSessionId: string; source: ReplacementSource }
  | { kind: "refuse-replacement"; toolCallId: string }
  | { kind: "choose-place"; toolCallId: string; chapterId: string; blockId: string; digest: string; place: number; change: boolean });
export type TreeResponse = CreateChapterResponse | CreateVolumeResponse | UpdateChapterResponse | UpdateVolumeResponse
  | DeleteChapterResponse | DeleteVolumeResponse | RestoreManuscriptObjectResponse | ReplaceAllMatchesResponse
  | RefuseReplacementResponse | ChooseReplacementPlaceResponse;

/**
 * Sends one entry of the queue of the page (ADR 0164). `key` is its idempotency key and its correlation, so each send of it
 * has the same digest: the Server refuses a key with another digest. `tryCommand` sends it again after no answer.
 */
export function sendTreeCommand({ baseUrl, fetchImpl, cryptoImpl }: { baseUrl: string; fetchImpl: typeof fetch; cryptoImpl: Crypto },
  request: TreeRequest, key: string, limitMs = DECISION_SEND_LIMIT_MS): Promise<TreeResponse> {
  const send = <Request extends { command_schema: string }, Response>(
    command: Pick<OwnedCommand<Request, Response>, "request" | "send">): Promise<Response> => sendOwnedCommand({
    ...command, projectId: request.projectId, baseUrl, cryptoImpl, fetchImpl: limitedFetch(fetchImpl, limitMs, () => {}),
    flights: new Map([[key, { idempotencyKey: key, correlationId: key }]]),
    identity: key,
    endsCommand: () => true,
  });
  const revision = { expected_tree_revision: request.expectedTreeRevision };
  switch (request.kind) {
    case "create-chapter": {
      const { title, placement, volumeId, chapterId, firstBlockId } = request;
      return send<CreateChapterRequest, CreateChapterResponse>({
        request: (envelope) => ({ command_schema: RELEASE_1_OPERATIONS.createChapter.requestSchema,
          create_chapter_input: { title, identity: { chapter_id: chapterId, first_block_id: firstBlockId }, ...placement === undefined ? {} : { placement }, ...revision, ...envelope } }),
        send: (command) => createChapter({ ...command, volumeId }) });
    }
    case "create-volume": {
      const { title, volumeId } = request;
      return send<CreateVolumeRequest, CreateVolumeResponse>({
        request: (envelope) => ({ command_schema: RELEASE_1_OPERATIONS.createVolume.requestSchema,
          create_volume_input: { title, volume_id: volumeId, ...revision, ...envelope } }),
        send: createVolume });
    }
    case "update-chapter": {
      const { title, order, chapterId, volumeId } = request;
      return send<UpdateChapterRequest, UpdateChapterResponse>({
        request: (envelope) => ({ command_schema: RELEASE_1_OPERATIONS.updateChapter.requestSchema,
          update_chapter_input: { title, order, ...volumeId === undefined ? {} : { volume_id: volumeId }, ...revision, ...envelope } }),
        send: (command) => updateChapter({ ...command, chapterId }) });
    }
    case "update-volume": {
      const { title, order, volumeId } = request;
      return send<UpdateVolumeRequest, UpdateVolumeResponse>({
        request: (envelope) => ({ command_schema: RELEASE_1_OPERATIONS.updateVolume.requestSchema,
          update_volume_input: { title, order, ...revision, ...envelope } }),
        send: (command) => updateVolume({ ...command, volumeId }) });
    }
    case "delete-chapter": {
      const { chapterId } = request;
      return send<DeleteChapterRequest, DeleteChapterResponse>({
        request: (envelope) => ({ command_schema: RELEASE_1_OPERATIONS.deleteChapter.requestSchema,
          delete_chapter_input: { ...revision, ...envelope } }),
        send: (command) => deleteChapter({ ...command, chapterId }) });
    }
    case "delete-volume": {
      const { volumeId } = request;
      return send<DeleteVolumeRequest, DeleteVolumeResponse>({
        request: (envelope) => ({ command_schema: RELEASE_1_OPERATIONS.deleteVolume.requestSchema,
          delete_volume_input: { ...revision, ...envelope } }),
        send: (command) => deleteVolume({ ...command, volumeId }) });
    }
    case "restore": {
      const { objectId } = request;
      return send<RestoreManuscriptObjectRequest, RestoreManuscriptObjectResponse>({
        request: (envelope) => ({ command_schema: RELEASE_1_OPERATIONS.restoreManuscriptObject.requestSchema,
          restore_manuscript_object_input: { ...revision, ...envelope } }),
        send: (command) => restoreManuscriptObject({ ...command, manuscriptObjectId: objectId }) });
    }
    case "replace": {
      const { editorSessionId, source } = request;
      return send<ReplaceAllMatchesRequest, ReplaceAllMatchesResponse>({
        request: (envelope) => ({ command_schema: RELEASE_1_OPERATIONS.replaceAllMatches.requestSchema,
          replace_all_matches_input: { editor_session_id: editorSessionId, source, ...envelope } }),
        send: replaceAllMatches });
    }
    case "refuse-replacement": {
      const { toolCallId } = request;
      return send<RefuseReplacementRequest, RefuseReplacementResponse>({
        request: (envelope) => ({ command_schema: RELEASE_1_OPERATIONS.refuseReplacement.requestSchema, refuse_replacement_input: envelope }),
        send: (command) => refuseReplacement({ ...command, toolCallId }) });
    }
    case "choose-place": {
      const { toolCallId, chapterId, blockId, digest, place, change } = request;
      return send<ChooseReplacementPlaceRequest, ChooseReplacementPlaceResponse>({
        request: (envelope) => ({ command_schema: RELEASE_1_OPERATIONS.chooseReplacementPlace.requestSchema,
          choose_replacement_place_input: { chapter_id: chapterId, manuscript_block_id: blockId, text_digest: digest, place, change, ...envelope } }),
        send: (command) => chooseReplacementPlace({ ...command, toolCallId }) });
    }
  }
}
