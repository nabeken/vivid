import assert from "node:assert/strict";
import { test } from "node:test";

import { exportFileName, exportJson, MAX_IMPORT_BYTES, parseImport, STORAGE_QUOTA_BYTES } from "../src/model/backup.ts";
import type { Rule, State, SwitchProfile } from "../src/model/types.ts";
import { LIMITS } from "../src/model/validate.ts";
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

test("export is compact JSON with a trailing newline", () => {
  const text = exportJson(state);
  assert.ok(text.startsWith('{"schemaVersion":1,'));
  assert.ok(text.endsWith("}\n"));
  assert.equal(text.indexOf("\n"), text.length - 1);
});

// How chrome.storage.local counts a state against its quota.
const storedBytes = (s: State) =>
  Object.entries(s).reduce((n, [k, v]) => n + k.length + new TextEncoder().encode(JSON.stringify(v)).length, 0);

test("a state that fills storage can be exported and imported again", () => {
  // Switch profiles at the rule limit with long patterns, added until one
  // more would no longer fit in storage.
  const rules: Rule[] = [];
  for (let i = 0; i < LIMITS.rules; i++) {
    const p = `${String(i).padStart(4, "0")}.${"a".repeat(60)}.${"b".repeat(60)}.${"c".repeat(60)}.${"d".repeat(60)}`;
    rules.push({ condition: { t: "host", p: p.slice(0, LIMITS.patternLength) }, target: "direct", enabled: true });
  }
  const big: State = { schemaVersion: 1, activeProfileId: "direct", profiles: [] };
  for (let i = 0; i < LIMITS.profiles; i++) {
    const sw: SwitchProfile = { kind: "switch", id: `s${i}`, name: `Switch ${i}`, rules, defaultTarget: "direct" };
    const next = { ...big, profiles: [...big.profiles, sw] };
    if (storedBytes(next) > STORAGE_QUOTA_BYTES) break;
    big.profiles = next.profiles;
  }
  assert.ok(storedBytes(big) > STORAGE_QUOTA_BYTES * 0.95, "the test state should nearly fill storage");

  const text = exportJson(big);
  assert.ok(new TextEncoder().encode(text).length <= MAX_IMPORT_BYTES);
  const r = parseImport(text);
  assert.ok(r.ok, r.ok ? "" : JSON.stringify(r.errors.slice(0, 3)));
  assert.equal(r.value.profiles.length, big.profiles.length);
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
