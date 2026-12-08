import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";

import type { GetAgentRunResponse } from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import {
  createAssistantRequestRecord, SEND_FAILED_SENTENCE, type RequestReference, type SendInput,
} from "../../src/assistant-request-record.ts";
import { runWatchFake } from "../browser-source/run-watch-fake.ts";

// The order cases of the request record of the assistant panel (#2150), with no browser: a fake Server that answers
// when the test selects, a fake browser storage, a fake page, and fake timers.
const fixture = <Value>(name: string): Value => JSON.parse(readFileSync(
  new URL(`../../../../generated/golden-wire/storyos-public-release-1/${name}`, import.meta.url), "utf8")) as Value;
const agentRun = fixture<GetAgentRunResponse>("get-agent-run.json");
const conversation = fixture<{ runs: object[] }>("get-project-conversation.json");
const created = fixture<{ effect: object }>("create-agent-run.json");
const tree = fixture<{ snapshot: object }>("get-manuscript-tree.json");
const proposal = fixture<{ proposal: object }>("get-proposal.json");

const id = (suffix: string) => `018f0000-0000-7001-8000-000000215${suffix}`;
const scope = { owner_user_id: id("001"), project_id: id("002") };
const CHAPTER = id("003");
const [RUN, OTHER_RUN, NEW_RUN] = [id("101"), id("102"), id("103")];
const [CONVERSATION, OTHER] = [id("201"), id("202")];
const PROPOSAL = id("301");
const P = `/api/v1/projects/${scope.project_id}`;
const RUN_READ = `GET ${P}/agent-runs/${RUN}`;
const WATCH = `${RUN_READ}/watch`;
const ACTIVITY = `GET ${P}/activity`;
const TREE = `GET ${P}/manuscript/tree`;
const CHALLENGE = `POST ${P}/anti-forgery-challenges`;
const CREATE = `POST ${P}/agent-runs`;
const NEW_RUN_READ = `GET ${P}/agent-runs/${NEW_RUN}`;
const OPEN = (conversationId: string) => `GET ${P}/conversations/${conversationId}`;
const OTHER_RUN_READ = `GET ${P}/agent-runs/${OTHER_RUN}`;
const PROPOSAL_READ = `GET ${P}/proposals/${PROPOSAL}`;
const OPEN_FAILED = "无法打开这段对话，请稍后再试。";
const REFUSED = "本次请求未被接收。请检查当前章节和写作助手状态。";

const json = (body: object, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const runRead = (status: GetAgentRunResponse["status"], fields: object = {}) => ({ ...agentRun, project_scope: scope,
  run_id: RUN, conversation_id: CONVERSATION, status, decision: { kind: "absent" }, ...fields });
const WORKING = runRead("claimed");
const DONE = runRead("completed", { decision: { kind: "advisory", decision_id: id("111"), selected: true,
  text: "Done.", continuation: { kind: "absent" } } });
// A settled Run with one change that revised `PROPOSAL`. The module reads the Proposal for its source.
const REVISED = runRead("completed", { decision: { kind: "prose_change", decision_id: id("112"), selected: true,
  text: "Kept.", producer_input: "[]", continuation: { kind: "absent" }, authoritative: false,
  opened_proposal: { kind: "absent" }, locations: [{ chapter_id: CHAPTER, manuscript_block_id: id("113"),
    base_authoritative_revision_id: id("114"), candidate_text: "Revised.", explanation: "Keep.", current: null,
    outcome: { kind: "revised", proposal_id: PROPOSAL, operation_id: id("115"), revision_id: id("116"),
      validation_receipt_id: id("117"), prior_revision_id: id("118") } }] } });
const SOURCE = { ...proposal, project_scope: scope, proposal: { ...proposal.proposal, proposal_id: PROPOSAL,
  source: { kind: "agent_run_decision", run_id: RUN, decision_id: id("112") } } };
/** The read of a Conversation with one settled Run, `runId`. */
const conversationRead = (conversationId: string, runId: string) => ({ ...conversation, project_scope: scope,
  conversation_id: conversationId, completeness: "complete",
  runs: [{ ...conversation.runs[0], run_id: runId, chapter_id: CHAPTER, author_message: "Earlier." }] });
const otherRun = runRead("completed", { run_id: OTHER_RUN, conversation_id: OTHER, decision: DONE.decision });
const treeRead = { ...tree, project_scope: scope, snapshot: { ...tree.snapshot, project_scope: scope } };
const admitted = { ...created, project_scope: scope, conversation_id: CONVERSATION,
  effect: { ...created.effect, run_id: NEW_RUN, conversation_id: CONVERSATION } };
const challenge = fixture<object>("create-project-command-challenge.json");

type Answer = (init: RequestInit | undefined) => Response | Promise<Response>;
const accepted: Answer = () => json(admitted, 202);
/** An answer that comes when the test gives it. A late answer comes also after the abort of its request. */
function gate() {
  let give: (answer: () => Response) => void = () => {};
  const given = new Promise<() => Response>((resolve) => { give = resolve; });
  const state = { asked: false, aborted: false };
  const answer: Answer = async (init) => {
    state.asked = true;
    init?.signal?.addEventListener("abort", () => { state.aborted = true; });
    return (await given)();
  };
  return { answer, give: (body: object, status = 200) => give(() => json(body, status)), state };
}

/**
 * A fake Server of the Project. It answers each request with the next answer of its queue for that exact request, and
 * records it. It records and throws on each other request.
 */
function fakeServer() {
  const queues = new Map<string, Answer[]>();
  const served: string[] = [];
  const unexpected: string[] = [];
  const watch = runWatchFake();
  const fetchImpl: typeof fetch = async (input, init) => {
    const name = `${init?.method ?? "GET"} ${new URL(input instanceof Request ? input.url : String(input)).pathname}`;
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
    serve(name: string, ...answers: (Answer | object)[]) {
      queues.set(name, [...queues.get(name) ?? [],
        ...answers.map((answer) => typeof answer === "function" ? answer as Answer : () => json(answer))]);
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

/** Lets each answer that the test gave reach the module. */
const settle = async () => {
  for (let turn = 0; turn < 30; turn += 1) await new Promise((resolve) => setImmediate(resolve));
};

/** A stored record whose admission answer was lost: the module searches the Activity for its Run ID. */
const SEARCH: RequestReference = { scope, message: "Help.", chapterId: CHAPTER, correlationId: id("131"),
  idempotencyKey: id("132"), snapshotId: id("133") };
const STORED: RequestReference = { ...SEARCH, runId: RUN, conversationId: CONVERSATION };
const opened: { close: () => void }[] = [];
afterEach(() => { for (const record of opened.splice(0)) record.close(); });

/** Starts a module on `server` with the record `record` in the storage. */
function begin(server: Server, { record, storage = fakeStorage() }: { record?: RequestReference;
  storage?: Storage } = {}) {
  if (record !== undefined) storage.items.set(KEY, JSON.stringify(record));
  const events = new EventTarget();
  const timers = fakeTimers();
  const located: string[] = [];
  const module = createAssistantRequestRecord({ scope, baseUrl: "http://storyos.test", fetchImpl: server.fetchImpl,
    cryptoImpl: crypto, timers, page: { sessionStorage: storage, addEventListener: events.addEventListener.bind(events),
      removeEventListener: events.removeEventListener.bind(events) },
    onAnswer: () => {}, onOpenedProposal: (locator) => located.push(locator.proposalId), onNewExchange: () => {},
    clearDraft: () => {} });
  module.start();
  const handle = {
    module, storage, timers, located,
    page: (event: "pagehide" | "pageshow") => events.dispatchEvent(new Event(event)),
    close: () => module.close(),
    /** What the panel shows: the Run and the Conversation of the record, the shown Run status, and the status. */
    view: () => {
      const { reference, run, status, sending, opening } = module.snapshot();
      return { runId: reference?.runId, conversationId: reference?.conversationId, run: run?.status, status, sending,
        opening: opening?.conversationId };
    },
    send: (fields: Partial<SendInput> = {}) => module.send({ message: "Next.", chapterId: CHAPTER, canSubmit: true,
      available: true, model: undefined, chosen: undefined, references: { references: [], labels: [], keys: [] },
      selected: undefined, onAdmitted: () => {}, onRecorded: undefined, onRefused: async () => {}, ...fields }),
  };
  opened.push(handle);
  return handle;
}

/** Each thing that can be in progress while the record is not settled, and the start of it. */
const UNSETTLED = {
  "a Run read": async (server: Server) => {
    const held = server.hold(RUN_READ);
    const record = begin(server, { record: STORED });
    await settle();
    return { record, give: () => held.give(DONE), aborted: () => held.state.aborted, again: { read: RUN_READ, answer: DONE } };
  },
  "the search of the Run ID": async (server: Server) => {
    const held = server.hold(ACTIVITY);
    const record = begin(server, { record: SEARCH });
    await settle();
    return { record, give: () => held.give({}), aborted: () => held.state.aborted,
      again: { read: ACTIVITY, answer: () => new Response("", { status: 200 }) } };
  },
  "an event of the Run Watch": async (server: Server) => {
    server.serve(RUN_READ, WORKING);
    server.watched();
    const record = begin(server, { record: STORED });
    await settle();
    // An aborted Run Watch of the fake gives no later event.
    const watch = server.watch.last;
    return { record, give: () => { if (!watch.closed) watch.send(DONE); }, aborted: () => watch.closed,
      again: { read: RUN_READ, answer: DONE } };
  },
  "a send after its admission": async (server: Server) => {
    server.serve(TREE, treeRead);
    server.serve(CHALLENGE, challenge);
    server.serve(CREATE, accepted);
    const held = server.hold(NEW_RUN_READ);
    const record = begin(server);
    record.send();
    await settle();
    return { record, give: () => held.give({ ...DONE, run_id: NEW_RUN }), aborted: () => held.state.aborted,
      again: { read: NEW_RUN_READ, answer: { ...DONE, run_id: NEW_RUN } } };
  },
};

/** The record, its Run, and the status. The end of a read also ends the send that waits for it. */
const shown = (record: ReturnType<typeof begin>) => ({ ...record.view(), sending: undefined });

describe("the actions of the author while the record is not settled", () => {
  it.each(Object.keys(UNSETTLED) as (keyof typeof UNSETTLED)[])(
    "refuses a Conversation selection, `新对话`, and a send during %s", async (name) => {
      const server = fakeServer();
      const { record } = await UNSETTLED[name](server);
      const before = { view: record.view(), served: [...server.served] };

      record.module.select(OTHER);
      record.module.newConversation();
      const sent = record.send();
      await settle();

      expect({ view: record.view(), served: server.served, sent, unexpected: server.unexpected }).toEqual({
        view: { ...before.view, status: OPEN_FAILED }, served: before.served, sent: false, unexpected: [] });
    });

  it.each(Object.keys(UNSETTLED) as (keyof typeof UNSETTLED)[])(
    "ends %s at `pagehide`, applies no late answer, and reads the Run at `pageshow`", async (name) => {
      const server = fakeServer();
      const { record, give, aborted, again: { read, answer } } = await UNSETTLED[name](server);
      const before = shown(record);

      record.page("pagehide");
      give();
      await settle();
      const hidden = { view: shown(record), aborted: aborted(), served: server.served.length };
      server.serve(read, answer);
      record.page("pageshow");
      await settle();

      expect({ hidden, again: server.served.slice(hidden.served), unexpected: server.unexpected }).toEqual({
        hidden: { view: before, aborted: true, served: hidden.served }, again: [read], unexpected: [] });
    });

  it.each(Object.keys(UNSETTLED) as (keyof typeof UNSETTLED)[])(
    "applies no answer of %s that comes after the end of the module", async (name) => {
      const server = fakeServer();
      const { record, give, aborted } = await UNSETTLED[name](server);
      const before = { view: shown(record), stored: stored(record.storage), served: [...server.served] };

      record.close();
      give();
      await settle();

      expect({ view: shown(record), stored: stored(record.storage), served: server.served, aborted: aborted(),
        unexpected: server.unexpected }).toEqual({ ...before, aborted: true, unexpected: [] });
    });
});

/** Mounts the module on a settled record of `RUN` in `CONVERSATION`. */
async function settled(server: Server, storage?: Storage) {
  server.serve(RUN_READ, DONE);
  const record = begin(server, { record: STORED, ...storage === undefined ? {} : { storage } });
  await settle();
  return record;
}

describe("the open of a Conversation", () => {
  it.each([["the Conversation read", OPEN(OTHER)], ["the Run read of the newest Run", OTHER_RUN_READ]])(
    "shows the later selection when %s of the earlier selection answers after it", async (_, late) => {
      const server = fakeServer();
      const record = await settled(server);
      const held = server.hold(late);
      if (late === OTHER_RUN_READ) server.serve(OPEN(OTHER), conversationRead(OTHER, OTHER_RUN));
      server.serve(OPEN(CONVERSATION), conversationRead(CONVERSATION, RUN));
      server.serve(RUN_READ, DONE);

      record.module.select(OTHER);
      await settle();
      record.module.select(CONVERSATION);
      await settle();
      const later = record.view();
      held.give(late === OTHER_RUN_READ ? otherRun : conversationRead(OTHER, OTHER_RUN));
      await settle();

      expect({ later, view: record.view(), stored: stored(record.storage)?.conversationId,
        unexpected: server.unexpected }).toEqual({ later: { runId: RUN, conversationId: CONVERSATION,
        run: "completed", status: "", sending: false, opening: undefined }, view: later, stored: CONVERSATION,
      unexpected: [] });
    });

  it("refuses `新对话` and a send while a Conversation opens", async () => {
    const server = fakeServer();
    const record = await settled(server);
    server.hold(OPEN(OTHER));
    record.module.select(OTHER);
    await settle();
    const before = { view: record.view(), served: [...server.served] };

    record.module.newConversation();
    const sent = record.send();
    await settle();

    expect({ view: record.view(), served: server.served, sent, choice: record.module.snapshot().reference
      ?.conversationChoice, unexpected: server.unexpected }).toEqual({ ...before, sent: false, choice: undefined,
      unexpected: [] });
  });

  it("keeps the earlier record when the open fails after `pagehide`, and applies an open that answers", async () => {
    const server = fakeServer();
    const record = await settled(server);
    const failing = server.hold(OPEN(OTHER));
    record.module.select(OTHER);
    await settle();

    record.page("pagehide");
    failing.give({ schema_id: "storyos.problem.v1", code: "resource_unavailable", message: "No." }, 404);
    await settle();
    const failed = { view: record.view(), stored: stored(record.storage)?.conversationId };
    server.serve(OPEN(OTHER), conversationRead(OTHER, OTHER_RUN));
    server.serve(OTHER_RUN_READ, otherRun);
    record.module.select(OTHER);
    await settle();

    expect({ failed, view: record.view(), unexpected: server.unexpected }).toEqual({
      failed: { view: { runId: RUN, conversationId: CONVERSATION, run: "completed", status: "", sending: false,
        opening: undefined }, stored: CONVERSATION },
      view: { runId: OTHER_RUN, conversationId: OTHER, run: "completed", status: "", sending: false,
        opening: undefined },
      unexpected: [] });
  });

  it.each([["the Conversation read", OPEN(OTHER)], ["the Run read of the newest Run", OTHER_RUN_READ]])(
    "applies no answer of %s after the end of the module", async (_, late) => {
      const server = fakeServer();
      const record = await settled(server);
      const held = server.hold(late);
      if (late === OTHER_RUN_READ) server.serve(OPEN(OTHER), conversationRead(OTHER, OTHER_RUN));
      record.module.select(OTHER);
      await settle();
      const before = { view: record.view(), stored: stored(record.storage) };

      record.close();
      held.give(late === OTHER_RUN_READ ? otherRun : conversationRead(OTHER, OTHER_RUN));
      await settle();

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
      if (step === "before its record") server.hold(CHALLENGE);
      else {
        server.serve(CHALLENGE, challenge);
        server.hold(CREATE);
      }
      record.send();
      await settle();
      const before = { view: record.view(), served: [...server.served] };

      record.module.select(OTHER);
      record.module.newConversation();
      const sent = record.send();
      await settle();

      expect({ view: record.view(), served: server.served, sent, unexpected: server.unexpected }).toEqual({
        view: { ...before.view, status: OPEN_FAILED }, served: before.served, sent: false, unexpected: [] });
    });

  it.each([["the Challenge", CHALLENGE], ["the command", CREATE]])(
    "reads the Run of a send only at `pageshow` when `pagehide` comes before %s answers", async (_, late) => {
      const server = fakeServer();
      const record = begin(server);
      server.serve(TREE, treeRead);
      if (late === CREATE) server.serve(CHALLENGE, challenge);
      const held = server.hold(late);
      if (late === CHALLENGE) server.serve(CREATE, accepted);
      record.send();
      await settle();

      record.page("pagehide");
      if (late === CHALLENGE) held.give(challenge);
      else held.give(admitted, 202);
      await settle();
      const hidden = { view: record.view(), stored: stored(record.storage)?.runId, served: [...server.served] };
      server.serve(NEW_RUN_READ, { ...DONE, run_id: NEW_RUN });
      record.page("pageshow");
      await settle();

      expect({ hidden, view: record.view(), unexpected: server.unexpected }).toEqual({
        hidden: { view: { runId: NEW_RUN, conversationId: CONVERSATION, run: undefined, status: "", sending: true,
          opening: undefined }, stored: NEW_RUN, served: [TREE, CHALLENGE, CREATE] },
        view: { runId: NEW_RUN, conversationId: CONVERSATION, run: "completed", status: "", sending: false,
          opening: undefined },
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
    await settle();
    const waits = [...record.timers.pending.values()].map((timer) => timer.timeout);

    record.close();
    await settle();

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
    await settle();

    record.close();
    held.give(challenge);
    await settle();

    expect({ served: server.served, stored: stored(record.storage), unexpected: server.unexpected })
      .toEqual({ served: [TREE, CHALLENGE], stored: null, unexpected: [] });
  });

  it("stores the admitted Run when the command answers after the end of the module, and reads no Run", async () => {
    const server = fakeServer();
    const record = begin(server);
    server.serve(TREE, treeRead);
    server.serve(CHALLENGE, challenge);
    const held = server.hold(CREATE);
    record.send();
    await settle();

    record.close();
    held.give(admitted, 202);
    await settle();

    expect({ served: server.served, stored: stored(record.storage)?.runId, unexpected: server.unexpected })
      .toEqual({ served: [TREE, CHALLENGE, CREATE], stored: NEW_RUN, unexpected: [] });
  });
});

describe("the read of a Proposal source", () => {
  // Each action that can come before the answer of the Proposal read, and whether the locator still goes.
  const ACTIONS: [string, (record: ReturnType<typeof begin>, server: Server) => void, string[]][] = [
    ["the selection of another Conversation", (record, server) => {
      server.hold(OPEN(OTHER));
      record.module.select(OTHER);
    }, []],
    // `新对话` changes only the Conversation of the next message. The record and the selection stay.
    ["`新对话`", (record) => record.module.newConversation(), [PROPOSAL]],
    ["a new send", (record, server) => {
      server.serve(TREE, treeRead);
      server.serve(CHALLENGE, challenge);
      server.hold(CREATE);
      record.send();
    }, []],
    // `pagehide` changes no record and no selection.
    ["`pagehide`", (record) => record.page("pagehide"), [PROPOSAL]],
    ["the end of the module", (record) => record.close(), []],
  ];
  it.each(ACTIONS)("gives the Proposal to the editor after %s only while the record shows", async (_, act, located) => {
    const server = fakeServer();
    server.serve(RUN_READ, REVISED);
    const held = server.hold(PROPOSAL_READ);
    const record = begin(server, { record: STORED });
    await settle();

    act(record, server);
    await settle();
    held.give(SOURCE);
    await settle();

    expect({ located: record.located, unexpected: server.unexpected }).toEqual({ located, unexpected: [] });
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
      server.hold(NEW_RUN_READ);
      let admittedCalls = 0;
      record.send({ onAdmitted: () => { admittedCalls += 1; } });
      await settle();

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
    server.serve(CREATE, (() => json({ schema_id: "storyos.problem.v1", code: "conflict", message: "No." }, 422)) as Answer);
    const refusals: string[] = [];
    record.send({ onRefused: async (_, cause) => { refusals.push(cause); } });
    await settle();

    expect({ view: record.view(), correlationId: record.module.snapshot().reference?.correlationId, refusals,
      unexpected: server.unexpected }).toEqual({ view: { runId: RUN, conversationId: CONVERSATION, run: "completed",
      status: REFUSED, sending: false, opening: undefined }, correlationId: STORED.correlationId,
    refusals: ["command"], unexpected: [] });
  });

  it("keeps the labels of a retained steering input", async () => {
    const server = fakeServer();
    server.serve(RUN_READ, WORKING);
    server.watched();
    const record = begin(server, { record: STORED, storage: fakeStorage(() => true) });
    await settle();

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
    await settle();

    expect({ view: record.view(), served: server.served, unexpected: server.unexpected }).toEqual({
      view: { runId: RUN, conversationId: CONVERSATION, run: "completed", status: SEND_FAILED_SENTENCE,
        sending: false, opening: undefined },
      served: [RUN_READ, TREE, CHALLENGE], unexpected: [] });
  });
});
