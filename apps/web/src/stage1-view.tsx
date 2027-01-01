import { editsProject } from "./project-edit-lock.ts";
import { inOtherTab, type ProjectEditView, useProjectEdit } from "./use-project-edit.ts";
import { ReadOnlyLine, ReadOnlyTab, useReadOnlyTab } from "./read-only-line.tsx";
import type { EditLimit } from "./author-edit-limit.ts";
import { LocalRecoveryPanel, StoredRecoveryPanel } from "./local-recovery-panel.tsx";
import {
  useCallback, useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore,
} from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";

import {
  createProject,
  getEditorSession,
  listProjects,
  RELEASE_1_OPERATIONS,
} from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import type {
  FirstLine,
  GetChapterResponse,
  GetManuscriptTreeResponse,
  GetProjectResponse,
  ProjectOpenState,
  ProjectListItem,
  ReplaceAllMatchesResponse,
  StoryOSQueryOptions,
} from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import { RELEASE_1_PROTOCOL_PROFILE } from "../../../generated/typescript/storyos-public-release-1/release-profile.mjs";
import { openControlledProject, readCurrentChapter, reopenControlledProject } from "./boot.ts";
import { type ActEnd, type AuthorQueue, createAuthorQueue, type Entry, isCommand, isDecision, isReplace, isUndo, isWork, queueRests, type QueueView, shownTitle as titleShown, shownWith, undosOf } from "./author-queue.ts";
import { DECISION_SEND_LIMIT_MS, limitedFetch, openFetch, stoppedFetch } from "./decision-request-limit.ts";
import { acceptedSession, nameEditorSession } from "./editor-session.ts";
import type { UnsavedTexts } from "./text-owner.ts";
import { closeUnsavedTexts, leaveProject } from "./unsaved-texts.ts";
import {
  chapterSwitchRecoveryMessage,
  openSelectedChapter,
  selectedChapterSurface,
} from "./chapter-navigation.ts";
import type { KeptCaret } from "./kept-caret.ts";
import { ManuscriptMore, type HistoryControls } from "./manuscript-more.tsx";
import { leavesEmptyProject, type ProjectOpen, useEmptyProjectUndo } from "./empty-project-undo.ts";
import { AUTHOR_UNDO_UNAVAILABLE_MESSAGES, AUTHOR_UNDO_UNCHANGED_MESSAGE } from "./undo-sentences.ts";
import { createChapterHistories, type ChapterHistories } from "./chapter-edit-history.ts";
import type { UndoPresses } from "./undo-presses.ts";
import { chapterText, createChapterCopies, editorParagraphs, type ChapterCopies } from "./chapter-copies.ts";
import type {
  ControlledProjectState,
  EditorSelection,
  PendingEditProjection,
  ProjectActivityEvent,
  ProjectReadyState,
} from "./editor-types.ts";
import type { PageTimers } from "./page-timers.ts";
import { AuthorUndoLaterChapterError, AuthorUndoUnavailableError, AuthorUndoUnchangedError } from "./undo-run.ts";
import { useUndoing } from "./use-author-undo.ts";
import {
  createEditorSessionWritingController, type EditorSessionWritingController } from "./editor-session-writing.ts";
import { ParagraphFirstLine } from "./manuscript-editor.tsx";
import type { FirstLineSetting } from "./body-text-section.tsx";
import { withOneRetry } from "./owned-command.ts";
import { fieldsOf, useProjectFields } from "./project-fields.ts";
import { type CreateChapterAct, type ArrivalPress, type Arrivals, type ArrivingChapter, arrivingView, decisionsOn, pressNewChapter, saveStateWith, useArrivals }
  from "./arriving-chapter.tsx";
import { refusedByStoryOS } from "./refused-command.ts";
import { createRetryPauses, type RetryPauses } from "./retry-pauses.ts";
import {
  ArrivingEditor,
  BlockProposalDisplay,
  NOT_SENT_SENTENCE,
} from "./block-proposal-display.tsx";
import type { DecisionSentenceStore, ProposalLocator, SuggestionReadPart } from "./block-proposal-display.tsx";
import type { ReplacedVersionsSource } from "./replaced-answer-candidates.ts";
import { type SearchPlace, useManuscriptSearch } from "./manuscript-search.tsx";
import { ManuscriptStatisticsPanel } from "./manuscript-statistics.tsx";
import { ManuscriptExport } from "./manuscript-readable-export.tsx";
import { ACTIVITY_STOPPED_MESSAGE, ProjectActivityStatus } from "./project-activity-status.tsx";
import type { ActivityTabPosition } from "./project-activity-sync.ts";
import { CREATE_UNCONFIRMED_SENTENCE, ManuscriptTree } from "./manuscript-tree.tsx";
import { type AuthorAct, changesTree, hasChapter, leavesOf, nextAfterDelete, type ReplaceAct, type TreeItem } from "./tree-acts.ts";
import { focusIsFree, type TreeChanges, useTreeChanges } from "./tree-change.ts";
import { useTreeItemMemory } from "./tree-item-acts.ts";
import { chapterTitles, type ShownTitle, storedTitle } from "./chapter-number.ts";
import { ChapterTitle, type ChapterTitles, type OpenTitleField, titleComposed, TitleFailure } from "./chapter-title.tsx";
import { sendTreeCommand } from "./tree-command.ts";
import { sessionWithState } from "./text-save.ts";
import { changeOf, type DecidedChange, replacedText, textWith } from "./undone-decision.ts";
import { Replacements } from "./replacement-card.tsx";
import { placeChoices, placeRows, replacedPlaces, staysBy } from "./replacement-view.ts";
import { useReplacements } from "./use-replacements.tsx";
import { createShownWork, type ShownWork } from "./shown-work.ts";
import { lastTreeRead, startTreeRead, type TreeRead } from "./manuscript-tree-read.ts";
import { relabelDraftReferences } from "./selection-reference-draft.ts";
import type { ManuscriptParagraph } from "./manuscript-doc.ts";
import {
  HISTORICAL_ACKNOWLEDGEMENT_MESSAGE,
  historicalAcknowledgementUnavailable,
} from "./historical-acknowledgement.ts";
import { type ProjectChange, type ProjectTarget, useProjectChanges } from "./project-change.ts";
import { confirmProjectDeleted, removeProjectCopies, sweepProjectCopies } from "./delete-project.ts";
import { ProjectDeleteDialog } from "./project-delete-dialog.tsx";
import { isProjectDeleted, onProjectDeleted } from "./project-deleted.ts";
import { UnknownCurrentChapterResultError, setOwnedCurrentChapter }
  from "./set-current-chapter.ts";
import type { ProposalFocus } from "./proposal-focus.ts";
import { ProjectSettingsLink } from "./project-settings.tsx";
import { useSettingsCard, type SettingsControl } from "./settings-card-host.tsx";
import { projectPath, useTabTitle, workspaceTabTitle } from "./project-address.tsx";
import { Menu, placeOf, type MenuOpening } from "./menu.tsx";
import { keepLastPlace, type LastPlace, lastPlaceOf } from "./last-place.ts";
import { useCountAtStart, type CountAtStart } from "./count-card.tsx";
import { choiceFails, chooseChapter, chooseJump, jumpEnded, chapterAfterWait, onAuthorAct } from "./chapter-open-focus.ts";
import { SymbolButton } from "./symbol-button.tsx";
import { MoreSymbol } from "./ui-symbols.tsx";
import { TreeSentence } from "./tree-sentence.tsx";
import { ProjectTitle, TreeTop } from "./tree-top.tsx";
import { useProjectRename } from "./project-rename.tsx";
import { SaveStateText, useSaveWait } from "./save-state-line.tsx";
import { useWorkspaceColumns, type WorkspaceColumns } from "./workspace-columns.ts";
import { WritingWorkspace } from "./writing-workspace.tsx";
import type { OpenResult } from "./writing-assistant-panel.tsx";
import { ADDRESS_CHAPTER_NOT_FOUND_SENTENCE, useAddressChapter } from "./address-chapter.ts";
import { SECURITY_POLICY_REVISION, uuidV7 } from "./client-identity.ts";

interface Stage1ViewProps {
  state: ControlledProjectState;
  baseUrl: string;
  fetchImpl: typeof fetch;
  cryptoImpl: Crypto;
  /** The timers of the Editor Session writing controller. The default is the global timers. */
  writingTimers?: PageTimers | undefined;
  /** True when the page loaded the settings address: the workspace opens with the settings card. */
  settingsShown?: boolean | undefined;
  /** The timer of the typing pause of the manuscript search. The default is the global timers. */
  searchTimers?: PageTimers | undefined;
}


interface ProjectReadyViewProps extends Omit<Stage1ViewProps, "state"> {
  state: ProjectReadyState;
  projectEdit: ProjectEditView;
  settingsControl: SettingsControl;
  proposalLocatorStore: Map<string, ProposalLocator[]>;
  shows: ShowProject;
  /** The title and the revision of the Project, with a waiting rename over them. */
  name: ProjectChange;
  /** The default first line of the paragraphs, with a waiting change over it (ADR 0126). */
  paragraphFirstLine: FirstLine;
  /** The events of the Activity of the Project after the position of the tab. */
  onProjectActivity: (events: readonly ProjectActivityEvent[]) => void;
  authorQueue: AuthorQueue;
  /** The Arriving Chapter, which the author sees in the place of the one of the Editor Session. */
  arrivals: Arrivals;
  /** The undo and redo steps of each Chapter. They live longer than each editor part. */
  histories: ChapterHistories;
  /** The caret that the next editor part of its Chapter takes: of a focused Arriving Chapter, or of a new Chapter. */
  caretStore: { current: ChapterCaret | undefined };
  /** The waiting selection. It stays through the change of the editor part (ADR 0168). */
  waitingStore: { current: WaitingSelection | undefined };
  /** The open field of the title above the text. */
  openField: ChapterTitles["openField"];
  columns: WorkspaceColumns;
  /** Sends the text that waits, with no idle wait (⌘S). */
  sendNow: () => void;
  /** The pauses before the next open of a new Chapter that failed. */
  openPauses: RetryPauses;
  /** One lost answer does not take the letters of an Arriving Chapter off the page, so the open goes again after the pause of a save. */
  opensWithLetters: (open: () => Promise<ControlledProjectState>) => Promise<ControlledProjectState>;
}

/**
 * Shows `next`: the one way for each step of the page that can start an editor again. An open composition in a new Chapter ends
 * before it, and with none this is one task. The new Chapter keeps its caret, also when the page opens it now. With `anew`,
 * the editor part also starts again on the same base, and `caret` is for the next part of its Chapter. False, and nothing
 * shows, when `still` is false after the wait.
 */
type ShowProject = (next: ControlledProjectState, options?: { anew?: boolean; still?: () => boolean; caret?: ChapterCaret | undefined })
  => Promise<boolean>;

/** The commands of the editor part that the contents list and the assistant panel start. */
interface ProjectEditorHandle {
  /** `contents` is true for each click of the author: the selected Chapter is on the screen at once (ADR 0168). */
  selectChapter: (chapterId: string, contents?: boolean, toField?: boolean) => Promise<boolean>;
  /** False during the open of a Chapter that no Arriving Chapter shows: a selection in the contents then changes nothing. */
  takesSelection: () => boolean;
  removeChapter: (chapterId: string) => void;
  removeVolume: (volumeId: string) => void;
  /** 撤销 takes the delete of the only Chapter back, so it shows now. */
  showsRestored: (chapterId: string) => void;
  /** Resolves when the open of a Chapter that runs has its end. */
  switchEnds: () => Promise<unknown>;
  /** The steps around the command of a delete: the editor rests before it, and after it the Project opens again only when the editor needs that. */
  deleteSteps: (act: Extract<AuthorAct, { kind: "delete" }>, go: () => Promise<ActEnd>) => Promise<void>;
  /**
   * 全部替换, or 替换 of a card, at its press. `change` gives its change in the shown text of the open Chapter, apart from the
   * paragraphs that `keeps` names. `began` runs when the act is in the queue. `ended` gets no end for an act that did not start.
   */
  replaceAll: (words: Pick<ReplaceAct, "source" | "pairs" | "matches">, change: (shown: readonly ManuscriptParagraph[], keeps: (blockId: string) => boolean) => NonNullable<DecidedChange["text"]>,
    began: () => void, ended: (end: ActEnd | undefined) => void) => void;
  /** Shows the text that an answer of 全部替换 gave. */
  replaced: (answer: ReplaceAllMatchesResponse) => Promise<void>;
  /** 全部替换 did not apply. */
  notReplaced: (end: ActEnd) => Promise<void>;
  openedProposal: (locator: ProposalLocator) => void;
  /** Selects the Chapter of a search match or of a candidate, and then goes to it (#2092). */
  showPlace: (place: JumpPlace) => void;
  /** A report of a Proposal of a Run read of the assistant panel, with the Proposal state of its change location. */
  reportedProposal: (locator: ProposalLocator, state: string) => void;
  showRecovery: (sentence: string | undefined) => void;
  /** An act of the author ends the sentence of an Author Undo, and an Undo whose command did not go out. */
  endUndo: (counted: boolean) => void;
  /** Saves the input of the writing controller of this part. False when the part shows 需要处理. */
  saved: () => Promise<boolean>;
}

/** The state of the editor part that the contents list and the assistant panel show. */
interface ProjectEditorStatus {
  /** The Chapter of the part: the one that it goes to, or else the one that it has. */
  chapterId: string;
  canSubmit: boolean;
  /** True when only the automatic save in progress blocks a send. A send then waits for it. */
  waitsForSave: boolean;
  /** The author has a text that waits for its save for some time (`SaveWait`). */
  textSavesSlowly: boolean;
  /** The Chapter whose text the editor part shows: the Arriving Chapter only when it has a copy, and its heading. */
  shown: { chapterId: string; title: string };
  /** The Server revision of the Chapter that the part has. */
  revision?: { chapterId: string; id: string };
}

interface ProjectEditorViewProps extends ProjectReadyViewProps {
  /** The last tree read. */
  tree: GetManuscriptTreeResponse | undefined;
  /** The author deleted the only Chapter, and the editor part goes on without a text on the page until the answer. */
  noChapter: boolean;
  /** The tree with the change that the Server did not confirm, for the labels of new Selection References. */
  shownTree: GetManuscriptTreeResponse | undefined;
  /** The latest name that the tree had for each Chapter. */
  chapterNames: ReadonlyMap<string, ShownTitle>;
  /** The stored title of a Chapter shows only when no tree read can give its number. */
  numbersUnknown: boolean;
  treeChanges: TreeChanges;
  titles: ChapterTitles;
  /** The state of the open whose read gave `tree`, and `first` when that read is the first tree read of the open. */
  treeOpen: { open: unknown; first: boolean } | undefined;
  handle: { current: ProjectEditorHandle | undefined };
  /** The Chapter of the editor part that shows now (`ProjectEditorStatus.chapterId`), also for an earlier part. */
  partChapterRef: { readonly current: string };
  /** What the editor gives to the ⋯. */
  historyControls: { current: HistoryControls | null };
  /** The work that the page shows and the Server does not have (#2342). It lives longer than each editor part. */
  shownWork: ShownWork;
  /** An act of the page starts, so it ends the presses of ⌘Z that wait and do not show. */
  actBegins: (act?: Parameters<ChapterHistories["begins"]>[0]) => void;
  onStatus: (status: ProjectEditorStatus) => void;
  /** An Author Undo reversed a command of the manuscript tree. */
  onUndoTree: () => Promise<void>;
  copies: ChapterCopies;
  textChanges: number;
  /** The search match that the next editor part of its Chapter selects: of a switch that a search result started. */
  placeStore: { current: JumpPlace | undefined };
  /** The candidate of the latest jump. It lives longer than each editor part. */
  proposalFocus: ProposalFocus | undefined;
  setProposalFocus: (focus: ProposalFocus) => void;
  /** The jump whose candidate the page showed, or told that it is gone. */
  focusSettled: { current: ProposalFocus | undefined };
  /** The sentence of an Author Undo that the page shows. The next editor part shows it too. */
  sentenceStore: { current: ShownSentence | undefined };
  /** The sentence of a decision that did not apply, for the new editor part of the reopen after it (#2562). */
  decisionSentenceStore: DecisionSentenceStore;
  /** The place of the tab in the Project Activity stream. It stays through the change of the editor part. */
  activityStore: { current: ActivityTabPosition | undefined };
  /** The request record of the assistant panel, for the candidates that a 重新生成 takes away. */
  requestRecord: ReplacedVersionsSource | undefined;
  /** The count of the Project at the start of the day. It lives longer than each editor part. */
  countAtStart: CountAtStart;
}

/** The place that a click goes to in its Chapter: a search match or a candidate. */
type JumpPlace = SearchPlace | ProposalFocus;

/** A caret for the editor of one Chapter: a selection, or the one of the editor part before it. */
type ChapterCaret = { chapterId: string; selection?: EditorSelection | undefined; kept?: KeptCaret };

/**
 * A selection that waits until the switch, the open of an Arriving Chapter with letters, a delete, or an Author Undo ended,
 * with the place of its jump. `press` is the one of a new Chapter that the author did not see yet.
 */
type WaitingSelection = { chapterId: string; contents: boolean; place?: JumpPlace | undefined; press?: ArrivalPress | undefined };

const noChanges = () => () => {};

/** True for an open with no answer to one of its reads. The open of an Arriving Chapter with letters then goes again. */
const openStopped = (state: ControlledProjectState): boolean => state.kind === "project-blocked"
  || state.kind === "project-ready" && state.editor.kind === "editor-read-only-recovery";
/** The Chapter that a state opens. */
const openChapterOf = ({ project: { project }, chapter }: ProjectReadyState): string =>
  project.open.kind === "current_chapter" ? project.open.current_chapter_id : chapter.chapter.chapter_id;

const createIn = (changes: TreeChanges, chapterId: string) => changes.creates().find((act): act is CreateChapterAct =>
  act.kind === "create-chapter" && act.target === chapterId);

/** True for the delete of the Chapter `chapterId`. */
const deletes = (chapterId: string) => (entry: Entry): boolean => isCommand(entry) && entry.act.kind === "delete" && entry.act.target === chapterId;

/** Resolves when no IME composition is open in the Arriving Chapter `typed`, after the capture of its end. */
function compositionEnded(typed: ArrivingChapter): Promise<void> {
  return new Promise((resolve) => {
    if (!typed.composing()) {
      resolve();
      return;
    }
    const stop = typed.subscribe(() => {
      if (typed.composing()) return;
      stop();
      // The editor captures the confirmed text after it reports the end of the composition, in the same event.
      void Promise.resolve().then(resolve);
    });
  });
}

/** A source link of the settings card while a structure command works, as the delete of a Chapter. */
const CHAPTER_BUSY_SENTENCE = "现在不能打开这个章节，请等当前的章节操作完成。";

/** The sentence of an edit that one Author Edit or the Chapter cannot have (ADR 0136). */
const EDIT_LIMIT_MESSAGES: Readonly<Record<EditLimit, string>> = {
  edit: "这次改动太大，没有执行。请分几次进行，一次最多 2,000 段或约 20 万字。",
  chapter: "这一章已经太长，这次改动没有执行。请把一部分内容放到新的一章。",
};
const EDIT_LIMIT_SENTENCES: readonly string[] = Object.values(EDIT_LIMIT_MESSAGES);

/** The sentence of a delete or a restore that did not apply. */
const notApplied = (verb: "删除" | "恢复", item: TreeItem, { kind }: ActEnd): string => kind === "historical"
  ? HISTORICAL_ACKNOWLEDGEMENT_MESSAGE : `无法${verb}${item === "chapter" ? "章节" : "卷"}。`;
const laterChapterMessage = (title: string) => `无法撤销：最近的修改在《${title}》里，请先到那一章撤销。`;
/** The sentence above the Chapter title. One of an Undo or of a jump to a change shows until the next act of the author. */
type ShownSentence = { text: string; untilAct: boolean };

/**
 * The workspace of one Project. A command opens the Project again and gives a new `state`. The contents list and the
 * assistant panel stay on the screen, and only the editor part starts again with the new Chapter or base (#1876).
 */
function ProjectReadyView({ editorKey, ...props }: ProjectReadyViewProps & { editorKey: string }) {
  const { state, baseUrl, fetchImpl, cryptoImpl, name, histories, caretStore, columns } = props;
  const arriving = props.arrivals.shown;
  const projectId = state.project.project.project_id;
  const editor = useRef<ProjectEditorHandle | undefined>(undefined);
  // The ⋯ is not in the editor part, so its open menu stays when that part starts again (#2599).
  const historyControls = useRef<HistoryControls>(null);
  const [requestRecord, setRequestRecord] = useState<ReplacedVersionsSource>();
  const countAtStart = useCountAtStart({ projectId, baseUrl, fetchImpl });
  // The place in the top row where the tree puts its plus symbol.
  const [plusSlot, setPlusSlot] = useState<HTMLElement | null>(null);
  const [treeOpen, setTreeOpen] = useState<{ open: unknown; first: boolean; index: number } | undefined>(undefined);
  const [status, setStatus] = useState<ProjectEditorStatus>({ chapterId: state.chapter.chapter.chapter_id,
    canSubmit: false, waitsForSave: false, textSavesSlowly: false,
    shown: { chapterId: state.chapter.chapter.chapter_id, title: state.chapter.chapter.title } });
  // The copies of Chapter text of this Project (ADR 0168). They end when the tab leaves the Project.
  const [copies] = useState(() => createChapterCopies({ scope: state.project.project_scope, baseUrl, fetchImpl,
    openedAt: state.chapter.project_activity_position, timers: props.writingTimers }));
  useEffect(() => () => { copies.close(); }, [copies]);
  // It counts the ends of 全部替换 and of its ⌘Z: each one can change only Chapters that do not show.
  const [textChanges, setTextChanges] = useState(0);
  // It counts the ends of each act that can change a text or a suggestion: also of the decisions and of each ⌘Z. The statistics
  // do not use it, because a rejection changes no text and needs no read of them.
  const [actEnds, setActEnds] = useState(0);
  // From the press of 全部替换, or of its ⌘Z, to the end, the text of a copy can be the earlier one.
  useEffect(() => {
    let changed = false;
    let acts = 0;
    return props.authorQueue.subscribe(() => {
      const { entries: now } = props.authorQueue.snapshot();
      const open = now.filter((entry) => !isCommand(entry) || isReplace(entry)).length;
      if (open < acts) setActEnds((count) => count + 1);
      acts = open;
      const changes = now.some((entry) => isReplace(entry) || isUndo(entry) && entry.ofReplace === true);
      if (changed || changes) copies.dropTexts();
      if (changed && !changes) setTextChanges((count) => count + 1);
      changed = changes;
    });
  }, [copies, props.authorQueue]);
  const placeStore = useRef<JumpPlace | undefined>(undefined);
  const [proposalFocus, setProposalFocus] = useState<ProposalFocus>();
  const focusSettled = useRef<ProposalFocus | undefined>(undefined);
  const sentenceStore = useRef<ShownSentence | undefined>(undefined);
  const decisionSentenceStore: DecisionSentenceStore = useRef(undefined);
  const activityStore = useRef<ActivityTabPosition | undefined>(undefined);
  // The start of the read of an open is not known here, so the open writes only a copy that does not exist.
  useEffect(() => {
    if (copies.get(state.chapter.chapter.chapter_id) === undefined) {
      copies.write(state.chapter.chapter.chapter_id, chapterText(state.chapter));
    }
  }, [copies, state]);
  const [shown, setShown] = useState(state);
  if (shown !== state) {
    setShown(state);
    setStatus((current) => ({ ...current, chapterId: state.chapter.chapter.chapter_id,
      shown: { chapterId: state.chapter.chapter.chapter_id, title: state.chapter.chapter.title } }));
  }
  const [shownWork] = useState(createShownWork);
  const partChapterRef = useRef(status.chapterId);
  partChapterRef.current = status.chapterId;
  useLayoutEffect(() => { histories.presses.shownWork = shownWork; }, [histories, shownWork]);
  // A later act of the author ends the sentence of an Undo, and no step of the text has inputs from before and after it.
  const actBegins = useCallback((act?: Parameters<ChapterHistories["begins"]>[0]) => {
    histories.begins(act);
    // A counted press is for what was before it, and an act came after it.
    editor.current?.endUndo(act !== undefined && histories.presses.end());
  }, [histories]);
  // A send waits for each decision and each Author Undo of the page, as for the save (#2425).
  const { entries, runs } = useSyncExternalStore(props.authorQueue.subscribe, props.authorQueue.snapshot);
  const actsRun = entries.some(changesText);
  const decided = new Set([...histories.decided(), ...entries.filter(isDecision).filter(({ phase }) => phase !== "back")
    .flatMap(({ act }) => (act.operationIds === "*" ? act.proposal.operations.map((item) => item.operation_id) : act.operationIds)
      .map((id) => `${act.target.proposalId}:${id}`))]);
  const steps: QueueView["steps"] = async (act, go) => {
    // The open of a Chapter ends before a delete, so the letters of that one go first. The open can start a new editor part.
    if (act.kind === "delete") await editor.current?.switchEnds();
    if (act.kind === "delete" && editor.current !== undefined) return editor.current.deleteSteps(act, go);
    const end = await go();
    if (act.kind === "replace" && end.kind !== "applied") await editor.current?.notReplaced(end);
    if (act.kind !== "restore") return;
    if (end.kind === "applied") void readTree();
    else editor.current?.showRecovery(notApplied("恢复", act.item, end));
  };
  const changes = useTreeChanges(props.authorQueue, { steps, replaced: async (_act, answer) => { await editor.current?.replaced(answer); },
    shown: shownWork, read: () => { void readTree(); },
    begins: (act) => {
      // A choice of one place is no act that ⌘Z takes back.
      if (act.kind === "choose-place") return;
      actBegins({});
      // The sentence of an earlier restore ends at the press of the next one.
      if (act.kind !== "restore") return;
      editor.current?.showRecovery(undefined);
      if (noChapter && act.item === "chapter") editor.current?.showsRestored(act.target);
    },
    applied: (entry, end) => {
      const { open } = end;
      const leaves = leavesOf(entry.act, currentChapterId);
      histories.acts.addCommand(entry, end, leaves === true && open?.kind === "current_chapter" ? open.current_chapter_id : leaves,
        entry.act.kind === "delete" ? entry.act.target : currentChapterId);
    } });
  const { tree, shown: shownTree } = changes;
  const memory = useTreeItemMemory(shownTree);
  // A decision that waits needs its display.
  const noChapter = arriving === undefined && runs && shownTree?.volumes.every(({ chapters }) => chapters.length === 0) === true
    && !entries.some((entry) => isDecision(entry) && entry.phase === "waits");
  // The names of the Chapters on the page. The tree has a rename at the click, and a read of the Chapter can be from
  // before it. A Chapter keeps the latest name that the tree had for it, because it leaves the tree at the click of its
  // delete.
  const [chapterNames] = useState(() => new Map<string, ShownTitle>());
  const shownTitles = useMemo(() => chapterTitles(shownTree ?? { volumes: [] }), [shownTree]);
  for (const [chapterId, title] of shownTitles) chapterNames.set(chapterId, title);
  const [treeReadFailed, setTreeReadFailed] = useState(false);
  const numbersUnknown = tree === undefined && !treeReadFailed;
  const currentChapterId = openChapterOf(state);
  /** The Chapter that the author sees as the open one. */
  const seenChapterId = arriving?.chapterId ?? status.chapterId;
  const seenText = arriving?.blocks() !== undefined ? arriving : { chapterId: status.shown.chapterId, title: status.shown.title };
  useTabTitle(workspaceTabTitle(name.title, noChapter ? undefined : chapterNames.get(seenText.chapterId)?.shown ?? (numbersUnknown ? undefined : seenText.title)));
  // A read-only tab only shows the Chapter (ADR 0166).
  const opensChapters = state.editor.kind === "editor-ready" || inOtherTab(state);
  const chapterPointer = (chapterId: string, inside: boolean) => {
    // The Server does not have a new Chapter, or one that ⌘Z shows again, before its answer.
    if (opensChapters && hasChapter(tree, chapterId)) copies.pointer(chapterId, inside);
  };
  /** A match or a change in the open Chapter needs no read. */
  const rowPointer = (chapterId: string, inside: boolean) => { chapterPointer(chapterId, inside && chapterId !== seenChapterId); };
  const titleTexts = new Map([...shownTitles].map(([chapterId, { shown }]) => [chapterId, shown]));
  const saved = { tree: tree?.tree_revision,
    ...status.revision === undefined ? {} : { [status.revision.chapterId]: status.revision.id }, acts: String(actEnds) };
  // The open Chapter can also be one that the author deleted a moment before.
  const textUnknown = arriving !== undefined || titleShown({ confirmed: tree, entries }, seenChapterId) === undefined;
  const search = useManuscriptSearch({ projectId, baseUrl, fetchImpl, chapterTitles: titleTexts, columns,
    onDrawer: () => { replacements.host.closes(); },
    isDeleted: (chapterId) => chapterNames.has(chapterId) && !hasChapter(shownTree, chapterId),
    currentChapterId: seenChapterId, saved, onSelectMatch: (place) => { editor.current?.showPlace(place); }, onChapterPointer: rowPointer,
    replace: state.editor.kind !== "editor-ready" || !editsProject(projectId) ? undefined : {
      queue: props.authorQueue, acts: histories.acts,
      waits: textUnknown,
      press: (text, replacement, choices, matches, ...ends) => {
        editor.current?.replaceAll({ source: { kind: "search", text, replacement, choices: placeChoices(choices) }, pairs: [{ text, replacement }], matches },
          (shown, keeps) => replacedText(shown, text, replacement, keeps, (block) => staysBy(choices, block)), ...ends);
      },
      undo: (pressed) => { shownControls.current?.run("undo", pressed); },
    },
    timers: props.searchTimers });
  const notChosen = (end: ActEnd) => { if (end.kind !== "applied") editor.current?.showRecovery("无法保存这次选择。"); };
  const replacements = useReplacements({ projectId, baseUrl, fetchImpl, queue: props.authorQueue, acts: histories.acts,
    saved: JSON.stringify(saved), chapterTitles: titleTexts, currentChapterId: seenChapterId,
    waits: state.editor.kind !== "editor-ready" || textUnknown,
    onShowPlace: (place) => { editor.current?.showPlace(place); }, onOpen: search.closeDrawer,
    press: {
      replace: (toolCallId, places, began) => {
        editor.current?.replaceAll({ source: { kind: "suggestion", tool_call_id: toolCallId }, pairs: places.pairs, matches: placeRows(places)
          .flatMap(({ chapterId, block, place: { side, start, pair } }) => side === "change" ? [{ chapterId, blockId: block.manuscript_block_id, start, pair }] : []) }, (shown, keeps) => replacedPlaces(places, shown, keeps), began, (end) => {
          if (end?.kind === "dropped") editor.current?.showRecovery("无法保存这次选择，没有替换。");
        });
      },
      refuse: (toolCallId, began) => { if (changes.add({ kind: "refuse-replacement", target: toolCallId }, notChosen)) began(); },
      choose: (toolCallId, { chapterId, block, at }, change, ended) => {
        const added = changes.add({ kind: "choose-place", target: toolCallId, chapterId, blockId: block.manuscript_block_id,
          digest: block.text_digest, place: at, change }, (end) => {
          notChosen(end);
          ended(end.kind === "applied");
        });
        if (!added) ended(false);
      },
      undo: (pressed) => { shownControls.current?.run("undo", pressed); },
    } });

  // The number of the open of each state. A tree read of an earlier open never takes the place of a later open.
  const opens = useRef({ count: 0, of: new WeakMap<object, number>() });
  const showTree = ({ sequence, tree: read }: TreeRead, first = false) => {
    const open = state;
    const index = opens.current.of.get(open) ?? 0;
    return read.then((next) => {
      const taken = changes.take(sequence, next);
      // An open whose first read is older than the shown tree gets the shown tree, which is not the tree of its read.
      setTreeOpen((now) => now !== undefined && now.index > index ? now
        : taken || (first && now?.index !== index) ? { open, first: first && taken, index } : now);
    }).catch(() => {
      setTreeReadFailed(true);
      changes.readFailed(sequence);
    });
  };
  const readTree = () => showTree(startTreeRead({ baseUrl, projectId,
    fetchImpl: limitedFetch(fetchImpl, DECISION_SEND_LIMIT_MS, () => {}) }));
  // Until the new tree arrives, the list shows the last tree. The first tree read of a state can be a read of its open.
  useEffect(() => {
    opens.current.of.set(state, opens.current.count += 1);
    void showTree(state.reads?.takeTree() ?? startTreeRead({ baseUrl, projectId, fetchImpl }), true);
  }, [baseUrl, fetchImpl, projectId, state]);
  // A Chapter that the author creates, moves, renames, or removes changes the Chapter part of the draft labels.
  useEffect(() => {
    if (shownTree !== undefined) relabelDraftReferences(state.project.project_scope, shownTree);
  }, [shownTree, state.project.project_scope]);

  const closeDrawers = () => {
    search.closeDrawer();
    replacements.host.closes();
  };
  const selectChapter: ProjectEditorHandle["selectChapter"] = (...selection) => {
    closeDrawers();
    return editor.current?.selectChapter(...selection) ?? Promise.resolve(false);
  };
  // The state that a click of 导出 shows: the end of each work that the page shows and of each change of the default
  // first line (#2366), then the save of the input of the editor part that is present at that time (#2342). The
  // changes of the default first line are the ones at the click: a change that fails during the wait for a work
  // leaves the list, and its end must still stop the export.
  const shownSaved = async () => {
    const firstLine = name.firstLineSaved();
    if (!await shownWork.ended() || !await firstLine) return false;
    // A letter from after the press of a decision goes when that decision left the queue. Its answer comes earlier. Input
    // ends the shown work of an Author Undo, and not its request.
    await actsEnd(props.authorQueue);
    return await (editor.current?.saved() ?? true);
  };
  // With no copy, the earlier text shows, in the editor of the open Chapter.
  const shownControls = arriving?.blocks() === undefined ? historyControls : arriving.controls;
  const focusText = () => { shownControls.current?.focus?.(); };
  // A source link of the settings card opens its Chapter as a click in the contents does, with the caret at its start.
  // A Chapter that the tree does not have gives the sentence of the address, and a busy contents refuses the open.
  const { sources } = props.settingsControl;
  useEffect(() => {
    const open = (chapterId: string): OpenResult => {
      if (!hasChapter(shownTree, chapterId)) return { opened: false, sentence: ADDRESS_CHAPTER_NOT_FOUND_SENTENCE };
      if (editor.current?.takesSelection() !== true) return { opened: false, sentence: CHAPTER_BUSY_SENTENCE };
      if (seenChapterId !== chapterId) {
        const selection = { ...CHAPTER_START };
        chooseJump(selection);
        caretStore.current = { chapterId, selection };
      }
      void selectChapter(chapterId, true);
      return { opened: true };
    };
    sources.current.chapter = open;
    return () => { if (sources.current.chapter === open) sources.current.chapter = undefined; };
  });
  const holdAddressConversation = useAddressChapter({ tree, currentChapterId,
    open: (chapterId) => {
      chooseChapter(null);
      return selectChapter(chapterId);
    },
    opensChapters,
    onNotFound: () => editor.current?.showRecovery(ADDRESS_CHAPTER_NOT_FOUND_SENTENCE) });
  return (
    <Replacements value={replacements.host}><WritingWorkspace
      columns={columns}
      holdAddressConversation={holdAddressConversation}
      onConversationOpener={props.settingsControl.takeConversationOpener}
      onNavigateProposal={(destination) => {
        closeDrawers();
        editor.current?.showPlace(destination);
      }}
      drawer={search.drawer ?? replacements.drawer}
      onOpenedProposal={(locator, state) => editor.current?.reportedProposal(locator, state)}
      onRequestRecord={setRequestRecord}
      assistant={{
        scope: state.project.project_scope,
        chapterId: currentChapterId, tree: shownTree, decided, suggestions: copies, onChapterPointer: rowPointer,
        // A message that starts a Run waits for a command of the settings card as for the automatic save, so that the
        // AgentRun gets the saved instruction and Memory. A failure of one of them ends the wait at once, also while
        // the other one runs, and the message goes back to the input. A decision call waits in the same way.
        canSubmit: status.canSubmit && props.settingsControl.commands === "idle" && !actsRun,
        waitsForSave: props.settingsControl.commands !== "failed" && (status.waitsForSave
          || (status.canSubmit && (props.settingsControl.commands === "waiting" || actsRun))),
        textSavesSlowly: status.textSavesSlowly,
        insertionPoint: () => historyControls.current?.insertionPoint?.(),
        baseUrl, fetchImpl, cryptoImpl, reads: state.reads, openMemoryEntry: props.settingsControl.openEntry,
      }}
      tree={(
        <>
          <TreeTop plusSlot={setPlusSlot}
            title={<ProjectTitle change={name} projectId={projectId} baseUrl={baseUrl} fetchImpl={fetchImpl}
              focusText={focusText} leave={props.settingsControl.leave} />}
            search={search} />
          {shownTree === undefined ? null : (
            <ManuscriptTree
              plusSlot={plusSlot}
              projectId={projectId}
              tree={shownTree}
              changes={changes}
              memory={memory}
              selectedChapterId={seenChapterId}
              titleChapterId={seenText.chapterId}
              onSelectChapter={(chapterId, toField) => {
                // The text of the Chapter takes the focus from its row.
                if (toField !== true) chooseChapter(document.activeElement);
                void selectChapter(chapterId, true, toField);
              }}
              focusText={focusText}
              onChapterPointer={chapterPointer}
              arriving={arriving}
              onVolumeUpdated={readTree}
              onRemoveChapter={(chapterId) => editor.current?.removeChapter(chapterId)}
              onRemoveVolume={(volumeId) => editor.current?.removeVolume(volumeId)}
            />
          )}
          <div className="tree-footer">
            <ProjectSettingsLink projectId={projectId} onOpen={props.settingsControl.open} />
            <ManuscriptExport
              projectId={projectId}
              title={name.title}
              tree={shownTree}
              currentChapterId={seenChapterId}
              onSelectionChanged={readTree}
              baseUrl={baseUrl}
              fetchImpl={fetchImpl}
              cryptoImpl={cryptoImpl}
              shownSaved={shownSaved}
            />
          </div>
        </>
      )}
      more={<ManuscriptMore controls={shownControls} />}
      editor={<>
        <ProjectEditorView key={editorKey} {...props} tree={tree} noChapter={noChapter} shownTree={shownTree} chapterNames={chapterNames} numbersUnknown={numbersUnknown} treeChanges={changes}
          titles={{ acts: { changes, memory, onUpdated: readTree }, focusText, openField: props.openField }}
          treeOpen={treeOpen}
          historyControls={historyControls}
          handle={editor}
          partChapterRef={partChapterRef}
          shownWork={shownWork}
          actBegins={actBegins}
          copies={copies}
          textChanges={textChanges}
          placeStore={placeStore}
          proposalFocus={proposalFocus} setProposalFocus={setProposalFocus} focusSettled={focusSettled}
          sentenceStore={sentenceStore}
          decisionSentenceStore={decisionSentenceStore}
          activityStore={activityStore}
          requestRecord={requestRecord}
          countAtStart={countAtStart}
          onUndoTree={readTree}
          onStatus={setStatus} />
      </>}
    /></Replacements>
  );
}

/** True for a decision, an Author Undo, and each act on a replacement. A send to the assistant and an export wait for them. */
const changesText = (entry: Entry) => !isCommand(entry) || !changesTree(entry.act);
/** Resolves when no such act waits or runs. */
const actsEnd = (queue: AuthorQueue) => new Promise<void>((resolve) => {
  const check = () => {
    if (queue.snapshot().entries.some(changesText)) return;
    stop();
    resolve();
  };
  const stop = queue.subscribe(check);
  check();
});

/** The editor part of the workspace. It starts again with each new Chapter or base of the Editor Session. */
function ProjectEditorView({
  state, baseUrl, fetchImpl, cryptoImpl, shows, proposalFocus, setProposalFocus, focusSettled,
  proposalLocatorStore, tree, noChapter, shownTree, chapterNames, numbersUnknown, treeChanges, titles, authorQueue, treeOpen, handle, partChapterRef, historyControls, shownWork, histories, actBegins,
  onStatus, onUndoTree, arrivals, openPauses, opensWithLetters,
  copies, textChanges,
  paragraphFirstLine, onProjectActivity,
  caretStore, waitingStore, sendNow, placeStore, sentenceStore, decisionSentenceStore, activityStore,
  requestRecord, countAtStart, projectEdit,
}: ProjectEditorViewProps) {
  const readOnlyTab = useReadOnlyTab();
  const selectedChapterIdRef = useRef(state.chapter.chapter.chapter_id);
  const switchGenerationRef = useRef(0);
  const arriving = arrivals.shown;
  // The steps of a delete run in this part.
  const deleteRunsRef = useRef(false);
  // The current Chapter changes.
  const structureInFlightRef = useRef(false);
  const switchEndsRef = useRef<Promise<unknown>>(Promise.resolve());
  // That, or a delete waits in the queue or runs.
  const deleteWaits = (entries = authorQueue.snapshot().entries) => deleteRunsRef.current
    || entries.some((entry) => isCommand(entry) && entry.act.kind === "delete");
  const structureRuns = () => structureInFlightRef.current || deleteWaits();
  // The Server does not have the Chapter before the answer of its restore.
  const restoreWaits = (chapterId: string) => authorQueue.snapshot().entries.some((entry) =>
    isCommand(entry) && entry.act.kind === "restore" && entry.act.target === chapterId);
  // Set while the page opens the Chapter that an Author Undo gave: from the answer to the end of the reopen.
  const undoOpensRef = useRef<object>(undefined);
  useEffect(() => () => { undoOpensRef.current = undefined; }, []);
  const currentChapterId = openChapterOf(state);
  const onEditorFailureRef = useRef<(error: unknown) => void>(() => {});
  const onEarlierBaseRef = useRef<() => void>(() => {});
  const editorState = state.editor;
  // One writing controller for this editor part (ADR 0046). The unsaved text is in the one owner of the page, and it goes on
  // the text of this part here, so the first render shows it.
  const writing = useMemo(() => editorState.kind === "editor-ready"
    ? createEditorSessionWritingController({ workspace: editorState,
      onFailure: (error) => { onEditorFailureRef.current(error); },
      onEarlierBase: () => { onEarlierBaseRef.current(); },
      history: histories.of(editorState.session.base_snapshot.chapter_id) })
    : undefined, [editorState, histories]);
  const [pending, setPending] = useState<PendingEditProjection | null>(
    () => writing?.snapshot().projection ?? null,
  );
  const [writingSaveState, setSaveState] = useState<
    PendingEditProjection["save_state"] | "pending"
  >(
    () => writing?.snapshot().projection.save_state
      ?? (state.editor.kind === "editor-in-other-tab" ? "saved" : "needs_attention"),
  );
  // A failed Activity read stops this editor part, also when the writing controller publishes later (#2043).
  const [activityStopped, setActivityStopped] = useState(false);
  const saveState = activityStopped ? "needs_attention" : writingSaveState;
  // The export reads the shown save state at the end of its wait (#2342).
  const saveStateRef = useRef(saveState);
  saveStateRef.current = saveState;
  const [editorFailure, setEditorFailure] = useState<string>();
  const [readOnly, setReadOnlyState] = useState(state.editor.kind !== "editor-ready");
  // The input state of the editor now.
  const readOnlyRef = useRef(readOnly);
  const setReadOnly = (value: boolean) => {
    readOnlyRef.current = value;
    setReadOnlyState(value);
  };
  // From the choice of another Chapter to the end of its open, this editor takes no letter: the pause of the texts would
  // hold it, and it would go into 本地恢复内容. A failure gives the input back. The latest choice owns the state.
  const leavesRef = useRef<symbol>(undefined);
  const [leaving, setLeaving] = useState(false);
  const leaveChapter = (): (() => void) => {
    // An open composition refuses the choice, and it goes on.
    if (writing === undefined || writing.hasIncompleteInput()) return () => {};
    const own = leavesRef.current = Symbol();
    setLeaving(true);
    return () => { if (leavesRef.current === own) setLeaving(false); };
  };
  // True after a Set Current Chapter command of this part ended with no answer of the Server, until the tab read the
  // Current Chapter of the Server. Until then, the editor accepts no input (ADR 0168).
  const [resultUnknown, setResultUnknownState] = useState(false);
  const resultUnknownRef = useRef(false);
  const setResultUnknown = (value: boolean) => {
    resultUnknownRef.current = value;
    setResultUnknownState(value);
  };
  const [selectedChapter, setSelectedChapter] = useState<GetChapterResponse>(state.chapter);
  const [shownSentence, setShownSentence] = useState(sentenceStore.current);
  const setSwitchRecovery = (text: string | undefined) =>
    setShownSentence(text === undefined ? undefined : { text, untilAct: false });
  const showUntilAct = (text: string) => setShownSentence({ text, untilAct: true });
  // An act of the author ends it: an Undo, input, a choice of a Chapter, a jump, a command of the tree, or a decision.
  const endUntilAct = () => setShownSentence((current) => current?.untilAct === true ? undefined : current);
  // The end of a step of the page takes each other sentence away.
  const keepUntilAct = () => setShownSentence((current) => current?.untilAct === true ? current : undefined);
  useLayoutEffect(() => { sentenceStore.current = shownSentence?.untilAct === true ? shownSentence : undefined; });
  const [caret] = useState(() => {
    const own = caretStore.current?.chapterId === state.chapter.chapter.chapter_id ? caretStore.current : undefined;
    if (own !== undefined) caretStore.current = undefined;
    return { selection: own?.selection, kept: { current: own?.kept } };
  });
  // The search match that this editor selects, and the search match of the latest selection of this part. A switch
  // goes to the Chapter of that match, and it gives the match to the next editor part.
  const [place, setPlace] = useState<JumpPlace | undefined>(() => {
    const given = placeStore.current;
    placeStore.current = undefined;
    return given?.chapterId === state.chapter.chapter.chapter_id ? given : undefined;
  });
  const unselectedPlaceRef = useRef(place);
  unselectedPlaceRef.current = place;
  // The Chapter of the latest search result, which a later action of the author in the editor does not change.
  const placeChapterRef = useRef<string | undefined>(undefined);
  const placeRef = useRef<JumpPlace | undefined>(undefined);
  // An act of the author after a click on a search result is a later choice of the author, so it ends the jump, also
  // of a waiting selection (#2092). The press or the key that chooses a result sets its jump after this.
  useEffect(() => onAuthorAct(() => {
    placeRef.current = undefined;
    placeStore.current = undefined;
    setPlace(undefined);
    const waiting = waitingStore.current;
    if (waiting?.place !== undefined) waitingStore.current = { ...waiting, place: undefined };
  }), []);
  // The Chapter of the click of the current switch, from the click to its end.
  const switchRef = useRef<string>(undefined);
  // The Chapter that a read-only page reads now.
  const browsesRef = useRef<string>(undefined);
  // The newest selection in the contents during a switch, until the Arriving Chapter has input. Only its Chapter gets an editor.
  const newestRef = useRef<string | undefined>(undefined);
  // The Current Chapter of the Server as this tab knows it. Each Set Current Chapter command expects it.
  const serverChapterRef = useRef(currentChapterId);
  // True after a conflict told that the Server has another one. The next switch reads it before its command.
  const serverMovedRef = useRef(false);
  // True after a command of this editor part had an effect. The Server then gave the Editor Session a new base, also
  // when the Current Chapter is again the Chapter of this editor.
  const movedRef = useRef(false);
  // A locator of the current AgentRun stays in memory and only causes an earlier list read.
  // A Chapter change starts this part again, so the store of the Project keeps the locators for the next part.
  const projectId = state.project.project.project_id;
  const [proposalLocators, setProposalLocators] = useState<ProposalLocator[]>(
    () => proposalLocatorStore.get(projectId) ?? [],
  );
  const rememberLocator = (locator: ProposalLocator) => {
    const next = [...(proposalLocatorStore.get(projectId) ?? [])
      .filter((item) => item.proposalId !== locator.proposalId), locator];
    proposalLocatorStore.set(projectId, next);
    setProposalLocators(next);
  };
  const [proposalRefresh, setProposalRefresh] = useState(0);
  // The refresh of the last report of each Proposal: a refresh reads again only the Proposals that its reports name.
  const [proposalReports, setProposalReports] = useState<ReadonlyMap<string, number>>(() => new Map());
  useEffect(() => () => { writing?.close(); }, [writing]);
  useLayoutEffect(() => { if (editorState.kind === "editor-ready") nameEditorSession(editorState); }, [editorState]);
  // The queue has each decision and each Author Undo, also one of an earlier editor part. A selection waits for them.
  const { entries } = useSyncExternalStore(authorQueue.subscribe, authorQueue.snapshot);
  const decisions = entries.filter(isDecision);
  const decisionWaits = decisions.some(({ phase }) => phase === "waits");
  const decisionUnanswered = decisionWaits || decisions.some(({ phase }) => phase === "released");
  const reportedRef = useRef(0);
  const takenReportsRef = useRef(new Set<string>());
  // The reads of the last refresh of the display that started and have no answer, or that failed: the list, the Proposals, or both.
  const openReadsRef = useRef(new Map<SuggestionReadPart, "reads" | "failed">());
  // The last report of each Proposal that came again during these reads. When one of them fails, they start the next refresh.
  const repeatedReportsRef = useRef(new Map<string, ProposalLocator>());
  useEffect(() => {
    // A change of only the Undo state or the candidates does not touch the save state or the failure.
    let shown: { projection: PendingEditProjection; local: boolean } | undefined;
    // A state that is already there at the start of the subscription is new for the view.
    let acts = writing === undefined || writing.snapshot().local ? 0 : writing.snapshot().acts;
    const take = (paint: (show: () => void) => void) => {
      if (writing === undefined) return;
      if (selectedChapterIdRef.current !== currentChapterId) return;
      const now = writing.snapshot();
      if (now.acts !== acts) endUntilAct();
      acts = now.acts;
      if (now.projection === shown?.projection && now.local === shown.local) return;
      shown = now;
      const { projection, local } = now;
      // Paint input that the store does not have before the next poll, so saved waiters do not treat it as settled.
      const show = () => {
        setPending(projection);
        setSaveState(projection.save_state);
      };
      if (local) paint(show);
      else show();
      if (projection.save_state !== "needs_attention") setEditorFailure(undefined);
    };
    // An open on the same Editor Session keeps this part and gives it a new controller, whose state can be another one. It
    // can already show an Author Undo of a press that waited for it.
    take((show) => { show(); });
    return writing?.subscribe(() => { take(flushSync); });
  }, [writing, currentChapterId]);

  // A reopen after a settled command of this page reads the Project, the list of Projects, the Chapter `chapterId` (by
  // default the Current Chapter of the page), and the Editor Session at the same time. It does not read the protocol
  // profile again.
  const opened = { profile: state.profile, project: state.project };
  const [acceptedRevision, setAcceptedRevision] = useState<string>();
  /** The caret of an accepted removal (ADR 0116), when the author has none elsewhere. */
  const removalCaret = (removed: readonly string[]): KeptCaret | undefined => {
    const now = historyControls.current?.caret?.();
    const blocks = now?.blocks ?? [];
    const first = blocks.find((block) => removed.includes(block.manuscript_block_id))?.manuscript_block_id;
    if (first === undefined || !focusIsFree()) return undefined;
    const place = { owner: first, offset: 0 };
    return { selected: { anchor: place, head: place }, blocks, focused: true, placed: now?.placed === true };
  };
  /** `kept` for the next editor part of this Chapter. */
  const caretHere = (kept: KeptCaret | undefined) => kept && { chapterId: state.chapter.chapter.chapter_id, kept };
  const reopen = (chapterId?: string, open?: ProjectOpenState) =>
    reopenControlledProject({ baseUrl, fetchImpl, cryptoImpl, opened, chapterId, open });

  // The tab found a later Revision: it opens again on it with its text, and shows no sentence (ADR 0107).
  // One catch-up runs for each editor part. It waits for an open IME composition, ends input, and makes the editor
  // read-only. The unsaved text stays in its owner, and the next editor part shows it on the text of the Server. An Author
  // Undo that is not sent ends first, and the next editor part does its press. The reopen uses `chapter`, or else the read of
  // a front check in flight.
  const catchUpRef = useRef<Promise<void>>(undefined);
  const [catchingUp, setCatchingUp] = useState(false);
  const frontReadRef = useRef<Promise<GetChapterResponse | undefined>>(undefined);
  // True while no Chapter opened and the page is the one place of a letter: the page stays, and the next return tries again.
  const staysRef = useRef(false);
  /** True while a catch-up runs or ran, and in a read-only tab: this part starts no catch-up then. */
  const opensAgain = () => catchUpRef.current !== undefined || !editsProject(projectId);
  const catchUp = async (chapter?: GetChapterResponse, open?: ProjectOpenState) => {
    if (opensAgain() || writing === undefined) return;
    catchUpRef.current = runCatchUp(writing, chapter, open);
    await catchUpRef.current;
  };
  const runCatchUp = async (writing: EditorSessionWritingController, chapter: GetChapterResponse | undefined, open?: ProjectOpenState) => {
    const front = frontReadRef.current;
    await writing.whenComposed();
    const caret = historyControls.current?.caret?.();
    writing.endInput();
    // The editor is read-only at once, so no input comes after the end of input.
    flushSync(() => { setCatchingUp(true); });
    // An Undo that went out moves the base. A save goes on in the owner of the texts.
    await queueRests(authorQueue, (entries) => undosOf(entries).every(({ out }) => out !== true));
    const read = chapter ?? await front;
    const next = await opensWithLetters(() => reopenControlledProject({ baseUrl, fetchImpl, cryptoImpl, opened, chapter: read, open }));
    staysRef.current = !(next.kind === "project-ready" && next.editor.kind === "editor-ready") && editorState.kind === "editor-ready" && !await editorState.texts.written();
    if (staysRef.current) {
      setSaveState("needs_attention");
      authorQueue.dropUndos();
      return;
    }
    // The new editor of the same Chapter selects a place that this editor did not select, on the later Revision.
    const unselected = unselectedPlaceRef.current;
    if (next.kind === "project-ready" && unselected?.chapterId === next.chapter.chapter.chapter_id) {
      placeStore.current = unselected;
    }
    const stays = next.kind === "project-ready" && next.editor.kind === "editor-ready" && openChapterOf(next) === currentChapterId;
    // The input of this editor part ended, so a new one starts, also when the base did not move (#2562).
    // The next command of the queue finds the new part.
    await shows(next, { anew: true, caret: caretHere((stays ? historyControls.current?.takeCard?.() : undefined) ?? caret) });
  };
  // The lock of the Project changed (`useProjectEdit`), and the Project opens again at the Chapter on the page. After a
  // loss, the input of this tab enters the store, which the other tab reads, and nothing goes to the Server after that.
  // A late answer changes nothing.
  const endForLock = async () => {
    waitingStore.current ??= { contents: true,
      chapterId: newestRef.current ?? switchRef.current ?? browsesRef.current ?? selectedChapterIdRef.current };
    // A switch in progress ends before its command.
    switchGenerationRef.current += 1;
    if (writing === undefined || editorState.kind !== "editor-ready") return true;
    writing.endInput();
    await writing.whenComposed();
    flushSync(() => { setCatchingUp(true); });
    await catchUpRef.current;
    if (!await closeUnsavedTexts()) {
      setSaveState("needs_attention");
      return false;
    }
    writing.close();
    editorState.database.close();
    return true;
  };
  // During a structural command, the catch-up waits for the end of the command, also when its quiet step refuses with
  // `earlier_base`. With `replaced`, another editor part goes on after the command.
  const catchUpWaitsRef = useRef(false);
  const opensLater = async (chapter?: GetChapterResponse) => {
    if (structureRuns()) catchUpWaitsRef.current = true;
    else await catchUp(chapter);
  };
  onEarlierBaseRef.current = () => { void opensLater(); };
  const endStructure = (replaced = false, open?: ProjectOpenState) => {
    structureInFlightRef.current = false;
    deleteRunsRef.current = false;
    const caughtUp = catchUpWaitsRef.current && !replaced ? catchUp(undefined, open) : undefined;
    catchUpWaitsRef.current = false;
    return caughtUp;
  };
  // An Author Undo with no answer applied. The next act of the queue goes after the open and the read of the tree. A switch
  // that waits for the Undo gets `earlier_base` before the open ends, and the next editor part runs its selection.
  const onUndoMoved = async (late: boolean) => {
    if (late) endUntilAct();
    const tree = onUndoTree();
    void catchUp();
    await catchUpRef.current;
    await tree;
  };
  const checkFrontRef = useRef<() => Promise<void>>(async () => {});
  // When the tab comes to the front, it waits for the end of an open IME composition, saves its input, and reads the
  // Chapter one time. At a later Revision, the reopen uses that read. A save that finds a later Revision during the
  // check also uses it.
  useEffect(() => {
    if (writing === undefined) return undefined;
    let open = true;
    const front = async () => {
      if (document.visibilityState === "visible" && editorState.kind === "editor-ready") editorState.texts.tryNow();
      if (document.visibilityState === "visible" && staysRef.current) {
        staysRef.current = false;
        catchUpRef.current = runCatchUp(writing, undefined);
        return;
      }
      if (document.visibilityState !== "visible" || structureRuns()
        || selectedChapterIdRef.current !== currentChapterId || frontReadRef.current !== undefined
        || opensAgain()) return;
      // Input during the quiet step refuses it, so the check waits for the end of that input and its save, and runs
      // again, with no limit: each wait is for the editor, not a timer. An editor that stopped, needs the author, or
      // closed gives another refusal, and that ends the check (#2591). A tab that went to the background ends the
      // check, and its next return to the front starts a new one. A Revision that the tab installed during the read is
      // not earlier than the read, so that read starts no catch-up.
      const check = async () => {
        for (;;) {
          await writing.whenComposed();
          if (document.visibilityState !== "visible") return undefined;
          let installed: string | undefined;
          const quiet = await writing.runAfterQuiesce(async () => {
            // A decision checks the text itself.
            if (decisionsHold() || undoRuns()) return undefined;
            installed = writing.snapshot().projection.authoritative_revision_id;
            return readCurrentChapter({ baseUrl, fetchImpl: limitedFetch(fetchImpl, DECISION_SEND_LIMIT_MS, () => {}) } as StoryOSQueryOptions, state.project.project.project_id,
              currentChapterId, state.project.project_scope.owner_user_id);
          });
          if (quiet.kind === "ran") {
            const editor = writing.snapshot().projection.authoritative_revision_id;
            return quiet.result === undefined || editor !== installed || quiet.result.chapter.current_revision.revision_id === editor
              ? undefined : quiet.result;
          }
          if (quiet.reason !== "incomplete_semantic_intent" || opensAgain()) return undefined;
          await writing.whenIdle();
        }
      };
      const read = check().catch(() => undefined);
      frontReadRef.current = read;
      const chapter = await read;
      frontReadRef.current = undefined;
      if (chapter !== undefined && open) await opensLater(chapter);
    };
    checkFrontRef.current = front;
    const atFront = () => { void front(); };
    document.addEventListener("visibilitychange", atFront);
    return () => {
      open = false;
      document.removeEventListener("visibilitychange", atFront);
    };
  }, [writing]);
  /**
   * After a decision that did not apply, the Server can have a later text. No text of the page goes during the read of the
   * Chapter, so a later Revision is from another place. The Project then opens again before the next act, and before the text.
   */
  const checkText = async () => {
    if (writing === undefined || editorState.kind !== "editor-ready") return;
    const { texts } = editorState;
    const revision = () => writing.snapshot().projection.authoritative_revision_id;
    texts.tryNow();
    const goes = texts.pause();
    try {
      // A save with no answer finds a later text at its answer.
      if (!await texts.sendsEnd()) return;
      const installed = revision();
      const read = await readCurrentChapter({ baseUrl, fetchImpl: limitedFetch(fetchImpl, DECISION_SEND_LIMIT_MS, () => {}) } as StoryOSQueryOptions,
        projectId, currentChapterId, state.project.project_scope.owner_user_id)
        // Another tab can delete the Chapter.
        .catch((error: { status?: unknown }) => error.status === 404 ? "deleted" as const : undefined);
      const isLater = read === "deleted" || read !== undefined && read.chapter.current_revision.revision_id !== installed;
      if (isLater && installed === revision() && partChapterRef.current === currentChapterId) {
        await opensLater(read === "deleted" ? undefined : read);
      }
      await catchUpRef.current;
    } finally {
      goes();
    }
  };

  const readOnlyPart = editorState.kind === "editor-in-other-tab";
  // A read-only editor has no writing controller and no input to wait for.
  const runWhenQuiet = <Result,>(command: (projection: PendingEditProjection | null) => Promise<Result>) =>
    writing === undefined ? command(null).then((result) => ({ kind: "ran" as const, result }))
      : writing.runAfterQuiesce(command);

  /**
   * Tells that a Chapter did not open. While this editor takes input, the sentence ends at the next act of the author. It stays as
   * the reason of an editor that takes none, and for a selection that waits, whose open comes with no act.
   */
  const openFails = (text: string) => {
    if (movedRef.current || resultUnknownRef.current || waitingStore.current !== undefined) setSwitchRecovery(text);
    else showUntilAct(text);
  };
  // Without a ready editor, a selected Chapter opens read-only.
  const browseChapter = (chapterId: string) => {
    const generation = switchGenerationRef.current + 1;
    switchGenerationRef.current = generation;
    browsesRef.current = chapterId;
    void (async () => {
      const quiet = await runWhenQuiet(async () => undefined);
      if (generation !== switchGenerationRef.current) return;
      if (quiet.kind === "refused") {
        openFails(chapterSwitchRecoveryMessage(quiet.reason));
        return;
      }
      const write = copies.chapterRead(chapterId);
      const opened = await openSelectedChapter({
        baseUrl,
        projectId: state.project.project.project_id,
        chapterId,
        expectedScope: state.project.project_scope,
        fetchImpl,
      });
      // The copy is not authority, so the read of a later selection does not discard it.
      if (opened.kind === "opened") write(chapterText(opened.chapter));
      if (generation !== switchGenerationRef.current) return;
      if (opened.kind !== "opened") {
        openFails(chapterSwitchRecoveryMessage(opened.kind));
        return;
      }
      setSwitchRecovery(undefined);
      const surface = selectedChapterSurface({
        selectedChapterId: opened.chapter.chapter.chapter_id,
        currentChapterId,
        // A save can complete during the chapter request, so the current snapshot is newer than the quiet read.
        currentPending: writing?.snapshot().projection ?? null,
        opened: opened.chapter,
      });
      selectedChapterIdRef.current = opened.chapter.chapter.chapter_id;
      setSelectedChapter(opened.chapter);
      setPending(surface.pending);
      setSaveState(readOnlyPart ? "saved" : surface.save_state);
      setReadOnly(!surface.editable);
    })().finally(() => { if (generation === switchGenerationRef.current) browsesRef.current = undefined; });
  };
  useLayoutEffect(() => {
    projectEdit.ends = endForLock;
    projectEdit.readAgain = () => {
      browseChapter(browsesRef.current ?? selectedChapterIdRef.current);
      onUndoTree();
      setProposalRefresh((value) => value + 1);
    };
    return () => { projectEdit.ends = projectEdit.readAgain = undefined; };
  });

  // The author edits the selected Chapter, so the selection sets the Current Chapter (ADR 0026). The result is true
  // when the command changed the Current Chapter and the workspace opens again at the Chapter. `place` is the match of
  // a search result: the editor of its Chapter selects it.
  // A selection in the contents during a switch replaces only the Arriving Chapter of that one.
  const takesSelection = () => !structureInFlightRef.current || newestRef.current !== undefined;
  const undoRuns = (entries = authorQueue.snapshot().entries) => undosOf(entries).length > 0;
  /** Shows the Chapter that the author selected. The open one has its text in the page, also one with letters that wait. */
  const arrives = (chapterId: string, { ofUndo = false, left }: Pick<ArrivalPress, "ofUndo" | "left"> = {}) => {
    const press = pressOf(chapterId);
    // Its open waits for the delete, so its reads go before that.
    if (press === undefined && !ofUndo && deleteWaits()) copies.read(chapterId);
    arrivals.show(press !== undefined ? { ...press, left }
      : { chapterId, ofUndo, left, title: chapterNames.get(chapterId)?.stored ?? copies.get(chapterId)?.title ?? "", copies,
        blocks: chapterId === currentChapterId ? writing && editorParagraphs(writing.snapshot().projection.blocks) : undefined });
  };
  /**
   * The author deleted the Chapter `left`. When it shows, the one that the Server opens after it shows, as at a click on it.
   * `opened` is that one, when the Server answered. The open Chapter stays during a composition, a switch, and an act that
   * needs its display: the turn of the delete looks again. `showed`: a composition ended in it, so it can be away already.
   */
  const showsNext = (left: string, opened?: string, showed = false) => {
    const shown = arrivals.now();
    if (writing === undefined || (showed && shown === undefined ? left : shown?.chapterId ?? currentChapterId) !== left) return;
    if (shown?.composing() === true) {
      void compositionEnded(shown).then(() => { showsNext(left, undefined, true); });
      return;
    }
    const { confirmed, entries } = authorQueue.snapshot();
    const at = entries.findIndex(deletes(left));
    if (titleShown(authorQueue.snapshot(), left) !== undefined) {
      // ⌘Z took the delete back before its turn, so the Chapter stays through both answers.
      if (shown === undefined && at >= 0 && undosOf(entries).some(({ of }) => of === entries[at]!.key)) arrives(left, { ofUndo: true });
      return;
    }
    if (shown === undefined && !showed && (structureInFlightRef.current || writing.hasIncompleteInput()
      || entries.some((entry) => isDecision(entry) ? entry.phase === "waits" : isUndo(entry) && entry.change === undefined && entry.back === undefined))) return;
    const next = opened ?? (at < 0 || confirmed === undefined ? undefined
      : nextAfterDelete(shownWith(confirmed, entries.slice(0, at)), left, shownWith(confirmed, entries)));
    if (next === undefined) return;
    chooseChapter(document.activeElement);
    arrives(next, { left });
  };
  const selectChapter = (chapterId: string, contents = false, place?: JumpPlace, press = pressOf(chapterId), waited = false): Promise<boolean> => {
    // Each selection is a later choice of the author than an earlier search result.
    placeChapterRef.current = place?.chapterId;
    placeRef.current = place;
    if (place !== undefined && "proposalId" in place) setProposalFocus(place);
    setPlace(place);
    // A selection that waited keeps the sentence of the Undo that it waited for.
    if (!waited) {
      endUntilAct();
      // A press takes nothing back in a Chapter that the author opens after it.
      if (chapterId !== (arrivals.now()?.chapterId ?? selectedChapterIdRef.current)) {
        authorQueue.forgetsDelete();
        if (histories.presses.end()) showUntilAct(AUTHOR_UNDO_UNCHANGED_MESSAGE);
      }
    }
    // A selection waits until the reopen after an Author Undo, or after a change of the lock, ended.
    if (undoOpensRef.current !== undefined || readOnlyPart === editsProject(projectId)) {
      return waitFor({ chapterId, contents, place, press }, undefined);
    }
    const shown = arrivals.now();
    if (shown?.chapterId === chapterId) return waitFor({ chapterId, contents }, chapterId);
    // The save of its letters needs its Editor Session, so a later choice waits for that. So does one during an Undo.
    if (shown?.hasInput() === true || shown?.ofUndo === true) return waitFor({ chapterId, contents, place, press }, undefined);
    // A click during a delete shows its Chapter at once, when the page can, and the open waits for the delete. Each other selection waits.
    const showsAtOnce = contents && place === undefined && state.editor.kind === "editor-ready"
      && (structureInFlightRef.current ? newestRef.current !== undefined : writing?.hasIncompleteInput() === false);
    if (press === undefined && (deleteWaits() && !showsAtOnce || restoreWaits(chapterId))) {
      return waitFor({ chapterId, contents, place }, undefined);
    }
    arrivals.leave();
    if (press !== undefined) {
      waitingStore.current = undefined;
      arrivals.show(press);
      return Promise.resolve(false);
    }
    if (structureInFlightRef.current) {
      // A selection during a switch replaces the Arriving Chapter at once. The switch then goes on to the newest selection.
      if (contents && newestRef.current !== undefined) {
        waitingStore.current = undefined;
        // A delete waits for the end of the switch, and the open of this Chapter waits for the delete.
        if (!deleteWaits()) newestRef.current = chapterId;
        arrives(chapterId);
      }
      return Promise.resolve(false);
    }
    waitingStore.current = undefined;
    // After a command had an effect, a selection of the Chapter of the editor opens it again on the new base. After an
    // unknown result, it reads the Current Chapter of the Server.
    if (chapterId === selectedChapterIdRef.current && !movedRef.current && !resultUnknownRef.current) {
      return Promise.resolve(false);
    }
    // The Arriving Chapter of a click in the contents shows at once over an Author Undo that shows, and the switch waits.
    const covers = contents && undosOf(authorQueue.snapshot().entries).every(({ change, ofReplace }) => change !== undefined && ofReplace !== true);
    if (undoRuns() && !covers || decisionsHold()) return waitFor({ chapterId, contents, place }, undefined);
    if (state.editor.kind !== "editor-ready" || writing === undefined) {
      browseChapter(chapterId);
      return Promise.resolve(false);
    }
    // During an IME composition the quiet step refuses, so then the earlier editor stays.
    if (contents && !writing.hasIncompleteInput()) {
      arrives(chapterId);
      return Promise.resolve(false);
    }
    return switchTo({ chapterId, contents, editorSessionId: state.editor.session.editor_session.editor_session_id, writing });
  };
  /** The entries before the first decision that waits for the open of the Arriving Chapter. The open cannot wait for a later one. */
  const entriesBeforeOpen = () => {
    const { entries } = authorQueue.snapshot();
    const [first] = decisionsOn(authorQueue, arrivals.now()?.chapterId);
    return first === undefined ? entries : entries.slice(0, entries.indexOf(first));
  };
  /** A selection waits for the decisions and 全部替换 before it, and for the letters that wait for an act before them. */
  const decisionsHold = () => editorState.kind === "editor-ready"
    && entriesBeforeOpen().some((entry) => isDecision(entry) && entry.phase === "waits" || isReplace(entry)
      || isWork(entry) && editorState.texts.waitsForAct);
  /** Writes the settled base of the Chapter that the tab leaves. */
  const keepsCopy = (settled: PendingEditProjection) => {
    copies.write(currentChapterId, { title: selectedChapter.chapter.title,
      revisionId: settled.authoritative_revision_id, blocks: editorParagraphs(settled.blocks) });
    // The page can have no read from after the last letter in a candidate. A later version of the assistant is not of the author.
    const candidates = writing?.snapshot().candidates;
    copies.dropSuggestions(({ proposal_id, revision_id, operations }) => operations.some(({ operation_id, candidate_text }) => {
      const own = candidates?.get(`${proposal_id}:${operation_id}`);
      return own?.revisions.includes(revision_id) === true && own.text !== candidate_text;
    }));
  };
  const switchTo = ({ chapterId, contents, editorSessionId, writing }: { chapterId: string; contents: boolean;
    editorSessionId: string; writing: EditorSessionWritingController }): Promise<boolean> => {
    structureInFlightRef.current = true;
    const generation = switchGenerationRef.current + 1;
    switchGenerationRef.current = generation;
    switchRef.current = chapterId;
    // The Arriving Chapter ends the earlier editor, and covers it.
    const covered = arrivals.now() !== undefined;
    newestRef.current = covered ? chapterId : undefined;
    const stays = covered ? undefined : leaveChapter();
    // The Chapter that the switch goes to: the newest selection.
    const goal = () => newestRef.current ?? placeChapterRef.current ?? chapterId;
    /** The author deleted it during the switch, and the next one shows. */
    const isDeleted = () => authorQueue.snapshot().entries.some(deletes(goal()));
    const fails = (text: string) => { if (!isDeleted()) openFails(text); };
    /** The author came back to the Chapter of this part before the page left it. The letters since then need the next part. */
    const staysHere = async () => {
      if (arrivals.now()?.chapterId !== goal()) return false;
      if (arrivals.now()?.hasInput() === true) return shows(state, { still: () => generation === switchGenerationRef.current, anew: true });
      const own = arrivals.now()?.controls.current?.caret?.();
      if (own?.focused === true) caret.kept.current = own;
      arrivals.leave();
      return false;
    };
    /** Shows the read of the switch. Another tab can open another Chapter during it, or none, and the page shows that then. */
    const opens = (next: ControlledProjectState, chapter: string) => {
      if ((next.kind !== "project-ready" || next.chapter.chapter.chapter_id !== chapter)
        && arrivals.now()?.chapterId === chapter && arrivals.now()?.hasInput() !== true) arrivals.leave();
      return shows(next, { still: () => generation === switchGenerationRef.current });
    };
    /** Its selection, for the next editor part. */
    const selection = () => ({ chapterId: goal(), contents, place: placeRef.current?.chapterId === goal() ? placeRef.current : undefined });
    return switchEndsRef.current = (async () => {
      let reopened = false;
      // True when the switch gave a state to the workspace. Then the next editor part runs the waiting selection. A Project
      // with no Current Chapter has no contents of Chapters to select, so the waiting selection ends with the workspace.
      let handedOff = false;
      // The Server does not have the Chapter.
      let missing = false;
      // A repeat uses the Chapter of the first read, so the command and its idempotency key stay the same.
      const targets = new Map<string, GetChapterResponse>();
      // The Current Chapter of the last command that had an effect, which the reopen opens. When an earlier switch moved
      // the Editor Session of this editor, it is at first the Current Chapter of the Server.
      let reopenAt = movedRef.current ? serverChapterRef.current : undefined;
      let changed = reopenAt !== undefined;
      // The Chapter of the command of this switch whose result is not known, and the read that gave the Current Chapter
      // of the Server when it is the goal.
      let unknownChapter: string | undefined;
      let learned: ControlledProjectState | undefined;
      try {
        await queueRests(authorQueue, (entries) => undosOf(entries).length === 0);
        const quiet = await writing.runAfterQuiesce(async (settled) => {
          if (generation !== switchGenerationRef.current) return;
          // The Undo before the switch took this Chapter away, so the selection waits for the open of the next one. A
          // later selection is already there.
          if (undoOpensRef.current !== undefined) {
            waitingStore.current ??= selection();
            return;
          }
          keepsCopy(settled);
          for (;;) {
            const chapter = goal();
            // After an unknown result, or a conflict, the tab reads the Project to learn the Current Chapter of the Server
            // before it sends a command. The read is the reopen when the goal is that Chapter (ADR 0168).
            if (resultUnknownRef.current || serverMovedRef.current) {
              const next = await reopen(chapter);
              if (generation !== switchGenerationRef.current) return;
              if (next.kind !== "project-ready" && next.kind !== "empty-project-ready" || openStopped(next)) {
                fails(chapterSwitchRecoveryMessage("unavailable"));
                return;
              }
              setResultUnknown(false);
              keepUntilAct();
              serverMovedRef.current = false;
              const open = next.project.project.open;
              const current = next.kind === "project-ready" && open.kind === "current_chapter"
                ? open.current_chapter_id : undefined;
              const moved = current !== undefined && current !== serverChapterRef.current;
              if (moved) {
                // The command had an effect, so the Editor Session has a new base.
                reopened = true;
                changed = true;
                serverChapterRef.current = current;
                movedRef.current = true;
                reopenAt = current;
              }
              // With no move and no ready editor in the read, the tab shows the Project as the read gives it.
              const ready = next.kind === "project-ready" && next.editor.kind === "editor-ready";
              // The command of this switch had no effect, and its Chapter is still the newest selection. This editor
              // accepts input again only when no earlier command moved its base.
              const noEffect = !moved && chapter === unknownChapter && chapter === goal();
              if (current === undefined || (!moved && !ready) || (noEffect && movedRef.current)) {
                handedOff = await opens(next, chapter);
                return;
              }
              if (noEffect) {
                fails(chapterSwitchRecoveryMessage("unavailable"));
                return;
              }
              if (current === goal()) learned = next;
              continue;
            }
            if (chapter !== serverChapterRef.current) {
              let target = targets.get(chapter);
              if (target === undefined) {
                // With no fact "no open suggestion", the tab reads the open suggestions together with the Chapter
                // read, so that the Arriving Chapter can accept input before the switch ends (ADR 0168).
                if (arrivals.now()?.selected === true && copies.get(chapter)?.noOpenSuggestion !== true) void copies.readSuggestions(chapter);
                const write = copies.chapterRead(chapter);
                const opened = await openSelectedChapter({
                  baseUrl,
                  projectId: state.project.project.project_id,
                  chapterId: chapter,
                  expectedScope: state.project.project_scope,
                  fetchImpl,
                });
                // A newer Revision in the read replaces the copy and the shown text.
                if (opened.kind === "opened") write(chapterText(opened.chapter));
                if (generation !== switchGenerationRef.current) return;
                // A newer selection replaces this Chapter before its command goes out.
                if (chapter !== goal()) continue;
                if (opened.kind !== "opened") {
                  missing = opened.kind === "missing";
                  fails(chapterSwitchRecoveryMessage(opened.kind));
                  return;
                }
                target = opened.chapter;
                targets.set(chapter, target);
              }
              const switched = await setOwnedCurrentChapter({
                baseUrl,
                fetchImpl,
                cryptoImpl,
                projectId: state.project.project.project_id,
                chapterId: chapter,
                expectedCurrentChapterId: serverChapterRef.current,
                expectedTargetRevisionId: target.chapter.current_revision.revision_id,
                editorSessionId,
              }).catch((error: unknown) => {
                if (!(error instanceof UnknownCurrentChapterResultError)) throw error;
                unknownChapter = chapter;
                setResultUnknown(true);
                return undefined;
              });
              if (switched === undefined) continue;
              if (switched.effect.kind !== "authoritative_applied"
                && switched.effect.kind !== "no_effect") {
                serverMovedRef.current = switched.effect.kind === "conflicted" && switched.effect.reason === "stale_current_chapter";
                // The command had no effect, so the switch goes on to the newest selection from the Current Chapter
                // that the tab knows (ADR 0168).
                if (generation === switchGenerationRef.current && chapter !== goal()) continue;
                fails(chapterSwitchRecoveryMessage("unavailable"));
                return;
              }
              changed = true;
              if (switched.effect.kind === "authoritative_applied") {
                reopened = true;
                serverChapterRef.current = switched.effect.current_chapter_id;
                movedRef.current = true;
                reopenAt = switched.effect.current_chapter_id;
                // A letter during the reads of the reopen would get no save (#2606).
                flushSync(() => { setReadOnly(true); });
              }
              if (generation !== switchGenerationRef.current) return;
              // A selection during the command goes on from the result of the command.
              if (chapter !== goal()) continue;
            }
            // An Undo that ended during the wait moved the base of this editor.
            if (!changed && movedRef.current) {
              changed = true;
              reopenAt = serverChapterRef.current;
            }
            // A selection back to the Current Chapter of the editor before a command had an effect needs no command.
            if (!changed) {
              handedOff = await staysHere();
              return;
            }
            const next = learned ?? await reopen(reopenAt);
            learned = undefined;
            if (generation !== switchGenerationRef.current) return;
            // No editor mounts for a Chapter that a later selection replaced.
            if (chapter !== goal()) continue;
            // One Chapter that does not open leaves the workspace on the page. The next selection opens again, a waiting one
            // runs, and the open of an Arriving Chapter with letters goes again.
            if (openStopped(next)) {
              fails(chapterSwitchRecoveryMessage("unavailable"));
              return;
            }
            const clicked = placeRef.current;
            if (clicked !== undefined && next.kind === "project-ready"
              && next.chapter.chapter.chapter_id === clicked.chapterId) placeStore.current = clicked;
            handedOff = await opens(next, chapter);
            return;
          }
        }, { holds: true });
        if (quiet.kind === "refused" && quiet.reason === "earlier_base"
          && generation === switchGenerationRef.current) {
          // A save found a later Revision. The tab catches up, and the next editor part runs the selection again.
          // It opens an Arriving Chapter by itself.
          if (goal() !== arrivals.now()?.chapterId && !isDeleted()) waitingStore.current = selection();
          handedOff = true;
          catchUp();
        } else if (quiet.kind === "refused" && generation === switchGenerationRef.current) {
          if (goal() === currentChapterId && !movedRef.current) handedOff = await staysHere();
          else fails(chapterSwitchRecoveryMessage(quiet.reason));
        }
      } catch (error: unknown) {
        fails(
          historicalAcknowledgementUnavailable(error)
            ? HISTORICAL_ACKNOWLEDGEMENT_MESSAGE
            : chapterSwitchRecoveryMessage("unavailable"),
        );
      } finally {
        stays?.();
        void endStructure(handedOff);
        // A switch that reached the editor starts this part again. After each other end, the
        // Arriving Chapter with letters stays, and the earlier Chapter shows again without them.
        if (generation === switchGenerationRef.current) {
          const chapterGoal = goal();
          newestRef.current = undefined;
          // The Server gave the Editor Session a new base, so this editor accepts no input until a reopen.
          if (movedRef.current) setReadOnly(true);
          if (!handedOff && arrivals.now()?.chapterId === chapterGoal) void openFailed(missing);
        }
        switchRef.current = undefined;
        if (generation === switchGenerationRef.current && !handedOff) runWaiting();
      }
      return reopened;
    })();
  };

  /** The press for a Chapter that the Server did not confirm. */
  const pressOf = (chapterId: string, toField = false) => {
    const act = createIn(treeChanges, chapterId);
    return act && pressNewChapter(act, toField);
  };
  const openWaitsRef = useRef(false);
  const decisionNotSent = () => setShownSentence((current) => current?.text.endsWith(NOT_SENT_SENTENCE) === true ? current
    : { text: `${current?.text ?? chapterSwitchRecoveryMessage("unavailable")}${NOT_SENT_SENTENCE}`, untilAct: current?.untilAct ?? true });
  const [, setOpenTries] = useState(0);
  // One lost answer does not take the letters off the page, so the open goes again after the pause of a save.
  const openFailed = async (missing: boolean) => {
    const shown = arrivals.now();
    const waiting = decisionsOn(authorQueue, shown?.chapterId);
    if (waiting.length > 0 && (missing || shown?.opensAgain() !== true)) {
      decisionNotSent();
      for (const { key } of waiting) authorQueue.dropDecision(key, "not_saved");
    }
    if (missing || shown?.hasInput() !== true) {
      choiceFails();
      // With no copy the earlier text showed, and the author can have moved the caret in it.
      const own = shown !== undefined && shown.blocks() === undefined ? historyControls.current?.caret?.() : undefined;
      if (own?.focused === true) caret.kept.current = own;
      arrivals.leave(missing ? "deleted" : "left");
      return;
    }
    setSwitchRecovery(undefined);
    openWaitsRef.current = true;
    await openPauses.wait();
    openWaitsRef.current = false;
    setOpenTries((count) => count + 1);
  };
  // The Arriving Chapter opens when the Server has it and no other step runs. Each of these waits ends with a draw: the queue tells the
  // end of its entries, `openFailed` counts, and each other step gives a new part or a sentence.
  useEffect(() => {
    if (arriving === undefined || !arrivals.opens || openWaitsRef.current || structureInFlightRef.current || deleteWaits(entriesBeforeOpen())
      || decisionsHold() || undoRuns(entriesBeforeOpen())
      || undoOpensRef.current !== undefined || catchUpRef.current !== undefined
      || state.editor.kind !== "editor-ready" || writing === undefined || !editsProject(projectId)) return;
    // The ⌘Z that showed it changed nothing, and the author typed nothing in it.
    if (arriving.ofUndo && !arriving.hasInput()) return arrivals.leave();
    void switchTo({ chapterId: arriving.chapterId, contents: true,
      editorSessionId: state.editor.session.editor_session.editor_session_id, writing });
  });
  // A later selection replaces a waiting selection. A selection of the Chapter that the tab goes to ends it.
  const waitFor = (selection: WaitingSelection, goesTo: string | undefined) => {
    waitingStore.current = selection.chapterId === goesTo ? undefined : selection;
    return Promise.resolve(false);
  };
  // The waiting selection runs as a new selection, so its quiet step waits for the save of the text.
  const runWaiting = () => {
    const waiting = waitingStore.current;
    waitingStore.current = undefined;
    if (waiting !== undefined) void selectChapter(waiting.chapterId, waiting.contents, waiting.place, waiting.press, true);
  };
  // The switch to this editor part ended, or an act of the queue, or the wait of an Arriving Chapter, so
  // the waiting selection runs.
  useEffect(() => { if (!structureRuns()) runWaiting(); },
    [entries.length, decisionWaits, arriving === undefined, deleteWaits()]);

  // The row leaves the tree at the click (ADR 0123).
  const remove = (item: TreeItem, target: string) => {
    if (!treeChanges.add({ kind: "delete", item, target }, (end) => {
      // The Chapter is still there, and the author typed nothing in the next one and not in its title, so the page goes back to it.
      const shown = arrivals.now();
      if (end.kind === "applied" || shown?.left !== target || shown.hasInput() || titles.openField.current?.chapterId === shown.chapterId || titleShown(authorQueue.snapshot(), target) === undefined) return;
      choiceFails();
      arrivals.leave();
    })) return;
    waitingStore.current = undefined;
    if (!structureInFlightRef.current) switchGenerationRef.current += 1;
    showsNext(target);
  };
  const deleteSteps: ProjectEditorHandle["deleteSteps"] = async (act, go) => {
    const noun = act.item === "chapter" ? "章节" : "卷";
    deleteRunsRef.current = true;
    let open: ProjectOpenState | undefined;
    try {
      const remove = () => runWhenQuiet(async (settled) => {
        // ⌘Z of the delete shows this text at its press.
        if (settled !== null && act.target === currentChapterId) keepsCopy(settled);
        const end = await go();
        if (end.kind !== "applied") {
          showUntilAct(notApplied("删除", act.item, end));
          return;
        }
        keepUntilAct();
        // Without the answer, the page does not know the next Current Chapter, so it reads no Chapter before the Project.
        open = end.open ?? (act.target === currentChapterId ? { kind: "empty" } : undefined);
        // A deletion moves only the bases on its Chapter, so another editor part stays. It opens again when a switch moved its
        // base or has no known result, and when the delete has no Author Action, which only the Editor Session then has.
        if (act.target === currentChapterId || end.action === null || movedRef.current || resultUnknownRef.current) catchUpWaitsRef.current = true;
        // The open after it reads the tree too. The read gives the count and the time to 最近删除.
        else void onUndoTree();
        // The next command of the queue finds the new part.
        if (writing === undefined) await shows(await reopen(undefined, open));
      });
      // The author can type on while the delete waits for its turn. As at the front check, it waits for that input, but
      // not for a save that gets no answer.
      await writing?.whenComposed();
      showsNext(act.target);
      let quiet = await remove();
      while (writing !== undefined && quiet.kind === "refused" && quiet.reason === "incomplete_semantic_intent") {
        await writing.whenIdle();
        await writing.whenComposed();
        quiet = await remove();
      }
      if (quiet.kind === "refused") {
        // A save found a later Revision: the tab catches up, and the author deletes again on the later Revision. The
        // sentence stays in the new editor part, as a sentence of an Undo does.
        if (quiet.reason === "earlier_base") {
          catchUpWaitsRef.current = true;
          showUntilAct(`无法删除${noun}。`);
        } else {
          setSwitchRecovery(quiet.reason === "incomplete_semantic_intent" ? `无法删除${noun}：请先完成当前输入。`
            : quiet.reason === "journal_unavailable" ? `无法删除${noun}：本地编辑需要恢复。` : `无法删除${noun}。`);
        }
      }
    } catch {
      showUntilAct(`无法删除${noun}。`);
    } finally {
      await endStructure(false, open);
    }
  };

  const replaceAll: ProjectEditorHandle["replaceAll"] = async (words, change, began, ended) => {
    // An open IME composition ends first, so its letters are in the text of the press.
    await writing?.whenComposed();
    if (writing === undefined || editorState.kind !== "editor-ready" || opensAgain() || arrivals.now() !== undefined
      || titleShown(authorQueue.snapshot(), currentChapterId) === undefined) return ended(undefined);
    const own = histories.of(currentChapterId).decisions;
    const { entries: before } = authorQueue.snapshot();
    const undone = undosOf(before);
    // A decision before the press goes first, also with no answer, and so does a ⌘Z that gives a suggestion back.
    const decided = new Set(before.filter(isDecision).filter(({ key, phase }) => phase !== "back" && !undone.some(({ of }) => of === key))
      .flatMap(({ act }) => act.cards.map(({ operationId }) => operationId)));
    const suggested = new Set([...undone.flatMap((entry) => changeOf(entry, own)?.cards ?? []).map(({ blockId }) => blockId),
      ...(copies.suggestions(currentChapterId) ?? []).flatMap(({ operations }) => operations.filter(({ resolution, operation_id: id }) =>
        resolution === "pending" && !decided.has(id)).map(({ manuscript_block_id: id }) => id))]);
    const { projection } = writing.snapshot();
    const shown = textWith(editorParagraphs(projection.blocks), projection.authoritative_revision_id, before, currentChapterId, own);
    flushSync(() => {
      if (treeChanges.add({ kind: "replace", target: currentChapterId, ...words, text: change(shown, (id) => suggested.has(id)) }, ended)) began();
      else ended(undefined);
    });
  };
  const replaced: ProjectEditorHandle["replaced"] = async ({ effect, editor_session_state: state }) => {
    if (effect.kind !== "authoritative_applied" || writing === undefined || editorState.kind !== "editor-ready") return;
    const before = writing.snapshot().session;
    // The stored answer of a repeat has no state.
    const session = state != null ? sessionWithState(before, state) : await getEditorSession({ baseUrl, projectId,
      editorSessionId: before.editor_session.editor_session_id, fetchImpl: limitedFetch(fetchImpl, DECISION_SEND_LIMIT_MS, () => {}) }).catch(() => undefined);
    await writing.whenComposed();
    if (session?.base_snapshot.chapter_id !== currentChapterId) {
      await opensLater();
      return;
    }
    const blocksOf = ({ base_snapshot: base }: typeof before) => editorParagraphs(base.materialized_revision.blocks);
    histories.of(currentChapterId).decisions.set(effect.author_action_sequence, { cards: [], text: { before: blocksOf(before), after: blocksOf(session) } });
    flushSync(() => { editorState.texts.installs(session); });
  };
  const notReplaced: ProjectEditorHandle["notReplaced"] = async (end) => {
    const [large, unsaved] = "treeRead" in end ? [chapterNames.get(end.tooLarge ?? "")?.shown, chapterNames.get(end.unsavedIn ?? "")?.shown] : [];
    showUntilAct(end.kind === "historical" ? HISTORICAL_ACKNOWLEDGEMENT_MESSAGE
      : large !== undefined ? `无法替换：《${large}》会超过长度上限。`
      : unsaved !== undefined ? `无法替换：《${unsaved}》还有没保存的文字，先打开那一章。` : "无法替换。");
    await checkText();
  };

  const editorBlocks = selectedChapter.chapter.chapter_id === currentChapterId && pending !== null
    ? editorParagraphs(pending.blocks)
    : editorParagraphs(selectedChapter.chapter.current_revision.blocks);
  const onEditorFailure = (error: unknown) => {
    if (historicalAcknowledgementUnavailable(error)) {
      setSwitchRecovery(HISTORICAL_ACKNOWLEDGEMENT_MESSAGE);
      return;
    }
    if (error instanceof AuthorUndoUnavailableError) {
      showUntilAct(AUTHOR_UNDO_UNAVAILABLE_MESSAGES[error.reason]);
      return;
    }
    if (error instanceof AuthorUndoLaterChapterError) {
      showUntilAct(laterChapterMessage(error.title));
      return;
    }
    if (error instanceof AuthorUndoUnchangedError) {
      if (saveStateRef.current === "needs_attention") return;
      showUntilAct(AUTHOR_UNDO_UNCHANGED_MESSAGE);
      if (error.earlierBase) void checkFrontRef.current();
      return;
    }
    setReadOnly(true);
    setSaveState("needs_attention");
    setEditorFailure(error instanceof Error ? error.message : "Manuscript editor failed");
  };
  onEditorFailureRef.current = onEditorFailure;
  // The sentence of a refused large edit shows until the next edit that the editor takes.
  const onEditLimit = (limit: EditLimit | undefined) => setShownSentence((current) => limit !== undefined
    ? { text: EDIT_LIMIT_MESSAGES[limit], untilAct: false }
    : current !== undefined && EDIT_LIMIT_SENTENCES.includes(current.text) ? undefined : current);
  const openedProposal = (locator: ProposalLocator) => {
    copies.proposalsChanged();
    repeatedReportsRef.current.delete(locator.proposalId);
    openReadsRef.current.clear();
    rememberLocator(locator);
    reportedRef.current += 1;
    const refresh = reportedRef.current;
    setProposalReports((current) => new Map(current).set(locator.proposalId, refresh));
    setProposalRefresh(refresh);
  };
  // Each Run read of the assistant panel reports the Proposals of the Run again. Only a report that this editor part
  // did not take, or a report during or after a failed read of the last refresh, starts a new read of the suggestions (#2072).
  const reportedProposal = (locator: ProposalLocator, state: string) => {
    const report = `${locator.proposalId}:${locator.runId}:${locator.decisionId}@${state}`;
    const reads = [...openReadsRef.current.values()];
    if (takenReportsRef.current.has(report) && !reads.includes("failed")) {
      if (reads.length > 0) repeatedReportsRef.current.set(locator.proposalId, locator);
      return;
    }
    takenReportsRef.current.add(report);
    openedProposal(locator);
  };
  // A click on a search result or on the location of a candidate is a selection of its Chapter with a place (#2092).
  const showPlace = (clicked: JumpPlace) => {
    // The focus of the choice. A waiting selection runs later with the same place and records nothing.
    chooseJump(clicked);
    if (!structureRuns()) switchGenerationRef.current += 1;
    void selectChapter(clicked.chapterId, true, clicked);
  };
  const own: ProjectEditorHandle = {
    selectChapter: (id, contents, toField) => selectChapter(id, contents, undefined, pressOf(id, toField)), takesSelection, showPlace,
    removeChapter: (id) => { remove("chapter", id); }, showsRestored: (id) => { arrives(id, { ofUndo: true }); }, removeVolume: (id) => { remove("volume", id); },
    switchEnds: () => switchEndsRef.current, deleteSteps, replaceAll, replaced, notReplaced, openedProposal, reportedProposal,
    showRecovery: setSwitchRecovery,
    endUndo: (counted) => { if (counted) showUntilAct(AUTHOR_UNDO_UNCHANGED_MESSAGE); else endUntilAct(); },
    saved: async () => {
      if (writing === undefined) return true;
      await writing.whenComposed();
      return await writing.flush() && saveStateRef.current !== "needs_attention";
    },
  };
  useLayoutEffect(() => {
    handle.current = own;
    return () => { if (handle.current === own) handle.current = undefined; };
  });
  // Each applied save moves the authoritative revision of the Editor Session.
  const authoritativeRevision = pending?.authoritative_revision_id ?? selectedChapter.chapter.current_revision.revision_id;
  const settlements = useSyncExternalStore(writing?.subscribe ?? noChanges, () => writing?.snapshot().settlements ?? 0);
  const listOf = useMemo(() => editorState.kind === "editor-ready"
    ? { database: editorState.database, project_scope: editorState.partition.project_scope } : undefined, [editorState]);
  const listWrites = useSyncExternalStore(writing?.subscribe ?? noChanges, () => writing?.snapshot().listWrites);
  // A read-only tab does not know the text of the tab that edits.
  const allSaved = useSyncExternalStore(writing?.subscribe ?? noChanges, () => writing?.snapshot().waitsForOpen === false);
  const textWaits = useSyncExternalStore(writing?.subscribe ?? noChanges, () => writing?.snapshot().textWaits === true);
  const onlyOnPage = useSyncExternalStore(writing?.subscribe ?? noChanges, () => writing?.snapshot().onlyOnPage === true);
  const alert = shownSentence?.text;
  // The state line tells an Author Undo from its start to its end (ADR 0123).
  const undos = undosOf(entries);
  const undoing = useUndoing(histories.presses, arriving?.ofUndo === true ? undos.filter(({ closes }) => !closes) : undos);
  const shownSaveState = undos.length > 0 && saveState === "saved" ? "saving" : saveState;
  const lineState = saveStateWith(arriving, decisionUnanswered && shownSaveState === "saved" ? "saving" : shownSaveState);
  const saveWait = useSaveWait({ saving: lineState === "saving", textWaits, onlyOnPage, revision: authoritativeRevision, settlements });
  useEffect(() => {
    if (writing === undefined) return;
    const prompt = (event: BeforeUnloadEvent) => {
      // A composition is no text yet. The page asks for the texts (`Stage1View`).
      if (!writing.hasIncompleteInput()) return;
      event.preventDefault();
      event.returnValue = "";
    };
    globalThis.addEventListener("beforeunload", prompt);
    return () => { globalThis.removeEventListener("beforeunload", prompt); };
  }, [writing]);
  const selectedChapterId = selectedChapter.chapter.chapter_id;
  /** True while the page can go on to another Chapter. */
  const pageOpens = () => switchRef.current !== undefined || undoOpensRef.current !== undefined;
  /** The editor takes no input, and the page shows the reason. */
  const stopShows = () => saveState === "needs_attention" || !pageOpens() && (resultUnknown || !catchingUp
    && (readOnly || selectedChapterId !== currentChapterId));
  // A message to the assistant targets the Current Chapter, so the author cannot send one during the arrival.
  const sendable = selectedChapterId === currentChapterId && !readOnly && !resultUnknown && arriving === undefined
    && !noChapter && !readOnlyTab;
  // A message has the text and the decisions of after each press of ⌘Z.
  const undoWaits = undos.length > 0 || undoing;
  const canSubmit = sendable && saveState === "saved" && !undoWaits;
  const waitsForSave = sendable && (saveState === "saving" || saveState === "saved" && undoWaits);
  // From the selection, the contents mark the Arriving Chapter as the selected Chapter.
  const partChapterId = arriving?.selected === true ? arriving.chapterId : selectedChapterId;
  // An Arriving Chapter with no copy does not show its text, so the editor part still shows the selected Chapter.
  const shownText = arriving?.blocks() === undefined ? undefined : arriving;
  const shownChapterId = shownText?.chapterId ?? selectedChapterId;
  const title = chapterNames.get(shownChapterId);
  const shownTitle = title?.stored ?? shownText?.title ?? selectedChapter.chapter.title;
  useEffect(() => {
    onStatus({ chapterId: partChapterId, canSubmit, waitsForSave, textSavesSlowly: saveWait.slowText,
      shown: { chapterId: shownChapterId, title: shownTitle },
      revision: { chapterId: selectedChapter.chapter.chapter_id, id: authoritativeRevision } });
  }, [partChapterId, canSubmit, waitsForSave, saveWait.slowText, shownChapterId, shownTitle, selectedChapter.chapter.chapter_id,
    authoritativeRevision, onStatus]);
  const lastPlaceIn = (chapterId: string) => ({
    read: () => lastPlaceOf(state.project.project_scope, chapterId),
    keep: (left: LastPlace) => { keepLastPlace(state.project.project_scope, chapterId, left, chapterNames); } });
  // The saved Chapter text: each applied save moves the Editor Session base, and not the Chapter read (#1944).
  const savedRevision = writing?.snapshot().session.base_snapshot.materialized_revision ?? selectedChapter.chapter.current_revision;
  // An open composition keeps its text.
  const hidden = noChapter && writing?.hasIncompleteInput() !== true;
  return <>
    {hidden ? <NoChapterLine /> : null}
    {/* One element, so that the end of this part removes the title and the text together: the text keeps its place then. */}
    <div className="manuscript-column" hidden={hidden}>
      <div className="manuscript-notice">
        {alert === undefined ? null : (
            <p role="alert">{alert}</p>
          )}
        <TitleFailure chapterId={shownChapterId} acts={titles.acts} />
        {readOnlyTab || readOnlyPart ? <ReadOnlyLine projectId={projectId} /> : null}
      </div>
      <ChapterTitle key={shownChapterId} {...titles} chapterId={shownChapterId}
        title={title ?? storedTitle(shownTitle)} unknown={title === undefined && numbersUnknown} />
      <ParagraphFirstLine.Provider value={paragraphFirstLine}>
        <BlockProposalDisplay
          key={selectedChapter.chapter.chapter_id}
          arriving={arriving && { ...arrivingView(arriving, editorBlocks),
            ...shownText === undefined ? {} : { chapterId: shownText.chapterId, revisionId: copies.get(shownText.chapterId)?.revisionId,
              suggestions: copies.suggestions(shownText.chapterId) },
            // An editor with no paragraph has no place to keep.
            ...shownText?.selected === true ? { lastPlace: shownText.blocks()?.length === 0 ? undefined : lastPlaceIn(shownText.chapterId),
              place: place?.chapterId === shownText.chapterId ? place : undefined } : {} }}
          historyControls={historyControls}
          history={histories.of(selectedChapter.chapter.chapter_id).edits}
          histories={histories}
          scope={state.project.project_scope}
          chapterId={selectedChapter.chapter.chapter_id}
          authoritativeRevisionId={selectedChapter.chapter.chapter_id === currentChapterId
            && pending !== null ? pending.authoritative_revision_id
            : selectedChapter.chapter.current_revision.revision_id}
          focusProposal={proposalFocus}
          onFocusSettled={(found) => {
            // The part below an Arriving Chapter goes away, and it can have the Chapter from before.
            if (focusSettled.current === proposalFocus || arrivals.now() !== undefined) return;
            focusSettled.current = proposalFocus;
            if (!found && !jumpEnded(proposalFocus)) showUntilAct("候选位置已变化，请检查本次结果。");
          }}
          focusPlace={place?.chapterId === selectedChapter.chapter.chapter_id ? place : undefined}
          onPlaceShown={(shown) => { setPlace((current) => current === shown ? undefined : current); }}
          locators={proposalLocators}
          requestRecord={requestRecord}
          refreshKey={proposalRefresh}
          reportedAt={proposalReports}
          onSuggestionReads={(part, state) => {
            if (state === "answered") openReadsRef.current.delete(part);
            else openReadsRef.current.set(part, state);
            if (openReadsRef.current.size === 0) repeatedReportsRef.current.clear();
            else if (state === "failed") for (const locator of [...repeatedReportsRef.current.values()]) openedProposal(locator);
          }}
          safeToProject={(state.editor.kind !== "editor-ready" && pending === null)
            || selectedChapter.chapter.chapter_id !== currentChapterId
            || saveState === "saved"
            || (pending !== null
              && pending.body === savedRevision.body
              && JSON.stringify(pending.blocks) === JSON.stringify(savedRevision.blocks))}
          sentenceStore={decisionSentenceStore}
          suggestions={copies.suggestions(selectedChapter.chapter.chapter_id)}
          onSuggestionsRead={(read) => { copies.keepSuggestions(selectedChapter.chapter.chapter_id, read); }}
          onSuggestionsDrop={copies.dropSuggestions}
          onNotSent={(chapterId) => { if (hasChapter(shownTree, chapterId)) decisionNotSent(); }}
          onSuggestionsChange={() => {
            copies.proposalsChanged();
          }}
          shownWork={shownWork}
          decisions={authorQueue}
          onDecisionPress={(ofChapter, decision) => { actBegins({ ofChapter, decision }); }}
          installs={async (accepted, removed) => {
            const session = await acceptedSession(state, accepted);
            // An open IME composition keeps its text and its place, so the new text of the Chapter waits for its end.
            await writing?.whenComposed();
            if (partChapterRef.current !== selectedChapter.chapter.chapter_id) return true;
            if (session === undefined || editorState.kind !== "editor-ready" || !editsProject(projectId)) return false;
            const caret = removalCaret(removed);
            flushSync(() => {
              editorState.texts.installs(session);
              setAcceptedRevision(session.base_snapshot.authoritative_head_revision_id);
            });
            if (caret !== undefined) historyControls.current?.showCaret?.(caret);
            return true;
          }}
          onAccepted={async (settled, removed, limit) => {
            const read = stoppedFetch(fetchImpl, limit);
            const next = await (settled ? reopenControlledProject({ baseUrl, fetchImpl: read, cryptoImpl, opened })
              : openControlledProject({ baseUrl, projectId, fetchImpl: read, cryptoImpl }));
            limit.throwIfAborted();
            await writing?.whenComposed();
            // A switch of the Chapter ended before this open, so its Chapter stays.
            const still = () => partChapterRef.current === selectedChapter.chapter.chapter_id;
            // The next act of the queue finds the new part. An editor that stopped takes no input again, so a new one starts.
            if (still()) await shows(next, { still, anew: saveStateRef.current === "needs_attention", caret: caretHere(removalCaret(removed) ?? historyControls.current?.caret?.()) });
          }}
          pageLeft={() => partChapterRef.current !== selectedChapter.chapter.chapter_id}
          checkText={checkText}
          // The Undo of a new Chapter, or of the removal of a Chapter, opens another Chapter. The new editor shows before the
          // flag ends, so no key reaches the earlier one after it.
          onUndoOpens={async (chapterId, pressed) => {
            // No key and no selection reaches this editor from the answer to the end of the open.
            const own = undoOpensRef.current = {};
            const resumes = !readOnlyRef.current;
            let goesAgain = false;
            flushSync(() => { setReadOnly(true); });
            try {
              const next = await (chapterId !== null ? reopen(chapterId) : openControlledProject({ baseUrl,
                projectId: state.project.project.project_id, fetchImpl, cryptoImpl }));
              // One lost answer does not take the letters off the page, so the open goes again.
              if (openStopped(next) && chapterId !== null && arrivals.now()?.hasInput() === true) {
                serverChapterRef.current = chapterId;
                movedRef.current = goesAgain = true;
                return;
              }
              if (arrivals.now() === undefined && placeRef.current === undefined) chapterAfterWait(pressed);
              await shows(next);
            } finally {
              // A new editor part ended this one. When this part stays, it goes on with its base.
              if (undoOpensRef.current === own) {
                undoOpensRef.current = undefined;
                if (goesAgain) void openFailed(false);
                else {
                  if (resumes) setReadOnly(false);
                  runWaiting();
                }
              }
            }
          }}
          onUndoPress={() => { actBegins(); }}
          onUndoShows={(chapterId) => {
            // A click after the press is the later choice. Each press ends the place of an earlier click.
            const shown = arrivals.now();
            if (copies.get(chapterId) === undefined && createIn(treeChanges, chapterId) === undefined || placeRef.current !== undefined
              || (shown === undefined ? chapterId === currentChapterId && !noChapter : shown.left !== chapterId)) return;
            chooseChapter(document.activeElement);
            arrives(chapterId, { ofUndo: true });
          }}
          onUndoGone={(opened) => { showsNext(arrivals.now()?.chapterId ?? currentChapterId, opened); }}
          onUndoTree={onUndoTree} onUndoMoved={onUndoMoved}
          opens={() => pageOpens() || structureInFlightRef.current || catchUpRef.current !== undefined}
          editorStopped={() => !authorQueue.snapshot().entries.some(isDecision)
            && (stopShows() || staysRef.current)}
          blocks={editorBlocks}
          initialSelection={caret.selection}
          keptCaret={caret.kept}
          lastPlace={lastPlaceIn(selectedChapterId)}
          referenceSource={{
            scope: state.project.project_scope,
            chapterId: selectedChapter.chapter.chapter_id,
            revisionId: selectedChapter.chapter.chapter_id === currentChapterId && pending !== null
              ? pending.authoritative_revision_id : selectedChapter.chapter.current_revision.revision_id,
            saved: selectedChapter.chapter.chapter_id !== currentChapterId || pending === null
              || saveState === "saved",
            tree: shownTree,
          }}
          editable={!readOnly && !resultUnknown && !catchingUp && !leaving}
          // The display of each shown Chapter records the fact "no open suggestion", also of a read-only view (#1934).
          startSuggestionRead={() => copies.suggestionRead(selectedChapter.chapter.chapter_id)}
          persistWorkspace={
            state.editor.kind === "editor-ready"
              && selectedChapter.chapter.chapter_id === currentChapterId
              ? state.editor
              : undefined
          }
          writing={selectedChapter.chapter.chapter_id === currentChapterId ? writing : undefined}
          baseUrl={baseUrl}
          fetchImpl={fetchImpl}
          cryptoImpl={cryptoImpl}
          onFailure={onEditorFailure}
          onEditLimit={onEditLimit}
        />
      </ParagraphFirstLine.Provider>
      <div className="editor-status">
      <ManuscriptStatisticsPanel
        projectId={state.project.project.project_id}
        baseUrl={baseUrl}
        fetchImpl={fetchImpl}
        currentChapterId={currentChapterId}
        saveState={writingSaveState}
        acceptedRevision={`${acceptedRevision}:${textChanges}`}
        treeRevision={treeOpen?.open === state ? tree?.tree_revision : undefined}
        openTree={treeOpen?.open === state && treeOpen.first}
        open={state}
        reads={state.reads}
        countAtStart={countAtStart}
      />
      <small
        data-save-state={saveStateWith(arriving, shownSaveState)}
        data-editor-failure={arriving?.failure() ?? editorFailure ?? (activityStopped ? ACTIVITY_STOPPED_MESSAGE : "")}
        data-unsettled-intent-count={pending?.unsettled_intent_count ?? ""}
        data-authoritative-revision-id={authoritativeRevision}
        data-author-undo-frontier={pending?.author_undo_frontier_sequence ?? ""}
        data-arrival-no-open-suggestion={shownText === undefined ? "" : String(shownText.accepts())}
      >
        <SaveStateText state={lineState} wait={saveWait}
          opening={arriving?.selected === true && !arriving.accepts()}
          undoing={undoing} sendNow={sendNow} allSaved={allSaved} listWrites={listWrites ?? 0} />
      </small>
      <ProjectActivityStatus
        workspace={
          state.editor.kind === "editor-ready"
            && selectedChapter.chapter.chapter_id === currentChapterId
            ? state.editor
            : undefined
        }
        baseUrl={baseUrl}
        fetchImpl={fetchImpl}
        revisionKey={pending?.authoritative_revision_id ?? ""}
        onEvents={(events) => {
          copies.activity(events, selectedChapter.chapter.chapter_id);
          onProjectActivity(events);
        }}
        place={activityStore}
        stopped={activityStopped}
        onUnavailable={(code) => {
          setReadOnly(true);
          setActivityStopped(true);
          if (code === "resource_unavailable") {
            void confirmProjectDeleted({ baseUrl, fetchImpl, scope: state.project.project_scope }).catch(() => {});
          }
        }}
      />
      </div>
    </div>
    {listOf !== undefined ? <LocalRecoveryPanel
      workspace={listOf}
      listWrites={listWrites}
      unread={editorState.kind === "editor-ready" && editorState.texts.unread}
    /> : readOnlyPart ? null : <StoredRecoveryPanel scope={state.project.project_scope} />}
  </>;
}

const NoChapterLine = () => <p className="no-chapter-line">还没有章。请在左侧上方的 ＋ 菜单中先创建卷，再创建章。</p>;

const PROJECT_ACTIONS_WIDTH = 172;

/** The title of a Project of the home page and its menu: 重命名, 归档, and, with `onDelete`, 删除. */
function RenameProjectForm({ change, projectId, onDelete }: {
  change: ProjectChange;
  projectId: string;
  /** With this, the menu also has 删除, which runs this with the menu control. */
  onDelete?: (opener: HTMLElement | null) => void;
}) {
  const rename = useProjectRename(change, projectId);
  const [menu, setMenu] = useState<MenuOpening>();
  const control = useRef<HTMLButtonElement>(null);
  const { failure } = change;
  const busy = change.revision === undefined || change.waits;
  return (
    <div data-project-id={projectId} onContextMenu={(event) => {
      event.preventDefault(); setMenu({ x: event.clientX, y: event.clientY, flip: event.clientY });
    }}>
      {rename.form}
      <SymbolButton ref={control} data-project-menu="" name="项目菜单" aria-haspopup="menu"
        aria-expanded={menu !== undefined} onClick={() => setMenu(menu === undefined ? "control" : undefined)}>
        <MoreSymbol />
      </SymbolButton>
      {menu === undefined ? null : <Menu label="项目菜单" marker="data-project-actions" control={control}
        onClose={() => setMenu(undefined)}
        place={() => ({ ...placeOf(menu, control.current), width: PROJECT_ACTIONS_WIDTH, edge: "left", side: "below" })}
        atPointer={menu !== "control"}
        groups={[{ rows: [
          { key: "rename", label: "重命名", disabled: busy, opensField: true, data: { "data-begin-rename-project": "" },
            onChoose: rename.begin },
          { key: "archive", label: "归档", disabled: busy, data: { "data-archive-project": "" },
            onChoose: () => change.archive() },
        ] }]}
        deletes={onDelete === undefined ? undefined : { key: "delete", label: "删除", disabled: busy,
          data: { "data-delete-project": "" }, onChoose: () => onDelete(control.current) }} />}
      {failure === undefined ? null : <p data-rename-error>{failure.sentence}</p>}
    </div>
  );
}

function EmptyProjectReadyView({
  project,
  name,
  tree: openedTree,
  treeSequence,
  texts,
  baseUrl,
  fetchImpl,
  cryptoImpl,
  onApplied,
  open,
  presses,
  acts,
  authorQueue,
  arrivals,
  waitingStore,
  openField,
  columns,
  sendNow,
  settingsControl,
  paragraphFirstLine,
  searchTimers,
}: {
  paragraphFirstLine: FirstLine;
  presses: UndoPresses;
  acts: ChapterHistories["acts"];
  authorQueue: AuthorQueue;
  arrivals: Arrivals;
  waitingStore: { current: WaitingSelection | undefined };
  openField: ChapterTitles["openField"];
  columns: WorkspaceColumns;
  sendNow: () => void;
  settingsControl: SettingsControl;
  searchTimers: PageTimers | undefined;
  project: GetProjectResponse;
  /** The title and the revision of the Project, with a waiting rename over them. */
  name: ProjectChange;
  tree: GetManuscriptTreeResponse;
  treeSequence: number;
  texts: UnsavedTexts | undefined;
  baseUrl: string;
  fetchImpl: typeof fetch;
  cryptoImpl: Crypto;
  /** Opens the Project again after an applied command, and shows it. */
  onApplied: () => Promise<void>;
  /** The open of the Project after an Author Undo. */
  open: ProjectOpen;
}) {
  const readOnly = useReadOnlyTab();
  // No Chapter shows the unsaved texts, so they go into the list. The ones of a new Chapter stay on the page.
  const [textsView, setTextsView] = useState(texts?.snapshot());
  useLayoutEffect(() => texts?.adopt(undefined, { onEarlierBase: () => {},
    onChange: () => { setTextsView(texts.snapshot()); } }), [texts]);
  const arriving = arrivals.shown;
  const [plusSlot, setPlusSlot] = useState<HTMLElement | null>(null);
  // A Project with no Chapter has no match, and the search says so.
  const search = useManuscriptSearch({ projectId: project.project.project_id, baseUrl, fetchImpl, columns,
    chapterTitles: new Map(), currentChapterId: undefined, saved: {}, timers: searchTimers });
  const [addressNotice, setAddressNotice] = useState<string>();
  // Each open of the Project gives the tree of this view. The open after a command also gives the Author Undo Frontier,
  // and it can end this view, so the next command goes after it.
  const steps: QueueView["steps"] = async (act, go) => {
    const end = await go();
    if (end.kind === "applied") await onApplied();
    else if (act.kind === "delete" || act.kind === "restore") undo.tell(notApplied(act.kind === "delete" ? "删除" : "恢复", act.item, end));
  };
  const ownChanges = useTreeChanges(authorQueue, { steps,
    applied: (entry, end) => { acts.addCommand(entry, end, leavesEmptyProject(entry.act)); } }, openedTree);
  const remove = (item: TreeItem, target: string) => { changes.add({ kind: "delete", item, target }, () => {}); };
  useLayoutEffect(() => { ownChanges.take(treeSequence, openedTree); }, [openedTree]);
  const undo = useEmptyProjectUndo({ projectId: project.project.project_id, opened: openedTree, changes: ownChanges,
    acts, open, presses, covered: arriving !== undefined, authorQueue, baseUrl, fetchImpl, cryptoImpl });
  const { changes } = undo;
  const { tree } = changes;
  const memory = useTreeItemMemory(changes.shown);
  const titles: ChapterTitles = { acts: { changes, memory, onUpdated: () => {} }, openField,
    focusText: () => { arriving?.controls.current?.focus?.(); } };
  const newTitle = arriving && (chapterTitles(changes.shown).get(arriving.chapterId) ?? storedTitle(arriving.title));
  useTabTitle(workspaceTabTitle(name.title, newTitle?.shown));
  const saveState = saveStateWith(arriving, textsView?.saveState ?? "saved");
  const saveWait = useSaveWait({ saving: saveState === "saving", textWaits: textsView?.textWaits === true,
    onlyOnPage: textsView?.onlyOnPage === true, revision: "", settlements: textsView?.ends ?? 0 });
  const failure = undo.sentence ?? addressNotice;
  // A Project with no Chapter has no Chapter to open from the address.
  const holdAddressConversation = useAddressChapter({ tree, currentChapterId: undefined, opensChapters: false,
    open: async () => false, onNotFound: () => setAddressNotice(ADDRESS_CHAPTER_NOT_FOUND_SENTENCE) });
  return (
    <WritingWorkspace
      columns={columns}
      holdAddressConversation={holdAddressConversation}
      onConversationOpener={settingsControl.takeConversationOpener}
      assistant={{
        scope: project.project_scope,
        canSubmit: false,
        baseUrl, fetchImpl, cryptoImpl, openMemoryEntry: settingsControl.openEntry,
      }}
      tree={(
        <>
          <TreeTop plusSlot={setPlusSlot}
            title={<ProjectTitle change={name} projectId={project.project.project_id} baseUrl={baseUrl}
              fetchImpl={fetchImpl} leave={settingsControl.leave} />}
            search={search} />
          {failure === undefined ? null : <TreeSentence role="alert">{failure}</TreeSentence>}
          <ManuscriptTree
            plusSlot={plusSlot}
            projectId={project.project.project_id}
            tree={changes.shown}
            changes={changes}
            memory={memory}
            empty
            selectedChapterId={arriving?.chapterId}
            titleChapterId={arriving?.chapterId}
            arriving={arriving}
            onSelectChapter={(chapterId, toField = false) => {
              const act = arriving?.chapterId === chapterId ? undefined : createIn(changes, chapterId);
              const press = act && pressNewChapter(act, toField);
              // With letters in the one that shows, the workspace shows it later, as each other selection.
              const waits = press !== undefined && arriving?.hasInput() === true;
              waitingStore.current = waits ? { chapterId, contents: true, press } : undefined;
              if (press !== undefined && !waits) arrivals.show(press);
            }}
            focusText={titles.focusText}
            onVolumeUpdated={() => {}}
            onRemoveChapter={(target) => { remove("chapter", target); }}
            onRemoveVolume={(target) => { remove("volume", target); }}
          />
          <div className="tree-footer">
            <ProjectSettingsLink projectId={project.project.project_id} onOpen={settingsControl.open} />
          </div>
        </>
      )}
      more={<ManuscriptMore controls={arriving?.controls ?? undo.controls} />}
      editor={<>
        {readOnly || arriving !== undefined ? <div className="manuscript-notice">
          {arriving === undefined ? null : <TitleFailure chapterId={arriving.chapterId} acts={titles.acts} />}
          {readOnly ? <ReadOnlyLine projectId={project.project.project_id} /> : null}
        </div> : null}
        {arriving === undefined || newTitle === undefined ? <NoChapterLine /> : <>
          <ChapterTitle key={arriving.chapterId} {...titles} chapterId={arriving.chapterId} title={newTitle} />
          <ParagraphFirstLine.Provider value={paragraphFirstLine}>
            <ArrivingEditor key={arriving.chapterId} arriving={arrivingView(arriving)} presses={presses}
              onFailure={() => { undo.tell(AUTHOR_UNDO_UNCHANGED_MESSAGE); }}
              onEditLimit={(limit) => { undo.tell(limit === undefined ? undefined : EDIT_LIMIT_MESSAGES[limit]); }} />
          </ParagraphFirstLine.Provider>
          <div className="editor-status">
            <small data-save-state={saveState} data-editor-failure={arriving.failure() ?? ""}>
              <SaveStateText state={saveState} wait={saveWait} opening={false}
                undoing={undo.undoing} sendNow={sendNow} allSaved={textsView?.waitsForOpen === false}
                listWrites={textsView?.listWrites ?? 0} />
            </small>
          </div>
        </>}
        {readOnly ? null : <StoredRecoveryPanel scope={project.project_scope} listWrites={textsView?.listWrites ?? 0} unread={texts?.unread} />}
      </>}
    />
  );
}

/** The start of the first paragraph of a Chapter, as a ProseMirror position. */
const CHAPTER_START: EditorSelection = { anchor: 1, head: 1 };

type CreateCall = Pick<Parameters<typeof createProject>[0], "idempotencyKey" | "request">;

const newProjectCall = (title: string, cryptoImpl: Crypto): CreateCall => ({
  idempotencyKey: uuidV7(cryptoImpl),
  request: {
    command_schema: RELEASE_1_OPERATIONS.createProject.requestSchema,
    prospective_project_id: uuidV7(cryptoImpl),
    create_project_input: {
      title,
      first_chapter: { volume_title: "第一卷", chapter_title: "第1章" },
      client_contract_revision:
        RELEASE_1_PROTOCOL_PROFILE.release_identity.web_client_contract_revision,
      security_policy_revision: SECURITY_POLICY_REVISION,
      correlation_id: uuidV7(cryptoImpl),
    },
  },
});

/** A create that opened no Project: its sentence, and the call that a repeat for the same title sends. */
interface FailedCreate { sentence: HomeSentence; repeats?: CreateCall }

/**
 * Creates the Project of `call` and opens it. The Server gives a repeat with the same key the first answer, so a create that
 * can have its Project makes no second one. After a refusal, a repeat is a new call.
 */
async function createNewProject(call: CreateCall, props: Omit<Stage1ViewProps, "state">):
  Promise<{ opened: ControlledProjectState } | FailedCreate> {
  try {
    const created = await withOneRetry(() => createProject({
      baseUrl: props.baseUrl, fetchImpl: openFetch(props.fetchImpl), ...call }));
    const opened = await openControlledProject({
      baseUrl: props.baseUrl,
      projectId: created.project_scope.project_id,
      fetchImpl: props.fetchImpl,
      cryptoImpl: props.cryptoImpl,
    });
    return "project" in opened ? { opened } : { sentence: CREATE_UNCONFIRMED_SENTENCE, repeats: call };
  } catch (error) {
    if (historicalAcknowledgementUnavailable(error)) return { sentence: HISTORICAL_ACKNOWLEDGEMENT_MESSAGE, repeats: call };
    if (refusedByStoryOS(error)) return { sentence: NOT_SENT_SENTENCE };
    return { sentence: CREATE_UNCONFIRMED_SENTENCE, repeats: call };
  }
}

/** One row of the archived section: the title, which does not open the Project, and its restore control (ADR 0120). */
function ArchivedProjectRow({ item, change, onDelete }: {
  item: ProjectListItem;
  change: ProjectChange;
  onDelete: (opener: HTMLElement) => void;
}) {
  return (
    <li className="project-row" aria-busy={change.waits || undefined}>
      <span data-archived-project-id={item.project_scope.project_id}>{change.title}</span>
      <button type="button" data-restore-project disabled={change.waits} onClick={change.restore}>恢复</button>
      <button type="button" data-delete-project disabled={change.waits}
        onClick={(event) => onDelete(event.currentTarget)}>删除</button>
      {change.failure === undefined ? null : <p data-rename-error>{change.failure.sentence}</p>}
    </li>
  );
}

/** The sentence below the create form of the home page while a Project opens (ADR 0123), and after a create that failed. */
type HomeSentence = "正在打开项目…" | "正在创建项目…" | typeof CREATE_UNCONFIRMED_SENTENCE
  | typeof HISTORICAL_ACKNOWLEDGEMENT_MESSAGE | typeof NOT_SENT_SENTENCE;

function ProtectedReadyView({
  baseUrl, fetchImpl, cryptoImpl, setCurrent, onCreated,
}: Omit<Stage1ViewProps, "state"> & {
  setCurrent: (state: ControlledProjectState) => void;
  onCreated: (state: ControlledProjectState) => void;
}) {
  const [library, setLibrary] = useState<ProjectListItem[] | null>(null);
  // The home page opens or creates one Project at a time, because each open adds one history entry (#1992).
  const waiting = useRef(false);
  const [opens, setOpens] = useState(false);
  // The sentence of the open or the create shows from the click until its end (ADR 0123). The one of a failed create stays
  // until the next click.
  const [sentence, setSentence] = useState<HomeSentence>();
  const openOne = async (shown: HomeSentence, open: () => Promise<HomeSentence | undefined>) => {
    if (waiting.current) return;
    waiting.current = true;
    setOpens(true);
    setSentence(shown);
    let after: HomeSentence | undefined;
    try {
      after = await open();
    } finally {
      waiting.current = false;
      setOpens(false);
      setSentence(after);
    }
  };
  const titleField = useRef<HTMLInputElement>(null);
  /** The call that a repeat of the last failed create sends. */
  const failedCall = useRef<CreateCall>(undefined);
  const create = (title: string) => openOne("正在创建项目…", async () => {
    const failed = failedCall.current;
    const result = await createNewProject(failed?.request.create_project_input.title === title ? failed
      : newProjectCall(title, cryptoImpl), { baseUrl, fetchImpl, cryptoImpl });
    if ("opened" in result) {
      onCreated(result.opened);
      return undefined;
    }
    failedCall.current = result.repeats;
    // The Server can have the Project, and then the list shows it.
    refreshLibrary();
    // The disabled button of the press can have the focus.
    if (focusIsFree() || titleField.current?.form?.contains(document.activeElement)) titleField.current?.focus();
    return result.sentence;
  });
  // Two list reads can answer in the other order. The page shows an answer only when its read started after the read
  // of the shown list, so an older answer does not show an archived Project in the list again.
  const lastRead = useRef(0);
  const shownRead = useRef(0);
  const readLibrary = (failed: () => void, sweep = false) => {
    const read = ++lastRead.current;
    void listProjects({ baseUrl, fetchImpl })
      .then((response) => {
        // The first list read of the page also removes the copies of the Projects that another browser deleted.
        if (sweep) void sweepProjectCopies(response, () => listProjects({ baseUrl, fetchImpl })).catch(() => {});
        if (read < shownRead.current) return;
        shownRead.current = read;
        setLibrary(response.projects);
      })
      .catch(failed);
  };
  useEffect(() => {
    readLibrary(() => { setLibrary([]); }, true);
  }, [baseUrl, fetchImpl]);
  const [deleting, setDeleting] = useState<ProjectListItem>();
  // The control of the row whose delete question shows. The focus goes back to it.
  const deleteOpener = useRef<HTMLElement | null>(null);
  const askDelete = (item: ProjectListItem) => (opener: HTMLElement | null) => {
    deleteOpener.current = opener;
    setDeleting(item);
  };
  const refreshLibrary = () => { readLibrary(() => {}); };
  // The read that the queue of the Project commands asks for after a conflict or an unknown result: a list read that
  // starts now. The page shows its list, and the queue takes the Project of the list (#2395).
  const readListedProject = async (projectId: string): Promise<ProjectTarget> => {
    const read = ++lastRead.current;
    const response = await listProjects({ baseUrl, fetchImpl });
    if (read >= shownRead.current) {
      shownRead.current = read;
      setLibrary(response.projects);
    }
    const item = response.projects.find((each) => each.project_scope.project_id === projectId);
    if (item === undefined) throw new Error("The Project is not in the list.");
    return { projectId, title: item.title, revision: item.revision, archived: item.archived };
  };
  // An applied answer goes into the shown list when its revision is higher than the revision of the row. A list read
  // follows it, and each list read that started before it shows nothing. A no-effect answer has nothing for the list,
  // which has the title and the revision of one read.
  const changes = useProjectChanges({ baseUrl, fetchImpl, cryptoImpl, read: readListedProject, onAnswer: (answer) => {
    if (answer.kind === "authoritative_applied") {
      shownRead.current = lastRead.current + 1;
      const { title, revision, archived } = answer;
      setLibrary((now) => now?.map((item) => item.project_scope.project_id !== answer.projectId
        || BigInt(item.revision) >= BigInt(revision) ? item
        : { ...item, title, revision, ...(archived === undefined ? {} : { archived }) }) ?? now);
    }
    // After a conflict, the queue reads the list itself (#2395).
    if (answer.kind === "authoritative_applied" || (answer.command !== "rename" && answer.kind !== "conflicted")) {
      refreshLibrary();
    }
  } });
  const shown = library?.map((item) => ({ item, change: changes.of({ projectId: item.project_scope.project_id,
    title: item.title, revision: item.revision, archived: item.archived }) }));
  const listed = shown?.filter(({ change }) => !change.archived) ?? [];
  const archived = shown?.filter(({ change }) => change.archived) ?? [];
  // The archived section keeps its open state when it goes and comes back, as for a failed restore of its only row.
  const [archivedOpen, setArchivedOpen] = useState(false);
  const keepOpenState = useCallback((section: HTMLDetailsElement | null) => {
    if (section === null) return undefined;
    return () => { setArchivedOpen(section.open); };
  }, []);
  return (
    <section className="home-page">
      <h1>StoryOS</h1>
      {listed.length > 0 ? (
        <ul className="project-list">
          {listed.map(({ item, change }) => (
            <li key={item.project_scope.project_id} className="project-row" aria-busy={change.waits || undefined}>
              <button
                type="button"
                data-project-id={item.project_scope.project_id}
                data-open={item.open.kind}
                data-revision={item.revision}
                disabled={opens}
                onClick={() => {
                  // During the wait, an open could read the state from before the answer.
                  if (change.waits) return;
                  void openOne("正在打开项目…", async () => {
                    setCurrent(await openControlledProject({
                      baseUrl,
                      projectId: item.project_scope.project_id,
                      fetchImpl,
                      cryptoImpl,
                    }));
                    return undefined;
                  });
                }}
              >
                {change.title}
              </button>
              <RenameProjectForm change={change} projectId={item.project_scope.project_id}
                onDelete={askDelete(item)} />
            </li>
          ))}
        </ul>
      ) : null}
      {archived.length > 0 ? (
        <details className="archived-projects" open={archivedOpen} ref={keepOpenState}>
          <summary>已归档（{archived.length}）</summary>
          <ul className="project-list">
            {archived.map(({ item, change }) => (
              <ArchivedProjectRow key={item.project_scope.project_id} item={item} change={change}
                onDelete={askDelete(item)} />
            ))}
          </ul>
        </details>
      ) : null}
      {deleting === undefined ? null : <ProjectDeleteDialog item={deleting} opener={deleteOpener} baseUrl={baseUrl}
        fetchImpl={fetchImpl} cryptoImpl={cryptoImpl} onClose={() => { setDeleting(undefined); }}
        onSettled={() => { setDeleting(undefined); refreshLibrary(); }} />}
      <form
        className="project-create"
        onSubmit={(event) => {
          event.preventDefault();
          const title = String(new FormData(event.currentTarget).get("title") ?? "").trim();
          if (!title) return;
          void create(title);
        }}
      >
        <label>
          项目标题
          <input ref={titleField} name="title" required maxLength={1024} />
        </label>
        <button type="submit" disabled={opens}>创建项目</button>
      </form>
      {sentence === undefined ? null : <p role="status" data-home-opening="">{sentence}</p>}
    </section>
  );
}

/** The base snapshot of the Editor Session of a state. */
function baseOf(state: ControlledProjectState) {
  return state.kind === "project-ready" && state.editor.kind === "editor-ready"
    ? state.editor.session.base_snapshot.snapshot_id : undefined;
}

function Stage1View({
  state, baseUrl, fetchImpl, cryptoImpl, writingTimers, searchTimers, setBootState, settingsShown = false,
}: Stage1ViewProps & { setBootState: (kind: string) => void }) {
  const [current, setCurrent] = useState(state);
  // The one owner of the title, the revision, and the default first line of the open Project (project-fields.ts).
  const fields = useProjectFields({ baseUrl, fetchImpl, opened: state });
  const openScope = current.kind === "project-ready" || current.kind === "empty-project-ready"
    ? current.project.project_scope : undefined;
  const take = (next: ControlledProjectState) => {
    // An open can end after its page: the texts are then the ones of a later page.
    if (!open.current) return;
    // A page that shows no Project lets another tab edit it.
    if (!("project" in next) && openScope !== undefined) void leaveProject(openScope.project_id);
    fields.take(next);
    if (next.kind === "empty-project-ready" && waitingStore.current?.press === undefined) waitingStore.current = undefined;
    setCurrent(next);
  };
  // They stay while the Project opens its first Chapter again, or loses its last one.
  const columns = useWorkspaceColumns(openScope?.project_id);
  const { edits, view: projectEdit } = useProjectEdit({ current, endUndos: () => { histories.presses.end(); authorQueue.dropUndos(); },
    show: (next) => { void shows(next, { anew: true }); }, rests: () => arrivalRests(),
    open: (projectId) => openControlledProject({ baseUrl, projectId, fetchImpl, cryptoImpl }) });
  // The rename and the change of the default first line of the open Project wait for each other, and stay through each
  // change of the view during their wait. The owner takes each answer that is not a conflict, and the read
  // that the queue asks for after a conflict or an unknown result.
  const renames = useProjectChanges({ baseUrl, fetchImpl, cryptoImpl, current: (projectId) => {
    const now = fields.now();
    return now?.projectId === projectId ? now : undefined;
  }, read: fields.readNow, onAnswer: (answer) => {
    const now = fields.now();
    if (answer.kind === "conflicted" || now?.projectId !== answer.projectId) return;
    fields.answered({ projectId: answer.projectId, title: answer.title, revision: answer.revision,
      firstLine: answer.firstLine ?? now.firstLine });
  } });
  const openFields = fieldsOf(current);
  const shownFields = fields.shown !== undefined && fields.shown.projectId === openFields?.projectId ? fields.shown
    : openFields;
  const change = shownFields === undefined ? undefined : renames.of(shownFields);
  // The tree shows the failure of a rename, and the section 正文 the failure of a change of the default first line.
  // A change of the default first line that waits does not stop a rename: the rename goes after it.
  const name = change === undefined ? undefined : { ...change,
    waits: change.waitsFor.some((command) => command !== "first_line") };
  const firstLine: FirstLineSetting = { shown: change?.firstLine ?? "indented",
    waits: change?.waitsFor.includes("first_line") ?? false,
    failure: change?.firstLineFailure?.sentence,
    choose: (value) => { change?.chooseFirstLine(value); } };
  const [editorGeneration, setEditorGeneration] = useState(0);
  const proposalLocatorStore = useRef(new Map<string, ProposalLocator[]>());
  const textsRef = useRef<UnsavedTexts>(undefined);
  const [authorQueue] = useState(() => createAuthorQueue({
    press: () => textsRef.current?.press(0, true),
    session: () => textsRef.current?.snapshot().session?.editor_session.editor_session_id ?? "",
    started: lastTreeRead,
    read: (projectId) => startTreeRead({ baseUrl, projectId,
      fetchImpl: limitedFetch(fetchImpl, DECISION_SEND_LIMIT_MS, () => {}) }),
    send: (request, key, limitMs) => sendTreeCommand({ baseUrl, fetchImpl, cryptoImpl }, request, key, limitMs),
    newKey: () => uuidV7(cryptoImpl),
  }));
  const [histories] = useState((): ChapterHistories => createChapterHistories(() => authorQueue.snapshot()));
  const caretStore = useRef<ChapterCaret>(undefined);
  const waitingStore = useRef<WaitingSelection>(undefined);
  const openField = useRef<OpenTitleField>(undefined);
  const [sendNow] = useState(() => () => { void textsRef.current?.flush(); });
  const [openPauses] = useState(() => createRetryPauses(writingTimers));
  const texts = current.kind === "empty-project-ready" ? current.texts
    : current.kind === "project-ready" && current.editor.kind === "editor-ready" ? current.editor.texts : undefined;
  textsRef.current = texts;
  const part = current.kind !== "project-ready" ? current.kind
    : `${editorGeneration}:${current.project.project.open.kind === "current_chapter" ? openChapterOf(current) : current.project.project.project_id}:${
      current.editor.kind === "editor-ready" ? baseOf(current) : current.editor.kind}`;
  const arrivals = useArrivals({ queue: authorQueue, texts, histories, edits, part,
    openChapterId: current.kind === "project-ready" ? openChapterOf(current) : undefined });
  const arrivalRests = async () => {
    const shown = arrivals.now();
    if (shown?.composing() === true) await compositionEnded(shown);
    await titleComposed(openField.current);
  };
  const shows: ShowProject = async (next, { anew = false, still, caret } = {}) => {
    if (arrivals.now()?.composing() === true || openField.current?.composing === true) {
      await arrivalRests();
      if (still?.() === false) return false;
    }
    const shown = arrivals.now();
    const own = shown?.controls.current?.caret?.();
    let given = caret;
    // A selected Chapter with no focus in its text opens at the last place.
    if (shown !== undefined && own !== undefined && (own.focused || !shown.selected)) {
      // The next editor takes the focus only from no field (`showsJump`).
      const kept = shown.keptCaret.current = { ...own, focused: true };
      if (next.kind === "project-ready" && openChapterOf(next) === shown.chapterId) {
        given = { chapterId: shown.chapterId, kept };
        openPauses.restart();
      }
    }
    if (given !== undefined) caretStore.current = given;
    flushSync(() => {
      take(next);
      if (anew) setEditorGeneration((value) => value + 1);
    });
    // An open that keeps the editor part, or fails, leaves no caret for a later one.
    if (given !== undefined && caretStore.current === given) caretStore.current = undefined;
    if (shown !== undefined) shown.keptCaret.current = undefined;
    return true;
  };
  const open = useRef(true);
  const opensWithLetters: ProjectReadyViewProps["opensWithLetters"] = async (opens) => {
    let next = await opens();
    while (openStopped(next) && open.current && arrivals.now()?.hasInput() === true) {
      await openPauses.wait();
      next = await opens();
    }
    return next;
  };
  useEffect(() => () => {
    open.current = false;
    openPauses.close();
  }, []);
  // Another tab or browser deleted the open Project (ADR 0120): the tab shows only that, and it removes its copies.
  const [deleted, setDeleted] = useState(false);
  useEffect(() => {
    if (openScope === undefined) return undefined;
    // Another browser can delete the Project, so each return to the front reads the Project list one time.
    const front = () => {
      if (document.visibilityState !== "visible") return;
      void confirmProjectDeleted({ baseUrl, fetchImpl, scope: openScope }).catch(() => {});
    };
    document.addEventListener("visibilitychange", front);
    const shut = () => {
      // With no owner, no write and no send of the page comes after the delete.
      void closeUnsavedTexts(true);
      removeProjectCopies(openScope);
      setDeleted(true);
    };
    // The delete can come before this view, for example while the page opens the Journal.
    if (isProjectDeleted(openScope.project_id)) shut();
    const stop = onProjectDeleted((projectId) => { if (projectId === openScope.project_id) shut(); });
    return () => { document.removeEventListener("visibilitychange", front); stop(); };
  }, [openScope?.owner_user_id, openScope?.project_id, baseUrl, fetchImpl]);
  useEffect(() => () => {
    void closeUnsavedTexts();
  }, []);
  useEffect(() => {
    if (deleted) return undefined;
    const prompt = (event: BeforeUnloadEvent) => {
      // A write ends with no draw, so this reads the owner of the texts at the event. A composition is no text yet.
      if (arrivals.now()?.composing() !== true && texts?.snapshot().onlyOnPage !== true) return;
      event.preventDefault();
      event.returnValue = "";
    };
    globalThis.addEventListener("beforeunload", prompt);
    return () => { globalThis.removeEventListener("beforeunload", prompt); };
  }, [deleted, texts]);
  useEffect(() => { setBootState(deleted ? "project-deleted" : current.kind); }, [current, deleted, setBootState]);
  // A Project that the home page opens or creates is at its address, so a reload keeps it. Each address has its own
  // page, so a move in the browser history loads the page of the new address. A move between the workspace and its
  // settings address only opens or closes the settings card.
  const shownPath = useRef(globalThis.location.pathname);
  const settings = useSettingsCard({ scope: openScope, baseUrl, fetchImpl, cryptoImpl, initiallyShown: settingsShown,
    shownPath, firstLine });
  const settingsMoved = useEffectEvent(settings.moved);
  const openedFromHome = (next: ControlledProjectState) => {
    const opened = fieldsOf(next);
    if (opened === undefined) return;
    shownPath.current = projectPath(opened.projectId);
    globalThis.history.pushState(null, "", shownPath.current);
  };
  useEffect(() => {
    const moved = () => {
      if (settingsMoved() || globalThis.location.pathname === shownPath.current) return;
      // A page that asks before it leaves, for text that is only on the page, stays: the move goes back to the
      // entry of the shown page. The same `beforeunload` listeners decide, so the rule of the prompt is the only rule.
      const asking = new Event("beforeunload", { cancelable: true });
      globalThis.dispatchEvent(asking);
      if (asking.defaultPrevented) globalThis.history.go(1);
      else globalThis.location.reload();
    };
    globalThis.addEventListener("popstate", moved);
    return () => { globalThis.removeEventListener("popstate", moved); };
  }, []);
  if (deleted) {
    return (
      <section role="alert" data-project-deleted="">
        <h1>此项目已删除</h1>
        <a href="/" data-project-list-link="">返回项目列表</a>
      </section>
    );
  }
  if (current.kind === "project-ready") {
    // The workspace stays through each command of one Project. Volume removal keeps the current Chapter, so the chapter
    // key stays put. A deletion of the Chapter of the base moves the base, and the new base snapshot starts the editor
    // part again.
    // The settings card is the first child in each workspace view, so it stays when a first Chapter opens.
    return <ReadOnlyTab value={!edits}>
      {settings.card}
      <ProjectReadyView
        key={current.project.project.project_id}
        editorKey={part}
        state={current}
        baseUrl={baseUrl}
        fetchImpl={fetchImpl}
        cryptoImpl={cryptoImpl}
        proposalLocatorStore={proposalLocatorStore.current}
        writingTimers={writingTimers}
        searchTimers={searchTimers}
        shows={shows}
        projectEdit={projectEdit}
        name={name!}
        paragraphFirstLine={firstLine.shown}
        onProjectActivity={fields.activity}
        settingsControl={settings.control}
        authorQueue={authorQueue}
        arrivals={arrivals}
        histories={histories}
        caretStore={caretStore}
        waitingStore={waitingStore}
        openField={openField}
        columns={columns}
        sendNow={sendNow}
        openPauses={openPauses}
        opensWithLetters={opensWithLetters}
      />
    </ReadOnlyTab>;
  }
  if (current.kind === "empty-project-ready") {
    return <ReadOnlyTab value={!edits}>
      {settings.card}
      <EmptyProjectReadyView
        key={current.project.project.project_id}
        project={current.project}
        searchTimers={searchTimers}
        name={name!}
        tree={current.tree}
        treeSequence={current.treeSequence}
        texts={current.texts}
        baseUrl={baseUrl}
        fetchImpl={fetchImpl}
        cryptoImpl={cryptoImpl}
        paragraphFirstLine={firstLine.shown}
        onApplied={async () => {
          await shows(await opensWithLetters(() => openControlledProject({ baseUrl, projectId: current.project.project.project_id, fetchImpl, cryptoImpl })));
        }}
        open={{ read: () => openControlledProject({ baseUrl, projectId: current.project.project.project_id, fetchImpl,
          cryptoImpl }), show: (next, pressed) => {
            if (next.kind === "project-ready") chapterAfterWait(pressed);
            return shows(next);
          } }}
        settingsControl={settings.control}
        presses={histories.presses}
        acts={histories.acts}
        authorQueue={authorQueue}
        arrivals={arrivals}
        waitingStore={waitingStore}
        openField={openField}
        columns={columns}
        sendNow={sendNow}
      />
    </ReadOnlyTab>;
  }
  if (current.kind === "protected-ready") {
    return (
      <ProtectedReadyView
        baseUrl={baseUrl}
        fetchImpl={fetchImpl}
        cryptoImpl={cryptoImpl}
        setCurrent={(next) => { openedFromHome(next); take(next); }}
        onCreated={(next) => {
          openedFromHome(next);
          if (next.kind === "project-ready") caretStore.current = { chapterId: openChapterOf(next), selection: CHAPTER_START };
          take(next);
        }}
      />
    );
  }
  return (
    <section role="alert">
      <h1>{current.heading}</h1>
      <p>{current.message}</p>
      <pre>{JSON.stringify({ code: current.code, details: current.details }, null, 2)}</pre>
    </section>
  );
}

/** Renders the workspace into `root`. Unmount the returned React root to close its Editor Session controller. */
export function mountStage1View(root: HTMLElement, props: Stage1ViewProps): Root {
  root.dataset.bootState = props.state.kind;
  const reactRoot = createRoot(root);
  reactRoot.render(
    <Stage1View {...props} setBootState={(kind) => { root.dataset.bootState = kind; }} />,
  );
  return reactRoot;
}
