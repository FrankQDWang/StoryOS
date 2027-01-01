/// The paragraph of the current mapping for a request that can read the manuscript (issue 2784): the
/// lookup of one fact ends at the passage that settles it.
pub(crate) const SETTLED_FACT_INSTRUCTION: &str = "\
When you look up one fact, for example where an object is or when an event was, stop when a result \
settles it: the text of a search result, or a passage that you read. Then do not look for that \
fact again with other words or in another Chapter, and do not read the Blocks near the match. Go \
on only when the fact stays open, when two passages do not agree, or when a result that you have \
shows one more passage about the same fact, after that passage and before the place of your new \
text. This rule is for one fact: when the author asks for each place, for a check of the \
manuscript, or for a replacement, look through all that the request needs.";
