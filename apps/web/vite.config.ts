import react from "@vitejs/plugin-react";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig, type Plugin, type UserConfig } from "vite";

const webRoot = dirname(fileURLToPath(import.meta.url));
const repositoryRoot = resolve(webRoot, "../..");

// Vite puts each module script of a page into one bundle, which is too late for the first frame. So appearance.ts has a
// file of its own, and its script is the first one, because module scripts run in their order.
const appearanceBeforeTheFirstFrame: Plugin = {
  name: "storyos-appearance",
  transformIndexHtml: {
    order: "post",
    handler: (_page, { bundle = {} }) => Object.values(bundle)
      .filter((file) => file.type === "chunk" && file.name === "appearance")
      .map(({ fileName }) => ({ tag: "script", injectTo: "head-prepend",
        attrs: { type: "module", blocking: "render", src: `/${fileName}` } })),
  },
};

export default defineConfig({
  plugins: [react(), appearanceBeforeTheFirstFrame],
  root: webRoot,
  resolve: {
    // ADR 0016 enforces Trusted Types with no default policy. The browser build of this package writes
    // `innerHTML`, so the build uses its default build, which has no DOM write.
    alias: { "decode-named-character-reference": fileURLToPath(import.meta.resolve("decode-named-character-reference")) },
  },
  css: {
    // The packages of src/fonts/ give each weight the family name of the font, and some first take the font of the computer.
    // A style sheet of src/fonts/ has one family name of its own, only files of the Server, and the license of its font.
    postcss: { plugins: [{
      postcssPlugin: "storyos-font-sheets",
      Once(root, { comment }) {
        const [, font] = /\/src\/fonts\/(\w+)\.css/u.exec(root.source?.input.file ?? "") ?? [];
        if (font === undefined) return;
        const license = readFileSync(fileURLToPath(import.meta.resolve("lxgw-wenkai-webfont/OFL.txt")), "utf8");
        root.first?.after(comment({ text: `! ${license.trim()}` }));
        root.walkAtRules("font-face", (face) => {
          face.walkDecls("font-family", (name) => { name.value = `"storyos-${font}"`; });
          face.walkDecls("src", (source) => { source.value = source.value.replace(/^local\([^)]*\),/, ""); });
        });
      },
    }] },
  },
  build: {
    target: "es2022",
    outDir: "dist",
    emptyOutDir: true,
    // The policy of the Server refuses a `data:` font, and some pieces of a font are small.
    assetsInlineLimit: 0,
    rollupOptions: { output: { manualChunks: (id) => id.endsWith("/src/appearance.ts") ? "appearance" : undefined } },
  },
  esbuild: {
    target: "es2022",
  },
  server: ({
    fs: {
      allow: [repositoryRoot],
    },
    proxy: process.env.STORYOS_DEV_SERVER
      ? { "/api": process.env.STORYOS_DEV_SERVER }
      : undefined,
  } as NonNullable<UserConfig["server"]>),
});
