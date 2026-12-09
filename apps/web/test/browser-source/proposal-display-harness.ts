import { act, createElement, useSyncExternalStore } from "react";
import { createRoot } from "react-dom/client";
import proposalFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-proposal.json";
import type { AcceptProposalResponse } from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import { BlockProposalDisplay, type ProposalLocator } from "../../src/block-proposal-display.tsx";
import { createEditorSessionWritingController } from "../../src/editor-session-writing.ts";
import type { EditorReadyState } from "../../src/editor-types.ts";
import { jsonResponse, withOpenProposalList, type OpenProposalListAnswer } from "./scenario.ts";

export type Proposal = typeof proposalFixture.proposal;

export function candidateFor(workspace: EditorReadyState): Proposal {
  const blockId = workspace.openedProjection.blocks[0]!.manuscript_block_id;
  return { ...proposalFixture.proposal, chapter_id: workspace.session.base_snapshot.chapter_id,
    manuscript_block_id: blockId, base_authoritative_revision_id: workspace.openedProjection.authoritative_revision_id,
    operations: proposalFixture.proposal.operations.map((operation) => ({ ...operation, manuscript_block_id: blockId })) };
}

// One tab of the author: the display gets only the locators of this tab and reads the rest from the transport.
// `onAccepted` is the reopen after a decision; by default it does nothing. `props` are more props of the display, or a
// function that gives them from the writing controller of the tab.
export async function renderTab(workspace: EditorReadyState, locators: ProposalLocator[], fetchImpl: typeof fetch,
  onAccepted: (settled: boolean, accepted?: AcceptProposalResponse) => Promise<void> = async () => {},
  props: object | ((writing: ReturnType<typeof createEditorSessionWritingController>) => object) = {}) {
  const host = document.createElement("div"); document.body.append(host);
  const root = createRoot(host);
  const failures: unknown[] = [];
  const writing = createEditorSessionWritingController({ workspace, baseUrl: location.origin, fetchImpl,
    onFailure: (error) => { failures.push(error); } });
  const more = typeof props === "function" ? props(writing) : props;
  function View() {
    const { projection } = useSyncExternalStore(writing.subscribe, writing.snapshot);
    return createElement(BlockProposalDisplay, { scope: workspace.partition.project_scope,
      chapterId: workspace.session.base_snapshot.chapter_id, authoritativeRevisionId: projection.authoritative_revision_id,
      locators, refreshKey: 0, safeToProject: true, onAccepted,
      blocks: projection.blocks, editable: true, persistWorkspace: workspace, writing, baseUrl: location.origin, fetchImpl,
      cryptoImpl: crypto, onFailure: (error) => { failures.push(error); }, ...more });
  }
  await act(async () => { root.render(createElement(View)); });
  return { host, failures,
    async unmount() { await act(async () => { root.unmount(); }); writing.close(); host.remove(); } };
}

/** What the page shows: the input of the editor, each card, the controls of the cards, and each status line. */
export function page(host: HTMLElement) {
  return {
    editable: host.querySelector("[data-manuscript-editor]")?.getAttribute("contenteditable") ?? null,
    cards: [...host.querySelectorAll(".block-proposal[data-proposal-id]")].map((card) =>
      card.getAttribute("data-proposal-id")).sort(),
    controls: [...host.querySelectorAll(".block-proposal button")].map((button) =>
      [button.closest(".block-proposal")?.getAttribute("data-proposal-id"), button.textContent]),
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
