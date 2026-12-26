# Admit Each Command With No Command Challenge

Each command asked the Server for a Command Challenge first, a value that only its own page could then send back. That was one more request of the page, eight round trips to the database before the command, and four tables. On 2026-12-26 the author decided to remove the Challenge for **all** commands: the Acceptance, the Rejection, the withdrawal, Author Undo, each change of the tree, the exports, the acts on a Run, the settings, `createEditorSession`, and `createProject`. [ADR 0163](0163-save-text-in-one-transaction-with-no-command-challenge.md) did it for a save. This record replaces [ADR 0038](0038-separate-author-edit-challenge-admission-from-shared-command-admission.md) and the parts of ADR 0160 and ADR 0163 on the Challenge of the other commands.

## Rules

1. **Three checks stay against a request of another site**, on each route that changes state: the exact Origin (no Origin, another one, `null`, or two of them get `403`), the `HttpOnly` and `SameSite=Strict` cookie, and the JSON content type (`415`). The Smoke Check table sends these requests to each route of the Route Catalog that is no `GET`, but not to the search, which changes nothing, so a new route enters the test with its row.
2. **The row of the key decides.** A command claims its idempotency key in the first group of its one Serializable transaction, after the lock of its Project. A repeat gives the stored answer. One key has one command digest, and another digest gets `409 idempotency_binding_conflict`.
3. **The lock of the Project comes before the claim.** The insert of a key takes a key share of the Project, and two commands that both hold one cannot both lock the row. A save claims its key first, because it never locks that row.
4. **A command runs at most three times** when it loses a race with another command or with the Worker, because its snapshot comes before its locks. So a rename that waited for a save applies. A new Run and an export run only their claim again. After its claim, a new Run gives its contention refusal.
5. **A refusal of an Acceptance before its Admission writes no row.** It bound a Challenge. The table stays, and the page and the archive still show its rows.
6. **The Server ignores the header, and both Challenge routes answer with a constant value** and no database, for a page that is open during the upgrade. The value, 64 zeros, is no secret and no check. A later change removes the header, the routes, and the tables.

## What a command loses

- **One layer against a forged request.** The checks of rule 1 are the only ones.
- **The rate limit of ADR 0038**, with no replacement. StoryOS has one author for each instance.
- **The end after 5 minutes.** A request that arrives late applies when its key has no effect and its expected Revision, tree revision, or Author Undo Frontier is still the current one. A message has no such field, so its Run can start later than the press. This Limit is accepted, with no time check.
- **The Client Session of the key.** Any Client Session of the User repeats a command.
- **The reload of a refused Acceptance.** The page shows the refusal of its own request only.

## Limits

Two requests of `createProject` with one key at the same time can give `503` for one of them. The page sends it again, and it then gives the first answer. A repeat of `deleteProject` gives `404`, as before, because the delete removes the key.
