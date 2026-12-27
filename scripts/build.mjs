import { build } from "esbuild";
import { cp, mkdir, rm } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");
const distDir = path.join(rootDir, "dist");

await rm(distDir, { recursive: true, force: true });
await mkdir(path.join(distDir, "sidepanel"), { recursive: true });

await Promise.all([
  build({
    entryPoints: [path.join(rootDir, "src/background.ts")],
    outfile: path.join(distDir, "background.js"),
    bundle: true,
    format: "esm",
    platform: "browser",
    target: "es2022",
    sourcemap: false,
  }),
  build({
    entryPoints: [path.join(rootDir, "src/content.ts")],
    outfile: path.join(distDir, "content.js"),
    bundle: true,
    format: "iife",
    platform: "browser",
    target: "es2022",
    sourcemap: false,
  }),
  build({
    entryPoints: [path.join(rootDir, "src/sidepanel/index.ts")],
    outfile: path.join(distDir, "sidepanel/index.js"),
    bundle: true,
    format: "esm",
    platform: "browser",
    target: "es2022",
    sourcemap: false,
  }),
]);

await Promise.all([
  cp(
    path.join(rootDir, "src/sidepanel/index.html"),
    path.join(distDir, "sidepanel/index.html"),
  ),
  cp(
    path.join(rootDir, "src/sidepanel/styles.css"),
    path.join(distDir, "sidepanel/styles.css"),
  ),
]);

console.log("Built snag-extension to dist/");
