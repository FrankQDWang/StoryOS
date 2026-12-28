# Admit Each Command With No Command Challenge

Each command first asked the Server for a Command Challenge, a value that only its own page could send back: one more request of the page, eight round trips to the database, and four tables. On 2026-12-26 the author decided to remove it for all commands, because the row of the idempotency key and the checks of the request prove the same. A command, also a save, is now one transaction, in most cases with three round trips: the reads with the claim of the key, the writes in one group, and the `COMMIT`.

Three checks stay against a request of another site: the exact Origin, the `HttpOnly` and `SameSite=Strict` cookie, and the JSON content type.

## Considered options

- Two round trips, with the `COMMIT` in the group of the writes. Rejected: a write that changes no row is no error of the database, so the Server would commit it before it reads the count.
- A database function, or one large statement. Rejected: the rules of a save stay in Rust.
- Refuse an old key by the time in its UUIDv7. Rejected: a wrong clock of the browser would stop each save.

## What a command loses

These losses are accepted, with no replacement:

- The checks above are the only layer against a forged request.
- No command has a rate limit. StoryOS has one author for each instance.
- The end after 5 minutes is gone. A late request applies when its key is not closed and its expected Revision is still current. A message, a steering input, a pause, a cancel, an export, and `createProject` have no such field.
- An ID of a new Project that any User has gives `409 project_exists`, so a User can learn that an ID is in use.
