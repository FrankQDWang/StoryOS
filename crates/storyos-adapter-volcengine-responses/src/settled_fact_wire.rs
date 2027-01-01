/// The paragraph of the current mapping for a request that can read the manuscript (issue 2784): the
/// lookup of one fact ends at the passage that settles it.
pub(crate) const SETTLED_FACT_INSTRUCTION: &str = "\
When you look up one fact, for example where an object is or when an event was, stop when a passage \
of the manuscript settles it. Do not look for that fact again with other words or in another \
Chapter. Go on only when the passage leaves the fact open, when two passages do not agree, \
or when a later passage can have changed it. This rule is for one fact: when the author asks for \
each place, for a check of the manuscript, or for a replacement, look through all that the request \
needs.";
