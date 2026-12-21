# Release a Growing Text at a Constant Rate in the Page and Follow It Smoothly

The page reads the text of a working Run each 500 ms, so the text grew in jumps; the page now releases the characters that the author sees at a rate of the waiting characters in 500 ms (10 to 300 each second), fades each release in 180 ms, and follows the end with a spring of 220 ms, as the stream prototype of issue 2495 does. The growing text has the render path of the settled answer: the page parses the text that came, releases only characters that the author sees, and holds them before a mark that can still change, so each text that shows is a start of the text of the complete answer, also at the end of the Run.

## Considered Options

- Give an open mark its end before the parse, so the text after it has its form at once. Rejected: a mark that does not end (`5*3`), or a closer that the next character changes, then changes text that already shows.
- Write the page from an append-only tokenizer, as the prototype does. Rejected: a second render path gives another tree at the end of the Run.

## Consequences

- Bold, italic, code, and link text shows only after its end mark and one more character. A star that can still open holds the rest of its block. A paragraph that becomes a setext heading or a list that becomes loose changes its form, not its text.
- The answer has no link reference definitions: a later definition line would make a reference of a text that already shows, so `[1]` and `[1]: https://…` are text.
- A table can interrupt a paragraph. So a line that showed, and that a later `|` and delimiter row make the head of a table, loses the line ending before it, and a line with `|` holds the rest of its paragraph until its next line.
- A list item or a table row with text shows when its first character shows, and one with no character when the text reached its place, so no empty row shows before its text.
- A Work Note of the Run Preview grows as the answer text, and its pacing continues when its call comes into the Run Timeline. The key of a note is its place among the notes of the Run: the notes of the Run Timeline in their order, then the notes of the Run Preview in call order, so each note of a response keeps its pacing when its calls are stored (issue 2524). A call that its validation refuses keeps no note, so the notes after it in its response move up one place. Such a note shows whole when it does not start with the shown part of the note that had its place, else it continues that pacing. A refused call in a response with more notes is rare.
- `正在处理…` does not show while a text of the Run releases or a text of the newest Run read is new, also at the first Run read of an opened Conversation, so it does not show between two reads of a text that grows.
- The view follows the text by the follow rule of ADR 0148.
