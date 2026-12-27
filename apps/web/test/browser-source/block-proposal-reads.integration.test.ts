import { act, createElement, useSyncExternalStore } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import proposalFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-proposal.json";
import type { ProposalSourceInspect } from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import { BlockProposalDisplay, type ProposalLocator } from "../../src/block-proposal-display.tsx";
import { pageWriting } from "./page-writing.ts";
import { ProposalReadCache, proposalLocatorOf, type ProposalRead, type ProposalReadRun }
  from "../../src/proposal-read-cache.ts";
import type { EditorReadyState } from "../../src/editor-types.ts";
import { decide, historyId } from "./journal-decision-fixture.ts";
import { openJournalAppendTestWorkspace } from "./local-edit-journal-append-fixture.ts";
import { candidateFor, withActEnvironment, type Proposal } from "./proposal-display-harness.ts";
import { jsonResponse } from "./scenario.ts";

// #2105: the editor reads a Proposal only for a use, a refresh reads only the Proposals that can have changed, and a
// read with no answer is read again after a wait (ADR 0112).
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
  // The sentences of the Server for the status 404 and the status 503.
  const problem = (status: number) => jsonResponse({ schema_id: "storyos.problem.v1", ...status === 404
    ? { code: "resource_unavailable", message: "The requested resource is unavailable." }
    : { code: "project_store_unavailable", message: "The Project store is unavailable." } }, status);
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
  const writing = pageWriting({ workspace, baseUrl: location.origin,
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
    /** The suggestion of `proposal`: its candidate text, its eligibility, and its Accept, Reject, and Withdraw controls. */
    suggestion: (proposal: Proposal) => ({ text: card(proposal)?.textContent?.includes(proposal.candidate_text) ?? false,
      eligibility: card(proposal)?.getAttribute("data-proposal-eligibility") ?? null,
      accept: card(proposal)?.querySelector("button[data-proposal-accept]") != null,
      reject: card(proposal)?.querySelector("button[data-proposal-reject]") != null,
      withdraw: card(proposal)?.querySelector("button[data-proposal-withdraw]") != null }),
    /** The sentence for an unavailable suggestion of `proposal`. */
    unavailable: (proposal: Proposal) =>
      host.querySelector(`[data-proposal-unavailable="${proposal.proposal_id}"]`)?.textContent ?? null,
  };
}

const READY = { text: true, eligibility: "eligible", accept: true, reject: true, withdraw: false };
const SHOWN_WITH_NO_CONTROLS = { text: true, eligibility: "ineligible", accept: false, reject: false, withdraw: false };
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
  // A decision that is not settled keeps the controls unavailable.
  expect({ requests: server.after(0), open: display.suggestion(open!), unexpected: server.unexpected }).toEqual({
    requests: [server.list, server.read(open!), server.read(accepted!), server.read(rejected!)].sort(),
    open: SHOWN_WITH_NO_CONTROLS, unexpected: [] });
});

it("reads a Proposal that only a locator names before the list of its report answers, and not after it, and its failed "
  + "read stops no control of a listed Proposal", async () => {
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
  // A report of the Proposal reads it with the list of the report. That read fails while the list waits: only the
  // Proposals of the list decide the controls (#2105). After that list, a refresh does not read it.
  from = server.requests.length;
  server.next(server.list, { hold: true });
  server.next(server.read(other!), { status: 404 });
  await display.report(other!);
  await until(() => server.isHeld(server.list) && server.inFlight === 1);
  await act(async () => { await nextTask(); });
  const failed = display.suggestion(open!);
  server.release(server.list);
  await expect.poll(() => server.inFlight === 0 && server.after(from).length === 2).toBe(true);
  const reported = server.after(from);
  from = server.requests.length;
  await display.refresh();
  await expect.poll(() => server.inFlight === 0 && server.after(from).length === 1).toBe(true);

  expect({ failed, refreshed, reported, later: server.after(from), other: display.suggestion(other!).text,
    open: display.suggestion(open!), unexpected: server.unexpected }).toEqual({ failed: READY, refreshed: [server.list],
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
  // The Journal check starts the read of the Proposal of the Acceptance that is not settled.
  await expect.poll(() => server.count(server.read(accepted!))).toBe(1);
  await expect.poll(() => server.inFlight).toBe(0);
  expect({ requests: server.after(0), located: display.suggestion(located!),
    open: completeness === "truncated" ? display.suggestion(open!) : null, unexpected: server.unexpected }).toEqual({
    requests: [server.list, server.read(located!), server.read(accepted!),
      ...completeness === "truncated" ? [server.read(open!)] : []].sort(),
    located: SHOWN_WITH_NO_CONTROLS, open: completeness === "truncated" ? SHOWN_WITH_NO_CONTROLS : null,
    unexpected: [] });
});

it.each(["a complete list has them", "a complete list does not have them", "the list failed and locators name them"])(
  "shows the status of a settled decision only when a complete list has its Proposal, and the status of each "
  + "Acceptance that is not settled, when %s", async (moment) => {
  let open: Proposal | undefined;
  let conflicted: Proposal | undefined;
  let problem: Proposal | undefined;
  let refused: Proposal | undefined;
  let unsettled: Proposal | undefined;
  let known: Proposal | undefined;
  const display = await openDisplay(async (workspace, server) => {
    open = proposalAt(workspace, 1);
    problem = proposalAt(workspace, 2);
    refused = proposalAt(workspace, 3);
    unsettled = proposalAt(workspace, 4);
    known = proposalAt(workspace, 5);
    conflicted = proposalAt(workspace, 6);
    server.store([open]);
    server.store([problem, refused, conflicted], moment === "a complete list has them");
    server.store([unsettled, known], false);
    if (moment === "the list failed and locators name them") server.completeness = "failed";
    await decide(workspace, 0, problem.proposal_id, "problem of an earlier release");
    await decide(workspace, 1, refused.proposal_id, "refused", true);
    await decide(workspace, 2, unsettled.proposal_id, "unsettled");
    await decide(workspace, 3, known.proposal_id, "known problem");
    await decide(workspace, 4, conflicted.proposal_id, "settled");
    // The display shows the kept sentence of a settled decision only for a read with no Proposal.
    server.next(server.read(conflicted), { status: 404 });
    return moment === "the list failed and locators name them"
      ? [locatorOf(problem), locatorOf(refused), locatorOf(conflicted)] : [];
  });
  const { server } = display;
  const statuses = () => [...display.host().querySelectorAll("[data-proposal-decision]")].map((item) =>
    [item.getAttribute("data-proposal-decision"), item.textContent]);

  // The status of an Acceptance that is not settled shows after the end of the Journal check of each read.
  // The stored form `known_problem` of b277a50e shows as an Acceptance that is not settled (#2186 rule 4).
  const unsettledShown = [[unsettled!.proposal_id, "接受结果尚未确认。请重试同一操作。重试接受"],
    [known!.proposal_id, "接受结果尚未确认。请重试同一操作。重试接受"]];
  // A Journal keeps the code `challenge_invalid` of an earlier release, and it shows the sentence of #2183 rule 4 as
  // `command_not_applied` does.
  const shown = [...moment === "a complete list has them" ? [[problem!.proposal_id, "上次接受请求已被拒绝，候选文字仍保留。"],
    [refused!.proposal_id, "此次拒绝未生效，请检查当前候选文字。"],
  [conflicted!.proposal_id, "正文已变化，候选文字尚未接受。"]] : [],
  ...unsettledShown].sort();
  await expect.poll(() => statuses().sort()).toEqual(shown);
  await expect.poll(() => server.inFlight).toBe(0);
  const reads = [unsettled!, known!, ...{ "a complete list has them": [open!, problem!, refused!, conflicted!],
    "a complete list does not have them": [open!],
    "the list failed and locators name them": [problem!, refused!, conflicted!] }[moment]!];
  expect({ requests: server.after(0), statuses: statuses().sort(), unexpected: server.unexpected }).toEqual({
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

/** `proposal` with a Proposal Recovery Conflict condition: it has the Reject and the Withdraw control, and no Accept. */
const recoveryConflict = (proposal: Proposal) => {
  const ref: string = "proposal_recovery_conflict_ref";
  return { ...proposal, base_authoritative_revision_id: id(9, 5), condition_refs: [id(9, 6)],
    source_condition: { kind: "proposal_recovery_conflict", [ref]: id(9, 6) } } as Proposal;
};
const WITHDRAW_READY = { ...READY, eligibility: "ineligible", accept: false, withdraw: true };

it("keeps the Accept, Reject, and Withdraw controls available while the list gives a newer head than the read of a "
  + "Proposal (#2541)", async () => {
  const display = await openThree((server, [first]) => { server.store([recoveryConflict(first!)]); });
  const { server, proposals: [first, second, third] } = display;
  await expect.poll(() => [first, second, third].map((item) => display.suggestion(item!)))
    .toEqual([WITHDRAW_READY, READY, READY]);
  await settled(server);
  const from = server.requests.length;
  // Another step revised the third Proposal. Its new read waits.
  const revised = proposalAt(display.workspace, 3, 1);
  server.store([revised]);
  server.next(server.read(third!), { hold: true });

  await display.refresh();

  await until(() => server.isHeld(server.read(third!)) && server.inFlight === 1);
  await act(async () => { await nextTask(); });
  const waiting = [first, second, third].map((item) => display.suggestion(item!));
  server.release(server.read(third!));
  await expect.poll(() => [first!, second!, revised].map((item) => display.suggestion(item))).toEqual([WITHDRAW_READY,
    READY, READY]);
  await settled(server);
  expect({ waiting, requests: server.after(from), unexpected: server.unexpected }).toEqual({
    waiting: [WITHDRAW_READY, READY, READY], requests: [server.list, server.read(third!)].sort(),
    unexpected: [] });
});

it("starts a new read of a Proposal whose read is open when a report names it, and the answer of the earlier read "
  + "changes nothing", async () => {
  const display = await openThree();
  const { server, proposals: [, , third] } = display;
  await expect.poll(() => server.count(server.list) === 1 && server.inFlight === 0).toBe(true);
  const from = server.requests.length;
  const read = server.read(third!);
  // A report of the third Proposal starts a read that does not end.
  server.next(read, { hold: true });
  await display.report(third!);
  await until(() => server.isHeld(read) && server.inFlight === 1);
  const revised = proposalAt(display.workspace, 3, 1);
  server.store([revised]);

  await display.report(third!);

  await until(() => server.count(read) === 3 && server.inFlight === 1);
  await expect.poll(() => display.host().querySelector(`.block-proposal[data-proposal-id="${revised.proposal_id}"]`)
    ?.getAttribute("data-proposal-revision-id")).toBe(revised.revision_id);
  // The earlier read now gives the earlier revision.
  server.release(read, { revision: third! });
  await settled(server);
  await expect.poll(() => display.suggestion(revised)).toEqual(READY);
  expect({ requests: server.after(from), shown: display.host().querySelector(
    `.block-proposal[data-proposal-id="${revised.proposal_id}"]`)?.getAttribute("data-proposal-revision-id"),
  third: display.suggestion(revised), unexpected: server.unexpected }).toEqual({
    requests: [server.list, read, server.list, read].sort(), shown: revised.revision_id, third: READY, unexpected: [] });
});

it.each([["no head", "an earlier revision"], ["no head", "the status 404"], ["the head", "an earlier revision"],
  ["the head", "the status 404"]])("keeps a read that started with %s while it is open and the list gives a new head, "
  + "and reads again when it ends with %s", async (start, outcome) => {
  let open: Proposal | undefined;
  const display = await openDisplay((workspace, server) => {
    open = proposalAt(workspace, 1);
    server.store([open]);
    server.next(server.read(open), { hold: true });
    // A locator names the Proposal before the first list answers, so its read starts with no head.
    if (start === "no head") {
      server.next(server.list, { hold: true });
      return [locatorOf(open)];
    }
    return [];
  });
  const { server } = display;
  const read = server.read(open!);
  await until(() => server.isHeld(read));
  // The first list gives the head A.
  if (start === "no head") server.release(server.list);
  await until(() => server.count(server.list) === 1 && server.inFlight === 1);
  // A step of a Run revises the Proposal while its read is open. A refresh reads the list with the new head B.
  const revised = proposalAt(display.workspace, 1, 1);
  server.store([revised]);
  await display.refresh();
  await until(() => server.count(server.list) === 2 && server.inFlight === 1);
  await act(async () => { await nextTask(); });
  const whileOpen = { reads: server.count(read), controls: display.suggestion(open!).accept };

  server.release(read, outcome === "the status 404" ? { status: 404 } : { revision: open! });

  await expect.poll(() => display.suggestion(revised)).toEqual(READY);
  await settled(server);
  expect({ open: whileOpen, requests: server.requests, unexpected: server.unexpected }).toEqual({
    open: { reads: 1, controls: false },
    requests: [server.list, read, server.list, read], unexpected: [] });
});

it("shows the controls of a Proposal whose read started with the head of the list and answers a later revision, and "
  + "sends no other request", async () => {
  const display = await openDisplay((workspace, server) => {
    server.store([proposalAt(workspace, 1)]);
    server.next(server.read(proposalAt(workspace, 1)), { hold: true });
  });
  const { server } = display;
  const open = server.stored.values().next().value!;
  const read = server.read(open);
  await until(() => server.isHeld(read) && server.inFlight === 1);
  // A step of a Run revises the Proposal after the list answered and before the read answers.
  const revised = proposalAt(display.workspace, 1, 1);
  server.store([revised]);
  fakeTimers();

  server.release(read);

  await until(() => display.suggestion(revised).eligibility === "eligible");
  await settled(server);
  await advance(30_000);
  expect({ requests: server.requests, revised: display.suggestion(revised), unexpected: server.unexpected }).toEqual({
    requests: [server.list, read], revised: READY, unexpected: [] });
});

it("shows the answers of the two reads of one refresh together, after the second read has its outcome", async () => {
  const display = await openThree();
  const { server, proposals: [first, second, third] } = display;
  await expect.poll(() => [first, second, third].map((item) => display.suggestion(item!))).toEqual([READY, READY, READY]);
  await settled(server);
  const from = server.requests.length;
  // A step of a Run revises the first and the second Proposal. The second read does not end yet.
  const revised = [proposalAt(display.workspace, 1, 1), proposalAt(display.workspace, 2, 1)];
  server.store(revised);
  server.next(server.read(second!), { hold: true });
  const shownRevision = (proposal: Proposal) => display.host().querySelector(
    `.block-proposal[data-proposal-id="${proposal.proposal_id}"]`)?.getAttribute("data-proposal-revision-id");

  await display.refresh();

  // The first read has its answer, and the client read it.
  await until(() => server.count(server.read(first!)) === 2 && server.isHeld(server.read(second!))
    && server.inFlight === 1);
  await act(async () => { await nextTask(); });
  const before = [shownRevision(first!), shownRevision(second!)];
  server.release(server.read(second!));
  await expect.poll(() => [shownRevision(first!), shownRevision(second!)])
    .toEqual(revised.map((item) => item.revision_id));
  await settled(server);
  expect({ before, requests: server.after(from), unexpected: server.unexpected }).toEqual({
    before: [first!.revision_id, second!.revision_id],
    requests: [server.list, server.read(first!), server.read(second!)].sort(), unexpected: [] });
});

it("reads a Proposal again when it comes back into the read set after the list dropped it, and its first failure "
  + "then waits 1 s", async () => {
  let located: Proposal | undefined;
  const display = await openDisplay((workspace, server) => {
    located = proposalAt(workspace, 4);
    server.store([located]);
    server.next(server.read(located), { hold: true }, { status: 503 }, { status: 503 });
    return [locatorOf(located)];
  });
  const { server } = display;
  const read = server.read(located!);
  await until(() => server.isHeld(read));
  fakeTimers();
  // Two failures: the next wait is 2 s.
  server.release(read, { status: 503 });
  await settled(server);
  await advance(1_000);
  await settled(server);
  // Another tab withdrew the Proposal: the next complete list does not have it. The refresh reads the failed read
  // again, and that read fails too.
  server.listed = [];
  await display.refresh();
  await until(() => display.suggestion(located!).text === false && display.unavailable(located!) === null);
  await settled(server);
  const dropped = server.count(read);
  // A failed list makes the locator a needed read again, and that read fails.
  server.completeness = "failed";
  server.next(read, { status: 503 });

  await display.refresh();

  await settled(server);
  const back = server.count(read);
  await advance(999);
  const early = server.count(read);
  await advance(1);
  // The failed list gives no head, so the suggestion shows with no controls.
  await until(() => display.suggestion(located!).text);
  await settled(server);
  await advance(30_000);
  expect({ dropped, back, early, requests: server.requests, unexpected: server.unexpected }).toEqual({
    dropped: 3, back: 4, early: 4, requests: [server.list, read, read, server.list, read, server.list, read, read],
    unexpected: [] });
});

it("starts a read with no head after a failed list, so that its 404 stops when the next list gives a new head",
  async () => {
  const display = await openThree();
  const { server, proposals: [first, second, third] } = display;
  await expect.poll(() => display.suggestion(first!)).toEqual(READY);
  server.completeness = "failed";
  await display.refresh();
  await settled(server);
  // A report reads the Proposal while the next list, with a new head, waits. The read fails with the status 404.
  Object.assign(server, { completeness: "complete" }).store([proposalAt(display.workspace, 1, 1)]);
  server.next(server.list, { hold: true });
  server.next(server.read(first!), { status: 404 });
  const from = server.requests.length;
  fakeTimers();
  await display.report(first!);
  await until(() => server.isHeld(server.list) && server.inFlight === 1);
  server.release(server.list);
  await settled(server);
  await advance(30_000);
  expect({ requests: server.requests.slice(from), unexpected: server.unexpected }).toEqual({
    requests: [server.list, ...[first, second, third].map((item) => server.read(item!))], unexpected: [] });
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

  await settled(server);
  const step = { shown: { sentence: UNAVAILABLE, eligibility: null }, early: 0, at: 1 };
  expect({ waits, answered, reset, requests: server.after(0), unexpected: server.unexpected }).toEqual({
    waits: Array(5).fill(step), answered: READY, reset: [step],
    requests: [server.list, server.list, ...Array<string>(8).fill(read)].sort(), unexpected: [] });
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
  await settled(server);
  expect({ waiting, first: display.suggestion(first!), second: display.suggestion(second!),
    requests: server.after(0), unexpected: server.unexpected }).toEqual({
    waiting: { first: UNAVAILABLE, second: SHOWN_WITH_NO_CONTROLS }, first: READY, second: READY,
    requests: [server.list, server.read(first!), server.read(first!), server.read(second!)].sort(), unexpected: [] });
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
  const requests = server.after(0);
  await advance(1_000);
  await settled(server);

  expect({ requests, later: server.requests.slice(requests.length), open: display.suggestion(open),
    unexpected: server.unexpected }).toEqual({ requests: [server.list, server.list, read, read].sort(), later: [],
    open: READY, unexpected: [] });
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
    await settled(server);
    expect({ failed, later, requests: server.after(0), unexpected: server.unexpected }).toEqual({
      failed: { sentence: UNAVAILABLE, reads: 1 }, later: 1,
      requests: [server.list, server.list, read, read].sort(), unexpected: [] });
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
  fakeTimers();
  // The read fails with the status 503. The status of the Acceptance that is not settled shows after the end of the
  // Journal check. The read after the wait is held.
  server.release(read, { status: 503 });
  server.next(read, { hold: true });
  const status = () => display.host().querySelector("[data-proposal-decision]")?.textContent;
  await until(() => status() === "接受结果尚未确认。请重试同一操作。重试接受" && server.inFlight === 0);
  await advance(1_000);
  await until(() => server.isHeld(read) && server.inFlight === 1);
  // Another tab applied the Acceptance: the list does not have the Proposal, and its locator has no Run now.
  server.listed = [];
  await display.refresh();
  await until(() => server.count(server.list) === 2 && server.inFlight === 1);
  await act(async () => { await nextTask(); });
  await display.unmount();

  server.release(read, { status: 503 });
  await settled(server);
  await advance(30_000);

  expect({ requests: server.requests, unexpected: server.unexpected }).toEqual({
    requests: [server.list, read, read, server.list], unexpected: [] });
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
  // The requests from before the release of the open read to the end of the controlled wait.
  const from = server.requests.length;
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
  await advance(30_000);

  expect({ later: server.requests.slice(from), unexpected: server.unexpected }).toEqual({
    later: moment === "the editor part goes away while a wait runs" ? [] : [server.list, read], unexpected: [] });
});

/**
 * A cache whose requests end at `end`, in order. `run` gives the values of one run of the display. `readAgain` gives
 * the last values again, as one more run of the effect of the display does.
 */
function testCache() {
  const [ends, requests]: [((read: ProposalRead) => void)[], ProposalLocator[]] = [[], []];
  let last: ProposalReadRun | undefined;
  const cache: ProposalReadCache = new ProposalReadCache([], (locator) => {
    requests.push(locator);
    return new Promise((resolve) => { ends.push(resolve); });
  }, () => { void cache.readsFor(last!); });
  const run = (locators: ProposalLocator[], values: Partial<ProposalReadRun> = {}) => {
    last = { full: [0], refreshKey: 0, reportedAt: new Map(), heads: undefined, locators, ...values };
    return cache.readsFor(last);
  };
  const end = async (read: { proposal?: Proposal; failure?: "again" }) => { // The fixture has the JSON types.
    ends.shift()!({ locator: requests[0]!, ...read } as ProposalRead);
    await act(async () => { await nextTask(); });
  };
  return { run, requests, end };
}
const FIXTURE = proposalFixture.proposal as Proposal;

it("gives the locator of the golden Proposal from its ID and its source", () => {
  // The fixture has the JSON types, so the test gives its source with the type of the client, and compares the two.
  const source: ProposalSourceInspect = { kind: "agent_run_decision", run_id: FIXTURE.source.run_id,
    decision_id: FIXTURE.source.decision_id };
  expect({ source, locator: proposalLocatorOf(FIXTURE.proposal_id, source) }).toEqual({ source: FIXTURE.source,
    locator: { proposalId: "018f0000-0000-7001-8000-000000000b02", runId: "018f0000-0000-7001-8000-000000000a34",
      decisionId: "018f0000-0000-7001-8000-000000000b07" } });
});

it("serves each locator of a Proposal with one open read, and an answer of another source stops", async () => {
  const { run, requests, end } = testCache();
  const reads = run([{ proposalId: FIXTURE.proposal_id, runId: "", decisionId: "" }, locatorOf(FIXTURE),
    { ...locatorOf(FIXTURE), runId: id(9, 2) }]);
  await end({ proposal: FIXTURE });
  expect({ requests: requests.length, failures: (await reads).map((read) => read.failure) })
    .toEqual({ requests: 1, failures: [undefined, undefined, "stop"] });
});

it("applies a settled Author Edit and a report of one render together: the report replaces the open read", () => {
  const { run, requests } = testCache();
  void run([locatorOf(FIXTURE)], { full: [0], refreshKey: 0 });
  void run([locatorOf(FIXTURE)], { full: [1], refreshKey: 1, reportedAt: new Map([[FIXTURE.proposal_id, 1]]) });
  expect(requests).toEqual([locatorOf(FIXTURE), locatorOf(FIXTURE)]);
});

it("sets the wait back to 1 s after an answer that is not current", async () => {
  fakeTimers();
  const { run, requests, end } = testCache();
  const head = (revision: string) => [`${FIXTURE.proposal_id}@${revision}`];
  void run([locatorOf(FIXTURE)], { heads: head(id(2, 1)) });
  await end({ failure: "again" });
  await advance(1_000);
  // The list gives a new head while the read is open. Its answer has the earlier revision, so the cache reads again.
  void run([locatorOf(FIXTURE)], { heads: head(id(2, 2)) });
  await end({ proposal: { ...FIXTURE, revision_id: id(2, 1) } });
  await end({ failure: "again" });
  await advance(999);
  const early = requests.length;
  await advance(1);
  expect({ early, requests: requests.length }).toEqual({ early: 3, requests: 4 });
});
