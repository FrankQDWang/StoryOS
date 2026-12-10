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

/** A fetch that holds the read of `proposal` until `release`. The other requests go to `fetchImpl`. */
function heldRead(fetchImpl: typeof fetch, proposal: Proposal) {
  let requested = false;
  let release = () => {};
  const released = new Promise<void>((resolve) => { release = resolve; });
  const held: typeof fetch = async (input, init) => {
    if (new URL(input instanceof Request ? input.url : input).pathname.endsWith(`/proposals/${proposal.proposal_id}`)) {
      requested = true;
      await released;
    }
    return fetchImpl(input, init);
  };
  return { fetchImpl: held, requested: () => requested, release };
}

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

/** One load of the Chapter: a new tab that records each call of `onAccepted` and `onDecisionEnd`. */
async function load(workspace: EditorReadyState, proposal: Proposal, fetchImpl: typeof fetch, props: object = {}) {
  const calls: string[] = [];
  const tab = await renderTab(workspace, [{ proposalId: proposal.proposal_id, runId: proposal.source.run_id,
    decisionId: proposal.source.decision_id }], fetchImpl, async (settled) => { calls.push(`onAccepted ${settled}`); },
  { onDecisionEnd: () => { calls.push("onDecisionEnd"); }, ...props });
  return { ...tab, calls };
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
    const from = transport.requests.length;
    await withActEnvironment(async () => {
      const tab = await load(test.workspace, proposal, transport.fetchImpl);
      try {
        await settles(tab.host, resultPage(proposal));
        // Also between the two runs of the second check, when the page shows the result that is not confirmed.
        expect({ requests: transport.requests.slice(from), calls: tab.calls, failures: tab.failures,
          unexpected: transport.unexpected }).toEqual({ requests: loadRequests(test.workspace, proposal), calls: [],
          failures: [], unexpected: [] });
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
          await settles(tab.host, resultPage(proposal));
          const counts = journal.counts();
          await pause(1000);
          expect({ counts, later: journal.counts(), unexpected: transport.unexpected })
            .toEqual({ counts: { reads: 15, writes: 1 }, later: counts, unexpected: [] });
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

// Two tabs load at one time, and each reads the flight before the other writes it: the first read of
// `reconcileDisplayedAcceptance` waits behind a test transaction until the other tab starts its read. The later write
// finds no flight and changes nothing (acceptance-journal.ts, `writeFlight`), and its check still gives `refused`.
it("Acceptance: two tabs that read the flight before a write both show the result of the refusal", async () => {
  const test = await openJournalAppendTestWorkspace();
  const proposal = candidateFor(test.workspace);
  const transport = server(test.workspace, proposal, [accepted("lost"), accepted("lost")]);
  const database = test.workspace.database;
  const original = database.transaction.bind(database);
  const order: string[] = [];
  try {
    await lostAcceptance(test.workspace, proposal, transport.fetchImpl);
    transport.state.refusal = true;
    Object.assign(database, { transaction: (stores: string | string[], mode?: IDBTransactionMode,
      options?: IDBTransactionOptions) => {
      if (mode === "readwrite") order.push("write");
      // The read of the Withdrawals of a load has the same arguments, so only the stack tells the two apart.
      if (stores === "metadata" && mode === "readonly"
        && (new Error().stack ?? "").includes("reconcileDisplayedAcceptance")) {
        order.push("read");
        if (order.length === 1) {
          const hold = original("metadata", "readwrite");
          const keep = () => {
            hold.objectStore("metadata").get("hold").onsuccess = () => { if (order.length === 1) keep(); };
          };
          keep();
        }
      }
      return original(stores, mode, options);
    } });
    const from = transport.requests.length;
    const held = [heldRead(transport.fetchImpl, proposal), heldRead(transport.fetchImpl, proposal)];
    await withActEnvironment(async () => {
      const tabs = [await load(test.workspace, proposal, held[0]!.fetchImpl),
        await load(test.workspace, proposal, held[1]!.fetchImpl)];
      try {
        // Both tabs read the Journal at the mount. The checks of the Proposals start when both reads go.
        await expect.poll(() => held.every((item) => item.requested())).toBe(true);
        for (const item of held) item.release();
        for (const tab of tabs) await settles(tab.host, resultPage(proposal));
        // The second write is that of the later tab, which finds no flight. Each tab then reads again and finds none.
        expect({ order, requests: transport.requests.slice(from).sort(),
          calls: tabs.map((tab) => tab.calls), failures: tabs.map((tab) => tab.failures),
          unexpected: transport.unexpected }).toEqual({ order: ["read", "read", "write", "write", "read", "read"],
          requests: [...loadRequests(test.workspace, proposal), ...loadRequests(test.workspace, proposal)].sort(),
          calls: [[], []], failures: [[], []], unexpected: [] });
      } finally {
        for (const tab of tabs) await tab.unmount();
      }
    });
    expect({ stored: await stored(test.workspace), settlements: await settlements(test.workspace) })
      .toEqual({ stored: [], settlements: ["refused"] });
  } finally {
    Reflect.deleteProperty(database, "transaction");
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
    const from = transport.requests.length;
    const held = heldRead(transport.fetchImpl, proposal);
    await withActEnvironment(async () => {
      // The mount creates the reads of the Journal check of tab B before the write of tab A, so they come first.
      const second = await load(test.workspace, proposal, held.fetchImpl);
      try {
        await expect.poll(held.requested).toBe(true);
        const first = await load(test.workspace, proposal, transport.fetchImpl);
        try { await settles(first.host, resultPage(proposal)); } finally { await first.unmount(); }
        held.release();
        await settles(second.host, resultPage(proposal));
        expect({ requests: transport.requests.slice(from).sort(), calls: second.calls, failures: second.failures,
          unexpected: transport.unexpected }).toEqual({ requests: [...loadRequests(test.workspace, proposal),
          ...loadRequests(test.workspace, proposal)].sort(), calls: [], failures: [], unexpected: [] });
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
  const other = { ...proposal, proposal_id: "018f0000-0000-7001-8000-000000219202", operation_resolution: "applied",
    reservation_state: "resolved", operations: proposal.operations.map((operation) => ({ ...operation,
      resolution: "applied", reservation_state: "resolved" })) };
  const transport = server(test.workspace, proposal, [accepted("lost"), accepted("lost")], [other]);
  const database = test.workspace.database;
  const original = database.transaction.bind(database);
  const locator = (item: Proposal) => ({ proposalId: item.proposal_id, runId: item.source.run_id,
    decisionId: item.source.decision_id });
  let locators = [locator(proposal)];
  let reportedAt = new Map<string, number>();
  let step: "write" | "replace" | "done" = "write";
  let replace = async () => {};
  try {
    await lostAcceptance(test.workspace, proposal, transport.fetchImpl);
    transport.state.refusal = true;
    Object.assign(database, { transaction: (stores: string | string[], mode?: IDBTransactionMode,
      options?: IDBTransactionOptions) => {
      if (step === "replace") step = "done";
      if (step === "write" && mode === "readwrite") {
        // A transaction on the same store comes first: it holds the write until the later run starts a transaction.
        step = "replace";
        const hold = original("metadata", "readwrite");
        const keep = () => { hold.objectStore("metadata").get("hold").onsuccess = () => { if (step === "replace") keep(); }; };
        keep();
        locators = [locator(proposal), locator(other)];
        reportedAt = new Map([[other.proposal_id, Number.MAX_SAFE_INTEGER]]);
        void replace();
      }
      return original(stores, mode, options);
    } });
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
        await tab.unmount();
      }
    });
  } finally {
    Reflect.deleteProperty(database, "transaction");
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
      const from = transport.requests.length;
      const journal = journalTransactions(test.workspace);
      try {
        const tab = await load(test.workspace, proposal, transport.fetchImpl,
          row === "applied" ? { authoritativeRevisionId: OTHER_HEAD } : {});
        try {
          await settles(tab.host, expected(proposal));
          expect({ requests: transport.requests.slice(from), calls: tab.calls, counts: journal.counts(),
            failures: tab.failures, unexpected: transport.unexpected }).toEqual({
            requests: loadRequests(test.workspace, proposal), calls, counts, failures: [], unexpected: [] });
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
    const from = transport.requests.length;
    const journal = journalTransactions(test.workspace);
    try {
      await withActEnvironment(async () => {
        const tab = await load(test.workspace, proposal, transport.fetchImpl);
        try {
          await settles(tab.host, retryPage(proposal, "拒绝结果尚未确认。请重试同一操作。", "重试拒绝"));
          expect({ requests: transport.requests.slice(from), calls: tab.calls, counts: journal.counts(),
            failures: tab.failures, unexpected: transport.unexpected }).toEqual({
            requests: loadRequests(test.workspace, proposal), calls: [], counts: { reads: 8, writes: 0 },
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
        const from = transport.requests.length;
        const control = first.host.querySelector<HTMLButtonElement>("[data-proposal-decision] button");
        await act(async () => { control?.click(); });
        await settles(first.host, resultPage(proposal));
        expect({ requests: transport.requests.slice(from), calls: first.calls, failures: first.failures,
          unexpected: transport.unexpected }).toEqual({ requests: loadRequests(test.workspace, proposal),
          calls: ["onAccepted false", "onDecisionEnd"], failures: [], unexpected: [] });
      } finally {
        await first.unmount();
      }
    });
  } finally {
    await test.close();
  }
});
