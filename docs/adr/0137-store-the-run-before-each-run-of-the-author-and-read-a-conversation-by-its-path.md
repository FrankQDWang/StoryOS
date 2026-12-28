# Store the Run Before Each Run of the Author, and Read a Conversation by Its Path

重新生成 makes a second version of a turn, and a branch starts a new Conversation after a Run of another one (#2401). So the Runs of a Project are a tree, and each author Run stores the Run before it in `predecessor_run_id`. A version also stores the first version of its turn. Each reader of the turns, for example the earlier turns of a request, walks this path and not "the Runs of the Conversation". One set of SQL fragments in `agent_run_path.rs` owns the walk.

The prior response and its recovery use the path only in the same Conversation, because StoryOS never continues a response of another one.

## Considered options

- Copy the Runs of the original into a branch. Rejected: two rows then have the same turn, and each reader must know which one is the copy.
- Write the Run before each old row in the migration. Rejected: the order of the old rows already gives it, and the long update holds the table for each Project.

## Consequences

- The order of `run_id` is the order of admission in a Conversation. The admission refuses a Run with a smaller `run_id` as `conversation_busy`. The page then puts the message back in the composer, and the next send has a new `run_id`. So no path has a cycle.
