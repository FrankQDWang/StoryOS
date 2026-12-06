import { act, createElement, useSyncExternalStore } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import proposalFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-proposal.json";
import { BlockProposalDisplay, type ProposalLocator } from "../../src/block-proposal-display.tsx";
import { createEditorSessionWritingController } from "../../src/editor-session-writing.ts";
import type { EditorReadyState } from "../../src/editor-types.ts";
import { decide, historyId } from "./journal-decision-fixture.ts";
import { openJournalAppendTestWorkspace } from "./local-edit-journal-append-fixture.ts";
import { candidateFor, withActEnvironment, type Proposal } from "./proposal-display-harness.ts";
import { jsonResponse } from "./scenario.ts";

// #2105: the editor reads a Proposal only for a use, a refresh reads only the Proposals that can have changed, and a
// read with no answer is read again after a wait (ADR 0063, ADR 0112 section 6).
const id = (kind: number, index: number) => `018f0000-0000-7001-8000-00002105${kind}${String(index).padStart(3, "0")}`;

/** The open Proposal `index` of the Chapter of `workspace`, at the revision `revision`. */
function proposalAt(workspace: EditorReadyState, index: number, revision = 0): Proposal {
  const candidate = candidateFor(workspace);
  const text = `Candidate ${index}.`;
  return { ...candidate, proposal_id: id(1, index), revision_id: id(2, index * 10 + revision), operation_id: id(3, index),
    candidate_text: text, operations: candidate.operations.map((operation) => ({ ...operation,
      operation_id: id(3, index), candidate_text: text })) };
}

const locatorOf = (proposal: Proposal): ProposalLocator => ({ proposalId: proposal.proposal_id,
  runId: proposal.source.run_id, decisionId: proposal.source.decision_id });

/**
 * The next answer of a request: a status of a problem, a Proposal of another source, an answer of another Project, a
 * given revision of the Proposal, or a hold until `release`.
 */
type Answer = { status: number } | { source: "other" } | { scope: "other" } | { revision: Proposal } | { hold: true };

/**
 * A fake Server of the open Proposal list of the Chapter and of the Proposal reads of `stored`. As on the Server, the
 * list has `listed` at their current revisions, and a read gives the current revision. `next(name, ...)` gives the
 * next answers of the request `name`. It records each other request and throws.
 */
function fakeServer(workspace: EditorReadyState) {
  const scope = workspace.partition.project_scope;
  const P = `/api/v1/projects/${scope.project_id}`;
  const list = `GET ${P}/chapters/${workspace.session.base_snapshot.chapter_id}/open-proposals`;
  const read = (proposal: Proposal) => `GET ${P}/proposals/${proposal.proposal_id}`;
  const answers = new Map<string, Answer[]>();
  const held = new Map<string, ((answer?: Answer) => void)[]>();
  const server = {
    list, read,
    stored: new Map<string, Proposal>(),
    listed: [] as string[],
    completeness: "complete" as "complete" | "truncated" | "failed",
    requests: [] as string[], unexpected: [] as string[], inFlight: 0,
    /** Stores `proposals` as the current revisions. `listed` puts them in the open list too. */
    store(proposals: Proposal[], listed = true) {
      for (const proposal of proposals) {
        server.stored.set(proposal.proposal_id, proposal);
        if (listed && !server.listed.includes(proposal.proposal_id)) server.listed.push(proposal.proposal_id);
      }
    },
    next(name: string, ...given: Answer[]) { answers.set(name, [...answers.get(name) ?? [], ...given]); },
    /** Ends the held request `name` with `answer`, or with the answer of the Server. */
    release(name: string, answer?: Answer) { held.get(name)?.shift()?.(answer); },
    isHeld: (name: string) => (held.get(name)?.length ?? 0) > 0,
    count: (name: string) => server.requests.filter((request) => request === name).length,
    after: (from: number) => server.requests.slice(from).sort(),
  };
  const problem = (status: number) => jsonResponse({ schema_id: "storyos.problem.v1",
    code: status === 404 ? "resource_unavailable" : "project_store_unavailable", message: "Not available." }, status);
  const respond = (name: string, answer: Answer | undefined): Response => {
    if (answer !== undefined && "status" in answer) return problem(answer.status);
    if (name === list) {
      if (server.completeness === "failed") return problem(503);
      return jsonResponse({ schema_id: "storyos.query.chapter-open-proposals.response.v1",
        correlation_id: id(9, 1), project_scope: scope, chapter_id: workspace.session.base_snapshot.chapter_id,
        completeness: server.completeness, proposals: server.listed.map((proposalId) => {
          const { revision_id, kind, source } = server.stored.get(proposalId)!;
          return { proposal_id: proposalId, revision_id, kind, source };
        }) });
    }
    if (answer !== undefined && "revision" in answer) {
      return jsonResponse({ ...proposalFixture, project_scope: scope, proposal: answer.revision });
    }
    const proposal = [...server.stored.values()].find((item) => name === read(item))!;
    return jsonResponse({ ...proposalFixture, project_scope: answer !== undefined && "scope" in answer
      ? { ...scope, project_id: id(9, 3) } : scope, proposal: answer !== undefined && "source" in answer
      ? { ...proposal, source: { ...proposal.source, run_id: id(9, 2) } } : proposal });
  };
  const fetchImpl: typeof fetch = async (input, init) => {
    const name = `${init?.method ?? "GET"} ${new URL(input instanceof Request ? input.url : input).pathname}`;
    if (name !== list && ![...server.stored.values()].some((proposal) => name === read(proposal))) {
      server.unexpected.push(name);
      throw new Error(`unexpected request: ${name}`);
    }
    server.requests.push(name);
    server.inFlight += 1;
    let answer = answers.get(name)?.shift();
    if (answer !== undefined && "hold" in answer) {
      answer = await new Promise<Answer | undefined>((resolve) => {
        held.set(name, [...held.get(name) ?? [], resolve]);
      });
    }
    // A request ends when the client has read the body of its answer, not when the fake gives the answer. The client
    // reads the body in a later task, and then acts on the answer in microtasks (#2105).
    const response = respond(name, answer);
    const text = response.text.bind(response);
    return Object.assign(response, { text: async () => {
      try { return await text(); } finally { server.inFlight -= 1; }
    } });
  };
  return Object.assign(server, { fetchImpl });
}
type Server = ReturnType<typeof fakeServer>;

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  vi.useRealTimers();
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

/**
 * Opens a workspace and mounts the display of its Chapter with the locators that `prepare` gives. `report(proposal)` is
 * a report of the assistant panel, and `refresh()` is a new `refreshKey` that names no Proposal, as a hand-over does.
 */
async function openDisplay(prepare: (workspace: EditorReadyState, server: Server) =>
  Promise<ProposalLocator[] | void> | ProposalLocator[] | void) {
  const test = await openJournalAppendTestWorkspace();
  const { workspace } = test;
  const server = fakeServer(workspace);
  const locators = await prepare(workspace, server) ?? [];
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const writing = createEditorSessionWritingController({ workspace, baseUrl: location.origin,
    fetchImpl: server.fetchImpl, onFailure: () => {} });
  let props = { locators, refreshKey: 0, reportedAt: new Map<string, number>() as ReadonlyMap<string, number> };
  function View({ current }: { current: typeof props }) {
    const { projection } = useSyncExternalStore(writing.subscribe, writing.snapshot);
    return createElement(BlockProposalDisplay, { scope: workspace.partition.project_scope,
      chapterId: workspace.session.base_snapshot.chapter_id, authoritativeRevisionId: projection.authoritative_revision_id,
      ...current, safeToProject: true, onAccepted: async () => {}, blocks: projection.blocks, editable: true,
      persistWorkspace: workspace, writing, baseUrl: location.origin, fetchImpl: server.fetchImpl, cryptoImpl: crypto,
      onFailure: () => {} });
  }
  const render = () => act(async () => { root.render(createElement(View, { current: props })); });
  let mounted = true;
  const unmount = async () => {
    if (!mounted) return;
    mounted = false;
    await act(async () => { root.unmount(); });
    writing.close();
    host.remove();
  };
  cleanups.push(async () => { await unmount(); await test.close(); });
  await withActEnvironment(render);
  const card = (proposal: Proposal) => host.querySelector(`.block-proposal[data-proposal-id="${proposal.proposal_id}"]`);
  return {
    server, workspace, host: () => host, unmount: () => withActEnvironment(unmount),
    report: (proposal: Proposal) => withActEnvironment(async () => {
      const refreshKey = props.refreshKey + 1;
      props = { locators: [...props.locators.filter((item) => item.proposalId !== proposal.proposal_id),
        locatorOf(proposal)], refreshKey, reportedAt: new Map(props.reportedAt).set(proposal.proposal_id, refreshKey) };
      await render();
    }),
    refresh: () => withActEnvironment(async () => {
      props = { ...props, refreshKey: props.refreshKey + 1 };
      await render();
    }),
    /** The suggestion of `proposal`: its candidate text, its eligibility, and its Accept and Reject controls. */
    suggestion: (proposal: Proposal) => ({ text: card(proposal)?.textContent?.includes(proposal.candidate_text) ?? false,
      eligibility: card(proposal)?.getAttribute("data-proposal-eligibility") ?? null,
      accept: card(proposal)?.querySelector("button[data-proposal-accept]") != null,
      reject: card(proposal)?.querySelector("button[data-proposal-reject]") != null }),
    /** The sentence for an unavailable suggestion of `proposal`. */
    unavailable: (proposal: Proposal) =>
      host.querySelector(`[data-proposal-unavailable="${proposal.proposal_id}"]`)?.textContent ?? null,
  };
}

const READY = { text: true, eligibility: "eligible", accept: true, reject: true };
const SHOWN_WITH_NO_CONTROLS = { text: true, eligibility: "ineligible", accept: false, reject: false };
const UNAVAILABLE = "候选文字暂不可用，请检查当前章节和正文。";

/** Runs the next task. A message is a task also when the test fakes `setTimeout`. */
const nextTask = () => new Promise((resolve) => {
  const channel = new MessageChannel();
  channel.port1.onmessage = resolve;
  channel.port2.postMessage(undefined);
});
/**
 * Waits one task at a time until `done`, for up to 5 s of real time. A task does not move the fake time. A step such as
 * the Journal check reads IndexedDB, so it can take more than a fixed number of tasks.
 */
const until = async (done: () => boolean) => {
  const end = performance.now() + 5_000;
  while (!done()) {
    if (performance.now() > end) throw new Error("The state did not come");
    await act(async () => { await nextTask(); });
  }
};
const advance = (ms: number) => withActEnvironment(async () => {
  await act(async () => { vi.advanceTimersByTime(ms); });
  for (let turn = 0; turn < 5; turn += 1) await act(async () => { await nextTask(); });
});
const fakeTimers = () => { vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] }); };
/**
 * Waits until the fake Server has no open request, and then for one more task: the display takes each answer in
 * microtasks, so a wait that a failed read starts then runs.
 */
const settled = async (server: Server) => {
  await until(() => server.inFlight === 0);
  await act(async () => { await nextTask(); });
};

it("reads only the open Proposal at a page load with a Journal of 10 settled Rejections and 2 settled Acceptances",
  async () => {
  let open: Proposal | undefined;
  const display = await openDisplay(async (workspace, server) => {
    for (let index = 0; index < 12; index += 1) {
      await decide(workspace, index, historyId(0, index), "settled", index < 10);
    }
    open = proposalAt(workspace, 1);
    server.store([open]);
  });
  const { server } = display;

  await expect.poll(() => display.suggestion(open!)).toEqual(READY);
  await expect.poll(() => server.inFlight).toBe(0);
  expect({ requests: server.after(0), unexpected: server.unexpected })
    .toEqual({ requests: [server.list, server.read(open!)].sort(), unexpected: [] });
});

it("reads a Proposal that the list does not have for each Acceptance and Rejection that is not settled", async () => {
  let open: Proposal | undefined;
  let accepted: Proposal | undefined;
  let rejected: Proposal | undefined;
  const display = await openDisplay(async (workspace, server) => {
    open = proposalAt(workspace, 1);
    accepted = proposalAt(workspace, 2);
    rejected = proposalAt(workspace, 3);
    server.store([open]);
    server.store([accepted, rejected], false);
    await decide(workspace, 0, accepted.proposal_id, "unsettled");
    await decide(workspace, 1, rejected.proposal_id, "unsettled", true);
    await decide(workspace, 2, historyId(0, 2), "settled", true);
  });
  const { server } = display;

  await expect.poll(() => server.count(server.read(rejected!))).toBe(1);
  await expect.poll(() => server.inFlight).toBe(0);
  // A decision that is not settled keeps the controls unavailable (ADR 0063, ADR 0064).
  expect({ requests: server.after(0), open: display.suggestion(open!), unexpected: server.unexpected }).toEqual({
    requests: [server.list, server.read(open!), server.read(accepted!), server.read(rejected!)].sort(),
    open: SHOWN_WITH_NO_CONTROLS, unexpected: [] });
});

it("reads a Proposal that only a locator names before the list of its report answers, and not after it", async () => {
  let open: Proposal | undefined;
  let other: Proposal | undefined;
  const display = await openDisplay((workspace, server) => {
    open = proposalAt(workspace, 1);
    other = proposalAt(workspace, 4);
    server.store([open]);
    server.store([other], false);
    server.next(server.list, { hold: true });
    return [locatorOf(other)];
  });
  const { server } = display;
  // Before the first list answers, the locator starts an earlier read.
  await expect.poll(() => [server.isHeld(server.list), server.count(server.read(other!))]).toEqual([true, 1]);
  server.release(server.list);
  await expect.poll(() => display.suggestion(open!)).toEqual(READY);

  // A refresh that names no Proposal reads only the list.
  let from = server.requests.length;
  await display.refresh();
  await expect.poll(() => server.inFlight === 0 && server.after(from).length === 1).toBe(true);
  const refreshed = server.after(from);
  // A report of the Proposal reads it with the list of the report. After that list, a refresh does not read it.
  from = server.requests.length;
  await display.report(other!);
  await expect.poll(() => server.inFlight === 0 && server.after(from).length === 2).toBe(true);
  const reported = server.after(from);
  from = server.requests.length;
  await display.refresh();
  await expect.poll(() => server.inFlight === 0 && server.after(from).length === 1).toBe(true);

  expect({ refreshed, reported, later: server.after(from), other: display.suggestion(other!).text,
    open: display.suggestion(open!), unexpected: server.unexpected }).toEqual({ refreshed: [server.list],
    reported: [server.list, server.read(other!)].sort(), later: [server.list], other: false, open: READY,
    unexpected: [] });
});

it.each(["truncated", "failed"] as const)("reads the listed Proposals, the locators, and the decisions that are not "
  + "settled, and keeps the controls unavailable, when the list is %s", async (completeness) => {
  let open: Proposal | undefined;
  let located: Proposal | undefined;
  let accepted: Proposal | undefined;
  const display = await openDisplay(async (workspace, server) => {
    open = proposalAt(workspace, 1);
    located = proposalAt(workspace, 4);
    accepted = proposalAt(workspace, 2);
    server.store([open]);
    server.store([located, accepted], false);
    server.completeness = completeness;
    await decide(workspace, 0, accepted.proposal_id, "unsettled");
    // The Server does not have the Proposal of this settled Rejection, so a read of it is unexpected.
    await decide(workspace, 1, historyId(0, 1), "settled", true);
    return [locatorOf(located)];
  });
  const { server } = display;

  await expect.poll(() => display.suggestion(located!).text).toBe(true);
  await expect.poll(() => server.inFlight).toBe(0);
  expect({ requests: server.after(0), located: display.suggestion(located!),
    open: completeness === "truncated" ? display.suggestion(open!) : null, unexpected: server.unexpected }).toEqual({
    requests: [server.list, server.read(located!), server.read(accepted!),
      ...completeness === "truncated" ? [server.read(open!)] : []].sort(),
    located: SHOWN_WITH_NO_CONTROLS, open: completeness === "truncated" ? SHOWN_WITH_NO_CONTROLS : null,
    unexpected: [] });
});

it.each(["a complete list has them", "a complete list does not have them", "the list failed and locators name them"])(
  "shows the status of a settled Acceptance problem and of a settled refused Rejection only when %s",
  async (moment) => {
  let open: Proposal | undefined;
  let problem: Proposal | undefined;
  let refused: Proposal | undefined;
  const display = await openDisplay(async (workspace, server) => {
    open = proposalAt(workspace, 1);
    problem = proposalAt(workspace, 2);
    refused = proposalAt(workspace, 3);
    server.store([open]);
    server.store([problem, refused], moment === "a complete list has them");
    if (moment === "the list failed and locators name them") server.completeness = "failed";
    await decide(workspace, 0, problem.proposal_id, "problem");
    await decide(workspace, 1, refused.proposal_id, "refused", true);
    return moment === "the list failed and locators name them" ? [locatorOf(problem), locatorOf(refused)] : [];
  });
  const { server } = display;
  const statuses = () => [...display.host().querySelectorAll("[data-proposal-decision]")].map((item) =>
    [item.getAttribute("data-proposal-decision"), item.textContent]);

  const shownProposal = moment === "the list failed and locators name them" ? problem! : open!;
  await expect.poll(() => display.suggestion(shownProposal).text).toBe(true);
  await expect.poll(() => server.inFlight).toBe(0);
  const shown = moment === "a complete list has them" ? [[problem!.proposal_id, "Acceptance challenge_invalid (HTTP "
    + "422): The Acceptance challenge is invalid."], [refused!.proposal_id, "此次拒绝未生效，请检查当前候选文字。"]] : [];
  await expect.poll(statuses).toEqual(shown);
  const reads = { "a complete list has them": [open!, problem!, refused!], "a complete list does not have them": [open!],
    "the list failed and locators name them": [problem!, refused!] }[moment]!;
  expect({ requests: server.after(0), statuses: statuses(), unexpected: server.unexpected }).toEqual({
    requests: [server.list, ...reads.map(server.read)].sort(), statuses: shown, unexpected: [] });
});

/** Opens the display with the open Proposals 1, 2, and 3, and waits until each has its controls. */
async function openThree(prepare: (server: Server, proposals: Proposal[]) => void = () => {}) {
  let proposals: Proposal[] = [];
  const display = await openDisplay((workspace, server) => {
    proposals = [1, 2, 3].map((index) => proposalAt(workspace, index));
    server.store(proposals);
    prepare(server, proposals);
  });
  return { ...display, proposals };
}

it("reads again the Proposal whose head in the list is not the revision of its read at a refresh that names no "
  + "Proposal", async () => {
  const display = await openThree();
  const { server, proposals: [first, second, third] } = display;
  await expect.poll(() => [first, second, third].map((item) => display.suggestion(item!))).toEqual([READY, READY, READY]);
  await expect.poll(() => server.inFlight).toBe(0);
  const from = server.requests.length;
  server.next(server.list, { hold: true });

  await display.refresh();
  // A step of a Run revises the third Proposal before the list answers, and its report does not come yet.
  await until(() => server.isHeld(server.list));
  const revised = proposalAt(display.workspace, 3, 1);
  server.store([revised]);
  server.release(server.list);

  await expect.poll(() => display.host().querySelector(`.block-proposal[data-proposal-id="${revised.proposal_id}"]`)
    ?.getAttribute("data-proposal-revision-id")).toBe(revised.revision_id);
  await expect.poll(() => server.inFlight).toBe(0);
  expect({ reads: server.after(from), third: display.suggestion(revised), unexpected: server.unexpected }).toEqual({
    reads: [server.list, server.read(third!)].sort(), third: READY, unexpected: [] });
});

it("reads again a reported Proposal whose read answers after the list with an earlier revision than its head",
  async () => {
  const display = await openThree();
  const { server, proposals: [first, second, third] } = display;
  await expect.poll(() => [first, second, third].map((item) => display.suggestion(item!))).toEqual([READY, READY, READY]);
  await expect.poll(() => server.inFlight).toBe(0);
  const from = server.requests.length;
  server.next(server.read(second!), { hold: true });
  server.next(server.list, { hold: true });

  await display.report(second!);
  // The Server answers the read with the revision of the report. Then a step of the Run revises the Proposal, the list
  // answers with the new head, and the answer of the read comes after the list.
  await until(() => server.isHeld(server.read(second!)) && server.isHeld(server.list));
  const revised = proposalAt(display.workspace, 2, 1);
  server.store([revised]);
  server.release(server.list);
  await until(() => server.inFlight === 1);
  await act(async () => { await nextTask(); });
  server.release(server.read(second!), { revision: second! });

  await expect.poll(() => display.host().querySelector(`.block-proposal[data-proposal-id="${revised.proposal_id}"]`)
    ?.getAttribute("data-proposal-revision-id")).toBe(revised.revision_id);
  await expect.poll(() => server.inFlight).toBe(0);
  expect({ reads: server.after(from), second: display.suggestion(revised), unexpected: server.unexpected }).toEqual({
    reads: [server.list, server.read(second!), server.read(second!)].sort(), second: READY, unexpected: [] });
});

it("keeps the controls unavailable while the list gives a newer head than the read of a Proposal", async () => {
  const display = await openThree();
  const { server, proposals: [first, second, third] } = display;
  await expect.poll(() => [first, second, third].map((item) => display.suggestion(item!))).toEqual([READY, READY, READY]);
  await expect.poll(() => server.inFlight).toBe(0);
  // Another step revised the third Proposal. Its new read waits.
  const revised = proposalAt(display.workspace, 3, 1);
  server.store([revised]);
  server.next(server.read(third!), { hold: true });

  await display.refresh();

  await until(() => server.isHeld(server.read(third!)) && server.inFlight === 1);
  await act(async () => { await nextTask(); });
  const waiting = [first, second].map((item) => display.suggestion(item!));
  server.release(server.read(third!));
  await expect.poll(() => [first!, second!, revised].map((item) => display.suggestion(item))).toEqual([READY, READY,
    READY]);
  expect({ waiting, unexpected: server.unexpected }).toEqual({ waiting: [SHOWN_WITH_NO_CONTROLS,
    SHOWN_WITH_NO_CONTROLS], unexpected: [] });
});

it.each(["a report names it", "the list gives a new head for it"])("starts a new read of a Proposal whose read is open "
  + "when %s, and the answer of the earlier read changes nothing", async (moment) => {
  const display = await openThree();
  const { server, proposals: [, , third] } = display;
  await expect.poll(() => server.count(server.list) === 1 && server.inFlight === 0).toBe(true);
  const read = server.read(third!);
  // A report of the third Proposal starts a read that does not end.
  server.next(read, { hold: true });
  await display.report(third!);
  await until(() => server.isHeld(read) && server.inFlight === 1);
  const revised = proposalAt(display.workspace, 3, 1);
  server.store([revised]);

  if (moment === "a report names it") await display.report(third!);
  else await display.refresh();

  await until(() => server.count(read) === 3 && server.inFlight === 1);
  await expect.poll(() => display.host().querySelector(`.block-proposal[data-proposal-id="${revised.proposal_id}"]`)
    ?.getAttribute("data-proposal-revision-id")).toBe(revised.revision_id);
  // The earlier read now gives the earlier revision.
  server.release(read, { revision: third! });
  await until(() => server.inFlight === 0);
  await expect.poll(() => display.suggestion(revised)).toEqual(READY);
  expect({ reads: server.count(read), shown: display.host().querySelector(
    `.block-proposal[data-proposal-id="${revised.proposal_id}"]`)?.getAttribute("data-proposal-revision-id"),
  third: display.suggestion(revised), unexpected: server.unexpected }).toEqual({ reads: 3,
    shown: revised.revision_id, third: READY, unexpected: [] });
});

it("reads a Proposal again when it comes back into the read set after the list dropped it", async () => {
  let located: Proposal | undefined;
  const display = await openDisplay((workspace, server) => {
    located = proposalAt(workspace, 4);
    server.store([located]);
    return [locatorOf(located)];
  });
  const { server } = display;
  const read = server.read(located!);
  await expect.poll(() => display.suggestion(located!)).toEqual(READY);
  await expect.poll(() => server.inFlight).toBe(0);
  // Another tab withdrew the Proposal: the next complete list does not have it.
  server.listed = [];
  await display.refresh();
  await until(() => display.suggestion(located!).text === false && server.inFlight === 0);
  const dropped = server.count(read);
  // A failed list makes the locator a needed read again.
  server.completeness = "failed";

  await display.refresh();

  await until(() => server.count(read) === dropped + 1 && server.inFlight === 0);
  expect({ dropped, reads: server.count(read), unexpected: server.unexpected })
    .toEqual({ dropped: 1, reads: 2, unexpected: [] });
});

it("reads again at a report of another Proposal the Proposal whose read had no answer", async () => {
  const display = await openThree((server, [first]) => { server.next(server.read(first!), { status: 404 }); });
  const { server, proposals: [first, second] } = display;
  await expect.poll(() => [display.unavailable(first!), display.suggestion(second!)])
    .toEqual([UNAVAILABLE, SHOWN_WITH_NO_CONTROLS]);
  await expect.poll(() => server.inFlight).toBe(0);
  const from = server.requests.length;

  await display.report(second!);

  await expect.poll(() => [display.suggestion(first!), display.suggestion(second!)]).toEqual([READY, READY]);
  expect({ reads: server.after(from), unexpected: server.unexpected }).toEqual({
    reads: [server.list, server.read(first!), server.read(second!)].sort(), unexpected: [] });
});

it("reads a Proposal again after a read with the status 503 at 1, 2, 4, 8, and 8 s, and shows its controls after the"
  + " answer with no action of the author and no report", async () => {
  const display = await openDisplay((workspace, server) => {
    const open = proposalAt(workspace, 1);
    server.store([open]);
    server.next(server.read(open), { hold: true }, { status: 503 }, { status: 503 }, { status: 503 }, { status: 503 });
  });
  const { server } = display;
  const open = server.stored.values().next().value!;
  const read = server.read(open);
  await expect.poll(() => server.isHeld(read)).toBe(true);
  fakeTimers();
  server.release(read, { status: 503 });
  /** For each wait: the reads 1 ms before its end and at its end, and the suggestion during it. */
  const measure = async (waits: number[]) => {
    const steps = [];
    for (const ms of waits) {
      await settled(server);
      const before = server.count(read);
      const shown = { sentence: display.unavailable(open), eligibility: display.suggestion(open).eligibility };
      await advance(ms - 1);
      const early = server.count(read) - before;
      await advance(1);
      steps.push({ shown, early, at: server.count(read) - before });
    }
    return steps;
  };

  const waits = await measure([1_000, 2_000, 4_000, 8_000, 8_000]);
  await until(() => display.suggestion(open).eligibility === "eligible");
  const answered = display.suggestion(open);
  // An answer starts the waits again.
  server.next(read, { status: 503 });
  await display.report(open);
  const reset = await measure([1_000]);
  await until(() => display.suggestion(open).eligibility === "eligible");

  const step = { shown: { sentence: UNAVAILABLE, eligibility: null }, early: 0, at: 1 };
  expect({ waits, answered, reset, unexpected: server.unexpected }).toEqual({ waits: Array(5).fill(step),
    answered: READY, reset: [step], unexpected: [] });
});

it("shows the other open Proposal while the read of one waits after the status 503, and both controls after the answer",
  async () => {
  const display = await openDisplay((workspace, server) => {
    const [first, second] = [proposalAt(workspace, 1), proposalAt(workspace, 2)];
    server.store([first, second]);
    server.next(server.read(first), { hold: true });
  });
  const { server } = display;
  const [first, second] = [...server.stored.values()];
  await expect.poll(() => server.isHeld(server.read(first!))).toBe(true);
  fakeTimers();
  server.release(server.read(first!), { status: 503 });
  await settled(server);
  const waiting = { first: display.unavailable(first!), second: display.suggestion(second!) };

  await advance(1_000);

  await until(() => display.suggestion(first!).eligibility === "eligible");
  expect({ waiting, first: display.suggestion(first!), second: display.suggestion(second!),
    unexpected: server.unexpected }).toEqual({ waiting: { first: UNAVAILABLE, second: SHOWN_WITH_NO_CONTROLS },
    first: READY, second: READY, unexpected: [] });
});

it("reads a Proposal one time at the end of a wait when a report read it again during the wait", async () => {
  const display = await openDisplay((workspace, server) => {
    const open = proposalAt(workspace, 1);
    server.store([open]);
    server.next(server.read(open), { hold: true });
  });
  const { server } = display;
  const open = server.stored.values().next().value!;
  const read = server.read(open);
  await expect.poll(() => server.isHeld(read)).toBe(true);
  fakeTimers();
  server.release(read, { status: 503 });
  await settled(server);

  await display.report(open);
  await until(() => display.suggestion(open).eligibility === "eligible");
  await settled(server);
  const reads = server.count(read);
  await advance(1_000);
  await settled(server);

  expect({ reads, later: server.count(read) - reads, open: display.suggestion(open), unexpected: server.unexpected })
    .toEqual({ reads: 2, later: 0, open: READY, unexpected: [] });
});

it.each<[string, Answer]>([["the status 404", { status: 404 }], ["a Proposal of another source", { source: "other" }],
  ["an answer of another Project", { scope: "other" }]])(
  "reads a Proposal again after %s only at the next refresh", async (_name, failure) => {
    const display = await openDisplay((workspace, server) => {
      const open = proposalAt(workspace, 1);
      server.store([open]);
      server.next(server.read(open), { hold: true });
    });
    const { server } = display;
    const open = server.stored.values().next().value!;
    const read = server.read(open);
    await expect.poll(() => server.isHeld(read)).toBe(true);
    fakeTimers();
    server.release(read, failure);
    await settled(server);
    const failed = { sentence: display.unavailable(open), reads: server.count(read) };
    await advance(30_000);
    const later = server.count(read);

    await display.refresh();

    await until(() => display.suggestion(open).eligibility === "eligible");
    expect({ failed, later, reads: server.count(read), unexpected: server.unexpected }).toEqual({
      failed: { sentence: UNAVAILABLE, reads: 1 }, later: 1, reads: 2, unexpected: [] });
  });

it("sends no request after the editor part goes away when a locator with no Run uses an open read that then fails",
  async () => {
  let accepted: Proposal | undefined;
  const display = await openDisplay(async (workspace, server) => {
    accepted = proposalAt(workspace, 2);
    server.store([accepted]);
    await decide(workspace, 0, accepted.proposal_id, "unsettled");
    server.next(server.read(accepted), { hold: true });
  });
  const { server } = display;
  const read = server.read(accepted!);
  await until(() => server.isHeld(read) && server.inFlight === 1);
  // Another tab applied the Acceptance: the list does not have the Proposal, and its locator has no Run now.
  server.listed = [];
  await display.refresh();
  await until(() => server.count(server.list) === 2 && server.inFlight === 1);
  await act(async () => { await nextTask(); });
  fakeTimers();
  await display.unmount();

  server.release(read, { status: 503 });
  await settled(server);
  await advance(30_000);

  expect({ reads: server.count(read), unexpected: server.unexpected }).toEqual({ reads: 1, unexpected: [] });
});

it.each(["the next list does not have it while a wait runs", "the next list does not have it while its read is open",
  "the editor part goes away while a wait runs"])("sends no later read of a Proposal when %s", async (moment) => {
  const display = await openDisplay((workspace, server) => {
    const [first, second] = [proposalAt(workspace, 1), proposalAt(workspace, 2)];
    server.store([first, second]);
    server.next(server.read(first), { hold: true });
  });
  const { server } = display;
  const [first, second] = [...server.stored.values()];
  const read = server.read(first!);
  await expect.poll(() => server.isHeld(read)).toBe(true);
  fakeTimers();
  if (moment === "the editor part goes away while a wait runs") {
    server.release(read, { status: 503 });
    await settled(server);
    await display.unmount();
  } else {
    if (moment === "the next list does not have it while a wait runs") {
      server.release(read, { status: 503 });
      await settled(server);
      // The refresh reads it again with the list, and that read fails before the list answers.
      server.next(read, { status: 503 });
    } else {
      server.release(read, { status: 503 });
      await settled(server);
      server.next(read, { hold: true });
    }
    // Another tab rejected the Proposal.
    server.listed = [second!.proposal_id];
    server.next(server.list, { hold: true });
    await display.refresh();
    await until(() => server.isHeld(server.list) && server.count(read) === 2);
    if (moment === "the next list does not have it while a wait runs") {
      await until(() => server.inFlight === 1);
      await act(async () => { await nextTask(); });
    }
    server.release(server.list);
    await until(() => display.suggestion(first!).text === false && display.unavailable(first!) === null);
    if (server.isHeld(read)) server.release(read, { status: 503 });
  }
  await settled(server);
  const reads = server.count(read);
  await advance(30_000);

  expect({ later: server.count(read) - reads, unexpected: server.unexpected }).toEqual({ later: 0, unexpected: [] });
});
