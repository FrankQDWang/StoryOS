import {
  createProjectCommandChallenge,
  digestUpdateProjectInstruction,
  getProjectInstruction,
  RELEASE_1_OPERATIONS,
  updateProjectInstruction,
} from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import type { ProjectScope, UpdateProjectInstructionRequest }
  from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import { RELEASE_1_PROTOCOL_PROFILE } from "../../../generated/typescript/storyos-public-release-1/release-profile.mjs";

import { challengeRefused, refusedWith } from "./refused-command.ts";
import { SECURITY_POLICY_REVISION, uuidV7 } from "./client-identity.ts";


/**
 * The sentence of a save whose result the page does not know: of 项目指令, of a Memory Entry, and of the default first
 * line. The author approved it on 2026-11-16.
 */
export const UNKNOWN_SAVE_SENTENCE = "无法确认是否已保存，请再试一次。";

/** The text and the revision of the current Project Instruction. Revision "0" is a Project with no Revision. */
export type SavedInstruction = { text: string; revision: string };

/** The outcome of one save, as the settings card shows it. */
export type InstructionSaveOutcome =
  | { kind: "applied"; saved: SavedInstruction }
  | { kind: "unchanged" }
  | { kind: "conflicted" }
  | { kind: "over_limit" }
  | { kind: "unknown" };

/**
 * One save that has no known outcome. A next save of the same text on the same revision sends the same idempotency
 * key, so the Host applies the save one time.
 */
export type InstructionSaveFlight = {
  identity: string;
  idempotencyKey: string;
  correlationId: string;
  nonce?: string;
};

type Connection = { baseUrl: string; fetchImpl: typeof fetch; scope: ProjectScope };

/** Whether a response is of the Project Scope of the page. */
export const sameScope = (actual: ProjectScope, expected: ProjectScope) =>
  actual.owner_user_id === expected.owner_user_id && actual.project_id === expected.project_id;

/** Reads the current Project Instruction. A response of another Project Scope gives `undefined`. */
export async function readProjectInstruction(connection: Connection): Promise<SavedInstruction | undefined> {
  const read = await getProjectInstruction({ baseUrl: connection.baseUrl, fetchImpl: connection.fetchImpl,
    projectId: connection.scope.project_id });
  if (!sameScope(read.project_scope, connection.scope)) return undefined;
  return read.instruction === null
    ? { text: "", revision: "0" }
    : { text: read.instruction.text, revision: read.instruction.revision };
}

/** Saves `text` on the revision `expected`. `flight` is the save of the same text that has no known outcome. */
export async function saveProjectInstruction(connection: Connection & {
  cryptoImpl: Crypto;
  text: string;
  expected: string;
  flight: InstructionSaveFlight | undefined;
}): Promise<{ outcome: InstructionSaveOutcome; flight: InstructionSaveFlight | undefined }> {
  const identity = `${connection.expected}\n${connection.text}`;
  const flight = connection.flight?.identity === identity ? connection.flight : {
    identity,
    idempotencyKey: uuidV7(connection.cryptoImpl),
    correlationId: uuidV7(connection.cryptoImpl),
  };
  const request: UpdateProjectInstructionRequest = {
    command_schema: RELEASE_1_OPERATIONS.updateProjectInstruction.requestSchema,
    update_project_instruction_input: {
      text: connection.text,
      expected_instruction_revision: connection.expected,
      client_contract_revision: RELEASE_1_PROTOCOL_PROFILE.release_identity.web_client_contract_revision,
      security_policy_revision: SECURITY_POLICY_REVISION,
      correlation_id: flight.correlationId,
    },
  };
  const options = { baseUrl: connection.baseUrl, fetchImpl: connection.fetchImpl,
    projectId: connection.scope.project_id };
  try {
    flight.nonce ??= (await createProjectCommandChallenge({ ...options, request: {
      method: RELEASE_1_OPERATIONS.updateProjectInstruction.method,
      route_template: RELEASE_1_OPERATIONS.updateProjectInstruction.routeTemplate,
      command_schema: request.command_schema,
      canonical_command_digest: await digestUpdateProjectInstruction(request, connection.cryptoImpl),
      idempotency_key: flight.idempotencyKey,
    } })).nonce;
    const saved = await updateProjectInstruction({ ...options, request,
      idempotencyKey: flight.idempotencyKey, antiForgery: flight.nonce });
    if (!sameScope(saved.project_scope, connection.scope)) return { outcome: { kind: "unknown" }, flight };
    const { effect } = saved;
    const outcome: InstructionSaveOutcome = effect.kind === "authoritative_applied"
      ? { kind: "applied", saved: { text: connection.text, revision: effect.revision } }
      : effect.kind === "no_effect" ? { kind: "unchanged" } : { kind: "conflicted" };
    return { outcome, flight: undefined };
  } catch (error) {
    if (refusedWith(error, "instruction_over_item_limit")) return { outcome: { kind: "over_limit" }, flight: undefined };
    // A refused Challenge admitted nothing under its key, and the Server gives the same dead nonce for that key again.
    // So the next save is a new flight: a new idempotency key, a new correlation, and a new Challenge (#1696).
    if (challengeRefused(error)) return { outcome: { kind: "unknown" }, flight: undefined };
    return { outcome: { kind: "unknown" }, flight };
  }
}
