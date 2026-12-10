import { act } from "react";
import { expect, it } from "vitest";

import { readAcceptanceJournal } from "../../src/acceptance-journal.ts";
import type { EditorReadyState } from "../../src/editor-types.ts";
import { acceptDisplayedBlockProposal, rejectDisplayedBlockProposal } from "../../src/proposal-decision-flow.ts";
import { acceptCall, accepted, rejectCall, rejected, server } from "./decision-page-fake.ts";
import { openJournalAppendTestWorkspace } from "./local-edit-journal-append-fixture.ts";
import { candidateFor, page, renderTab, stored, withActEnvironment, type Proposal }
  from "./proposal-display-harness.ts";

// #2192: on the load on which the check of the Journal settles an Acceptance, the page shows the result on that load.
// Each wait of these tests is outside `act`, and each test ends its loads only after the checks of the load end.

const REFUSED = "上次接受请求已被拒绝，候选文字仍保留。";
const UNCONFIRMED = "接受结果尚未确认。请重试同一操作。";
/** The page of a failed check of the Acceptances (the `catch` of the check): each read Proposal shows the retry. */
const failedCheckPage = (proposal: Proposal, other: Proposal) => ({ editable: "false", cards: [proposal.proposal_id],
  controls: [[proposal.proposal_id, "重试接受"], [proposal.proposal_id, "× 拒绝"]],
  statuses: [[proposal.proposal_id, `${UNCONFIRMED}重试接受`, ["重试接受"]],
    [other.proposal_id, "正文已变化；此次接受结果尚未确认。请重试同一操作。重试接受", ["重试接受"]]] });
/** The page of a load whose read of the Proposal failed with an answer that stops, after the refusal: no card. */
const failedReadPage = (proposal: Proposal) => ({ editable: "true", cards: [], controls: [],
  statuses: [[proposal.proposal_id, REFUSED, []]] });
/** The Chapter Head that the open of a tab shows when it is not the expected Head of the Acceptance. */
const OTHER_HEAD = "018f0000-0000-7001-8000-000000219201";

const pause = (ms: number) => new Promise((resolve) => { setTimeout(resolve, ms); });
const decisionPage = (proposal: Proposal, statuses: [string, string, string[]][]) => ({ editable: "true",
  cards: [proposal.proposal_id], controls: [[proposal.proposal_id, "✓ 接受"], [proposal.proposal_id, "× 拒绝"]],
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

/**
 * A fetch that holds the read of `proposal` until `release`. `release` with an answer gives that answer to the read.
 * The other requests go to `fetchImpl`.
 */
function heldRead(fetchImpl: typeof fetch, proposal: Proposal) {
  let requested = false;
  let release: (answer?: () => Response) => void = () => {};
  const released = new Promise<(() => Response) | undefined>((resolve) => { release = resolve; });
  const held: typeof fetch = async (input, init) => {
    if (requestName(input, init).endsWith(`/proposals/${proposal.proposal_id}`)) {
      requested = true;
      const answer = await released;
      if (answer !== undefined) return answer();
    }
    return fetchImpl(input, init);
  };
  return { fetchImpl: held, requested: () => requested, release };
}

/** The lower end of the key range of the flights of `proposal` in the store `metadata` of the Journal. */
const flightRange = (workspace: EditorReadyState, proposal: Proposal) =>
  `acceptance:${workspace.partition.journal_partition_id}:${proposal.proposal_id}:`;

/**
 * Watches the Journal database. `start` runs before each new transaction. `request` runs at each `getAll` and
 * `getAllKeys` request on the store `metadata` with a key range, and it can throw to fail the request.
 */
function watchJournal(workspace: EditorReadyState, start: (mode: IDBTransactionMode) => void,
  request: (lower: unknown) => void) {
  const database = workspace.database;
  const original = database.transaction.bind(database);
  Object.assign(database, { transaction: (stores: string | string[], mode?: IDBTransactionMode,
    options?: IDBTransactionOptions) => {
    start(mode ?? "readonly");
    const transaction = original(stores, mode, options);
    const objectStore = transaction.objectStore.bind(transaction);
    Object.assign(transaction, { objectStore: (name: string) => {
      const store = objectStore(name);
      if (name !== "metadata") return store;
      const getAll = store.getAll.bind(store);
      const getAllKeys = store.getAllKeys.bind(store);
      const seen = (query?: IDBValidKey | IDBKeyRange | null) => {
        if (query instanceof IDBKeyRange) request(query.lower);
      };
      return Object.assign(store, {
        getAll: (query?: IDBValidKey | IDBKeyRange | null, count?: number) => {
          seen(query);
          return getAll(query, count);
        },
        getAllKeys: (query?: IDBValidKey | IDBKeyRange | null, count?: number) => {
          seen(query);
          return getAllKeys(query, count);
        },
      });
    } });
    return transaction;
  } });
  return { original, restore: () => { Reflect.deleteProperty(database, "transaction"); } };
}

/**
 * A test `readwrite` transaction on `metadata`: each transaction on `metadata` that starts later waits until the
 * returned function ends it. A test calls it also when it fails.
 */
function holdMetadata(original: IDBDatabase["transaction"]) {
  let holding = true;
  const hold = original("metadata", "readwrite");
  const keep = () => { hold.objectStore("metadata").get("hold").onsuccess = () => { if (holding) keep(); }; };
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
 * Counts the transactions of the Journal database: a read is a `readonly` transaction, and a write is a `readwrite`
 * transaction.
 */
function journalTransactions(workspace: EditorReadyState) {
  const database = workspace.database;
  const original = database.transaction.bind(database);
  const modes: string[] = [];
  Object.assign(database, { transaction: (stores: string | string[], mode?: IDBTransactionMode,
    options?: IDBTransactionOptions) => {
    modes.push(mode ?? "readonly");
    return original(stores, mode, options);
  } });
  return {
    counts: () => ({ reads: modes.filter((mode) => mode === "readonly").length,
      writes: modes.filter((mode) => mode === "readwrite").length }),
    restore: () => { Reflect.deleteProperty(database, "transaction"); },
  };
}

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

/** Waits until the page is `expected`, and then one second more: the page stays `expected`. */
async function settles(host: HTMLElement, expected: object) {
  await expect.poll(() => page(host), { timeout: 5000 }).toEqual(expected);
  await pause(1000);
  expect(page(host)).toEqual(expected);
}

/** An Acceptance with no answer: the flow sends the command two times, and the flight stays `delivery_unknown`. */
async function lostAcceptance(workspace: EditorReadyState, proposal: Proposal, fetchImpl: typeof fetch) {
  await expect(acceptDisplayedBlockProposal(acceptCall(workspace, proposal, fetchImpl))).rejects.toThrow();
  expect(await stored(workspace)).toEqual(["flight delivery_unknown nonce"]);
}

const settlements = async (workspace: EditorReadyState) => (await readAcceptanceJournal(workspace)).groups
  .map((group) => (group.settlement as { kind: string }).kind);

/**
 * A load that settles the recorded refusal, in a tab that ends after the load: it waits until the Journal has the
 * refusal. It does not read the page, which this ticket changes.
 */
async function settlingLoad(workspace: EditorReadyState, proposal: Proposal, fetchImpl: typeof fetch) {
  const tab = await load(workspace, proposal, fetchImpl);
  try {
    await expect.poll(() => settlements(workspace), { timeout: 5000 }).toEqual(["refused"]);
    expect(tab.sorted()).toEqual(loadRequests(workspace, proposal).sort());
  } finally {
    await tab.unmount();
  }
}

it("Acceptance: the load that settles a recorded refusal shows the result on that load, with no click", async () => {
  const test = await openJournalAppendTestWorkspace();
  const proposal = candidateFor(test.workspace);
  const transport = server(test.workspace, proposal, [accepted("lost"), accepted("lost")]);
  try {
    await lostAcceptance(test.workspace, proposal, transport.fetchImpl);
    transport.state.refusal = true;
    await withActEnvironment(async () => {
      const tab = await load(test.workspace, proposal, transport.fetchImpl);
      try {
        await settles(tab.host, resultPage(proposal));
        // Also between the two runs of the second check, when the page shows the result that is not confirmed.
        expect({ requests: tab.sorted(), calls: tab.calls, failures: tab.failures,
          unexpected: transport.unexpected }).toEqual({ requests: loadRequests(test.workspace, proposal).sort(),
          calls: [], failures: [], unexpected: [] });
      } finally {
        await tab.unmount();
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
          await expect.poll(() => page(tab.host), { timeout: 5000 }).toEqual(resultPage(proposal));
          const counts = journal.counts();
          await pause(1000);
          expect({ counts, later: journal.counts(), page: page(tab.host), requests: tab.sorted(),
            unexpected: transport.unexpected }).toEqual({ counts: { reads: 15, writes: 1 }, later: counts,
            page: resultPage(proposal), requests: loadRequests(test.workspace, proposal).sort(), unexpected: [] });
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
// holds the reads of the flight (the requests on `metadata` with the key range of the flights of the Proposal) until
// both tabs made them. The later write finds no flight and changes nothing (acceptance-journal.ts, `writeFlight`),
// and its check still gives `refused`.
it("Acceptance: two tabs that read the flight before a write both show the result of the refusal", async () => {
  const test = await openJournalAppendTestWorkspace();
  const proposal = candidateFor(test.workspace);
  const transport = server(test.workspace, proposal, [accepted("lost"), accepted("lost")]);
  const order: string[] = [];
  let end = () => {};
  try {
    await lostAcceptance(test.workspace, proposal, transport.fetchImpl);
    transport.state.refusal = true;
    const journal = watchJournal(test.workspace, (mode) => { if (mode === "readwrite") order.push("write"); },
      (lower) => {
        if (lower !== flightRange(test.workspace, proposal)) return;
        order.push("read");
        if (order.length === 2) end();
      });
    try {
      const held = [heldRead(transport.fetchImpl, proposal), heldRead(transport.fetchImpl, proposal)];
      await withActEnvironment(async () => {
        const tabs = [await load(test.workspace, proposal, held[0]!.fetchImpl),
          await load(test.workspace, proposal, held[1]!.fetchImpl)];
        try {
          // The checks of the Proposals start only after the reads of the Proposal.
          await expect.poll(() => held.every((item) => item.requested())).toBe(true);
          end = holdMetadata(journal.original);
          for (const item of held) item.release();
          for (const tab of tabs) await settles(tab.host, resultPage(proposal));
          // The second write is that of the later tab, which finds no flight. Each tab then reads again and finds none.
          expect({ order, requests: tabs.map((tab) => tab.sorted()), calls: tabs.map((tab) => tab.calls),
            failures: tabs.map((tab) => tab.failures), unexpected: transport.unexpected }).toEqual({
            order: ["read", "read", "write", "write", "read", "read"],
            requests: [loadRequests(test.workspace, proposal).sort(), loadRequests(test.workspace, proposal).sort()],
            calls: [[], []], failures: [[], []], unexpected: [] });
        } finally {
          end();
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
// Proposal of tab B waits. The load of tab A settles the Acceptance. Then the Acceptance check of tab B finds no
// flight.
it("Acceptance: a tab whose Acceptance another tab settled between its two checks shows the result", async () => {
  const test = await openJournalAppendTestWorkspace();
  const proposal = candidateFor(test.workspace);
  const transport = server(test.workspace, proposal, [accepted("lost"), accepted("lost")]);
  try {
    await lostAcceptance(test.workspace, proposal, transport.fetchImpl);
    transport.state.refusal = true;
    const held = heldRead(transport.fetchImpl, proposal);
    await withActEnvironment(async () => {
      // The mount creates the reads of the Journal check of tab B before the write of tab A, so they come first.
      const second = await load(test.workspace, proposal, held.fetchImpl);
      try {
        await expect.poll(held.requested).toBe(true);
        const first = await load(test.workspace, proposal, transport.fetchImpl);
        try {
          await settles(first.host, resultPage(proposal));
          expect(first.sorted()).toEqual(loadRequests(test.workspace, proposal).sort());
        } finally {
          await first.unmount();
        }
        held.release();
        await settles(second.host, resultPage(proposal));
        expect({ requests: second.sorted(), calls: second.calls, failures: second.failures,
          unexpected: transport.unexpected }).toEqual({ requests: loadRequests(test.workspace, proposal).sort(),
          calls: [], failures: [], unexpected: [] });
      } finally {
        await second.unmount();
      }
    });
  } finally {
    await test.close();
  }
});

// The tab gets the locator of a new report of another Proposal, whose Operation the Server applied, while the write of
// the refusal waits. So a later run of the Acceptance check replaces the run that writes. The new locator reads the open
// list again and reads the other Proposal. The later run finds no flight, gives `none` for the listed Acceptance, and
// starts one more read of the Journal (block-proposal-display.tsx, the `finally` of the Acceptance check).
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
  try {
    await lostAcceptance(test.workspace, proposal, transport.fetchImpl);
    transport.state.refusal = true;
    const journal = watchJournal(test.workspace, (mode) => {
      if (step === "replace") {
        step = "done";
        end();
      }
      if (step === "write" && mode === "readwrite") {
        // A transaction on the same store comes first: it holds the write until the later run starts a transaction.
        step = "replace";
        end = holdMetadata(journal.original);
        locators = [locatorOf(proposal), locatorOf(other)];
        reportedAt = new Map([[other.proposal_id, Number.MAX_SAFE_INTEGER]]);
        void replace();
      }
    }, () => {});
    const from = transport.requests.length;
    await withActEnvironment(async () => {
      const tab = await renderTab(test.workspace, locators, transport.fetchImpl, async () => {},
        { get locators() { return locators; }, get reportedAt() { return reportedAt; } });
      replace = tab.rerender;
      try {
        await settles(tab.host, resultPage(proposal));
        expect({ step, requests: transport.requests.slice(from), failures: tab.failures,
          unexpected: transport.unexpected }).toEqual({ step: "done", requests: [...loadRequests(test.workspace,
          proposal), ...loadRequests(test.workspace, other)], failures: [], unexpected: [] });
      } finally {
        end();
        await tab.unmount();
      }
    });
  } finally {
    end();
    Reflect.deleteProperty(test.workspace.database, "transaction");
    await test.close();
  }
});

// Tab B lists the Acceptance, and its read of the Proposal waits. The load of tab A settles the Acceptance. Then the
// read of tab B fails with an answer that stops: the check of tab B finds that no Acceptance waits
// (`hasPendingDisplayedAcceptance`). A new load with the same failed read gives the same page.
it("Acceptance: a tab whose read of the Proposal failed after another tab settled the Acceptance shows the result",
  async () => {
  const test = await openJournalAppendTestWorkspace();
  const proposal = candidateFor(test.workspace);
  const transport = server(test.workspace, proposal, [accepted("lost"), accepted("lost")]);
  try {
    await lostAcceptance(test.workspace, proposal, transport.fetchImpl);
    transport.state.refusal = true;
    const held = heldRead(transport.fetchImpl, proposal);
    const failing = heldRead(transport.fetchImpl, proposal);
    failing.release(notFound);
    await withActEnvironment(async () => {
      const second = await load(test.workspace, proposal, held.fetchImpl);
      try {
        await expect.poll(held.requested).toBe(true);
        const first = await load(test.workspace, proposal, transport.fetchImpl);
        try {
          await settles(first.host, resultPage(proposal));
          expect(first.sorted()).toEqual(loadRequests(test.workspace, proposal).sort());
        } finally {
          await first.unmount();
        }
        held.release(notFound);
        await settles(second.host, failedReadPage(proposal));
        const third = await load(test.workspace, proposal, failing.fetchImpl);
        try {
          await settles(third.host, failedReadPage(proposal));
          expect({ requests: [second.sorted(), third.sorted()], calls: [second.calls, third.calls],
            failures: [second.failures, third.failures], unexpected: transport.unexpected }).toEqual({
            requests: [loadRequests(test.workspace, proposal).sort(), loadRequests(test.workspace, proposal).sort()],
            calls: [[], []], failures: [[], []], unexpected: [] });
        } finally {
          await third.unmount();
        }
      } finally {
        await second.unmount();
      }
    });
  } finally {
    await test.close();
  }
});

// The load reads two Proposals. The check of the other Proposal fails: the test throws at its request on `metadata`
// with the key range of its flights (acceptance-journal.ts, the read of `reconcileDisplayedAcceptance`). A test
// transaction holds the write of the refusal until that failure, so the write ends after it.
it("Acceptance: a check of another Proposal that fails while the write of the refusal waits does not stop the result",
  async () => {
  const test = await openJournalAppendTestWorkspace();
  const proposal = candidateFor(test.workspace);
  const other = appliedOther(proposal);
  const transport = server(test.workspace, proposal, [accepted("lost"), accepted("lost")], [other]);
  let failed = false;
  let written = false;
  let end = () => {};
  try {
    await lostAcceptance(test.workspace, proposal, transport.fetchImpl);
    transport.state.refusal = true;
    const journal = watchJournal(test.workspace, (mode) => {
      if (mode !== "readwrite" || written) return;
      written = true;
      if (!failed) end = holdMetadata(journal.original);
    }, (lower) => {
      if (lower !== flightRange(test.workspace, other) || failed) return;
      failed = true;
      end();
      throw new Error("The test fails the read of the flights of the other Proposal.");
    });
    try {
      await withActEnvironment(async () => {
        const tab = await load(test.workspace, proposal, transport.fetchImpl, { locators: [locatorOf(proposal),
          locatorOf(other)], reportedAt: new Map([[other.proposal_id, Number.MAX_SAFE_INTEGER]]) });
        try {
          await settles(tab.host, resultPage(proposal));
          expect({ failed, written, requests: tab.sorted(), calls: tab.calls, failures: tab.failures,
            unexpected: transport.unexpected }).toEqual({ failed: true, written: true, requests: [
              ...loadRequests(test.workspace, proposal), ...loadRequests(test.workspace, other).slice(1)].sort(),
            calls: [], failures: [], unexpected: [] });
        } finally {
          end();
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
          await settles(tab.host, expected(proposal));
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
          await settles(tab.host, retryPage(proposal, "拒绝结果尚未确认。请重试同一操作。", "重试拒绝"));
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
it("Acceptance pin: a failed check shows its page while another check is open", async () => {
  const test = await openJournalAppendTestWorkspace();
  const proposal = candidateFor(test.workspace);
  const other = appliedOther(proposal);
  const transport = server(test.workspace, proposal, [], [other]);
  const seen: string[] = [];
  let end = () => {};
  const journal = watchJournal(test.workspace, () => {}, (lower) => {
    if (lower === flightRange(test.workspace, proposal)) seen.push("read");
    if (lower !== flightRange(test.workspace, other) || seen.includes("failed")) return;
    seen.push("failed");
    throw new Error("The test fails the read of the flights of the other Proposal.");
  });
  try {
    const held = heldRead(transport.fetchImpl, proposal);
    await withActEnvironment(async () => {
      const tab = await load(test.workspace, proposal, held.fetchImpl, { locators: [locatorOf(proposal),
        locatorOf(other)], reportedAt: new Map([[other.proposal_id, Number.MAX_SAFE_INTEGER]]) });
      try {
        await expect.poll(held.requested).toBe(true);
        end = holdMetadata(journal.original);
        held.release();
        await expect.poll(() => page(tab.host), { timeout: 5000 }).toEqual(failedCheckPage(proposal, other));
        // The read of the flight of the Proposal waits behind the test transaction: its check is open.
        expect(seen).toEqual(["read", "failed"]);
        end();
        await settles(tab.host, failedCheckPage(proposal, other));
        expect({ requests: tab.sorted(), calls: tab.calls, failures: tab.failures,
          unexpected: transport.unexpected }).toEqual({ requests: [...loadRequests(test.workspace, proposal),
          ...loadRequests(test.workspace, other).slice(1)].sort(), calls: [], failures: [], unexpected: [] });
      } finally {
        end();
        await tab.unmount();
      }
    });
  } finally {
    end();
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
      const first = await load(test.workspace, proposal, transport.fetchImpl);
      try {
        await settles(first.host, retryPage(proposal, UNCONFIRMED));
        transport.state.refusal = true;
        await settlingLoad(test.workspace, proposal, transport.fetchImpl);
        const from = first.requests.length;
        const control = first.host.querySelector<HTMLButtonElement>("[data-proposal-decision] button");
        await act(async () => { control?.click(); });
        await settles(first.host, resultPage(proposal));
        // The load, and then the reads that the end of the retry starts.
        expect({ requests: [first.requests.slice(0, from).sort(), first.sorted(from)], calls: first.calls,
          failures: first.failures, unexpected: transport.unexpected }).toEqual({ requests: [
          loadRequests(test.workspace, proposal).sort(), loadRequests(test.workspace, proposal).sort()],
          calls: ["onAccepted false", "onDecisionEnd"], failures: [], unexpected: [] });
      } finally {
        await first.unmount();
      }
    });
  } finally {
    await test.close();
  }
});
