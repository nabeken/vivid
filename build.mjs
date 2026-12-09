// Builds the unpacked extension into dist/. Load dist/ from chrome://extensions.
// Output is not minified, so what runs in the browser can be read and audited.

import { build } from "esbuild";
import { cp, rm } from "node:fs/promises";

const outdir = "dist";

await rm(outdir, { recursive: true, force: true });

await build({
  entryPoints: {
    background: "src/background.ts",
    "popup/index": "src/popup/index.ts",
    "options/index": "src/options/index.ts",
  },
  outdir,
  bundle: true,
  format: "esm",
  target: "chrome150", // keep in step with minimum_chrome_version in manifest.json
  minify: false,
  sourcemap: false,
  legalComments: "none",
  logLevel: "info",
});

const statics = [
  ["manifest.json", "manifest.json"],
  ["src/common.css", "common.css"],
  ["src/popup/index.html", "popup/index.html"],
  ["src/popup/index.css", "popup/index.css"],
  ["src/options/index.html", "options/index.html"],
  ["src/options/index.css", "options/index.css"],
];
for (const [from, to] of statics) await cp(from, `${outdir}/${to}`);
