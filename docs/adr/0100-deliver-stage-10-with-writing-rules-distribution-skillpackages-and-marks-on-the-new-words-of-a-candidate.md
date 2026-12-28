# Deliver Stage 10 with Writing Rules, SkillPackages of the Distribution, and Marks on the New Words of a Candidate

The first problem of the author is prose that reads as machine-written (ADR 0096). Stage 10 adds default writing rules to the Host instructions, standard SkillPackages that the release package copies, and marks on the new words of a candidate. The author refused a larger scope with a trial of models, the origin of the text, and the learning of preferences from the edits, because it is too complicated and hard to control. So no function of Stage 10 takes a preference from an edit, a rejection, or the text of the author with no request of the author. The capture of a preference that the author states in a message stays (ADR 0094).

## Considered options

- A list of forbidden phrases. Rejected: the research of 2026-11-21 found that it has a limited effect, so each rule states the wanted behaviour.
- A default Skill directory with no setting. Rejected: ADR 0089 keeps the operator as the one who provides Skills.
- Marks on the old words and the new words. Rejected by the author after a prototype: the underline of the new words keeps the book look.

## Consequences

- The writing rules are defaults for the style only. The author request, the Project Instruction, a sample passage, or a Skill comes before them. For a Skill this is an exception to its rank in ADR 0089.
