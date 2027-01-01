import type { ReactNode } from "react";

import type { GetManuscriptTreeResponse } from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import { RESEARCH_SYNTHESIS_SENTENCE, proposalSentence, type ShownRun } from "./assistant-run-outcome.ts";
import { ProposalLocationLinks, type OpenSuggestions } from "./proposal-location-links.tsx";
import type { ProposalFocus } from "./proposal-focus.ts";
import { ResearchTurn } from "./research-turn.tsx";
import { type ClosedReplacement, ReplacementCard } from "./replacement-card.tsx";
import type { CardResult } from "./run-work.ts";
import type { AssistantContext } from "./writing-assistant-panel.tsx";

function resultLine(result: CardResult): string {
  switch (result.kind) {
    case "proposal":
      return proposalSentence(result.locations);
    case "replacement":
      return result.summary;
    case "research_artifact":
      return RESEARCH_SYNTHESIS_SENTENCE;
  }
}

/** What the cards of a turn need of the panel. */
export type CardContext = {
  context: AssistantContext | undefined;
  tree: GetManuscriptTreeResponse | undefined;
  suggestions?: OpenSuggestions | undefined;
  /** The replacements of the shown path that a newer one closes, by their call. */
  closed?: ReadonlyMap<string, ClosedReplacement>;
  onNavigate: ((destination: ProposalFocus) => void) | undefined;
};

/**
 * One result of a Run: a Proposal with its change sentence and locations, a replacement with its card, or a Research
 * Artifact with its research turn. 复制 copies its sentence. `lines` are the lines below the sentence, for example the
 * calls with an unknown outcome.
 */
export function RunCard({ run, result, current, lines, context, tree, suggestions, closed, onNavigate }: CardContext & {
  run: ShownRun;
  result: CardResult;
  /** True for a card of the current turn. */
  current: boolean;
  lines: ReactNode;
}) {
  return <>
    <p className="assistant-result" data-assistant-result={current ? "" : undefined} data-answer-part="">
      {resultLine(result)}</p>
    {lines}
    {result.kind === "research_artifact" && context !== undefined
      ? <ResearchTurn context={context} run={run} artifactId={result.research_artifact_id} /> : null}
    {result.kind === "replacement" ? <ReplacementCard result={result} closed={closed?.get(result.tool_call_id)} /> : null}
    {result.kind === "proposal" ? <ProposalLocationLinks locations={result.locations} tree={tree} decided={context?.decided} suggestions={suggestions}
      onPointer={context?.onChapterPointer} onNavigate={onNavigate} /> : null}
  </>;
}
