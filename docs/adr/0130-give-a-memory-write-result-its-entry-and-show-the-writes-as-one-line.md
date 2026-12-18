# Give a Memory Write Result Its Entry and Show the Writes as One Line

The Memory write result of a Run (ADR 0091, ADR 0094) had the action and the title, and no entry identity, so the panel showed one sentence for each write, 已记住：<title>, and the author could not go from it to the entry. In the UI standards that the author approved on 2026-12-17, the writes of an answer are one grey line below it, and a press opens the entry in the settings card. Thus the result now has the identity and the type of its entry, which the Server reads from the version row that the call wrote, and whether the entry exists at the read, as a Proposal location gets its present state at each read. The identity is the target of a link and does not show, so the author still sees no identifier (ADR 0040), and the result still has no entry text.

## Considered options

- A search of the entry by its title in the settings card. Rejected: two entries can have one title, and a later write can change the title.
- A result for each write, as before. Rejected: a Run that writes several entries put several lines between the answer and its actions.

## Consequences

- Each Run that wrote an entry before this change also gets the identity, because each stored version row has it.
- Several writes of one Run to one entry are one place of the line, with the last title and the effect of the Run on the entry: made, changed, or deleted. An entry that the Run made and deleted has no place.
- The line is not a part of the text that 复制 copies, as a location row of a Proposal is not. A Run with only Memory writes has the line and no answer actions.
- An entry that does not exist at the read of the Run has no link, also when a later Run, background work, or the author deleted it.
