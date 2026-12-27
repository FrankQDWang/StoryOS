import { digestApplyAuthorEdit } from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import { createAppliedAuthorEditResponse, requestHeaders } from "./scenario.ts";

/** The answer of the Server to a save of a candidate: the Proposal gets the Revision `revision`. */
export async function revisedResponse(request: Record<string, unknown>, init: RequestInit | undefined, revision: string,
  sequence: string) {
  const applied = createAppliedAuthorEditResponse({ request, commandDigest: await digestApplyAuthorEdit(request as never),
    idempotencyKey: requestHeaders(init).get("idempotency-key")!, commandId: `018f0000-0000-7001-8000-0000000003${sequence}1`,
    authorCommandAdmissionId: `018f0000-0000-7001-8000-0000000003${sequence}2`,
    receiptId: `018f0000-0000-7001-8000-0000000003${sequence}3` });
  const head = request.expected_authoritative_revision_id as string;
  return { ...applied, effect: { kind: "proposal_revised", proposal_revision_id: revision, author_action_sequence: sequence },
    receipt: { ...applied.receipt, result: "proposal_revised", prior_heads: [head], resulting_heads: [head],
      proposal_revision_ids: [revision], authoritative_revision_ids: [], authoritative_commit_ids: [],
      author_action_sequence: sequence } };
}
