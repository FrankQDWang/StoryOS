import { Fragment } from "react";
import type { ReactNode } from "react";

import type {
  AgentRunResultInspect, GetManuscriptTreeResponse, SkillCatalogEntry,
} from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import { RESEARCH_SYNTHESIS_SENTENCE, proposalSentence, type ShownRun } from "./assistant-run-outcome.ts";
import { AnswerText, answerPace } from "./answer-text.tsx";
import { MemoryLine } from "./memory-line.tsx";
import { memoryResult } from "./memory-writes.ts";
import { ProposalLocationLinks } from "./proposal-location-links.tsx";
import type { ProposalDestination } from "./proposal-navigation.ts";
import { ResearchTurn } from "./research-turn.tsx";
import { SkillUseList } from "./skill-use-list.tsx";
import type { AssistantContext } from "./writing-assistant-panel.tsx";

type ShownResult = Exclude<AgentRunResultInspect, { kind: "memory_write" | "memory_use" }>;

function resultLine(result: ShownResult): string {
  switch (result.kind) {
    case "proposal":
      return proposalSentence(result.locations);
    case "research_artifact":
      return RESEARCH_SYNTHESIS_SENTENCE;
    case "answer":
      return result.text;
  }
}

/**
 * Each result of a settled Run in the order in which the model made them (ADR 0091): a Proposal with its
 * change sentence and locations, a Research Artifact with its research turn, and the final answer text. A Run with
 * one result shows it as the decision of that kind did before. The Skills of the Run go after its first result. The
 * current turn also shows the sources of a Run with no Research Artifact after its first result, and `children` go
 * with the Research Artifact. Each of these results is a part of the answer that 复制 copies. The Memory writes and
 * the Memory uses are one memory line after the results (ADR 0130, ADR 0131).
 */
export function RunResultList({ run, answer = 0, results, context, history, tree, sourceChapterId, onNavigate, catalog,
  children }: {
  run: ShownRun;
  /** The place of the current answer among the answers of the Run (`nextAnswer`), for its pace. */
  answer?: number;
  /** The Skills that the page read, which give the name of a Skill for the author. */
  catalog: readonly SkillCatalogEntry[] | undefined;
  results: readonly AgentRunResultInspect[];
  context: AssistantContext | undefined;
  history: boolean;
  tree: GetManuscriptTreeResponse | undefined;
  sourceChapterId: string;
  onNavigate: ((destination: ProposalDestination) => void) | undefined;
  children?: ReactNode;
}) {
  const researched = results.some(result => result.kind === "research_artifact");
  const shown = results.filter((result): result is ShownResult => !memoryResult(result));
  // A Run with only Memory writes and uses shows its Skills and its sources below the memory line.
  const after = shown.length > 0 ? null : <>
    <SkillUseList run={run} catalog={catalog} />
    {context !== undefined && !history ? <ResearchTurn context={context} run={run} history={history}>{children}</ResearchTurn>
      : null}
  </>;
  // The last answer of the current turn continues the pacing of the text that grew while the Run worked (ADR 0145).
  const paced = history ? -1 : shown.map((result) => result.kind).lastIndexOf("answer");
  return <>{shown.map((result, index) => <Fragment key={index}>
    {result.kind === "answer" ? <AnswerText text={result.text} className="assistant-result" current={!history}
      pace={index === paced ? answerPace(run.run_id, answer, true) : undefined} />
      : <p className="assistant-result" data-assistant-result={history ? undefined : ""} data-answer-part="">
        {resultLine(result)}</p>}
    {index === 0 ? <SkillUseList run={run} catalog={catalog} /> : null}
    {context !== undefined && (result.kind === "research_artifact" || (!history && !researched && index === 0))
      ? <ResearchTurn context={context} run={run} history={history}
        artifactId={result.kind === "research_artifact" ? result.research_artifact_id : undefined}>{children}</ResearchTurn>
      : null}
    {result.kind === "proposal" ? <ProposalLocationLinks locations={result.locations} tree={tree}
      sourceChapterId={sourceChapterId} onNavigate={onNavigate} /> : null}
  </Fragment>)}
  <MemoryLine results={results} onOpen={context?.openMemoryEntry} />
  {after}</>;
}
