export const USER_A = "018f0000-0000-7001-8000-000000000001";
export const PROJECT_A = "018f0000-0000-7001-8000-000000000002";
export const CHAPTER = "018f0000-0000-7001-8000-000000000003";
export const INITIAL_REVISION = "018f0000-0000-7001-8000-000000000005";
export const OPEN_BODY = "Authoritative A";
export const AFTER_TYPE = "Authoritative A Hello";
export const AFTER_IME = "Authoritative A Hello中文";
export const AFTER_PASTE = "Authoritative A Hello中文 EN";
export const AFTER_UNSETTLED = "Authoritative A Hello中文 EN!";

export type JourneyRow = Readonly<Record<string, unknown>>;

/** The text before and the text after of each save that the Server does not have yet. */
export type UnsavedBodies = readonly { readonly before: string; readonly after: string }[];

export interface ObservedStage1Journey {
  readonly afterIme: unknown;
  readonly afterImeInput: unknown;
  readonly afterPasteInput: unknown;
  readonly afterType: unknown;
  readonly authority: {
    readonly activities: JourneyRow[];
    readonly manuscript: unknown;
  };
  readonly id: "S1-JRN-001";
  readonly input: unknown;
  readonly interrupt: { readonly unsaved: UnsavedBodies; readonly pending: unknown };
  readonly open: unknown;
  readonly recover: {
    readonly unsaved: UnsavedBodies;
    readonly pending: unknown;
    readonly saved: unknown;
  };
  readonly settle: { readonly unsaved: UnsavedBodies; readonly pending: unknown };
}

const SCOPE = { owner_user_id: USER_A, project_id: PROJECT_A };
const LIMIT_PROFILE = "storyos.foundation.absolute.v1";
const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u;

function digestValue(profile: string, value: string) {
  return { algorithm: "sha256", profile, value_hex_lowercase: value };
}

function pendingProjection(
  body: string,
  save_state: string,
  unsettled_intent_count: number,
  authoritative_revision_id: string,
) {
  return { body, save_state, unsettled_intent_count, authoritative_revision_id };
}

function slot(kind: string, sequence: number): string {
  return `${kind}-${sequence}`;
}

function appliedActivity(index: number) {
  const sequence = index + 1;
  const payload = {
    chapter_id: CHAPTER,
    authoritative_revision_id: slot("revision", sequence),
    authoritative_commit_id: slot("commit", sequence),
    author_action_sequence: String(sequence),
  };
  return {
    envelope_version: 1,
    activity_profile: "storyos.project-activity.v1",
    event_id: slot("event", sequence),
    event_schema: "storyos.event.authoritative-author-edit-applied.v1",
    event_kind: "authoritative_author_edit_applied",
    project_scope: SCOPE,
    requester_user_id: USER_A,
    actor: { kind: "author", id: USER_A },
    project_sequence: String(sequence),
    stream_sequence: String(sequence),
    agent_run_id: null,
    run_step_id: null,
    run_sequence: null,
    aggregate_ref: { kind: "chapter", id: CHAPTER },
    correlation_id: slot("correlation", sequence),
    causation: { kind: "command", id: slot("command", sequence) },
    command_id: slot("command", sequence),
    receipt_ref: { kind: "domain_receipt", id: slot("receipt", sequence) },
    occurred_at: "instant",
    recorded_at: "instant",
    payload,
    payload_digest: digestValue("storyos.event-payload.jcs.v1", slot("digest-event", sequence)),
    application_wire_record_ref: slot("event", sequence),
    limit_profile_revision: LIMIT_PROFILE,
  };
}

function isRow(value: unknown): value is JourneyRow {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function row(value: unknown, label: string): JourneyRow {
  if (!isRow(value)) throw new Error(`${label} is not an object`);
  return value;
}

function valueAt(value: unknown, key: string): unknown {
  return Reflect.get(row(value, key), key);
}

function bind(map: Map<string, string>, from: unknown, to: string): void {
  if (typeof from === "string" && from.length > 0 && !map.has(from)) map.set(from, to);
}

function rewrite(
  value: unknown,
  ids: ReadonlyMap<string, string>,
  digests: ReadonlyMap<string, string>,
): unknown {
  if (Array.isArray(value)) return value.map((item) => rewrite(item, ids, digests));
  if (isRow(value)) {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [
      key,
      rewrite(item, ids, digests),
    ]));
  }
  if (typeof value !== "string") return value;
  if (INSTANT.test(value)) return "instant";
  let next = value;
  for (const [from, to] of ids) {
    if (from !== to) next = next.split(from).join(to);
  }
  for (const [from, to] of digests) next = next.split(from).join(to);
  return next;
}

export function normalizeStage1Journey(observed: ObservedStage1Journey): unknown {
  const ids = new Map<string, string>();
  const digests = new Map<string, string>();
  observed.authority.activities.forEach((activity, index) => {
    const sequence = index + 1;
    bind(ids, valueAt(activity, "event_id"), slot("event", sequence));
    bind(ids, valueAt(activity, "command_id"), slot("command", sequence));
    bind(ids, valueAt(activity, "correlation_id"), slot("correlation", sequence));
    bind(ids, valueAt(valueAt(activity, "receipt_ref"), "id"), slot("receipt", sequence));
    bind(ids, valueAt(valueAt(activity, "payload"), "authoritative_revision_id"), slot("revision", sequence));
    bind(ids, valueAt(valueAt(activity, "payload"), "authoritative_commit_id"), slot("commit", sequence));
    bind(
      digests,
      valueAt(valueAt(activity, "payload_digest"), "value_hex_lowercase"),
      slot("digest-event", sequence),
    );
  });
  return rewrite(observed, ids, digests);
}

export function expectedStage1Journey() {
  const page = {
    alert: false,
    bootState: "project-ready",
    chapter: "Chapter A",
    heading: "Project A",
    readOnly: false,
  };
  return {
    id: "S1-JRN-001",
    open: {
      ...page,
      pending: pendingProjection(OPEN_BODY, "saved", 0, INITIAL_REVISION),
    },
    input: pendingProjection(AFTER_TYPE, "saving", 1, INITIAL_REVISION),
    afterType: pendingProjection(AFTER_TYPE, "saved", 0, "revision-1"),
    afterImeInput: pendingProjection(AFTER_IME, "saving", 1, "revision-1"),
    afterIme: pendingProjection(AFTER_IME, "saved", 0, "revision-2"),
    afterPasteInput: pendingProjection(AFTER_PASTE, "saving", 1, "revision-2"),
    settle: {
      pending: pendingProjection(AFTER_PASTE, "saved", 0, "revision-3"),
      unsaved: [],
    },
    interrupt: {
      pending: pendingProjection(AFTER_UNSETTLED, "saving", 1, "revision-3"),
      unsaved: [{ before: AFTER_PASTE, after: AFTER_UNSETTLED }],
    },
    recover: {
      pending: pendingProjection(AFTER_UNSETTLED, "saving", 1, "revision-3"),
      saved: {
        ...page,
        pending: pendingProjection(AFTER_UNSETTLED, "saved", 0, "revision-4"),
      },
      unsaved: [],
    },
    authority: {
      activities: [0, 1, 2, 3].map(appliedActivity),
      manuscript: { revision_id: "revision-4", body: AFTER_UNSETTLED },
    },
  };
}
