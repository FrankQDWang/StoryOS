import { useSyncExternalStore } from "react";
import type { ProjectScope, SkillCatalogEntry, SkillPackageReference }
  from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import type { DraftReference } from "./selection-reference-draft.ts";

/**
 * What the composer of one Project gives to the card of selected text (docs/design/ui-standards.md, "Manuscript"). The
 * composer owns each state and each step: the card has no send and no Skill choice of its own.
 */
export type ComposerPort = {
  /** True when a message with the text of the card and its Selection References can start now. */
  canSend: boolean;
  /** The Skills that the next message can add now, or none while the composer takes no Skill. */
  skills: readonly SkillCatalogEntry[];
  /** Sends the text with the references as one message, and gives false when the send did not start. */
  send: (text: string, entries: readonly Omit<DraftReference, "key">[], tracked: Set<string>) => boolean;
  /** Adds the Skill to the next message, opens the panel, and gives the message field the focus. */
  addSkill: (skill: SkillPackageReference) => void;
  /** Opens the panel. */
  reveal: () => void;
  /** The view of the composer changes, and the composer of the next view takes its unsent message. */
  leaves: () => void;
  /** The Run that a press of 重新生成 can replace now, or `undefined` when a press cannot start. */
  regenerable: string | undefined;
  /** Sends 重新生成 of `runId` with the waits of a send; false when `runId` is not `regenerable`. */
  regenerate: (runId: string) => boolean;
};

const ports = new Map<string, ComposerPort>();
// The texts of the cards that closed with text in their field, and the message of a composer that went with its view,
// for the composer of their Project.
type KeptText = { text: string; edit: boolean; skills: readonly SkillPackageReference[];
  /** The composer of an earlier view gave the text at a change of the view. */
  moved: boolean };
const kept = new Map<string, KeptText[]>();
const listeners = new Set<() => void>();

const keyOf = (scope: ProjectScope) => `${scope.owner_user_id}:${scope.project_id}`;
const changed = () => { for (const listener of listeners) listener(); };
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};

/** The composer gives its port, or `undefined` when it goes. */
export function publishComposerPort(scope: ProjectScope, port: ComposerPort | undefined): void {
  if (port === undefined) ports.delete(keyOf(scope));
  else ports.set(keyOf(scope), port);
  changed();
}

export function useComposerPort(scope: ProjectScope | undefined): ComposerPort | undefined {
  return useSyncExternalStore(subscribe, () => scope === undefined ? undefined : ports.get(keyOf(scope)));
}

/**
 * Keeps the text of a card that closed, until the composer of its Project takes it. `edit: false` is a message that the
 * Server gave back, or that had no command when its view went: as the give-back of the sending module, it is not an edit
 * of the author, and it goes before the draft.
 */
export function keepCardText(scope: ProjectScope, text: string,
  { edit = true, skills = [], moved = false }: Partial<Omit<KeptText, "text">> = {}): void {
  kept.set(keyOf(scope), [...kept.get(keyOf(scope)) ?? [], { text, edit, skills, moved }]);
  changed();
}

/** The number of kept texts of the Project, for a render of the composer. */
export function useKeptCardTexts(scope: ProjectScope | undefined): number {
  return useSyncExternalStore(subscribe, () => scope === undefined ? 0 : kept.get(keyOf(scope))?.length ?? 0);
}

/**
 * Gives the kept texts of the Project, and removes them: the messages that did not go (`back`), the texts of the cards
 * and of a composer that went, the Skills of that composer, `edit` when a card that closed makes an edit of the author,
 * and `moved` when the composer of an earlier view gave its field.
 */
export function takeKeptTexts(scope: ProjectScope) {
  const entries = kept.get(keyOf(scope)) ?? [];
  kept.delete(keyOf(scope));
  if (entries.length > 0) changed();
  return { back: entries.flatMap(({ text, edit }) => edit ? [] : [text]),
    texts: entries.flatMap(({ text, edit }) => edit ? [text] : []), edit: entries.some(({ edit, moved }) => edit && !moved),
    skills: entries.flatMap(({ skills }) => skills), moved: entries.some(({ moved }) => moved) };
}

/** The port of the composer of the Project, outside a render. */
export function composerPortOf(scope: ProjectScope): ComposerPort | undefined {
  return ports.get(keyOf(scope));
}
