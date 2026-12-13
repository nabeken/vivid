// Packs dist/ into the ZIP that is attached to GitHub releases and uploaded to
// the Chrome Web Store:
//
//   node scripts/package.mjs [out.zip]    default: vivid-<version>.zip
//
// The bytes depend only on the files' paths and contents, so a rebuild from
// the same tag with the same Node (pinned in mise.lock) gives the same ZIP:
// entries are sorted, every timestamp is 1980-01-01 00:00, and there are no
// extra fields, comments or file attributes. Run `npm run build` first.

import { createHash } from "node:crypto";
import { readFile, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { crc32, deflateRawSync } from "node:zlib";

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

const DOS_TIME = 0; // 00:00:00
const DOS_DATE = (0 << 9) | (1 << 5) | 1; // 1980-01-01, the earliest DOS date
const FLAG_UTF8 = 0x0800;
const VERSION = 20; // 2.0: deflate, as made by MS-DOS (no Unix modes)

const locals = [];
const centrals = [];
let offset = 0;

for (const name of names) {
  const nameBytes = Buffer.from(name, "utf8");
  const data = await readFile(path.join(srcdir, name));
  const deflated = deflateRawSync(data, { level: 9 });
  const [method, body] = deflated.length < data.length ? [8, deflated] : [0, data];
  const crc = crc32(data);

  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(VERSION, 4);
  local.writeUInt16LE(FLAG_UTF8, 6);
  local.writeUInt16LE(method, 8);
  local.writeUInt16LE(DOS_TIME, 10);
  local.writeUInt16LE(DOS_DATE, 12);
  local.writeUInt32LE(crc, 14);
  local.writeUInt32LE(body.length, 18);
  local.writeUInt32LE(data.length, 22);
  local.writeUInt16LE(nameBytes.length, 26);
  local.writeUInt16LE(0, 28); // extra field length

  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt16LE(VERSION, 4); // made by
  central.writeUInt16LE(VERSION, 6); // needed to extract
  central.writeUInt16LE(FLAG_UTF8, 8);
  central.writeUInt16LE(method, 10);
  central.writeUInt16LE(DOS_TIME, 12);
  central.writeUInt16LE(DOS_DATE, 14);
  central.writeUInt32LE(crc, 16);
  central.writeUInt32LE(body.length, 20);
  central.writeUInt32LE(data.length, 24);
  central.writeUInt16LE(nameBytes.length, 28);
  // 30: extra length, 32: comment length, 34: disk, 36: internal attributes,
  // 38: external attributes; all zero.
  central.writeUInt32LE(offset, 42);

  locals.push(local, nameBytes, body);
  centrals.push(central, nameBytes);
  offset += local.length + nameBytes.length + body.length;
}

const centralSize = centrals.reduce((n, b) => n + b.length, 0);
if (names.length > 0xffff || offset + centralSize > 0xffffffff) {
  throw new Error("too large for a ZIP without ZIP64");
}

const end = Buffer.alloc(22);
end.writeUInt32LE(0x06054b50, 0);
end.writeUInt16LE(names.length, 8); // entries on this disk
end.writeUInt16LE(names.length, 10); // entries in total
end.writeUInt32LE(centralSize, 12);
end.writeUInt32LE(offset, 16); // where the central directory starts

const zip = Buffer.concat([...locals, ...centrals, end]);
await writeFile(out, zip);

// Same format as sha256sum, so the line can be checked with `sha256sum -c`.
console.log(`${createHash("sha256").update(zip).digest("hex")}  ${path.basename(out)}`);
