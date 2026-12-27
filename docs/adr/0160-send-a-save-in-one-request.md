# Send a Save in One Request

A save of the manuscript (an Author Edit) was two requests in sequence: the request for a Command Challenge, and then the save. On the personal instance on 2026-12-25, a save took 1.6 s to 2.1 s from the first letter, and the Challenge request was 0.40 s to 0.46 s of that. Nearly all of it is the network path between the browser and the instance. The author decided on 2026-12-25 to remove the Challenge request before a save. [ADR 0163](0163-save-text-in-one-transaction-with-no-command-challenge.md) owns the save on the Server, which has no Challenge. The Author Undo sends no Challenge request from 2026-12-26 (rule 10), and the Server issues the Challenge to itself in the request. Each other command keeps its Challenge request. This record keeps the numbers of its rules, because the code names them.

## Rules

1. An Author Undo with no `X-StoryOS-Anti-Forgery` header gets its Challenge from the Server: the handler builds the full binding, computes the nonce as the Challenge route does, runs the present issue, and then applies the Undo. The Server examines the full request before the issue, so a malformed Undo writes no row and counts nothing. An Undo with the header takes the path of before, because an open tab sends it.
2. The issue stays a transaction of its own. The Undo is Serializable and the issue is not, and each issue of a Project locks the same rate row. In one Serializable transaction, two tabs would give each other serialization failures.
3. The outcome Query of a save gives 404 for a key with no effect, and that is no proof: the save can still arrive.
4. After a lost answer, the client sends the same save again with the same idempotency key. The key gives one effect and one Receipt, whichever copy arrives first.
5. Before the client puts the text at another place, it closes the key: `POST .../author-edit-outcomes/{idempotency_key}/close`, with the digest of the save. The answer is the outcome after the close, and `challenge_expired_unconsumed` is the proof of ADR 0158.
   - Only that answer proves "never". A `404`, `409`, or `503` of the close, or no answer, proves nothing, and the text stays where it is.
   - The Server computes the digest of a save with each absent optional field left out. A body with `proposal_target: null` or `compensated_source_sequence: null` has the digest of the body with no such field, and the close must name that digest, which is the digest of the Receipt.
6. The close waits for a save of its key that runs, and gives its Receipt (ADR 0163).
7. The save, the close, and the outcome Query have no rate limit (ADR 0163).
8. The page writes the request into the row of the text before the first send ([ADR 0167](0167-store-the-unsaved-text-as-the-whole-text.md)). A refusal of the first send changed nothing when it is a problem of StoryOS with a code that the Server gives only for a request that changed nothing: `invalid_request`, `authentication_required`, `request_site_refused`, `resource_unavailable`, `upgrade_required`, `payload_too_large`, `unsupported_content_type`, `invalid_request_shape`, or `command_target_refused`. One copy exists, so the save is a save that was never sent. Each other answer leaves the save unknown, also a 4xx with another body, because a proxy can give it after the Server applied the save. The same refusal of a later send tells nothing about the first one. The page then closes the key. After `idempotency_binding_conflict` of any send, the page also closes the key (ADR 0163).
9. The page closes a key only where the save cannot go again: after a refusal of a later send (rule 8), when the Chapter of the save is deleted, or when another tab deleted it and it came back, because the delete moved the base of the Editor Session. A save that the close finds as applied ends with its Receipt, and its text gets no row. When the close gives no proof, the text keeps its request and its key.
10. An Author Undo with no header follows rules 1, 2, and 4. It has no outcome Query and no close, because the page never puts an Undo at another place. After a request with no answer, the page sends the Undo again with the same key and the pauses of ADR 0159, and the editor does not stop. The editor stops at JSON or an `effect.kind` that the page does not know, and at a refusal after a lost request.
   - While no request of the Undo is lost, a refusal of StoryOS proves that it changed nothing.
   - After a lost request, `challenge_invalid` proves that no request of the key applied, and `historical_acknowledgement_unavailable` has its own sentence. Each other refusal of StoryOS stays for each later request of the key, so no answer can tell the result: the editor stops, and the page does not say that nothing was undone.
   - The Undo belongs to its editor part until it has its result. A Chapter switch, the open of a candidate in another Chapter, a delete in the tree, and the open on a later Revision wait for it, because they move the base that the Undo needs or close the part. The next editor part does the press of an Undo that is not sent, by the rule for a press of a Chapter that the author left (ADR 0152), and a delete ends that press with the sentence. While a switch or a delete waits, the page drops a click on another Chapter and a delete, with a sentence.
   - New input does not end an Undo that went out. The page still asks for its result, because the Undo of a command of the tree can change the tree.
   - The read of the Editor Session after an applied Undo goes again until it has an answer. The Undo does not. After new input the page does not need this read and does not send it.
   - In a Project with no Chapter, the page sends the Undo two times at most, and then reads the Project. The next press at the same frontier uses the same key, but not after `challenge_invalid`.
   - A late copy: a request that the network holds for more than 5 minutes can still apply when the page is gone, and its latest open action is the same one again. That needs a later act that was done and undone, and an act of the tree, a Rejection, a Withdrawal of the author, or an edit of a candidate, because the Undo of text and of an Acceptance also names the expected Revision. This Limit is accepted: the effect is one more press of ⌘Z, and no text is lost.

## Considered Options

- Give the next Challenge in the answer of a save. Rejected: the nonce binds the digest of a text that does not exist yet, and a pause of 5 minutes ends it.
- Refuse a key whose UUIDv7 time is old. Rejected: it uses the clock of the browser, and a wrong clock would stop each save.
- Close the key in each outcome Query. Rejected: a read would change a row, and rule 4 could not work.

## Consequences

- The Server must accept the Undo with no header before a page sends it. A return to an earlier Server needs a return to the earlier page.
