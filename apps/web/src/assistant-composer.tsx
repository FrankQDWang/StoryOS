import { type ReactNode, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { ProjectAssistanceModel, ProjectScope, SkillCatalogEntry, SkillPackageReference }
  from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import type { AssistantContext, PanelSend, SentReferences, SentSkills } from "./writing-assistant-panel.tsx";
import type { HeldSend, RecordRun } from "./assistant-request-record.ts";
import { REGENERATE_FAILED_SENTENCE } from "./assistant-versions.ts";
import { settledRun } from "./assistant-run-outcome.ts";
import { clearResendRunControl, clearRunControl, freezeRunControl, readRunControl, saveRunControl,
  submitRunControl, type RunControlIntent } from "./run-control-intent.ts";
import { historicalAcknowledgementUnavailable, HISTORICAL_ACKNOWLEDGEMENT_MESSAGE }
  from "./historical-acknowledgement.ts";
import {
  addSentReferences, clearDraftReferences, draftLabels, pasteReferences, REFERENCE_CLIPBOARD_TYPE,
  draftEntries, removeDraftReference, sentDraftEntries, useReferenceDraft, type DraftReference,
} from "./selection-reference-draft.ts";
import {
  publishComposerPort, takeKeptTexts, useKeptCardTexts, type ComposerPort,
} from "./composer-port.ts";
import { SKILL_SELECTION_LIMIT } from "./skill-selection.ts";
import type { SelectionReference } from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import { composing } from "./composing.ts";
import { readMessageDraft, writeMessageDraft } from "./message-draft.ts";
import { useNewestState } from "./newest-state.ts";
import { useSkillPicker } from "./skill-picker.tsx";
import { shownSkillName } from "./skill-selection.ts";
import { SymbolButton } from "./symbol-button.tsx";
import { RemoveSymbol, SendSymbol, SkillSymbol } from "./ui-symbols.tsx";
import { useChoiceMenu } from "./composer-choice.tsx";
import "./assistant-composer.css";
import { useReadOnlyTab } from "./read-only-line.tsx";
import { untilAnswered } from "./command-tries.ts";
import { LONG_SAVE_MS, useLasts } from "./save-state-line.tsx";


/** The Conversation selection of the composer: the Run and the Conversation of the panel, or a new Conversation. */
type ConversationSelection = { runId?: string; referenceKeys?: string[]; conversationId?: string;
  conversationChoice?: "new" | "branch" };

/**
 * A message that waits for the automatic save. It keeps the message and its references, Skills, and Reasoning
 * Effort choice, and its Conversation selection. `selected` gives false after the author opened another Conversation.
 * `release` ends the exchange that the panel shows for it.
 */
/** `read`: the keys of the draft references that the message sends. The send reads them at its start. */
type WaitingSend = { text: string; references: SentReferences; read: readonly string[]; skills: SentSkills | undefined;
  chosen: string | undefined; selection: ConversationSelection | undefined; selected: () => boolean;
  /** The Chapter of the page at the press. */
  chapterId: string | undefined; release: () => void; regenerate?: true };

/** What a send took from the composer at its start: the draft and its Skills. A 重新生成 took nothing. */
type TakenSend = { draft: string; skills: readonly SkillPackageReference[] } | { regenerate: true };

/** The references of a send with no reference: a 重新生成. */
const NO_REFERENCES: SentReferences = { references: [], labels: [], keys: [] };

/** True when `left` and `right` select the same Run and Conversation, or both a new Conversation. */
const sameSelection = (left: ConversationSelection | undefined, right: ConversationSelection | undefined) =>
  left?.runId === right?.runId && left?.conversationId === right?.conversationId
    && left?.conversationChoice === right?.conversationChoice;

/** The references, the labels, and the keys of the draft references that a message sends. */
const sentReferences = (entries: readonly DraftReference[]) => ({ references: entries.map((entry) => entry.reference),
  labels: draftLabels(entries), keys: entries.map((entry) => entry.key) });

/**
 * The text and the references of a send: of the composer, or of the card of selected text (`card`). A send of the card
 * does not change the draft of the composer, and only the `keys` that it added to the draft are its own. `read` gives
 * the keys of all its references in the draft.
 */
type SendSource = { text: string; references: SentReferences; read: readonly string[]; card: boolean };

/** The text of a stored card message goes into the field, so it is a message of the composer from now on. */
function cardToField(scope: ProjectScope) {
  const stored = readRunControl(scope);
  if (stored?.kind !== "guidance" || stored.card !== true) return;
  const { card: _card, readKeys: _read, ...own } = stored;
  saveRunControl(own);
}

export function AssistantComposer({ context, available, sending, stopping = false, starting = false, current, run, skills, model,
  chosen, regenerable = false, focusRequest = 0, toEnd, onEffort, onSend, onStopSend, onHold, onRunControl, onControlHeld, onRunStopped, onStatus,
  onNoConnection, onGuidanceRetained, onReveal }: {
  context?: AssistantContext | undefined;
  /** True when the rules of the request record let a 重新生成 of the shown Run start now. */
  regenerable?: boolean;
  /** A count of the requests for the focus of the message field: each change gives it the focus. */
  focusRequest?: number;
  /** The button 回到底部, which floats above the composer. */
  toEnd?: ReactNode;
  available: boolean;
  sending: boolean;
  /** `RequestSnapshot.stopping`: a message waits for the end of the stopped Run, and it is no steering input. */
  stopping?: boolean;
  /** True from a send of the panel until the read of its AgentRun. The place of the send button stays open for it. */
  starting?: boolean;
  current?: ConversationSelection | undefined;
  /** The Run of the current turn of the record. */
  run?: RecordRun | undefined;
  /** The Skills of the deployment for the Skill picker, or `undefined` when the read failed. */
  skills?: readonly SkillCatalogEntry[] | undefined;
  /** The model of the Project for the choice button, or `undefined` when the composer shows no choice button. */
  model?: ProjectAssistanceModel | undefined;
  /** The Reasoning Effort that the author chose, or `undefined` when the author chose none. */
  chosen?: string | undefined;
  onEffort?: (value: string) => void;
  /** Gives true when the send started. */
  onSend: (send: PanelSend) => boolean;
  /** 停止 of a send that has no answer or waits for the save, or `undefined` when there is none. */
  onStopSend?: (() => void) | undefined;
  /**
   * Shows a message that waits for the save, and gives the step that ends that display, or `undefined` when the message
   * cannot wait.
   */
  onHold: (held: Omit<HeldSend, "chapterId">) => (() => void) | undefined;
  /**
   * Starts a run control or a wait for the save in the current Conversation selection. `refresh` reads the Run again.
   * `shown` gives false after the author selected another Conversation. `selected` gives false then too, or, for the Run
   * `runId` of a run control, while the record does not show that Run. The composer then shows no result of the run
   * control and sends no waiting message.
   */
  onRunControl: (runId?: string) => { refresh: () => Promise<void>; shown: () => boolean; selected: () => boolean };
  /** Tells whether a run control waits for its answer or holds a message to send again. No branch starts then. */
  onControlHeld?: (held: boolean) => void;
  /** Tells which Run the author stopped, or with `undefined`, that the Server refused that. */
  onRunStopped?: (runId: string | undefined) => void;
  onStatus: (status: string) => void;
  /** Tells whether a steering input has no answer of the Server for a long time. */
  onNoConnection?: (long: boolean) => void;
  /** Keeps the labels and the references of a retained steering input for the history. */
  onGuidanceRetained?: (steeringInputId: string, labels: string[], references: SelectionReference[]) => void;
  /** Opens the collapsed panel, for an action of the card of selected text that has its result here. */
  onReveal?: (() => void) | undefined;
}) {
  const draft = useReferenceDraft(context?.scope);
  const [message, latestMessage, setMessage] = useNewestState("");
  const [pending, setPending] = useState<RunControlIntent | undefined>(() => {
    const stored = context === undefined ? undefined : readRunControl(context.scope);
    return stored?.kind === "guidance" && stored.resend === true ? undefined : stored;
  });
  // The run control in progress, from its press to the read of its Run.
  const [busy, setBusy] = useState<RunControlIntent["kind"]>();
  // The tries of the run control, and the end of its request on the way. `again`: the first try got no answer.
  const controlTries = useRef<{ loop: AbortController; request: AbortController }>(undefined);
  const [again, setAgain] = useState(false);
  // A guidance that arrived after its Run settled. It goes as the next AgentRun.
  const [resend, setResend] = useState<Extract<RunControlIntent, { kind: "guidance" }>>();
  // A guidance that waited for its resend when the page reloaded. The author sends it again.
  const [unsent, setUnsent] = useState(false);
  // False when the composer ended. The next composer of the Project then owns the stored run control and the draft.
  const alive = useRef(true);
  const recovered = useRef(false);
  // True from the first render while the storage has a run control that the page load did not take yet.
  const [unloaded, setUnloaded] = useState(() => context !== undefined && readRunControl(context.scope) !== undefined);
  /** Ends the hold of `unloaded` when a step before the page load removed the stored control. */
  const released = () => {
    if (!recovered.current && context !== undefined && readRunControl(context.scope) === undefined) setUnloaded(false);
  };
  // While a run control of the page waits or holds a message, no branch starts, so no control goes into a view (#2408).
  const controlHeld = unloaded || pending !== undefined || busy !== undefined || resend !== undefined;
  useLayoutEffect(() => onControlHeld?.(controlHeld), [controlHeld]);
  // An edit of the author after a guidance takes over its message, so a conflicted reply does not resend it.
  const edited = useRef(false);
  const known = run !== undefined && run.run_id === current?.runId
    && run.conversation_id === current.conversationId;
  // The Run of the view works, and a message is a steering input of it.
  const active = known && !settledRun(run) && !stopping && current?.conversationChoice !== "new";
  const hasText = message.trim().length > 0;
  // A message that starts a new Run during the automatic save waits for that save, so that the AgentRun gets the saved
  // text. The send button does not show during the wait.
  const [waiting, setWaiting] = useState<WaitingSend>();
  // The keys of the references that a send took. Their chips do not show, and they stay in the stored draft until the
  // admission, so a reload shows them again.
  const [hiddenKeys, setHiddenKeys] = useState<readonly string[]>([]);
  const taken = useRef<TakenSend>(undefined);
  // True from the take of a message until the request record has it.
  const waits = useRef(false);
  const composerBox = useRef<HTMLFormElement>(null);
  const choice = useChoiceMenu({ model, chosen, onEffort: (value) => onEffort?.(value), composer: composerBox });
  // The picker selects Skills only for a message that starts a new Run. It adds no Skill while a message waits for the
  // save or goes to the Server, so a failure gives back only the Skills of that message. The menu and the Skill list
  // have one place above the composer, so the list shows no entry while the menu is open.
  const takesSkill = context !== undefined && !active && (current === undefined || known) && !sending
    && waiting === undefined;
  /** An edit of the author: a key, a Skill, or the text of a card that closed. */
  const authorEdit = () => {
    edited.current = true;
    // While a send has the message, its resend record stays until the store of its request record (`recorded`).
    if (context !== undefined && taken.current === undefined) clearResendRunControl(context.scope);
    released();
  };
  const picker = useSkillPicker({ skills, message, composer: composerBox, allowed: takesSkill && !choice.open,
    onMessage: (text) => {
    setMessage(() => text);
    authorEdit();
  } });
  const idle = busy === undefined && pending === undefined;
  // A message that starts a new Run does not wait for the answer of 停止 when it does not go after the stopped Run.
  const stopWaits = !active && (busy ?? "cancel") === "cancel" && (pending?.kind ?? "cancel") === "cancel";
  const free = available && context !== undefined && !sending && (idle || stopWaits);
  const draftReferences = sentDraftEntries(draft.entries);
  const canWait = context?.waitsForSave === true && !active;
  // A new Run, and a steering input with a Selection Reference, need the saved text. A stop, and a steering input with no
  // reference, do not wait for the save: their requests have no Chapter and no revision.
  const readOnly = useReadOnlyTab();
  // The other reason for the wait: the end of the Run after 停止.
  const goesNow = context?.canSubmit === true && !stopping;
  const canSendWith = (references: number) => active
    ? free && context.chapterId !== undefined && waiting === undefined
      && (context.canSubmit || (context.waitsForSave === true && references === 0))
    : free && (context.canSubmit || canWait) && context.chapterId !== undefined && (current === undefined || known)
      && waiting === undefined;
  const canSend = canSendWith(draftReferences.length);
  // The control in the place of the send button (docs/design/ui-standards.md, "Composer"): the arrow when the field has
  // text and the author can send, else the stop square while an AgentRun works or is paused, else nothing.
  // A steering input with no answer hides no stop.
  const steering = busy === "guidance" || pending?.kind === "guidance";
  const stops = onStopSend !== undefined || pending?.kind === "guidance"
    || (active && (free || (steering && available && !sending)));
  const control = hasText && canSend ? "send" : stops ? "stop" : undefined;
  // The place stays open from a send or a stop until the work ends, so the model button moves only at its start and end.
  // A Run of a page load or of an opened Conversation opens it only when its read shows that it works.
  const open = control !== undefined || starting || busy !== undefined || pending !== undefined || waiting !== undefined
    || active || stopping;
  // The button that goes gives its focus to the message field.
  const keepFocus = useCallback((button: HTMLButtonElement | null) => () => {
    if (button !== null && document.activeElement === button) composerBox.current?.querySelector("textarea")?.focus();
  }, []);

  /** `recovered`: the control of an earlier page load, which the author did not press on this page. */
  const submitControl = async (intent: RunControlIntent, recovered = false) => {
    if (context === undefined) return;
    // A result of the run control shows only in the Conversation selection where it started, while it shows its Run.
    const control = onRunControl(intent.runId);
    const say = (text: string) => { if (alive.current && control.selected()) onStatus(text); };
    // An author who changed the text of an earlier view or page took it over.
    edited.current = recovered && intent.kind === "guidance" && intent.card !== true
      && latestMessage.current.trim() !== intent.request.steer_agent_run_input.author_message.text;
    setPending(intent);
    setBusy(intent.kind);
    setAgain(false);
    const tries = { loop: new AbortController(), request: new AbortController() };
    controlTries.current = tries;
    // The live line tells of 停止, and the text of a steering input stays in its place.
    say("");
    if (intent.kind === "cancel") onRunStopped?.(intent.runId);
    try {
      const end = await untilAnswered((fetchImpl) => submitRunControl({ ...context, fetchImpl }, intent)
        .catch((error: unknown) => {
          if (controlTries.current === tries) setAgain(true);
          throw error;
        }), { fetchImpl: context.fetchImpl, signal: tries.loop.signal, request: tries.request.signal, first: !recovered });
      // The next composer sends the same stored command again, and only it uses the answer.
      if (end === undefined) return;
      if ("error" in end) throw end.error;
      const response = end.answer;
      // The message waits for the next AgentRun, also through a reload, until the panel records its request.
      if (response.effect.kind === "conflicted" && intent.kind === "guidance" && !overtaken(intent)) {
        saveRunControl({ ...intent, resend: true });
      } else clearRunControl(intent);
      // A retained card message is in the Conversation, also when the author opened another one.
      const card = intent.kind === "guidance" && intent.card === true;
      if (response.effect.kind === "retained" && card) clearDraftReferences(intent.scope, intent.referenceKeys ?? []);
      setPending(undefined);
      if (response.effect.kind === "retained" && card) setHiddenKeys([]);
      if (response.effect.kind === "retained" && intent.kind === "guidance") {
        // The draft goes only while it is the submitted text, in the record of the press or of the page load, whose Run
        // it need not show. A text that the author typed after the command stays. Only the record of the Run keeps the
        // steering input.
        const submitted = intent.request.steer_agent_run_input.author_message.text;
        if (!card && control.shown() && latestMessage.current.trim() === submitted) {
          setMessage(() => "");
          clearDraftReferences(intent.scope, intent.referenceKeys ?? []);
        }
        if (control.selected()) {
          onGuidanceRetained?.(response.effect.steering_input_id, intent.labels ?? [],
            intent.request.steer_agent_run_input.selection_references ?? []);
        }
      }
      try {
        await control.refresh();
      } catch {
        if (!alive.current) return;
        if (response.effect.kind === "conflicted") cardBack(intent);
        // A message that waits for this Run tells nothing about 停止.
        if (taken.current === undefined) say(response.effect.kind === "conflicted" && intent.kind === "guidance"
          ? "消息未发送，任务状态暂不可读取。请稍后重新发送。" : "操作已确认，任务状态暂不可读取。请稍后检查。");
        return;
      }
      if (!alive.current) return;
      if (!control.selected()) {
        // The resend goes only in its own Conversation, so the text of a card goes back into the composer. The message of
        // the page load is in the field already, so its sentence shows in the record of the page load.
        if (response.effect.kind === "conflicted") cardBack(intent);
        if (recovered && control.shown() && response.effect.kind === "conflicted"
          && intent.kind === "guidance" && !overtaken(intent)) setUnsent(true);
        return;
      }
      if (response.effect.kind === "conflicted" && intent.kind === "guidance" && !overtaken(intent)) {
        if (recovered) {
          cardBack(intent);
          setUnsent(true);
        } else setResend(intent);
        say("");
        return;
      }
      if (taken.current !== undefined) return;
      // A retained steering input has no sentence: its bubble shows at its place in the work (#2501). The turn of a
      // cancelled Run has its sentence.
      onStatus(response.effect.kind === "conflicted" ? "任务已结束，这次操作未执行。"
        : intent.kind === "pause" ? "任务已暂停，候选文字保持原样。" : "");
    } catch (error) {
      if (!alive.current) return;
      const historical = historicalAcknowledgementUnavailable(error);
      // The Server answered, so no request goes again. The text of a card goes back.
      clearRunControl(intent);
      cardBack(intent);
      setPending(undefined);
      if (intent.kind === "cancel") onRunStopped?.(undefined);
      say(historical ? HISTORICAL_ACKNOWLEDGEMENT_MESSAGE : "这次操作未被接收。请检查当前任务和写作权限。");
    } finally {
      if (alive.current && controlTries.current === tries) setBusy(undefined);
    }
  };
  /** Ends the tries of the run control in progress. Its message goes back, and the field has the one of the composer. */
  const endControl = (intent: RunControlIntent) => {
    controlTries.current?.loop.abort();
    controlTries.current?.request.abort();
    controlTries.current = undefined;
    clearRunControl(intent);
    cardBack(intent);
    setPending(undefined);
    setBusy(undefined);
    if (onRunControl(intent.runId).selected()) onStatus("");
  };
  /** 停止: of a send with no answer, else of the Run. It also ends a steering input with no answer. */
  const stop = () => {
    if (onStopSend !== undefined) {
      onStopSend();
      return;
    }
    // Before the first read of the Run after a reload, only the steering input names it.
    const works = active ? run : pending?.kind === "guidance" && !(known && settledRun(run))
      ? { run_id: pending.runId, conversation_id: pending.conversationId } : undefined;
    if (pending?.kind === "guidance") endControl(pending);
    if (context !== undefined && works !== undefined) startControl(freezeRunControl(context, works, { kind: "cancel" }));
  };
  // The Run Watch can tell the end of the Run before the answer of 停止.
  const settled = known && settledRun(run) ? run.run_id : undefined;
  useEffect(() => {
    if (again && pending !== undefined && pending.kind !== "guidance" && pending.runId === settled) endControl(pending);
  }, [again, pending, settled]);
  const noConnection = useLasts(busy === "guidance" && pending !== undefined, LONG_SAVE_MS);
  useEffect(() => {
    if (!noConnection || !onRunControl(pending?.runId).selected()) return;
    onNoConnection?.(true);
    return () => onNoConnection?.(false);
  }, [noConnection]);

  /** Keeps the message of the field and the taken message that has no command yet, for the next composer. */
  const keepDraft = () => {
    if (context === undefined) return;
    const back = taken.current;
    const field = { text: latestMessage.current, skills: picker.newest() };
    writeMessageDraft(context.scope, { field,
      ...(back === undefined || "regenerate" in back || !waits.current ? {}
        : { waiting: { text: back.draft, skills: back.skills } }) });
  };
  const recorded = () => {
    // From now on, the request record has the message, also after a reload.
    waits.current = false;
    keepDraft();
    if (context !== undefined) clearResendRunControl(context.scope);
    released();
  };
  /** True when an edit of the author took over the message of a guidance. The message of a card is not in the field. */
  const overtaken = (intent: RunControlIntent) => intent.kind === "guidance" && intent.card !== true && edited.current;
  /**
   * A guidance of the card that does not go: its record goes, its text goes before the text of the field, and its
   * references show.
   */
  const cardBack = (intent: RunControlIntent) => {
    if (intent.kind !== "guidance" || intent.card !== true) return;
    clearRunControl(intent);
    const text = intent.request.steer_agent_run_input.author_message.text;
    setMessage((now) => now.length === 0 ? text : `${text}\n${now}`);
    setHiddenKeys([]);
  };
  /** Stores the record of a run control, then sends it. Gives false, and sends nothing, when the store refuses it. */
  const startControl = (intent: RunControlIntent): boolean => {
    try {
      saveRunControl(intent);
    } catch {
      return false;
    }
    void submitControl(intent);
    return true;
  };

  // At its start, a send takes the message, its reference chips, and its Skill chips from the composer (ADR 0123).
  const take = (draftText: string, references: SentReferences, sent: SentSkills | undefined, card = false) => {
    taken.current = { draft: draftText, skills: sent?.references ?? [] };
    waits.current = true;
    if (!card) setMessage(() => "");
    setHiddenKeys(references.keys);
    if (sent !== undefined) picker.take(sent.references);
  };
  /** The admission: the references leave the stored draft, and nothing goes back. */
  const admitted = () => {
    taken.current = undefined;
    setHiddenKeys([]);
  };
  /** A send with no admission: the taken message goes before the text of the input now, with one line break. */
  const giveBack = () => {
    const back = taken.current;
    if (back === undefined) return;
    taken.current = undefined;
    if ("regenerate" in back) return;
    // While a message of a card waits for its resend, the record takes no other message.
    if (context !== undefined) cardToField(context.scope);
    setMessage((now) => now.length === 0 ? back.draft : `${back.draft}\n${now}`);
    setHiddenKeys([]);
    if (back.skills.length > 0) picker.restore(back.skills);
  };
  // The Server refused the Skills, so they do not go back.
  const skillsRefused = () => {
    if (taken.current !== undefined && !("regenerate" in taken.current)) taken.current = { ...taken.current, skills: [] };
  };
  const skillsOf = (selected: readonly SkillPackageReference[]): SentSkills | undefined => selected.length === 0
    ? undefined : { references: [...selected], unavailable: skillsRefused };

  /** The one wait: a message that starts a new Run during the save waits for it, with `draftText` of the input. */
  const hold = (text: string, draftText: string, references: SentReferences, sent: SentSkills | undefined,
    card = false, read: readonly string[] = references.keys) => {
    // An open or `新对话` that removes the shown exchange ends the wait, and the message goes back at that moment.
    const release = onHold({ message: text, references, selected: sent, onReturned: () => {
      setWaiting(undefined);
      giveBack();
    } });
    if (release === undefined) return false;
    setWaiting({ text, references, read, skills: sent, chosen, selection: current, selected: onRunControl().selected,
      chapterId: context?.chapterId, release });
    take(draftText, references, sent, card);
    return true;
  };
  // A later render sends it, because this render still sees the Run as active. During the save it waits (`hold`).
  useEffect(() => {
    if (resend === undefined || !known || active) return;
    setResend(undefined);
    const intent = resend;
    if (overtaken(intent)) {
      onStatus("任务已结束，这次操作未执行。");
      return;
    }
    const input = intent.request.steer_agent_run_input;
    const references = { references: input.selection_references ?? [], labels: intent.labels ?? [],
      keys: intent.referenceKeys ?? [] };
    const card = intent.card === true;
    // A card message is not the text of the input, so the input keeps its text.
    const draftText = card ? input.author_message.text : latestMessage.current;
    const now = goesNow || !canWait;
    const went = now ? onSend({ message: input.author_message.text, onAdmitted: admitted, references,
      onRecorded: recorded, selected: undefined, onReturned: giveBack })
      : hold(input.author_message.text, draftText, references, undefined, card, intent.readKeys ?? references.keys);
    if (!went) {
      cardBack(intent);
      onStatus("上次的消息未发送，已放回输入框。请检查后重新发送。");
    } else if (now) take(draftText, references, undefined, card);
  }, [resend, known, active]);
  // The read of the Run clears the status, so the status shows after it.
  useEffect(() => {
    if (!unsent || (current !== undefined && !known)) return;
    setUnsent(false);
    onStatus("上次的消息未发送，已放回输入框。请检查后重新发送。");
  }, [unsent, known]);
  // The one step that puts text of another place into the field: at the start of the composer the draft of the Project
  // (message-draft.ts) and the text of a steering input that waits for its resend, and later each kept text
  // (composer-port.ts). A message that did not go is before the text of the field, and the text of a card that closed is
  // after it, each with one line break.
  const keptTexts = useKeptCardTexts(context?.scope);
  const started = useRef(false);
  useLayoutEffect(() => {
    if (context === undefined || (started.current && keptTexts === 0)) return;
    const { back, texts, skills: returned } = takeKeptTexts(context.scope);
    const draft = started.current ? undefined : readMessageDraft(context.scope);
    if (!started.current) {
      started.current = true;
      if (draft?.waiting !== undefined) back.push(draft.waiting.text);
      const stored = readRunControl(context.scope);
      if (stored?.kind === "guidance") {
        // The message of a card is on its way, so its references do not show.
        if (stored.card === true && stored.resend !== true) setHiddenKeys(stored.referenceKeys ?? []);
        else {
          cardToField(context.scope);
          // The draft has the text of a steering input of the field, or the author took it out.
          if (draft === undefined || (stored.card === true && draft.waiting === undefined)) {
            back.unshift(stored.request.steer_agent_run_input.author_message.text);
          }
        }
      }
    }
    for (const skill of [...returned, ...draft?.waiting?.skills ?? [], ...draft?.field.skills ?? []]) picker.add(skill);
    setMessage((now) => [...back, draft?.field.text ?? now, ...texts].filter((text) => text.length > 0).join("\n"));
    if (texts.length > 0) authorEdit();
    if ([...back, ...texts].some((text) => text.length > 0)) onReveal?.();
  }, [keptTexts, context?.scope.owner_user_id, context?.scope.project_id]);
  useLayoutEffect(keepDraft, [message, picker.selected, hiddenKeys]);
  // The newest values, also when React did not commit them.
  useLayoutEffect(() => {
    alive.current = true;
    return () => {
      keepDraft();
      alive.current = false;
      controlTries.current?.loop.abort();
    };
  }, []);
  useEffect(() => {
    if (context === undefined || recovered.current || !available || readOnly) return;
    recovered.current = true;
    setUnloaded(false);
    const stored = readRunControl(context.scope);
    // The text of a guidance is in the field. Its references stay in the draft until the panel records the request.
    if (stored?.kind === "guidance" && stored.resend === true) setUnsent(true);
    // The request is frozen with its references, so it needs no save.
    else if (stored !== undefined) void submitControl(stored, true);
  }, [context?.scope.owner_user_id, context?.scope.project_id, available, readOnly]);

  // The action of the send button and of Enter: a guidance during a Run in progress, else a send of the message. A send
  // of the card has no Skills. Gives true when the send started.
  const submit = ({ text, references, read, card }: SendSource = { text: message,
    references: sentReferences(draftReferences), read: draftReferences.map((entry) => entry.key), card: false },
  ): boolean => {
    if (readOnly || !canSendWith(references.references.length) || text.trim().length === 0 || context === undefined) return false;
    if (active) {
      if (!startControl(freezeRunControl(context, run, { kind: "guidance", text: text.trim(), ...references, card,
        read: [...read] }))) return false;
      if (card) setHiddenKeys(references.keys);
      return true;
    }
    const sent = card ? undefined : skillsOf(picker.selected);
    if (!goesNow) {
      // The message, its references, its Skills, its effort choice, and its Conversation selection are the ones of this
      // send.
      return hold(text.trim(), text, references, sent, card, read);
    }
    if (!onSend({ message: text.trim(), onAdmitted: admitted, references, onRecorded: recorded, selected: sent,
      onReturned: giveBack })) return false;
    take(text, references, sent, card);
    return true;
  };

  // The one rule of the control and of the press of 重新生成: the rules of the record and a send now or after the save.
  const regenerableRun = regenerable && context !== undefined && !active && free && waiting === undefined
    && context.chapterId !== undefined && known && (context.canSubmit || canWait) ? current?.runId : undefined;
  /** 重新生成 of the shown Run: it takes the waits of a send, and it takes nothing from the composer. */
  const regenerate = (runId: string): boolean => {
    if (context === undefined || regenerableRun !== runId) return false;
    if (!context.canSubmit) {
      const release = onHold({ message: "", references: NO_REFERENCES, selected: undefined, regenerate: true,
        onReturned: () => {
          setWaiting(undefined);
          giveBack();
        } });
      if (release === undefined) return false;
      setWaiting({ text: "", references: NO_REFERENCES, read: [], skills: undefined, chosen, selection: current,
        selected: onRunControl().selected, chapterId: context.chapterId, release, regenerate: true });
      taken.current = { regenerate: true };
      return true;
    }
    // A 重新生成 takes no message, so the resend record of a steering input stays.
    if (!onSend({ message: "", regenerate: true, onAdmitted: admitted, references: NO_REFERENCES, onRecorded: undefined,
      selected: undefined, onReturned: giveBack })) return false;
    taken.current = { regenerate: true };
    return true;
  };

  // The card of selected text (docs/design/ui-standards.md, "Manuscript") sends and adds Skills by this composer.
  const cardSend: ComposerPort["send"] = (text, entries, tracked) => {
    if (context === undefined) return false;
    const added = addSentReferences(context.scope, entries, tracked);
    if (added === undefined) return false;
    const references = { references: entries.map((entry) => entry.reference),
      labels: draftLabels(entries), keys: added.own };
    const started = submit({ text, references, read: added.keys, card: true });
    if (started) onReveal?.();
    else clearDraftReferences(context.scope, added.own);
    return started;
  };
  const latestPort = useRef({ cardSend, add: picker.add, onReveal, regenerate });
  latestPort.current = { cardSend, add: picker.add, onReveal, regenerate };
  // The first Chapter of a Project, or the last one, changes the view, and the author can type in the field of the earlier one.
  const [typedBefore] = useState(() => document.activeElement?.matches('textarea[name="assistant-message"]') === true);
  const focusField = useRef(typedBefore);
  const offered = !takesSkill || skills === undefined || picker.selected.length >= SKILL_SELECTION_LIMIT ? []
    : skills.filter((skill) => !picker.selected.some((selected) => selected.name === skill.reference.name));
  const cardCanSend = canSendWith(1);
  const offeredKey = offered.map((skill) => `${skill.reference.name} ${skill.reference.package_digest}`).join("\n");
  const scope = context?.scope;
  useLayoutEffect(() => {
    if (scope === undefined) return;
    publishComposerPort(scope, { canSend: cardCanSend, skills: offered,
      send: (...input) => latestPort.current.cardSend(...input),
      addSkill: (skill) => {
        latestPort.current.add(skill);
        focusField.current = true;
        latestPort.current.onReveal?.();
      },
      reveal: () => latestPort.current.onReveal?.(),
      regenerable: regenerableRun, regenerate: (runId) => latestPort.current.regenerate(runId) });
    return () => publishComposerPort(scope, undefined);
  }, [scope?.owner_user_id, scope?.project_id, cardCanSend, offeredKey, regenerableRun]);
  // At each request of the panel, the field takes the focus.
  useLayoutEffect(() => {
    if (focusRequest > 0) focusField.current = true;
  }, [focusRequest]);
  // The field takes the focus after a Skill of the card, when the panel shows it.
  useLayoutEffect(() => {
    const field = composerBox.current?.querySelector("textarea");
    if (!focusField.current || field == null || field.getClientRects().length === 0) return;
    focusField.current = false;
    field.focus();
    field.setSelectionRange(field.value.length, field.value.length);
  });
  /**
   * The references of a message that waited for the save, read from the draft at the send: the save gave them its
   * Revision. A reference whose text is gone left the draft, and it does not go.
   */
  const referencesAtSend = (wait: WaitingSend): SentReferences => {
    const entries = context === undefined ? [] : sentDraftEntries(draftEntries(context.scope));
    const found = wait.read.flatMap((key) => entries.filter((entry) => entry.key === key));
    const keys = wait.references.keys.filter((key) => found.some((entry) => entry.key === key));
    return { ...sentReferences(found), keys };
  };
  // At the end of the save, the waiting message goes with the new context. When the save ends in a problem, another
  // reason blocks a send, the author selected another Conversation, or the page shows another Chapter than at the press
  // (a reopen after a decision can show the Chapter of another tab, #2425), the wait ends with no send, and the message
  // goes back into the input with no sentence.
  useEffect(() => {
    if (waiting === undefined) return;
    // An open or `新对话` gave the message back. An effect of a render before that change has the old wait, and it
    // sends nothing.
    if (taken.current === undefined) return;
    const selected = waiting.selected() && sameSelection(waiting.selection, current);
    const sameChapter = context?.chapterId === waiting.chapterId;
    if ((stopping || (context?.canSubmit !== true && canWait)) && selected && sameChapter) return;
    setWaiting(undefined);
    const again = waiting.regenerate === true;
    if (context?.canSubmit === true && !active && selected && sameChapter && onSend({ message: waiting.text, onAdmitted: admitted,
      references: again ? NO_REFERENCES : referencesAtSend(waiting), onRecorded: again ? undefined : recorded,
      selected: waiting.skills, onReturned: giveBack, held: { chosen: waiting.chosen },
      ...(again ? { regenerate: true } : {}) })) return;
    waiting.release();
    giveBack();
    // A message goes back into the input with no sentence. A 重新生成 has nothing to give back, so it says so.
    if (again && selected) onStatus(REGENERATE_FAILED_SENTENCE);
  }, [waiting, context?.canSubmit, context?.chapterId, canWait, stopping, active, current]);

  // After a reload, the references of a send with no answer are only in its record.
  const sentKeys = onStopSend !== undefined && current?.runId === undefined ? current?.referenceKeys ?? [] : [];
  const shownEntries = draft.entries.filter(({ key }) => !hiddenKeys.includes(key) && !sentKeys.includes(key));
  const chipKeys = [...shownEntries.map((entry) => entry.key), ...picker.selected.map((skill) => `$${skill.name}`)];
  // A new chip comes into view in the scrolling list. A removed chip moves nothing.
  const chips = useRef<HTMLUListElement>(null);
  const shownKeys = useRef<readonly string[]>(chipKeys);
  useLayoutEffect(() => {
    const added = chipKeys.map((key) => !shownKeys.current.includes(key)).lastIndexOf(true);
    shownKeys.current = chipKeys;
    const chip = chips.current?.children[added];
    if (chips.current === null || chip === undefined) return;
    const [list, box] = [chips.current.getBoundingClientRect(), chip.getBoundingClientRect()];
    chips.current.scrollTop += Math.max(0, box.bottom - list.bottom) - Math.max(0, list.top - box.top);
  }, [chipKeys.join(" ")]);
  return <div className="composer-dock">
    {toEnd}
    {picker.list}
    {choice.menu}
    <form ref={composerBox} className="composer" data-writing-assistant-composer="" onSubmit={(event) => {
      event.preventDefault();
      submit();
    }}>
      {(shownEntries.length === 0 && picker.selected.length === 0) || context === undefined ? null
        : <ul ref={chips} className="composer-references soft-edge">
        {shownEntries.map((entry) => <li key={entry.key} data-selection-reference-label={draftLabels([entry])[0]}>
          {/* The text of a heading can be long, so only that part has an ellipsis. */}
          <span className="reference-label">{entry.label.part.kind === "heading"
            ? <>{entry.label.chapter}（小标题「<span className="reference-heading">{entry.label.part.text}</span>」
              {entry.label.candidate === true ? "的修改建议" : ""}）</>
            : draftLabels([entry])[0]}</span>
          <SymbolButton className="" name="移除引用" data-remove-selection-reference="" disabled={readOnly}
            onClick={() => removeDraftReference(context.scope, entry.key)}><RemoveSymbol /></SymbolButton>
        </li>)}
        {picker.selected.map((skill) => <li key={`$${skill.name}`} data-skill-chip={skill.name}>
          <SkillSymbol />
          <span className="reference-label">{shownSkillName(skill.name, skills)}</span>
          <SymbolButton className="" name="移除技能" data-remove-skill="" disabled={readOnly}
            onClick={() => picker.remove(skill.name)}><RemoveSymbol /></SymbolButton>
        </li>)}
      </ul>}
      <textarea name="assistant-message" aria-label="给写作助手的消息" rows={2} maxLength={4000} disabled={readOnly}
        {...picker.field}
        // Enter and Cmd+Enter (Ctrl+Enter) send the message, and Shift+Enter adds a line. An
        // Enter adds no line also when the composer cannot send. The key goes to an open picker or an input method.
        // Alt+Enter is not a send key.
        onKeyDown={(event) => {
          picker.field.onKeyDown(event);
          if (event.defaultPrevented || event.key !== "Enter" || event.shiftKey || event.altKey
            || composing(event)) return;
          event.preventDefault();
          if (hasText) submit();
        }}
        value={message} onChange={(event) => {
          const { value } = event.currentTarget;
          setMessage(() => value);
          picker.edited(event.currentTarget.value, event.currentTarget.selectionStart);
          authorEdit();
        }}
        // A paste of a copy from the editor adds its references. Other data pastes as text.
        onPaste={(event) => {
          const data = event.clipboardData.getData(REFERENCE_CLIPBOARD_TYPE);
          if (context !== undefined && data.length > 0 && pasteReferences(context.scope, data)) event.preventDefault();
        }}
        placeholder="给写作助手发消息…" />
      <div className="composer-controls">
        {choice.button}
        {/* The place grows and shrinks, so the model button moves. */}
        {/* The arrow and the stop square are two elements, so a press that starts on one never ends on the other. */}
        <div className="composer-actions" data-open={open}>
          {control === "send" ? <SymbolButton key="send" ref={keepFocus} className="send-button" type="submit" disabled={readOnly}
            name="发送"><SendSymbol /></SymbolButton>
            : control === "stop" ? <SymbolButton key="stop" ref={keepFocus}
              className="stop-button" name="停止" disabled={readOnly} data-cancel-agent-run="" onClick={stop}>
              <span className="stop-square" aria-hidden="true" /></SymbolButton> : null}
        </div>
      </div>
    </form>
  </div>;
}
