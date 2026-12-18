import { useRef, useState } from "react";

import type { FirstLine } from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import { PROJECT_CHANGED_SENTENCE } from "./project-change.ts";
import { HISTORICAL_ACKNOWLEDGEMENT_MESSAGE, historicalAcknowledgementUnavailable, renameOwnedProject }
  from "./rename-project.ts";

export const FIRST_LINE_UNSAVED_SENTENCE = "段落首行未保存。请重试。";

/** The open Project with its title, its revision, and the default first line of its paragraphs. */
export interface FirstLineProject {
  projectId: string;
  title: string;
  revision: string | undefined;
  firstLine: FirstLine;
}

/** The default first line of the open Project, as the settings and the manuscript show it. */
export interface FirstLineSetting {
  shown: FirstLine;
  /** The sentence of the last change that the Server did not apply. */
  failure: string | undefined;
  choose: (value: FirstLine) => void;
}

/**
 * The default first line of the paragraphs of a Project (ADR 0126). The page shows the asked value from the click to the
 * answer (ADR 0123). A failure shows the value from before the click and one sentence. The owner takes the answer of
 * an applied change in `onApplied`: its title and its new revision.
 */
export function useParagraphFirstLineSetting(options: {
  baseUrl: string;
  fetchImpl: typeof fetch;
  cryptoImpl: Crypto;
  project: FirstLineProject | undefined;
  onApplied: (answer: { projectId: string; title: string; revision: string; firstLine: FirstLine }) => void;
}): FirstLineSetting {
  const [asked, setAsked] = useState<{ projectId: string; value: FirstLine }>();
  const [failure, setFailure] = useState<{ projectId: string; sentence: string }>();
  const sending = useRef(false);
  const { project } = options;
  const own = <T extends { projectId: string }>(value: T | undefined) =>
    value !== undefined && value.projectId === project?.projectId ? value : undefined;
  return {
    shown: own(asked)?.value ?? project?.firstLine ?? "indented",
    failure: own(failure)?.sentence,
    choose: (value) => {
      if (project === undefined || project.revision === undefined || sending.current) return;
      setFailure(undefined);
      if (value === project.firstLine) return;
      const { projectId, title, revision } = project;
      sending.current = true;
      setAsked({ projectId, value });
      void renameOwnedProject({ baseUrl: options.baseUrl, fetchImpl: options.fetchImpl,
        cryptoImpl: options.cryptoImpl, projectId, title, expectedProjectRevision: revision, paragraphFirstLine: value })
        .then(({ effect }) => {
          if (effect.kind === "conflicted") {
            setFailure({ projectId, sentence: PROJECT_CHANGED_SENTENCE });
            return;
          }
          // A no-effect answer finds the asked value already there, at the sent revision.
          options.onApplied(effect.kind === "authoritative_applied"
            ? { projectId, title: effect.title, revision: effect.revision, firstLine: value }
            : { projectId, title, revision, firstLine: value });
        })
        .catch((error: unknown) => {
          setFailure({ projectId, sentence: historicalAcknowledgementUnavailable(error)
            ? HISTORICAL_ACKNOWLEDGEMENT_MESSAGE : FIRST_LINE_UNSAVED_SENTENCE });
        })
        .finally(() => { sending.current = false; setAsked(undefined); });
    },
  };
}
