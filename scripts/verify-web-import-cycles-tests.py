#!/usr/bin/env python3
"""Tests of scripts/verify-web-import-cycles.py (issue 2259), on source directories that the tests write.

make check-full runs these tests, and make check runs them for a change of the script."""

import importlib.util
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

SCRIPT = Path(__file__).resolve().parent / "verify-web-import-cycles.py"
SPEC = importlib.util.spec_from_file_location("verify_web_import_cycles", SCRIPT)
cycles = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(cycles)


def write(root: Path, files: dict[str, str]) -> None:
    for name, text in files.items():
        (root / name).parent.mkdir(parents=True, exist_ok=True)
        (root / name).write_text(text, encoding="utf-8")


def found(files: dict[str, str]) -> list[str]:
    with tempfile.TemporaryDirectory() as directory:
        write(Path(directory), files)
        return cycles.check(Path(directory))[0]


def with_b(form: str) -> list[str]:
    """The result when a.ts imports b.ts at run time and b.ts has `form`."""
    return found({"a.ts": 'import { b } from "./b.ts";\n', "b.ts": form + "\n"})


class CycleTests(unittest.TestCase):
    def test_two_modules_that_import_each_other_fail(self):
        self.assertEqual(found({
            "a.ts": 'import { b } from "./b.ts";\nexport const a = 1;\n',
            "b.ts": 'import { a } from "./a.ts";\nexport const b = 2;\n',
        }), ["a.ts -> b.ts -> a.ts"])

    def test_a_cycle_through_more_modules_fails(self):
        self.assertEqual(found({
            "a.ts": 'import { b } from "./b.ts";\n',
            "b.ts": 'import { c } from "./nested/c.tsx";\n',
            "nested/c.tsx": 'import { a } from "../a.ts";\n',
            "d.ts": 'import { a } from "./a.ts";\n',
        }), ["a.ts -> b.ts -> nested/c.tsx -> a.ts"])

    def test_two_cycles_through_one_module_give_two_lines(self):
        # The cycles of main at c30be6eb: local-edit-journal.ts is in both.
        self.assertEqual(found({
            "acceptance.ts": 'import { version } from "./journal.ts";\n',
            "journal.ts": 'import { read } from "./acceptance.ts";\nimport { has } from "./upgrade.ts";\n',
            "upgrade.ts": 'import { snapshot } from "./journal.ts";\n',
        }), ["acceptance.ts -> journal.ts -> acceptance.ts", "journal.ts -> upgrade.ts -> journal.ts"])

    def test_a_module_that_imports_itself_is_no_cycle(self):
        # The ticket names a cycle of two or more modules.
        self.assertEqual(found({"a.ts": 'import { a } from "./a.ts";\nexport const a = 1;\n'}), [])

    def test_each_run_time_form_makes_a_cycle(self):
        forms = [
            'import a from "./a.ts";',
            'import * as a from "./a.ts";',
            'import* as a from "./a.ts";',
            'import "./a.ts";',
            'import\n"./a.ts";',
            'import{ one } from "./a.ts";',
            'import {\n  one,\n  two,\n} from "./a.ts";',
            'import { type One, two } from "./a.ts";',
            # verbatimModuleSyntax keeps this import as `import {} from "./a.ts"`.
            'import { type One } from "./a.ts";',
            # A default import with the name `type`.
            'import type from "./a.ts";',
            'export { one } from "./a.ts";',
            'export * from "./a.ts";',
            'export * as $ns from "./a.ts";',
            '/* load */ import "./a.ts";',
            "import {\n  one, // the 'first' one; it closes with }\n  two,\n} from \"./a.ts\";",
            'import { one } from "./a";',
        ]
        for form in forms:
            with self.subTest(form=form):
                self.assertEqual(with_b(form), ["a.ts -> b.ts -> a.ts"])

    def test_an_index_module_of_a_directory_makes_a_cycle(self):
        for index in ("index.ts", "index.tsx"):
            with self.subTest(index=index):
                self.assertEqual(found({
                    "a.ts": 'import { b } from "./dir";\n',
                    f"dir/{index}": 'import { a } from "../a.ts";\n',
                }), [f"a.ts -> dir/{index} -> a.ts"])

    def test_a_type_import_makes_no_cycle(self):
        forms = [
            'import type { One } from "./a.ts";',
            'import  type { One } from "./a.ts";',
            'import\n  type { One } from "./a.ts";',
            'import type {\n  One,\n} from "./a.ts";',
            'import type One from "./a.ts";',
            'export type { One } from "./a.ts";',
            'let one: import("./a.ts").One;',
            '// import { one } from "./a.ts";',
            '/*\nimport { one } from "./a.ts";\n*/',
            'const text = `\nimport { one } from "./a.ts";\n`;',
        ]
        for form in forms:
            with self.subTest(form=form):
                self.assertEqual(with_b(form), [])

    def test_a_module_outside_the_source_directory_makes_no_edge(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            write(root, {
                "src/a.ts": 'import { b } from "../outside/b.ts";\nimport "./a.css";\nimport css from "./a.css?url";\n'
                            'import { c } from "react";\nexport const a = 1;\n',
                "src/a.css": "p {}\n",
                "outside/b.ts": 'import { a } from "../src/a.ts";\nexport const b = 2;\n',
            })
            self.assertEqual(cycles.check(root / "src")[0], [])

    def test_a_relative_specifier_that_names_no_file_fails(self):
        self.assertEqual(found({"a.ts": 'import { b } from "./missing";\nimport "./gone.ts";\n'}), [
            'a.ts: "./missing" names no file', 'a.ts: "./gone.ts" names no file'])

    def test_the_command_fails_on_a_cycle_and_passes_without_one(self):
        with tempfile.TemporaryDirectory() as directory:
            source = Path(directory)
            (source / "a.ts").write_text('import { b } from "./b.ts";\n', encoding="utf-8")
            (source / "b.ts").write_text('import { a } from "./a.ts";\n', encoding="utf-8")
            failed = subprocess.run([sys.executable, SCRIPT, source], capture_output=True, text=True)
            (source / "b.ts").write_text('import type { A } from "./a.ts";\n', encoding="utf-8")
            passed = subprocess.run([sys.executable, SCRIPT, source], capture_output=True, text=True)
        self.assertEqual(failed.returncode, 1)
        self.assertIn("\na.ts -> b.ts -> a.ts\n", failed.stderr)
        self.assertEqual(passed.returncode, 0, passed.stderr)


if __name__ == "__main__":
    unittest.main()
