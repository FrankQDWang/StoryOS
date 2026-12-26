// Print the module graph of the Web tests as JSON: `tests` has each test file of each Vitest project with the files
// that it imports, directly or through another file, and `config` has the files that apps/web/vitest.config.ts
// imports. scripts/check_area.py reads it. Vitest makes the graph, as for `vitest related`; no browser starts.
import { createRequire } from "node:module";
import { dirname, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const web = resolve(root, "apps/web");
process.chdir(web);
const { createVitest } = await import(createRequire(resolve(web, "package.json")).resolve("vitest/node"));
const vitest = await createVitest("test", { watch: false, reporters: [] });
const path = (file) => relative(root, file);
const tests = {};
for (const test of await vitest.globTestSpecifications()) {
  tests[path(test.moduleId)] = [...await vitest.specifications.getTestDependencies(test)].map(path);
}
const config = [vitest.vite.config.configFile, ...vitest.vite.config.configFileDependencies,
  ...vitest.projects.flatMap((project) => project.config.setupFiles)];
await new Promise((written) => {
  process.stdout.write(JSON.stringify({ tests, config: [...new Set(config.map(path))] }), written);
});
process.exit(0);
