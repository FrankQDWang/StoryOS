import { expect, it } from "vitest";
import { userEvent } from "vitest/browser";

import exportedFixture from "../../../../generated/golden-wire/storyos-public-release-1/export-human-readable-manuscript.json";
import readyExportFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-human-readable-manuscript-export.json";
import { applyTrustedInput } from "../support/browser-command-client.ts";
import { send } from "./assistant-workspace.ts";
import { AUTHOR_EDITS, CHAPTER_B, CHAPTER_C, P, PROPOSAL, SWITCH } from "./chapter-arrival-harness.ts";
import { rejectionAnswer } from "./decision-answer-fixture.ts";
import { answer, cards, click, type Control, decide, element, keyOf, ONE, open, OTHER_PART, page, READY, RECOVERY, reroute,
  ROUTES, sends, SESSION, TWO, useDecisionPage, type Workspace } from "./decision-page.ts";
import { frames } from "./frames.ts";
import { CHAPTER, jsonResponse } from "./scenario.ts";

// Issue 2712: what the author does after a letter that waits for a decision. Each act waits for the decision and for the save.

useDecisionPage();

const EXPORT = `POST ${P}/manuscript/exports`;
const letter = async (workspace: Workspace, text = "1", block = 2) => {
  await applyTrustedInput({ operation: "click_block_end", block });
  await userEvent.keyboard(text);
  await expect.poll(() => workspace.shown().body.split("\n")[block]?.endsWith(text)).toBe(true);
};
const fields = (control: Control) => control === "withdraw" ? { ...ONE, ...RECOVERY } : ONE;
const names = ({ server }: Workspace, ...of: string[]) => server.requests.filter((name) => of.includes(name));

it.each([["accept", false], ["accept", true], ["reject", false], ["withdraw", false], ["withdraw", true]] as const)(
  "exports after the save of a letter that waits for %s, with a new editor part: %s", async (control, noSessionState) => {
    const workspace = await open(fields(control), (server) => {
      server.noSessionState = noSessionState;
      server.routes.set(EXPORT, () => jsonResponse(exportedFixture, 202));
      server.routes.set(`GET ${P}/manuscript/exports/${readyExportFixture.export_id}`, () => jsonResponse(readyExportFixture));
    });
    await decide(workspace, control);
    await letter(workspace);
    await click("[data-export-entry]");
    await click("[data-export-start]");
    await expect.poll(() => element("[data-readable-export]")?.getAttribute("data-export-outcome")).toBe("waiting");
    await answer(workspace, control);
    await expect.poll(() => names(workspace, AUTHOR_EDITS, EXPORT)).toEqual([AUTHOR_EDITS, EXPORT]);
    expect(workspace.server.texts[CHAPTER]!.body).toMatch(/Third1$/);
  });

it.each(["accept", "reject", "withdraw"] as const)("sends a message after the save of a letter that waits for %s", async (control) => {
  const workspace = await open(fields(control), (server) => { Object.assign(server, { assistance: true, acceptRuns: true }); });
  await decide(workspace, control);
  await letter(workspace);
  await send("Help.");
  await answer(workspace, control);
  // The fake gives no answer to the request of the Run. `answered` has the answers from before it.
  await expect.poll(() => workspace.server.runRequests.map(({ answered }) => answered.includes(AUTHOR_EDITS))).toEqual([true]);
});

it.each(["an applied 接受", "a refused 拒绝", "a refused 拒绝 on a later text", "a refused 拒绝 in a deleted Chapter"])(
  "saves the letter when the tab comes to the front during %s", async (name) => {
    const [accepts, later, deleted] = [name === "an applied 接受", name.includes("later"), name.includes("deleted")];
    const workspace = await open(ONE, (server) => {
      if (!accepts) reroute(server, ROUTES.reject, async (_before, init) => jsonResponse(
        await rejectionAnswer(String(init?.body), keyOf(init), SESSION, PROPOSAL, { kind: "refused", reason: "not_eligible" })));
    });
    const { server } = workspace;
    const control = accepts ? "accept" : "reject";
    await decide(workspace, control);
    await letter(workspace, "1", 1);
    document.dispatchEvent(new Event("visibilitychange"));
    if (later) server.editElsewhere(CHAPTER);
    if (deleted) server.deleteElsewhere(CHAPTER);
    document.dispatchEvent(new Event("visibilitychange"));
    await answer(workspace, control);
    if (deleted) {
      await expect.poll(() => [workspace.shown().title, page(workspace)]).toEqual(["Chapter B", READY]);
      expect(element("[data-local-recovery]")?.textContent).toContain("Second1");
      return;
    }
    await expect.poll(() => [server.texts[CHAPTER]!.body.split("\n").slice(1), page(workspace)]).toEqual([["Second1", later ? "Third~" : "Third"], READY]);
    expect(element("[data-local-recovery]")).toBeNull();
  });

it("shows the accepted text when the tab comes to the front during 接受 on a later text", async () => {
  const workspace = await open(ONE);
  await decide(workspace, "accept");
  const { body } = workspace.shown();
  workspace.server.editElsewhere(CHAPTER);
  const before = workspace.server.requests.length;
  document.dispatchEvent(new Event("visibilitychange"));
  await frames(20);
  // The page reads only the list of the Projects.
  expect([workspace.shown().body, workspace.server.requests.slice(before)]).toEqual([body, ["GET /api/v1/projects"]]);
  await answer(workspace, "accept");
  await expect.poll(() => page(workspace)).toEqual(READY);
});

// A click on another Chapter waits for the decisions and for the save of the letter, and then the Chapter opens.
it.each((["accept", "reject", "withdraw"] as const).flatMap((control) => ([false, true] as const).map((parts) => [control, parts] as const)))(
  "opens the Chapter of a click after %s and the save of the letter, with a new editor part: %s", async (control, noSessionState) => {
    const workspace = await open(fields(control), (server) => { server.noSessionState = noSessionState; });
    await decide(workspace, control);
    await letter(workspace);
    await userEvent.click(workspace.button(CHAPTER_C));
    // A later click takes the place of the earlier one.
    await userEvent.click(workspace.button(CHAPTER_B));
    expect([workspace.shown().title, workspace.shown().alert]).toEqual(["Chapter A", undefined]);
    await letter(workspace, "2");
    await answer(workspace, control);
    await expect.poll(() => [workspace.shown().title, page(workspace)]).toEqual(["Chapter B", READY]);
    expect(names(workspace, AUTHOR_EDITS, SWITCH)).toEqual([AUTHOR_EDITS, SWITCH]);
    expect([workspace.server.texts[CHAPTER]!.body.split("\n").at(-1), element("[data-local-recovery]"), workspace.shown().alert])
      .toEqual(["Third12", null, undefined]);
  });
it("opens the Chapter of a click after two decisions", async () => {
  const workspace = await open(TWO);
  const { server } = workspace;
  await decide(workspace, "accept");
  await click(`.block-proposal[data-proposal-operation-id="${OTHER_PART.operation_id}"] [data-proposal-reject]`);
  await letter(workspace);
  await userEvent.click(workspace.button(CHAPTER_B));
  server.holdAnswer(ROUTES.reject);
  await answer(workspace, "accept");
  await expect.poll(() => server.isHeld(ROUTES.reject)).toBe(true);
  expect(workspace.shown().title).toBe("Chapter A");
  await answer(workspace, "reject");
  await expect.poll(() => [workspace.shown().title, page(workspace)]).toEqual(["Chapter B", READY]);
  expect(names(workspace, ROUTES.accept, ROUTES.reject, AUTHOR_EDITS, SWITCH)).toEqual([ROUTES.accept, ROUTES.reject, AUTHOR_EDITS, SWITCH]);
  expect(server.texts[CHAPTER]!.body).toBe("First new.\nSecond\nThird1");
});
it("stays in the Chapter when the author clicks its own row last", async () => {
  const workspace = await open(ONE);
  await decide(workspace, "reject");
  await userEvent.click(workspace.button(CHAPTER_B));
  await userEvent.click(workspace.button(CHAPTER));
  await answer(workspace, "reject");
  await letter(workspace);
  await expect.poll(() => [workspace.shown().title, page(workspace), sends(workspace, SWITCH), cards()]).toEqual(["Chapter A", READY, 0, []]);
});
