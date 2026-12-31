import { beforeEach, expect, it } from "vitest";
import { userEvent } from "vitest/browser";

import { takeKeptTexts } from "../../src/composer-port.ts";
import { openWorkspace } from "./chapter-arrival-harness.ts";
import { SECOND, THIRD, useDecisionPage } from "./decision-page.ts";
import { BLOCK, CHAPTER, OWNER, PROJECT } from "./scenario.ts";

// The text of another browser comes while the card of a selection is open (#2601).
useDecisionPage();
// The card of the test before gives its text to the message at its end.
beforeEach(() => { takeKeptTexts({ owner_user_id: OWNER, project_id: PROJECT }); });

const element = <Item extends HTMLElement>(selector: string) => document.querySelector<Item>(selector);
const field = () => element<HTMLInputElement>("[data-selection-card] input");
const paragraphs = () => [...document.querySelectorAll("[data-manuscript-editor] > p")].map((block) => block.textContent);
const composer = () => element<HTMLTextAreaElement>("[name=assistant-message]")?.value;
const PARAGRAPHS = [[BLOCK, "Base"], [SECOND, "Second"], [THIRD, "Third"]] as const;
const blocksOf = (texts: readonly (readonly [string, string])[]) => texts.map(([id, text]) => ({ manuscript_block_id: id, text }));

/** The page with the card of 「econ」 of the second paragraph, and 「短一点」 in its field with the caret after 「短」. */
async function withCard(typed = "短一点") {
  const workspace = await openWorkspace((server) => {
    server.acceptEdits = true;
    server.assistance = true;
    server.texts[CHAPTER] = { ...server.texts[CHAPTER]!, blocks: blocksOf(PARAGRAPHS), body: "Base\nSecond\nThird" };
  });
  workspace.editor().focus();
  await userEvent.keyboard("{Shift}");
  const text = workspace.editor().querySelectorAll(":scope > p")[1]!.firstChild!;
  getSelection()!.setBaseAndExtent(text, 1, text, 5);
  await expect.poll(field).not.toBeNull();
  if (typed !== "") {
    await userEvent.click(field()!);
    await userEvent.fill(field()!, typed);
    field()!.setSelectionRange(1, 1);
  }
  return workspace;
}
/** Another browser saves `texts`, and the page comes to the front and takes them. */
async function saveElsewhere({ server }: Awaited<ReturnType<typeof withCard>>, texts: readonly (readonly [string, string])[]) {
  const editor = element("[data-manuscript-editor]");
  server.editElsewhere(CHAPTER);
  server.texts[CHAPTER] = { ...server.texts[CHAPTER]!, blocks: blocksOf(texts), body: texts.map(([, text]) => text).join("\n") };
  document.dispatchEvent(new Event("visibilitychange"));
  await expect.poll(paragraphs).toEqual(texts.map(([, text]) => text));
  await expect.poll(() => element("[data-manuscript-editor]") !== editor).toBe(true);
}
const [first, second, third] = PARAGRAPHS;

it.each([
  ["another paragraph", [first, second, [THIRD, "Third, later"]]],
  ["a new paragraph before it", [first, ["018f0000-0000-7001-8000-0000000000b9", "New"], second, third]],
] as const)("keeps the card, its text, and its focus when another browser changes %s", async (_name, texts) => {
  const workspace = await withCard();
  await saveElsewhere(workspace, texts);
  await expect.poll(() => field()?.value).toBe("短一点");
  expect([document.activeElement === field(), field()!.selectionStart, composer()]).toEqual([true, 1, ""]);
  await userEvent.keyboard("些");
  expect(field()!.value).toBe("短些一点");
  // The selection is on the same text, so the kind of its paragraph changes.
  await userEvent.click(element("[data-paragraph-action=heading]")!);
  await expect.poll(() => element("[data-manuscript-editor] h1")?.textContent).toBe("Second");
});

it("keeps the card with no text and the focus of the manuscript", async () => {
  const workspace = await withCard("");
  await saveElsewhere(workspace, [first, second, [THIRD, "Third, later"]]);
  await expect.poll(field).not.toBeNull();
  expect([document.activeElement?.hasAttribute("data-manuscript-editor"), getSelection()!.toString()]).toEqual([true, "econ"]);
});

it.each([
  ["changes the selected text", [first, [SECOND, "Later"], third]],
  ["deletes its paragraph", [first, third]],
] as const)("puts the text of the card into the message when another browser %s", async (_name, texts) => {
  const workspace = await withCard();
  await saveElsewhere(workspace, texts);
  await expect.poll(composer).toBe("短一点");
  expect(field()).toBeNull();
});
