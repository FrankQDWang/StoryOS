import { Node as TiptapNode, type Editor } from "@tiptap/core";
import { DOMSerializer, Fragment, Mark, type Node as ProseMirrorNode } from "@tiptap/pm/model";
import { Plugin, TextSelection, type Transaction } from "@tiptap/pm/state";

import { heldBlocksPlugin, isHeld, keptPlaceKey, keptPlacePlugin, placeAfter } from "./accepted-at-click.ts";
import { type Place, positionOf } from "./kept-caret.ts";
import { contiguousUtf16Replace } from "./manuscript-doc.ts";
import { proposalChangeMarks } from "./proposal-change-marks.ts";
import { focusIsFree } from "./tree-change.ts";
import { decisionSymbol } from "./ui-symbols-dom.ts";
import type { CardAtClick } from "./waiting-cards.ts";

export type BlockProposalProjection = {
  proposalId: string;
  operationId: string;
  revisionId: string;
  blockId: string;
  sourceRunId: string;
  sourceDecisionId: string;
  text: string;
  eligible: boolean;
  candidateEditable?: boolean;
  rejectEligible?: boolean;
  earlierBase?: boolean;
  withdrawEligible?: boolean;
  copyEligible?: boolean;
  /** The Proposal is a Reversal Proposal. */
  reversal?: boolean;
  /** The buttons that show disabled until the page can take a decision. */
  waits?: CardAtClick | undefined;
  conditionKind?: string;
  validity?: string;
  sessionEligible?: boolean;
  expectedHeads: string[];
  localPending?: boolean;
  pendingOperationIds?: string[];
  /** Each decision on one part of an `atomic` Proposal selects all of its pending Operations (ADR 0071). */
  atomicBundle?: boolean;
  /** The Operation removes its Block (ADR 0116): the card has the sentence and the explanation, and no candidate. */
  removal?: boolean;
  explanation?: string;
  focused?: boolean;
  /** The reason of an input that the editor refused in the Block of the candidate (ADR 0125), or in the candidate. */
  inputRefused?: string;
};

/**
 * `texts`: the candidate text of each covered Operation at the press (#2541), when the control shows a candidate.
 * `otherParts`: at the release, the control covered another set of Operations than at the press.
 */
export type DecisionTarget = { proposalId: string; operationId: string; revisionId: string;
  texts?: Readonly<Record<string, string>>; operationIds?: readonly string[] | undefined; otherParts?: boolean };

/** The reason of an input that the editor refused in a paragraph with an open candidate (ADR 0125). */
export const CANDIDATE_INPUT_REFUSED = "请先接受或拒绝。";
/** The reason of a refused input in a candidate while text of the Chapter waits for its save (#2561). */
export const CANDIDATE_WAITS_FOR_CHAPTER = "稿件还没有保存好，这次没有修改。";

const PROPOSAL_ATTRIBUTES = [
  "proposalId", "operationId", "revisionId", "blockId", "sourceRunId",
  "sourceDecisionId", "eligible", "expectedHeads",
  "rejectEligible", "earlierBase", "withdrawEligible",
  "copyEligible", "waits", "conditionKind", "validity", "sessionEligible",
  "candidateEditable", "focused", "pendingOperationIds", "atomicBundle", "removal", "explanation", "inputRefused",
  "firstLine",
] as const;

export function candidateNodes(doc: ProseMirrorNode): ProseMirrorNode[] {
  const nodes: ProseMirrorNode[] = [];
  doc.descendants((node) => {
    if (node.type.name === "blockProposal") nodes.push(node);
  });
  return nodes;
}

/** The cards that do not stand after their Block. An Author Undo gives back a card whose Block the document does not have. */
function strayCards(doc: ProseMirrorNode): ReadonlySet<string> {
  const stray = new Set<string>();
  let blockId: unknown;
  doc.forEach((node) => {
    if (node.type.name !== "blockProposal") blockId = node.attrs.id;
    else if (node.attrs.blockId !== blockId) stray.add(nodeKey(node));
  });
  return stray;
}

export function capturedCandidateEdit(previous: ProseMirrorNode, next: ProseMirrorNode) {
  const before = candidateNodes(previous);
  const after = candidateNodes(next);
  const stray = strayCards(previous);
  if (before.length !== after.length || [...strayCards(next)].some((key) => !stray.has(key))) return { valid: false as const };
  const currentById = new Map(after.map((node) => [`${node.attrs.proposalId}:${node.attrs.operationId}`, node]));
  if (currentById.size !== after.length) return { valid: false as const };
  let changed: { proposal: BlockProposalProjection; priorText: string;
    from: number; to: number; text: string; resultingBody: string } | undefined;
  for (const node of before) {
    const current = currentById.get(`${node.attrs.proposalId}:${node.attrs.operationId}`);
    if (current === undefined || PROPOSAL_ATTRIBUTES.some((key) =>
      JSON.stringify(node.attrs[key]) !== JSON.stringify(current.attrs[key]))) {
      return { valid: false as const };
    }
    if (node.textContent === current.textContent) continue;
    if (changed !== undefined) return { valid: false as const };
    const replacement = contiguousUtf16Replace(node.textContent, current.textContent);
    if (replacement === undefined) return { valid: false as const };
    changed = {
      proposal: {
        proposalId: node.attrs.proposalId as string,
        operationId: node.attrs.operationId as string,
        revisionId: node.attrs.revisionId as string,
        blockId: node.attrs.blockId as string,
        sourceRunId: node.attrs.sourceRunId as string,
        sourceDecisionId: node.attrs.sourceDecisionId as string,
        text: current.textContent,
        eligible: node.attrs.eligible as boolean,
        candidateEditable: (node.attrs.candidateEditable ?? node.attrs.eligible) as boolean,
        rejectEligible: node.attrs.rejectEligible as boolean,
        earlierBase: node.attrs.earlierBase as boolean,
        withdrawEligible: node.attrs.withdrawEligible as boolean,
        copyEligible: node.attrs.copyEligible as boolean,
        conditionKind: node.attrs.conditionKind as string,
        validity: node.attrs.validity as string,
        sessionEligible: node.attrs.sessionEligible as boolean,
        expectedHeads: node.attrs.expectedHeads as string[],
      },
      priorText: node.textContent,
      ...replacement,
    };
  }
  return { valid: true as const, edit: changed };
}

/**
 * Gives the editor the cards `proposals`. With `showsChange`, the caret goes to the end of the text that changed in a
 * card, and it comes into view, as after an undo of the text of the Chapter. `returned` has the Blocks that an Author Undo
 * gives back and that the document does not have, each with the Block before it: their cards show there.
 */
export function projectBlockProposals(editor: Editor, proposals: readonly BlockProposalProjection[], showsChange = false,
  returned: ReadonlyMap<string, string | undefined> = new Map()): void {
  const schema = editor.state.schema;
  const candidateType = schema.nodes.blockProposal;
  if (candidateType === undefined) return;
  const existing = new Map(candidateNodes(editor.state.doc).map((node) =>
    [`${node.attrs.proposalId}:${node.attrs.operationId}`, node]));
  const byBlock = new Map<string | undefined, BlockProposalProjection[]>();
  for (const proposal of proposals) {
    let place: string | undefined = proposal.blockId;
    while (place !== undefined && returned.has(place)) place = returned.get(place);
    const items = byBlock.get(place) ?? [];
    items.push(proposal);
    byBlock.set(place, items);
  }
  // The cards at one Block of the document go in the order of the text: its own ones, and then those of the Blocks after it.
  const order = [...returned.keys()];
  for (const items of byBlock.values()) items.sort((left, right) => order.indexOf(left.blockId) - order.indexOf(right.blockId));
  const next: ProseMirrorNode[] = [];
  let changed: { key: string; offset: number } | undefined;
  const show = (node: ProseMirrorNode | undefined) => {
    for (const proposal of byBlock.get(node?.attrs.id as string | undefined) ?? []) {
      const current = existing.get(`${proposal.proposalId}:${proposal.operationId}`);
      const text = !proposal.localPending && current?.attrs.revisionId === proposal.revisionId
        ? current.textContent : proposal.text;
      const attrs = {
        proposalId: proposal.proposalId,
        operationId: proposal.operationId,
        revisionId: proposal.revisionId,
        blockId: proposal.blockId,
        sourceRunId: proposal.sourceRunId,
        sourceDecisionId: proposal.sourceDecisionId,
        eligible: proposal.eligible,
        candidateEditable: proposal.candidateEditable ?? proposal.eligible,
        rejectEligible: proposal.rejectEligible ?? false,
        earlierBase: proposal.earlierBase ?? false,
        withdrawEligible: proposal.withdrawEligible ?? false,
        copyEligible: proposal.copyEligible ?? false,
        waits: proposal.waits ?? null,
        conditionKind: proposal.conditionKind ?? "absent",
        validity: proposal.validity ?? "",
        sessionEligible: proposal.sessionEligible ?? false,
        expectedHeads: proposal.expectedHeads,
        pendingOperationIds: proposal.pendingOperationIds ?? [],
        atomicBundle: proposal.atomicBundle ?? false,
        removal: proposal.removal ?? false,
        explanation: proposal.explanation ?? "",
        focused: proposal.focused ?? false,
        inputRefused: proposal.inputRefused ?? "",
        // The first line of the target Block, which an Acceptance keeps (ADR 0126): none for a small heading, and null
        // for a paragraph that follows the default of the Project.
        firstLine: node?.type.name === "heading" ? "none" : node?.attrs.firstLine ?? null,
      };
      const card = candidateType.create(attrs, text.length ? schema.text(text) : undefined);
      next.push(card);
      const change = current === undefined || current.textContent === text ? undefined
        : contiguousUtf16Replace(current.textContent, text);
      if (showsChange && change !== undefined) changed = { key: nodeKey(card), offset: change.from + change.text.length };
    }
  };
  show(undefined);
  editor.state.doc.forEach((node) => {
    if (node.type.name === "blockProposal") return;
    next.push(node);
    show(node);
  });
  const doc = editor.state.doc;
  const wanted = doc.copy(Fragment.fromArray(next));
  if (wanted.eq(doc)) return;
  const transaction = editor.state.tr;
  // The card whose button has the focus goes away with it, so the author goes on in the text.
  const pressed = document.activeElement?.closest<HTMLElement>("[data-proposal-operation-id]");
  const operation = changed === undefined && pressed != null && editor.view.dom.contains(pressed)
    ? pressed.dataset.proposalOperationId : undefined;
  const pressedCard = (of: ProseMirrorNode) => operation === undefined ? undefined
    : of.content.content.find(({ attrs }) => attrs.operationId === operation);
  const leaving = pressedCard(wanted) === undefined ? pressedCard(doc)?.attrs.blockId as string | undefined : undefined;
  // A replacement of the full document moves the caret to the end. An attribute change must not move it.
  if (sameShape(doc, wanted)) changeMarkup(transaction, doc, wanted, -1);
  else {
    const { anchor, head } = editor.state.selection;
    const [from, to] = [changed ?? blockPlace(doc, anchor), changed ?? blockPlace(doc, head)];
    transaction.replaceWith(0, doc.content.size, wanted.content);
    let left: Place | undefined;
    /** The caret stays at its offset in its Block or candidate. With no card, it goes where an ordinary editor puts it. */
    const mapped = (place: ReturnType<typeof blockPlace>, position: number) => {
      const found = placeOf(transaction.doc, place);
      const { parent } = doc.resolve(position);
      const block = found === undefined && parent.type.name === "blockProposal" ? String(parent.attrs.blockId) : leaving;
      if (block === undefined) return found;
      left = placeAfter(editor.state, block);
      return positionOf(transaction.doc, left);
    };
    const [mappedFrom, mappedTo] = [mapped(from, anchor), mapped(to, head)];
    if (left !== undefined && isHeld(editor.state, left.owner)) transaction.setMeta(keptPlaceKey, { place: left });
    if (mappedFrom !== undefined && mappedTo !== undefined) {
      transaction.setSelection(TextSelection.create(transaction.doc, mappedFrom, mappedTo));
    }
  }
  transaction.setMeta("storyos.hydrate", true);
  transaction.setMeta("addToHistory", false);
  // The view scrolls only to a caret that has the focus.
  if (changed !== undefined && focusIsFree()) editor.view.focus();
  editor.view.dispatch(changed === undefined ? transaction : transaction.scrollIntoView());
  if (leaving !== undefined) {
    dropHeldKey();
    editor.view.focus();
  }
}

/** The key that pressed the button can still be down. Its repeats do not go into the text. */
function dropHeldKey(): void {
  const drop = (event: KeyboardEvent) => {
    if (event.type === "keydown" && event.repeat) {
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    for (const kind of ["keydown", "keyup"] as const) document.removeEventListener(kind, drop, true);
  };
  for (const kind of ["keydown", "keyup"] as const) document.addEventListener(kind, drop, true);
}

/** The identity of a top-level node: the ID of a manuscript Block, or the Proposal Operation of a candidate. */
function nodeKey(node: ProseMirrorNode): string {
  return node.type.name === "blockProposal" ? `candidate:${node.attrs.proposalId}:${node.attrs.operationId}`
    : `block:${node.attrs.id}`;
}

/** The top-level node of `position` and the offset in its text, or none for a position between nodes. */
function blockPlace(doc: ProseMirrorNode, position: number): { key: string; offset: number } | undefined {
  const resolved = doc.resolve(position);
  return resolved.depth < 1 ? undefined : { key: nodeKey(resolved.node(1)), offset: position - resolved.start(1) };
}

/** The position of `place` in `doc`, or none when its node is not in `doc`. */
function placeOf(doc: ProseMirrorNode, place: { key: string; offset: number } | undefined): number | undefined {
  let found: number | undefined;
  doc.forEach((node, position) => {
    if (found === undefined && place !== undefined && nodeKey(node) === place.key) {
      found = position + 1 + Math.min(place.offset, node.content.size);
    }
  });
  return found;
}

function sameShape(current: ProseMirrorNode, wanted: ProseMirrorNode): boolean {
  if (current.type !== wanted.type || !Mark.sameSet(current.marks, wanted.marks)) return false;
  if (current.isText) return current.text === wanted.text;
  return current.childCount === wanted.childCount
    && Array.from({ length: current.childCount }, (_, index) => index)
      .every((index) => sameShape(current.child(index), wanted.child(index)));
}

function changeMarkup(transaction: Transaction, current: ProseMirrorNode, wanted: ProseMirrorNode,
  position: number): void {
  if (position >= 0 && !current.isText && !current.hasMarkup(wanted.type, wanted.attrs, wanted.marks)) {
    transaction.setNodeMarkup(position, undefined, wanted.attrs, wanted.marks);
  }
  current.forEach((child, offset, index) => {
    changeMarkup(transaction, child, wanted.child(index), position + 1 + offset);
  });
}

const drawCard = (node: ProseMirrorNode) =>
  DOMSerializer.fromSchema(node.type.schema).serializeNode(node.type.create(node.attrs)) as HTMLElement;

// Each part has one class, and `renderHTML` gives the parts in one order. A part that stays keeps its element (#2541).
function takeOver(shown: Element, drawn: Element): void {
  // The class does not change, and the editor adds the class of a landing mark to the card.
  for (const name of shown.getAttributeNames()) {
    if (name !== "class" && !drawn.hasAttribute(name)) shown.removeAttribute(name);
  }
  for (const { name, value } of drawn.attributes) if (name !== "class") shown.setAttribute(name, value);
  // The editor owns the candidate text.
  if (drawn.matches(".block-proposal-text")) return;
  if (!drawn.matches(".block-proposal, .proposal-actions")) {
    if (shown.innerHTML !== drawn.innerHTML) shown.replaceChildren(...drawn.childNodes);
    return;
  }
  const parts = [...drawn.children];
  for (const part of [...shown.children]) {
    if (!parts.some(({ className }) => className === part.className)) part.remove();
  }
  let at = shown.firstElementChild;
  for (const part of parts) {
    if (at?.className === part.className) {
      takeOver(at, part);
      at = at.nextElementSibling;
    } else shown.insertBefore(part, at);
  }
}

// Not `addNodeView`: TipTap gives new functions when React shows the editor, and the editor then draws the full text again.
const keptCards = new Plugin({ props: { nodeViews: { blockProposal: (node) => {
  let shown = node;
  const dom = drawCard(node);
  return { dom, contentDOM: dom.querySelector<HTMLElement>(".block-proposal-text")!, update: (next) => {
    if (nodeKey(next) !== nodeKey(shown) || next.attrs.removal !== shown.attrs.removal) return false;
    if (next.attrs !== shown.attrs) takeOver(dom, drawCard(next));
    shown = next;
    return true;
  } };
} } } });

export const blockProposalDecoration = TiptapNode.create({
  name: "blockProposal",
  group: "block",
  content: "text*",
  // A candidate keeps its line break characters when the editor reads it from the page (#1894).
  whitespace: "pre",
  selectable: false,
  isolating: true,
  addAttributes() {
    return Object.fromEntries(PROPOSAL_ATTRIBUTES.map((key) => [key, { default: null }]));
  },
  parseHTML() {
    return [{ tag: "div[data-proposal-id]" }];
  },
  addProseMirrorPlugins() {
    return [keptCards, proposalChangeMarks(), heldBlocksPlugin(), keptPlacePlugin()];
  },
  renderHTML({ node }) {
    const waits = node.attrs.waits as CardAtClick | null;
    const disabled = waits === null ? {} : { disabled: "" };
    const eligible = waits?.accept === true || node.attrs.eligible === true;
    const rejectEligible = waits?.reject === true || node.attrs.rejectEligible === true;
    const withdrawEligible = waits?.withdraw === true || node.attrs.withdrawEligible === true;
    const copyEligible = node.attrs.copyEligible === true;
    const all = node.attrs.atomicBundle === true ? { "data-proposal-all": "" } : {};
    const removal = node.attrs.removal === true;
    return ["div", {
      class: removal ? "block-proposal block-proposal-removal" : "block-proposal",
      "data-proposal-focused": node.attrs.focused === true ? "true" : "false",
      "data-proposal-id": node.attrs.proposalId,
      "data-proposal-operation-id": node.attrs.operationId,
      "data-proposal-revision-id": node.attrs.revisionId,
      "data-proposal-source-run-id": node.attrs.sourceRunId,
      "data-proposal-source-decision-id": node.attrs.sourceDecisionId,
      "data-proposal-target-id": node.attrs.blockId,
      "data-proposal-eligibility": eligible && waits === null ? "eligible" : "ineligible",
      "data-proposal-validity": node.attrs.validity ?? "",
      "data-proposal-condition": node.attrs.conditionKind ?? "absent",
      "data-proposal-session": node.attrs.sessionEligible === true ? "eligible" : "ineligible",
      ...node.attrs.firstLine == null ? {} : { "data-first-line": node.attrs.firstLine },
      role: "group",
      "aria-label": removal ? "建议删除这一段" : eligible || rejectEligible ? "候选文字，尚未成为正文"
        : "候选文字，暂不可操作",
      ...(node.attrs.candidateEditable === true ? {} : { contenteditable: "false" }),
    }, ["p", { class: "block-proposal-text" }, 0],
    ...(removal ? [["p", { class: "block-proposal-removal-sentence", contenteditable: "false" }, "建议删除这一段"],
      ...(node.attrs.explanation ? [["p", { class: "block-proposal-explanation", contenteditable: "false" },
        node.attrs.explanation]] : [])] : []),
    ...(node.attrs.earlierBase === true ? [["p", { class: "block-proposal-earlier-base",
      "data-proposal-earlier-base": node.attrs.proposalId, contenteditable: "false" },
    removal ? "正文已变化。接受会删除这一段的当前文字。" : "正文已变化。接受会用候选文字替换目标的当前文字。"]] : []),
    ["div", { class: "proposal-actions", contenteditable: "false" },
    ...(eligible ? [["button", {
      type: "button",
      class: "block-proposal-accept",
      "data-proposal-accept": node.attrs.proposalId,
      ...all, ...disabled,
      contenteditable: "false",
    }, decisionSymbol("accept"), "接受"]] : []),
    ...(rejectEligible ? [["button", {
      type: "button", class: "block-proposal-reject",
      "data-proposal-reject": node.attrs.proposalId, ...all, ...disabled, contenteditable: "false",
    }, decisionSymbol("reject"), "拒绝"]] : []),
    ...(withdrawEligible ? [["button", {
      type: "button", class: "block-proposal-withdraw",
      "data-proposal-withdraw": node.attrs.proposalId, ...disabled, contenteditable: "false",
    }, "撤回"]] : []),
    ...(copyEligible ? [["button", {
      type: "button", class: "block-proposal-copy",
      "data-proposal-copy": node.attrs.proposalId, contenteditable: "false",
    }, "复制"]] : []),
    // A screen reader gets the sentence from the live region of the editor, one time for each card.
    ...(node.attrs.inputRefused ? [["span", { class: "block-proposal-input-refused",
      "data-proposal-input-refused": node.attrs.proposalId, "aria-hidden": "true" }, node.attrs.inputRefused]] : [])]];
  },
});
