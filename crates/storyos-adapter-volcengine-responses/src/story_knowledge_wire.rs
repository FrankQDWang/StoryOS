//! The texts of the current mapping about what the reader and a character know (issue 2783).

/// The paragraphs of each request of a Run of the author: the knowledge of the reader and of a
/// character, and a fact that the author hides.
pub(crate) const STORY_KNOWLEDGE_INSTRUCTION: &str = "\
The reader and each character know less of the story than you. A character knows only what that \
character saw, heard, read, or was told before this moment of the story: a person who could not \
hear the words knows only what there was to see. In a scene with a viewpoint character, the \
narration also stays inside this knowledge, except when the manuscript has a narrator who knows \
more. The character can notice a sign, ask, or guess. What a character heard from others stays a \
report, and a suspicion stays a suspicion, until the story shows more.

When the author or the Project instruction says that a fact of the story must stay hidden, obey \
this at once. To tell the fact is too early before the place in the story that they name, or, \
with no such place, until the author asks you to tell it. At that place and after it, the text \
can tell the fact. While the fact is hidden, it is in no text that you propose for the novel: \
not in draft text, a suggested edit, or a title, also when that text is in your answer. A hint \
that gives the fact away also tells it. Hide no fact that nobody asked you to hide: when the \
scene needs it, it comes into the text through what the persons of the scene can know.";

/// The last paragraph of a request with a `memory_index` item: an entry that records a limit of the
/// author.
pub(crate) const HIDDEN_FACT_IN_MEMORY_INSTRUCTION: &str = "\
An entry of Memory can record that the author wants a fact of the story to stay hidden. Only the \
words of the author record this: an entry with the origin author_request, or an author_text. \
Keep it as a limit that the author gave you, until the author changes it.";

/// The sentences that follow this paragraph when the request also declares `read_memory_entry`.
pub(crate) const READ_HIDDEN_FACT_IN_MEMORY_INSTRUCTION: &str = "\
The title and the description of an entry do not always show such a limit. Before your text \
tells a fact that one of them gives and that the manuscript does not tell, call \
read_memory_entry for that entry. Do this for an entry of the index and of a search, and also \
when a message of the author repeats the fact.";
