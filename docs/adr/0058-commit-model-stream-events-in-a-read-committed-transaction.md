# Commit Model Stream Events in a Read Committed Transaction

A serializable stream commit failed with SQLSTATE `40001` while another Run of the same Project did Worker work, because the predicate locks of serializable snapshot isolation (SSI) on small tables and on shared B-tree leaf pages made a read-write cycle with no shared row, and the stopped stream left an unknown outcome on the Agent Plan route. Each stream commit now runs in a read committed Project transaction that locks the fenced Run row and then the target Attempt row with `FOR UPDATE`, and the work phases, the dispatch claim, and the record of an observation stay serializable. A transaction outside SSI cannot be a pivot of that cycle, and the row locks still let a change of the Run fence stop the exchange and keep each concurrent update of the Attempt payload.

## Considered options

- Retry of a serializable stream commit alone. Rejected: each commit can meet the same cycle again while the other Run works.
- A narrower serializable query. Rejected: a relation lock or a leaf page lock still covers the rows of other Runs.
- An explicit row lock in a serializable transaction. Rejected: SSI still records the reads of the transaction.

## Consequences

- The Model Gateway phases lock the Run row before they write the Attempt row, and the stream commit uses the same order.
