import { getProjectConversation } from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import type {
  GetAgentRunResponse, ProjectConversationRun, ProjectScope,
} from "../../../generated/typescript/storyos-public-release-1/client.mjs";

/** The facts of a Conversation that the panel opened from the Host. */
export type OpenedConversation = {
  conversationId: string;
  /** The oldest Run that the read gave. The line of a truncated read goes above it. */
  firstRunId: string;
  truncated: boolean;
};

/** The rows of a Project Conversation, the oldest first, the Run read of its last row (ADR 0175), and its facts. */
export type ConversationRows = { rows: ProjectConversationRun[]; newestRun: GetAgentRunResponse; opened: OpenedConversation;
  /** The Run of another Conversation that a branch started after (ADR 0140). */
  branchedFrom?: BranchPoint };

/** The Run that a branch starts after, and the Conversation of that Run (ADR 0140). */
export type BranchPoint = { conversationId: string; runId: string };

type ReadOptions = { scope: ProjectScope; baseUrl: string; fetchImpl: typeof fetch; conversationId: string;
  throughRunId?: string };

const sameScope = (left: ProjectScope, right: ProjectScope) =>
  left.owner_user_id === right.owner_user_id && left.project_id === right.project_id;

/**
 * Reads the path of one Project Conversation through `throughRunId` or its newest Run (ADR 0137). A response of another
 * Scope or Conversation, with no Run, with the Run read of another Run, or complete with no row of `throughRunId` gives
 * an error.
 */
export async function readConversationRows(options: ReadOptions): Promise<ConversationRows> {
  const { scope, baseUrl, fetchImpl, conversationId, throughRunId } = options;
  const conversation = await getProjectConversation({
    baseUrl, fetchImpl, projectId: scope.project_id, conversationId,
    ...(throughRunId === undefined ? {} : { throughRunId }),
  });
  const newestRun = conversation.newest_run;
  if (!sameScope(conversation.project_scope, scope) || conversation.conversation_id !== conversationId
    || conversation.runs.length === 0 || newestRun.run_id !== conversation.runs.at(-1)!.run_id
    || newestRun.conversation_id !== conversationId || !sameScope(newestRun.project_scope, scope)
    || (throughRunId !== undefined && conversation.completeness !== "truncated"
      && !conversation.runs.some((row) => row.run_id === throughRunId))) {
    throw new Error("Project Conversation Scope mismatch");
  }
  return {
    rows: conversation.runs, newestRun,
    opened: {
      conversationId,
      firstRunId: conversation.runs[0]!.run_id,
      truncated: conversation.completeness === "truncated",
    },
    ...(conversation.branched_from === undefined ? {} : { branchedFrom: {
      conversationId: conversation.branched_from.conversation_id, runId: conversation.branched_from.run_id } }),
  };
}
