import { beforeAll, expect, it } from "vitest";
import { userEvent } from "vitest/browser";

import proposalFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-proposal.json";
import { applyTrustedInput } from "../support/browser-command-client.ts";
import { acceptanceAnswer, rejectionAnswer, withdrawalAnswer } from "./decision-answer-fixture.ts";
import { AUTHOR_EDITS, CHAPTER_B, CHAPTER_C, P, PROPOSAL, RETURN_C, SWITCH, openWorkspace, seedRun, suggestBlockEdit,
  useArrivalWorkspace } from "./chapter-arrival-harness.ts";
import { BLOCK, CHAPTER, OWNER, PROJECT, jsonResponse } from "./scenario.ts";

// Issue 2562: orders of a decision, a Chapter switch, a command of the tree, and an Author Undo.

useArrivalWorkspace();
beforeAll(async () => {
  const styles = Object.assign(document.createElement("link"),
    { rel: "stylesheet", href: "/src/writing-workspace.css" });
  const loaded = new Promise((resolve, reject) => { styles.onload = resolve; styles.onerror = reject; });
  document.head.append(styles);
  await loaded;
});

type Workspace = Awaited<ReturnType<typeof openWorkspace>>;
type Server = Workspace["server"];
const SCOPE = { owner_user_id: OWNER, project_id: PROJECT };
const SESSION = { partition: { project_scope: SCOPE }, session: { base_snapshot: { chapter_id: CHAPTER } } };
const SECOND = "018f0000-0000-7001-8000-0000000000b2";
const THIRD = "018f0000-0000-7001-8000-0000000000b3";
const READ_B = `GET ${P}/chapters/${CHAPTER_B}`;
const RENAME_B = `PATCH ${P}/chapters/${CHAPTER_B}`;
const PROPOSAL_READ = `GET ${P}/proposals/${PROPOSAL}`;
const R2 = "018f0000-0000-7001-8000-000000256201";
const decisionOf = (path: string) => `POST ${P}/proposals/${PROPOSAL}/${path}`;
const ROUTES = { accept: decisionOf("acceptances"), reject: decisionOf("rejections"), withdraw: decisionOf("withdrawals") };
const CONDITION = "018f0000-0000-7001-8000-000000256202";
const RECOVERY = { condition_refs: [CONDITION], source_condition: { kind: "proposal_recovery_conflict",
  proposal_recovery_conflict_ref: CONDITION } };
const OPERATION = proposalFixture.proposal.operations[0]!;
const TWO = { bundle_policy: "independent", operations: [{ ...OPERATION, manuscript_block_id: BLOCK },
  { ...OPERATION, operation_id: "018f0000-0000-7001-8000-000000256203", manuscript_block_id: SECOND }] };
const wait = (time: number) => new Promise((resolve) => setTimeout(resolve, time));
const element = <Item extends HTMLElement>(selector: string) => document.querySelector<Item>(selector);
const click = async (selector: string) => {
  await expect.poll(() => element(selector)).not.toBeNull();
  await userEvent.click(element(selector)!);
};

/** The decisions apply as on the Server. */
function decides(server: Server) {
  const answers = (name: string, answer: (body: string, key: string) => Promise<unknown>) => {
    server.routes.set(name, async (init) => {
      Reflect.deleteProperty(server.lists, CHAPTER);
      return jsonResponse(await answer(String(init?.body), new Headers(init?.headers).get("idempotency-key") ?? ""));
    });
  };
  answers(ROUTES.reject, (body, key) => rejectionAnswer(body, key, SESSION, PROPOSAL));
  answers(ROUTES.withdraw, (body, key) => withdrawalAnswer(body, key, SESSION,
    { ...proposalFixture.proposal, proposal_id: PROPOSAL }, "valid"));
  answers(ROUTES.accept, (body, key) => {
    server.editElsewhere(CHAPTER);
    const { revision, blocks } = server.texts[CHAPTER]!;
    const next = blocks!.map((block) => block.manuscript_block_id === BLOCK ? { ...block, text: "Accepted" } : block);
    server.texts[CHAPTER] = { ...server.texts[CHAPTER]!, blocks: next, body: next.map(({ text }) => text).join("\n") };
    return acceptanceAnswer(body, key, SESSION, PROPOSAL, { kind: "applied",
      authoritative_commit_id: "018f0000-0000-7001-8000-000000256204",
      authoritative_revision: { revision_id: revision, body: server.texts[CHAPTER]!.body,
        blocks: next.map((block) => ({ ...block, block_kind: "paragraph" })) } as { revision_id: string } });
  });
}
async function open(fields: object | undefined, prepare: (server: Server) => void = () => {}) {
  const blocks = [[BLOCK, "Base"], [SECOND, "Second"], [THIRD, "Third"]].map(([id, text]) =>
    ({ manuscript_block_id: id!, text: text! }));
  const workspace = await openWorkspace((server) => {
    Object.assign(server, { acceptEdits: true, undoEdits: true, undo: true });
    server.texts[CHAPTER] = { ...server.texts[CHAPTER]!, blocks, body: "Base\nSecond\nThird" };
    if (fields !== undefined) suggestBlockEdit(server, fields);
    decides(server);
    prepare(server);
  });
  if (fields !== undefined) await expect.poll(() => element("[data-proposal-reject], [data-proposal-withdraw]")).not.toBeNull();
  return workspace;
}
const inThird = () => applyTrustedInput({ operation: "click_block_end", block: 2 });
const state = (workspace: Workspace) => ({ ...workspace.shown(), save: workspace.saveState(), footer: workspace.footer(),
  buttons: [...document.querySelectorAll("button")].filter((button) => /接受|拒绝|撤回|重试/.test(button.textContent ?? ""))
    .map((button) => `${button.textContent}${button.disabled ? " (off)" : ""}`),
  status: [...document.querySelectorAll("[data-proposal-decision]")].map((item) => item.textContent),
  cards: document.querySelectorAll(".block-proposal").length });
const count = (workspace: Workspace, name: string) => workspace.server.requests.filter((item) => item === name).length;


const typedX = async (workspace: Workspace) => {
  await inThird();
  await userEvent.keyboard("x");
  await expect.poll(() => count(workspace, AUTHOR_EDITS)).toBe(1);
  await expect.poll(workspace.saveState).toBe("saved");
};
/** The page after a decision that the Server resolved: the editor takes input, with no 需要处理 and no retry. */
const READY = { editable: true, save: "saved", retry: false };
/** The page while the Journal has a decision with no known result. */
const OPEN = { editable: false, save: "needs_attention", retry: true };
const ready = (workspace: Workspace) => { const { editable, save, buttons } = state(workspace);
  return { editable, save, retry: buttons.some((text) => text.startsWith("重试")) }; };
const cards = () => document.querySelectorAll(".block-proposal").length;
const retry = (text: string, place: "card" | "status line") => [...document.querySelectorAll<HTMLButtonElement>("button")]
  .find((button) => button.textContent === text
    && (button.closest("[data-manuscript-editor]") !== null) === (place === "card"));
/** Types in the last paragraph, and gives its text and the Author Edits that went out for it. */
async function takesInput(workspace: Workspace) {
  const before = count(workspace, AUTHOR_EDITS);
  await inThird().catch(() => {});
  await userEvent.keyboard("w");
  await wait(700);
  return [workspace.shown().body.endsWith("w"), count(workspace, AUTHOR_EDITS) - before];
}
/** One part is rejected on the Server, and the other part stays open. */
function rejectsOnePart(server: Server, held?: (() => void)[]) {
  let resolved = false;
  const read = server.routes.get(PROPOSAL_READ)!;
  const control = { hold: false };
  server.routes.set(PROPOSAL_READ, async (init) => {
    const answer = await (await read(init) as Response).json() as { proposal: { operations: object[] } };
    if (resolved) Object.assign(answer.proposal.operations[0]!, { resolution: "rejected" });
    if (control.hold && held !== undefined) await new Promise<void>((resolve) => { held.push(resolve); });
    return jsonResponse(answer);
  });
  server.routes.set(ROUTES.reject, async (init) => {
    resolved = true;
    return jsonResponse(await rejectionAnswer(String(init?.body), new Headers(init?.headers).get("idempotency-key") ?? "",
      SESSION, PROPOSAL));
  });
  return control;
}

// Row 1.
it.each(["reject", "accept", "withdraw"] as const)(
  "row 1: Chapter B takes input after the answer of %s that the author clicked during the switch of a search result", async (control) => {
    const workspace = await open(control === "withdraw" ? RECOVERY : {});
    const { server } = workspace;
    await click("[data-search-toggle]");
    await userEvent.keyboard("Beta");
    server.hold(READ_B);
    await click("[data-search-match]");
    await expect.poll(() => server.isHeld(READ_B)).toBe(true);
    server.holdAnswer(ROUTES[control]);
    await click(`[data-proposal-${control}]`);
    await expect.poll(() => server.isHeld(ROUTES[control])).toBe(true);
    server.release(READ_B);
    await expect.poll(() => workspace.shown().title).toBe("Chapter B");
    if (control !== "withdraw") await expect.poll(() => ready(workspace)).toEqual(OPEN);
    server.release(ROUTES[control]);
    await expect.poll(() => [workspace.shown().title, ready(workspace)]).toEqual(["Chapter B", READY]);
    expect(count(workspace, ROUTES[control])).toBe(1);
  });

// Row 2.
const WAITS = "请等这次操作完成。";
const alert = (workspace: Workspace) => workspace.shown().alert;
it.each(["the contents", "a search result"])("row 2: a click in %s during 拒绝 says that the operation runs", async (place) => {
  const workspace = await open({});
  const { server } = workspace;
  if (place === "a search result") {
    await click("[data-search-toggle]");
    await userEvent.keyboard("Beta");
    await expect.poll(() => element("[data-search-match]")).not.toBeNull();
  }
  server.holdAnswer(ROUTES.reject);
  await click("[data-proposal-reject]");
  await expect.poll(() => server.isHeld(ROUTES.reject)).toBe(true);
  if (place === "the contents") await userEvent.click(workspace.button(CHAPTER_B));
  else await click("[data-search-match]");
  await expect.poll(() => alert(workspace)).toBe(`无法切换章节：${WAITS}`);
  // The decision runs, so nothing needs the author.
  expect(workspace.saveState()).toBe("saved");
  server.release(ROUTES.reject);
  await expect.poll(() => ready(workspace)).toEqual(READY);
  expect([count(workspace, SWITCH), await takesInput(workspace)]).toEqual([0, [true, 1]]);
});
it.each(["accept", "withdraw"] as const)("row 2: the page has no 需要处理 after the answer of %s with a click on another Chapter before it", async (control) => {
  const workspace = await open(control === "withdraw" ? RECOVERY : {});
  const { server } = workspace;
  server.holdAnswer(ROUTES[control]);
  await click(`[data-proposal-${control}]`);
  await expect.poll(() => server.isHeld(ROUTES[control])).toBe(true);
  await userEvent.click(workspace.button(CHAPTER_B));
  // The switch does not wait for the answer of a 撤回.
  if (control === "accept") await expect.poll(() => alert(workspace)).toBe(`无法切换章节：${WAITS}`);
  else await expect.poll(() => workspace.shown().title).toBe("Chapter B");
  server.release(ROUTES[control]);
  await expect.poll(() => ready(workspace)).toEqual(READY);
});
it.each(["accept", "type"])("row 2: the other candidate takes %s after that", async (act) => {
  const workspace = await open(TWO, (server) => { rejectsOnePart(server); });
  const { server } = workspace;
  server.holdAnswer(ROUTES.reject);
  await click("[data-proposal-reject]");
  await expect.poll(() => server.isHeld(ROUTES.reject)).toBe(true);
  await userEvent.click(workspace.button(CHAPTER_B));
  await expect.poll(() => alert(workspace)).toBeDefined();
  server.release(ROUTES.reject);
  await expect.poll(() => [cards(), workspace.shown().editable]).toEqual([1, true]);
  if (act === "accept") {
    await expect.poll(() => element<HTMLButtonElement>("[data-proposal-accept]")?.disabled).toBe(false);
    await click("[data-proposal-accept]");
    await expect.poll(() => count(workspace, ROUTES.accept)).toBe(1);
  } else {
    await userEvent.click(element(".block-proposal-text")!);
    await userEvent.keyboard("Q");
    await expect.poll(() => element(".block-proposal-text")!.textContent).toContain("Q");
  }
});
it.each(["a removal of Chapter C", "a return to a candidate"])("row 2: %s during 拒绝 says that the operation runs", async (act) => {
  const removes = act.startsWith("a removal");
  const workspace = await open({}, (server) => {
    if (removes) return;
    seedRun(server, CHAPTER_C, [RETURN_C]);
    // The candidate comes from that Run.
    const run = "018f0000-0000-7001-8000-000000000472";
    for (const [key, value] of Object.entries({ ...sessionStorage })) {
      sessionStorage.setItem(key, String(value).replaceAll(server.run!.run_id, run));
    }
    server.run = { ...server.run!, run_id: run };
  });
  const { server } = workspace;
  if (removes) {
    await click(`[data-chapter-menu="${CHAPTER_C}"]`);
    await click(`[data-delete-chapter="${CHAPTER_C}"]`);
    await expect.poll(() => element(`[data-confirm-delete-chapter="${CHAPTER_C}"]`)).not.toBeNull();
  }
  await expect.poll(() => element<HTMLButtonElement>("[data-proposal-reject]")?.disabled).toBe(false);
  server.holdAnswer(ROUTES.reject);
  element("[data-proposal-reject]")!.click();
  await expect.poll(() => server.isHeld(ROUTES.reject)).toBe(true);
  element(removes ? `[data-confirm-delete-chapter="${CHAPTER_C}"]` : "[data-proposal-return]")!.click();
  await expect.poll(() => alert(workspace)).toBe(`无法${removes ? "删除" : "切换"}章节：${WAITS}`);
  server.release(ROUTES.reject);
  await expect.poll(() => ready(workspace)).toEqual(READY);
});

// The same news for a stored 拒绝 with no known result.
it("asks for the retry at a switch, and takes away 需要处理 after a 重试拒绝 that the Server resolved", async () => {
  let lost = true;
  const workspace = await open({}, (server) => {
    const answer = server.routes.get(ROUTES.reject)!;
    server.routes.set(ROUTES.reject, (init) => {
      if (lost) throw new TypeError("Failed to fetch");
      return answer(init);
    });
  });
  await click("[data-proposal-reject]");
  await expect.poll(() => ready(workspace)).toEqual(OPEN);
  // Nothing runs, so only the retry lets the switch go.
  await userEvent.click(workspace.button(CHAPTER_B));
  await expect.poll(() => alert(workspace)).toBe("无法切换章节：请先重试未确认的操作。");
  lost = false;
  await userEvent.click(retry("重试拒绝", "status line")!);
  await expect.poll(() => ready(workspace)).toEqual(READY);
  expect(await takesInput(workspace)).toEqual([true, 1]);
});

// Row 3.
it("row 3: a rejected part does not show again by the answer of a read from before the click", async () => {
  const held: (() => void)[] = [];
  let control!: { hold: boolean };
  const workspace = await open(TWO, (server) => { control = rejectsOnePart(server, held); });
  control.hold = true;
  await typedX(workspace);
  await expect.poll(() => held.length).toBe(1);
  const reads = count(workspace, PROPOSAL_READ);
  control.hold = false;
  await click("[data-proposal-reject]");
  await expect.poll(cards).toBe(1);
  // The settlement starts a read of its own.
  await expect.poll(() => count(workspace, PROPOSAL_READ)).toBe(reads + 1);
  let most = 0;
  const seen = new MutationObserver(() => { most = Math.max(most, cards()); });
  seen.observe(document.body, { subtree: true, childList: true });
  for (const release of held.splice(0)) release();
  await wait(500);
  seen.disconnect();
  expect([most <= 1, cards(), count(workspace, ROUTES.reject)]).toEqual([true, 1, 1]);
});

const later = (server: Server) => {
  suggestBlockEdit(server, { revision_id: R2, candidate_text: "Later text.",
    operations: [{ ...OPERATION, manuscript_block_id: BLOCK, candidate_text: "Later text." }] });
  server.lists[CHAPTER] = R2;
};
// Row 6.
it.each(["card", "status line"] as const)("row 6: 重试接受 of the %s sends the stored command after a later Revision", async (place) => {
  const sent: [string | null, unknown][] = [];
  const workspace = await open({}, (server) => {
    server.routes.set(ROUTES.accept, async (init) => {
      const key = new Headers(init?.headers).get("idempotency-key");
      sent.push([key, JSON.parse(String(init?.body))]);
      if (sent.length === 1) {
        later(server);
        return jsonResponse({ schema_id: "storyos.problem.v1", code: "project_store_unavailable", message: "No." }, 503);
      }
      return jsonResponse(await acceptanceAnswer(String(init?.body), key ?? "", SESSION, PROPOSAL,
        { kind: "refused", reason: "stale_proposal_revision" }));
    });
  });
  await click("[data-proposal-accept]");
  await expect.poll(() => element(".block-proposal")?.textContent).toContain("Later text.");
  await expect.poll(() => retry("重试接受", place)?.disabled).toBe(false);
  workspace.server.holdAnswer(ROUTES.accept);
  await userEvent.click(retry("重试接受", place)!);
  await expect.poll(() => workspace.server.isHeld(ROUTES.accept)).toBe(true);
  // The stored command has the earlier text, so the later text does not show as accepted.
  expect(state(workspace)).toMatchObject({ body: "Base\nSecond\nThird", cards: 1 });
  workspace.server.release(ROUTES.accept);
  await expect.poll(() => [ready(workspace), state(workspace).status]).toEqual([READY, ["候选文字已变化。请检查当前版本。"]]);
  expect([sent.length, sent[1]]).toEqual([2, sent[0]]);
});
it("row 6: 重试接受 on the card of the other part sends the stored command and shows only its part as accepted", async () => {
  const sent: string[] = [];
  const workspace = await open(TWO, (server) => {
    const answer = server.routes.get(ROUTES.accept)!;
    server.routes.set(ROUTES.accept, (init) => {
      sent.push(`${new Headers(init?.headers).get("idempotency-key")} ${String(init?.body)}`);
      // The call sends the command one more time after a lost answer.
      if (sent.length < 3) throw new TypeError("Failed to fetch");
      return answer(init);
    });
  });
  const retries = () => [...document.querySelectorAll<HTMLButtonElement>(".block-proposal button")]
    .filter((button) => button.textContent === "重试接受" && !button.disabled);
  await click("[data-proposal-accept]");
  await expect.poll(() => retries().length).toBe(2);
  workspace.server.holdAnswer(ROUTES.accept);
  await userEvent.click(retries()[1]!);
  await expect.poll(() => workspace.server.isHeld(ROUTES.accept)).toBe(true);
  // The first paragraph is the one of the stored part.
  expect([document.querySelectorAll("[data-accepted-text]").length,
    workspace.editor().firstElementChild?.querySelector("[data-accepted-text]") != null, cards()]).toEqual([1, true, 1]);
  workspace.server.release(ROUTES.accept);
  await expect.poll(() => [ready(workspace), workspace.shown().body]).toEqual([READY, "Accepted\nSecond\nThird"]);
  expect([sent.length, new Set(sent).size]).toEqual([3, 1]);
});
