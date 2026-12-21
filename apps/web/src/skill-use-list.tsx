import type { SkillCatalogEntry } from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import { settledRun, type ShownRun } from "./assistant-run-outcome.ts";
import { shownSkillName } from "./skill-selection.ts";

/**
 * The Skills that a settled Run used, in one line with each name one time, in the order of the Run read.
 * A Skill that the author selected and a Skill that the Agent loaded show in the same way,
 * and the line shows no reason of the Agent. The panel shows the line for the current turn and for each history turn,
 * from the shown data that it holds for the turn: the Run read, or the row of the Conversation
 * read (ADR 0115). Each Skill shows its name for the author from `catalog` (issue 2524). A Run with no Skill shows no line. The line has no control and shows no `SKILL.md` (ADR 0040).
 */
export function SkillUseList({ run, catalog }: { run: ShownRun; catalog: readonly SkillCatalogEntry[] | undefined }) {
  const names = [...new Set((settledRun(run) ? run.skill_uses ?? [] : []).map((use) => shownSkillName(use.name, catalog)))];
  return names.length === 0 ? null
    : <p className="assistant-skill-uses" data-assistant-skill-uses="">用了技能：{names.join("、")}</p>;
}
