import react from "@vitejs/plugin-react";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig, type Plugin, type UserConfig } from "vite";

const webRoot = dirname(fileURLToPath(import.meta.url));
const repositoryRoot = resolve(webRoot, "../..");

// Vite puts each module script of a page into one bundle, which is too late for the first frame. So colours.ts has a file
// of its own, and its script is the first one, because module scripts run in their order.
const coloursBeforeTheFirstFrame: Plugin = {
  name: "storyos-colours",
  transformIndexHtml: {
    order: "post",
    handler: (_page, { bundle = {} }) => Object.values(bundle)
      .filter((file) => file.type === "chunk" && file.name === "colours")
      .map(({ fileName }) => ({ tag: "script", injectTo: "head-prepend",
        attrs: { type: "module", blocking: "render", src: `/${fileName}` } })),
  },
};

export default defineConfig({
  plugins: [react(), coloursBeforeTheFirstFrame],
  root: webRoot,
  resolve: {
    // ADR 0016 enforces Trusted Types with no default policy. The browser build of this package writes
    // `innerHTML`, so the build uses its default build, which has no DOM write.
    alias: { "decode-named-character-reference": fileURLToPath(import.meta.resolve("decode-named-character-reference")) },
  },
  build: {
    target: "es2022",
    outDir: "dist",
    emptyOutDir: true,
    rollupOptions: { output: { manualChunks: (id) => id.endsWith("/src/colours.ts") ? "colours" : undefined } },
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
