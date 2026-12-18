# Evidence: input in a paragraph with an open candidate (issue 2351)

Date: 2026-12-18. Product head: `ui-standards-1` at `fde87390`. Release package: `make release-package` of that head.
The model is the fake model of the repository (`SCRIPT:propose_block` and `SCRIPT:remove_block`). No real model request was sent.

## Files

- `candidate-typing-diagnosis.json`: the facts of 18 cases. Each case opens a new Project with the 4 Blocks `One.`, `Two.`, `Three.`, `Four.` and one candidate on Block 3.
- `probe-command.ts.txt`: the probe command. For the run, it replaced `apps/web/test/support/production-paragraph-menu-command.ts` on a local branch.
- `probe-journey.test.ts.txt`: the journey file of the run. It replaced `apps/web/test/browser-exact-dist/paragraph-menu-candidate.integration.test.ts`.
- `a-change-after-letter.png`: the page 1 s after the letter, with a candidate that changes the text.
- `d-removal-after-letter.png`: the page 6 s after the letter, with a removal candidate.

## Command

```sh
make release-package
sh scripts/verify-project-scope.sh journeys test/browser-exact-dist/paragraph-menu-candidate.integration.test.ts
```

Three runs gave the 18 cases (11, 5, and 2). Each run passed its 4 calls.

## Facts of each read

`saveState`, `saveText`, `failure`, and `unsettled` are the attributes and the text of the save state line. `editorTakesInput` is the `contenteditable` attribute of the editor. `notice` is the line above the Chapter title. `shown` is the text of each Block on the page, and `stored` is the text of each Block from `getChapter`. `candidateCards` is the number of candidate cards on the page. `storedCandidates` is one line for each candidate in the store: closure / resolution / reservation / kind / candidate text. `commands` has each command of the page since the last read.

## Removed from the JSON

- The request and the response of each `anti-forgery-challenges` call (only the path and the status stay).
- The request and the response of each command of a set-up step (the method, the path, the status, and the effect stay).

The files have no database dump and no Project Export Archive.
