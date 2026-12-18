# Let One Author Edit Have 2,000 Primitives, and Refuse a Larger Edit in the Editor

A paste of plain text is one unit of one Author Edit: one `replace_block_selection` and one `split_block` for each new paragraph. The Server counts the primitives of all units of one Author Edit (`validate_request` of `author_edit.rs`), and the limit was 240, so a paste of about 240 lines, or a cut, a delete, or a drop over a selection of more than 240 paragraphs, failed at the limit of the local Journal, and the editor went to 需要处理 (#2385). One Author Undo step is one Author Edit: the Undo compensates the latest Forward author action, one for each command. So a larger edit cannot go as more than one Author Edit and stay one Undo step. One Author Edit now has 2,000 primitives or less in total, in the contracts of the Server and in the Web Client. The limit of 240 units and the limit of 1 MiB of the request stay, and the wire form does not change. A change above the limit, or a request above the size limit, is refused in the editor before it changes the manuscript: nothing changes, the alert line of the editor shows 这次改动太大，没有执行。请分几次进行，一次最多 2,000 段或约 20 万字。, and the editor stays in use.

The store holds a Chapter of 1 MiB or less in its stored form, and a larger Author Edit or Accept was a store fault with the answer 503 (#2389). Now the Core makes the stored form one time and refuses a larger Chapter with the reason `chapter_too_large`, and the editor refuses each edit that makes an upper bound of the Chapter or of the request larger than its limit, with 这一章已经太长，这次改动没有执行。请把一部分内容放到新的一章。 or with the sentence above. The bounds of the editor are never smaller than the real numbers, so the page does not copy the exact measure of the Core, and a request that the page sends is in the size limit of the Server. Above the bound, the page takes only an edit that cannot make the stored form larger.

## Considered Options

- **More than one Author Edit for one paste.** Each Author Edit is its own Author Undo step. A client that sends more than one Undo for one step can stop after a part, and other author actions can come between the parts.
- **An Author Undo of all Author Edits of one Undo group on the Server.** This changes the Undo frontier and its compensation for one case.

## Consequences

- The count is for the whole Author Edit, so the catch-up of an earlier base counts the primitives of all its steps.
- The editor counts the primitives first, and it measures the UTF-8 size of the edit only when its text is long.
- A request of 2,000 lines with 200,000 Chinese characters is below the size limit, so the sentence gives both numbers.
- An edit that adds no Block and no byte of the texts, and changes no kind and no first line of a Block, always passes, so a Chapter that is above the bound in the page can become smaller. For a Chapter of one plain paragraph, which the Core stores as its text, the bytes of the text do not grow either. A smaller bound alone does not pass: the room of a Block in the bound is larger than in the stored form, so an edit that removes Blocks and adds text can make the bound smaller and the stored form larger.
- An input into the text of a candidate passes the limit of one request, and its candidate text passes the limit of the Chapter, because the Local Edit Journal keeps the whole candidate text and no Chapter of the store can have a longer one. The Accept of the candidate measures the Chapter.
- An input method composition is measured at its commit. A refused commit puts back the text from before the composition.
- A record joins the group of the records before it only when one request can have all of them. A record that follows a group on the way to the Server then starts a new chain, so the records of one Undo group can go as two Author Edits. Another record goes into the Local Edit Journal when the group before it is frozen and sent, and it is sent after the answer to that group, as its own Undo step. An Author Undo compensates the latest Author Edit.
- The catch-up of an earlier base measures its steps one time, before it makes the new Editor Session. When a step is above a limit, the stored Editor Session stays.
