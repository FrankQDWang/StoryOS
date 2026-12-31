import { createContext, useContext, useEffect, useSyncExternalStore } from "react";

import type { AgentRunResultInspect } from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import type { ServerActs } from "./chapter-edit-history.ts";
import type { ReplacementCards } from "./replacement-cards.ts";
import { replacementCounts, type ReplacementResult, waitingLine } from "./replacement-view.ts";
import "./replacement-card.css";
import { useReadOnlyTab } from "./read-only-line.tsx";
import { ToSymbol } from "./ui-symbols.tsx";

/** What the page gives to the cards of the replacements that the assistant suggests (ADR 0170). */
export interface ReplacementHost {
  cards: ReplacementCards;
  acts: ServerActs;
  /** The page cannot do the acts now, for example while a Chapter opens. */
  waits: boolean;
  /** The card whose drawer is open. */
  open: string | undefined;
  /** Opens the drawer of the card. */
  each: (toolCallId: string) => void;
  /** Closes the drawer of the card, or each drawer: the card is away, or it has no 逐处查看. */
  closes: (toolCallId?: string) => void;
  replace: (toolCallId: string) => void;
  refuse: (toolCallId: string) => void;
  /** Does one ⌘Z. */
  undo: (pressed: Element | null) => void;
}
export const Replacements = createContext<ReplacementHost | undefined>(undefined);

/** Why a card has no buttons: a newer card of the Conversation is for the same words, or its turn has a newer version. */
export type ClosedReplacement = "newer_card" | "newer_version";

/** The cards of the shown path with no buttons, from its turns in their order. */
export function closedReplacements(turns: readonly { results: readonly AgentRunResultInspect[] | undefined; newest: boolean }[]) {
  const closed = new Map<string, ClosedReplacement>();
  const cards = turns.flatMap(({ results, newest }) => (results ?? []).filter((result) => result.kind === "replacement")
    .map((result) => ({ id: result.tool_call_id, newest, words: result.pairs.map(({ text }) => text) })));
  cards.forEach(({ id, newest, words }, index) => {
    if (!newest) closed.set(id, "newer_version");
    else if (cards.slice(index + 1).some((later) => later.words.some((word) => words.includes(word)))) closed.set(id, "newer_card");
  });
  return closed;
}

const noChanges = () => () => {};

/**
 * The card of one replacement below its sentence (docs/design/ui-standards.md, "Writing assistant"). While it waits, or while
 * places stay after 替换, its counts are the ones of the manuscript of now. `result` gives the state of the read of the Run.
 */
export function ReplacementCard({ result, closed }: { result: ReplacementResult; closed: ClosedReplacement | undefined }) {
  const host = useContext(Replacements);
  const readOnly = useReadOnlyTab();
  const id = result.tool_call_id;
  useSyncExternalStore(host?.cards.subscribe ?? noChanges, () => host?.cards.version());
  const { places, waits } = host?.cards.of(id) ?? { places: undefined, waits: false };
  // 撤销 shows only until the next act of the author. Each letter is one, so only the card follows them.
  const undoes = useSyncExternalStore(host?.acts.subscribe ?? noChanges, () => host?.cards.of(id).undoes === true);
  const state = places?.state ?? result.state;
  const open = closed === undefined && (state === "waiting" || state === "partly_replaced");
  const cards = host?.cards;
  useEffect(() => { if (open) cards?.comes(id); }, [cards, id, open]);

  const now = places === undefined ? undefined : replacementCounts(places);
  const sum = (counts: readonly (number | string)[]) => counts.reduce<number>((total, count) => total + Number(count), 0);
  const replaced = places !== undefined && places.replaced_counts.length > 0 ? places.replaced_counts : result.counts;
  const counts = state === "waiting" && now !== undefined && closed === undefined ? now.pairs : state === "waiting" || state === "refused" ? result.counts : replaced;
  const none = state === "waiting" && now !== undefined && now.change + now.keep + now.unsure === 0;
  const rest = now === undefined ? "" : `还有 ${now.change} 处没换：${new Set(places!.chapters.flatMap(({ blocks }) =>
    blocks.filter((block) => block.held).map((block) => block.manuscript_block_id))).size === 1 ? "那一段" : "那几段"}有待处理的建议，接受或拒绝之后可以再换。`;
  const allHeld = now !== undefined && now.change > 0 && now.change === now.held;
  const line = closed === "newer_card" && state === "waiting" ? "已换成下面这一版。"
    : state === "refused" ? "没有替换。"
    : state === "waiting" ? closed !== undefined ? "" : none ? "全书已经没有这些词。" : now === undefined ? "" : `${waitingLine(now)}${allHeld ? rest : ""}`
    : `已替换 ${sum(replaced)} 处。${state === "partly_replaced" && open && (now?.change ?? 0) > 0 ? rest : ""}`;
  // The author can change a place only while the card waits or while places stay.
  const lists = open && host !== undefined && !none && (state === "waiting" || (now?.change ?? 0) > 0);
  const closes = host?.closes;
  useEffect(() => lists ? () => { closes?.(id); } : undefined, [closes, id, lists]);
  const change = now?.change ?? sum(result.counts);
  const off = waits || host?.waits === true || now === undefined || change === 0 || allHeld;
  // With no place to look at, the line stands in the foot beside 撤销.
  return <div className="replacement-card" data-replacement-card={id} data-replacement-state={closed ?? state} data-replacement-ended={lists || line === "" ? undefined : ""}
    onPointerEnter={() => { if (open) cards?.comes(id); }} onFocus={() => { if (open) cards?.comes(id); }}>
    <ul>
      {result.pairs.map((pair, index) => <li key={index}>
        <del>{pair.text}</del><ToSymbol /><ins>{pair.replacement}</ins><span>{counts[index]} 处</span></li>)}
    </ul>
    {line === "" ? null : <p role="status">{line}</p>}
    {!lists && !(undoes && !readOnly) ? null : <div className="replacement-foot">
      {lists ? <button type="button" className="replacement-each" data-replacement-each="" aria-haspopup="dialog" aria-expanded={host.open === id}
        onClick={() => { host.each(id); }}>逐处查看</button> : null}
      {readOnly || host === undefined ? null : <>
        {undoes ? <button type="button" data-replacement-undo=""
          onClick={(event) => { if (event.detail < 2) host.undo(document.activeElement); }}>撤销</button> : null}
        {!lists ? null : <>
          {state !== "waiting" ? null : <button type="button" data-replacement-refuse="" disabled={waits || host.waits}
            onClick={() => { host.refuse(id); }}>不换</button>}
          <button type="button" className="replacement-press" data-replacement-press="" disabled={off}
            onClick={() => { host.replace(id); }}>{replaceLabel(state, change)}</button></>}</>}
    </div>}
  </div>;
}

/** The label of the button of the card and of its drawer. */
export const replaceLabel = (state: ReplacementResult["state"], change: number): string =>
  change === 0 ? "全部替换" : state === "waiting" ? `替换 ${change} 处` : `替换剩下的 ${change} 处`;
