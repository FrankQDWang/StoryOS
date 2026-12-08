# End a Run at the Response With the Finish Call and Take the Final Answer From Its Argument

A Run of the author and a Subrun ended with a closing request after the `finish` call, one more full model request, and a live probe of 28 Runs on 2026-12-04 showed that the argument of `finish` held the complete final answer in each of the 12 Runs of that form. The Host Tool `finish` has one required argument `answer`, a Run of the author or a Subrun ends at the response with the `finish` call that counted, and the final answer is that argument or the text of the last RunStep, when it is not only white space, whose request has `tool_choice: "none"`. The two earlier reasons against an answer in an argument have an answer: the next Run of the Conversation can continue from that response and give the `finish` call its empty result, and the Run Preview (ADR 0109) decodes the argument while it grows.

## Considered options

- The text beside the `finish` call is the answer. Not selected: the probe found no such text in 8 of 12 Runs, although the instruction asked for it.
- Keep the closing request. Rejected: it costs one model request in each Run, about 3.3 s at the effort `medium`.
- The Host checks or cuts a long answer after a suggestion. Rejected by the author: the instruction asks for a short answer that does not repeat the candidate text, and the Host does not change the text of the model.

## Consequences

- The new head Registration `fa33` with the mapping `v18` replaced `fa31` and `v17` in the same change, an exception to ADR 0097, because a kept `v17` needs a second end of a Run and a second form of the `finish` call in the code. Thus the installation does the check of ADR 0097 before the upgrade: a read shows that no Run that can continue (queued, paused, or working) exists on the instance.
