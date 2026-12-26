# Save Text in One Transaction With No Command Challenge

A save was three transactions and 19 round trips to the database: the Server issued a Command Challenge to itself ([ADR 0160](0160-send-a-save-in-one-request.md)), admitted the save, and settled it. A save is now one Serializable transaction of three round trips: the reads, the writes, and the `COMMIT`. The Challenge proved nothing that the row of the idempotency key and the checks of the request do not prove, and with one transaction there is no open Admission that a recovery must complete. This record replaces the part of ADR 0160 on the Challenge of a save, and the rate limit of a save of ADR 0038.

## Rules

1. **Another site cannot send a save.** Three checks give this, and they apply to each state-changing request: the exact Origin (a request with no Origin, or with another one, gets `403`), the `HttpOnly` and `SameSite=Strict` cookie, and the JSON content type.
2. **The row of the key decides.** A save inserts the row of its idempotency key in its own transaction. A second request with the key waits for the end of that transaction, and then it gives the same Receipt. One key has one command digest.
3. **The close writes `closed` on the row of a key with no effect.** A save that runs ends first, and the close then gives its Receipt. No save of a closed key applies. The public contract still names this result `challenge_expired_unconsumed`, and a save with a closed key gets `422 challenge_invalid`.
4. **The outcome Query writes nothing.** It gives the Receipt, or the closed key, or `404` for a key with no effect. A failure of the store gives `503`.
5. **The `COMMIT` goes alone**, after the Server has examined each answer and each row count of the writes. This is the third round trip.
6. **The Server runs a save one more time** when PostgreSQL ends its transaction for another one (`40001`), and a second such end gives `503`. The snapshot of a save starts before it waits for a lock, so a save that waited for another command of the Project fails its first run.
7. **A save has no rate limit.** The Server ignores the `X-StoryOS-Anti-Forgery` header of a save, a close, and an outcome Query, because a page that is open during the upgrade can send it. Any Client Session of the User reads the outcome of a key.
8. **The statements go in groups.** A save that names earlier actions has the same three round trips. A save of a candidate has a fourth one, because it reads the current Revision of the Proposal after the first group names it.

The upgrade closes each key of a save whose Admission had no Receipt, so its save cannot apply later. The text is in the Local Edit Journal of the page.

## Considered options

- Two round trips, with the `COMMIT` in the group of the writes. Rejected: a write that changes no row is no error of the database, so the Server would commit it before it reads the count.
- A database function, or one statement of many parts. Rejected: the rules of a save stay in the Rust code.
- Another rate limit for a save. Rejected: StoryOS has one author for each instance, and a refused save helps no one.
- No second run, so that the page sends the save again. Rejected: the author would wait for a pause of [ADR 0159](0159-let-a-save-with-no-answer-wait-while-the-author-types-on.md) after each such meeting.

## Consequences

- A return to an earlier Server is not possible after the upgrade, because that Server does not know a closed key.
- After an answer that the store gives with `503`, the page does not know the result, as before. The same request again gives one effect.
