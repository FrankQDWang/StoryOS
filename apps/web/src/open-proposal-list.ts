import { listChapterOpenProposals } from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import type { ProjectScope } from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import { DECISION_SEND_LIMIT_MS, limitedFetch } from "./decision-request-limit.ts";
import { proposalLocatorOf, type ProposalLocator } from "./proposal-read-cache.ts";
import { failureOf } from "./run-watch.ts";

// The Server list is the source of the open Proposals of a Chapter. A failed or truncated list leaves Proposal heads unknown.
// `again`: no answer, the status 429, or a status 5xx.
export type OpenProposalList = { kind: "reading" } | { kind: "failed"; again: boolean }
  | {
    kind: "listed"; complete: boolean; locators: ProposalLocator[];
    /** The Proposal and its Revision of each entry, as `{proposal_id}@{revision_id}`. */
    heads: string[];
  };

export async function readOpenProposalList(scope: ProjectScope, chapterId: string, baseUrl: string,
  fetchImpl: typeof fetch): Promise<OpenProposalList> {
  try {
    const response = await listChapterOpenProposals({ baseUrl,
      fetchImpl: limitedFetch(fetchImpl, DECISION_SEND_LIMIT_MS, () => {}), projectId: scope.project_id, chapterId });
    if (response.project_scope.owner_user_id !== scope.owner_user_id
      || response.project_scope.project_id !== scope.project_id || response.chapter_id !== chapterId) {
      return { kind: "failed", again: false };
    }
    return { kind: "listed", complete: response.completeness === "complete",
      locators: response.proposals.map(({ proposal_id, source }) => proposalLocatorOf(proposal_id, source)
        ?? { proposalId: proposal_id, runId: "", decisionId: "" }),
      heads: response.proposals.map(({ proposal_id, revision_id }) => `${proposal_id}@${revision_id}`) };
  } catch (error) {
    return { kind: "failed", again: failureOf(error).again };
  }
}
