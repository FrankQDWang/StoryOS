import { act } from "react";
import { expect, it } from "vitest";
import { openJournalAppendTestWorkspace } from "./local-edit-journal-append-fixture.ts";
import { candidateFor, proposalTransport, renderTab, withActEnvironment, type Proposal }
  from "./proposal-display-harness.ts";
import type { OpenProposalListAnswer } from "./scenario.ts";

it("shows the Proposal of the open Proposal list in a second tab that has no locator", async () => {
  const test = await openJournalAppendTestWorkspace();
  const proposal = candidateFor(test.workspace);
  const transport = proposalTransport(test.workspace, proposal, { proposals: [proposal], completeness: "complete" });
  await withActEnvironment(async () => {
    const tab = await renderTab(test.workspace, [], transport.fetchImpl);
    try {
      await expect.poll(() => tab.host.querySelector(`.block-proposal[data-proposal-id="${proposal.proposal_id}"]`)
        ?.getAttribute("data-proposal-eligibility")).toBe("eligible");
      expect({ reads: [...new Set(transport.reads)], failures: tab.failures })
        .toEqual({ reads: [proposal.proposal_id], failures: [] });
    } finally {
      await tab.unmount(); await test.close();
    }
  });
});

it.each<[string, string, OpenProposalListAnswer]>([
  ["failed", "the Chapter Head", "failed"],
  ["truncated", "the Chapter Head", { proposals: [], completeness: "truncated" }],
  ["failed", "an earlier base", "failed"],
  ["truncated", "an earlier base", { proposals: [], completeness: "truncated" }],
])("keeps the decision controls unavailable when the open Proposal list is %s for a Proposal on %s", async (_, base, list) => {
  const test = await openJournalAppendTestWorkspace();
  const proposal = { ...candidateFor(test.workspace), ...(base === "an earlier base"
    ? { base_authoritative_revision_id: "018f0000-0000-7001-8000-000000000e01" } : {}) };
  const transport = proposalTransport(test.workspace, proposal, list);
  const locator = { proposalId: proposal.proposal_id, runId: proposal.source.run_id,
    decisionId: proposal.source.decision_id };
  await withActEnvironment(async () => {
    const tab = await renderTab(test.workspace, [locator], transport.fetchImpl);
    try {
      const decoration = () => tab.host.querySelector(`.block-proposal[data-proposal-id="${proposal.proposal_id}"]`);
      await expect.poll(() => decoration()?.getAttribute("data-proposal-eligibility")).toBe("ineligible");
      await expect.poll(() => tab.host.querySelector("[data-manuscript-editor]")?.getAttribute("contenteditable"))
        .toBe("true");
      await expect.poll(transport.listAnswers).toBeGreaterThan(0);
      await act(async () => {});
      expect({ eligibility: decoration()?.getAttribute("data-proposal-eligibility"),
        controls: decoration()?.querySelectorAll("button").length,
        note: decoration()?.querySelector("[data-proposal-earlier-base]") ?? null, failures: tab.failures })
        .toEqual({ eligibility: "ineligible", controls: 0, note: null, failures: [] });
    } finally {
      await tab.unmount(); await test.close();
    }
  });
});

it("keeps the editor available for text input while the open Proposal list is still reading", async () => {
  const test = await openJournalAppendTestWorkspace();
  let releaseList = (): void => undefined;
  const listHeld = new Promise<Response>((resolve) => {
    releaseList = () => resolve(new Response(null, { status: 503 }));
  });
  let listReads = 0;
  const fetchImpl: typeof fetch = async (input) => {
    const path = new URL(input instanceof Request ? input.url : input).pathname;
    if (!path.endsWith("/open-proposals")) throw new Error(`No request handler: ${path}`);
    listReads += 1;
    return listHeld;
  };
  await withActEnvironment(async () => {
    const tab = await renderTab(test.workspace, [], fetchImpl);
    try {
      await expect.poll(() => listReads).toBeGreaterThan(0);
      await expect.poll(() => tab.host.querySelector("[data-manuscript-editor]")?.getAttribute("contenteditable"))
        .toBe("true");
      expect(tab.failures).toEqual([]);
    } finally {
      releaseList();
      await tab.unmount(); await test.close();
    }
  });
});

it("keeps text input available when the open Proposal list adds a Proposal after the editor is editable", async () => {
  const test = await openJournalAppendTestWorkspace();
  const proposal = candidateFor(test.workspace);
  const answered = proposalTransport(test.workspace, proposal, { proposals: [proposal], completeness: "complete" });
  let releaseList = (): void => undefined;
  const listReleased = new Promise<void>((resolve) => { releaseList = resolve; });
  const fetchImpl: typeof fetch = async (input, init) => {
    if (new URL(input instanceof Request ? input.url : input).pathname.endsWith("/open-proposals")) await listReleased;
    return answered.fetchImpl(input, init);
  };
  await withActEnvironment(async () => {
    const tab = await renderTab(test.workspace, [], fetchImpl);
    const editable: (string | null)[] = [];
    const observer = new MutationObserver(() => {
      editable.push(tab.host.querySelector("[data-manuscript-editor]")?.getAttribute("contenteditable") ?? null);
    });
    try {
      await expect.poll(() => tab.host.querySelector("[data-manuscript-editor]")?.getAttribute("contenteditable"))
        .toBe("true");
      observer.observe(tab.host, { attributes: true, attributeFilter: ["contenteditable"], subtree: true });
      releaseList();
      await expect.poll(() => tab.host.querySelector(`.block-proposal[data-proposal-id="${proposal.proposal_id}"]`)
        ?.getAttribute("data-proposal-eligibility")).toBe("eligible");
      expect({ editable: editable.filter((value) => value !== "true"), failures: tab.failures })
        .toEqual({ editable: [], failures: [] });
    } finally {
      observer.disconnect(); releaseList();
      await tab.unmount(); await test.close();
    }
  });
});

it("shows a withdrawn Proposal in no tab after the complete open Proposal list excludes it", async () => {
  const test = await openJournalAppendTestWorkspace();
  const open = candidateFor(test.workspace);
  const server: { proposal: Proposal; list: OpenProposalListAnswer } = {
    proposal: open, list: { proposals: [open], completeness: "complete" } };
  // The requests that started, and the answers whose body the display read (the client reads it with `text`).
  let started = 0;
  let answered = 0;
  const fetchImpl: typeof fetch = async (input, init) => {
    started += 1;
    const response = await proposalTransport(test.workspace, server.proposal, server.list).fetchImpl(input, init);
    const text = response.text.bind(response);
    return Object.assign(response, { text: async () => {
      const body = await text();
      answered += 1;
      return body;
    } });
  };
  const locator = { proposalId: open.proposal_id, runId: open.source.run_id, decisionId: open.source.decision_id };
  const decoration = (host: HTMLElement) =>
    host.querySelector(`.block-proposal[data-proposal-id="${open.proposal_id}"]`);
  await withActEnvironment(async () => {
    const before = await renderTab(test.workspace, [locator], fetchImpl);
    try {
      await expect.poll(() => decoration(before.host)?.getAttribute("data-proposal-eligibility")).toBe("eligible");
    } finally { await before.unmount(); }
    // Another tab withdraws the Proposal. Its Operation stays pending, and the open Proposal list excludes it.
    server.proposal = { ...open, closure: "withdrawn" };
    server.list = { proposals: [], completeness: "complete" };
    for (const locators of [[locator], []]) {
      let listed = false;
      const tab = await renderTab(test.workspace, locators, fetchImpl, undefined,
        { onSuggestionList: () => { listed = true; } });
      try {
        // `onSuggestionList` runs after the list and the checks; a dropped Proposal read can answer later (#2270).
        await expect.poll(() => ({ listed, open: started - answered }), { timeout: 5000 })
          .toEqual({ listed: true, open: 0 });
        const requests = started;
        // The handler of the last answer and the effects of its render run inside `act`.
        await act(async () => { await new Promise((resolve) => { setTimeout(resolve, 0); }); });
        expect({ locators: locators.length, shown: decoration(tab.host) !== null, failures: tab.failures,
          requests: started, open: started - answered }).toEqual({ locators: locators.length, shown: false,
          failures: [], requests, open: 0 });
      } finally { await tab.unmount(); }
    }
  });
  await test.close();
});

// A superseded Operation stays pending (ADR 0139), so the closure alone takes a candidate away, also before the open
// Proposal list answers. A 重新生成 takes the candidates of the versions of its turn away from its click (#2407).
it.each<[string, string, (runId: string, proposalId: string) => object, boolean]>([
  ["an open Proposal", "open", () => ({}), true],
  ["a superseded Proposal", "superseded", () => ({}), false],
  ["an open Proposal of a version that a 重新生成 replaces", "open",
    (runId) => ({ replaced: [{ turnRunId: runId, sourceRunIds: [runId] }] }), false],
  ["an open Proposal that the answer of that 重新生成 did not close", "open",
    (runId) => ({ replaced: [{ turnRunId: runId, sourceRunIds: [runId], closedProposalIds: [] }] }), true],
  ["an open Proposal that the answer of that 重新生成 closed", "open", (runId, proposalId) =>
    ({ replaced: [{ turnRunId: runId, sourceRunIds: [runId], closedProposalIds: [proposalId] }] }), false],
])("shows or hides the candidate of %s while the open Proposal list is still reading (closure %s)",
  async (_, closure, props, shown) => {
  const test = await openJournalAppendTestWorkspace();
  const proposal = { ...candidateFor(test.workspace), closure };
  const transport = proposalTransport(test.workspace, proposal, { proposals: [], completeness: "complete" });
  let releaseList = (): void => undefined;
  const listHeld = new Promise<Response>((resolve) => {
    releaseList = () => resolve(new Response(null, { status: 503 }));
  });
  let answered = 0;
  const fetchImpl: typeof fetch = async (input, init) => {
    if (new URL(input instanceof Request ? input.url : input).pathname.endsWith("/open-proposals")) return listHeld;
    const response = await transport.fetchImpl(input, init);
    const text = response.text.bind(response);
    return Object.assign(response, { text: async () => {
      const body = await text();
      answered += 1;
      return body;
    } });
  };
  const locator = { proposalId: proposal.proposal_id, runId: proposal.source.run_id,
    decisionId: proposal.source.decision_id };
  await withActEnvironment(async () => {
    const tab = await renderTab(test.workspace, [locator], fetchImpl, undefined,
      props(proposal.source.run_id, proposal.proposal_id));
    try {
      await expect.poll(() => answered).toBe(1);
      // The handler of the answer and the effects of its render run inside `act`.
      await act(async () => { await new Promise((resolve) => { setTimeout(resolve, 0); }); });
      if (shown) {
        await expect.poll(() => tab.host.querySelector(`.block-proposal[data-proposal-id="${proposal.proposal_id}"]`))
          .not.toBeNull();
      }
      expect({ shown: tab.host.querySelector(`.block-proposal[data-proposal-id="${proposal.proposal_id}"]`) !== null,
        failures: tab.failures }).toEqual({ shown, failures: [] });
    } finally {
      releaseList();
      await tab.unmount(); await test.close();
    }
  });
});
