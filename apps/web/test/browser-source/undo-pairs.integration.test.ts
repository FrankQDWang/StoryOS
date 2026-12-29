import { expect, it } from "vitest";
import { userEvent } from "vitest/browser";

import "../support/short-poll.ts";
import { cards, useDecisionPage, type Workspace } from "./decision-page.ts";
import { CHAPTER } from "./scenario.ts";
import { redo, undo } from "./undo-decision-page.ts";
import { ACTS, open, settles, state } from "./undo-pairs-page.ts";

// ⌘Z after each act and each pair of acts gives the page and the Server the state from before them (ADR 0152, ADR 0153). Each
// row failed at some time, or it is the one for its kind of act.
useDecisionPage();

/** With "held", the answers of the Server come at the step "the answers" and at the end. */
type Answers = "quick" | "held";
const COMMANDS = /^(POST|PATCH|DELETE) /;
const holds = (name: string) => COMMANDS.test(name) && !name.endsWith("/search") && !name.endsWith("/editor-sessions");
async function plays(workspace: Workspace, answers: Answers, steps: string) {
  const { server } = workspace;
  const used = new Map<string, number>();
  if (answers === "held") server.holdsAnswers = holds;
  for (const step of steps.split(", ")) {
    const act = ACTS[step];
    if (step === "⌘Z") await undo();
    else if (step === "⇧⌘Z") await redo();
    else if (act === undefined) {
      server.releaseAll();
      await settles(workspace);
      server.holdsAnswers = holds;
    } else {
      if (act.kind !== "tree" && workspace.shown().title === "New") {
        await userEvent.click(workspace.button(CHAPTER));
        await expect.poll(() => workspace.shown().title).toBe("Chapter A");
      }
      const place = used.get(step) ?? 0;
      used.set(step, place + 1);
      await act.does(place === 0 ? 0 : 1, workspace);
    }
    if (answers === "quick") await settles(workspace);
  }
  server.releaseAll();
  await settles(workspace);
}
const opens = async () => {
  const workspace = await open();
  await expect.poll(() => cards().length).toBe(6);
  return workspace;
};

it.each<[Answers, string]>([
  ["quick", "Enter, rename, ⌘Z, ⌘Z"],
  ["quick", "delete of the open Chapter, letter, ⌘Z, ⌘Z"],
  ["held", "move, 接受 of a removal, ⌘Z, ⌘Z"],
  ["held", "拒绝, create, ⌘Z, ⌘Z"],
  ["held", "letter, delete of the open Chapter, ⌘Z, ⌘Z"],
  ["held", "rename, letter in a candidate, Enter, ⌘Z, ⌘Z, 撤回, ⌘Z, ⌘Z"],
  ["held", "delete of another Chapter, delete of another Chapter, letter, ⌘Z, ⌘Z, ⌘Z"],
  ["held", "rename, letter, the answers, ⌘Z, ⌘Z"],
  ["held", "letter and its deletion, 接受 of a change, the answers, ⌘Z"],
  ["held", "拒绝, ⌘Z, ⌘Z, rename, ⌘Z"],
  // The second create ends the ⌘Z of the time of the first one.
  ["held", "letter in a candidate, move, the answers, create, ⌘Z, create, ⌘Z, ⌘Z, ⌘Z, ⌘Z, ⌘Z"],
  ["held", "letter in a candidate, rename, 撤回, the answers, delete of the open Chapter, ⌘Z, ⌘Z, ⌘Z, ⌘Z"],
  ["held", "delete of another Chapter, ⌘Z, rename, ⇧⌘Z, ⌘Z"],
])("gives the first state back: %s: %s", async (answers, steps) => {
  const workspace = await opens();
  const first = state(workspace);
  await plays(workspace, answers, steps);
  // A press with nothing to take back can have a sentence.
  expect({ ...state(workspace), alert: undefined }).toEqual(first);
});

it.each<[Answers, string, string]>([
  ["quick", "letter, letter in a candidate, letter", "⌘Z, ⌘Z, ⌘Z, ⇧⌘Z, ⇧⌘Z, ⇧⌘Z"],
  ["held", "letter in a candidate, letter in a candidate", "⌘Z, ⌘Z, ⇧⌘Z, ⇧⌘Z"],
  ["held", "接受 of a change, letter", "⌘Z, ⌘Z, ⇧⌘Z, ⇧⌘Z"],
  ["held", "接受 of a change, letter", "⌘Z, the answers, ⇧⌘Z"],
])("gives the text back with ⇧⌘Z: %s: %s: %s", async (answers, acts, keys) => {
  const workspace = await opens();
  await plays(workspace, answers, acts);
  const last = state(workspace);
  await plays(workspace, answers, keys);
  expect(state(workspace)).toEqual(last);
});
