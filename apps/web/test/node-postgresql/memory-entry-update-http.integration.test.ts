// Verification: {"phase":"http-main","after":[]}
import assert from "node:assert/strict";
import { afterAll, test } from "vitest";

import { listMemoryEntries } from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import type { UpdateMemoryEntryRefusalCode } from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import { USER_A, createStory, deleteMemoryEntryInput, drainLeftoverWork, problemOf, seedMemoryEntry, serverForFile,
  updateMemoryEntryInput } from "../support/http-harness.ts";

// The change of a Memory Entry by the author at the HTTP seam (ADR 0132). The store tests own the written versions.
const server = serverForFile();
afterAll(() => drainLeftoverWork());

test("updateMemoryEntry refuses before Admission with the code of each refusal", async () => {
  await drainLeftoverWork();
  const story = await createStory(server, { title: "Memory Update Refusal Novel" });
  const other = await createStory(server, { title: "Other Memory Update Novel" });
  const entry = await seedMemoryEntry(story.projectId, "other");
  await seedMemoryEntry(story.projectId, "other", 2);
  const foreign = await seedMemoryEntry(other.projectId, "other");

  // The entry of another Project of the same User is unavailable.
  const elsewhere = await problemOf(story.send("updateMemoryEntry",
    updateMemoryEntryInput(story, foreign, "1", "渡口", "渡口在桥的上游。")));
  assert.deepEqual([elsewhere.status, elsewhere.code], [404, "resource_unavailable"]);
  assert.ok(!elsewhere.body.includes(USER_A));

  const cases: [string, string, string, UpdateMemoryEntryRefusalCode][] = [
    ["1", " ", "文。", "memory_entry_invalid"],
    // PostgreSQL cannot keep U+0000, so the Server refuses it before it writes the request.
    ["1", "渡\u0000口", "文。", "memory_entry_invalid"],
    ["1", "渡口", "文\u0000。", "memory_entry_invalid"],
    ["1", "渡口", "长".repeat(601), "memory_entry_too_long"],
    // The seeded entry 2 has the title 阿青 and the same type.
    ["1", "阿青", "文。", "memory_entry_exists"],
  ];
  const refused = [];
  for (const [version, title, text] of cases) {
    const problem = await problemOf(story.send("updateMemoryEntry", updateMemoryEntryInput(story, entry, version,
      title, text)));
    refused.push([problem.status, problem.code]);
  }
  // Also with a version that would give a conflict: the entry is at version 2, and the change goes against version 1.
  const changed = await story.send("updateMemoryEntry", updateMemoryEntryInput(story, entry, "1", "渡口", "文。"));
  const stale = await problemOf(story.send("updateMemoryEntry",
    updateMemoryEntryInput(story, entry, "1", "渡\u0000口", "文。")));
  assert.deepEqual([refused, changed.response.effect.kind, stale.status, stale.code],
    [cases.map(([, , , code]) => [422, code]), "authoritative_applied", 422, "memory_entry_invalid"]);
});

test("updateMemoryEntry applies with the canonical identity and an exact retry replays", async () => {
  await drainLeftoverWork();
  const story = await createStory(server, { title: "Memory Update Novel" });
  const entry = await seedMemoryEntry(story.projectId, "other");
  const stale = await story.send("updateMemoryEntry", updateMemoryEntryInput(story, entry, "2", "渡口", "文。"));
  assert.deepEqual(stale.response.effect, { kind: "conflicted", reason: "entry_changed" });

  // An identity in upper case names the same entry, and the answer gives its canonical form.
  const first = await story.send("updateMemoryEntry",
    updateMemoryEntryInput(story, entry.toUpperCase(), "1", "渡口", "渡口在桥的上游。\n船在渡口。"));
  const { effect, receipt } = first.response;
  assert.deepEqual([first.response.schema_id, receipt.command_kind, receipt.result],
    ["storyos.command.update-memory-entry.response.v1", "updateMemoryEntry", "authoritative_applied"]);
  if (effect.kind !== "authoritative_applied") throw new Error("the change must apply");
  const { project_activity_position: position, ...applied } = effect;
  assert.deepEqual(applied, { kind: "authoritative_applied", memory_entry_id: entry, version: "2",
    memory_revision: "2" });
  assert.match(position, /^[1-9][0-9]*$/);
  assert.ok(!first.body.includes("渡口"));
  assert.deepEqual(await first.command.send(), { response: first.response, body: first.body });
  // The list read gives the change of the author as its origin (ADR 0132).
  const listed = await listMemoryEntries({ baseUrl: story.baseUrl, projectId: story.projectId,
    fetchImpl: story.fetchImpl });
  assert.deepEqual(listed.entries.map((item) => [item.title, item.version, item.origin]),
    [["渡口", "2", "author_edit"]]);

  const again = await story.send("updateMemoryEntry",
    updateMemoryEntryInput(story, entry, "2", " 渡口 ", "渡口在桥的上游。\n船在渡口。"));
  assert.deepEqual(again.response.effect, { kind: "no_effect", reason: "unchanged" });
});

test("updateMemoryEntry changes a character entry and conflicts on a deleted entry", async () => {
  await drainLeftoverWork();
  const story = await createStory(server, { title: "Memory Update Character Novel" });
  const character = await seedMemoryEntry(story.projectId);
  const { effect } = (await story.send("updateMemoryEntry",
    updateMemoryEntryInput(story, character, "1", "沈青", "沈青不撑船了。"))).response;
  assert.deepEqual(effect.kind === "authoritative_applied" && [effect.memory_entry_id, effect.version], [character, "2"]);
  // The entry stays the part of the author (ADR 0101).
  const listed = await listMemoryEntries({ baseUrl: story.baseUrl, projectId: story.projectId,
    fetchImpl: story.fetchImpl });
  assert.deepEqual(listed.entries.map((item) => [item.title, item.text, item.version, item.origin, item.author_part]),
    [["沈青", "沈青不撑船了。", "2", "author_edit", true]]);

  // The delete gives the canonical form of an identity in upper case too.
  const other = await createStory(server, { title: "Memory Update Deleted Novel" });
  const entry = await seedMemoryEntry(other.projectId, "other");
  const removed = await other.send("deleteMemoryEntry", deleteMemoryEntryInput(other, entry.toUpperCase(), "1"));
  assert.equal(removed.response.effect.kind === "authoritative_applied" && removed.response.effect.memory_entry_id,
    entry);
  const deleted = await other.send("updateMemoryEntry", updateMemoryEntryInput(other, entry, "2", "渡口", "文。"));
  assert.deepEqual(deleted.response.effect, { kind: "conflicted", reason: "entry_deleted" });
});
