import { applyAuthorEdit, closeAuthorEditKey, digestApplyAuthorEdit, getEditorSession, RELEASE_1_OPERATIONS }
  from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import type { ApplyAuthorEditRequest, ApplyAuthorEditResponse, AuthorEditConflictReason, AuthorEditUnit,
  GetEditorSessionResponse, ProjectScope } from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import { authorEditFits, authorEditUnitOf, candidateEditLimit, candidateUnit, catchUpLimit } from "./author-edit-limit.ts";
import { canonicalValue } from "./canonical-value.ts";
import { DECISION_RETRY_LIMIT_MS, DECISION_SEND_LIMIT_MS, limitedFetch } from "./decision-request-limit.ts";
import { contiguousUtf16Replace, flattenChapterBody, paragraphsEqual } from "./manuscript-doc.ts";
import { isNoAnswer } from "./no-answer.ts";
import { commandRefusalCode, refusedByStoryOS } from "./refused-command.ts";
import { unitsBetween } from "./text-difference.ts";
import type { UnsavedText } from "./text-record.ts";

const EDITOR_CONTRACT_REVISION = "storyos.editor-contract.release-1.v3";
/** The Apply Author Edit response forms that the Web reads. Only v3 can have the Editor Session state (ADR 0106). */
const APPLY_AUTHOR_EDIT_RESPONSE_SCHEMAS: readonly string[] = [
  "storyos.command.apply-author-edit.response.v2",
  "storyos.command.apply-author-edit.response.v3",
];

/** The Editor Session read of `session` after a command that gave `state`, in the form of a read. */
export function sessionWithState(
  session: GetEditorSessionResponse,
  state: NonNullable<ApplyAuthorEditResponse["editor_session_state"]>,
): GetEditorSessionResponse {
  const { author_undo_frontier_sequence: _earlierFrontier,
    author_undo_frontier_chapter_id: _earlierChapter, ...rest } = session;
  return {
    ...rest,
    schema_id: "storyos.query.editor-session.response.v2",
    editor_session: state.editor_session,
    base_snapshot: state.base_snapshot,
    ...(state.author_undo_frontier_sequence
      ? { author_undo_frontier_sequence: state.author_undo_frontier_sequence } : {}),
    ...(state.author_undo_frontier_chapter_id
      ? { author_undo_frontier_chapter_id: state.author_undo_frontier_chapter_id } : {}),
  };
}

/**
 * The units of the request of `text`, or `undefined` when its change has no form, or is above a limit of one Author Edit or
 * of the Chapter (ADR 0136). `heads` is the number of the open Proposals that the page knows.
 */
export function unitsOf(text: UnsavedText, heads: number): AuthorEditUnit[] | undefined {
  if (text.candidate !== undefined) {
    const { from, to, text: put } = contiguousUtf16Replace(text.before, text.after) ?? {};
    return from === undefined || to === undefined || put === undefined
      || candidateEditLimit(heads, from, to, put, text.after) !== undefined ? undefined : [candidateUnit(from, to, put)];
  }
  const units = unitsBetween(text.before, text.after);
  return units === undefined || catchUpLimit(heads, text.before, units) !== undefined ? undefined : units.map(authorEditUnitOf);
}

/**
 * The request of `text` on the base of `session`, or `undefined` when it has none (`unitsOf`) or changes nothing. `freeBlock`
 * is for a text that takes a letter and its deletion back: its text is the same before and after, and its request
 * changes nothing in that Block. It is a Block with no open candidate (ADR 0125), or the Block of the candidate. `takesBack`
 * is the earliest Author Action that the steps of ⌘Z in the text take back (ADR 0150).
 */
export function requestOf(text: UnsavedText, { editor_session: session, base_snapshot: base }: GetEditorSessionResponse,
  { freeBlock, takesBack }: { freeBlock?: string | undefined; takesBack?: string | undefined } = {})
  : ApplyAuthorEditRequest | undefined {
  if (text.candidate === undefined && !paragraphsEqual(text.before, base.materialized_revision.blocks)) {
    throw new Error("An unsaved text goes only on the text of the Server that it changed");
  }
  // The Server compares the ordered heads.
  const heads = [...text.candidate === undefined ? base.proposal_head_revision_ids : text.heads].sort();
  const changed = text.candidate === undefined ? !paragraphsEqual(text.before, text.after) : text.before !== text.after;
  const units = changed ? unitsOf(text, heads.length) : freeBlock === undefined ? undefined
    : text.candidate !== undefined ? [candidateUnit(0, 0, "")]
      : [authorEditUnitOf({ kind: "replace_block_selection", manuscript_block_id: freeBlock, from: 0, to: 0, text: "",
        resultingBlocks: [], resultingBody: "" })];
  if (units === undefined || !authorEditFits(units, heads.length)) return undefined;
  return {
    command_schema: RELEASE_1_OPERATIONS.applyAuthorEdit.requestSchema,
    client_contract_revision: session.client_contract_revision,
    security_policy_revision: session.security_policy_revision,
    correlation_id: text.key,
    editor_session_id: session.editor_session_id,
    chapter_id: text.chapter_id,
    expected_authoritative_revision_id: base.authoritative_head_revision_id,
    expected_proposal_head_revision_ids: heads,
    ...text.candidate === undefined ? {} : { proposal_target: text.candidate },
    target_refs: base.target_refs,
    observed_ownership_partition: text.candidate === undefined ? base.observed_ownership_partition : "mixed",
    editor_contract_revision: EDITOR_CONTRACT_REVISION,
    undo_group_id: text.key,
    completed_intent_record_id: text.key,
    local_intent_sequence: String(text.sequence),
    author_edit_units: units,
    ...takesBack === undefined ? {} : { compensated_source_sequence: takesBack },
  };
}

/**
 * The end of one send of a text. Only `not_closed` and `no_answer` leave it open if the Server has the text or gets it later
 * (`isOpen`): the text then keeps its request and its key, because another request would save it two times. A send that
 * throws got an answer of a Server that is not the one of this page. It proves nothing, so the text keeps them too.
 */
export type SaveEnd =
  /**
   * A Receipt with `authoritative_applied`. `position` is its place among the activities of the Project. `session` is the Editor Session on the Revision of the save. With none, the page
   * reads the Project again: the caller gave none, or the read of the Session after the save failed or has another base.
   */
  | { kind: "applied"; action: string; position: bigint; session?: GetEditorSessionResponse }
  /** A Receipt with `proposal_revised`: the text of the candidate is in a new Revision of its Proposal. */
  | { kind: "revised"; action: string; revision: string; session?: GetEditorSessionResponse }
  /** A Receipt with `no_effect`: the Server has this text. */
  | { kind: "no_effect" }
  /** A Receipt with `conflicted`: the key has this result for all time. */
  | { kind: "conflicted"; reason: AuthorEditConflictReason }
  /** A Receipt with `refused`: the same. */
  | { kind: "refused" }
  /** The close of the key gives `rejected`, as a closed key (`close_key` of `idempotency_key.rs`): no copy applies later. */
  | { kind: "closed" }
  /**
   * The first send of the key got a 4xx with a problem of StoryOS. `apply_author_edit` and `author_edit_error` of
   * `crates/storyos-server/src/author_edit.rs` give it before the transaction of the save or after its rollback, for example
   * for an expired login (401), a request that is too large (413), or a closed Editor Session (409). A key in use gives 503.
   */
  | { kind: "not_taken"; error: unknown }
  /** A repeat got such a 4xx, and the close of its key got one too. The first copy can have a result. */
  | { kind: "not_closed"; error: unknown }
  /** No network, the time limit, a 5xx, an answer that is no JSON, or a 4xx with no problem of StoryOS (another hop). */
  | { kind: "no_answer" };

/** True when the Server can have the text or get it later. The text keeps its request and its key. */
export const isOpen = ({ kind }: SaveEnd): boolean => kind === "not_closed" || kind === "no_answer";

interface SendOptions {
  baseUrl: string;
  scope: ProjectScope;
  fetchImpl: typeof fetch;
  cryptoImpl: Crypto;
  /** The Editor Session of the open editor. An open of the Project gives none, because it reads the Session after the send. */
  session?: GetEditorSessionResponse;
}
/** A text with its request. */
export type SentText = UnsavedText & { sent: ApplyAuthorEditRequest };
const same = (left: unknown, right: unknown) => canonicalValue(left) === canonicalValue(right);

/** No answer of the Server, or the answer of another hop, for example a proxy with a page or a 429. */
export const unanswered = (error: unknown): boolean => isNoAnswer(error) || error instanceof DOMException
  || commandRefusalCode(error) !== undefined && !refusedByStoryOS(error);
const noAnswer = (error: unknown): SaveEnd => {
  if (unanswered(error)) return { kind: "no_answer" };
  throw error;
};

/** Sends the request of `text` one time. `first` is false when it can be at the Server already. */
export async function sendText(text: SentText, { first, ...options }: SendOptions & { first: boolean }): Promise<SaveEnd> {
  const { baseUrl, scope, fetchImpl } = options;
  try {
    return await endOf(text, await applyAuthorEdit({ baseUrl, projectId: scope.project_id, request: text.sent,
      idempotencyKey: text.key,
      fetchImpl: limitedFetch(fetchImpl, first ? DECISION_SEND_LIMIT_MS : DECISION_RETRY_LIMIT_MS, () => {}) }), options);
  } catch (error) {
    if (!refusedByStoryOS(error)) return noAnswer(error);
    // The refusal is of this copy only. An earlier copy can have a result, and the close of the key gives it.
    return first ? { kind: "not_taken", error } : closeKey(text, options);
  }
}

/** Closes the key of `text`, so that the Server never takes the text later. It gives the result that the Server has already. */
export async function closeKey(text: SentText, options: SendOptions): Promise<SaveEnd> {
  const { baseUrl, scope, fetchImpl, cryptoImpl } = options;
  try {
    const { outcome, project_scope: answered } = await closeAuthorEditKey({ baseUrl, projectId: scope.project_id, idempotencyKey: text.key,
      request: { canonical_command_digest: await digestApplyAuthorEdit(text.sent, cryptoImpl) },
      fetchImpl: limitedFetch(fetchImpl, DECISION_RETRY_LIMIT_MS, () => {}) });
    if (outcome.outcome_kind === "committed") return await endOf(text, outcome.response, options);
    if (outcome.outcome_kind === "rejected" && outcome.reason === "key_closed" && same(answered, scope)) return { kind: "closed" };
    throw new Error("The answer of a close is not a result of the key");
  } catch (error) {
    return refusedByStoryOS(error) ? { kind: "not_closed", error } : noAnswer(error);
  }
}

/** The end that `response` gives, when it is the answer of the request of `text`. */
async function endOf(text: SentText, { schema_id: schema, effect, receipt, project_scope: scope,
  editor_session_state: state }: ApplyAuthorEditResponse,
{ baseUrl, scope: own, fetchImpl, cryptoImpl, session }: SendOptions): Promise<SaveEnd> {
  const action = effect.kind === "authoritative_applied" || effect.kind === "proposal_revised"
    ? effect.author_action_sequence : null;
  if (!APPLY_AUTHOR_EDIT_RESPONSE_SCHEMAS.includes(schema) || !same(scope, own) || receipt.idempotency_key !== text.key
    || !same(receipt.command_digest, await digestApplyAuthorEdit(text.sent, cryptoImpl)) || receipt.result !== effect.kind
    || receipt.author_action_sequence !== action
    || (effect.kind === "authoritative_applied") && (text.candidate !== undefined
      || effect.authoritative_revision.body !== flattenChapterBody(text.after))
    || effect.kind === "proposal_revised" && text.candidate === undefined) {
    throw new Error("The answer of a save is not the answer of its request");
  }
  if (effect.kind === "conflicted") return { kind: "conflicted", reason: effect.reason };
  if (effect.kind !== "authoritative_applied" && effect.kind !== "proposal_revised") return { kind: effect.kind };
  const applied = effect.kind === "proposal_revised"
    ? { kind: "revised" as const, action: effect.author_action_sequence, revision: effect.proposal_revision_id }
    : { kind: "applied" as const, action: effect.author_action_sequence, position: BigInt(effect.project_activity_position) };
  // A stored answer of a candidate gives no Session: the base did not move, and the next Author Undo gives its state.
  if (session === undefined || state == null && effect.kind === "proposal_revised") return applied;
  // The first answer has the state of the Editor Session. The stored answer of a key has none (ADR 0106). The Server has the
  // text, so no fault of this read changes the end.
  const next = await (async () => {
    const read = state != null ? sessionWithState(session, state) : await getEditorSession({ baseUrl, projectId: own.project_id,
      editorSessionId: session.editor_session.editor_session_id, fetchImpl: limitedFetch(fetchImpl, DECISION_SEND_LIMIT_MS, () => {}) });
    return same(read.editor_session, session.editor_session) && read.base_snapshot.chapter_id === text.chapter_id
      && (effect.kind === "proposal_revised"
        || read.base_snapshot.authoritative_head_revision_id === effect.authoritative_revision.revision_id) ? read : undefined;
  })().catch(() => undefined);
  return next === undefined ? applied : { ...applied, session: next };
}
