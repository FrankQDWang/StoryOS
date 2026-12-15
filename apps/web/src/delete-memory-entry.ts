import {
  createProjectCommandChallenge,
  deleteMemoryEntry,
  digestDeleteMemoryEntry,
  RELEASE_1_OPERATIONS,
} from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import type { DeleteMemoryEntryRequest, ProjectScope }
  from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import { RELEASE_1_PROTOCOL_PROFILE } from "../../../generated/typescript/storyos-public-release-1/release-profile.mjs";
import { sameScope } from "./project-instruction.ts";
import { challengeRefused } from "./refused-command.ts";
import { SECURITY_POLICY_REVISION, uuidV7 } from "./client-identity.ts";


/** The outcome of one delete, as the Memory section shows it. */
type MemoryDeleteOutcome = "deleted" | "changed" | "failed";

/**
 * One delete intent of an entry at a version. A delete that has no known outcome keeps its flight. The next confirm
 * of the same entry at the same version then sends the same idempotency key. Thus the Host applies the delete one time.
 */
export type MemoryDeleteFlight = {
  identity: string;
  idempotencyKey: string;
  correlationId: string;
  nonce?: string;
};

type Connection = { baseUrl: string; fetchImpl: typeof fetch; scope: ProjectScope; cryptoImpl: Crypto };

/** Deletes the entry `memoryEntryId` at the version `version`. `flight` is the intent that has no known outcome. */
export async function deleteMemoryEntryOnce(connection: Connection & {
  memoryEntryId: string;
  version: string;
  flight: MemoryDeleteFlight | undefined;
}): Promise<{ outcome: MemoryDeleteOutcome; flight: MemoryDeleteFlight | undefined }> {
  const identity = `${connection.memoryEntryId}\n${connection.version}`;
  const flight = connection.flight?.identity === identity ? connection.flight : {
    identity,
    idempotencyKey: uuidV7(connection.cryptoImpl),
    correlationId: uuidV7(connection.cryptoImpl),
  };
  const request: DeleteMemoryEntryRequest = {
    command_schema: RELEASE_1_OPERATIONS.deleteMemoryEntry.requestSchema,
    delete_memory_entry_input: {
      expected_version: connection.version,
      client_contract_revision: RELEASE_1_PROTOCOL_PROFILE.release_identity.web_client_contract_revision,
      security_policy_revision: SECURITY_POLICY_REVISION,
      correlation_id: flight.correlationId,
    },
  };
  const options = { baseUrl: connection.baseUrl, fetchImpl: connection.fetchImpl,
    projectId: connection.scope.project_id };
  try {
    flight.nonce ??= (await createProjectCommandChallenge({ ...options, request: {
      method: RELEASE_1_OPERATIONS.deleteMemoryEntry.method,
      route_template: RELEASE_1_OPERATIONS.deleteMemoryEntry.routeTemplate,
      command_schema: request.command_schema,
      canonical_command_digest: await digestDeleteMemoryEntry(request, connection.cryptoImpl),
      idempotency_key: flight.idempotencyKey,
    } })).nonce;
    const deleted = await deleteMemoryEntry({ ...options, memoryEntryId: connection.memoryEntryId, request,
      idempotencyKey: flight.idempotencyKey, antiForgery: flight.nonce });
    if (!sameScope(deleted.project_scope, connection.scope)) return { outcome: "failed", flight };
    return { outcome: deleted.effect.kind === "conflicted" ? "changed" : "deleted", flight: undefined };
  } catch (error) {
    // A refused Challenge admitted nothing under its key, and the delete carries the version of its entry. So the
    // next confirm is a new flight with a new idempotency key and a new Challenge (#1696).
    return { outcome: "failed", flight: challengeRefused(error) ? undefined : flight };
  }
}
