# Keep Current Chapter Outside Authoritative State

Current Chapter is the author's working location, not manuscript structure. Changing it is an author-owned Core Transition: it allocates one Author Action, which no undo takes back ([ADR 0152](0152-leave-a-chapter-switch-out-of-the-undo-order.md)), and one Canonical Query Snapshot, and it allocates no Authoritative Commit. Treating it as an authority-changing transaction was rejected because it does not change the novel's approved truth and would put a chapter switch on the Authoritative Commit sequence.
