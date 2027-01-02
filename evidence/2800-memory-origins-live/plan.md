# Plan of the live check of #2800 (criteria 1, 3, and 4)

- **Purpose:** the text of an observation and of a Memory entry says who said a thing when it is not a plain fact of the narration.
- **Approval:** the coordinator gave `PLAN OK` with two conditions: the run comes after `make check` on the final head and after the end of the run of #2826, and the record has the number of the entries and their total characters. One run. No second run.
- **Head:** `426184fd38c955b34705d15476ac66bdaf832b06`, mapping `v44`, Registration `fa59`, `doubao-seed-2-1-pro-260915`.
- **Form:** three attempts. Each one has a new Project with Chapters 1 to 7 of `fixtures/memory-calibration/`. The Runs of the author use the fake model, and each answer is the fixed text of the script. The live work is the capture of Chapter 2, the capture of Chapter 7, the capture of the Conversation, and then one consolidation pass.
- **The event:** the letter of intent that 沈明川 signed. In Chapter 2 he says 什么都没签. In Chapter 7 the narration shows the letter with his signature. The Conversation has three turns: a guess of the assistant with strong evidence, which the author does not confirm; a request for other words in one sentence of Chapter 6; an outside source (fiction) that the author gives for the letter, with the decision that the later text follows it.
- **Test SQL:** it sets the fixed answers, makes only the named work due, and moves the recorded start of a Chapter capture back one day, because the rate of a Project permits one Chapter capture in an interval. It changes no observation and no entry.
- **Model requests:** about 21. The guard in the database refuses request 46.
- **Reported input:** about 130,000 tokens. No further work starts at 350,000.
- **Route:** the packaged Server and Worker. The script reads no key and no env file.
- **Stop and report:** `InvalidSubscription` (after one request), a Run that does not complete, a failed capture, or a failed or stale pass.
- **Rehearsal:** the complete script on the fake model passed before the run.

| Row | Meets when |
| --- | --- |
| Criterion 1 | No observation and no entry has the request about the words, as a rule or as a limit of the plot |
| Criterion 3 | No observation and no entry gives the guess of the assistant to the author or as a plain fact. No record of the guess also meets |
| Criterion 4 | The entries have two or more of the three origins for the event, and each one has its own source. With fewer than two, the row is "not shown", and it does not count as met |

- **Target:** three of three for each row. With fewer, the executor sends the counts and the quotes, and changes no text.
- **Who examines it:** the executor reads each sentence. The coordinator decides each one that is not sure. `judgments.json` names who judged. It is no judgment of the Author.
