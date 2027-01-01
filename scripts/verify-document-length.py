#!/usr/bin/env python3
"""Fails for a document with more words than its limit. A word is what `wc -w` counts.

- An ADR has at most ADR_WORDS words after the title line (docs/agents/domain.md).
- docs/agents/delivery.md has at most DELIVERY_WORDS words (ADR 0070).

The argument names another root directory for a test.
"""

from pathlib import Path
import sys

ADR_WORDS = 250
DELIVERY_WORDS = 3500


def main():
    root = Path(sys.argv[1] if len(sys.argv) > 1 else ".")
    delivery = root / "docs/agents/delivery.md"
    documents = [(file, file.read_bytes().partition(b"\n")[2], ADR_WORDS, " after the title line")
                 for file in sorted((root / "docs/adr").glob("[0-9]*-*.md"))]
    documents.append((delivery, delivery.read_bytes(), DELIVERY_WORDS, ""))
    long = [f"{file.relative_to(root)}: {words} words{part}, and the limit is {limit}"
            for file, text, limit, part in documents if (words := len(text.split())) > limit]
    if long:
        print("\n".join(long), file=sys.stderr)
    return 1 if long else 0


if __name__ == "__main__":
    sys.exit(main())
