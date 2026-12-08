# Let the Author Type in a Selected Chapter Before the Chapter Switch Settles, and Hold That Input in the Tab

The author wants to edit at once after a Chapter selection, but the editor accepted no input until four steps in series ended (2.4 s to 3.0 s for the author), and the input cannot go to the Server or to the Local Edit Journal before the switch settles, because each keeps one base with one Chapter for an Editor Session. The Protected Web Client keeps in the memory of the tab copies of the Chapters that it read, shows the Arriving Chapter at once from its copy when it has one, and keeps the Arrival Input only in that memory. When the switch ends on the Revision of the copy with no suggestion in the editor, the tab gives the input to the Editor Session Writing Controller, and in each other case it shows the input in a notice that says that the text is not saved.

## Considered options

- The Server keeps a base for each Chapter of an Editor Session, and the pointer moves in the background. Rejected for now: it changes the schema, the Local Edit Journal version, and the rules of Author Undo, with the size of a Stage. It is the way to remove the loss bound later.
- Journal the Arrival Input with no base. Rejected: it changes the record format and the recovery rules of the Journal.
- Change the Current Chapter only at the first input. Rejected for now: it changes what the Current Chapter means for the reopen, for the target of the assistant, and for the statistics.
- Show the text at once, and accept input when the switch settled. Rejected by the author.
- One request for the switch and its data. Not selected: the author still waits for the Server before the first key.

## Consequences

- A crash, a new load, or a closed tab loses the Arrival Input, as it loses the held input of ADR 0046. The author accepted this loss bound.
