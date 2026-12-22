import { useEffect, useState } from "react";

import { getResearchArtifact } from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import type { ResearchArtifactInspect } from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import {
  researchArtifactLines, settledRun, unknownCallLines, type ShownRun,
} from "./assistant-run-outcome.ts";
import type { AssistantContext } from "./writing-assistant-panel.tsx";

type ReadContext = Pick<AssistantContext, "scope" | "baseUrl" | "fetchImpl">;

// The research of a settled Run does not change (ADR 0087), so the page reads each Research Artifact once; a failed read
// can repeat.
const artifactReads = new Map<string, Promise<ResearchArtifactInspect | undefined>>();

function readOnce<T>(cache: Map<string, Promise<T | undefined>>, key: string, read: () => Promise<T | undefined>) {
  let pending = cache.get(key);
  if (pending === undefined) {
    pending = read().catch(() => undefined).then((value) => {
      if (value === undefined) cache.delete(key);
      return value;
    });
    cache.set(key, pending);
  }
  return pending;
}

/** The Research Artifact of the Run, when the response has the Scope of the context and the Run. */
function readArtifact(context: ReadContext, runId: string, researchArtifactId: string) {
  const { scope } = context;
  return readOnce(artifactReads, `${scope.owner_user_id}:${scope.project_id}:${runId}`, async () => {
    const read = await getResearchArtifact({ baseUrl: context.baseUrl, fetchImpl: context.fetchImpl,
      projectId: scope.project_id, researchArtifactId });
    return read.artifact.lineage.run_id === runId && read.project_scope.owner_user_id === scope.owner_user_id
      && read.project_scope.project_id === scope.project_id ? read.artifact : undefined;
  });
}

function researchArtifactId(run: ShownRun): string | undefined {
  return run.decision.kind === "research_synthesis" ? run.decision.research_artifact_id : undefined;
}

/** The list of the lines of the research calls of `run` that may have run, or nothing. */
export function UnknownCallList({ run }: { run: ShownRun }) {
  const lines = unknownCallLines(run);
  return lines.length === 0 ? null
    : <ul data-assistant-unknown-calls="">{lines.map((line, index) => <li key={index}>{line}</li>)}</ul>;
}

/**
 * The summary, the claims, and the citation list of the Research Artifact of one settled Run (ADR 0087). A Run with no
 * Research Artifact and a failed read show nothing.
 */
export function ResearchTurn({ context, run, artifactId = researchArtifactId(run) }: {
  context: ReadContext;
  run: ShownRun;
  /** The Research Artifact of the Run that the turn shows. */
  artifactId?: string | undefined;
}) {
  const [artifact, setArtifact] = useState<{ runId: string; read: ResearchArtifactInspect }>();
  const runId = run.run_id;
  const settled = settledRun(run);
  const { scope, baseUrl, fetchImpl } = context;

  useEffect(() => {
    if (!settled || artifactId === undefined) return;
    let active = true;
    void readArtifact({ scope, baseUrl, fetchImpl }, runId, artifactId).then((value) => {
      if (active && value !== undefined) setArtifact({ runId, read: value });
    });
    return () => { active = false; };
  }, [scope.owner_user_id, scope.project_id, baseUrl, fetchImpl, runId, settled, artifactId]);

  const artifactLines = artifact?.runId === runId ? researchArtifactLines(artifact.read) : undefined;
  return artifactLines === undefined ? null
    : <div className="assistant-research-artifact" data-assistant-research-artifact="" data-answer-part="">
      <p>{artifact!.read.summary}</p>
      <ul aria-label="研究结论">{artifactLines.claims.map((line, index) => <li key={index}>{line}</li>)}</ul>
      <ul aria-label="结论引用的来源" data-assistant-research-citations="">
        {artifactLines.citations.map((line, index) => <li key={index}>{line}</li>)}
      </ul>
    </div>;
}
