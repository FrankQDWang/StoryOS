import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";

import type {
  GetAgentRunResponse, SelectionReference,
} from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import {
  createAssistantRequestRecord, resultText, type HeldSend, type RecordRun, type RequestReference,
  type RequestSnapshot, type SendInput, type TranscriptExchange,
} from "../../src/assistant-request-record.ts";
import { NO_RESULT_SENTENCE } from "../../src/assistant-run-outcome.ts";
import { admittedOutcome, replacedVersions } from "../../src/assistant-versions.ts";
import { askToEdit, leaveEdit, projectEditLock } from "../../src/project-edit-lock.ts";
import { runWatchFake } from "../browser-source/run-watch-fake.ts";

// The order cases of the request record of the assistant panel (#2150), with no browser: a fake Server that answers
// when the test selects, a fake browser storage, a fake page, and fake timers.
const fixture = <Value>(name: string): Value => JSON.parse(readFileSync(
  new URL(`../../../../generated/golden-wire/storyos-public-release-1/${name}`, import.meta.url), "utf8")) as Value;
const agentRun = fixture<GetAgentRunResponse>("get-agent-run.json");
const conversation = fixture<{ runs: object[] }>("get-project-conversation.json");
const created = fixture<{ effect: object }>("create-agent-run.json");
const proposal = fixture<{ proposal: object }>("get-proposal.json");
const cancelFixture = fixture<{ effect: object }>("cancel-agent-run.json");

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
const admitted = { ...created, project_scope: scope, conversation_id: CONVERSATION,
  effect: { ...created.effect, run_id: NEW_RUN, conversation_id: CONVERSATION } };
const NOT_FOUND = { schema_id: "storyos.problem.v1", code: "resource_unavailable", message: "No." };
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

/** Fake timers. The follow uses them. */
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

const NEW_KEY = (key: string) => `POST ${P}/agent-run-outcomes/${key}/close`;
/** The record of a send with no answer, as a reload finds it. */
const UNANSWERED: RequestReference = { scope, message: "Help.", chapterId: CHAPTER, correlationId: id("131"),
  idempotencyKey: id("132"), request: { command_schema: "storyos.command.create-agent-run.request.v2",
    create_agent_run_input: { conversation: { kind: "new" }, author_message: { text: "Help." },
      working_target: { kind: "current_chapter", chapter_id: CHAPTER }, instruction: { kind: "absent" },
      cause: { kind: "author_request" }, client_contract_revision: "web", security_policy_revision: "policy",
      correlation_id: id("131") } } };
const STORED: RequestReference = { scope, message: "Help.", chapterId: CHAPTER, correlationId: id("131"),
  idempotencyKey: id("132"), runId: RUN, conversationId: CONVERSATION };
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
  // Each message of an earlier page view that goes back to the composer of this module, and its Skills.
  const messagesBack: string[] = [];
  const skillsBack: string[] = [];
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
    onMessageBack: ({ message }, skills) => {
      messagesBack.push(message);
      skillsBack.push(...skills.map((skill) => skill.name));
    },
    reportError: (error) => reported.push(error) });
  if (start) module.start();
  // The number of the requests that went before the first `close()`.
  const closing = { served: undefined as number | undefined };
  const handle = {
    module, storage, timers, located, cleared, reported, messagesBack, skillsBack, hooks,
    closing,
    page: (event: "pagehide" | "pageshow" | "online") => events.dispatchEvent(new Event(event)),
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
  it("reads the Run of a send only at `pageshow` when `pagehide` comes before the command answers", async () => {
      const server = fakeServer();
      const record = begin(server);
      const held = server.hold(CREATE);
      record.send();
      await until(() => held.state.asked);

      record.page("pagehide");
      held.give(admitted, 202);
      await until(() => stored(record.storage)?.runId === NEW_RUN);
      await quiet();
      const hidden = { view: record.view(), stored: stored(record.storage)?.runId, served: [...server.served] };
      server.serve(NEW_RUN_READ, DONE_NEW);
      record.page("pageshow");
      await until(() => record.view().run === "completed");

      expect({ hidden, view: record.view(), unexpected: server.unexpected }).toEqual({
        hidden: { view: { runId: NEW_RUN, conversationId: CONVERSATION, run: undefined, status: "", sending: true,
          opening: undefined }, stored: NEW_RUN, served: [CREATE] },
        view: { runId: NEW_RUN, conversationId: CONVERSATION, run: "completed", status: "", sending: false,
          opening: undefined },
        unexpected: [] });
    });

  it("opens one Run Watch after the Run read at `pageshow` for a working Run of a send when `pagehide` comes before the "
    + "command answers", async () => {
      const server = fakeServer();
      const record = begin(server);
      const held = server.hold(CREATE);
      record.send();
      await until(() => held.state.asked);

      record.page("pagehide");
      held.give(admitted, 202);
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
        hidden: { served: 1, open: 0 }, again: [NEW_RUN_READ, `${NEW_RUN_READ}/watch`], open: 1, status: "",
        unexpected: [] });
    });

  it("sends no command when the module ends at the click", async () => {
    const server = fakeServer();
    const record = begin(server);
    record.send();
    record.close();
    await quiet();

    expect({ served: server.served, stored: stored(record.storage), unexpected: server.unexpected })
      .toEqual({ served: [], stored: null, unexpected: [] });
  });

  // ADR 0123: the exchange shows at the click, and the record is stored later, at the same moment as before.
  it("shows the exchange of a send to the steps of the panel at its start, before the storage write", async () => {
    const server = fakeServer();
    const seen: { shown: string | undefined; stored: string | undefined }[] = [];
    const storage = fakeStorage();
    const record = await settled(server, storage, { onNewExchange: () => seen.push({
      shown: record.module.snapshot().shownSend?.message, stored: stored(storage)?.message }) });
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
// Each end of a send with no admission, its answers, and the status that the module shows after it.
const RETURNS: [string, (server: Server) => void, Partial<SendInput>, string][] = [
  ["a refusal of the command", (server) => {
    server.serve(CREATE, commandProblem("conversation_busy", 422));
  }, {}, REFUSED],
  ["a refusal of the Skills", (server) => {
    server.serve(CREATE, commandProblem("skill_selection_unavailable", 422));
  }, { selected: SKILL_SELECTION }, "所选技能现在不可用，消息没有发送。请重新选择技能，或直接发送。"],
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

  it("calls `onAdmitted` one time and never `onReturned` after the admission of a send", async () => {
    const server = fakeServer();
    const record = await settled(server);
    server.serve(CREATE, accepted);
    server.serve(NEW_RUN_READ, DONE_NEW);
    const end = ends();

    record.send(end.fields);
    await until(() => record.view().run === "completed" && !record.view().sending);
    await quiet();

    expect({ ends: end.seen, unexpected: server.unexpected }).toEqual({ ends: ["admitted"], unexpected: [] });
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
      server.hold(RUN_READ);
      return begin(server, { record: STORED });
    }, {}],
    ["a send", async (server: Server) => {
      const record = await settled(server);
      server.hold(CREATE);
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

/** The steps of a send with no answer: the page sends the same request again, and the author can stop it. */
describe("a send with no answer", () => {
  const CANCEL = `POST ${P}/agent-runs/${NEW_RUN}/cancel`;
  const CANCELLED = { ...DONE_NEW, status: "cancelled", decision: { kind: "absent" } };
  const outcome = (fields: object) => ({ schema_id: "storyos.command.close-agent-run-key.response.v1",
    correlation_id: id("501"), project_scope: scope, outcome: fields });
  const CLOSED = outcome({ outcome_kind: "closed" });
  const COMMITTED = outcome({ outcome_kind: "committed", run_id: NEW_RUN, conversation_id: CONVERSATION });
  const cancelled = { ...cancelFixture, project_scope: scope,
    effect: { ...cancelFixture.effect, run_id: NEW_RUN } };
  const offline: Answer = () => { throw new TypeError("Failed to fetch"); };
  type Copy = { key: string | null; body: string };
  /** Serves answers to the message, and gives the key and the body of each copy. */
  function copies(server: Server, ...answers: Answer[]) {
    const sent: Copy[] = [];
    server.serve(CREATE, ...answers.map((answer): Answer => (init) => {
      sent.push({ key: new Headers(init?.headers).get("idempotency-key"), body: String(init?.body) });
      return answer(init);
    }));
    return sent;
  }
  const inputOf = (copy: Copy | undefined) =>
    (JSON.parse(copy!.body) as { create_agent_run_input: Record<string, unknown> }).create_agent_run_input;
  /** Waits for the pause between two tries, ends it, and gives its length. */
  async function pause(record: Handle) {
    await until(() => record.timers.pending.size === 1);
    const [[timer, { callback, timeout }]] = [...record.timers.pending] as [[number, { callback: () => void; timeout: number }]];
    record.timers.pending.delete(timer);
    callback();
    return timeout;
  }
  const facts = (record: Handle) => {
    const { reference, shownSend, stoppable, exitsLocked } = record.module.snapshot();
    return { ...record.view(), message: (shownSend ?? reference)?.message, stoppable, exitsLocked };
  };
  const TRYING = { runId: undefined, conversationId: CONVERSATION, run: undefined, status: "", sending: true,
    opening: undefined, message: "Next.", stoppable: true, exitsLocked: false };
  const EARLIER = { ...SETTLED_VIEW, message: "Help.", stoppable: false, exitsLocked: false };
  const keyOf = (record: Handle) => NEW_KEY(stored(record.storage)!.idempotencyKey!);
  const LEFT = `stopped_message:${scope.owner_user_id}:${scope.project_id}`;
  /** A send on the settled record whose first copy gets no answer and whose pause runs. */
  async function trying(server: Server, fields: Partial<SendInput> = {}, storage?: Storage) {
    const record = await settled(server, storage);
    copies(server, offline);
    record.send(fields);
    await until(() => record.timers.pending.size === 1);
    return record;
  }

  it.each<[string, Answer]>([
    ["no network", offline],
    ...[502, 503, 504, 429].map((status): [string, Answer] => [`the status ${status}`,
      () => json({ schema_id: "storyos.problem.v1", code: "project_store_unavailable", message: "No." }, status)]),
    ["a 403 page of a proxy", () => new Response("<html>", { status: 403 })],
    ["an answer that is no JSON", () => new Response("<html>", { status: 202 })],
    ["an admission of another Conversation", () => json({ ...admitted, conversation_id: OTHER }, 202)],
  ])("sends the same request with the same key again after %s, and one admission ends it", async (_, answer) => {
    const server = fakeServer();
    const record = await settled(server);
    const sent = copies(server, answer, answer, accepted);
    server.serve(NEW_RUN_READ, DONE_NEW);
    const end = ends();

    record.send(end.fields);
    await until(() => record.timers.pending.size === 1);
    const during = { ...facts(record), ends: [...end.seen] };
    const pauses = [await pause(record), await pause(record)];
    await until(() => record.view().run === "completed" && !record.view().sending);

    expect({ during, pauses, same: sent.map((copy) => copy.key === sent[0]!.key && copy.body === sent[0]!.body),
      view: record.view(), ends: end.seen, timers: record.timers.pending.size, unexpected: server.unexpected }).toEqual({
      during: { ...TRYING, ends: [] }, pauses: [250, 500], same: [true, true, true],
      view: { ...SETTLED_VIEW, runId: NEW_RUN }, ends: ["admitted"], timers: 0, unexpected: [] });
  });

  it("ends a request with no answer after 10 seconds, and each later one after 60 seconds", async () => {
    const server = fakeServer();
    const record = await settled(server);
    const silent: Answer = () => new Promise(() => {});
    const sent = copies(server, silent, silent, silent);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const waits: number[] = [];
      record.send();
      for (const [copy, limit] of [[1, 10_000], [2, 60_000]] as const) {
        for (let count = 0; count < 5 && sent.length < copy; count += 1) await turn();
        await vi.advanceTimersByTimeAsync(limit - 1);
        waits.push(record.timers.pending.size);
        await vi.advanceTimersByTimeAsync(1);
        await pause(record);
      }
      await until(() => sent.length === 3);

      expect({ waits, same: sent.every(({ key }) => key === sent[0]!.key) }).toEqual({ waits: [0, 0], same: true });
    } finally {
      vi.useRealTimers();
    }
  });

  it("sends again at once when the network comes back", async () => {
    const server = fakeServer();
    const record = await trying(server);
    copies(server, accepted);
    server.serve(NEW_RUN_READ, DONE_NEW);

    record.page("online");
    await until(() => record.view().run === "completed");

    expect({ timers: record.timers.pending.size, unexpected: server.unexpected }).toEqual({ timers: 0, unexpected: [] });
  });

  it("gives the message back at 停止, closes its key, and sends the next message only after the close", async () => {
    const server = fakeServer();
    const end = ends();
    const record = await trying(server, end.fields);
    const first = stored(record.storage)!;
    const close = server.hold(keyOf(record));

    record.module.stop();
    const atPress = { ...facts(record), ends: [...end.seen], stored: stored(record.storage)?.runId,
      kept: record.storage.items.has(LEFT) };
    const next = copies(server, accepted);
    server.serve(NEW_RUN_READ, DONE_NEW);
    const sent = record.send();
    await until(() => close.state.asked);
    await quiet();
    const waiting = { ...facts(record), copies: next.length };
    close.give(CLOSED);
    await until(() => record.view().run === "completed" && record.view().runId === NEW_RUN);

    expect({ atPress, sent, waiting, otherKey: next[0]!.key !== first.idempotencyKey,
      conversation: inputOf(next[0]).conversation, kept: record.storage.items.has(LEFT),
      unexpected: server.unexpected }).toEqual({
      atPress: { ...EARLIER, ends: ["returned"], stored: RUN, kept: true }, sent: true,
      waiting: { ...TRYING, runId: RUN, run: "completed", copies: 0 }, otherKey: true,
      conversation: { kind: "existing", conversation_id: CONVERSATION, after_run_id: RUN }, kept: false, unexpected: [] });
  });

  it.each([["the next message waits", true], ["the author only stopped", false]])(
    "cancels the Run of a stopped message that the Server admitted, and shows it: %s", async (_, sends) => {
      const server = fakeServer();
      const record = await trying(server);
      const close = server.hold(keyOf(record));
      server.serve(CANCEL, cancelled);
      server.serve(NEW_RUN_READ, CANCELLED);
      record.module.stop();
      const LATER_RUN = id("104");
      const next = copies(server, () => json({ ...admitted, effect: { ...admitted.effect, run_id: LATER_RUN } }, 202));
      server.serve(`GET ${P}/agent-runs/${LATER_RUN}`, { ...DONE, run_id: LATER_RUN });
      if (sends) record.send({ message: "Later." });

      close.give(COMMITTED);
      await until(() => record.view().runId === (sends ? LATER_RUN : NEW_RUN) && record.view().run !== undefined);
      const turns = record.module.snapshot().reference?.history?.map(({ runId, status }) => [runId, status]);

      expect({ view: record.view(), turns, after: sends ? inputOf(next[0]).conversation : undefined,
        cancels: server.served.filter((name) => name === CANCEL).length, unexpected: server.unexpected }).toEqual({
        view: { ...SETTLED_VIEW, runId: sends ? LATER_RUN : NEW_RUN, run: sends ? "completed" : "cancelled" },
        turns: sends ? [[RUN, "completed"], [NEW_RUN, "cancelled"]] : [[RUN, "completed"]],
        after: sends ? { kind: "existing", conversation_id: CONVERSATION, after_run_id: NEW_RUN } : undefined,
        cancels: 1, unexpected: [] });
    });

  it.each<[string, (record: Handle) => void, object]>([
    ["`新对话`", (record) => record.module.newConversation(), { conversationId: CONVERSATION, choice: "new" }],
    ["the open of another Conversation", (record) => record.module.select(OTHER), { conversationId: OTHER,
      choice: undefined }],
  ])("works at %s as 停止, and shows there no Run of the message", async (_, act, expected) => {
    const server = fakeServer();
    const end = ends();
    const record = await trying(server, end.fields);
    server.serve(keyOf(record), COMMITTED);
    server.serve(CANCEL, cancelled);
    server.serve(NEW_RUN_READ, CANCELLED);
    serveOther(server);

    act(record);
    const atPress = [...end.seen];
    await until(() => server.served.includes(CANCEL) && record.view().opening === undefined);
    await quiet();
    const { reference, exitsLocked } = record.module.snapshot();

    expect({ atPress, conversationId: reference?.conversationId, choice: reference?.conversationChoice, exitsLocked,
      kept: record.storage.items.has(LEFT) }).toEqual({ atPress: ["returned"], ...expected, exitsLocked: false,
      kept: false });
  });

  it("closes no key at 停止 before the first copy of the message goes", async () => {
    const server = fakeServer();
    const record = await trying(server);
    const close = server.hold(keyOf(record));
    record.module.stop();
    const end = ends();
    record.send({ message: "Later.", ...end.fields });
    await until(() => close.state.asked);

    record.module.stop();
    const atPress = { ...facts(record), ends: [...end.seen] };
    close.give(CLOSED);
    await quiet();

    expect({ atPress, served: server.served.slice(2), unexpected: server.unexpected }).toEqual({
      atPress: { ...EARLIER, ends: ["returned"] }, served: [expect.stringContaining("/close")], unexpected: [] });
  });

  it.each<[string, Answer[], number]>([
    ["the first copy", [], 0], ["a later copy, because an earlier one can have a Run", [offline], 1],
  ])("closes the key after a refusal only of %s", async (_, before, closes) => {
    const server = fakeServer();
    const record = await settled(server);
    copies(server, ...before, commandProblem("conversation_busy", 422));
    const end = ends();
    record.send(end.fields);
    await until(() => server.served.includes(CREATE));
    server.serve(keyOf(record), CLOSED);
    if (before.length > 0) await pause(record);
    await until(() => !record.view().sending);
    await quiet();

    expect({ view: record.view(), ends: end.seen, unexpected: server.unexpected,
      closes: server.served.filter((name) => name.endsWith("/close")).length }).toEqual({
      view: { ...SETTLED_VIEW, status: REFUSED }, ends: ["returned"], unexpected: [], closes });
  });

  it("keeps the key of a stopped message after the end of the login, and closes it before the next message", async () => {
    const server = fakeServer();
    const record = await trying(server);
    server.serve(keyOf(record), commandProblem("authentication_required", 401), CLOSED);
    record.module.stop();
    await until(() => server.served.some((name) => name.endsWith("/close")));
    await quiet();
    const kept = record.storage.items.has(LEFT);
    copies(server, accepted);
    server.serve(NEW_RUN_READ, DONE_NEW);
    record.send();
    await until(() => record.view().run === "completed" && record.view().runId === NEW_RUN);

    expect({ kept, now: record.storage.items.has(LEFT), order: server.served.slice(-3).map((name) => name.split("/").at(-1)),
      unexpected: server.unexpected }).toEqual({ kept: true, now: false, order: ["close", "agent-runs", NEW_RUN],
      unexpected: [] });
  });

  it.each([["the first copy got no answer", offline, false], ["the first copy still waits", undefined, true]])(
    "goes on after a reload with the same key and the same request: %s", async (_, answer, waits) => {
      const server = fakeServer();
      const first = await settled(server);
      const held = gate();
      const sent = copies(server, answer ?? held.answer, accepted);
      server.serve(NEW_RUN_READ, DONE_NEW);
      first.send();
      await until(() => sent.length === 1 && (waits || first.timers.pending.size === 1));
      first.close();
      const again = begin(server, { storage: first.storage });
      const atStart = facts(again);
      held.give(admitted, 202);
      await until(() => again.view().run === "completed" && !again.view().sending);

      expect({ atStart, same: sent[0]!.key === sent[1]!.key && sent[0]!.body === sent[1]!.body, view: again.view(),
        cleared: again.cleared.length, copies: sent.length, timers: first.timers.pending.size,
        unexpected: server.unexpected }).toEqual({ atStart: TRYING, same: true, view: { ...SETTLED_VIEW, runId: NEW_RUN },
        cleared: 1, copies: 2, timers: 0, unexpected: [] });
    });

  // Two tabs can have one record when the browser copies a tab. The key gives one Run to both.
  it("sends one key from two pages with the same record", async () => {
    const server = fakeServer();
    const [left, right] = [fakeStorage(), fakeStorage()];
    const sent = copies(server, accepted, accepted);
    server.serve(NEW_RUN_READ, DONE_NEW, DONE_NEW);
    const tabs = [left, right].map((storage) => begin(server, { storage, record: UNANSWERED }));
    await until(() => tabs.every((tab) => tab.view().run === "completed"));

    expect({ keys: sent.map(({ key }) => key), runs: tabs.map((tab) => tab.view().runId),
      unexpected: server.unexpected }).toEqual({ keys: [id("132"), id("132")], runs: [NEW_RUN, NEW_RUN], unexpected: [] });
  });

  // Each kind of a send. After a reload, its record alone has the turn that shows again.
  const KINDS: [string, (record: Handle) => Partial<SendInput>][] = [
    ["a message with a Skill", () => ({ selected: SKILL_SELECTION })],
    ["the first message of a branch", (record) => { record.module.branch(RUN); return {}; }],
    ["a 重新生成 of the first of two versions", () => ({ message: "", regenerate: true })],
  ];
  it.each(KINDS.flatMap(([name, prepare]) => (["停止", "a refusal"] as const).map((end) => [name, end, prepare] as const)))(
    "shows the turn before %s again after a reload at %s, with no request", async (_, end, prepare) => {
      const server = fakeServer();
      server.serve(RUN_READ, { ...DONE, results: [{ kind: "answer", decision_id: id("111"), text: "Done." }] });
      const first = begin(server, { record: { ...STORED, versions: [RUN, OTHER_RUN], history: [] } });
      await until(() => first.view().run === "completed");
      const more = prepare(first);
      const facts = (record: Handle) => {
        const { reference, run, regenerable, branchOpen, exitsLocked } = record.module.snapshot();
        return { runId: reference?.runId, message: reference?.message, conversationId: reference?.conversationId,
          choice: reference?.conversationChoice, point: reference?.branchedFrom, versions: reference?.versions,
          history: reference?.history?.length, run: run?.status, regenerable, branchOpen, exitsLocked,
          sending: record.view().sending };
      };
      const before = facts(first);
      copies(server, offline, end === "停止" ? offline : commandProblem("conversation_busy", 422));
      first.send(more);
      await until(() => first.timers.pending.size === 1);
      const key = keyOf(first);
      first.close();
      const close = server.hold(key);
      const again = begin(server, { storage: first.storage });
      if (end === "停止") {
        await until(() => again.timers.pending.size === 1);
        again.module.stop();
      }
      await until(() => close.state.asked && !again.view().sending);
      const after = { ...facts(again), stored: stored(again.storage)?.runId };
      close.give(CLOSED);
      await until(() => !again.storage.items.has(LEFT));
      const next = more.regenerate === true ? undefined : copies(server, offline);
      if (next !== undefined) {
        again.send({ message: "Later." });
        await until(() => next.length === 1);
      }

      expect({ after, back: again.messagesBack, skills: again.skillsBack,
        next: next === undefined ? undefined : inputOf(next[0]).conversation, unexpected: server.unexpected }).toEqual({
        after: { ...before, stored: RUN }, back: more.regenerate === true ? [] : ["Next."],
        skills: more.selected === undefined ? [] : ["dialogue-style-guide"],
        next: next === undefined ? undefined : before.choice === "branch" ? { kind: "branch", run_id: RUN }
          : { kind: "existing", conversation_id: CONVERSATION, after_run_id: RUN }, unexpected: [] });
    });

  it("closes the key of a stopped message after a reload", async () => {
    const server = fakeServer();
    const first = await trying(server);
    const close = keyOf(first);
    server.serve(close, () => new Promise(() => {}), CLOSED);
    first.module.stop();
    await until(() => server.served.includes(close));
    first.close();
    server.serve(RUN_READ, DONE);
    const again = begin(server, { storage: first.storage });
    await until(() => !again.storage.items.has(LEFT) && again.view().run === "completed");

    expect({ view: again.view(), unexpected: server.unexpected }).toEqual({ view: SETTLED_VIEW, unexpected: [] });
  });

  it("gives back the message of a record of an earlier release, which has no request to send again", async () => {
    const server = fakeServer();
    const { request: _, ...record } = UNANSWERED;
    const again = begin(server, { record });
    await quiet();

    expect({ view: again.view(), back: again.messagesBack, stored: stored(again.storage), served: server.served })
      .toEqual({ view: { ...SETTLED_VIEW, runId: undefined, conversationId: undefined, run: undefined },
        back: ["Help."], stored: null, served: [] });
  });

  // The candidates of the replaced versions stay away until the key has its outcome, because the Server can have closed
  // them before (ADR 0139).
  it.each<[string, object, boolean, boolean, boolean]>([
    ["the key is closed", CLOSED, false, false, false],
    ["the Server has its Run", COMMITTED, false, false, true],
    ["the key is closed after a reload", CLOSED, true, false, false],
    ["the Server has its Run after a reload", COMMITTED, true, false, true],
    ["the key is closed after the open of another Conversation", CLOSED, false, true, false],
    ["the Server has its Run after the open of another Conversation", COMMITTED, false, true, true],
  ])("shows the earlier version again at 停止 of a 重新生成, and hides its candidates until %s",
    async (_, answer, reloads, leaves, admits) => {
      const server = fakeServer();
      const first = await settled(server);
      copies(server, offline);
      first.send({ message: "", regenerate: true });
      await until(() => first.timers.pending.size === 1);
      const key = keyOf(first);
      const hidden = [replacedVersions(first.module.snapshot())];
      if (reloads) server.serve(key, () => new Promise(() => {}));
      const close = reloads ? undefined : server.hold(key);
      server.serve(CANCEL, cancelled);
      server.serve(NEW_RUN_READ, CANCELLED);

      if (leaves) {
        serveOther(server);
        first.module.select(OTHER);
      } else first.module.stop();
      const atPress = facts(first);
      hidden.push(replacedVersions(first.module.snapshot()));
      let record = first;
      let late = close;
      if (reloads) {
        await until(() => server.served.includes(key));
        first.close();
        server.serve(RUN_READ, DONE);
        late = server.hold(key);
        record = begin(server, { storage: first.storage, start: false });
        hidden.push(replacedVersions(record.module.snapshot()));
        record.module.start();
      }
      await until(() => late!.state.asked && !record.view().sending && record.view().opening === undefined);
      late!.give(answer);
      await until(() => replacedVersions(record.module.snapshot()) === undefined);
      const snapshot = record.module.snapshot();

      expect({ hidden, atPress: leaves ? EARLIER : atPress, admitted: admittedOutcome(snapshot, [RUN]),
        runId: snapshot.reference?.runId, back: record.messagesBack }).toEqual({
        hidden: hidden.map(() => [RUN]), atPress: EARLIER, admitted: admits,
        runId: leaves ? OTHER_RUN : admits ? NEW_RUN : RUN, back: [] });
    });

  // Two tabs with one record: the first one stops the message.
  it.each<[string, Answer, object]>([
    ["closed the key", commandProblem("command_not_applied", 422),
      { view: { ...SETTLED_VIEW, runId: undefined, conversationId: undefined, run: undefined }, back: ["Help."] }],
    ["cancelled the Run", accepted, { view: { ...SETTLED_VIEW, runId: NEW_RUN, run: "cancelled" }, back: [] }],
  ])("tells nothing wrong in the other tab after a 停止 that %s, and takes its next message", async (_, answer, expected) => {
    const server = fakeServer();
    copies(server, offline, offline, answer);
    const tabs = [0, 1].map(() => begin(server, { record: UNANSWERED })) as [Handle, Handle];
    await until(() => tabs.every((tab) => tab.timers.pending.size === 1));
    server.serve(keyOf(tabs[0]), answer === accepted ? COMMITTED : CLOSED, CLOSED);
    server.serve(CANCEL, cancelled);
    server.serve(NEW_RUN_READ, CANCELLED, CANCELLED);
    tabs[0].module.stop();
    await until(() => !tabs[0].storage.items.has(LEFT));

    await pause(tabs[1]);
    await until(() => !tabs[1].view().sending);
    await until(() => !tabs[1].storage.items.has(LEFT));
    const after = { view: tabs[1].view(), back: tabs[1].messagesBack };
    const LATER_RUN = id("104");
    copies(server, () => json({ ...admitted, effect: { ...admitted.effect, run_id: LATER_RUN } }, 202));
    server.serve(`GET ${P}/agent-runs/${LATER_RUN}`, { ...DONE, run_id: LATER_RUN });
    const sent = tabs[1].send({ message: "Later." });
    await until(() => tabs[1].view().run === "completed");

    expect({ first: tabs[0].messagesBack, after, sent, runId: tabs[1].view().runId, unexpected: server.unexpected })
      .toEqual({ first: ["Help."], after: expected, sent: true, runId: LATER_RUN, unexpected: [] });
  });

  it("gives the first message of a new Conversation back at 停止 after a reload, and shows its cancelled Run", async () => {
    const server = fakeServer();
    copies(server, offline);
    server.serve(NEW_KEY(id("132")), COMMITTED);
    server.serve(CANCEL, cancelled);
    server.serve(NEW_RUN_READ, CANCELLED);
    const again = begin(server, { record: UNANSWERED });
    await until(() => again.timers.pending.size === 1);
    again.module.stop();
    const atPress = [...again.messagesBack];
    await until(() => !again.storage.items.has(LEFT));

    expect({ atPress, back: again.messagesBack, view: again.view(), unexpected: server.unexpected }).toEqual({
      atPress: ["Help."], back: ["Help."], view: { ...SETTLED_VIEW, runId: NEW_RUN, run: "cancelled" }, unexpected: [] });
  });

  // With no earlier turn, nothing of the record tells the new view from the view of the message.
  it.each<[string, (record: Handle) => void, boolean]>([
    ["at `新对话`", (record) => record.module.newConversation(), false],
    ["at 停止 and then `新对话`", (record) => { record.module.stop(); record.module.newConversation(); }, false],
    ["at 停止, `新对话`, and a reload", (record) => { record.module.stop(); record.module.newConversation(); }, true],
  ])("shows no Run of the first message of the Project in the new view %s", async (_, act, reloads) => {
    const server = fakeServer();
    const first = begin(server);
    copies(server, offline);
    first.send();
    await until(() => first.timers.pending.size === 1);
    const key = keyOf(first);
    if (reloads) server.serve(key, () => new Promise(() => {}));
    let close = reloads ? undefined : server.hold(key);
    act(first);
    if (reloads) {
      await until(() => server.served.includes(key));
      first.close();
    }
    close ??= server.hold(key);
    server.serve(CANCEL, cancelled);
    server.serve(NEW_RUN_READ, CANCELLED);
    const record = reloads ? begin(server, { storage: first.storage }) : first;
    await until(() => close.state.asked);
    close.give(COMMITTED);
    await until(() => !record.storage.items.has(LEFT));
    await quiet();
    const next = copies(server, offline);
    record.send({ message: "Later." });
    await until(() => next.length === 1);

    expect({ conversation: inputOf(next[0]).conversation, history: record.module.snapshot().reference?.history,
      unexpected: server.unexpected }).toEqual({ conversation: { kind: "new" }, history: [], unexpected: [] });
  });

  // The page takes the cancelled Run as the last turn, with or without an earlier turn, so the next message follows it.
  it.each([
    ["a reload", true, true], ["the end of the login and a reload", true, true, 401],
    ["the end of the login", true, false, 401], ["a reload, with no earlier turn", false, true],
    ["a wait for the read of its Run", true, false],
  ] as const)("sends the next message after the Run of a stopped message after %s", async (_, earlier, reloads, refusal?: 401) => {
    const server = fakeServer();
    const first = earlier ? await settled(server) : begin(server);
    copies(server, offline);
    first.send();
    await until(() => first.timers.pending.size === 1);
    const key = keyOf(first);
    if (refusal !== undefined) server.serve(key, commandProblem("authentication_required", refusal));
    else if (reloads) server.serve(key, () => new Promise(() => {}));
    first.module.stop();
    await until(() => server.served.includes(key) || !reloads);
    await quiet();
    server.serve(key, COMMITTED);
    server.serve(CANCEL, cancelled);
    const read = server.hold(NEW_RUN_READ);
    let record = first;
    if (reloads) {
      first.close();
      if (earlier) server.serve(RUN_READ, DONE);
      record = begin(server, { storage: first.storage });
      await until(() => record.view().runId === NEW_RUN);
    }
    const next = copies(server, offline);
    const sent = record.send({ message: "Later." });
    await until(() => next.length === 1);
    const waited = read.state.answered;
    read.give(CANCELLED);
    await quiet();
    const turns = record.module.snapshot().reference?.history?.map(({ runId, status }) => [runId, status]);

    expect({ sent, waited, conversation: inputOf(next[0]).conversation, turns }).toEqual({ sent: true, waited: false,
      conversation: { kind: "existing", conversation_id: CONVERSATION, after_run_id: NEW_RUN },
      turns: [...earlier ? [[RUN, "completed"]] : [], [NEW_RUN, "cancelled"]] });
  });

  it.each([["waits", true], ["does not wait", false]])(
    "shows the answer of a stopped message whose Run ended before the cancellation, when the next message %s", async (_, waits) => {
      const server = fakeServer();
      const record = await trying(server);
      const close = server.hold(keyOf(record));
      server.serve(CANCEL, { ...cancelled, effect: { kind: "conflicted", reason: "terminal_run" } });
      const read = server.hold(NEW_RUN_READ);
      record.module.stop();
      const next = copies(server, offline);
      if (waits) record.send({ message: "Later." });
      close.give(COMMITTED);
      await until(() => read.state.asked);
      const during = record.module.snapshot().run?.status;
      if (waits) await until(() => next.length === 1);
      read.give(DONE_NEW);
      await quiet();
      const { reference, run } = record.module.snapshot();

      expect({ during, turn: waits ? reference?.history?.at(-1)?.run : run, after: waits && inputOf(next[0]).conversation })
        .toEqual({ during: undefined, turn: DONE_NEW,
          after: waits && { kind: "existing", conversation_id: CONVERSATION, after_run_id: NEW_RUN } });
    });

  it.each<[string, (record: Handle) => void]>([["shows", () => {}],
    ["shows, and the next message waits for it", (record) => { record.send({ message: "Later." }); }],
    ["does not show after `新对话`", (record) => record.module.newConversation()]])(
    "gives the suggestion of the cancelled Run of a stopped message to the editor when the Run %s", async (_, act) => {
      const server = fakeServer();
      const record = await trying(server);
      const close = server.hold(keyOf(record));
      server.serve(CANCEL, cancelled);
      server.serve(NEW_RUN_READ, { ...REVISED, run_id: NEW_RUN, status: "cancelled" });
      server.serve(PROPOSAL_READ, SOURCE);
      record.module.stop();
      copies(server, offline);
      act(record);
      close.give(COMMITTED);
      await until(() => record.located.length > 0);

      expect({ located: record.located, unexpected: server.unexpected }).toEqual({ located: [PROPOSAL], unexpected: [] });
    });

  it("counts the cancelled version of a stopped 重新生成 in the next 重新生成 that waits for it", async () => {
    const server = fakeServer();
    const record = await settled(server);
    copies(server, offline);
    record.send({ message: "", regenerate: true });
    await until(() => record.timers.pending.size === 1);
    const close = server.hold(keyOf(record));
    server.serve(CANCEL, cancelled);
    server.serve(NEW_RUN_READ, CANCELLED);
    record.module.stop();
    const LATER_RUN = id("104");
    const next = copies(server, () => json({ ...admitted, effect: { ...admitted.effect, run_id: LATER_RUN } }, 202));
    server.serve(`GET ${P}/agent-runs/${LATER_RUN}`, { ...DONE, run_id: LATER_RUN });
    record.send({ message: "", regenerate: true });
    close.give(COMMITTED);
    await until(() => record.view().run === "completed" && record.view().runId === LATER_RUN);
    await quiet();

    expect({ versions: record.module.snapshot().reference?.versions, conversation: inputOf(next[0]).conversation,
      unexpected: server.unexpected }).toEqual({ versions: [RUN, NEW_RUN, LATER_RUN],
      conversation: { kind: "version", conversation_id: CONVERSATION, run_id: NEW_RUN }, unexpected: [] });
  });

  // A refusal of the close tells nothing about the key (the protocol document, 5.2).
  it.each([[401, "authentication_required"], [403, "request_site_refused"], [404, "resource_unavailable"],
    [409, "idempotency_binding_conflict"]])("sends no message and shows no hidden candidate while the key of a stopped "
    + "重新生成 is not known after the status %s", async (status, code) => {
    const server = fakeServer();
    const record = await settled(server);
    copies(server, offline);
    record.send({ message: "", regenerate: true });
    await until(() => record.timers.pending.size === 1);
    const key = keyOf(record);
    server.serve(key, commandProblem(code, status), CLOSED);
    record.module.stop();
    const end = ends();
    record.send(end.fields);
    await until(() => end.seen.length > 0);
    const during = { ends: [...end.seen], hidden: replacedVersions(record.module.snapshot()), view: record.view(),
      kept: record.storage.items.has(LEFT), asked: server.served.filter((name) => name === key).length };
    const next = copies(server, offline);
    record.send();
    await until(() => next.length === 1);

    expect({ during, after: replacedVersions(record.module.snapshot()), unexpected: server.unexpected }).toEqual({
      during: { ends: ["returned"], hidden: [RUN], view: { ...SETTLED_VIEW, status: SEND_FAILED }, kept: true, asked: 1 },
      after: undefined, unexpected: [] });
  });

  // ADR 0166: another tab edits the Project, so this tab only leaves its view.
  it.each<[string, (record: Handle) => void]>([["`新对话`", (record) => record.module.newConversation()],
    ["the open of another Conversation", (record) => record.module.select(OTHER)]])(
    "ends no message of the tab that edits at %s in a read-only tab", async (_, act) => {
      const server = fakeServer();
      const record = await trying(server);
      serveOther(server);
      let free = () => {};
      await new Promise<void>((held) => {
        void navigator.locks.request(projectEditLock(scope.project_id), () => {
          held();
          return new Promise<void>((resolve) => { free = resolve; });
        });
      });
      await askToEdit(scope.project_id);
      try {
        act(record);
        await quiet();
        expect({ sending: record.view().sending, timers: record.timers.pending.size, kept: record.storage.items.has(LEFT),
          commands: server.served.filter((name) => name.startsWith("POST")).length, unexpected: server.unexpected })
          .toEqual({ sending: false, timers: 0, kept: false, commands: 1, unexpected: [] });
      } finally {
        leaveEdit(scope.project_id);
        free();
      }
    });

  const CANCEL_RUN = `POST ${P}/agent-runs/${RUN}/cancel`;
  const STOPPED = { run_id: RUN, conversation_id: CONVERSATION };
  /** The record while the Run of 停止 works, and the answer to 停止. */
  async function stoppedRun(server: Server) {
    server.serve(RUN_READ, WORKING);
    server.watched();
    const record = begin(server, { record: STORED });
    await until(() => server.watch.watches.length === 1);
    const cancel = server.hold(CANCEL_RUN);
    record.module.stopRun(STOPPED);
    return { record, cancel };
  }

  it("lets a message wait only while the Run works after 停止", async () => {
    const server = fakeServer();
    server.serve(RUN_READ, WORKING);
    server.watched();
    const record = begin(server, { record: STORED });
    await until(() => server.watch.watches.length === 1);
    const waits = () => {
      const release = record.hold();
      release?.();
      return { stopping: record.module.snapshot().stopping, waits: release !== undefined, sends: record.send() };
    };
    const works = waits();
    const cancel = server.hold(CANCEL_RUN);
    record.module.stopRun(STOPPED);
    const stops = waits();
    cancel.give({ schema_id: "storyos.problem.v1", code: "resource_unavailable", message: "Not found." }, 404);
    await until(() => !record.module.snapshot().stopping);

    expect({ works, stops, refused: waits(), unexpected: server.unexpected }).toEqual({
      works: { stopping: false, waits: false, sends: false }, stops: { stopping: true, waits: true, sends: false },
      refused: { stopping: false, waits: false, sends: false }, unexpected: [] });
  });

  it.each<[string, (record: Handle) => void]>([["`新对话`", (record) => record.module.newConversation()],
    ["`历史对话`", (record) => record.module.select(OTHER)]])(
    "gives the suggestion of a stopped Run to the editor when %s left it before its end", async (_, leave) => {
      const server = fakeServer();
      const { record, cancel } = await stoppedRun(server);
      server.hold(OPEN(OTHER));
      server.serve(RUN_READ, { ...REVISED, status: "cancelled" });
      server.serve(PROPOSAL_READ, SOURCE);
      const returned: string[] = [];
      record.hold({ onReturned: () => { returned.push("back"); } });
      leave(record);
      cancel.give({ ...cancelled, effect: { ...cancelFixture.effect, run_id: RUN } });
      await until(() => record.located.length > 0);

      expect({ returned, located: record.located, unexpected: server.unexpected }).toEqual({ returned: ["back"],
        located: [PROPOSAL], unexpected: [] });
    });

  // The author stops a live Run and sends the next message at once. Its first copy gets no answer.
  it("sends the message after a stopped Run again with the same place after that Run, and shows its Run", async () => {
    const server = fakeServer();
    server.serve(RUN_READ, { ...DONE, status: "claimed", decision: { kind: "absent" } },
      { ...DONE, status: "cancelled", decision: { kind: "absent" } });
    server.serve(NEW_RUN_READ, DONE_NEW);
    const record = begin(server, { record: STORED });
    await until(() => record.view().run === "claimed");
    const control = record.module.runControl(RUN);
    await control.refresh();
    const sent = copies(server, offline, accepted);
    const started = record.send();
    await pause(record);
    await until(() => record.view().run === "completed");

    expect({ started, places: sent.map((copy) => inputOf(copy).conversation), same: sent[0]!.key === sent[1]!.key
      && sent[0]!.body === sent[1]!.body, view: record.view() }).toEqual({ started: true,
      places: Array(2).fill({ kind: "existing", conversation_id: CONVERSATION, after_run_id: RUN }), same: true,
      view: { ...SETTLED_VIEW, runId: NEW_RUN } });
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
  await until(() => (mode !== "throws" && (place === "subscriber at the start" || place === "onNewExchange"
    || (["subscriber at the record", "onRecorded"].includes(place) && server.served.includes(CREATE))))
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

const SENT = [RUN_READ, CREATE];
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
// the end, the memory and the stored record stay, and the next module sends the request of a send again.
const CALLBACKS: [string, (server: Server, mode: Mode) => Promise<object>, object, object][] = [
  ["a subscriber at the start of a send", (server, mode) => sendStep(server, mode, "subscriber at the start"),
    ADMITTED, { ...ANSWERED, served: [RUN_READ] }],
  ["a subscriber at the record of a send", (server, mode) => sendStep(server, mode, "subscriber at the record"),
    ADMITTED, { ...ADMITTED, runId: undefined, run: undefined, stored: undefined, served: SENT }],
  // The panel shows the exchange of a send at its start (ADR 0123).
  ["`onNewExchange` at the start of a send", (server, mode) => sendStep(server, mode, "onNewExchange"),
    ADMITTED, { ...ANSWERED, served: [RUN_READ] }],
  ["`onRecorded`", (server, mode) => sendStep(server, mode, "onRecorded"),
    ADMITTED, { ...ADMITTED, runId: undefined, run: undefined, stored: undefined, served: SENT }],
  ["a subscriber at the admission", (server, mode) => sendStep(server, mode, "subscriber at the admission"),
    ADMITTED, { ...ADMITTED, run: undefined }],
  ["`clearDraft` of the admission", (server, mode) => sendStep(server, mode, "clearDraft"),
    ADMITTED, { ...ADMITTED, run: undefined }],
  ["`onAdmitted`", (server, mode) => sendStep(server, mode, "onAdmitted"), ADMITTED, { ...ADMITTED, run: undefined }],
  ["a subscriber at a Run answer", (server, mode) => answerStep(server, mode, "subscriber at the answer"),
    ANSWERED, ANSWERED],
  ["`onAnswer`", (server, mode) => answerStep(server, mode, "onAnswer"), ANSWERED, ANSWERED],
  ["`onOpenedProposal`", (server, mode) => answerStep(server, mode, "onOpenedProposal"),
    { ...ANSWERED, served: [RUN_READ, PROPOSAL_READ] }, { ...ANSWERED, served: [RUN_READ, PROPOSAL_READ] }],
  ["`onOpenedProposal` of a Proposal with no source read, at a Run answer",
    (server, mode) => answerStep(server, mode, "onOpenedProposal with no read"),
    { ...ANSWERED, seen: ["completed"] }, { ...ANSWERED, seen: ["completed"] }],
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
    const result = { ...ANSWERED, status, returned: 1, served: SENT };
    return [`\`onReturned\` of ${place}`, (server, mode) => returnStep(server, mode, place), result, result];
  }),
  ["`onNewExchange` of a held message", (server, mode) => holdStep(server, mode, "onNewExchange"),
    { ...ANSWERED, shown: "Next." }, { ...ANSWERED, shown: "Next." }],
  ["`onReturned` of a held message at an open", (server, mode) => holdStep(server, mode, "onReturned"),
    { ...OPENED, shown: undefined }, { ...ANSWERED, shown: undefined }],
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

  it("calls `onRecorded` and no later `onNewExchange` after a subscriber ends the module at the record of a send",
    async () => {
      const server = fakeServer();
      const record = await settled(server);
      server.serve(CREATE, accepted);
      const calls: string[] = [];
      record.hooks.onNewExchange = () => { calls.push("onNewExchange"); };
      subscriber(record, acting("ends the module", () => record), (shown) => shown.reference?.message === "Next.");
      record.send({ onRecorded: () => { calls.push("onRecorded"); } });
      await until(() => calls.length === 2);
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
    record.send();
    await until(() => !record.view().sending);

    expect({ view: record.view(), served: server.served, unexpected: server.unexpected }).toEqual({
      view: { ...SETTLED_VIEW, status: SEND_FAILED }, served: [RUN_READ], unexpected: [] });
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
  // The send of an earlier page view goes on in place of the address.
  ["the stored record has no answer yet", async (server) => {
    server.serve(CREATE, accepted);
    server.serve(NEW_RUN_READ, DONE_NEW);
    const record = begin(server, { record: UNANSWERED });
    record.module.openAddressed(OTHER);
    await until(() => record.view().run === "completed");
    await quiet();
    return addressed(record, server);
  }, { conversationId: CONVERSATION, status: "", served: [CREATE, NEW_RUN_READ], unexpected: [] }],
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

  // The Server refuses a version of the turn of a Run in work (`conversation_busy`), but not of a Run that stopped with no
  // result (#2656).
  const SUCCESSOR = { kind: "present", recovery_id: id("120"), disposition: "paused", pause_reason: "budget_insufficient",
    predecessor_model_attempt_id: id("121"), model_invocation_id: id("122"), predecessor_fenced: true,
    allowance_consumed: true, predecessor_usage_kind: "reported", predecessor_reservation_released: true,
    successor_settles_predecessor: false, supplies_tool_call: false, advances_predecessor_continuation: false,
    reuses_changed_context: false };
  it.each([["queued", runRead("queued")], ["claimed", runRead("claimed")],
    ["waiting with no result", runRead("waiting")],
    ["paused with a successor", runRead("paused", { unknown_create_successor: SUCCESSOR })]] as const)(
    "offers 重新生成 for a Run only when it does not work: a Run that is %s", async (name, run) => {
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
        ...name === "queued" || name === "claimed" ? { regenerable: false, result: undefined }
          : { regenerable: true, result: NO_RESULT_SENTENCE }, unexpected: [] });
    });

  it.each([["waiting with no result", runRead("waiting")],
    ["paused with a successor", runRead("paused", { unknown_create_successor: SUCCESSOR })],
    ["cancelled", runRead("cancelled")]] as const)(
    "sends the next message in the same Conversation after a Run that is %s (#2656)", async (_, run) => {
      const server = fakeServer();
      server.serve(RUN_READ, run);
      const record = begin(server, { record: STORED });
      await until(() => server.served.includes(RUN_READ) && record.view().run === run.status);
      let conversation: unknown;
      server.serve(CREATE, (init: RequestInit | undefined) => {
        const body = JSON.parse(String(init?.body)) as { create_agent_run_input: { conversation: unknown } };
        conversation = body.create_agent_run_input.conversation;
        return json(admitted, 202);
      });
      server.serve(NEW_RUN_READ, DONE_NEW);

      const sent = record.send();
      await until(() => record.view().run === "completed" && record.view().runId === NEW_RUN);

      expect({ sent, conversation, unexpected: server.unexpected }).toEqual({ sent: true,
        conversation: { kind: "existing", conversation_id: CONVERSATION, after_run_id: RUN }, unexpected: [] });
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
  // A record with no key, as a branch view has.
  const { idempotencyKey: _key, ...KEYLESS } = { ...SHOWN, correlationId: id("402") };
  const { runId: _run, ...RUNLESS } = KEYLESS;
  /** The facts of a record that the panel shows: its identity, its Run, its point, and the Runs of its earlier turns. */
  const shape = (reference: RequestReference | null | undefined) => reference == null ? undefined : {
    newIdentity: reference.correlationId !== STORED.correlationId, key: reference.idempotencyKey,
    runId: reference.runId, conversationId: reference.conversationId,
    choice: reference.conversationChoice, branchedFrom: reference.branchedFrom, shownRun: reference.shownRun?.run_id,
    turns: (reference.history ?? []).map((exchange) => `${exchange.runId}@${exchange.conversationId}`) };
  const viewAt = (runId: string, conversationId: string, turns: string[]) => ({ newIdentity: true, key: undefined,
    runId, conversationId, choice: "branch", branchedFrom: { conversationId, runId },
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
      requests: [CREATE, NEW_RUN_READ],
      shown: { newIdentity: true, key: expect.stringMatching(/^[0-9a-f-]{36}$/),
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
    ["of another record with a shown Run of another turn", { ...SHOWN, shownRun: answer(PRIOR, CONVERSATION) }],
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
  it.each(["a send that the Server admits", "a message that waits for the save"] as const)(
    "opens no address after %s of the first message of a stored view before its Run read ended", async (order) => {
      const server = fakeServer();
      const record = await settled(server);
      record.module.branch(PRIOR);
      record.close();
      const reading = server.hold(read(PRIOR));
      const reloaded = begin(server, { storage: record.storage });
      reloaded.module.openAddressed(ADDRESSED);
      await until(() => reading.state.asked);
      if (order === "a send that the Server admits") {
        server.serve(CREATE, () => json(branchAdmitted, 202));
        server.serve(NEW_RUN_READ, answer(NEW_RUN, BRANCH));
      }
      const view = shape(reloaded.module.snapshot().reference);

      if (order === "a message that waits for the save") reloaded.hold();
      else reloaded.send();
      reading.give(answer(PRIOR, CONVERSATION));
      await until(() => server.served.includes(read(PRIOR)));
      if (order === "a send that the Server admits") {
        await until(() => reloaded.view().runId === NEW_RUN && reloaded.view().run === "completed");
      }
      await quiet();

      const now = reloaded.module.snapshot();
      expect({ runId: now.reference?.runId, view: shape(now.reference) === undefined ? undefined
        : JSON.stringify(shape(now.reference)) === JSON.stringify(view), held: now.shownSend !== undefined,
      status: reloaded.view().status, unexpected: server.unexpected }).toEqual(
        order === "a send that the Server admits"
          ? { runId: NEW_RUN, view: false, held: false, status: "", unexpected: [] }
          : { runId: PRIOR, view: true, held: true, status: "", unexpected: [] });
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
        shown: { newIdentity: true, key: undefined, runId: NEW_RUN, conversationId: BRANCH,
          choice: undefined, branchedFrom: { conversationId: CONVERSATION, runId: RUN }, shownRun: undefined,
          turns: [`${RUN}@${CONVERSATION}`] }, unexpected: [] });
    });
});
