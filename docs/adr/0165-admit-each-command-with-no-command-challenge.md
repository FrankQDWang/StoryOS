# Admit Each Command With No Command Challenge

Each command asked the Server for a Command Challenge first, a value that only its own page could then send back. That was one more request of the page, eight round trips to the database before the command, and four tables. On 2026-12-26 the author decided to remove the Challenge for **all** commands: the Acceptance, the Rejection, the withdrawal, Author Undo, each change of the tree, the exports, the acts on a Run, the settings, `createEditorSession`, and `createProject`. [ADR 0163](0163-save-text-in-one-transaction-with-no-command-challenge.md) did it for a save. This record replaces ADR 0038, which gave saves and Author Undo a Challenge budget of 120 in each minute and the other commands of a Project a budget of 10, and the parts of ADR 0160 and ADR 0163 on the Challenge of the other commands.

## Rules

1. **Three checks stay against a request of another site**, on each route that changes state: the exact Origin (no Origin, another one, `null`, or two of them get `403`), the `HttpOnly` and `SameSite=Strict` cookie, and the JSON content type (`415`). The Smoke Check table sends these requests to each route of the Route Catalog that is no `GET`, but not to the search, which changes nothing, so a new route enters the test with its row.
2. **The row of the key decides.** A command claims its idempotency key in the first group of its one Serializable transaction, after the lock of its Project. A repeat gives the stored answer. One key has one command digest, and another digest gets `409 idempotency_binding_conflict`. Three commands differ:
   - `createProject` has no Project to lock.
   - `createEditorSession` claims its key in a Read Committed transaction and does not lock the Project, as before.
   - `deleteProject` runs in a Read Committed transaction and claims no key, because the delete removes each key of the Project.
3. **The lock of the Project comes before the claim.** The insert of a key takes a key share of the Project, and two commands that both hold one cannot both lock the row. A save claims its key first, because it never locks that row.
4. **A command runs at most three times** when it loses a race with another command or with the Worker, because its snapshot comes before its locks. So a rename that waited for a save applies. After its claim, a new Run does not run again: it gives its contention refusal.
5. **A refusal of an Acceptance before its Admission writes no row.** It bound a Challenge. The table stays, and the page and the archive still show its rows.
6. **There is no Challenge route and no header.** A request to one of the two old routes gets `404`, so a page that is open during the upgrade needs one reload. This replaces the sentence on the header in ADR 0163, rule 7. The setting `STORYOS_CHALLENGE_SECRET` keeps its name, and it is the HMAC key of the Client Session binding and of the Activity cursor. Migration 0024 drops the four tables.
7. **A command runs in three round trips**, as a save does ([ADR 0163](0163-save-text-in-one-transaction-with-no-command-challenge.md)): the reads and the last used numbers of the Project go with the claim, the writes go in one group, and the `COMMIT` goes alone. The database runs the statements of a group in their order, so the first error in this order is the error of the command. There is no other path: only the two exports and `createProject` write their Admission before their Receipt. These commands have more round trips:
   - An Author Undo has four: its first group finds the latest open action, and a second group of reads gets the evidence of that action.
   - The model assistance has four: its answer reads the assistance record after the writes, and the row of the key then stores it.
   - The delete of a character entry that makes an intent pass due has five.
   - The start of a Run that binds a new destination of the deployment has more: each part of the new binding waits for the part before it.
   - Two saves have a fourth one (ADR 0163, rule 9).

## What a command loses

- **One layer against a forged request.** The checks of rule 1 are the only ones.
- **The rate limit of ADR 0038**, with no replacement. StoryOS has one author for each instance.
- **The end after 5 minutes.** A request that arrives late applies when its key has no effect and its expected Revision, tree revision, or Author Undo Frontier is still the current one. A message, a pause, a cancel, a steer, the two exports, `createEditorSession`, and `createProject` have no such field, so they can take effect later than the press. `deleteProject` compares only the Project revision. This Limit is accepted, with no time check.
- **The Client Session of the key.** Any Client Session of the User repeats a command. Only a repeat of `createEditorSession` needs the same one.
- **The refusal of a key.** The key of a refused Acceptance has no effect, so a later request with that key can apply.
- **The Project ID from the Server.** The request of `createProject` names the ID, a UUID v7. An ID that any User has gives `409 project_exists`, so a User can learn that an ID is in use.
- **The reload of a refused Acceptance.** The page shows the refusal of its own request only.

## Limits

- Two requests of `createProject` with one key at the same time can give `503` for one of them. The page sends it again, and it then gives the first answer.
- A repeat of `deleteProject` gives `404`, as before, because the delete removes the key. For the same reason, a late copy of `createProject` after the delete makes an empty Project with the same ID.
- The repeat of an export reads its key two times. When the Worker settles the export between them, the repeat gives a false `409`.
- `setCurrentChapter` gives `422 command_not_applied` for an Editor Session of another Client Session.
