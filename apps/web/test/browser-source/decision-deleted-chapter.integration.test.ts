import { expect, it } from "vitest";
import { userEvent } from "vitest/browser";

import { AUTHOR_EDITS, CHAPTER_B, CHAPTER_C } from "./chapter-arrival-harness.ts";
import { ONE, RECOVERY, ROUTES, cards, click, lostAnswer, open, reroute, retries, sends, useDecisionPage, type Control }
  from "./decision-page.ts";
import { failWrite } from "./failed-write.ts";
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

/** A decision gets no answer, and another tab deletes the Chapter. */
async function lostDecision(control: Control, chapters: string) {
  const workspace = await open(control === "withdraw" ? { ...ONE, ...RECOVERY } : ONE, (server) =>
    Object.assign(server, { sessionBases: true, undoEdits: true }));
  const { server } = workspace;
  if (chapters === "the only Chapter") for (const id of [CHAPTER_B, CHAPTER_C]) server.deleteElsewhere(id);
  reroute(server, ROUTES[control], lostAnswer);
  await click(`[data-proposal-${control}]`);
  await expect.poll(() => sends(workspace, ROUTES[control])).toBeGreaterThan(0);
  await expect.poll(retries).toBeGreaterThan(0);
  server.deleteAsAction(CHAPTER);
  return workspace;
}

// The Project at the load: the next Chapter, a new first one after the delete of the only one, or no Chapter.
it.each(CONTROLS.flatMap((control) => ["Beta", "New", "none"].flatMap((shows) =>
  [[control, shows, true], [control, shows, false]] as const)))(
  "opens the Project after %s with no answer in a deleted Chapter: %s, a real load %s", async (control, shows, real) => {
    const workspace = await lostDecision(control, shows === "Beta" ? "one of three" : "the only Chapter");
    const { server } = workspace;
    if (shows === "none") {
      await workspace.reload(real);
      await expect.poll(page).toMatchObject({ title: undefined, cards: 0, attention: false, empty: true });
    }
    if (shows !== "Beta") {
      server.texts[CHAPTER_B] = { revision: "018f0000-0000-7001-8000-000000000999", title: "First", body: "New" };
      server.moveTo(CHAPTER_B);
    }
    const body = shows === "Beta" ? "Beta" : "New";
    await workspace.reload(real);
    await expect.poll(page).toMatchObject({ title: expect.stringContaining(body), cards: 0, attention: false });
    await workspace.typeAtEnd("z");
    await expect.poll(() => [workspace.shown().body, workspace.saveState()]).toEqual([`${body}z`, "saved"]);
  });

it("keeps the stored Session with a decision of a deleted Chapter at a load when a write fails, and the next load goes on", async () => {
  const workspace = await lostDecision("reject", "one of three");
  const session = JSON.stringify({ ...sessionStorage });
  failWrite(({ value }) => value?.by === "scanned");
  await workspace.reload(true);
  expect([workspace.shown().editable, JSON.stringify({ ...sessionStorage })]).toEqual([false, session]);
  await workspace.reload(true);
  await expect.poll(page).toMatchObject({ title: expect.stringContaining("Beta"), cards: 0, attention: false });
  await workspace.typeAtEnd("z");
  await expect.poll(() => [workspace.shown().body, workspace.saveState()]).toEqual(["Betaz", "saved"]);
});

// The delete moved the Session from one of three Chapters, so a new Session shows the card for a new decision. The Session
// of the only Chapter stays, and shows the retry.
it.each(CONTROLS.flatMap((control) => ["one of three", "the only Chapter", "another is current"].flatMap((back) =>
  [[control, back, true], [control, back, false]] as const)))(
  "opens the Project after %s with no answer in a Chapter that came back: %s, a real load %s", async (control, back, real) => {
    const workspace = await lostDecision(control, back);
    const { server } = workspace;
    server.undoElsewhere();
    if (back === "another is current") server.moveTo(CHAPTER_B);
    await workspace.reload(real);
    await expect.poll(() => [page().title?.slice(0, 4), cards().length, retries() > 0]).toEqual(
      [back === "another is current" ? "Beta" : "Base", back === "another is current" ? 0 : 1, back === "the only Chapter"]);
    if (back !== "the only Chapter") await expect.poll(() => [workspace.shown().editable, page().attention]).toEqual([true, false]);
  });

// With a save of another tab before the delete, the Server answers with the conflict of an earlier base. With an accepted
// other Proposal, it answers with the conflict of the open Proposals.
it.each(["the same", "a later", "the changed"])("keeps the text of a late save of a candidate in a deleted Chapter at %s Head", async (head) => {
  const workspace = await open(ONE);
  const { server } = workspace;
  server.hold(AUTHOR_EDITS);
  await userEvent.click(document.querySelector(".block-proposal-text")!);
  await userEvent.keyboard("{End}!");
  await expect.poll(() => server.isHeld(AUTHOR_EDITS)).toBe(true);
  if (head === "a later") server.editElsewhere(CHAPTER);
  server.deleteElsewhere(CHAPTER);
  if (head === "the changed") server.removedConflict = "proposal_head_present";
  server.release(AUTHOR_EDITS);
  await expect.poll(page).toMatchObject({ title: expect.stringContaining("Beta"), cards: 0, attention: false });
  await expect.poll(() => [...document.querySelectorAll("[data-local-recovery-text]")].map((item) => item.textContent))
    .toEqual(["First new.!"]);
});
