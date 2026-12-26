# Send a Save in One Request

A save of the manuscript (an Author Edit) was two requests in sequence: the request for a Command Challenge, and then the save. On the personal instance on 2026-12-25, a save took 1.6 s to 2.1 s from the first letter, and the Challenge request was 0.40 s to 0.46 s of that. Nearly all of it is the network path between the browser and the instance. The author decided on 2026-12-25 to remove the Challenge request before a save. Only the request goes: the Server issues the Challenge to itself in the request of the save. The Author Undo, which has the same Challenge Rate Class, does the same from 2026-12-26 (rule 10). Each other command keeps its Challenge request.

## Rules

1. A save with no `X-StoryOS-Anti-Forgery` header gets its Challenge from the Server: the save handler builds the full binding, computes the nonce as the Challenge route does, runs the present issue, and then applies the save. The Server examines the full request before the issue, so a malformed save writes no row and counts nothing. A save with the header takes the path of before, because an open tab and a stored Journal send it. The stored rows of the two forms are equal, so the Export is equal.
2. The issue stays a transaction of its own. The save is Serializable and the issue is not, and each issue of a Project locks the same rate row. In one Serializable transaction, two tabs would give each other serialization failures.
3. The outcome Query with no header compares only the Client Session binding, the Project Scope, and the stored binding of the save, because the client has no nonce. A header that is there must be correct, as before. A key with no row gives 404, and that is no proof: the save can still arrive.
4. After a lost answer, the client sends the same save again with the same idempotency key. The key gives one effect and one Receipt, whichever copy arrives first.
5. Before the client puts the text at another place, it closes the key: `POST .../author-edit-outcomes/{idempotency_key}/close`, with the digest of the save. The Server issues the Challenge of the key when it is not there, and then sets the end of an unused Challenge to a time in the past. It does not change a used Challenge. The answer is the outcome after that. A later arrival of the save finds an expired, unused Challenge and is refused, so `challenge_expired_unconsumed` is the proof of ADR 0158.
   - For a save with no Admission, only that answer proves "never". A `404`, `409`, `429`, or `503` of the close, or no answer, proves nothing, and the text stays where it is.
   - When the outcome part fails after the two steps, the answer is `503`, because the Project and the key exist.
   - A close from a new Client Session, for a save of an earlier one, gets `409`. The result of that save then stays unknown, as in rule 8 of ADR 0158.
   - The Server computes the digest of a save with each absent optional field left out. A body with `proposal_target: null` or `compensated_source_sequence: null` has the digest of the body with no such field, and the close must name that digest, which is the digest of the Receipt.
6. The close is two transactions: the issue, and then one update of the Challenge row. The two locks have the opposite order in a close and in a save: the issue locks the row of the key first, and a save locks the Challenge row first. In one transaction, a close and a save of one key gave a deadlock (`40P01`) in a test. A save that applies between the two steps stays applied, and the close gives its outcome. A Server stop between the two steps leaves an unused Challenge in time, and the next close ends it. The update sets the end one hour before now, and not to now: a database clock that steps back would open the key again after the proof.
7. The close of a new key counts as one issue in the rate window. At the limit, it is refused with `429` and changes nothing. The close of a key that has a Challenge counts nothing and goes on at the limit.
8. The page writes its evidence of the send before each send, and it looks for a stop of the editor directly before the send. A refusal of the first send changed nothing when it is a problem of StoryOS with a code that the Server gives only before a Challenge exists: `invalid_request`, `authentication_required`, `request_site_refused`, `resource_unavailable`, `upgrade_required`, `payload_too_large`, `unsupported_content_type`, `invalid_request_shape`, `command_target_refused`, or `challenge_rate_limited`. One copy exists, so the page removes its evidence, and the save is a save that was never sent. Each other answer leaves the save unknown, also a 4xx with another body, because a proxy can give it after the Server applied the save. The same refusal of a later send tells nothing about the first one, and no Challenge row ends that save. The page then closes the key, but not after `challenge_rate_limited`.
9. After a lost answer, the page reads the outcome before it sends the save again. `404` and `challenge_issued` permit the next send, by the pauses of ADR 0159. So the page closes a key only where the save cannot go again: after a refusal of a later send (rule 8), when the Chapter of the save is deleted, or when another tab deleted it and it came back, because the delete moved the base of the Editor Session. A save that the close or the outcome read of an open finds as applied is settled from its Receipt, also when the base of the Editor Session is later than the save, on another Chapter or again on the same one. The group then has no installed base, and its text gets no row. The payload collection cannot take such a group, so its partition gets no more input: the tab leaves the Editor Session, and the text of later records goes to the recovery list. When the close gives no proof, the save stays unknown. If the tab must then leave its Editor Session, the text goes to the recovery list with no proof, because no other place shows it.
10. An Author Undo with no header is as a save in rules 1, 2, and 4: each check of the request, the issue, and then the Undo. It has no outcome Query and no close, because the page never puts an Undo at another place. After a request with no answer, the page sends the Undo again with the same key and the pauses of ADR 0159, and the editor does not stop. The editor stops at JSON or an `effect.kind` that the page does not know, and at a refusal after a lost request.
   - While no request of the Undo is lost, a refusal of StoryOS proves that it changed nothing. After `challenge_rate_limited` the page waits and sends it again, and new input in that wait ends it with no send.
   - After a lost request, `challenge_invalid` proves that no request of the key applied, and `historical_acknowledgement_unavailable` has its own sentence. After `challenge_rate_limited` the page waits and sends the Undo again. Each other refusal of StoryOS stays for each later request of the key, so no answer can tell the result: the editor stops, and the page does not say that nothing was undone.
   - The Undo belongs to its editor part until it has its result. A Chapter switch, the open of a candidate in another Chapter, a delete in the tree, and the open on a later Revision wait for it, because they move the base that the Undo needs or close the part. They do not wait for `Retry-After` of an Undo that is not sent: the next editor part does its press, by the rule for a press of a Chapter that the author left (ADR 0152), and a delete ends that press with the sentence. An Undo that already shows is different, and they also wait for its `Retry-After` (ADR 0153). While a switch or a delete waits, the page drops a click on another Chapter and a delete, with a sentence.
   - New input does not end an Undo that went out. The page still asks for its result, because the Undo of a command of the tree can change the tree.
   - The read of the Editor Session after an applied Undo goes again until it has an answer. The Undo does not. After new input the page does not need this read and does not send it.
   - In a Project with no Chapter, the page sends the Undo two times at most, and then reads the Project. The next press at the same frontier uses the same key, but not after `challenge_invalid`.
   - A late copy: a request that the network holds for more than 5 minutes can still apply when the page is gone, and its latest open action is the same one again. That needs a later act that was done and undone, and an act of the tree, a Rejection, a Withdrawal of the author, or an edit of a candidate, because the Undo of text and of an Acceptance also names the expected Revision. This Limit is accepted: the effect is one more press of ⌘Z, and no text is lost.

## What the Challenge Did for a Save

| Function | What keeps it |
|---|---|
| Another site cannot send a save. | The exact Host and Origin, the `HttpOnly` and `SameSite=Strict` cookie, and the JSON content type. One layer less: the nonce no longer proves an earlier request of the page. |
| One save has one effect. | The idempotency key and the Challenge row, as before. |
| A key has one text. | The digest on the row of the key. The issue compares it. |
| The binding to the session, the Project, the route, and the contract revisions. | The Challenge row, which the Server now writes from the request of the save. |
| The page and the Server agree on the digest before the save. | The page compares the digest of the Receipt. A defect shows after the save and not before it. |
| The rate limit of 120 in 60 s (ADR 0038). | The issue. The save route now gives the `429`, with `Retry-After`. |
| A missing Project gives a clear 404. | The issue. |
| A late first arrival is refused after 5 minutes. | The close, when the client gave up the save. With no close, a save that no page follows can apply late when its Chapter did not change. The author accepted this: it is the text of the author on the Revision that the author saw. |
| An open Admission does not start work late. | The end of the Challenge, which the Admission copies. |
| "This save can never apply." (ADR 0158) | The close. |
| "This save was never sent." | Rule 8 for a refusal of the first send. Each other failed request of a save is an unknown result, and rule 4 handles it. |
| Only the sender reads the outcome. | The Client Session binding and the key, which is a UUIDv7. |

## Considered Options

- Remove the Challenge rows of a save. Rejected: it needs a migration, a new Admission rule, a new rate counter, and a new time limit of the Admission. The rows cost no request.
- Give the next Challenge in the answer of a save. Rejected: the nonce binds the digest of a text that does not exist yet, and a pause of 5 minutes ends it.
- Refuse a key whose UUIDv7 time is old. Rejected: it uses the clock of the browser, and a wrong clock would stop each save.
- Close the key in each outcome Query. Rejected: a read would change a row, and rule 4 could not work.

## Consequences

- No migration, no change of the Journal version, and no change of the Web Client contract revision.
- The Server must accept the save, or the Undo, with no header before a page sends it. A return to an earlier Server needs a return to the earlier page.
- A second send that arrives between the Admission and the Receipt of the first gets `409 idempotency_binding_conflict`, as before. It is no refusal of the save.
