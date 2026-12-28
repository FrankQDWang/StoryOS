# Store the Unsaved Text as the Whole Text

The Local Edit Journal stored each input as a record, and the page built the text from these records. Each fault of a save had its own path in five large modules. As a part of the clean-up that the author decided on 2026-12-26, the page now stores the text itself: one row for each save, with the whole text before and after it. It finds the units of the request from the two texts, directly before the first send. One owner for the whole page has the rows.

Each end of a save gives the text one place, in one transaction: the Server has it, it goes again on the text of the Server, or it goes into 本地恢复内容 ([ADR 0158](0158-put-text-that-a-tab-cannot-save-into-the-recovery-list-and-go-on.md)).

## Considered options

- Keep the records and only divide the modules. Rejected: the records are the reason for the paths.
- Send the unsaved text of the earlier records after the upgrade. Rejected: it needs the earlier modules for one load of one author. That text goes into 本地恢复内容.
- A second store. Rejected: one transaction moves a text into 本地恢复内容, and it needs one store.

## Consequences

- A text that the page cannot read stays in the store, and the page says so.
