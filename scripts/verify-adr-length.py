#!/usr/bin/env python3
"""Fails for an ADR whose text after the title line has more than WORD_LIMIT words (docs/agents/domain.md).

A word is what `wc -w` counts. The argument names another directory for a test.
"""

from pathlib import Path
import sys

WORD_LIMIT = 250


def main():
    directory = Path(sys.argv[1] if len(sys.argv) > 1 else "docs/adr")
    long = []
    for file in sorted(directory.glob("[0-9]*-*.md")):
        words = len(file.read_bytes().partition(b"\n")[2].split())
        if words > WORD_LIMIT:
            long.append(f"{file}: {words} words after the title line, and the limit is {WORD_LIMIT}")
    print("\n".join(long), end="\n" if long else "", file=sys.stderr)
    return 1 if long else 0


if __name__ == "__main__":
    sys.exit(main())
