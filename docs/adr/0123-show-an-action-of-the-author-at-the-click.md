# Show an Action of the Author at the Click

On 2026-12-15 the author decided that a page shows an action of the author at the click, and shows a problem as a failure after it: "只要用户点了就应该发送，立即显示发送，如果有任何问题再失败，同类问题都是这个逻辑的". A wait for one Server answer before the page changes feels slow, and the page already has the data of the result, so the page shows that result at once and keeps each request as before. The rule is for each action of the author, in four steps: the send of the writing assistant ([#2293](https://github.com/FrankQDWang/StoryOS/issues/2293)); the commands of the manuscript tree and the Project title; reject and withdraw of a Proposal, the Project instruction, a Memory entry, and the start sentence of an Undo; and accept of a Proposal, which has its own design.

## Rules

1. When the page has the data of the result of an action of the author, the page shows the result at the click, before a Server answer.
2. When the content of the result comes from the Server, the page shows at the click that the action started.
3. The requests do not change: the same requests, in the same order, with the same bodies, the same Command Challenge, and the same idempotency key. The Server and the contracts do not change.
4. When a request fails or the Server refuses the command, the page shows the state from before the click and one sentence. No text of the author is lost: text that the action took from an input goes back into that input.
5. When the result is not known (no answer), the paths for a result that is not confirmed stay as before.
6. While the page shows a result that the Server did not confirm, a second action on the same object waits, as before.
7. A reload before the Server has the command gives the state from before the click, as before.
8. The page shows no new mark, label, or control for a result that waits for its answer.

## Consequences

- The writing assistant shows the exchange of a send from the click to the store of its request record from the request record module (`apps/web/src/assistant-request-record.ts`), which owns each end of a send. The record is stored at the same moment as before, and the references leave the stored draft only at the admission, so a reload keeps them.
- At no answer of the command, the message, its references, and its Skills also go back into the composer, because before this rule they never left it. When the module already applied an answer of the Run of the send, the Run exists, so nothing goes back. At a refusal of the Skills, the Skills do not go back, because the Server said that they are not available.
- A message that waits for the automatic save shows its exchange at the click. When an open of a Conversation or `新对话` removes that exchange, the module tells the composer at that moment, and the message, its references, and its Skills go back.
- The manuscript tree shows a rename, a move, a create, and a delete of a Chapter or a Volume from one record (`apps/web/src/tree-change.ts`, [#2294](https://github.com/FrankQDWang/StoryOS/issues/2294)). The tree read that started after the answer ends the record. A tree read that started after the click and answers before the command changes no shown row, because it can already have a created item. While the record exists, no other tree command sends a request.
- An Accept of a Proposal shows its accepted form at the click ([#2296](https://github.com/FrankQDWang/StoryOS/issues/2296)), by the decision of the author of 2026-12-15 (option A, "A 先显示暂只读"). The page shows the Blocks that the Server installs: a replacement shows each part of its candidate text as text of the Chapter (the first part in its Block, and each later part as a paragraph after it), and a removal shows no Block, with no card. The form is a decoration over the document (`apps/web/src/accepted-at-click.ts`), so the document, the Local Edit Journal, the character count, and the base keep the saved text until the install of the new state. While a Block is held, the whole editor takes no input and no other decision starts, because the document has the earlier text under the held form. An Acceptance that is not applied shows the candidate again at its answer. A `conflicted` or `invalid` answer then shows its sentence as the sentence of a refused click. An applied Acceptance keeps the accepted form until the editor shows a Revision other than the Revision of the click, or the Revision of the answer, also when the reopen fails, so the earlier text does not come back. The retry of the card and the retry of the status line show the same form at the click. The status line cannot read the Operations of its stored command, so its retry shows the form only when they are certain (one candidate waits for the retry, or the group is atomic); else it shows the page of `main` at the click.

## Options that the author did not select for an Accept

- B: input in the accepted text at once, sent after the Acceptance. After a refusal, that input has no base and can go only to Local Recovery, and it changes the Local Edit Journal and the base rules of the Editor Session.
- C: no change: the page shows the result only after the answer.
