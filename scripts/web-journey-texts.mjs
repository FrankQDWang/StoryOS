// Print the texts that each exact-dist journey names as JSON: {text: [journey files]}. scripts/check_area.py reads it in
// the directory of the repository. A text is a string literal with a Chinese character, and each such part between
// quotes in a literal, for example 稿件目录 in `nav[aria-label="稿件目录"]`. The literals of a journey are those of its
// file and of the files `production-*` whose command it calls: test/support/browser-commands.ts gives the command of
// each scenario, and such a file can use another one.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { basename, dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const web = resolve(dirname(fileURLToPath(import.meta.url)), "../apps/web/package.json");
const { parseAst, transformWithEsbuild } = await import(pathToFileURL(createRequire(web).resolve("vite")));
const JOURNEYS = "apps/web/test/browser-exact-dist", SUPPORT = "apps/web/test/support";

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
/** {local name: file} of the imports from a file `production-*`. */
const imports = (tree) => new Map(tree.filter((node) => node.type === "ImportDeclaration").flatMap((node) => {
  const name = basename(node.source.value).replace(/\.ts$/u, "");
  return name.startsWith("production-") ? node.specifiers.map(({ local }) => [local.name, `${SUPPORT}/${name}.ts`]) : [];
}));

const commands = await parse(`${SUPPORT}/browser-commands.ts`);
const commandFiles = imports(commands);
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
  throw new Error(`${SUPPORT}/browser-commands.ts has no command for each scenario`);
}

const support = new Map();
async function supportFile(file) {
  if (!support.has(file)) {
    const tree = await parse(file);
    support.set(file, { texts: texts(tree), uses: [...new Set(imports(tree).values())] });
  }
  return support.get(file);
}

const journeys = {};
for (const name of existsSync(JOURNEYS) ? readdirSync(JOURNEYS).filter((file) => file.endsWith(".test.ts")).sort() : []) {
  const file = `${JOURNEYS}/${name}`;
  const tree = await parse(file);
  const named = new Set(texts(tree));
  const waiting = tree.filter((node) => node.type === "Property" && node.key.name === "scenario")
    .flatMap((node) => literals(node.value)).flatMap((scenario) => scenarios.get(scenario) ?? otherScenario);
  const files = new Set();
  while (waiting.length > 0) {
    const next = waiting.pop();
    if (files.has(next)) continue;
    files.add(next);
    const given = await supportFile(next);
    given.texts.forEach((text) => named.add(text));
    waiting.push(...given.uses);
  }
  for (const text of named) (journeys[text] ??= []).push(file);
}
await new Promise((written) => { process.stdout.write(JSON.stringify(journeys), written); });
