// Print the texts that each exact-dist journey names as JSON: {text: [journey files]}. scripts/check_area.py reads it in
// the directory of the repository. A text is a string literal with a Chinese character, and each such part between
// quotes in a literal, for example 稿件目录 in `nav[aria-label="稿件目录"]`. The literals of a journey are those of its
// file, of the files `production-*` whose command it calls, and of each file under apps/web/test/ that one of these
// files imports, also through another file. test/support/browser-commands.ts gives the command of each scenario.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const web = resolve(dirname(fileURLToPath(import.meta.url)), "../apps/web/package.json");
const { parseAst, transformWithEsbuild } = await import(pathToFileURL(createRequire(web).resolve("vite")));
const TESTS = "apps/web/test/", JOURNEYS = `${TESTS}browser-exact-dist`, COMMANDS = `${TESTS}support/browser-commands.ts`;

function* nodes(value) {
  if (value === null || typeof value !== "object") return;
  if (typeof value.type === "string") yield value;
  for (const child of Object.values(value)) yield* nodes(child);
}
const parse = async (file) => [...nodes(parseAst(
  (await transformWithEsbuild(readFileSync(file, "utf8"), file, { target: "esnext", sourcemap: false })).code))];
const literals = (tree) => [...nodes(tree)].flatMap((node) => node.type === "Literal" && typeof node.value === "string"
  ? [node.value] : node.type === "TemplateElement" ? [node.value.cooked ?? ""] : []);
const texts = (tree) => literals(tree)
  .flatMap((literal) => [literal, ...[...literal.matchAll(/(["'])(.*?)\1/gsu)].map((match) => match[2])])
  .filter((text) => /\p{Script=Han}/u.test(text));
/** [the local names, the file] of each import of `file` from a file under apps/web/test/. */
const imports = (file, tree) => tree.filter((node) => /^(?:Import|ExportNamed|ExportAll)Declaration$/u.test(node.type)
  && node.source?.value.startsWith(".")).flatMap((node) => {
  const path = join(dirname(file), node.source.value);
  const found = [path, `${path}.ts`, `${path}.tsx`].find((name) => /\.tsx?$/u.test(name) && existsSync(name));
  return found?.startsWith(TESTS) ? [[(node.specifiers ?? []).map(({ local }) => local.name), found]] : [];
});

const commands = await parse(COMMANDS);
const commandFiles = new Map(imports(COMMANDS, commands).filter(([, file]) => file.includes("/production-"))
  .flatMap(([names, file]) => names.map((name) => [name, file])));
const filesOf = (tree) => [...nodes(tree)].filter((node) => node.type === "CallExpression")
  .map((node) => commandFiles.get(node.callee.name)).filter((file) => file !== undefined);
const isScenario = (node) => node.type === "MemberExpression" && node.property.name === "scenario";
const scenarios = new Map();
let otherScenario = [];
for (const node of commands) {
  if (node.type !== "IfStatement" || ![...nodes(node.test)].some(isScenario)) continue;
  for (const scenario of literals(node.test)) scenarios.set(scenario, filesOf(node.consequent));
  // The last `else` has the scenarios that no condition names.
  if (node.alternate !== null && node.alternate.type !== "IfStatement") otherScenario = filesOf(node.alternate);
}
if (scenarios.size === 0 || otherScenario.length === 0) {
  throw new Error(`${COMMANDS} has no command for each scenario`);
}

const files = new Map();
async function read(file) {
  if (!files.has(file)) {
    const tree = await parse(file);
    const scenarioNames = tree.filter((node) => node.type === "Property" && node.key.name === "scenario")
      .flatMap((node) => literals(node.value));
    files.set(file, { texts: texts(tree), scenarioNames, uses: imports(file, tree).map(([, used]) => used) });
  }
  return files.get(file);
}

const journeys = {};
for (const name of existsSync(JOURNEYS) ? readdirSync(JOURNEYS).filter((file) => file.endsWith(".test.ts")).sort() : []) {
  const journey = `${JOURNEYS}/${name}`;
  const named = new Set(), seen = new Set();
  const waiting = [journey, ...(await read(journey)).scenarioNames
    .flatMap((scenario) => scenarios.get(scenario) ?? otherScenario)];
  while (waiting.length > 0) {
    const file = waiting.pop();
    if (seen.has(file)) continue;
    seen.add(file);
    const { texts: given, uses } = await read(file);
    given.forEach((text) => named.add(text));
    waiting.push(...uses);
  }
  for (const text of named) (journeys[text] ??= []).push(journey);
}
await new Promise((written) => { process.stdout.write(JSON.stringify(journeys), written); });
