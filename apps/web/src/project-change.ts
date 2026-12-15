import { useRef, useState } from "react";

import { HISTORICAL_ACKNOWLEDGEMENT_MESSAGE, historicalAcknowledgementUnavailable, renameOwnedProject }
  from "./rename-project.ts";
import { focusIsFree } from "./tree-change.ts";

export const PROJECT_CHANGED_SENTENCE = "项目已在别处更改，请刷新后重试。";

const UNCONFIRMED = {
  rename: "重命名未确认，标题已保留。请按 Enter 重试。",
  archive: "归档未确认。请重试。",
  restore: "恢复未确认。请重试。",
} as const;

export type ProjectCommand = keyof typeof UNCONFIRMED;

/** A Project as the page shows it before the click. */
export interface ProjectTarget {
  projectId: string;
  title: string;
  revision: string | undefined;
  archived?: boolean | undefined;
}

/** A command that the Server did not apply: its sentence, and what the author asked. */
export interface ProjectFailure {
  sentence: string;
  /** The title that the author typed for a rename. */
  typed?: string;
  /** The section that an archive or a restore asked for. */
  archived?: boolean;
  /** The focus was on nothing at the failure, so the input of a rename can take it. */
  focus: boolean;
}

/** An answer of the Server that applied the command, or that found the asked state already there. */
export interface ProjectAnswer {
  projectId: string;
  command: ProjectCommand;
  kind: "authoritative_applied" | "no_effect" | "conflicted";
  title: string;
  /**
   * The revision at which the Project has `title`: the new revision of an applied answer, and the sent revision of a
   * no-effect answer, because the Server compares the revision first.
   */
  revision: string;
  archived?: boolean;
}

/** What one Project shows during and after a command of the author, and the commands it can start. */
export interface ProjectChange {
  title: string;
  revision: string | undefined;
  archived: boolean | undefined;
  waits: boolean;
  failure: ProjectFailure | undefined;
  rename: (typed: string) => void;
  archive: () => void;
  restore: () => void;
  dismiss: () => void;
}

/**
 * The rename, archive, and restore of Projects (ADR 0123). The page shows the asked state from the click to the answer.
 * A failure keeps the state from before the click and gives one sentence. The owner stays through each change of the
 * view or of the row during the wait. It takes each answer in `onAnswer`.
 */
export function useProjectChanges(options: {
  baseUrl: string;
  fetchImpl: typeof fetch;
  cryptoImpl: Crypto;
  onAnswer: (answer: ProjectAnswer) => void;
}) {
  const [requests, setRequests] = useState(new Map<string, { title: string; archived?: boolean }>());
  const [failures, setFailures] = useState(new Map<string, ProjectFailure>());
  const sending = useRef(new Set<string>());
  const send = (command: ProjectCommand, target: ProjectTarget, title: string, typed?: string) => {
    const { projectId, revision } = target;
    if (revision === undefined || sending.current.has(projectId)) return;
    sending.current.add(projectId);
    const archived = command === "rename" ? undefined : command === "archive";
    put(setRequests, projectId, { title, ...(archived === undefined ? {} : { archived }) });
    put(setFailures, projectId);
    const fail = (sentence: string) => {
      put(setFailures, projectId, { sentence, ...(typed === undefined ? {} : { typed }),
        ...(archived === undefined ? {} : { archived }), focus: focusIsFree() });
    };
    void renameOwnedProject({ ...options, projectId, title, expectedProjectRevision: revision,
      ...(archived === undefined ? {} : { archived }) })
      .then(({ effect }) => {
        if (effect.kind === "conflicted") fail(PROJECT_CHANGED_SENTENCE);
        options.onAnswer({ projectId, command, kind: effect.kind, title, revision,
          ...(archived === undefined ? {} : { archived }),
          ...(effect.kind === "authoritative_applied" ? { title: effect.title, revision: effect.revision } : {}) });
      })
      .catch((error: unknown) => {
        fail(historicalAcknowledgementUnavailable(error) ? HISTORICAL_ACKNOWLEDGEMENT_MESSAGE : UNCONFIRMED[command]);
      })
      .finally(() => { sending.current.delete(projectId); put(setRequests, projectId); });
  };
  return {
    /** The Project `target` with the asked state of a waiting command over it. */
    of(target: ProjectTarget): ProjectChange {
      const request = requests.get(target.projectId);
      const failure = failures.get(target.projectId);
      return {
        title: request?.title ?? target.title,
        revision: target.revision,
        archived: request?.archived ?? target.archived,
        waits: request !== undefined,
        // The sentence goes when a later read shows the asked section or the typed title: the Server applied it.
        failure: failure?.archived !== undefined && failure.archived === target.archived ? undefined
          : failure?.typed !== undefined && failure.typed.trim() === target.title ? undefined : failure,
        rename: (typed) => {
          const title = typed.trim();
          if (title) send("rename", target, title, typed);
        },
        archive: () => { send("archive", target, target.title); },
        restore: () => { send("restore", target, target.title); },
        dismiss: () => { put(setFailures, target.projectId); },
      };
    },
  };
}

function put<T>(set: (change: (now: Map<string, T>) => Map<string, T>) => void, id: string, value?: T) {
  set((now) => {
    const next = new Map(now);
    if (value === undefined) next.delete(id); else next.set(id, value);
    return next;
  });
}
