import type { ProjectScope, SkillPackageReference }
  from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import { isProjectDeleted } from "./project-deleted.ts";

/** A text of the author with the Skills of its message. */
export type DraftMessage = { text: string; skills: readonly SkillPackageReference[] };

/**
 * What the composer of one Project has that no request record has: the message in its field, and the message that a send
 * took and that has no command yet (`waiting`). Each composer of the Project starts from it: after a reload, in the
 * next view of the page, and after the author comes back to the Project. This tab only (`sessionStorage`).
 */
export type MessageDraft = { field: DraftMessage; waiting?: DraftMessage };

// The drafts of a browser that refuses its storage: for this page only.
const memory = new Map<string, string>();

export function messageDraftKey(scope: ProjectScope): string {
  return `message_draft:${scope.owner_user_id}:${scope.project_id}`;
}

const isMessage = (value: DraftMessage | undefined) => typeof value?.text === "string" && Array.isArray(value.skills)
  && value.skills.every((skill) => typeof skill?.name === "string" && typeof skill.package_digest === "string");

/** The draft of the Project, or `undefined` when no composer of this tab had one. */
export function readMessageDraft(scope: ProjectScope): MessageDraft | undefined {
  const key = messageDraftKey(scope);
  try {
    const draft = JSON.parse(memory.get(key) ?? globalThis.sessionStorage?.getItem(key) ?? "null") as MessageDraft | null;
    return draft !== null && isMessage(draft.field) && (draft.waiting === undefined || isMessage(draft.waiting))
      ? draft : undefined;
  } catch {
    return undefined;
  }
}

export function writeMessageDraft(scope: ProjectScope, draft: MessageDraft): void {
  if (isProjectDeleted(scope.project_id)) return;
  const key = messageDraftKey(scope);
  const value = JSON.stringify(draft);
  try {
    globalThis.sessionStorage.setItem(key, value);
    memory.delete(key);
  } catch {
    memory.set(key, value);
  }
}
