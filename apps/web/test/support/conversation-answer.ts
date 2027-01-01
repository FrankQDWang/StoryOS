import conversationFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-project-conversation.json";
import type { ProjectScope } from "../../../../generated/typescript/storyos-public-release-1/client.mjs";

/** The Run read answer of a fake Server. */
type RunAnswer = { run_id: string; conversation_id: string; status: string; started_at: string; correlation_id: string;
  decision: object; results?: readonly object[]; timeline?: readonly { kind: string; steering_input?: object }[]; unknown_create_successor: object };
type Turn<Read> = { read: Read; message: string; chapterId: string; versions?: readonly string[] };

// The optional shown data of a Run, which its row and its Run read have with the same values (ADR 0115).
const OPTIONAL = ["ended_at", "skill_uses", "plan", "timeline", "unknown_calls"] as const;

/**
 * The Run Timeline of a row: only the Run read gives the snapshot and the Model Attempt of an input
 * (agent_run_shown.rs).
 */
const rowTimeline = (timeline: readonly { kind: string; steering_input?: object }[]) => timeline.map((item) => {
  if (item.kind !== "steering_input") return item;
  const { input_snapshot_id: _snapshot, model_attempt_id: _attempt, ...input } = item.steering_input as Record<string, unknown>;
  return { ...item, steering_input: input };
});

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
      ...read.timeline === undefined ? {} : { timeline: rowTimeline(read.timeline) },
      unknown_create_successor: read.unknown_create_successor })),
    newest_run: newest, ...more };
}
