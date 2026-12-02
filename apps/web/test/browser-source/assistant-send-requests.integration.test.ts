import { act, createElement } from "react";
import { afterEach, expect, it } from "vitest";
import { userEvent } from "vitest/browser";
import agentRunFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-agent-run.json";
import assistanceFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-project-assistance.json";
import challengeFixture from "../../../../generated/golden-wire/storyos-public-release-1/create-project-command-challenge.json";
import createFixture from "../../../../generated/golden-wire/storyos-public-release-1/create-agent-run.json";
import skillsFixture from "../../../../generated/golden-wire/storyos-public-release-1/list-skills.json";
import treeFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-manuscript-tree.json";
import { addDraftReferences } from "../../src/selection-reference-draft.ts";
import { WritingAssistantPanel } from "../../src/writing-assistant-panel.tsx";
import { openPanelHost } from "./assistant-panel-harness.ts";
import { BLOCK, CHAPTER, OWNER, PROJECT, REVISION, jsonResponse } from "./scenario.ts";

// The requests of one send of the writing assistant (#2059).
const scope = { owner_user_id: OWNER, project_id: PROJECT };
const P = `/api/v1/projects/${PROJECT}`;
const ASSISTANCE = `GET ${P}/assistance`;
const SKILLS = `GET ${P}/skills`;
const TREE = `GET ${P}/manuscript/tree`;
const CHALLENGE = `POST ${P}/anti-forgery-challenges`;
const CREATE = `POST ${P}/agent-runs`;
const RUN = `GET ${P}/agent-runs/${createFixture.effect.run_id}`;
const MESSAGE = "Help with this passage.";
const UNAVAILABLE = "写作助手当前不可用。你仍可以直接写作。";

const assistance = (availability: string) => jsonResponse({ ...assistanceFixture, project_scope: scope,
  assistance: { ...assistanceFixture.assistance, availability } });
const problem = (code: string, status: number) => jsonResponse({ schema_id: "storyos.problem.v1", code,
  message: "The request was refused." }, status);

let cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const step of cleanup.reverse()) await step();
  cleanup = [];
});

/**
 * Opens the panel with one selection reference on a fake Server, and forgets the requests of the open. `answers`
 * replaces the answer of a later request, and the fake holds the answer of each later request of `held` until `release`.
 */
async function openPanel({ answers = {}, held = [] }: { answers?: Record<string, () => Response>;
  held?: string[] } = {}) {
  const requests: string[] = [];
  const unexpected: string[] = [];
  const releases = new Map<string, () => void>();
  let opened = false;
  const routes: Record<string, () => Response> = {
    [ASSISTANCE]: () => assistance("available"),
    [SKILLS]: () => jsonResponse({ ...skillsFixture, project_scope: scope, skills: [] }),
    [TREE]: () => jsonResponse({ ...treeFixture, project_scope: scope,
      snapshot: { ...treeFixture.snapshot, project_scope: scope } }),
    [CHALLENGE]: () => jsonResponse(challengeFixture),
    [CREATE]: () => jsonResponse({ ...createFixture, project_scope: scope }, 202),
    // The admitted Run of the fake stays queued.
    [RUN]: () => jsonResponse({ ...agentRunFixture, project_scope: scope, run_id: createFixture.effect.run_id }),
  };
  // After the open, the panel reads the assistance and the Skills only when the test gives an answer for it.
  const served = (route: string) => answers[route] !== undefined && opened ? answers[route]
    : opened && (route === ASSISTANCE || route === SKILLS) ? undefined : routes[route];
  const fetchImpl: typeof fetch = async (input, init) => {
    const path = new URL(input instanceof Request ? input.url : input).pathname;
    const route = `${init?.method ?? "GET"} ${path}`;
    requests.push(route);
    const answer = served(route);
    if (answer === undefined) {
      unexpected.push(route);
      throw new TypeError(`unexpected request ${route}`);
    }
    if (opened && held.includes(route)) await new Promise<void>((resolve) => { releases.set(route, resolve); });
    return answer();
  };
  const panelHost = openPanelHost();
  const { host } = panelHost;
  cleanup.push(async () => {
    await panelHost.close();
    expect(unexpected).toEqual([]);
  });
  addDraftReferences(scope, [{ moved: false,
    reference: { kind: "chapter_text", chapter_id: CHAPTER, base_authoritative_revision_id: REVISION,
      coordinate_profile: "storyos.editor.utf16-code-unit.v1",
      start: { manuscript_block_id: BLOCK, offset: 0 }, end: { manuscript_block_id: BLOCK, offset: 4 } },
    label: { chapter: "第 1 章 渡口", part: { kind: "paragraphs", first: 1, last: 1 } } }]);
  await act(async () => {
    panelHost.root.render(createElement(WritingAssistantPanel, {
      collapsed: false, scheduleRefresh: () => () => {},
      context: { scope, chapterId: CHAPTER, canSubmit: true, baseUrl: location.origin, fetchImpl, cryptoImpl: crypto },
    }));
  });
  const panel = host.querySelector("[data-writing-assistant]")!;
  await expect.poll(() => [panel.getAttribute("data-assistant-availability"), requests.includes(SKILLS)])
    .toEqual(["available", true]);
  requests.length = 0;
  opened = true;
  return {
    requests,
    send: async () => {
      await userEvent.type(host.querySelector("textarea")!, MESSAGE);
      await userEvent.click(host.querySelector("button.send-button")!);
    },
    isHeld: (route: string) => releases.has(route),
    release: async (route: string) => { await act(async () => { releases.get(route)!(); }); },
    leave: () => act(async () => panelHost.root.unmount()),
    /** The Snapshot of the stored request record. */
    recorded: () => (JSON.parse(sessionStorage.getItem(`prose_request:${OWNER}:${PROJECT}`) ?? "{}") as {
      snapshotId?: string }).snapshotId,
    view: () => ({
      availability: panel.getAttribute("data-assistant-availability"),
      dispatch: panel.getAttribute("data-assistant-dispatch"),
      text: host.querySelector("textarea")!.value,
      references: host.querySelectorAll("[data-selection-reference-label]").length,
      exchange: host.querySelector("[data-assistant-current-run]") !== null,
      status: host.querySelector("[role=status]")?.textContent ?? null,
    }),
  };
}

/** Lets each step that can start without an answer of the fake start. */
const settle = async () => {
  for (let turn = 0; turn < 5; turn += 1) {
    await act(() => new Promise<void>((resolve) => { setTimeout(resolve); }));
  }
};

it("sends the tree read and the Challenge request, then the command, then the Run read, and no assistance read",
  async () => {
    const panel = await openPanel();
    await panel.send();
    await expect.poll(() => panel.view().dispatch).toBe("queued");

    expect({ pair: panel.requests.slice(0, 2).sort(), rest: panel.requests.slice(2) })
      .toEqual({ pair: [TREE, CHALLENGE].sort(), rest: [CREATE, RUN] });
  });

it("opens the tree read and the Challenge request at the same time", async () => {
  const panel = await openPanel({ held: [TREE, CHALLENGE] });
  await panel.send();

  await expect.poll(() => [panel.isHeld(TREE), panel.isHeld(CHALLENGE)]).toEqual([true, true]);
  await panel.release(CHALLENGE);
  await panel.release(TREE);
  await expect.poll(() => panel.view().dispatch).toBe("queued");
});

it("sends the command only after the tree answer, with the Snapshot of that tree in the request record", async () => {
  const panel = await openPanel({ held: [TREE] });
  await panel.send();
  await expect.poll(() => panel.isHeld(TREE) && panel.requests.includes(CHALLENGE)).toBe(true);
  await settle();
  const held = { requests: [...panel.requests].sort(), recorded: panel.recorded(), view: panel.view() };
  await panel.release(TREE);
  await expect.poll(() => panel.view().dispatch).toBe("queued");

  expect({ held, sent: panel.requests.filter((route) => route === CREATE).length, recorded: panel.recorded() }).toEqual({
    held: { requests: [TREE, CHALLENGE].sort(), recorded: undefined, view: { availability: "available",
      dispatch: "sending", text: MESSAGE, references: 1, exchange: false, status: null } },
    sent: 1,
    recorded: treeFixture.snapshot.snapshot_id,
  });
});

it("sends no command when the author leaves the Project after the Challenge answer and before the tree answer",
  async () => {
    const panel = await openPanel({ held: [TREE] });
    await panel.send();
    await expect.poll(() => panel.isHeld(TREE) && panel.requests.includes(CHALLENGE)).toBe(true);
    await settle();
    await panel.leave();
    await panel.release(TREE);
    await settle();

    expect([...panel.requests].sort()).toEqual([TREE, CHALLENGE].sort());
  });

it("sends no command when the tree read fails before the Challenge answer", async () => {
  const panel = await openPanel({ answers: { [TREE]: () => problem("project_store_unavailable", 503) },
    held: [CHALLENGE] });
  await panel.send();
  await expect.poll(() => panel.isHeld(CHALLENGE) && panel.requests.includes(TREE)).toBe(true);
  // The failure is not an unhandled rejection during the wait for the Challenge.
  await settle();
  await panel.release(CHALLENGE);
  await expect.poll(() => panel.view().dispatch).toBe("idle");

  expect({ requests: [...panel.requests].sort(), view: panel.view() }).toEqual({ requests: [TREE, CHALLENGE].sort(),
    view: { availability: "available", dispatch: "idle", text: MESSAGE, references: 1, exchange: false,
      status: "无法提交请求，请稍后再试。" } });
});

it.each([
  ["gives an assistance that is not available", () => assistance("unavailable")],
  // The deployment offers no destination (ADR 0048).
  ["fails", () => problem("resource_unavailable", 404)],
])("reads the assistance one time and shows it as unavailable after the refusal `assistance_unavailable` when the read"
  + " %s", async (_case, read) => {
  const panel = await openPanel({ answers: { [CREATE]: () => problem("assistance_unavailable", 422),
    [ASSISTANCE]: read }, held: [ASSISTANCE] });
  await panel.send();
  await expect.poll(() => panel.isHeld(ASSISTANCE)).toBe(true);
  await settle();
  // The send ends with the read, so the next send has the current state.
  const reading = panel.view();
  await panel.release(ASSISTANCE);
  await expect.poll(() => panel.view().dispatch).toBe("idle");

  expect({ reading, pair: panel.requests.slice(0, 2).sort(), rest: panel.requests.slice(2), view: panel.view() }).toEqual({
    reading: { availability: "available", dispatch: "sending", text: MESSAGE, references: 1, exchange: false,
      status: UNAVAILABLE },
    pair: [TREE, CHALLENGE].sort(),
    rest: [CREATE, ASSISTANCE],
    view: { availability: "unavailable", dispatch: "idle", text: MESSAGE, references: 1, exchange: false,
      status: UNAVAILABLE },
  });
});
