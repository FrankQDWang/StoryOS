import { act } from "react";
import { expect, it } from "vitest";
import proposalFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-proposal.json";
import type { RequestReference, RequestSnapshot } from "../../src/assistant-request-record.ts";
import type { EditorReadyState } from "../../src/editor-types.ts";
import type { ReplacedVersionsSource } from "../../src/replaced-answer-candidates.ts";
import { addDraftReferences, clearDraftReferences, draftEntries } from "../../src/selection-reference-draft.ts";
import { applyTrustedInput } from "../support/browser-command-client.ts";
import { server as decisionServer } from "./decision-page-fake.ts";
import { openJournalAppendTestWorkspace } from "./local-edit-journal-append-fixture.ts";
import { candidateFor, openBlocksWorkspace, proposalTransport, renderTab, SECOND_BLOCK, withActEnvironment,
  type Proposal } from "./proposal-display-harness.ts";
import { jsonResponse, withOpenProposalList, type OpenProposalListAnswer } from "./scenario.ts";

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
// Proposal list answers. A 重新生成 takes the candidates of the versions of its turn away from its click (#2407). The
// request record of the panel is the one owner of the replaced versions; the test gives a fake record.
const NEW_RUN = "018f0000-0000-7001-8000-000000240c01";
type RecordState = Pick<RequestSnapshot, "reference" | "shownSend" | "exitsLocked">;
function fakeRecord(state: RecordState) {
  const listeners = new Set<() => void>();
  let current = state;
  const source: ReplacedVersionsSource = {
    subscribe: (listener) => {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    snapshot: () => current as RequestSnapshot,
  };
  return { source, set: (next: RecordState) => act(() => { current = next; for (const listener of listeners) listener(); }) };
}
const turn = (fields: Partial<RequestReference>) => ({ scope: { owner_user_id: "", project_id: "" }, message: "Help.",
  chapterId: "", correlationId: "", ...fields }) as RequestReference;
const SHOWN = (runId: string): RecordState => ({ reference: turn({ runId }), shownSend: undefined, exitsLocked: false });
const CLICKED = (runId: string): RecordState => ({ reference: turn({ runId }),
  shownSend: turn({ versions: [runId], versionOf: runId }), exitsLocked: true });
const ADMITTED = (runId: string): RecordState => ({ reference: turn({ runId: NEW_RUN, versions: [runId, NEW_RUN],
  versionOf: runId }), shownSend: undefined, exitsLocked: false });

/**
 * A fake Server that answers only the exact requests of the test: the open Proposal list and the read of `proposal`,
 * each with the value of `server` at the request, and the Command Challenge and Author Edit of the input, which it
 * holds. It records each other request.
 */
function exactServer(workspace: EditorReadyState,
  server: { proposal: Proposal; list: Proposal[]; held?: Promise<void> }, listAnswer?: Promise<void>) {
  const { project_id: project } = workspace.partition.project_scope;
  const chapter = workspace.session.base_snapshot.chapter_id;
  const unexpected: string[] = [];
  const reads: string[] = [];
  const asked: string[] = [];
  const held = new Set([`POST /api/v1/projects/${project}/anti-forgery-challenges`,
    `POST /api/v1/projects/${project}/manuscript/author-edits`]);
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input);
    const name = `${init?.method ?? "GET"} ${url.pathname}${url.search}`;
    if (name === `GET /api/v1/projects/${project}/chapters/${chapter}/open-proposals`) {
      if (listAnswer !== undefined) await listAnswer;
      return withOpenProposalList(async () => { throw new Error("not a list"); }, workspace,
        { proposals: server.list, completeness: "complete" })(input, init);
    }
    if (name === `GET /api/v1/projects/${project}/proposals/${server.proposal.proposal_id}`) {
      // A read gives the Proposal at its start, also when the test holds its answer.
      const proposal = server.proposal;
      asked.push(name);
      if (server.held !== undefined) await server.held;
      reads.push(proposal.closure);
      return jsonResponse({ ...proposalFixture, project_scope: workspace.partition.project_scope, proposal });
    }
    if (held.has(name)) return new Promise<Response>(() => {});
    unexpected.push(name);
    throw new Error(`unexpected request ${name}`);
  };
  return { fetchImpl, unexpected, reads, asked };
}

it.each<[string, string, RecordState | undefined, boolean]>([
  ["an open Proposal", "open", undefined, true],
  ["a superseded Proposal", "superseded", undefined, false],
  ["an open Proposal of a version that a 重新生成 replaces", "open", { reference: undefined, exitsLocked: true,
    shownSend: turn({ versionOf: "" }) }, false],
])("shows or hides the candidate of %s while the open Proposal list is still reading (closure %s)",
  async (_, closure, state, shown) => {
  const test = await openJournalAppendTestWorkspace();
  const proposal = { ...candidateFor(test.workspace), closure };
  const record = state === undefined ? undefined : fakeRecord({ ...state, shownSend: state.shownSend === undefined
    ? undefined : { ...state.shownSend, versionOf: proposal.source.run_id } });
  let releaseList = (): void => undefined;
  const server = exactServer(test.workspace, { proposal, list: [] }, new Promise((resolve) => {
    releaseList = () => { resolve(); };
  }));
  const locator = { proposalId: proposal.proposal_id, runId: proposal.source.run_id,
    decisionId: proposal.source.decision_id };
  await withActEnvironment(async () => {
    const tab = await renderTab(test.workspace, [locator], server.fetchImpl, undefined,
      { requestRecord: record?.source, onSuggestionReads: () => {} });
    try {
      await expect.poll(() => server.reads.length).toBe(1);
      await expect.poll(() => tab.host.querySelector("[data-manuscript-editor]")?.getAttribute("contenteditable"))
        .toBe("true");
      if (shown) {
        await expect.poll(() => tab.host.querySelector(`.block-proposal[data-proposal-id="${proposal.proposal_id}"]`))
          .not.toBeNull();
      }
      expect({ shown: tab.host.querySelector(`.block-proposal[data-proposal-id="${proposal.proposal_id}"]`) !== null,
        failures: tab.failures, unexpected: server.unexpected }).toEqual({ shown, failures: [], unexpected: [] });
    } finally {
      releaseList();
      await tab.unmount(); await test.close();
    }
  });
});

it("reads the Proposals again at the admission of a 重新生成, so the paragraph of its closed Proposal takes input",
  async () => {
    const test = await openJournalAppendTestWorkspace();
    const open = candidateFor(test.workspace);
    const run = open.source.run_id;
    const state = { proposal: open, list: [open] };
    const server = exactServer(test.workspace, state);
    const record = fakeRecord(SHOWN(run));
    const card = (host: HTMLElement) => host.querySelector(`.block-proposal[data-proposal-id="${open.proposal_id}"]`);
    await withActEnvironment(async () => {
      const tab = await renderTab(test.workspace, [{ proposalId: open.proposal_id, runId: run,
        decisionId: open.source.decision_id }], server.fetchImpl, undefined, { requestRecord: record.source });
      const editor = tab.host.querySelector<HTMLElement>("[data-manuscript-editor]")!;
      try {
        await expect.poll(() => card(tab.host)?.getAttribute("data-proposal-eligibility")).toBe("eligible");
        await record.set(CLICKED(run));
        const atClick = { card: card(tab.host) !== null, reads: [...server.reads] };
        // The admission closes the Proposal of the replaced version, and the new version has no Proposal.
        state.proposal = { ...open, closure: "superseded" };
        state.list = [];
        await record.set(ADMITTED(run));
        await expect.poll(() => server.reads).toEqual(["open", "superseded"]);
        const paragraph = editor.querySelector<HTMLElement>(":scope > p")!;
        const before = paragraph.textContent ?? "";
        editor.focus();
        getSelection()!.setBaseAndExtent(paragraph.firstChild!, before.length, paragraph.firstChild!, before.length);
        document.dispatchEvent(new Event("selectionchange"));
        await applyTrustedInput({ operation: "insert_text", text: "x" });
        await expect.poll(() => paragraph.textContent).toBe(`${before}x`);

        expect({ atClick, card: card(tab.host) !== null,
          refused: tab.host.querySelector("[data-proposal-input-refused]") !== null, failures: tab.failures,
          unexpected: server.unexpected }).toEqual({ atClick: { card: false, reads: ["open"] }, card: false,
          refused: false, failures: [], unexpected: [] });
      } finally {
        await tab.unmount(); await test.close();
      }
    });
  });

// A reference to the text of a candidate that a 重新生成 hides stays from the click, as for a click that takes a
// candidate away. It goes only when the read after the outcome shows its Proposal closed (#2407).
it.each([["a refusal", false], ["the admission", true]] as const)(
  "keeps a reference to a candidate that a 重新生成 hides, and removes it only when the outcome closes its Proposal: %s",
  async (_, admitted) => {
    const test = await openJournalAppendTestWorkspace();
    const open = candidateFor(test.workspace);
    const run = open.source.run_id;
    const scope = test.workspace.partition.project_scope;
    const state = { proposal: open, list: [open] };
    const server = exactServer(test.workspace, state);
    const record = fakeRecord(SHOWN(run));
    addDraftReferences(scope, [{ moved: false, label: { chapter: "第 1 章", part: { kind: "paragraphs", first: 1,
      last: 1 }, candidate: true }, reference: { kind: "proposal_candidate_text",
      chapter_id: test.workspace.session.base_snapshot.chapter_id, proposal_id: open.proposal_id,
      operation_id: open.operations[0]!.operation_id, revision_id: open.revision_id,
      coordinate_profile: "storyos.editor.utf16-code-unit.v1", start_offset: 0, end_offset: 2 } }]);
    const kept = () => draftEntries(scope).map(({ reference }) => reference.kind);
    const card = (host: HTMLElement) => host.querySelector(`.block-proposal[data-proposal-id="${open.proposal_id}"]`);
    await withActEnvironment(async () => {
      const tab = await renderTab(test.workspace, [{ proposalId: open.proposal_id, runId: run,
        decisionId: open.source.decision_id }], server.fetchImpl, undefined, { requestRecord: record.source,
        // As the app does (stage1-view.tsx), the editor tracks the references of the message draft.
        referenceSource: { scope, chapterId: test.workspace.session.base_snapshot.chapter_id,
          revisionId: test.workspace.session.base_snapshot.authoritative_head_revision_id, saved: false } });
      try {
        await expect.poll(() => card(tab.host)?.getAttribute("data-proposal-eligibility")).toBe("eligible");
        await record.set(CLICKED(run));
        await expect.poll(() => card(tab.host)).toBeNull();
        const atClick = kept();
        if (admitted) {
          state.proposal = { ...open, closure: "superseded" };
          state.list = [];
        }
        await record.set(admitted ? ADMITTED(run) : SHOWN(run));
        await expect.poll(() => server.reads).toEqual(["open", admitted ? "superseded" : "open"]);
        if (!admitted) await expect.poll(() => card(tab.host)).not.toBeNull();
        await expect.poll(kept).toEqual(admitted ? [] : ["proposal_candidate_text"]);

        expect({ atClick, failures: tab.failures, unexpected: server.unexpected }).toEqual({
          atClick: ["proposal_candidate_text"], failures: [], unexpected: [] });
      } finally {
        clearDraftReferences(scope, draftEntries(scope).map(({ key }) => key));
        await tab.unmount(); await test.close();
      }
    });
  });

// #2417: the hold of a Proposal of a replaced answer ends only at an answer: a read of the Proposal, or a complete open
// list of its Chapter without it. The tests use the fake of the decision page, with a held or failed read.
const OTHER_CHAPTER = "018f0000-0000-7001-8000-000000241701";
type HeldReference = { fake: ReturnType<typeof decisionServer>; record: ReturnType<typeof fakeRecord>; run: string;
  chapterId: string; kept: () => string[]; card: () => Element | null; click: () => Promise<void>;
  rerender: (next: { chapterId?: string; refreshKey?: number }) => Promise<void>;
  reads: (path: "list" | "proposal") => number; answers: () => string[] };
// A second Proposal of the Chapter, of another Run, whose read can wait: the complete list then answers while the
// reads wait.
const SECOND_PROPOSAL = "018f0000-0000-7001-8000-000000241702";
async function withHeldReference(locate: boolean, steps: (context: HeldReference) => Promise<void>, second = false) {
  const test = await openBlocksWorkspace();
  const open = candidateFor(test.workspace);
  const run = open.source.run_id;
  const scope = test.workspace.partition.project_scope;
  const chapterId = test.workspace.session.base_snapshot.chapter_id;
  // The second Proposal is on the second Block: the Server has one unresolved Operation for each Block.
  // Its own IDs in each field, also the fields of the top level (crates/storyos-server/src/get_proposal.rs).
  const secondOperation = "018f0000-0000-7001-8000-000000241703";
  const others = second ? [{ ...open, proposal_id: SECOND_PROPOSAL, revision_id: "018f0000-0000-7001-8000-000000241706",
    operation_id: secondOperation, manuscript_block_id: SECOND_BLOCK,
    validation_receipt: { kind: "present" as const, result: "valid" as const,
      validation_receipt_id: "018f0000-0000-7001-8000-000000241707" },
    source: { ...open.source, run_id: "018f0000-0000-7001-8000-000000241704",
      decision_id: "018f0000-0000-7001-8000-000000241708" },
    operations: open.operations.map((operation) => ({ ...operation, manuscript_block_id: SECOND_BLOCK,
      operation_id: secondOperation })) }] : [];
  // Each answer of a read that the display reports: `list` or `proposals`, failed or not.
  const answers: string[] = [];
  const fake = decisionServer(test.workspace, open, [], others, [], { otherChapters: [OTHER_CHAPTER] });
  const record = fakeRecord(SHOWN(run));
  addDraftReferences(scope, [{ moved: false, label: { chapter: "第 1 章", part: { kind: "paragraphs", first: 1,
    last: 1 }, candidate: true }, reference: { kind: "proposal_candidate_text", chapter_id: chapterId,
    proposal_id: open.proposal_id, operation_id: open.operations[0]!.operation_id, revision_id: open.revision_id,
    coordinate_profile: "storyos.editor.utf16-code-unit.v1", start_offset: 0, end_offset: 2 } }]);
  const view = { chapterId, refreshKey: 0 };
  // As the app does (stage1-view.tsx), the editor tracks the references of the message draft in the shown Chapter.
  const sources = [chapterId, OTHER_CHAPTER].map((id) => ({ scope, chapterId: id,
    revisionId: test.workspace.session.base_snapshot.authoritative_head_revision_id, saved: false }));
  await withActEnvironment(async () => {
    const tab = await renderTab(test.workspace, locate ? [{ proposalId: open.proposal_id, runId: run,
      decisionId: open.source.decision_id }] : [], fake.fetchImpl, undefined, { requestRecord: record.source,
      get chapterId() { return view.chapterId; }, get refreshKey() { return view.refreshKey; },
      onSuggestionReads: (part: string, failed: boolean) => { answers.push(`${part} ${failed ? "failed" : "read"}`); },
      get referenceSource() { return sources[view.chapterId === chapterId ? 0 : 1]; } });
    const card = () => tab.host.querySelector(`.block-proposal[data-proposal-id="${open.proposal_id}"]`);
    try {
      await expect.poll(() => card()?.getAttribute("data-proposal-eligibility")).toBe("eligible");
      await steps({ fake, record, run, chapterId, card,
        kept: () => draftEntries(scope).map(({ reference }) => reference.kind),
        click: async () => {
          await record.set(CLICKED(run));
          await expect.poll(card).toBeNull();
          expect(draftEntries(scope).map(({ reference }) => reference.kind)).toEqual(["proposal_candidate_text"]);
        },
        rerender: async (next) => { Object.assign(view, next); await tab.rerender(); },
        answers: () => answers,
        reads: (path) => fake.requests.filter((request) => path === "list" ? request.endsWith("/open-proposals")
          : request.endsWith(`/proposals/${open.proposal_id}`)).length });
      expect({ failures: tab.failures, unexpected: fake.unexpected }).toEqual({ failures: [], unexpected: [] });
    } finally {
      fake.releaseList(); fake.releaseProposalRead();
      clearDraftReferences(scope, draftEntries(scope).map(({ key }) => key));
      await tab.unmount(); await test.close();
    }
  });
}

it.each([["the admission", true], ["a refusal", false]] as const)(
  "ends the hold of a candidate that a 重新生成 hides when the complete list answers while the reads wait: %s",
  async (_, admitted) => {
    await withHeldReference(true, async ({ fake, record, run, kept, card, click }) => {
      await click();
      if (admitted) fake.supersede();
      fake.holdProposalRead();
      await record.set(admitted ? ADMITTED(run) : SHOWN(run));
      await expect.poll(() => fake.heldProposalReads()).toBeGreaterThan(1);
      // The list without the Proposal removes its reference, also while the reads wait. A list with it keeps it.
      await expect.poll(kept).toEqual(admitted ? [] : ["proposal_candidate_text"]);
      fake.releaseProposalRead();
      if (!admitted) await expect.poll(() => card()?.getAttribute("data-proposal-eligibility")).toBe("eligible");
      expect(kept()).toEqual(admitted ? [] : ["proposal_candidate_text"]);
    }, true);
  });

it("keeps the hold of a candidate of an open Proposal of another Chapter at the complete list of the shown Chapter",
  async () => {
    await withHeldReference(true, async ({ fake, record, run, chapterId, kept, card, click, rerender, reads }) => {
      // The list of the other Chapter fails, so the display still reads the Proposal of the first Chapter.
      fake.failList(true);
      const proposalReads = reads("proposal");
      await rerender({ chapterId: OTHER_CHAPTER });
      await expect.poll(() => reads("proposal")).toBeGreaterThan(proposalReads);
      await click();
      // The complete list of the other Chapter, started after the click, does not have the Proposal.
      fake.failList(false);
      const lists = reads("list");
      await rerender({ refreshKey: 1 });
      await expect.poll(() => reads("list")).toBeGreaterThan(lists);
      await record.set(SHOWN(run));
      await rerender({ chapterId });
      await expect.poll(() => card()?.getAttribute("data-proposal-eligibility")).toBe("eligible");
      expect(kept()).toEqual(["proposal_candidate_text"]);
    });
  });

// B(1): the Proposal comes only from the list. The list fails after the admission, while the read of the Proposal
// waits, so the reads answer without the Proposal. Only a later complete list without it ends the hold.
it("keeps the hold of a candidate that a 重新生成 hides after a failed list, until a complete list without it",
  async () => {
    await withHeldReference(false, async ({ fake, record, run, kept, click, rerender, answers }) => {
      await click();
      fake.supersede();
      fake.holdProposalRead();
      fake.failList(true);
      const before = answers().length;
      await record.set(ADMITTED(run));
      await expect.poll(() => answers().slice(before)).toEqual(["list failed", "proposals read"]);
      expect(kept()).toEqual(["proposal_candidate_text"]);
      fake.releaseProposalRead();
      fake.failList(false);
      await rerender({ refreshKey: 1 });
      await expect.poll(kept).toEqual([]);
    });
  });

// B(2): the read of the closed Proposal answers 503 while the list waits. The complete list without it then ends the
// hold before a new read of the Proposal.
it("keeps the hold of a candidate that a 重新生成 hides after a read with no Proposal, until a complete list without it",
  async () => {
    await withHeldReference(true, async ({ fake, record, run, kept, click, reads, answers }) => {
      await click();
      fake.supersede();
      fake.holdList();
      fake.failProposalRead(true);
      const before = answers().length;
      await record.set(ADMITTED(run));
      await expect.poll(() => answers().slice(before)).toEqual(["proposals failed"]);
      expect(kept()).toEqual(["proposal_candidate_text"]);
      const proposalReads = reads("proposal");
      fake.releaseList();
      await expect.poll(kept).toEqual([]);
      expect(reads("proposal")).toBe(proposalReads);
    });
  });

// After the outcome only the closure that the Server gives decides (#2407): an open Proposal of an earlier version, for
// example one that the author withdrew before the 重新生成 and then brought back with an Author Undo, shows its card.
it.each([["in this page", true], ["after a reload", false]] as const)(
  "shows the card of a Proposal of an earlier version that is open after the admission of a 重新生成, %s",
  async (_, inPage) => {
    const test = await openJournalAppendTestWorkspace();
    const open = candidateFor(test.workspace);
    const run = open.source.run_id;
    const server = exactServer(test.workspace, { proposal: open, list: [open] });
    const record = fakeRecord(inPage ? SHOWN(run) : ADMITTED(run));
    const card = (host: HTMLElement) => host.querySelector(`.block-proposal[data-proposal-id="${open.proposal_id}"]`);
    await withActEnvironment(async () => {
      const tab = await renderTab(test.workspace, [{ proposalId: open.proposal_id, runId: run,
        decisionId: open.source.decision_id }], server.fetchImpl, undefined, { requestRecord: record.source });
      try {
        await expect.poll(() => card(tab.host)?.getAttribute("data-proposal-eligibility")).toBe("eligible");
        if (inPage) {
          await record.set(CLICKED(run));
          await expect.poll(() => card(tab.host)).toBeNull();
          await record.set(ADMITTED(run));
          await expect.poll(() => server.reads).toEqual(["open", "open"]);
        }
        await expect.poll(() => card(tab.host)?.getAttribute("data-proposal-eligibility")).toBe("eligible");

        expect({ reads: server.reads, failures: tab.failures, unexpected: server.unexpected }).toEqual({
          reads: inPage ? ["open", "open"] : ["open"], failures: [], unexpected: [] });
      } finally {
        await tab.unmount(); await test.close();
      }
    });
  });

it("shows no candidate of the replaced version between the admission of a 重新生成 and the answer of the next read",
  async () => {
    const test = await openJournalAppendTestWorkspace();
    const open = candidateFor(test.workspace);
    const run = open.source.run_id;
    const state: { proposal: Proposal; list: Proposal[]; held?: Promise<void> } = { proposal: open, list: [open] };
    const server = exactServer(test.workspace, state);
    const record = fakeRecord(SHOWN(run));
    const card = (host: HTMLElement) => host.querySelector(`.block-proposal[data-proposal-id="${open.proposal_id}"]`);
    await withActEnvironment(async () => {
      const tab = await renderTab(test.workspace, [{ proposalId: open.proposal_id, runId: run,
        decisionId: open.source.decision_id }], server.fetchImpl, undefined, { requestRecord: record.source });
      let shownAfterAdmission = false;
      const observer = new MutationObserver(() => { shownAfterAdmission ||= card(tab.host) !== null; });
      try {
        await expect.poll(() => card(tab.host)?.getAttribute("data-proposal-eligibility")).toBe("eligible");
        await record.set(CLICKED(run));
        await expect.poll(() => card(tab.host)).toBeNull();
        let answer = (): void => undefined;
        state.held = new Promise((resolve) => { answer = () => { resolve(); }; });
        state.proposal = { ...open, closure: "superseded" };
        state.list = [];
        observer.observe(tab.host, { childList: true, subtree: true, attributes: true });
        await record.set(ADMITTED(run));
        await expect.poll(() => server.asked.length).toBe(2);
        const duringRead = card(tab.host) !== null;
        answer();
        await expect.poll(() => server.reads).toEqual(["open", "superseded"]);
        observer.disconnect();

        expect({ duringRead, shownAfterAdmission, card: card(tab.host) !== null, failures: tab.failures,
          unexpected: server.unexpected }).toEqual({ duringRead: false, shownAfterAdmission: false, card: false,
          failures: [], unexpected: [] });
      } finally {
        observer.disconnect();
        await tab.unmount(); await test.close();
      }
    });
  });

// A read that started before the outcome does not end the hiding: the outcome reads each Proposal again (#2407).
it("reads again a Proposal whose read started before the admission of a 重新生成, and shows no candidate of it",
  async () => {
    const test = await openJournalAppendTestWorkspace();
    const open = candidateFor(test.workspace);
    const run = open.source.run_id;
    let answer = (): void => undefined;
    const state: { proposal: Proposal; list: Proposal[]; held?: Promise<void> } = { proposal: open, list: [open],
      held: new Promise((resolve) => { answer = () => { resolve(); }; }) };
    const server = exactServer(test.workspace, state);
    const record = fakeRecord(CLICKED(run));
    const card = (host: HTMLElement) => host.querySelector(`.block-proposal[data-proposal-id="${open.proposal_id}"]`);
    await withActEnvironment(async () => {
      const tab = await renderTab(test.workspace, [{ proposalId: open.proposal_id, runId: run,
        decisionId: open.source.decision_id }], server.fetchImpl, undefined, { requestRecord: record.source });
      let shown = false;
      const observer = new MutationObserver(() => { shown ||= card(tab.host) !== null; });
      observer.observe(tab.host, { childList: true, subtree: true, attributes: true });
      try {
        await expect.poll(() => server.asked.length).toBe(1);
        // The admission closes the Proposal while its first read waits.
        state.proposal = { ...open, closure: "superseded" };
        state.list = [];
        await record.set(ADMITTED(run));
        await expect.poll(() => server.asked.length).toBe(2);
        answer();
        await expect.poll(() => [...server.reads].sort()).toEqual(["open", "superseded"]);
        await expect.poll(() => tab.host.querySelector("[data-manuscript-editor]")?.getAttribute("contenteditable"))
          .toBe("true");
        observer.disconnect();

        expect({ shown, card: card(tab.host) !== null, failures: tab.failures, unexpected: server.unexpected })
          .toEqual({ shown: false, card: false, failures: [], unexpected: [] });
      } finally {
        observer.disconnect();
        await tab.unmount(); await test.close();
      }
    });
  });
