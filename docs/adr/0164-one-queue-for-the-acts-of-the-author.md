# One Queue for the Acts of the Author

Each act of the author that shows at the click ([ADR 0123](0123-show-an-action-of-the-author-at-the-click.md)) was a guess of the page about the Server, with its own compare after the answer, so each pair of acts got its own wait rule, and some acts were dropped with no sentence. On 2026-12-26 the author decided that the page has one queue for these acts (`apps/web/src/author-queue.ts`): it keeps what the Server said last (`confirmed`) and the acts that are not confirmed (`entries`), and it shows the first with the second on it. The order of the presses is then the order of the requests, and a pair of acts needs no rule of its own.

## Rules

1. One request is in flight at a time. A kind of act of the tree (`apps/web/src/tree-acts.ts`) gives four functions: `apply`, `done`, `fits`, and `request`. The state after an answer is `apply` with the tree revision of that answer. `apply` on a state that has the act changes nothing.
2. A request gets the revision that `confirmed` has directly before its send. An act whose target is not as the author saw it (`fits`) sends nothing and ends with a sentence.
3. When an entry fails, each entry that was made on its result ends too, and each other entry goes on. A rename needs the earlier renames of its target. An act that names the item of a create that waits needs that create. When the create fails, only the create has a sentence. A create of a Chapter that ends so gets its form back with the title, at the end of its Volume. A create whose item the author deleted already ends with no form and no sentence.
4. After a refusal, a conflict, or an act that got no answer, the page reads the Server state, and then the act ends. Each later entry that does not fit that state ends at the same moment, before the page shows it.
5. After no answer, the same request goes again with the same key and a time limit of 60 s in place of 10 s. After that, an act that is not text leaves the queue. When the read of rule 4 comes, the same request goes one more time, because only its answer has the Author Action. With no answer again, the read tells whether the Server has the act (`done`). After a failed read, the act ends as not done. Each command is one request ([ADR 0165](0165-admit-each-command-with-no-command-challenge.md)), so one act holds the queue for 130 s and the read at most: 10 s, 60 s, the read, and 60 s. The read has three tries of 10 s, so it takes 31.5 s at most.
6. An act that the new state has already leaves with no sentence, also when an entry that it needs failed, because each sentence would then be false.
7. A read that started before the last landing does not replace `confirmed`. No read replaces it during a request. The landing, or the read after a failure, follows. When the text is a kind of the queue, this rule must ask only for a request on the same object. A stored answer with an older tree revision than `confirmed` gives its Author Action, and it does not change `confirmed`.
8. The view that shows the page gives the steps around a command: the workspace saves the text before a delete and opens the Project after it. The next entry goes after these steps, also when one of them fails. A step waits only for work that is not in the queue, because an entry behind it would wait for it.
9. What belongs to the page at the end of an act goes to the view that shows at that moment: the Author Action, the tree read, and the end of the shown work. Only what belongs to the form of the press stays with the press: its sentence and its typed title.
10. When an act got no answer at all, its form keeps the request. An Enter with the same title sends it again with its key, and no compare with `confirmed` ends it, because only the Server knows its result.

11. The tries of rule 5 are one function (`apps/web/src/command-tries.ts`). 接受, 拒绝, and 撤回 use it too, with the read of their Proposal.
12. 接受, 拒绝, and 撤回 are entries of the queue too (#2712). More than one of them waits, also of one Proposal and also between commands of the tree. An entry has what the page showed at the press: the parts, their texts, their cards, and the Proposal. While it waits, its parts are away and the text of 接受 shows ([ADR 0123](0123-show-an-action-of-the-author-at-the-click.md)). It has no function of rule 1: the editor part that shows at its turn saves the text, reads the Proposal when it does not have the latest one, compares it with the press, and sends the command. The next entry goes after the page shows the answer, also in a new editor part. The open of the Project after a decision has the time of one send (rule 5), because each entry waits for it.
13. When a decision gets no answer and the read after it fails too, each decision that waits behind it ends with the same sentence, and nothing of it goes, because each one can wait as long. The commands of the tree behind it go on. Each other failure ends only its own decision, also a read that the Server refuses.
14. A decision whose Chapter the page does not show at its turn ends, and nothing of it goes. A press of ⌘Z for a decision that ends with no result ends too: it takes no earlier act back.
15. On 2026-12-27 the author decided that only the accepted paragraph takes no input while a 接受 waits (#2712). At 拒绝 and 撤回 no paragraph closes. A decision needs the text from before its turn. A letter after that waits in the owner of the texts until the end of the decision, and it goes on the text that the page has then. The applied answer goes into the editor part of the page. It waits for the end of an open composition of an input method, and the caret and the selection stay. Without the state of the Editor Session in the answer, and after a failure, the page opens the Project again, by the same rule: the next editor part takes the caret. A caret whose paragraph left goes to the end of the nearest paragraph before it, as after a Block Join ([ADR 0116](0116-let-a-proposal-operation-remove-its-block.md)).

The other kinds are the commands of the manuscript tree: the rename, the move, the delete, and the create of a Chapter or a Volume. A move names its neighbour and not a number, so an earlier act does not change its result. The page makes the ids of a new item at the press. So the new row is a full row at once: the author can rename, move, and delete it and create an item beside it before the answer, and each of these acts goes after the create. A tree read that has the id tells that the create applied. An Enter with another title in the form of a create with no answer makes new ids, because the Server can still apply the first one. The queue waits for an Author Undo that shows.

A request can give the id of a new Volume, or one object with the ids of a new Chapter and its first paragraph (#2676). Each one is a UUIDv7. When the request has none, the Server makes them, so an earlier page still works. The two ids of a Chapter are one object, so that no request gives only one of them. An id that the Project already has, also of a deleted item, gives `409 identity_exists`. This refusal comes before the Admission, because no new try with the same id can succeed, and a refusal in a Receipt would need a new stored reason. The Server does not look at another Project or User, whose rows can have the same id.

## Considered Options

- One more rule for each pair of acts. Rejected: an inventory of 2026-12-26 counted 115 wait rules and 37 mechanisms, and 21 of these mechanisms hold only an order.
- A library for the state of the Server. Rejected: it has no order between acts on different objects, and the page has few kinds.

## Consequences

- After a refused rename, a second name typed for the same Chapter stays in the field and needs one more Enter, because it needs the first one (rule 3).
- Limits, with no fix:
  - The sentence of a failed rename goes with its row when the read shows that another browser deleted the Chapter.
  - A command that the Server applies after the read of rule 5 shows only at the next read.
  - An act that is not done is lost at a reload, as before.
  - In a Project with no Chapter, no form of a new Chapter opens during the create of the first one, and the tree takes no command during an Undo.
  - A delete reads no tree before its command. When another browser changed the tree, the delete fails with its sentence, and the next one goes on the new tree.
  - The sentence of a command that fails after the change between the workspace and the view with no Chapter is lost, and with it the title of a create. The tree shows the state of the Server.
  - A click on a Chapter does nothing while a delete waits, and a new Chapter does not open then. That click is a choice too, so a new Chapter whose Enter came before the click does not open after the delete.
  - A create with no answer, then another command, and then an Enter in its form shows that the tree changed, when the Server does not have the create. The next Enter works.
  - The open of the Project after a delete, and after each command in the view with no Chapter, has no time limit, so a read with no answer holds the queue.
  - The save and the read before a decision have no time limit, so one with no answer holds the queue.
  - An open composition holds the queue at the answer of a decision, so the next decision, a command of the tree, and ⌘Z wait for its end.
  - ⌘Z during a decision waits for its end, also for a letter in another paragraph.
  - The candidate text of another card takes no letter from the press of a decision to its answer, because the Server takes such a letter only with the open Proposals of that moment.
  - A letter in the paragraph of a 拒绝 or a 撤回 goes into 本地恢复内容 when the Server does not apply that decision, because the paragraph has an open candidate again.
  - ⌘Z directly after two creates, before the first new Chapter is open, can show a false sentence that a Chapter did not open. The tree and the open Chapter are correct.
  - In a Project with no Chapter, a conflict after another tab made the first Chapter leaves the view with no form of a new item until a reload.
  - A waiting delete that a read shows as done leaves the editor on the earlier base until the next command that changes the Chapter.
  - A read that comes during a request is dropped, also when it has a change of another browser. The next read shows that change.
  - A throw in the function that an entry calls at its end does not stop the queue, but a later entry that ends at the same moment then gives no sentence. No such function throws.
