import { useEffect, useRef, useState } from "react";
import { StoryOSProtocolError } from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import type { GetAgentRunResponse, ProjectAssistanceModel, SkillCatalogEntry }
  from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import type { AssistantContext, SentReferences, SentSkills } from "./writing-assistant-panel.tsx";
import { settledRun } from "./assistant-run-outcome.ts";
import { clearResendRunControl, clearRunControl, freezeRunControl, readRunControl, saveRunControl,
  submitRunControl, type RunControlIntent } from "./run-control-intent.ts";
import { historicalAcknowledgementUnavailable, HISTORICAL_ACKNOWLEDGEMENT_MESSAGE }
  from "./historical-acknowledgement.ts";
import {
  clearDraftReferences, draftLabels, pasteReferences, REFERENCE_CLIPBOARD_TYPE, removeDraftReference,
  sentDraftEntries, useReferenceDraft, type DraftReference,
} from "./selection-reference-draft.ts";
import type { SelectionReference } from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import { composing, useSkillPicker } from "./skill-picker.tsx";
import { PauseSymbol, RemoveSymbol, SendSymbol, SkillSymbol } from "./composer-symbols.tsx";
import { useChoiceMenu } from "./composer-choice.tsx";
import "./assistant-composer.css";


/** The Conversation selection of the composer: the Run and the Conversation of the panel, or a new Conversation. */
type ConversationSelection = { runId?: string; conversationId?: string; conversationChoice?: "new" };

/**
 * A message that waits for the automatic save (ADR 0108, section 1). It keeps the draft of its send, the message and
 * its references, Skills, and Reasoning Effort choice, and its Conversation selection. `selected` gives false after the author
 * opened another Conversation.
 */
type WaitingSend = { draft: string; text: string; references: SentReferences; skills: SentSkills | undefined;
  chosen: string | undefined; selection: ConversationSelection | undefined; selected: () => boolean };

/** True when `left` and `right` select the same Run and Conversation, or both a new Conversation. */
const sameSelection = (left: ConversationSelection | undefined, right: ConversationSelection | undefined) =>
  left?.runId === right?.runId && left?.conversationId === right?.conversationId
    && left?.conversationChoice === right?.conversationChoice;

/** The references, the labels, and the keys of the draft references that a message sends. */
const sentReferences = (entries: readonly DraftReference[]) => ({ references: entries.map((entry) => entry.reference),
  labels: draftLabels(entries), keys: entries.map((entry) => entry.key) });

export function AssistantComposer({ context, available, sending, current, run, skills, model, chosen, onEffort, onSend,
  onRunControl, onStatus, onGuidanceRetained }: {
  context?: AssistantContext | undefined;
  available: boolean;
  sending: boolean;
  current?: ConversationSelection | undefined;
  run?: GetAgentRunResponse | undefined;
  /** The Skills of the deployment for the Skill picker, or `undefined` when the read failed. */
  skills?: readonly SkillCatalogEntry[] | undefined;
  /** The model of the Project for the choice button, or `undefined` when the composer shows no choice button. */
  model?: ProjectAssistanceModel | undefined;
  /** The Reasoning Effort that the author chose, or `undefined` when the author chose none. */
  chosen?: string | undefined;
  onEffort?: (value: string) => void;
  onSend: (message: string, acknowledged: () => void, frozen?: SentReferences, recorded?: () => void,
    selected?: SentSkills, held?: { chosen: string | undefined }) => void;
  /**
   * Starts a run control or a wait for the save in the current Conversation selection. `refresh` reads the Run again.
   * `selected` gives false after the author selected another Conversation, and the composer then shows no result of the
   * run control and sends no waiting message.
   */
  onRunControl: () => { refresh: () => Promise<void>; selected: () => boolean };
  onStatus: (status: string) => void;
  /** Keeps the labels and the references of a retained steering input for the history. */
  onGuidanceRetained?: (steeringInputId: string, labels: string[], references: SelectionReference[]) => void;
}) {
  const draft = useReferenceDraft(context?.scope);
  const [message, setMessage] = useState("");
  // The draft of the last render, for a command answer that arrives later.
  const latestMessage = useRef(message);
  useEffect(() => { latestMessage.current = message; }, [message]);
  const [pending, setPending] = useState<RunControlIntent | undefined>(() => {
    const stored = context === undefined ? undefined : readRunControl(context.scope);
    return stored?.kind === "guidance" && stored.resend === true ? undefined : stored;
  });
  const [busy, setBusy] = useState(false);
  // A guidance that arrived after its Run settled. It goes as the next AgentRun.
  const [resend, setResend] = useState<Extract<RunControlIntent, { kind: "guidance" }>>();
  // A guidance that waited for its resend when the page reloaded. The author sends it again.
  const [unsent, setUnsent] = useState(false);
  const alive = useRef(true);
  const recovered = useRef(false);
  // An edit of the author after a guidance takes over its message, so a conflicted reply does not resend it.
  const edited = useRef(false);
  const known = run !== undefined && run.run_id === current?.runId
    && run.conversation_id === current.conversationId;
  const active = known && !settledRun(run);
  const pause = active && run.status !== "paused" && message.trim().length === 0;
  // A message that starts a new Run during the automatic save waits for that save, so that the AgentRun gets the saved
  // text (ADR 0108, section 1). A pause, a guidance, and a cancellation do not wait. The send button is disabled during
  // the wait.
  const [waiting, setWaiting] = useState<WaitingSend>();
  const choice = useChoiceMenu({ model, chosen, onEffort: (value) => onEffort?.(value) });
  // The picker selects Skills only for a message that starts a new Run. It adds no Skill while a message waits for the
  // save or goes to the Server, so the admission clears only the Skills of that message. The menu and the Skill list
  // have one place above the composer, so the list shows no entry while the menu is open.
  const picker = useSkillPicker({ skills, message, allowed: context !== undefined && !active && !choice.open
    && (current === undefined || known) && !sending && waiting === undefined, onMessage: (text) => {
    setMessage(text);
    edited.current = true;
    if (context !== undefined) clearResendRunControl(context.scope);
  } });
  const canWait = context?.waitsForSave === true && !active;
  const enabled = available && (context?.canSubmit === true || canWait) && context.chapterId !== undefined
    && !sending && !busy && pending === undefined && (current === undefined || known) && waiting === undefined;
  // The cancellation ends the Run and needs no chapter, so it shows for each known Run that is not settled.
  const cancellable = available && context?.canSubmit === true && !sending && !busy && pending === undefined;

  const submitControl = async (intent: RunControlIntent) => {
    if (context === undefined) return;
    const control = onRunControl();
    // A result of the run control shows only in the Conversation selection where it started.
    const say = (text: string) => { if (alive.current && control.selected()) onStatus(text); };
    saveRunControl(intent);
    edited.current = false;
    setPending(intent);
    setBusy(true);
    onStatus("正在确认任务操作…");
    try {
      const response = await submitRunControl(context, intent);
      // The message waits for the next AgentRun, also through a reload, until the panel records its request.
      if (response.effect.kind === "conflicted" && intent.kind === "guidance" && !edited.current) {
        saveRunControl({ ...intent, resend: true });
      } else clearRunControl(intent);
      if (!alive.current) return;
      setPending(undefined);
      if (response.effect.kind === "retained" && intent.kind === "guidance" && control.selected()) {
        // The draft goes only while it is the submitted text. A text that the author typed after the command stays.
        const submitted = intent.request.steer_agent_run_input.author_message.text;
        if (latestMessage.current.trim() === submitted) {
          setMessage("");
          clearDraftReferences(intent.scope, intent.referenceKeys ?? []);
        }
        onGuidanceRetained?.(response.effect.steering_input_id, intent.labels ?? [],
          intent.request.steer_agent_run_input.selection_references ?? []);
      }
      try {
        await control.refresh();
      } catch {
        say(response.effect.kind === "conflicted" && intent.kind === "guidance"
          ? "消息未发送，任务状态暂不可读取。请稍后重新发送。" : "操作已确认，任务状态暂不可读取。请稍后检查。");
        return;
      }
      if (!alive.current || !control.selected()) return;
      if (response.effect.kind === "conflicted" && intent.kind === "guidance" && !edited.current) {
        setResend(intent);
        say("");
        return;
      }
      onStatus(response.effect.kind === "conflicted" ? "任务已结束，这次操作未执行。"
        : intent.kind === "pause" ? "任务已暂停，候选文字保持原样。"
        : intent.kind === "cancel" ? "任务已取消。" : "要求已收到，将用于当前任务。");
    } catch (error) {
      if (!alive.current) return;
      if (historicalAcknowledgementUnavailable(error)) {
        say(HISTORICAL_ACKNOWLEDGEMENT_MESSAGE);
      } else if (error instanceof StoryOSProtocolError && error.code === "command_http_error"
        && error.status !== undefined && error.status >= 400 && error.status < 500) {
        clearRunControl(intent);
        setPending(undefined);
        say("这次操作未被接收。请检查当前任务和写作权限。");
      } else {
        say("操作结果待确认。重新打开后将检查同一条操作，不会创建新任务。");
      }
    } finally {
      if (alive.current) setBusy(false);
    }
  };

  const recorded = () => { if (context !== undefined) clearResendRunControl(context.scope); };

  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);
  // A later render sends it, because the send of this render still sees the Run as active.
  useEffect(() => {
    if (resend === undefined || !known || active) return;
    setResend(undefined);
    if (edited.current) {
      onStatus("任务已结束，这次操作未执行。");
      return;
    }
    const input = resend.request.steer_agent_run_input;
    onSend(input.author_message.text, () => setMessage(""), { references: input.selection_references ?? [],
      labels: resend.labels ?? [], keys: resend.referenceKeys ?? [] }, recorded);
  }, [resend, known, active]);
  // The read of the Run clears the status, so the status shows after it.
  useEffect(() => {
    if (!unsent || (current !== undefined && !known)) return;
    setUnsent(false);
    onStatus("上次的消息未发送，已放回输入框。请检查后重新发送。");
  }, [unsent, known]);
  useEffect(() => {
    if (context === undefined || recovered.current || !available) return;
    recovered.current = true;
    const retained = readRunControl(context.scope);
    if (retained?.kind === "guidance" && retained.resend === true) {
      // Its references stay in the draft until the panel records the request.
      setMessage(retained.request.steer_agent_run_input.author_message.text);
      setUnsent(true);
    } else if (retained !== undefined) {
      setPending(retained);
      if (retained.kind === "guidance") setMessage(retained.request.steer_agent_run_input.author_message.text);
      if (context.canSubmit) void submitControl(retained);
      else onStatus("写作权限已变化，上次操作结果仍待确认。");
    }
  }, [context?.scope.owner_user_id, context?.scope.project_id, available]);

  // The action of the send button: a pause for an empty field during a Run in progress, else a send of the message.
  const submit = () => {
    if (!enabled) return;
    if (context?.canSubmit !== true) {
      // The message, its references, its Skills, its effort choice, and its Conversation selection are the ones of this
      // send.
      if (message.trim().length > 0) setWaiting({ draft: message, text: message.trim(),
        references: sentReferences(sentDraftEntries(draft.entries)),
        skills: picker.selected.length === 0 ? undefined : { references: [...picker.selected], unavailable: picker.clear },
        chosen, selection: current, selected: onRunControl().selected });
      return;
    }
    if (active && context !== undefined) {
      if (pause || message.trim().length > 0) void submitControl(freezeRunControl(context, run,
        pause ? { kind: "pause" } : { kind: "guidance", text: message.trim(),
          ...sentReferences(sentDraftEntries(draft.entries)) }));
    } else if (message.trim().length > 0) {
      onSend(message.trim(), () => {
        setMessage("");
        picker.clear();
      }, undefined, recorded, picker.selected.length === 0 ? undefined
        : { references: picker.selected, unavailable: picker.clear });
    }
  };

  // At the end of the save, the waiting message goes with the new context. When the save ends in a problem, another
  // reason blocks a send, or the author selected another Conversation, the wait ends with no send, and the message
  // stays in the input.
  const sendAfterSave = (send: WaitingSend) => {
    onSend(send.text, () => {
      // The selected Skills are the Skills of this message, because the picker added none since the send.
      picker.clear();
      // A draft that the author changed since the send stays in the input, also a change of white space only.
      if (latestMessage.current === send.draft) setMessage("");
    }, send.references, recorded, send.skills, { chosen: send.chosen });
  };
  useEffect(() => {
    if (waiting === undefined) return;
    const selected = waiting.selected() && sameSelection(waiting.selection, current);
    if (context?.canSubmit !== true && canWait && selected) return;
    setWaiting(undefined);
    if (context?.canSubmit === true && !active && selected) sendAfterSave(waiting);
  }, [waiting, context?.canSubmit, canWait, active, current]);

  return <div className="composer-dock">
    {picker.list}
    {choice.menu}
    <form className="composer" data-writing-assistant-composer="" onSubmit={(event) => {
      event.preventDefault();
      submit();
    }}>
      {(draft.entries.length === 0 && picker.selected.length === 0) || context === undefined ? null
        : <ul className="composer-references">
        {draft.entries.map((entry) => <li key={entry.key} data-selection-reference-label={draftLabels([entry])[0]}>
          {/* The text of a heading can be long, so only that part has an ellipsis. */}
          <span className="reference-label">{entry.label.part.kind === "heading"
            ? <>{entry.label.chapter}（小标题「<span className="reference-heading">{entry.label.part.text}</span>」
              {entry.label.candidate === true ? "的修改建议" : ""}）</>
            : draftLabels([entry])[0]}</span>
          <button type="button" aria-label="移除引用" data-remove-selection-reference=""
            onClick={() => removeDraftReference(context.scope, entry.key)}><RemoveSymbol /></button>
        </li>)}
        {picker.selected.map((skill) => <li key={`$${skill.name}`} data-skill-chip={skill.name}>
          <SkillSymbol />
          <span className="reference-label">{skill.name}</span>
          <button type="button" aria-label="移除技能" data-remove-skill=""
            onClick={() => picker.remove(skill.name)}><RemoveSymbol /></button>
        </li>)}
      </ul>}
      <textarea name="assistant-message" aria-label="给写作助手的消息" rows={2} maxLength={4000}
        {...picker.field}
        // Enter and Cmd+Enter (Ctrl+Enter) send the message, and Shift+Enter adds a line (ADR 0108 section 1). An
        // Enter adds no line also when the composer cannot send. The key goes to an open picker or an input method.
        // Alt+Enter is not a send key.
        onKeyDown={(event) => {
          picker.field.onKeyDown(event);
          if (event.defaultPrevented || event.key !== "Enter" || event.shiftKey || event.altKey
            || composing(event)) return;
          event.preventDefault();
          // Enter does not pause a Run, because the field has no message.
          if (message.trim().length > 0) submit();
        }}
        value={message} onChange={(event) => {
          setMessage(event.currentTarget.value);
          picker.edited(event.currentTarget.value, event.currentTarget.selectionStart);
          edited.current = true;
          if (context !== undefined) clearResendRunControl(context.scope);
        }}
        // A paste of a copy from the editor adds its references. Other data pastes as text.
        onPaste={(event) => {
          const data = event.clipboardData.getData(REFERENCE_CLIPBOARD_TYPE);
          if (context !== undefined && data.length > 0 && pasteReferences(context.scope, data)) event.preventDefault();
        }}
        placeholder="给写作助手发消息…" />
      <div className="composer-controls">
        {choice.button}
        <div className="composer-actions">
          {active && context !== undefined ? <button className="cancel-run-button" type="button"
            data-cancel-agent-run="" disabled={!cancellable} onClick={() => {
              if (cancellable) void submitControl(freezeRunControl(context, run, { kind: "cancel" }));
            }}>停止</button> : null}
          <button className="send-button" type="submit" aria-label={pause ? "暂停" : "发送"}
            disabled={!enabled || (!pause && message.trim().length === 0)}>
            {pause ? <PauseSymbol /> : <SendSymbol />}
          </button>
        </div>
      </div>
    </form>
  </div>;
}
