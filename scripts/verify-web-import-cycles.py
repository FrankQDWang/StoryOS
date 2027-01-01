#!/usr/bin/env python3
"""Finds modules of apps/web/src that import each other at run time (issue 2259).

The check reads the code of each `.ts` and `.tsx` module with each comment and the content of each
template literal as spaces, at the same indexes. A run-time import is a static `import` or
`export ... from` statement at the start of a line. An `import type` and an `export type ... from`
are not run-time imports. `import { type A } from` is a run-time import, because
verbatimModuleSyntax keeps it as `import {} from`. A relative specifier names the exact path, the
path with `.ts` or `.tsx`, or the `index.ts` or `index.tsx` of that directory, as the Bundler module
resolution does. A relative specifier that names no file fails the check. A module outside the
source directory, or a file that is not a module, makes no edge.

The check fails when the run-time imports make a cycle through two or more modules. For each group
of modules that import each other, it gives the shortest cycle through each module of the group,
with no cycle two times.
"""

from collections.abc import Callable
from pathlib import Path
import re
import sys

SOURCE_DIR = Path(__file__).resolve().parent.parent / "apps/web/src"
STATEMENT = re.compile(
    r"""^[ \t]*(?:
        import\s*(?P<side_quote>["'])(?P<side>[^"'\n]*)(?P=side_quote)
      | import(?![\w$])(?P<clause>[\w$\s{},*]*?)\bfrom\s*(?P<quote>["'])(?P<named>[^"'\n]*)(?P=quote)
      | export\s*(?:\*\s*(?:as\s+[\w$]+\s*)?|\{[\w$\s,]*\}\s*)from\s*(?P<export_quote>["'])(?P<exported>[^"'\n]*)(?P=export_quote)
    )""",
    re.MULTILINE | re.VERBOSE,
)
# `import type { A }`, `import type * as A`, and `import type A from`; `import type from` imports a default named `type`.
TYPE_ONLY = re.compile(r"\s*type(?:\s*[{*]|\s+[\w$]+\s*$)")
Blank = Callable[[int, int], None]
WORD = re.compile(r"[A-Za-z_$][\w$]*|\d[\w.]*")
# After these words, a `/` starts a regular expression and not a division.
BEFORE_EXPRESSION = {"await", "case", "delete", "do", "else", "in", "instanceof", "new", "of", "return",
                     "throw", "typeof", "void", "yield"}


def code(text: str) -> str:
    """The text with each comment and the content of each template literal as spaces, at the same indexes."""
    out = list(text)

    def blank(start: int, end: int) -> None:
        for index in range(start, end):
            if out[index] != "\n":
                out[index] = " "

    scan(text, 0, blank, in_template=False)
    return "".join(out)


def scan(text: str, index: int, blank: Blank, in_template: bool) -> int:
    """Reads code from `index` to the end, or to after the `}` that closes a template expression."""
    depth = 0
    after_value = False
    while index < len(text):
        character = text[index]
        if text.startswith("//", index):
            end = text.find("\n", index)
            end = len(text) if end < 0 else end
            blank(index, end)
            index = end
        elif text.startswith("/*", index):
            end = text.find("*/", index + 2)
            end = len(text) if end < 0 else end + 2
            blank(index, end)
            index = end
        elif character in "'\"":
            index = string_end(text, index)
            after_value = True
        elif character == "`":
            end = template_end(text, index, blank)
            blank(index + 1, end - 1)
            index = end
            after_value = True
        elif character == "/" and not after_value:
            index = expression_end(text, index)
            after_value = True
        elif character.isspace():
            index += 1
        elif word := WORD.match(text, index):
            after_value = word.group(0) not in BEFORE_EXPRESSION
            index = word.end()
        else:
            if character == "{":
                depth += 1
            elif character == "}":
                if in_template and depth == 0:
                    return index + 1
                depth -= 1
            after_value = character in ")]}"
            index += 1
    return len(text)


def string_end(text: str, start: int) -> int:
    index = start + 1
    while index < len(text) and text[index] not in (text[start], "\n"):
        index += 2 if text[index] == "\\" else 1
    return index + 1 if index < len(text) and text[index] == text[start] else index


def template_end(text: str, start: int, blank: Blank) -> int:
    index = start + 1
    while index < len(text):
        if text[index] == "\\":
            index += 2
        elif text[index] == "`":
            return index + 1
        elif text.startswith("${", index):
            index = scan(text, index + 2, blank, in_template=True)
        else:
            index += 1
    return len(text)


def expression_end(text: str, start: int) -> int:
    """The end of the regular expression literal at `start`, with its flags."""
    index, in_class = start + 1, False
    while index < len(text) and text[index] != "\n":
        character = text[index]
        if character == "\\":
            index += 2
            continue
        index += 1
        if character == "[":
            in_class = True
        elif character == "]":
            in_class = False
        elif character == "/" and not in_class:
            break
    word = WORD.match(text, index)
    return word.end() if word else index


def resolve(module: Path, specifier: str) -> Path | None:
    base = module.parent / specifier
    for candidate in (base, Path(f"{base}.ts"), Path(f"{base}.tsx"), base / "index.ts", base / "index.tsx"):
        if candidate.is_file():
            return candidate.resolve()
    return None


def imports(source: Path) -> tuple[dict[str, list[str]], list[str]]:
    """The run-time imports of each module, by its path in the source directory, and each relative
    specifier that names no file."""
    modules = sorted(path for path in source.rglob("*") if path.suffix in (".ts", ".tsx") and path.is_file())
    names = {path.resolve(): path.relative_to(source).as_posix() for path in modules}
    edges: dict[str, list[str]] = {}
    missing: list[str] = []
    for path in modules:
        name = names[path.resolve()]
        targets = edges.setdefault(name, [])
        for match in STATEMENT.finditer(code(path.read_text(encoding="utf-8"))):
            if match.group("clause") is not None and TYPE_ONLY.match(match.group("clause")):
                continue
            specifier = match.group("side") or match.group("named") or match.group("exported") or ""
            # Vite gives the address of the file, and not its content.
            specifier = specifier.removesuffix("?url")
            if not specifier.startswith("."):
                continue
            target = resolve(path, specifier)
            if target is None:
                missing.append(f'{name}: "{specifier}" names no file')
            elif target in names and names[target] not in targets:
                targets.append(names[target])
    return edges, missing


def groups(edges: dict[str, list[str]]) -> list[list[str]]:
    """The groups of two or more modules that import each other (the strongly connected components)."""
    index: dict[str, int] = {}
    low: dict[str, int] = {}
    stack: list[str] = []
    found: list[list[str]] = []

    def visit(module: str) -> None:
        index[module] = low[module] = len(index)
        stack.append(module)
        for target in edges[module]:
            if target not in index:
                visit(target)
                low[module] = min(low[module], low[target])
            elif target in stack:
                low[module] = min(low[module], index[target])
        if low[module] == index[module]:
            group = []
            while True:
                member = stack.pop()
                group.append(member)
                if member == module:
                    break
            if len(group) > 1:
                found.append(sorted(group))

    for module in sorted(edges):
        if module not in index:
            visit(module)
    return sorted(found)


def shortest_cycle(edges: dict[str, list[str]], group: list[str], start: str) -> list[str]:
    """The shortest cycle from `start` back to it, inside `group`."""
    paths = {start: [start]}
    queue = [start]
    for module in queue:
        for target in edges[module]:
            if target == start:
                return paths[module] + [start]
            if target in group and target not in paths:
                paths[target] = paths[module] + [target]
                queue.append(target)
    raise AssertionError(f"no cycle through {start}")


def check(source: Path) -> tuple[list[str], int]:
    """Each relative specifier that names no file and each cycle, and the count of modules."""
    edges, found = imports(source)
    for group in groups(edges):
        for start in group:
            cycle = shortest_cycle(edges, group, start)[:-1]
            first = cycle.index(min(cycle))
            line = " -> ".join(cycle[first:] + cycle[:first + 1])
            if line not in found:
                found.append(line)
    return found, len(edges)


def main() -> None:
    source = Path(sys.argv[1]) if sys.argv[1:] else SOURCE_DIR
    found, count = check(source)
    if found:
        raise SystemExit(
            "The run-time imports of the Web source name no file or make a cycle:\n"
            + "\n".join(found)
            + "\nMove the shared values to a module that imports none of them, or use `import type`."
        )
    print(f"verified the run-time imports of {count} Web source modules: no cycle")


if __name__ == "__main__":
    main()
