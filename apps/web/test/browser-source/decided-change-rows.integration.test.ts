import { expect, it } from "vitest";
import { userEvent } from "vitest/browser";

import { CHAPTER_B, PROPOSAL, RETURN_C, UNDO } from "./chapter-arrival-harness.ts";
import { rejectionAnswer } from "./decision-answer-fixture.ts";
import { FIRST_PART, OTHER_PART, PROPOSAL_READ, RECOVERY, ROUTES, SESSION, TWO, click, keyOf, open, reroute, useDecisionPage, withReturn, type Server }
  from "./decision-page.ts";
import { CHAPTER, jsonResponse } from "./scenario.ts";
import { undo } from "./undo-decision-page.ts";

// The row of a change in the conversation has no jump while the change has no card in the manuscript (#2657).
useDecisionPage();

const locations = [FIRST_PART, OTHER_PART].map(({ operation_id, manuscript_block_id, candidate_text }) => ({ ...RETURN_C,
  chapter_id: CHAPTER, manuscript_block_id, candidate_text, outcome: { ...RETURN_C.outcome, operation_id },
  current: { revision_id: RETURN_C.outcome.revision_id, generation: "1", validation: "valid", closure: "open", resolution: "pending",
    reservation_state: "unresolved" } }));
const openRows = (prepare: (server: Server) => void = () => {}, fields: object = {}) => open({ ...TWO, ...fields }, (server) => {
  server.undoEdits = true;
  withReturn(server, CHAPTER, locations);
  prepare(server);
});
/** Each row of a change: true when a click on it goes to the change. */
const jumps = () => [...document.querySelectorAll(".proposal-locations > p")].map((row) => row.querySelector("button svg") !== null);
const button = (control: "accept" | "reject") =>
  `.block-proposal[data-proposal-operation-id="${FIRST_PART.operation_id}"] [data-proposal-${control}]`;

it.each(["accept", "reject"] as const)("takes the jump of a change away at the press of %s, and ⌘Z gives it back", async (control) => {
  const { server } = await openRows();
  await expect.poll(jumps).toEqual([true, true]);
  server.hold(ROUTES[control]);
  await click(button(control));
  expect(jumps()).toEqual([false, true]);
  await expect.poll(() => server.isHeld(ROUTES[control])).toBe(true);
  server.release(ROUTES[control]);
  await expect.poll(() => server.requests.filter((name) => name === PROPOSAL_READ).length).toBeGreaterThan(1);
  await new Promise((resolve) => { setTimeout(resolve, 100); });
  expect(jumps()).toEqual([false, true]);
  await undo();
  await expect.poll(() => server.requests.includes(UNDO)).toBe(true);
  await expect.poll(jumps).toEqual([true, true]);
});

it("keeps the row of a rejected change with no jump in another Chapter", async () => {
  await openRows();
  await expect.poll(jumps).toEqual([true, true]);
  await click(button("reject"));
  await userEvent.click(document.querySelector(`[data-chapter-id="${CHAPTER_B}"]`)!);
  await expect.poll(() => document.querySelector("[data-manuscript-editor]")?.textContent).toContain("Beta");
  expect(jumps()).toEqual([false, true]);
});

it("gives the jump of a change back when the Server refuses its 拒绝", async () => {
  await openRows((server) => {
    reroute(server, ROUTES.reject, async (_before, init) => jsonResponse(await rejectionAnswer(String(init?.body), keyOf(init), SESSION, PROPOSAL,
      { kind: "refused", reason: "stale_proposal_revision" })));
  });
  await expect.poll(jumps).toEqual([true, true]);
  await click(button("reject"));
  await expect.poll(jumps).toEqual([true, true]);
  await expect.poll(() => document.querySelector(button("reject"))).not.toBeNull();
});

it("gives the jumps back in another Chapter when the Server refuses the 撤回", async () => {
  const { server, button: chapter, ready } = await openRows((fake) => {
    reroute(fake, ROUTES.withdraw, () => jsonResponse({ schema_id: "storyos.problem.v1", code: "command_not_applied", message: "No." }, 422));
  }, RECOVERY);
  await expect.poll(jumps).toEqual([true, true]);
  server.hold(ROUTES.withdraw);
  await click("[data-proposal-withdraw]");
  expect(jumps()).toEqual([false, false]);
  await userEvent.click(chapter(CHAPTER_B));
  await expect.poll(() => [ready().title, "arriving" in ready(), ready().editable]).toEqual(["Chapter B", false, true]);
  expect(jumps()).toEqual([false, false]);
  server.release(ROUTES.withdraw);
  await expect.poll(jumps).toEqual([true, true]);
});
