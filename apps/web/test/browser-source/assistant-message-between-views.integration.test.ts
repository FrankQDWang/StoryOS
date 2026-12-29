import { act, createElement } from "react";
import { expect, it, vi } from "vitest";
import { userEvent } from "vitest/browser";
import assistanceFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-project-assistance.json";
import treeFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-manuscript-tree.json";
import skillsFixture from "../../../../generated/golden-wire/storyos-public-release-1/list-skills.json";
import { WritingAssistantPanel } from "../../src/writing-assistant-panel.tsx";
import { composerPortOf } from "../../src/composer-port.ts";
import { openPanelHost } from "./assistant-panel-harness.ts";
import { CHAPTER_B, CHAPTER_C, P, openWorkspace, useArrivalWorkspace } from "./chapter-arrival-harness.ts";
import { frames } from "./frames.ts";
import { CHAPTER, OWNER, PROJECT, jsonResponse, noConversations } from "./scenario.ts";

useArrivalWorkspace();

const MESSAGE = "Help with this passage.";
const scope = { owner_user_id: OWNER, project_id: PROJECT };
const PREFIX = `/api/v1/projects/${PROJECT}`;

/** Where `MESSAGE` is: in the field, in a wait for the save, in the wait for its tree read, or on its way to the Server. */
type Place = "field" | "save" | "tree read" | "command" | "lost command";

/** Puts `MESSAGE` with a Skill at `place`. No answer of the Server comes for the step of that place. */
async function messageAt(place: Place) {
  const routes: string[] = [];
  const unexpected: string[] = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    const path = new URL(input instanceof Request ? input.url : input).pathname;
    const request = `${init?.method ?? "GET"} ${path}`;
    if (request === `GET ${PREFIX}/assistance`) return jsonResponse({ ...assistanceFixture, project_scope: scope });
    if (request === `GET ${PREFIX}/skills`) return jsonResponse({ ...skillsFixture, project_scope: scope });
    if (request === `GET ${PREFIX}/conversations`) return jsonResponse(noConversations(scope));
    if (request === `GET ${PREFIX}/manuscript/tree`) {
      return place === "tree read" ? new Promise<Response>(() => {}) : jsonResponse({ ...treeFixture,
        project_scope: scope, snapshot: { ...treeFixture.snapshot, project_scope: scope } });
    }
    if (request === `POST ${PREFIX}/agent-runs`) {
      routes.push("agent-runs");
      if (place === "lost command") throw new TypeError("Failed to fetch");
      return new Promise<Response>(() => {});
    }
    if (request === `GET ${PREFIX}/activity`) {
      return new Response("", { status: 200, headers: { "content-type": "text/event-stream" } });
    }
    unexpected.push(request);
    throw new Error(`Unexpected request ${request}`);
  };
  const panel = openPanelHost();
  const { host } = panel;
  const settle = async () => {
    for (let turn = 0; turn < 40; turn += 1) await act(async () => { await Promise.resolve(); });
  };
  const show = (view: string) => act(async () => {
    panel.root.render(createElement(WritingAssistantPanel, {
      key: view,
      collapsed: false,
      context: { scope, chapterId: CHAPTER, canSubmit: place !== "save", waitsForSave: place === "save",
        baseUrl: location.origin, fetchImpl, cryptoImpl: crypto },
    }));
  });
  await show("first");
  await settle();
  const textarea = host.querySelector("textarea")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(textarea, MESSAGE);
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => { composerPortOf(scope)!.addSkill(composerPortOf(scope)!.skills[0]!.reference); });
  if (place !== "field") await act(async () => { host.querySelector<HTMLButtonElement>("button.send-button")!.click(); });
  await settle();
  return {
    routes,
    /** As the workspace does: the panel of the next view shows in the render that removes the panel of this one. */
    nextView: async () => {
      await show("next");
      await settle();
    },
    /** A page load: the browser gives the new page the storage that the earlier page wrote, and no step ends that page. */
    reload: async () => {
      const stored = Object.entries({ ...sessionStorage });
      await panel.reload();
      sessionStorage.clear();
      for (const [key, value] of stored) sessionStorage.setItem(key, value);
      await show("reloaded");
      await settle();
    },
    view: () => ({
      composer: host.querySelector("textarea")?.value ?? null,
      skills: host.querySelectorAll("[data-skill-chip]").length,
      message: host.querySelector("[data-assistant-current-run] .assistant-author-message")?.textContent ?? null,
    }),
    settle,
    /** The author types `text` as the text of the field. */
    async types(text: string) {
      const field = host.querySelector("textarea")!;
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(field, text);
        field.dispatchEvent(new Event("input", { bubbles: true }));
      });
    },
    async close() {
      await panel.close();
      expect(unexpected).toEqual([]);
    },
  };
}

// Issue 2623: the view of a Project with a Chapter and the view of one with none have two composers.
it("puts a sent message with no command into the field of the next view when the only Chapter goes", async () => {
  const TREE = `GET ${P}/manuscript/tree`;
  const DELETE = `DELETE ${P}/chapters/${CHAPTER_C}`;
  const workspace = await openWorkspace((server) => {
    Reflect.deleteProperty(server.texts, CHAPTER);
    Reflect.deleteProperty(server.texts, CHAPTER_B);
    server.moveTo(CHAPTER_C);
    Object.assign(server, { deleteChapter: true });
    server.assistance = true;
    server.routes.set(`GET ${P}/skills`, async () => jsonResponse({ ...skillsFixture, project_scope: scope }));
  });
  const click = async (selector: string) => {
    await expect.poll(() => document.querySelector(selector)).not.toBeNull();
    await userEvent.click(document.querySelector(selector)!);
  };
  const composer = () => [document.querySelector("textarea")!.value,
    document.querySelectorAll("[data-remove-skill]").length];
  workspace.server.hold(DELETE);
  await click(`[data-chapter-menu="${CHAPTER_C}"]`);
  await click('[data-menu-row="delete"]');
  await click("[data-confirm-delete-chapter]");
  await expect.poll(() => workspace.server.isHeld(DELETE)).toBe(true);
  workspace.server.hold(TREE);
  await click("textarea");
  await userEvent.keyboard("$");
  await expect.poll(() => document.querySelector("[data-skill-picker]")).not.toBeNull();
  await userEvent.keyboard("{Enter}ask{Enter}");
  // The command of the message goes only after its tree read.
  await expect.poll(() => workspace.server.isHeld(TREE)).toBe(true);
  await userEvent.keyboard("later");
  expect(composer()).toEqual(["later", 0]);

  workspace.server.release(DELETE);
  await expect.poll(() => document.querySelector(".no-chapter-line")).not.toBeNull();
  await expect.poll(composer).toEqual(["ask\nlater", 1]);
  const reads = () => workspace.server.answered.filter((name) => name === TREE).length;
  const before = reads();
  workspace.server.release(TREE);
  await expect.poll(reads).toBeGreaterThan(before);
  // The harness records that it gave the answer, and not that the page read it.
  await frames(5);
  expect([composer(), workspace.server.requests.filter((request) => request === `POST ${P}/agent-runs`)])
    .toEqual([["ask\nlater", 1], []]);
});

// #2634: a message with no command is in the field of the next composer of the Project, one time. The Server has a message
// whose command went, so it does not come back, and its turn shows it.
const BACK = { composer: MESSAGE, skills: 1, message: null };
const WENT = { composer: "", skills: 0, message: MESSAGE };
it.each((["field", "save", "tree read", "command"] as const).flatMap((place) =>
  (["nextView", "reload"] as const).map((step) => ({ place, step, after: place === "command" ? WENT : BACK }))))(
  "shows a message at $place one time after $step", async ({ place, step, after }) => {
    const message = await messageAt(place);
    try {
      const before = message.view();
      await message[step]();
      expect({ before, after: message.view(), routes: message.routes }).toEqual({
        before: place === "field" ? BACK : WENT, after, routes: place === "command" ? ["agent-runs"] : [] });
    } finally {
      await message.close();
    }
  });

// The turn has the message, so the field of the next view has it only after an edit of the author.
it.each([
  ["no edit", async () => {}, { composer: "", skills: 0 }],
  ["the removal of a Skill", async () => { await act(async () => { document.querySelector<HTMLElement>("[data-remove-skill]")!.click(); }); },
    { composer: MESSAGE, skills: 0 }],
  ["the same text typed again", async (message: Awaited<ReturnType<typeof messageAt>>) => {
    await message.types("");
    await message.types(MESSAGE);
  }, { composer: MESSAGE, skills: 1 }],
])("keeps the field after a command with no answer and %s", async (_, edits, field) => {
  const message = await messageAt("lost command");
  try {
    await expect.poll(async () => { await message.settle(); return message.view(); }).toEqual({ ...BACK, message: MESSAGE });
    await edits(message);
    await message.nextView();
    const { composer, skills } = message.view();
    expect({ composer, skills }).toEqual(field);
  } finally {
    await message.close();
  }
});

it("keeps the message for the next view of the page when the browser refuses its storage", async () => {
  const set = Storage.prototype.setItem;
  const refused = vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, key, value) {
    if (key.startsWith("message_draft:")) throw new DOMException("Refused", "QuotaExceededError");
    set.call(this, key, value);
  });
  const message = await messageAt("field");
  try {
    await message.nextView();
    expect(message.view()).toEqual(BACK);
  } finally {
    refused.mockRestore();
    await message.close();
  }
});
