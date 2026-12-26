import {
  StoryOSProtocolError,
  deleteMemoryEntry,
  RELEASE_1_OPERATIONS,
} from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import type { DeleteMemoryEntryRequest, ProjectScope }
  from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import { RELEASE_1_PROTOCOL_PROFILE } from "../../../generated/typescript/storyos-public-release-1/release-profile.mjs";
import { sameScope } from "./project-instruction.ts";
import { NO_HEADER } from "./owned-command.ts";
import { SECURITY_POLICY_REVISION, uuidV7 } from "./client-identity.ts";


/**
 * The outcome of one delete, as the Memory section shows it. `gone`: the Server does not have the entry (a 404).
 */
type MemoryDeleteOutcome = "deleted" | "gone" | "changed" | "failed";

/**
 * One delete intent of an entry at a version. A delete that has no known outcome keeps its flight. The next send of a
 * delete of the same entry at the same version then has the same idempotency key. Thus the Host applies the delete one
 * time.
 */
export type MemoryDeleteFlight = {
  identity: string;
  idempotencyKey: string;
  correlationId: string;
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
    const deleted = await deleteMemoryEntry({ ...options, memoryEntryId: connection.memoryEntryId, request,
      idempotencyKey: flight.idempotencyKey, ...NO_HEADER });
    if (!sameScope(deleted.project_scope, connection.scope)) return { outcome: "failed", flight };
    return { outcome: deleted.effect.kind === "conflicted" ? "changed" : "deleted", flight: undefined };
  } catch (error) {
    if (error instanceof StoryOSProtocolError && error.status === 404) {
      return { outcome: "gone", flight: undefined };
    }
    return { outcome: "failed", flight };
  }
}
