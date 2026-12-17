import { useLayoutEffect, useRef, useState, type KeyboardEvent, type RefObject, type SyntheticEvent } from "react";
import type { SkillCatalogEntry, SkillPackageReference }
  from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import { Menu, menuRowId } from "./menu.tsx";
import { filterSkills, SKILL_SELECTION_LIMIT, skillTitle, skillTrigger } from "./skill-selection.ts";
import { SkillSymbol } from "./ui-symbols.tsx";

const PICKER_ID = "skill-picker";
const LIST_HEIGHT = 226;

/** True when the key is part of an input-method composition. Safari gives the key that ends one the key code 229. */
export const composing = (event: KeyboardEvent<Element>) =>
  event.nativeEvent.isComposing || event.keyCode === 229;

/**
 * The Skill picker of the composer (ADR 0089) and the Skills that the next message
 * selects. The selection is state of the composer only, so a reload of the page drops it.
 */
export function useSkillPicker({ skills, message, allowed, onMessage, composer }: {
  /** The Skills of the deployment, or `undefined` when the read failed. */
  skills: readonly SkillCatalogEntry[] | undefined;
  message: string;
  /** False while the composer steers a Run in progress. */
  allowed: boolean;
  onMessage: (message: string) => void;
  composer: RefObject<HTMLElement | null>;
}) {
  const [selected, setSelected] = useState<SkillPackageReference[]>([]);
  const [caret, setCaret] = useState<number>();
  // The trigger whose list the author closed with Escape or with a press or a focus beside the list.
  const [dismissed, setDismissed] = useState<number>();
  const [activeIndex, setActiveIndex] = useState(0);
  const field = useRef<HTMLTextAreaElement>(null);
  const placedCaret = useRef<number>(undefined);
  const trigger = caret === undefined ? undefined : skillTrigger(message, caret);
  const entries = !allowed || skills === undefined || selected.length >= SKILL_SELECTION_LIMIT
    || trigger === undefined || trigger.start === dismissed ? []
    : filterSkills(skills, trigger.query, selected.map((skill) => skill.name));
  const active = Math.min(activeIndex, entries.length - 1);

  useLayoutEffect(() => {
    if (placedCaret.current === undefined) return;
    field.current?.setSelectionRange(placedCaret.current, placedCaret.current);
    placedCaret.current = undefined;
  }, [message]);

  const choose = (entry: SkillCatalogEntry) => {
    if (trigger === undefined || caret === undefined) return;
    onMessage(message.slice(0, trigger.start) + message.slice(caret));
    setSelected([...selected, entry.reference]);
    setCaret(trigger.start);
    placedCaret.current = trigger.start;
  };

  return {
    selected,
    /** Removes the Skills that a send takes. */
    take: (skills: readonly SkillPackageReference[]) =>
      setSelected((now) => now.filter((skill) => !skills.some((sent) => sent.name === skill.name))),
    /** Puts back the Skills of a message that the Server did not admit (ADR 0123). */
    restore: (skills: readonly SkillPackageReference[]) => setSelected([...skills]),
    remove: (name: string) => setSelected(selected.filter((skill) => skill.name !== name)),
    /** Adds a Skill that the card of selected text chose, when the message does not select it and has room. */
    add: (skill: SkillPackageReference) => setSelected((now) => now.length >= SKILL_SELECTION_LIMIT
      || now.some((item) => item.name === skill.name) ? now : [...now, skill]),
    /** Call it from the change handler of the text field. */
    edited: (text: string, at: number) => {
      setCaret(at);
      setActiveIndex(0);
      if (skillTrigger(text, at) === undefined) setDismissed(undefined);
    },
    field: {
      ref: field,
      onSelect: (event: SyntheticEvent<HTMLTextAreaElement>) => setCaret(event.currentTarget.selectionStart),
      onKeyDown: (event: KeyboardEvent<HTMLTextAreaElement>) => {
        if (entries.length === 0 || composing(event)) return;
        if (event.key === "ArrowDown" || event.key === "ArrowUp") {
          event.preventDefault();
          setActiveIndex((active + (event.key === "ArrowDown" ? 1 : entries.length - 1)) % entries.length);
        } else if (event.key === "Enter" && !event.shiftKey && !event.metaKey && !event.ctrlKey) {
          // Shift+Enter and Cmd+Enter (Ctrl+Enter) go to the composer. Alt+Enter selects, as Enter does.
          event.preventDefault();
          choose(entries[active]!);
        } else if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          setDismissed(trigger?.start);
        }
      },
      "aria-controls": entries.length === 0 ? undefined : PICKER_ID,
      "aria-activedescendant": entries.length === 0 ? undefined
        : menuRowId(PICKER_ID, entries[active]!.reference.name),
    },
    // The list has the width of the composer, 6 px above it. At most six rows and a half show, so a cut row shows
    // that more rows follow.
    list: entries.length === 0 ? null : <Menu label="选择技能" marker="data-skill-picker" control={field}
      onClose={() => setDismissed(trigger?.start)}
      field={{ id: PICKER_ID, active: entries[active]!.reference.name,
        onActive: (name) => setActiveIndex(entries.findIndex((entry) => entry.reference.name === name)) }}
      place={() => {
        const box = composer.current?.getBoundingClientRect();
        return { x: box?.left ?? 0, y: (box?.top ?? 0) - 6, width: box?.width ?? 0, edge: "left", side: "above",
          maxHeight: LIST_HEIGHT };
      }}
      groups={[{ heading: "技能", rows: entries.map((entry) => ({ key: entry.reference.name,
        label: skillTitle(entry), symbol: <SkillSymbol />, data: { "data-skill-option": entry.reference.name },
        onChoose: () => choose(entry) })) }]} />,
  };
}
