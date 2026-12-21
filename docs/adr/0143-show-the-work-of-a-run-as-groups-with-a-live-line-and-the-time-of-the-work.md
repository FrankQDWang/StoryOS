# Show the Work of a Run as Groups With a Live Line and the Time of the Work

The panel showed a list of each Tool Use while a Run worked, a status line `正在处理…` below it, a card for each Subrun, and after the end one line `做了 N 步` (ADR 0119, ADR 0124). A Run of 60 seconds or more filled the panel with lines, and the author did not see which step worked now. The author approved sample 13 of the specification of issue 2495 on 2026-12-21. This ADR records the display of that sample for the work of a Run. Issue 2501 gives the place of a Steering Input, and issue 2502 gives the sources of a web search step.

## The Display

The panel reads the ordered list of the Run read (the Run Timeline, issue 2497). A group is the Tool Uses and the Subrun entries between two items of another kind. Each group shows in the order of the list:

- A group with a step that works is the live line: the symbol of the kind of the newest step that works, its present words, and a shimmer over the words. The shimmer stops with reduced motion. A Subrun that works has the words `正在做子任务「<title>」…`.
- When no step works and no text grows, the live line is `正在处理…` at the end of the work. No status line shows above a text that grows.
- A group whose steps are complete is one folded line with the counts of its Chapter reads and of its searches of the manuscript, of the Memory, and of the web, for example `读了 2 章 · 搜索了 2 次`. A group with no such step shows `做了 N 步`.
- A click opens and closes a group, during the work and after the end. An open group shows one line for each step with the symbol of its kind and the words of ADR 0119.
- A Subrun entry is one line with its state at the right (`进行中`, `已完成`, `没有结论`, or `已停止`), and the line opens the Subrun drawer with its steps (ADR 0103).
- After the end, the last folded line starts with the time of the work: `用时 42 秒` or `用时 1 分 12 秒`, from the start time to the stored end time of the Run. A Run with no stored end time shows no time.

While the Run works, the work is above the plan list. After the end, the plan list is above the work, and the work is above the first result. The work keeps its place in the page, so an open group and an open Subrun drawer stay open at the end.

## The Same Turn at Each Time

A turn must not change its look when the next turn starts or at a reload. So the Conversation read gives the ordered list, the start time, and the end time of each Run, from the same order function as the Run read. It reads only the rows that it reads today, and it has no new query for each Run. A Run from before the Run Timeline has no list, and the panel then shows its Tool Uses and then its Subruns as folded groups.

## Considered Options

- Keep the list of ADR 0119 while the Run works. Replaced: this ADR replaces the list of each Tool Use above the status line of ADR 0119 with the live line and the folded groups. The words of each step and the read of the Tool Uses of ADR 0119 stay.
- Keep the one line `做了 N 步` of ADR 0124. Replaced: this ADR replaces that line with one folded line for each group, with the counts and, on the last line, the time of the work. The rules of ADR 0124 for the place of a failure sentence and for the steps that go into the fold stay.
- Give a Run with no stored end time a time from another source, for example its last event. Rejected: a Run that ended before migration 0018 has no stored end time, and the author decided that such a Run shows no time.
