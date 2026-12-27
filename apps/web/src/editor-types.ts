import type { ProjectReads } from "./project-reads.ts";
import type { UnsavedTexts } from "./text-owner.ts";
import type {
  ApplyAuthorEditRequest,
  ApplyAuthorEditEffect,
  AuthorEditProposalTarget,
  AuthorEditUnit,
  DigestValue,
  EditorBaseSnapshot,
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

// The rows of the store of a page of before #2689, with the fields that a reader uses. This page writes no such row.

export interface JournalIntentRecord extends Record<string, unknown> {
  local_intent_sequence: number;
  chapter_object_id: string;
  proposal_target?: AuthorEditProposalTarget;
  author_edit_unit?: AuthorEditUnit;
  retry_source: { kind: "fresh_editor_intent" };
  payload_chain_ref: string;
}

export interface JournalPayloadChain extends Record<string, unknown> {
  payload_chain_id: string;
  checkpoint_ref: { materialized_payload?: string };
  ordered_patch_refs: { local_intent_sequence: number; normalized_primitives?: AuthorEditUnit["normalized_primitives"] }[];
}

type SubmissionSettlement =
  | { kind: "unsettled" | "applied_receipt_settled" | "outcome_query_rejected_no_admission" }
  | { kind: "zero_authority_receipt_settled"; effect: Exclude<ApplyAuthorEditEffect, { kind: "authoritative_applied" }> }
  | { kind: "outcome_query_requires_reconfirmation";
      reconfirmation_reason: "admission_expired" | "binding_changed" | "direct_edit_intent_unrecoverable" };

export interface JournalSubmissionGroup extends Record<string, unknown> {
  journal_submission_group_id: string;
  journal_partition_id: string;
  project_scope: ProjectScope;
  ordered_coverage: { local_intent_sequence: number }[];
  covered_sequence_range: { first: number; last: number };
  frozen_request_body: ApplyAuthorEditRequest;
  settlement: SubmissionSettlement;
}

export interface PendingEditProjection {
  body: string;
  blocks: EditorBaseSnapshot["materialized_revision"]["blocks"];
  save_state: "saving" | "saved" | "needs_attention";
  unsettled_intent_count: number;
  /** For each Proposal with an unsettled candidate record, the Revisions of it that the Journal knows. */
  unsettled_proposals?: Readonly<Record<string, ReadonlySet<string>>>;
  authoritative_revision_id: string;
  author_undo_frontier_sequence?: string;
}

export interface EditorWorkspace {
  database: IDBDatabase;
  partition: JournalPartition;
  session: GetEditorSessionResponse;
  cryptoImpl: Crypto;
}

export interface EditorReadyState extends EditorWorkspace {
  kind: "editor-ready";
  /** The owner of the unsaved text. The editor part of this state adopts at its start. */
  readonly texts: UnsavedTexts;
  /** The store has an Acceptance or a Rejection with no result. */
  readonly openDecision: boolean;
}

interface EditorReadOnlyState {
  kind: "editor-read-only-recovery";
  code: "local_journal_unavailable";
  error?: unknown;
}

/** Another tab of this browser edits the Project, so this tab only shows it (ADR 0166). */
interface EditorInOtherTabState { kind: "editor-in-other-tab" }

export type EditorState = EditorReadyState | EditorReadOnlyState | EditorInOtherTabState;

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
  committed_before_send_at: string;
  disposition: { kind: "available" };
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
  /** The owner of the unsaved text. With none, the store of the browser does not open. */
  texts?: UnsavedTexts | undefined;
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
}
