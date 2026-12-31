import { StoryOSProtocolError } from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import type { SkillCatalogEntry } from "../../../generated/typescript/storyos-public-release-1/client.mjs";

/** The most Skills that one message selects (ADR 0089). */
export const SKILL_SELECTION_LIMIT = 8;

/** The sentence when the deployment no longer offers a selected Skill (ADR 0089). */
export const SKILL_UNAVAILABLE_SENTENCE = "所选技能现在不可用，消息没有发送。请重新选择技能，或直接发送。";

/** `￥` is the character that a Chinese input method types for the `$` key. `/` is also a trigger character. */
const TRIGGERS = new Set(["$", "￥", "/"]);

/**
 * The trigger of the Skill picker that ends at the caret: a trigger character at the start of the text, after
 * white space for `$` and `￥`, or after a space or a line feed for `/`. The query is the characters after it up to
 * the caret, with no white space.
 */
export function skillTrigger(text: string, caret: number): { start: number; query: string } | undefined {
  for (let start = caret - 1; start >= 0; start -= 1) {
    const character = text[start]!;
    if (/\s/.test(character)) return undefined;
    const before = text[start - 1];
    if (TRIGGERS.has(character) && (before === undefined
      || (character === "/" ? before === " " || before === "\n" : /\s/.test(before)))) {
      return { start, query: text.slice(start + 1, caret) };
    }
  }
  return undefined;
}

/**
 * The Skills whose name or description has the query as a part, with no case difference, without the Skills that
 * the message already selects.
 */
export function filterSkills(skills: readonly SkillCatalogEntry[], query: string,
  selected: readonly string[]): SkillCatalogEntry[] {
  const part = query.toLowerCase();
  return skills.filter((skill) => (skill.reference.name.includes(part)
    || skill.description.toLowerCase().includes(part)) && !selected.includes(skill.reference.name));
}

/** The name of a Skill for the author: its description before the first `：`, else its name. */
export function skillTitle(skill: SkillCatalogEntry): string {
  const end = skill.description.indexOf("：");
  return (end < 0 ? "" : skill.description.slice(0, end).trim()) || skill.reference.name;
}

/** The name that a Skill shows: its name in the Skill list, from the Skills that the page read, else its package name. */
export function shownSkillName(name: string, catalog: readonly SkillCatalogEntry[] | undefined): string {
  const skill = catalog?.find((entry) => entry.reference.name === name);
  return skill === undefined ? name : skillTitle(skill);
}

/**
 * The text of a message in which the author wrote nothing: the shown names of its Skills, in the order of the package
 * names, as the Server gives the Skills of a message. With no Skill it is empty.
 */
export function skillNamesText(names: readonly string[], catalog: readonly SkillCatalogEntry[] | undefined): string {
  return [...names].sort().map((name) => shownSkillName(name, catalog)).join("、");
}

/** The text that the author wrote in a sent message: none when its text is only the names of its Skills. */
export function writtenText(message: string, names: readonly string[] | undefined,
  catalog: readonly SkillCatalogEntry[] | undefined): string {
  return message === skillNamesText(names ?? [], catalog) ? "" : message;
}

/** True when `createAgentRun` refused because the deployment does not offer a selected Skill. */
export function skillSelectionUnavailable(error: unknown): boolean {
  if (!(error instanceof StoryOSProtocolError) || error.status !== 422 || typeof error.responseBody !== "string") {
    return false;
  }
  try {
    return (JSON.parse(error.responseBody) as { code?: string }).code === "skill_selection_unavailable";
  } catch {
    return false;
  }
}
