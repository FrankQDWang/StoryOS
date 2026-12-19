import { getAgentRun, getProjectConversation } from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import type {
  GetAgentRunResponse, ProjectConversationRun, ProjectScope,
} from "../../../generated/typescript/storyos-public-release-1/client.mjs";

/** The facts of a Conversation that the panel opened from the Host (ADR 0094). */
export type OpenedConversation = {
  conversationId: string;
  /** The oldest Run that the read gave. The line of a truncated read goes above it. */
  firstRunId: string;
  truncated: boolean;
};

/** The rows of a Project Conversation, the oldest first, and its facts. */
export type ConversationRows = { rows: ProjectConversationRun[]; opened: OpenedConversation;
  /** The Run of another Conversation that a branch started after (ADR 0140). */
  branchedFrom?: BranchPoint };

/** The Run that a branch starts after, and the Conversation of that Run (ADR 0140). */
export type BranchPoint = { conversationId: string; runId: string };

type ReadOptions = { scope: ProjectScope; baseUrl: string; fetchImpl: typeof fetch; conversationId: string };

const sameScope = (left: ProjectScope, right: ProjectScope) =>
  left.owner_user_id === right.owner_user_id && left.project_id === right.project_id;

/**
 * Reads the path of one Project Conversation through `throughRunId` or its newest Run (ADR 0137). A response of another
 * Scope or Conversation, with no Run, or complete with no row of `throughRunId` gives an error.
 */
export async function readConversationRows(options: ReadOptions & { throughRunId?: string }): Promise<ConversationRows> {
  const { scope, baseUrl, fetchImpl, conversationId, throughRunId } = options;
  const conversation = await getProjectConversation({
    baseUrl, fetchImpl, projectId: scope.project_id, conversationId,
    ...(throughRunId === undefined ? {} : { throughRunId }),
  });
  if (!sameScope(conversation.project_scope, scope) || conversation.conversation_id !== conversationId
    || conversation.runs.length === 0
    || (throughRunId !== undefined && conversation.completeness !== "truncated"
      && !conversation.runs.some((row) => row.run_id === throughRunId))) {
    throw new Error("Project Conversation Scope mismatch");
  }
  return {
    rows: conversation.runs,
    opened: {
      conversationId,
      firstRunId: conversation.runs[0]!.run_id,
      truncated: conversation.completeness === "truncated",
    },
    ...(conversation.branched_from === undefined ? {} : { branchedFrom: {
      conversationId: conversation.branched_from.conversation_id, runId: conversation.branched_from.run_id } }),
  };
}

/**
 * Reads the newest Run of an opened Conversation (ADR 0115). The rows of the Conversation read have the shown data of
 * each other Run. A response of another Project Scope, Run, or Conversation gives an error.
 */
export async function readNewestRun(options: ReadOptions & { row: ProjectConversationRun }): Promise<GetAgentRunResponse> {
  const { scope, baseUrl, fetchImpl, conversationId, row } = options;
  const run = await getAgentRun({ baseUrl, fetchImpl, projectId: scope.project_id, runId: row.run_id });
  if (!sameScope(run.project_scope, scope) || run.run_id !== row.run_id
    || run.conversation_id !== conversationId) throw new Error("Run Scope mismatch");
  return run;
}
