import { useRef, useState } from "react";

import { getProject, type FirstLine } from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import type { ControlledProjectState, ProjectActivityEvent } from "./editor-types.ts";

/** The title, the revision, and the default first line of the paragraphs of one Project (ADR 0126). */
export interface ProjectFields {
  projectId: string;
  title: string;
  revision: string;
  firstLine: FirstLine;
}

/** The fields of a state that opened a Project. The open takes the three from one Project read. */
export function fieldsOf(state: ControlledProjectState): ProjectFields | undefined {
  return state.kind === "project-ready" || state.kind === "empty-project-ready"
    ? { projectId: state.project.project.project_id, title: state.project.project.title, revision: state.revision,
      firstLine: state.project.paragraph_first_line }
    : undefined;
}

/**
 * The one owner of the title, the revision, and the default first line of the open Project in the page. It takes the
 * three only together, and never at an older revision than it holds:
 * - the read of an open: `getProject` gives the three;
 * - the answer of a Project command of the page: the effect gives the title and the revision, and the first line is the
 *   sent one, else the held one, because the Project of a command response has no first line;
 * - the read after an Activity event `project_updated` of another tab: `getProject` gives the three;
 * - the read that the queue of the Project commands asks for after a conflict or an unknown result (`readNow`).
 * A failed read after `project_updated` is owed: each next Activity read reads again until a read succeeds. A take of
 * another Project ends the owed read and the read that runs.
 */
export function useProjectFields(options: { baseUrl: string; fetchImpl: typeof fetch; opened: ControlledProjectState }) {
  const held = useRef(fieldsOf(options.opened));
  const [shown, setShown] = useState(held.current);
  // The revision of the last `project_updated` that no read gave yet.
  const owed = useRef<string>(undefined);
  // The read that runs. A take of another Project ends it, and its answer then goes away.
  const reading = useRef<object>(undefined);
  const hold = (next: ProjectFields | undefined) => {
    const now = held.current;
    if (next !== undefined && now?.projectId === next.projectId && BigInt(next.revision) < BigInt(now.revision)) return;
    if (now?.projectId !== next?.projectId) {
      owed.current = undefined;
      reading.current = undefined;
    }
    held.current = next;
    setShown(next);
  };
  const read = (projectId: string) => {
    if (reading.current !== undefined) return;
    const flight = {};
    reading.current = flight;
    void getProject({ baseUrl: options.baseUrl, fetchImpl: options.fetchImpl, projectId }).then((answer) => {
      if (reading.current !== flight) return;
      if (owed.current !== undefined && BigInt(answer.revision) >= BigInt(owed.current)) owed.current = undefined;
      hold({ projectId, title: answer.project.title, revision: answer.revision, firstLine: answer.paragraph_first_line });
    }).catch(() => {}).finally(() => { if (reading.current === flight) reading.current = undefined; });
  };
  return {
    /** The fields that the page shows now. */
    shown,
    /** The fields at this moment, also before the next render. */
    now: () => held.current,
    /** Takes the fields of a state that the page opens. Another Project replaces them. */
    take: (state: ControlledProjectState) => { hold(fieldsOf(state)); },
    /** Takes the fields of the answer of a Project command of the page. */
    answered: hold,
    /**
     * Reads the Project in a read that starts now, also while an earlier read runs, and gives its fields. The queue of
     * the Project commands asks for it after a conflict or an unknown result (#2395).
     */
    readNow: async (projectId: string): Promise<ProjectFields> => {
      const answer = await getProject({ baseUrl: options.baseUrl, fetchImpl: options.fetchImpl, projectId });
      const fields = { projectId, title: answer.project.title, revision: answer.revision,
        firstLine: answer.paragraph_first_line };
      if (owed.current !== undefined && BigInt(answer.revision) >= BigInt(owed.current)) owed.current = undefined;
      if (held.current?.projectId === projectId) hold(fields);
      return fields;
    },
    /** Reads the Project after a `project_updated` with a later revision, or at each Activity read while a read is owed. */
    activity: (events: readonly ProjectActivityEvent[]) => {
      const now = held.current;
      if (now === undefined) return;
      const revision = events.filter((event) => event.event_kind === "project_updated").at(-1)?.payload.revision;
      if (typeof revision === "string" && BigInt(revision) > BigInt(now.revision)
        && (owed.current === undefined || BigInt(revision) > BigInt(owed.current))) owed.current = revision;
      if (owed.current !== undefined && BigInt(owed.current) > BigInt(now.revision)) read(now.projectId);
      else owed.current = undefined;
    },
  };
}
