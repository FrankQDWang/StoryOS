# Let One Author Edit Have 2,000 Primitives, and Refuse a Larger Edit in the Editor

A paste of plain text is one unit of one Author Edit: one `replace_block_selection` and one `split_block` for each new paragraph. The Server counts the primitives of all units of one Author Edit (`validate_request` of `author_edit.rs`), and the limit was 240, so a paste of about 240 lines, or a cut, a delete, or a drop over a selection of more than 240 paragraphs, failed at the limit of the local Journal, and the editor went to 需要处理 (#2385). One Author Undo step is one Author Edit: the Undo compensates the latest Forward author action, one for each command. So a larger edit cannot go as more than one Author Edit and stay one Undo step. One Author Edit now has 2,000 primitives or less in total, in the contracts of the Server and in the Web Client. The limit of 240 units and the limit of 1 MiB of the request stay, and the wire form does not change. A change above the limit, or a request above the size limit, is refused in the editor before it changes the manuscript: nothing changes, the alert line of the editor shows 这次改动太大，没有执行。请分几次进行，一次最多 2,000 段或约 20 万字。, and the editor stays in use.

## Considered Options

- **More than one Author Edit for one paste.** Each Author Edit is its own Author Undo step. A client that sends more than one Undo for one step can stop after a part, and other author actions can come between the parts.
- **An Author Undo of all Author Edits of one Undo group on the Server.** This changes the Undo frontier and its compensation for one case.

## Consequences

- The count is for the whole Author Edit, so the catch-up of an earlier base counts the primitives of all its steps.
- The editor counts the primitives first, and it measures the UTF-8 size of the edit only when its text is long.
- A request of 2,000 lines with 200,000 Chinese characters is below the size limit, so the sentence gives both numbers.
