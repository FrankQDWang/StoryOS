import { beforeAll, expect, it } from "vitest";
import { userEvent } from "vitest/browser";

import proposalFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-proposal.json";
import { applyImeComposition, applyTrustedInput } from "../support/browser-command-client.ts";
import { recordPages } from "./at-click-support.ts";
import { AUTHOR_EDITS, P, PROPOSAL, openProposals, openWorkspace, suggestBlockEdit, useArrivalWorkspace,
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
  const fields: { operations?: { manuscript_block_id: string }[] } = structuredClone(CARDS[card]);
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
          { ...proposalFixture.proposal, proposal_id: PROPOSAL }));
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
