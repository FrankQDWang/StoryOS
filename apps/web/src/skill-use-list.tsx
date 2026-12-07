import { settledRun, type ShownRun } from "./assistant-run-outcome.ts";

/**
 * The Skills that a settled Run used, in one line with each name one time, in the order of the Run read (ADR 0108
 * section 1, which changes ADR 0089 section 8). A Skill that the author selected and a Skill that the Agent loaded
 * show in the same way, and the line shows no reason of the Agent. The panel shows the line for the current turn and
 * for each history turn, from the shown data that it holds for the turn: the Run read, or the row of the Conversation
 * read (ADR 0115). A Run with no Skill shows no line. The line has no control and shows no `SKILL.md` (ADR 0040).
 */
export function SkillUseList({ run }: { run: ShownRun }) {
  const names = [...new Set((settledRun(run) ? run.skill_uses ?? [] : []).map((use) => use.name))];
  return names.length === 0 ? null
    : <p className="assistant-skill-uses" data-assistant-skill-uses="">用了技能：{names.join("、")}</p>;
}
