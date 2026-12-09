import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";

import type { GetAgentRunResponse } from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import {
  createAssistantRequestRecord, resultText, type RequestReference, type RequestSnapshot, type SendInput,
} from "../../src/assistant-request-record.ts";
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
    reportError: (error) => reported.push(error) });
  if (start) module.start();
  // The number of the requests that went before the first `close()`.
  const closing = { served: undefined as number | undefined };
  const handle = {
    module, storage, timers, located, cleared, reported, hooks,
    closing,
    page: (event: "pagehide" | "pageshow") => events.dispatchEvent(new Event(event)),
    close: () => {
      closing.served ??= server.served.length;
      module.close();
    },
    /** What the panel shows: the Run and the Conversation of the record, the shown Run status, and the status. */
    view: () => {
      const { reference, run, status, sending, opening } = module.snapshot();
      return { runId: reference?.runId, conversationId: reference?.conversationId, run: run?.status, status, sending,
        opening: opening?.conversationId };
    },
    send: (fields: Partial<SendInput> = {}) => module.send({ message: "Next.", chapterId: CHAPTER, canSubmit: true,
      available: true, model: undefined, chosen: undefined, references: { references: [], labels: [], keys: [] },
      selected: undefined, onAdmitted: () => {}, onRecorded: undefined, ...fields }),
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

  it("shows the record of a send to the steps of the panel in the same step as its storage write", async () => {
    const server = fakeServer();
    const seen: { shown: string | undefined; stored: string | undefined }[] = [];
    const storage = fakeStorage();
    const record = await settled(server, storage, { onNewExchange: () => seen.push({
      shown: record.module.snapshot().reference?.message, stored: stored(storage)?.message }) });
    server.serve(TREE, treeRead);
    server.serve(CHALLENGE, challenge);
    const held = server.hold(CREATE);
    record.send();
    await until(() => held.state.asked);

    expect({ seen, unexpected: server.unexpected }).toEqual({ seen: [{ shown: "Next.", stored: "Next." }],
      unexpected: [] });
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
  const PENDING = "请求结果仍待确认。你可以再点“刷新”，或开始新对话。";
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
        conversation: { kind: "existing", conversation_id: CONVERSATION }, unexpected: [] });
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
  it.each([[401, "登录状态已过期，请刷新页面。"], [404, "请求结果暂不可读取，请稍后检查。"]])(
    "stores the Run ID of a late admission with no Run read after the search stopped on %s, and `刷新` reads the Run",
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
      // `刷新` starts the stopped follow again, and its read is the Run read of the Run ID (#2182). A reload reads the
      // stored Run, with no search.
      server.serve(NEW_RUN_READ, DONE_NEW);
      open.module.refresh();
      await until(() => open.view().run === "completed");
      await quiet();
      const refreshed = { view: facts(open), served: server.served.slice(before) };
      open.close();
      server.serve(NEW_RUN_READ, DONE_NEW);
      const reloaded = begin(server, { storage });
      await until(() => reloaded.view().run === "completed");

      expect({ answered, stored: stored(storage), refreshed, reloaded: server.served.slice(before),
        unexpected: server.unexpected }).toEqual({ answered: { view: { ...failed, runId: NEW_RUN }, served: [] },
        stored: { ...sent, runId: NEW_RUN, conversationId: CONVERSATION },
        refreshed: { view: { ...failed, runId: NEW_RUN, run: "completed", status: "", unresolved: false },
          served: [NEW_RUN_READ] }, reloaded: [NEW_RUN_READ, NEW_RUN_READ], unexpected: [] });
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
        conversation: { kind: "existing", conversation_id: CONVERSATION }, unexpected: [] });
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
    const UNREADABLE = "请求结果暂不可读取，请稍后检查。";
    const SESSION_EXPIRED = "登录状态已过期，请刷新页面。";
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

    // `刷新` starts the stopped follow again with a search (#2182). `pagehide` ends that search, and `pageshow` searches
    // again, as for each read of a follow. The same status stops it again with the same sentence.
    it.each(stops)("shows the record after a search that stopped on %s with the exits open, the sentence of the "
      + "status, and the send refused; `刷新` searches, and `pagehide` and `pageshow` search again", async (status) => {
      const server = fakeServer();
      const shown = await searched(server, () => json(problem("refused"), status));
      const view = exits(shown);
      const sent = shown.send();
      server.serve(SEARCH_READ, () => json(problem("refused"), status), () => json(problem("refused"), status));
      shown.module.refresh();
      shown.page("pagehide");
      shown.page("pageshow");
      await quiet();

      expect({ view, sent, after: exits(shown), served: server.served, unexpected: server.unexpected }).toEqual({
        view: STOPPED(status), sent: false, after: STOPPED(status), served: [SEARCH_READ, SEARCH_READ, SEARCH_READ],
        unexpected: [] });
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

    // The whole exit: a send with no answer, `刷新` with a search that finds nothing, `新对话`, and a second send.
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
      server.serve(activityOf(lost.snapshotId!), EMPTY);
      record.module.refresh();
      await until(() => record.view().status === NOT_FOUND_SENTENCE);
      const notFound = exits(record);
      record.module.newConversation();
      const again = await sendAgain(server, record);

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
    // The follow of the record applies again in its own state: `刷新` searches after an empty search, `刷新` starts a
    // stopped follow again with a search, which stops again (#2182), and the follow of a settled Run has ended.
    // `pageshow` sends no request for each (#2081). A reload reads again.
    const HIDDEN: [string, RequestReference, Answer | object | string, string[]][] = [
      ["an empty search", SEARCH, EMPTY, [SEARCH_READ]],
      ["a search that stopped on 404", SEARCH, () => json(problem("refused"), 404), [SEARCH_READ]],
      ["a settled Run", STORED, DONE, []],
    ];
    it.each(HIDDEN)("lets the follow of the record apply again after a failed selection while the page is hidden, "
      + "after %s", async (_, record, answer, refreshed) => {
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
      for (const request of refreshed) server.serve(request, answer);
      shown.module.refresh();
      await quiet();
      server.serve(first, answer);
      const reload = begin(server, { storage: shown.storage });
      await until(() => reload.module.snapshot().status !== "" || reload.view().run !== undefined);
      await quiet();

      expect({ hidden, pageshow, refreshed: server.served.slice(asked, -1), after: exits(shown), reload: exits(reload),
        unexpected: server.unexpected }).toEqual({ hidden: before, pageshow: [], refreshed, after: before, reload: before,
        unexpected: [] });
    });

    // A `刷新` while a selection opens: in a task before `pagehide` it sends no request, because the open took the mark
    // of the follow. After `pagehide` it waits for `pageshow` (run-watch.ts:241). The hidden failure gives the mark back to the
    // record, so `pageshow` then searches once. With no `刷新`, `pageshow` sends no request.
    it.each([["no `刷新`", false, false, []], ["a `刷新` before `pagehide`", true, false, []],
      ["a `刷新` after `pagehide`", false, true, [SEARCH_READ]]] as const)(
      "sends the requests of the table at `pageshow` after a selection that fails while the page is hidden, with %s",
      async (_, before, after, requests) => {
        const server = fakeServer();
        const shown = await searched(server);
        const opening = server.hold(OPEN(OTHER));
        shown.module.select(OTHER);
        await until(() => opening.state.asked);
        const asked = server.served.length;
        // The page gives `刷新` and `pagehide` in two tasks.
        if (before) shown.module.refresh();
        await quiet();
        shown.page("pagehide");
        if (after) shown.module.refresh();
        await quiet();
        const hidden = server.served.slice(asked);
        opening.give(NOT_FOUND, 404);
        await until(() => opening.state.answered);
        await quiet();
        if (after) server.serve(SEARCH_READ, EMPTY);
        shown.page("pageshow");
        await quiet();

        expect({ hidden, pageshow: server.served.slice(asked + hidden.length), status: exits(shown).status,
          unexpected: server.unexpected }).toEqual({ hidden: [], pageshow: requests, status: NOT_FOUND_SENTENCE,
          unexpected: [] });
      });

    // A `pagehide` that a subscriber sends in the notification of the empty result comes before the follow steps to
    // idle (run-watch.ts:170-172 steps in the `.then` of the read), so the follow goes to hidden (run-watch.ts:218), and
    // `pageshow` searches again. The page cannot give this order: only microtasks come between the notification and the
    // step to idle, and the browser sends `pagehide` in a task. The search closes the exits while it runs, and its
    // answer applies.
    it.each(["the first search", "the search of `刷新`"])(
      "searches at `pageshow` after a `pagehide` of a subscriber in the notification of the empty result of %s",
      async (search) => {
        const server = fakeServer();
        const first = server.hold(SEARCH_READ);
        const record = begin(server, { record: SEARCH });
        await until(() => first.state.asked);
        if (search !== "the first search") {
          first.give(EMPTY);
          await until(() => record.module.snapshot().status === NOT_FOUND_SENTENCE);
          await quiet();
        }
        const ended = search === "the first search" ? first : server.hold(SEARCH_READ);
        if (search !== "the first search") {
          record.module.refresh();
          await until(() => ended.state.asked);
        }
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

    // The exits close in the step that starts the search: its request starts before the subscribers get the state.
    it("closes the exits at `刷新` while its search runs, and shows the Run that the search finds", async () => {
      const server = fakeServer();
      const shown = await searched(server);
      const search = server.hold(SEARCH_READ);
      const seen: [boolean | undefined, boolean, string][] = [];
      shown.module.subscribe(() => seen.push([shown.module.snapshot().exitsLocked, search.state.asked,
        shown.module.snapshot().status]));
      shown.module.refresh();
      await quiet();
      const running = exits(shown);
      const refused = await refusals(server, shown);
      server.serve(RUN_READ, DONE);
      search.give(activity(SEARCH.correlationId, RUN));
      await until(() => shown.view().run === "completed");

      expect({ running, seen: seen[0], refused, view: exits(shown), unexpected: server.unexpected }).toEqual({
        // While the search runs, the sentence of point 2 does not show: its exit is refused.
        running: { ...SHOWN, status: "", exitsLocked: true }, seen: [true, true, ""], refused: REFUSALS,
        // The Run read gives the Conversation of the Run. The sentence of the refused selection stays.
        view: { message: "Help.", runId: RUN, conversationId: CONVERSATION, run: "completed", status: OPEN_FAILED,
          unresolved: false, sending: false, exitsLocked: false, stored: SEARCH.correlationId },
        unexpected: [] });
    });

    it("shows the record again with the exits open when the search of `刷新` finds nothing", async () => {
      const server = fakeServer();
      const shown = await searched(server);
      server.serve(SEARCH_READ, EMPTY);
      shown.module.refresh();
      await quiet();

      expect({ view: exits(shown), served: server.served, unexpected: server.unexpected }).toEqual({
        view: SHOWN, served: [SEARCH_READ, SEARCH_READ], unexpected: [] });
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

    // The follow keeps its read before the subscribers get the closed exits, so a `刷新` of a subscriber shares it.
    it("shares the search of `刷新` with a `刷新` of a subscriber at the close of the exits", async () => {
      const server = fakeServer();
      const shown = await searched(server);
      const search = server.hold(SEARCH_READ);
      let refreshed = false;
      shown.module.subscribe(() => {
        if (refreshed || !shown.module.snapshot().exitsLocked) return;
        refreshed = true;
        shown.module.refresh();
      });
      shown.module.refresh();
      await until(() => search.state.asked);
      await quiet();
      const running = { served: [...server.served], aborted: search.state.aborted };
      search.give(EMPTY);
      await quiet();

      expect({ running, view: exits(shown), unexpected: server.unexpected }).toEqual({
        running: { served: [SEARCH_READ, SEARCH_READ], aborted: false }, view: SHOWN, unexpected: [] });
    });

    // A not-found record has no search in progress, so a `刷新` of a subscriber at the empty result starts a new one.
    it("starts a new search at a `刷新` of a subscriber at the empty result, and applies its answer", async () => {
      const server = fakeServer();
      server.serve(SEARCH_READ, EMPTY, activity(SEARCH.correlationId, RUN));
      server.serve(RUN_READ, DONE);
      const record = begin(server, { record: SEARCH });
      let refreshed = false;
      record.module.subscribe(() => {
        if (refreshed || record.module.snapshot().status !== NOT_FOUND_SENTENCE) return;
        refreshed = true;
        record.module.refresh();
      });
      await until(() => record.view().run === "completed");
      await quiet();

      expect({ served: server.served, view: record.view(), unexpected: server.unexpected }).toEqual({
        served: [SEARCH_READ, SEARCH_READ, RUN_READ], view: { runId: RUN, conversationId: CONVERSATION,
          run: "completed", status: "", sending: false, opening: undefined }, unexpected: [] });
    });

    it("aborts the search of `刷新` when a subscriber ends the module at the close of the exits", async () => {
      const server = fakeServer();
      const shown = await searched(server);
      const search = server.hold(SEARCH_READ);
      shown.module.subscribe(() => { if (shown.module.snapshot().exitsLocked) shown.close(); });
      shown.module.refresh();
      await until(() => search.state.aborted);

      expect({ served: server.served, unexpected: server.unexpected }).toEqual({
        served: [SEARCH_READ, SEARCH_READ], unexpected: [] });
    });

    // `新对话` gives the state of a reload with no record, also after an earlier failed open.
    it("gives the state of a reload with no record at `新对话` after an earlier failed open", async () => {
      const server = fakeServer();
      const record = begin(server);
      server.serve(OPEN(OTHER), () => json(NOT_FOUND, 404));
      record.module.select(OTHER);
      await until(() => record.view().status === OPEN_FAILED);
      server.serve(TREE, treeRead);
      server.serve(CHALLENGE, challenge);
      server.serve(CREATE, () => { throw new TypeError("Failed to fetch"); });
      record.send();
      await until(() => !record.view().sending);
      await quiet();
      server.serve(activityOf(stored(record.storage)!.snapshotId!), EMPTY);
      record.module.refresh();
      await until(() => record.view().status === NOT_FOUND_SENTENCE);
      const failed = record.module.snapshot().openFailed;
      record.module.newConversation();
      const reload = begin(server, { storage: record.storage });
      await quiet();

      expect({ failed, left: record.module.snapshot(), unexpected: server.unexpected }).toEqual({
        failed: true, left: reload.module.snapshot(), unexpected: [] });
    });

    // The author left the record at the start of a selection, so a late answer of its send while the open runs changes
    // nothing in the memory and the storage. The open then ends as it does with no late answer. After an open that
    // fails while the page is hidden, the record stays with no Run ID: after an empty search, `刷新` searches and finds
    // the Run of a late admission; after a stopped search, `刷新` starts the follow again with a search (#2182).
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
        let refreshed: unknown;
        const asked = server.served.length;
        if (end === "fails while the page is hidden") {
          open.page("pageshow");
          const found = kind === "admission";
          server.serve(activityOf(sent.snapshotId!), found ? activity(sent.correlationId, NEW_RUN) : EMPTY);
          if (found) server.serve(NEW_RUN_READ, DONE_NEW);
          open.module.refresh();
          await quiet();
          refreshed = { view: open.view(), requests: server.served.length - asked };
        }
        // The stop sentence is the failure of the follow, so the open does not clear it.
        const shown = stopped ? UNREADABLE : NOT_FOUND_SENTENCE;
        const kept = { runId: undefined, conversationId: CONVERSATION, run: undefined, status: shown, sending: false,
          opening: undefined };

        expect({ during, ended, refreshed, unexpected: server.unexpected }).toEqual({
          during: { view: { ...before.view, status: stopped ? UNREADABLE : "" }, stored: before.stored },
          ended: end === "opens" ? { view: { runId: OTHER_RUN, conversationId: OTHER, run: "completed", status: "",
            sending: false, opening: undefined }, stored: OTHER }
            : end === "fails" ? { view: { runId: undefined, conversationId: undefined, run: undefined,
              status: OPEN_FAILED, sending: false, opening: undefined }, stored: undefined }
              : { view: kept, stored: CONVERSATION },
          refreshed: end !== "fails while the page is hidden" ? undefined
            : kind === "admission" ? { view: { ...kept, runId: NEW_RUN, run: "completed", status: "" }, requests: 2 }
              : { view: { ...kept, status: NOT_FOUND_SENTENCE }, requests: 1 },
          unexpected: [] });
      });

    // Two public calls in the same task from a record that the search did not find. The exits close in the step that
    // starts the search of `刷新`, so each later call reads them closed. The page cannot give such pairs (two clicks are
    // two tasks), and the module gives each the result of the table.
    const PAIRS: [string, (record: Handle, server: Server) => void, { served: string[]; status: string;
      reference: string | undefined; stored: string | undefined }][] = [
      ["`刷新`, then a selection", (record) => { record.module.refresh(); record.module.select(OTHER); },
        { served: [SEARCH_READ], status: NOT_FOUND_SENTENCE, reference: SEARCH.correlationId,
          stored: SEARCH.correlationId }],
      ["`刷新`, then the address", (record) => { record.module.refresh(); record.module.openAddressed(OTHER); },
        { served: [SEARCH_READ], status: NOT_FOUND_SENTENCE, reference: SEARCH.correlationId,
          stored: SEARCH.correlationId }],
      ["`刷新`, then `新对话`", (record) => { record.module.refresh(); record.module.newConversation(); },
        { served: [SEARCH_READ], status: NOT_FOUND_SENTENCE, reference: SEARCH.correlationId,
          stored: SEARCH.correlationId }],
      ["`刷新`, then a send", (record) => { record.module.refresh(); record.send(); },
        { served: [SEARCH_READ], status: NOT_FOUND_SENTENCE, reference: SEARCH.correlationId,
          stored: SEARCH.correlationId }],
      ["`刷新` two times", (record) => { record.module.refresh(); record.module.refresh(); },
        { served: [SEARCH_READ], status: NOT_FOUND_SENTENCE, reference: SEARCH.correlationId,
          stored: SEARCH.correlationId }],
      ["`刷新`, then the end of the module", (record) => { record.module.refresh(); record.close(); },
        { served: [SEARCH_READ], status: "", reference: SEARCH.correlationId, stored: SEARCH.correlationId }],
      ["a selection, then `刷新`", (record, server) => {
        server.serve(OPEN(OTHER), conversationRead(OTHER, OTHER_RUN));
        server.serve(OTHER_RUN_READ, otherRun);
        record.module.select(OTHER);
        record.module.refresh();
      }, { served: [OPEN(OTHER), OTHER_RUN_READ], status: "", reference: "opened", stored: "opened" }],
      ["`新对话`, then `刷新`", (record) => { record.module.newConversation(); record.module.refresh(); },
        { served: [], status: "", reference: undefined, stored: undefined }],
    ];
    it.each(PAIRS)("gives the result of the table for %s in the same task", async (_, act, result) => {
      const server = fakeServer();
      const shown = await searched(server);
      const search = server.hold(SEARCH_READ);
      const before = server.served.length;
      act(shown, server);
      await quiet();
      const aborted = search.state.aborted;
      if (search.state.asked && !search.state.aborted) search.give(EMPTY);
      await quiet();
      const reference = shown.module.snapshot().reference;
      const opened = reference?.conversationId === OTHER ? "opened" : reference?.correlationId;
      const storedRecord = stored(shown.storage);

      // Only the end of the module aborts the search; else the search answers.
      expect({ served: server.served.slice(before), status: shown.module.snapshot().status, reference: opened,
        stored: storedRecord?.conversationId === OTHER ? "opened" : storedRecord?.correlationId,
        aborted, unexpected: server.unexpected }).toEqual({ ...result,
        aborted: result.status === "" && result.reference === SEARCH.correlationId, unexpected: [] });
    });

    // `setStatus` after `刷新` in the same task: the status of the composer shows while the search runs, and the answer of
    // the search gives its own sentence.
    it("shows the status of `setStatus` after `刷新` in the same task until the search answers", async () => {
      const server = fakeServer();
      const shown = await searched(server);
      const search = server.hold(SEARCH_READ);
      shown.module.refresh();
      shown.module.setStatus("Composer.");
      await until(() => search.state.asked);
      await quiet();
      const during = { status: shown.module.snapshot().status, exitsLocked: shown.module.snapshot().exitsLocked,
        aborted: search.state.aborted };
      search.give(EMPTY);
      await until(() => shown.module.snapshot().status === NOT_FOUND_SENTENCE);
      await quiet();

      expect({ during, after: exits(shown).status, unexpected: server.unexpected }).toEqual({
        during: { status: "Composer.", exitsLocked: true, aborted: false }, after: NOT_FOUND_SENTENCE, unexpected: [] });
    });

    // From a stopped search, `刷新` starts the follow again with a search (#2182). The exits close in its step, so a
    // call after it in the same task is refused, as after an empty search.
    const STOPPED_PAIRS: [string, (record: Handle) => void, { served: string[]; reference: string | undefined }][] = [
      ["a selection", (record) => { record.module.refresh(); record.module.select(OTHER); },
        { served: [SEARCH_READ], reference: SEARCH.correlationId }],
      ["`新对话`", (record) => { record.module.refresh(); record.module.newConversation(); },
        { served: [SEARCH_READ], reference: SEARCH.correlationId }],
    ];
    it.each(STOPPED_PAIRS)("gives the result of the table for `刷新`, then %s from a stopped search in the same task",
      async (_, act, result) => {
        const server = fakeServer();
        const shown = await searched(server, () => json(problem("refused"), 404));
        server.serve(OPEN(OTHER), conversationRead(OTHER, OTHER_RUN));
        server.serve(OTHER_RUN_READ, otherRun);
        server.serve(SEARCH_READ, () => json(problem("refused"), 404));
        const before = server.served.length;
        act(shown);
        await quiet();
        const reference = shown.module.snapshot().reference;

        expect({ served: server.served.slice(before), reference: reference?.conversationId === OTHER ? "opened"
          : reference?.correlationId, unexpected: server.unexpected }).toEqual({ ...result, unexpected: [] });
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
    // A `刷新` while a send waits: its search is not the outcome of the send, because the command can still arrive. So
    // the record is not "not found", and no sentence names an exit while it runs. The end of the send decides: an
    // admission gives a record with a Run ID; a refusal of the command or of the Skills gives the earlier record; with
    // no answer or with the sentence of an unavailable acknowledgement, the record stays with no Run ID: when its follow
    // stopped, the exits open (it reads no more by itself), and else they stay refused. A stop before the command went keeps the
    // earlier record, which is resolved, so no search of the send can run.
    const SEARCH_ENDS: [string, Answer | string][] = [["an empty search", EMPTY],
      ["a search that stopped on 404", () => json(problem("refused"), 404)],
      ["a search that failed with 503", () => json(problem("unavailable"), 503)]];
    const SEND_ENDS: [string, object, number][] = [["an admission", admitted, 202],
      ["no answer", problem("unavailable"), 503], ["a refusal", problem("conversation_busy"), 422],
      ["a Skills refusal", problem("skill_selection_unavailable"), 422],
      ["the sentence of an unavailable acknowledgement", problem("historical_acknowledgement_unavailable"), 409]];
    const SKILLS_REFUSED = "所选技能现在不可用，消息没有发送。请重新选择技能，或直接发送。";
    const UNAVAILABLE_ACKNOWLEDGEMENT = "原始回复无法恢复。请刷新后查看当前结果。";
    const AFTER_WAIT: { [order: string]: { view: object; refresh: number } } = {
      "an empty search, an admission": { view: { runId: NEW_RUN, run: "claimed", exitsLocked: true, status: "" },
        refresh: 0 },
      "an empty search, no answer": { view: { runId: undefined, run: undefined, exitsLocked: true, status: UNCONFIRMED },
        refresh: 1 },
      "an empty search, a refusal": { view: { runId: RUN, run: "completed", exitsLocked: false, status: REFUSED },
        refresh: 0 },
      "an empty search, a Skills refusal": { view: { runId: RUN, run: "completed", exitsLocked: false,
        status: SKILLS_REFUSED }, refresh: 0 },
      "an empty search, the sentence of an unavailable acknowledgement": { view: { runId: undefined, run: undefined,
        exitsLocked: true, status: UNAVAILABLE_ACKNOWLEDGEMENT }, refresh: 1 },
      "a search that stopped on 404, an admission": { view: { runId: NEW_RUN, run: undefined, exitsLocked: true,
        status: UNREADABLE }, refresh: 0 },
      "a search that stopped on 404, no answer": { view: { runId: undefined, run: undefined, exitsLocked: false,
        status: UNREADABLE }, refresh: 1 },
      "a search that stopped on 404, a refusal": { view: { runId: RUN, run: "completed", exitsLocked: false,
        status: REFUSED }, refresh: 0 },
      "a search that stopped on 404, a Skills refusal": { view: { runId: RUN, run: "completed", exitsLocked: false,
        status: SKILLS_REFUSED }, refresh: 0 },
      // The stop sentence is the failure of the follow, so it shows in place of the sentence of the send.
      "a search that stopped on 404, the sentence of an unavailable acknowledgement": { view: { runId: undefined,
        run: undefined, exitsLocked: false, status: UNREADABLE }, refresh: 1 },
      "a search that failed with 503, an admission": { view: { runId: NEW_RUN, run: "claimed", exitsLocked: true,
        status: "" }, refresh: 0 },
      "a search that failed with 503, no answer": { view: { runId: undefined, run: undefined, exitsLocked: true,
        status: UNCONFIRMED }, refresh: 1 },
      "a search that failed with 503, a refusal": { view: { runId: RUN, run: "completed", exitsLocked: false,
        status: REFUSED }, refresh: 0 },
      "a search that failed with 503, a Skills refusal": { view: { runId: RUN, run: "completed", exitsLocked: false,
        status: SKILLS_REFUSED }, refresh: 0 },
      // The failure sentence of the retry shows in place of the sentence of the send.
      "a search that failed with 503, the sentence of an unavailable acknowledgement": { view: { runId: undefined,
        run: undefined, exitsLocked: true, status: UNCONFIRMED }, refresh: 1 },
    };
    it.each(SEARCH_ENDS.flatMap(([search, answer]) => SEND_ENDS.map(([end, body, status]) =>
      [search, end, answer, body, status] as const)))(
      "gives the result of the table for `刷新` with %s while a send waits, and then %s",
      async (search, end, answer, body, status) => {
        const server = fakeServer();
        const { record, command, search: route } = await waiting(server);
        const seen: string[] = [];
        record.module.subscribe(() => seen.push(record.module.snapshot().status));
        server.serve(route, answer);
        record.module.refresh();
        await until(() => server.served.includes(route));
        await quiet();
        const during = record.module.snapshot().exitsLocked;
        if (end === "an admission" && search !== "a search that stopped on 404") {
          server.serve(NEW_RUN_READ, WORKING_NEW);
          server.watched(`${NEW_RUN_READ}/watch`);
        }
        command.give(body, status);
        await until(() => !record.view().sending);
        await quiet();
        const { runId, run, status: shown } = record.view();
        const view = { runId, run, exitsLocked: record.module.snapshot().exitsLocked, status: shown };
        const exitSentence = seen.includes(NOT_FOUND_SENTENCE);
        // After an end with no Run ID, `刷新` searches, also after a stop (#2182).
        const before = server.served.length;
        if (end === "no answer" || end === "the sentence of an unavailable acknowledgement") {
          server.serve(route, EMPTY);
          record.module.refresh();
          await quiet();
        }

        expect({ during, view, exitSentence,
          refresh: server.served.length - before, unexpected: server.unexpected }).toEqual({
          during: true, ...AFTER_WAIT[`${search}, ${end}`], exitSentence: false, unexpected: [] });
      });

    it("sends no request at `pageshow` after a send with no answer before its first search, and `刷新` searches",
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
        server.serve(search, EMPTY);
        record.module.refresh();
        await quiet();

        expect({ pageshow, refreshed: server.served.slice(before), view: exits(record).status,
          unexpected: server.unexpected }).toEqual({ pageshow: [], refreshed: [search], view: NOT_FOUND_SENTENCE,
          unexpected: [] });
      });

    // A subscriber that calls `刷新`, `新对话`, a selection, or the end of the module in each notification that #2177
    // adds or moves. `start` gives the record, the notification (`when`), the step that publishes it, and the answers
    // that end the step.
    // `held`: the request that the step keeps in progress, which the end of the module aborts.
    type Moment = { record: Handle; id: string; when: () => boolean; trigger: () => void; finish: () => void;
      held?: { state: { aborted: boolean } } };
    type Outcome = { requests: string[]; shows: string | undefined; stored: string | undefined };
    const MOMENTS: [string, (server: Server) => Promise<Moment>, (action: string) => Outcome][] = [
      ["the closed exits at the start of a search", async (server) => {
        const record = await searched(server);
        const search = server.hold(SEARCH_READ);
        return { record, id: SEARCH.correlationId, when: () => record.module.snapshot().exitsLocked,
          trigger: () => record.module.refresh(),
          finish: () => { if (!search.state.aborted) search.give(EMPTY); }, held: search };
      }, () => ({ requests: [SEARCH_READ], shows: "record", stored: "record" })],
      ["the result of an empty search", async (server) => {
        const search = server.hold(SEARCH_READ);
        const record = begin(server, { record: SEARCH });
        await until(() => search.state.asked);
        return { record, id: SEARCH.correlationId, when: () => record.module.snapshot().status === NOT_FOUND_SENTENCE,
          trigger: () => search.give(EMPTY), finish: () => {} };
      }, (action) => ({ requests: action === "`刷新`" ? [SEARCH_READ] : action === "a selection" ? [OPEN(OTHER),
        OTHER_RUN_READ] : [], shows: action === "`新对话`" ? undefined : action === "a selection" ? "opened" : "record",
      stored: action === "`新对话`" ? undefined : action === "a selection" ? "opened" : "record" })],
      ["the stop of a search", async (server) => {
        const search = server.hold(SEARCH_READ);
        const record = begin(server, { record: SEARCH });
        await until(() => search.state.asked);
        return { record, id: SEARCH.correlationId, when: () => record.module.snapshot().status === UNREADABLE,
          trigger: () => search.give(problem("refused"), 404), finish: () => {} };
      }, (action) => ({ requests: action === "`刷新`" ? [SEARCH_READ] : action === "a selection" ? [OPEN(OTHER),
        OTHER_RUN_READ] : [], shows: action === "`新对话`" ? undefined : action === "a selection" ? "opened" : "record",
      stored: action === "`新对话`" ? undefined : action === "a selection" ? "opened" : "record" })],
      ["the end of a send with no answer whose follow stopped", async (server) => {
        const { record, command, search, sent } = await waiting(server);
        server.serve(search, () => json(problem("refused"), 404));
        record.module.refresh();
        await until(() => server.served.includes(search));
        await quiet();
        // `刷新` starts the stopped follow again with a search (#2182).
        server.serve(search, EMPTY);
        return { record, id: sent.correlationId, when: () => !record.module.snapshot().sending,
          trigger: () => command.give(problem("unavailable"), 503), finish: () => {} };
      }, (action) => ({ requests: action === "`刷新`" ? [SENT_SEARCH] : action === "a selection" ? [OPEN(OTHER),
        OTHER_RUN_READ] : [], shows: action === "`新对话`" ? undefined : action === "a selection" ? "opened" : "record",
      stored: action === "`新对话`" ? undefined : action === "a selection" ? "opened" : "record" })],
      ["the end of a send with the sentence of an unavailable acknowledgement whose follow stopped", async (server) => {
        const { record, command, search, sent } = await waiting(server);
        server.serve(search, () => json(problem("refused"), 404));
        record.module.refresh();
        await until(() => server.served.includes(search));
        await quiet();
        // `刷新` starts the stopped follow again with a search (#2182).
        server.serve(search, EMPTY);
        return { record, id: sent.correlationId, when: () => !record.module.snapshot().sending,
          trigger: () => command.give(problem("historical_acknowledgement_unavailable"), 409), finish: () => {} };
      }, (action) => ({ requests: action === "`刷新`" ? [SENT_SEARCH] : action === "a selection" ? [OPEN(OTHER),
        OTHER_RUN_READ] : [], shows: action === "`新对话`" ? undefined : action === "a selection" ? "opened" : "record",
      stored: action === "`新对话`" ? undefined : action === "a selection" ? "opened" : "record" })],
      ["the failed open while the page is hidden", async (server) => {
        const record = await searched(server);
        const opening = server.hold(OPEN(OTHER));
        record.module.select(OTHER);
        await until(() => opening.state.asked);
        record.page("pagehide");
        // A `刷新` while the page is hidden searches at `pageshow`, as each read of the follow does.
        return { record, id: SEARCH.correlationId, when: () => record.module.snapshot().opening === undefined,
          trigger: () => opening.give(NOT_FOUND, 404), finish: () => record.page("pageshow") };
      }, (action) => ({ requests: action === "`刷新`" ? [SEARCH_READ] : action === "a selection" ? [OPEN(OTHER),
        OTHER_RUN_READ] : [], shows: action === "`新对话`" ? undefined : action === "a selection" ? "opened" : "record",
      stored: action === "`新对话`" ? undefined : action === "a selection" ? "opened" : "record" })],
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
      ["`刷新`", (record) => record.module.refresh()],
      ["`新对话`", (record) => record.module.newConversation()],
      ["a selection", (record) => record.module.select(OTHER)],
      ["the end of the module", (record) => record.close()],
    ];
    it.each(MOMENTS.flatMap(([moment, start, result]) => SUBSCRIBER_ACTIONS.map(([action, act]) =>
      [action, moment, start, act, result(action)] as const)))(
      "gives the result of the table for %s of a subscriber at %s", async (action, moment, start, act, result) => {
        const server = fakeServer();
        const { record, id: recordId, when, trigger, finish, held } = await start(server);
        if (action === "a selection") {
          server.serve(OPEN(OTHER), conversationRead(OTHER, OTHER_RUN));
          server.serve(OTHER_RUN_READ, otherRun);
        }
        if (action === "`刷新`") server.serve(SEARCH_READ, EMPTY);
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

        // A `刷新` while the page is hidden waits for `pageshow`; the end of the module aborts the held request.
        const hiddenRefresh = moment === "the failed open while the page is hidden" && action === "`刷新`";
        expect({ acted, requests: server.served.slice(before), beforeFinish, aborted,
          shows: name(record.module.snapshot().reference), stored: name(stored(record.storage)),
          unexpected: server.unexpected }).toEqual({ acted: true, ...result, beforeFinish: hiddenRefresh ? [] : result.requests,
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
      record.module.refresh();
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

    // #2182: after a stop of the follow, `刷新` starts it again with one read, as the first read of a follow. No other
    // event starts it again. Each row stops the follow of the record of a send of an ended module in the open module of
    // the Project, so that its command can still answer: a Run that works (the open of its Run Watch stops), a Run ID
    // with no answer (its Run read stops), and no Run ID (its search stops).
    describe("a `刷新` after a stop of the follow (#2182)", () => {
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
      /** The first request of the read of `刷新`. */
      const firstOf = (row: Row) => row === "no Run ID" ? SENT_SEARCH : NEW_RUN_READ;
      /** Serves the read of `刷新`: the search finds the Run, and the Run read gives it settled. */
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

      // The table of states: each column acts on a stopped follow and gives its result. A cell that cannot occur is not
      // in the table; the pull request body gives the reason.
      type Column = [string, Row[], (server: Server, at: Stopped, row: Row) => Promise<object>,
        (row: Row, status: number) => object];
      const COLUMNS: Column[] = [
        ["`刷新`", [...ROWS], async (server, at, row) => {
          found(server, row, at);
          at.record.module.refresh();
          return {};
        }, (row) => ({ requests: READ(row), view: READ_SETTLED })],
        // Between the click and the answer, the sentence of the stop stays. The exits of a Run that is not settled stay
        // locked, and the search of a record with no Run ID locks them in its step. The panel shows `正在处理…` while the
        // exits are locked (writing-assistant-panel.tsx:417-420).
        ["between `刷新` and its answer", [...ROWS], async (server, at, row) => {
          server.hold(firstOf(row));
          at.record.module.refresh();
          return {};
        }, (row, status) => ({ requests: [firstOf(row)], view: { ...STOP(row, status), exitsLocked: true } })],
        ["`刷新` two times in one task", [...ROWS], async (server, at, row) => {
          found(server, row, at);
          at.record.module.refresh();
          at.record.module.refresh();
          return {};
        }, (row) => ({ requests: READ(row), view: READ_SETTLED })],
        // `pagehide` ends the read of `刷新`, and `pageshow` reads again. The answer of the ended read changes nothing.
        ["`刷新`, then `pagehide`, then `pageshow`", [...ROWS], async (server, at, row) => {
          const ended = server.hold(firstOf(row));
          found(server, row, at);
          at.record.module.refresh();
          await until(() => ended.state.asked);
          at.record.page("pagehide");
          at.record.page("pageshow");
          await quiet();
          ended.give(NOT_FOUND, 404);
          return {};
        }, (row) => ({ requests: [firstOf(row), ...READ(row)], view: READ_SETTLED })],
        // A `刷新` while the page is hidden waits for `pageshow` (#2046).
        ["`刷新` while the page is hidden", [...ROWS], async (server, at, row) => {
          at.record.page("pagehide");
          at.record.module.refresh();
          await quiet();
          const hidden = { requests: server.served.slice(at.before), view: view(at.record) };
          found(server, row, at);
          at.record.page("pageshow");
          return { hidden };
        }, (row, status) => ({ hidden: { requests: [], view: STOP(row, status) }, requests: READ(row),
          view: READ_SETTLED })],
        // The open of a selection has the mark of the follow (#2177), so `刷新` sends no request, and the stop stays:
        // after the open fails while the page is hidden, neither `pageshow` nor a late admission reads.
        ["`刷新` while a selection opens", ["no Run ID"], async (server, at) => {
          const opening = server.hold(OPEN(OTHER));
          at.record.module.select(OTHER);
          at.record.module.refresh();
          await quiet();
          const during = view(at.record);
          at.record.page("pagehide");
          opening.give(NOT_FOUND, 404);
          await until(() => opening.state.answered);
          await quiet();
          at.record.page("pageshow");
          at.command.give(admitted, 202);
          await until(() => at.command.state.answered);
          return { during };
        }, (row, status) => ({ during: { ...STOP(row, status), opening: OTHER }, requests: [OPEN(OTHER)],
          view: { ...STOP(row, status), runId: NEW_RUN, exitsLocked: true } })],
        // A late admission of a record with a Run ID changes nothing. One with no Run ID gives the Run ID, and its read
        // ends the search of `刷新`.
        ["`刷新`, then a late admission", [...ROWS], async (server, at, row) => {
          const search = row === "no Run ID" ? server.hold(SENT_SEARCH) : undefined;
          server.serve(NEW_RUN_READ, DONE_NEW);
          at.record.module.refresh();
          if (search !== undefined) await until(() => search.state.asked);
          at.command.give(admitted, 202);
          await until(() => at.command.state.answered);
          await quiet();
          search?.give(NOT_FOUND, 404);
          return {};
        }, (row) => ({ requests: row === "no Run ID" ? [SENT_SEARCH, NEW_RUN_READ] : [NEW_RUN_READ],
          view: READ_SETTLED })],
        // The late admission starts no read of a stopped follow. `刷新` then reads the Run of the Run ID.
        ["a late admission, then `刷新`", [...ROWS], async (server, at) => {
          at.command.give(admitted, 202);
          await until(() => at.command.state.answered);
          await quiet();
          const admittedState = { requests: server.served.slice(at.before), runId: at.record.view().runId };
          server.serve(NEW_RUN_READ, DONE_NEW);
          at.record.module.refresh();
          return { admittedState };
        }, () => ({ admittedState: { requests: [], runId: NEW_RUN }, requests: [NEW_RUN_READ], view: READ_SETTLED })],
        // The read of `刷新` keeps the exits locked, so `新对话` and a selection are refused in its step.
        ["`刷新`, then `新对话`", [...ROWS], async (server, at, row) => {
          found(server, row, at);
          at.record.module.refresh();
          at.record.module.newConversation();
          return {};
        }, (row) => ({ requests: READ(row), view: READ_SETTLED })],
        ["`刷新`, then a selection", [...ROWS], async (server, at, row) => {
          found(server, row, at);
          at.record.module.refresh();
          at.record.module.select(OTHER);
          return {};
        }, (row) => ({ requests: READ(row), view: { ...READ_SETTLED, status: OPEN_FAILED } })],
        // The end of the module aborts the read of `刷新`, and its answer changes nothing.
        ["`刷新`, then the end of the module", [...ROWS], async (server, at, row) => {
          const read = server.hold(firstOf(row));
          at.record.module.refresh();
          await until(() => read.state.asked);
          at.record.close();
          found(server, row, at);
          read.give(row === "no Run ID" ? activity(at.sent.correlationId, NEW_RUN) : DONE_NEW);
          await until(() => read.state.answered);
          return { aborted: read.state.aborted };
        }, (row, status) => ({ aborted: true, requests: [firstOf(row)],
          view: { ...STOP(row, status), exitsLocked: true } })],
        // `pageshow` with no `刷新` sends no request, and no timer of the follow waits.
        ["`pageshow` with no `刷新`", [...ROWS], async (_, at) => {
          at.record.page("pagehide");
          at.record.page("pageshow");
          return { timers: at.record.timers.pending.size };
        }, (row, status) => ({ timers: 0, requests: [], view: STOP(row, status) })],
      ];
      it.each(COLUMNS.flatMap(([column, rows, act, expected]) => rows.flatMap((row) => STATUSES.map((status) =>
        [column, row, status, act, expected(row, status)] as const))))(
        "gives the result of the table of states for %s after a stop with %s on %s",
        async (_, row, status, act, expected) => {
          const server = fakeServer();
          const at = await stopped(server, row, status);
          const before = view(at.record);
          const observed = await act(server, at, row);
          await quiet();

          expect({ before, ...observed, requests: server.served.slice(at.before), view: view(at.record),
            unexpected: server.unexpected }).toEqual({ before: STOP(row, status), ...expected,
            unexpected: [] });
        });

      // The old follow and the kept mark. A step of the stopped follow that `pagehide` ended answers after the `刷新`. A
      // follow in the step `end` calls no callback of the module: `step` ends the turn, clears the timers, and aborts
      // the request (run-watch.ts:144-153), each answer tests `live()` first (:170, :185, :197, :207, :212-213), and
      // `close` removes the page events (:227-233). So the answer gives nothing to the record, also with the same mark.
      const LATE_OF: [string, (row: Row, sent: RequestReference) => [object | string, number]][] = [
        ["a settled Run", (row, sent) => [row === "no Run ID" ? activity(sent.correlationId, NEW_RUN)
          : row === "a Run that works" ? `data: ${JSON.stringify(DONE_NEW)}\n\n` : DONE_NEW, 200]],
        ["a stop", () => [NOT_FOUND, 404]],
        ["no answer", () => [problem("unavailable"), 503]],
      ];
      it.each(LATE_OF.flatMap(([late, answer]) => ROWS.map((row) => [late, row, answer] as const)))(
        "gives nothing of the stopped follow to the record after `刷新` when an ended step of it answers late with %s: "
        + "%s", async (_, row, answer) => {
          const server = fakeServer();
          const left = await ended(server);
          const step = row === "no Run ID" ? SENT_SEARCH : row === "a Run that works" ? NEW_WATCH : NEW_RUN_READ;
          if (row !== "no Run ID") server.serve(SENT_SEARCH, activity(left.sent.correlationId, NEW_RUN));
          if (row === "a Run that works") server.serve(NEW_RUN_READ, WORKING_NEW, WORKING_NEW);
          const old = server.hold(step);
          server.serve(step, refusal(404));
          const record = begin(server, { storage: left.storage });
          await until(() => old.state.asked);
          record.page("pagehide");
          record.page("pageshow");
          await until(() => record.module.snapshot().status === UNREADABLE);
          await quiet();
          const before = server.served.length;
          const read = server.hold(firstOf(row));
          record.module.refresh();
          await until(() => read.state.asked);
          old.give(...answer(row, left.sent));
          await until(() => old.state.answered);
          await quiet();
          // A second `刷新` shares the read in progress: the new follow did not stop.
          record.module.refresh();
          await quiet();
          const during = { view: view(record), timers: record.timers.pending.size };
          if (row === "no Run ID") server.serve(NEW_RUN_READ, DONE_NEW);
          read.give(row === "no Run ID" ? activity(left.sent.correlationId, NEW_RUN) : DONE_NEW);
          await quiet();

          expect({ during, requests: server.served.slice(before), view: view(record), unexpected: server.unexpected })
            .toEqual({ during: { view: { ...STOP(row, 404), exitsLocked: true }, timers: 0 }, requests: READ(row),
              view: READ_SETTLED,
              unexpected: [] });
        });

      // The column "`刷新` while a send waits for its answer". With no Run ID: the search of the record of the send
      // stopped while its command waits. With a Run ID: the search of the send found the Run while the command waits,
      // and its Run read or the open of its Run Watch stopped. Also, the Run read of the admitted Run can stop, and a
      // subscriber of that stop calls `刷新` while the send still waits; a click cannot come there, because the send
      // ends in the step of that outcome.
      it.each(STATUSES)("starts again the search of the record of a send that stopped on %s while its command waits",
        async (status) => {
          const server = fakeServer();
          const { record, search, sent } = await waiting(server);
          server.serve(search, refusal(status));
          record.module.refresh();
          await until(() => record.module.snapshot().status === sentenceOf(status));
          await quiet();
          const before = server.served.length;
          server.serve(search, activity(sent.correlationId, NEW_RUN));
          server.serve(NEW_RUN_READ, DONE_NEW);
          record.module.refresh();
          await quiet();

          expect({ requests: server.served.slice(before), view: view(record), unexpected: server.unexpected })
            .toEqual({ requests: [search, NEW_RUN_READ], view: { ...READ_SETTLED, sending: true },
              unexpected: [] });
        });
      it.each((["a Run that works", "a Run ID and no answer"] as const).flatMap((row) =>
        STATUSES.map((status) => [row, status] as const)))(
        "reads the Run that the search of a send found again at a click on `刷新` after %s stopped on %s while the "
        + "command waits", async (row, status) => {
          const server = fakeServer();
          const { record, search, sent } = await waiting(server);
          server.serve(search, activity(sent.correlationId, NEW_RUN));
          if (row === "a Run that works") {
            server.serve(NEW_RUN_READ, WORKING_NEW);
            server.serve(NEW_WATCH, refusal(status));
          } else server.serve(NEW_RUN_READ, refusal(status));
          record.module.refresh();
          await until(() => record.module.snapshot().status === sentenceOf(status));
          await quiet();
          const during = view(record);
          const before = server.served.length;
          server.serve(NEW_RUN_READ, DONE_NEW);
          record.module.refresh();
          await quiet();

          expect({ during, requests: server.served.slice(before), view: view(record), unexpected: server.unexpected })
            .toEqual({ during: { ...STOP(row, status), sending: true }, requests: [NEW_RUN_READ],
              view: { ...READ_SETTLED, sending: true }, unexpected: [] });
        });
      it.each(STATUSES)("reads the admitted Run again at a `刷新` of a subscriber of its stop on %s while the send waits",
        async (status) => {
          const server = fakeServer();
          const { record, command } = await waiting(server);
          server.serve(NEW_RUN_READ, refusal(status), DONE_NEW);
          let during: object | undefined;
          record.module.subscribe(() => {
            const shown = record.module.snapshot();
            if (during !== undefined || shown.status !== sentenceOf(status) || !shown.sending) return;
            during = view(record);
            record.module.refresh();
          });
          const before = server.served.length;
          command.give(admitted, 202);
          await until(() => !record.view().sending);
          await quiet();

          expect({ during, requests: server.served.slice(before), view: view(record), unexpected: server.unexpected })
            .toEqual({ during: { ...STOP("a Run ID and no answer", status), sending: true },
              requests: [NEW_RUN_READ, NEW_RUN_READ], view: READ_SETTLED, unexpected: [] });
        });

      // The result of the read of `刷新` (point 1): an answer applies, and a Run that works gets its Run Watch; no
      // answer, 429, 5xx, and an answer that the check refused wait 1 s and read again; each other status stops the
      // follow again with its sentence. A Run read never gives "no Run", so that row is only for no Run ID.
      const OTHER_ANSWER = { ...DONE_NEW, run_id: OTHER_RUN };
      // No answer is a fetch that fails before a response, so it has no HTTP status.
      const RETRIES: [string, Answer][] = [["no answer", () => { throw new TypeError("Failed to fetch"); }],
        ["429", () => json(problem("unavailable"), 429)], ["5xx", () => json(problem("unavailable"), 500)]];
      const RESULTS: [string, Row[], (row: Row, at: Stopped) => [string, Answer | object | string][],
        (row: Row) => { requests: string[]; view: object; timers: number[] }][] = [
        ["a Run that works", ["a Run ID and no answer", "no Run ID"], () => [[NEW_RUN_READ, WORKING_NEW]],
          (row) => ({ requests: [...READ(row), NEW_WATCH], timers: [40_000],
            view: { ...READ_SETTLED, run: "claimed", exitsLocked: true } })],
        ["a settled Run", ["a Run ID and no answer", "no Run ID"], () => [[NEW_RUN_READ, DONE_NEW]],
          (row) => ({ requests: READ(row), view: READ_SETTLED, timers: [] })],
        ["no Run", ["no Run ID"], () => [],
          (row) => ({ requests: [firstOf(row)], timers: [], view: { ...STOP(row, 404), status: NOT_FOUND_SENTENCE } })],
        ...RETRIES.map(([name, answer]): typeof RESULTS[number] => [name, ["a Run ID and no answer", "no Run ID"],
          (row) => row === "no Run ID" ? [] : [[NEW_RUN_READ, answer]], (row) => ({ requests: [firstOf(row)],
            timers: [1_000], view: { ...STOP(row, 404), status: UNCONFIRMED, exitsLocked: true } })]),
        ["an answer that the check refused", ["a Run ID and no answer", "no Run ID"],
          () => [[NEW_RUN_READ, OTHER_ANSWER]], (row) => ({ requests: READ(row), timers: [1_000],
            view: { ...STOP(row, 404), runId: NEW_RUN, status: UNCONFIRMED, exitsLocked: true } })],
        ...STATUSES.map((code): typeof RESULTS[number] => [`the status ${code}`, ["a Run ID and no answer", "no Run ID"],
          (row) => row === "no Run ID" ? [] : [[NEW_RUN_READ, refusal(code)]],
          (row) => ({ requests: [firstOf(row)], timers: [], view: { ...STOP(row, 404), status: sentenceOf(code) } })]),
      ];
      it.each(RESULTS.flatMap(([name, rows, answers, expected]) => rows.map((row) =>
        [name, row, answers, expected(row)] as const)))(
        "gives the result of point 1 for %s at the read of `刷新` of a record with %s", async (name, row, answers,
          expected) => {
          const server = fakeServer();
          const at = await stopped(server, row, 404);
          // The search of the record with no Run ID gives the answer of the row in place of a found Run, where the row
          // has no Run read.
          const own = answers(row, at);
          if (row === "no Run ID") {
            const retry = RETRIES.find(([retried]) => retried === name)?.[1];
            const search = name === "no Run" ? EMPTY : retry ?? (name.startsWith("the status")
              ? refusal(Number(name.slice(-3))) : activity(at.sent.correlationId, NEW_RUN));
            server.serve(SENT_SEARCH, search);
          }
          for (const [request, answer] of own) server.serve(request, answer);
          if (expected.requests.includes(NEW_WATCH)) server.watched(NEW_WATCH);
          at.record.module.refresh();
          await quiet();

          const result = { requests: server.served.slice(at.before), view: view(at.record),
            timers: [...at.record.timers.pending.values()].map((timer) => timer.timeout) };
          // A read that waits 1 s sends its last request again when the second ends.
          const again = expected.timers[0] === 1_000 ? expected.requests.at(-1) : undefined;
          if (again !== undefined) {
            const timers = [...at.record.timers.pending.values()];
            at.record.timers.pending.clear();
            server.serve(again, () => new Promise<Response>(() => {}));
            for (const timer of timers) timer.callback();
            await until(() => server.served.length > at.before + expected.requests.length);
          }

          expect({ ...result, next: server.served.slice(at.before + expected.requests.length),
            unexpected: server.unexpected }).toEqual({ ...expected, next: again === undefined ? [] : [again],
            unexpected: [] });
        });

      it("searches one time at `刷新` after a search stopped on 404 `resource_unavailable`, and finds the Run",
        async () => {
          const server = fakeServer();
          const record = await searched(server, () => json(NOT_FOUND, 404));
          const failed = exits(record).status;
          server.serve(SEARCH_READ, activity(SEARCH.correlationId, RUN));
          server.serve(RUN_READ, DONE);
          record.module.refresh();
          await until(() => record.view().run === "completed");
          await quiet();

          expect({ failed, view: record.view(), requests: server.served, unexpected: server.unexpected }).toEqual({
            failed: UNREADABLE, view: { runId: RUN, conversationId: CONVERSATION, run: "completed", status: "",
              sending: false, opening: undefined }, requests: [SEARCH_READ, SEARCH_READ, RUN_READ], unexpected: [] });
        });

      it("sends one request at each `刷新` after a stop on 401, and shows the same sentence after a second 401",
        async () => {
          const server = fakeServer();
          server.serve(RUN_READ, refusal(401), refusal(401), refusal(401));
          const record = begin(server, { record: STORED });
          await until(() => record.view().status === SESSION_EXPIRED);
          await quiet();
          const clicks: { requests: number; status: string }[] = [];
          for (let click = 0; click < 2; click += 1) {
            const before = server.served.length;
            record.module.refresh();
            await quiet();
            clicks.push({ requests: server.served.length - before, status: record.view().status });
          }

          expect({ clicks, unexpected: server.unexpected }).toEqual({ clicks: [
            { requests: 1, status: SESSION_EXPIRED }, { requests: 1, status: SESSION_EXPIRED }], unexpected: [] });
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
  await until(() => (mode !== "throws" && place === "subscriber at the start")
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
  ["`onNewExchange` of a send", (server, mode) => sendStep(server, mode, "onNewExchange"),
    ADMITTED, { ...ADMITTED, runId: undefined, run: undefined, served: SENT }],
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

  it("calls `onRecorded` and no `onNewExchange` after a subscriber ends the module at the record of a send",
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

      expect({ calls, unexpected: server.unexpected }).toEqual({ calls: ["onRecorded"], unexpected: [] });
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
  }, { conversationId: CONVERSATION, status: "请求结果暂不可读取，请稍后检查。", served: [RUN_READ], unexpected: [] }],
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
