# Admit a Version of a Turn With the Request of Its First Version

重新生成 asks for a second answer to the last turn, and a message can name the Run that it comes after (#2403). Both are forms of `createAgentRun`. The Server reads the message, the Working Target, and the Skills of a version from the stored request of the first version of the turn, so the page keeps no request, and a page that lost it can still make a version.

A version continues the response that the first version continued, or none. So it does not get the answer that it replaces, and a suggestion of an earlier answer that the replaced answer changed has its earlier text again ([ADR 0139](0139-close-the-open-changes-of-a-replaced-answer-at-the-admission-of-its-version.md)).

## Considered options

- A new command kind. Rejected: it needs changes in about 28 places and gives the same sequence and the same answer.
- The inputs from the Context Assembly of the Run. Rejected: it has the resolved targets and the steering inputs, and not the request.

## Consequences

- The admission refuses a version whose selected text is no longer there. The Host would refuse its Run later, but the admission of a version already closes the open changes of the earlier answer ([ADR 0139](0139-close-the-open-changes-of-a-replaced-answer-at-the-admission-of-its-version.md)). A message with such a target is admitted, as before.
