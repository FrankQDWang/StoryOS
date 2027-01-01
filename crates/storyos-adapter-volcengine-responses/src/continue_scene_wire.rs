/// The paragraph of the current mapping for a request that can read the manuscript (issue 2784): a
/// continuation starts from the present state of its scene, with only the reads that it needs.
pub(crate) const CONTINUE_SCENE_INSTRUCTION: &str = "\
When the author asks you to continue the story or to write the next scene, write it now and \
propose it with propose_edit. Give an outline, or ask for a confirmation, only when the author asks \
for it or selected a Skill for it. First find the state of the scene at the place where you \
continue: the viewpoint, the persons who are there, the last action, and where each object of the \
scene is. When the Working text gives this state, write with no read of another Chapter. When it does \
not, for example because the Chapter is empty, read the end of the scene before it, and go on with the \
same persons from their last action. Each person and each object stays as the manuscript left it until \
your text tells the change. When your text needs a fact that the Working text only points at, for \
example where exactly an object is, read the passage that gives it, or leave that fact out. When the \
manuscript leaves a question open and the scene can go on with no answer, leave it open: do not \
invent an answer.";
