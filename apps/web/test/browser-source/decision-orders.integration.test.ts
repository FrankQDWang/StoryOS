import { afterEach, beforeAll, expect, it } from "vitest";
import { userEvent } from "vitest/browser";

import proposalFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-proposal.json";
import { applyTrustedInput } from "../support/browser-command-client.ts";
import { acceptanceAnswer, rejectionAnswer, withdrawalAnswer } from "./decision-answer-fixture.ts";
import { AUTHOR_EDITS, CHAPTER_B, CHAPTER_C, P, PROPOSAL, READ_B, RETURN_C, SWITCH, VOLUME, openWorkspace, seedRun,
  suggestBlockEdit, useArrivalWorkspace } from "./chapter-arrival-harness.ts";
import { BLOCK, CHAPTER, OWNER, PROJECT, jsonResponse } from "./scenario.ts";

// Issue 2562: orders of a decision, a Chapter switch, a removal of the tree, and a read of the Proposal.

useArrivalWorkspace();
beforeAll(async () => {
  const styles = Object.assign(document.createElement("link"),
    { rel: "stylesheet", href: "/src/writing-workspace.css" });
  const loaded = new Promise((resolve, reject) => { styles.onload = resolve; styles.onerror = reject; });
  document.head.append(styles);
  await loaded;
});

// A decision that a failed test held keeps its Web Lock, so the next test cannot decide.
let releaseAll = () => {};
afterEach(() => { releaseAll(); });

type Workspace = Awaited<ReturnType<typeof openWorkspace>>;
type Server = Workspace["server"];
type Control = "accept" | "reject" | "withdraw";
type Answer = (init?: RequestInit) => Response | Promise<Response>;
type Inspect = typeof proposalFixture.proposal;
const SCOPE = { owner_user_id: OWNER, project_id: PROJECT };
const SESSION = { partition: { project_scope: SCOPE }, session: { base_snapshot: { chapter_id: CHAPTER } } };
const SECOND = "018f0000-0000-7001-8000-0000000000b2";
const THIRD = "018f0000-0000-7001-8000-0000000000b3";
const PROPOSAL_READ = `GET ${P}/proposals/${PROPOSAL}`;
const R2 = "018f0000-0000-7001-8000-000000256201";
const decisionOf = (path: string) => `POST ${P}/proposals/${PROPOSAL}/${path}`;
const ROUTES = { accept: decisionOf("acceptances"), reject: decisionOf("rejections"), withdraw: decisionOf("withdrawals") };
const CONDITION = "018f0000-0000-7001-8000-000000256202";
const RECOVERY = { condition_refs: [CONDITION], source_condition: { kind: "proposal_recovery_conflict",
  proposal_recovery_conflict_ref: CONDITION } };
const FIRST_PART = { ...proposalFixture.proposal.operations[0]!, manuscript_block_id: BLOCK, candidate_text: "First new." };
const OTHER_PART = { ...FIRST_PART, operation_id: "018f0000-0000-7001-8000-000000256203", manuscript_block_id: SECOND,
  candidate_text: "Second new." };
const ONE = { candidate_text: FIRST_PART.candidate_text, operations: [FIRST_PART] };
const TWO = { ...ONE, operations: [FIRST_PART, OTHER_PART] };
const element = <Item extends HTMLElement>(selector: string) => document.querySelector<Item>(selector);
const click = async (selector: string) => {
  await expect.poll(() => element(`${selector}:not(:disabled)`)).not.toBeNull();
  await userEvent.click(element(selector)!);
};
const keyOf = (init?: RequestInit) => new Headers(init?.headers).get("idempotency-key") ?? "";
const lostAnswer = () => { throw new TypeError("Failed to fetch"); };

/**
 * The open Proposal of Chapter A, and its decisions as on the Server (crates/storyos-adapter-postgres/src:
 * accept_proposal.rs, reject_proposal_operations.rs, withdraw_proposal.rs): a decision settles only its Operations and
 * keeps the Proposal Revision, and the list has the Proposal while an Operation is pending.
 */
function suggest(server: Server, fields: object) {
  suggestBlockEdit(server, fields);
  const read = server.routes.get(PROPOSAL_READ)!;
  const ended = new Map<string, "applied" | "rejected">();
  let closure = "open";
  const proposal = async () => {
    const answer = await (await read(undefined) as Response).json() as { proposal: Inspect };
    const operations = answer.proposal.operations.map((operation) => {
      const resolution = ended.get(operation.operation_id);
      return resolution === undefined ? operation : { ...operation, resolution, reservation_state: "resolved" };
    });
    return { ...answer, proposal: { ...answer.proposal, closure, operations,
      operation_resolution: operations[0]!.resolution, reservation_state: operations[0]!.reservation_state } };
  };
  const settle = async (ids: readonly string[], resolution: "applied" | "rejected") => {
    for (const id of ids) ended.set(id, resolution);
    if ((await proposal()).proposal.operations.every((item) => item.resolution !== "pending")) {
      Reflect.deleteProperty(server.lists, CHAPTER);
    }
  };
  server.routes.set(PROPOSAL_READ, async () => jsonResponse(await proposal()));
  server.routes.set(ROUTES.reject, async (init) => {
    const body = String(init?.body);
    await settle((JSON.parse(body) as { reject_proposal_operations_input: { selected_pending_operation_ids: string[] } })
      .reject_proposal_operations_input.selected_pending_operation_ids, "rejected");
    return jsonResponse(await rejectionAnswer(body, keyOf(init), SESSION, PROPOSAL));
  });
  server.routes.set(ROUTES.withdraw, async (init) => {
    closure = "withdrawn";
    Reflect.deleteProperty(server.lists, CHAPTER);
    return jsonResponse(await withdrawalAnswer(String(init?.body), keyOf(init), SESSION,
      { ...proposalFixture.proposal, proposal_id: PROPOSAL }, "valid"));
  });
  server.routes.set(ROUTES.accept, async (init) => {
    const body = String(init?.body);
    const ids = (JSON.parse(body) as { accept_proposal_input: { selected_operation_ids: string[] } })
      .accept_proposal_input.selected_operation_ids;
    const selected = (await proposal()).proposal.operations.filter((item) => ids.includes(item.operation_id));
    await settle(ids, "applied");
    server.editElsewhere(CHAPTER);
    const { revision, blocks } = server.texts[CHAPTER]!;
    const next = blocks!.map((block) => ({ ...block, text: selected.find((item) =>
      item.manuscript_block_id === block.manuscript_block_id)?.candidate_text ?? block.text }));
    const text = next.map((block) => block.text).join("\n");
    server.texts[CHAPTER] = { ...server.texts[CHAPTER]!, blocks: next, body: text };
    return jsonResponse(await acceptanceAnswer(body, keyOf(init), SESSION, PROPOSAL, { kind: "applied",
      authoritative_commit_id: "018f0000-0000-7001-8000-000000256204",
      authoritative_revision: { revision_id: revision, body: text,
        blocks: next.map((block) => ({ ...block, block_kind: "paragraph" })) } as { revision_id: string } }));
  });
}
/** Puts `answer` in the place of the answer of a route. It gets the answer from before. */
const reroute = (server: Server, name: string, answer: (before: Answer, init?: RequestInit) => Response | Promise<Response>) => {
  const before = server.routes.get(name) as Answer;
  server.routes.set(name, (init) => answer(before, init));
};
async function open(fields: object, prepare: (server: Server) => void = () => {}) {
  const blocks = [[BLOCK, "Base"], [SECOND, "Second"], [THIRD, "Third"]].map(([id, text]) =>
    ({ manuscript_block_id: id!, text: text! }));
  const workspace = await openWorkspace((server) => {
    server.acceptEdits = true;
    server.texts[CHAPTER] = { ...server.texts[CHAPTER]!, blocks, body: "Base\nSecond\nThird" };
    suggest(server, fields);
    prepare(server);
    releaseAll = () => { for (const name of Object.values(ROUTES)) if (server.isHeld(name)) server.release(name); };
  });
  await expect.poll(() => element("[data-proposal-reject], [data-proposal-withdraw]")).not.toBeNull();
  return workspace;
}
const count = (names: readonly string[], name: string) => names.filter((item) => item === name).length;
const sends = (workspace: Workspace, name: string) => count(workspace.server.requests, name);
/** Clicks the control of a decision, and holds the answer of the Server. */
async function decide(workspace: Workspace, control: Control) {
  workspace.server.holdAnswer(ROUTES[control]);
  await click(`[data-proposal-${control}]`);
  await expect.poll(() => workspace.server.isHeld(ROUTES[control])).toBe(true);
}
/** Gives the held answer, and waits until the page has it. */
async function answer(workspace: Workspace, control: Control) {
  const before = count(workspace.server.answered, ROUTES[control]);
  workspace.server.release(ROUTES[control]);
  await expect.poll(() => count(workspace.server.answered, ROUTES[control])).toBe(before + 1);
}
const buttons = (text: string, place: "card" | "status line") => [...document.querySelectorAll<HTMLButtonElement>("button")]
  .filter((button) => button.textContent === text && !button.disabled
    && (button.closest("[data-manuscript-editor]") !== null) === (place === "card"));
const retries = () => [...document.querySelectorAll("button")].filter((button) => button.textContent?.startsWith("重试")).length;
/** The Operations of the cards on the page. */
const cards = () => [...document.querySelectorAll("[data-proposal-operation-id].block-proposal")]
  .map((card) => card.getAttribute("data-proposal-operation-id"));
/** The page after a decision that the Server resolved: the editor takes input, with no 需要处理 and no retry. */
const READY = { editable: true, save: "saved", retries: 0 };
const page = (workspace: Workspace) => ({ editable: workspace.shown().editable, save: workspace.saveState(), retries: retries() });
/** Types at the end of a paragraph. The text shows it, and one Author Edit saves it. */
async function takesInput(workspace: Workspace, block = 2) {
  await expect.poll(() => page(workspace)).toEqual(READY);
  const before = count(workspace.server.answered, AUTHOR_EDITS);
  await applyTrustedInput({ operation: "click_block_end", block });
  await userEvent.keyboard("w");
  await expect.poll(() => count(workspace.server.answered, AUTHOR_EDITS)).toBe(before + 1);
  await expect.poll(workspace.saveState).toBe("saved");
  expect(workspace.shown().body.split("\n")[block]).toMatch(/w$/);
}
const WAITS = "请等这次操作完成。";
const RETRY_FIRST = "无法切换章节：请先重试未确认的操作。";
const alert = (workspace: Workspace) => workspace.shown().alert;
/** Asks to remove Chapter C or the volume, and answers the question. */
async function remove(kind: "chapter" | "volume") {
  const id = kind === "chapter" ? CHAPTER_C : VOLUME;
  await click(`[data-${kind === "chapter" ? "chapter-menu" : "create-chapter-menu"}="${id}"]`);
  await click(`[data-delete-${kind}="${id}"]`);
  await click(`[data-confirm-delete-${kind}="${id}"]`);
}

// Row 1, and a decision that waits for its answer after a change of the editor part.
/** The author clicks `control` in Chapter A during the switch of a search result, and Chapter B shows. */
async function decidesInTheSwitch(control: Control) {
  const workspace = await open(control === "withdraw" ? { ...ONE, ...RECOVERY } : ONE);
  await click("[data-search-toggle]");
  await userEvent.keyboard("Beta");
  workspace.server.hold(READ_B);
  await click("[data-search-match]");
  await expect.poll(() => workspace.server.isHeld(READ_B)).toBe(true);
  await decide(workspace, control);
  workspace.server.release(READ_B);
  await expect.poll(() => workspace.shown().title).toBe("Chapter B");
  return workspace;
}
it.each(["reject", "accept", "withdraw"] as const)(
  "row 1: Chapter B takes input after the answer of %s that the author clicked in the switch", async (control) => {
    const workspace = await decidesInTheSwitch(control);
    // The Server did not answer, so the author has nothing to send again.
    if (control !== "withdraw") await expect.poll(workspace.saveState).toBe("needs_attention");
    expect(retries()).toBe(0);
    await answer(workspace, control);
    await takesInput(workspace, 0);
    expect([workspace.shown().title, sends(workspace, ROUTES[control])]).toEqual(["Chapter B", 1]);
  });
it.each((["reject", "accept"] as const).flatMap((control) => ["a switch", "a removal"].map((act) => [control, act] as const)))(
  "says in Chapter B that the operation runs while %s of Chapter A waits: %s", async (control, act) => {
    const workspace = await decidesInTheSwitch(control);
    await expect.poll(workspace.saveState).toBe("needs_attention");
    await click("[data-search-close]");
    if (act === "a switch") await userEvent.click(workspace.button(CHAPTER_C));
    else await remove("chapter");
    await expect.poll(() => alert(workspace)).toBe(`无法${act === "a switch" ? "切换" : "删除"}章节：${WAITS}`);
    expect(retries()).toBe(0);
    await answer(workspace, control);
    await takesInput(workspace, 0);
    // The decision ended, so the switch goes.
    await userEvent.click(workspace.button(CHAPTER_C));
    await expect.poll(() => workspace.shown().title).toBe("Chapter C");
  });
it("takes the candidate away in a new part of Chapter A at the answer of its 撤回", async () => {
  const workspace = await open({ ...ONE, ...RECOVERY });
  await decide(workspace, "withdraw");
  await userEvent.click(workspace.button(CHAPTER_B));
  await expect.poll(() => workspace.shown().title).toBe("Chapter B");
  // The fake settles at the request. The Server has the state from before until its answer.
  suggestBlockEdit(workspace.server, { ...ONE, ...RECOVERY });
  await userEvent.click(workspace.button(CHAPTER));
  await expect.poll(() => [workspace.shown().title, cards()]).toEqual(["Chapter A", [FIRST_PART.operation_id]]);
  await expect.poll(() => element<HTMLButtonElement>("[data-proposal-withdraw]")?.disabled ?? true).toBe(true);
  expect(retries()).toBe(0);
  Reflect.deleteProperty(workspace.server.lists, CHAPTER);
  reroute(workspace.server, PROPOSAL_READ, async (before) => {
    const read = await (await before()).json() as { proposal: object };
    return jsonResponse({ ...read, proposal: { ...read.proposal, closure: "withdrawn" } });
  });
  await answer(workspace, "withdraw");
  await expect.poll(cards).toEqual([]);
  await takesInput(workspace);
});

// Row 2.
it.each(["the contents", "a search result"])("row 2: a click in %s during 拒绝 says that the operation runs", async (place) => {
  const workspace = await open(ONE);
  if (place === "a search result") {
    await click("[data-search-toggle]");
    await userEvent.keyboard("Beta");
    await expect.poll(() => element("[data-search-match]")).not.toBeNull();
  }
  await decide(workspace, "reject");
  if (place === "the contents") await userEvent.click(workspace.button(CHAPTER_B));
  else await click("[data-search-match]");
  await expect.poll(() => alert(workspace)).toBe(`无法切换章节：${WAITS}`);
  // The decision runs, so nothing needs the author.
  expect(workspace.saveState()).toBe("saved");
  await answer(workspace, "reject");
  await takesInput(workspace);
  expect(sends(workspace, SWITCH)).toBe(0);
});
it.each(["accept", "withdraw"] as const)("row 2: the page has no 需要处理 after the answer of %s with a click on another Chapter before it", async (control) => {
  const workspace = await open(control === "withdraw" ? { ...ONE, ...RECOVERY } : ONE);
  await decide(workspace, control);
  await userEvent.click(workspace.button(CHAPTER_B));
  // The switch does not wait for the answer of a 撤回.
  if (control === "accept") await expect.poll(() => alert(workspace)).toBe(`无法切换章节：${WAITS}`);
  else await expect.poll(() => workspace.shown().title).toBe("Chapter B");
  await answer(workspace, control);
  if (control === "accept") await expect.poll(() => workspace.shown().body).toBe("First new.\nSecond\nThird");
  await takesInput(workspace, control === "accept" ? 2 : 0);
});
it.each(["accept", "type"])("row 2: the other candidate takes %s after that", async (act) => {
  const workspace = await open(TWO);
  await decide(workspace, "reject");
  await userEvent.click(workspace.button(CHAPTER_B));
  await expect.poll(() => alert(workspace)).toBe(`无法切换章节：${WAITS}`);
  await answer(workspace, "reject");
  await expect.poll(() => [cards(), page(workspace)]).toEqual([[OTHER_PART.operation_id], READY]);
  if (act === "accept") {
    await click("[data-proposal-accept]");
    await expect.poll(() => [cards(), workspace.shown().body]).toEqual([[], "Base\nSecond new.\nThird"]);
  } else {
    await userEvent.click(element(".block-proposal-text")!);
    await userEvent.keyboard("Q");
    await expect.poll(() => element(".block-proposal-text")!.textContent).toContain("Q");
  }
});
/** The candidate comes from a Run whose result has a return to Chapter C. */
const withReturn = (server: Server) => {
  seedRun(server, CHAPTER_C, [RETURN_C]);
  const run = "018f0000-0000-7001-8000-000000000472";
  for (const [key, value] of Object.entries({ ...sessionStorage })) {
    sessionStorage.setItem(key, String(value).replaceAll(server.run!.run_id, run));
  }
  server.run = { ...server.run!, run_id: run };
};
const ACTS = [["a removal of a Chapter", "无法删除章节"], ["a removal of a volume", "无法删除卷"],
  ["a return to a candidate", "无法切换章节"]] as const;
const doAct = (act: typeof ACTS[number][0]) => act === "a return to a candidate" ? click("[data-proposal-return]")
  : remove(act === "a removal of a volume" ? "volume" : "chapter");
it.each(ACTS)("row 2: %s during 拒绝 says that the operation runs", async (act, refusal) => {
  const workspace = await open(ONE, act === "a return to a candidate" ? withReturn : undefined);
  await decide(workspace, "reject");
  await doAct(act);
  await expect.poll(() => alert(workspace)).toBe(`${refusal}：${WAITS}`);
  await answer(workspace, "reject");
  await takesInput(workspace);
});

// A stored decision with no known result.
/** The answers of the first `lost` requests of a decision do not arrive. */
const loses = (control: Control, lost: number) => (server: Server) => {
  reroute(server, ROUTES[control], (before, init) => (lost -= 1) >= 0 ? lostAnswer() : before(init));
};
/** The call sends its command one more time after a lost answer. */
const TWICE = 2;
it.each([["a switch", RETRY_FIRST], ...ACTS.map(([act, refusal]) =>
  [act, act === "a return to a candidate" ? RETRY_FIRST : `${refusal}。`] as const)] as const)(
  "refuses %s after a 拒绝 with no known result, and takes input after 重试拒绝", async (act, refusal) => {
    const workspace = await open(ONE, (server) => {
      if (act === "a return to a candidate") withReturn(server);
      loses("reject", TWICE)(server);
    });
    await click("[data-proposal-reject]");
    await expect.poll(() => [workspace.saveState(), buttons("重试拒绝", "status line").length]).toEqual(["needs_attention", 1]);
    if (act === "a switch") await userEvent.click(workspace.button(CHAPTER_B));
    else await doAct(act);
    await expect.poll(() => alert(workspace)).toBe(refusal);
    await userEvent.click(buttons("重试拒绝", "status line")[0]!);
    await takesInput(workspace);
    expect(cards()).toEqual([]);
  });
it("takes input after a load whose check settles an Acceptance that the Server refused", async () => {
  let correlation: string | undefined;
  const workspace = await open(ONE, (server) => {
    reroute(server, ROUTES.accept, (_before, init) => {
      correlation = (JSON.parse(String(init?.body)) as { accept_proposal_input: { correlation_id: string } })
        .accept_proposal_input.correlation_id;
      return lostAnswer();
    });
  });
  await click("[data-proposal-accept]");
  await expect.poll(() => buttons("重试接受", "status line").length).toBe(1);
  const { partition } = workspace.workspace();
  reroute(workspace.server, PROPOSAL_READ, async (before) => {
    const read = await (await before()).json() as { proposal: object };
    return jsonResponse({ ...read, proposal: { ...read.proposal, latest_acceptance_refusal: { kind: "present",
      refusal_id: "018f0000-0000-7001-8000-000000256205", correlation_id: correlation, reason: "invalid_challenge",
      boundary: "challenge", command_schema: "storyos.command.accept-proposal.request.v1",
      refusal_profile_revision: "storyos.acceptance-refusal.fixed-fields.v1",
      client_contract_revision: partition.client_contract_revision,
      security_policy_revision: partition.security_policy_revision,
      limit_profile_revision: partition.limit_profile_revision,
      challenge_rate_policy_revision: "storyos.project-command-challenge-rate.fixed-window.v1",
      recorded_at: "2026-12-09T08:00:00.000Z" } } });
  });
  await workspace.reload();
  await expect.poll(() => element("[data-proposal-decision]")?.textContent).toBe("上次接受请求已被拒绝，候选文字仍保留。");
  await takesInput(workspace);
  expect([cards(), sends(workspace, ROUTES.accept)]).toEqual([[FIRST_PART.operation_id], TWICE]);
});

// Row 3.
it("row 3: a rejected part does not show again by the answer of a read from before the click", async () => {
  const held: (() => void)[] = [];
  let holds = false;
  const workspace = await open(TWO, (server) => {
    reroute(server, PROPOSAL_READ, async (before) => {
      const read = await before();
      if (holds) await new Promise<void>((resolve) => { held.push(resolve); });
      return read;
    });
  });
  // The save of an Author Edit starts a read of the Proposal.
  holds = true;
  await takesInput(workspace);
  await expect.poll(() => held.length).toBe(1);
  holds = false;
  await click(`[data-proposal-operation-id="${FIRST_PART.operation_id}"] [data-proposal-reject]`);
  await expect.poll(cards).toEqual([OTHER_PART.operation_id]);
  const seen = new Set<string | null>();
  const record = new MutationObserver(() => { for (const id of cards()) seen.add(id); });
  record.observe(document.body, { subtree: true, childList: true });
  const answered = count(workspace.server.answered, PROPOSAL_READ);
  held[0]!();
  await expect.poll(() => count(workspace.server.answered, PROPOSAL_READ)).toBeGreaterThan(answered);
  // The next save reads the Proposal again, so the page has the held answer before it.
  await takesInput(workspace);
  await expect.poll(cards).toEqual([OTHER_PART.operation_id]);
  record.disconnect();
  expect([seen.has(FIRST_PART.operation_id), sends(workspace, ROUTES.reject)]).toEqual([false, 1]);
});

// Row 6.
const accepted = () => [...document.querySelectorAll("[data-accepted-text]")].map((item) => item.textContent);
it.each(["card", "status line"] as const)("row 6: 重试接受 of the %s sends the stored command and shows its part as accepted", async (place) => {
  const sent: string[] = [];
  const workspace = await open(TWO, (server) => {
    loses("accept", TWICE)(server);
    reroute(server, ROUTES.accept, (before, init) => { sent.push(`${keyOf(init)} ${String(init?.body)}`); return before(init); });
  });
  await click(`[data-proposal-operation-id="${FIRST_PART.operation_id}"] [data-proposal-accept]`);
  await expect.poll(() => buttons("重试接受", "status line").length).toBe(1);
  // The stored command is of the first part, so the card of the other part has no retry.
  await expect.poll(() => [cards(), buttons("重试接受", "card").map((button) =>
    button.closest("[data-proposal-operation-id]")!.getAttribute("data-proposal-operation-id"))])
    .toEqual([[FIRST_PART.operation_id, OTHER_PART.operation_id], [FIRST_PART.operation_id]]);
  workspace.server.holdAnswer(ROUTES.accept);
  await userEvent.click(buttons("重试接受", place)[0]!);
  await expect.poll(() => workspace.server.isHeld(ROUTES.accept)).toBe(true);
  expect([accepted(), cards()]).toEqual([["First new."], [OTHER_PART.operation_id]]);
  await answer(workspace, "accept");
  await expect.poll(() => [page(workspace), workspace.shown().body, cards()])
    .toEqual([READY, "First new.\nSecond\nThird", [OTHER_PART.operation_id]]);
  expect([sent.length, new Set(sent).size]).toEqual([3, 1]);
});
it.each(["", " and a load of the page"])("row 6: 重试接受 sends the stored command after a later Revision%s", async (loads) => {
  const sent: string[] = [];
  const workspace = await open(ONE, (server) => {
    server.routes.set(ROUTES.accept, async (init) => {
      sent.push(`${keyOf(init)} ${String(init?.body)}`);
      if (sent.length === 1) {
        const decide = server.routes.get(ROUTES.accept)!;
        suggest(server, { ...ONE, revision_id: R2, candidate_text: "Later text.",
          operations: [{ ...FIRST_PART, candidate_text: "Later text." }] });
        server.lists[CHAPTER] = R2;
        server.routes.set(ROUTES.accept, decide);
        return jsonResponse({ schema_id: "storyos.problem.v1", code: "project_store_unavailable", message: "No." }, 503);
      }
      return jsonResponse(await acceptanceAnswer(String(init?.body), keyOf(init), SESSION, PROPOSAL,
        { kind: "refused", reason: "stale_proposal_revision" }));
    });
  });
  await click("[data-proposal-accept]");
  await expect.poll(() => element(".block-proposal")?.textContent).toContain("Later text.");
  await expect.poll(() => buttons("重试接受", "status line").length).toBe(1);
  if (loads !== "") {
    await workspace.reload();
    await expect.poll(() => [cards().length, buttons("重试接受", "status line").length]).toEqual([1, 1]);
  }
  // The card has the later text, which the stored command does not accept.
  await expect.poll(() => buttons("重试接受", "card").length).toBe(0);
  workspace.server.holdAnswer(ROUTES.accept);
  await userEvent.click(buttons("重试接受", "status line")[0]!);
  await expect.poll(() => workspace.server.isHeld(ROUTES.accept)).toBe(true);
  expect([accepted(), cards()]).toEqual([[], [FIRST_PART.operation_id]]);
  await answer(workspace, "accept");
  await expect.poll(() => [page(workspace), element("[data-proposal-decision]")?.textContent])
    .toEqual([READY, "候选文字已变化。请检查当前版本。"]);
  expect([sent.length, new Set(sent).size]).toEqual([2, 1]);
});
