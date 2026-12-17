import { act, createElement } from "react";
import { afterEach, expect, it } from "vitest";
import { userEvent } from "vitest/browser";
import agentRunFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-agent-run.json";
import assistanceFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-project-assistance.json";
import skillsFixture from "../../../../generated/golden-wire/storyos-public-release-1/list-skills.json";
import sourcesFixture from "../../../../generated/golden-wire/storyos-public-release-1/list-research-sources.json";
import type { SkillCatalogEntry } from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import type { ChapterTextReference } from "../../src/selection-reference.ts";
import { addDraftReferences, clearDraftReferences, draftEntries } from "../../src/selection-reference-draft.ts";
import { WritingAssistantPanel } from "../../src/writing-assistant-panel.tsx";
import { openPanelHost, seedProseRequest } from "./assistant-panel-harness.ts";
import { BLOCK, CHAPTER, OWNER, PROJECT, REVISION, jsonResponse } from "./scenario.ts";
import { authorCanSend } from "./send-control.ts";

// The labels of the composer and of a sent message, and the time below an answer (#2341).
const scope = { owner_user_id: OWNER, project_id: PROJECT };
const RUN = "018f0000-0000-7001-8000-000000023411";
const PREFIX = `/api/v1/projects/${PROJECT}`;
const ANSWER = "节奏是稳的。";
const skill = (name: string, digit: string): SkillCatalogEntry => ({
  reference: { name, package_digest: `sha256:${digit.repeat(64)}` }, description: `第 ${digit} 个技能：用法说明。` });
const SKILLS = ["1", "2", "3", "4", "5", "6", "7", "8"].map((digit) => skill(`skill-${digit}`, digit));
const LONG = "第 12 章 一个很长很长的章节标题，在窄的面板里放不下（第 3 段）";

const closers: Array<() => Promise<void>> = [];
afterEach(async () => {
  while (closers.length > 0) await closers.pop()!();
  clearDraftReferences(scope, draftEntries(scope).map((entry) => entry.key));
});

/**
 * The panel of `width` x `height` px with the shared CSS, on a completed Run whose request had `labels` and `skills`.
 * The fake serves only the routes of these steps.
 */
async function openPanel({ width = 390, height = 640, labels = [] as string[], skills = [] as string[] } = {}) {
  const styles = Object.assign(document.createElement("link"), { rel: "stylesheet", href: "/src/writing-workspace.css" });
  await new Promise((resolve, reject) => { styles.onload = resolve; styles.onerror = reject; document.head.append(styles); });
  seedProseRequest({ scope, message: "节奏怎么样？", chapterId: CHAPTER, conversationId: agentRunFixture.conversation_id,
    correlationId: "018f0000-0000-7001-8000-000000023412", idempotencyKey: "018f0000-0000-7001-8000-000000023413",
    snapshotId: "018f0000-0000-7001-8000-000000023414", runId: RUN, sentAt: new Date().toISOString(),
    referenceLabels: labels, skillNames: skills });
  const routes: Record<string, () => Response> = {
    [`GET ${PREFIX}/assistance`]: () => jsonResponse({ ...assistanceFixture, project_scope: scope }),
    [`GET ${PREFIX}/skills`]: () => jsonResponse({ ...skillsFixture, project_scope: scope, skills: SKILLS }),
    [`GET ${PREFIX}/agent-runs/${RUN}`]: () => jsonResponse({ ...agentRunFixture, project_scope: scope, run_id: RUN,
      status: "completed", results: [{ kind: "answer", decision_id: "018f0000-0000-7001-8000-000000023415",
        text: ANSWER }], decision: { kind: "advisory", decision_id: "018f0000-0000-7001-8000-000000023415",
        selected: true, text: ANSWER, continuation: { kind: "absent" } } }),
    [`GET ${PREFIX}/agent-runs/${RUN}/research-sources`]: () => jsonResponse({ ...sourcesFixture, project_scope: scope,
      run_id: RUN, snapshots: [], gaps: [], unknown_calls: [] }),
  };
  const unexpected: string[] = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    const route = `${init?.method ?? "GET"} ${new URL(input instanceof Request ? input.url : input).pathname}`;
    const answer = routes[route];
    if (answer === undefined) {
      unexpected.push(route);
      throw new TypeError(`unexpected request ${route}`);
    }
    return answer();
  };
  const panel = openPanelHost();
  Object.assign(panel.host.style, { width: `${width}px`, height: `${height}px` });
  closers.push(async () => {
    await panel.close();
    styles.remove();
    expect(unexpected).toEqual([]);
  });
  await act(async () => {
    panel.root.render(createElement(WritingAssistantPanel, { collapsed: false, context: { scope, chapterId: CHAPTER,
      canSubmit: true, baseUrl: location.origin, fetchImpl, cryptoImpl: crypto } }));
  });
  await expect.poll(() => panel.host.querySelector(".assistant-result")?.textContent).toBe(ANSWER);
  return panel.host;
}

/** The symbol, the space after it, and the height of a sent label. */
function sentLabel(label: Element) {
  const symbol = label.querySelector("svg")!.getBoundingClientRect();
  const text = label.querySelector("span:last-child")!.getBoundingClientRect();
  return { symbol: [Math.round(symbol.width), Math.round(symbol.height)], space: Math.round(text.left - symbol.right),
    height: Math.round(label.getBoundingClientRect().height) };
}

it("gives the two kinds of sent labels the same symbol, space, and height, also with a long label", async () => {
  // The long Skill name is not in the catalog, so the label shows the name.
  const host = await openPanel({ labels: [LONG], skills: [`long-${"skill-name-".repeat(8)}end`] });
  const [reference, skillLabel] = ["[data-sent-reference-label]", "[data-sent-skill-label]"]
    .map((selector) => sentLabel(host.querySelector(selector)!));
  // The symbols keep their size in labels that have no room.
  expect({ reference, skill: skillLabel }).toEqual({ reference: { symbol: [12, 12], space: 5, height: 20 },
    skill: { symbol: [12, 12], space: 5, height: 20 } });
});

const reference = (index: number): ChapterTextReference => ({ kind: "chapter_text", chapter_id: CHAPTER,
  base_authoritative_revision_id: REVISION, coordinate_profile: "storyos.editor.utf16-code-unit.v1",
  start: { manuscript_block_id: BLOCK, offset: index * 10 }, end: { manuscript_block_id: BLOCK, offset: index * 10 + 4 } });

it("keeps the send control and the conversation visible with the most labels in a panel of 320 px, and the labels"
  + " scroll", async () => {
  const host = await openPanel({ width: 320, height: 640 });
  addDraftReferences(scope, Array.from({ length: 8 }, (_, index) => ({ reference: reference(index), moved: false,
    label: { chapter: "第 1 章 渡口", part: { kind: "paragraphs" as const, first: index + 1, last: index + 1 } } })));
  const field = host.querySelector<HTMLTextAreaElement>("textarea")!;
  for (let count = 1; count <= 8; count += 1) {
    await userEvent.type(field, "$");
    await expect.poll(() => document.querySelector("[data-skill-option]") !== null).toBe(true);
    await userEvent.keyboard("{Enter}");
    await expect.poll(() => host.querySelectorAll("[data-skill-chip]").length).toBe(count);
    // The new chip comes into view in the scrolling list.
    const list = host.querySelector(".composer-references")!.getBoundingClientRect();
    const chip = host.querySelectorAll("[data-skill-chip]")[count - 1]!.getBoundingClientRect();
    expect([chip.top >= list.top, chip.bottom <= list.bottom]).toEqual([true, true]);
  }
  await userEvent.type(field, "再短一些");
  await expect.poll(() => authorCanSend(host)).toBe(true);
  const panelBox = host.getBoundingClientRect();
  const labels = host.querySelector<HTMLElement>(".composer-references")!;
  const send = host.querySelector(".send-button")!.getBoundingClientRect();
  const conversation = host.querySelector(".assistant-conversation")!.getBoundingClientRect();
  const chips = host.querySelectorAll("[data-selection-reference-label], [data-skill-chip]").length;
  expect({ chips, sendInside: send.top >= panelBox.top && send.bottom <= panelBox.bottom,
    conversation: conversation.height >= panelBox.height / 2, scrolls: labels.scrollHeight > labels.clientHeight,
    edge: getComputedStyle(labels, "::after").opacity }).toEqual({ chips: 16, sendInside: true, conversation: true,
    scrolls: true, edge: "1" });
});

it("keeps the relative time below an answer out of the live region of the conversation", async () => {
  const host = await openPanel();
  const time = host.querySelector("[data-answer-actions] time")!;
  const answer = host.querySelector(".assistant-result")!;
  // The answer is announced, and the time is not.
  expect({ time: time.closest("[aria-live]")?.getAttribute("aria-live"),
    answer: answer.closest("[aria-live]")?.getAttribute("aria-live") }).toEqual({ time: "off", answer: "polite" });
});
