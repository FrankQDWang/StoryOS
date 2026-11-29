import react from "@vitejs/plugin-react";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig, type UserConfig } from "vite";

const webRoot = dirname(fileURLToPath(import.meta.url));
const repositoryRoot = resolve(webRoot, "../..");

export default defineConfig({
  plugins: [react()],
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
