import type { ProjectAssistanceModel, ProjectScope }
  from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import { isProjectDeleted } from "./project-deleted.ts";

/** The labels of the Reasoning Effort values (ADR 0110). */
const LABELS = new Map([["minimal", "关闭"], ["low", "低"], ["medium", "中"], ["high", "高"]]);

/** The label of a Reasoning Effort value. A value with no label shows as its text. */
export const effortLabel = (value: string) => LABELS.get(value) ?? value;

/** The grey note of a Reasoning Effort value in the model menu (docs/design/ui-standards.md, "Composer"). */
const NOTES = new Map([["minimal", "最快"], ["low", "较快"], ["medium", "默认"], ["high", "想得更久"]]);

export const effortNote = (value: string) => NOTES.get(value);

export const reasoningEffortKey = (scope: ProjectScope) => `reasoning_effort:${scope.owner_user_id}:${scope.project_id}`;

/**
 * The last effort that the author selected in the Project, or `undefined`. A browser can refuse the access to
 * `localStorage`, for example with its site data blocked, and the composer then works with the default.
 */
export function readKeptEffort(scope: ProjectScope): string | undefined {
  try {
    return globalThis.localStorage?.getItem(reasoningEffortKey(scope)) ?? undefined;
  } catch {
    return undefined;
  }
}

/** Keeps the selected effort for the next open of the Project. A refused write keeps the choice of this page only. */
export function keepEffort(scope: ProjectScope, value: string): void {
  if (isProjectDeleted(scope.project_id)) return;
  try {
    globalThis.localStorage?.setItem(reasoningEffortKey(scope), value);
  } catch {
    // The choice stays in the state of the page.
  }
}

/** The effort of the next Run: the kept value when the model lists it, else the default of the model. */
export const chosenEffort = (model: ProjectAssistanceModel, kept: string | undefined) =>
  kept !== undefined && model.reasoning_efforts.includes(kept) ? kept : model.default_reasoning_effort;
