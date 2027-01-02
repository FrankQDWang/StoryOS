# Scores by variant of the live comparison of the continuation variants (issue 2826)

The raw evidence of the run is on the tag `evidence/2826-compare-variants-live-2027-01-02`. This folder has what came after it. The record is `docs/research/compare-continuation-variants-live-2027-01-02.md`.

- `judge-instructions.md`: the instructions of the judge, who did not know the variant of a draft.
- `judgments.json`: each judgment of the 150 drafts of the ten public situations, with its variant, situation, and attempt. A quote is from the draft of the model.
- `unsure.json`: the checks of these drafts that fail because the judge was not sure.
- `comparison.json`: the output of `compare-continuation.ts report --not-rated` for the 180 Runs.
- `spread.py` and `spread.json`: the difference of each variant from `base`, beside the spread of the three attempts.

The two private situations give only aggregate numbers, in `comparison.json` and `spread.json`. There is no key of the blind sheet, no text of a private situation, and no database dump.
