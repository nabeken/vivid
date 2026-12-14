// Packs dist/ into the ZIP that is attached to GitHub releases and uploaded to
// the Chrome Web Store:
//
//   node scripts/package.mjs [out.zip]    default: vivid-<version>.zip
//
// The bytes depend only on the files' paths and contents, so a rebuild from
// the same tag gives the same ZIP: entries are sorted, every timestamp is
// 1980-01-01 00:00, and there are no extra fields, comments or file
// attributes. Compression is fflate's (pinned in package-lock.json), not the
// system zlib. Run `npm run build` first.

import { createHash } from "node:crypto";
import { readFile, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { zipSync } from "fflate";

const srcdir = "dist";
const manifest = JSON.parse(await readFile(path.join(srcdir, "manifest.json"), "utf8"));
const out = process.argv[2] ?? `vivid-${manifest.version}.zip`;

// Paths inside the ZIP use "/" and are sorted by code unit, not by locale.
const names = [];
for (const entry of await readdir(srcdir, { recursive: true, withFileTypes: true })) {
  const rel = path.relative(srcdir, path.join(entry.parentPath, entry.name)).split(path.sep).join("/");
  if (entry.isFile()) names.push(rel);
  else if (!entry.isDirectory()) throw new Error(`${srcdir}/${rel}: not a regular file or directory`);
}
names.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
if (names.length === 0) throw new Error(`${srcdir}/ is empty: run npm run build first`);

// zipSync writes entries in the object's key order. JavaScript puts
// integer-like keys first, which would break the sorted order.
const files = {};
for (const name of names) {
  if (/^\d+$/.test(name)) throw new Error(`${srcdir}/${name}: an all-digit name would not stay sorted`);
  files[name] = new Uint8Array(await readFile(path.join(srcdir, name)));
}

const zip = zipSync(files, {
  level: 9,
  // fflate reads the date in local time, so a local date gives the same bytes
  // in every time zone. 1980-01-01 is the earliest date a ZIP can hold.
  mtime: new Date(1980, 0, 1),
  os: 0, // MS-DOS: no Unix modes in the external attributes
  attrs: 0,
});
await writeFile(out, zip);

// Same format as sha256sum, so the line can be checked with `sha256sum -c`.
console.log(`${createHash("sha256").update(zip).digest("hex")}  ${path.basename(out)}`);
