import type { ProjectScope } from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import { jsonResponse } from "./scenario.ts";

/**
 * The digest profile of each command, as `crates/storyos-contracts/src/release1_memory_entries.rs` gives it, and the
 * schema of its answer.
 */
const COMMANDS = {
  deleteMemoryEntry: { profile: "storyos.command.deleteMemoryEntry.jcs.v1",
    schema: "storyos.command.delete-memory-entry.response.v1" },
  updateMemoryEntry: { profile: "storyos.command.updateMemoryEntry.jcs.v1",
    schema: "storyos.command.update-memory-entry.response.v1" },
} as const;

/** The answer of a command of a Memory Entry before the request: the fake Server gives it the key of the request. */
export type MemoryCommandReply = (key: string) => Response;

/**
 * The whole answer of the Server to the command `kind` with the effect `effect`, for the request with the idempotency
 * key `key`: the identities of the command, the receipt, and the Project (`crates/storyos-server/src/delete_memory_entry.rs`
 * and `update_memory_entry.rs`).
 */
export function memoryCommandAnswer(kind: keyof typeof COMMANDS, effect: Record<string, unknown> & { kind: string },
  { scope, title }: { scope: ProjectScope; title: string }): MemoryCommandReply {
  return (key) => {
    const [command, admission, receipt] = ["2041", "2042", "2043"]
      .map((tail) => `018f0000-0000-7001-8000-0000000d${tail}`);
    return jsonResponse({ schema_id: COMMANDS[kind].schema, correlation_id: "018f0000-0000-7001-8000-0000000d2013",
      project_scope: scope, command_id: command, author_command_admission_id: admission,
      receipt: { receipt_id: receipt, project_scope: scope, command_kind: kind,
        command_digest: { algorithm: "sha256", profile: COMMANDS[kind].profile, value_hex_lowercase: "a".repeat(64) },
        idempotency_key: key, producer_cause: "author_command_admission", author_command_admission_id: admission,
        expected_heads: [], prior_heads: [], resulting_heads: [], authoritative_revision_ids: [],
        proposal_revision_ids: [], authoritative_commit_ids: [], author_action_sequence: null, draft_artifact_refs: [],
        artifact_lifecycle_event_refs: [], condition_refs: [], result: effect.kind, created_at: "2026-11-17T12:00:00.000Z" },
      project: { project_id: scope.project_id, title, open: { kind: "empty" } }, effect });
  };
}
