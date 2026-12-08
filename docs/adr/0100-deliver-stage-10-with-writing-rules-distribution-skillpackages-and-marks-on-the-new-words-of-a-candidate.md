# Deliver Stage 10 with Writing Rules, SkillPackages of the Distribution, and Marks on the New Words of a Candidate

Stage 10 works on the first problem of the author, prose that reads as machine-written (ADR 0096), and the author refused a larger scope with a trial of models, a derivation of the origin of the text, and the learning of preferences from the edits of the author, because it is too complicated and hard to control. Stage 10 adds default writing rules for prose to the Host instructions, standard SkillPackages that the repository tracks and the release package copies, and marks on the new words of a Proposal candidate, and no function of Stage 10 takes a preference from an edit, a rejection, or the text of the author with no request of the author. Each rule states the wanted behaviour, and most rules say when a device is appropriate, because the research of 2026-11-21 found that a list of forbidden phrases has a limited effect and that examples direct the model most.

## Considered options

- A new place for sample passages. Rejected: the Project Instruction has the room, and the author already writes there.
- SkillPackages compiled into the binaries, or a default Skill directory with no setting. Rejected: ADR 0089 keeps the operator as the one who provides Skills, and a default directory changes the context of each Run of each existing test and deployment.
- Marks on the old words and the new words, or the two texts as one paragraph. Rejected by the author after the prototype of 2026-11-21: the underline of the new words keeps the book look of the manuscript.

## Consequences

- The default writing rules are defaults for the style of the prose only. A different style in the author request, in the Project Instruction, in a sample passage that they give, or in the instructions of a Skill applies before them, which is an exception to the rank of a Skill below the Host instructions (ADR 0089). A Skill still gives no permission, no function, no disclosure right, and no authority.
- The capture of Stage 7 that records a preference that the author states in a message stays (ADR 0094).
- The marks use the grey-brown colours of the workspace and no new colour, and no control sets the writing rules or the marks on or off.
