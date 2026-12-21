# Release a Growing Text at a Constant Rate in the Page and Follow It Smoothly

The page reads the text of a working Run about each 500 ms, so the answer grew in jumps of about 20 characters and the view jumped to the end at each read. Issue 2495 (R13, R14) asks for a text that comes at a constant rate with no jump of the column, and only the page changes. So the page keeps each text that grows in a buffer, and one animation frame loop releases characters at a rate of the waiting characters in 500 ms, from 10 to 300 characters each second. The marks of the Markdown and the address of a link cost no time of the rate. The characters of a release fade in 180 ms, with the opacity only. While the author keeps the view at the end, the view follows the text with a critically damped spring of 220 ms, and the panel has 56 px of free space below the newest line. These are the constants and the behaviour of the stream prototype that the author accepted on 2026-12-21.

The growing text and the settled answer have one render path: `AnswerText` parses the shown part of the text with the parser of the settled answer. An open bold, italic, or code mark gets its end mark, so the text after it has its form at once and the tree of the parser only grows. The label of a link with no end shows as text, a table shows from the line end of its delimiter row, and a mark or a line start that can still change waits for the next character. The pacing state is kept by the Run, so the settled answer continues it and shows the rest in 400 ms or less, with no jump. A text that is there at the load of the page, a text that does not continue the shown text, a text that comes whole at the end of the Run, more than 400 waiting characters, and reduced motion show at once.

## Considered Options

- Write the page from an append-only tokenizer, as the prototype does. Rejected: the settled answer is `AnswerText`, with links, tables, and inline code, so a second render path gives another tree at the end of the Run, and that is a jump.
- Keep an open mark back until its end comes. Rejected: a long bold text then shows whole at its end.
- Send smaller parts of the text from the Server. Rejected: the issue changes only the page.

## Consequences

- React renders the answer and parses the shown text at each frame with new text. With the answer text of the prototype (about 850 characters, arrivals each 500 ms), the browser test measures new text in 57% of the frames, a 90th percentile gap of 33 ms, at most 2 characters and 7 px of view move in one frame, and no jump.
- A `[` that starts no link shows only when the character after its `]` comes, and the head and the delimiter row of a table show together.
