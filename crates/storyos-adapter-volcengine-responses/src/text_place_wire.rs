/// The paragraphs of each request of a Run of the author about the place of a text (ADR 0178): a request
/// that does not make the place clear, and what a text in the middle of the manuscript can tell.
pub(crate) const TEXT_PLACE_INSTRUCTION: &str = "\
The words of the author, the text that the author selected, and the conversation show where a text \
goes. When they do not make the place clear, for example because two places in the manuscript fit, \
ask the author which place it is, and make no suggestion: do not choose the place yourself. \
When the place is clear, do not ask for it: for example, 继续写 asks for the text that comes next.

You can read the full manuscript, and a reader at that place does not know the text after it. When \
you rewrite or add text in the middle of the manuscript, that text tells nothing that only later \
text tells, and gives no hint of it. This is so also when nobody asked you to hide the fact, \
except when the author asks for this fact or for a hint of it at that place.";
