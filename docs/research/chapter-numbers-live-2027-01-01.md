# Live Run of the Chapter Numbers (2027-01-01)

This report gives the result of the one live run of [#2767](https://github.com/FrankQDWang/StoryOS/issues/2767): the place of a Chapter in the book gives its number ([ADR 0175](../adr/0175-number-the-chapters-by-their-place-in-the-book.md)). The raw evidence is on the Git tag `evidence/chapter-numbers-2027-01-01`: the plan, the scripts and the request guard, each wire payload, the Model Attempts, the ToolCalls, the Runs, and the logs.

**The run passed, with one part of the plan not seen.** The model found 第2章 by its shown number, and it named the 楔子 by its title. No answer and no Work Note has a number below 0. No live read used an address below 0.

## Run

- **Product:** the release package of `240b42722809b2df39684921cc99a1b37fe9523d`, on `volcengine_agent_plan`.
- **Book:** a 楔子 and then the seven Chapters of `crates/storyos-core/src/replacement_manuscript.json`, so 第2章 is the third Chapter of the list. The 楔子 was the open Chapter.
- **Requests:** 9 model requests of 3 Runs (cap 18), 104,129 reported input tokens and 3,503 output tokens. No cap and no stop took effect.

| Request | Chapters read | Requests | Time | Tokens in / out | Answer |
| --- | --- | --- | --- | --- | --- |
| 第2章里发生了什么？用两三句话告诉我。 | 2 | 2 | 6.9 s | 17,521 / 204 | About 第2章 雨夜来客 |
| 楔子里写了什么？它和第2章有没有关系？ | 2, 1 | 3 | 21.7 s | 28,507 / 944 | Names 楔子, 第1章, and 第2章 |
| 那盏青铜灯在哪几章里出现过？把每一章都列出来，每章说一句。 | 2, 6, 1, 3, 4, 5, 7 | 4 | 45.0 s | 58,101 / 2,355 | 楔子和第1、2、3、4、5、7章 |

## Different from the plan

- **No read at -1.** The open Chapter goes with each request, so the model had the text of the 楔子 with no read. Two searches of the third Run returned the 楔子 with the address -1, and the answer named it 楔子. The store test `a_chapter_with_no_number_has_an_address_below_0` and the rehearsal on the fake model make the read.
- **Larger requests.** The largest request has 21,640 input tokens, and the plan expected at most 12,000. It comes after seven reads of a Chapter.
