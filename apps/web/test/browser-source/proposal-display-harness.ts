import { act, createElement, useLayoutEffect, useState, useSyncExternalStore } from "react";
import { createRoot } from "react-dom/client";
import { expect } from "vitest";
import proposalFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-proposal.json";
import type { AcceptProposalResponse, FirstLine }
  from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import { createAuthorQueue, isDecision } from "../../src/author-queue.ts";
import { BlockProposalDisplay, type ProposalLocator } from "../../src/block-proposal-display.tsx";
import { editorParagraphs } from "../../src/chapter-copies.ts";
import type { ManuscriptParagraph } from "../../src/manuscript-doc.ts";
import type { EditorReadyState } from "../../src/editor-types.ts";
import { requestResult } from "../../src/indexed-db-request.ts";
import { openPageWorkspace, pageWriting } from "./page-writing.ts";
import { BLOCK, SESSION, createBrowserScenario, deleteJournal, jsonResponse, requireEditorReady, withOpenProposalList,
  type OpenProposalListAnswer } from "./scenario.ts";

export type Proposal = typeof proposalFixture.proposal;

/**
 * Waits for the state that a click on a card needs: the card has its decision controls, and none of its controls is
 * disabled. A card that shows no control yet has no disabled control either, so the wait reads both in one state.
 */
export async function decisionControlsReady(card: () => Element | null | undefined) {
  await expect.poll(() => decisionControlsShown(card())).toBe(true);
}

/** True when `shown` is a card with its decision controls, and none of its controls is disabled. */
export function decisionControlsShown(shown: Element | null | undefined): boolean {
  return shown != null && shown.querySelectorAll("button[data-proposal-reject], button[data-proposal-withdraw]")
    .length > 0 && shown.querySelector("button:disabled") === null;
}

export function candidateFor(workspace: EditorReadyState): Proposal {
  const blockId = workspace.session.base_snapshot.materialized_revision.blocks[0]!.manuscript_block_id;
  return { ...proposalFixture.proposal, chapter_id: workspace.session.base_snapshot.chapter_id,
    manuscript_block_id: blockId, base_authoritative_revision_id: workspace.session.base_snapshot.authoritative_head_revision_id,
    operations: proposalFixture.proposal.operations.map((operation) => ({ ...operation, manuscript_block_id: blockId })) };
}

/** The queue of a page with no tree: it has only decisions. */
export const decisionQueue = () => {
  const noTree = () => { throw new Error("the page has no tree"); };
  return createAuthorQueue({ started: () => 0, read: noTree, send: noTree, newKey: () => crypto.randomUUID() });
};

// One tab of the author: the display gets only the locators of this tab and reads the rest from the transport.
// `onAccepted` runs before the install of the text of an applied Acceptance, and as the check or the reopen after another decision; by
// default it does nothing. When it does not throw, the tab installs the Revision of the answer, as the app does (`stage1-view.tsx`).
// `props` are more props of the display, or a function that gives them from the writing controller of the tab.
export async function renderTab(workspace: EditorReadyState, locators: ProposalLocator[], fetchImpl: typeof fetch,
  onAccepted: (settled: boolean, accepted?: AcceptProposalResponse) => Promise<void> = async () => {},
  props: object | ((writing: ReturnType<typeof pageWriting>) => object) = {}) {
  const host = document.createElement("div"); document.body.append(host);
  const root = createRoot(host);
  const failures: unknown[] = [];
  const queue = decisionQueue();
  const writing = pageWriting({ workspace, baseUrl: location.origin, fetchImpl,
    onFailure: (error) => { failures.push(error); } });
  const more = typeof props === "function" ? props(writing) : props;
  type Installed = { revisionId: string; blocks: ManuscriptParagraph[] };
  let install: (installed: Installed) => void = () => {};
  const installs = async (accepted: AcceptProposalResponse) => {
    await onAccepted(true, accepted);
    if (accepted.effect.kind === "applied") {
      const { revision_id: revisionId, blocks } = accepted.effect.authoritative_revision;
      // As the app does (stage1-view.tsx), the editor takes the Blocks of the Revision with their kind and first line.
      install({ revisionId, blocks: editorParagraphs(blocks) });
    }
    return true;
  };
  function View() {
    const { projection } = useSyncExternalStore(writing.subscribe, writing.snapshot);
    const [installed, setInstalled] = useState<Installed>();
    install = setInstalled;
    // As the app does, the page refuses a switch of the Chapter while a decision has no answer.
    const waits = useSyncExternalStore(queue.subscribe, queue.snapshot).entries.some((entry) => isDecision(entry) && entry.phase === "waits");
    useLayoutEffect(() => waits ? writing.startDecision() : undefined, [waits]);
    return createElement(BlockProposalDisplay, { scope: workspace.partition.project_scope,
      chapterId: workspace.session.base_snapshot.chapter_id,
      authoritativeRevisionId: installed?.revisionId ?? projection.authoritative_revision_id, decisions: queue,
      locators, refreshKey: 0, safeToProject: true, installs, onAccepted: (settled) => onAccepted(settled), checkText: () => onAccepted(true),
      blocks: installed?.blocks ?? projection.blocks, editable: true, persistWorkspace: workspace, writing, baseUrl: location.origin, fetchImpl,
      cryptoImpl: crypto, onFailure: (error) => { failures.push(error); }, ...more });
  }
  await act(async () => { root.render(createElement(View)); });
  return { host, failures,
    /** The count of the decisions that did not end. */
    decisions: () => queue.snapshot().entries.filter(isDecision).length,
    /** Renders the display again with no other change: a getter in `props` gives its value of that render. */
    async rerender() { await act(async () => { root.render(createElement(View)); }); },
    async unmount() { await act(async () => { root.unmount(); }); writing.close(); host.remove(); } };
}

/**
 * What the page shows: the input of the editor, each card, the controls of the cards, and each status line. A 接受 or a
 * 拒绝 that waits for a decision has the mark `disabled` (ADR 0153).
 */
export function page(host: HTMLElement) {
  return {
    editable: host.querySelector("[data-manuscript-editor]")?.getAttribute("contenteditable") ?? null,
    cards: [...host.querySelectorAll(".block-proposal[data-proposal-id]")].map((card) =>
      card.getAttribute("data-proposal-id")).sort(),
    controls: [...host.querySelectorAll(".block-proposal button")].map((button) =>
      [button.closest(".block-proposal")?.getAttribute("data-proposal-id"), button.textContent,
        ...button.hasAttribute("disabled") ? ["disabled"] : []]),
    statuses: [...host.querySelectorAll("[data-proposal-decision]")].map((status) =>
      [status.getAttribute("data-proposal-decision"), status.textContent,
        [...status.querySelectorAll("button")].map((button) => button.textContent)]),
  };
}

export async function withActEnvironment(action: () => Promise<void>) {
  const previous = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  try { await action(); } finally { Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: previous }); }
}

/** Answers the open Proposal list and the read of one Proposal. `other` answers each other request. */
export function proposalTransport(workspace: EditorReadyState, proposal: Proposal, list: OpenProposalListAnswer,
  other?: typeof fetch) {
  const reads: string[] = [];
  let listAnswers = 0;
  const answered = withOpenProposalList(async (input, init) => {
    const path = new URL(input instanceof Request ? input.url : input).pathname;
    if (!path.endsWith(`/proposals/${proposal.proposal_id}`)) {
      if (other !== undefined) return other(input, init);
      throw new Error(`No request handler: ${path}`);
    }
    reads.push(proposal.proposal_id);
    return jsonResponse({ ...proposalFixture, project_scope: workspace.partition.project_scope, proposal });
  }, workspace, list);
  const fetchImpl: typeof fetch = async (input, init) => {
    const response = await answered(input, init);
    if (new URL(input instanceof Request ? input.url : input).pathname.endsWith("/open-proposals")) listAnswers += 1;
    return response;
  };
  return { fetchImpl, reads, listAnswers: () => listAnswers };
}

export const SECOND_BLOCK = "018f0000-0000-7001-8000-0000000000b2";
export const THIRD_BLOCK = "018f0000-0000-7001-8000-0000000000b3";

// A Chapter with the Blocks `Base` and `Second`, or with a third Block `Third`, and the writer workspace of its session.
export async function openBlocksWorkspace(count: 2 | 3 = 2, texts: readonly string[] = ["Base", "Second", "Third"],
  firstLines: readonly (FirstLine | undefined)[] = []) {
  const scenario = createBrowserScenario();
  const blocks = [BLOCK, SECOND_BLOCK, THIRD_BLOCK].slice(0, count).map((id, index) =>
    ({ manuscript_block_id: id, block_kind: "paragraph" as const, text: texts[index]!,
      ...firstLines[index] === undefined ? {} : { first_line: firstLines[index] } }));
  const revision = { ...scenario.chapter.chapter.current_revision, body: blocks.map(({ text }) => text).join("\n"),
    blocks };
  scenario.chapter.chapter.current_revision = revision;
  scenario.session.base_snapshot.materialized_revision = revision;
  scenario.session.base_snapshot.materialized_payload_digest.value_hex_lowercase = [...new Uint8Array(
    await crypto.subtle.digest("SHA-256", new TextEncoder().encode(revision.body)))]
    .map((n) => n.toString(16).padStart(2, "0")).join("");
  const fetchImpl: typeof fetch = async (input) => {
    const path = new URL(input instanceof Request ? input.url : input).pathname;
    if (path.endsWith("/editor-sessions")) return jsonResponse(scenario.session);
    if (path.endsWith(`/editor-sessions/${SESSION}`)) {
      return jsonResponse({ ...scenario.session, schema_id: "storyos.query.editor-session.response.v2" });
    }
    throw new Error(`Unexpected request ${path}`);
  };
  await deleteJournal(scenario.journalName);
  const workspace = await openPageWorkspace({ baseUrl: location.origin, project: scenario.project,
    chapter: scenario.chapter, profile: scenario.profile, fetchImpl });
  requireEditorReady(workspace);
  return { workspace, async close() { workspace.database.close(); await deleteJournal(scenario.journalName); } };
}

/** Counts the `readonly` and `readwrite` transactions of the Journal, and those that did not complete or abort. */
export function journalTransactions(workspace: EditorReadyState) {
  const database = workspace.database;
  const before = Object.getOwnPropertyDescriptor(database, "transaction");
  const original = database.transaction.bind(database);
  const modes: string[] = [];
  let ended = 0;
  Object.assign(database, { transaction: (stores: string | string[], mode?: IDBTransactionMode,
    options?: IDBTransactionOptions) => {
    modes.push(mode ?? "readonly");
    const transaction = original(stores, mode, options);
    for (const event of ["complete", "abort"]) transaction.addEventListener(event, () => { ended += 1; });
    return transaction;
  } });
  return {
    counts: () => ({ reads: modes.filter((mode) => mode === "readonly").length,
      writes: modes.filter((mode) => mode === "readwrite").length }),
    started: () => modes.length,
    open: () => modes.length - ended,
    restore: () => {
      if (before === undefined) Reflect.deleteProperty(database, "transaction");
      else Object.defineProperty(database, "transaction", before);
    },
  };
}
