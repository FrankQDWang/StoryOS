import { useRef, useState } from "react";

import { StoryOSProtocolError, type FirstLine }
  from "../../../generated/typescript/storyos-public-release-1/client.mjs";

import { HISTORICAL_ACKNOWLEDGEMENT_MESSAGE, historicalAcknowledgementUnavailable, renameOwnedProject }
  from "./rename-project.ts";
import { editsProject } from "./project-edit-lock.ts";
import { UNKNOWN_SAVE_SENTENCE } from "./save-sentences.ts";
import { focusIsFree } from "./tree-change.ts";

export const PROJECT_CHANGED_SENTENCE = "项目已在别处更改，请刷新后重试。";
/** The sentence of a change of the default first line that the Server refused or failed with an answer. */
const FIRST_LINE_UNSAVED_SENTENCE = "段落首行未保存。请重试。";

const UNCONFIRMED = {
  rename: "重命名未确认，标题已保留。请按 Enter 重试。",
  archive: "归档未确认。请重试。",
  restore: "恢复未确认。请重试。",
  first_line: UNKNOWN_SAVE_SENTENCE,
} as const;

export type ProjectCommand = keyof typeof UNCONFIRMED;

/** A Project as the page shows it before the click. */
export interface ProjectTarget {
  projectId: string;
  title: string;
  revision: string | undefined;
  archived?: boolean | undefined;
  /** The default first line of the paragraphs (ADR 0126), when the page knows it. */
  firstLine?: FirstLine | undefined;
}

/** A command that the Server did not apply: its sentence, and what the author asked. */
export interface ProjectFailure {
  command: ProjectCommand;
  sentence: string;
  /** The title that the author typed for a rename. */
  typed?: string;
  /** The section that an archive or a restore asked for. */
  archived?: boolean;
  /** The first line that a change of the default asked for. */
  firstLine?: FirstLine;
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
  /** The sent first line. A rename, an archive, and a restore send none. */
  firstLine?: FirstLine;
}

/** What one Project shows during and after a command of the author, and the commands it can start. */
export interface ProjectChange {
  title: string;
  revision: string | undefined;
  archived: boolean | undefined;
  firstLine: FirstLine | undefined;
  waits: boolean;
  /** The commands that wait: the one whose answer the page waits for, and the ones after it. */
  waitsFor: readonly ProjectCommand[];
  /** The failure of the title or of the section, the later one when both failed. */
  failure: ProjectFailure | undefined;
  /** The failure of the default first line. */
  firstLineFailure: ProjectFailure | undefined;
  rename: (typed: string) => void;
  archive: () => void;
  restore: () => void;
  /** Asks for the default first line of the paragraphs of the Project. */
  chooseFirstLine: (value: FirstLine) => void;
  /**
   * Waits for the end of each change of the default first line that shows now. True when the Server has each value: an
   * applied answer, a read after an unknown result or a conflict that shows the asked value, or a later choice that
   * takes its place. False for a refusal, or for a read that fails or shows another value. Then an export does not
   * start (#2366, #2395).
   */
  firstLineSaved: () => Promise<boolean>;
  dismiss: () => void;
}

/**
 * One action of the author on a Project: what it asks for. A change of the default first line has its end: true when
 * the Server has the value, or when a later choice takes its place.
 */
type Asked = { command: ProjectCommand; title: string; typed?: string; archived?: boolean; firstLine?: FirstLine;
  end?: { saved: Promise<boolean>; settle: (saved: boolean) => void };
  /** The command of the action went. */
  sent?: boolean;
  /** The sentence of a sent action whose result the page does not know. It shows only when the read after it fails or
   * shows another value. */
  sentence?: string };

const firstLineAsked = (title: string, firstLine: FirstLine): Asked => {
  let settle: (saved: boolean) => void = () => {};
  const saved = new Promise<boolean>((resolve) => { settle = resolve; });
  return { command: "first_line", title, firstLine, end: { saved, settle } };
};

/** The field of a Project that a command changes. Each field has its own failure. */
const fieldOf = (command: ProjectCommand) => command === "rename" ? "title"
  : command === "first_line" ? "first_line" : "archived";
const failureKey = (projectId: string, command: ProjectCommand) => `${projectId}\n${fieldOf(command)}`;

/**
 * True when the result of a Project command can be applied with no answer to the page: a lost answer, a 5xx, a 2xx whose
 * body the page cannot read, or an acknowledgement that the Server cannot give again. A refusal of the command (a 4xx)
 * and an answer are known.
 */
const resultUnknown = (error: unknown) => !(error instanceof StoryOSProtocolError) || error.status === undefined
  || error.status < 400 || error.status >= 500 || historicalAcknowledgementUnavailable(error);

/** True when the Project `target` has what `asked` asks for, so the command would change nothing. */
function has(target: ProjectTarget, asked: Asked): boolean {
  return asked.command === "first_line" ? target.firstLine === asked.firstLine
    : asked.command === "rename" ? target.title === asked.title : target.archived === asked.archived;
}

/**
 * The rename, archive, restore, and change of the default first line of Projects (ADR 0123, ADR 0126). The page shows
 * the asked state from the click to the answer. A failure keeps the state from before the click and gives one
 * sentence. The owner stays through each change of the view or of the row during the wait. It takes each answer in
 * `onAnswer`. The Project commands of the page have one guard: an action while a command of its Project waits shows at
 * the click and goes after the answer, at the revision of `current`, when the Project does not have its value then
 * (rule 6). After a conflict or a result that the page does not know, the next step is a read of the Project, and the
 * actions that wait are judged by it (#2395). The title, the section, and the first line have each their own failure,
 * and an action ends only the failure of its field.
 */
export function useProjectChanges(options: {
  baseUrl: string;
  fetchImpl: typeof fetch;
  cryptoImpl: Crypto;
  onAnswer: (answer: ProjectAnswer) => void;
  /** The Project as the owner holds it at this moment, after the answers that it took. */
  current?: ((projectId: string) => ProjectTarget | undefined) | undefined;
  /** A read of the Project that starts at the call. The owner takes the Project that it gives. */
  read: (projectId: string) => Promise<ProjectTarget>;
}) {
  const [requests, setRequests] = useState(new Map<string, Partial<Omit<Asked, "command" | "typed">> & {
    commands: ProjectCommand[] }>());
  // The failure of each field of each Project, by `failureKey`.
  const [failures, setFailures] = useState(new Map<string, ProjectFailure & { order: number }>());
  const failed = useRef(0);
  // The action whose command waits for its answer, and the actions after it, for each Project.
  const actions = useRef(new Map<string, Asked[]>());
  // The asked state of all actions of the Project, the later over the earlier.
  const showAsked = (projectId: string) => {
    const list = actions.current.get(projectId) ?? [];
    put(setRequests, projectId, list.length === 0 ? undefined : Object.assign({ commands: list.map(
      (asked) => asked.command) }, ...list.map((asked) => ({
      ...(asked.command === "rename" ? { title: asked.title } : {}),
      ...(asked.archived === undefined ? {} : { archived: asked.archived }),
      ...(asked.firstLine === undefined ? {} : { firstLine: asked.firstLine }),
    }))));
  };
  // The Projects that the page does not know: after a result that is not applied, not a refusal of the command, and not
  // a conflict (a lost answer or a 5xx, of each attempt), and after a conflict. The queue of such a Project judges
  // nothing by the cached Project and sends nothing: its next step is a read of the Project.
  const unknown = useRef(new Set<string>());
  const start = (asked: Asked, target: ProjectTarget) => {
    const { projectId, revision } = target;
    if (revision === undefined) return;
    asked.sent = true;
    const { command } = asked;
    put(setFailures, failureKey(projectId, command));
    const archived = command === "rename" || command === "first_line" ? undefined : command === "archive";
    // A change of the default first line keeps the title of the Project.
    const title = command === "rename" ? asked.title : target.title;
    let next: ProjectTarget = target;
    let saved = false;
    let known = true;
    let sentence: string | undefined;
    const fail = (given: string) => { sentence = given; };
    void renameOwnedProject({ ...options, projectId, title, expectedProjectRevision: revision,
      ...(archived === undefined ? {} : { archived }),
      ...(asked.firstLine === undefined ? {} : { paragraphFirstLine: asked.firstLine }),
      onRetry: (error) => { if (resultUnknown(error)) known = false; } })
      .then(({ effect }) => {
        // An answer is a known result, also the replay of an answer that an earlier attempt lost.
        known = true;
        const conflicted = effect.kind === "conflicted";
        if (conflicted) {
          known = false;
          fail(PROJECT_CHANGED_SENTENCE);
        }
        const answer = { projectId, command, kind: effect.kind, title, revision,
          ...(archived === undefined ? {} : { archived }),
          ...(asked.firstLine === undefined ? {} : { firstLine: asked.firstLine }),
          ...(effect.kind === "authoritative_applied" ? { title: effect.title, revision: effect.revision } : {}) };
        options.onAnswer(answer);
        saved = !conflicted;
        if (!conflicted) {
          next = { ...target, title: answer.title, revision: answer.revision,
            ...(archived === undefined ? {} : { archived }),
            ...(asked.firstLine === undefined ? {} : { firstLine: asked.firstLine }) };
        }
      })
      .catch((error: unknown) => {
        if (resultUnknown(error)) known = false;
        // "Not saved" only for a refusal that is known. The result of each attempt is unknown after a lost answer or a
        // 5xx of an attempt.
        fail(historicalAcknowledgementUnavailable(error) ? HISTORICAL_ACKNOWLEDGEMENT_MESSAGE
          : known && command === "first_line" && error instanceof StoryOSProtocolError ? FIRST_LINE_UNSAVED_SENTENCE
          : UNCONFIRMED[command]);
      })
      .finally(() => {
        if (!known) {
          // The action ends at the read, which tells whether the Server has its value. Until then the field shows the
          // asked value and no sentence.
          if (sentence !== undefined) asked.sentence = sentence;
          unknown.current.add(projectId);
          readFirst(projectId);
          return;
        }
        if (sentence !== undefined) failAt(projectId, asked, sentence);
        (actions.current.get(projectId) ?? []).shift();
        asked.end?.settle(saved);
        advance(projectId, options.current?.(projectId) ?? next);
      });
  };
  // The next step of the queue of a Project that the page knows: an action whose value the Project `now` has needs no
  // command. It is the last wish of the author for its field, so it also ends the sentence of a failure of that field.
  const advance = (projectId: string, now: ProjectTarget) => {
    const list = actions.current.get(projectId) ?? [];
    while (list.length > 0 && has(now, list[0]!)) {
      const done = list.shift()!;
      done.end?.settle(true);
      put(setFailures, failureKey(projectId, done.command));
    }
    if (list.length === 0) actions.current.delete(projectId);
    showAsked(projectId);
    if (list.length > 0) start(list[0]!, now);
  };
  // The next step of the queue of a Project that the page does not know: a read that starts now. When it gives the
  // Project, the action that went ends, and the actions that wait are judged by that Project. When it fails, each action
  // ends as not saved, and the next action starts with a read again.
  const readFirst = (projectId: string) => {
    void options.read(projectId).then((project) => {
      unknown.current.delete(projectId);
      const list = actions.current.get(projectId) ?? [];
      const cause = list[0]?.sent === true ? list.shift()! : undefined;
      if (cause !== undefined) {
        const saved = has(project, cause);
        cause.end?.settle(saved);
        // The sentence of an unknown result shows only when the read does not show the asked value.
        if (!saved) failAt(projectId, cause, cause.sentence ?? UNCONFIRMED[cause.command]);
      }
      advance(projectId, project);
    }, () => {
      const list = actions.current.get(projectId) ?? [];
      const cause = list[0]?.sent === true ? list[0] : undefined;
      for (const each of list) {
        if (each === cause) failAt(projectId, each, each.sentence ?? UNCONFIRMED[each.command]);
        else if (cause === undefined || fieldOf(each.command) !== fieldOf(cause.command)) {
          failAt(projectId, each, UNCONFIRMED[each.command]);
        }
        each.end?.settle(false);
      }
      actions.current.delete(projectId);
      showAsked(projectId);
    });
  };
  const failAt = (projectId: string, asked: Asked, sentence: string) => {
    const archived = asked.command === "archive" || asked.command === "restore" ? asked.archived : undefined;
    failed.current += 1;
    put(setFailures, failureKey(projectId, asked.command), { command: asked.command, sentence,
      ...(asked.typed === undefined ? {} : { typed: asked.typed }), ...(archived === undefined ? {} : { archived }),
      ...(asked.firstLine === undefined ? {} : { firstLine: asked.firstLine }), focus: focusIsFree(),
      order: failed.current });
  };
  const send = (asked: Asked, target: ProjectTarget) => {
    if (target.revision === undefined || !editsProject(target.projectId)) return;
    const list = actions.current.get(target.projectId) ?? [];
    // A later choice of the default first line takes the place of a choice that waits and did not go yet.
    const kept = list.filter((each, index) => index === 0
      || each.command !== "first_line" || asked.command !== "first_line");
    for (const each of list) if (!kept.includes(each)) each.end?.settle(true);
    actions.current.set(target.projectId, [...kept, asked]);
    showAsked(target.projectId);
    if (list.length > 0) return;
    if (unknown.current.has(target.projectId)) readFirst(target.projectId);
    else start(asked, target);
  };
  return {
    /** The Project `target` with the asked state of the waiting actions over it. */
    of(target: ProjectTarget): ProjectChange {
      const request = requests.get(target.projectId);
      const firstLine = request?.firstLine ?? target.firstLine;
      // The sentence of a field goes when a later read or answer shows the asked state: the Server applied it. While the
      // page does not know the Project, the cached state does not remove a sentence.
      const known = !unknown.current.has(target.projectId);
      const titleFailure = failures.get(failureKey(target.projectId, "rename"));
      const sectionFailure = failures.get(failureKey(target.projectId, "archive"));
      const lineFailure = failures.get(failureKey(target.projectId, "first_line"));
      const shown = [known && titleFailure?.typed?.trim() === target.title ? undefined : titleFailure,
        known && sectionFailure?.archived === target.archived ? undefined : sectionFailure]
        .filter((each) => each !== undefined).sort((one, other) => other.order - one.order);
      return {
        title: request?.title ?? target.title,
        revision: target.revision,
        archived: request?.archived ?? target.archived,
        firstLine,
        waits: request !== undefined,
        waitsFor: request?.commands ?? [],
        failure: shown[0],
        firstLineFailure: known && lineFailure?.firstLine === target.firstLine ? undefined : lineFailure,
        rename: (typed) => {
          const title = typed.trim();
          if (title) send({ command: "rename", title, typed }, target);
        },
        archive: () => { send({ command: "archive", title: target.title, archived: true }, target); },
        restore: () => { send({ command: "restore", title: target.title, archived: false }, target); },
        chooseFirstLine: (value) => {
          // A press of the asked value changes nothing, and it ends the sentence of an earlier failure. The asked value
          // is the one of the last press, also before the next render. While the page does not know the Project, a press
          // is an action that starts with a read.
          const asked = [...actions.current.get(target.projectId) ?? []].reverse().find((each) => each.command === "first_line");
          if (!unknown.current.has(target.projectId) && value === (asked?.firstLine ?? target.firstLine)) {
            put(setFailures, failureKey(target.projectId, "first_line"));
            return;
          }
          send(firstLineAsked(target.title, value), target);
        },
        firstLineSaved: async () => {
          const ends = (actions.current.get(target.projectId) ?? []).flatMap((each) => each.end?.saved ?? []);
          return !(await Promise.all(ends)).includes(false);
        },
        dismiss: () => {
          put(setFailures, failureKey(target.projectId, "rename"));
          put(setFailures, failureKey(target.projectId, "archive"));
        },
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
