import { digestApplyAuthorEdit } from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import type { GetEditorSessionResponse } from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import { createAppliedAuthorEditResponse, requestHeaders } from "./scenario.ts";

/** `answer` as the first answer to a save of a candidate: it has the state of the Editor Session, whose base did not move (ADR 0106). */
export const withCandidateState = <Answer extends object>(answer: Answer, session: GetEditorSessionResponse, action: string) => ({ ...answer,
  schema_id: "storyos.command.apply-author-edit.response.v3", editor_session_state: { editor_session: session.editor_session,
    base_snapshot: session.base_snapshot, author_undo_frontier_sequence: action,
    author_undo_frontier_chapter_id: session.base_snapshot.chapter_id } });

/** The answer of the Server to a save of a candidate: the Proposal gets the Revision `revision`. */
export async function revisedResponse(request: Record<string, unknown>, init: RequestInit | undefined, revision: string,
  sequence: string, session: GetEditorSessionResponse) {
  const applied = createAppliedAuthorEditResponse({ request, commandDigest: await digestApplyAuthorEdit(request as never),
    idempotencyKey: requestHeaders(init).get("idempotency-key")!, commandId: `018f0000-0000-7001-8000-0000000003${sequence}1`,
    authorCommandAdmissionId: `018f0000-0000-7001-8000-0000000003${sequence}2`,
    receiptId: `018f0000-0000-7001-8000-0000000003${sequence}3` });
  const head = request.expected_authoritative_revision_id as string;
  return withCandidateState({ ...applied, effect: { kind: "proposal_revised", proposal_revision_id: revision, author_action_sequence: sequence },
    receipt: { ...applied.receipt, result: "proposal_revised", prior_heads: [head], resulting_heads: [head],
      proposal_revision_ids: [revision], authoritative_revision_ids: [], authoritative_commit_ids: [],
      author_action_sequence: sequence } }, session, sequence);
}
