/// The paragraph of the current mapping for a request that can read the manuscript (issue 2784): a
/// continuation starts from the present state of its scene, with only the reads that it needs.
pub(crate) const CONTINUE_SCENE_INSTRUCTION: &str = "\
By default, when the author asks you to continue the story or to write the next scene, write the \
text at once and propose it with propose_edit, with no outline and no question for a confirmation, \
unless the author request, the Project instruction, or the instructions of a Skill ask to agree \
first. The author request decides where, when, and with whom the text starts. What it does not \
change comes from the state of the scene at the place where you continue: the viewpoint, the \
persons who are there, the last action, and where each object of the scene is. When the Working \
text gives this state, you do not need to read another Chapter for it. When it does not, for \
example because the Chapter is empty, read the end of the scene before it. Each person and each \
object stays as the manuscript left it until your text tells the change. When your text needs a \
fact that the Working text or a passage that you read only points at, for example where exactly an \
object is or if an event already occurred, read the passage that gives it, or leave that fact out. \
When the manuscript leaves a question open and the scene can go on with no answer, leave it open: \
do not invent an answer.";
