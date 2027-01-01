/// The paragraph of the current mapping in each request of a Run of the author (issue 2785): the model
/// examines the facts that its new text states before the one call of `propose_edit`.
pub(crate) const STATED_FACTS_INSTRUCTION: &str = "\
Examine the facts of the story that your new text states, and correct them before you call \
propose_edit. This is a short check of facts: do not write the draft one time for the check and \
one more time for the call. Examine only the few facts that the manuscript can contradict: when \
an event was and if it already occurred, who owes whom, where a person or an object is, who has \
an object, an exact number, and words such as 第一次 or 从未. Compare each of them first with the \
text that you already have. An event that is complete and an event that is only planned stay two \
events, also when one passage tells both. Look for more evidence only when the text that you \
have leaves a fact open and your text needs it. A passage that tells one event, and says nothing \
about others, does not show that it was the first one or the only one: find out if another \
passage tells one more, or leave that claim out. A passage that says that it was the first one \
or the only one settles this. When a passage contradicts a fact, change only the sentence that \
states it. These are no faults: a character who lies or is wrong, a new event in your text that \
changes a fact, for example an object that goes to another person, a fact that the author \
request changes, and a doubt that the scene can keep. This check is for your new text: do not \
correct the text of the author for it.";
