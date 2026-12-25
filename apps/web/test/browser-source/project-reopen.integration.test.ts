import { afterEach, beforeEach, expect, it } from "vitest";
import { userEvent } from "vitest/browser";
import agentRunFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-agent-run.json";
import assistanceFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-project-assistance.json";
import conversationFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-project-conversation.json";
import proposalFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-proposal.json";
import rejectionFixture from "../../../../generated/golden-wire/storyos-public-release-1/reject-proposal-operations.json";
import setCurrentChapterFixture from "../../../../generated/golden-wire/storyos-public-release-1/set-current-chapter.json";
import sourcesFixture from "../../../../generated/golden-wire/storyos-public-release-1/list-research-sources.json";
import skillsFixture from "../../../../generated/golden-wire/storyos-public-release-1/list-skills.json";
import statisticsFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-statistics.json";
import updateChapterFixture from "../../../../generated/golden-wire/storyos-public-release-1/update-chapter.json";
import updateProjectFixture from "../../../../generated/golden-wire/storyos-public-release-1/update-project.json";
import { digestAcceptProposal, digestRejectProposalOperations }
  from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import type { AcceptProposalRequest, GetEditorSessionResponse, RejectProposalOperationsRequest, SnapshotDescriptor }
  from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import { RELEASE_1_PROTOCOL_PROFILE } from "../../../../generated/typescript/storyos-public-release-1/release-profile.mjs";
import { loadStoryOSWebState } from "../../src/app.ts";
import { openControlledProject } from "../../src/boot.ts";
import { acceptedProjectState } from "../../src/editor-session.ts";
import type { ProjectActivityEvent } from "../../src/editor-types.ts";
import { POINTER_STAY_MS } from "../../src/chapter-copies.ts";
import type { ChallengeAdmissionTimers } from "../../src/challenge-admission-wait.ts";
import { AUTHOR_EDIT_BATCH_IDLE_MS } from "../../src/local-edit-journal.ts";
import { mountStage1View } from "../../src/stage1-view.tsx";
import { applyTrustedInput } from "../support/browser-command-client.ts";
import { beginTreeAction, nothingWaits } from "../support/inline-chapter-creation.ts";
import { focusManuscriptEnd } from "../support/manuscript-surface.ts";
import "../support/short-poll.ts";
import {
  BLOCK, CHAPTER, EDITOR_SNAPSHOT, OWNER, PROJECT, REVISION, SESSION, activityStream, chapterRevision,
  closeTrackedDatabases, createBrowserScenario, deleteJournal, jsonResponse, projectUpdatedEvent, requestResult,
  trackDatabase,
} from "./scenario.ts";

// A Project opens, and opens again after a command, with fewer requests in series (#1875).
const P = `/api/v1/projects/${PROJECT}`;
const CHAPTER_B = setCurrentChapterFixture.project.open.current_chapter_id;
const REVISION_B = "018f0000-0000-7001-8000-000000000805";
// The Block of Chapter B. Each Block has its own identity on the Server.
const BLOCK_B = "018f0000-0000-7001-8000-0000000008f8";
const SWITCH_SNAPSHOT = "018f0000-0000-7001-8000-000000000831";
// The Snapshots of the second to the fifth applied switch: each applied command of the Server settles a new Snapshot.
const LATER_SWITCH_SNAPSHOTS = ["018f0000-0000-7001-8000-0000000008f1", "018f0000-0000-7001-8000-0000000008f2",
  "018f0000-0000-7001-8000-0000000008f9", "018f0000-0000-7001-8000-0000000008fa"];
// The Snapshot of a switch in another tab.
const ELSEWHERE_SWITCH_SNAPSHOT = "018f0000-0000-7001-8000-000000000840";
const ACCEPTANCE_SNAPSHOT = "018f0000-0000-7001-8000-000000000834";
// The Editor Session that a reload creates when the stored Editor Session has an earlier base (ADR 0107).
const LATER_SESSION = "018f0000-0000-7001-8000-000000000841";
const ACCEPTED_REVISION = "018f0000-0000-7001-8000-000000000806";
const ACCEPTANCE_COMMIT = "018f0000-0000-7001-8000-000000000835";
// The Chapter A revision and the Snapshot of an edit in another tab, which writes the candidate text by hand.
const EDITED_REVISION = "018f0000-0000-7001-8000-000000000807";
const EDIT_SNAPSHOT = "018f0000-0000-7001-8000-000000000836";
const CHAPTER_B_BODY = "Text of Chapter B";
const CHAPTER_C = "018f0000-0000-7001-8000-000000000816";
const EARLIER_REVISION_B = "018f0000-0000-7001-8000-000000000817";
// The SHA-256 digest of CHAPTER_B_BODY.
const CHAPTER_B_BODY_DIGEST = "d845fc2318f60d01dc1be9c5076aa60b964a0a43ade6d5c017a6134f1813c564";
// The SHA-256 of the candidate text of the Proposal, which an applied Acceptance makes the body of Chapter A.
const ACCEPTED_BODY_DIGEST = "c4cd3b16acbe6d2358948ccb2004fc1eec27d078096d06fed3fbaa9c16fa22e6";
/** The SHA-256 of the body of Chapter A with `ownParagraphs`, before and after the Acceptance. */
const OWN_PARAGRAPHS_DIGESTS = { open: "ba552712b3a3551ada4f996aa819c27271ee3f713b382fb1e7350f4b3500bc78",
  accepted: "34ea518e507d60d5d4d3031a1346992952f523996dce3d690947d3dc97e05147" };
const PROTOCOL = "GET /api/v1/protocol";
const LIST = "GET /api/v1/projects";
const PROJECT_READ = `GET ${P}`;
const chapterRead = (chapterId: string) => `GET ${P}/chapters/${chapterId}`;
const SESSION_READ = `GET ${P}/editor-sessions/${SESSION}`;
const SESSION_CREATE = `POST ${P}/editor-sessions`;
const CHALLENGE = `POST ${P}/anti-forgery-challenges`;
const TREE = `GET ${P}/manuscript/tree`;
const STATISTICS = `GET ${P}/manuscript/statistics`;
const ACTIVITY_READ = `GET ${P}/activity`;
const SWITCH = `PUT ${P}/current-chapter`;
const AUTHOR_EDITS = `POST ${P}/manuscript/author-edits`;
const authorEditOutcomeRead = (idempotencyKey: string) => `GET ${P}/manuscript/author-edit-outcomes/${idempotencyKey}`;
const PROPOSAL = { ...proposalFixture.proposal, chapter_id: CHAPTER, manuscript_block_id: BLOCK,
  base_authoritative_revision_id: REVISION, operations: proposalFixture.proposal.operations
    .map((operation) => ({ ...operation, manuscript_block_id: BLOCK })) };
const PROPOSAL_READ = `GET ${P}/proposals/${PROPOSAL.proposal_id}`;
// A second open Proposal of Chapter A.
const OTHER = { ...PROPOSAL, proposal_id: "018f0000-0000-7001-8000-000000000894",
  revision_id: "018f0000-0000-7001-8000-000000000895", operations: PROPOSAL.operations
    .map((operation) => ({ ...operation, operation_id: "018f0000-0000-7001-8000-000000000896" })) };
const OTHER_READ = `GET ${P}/proposals/${OTHER.proposal_id}`;
// A third open Proposal of Chapter A, with `another`. With `runSource`, `PROPOSAL` comes from the Conversation Run.
const ANOTHER = { ...PROPOSAL, proposal_id: "018f0000-0000-7001-8000-0000000008a4",
  revision_id: "018f0000-0000-7001-8000-0000000008a5", operations: PROPOSAL.operations
    .map((operation) => ({ ...operation, operation_id: "018f0000-0000-7001-8000-0000000008a6" })) };
const ANOTHER_READ = `GET ${P}/proposals/${ANOTHER.proposal_id}`;
// An open Proposal of Chapter B, which is a second location of the Run result with `locationB`.
const PROPOSAL_B = { ...PROPOSAL, proposal_id: "018f0000-0000-7001-8000-0000000008f3", chapter_id: CHAPTER_B,
  revision_id: "018f0000-0000-7001-8000-0000000008f4", base_authoritative_revision_id: REVISION_B,
  manuscript_block_id: BLOCK_B, operations: PROPOSAL.operations.map((operation) => ({ ...operation,
    operation_id: "018f0000-0000-7001-8000-0000000008f5", manuscript_block_id: BLOCK_B })) };
const PROPOSAL_B_READ = `GET ${P}/proposals/${PROPOSAL_B.proposal_id}`;
// The Proposal after another tab edited its candidate text: a new Proposal revision.
const REVISED_TEXT = "Keep the narrator voice close in this passage.";
const REVISED_PROPOSAL = { ...PROPOSAL, revision_id: "018f0000-0000-7001-8000-000000000898", candidate_text: REVISED_TEXT,
  operations: PROPOSAL.operations.map((operation) => ({ ...operation, candidate_text: REVISED_TEXT })) };
const RENAME = `PATCH ${P}/chapters/${CHAPTER}`;
const PROJECT_RENAME = `PATCH ${P}`;
const snapshotRead = (snapshotId: string) => `GET ${P}/snapshots/${snapshotId}`;
const openProposalsRead = (chapterId: string) => `GET ${P}/chapters/${chapterId}/open-proposals`;
const ASSISTANCE = `GET ${P}/assistance`;
const SKILLS = `GET ${P}/skills`;
const PANEL_READS = [TREE, `GET ${P}/activity`, STATISTICS, ASSISTANCE, SKILLS];
const UNAVAILABLE_SENTENCE = "写作助手当前不可用。你仍可以直接写作。";
const CONVERSATION = "018f0000-0000-7001-8000-000000000891";
const RUN = "018f0000-0000-7001-8000-000000000892";
const CONVERSATION_READ = `GET ${P}/conversations/${CONVERSATION}`;
const RUN_READ = `GET ${P}/agent-runs/${RUN}`;
const SOURCES_READ = `GET ${P}/agent-runs/${RUN}/research-sources`;
/** The reads of the Project that an open starts with the Chapter read (#1937). The first open of a page also reads
 * for the assistant panel. */
const PROJECT_READS = [TREE, STATISTICS];
/** The character count of each Chapter in the statistics of the fake. */
const CHAPTER_COUNTS: Record<string, string> = { [CHAPTER]: "5", [CHAPTER_B]: "17" };
/** The reads of the open of Chapter A and of its panels. */
const OPEN_READS = [PROTOCOL, LIST, PROJECT_READ, chapterRead(CHAPTER), openProposalsRead(CHAPTER), ...PANEL_READS];
const ACCEPTANCE = `POST ${P}/proposals/${PROPOSAL.proposal_id}/acceptances`;
const REJECTION = `POST ${P}/proposals/${PROPOSAL.proposal_id}/rejections`;

/** The command of each route template that a Challenge names. */
const CHALLENGE_ROUTES: Record<string, string> = {
  "POST /api/v1/projects/{project_id}/editor-sessions": SESSION_CREATE,
  "PUT /api/v1/projects/{project_id}/current-chapter": SWITCH,
  "POST /api/v1/projects/{project_id}/manuscript/author-edits": AUTHOR_EDITS,
  "POST /api/v1/projects/{project_id}/proposals/{proposal_id}/acceptances": ACCEPTANCE,
  "POST /api/v1/projects/{project_id}/proposals/{proposal_id}/rejections": REJECTION,
  "PATCH /api/v1/projects/{project_id}/chapters/{chapter_id}": RENAME,
  "PATCH /api/v1/projects/{project_id}": PROJECT_RENAME,
};

/**
 * A fake Server of one Project with Chapters A (current) and B. It serves only the `reads` and the `commands` of the
 * test (the creation of an Editor Session too), and a Challenge for one of these commands. It records each other
 * request and throws. It records the start and the end of each request, and each response body that the client read.
 * A switch and an applied Acceptance settle a new Snapshot, which the Editor Session base, the Chapter read, and the
 * tree name. `acceptance` gives the effect of an Acceptance. `switchAfterAcceptance` makes another tab switch to
 * Chapter B after the Acceptance settles. As on the Server, that switch moves only the base of the Editor Session of
 * the other tab: the read of the Editor Session of this page keeps its base, and a new creation has the base of the
 * switch. A Rejection removes the suggestion from the open suggestions. `assistant` gives the availability of
 * the assistance read and serves the Skills; with no `assistant`, the assistant is unavailable, and the Skills read
 * answers a 503 problem. A failed assistance read goes again, so only a test about it fails it. `holdAfter` holds
 * the next request of each given name after the trigger request ends, until `release`. After
 * `answerBeforeHold(names)`, a held request of these names has the answer of the Server at its start. `holdEach` holds
 * each request until `release`. `unavailable` answers the given requests with a 503 problem. `lost` applies the given
 * requests and then loses their response. When `unavailable` has the Author Edit command, the outcome read of each
 * Author Edit that went out also answers a 503 problem, so the input has no known result. After `applyLate`, a `late`
 * Acceptance that came applies at the first Proposal read after the next Chapter A read and Editor Session read. `rejection` gives the effect of a Rejection. Before a `conflicted` Rejection,
 * another tab changes the text of Chapter A, and the Operation stays pending. Before a `refused` Rejection, another tab
 * applies the Operation. `decideElsewhere` is a change of the Proposal in another tab: a new Proposal revision, or a
 * rejection of its Operation. As on the Server (`reject_proposal_operations.rs`), a Rejection of an earlier Proposal
 * revision gets `refused stale_proposal_revision`, and a Rejection of an Operation that is not pending gets `refused
 * operation_not_pending`; these refusals change nothing. `other` adds a second open Proposal. Each created Editor
 * Session is an open Session that can write (ADR 0107). A rename of Chapter A changes its title in the tree and advances
 * the tree revision. A rename of the Project changes its title, advances its revision, and records the expected
 * revision. `renameElsewhere` is a rename of the Project in another tab, and `announce` gives its Activity event.
 * `switchElsewhere` is a switch to Chapter A in another tab, so the Session base follows the switch. `failNext(names)`
 * answers the next request of each given name with a 503 problem. `releaseOnly(names)` releases only the held requests of the given names. `requestsEnded(count)` resolves when
 * `count` requests started and no request is in flight. With `proposalResult`,
 * the Run of the Conversation has a Proposal result with a change in Chapter A. With `locationB`, it also has a
 * Proposal result with a change in Chapter B, which the open suggestions of Chapter B list. With `third`, the Project also has
 * Chapter C. After `earlierChapterB(true)`, a Chapter B read gives the text of an earlier Revision. With
 * `responseState`, an applied Acceptance gives the Editor Session state of this page in its response; with
 * `"other_session"`, the state of another Editor Session; with `"earlier_base"`, the base of this page before the
 * Acceptance; with `"earlier_snapshot"`, the new base with the Snapshot identity of the earlier base; with
 * `"other_chapter"`, a Project whose Current Chapter is Chapter B; with `"other_project"`, another Project.
 */
function fakeServer({ reads, commands = [], proposals = false, acceptance = "refused", switchAfterAcceptance = false,
  assistant, unavailable = [], lost = [], rejection = "resolved", other = false, proposalResult = false, locationB = false,
  third = false, sessions = [SESSION], statistics = false, responseState = false, another = false, runSource = false,
  ownParagraphs = false }: {
  reads: string[]; commands?: string[]; proposals?: boolean;
  /** An applied Acceptance has the Editor Session state of this page in its response (ADR 0106). */
  responseState?: boolean | "other_session" | "earlier_base" | "earlier_snapshot" | "other_chapter" | "other_project";
  acceptance?: "refused" | "applied" | "late"; switchAfterAcceptance?: boolean;
  /** The Editor Session of each creation, in order. A creation after the last one gets the last one. */
  sessions?: string[];
  /** The statistics read gives the counts of the Current Chapter at the time of the read. */
  statistics?: boolean;
  assistant?: "available" | "unavailable"; unavailable?: string[]; lost?: string[];
  rejection?: "resolved" | "conflicted" | "refused"; other?: boolean; proposalResult?: boolean; locationB?: boolean;
  third?: boolean; another?: boolean; runSource?: boolean;
  /** `other` and `another` each have their own paragraph of Chapter A, and its last paragraph has no Proposal. */
  ownParagraphs?: boolean;
}) {
  const scenario = createBrowserScenario();
  const scope = scenario.project.project_scope;
  const state = { current: CHAPTER, snapshot: { id: EDITOR_SNAPSHOT, position: "0" }, accepted: false,
    rejected: false, revised: false, edited: false, switches: 0, title: "Chapter A", treeRevision: 3,
    projectTitle: "Project A", projectRevision: 1, projectRenames: [] as string[],
    late: undefined as { chapter: boolean; session: boolean } | undefined, lateSent: false, earlierB: false,
    storedBase: undefined as GetEditorSessionResponse | undefined,
    events: [] as Promise<ProjectActivityEvent>[] };
  const project = () => ({ ...scenario.project.project, title: state.projectTitle, open: open() });
  const textA = () => state.accepted ? chapterRevision(ACCEPTED_REVISION, PROPOSAL.candidate_text)
    : state.edited ? chapterRevision(EDITED_REVISION, PROPOSAL.candidate_text) : chapterRevision(REVISION, "Base");
  const later = ["d1", "d2", "d3"].map((end) => ({ block_kind: "paragraph" as const, text: `Paragraph ${end}`,
    manuscript_block_id: `018f0000-0000-7001-8000-0000000008${end}` }));
  const revisionA = () => {
    const revision = textA();
    if (!ownParagraphs) return revision;
    const blocks = [...revision.blocks, ...later];
    return { ...revision, blocks, body: blocks.map(({ text }) => text).join("\n") };
  };
  const at = (proposal: typeof OTHER, index: number) => !ownParagraphs ? proposal : { ...proposal,
    manuscript_block_id: later[index]!.manuscript_block_id, operations: proposal.operations.map((operation) =>
      ({ ...operation, manuscript_block_id: later[index]!.manuscript_block_id, base_text: later[index]!.text })) };
  const log = { started: [] as string[], unexpected: [] as string[], active: new Map<string, number>(),
    events: [] as string[], consumed: [] as string[], rejectedRevisions: [] as string[] };
  let armed: { trigger: string; names: string[] } | undefined;
  let holding = new Set<string>();
  let holdEach = false;
  let answerFirst = new Set<string>();
  const failing = new Set<string>();
  const held: { name: string; resolve: () => void }[] = [];
  // Each wait for the end of the requests up to a count.
  const endWaits: { count: number; resolve: () => void }[] = [];
  const resolveEndWaits = () => {
    if ([...log.active.values()].some((count) => count > 0)) return;
    for (const wait of endWaits.filter(({ count }) => log.started.length >= count)) {
      endWaits.splice(endWaits.indexOf(wait), 1);
      wait.resolve();
    }
  };
  // The Idempotency-Key of each Author Edit that went out.
  const authorEditKeys: string[] = [];
  let creations = 0;
  const open = () => ({ kind: "current_chapter" as const, current_chapter_id: state.current });
  const current = () => ({ ...state.revised ? REVISED_PROPOSAL : PROPOSAL,
    ...runSource ? { source: { ...PROPOSAL.source, run_id: RUN } } : {} });
  const session = (): GetEditorSessionResponse => {
    const base = state.current === CHAPTER ? { ...scenario.session.base_snapshot,
      authoritative_head_revision_id: revisionA().revision_id, materialized_revision: revisionA(),
      materialized_payload_digest: { ...scenario.session.base_snapshot.materialized_payload_digest,
        value_hex_lowercase: ownParagraphs ? OWN_PARAGRAPHS_DIGESTS[state.accepted ? "accepted" : "open"]
          : state.accepted || state.edited ? ACCEPTED_BODY_DIGEST
          : scenario.session.base_snapshot.materialized_payload_digest.value_hex_lowercase } }
      : { ...scenario.session.base_snapshot,
      chapter_id: CHAPTER_B, authoritative_head_revision_id: REVISION_B, target_refs: [`manuscript:${CHAPTER_B}`],
      materialized_revision: chapterRevision(REVISION_B, CHAPTER_B_BODY, BLOCK_B),
      materialized_payload_digest: { ...scenario.session.base_snapshot.materialized_payload_digest,
        value_hex_lowercase: CHAPTER_B_BODY_DIGEST } };
    return { ...scenario.session, schema_id: "storyos.query.editor-session.response.v2",
      base_snapshot: { ...base, snapshot_id: state.snapshot.id, project_activity_position: state.snapshot.position } };
  };
  const chapter = (chapterId: string) => chapterId === CHAPTER
    ? { ...scenario.chapter, project_activity_position: state.snapshot.position,
      chapter: { ...scenario.chapter.chapter, current_revision: revisionA() } }
    : { ...scenario.chapter, project_activity_position: state.snapshot.position,
      chapter: { chapter_id: CHAPTER_B, title: "Chapter B", current_revision: chapterRevision(REVISION_B, CHAPTER_B_BODY, BLOCK_B) } };
  const canonical = (): SnapshotDescriptor => ({ snapshot_id: state.snapshot.id, project_scope: scope,
    snapshot_kind: "canonical", project_activity_position: state.snapshot.position, source_watermarks: {},
    projection_generations: {}, redaction_profile: "storyos.author.v1", schema_profile: "storyos.public.release.1",
    replay_generation: "2", created_at: "2026-08-20T04:00:00.000Z", expires_at: null });
  const settle = (snapshotId: string) => {
    state.snapshot = { id: snapshotId, position: String(Number(state.snapshot.position) + 1) };
  };
  const answer = async (name: string, init: RequestInit | undefined): Promise<Response> => {
    const outcomeRead = unavailable.includes(AUTHOR_EDITS)
      && authorEditKeys.some((key) => name === authorEditOutcomeRead(key));
    if (name !== CHALLENGE && !reads.includes(name) && !commands.includes(name) && !outcomeRead) {
      log.unexpected.push(name);
      throw new Error(`unexpected request: ${name}`);
    }
    if (name === AUTHOR_EDITS) authorEditKeys.push(new Headers(init?.headers).get("idempotency-key") ?? "");
    if (unavailable.includes(name) || outcomeRead || failing.delete(name)) {
      // The problem of a Server whose Project store is unavailable (`project_reader` of `storyos-server`).
      return jsonResponse({ schema_id: "storyos.problem.v1", code: "project_store_unavailable",
        message: "The Project store is unavailable." }, 503);
    }
    if (name === PROTOCOL) return jsonResponse(RELEASE_1_PROTOCOL_PROFILE);
    if (name === LIST) {
      return jsonResponse({ schema_id: "storyos.query.project-list.response.v1",
        correlation_id: "018f0000-0000-7001-8000-000000000013", owner_user_id: OWNER,
        projects: [{ project_scope: scope, title: state.projectTitle,
          revision: String(state.projectRevision), open: open() }] });
    }
    if (name === PROJECT_READ) {
      return jsonResponse({ ...scenario.project, project: project(), revision: String(state.projectRevision) });
    }
    if (name === chapterRead(CHAPTER)) {
      if (state.late !== undefined) state.late.chapter = true;
      return jsonResponse(chapter(CHAPTER));
    }
    if (name === chapterRead(CHAPTER_B) && state.earlierB) {
      return jsonResponse({ ...chapter(CHAPTER_B), chapter: { chapter_id: CHAPTER_B, title: "Chapter B",
        current_revision: chapterRevision(EARLIER_REVISION_B, "Earlier text of Chapter B", BLOCK_B) } });
    }
    if (name === chapterRead(CHAPTER_B)) return jsonResponse(chapter(CHAPTER_B));
    if (name === chapterRead(CHAPTER_C)) {
      return jsonResponse({ ...scenario.chapter, project_activity_position: state.snapshot.position, chapter: {
        chapter_id: CHAPTER_C, title: "Chapter C", current_revision: chapterRevision(ACCEPTED_REVISION, "Gamma") } });
    }
    if (name === CHALLENGE) {
      const route = JSON.parse(String(init?.body)) as { method?: string; route_template?: string };
      const command = CHALLENGE_ROUTES[`${route.method} ${route.route_template}`];
      if (command === undefined || !commands.includes(command)) {
        log.unexpected.push(`${name} for ${route.method} ${route.route_template}`);
        throw new Error(`unexpected Challenge: ${route.method} ${route.route_template}`);
      }
      return jsonResponse({ nonce: "a".repeat(64), expires_at: new Date(Date.now() + 60_000).toISOString(),
        limit_profile_revision: scenario.profile.limit_profile_revision });
    }
    if (name === SESSION_CREATE) {
      // After the switch of another tab, a creation gives a new Editor Session with the base of that switch.
      const created = sessions[Math.min(creations, sessions.length - 1)]!;
      creations += 1;
      return jsonResponse({ ...session(), schema_id: scenario.session.schema_id, editor_session:
        { ...scenario.session.editor_session, editor_session_id: state.storedBase ? LATER_SESSION : created } });
    }
    if (name === SESSION_READ) {
      if (state.late !== undefined) state.late.session = true;
      return jsonResponse(state.storedBase ?? session());
    }
    if (name === TREE) {
      return jsonResponse({ schema_id: "storyos.query.manuscript-tree.response.v1",
        correlation_id: "018f0000-0000-7001-8000-000000000014", project_scope: scope,
        tree_revision: String(state.treeRevision),
        snapshot: canonical(), volumes: [{ volume_id: "018f0000-0000-7001-8000-000000000815", title: "Volume A",
          order: "1", chapters: [{ chapter_id: CHAPTER, title: state.title, order: "1" },
            { chapter_id: CHAPTER_B, title: "Chapter B", order: "2" },
            ...(third ? [{ chapter_id: CHAPTER_C, title: "Chapter C", order: "3" }] : [])] }] });
    }
    if (name === snapshotRead(state.snapshot.id)) {
      return jsonResponse({ schema_id: "storyos.query.snapshot.response.v1",
        correlation_id: "018f0000-0000-7001-8000-000000000015", project_scope: scope, snapshot: canonical() });
    }
    if (name === `GET ${P}/activity`) return activityStream(await Promise.all(state.events), init);
    if (name === ASSISTANCE) {
      return jsonResponse({ ...assistanceFixture, project_scope: scope,
        assistance: { ...assistanceFixture.assistance, availability: assistant ?? "unavailable" } });
    }
    if (name === SKILLS && assistant !== undefined) return jsonResponse({ ...skillsFixture, project_scope: scope });
    if (name === CONVERSATION_READ) {
      return jsonResponse({ ...conversationFixture, project_scope: scope, conversation_id: CONVERSATION,
        runs: [{ ...conversationFixture.runs[0], run_id: RUN, chapter_id: CHAPTER }] });
    }
    if (name === SOURCES_READ) {
      return jsonResponse({ ...sourcesFixture, project_scope: scope, run_id: RUN, snapshots: [], gaps: [],
        unknown_calls: [] });
    }
    if (name === RUN_READ) {
      return jsonResponse({ ...agentRunFixture, project_scope: scope, run_id: RUN, conversation_id: CONVERSATION,
        status: "completed", results: proposalResult ? [{ kind: "proposal", decision_id: PROPOSAL.source.decision_id,
          proposal_id: PROPOSAL.proposal_id, locations: [{ chapter_id: CHAPTER, manuscript_block_id: BLOCK,
            base_authoritative_revision_id: REVISION, candidate_text: PROPOSAL.candidate_text,
            explanation: "Keep the narrator voice.", current: null, outcome: { kind: "opened",
              proposal_id: PROPOSAL.proposal_id, operation_id: PROPOSAL.operations[0]!.operation_id,
              revision_id: PROPOSAL.revision_id, validation_receipt_id: "018f0000-0000-7001-8000-000000000897" } }] },
        ...(locationB ? [{ kind: "proposal", decision_id: PROPOSAL_B.source.decision_id,
          proposal_id: PROPOSAL_B.proposal_id, locations: [{ chapter_id: CHAPTER_B, manuscript_block_id: BLOCK_B,
            base_authoritative_revision_id: REVISION_B, candidate_text: PROPOSAL_B.candidate_text,
            explanation: "Keep the narrator voice.", current: null, outcome: { kind: "opened",
              proposal_id: PROPOSAL_B.proposal_id, operation_id: PROPOSAL_B.operations[0]!.operation_id,
              revision_id: PROPOSAL_B.revision_id, validation_receipt_id: "018f0000-0000-7001-8000-0000000008f6" } }] }]
          : [])]
          : [], decision: { kind: "advisory", decision_id: "018f0000-0000-7001-8000-000000000893",
          selected: true, text: "Keep the voice of Chapter A.", continuation: { kind: "absent" } } });
    }
    if (name === STATISTICS && statistics) {
      const count = CHAPTER_COUNTS[state.current]!;
      return jsonResponse({ ...statisticsFixture, project_scope: scope,
        current_chapter: { chapter_id: state.current, character_count: count, word_count: "1" } });
    }
    // A test that is not about these panels shows that their read is unavailable.
    if ([STATISTICS, SKILLS].includes(name)) {
      return jsonResponse({ schema_id: "storyos.problem.v1", code: "service_unavailable", message: "Unavailable." }, 503);
    }
    if (locationB && name === openProposalsRead(CHAPTER_B)) {
      return jsonResponse({ schema_id: "storyos.query.chapter-open-proposals.response.v1",
        correlation_id: "018f0000-0000-7001-8000-0000000008f7", project_scope: scope, chapter_id: CHAPTER_B,
        completeness: "complete", proposals: [PROPOSAL_B].map(({ proposal_id, revision_id, kind, source }) =>
          ({ proposal_id, revision_id, kind, source })) });
    }
    if (locationB && name === PROPOSAL_B_READ) {
      return jsonResponse({ ...proposalFixture, project_scope: scope, proposal: PROPOSAL_B });
    }
    if (name === `GET ${P}/chapters/${state.current}/open-proposals`) {
      return jsonResponse({ schema_id: "storyos.query.chapter-open-proposals.response.v1",
        correlation_id: "018f0000-0000-7001-8000-000000000c71", project_scope: scope, chapter_id: state.current,
        completeness: "complete", proposals: [...(proposals && !state.accepted && !state.rejected ? [current()] : []),
          ...(other ? [OTHER] : []), ...(another ? [ANOTHER] : [])].map(({ proposal_id, revision_id, kind,
          source }) => ({ proposal_id, revision_id, kind, source })) });
    }
    // Chapters B and C have no open suggestion.
    const listed = [CHAPTER_B, CHAPTER_C].find((id) => name === openProposalsRead(id));
    if (listed !== undefined) {
      return jsonResponse({ schema_id: "storyos.query.chapter-open-proposals.response.v1",
        correlation_id: "018f0000-0000-7001-8000-000000000c72", project_scope: scope, chapter_id: listed,
        completeness: "complete", proposals: [] });
    }
    if (name === PROPOSAL_READ && state.late?.chapter === true && state.late.session) {
      state.late = undefined;
      state.accepted = true;
      settle(ACCEPTANCE_SNAPSHOT);
    }
    if (name === OTHER_READ) return jsonResponse({ ...proposalFixture, project_scope: scope, proposal: at(OTHER, 0) });
    if (name === ANOTHER_READ) return jsonResponse({ ...proposalFixture, project_scope: scope, proposal: at(ANOTHER, 1) });
    if (name === RENAME) {
      state.title = (JSON.parse(String(init?.body)) as { update_chapter_input: { title: string } })
        .update_chapter_input.title;
      state.treeRevision += 1;
      return jsonResponse({ ...updateChapterFixture, project_scope: scope, project: project(),
        effect: { ...updateChapterFixture.effect, chapter_id: CHAPTER, title: state.title, order: "1",
          tree_revision: String(state.treeRevision) },
        receipt: { ...updateChapterFixture.receipt, project_scope: scope } });
    }
    if (name === PROPOSAL_READ) {
      // As on the Server, a decided Operation has a resolved reservation.
      const resolution = state.accepted ? "applied" : state.rejected ? "rejected" : undefined;
      return jsonResponse({ ...proposalFixture, project_scope: scope, proposal: resolution === undefined ? current()
        : { ...current(), operation_resolution: resolution, reservation_state: "resolved", operations: current()
          .operations.map((operation) => ({ ...operation, resolution, reservation_state: "resolved" })) } });
    }
    if (name === PROJECT_RENAME) {
      const input = (JSON.parse(String(init?.body)) as {
        update_project_input: { title: string; expected_project_revision: string } }).update_project_input;
      state.projectRenames.push(input.expected_project_revision);
      state.projectTitle = input.title;
      state.projectRevision += 1;
      return jsonResponse({ ...updateProjectFixture, project_scope: scope, project: project(),
        effect: { ...updateProjectFixture.effect, title: state.projectTitle, revision: String(state.projectRevision) },
        receipt: { ...updateProjectFixture.receipt, project_scope: scope } });
    }
    if (name === SWITCH) {
      const input = (JSON.parse(String(init?.body)) as { set_current_chapter_input: { chapter_id: string;
        expected_target_revision_id: string } }).set_current_chapter_input;
      const target = input.chapter_id;
      // As on the Server (`set_current_chapter.rs`), the Receipt names the head of the target Chapter of the request.
      const heads = { expected_heads: [input.expected_target_revision_id], prior_heads: [input.expected_target_revision_id],
        resulting_heads: [input.expected_target_revision_id] };
      // A switch to the Current Chapter has no effect and settles nothing.
      if (target === state.current) {
        return jsonResponse({ ...setCurrentChapterFixture, project: project(),
          effect: { kind: "no_effect", reason: "already_current" },
          receipt: { ...setCurrentChapterFixture.receipt, result: "no_effect", ...heads } });
      }
      state.current = target;
      // Each applied switch settles a new Snapshot.
      const switchSnapshot = [SWITCH_SNAPSHOT, ...LATER_SWITCH_SNAPSHOTS][state.switches++]!;
      settle(switchSnapshot);
      return jsonResponse({ ...setCurrentChapterFixture, project: project(),
        effect: { ...setCurrentChapterFixture.effect, base_snapshot_id: switchSnapshot,
          current_chapter_id: state.current, project_activity_position: state.snapshot.position },
        receipt: { ...setCurrentChapterFixture.receipt, ...heads } });
    }
    if (name === ACCEPTANCE) {
      // A refused Acceptance changes no head, so the Server keeps its Snapshot. An applied one settles a Snapshot.
      const request = JSON.parse(String(init?.body)) as AcceptProposalRequest;
      const input = request.accept_proposal_input;
      if (acceptance === "late") state.lateSent = true;
      const applied = acceptance === "applied";
      const earlierBase = session().base_snapshot;
      if (applied) {
        state.accepted = true;
        settle(ACCEPTANCE_SNAPSHOT);
      }
      const settled = project();
      if (switchAfterAcceptance) {
        // Another tab switches to Chapter B. As on the Server, the switch moves only the base of the Editor Session
        // of the other tab, so the Editor Session of this page keeps its base on Chapter A.
        state.storedBase = session();
        state.current = CHAPTER_B;
        settle(ELSEWHERE_SWITCH_SNAPSHOT);
      }
      const withState = applied && responseState && !switchAfterAcceptance;
      return jsonResponse({ schema_id: `storyos.command.accept-proposal.response.v${withState ? 2 : 1}`,
        ...(withState ? { editor_session_state: {
          editor_session: responseState === "other_session"
            ? { ...session().editor_session, editor_session_id: LATER_SESSION } : session().editor_session,
          base_snapshot: responseState === "earlier_base" ? earlierBase
            : responseState === "earlier_snapshot" ? { ...session().base_snapshot, snapshot_id: earlierBase.snapshot_id }
              : session().base_snapshot } } : {}),
        correlation_id: input.correlation_id, project_scope: scope, command_id: "018f0000-0000-7001-8000-000000000e05",
        author_command_admission_id: "018f0000-0000-7001-8000-000000000e06",
        receipt: { receipt_id: "018f0000-0000-7001-8000-000000000e07", project_scope: scope,
          command_digest: await digestAcceptProposal(request, crypto),
          idempotency_key: new Headers(init?.headers).get("idempotency-key") ?? "",
          author_command_admission_id: "018f0000-0000-7001-8000-000000000e06", proposal_id: PROPOSAL.proposal_id,
          proposal_revision_id: input.proposal_revision_id, validation_receipt_id: input.validation_receipt_id,
          selected_operation_ids: input.selected_operation_ids,
          prior_authoritative_revision_ids: [input.expected_authoritative_revision_id],
          resulting_authoritative_revision_ids: [applied ? ACCEPTED_REVISION : input.expected_authoritative_revision_id],
          authoritative_commit_ids: applied ? [ACCEPTANCE_COMMIT] : [], condition_refs: [],
          result: applied ? "applied" : "refused", created_at: "2026-10-18T08:00:00.000Z" },
        project: responseState === "other_chapter"
          ? { ...settled, open: { kind: "current_chapter", current_chapter_id: CHAPTER_B } }
          : responseState === "other_project" ? { ...settled, project_id: LATER_SESSION } : settled,
        effect: applied ? { kind: "applied", author_action_sequence: "1", authoritative_commit_id: ACCEPTANCE_COMMIT,
          authoritative_revision: revisionA(), project_activity_position: state.snapshot.position,
          target_resolution: "exact_base" } : { kind: "refused", reason: "not_eligible" } });
    }
    const request = JSON.parse(String(init?.body)) as RejectProposalOperationsRequest;
    const input = request.reject_proposal_operations_input;
    log.rejectedRevisions.push(input.proposal_revision_id);
    const refusal = input.proposal_revision_id !== current().revision_id ? "stale_proposal_revision"
      : state.accepted || state.rejected ? "operation_not_pending" : undefined;
    if (refusal !== undefined) {
      // A refused Rejection changes nothing.
    } else if (rejection === "conflicted") {
      // Another tab changed the Chapter text. The Operation stays pending, so the Server finds a changed Chapter Head.
      state.edited = true;
      settle(EDIT_SNAPSHOT);
    } else if (rejection === "refused") {
      // Another tab applied the Operation, so the Server refuses: the Operation is not pending.
      state.accepted = true;
      settle(ACCEPTANCE_SNAPSHOT);
    } else {
      state.rejected = true;
    }
    return jsonResponse({ ...rejectionFixture, correlation_id: input.correlation_id, project_scope: scope,
      project: project(),
      effect: refusal !== undefined ? { kind: "refused", reason: refusal }
        : rejection === "conflicted" ? { kind: "conflicted", reason: "changed_head" }
        : rejection === "refused" ? { kind: "refused", reason: "operation_not_pending" }
        : { ...rejectionFixture.effect, operation_ids: input.selected_pending_operation_ids },
      receipt: { ...rejectionFixture.receipt, project_scope: scope,
        command_digest: await digestRejectProposalOperations(request, crypto),
        idempotency_key: new Headers(init?.headers).get("idempotency-key") ?? "", proposal_id: PROPOSAL.proposal_id,
        proposal_revision_id: input.proposal_revision_id,
        selected_pending_operation_ids: input.selected_pending_operation_ids,
        // As on the Server (`reject_proposal_operations.rs`), the three lists have the expected Chapter revision.
        expected_target_revisions: input.expected_target_revisions,
        prior_authoritative_revision_ids: input.expected_target_revisions,
        resulting_authoritative_revision_ids: input.expected_target_revisions,
        ...(refusal !== undefined ? { result: "refused" } : rejection === "resolved" ? {} : { result: rejection }) } });
  };
  const own = runningTest;
  const fetchImpl: typeof fetch = async (input, init) => {
    if (own !== runningTest) return new Promise(() => {});
    const name = `${init?.method ?? "GET"} ${new URL(input instanceof Request ? input.url : input).pathname}`;
    log.started.push(name);
    log.events.push(`start ${name}`);
    log.active.set(name, (log.active.get(name) ?? 0) + 1);
    try {
      const hold = holding.delete(name) || holdEach;
      const early = hold && answerFirst.has(name) ? answer(name, init) : undefined;
      if (hold) await new Promise<void>((resolve) => { held.push({ name, resolve }); });
      const response = await (early ?? answer(name, init));
      if (lost.includes(name)) throw new TypeError("Failed to fetch");
      const text = response.text.bind(response);
      response.text = async () => {
        const body = await text();
        log.consumed.push(name);
        return body;
      };
      return response;
    } finally {
      log.active.set(name, log.active.get(name)! - 1);
      log.events.push(`end ${name}`);
      resolveEndWaits();
      if (armed?.trigger === name) {
        holding = new Set(armed.names);
        armed = undefined;
      }
    }
  };
  return {
    scenario, log, fetchImpl, projectRenames: state.projectRenames,
    answerBeforeHold(names: string[]) { answerFirst = new Set(names); },
    decideElsewhere(change: "revised" | "rejected") {
      if (change === "revised") state.revised = true;
      else state.rejected = true;
    },
    renameElsewhere(title: string) { state.projectTitle = title; state.projectRevision += 1; },
    // The Activity event `project_updated` of the last rename in another tab.
    announce() {
      state.events.push(projectUpdatedEvent(state.projectTitle, String(state.projectRevision),
        String(state.events.length + 1)));
    },
    switchElsewhere() {
      state.current = CHAPTER;
      settle(ELSEWHERE_SWITCH_SNAPSHOT);
    },
    changeTreeElsewhere() { state.treeRevision += 1; },
    failNext(names: string[]) { for (const name of names) failing.add(name); },
    earlierChapterB(on: boolean) { state.earlierB = on; },
    applyLate() {
      if (!state.lateSent) throw new Error("The fake got no Acceptance command to apply late.");
      if (!state.accepted) state.late = { chapter: false, session: false };
    },
    holdAfter(trigger: string, names: string[]) { armed = { trigger, names }; },
    hold(names: string[]) { holding = new Set(names); },
    holdEach(on: boolean) { holdEach = on; },
    held: () => held.length,
    release() { for (const { resolve } of held.splice(0)) resolve(); },
    /** Answers the held requests in the reverse order of their start. */
    releaseReverse() { for (const { resolve } of held.splice(0).reverse()) resolve(); },
    releaseOnly(names: string[]) {
      for (const entry of held.filter(({ name }) => names.includes(name))) {
        held.splice(held.indexOf(entry), 1);
        entry.resolve();
      }
    },
    inFlight: () => [...log.active].filter(([, count]) => count > 0).map(([name]) => name).sort(),
    count: (name: string) => log.started.filter((entry) => entry === name).length,
    /** Resolves when `count` requests started and no request is in flight. */
    requestsEnded: (count: number) => new Promise<void>((resolve) => {
      endWaits.push({ count, resolve });
      resolveEndWaits();
    }),
  };
}

const openDatabases = new Set<IDBDatabase>();
// The end of each transaction that the page started on the Journal, in order.
const journalTransactions: Promise<void>[] = [];
let journalTransactionStarted = () => {};
// A test can end while its page still opens the Project. That page then gets no answer and keeps no connection, because
// a connection stops the delete of the Journal in each later test.
let runningTest: object | undefined;
// Each Journal connection that the page closed.
const closedDatabases = new Set<IDBDatabase>();
const unmounts: (() => void)[] = [];
// The view opens the Journal again at each reopen, so the test closes each connection before it deletes the Journal.
const openJournal = indexedDB.open.bind(indexedDB);

beforeEach(() => {
  const own = runningTest = {};
  Object.defineProperty(indexedDB, "open", { configurable: true, value: (name: string, version?: number) => {
    const request = openJournal(name, version);
    request.addEventListener("success", () => {
      const database = request.result;
      if (own !== runningTest) { database.close(); return; }
      trackDatabase(database, openDatabases);
      const transaction = database.transaction.bind(database);
      database.transaction = (...args: Parameters<IDBDatabase["transaction"]>) => {
        const started = transaction(...args);
        journalTransactions.push(new Promise((resolve) => {
          for (const end of ["complete", "abort"]) started.addEventListener(end, () => { resolve(); });
        }));
        journalTransactionStarted();
        return started;
      };
      const close = database.close.bind(database);
      database.close = () => { closedDatabases.add(database); close(); };
    });
    return request;
  } });
});

afterEach(async () => {
  runningTest = undefined;
  for (const unmount of unmounts.splice(0)) unmount();
  history.replaceState(null, "", location.pathname);
  closeTrackedDatabases(openDatabases);
  closedDatabases.clear();
  journalTransactions.length = 0;
  document.body.replaceChildren();
  sessionStorage.clear();
  await deleteJournal(createBrowserScenario().journalName);
});

/** Resolves when the page started `count` Journal transactions from the transaction `from`, and each of them ended. */
async function journalTransactionsEnded(from: number, count: number) {
  while (journalTransactions.length < from + count) {
    await new Promise<void>((resolve) => { journalTransactionStarted = resolve; });
  }
  await Promise.all(journalTransactions.slice(from, from + count));
}

/** Opens the workspace at the address with the query `search`, for example the Conversation of the address. */
async function openWorkspace(server: ReturnType<typeof fakeServer>, search = "",
  writingTimers?: ChallengeAdmissionTimers) {
  await deleteJournal(server.scenario.journalName);
  history.replaceState(null, "", `${location.pathname}${search}`);
  document.body.innerHTML = '<main id="app"></main>';
  const loaded = await loadStoryOSWebState({ documentImpl: document,
    locationImpl: { origin: location.origin, pathname: `/projects/${PROJECT}` },
    fetchImpl: server.fetchImpl, indexedDBImpl: indexedDB, cryptoImpl: crypto });
  const view = mountStage1View(loaded.root, { ...loaded, writingTimers });
  unmounts.push(() => view.unmount());
  // A writable workspace shows the saved state. A read-only recovery shows "needs_attention".
  const shown = () => ({ title: loaded.root.querySelector(".editor-panel h2")?.textContent,
    save: loaded.root.querySelector("[data-save-state]")?.getAttribute("data-save-state"),
    failure: loaded.root.querySelector("[data-editor-failure]")?.getAttribute("data-editor-failure") });
  await expect.poll(() => ({ kind: loaded.state.kind, title: shown().title }))
    .toEqual({ kind: "project-ready", title: "Chapter A" });
  return { root: loaded.root, shown, state: loaded.state };
}

/** Loads the page again with the Local Edit Journal and the session storage of the tab. */
async function reloadWorkspace(server: ReturnType<typeof fakeServer>) {
  for (const unmount of unmounts.splice(0)) unmount();
  document.body.innerHTML = '<main id="app"></main>';
  const loaded = await loadStoryOSWebState({ documentImpl: document,
    locationImpl: { origin: location.origin, pathname: `/projects/${PROJECT}` },
    fetchImpl: server.fetchImpl, indexedDBImpl: indexedDB, cryptoImpl: crypto });
  const view = mountStage1View(loaded.root, loaded);
  unmounts.push(() => view.unmount());
  return loaded.root;
}

/** The reads of the open that a reopen after a command sends again (the Project and the list), and the protocol read. */
const openReads = (requests: string[]) => requests.filter((name) => [PROTOCOL, LIST, PROJECT_READ].includes(name));

/** The four reads of a reopen at the Chapter `chapterId`. */
const reopenReads = (chapterId: string) => [PROJECT_READ, LIST, chapterRead(chapterId), SESSION_READ];

/**
 * Waits until `requests()` gives `expected`, and then until no request is in flight. A read of the page can start only
 * after another read answers. Thus a shown element, or a moment with no request in flight, can come before the last
 * compared read starts (#2013, #2039). The test then compares `requests()` with its other facts exactly.
 */
async function settledRequests<T>(server: ReturnType<typeof fakeServer>, requests: () => T, expected: T) {
  await expect.poll(requests).toEqual(expected);
  await expect.poll(server.inFlight).toEqual([]);
}

/** The fact of an arrival. It is empty only after the switch ends: an Arriving Chapter shows its title before (ADR 0105). */
const arrivalFact = (root: HTMLElement) => root.querySelector("[data-arrival-no-open-suggestion]")
  ?.getAttribute("data-arrival-no-open-suggestion");

/**
 * Proves the one step of a reopen after `command` (#1898): the fake holds the Project read, the list read, the Chapter
 * read, and the Editor Session read, and sees the four in flight before it answers one of them. Then it releases them.
 */
async function expectReopenSteps(server: ReturnType<typeof fakeServer>, command: string, chapterId: string) {
  server.holdAfter(command, reopenReads(chapterId));
  return async () => {
    await expect.poll(server.inFlight).toEqual(reopenReads(chapterId).sort());
    server.release();
  };
}

it("opens a Project with its stored Editor Session with the independent reads in flight at the same time", async () => {
  const server = fakeServer({ reads: [PROTOCOL, LIST, PROJECT_READ, chapterRead(CHAPTER), SESSION_READ,
    ...PROJECT_READS] });
  await deleteJournal(server.scenario.journalName);
  sessionStorage.setItem(`active_session:${OWNER}:${PROJECT}`, SESSION);
  server.hold([PROTOCOL, PROJECT_READ, LIST]);
  const opening = openControlledProject({ baseUrl: location.origin, projectId: PROJECT,
    fetchImpl: server.fetchImpl, indexedDBImpl: indexedDB, cryptoImpl: crypto });
  await expect.poll(server.inFlight).toEqual([LIST, PROJECT_READ, PROTOCOL].sort());
  // The reads of the Project start with the Chapter read (#1937).
  server.hold([chapterRead(CHAPTER), SESSION_READ, ...PROJECT_READS]);
  server.release();
  await expect.poll(server.inFlight).toEqual([chapterRead(CHAPTER), SESSION_READ, ...PROJECT_READS].sort());
  server.release();
  const opened = await opening;
  expect({ kind: opened.kind, editor: opened.kind === "project-ready" ? opened.editor.kind : undefined,
    unexpected: server.log.unexpected }).toEqual({ kind: "project-ready", editor: "editor-ready", unexpected: [] });
});

it("creates no Editor Session when the Chapter read of a new tab fails, and the next open creates one", async () => {
  const unavailable = [chapterRead(CHAPTER)];
  const server = fakeServer({ reads: [PROTOCOL, LIST, PROJECT_READ, chapterRead(CHAPTER), ...PROJECT_READS],
    commands: [SESSION_CREATE], unavailable });
  await deleteJournal(server.scenario.journalName);
  const open = () => openControlledProject({ baseUrl: location.origin, projectId: PROJECT,
    fetchImpl: server.fetchImpl, indexedDBImpl: indexedDB, cryptoImpl: crypto });
  const failed = await open();
  // The failed open closes its Journal as its last step, so no work of it is left after that.
  await expect.poll(() => openDatabases.size === 1 && [...openDatabases].every((database) =>
    closedDatabases.has(database))).toBe(true);
  const created = server.count(SESSION_CREATE);
  const retry = server.log.started.length;
  unavailable.length = 0;

  const opened = await open();

  expect({ failed: failed.kind, created, retry: server.log.started.slice(retry)
    .filter((name) => name === SESSION_CREATE).length, kind: opened.kind,
    editor: opened.kind === "project-ready" ? opened.editor.kind : "none", unexpected: server.log.unexpected }).toEqual({
    failed: "project-blocked", created: 0, retry: 1, kind: "project-ready", editor: "editor-ready", unexpected: [] });
});

it("reopens after a Chapter switch with the Project, the list, the Chapter, and the Editor Session reads together",
  async () => {
    const server = fakeServer({ reads: [...OPEN_READS, chapterRead(CHAPTER_B), openProposalsRead(CHAPTER_B),
      SESSION_READ], commands: [SESSION_CREATE, SWITCH] });
    const workspace = await openWorkspace(server);
    await expect.poll(() => workspace.root.querySelector(`button[data-chapter-id="${CHAPTER_B}"]`)).not.toBeNull();
    const before = server.log.started.length;
    const steps = await expectReopenSteps(server, SWITCH, CHAPTER_B);

    workspace.root.querySelector<HTMLButtonElement>(`button[data-chapter-id="${CHAPTER_B}"]`)!.click();
    await steps();

    await expect.poll(workspace.shown).toEqual({ title: "Chapter B", save: "saved", failure: "" });
    const later = server.log.started.slice(server.log.started.indexOf(SWITCH, before));
    expect({ open: openReads(later).sort(), unexpected: server.log.unexpected })
      .toEqual({ open: [LIST, PROJECT_READ].sort(), unexpected: [] });
  });

it.each([
  { decision: "a refused acceptance", button: "button[data-proposal-accept]", command: ACCEPTANCE,
    message: "此次接受已被拒绝，候选文字仍保留。" },
])("reopens after $decision with the Project, the list, the Chapter, and the Editor Session reads together",
  async ({ button, command, message }) => {
    const server = fakeServer({ reads: [...OPEN_READS, PROPOSAL_READ, SESSION_READ],
      commands: [SESSION_CREATE, command], proposals: true });
    const workspace = await openWorkspace(server);
    const card = () => workspace.root.querySelector(`.block-proposal[data-proposal-id="${PROPOSAL.proposal_id}"]`);
    const control = () => card()?.querySelector<HTMLButtonElement>(button);
    await expect.poll(() => card()?.getAttribute("data-proposal-eligibility")).toBe("eligible");
    await expect.poll(() => control()?.disabled).toBe(false);
    const before = server.log.started.length;
    const steps = await expectReopenSteps(server, command, CHAPTER);

    control()!.click();
    await steps();

    // The refused Acceptance keeps its card and shows its status.
    const status = () => workspace.root.querySelector(`[data-proposal-decision="${PROPOSAL.proposal_id}"]`)?.textContent;
    await expect.poll(() => ({ ...workspace.shown(), status: status() }))
      .toEqual({ title: "Chapter A", save: "saved", failure: "", status: message });
    const later = server.log.started.slice(server.log.started.indexOf(command, before));
    expect({ decisions: server.count(command), open: openReads(later).sort(), unexpected: server.log.unexpected })
      .toEqual({ decisions: 1, open: [LIST, PROJECT_READ].sort(), unexpected: [] });
  });

it("reopens after an applied acceptance with the Project, the list, the Chapter, and the Editor Session reads together",
  async () => {
    const server = fakeServer({ reads: [...OPEN_READS, PROPOSAL_READ, SESSION_READ],
      commands: [SESSION_CREATE, ACCEPTANCE], proposals: true, acceptance: "applied" });
    const workspace = await openWorkspace(server);
    const control = () => workspace.root.querySelector<HTMLButtonElement>(
      `.block-proposal[data-proposal-id="${PROPOSAL.proposal_id}"] button[data-proposal-accept]`);
    await expect.poll(() => control()?.disabled).toBe(false);
    const before = server.log.started.length;
    const steps = await expectReopenSteps(server, ACCEPTANCE, CHAPTER);

    control()!.click();
    await steps();

    // The reads from the command to the new view: the poll takes the record when the new revision shows.
    const revision = () => workspace.root.querySelector("[data-authoritative-revision-id]")
      ?.getAttribute("data-authoritative-revision-id");
    let untilView: string[] = [];
    await expect.poll(() => {
      untilView = server.log.started.slice(server.log.started.indexOf(ACCEPTANCE, before));
      return { ...workspace.shown(), revision: revision() };
    }).toEqual({ title: "Chapter A", save: "saved", failure: "", revision: ACCEPTED_REVISION });
    expect({ decisions: server.count(ACCEPTANCE), open: openReads(untilView).sort(), unexpected: server.log.unexpected })
      .toEqual({ decisions: 1, open: [LIST, PROJECT_READ].sort(), unexpected: [] });
  });

it("opens the Current Chapter of the Project read after another tab switched the Chapter during an Acceptance",
  async () => {
    const server = fakeServer({ reads: [...OPEN_READS, PROPOSAL_READ, SESSION_READ, chapterRead(CHAPTER_B),
      openProposalsRead(CHAPTER_B)], commands: [SESSION_CREATE, ACCEPTANCE], proposals: true,
      switchAfterAcceptance: true });
    const workspace = await openWorkspace(server);
    const control = () => workspace.root.querySelector<HTMLButtonElement>(
      `.block-proposal[data-proposal-id="${PROPOSAL.proposal_id}"] button[data-proposal-accept]`);
    await expect.poll(() => control()?.disabled).toBe(false);
    const before = server.log.started.length;

    control()!.click();

    // The response of the refused Acceptance names Chapter A, but the Project read names Chapter B. The reopen read
    // Chapter A with the Project read, discards it, and reads Chapter B (#1898). The stored Editor Session has its base
    // on Chapter A, so the reopen creates a new Editor Session on Chapter B.
    await expect.poll(() => workspace.shown().title).toBe("Chapter B");
    const requests = () => {
      const later = server.log.started.slice(server.log.started.indexOf(ACCEPTANCE, before));
      return { open: openReads(later).sort(), chapters: later.filter((name) => name.startsWith(`GET ${P}/chapters/`)
        && !name.endsWith("/open-proposals")), creations: later.filter((name) => name === SESSION_CREATE).length };
    };
    const expected = { open: [LIST, PROJECT_READ].sort(), chapters: [chapterRead(CHAPTER), chapterRead(CHAPTER_B)],
      creations: 1 };
    await settledRequests(server, requests, expected);
    expect({ ...requests(), stored: sessionStorage.getItem(`active_session:${OWNER}:${PROJECT}`),
      unexpected: server.log.unexpected }).toEqual({ ...expected, stored: LATER_SESSION, unexpected: [] });
  });

// #2425: a send that waits for a decision passes the reopen of the decision, which runs inside the call. When another
// tab moved the Current Chapter, the page shows Chapter B after the reopen. The message waited on Chapter A, so it does
// not go with Chapter B: the wait ends with no send. A message goes back into the input, and a 重新生成 says that it did
// not go.
it.each([{ send: "a message" }, { send: "a 重新生成" }])("ends the wait of $send for a refused Acceptance with no send "
  + "when the reopen shows the Chapter of another tab", async ({ send }) => {
    const again = send === "a 重新生成";
    const server = fakeServer({ reads: [...OPEN_READS, PROPOSAL_READ, SESSION_READ, chapterRead(CHAPTER_B),
      openProposalsRead(CHAPTER_B), ...again ? [CONVERSATION_READ, RUN_READ, SOURCES_READ] : []],
    commands: [SESSION_CREATE, ACCEPTANCE], proposals: true, switchAfterAcceptance: true, assistant: "available" });
    // The body of each command that starts a Run. The test needs only the Chapter of the send.
    const starts: string[] = [];
    const serve = server.fetchImpl;
    server.fetchImpl = async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : input);
      if (init?.method === "POST" && url.pathname === `${P}/anti-forgery-challenges`
        && (JSON.parse(String(init.body)) as { route_template?: string }).route_template?.endsWith("/agent-runs")) {
        return jsonResponse({ nonce: "b".repeat(64), expires_at: new Date(Date.now() + 60_000).toISOString(),
          limit_profile_revision: server.scenario.profile.limit_profile_revision });
      }
      if (init?.method === "POST" && url.pathname === `${P}/agent-runs`) {
        starts.push(String(init.body));
        return jsonResponse({ schema_id: "storyos.problem.v1", code: "project_store_unavailable",
          message: "The Project store is unavailable." }, 503);
      }
      return serve(input, init);
    };
    const workspace = await openWorkspace(server, again ? `?conversation=${CONVERSATION}` : "");
    const control = () => workspace.root.querySelector<HTMLButtonElement>(
      `.block-proposal[data-proposal-id="${PROPOSAL.proposal_id}"] button[data-proposal-accept]`);
    const message = () => workspace.root.querySelector<HTMLTextAreaElement>('textarea[name="assistant-message"]')!;
    const regenerate = () => workspace.root.querySelector<HTMLButtonElement>(
      '[data-assistant-current-run] [data-answer-actions] [aria-label="重新生成"]');
    const statuses = () => [...workspace.root.querySelectorAll("[role=status]")].map((line) => line.textContent);
    await expect.poll(() => control()?.disabled).toBe(false);
    if (again) await expect.poll(() => regenerate()?.disabled).toBe(false);
    await expect.poll(server.inFlight).toEqual([]);
    server.hold([ACCEPTANCE]);
    control()!.click();
    await expect.poll(server.inFlight).toEqual([ACCEPTANCE]);
    if (again) {
      await userEvent.click(regenerate()!);
      await expect.poll(() => workspace.root.querySelector("[data-assistant-current-run] [data-version-counter]")
        ?.textContent).toBe("2/2");
    } else {
      typeMessage(message(), "Help.");
      message().focus();
      await userEvent.keyboard("{Enter}");
      await expect.poll(() => message().value).toBe("");
    }
    server.hold([]);
    server.release();

    await expect.poll(() => workspace.shown().title).toBe("Chapter B");
    await expect.poll(server.inFlight).toEqual([]);
    if (again) await expect.poll(statuses).toContain("没能重新生成，请稍后再试。");
    else await expect.poll(() => message().value).toBe("Help.");
    expect({ starts, unexpected: server.log.unexpected }).toEqual({ starts: [], unexpected: [] });
  });

/** The button of Chapter B in the contents. */
const chapterB = (root: HTMLElement) => root.querySelector<HTMLButtonElement>(`button[data-chapter-id="${CHAPTER_B}"]`);
/** The reads of the open of Chapter A, and of a switch to Chapter B. */
const SWITCH_READS = [...OPEN_READS, SESSION_READ, chapterRead(CHAPTER_B), openProposalsRead(CHAPTER_B)];

/** Each row of each store of the Local Edit Journal of the Project, with its key. */
async function journalRows(server: ReturnType<typeof fakeServer>) {
  const journal = await requestResult(indexedDB.open(server.scenario.journalName)) as IDBDatabase;
  const names = [...journal.objectStoreNames];
  const transaction = journal.transaction(names, "readonly");
  const rows = await Promise.all(names.map(async (name) => {
    const store = transaction.objectStore(name);
    const [keys, values] = await Promise.all([requestResult(store.getAllKeys()), requestResult(store.getAll())]);
    return [name, keys.map((key, index) => [key, values[index]])];
  }));
  journal.close();
  return Object.fromEntries(rows);
}

it.each([
  { order: "the early Chapter read and then the early Session read", first: chapterRead(CHAPTER_B), second: SESSION_READ },
  { order: "the early Session read and then the early Chapter read", first: SESSION_READ, second: chapterRead(CHAPTER_B) },
])("discards the Chapter read of a switch when the Project read names another Chapter, and shows only that Chapter,"
  + " after $order", async ({ first, second }) => {
    const server = fakeServer({ reads: [...SWITCH_READS, chapterRead(CHAPTER), SESSION_READ],
      commands: [SESSION_CREATE, SWITCH] });
    const workspace = await openWorkspace(server);
    await expect.poll(() => chapterB(workspace.root)?.disabled).toBe(false);
    await expect.poll(server.inFlight).toEqual([]);
    // The open reads the Project Activity Stream. A read with no frame writes nothing in the Journal.
    await expect.poll(() => workspace.root.querySelector("[data-activity-replay-generation]")
      ?.getAttribute("data-activity-replay-generation")).toBe("1");
    const journal = await journalRows(server);
    const before = server.log.started.length;
    // The observer records the title, the text, and the Revision of the editor at each change of the page. The
    // selection shows the Arriving Chapter B read-only from the Chapter read of the switch (ADR 0105). An editor of the
    // discarded read has the Revision of Chapter B. A render that a later render in the same task replaces is gone
    // before the observer reads the page. Thus for each mutation record, the observer also examines the target, the
    // old value, and each added and each removed node: the Revision of Chapter B anywhere.
    const shownChapters = new Set<string>();
    const discardedShown = new Set<string>();
    const revision = "data-authoritative-revision-id";
    const examine = (node: Node, value: string | null) => {
      if (value === REVISION_B) discardedShown.add(REVISION_B);
      if (node instanceof Element && [node, ...node.querySelectorAll(`[${revision}]`)]
        .some((element) => element.getAttribute(revision) === REVISION_B)) discardedShown.add(REVISION_B);
    };
    const observer = new MutationObserver((records) => {
      for (const record of records) {
        examine(record.target, record.oldValue);
        for (const node of [...record.addedNodes, ...record.removedNodes]) examine(node, null);
      }
      shownChapters.add(JSON.stringify([workspace.root.querySelector(".editor-panel h2")?.textContent,
        workspace.root.querySelector("[data-manuscript-editor]")?.textContent,
        workspace.root.querySelector(`[${revision}]`)?.getAttribute(revision)]));
    });
    observer.observe(workspace.root, { subtree: true, childList: true, characterData: true, attributes: true,
      attributeFilter: [revision], attributeOldValue: true });
    server.holdAfter(SWITCH, reopenReads(CHAPTER_B));

    chapterB(workspace.root)!.click();
    await expect.poll(server.inFlight).toEqual(reopenReads(CHAPTER_B).sort());
    // A duplicated tab with the same Editor Session switches back to Chapter A before the four reads end.
    server.switchElsewhere();
    server.hold([chapterRead(CHAPTER)]);
    const consumedBefore = server.log.consumed.length;
    const consumed = (names: string[]) => names.every((name) => server.log.consumed.slice(consumedBefore).includes(name));
    // The discarded open ends before its replacement starts: the fake answers the two early reads one by one, each
    // after the Project read. After the client read a response body, the steps that follow it in the client end before
    // the next poll, so a request that they start is in flight at the check.
    server.releaseOnly([PROJECT_READ, LIST]);
    await expect.poll(() => consumed([PROJECT_READ, LIST])).toBe(true);
    expect(server.inFlight()).toEqual([chapterRead(CHAPTER_B), SESSION_READ].sort());
    server.releaseOnly([first]);
    await expect.poll(() => consumed([first])).toBe(true);
    expect(server.inFlight()).toEqual([second]);
    server.releaseOnly([second]);
    await expect.poll(server.inFlight).toEqual([chapterRead(CHAPTER)]);
    // The discarded reads ended and wrote nothing to the Journal.
    const discarded = await journalRows(server);
    server.release();

    await expect.poll(() => ({ ...workspace.shown(), inFlight: server.inFlight() }))
      .toEqual({ title: "Chapter A", save: "saved", failure: "", inFlight: [] });
    // The four reads of each open start at the same time. The panels of the editor part read with no order.
    const requests = () => {
      const later = server.log.started.slice(before);
      return [...later.slice(0, 4), later.slice(4, 8).sort(), ...later.slice(8, 10), later.slice(10).sort()];
    };
    // Chapter B has no copy, so the switch reads its open suggestions together with its Chapter read (#1934).
    const expected = [openProposalsRead(CHAPTER_B), chapterRead(CHAPTER_B), CHALLENGE, SWITCH,
      reopenReads(CHAPTER_B).sort(), chapterRead(CHAPTER), SESSION_READ,
      [openProposalsRead(CHAPTER), TREE, `GET ${P}/activity`, STATISTICS].sort()];
    await settledRequests(server, requests, expected);
    observer.disconnect();
    expect({ shown: [...shownChapters], discardedShown: [...discardedShown], journal: discarded, later: requests(),
      unexpected: server.log.unexpected }).toEqual({
      // With no copy, the editor part shows the earlier text read-only until the Chapter read of the switch answers.
      shown: [JSON.stringify(["Chapter A", "Base", REVISION]), JSON.stringify(["Chapter B", CHAPTER_B_BODY, REVISION])],
      discardedShown: [], journal, later: expected, unexpected: [] });
  });

it.each([
  { read: "the Chapter read", failed: chapterRead(CHAPTER_B) },
  { read: "the Project read", failed: PROJECT_READ },
])("shows the Project as unavailable when $read of the reopen after a switch fails", async ({ failed }) => {
  const server = fakeServer({ reads: SWITCH_READS, commands: [SESSION_CREATE, SWITCH] });
  const workspace = await openWorkspace(server);
  await expect.poll(() => chapterB(workspace.root)?.disabled).toBe(false);
  await expect.poll(server.inFlight).toEqual([]);
  server.holdAfter(SWITCH, [failed]);
  const connections = new Set(openDatabases);

  chapterB(workspace.root)!.click();
  await expect.poll(server.inFlight).toEqual([failed]);
  server.failNext([failed]);
  server.release();

  await expect.poll(() => ({ boot: workspace.root.dataset.bootState, inFlight: server.inFlight(),
    heading: workspace.root.querySelector("[role=alert] h1")?.textContent }))
    .toEqual({ boot: "project-blocked", inFlight: [], heading: "StoryOS 无法打开项目" });
  // The reopen closes each Journal connection that it opened.
  await expect.poll(() => [...openDatabases].filter((database) => !connections.has(database)
    && !closedDatabases.has(database)).length).toBe(0);
  expect(server.log.unexpected).toEqual([]);
});

it("reads the list of Projects, the tree, and the statistics one time for one open", async () => {
  const server = fakeServer({ reads: OPEN_READS, commands: [SESSION_CREATE] });
  server.hold([TREE]);
  const workspace = await openWorkspace(server);
  await expect.poll(server.inFlight).toContain(TREE);
  // The statistics do not wait for the tree read (#1937), and the view uses the list of the open.
  await expect.poll(() => ({ list: server.count(LIST), statistics: server.count(STATISTICS) }))
    .toEqual({ list: 1, statistics: 1 });
  server.release();

  await expect.poll(() => workspace.root.querySelector("[data-manuscript-statistics]")).not.toBeNull();
  expect({ ...workspace.shown(), list: server.count(LIST), tree: server.count(TREE),
    statistics: server.count(STATISTICS), unexpected: server.log.unexpected }).toEqual({
    title: "Chapter A", save: "saved", failure: "", list: 1, tree: 1, statistics: 1, unexpected: [] });
});

it("reads the statistics one time when the tree read fails", async () => {
  const server = fakeServer({ reads: OPEN_READS, commands: [SESSION_CREATE], unavailable: [TREE] });
  await openWorkspace(server);

  // The tree read tries three times, with waits of 0.5 s and 1 s.
  const reads = () => ({ tree: server.count(TREE), statistics: server.count(STATISTICS) });
  await expect.poll(reads, { timeout: 5_000 }).toEqual({ tree: 3, statistics: 1 });
  await expect.poll(server.inFlight).toEqual([]);
  expect({ ...reads(), unexpected: server.log.unexpected }).toEqual({ tree: 3, statistics: 1, unexpected: [] });
});

it("opens the Project with each check of the first open after a decision that did not settle", async () => {
  const server = fakeServer({ reads: [...OPEN_READS, PROPOSAL_READ, SESSION_READ],
    commands: [SESSION_CREATE, REJECTION], proposals: true, unavailable: [REJECTION] });
  const workspace = await openWorkspace(server);
  const card = () => workspace.root.querySelector(`.block-proposal[data-proposal-id="${PROPOSAL.proposal_id}"]`);
  const control = () => card()?.querySelector<HTMLButtonElement>("button[data-proposal-reject]");
  await expect.poll(() => control()?.disabled).toBe(false);
  const before = server.log.started.length;

  control()!.click();

  await expect.poll(() => openReads(server.log.started.slice(before)).sort())
    .toEqual([PROTOCOL, PROJECT_READ, LIST].sort());
  // The Activity read is the end of the open. A page that still opens takes the deletion of its Journal after the test
  // as the deletion of the Project, and the tab keeps that mark for the next test.
  await expect.poll(() => server.log.started.slice(before)).toContain(`GET ${P}/activity`);
  await expect.poll(server.inFlight).toEqual([]);
  expect(server.log.unexpected).toEqual([]);
});

// The workspace stays on the screen through a command (#1876).

/** The assistant panel, its message box, and the Chapters of the contents list. */
function workspaceParts(root: HTMLElement) {
  return {
    panel: () => root.querySelector<HTMLElement>("[data-assistant-availability]"),
    message: () => root.querySelector<HTMLTextAreaElement>('textarea[name="assistant-message"]'),
    chapters: () => root.querySelectorAll(".tree-panel button[data-chapter-id]").length,
    sentence: () => root.textContent?.includes(UNAVAILABLE_SENTENCE) ?? false,
  };
}

/** Types `text` into the message box, as the author does. */
function typeMessage(box: HTMLTextAreaElement, text: string) {
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(box, text);
  box.dispatchEvent(new Event("input", { bubbles: true }));
}

/**
 * Records each change of the page that empties the contents list or shows the sentence of an unavailable assistant.
 * The observer sees each step of the page, so a short empty list between two views is also a record.
 */
function watchWorkspace(root: HTMLElement) {
  const parts = workspaceParts(root);
  const gaps: { chapters: number; sentence: boolean }[] = [];
  const observer = new MutationObserver(() => {
    const seen = { chapters: parts.chapters(), sentence: parts.sentence() };
    if (seen.chapters === 0 || seen.sentence) gaps.push(seen);
  });
  observer.observe(root, { subtree: true, childList: true, characterData: true, attributes: true });
  return { gaps, stop: () => observer.disconnect() };
}

it.each([
  { command: "a Chapter switch", name: SWITCH, title: "Chapter B", revision: REVISION_B },
  { command: "an applied acceptance", name: ACCEPTANCE, title: "Chapter A", revision: ACCEPTED_REVISION },
  { command: "a rejection", name: REJECTION, title: "Chapter A", revision: REVISION },
])("keeps the contents list and the assistant panel on the screen through $command", async ({ name, title,
  revision }) => {
  const server = fakeServer({ reads: [...OPEN_READS, SESSION_READ, PROPOSAL_READ, chapterRead(CHAPTER_B),
    openProposalsRead(CHAPTER_B), CONVERSATION_READ, RUN_READ, SOURCES_READ],
  commands: [SESSION_CREATE, name], proposals: name === ACCEPTANCE || name === REJECTION, acceptance: "applied",
  assistant: "available" });
  // The address opens a Conversation in the assistant panel.
  const workspace = await openWorkspace(server, `?conversation=${CONVERSATION}`);
  const parts = workspaceParts(workspace.root);
  const conversation = () => [...workspace.root.querySelectorAll("[data-assistant-current-run] .assistant-author-message, "
    + "[data-assistant-current-run] .assistant-result")].map((line) => line.textContent);
  const opened = ["Help with this passage.", "Keep the voice of Chapter A."];
  await expect.poll(() => ({ availability: parts.panel()?.getAttribute("data-assistant-availability"),
    chapters: parts.chapters(), conversation: conversation() }))
    .toEqual({ availability: "available", chapters: 2, conversation: opened });
  const control = () => workspace.root.querySelector<HTMLButtonElement>(name === SWITCH
    ? `button[data-chapter-id="${CHAPTER_B}"]`
    : `.block-proposal[data-proposal-id="${PROPOSAL.proposal_id}"] button[${name === ACCEPTANCE
      ? "data-proposal-accept" : "data-proposal-reject"}]`);
  await expect.poll(() => control()?.disabled).toBe(false);
  await expect.poll(server.inFlight).toEqual([]);
  const panel = parts.panel();
  typeMessage(parts.message()!, "Keep the narrator voice.");
  const watch = watchWorkspace(workspace.root);
  const before = server.log.started.length;
  const shownRevision = () => workspace.root.querySelector("[data-authoritative-revision-id]")
    ?.getAttribute("data-authoritative-revision-id");
  // The card of a rejection goes at the click (ADR 0123), so the rejection is done only after its command started.
  const done = () => workspace.shown().title === title && shownRevision() === revision
    && workspace.root.querySelector(".block-proposal") === null && (name !== REJECTION || server.count(REJECTION) > 0);
  // The fake holds each request from the click to the new view, so the observer sees the page at each step.
  server.holdEach(true);

  control()!.click();
  for (;;) {
    await expect.poll(() => server.held() > 0 || (done() && server.inFlight().length === 0)).toBe(true);
    if (server.held() === 0) break;
    server.release();
  }
  server.holdEach(false);
  const screen = () => ({ ...workspace.shown(), panel: parts.panel() === panel, message: parts.message()?.value,
    conversation: conversation() });
  const expected = { title, save: "saved", failure: "", panel: true, message: "Keep the narrator voice.",
    conversation: opened };
  await expect.poll(screen).toEqual(expected);
  await expect.poll(server.inFlight).toEqual([]);
  watch.stop();

  expect({ ...screen(), steps: server.log.started.length - before > 1, gaps: watch.gaps,
    assistance: server.count(ASSISTANCE), skills: server.count(SKILLS), conversations: server.count(CONVERSATION_READ),
    unexpected: server.log.unexpected }).toEqual({ ...expected, steps: true, gaps: [], assistance: 1, skills: 1,
    conversations: 1, unexpected: [] });
});

it.each([
  { answer: "unavailable" as const, read: "the answer unavailable", reads: 1 },
  { answer: undefined, read: "three failed reads", reads: 3 },
])("shows the sentence of an unavailable assistant only after $read", async ({ answer, reads }) => {
  const server = fakeServer({ reads: OPEN_READS, commands: [SESSION_CREATE], ...(answer ? { assistant: answer }
    : { unavailable: [ASSISTANCE] }) });
  server.hold([ASSISTANCE]);
  const workspace = await openWorkspace(server);
  const parts = workspaceParts(workspace.root);
  await expect.poll(server.inFlight).toEqual([ASSISTANCE]);

  const before = parts.sentence();
  server.release();

  // The third failure of the read gives the sentence, after 1.5 s of waits.
  await expect.poll(parts.sentence, { timeout: 3_000 }).toBe(true);
  expect({ before, reads: server.count(ASSISTANCE), unexpected: server.log.unexpected })
    .toEqual({ before: false, reads, unexpected: [] });
});

// Issue 2623: the early read of the open is tried again, as the tree read is.
it("shows no sentence of an unavailable assistant after one failed read of the open, and then takes a message", async () => {
  const server = fakeServer({ reads: OPEN_READS, commands: [SESSION_CREATE], assistant: "available" });
  server.failNext([ASSISTANCE]);
  const workspace = await openWorkspace(server);
  const parts = workspaceParts(workspace.root);
  const watch = watchWorkspace(workspace.root);
  await expect.poll(() => parts.panel()?.getAttribute("data-assistant-availability"), { timeout: 3_000 })
    .toBe("available");
  typeMessage(parts.message()!, "Keep the narrator voice.");
  await expect.poll(() => workspace.root.querySelector("button.send-button")).not.toBeNull();
  watch.stop();
  expect({ sentences: watch.gaps.filter((gap) => gap.sentence), reads: server.count(ASSISTANCE),
    unexpected: server.log.unexpected }).toEqual({ sentences: [], reads: 2, unexpected: [] });
});

const projectHeading = (root: HTMLElement) => root.querySelector(".project-heading h1")?.textContent;

/** Sends a rename of the Project from the workspace heading. */
async function submitProjectRename(root: HTMLElement, title: string) {
  await beginTreeAction(root, "div[data-project-id]", "[data-begin-rename-project]");
  root.querySelector<HTMLButtonElement>("[data-begin-rename-project]")!.click();
  await expect.poll(() => root.querySelector("form[data-rename] input")).not.toBeNull();
  const input = root.querySelector<HTMLInputElement>("form[data-rename] input")!;
  input.value = title;
  input.form!.requestSubmit();
}

/** Renames the Project in the workspace heading and waits for the new title. */
async function renameProject(root: HTMLElement, title: string) {
  await submitProjectRename(root, title);
  await expect.poll(() => projectHeading(root)).toBe(title);
  await nothingWaits(root);
}

it("keeps the title of a Project rename when a reopen brings the earlier title with the new revision", async () => {
  const server = fakeServer({ reads: SWITCH_READS, commands: [SESSION_CREATE, SWITCH, PROJECT_RENAME] });
  const workspace = await openWorkspace(server);
  await expect.poll(() => chapterB(workspace.root)?.disabled).toBe(false);
  // The Project read of the reopen after the switch has the title from before the rename, and its list read has the
  // new revision.
  server.answerBeforeHold([PROJECT_READ]);
  server.holdAfter(SWITCH, [PROJECT_READ, LIST]);
  chapterB(workspace.root)!.click();
  await expect.poll(server.inFlight).toEqual([LIST, PROJECT_READ].sort());

  await renameProject(workspace.root, "Project A, renamed");
  server.release();
  await expect.poll(workspace.shown).toEqual({ title: "Chapter B", save: "saved", failure: "" });
  const shown = projectHeading(workspace.root);
  await renameProject(workspace.root, "Project A, renamed again");

  expect({ shown, revisions: server.projectRenames, unexpected: server.log.unexpected })
    .toEqual({ shown: "Project A, renamed", revisions: ["1", "2"], unexpected: [] });
});

it("keeps the title and the revision of a Project rename that settles while a Proposal link opens the Chapter",
  async () => {
    // The link of the Chapter B location switches the Chapter. A switch to the Current Chapter has no effect.
    const server = fakeServer({ reads: [...OPEN_READS, SESSION_READ, snapshotRead(SWITCH_SNAPSHOT), PROPOSAL_READ,
      chapterRead(CHAPTER_B), openProposalsRead(CHAPTER_B), PROPOSAL_B_READ, CONVERSATION_READ, RUN_READ, SOURCES_READ],
    commands: [SESSION_CREATE, SWITCH, PROJECT_RENAME], assistant: "available", proposalResult: true, locationB: true });
    const workspace = await openWorkspace(server, `?conversation=${CONVERSATION}`);
    const link = () => workspace.root.querySelector<HTMLButtonElement>(
      `button[data-proposal-location="${PROPOSAL_B.operations[0]!.operation_id}"]`);
    await expect.poll(() => link()?.disabled).toBe(false);
    // The last open of the Proposal link has the Project read and the list read from before the rename.
    server.answerBeforeHold([PROJECT_READ, LIST]);
    server.holdAfter(SWITCH, [PROJECT_READ, LIST]);
    link()!.click();
    await expect.poll(server.inFlight).toEqual([LIST, PROJECT_READ].sort());

    await renameProject(workspace.root, "Project A, renamed");
    const released = server.log.started.length;
    server.release();
    // The new editor part reads the open suggestions of the Chapter after the new view arrives.
    await expect.poll(() => server.log.started.slice(released).includes(openProposalsRead(CHAPTER_B))).toBe(true);
    const shown = projectHeading(workspace.root);
    await renameProject(workspace.root, "Project A, renamed again");

    expect({ shown, revisions: server.projectRenames, unexpected: server.log.unexpected })
      .toEqual({ shown: "Project A, renamed", revisions: ["1", "2"], unexpected: [] });
  });

it("takes the title and the revision of a reopen after a Project rename in another tab", async () => {
  const server = fakeServer({ reads: [...OPEN_READS, chapterRead(CHAPTER_B), openProposalsRead(CHAPTER_B),
    SESSION_READ], commands: [SESSION_CREATE, SWITCH, PROJECT_RENAME] });
  const workspace = await openWorkspace(server);
  await expect.poll(() => workspace.root.querySelector(`button[data-chapter-id="${CHAPTER_B}"]`)).not.toBeNull();
  server.renameElsewhere("Project A, other tab");

  workspace.root.querySelector<HTMLButtonElement>(`button[data-chapter-id="${CHAPTER_B}"]`)!.click();
  // The test reads the Project heading after the reopen.
  await expect.poll(() => ({ title: workspace.shown().title, arrival: arrivalFact(workspace.root) }))
    .toEqual({ title: "Chapter B", arrival: "" });
  const shown = projectHeading(workspace.root);
  await renameProject(workspace.root, "Project A, renamed");

  expect({ shown, revisions: server.projectRenames, unexpected: server.log.unexpected })
    .toEqual({ shown: "Project A, other tab", revisions: ["2"], unexpected: [] });
});

it("keeps the later title and revision of a reopen when a rename response of an earlier revision arrives late",
  async () => {
    const server = fakeServer({ reads: [...OPEN_READS, chapterRead(CHAPTER_B), openProposalsRead(CHAPTER_B),
      SESSION_READ], commands: [SESSION_CREATE, SWITCH, PROJECT_RENAME] });
    const workspace = await openWorkspace(server);
    await expect.poll(() => workspace.root.querySelector(`button[data-chapter-id="${CHAPTER_B}"]`)).not.toBeNull();
    // The rename applies at revision 2, and its response waits. Then another tab renames the Project to revision 3.
    server.answerBeforeHold([PROJECT_RENAME]);
    server.hold([PROJECT_RENAME]);
    await submitProjectRename(workspace.root, "Project A, renamed");
    await expect.poll(server.held).toBe(1);
    server.renameElsewhere("Project A, other tab");
    workspace.root.querySelector<HTMLButtonElement>(`button[data-chapter-id="${CHAPTER_B}"]`)!.click();
    // The reopen of the switch has revision 3. The heading shows the rename until its response (ADR 0123).
    await expect.poll(() => ({ title: workspace.shown().title, arrival: arrivalFact(workspace.root) }))
      .toEqual({ title: "Chapter B", arrival: "" });

    server.release();
    await nothingWaits(workspace.root);
    const shown = projectHeading(workspace.root);
    await renameProject(workspace.root, "Project A, renamed again");

    expect({ shown, revisions: server.projectRenames, unexpected: server.log.unexpected })
      .toEqual({ shown: "Project A, other tab", revisions: ["1", "3"], unexpected: [] });
  });

it("reads the statistics one time for the new view of a Chapter switch with no change of the tree revision",
  async () => {
    const server = fakeServer({ reads: [...OPEN_READS, chapterRead(CHAPTER_B), openProposalsRead(CHAPTER_B),
      SESSION_READ], commands: [SESSION_CREATE, SWITCH] });
    const workspace = await openWorkspace(server);
    await expect.poll(() => server.count(STATISTICS)).toBe(1);
    await expect.poll(() => workspace.root.querySelector(`button[data-chapter-id="${CHAPTER_B}"]`)).not.toBeNull();
    // The tree read of the new view waits. The statistics read of the new view does not wait for it (#1937).
    server.holdAfter(chapterRead(CHAPTER_B), [TREE]);
    workspace.root.querySelector<HTMLButtonElement>(`button[data-chapter-id="${CHAPTER_B}"]`)!.click();
    await expect.poll(() => ({ title: workspace.shown().title, held: server.held() }))
      .toEqual({ title: "Chapter B", held: 1 });
    const from = server.log.events.length;
    await expect.poll(() => server.log.events.slice(
      server.log.events.indexOf(`end ${chapterRead(CHAPTER_B)}`)).includes(`end ${STATISTICS}`)).toBe(true);
    server.release();

    await expect.poll(() => server.log.events.slice(from).includes(`end ${TREE}`)).toBe(true);
    await expect.poll(server.inFlight).toEqual([]);
    const events = server.log.events.slice(server.log.events.indexOf(`end ${chapterRead(CHAPTER_B)}`));
    expect({ statistics: events.filter((event) => event === `start ${STATISTICS}`).length,
      tree: server.count(TREE), unexpected: server.log.unexpected })
      .toEqual({ statistics: 1, tree: 2, unexpected: [] });
  });

it("reads the statistics again when a rename gives the first tree of the new view of a Chapter switch", async () => {
  const server = fakeServer({ reads: [...OPEN_READS, chapterRead(CHAPTER_B), openProposalsRead(CHAPTER_B),
    SESSION_READ], commands: [SESSION_CREATE, SWITCH, RENAME] });
  const workspace = await openWorkspace(server);
  await expect.poll(() => server.count(STATISTICS)).toBe(1);
  await expect.poll(() => workspace.root.querySelector(`button[data-chapter-id="${CHAPTER_B}"]`)).not.toBeNull();
  // The tree read of the new view waits, so the tree read of the rename gives the first tree of the new view.
  server.holdAfter(chapterRead(CHAPTER_B), [TREE]);
  workspace.root.querySelector<HTMLButtonElement>(`button[data-chapter-id="${CHAPTER_B}"]`)!.click();
  await expect.poll(() => ({ title: workspace.shown().title, held: server.held() }))
    .toEqual({ title: "Chapter B", held: 1 });
  await expect.poll(server.inFlight).toEqual([TREE]);
  const from = server.log.events.length;

  await beginTreeAction(workspace.root, `li[data-chapter-id="${CHAPTER}"]`, "[data-begin-rename-chapter]");
  workspace.root.querySelector<HTMLButtonElement>("[data-begin-rename-chapter]")!.click();
  await expect.poll(() => workspace.root.querySelector(`form[data-rename-chapter="${CHAPTER}"] input`)).not.toBeNull();
  const input = workspace.root.querySelector<HTMLInputElement>(`form[data-rename-chapter="${CHAPTER}"] input`)!;
  input.value = "Chapter A, renamed";
  input.form!.requestSubmit();

  await expect.poll(() => server.log.events.slice(server.log.events.indexOf(`end ${RENAME}`, from))
    .filter((event) => event === `start ${STATISTICS}`).length).toBe(1);
  server.release();
  await expect.poll(server.inFlight).toEqual([]);
  expect({ unexpected: server.log.unexpected }).toEqual({ unexpected: [] });
});

it("keeps the tree of a rename that the author makes while a Proposal link opens the Chapter", async () => {
  // The link of the Chapter B location switches the Chapter. A switch to the Current Chapter has no effect.
  const server = fakeServer({ reads: [...OPEN_READS, SESSION_READ, snapshotRead(SWITCH_SNAPSHOT), PROPOSAL_READ,
    chapterRead(CHAPTER_B), openProposalsRead(CHAPTER_B), PROPOSAL_B_READ, CONVERSATION_READ, RUN_READ, SOURCES_READ],
  commands: [SESSION_CREATE, SWITCH, RENAME], assistant: "available", proposalResult: true, locationB: true });
  const workspace = await openWorkspace(server, `?conversation=${CONVERSATION}`);
  const link = () => workspace.root.querySelector<HTMLButtonElement>(
    `button[data-proposal-location="${PROPOSAL_B.operations[0]!.operation_id}"]`);
  const title = () => workspace.root.querySelector(`.tree-panel button[data-chapter-id="${CHAPTER}"]`)?.textContent;
  await expect.poll(() => link()?.disabled).toBe(false);
  await expect.poll(server.inFlight).toEqual([]);
  // The reopen after the switch of the link waits for its Project read.
  server.holdAfter(SWITCH, [PROJECT_READ]);
  link()!.click();
  await expect.poll(server.inFlight).toEqual([PROJECT_READ]);

  await beginTreeAction(workspace.root, `li[data-chapter-id="${CHAPTER}"]`, "[data-begin-rename-chapter]");
  workspace.root.querySelector<HTMLButtonElement>("[data-begin-rename-chapter]")!.click();
  await expect.poll(() => workspace.root.querySelector(`form[data-rename-chapter="${CHAPTER}"] input`)).not.toBeNull();
  const input = workspace.root.querySelector<HTMLInputElement>(`form[data-rename-chapter="${CHAPTER}"] input`)!;
  input.value = "Chapter A, renamed";
  input.form!.requestSubmit();
  await expect.poll(title).toBe("Chapter A, renamed");
  const released = server.log.started.length;
  server.release();

  // The new editor part reads the open suggestions of the Chapter after the new view arrives.
  await expect.poll(() => server.log.started.slice(released).includes(openProposalsRead(CHAPTER_B))).toBe(true);
  const screen = () => ({ ...workspace.shown(), tree: title() });
  const expected = { title: "Chapter B", save: "saved", failure: "", tree: "Chapter A, renamed" };
  await expect.poll(screen).toEqual(expected);
  await expect.poll(server.inFlight).toEqual([]);
  expect({ ...screen(), unexpected: server.log.unexpected }).toEqual({ ...expected, unexpected: [] });
});

// A navigation to a Proposal reports it, as the assistant panel does: the editor reads the list and that Proposal only
// (#2105). The Chapter read of the navigation waits, so the editor part of the click stays.
it("reads the list and only the Proposal of a location click, and no other of the three open Proposals", async () => {
  const server = fakeServer({ reads: [...OPEN_READS, SESSION_READ, PROPOSAL_READ, OTHER_READ, ANOTHER_READ,
    CONVERSATION_READ, RUN_READ, SOURCES_READ], commands: [SESSION_CREATE, SWITCH], assistant: "available",
  proposalResult: true, proposals: true, other: true, another: true, runSource: true });
  const workspace = await openWorkspace(server, `?conversation=${CONVERSATION}`);
  const link = () => workspace.root.querySelector<HTMLButtonElement>(
    `button[data-proposal-location="${PROPOSAL.operations[0]!.operation_id}"]`);
  const ready = (proposal: { proposal_id: string }) => workspace.root.querySelector(
    `.block-proposal[data-proposal-id="${proposal.proposal_id}"]`)?.getAttribute("data-proposal-eligibility");
  await expect.poll(() => [link()?.disabled, ...[PROPOSAL, OTHER, ANOTHER].map(ready)])
    .toEqual([false, "eligible", "eligible", "eligible"]);
  await expect.poll(server.inFlight).toEqual([]);
  const before = server.log.started.length;
  server.hold([chapterRead(CHAPTER)]);

  link()!.click();

  // The read of the navigation, then the Chapter read of the navigation, and the reads of the editor after the report.
  const expected = [PROPOSAL_READ, chapterRead(CHAPTER), openProposalsRead(CHAPTER), PROPOSAL_READ].sort();
  await expect.poll(() => sorted(server.log.started.slice(before))).toEqual(expected);
  await expect.poll(server.inFlight).toEqual([chapterRead(CHAPTER)]);
  const requests = sorted(server.log.started.slice(before));
  server.release();
  // The navigation then ends in Chapter A.
  await expect.poll(() => ({ ...workspace.shown(), inFlight: server.inFlight() }))
    .toEqual({ title: "Chapter A", save: "saved", failure: "", inFlight: [] });
  expect({ requests, unexpected: server.log.unexpected }).toEqual({ requests: expected, unexpected: [] });
});

it("ends a jump to a Proposal at a later press of the author, so a later editor of its Chapter takes no focus for it",
  async () => {
    const server = fakeServer({ reads: [...OPEN_READS, SESSION_READ, chapterRead(CHAPTER_B),
      openProposalsRead(CHAPTER_B), snapshotRead(SWITCH_SNAPSHOT), ...LATER_SWITCH_SNAPSHOTS.map(snapshotRead),
      PROPOSAL_READ, PROPOSAL_B_READ, CONVERSATION_READ, RUN_READ, SOURCES_READ],
    commands: [SESSION_CREATE, SWITCH], assistant: "available", proposalResult: true, proposals: true,
    locationB: true });
    const workspace = await openWorkspace(server, `?conversation=${CONVERSATION}`);
    const link = () => workspace.root.querySelector<HTMLButtonElement>(
      `button[data-proposal-location="${PROPOSAL.operations[0]!.operation_id}"]`);
    const chapter = (id: string) => workspace.root.querySelector<HTMLButtonElement>(
      `.tree-panel button[data-chapter-id="${id}"]`)!;
    const focused = () => [...workspace.root.querySelectorAll<HTMLElement>("[data-proposal-focused='true']")]
      .map((card) => card.dataset.proposalId);
    const editor = () => workspace.root.querySelector<HTMLElement>("[data-manuscript-editor]")!;
    // The switch applies, and the editor part of the Chapter starts.
    const shows = (title: string, switches: number) => expect.poll(() => ({ ...workspace.shown(),
      switches: server.count(SWITCH), arrival: arrivalFact(workspace.root), inFlight: server.inFlight() }))
      .toEqual({ title, save: "saved", failure: "", switches, arrival: "", inFlight: [] });
    await expect.poll(() => [link()?.disabled, chapterB(workspace.root)?.disabled]).toEqual([false, false]);
    chapterB(workspace.root)!.click();
    await shows("Chapter B", 1);
    // The jump to the Proposal in Chapter A.
    link()!.click();
    await shows("Chapter A", 2);
    await expect.poll(focused).toEqual([PROPOSAL.proposal_id]);
    const jumped = editor().contains(document.activeElement);
    // The press on Chapter B ends the jump. The author comes back to Chapter A. The pointer of the page does not move,
    // so it starts no read of a Chapter in a later test.
    const press = (id: string) => {
      chapter(id).dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
      chapter(id).click();
    };
    press(CHAPTER_B);
    await shows("Chapter B", 3);
    press(CHAPTER);
    await shows("Chapter A", 4);
    const card = () => workspace.root.querySelector(`.block-proposal[data-proposal-id="${PROPOSAL.proposal_id}"]`);
    await expect.poll(card).not.toBeNull();
    await new Promise(requestAnimationFrame);

    expect({ jumped, focused: focused(), editor: editor().contains(document.activeElement),
      unexpected: server.log.unexpected }).toEqual({ jumped: true, focused: [], editor: false, unexpected: [] });
  });

// #2354: the rule of the focus at the open of a Chapter (chapter-open-focus.ts). A key or a press of the author during
// the wait of a jump to a Proposal ends the jump, and a move of the focus by the page keeps the focus where it is.
it.each([
  { act: "types in the composer", go: async (message: HTMLTextAreaElement) => {
    message.focus();
    await userEvent.keyboard("x");
  }, focus: "composer", text: "x" },
  { act: "presses on the page", go: async () => {
    document.body.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
  }, focus: "body", text: "" },
  { act: "has its focus moved to the composer by the page", go: async (message: HTMLTextAreaElement) => {
    message.focus();
  }, focus: "composer", text: "" },
])("opens the Chapter of a Proposal location with no caret and no focus when the author $act during the wait",
  async ({ go, focus, text }) => {
    const server = fakeServer({ reads: [...OPEN_READS, SESSION_READ, chapterRead(CHAPTER_B),
      openProposalsRead(CHAPTER_B), snapshotRead(SWITCH_SNAPSHOT), ...LATER_SWITCH_SNAPSHOTS.map(snapshotRead),
      PROPOSAL_READ, PROPOSAL_B_READ, CONVERSATION_READ, RUN_READ, SOURCES_READ],
    commands: [SESSION_CREATE, SWITCH], assistant: "available", proposalResult: true, proposals: true,
    locationB: true });
    const workspace = await openWorkspace(server, `?conversation=${CONVERSATION}`);
    const link = () => workspace.root.querySelector<HTMLButtonElement>(
      `button[data-proposal-location="${PROPOSAL.operations[0]!.operation_id}"]`);
    const editor = () => workspace.root.querySelector<HTMLElement>("[data-manuscript-editor]")!;
    const message = () => workspace.root.querySelector<HTMLTextAreaElement>('textarea[name="assistant-message"]')!;
    const shows = (title: string, switches: number) => expect.poll(() => ({ ...workspace.shown(),
      switches: server.count(SWITCH), arrival: arrivalFact(workspace.root), inFlight: server.inFlight() }))
      .toEqual({ title, save: "saved", failure: "", switches, arrival: "", inFlight: [] });
    await expect.poll(() => [link()?.disabled, chapterB(workspace.root)?.disabled]).toEqual([false, false]);
    chapterB(workspace.root)!.click();
    await shows("Chapter B", 1);
    server.hold([chapterRead(CHAPTER)]);
    link()!.click();
    await expect.poll(server.inFlight).toEqual([chapterRead(CHAPTER)]);
    await go(message());
    server.release();
    await shows("Chapter A", 2);
    // The editor of the Chapter takes input, with the candidate of the jump.
    await expect.poll(() => [editor().getAttribute("contenteditable"), workspace.root.querySelector(
      `.block-proposal[data-proposal-id="${PROPOSAL.proposal_id}"]`) !== null]).toEqual(["true", true]);
    await new Promise(requestAnimationFrame);

    const active = document.activeElement;
    expect({ editor: editor().contains(active), landed: workspace.root.querySelector(".landing-mark") !== null,
      focused: workspace.root.querySelectorAll("[data-proposal-focused='true']").length,
      focus: active === message() ? "composer" : active === document.body ? "body" : active?.outerHTML.slice(0, 80),
      text: message().value, unexpected: server.log.unexpected })
      .toEqual({ editor: false, landed: false, focused: 0, focus, text, unexpected: [] });
  });

// #2354: a real press on a location leaves the focus on the link, which had it at the choice, so the editor takes the
// caret of the candidate.
it("gives the caret of the candidate to the editor after a real press on its location, with the focus on the link",
  async () => {
    const server = fakeServer({ reads: [...OPEN_READS, SESSION_READ, chapterRead(CHAPTER_B),
      openProposalsRead(CHAPTER_B), snapshotRead(SWITCH_SNAPSHOT), ...LATER_SWITCH_SNAPSHOTS.map(snapshotRead),
      PROPOSAL_READ, PROPOSAL_B_READ, CONVERSATION_READ, RUN_READ, SOURCES_READ],
    commands: [SESSION_CREATE, SWITCH], assistant: "available", proposalResult: true, proposals: true,
    locationB: true });
    const workspace = await openWorkspace(server, `?conversation=${CONVERSATION}`);
    const link = () => workspace.root.querySelector<HTMLButtonElement>(
      `button[data-proposal-location="${PROPOSAL.operations[0]!.operation_id}"]`)!;
    const editor = () => workspace.root.querySelector<HTMLElement>("[data-manuscript-editor]")!;
    const card = () => workspace.root.querySelector(`.block-proposal[data-proposal-id="${PROPOSAL.proposal_id}"]`);
    await expect.poll(() => [link()?.disabled, chapterB(workspace.root)?.disabled]).toEqual([false, false]);
    chapterB(workspace.root)!.click();
    await expect.poll(() => [workspace.shown().title, server.count(SWITCH), server.inFlight()])
      .toEqual(["Chapter B", 1, []]);
    await userEvent.click(link());
    const atChoice = document.activeElement === link();
    await expect.poll(() => [workspace.shown().title, editor().getAttribute("contenteditable"), card() !== null])
      .toEqual(["Chapter A", "true", true]);
    await expect.poll(() => editor().contains(document.activeElement)).toBe(true);

    expect({ atChoice, caret: card()?.contains(getSelection()!.anchorNode),
      focused: card()?.getAttribute("data-proposal-focused"), unexpected: server.log.unexpected })
      .toEqual({ atChoice: true, caret: true, focused: "true", unexpected: [] });
  });

// #2343: a jump to a Proposal shows the landing mark on its candidate one time.
it("marks the candidate of a location click one time", async () => {
  const server = fakeServer({ reads: [...OPEN_READS, SESSION_READ, PROPOSAL_READ, OTHER_READ, ANOTHER_READ,
    CONVERSATION_READ, RUN_READ, SOURCES_READ], commands: [SESSION_CREATE, SWITCH], assistant: "available",
  proposalResult: true, proposals: true, other: true, another: true, runSource: true });
  const workspace = await openWorkspace(server, `?conversation=${CONVERSATION}`);
  const link = () => workspace.root.querySelector<HTMLButtonElement>(
    `button[data-proposal-location="${PROPOSAL.operations[0]!.operation_id}"]`);
  const ready = (proposal: { proposal_id: string }) => workspace.root.querySelector(
    `.block-proposal[data-proposal-id="${proposal.proposal_id}"]`)?.getAttribute("data-proposal-eligibility");
  await expect.poll(() => [link()?.disabled, ...[PROPOSAL, OTHER, ANOTHER].map(ready)])
    .toEqual([false, "eligible", "eligible", "eligible"]);
  await expect.poll(server.inFlight).toEqual([]);
  // Each change of the marked elements, as the names of their marks. A second mark has the other name.
  const marks: string[][] = [];
  const read = () => [...workspace.root.querySelectorAll<HTMLElement>(".landing-mark")]
    .map((element) => [element.dataset.proposalId ?? element.tagName,
      ...[...element.classList].filter((name) => name.startsWith("landing-mark"))].join(" "));
  const watch = new MutationObserver(() => {
    const now = read();
    if (JSON.stringify(now) !== JSON.stringify(marks.at(-1) ?? [])) marks.push(now);
  });
  watch.observe(workspace.root, { subtree: true, childList: true, attributes: true, attributeFilter: ["class"] });

  link()!.click();

  await expect.poll(() => ({ ...workspace.shown(), inFlight: server.inFlight() }))
    .toEqual({ title: "Chapter A", save: "saved", failure: "", inFlight: [] });
  await expect.poll(() => marks.length).toBeGreaterThan(0);
  // No read is open, so only a render of the mark itself can mark again, and each such render ends before the second
  // frame after the mark.
  await new Promise(requestAnimationFrame);
  await new Promise(requestAnimationFrame);
  watch.disconnect();
  expect({ marks, unexpected: server.log.unexpected })
    .toEqual({ marks: [[`${PROPOSAL.proposal_id} landing-mark landing-mark-1`]], unexpected: [] });
});

it("reads only the suggestions after a rejection", async () => {
  const server = fakeServer({ reads: [...OPEN_READS, PROPOSAL_READ, OTHER_READ], commands: [SESSION_CREATE, REJECTION],
    proposals: true, other: true });
  const workspace = await openWorkspace(server);
  const card = () => workspace.root.querySelector(`.block-proposal[data-proposal-id="${PROPOSAL.proposal_id}"]`);
  const otherCard = () => workspace.root.querySelector(`.block-proposal[data-proposal-id="${OTHER.proposal_id}"]`);
  const reject = () => card()?.querySelector<HTMLButtonElement>("button[data-proposal-reject]");
  // #2313: this wait failed one time with no reproduction. At a failure, the error has the two cards, with their
  // attributes and controls, and the editor, so that it tells if the card was not there or its controls were not ready.
  const recorded = (element: Element | null | undefined) => element === null || element === undefined ? null
    : Object.fromEntries([...element.attributes].map(({ name, value }) => [name, value]));
  const cardRecord = (shown: Element | null) => shown === null ? null : { ...recorded(shown),
    controls: [...shown.querySelectorAll("button")].map((button) => ({ text: button.textContent,
      disabled: button.disabled, ...recorded(button) })) };
  await expect.poll(() => ({ reject: reject()?.disabled, other: otherCard() !== null }))
    .toEqual({ reject: false, other: true }).catch((error: unknown) => {
      const record = { card: cardRecord(card()), otherCard: cardRecord(otherCard()),
        editor: recorded(workspace.root.querySelector("[contenteditable]")), shown: workspace.shown() };
      throw new Error(`${String(error)}\nThe cards and the editor at the end of the wait: ${JSON.stringify(record)}`,
        { cause: error });
    });
  const before = server.log.started.length;

  reject()!.click();

  await expect.poll(card).toBeNull();
  // The Chapter text does not change, so the page reads the open suggestions again: the list and each Proposal. It
  // reads no Project, list of Projects, Chapter, Editor Session, or tree. The other suggestion stays.
  const later = () => [...new Set(server.log.started.slice(server.log.started.indexOf(REJECTION, before) + 1)
    .filter((entry) => entry !== CHALLENGE && entry !== STATISTICS))].sort();
  const expected = [openProposalsRead(CHAPTER), PROPOSAL_READ, OTHER_READ].sort();
  await settledRequests(server, later, expected);
  const screen = () => ({ ...workspace.shown(), other: otherCard() !== null });
  const shown = { title: "Chapter A", save: "saved", failure: "", other: true };
  await expect.poll(screen).toEqual(shown);
  expect({ ...screen(), later: later(), unexpected: server.log.unexpected })
    .toEqual({ ...shown, later: expected, unexpected: [] });
});

it("opens the Project again after a rejection that found a changed Chapter Head", async () => {
  const server = fakeServer({ reads: [...OPEN_READS, PROPOSAL_READ, SESSION_READ], commands: [SESSION_CREATE, REJECTION],
    proposals: true, rejection: "conflicted" });
  const workspace = await openWorkspace(server);
  const reject = () => workspace.root.querySelector<HTMLButtonElement>(
    `.block-proposal[data-proposal-id="${PROPOSAL.proposal_id}"] button[data-proposal-reject]`);
  await expect.poll(() => reject()?.disabled).toBe(false);
  const before = server.log.started.length;
  const steps = await expectReopenSteps(server, REJECTION, CHAPTER);

  // Another tab changed the Chapter text, so the Server finds a changed Chapter Head.
  reject()!.click();
  await steps();

  const revision = () => workspace.root.querySelector("[data-authoritative-revision-id]")
    ?.getAttribute("data-authoritative-revision-id");
  await expect.poll(() => ({ ...workspace.shown(), revision: revision() }))
    .toEqual({ title: "Chapter A", save: "saved", failure: "", revision: EDITED_REVISION });
  expect({ open: openReads(server.log.started.slice(before)).sort(), unexpected: server.log.unexpected })
    .toEqual({ open: [LIST, PROJECT_READ].sort(), unexpected: [] });
});

it("opens the Project again after a rejection that the Server refused because another tab applied it", async () => {
  const server = fakeServer({ reads: [...OPEN_READS, PROPOSAL_READ, SESSION_READ], commands: [SESSION_CREATE, REJECTION],
    proposals: true, rejection: "refused" });
  const workspace = await openWorkspace(server);
  const reject = () => workspace.root.querySelector<HTMLButtonElement>(
    `.block-proposal[data-proposal-id="${PROPOSAL.proposal_id}"] button[data-proposal-reject]`);
  await expect.poll(() => reject()?.disabled).toBe(false);
  const before = server.log.started.length;

  reject()!.click();

  // The page shows the current Chapter text, which has the applied Operation.
  const revision = () => workspace.root.querySelector("[data-authoritative-revision-id]")
    ?.getAttribute("data-authoritative-revision-id");
  await expect.poll(() => ({ ...workspace.shown(), revision: revision() }))
    .toEqual({ title: "Chapter A", save: "saved", failure: "", revision: ACCEPTED_REVISION });
  const open = () => openReads(server.log.started.slice(before)).sort();
  await settledRequests(server, open, [LIST, PROJECT_READ].sort());
  expect({ open: open(), unexpected: server.log.unexpected })
    .toEqual({ open: [LIST, PROJECT_READ].sort(), unexpected: [] });
});

/** The reads after a settled command start together in an order that changes, so a test compares them sorted. */
const sorted = (entries: string[]) => [...entries].sort();
/** The reads of a reopen after a decision: the Chapter, the Project, the list, and the panels. */
const REOPEN_AFTER_DECISION = [chapterRead(CHAPTER), PROJECT_READ, LIST, TREE, `GET ${P}/activity`, STATISTICS];

it.each([
  // After the command, the requests have no read that repeats a read of the same decision (#1937). The new editor part
  // does not read the accepted Proposal: its list does not have it, and its Acceptance is settled (#2105).
  { decision: "acceptance", command: ACCEPTANCE, button: "accept", reads: [...OPEN_READS, PROPOSAL_READ, SESSION_READ],
    settled: (root: HTMLElement) => root.querySelector("[data-authoritative-revision-id]")
      ?.getAttribute("data-authoritative-revision-id") === ACCEPTED_REVISION,
    after: [...REOPEN_AFTER_DECISION, SESSION_READ, openProposalsRead(CHAPTER)] },
  { decision: "rejection", command: REJECTION, button: "reject", reads: [...OPEN_READS, PROPOSAL_READ],
    settled: (root: HTMLElement) => root.querySelector(`.block-proposal[data-proposal-id="${PROPOSAL.proposal_id}"]`)
      === null,
    after: [openProposalsRead(CHAPTER), PROPOSAL_READ] },
])("sends the $decision of a Proposal Operation with no Proposal read before it", async ({ command, button, reads, settled,
  after }) => {
  const server = fakeServer({ reads, commands: [SESSION_CREATE, command], proposals: true, acceptance: "applied" });
  const workspace = await openWorkspace(server);
  const control = () => workspace.root.querySelector<HTMLButtonElement>(
    `.block-proposal[data-proposal-id="${PROPOSAL.proposal_id}"] button[data-proposal-${button}]`);
  await expect.poll(() => control()?.disabled).toBe(false);
  await expect.poll(server.inFlight).toEqual([]);
  const from = server.log.started.length;
  server.hold([command]);

  control()!.click();

  // The fake holds the command, so the log has each request from the click to the command.
  await expect.poll(() => server.count(command)).toBe(1);
  expect(server.log.started.slice(from)).toEqual([CHALLENGE, command]);
  server.releaseOnly([command]);
  await expect.poll(() => settled(workspace.root)).toBe(true);
  // A read of the reopen can start only after another read answers, so the page can have no request in flight
  // before the last read starts. Wait for the expected reads, then for their end (#2013).
  const afterCommand = () => sorted(server.log.started.slice(from + 2));
  await expect.poll(afterCommand).toEqual(sorted(after));
  await expect.poll(server.inFlight).toEqual([]);
  expect({ after: afterCommand(), unexpected: server.log.unexpected })
    .toEqual({ after: sorted(after), unexpected: [] });
});

const REFUSED_REJECTION = "此次拒绝未生效，请检查当前候选文字。";
/** The requests of a refused rejection: the read of the list and the Proposal before the reopen, the reopen, and the
 * read of the list at the end of the decision (decision 6 of #1900), as after a refused acceptance. */
const REFUSED_LATER = [CHALLENGE, REJECTION, openProposalsRead(CHAPTER), PROPOSAL_READ, ...REOPEN_AFTER_DECISION,
  SESSION_READ, openProposalsRead(CHAPTER)];

/**
 * Holds the reopen after a refused rejection until the list read and the Proposal read of the decision started, and then
 * releases it. So the refresh of the decision and its end are two renders, as on a quiet host, also when each task
 * starts late (issue 2313). On a slow host the two can be one render with one list read; no test covers that order.
 */
async function reopenAfterDecisionReads(server: ReturnType<typeof fakeServer>, from: number) {
  try {
    await expect.poll(() => ({ reopen: server.inFlight().filter((name) => reopenReads(CHAPTER).includes(name)),
      decision: [openProposalsRead(CHAPTER), PROPOSAL_READ]
        .every((name) => server.log.started.slice(from).includes(name)) }))
      .toEqual({ reopen: sorted(reopenReads(CHAPTER)), decision: true });
  } finally {
    server.release();
  }
}

/** The suggestion card of the Proposal, its status, and the Chapter revision and text that the page shows. */
function proposalView(root: HTMLElement) {
  const card = () => root.querySelector<HTMLElement>(`.block-proposal[data-proposal-id="${PROPOSAL.proposal_id}"]`);
  return { card, reject: () => card()?.querySelector<HTMLButtonElement>("button[data-proposal-reject]"),
    status: () => root.querySelector(`[data-proposal-decision="${PROPOSAL.proposal_id}"]`)?.textContent ?? null,
    revision: () => root.querySelector("[data-authoritative-revision-id]")?.getAttribute("data-authoritative-revision-id"),
    // The blocks of the Chapter text, with no suggestion card.
    text: () => [...root.querySelector("[data-manuscript-editor]")?.children ?? []]
      .filter((block) => !block.classList.contains("block-proposal")).map((block) => block.textContent) };
}

it("shows the sentence of a refused rejection of an earlier Proposal revision under the current revision, and the next"
  + " rejection sends the current revision", async () => {
  const server = fakeServer({ reads: [...OPEN_READS, PROPOSAL_READ, SESSION_READ], commands: [SESSION_CREATE, REJECTION],
    proposals: true });
  const workspace = await openWorkspace(server);
  const view = proposalView(workspace.root);
  await expect.poll(() => view.reject()?.disabled).toBe(false);
  await expect.poll(server.inFlight).toEqual([]);
  const shownText = ["Base"];
  await expect.poll(view.text).toEqual(shownText);
  // Another tab edits the candidate text: the Proposal has a new revision.
  server.decideElsewhere("revised");
  const from = server.log.started.length;
  // The test controls the order of the reads of the decision and of the reopen (issue 2313).
  server.holdAfter(REJECTION, reopenReads(CHAPTER));

  view.reject()!.click();

  await reopenAfterDecisionReads(server, from);
  await expect.poll(() => ({ status: view.status(), revision: view.card()?.getAttribute("data-proposal-revision-id"),
    text: view.card()?.textContent?.includes(REVISED_TEXT),
    earlierText: view.card()?.textContent?.includes(PROPOSAL.candidate_text) })).toEqual({ status: REFUSED_REJECTION,
    revision: REVISED_PROPOSAL.revision_id, text: true, earlierText: false });
  const refusedRequests = () => sorted(server.log.started.slice(from));
  await settledRequests(server, refusedRequests, sorted(REFUSED_LATER));
  const refused = refusedRequests();
  await expect.poll(() => ({ ...workspace.shown(), revision: view.revision(), text: view.text(),
    status: view.status() })).toEqual({ title: "Chapter A", save: "saved", failure: "", revision: REVISION,
    text: shownText, status: REFUSED_REJECTION });
  await expect.poll(() => view.reject()?.disabled).toBe(false);
  view.reject()!.click();

  // The card goes at the click (ADR 0123), so the test waits also for the command.
  await expect.poll(() => ({ card: view.card(), sent: server.log.rejectedRevisions.length }))
    .toEqual({ card: null, sent: 2 });
  expect({ revisions: server.log.rejectedRevisions, refused, unexpected: server.log.unexpected }).toEqual({
    revisions: [PROPOSAL.revision_id, REVISED_PROPOSAL.revision_id], refused: sorted(REFUSED_LATER),
    unexpected: [] });
});

it("shows no card and no sentence after a refused rejection when another tab rejected the Operation, and keeps the"
  + " Chapter text", async () => {
  const server = fakeServer({ reads: [...OPEN_READS, PROPOSAL_READ, SESSION_READ], commands: [SESSION_CREATE, REJECTION],
    proposals: true });
  const workspace = await openWorkspace(server);
  const view = proposalView(workspace.root);
  await expect.poll(() => view.reject()?.disabled).toBe(false);
  await expect.poll(server.inFlight).toEqual([]);
  const shownText = ["Base"];
  await expect.poll(view.text).toEqual(shownText);
  server.decideElsewhere("rejected");
  const from = server.log.started.length;
  // The test controls the order of the reads of the decision and of the reopen (issue 2313).
  server.holdAfter(REJECTION, reopenReads(CHAPTER));

  view.reject()!.click();

  await reopenAfterDecisionReads(server, from);
  await expect.poll(() => ({ status: view.status(), card: view.card() })).toEqual({ status: null, card: null });
  await settledRequests(server, () => sorted(server.log.started.slice(from)), sorted(REFUSED_LATER));
  // With no open suggestion of this Proposal, the view does not read it again: the read before the reopen is of the
  // same decision and has the Rejection of the other tab (#1937). The complete list does not have the Proposal, so the
  // status of the settled Rejection does not show (#2105).
  const screen = () => ({ ...workspace.shown(), revision: view.revision(), text: view.text(), status: view.status() });
  const expected = { title: "Chapter A", save: "saved", failure: "", revision: REVISION, text: shownText,
    status: null };
  await expect.poll(screen).toEqual(expected);
  expect({ ...screen(), later: sorted(server.log.started.slice(from)), unexpected: server.log.unexpected })
    .toEqual({ ...expected, later: sorted(REFUSED_LATER), unexpected: [] });
});

/** The status of an accepted Proposal whose Acceptance record the Local Edit Journal keeps. */
const UNCONFIRMED_APPLIED = "正文已变化；此次接受结果尚未确认。请重试同一操作。";

/**
 * Waits until the editor part checked the Acceptance records of the Local Edit Journal and no request is in flight. A
 * second open starts before the end of that check, and the status shows only after it.
 */
async function journalChecked(root: HTMLElement, server: ReturnType<typeof fakeServer>) {
  await expect.poll(() => root.querySelector(`[data-proposal-decision="${PROPOSAL.proposal_id}"]`)?.textContent)
    .toBe(`${UNCONFIRMED_APPLIED}重试接受`);
  await expect.poll(server.inFlight).toEqual([]);
}

it("opens the Project again one time after an applied acceptance", async () => {
  const server = fakeServer({ reads: [...OPEN_READS, PROPOSAL_READ, SESSION_READ], commands: [SESSION_CREATE, ACCEPTANCE],
    proposals: true, acceptance: "applied" });
  const workspace = await openWorkspace(server);
  const accept = () => workspace.root.querySelector<HTMLButtonElement>(
    `.block-proposal[data-proposal-id="${PROPOSAL.proposal_id}"] button[data-proposal-accept]`);
  await expect.poll(() => accept()?.disabled).toBe(false);
  const before = server.log.started.length;
  const steps = await expectReopenSteps(server, ACCEPTANCE, CHAPTER);

  accept()!.click();
  await steps();

  const revision = () => workspace.root.querySelector("[data-authoritative-revision-id]")
    ?.getAttribute("data-authoritative-revision-id");
  await expect.poll(revision).toBe(ACCEPTED_REVISION);
  // The settled Acceptance removed its record, so the editor opens for input after the check of the Journal.
  await expect.poll(() => workspace.root.querySelector("[data-manuscript-editor]")?.getAttribute("contenteditable"))
    .toBe("true");
  await expect.poll(server.inFlight).toEqual([]);
  const later = server.log.started.slice(before);
  expect({ open: openReads(later).sort(), revision: revision(), unexpected: server.log.unexpected })
    .toEqual({ open: [LIST, PROJECT_READ].sort(), revision: ACCEPTED_REVISION, unexpected: [] });
});

// The view does not read the accepted Proposal: its list does not have it, and its Acceptance is settled (#2105).
const VIEW_READS = [openProposalsRead(CHAPTER), STATISTICS, TREE, ACTIVITY_READ];
/**
 * The requests from `before`: the first `steps` requests in their order, and then the reads of the view sorted, because
 * they start at the same time.
 */
function stepsThenView(server: ReturnType<typeof fakeServer>, before: number, steps: number) {
  const requests = server.log.started.slice(before);
  return { steps: requests.slice(0, steps), view: requests.slice(steps).sort() };
}
it("shows an applied acceptance whose response has the Editor Session state with the Challenge and the command only, "
  + "and opens the editor for input while the reads of the view wait", async () => {
  const server = fakeServer({ reads: [...OPEN_READS, PROPOSAL_READ], commands: [SESSION_CREATE, ACCEPTANCE],
    proposals: true, acceptance: "applied", responseState: true });
  const served = server.fetchImpl;
  let response: Parameters<typeof acceptedProjectState>[1] | undefined;
  server.fetchImpl = async (input, init) => {
    const answer = await served(input, init);
    if (String(input).endsWith("/acceptances")) response = await answer.clone().json() as typeof response;
    return answer;
  };
  const workspace = await openWorkspace(server);
  const opened = workspace.state;
  if (opened.kind !== "project-ready" || opened.editor.kind !== "editor-ready") throw new Error("No editor");
  const accept = () => workspace.root.querySelector<HTMLButtonElement>(
    `.block-proposal[data-proposal-id="${PROPOSAL.proposal_id}"] button[data-proposal-accept]`);
  await expect.poll(() => accept()?.disabled).toBe(false);
  const before = server.log.started.length;
  server.holdAfter(ACCEPTANCE, VIEW_READS);

  accept()!.click();

  const shown = () => ({ revision: workspace.root.querySelector("[data-authoritative-revision-id]")
    ?.getAttribute("data-authoritative-revision-id"),
  editable: workspace.root.querySelector("[data-manuscript-editor]")?.getAttribute("contenteditable") });
  await expect.poll(() => server.held()).toBe(VIEW_READS.length);
  // The settled Acceptance holds no local decision, so the editor waits for no read (#2105).
  await expect.poll(shown).toEqual({ revision: ACCEPTED_REVISION, editable: "true" });
  expect(server.held()).toBe(VIEW_READS.length);
  server.release();
  await expect.poll(server.inFlight).toEqual([]);
  // Each request from the click: the Challenge and the command, in this order. The reads of the view start after
  // them at the same time. No read of the Project, the Chapter, the Editor Session, or the Proposal follows.
  const requests = server.log.started.slice(before);
  expect({ steps: requests.slice(0, 2), view: requests.slice(2).sort(), unexpected: server.log.unexpected,
    shown: shown() }).toEqual({ steps: [CHALLENGE, ACCEPTANCE], view: [...VIEW_READS].sort(), unexpected: [],
    shown: { revision: ACCEPTED_REVISION, editable: "true" } });
  // With the earlier base back in the Journal, the response again gives a state that keeps the listed Chapters.
  const metadata = opened.editor.database.transaction("metadata", "readwrite");
  metadata.objectStore("metadata").put({ key: `active_base:${opened.editor.partition.journal_partition_id}`, value: opened.editor.session.base_snapshot });
  await new Promise((resolve) => { metadata.oncomplete = resolve; });
  const listed = new Set([CHAPTER, CHAPTER_B]);
  const installed = await acceptedProjectState({ ...opened, editor: { ...opened.editor, listedChapters: listed } },
    response!);
  expect(installed?.editor.kind === "editor-ready" && installed.editor.listedChapters).toBe(listed);
});

// #1958 step 1: each request from the click on Accept to the first accepted key, for an Acceptance that the response
// settles as applied, with no other open Proposal of the Chapter and with two other open Proposals of the Chapter. The
// fake holds each read that starts after the command, so the key shows if the editor waits for one of them.
it.each([["no other open Proposal", false], ["two other open Proposals of the Chapter", true]] as const)(
  "accepts the first key after an applied acceptance while each read after the command waits: %s",
  async (_name, others) => {
    const server = fakeServer({ reads: [...OPEN_READS, PROPOSAL_READ, OTHER_READ, ANOTHER_READ],
      commands: [SESSION_CREATE, ACCEPTANCE], proposals: true, acceptance: "applied", responseState: true,
      other: others, another: others, ownParagraphs: others });
    // The idle timer of the Author Edit waits, so the typed key stays in the Journal.
    const timers: ChallengeAdmissionTimers = {
      setTimeoutImpl: (callback, timeout) => timeout === AUTHOR_EDIT_BATCH_IDLE_MS ? -1
        : globalThis.setTimeout(callback, timeout),
      clearTimeoutImpl: (timer) => { if (timer !== -1) globalThis.clearTimeout(timer); },
    };
    const workspace = await openWorkspace(server, "", timers);
    const accept = () => workspace.root.querySelector<HTMLButtonElement>(
      `.block-proposal[data-proposal-id="${PROPOSAL.proposal_id}"] button[data-proposal-accept]`);
    await expect.poll(() => accept()?.disabled).toBe(false);
    await expect.poll(server.inFlight).toEqual([]);
    const before = server.log.started.length;
    const reads = [...VIEW_READS, PROPOSAL_READ, OTHER_READ, ANOTHER_READ, PROJECT_READ, LIST, PROTOCOL, SESSION_READ,
      chapterRead(CHAPTER)];
    server.holdAfter(ACCEPTANCE, reads);

    accept()!.click();

    const editor = () => workspace.root.querySelector<HTMLElement>("[data-manuscript-editor]");
    // The editor of the accepted Revision accepts input.
    await expect.poll(() => [workspace.root.querySelector("[data-authoritative-revision-id]")
      ?.getAttribute("data-authoritative-revision-id"), editor()?.getAttribute("contenteditable")])
      .toEqual([ACCEPTED_REVISION, "true"]);
    // The activity read starts after a read of the Journal, so the test waits until the fake holds each view read.
    await expect.poll(server.held).toBe(VIEW_READS.length);
    const startedAtInput = server.log.started.slice(before);
    const editableAtInput = editor()?.getAttribute("contenteditable");
    focusManuscriptEnd(editor()!, window);
    await applyTrustedInput({ operation: "insert_text", text: "雨" });
    // The last paragraph has no Proposal. The cards of the other Proposals stay after their own paragraphs (#2604).
    const last = () => [...editor()?.querySelectorAll(":scope > p") ?? []].at(-1)?.textContent;
    await expect.poll(() => last()?.endsWith("雨")).toBe(true);
    // The key is accepted when the Journal has its record.
    const typed = async () => {
      const journal = await requestResult(indexedDB.open(server.scenario.journalName)) as IDBDatabase;
      try {
        const rows = await requestResult(journal.transaction("intents").objectStore("intents").getAll());
        return (rows as { input_origin?: string }[]).filter((row) => row.input_origin === "typing").length;
      } finally { journal.close(); }
    };
    await expect.poll(typed).toBe(1);
    const records = await typed();
    // The view reads end. With other open Proposals, the display then reads each of them, and the editor takes a key
    // while those reads wait.
    server.release();
    const later = others ? [ANOTHER_READ, OTHER_READ].sort() : [];
    await expect.poll(() => sorted(server.log.started.slice(before + startedAtInput.length))).toEqual(later);
    await expect.poll(server.held).toBe(later.length);
    await applyTrustedInput({ operation: "insert_text", text: "夜" });
    await expect.poll(() => last()?.endsWith("雨夜")).toBe(true);
    server.release();
    await expect.poll(server.inFlight).toEqual([]);
    expect({ steps: startedAtInput.slice(0, 2), heldAtInput: startedAtInput.slice(2).sort(),
      editableAtInput, records, authorEdits: server.log.started.filter((name) => name === AUTHOR_EDITS).length,
      editable: editor()?.getAttribute("contenteditable"), unexpected: server.log.unexpected }).toEqual({
      steps: [CHALLENGE, ACCEPTANCE], heldAtInput: [...VIEW_READS].sort(), editableAtInput: "true", records: 1,
      authorEdits: 0, editable: "true", unexpected: [] });
  });

// Another tab renamed the Project before the Acceptance (#1967). The response has the new title and no Project
// revision, so the acceptance takes no Project field. The Activity read that the acceptance starts gives the event of the
// rename, and the Project read after it gives the new title and revision.
it("shows the title of a Project rename in another tab after an applied acceptance, from the Project read after the "
  + "Activity read that the acceptance starts, and the next rename names the current revision", async () => {
  const server = fakeServer({ reads: [...OPEN_READS, PROPOSAL_READ], commands: [SESSION_CREATE, ACCEPTANCE,
    PROJECT_RENAME], proposals: true, acceptance: "applied", responseState: true });
  const workspace = await openWorkspace(server);
  const accept = () => workspace.root.querySelector<HTMLButtonElement>(
    `.block-proposal[data-proposal-id="${PROPOSAL.proposal_id}"] button[data-proposal-accept]`);
  await expect.poll(() => accept()?.disabled).toBe(false);
  const before = server.log.started.length;
  server.renameElsewhere("Project A, other tab");
  server.announce();

  accept()!.click();

  const shown = () => ({ heading: projectHeading(workspace.root), revision: workspace.root
    .querySelector("[data-authoritative-revision-id]")?.getAttribute("data-authoritative-revision-id"),
  editable: workspace.root.querySelector("[data-manuscript-editor]")?.getAttribute("contenteditable") });
  await expect.poll(shown).toEqual({ heading: "Project A, other tab", revision: ACCEPTED_REVISION, editable: "true" });
  // The Challenge and the command, in this order, with no list read. The reads of the view start after them, and the
  // Project read follows their Activity read.
  const requests = () => stepsThenView(server, before, 2);
  const expected = { steps: [CHALLENGE, ACCEPTANCE], view: [...VIEW_READS, PROJECT_READ].sort() };
  await settledRequests(server, requests, expected);
  const started = server.log.started.slice(before);
  expect({ ...requests(), projectReadAfterActivity: started.indexOf(PROJECT_READ) > started.indexOf(ACTIVITY_READ),
    unexpected: server.log.unexpected }).toEqual({ ...expected, projectReadAfterActivity: true, unexpected: [] });

  await renameProject(workspace.root, "Project A, renamed");
  expect({ revisions: server.projectRenames, unexpected: server.log.unexpected })
    .toEqual({ revisions: ["2"], unexpected: [] });
});

// This tab renamed the Project, and another tab renamed it back to the title of the last open of this tab. The
// acceptance keeps the title of this tab: only the Project read after the Activity read has a newer revision.
it("shows the title of a rename back in another tab after an applied acceptance, from the Project read after the "
  + "Activity read that the acceptance starts", async () => {
  const server = fakeServer({ reads: [...OPEN_READS, PROPOSAL_READ], commands: [SESSION_CREATE, ACCEPTANCE,
    PROJECT_RENAME], proposals: true, acceptance: "applied", responseState: true });
  const workspace = await openWorkspace(server);
  const accept = () => workspace.root.querySelector<HTMLButtonElement>(
    `.block-proposal[data-proposal-id="${PROPOSAL.proposal_id}"] button[data-proposal-accept]`);
  await expect.poll(() => accept()?.disabled).toBe(false);
  await renameProject(workspace.root, "Project A, renamed");
  server.renameElsewhere("Project A");
  server.announce();
  const before = server.log.started.length;
  server.holdAfter(ACCEPTANCE, [ACTIVITY_READ]);

  accept()!.click();

  const shown = () => ({ heading: projectHeading(workspace.root), revision: workspace.root
    .querySelector("[data-authoritative-revision-id]")?.getAttribute("data-authoritative-revision-id") });
  await expect.poll(() => server.held()).toBe(1);
  await expect.poll(shown).toEqual({ heading: "Project A, renamed", revision: ACCEPTED_REVISION });
  server.release();
  await expect.poll(shown).toEqual({ heading: "Project A", revision: ACCEPTED_REVISION });
  const requests = () => stepsThenView(server, before, 2);
  const expected = { steps: [CHALLENGE, ACCEPTANCE], view: [...VIEW_READS, PROJECT_READ].sort() };
  await settledRequests(server, requests, expected);
  expect({ ...requests(), unexpected: server.log.unexpected }).toEqual({ ...expected, unexpected: [] });

  await renameProject(workspace.root, "Project A, renamed again");
  expect({ revisions: server.projectRenames, unexpected: server.log.unexpected })
    .toEqual({ revisions: ["1", "3"], unexpected: [] });
});

// Each check of the Editor Session state in an Acceptance response refuses it, and the page opens the Project again.
it.each([["another Editor Session", "other_session"], ["the earlier base of the editor", "earlier_base"],
  ["the new base with the Snapshot identity of the earlier base", "earlier_snapshot"],
  ["a Project whose Current Chapter is another Chapter", "other_chapter"], ["another Project", "other_project"]] as const)(
  "opens the Project again after an applied acceptance whose response has the state of %s", async (_name, served) => {
    const server = fakeServer({ reads: [...OPEN_READS, PROPOSAL_READ, SESSION_READ],
      commands: [SESSION_CREATE, ACCEPTANCE], proposals: true, acceptance: "applied", responseState: served });
    const workspace = await openWorkspace(server);
    const accept = () => workspace.root.querySelector<HTMLButtonElement>(
      `.block-proposal[data-proposal-id="${PROPOSAL.proposal_id}"] button[data-proposal-accept]`);
    await expect.poll(() => accept()?.disabled).toBe(false);
    const before = server.log.started.length;

    accept()!.click();

    const revision = () => workspace.root.querySelector("[data-authoritative-revision-id]")
      ?.getAttribute("data-authoritative-revision-id");
    await expect.poll(revision).toBe(ACCEPTED_REVISION);
    await expect.poll(() => workspace.root.querySelector("[data-manuscript-editor]")?.getAttribute("contenteditable"))
      .toBe("true");
    const open = () => openReads(server.log.started.slice(before)).sort();
    await settledRequests(server, open, [LIST, PROJECT_READ].sort());
    expect({ open: open(), unexpected: server.log.unexpected })
      .toEqual({ open: [LIST, PROJECT_READ].sort(), unexpected: [] });
  });

it("opens the Project again after an applied acceptance whose response has the state, when the Journal has another "
  + "base", async () => {
  const server = fakeServer({ reads: [...OPEN_READS, PROPOSAL_READ, SESSION_READ],
    commands: [SESSION_CREATE, ACCEPTANCE], proposals: true, acceptance: "applied", responseState: true });
  const workspace = await openWorkspace(server);
  const accept = () => workspace.root.querySelector<HTMLButtonElement>(
    `.block-proposal[data-proposal-id="${PROPOSAL.proposal_id}"] button[data-proposal-accept]`);
  await expect.poll(() => accept()?.disabled).toBe(false);
  const before = server.log.started.length;
  server.hold([ACCEPTANCE]);

  accept()!.click();
  await expect.poll(() => server.held()).toBe(1);
  // While the Acceptance runs, the active base of the Journal changes to a base that the editor did not check.
  const database = await requestResult(indexedDB.open(server.scenario.journalName));
  const metadata = database.transaction("metadata", "readwrite").objectStore("metadata");
  const [stored] = (await requestResult(metadata.getAll()) as { key: string; value: { snapshot_id: string } }[])
    .filter(({ key }) => key.startsWith("active_base:"));
  await requestResult(metadata.put({ ...stored!, value: { ...stored!.value, snapshot_id: LATER_SESSION } }));
  database.close();
  server.release();

  await expect.poll(server.inFlight).toEqual([]);
  await expect.poll(() => openReads(server.log.started.slice(before)).sort()).toEqual([LIST, PROJECT_READ].sort());
  expect(server.log.unexpected).toEqual([]);
});

it("opens the Project one time after an applied acceptance whose response was lost", async () => {
  const server = fakeServer({ reads: [...OPEN_READS, PROPOSAL_READ, SESSION_READ], commands: [SESSION_CREATE, ACCEPTANCE],
    proposals: true, acceptance: "applied", lost: [ACCEPTANCE] });
  const workspace = await openWorkspace(server);
  const accept = () => workspace.root.querySelector<HTMLButtonElement>(
    `.block-proposal[data-proposal-id="${PROPOSAL.proposal_id}"] button[data-proposal-accept]`);
  await expect.poll(() => accept()?.disabled).toBe(false);
  const before = server.log.started.length;

  accept()!.click();

  // The page cannot know the result, so it opens the Project with each check of the first open.
  const revision = () => workspace.root.querySelector("[data-authoritative-revision-id]")
    ?.getAttribute("data-authoritative-revision-id");
  await expect.poll(revision).toBe(ACCEPTED_REVISION);
  await journalChecked(workspace.root, server);
  const open = () => openReads(server.log.started.slice(before)).sort();
  await settledRequests(server, open, [PROTOCOL, LIST, PROJECT_READ].sort());
  expect({ open: open(), revision: revision(),
    unexpected: server.log.unexpected }).toEqual({ open: [PROTOCOL, LIST, PROJECT_READ].sort(),
    revision: ACCEPTED_REVISION, unexpected: [] });
});

it("opens the Project again when a reload read the Chapter before the Server applied a lost acceptance", async () => {
  const server = fakeServer({ reads: [...OPEN_READS, PROPOSAL_READ, SESSION_READ], commands: [SESSION_CREATE, ACCEPTANCE],
    proposals: true, acceptance: "late", lost: [ACCEPTANCE] });
  const workspace = await openWorkspace(server);
  const accept = () => workspace.root.querySelector<HTMLButtonElement>(
    `.block-proposal[data-proposal-id="${PROPOSAL.proposal_id}"] button[data-proposal-accept]`);
  await expect.poll(() => accept()?.disabled).toBe(false);
  accept()!.click();
  // The page cannot know the result, so it opens the Project again and offers the same Acceptance again.
  await expect.poll(() => workspace.root.querySelector(`[data-proposal-decision="${PROPOSAL.proposal_id}"]`)
    ?.textContent).toBe("接受结果暂不可确认。请刷新检查，或重试同一操作。重试接受");
  await expect.poll(server.inFlight).toEqual([]);
  const before = server.log.started.length;

  // The author reloads the page. The Server applies the Acceptance after the reload read the Chapter.
  server.applyLate(); // The test names the moment, not the order of the requests of the first view (issue 2313).
  const reloaded = await reloadWorkspace(server);

  const revision = () => reloaded.querySelector("[data-authoritative-revision-id]")
    ?.getAttribute("data-authoritative-revision-id");
  await expect.poll(revision).toBe(ACCEPTED_REVISION);
  await journalChecked(reloaded, server);
  const open = () => openReads(server.log.started.slice(before)).sort();
  await settledRequests(server, open, [PROTOCOL, LIST, LIST, PROJECT_READ, PROJECT_READ].sort());
  expect({ open: open(), revision: revision(),
    // The reload opens the Project with each check of the first open. The Journal finds the applied Acceptance, which
    // the editor does not show, so the page reopens the Project after it.
    unexpected: server.log.unexpected }).toEqual({ open: [PROTOCOL, LIST, LIST, PROJECT_READ, PROJECT_READ].sort(),
    revision: ACCEPTED_REVISION, unexpected: [] });
});

it.each([
  { event: "no Proposal change", fact: "true" },
  { event: "a new Proposal of a Run", fact: "false" },
  // A refused decision does not change the list of Chapter A, but another tab can have changed a Proposal.
  { event: "a refused decision", fact: "false" },
])("keeps the fact of no open suggestion in the copy of Chapter B only with $event (ADR 0105)", async ({ event, fact }) => {
  const decision = event === "a refused decision";
  const server = fakeServer({ reads: [...OPEN_READS, SESSION_READ, PROPOSAL_READ, CONVERSATION_READ, RUN_READ,
    SOURCES_READ, chapterRead(CHAPTER_B), openProposalsRead(CHAPTER_B)],
  commands: [SESSION_CREATE, SWITCH, ...(decision ? [ACCEPTANCE] : [])], proposals: decision, acceptance: "refused",
  assistant: "available", proposalResult: event === "a new Proposal of a Run" });
  // The stay timer of the pointer waits until the test runs it. Each other timer is a real timer.
  const stays: { callback: () => void; cleared: boolean; fired?: boolean }[] = [];
  const timers: ChallengeAdmissionTimers = {
    setTimeoutImpl: (callback, timeout) => timeout === POINTER_STAY_MS
      ? -stays.push({ callback, cleared: false }) : globalThis.setTimeout(callback, timeout),
    clearTimeoutImpl: (timer) => {
      if (typeof timer === "number" && timer < 0) stays[-timer - 1]!.cleared = true;
      else globalThis.clearTimeout(timer);
    },
  };
  server.hold([RUN_READ]);
  const workspace = await openWorkspace(server, decision ? "" : `?conversation=${CONVERSATION}`, timers);
  const chapterB = () => workspace.root.querySelector<HTMLButtonElement>(`.tree-panel button[data-chapter-id="${CHAPTER_B}"]`)!;
  const pointer = (type: "pointerover" | "pointerout") => chapterB().dispatchEvent(new PointerEvent(type, { bubbles: true }));
  // The contents read Chapter B at the pointer only in a tab with a ready editor. A new stay stops the stay before it.
  const waiting = () => stays.filter((timer) => !timer.cleared && timer.fired !== true);
  await expect.poll(() => {
    if (chapterB() !== null) pointer("pointerover");
    return waiting().length;
  }).toBe(1);
  stays.at(-1)!.fired = true;
  stays.at(-1)!.callback();
  pointer("pointerout");
  // A Chapter with a copy starts no stay timer.
  await expect.poll(() => {
    pointer("pointerover");
    const started = stays.filter((timer) => !timer.cleared && timer.fired !== true).length;
    pointer("pointerout");
    return started;
  }).toBe(0);

  if (decision) {
    const accept = () => workspace.root.querySelector<HTMLButtonElement>(
      `.block-proposal[data-proposal-id="${PROPOSAL.proposal_id}"] button[data-proposal-accept]`);
    await expect.poll(() => accept()?.disabled).toBe(false);
    accept()!.click();
    await expect.poll(() => server.count(ACCEPTANCE) === 1 && accept()?.disabled === false
      && server.inFlight().length === 0).toBe(true);
  } else {
    server.release();
    // The editor reads the Proposal after the assistant panel gives it.
    await expect.poll(() => server.count(event === "no Proposal change" ? RUN_READ : PROPOSAL_READ) === 1
      && server.inFlight().length === 0).toBe(true);
  }
  server.hold([chapterRead(CHAPTER_B)]);
  const activityReads = server.count(ACTIVITY_READ);
  chapterB().click();

  await expect.poll(() => workspace.root.querySelector("[data-arrival-no-open-suggestion]")
    ?.getAttribute("data-arrival-no-open-suggestion")).toBe(fact);
  await expect.poll(() => server.held()).toBe(1);
  server.release();
  await expect.poll(workspace.shown).toEqual({ title: "Chapter B", save: "saved", failure: "" });
  // The Activity read of the new editor part starts after its Journal read, so the next test has the Journal alone.
  await expect.poll(() => server.count(ACTIVITY_READ) > activityReads && server.inFlight().length === 0).toBe(true);
  expect(server.log.unexpected).toEqual([]);
});

it("removes the fact of no open suggestion when a reload finds an applied Acceptance that the editor does not show",
  async () => {
    const server = fakeServer({ reads: [...OPEN_READS, PROPOSAL_READ, SESSION_READ, chapterRead(CHAPTER_B),
      openProposalsRead(CHAPTER_B)], commands: [SESSION_CREATE, ACCEPTANCE], proposals: true,
    acceptance: "late", lost: [ACCEPTANCE] });
    const workspace = await openWorkspace(server);
    const accept = () => workspace.root.querySelector<HTMLButtonElement>(
      `.block-proposal[data-proposal-id="${PROPOSAL.proposal_id}"] button[data-proposal-accept]`);
    await expect.poll(() => accept()?.disabled).toBe(false);
    accept()!.click();
    await expect.poll(() => workspace.root.querySelector(`[data-proposal-decision="${PROPOSAL.proposal_id}"]`)
      ?.textContent).toBe("接受结果暂不可确认。请刷新检查，或重试同一操作。重试接受");
    await expect.poll(server.inFlight).toEqual([]);
    // The reload waits for its Proposal read until the copy of Chapter B has the fact. The Server applies the
    // Acceptance at that read, and the list of Chapter A answers after it: the list is empty before and after the
    // reopen, so only the recovery of the Acceptance can remove the fact.
    server.hold([PROPOSAL_READ, openProposalsRead(CHAPTER)]);
    // The test names the moment of the late Acceptance, not the order of the requests of the first view (issue 2313).
    server.applyLate();
    const reloaded = await reloadWorkspace(server);
    const button = () => reloaded.querySelector<HTMLButtonElement>(`.tree-panel button[data-chapter-id="${CHAPTER_B}"]`);
    await expect.poll(() => [button()?.disabled, server.inFlight()])
      .toEqual([false, [PROPOSAL_READ, openProposalsRead(CHAPTER)].sort()]);
    // The stay timer of the pointer is a real timer here.
    button()!.dispatchEvent(new PointerEvent("pointerover", { bubbles: true }));
    await expect.poll(() => server.log.consumed.includes(openProposalsRead(CHAPTER_B))
      && server.log.consumed.includes(chapterRead(CHAPTER_B))).toBe(true);
    button()!.dispatchEvent(new PointerEvent("pointerout", { bubbles: true }));
    server.releaseOnly([PROPOSAL_READ]);
    const revision = () => reloaded.querySelector("[data-authoritative-revision-id]")
      ?.getAttribute("data-authoritative-revision-id");
    await expect.poll(revision).toBe(ACCEPTED_REVISION);
    server.release();
    await journalChecked(reloaded, server);
    // The Acceptance waits for a retry, so the quiet step of a selection refuses. Until then the screen shows the
    // Arriving Chapter B and its fact.
    const facts: string[] = [];
    const observer = new MutationObserver(() => {
      const fact = reloaded.querySelector("[data-arrival-no-open-suggestion]")
        ?.getAttribute("data-arrival-no-open-suggestion") ?? "";
      if (fact !== "" && facts.at(-1) !== fact) facts.push(fact);
    });
    observer.observe(reloaded, { subtree: true, childList: true, attributes: true });

    button()!.click();

    await expect.poll(() => reloaded.querySelector('.editor-panel [role="alert"]')?.textContent)
      .toBe("无法切换章节：请先重试未确认的操作。");
    observer.disconnect();
    expect({ facts, inFlight: server.inFlight() }).toEqual({ facts: ["false"], inFlight: [] });
    expect(server.log.unexpected).toEqual([]);
  });

// Fewer steps in series for the open, an Acceptance, and a Rejection (#1937).

/** The two orders in which the fake answers the requests of one step. */
const ORDERS = ["start", "reverse"] as const;

/**
 * Proves the steps of an action. The fake holds each request. The requests of step `n` must all start, and no other
 * request, before the fake answers them. Then the fake answers them in `order` (the order of their start, or the
 * reverse order), and `after(n)` runs. When the screen shows the end of the action (`settled`), the action sends no
 * other request.
 */
async function expectSteps(server: ReturnType<typeof fakeServer>, from: number, steps: string[][],
  settled: () => unknown, order: (typeof ORDERS)[number], after: (step: number) => Promise<void> = async () => {}) {
  let start = from;
  for (const [index, step] of steps.entries()) {
    await expect.poll(() => sorted(server.log.started.slice(start)), { timeout: 3_000 }).toEqual(sorted(step));
    start += step.length;
    if (order === "start") server.release();
    else server.releaseReverse();
    await after(index + 1);
  }
  await expect.poll(settled).toBe(true);
  await expect.poll(server.inFlight).toEqual([]);
  expect({ requests: server.log.started.length - from, unexpected: server.log.unexpected })
    .toEqual({ requests: steps.flat().length, unexpected: [] });
}

/**
 * Loads the page with each request held, and mounts the view when the open ends. The root of an earlier tab of the test
 * stays on the page with another id.
 */
function loadHeld(server: ReturnType<typeof fakeServer>) {
  document.getElementById("app")?.setAttribute("id", "earlier-tab");
  document.body.insertAdjacentHTML("beforeend", '<main id="app"></main>');
  server.holdEach(true);
  const loading = loadStoryOSWebState({ documentImpl: document,
    locationImpl: { origin: location.origin, pathname: `/projects/${PROJECT}` },
    fetchImpl: server.fetchImpl, indexedDBImpl: indexedDB, cryptoImpl: crypto });
  let root: HTMLElement | undefined;
  return {
    root: () => root,
    mount: async () => {
      const loaded = await loading;
      const view = mountStage1View(loaded.root, loaded);
      unmounts.push(() => view.unmount());
      root = loaded.root;
    },
  };
}

/** The requests of the open of a tab with no Editor Session, step by step (#1937). */
const NEW_TAB_STEPS = [
  [PROTOCOL, PROJECT_READ, LIST],
  [chapterRead(CHAPTER), CHALLENGE, TREE, STATISTICS, ASSISTANCE, SKILLS],
  [SESSION_CREATE],
  [openProposalsRead(CHAPTER), ACTIVITY_READ],
  [PROPOSAL_READ],
];
/** The open ends with the answer of the creation (step 3). */
const OPEN_ENDS = 3;

/** The sentence of a suggestion card whose base text changed. */
const CHANGED_BASE = "正文已变化。接受会用候选文字替换目标的当前文字。";
/** The Chapter, the suggestion card, the save state, and the panels on the screen. */
function screenState(root: HTMLElement | undefined) {
  return { title: root?.querySelector(".editor-panel h2")?.textContent,
    save: root?.querySelector("[data-save-state]")?.getAttribute("data-save-state"),
    revision: root?.querySelector("[data-authoritative-revision-id]")?.getAttribute("data-authoritative-revision-id"),
    cards: [...root?.querySelectorAll<HTMLElement>(".block-proposal") ?? []].map((card) =>
      `${card.dataset.proposalId}:${card.textContent}`),
    chapters: [...root?.querySelectorAll<HTMLElement>("button[data-chapter-id]") ?? []].map((button) =>
      button.textContent),
    statistics: root?.querySelector("[data-manuscript-statistics]")?.getAttribute("data-statistics-outcome"),
    count: root?.querySelector("[data-manuscript-statistics]")?.getAttribute("data-statistics-chapter-characters") };
}

it.each(ORDERS)("opens a new tab with the reads of the Project in the step of the Chapter read (answers in %s order)",
  async (order) => {
  const server = fakeServer({ reads: [...OPEN_READS, PROPOSAL_READ], commands: [SESSION_CREATE], proposals: true });
  await deleteJournal(server.scenario.journalName);
  const tab = loadHeld(server);

  await expectSteps(server, 0, NEW_TAB_STEPS, () => screenState(tab.root()).cards.length === 1, order,
    async (step) => { if (step === OPEN_ENDS) await tab.mount(); });

  expect(screenState(tab.root())).toMatchObject({ title: "Chapter A", save: "saved", revision: REVISION });
});

it.each(ORDERS)("opens a second tab of a Project that another tab writes in with the steps of a new tab and no"
  + " takeover (answers in %s order)", async (order) => {
    const server = fakeServer({ reads: [...OPEN_READS, PROPOSAL_READ], commands: [SESSION_CREATE], proposals: true,
      sessions: [SESSION, LATER_SESSION] });
    await openWorkspace(server);
    // The first Activity read of the first tab can come after its page shows (issue 2313).
    await expect.poll(() => server.log.started.includes(ACTIVITY_READ)).toBe(true);
    // The second tab has its own session storage, so it has no Editor Session (ADR 0107).
    sessionStorage.clear();
    await expect.poll(server.inFlight).toEqual([]);
    const from = server.log.started.length;
    const tab = loadHeld(server);

    await expectSteps(server, from, NEW_TAB_STEPS, () => screenState(tab.root()).cards.length === 1, order,
      async (step) => { if (step === OPEN_ENDS) await tab.mount(); });

    // Each tab has its own Editor Session and its own Journal partition.
    const partitions = (await journalRows(server)).partitions as [string, { editor_session_id: string }][];
    expect({ screen: screenState(tab.root()), stored: sessionStorage.getItem(`active_session:${OWNER}:${PROJECT}`),
      partitions: partitions.map(([, partition]) => partition.editor_session_id).sort() }).toMatchObject({
      screen: { title: "Chapter A", save: "saved", revision: REVISION }, stored: LATER_SESSION,
      partitions: [SESSION, LATER_SESSION].sort() });
  });

it.each([
  { decision: "acceptance", command: ACCEPTANCE, button: "accept",
    reads: [...OPEN_READS, PROPOSAL_READ, OTHER_READ, SESSION_READ],
    // The new editor part reads after the reopen. The Proposal that only the list gives waits for the list. The
    // accepted Proposal has no read: its list does not have it, and its Acceptance is settled (#2105).
    steps: [[CHALLENGE], [ACCEPTANCE], reopenReads(CHAPTER),
      [TREE, STATISTICS, openProposalsRead(CHAPTER), ACTIVITY_READ], [OTHER_READ]] },
  { decision: "rejection", command: REJECTION, button: "reject", reads: [...OPEN_READS, PROPOSAL_READ, OTHER_READ],
    steps: [[CHALLENGE], [REJECTION], [openProposalsRead(CHAPTER), PROPOSAL_READ, OTHER_READ]] },
].flatMap((row) => ORDERS.map((order) => ({ ...row, order }))))("settles the $decision of a Proposal in three steps,"
  + " then the reads that need an answer of step 3 (answers in $order order)", async ({
  command, button, reads, steps, order }) => {
  const server = fakeServer({ reads, commands: [SESSION_CREATE, command], proposals: true, acceptance: "applied",
    other: true });
  const workspace = await openWorkspace(server);
  const control = () => workspace.root.querySelector<HTMLButtonElement>(
    `.block-proposal[data-proposal-id="${PROPOSAL.proposal_id}"] button[data-proposal-${button}]`);
  await expect.poll(() => control()?.disabled).toBe(false);
  await expect.poll(server.inFlight).toEqual([]);
  const from = server.log.started.length;
  server.holdEach(true);

  control()!.click();

  await expectSteps(server, from, steps, () => canonicalCards(workspace.root) === OTHER.proposal_id, order);
});

const canonicalCards = (root: HTMLElement) => screenState(root).cards.map((card) => card.split(":")[0]).join("|");

it.each([
  // After the Acceptance, the other Proposal of the same block has a changed base.
  { decision: "acceptance", command: ACCEPTANCE, button: "accept", revision: ACCEPTED_REVISION,
    reads: [...OPEN_READS, PROPOSAL_READ, OTHER_READ, SESSION_READ], requests: 11, transactions: 29,
    card: `${OTHER.proposal_id}:${OTHER.candidate_text}${CHANGED_BASE}接受拒绝` },
  { decision: "rejection", command: REJECTION, button: "reject", revision: REVISION,
    // The Journal check of a rejection has 16 or 24 transactions, by the order of the list read and the Proposal reads,
    // so the row has no count and polls the screen (#2139).
    reads: [...OPEN_READS, PROPOSAL_READ, OTHER_READ], requests: 5, transactions: undefined,
    card: `${OTHER.proposal_id}:${OTHER.candidate_text}接受拒绝` },
])("shows the same screen after the $decision with no read that repeats a read of the action", async ({ command,
  button, revision, reads, requests, transactions, card }) => {
  const server = fakeServer({ reads, commands: [SESSION_CREATE, command], proposals: true, acceptance: "applied",
    other: true, statistics: true });
  const workspace = await openWorkspace(server);
  // The open has 14 requests and 23 Journal transactions, with the read of the partitions of closed tabs (#2261). A
  // transaction of the open after the mark `from` would come into the count of the action (#2139).
  await server.requestsEnded(14);
  await journalTransactionsEnded(0, 23);
  const control = () => workspace.root.querySelector<HTMLButtonElement>(
    `.block-proposal[data-proposal-id="${PROPOSAL.proposal_id}"] button[data-proposal-${button}]`);
  await expect.poll(() => control()?.disabled).toBe(false);
  await expect.poll(() => screenState(workspace.root).statistics).toBe("ready");
  const from = { requests: server.log.started.length, transactions: journalTransactions.length };

  control()!.click();

  // The card of the other Proposal shows its status and its buttons only after its read and the Journal check that
  // follows it. Under load, each of the two can come later than a poll (#2139).
  await server.requestsEnded(from.requests + requests);
  if (transactions !== undefined) await journalTransactionsEnded(from.transactions, transactions);
  const expected = { title: "Chapter A", save: "saved", revision, cards: [card], chapters: ["Chapter A", "Chapter B"],
    statistics: "ready", count: CHAPTER_COUNTS[CHAPTER] };
  await expect.poll(() => screenState(workspace.root)).toEqual(expected);
  expect({ open: from, screen: screenState(workspace.root), requests: server.log.started.length - from.requests,
    transactions: transactions && journalTransactions.length - from.transactions, unexpected: server.log.unexpected })
    .toEqual({ open: { requests: 14, transactions: 23 }, screen: expected, requests, transactions, unexpected: [] });
});

/** The number of tree reads and statistics reads from the request `from`. */
function readsFrom(server: ReturnType<typeof fakeServer>, from: number) {
  const after = server.log.started.slice(from);
  return { tree: after.filter((name) => name === TREE).length,
    statistics: after.filter((name) => name === STATISTICS).length };
}

it("reads the statistics one time at a reopen whose first tree has a new tree revision", async () => {
  const server = fakeServer({ reads: [...OPEN_READS, PROPOSAL_READ, SESSION_READ], commands: [SESSION_CREATE, REJECTION],
    proposals: true, statistics: true });
  const workspace = await openWorkspace(server);
  const view = proposalView(workspace.root);
  await expect.poll(() => view.reject()?.disabled).toBe(false);
  await expect.poll(() => screenState(workspace.root).statistics).toBe("ready");
  await expect.poll(server.inFlight).toEqual([]);
  // Another tab renames a Chapter and edits the candidate text, so the rejection is refused and the page reopens. The
  // editor part stays, because the base of the Editor Session does not change.
  server.changeTreeElsewhere();
  server.decideElsewhere("revised");
  const from = server.log.started.length;

  view.reject()!.click();

  await expect.poll(view.status).toBe(REFUSED_REJECTION);
  const reads = () => readsFrom(server, from);
  await settledRequests(server, reads, { tree: 1, statistics: 1 });
  expect({ ...reads(), screen: screenState(workspace.root).statistics, unexpected: server.log.unexpected })
    .toEqual({ tree: 1, statistics: 1, screen: "ready", unexpected: [] });
});

it("reads the statistics at a reopen that keeps the editor part when each tree read fails", async () => {
  const server = fakeServer({ reads: [...OPEN_READS, PROPOSAL_READ, SESSION_READ], commands: [SESSION_CREATE, REJECTION],
    proposals: true, statistics: true, unavailable: [TREE] });
  const workspace = await openWorkspace(server);
  const view = proposalView(workspace.root);
  await expect.poll(() => view.reject()?.disabled).toBe(false);
  await expect.poll(() => screenState(workspace.root).statistics).toBe("ready");
  // The tree read tries three times, with waits of 0.5 s and 1 s. The page has no request in flight in each wait, so
  // the test waits for the third tree read of the open (#2039).
  await expect.poll(() => server.count(TREE), { timeout: 5_000 }).toBe(3);
  await expect.poll(server.inFlight).toEqual([]);
  // The rejection is refused, so the page reopens with the same base of the Editor Session. No tree arrives.
  server.decideElsewhere("revised");
  const from = server.log.started.length;

  view.reject()!.click();

  await expect.poll(view.status).toBe(REFUSED_REJECTION);
  const reads = () => readsFrom(server, from);
  await expect.poll(reads, { timeout: 5_000 }).toEqual({ tree: 3, statistics: 1 });
  await expect.poll(server.inFlight).toEqual([]);
  expect({ ...reads(), unexpected: server.log.unexpected }).toEqual({ tree: 3, statistics: 1, unexpected: [] });
});

it("reads a rejected Proposal no more after its read in the refresh failed and the next list does not have it",
  async () => {
  const server = fakeServer({ reads: [...OPEN_READS, PROPOSAL_READ], commands: [SESSION_CREATE, REJECTION],
    proposals: true });
  const workspace = await openWorkspace(server);
  const reject = () => workspace.root.querySelector<HTMLButtonElement>(
    `.block-proposal[data-proposal-id="${PROPOSAL.proposal_id}"] button[data-proposal-reject]`);
  await expect.poll(() => reject()?.disabled).toBe(false);
  await expect.poll(server.inFlight).toEqual([]);
  const from = server.log.started.length;
  server.failNext([PROPOSAL_READ]);

  reject()!.click();

  // The read of the refresh fails. The settled Rejection and the next list do not need the Proposal, so the view
  // does not read it again (#2105).
  await expect.poll(() => [...server.log.started.slice(from, from + 2),
    ...sorted(server.log.started.slice(from + 2))]).toEqual([CHALLENGE, REJECTION,
    ...sorted([openProposalsRead(CHAPTER), PROPOSAL_READ])]);
  await expect.poll(server.inFlight).toEqual([]);
  const cards = () => screenState(workspace.root).cards;
  await expect.poll(cards).toEqual([]);
  expect({ cards: cards(), unexpected: server.log.unexpected }).toEqual({ cards: [], unexpected: [] });
});

it("shows no card of a resolved rejection between the rejection response and the answers of the reads after it",
  async () => {
  const server = fakeServer({ reads: [...OPEN_READS, PROPOSAL_READ], commands: [SESSION_CREATE, REJECTION],
    proposals: true });
  const workspace = await openWorkspace(server);
  const view = proposalView(workspace.root);
  await expect.poll(() => view.reject()?.disabled).toBe(false);
  await expect.poll(server.inFlight).toEqual([]);
  const from = server.log.events.length;
  // The buttons of the card at each change of the page after the rejection response, when the card has buttons (#1979).
  const shownAfter: number[] = [];
  const observer = new MutationObserver(() => {
    const buttons = view.card()?.querySelectorAll("button").length ?? 0;
    if (buttons > 0 && server.log.events.slice(from).includes(`end ${REJECTION}`)) shownAfter.push(buttons);
  });
  observer.observe(workspace.root, { subtree: true, childList: true, attributes: true });
  server.holdAfter(REJECTION, [openProposalsRead(CHAPTER), PROPOSAL_READ]);

  view.reject()!.click();

  // The read of the open suggestions and the Proposal read start after the rejection response, and the fake holds them.
  await expect.poll(server.held).toBe(2);
  const between = { card: view.card() !== null, shown: [...shownAfter] };
  server.release();
  await expect.poll(server.inFlight).toEqual([]);
  const screen = () => ({ card: view.card(), ...workspace.shown() });
  const expected = { card: null, title: "Chapter A", save: "saved", failure: "" };
  await expect.poll(screen).toEqual(expected);
  observer.disconnect();
  expect({ between, shownAfter, ...screen(), unexpected: server.log.unexpected })
    .toEqual({ between: { card: false, shown: [] }, shownAfter: [], ...expected, unexpected: [] });
});

// #1911: a location click in Chapter A switches the Chapter and opens the Project again, but a second location click in
// Chapter B stops it before it shows Chapter A. The Journal then has the base of the first switch, and the editor on the
// screen is read-only.
it("navigates at a second location click after the first navigation switched the Chapter, and checks a new editor",
  async () => {
    const server = fakeServer({ reads: [...OPEN_READS, SESSION_READ, chapterRead(CHAPTER_B),
      openProposalsRead(CHAPTER_B), snapshotRead(SWITCH_SNAPSHOT), ...LATER_SWITCH_SNAPSHOTS.map(snapshotRead),
      PROPOSAL_READ, PROPOSAL_B_READ, CONVERSATION_READ, RUN_READ, SOURCES_READ],
    commands: [SESSION_CREATE, SWITCH, AUTHOR_EDITS], unavailable: [AUTHOR_EDITS], assistant: "available",
    proposalResult: true, locationB: true });
    // The idle timer of the Author Edit waits, so typed input stays in the Journal until a flush. Each other timer is a
    // real timer.
    const timers: ChallengeAdmissionTimers = {
      setTimeoutImpl: (callback, timeout) => timeout === AUTHOR_EDIT_BATCH_IDLE_MS ? -1
        : globalThis.setTimeout(callback, timeout),
      clearTimeoutImpl: (timer) => { if (timer !== -1) globalThis.clearTimeout(timer); },
    };
    const workspace = await openWorkspace(server, `?conversation=${CONVERSATION}`, timers);
    const link = (proposal: typeof PROPOSAL) => workspace.root.querySelector<HTMLButtonElement>(
      `button[data-proposal-location="${proposal.operations[0]!.operation_id}"]`);
    const alert = () => workspace.root.querySelector(".editor-panel [role='alert']")?.textContent;
    const focused = () => [...workspace.root.querySelectorAll<HTMLElement>("[data-proposal-focused='true']")]
      .map((card) => card.dataset.proposalId);
    const editor = () => workspace.root.querySelector<HTMLElement>("[data-manuscript-editor]")!;
    const composition = (type: "compositionstart" | "compositionend") => editor()
      .dispatchEvent(new CompositionEvent(type, { bubbles: true, data: "" }));
    const navigated = (switches: number) => expect.poll(() => ({ ...workspace.shown(), alert: alert(),
      focused: focused(), switches: server.count(SWITCH), inFlight: server.inFlight() })).toEqual({ title: "Chapter B",
      save: "saved", failure: "", alert: undefined, focused: [PROPOSAL_B.proposal_id], switches, inFlight: [] });
    // The tree can give the button of Chapter B after the two Proposal links (#2039).
    await expect.poll(() => [link(PROPOSAL)?.disabled, link(PROPOSAL_B)?.disabled, chapterB(workspace.root)?.disabled])
      .toEqual([false, false, false]);
    chapterB(workspace.root)!.click();
    await expect.poll(() => ({ ...workspace.shown(), arrival: arrivalFact(workspace.root),
      inFlight: server.inFlight() })).toEqual({ title: "Chapter B", save: "saved", failure: "", arrival: "",
      inFlight: [] });

    // X switches to Chapter A, opens the Project again, and waits at its read of the Proposal. Y has no input, so it
    // navigates.
    server.holdAfter(SWITCH, [PROPOSAL_READ]);
    link(PROPOSAL)!.click();
    await expect.poll(server.held).toBe(1);
    link(PROPOSAL_B)!.click();
    server.release();
    await navigated(3);

    // In a second held window, an IME composition in the editor of Y, for example one that started after the quiet
    // check of the second X, is input that is not complete, so the second Y refuses until its end.
    server.holdAfter(SWITCH, [PROPOSAL_READ]);
    link(PROPOSAL)!.click();
    await expect.poll(server.held).toBe(1);
    composition("compositionstart");
    link(PROPOSAL_B)!.click();
    server.release();
    await expect.poll(() => ({ alert: alert(), switches: server.count(SWITCH), inFlight: server.inFlight() }))
      .toEqual({ alert: "请先完成当前输入。", switches: 4, inFlight: [] });
    composition("compositionend");
    link(PROPOSAL_B)!.click();
    await navigated(5);

    // The editor of the second Y has a new writing controller, so a navigation does the full quiet check. Its typed
    // input is in the Journal and goes out at the flush of the check, but the Author Edit has no known result. The new
    // editor opens for input after the checks of its view, which can end after the last request (#2039).
    const writable = () => workspace.root.querySelector<HTMLElement>(".editor-panel [contenteditable='true']");
    await expect.poll(writable).not.toBeNull();
    focusManuscriptEnd(writable()!, window);
    await applyTrustedInput({ operation: "insert_text", text: "雨" });
    await expect.poll(() => editor().textContent?.includes("雨")).toBe(true);
    expect(server.count(AUTHOR_EDITS)).toBe(0);
    link(PROPOSAL)!.click();
    await expect.poll(() => ({ alert: alert(), switches: server.count(SWITCH), authorEdits: server.count(AUTHOR_EDITS),
      inFlight: server.inFlight() })).toEqual({ alert: "请先完成当前输入。", switches: 5, authorEdits: 1, inFlight: [] });
    expect(server.log.unexpected).toEqual([]);
  });

// #2190: a click whose flush does not save the typed text shows `请先保存候选文字。` on the status line of the Proposal
// (block-proposal-display.tsx:792-796, :1034-1038). The display then opens the Project again (the Project read and the list
// read, and the protocol read) with the same editor, and the sentence stays.
it.each([
  { decision: "Accept", button: "button[data-proposal-accept]" },
  { decision: "Reject", button: "button[data-proposal-reject]" },
])("$decision: a click whose Author Edit gets a 503 shows the sentence of the unsaved text, also after the reopen",
  async ({ button }) => {
    const server = fakeServer({ reads: [...OPEN_READS, PROPOSAL_READ, SESSION_READ],
      commands: [SESSION_CREATE, AUTHOR_EDITS], unavailable: [AUTHOR_EDITS], proposals: true });
    // The idle timer of the Author Edit waits, so typed input stays in the Journal until the flush of the click.
    const timers: ChallengeAdmissionTimers = {
      setTimeoutImpl: (callback, timeout) => timeout === AUTHOR_EDIT_BATCH_IDLE_MS ? -1
        : globalThis.setTimeout(callback, timeout),
      clearTimeoutImpl: (timer) => { if (timer !== -1) globalThis.clearTimeout(timer); },
    };
    const workspace = await openWorkspace(server, "", timers);
    const control = () => workspace.root.querySelector<HTMLButtonElement>(
      `.block-proposal[data-proposal-id="${PROPOSAL.proposal_id}"] ${button}`);
    const status = () => workspace.root.querySelector(`[data-proposal-decision="${PROPOSAL.proposal_id}"]`)
      ?.textContent ?? null;
    const editor = () => workspace.root.querySelector<HTMLElement>("[data-manuscript-editor]");
    await expect.poll(() => control()?.disabled).toBe(false);
    await expect.poll(server.inFlight).toEqual([]);
    const before = editor();
    focusManuscriptEnd(before!, window);
    await applyTrustedInput({ operation: "insert_text", text: "x" });
    await applyTrustedInput({ operation: "backspace" });
    const from = server.log.started.length;
    // The fake holds the reads of the open, so the status line before the open shows.
    server.holdAfter(AUTHOR_EDITS, [PROTOCOL, PROJECT_READ, LIST]);

    await userEvent.click(control()!);
    await expect.poll(server.inFlight).toEqual([LIST, PROJECT_READ, PROTOCOL].sort());
    // The sentence shows a render after the flush, and the reads of the open can start before it (issue 2313).
    let during: string | null;
    try {
      await expect.poll(status).toBe("请先保存候选文字。");
      during = status();
    } finally {
      server.release();
    }
    // The requests from the click to the end of the open: the Author Edit and its outcome read, the open, and the reads
    // of the editor part. No decision command goes out.
    const requests = () => server.log.started.slice(from)
      .map((name) => name.startsWith(authorEditOutcomeRead("")) ? authorEditOutcomeRead("key") : name).sort();
    await settledRequests(server, requests, [CHALLENGE, AUTHOR_EDITS, authorEditOutcomeRead("key"), PROTOCOL, PROJECT_READ,
      LIST, openProposalsRead(CHAPTER), PROPOSAL_READ, TREE, STATISTICS, chapterRead(CHAPTER), SESSION_READ,
      openProposalsRead(CHAPTER), ACTIVITY_READ].sort());
    expect({ during, after: status(), sameEditor: editor() === before, unexpected: server.log.unexpected })
      .toEqual({ during: "请先保存候选文字。", after: "请先保存候选文字。", sameEditor: true, unexpected: [] });
  });

// #2296: an applied Acceptance shows the accepted text at the click and keeps it until the install of the new state
// (ADR 0123). The record has the shown text and the place of the target Block on each page from the click.
function acceptedRecord(root: HTMLElement) {
  const pages: { text: string | undefined; top: number; height: number; card: boolean }[] = [];
  const take = () => {
    const shown = [...root.querySelectorAll<HTMLElement>("[data-manuscript-editor] > :not(.block-proposal)")]
      .filter((node) => node.getClientRects().length > 0)[0];
    const rect = shown?.getBoundingClientRect();
    const next = { text: shown?.innerText, top: rect?.top ?? 0, height: rect?.height ?? 0,
      card: root.querySelector(`.block-proposal[data-proposal-id="${PROPOSAL.proposal_id}"]`) !== null };
    if (JSON.stringify(pages.at(-1)) !== JSON.stringify(next)) pages.push(next);
  };
  const observer = new MutationObserver(take);
  observer.observe(root, { subtree: true, childList: true, attributes: true, characterData: true });
  return { pages, take, stop: () => observer.disconnect() };
}

it.each([
  { name: "whose response has the Editor Session state", responseState: true },
  { name: "that opens the Project again", responseState: false },
])("shows the accepted text from the click to the installed state of an applied acceptance $name, with one change of "
  + "the text", async ({ responseState }) => {
  const server = fakeServer({ reads: [...OPEN_READS, PROPOSAL_READ, ...responseState ? [] : [SESSION_READ]],
    commands: [SESSION_CREATE, ACCEPTANCE], proposals: true, acceptance: "applied", responseState });
  const workspace = await openWorkspace(server);
  const accept = () => workspace.root.querySelector<HTMLButtonElement>(
    `.block-proposal[data-proposal-id="${PROPOSAL.proposal_id}"] button[data-proposal-accept]`);
  await expect.poll(() => accept()?.disabled).toBe(false);
  server.hold([ACCEPTANCE]);
  if (!responseState) server.holdAfter(ACCEPTANCE, reopenReads(CHAPTER));
  const record = acceptedRecord(workspace.root);
  accept()!.click();
  await expect.poll(() => server.held()).toBe(1);
  record.take();
  const held = record.pages.at(-1);
  server.hold([]);
  server.release();
  if (!responseState) {
    // The reads of the reopen wait, and the page keeps the accepted text.
    await expect.poll(server.inFlight).toEqual(reopenReads(CHAPTER).sort());
    record.take();
    expect(record.pages.at(-1)).toEqual(held);
    server.release();
  }
  const revision = () => workspace.root.querySelector("[data-authoritative-revision-id]")
    ?.getAttribute("data-authoritative-revision-id");
  await expect.poll(revision).toBe(ACCEPTED_REVISION);
  await expect.poll(() => workspace.root.querySelector("[data-manuscript-editor]")?.getAttribute("contenteditable"))
    .toBe("true");
  await expect.poll(server.inFlight).toEqual([]);
  record.take();
  record.stop();
  // Each page from the click shows the accepted text at the same place, with no card.
  expect({ held, pages: record.pages, unexpected: server.log.unexpected }).toEqual({
    held: { text: PROPOSAL.candidate_text, top: held!.top, height: held!.height, card: false },
    pages: [held], unexpected: [] });
});

// #2296: after an applied Acceptance whose response was lost, the page shows the new Revision with the retry of the
// status line and no card. So the retry holds no Block, and no page shows the held form. The held form of a card at the
// Revision of the answer ends at that answer (`proposal-decision-at-click.integration.test.ts`). This fake applies the
// retry again and settles a second Snapshot, so the save state needs attention after it, as on `main`.
it("shows no held form at the retry of an applied acceptance whose response was lost", async () => {
  const lost = [ACCEPTANCE];
  const server = fakeServer({ reads: [...OPEN_READS, PROPOSAL_READ, SESSION_READ], commands: [SESSION_CREATE, ACCEPTANCE],
    proposals: true, acceptance: "applied", lost });
  const workspace = await openWorkspace(server);
  const accept = () => workspace.root.querySelector<HTMLButtonElement>(
    `.block-proposal[data-proposal-id="${PROPOSAL.proposal_id}"] button[data-proposal-accept]`);
  await expect.poll(() => accept()?.disabled).toBe(false);
  accept()!.click();
  const revision = () => workspace.root.querySelector("[data-authoritative-revision-id]")
    ?.getAttribute("data-authoritative-revision-id");
  await expect.poll(revision).toBe(ACCEPTED_REVISION);
  await journalChecked(workspace.root, server);
  await expect.poll(server.inFlight).toEqual([]);
  const retries = () => [...workspace.root.querySelectorAll<HTMLButtonElement>("button")]
    .filter((button) => button.textContent === "重试接受")
    .map((button) => button.closest("[data-proposal-decision]") === null ? "card" : "status");
  expect({ retries: retries(), cards: workspace.root.querySelectorAll(".block-proposal").length })
    .toEqual({ retries: ["status"], cards: 0 });
  let form = false;
  const observer = new MutationObserver(() => {
    form ||= workspace.root.querySelector("[data-accepted-text]") !== null;
  });
  observer.observe(workspace.root, { subtree: true, childList: true, attributes: true, characterData: true });
  lost.length = 0;
  workspace.root.querySelector<HTMLButtonElement>(`[data-proposal-decision="${PROPOSAL.proposal_id}"] button`)!.click();
  await expect.poll(retries).toEqual([]);
  await expect.poll(server.inFlight).toEqual([]);
  observer.disconnect();
  expect({ form, revision: revision(), unexpected: server.log.unexpected })
    .toEqual({ form: false, revision: ACCEPTED_REVISION, unexpected: [] });
});

// #2296: a switch to a Chapter with no local copy after the applied answer of an Accept, while the reopen waits, shows
// the earlier Chapter in another editor until the read of the next Chapter. That editor also shows the accepted text.
it("keeps the accepted text in the editor of the earlier Chapter during a switch before the install", async () => {
  const server = fakeServer({ reads: [...OPEN_READS, PROPOSAL_READ, SESSION_READ, chapterRead(CHAPTER_B),
    openProposalsRead(CHAPTER_B)], commands: [SESSION_CREATE, ACCEPTANCE, SWITCH], proposals: true,
  acceptance: "applied" });
  const workspace = await openWorkspace(server);
  const accept = () => workspace.root.querySelector<HTMLButtonElement>(
    `.block-proposal[data-proposal-id="${PROPOSAL.proposal_id}"] button[data-proposal-accept]`);
  await expect.poll(() => accept()?.disabled).toBe(false);
  server.holdAfter(ACCEPTANCE, reopenReads(CHAPTER));
  // The text of the first Block of Chapter A on each page, until the page shows Chapter B.
  const pages: (string | undefined)[] = [];
  const take = () => {
    if (workspace.root.querySelector("h2")?.textContent !== "Chapter A") return;
    const shown = [...workspace.root.querySelectorAll<HTMLElement>("[data-manuscript-editor] > :not(.block-proposal)")]
      .filter((node) => node.getClientRects().length > 0)[0]?.innerText;
    if (pages.at(-1) !== shown) pages.push(shown);
  };
  const observer = new MutationObserver(take);
  observer.observe(workspace.root, { subtree: true, childList: true, attributes: true, characterData: true });
  accept()!.click();
  await expect.poll(server.inFlight).toEqual(reopenReads(CHAPTER).sort());
  server.hold([chapterRead(CHAPTER_B)]);
  workspace.root.querySelector<HTMLButtonElement>(`.tree-panel button[data-chapter-id="${CHAPTER_B}"]`)!.click();
  await expect.poll(server.inFlight).toContain(chapterRead(CHAPTER_B));
  take();
  const during = [...pages];
  server.hold([]);
  server.release();
  await expect.poll(workspace.shown).toEqual({ title: "Chapter B", save: "saved", failure: "" });
  await expect.poll(server.inFlight).toEqual([]);
  observer.disconnect();
  expect({ during, pages, unexpected: server.log.unexpected }).toEqual({ during: [PROPOSAL.candidate_text],
    pages: [PROPOSAL.candidate_text], unexpected: [] });
});
