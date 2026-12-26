import { expect, it } from "vitest";
import { userEvent } from "vitest/browser";

import updateVolumeFixture from "../../../../generated/golden-wire/storyos-public-release-1/update-volume.json";
import { CHAPTER_B, CHAPTER_C, openWorkspace, P, useArrivalWorkspace, VOLUME } from "./chapter-arrival-harness.ts";
import { CHAPTER, jsonResponse } from "./scenario.ts";

// Two commands of the tree, where the end of the first one changes the editor or the view (ADR 0164, #2676). The fake
// refuses a command on an earlier tree revision, as the Server does.
useArrivalWorkspace();

type Workspace = Awaited<ReturnType<typeof openWorkspace>>;
const CREATE = `POST ${P}/volumes/${VOLUME}/chapters`;
const RENAME_VOLUME = `PATCH ${P}/volumes/${VOLUME}`;
const deletes = (id: string) => `DELETE ${P}/chapters/${id}`;
const element = <Item extends HTMLElement>(selector: string) => document.querySelector<Item>(selector);
const click = async (selector: string) => {
  await expect.poll(() => element(selector)).not.toBeNull();
  await userEvent.click(element(selector)!);
};
const text = (selector: string) => [...document.querySelectorAll(selector)].map((item) => item.textContent?.trim());
const page = () => ({ volumes: text("[data-volume-title]"), chapters: text("[data-chapter-title]"),
  sentences: text('[role="alert"]') });
const rests = () => expect.poll(() => element("[aria-busy]"), { timeout: 5_000 }).toBeNull();
/** The commands of the tree in the order of the requests. */
const commands = ({ server }: Workspace) => server.requests.filter((name) => /^(POST|PATCH|DELETE) [^ ]*\/(chapters|volumes)(\/|$)/.test(name));
const open = (prepare: (server: Workspace["server"]) => void = () => {}) => openWorkspace((server) => {
  Object.assign(server, { deleteChapter: true, undoEdits: true, acceptEdits: true });
  prepare(server);
});
const removes = async (id: string) => {
  await click(`[data-chapter-menu="${id}"]`);
  await click('[data-menu-row="delete"]');
  await click("[data-confirm-delete-chapter]");
};
const newChapter = async () => {
  await click("[data-add-chapter]");
  await click('[data-chapter-placement="append"]');
  await expect.poll(() => element("form[data-create-chapter] input")).not.toBeNull();
};

it("creates two Chapters one after the other, and the first one does not take the focus from the form of the second", async () => {
  const workspace = await open();
  workspace.server.hold(CREATE);
  await newChapter();
  await userEvent.keyboard("First{Enter}");
  await expect.poll(() => workspace.server.isHeld(CREATE)).toBe(true);
  await newChapter();
  await userEvent.keyboard("Sec");
  const atPress = page().chapters;
  workspace.server.release(CREATE);
  await expect.poll(() => workspace.shown()).toMatchObject({ title: "First", editable: true });
  await rests();
  expect([document.activeElement === element("form[data-create-chapter] input"), commands(workspace)]).toEqual([true, [CREATE]]);
  await userEvent.keyboard("ond{Enter}");
  await expect.poll(() => workspace.shown()).toMatchObject({ title: "Second", editable: true });
  await rests();
  expect({ atPress, ...page(), commands: commands(workspace) }).toEqual({ atPress: ["Chapter A", "Chapter B", "Chapter C", "First"],
    volumes: ["Volume A"], chapters: ["Chapter A", "Chapter B", "Chapter C", "First", "Second"], sentences: [],
    commands: [CREATE, CREATE] });
});

it.each([
  { name: "the open Chapter and then another one", first: CHAPTER, second: CHAPTER_C, shown: "Chapter B" },
  { name: "another Chapter and then the open one", first: CHAPTER_C, second: CHAPTER, shown: "Chapter B" },
  { name: "the open Chapter and then the one that opens after it", first: CHAPTER, second: CHAPTER_B, shown: "Chapter C" },
])("deletes $name", async ({ first, second, shown }) => {
  const workspace = await open();
  workspace.server.hold(deletes(first));
  await removes(first);
  await expect.poll(() => workspace.server.isHeld(deletes(first))).toBe(true);
  await removes(second);
  expect(page()).toEqual({ volumes: ["Volume A"], chapters: [shown], sentences: [] });
  workspace.server.release(deletes(first));
  await expect.poll(() => commands(workspace), { timeout: 5_000 }).toEqual([deletes(first), deletes(second)]);
  await expect.poll(() => workspace.shown(), { timeout: 5_000 }).toMatchObject({ title: shown, editable: true });
  await rests();
  expect(page()).toEqual({ volumes: ["Volume A"], chapters: [shown], sentences: [] });
});

it("gives a Chapter back with one sentence when the save before its delete finds a later text of another tab", async () => {
  const workspace = await open();
  workspace.server.editElsewhere(CHAPTER);
  workspace.stopIdle();
  await workspace.typeAtEnd("!");
  await removes(CHAPTER_C);
  await expect.poll(() => [workspace.shown().editable, page()], { timeout: 5_000 }).toEqual([true, { volumes: ["Volume A"],
    chapters: ["Chapter A", "Chapter B", "Chapter C"], sentences: ["无法删除章节。"] }]);
  await rests();
  expect(commands(workspace)).toEqual([]);
});

it("sends a command of the workspace in the view with no Chapter, after the delete of the last Chapter", async () => {
  const workspace = await open((server) => {
    server.routes.set(RENAME_VOLUME, (init) => {
      const { title, expected_tree_revision: revision } = (JSON.parse(String(init?.body)) as { update_volume_input:
        { title: string; expected_tree_revision: string } }).update_volume_input;
      const before = server.volumeTitle;
      server.volumeTitle = title;
      server.treeElsewhere();
      return jsonResponse({ ...updateVolumeFixture, effect: { ...updateVolumeFixture.effect, volume_id: VOLUME, title,
        tree_revision: String(Number(revision) + 1) }, before });
    });
  });
  for (const id of [CHAPTER_C, CHAPTER_B]) {
    await removes(id);
    await rests();
  }
  workspace.server.hold(deletes(CHAPTER));
  await removes(CHAPTER);
  await expect.poll(() => workspace.server.isHeld(deletes(CHAPTER))).toBe(true);
  await click(`[data-create-chapter-menu="${VOLUME}"]`);
  await click('[data-menu-row="rename"]');
  await userEvent.keyboard("New{Enter}");
  const atPress = page();
  workspace.server.release(deletes(CHAPTER));
  await expect.poll(() => element(".no-chapter-line"), { timeout: 5_000 }).not.toBeNull();
  await expect.poll(() => commands(workspace), { timeout: 5_000 }).toEqual([CHAPTER_C, CHAPTER_B, CHAPTER].map(deletes).concat(RENAME_VOLUME));
  await rests();
  expect([atPress, page()]).toEqual([{ volumes: ["Volume ANew"], chapters: [], sentences: [] },
    { volumes: ["Volume ANew"], chapters: [], sentences: [] }]);
});
