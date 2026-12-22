# Show Only the Results of a Run Below Its Folded Work After the End

After a research Run on the personal instance, the turn showed the plan, a list of the 16 pages that the web searches gave, and the button 用到故事里 between the results, and the author clicked the button as a line of text, which sent a message that the author did not write. On 2026-12-22 the author decided that the button goes, that the plan shows only while the Run works, as the last part of the turn, and that the answer area then keeps only the results: the answer text, each Proposal with its locations, each Research Artifact with its citation list, and the memory line. The process stays above them as the folded lines of the work with the time (ADR 0143), and from that rule the list of the read pages also went, because the chips of a web search step show its pages.

## Considered Options

- Give the button the form of a button. Rejected by the author: the author types the request.
- Keep the plan above the results after the end, as Stage 9 first did (ADR 0103). Rejected by the author: the plan tells what the assistant does now, and a reader of the answer does not need it.
- Move the plan with the text while the spring of the follow is behind the end (ADR 0145). Rejected: the plan then jumps down and back at each new line, and in the recording of the author it has one place on the screen. So while the view follows the end, the plan stays at its place there.
- Put the plan 18 px below the text. Rejected: the text then has less room for the spring than with no plan, and at 100 characters each second its letters were behind the plan in 50 % of the frames. The plan has the free space of the end of the conversation above it, and in the measurement the letters are behind the plan in as many frames as they are below the end of the view with no plan.

## Consequences

- In a turn with more than one version, the row with the counter stays while the Run works. The plan is directly above the row, and the two keep their places.
- The view follows the end of the plan. A plan that is higher than the view hides the text that grows: 12 steps of 100 characters are about 1480 px high.
- The Run read and the stored record keep the plan of a settled Run, and the panel does not show it.
- A page that StoryOS could not capture shows only when a claim of the Research Artifact cites it.
- The line of a call that may have run is not a page that the Run read, and it stays (ADR 0086). The Run read and the Conversation read give it (issue 2539), and the panel does not read the research sources of a Run.
