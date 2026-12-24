import { expect, it } from "vitest";
import { userEvent } from "vitest/browser";

import "../support/short-poll.ts";
import { AUTHOR_EDITS, CHALLENGE, P, asksToStay, openWorkspace } from "./chapter-arrival-harness.ts";
import { ONE, OTHER_PART, PROPOSAL_READ, SECOND, THIRD, TWO, suggest, useDecisionPage, type Inspect, type Server } from "./decision-page.ts";
import { receiptOf } from "./decision-page-fake.ts";
import { BLOCK, CHAPTER, jsonResponse } from "./scenario.ts";

// Issue 2597: the save of one candidate does not stop the input in another open candidate.
useDecisionPage();

const P2 = "018f0000-0000-7001-8000-000000259701";
const parts = () => [...document.querySelectorAll<HTMLElement>(".block-proposal-text")];
const texts = () => parts().map((part) => part.textContent);

/** Another open Proposal of the Chapter for the third paragraph, whose candidate the author can edit. */
function otherProposal(server: Server) {
  const operation = "018f0000-0000-7001-8000-000000259702";
  let [text, count] = ["Third new.", 0];
  const revision = () => `018f0000-0000-7001-8000-00000025978${count}`;
  const read = server.routes.get(PROPOSAL_READ)!;
  const listed = [P2, revision()] as [string, string];
  server.derived.push(listed);
  server.routes.set(`GET ${P}/proposals/${P2}`, async () => {
    const answer = await (await read(undefined) as Response).json() as { proposal: Inspect };
    return jsonResponse({ ...answer, proposal: { ...answer.proposal, proposal_id: P2, revision_id: revision(), candidate_text: text,
      operation_id: operation, manuscript_block_id: THIRD,
      validation_receipt: { ...answer.proposal.validation_receipt, validation_receipt_id: receiptOf(revision()) },
      operations: [{ ...OTHER_PART, operation_id: operation, manuscript_block_id: THIRD, base_text: "Third", candidate_text: text }] } });
  });
  const own = server.candidateEdit!;
  server.candidateEdit = async (id, primitives) => {
    if (id !== operation) return own(id, primitives);
    const before = text;
    const after = primitives.reduce((now, { from, to, text: put }) => now.slice(0, from) + put + now.slice(to), before);
    return { before, after, head: revision(), revise: () => {
      [text, count] = [after, count + 1];
      listed[1] = revision();
      return { revision: revision(), back: () => {} };
    } };
  };
}
type Kind = "another part" | "another Proposal";
const SECOND_TEXT = { "another part": "Second new.", "another Proposal": "Third new." };
async function open(kind: Kind) {
  const workspace = await openWorkspace((server) => {
    Object.assign(server, { acceptEdits: true, undoEdits: true });
    server.texts[CHAPTER] = { ...server.texts[CHAPTER]!, body: "Base\nSecond\nThird", blocks: [[BLOCK, "Base"],
      [SECOND, "Second"], [THIRD, "Third"]].map(([id, text]) => ({ manuscript_block_id: id!, text: text! })) };
    suggest(server, kind === "another part" ? { ...TWO, bundle_policy: "none" } : ONE);
    if (kind === "another Proposal") otherProposal(server);
  });
  await expect.poll(texts).toEqual(["First new.", SECOND_TEXT[kind]]);
  return workspace;
}
/** The page and the Server have `expected`, also after a reload. */
async function saves(workspace: Awaited<ReturnType<typeof open>>, expected: string[]) {
  workspace.server.release(AUTHOR_EDITS);
  await expect.poll(() => [texts(), workspace.saveState()]).toEqual([expected, "saved"]);
  await workspace.reload();
  await expect.poll(texts).toEqual(expected);
}
const typeIn = async (part: number, text: string) => {
  await userEvent.click(parts()[part]!);
  await userEvent.keyboard(`{End}${text}`);
};

it.each(["another part", "another Proposal"] as const)("shows and saves the letters in %s from the time of the save of the first candidate", async (kind) => {
  const workspace = await open(kind);
  workspace.server.hold(AUTHOR_EDITS);
  await typeIn(0, "a");
  await expect.poll(() => workspace.server.isHeld(AUTHOR_EDITS)).toBe(true);
  await typeIn(1, "bc");
  expect(texts()).toEqual(["First new.a", `${SECOND_TEXT[kind]}bc`]);
  await typeIn(0, "d");
  const all = ["First new.ad", `${SECOND_TEXT[kind]}bc`];
  expect([texts(), workspace.server.editRequests.length]).toEqual([all, 0]);
  await saves(workspace, all);
});

it("keeps the letters in the second part over a reload when the save of the first one stops the editor", async () => {
  const workspace = await open("another part");
  workspace.server.hold(CHALLENGE);
  await typeIn(0, "a");
  await expect.poll(() => workspace.server.isHeld(CHALLENGE)).toBe(true);
  await typeIn(1, "bc");
  workspace.server.refuse.add(CHALLENGE);
  workspace.server.release(CHALLENGE);
  await expect.poll(workspace.footer).toBe("需要处理");
  expect(texts()).toEqual(["First new.a", "Second new.bc"]);
  await expect.poll(asksToStay).toBe(false);
  workspace.server.refuse.delete(CHALLENGE);
  await workspace.reload();
  await saves(workspace, ["First new.a", "Second new.bc"]);
});

it("takes input in a candidate whose earlier text the author kept, after a save of the other candidate", async () => {
  const workspace = await open("another part");
  workspace.server.reconfirmEdits = true;
  await typeIn(0, "a");
  await expect.poll(() => document.querySelector("[data-local-recovery-continue]")).not.toBeNull();
  workspace.server.reconfirmEdits = false;
  await userEvent.click(document.querySelector("[data-local-recovery-continue]")!);
  await expect.poll(() => [texts(), workspace.saveState()]).toEqual([["First new.", "Second new."], "saved"]);
  workspace.server.hold(AUTHOR_EDITS);
  await typeIn(1, "b");
  await expect.poll(() => workspace.server.isHeld(AUTHOR_EDITS)).toBe(true);
  await typeIn(0, "c");
  expect(texts()).toEqual(["First new.c", "Second new.b"]);
  await saves(workspace, ["First new.c", "Second new.b"]);
});
