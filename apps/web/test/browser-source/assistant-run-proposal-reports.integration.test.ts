import { afterEach, beforeEach, expect, it } from "vitest";
import { userEvent } from "vitest/browser";
import agentRunFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-agent-run.json";
import createFixture from "../../../../generated/golden-wire/storyos-public-release-1/create-agent-run.json";
import assistanceFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-project-assistance.json";
import proposalFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-proposal.json";
import setCurrentChapterFixture from "../../../../generated/golden-wire/storyos-public-release-1/set-current-chapter.json";
import skillsFixture from "../../../../generated/golden-wire/storyos-public-release-1/list-skills.json";
import { RELEASE_1_PROTOCOL_PROFILE } from "../../../../generated/typescript/storyos-public-release-1/release-profile.mjs";
import { loadStoryOSWebState } from "../../src/app.ts";
import { addDraftReferences, clearDraftReferences, draftEntries } from "../../src/selection-reference-draft.ts";
import { mountStage1View } from "../../src/stage1-view.tsx";
import { applyTrustedInput } from "../support/browser-command-client.ts";
import { rejectionAnswer } from "./decision-answer-fixture.ts";
import { MANUSCRIPT_EDITOR_SELECTOR, manuscriptIsEditable } from "../support/manuscript-surface.ts";
import "../support/short-poll.ts";
import { runWatchFake } from "./run-watch-fake.ts";
import {
  BLOCK, CHAPTER, OWNER, PROJECT, REVISION, SESSION, chapterRevision, closeTrackedDatabases, createBrowserScenario,
  deleteJournal, emptyActivityStream, jsonResponse, trackDatabase, noConversations,
} from "./scenario.ts";
import { withoutNumber } from "../support/chapter-name.ts";

// #2072: a Run answer whose Proposal results the editor already has starts no read of the open suggestions. The first
// answer comes from the Run read, and each later answer from an event of the Run Watch (ADR 0112).
const P = `/api/v1/projects/${PROJECT}`;
const id = (suffix: string) => `018f0000-0000-7001-8000-000000207${suffix}`;
const scope = { owner_user_id: OWNER, project_id: PROJECT };
const RUN = id("001");
// The Run of the next version of the turn of `RUN`, from a 重新生成.
const VERSION = id("002");
const CHAPTER_B = setCurrentChapterFixture.effect.current_chapter_id;
const REVISION_B = id("031");
const BLOCK_B = id("032");
const LIST = `GET ${P}/chapters/${CHAPTER}/open-proposals`;
const LIST_B = `GET ${P}/chapters/${CHAPTER_B}/open-proposals`;
const RUN_READ = `GET ${P}/agent-runs/${RUN}`;
const WATCH = `${RUN_READ}/watch`;
const SESSION_CREATE = `POST ${P}/editor-sessions`;
const SESSION_READ = `GET ${P}/editor-sessions/${SESSION}`;
const SWITCH = `PUT ${P}/current-chapter`;
const proposalRead = (proposalId: string) => `GET ${P}/proposals/${proposalId}`;
const RUN_START = `POST ${P}/agent-runs`;

/**
 * A stored Proposal. `operationIds` are its Operations, by default one Operation. `rejected` has the Operations that
 * the author rejected.
 */
type Proposal = { proposalId: string; revisionId: string; text: string; runId: string; decisionId: string;
  chapterId: string; operationIds?: readonly string[]; rejected?: readonly string[] };
const OWN: Proposal = { proposalId: id("011"), revisionId: id("012"), text: "Own candidate.", runId: RUN,
  decisionId: id("013"), chapterId: CHAPTER };
// The second Proposal of the Run, from its next step.
const SECOND: Proposal = { proposalId: id("021"), revisionId: id("022"), text: "Second candidate.", runId: RUN,
  decisionId: id("023"), chapterId: CHAPTER };
// The Proposal of the Run after a later step of the Run revised it (ADR 0071).
const REVISED: Proposal = { ...OWN, revisionId: id("014"), text: "Revised candidate." };
// The Proposal of the Run after an edit of its candidate text in another tab: a new current revision.
const EDITED: Proposal = { ...OWN, revisionId: id("016"), text: "Edited in another tab." };
// An open suggestion of another Run that a list read finds during the reads of a refresh.
const OTHER: Proposal = { proposalId: id("061"), revisionId: id("062"), text: "Other candidate.", runId: id("063"),
  decisionId: id("064"), chapterId: CHAPTER };
// The Proposal of the Run in Chapter B.
const IN_B: Proposal = { ...OWN, chapterId: CHAPTER_B };
// The seven open suggestions of earlier Runs in Chapter A.
const EARLIER: Proposal[] = Array.from({ length: 7 }, (_, index) => ({ proposalId: id(`1${index}1`),
  revisionId: id(`1${index}2`), text: `Earlier candidate ${index}.`, runId: id(`1${index}3`),
  decisionId: id(`1${index}4`), chapterId: CHAPTER }));
// The first earlier open suggestion after a step of the Run revised it (ADR 0071).
const EARLIER_REVISED: Proposal = { ...EARLIER[0]!, revisionId: id("017"), text: "Earlier candidate revised." };
const TEXTS: Record<string, { revision: string; title: string; body: string; block: string }> = {
  [CHAPTER]: { revision: REVISION, title: "Chapter A", body: "Base", block: BLOCK },
  [CHAPTER_B]: { revision: REVISION_B, title: "Chapter B", body: "Beta", block: BLOCK_B },
};

const operationOf = (proposal: Proposal) => `${proposal.proposalId.slice(0, -3)}9${proposal.proposalId.slice(-2)}`;
const operationsOf = (proposal: Proposal) => proposal.operationIds ?? [operationOf(proposal)];
/** The resolution and the reservation state of the Operation `operationId`, as the Server gives them. */
const operationState = (proposal: Proposal, operationId: string) => proposal.rejected?.includes(operationId) === true
  ? { resolution: "rejected", reservation_state: "resolved" }
  : { resolution: "pending", reservation_state: "unresolved" };

/** One change location of the Run. `opened` makes a new Proposal, and `revised` makes a new revision of a Proposal. */
function changeAt(proposal: Proposal, kind: "opened" | "revised", priorRevisionId = "") {
  const text = TEXTS[proposal.chapterId]!;
  const outcome = { kind, proposal_id: proposal.proposalId, operation_id: operationOf(proposal),
    revision_id: proposal.revisionId, validation_receipt_id: id("901") };
  return { chapter_id: proposal.chapterId, manuscript_block_id: text.block, base_authoritative_revision_id: text.revision,
    candidate_text: proposal.text, explanation: "Keep the voice.", current: null,
    outcome: kind === "opened" ? outcome : { ...outcome, prior_revision_id: priorRevisionId } };
}

type Location = ReturnType<typeof changeAt>;
/** A settled change call of the Run: its decision and its locations. */
type Change = { decisionId: string; locations: Location[] };
const opened = (proposal: Proposal): Change =>
  ({ decisionId: proposal.decisionId, locations: [changeAt(proposal, "opened")] });
const revisedBy = (decisionId: string, proposal: Proposal, prior: Proposal): Change =>
  ({ decisionId, locations: [changeAt(proposal, "revised", prior.revisionId)] });
// The second Operation of a Proposal with two Operations.
const SECOND_OPERATION = id("091");
/** `change` with a second location: the Operation `SECOND_OPERATION` of the same Proposal and revision. */
const withSecondOperation = (change: Change): Change => ({ ...change, locations: [...change.locations,
  { ...change.locations[0]!, outcome: { ...change.locations[0]!.outcome, operation_id: SECOND_OPERATION } }] });

/**
 * A Run read. `results` are the Proposal results of the settled calls of the Run. The decision is the change decision
 * `decided`, or the active Tool request of a later step of the Run. The Server keeps an active Tool request as the
 * decision of the read.
 */
function runRead(status: "claimed" | "completed", results: Change[],
  decided: Change | "tool_request" = results.at(-1)!) {
  const decision = decided === "tool_request" ? { kind: "tool_request", decision_id: id("092"),
    calls: [{ kind: "search", query: "Keep the voice.", outcome: "pending" }] } : { kind: "prose_change",
    decision_id: decided.decisionId, selected: true, text: "Kept the voice.", producer_input: "[]",
    locations: decided.locations, continuation: { kind: "absent" }, authoritative: false,
    opened_proposal: { kind: "absent" } };
  return { ...agentRunFixture, project_scope: scope, run_id: RUN, conversation_id: agentRunFixture.conversation_id,
    status, decision, results: results.map(({ decisionId, locations }) => ({ kind: "proposal", decision_id: decisionId,
      proposal_id: locations[0]!.outcome.proposal_id, locations })) };
}

async function sha256(body: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(body)));
  return [...digest].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

/**
 * A fake Server of one Project with Chapters A (current) and B, the open suggestions `earlier` in Chapter A, and the
 * Run `RUN` of a request of this tab. It serves only the requests of these tests, and it records and throws on each
 * other request. As on the Server, the list of the open suggestions of a Chapter has each open Proposal of the Chapter
 * at its current revision, and a Proposal read gives the current revision. A Chapter switch settles a new Snapshot,
 * which the Editor Session base and the switch response name. `run` is the answer of the next Run read and event. As
 * on the Server, each change location of a Run answer has the current state of its Proposal. Each Run read waits for
 * `release(RUN_READ)`, and `send` sends `run` as an event of the Run Watch. `holdNext(name)` holds the next request of
 * that name until `release(name)`.
 * `failNext(name)` answers the next request of that name with a 503 problem. `answerNext(name, proposal)` answers the
 * next Proposal read of that name with `proposal`.
 */
function fakeServer(earlier: readonly Proposal[] = EARLIER) {
  const scenario = createBrowserScenario();
  const proposals = new Map(earlier.map((proposal) => [proposal.proposalId, proposal]));
  const failing = new Set<string>();
  const holding = new Set<string>();
  const substitutes = new Map<string, Proposal>();
  const waiting = new Map<string, (() => void)[]>();
  let current = CHAPTER;
  let snapshot = { id: scenario.session.base_snapshot.snapshot_id, position: "0" };
  const closed = new Set<string>();
  const server = {
    requests: [] as string[], unexpected: [] as string[], inFlight: 0, watch: runWatchFake(), events: 0, answers: 0,
    run: undefined as ReturnType<typeof runRead> | undefined,
    /** The answer of the command of a 重新生成 and of the read of its Run. The command closes `closes` (ADR 0139). */
    version: undefined as { closes: readonly Proposal[] } | undefined,
    /** The body of each command that starts a Run. */
    starts: [] as string[],
    /** The Server stores `proposal` as the current revision of its Proposal. */
    store(proposal: Proposal) { proposals.set(proposal.proposalId, proposal); },
    failNext(name: string) { failing.add(name); },
    answerNext(name: string, proposal: Proposal) { substitutes.set(name, proposal); },
    holdNext(name: string) { holding.add(name); },
    release(name: string) { waiting.get(name)?.shift()?.(); },
    send() {
      server.events += 1;
      server.watch.last.send(currentRun());
    },
    runReads: () => server.requests.filter((name) => name === RUN_READ).length,
    held: () => [...waiting.values()].reduce((count, list) => count + list.length, 0),
    heldRuns: () => waiting.get(RUN_READ)?.length ?? 0,
    /** The list reads and the Proposal reads after the request number `from`. */
    suggestionReads: (from: number) => server.requests.slice(from)
      .filter((name) => name === LIST || name === LIST_B || name.startsWith(`GET ${P}/proposals/`)),
  };
  const problem = (status: number, code: string) => jsonResponse({ schema_id: "storyos.problem.v1", code,
    message: "Not available." }, status);
  const open = () => ({ kind: "current_chapter" as const, current_chapter_id: current });
  const currentRun = () => {
    const hydrate = (location: Location) => {
      const stored = proposals.get(location.outcome.proposal_id);
      return { ...location, current: stored === undefined ? null : { revision_id: stored.revisionId,
        generation: "ready", validation: "valid", closure: "open",
        ...operationState(stored, location.outcome.operation_id) } };
    };
    const { decision, results } = server.run!;
    // A Run that works has a plan step that names the answer, so that a test sees when the panel took it.
    const plan = server.run!.status === "claimed" ? [{ text: `回答 ${server.answers}`, status: "in_progress" }] : [];
    return { ...server.run!, plan, results: results.map((result) => ({ ...result,
      locations: result.locations.map(hydrate) })), decision: "locations" in decision
      ? { ...decision, locations: decision.locations.map(hydrate) } : decision };
  };
  const proposalAnswer = (proposal: Proposal) => {
    const { block, revision } = TEXTS[proposal.chapterId]!;
    const [first] = operationsOf(proposal);
    const { resolution, reservation_state } = operationState(proposal, first!);
    return jsonResponse({ ...proposalFixture, project_scope: scope, proposal: { ...proposalFixture.proposal,
      ...(closed.has(proposal.proposalId) ? { closure: "superseded" } : {}),
      proposal_id: proposal.proposalId, revision_id: proposal.revisionId, chapter_id: proposal.chapterId,
      manuscript_block_id: block, base_authoritative_revision_id: revision, candidate_text: proposal.text,
      operation_id: first, operation_resolution: resolution, reservation_state,
      operations: operationsOf(proposal).map((operationId) => ({ ...proposalFixture.proposal.operations[0]!,
        manuscript_block_id: block, operation_id: operationId, candidate_text: proposal.text,
        ...operationState(proposal, operationId) })),
      source: { kind: "agent_run_decision", run_id: proposal.runId, decision_id: proposal.decisionId } } });
  };
  const session = async () => {
    const text = TEXTS[current]!;
    return { ...scenario.session, base_snapshot: { ...scenario.session.base_snapshot, snapshot_id: snapshot.id,
      project_activity_position: snapshot.position, chapter_id: current, authoritative_head_revision_id: text.revision,
      target_refs: [`manuscript:${current}`], materialized_revision: chapterRevision(text.revision, text.body, text.block),
      materialized_payload_digest: { ...scenario.session.base_snapshot.materialized_payload_digest,
        value_hex_lowercase: await sha256(text.body) } } };
  };
  const answer = async (name: string, init: RequestInit | undefined): Promise<Response> => {
    if (failing.delete(name)) return problem(503, "project_store_unavailable");
    if (name === "GET /api/v1/protocol") return jsonResponse(RELEASE_1_PROTOCOL_PROFILE);
    if (name === "GET /api/v1/projects") {
      return jsonResponse({ schema_id: "storyos.query.project-list.response.v1",
        correlation_id: id("801"), owner_user_id: OWNER,
        projects: [{ project_scope: scope, title: "Project A", revision: "1", open: open() }] });
    }
    if (name === `GET ${P}`) return jsonResponse({ ...scenario.project, project: { ...scenario.project.project, open: open() } });
    const chapterId = Object.keys(TEXTS).find((chapter) => name === `GET ${P}/chapters/${chapter}`);
    if (chapterId !== undefined) {
      const text = TEXTS[chapterId]!;
      return jsonResponse({ ...scenario.chapter, project_activity_position: snapshot.position, chapter: {
        chapter_id: chapterId, title: text.title, current_revision: chapterRevision(text.revision, text.body, text.block) } });
    }
    if (name === SESSION_CREATE) return jsonResponse(await session());
    if (name === SESSION_READ) {
      return jsonResponse({ ...await session(), schema_id: "storyos.query.editor-session.response.v2" });
    }
    if (name === SWITCH) {
      const input = (JSON.parse(String(init?.body)) as { set_current_chapter_input: { chapter_id: string } })
        .set_current_chapter_input;
      current = input.chapter_id;
      snapshot = { id: id("041"), position: "1" };
      const heads = [TEXTS[current]!.revision];
      return jsonResponse({ ...setCurrentChapterFixture, project: { ...setCurrentChapterFixture.project, open: open() },
        effect: { ...setCurrentChapterFixture.effect, base_snapshot_id: snapshot.id, current_chapter_id: current,
          project_activity_position: snapshot.position },
        receipt: { ...setCurrentChapterFixture.receipt, expected_heads: heads, prior_heads: heads,
          resulting_heads: heads } });
    }
    if (name === `GET ${P}/manuscript/tree`) {
      return jsonResponse({ schema_id: "storyos.query.manuscript-tree.response.v1", correlation_id: id("802"),
        project_scope: scope, tree_revision: "1", snapshot: { snapshot_id: id("803"), project_scope: scope },
        volumes: [{ volume_id: id("804"), title: "Volume A", order: "1", chapters: Object.keys(TEXTS)
          .map((chapter, index) => ({ chapter_id: chapter, title: TEXTS[chapter]!.title, order: String(index + 1) })) }] });
    }
    if (name === `GET ${P}/activity`) return emptyActivityStream();
    if (name === `GET ${P}/assistance`) return jsonResponse({ ...assistanceFixture, project_scope: scope });
    if (name === `GET ${P}/skills`) return jsonResponse({ ...skillsFixture, project_scope: scope, skills: [] });
    if (name === `GET ${P}/conversations`) return jsonResponse(noConversations(scope));
    // The tests are not about this read.
    if (name === `GET ${P}/manuscript/statistics`) {
      return problem(404, "resource_unavailable");
    }
    const listed = Object.keys(TEXTS).find((chapter) => name === `GET ${P}/chapters/${chapter}/open-proposals`);
    if (listed !== undefined) {
      return jsonResponse({ schema_id: "storyos.query.chapter-open-proposals.response.v1", correlation_id: id("805"),
        project_scope: scope, chapter_id: listed, completeness: "complete", proposals: [...proposals.values()]
          .filter((proposal) => proposal.chapterId === listed && !closed.has(proposal.proposalId) && operationsOf(proposal)
            .some((operationId) => operationState(proposal, operationId).resolution === "pending"))
          .map((proposal) => ({ kind: "block_edit",
            proposal_id: proposal.proposalId, revision_id: proposal.revisionId, source: { kind: "agent_run_decision",
              run_id: proposal.runId, decision_id: proposal.decisionId } })) });
    }
    const substitute = substitutes.get(name);
    if (substitute !== undefined) {
      substitutes.delete(name);
      return proposalAnswer(substitute);
    }
    const proposal = [...proposals.values()].find((item) => name === proposalRead(item.proposalId));
    if (proposal !== undefined) return proposalAnswer(proposal);
    // An Acceptance of `OWN` has no answer. A Rejection of `OWN` resolves its Operation.
    if (name === `POST ${P}/proposals/${OWN.proposalId}/acceptances`) throw new TypeError("Failed to fetch");
    if (name === `POST ${P}/proposals/${OWN.proposalId}/rejections`) {
      server.store({ ...OWN, rejected: operationsOf(OWN) });
      return jsonResponse(await rejectionAnswer(String(init?.body), new Headers(init?.headers).get("idempotency-key")!,
        { partition: { project_scope: scope }, session: { base_snapshot: { chapter_id: CHAPTER } } }, OWN.proposalId));
    }
    if (name === RUN_START && server.version !== undefined) {
      server.starts.push(String(init?.body));
      for (const proposal of server.version.closes) closed.add(proposal.proposalId);
      return jsonResponse({ ...createFixture, project_scope: scope, conversation_id: agentRunFixture.conversation_id,
        effect: { ...createFixture.effect, run_id: VERSION, conversation_id: agentRunFixture.conversation_id,
          // As the Server (crates/storyos-server/src/create_agent_run.rs), the admission names each Proposal it closed.
          closed_proposal_ids: server.version.closes.map((proposal) => proposal.proposalId) } }, 202);
    }
    if (name === `GET ${P}/agent-runs/${VERSION}` && server.version !== undefined) {
      return jsonResponse({ ...agentRunFixture, project_scope: scope, run_id: VERSION,
        conversation_id: agentRunFixture.conversation_id, status: "completed", results: [],
        decision: { kind: "advisory", decision_id: id("093"), selected: true, text: "No change.",
          continuation: { kind: "absent" } } });
    }
    // The save of the input of the test stays in flight.
    if (name === `POST ${P}/manuscript/author-edits` && server.version !== undefined) return new Promise(() => {});
    if (name === RUN_READ && server.run !== undefined) return jsonResponse(currentRun());
    if (name === WATCH && server.run !== undefined) return server.watch.answer(init);
    server.unexpected.push(name);
    throw new Error(`unexpected request: ${name}`);
  };
  const fetchImpl: typeof fetch = async (input, init) => {
    const name = `${init?.method ?? "GET"} ${new URL(input instanceof Request ? input.url : input).pathname}`;
    server.requests.push(name);
    server.inFlight += 1;
    try {
      if (name === RUN_READ || holding.delete(name)) {
        await new Promise<void>((resolve) => { waiting.set(name, [...waiting.get(name) ?? [], resolve]); });
      }
      return await answer(name, init);
    } finally {
      server.inFlight -= 1;
    }
  };
  return Object.assign(server, { fetchImpl });
}

type Server = ReturnType<typeof fakeServer>;
const unmounts: (() => void)[] = [];
const servers: Server[] = [];
const openDatabases = new Set<IDBDatabase>();
// The view keeps the Journal open, so the test closes each connection before it deletes the Journal.
const openJournal = indexedDB.open.bind(indexedDB);
beforeEach(() => {
  Object.defineProperty(indexedDB, "open", { configurable: true, value: (name: string, version?: number) => {
    const request = openJournal(name, version);
    request.addEventListener("success", () => { trackDatabase(request.result, openDatabases); });
    return request;
  } });
});
afterEach(async () => {
  for (const unmount of unmounts.splice(0)) unmount();
  expect(servers.splice(0).map((server) => server.watch.open)).toEqual([0]);
  Reflect.deleteProperty(indexedDB, "open");
  closeTrackedDatabases(openDatabases);
  document.body.replaceChildren();
  sessionStorage.clear();
  await deleteJournal(createBrowserScenario().journalName);
});

/** Opens the workspace of Chapter A with a stored request of this tab whose Run is `RUN`. */
async function openWorkspace(server: Server) {
  servers.push(server);
  const scenario = createBrowserScenario();
  await deleteJournal(scenario.journalName);
  sessionStorage.setItem(`prose_request:${OWNER}:${PROJECT}`, JSON.stringify({ scope, message: "Help.",
    chapterId: CHAPTER, correlationId: id("701"), idempotencyKey: id("702"), runId: RUN,
    conversationId: agentRunFixture.conversation_id }));
  document.body.innerHTML = '<main id="app"></main>';
  const loaded = await loadStoryOSWebState({ documentImpl: document,
    locationImpl: { origin: location.origin, pathname: `/projects/${PROJECT}` },
    fetchImpl: server.fetchImpl, indexedDBImpl: indexedDB, cryptoImpl: crypto });
  const view = mountStage1View(loaded.root, loaded);
  unmounts.push(() => view.unmount());
  const root = loaded.root;
  return {
    /** True when the panel shows no Run that works. */
    settled: () => root.querySelector("[data-assistant-run-status]") === null,
    /** The heading of the Chapter that the editor shows. */
    title: () => withoutNumber(root.querySelector(".editor-panel h2")?.textContent),
    /** The button of `chapterId` in the contents. */
    chapter: (chapterId: string) => root.querySelector<HTMLButtonElement>(`button[data-chapter-id="${chapterId}"]`)!,
    /** True when the editor accepts input. */
    editable: () => {
      const editor = root.querySelector(MANUSCRIPT_EDITOR_SELECTOR);
      return editor !== null && manuscriptIsEditable(editor);
    },
    /** The candidate text of the suggestion card of `proposal`, or undefined when the editor shows no card. */
    card: (proposal: Proposal) => loaded.root.querySelector(`.block-proposal[data-proposal-id="${proposal.proposalId}"]`)
      ?.textContent?.includes(proposal.text) === true ? proposal.text : undefined,
  };
}

/**
 * Answers the held Run read, or else sends the Run as an event. Then waits until the panel shows the plan step of this
 * answer, the Run Watch is open, and each open request is held.
 */
async function answerRun(server: Server) {
  server.answers += 1;
  const step = `回答 ${server.answers}`;
  if (server.heldRuns() > 0) server.release(RUN_READ);
  else server.send();
  await expect.poll(() => document.querySelector("[data-assistant-plan] li")?.textContent === step
    && server.watch.open === 1 && server.inFlight === server.held(), { timeout: 5_000 }).toBe(true);
}

/** Opens the workspace on the Run, and answers the first Run read, which shows the Proposal `OWN` of the Run. */
async function openOnRun(server: Server) {
  server.store(OWN);
  server.run = runRead("claimed", [opened(OWN)]);
  const workspace = await openWorkspace(server);
  await expect.poll(server.heldRuns, { timeout: 5_000 }).toBe(1);
  await answerRun(server);
  await expect.poll(() => workspace.card(OWN)).toBe(OWN.text);
  return workspace;
}

it("sends no read of the open suggestions for five events and the settling event with the Proposal results that the"
  + " editor has", async () => {
  const server = fakeServer();
  const workspace = await openOnRun(server);
  const before = server.requests.length;

  // The same body five times. The page takes each event before the next one.
  for (let event = 0; event < 5; event += 1) {
    server.send();
    await expect.poll(() => server.watch.last.read).toBe(true);
  }
  server.run = runRead("completed", [opened(OWN)]);
  server.send();
  // The page shows the end of the Run and closed its Run Watch, so it took the settling event.
  await expect.poll(() => workspace.settled() && server.watch.open === 0 && server.inFlight === 0).toBe(true);

  expect({ reads: server.suggestionReads(before), shown: workspace.card(OWN), runReads: server.runReads(),
    events: server.events, unexpected: server.unexpected }).toEqual({ reads: [], shown: OWN.text, runReads: 1,
    events: 6, unexpected: [] });
});

it("shows a second Proposal of a settled call of the Run after the event that has it, also during a Tool request",
  async () => {
  const server = fakeServer();
  const workspace = await openOnRun(server);
  server.store(SECOND);
  server.run = runRead("claimed", [opened(OWN), opened(SECOND)], "tool_request");

  await answerRun(server);

  await expect.poll(() => [workspace.card(OWN), workspace.card(SECOND)]).toEqual([OWN.text, SECOND.text]);
  expect(server.unexpected).toEqual([]);
});

it("shows a new revision of the Proposal of the Run after the event that has it, and reads it one time",
  async () => {
  const server = fakeServer();
  const workspace = await openOnRun(server);
  server.store(REVISED);
  server.run = runRead("claimed", [opened(OWN), revisedBy(id("015"), REVISED, OWN)]);

  await answerRun(server);
  await expect.poll(() => workspace.card(REVISED)).toBe(REVISED.text);
  const before = server.requests.length;
  await answerRun(server);

  expect({ reads: server.suggestionReads(before), unexpected: server.unexpected }).toEqual({ reads: [],
    unexpected: [] });
});

it("reads the list and only the reported Proposal at an event that revised one of three open Proposals", async () => {
  const earlier = EARLIER.slice(0, 2);
  const server = fakeServer(earlier);
  const workspace = await openOnRun(server);
  await expect.poll(() => earlier.map((proposal) => workspace.card(proposal)))
    .toEqual(earlier.map((proposal) => proposal.text));
  server.store(REVISED);
  server.run = runRead("claimed", [opened(OWN), revisedBy(id("015"), REVISED, OWN)]);
  const before = server.requests.length;

  await answerRun(server);

  await expect.poll(() => workspace.card(REVISED) !== undefined && server.inFlight === server.held()).toBe(true);
  // One read of the Proposal is of the panel, which reads the source of a revised Proposal (#2072), and one is of the
  // editor. The editor does not read the other open Proposals (#2105).
  expect({ reads: server.suggestionReads(before).sort(), unexpected: server.unexpected }).toEqual({
    reads: [LIST, proposalRead(OWN.proposalId), proposalRead(OWN.proposalId)].sort(), unexpected: [] });
});

it("reads the Proposal of an event before the list of the event answers, and reads it one time", async () => {
  const server = fakeServer();
  const workspace = await openOnRun(server);
  server.store(SECOND);
  server.run = runRead("claimed", [opened(OWN), opened(SECOND)]);
  server.holdNext(LIST);
  const before = server.requests.length;

  await answerRun(server);

  // The list of the event waits, and the editor read the reported Proposal (#2105).
  const early = server.suggestionReads(before).sort();
  server.release(LIST);
  await expect.poll(() => workspace.card(SECOND) !== undefined && server.inFlight === server.held()).toBe(true);
  expect({ early, reads: server.suggestionReads(before).sort(), unexpected: server.unexpected }).toEqual({
    early: [LIST, proposalRead(SECOND.proposalId)].sort(), reads: [LIST, proposalRead(SECOND.proposalId)].sort(),
    unexpected: [] });
});

it("shows the new current revision of the Proposal that a later event has after an edit in another tab",
  async () => {
  const server = fakeServer();
  const workspace = await openOnRun(server);
  server.store(EDITED);

  await answerRun(server);

  await expect.poll(() => workspace.card(EDITED)).toBe(EDITED.text);
  expect(server.unexpected).toEqual([]);
});

it("shows the Proposal that an event reported during a Chapter switch in the editor of the new Chapter, with no"
  + " reload", async () => {
  const server = fakeServer();
  server.run = runRead("claimed", [opened(IN_B)]);
  const workspace = await openWorkspace(server);
  await expect.poll(server.heldRuns, { timeout: 5_000 }).toBe(1);
  server.holdNext(SWITCH);
  workspace.chapter(CHAPTER_B).click();
  await expect.poll(() => server.held()).toBe(2);
  server.store(IN_B);
  // The list read of the new editor part fails, so only the reported locator can show the Proposal.
  server.failNext(LIST_B);

  await answerRun(server);
  await answerRun(server);
  const during = workspace.card(IN_B);
  server.release(SWITCH);

  await expect.poll(() => [workspace.title(), workspace.editable(), workspace.card(IN_B)])
    .toEqual(["Chapter B", true, IN_B.text]);
  expect({ during, unexpected: server.unexpected }).toEqual({ during: undefined, unexpected: [] });
});

it("reads the revision of a Proposal again at the next event after the read of the panel failed", async () => {
  const server = fakeServer();
  const workspace = await openOnRun(server);
  server.store(EARLIER_REVISED);
  server.run = runRead("claimed", [opened(OWN), revisedBy(id("015"), EARLIER_REVISED, EARLIER[0]!)]);
  server.failNext(proposalRead(EARLIER_REVISED.proposalId));
  const before = server.requests.length;

  await answerRun(server);
  const failed = { reads: server.suggestionReads(before), shown: workspace.card(EARLIER[0]!) };
  await answerRun(server);

  await expect.poll(() => workspace.card(EARLIER_REVISED)).toBe(EARLIER_REVISED.text);
  expect({ failed, unexpected: server.unexpected }).toEqual({
    failed: { reads: [proposalRead(EARLIER_REVISED.proposalId)], shown: EARLIER[0]!.text }, unexpected: [] });
});

it("shows the other Proposals of an event when the read of the panel for one Proposal failed", async () => {
  const server = fakeServer();
  const workspace = await openOnRun(server);
  server.store(EARLIER_REVISED);
  server.store(SECOND);
  server.run = runRead("claimed", [opened(OWN), revisedBy(id("015"), EARLIER_REVISED, EARLIER[0]!), opened(SECOND)]);
  server.failNext(proposalRead(EARLIER_REVISED.proposalId));

  await answerRun(server);

  await expect.poll(() => workspace.card(SECOND)).toBe(SECOND.text);
  expect(server.unexpected).toEqual([]);
});

it("reads the open suggestions again at the event that has a new state of the second Operation of a Proposal",
  async () => {
  const server = fakeServer();
  const twoOperations = { ...OWN, operationIds: [operationOf(OWN), SECOND_OPERATION] };
  server.store(twoOperations);
  server.run = runRead("claimed", [withSecondOperation(opened(OWN))]);
  const workspace = await openWorkspace(server);
  await expect.poll(server.heldRuns, { timeout: 5_000 }).toBe(1);
  await answerRun(server);
  await expect.poll(() => workspace.card(OWN)).toBe(OWN.text);
  server.store({ ...twoOperations, rejected: [operationOf(OWN)] });
  await answerRun(server);
  const before = server.requests.length;

  server.store({ ...twoOperations, rejected: [operationOf(OWN), SECOND_OPERATION] });
  await answerRun(server);

  await expect.poll(() => server.suggestionReads(before).filter((name) => name === LIST)).toEqual([LIST]);
  expect(server.unexpected).toEqual([]);
});

it("reads the revision of a Proposal again at the next event after the read of the panel gave another Proposal",
  async () => {
  const server = fakeServer();
  const workspace = await openOnRun(server);
  server.store(EARLIER_REVISED);
  server.run = runRead("claimed", [opened(OWN), revisedBy(id("015"), EARLIER_REVISED, EARLIER[0]!)]);
  server.answerNext(proposalRead(EARLIER_REVISED.proposalId), OTHER);

  await answerRun(server);
  // The read of the panel gave another Proposal, so the editor keeps the card of the earlier revision.
  await expect.poll(() => workspace.card(EARLIER[0]!)).toBe(EARLIER[0]!.text);
  await answerRun(server);

  await expect.poll(() => workspace.card(EARLIER_REVISED)).toBe(EARLIER_REVISED.text);
  expect(server.unexpected).toEqual([]);
});

it("reads the open suggestions again at the next event after a Proposal read of the editor failed", async () => {
  const server = fakeServer();
  server.run = runRead("claimed", [opened(OWN)]);
  const workspace = await openWorkspace(server);
  await expect.poll(server.heldRuns, { timeout: 5_000 }).toBe(1);
  server.store(OWN);
  server.failNext(proposalRead(OWN.proposalId));

  await answerRun(server);
  await expect.poll(() => server.requests.includes(proposalRead(OWN.proposalId))).toBe(true);
  const failed = workspace.card(OWN);
  await answerRun(server);

  await expect.poll(() => workspace.card(OWN)).toBe(OWN.text);
  expect({ failed, unexpected: server.unexpected }).toEqual({ failed: undefined, unexpected: [] });
});

it("reads the open suggestions again at the next event after a Proposal read gave another source", async () => {
  const server = fakeServer();
  server.run = runRead("claimed", [opened(OWN)]);
  const workspace = await openWorkspace(server);
  await expect.poll(server.heldRuns, { timeout: 5_000 }).toBe(1);
  server.store(OWN);
  server.answerNext(proposalRead(OWN.proposalId), { ...OWN, decisionId: id("019") });

  await answerRun(server);
  await expect.poll(() => server.requests.includes(proposalRead(OWN.proposalId))).toBe(true);
  const mismatched = workspace.card(OWN);
  await answerRun(server);

  await expect.poll(() => workspace.card(OWN)).toBe(OWN.text);
  expect({ mismatched, unexpected: server.unexpected }).toEqual({ mismatched: undefined, unexpected: [] });
});

it("reads the open suggestions again after an event that came before the answer of another source", async () => {
  const server = fakeServer();
  server.run = runRead("claimed", [opened(OWN)]);
  const workspace = await openWorkspace(server);
  await expect.poll(server.heldRuns, { timeout: 5_000 }).toBe(1);
  server.store(OWN);
  server.answerNext(proposalRead(OWN.proposalId), { ...OWN, decisionId: id("019") });
  server.holdNext(proposalRead(OWN.proposalId));
  await answerRun(server);
  await expect.poll(() => server.held()).toBe(1);
  await answerRun(server);
  server.release(proposalRead(OWN.proposalId));

  await expect.poll(() => workspace.card(OWN)).toBe(OWN.text);
  expect({ reads: server.requests.filter((name) => name === proposalRead(OWN.proposalId)).length, unexpected: server.unexpected })
    .toEqual({ reads: 2, unexpected: [] });
});

it("reads each suggestion again whose event came again during its read, also when another suggestion came after it", async () => {
  const server = fakeServer();
  server.run = runRead("claimed", [opened(OWN)]);
  const workspace = await openWorkspace(server);
  await expect.poll(server.heldRuns, { timeout: 5_000 }).toBe(1);
  server.store(OWN);
  server.answerNext(proposalRead(OWN.proposalId), { ...OWN, decisionId: id("019") });
  server.holdNext(proposalRead(OWN.proposalId));
  await answerRun(server);
  await expect.poll(() => server.held()).toBe(1);
  const second: Proposal = { ...OWN, proposalId: id("065"), revisionId: id("066"), decisionId: id("067"), text: "Second candidate." };
  server.store(second);
  server.run = runRead("claimed", [opened(OWN), opened(second)]);
  await answerRun(server);
  await expect.poll(() => server.requests.includes(proposalRead(second.proposalId))).toBe(true);
  server.release(proposalRead(OWN.proposalId));

  await expect.poll(() => [workspace.card(OWN), workspace.card(second)]).toEqual([OWN.text, second.text]);
  expect(server.unexpected).toEqual([]);
});

it("reads the open suggestions again at the next event after a Proposal read failed that a later refresh used",
  async () => {
  const server = fakeServer();
  server.run = runRead("claimed", [opened(OWN)]);
  const workspace = await openWorkspace(server);
  await expect.poll(server.heldRuns, { timeout: 5_000 }).toBe(1);
  // The list read of the report finds `OTHER` while the read of `OWN` is open, so a new effect uses that read.
  server.store(OWN);
  server.store(OTHER);
  server.holdNext(proposalRead(OWN.proposalId));
  server.failNext(proposalRead(OWN.proposalId));
  server.release(RUN_READ);
  await expect.poll(() => server.requests.includes(proposalRead(OTHER.proposalId))
    && server.inFlight === server.held()).toBe(true);
  server.release(proposalRead(OWN.proposalId));
  await expect.poll(() => server.watch.open === 1 && server.inFlight === 0, { timeout: 5_000 }).toBe(true);
  const failed = workspace.card(OWN);

  await answerRun(server);

  await expect.poll(() => [workspace.card(OWN), workspace.card(OTHER)]).toEqual([OWN.text, OTHER.text]);
  expect({ failed, unexpected: server.unexpected }).toEqual({ failed: undefined, unexpected: [] });
});

// The main path of a 重新生成 through the request record of the panel and the editor of the page (#2407): the admission
// closes the Proposal of the earlier version (ADR 0139), the new version has no Proposal, and the paragraph of the
// closed Proposal takes input.
it("takes input in the paragraph of the Proposal that the admission of a 重新生成 closed", async () => {
  const server = fakeServer([]);
  server.store(OWN);
  server.run = runRead("completed", [opened(OWN)]);
  const workspace = await openWorkspace(server);
  await expect.poll(server.heldRuns, { timeout: 5_000 }).toBe(1);
  server.release(RUN_READ);
  await expect.poll(() => workspace.card(OWN)).toBe(OWN.text);
  const turn = () => document.querySelector("[data-assistant-current-run]");
  const again = () => turn()?.querySelector<HTMLButtonElement>('[data-answer-actions] [aria-label="重新生成"]');
  await expect.poll(() => again() != null && !again()!.disabled).toBe(true);
  server.version = { closes: [OWN] };
  const before = server.requests.length;

  await userEvent.click(again()!);
  await expect.poll(() => turn()?.querySelector(".assistant-result")?.textContent).toBe("No change.");
  await expect.poll(() => server.suggestionReads(before).includes(proposalRead(OWN.proposalId))
    && server.inFlight === 0).toBe(true);
  const editor = document.querySelector<HTMLElement>(MANUSCRIPT_EDITOR_SELECTOR)!;
  const paragraph = editor.querySelector<HTMLElement>(":scope > p")!;
  const text = paragraph.textContent ?? "";
  editor.focus();
  getSelection()!.setBaseAndExtent(paragraph.firstChild!, text.length, paragraph.firstChild!, text.length);
  document.dispatchEvent(new Event("selectionchange"));
  await applyTrustedInput({ operation: "insert_text", text: "x" });
  await expect.poll(() => paragraph.textContent).toBe(`${text}x`);

  expect({ card: workspace.card(OWN),
    refused: document.querySelector("[data-proposal-input-refused]") !== null, unexpected: server.unexpected })
    .toEqual({ card: undefined, refused: false, unexpected: [] });
});

// #2425: a send waits for a decision of the page on a candidate as for the save. The request goes at the end of the
// call of the decision, also when its result stays unknown.
const ACCEPTANCE = `POST ${P}/proposals/${OWN.proposalId}/acceptances`;
const REJECTION = `POST ${P}/proposals/${OWN.proposalId}/rejections`;
/** Opens the workspace with the completed Run `RUN` and its Proposal `OWN`, and waits for the card of `OWN`. */
async function openOnCompletedRun(server: Server) {
  server.store(OWN);
  server.run = runRead("completed", [opened(OWN)]);
  const workspace = await openWorkspace(server);
  await expect.poll(server.heldRuns, { timeout: 5_000 }).toBe(1);
  server.release(RUN_READ);
  await expect.poll(() => workspace.card(OWN)).toBe(OWN.text);
  return workspace;
}
/** Presses `control` on the card of `OWN`, and waits until the held command of the decision is the one open request. */
async function decideHeld(server: Server, control: "accept" | "reject", name: string) {
  const button = () => document.querySelector<HTMLButtonElement>(`.block-proposal[data-proposal-id="${OWN.proposalId}"] `
    + `button[data-proposal-${control}]`);
  await expect.poll(() => button()?.disabled).toBe(false);
  server.holdNext(name);
  button()!.click();
  await expect.poll(() => server.requests.includes(name) && server.held() === 1).toBe(true);
}

it("sends a 重新生成 that the author presses while an Accept waits after the end of the Accept with no answer",
  async () => {
    const server = fakeServer([]);
    const workspace = await openOnCompletedRun(server);
    const turn = () => document.querySelector("[data-assistant-current-run]");
    const again = () => turn()?.querySelector<HTMLButtonElement>('[data-answer-actions] [aria-label="重新生成"]');
    await expect.poll(() => again() != null && !again()!.disabled).toBe(true);
    server.version = { closes: [OWN] };
    await decideHeld(server, "accept", ACCEPTANCE);

    await userEvent.click(again()!);
    // The page takes the press. The request waits for the Accept, and the panel shows the new version at the click.
    await expect.poll(() => turn()?.querySelector("[data-version-counter]")?.textContent).toBe("2/2");
    await new Promise((resolve) => { setTimeout(resolve, 100); });
    const during = server.requests.filter((name) => name === RUN_START).length;
    server.release(ACCEPTANCE);
    await expect.poll(() => server.requests.filter((name) => name === RUN_START).length).toBe(1);
    await expect.poll(() => turn()?.querySelector(".assistant-result")?.textContent).toBe("No change.");

    expect({ during, accepts: server.requests.filter((name) => name === ACCEPTANCE).length,
      unexpected: server.unexpected }).toEqual({ during: 0, accepts: 3, unexpected: [] });
    await expect.poll(() => workspace.card(OWN)).toBeUndefined();
  });

it("sends a message that the author sends while a Rejection waits after its answer, with the references at the send",
  async () => {
    const server = fakeServer([]);
    await openOnCompletedRun(server);
    clearDraftReferences(scope, draftEntries(scope).map(({ key }) => key));
    addDraftReferences(scope, [{ moved: false, candidate: { blockId: BLOCK },
      label: { chapter: "Chapter A", part: { kind: "paragraphs", first: 1, last: 1 }, candidate: true },
      reference: { kind: "proposal_candidate_text", chapter_id: CHAPTER, proposal_id: OWN.proposalId,
        operation_id: operationOf(OWN), revision_id: OWN.revisionId,
        coordinate_profile: "storyos.editor.utf16-code-unit.v1", start_offset: 0, end_offset: 3 } }]);
    server.version = { closes: [] };
    await decideHeld(server, "reject", REJECTION);

    const message = document.querySelector<HTMLTextAreaElement>('textarea[name="assistant-message"]')!;
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(message, "Help.");
    message.dispatchEvent(new Event("input", { bubbles: true }));
    message.focus();
    await userEvent.keyboard("{Enter}");
    // The page took the press: the message left the input.
    await expect.poll(() => message.value).toBe("");
    await new Promise((resolve) => { setTimeout(resolve, 100); });
    const during = server.starts.length;
    server.release(REJECTION);
    await expect.poll(() => server.starts.length).toBe(1);
    const sent = server.starts[0]!;

    // The resolved Rejection removed the reference to the rejected candidate before the send read the references.
    expect({ during, message: (JSON.parse(sent) as { create_agent_run_input: { author_message?: { text: string } } })
      .create_agent_run_input.author_message?.text, candidate: sent.includes("proposal_candidate_text"),
      draft: draftEntries(scope), unexpected: server.unexpected }).toEqual({ during: 0, message: "Help.",
      candidate: false, draft: [], unexpected: [] });
  });
