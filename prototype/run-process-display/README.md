# Prototype: the work of a Run in the writing assistant panel

This directory is throwaway prototype material for the specification
[Show the work of a Run in time order, end a Run at its answer, and restore web research](https://github.com/FrankQDWang/StoryOS/issues/2495).
It is not product code, and it does not go to `main`.

- `ui-standards-mock-13.html`: sample 13, the accepted form of the panel. Frames 1, 2, 3, 4a, and 5 are the decision of the author of 2026-12-21. Frame 0 is the product of that day, and frame 4b was not selected. The list at the end names each new value and part.
- `build-mock-13.py`: the generator of the sample.
- `stream-smoothness-prototype.html`: the accepted stream behaviour. The left column is the product of that day, and the right column is the new behaviour. Section 2 of its script is the pacing, the fade, and the follow. Add `?measure` to the address for the numbers.

Verdict of the stream prototype: with arrivals each 500 ms, the page alone gives new text in 58% of the frames, a 90th percentile gap of 33 ms, and no jump of the view.

Notes for the port:

- In Chrome, remove the fading element before the append to the text node. The other order moves full-width punctuation.
- Do not transform a fading character. A transform changes the Chinese line breaks.
- The follow needs about 56 px of free space below the newest line.
- The Markdown parser must only append during a stream.
- Safari and Firefox are not tested.
