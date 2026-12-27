import type { CapturedManuscriptEdit, ManuscriptParagraph } from "./manuscript-doc.ts";
import type { ProjectReads } from "./project-reads.ts";
import type {
  ApplyAuthorEditRequest,
  ApplyAuthorEditEffect,
  AuthorEditProposalTarget,
  AuthorEditUnit,
  DigestValue,
  DomainReceipt,
  EditorBaseSnapshot,
  EditorSessionBinding,
  GetEditorSessionResponse,
  GetChapterResponse,
  GetProjectResponse,
  GetManuscriptTreeResponse,
  ProjectScope,
  Release1ProtocolProfile,
} from "../../../generated/typescript/storyos-public-release-1/client.mjs";

export type InputOrigin =
  | "typing"
  | "deletion"
  | "selection_replacement"
  | "paste"
  | "cut"
  | "drop"
  | "composition_confirmation"
  | "split_block"
  | "join_blocks"
  | "move_block"
  | "retype_block"
  | "set_first_line";

export interface JournalPartition {
  journal_partition_id: string;
  project_scope: ProjectScope;
  editor_session_id: string;
  client_session_binding_ref: string;
  client_session_generation: string;
  client_contract_revision: string;
  security_policy_revision: string;
  limit_profile_revision: string;
  created_at: string;
}

interface ProposalJournalAnchor {
  manuscript_block_id: string;
  coordinate_profile: string;
  from: number;
  to: number;
  base_slice_digest: string;
}

export interface JournalIntentRecord extends Record<string, unknown> {
  completed_intent_record_id: string;
  local_intent_sequence: number;
  journal_partition_id: string;
  project_scope: ProjectScope;
  editor_session_id: string;
  limit_profile_revision: string;
  batch_policy_revision: string;
  input_origin: InputOrigin;
  chapter_object_id: string;
  base_snapshot_id: string;
  base_activity_position: string;
  target_refs: string[];
  expected_authoritative_heads: string[];
  expected_proposal_heads: string[];
  proposal_target?: AuthorEditProposalTarget;
  proposal_anchors: ProposalJournalAnchor[];
  observed_ownership_partition: string;
  author_edit_unit?: AuthorEditUnit;
  retry_source: { kind: "fresh_editor_intent" };
  editor_contract_revision: string;
  undo_group_binding: { kind: "direct_author_input"; undo_group_id: string };
  payload_chain_ref: string;
  payload_digest: DigestValue;
  projection_dependency: { snapshot_id: string; prior_sequence: number };
  /** Version 5: the record follows an unsettled group and binds the base that the group installs. */
  follows_submission_group?: { journal_submission_group_id: string };
  created_at: string;
}

interface JournalPatchReference {
  patch_id: string;
  completed_intent_record_id: string;
  local_intent_sequence: number;
  normalized_primitives?: AuthorEditUnit["normalized_primitives"];
  resulting_payload_digest: DigestValue;
}

export interface JournalPayloadChain extends Record<string, unknown> {
  payload_chain_id: string;
  journal_partition_id: string;
  checkpoint_ref: {
    chapter_object_id: string;
    materialized_payload?: string;
    materialized_payload_digest: DigestValue;
    source_snapshot_id: string;
    source_heads: string[];
    proposal_target?: AuthorEditProposalTarget;
    proposal_head_revision_ids?: string[];
  };
  ordered_patch_refs: JournalPatchReference[];
  payload_collection?: { kind: "collected"; collection_fence_id: string };
}

export interface JournalCoverage {
  local_intent_sequence: number;
  intent_record_ref: string;
  payload_digest: DigestValue;
}

export type ReconciliationEvidence =
  | { kind: "no_outcome_observed" }
  | { kind: "challenge_issued"; expires_at: string }
  | {
      kind: "admission_committed";
      command_id: string;
      author_command_admission_id: string;
      reconciliation_required: true;
    };

export interface OutcomeQueryReconciliation {
  kind: "outcome_query_unresolved";
  strongest: ReconciliationEvidence;
}

export type SubmissionSettlement =
  | (Record<string, unknown> & { kind: "unsettled" })
  | (Record<string, unknown> & {
      kind: "applied_receipt_settled";
      command_id: string;
      author_command_admission_id: string;
      receipt: DomainReceipt;
      source_draft_disposition?: unknown;
      authoritative_revision: { revision_id: string; body: string };
      authoritative_commit_id: string;
      author_action_sequence: string;
      project_activity_position: string;
      /** Not there when the base of the Session had left the Chapter before the page read the result (ADR 0160). */
      installed_base_snapshot?: EditorBaseSnapshot;
    })
  | (Record<string, unknown> & {
      kind: "zero_authority_receipt_settled";
      command_id: string;
      author_command_admission_id: string;
      receipt: DomainReceipt;
      source_draft_disposition?: unknown;
      effect: Exclude<ApplyAuthorEditEffect, { kind: "authoritative_applied" }>;
    })
  | (Record<string, unknown> & {
      kind: "outcome_query_rejected_no_admission";
      reason: "challenge_expired_unconsumed";
    })
  | (Record<string, unknown> & {
      kind: "outcome_query_requires_reconfirmation";
      command_id: string;
      author_command_admission_id: string;
      reconfirmation_reason:
        | "admission_expired"
        | "binding_changed"
        | "direct_edit_intent_unrecoverable";
    });

export interface JournalSubmissionGroup extends Record<string, unknown> {
  journal_submission_group_id: string;
  journal_partition_id: string;
  project_scope: ProjectScope;
  editor_session_id: string;
  batch_policy_revision: string;
  ordered_coverage: JournalCoverage[];
  covered_sequence_range: { first: number; last: number };
  action_class: "direct_editor_action";
  api_major: 1;
  method: "POST";
  route_template: string;
  command_schema: string;
  command_kind: "applyAuthorEdit";
  digest_profile: string;
  idempotency_key: string;
  frozen_request_body: ApplyAuthorEditRequest;
  frozen_request_digest: DigestValue;
  frozen_payload_coverage_digest: DigestValue;
  settlement: SubmissionSettlement;
  reconciliation?: OutcomeQueryReconciliation;
  payload_collection?: { kind: "collected"; collection_fence_id: string };
  frozen_at: string;
}

/**
 * The end of the prefix that left the working set (ADR 0036, ADR 0118). It names the last group of the prefix: a collected group
 * with its collection fence, or a closed group that has no collection and did not apply. The retained row of a closed
 * group is its proof.
 */
export type JournalWorkingBoundary = {
  last_sequence: number;
  completed_intent_record_id: string;
  journal_submission_group_id: string;
} & ({ collection_fence_id: string } | { closed_group: true });

export interface JournalSnapshot {
  localRecovery?: import("./local-recovery-record.ts").LocalRecoveryMaterial[];
  /** The Chapters that the Server removed, whose open Author Edit work is closed (issue 2211). */
  /** For each removed Chapter of the working records, the last sequence that its closure closed. */
  removedChapters?: Record<string, number>;
  explicitAcceptance?: { records: Record<string, unknown>[]; groups: Record<string, unknown>[] };
  workingBoundary?: JournalWorkingBoundary;
  watermark: { key: string; value: number } | undefined;
  activeBase: EditorBaseSnapshot | undefined;
  records: JournalIntentRecord[];
  payloadChains: JournalPayloadChain[];
  groups: JournalSubmissionGroup[];
  fences: unknown[];
}

export interface ValidatedJournalSnapshot extends JournalSnapshot {
  bodyBySequence: Map<number, string>;
  blocksBySequence: Map<number, EditorBaseSnapshot["materialized_revision"]["blocks"]>;
  covered: Set<number>;
}

export interface PendingEditProjection {
  requires_local_reconfirmation?: boolean;
  body: string;
  blocks: EditorBaseSnapshot["materialized_revision"]["blocks"];
  save_state: "saving" | "saved" | "needs_attention";
  unsettled_intent_count: number;
  /** If absent, the Author Edit count equals the total unsettled count. */
  author_edit_unsettled_intent_count?: number;
  /** True when an unsettled record changes the text of the Chapter, and not a candidate. */
  chapter_text_unsettled?: true;
  /** For each Proposal with an unsettled candidate record, the Revisions of it that the Journal knows. */
  unsettled_proposals?: Readonly<Record<string, ReadonlySet<string>>>;
  authoritative_revision_id: string;
  author_undo_frontier_sequence?: string;
}

/** Runs one Journal step of a submission in the order of the appends; no append runs after a `settlement` step. */
export type JournalTurn = <Result>(step: () => Promise<Result>, kind?: "send" | "settlement") => Promise<Result>;

export interface EditorWorkspace {
  database: IDBDatabase;
  partition: JournalPartition;
  session: GetEditorSessionResponse;
  cryptoImpl: Crypto;
  maxJsonStringUtf8Bytes: number;
  submitQueue?: Promise<PendingEditProjection | void>;
  /** The Chapters that the manuscript tree listed when the editor opened (issue 2211). */
  listedChapters?: ReadonlySet<string>;
}

export interface EditorReadyState extends EditorWorkspace {
  kind: "editor-ready";
  /** The projection that the open read. Only the Editor Session writing controller installs later projections. */
  readonly openedProjection: PendingEditProjection;
}

interface EditorReadOnlyState {
  kind: "editor-read-only-recovery";
  code: "local_journal_unavailable";
  error?: unknown;
}

/** Another tab of this browser edits the Project, so this tab only shows it (ADR 0166). */
interface EditorInOtherTabState { kind: "editor-in-other-tab" }

export type EditorState = EditorReadyState | EditorReadOnlyState | EditorInOtherTabState;

export interface ReplaceSelectionEdit {
  from: number;
  to: number;
  text: string;
  resultingBody: string;
  manuscript_block_id?: string;
  inputOrigin?: InputOrigin;
  undoGroupId?: string;
  createdAt?: string;
}

export interface TransportCapsule extends Record<string, unknown> {
  exact_transport_retry_capsule_id: string;
  journal_submission_group_id: string;
  project_scope: ProjectScope;
  client_session_binding_ref: string;
  client_session_generation: string;
  request_identity: {
    api_major: number;
    method: string;
    route_template: string;
    command_schema: string;
    command_kind: string;
  };
  exact_request_body_ref: string;
  canonical_command_digest: DigestValue;
  digest_profile: string;
  exact_client_controlled_headers: Record<string, string>;
  /** Only a command that an earlier page sent has it (ADR 0165). */
  challenge_expires_at?: string;
  committed_before_send_at: string;
  disposition: { kind: "available" };
}

/** The text that a page shows of its Chapter at a reopen. */
export interface ShownText {
  readonly blocks: readonly ManuscriptParagraph[];
  /** The text of each candidate with input that is only in memory, by `proposal:operation`. */
  readonly candidates: ReadonlyMap<string, string>;
  /** The reopen calls it after the commit that puts this text on the Chapter or into the recovery list. */
  readonly onPlaced?: () => void;
}

export interface OutcomeQueryAttempt extends Record<string, unknown> {
  outcome_query_attempt_id: string;
  journal_submission_group_id: string;
  exact_transport_retry_capsule_id: string;
  request_identity: {
    method: "GET" | "POST";
    route_template: string;
    request_schema: string;
    idempotency_key: string;
  };
  started_at: string;
  outcome:
    | { kind: "in_flight" }
    | {
        kind: "query_unavailable";
        observed_at: string;
        evidence: "delivery_unknown" | "safe_problem" | "invalid_envelope";
        local_response_payload_ref: string | null;
        exact_response_payload_digest: DigestValue | null;
      }
    | { kind: "response_observed"; outcome_query_observation_id: string };
}

export interface ProjectActivityEvent {
  envelope_version: 1;
  activity_profile: string;
  event_id: string;
  event_schema: string;
  event_kind: string;
  project_scope: ProjectScope;
  requester_user_id: string;
  actor: { kind: "author"; id: string };
  project_sequence: string;
  stream_sequence: string;
  agent_run_id: null;
  run_step_id: null;
  run_sequence: null;
  aggregate_ref: { kind: string; id: string };
  correlation_id: string;
  causation: { kind: "command"; id: string };
  command_id: string;
  receipt_ref: { kind: "domain_receipt"; id: string };
  occurred_at: string;
  recorded_at: string;
  payload: Record<string, unknown>;
  payload_digest: DigestValue;
  application_wire_record_ref: string;
  limit_profile_revision: string;
}

export interface ProjectActivityFrame {
  id: string;
  event: "storyos.project-activity";
  data: unknown;
}

/** The stored Activity cursor of a Project. The Server is the source of the history. */
export interface ProjectActivityIngest {
  replay_generation: string;
  processed_through_stream_sequence: string;
  /** The events after the position that wait for an earlier sequence. */
  held: ProjectActivityEvent[];
}

export interface StateDifference extends Record<string, unknown> {
  path: string;
  expected?: unknown;
  received?: unknown;
}

export interface ProtocolBlockedState {
  kind: "protocol-blocked";
  code:
    | "protocol_identity_missing"
    | "protocol_upgrade_required"
    | "protocol_capabilities_incompatible"
    | "protocol_unavailable";
  heading: string;
  message: string;
  details: StateDifference[];
}

interface ProtectedReadyState {
  kind: "protected-ready";
  profile: Release1ProtocolProfile;
}

export type ProtocolBootState = ProtocolBlockedState | ProtectedReadyState;

export interface ProjectBlockedState {
  kind: "project-blocked";
  code: "project_unavailable" | "project_url_invalid";
  heading: string;
  message: string;
  details?: StateDifference[];
}

interface EmptyProjectReadyState {
  kind: "empty-project-ready";
  profile: Release1ProtocolProfile;
  project: GetProjectResponse;
  /** The revision of the Project in the list of the open. A rename changes it. */
  revision: string;
  tree: GetManuscriptTreeResponse;
  /** The number of the read of `tree`. */
  treeSequence: number;
  /** Another tab of this browser edits the Project. */
  readOnly?: true;
}

export interface ProjectReadyState {
  kind: "project-ready";
  profile: Release1ProtocolProfile;
  project: GetProjectResponse;
  /** The revision of the Project in the list of the open. A rename changes it. */
  revision: string;
  chapter: GetChapterResponse;
  editor: EditorState;
  /**
   * The page opened for a decision with no known result, at the Chapter and the base of its Editor Session. Another tab
   * made a later Revision or set another Chapter current. The page opens again when the decision settles (#2562).
   */
  atDecision?: true;
  /** The reads of the Project that the open started early. The view takes each one one time (#1937). */
  reads?: ProjectReads;
}

export type ControlledProjectState =
  | ProtocolBlockedState
  | ProtectedReadyState
  | ProjectBlockedState
  | EmptyProjectReadyState
  | ProjectReadyState;

export interface CandidateSelectionEdit {
  kind: "candidate_selection";
  target: AuthorEditProposalTarget;
  expectedProposalHeads: string[];
  priorText: string;
  from: number;
  to: number;
  text: string;
  resultingBody: string;
  inputOrigin?: InputOrigin;
  undoGroupId?: string;
  createdAt?: string;
}

type EditInputFields = { inputOrigin?: InputOrigin; undoGroupId?: string; createdAt?: string };

/** One edit of the author. An edit without `kind` replaces a selection. */
export type JournalAuthorEdit =
  | ReplaceSelectionEdit
  | (CapturedManuscriptEdit & EditInputFields)
  | CandidateSelectionEdit;
