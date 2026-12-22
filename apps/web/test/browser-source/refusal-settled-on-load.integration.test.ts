import { act } from "react";
import { expect, it } from "vitest";

import { readAcceptanceJournal } from "../../src/acceptance-journal.ts";
import type { EditorReadyState } from "../../src/editor-types.ts";
import { acceptDisplayedBlockProposal, rejectDisplayedBlockProposal } from "../../src/proposal-decision-flow.ts";
import { acceptCall, accepted, rejectCall, rejected, server } from "./decision-page-fake.ts";
import { openJournalAppendTestWorkspace } from "./local-edit-journal-append-fixture.ts";
import { candidateFor, journalTransactions, page, renderTab, stored, withActEnvironment, type Proposal }
  from "./proposal-display-harness.ts";

// #2192: on the load on which the check of the Journal settles an Acceptance, the page shows the result on that load.
// Each poll of these tests is outside `act`, and each test ends its loads only after the checks of the load end.

const REFUSED = "上次接受请求已被拒绝，候选文字仍保留。";
const UNCONFIRMED = "接受结果尚未确认。请重试同一操作。";
/** The page of a failed check of the Acceptances (the `catch` of the check): each read Proposal shows the retry. */
const failedCheckPage = (proposal: Proposal, other: Proposal) => ({ editable: "false", cards: [proposal.proposal_id],
  controls: [[proposal.proposal_id, "重试接受"], [proposal.proposal_id, "拒绝"]],
  statuses: [[proposal.proposal_id, `${UNCONFIRMED}重试接受`, ["重试接受"]],
    [other.proposal_id, "正文已变化；此次接受结果尚未确认。请重试同一操作。重试接受", ["重试接受"]]] });
/** The page of a load whose read of the Proposal failed with an answer that stops, after the refusal: no card. */
const failedReadPage = (proposal: Proposal) => ({ editable: "true", cards: [], controls: [],
  statuses: [[proposal.proposal_id, REFUSED, []]] });
/** The Chapter Head that the open of a tab shows when it is not the expected Head of the Acceptance. */
const OTHER_HEAD = "018f0000-0000-7001-8000-000000219201";

const decisionPage = (proposal: Proposal, statuses: [string, string, string[]][]) => ({ editable: "true",
  cards: [proposal.proposal_id], controls: [[proposal.proposal_id, "接受"], [proposal.proposal_id, "拒绝"]],
  statuses });
/** The page of the second load of `e20c0a5f` after a recorded refusal. */
const resultPage = (proposal: Proposal) => decisionPage(proposal, [[proposal.proposal_id, REFUSED, []]]);
const retryPage = (proposal: Proposal, status: string, label = "重试接受") => ({ editable: "false",
  cards: [proposal.proposal_id], controls: [[proposal.proposal_id, label]],
  statuses: [[proposal.proposal_id, `${status}${label}`, [label]]] });
/** The page of a load that finds an applied Acceptance (not in #2192). */
const appliedPage = (proposal: Proposal) => ({ editable: "false", cards: [], controls: [],
  statuses: [[proposal.proposal_id, "正文已变化；此次接受结果尚未确认。请重试同一操作。重试接受", ["重试接受"]]] });

/** The requests of one load: the open list of the Chapter and the read of the Proposal. */
const loadRequests = (workspace: EditorReadyState, proposal: Proposal) => {
  const project = `/api/v1/projects/${workspace.partition.project_scope.project_id}`;
  return [`GET ${project}/chapters/${workspace.session.base_snapshot.chapter_id}/open-proposals`,
    `GET ${project}/proposals/${proposal.proposal_id}`];
};

const requestName = (input: RequestInfo | URL, init?: RequestInit) =>
  `${init?.method ?? (input instanceof Request ? input.method : "GET")} ${
    new URL(input instanceof Request ? input.url : input).pathname}`;

/** The answer of the Server when the Proposal is not there (crates/storyos-server/src/lib.rs:870-876). */
const notFound = () => new Response(JSON.stringify({ schema_id: "storyos.problem.v1", code: "resource_unavailable",
  message: "The requested resource is unavailable." }),
{ status: 404, headers: { "content-type": "application/json" } });

/** True only for the exact request `GET` of the URL of the read of `proposal`, with no query. */
const readsProposal = (workspace: EditorReadyState, proposal: Proposal, input: RequestInfo | URL,
  init?: RequestInit) => {
  const request = input instanceof Request ? input : undefined;
  return (init?.method ?? request?.method ?? "GET") === "GET"
    && new URL(request?.url ?? input.toString(), location.origin).href === new URL(
      `/api/v1/projects/${workspace.partition.project_scope.project_id}/proposals/${proposal.proposal_id}`,
      location.origin).href;
};

/**
 * A fetch that holds each read of `proposal` until `release`. `release` with an answer gives that answer to the read.
 * `onRequest` runs at each read. Each other request goes to `fetchImpl`.
 */
function heldRead(fetchImpl: typeof fetch, workspace: EditorReadyState, proposal: Proposal,
  onRequest: () => void = () => {}) {
  let requested = false;
  let release: (answer?: () => Response) => void = () => {};
  const released = new Promise<(() => Response) | undefined>((resolve) => { release = resolve; });
  const held: typeof fetch = async (input, init) => {
    if (readsProposal(workspace, proposal, input, init)) {
      requested = true;
      onRequest();
      const answer = await released;
      if (answer !== undefined) return answer();
    }
    return fetchImpl(input, init);
  };
  return { fetchImpl: held, requested: () => requested, release };
}

/** The lower end of the key range of the flights of `proposal` in the store `metadata` of the Journal. */
const flightPrefix = (workspace: EditorReadyState, proposal: Proposal) =>
  `acceptance:${workspace.partition.journal_partition_id}:${proposal.proposal_id}:`;

/**
 * True only for the key range of the flights of `proposal`: `IDBKeyRange.bound(prefix, prefix + "\uffff")` with two
 * closed ends (acceptance-journal.ts, the reads of the flights).
 */
const isFlightRange = (range: IDBKeyRange | undefined, workspace: EditorReadyState, proposal: Proposal) =>
  range !== undefined && range.lower === flightPrefix(workspace, proposal)
  && range.upper === `${flightPrefix(workspace, proposal)}\uffff` && !range.lowerOpen && !range.upperOpen;

/** The stores of the transaction of `readAcceptanceJournal`, the read of the Journal records, in sorted order. */
const JOURNAL_RECORD_STORES = ["intents", "submission_groups", "transport_attempts", "transport_capsules"];

/** True only for a `readonly` transaction on the four stores of the read of the Journal records. */
const readsJournalRecords = (mode: IDBTransactionMode, stores: string[]) =>
  mode === "readonly" && stores.length === JOURNAL_RECORD_STORES.length
  && [...stores].sort().every((store, index) => store === JOURNAL_RECORD_STORES[index]);

/**
 * Watches the Journal database. `start` runs before each new transaction, with its mode and its stores. `request` runs
 * at each `getAll` and `getAllKeys` request on the store `metadata` with a key range, and it can throw to fail the
 * request. For a `getAll` request, `abort` aborts its transaction later; for a `getAllKeys` request it does nothing.
 * `done` runs at the success of each such request (`request`), at the error of a `getAll` request (`failed`), and at
 * the end of each `readwrite` transaction (`write`). `started` and `open` count the transactions; `restore` puts back
 * the `transaction` of the database from before the watch.
 */
function watchJournal(workspace: EditorReadyState, start: (mode: IDBTransactionMode, stores: string[]) => void,
  request: (method: "getAll" | "getAllKeys", range: IDBKeyRange, abort: () => void) => void,
  done: (event: "request" | "failed" | "write", range?: IDBKeyRange) => void = () => {}) {
  const database = workspace.database;
  const before = Object.getOwnPropertyDescriptor(database, "transaction");
  const original = database.transaction.bind(database);
  let started = 0;
  let ended = 0;
  Object.assign(database, { transaction: (stores: string | string[], mode?: IDBTransactionMode,
    options?: IDBTransactionOptions) => {
    start(mode ?? "readonly", typeof stores === "string" ? [stores] : [...stores]);
    started += 1;
    const transaction = original(stores, mode, options);
    for (const event of ["complete", "abort"]) transaction.addEventListener(event, () => { ended += 1; });
    if (mode === "readwrite") transaction.addEventListener("complete", () => { done("write"); });
    const objectStore = transaction.objectStore.bind(transaction);
    Object.assign(transaction, { objectStore: (name: string) => {
      const store = objectStore(name);
      if (name !== "metadata") return store;
      const getAll = store.getAll.bind(store);
      const getAllKeys = store.getAllKeys.bind(store);
      return Object.assign(store, {
        getAll: (query?: IDBValidKey | IDBKeyRange | null, count?: number) => {
          if (!(query instanceof IDBKeyRange)) return getAll(query, count);
          request("getAll", query, () => { transaction.abort(); });
          const made = getAll(query, count);
          made.addEventListener("success", () => { done("request", query); });
          made.addEventListener("error", () => { done("failed", query); });
          return made;
        },
        getAllKeys: (query?: IDBValidKey | IDBKeyRange | null, count?: number) => {
          if (!(query instanceof IDBKeyRange)) return getAllKeys(query, count);
          request("getAllKeys", query, () => {});
          const made = getAllKeys(query, count);
          made.addEventListener("success", () => { done("request", query); });
          return made;
        },
      });
    } });
    return transaction;
  } });
  return { original, started: () => started, open: () => started - ended, restore: () => {
    if (before === undefined) Reflect.deleteProperty(database, "transaction");
    else Object.defineProperty(database, "transaction", before);
  } };
}

/**
 * A test `readwrite` transaction on `metadata`: each transaction on `metadata` that starts later waits until the
 * returned function ends it. A test calls it also when it fails. `onTurn` runs at each read of the hold.
 */
function holdMetadata(original: IDBDatabase["transaction"], onTurn: () => void = () => {}) {
  let holding = true;
  const hold = original("metadata", "readwrite");
  const keep = () => {
    hold.objectStore("metadata").get("hold").onsuccess = () => {
      onTurn();
      if (holding) keep();
    };
  };
  keep();
  return () => { holding = false; };
}

/** A Proposal whose Operation the Server applied: it has no card and no flight. */
const appliedOther = (proposal: Proposal): Proposal => ({ ...proposal,
  proposal_id: "018f0000-0000-7001-8000-000000219202", operation_resolution: "applied", reservation_state: "resolved",
  operations: proposal.operations.map((operation) => ({ ...operation, resolution: "applied",
    reservation_state: "resolved" })) });
const locatorOf = (item: Proposal) => ({ proposalId: item.proposal_id, runId: item.source.run_id,
  decisionId: item.source.decision_id });

/**
 * One load of the Chapter: a new tab that records its requests and each call of `onAccepted` and `onDecisionEnd`.
 * `sorted` gives the requests of the tab from `from`.
 */
async function load(workspace: EditorReadyState, proposal: Proposal, fetchImpl: typeof fetch, props: object = {}) {
  const calls: string[] = [];
  const requests: string[] = [];
  const recorded: typeof fetch = (input, init) => {
    requests.push(requestName(input, init));
    return fetchImpl(input, init);
  };
  const tab = await renderTab(workspace, [locatorOf(proposal)], recorded,
    async (settled) => { calls.push(`onAccepted ${settled}`); },
    { onDecisionEnd: () => { calls.push("onDecisionEnd"); }, ...props });
  return { ...tab, calls, requests, sorted: (from = 0) => requests.slice(from).sort() };
}

/** The Journal transactions that a test counts: those that started, and those that did not end. */
type JournalWork = { started: () => number; open: () => number };

/**
 * Waits until `end` gives `last`, each transaction ended, and the page shows `expected`, then asserts the page and no
 * new work one time (#2270). The render of the last answer can come after the end of its transaction (issue 2313).
 */
async function settles(host: HTMLElement, expected: object, work: JournalWork, end: () => unknown, last: unknown,
  view: (host: HTMLElement) => object = page) {
  await expect.poll(() => ({ page: view(host), end: end(), open: work.open() }), { timeout: 5000 })
    .toEqual({ page: expected, end: last, open: 0 });
  const started = work.started();
  // The handlers of the last transaction and the effects of their render run inside `act`.
  await act(async () => { await new Promise((resolve) => { setTimeout(resolve, 0); }); });
  expect({ page: view(host), end: end(), started: work.started(), open: work.open() })
    .toEqual({ page: expected, end: last, started, open: 0 });
}

/** As `settles`, for a load with no fixed count: it flushes again until a flush starts no transaction (#2270). */
async function rests(host: HTMLElement, expected: object, work: JournalWork, end: () => unknown, last: unknown) {
  const deadline = Date.now() + 5000;
  for (;;) {
    await expect.poll(() => ({ page: page(host), end: end(), open: work.open() }),
      { timeout: Math.max(deadline - Date.now(), 100) }).toEqual({ page: expected, end: last, open: 0 });
    const started = work.started();
    await act(async () => { await new Promise((resolve) => { setTimeout(resolve, 0); }); });
    if (work.started() === started) break;
    if (Date.now() > deadline) throw new Error("Each flush of the display started a Journal transaction for 5000 ms.");
  }
  expect({ page: page(host), end: end(), open: work.open() }).toEqual({ page: expected, end: last, open: 0 });
}

/** An Acceptance with no answer: the flow sends the command two times, and the flight stays `delivery_unknown`. */
async function lostAcceptance(workspace: EditorReadyState, proposal: Proposal, fetchImpl: typeof fetch) {
  await expect(acceptDisplayedBlockProposal(acceptCall(workspace, proposal, fetchImpl))).rejects.toThrow();
  expect(await stored(workspace)).toEqual(["flight delivery_unknown nonce"]);
}

const settlements = async (workspace: EditorReadyState) => (await readAcceptanceJournal(workspace)).groups
  .map((group) => (group.settlement as { kind: string }).kind);

/**
 * A load that settles the recorded refusal, in a tab that ends after the load. It does not read the page, which this
 * ticket changes. It waits until the transactions of the load are the 15 reads and the 1 write of the test of rule 2:
 * an unmount does not stop a check in work, so a read of the Acceptance check that is not started at the unmount
 * comes later, in the count of the next load (#2199). `settlements` makes a transaction, so it comes after the count.
 */
async function settlingLoad(workspace: EditorReadyState, proposal: Proposal, fetchImpl: typeof fetch) {
  const journal = journalTransactions(workspace);
  let tab: Awaited<ReturnType<typeof load>> | undefined;
  try {
    try {
      tab = await load(workspace, proposal, fetchImpl);
      await expect.poll(() => journal.counts(), { timeout: 5000 }).toEqual({ reads: 15, writes: 1 });
    } finally {
      journal.restore();
    }
    expect({ settlements: await settlements(workspace), requests: tab.sorted() })
      .toEqual({ settlements: ["refused"], requests: loadRequests(workspace, proposal).sort() });
  } finally {
    await tab?.unmount();
  }
}

/** Each order of `items`. */
const orders = (items: string[]): string[][] => items.length === 0 ? [[]]
  : items.flatMap((item, index) => orders(items.filter((_, other) => other !== index)).map((rest) => [item, ...rest]));

// The helpers that find the steps of the order tests accept only the exact step. The range of the product is
// `IDBKeyRange.bound(prefix, prefix + "\uffff")` with two closed ends (acceptance-journal.ts, the reads of the flights).
// The read of the Journal records is a `readonly` transaction on four stores (acceptance-journal.ts,
// `readAcceptanceJournal`); `readJournalSnapshot` (local-edit-journal.ts) also has `intents`, in six stores.
it("Acceptance: the helpers of the order tests accept only the flight range and the read of the Journal records",
  async () => {
  const test = await openJournalAppendTestWorkspace();
  try {
    const proposal = candidateFor(test.workspace);
    const prefix = `acceptance:${test.workspace.partition.journal_partition_id}:${proposal.proposal_id}:`;
    const ranges: [string, IDBKeyRange][] = [
      ["the range of the product", IDBKeyRange.bound(prefix, `${prefix}\uffff`)],
      ["no upper end", IDBKeyRange.lowerBound(prefix)],
      ["another upper end", IDBKeyRange.bound(prefix, `${prefix}z`)],
      ["an open lower end", IDBKeyRange.bound(prefix, `${prefix}\uffff`, true, false)],
      ["an open upper end", IDBKeyRange.bound(prefix, `${prefix}\uffff`, false, true)],
    ];
    const records = ["intents", "submission_groups", "transport_capsules", "transport_attempts"];
    const transactions: [string, IDBTransactionMode, string[]][] = [
      ...orders(records).map((stores): [string, IDBTransactionMode, string[]] => [stores.join(","), "readonly", stores]),
      ["readJournalSnapshot", "readonly", ["metadata", "payload_chains", ...records]],
      ["the four stores, readwrite", "readwrite", records],
    ];
    expect({
      ranges: ranges.map(([name, range]) => [name, isFlightRange(range, test.workspace, proposal)]),
      transactions: transactions.map(([name, mode, stores]) => [name, readsJournalRecords(mode, stores)]),
    }).toEqual({
      ranges: ranges.map(([name], index) => [name, index === 0]),
      transactions: transactions.map(([name], index) => [name, index < 24]),
    });
  } finally {
    await test.close();
  }
});

it("Acceptance: the load that settles a recorded refusal shows the result on that load, with no click", async () => {
  const test = await openJournalAppendTestWorkspace();
  const proposal = candidateFor(test.workspace);
  const transport = server(test.workspace, proposal, [accepted("lost"), accepted("lost")]);
  try {
    await lostAcceptance(test.workspace, proposal, transport.fetchImpl);
    transport.state.refusal = true;
    await withActEnvironment(async () => {
      const journal = journalTransactions(test.workspace);
      try {
        const tab = await load(test.workspace, proposal, transport.fetchImpl);
        try {
          await settles(tab.host, resultPage(proposal), journal, journal.counts, { reads: 15, writes: 1 });
          // Also between the two runs of the second check, when the page shows the result that is not confirmed.
          expect({ requests: tab.sorted(), calls: tab.calls, failures: tab.failures,
            unexpected: transport.unexpected }).toEqual({ requests: loadRequests(test.workspace, proposal).sort(),
            calls: [], failures: [], unexpected: [] });
        } finally {
          await tab.unmount();
        }
      } finally {
        journal.restore();
      }
    });
    expect({ stored: await stored(test.workspace), settlements: await settlements(test.workspace) })
      .toEqual({ stored: [], settlements: ["refused"] });
  } finally {
    await test.close();
  }
});

// Rule 2. A load that settles nothing has 8 reads (the pins below): 1 of the open of the editor, 3 of the Journal check,
// and 4 of the Acceptance check. This load has one more run of each check: 8 + 3 + 4 = 15 reads, and the 1 write of
// the refusal.
it("Acceptance: the load that settles a recorded refusal writes the Journal one time and its reads end", async () => {
  const test = await openJournalAppendTestWorkspace();
  const proposal = candidateFor(test.workspace);
  const transport = server(test.workspace, proposal, [accepted("lost"), accepted("lost")]);
  try {
    await lostAcceptance(test.workspace, proposal, transport.fetchImpl);
    transport.state.refusal = true;
    const journal = journalTransactions(test.workspace);
    try {
      await withActEnvironment(async () => {
        const tab = await load(test.workspace, proposal, transport.fetchImpl);
        try {
          await settles(tab.host, resultPage(proposal), journal, journal.counts, { reads: 15, writes: 1 });
          expect({ requests: tab.sorted(), unexpected: transport.unexpected }).toEqual({
            requests: loadRequests(test.workspace, proposal).sort(), unexpected: [] });
        } finally {
          await tab.unmount();
        }
      });
    } finally {
      journal.restore();
    }
  } finally {
    await test.close();
  }
});

// Two tabs load at one time, and each reads the flight before the other writes it. A test transaction on `metadata`
// holds the reads of the flight (the requests on `metadata` with the key range of the flights of the Proposal). The
// read of the Proposal of tab B goes on only when tab A requests the flight, and the hold ends when tab B requests it.
// The later write finds no flight and changes nothing (acceptance-journal.ts, `writeFlight`), and its check still
// gives `refused`.
it("Acceptance: two tabs that read the flight before a write both show the result of the refusal", async () => {
  const test = await openJournalAppendTestWorkspace();
  const proposal = candidateFor(test.workspace);
  const transport = server(test.workspace, proposal, [accepted("lost"), accepted("lost")]);
  const order: string[] = [];
  let end = () => {};
  try {
    await lostAcceptance(test.workspace, proposal, transport.fetchImpl);
    transport.state.refusal = true;
    const held = [heldRead(transport.fetchImpl, test.workspace, proposal),
      heldRead(transport.fetchImpl, test.workspace, proposal)];
    const journal = watchJournal(test.workspace, (mode) => { if (mode === "readwrite") order.push("write"); },
      (method, range) => {
        if (method !== "getAll" || !isFlightRange(range, test.workspace, proposal)) return;
        order.push("read");
        if (order.length === 1) held[1]!.release();
        if (order.length === 2) end();
      }, (event, range) => {
        if (event === "request" && isFlightRange(range, test.workspace, proposal)) order.push("read done");
      });
    try {
      await withActEnvironment(async () => {
        const tabs = [await load(test.workspace, proposal, held[0]!.fetchImpl),
          await load(test.workspace, proposal, held[1]!.fetchImpl)];
        try {
          // The checks of the Proposals start only after the reads of the Proposal.
          await expect.poll(() => held.every((item) => item.requested())).toBe(true);
          end = holdMetadata(journal.original);
          held[0]!.release();
          for (const tab of tabs) await settles(tab.host, resultPage(proposal), journal, () => order.length, 10);
          // The second write is that of the later tab, which finds no flight. Each tab then reads again and finds none.
          // The hold forces the order up to the second write. After it, each tab reads the flight one more time, in
          // an order that the test does not force.
          expect({ order: [...order.slice(0, 6), ...order.slice(6).sort()], requests: tabs.map((tab) => tab.sorted()),
            calls: tabs.map((tab) => tab.calls),
            failures: tabs.map((tab) => tab.failures), unexpected: transport.unexpected }).toEqual({
            // Both tabs request the flight before a read of the flight ends, so both read it before a write.
            order: ["read", "read", "read done", "write", "read done", "write", "read", "read", "read done",
              "read done"],
            requests: [loadRequests(test.workspace, proposal).sort(), loadRequests(test.workspace, proposal).sort()],
            calls: [[], []], failures: [[], []], unexpected: [] });
        } finally {
          end();
          for (const item of held) item.release();
          for (const tab of tabs) await tab.unmount();
        }
      });
    } finally {
      journal.restore();
    }
    expect({ stored: await stored(test.workspace), settlements: await settlements(test.workspace) })
      .toEqual({ stored: [], settlements: ["refused"] });
  } finally {
    end();
    await test.close();
  }
});

// The third order of two tabs. The Journal check of tab B lists the Acceptance at the mount, and the read of the
// Proposal of tab B waits. The load of tab A settles the Acceptance. Then the read of tab B goes on, and its Acceptance
// check finds no flight. The order list has the requests on `metadata` with the key range of the flights.
it("Acceptance: a tab whose Acceptance another tab settled between its two checks shows the result", async () => {
  const test = await openJournalAppendTestWorkspace();
  const proposal = candidateFor(test.workspace);
  const transport = server(test.workspace, proposal, [accepted("lost"), accepted("lost")]);
  const order: string[] = [];
  const held = heldRead(transport.fetchImpl, test.workspace, proposal,
    () => { order.push("tab B reads the Proposal"); });
  try {
    await lostAcceptance(test.workspace, proposal, transport.fetchImpl);
    transport.state.refusal = true;
    const journal = watchJournal(test.workspace, (mode) => { if (mode === "readwrite") order.push("write"); },
      (method, range) => { if (isFlightRange(range, test.workspace, proposal)) order.push(method); });
    try {
      await withActEnvironment(async () => {
        // The mount creates the reads of the Journal check of tab B before the write of tab A, so they come first.
        const second = await load(test.workspace, proposal, held.fetchImpl);
        try {
          await expect.poll(held.requested).toBe(true);
          const first = await load(test.workspace, proposal, transport.fetchImpl);
          try {
            await settles(first.host, resultPage(proposal), journal, () => order.length, 4);
            expect(first.sorted()).toEqual(loadRequests(test.workspace, proposal).sort());
          } finally {
            await first.unmount();
          }
          held.release();
          await settles(second.host, resultPage(proposal), journal, () => order.length, 6);
          expect({ order, requests: second.sorted(), calls: second.calls, failures: second.failures,
            unexpected: transport.unexpected }).toEqual({
            order: ["tab B reads the Proposal", "getAll", "write", "getAll", "getAll", "getAll"],
            requests: loadRequests(test.workspace, proposal).sort(), calls: [], failures: [], unexpected: [] });
        } finally {
          held.release();
          await second.unmount();
        }
      });
    } finally {
      journal.restore();
    }
  } finally {
    held.release();
    await test.close();
  }
});

// The tab gets the locator of a new report of another Proposal, whose Operation the Server applied, while the write
// of the refusal waits. So a later run of the Acceptance check replaces the run that writes. The new locator reads the
// open list again and reads the other Proposal; that read goes on at a read of the hold. The hold of the write ends at
// the first read of the later run: its read of the records of the Journal (a `readonly` transaction on `intents`,
// `submission_groups`, `transport_capsules`, and `transport_attempts`), which waits behind the write because both have
// `submission_groups`. The later run then reads the flight after the write, finds none, and starts one more read of
// the Journal (block-proposal-display.tsx, the tail `Promise.allSettled` of the Acceptance check).
it("Acceptance: a run that a later run replaced during the write of the refusal still shows the result", async () => {
  const test = await openJournalAppendTestWorkspace();
  const proposal = candidateFor(test.workspace);
  const other = appliedOther(proposal);
  const transport = server(test.workspace, proposal, [accepted("lost"), accepted("lost")], [other]);
  let locators = [locatorOf(proposal)];
  let reportedAt = new Map<string, number>();
  let step: "write" | "replace" | "done" = "write";
  let replace = async () => {};
  let end = () => {};
  const order: string[] = [];
  // The later run starts only after the read of the other Proposal, which goes on at a read of the hold.
  const held = heldRead(transport.fetchImpl, test.workspace, other);
  // The test holds the first read of the Proposal until `replace` has the tab, so that the write cannot come before it
  // when each task starts late (issue 2313).
  const first = heldRead(held.fetchImpl, test.workspace, proposal);
  try {
    await lostAcceptance(test.workspace, proposal, transport.fetchImpl);
    transport.state.refusal = true;
    const journal = watchJournal(test.workspace, (mode, stores) => {
      if (step === "replace" && readsJournalRecords(mode, stores)) {
        order.push("the later run reads the Journal");
        step = "done";
        end();
      }
      if (mode !== "readwrite") return;
      order.push("write");
      if (step !== "write") return;
      // A transaction on the same store comes first: it holds the write until the later run reads the Journal.
      step = "replace";
      end = holdMetadata(journal.original, () => { held.release(); });
      locators = [locatorOf(proposal), locatorOf(other)];
      reportedAt = new Map([[other.proposal_id, Number.MAX_SAFE_INTEGER]]);
      void replace();
    }, (method, range) => { if (isFlightRange(range, test.workspace, proposal)) order.push(method); },
    (event) => { if (event === "write") order.push("write done"); });
    try {
      const from = transport.requests.length;
      await withActEnvironment(async () => {
        const tab = await renderTab(test.workspace, locators, first.fetchImpl, async () => {},
          { get locators() { return locators; }, get reportedAt() { return reportedAt; } });
        replace = tab.rerender;
        first.release();
        try {
          // The tail of the later run can start its Journal check after the sixth event.
          await rests(tab.host, resultPage(proposal), journal, () => order.length, 6);
          expect({ order, requests: transport.requests.slice(from), failures: tab.failures,
            unexpected: transport.unexpected }).toEqual({
            order: ["getAll", "write", "the later run reads the Journal", "write done", "getAll", "getAll"],
            requests: [...loadRequests(test.workspace, proposal), ...loadRequests(test.workspace, other)],
            failures: [], unexpected: [] });
        } finally {
          end();
          held.release();
          await tab.unmount();
        }
      });
    } finally {
      journal.restore();
    }
  } finally {
    end();
    first.release();
    held.release();
    await test.close();
  }
});

// The order of C1 inside one tab. The run of the first read of the Proposal requests its flight, and a test
// transaction holds that read. Then a new report reads the Proposal again, and that read fails with an answer that
// stops. The later run reads the keys of the flight (`hasPendingDisplayedAcceptance`), and the hold ends at that
// request. So both runs read the flight before the replaced run writes the refusal, and only the replaced run starts
// the new read of the Journal.
it("Acceptance: a replaced run whose write comes after the later run read the flight shows the result", async () => {
  const test = await openJournalAppendTestWorkspace();
  const proposal = candidateFor(test.workspace);
  const transport = server(test.workspace, proposal, [accepted("lost"), accepted("lost")]);
  const order: string[] = [];
  let refreshKey = 0;
  let reportedAt = new Map<string, number>();
  let replace = async () => {};
  let end = () => {};
  const held = heldRead(transport.fetchImpl, test.workspace, proposal, () => { order.push("read of the Proposal"); });
  let reads = 0;
  const requests: string[] = [];
  // The second read of the Proposal fails with the 404 of the Server. Each other request goes to the fake.
  const fetchImpl: typeof fetch = (input, init) => {
    requests.push(requestName(input, init));
    if (readsProposal(test.workspace, proposal, input, init) && (reads += 1) === 2) {
      order.push("404");
      return Promise.resolve(notFound());
    }
    return held.fetchImpl(input, init);
  };
  try {
    await lostAcceptance(test.workspace, proposal, transport.fetchImpl);
    transport.state.refusal = true;
    const journal = watchJournal(test.workspace, (mode) => { if (mode === "readwrite") order.push("write"); },
      (method, range) => {
        if (!isFlightRange(range, test.workspace, proposal)) return;
        order.push(method);
        if (method === "getAll" && refreshKey === 0) {
          refreshKey = 1;
          reportedAt = new Map([[proposal.proposal_id, 1]]);
          void replace();
        }
        if (method === "getAllKeys") end();
      });
    try {
      await withActEnvironment(async () => {
        const tab = await renderTab(test.workspace, [locatorOf(proposal)], fetchImpl, async () => {},
          { get refreshKey() { return refreshKey; }, get reportedAt() { return reportedAt; } });
        replace = tab.rerender;
        try {
          await expect.poll(held.requested).toBe(true);
          end = holdMetadata(journal.original);
          held.release();
          await settles(tab.host, failedReadPage(proposal), journal, () => order.length, 6);
          expect({ order, requests, failures: tab.failures,
            unexpected: transport.unexpected }).toEqual({
            order: ["read of the Proposal", "getAll", "404", "getAllKeys", "write", "getAllKeys"],
            requests: [...loadRequests(test.workspace, proposal), ...loadRequests(test.workspace, proposal)],
            failures: [], unexpected: [] });
        } finally {
          end();
          held.release();
          await tab.unmount();
        }
      });
    } finally {
      journal.restore();
    }
    expect({ stored: await stored(test.workspace), settlements: await settlements(test.workspace) })
      .toEqual({ stored: [], settlements: ["refused"] });
  } finally {
    end();
    held.release();
    await test.close();
  }
});

// Tab B lists the Acceptance, and its read of the Proposal waits. The load of tab A settles the Acceptance. Then the
// read of tab B fails with an answer that stops: the check of tab B finds that no Acceptance waits
// (`hasPendingDisplayedAcceptance`). A new load with the same failed read gives the same page. The order list has the
// requests on `metadata` with the key range of the flights.
it("Acceptance: a tab whose read of the Proposal failed after another tab settled the Acceptance shows the result",
  async () => {
  const test = await openJournalAppendTestWorkspace();
  const proposal = candidateFor(test.workspace);
  const transport = server(test.workspace, proposal, [accepted("lost"), accepted("lost")]);
  const order: string[] = [];
  const held = heldRead(transport.fetchImpl, test.workspace, proposal,
    () => { order.push("tab B reads the Proposal"); });
  const failing = heldRead(transport.fetchImpl, test.workspace, proposal);
  failing.release(notFound);
  try {
    await lostAcceptance(test.workspace, proposal, transport.fetchImpl);
    transport.state.refusal = true;
    const journal = watchJournal(test.workspace, (mode) => { if (mode === "readwrite") order.push("write"); },
      (method, range) => { if (isFlightRange(range, test.workspace, proposal)) order.push(method); });
    try {
      await withActEnvironment(async () => {
        const second = await load(test.workspace, proposal, held.fetchImpl);
        try {
          await expect.poll(held.requested).toBe(true);
          const first = await load(test.workspace, proposal, transport.fetchImpl);
          try {
            await settles(first.host, resultPage(proposal), journal, () => order.length, 4);
            expect(first.sorted()).toEqual(loadRequests(test.workspace, proposal).sort());
          } finally {
            await first.unmount();
          }
          held.release(notFound);
          await settles(second.host, failedReadPage(proposal), journal, () => order.length, 6);
          const atSecond = [...order];
          const third = await load(test.workspace, proposal, failing.fetchImpl);
          try {
            await settles(third.host, failedReadPage(proposal), journal, () => order.length, 7);
            expect({ order: atSecond, requests: [second.sorted(), third.sorted()],
              calls: [second.calls, third.calls], failures: [second.failures, third.failures],
              unexpected: transport.unexpected }).toEqual({
              order: ["tab B reads the Proposal", "getAll", "write", "getAll", "getAllKeys", "getAllKeys"],
              requests: [loadRequests(test.workspace, proposal).sort(), loadRequests(test.workspace, proposal).sort()],
              calls: [[], []], failures: [[], []], unexpected: [] });
          } finally {
            await third.unmount();
          }
        } finally {
          held.release(notFound);
          await second.unmount();
        }
      });
    } finally {
      journal.restore();
    }
  } finally {
    held.release(notFound);
    await test.close();
  }
});

// The load reads two Proposals. A test transaction holds the read of the flight of the Proposal, so its check is open.
// The check of the other Proposal fails: at a read of the hold after its request on `metadata` with the key range of
// its flights (acceptance-journal.ts, the read of `reconcileDisplayedAcceptance`), the test aborts the transaction of
// that request. The hold ends at the error of that request. Then the Proposal reads its flight and writes the refusal.
it("Acceptance: a check of another Proposal that fails while the check of the Proposal is open does not stop the result",
  async () => {
  const test = await openJournalAppendTestWorkspace();
  const proposal = candidateFor(test.workspace);
  const other = appliedOther(proposal);
  const transport = server(test.workspace, proposal, [accepted("lost"), accepted("lost")], [other]);
  const order: string[] = [];
  let end = () => {};
  let abortOther: (() => void) | undefined;
  let aborted = false;
  const held = heldRead(transport.fetchImpl, test.workspace, proposal);
  try {
    await lostAcceptance(test.workspace, proposal, transport.fetchImpl);
    transport.state.refusal = true;
    const journal = watchJournal(test.workspace, (mode) => { if (mode === "readwrite") order.push("write"); },
      (_method, range, abort) => {
        if (isFlightRange(range, test.workspace, proposal)) order.push("read");
        if (isFlightRange(range, test.workspace, other) && !aborted) abortOther = abort;
      }, (event, range) => {
        if (event === "request" && isFlightRange(range, test.workspace, proposal)) order.push("read done");
        if (event !== "failed" || !isFlightRange(range, test.workspace, other)) return;
        order.push("failed");
        end();
      });
    // The list answers only after the checks of the two Proposals started, so that the check of the Proposal comes
    // first also when each task starts late: a newer report puts the other Proposal first after the list (issue 2313).
    transport.holdList();
    try {
      await withActEnvironment(async () => {
        const tab = await load(test.workspace, proposal, held.fetchImpl, { locators: [locatorOf(proposal),
          locatorOf(other)], reportedAt: new Map([[other.proposal_id, Number.MAX_SAFE_INTEGER]]) });
        try {
          await expect.poll(held.requested).toBe(true);
          end = holdMetadata(journal.original, () => {
            if (abortOther === undefined || aborted) return;
            aborted = true;
            abortOther();
          });
          held.release();
          await expect.poll(() => order.slice(0, 2)).toEqual(["read", "failed"]);
          transport.releaseList();
          await settles(tab.host, resultPage(proposal), journal, () => order.length, 6);
          expect({ order, requests: tab.sorted(), calls: tab.calls, failures: tab.failures,
            unexpected: transport.unexpected }).toEqual({
            order: ["read", "failed", "read done", "write", "read", "read done"],
            requests: [...loadRequests(test.workspace, proposal), ...loadRequests(test.workspace, other).slice(1)].sort(),
            calls: [], failures: [], unexpected: [] });
        } finally {
          end();
          held.release();
          transport.releaseList();
          await tab.unmount();
        }
      });
    } finally {
      journal.restore();
    }
    expect({ stored: await stored(test.workspace), settlements: await settlements(test.workspace) })
      .toEqual({ stored: [], settlements: ["refused"] });
  } finally {
    end();
    held.release();
    await test.close();
  }
});

// Rule 4: pins. A load whose check settles nothing has the page, the requests, and the Journal transactions of
// `e20c0a5f`. The open list of the fake keeps a Proposal with an applied Operation, so the `applied` rows pin the page
// only.
const PINS: [string, (proposal: Proposal) => object, string[], { reads: number; writes: number }, string[]][] = [
  ["none", (proposal) => decisionPage(proposal, []), [], { reads: 8, writes: 0 }, []],
  ["unconfirmed", (proposal) => retryPage(proposal, UNCONFIRMED), [], { reads: 8, writes: 0 },
    ["flight delivery_unknown nonce"]],
  ["applied", appliedPage, [], { reads: 8, writes: 0 }, ["flight delivery_unknown nonce"]],
  ["applied_not_shown", appliedPage, ["onDecisionEnd", "onAccepted true"], { reads: 8, writes: 0 },
    ["flight delivery_unknown nonce"]],
  ["settled already", resultPage, [], { reads: 8, writes: 0 }, []],
];
it.each(PINS)("Acceptance pin: the load of %s", async (row, expected, calls, counts, flights) => {
  const test = await openJournalAppendTestWorkspace();
  const proposal = candidateFor(test.workspace);
  const transport = server(test.workspace, proposal, [accepted("lost"), accepted("lost")]);
  try {
    if (row !== "none") await lostAcceptance(test.workspace, proposal, transport.fetchImpl);
    if (row === "applied" || row === "applied_not_shown") transport.state.resolution = "applied";
    await withActEnvironment(async () => {
      if (row === "settled already") {
        transport.state.refusal = true;
        await settlingLoad(test.workspace, proposal, transport.fetchImpl);
      }
      const journal = journalTransactions(test.workspace);
      try {
        const tab = await load(test.workspace, proposal, transport.fetchImpl,
          row === "applied" ? { authoritativeRevisionId: OTHER_HEAD } : {});
        try {
          await settles(tab.host, expected(proposal), journal, journal.counts, counts);
          expect({ requests: tab.sorted(), calls: tab.calls, counts: journal.counts(),
            failures: tab.failures, unexpected: transport.unexpected }).toEqual({
            requests: loadRequests(test.workspace, proposal).sort(), calls, counts, failures: [], unexpected: [] });
        } finally {
          await tab.unmount();
        }
      } finally {
        journal.restore();
      }
    });
    expect(await stored(test.workspace)).toEqual(flights);
  } finally {
    await test.close();
  }
});

// Rule 4: a pin. The Journal check lists the Proposal only for a Rejection that waits. The Acceptance check gives
// `none` for it and starts no read of the Journal.
it("Acceptance pin: the load of a Rejection that waits", async () => {
  const test = await openJournalAppendTestWorkspace();
  const proposal = candidateFor(test.workspace);
  const transport = server(test.workspace, proposal, [rejected("lost"), rejected("lost")]);
  try {
    await expect(rejectDisplayedBlockProposal(rejectCall(test.workspace, proposal, transport.fetchImpl)))
      .rejects.toThrow();
    const journal = journalTransactions(test.workspace);
    try {
      await withActEnvironment(async () => {
        const tab = await load(test.workspace, proposal, transport.fetchImpl);
        try {
          await settles(tab.host, retryPage(proposal, "拒绝结果尚未确认。请重试同一操作。", "重试拒绝"), journal,
            journal.counts, { reads: 8, writes: 0 });
          expect({ requests: tab.sorted(), calls: tab.calls, counts: journal.counts(),
            failures: tab.failures, unexpected: transport.unexpected }).toEqual({
            requests: loadRequests(test.workspace, proposal).sort(), calls: [], counts: { reads: 8, writes: 0 },
            failures: [], unexpected: [] });
        } finally {
          await tab.unmount();
        }
      });
    } finally {
      journal.restore();
    }
    expect(await stored(test.workspace)).toEqual(["flight delivery_unknown nonce"]);
  } finally {
    await test.close();
  }
});

// A pin: a failed check shows its page at the failure, as on `e20c0a5f`, also while the check of another Proposal is
// open. The test holds the read of the flight of the Proposal, and the check of the other Proposal fails at its read of
// its flights (acceptance-journal.ts, the read of `reconcileDisplayedAcceptance`).
/** The order of the status lines of two Proposals is no product rule, so this view sorts them by Proposal (issue 2313). */
function statusesByProposal(host: HTMLElement) {
  const shown = page(host);
  return { ...shown, statuses: [...shown.statuses].sort((a, b) => String(a[0]).localeCompare(String(b[0]))) };
}

it("Acceptance pin: a failed check shows its page while another check is open", async () => {
  const test = await openJournalAppendTestWorkspace();
  const proposal = candidateFor(test.workspace);
  const other = appliedOther(proposal);
  const transport = server(test.workspace, proposal, [], [other]);
  const seen: string[] = [];
  let end = () => {};
  const journal = watchJournal(test.workspace, () => {}, (_method, range) => {
    if (isFlightRange(range, test.workspace, proposal)) seen.push("read");
    if (!isFlightRange(range, test.workspace, other) || seen.includes("failed")) return;
    seen.push("failed");
    throw new Error("The test fails the read of the flights of the other Proposal.");
  }, (event, range) => {
    if (event === "request" && isFlightRange(range, test.workspace, proposal)) seen.push("read done");
  });
  const held = heldRead(transport.fetchImpl, test.workspace, proposal);
  // The list answers only after the checks of the two Proposals started, so that the check of the Proposal comes
  // first also when each task starts late: a newer report puts the other Proposal first after the list (issue 2313).
  transport.holdList();
  try {
    await withActEnvironment(async () => {
      const tab = await load(test.workspace, proposal, held.fetchImpl, { locators: [locatorOf(proposal),
        locatorOf(other)], reportedAt: new Map([[other.proposal_id, Number.MAX_SAFE_INTEGER]]) });
      try {
        await expect.poll(held.requested).toBe(true);
        end = holdMetadata(journal.original);
        held.release();
        await expect.poll(() => seen).toEqual(["read", "failed"]);
        transport.releaseList();
        const expected = failedCheckPage(proposal, other);
        const shown = { ...expected, statuses: [...expected.statuses].sort((a, b) =>
          String(a[0]).localeCompare(String(b[0]))) };
        await expect.poll(() => statusesByProposal(tab.host), { timeout: 5000 }).toEqual(shown);
        // The read of the flight of the Proposal waits behind the test transaction: its check is open.
        expect(seen).toEqual(["read", "failed"]);
        end();
        await settles(tab.host, shown, journal, () => seen.length, 3, statusesByProposal);
        expect({ seen, requests: tab.sorted(), calls: tab.calls, failures: tab.failures,
          unexpected: transport.unexpected }).toEqual({ seen: ["read", "failed", "read done"],
          requests: [...loadRequests(test.workspace, proposal), ...loadRequests(test.workspace, other).slice(1)].sort(),
          calls: [], failures: [], unexpected: [] });
      } finally {
        end();
        held.release();
        transport.releaseList();
        await tab.unmount();
      }
    });
  } finally {
    end();
    held.release();
    journal.restore();
    await test.close();
  }
});

// A pin: tab A shows the retry of a flight, the load of tab B settles the flight, and the author clicks the retry in
// tab A. The retry finds no flight, and the end of the decision runs the check of the Journal again.
it("Acceptance pin: a retry click in a tab whose flight another tab settled shows the result", async () => {
  const test = await openJournalAppendTestWorkspace();
  const proposal = candidateFor(test.workspace);
  const transport = server(test.workspace, proposal, [accepted("lost"), accepted("lost")]);
  try {
    await lostAcceptance(test.workspace, proposal, transport.fetchImpl);
    await withActEnvironment(async () => {
      const journal = journalTransactions(test.workspace);
      // The read of the Proposal after the retry waits until the checks of the retry ended on the earlier read.
      const reread = heldRead(transport.fetchImpl, test.workspace, proposal);
      let fetchImpl = transport.fetchImpl;
      let first: Awaited<ReturnType<typeof load>> | undefined;
      try {
        first = await load(test.workspace, proposal, (input, init) => fetchImpl(input, init));
        await settles(first.host, retryPage(proposal, UNCONFIRMED), journal, journal.counts, { reads: 8, writes: 0 });
        transport.state.refusal = true;
        await settlingLoad(test.workspace, proposal, transport.fetchImpl);
        const from = first.requests.length;
        fetchImpl = reread.fetchImpl;
        const control = first.host.querySelector<HTMLButtonElement>("[data-proposal-decision] button");
        await act(async () => { control?.click(); });
        await expect.poll(() => ({ requested: reread.requested(), counts: journal.counts(), open: journal.open() }),
          { timeout: 5000 }).toEqual({ requested: true, counts: { reads: 32, writes: 1 }, open: 0 });
        reread.release();
        // The count of the tab has its load, the load of `settlingLoad`, and the checks of the retry on both reads.
        await settles(first.host, resultPage(proposal), journal, journal.counts, { reads: 36, writes: 1 });
        // The load, and then the reads that the end of the retry starts.
        expect({ requests: [first.requests.slice(0, from).sort(), first.sorted(from)], calls: first.calls,
          failures: first.failures, unexpected: transport.unexpected }).toEqual({ requests: [
          loadRequests(test.workspace, proposal).sort(), loadRequests(test.workspace, proposal).sort()],
          calls: ["onAccepted false", "onDecisionEnd"], failures: [], unexpected: [] });
      } finally {
        reread.release();
        await first?.unmount();
        journal.restore();
      }
    });
  } finally {
    await test.close();
  }
});
