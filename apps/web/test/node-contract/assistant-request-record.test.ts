import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";

import type {
  GetAgentRunResponse, SelectionReference,
} from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import {
  createAssistantRequestRecord, resultText, type HeldSend, type RecordRun, type RequestReference,
  type RequestSnapshot, type SendInput, type TranscriptExchange,
} from "../../src/assistant-request-record.ts";
import { NO_RESULT_SENTENCE } from "../../src/assistant-run-outcome.ts";
import { replacedVersions } from "../../src/assistant-versions.ts";
import { runWatchFake } from "../browser-source/run-watch-fake.ts";

// The order cases of the request record of the assistant panel (#2150), with no browser: a fake Server that answers
// when the test selects, a fake browser storage, a fake page, and fake timers.
const fixture = <Value>(name: string): Value => JSON.parse(readFileSync(
  new URL(`../../../../generated/golden-wire/storyos-public-release-1/${name}`, import.meta.url), "utf8")) as Value;
const agentRun = fixture<GetAgentRunResponse>("get-agent-run.json");
const conversation = fixture<{ runs: object[] }>("get-project-conversation.json");
const created = fixture<{ effect: object }>("create-agent-run.json");
const tree = fixture<{ snapshot: { snapshot_id: string } }>("get-manuscript-tree.json");
const proposal = fixture<{ proposal: object }>("get-proposal.json");

const id = (suffix: string) => `018f0000-0000-7001-8000-000000215${suffix}`;
const scope = { owner_user_id: id("001"), project_id: id("002") };
const PROJECT = scope;
const CHAPTER = id("003");
const [RUN, OTHER_RUN, NEW_RUN] = [id("101"), id("102"), id("103")];
const [CONVERSATION, OTHER] = [id("201"), id("202")];
const PROPOSAL = id("301");
const P = `/api/v1/projects/${scope.project_id}`;
const RUN_READ = `GET ${P}/agent-runs/${RUN}`;
const WATCH = `${RUN_READ}/watch`;
/** The search of the Activity of a Snapshot for the Run ID of a record. */
const activityOf = (snapshotId: string) =>
  `GET ${P}/activity?snapshot_id=${snapshotId}&protocol_release=storyos.public.release.1`;
const TREE = `GET ${P}/manuscript/tree`;
const CHALLENGE = `POST ${P}/anti-forgery-challenges`;
const CREATE = `POST ${P}/agent-runs`;
const NEW_RUN_READ = `GET ${P}/agent-runs/${NEW_RUN}`;
const OPEN = (conversationId: string) => `GET ${P}/conversations/${conversationId}`;
const OTHER_RUN_READ = `GET ${P}/agent-runs/${OTHER_RUN}`;
const OTHER_WATCH = `${OTHER_RUN_READ}/watch`;
const PROPOSAL_READ = `GET ${P}/proposals/${PROPOSAL}`;
const OPEN_FAILED = "无法打开这段对话，请稍后再试。";
const REFUSED = "本次请求未被接收。请检查当前章节和写作助手状态。";
const SEND_FAILED = "无法提交请求，请稍后再试。";

const json = (body: object, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const runRead = (status: GetAgentRunResponse["status"], fields: object = {}) => ({ ...agentRun, project_scope: scope,
  run_id: RUN, conversation_id: CONVERSATION, status, decision: { kind: "absent" }, ...fields });
const WORKING = runRead("claimed");
const DONE = runRead("completed", { decision: { kind: "advisory", decision_id: id("111"), selected: true,
  text: "Done.", continuation: { kind: "absent" } } });
// A settled Run with one change that revised `PROPOSAL`. The module reads the Proposal for its source.
const LOCATION = { chapter_id: CHAPTER, manuscript_block_id: id("113"), base_authoritative_revision_id: id("114"),
  candidate_text: "Revised.", explanation: "Keep.", current: null };
const CHANGE = { kind: "prose_change", decision_id: id("112"), selected: true, text: "Kept.", producer_input: "[]",
  continuation: { kind: "absent" }, authoritative: false, opened_proposal: { kind: "absent" } };
const REVISED = runRead("completed", { decision: { ...CHANGE, locations: [{ ...LOCATION, outcome: { kind: "revised",
  proposal_id: PROPOSAL, operation_id: id("115"), revision_id: id("116"), validation_receipt_id: id("117"),
  prior_revision_id: id("118") } }] } });
/** `run` with one change that opened `PROPOSAL`: the module gives it to the editor with no Proposal read. */
const openedChange = (run: object) => ({ ...run, decision: { ...CHANGE, locations: [{ ...LOCATION, outcome: {
  kind: "opened", proposal_id: PROPOSAL, operation_id: id("115"), revision_id: id("116"),
  validation_receipt_id: id("117") } }] } });
const SOURCE = { ...proposal, project_scope: scope, proposal: { ...proposal.proposal, proposal_id: PROPOSAL,
  source: { kind: "agent_run_decision", run_id: RUN, decision_id: id("112") } } };
/** The read of a Conversation with one Run, `runId`: a settled Run, or a working Run with no result. */
const conversationRead = (conversationId: string, runId: string, working = false, message = "Earlier.") => ({
  ...conversation, project_scope: scope, conversation_id: conversationId, completeness: "complete",
  runs: [{ ...conversation.runs[0], run_id: runId, chapter_id: CHAPTER, author_message: message,
    ...working ? { status: "claimed", decision: { kind: "absent" }, results: [] } : {} }] });
const otherRun = runRead("completed", { run_id: OTHER_RUN, conversation_id: OTHER, decision: DONE.decision });
const DONE_NEW = { ...DONE, run_id: NEW_RUN };
const treeRead = { ...tree, project_scope: scope, snapshot: { ...tree.snapshot, project_scope: scope } };
const admitted = { ...created, project_scope: scope, conversation_id: CONVERSATION,
  effect: { ...created.effect, run_id: NEW_RUN, conversation_id: CONVERSATION } };
const challenge = fixture<object>("create-project-command-challenge.json");
const NOT_FOUND = { schema_id: "storyos.problem.v1", code: "resource_unavailable", message: "No." };
/** The Activity of a Snapshot with the creation of the Run `runId` for the record `correlationId`. */
const activity = (correlationId: string, runId: string) => `data: ${JSON.stringify({ event_kind: "agent_run_created",
  correlation_id: correlationId, project_scope: scope, payload: { run_id: runId } })}\n\n`;

type Answer = (init: RequestInit | undefined) => Response | Promise<Response>;
const accepted: Answer = () => json(admitted, 202);
/** A JSON body, or the text of an event stream. */
const response = (body: object | string, status = 200) => typeof body === "string"
  ? new Response(body, { status, headers: { "content-type": "text/event-stream" } }) : json(body, status);
/** An answer that comes when the test gives it. A late answer comes also after the abort of its request. */
function gate() {
  let give: (answer: () => Response) => void = () => {};
  const given = new Promise<() => Response>((resolve) => { give = resolve; });
  const state = { asked: false, aborted: false, answered: false };
  const answer: Answer = async (init) => {
    state.asked = true;
    init?.signal?.addEventListener("abort", () => { state.aborted = true; });
    const late = (await given)();
    state.answered = true;
    return late;
  };
  return { answer, give: (body: object | string, status = 200) => give(() => response(body, status)), state };
}

/**
 * A fake Server of the Project. It answers each request with the next answer of its queue for that exact request (the
 * method, the path, and the query), and records it. It records and throws on each other request.
 */
function fakeServer() {
  const queues = new Map<string, Answer[]>();
  const served: string[] = [];
  const unexpected: string[] = [];
  const watch = runWatchFake();
  // As a native fetch, it refuses a call with a `this`.
  const fetchImpl: typeof fetch = async function (this: unknown, input, init) {
    if (this !== undefined) throw new TypeError("Illegal invocation");
    const url = new URL(input instanceof Request ? input.url : String(input));
    const name = `${init?.method ?? "GET"} ${url.pathname}${url.search}`;
    const answer = queues.get(name)?.shift();
    if (answer === undefined) {
      unexpected.push(name);
      throw new Error(`unexpected request: ${name}`);
    }
    served.push(name);
    return await answer(init);
  };
  return {
    fetchImpl, served, unexpected, watch,
    /** Puts answers at the end of the queue of `name`. */
    serve(name: string, ...answers: (Answer | object | string)[]) {
      queues.set(name, [...queues.get(name) ?? [],
        ...answers.map((answer) => typeof answer === "function" ? answer as Answer : () => response(answer))]);
    },
    /** Holds the next answer of `name` until the test gives it. */
    hold(name: string) {
      const held = gate();
      this.serve(name, held.answer);
      return held;
    },
    /** Opens a Run Watch that the test holds. */
    watched(name = WATCH) { this.serve(name, (init: RequestInit | undefined) => watch.answer(init)); },
  };
}
type Server = ReturnType<typeof fakeServer>;

/** A browser storage. `refuse` makes it refuse a write, as a full storage does (#1696). */
function fakeStorage(refuse: (record: RequestReference) => boolean = () => false) {
  const items = new Map<string, string>();
  return {
    items,
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => {
      if (refuse(JSON.parse(value) as RequestReference)) throw new DOMException("full", "QuotaExceededError");
      items.set(key, value);
    },
    removeItem: (key: string) => { items.delete(key); },
  };
}
type Storage = ReturnType<typeof fakeStorage>;
const KEY = `prose_request:${scope.owner_user_id}:${scope.project_id}`;
const stored = (storage: Storage) => JSON.parse(storage.items.get(KEY) ?? "null") as RequestReference | null;

/** Fake timers. The follow and the Command Challenge wait use them. */
function fakeTimers() {
  const pending = new Map<number, { callback: () => void; timeout: number }>();
  let next = 0;
  return {
    pending,
    setTimeoutImpl: (callback: () => void, timeout: number) => {
      pending.set(next += 1, { callback, timeout });
      return next;
    },
    clearTimeoutImpl: (timer: number | ReturnType<typeof setTimeout>) => { pending.delete(Number(timer)); },
  };
}

const turn = () => new Promise((resolve) => setImmediate(resolve));
/** Waits until `condition` is true: the fake got the named request, or the module shows the named state. */
async function until(condition: () => boolean) {
  const end = Date.now() + 4_000;
  while (!condition()) {
    if (Date.now() > end) throw new Error("The condition did not become true in 4 s.");
    await turn();
  }
}
/**
 * Lets a late answer that left the fake reach the module. Only a step that must change nothing uses it: no change has
 * no event to wait for. The test also records each request, so a late answer that the module applies in error and that
 * sends a request shows in the record after this wait or after it.
 */
const quiet = async () => {
  for (let count = 0; count < 30; count += 1) await turn();
};

/** A stored record whose admission answer was lost: the module searches the Activity for its Run ID. */
const SEARCH: RequestReference = { scope, message: "Help.", chapterId: CHAPTER, correlationId: id("131"),
  idempotencyKey: id("132"), snapshotId: id("133") };
const SEARCH_READ = activityOf(SEARCH.snapshotId!);
const STORED: RequestReference = { ...SEARCH, runId: RUN, conversationId: CONVERSATION };
const opened: { close: () => void; reported: unknown[]; closing: { served: number | undefined } }[] = [];
const openedHandles = () => opened;
afterEach(() => { for (const record of opened.splice(0)) record.close(); });

/** The steps of the panel that the module runs. A test can set them at each moment. */
type Hooks = { onNewExchange?: (cause: "open" | "send") => void; clearDraft?: () => void; onAnswer?: () => void;
  onOpenedProposal?: () => void; onRefused?: (error: unknown, cause: "skills" | "command") => Promise<void> };
/** Starts a module on `server` with the record `record` in the storage. */
function begin(server: Server, { record, storage = fakeStorage(), hooks = {}, scope = PROJECT, start = true }: {
  record?: RequestReference; storage?: Storage; hooks?: Hooks; scope?: typeof PROJECT; start?: boolean } = {}) {
  if (record !== undefined) storage.items.set(KEY, JSON.stringify(record));
  const events = new EventTarget();
  const timers = fakeTimers();
  const located: string[] = [];
  const cleared: (readonly string[])[] = [];
  const reported: unknown[] = [];
  // Each message that a late refusal gives back to the composer of this module.
  const messagesBack: string[] = [];
  const module = createAssistantRequestRecord({ scope, baseUrl: "http://storyos.test", fetchImpl: server.fetchImpl,
    cryptoImpl: crypto, timers, page: { sessionStorage: storage, addEventListener: events.addEventListener.bind(events),
      removeEventListener: events.removeEventListener.bind(events) },
    onAnswer: () => hooks.onAnswer?.(),
    onOpenedProposal: (locator) => {
      located.push(locator.proposalId);
      hooks.onOpenedProposal?.();
    },
    onNewExchange: (cause) => hooks.onNewExchange?.(cause),
    clearDraft: (keys) => {
      cleared.push(keys);
      hooks.clearDraft?.();
    },
    onRefused: async (error, cause) => { await hooks.onRefused?.(error, cause); },
    onMessageBack: (message) => messagesBack.push(message),
    reportError: (error) => reported.push(error) });
  if (start) module.start();
  // The number of the requests that went before the first `close()`.
  const closing = { served: undefined as number | undefined, waits: false };
  const handle = {
    module, storage, timers, located, cleared, reported, messagesBack, hooks,
    closing,
    page: (event: "pagehide" | "pageshow") => events.dispatchEvent(new Event(event)),
    close: () => {
      closing.served ??= server.served.length;
      closing.waits = module.close();
    },
    /** What the panel shows: the Run and the Conversation of the record, the shown Run status, and the status. */
    view: () => {
      const { reference, run, status, sending, opening } = module.snapshot();
      return { runId: reference?.runId, conversationId: reference?.conversationId, run: run?.status, status, sending,
        opening: opening?.conversationId };
    },
    send: (fields: Partial<SendInput> = {}) => module.send({ message: "Next.", chapterId: CHAPTER, canSubmit: true,
      available: true, model: undefined, chosen: undefined, references: { references: [], labels: [], keys: [] },
      selected: undefined, onAdmitted: () => {}, onRecorded: undefined, onReturned: () => {}, ...fields }),
    /** A message that waits for the automatic save. */
    hold: (fields: Partial<HeldSend> = {}) => module.hold({ message: "Next.", chapterId: CHAPTER,
      references: { references: [], labels: [], keys: [] }, selected: undefined, onReturned: () => {}, ...fields }),
  };
  opened.push(handle);
  return handle;
}
type Handle = ReturnType<typeof begin>;

/**
 * Each thing that can be in progress while the record is not settled, and its start. `give` gives its answer, which
 * settles the record of `runId` in `CONVERSATION` and sends the requests `answered` when the record still shows. `again`
 * serves the reads `reads` of the next follow step.
 */
type Unsettled = { record: Handle; give: () => void; aborted: () => boolean; runId: string; answered: string[];
  again: { serve: () => void; reads: string[] } };
const UNSETTLED: { [name: string]: (server: Server) => Promise<Unsettled> } = {
  "a Run read": async (server) => {
    const held = server.hold(RUN_READ);
    const record = begin(server, { record: STORED });
    await until(() => held.state.asked);
    return { record, give: () => held.give(DONE), aborted: () => held.state.aborted, runId: RUN, answered: [],
      again: { serve: () => server.serve(RUN_READ, DONE), reads: [RUN_READ] } };
  },
  // The Run read after the search stays in the queue while the module applies no answer of the search.
  "the search of the Run ID": async (server) => {
    const held = server.hold(SEARCH_READ);
    const record = begin(server, { record: SEARCH });
    await until(() => held.state.asked);
    return { record, aborted: () => held.state.aborted, runId: RUN, answered: [RUN_READ],
      give: () => {
        server.serve(RUN_READ, DONE);
        held.give(activity(SEARCH.correlationId, RUN));
      },
      again: { serve: () => server.serve(SEARCH_READ, activity(SEARCH.correlationId, RUN)),
        reads: [SEARCH_READ, RUN_READ] } };
  },
  "an event of the Run Watch": async (server) => {
    server.serve(RUN_READ, WORKING);
    server.watched();
    const record = begin(server, { record: STORED });
    await until(() => server.watch.watches.length === 1);
    const watch = server.watch.last;
    return { record, give: () => watch.send(DONE), aborted: () => watch.closed, runId: RUN, answered: [],
      again: { serve: () => server.serve(RUN_READ, DONE), reads: [RUN_READ] } };
  },
  "a send after its admission": async (server) => {
    server.serve(TREE, treeRead);
    server.serve(CHALLENGE, challenge);
    server.serve(CREATE, accepted);
    const held = server.hold(NEW_RUN_READ);
    const record = begin(server);
    record.send();
    await until(() => held.state.asked);
    return { record, give: () => held.give(DONE_NEW), aborted: () => held.state.aborted, runId: NEW_RUN, answered: [],
      again: { serve: () => server.serve(NEW_RUN_READ, DONE_NEW), reads: [NEW_RUN_READ] } };
  },
};

/** The record, its Run, and the status. The end of a read also ends the send that waits for it. */
const shown = (record: Handle) => ({ ...record.view(), sending: undefined });

describe("the actions of the author while the record is not settled", () => {
  // The answer is in progress while the author acts, and it still settles the record that the module shows.
  it.each(Object.keys(UNSETTLED))(
    "refuses a Conversation selection, `新对话`, and a send during %s", async (name) => {
      const server = fakeServer();
      const { record, give, runId, answered } = await UNSETTLED[name]!(server);
      const before = { view: record.view(), served: [...server.served] };

      give();
      record.module.select(OTHER);
      record.module.newConversation();
      const sent = record.send();
      const refused = record.view();
      await until(() => record.view().run === "completed" && !record.view().sending);

      expect({ refused, sent, view: record.view(), choice: record.module.snapshot().reference?.conversationChoice,
        served: server.served, unexpected: server.unexpected }).toEqual({
        refused: { ...before.view, status: OPEN_FAILED }, sent: false,
        view: { runId, conversationId: CONVERSATION, run: "completed", status: OPEN_FAILED, sending: false,
          opening: undefined },
        choice: undefined, served: [...before.served, ...answered], unexpected: [] });
    });

  it.each(Object.keys(UNSETTLED))(
    "ends %s at `pagehide`, applies its answer in progress no more, and reads the Run at `pageshow`", async (name) => {
      const server = fakeServer();
      const { record, give, aborted, again } = await UNSETTLED[name]!(server);
      const before = { view: shown(record), aborted: true, served: server.served.length };

      give();
      record.page("pagehide");
      await quiet();
      const hidden = { view: shown(record), aborted: aborted(), served: server.served.length };
      again.serve();
      record.page("pageshow");
      await until(() => record.view().run === "completed");

      expect({ hidden, again: server.served.slice(hidden.served), unexpected: server.unexpected }).toEqual({
        hidden: before, again: again.reads, unexpected: [] });
    });

  it.each(Object.keys(UNSETTLED))(
    "applies no answer of %s that is in progress at the end of the module", async (name) => {
      const server = fakeServer();
      const { record, give, aborted } = await UNSETTLED[name]!(server);
      const before = { view: shown(record), stored: stored(record.storage), served: [...server.served] };

      give();
      record.close();
      await quiet();

      expect({ view: shown(record), stored: stored(record.storage), served: server.served, aborted: aborted(),
        unexpected: server.unexpected }).toEqual({ ...before, aborted: true, unexpected: [] });
    });
});

/** Mounts the module on a settled record of `RUN` in `CONVERSATION`. */
async function settled(server: Server, storage?: Storage, hooks: Hooks = {}) {
  server.serve(RUN_READ, DONE);
  const record = begin(server, { record: STORED, hooks, ...storage === undefined ? {} : { storage } });
  await until(() => record.view().run === "completed");
  return record;
}

/** The two reads of the open of `OTHER`. `holdOpen` holds the read `late` and serves the read before it. */
const OPEN_READS = [["the Conversation read", OPEN(OTHER)], ["the Run read of the newest Run", OTHER_RUN_READ]];
function holdOpen(server: Server, late: string, working = false) {
  if (late === OTHER_RUN_READ) server.serve(OPEN(OTHER), conversationRead(OTHER, OTHER_RUN, working));
  return server.hold(late);
}
const openAnswer = (late: string) => late === OTHER_RUN_READ ? otherRun : conversationRead(OTHER, OTHER_RUN);
const SETTLED_VIEW = { runId: RUN, conversationId: CONVERSATION, run: "completed", status: "", sending: false,
  opening: undefined };
const WORKING_OTHER = { ...otherRun, status: "claimed", decision: { kind: "absent" } };
/** What the panel shows of the record: the view, the author message, the answer, and the lines of the open. */
const shownOf = (record: Handle) => {
  const { reference, run } = record.module.snapshot();
  return { view: record.view(), message: reference?.message, answer: run === undefined ? undefined : resultText(run),
    opened: reference?.opened };
};
const LATER_SHOWN = { view: { ...SETTLED_VIEW, runId: NEW_RUN }, message: "Later.", answer: "Later answer.",
  opened: { conversationId: CONVERSATION, firstRunId: NEW_RUN, truncated: false } };
/** Selects `OTHER` with `late` held, then selects `CONVERSATION`, whose newest Run is now `NEW_RUN`. */
async function selectTwice(server: Server, record: Handle, late: string, { working = false } = {}) {
  const held = holdOpen(server, late, working);
  server.serve(OPEN(CONVERSATION), conversationRead(CONVERSATION, NEW_RUN, false, "Later."));
  server.serve(NEW_RUN_READ, { ...DONE_NEW, decision: { ...DONE.decision, text: "Later answer." } });
  record.module.select(OTHER);
  await until(() => held.state.asked);
  const first = record.module.snapshot().reference?.correlationId;
  record.module.select(CONVERSATION);
  return { held, first };
}

describe("the open of a Conversation", () => {
  it.each(OPEN_READS)("shows the later selection when %s of the earlier selection answers after it", async (_, late) => {
    const server = fakeServer();
    const record = await settled(server);
    const held = holdOpen(server, late!);
    server.serve(OPEN(CONVERSATION), conversationRead(CONVERSATION, RUN));
    server.serve(RUN_READ, DONE);

    record.module.select(OTHER);
    await until(() => held.state.asked);
    const first = record.module.snapshot().reference?.correlationId;
    record.module.select(CONVERSATION);
    await until(() => record.module.snapshot().reference?.correlationId !== first
      && record.module.snapshot().opening === undefined);
    const later = record.view();
    held.give(openAnswer(late!));
    await until(() => held.state.answered);
    await quiet();

    expect({ later, view: record.view(), stored: stored(record.storage)?.conversationId,
      unexpected: server.unexpected }).toEqual({ later: SETTLED_VIEW, view: SETTLED_VIEW, stored: CONVERSATION,
      unexpected: [] });
  });

  it.each(OPEN_READS)("refuses `新对话` and a send during %s of an open", async (_, late) => {
    const server = fakeServer();
    const record = await settled(server);
    const held = holdOpen(server, late!);
    if (late === OPEN(OTHER)) server.serve(OTHER_RUN_READ, otherRun);
    record.module.select(OTHER);
    await until(() => held.state.asked);
    const before = record.view();

    record.module.newConversation();
    const sent = record.send();
    const refused = { view: record.view(), choice: record.module.snapshot().reference?.conversationChoice, sent };
    held.give(openAnswer(late!));
    await until(() => record.view().conversationId === OTHER);

    expect({ refused, view: record.view(), served: server.served, unexpected: server.unexpected }).toEqual({
      refused: { view: before, choice: undefined, sent: false },
      view: { runId: OTHER_RUN, conversationId: OTHER, run: "completed", status: "", sending: false,
        opening: undefined },
      served: [RUN_READ, OPEN(OTHER), OTHER_RUN_READ], unexpected: [] });
  });

  it.each(OPEN_READS)("keeps the earlier record when %s of an open fails after `pagehide`, and applies a later open",
    async (_, late) => {
      const server = fakeServer();
      const record = await settled(server);
      const failing = holdOpen(server, late!);
      record.module.select(OTHER);
      await until(() => failing.state.asked);

      record.page("pagehide");
      failing.give(NOT_FOUND, 404);
      await until(() => record.view().opening === undefined);
      const failed = { view: record.view(), stored: stored(record.storage)?.conversationId };
      server.serve(OPEN(OTHER), conversationRead(OTHER, OTHER_RUN));
      server.serve(OTHER_RUN_READ, otherRun);
      record.module.select(OTHER);
      await until(() => record.view().conversationId === OTHER);

      expect({ failed, view: record.view(), unexpected: server.unexpected }).toEqual({
        failed: { view: SETTLED_VIEW, stored: CONVERSATION },
        view: { runId: OTHER_RUN, conversationId: OTHER, run: "completed", status: "", sending: false,
          opening: undefined },
        unexpected: [] });
    });

  // A follow that starts between `pagehide` and `pageshow` starts in the hidden step: it reads the Run at `pageshow`,
  // and opens the Run Watch after that read.
  it("opens no Run Watch for the working newest Run of an open that answers after `pagehide` until `pageshow`",
    async () => {
      const server = fakeServer();
      const record = await settled(server);
      const working = { ...otherRun, status: "claimed", decision: { kind: "absent" } };
      server.serve(OPEN(OTHER), conversationRead(OTHER, OTHER_RUN, true));
      const held = server.hold(OTHER_RUN_READ);
      record.module.select(OTHER);
      await until(() => held.state.asked);

      record.page("pagehide");
      held.give(working);
      await until(() => record.view().conversationId === OTHER);
      await quiet();
      const hidden = { view: record.view(), served: server.served.length, watches: server.watch.watches.length };
      server.serve(OTHER_RUN_READ, working);
      server.watched(OTHER_WATCH);
      record.page("pageshow");
      await until(() => server.watch.watches.length === 1);

      expect({ hidden, again: server.served.slice(hidden.served), unexpected: server.unexpected }).toEqual({
        hidden: { view: { runId: OTHER_RUN, conversationId: OTHER, run: "claimed", status: "", sending: false,
          opening: undefined }, served: 3, watches: 0 },
        again: [OTHER_RUN_READ, OTHER_WATCH], unexpected: [] });
    });

  it.each(OPEN_READS)("changes nothing when %s of the earlier selection fails after a later selection",
    async (_, late) => {
      const server = fakeServer();
      const record = await settled(server);
      const { held, first } = await selectTwice(server, record, late!);
      await until(() => record.module.snapshot().reference?.correlationId !== first
        && record.module.snapshot().opening === undefined);
      const selected = shownOf(record);

      held.give({ ...NOT_FOUND, code: "project_store_unavailable" }, 503);
      await until(() => held.state.answered);
      await quiet();

      expect({ selected, shown: shownOf(record), openFailed: record.module.snapshot().openFailed,
        stored: stored(record.storage)?.conversationId, served: server.served, unexpected: server.unexpected })
        .toEqual({ selected: LATER_SHOWN, shown: LATER_SHOWN, openFailed: false, stored: CONVERSATION,
          served: [RUN_READ, ...late === OTHER_RUN_READ ? [OPEN(OTHER)] : [], late, OPEN(CONVERSATION), NEW_RUN_READ],
          unexpected: [] });
    });

  it("opens no Run Watch for the working newest Run of an earlier selection whose Run read answers after a later one",
    async () => {
      const server = fakeServer();
      const record = await settled(server);
      const { held, first } = await selectTwice(server, record, OTHER_RUN_READ, { working: true });
      await until(() => record.module.snapshot().reference?.correlationId !== first
        && record.module.snapshot().opening === undefined);

      held.give(WORKING_OTHER);
      await until(() => held.state.answered);
      await quiet();

      expect({ shown: shownOf(record), watches: server.watch.watches.length, served: server.served,
        unexpected: server.unexpected }).toEqual({ shown: LATER_SHOWN, watches: 0,
        served: [RUN_READ, OPEN(OTHER), OTHER_RUN_READ, OPEN(CONVERSATION), NEW_RUN_READ], unexpected: [] });
    });

  it("opens the Run Watch of the working newest Run of an open only after its Run read, and reads that Run one time",
    async () => {
      const server = fakeServer();
      const record = await settled(server);
      server.serve(OPEN(OTHER), conversationRead(OTHER, OTHER_RUN, true));
      const held = server.hold(OTHER_RUN_READ);
      server.watched(OTHER_WATCH);
      record.module.select(OTHER);
      await until(() => held.state.asked);
      await quiet();
      const reading = { served: [...server.served], open: server.watch.open };

      held.give(WORKING_OTHER);
      await until(() => server.watch.open === 1);

      expect({ reading, served: server.served, run: record.view().run, unexpected: server.unexpected }).toEqual({
        reading: { served: [RUN_READ, OPEN(OTHER), OTHER_RUN_READ], open: 0 },
        served: [RUN_READ, OPEN(OTHER), OTHER_RUN_READ, OTHER_WATCH], run: "claimed", unexpected: [] });
    });

  it.each(OPEN_READS)("applies no answer of %s after the end of the module", async (_, late) => {
    const server = fakeServer();
    const record = await settled(server);
    const held = holdOpen(server, late!);
    record.module.select(OTHER);
    await until(() => held.state.asked);
    const before = { view: record.view(), stored: stored(record.storage) };

    record.close();
    held.give(openAnswer(late!));
    await until(() => held.state.answered);
    await quiet();

    expect({ view: record.view(), stored: stored(record.storage), unexpected: server.unexpected })
      .toEqual({ ...before, unexpected: [] });
  });
});

describe("a send", () => {
  it.each(["before its record", "after its record"])(
    "refuses a Conversation selection, `新对话`, and a new send %s", async (step) => {
      const server = fakeServer();
      const record = await settled(server);
      server.serve(TREE, treeRead);
      let held: ReturnType<typeof gate>;
      if (step === "before its record") held = server.hold(CHALLENGE);
      else {
        server.serve(CHALLENGE, challenge);
        held = server.hold(CREATE);
      }
      record.send();
      await until(() => held.state.asked);
      const before = { view: record.view(), served: [...server.served] };

      record.module.select(OTHER);
      record.module.newConversation();
      const sent = record.send();

      expect({ view: record.view(), served: server.served, sent, unexpected: server.unexpected }).toEqual({
        view: { ...before.view, status: OPEN_FAILED }, served: before.served, sent: false, unexpected: [] });
    });

  it.each([["the Challenge", CHALLENGE], ["the command", CREATE]])(
    "reads the Run of a send only at `pageshow` when `pagehide` comes before %s answers", async (_, late) => {
      const server = fakeServer();
      const record = begin(server);
      server.serve(TREE, treeRead);
      if (late === CREATE) server.serve(CHALLENGE, challenge);
      const held = server.hold(late!);
      if (late === CHALLENGE) server.serve(CREATE, accepted);
      record.send();
      await until(() => held.state.asked);

      record.page("pagehide");
      if (late === CHALLENGE) held.give(challenge);
      else held.give(admitted, 202);
      await until(() => stored(record.storage)?.runId === NEW_RUN);
      await quiet();
      const hidden = { view: record.view(), stored: stored(record.storage)?.runId, served: [...server.served] };
      server.serve(NEW_RUN_READ, DONE_NEW);
      record.page("pageshow");
      await until(() => record.view().run === "completed");

      expect({ hidden, view: record.view(), unexpected: server.unexpected }).toEqual({
        hidden: { view: { runId: NEW_RUN, conversationId: CONVERSATION, run: undefined, status: "", sending: true,
          opening: undefined }, stored: NEW_RUN, served: [TREE, CHALLENGE, CREATE] },
        view: { runId: NEW_RUN, conversationId: CONVERSATION, run: "completed", status: "", sending: false,
          opening: undefined },
        unexpected: [] });
    });

  it.each([["the Challenge", CHALLENGE], ["the command", CREATE]])(
    "opens one Run Watch after the Run read at `pageshow` for a working Run of a send when `pagehide` comes before %s "
    + "answers", async (_, late) => {
      const server = fakeServer();
      const record = begin(server);
      server.serve(TREE, treeRead);
      if (late === CREATE) server.serve(CHALLENGE, challenge);
      const held = server.hold(late!);
      if (late === CHALLENGE) server.serve(CREATE, accepted);
      record.send();
      await until(() => held.state.asked);

      record.page("pagehide");
      if (late === CHALLENGE) held.give(challenge);
      else held.give(admitted, 202);
      await until(() => stored(record.storage)?.runId === NEW_RUN);
      await quiet();
      const hidden = { served: server.served.length, open: server.watch.open };
      server.serve(NEW_RUN_READ, { ...DONE_NEW, status: "claimed", decision: { kind: "absent" } });
      server.watched(`${NEW_RUN_READ}/watch`);
      record.page("pageshow");
      await until(() => server.watch.open === 1);
      await quiet();

      expect({ hidden, again: server.served.slice(hidden.served), open: server.watch.open,
        status: record.module.snapshot().status, unexpected: server.unexpected }).toEqual({
        hidden: { served: 3, open: 0 }, again: [NEW_RUN_READ, `${NEW_RUN_READ}/watch`], open: 1, status: "",
        unexpected: [] });
    });

  it("sends no command when the module ends during the wait of a Challenge rate limit", async () => {
    const server = fakeServer();
    const record = begin(server);
    server.serve(TREE, treeRead);
    server.serve(CHALLENGE, () => new Response(JSON.stringify({ schema_id: "storyos.problem.v1",
      code: "challenge_rate_limited", message: "Later." }), { status: 429,
      headers: { "content-type": "application/json", "retry-after": "38" } }));
    record.send();
    await until(() => record.timers.pending.size === 1);
    const waits = [...record.timers.pending.values()].map((timer) => timer.timeout);

    record.close();
    await quiet();

    expect({ waits, pending: record.timers.pending.size, served: server.served, stored: stored(record.storage),
      unexpected: server.unexpected }).toEqual({ waits: [38_000], pending: 0, served: [TREE, CHALLENGE],
      stored: null, unexpected: [] });
  });

  it("sends no command when the Challenge answers after the end of the module", async () => {
    const server = fakeServer();
    const record = begin(server);
    server.serve(TREE, treeRead);
    const held = server.hold(CHALLENGE);
    record.send();
    await until(() => held.state.asked);

    record.close();
    held.give(challenge);
    await until(() => held.state.answered);
    await quiet();

    expect({ served: server.served, stored: stored(record.storage), unexpected: server.unexpected })
      .toEqual({ served: [TREE, CHALLENGE], stored: null, unexpected: [] });
  });

  // Issue 2623: the composer and the panel each end the module at a change of the view.
  it.each(["send", "hold"] as const)("tells one time at its end that a message of %s has no command", async (step) => {
    const server = fakeServer();
    const record = begin(server);
    const held = server.hold(TREE);
    server.serve(CHALLENGE, challenge);
    record[step]();
    if (step === "send") await until(() => held.state.asked && server.served.includes(CHALLENGE));

    record.close();
    expect([record.closing.waits, record.module.close()]).toEqual([true, false]);
  });

  it("sends no command when the tree read answers after the Challenge and after the end of the module", async () => {
    const server = fakeServer();
    const record = begin(server);
    const held = server.hold(TREE);
    server.serve(CHALLENGE, challenge);
    record.send();
    await until(() => held.state.asked && server.served.includes(CHALLENGE));
    await quiet();

    record.close();
    held.give(treeRead);
    await until(() => held.state.answered);
    await quiet();

    expect({ served: [...server.served].sort(), stored: stored(record.storage), unexpected: server.unexpected })
      .toEqual({ served: [TREE, CHALLENGE].sort(), stored: null, unexpected: [] });
  });

  // ADR 0123: the exchange shows at the click, and the record is stored later, at the same moment as before.
  it("shows the exchange of a send to the steps of the panel at its start, before the storage write", async () => {
    const server = fakeServer();
    const seen: { shown: string | undefined; stored: string | undefined }[] = [];
    const storage = fakeStorage();
    const record = await settled(server, storage, { onNewExchange: () => seen.push({
      shown: record.module.snapshot().shownSend?.message, stored: stored(storage)?.message }) });
    server.serve(TREE, treeRead);
    server.serve(CHALLENGE, challenge);
    const held = server.hold(CREATE);
    record.send();
    await until(() => held.state.asked);

    expect({ seen, stored: stored(storage)?.message, unexpected: server.unexpected }).toEqual({
      seen: [{ shown: "Next.", stored: "Help." }], stored: "Next.", unexpected: [] });
  });
});

/** The ends of a send that the composer gets: `onAdmitted` and `onReturned`, in their order. */
function ends() {
  const seen: string[] = [];
  return { seen, fields: { onAdmitted: () => seen.push("admitted"), onReturned: () => seen.push("returned") } };
}
const SKILL_SELECTION = { references: [{ name: "dialogue-style-guide", package_digest: `sha256:${"a".repeat(64)}` }],
  unavailable: () => {} };
const commandProblem = (code: string, status: number) => () => json({ schema_id: "storyos.problem.v1", code,
  message: "No." }, status);
const lostAnswer = () => { throw new TypeError("Failed to fetch"); };

// Each end of a send with no admission, its answers, and the status that the module shows after it.
const RETURNS: [string, (server: Server) => void, Partial<SendInput>, string][] = [
  ["a failed tree read", (server) => {
    server.serve(TREE, lostAnswer);
    server.serve(CHALLENGE, challenge);
  }, {}, SEND_FAILED],
  ["a failed Command Challenge", (server) => {
    server.serve(TREE, treeRead);
    server.serve(CHALLENGE, lostAnswer);
  }, {}, SEND_FAILED],
  ["a refusal of the command", (server) => {
    server.serve(TREE, treeRead);
    server.serve(CHALLENGE, challenge);
    server.serve(CREATE, commandProblem("conversation_busy", 422));
  }, {}, REFUSED],
  ["a refusal of the Skills", (server) => {
    server.serve(TREE, treeRead);
    server.serve(CHALLENGE, challenge);
    server.serve(CREATE, commandProblem("skill_selection_unavailable", 422));
  }, { selected: SKILL_SELECTION }, "所选技能现在不可用，消息没有发送。请重新选择技能，或直接发送。"],
  ["no answer of the command", (server) => {
    server.serve(TREE, treeRead);
    server.serve(CHALLENGE, challenge);
    server.serve(CREATE, lostAnswer);
  }, {}, "无法确认请求结果，请稍后检查。"],
  ["the sentence of an acknowledgement that cannot come again", (server) => {
    server.serve(TREE, treeRead);
    server.serve(CHALLENGE, challenge);
    server.serve(CREATE, commandProblem("historical_acknowledgement_unavailable", 409));
  }, {}, "原始回复无法恢复。请刷新后查看当前结果。"],
];

describe("the end of a send for the composer (ADR 0123)", () => {
  it.each(RETURNS)("calls `onReturned` exactly one time and no `onAdmitted` when a send ends with %s",
    async (_, serve, fields, status) => {
      const server = fakeServer();
      const record = await settled(server);
      serve(server);
      const end = ends();

      record.send({ ...fields, ...end.fields });
      await until(() => !record.view().sending);
      await quiet();

      expect({ ends: end.seen, status: record.view().status, shown: record.module.snapshot().shownSend,
        unexpected: server.unexpected }).toEqual({ ends: ["returned"], status, shown: undefined, unexpected: [] });
    });

  it("keeps the record of a send with the sentence of a `409` acknowledgement, and gives the message back", async () => {
    const server = fakeServer();
    const record = await settled(server);
    RETURNS[5]![1](server);
    const end = ends();

    record.send(end.fields);
    await until(() => !record.view().sending);
    await quiet();

    expect({ ends: end.seen, view: record.view(), message: record.module.snapshot().reference?.message,
      stored: stored(record.storage)?.message, served: server.served, unexpected: server.unexpected }).toEqual({
      ends: ["returned"], view: { runId: undefined, conversationId: CONVERSATION, run: undefined,
        status: "原始回复无法恢复。请刷新后查看当前结果。", sending: false, opening: undefined },
      message: "Next.", stored: "Next.", served: [RUN_READ, TREE, CHALLENGE, CREATE], unexpected: [] });
  });

  it("calls `onAdmitted` one time and never `onReturned` after the admission of a send", async () => {
    const server = fakeServer();
    const record = await settled(server);
    server.serve(TREE, treeRead);
    server.serve(CHALLENGE, challenge);
    server.serve(CREATE, accepted);
    server.serve(NEW_RUN_READ, DONE_NEW);
    const end = ends();

    record.send(end.fields);
    await until(() => record.view().run === "completed" && !record.view().sending);
    await quiet();

    expect({ ends: end.seen, unexpected: server.unexpected }).toEqual({ ends: ["admitted"], unexpected: [] });
  });

  // The Run exists, so for the composer the send is admitted: the message does not go back before new text.
  it("ends a send as an admission when its command gets no answer after the module applied an answer of its Run",
    async () => {
      const server = fakeServer();
      const record = await settled(server);
      server.serve(TREE, treeRead);
      server.serve(CHALLENGE, challenge);
      let fail = () => {};
      const failed = new Promise<void>((resolve) => { fail = resolve; });
      server.serve(CREATE, async () => {
        await failed;
        throw new TypeError("Failed to fetch");
      });
      const end = ends();
      record.send(end.fields);
      await until(() => server.served.includes(CREATE));
      const sent = stored(record.storage)!;
      server.serve(activityOf(sent.snapshotId!), activity(sent.correlationId, NEW_RUN));
      server.serve(NEW_RUN_READ, DONE_NEW);
      // A Run read of the stored record while its command waits: the search finds the Run, and the read answers.
      void record.module.runControl().refresh();
      await until(() => record.view().run === "completed");

      fail();
      await until(() => !record.view().sending);
      await quiet();

      expect({ ends: end.seen, view: record.view(), unexpected: server.unexpected }).toEqual({
        ends: ["admitted"], view: { runId: NEW_RUN, conversationId: CONVERSATION, run: "completed", status: "",
          sending: false, opening: undefined }, unexpected: [] });
    });
});

describe("a message that waits for the automatic save (`hold`, ADR 0123)", () => {
  /** A settled module that records each `onNewExchange` and each `onReturned` of a held message. */
  async function holding(server: Server) {
    const calls: string[] = [];
    const record = await settled(server, undefined, { onNewExchange: (cause) => calls.push(`onNewExchange ${cause}`) });
    return { record, calls, onReturned: () => calls.push("onReturned") };
  }

  it("shows a held message at once with no request, and its release removes it with no `onReturned`", async () => {
    const server = fakeServer();
    const { record, calls, onReturned } = await holding(server);
    record.module.setStatus(SEND_FAILED);

    const release = record.hold({ onReturned });
    const held = { shown: record.module.snapshot().shownSend?.message, status: record.view().status };
    release!();

    expect({ held, shown: record.module.snapshot().shownSend, calls, served: server.served,
      unexpected: server.unexpected }).toEqual({ held: { shown: "Next.", status: "" }, shown: undefined,
      calls: ["onNewExchange send"], served: [RUN_READ], unexpected: [] });
  });

  it("calls `onNewExchange` one time for a held message and its send, and a release after the send changes nothing",
    async () => {
      const server = fakeServer();
      const { record, calls, onReturned } = await holding(server);
      server.serve(TREE, treeRead);
      server.serve(CHALLENGE, challenge);
      const command = server.hold(CREATE);
      const release = record.hold({ onReturned });

      record.send();
      await until(() => command.state.asked);
      release!();

      expect({ shown: record.module.snapshot().reference?.message, calls, unexpected: server.unexpected }).toEqual({
        shown: "Next.", calls: ["onNewExchange send"], unexpected: [] });
    });

  it.each([["the open of a Conversation whose read waits", (record: Handle) => record.module.select(OTHER),
    ["onNewExchange send", "onReturned", "onNewExchange open"]],
  ["`新对话`", (record: Handle) => record.module.newConversation(), ["onNewExchange send", "onReturned"]]])(
    "gives a held message back one time at %s, and a later release calls nothing", async (_, act, expected) => {
      const server = fakeServer();
      const { record, calls, onReturned } = await holding(server);
      server.hold(OPEN(OTHER));
      const release = record.hold({ onReturned });

      act(record);
      const returned = [...calls];
      release!();

      expect({ returned, calls, shown: record.module.snapshot().shownSend, unexpected: server.unexpected }).toEqual({
        returned: expected, calls: expected, shown: undefined, unexpected: [] });
    });

  it("gives a held message back when the open of a Conversation fails", async () => {
    const server = fakeServer();
    const { record, calls, onReturned } = await holding(server);
    server.serve(OPEN(OTHER), () => json(NOT_FOUND, 404));
    record.hold({ onReturned });

    record.module.select(OTHER);
    await until(() => record.view().status === OPEN_FAILED);

    expect({ calls, shown: record.module.snapshot().shownSend, unexpected: server.unexpected }).toEqual({
      calls: ["onNewExchange send", "onReturned", "onNewExchange open"], shown: undefined, unexpected: [] });
  });

  it.each([["an empty message", async (server: Server) => (await settled(server)), { message: "" }],
    ["a record that is not settled", async (server: Server) => {
      server.hold(SEARCH_READ);
      return begin(server, { record: SEARCH });
    }, {}],
    ["a send", async (server: Server) => {
      const record = await settled(server);
      server.serve(TREE, treeRead);
      server.hold(CHALLENGE);
      record.send();
      return record;
    }, {}],
    ["an open", async (server: Server) => {
      const record = await settled(server);
      server.hold(OPEN(OTHER));
      record.module.select(OTHER);
      return record;
    }, {}]] as const)("refuses to hold a message during %s, as a send refuses it", async (_, start, fields) => {
    const server = fakeServer();
    const record = await start(server);
    const shown = record.module.snapshot().shownSend;

    const release = record.hold(fields);

    expect({ release, shown: record.module.snapshot().shownSend === shown }).toEqual({ release: undefined,
      shown: true });
  });
});

describe("a send whose command answers after the end of the module", () => {
  /** A module on a settled record sends, and ends while its command waits. Its storage holds the record of the send. */
  async function ended(server: Server, { fresh = false } = {}) {
    const storage = fakeStorage();
    const first = await settled(server, storage);
    if (fresh) first.module.newConversation();
    server.serve(TREE, treeRead);
    server.serve(CHALLENGE, challenge);
    const command = server.hold(CREATE);
    // The callbacks of the send, and of the open module of `reopened`, in the order of their calls.
    const calls: string[] = [];
    first.hooks.onRefused = async (_, cause) => { calls.push(`onRefused ${cause}`); };
    first.send({ onAdmitted: () => calls.push("onAdmitted"), onRecorded: () => calls.push("onRecorded"),
      selected: { references: [{
        name: "dialogue-style-guide", package_digest: `sha256:${"a".repeat(64)}` }],
      unavailable: () => calls.push("unavailable") } });
    await until(() => command.state.asked);
    first.close();
    return { first, storage, command, sent: stored(storage)!, calls };
  }
  /** A later module of the Project on the same storage finds the admitted Run of the send. */
  async function later(server: Server, storage: Storage, sent: RequestReference) {
    server.serve(activityOf(sent.snapshotId!), activity(sent.correlationId, NEW_RUN));
    server.serve(NEW_RUN_READ, DONE_NEW);
    const module = begin(server, { storage });
    await until(() => module.view().run === "completed");
    return module;
  }
  // What a later module did with the stored record before the answer, and the stored record after the answer.
  const LATER: [string, (server: Server, storage: Storage, sent: RequestReference) => Promise<void>,
    (sent: RequestReference, before: RequestReference) => RequestReference][] = [
    ["no change by a later module", async () => {},
      (sent) => ({ ...sent, runId: NEW_RUN, conversationId: CONVERSATION })],
    ["`新对话` of a later module that found the Run", async (server, storage, sent) => {
      (await later(server, storage, sent)).module.newConversation();
    }, (_, before) => before],
    ["the open of another Conversation by a later module that found the Run", async (server, storage, sent) => {
      const module = await later(server, storage, sent);
      server.serve(OPEN(OTHER), conversationRead(OTHER, OTHER_RUN));
      server.serve(OTHER_RUN_READ, otherRun);
      module.module.select(OTHER);
      await until(() => module.view().conversationId === OTHER);
    }, (_, before) => before],
  ];
  // The ended module clears the draft of the send after it applied the admission. Each applied Run answer clears it too.
  it.each(LATER)("stores the admitted Run only into the record of the send after %s, and reads no Run",
    async (_, act, after) => {
      const server = fakeServer();
      const { first, storage, command, sent } = await ended(server);
      await act(server, storage, sent);
      const before = { stored: stored(storage)!, served: [...server.served], cleared: first.cleared.length };

      command.give(admitted, 202);
      await until(() => first.cleared.length > before.cleared);

      expect({ stored: stored(storage), served: server.served, unexpected: server.unexpected }).toEqual({
        stored: after(sent, before.stored), served: before.served, unexpected: [] });
    });

  it("restores the earlier record when the Server refuses the command after the end of the module", async () => {
    const server = fakeServer();
    const { storage, command } = await ended(server);

    command.give({ schema_id: "storyos.problem.v1", code: "conversation_busy", message: "Busy." }, 422);
    await until(() => stored(storage)?.correlationId === STORED.correlationId);

    expect({ stored: stored(storage), unexpected: server.unexpected }).toEqual({ stored: STORED, unexpected: [] });
  });

  // #2155: the late answer of a send of an ended module goes to the open module of the Project when that module shows
  // the record of the send. Else it changes only the stored record.
  const problem = (code: string) => ({ schema_id: "storyos.problem.v1", code, message: "No." });
  const PENDING = "请求结果仍待确认。你可以重新加载页面，或开始新对话。";
  const facts = (record: Handle) => {
    const { reference, run, status, unresolved, sending } = record.module.snapshot();
    return { message: reference?.message, runId: reference?.runId, conversationId: reference?.conversationId,
      run: run?.status, status, unresolved, sending };
  };
  const SENT = { message: "Next.", runId: undefined, conversationId: CONVERSATION, run: undefined, status: PENDING,
    unresolved: true, sending: false };
  const EARLIER = (status: string) => ({ message: "Help.", runId: RUN, conversationId: CONVERSATION, run: "completed",
    status, unresolved: false, sending: false });
  const WORKING_NEW = { ...DONE_NEW, status: "claimed", decision: { kind: "absent" } };
  const conversationOf = (body: unknown) =>
    (body as { create_agent_run_input: { conversation: unknown } } | undefined)?.create_agent_run_input.conversation;
  /** Serves a send of `open` after its record, and gives the Conversation of the command. */
  async function sendAgain(server: Server, open: Handle) {
    server.serve(TREE, treeRead);
    server.serve(CHALLENGE, challenge);
    let body: unknown;
    server.serve(CREATE, (init: RequestInit | undefined) => {
      body = JSON.parse(String(init?.body));
      return json(admitted, 202);
    });
    server.serve(NEW_RUN_READ, DONE_NEW);
    const sent = open.send();
    if (sent) await until(() => open.view().run === "completed" && open.view().runId === NEW_RUN);
    return { sent, conversation: conversationOf(body) };
  }
  /**
   * Ends a module during its send, and starts the open module of the Project on the same storage. `search` is the
   * answer of the search of the open module, or `"held"`. By default the search finds no Run.
   */
  async function reopened(server: Server, search: Answer | object | string = activity(id("199"), NEW_RUN)) {
    const left = await ended(server);
    const searched = search === "held" ? server.hold(activityOf(left.sent.snapshotId!))
      : (server.serve(activityOf(left.sent.snapshotId!), search), undefined);
    const open = begin(server, { storage: left.storage, hooks: {
      onNewExchange: (cause) => left.calls.push(`open onNewExchange ${cause}`),
      onAnswer: () => left.calls.push("open onAnswer"),
      onRefused: async (_, cause) => { left.calls.push(`open onRefused ${cause}`); } } });
    if (searched === undefined) await until(() => open.module.snapshot().status !== "" || open.view().run !== undefined);
    else await until(() => searched.state.asked);
    await quiet();
    return { ...left, open, searched, before: server.served.length };
  }

  it.each([["the command", "conversation_busy", REFUSED], ["the Skills", "skill_selection_unavailable",
    "所选技能现在不可用，消息没有发送。请重新选择技能，或直接发送。"],
  ["the assistance", "assistance_unavailable", "写作助手当前不可用。你仍可以直接写作。"]])(
    "shows the earlier record in the open module after a late refusal of %s, and sends with its Conversation",
    async (_, code, sentence) => {
      const server = fakeServer();
      const { open, command, storage, first, before, calls } = await reopened(server);
      const shown = facts(open);
      const cleared = first.cleared.length;

      command.give(problem(code!), 422);
      await until(() => command.state.answered);
      await quiet();
      const refused = { view: facts(open), stored: stored(storage), served: server.served.slice(before),
        cleared: [first.cleared.length - cleared, open.cleared.length], calls: [...calls] };
      const again = await sendAgain(server, open);

      expect({ shown, refused, ...again, unexpected: server.unexpected }).toEqual({
        shown: SENT,
        refused: { view: EARLIER(sentence!), stored: STORED, served: [], cleared: [0, 0],
          calls: ["onRecorded", `open onRefused ${code === "skill_selection_unavailable" ? "skills" : "command"}`] },
        sent: true,
        conversation: { kind: "existing", conversation_id: CONVERSATION, after_run_id: RUN }, unexpected: [] });
    });

  it("reads and follows the Run of a late admission in the open module, with one Run read and one Run Watch",
    async () => {
      const server = fakeServer();
      const { open, command, storage, sent, first, before, calls } = await reopened(server);
      server.serve(NEW_RUN_READ, WORKING_NEW);
      server.watched(`${NEW_RUN_READ}/watch`);
      const cleared = first.cleared.length;

      command.give(admitted, 202);
      await until(() => command.state.answered);
      await quiet();

      expect({ view: facts(open), stored: stored(storage), served: server.served,
        cleared: [first.cleared.length - cleared, open.cleared.length], calls, unexpected: server.unexpected })
        .toEqual({ view: { ...SENT, runId: NEW_RUN, run: "claimed", status: "",
        unresolved: true }, stored: { ...sent, runId: NEW_RUN, conversationId: CONVERSATION },
      served: [...server.served.slice(0, before), NEW_RUN_READ, `${NEW_RUN_READ}/watch`], cleared: [1, 1],
      calls: ["onRecorded", "open onAnswer"],
      unexpected: [] });
    });

  it("changes nothing in the open module whose own search found the Run when the admission comes late", async () => {
    const server = fakeServer();
    server.serve(NEW_RUN_READ, WORKING_NEW);
    server.watched(`${NEW_RUN_READ}/watch`);
    const left = await ended(server);
    server.serve(activityOf(left.sent.snapshotId!), activity(left.sent.correlationId, NEW_RUN));
    const open = begin(server, { storage: left.storage });
    await until(() => server.watch.open === 1);
    await quiet();
    const before = { view: facts(open), served: [...server.served], snapshot: open.module.snapshot() };
    let notified = 0;
    open.module.subscribe(() => { notified += 1; });

    left.command.give(admitted, 202);
    await until(() => left.first.cleared.length === 1);
    await quiet();

    expect({ view: facts(open), served: server.served, open: server.watch.open, notified,
      same: open.module.snapshot() === before.snapshot, unexpected: server.unexpected })
      .toEqual({ view: before.view, served: before.served, open: 1, notified: 0, same: true, unexpected: [] });
  });

  // A send into a new Conversation gets the Conversation ID only from the admission or from the Run.
  it.each([["the earlier Conversation", false], ["a new Conversation", true]])(
    "leaves the retry of the Run read in control when the admission of a send into %s comes after the search found "
    + "the Run", async (_, fresh) => {
      const server = fakeServer();
      server.serve(NEW_RUN_READ, () => json(problem("unavailable"), 503));
      const left = await ended(server, { fresh: fresh as boolean });
      server.serve(activityOf(left.sent.snapshotId!), activity(left.sent.correlationId, NEW_RUN));
      const open = begin(server, { storage: left.storage });
      await until(() => server.served.includes(NEW_RUN_READ));
      await quiet();
      const before = { view: facts(open), served: server.served.length };

      left.command.give(admitted, 202);
      await until(() => left.command.state.answered);
      await quiet();
      const admittedNow = { view: facts(open), served: server.served.slice(before.served) };
      server.serve(NEW_RUN_READ, DONE_NEW);
      const retries = [...open.timers.pending.entries()];
      open.timers.pending.clear();
      for (const [, timer] of retries) timer.callback();
      await until(() => open.view().run === "completed");

      expect({ admittedNow, retries: retries.length, served: server.served.slice(before.served),
        unexpected: server.unexpected }).toEqual({
        admittedNow: { view: { ...before.view, conversationId: CONVERSATION }, served: [] }, retries: 1,
        served: [NEW_RUN_READ], unexpected: [] });
  });

  // The admission ends the search, so no answer of the search stops or delays the follow of the admitted Run.
  it.each([["no Run of the send", "", 200], ["the Run of the send", "found", 200],
    ["the status 404", problem("refused"), 404], ["the status 401", problem("refused"), 401],
    ["the status 503", problem("unavailable"), 503]])(
    "reads the Run one time when the admission comes during the search of the open module, and the search gives %s",
    async (_, answer, status) => {
    const server = fakeServer();
    const { open, command, searched, sent, before } = await reopened(server, "held");
    server.serve(NEW_RUN_READ, DONE_NEW);

    command.give(admitted, 202);
    await until(() => command.state.answered);
    // The Run read starts while the search is still held.
    await until(() => server.served.slice(before).includes(NEW_RUN_READ));
    const held = !searched!.state.answered;
    searched!.give(answer === "found" ? activity(sent.correlationId, NEW_RUN) : answer!, status as number);
    await until(() => open.view().run === "completed");
    await quiet();

    expect({ held, view: facts(open), served: server.served.slice(before), unexpected: server.unexpected }).toEqual({
      held: true, view: { ...SENT, runId: NEW_RUN, run: "completed", status: "", unresolved: false },
      served: [NEW_RUN_READ], unexpected: [] });
  });

  it("reads the Run at once when the admission comes while a failed search waits for its retry", async () => {
    const server = fakeServer();
    const { open, command, before } = await reopened(server, () => json(problem("unavailable"), 503));
    const waiting = open.timers.pending.size;
    server.serve(NEW_RUN_READ, DONE_NEW);

    command.give(admitted, 202);
    await until(() => open.view().run === "completed");
    await quiet();
    const read = server.served.slice(before);
    // The read of the admitted Run replaced the retry of the search, so a timer that is still there reads nothing.
    const timers = [...open.timers.pending.values()];
    open.timers.pending.clear();
    for (const timer of timers) timer.callback();
    await quiet();

    expect({ waiting, read, served: server.served.slice(before), view: facts(open), unexpected: server.unexpected })
      .toEqual({ waiting: 1, read: [NEW_RUN_READ], served: [NEW_RUN_READ], view: { ...SENT, runId: NEW_RUN,
        run: "completed", status: "", unresolved: false }, unexpected: [] });
  });

  it("changes nothing and reads no second time when the admission comes during the Run read that the search found",
    async () => {
      const server = fakeServer();
      const left = await ended(server);
      server.serve(activityOf(left.sent.snapshotId!), activity(left.sent.correlationId, NEW_RUN));
      const read = server.hold(NEW_RUN_READ);
      const open = begin(server, { storage: left.storage });
      await until(() => read.state.asked);
      const before = { snapshot: open.module.snapshot(), served: server.served.length };

      left.command.give(admitted, 202);
      await until(() => left.command.state.answered);
      await quiet();
      const same = open.module.snapshot() === before.snapshot;
      read.give(DONE_NEW);
      await until(() => open.view().run === "completed");
      await quiet();

      expect({ same, served: server.served.slice(before.served), unexpected: server.unexpected })
        .toEqual({ same: true, served: [], unexpected: [] });
    });

  // The Activity shows a Run of the send only after the Server admitted its command, so a refusal comes only while the
  // record of the send has no Run ID: no Run read, no retry of a Run read, and no Run Watch of it can be in progress.
  it.each([["idle after an empty search", undefined, false], ["a search in progress", "held", false],
    ["a failed search that waits for its retry", 503, false], ["a follow that stopped on 401", 401, false],
    ["a hidden page", undefined, true]])(
    "shows the earlier record and reads nothing more after a late refusal when the open module has %s",
    async (_, search, hidden) => {
      const server = fakeServer();
      const { open, command, searched, before } = await reopened(server, search === "held" ? "held"
        : typeof search === "number" ? () => json(problem("refused"), search) : undefined);
      if (hidden) open.page("pagehide");

      command.give(problem("conversation_busy"), 422);
      await until(() => command.state.answered);
      await quiet();
      const refused = facts(open);
      // Each later event of the earlier follow changes nothing.
      searched?.give("");
      if (hidden) open.page("pageshow");
      const timers = [...open.timers.pending.values()];
      open.timers.pending.clear();
      for (const timer of timers) timer.callback();
      await quiet();

      expect({ refused, view: facts(open), served: server.served.slice(before), unexpected: server.unexpected })
        .toEqual({ refused: EARLIER(REFUSED), view: EARLIER(REFUSED), served: [], unexpected: [] });
    });

  it("reads the Run of a late admission in the open module only at `pageshow` when its page is hidden", async () => {
    const server = fakeServer();
    const { open, command, before } = await reopened(server);
    open.page("pagehide");

    command.give(admitted, 202);
    await until(() => command.state.answered);
    await quiet();
    const hidden = { runId: open.view().runId, served: server.served.slice(before) };
    server.serve(NEW_RUN_READ, DONE_NEW);
    open.page("pageshow");
    await quiet();

    expect({ hidden, view: facts(open), served: server.served.slice(before), unexpected: server.unexpected })
      .toEqual({ hidden: { runId: NEW_RUN, served: [] }, view: { ...SENT, runId: NEW_RUN, run: "completed",
        status: "", unresolved: false }, served: [NEW_RUN_READ], unexpected: [] });
  });

  it("shows the sentence of a late answer that cannot give the acknowledgement in the open module", async () => {
    const server = fakeServer();
    const { open, command, storage, sent, before } = await reopened(server);

    command.give(problem("historical_acknowledgement_unavailable"), 409);
    await until(() => command.state.answered);
    await quiet();

    expect({ view: facts(open), stored: stored(storage), served: server.served.slice(before),
      unexpected: server.unexpected }).toEqual({ view: { ...SENT,
      status: "原始回复无法恢复。请刷新后查看当前结果。" }, stored: sent, served: [], unexpected: [] });
  });

  it("shows the sentence of a late answer that cannot give the acknowledgement over a failure of the search",
    async () => {
      const server = fakeServer();
      const { open, command, before } = await reopened(server, () => json(problem("unavailable"), 503));
      const failed = open.view().status;

      command.give(problem("historical_acknowledgement_unavailable"), 409);
      await until(() => command.state.answered);
      await quiet();

      expect({ failed: failed !== PENDING && failed !== "", status: open.view().status,
        served: server.served.slice(before), unexpected: server.unexpected }).toEqual({ failed: true,
        status: "原始回复无法恢复。请刷新后查看当前结果。", served: [], unexpected: [] });
    });

  // A search that stopped on a status other than 429 and 5xx ended the follow (ADR 0112).
  it.each([[401, "登录状态已过期，请重新加载页面。"], [404, "请求结果暂不可读取，请重新加载页面。"]])(
    "stores the Run ID of a late admission with no Run read after the search stopped on %s, and a reload reads the Run",
    async (code, sentence) => {
      const server = fakeServer();
      const { open, command, storage, sent, before } = await reopened(server,
        () => json(problem("refused"), code as number));
      const failed = facts(open);
      expect(failed.status).toBe(sentence);

      command.give(admitted, 202);
      await until(() => command.state.answered);
      await quiet();

      const answered = { view: facts(open), served: server.served.slice(before) };
      // A reload reads the stored Run, with no search.
      open.close();
      server.serve(NEW_RUN_READ, DONE_NEW);
      const reloaded = begin(server, { storage });
      await until(() => reloaded.view().run === "completed");

      expect({ answered, stored: stored(storage), reloaded: server.served.slice(before),
        unexpected: server.unexpected }).toEqual({ answered: { view: { ...failed, runId: NEW_RUN }, served: [] },
        stored: { ...sent, runId: NEW_RUN, conversationId: CONVERSATION }, reloaded: [NEW_RUN_READ], unexpected: [] });
    });

  // The open module does what the module of the send does: the earlier record has no Conversation for the next send.
  it.each([["the first send", "first"], ["a send after `新对话`", "new"]])(
    "sends into a new Conversation after a late refusal of %s", async (_, earlier) => {
      const server = fakeServer();
      const storage = fakeStorage();
      const first = earlier === "first" ? begin(server, { storage }) : await settled(server, storage);
      if (earlier === "new") first.module.newConversation();
      server.serve(TREE, treeRead);
      server.serve(CHALLENGE, challenge);
      const command = server.hold(CREATE);
      first.send();
      await until(() => command.state.asked);
      first.close();
      const sent = stored(storage)!;
      server.serve(activityOf(sent.snapshotId!), "");
      const open = begin(server, { storage });
      await until(() => open.view().status === PENDING);

      command.give(problem("conversation_busy"), 422);
      await until(() => command.state.answered);
      await quiet();
      const refused = { message: open.module.snapshot().reference?.message,
        choice: open.module.snapshot().reference?.conversationChoice };
      const again = await sendAgain(server, open);

      expect({ refused, ...again, unexpected: server.unexpected }).toEqual({
        refused: earlier === "first" ? { message: undefined, choice: undefined } : { message: "Help.", choice: "new" },
        sent: true, conversation: { kind: "new" }, unexpected: [] });
    });

  it("gives an error of `onRefused` of the open module to `reportError`", async () => {
    const server = fakeServer();
    const { open, command } = await reopened(server);
    const failure = new Error("The read failed.");
    open.hooks.onRefused = async () => { throw failure; };

    command.give(problem("conversation_busy"), 422);
    await until(() => open.reported.length === 1);

    expect({ reported: open.reported, view: facts(open), unexpected: server.unexpected })
      .toEqual({ reported: [failure], view: EARLIER(REFUSED), unexpected: [] });
  });

  it("calls no `onRefused` when a subscriber ends the open module at the earlier record of a late refusal",
    async () => {
      const server = fakeServer();
      const { open, command, calls } = await reopened(server);
      open.module.subscribe(() => open.close());

      command.give(problem("conversation_busy"), 422);
      await until(() => command.state.answered);
      await quiet();

      expect({ view: facts(open), calls, unexpected: server.unexpected })
        .toEqual({ view: EARLIER(REFUSED), calls: ["onRecorded"], unexpected: [] });
    });

  it("accepts `新对话` and a selection in the open module after a late refusal", async () => {
    const server = fakeServer();
    const { open, command } = await reopened(server);
    command.give(problem("conversation_busy"), 422);
    await until(() => command.state.answered);
    await quiet();

    open.module.newConversation();
    const choice = open.module.snapshot().reference?.conversationChoice;
    server.serve(OPEN(OTHER), conversationRead(OTHER, OTHER_RUN));
    server.serve(OTHER_RUN_READ, otherRun);
    open.module.select(OTHER);
    await until(() => open.view().conversationId === OTHER);

    expect({ choice, unexpected: server.unexpected }).toEqual({ choice: "new", unexpected: [] });
  });

  it.each([["no answer", "", 503], ["an admission of another Conversation", { ...admitted, conversation_id: OTHER }, 202],
    ["an admission of another Project", { ...admitted, project_scope: { ...scope, project_id: id("299") } }, 202],
    ["an admission of another owner", { ...admitted, project_scope: { ...scope, owner_user_id: id("298") } }, 202]])(
    "changes nothing in the open module after %s of the command", async (_, answer, status) => {
      const server = fakeServer();
      const { open, command, storage, sent, before } = await reopened(server);
      const shown = facts(open);

      command.give(answer!, status as number);
      await until(() => command.state.answered);
      await quiet();

      expect({ view: facts(open), stored: stored(storage), served: server.served.slice(before),
        unexpected: server.unexpected }).toEqual({ view: shown, stored: sent, served: [], unexpected: [] });
    });

  it.each([["a refusal", problem("conversation_busy"), 422], ["an admission", admitted, 202]])(
    "changes only the stored record at %s after the end of the open module", async (_, answer, status) => {
      const server = fakeServer();
      const { open, command, storage, sent, before, calls } = await reopened(server);
      const shown = facts(open);
      open.close();

      command.give(answer!, status as number);
      await until(() => stored(storage)?.correlationId !== sent.correlationId || stored(storage)?.runId === NEW_RUN);
      await quiet();

      expect({ view: facts(open), stored: stored(storage), served: server.served.slice(before), calls,
        unexpected: server.unexpected }).toEqual({ view: shown, served: [], unexpected: [], calls: ["onRecorded"],
        stored: status === 202 ? { ...sent, runId: NEW_RUN, conversationId: CONVERSATION } : STORED });
    });

  // The open module is made, and the late answer comes before its `start`.
  describe("before the start of the open module", () => {
    async function made(server: Server) {
      const left = await ended(server);
      const open = begin(server, { storage: left.storage, start: false });
      return { ...left, open, before: server.served.length };
    }

    it("starts with the Run ID of a late admission, with one Run read and no search", async () => {
      const server = fakeServer();
      const { open, command, storage, sent, before } = await made(server);
      command.give(admitted, 202);
      await until(() => command.state.answered);
      await quiet();
      server.serve(NEW_RUN_READ, DONE_NEW);

      open.module.start();
      await until(() => open.view().run === "completed");
      await quiet();

      expect({ view: facts(open), stored: stored(storage), served: server.served.slice(before),
        unexpected: server.unexpected }).toEqual({ view: { ...SENT, runId: NEW_RUN, run: "completed", status: "",
        unresolved: false }, stored: { ...sent, runId: NEW_RUN, conversationId: CONVERSATION },
      served: [NEW_RUN_READ], unexpected: [] });
    });

    // The limit of the window: the refusal sentence is not in the storage, so it does not show.
    it("starts with the earlier record after a late refusal, with no refusal sentence, and sends with its "
      + "Conversation", async () => {
      const server = fakeServer();
      const { open, command, before } = await made(server);
      command.give(problem("conversation_busy"), 422);
      await until(() => command.state.answered);
      await quiet();
      server.serve(RUN_READ, DONE);

      open.module.start();
      await until(() => open.view().run === "completed");
      await quiet();
      const shown = { view: facts(open), served: server.served.slice(before) };
      const again = await sendAgain(server, open);

      expect({ shown, ...again, unexpected: server.unexpected }).toEqual({
        shown: { view: EARLIER(""), served: [RUN_READ] }, sent: true,
        conversation: { kind: "existing", conversation_id: CONVERSATION, after_run_id: RUN }, unexpected: [] });
    });

    it("starts the Run read of the stored record before a subscriber that ends the module gets it", async () => {
      const server = fakeServer();
      const { open, command, before } = await made(server);
      command.give(admitted, 202);
      await until(() => command.state.answered);
      await quiet();
      server.serve(NEW_RUN_READ, DONE_NEW);
      // The record that the subscriber saw first, its Run, and whether the Run read went before it.
      const seen: unknown[] = [];
      open.module.subscribe(() => {
        const { reference, run } = open.module.snapshot();
        seen.push([reference?.runId, run?.status, server.served.includes(NEW_RUN_READ)]);
        open.close();
      });

      open.module.start();
      await quiet();

      expect({ seen, served: server.served.slice(before), unexpected: server.unexpected })
        .toEqual({ seen: [[NEW_RUN, undefined, true]], served: [NEW_RUN_READ], unexpected: [] });
    });

    // The start comes while the open of the address is in progress, or after it opened the Conversation.
    it.each([["in progress", false], ["done", true]])(
      "opens the Conversation of the address one time when the address comes before the start with no record, and "
      + "the open is %s at the start", async (_, done) => {
        const server = fakeServer();
        const calls: string[] = [];
        const open = begin(server, { start: false, hooks: { onNewExchange: (cause) => calls.push(cause) } });
        server.serve(OPEN(OTHER), conversationRead(OTHER, OTHER_RUN));
        server.serve(OTHER_RUN_READ, otherRun);

        open.module.openAddressed(OTHER);
        if (done) {
          await until(() => open.view().conversationId === OTHER);
          await quiet();
        }
        open.module.start();
        await until(() => open.view().conversationId === OTHER);
        await quiet();

        expect({ served: server.served, calls, unexpected: server.unexpected })
          .toEqual({ served: [OPEN(OTHER), OTHER_RUN_READ], calls: ["open"], unexpected: [] });
      });

    it("opens the Conversation of the address when a late refusal of the first send left no record", async () => {
      const server = fakeServer();
      const storage = fakeStorage();
      const first = begin(server, { storage });
      server.serve(TREE, treeRead);
      server.serve(CHALLENGE, challenge);
      const command = server.hold(CREATE);
      first.send();
      await until(() => command.state.asked);
      first.close();
      const open = begin(server, { storage, start: false });
      command.give(problem("conversation_busy"), 422);
      await until(() => command.state.answered);
      await quiet();
      const before = server.served.length;
      server.serve(OPEN(OTHER), conversationRead(OTHER, OTHER_RUN));
      server.serve(OTHER_RUN_READ, otherRun);

      open.module.start();
      open.module.openAddressed(OTHER);
      await until(() => open.view().conversationId === OTHER);

      expect({ stored: stored(storage)?.conversationId, served: server.served.slice(before),
        unexpected: server.unexpected }).toEqual({ stored: OTHER, served: [OPEN(OTHER), OTHER_RUN_READ], unexpected: [] });
    });

    it("keeps its memory and does not take the stored record when the memory changed before the start", async () => {
      const server = fakeServer();
      const { open, command, sent, before } = await made(server);
      open.module.setStatus("Changed.");
      command.give(admitted, 202);
      await until(() => command.state.answered);
      await quiet();
      server.serve(activityOf(sent.snapshotId!), activity(sent.correlationId, NEW_RUN));
      server.serve(NEW_RUN_READ, DONE_NEW);

      open.module.start();
      await until(() => open.view().run === "completed");

      expect({ served: server.served.slice(before), unexpected: server.unexpected })
        .toEqual({ served: [activityOf(sent.snapshotId!), NEW_RUN_READ], unexpected: [] });
    });
  });

  it.each([["Project", { ...scope, project_id: id("299") }], ["owner", { ...scope, owner_user_id: id("298") }]])(
    "gives nothing to the open module of another %s on the same page", async (_, otherScope) => {
    const server = fakeServer();
    const left = await ended(server);
    const other = begin(server, { storage: left.storage, scope: otherScope! });
    const shown = facts(other);

    left.command.give(problem("conversation_busy"), 422);
    await until(() => stored(left.storage)?.correlationId === STORED.correlationId);
    await quiet();

    expect({ view: facts(other), unexpected: server.unexpected }).toEqual({ view: shown, unexpected: [] });
  });

  // #2177: a record with no Run that the search does not find, or whose search stopped, does not lock the exits:
  // `新对话` and the selection of a Conversation. The send stays refused. A record whose Run works keeps each refusal.
  describe("a record with no Run that the search does not find (#2177)", () => {
    const NOT_FOUND_SENTENCE = PENDING;
    const UNREADABLE = "请求结果暂不可读取，请重新加载页面。";
    const SESSION_EXPIRED = "登录状态已过期，请重新加载页面。";
    const UNCONFIRMED = "无法确认请求结果，请稍后检查。";
    // An Activity with no Run of the record.
    const EMPTY = activity(id("199"), NEW_RUN);
    /** What the panel shows, whether the exits are locked, and the correlation ID of the stored record. */
    const exits = (record: Handle) => ({ ...facts(record), exitsLocked: record.module.snapshot().exitsLocked,
      stored: stored(record.storage)?.correlationId });
    const EMPTY_PANEL = { message: undefined, runId: undefined, conversationId: undefined, run: undefined, status: "",
      unresolved: false, sending: false, exitsLocked: false, stored: undefined };
    const SHOWN = { message: "Help.", runId: undefined, conversationId: undefined, run: undefined, status: NOT_FOUND_SENTENCE,
      unresolved: true, sending: false, exitsLocked: false, stored: SEARCH.correlationId };
    const STOPPED = (status: number) => ({ ...SHOWN, status: status === 401 ? SESSION_EXPIRED : UNREADABLE });
    /** A module on the stored record `SEARCH` whose search gives `search`. */
    async function searched(server: Server, search: Answer | object | string = EMPTY) {
      server.serve(SEARCH_READ, search);
      const shown = begin(server, { record: SEARCH });
      await until(() => shown.module.snapshot().status !== "");
      await quiet();
      return shown;
    }
    /** Tries `新对话`, the selection of `OTHER`, and a send, and gives what the panel shows after each refusal. */
    async function refusals(server: Server, record: Handle) {
      const before = server.served.length;
      record.module.newConversation();
      const choice = record.module.snapshot().reference?.conversationChoice;
      record.module.select(OTHER);
      const sent = record.send();
      await quiet();
      return { choice, status: record.view().status, sent, served: server.served.slice(before) };
    }
    const REFUSALS = { choice: undefined, status: OPEN_FAILED, sent: false, served: [] };
    const stops = [400, 401, 403, 404, 405, 409];

    it("shows the record after an empty search with the exits open and the send refused", async () => {
      const server = fakeServer();
      const shown = await searched(server);

      expect({ view: exits(shown), sent: shown.send(), served: server.served, unexpected: server.unexpected })
        .toEqual({ view: SHOWN, sent: false, served: [SEARCH_READ], unexpected: [] });
    });

    // A stopped follow reads no more (#2081), so `pagehide` and `pageshow` send no request. A reload searches again.
    it.each(stops)("shows the record after a search that stopped on %s with the exits open, the sentence of the "
      + "status, and the send refused; `pagehide` and `pageshow` send no request", async (status) => {
      const server = fakeServer();
      const shown = await searched(server, () => json(problem("refused"), status));
      const view = exits(shown);
      const sent = shown.send();
      shown.page("pagehide");
      shown.page("pageshow");
      await quiet();

      expect({ view, sent, after: exits(shown), served: server.served, unexpected: server.unexpected }).toEqual({
        view: STOPPED(status), sent: false, after: STOPPED(status), served: [SEARCH_READ], unexpected: [] });
    });

    const SEARCHES: [string, Answer | string][] = [["an empty search", EMPTY],
      ...stops.map((status): [string, Answer] => [`a search that stopped on ${status}`,
        () => json(problem("refused"), status)])];
    it.each(SEARCHES)(
      "removes the record from the memory and the storage at `新对话` after %s, and a reload shows an empty panel",
      async (_, search) => {
        const server = fakeServer();
        const shown = await searched(server, search);
        const before = server.served.length;
        shown.module.newConversation();
        const left = exits(shown);
        const reload = begin(server, { storage: shown.storage });
        await quiet();

        expect({ left, reload: exits(reload), served: server.served.slice(before), unexpected: server.unexpected })
          .toEqual({ left: EMPTY_PANEL, reload: EMPTY_PANEL, served: [], unexpected: [] });
      });

    // A send after `新对话` from a record that the search did not find goes into a new Conversation. A reload before
    // that send changes nothing. A send with no answer then gives a record that refuses the exits again.
    it.each([["in the same module", false], ["after a reload", true]])(
      "sends into a new Conversation after `新对话` from a record that the search did not find, %s",
      async (_, reloaded) => {
        const server = fakeServer();
        let shown = await searched(server);
        shown.module.newConversation();
        if (reloaded) shown = begin(server, { storage: shown.storage });
        const again = await sendAgain(server, shown);

        expect({ ...again, runId: shown.view().runId, unexpected: server.unexpected })
          .toEqual({ sent: true, conversation: { kind: "new" }, runId: NEW_RUN, unexpected: [] });
      });

    it.each([["in the same module", false], ["after a reload", true]])(
      "refuses the exits again for the record of a send with no answer after `新对话`, %s", async (_, reloaded) => {
      const server = fakeServer();
      const shown = await searched(server);
      shown.module.newConversation();
      const reload = reloaded ? begin(server, { storage: shown.storage }) : shown;
      server.serve(TREE, treeRead);
      server.serve(CHALLENGE, challenge);
      server.serve(CREATE, () => json(problem("unavailable"), 503));
      reload.send();
      await until(() => !reload.view().sending);
      await quiet();
      const sent = exits(reload);

      expect({ sent, refusals: await refusals(server, reload), unexpected: server.unexpected }).toEqual({
        sent: { ...SHOWN, message: "Next.", status: UNCONFIRMED, exitsLocked: true,
          stored: stored(reload.storage)!.correlationId },
        refusals: { ...REFUSALS, status: OPEN_FAILED }, unexpected: [] });
    });

    // The whole exit: a send with no answer, a reload whose search finds nothing, `新对话`, and a second send.
    it("lets the author leave a send with no answer and send the message again in a new Conversation", async () => {
      const server = fakeServer();
      const storage = fakeStorage();
      const record = await settled(server, storage);
      server.serve(TREE, treeRead);
      server.serve(CHALLENGE, challenge);
      server.serve(CREATE, () => { throw new TypeError("Failed to fetch"); });
      record.send();
      await until(() => !record.view().sending);
      await quiet();
      const lost = stored(storage)!;
      const noAnswer = exits(record);
      record.close();
      server.serve(activityOf(lost.snapshotId!), EMPTY);
      const reload = begin(server, { storage });
      await until(() => reload.view().status === NOT_FOUND_SENTENCE);
      const notFound = exits(reload);
      reload.module.newConversation();
      const again = await sendAgain(server, reload);

      expect({ noAnswer, notFound, ...again, served: server.served, unexpected: server.unexpected }).toEqual({
        noAnswer: { message: "Next.", runId: undefined, conversationId: CONVERSATION, run: undefined,
          status: UNCONFIRMED, unresolved: true, sending: false, exitsLocked: true, stored: lost.correlationId },
        notFound: { message: "Next.", runId: undefined, conversationId: CONVERSATION, run: undefined,
          status: NOT_FOUND_SENTENCE, unresolved: true, sending: false, exitsLocked: false, stored: lost.correlationId },
        sent: true, conversation: { kind: "new" },
        served: [RUN_READ, TREE, CHALLENGE, CREATE, activityOf(lost.snapshotId!), TREE, CHALLENGE, CREATE,
          NEW_RUN_READ],
        unexpected: [] });
    });

    it.each([["an empty search", EMPTY], ["a search that stopped on 404", () => json(problem("refused"), 404)]])(
      "opens a selected Conversation from a record after %s", async (_, search) => {
        const server = fakeServer();
        const shown = await searched(server, search);
        server.serve(OPEN(OTHER), conversationRead(OTHER, OTHER_RUN));
        server.serve(OTHER_RUN_READ, otherRun);
        shown.module.select(OTHER);
        await until(() => shown.view().conversationId === OTHER);
        await quiet();

        expect({ view: shown.view(), stored: stored(shown.storage)?.conversationId,
          exitsLocked: shown.module.snapshot().exitsLocked, unexpected: server.unexpected }).toEqual({
          view: { runId: OTHER_RUN, conversationId: OTHER, run: "completed", status: "", sending: false,
            opening: undefined },
          stored: OTHER, exitsLocked: false, unexpected: [] });
      });

    // The rule of a failed open (#1966): the record goes from the memory and the storage, and the next send starts a
    // new Conversation.
    it.each([["an empty search", EMPTY], ["a search that stopped on 404", () => json(problem("refused"), 404)]])(
      "removes the record after a failed selection from a record after %s", async (_, search) => {
      const server = fakeServer();
      const shown = await searched(server, search);
      server.serve(OPEN(OTHER), () => json(NOT_FOUND, 404));
      shown.module.select(OTHER);
      await until(() => shown.view().status === OPEN_FAILED);
      await quiet();
      const failed = { ...exits(shown), openFailed: shown.module.snapshot().openFailed };
      const again = await sendAgain(server, shown);

      expect({ failed, ...again, unexpected: server.unexpected }).toEqual({
        failed: { ...EMPTY_PANEL, status: OPEN_FAILED, openFailed: true }, sent: true, conversation: { kind: "new" },
        unexpected: [] });
    });

    // A failed open while the page is hidden changes nothing (#2046): the record, its status, and its open exits stay.
    // The follow of the record applies again in its own state: after an empty search and after a stopped search it
    // reads no more, and the follow of a settled Run has ended. `pageshow` sends no request for each (#2081). A reload
    // reads again.
    const HIDDEN: [string, RequestReference, Answer | object | string][] = [
      ["an empty search", SEARCH, EMPTY],
      ["a search that stopped on 404", SEARCH, () => json(problem("refused"), 404)],
      ["a settled Run", STORED, DONE],
    ];
    it.each(HIDDEN)("lets the follow of the record apply again after a failed selection while the page is hidden, "
      + "after %s", async (_, record, answer) => {
      const server = fakeServer();
      const first = record.runId === undefined ? SEARCH_READ : RUN_READ;
      server.serve(first, answer);
      const shown = begin(server, { record });
      await until(() => shown.module.snapshot().status !== "" || shown.view().run !== undefined);
      await quiet();
      const before = exits(shown);
      const opening = server.hold(OPEN(OTHER));
      shown.module.select(OTHER);
      await until(() => opening.state.asked);
      shown.page("pagehide");
      opening.give(NOT_FOUND, 404);
      await until(() => opening.state.answered);
      await quiet();
      const hidden = exits(shown);
      const asked = server.served.length;
      shown.page("pageshow");
      await quiet();
      const pageshow = server.served.slice(asked);
      const after = exits(shown);
      server.serve(first, answer);
      const reload = begin(server, { storage: shown.storage });
      await until(() => reload.module.snapshot().status !== "" || reload.view().run !== undefined);
      await quiet();

      expect({ hidden, pageshow, after, reload: exits(reload), served: server.served.slice(asked),
        unexpected: server.unexpected }).toEqual({ hidden: before, pageshow: [], after: before, reload: before,
        served: [first], unexpected: [] });
    });

    // A `pagehide` that a subscriber sends in the notification of the empty result comes before the follow steps to
    // idle (run-watch.ts:170-172 steps in the `.then` of the read), so the follow goes to hidden (run-watch.ts:218), and
    // `pageshow` searches again. The page cannot give this order: only microtasks come between the notification and the
    // step to idle, and the browser sends `pagehide` in a task. The search closes the exits while it runs, and its
    // answer applies.
    it("searches at `pageshow` after a `pagehide` of a subscriber in the notification of the empty result of the first "
      + "search", async () => {
        const server = fakeServer();
        const ended = server.hold(SEARCH_READ);
        const record = begin(server, { record: SEARCH });
        await until(() => ended.state.asked);
        let hid = false;
        record.module.subscribe(() => {
          if (hid || record.module.snapshot().status !== NOT_FOUND_SENTENCE) return;
          hid = true;
          record.page("pagehide");
        });
        ended.give(EMPTY);
        await until(() => hid);
        await quiet();
        const hidden = exits(record);
        const before = server.served.length;
        const again = server.hold(SEARCH_READ);
        record.page("pageshow");
        await until(() => again.state.asked);
        const during = { exitsLocked: record.module.snapshot().exitsLocked, status: record.module.snapshot().status };
        again.give(EMPTY);
        await until(() => record.module.snapshot().status === NOT_FOUND_SENTENCE);
        await quiet();

        expect({ hidden: { exitsLocked: hidden.exitsLocked, status: hidden.status }, requests:
          server.served.slice(before), during, after: exits(record), unexpected: server.unexpected }).toEqual({
          hidden: { exitsLocked: false, status: NOT_FOUND_SENTENCE }, requests: [SEARCH_READ],
          during: { exitsLocked: true, status: "" }, after: hidden, unexpected: [] });
      });

    // A chain of selections: each later selection starts while the earlier one opens. The record keeps the status of
    // before the first open of the chain, so a hidden failure of the last selection puts it back. An earlier selection
    // changes nothing when it answers or fails after a later one started.
    const THIRD = id("203");
    const CHAIN_ENDS = ["the last fails while the page is hidden, before the first answers",
      "the last fails while the page is hidden, and the first answers after it",
      "the first fails while the page is hidden, and then the last fails while the page is hidden",
      "three selections, and the last fails while the page is hidden"] as const;
    const CHAIN_STARTS = [["an empty search", EMPTY], ["a search that stopped on 404", () => json(problem("refused"), 404)]] as
      const;
    it.each(CHAIN_STARTS.flatMap(([start, search]) => CHAIN_ENDS.map((end) => [start, end, search] as const)))(
      "keeps the status of the record after %s for a chain of selections where %s", async (_, end, search) => {
        const server = fakeServer();
        const shown = await searched(server, search);
        const before = exits(shown);
        const chain = end.startsWith("three") ? [OTHER, CONVERSATION, THIRD] : [OTHER, THIRD];
        const opens = chain.map((conversationId) => {
          const opening = server.hold(OPEN(conversationId));
          shown.module.select(conversationId);
          return opening;
        });
        await until(() => opens.every((opening) => opening.state.asked));
        shown.page("pagehide");
        const [first, last] = [opens[0]!, opens.at(-1)!];
        let between: unknown;
        if (end.startsWith("the first fails")) {
          first.give(NOT_FOUND, 404);
          await until(() => first.state.answered);
          await quiet();
          between = shown.module.snapshot().opening?.conversationId;
        }
        last.give(NOT_FOUND, 404);
        await until(() => last.state.answered);
        await quiet();
        const failed = exits(shown);
        if (end.endsWith("answers after it")) {
          first.give(conversationRead(OTHER, OTHER_RUN));
          await until(() => first.state.answered);
          await quiet();
        }

        expect({ between, failed, after: exits(shown), unexpected: server.unexpected }).toEqual({
          between: end.startsWith("the first fails") ? THIRD : undefined, failed: before, after: before,
          unexpected: [] });
      });

    // A reload of a record that the search did not find searches again, and shows the Run that the search finds.
    it("searches again at a reload of a record that the search did not find, and shows the Run that it finds",
      async () => {
        const server = fakeServer();
        const shown = await searched(server);
        shown.close();
        server.serve(SEARCH_READ, activity(SEARCH.correlationId, RUN));
        server.serve(RUN_READ, DONE);
        const reload = begin(server, { storage: shown.storage });
        await until(() => reload.view().run === "completed");
        await quiet();

        expect({ view: exits(reload), served: server.served, unexpected: server.unexpected }).toEqual({
          view: { message: "Help.", runId: RUN, conversationId: CONVERSATION, run: "completed", status: "",
            unresolved: false, sending: false, exitsLocked: false, stored: SEARCH.correlationId },
          served: [SEARCH_READ, SEARCH_READ, RUN_READ], unexpected: [] });
      });

    // A failed search is not an empty search: the follow tries again, and the exits stay locked.
    it.each([["503", () => json(problem("unavailable"), 503)], ["429", () => json(problem("rate_limited"), 429)],
      ["a network failure", () => { throw new TypeError("Failed to fetch"); }]])(
      "keeps the exits locked after a search that failed with %s and waits for its retry", async (_, search) => {
        const server = fakeServer();
        const shown = await searched(server, search);
        const view = exits(shown);

        expect({ view, retries: shown.timers.pending.size, refusals: await refusals(server, shown),
          unexpected: server.unexpected }).toEqual({
          // The failure sentence of the follow shows in place of the sentence of a refusal.
          view: { ...SHOWN, status: UNCONFIRMED, exitsLocked: true }, retries: 1,
          refusals: { ...REFUSALS, status: UNCONFIRMED },
          unexpected: [] });
      });

    it("keeps the exits locked while the first search of the module runs", async () => {
      const server = fakeServer();
      const search = server.hold(SEARCH_READ);
      const shown = begin(server, { record: SEARCH });
      await until(() => search.state.asked);

      expect({ exitsLocked: shown.module.snapshot().exitsLocked, refusals: await refusals(server, shown),
        unexpected: server.unexpected }).toEqual({ exitsLocked: true, refusals: REFUSALS, unexpected: [] });
    });

    it("keeps the exits locked while the Run of the record works", async () => {
      const server = fakeServer();
      server.serve(RUN_READ, WORKING);
      server.watched();
      const shown = begin(server, { record: STORED });
      await until(() => shown.view().run === "claimed");

      expect({ exitsLocked: shown.module.snapshot().exitsLocked, refusals: await refusals(server, shown),
        unexpected: server.unexpected }).toEqual({ exitsLocked: true, refusals: REFUSALS, unexpected: [] });
    });

    // The late answers of #2155 in the open module that shows the record.
    it("reads the Run of a late admission after an empty search, and the exits close until it settles", async () => {
      const server = fakeServer();
      const { open, command, before } = await reopened(server);
      const shown = open.module.snapshot().exitsLocked;
      const read = server.hold(NEW_RUN_READ);
      command.give(admitted, 202);
      await until(() => read.state.asked);
      const reading = { exitsLocked: open.module.snapshot().exitsLocked, status: open.view().status };
      read.give(DONE_NEW);
      await until(() => open.view().run === "completed");

      expect({ shown, reading, settled: open.module.snapshot().exitsLocked, served: server.served.slice(before),
        unexpected: server.unexpected }).toEqual({ shown: false, reading: { exitsLocked: true, status: "" }, settled: false,
        served: [NEW_RUN_READ],
        unexpected: [] });
    });

    // A known limit: after a stop, a late admission gives the Run ID and starts no read (#2081), so the exits close
    // until a reload reads the Run.
    it("stores the Run ID of a late admission after a stopped search with no read, and the exits close", async () => {
      const server = fakeServer();
      const { open, command, before } = await reopened(server, () => json(problem("refused"), 404));
      const shown = open.module.snapshot().exitsLocked;
      command.give(admitted, 202);
      await until(() => command.state.answered);
      await quiet();

      // The sentence of the stop names no action, so it stays.
      expect({ shown, runId: open.view().runId, status: open.view().status, after: open.module.snapshot().exitsLocked,
        served: server.served.slice(before), unexpected: server.unexpected }).toEqual({ shown: false, runId: NEW_RUN,
        status: UNREADABLE, after: true, served: [], unexpected: [] });
    });

    it("shows the earlier record after a late refusal of a record that the search did not find", async () => {
      const server = fakeServer();
      const { open, command } = await reopened(server);
      command.give(problem("conversation_busy"), 422);
      await until(() => command.state.answered);
      await quiet();

      expect({ view: facts(open), exitsLocked: open.module.snapshot().exitsLocked, unexpected: server.unexpected })
        .toEqual({ view: EARLIER(REFUSED), exitsLocked: false, unexpected: [] });
    });

    it("keeps the exits open after the late sentence of a record that the search did not find", async () => {
      const server = fakeServer();
      const { open, command } = await reopened(server);
      command.give(problem("historical_acknowledgement_unavailable"), 409);
      await until(() => command.state.answered);
      await quiet();

      expect({ status: open.view().status, exitsLocked: open.module.snapshot().exitsLocked,
        unexpected: server.unexpected }).toEqual({ status: "原始回复无法恢复。请刷新后查看当前结果。",
        exitsLocked: false, unexpected: [] });
    });

    // After the author left the record, the late answer of its send changes neither the shown record nor the storage.
    // The Conversation of an admitted Run is in `历史对话`.
    const LEFT: [string, (server: Server, open: Handle) => Promise<void>][] = [
      ["`新对话`", async (_, open) => { open.module.newConversation(); }],
      ["a selection", async (server, open) => {
        server.serve(OPEN(OTHER), conversationRead(OTHER, OTHER_RUN));
        server.serve(OTHER_RUN_READ, otherRun);
        open.module.select(OTHER);
        await until(() => open.view().conversationId === OTHER);
      }],
      ["a failed selection", async (server, open) => {
        server.serve(OPEN(OTHER), () => json(NOT_FOUND, 404));
        open.module.select(OTHER);
        await until(() => open.view().status === OPEN_FAILED);
      }],
    ];
    it.each(LEFT.flatMap(([name, leave]) => [["admission", name, leave] as const, ["refusal", name, leave] as const]))(
      "changes nothing at a late %s after the author left the record with %s", async (kind, _, leave) => {
        const server = fakeServer();
        const { open, command, storage } = await reopened(server);
        await leave(server, open);
        await quiet();
        const left = { view: exits(open), stored: stored(storage), served: server.served.length };
        command.give(kind === "admission" ? admitted : problem("conversation_busy"), kind === "admission" ? 202 : 422);
        await until(() => command.state.answered);
        await quiet();

        expect({ view: exits(open), stored: stored(storage), served: server.served.length,
          unexpected: server.unexpected }).toEqual({ ...left, unexpected: [] });
      });

    it("refuses the exits during a send before its admission", async () => {
      const server = fakeServer();
      const record = begin(server);
      server.serve(TREE, treeRead);
      server.serve(CHALLENGE, challenge);
      const command = server.hold(CREATE);
      record.send();
      await until(() => command.state.asked);

      expect({ exitsLocked: record.module.snapshot().exitsLocked, refusals: await refusals(server, record),
        unexpected: server.unexpected }).toEqual({ exitsLocked: true, refusals: REFUSALS, unexpected: [] });
    });

    it("searches again at a reload of a record whose search stopped, and shows it with the exits open", async () => {
      const server = fakeServer();
      const shown = await searched(server, () => json(problem("refused"), 404));
      shown.close();
      server.serve(SEARCH_READ, () => json(problem("refused"), 404));
      const reload = begin(server, { storage: shown.storage });
      await until(() => reload.module.snapshot().status !== "");
      await quiet();

      expect({ view: exits(reload), served: server.served, unexpected: server.unexpected }).toEqual({
        view: STOPPED(404), served: [SEARCH_READ, SEARCH_READ], unexpected: [] });
    });

    it("keeps a record that the search did not find in the storage at the end of its module", async () => {
      const server = fakeServer();
      const shown = await searched(server);
      shown.close();
      shown.page("pageshow");
      await quiet();

      expect({ stored: stored(shown.storage)?.correlationId, served: server.served, unexpected: server.unexpected })
        .toEqual({ stored: SEARCH.correlationId, served: [SEARCH_READ], unexpected: [] });
    });

    // `新对话` gives the state of a reload with no record.
    it("gives the state of a reload with no record at `新对话`", async () => {
      const server = fakeServer();
      const record = await searched(server);
      record.module.newConversation();
      const reload = begin(server, { storage: record.storage });
      await quiet();

      expect({ left: record.module.snapshot(), unexpected: server.unexpected }).toEqual({
        left: reload.module.snapshot(), unexpected: [] });
    });

    // The author left the record at the start of a selection, so a late answer of its send while the open runs changes
    // nothing in the memory and the storage. The open then ends as it does with no late answer. After an open that
    // fails while the page is hidden, the record stays with no Run ID, and a reload searches: it finds the Run of a late
    // admission.
    // A Skills refusal and a command refusal are one kind of late answer (`refused`); only the cause differs.
    const LATE: [string, object, number][] = [["admission", admitted, 202],
      ["refusal", problem("conversation_busy"), 422], ["Skills refusal", problem("skill_selection_unavailable"), 422],
      ["sentence", problem("historical_acknowledgement_unavailable"), 409]];
    const ENDS = ["opens", "fails", "fails while the page is hidden"] as const;
    const STARTS = [["an empty search", EMPTY], ["a search that stopped on 404", () => json(problem("refused"), 404)]] as
      const;
    it.each(STARTS.flatMap(([start, search]) => LATE.flatMap(([kind, body, status]) =>
      ENDS.map((end) => [kind, start, end, search, body, status] as const))))(
      "changes nothing at a late %s of the send after %s while a selection opens, and the open %s",
      async (kind, start, end, search, body, status) => {
        const server = fakeServer();
        const stopped = start !== "an empty search";
        const { open, command, storage, sent } = await reopened(server, search);
        const before = { view: exits(open), stored: stored(storage) };
        const opening = server.hold(OPEN(OTHER));
        open.module.select(OTHER);
        await until(() => opening.state.asked);
        command.give(body, status);
        await until(() => command.state.answered);
        await quiet();
        const during = { view: exits(open), stored: stored(storage) };
        if (end === "opens") server.serve(OTHER_RUN_READ, otherRun);
        if (end === "fails while the page is hidden") open.page("pagehide");
        if (end === "opens") opening.give(conversationRead(OTHER, OTHER_RUN));
        else opening.give(NOT_FOUND, 404);
        await until(() => opening.state.answered);
        await quiet();
        const ended = { view: open.view(), stored: stored(storage)?.conversationId };
        let reloaded: unknown;
        const asked = server.served.length;
        if (end === "fails while the page is hidden") {
          open.page("pageshow");
          await quiet();
          const pageshow = server.served.length - asked;
          open.close();
          const found = kind === "admission";
          server.serve(activityOf(sent.snapshotId!), found ? activity(sent.correlationId, NEW_RUN) : EMPTY);
          if (found) server.serve(NEW_RUN_READ, DONE_NEW);
          const reload = begin(server, { storage });
          await until(() => reload.module.snapshot().status !== "" || reload.view().run !== undefined);
          await quiet();
          reloaded = { view: reload.view(), pageshow, requests: server.served.length - asked };
        }
        // The stop sentence is the failure of the follow, so the open does not clear it.
        const shown = stopped ? UNREADABLE : NOT_FOUND_SENTENCE;
        const kept = { runId: undefined, conversationId: CONVERSATION, run: undefined, status: shown, sending: false,
          opening: undefined };

        expect({ during, ended, reloaded, unexpected: server.unexpected }).toEqual({
          during: { view: { ...before.view, status: stopped ? UNREADABLE : "" }, stored: before.stored },
          ended: end === "opens" ? { view: { runId: OTHER_RUN, conversationId: OTHER, run: "completed", status: "",
            sending: false, opening: undefined }, stored: OTHER }
            : end === "fails" ? { view: { runId: undefined, conversationId: undefined, run: undefined,
              status: OPEN_FAILED, sending: false, opening: undefined }, stored: undefined }
              : { view: kept, stored: CONVERSATION },
          reloaded: end !== "fails while the page is hidden" ? undefined
            : kind === "admission" ? { view: { ...kept, runId: NEW_RUN, run: "completed", status: "" }, pageshow: 0,
              requests: 2 }
              : { view: { ...kept, status: NOT_FOUND_SENTENCE }, pageshow: 0, requests: 1 },
          unexpected: [] });
      });

    /** The search of the record of a send: the Snapshot of the tree read of the send. */
    const SENT_SEARCH = activityOf(treeRead.snapshot.snapshot_id);
    /** A send of `record` whose command waits. Gives the gate of the command and the search of its record. */
    async function waiting(server: Server) {
      const storage = fakeStorage();
      const record = await settled(server, storage);
      server.serve(TREE, treeRead);
      server.serve(CHALLENGE, challenge);
      const command = server.hold(CREATE);
      record.send();
      await until(() => command.state.asked);
      const sent = stored(storage)!;
      return { record, command, sent, search: activityOf(sent.snapshotId!) };
    }
    it("sends no request at `pageshow` after a send with no answer before its first search, and a reload searches",
      async () => {
        const server = fakeServer();
        const { record, command, search } = await waiting(server);
        command.give(problem("unavailable"), 503);
        await until(() => !record.view().sending);
        await quiet();
        const before = server.served.length;
        record.page("pagehide");
        record.page("pageshow");
        await quiet();
        const pageshow = server.served.slice(before);
        record.close();
        server.serve(search, EMPTY);
        const reload = begin(server, { storage: record.storage });
        await until(() => reload.module.snapshot().status !== "");
        await quiet();

        expect({ pageshow, reloaded: server.served.slice(before), view: exits(reload).status,
          unexpected: server.unexpected }).toEqual({ pageshow: [], reloaded: [search], view: NOT_FOUND_SENTENCE,
          unexpected: [] });
      });

    // A subscriber that calls `新对话`, a selection, or the end of the module in each notification that #2177 adds or
    // moves. `start` gives the record, the notification (`when`), the step that publishes it, and the answers that end
    // the step.
    // `held`: the request that the step keeps in progress, which the end of the module aborts.
    type Moment = { record: Handle; id: string; when: () => boolean; trigger: () => void; finish: () => void;
      held?: { state: { aborted: boolean } } };
    type Outcome = { requests: string[]; shows: string | undefined; stored: string | undefined };
    /** The result of an action of a subscriber at a notification of a record that stays. */
    const stays = (action: string): Outcome => ({ requests: action === "a selection" ? [OPEN(OTHER), OTHER_RUN_READ] : [],
      shows: action === "`新对话`" ? undefined : action === "a selection" ? "opened" : "record",
      stored: action === "`新对话`" ? undefined : action === "a selection" ? "opened" : "record" });
    const MOMENTS: [string, (server: Server) => Promise<Moment>, (action: string) => Outcome][] = [
      ["the result of an empty search", async (server) => {
        const search = server.hold(SEARCH_READ);
        const record = begin(server, { record: SEARCH });
        await until(() => search.state.asked);
        return { record, id: SEARCH.correlationId, when: () => record.module.snapshot().status === NOT_FOUND_SENTENCE,
          trigger: () => search.give(EMPTY), finish: () => {} };
      }, stays],
      ["the stop of a search", async (server) => {
        const search = server.hold(SEARCH_READ);
        const record = begin(server, { record: SEARCH });
        await until(() => search.state.asked);
        return { record, id: SEARCH.correlationId, when: () => record.module.snapshot().status === UNREADABLE,
          trigger: () => search.give(problem("refused"), 404), finish: () => {} };
      }, stays],
      ["the failed open while the page is hidden", async (server) => {
        const record = await searched(server);
        const opening = server.hold(OPEN(OTHER));
        record.module.select(OTHER);
        await until(() => opening.state.asked);
        record.page("pagehide");
        return { record, id: SEARCH.correlationId, when: () => record.module.snapshot().opening === undefined,
          trigger: () => opening.give(NOT_FOUND, 404), finish: () => record.page("pageshow") };
      }, stays],
      ["`新对话`", async (server) => {
        const record = await searched(server);
        return { record, id: SEARCH.correlationId, when: () => record.module.snapshot().reference === undefined,
          trigger: () => record.module.newConversation(), finish: () => {} };
      }, (action) => ({ requests: action === "a selection" ? [OPEN(OTHER), OTHER_RUN_READ] : [],
        shows: action === "a selection" ? "opened" : undefined, stored: action === "a selection" ? "opened" : undefined })],
      ["the Run ID of a late admission", async (server) => {
        const { open, command, sent } = await reopened(server);
        const read = server.hold(NEW_RUN_READ);
        return { record: open, id: sent.correlationId, when: () => open.module.snapshot().reference?.runId === NEW_RUN,
          trigger: () => command.give(admitted, 202),
          finish: () => { if (!read.state.aborted) read.give(DONE_NEW); }, held: read };
      }, () => ({ requests: [NEW_RUN_READ], shows: "record", stored: "record" })],
    ];
    const SUBSCRIBER_ACTIONS: [string, (record: Handle) => void][] = [
      ["`新对话`", (record) => record.module.newConversation()],
      ["a selection", (record) => record.module.select(OTHER)],
      ["the end of the module", (record) => record.close()],
    ];
    it.each(MOMENTS.flatMap(([moment, start, result]) => SUBSCRIBER_ACTIONS.map(([action, act]) =>
      [action, moment, start, act, result(action)] as const)))(
      "gives the result of the table for %s of a subscriber at %s", async (action, _, start, act, result) => {
        const server = fakeServer();
        const { record, id: recordId, when, trigger, finish, held } = await start(server);
        if (action === "a selection") {
          server.serve(OPEN(OTHER), conversationRead(OTHER, OTHER_RUN));
          server.serve(OTHER_RUN_READ, otherRun);
        }
        let acted = false;
        record.module.subscribe(() => {
          if (acted || !when()) return;
          acted = true;
          act(record);
        });
        const before = server.served.length;
        trigger();
        await quiet();
        const beforeFinish = server.served.slice(before);
        const aborted = held?.state.aborted;
        finish();
        await quiet();
        const name = (reference: RequestReference | null | undefined) => reference === undefined || reference === null
          ? undefined : reference.conversationId === OTHER ? "opened" : reference.correlationId === recordId ? "record"
            : reference.correlationId;

        // The end of the module aborts the held request.
        expect({ acted, requests: server.served.slice(before), beforeFinish, aborted,
          shows: name(record.module.snapshot().reference), stored: name(stored(record.storage)),
          unexpected: server.unexpected }).toEqual({ acted: true, ...result, beforeFinish: result.requests,
          aborted: held === undefined ? undefined : action === "the end of the module", unexpected: [] });
      });

    // A late admission after the author left the record changes no record, and the Run exists, so its sent references
    // leave the composer (#2155).
    it("takes the sent references from the composer at a late admission after the author left the record",
      async () => {
        const server = fakeServer();
        const storage = fakeStorage();
        const first = await settled(server, storage);
        server.serve(TREE, treeRead);
        server.serve(CHALLENGE, challenge);
        const command = server.hold(CREATE);
        first.send({ references: { references: [{ kind: "proposal_candidate_text", chapter_id: CHAPTER,
          proposal_id: id("e01"), operation_id: id("e02"), revision_id: id("e03"),
          coordinate_profile: "storyos.editor.utf16-code-unit.v1", start_offset: 0, end_offset: 2 }],
        labels: ["第一章"], keys: ["draft-1"] } });
        await until(() => command.state.asked);
        first.close();
        const sent = stored(storage)!;
        server.serve(activityOf(sent.snapshotId!), EMPTY);
        const open = begin(server, { storage });
        await until(() => open.module.snapshot().status !== "");
        await quiet();
        open.module.newConversation();
        const cleared = first.cleared.length;
        command.give(admitted, 202);
        await until(() => command.state.answered);
        await quiet();

        expect({ cleared: [...first.cleared.slice(cleared), ...open.cleared], view: exits(open),
          stored: stored(storage)?.correlationId, unexpected: server.unexpected }).toEqual({ cleared: [["draft-1"]],
          view: EMPTY_PANEL, stored: undefined, unexpected: [] });
      });

    // The test of `c21a59e0` (case B of the facts of #2155) with the results of #2177.
    it("#2155 case B: a stored record with no Run ID that the search cannot find", async () => {
      const server = fakeServer();
      const storage = fakeStorage();
      server.serve(SEARCH_READ, EMPTY);
      const record = begin(server, { record: SEARCH, storage });
      await until(() => record.module.snapshot().status !== "");
      await quiet();
      const opened = exits(record);
      const before = server.served.length;
      const sent = record.send();
      record.module.newConversation();
      const choice = record.module.snapshot().reference?.conversationChoice;
      server.serve(OPEN(OTHER), conversationRead(OTHER, OTHER_RUN));
      server.serve(OTHER_RUN_READ, otherRun);
      record.module.select(OTHER);
      await until(() => record.view().conversationId === OTHER);
      await quiet();
      const actions = { sent, choice, after: record.view(), requests: server.served.slice(before) };
      record.close();
      server.serve(OTHER_RUN_READ, otherRun);
      const reload = begin(server, { storage });
      await until(() => reload.view().run === "completed");

      expect({ opened, actions, reload: reload.view(), stored: stored(storage)?.conversationId,
        unexpected: server.unexpected }).toEqual({ opened: { ...SHOWN, stored: SEARCH.correlationId },
        actions: { sent: false, choice: undefined, after: { runId: OTHER_RUN, conversationId: OTHER, run: "completed",
          status: "", sending: false, opening: undefined }, requests: [OPEN(OTHER), OTHER_RUN_READ] },
        reload: { runId: OTHER_RUN, conversationId: OTHER, run: "completed", status: "", sending: false,
          opening: undefined }, stored: OTHER, unexpected: [] });
    });

    // #2226: after a stop of the follow, no event of the page starts it again, and a reload of the page reads the Run
    // of the stored record. Each row stops the follow of the record of a send of an ended module in the open module of
    // the Project, so that its command can still answer: a Run that works (the open of its Run Watch stops), a Run ID
    // with no answer (its Run read stops), and no Run ID (its search stops).
    describe("a reload after a stop of the follow (#2226)", () => {
      const ROWS = ["a Run that works", "a Run ID and no answer", "no Run ID"] as const;
      type Row = typeof ROWS[number];
      const STATUSES = [401, 404] as const;
      const NEW_WATCH = `${NEW_RUN_READ}/watch`;
      const refusal = (status: number): Answer => () =>
        json(status === 404 ? NOT_FOUND : problem("authentication_required"), status);
      const sentenceOf = (status: number) => status === 401 ? SESSION_EXPIRED : UNREADABLE;
      /** Stops the follow of `row` with `status`. */
      async function stopped(server: Server, row: Row, status: number) {
        const left = await ended(server);
        server.serve(SENT_SEARCH, row === "no Run ID" ? refusal(status) : activity(left.sent.correlationId, NEW_RUN));
        if (row === "a Run ID and no answer") server.serve(NEW_RUN_READ, refusal(status));
        if (row === "a Run that works") {
          server.serve(NEW_RUN_READ, WORKING_NEW);
          server.serve(NEW_WATCH, refusal(status));
        }
        const record = begin(server, { storage: left.storage });
        await until(() => record.module.snapshot().status === sentenceOf(status));
        await quiet();
        return { ...left, record, before: server.served.length };
      }
      type Stopped = Awaited<ReturnType<typeof stopped>>;
      /** Serves the read of the reload: the search finds the Run, and the Run read gives it settled. */
      const found = (server: Server, row: Row, { sent }: Stopped) => {
        if (row === "no Run ID") server.serve(SENT_SEARCH, activity(sent.correlationId, NEW_RUN));
        server.serve(NEW_RUN_READ, DONE_NEW);
      };
      const READ = (row: Row) => row === "no Run ID" ? [SENT_SEARCH, NEW_RUN_READ] : [NEW_RUN_READ];
      const view = (record: Handle) => {
        const { reference, run, status, exitsLocked, sending, opening } = record.module.snapshot();
        return { runId: reference?.runId, run: run?.status, status, exitsLocked, sending,
          opening: opening?.conversationId };
      };
      // A record with a Run ID whose Run is not settled keeps the exits locked (#2177).
      const STOP = (row: Row, status: number) => ({ runId: row === "no Run ID" ? undefined : NEW_RUN,
        run: row === "a Run that works" ? "claimed" : undefined, status: sentenceOf(status),
        exitsLocked: row !== "no Run ID", sending: false, opening: undefined });
      const READ_SETTLED = { runId: NEW_RUN, run: "completed", status: "", exitsLocked: false, sending: false,
        opening: undefined };

      it.each(ROWS.flatMap((row) => STATUSES.map((status) => [row, status] as const)))(
        "reads the Run at a reload of the page after a stop of %s on %s, and shows it settled", async (row, status) => {
          const server = fakeServer();
          const at = await stopped(server, row, status);
          const before = view(at.record);
          at.record.close();
          found(server, row, at);
          const reload = begin(server, { storage: at.storage });
          await until(() => reload.view().run === "completed");
          await quiet();

          expect({ before, requests: server.served.slice(at.before), view: view(reload),
            unexpected: server.unexpected }).toEqual({ before: STOP(row, status), requests: READ(row),
            view: READ_SETTLED, unexpected: [] });
        });

      it.each(ROWS)("sends no request at `pageshow` and in 60 seconds on the fake clock after a stop of %s",
        async (row) => {
          const server = fakeServer();
          const at = await stopped(server, row, 404);
          at.record.page("pagehide");
          at.record.page("pageshow");
          // The fake clock: each timer that is due in the 60 seconds fires, in order.
          let clock = 0;
          for (;;) {
            const due = [...at.record.timers.pending.entries()].sort(([, a], [, b]) => a.timeout - b.timeout)[0];
            if (due === undefined || clock + due[1].timeout > 60_000) break;
            clock += due[1].timeout;
            at.record.timers.pending.delete(due[0]);
            due[1].callback();
            await quiet();
          }
          await quiet();

          expect({ requests: server.served.slice(at.before), view: view(at.record), unexpected: server.unexpected })
            .toEqual({ requests: [], view: STOP(row, 404), unexpected: [] });
        });
    });
  });
});

describe("the read of a Proposal source", () => {
  // Each action that can come before the answer of the Proposal read, the request that shows that the action started,
  // and whether the locator still goes.
  const ACTIONS: [string, (record: Handle, server: Server) => (() => boolean), string[]][] = [
    ["the selection of another Conversation", (record, server) => {
      const held = server.hold(OPEN(OTHER));
      record.module.select(OTHER);
      return () => held.state.asked;
    }, []],
    // `新对话` changes only the Conversation of the next message. The record and the selection stay.
    ["`新对话`", (record) => {
      record.module.newConversation();
      return () => true;
    }, [PROPOSAL]],
    ["a new send", (record, server) => {
      server.serve(TREE, treeRead);
      server.serve(CHALLENGE, challenge);
      const held = server.hold(CREATE);
      record.send();
      return () => held.state.asked;
    }, []],
    // `pagehide` changes no record and no selection.
    ["`pagehide`", (record) => {
      record.page("pagehide");
      return () => true;
    }, [PROPOSAL]],
    ["the end of the module", (record) => {
      record.close();
      return () => true;
    }, []],
  ];
  it.each(ACTIONS)("gives the Proposal to the editor after %s only while the record shows", async (_, act, located) => {
    const server = fakeServer();
    server.serve(RUN_READ, REVISED);
    const held = server.hold(PROPOSAL_READ);
    const record = begin(server, { record: STORED });
    await until(() => held.state.asked);

    await until(act(record, server));
    held.give(SOURCE);
    if (located.length > 0) await until(() => record.located.length > 0);
    else {
      await until(() => held.state.answered);
      await quiet();
    }

    expect({ located: record.located, unexpected: server.unexpected }).toEqual({ located, unexpected: [] });
  });
});

/** The error of a callback that throws. */
const FAILURE = new Error("The callback failed.");
type Mode = "throws" | "ends the module";
/** A callback of a test that acts one time: it throws, or it ends the module. */
function acting(mode: Mode, handle: () => Handle) {
  let done = false;
  return () => {
    if (done) return;
    done = true;
    if (mode === "throws") throw FAILURE;
    handle().close();
  };
}
/** A subscriber that acts when `when` is true. */
const subscriber = (record: Handle, act: () => void, when: (shown: RequestSnapshot) => boolean) =>
  record.module.subscribe(() => { if (when(record.module.snapshot())) act(); });
/** What the module shows and stores after the step, and each request that went. */
const outcome = (record: Handle, server: Server) => {
  const { reference, run, status, opening } = record.module.snapshot();
  return { runId: reference?.runId, conversationId: reference?.conversationId, run: run?.status, status,
    opening: opening?.conversationId, stored: stored(record.storage)?.runId, served: server.served };
};

/** A send on a settled record. The Server admits its Run, which is complete. */
async function sendStep(server: Server, mode: Mode, place: string) {
  const record = await settled(server);
  server.serve(TREE, treeRead);
  server.serve(CHALLENGE, challenge);
  server.serve(CREATE, accepted);
  server.serve(NEW_RUN_READ, DONE_NEW);
  const act = acting(mode, () => record);
  if (place === "subscriber at the start") subscriber(record, act, (shown) => shown.sending);
  if (place === "subscriber at the record") subscriber(record, act, (shown) => shown.reference?.message === "Next.");
  if (place === "subscriber at the admission") subscriber(record, act, (shown) => shown.reference?.runId === NEW_RUN);
  if (place === "onNewExchange") record.hooks.onNewExchange = act;
  if (place === "clearDraft") record.hooks.clearDraft = act;
  record.send({ ...place === "onRecorded" ? { onRecorded: act } : {}, ...place === "onAdmitted" ? { onAdmitted: act }
    : {} });
  await until(() => (mode !== "throws" && (place === "subscriber at the start" || place === "onNewExchange"))
    || (stored(record.storage)?.runId === NEW_RUN && (mode !== "throws" || record.view().run === "completed")));
  if (mode !== "throws") await quiet();
  return outcome(record, server);
}
/** The Run read of a stored record answers. */
async function answerStep(server: Server, mode: Mode, place: string) {
  const opens = place === "onOpenedProposal with no read";
  server.serve(RUN_READ, opens ? openedChange(DONE) : place === "onOpenedProposal" ? REVISED : DONE);
  if (place === "onOpenedProposal") server.serve(PROPOSAL_READ, SOURCE);
  const hooks: Hooks = {};
  const record = begin(server, { record: STORED, hooks });
  const act = acting(mode, () => record);
  const seen: (string | undefined)[] = [];
  if (place === "subscriber at the answer") subscriber(record, act, (shown) => shown.run !== undefined);
  else if (opens) hooks.onOpenedProposal = () => { seen.push(record.view().run); act(); };
  else hooks[place as "onAnswer" | "clearDraft" | "onOpenedProposal"] = act;
  await until(() => record.located.length > 0 || (record.view().run === "completed" && !place.startsWith("onOpened")));
  if (!opens) return outcome(record, server);
  return { ...outcome(record, server), seen };
}
/** The search of the Run ID of a stored record finds it. */
async function searchStep(server: Server, mode: Mode) {
  server.serve(SEARCH_READ, activity(SEARCH.correlationId, RUN));
  server.serve(RUN_READ, DONE);
  const record = begin(server, { record: SEARCH });
  subscriber(record, acting(mode, () => record), (shown) => shown.reference?.runId === RUN);
  await until(() => server.served.includes(RUN_READ) && (mode !== "throws" || record.view().run === "completed"));
  if (mode !== "throws") await quiet();
  return outcome(record, server);
}
/** The open of `OTHER` from a settled record. */
async function openStep(server: Server, mode: Mode, place: string) {
  const record = await settled(server);
  const opens = place === "onOpenedProposal with no read";
  server.serve(OPEN(OTHER), conversationRead(OTHER, OTHER_RUN));
  server.serve(OTHER_RUN_READ, opens ? openedChange(otherRun) : otherRun);
  const act = acting(mode, () => record);
  const seen: (string | undefined)[] = [];
  if (place === "onNewExchange") record.hooks.onNewExchange = act;
  if (place === "subscriber at the start") subscriber(record, act, (shown) => shown.opening !== undefined);
  if (place === "subscriber between the reads") subscriber(record, act, (shown) => shown.opening?.read !== undefined);
  if (place === "subscriber at the end") subscriber(record, act, (shown) => shown.reference?.conversationId === OTHER);
  if (opens) record.hooks.onOpenedProposal = () => { seen.push(record.view().conversationId); act(); };
  record.module.select(OTHER);
  await until(() => record.view().conversationId === OTHER || record.located.length > 0
    || (mode !== "throws" && !["subscriber at the end", "onOpenedProposal with no read"].includes(place)));
  if (mode !== "throws") await quiet();
  if (!opens) return outcome(record, server);
  return { ...outcome(record, server), seen };
}
/** A send on a settled record. The Server refuses its command with `code`. */
async function refusalStep(server: Server, mode: Mode, place: string, code: string) {
  const record = await settled(server);
  server.serve(TREE, treeRead);
  server.serve(CHALLENGE, challenge);
  server.serve(CREATE, () => json({ schema_id: "storyos.problem.v1", code, message: "No." }, 422));
  const act = acting(mode, () => record);
  const refusals: string[] = [];
  if (place === "subscriber") subscriber(record, act, (shown) => shown.status !== "");
  record.hooks.onRefused = async (_, cause) => {
    refusals.push(cause);
    if (place === "onRefused") act();
  };
  // The Skills refusal answers one valid Skill reference; the refusal of a busy Conversation answers a send with none.
  record.send({ selected: code === "conversation_busy" ? undefined : { references: [{ name: "dialogue-style-guide",
    package_digest: `sha256:${"a".repeat(64)}` }], unavailable: place === "unavailable" ? act : () => {} } });
  await until(() => refusals.length === 1 || (place !== "onRefused" && record.view().status !== ""));
  return { ...outcome(record, server), refusals };
}
/** A send on a settled record that ends with no admission, `place` (a row of `RETURNS`), and `onReturned` acts. */
async function returnStep(server: Server, mode: Mode, place: string) {
  const record = await settled(server);
  const [, serve, fields] = RETURNS.find(([name]) => name === place)!;
  serve(server);
  let returned = 0;
  const act = acting(mode, () => record);
  record.send({ ...fields, onReturned: () => {
    returned += 1;
    act();
  } });
  await until(() => returned === 1);
  await quiet();
  return { ...outcome(record, server), returned };
}
/** A held message on a settled record: its `onNewExchange` acts, or its `onReturned` at the open of `OTHER`. */
async function holdStep(server: Server, mode: Mode, place: "onNewExchange" | "onReturned") {
  const record = await settled(server);
  const act = acting(mode, () => record);
  if (place === "onNewExchange") record.hooks.onNewExchange = act;
  record.hold(place === "onReturned" ? { onReturned: act } : {});
  if (place === "onReturned") {
    server.serve(OPEN(OTHER), conversationRead(OTHER, OTHER_RUN));
    server.serve(OTHER_RUN_READ, otherRun);
    record.module.select(OTHER);
    await until(() => record.view().conversationId === OTHER || mode !== "throws");
  }
  if (mode !== "throws") await quiet();
  return { ...outcome(record, server), shown: record.module.snapshot().shownSend?.message };
}
/** `新对话` on a settled record. */
async function changeStep(server: Server, mode: Mode) {
  const record = await settled(server);
  subscriber(record, acting(mode, () => record), (shown) => shown.reference?.conversationChoice === "new");
  record.module.newConversation();
  return { choice: record.module.snapshot().reference?.conversationChoice,
    stored: stored(record.storage)?.conversationChoice };
}

const SENT = [RUN_READ, TREE, CHALLENGE, CREATE];
const ADMITTED = { runId: NEW_RUN, conversationId: CONVERSATION, run: "completed", status: "", opening: undefined,
  stored: NEW_RUN, served: [...SENT, NEW_RUN_READ] };
const ANSWERED = { ...SETTLED_VIEW, sending: undefined, opening: undefined, stored: RUN, served: [RUN_READ] };
const OPENED = { runId: OTHER_RUN, conversationId: OTHER, run: "completed", status: "", opening: undefined,
  stored: OTHER_RUN, served: [RUN_READ, OPEN(OTHER), OTHER_RUN_READ] };
const REFUSAL = (status: string, cause: string) => ({ ...SETTLED_VIEW, sending: undefined, status, stored: RUN,
  served: SENT, refusals: [cause] });
const SKILLS = REFUSAL("所选技能现在不可用，消息没有发送。请重新选择技能，或直接发送。", "skills");
const COMMAND = REFUSAL(REFUSED, "command");
// Each place where the module calls a callback or a subscriber (rule 2 of #2150), the step, and what the module shows,
// stores, and sends when the callback throws and when it ends the module. A callback comes after the result of its
// step and after the requests that the step starts, so its error or the end of the module undoes none of them. After
// the end, the memory stays, and only the stored record gets a late admission (rule 3).
const CALLBACKS: [string, (server: Server, mode: Mode) => Promise<object>, object, object][] = [
  ["a subscriber at the start of a send", (server, mode) => sendStep(server, mode, "subscriber at the start"),
    ADMITTED, ANSWERED],
  ["a subscriber at the record of a send", (server, mode) => sendStep(server, mode, "subscriber at the record"),
    ADMITTED, { ...ADMITTED, runId: undefined, run: undefined, served: SENT }],
  // The panel shows the exchange of a send at its start (ADR 0123).
  ["`onNewExchange` at the start of a send", (server, mode) => sendStep(server, mode, "onNewExchange"),
    ADMITTED, ANSWERED],
  ["`onRecorded`", (server, mode) => sendStep(server, mode, "onRecorded"),
    ADMITTED, { ...ADMITTED, runId: undefined, run: undefined, served: SENT }],
  ["a subscriber at the admission", (server, mode) => sendStep(server, mode, "subscriber at the admission"),
    ADMITTED, { ...ADMITTED, run: undefined }],
  ["`clearDraft` of the admission", (server, mode) => sendStep(server, mode, "clearDraft"),
    ADMITTED, { ...ADMITTED, run: undefined }],
  ["`onAdmitted`", (server, mode) => sendStep(server, mode, "onAdmitted"), ADMITTED, { ...ADMITTED, run: undefined }],
  ["a subscriber at a Run answer", (server, mode) => answerStep(server, mode, "subscriber at the answer"),
    ANSWERED, ANSWERED],
  ["`onAnswer`", (server, mode) => answerStep(server, mode, "onAnswer"), ANSWERED, ANSWERED],
  ["`clearDraft` of a Run answer", (server, mode) => answerStep(server, mode, "clearDraft"), ANSWERED, ANSWERED],
  ["`onOpenedProposal`", (server, mode) => answerStep(server, mode, "onOpenedProposal"),
    { ...ANSWERED, served: [RUN_READ, PROPOSAL_READ] }, { ...ANSWERED, served: [RUN_READ, PROPOSAL_READ] }],
  ["`onOpenedProposal` of a Proposal with no source read, at a Run answer",
    (server, mode) => answerStep(server, mode, "onOpenedProposal with no read"),
    { ...ANSWERED, seen: ["completed"] }, { ...ANSWERED, seen: ["completed"] }],
  ["a subscriber at the Run ID of a search", searchStep,
    { ...ANSWERED, served: [SEARCH_READ, RUN_READ] }, { ...ANSWERED, conversationId: undefined, run: undefined,
      served: [SEARCH_READ, RUN_READ] }],
  ["a subscriber at the start of an open", (server, mode) => openStep(server, mode, "subscriber at the start"),
    OPENED, { ...ANSWERED, opening: OTHER, served: [RUN_READ, OPEN(OTHER)] }],
  ["`onNewExchange` of an open", (server, mode) => openStep(server, mode, "onNewExchange"),
    OPENED, { ...ANSWERED, opening: OTHER, served: [RUN_READ, OPEN(OTHER)] }],
  ["a subscriber between the two reads of an open",
    (server, mode) => openStep(server, mode, "subscriber between the reads"),
    OPENED, { ...ANSWERED, opening: OTHER, served: [RUN_READ, OPEN(OTHER), OTHER_RUN_READ] }],
  ["a subscriber at the end of an open", (server, mode) => openStep(server, mode, "subscriber at the end"),
    OPENED, OPENED],
  ["`onOpenedProposal` of a Proposal with no source read, at the end of an open",
    (server, mode) => openStep(server, mode, "onOpenedProposal with no read"),
    { ...OPENED, seen: [OTHER] }, { ...OPENED, seen: [OTHER] }],
  ["`unavailable` of the Skills", (server, mode) => refusalStep(server, mode, "unavailable",
    "skill_selection_unavailable"), SKILLS, { ...SKILLS, refusals: [] }],
  ["`onRefused` of the Skills", (server, mode) => refusalStep(server, mode, "onRefused",
    "skill_selection_unavailable"), SKILLS, SKILLS],
  ["`onRefused` of a command", (server, mode) => refusalStep(server, mode, "onRefused", "conversation_busy"),
    COMMAND, COMMAND],
  ["a subscriber at a refusal", (server, mode) => refusalStep(server, mode, "subscriber", "conversation_busy"),
    COMMAND, { ...COMMAND, refusals: [] }],
  ["a subscriber at another change (`新对话`)", changeStep, { choice: "new", stored: "new" },
    { choice: "new", stored: "new" }],
  // The message goes back into the composer after the result of the end of the send (ADR 0123).
  ...RETURNS.map(([place, , , status]): typeof CALLBACKS[number] => {
    const lost = place === "no answer of the command" || place.startsWith("the sentence");
    const result = { ...ANSWERED, status, returned: 1, served: place.startsWith("a failed ")
      ? [RUN_READ, TREE, CHALLENGE] : SENT, ...lost ? { runId: undefined, run: undefined, stored: undefined } : {} };
    return [`\`onReturned\` of ${place}`, (server, mode) => returnStep(server, mode, place), result, result];
  }),
  ["`onNewExchange` of a held message", (server, mode) => holdStep(server, mode, "onNewExchange"),
    { ...ANSWERED, shown: "Next." }, { ...ANSWERED, shown: "Next." }],
  ["`onReturned` of a held message at an open", (server, mode) => holdStep(server, mode, "onReturned"),
    { ...OPENED, shown: undefined }, { ...ANSWERED, opening: OTHER, served: [RUN_READ, OPEN(OTHER)], shown: undefined }],
];

describe("a callback or a subscriber", () => {
  it.each(CALLBACKS)("%s that throws undoes and stops nothing, and the module reports its error",
    async (_, step, expected) => {
      const server = fakeServer();
      const result = await step(server, "throws");

      expect({ result, reported: openedHandles().flatMap((handle) => handle.reported), unexpected: server.unexpected })
        .toEqual({ result: expected, reported: [FAILURE], unexpected: [] });
    });

  // After `close()` returns, no request goes (rule 6).
  it.each(CALLBACKS)("%s that ends the module undoes nothing of the step", async (_, step, _throws, expected) => {
    const server = fakeServer();
    const result = await step(server, "ends the module");
    const ended = openedHandles().find((handle) => handle.closing.served !== undefined);

    expect({ result, reported: openedHandles().flatMap((handle) => handle.reported),
      afterClose: server.served.slice(ended?.closing.served ?? 0), unexpected: server.unexpected })
      .toEqual({ result: expected, reported: [], afterClose: [], unexpected: [] });
  });
});

describe("the checks after a callback (rule 6)", () => {
  it.each([["`onAnswer`", "pagehide"], ["`onAnswer`", "the end of the module"], ["a subscriber", "pagehide"],
    ["a subscriber", "the end of the module"]])(
    "opens no Run Watch and starts no timer after %s of a working Run gives %s", async (where, action) => {
      const server = fakeServer();
      server.serve(RUN_READ, WORKING);
      const hooks: Hooks = {};
      const record = begin(server, { record: STORED, hooks });
      let done = false;
      const act = () => done || (done = true, action === "pagehide" ? record.page("pagehide") : record.close());
      if (where === "`onAnswer`") hooks.onAnswer = act;
      else subscriber(record, act, (shown) => shown.run !== undefined);
      await until(() => record.view().run === "claimed");
      await quiet();
      const after = { watches: server.watch.watches.length, timers: record.timers.pending.size,
        served: [...server.served] };
      if (action === "pagehide") {
        server.serve(RUN_READ, WORKING);
        server.watched();
        record.page("pageshow");
        await until(() => server.watch.watches.length === 1);
      }

      expect({ after, again: server.served.slice(after.served.length), unexpected: server.unexpected }).toEqual({
        after: { watches: 0, timers: 0, served: [RUN_READ] }, again: action === "pagehide" ? [RUN_READ, WATCH] : [],
        unexpected: [] });
    });

  it("ends the follow of a settled Run after `pagehide` in `onAnswer`, so `pageshow` sends no request", async () => {
    const server = fakeServer();
    server.serve(RUN_READ, DONE);
    const hooks: Hooks = {};
    const record = begin(server, { record: STORED, hooks });
    hooks.onAnswer = () => { delete hooks.onAnswer; record.page("pagehide"); };
    await until(() => record.view().run === "completed");
    record.page("pageshow");
    await quiet();

    expect({ served: server.served, unexpected: server.unexpected }).toEqual({ served: [RUN_READ], unexpected: [] });
  });

  it("calls `clearDraft` and no `onAnswer` after a subscriber ends the module at a Run answer", async () => {
    const server = fakeServer();
    server.serve(RUN_READ, DONE);
    const hooks: Hooks = {};
    const record = begin(server, { record: STORED, hooks });
    let answers = 0;
    hooks.onAnswer = () => { answers += 1; };
    subscriber(record, acting("ends the module", () => record), (shown) => shown.run !== undefined);
    await until(() => record.cleared.length === 1);
    await quiet();

    expect({ answers, unexpected: server.unexpected }).toEqual({ answers: 0, unexpected: [] });
  });

  it("calls `onRecorded` and no later `onNewExchange` after a subscriber ends the module at the record of a send",
    async () => {
      const server = fakeServer();
      const record = await settled(server);
      server.serve(TREE, treeRead);
      server.serve(CHALLENGE, challenge);
      server.serve(CREATE, accepted);
      const calls: string[] = [];
      record.hooks.onNewExchange = () => { calls.push("onNewExchange"); };
      subscriber(record, acting("ends the module", () => record), (shown) => shown.reference?.message === "Next.");
      record.send({ onRecorded: () => { calls.push("onRecorded"); } });
      await until(() => stored(record.storage)?.runId === NEW_RUN);
      await quiet();

      expect({ calls, unexpected: server.unexpected }).toEqual({ calls: ["onNewExchange", "onRecorded"],
        unexpected: [] });
    });

  it("calls no later subscriber after a subscriber ends the module", async () => {
    const server = fakeServer();
    const record = await settled(server);
    let later = 0;
    record.module.subscribe(() => record.close());
    record.module.subscribe(() => { later += 1; });

    record.module.newConversation();

    expect({ later, unexpected: server.unexpected }).toEqual({ later: 0, unexpected: [] });
  });
});

describe("a full browser storage", () => {
  it("shows the new Conversation choice after `新对话`", async () => {
    const server = fakeServer();
    const record = await settled(server, fakeStorage(() => true));

    record.module.newConversation();

    expect({ choice: record.module.snapshot().reference?.conversationChoice,
      stored: stored(record.storage)?.conversationChoice, unexpected: server.unexpected })
      .toEqual({ choice: "new", stored: undefined, unexpected: [] });
  });

  it("keeps the Run ID and the Conversation ID of an admission, with no sentence of an unconfirmed result",
    async () => {
      const server = fakeServer();
      const record = begin(server, { storage: fakeStorage((written) => written.runId !== undefined) });
      server.serve(TREE, treeRead);
      server.serve(CHALLENGE, challenge);
      server.serve(CREATE, accepted);
      const held = server.hold(NEW_RUN_READ);
      let admittedCalls = 0;
      record.send({ onAdmitted: () => { admittedCalls += 1; } });
      await until(() => held.state.asked);

      expect({ view: record.view(), admittedCalls, stored: stored(record.storage)?.runId,
        unexpected: server.unexpected }).toEqual({ view: { runId: NEW_RUN, conversationId: CONVERSATION,
        run: undefined, status: "", sending: true, opening: undefined }, admittedCalls: 1, stored: undefined,
      unexpected: [] });
    });

  it("shows the earlier record after a refused send", async () => {
    const server = fakeServer();
    const record = await settled(server, fakeStorage((written) => written.correlationId === STORED.correlationId));
    server.serve(TREE, treeRead);
    server.serve(CHALLENGE, challenge);
    server.serve(CREATE, () => json({ schema_id: "storyos.problem.v1", code: "conversation_busy", message: "Busy." }, 422));
    const refusals: string[] = [];
    record.hooks.onRefused = async (_, cause) => { refusals.push(cause); };
    record.send();
    await until(() => refusals.length === 1);

    expect({ view: record.view(), correlationId: record.module.snapshot().reference?.correlationId, refusals,
      unexpected: server.unexpected }).toEqual({ view: { ...SETTLED_VIEW, status: REFUSED },
      correlationId: STORED.correlationId, refusals: ["command"], unexpected: [] });
  });

  it("keeps the labels of a retained Steering Input", async () => {
    const server = fakeServer();
    server.serve(RUN_READ, WORKING);
    server.watched();
    const record = begin(server, { record: STORED, storage: fakeStorage(() => true) });
    await until(() => server.watch.watches.length === 1);

    record.module.retainGuidance(id("401"), ["第一章"], []);

    expect({ guidance: record.module.snapshot().reference?.guidance, unexpected: server.unexpected }).toEqual({
      guidance: [{ steeringInputId: id("401"), labels: ["第一章"], references: [] }], unexpected: [] });
  });

  it("sends no command and shows one sentence when the storage refuses the record before the command", async () => {
    const server = fakeServer();
    const record = await settled(server, fakeStorage((written) => written.correlationId !== STORED.correlationId));
    server.serve(TREE, treeRead);
    server.serve(CHALLENGE, challenge);
    record.send();
    await until(() => !record.view().sending);

    expect({ view: record.view(), served: server.served, unexpected: server.unexpected }).toEqual({
      view: { ...SETTLED_VIEW, status: SEND_FAILED }, served: [RUN_READ, TREE, CHALLENGE], unexpected: [] });
  });
});

/** What the panel shows after the open of the Conversation of the address, and each request that went. */
const addressed = (record: Handle, server: Server, hidden?: string) => ({ conversationId: record.view().conversationId,
  status: record.view().status, ...hidden === undefined ? {} : { hidden }, served: server.served,
  unexpected: server.unexpected });
const serveOther = (server: Server) => {
  server.serve(OPEN(OTHER), conversationRead(OTHER, OTHER_RUN));
  server.serve(OTHER_RUN_READ, otherRun);
};
const OPENS = [OPEN(OTHER), OTHER_RUN_READ];
const OPENED_ADDRESS = { conversationId: OTHER, status: "", unexpected: [] };
/**
 * Starts a module on the stored record `STORED` and ends its first Run read with `pagehide`. Gives the status of the
 * hidden page.
 */
async function hideFirstRead(server: Server, address: "before" | "after") {
  const held = server.hold(RUN_READ);
  const record = begin(server, { record: STORED });
  if (address === "before") record.module.openAddressed(OTHER);
  await until(() => held.state.asked);
  record.page("pagehide");
  held.give(DONE);
  await quiet();
  if (address === "after") record.module.openAddressed(OTHER);
  await quiet();
  return { record, hidden: record.view().status };
}
/** `pageshow` with a Run read that answers `DONE`, and the open of `OTHER`. */
async function show(record: Handle, server: Server) {
  server.serve(RUN_READ, DONE);
  serveOther(server);
  record.page("pageshow");
  await until(() => record.view().conversationId === OTHER || record.view().status !== "");
  await quiet();
}
const ADDRESS_CASES: [string, (server: Server) => Promise<object>, object][] = [
  ["the first Run read answers", async (server) => {
    server.serve(RUN_READ, DONE);
    serveOther(server);
    const record = begin(server, { record: STORED });
    record.module.openAddressed(OTHER);
    await until(() => record.view().conversationId === OTHER);
    return addressed(record, server);
  }, { ...OPENED_ADDRESS, served: [RUN_READ, ...OPENS] }],
  ["the first Run read fails", async (server) => {
    server.serve(RUN_READ, () => json(NOT_FOUND, 404));
    const record = begin(server, { record: STORED });
    record.module.openAddressed(OTHER);
    await until(() => record.view().status !== "");
    await quiet();
    return addressed(record, server);
  }, { conversationId: CONVERSATION, status: "请求结果暂不可读取，请重新加载页面。", served: [RUN_READ], unexpected: [] }],
  ["the search of the Run ID finds the Run", async (server) => {
    server.serve(SEARCH_READ, activity(SEARCH.correlationId, RUN));
    server.serve(RUN_READ, DONE);
    serveOther(server);
    const record = begin(server, { record: SEARCH });
    record.module.openAddressed(OTHER);
    await until(() => record.view().conversationId === OTHER);
    return addressed(record, server);
  }, { ...OPENED_ADDRESS, served: [SEARCH_READ, RUN_READ, ...OPENS] }],
  // A record with no Run that the search did not find does not refuse the open of a Conversation (#2177).
  ["the search of the Run ID finds no Run while the page shows", async (server) => {
    server.serve(SEARCH_READ, activity(id("199"), RUN));
    serveOther(server);
    const record = begin(server, { record: SEARCH });
    record.module.openAddressed(OTHER);
    await until(() => record.view().conversationId === OTHER);
    await quiet();
    return addressed(record, server);
  }, { ...OPENED_ADDRESS, served: [SEARCH_READ, ...OPENS] }],
  ["`pagehide` ends the first Run read and `pageshow` follows", async (server) => {
    const { record, hidden } = await hideFirstRead(server, "before");
    await show(record, server);
    return addressed(record, server, hidden);
  }, { ...OPENED_ADDRESS, hidden: "", served: [RUN_READ, RUN_READ, ...OPENS] }],
  ["`pagehide` ends the first Run read and the module ends before `pageshow`", async (server) => {
    const { record, hidden } = await hideFirstRead(server, "before");
    record.close();
    await quiet();
    return addressed(record, server, hidden);
  }, { conversationId: CONVERSATION, status: "", hidden: "", served: [RUN_READ], unexpected: [] }],
  ["a second `pagehide` ends the Run read of `pageshow`", async (server) => {
    const { record } = await hideFirstRead(server, "before");
    const held = server.hold(RUN_READ);
    record.page("pageshow");
    await until(() => held.state.asked);
    record.page("pagehide");
    held.give(DONE);
    await quiet();
    const hidden = record.view().status;
    await show(record, server);
    return addressed(record, server, hidden);
  }, { ...OPENED_ADDRESS, hidden: "", served: [RUN_READ, RUN_READ, RUN_READ, ...OPENS] }],
  ["`openAddressed` comes after `pagehide` and before `pageshow`", async (server) => {
    const { record, hidden } = await hideFirstRead(server, "after");
    await show(record, server);
    return addressed(record, server, hidden);
  }, { ...OPENED_ADDRESS, hidden: "", served: [RUN_READ, RUN_READ, ...OPENS] }],
];

describe("the open of the Conversation of the address", () => {
  it.each(ADDRESS_CASES)("when %s", async (_, step, expected) => {
    expect(await step(fakeServer())).toEqual(expected);
  });
});

// The panel shows one path and follows only its last Run (#2407, ADR 0137): a 重新生成, a refusal because the path is
// old, a lost answer, and a change of the version. The record is the one owner of the candidates that a 重新生成
// takes away (`replacedVersions`).
describe("the versions of a turn", () => {
  const LATER = id("104");
  const LATER_READ = `GET ${P}/agent-runs/${LATER}`;
  const refusal = (code: string) => ({ schema_id: "storyos.problem.v1", code, message: "No." });
  const THROUGH = (runId: string) => `${OPEN(CONVERSATION)}?through_run_id=${runId}`;
  /** A read of the path of `CONVERSATION` with one row for each turn, the oldest first. */
  const pathRead = (turns: { runId: string; versions?: string[] }[], completeness = "complete") => {
    const read = conversationRead(CONVERSATION, turns[0]!.runId);
    return { ...read, completeness, runs: turns.map(({ runId, versions }, index) => ({ ...read.runs[0],
      run_id: runId, conversation_id: CONVERSATION, author_message: index === 0 ? "Earlier." : `Turn ${index}.`,
      ...(versions === undefined ? {} : { versions }) })) };
  };
  const settledOther = { ...otherRun, conversation_id: CONVERSATION };
  const REFERENCE: SelectionReference = { kind: "chapter_text", chapter_id: CHAPTER,
    base_authoritative_revision_id: id("114"), coordinate_profile: "storyos.editor.utf16-code-unit.v1",
    start: { manuscript_block_id: id("113"), offset: 0 }, end: { manuscript_block_id: id("113"), offset: 2 } };
  /** A module that shows the settled `STORED`, or `record`. */
  async function settled(server: Server, record: RequestReference = STORED) {
    server.serve(RUN_READ, DONE);
    const handle = begin(server, { record });
    await until(() => handle.view().run === "completed");
    return handle;
  }
  /** Serves the steps of a command up to its answer, and gives the body of the command. */
  function command(server: Server, answer: Answer) {
    server.serve(TREE, treeRead);
    server.serve(CHALLENGE, challenge);
    const sent: { body?: { create_agent_run_input: Record<string, unknown> } } = {};
    server.serve(CREATE, (init: RequestInit | undefined) => {
      sent.body = JSON.parse(String(init?.body)) as { create_agent_run_input: Record<string, unknown> };
      return answer(init);
    });
    return sent;
  }
  const regenerate = (record: Handle) => record.send({ message: "", regenerate: true });
  const turnOf = (reference: RequestReference | undefined) => reference === undefined ? undefined
    : { message: reference.message, runId: reference.runId, versions: reference.versions,
      versionOf: reference.versionOf };
  const replacedOf = (record: Handle) => replacedVersions(record.module.snapshot());

  it("sends a version of the shown Run with no message, keeps the references of the turn, and takes the candidates "
    + "of each version away until the admission", async () => {
    const server = fakeServer();
    const record = await settled(server, { ...STORED, references: [REFERENCE] });
    const sent = command(server, () => json({ ...admitted,
      effect: { ...admitted.effect, closed_proposal_ids: [PROPOSAL] } }, 202));
    server.serve(NEW_RUN_READ, DONE_NEW);

    const started = regenerate(record);
    const atClick = { turn: turnOf(record.module.snapshot().shownSend as RequestReference | undefined),
      replaced: replacedOf(record) };
    await until(() => record.view().runId === NEW_RUN && record.view().run === "completed");
    const input = sent.body?.create_agent_run_input;

    expect({ started, atClick, conversation: input?.conversation,
      left: ["author_message", "working_target", "skill_selections"].filter((name) => input !== undefined
        && name in input),
      shown: turnOf(record.module.snapshot().reference), stored: turnOf(stored(record.storage) ?? undefined),
      references: stored(record.storage)?.references, replaced: replacedOf(record),
      unexpected: server.unexpected }).toEqual({
      started: true,
      atClick: { turn: { message: "Help.", runId: undefined, versions: [RUN], versionOf: RUN },
        replaced: [RUN] },
      conversation: { kind: "version", conversation_id: CONVERSATION, run_id: RUN },
      left: [],
      shown: { message: "Help.", runId: NEW_RUN, versions: [RUN, NEW_RUN], versionOf: RUN },
      stored: { message: "Help.", runId: NEW_RUN, versions: [RUN, NEW_RUN], versionOf: RUN },
      references: [REFERENCE], replaced: undefined, unexpected: [] });
  });

  it.each([
    ["invalid_chapter_join", 422, "这一轮是在另一章提问的，请回到那一章后再重新生成。", "command"],
    ["working_target_unavailable", 422, "这一轮引用的段落已经改过，无法重新生成。请重新选中后发一条新消息。", "command"],
    ["conversation_busy", 422, "没能重新生成，请稍后再试。", "command"],
    ["turn_request_unreadable", 422, "没能重新生成，请稍后再试。", "command"],
    ["resource_unavailable", 404, "没能重新生成，请稍后再试。", "command"],
    ["skill_selection_unavailable", 422, "没能重新生成，请稍后再试。", "skills"],
    ["assistance_unavailable", 422, "写作助手当前不可用。你仍可以直接写作。", "command"],
  ])("shows the earlier version again after the refusal %s (%i), with its sentence", async (code, status, sentence,
    cause) => {
    const server = fakeServer();
    const causes: string[] = [];
    const record = await settled(server);
    record.hooks.onRefused = async (_, given) => { causes.push(given); };
    command(server, () => json(refusal(code), status));

    regenerate(record);
    await until(() => !record.view().sending);

    expect({ view: record.view(), turn: turnOf(record.module.snapshot().reference), stored: stored(record.storage),
      replaced: replacedOf(record), causes, unexpected: server.unexpected }).toEqual({
      view: { runId: RUN, conversationId: CONVERSATION, run: "completed", status: sentence, sending: false,
        opening: undefined },
      turn: { message: "Help.", runId: RUN, versions: undefined, versionOf: undefined },
      stored: STORED, replaced: undefined, causes: [cause], unexpected: [] });
  });

  it.each([
    ["a message", {}, "这段对话有了新的消息，已显示最新内容。你的消息已放回输入框。", 1],
    ["a 重新生成", { message: "", regenerate: true } as const, "这段对话有了新的消息，已显示最新内容。", 1],
  ])("reads the Conversation again when the Server refuses %s after a Run that has a following turn",
    async (_, fields, sentence, returns) => {
      const server = fakeServer();
      const record = await settled(server);
      const sent = command(server, () => json(refusal("run_has_following_turn"), 409));
      server.serve(OPEN(CONVERSATION), pathRead([{ runId: OTHER_RUN }]));
      server.serve(OTHER_RUN_READ, settledOther);
      let returned = 0;

      record.send({ ...fields, onReturned: () => { returned += 1; } });
      await until(() => record.view().runId === OTHER_RUN && record.view().run === "completed");

      expect({ view: record.view(), conversation: sent.body?.create_agent_run_input.conversation, returned,
        served: server.served.slice(-2), unexpected: server.unexpected }).toEqual({
        view: { runId: OTHER_RUN, conversationId: CONVERSATION, run: "completed", status: sentence, sending: false,
          opening: undefined },
        conversation: "regenerate" in fields ? { kind: "version", conversation_id: CONVERSATION, run_id: RUN }
          : { kind: "existing", conversation_id: CONVERSATION, after_run_id: RUN },
        returned: returns, served: [OPEN(CONVERSATION), OTHER_RUN_READ], unexpected: [] });
    });

  it("keeps the earlier record with the sentence of a failed open when the read after a 409 fails", async () => {
    const server = fakeServer();
    const record = await settled(server);
    command(server, () => json(refusal("run_has_following_turn"), 409));
    server.serve(OPEN(CONVERSATION), () => json(NOT_FOUND, 404));

    record.send();
    await until(() => server.served.includes(OPEN(CONVERSATION)) && record.module.snapshot().opening === undefined);

    expect({ view: record.view(), stored: stored(record.storage), unexpected: server.unexpected }).toEqual({
      view: { runId: RUN, conversationId: CONVERSATION, run: "completed", status: OPEN_FAILED, sending: false,
        opening: undefined }, stored: STORED, unexpected: [] });
  });

  it("reads the Conversation again and gives the message back when a late 409 comes to the module that opened "
    + "again", async () => {
    const server = fakeServer();
    const first = await settled(server);
    const held = server.hold(CREATE);
    server.serve(TREE, treeRead);
    server.serve(CHALLENGE, challenge);
    first.send();
    await until(() => held.state.asked);
    first.close();
    server.serve(activityOf(treeRead.snapshot.snapshot_id), "");
    const again = begin(server, { storage: first.storage });
    await until(() => again.view().status === "请求结果仍待确认。你可以重新加载页面，或开始新对话。");
    server.serve(OPEN(CONVERSATION), pathRead([{ runId: OTHER_RUN }]));
    server.serve(OTHER_RUN_READ, settledOther);

    held.give(refusal("run_has_following_turn"), 409);
    await until(() => again.view().runId === OTHER_RUN && again.view().run === "completed");

    expect({ view: again.view(), messagesBack: again.messagesBack, unexpected: server.unexpected }).toEqual({
      view: { runId: OTHER_RUN, conversationId: CONVERSATION, run: "completed",
        status: "这段对话有了新的消息，已显示最新内容。你的消息已放回输入框。", sending: false, opening: undefined },
      messagesBack: ["Next."], unexpected: [] });
  });

  it.each([
    ["a failure of the network", () => { throw new TypeError("Failed to fetch"); }, true],
    ["an answer 503", () => json({ schema_id: "storyos.problem.v1", code: "unavailable", message: "No." }, 503),
      false],
  ] as const)("searches the Run of a 重新生成 in the open page after %s, and shows the found version or the earlier "
    + "one", async (_, answer, found) => {
    const server = fakeServer();
    const record = await settled(server);
    command(server, answer);
    server.serve(activityOf(treeRead.snapshot.snapshot_id), () => response(found
      ? activity(record.module.snapshot().reference!.correlationId, NEW_RUN) : ""));
    if (found) server.serve(NEW_RUN_READ, DONE_NEW);
    else {
      server.serve(THROUGH(RUN), pathRead([{ runId: RUN }]));
      server.serve(RUN_READ, DONE);
    }

    regenerate(record);
    await until(() => record.view().runId === (found ? NEW_RUN : RUN) && record.view().run === "completed"
      && !record.view().sending && record.module.snapshot().opening === undefined);

    expect({ view: record.view(), turn: turnOf(record.module.snapshot().reference), replaced: replacedOf(record),
      unexpected: server.unexpected }).toEqual({
      view: { runId: found ? NEW_RUN : RUN, conversationId: CONVERSATION, run: "completed",
        status: found ? "" : "没能重新生成，请稍后再试。", sending: false, opening: undefined },
      turn: found ? { message: "Help.", runId: NEW_RUN, versions: [RUN, NEW_RUN], versionOf: RUN }
        : { message: "Earlier.", runId: RUN, versions: undefined, versionOf: undefined },
      replaced: undefined, unexpected: [] });
  });

  it.each([["finds", true], ["does not find", false]])(
    "shows the found version, or the earlier one with its sentence, when the search of a reload %s the Run of a "
    + "重新生成", async (_, found) => {
      const server = fakeServer();
      const lost: RequestReference = { ...SEARCH, conversationId: CONVERSATION, history: [], versions: [RUN],
        versionOf: RUN };
      server.serve(SEARCH_READ, found ? activity(lost.correlationId, NEW_RUN) : "");
      if (found) server.serve(NEW_RUN_READ, DONE_NEW);
      else {
        server.serve(THROUGH(RUN), pathRead([{ runId: RUN }]));
        server.serve(RUN_READ, DONE);
      }

      const record = begin(server, { record: lost });
      const atStart = replacedOf(record);
      await until(() => record.view().run === "completed" && record.module.snapshot().opening === undefined);

      expect({ atStart, view: record.view(), turn: turnOf(record.module.snapshot().reference),
        replaced: replacedOf(record), unexpected: server.unexpected }).toEqual({
        atStart: [RUN],
        view: { runId: found ? NEW_RUN : RUN, conversationId: CONVERSATION, run: "completed",
          status: found ? "" : "没能重新生成，请稍后再试。", sending: false, opening: undefined },
        turn: found ? { message: "Help.", runId: NEW_RUN, versions: [RUN, NEW_RUN], versionOf: RUN }
          : { message: "Earlier.", runId: RUN, versions: undefined, versionOf: undefined },
        replaced: undefined, unexpected: [] });
    });

  it.each([
    ["finds no Run", () => response("")],
    ["stopped on 404", () => json({ schema_id: "storyos.problem.v1", code: "refused", message: "No." }, 404)],
  ] as const)("shows the earlier version with its exits at once when the search of a 重新生成 %s, and keeps it with "
    + "the sentence when the read of its path fails", async (_, search) => {
    const server = fakeServer();
    const lost: RequestReference = { ...SEARCH, conversationId: CONVERSATION, history: [], versions: [RUN],
      versionOf: RUN };
    server.serve(SEARCH_READ, search);
    const path = server.hold(THROUGH(RUN));
    server.serve(RUN_READ, DONE);

    const record = begin(server, { record: lost });
    await until(() => path.state.asked);
    const { exitsLocked, regenerable } = record.module.snapshot();
    const duringRead = { turn: turnOf(record.module.snapshot().reference), exitsLocked, regenerable,
      replaced: replacedOf(record) };
    path.give({ schema_id: "storyos.problem.v1", code: "unavailable", message: "No." }, 503);
    await until(() => record.view().run === "completed");
    const after = record.module.snapshot();

    expect({ duringRead, view: record.view(), turn: turnOf(after.reference), exitsLocked: after.exitsLocked,
      regenerable: after.regenerable, stored: turnOf(stored(record.storage) ?? undefined),
      unexpected: server.unexpected }).toEqual({
      duringRead: { turn: { message: "Help.", runId: RUN, versions: undefined, versionOf: undefined },
        exitsLocked: false, regenerable: false, replaced: undefined },
      view: { runId: RUN, conversationId: CONVERSATION, run: "completed", status: "没能重新生成，请稍后再试。",
        sending: false, opening: undefined },
      turn: { message: "Help.", runId: RUN, versions: undefined, versionOf: undefined }, exitsLocked: false,
      regenerable: true, stored: { message: "Help.", runId: RUN, versions: undefined, versionOf: undefined },
      unexpected: [] });
  });

  it("shows the earlier version in the open page when the search after the lost command of a 重新生成 stops on 404",
    async () => {
      const server = fakeServer();
      const record = await settled(server);
      command(server, () => { throw new TypeError("Failed to fetch"); });
      server.serve(activityOf(treeRead.snapshot.snapshot_id),
        () => json({ schema_id: "storyos.problem.v1", code: "refused", message: "No." }, 404));
      server.serve(THROUGH(RUN), pathRead([{ runId: RUN }]));
      server.serve(RUN_READ, DONE);

      regenerate(record);
      await until(() => !record.view().sending && record.module.snapshot().opening === undefined
        && record.view().run === "completed" && record.module.snapshot().reference?.versionOf === undefined);

      expect({ view: record.view(), turn: turnOf(record.module.snapshot().reference),
        regenerable: record.module.snapshot().regenerable, unexpected: server.unexpected }).toEqual({
        view: { runId: RUN, conversationId: CONVERSATION, run: "completed", status: "没能重新生成，请稍后再试。",
          sending: false, opening: undefined },
        turn: { message: "Earlier.", runId: RUN, versions: undefined, versionOf: undefined }, regenerable: true,
        unexpected: [] });
    });

  // The Server counts a Run that is queued, claimed, waiting, or paused as in work, and refuses a version of its turn
  // (`conversation_busy`). The follow counts a waiting Run with no result and a paused Run with a successor as settled.
  const SUCCESSOR = { kind: "present", recovery_id: id("120"), disposition: "dispatched",
    predecessor_model_attempt_id: id("121"), model_invocation_id: id("122"), predecessor_fenced: true,
    allowance_consumed: true, predecessor_usage_kind: "reported", predecessor_reservation_released: true,
    successor_settles_predecessor: false, supplies_tool_call: false, advances_predecessor_continuation: false,
    reuses_changed_context: false };
  it.each([["queued", runRead("queued")], ["claimed", runRead("claimed")],
    ["waiting with no result", runRead("waiting")],
    ["paused with a successor", runRead("paused", { unknown_create_successor: SUCCESSOR })]] as const)(
    "offers no 重新生成 for a Run that is %s", async (name, run) => {
      const server = fakeServer();
      server.serve(RUN_READ, run);
      if (name === "queued" || name === "claimed") server.watched();
      const record = begin(server, { record: STORED });
      await until(() => server.served.includes(RUN_READ) && record.view().run === run.status);
      await quiet();

      // The panel shows `resultText` of the Run: the sentence of the stopped request for a Run that has no result.
      const shown = record.module.snapshot().run;
      expect({ regenerable: record.module.snapshot().regenerable,
        result: shown === undefined ? undefined : resultText(shown), unexpected: server.unexpected }).toEqual({
        regenerable: false, result: name === "queued" || name === "claimed" ? undefined : NO_RESULT_SENTENCE,
        unexpected: [] });
    });

  // The earlier version of a 重新生成 with no Run has the time of its own message, in the page and in the stored record.
  // A record of the version with no such time (stored before #2417) gives the earlier version no time.
  const EARLIER_TIME = "2026-12-18T09:00:00.000Z";
  it.each(["in the open page", "after a reload", "after a reload of a record with no earlier time",
    "after a reload of a record whose earlier time is not a time"] as const)(
    "gives the earlier version of a 重新生成 with no Run the time of its own message, %s", async (where) => {
      const server = fakeServer();
      const failedPath = () => json({ schema_id: "storyos.problem.v1", code: "project_store_unavailable",
        message: "No." }, 503);
      let record: Handle;
      if (where === "in the open page") {
        record = await settled(server, { ...STORED, sentAt: EARLIER_TIME });
        command(server, () => { throw new TypeError("Failed to fetch"); });
        server.serve(activityOf(treeRead.snapshot.snapshot_id), "");
        server.serve(THROUGH(RUN), failedPath);
        server.serve(RUN_READ, DONE);
        regenerate(record);
        await until(() => !record.view().sending && record.module.snapshot().reference?.versionOf === undefined
          && record.module.snapshot().opening === undefined && record.view().run === "completed");
      } else {
        server.serve(SEARCH_READ, "");
        server.serve(THROUGH(RUN), failedPath);
        server.serve(RUN_READ, DONE);
        record = begin(server, { record: { ...SEARCH, conversationId: CONVERSATION, history: [], versions: [RUN],
          versionOf: RUN, sentAt: new Date().toISOString(),
          ...where === "after a reload" ? { earlierSentAt: EARLIER_TIME }
            : where === "after a reload of a record with no earlier time" ? {} : { earlierSentAt: "not a time" } } });
        await until(() => record.view().run === "completed" && record.module.snapshot().opening === undefined);
      }

      const time = where === "in the open page" || where === "after a reload" ? EARLIER_TIME : undefined;
      expect({ shown: record.module.snapshot().reference?.sentAt, stored: stored(record.storage)?.sentAt,
        status: record.view().status, unexpected: server.unexpected }).toEqual({ shown: time, stored: time,
        status: "没能重新生成，请稍后再试。", unexpected: [] });
    });

  it("shows the path through another version with the turns after it, and follows the Run of its last turn",
    async () => {
      const server = fakeServer();
      const record = await settled(server, { ...STORED, versions: [RUN, OTHER_RUN] });
      server.serve(THROUGH(OTHER_RUN), pathRead([{ runId: OTHER_RUN, versions: [RUN, OTHER_RUN] }, { runId: LATER }]));
      server.serve(LATER_READ, { ...DONE, run_id: LATER });

      record.module.showVersion(OTHER_RUN);
      const atClick = { opening: record.module.snapshot().opening, shown: turnOf(record.module.snapshot().reference) };
      await until(() => record.view().runId === LATER && record.view().run === "completed");
      const reference = record.module.snapshot().reference;

      expect({ atClick, turn: turnOf(reference), earlier: reference?.history?.map((exchange) => [exchange.runId,
        exchange.versions]), stored: turnOf(stored(record.storage) ?? undefined),
      unexpected: server.unexpected }).toEqual({
        atClick: { opening: { conversationId: CONVERSATION, through: OTHER_RUN },
          shown: { message: "Help.", runId: RUN, versions: [RUN, OTHER_RUN], versionOf: undefined } },
        turn: { message: "Turn 1.", runId: LATER, versions: undefined, versionOf: undefined },
        earlier: [[OTHER_RUN, [RUN, OTHER_RUN]]],
        stored: { message: "Turn 1.", runId: LATER, versions: undefined, versionOf: undefined },
        unexpected: [] });
    });

  it("shows a truncated path through another version that does not have the row of that version", async () => {
    const server = fakeServer();
    const record = await settled(server, { ...STORED, versions: [RUN, OTHER_RUN] });
    server.serve(THROUGH(OTHER_RUN), pathRead([{ runId: LATER }], "truncated"));
    server.serve(LATER_READ, { ...DONE, run_id: LATER });

    record.module.showVersion(OTHER_RUN);
    await until(() => record.view().runId === LATER && record.view().run === "completed");

    expect({ view: record.view(), unexpected: server.unexpected }).toEqual({
      view: { runId: LATER, conversationId: CONVERSATION, run: "completed", status: "", sending: false,
        opening: undefined }, unexpected: [] });
  });

  it("keeps the shown version and shows its sentence when the read of another version fails", async () => {
    const server = fakeServer();
    const record = await settled(server, { ...STORED, versions: [RUN, OTHER_RUN] });
    server.serve(THROUGH(OTHER_RUN), () => json(NOT_FOUND, 404));

    record.module.showVersion(OTHER_RUN);
    await until(() => record.module.snapshot().opening === undefined);

    expect({ view: record.view(), stored: stored(record.storage), unexpected: server.unexpected }).toEqual({
      view: { runId: RUN, conversationId: CONVERSATION, run: "completed", status: "无法切换到这个版本，请稍后再试。",
        sending: false, opening: undefined },
      stored: { ...STORED, versions: [RUN, OTHER_RUN] }, unexpected: [] });
  });

  it("shows the version of the last press when the read of an earlier press answers later", async () => {
    const server = fakeServer();
    const record = await settled(server, { ...STORED, versions: [RUN, OTHER_RUN, NEW_RUN] });
    const first = server.hold(THROUGH(OTHER_RUN));
    server.serve(THROUGH(NEW_RUN), pathRead([{ runId: NEW_RUN, versions: [RUN, OTHER_RUN, NEW_RUN] }]));
    server.serve(NEW_RUN_READ, DONE_NEW);

    record.module.showVersion(OTHER_RUN);
    await until(() => first.state.asked);
    record.module.showVersion(NEW_RUN);
    await until(() => record.view().runId === NEW_RUN && record.view().run === "completed");
    first.give(pathRead([{ runId: OTHER_RUN, versions: [RUN, OTHER_RUN, NEW_RUN] }]));
    await until(() => first.state.answered);
    await quiet();

    expect({ view: record.view(), unexpected: server.unexpected }).toEqual({
      view: { runId: NEW_RUN, conversationId: CONVERSATION, run: "completed", status: "", sending: false,
        opening: undefined }, unexpected: [] });
  });
});

// A branch of a Conversation (ADR 0140): the view before its first message is a record of its own, whose Run is the
// branch point, and the first message sends the selection of a branch.
describe("a branch of a Conversation", () => {
  const ORIGIN = id("203");
  const BRANCH = id("204");
  // The Run IDs in the order of their admission: the original and a later version of its turn, the earlier turn of
  // `CONVERSATION`, its last turn `RUN`, then the Runs of the branch.
  const [ORIGIN_RUN, ORIGIN_VERSION, PRIOR] = [id("097"), id("098"), id("100")];
  const ANSWER_ID = id("111");
  /** A completed Run read of `runId` in `conversationId` with its final answer, as the Server gives it. */
  /** A completed Run with the answer `text`, which the Server copies into its answer result. */
  const answer = (runId: string, conversationId: string, text = "Done."): GetAgentRunResponse => ({ ...agentRun,
    project_scope: scope, run_id: runId, conversation_id: conversationId, status: "completed", decision: {
      kind: "advisory", decision_id: ANSWER_ID, selected: true, text, continuation: { kind: "absent" } },
    results: [{ kind: "answer", decision_id: ANSWER_ID, text }] });
  /** The answer of the Server when its store fails. */
  const UNAVAILABLE = () => json(problem("project_store_unavailable"), 503);
  /** A settled turn with an answer of `conversationId`. */
  const turnOf = (runId: string, conversationId: string, message: string): TranscriptExchange => ({
    requestId: runId, chapterId: CHAPTER, conversationId, runId, message, status: "completed",
    run: answer(runId, conversationId), result: "Done." });
  const EARLIER = turnOf(PRIOR, CONVERSATION, "Earlier.");
  const FROM_ORIGIN = turnOf(ORIGIN_RUN, ORIGIN, "Origin.");
  const SHOWN: RequestReference = { ...STORED, history: [EARLIER] };
  const STORED_BRANCH: RequestReference = { ...SHOWN, history: [FROM_ORIGIN, EARLIER],
    branchedFrom: { conversationId: ORIGIN, runId: ORIGIN_RUN } };
  const read = (runId: string) => `GET ${P}/agent-runs/${runId}`;
  // A record with no key and no Snapshot, as a branch view has.
  const { idempotencyKey: _key, snapshotId: _snapshot, ...KEYLESS } = { ...SHOWN, correlationId: id("402") };
  const { runId: _run, ...RUNLESS } = KEYLESS;
  /** The facts of a record that the panel shows: its identity, its Run, its point, and the Runs of its earlier turns. */
  const shape = (reference: RequestReference | null | undefined) => reference == null ? undefined : {
    newIdentity: reference.correlationId !== STORED.correlationId, key: reference.idempotencyKey,
    snapshot: reference.snapshotId, runId: reference.runId, conversationId: reference.conversationId,
    choice: reference.conversationChoice, branchedFrom: reference.branchedFrom, shownRun: reference.shownRun?.run_id,
    turns: (reference.history ?? []).map((exchange) => `${exchange.runId}@${exchange.conversationId}`) };
  const viewAt = (runId: string, conversationId: string, turns: string[]) => ({ newIdentity: true, key: undefined,
    snapshot: undefined, runId, conversationId, choice: "branch", branchedFrom: { conversationId, runId },
    shownRun: runId, turns });
  /** What the author can do in the view: leave it and send from it. */
  const exits = (record: Handle) => ({ exitsLocked: record.module.snapshot().exitsLocked,
    unresolved: record.module.snapshot().unresolved, branchOpen: record.module.snapshot().branchOpen });
  const OPEN_EXITS = { exitsLocked: false, unresolved: false, branchOpen: true };
  const problem = (code: string) => ({ schema_id: "storyos.problem.v1", code, message: "No." });
  // The Server gives the new Conversation and the new Run of the branch, whose Run ID comes after the branch point.
  const branchAdmitted = { ...admitted, conversation_id: BRANCH, operation_ref: { kind: "agent_run", run_id: NEW_RUN },
    effect: { ...admitted.effect, run_id: NEW_RUN, conversation_id: BRANCH } };
  /** Serves the steps of a command up to `reply`, and gives the body of the command. */
  function command(server: Server, reply: Answer) {
    server.serve(TREE, treeRead);
    server.serve(CHALLENGE, challenge);
    const sent: { input?: Record<string, unknown> } = {};
    server.serve(CREATE, (init: RequestInit | undefined) => {
      sent.input = (JSON.parse(String(init?.body)) as { create_agent_run_input: Record<string, unknown> })
        .create_agent_run_input;
      return reply(init);
    });
    return sent;
  }
  async function settled(server: Server, record: RequestReference = SHOWN) {
    server.serve(RUN_READ, answer(RUN, record.conversationId ?? CONVERSATION));
    const handle = begin(server, { record });
    await until(() => handle.view().run === "completed");
    return handle;
  }

  // The three places of the answer. The view shows the turn of the branch point at once from the data of the page, has
  // its result from the click, and sends no request. A reload reads the Run of the branch point, and the exits stay open
  // while that read waits and after it fails.
  it.each<[string, RequestReference, string, string, string[]]>([
    ["the last turn of the shown path", SHOWN, RUN, CONVERSATION, [`${PRIOR}@${CONVERSATION}`]],
    ["an earlier turn", SHOWN, PRIOR, CONVERSATION, []],
    ["a turn that a stored branch has from its original", STORED_BRANCH, ORIGIN_RUN, ORIGIN, []],
  ])("shows the branch view at %s with no request, and its exits stay open while a reload reads its Run", async (_,
    start, runId, conversationId, turns) => {
    const server = fakeServer();
    const record = await settled(server, start);
    const before = server.served.length;

    record.module.branch(runId);
    await quiet();
    const click = { shown: shape(record.module.snapshot().reference), stored: shape(stored(record.storage)),
      requests: server.served.slice(before), exits: exits(record) };
    record.close();
    const reading = server.hold(read(runId));
    const reloaded = begin(server, { storage: record.storage });
    await until(() => reading.state.asked);
    const waiting = exits(reloaded);
    reading.give(NOT_FOUND, 404);
    await until(() => reading.state.answered);
    await quiet();

    expect({ click, waiting, failed: { ...exits(reloaded), shown: shape(reloaded.module.snapshot().reference) },
      unexpected: server.unexpected }).toEqual({
      click: { shown: viewAt(runId, conversationId, turns), stored: viewAt(runId, conversationId, turns),
        requests: [], exits: OPEN_EXITS },
      waiting: OPEN_EXITS, failed: { ...OPEN_EXITS, shown: viewAt(runId, conversationId, turns) }, unexpected: [] });
  });

  // The record gives one Run of the current turn: the Run of the page, then each Run read of the module, which also
  // replaces the stored one.
  it("shows the Run of the page in the view, and the read of a reload replaces it", async () => {
    const server = fakeServer();
    const record = await settled(server);
    record.module.branch(PRIOR);
    const atClick = record.module.snapshot().run;
    record.close();
    const again = answer(PRIOR, CONVERSATION, "Read.");
    server.serve(read(PRIOR), again);
    const reloaded = begin(server, { storage: record.storage });
    await until(() => JSON.stringify(reloaded.module.snapshot().run?.results) === JSON.stringify(again.results));

    // The storage keeps the whole Run, as it keeps the Runs of the history turns.
    expect({ atClick, shown: reloaded.module.snapshot().run, stored: stored(reloaded.storage)?.shownRun,
      unexpected: server.unexpected }).toEqual({ atClick: EARLIER.run, shown: again, stored: again, unexpected: [] });
  });

  it("sends the first message of a view at an earlier turn as a branch at it, with no read of its Run", async () => {
    const server = fakeServer();
    const record = await settled(server);
    record.module.branch(PRIOR);
    const sent = command(server, () => json(branchAdmitted, 202));
    server.serve(NEW_RUN_READ, answer(NEW_RUN, BRANCH));
    const before = server.served.length;

    const started = record.send();
    await until(() => record.view().runId === NEW_RUN && record.view().run === "completed");

    expect({ started, conversation: sent.input?.conversation, message: sent.input?.author_message,
      requests: server.served.slice(before), shown: shape(record.module.snapshot().reference),
      unexpected: server.unexpected }).toEqual({
      started: true, conversation: { kind: "branch", run_id: PRIOR }, message: { text: "Next." },
      requests: [TREE, CHALLENGE, CREATE, NEW_RUN_READ],
      shown: { newIdentity: true, key: expect.stringMatching(/^[0-9a-f-]{36}$/), snapshot: treeRead.snapshot.snapshot_id,
        runId: NEW_RUN, conversationId: BRANCH, choice: undefined, shownRun: undefined,
        branchedFrom: { conversationId: CONVERSATION, runId: PRIOR }, turns: [`${PRIOR}@${CONVERSATION}`] },
      unexpected: [] });
  });

  // After the admission, the record is the branch, and a reload follows the stored Run of the branch.
  it("follows the branch after a reload when the first message of a view was admitted", async () => {
    const server = fakeServer();
    const record = await settled(server);
    record.module.branch(PRIOR);
    command(server, () => json(branchAdmitted, 202));
    server.serve(NEW_RUN_READ, answer(NEW_RUN, BRANCH, "Branch."));
    record.send();
    await until(() => record.view().runId === NEW_RUN && record.view().run === "completed");
    const admittedRecord = shape(record.module.snapshot().reference);
    record.close();
    server.serve(NEW_RUN_READ, answer(NEW_RUN, BRANCH, "Branch."));
    const before = server.served.length;

    const reloaded = begin(server, { storage: record.storage });
    await until(() => reloaded.view().run === "completed");

    expect({ shown: shape(reloaded.module.snapshot().reference), run: reloaded.module.snapshot().run?.run_id,
      requests: server.served.slice(before), unexpected: server.unexpected }).toEqual({
      shown: admittedRecord, run: NEW_RUN, requests: [NEW_RUN_READ], unexpected: [] });
  });

  // The Run of the view is the Run of the page, so a second press on its turn starts the view again.
  it("starts the branch view again at a second press on the turn of a view at an earlier turn", async () => {
    const server = fakeServer();
    const record = await settled(server);
    record.module.branch(PRIOR);
    const first = record.module.snapshot().reference!;
    const before = server.served.length;

    record.module.branch(PRIOR);

    expect({ newIdentity: record.module.snapshot().reference?.correlationId !== first.correlationId,
      shown: shape(record.module.snapshot().reference), requests: server.served.slice(before),
      unexpected: server.unexpected }).toEqual({ newIdentity: true, shown: viewAt(PRIOR, CONVERSATION, []),
      requests: [], unexpected: [] });
  });

  it("sends a 重新生成 of the first own turn of a branch as a version in the branch", async () => {
    const server = fakeServer();
    const record = await settled(server);
    record.module.branch(RUN);
    command(server, () => json(branchAdmitted, 202));
    server.serve(NEW_RUN_READ, answer(NEW_RUN, BRANCH));
    record.send();
    await until(() => record.view().runId === NEW_RUN && record.view().run === "completed");
    const LATEST = id("106");
    const again = command(server, () => json({ ...branchAdmitted, operation_ref: { kind: "agent_run", run_id: LATEST },
      effect: { ...branchAdmitted.effect, run_id: LATEST } }, 202));
    server.serve(read(LATEST), answer(LATEST, BRANCH));

    record.send({ message: "", regenerate: true });
    await until(() => record.view().runId === LATEST && record.view().run === "completed");

    expect({ conversation: again.input?.conversation, versions: record.module.snapshot().reference?.versions,
      unexpected: server.unexpected }).toEqual({
      conversation: { kind: "version", conversation_id: BRANCH, run_id: NEW_RUN }, versions: [NEW_RUN, LATEST],
      unexpected: [] });
  });

  it("shows no other version of a turn that a branch has from its original", async () => {
    const server = fakeServer();
    const record = await settled(server, { ...STORED_BRANCH, conversationId: BRANCH,
      history: [{ ...FROM_ORIGIN, versions: [ORIGIN_RUN, ORIGIN_VERSION] }, { ...EARLIER, conversationId: BRANCH }] });
    const before = server.served.length;

    record.module.showVersion(ORIGIN_VERSION);
    await quiet();

    expect({ opening: record.module.snapshot().opening, requests: server.served.slice(before),
      unexpected: server.unexpected }).toEqual({ opening: undefined, requests: [], unexpected: [] });
  });

  // A branch view has no key and no Snapshot, and its Run is its branch point and no earlier turn. Each row has a shown
  // Run of the stored form, so only its own fault refuses it.
  it.each<[string, RequestReference]>([
    ["whose Run is not its branch point", { ...KEYLESS, conversationChoice: "branch",
      branchedFrom: { conversationId: CONVERSATION, runId: PRIOR }, shownRun: answer(RUN, CONVERSATION) }],
    ["with no branch point", { ...KEYLESS, conversationChoice: "branch", shownRun: answer(RUN, CONVERSATION) }],
    ["with no Run and no branch point", { ...RUNLESS, conversationChoice: "branch" }],
    ["with a key and a Snapshot", { ...SHOWN, conversationChoice: "branch",
      branchedFrom: { conversationId: CONVERSATION, runId: RUN }, shownRun: answer(RUN, CONVERSATION) }],
    ["whose branch point is also an earlier turn", { ...KEYLESS, conversationChoice: "branch",
      branchedFrom: { conversationId: CONVERSATION, runId: RUN }, shownRun: answer(RUN, CONVERSATION),
      history: [EARLIER, turnOf(RUN, CONVERSATION, "Again.")] }],
    ["with no shown Run", { ...KEYLESS, conversationChoice: "branch",
      branchedFrom: { conversationId: CONVERSATION, runId: RUN } }],
    ["whose shown Run is another Run", { ...KEYLESS, conversationChoice: "branch",
      branchedFrom: { conversationId: CONVERSATION, runId: RUN }, shownRun: answer(PRIOR, CONVERSATION) }],
    ["whose shown Run is of another Conversation", { ...KEYLESS, conversationChoice: "branch",
      branchedFrom: { conversationId: CONVERSATION, runId: RUN }, shownRun: answer(RUN, OTHER) }],
    // The check covers the identity: each ID is there as text, and they agree. The form of the shown Run is not
    // checked, as for the Runs of the history turns.
    ["with no Conversation, and a shown Run with no Conversation", { ...(({ conversationId: _c, ...rest }) => rest)(
      KEYLESS), conversationChoice: "branch", branchedFrom: { conversationId: CONVERSATION, runId: RUN },
      shownRun: JSON.parse(JSON.stringify({ ...answer(RUN, CONVERSATION), conversation_id: undefined })) as RecordRun }],
    ["whose branch point is of another Conversation", { ...KEYLESS, conversationChoice: "branch",
      branchedFrom: { conversationId: OTHER, runId: RUN }, shownRun: answer(RUN, CONVERSATION) }],
    ["of another record with a shown Run", { ...SHOWN, shownRun: answer(RUN, CONVERSATION) }],
  ])("shows no record of a stored branch view %s", (_, bad) => {
    const server = fakeServer();
    const record = begin(server, { record: bad });

    expect({ shown: record.module.snapshot().reference, unexpected: server.unexpected })
      .toEqual({ shown: undefined, unexpected: [] });
  });

  it.each(["run_not_in_conversation", "run_not_completed", "invalid_chapter_join", "conversation_busy"])(
    "shows the branch view again with the message back after the refusal %s of the first message", async (code) => {
      const server = fakeServer();
      const record = await settled(server);
      record.module.branch(PRIOR);
      command(server, () => json(problem(code), 422));
      let returned = 0;

      record.send({ onReturned: () => { returned += 1; } });
      await until(() => !record.view().sending);

      expect({ shown: shape(record.module.snapshot().reference), stored: shape(stored(record.storage)),
        status: record.view().status, returned, exits: exits(record), unexpected: server.unexpected }).toEqual({
        shown: viewAt(PRIOR, CONVERSATION, []), stored: viewAt(PRIOR, CONVERSATION, []),
        status: REFUSED, returned: 1, exits: OPEN_EXITS, unexpected: [] });
    });

  // A reload of a view whose read of its Run failed: the refusal of the first message shows its own sentence.
  it.each([["404", 404], ["503", 503]])(
    "shows the refusal sentence of the first message of a view after its Run read failed with %s", async (_, code) => {
      const server = fakeServer();
      const record = await settled(server);
      record.module.branch(PRIOR);
      record.close();
      server.serve(read(PRIOR), () => code === 404 ? json(NOT_FOUND, 404) : UNAVAILABLE());
      const reloaded = begin(server, { storage: record.storage });
      await until(() => reloaded.view().status !== "");
      const failed = reloaded.view().status;
      command(server, () => json(problem("run_not_completed"), 422));

      reloaded.send();
      await until(() => !reloaded.view().sending);

      expect({ failed: failed === REFUSED, status: reloaded.view().status,
        shown: shape(reloaded.module.snapshot().reference), unexpected: server.unexpected }).toEqual({
        failed: false, status: REFUSED, shown: viewAt(PRIOR, CONVERSATION, []), unexpected: [] });
    });

  // A failure of the send before its command shows its own sentence too.
  it.each([["the tree read", TREE], ["the Challenge", CHALLENGE]])(
    "shows the sentence of a failed send of the first message of a view after its Run read failed, at %s",
    async (_, failing) => {
      const server = fakeServer();
      const record = await settled(server);
      record.module.branch(PRIOR);
      record.close();
      server.serve(read(PRIOR), () => json(NOT_FOUND, 404));
      const reloaded = begin(server, { storage: record.storage });
      await until(() => reloaded.view().status !== "");
      const failed = reloaded.view().status;
      // The tree read and the Challenge go at the same time.
      if (failing === CHALLENGE) server.serve(TREE, treeRead);
      else server.serve(CHALLENGE, challenge);
      server.serve(failing, UNAVAILABLE);

      reloaded.send();
      await until(() => !reloaded.view().sending);

      expect({ failed: failed === SEND_FAILED, status: reloaded.view().status, unexpected: server.unexpected })
        .toEqual({ failed: false, status: SEND_FAILED, unexpected: [] });
    });

  // A read that started before the command fails during the send: the sentence of the send shows.
  it.each([["a refusal", "refused"], ["a failed Challenge", "failed"]] as const)(
    "shows the sentence of the first message of a view when its Run read fails during the send, with %s",
    async (_, end) => {
      const server = fakeServer();
      const record = await settled(server);
      record.module.branch(PRIOR);
      record.close();
      const reading = server.hold(read(PRIOR));
      const reloaded = begin(server, { storage: record.storage });
      await until(() => reading.state.asked);
      server.serve(TREE, treeRead);
      const waiting = server.hold(CHALLENGE);
      if (end === "refused") server.serve(CREATE, () => json(problem("run_not_completed"), 422));

      reloaded.send();
      await until(() => waiting.state.asked);
      reading.give(NOT_FOUND, 404);
      await until(() => server.served.includes(read(PRIOR)));
      await quiet();
      if (end === "refused") waiting.give(challenge);
      else waiting.give(problem("project_store_unavailable"), 503);
      await until(() => !reloaded.view().sending);

      expect({ status: reloaded.view().status, unexpected: server.unexpected })
        .toEqual({ status: end === "refused" ? REFUSED : SEND_FAILED, unexpected: [] });
    });

  // A stored view loads with a Conversation in the address of the page. The author chooses another record while the
  // read of the branch point waits: that record stays when the read ends.
  const ADDRESSED = id("205");
  it.each(["a branch at an earlier turn", "an open of another Conversation", "新对话"] as const)(
    "keeps the record that the author chose before the open of the address, after %s", async (choice) => {
      const server = fakeServer();
      const record = await settled(server, SHOWN);
      record.module.branch(RUN);
      record.close();
      const reading = server.hold(read(RUN));
      const reloaded = begin(server, { storage: record.storage });
      reloaded.module.openAddressed(ADDRESSED);
      await until(() => reading.state.asked);
      if (choice === "a branch at an earlier turn") reloaded.module.branch(PRIOR);
      else if (choice === "新对话") reloaded.module.newConversation();
      else {
        server.serve(OPEN(OTHER), conversationRead(OTHER, OTHER_RUN));
        server.serve(OTHER_RUN_READ, otherRun);
        reloaded.module.select(OTHER);
        await until(() => reloaded.view().conversationId === OTHER && reloaded.view().opening === undefined);
      }
      const chosen = shape(reloaded.module.snapshot().reference);

      reading.give(answer(RUN, CONVERSATION));
      await until(() => server.served.includes(read(RUN)));
      await quiet();

      expect({ shown: shape(reloaded.module.snapshot().reference), unexpected: server.unexpected })
        .toEqual({ shown: chosen, unexpected: [] });
    });

  // A send of the author, also a message that waits for the save, is a choice of the author too: the read of the branch
  // point ends during its wait or after it, and the address does not open.
  it.each(["a send that the Server admits", "a send whose Challenge fails", "a message that waits for the save"] as const)(
    "opens no address after %s of the first message of a stored view before its Run read ended", async (order) => {
      const server = fakeServer();
      const record = await settled(server);
      record.module.branch(PRIOR);
      record.close();
      const reading = server.hold(read(PRIOR));
      const reloaded = begin(server, { storage: record.storage });
      reloaded.module.openAddressed(ADDRESSED);
      await until(() => reading.state.asked);
      server.serve(TREE, treeRead);
      const waiting = server.hold(CHALLENGE);
      if (order === "a send that the Server admits") {
        server.serve(CREATE, () => json(branchAdmitted, 202));
        server.serve(NEW_RUN_READ, answer(NEW_RUN, BRANCH));
      }
      const view = shape(reloaded.module.snapshot().reference);

      if (order === "a message that waits for the save") reloaded.hold();
      else reloaded.send();
      if (order !== "a send whose Challenge fails") {
        if (order === "a send that the Server admits") await until(() => waiting.state.asked);
        reading.give(answer(PRIOR, CONVERSATION));
        await until(() => server.served.includes(read(PRIOR)));
        await quiet();
        if (order === "a send that the Server admits") {
          waiting.give(challenge);
          await until(() => reloaded.view().runId === NEW_RUN && reloaded.view().run === "completed");
        }
      } else {
        await until(() => waiting.state.asked);
        waiting.give(problem("project_store_unavailable"), 503);
        await until(() => !reloaded.view().sending);
        reading.give(answer(PRIOR, CONVERSATION));
        await until(() => server.served.includes(read(PRIOR)));
        await quiet();
      }

      const now = reloaded.module.snapshot();
      expect({ runId: now.reference?.runId, view: shape(now.reference) === undefined ? undefined
        : JSON.stringify(shape(now.reference)) === JSON.stringify(view), held: now.shownSend !== undefined,
      status: reloaded.view().status, unexpected: server.unexpected }).toEqual(
        order === "a send that the Server admits"
          ? { runId: NEW_RUN, view: false, held: false, status: "", unexpected: [] }
          : order === "a send whose Challenge fails"
            ? { runId: PRIOR, view: true, held: false, status: SEND_FAILED, unexpected: [] }
            : { runId: PRIOR, view: true, held: true, status: "", unexpected: [] });
    });

  // The read of the branch point after a reload answers while the first message waits for its Challenge.
  it.each([["refused", 422], ["admitted", 202]])(
    "keeps the newest Run of the branch point that the page read when the first message is %s", async (_, code) => {
      const server = fakeServer();
      const record = await settled(server);
      record.module.branch(PRIOR);
      record.close();
      const reading = server.hold(read(PRIOR));
      const reloaded = begin(server, { storage: record.storage });
      await until(() => reading.state.asked);
      server.serve(TREE, treeRead);
      const waiting = server.hold(CHALLENGE);
      server.serve(CREATE, () => code === 422 ? json(problem("run_not_completed"), 422) : json(branchAdmitted, 202));
      if (code === 202) server.serve(NEW_RUN_READ, answer(NEW_RUN, BRANCH));
      const newer = answer(PRIOR, CONVERSATION, "Newer.");

      reloaded.send();
      await until(() => waiting.state.asked);
      reading.give(newer);
      await until(() => JSON.stringify(reloaded.module.snapshot().run?.results) === JSON.stringify(newer.results));
      waiting.give(challenge);
      await until(() => !reloaded.view().sending && (code === 422 || reloaded.view().runId === NEW_RUN));

      const saved = stored(reloaded.storage);
      expect({ shown: code === 422 ? saved?.shownRun : saved?.history?.find((turn) => turn.runId === PRIOR)?.run,
        unexpected: server.unexpected }).toEqual({ shown: newer, unexpected: [] });
    });

  it("gives the message back when a late refusal of the first message comes to the module that opened again",
    async () => {
      const server = fakeServer();
      const first = await settled(server);
      first.module.branch(RUN);
      const held = server.hold(CREATE);
      server.serve(TREE, treeRead);
      server.serve(CHALLENGE, challenge);
      first.send();
      await until(() => held.state.asked);
      first.close();
      server.serve(activityOf(treeRead.snapshot.snapshot_id), "");
      const again = begin(server, { storage: first.storage });
      await until(() => again.view().status === "请求结果仍待确认。你可以重新加载页面，或开始新对话。");

      held.give(problem("run_not_completed"), 422);
      await until(() => again.messagesBack.length === 1);

      expect({ shown: shape(again.module.snapshot().reference), status: again.view().status,
        messagesBack: again.messagesBack, unexpected: server.unexpected }).toEqual({
        shown: viewAt(RUN, CONVERSATION, [`${PRIOR}@${CONVERSATION}`]), status: REFUSED,
        messagesBack: ["Next."], unexpected: [] });
    });

  it("follows the branch that the search finds after a reload, when the first message had no answer", async () => {
    const server = fakeServer();
    const record = await settled(server);
    record.module.branch(RUN);
    command(server, () => json({}, 503));
    record.send();
    await until(() => !record.view().sending);
    const inPage = { status: record.view().status, exitsLocked: record.module.snapshot().exitsLocked,
      branchOpen: record.module.snapshot().branchOpen };
    record.close();
    server.serve(activityOf(treeRead.snapshot.snapshot_id), activity(stored(record.storage)!.correlationId, NEW_RUN));
    server.serve(NEW_RUN_READ, answer(NEW_RUN, BRANCH));
    const reloaded = begin(server, { storage: record.storage });
    await until(() => reloaded.view().run === "completed");

    expect({ inPage, view: reloaded.view(), branchedFrom: reloaded.module.snapshot().reference?.branchedFrom,
      unexpected: server.unexpected }).toEqual({
      inPage: { status: "无法确认请求结果，请稍后检查。", exitsLocked: true, branchOpen: false },
      view: { runId: NEW_RUN, conversationId: BRANCH, run: "completed", status: "", sending: false,
        opening: undefined },
      branchedFrom: { conversationId: CONVERSATION, runId: RUN }, unexpected: [] });
  });

  it("starts no branch from a first message whose search after a reload found no Run", async () => {
    const server = fakeServer();
    const record = await settled(server);
    record.module.branch(RUN);
    command(server, () => json({}, 503));
    record.send();
    await until(() => !record.view().sending);
    record.close();
    server.serve(activityOf(treeRead.snapshot.snapshot_id), activity(id("199"), NEW_RUN));
    const reloaded = begin(server, { storage: record.storage });
    await until(() => reloaded.view().status === "请求结果仍待确认。你可以重新加载页面，或开始新对话。");
    const pending = reloaded.module.snapshot().reference;

    reloaded.module.branch(PRIOR);

    expect({ same: reloaded.module.snapshot().reference === pending, message: pending?.message,
      branchOpen: reloaded.module.snapshot().branchOpen, exitsLocked: reloaded.module.snapshot().exitsLocked,
      unexpected: server.unexpected }).toEqual({ same: true, message: "Next.", branchOpen: false,
      exitsLocked: false, unexpected: [] });
  });

  it("starts no branch while a message waits for the save", async () => {
    const server = fakeServer();
    const record = await settled(server);
    record.hold();

    record.module.branch(PRIOR);

    expect({ shown: shape(record.module.snapshot().reference), branchOpen: record.module.snapshot().branchOpen,
      held: record.module.snapshot().shownSend?.message, unexpected: server.unexpected }).toEqual({
      shown: { ...shape(SHOWN), newIdentity: false }, branchOpen: false, held: "Next.", unexpected: [] });
  });

  // A run control of the Run of the record before the view, also one that the composer restores after a reload.
  it("gives a run control of a Run no mark of the branch view, also of the view at that Run", async () => {
    const server = fakeServer();
    const record = await settled(server);
    const control = record.module.runControl(RUN);
    const before = control.selected();

    record.module.branch(RUN);
    record.close();
    server.serve(RUN_READ, answer(RUN, CONVERSATION));
    const reloaded = begin(server, { storage: record.storage });
    await until(() => reloaded.view().run === "completed");

    expect({ before, after: control.selected(), restored: reloaded.module.runControl(RUN).selected(),
      shown: reloaded.module.runControl().selected(), unexpected: server.unexpected })
      .toEqual({ before: true, after: false, restored: false, shown: true, unexpected: [] });
  });

  it("starts no branch while a run control waits for its answer or holds a message", async () => {
    const server = fakeServer();
    const record = await settled(server);
    record.module.holdControl(true);
    const held = record.module.snapshot().branchOpen;

    record.module.branch(PRIOR);
    const shown = shape(record.module.snapshot().reference);
    record.module.holdControl(false);

    expect({ held, shown, after: record.module.snapshot().branchOpen, unexpected: server.unexpected }).toEqual({
      held: false, shown: { ...shape(SHOWN), newIdentity: false }, after: true, unexpected: [] });
  });

  it("gives a run control of a Run no mark after 新对话", async () => {
    const server = fakeServer();
    const record = await settled(server);
    const control = record.module.runControl(RUN);
    const before = control.selected();

    record.module.newConversation();

    expect({ before, after: control.selected(), now: record.module.runControl(RUN).selected(),
      unexpected: server.unexpected }).toEqual({ before: true, after: false, now: false, unexpected: [] });
  });

  it.each([
    // 新对话 leaves no record, as a reload with no record.
    ["新对话", (record: Handle) => record.module.newConversation(), { choice: undefined, branchedFrom: undefined }],
    ["the open of another Conversation", (record: Handle) => record.module.select(OTHER),
      { choice: undefined, branchedFrom: undefined }],
  ] as const)("leaves the branch view at %s, and nothing of it stays", async (name, leave, left) => {
    const server = fakeServer();
    const record = await settled(server);
    record.module.branch(PRIOR);
    if (name !== "新对话") {
      server.serve(OPEN(OTHER), conversationRead(OTHER, OTHER_RUN));
      server.serve(OTHER_RUN_READ, otherRun);
    }

    leave(record);
    await until(() => !record.module.snapshot().exitsLocked && record.module.snapshot().opening === undefined
      && (record.module.snapshot().reference === undefined || record.view().runId === OTHER_RUN));
    const facts = (reference: RequestReference | null | undefined) => ({ choice: reference?.conversationChoice,
      branchedFrom: reference?.branchedFrom, shownRun: reference?.shownRun });

    expect({ shown: facts(record.module.snapshot().reference), stored: facts(stored(record.storage)),
      unexpected: server.unexpected }).toEqual({ shown: { ...left, shownRun: undefined },
      stored: { ...left, shownRun: undefined }, unexpected: [] });
  });

  it("takes the point of a branch from the Conversation read, and each turn keeps the Conversation of its row",
    async () => {
      const server = fakeServer();
      const record = await settled(server);
      const opened = conversationRead(BRANCH, NEW_RUN);
      server.serve(OPEN(BRANCH), { ...opened, branched_from: { conversation_id: CONVERSATION, run_id: RUN },
        runs: [{ ...opened.runs[0], run_id: RUN, conversation_id: CONVERSATION },
          { ...opened.runs[0], run_id: NEW_RUN, conversation_id: BRANCH, author_message: "Mine." }] });
      server.serve(NEW_RUN_READ, answer(NEW_RUN, BRANCH));

      record.module.select(BRANCH);
      await until(() => record.view().runId === NEW_RUN && record.view().run === "completed");

      expect({ shown: shape(record.module.snapshot().reference), unexpected: server.unexpected }).toEqual({
        shown: { newIdentity: true, key: undefined, snapshot: undefined, runId: NEW_RUN, conversationId: BRANCH,
          choice: undefined, branchedFrom: { conversationId: CONVERSATION, runId: RUN }, shownRun: undefined,
          turns: [`${RUN}@${CONVERSATION}`] }, unexpected: [] });
    });
});
