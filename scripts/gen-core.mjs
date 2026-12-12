// Emits the two forms of src/pac/core.js (docs/design.md section 6.1):
//
//   src/pac/core.gen.mjs         core.js verbatim plus an export line, imported by the extension
//   src/pac/core-source.gen.mjs  core.js as a string, embedded into generated PAC scripts
//
// MV3 forbids eval, so the extension cannot evaluate the PAC text to reuse it.
// Both outputs are derived from the same bytes. They are not committed.

import { readFile, writeFile } from "node:fs/promises";

const dir = new URL("../src/pac/", import.meta.url);
const source = await readFile(new URL("core.js", dir), "utf8");

if (/^\s*(import|export)\b/m.test(source)) {
  throw new Error("core.js must not contain import or export (they are syntax errors in a PAC script)");
}

const header = "// Generated from src/pac/core.js by scripts/gen-core.mjs. Do not edit.\n";
await writeFile(new URL("core.gen.mjs", dir), `${header}${source}\nexport { compileRules, matchRule };\n`);
await writeFile(new URL("core-source.gen.mjs", dir), `${header}export default ${JSON.stringify(source)};\n`);
