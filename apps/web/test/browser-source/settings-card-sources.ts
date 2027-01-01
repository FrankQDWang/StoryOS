import conversationFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-project-conversation.json";
import type { MemoryEntryInspect } from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import { P, type openWorkspace } from "./chapter-arrival-harness.ts";
import { OWNER, PROJECT, jsonResponse } from "./scenario.ts";

// The Memory entries of the settings card with a source, for the tests over the workspace.
export const SCOPE = { owner_user_id: OWNER, project_id: PROJECT };
export const CONVERSATION = conversationFixture.conversation_id;
export const INSTRUCTION = `${P}/instruction`;
export const SOURCE = "a[data-memory-entry-origin]";

export const entry = (source: MemoryEntryInspect["source"]): MemoryEntryInspect => ({
  memory_entry_id: "018f0000-0000-7001-8000-0000000a2101", entry_number: "1", version: "1", entry_type: "other",
  title: "铜铃", description: "铃声。", text: "铜铃会再响。", origin: source?.kind ?? "author_request", source,
  changed_at: "2026-11-17T08:30:00.000Z" });
export const chapterSource = (chapterId: string) => entry({ kind: "chapter", chapter_id: chapterId, title: "Chapter B",
  availability: "available" });
export const conversationSource = entry({ kind: "conversation", conversation_id: CONVERSATION, availability: "available" });

type Server = Awaited<ReturnType<typeof openWorkspace>>["server"];
/** Serves the reads of the settings card, and gives each save of the instruction the next answer of `saves`. */
export function settingsRoutes(server: Server, entries: MemoryEntryInspect[], saves: Promise<Response>[] = []) {
  server.assistance = true;
  server.routes.set(`GET ${INSTRUCTION}`, () => jsonResponse({ schema_id: "storyos.query.project-instruction.response.v1",
    correlation_id: "018f0000-0000-7001-8000-0000000a2102", project_scope: SCOPE,
    instruction: { instruction_revision_id: "018f0000-0000-7001-8000-0000000a2103", revision: "1", text: "Old rule." } }));
  server.routes.set(`GET ${P}/memory-entries`, () => jsonResponse({ schema_id: "storyos.query.memory-entries.response.v1",
    correlation_id: "018f0000-0000-7001-8000-0000000a2104", project_scope: SCOPE, entries }));
  server.routes.set(`PUT ${INSTRUCTION}`, () => saves.shift()!);
  server.routes.set(`GET ${P}/conversations/${CONVERSATION}`, () => jsonResponse({ ...conversationFixture,
    project_scope: SCOPE, newest_run: { ...conversationFixture.newest_run, project_scope: SCOPE } }));
}
