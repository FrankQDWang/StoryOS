import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { FirstLine } from "../../../../generated/typescript/storyos-public-release-1/client.mjs";

import type { ArrivalSink } from "../../src/arriving-chapter.tsx";
import type { BlockProposalProjection } from "../../src/block-proposal-decoration.ts";
import type { OpenCandidate } from "../../src/candidate-input-rule.ts";
import type { CapturedManuscriptEdit, ManuscriptParagraph } from "../../src/manuscript-doc.ts";
import type { ProposalFocus } from "../../src/proposal-focus.ts";
import { ManuscriptEditor, ParagraphFirstLine } from "../../src/manuscript-editor.tsx";
import { withActEnvironment } from "./proposal-display-harness.ts";
import { CHAPTER, OWNER, PROJECT, REVISION } from "./scenario.ts";
import type { EditLimit } from "../../src/author-edit-limit.ts";

// The editor in the editor panel of a workspace, with the reference source of a saved Chapter. The card of selected
// text and the handle of a paragraph use it.

export const SCOPE = { owner_user_id: OWNER, project_id: PROJECT };
export const BLOCK_IDS = ["018f0000-0000-7001-8000-0000002324a1", "018f0000-0000-7001-8000-0000002324a2",
  "018f0000-0000-7001-8000-0000002324a3", "018f0000-0000-7001-8000-0000002324a4"];
export const PROPOSAL = "018f0000-0000-7001-8000-0000002324b1";

let mounted: { root: Root; page: HTMLElement } | undefined;

/** Loads the styles of the workspace one time. */
export async function loadWorkspaceStyles(): Promise<void> {
  const styles = Object.assign(document.createElement("link"), { rel: "stylesheet", href: "/src/writing-workspace.css" });
  const loaded = new Promise((resolve, reject) => { styles.onload = resolve; styles.onerror = reject; });
  document.head.append(styles);
  await loaded;
}

export async function unmountEditor(): Promise<void> {
  if (mounted === undefined) return;
  const { root, page: shown } = mounted;
  await withActEnvironment(async () => { await act(async () => { root.unmount(); }); });
  shown.remove();
  mounted = undefined;
}

export function blocks(...texts: (string | { heading: string })[]): ManuscriptParagraph[] {
  return texts.map((text, index) => typeof text === "string"
    ? { manuscript_block_id: BLOCK_IDS[index]!, text }
    : { manuscript_block_id: BLOCK_IDS[index]!, text: text.heading, block_kind: "heading" });
}

export function candidateOf(blockId: string, text: string): BlockProposalProjection {
  return { proposalId: PROPOSAL, operationId: PROPOSAL, revisionId: PROPOSAL, blockId, sourceRunId: PROPOSAL,
    sourceDecisionId: PROPOSAL, text, eligible: true, candidateEditable: true };
}

/** Shows the editor in the editor panel of a workspace, with the title and the status line. */
export async function showEditor(shown: ManuscriptParagraph[], options: { editable?: boolean;
  proposals?: BlockProposalProjection[]; height?: string; paragraphFirstLine?: FirstLine;
  onEditLimit?: (limit: EditLimit | undefined) => void; } = {}) {
  const workspace = document.createElement("section");
  workspace.className = "workspace";
  workspace.style.height = options.height ?? "600px";
  workspace.innerHTML = '<aside class="tree-panel"></aside><section class="editor-panel"><h2>第一章</h2>'
    + '<div data-editor-host=""></div><div class="editor-status"></div></section><aside></aside>';
  document.body.append(workspace);
  const host = workspace.querySelector<HTMLElement>("[data-editor-host]")!;
  host.style.display = "contents";
  const root = createRoot(host);
  mounted = { root, page: workspace };
  /**
   * Renders the editor with the options of the call and `change`: `blocks` gives the Blocks of a new Revision for this call only,
   * `source: false` gives no reference source, `revisionId` the saved Revision of the source, and
   * `arrival` gives the sink of an Arriving Chapter, `focusProposal` a jump to a candidate, `proposals` the cards, and
   * `openCandidates` the open candidates, by default those of the cards.
   */
  const render = (change: { blocks?: ManuscriptParagraph[]; editable?: boolean; source?: boolean; arrival?: ArrivalSink;
    focusProposal?: ProposalFocus; proposals?: BlockProposalProjection[]; openCandidates?: OpenCandidate[];
    paragraphFirstLine?: FirstLine; revisionId?: string } = {}) =>
    withActEnvironment(async () => {
      const proposals = change.proposals ?? options.proposals ?? [];
      await act(async () => {
        root.render(createElement(ParagraphFirstLine.Provider, {
          value: change.paragraphFirstLine ?? options.paragraphFirstLine ?? "indented" },
          createElement(ManuscriptEditor, {
          blocks: change.blocks ?? shown, editable: change.editable ?? options.editable ?? true, proposals,
          openCandidates: change.openCandidates
            ?? proposals.map(({ blockId, proposalId, operationId }) => ({ blockId, proposalId, operationId })),
          arrival: change.arrival, focusProposal: change.focusProposal, onEditLimit: options.onEditLimit,
          referenceSource: change.source === false ? undefined : { scope: SCOPE, chapterId: CHAPTER,
            revisionId: change.revisionId ?? REVISION, saved: true,
            tree: { volumes: [{ chapters: [{ chapter_id: CHAPTER, title: "第一章" }] }] } },
          })));
      });
    });
  await render();
  const editor = workspace.querySelector<HTMLElement>("[data-manuscript-editor]")!;
  return { editor, panel: workspace.querySelector<HTMLElement>(".editor-panel")!, render };
}

/** The sink of an Arriving Chapter that keeps each edit with its origin and the Blocks after it. */
export function keepsEdits() {
  const held: { edit: CapturedManuscriptEdit; origin: string; blocks: ManuscriptParagraph[] }[] = [];
  const sink: ArrivalSink = { setComposing() {}, fail() {}, showSaving() {}, canAcceptInput: () => false, accepts: () => true,
    capture(edit, origin) {
      if (edit.kind !== "candidate_selection") held.push({ edit, origin, blocks: edit.resultingBlocks });
    } };
  return { sink, held };
}

export const frames = async (count: number) => {
  for (let index = 0; index < count; index += 1) await new Promise((resolve) => requestAnimationFrame(resolve));
};
