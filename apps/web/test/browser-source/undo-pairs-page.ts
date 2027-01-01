// The page of the tests of pairs of acts and ⌘Z: Chapter A with eight paragraphs and six open cards.
import { expect } from "vitest";
import { userEvent } from "vitest/browser";

import type { WithdrawProposalRequest } from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import proposalFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-proposal.json";
import { applyTrustedInput } from "../support/browser-command-client.ts";
import { CHAPTER_B, CHAPTER_C, P, openWorkspace } from "./chapter-arrival-harness.ts";
import { movesChapter } from "./chapter-move.ts";
import { FIRST_PART, PROPOSAL_READ, RECOVERY, SECOND, SESSION, THIRD, cards, click, element, keyOf, suggest, type Inspect, type Server, type Workspace } from "./decision-page.ts";
import { withdrawalAnswer } from "./decision-answer-fixture.ts";
import { receiptOf } from "./decision-page-fake.ts";
import { frames } from "./frames.ts";
import { BLOCK, CHAPTER, jsonResponse } from "./scenario.ts";
import { end } from "./undo-decision-page.ts";
import { withoutNumber } from "../support/chapter-name.ts";

const block = (at: number) => `018f0000-0000-7001-8000-0000000000b${at}`;
export const TEXTS = ["Base", "Second", "Third", "Fourth", "Fifth", "Sixth", "Seventh", "Eighth"];
export const IDS = [BLOCK, SECOND, THIRD, block(4), block(5), block(6), block(7), block(8)];
export const operation = (at: number) => `018f0000-0000-7001-8000-00000026640${at}`;
export const PARTS = IDS.slice(0, 6).map((id, at) => ({ ...FIRST_PART, operation_id: operation(at), manuscript_block_id: id,
  ...at === 2 || at === 3 ? { operation_kind: "removal", candidate_text: "" } : { candidate_text: `${TEXTS[at]} new.` } }));
export const START = TEXTS.join("\n");
const OTHERS = [4, 5].map((at) => ({ at, id: `018f0000-0000-7001-8000-00000026641${at}`, revision: `018f0000-0000-7001-8000-00000026642${at}` }));

/** An open Proposal with one part, that the author can only take back. */
function suggestRecovery(server: Server, { at, id, revision }: (typeof OTHERS)[number]) {
  const read = server.routes.get(PROPOSAL_READ)!;
  const listed = [id, revision] as const;
  let closure = "open";
  server.derived.push(listed);
  const own = server.candidateBlocks;
  server.candidateBlocks = async () => [...await own?.() ?? [], ...closure === "open" ? [IDS[at]!] : []];
  const part = PARTS[at]!;
  server.routes.set(`GET ${P}/proposals/${id}`, async () => {
    const answer = await (await read(undefined) as Response).json() as { proposal: Inspect };
    return jsonResponse({ ...answer, proposal: { ...answer.proposal, ...RECOVERY, proposal_id: id, closure, revision_id: revision, candidate_text: part.candidate_text,
      operation_id: part.operation_id, manuscript_block_id: part.manuscript_block_id, operation_resolution: "pending", reservation_state: "unresolved",
      validation_receipt: { ...answer.proposal.validation_receipt, validation_receipt_id: receiptOf(revision) },
      operations: [{ ...part, base_text: TEXTS[at] }] } });
  });
  server.routes.set(`POST ${P}/proposals/${id}/withdrawals`, async (init) => {
    const sent = String(init?.body);
    const answer = await withdrawalAnswer(sent, keyOf(init), SESSION, { ...proposalFixture.proposal, proposal_id: id }, "valid");
    const project = { ...(answer as { project: object }).project, open: { kind: "current_chapter", current_chapter_id: server.currentChapter() } };
    const input = (JSON.parse(sent) as WithdrawProposalRequest).withdraw_proposal_input;
    if (input.expected_target_revisions[0] !== server.texts[CHAPTER]?.revision) {
      return jsonResponse({ ...answer, project, effect: { kind: "conflicted", reason: "changed_head" }, receipt: { ...answer.receipt, result: "conflicted" } });
    }
    closure = "withdrawn";
    server.derived.splice(server.derived.indexOf(listed), 1);
    const author_action_sequence = server.act("plain", () => { closure = "open"; server.derived.push(listed); });
    return jsonResponse({ ...answer, project, effect: { ...answer.effect, author_action_sequence } });
  });
}
export const open = () => openWorkspace((server) => {
  Object.assign(server, { acceptEdits: true, undoEdits: true, deleteChapter: true });
  server.texts[CHAPTER] = { ...server.texts[CHAPTER]!, body: START, blocks: IDS.map((id, at) => ({ manuscript_block_id: id, text: TEXTS[at]! })) };
  suggest(server, { candidate_text: PARTS[0]!.candidate_text, operations: PARTS.slice(0, 4), bundle_policy: "independent" });
  for (const other of OTHERS) suggestRecovery(server, other);
});

export const press = async (at: number, control: string) => {
  const selector = `[data-proposal-operation-id="${operation(at)}"] [data-proposal-${control}]`;
  await expect.poll(() => element(`${selector}:not(:disabled)`)).not.toBeNull();
  await applyTrustedInput({ operation: "pointer_down", selector });
  await applyTrustedInput({ operation: "pointer_up" });
};
export const menu = async (chapterId: string, row: string) => {
  await click(`[data-chapter-menu="${chapterId}"]`);
  await click(`[data-menu-row="${row}"]`);
};
export const remove = async (chapterId: string) => {
  await menu(chapterId, "delete");
  await click("[data-confirm-delete-chapter]");
};
/** Types at the end of the paragraph 6 or 7, which can be the only one. */
export const types = async (at: number, keys: string) => {
  const texts = [...document.querySelectorAll("[data-manuscript-editor] > :is(p, h1)")].map((item) => item.textContent);
  await end(Math.max(0, texts.findIndex((text) => text.startsWith(TEXTS[at]!))));
  await userEvent.keyboard(keys);
};
const openChapter = ({ shown }: Workspace) => [...document.querySelectorAll<HTMLElement>(".tree-panel button[data-chapter-id]")]
  .find((item) => withoutNumber(item.textContent) === shown().title)!.dataset.chapterId!;
/** Each act, for the first place (0) and the second one (1). `presses` is the number of ⌘Z that take it back: a letter and its deletion are no step. */
export interface Act { kind: "text" | "candidate" | "decision" | "tree"; does: (place: 0 | 1, workspace: Workspace) => Promise<unknown>; presses?: number }
export const ACTS: Record<string, Act> = {
  letter: { kind: "text", does: (place) => types(6 + place, "x") },
  "letter and its deletion": { kind: "text", does: (place) => types(6 + place, "x{Backspace}"), presses: 0 },
  Enter: { kind: "text", does: (place) => types(6 + place, "{Enter}") },
  "letter in a candidate": { kind: "candidate", does: async (place) => {
    await click(`[data-proposal-operation-id="${operation(place)}"] .block-proposal-text`);
    await userEvent.keyboard("y");
  } },
  "接受 of a change": { kind: "decision", does: (place) => press(place, "accept") },
  "接受 of a removal": { kind: "decision", does: (place) => press(2 + place, "accept") },
  拒绝: { kind: "decision", does: (place) => press(place, "reject") },
  撤回: { kind: "decision", does: (place) => press(4 + place, "withdraw") },
  rename: { kind: "tree", does: async (place) => {
    await menu(CHAPTER_B, "rename");
    await userEvent.keyboard(`{ArrowRight}${"!?"[place]}{Enter}`);
  } },
  move: { kind: "tree", does: () => {
    const rows = [...document.querySelectorAll("[data-chapter-menu]")].map((item) => item.getAttribute("data-chapter-menu")!);
    const at = rows.indexOf(CHAPTER_B);
    return at === 0 ? movesChapter(CHAPTER_B, "after", rows[1]!) : movesChapter(CHAPTER_B, "before", rows[at - 1]!);
  } },
  create: { kind: "tree", does: async () => {
    await click("[data-add-chapter]");
    await click('[data-chapter-placement="append"]');
    await expect.poll(() => element("form[data-create-chapter] input")).not.toBeNull();
    await userEvent.keyboard("New{Enter}");
  } },
  "delete of another Chapter": { kind: "tree", does: (place) => remove(place === 0 ? CHAPTER_C : CHAPTER_B) },
  "delete of the open Chapter": { kind: "tree", does: (_place, workspace) => remove(openChapter(workspace)) },
};

const tree = () => [...document.querySelectorAll(".tree-panel button[data-chapter-id]")].map((item) => withoutNumber(item.textContent));
export const state = (workspace: Workspace) => {
  const { server } = workspace;
  const { title, body, editable, alert } = workspace.shown();
  const candidates = [...document.querySelectorAll(".block-proposal-text")].map((item) => item.textContent);
  return { title, body, editable, alert, candidates, cards: cards().map((id) => PARTS.findIndex((part) => part.operation_id === id)), tree: tree(), save: workspace.saveState(), footer: workspace.footer(),
    server: Object.values(server.texts).map((text) => [text.title, text.body]) };
};
const waits = ({ server }: Workspace) => server.requests.filter((name) => name.startsWith("POST") || name.startsWith("PATCH") || name.startsWith("DELETE")).length;
/** The page after its last answer. */
export async function settles(workspace: Workspace) {
  let last = "";
  let same = 0;
  const until = performance.now() + 2_500;
  while (same < 12 && performance.now() < until) {
    await frames(2);
    const now = JSON.stringify([state(workspace), waits(workspace)]);
    same = now === last && workspace.saveState() === "saved" ? same + 1 : 0;
    last = now;
  }
}
