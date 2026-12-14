#!/usr/bin/env python3
"""Finds modules of apps/web/src that import each other at run time (issue 2259).

A run-time import is a static `import` or `export ... from` statement at the start of a line that
names a `.ts` or `.tsx` module of the source directory by a relative path. An `import type` and an
`export type ... from` are not run-time imports. `import { type A } from` is a run-time import,
because verbatimModuleSyntax keeps it as `import {} from`. The check fails when the run-time
imports make a cycle through any number of modules. For each group of modules that import each
other, it gives the shortest cycle through each module of the group, with no cycle two times.
"""

from pathlib import Path
import re
import sys

SOURCE_DIR = Path(__file__).resolve().parent.parent / "apps/web/src"
IMPORT = re.compile(
    r"""^[ \t]*(?:
        import[ \t]*["']([^"']+)["']
      | import[ \t\n]+(?!type\b)[^;"']*?\bfrom[ \t\n]*["']([^"']+)["']
      | export[ \t\n]*(?:\*(?:[ \t\n]+as[ \t\n]+\w+)?|\{[^}]*\})[ \t\n]*from[ \t\n]*["']([^"']+)["']
    )""",
    re.MULTILINE | re.VERBOSE,
)


def imports(source: Path) -> dict[str, list[str]]:
    """The run-time imports of each module, by the path of the module in the source directory."""
    modules = sorted(path for path in source.rglob("*") if path.suffix in (".ts", ".tsx") and path.is_file())
    names = {path.resolve(): path.relative_to(source).as_posix() for path in modules}
    edges: dict[str, list[str]] = {}
    for path in modules:
        targets = edges.setdefault(names[path.resolve()], [])
        for match in IMPORT.finditer(path.read_text(encoding="utf-8")):
            specifier = next(group for group in match.groups() if group is not None)
            target = names.get((path.parent / specifier).resolve()) if specifier.startswith(".") else None
            if target is not None and target not in targets:
                targets.append(target)
    return edges


def groups(edges: dict[str, list[str]]) -> list[list[str]]:
    """The groups of modules that import each other (the strongly connected components of two or more)."""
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
            if len(group) > 1 or module in edges[module]:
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


def check(source: Path) -> list[str]:
    edges = imports(source)
    found: list[str] = []
    for group in groups(edges):
        for start in group:
            cycle = shortest_cycle(edges, group, start)[:-1]
            first = cycle.index(min(cycle))
            line = " -> ".join(cycle[first:] + cycle[:first + 1])
            if line not in found:
                found.append(line)
    return found


def main() -> None:
    source = Path(sys.argv[1]) if sys.argv[1:] else SOURCE_DIR
    found = check(source)
    if found:
        raise SystemExit(
            "Modules of the Web source import each other at run time:\n"
            + "\n".join(found)
            + "\nMove the shared values to a module that imports none of them, or use `import type`."
        )
    print(f"verified the run-time imports of {len(imports(source))} Web source modules: no cycle")


if __name__ == "__main__":
    main()
