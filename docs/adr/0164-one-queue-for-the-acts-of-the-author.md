# One Queue for the Acts of the Author

Each act of the author that shows at the click ([ADR 0123](0123-show-an-action-of-the-author-at-the-click.md)) was a guess of the page about the Server, with its own compare after the answer, so each pair of acts got its own wait rule, and some acts were dropped with no sentence. On 2026-12-26 the author decided that the page has one queue for these acts (`apps/web/src/author-queue.ts`): it keeps what the Server said last (`confirmed`) and the acts that are not confirmed (`entries`), and it shows the first with the second on it. The order of the presses is then the order of the requests, and a pair of acts needs no rule of its own.

## Rules

1. One request is in flight at a time. A kind of act gives four functions: `apply`, `fits`, `request`, and `land`. `apply` on a state that has the act changes nothing.
2. A request gets the revision that `confirmed` has directly before its send. An act whose target is not as the author saw it (`fits`) sends nothing and ends with a sentence.
3. An entry names the entries that it needs. When one of them fails, it ends too. Each other entry goes on.
4. After a refusal, a conflict, or an act that got no answer, the page reads the Server state, and then the act ends. Each later entry that does not fit that state ends at the same moment, before the page shows it.
5. After no answer, the same request goes again with the same key and a time limit of 60 s in place of 10 s. After that, an act that is not text leaves the queue: the read tells whether the Server has it. After a failed read, the act ends as not done.
6. An act that the new state has already leaves with no sentence, also when an entry that it needs failed, because each sentence would then be false.
7. A read that started before the last landing does not replace `confirmed`.

The first kind is the rename of a Chapter. The other commands of the tree keep the wait of ADR 0123 until they are kinds: they start only when the queue is empty, and the queue waits for them and for an Author Undo that shows.

## Considered Options

- One more rule for each pair of acts. Rejected: an inventory of 2026-12-26 counted 115 wait rules and 37 mechanisms, and 21 of these mechanisms hold only an order.
- A library for the state of the Server. Rejected: it has no order between acts on different objects, and the page has few kinds.

## Consequences

- After a refused rename, a second name typed for the same Chapter stays in the field and needs one more Enter, because it needs the first one (rule 3).
- Limits, with no fix:
  - The sentence of a failed rename goes with its row when the read shows that another browser deleted the Chapter.
  - A command that the Server applies after the read of rule 5 shows only at the next read.
  - An act that is not done is lost at a reload, as before.
  - A create that waits for a rename goes after a second rename, until it is a kind.
  - A landing can put its revision over a later read when another browser changed the tree. The next read corrects it.
  - `Escape` in the form of a rename does nothing while a move of the same row waits, and a blur then sends the typed name.
  - A throw in the function that an entry calls at its end stops the queue. No such function throws.
  - A rename of the first Chapter of a Project that goes before the first tree read of the workspace gets a conflict and shows its sentence, because the landing of the create keeps the tree revision of before the create. A create that is a kind lands with the revision of its answer.
