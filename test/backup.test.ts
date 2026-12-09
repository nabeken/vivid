import assert from "node:assert/strict";
import { test } from "node:test";

import { exportFileName, exportJson, MAX_IMPORT_BYTES, parseImport } from "../src/model/backup.ts";
import type { State } from "../src/model/types.ts";
import { preview } from "../src/preview.ts";

const state: State = {
  schemaVersion: 1,
  activeProfileId: "auto",
  profiles: [
    { kind: "proxy", id: "p1", name: "Tailnet", servers: [{ scheme: "socks5", host: "100.64.0.10", port: 1080 }], failOpen: false, bypass: ["<local>"] },
    {
      kind: "switch",
      id: "auto",
      name: "Auto",
      rules: [{ condition: { t: "host", p: "*.example.com" }, target: { proxyId: "p1" }, enabled: true }],
      defaultTarget: "direct",
    },
  ],
};

test("export then import round-trips", () => {
  assert.deepEqual(parseImport(exportJson(state)), { ok: true, value: state });
});

test("export is readable JSON with a trailing newline", () => {
  const text = exportJson(state);
  assert.ok(text.endsWith("}\n"));
  assert.ok(text.includes('\n  "schemaVersion": 1,'));
});

test("file name uses the local date", () => {
  assert.equal(exportFileName(new Date(2026, 0, 5, 23, 59)), "vivid-settings-2026-01-05.json");
});

test("import rejects what a save would reject", () => {
  const bad = { ...state, profiles: [{ ...state.profiles[0], servers: [{ scheme: "socks5", host: "x:1; DIRECT", port: 1080 }] }, state.profiles[1]] };
  const r = parseImport(JSON.stringify(bad));
  assert.equal(r.ok, false);
  assert.ok(!r.ok && r.errors.some((e) => e.path === "profiles[0].servers[0].host"));
});

test("import rejects broken, foreign and oversized files", () => {
  for (const text of ["", "{", "null", "[]", '"x"', JSON.stringify({ ...state, schemaVersion: 2 }), JSON.stringify({ ...state, sync: true })]) {
    assert.equal(parseImport(text).ok, false, text);
  }
  const huge = JSON.stringify({ ...state, padding: "x".repeat(MAX_IMPORT_BYTES) });
  const r = parseImport(huge);
  assert.ok(!r.ok && /larger than/.test(r.errors[0]?.message ?? ""));
});

test("preview shows exactly what activating a profile applies", () => {
  const sw = preview(state, "auto");
  assert.ok(sw.ok);
  assert.match(sw.summary, /pac_script, mandatory: true/);
  assert.match(sw.text, /^\/\/ vivid PAC script/);
  assert.match(sw.text, /var RULES = \[\{"t":"host","p":"\*\.example\.com"\}\];/);

  const fixed = preview(state, "p1");
  assert.ok(fixed.ok);
  assert.match(fixed.summary, /fixed_servers/);
  assert.deepEqual(JSON.parse(fixed.text), {
    mode: "fixed_servers",
    rules: { singleProxy: { scheme: "socks5", host: "100.64.0.10", port: 1080 }, bypassList: ["<local>"] },
  });

  const direct = preview(state, "direct");
  assert.ok(direct.ok);
  assert.deepEqual(JSON.parse(direct.text), { mode: "direct" });

  assert.equal(preview(state, "gone").ok, false);
});
