# Let One Author Edit Have 2,000 Primitives, and Refuse a Larger Edit in the Editor

A paste of plain text is one unit of one Author Edit: one `replace_block_selection` and one `split_block` for each new paragraph. The Server counts the primitives of all units of one Author Edit (`validate_request` of `author_edit.rs`), and the limit was 240, so a paste of about 240 lines, or a cut, a delete, or a drop over a selection of more than 240 paragraphs, failed at the limit of the local Journal, and the editor went to 需要处理 (#2385). One Author Undo step is one Author Edit: the Undo compensates the latest Forward author action, one for each command. So a larger edit cannot go as more than one Author Edit and stay one Undo step. One Author Edit now has 2,000 primitives or less in total, in the contracts of the Server and in the Web Client. The limit of 240 units and the limit of 1 MiB of the request stay, and the wire form does not change. A change above the limit, or a request above the size limit, is refused in the editor before it changes the manuscript: nothing changes, the alert line of the editor shows 这次改动太大，没有执行。请分几次进行，一次最多 2,000 段或约 20 万字。, and the editor stays in use.

The store holds a Chapter of 1,048,576 bytes or less in its stored form, and a larger insert was a store fault: the Server answered 503, and the save of the editor or the Accept did not end (#2389). The Core has one size rule for each writer of a new Chapter text (`chapter_fits_store` of `manuscript_payload.rs`). An Author Edit or an Accept whose Chapter is larger is a refusal with the reason `chapter_too_large`, with a settled receipt and no Revision. The editor measures the stored size of the Chapter after an edit, and refuses a larger edit as above, with 这一章已经太长，这次改动没有执行。请把一部分内容放到新的一章。. The editor refuses such an edit first, so a refusal of the Server with `chapter_too_large` keeps 需要处理, as the other refused effects of ADR 0135. A refused Accept shows the Proposal as before the click, with 这一章已经太长，这次接受没有执行，候选文字仍保留。请把一部分内容放到新的一章。. An Author Undo writes back bytes that the store held, a Run writes only Proposals, and a new Chapter is empty, so they need no rule.

## Considered Options

- **More than one Author Edit for one paste.** Each Author Edit is its own Author Undo step. A client that sends more than one Undo for one step can stop after a part, and other author actions can come between the parts.
- **An Author Undo of all Author Edits of one Undo group on the Server.** This changes the Undo frontier and its compensation for one case.

## Consequences

- The count is for the whole Author Edit, so the catch-up of an earlier base counts the primitives of all its steps.
- The editor counts the primitives first, and it measures the UTF-8 size of the edit only when its text is long.
- A request of 2,000 lines with 200,000 Chinese characters is below the size limit, so the sentence gives both numbers.
- The editor measures the whole request, with the proposal heads of the Editor Session, and not an estimate with a margin. The catch-up of an earlier base gives no steps when its request or its Chapter is above a limit, so the stored Editor Session stays.
- The Web Client and the Core use a cheap bound first, and they make the stored form of the Chapter only near the limit.
