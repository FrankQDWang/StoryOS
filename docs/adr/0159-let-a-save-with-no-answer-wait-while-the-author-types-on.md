# Let a Save With No Answer Wait While the Author Types On

A save whose Command Challenge got no answer stopped the editor at the first pause, a lost request of a save waited for the end of its Challenge, and 240 inputs behind a save stopped the editor. In an ordinary editor, a lost network does not stop the author. The author decided on 2026-12-25 that a save with no answer is a wait: the input is safe in the browser, the author types on, and the page tries again by itself. Only an answer that refuses the text, or a browser that cannot keep it, stops the editor.

## Rules

1. No network, an HTTP 5xx, and an answer that is no JSON tell nothing about a save. The save stays 保存中, with no sentence and no new sign. This applies to the Command Challenge, to the request of the save, to the read of its outcome, to the read of the Editor Session after a repeated answer, and to the read of the Project Activity, whose stop also ends all input. An Activity answer with a part that is not a complete frame of the stream, for example a page of a proxy or a stream that was cut, is no answer. A complete frame with a wrong event stops the editor as before. Each other HTTP refusal of a Challenge stops the editor as before, and `429` has its own wait (ADR 0065). A `429` is an answer, so the pause of rule 3 starts again after it.
2. After a request with no answer, the page reads the outcome first. Only the answer `still_unknown` with `challenge_issued` permits one more send: the stored request, with its idempotency key and its Challenge. The Server uses the Challenge one time, so the save gives one Author Action, also when the first request comes late or at the same time. After `admission_committed` the page only reads the outcome again. After `challenge_expired_unconsumed` ADR 0158 applies.
3. The pause between two tries is 250 ms, and it doubles to 5 s at most. Input does not move the next try, and the return to the tab does not move it. An action of the author that needs the saved text, for example a click on another Chapter, tries one time at once. A save that has its result, and the event `online` of the browser, put the pause back to 250 ms.
4. Input that waits behind a save goes on in one run, with no regard to a pause or to its kind, up to the limits of one Author Edit (240 units, 2,000 primitives, 1 MiB, ADR 0136). Another target ends the run. A step of ⌘Z and other input with a boundary between them also have two runs, also when no save waits any more, because the save of the step names the Author Action that it takes back (ADR 0150). Input that does not wait keeps its boundaries.
5. An input that is in the Local Edit Journal does not count toward the input bound. The bound of 240 counts only the input in memory.
6. When the Journal has its 2,400 items, more input waits in memory, as input that cannot enter the Journal yet (ADR 0046). Settled records leave the Journal only when all its input is saved, so the input in memory enters it in its order after the last save of the Journal, and not after each one. With 2,400 items that is about ten saves of 240 inputs. At the input bound the editor stops with its sentence. It keeps the input that came over the bound, the saves go on, and the editor takes input again when all input is in the Journal. The sentence shows for as long as this stop, and the author decided its words on 2026-12-25: it tells that the editor goes on by itself, and that the author does not load the page. The end of this stop ends no other stop of the editor. The stop also ends when no save goes again, because its sentence is then not true: the editor stays stopped with 需要处理, as after each save that stopped for good. When the tab opens again before that, the text in memory goes the way of the text in the Journal (ADR 0158).

## Considered Options

- A line that tells the author of the lost network. Not chosen: the save sign shows the state, and the author can do nothing about it.
- A stop at the full Journal, and no input after a load until the first save has its answer. Rejected, because the page would then take no letter and not tell why.
- A higher limit of the Journal. Rejected: an append reads the working set, and its time grows with it (#1721).

## Consequences

- After a load, one ⌘Z takes back one save, which can have up to 240 inputs that waited together. Before a load, the page has its own steps (ADR 0151).
- When the author takes back only a part of such a save with ⌘Z and then loads the page, the next ⌘Z brings that part back, because the Server has no save that ends there.
- Up to 240 inputs are only in memory while the Journal is full. The browser asks before the tab closes, and a crash loses them. When the save then stops for good, or the automatic open of the page fails, they have no durable place.
- A request that gets no answer and no error waits as long as the browser keeps it.
