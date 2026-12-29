# Show an Action of the Author at the Click

On 2026-12-15 the author decided that the page shows an action of the author at the click, and shows a problem as a failure after it: "只要用户点了就应该发送，立即显示发送，如果有任何问题再失败，同类问题都是这个逻辑的". A wait for the Server feels slow, and the page already has the data of most results. When only the Server has the result, the page shows at the click that the action started. After a failure the page shows the state from before the click and one sentence, and text that the action took from an input goes back into it.

An Accept shows the accepted text at the click too. On 2026-12-27 the author decided that only the accepted paragraph takes no input until the answer, because the author writes on in the others.

## Considered options

- Input in the accepted paragraph at once. Not selected: after a refusal, that input has no base.
- No change for an Accept, so that its result shows after the answer. Not selected: the wait stays.

## Consequences

- No mark shows that a result waits for its answer.
- A decision on a Proposal is for the text that the author saw at the press. When the Server has another text, no command goes.
- The browser stores no record of a decision or of a command of the tree. One that did not reach the Server is lost at a reload.
