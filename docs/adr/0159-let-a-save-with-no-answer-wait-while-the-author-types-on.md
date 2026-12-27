# Let a Save With No Answer Wait While the Author Types On

A save with no answer, and 240 inputs behind it, stopped the editor. In an ordinary editor, a lost network does not stop the author. The author decided on 2026-12-25 that a save with no answer is a wait: the input is safe in the browser, the author types on, and the page tries again by itself. Only an answer that refuses the text, or a browser that cannot keep it, stops the editor.

## Rules

1. No network, an HTTP 5xx, and an answer that is no JSON tell nothing about a save. The save stays 保存中, with no sentence and no new sign. This applies to the request of the save, to the read of the Editor Session after it, and to the read of the Project Activity, whose stop also ends all input. An Activity answer with a part that is not a complete frame of the stream, for example a page of a proxy or a stream that was cut, is no answer. A complete frame with a wrong event stops the editor as before. An Author Undo and the read of the Editor Session after it follow this rule too, with the pauses of rule 2, and new input ends that read (ADR 0160). A refusal with no problem of StoryOS, for example a `429` of a proxy, is no answer too. [ADR 0167](0167-store-the-unsaved-text-as-the-whole-text.md) gives what a refusal of StoryOS does.
2. The pause between two tries is 250 ms, and it doubles to 5 s at most. Input does not move the next try. The return to the tab, and an action of the author that needs the saved text, for example a click on another Chapter, try one time at once. A save that has its result, and the event `online` of the browser, put the pause back to 250 ms.
3. Input that waits behind a save goes on in one run, with no regard to a pause or to its kind, up to the limits of one Author Edit (240 units, 2,000 primitives, 1 MiB, ADR 0136). Another target ends the run. A step of ⌘Z and other input with a boundary between them also have two runs, also when no save waits any more, because the save of the step names the Author Action that it takes back (ADR 0150). Input that does not wait keeps its boundaries.

## Considered Options

- A line that tells the author of the lost network. Not chosen: the save sign shows the state, and the author can do nothing about it.

## Consequences

- After a load, one ⌘Z takes back one save, which can have all the input that waited together. Before a load, the page has its own steps (ADR 0151).
- When the author takes back only a part of such a save with ⌘Z and then loads the page, the next ⌘Z brings that part back, because the Server has no save that ends there.
- A request that gets no answer and no error waits as long as the browser keeps it.
