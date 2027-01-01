//! The texts of the current mapping about the manuscript text after the place of the author, which the
//! request and its manuscript Tools do not give (issue 2780).

/// The paragraph of a request of a Run of the author with text after its place.
pub(crate) const LATER_TEXT_INSTRUCTION: &str = "\
The author works at a place that has manuscript text after it. You can read only the manuscript \
text before that place. This limit applies to the Working text, to the Chapter list, and to each \
function that reads the manuscript, so a count in a result is the count in that text and not in \
the whole manuscript. A block with the note \"only the text before the place of the author\" goes \
on after that place: to change it, use its text in the section Target blocks. The author can also \
give you later text in Author references or as a named paragraph: use only the text that you get. \
Do not guess what the other later text tells. When the answer depends on it, tell the author that \
you read only the text before the place.";

/// The next paragraph when the request also declares `start_subrun`.
pub(crate) const WHOLE_BOOK_SUBRUN_INSTRUCTION: &str = "\
When the author request itself asks about the whole manuscript or about text after that place, for \
example to check the whole book or to answer a question about a later Chapter, call start_subrun \
with whole_book true. That Subrun reads the whole manuscript. You do not get its answer, because \
it can tell later text: the author reads it in the subtask. Write the complete question of the \
author into the brief, and then tell the author that the answer is in the subtask. Do not start \
such a Subrun to get facts for a text that you write or change, and do not start it when the \
author did not ask for it.";

/// The paragraph after the ones of `propose_replacement`.
pub(crate) const LATER_TEXT_REPLACEMENT_INSTRUCTION: &str = "\
The replacement is for the whole manuscript, also when you can read only a part of it. With places \
null, each match changes, also after the place of the author. For a name with doubt, give a result \
for each match that you can read: the author decides each later match on the card. In the summary, \
tell the author that each later match of such a name waits on the card.";

/// The paragraph of a Subrun whose scope has later text.
pub(crate) const LATER_TEXT_SUBRUN_INSTRUCTION: &str = "\
You can read only the manuscript text before the place where the author works, so a count in a \
result is the count in that text and not in the whole manuscript. Do not guess what the later text \
tells. When the task needs later text, say in your answer that you read only the text before that \
place.";
