// Verification: {"phase":"http-main","after":[]}
import assert from "node:assert/strict";
import { afterAll, test } from "vitest";

import { USER_A, createStory, deleteMemoryEntryInput, drainLeftoverWork, problemOf, seedMemoryEntry, serverForFile,
  updateMemoryEntryInput } from "../support/http-harness.ts";
import { queryStoryOSPostgres } from "../support/node-integration.ts";

// The change of a Memory Entry by the author at the HTTP seam (ADR 0132).
const server = serverForFile();
afterAll(() => drainLeftoverWork());

async function versions(projectId: string): Promise<string> {
  return queryStoryOSPostgres(`SELECT string_agg(concat_ws(' ', version, state, origin, title, description,
    cause ->> 'kind'), ', ' ORDER BY memory_revision) FROM storyos.memory_entry_versions
    WHERE project_id = '${projectId}'::uuid`);
}

test("updateMemoryEntry changes one entry of its Project and an exact retry replays", async () => {
  await drainLeftoverWork();
  const story = await createStory(server, { title: "Memory Update Novel" });
  const other = await createStory(server, { title: "Other Memory Update Novel" });
  const entry = await seedMemoryEntry(story.projectId, "other");
  const foreign = await seedMemoryEntry(other.projectId, "other");

  // The entry of another Project of the same User is unavailable, and no row changes.
  const elsewhere = await problemOf(story.send("updateMemoryEntry",
    updateMemoryEntryInput(story, foreign, "1", "渡口", "渡口在桥的上游。")));
  assert.deepEqual([elsewhere.status, elsewhere.code], [404, "resource_unavailable"]);
  assert.ok(!elsewhere.body.includes(USER_A));
  assert.equal(await versions(other.projectId), "1 current author_request 阿青 渡口的船夫。 author_request");

  const empty = await problemOf(story.send("updateMemoryEntry", updateMemoryEntryInput(story, entry, "1", " ", "文。")));
  assert.deepEqual([empty.status, empty.code], [422, "memory_entry_invalid"]);
  const stale = await story.send("updateMemoryEntry", updateMemoryEntryInput(story, entry, "2", "渡口", "文。"));
  assert.deepEqual(stale.response.effect, { kind: "conflicted", reason: "entry_changed" });

  const first = await story.send("updateMemoryEntry",
    updateMemoryEntryInput(story, entry, "1", "渡口", "渡口在桥的上游。\n船在渡口。"));
  const { effect, receipt } = first.response;
  assert.deepEqual([first.response.schema_id, receipt.command_kind, receipt.result],
    ["storyos.command.update-memory-entry.response.v1", "updateMemoryEntry", "authoritative_applied"]);
  if (effect.kind !== "authoritative_applied") throw new Error("the change must apply");
  assert.deepEqual(effect, { kind: "authoritative_applied", memory_entry_id: entry, version: "2",
    memory_revision: "2", project_activity_position: effect.project_activity_position });
  assert.ok(!first.body.includes("渡口"));
  assert.deepEqual(await first.command.send(), { response: first.response, body: first.body });

  const again = await story.send("updateMemoryEntry",
    updateMemoryEntryInput(story, entry, "2", "渡口", "渡口在桥的上游。\n船在渡口。"));
  assert.deepEqual(again.response.effect, { kind: "no_effect", reason: "unchanged" });
  assert.equal(await versions(story.projectId), "1 current author_request 阿青 渡口的船夫。 author_request, "
    + "2 current author_request 渡口 渡口在桥的上游。 船在渡口。 author_edit");
});

test("updateMemoryEntry refuses a character entry and conflicts on a deleted entry", async () => {
  await drainLeftoverWork();
  const story = await createStory(server, { title: "Memory Update Refusal Novel" });
  const character = await seedMemoryEntry(story.projectId);
  const refused = await problemOf(story.send("updateMemoryEntry",
    updateMemoryEntryInput(story, character, "1", "阿青", "阿青不撑船了。")));
  assert.deepEqual([refused.status, refused.code], [422, "memory_entry_character"]);

  const other = await createStory(server, { title: "Memory Update Deleted Novel" });
  const entry = await seedMemoryEntry(other.projectId, "other");
  await other.send("deleteMemoryEntry", deleteMemoryEntryInput(other, entry, "1"));
  const deleted = await other.send("updateMemoryEntry", updateMemoryEntryInput(other, entry, "2", "渡口", "文。"));
  assert.deepEqual(deleted.response.effect, { kind: "conflicted", reason: "entry_deleted" });
  assert.equal(await versions(story.projectId), "1 current author_request 阿青 渡口的船夫。 author_request");
});
