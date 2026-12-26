import { beforeAll, expect, it } from "vitest";
import { userEvent } from "vitest/browser";

import proposalFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-proposal.json";
import { applyImeComposition, applyTrustedInput } from "../support/browser-command-client.ts";
import "../support/short-poll.ts";
import { recordPages } from "./at-click-support.ts";
import { AUTHOR_EDITS, P, PROPOSAL, SESSION_READ, UNDO, openProposals, openWorkspace, suggestBlockEdit, useArrivalWorkspace,
} from "./chapter-arrival-harness.ts";
import { acceptanceAnswer, rejectionAnswer, withdrawalAnswer } from "./decision-answer-fixture.ts";
import { frames } from "./frames.ts";
import { holdJournalStore } from "./local-edit-journal-append-fixture.ts";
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
const NOT_CHANGED = "稿件还没有保存好，这次没有修改。";
/** The note of a card whose paragraph changed. A save of another paragraph gives none (issue 2565). */
const EARLIER_BASE = "[data-proposal-earlier-base]";
const CONDITION = "018f0000-0000-7001-8000-000000256102";
const REF: string = "proposal_recovery_conflict_ref";
const WORKSPACE = { partition: { project_scope: { owner_user_id: OWNER, project_id: PROJECT } },
  session: { base_snapshot: { chapter_id: CHAPTER } } };

const PARTS = [OPERATION, { ...OPERATION, operation_id: "018f0000-0000-7001-8000-000000256101",
  manuscript_block_id: SECOND, base_text: "Second" }];
const CARDS = {
  "one candidate": {},
  "two candidates": { bundle_policy: "independent", operations: PARTS },
  "an atomic Proposal": { bundle_policy: "atomic", operations: PARTS },
  // The Block of the second part is not in the Chapter, so that part has only a button 拒绝 with no card.
  "a part with no paragraph": { bundle_policy: "independent", operations: [OPERATION,
    { ...PARTS[1], manuscript_block_id: "018f0000-0000-7001-8000-000000256104" }] },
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

/** The fields of the Proposal of `card`. The fixture names its own Block, which is the first paragraph here. */
function fieldsOf(card: keyof typeof CARDS) {
  const fields = structuredClone(CARDS[card]) as { operations?: { manuscript_block_id: string }[] };
  if (fields.operations !== undefined) fields.operations[0]!.manuscript_block_id = BLOCK;
  return fields;
}
async function withCards(card: keyof typeof CARDS, prepare: (server: Server) => void = () => {}) {
  const workspace = await openWorkspace((server) => {
    server.acceptEdits = true;
    server.texts[CHAPTER] = { ...server.texts[CHAPTER]!, body: "Base\nSecond\nThird", blocks: blocksOf("Base") };
    suggestBlockEdit(server, fieldsOf(card));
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
/** The buttons of the cards and of the status line, in order. */
const buttons = () => [...document.querySelectorAll("button:not([data-local-recovery] button)")].map(({ textContent }) => textContent ?? "")
  .filter((text) => ["接受", "拒绝", "撤回", "复制"].some((word) => text.includes(word)));
const sent = ({ server }: Workspace, name: string) => server.requests.filter((item) => item === name).length;
const typeLetter = async (workspace: Workspace, letter = "x") => {
  await userEvent.keyboard(letter);
  await expect.poll(() => paragraph(2).textContent).toContain(letter);
  await expect.poll(workspace.saveState).not.toBe("saved");
};

it.each(["one candidate", "two candidates", "an atomic Proposal", "a part with no paragraph", "a removal"] as const)(
  "keeps the card of %s and the line of the author from a letter in another paragraph through a slow save", async (card) => {
    const workspace = await withCards(card);
    workspace.server.holdAnswer(AUTHOR_EDITS);
    const before = cards();
    const pages = recordPages(() => ({ ...cards(), note: document.querySelector(EARLIER_BASE) !== null }));
    await typeLetter(workspace);
    await expect.poll(() => workspace.server.isHeld(AUTHOR_EDITS)).toBe(true);
    workspace.server.release(AUTHOR_EDITS);
    await expect.poll(workspace.saveState).toBe("saved");
    await frames(5);
    const shown = pages.stop();
    expect(before).toMatchObject({ count: ["two candidates", "an atomic Proposal"].includes(card) ? 2 : 1 });
    expect(shown).toEqual([{ ...before, note: false }]);
  });

it("shows the note only on the card whose paragraph has another text than in the base", async () => {
  const workspace = await withCards("two candidates", (server) => {
    const blocks = blocksOf("Base");
    server.texts[CHAPTER] = { ...server.texts[CHAPTER]!, blocks: [blocks[0]!, { ...blocks[1]!, text: "Second now" }, blocks[2]!],
      body: "Base\nSecond now\nThird" };
  });
  await typeLetter(workspace);
  await expect.poll(workspace.saveState).toBe("saved");
  await expect.poll(() => [...document.querySelectorAll(EARLIER_BASE)]
    .map((note) => note.closest("[data-proposal-operation-id]")?.getAttribute("data-proposal-operation-id")))
    .toEqual([PARTS[1]!.operation_id]);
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

// Issue 2555 made this key work from the page body, and issue 2577 shows the undo of the letter at the key.
it("keeps the card through ⌘Z on the page body during a save, and saves the undo of the letter after the save", async () => {
  const workspace = await withCards("one candidate");
  const { server } = workspace;
  server.holdAnswer(AUTHOR_EDITS);
  const before = cards();
  const pages = recordPages(cards);
  await typeLetter(workspace);
  await expect.poll(() => server.isHeld(AUTHOR_EDITS)).toBe(true);
  (document.activeElement as HTMLElement).blur();
  await userEvent.keyboard("{Meta>}z{/Meta}");
  expect([document.activeElement === workspace.editor(), document.body.textContent?.includes("正在撤销…"),
    paragraph(2).textContent, server.editRequests.length, pages.stop()]).toEqual([true, false, "Third", 1, [before]]);
  const after = recordPages(() => { const { count, unavailable } = cards(); return { count, unavailable }; });
  server.release(AUTHOR_EDITS);
  await expect.poll(() => [paragraph(2)?.textContent, workspace.saveState()]).toEqual(["Third", "saved"]);
  await expect.poll(() => button("accept")).not.toBeNull();
  const edits = server.requests.filter((name) => name === AUTHOR_EDITS || name === UNDO);
  expect([edits, server.texts[CHAPTER]!.body, after.stop()])
    .toEqual([[AUTHOR_EDITS, AUTHOR_EDITS], "Base\nSecond\nThird", [{ count: 1, unavailable: false }]]);
});

// The candidate of a Run can come after the author typed in its paragraph, and before the save of that text.
it.each([
  ["one candidate", 0, 1], ["an atomic Proposal", 1, 2], ["two candidates", 1, 2],
] as const)("shows no card of %s while the paragraph %i of one part has unsaved text", async (card, typedIn, count) => {
  const workspace = await openWorkspace((server) => {
    server.acceptEdits = true;
    server.texts[CHAPTER] = { ...server.texts[CHAPTER]!, body: "Base\nSecond\nThird", blocks: blocksOf("Base") };
    suggestBlockEdit(server, fieldsOf(card));
    server.hold(openProposals(CHAPTER));
  });
  workspace.server.holdAnswer(AUTHOR_EDITS);
  await applyTrustedInput({ operation: "click_block_end", block: typedIn });
  await userEvent.keyboard("x");
  await expect.poll(() => workspace.server.isHeld(AUTHOR_EDITS)).toBe(true);
  workspace.server.release(openProposals(CHAPTER));
  await expect.poll(() => cards()).toMatchObject({ count: 0, unavailable: true });
  expect(buttons()).toEqual([]);
  workspace.server.release(AUTHOR_EDITS);
  await expect.poll(() => cards()).toMatchObject({ count, unavailable: false });
});

it("shows the 拒绝 of a part with no paragraph only while the whole Chapter is saved", async () => {
  const workspace = await withCards("a part with no paragraph");
  await expect.poll(buttons).toEqual(["接受", "拒绝", "拒绝"]);
  workspace.server.holdAnswer(AUTHOR_EDITS);
  await typeLetter(workspace);
  await expect.poll(() => workspace.server.isHeld(AUTHOR_EDITS)).toBe(true);
  expect(buttons()).toEqual(["接受", "拒绝"]);
  workspace.server.release(AUTHOR_EDITS);
  await expect.poll(buttons).toEqual(["接受", "拒绝", "拒绝"]);
});

const LATER = { revision_id: "018f0000-0000-7001-8000-000000256105", candidate_text: "Later text.",
  operations: [{ ...OPERATION, manuscript_block_id: BLOCK, candidate_text: "Later text." }] };
it("shows the later candidate of a Run that came during the save, with the card on the page all the time", async () => {
  const workspace = await withCards("one candidate");
  const { server } = workspace;
  server.holdAnswer(AUTHOR_EDITS);
  await typeLetter(workspace);
  await expect.poll(() => server.isHeld(AUTHOR_EDITS)).toBe(true);
  const pages = recordPages(() => [cards().count, document.querySelector(".block-proposal-text")?.textContent]);
  suggestBlockEdit(server, LATER);
  server.lists[CHAPTER] = LATER.revision_id;
  server.release(AUTHOR_EDITS);
  await expect.poll(() => document.querySelector(".block-proposal-text")?.textContent).toBe("Later text.");
  expect(pages.stop()).toEqual([[1, CANDIDATE], [1, "Later text."]]);
});

const DECISIONS = [["accept", "acceptances"], ["reject", "rejections"], ["withdraw", "withdrawals"]] as const;
type Command = { path: string; head: string; server: string; parts: number };

/** Applies each decision, and gives the Chapter Head that its command names and the one of the fake Server. */
function answers(server: Server, commands: Command[], card: keyof typeof CARDS = "one candidate") {
  for (const [, path] of DECISIONS) {
    server.routes.set(`POST ${P}/proposals/${PROPOSAL}/${path}`, async (init) => {
      const body = String(init?.body);
      const input = Object.values(JSON.parse(body) as Record<string, unknown>).find((value) =>
        typeof value === "object") as { expected_authoritative_revision_id?: string; expected_target_revisions?: string[];
        selected_operation_ids?: string[]; selected_pending_operation_ids?: string[] };
      commands.push({ path, server: server.texts[CHAPTER]!.revision,
        head: input.expected_authoritative_revision_id ?? input.expected_target_revisions![0]!,
        parts: (input.selected_operation_ids ?? input.selected_pending_operation_ids ?? []).length });
      const key = new Headers(init?.headers).get("idempotency-key") ?? "";
      Reflect.deleteProperty(server.lists, CHAPTER);
      if (path === "rejections") return jsonResponse(await rejectionAnswer(body, key, WORKSPACE, PROPOSAL));
      if (path === "withdrawals") {
        return jsonResponse(await withdrawalAnswer(body, key, WORKSPACE,
          { ...proposalFixture.proposal, proposal_id: PROPOSAL }, "valid"));
      }
      // The Acceptance moves the Chapter to a new Revision and a new Snapshot.
      server.editElsewhere(CHAPTER);
      const changed = card === "an atomic Proposal" ? [BLOCK, SECOND] : [BLOCK];
      const blocks = server.texts[CHAPTER]!.blocks!
        .filter((block) => card !== "a removal" || block.manuscript_block_id !== BLOCK)
        .map((block) => changed.includes(block.manuscript_block_id) ? { ...block, text: CANDIDATE } : block);
      server.texts[CHAPTER] = { ...server.texts[CHAPTER]!, blocks, body: blocks.map(({ text }) => text).join("\n") };
      const state = await server.sessionState();
      const { project_activity_position: position } = state.base_snapshot;
      return jsonResponse({ ...await acceptanceAnswer(body, key, WORKSPACE, PROPOSAL, { kind: "applied",
        ...{ project_activity_position: position, author_action_sequence: position },
        authoritative_commit_id: "018f0000-0000-7001-8000-000000256103",
        authoritative_revision: { revision_id: server.texts[CHAPTER]!.revision, body: server.texts[CHAPTER]!.body,
          blocks: blocks.map((block) => ({ ...block, block_kind: "paragraph" })) } as { revision_id: string } }),
      editor_session_state: state });
    });
  }
}

it.each([
  ...DECISIONS.map(([control, path]) => [control, control === "withdraw" ? "a recovery conflict" : "one candidate", path] as const),
  ["accept", "an atomic Proposal", "acceptances"], ["reject", "an atomic Proposal", "rejections"],
  ["accept", "a removal", "acceptances"], ["reject", "a removal", "rejections"],
] as const)("names the Chapter Head after the save in the command of a click on %s of %s during the save", async (
  control, card, path) => {
  const commands: Command[] = [];
  const workspace = await withCards(card, (server) => { answers(server, commands, card); });
  const { server } = workspace;
  const atClick = server.texts[CHAPTER]!.revision;
  server.holdAnswer(AUTHOR_EDITS);
  await typeLetter(workspace);
  await userEvent.click(button(control)!);
  await expect.poll(() => server.isHeld(AUTHOR_EDITS)).toBe(true);
  expect(commands).toEqual([]);
  server.release(AUTHOR_EDITS);
  await expect.poll(() => server.answered.includes(`POST ${P}/proposals/${PROPOSAL}/${path}`)).toBe(true);
  expect(commands).toEqual([{ path, head: commands[0]!.server, server: commands[0]!.server,
    parts: control === "withdraw" ? 0 : card === "an atomic Proposal" ? 2 : 1 }]);
  expect(commands[0]!.head).not.toBe(atClick);
  // The page after the end of the decision: the decided text of the fake Server, no card, and an editor for input.
  await expect.poll(() => [workspace.shown().editable, workspace.saveState(), document.querySelectorAll(".proposal-actions").length,
    workspace.shown().body]).toEqual([true, "saved", 0, server.texts[CHAPTER]!.body]);
  expect(server.texts[CHAPTER]!.body).toContain("Thirdx");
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
  const reads = sent(workspace, SESSION_READ);
  await userEvent.click(button("accept")!);
  await expect.poll(first).toBe(CANDIDATE);
  await expect.poll(() => workspace.server.isHeld(AUTHOR_EDITS)).toBe(true);
  workspace.server.release(AUTHOR_EDITS);
  await expect.poll(() => commands.length).toBe(1);
  await expect.poll(() => [paragraph(0).textContent, workspace.saveState()]).toEqual([CANDIDATE, "saved"]);
  await expect.poll(() => workspace.shown().editable).toBe(true);
  expect(pages.stop()).toEqual(["Base", CANDIDATE]);
  // The page took the state of the answer, and read no Editor Session.
  expect(sent(workspace, SESSION_READ)).toBe(reads);
});

const status = () => document.querySelector(`[data-proposal-decision="${PROPOSAL}"]`)?.textContent ?? "";
const cardOf = (control: string) => control === "withdraw" ? "a recovery conflict" as const : "one candidate" as const;

// After `x` and Backspace the text of the page is the saved one again, but the Server can have the `x`.
it.each((["accept", "reject"] as const).flatMap((control) => [[control, "x"], [control, "x{Backspace}"]] as const))(
  "sends no command for a click on %s after %s when the text of the Chapter cannot be saved", async (control, keys) => {
    const commands: Command[] = [];
    const workspace = await withCards("one candidate",
      (server) => { answers(server, commands); server.refuse.add(AUTHOR_EDITS); });
    await userEvent.keyboard(keys);
    await expect.poll(workspace.saveState).toBe("saving");
    await userEvent.click(button(control)!);
    await expect.poll(status).toContain(NOT_SAVED);
    await expect.poll(() => button(control)?.disabled).toBe(false);
    expect([commands, paragraph(0).textContent, paragraph(2).textContent])
      .toEqual([[], "Base", keys === "x" ? "Thirdx" : "Third"]);
  });

// The failed save makes the editor read-only, so its card has no decision button. After a reload the buttons are there.
// 撤回 is a way out of 需要处理, so it goes; the Server checks the Chapter Head that it names.
it.each([["accept", "no"], ["reject", "no"], ["withdraw", "a"]] as const)(
  "keeps the card in 需要处理, and a click on %s after a reload sends %s command", async (control, sends) => {
  const commands: Command[] = [];
  const workspace = await withCards(cardOf(control),
    (server) => { answers(server, commands); server.reconfirmEdits = true; });
  const before = cards();
  await userEvent.keyboard("x");
  await expect.poll(workspace.saveState).toBe("needs_attention");
  await expect.poll(buttons).toEqual(control === "withdraw" ? ["复制"] : []);
  expect(cards()).toEqual(before);
  await workspace.reload();
  await expect.poll(() => button(control)).not.toBeNull();
  expect([workspace.saveState(), paragraph(2).textContent]).toEqual(["needs_attention", "Thirdx"]);
  await userEvent.click(button(control)!);
  if (sends === "a") {
    await expect.poll(() => [commands.length, cards().count]).toEqual([1, 0]);
    expect([commands[0]!.path, commands[0]!.head]).toEqual(["withdrawals", commands[0]!.server]);
  } else {
    await expect.poll(status).toContain(NOT_SAVED);
    await expect.poll(() => button(control)?.disabled).toBe(false);
    expect([commands, cards().count]).toEqual([[], 1]);
  }
  expect([workspace.saveState(), paragraph(2).textContent]).toEqual(["needs_attention", "Thirdx"]);
});

const candidate = () => document.querySelector<HTMLElement>(".block-proposal-text")!;
it.each(["accept", "reject"] as const)("names the candidate text for a click on %s when only its save fails", async (control) => {
  const commands: Command[] = [];
  const workspace = await withCards("one candidate",
    (server) => { answers(server, commands); server.refuse.add(AUTHOR_EDITS); });
  await userEvent.click(candidate());
  await userEvent.keyboard("c");
  await expect.poll(() => candidate().textContent).toHaveLength(CANDIDATE.length + 1);
  const sentences = recordPages(status);
  await userEvent.click(button(control)!);
  await expect.poll(() => sent(workspace, AUTHOR_EDITS)).toBe(1);
  await expect.poll(() => button(control)).not.toBeNull();
  // The page then opens the Project again, and the sentence goes with the earlier page.
  expect(sentences.stop().filter((text) => text.includes("请先保存候选文字。") || text.includes(NOT_SAVED)))
    .toEqual(["请先保存候选文字。"]);
  expect(commands).toEqual([]);
});

it.each(DECISIONS)("starts no %s while an Author Undo waits for the save, and one after its end", async (control, path) => {
  const commands: Command[] = [];
  const workspace = await withCards(cardOf(control), (server) => { answers(server, commands); server.undoEdits = true; });
  const { server } = workspace;
  // After a reload the page has no step for the first letter, and a letter and its deletion have none (#2577).
  await userEvent.keyboard("x");
  await expect.poll(() => [server.texts[CHAPTER]!.body, workspace.saveState()]).toEqual(["Base\nSecond\nThirdx", "saved"]);
  await workspace.reload();
  await expect.poll(() => button(control)).not.toBeNull();
  server.holdAnswer(AUTHOR_EDITS);
  await applyTrustedInput({ operation: "click_block_end", block: 2 });
  await typeLetter(workspace, "y");
  await expect.poll(() => server.isHeld(AUTHOR_EDITS)).toBe(true);
  await userEvent.keyboard("{Backspace}");
  await userEvent.keyboard("{Meta>}z{/Meta}");
  await expect.poll(() => document.body.textContent).toContain("正在撤销…");
  // The buttons of a card wait during an Author Undo that goes through the Server, as during a decision (#2604).
  await expect.poll(() => button(control)?.disabled).toBe(true);
  server.release(AUTHOR_EDITS);
  await expect.poll(() => [paragraph(2)?.textContent, workspace.saveState(), sent(workspace, UNDO)])
    .toEqual(["Third", "saved", 1]);
  await expect.poll(() => document.body.textContent).not.toContain("正在撤销…");
  await expect.poll(() => button(control)?.disabled).toBe(false);
  expect(commands).toEqual([]);
  // The answer of an Acceptance moves the Chapter Head.
  const head = server.texts[CHAPTER]!.revision;
  await userEvent.click(button(control)!);
  await expect.poll(() => commands).toMatchObject([{ path, head }]);
});

/** The text of the manuscript before the caret, for the place of a composition. */
function offsetOfCaret() {
  const selection = getSelection()!;
  const [node, offset] = [selection.anchorNode!, selection.anchorOffset];
  selection.setBaseAndExtent(document.querySelector("[data-manuscript-editor]")!, 0, node, offset);
  const at = selection.toString().length;
  selection.collapse(node, offset);
  return at;
}
const INPUTS: Record<string, () => Promise<unknown>> = {
  "two letters": () => userEvent.keyboard("QQ"),
  "Backspace": () => userEvent.keyboard("{Backspace}"),
  "a composition": async () => {
    const at = offsetOfCaret();
    await applyImeComposition({ text: "zhong", replacementStart: at, replacementEnd: at, selectionStart: 5,
      selectionEnd: 5 });
    await applyTrustedInput({ operation: "insert_text", text: "中" });
  },
  "a paste": async () => {
    const clipboardData = new DataTransfer();
    clipboardData.setData("text/plain", "PASTE");
    candidate().dispatchEvent(new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }));
  },
};
const reason = () => document.querySelector("[data-proposal-input-refused]")?.textContent;
it.each(Object.keys(INPUTS).flatMap((input) => [[input, "before"], [input, "after"]] as const))(
  "refuses %s in the candidate with a sentence %s the text of the Chapter went out, and takes input after the save",
  async (input, order) => {
    const workspace = await withCards("one candidate");
    const { server } = workspace;
    // With no idle timer, the text of the Chapter does not go out.
    if (order === "before") workspace.stopIdle();
    server.holdAnswer(AUTHOR_EDITS);
    await typeLetter(workspace);
    if (order === "after") await expect.poll(() => server.isHeld(AUTHOR_EDITS)).toBe(true);
    await userEvent.click(candidate());
    const top = cards().top;
    await INPUTS[input]!();
    await expect.poll(reason).toBe(NOT_CHANGED);
    expect([candidate().textContent, paragraph(2).textContent, cards().top, sent(workspace, AUTHOR_EDITS),
      document.querySelector(".editor-announcement")?.textContent])
      .toEqual([CANDIDATE, "Thirdx", top, order === "after" ? 1 : 0, NOT_CHANGED]);
    if (order === "before") {
      expect(workspace.runIdle()).toBe(true);
      await expect.poll(() => server.isHeld(AUTHOR_EDITS)).toBe(true);
    }
    server.release(AUTHOR_EDITS);
    await expect.poll(workspace.saveState).toBe("saved");
    expect([server.texts[CHAPTER]!.body, server.editRequests.length, reason()]).toEqual(["Base\nSecond\nThirdx", 1,
      NOT_CHANGED]);
    // The next input is taken, and the sentence goes. The network holds its save.
    server.hold(AUTHOR_EDITS);
    await userEvent.click(candidate());
    await userEvent.keyboard("c");
    await expect.poll(() => [candidate().textContent.length, reason()]).toEqual([CANDIDATE.length + 1, undefined]);
  });

/** The Journal of the page, and the target of each input in it, in the order of the input. */
async function journalOfPage() {
  const name = (await indexedDB.databases()).map((item) => item.name!).find((item) => item.includes(PROJECT))!;
  const targets = async () => {
    const database = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(name);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    try {
      const request = database.transaction("intents").objectStore("intents").getAll();
      const records = await new Promise<{ local_intent_sequence: number; proposal_target?: object }[]>((resolve) => {
        request.onsuccess = () => resolve(request.result);
      });
      return records.sort((left, right) => left.local_intent_sequence - right.local_intent_sequence)
        .map((record) => record.proposal_target === undefined ? "Chapter" : "candidate");
    } finally {
      database.close();
    }
  };
  return { name, targets };
}
// The group of the candidate is open until the text of the Chapter is in the Journal, and the hold keeps it out.
it("refuses input in a candidate again after text of the Chapter that is not in the Journal", async () => {
  const workspace = await withCards("one candidate");
  workspace.server.hold(AUTHOR_EDITS);
  await userEvent.click(candidate());
  await userEvent.keyboard("c");
  const journal = await journalOfPage();
  await expect.poll(journal.targets).toEqual(["candidate"]);
  const text = candidate().textContent;
  const hold = await holdJournalStore(journal.name, "intents");
  try {
    await applyTrustedInput({ operation: "click_block_end", block: 2 });
    await userEvent.keyboard("x");
    await expect.poll(() => paragraph(2).textContent).toBe("Thirdx");
    await userEvent.click(candidate());
    await userEvent.keyboard("Q");
    await expect.poll(reason).toBe(NOT_CHANGED);
  } finally {
    await hold.release();
  }
  await expect.poll(journal.targets).toEqual(["candidate", "Chapter"]);
  expect([candidate().textContent, paragraph(2).textContent]).toEqual([text, "Thirdx"]);
});

it("shows the reason of the latest refused input on the card", async () => {
  const workspace = await withCards("one candidate");
  workspace.server.holdAnswer(AUTHOR_EDITS);
  await typeLetter(workspace);
  await userEvent.click(candidate());
  await userEvent.keyboard("Q");
  await expect.poll(reason).toBe(NOT_CHANGED);
  await applyTrustedInput({ operation: "click_block_end", block: 0 });
  await userEvent.keyboard("Q");
  await expect.poll(reason).toBe("请先接受或拒绝。");
  await expect.poll(() => workspace.server.isHeld(AUTHOR_EDITS)).toBe(true);
  workspace.server.release(AUTHOR_EDITS);
  await expect.poll(workspace.saveState).toBe("saved");
  expect([candidate().textContent, paragraph(0).textContent]).toEqual([CANDIDATE, "Base"]);
});
