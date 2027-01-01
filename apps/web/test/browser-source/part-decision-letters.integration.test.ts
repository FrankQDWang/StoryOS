import { expect, it } from "vitest";
import { userEvent } from "vitest/browser";

import "../support/short-poll.ts";
import { applyImeComposition, applyTrustedInput } from "../support/browser-command-client.ts";
import { AUTHOR_EDITS, PROPOSAL, UNDO, openProposals } from "./chapter-arrival-harness.ts";
import { acceptanceAnswer, rejectionAnswer } from "./decision-answer-fixture.ts";
import { FIRST_PART, OTHER_PART, PROPOSAL_READ, ROUTES, SESSION, TWO, click, element, keyOf, lostAnswer, open as openPage, reroute, useDecisionPage,
  type Server, type Workspace } from "./decision-page.ts";
import { frames } from "./frames.ts";
import { CHAPTER, jsonResponse } from "./scenario.ts";
import { shortLimits, undo } from "./undo-decision-page.ts";

// One answer with two changes is one Proposal with two Operations. A decision on one change closes only that one.
useDecisionPage();

type Way = "accept" | "reject";
const open = (prepare: (server: Server) => void = () => {}) => openPage({ ...TWO, bundle_policy: "none" }, (server) => {
  Object.assign(server, { undoEdits: true, sessionBases: true });
  prepare(server);
});
const card = ({ operation_id: id }: { operation_id: string }) => `.block-proposal[data-proposal-operation-id="${id}"]`;
const other = () => element(`${card(OTHER_PART)} .block-proposal-text`);
const press = (way: Way, part = FIRST_PART) => click(`${card(part)} [data-proposal-${way}]`);
const texts = () => [...document.querySelectorAll(".block-proposal-text")].map((item) => item.textContent);
const lists = () => [...document.querySelectorAll("[data-local-recovery-text]")].map((row) => row.textContent);
/** The author clicks at the end of the candidate and types at once, with no wait for a state of the page. */
const types = async (text: string) => {
  await userEvent.click(other()!);
  await userEvent.keyboard(`{End}${text}`);
};
/** The page shows these candidates, the Server has them, and nothing went into 本地恢复内容. */
const saves = (workspace: Workspace, expected: readonly string[]) => expect.poll(() => [texts(), workspace.saveState(), workspace.shown().editable,
  lists()], { timeout: 10_000 }).toEqual([expected, "saved", true, []]);

const ENDS: Record<string, (server: Server, way: Way) => void> = {
  "is applied": () => {},
  "is applied, with a new editor part": (server) => { server.noSessionState = true; },
  "is refused": (server, way) => reroute(server, ROUTES[way], async (_before, init) => jsonResponse(way === "accept"
    ? await acceptanceAnswer(String(init?.body), keyOf(init), SESSION, PROPOSAL, { kind: "refused", reason: "not_eligible" })
    : await rejectionAnswer(String(init?.body), keyOf(init), SESSION, PROPOSAL, { kind: "refused", reason: "not_eligible" }))),
  "gets no answer": (server, way) => { reroute(server, ROUTES[way], lostAnswer); },
};
const ROWS = [...(["accept", "reject"] as const).flatMap((way) => ["is applied", "is refused", "gets no answer"].map((end) => [way, end] as const)),
  ["accept", "is applied, with a new editor part"] as const];
it.each(ROWS)(
  "keeps each letter in the other change from before, during, and after a %s that %s", async (way, end) => {
    const workspace = await open((server) => { ENDS[end]!(server, way); });
    const { server } = workspace;
    await types("a");
    server.hold(ROUTES[way]);
    await press(way);
    await types("b");
    expect(other()!.textContent).toBe("Second new.ab");
    await expect.poll(() => server.isHeld(ROUTES[way])).toBe(true);
    await types("c");
    // Only the letter from before the press goes before the answer.
    expect([other()!.textContent, server.editRequests.length]).toEqual(["Second new.abc", 1]);
    // Before this, a short limit can end the decision while the test types.
    if (end === "gets no answer") shortLimits();
    server.release(ROUTES[way]);
    await types("d");
    const all = [...end.startsWith("is applied") ? [] : ["First new."], "Second new.abcd"];
    await saves(workspace, all);
    await workspace.reload();
    await saves(workspace, all);
  });

it.each(["accept", "reject"] as const)("keeps a composition in the other change over the answer of a %s", async (way) => {
  const workspace = await open();
  const { server } = workspace;
  server.hold(ROUTES[way]);
  await press(way);
  await userEvent.click(other()!);
  await userEvent.keyboard("{End}");
  await applyImeComposition({ text: "zhong", selectionStart: 5, selectionEnd: 5 });
  await expect.poll(() => other()!.textContent).toBe("Second new.zhong");
  await expect.poll(() => server.isHeld(ROUTES[way])).toBe(true);
  server.release(ROUTES[way]);
  await expect.poll(() => server.answered.includes(ROUTES[way])).toBe(true);
  await frames(20);
  await applyTrustedInput({ operation: "insert_text", text: "中文" });
  await saves(workspace, ["Second new.中文"]);
});

// A press of the mouse ends a composition, so its text is a letter from before the press. A click from an assistive tool does not.
it.each(["accept", "reject"] as const)("refuses a click of %s during a composition in the other change, and keeps the composition", async (way) => {
  const workspace = await open();
  await userEvent.click(other()!);
  await userEvent.keyboard("{End}");
  await applyImeComposition({ text: "zhong", selectionStart: 5, selectionEnd: 5 });
  await expect.poll(() => other()!.textContent).toBe("Second new.zhong");
  element(`${card(FIRST_PART)} [data-proposal-${way}]`)!.click();
  await frames(5);
  await applyTrustedInput({ operation: "insert_text", text: "中文" });
  await saves(workspace, ["First new.", "Second new.中文"]);
});

it.each(["accept", "reject"] as const)("keeps a letter in the other change over a load before the answer of a %s", async (way) => {
  const workspace = await open();
  const { server } = workspace;
  server.holdAnswer(ROUTES[way]);
  await press(way);
  await types("b");
  await expect.poll(() => server.isHeld(ROUTES[way])).toBe(true);
  await workspace.reload();
  await saves(workspace, ["Second new.b"]);
});

it.each(["accept", "reject"] as const)("keeps a letter in the other change over a load before the answer of ⌘Z of a %s", async (way) => {
  const workspace = await open();
  const { server } = workspace;
  await press(way);
  await saves(workspace, ["Second new."]);
  server.holdAnswer(UNDO);
  await undo();
  await types("b");
  await expect.poll(() => server.isHeld(UNDO)).toBe(true);
  await workspace.reload();
  await saves(workspace, ["First new.", "Second new.b"]);
});

it("does two decisions with a letter in the second change between their presses", async () => {
  const workspace = await open();
  const { server } = workspace;
  server.hold(ROUTES.reject);
  await press("reject");
  await types("b");
  await press("accept", OTHER_PART);
  await expect.poll(() => server.isHeld(ROUTES.reject)).toBe(true);
  server.release(ROUTES.reject);
  await expect.poll(() => [texts(), server.texts[CHAPTER]!.body]).toEqual([[], "Base\nSecond new.b\nThird"]);
  await saves(workspace, []);
});

// The Undo gives the Proposal its next Revision, and the page reads it after that.
it.each(["accept", "reject"] as const)("keeps each letter in the other change during ⌘Z of a %s, and before the read after it", async (way) => {
  const workspace = await open();
  const { server } = workspace;
  await press(way);
  await saves(workspace, ["Second new."]);
  await expect.poll(() => server.requests.filter((name) => name === PROPOSAL_READ).length).toBeGreaterThan(1);
  server.hold(UNDO);
  await undo();
  await types("b");
  expect(other()!.textContent).toBe("Second new.b");
  await expect.poll(() => server.isHeld(UNDO)).toBe(true);
  for (const name of [PROPOSAL_READ, openProposals(CHAPTER), AUTHOR_EDITS]) server.hold(name);
  server.release(UNDO);
  await expect.poll(() => server.isHeld(AUTHOR_EDITS)).toBe(true);
  await expect.poll(() => server.isHeld(PROPOSAL_READ) || server.isHeld(openProposals(CHAPTER))).toBe(true);
  await types("c");
  expect(other()!.textContent).toBe("Second new.bc");
  // The save of `b` has no answer yet, and the card has the Revision from before the Undo.
  for (const name of [AUTHOR_EDITS, PROPOSAL_READ, openProposals(CHAPTER)]) if (server.isHeld(name)) server.release(name);
  await saves(workspace, ["First new.", "Second new.bc"]);
  await workspace.reload();
  await saves(workspace, ["First new.", "Second new.bc"]);
});

// The page reads the Proposal again after a decision. With no answer of that read, the card from before it stays.
it.each([503, 404])("keeps each letter in the other change when the read after a Rejection ends with %i", async (status) => {
  const workspace = await open();
  const { server } = workspace;
  await types("a");
  await saves(workspace, ["First new.", "Second new.a"]);
  let fails = true;
  reroute(server, PROPOSAL_READ, (before, init) => fails ? new Response("{}", { status }) : before(init));
  const reads = server.requests.filter((name) => name === PROPOSAL_READ).length;
  await press("reject");
  await expect.poll(() => server.requests.filter((name) => name === PROPOSAL_READ).length).toBeGreaterThan(reads);
  await expect.poll(() => [texts(), workspace.saveState()]).toEqual([["Second new.a"], "saved"]);
  await frames(20);
  await types("b");
  await saves(workspace, ["Second new.ab"]);
  // The next letter goes on the text of the save, and the card has its buttons.
  await userEvent.keyboard("c");
  await saves(workspace, ["Second new.abc"]);
  fails = false;
  await press("accept", OTHER_PART);
  await expect.poll(() => [texts(), server.texts[CHAPTER]!.body]).toEqual([[], "Base\nSecond new.abc\nThird"]);
  await saves(workspace, []);
});

// The Server applied the Undo, and the page does not know the Revision of it. The Server refuses the letter on the earlier one.
it.each(["accept", "reject"] as const)("puts a letter in the other change during ⌘Z of a %s with no answer into the list", async (way) => {
  const workspace = await open();
  const { server } = workspace;
  await press(way);
  await saves(workspace, ["Second new."]);
  server.lostUndo = 3;
  server.leavesHead(server.lists[CHAPTER]!);
  server.hold(UNDO);
  await undo();
  await types("b");
  expect(other()!.textContent).toBe("Second new.b");
  await expect.poll(() => server.isHeld(UNDO)).toBe(true);
  shortLimits();
  server.release(UNDO);
  await expect.poll(() => [texts(), workspace.saveState(), lists()], { timeout: 10_000 })
    .toEqual([["First new.", "Second new."], "saved", ["Second new.b"]]);
  expect(server.undoKeys.length).toBe(3);
});
