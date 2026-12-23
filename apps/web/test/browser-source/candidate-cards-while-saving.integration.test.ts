import { beforeAll, expect, it } from "vitest";
import { userEvent } from "vitest/browser";

import proposalFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-proposal.json";
import { applyImeComposition, applyTrustedInput } from "../support/browser-command-client.ts";
import { recordPages } from "./at-click-support.ts";
import { AUTHOR_EDITS, CHALLENGE, P, PROPOSAL, UNDO, openProposals, openWorkspace, suggestBlockEdit, useArrivalWorkspace,
} from "./chapter-arrival-harness.ts";
import { acceptanceAnswer, rejectionAnswer, withdrawalAnswer } from "./decision-answer-fixture.ts";
import { BLOCK, CHAPTER, OWNER, PROJECT, jsonResponse } from "./scenario.ts";

// Issue 2561: the cards of the candidates stay while the author types in another paragraph and the page saves it. The
// author types in Third, below the cards.

useArrivalWorkspace();
// The line of the author has its real place only with the style sheet of the workspace.
beforeAll(async () => {
  const styles = Object.assign(document.createElement("link"),
    { rel: "stylesheet", href: "/src/writing-workspace.css" });
  const loaded = new Promise((resolve, reject) => { styles.onload = resolve; styles.onerror = reject; });
  document.head.append(styles);
  await loaded;
});

type Workspace = Awaited<ReturnType<typeof openWorkspace>>;
type Server = Workspace["server"];

const SECOND = "018f0000-0000-7001-8000-0000000000b2";
const THIRD = "018f0000-0000-7001-8000-0000000000b3";
const OPERATION = proposalFixture.proposal.operations[0]!;
const CANDIDATE = OPERATION.candidate_text;
const UNAVAILABLE = "候选文字暂不可用，请检查当前章节和正文。";
const NOT_SAVED = "稿件还没有保存好，这次没有执行。";
const CONDITION = "018f0000-0000-7001-8000-000000256102";
const REF: string = "proposal_recovery_conflict_ref";
const WORKSPACE = { partition: { project_scope: { owner_user_id: OWNER, project_id: PROJECT } },
  session: { base_snapshot: { chapter_id: CHAPTER } } };

const CARDS = {
  "one candidate": {},
  "two candidates": { bundle_policy: "independent", operations: [OPERATION,
    { ...OPERATION, operation_id: "018f0000-0000-7001-8000-000000256101", manuscript_block_id: SECOND }] },
  "a removal": { operations: [{ ...OPERATION, operation_kind: "removal", candidate_text: "", explanation: "Too long." }] },
  // Its card has the button 撤回.
  "a recovery conflict": { condition_refs: [CONDITION],
    source_condition: { kind: "proposal_recovery_conflict", [REF]: CONDITION } },
} satisfies Record<string, object>;

const blocksOf = (first: string) => [{ manuscript_block_id: BLOCK, text: first },
  { manuscript_block_id: SECOND, text: "Second" }, { manuscript_block_id: THIRD, text: "Third" }];
const button = (control: string) => document.querySelector<HTMLButtonElement>(`button[data-proposal-${control}]`);
const paragraph = (index: number) =>
  document.querySelectorAll<HTMLElement>("[data-manuscript-editor] > :is(p, h1)")[index]!;

async function withCards(card: keyof typeof CARDS, prepare: (server: Server) => void = () => {}) {
  const fields = structuredClone(CARDS[card]) as { operations?: { manuscript_block_id: string }[] };
  // The fixture names its own Block, which is the first paragraph here.
  if (fields.operations !== undefined) fields.operations[0]!.manuscript_block_id = BLOCK;
  const workspace = await openWorkspace((server) => {
    server.acceptEdits = true;
    server.texts[CHAPTER] = { ...server.texts[CHAPTER]!, body: "Base\nSecond\nThird", blocks: blocksOf("Base") };
    suggestBlockEdit(server, fields);
    prepare(server);
  });
  await expect.poll(() => button(card === "a recovery conflict" ? "withdraw" : "reject")).not.toBeNull();
  await applyTrustedInput({ operation: "click_block_end", block: 2 });
  return workspace;
}
/** The cards, the place of the line of the author, and the sentence of a candidate that the page does not show. */
const cards = () => ({ count: document.querySelectorAll("[data-manuscript-editor] .proposal-actions").length,
  top: Math.round(paragraph(2).getBoundingClientRect().top),
  unavailable: document.body.textContent?.includes(UNAVAILABLE) });
const typeLetter = async (workspace: Workspace, letter = "x") => {
  await userEvent.keyboard(letter);
  await expect.poll(() => paragraph(2).textContent).toContain(letter);
  await expect.poll(workspace.saveState).not.toBe("saved");
};

it.each(["one candidate", "two candidates", "a removal"] as const)(
  "keeps the card of %s and the line of the author from a letter in another paragraph until the end of a slow save",
  async (card) => {
    const workspace = await withCards(card);
    workspace.server.holdAnswer(AUTHOR_EDITS);
    const before = cards();
    const pages = recordPages(cards);
    await typeLetter(workspace);
    await expect.poll(() => workspace.server.isHeld(AUTHOR_EDITS)).toBe(true);
    expect(pages.stop()).toEqual([before]);
    expect(before).toMatchObject({ count: card === "two candidates" ? 2 : 1, unavailable: false });
    const after = recordPages(() => { const { count, unavailable } = cards(); return { count, unavailable }; });
    workspace.server.release(AUTHOR_EDITS);
    await expect.poll(workspace.saveState).toBe("saved");
    expect(after.stop()).toEqual([{ count: before.count, unavailable: false }]);
  });

it.each([
  ["Enter", () => userEvent.keyboard("{Enter}")],
  ["a composition", async () => {
    const selection = getSelection()!;
    const [node, offset] = [selection.anchorNode!, selection.anchorOffset];
    selection.setBaseAndExtent(document.querySelector("[data-manuscript-editor]")!, 0, node, offset);
    const at = selection.toString().length;
    selection.collapse(node, offset);
    for (const text of ["z", "zh"]) {
      await applyImeComposition({ text, replacementStart: at, replacementEnd: at, selectionStart: text.length,
        selectionEnd: text.length });
    }
    await applyTrustedInput({ operation: "insert_text", text: "中" });
  }],
] as [string, () => Promise<unknown>][])("keeps the card through %s in another paragraph", async (_name, input) => {
  const workspace = await withCards("one candidate");
  const pages = recordPages(() => { const { count, unavailable } = cards(); return { count, unavailable }; });
  await input();
  await expect.poll(() => workspace.server.editRequests.length).toBe(1);
  await expect.poll(workspace.saveState).toBe("saved");
  expect(pages.stop()).toEqual([{ count: 1, unavailable: false }]);
});

// Issue 2555 made this key start Author Undo from the page body.
it("keeps the card through ⌘Z on the page body during a save, and undoes the letter after the save", async () => {
  const workspace = await withCards("one candidate", (server) => { server.undoEdits = true; });
  const { server } = workspace;
  server.holdAnswer(AUTHOR_EDITS);
  const before = cards();
  const pages = recordPages(cards);
  await typeLetter(workspace);
  await expect.poll(() => server.isHeld(AUTHOR_EDITS)).toBe(true);
  (document.activeElement as HTMLElement).blur();
  await userEvent.keyboard("{Meta>}z{/Meta}");
  expect([document.activeElement, document.body.textContent?.includes("正在撤销…"), paragraph(2).textContent,
    server.requests.includes(UNDO), pages.stop()]).toEqual([document.body, true, "Thirdx", false, [before]]);
  const after = recordPages(() => { const { count, unavailable } = cards(); return { count, unavailable }; });
  server.release(AUTHOR_EDITS);
  await expect.poll(() => [paragraph(2)?.textContent, workspace.saveState()]).toEqual(["Third", "saved"]);
  await expect.poll(() => button("accept")).not.toBeNull();
  const edits = server.requests.filter((name) => name === AUTHOR_EDITS || name === UNDO);
  expect([edits, server.texts[CHAPTER]!.body, after.stop()])
    .toEqual([[AUTHOR_EDITS, UNDO], "Base\nSecond\nThird", [{ count: 1, unavailable: false }]]);
});

// A card that takes no decision has no buttons.
it("keeps the card with no buttons in 需要处理", async () => {
  const workspace = await withCards("one candidate", (server) => { server.editRefusal = "target_mismatch"; });
  const before = cards();
  await userEvent.keyboard("x");
  await expect.poll(workspace.saveState).toBe("needs_attention");
  await expect.poll(() => [button("accept"), button("reject")]).toEqual([null, null]);
  expect(cards()).toEqual(before);
});

// The candidate of a Run can come after the author typed in its paragraph, and before the save of that text.
it("shows no card beside a paragraph that has unsaved text", async () => {
  const workspace = await openWorkspace((server) => {
    server.acceptEdits = true;
    server.texts[CHAPTER] = { ...server.texts[CHAPTER]!, body: "Base\nSecond\nThird", blocks: blocksOf("Base") };
    suggestBlockEdit(server);
    server.hold(openProposals(CHAPTER));
  });
  workspace.server.holdAnswer(AUTHOR_EDITS);
  await applyTrustedInput({ operation: "click_block_end", block: 0 });
  await userEvent.keyboard("x");
  await expect.poll(() => workspace.server.isHeld(AUTHOR_EDITS)).toBe(true);
  workspace.server.release(openProposals(CHAPTER));
  await expect.poll(() => cards()).toMatchObject({ count: 0, unavailable: true });
  workspace.server.release(AUTHOR_EDITS);
  await expect.poll(() => cards()).toMatchObject({ count: 1, unavailable: false });
});

const DECISIONS = [["accept", "acceptances"], ["reject", "rejections"], ["withdraw", "withdrawals"]] as const;
type Command = { path: string; head: string; server: string };

/** Answers each decision as the Server does when the command names the Chapter Head of the Server. */
function answers(server: Server, commands: Command[]) {
  for (const [, path] of DECISIONS) {
    server.routes.set(`POST ${P}/proposals/${PROPOSAL}/${path}`, async (init) => {
      const body = String(init?.body);
      const input = Object.values(JSON.parse(body) as Record<string, unknown>).find((value) =>
        typeof value === "object") as { expected_authoritative_revision_id?: string; expected_target_revisions?: string[] };
      commands.push({ path, server: server.texts[CHAPTER]!.revision,
        head: input.expected_authoritative_revision_id ?? input.expected_target_revisions![0]! });
      const key = new Headers(init?.headers).get("idempotency-key") ?? "";
      if (path === "rejections") {
        Reflect.deleteProperty(server.lists, CHAPTER);
        return jsonResponse(await rejectionAnswer(body, key, WORKSPACE, PROPOSAL));
      }
      if (path === "withdrawals") {
        Reflect.deleteProperty(server.lists, CHAPTER);
        return jsonResponse(await withdrawalAnswer(body, key, WORKSPACE,
          { ...proposalFixture.proposal, proposal_id: PROPOSAL }, "valid"));
      }
      Reflect.deleteProperty(server.lists, CHAPTER);
      // The Acceptance moves the Chapter to a new Revision and a new Snapshot.
      server.editElsewhere(CHAPTER);
      const blocks = blocksOf(CANDIDATE).map((block) => block.manuscript_block_id === THIRD
        ? { ...block, text: "Thirdx" } : block);
      server.texts[CHAPTER] = { ...server.texts[CHAPTER]!, blocks, body: blocks.map(({ text }) => text).join("\n") };
      return jsonResponse(await acceptanceAnswer(body, key, WORKSPACE, PROPOSAL, { kind: "applied",
        authoritative_commit_id: "018f0000-0000-7001-8000-000000256103",
        authoritative_revision: { revision_id: server.texts[CHAPTER]!.revision, body: server.texts[CHAPTER]!.body,
          blocks: blocks.map((block) => ({ ...block, block_kind: "paragraph" })) } as { revision_id: string } }));
    });
  }
}

it.each(DECISIONS)("names the Chapter Head after the save in the command of a click on %s during the save", async (
  control, path) => {
  const commands: Command[] = [];
  const workspace = await withCards(control === "withdraw" ? "a recovery conflict" : "one candidate",
    (server) => { answers(server, commands); });
  const atClick = workspace.server.texts[CHAPTER]!.revision;
  workspace.server.holdAnswer(AUTHOR_EDITS);
  await typeLetter(workspace);
  await userEvent.click(button(control)!);
  await expect.poll(() => workspace.server.isHeld(AUTHOR_EDITS)).toBe(true);
  expect(commands).toEqual([]);
  workspace.server.release(AUTHOR_EDITS);
  await expect.poll(() => commands.length).toBe(1);
  expect(commands).toEqual([{ path, head: commands[0]!.server, server: commands[0]!.server }]);
  expect(commands[0]!.head).not.toBe(atClick);
  await expect.poll(() => [button(control), paragraph(2).textContent]).toEqual([null, "Thirdx"]);
});

it("shows the accepted text from the click on 接受 through the save and the answer", async () => {
  const commands: Command[] = [];
  const workspace = await withCards("one candidate", (server) => { answers(server, commands); });
  workspace.server.holdAnswer(AUTHOR_EDITS);
  await typeLetter(workspace);
  // The saved text of a held Block stays in the document and is hidden.
  const first = () => [...paragraph(0)?.childNodes ?? []].filter((node) => !(node instanceof HTMLElement
    && node.classList.contains("held-block-hidden"))).map((node) => node.textContent).join("");
  const pages = recordPages(first);
  await userEvent.click(button("accept")!);
  await expect.poll(first).toBe(CANDIDATE);
  await expect.poll(() => workspace.server.isHeld(AUTHOR_EDITS)).toBe(true);
  workspace.server.release(AUTHOR_EDITS);
  await expect.poll(() => commands.length).toBe(1);
  await expect.poll(() => [paragraph(0).textContent, workspace.saveState()]).toEqual([CANDIDATE, "saved"]);
  expect(pages.stop()).toEqual(["Base", CANDIDATE]);
});

it.each(DECISIONS)("sends no command for a click on %s when the text of the Chapter cannot be saved", async (
  control) => {
  const commands: Command[] = [];
  const workspace = await withCards(control === "withdraw" ? "a recovery conflict" : "one candidate",
    (server) => { answers(server, commands); server.refuse.add(AUTHOR_EDITS); });
  await typeLetter(workspace);
  await userEvent.click(button(control)!);
  await expect.poll(() => document.querySelector(`[data-proposal-decision="${PROPOSAL}"]`)?.textContent)
    .toContain(NOT_SAVED);
  await expect.poll(() => button(control)?.disabled).toBe(false);
  expect([commands, paragraph(0).textContent, paragraph(2).textContent]).toEqual([[], "Base", "Thirdx"]);
});

// The text of the Chapter is saved, and the candidate is not: the sentence names the candidate.
it("names the candidate text when only its save fails after the save of the Chapter", async () => {
  const commands: Command[] = [];
  const workspace = await withCards("one candidate", (server) => { answers(server, commands); });
  workspace.server.holdAnswer(AUTHOR_EDITS);
  await typeLetter(workspace);
  await expect.poll(() => workspace.server.isHeld(AUTHOR_EDITS)).toBe(true);
  const candidate = document.querySelector<HTMLElement>(".block-proposal-text")!;
  await userEvent.click(candidate);
  await userEvent.keyboard("c");
  await expect.poll(() => candidate.textContent).toHaveLength(CANDIDATE.length + 1);
  const sentences = recordPages(() =>
    document.querySelector(`[data-proposal-decision="${PROPOSAL}"]`)?.textContent ?? "");
  await userEvent.click(button("accept")!);
  await expect.poll(() => cards().count).toBe(0);
  workspace.server.refuse.add(AUTHOR_EDITS);
  workspace.server.release(AUTHOR_EDITS);
  await expect.poll(() => button("accept")).not.toBeNull();
  // The page then opens the Project again, and the sentence goes with the earlier page.
  expect(sentences.stop().filter((text) => text.includes("请先保存候选文字。") || text.includes(NOT_SAVED)))
    .toEqual(["请先保存候选文字。"]);
  expect(commands).toEqual([]);
});

const candidate = () => document.querySelector<HTMLElement>(".block-proposal-text")!;
/** The text of the manuscript before the caret, for the place of a composition. */
function offsetOfCaret() {
  const selection = getSelection()!;
  const [node, offset] = [selection.anchorNode!, selection.anchorOffset];
  selection.setBaseAndExtent(document.querySelector("[data-manuscript-editor]")!, 0, node, offset);
  const at = selection.toString().length;
  selection.collapse(node, offset);
  return at;
}
const INPUTS: Record<string, { text: string; type: () => Promise<unknown> }> = {
  "two letters": { text: "QQ", type: () => userEvent.keyboard("QQ") },
  "a composition": { text: "中", type: async () => {
    const at = offsetOfCaret();
    await applyImeComposition({ text: "zhong", replacementStart: at, replacementEnd: at, selectionStart: 5,
      selectionEnd: 5 });
    await applyTrustedInput({ operation: "insert_text", text: "中" });
  } },
  "a paste": { text: "PASTE", type: async () => {
    const clipboardData = new DataTransfer();
    clipboardData.setData("text/plain", "PASTE");
    candidate().dispatchEvent(new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }));
  } },
};
/** Types in Third, then puts an input in the candidate. Gives the candidate text that the page then shows. */
async function inBoth(workspace: Workspace, input: string, sent: boolean) {
  await typeLetter(workspace);
  if (sent) await expect.poll(() => workspace.server.editRequests.length > 0 || workspace.server.editKeys.size > 0).toBe(true);
  await userEvent.click(candidate());
  await INPUTS[input]!.type();
  await expect.poll(() => candidate().textContent).toContain(INPUTS[input]!.text);
  return candidate().textContent;
}
/** The target, the Chapter Head, and the Proposal heads of each Author Edit. */
const sentEdits = (server: Server) => server.editRequests.map((edit) => ({
  to: edit.proposal_target == null ? "text" : "candidate", head: edit.expected_authoritative_revision_id,
  proposals: edit.expected_proposal_head_revision_ids }));

it.each([
  ["two letters", true], ["a composition", true], ["a paste", true], ["a composition", false], ["a paste", false],
] as const)("keeps %s in the candidate during the save of the text, and sends it on the saved Chapter (sent: %s)", async (
  input, sent) => {
  const workspace = await withCards("one candidate");
  const { server } = workspace;
  const revisions = [server.texts[CHAPTER]!.revision, server.proposal!.revision_id];
  server.holdAnswer(AUTHOR_EDITS);
  const shown = await inBoth(workspace, input, sent);
  await expect.poll(() => server.isHeld(AUTHOR_EDITS)).toBe(true);
  expect(sentEdits(server)).toEqual([{ to: "text", head: revisions[0], proposals: [] }]);
  server.release(AUTHOR_EDITS);
  await expect.poll(workspace.saveState).toBe("saved");
  expect(sentEdits(server).slice(1)).toEqual([
    { to: "candidate", head: server.texts[CHAPTER]!.revision, proposals: [revisions[1]] }]);
  expect(server.texts[CHAPTER]!.revision).not.toBe(revisions[0]);
  expect([server.proposal!.candidate_text, candidate().textContent, server.texts[CHAPTER]!.body])
    .toEqual([shown, shown, "Base\nSecond\nThirdx"]);
});

it("keeps the input in the candidate with no network, and sends it after the text at the next open", async () => {
  const workspace = await withCards("one candidate");
  const { server } = workspace;
  server.refuse.add(CHALLENGE);
  const shown = await inBoth(workspace, "a paste", false);
  await expect.poll(workspace.saveState).toBe("needs_attention");
  expect([server.editRequests, candidate().textContent]).toEqual([[], shown]);
  server.refuse.delete(CHALLENGE);
  await workspace.reload();
  await expect.poll(workspace.saveState).toBe("saved");
  expect(sentEdits(server).map(({ to }) => to)).toEqual(["text", "candidate"]);
  expect([server.proposal!.candidate_text, server.texts[CHAPTER]!.body]).toEqual([shown, "Base\nSecond\nThirdx"]);
});

it("sends the input in the candidate after the outcome of a save of the text whose answer was lost", async () => {
  const workspace = await withCards("one candidate", (server) => { server.lostEdits = 1; });
  const { server } = workspace;
  server.holdAnswer(AUTHOR_EDITS);
  const shown = await inBoth(workspace, "two letters", true);
  server.release(AUTHOR_EDITS);
  await expect.poll(workspace.saveState).toBe("saved");
  expect(sentEdits(server)).toMatchObject([{ to: "text" }, { to: "candidate", head: server.texts[CHAPTER]!.revision }]);
  expect([server.proposal!.candidate_text, server.texts[CHAPTER]!.body]).toEqual([shown, "Base\nSecond\nThirdx"]);
});

// The group of the text ended other than applied, so the client sends no input that follows it.
it.each([
  ["refuses it", (server: Server) => { server.editRefusal = "target_mismatch"; }],
  ["never got it", (server: Server) => { server.refuse.add(AUTHOR_EDITS); server.outcomes = "rejected"; }],
  ["needs a reconfirmation", (server: Server) => { server.reconfirmEdits = true; }],
] as [string, (server: Server) => void][])(
  "keeps the input in the candidate on the page and after a reload when the Server %s", async (_end, fail) => {
    const workspace = await withCards("one candidate", fail);
    const { server } = workspace;
    server.hold(AUTHOR_EDITS);
    const shown = await inBoth(workspace, "two letters", false);
    await expect.poll(() => server.isHeld(AUTHOR_EDITS)).toBe(true);
    server.release(AUTHOR_EDITS);
    await expect.poll(workspace.saveState).toBe("needs_attention");
    expect([candidate().textContent, paragraph(2).textContent]).toEqual([shown, "Thirdx"]);
    await workspace.reload();
    await expect.poll(() => document.querySelector(".block-proposal-text")?.textContent).toBe(shown);
    expect([workspace.saveState(), paragraph(2).textContent, sentEdits(server).filter(({ to }) => to === "candidate")])
      .toEqual(["needs_attention", "Thirdx", []]);
  });
