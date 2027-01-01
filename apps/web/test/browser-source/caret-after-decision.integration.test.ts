import { describe, expect, it, onTestFinished } from "vitest";
import { userEvent } from "vitest/browser";

import { applyTrustedInput } from "../support/browser-command-client.ts";
import "../support/short-poll.ts";
import { PROPOSAL } from "./chapter-arrival-harness.ts";
import { rejectionAnswer } from "./decision-answer-fixture.ts";
import { type Control, element, FIRST_PART, keyOf, open, OTHER_PART, RECOVERY, ROUTES, SECOND, SESSION, THIRD, useDecisionPage,
  type Workspace } from "./decision-page.ts";
import { frames } from "./frames.ts";
import { BLOCK, CHAPTER, jsonResponse } from "./scenario.ts";
import { undo } from "./undo-decision-page.ts";

// docs/design/ui-standards.md, "Proposal": where the caret goes when 接受 or 拒绝 takes its card or its paragraph away.
useDecisionPage();

const part = (block: string, fields: object) => ({ ...FIRST_PART, manuscript_block_id: block, candidate_text: "New", ...fields });
const only = (...parts: ReturnType<typeof part>[]) => ({ manuscript_block_id: parts[0]!.manuscript_block_id, bundle_policy: "atomic", operations: parts });
const REMOVAL = { operation_kind: "removal", candidate_text: "", explanation: "Long." };
type Way = "accept" | "reject";
/** The candidates, the paragraph with the caret when it is not in the card, the decision, and the text with `x` typed after it. */
const KINDS: Record<string, readonly [ReturnType<typeof only>, number | "card", Way, readonly string[]]> = {
  "拒绝 of a change": [only(part(SECOND, {})), "card", "reject", ["Base", "Secondx", "Third"]],
  "接受 of a change": [only(part(SECOND, {})), "card", "accept", ["Base", "Newx", "Third"]],
  "接受 of two paragraphs": [only(part(SECOND, { candidate_text: "New\nmore" })), "card", "accept", ["Base", "New", "morex", "Third"]],
  "接受 of a removal": [only(part(SECOND, REMOVAL)), 1, "accept", ["Basex", "Third"]],
  "接受 of the removal of the first paragraph": [only(part(BLOCK, REMOVAL)), 0, "accept", ["xSecond", "Third"]],
  "接受 of an empty paragraph": [only(part(SECOND, {})), "card", "accept", ["Base", "Newx", "Third"]],
  "接受 of an empty paragraph with two paragraphs": [only(part(SECOND, { candidate_text: "New\nmore" })), "card", "accept", ["Base", "New", "morex", "Third"]],
  "接受 of a removal after an accepted empty paragraph": [only(part(SECOND, {}), part(THIRD, { ...REMOVAL, operation_id: OTHER_PART.operation_id })),
    2, "accept", ["Base", "Newx"]],
  "拒绝 of a removal": [only(part(SECOND, REMOVAL)), 1, "reject", ["Base", "Secondx", "Third"]],
};
const shown = () => [...document.querySelectorAll<HTMLElement>("[data-manuscript-editor] > p")]
  .filter((item) => item.getClientRects().length > 0).map((item) => item.innerText.trim()).filter((item) => item !== "");
const saved = ({ server }: Workspace) => server.texts[CHAPTER]!.body.split("\n");
/** The text of the paragraph with the caret, before and after the caret. */
const caret = () => {
  const { anchorNode: node, anchorOffset: offset } = getSelection()!;
  const block = (node instanceof Element ? node : node?.parentElement)?.closest("p, h1");
  if (block == null) return undefined;
  const range = document.createRange();
  range.selectNodeContents(block);
  range.setEnd(node!, offset);
  const before = range.toString();
  return [before, block.textContent.slice(before.length)];
};
const inEditor = () => document.activeElement === element("[data-manuscript-editor]");
async function start(fields: object, at: number | "card", prepare: Parameters<typeof open>[1] = () => {}) {
  const workspace = await open(fields, prepare);
  // A page that can scroll, with the text in the middle.
  const space = document.createElement("style");
  space.textContent = "[data-manuscript-editor] { padding-block: 2000px !important; }";
  document.head.append(space);
  onTestFinished(() => { space.remove(); });
  element(".block-proposal")!.scrollIntoView({ block: "center" });
  await frames(2);
  if (at === "card") {
    await userEvent.click(element(".block-proposal-text")!);
    expect(getSelection()!.anchorNode!.parentElement!.closest(".block-proposal")).not.toBeNull();
  } else await applyTrustedInput({ operation: "click_block_end", block: at });
  return workspace;
}
/** Presses the button with the mouse, so the focus stays in the text. */
const press = async (way: Way) => {
  const selector = `[data-proposal-${way}]`;
  await expect.poll(() => element(`${selector}:not(:disabled)`)).not.toBeNull();
  await applyTrustedInput({ operation: "pointer_down", selector });
  await applyTrustedInput({ operation: "pointer_up" });
};
const rests = (workspace: Workspace, text: readonly string[]) => expect.poll(() => [shown(), saved(workspace), workspace.saveState()])
  .toEqual([text, text, "saved"]);

/** The place on the screen of the first paragraph that starts with `word`. */
const topOf = (word: string) => [...document.querySelectorAll<HTMLElement>("[data-manuscript-editor] > p")]
  .find((item) => item.innerText.startsWith(word))!.getBoundingClientRect().top;
/** Presses the button of the decision, and holds the answer of the Server. */
async function held(workspace: Workspace, way: Way) {
  workspace.server.hold(ROUTES[way]);
  await press(way);
  await expect.poll(() => workspace.server.isHeld(ROUTES[way])).toBe(true);
  await frames(5);
}

it.each(Object.keys(KINDS).flatMap((kind) => (["a quick answer", "a held answer", "a new editor part"] as const).map((time) => [kind, time] as const)))(
  "puts the caret where the text goes on after %s, with %s", async (kind, time) => {
    const [fields, at, way, text] = KINDS[kind]!;
    const workspace = await start(fields, at, (server) => {
      server.noSessionState = time === "a new editor part";
      if (!kind.includes("empty")) return;
      const { blocks, ...chapter } = server.texts[CHAPTER]!;
      server.texts[CHAPTER] = { ...chapter, body: "Base\n\nThird",
        blocks: blocks!.map((block) => block.manuscript_block_id === SECOND ? { ...block, text: "" } : block) };
    });
    const before = text.map((item) => item.replace("x", ""));
    const top = topOf(before[0]!);
    if (time === "a quick answer") await press(way);
    else {
      await held(workspace, way);
      workspace.server.release(ROUTES[way]);
    }
    await rests(workspace, before);
    await frames(5);
    expect(inEditor()).toBe(true);
    // The first paragraph that stays does not move, so the view does not scroll.
    expect(Math.abs(topOf(before[0]!) - top)).toBeLessThan(2);
    await userEvent.keyboard("x");
    await rests(workspace, text);
  });

it.each(["接受 of a change", "接受 of a removal", "拒绝 of a change"])("keeps the focus in the message field at the answer of %s", async (kind) => {
  const [fields, at, way, text] = KINDS[kind]!;
  const workspace = await start(fields, at);
  await held(workspace, way);
  const field = element<HTMLTextAreaElement>("textarea")!;
  await userEvent.click(field);
  workspace.server.release(ROUTES[way]);
  await rests(workspace, text.map((item) => item.replace("x", "")));
  await frames(5);
  await userEvent.keyboard("x");
  expect([document.activeElement === field, field.value]).toEqual([true, "x"]);
});

it.each(["接受 of a change", "接受 of a removal", "拒绝 of a change"])("puts the caret at the change with ⌘Z after %s", async (kind) => {
  const [fields, at, way, text] = KINDS[kind]!;
  const workspace = await start(fields, at, (server) => { server.undoEdits = true; });
  await press(way);
  await rests(workspace, text.map((item) => item.replace("x", "")));
  await undo();
  await expect.poll(() => element(".block-proposal")).not.toBeNull();
  await rests(workspace, ["Base", "Second", "Third"]);
  await frames(5);
  expect([inEditor(), caret()]).toEqual([true, ["Second", ""]]);
});

it.each(["the same editor part", "a new editor part"])("puts the caret with ⌘Z after 接受 of a change of the first letters at their end, in %s", async (time) => {
  const workspace = await start(only(part(SECOND, { candidate_text: "Xcond" })), "card", (server) => {
    Object.assign(server, { undoEdits: true, noSessionState: time === "a new editor part" });
  });
  await press("accept");
  await rests(workspace, ["Base", "Xcond", "Third"]);
  await undo();
  await expect.poll(() => element(".block-proposal")).not.toBeNull();
  await rests(workspace, ["Base", "Second", "Third"]);
  await frames(5);
  expect([inEditor(), caret()]).toEqual([true, ["Se", "cond"]]);
});

it("takes a letter before the answer of 接受 of a removal", async () => {
  const [fields, at, way] = KINDS["接受 of a removal"]!;
  const workspace = await start(fields, at);
  await held(workspace, way);
  await userEvent.keyboard("x");
  expect(shown()).toEqual(["Basex", "Third"]);
  workspace.server.release(ROUTES[way]);
  await rests(workspace, ["Basex", "Third"]);
  await userEvent.keyboard("y");
  await rests(workspace, ["Basexy", "Third"]);
});

it("keeps the place at the accepted text over a key that it does not take", async () => {
  const [fields, at, way] = KINDS["接受 of a change"]!;
  const workspace = await start(fields, at);
  await held(workspace, way);
  await userEvent.keyboard("x");
  expect(shown()).toEqual(["Base", "New", "Third"]);
  workspace.server.release(ROUTES[way]);
  await rests(workspace, ["Base", "New", "Third"]);
  await frames(5);
  await userEvent.keyboard("y");
  await rests(workspace, ["Base", "Newy", "Third"]);
});

it("puts the caret at the end of the paragraph when the Server refuses 接受", async () => {
  const [fields, at, way] = KINDS["接受 of a change"]!;
  const workspace = await start(fields, at);
  workspace.server.routes.set(ROUTES.accept, async () => new Response("{}", { status: 400 }));
  await press(way);
  await expect.poll(() => element(".block-proposal")).not.toBeNull();
  await frames(5);
  expect([shown(), caret()]).toEqual([["Base", "Second", "Third"], ["Second", ""]]);
});

// #2655: the author presses the button by the keyboard, or with the focus outside the text, so the button has the focus.
describe("the focus of a pressed button", () => {
  const button = (way: Control) => element<HTMLButtonElement>(`[data-proposal-${way}]`)!;
  const focused = async (way: Control) => {
    await expect.poll(() => element(`[data-proposal-${way}]:not(:disabled)`)).not.toBeNull();
    button(way).focus();
  };
  const BY = {
    Enter: async (way: Control) => { await focused(way); await userEvent.keyboard("{Enter}"); },
    Space: async (way: Control) => { await focused(way); await userEvent.keyboard(" "); },
    "a held Enter": async (way: Control) => { await focused(way); await userEvent.keyboard("{Enter>8/}"); },
    "the mouse from the message field": async (way: Control) => {
      await userEvent.click(element("textarea")!);
      await userEvent.click(button(way));
    },
  };
  it.each((["接受 of a change", "接受 of a removal"] as const).flatMap((kind) =>
    (Object.keys(BY) as (keyof typeof BY)[]).map((by) => [kind, by] as const)))(
    "goes into the text with the caret at the end of the change after %s by %s", async (kind, by) => {
      const [fields, , way, text] = KINDS[kind]!;
      const workspace = await start(fields, 2);
      const before = text.map((item) => item.replace("x", ""));
      const top = topOf(before[0]!);
      await BY[by](way);
      await rests(workspace, before);
      await frames(5);
      expect([inEditor(), Math.abs(topOf(before[0]!) - top) < 2]).toEqual([true, true]);
      await userEvent.keyboard("x");
      await rests(workspace, text);
    });

  const CHANGE = KINDS["拒绝 of a change"]![0];
  it.each([...(Object.keys(BY) as (keyof typeof BY)[]).map((by) => ["拒绝", by, "reject", CHANGE] as const),
    ["撤回", "Enter", "withdraw", { ...CHANGE, ...RECOVERY }] as const])(
    "goes into the text with the caret where the author left it after %s by %s", async (_name, by, control, fields) => {
      const workspace = await start(fields, 2);
      const top = topOf("Base");
      await BY[by](control);
      await rests(workspace, ["Base", "Second", "Third"]);
      await frames(5);
      expect([inEditor(), caret(), Math.abs(topOf("Base") - top) < 2]).toEqual([true, ["Third", ""], true]);
    });

  it("goes into the text at the first of two cards, and Tab goes to the next one", async () => {
    const workspace = await start({ ...only(part(SECOND, {}), part(THIRD, { operation_id: OTHER_PART.operation_id })),
      bundle_policy: "independent" }, 0);
    await BY.Enter("reject");
    await expect.poll(() => document.querySelectorAll(".block-proposal").length).toBe(1);
    await frames(5);
    const text = [inEditor(), caret()];
    await userEvent.keyboard("{Tab}");
    expect([text, document.activeElement!.closest(".block-proposal") !== null, workspace.saveState()])
      .toEqual([[true, ["Base", ""]], true, "saved"]);
  });

  it("stays in the text when the Server refuses the decision and the card comes back", async () => {
    const workspace = await start(KINDS["拒绝 of a change"]![0], 0);
    workspace.server.routes.set(ROUTES.reject, async (init) => jsonResponse(await rejectionAnswer(String(init?.body), keyOf(init),
      SESSION, PROPOSAL, { kind: "refused", reason: "not_eligible" })));
    workspace.server.hold(ROUTES.reject);
    await BY.Enter("reject");
    await expect.poll(() => workspace.server.isHeld(ROUTES.reject)).toBe(true);
    await expect.poll(() => element(".block-proposal")).toBeNull();
    await frames(5);
    const away = [inEditor(), caret()];
    workspace.server.release(ROUTES.reject);
    await expect.poll(() => element(".block-proposal")).not.toBeNull();
    await frames(5);
    expect([away, inEditor(), caret()]).toEqual([[true, ["Base", ""]], true, ["Base", ""]]);
  });
});
