import { expect, it } from "vitest";
import { userEvent } from "vitest/browser";

import { AUTHOR_EDITS, CHAPTER_B, CHAPTER_C } from "./chapter-arrival-harness.ts";
import { ONE, RECOVERY, ROUTES, cards, click, open, useDecisionPage, type Control } from "./decision-page.ts";
import { CHAPTER } from "./scenario.ts";

// Issue 2606: the Server applies no decision in a Chapter that another tab deleted, and the page opens the Project again.
useDecisionPage();

const CONTROLS: Control[] = ["accept", "reject", "withdraw"];
const page = () => ({ title: document.querySelector("[data-manuscript-editor]")?.textContent, cards: cards().length,
  chapters: [...document.querySelectorAll("[data-chapter-title]")].map((item) => item.textContent),
  empty: document.querySelector(".no-chapter-line") !== null, attention: document.body.textContent!.includes("需要处理") });

it.each(CONTROLS.flatMap((control) => [[control, "the only Chapter"], [control, "one of three"]] as const))(
  "opens the Project again after %s in a deleted Chapter: %s", async (control, chapters) => {
    const workspace = await open(control === "withdraw" ? { ...ONE, ...RECOVERY } : ONE);
    const { server } = workspace;
    server.undoEdits = true;
    if (chapters === "the only Chapter") {
      for (const id of [CHAPTER_B, CHAPTER_C]) server.deleteElsewhere(id);
    }
    server.deleteAsAction(CHAPTER);
    await click(`[data-proposal-${control}]`);
    const rest = { cards: 0, attention: false };
    await expect.poll(page).toEqual(chapters === "the only Chapter"
      ? { ...rest, title: undefined, chapters: [], empty: true }
      : { ...rest, title: expect.stringContaining("Beta"), chapters: ["Chapter B", "Chapter C"], empty: false });
    expect(server.requests.filter((name) => name === ROUTES[control]).length).toBe(1);
  });

// With a save of another tab before the delete, the Server answers with the conflict of an earlier base.
it.each(["the same", "a later"])("keeps the text of a late save of a candidate in a deleted Chapter at %s Head", async (head) => {
  const workspace = await open(ONE);
  const { server } = workspace;
  server.hold(AUTHOR_EDITS);
  await userEvent.click(document.querySelector(".block-proposal-text")!);
  await userEvent.keyboard("{End}!");
  await expect.poll(() => server.isHeld(AUTHOR_EDITS)).toBe(true);
  if (head === "a later") server.editElsewhere(CHAPTER);
  server.deleteElsewhere(CHAPTER);
  server.release(AUTHOR_EDITS);
  await expect.poll(page).toMatchObject({ title: expect.stringContaining("Beta"), cards: 0, attention: false });
  await expect.poll(() => [...document.querySelectorAll("[data-local-recovery-text]")].map((item) => item.textContent))
    .toEqual(["First new.!"]);
});
