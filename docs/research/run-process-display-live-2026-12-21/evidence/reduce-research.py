"""Reduces each research result in the Run reads of a live-run output directory, after live.ts.

live.ts keeps only the summary of a research result in the wire payloads and in tool-calls.json. The context of a Run
read also has the result, as a `<tool_result source="<call id>">` text. This script puts the same summary in its place:
the digest of the text, its size, and the URL and title of each source. The research call identifiers come from the
wire payloads that live.ts reduced.

Usage: python3 -I reduce-research.py <output directory>
"""

import hashlib
import json
import pathlib
import re
import sys

out = pathlib.Path(sys.argv[1])
research = set()
for wire in sorted((out / "wire").glob("*.json")):
    text = wire.read_text(encoding="utf-8")
    research.update(re.findall(r'"call_id": "([^"]+)",\s*"output": \{\s*"reduced_research_result"', text))
URL = re.compile(r"https?://[^\s\"'<>)\]\\]+")
TITLE = re.compile(r'"?[Tt]itle"?\s*[:=]\s*"?([^"\n\\]{1,200})')
SOURCE = re.compile(r'^<tool_result source="([^"]+)"')


def summary(text):
    return {
        "result_digest_of_text": "sha256:" + hashlib.sha256(text.encode("utf-8")).hexdigest(),
        "result_characters": len(text),
        "result_sources": list(dict.fromkeys(URL.findall(text))),
        "result_titles": list(dict.fromkeys(title.strip() for title in TITLE.findall(text))),
    }


def reduce(value):
    if isinstance(value, dict):
        return {key: reduce(inner) for key, inner in value.items()}
    if isinstance(value, list):
        return [reduce(inner) for inner in value]
    match = SOURCE.match(value) if isinstance(value, str) else None
    if match and match.group(1) in research:
        return {"reduced_research_result": summary(value)}
    return value


changed = 0
for read in sorted((out / "reads").glob("*.json")):
    before = json.loads(read.read_text(encoding="utf-8"))
    after = reduce(before)
    if after != before:
        changed += 1
        read.write_text(json.dumps(after, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
print(f"research calls {len(research)}, reads changed {changed}")
