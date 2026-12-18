import {
  createProjectCommandChallenge,
  digestUpdateMemoryEntry,
  RELEASE_1_OPERATIONS,
  StoryOSProtocolError,
  updateMemoryEntry,
} from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import type { ProjectScope, UpdateMemoryEntryRefusalCode, UpdateMemoryEntryRequest }
  from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import { RELEASE_1_PROTOCOL_PROFILE } from "../../../generated/typescript/storyos-public-release-1/release-profile.mjs";
import { sameScope } from "./project-instruction.ts";
import { challengeRefused } from "./refused-command.ts";
import { SECURITY_POLICY_REVISION, uuidV7 } from "./client-identity.ts";

/** The outcome of one change of an entry, as the Memory section shows it (ADR 0132). */
export type MemorySaveOutcome =
  | { kind: "applied"; version: string }
  | { kind: "unchanged" }
  | { kind: "changed" }
  | { kind: "deleted" }
  | { kind: "refused"; code: UpdateMemoryEntryRefusalCode }
  | { kind: "unknown" };

/**
 * One change of an entry that has no known outcome. The next 保存 of the same title and text at the same version sends
 * the same idempotency key, so the Host applies the change one time.
 */
export type MemorySaveFlight = {
  identity: string;
  idempotencyKey: string;
  correlationId: string;
  nonce?: string;
};

const REFUSAL_CODES: readonly UpdateMemoryEntryRefusalCode[] = [
  "memory_entry_character", "memory_entry_invalid", "memory_entry_too_long", "memory_entry_exists",
  "memory_index_full",
];

/** The code of a refusal of the change before Admission (status 422), or `undefined`. */
function refusalCode(error: unknown): UpdateMemoryEntryRefusalCode | undefined {
  if (!(error instanceof StoryOSProtocolError) || error.status !== 422 || typeof error.responseBody !== "string") {
    return undefined;
  }
  try {
    const { code } = JSON.parse(error.responseBody) as { code?: unknown };
    return REFUSAL_CODES.find((known) => known === code);
  } catch {
    return undefined;
  }
}

/**
 * Changes the title and the text of the entry `memoryEntryId` at the version `version`. `flight` is the change that has
 * no known outcome. An entry that the Server does not have now is `deleted`.
 */
export async function updateMemoryEntryOnce(connection: {
  baseUrl: string;
  fetchImpl: typeof fetch;
  scope: ProjectScope;
  cryptoImpl: Crypto;
  memoryEntryId: string;
  version: string;
  title: string;
  text: string;
  flight: MemorySaveFlight | undefined;
}): Promise<{ outcome: MemorySaveOutcome; flight: MemorySaveFlight | undefined }> {
  const identity = `${connection.memoryEntryId}\n${connection.version}\n${connection.title}\n${connection.text}`;
  const flight = connection.flight?.identity === identity ? connection.flight : {
    identity,
    idempotencyKey: uuidV7(connection.cryptoImpl),
    correlationId: uuidV7(connection.cryptoImpl),
  };
  const request: UpdateMemoryEntryRequest = {
    command_schema: RELEASE_1_OPERATIONS.updateMemoryEntry.requestSchema,
    update_memory_entry_input: {
      expected_version: connection.version,
      title: connection.title,
      text: connection.text,
      client_contract_revision: RELEASE_1_PROTOCOL_PROFILE.release_identity.web_client_contract_revision,
      security_policy_revision: SECURITY_POLICY_REVISION,
      correlation_id: flight.correlationId,
    },
  };
  const options = { baseUrl: connection.baseUrl, fetchImpl: connection.fetchImpl,
    projectId: connection.scope.project_id };
  try {
    flight.nonce ??= (await createProjectCommandChallenge({ ...options, request: {
      method: RELEASE_1_OPERATIONS.updateMemoryEntry.method,
      route_template: RELEASE_1_OPERATIONS.updateMemoryEntry.routeTemplate,
      command_schema: request.command_schema,
      canonical_command_digest: await digestUpdateMemoryEntry(request, connection.cryptoImpl),
      idempotency_key: flight.idempotencyKey,
    } })).nonce;
    const saved = await updateMemoryEntry({ ...options, memoryEntryId: connection.memoryEntryId, request,
      idempotencyKey: flight.idempotencyKey, antiForgery: flight.nonce });
    if (!sameScope(saved.project_scope, connection.scope)) return { outcome: { kind: "unknown" }, flight };
    const { effect } = saved;
    const outcome: MemorySaveOutcome = effect.kind === "authoritative_applied"
      ? { kind: "applied", version: effect.version }
      : effect.kind === "no_effect" ? { kind: "unchanged" }
        : effect.reason === "entry_changed" ? { kind: "changed" } : { kind: "deleted" };
    return { outcome, flight: undefined };
  } catch (error) {
    const code = refusalCode(error);
    if (code !== undefined) return { outcome: { kind: "refused", code }, flight: undefined };
    if (error instanceof StoryOSProtocolError && error.status === 404) {
      return { outcome: { kind: "deleted" }, flight: undefined };
    }
    // A refused Challenge admitted nothing under its key, so the next 保存 is a new flight (#1696).
    return { outcome: { kind: "unknown" }, flight: challengeRefused(error) ? undefined : flight };
  }
}
