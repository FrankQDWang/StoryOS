import { Fragment } from "react";
import type { ReactNode } from "react";

import type {
  AgentRunResultInspect, GetManuscriptTreeResponse, SkillCatalogEntry,
} from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import {
  RESEARCH_SYNTHESIS_SENTENCE, proposalSentence, settledRun, failedCallLines, type ShownRun,
} from "./assistant-run-outcome.ts";
import { AnswerText, answerPace } from "./answer-text.tsx";
import { MemoryLine } from "./memory-line.tsx";
import { memoryResult } from "./memory-writes.ts";
import { ProposalLocationLinks } from "./proposal-location-links.tsx";
import type { ProposalDestination } from "./proposal-navigation.ts";
import { ResearchTurn, UnknownCallList } from "./research-turn.tsx";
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
 * The key of `result` in the list, so that a result keeps its rows when a result comes before it (issue 2530). A
 * revision keeps the `proposal_id`, so two results of one Run can have one Proposal; each has its own Decision.
 */
function resultKey(result: ShownResult, index: number): string {
  switch (result.kind) {
    case "proposal":
      return `proposal:${result.decision_id}`;
    case "research_artifact":
      return `research:${result.research_artifact_id}`;
    case "answer":
      return `answer:${index}`;
  }
}

/**
 * Each result of a settled Run in the order in which the model made them (ADR 0091): a Proposal with its
 * change sentence and locations, a Research Artifact with its research turn, and the final answer text. A Run with
 * one result shows it as the decision of that kind did before. The Skills of the Run go after its first result. The
 * current turn also shows the source list of a Run with no Research Artifact after its first result, and `children` go
 * with the Research Artifact. Each of these results is a part of the answer that 复制 copies. A history turn with no
 * Research Artifact shows only its calls with an unknown outcome in that place (issue 2539). The line of each failed
 * research call of a function request goes after the results (issue 2530). The Memory writes and the Memory
 * uses are one memory line after the results (ADR 0130, ADR 0131). While the Run works, the list has only its
 * Proposals and its source list, and each keeps its place and its rows when the Run settles. Only a Research Artifact,
 * which shows from the end, takes the source list to its own place.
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
  const settled = settledRun(run);
  const researched = results.some(result => result.kind === "research_artifact");
  const shown = results.filter((result): result is ShownResult => !memoryResult(result));
  const callLines = settled && run.decision.kind === "tool_request" ? failedCallLines(run.decision.calls) : undefined;
  // A Run with only Memory writes and uses shows its Skills and its sources below the memory line.
  const after = !settled || shown.length > 0 ? null : <>
    <SkillUseList run={run} catalog={catalog} />
    {history ? <UnknownCallList run={run} />
      : context === undefined ? null : <ResearchTurn context={context} run={run}>{children}</ResearchTurn>}
  </>;
  // The last answer of the current turn continues the pacing of the text that grew while the Run worked (ADR 0145).
  const paced = history ? -1 : shown.map((result) => result.kind).lastIndexOf("answer");
  return <>{shown.map((result, index) => <Fragment key={resultKey(result, index)}>
    {result.kind === "answer" ? <AnswerText text={result.text} className="assistant-result" current={!history}
      pace={index === paced ? answerPace(run.run_id, answer, true) : undefined} />
      : <p className="assistant-result" data-assistant-result={history ? undefined : ""} data-answer-part="">
        {resultLine(result)}</p>}
    {settled && index === 0 ? <SkillUseList run={run} catalog={catalog} /> : null}
    {context !== undefined
      && (result.kind === "research_artifact" || (!history && !researched && index === 0))
      ? <ResearchTurn context={context} run={run} history={history}
        artifactId={result.kind === "research_artifact" ? result.research_artifact_id : undefined}>{children}</ResearchTurn>
      : null}
    {settled && history && !researched && index === 0 ? <UnknownCallList run={run} /> : null}
    {result.kind === "proposal" ? <ProposalLocationLinks locations={result.locations} tree={tree}
      sourceChapterId={sourceChapterId} onNavigate={onNavigate} /> : null}
  </Fragment>)}
  {callLines === undefined ? null
    : <p className="assistant-result" data-assistant-result={history ? undefined : ""}>{callLines}</p>}
  {settled ? <MemoryLine results={results} onOpen={context?.openMemoryEntry} /> : null}
  {after}</>;
}
