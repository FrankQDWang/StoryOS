import conversationFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-project-conversation.json";
import type { ProjectScope } from "../../../../generated/typescript/storyos-public-release-1/client.mjs";

/** The Run read answer of a fake Server. */
type RunAnswer = { run_id: string; conversation_id: string; status: string; started_at: string; correlation_id: string;
  decision: object; results?: readonly object[]; unknown_create_successor: object };
type Turn<Read> = { read: Read; message: string; chapterId: string; versions?: readonly string[] };

// The optional shown data of a Run, which its row and its Run read have with the same values (ADR 0115).
const OPTIONAL = ["ended_at", "skill_uses", "plan", "timeline", "unknown_calls"] as const;

/**
 * The getProjectConversation answer for `turns`, the oldest first. Each row comes from the Run read answer of its turn,
 * as `conversation_run` of the Server makes it, and the last one is also `newest_run` (ADR 0175).
 */
export function conversationAnswer<Read extends RunAnswer>(scope: ProjectScope, turns: readonly Turn<Read>[], more: object = {}) {
  const newest = turns.at(-1)!.read;
  return { schema_id: conversationFixture.schema_id, correlation_id: newest.correlation_id,
    project_scope: scope, conversation_id: newest.conversation_id, completeness: "complete",
    runs: turns.map(({ read, message, chapterId, versions }) => ({ run_id: read.run_id, conversation_id: read.conversation_id,
      ...versions === undefined ? {} : { versions }, author_message: message, chapter_id: chapterId, status: read.status,
      created_at: read.started_at, decision: read.decision, results: read.results ?? [],
      ...Object.fromEntries(Object.entries(read).filter(([name]) => OPTIONAL.some((field) => field === name))),
      unknown_create_successor: read.unknown_create_successor })),
    newest_run: newest, ...more };
}
