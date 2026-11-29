import type { GetAgentRunResponse } from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import { settledRun } from "./assistant-run-outcome.ts";

/**
 * The Skills that a settled Run used, in one line with each name one time, in the order of the Run read (ADR 0108
 * section 1, which changes ADR 0089 section 8). A Skill that the author selected and a Skill that the Agent loaded
 * show in the same way, and the line shows no reason of the Agent. The panel shows the line for the current turn and
 * for each history turn, from the Run read that it holds for the turn. A Run with no Skill shows no line. The line
 * has no control and shows no `SKILL.md` (ADR 0040).
 */
export function SkillUseList({ run }: { run: GetAgentRunResponse }) {
  const names = [...new Set((settledRun(run) ? run.skill_uses ?? [] : []).map((use) => use.name))];
  return names.length === 0 ? null
    : <p className="assistant-skill-uses" data-assistant-skill-uses="">用了技能：{names.join("、")}</p>;
}
