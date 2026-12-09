// Snapshot tests (docs/design.md section 9): pin what vivid hands to Chrome
// for representative configurations, so that any change shows up in review
// as a diff of test/snapshots/*. PAC scripts are stored as plain .pac files.
//
// To accept changes: npm run test:update, then review the diff.

import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { test } from "node:test";

import { applyProfile } from "../src/apply.ts";
import type { ProxyProfile, State, StoredProfile, SwitchProfile } from "../src/model/types.ts";

const UPDATE = process.env.UPDATE_SNAPSHOTS === "1";

function matchSnapshot(name: string, actual: string): void {
  const file = new URL(`snapshots/${name}`, import.meta.url);
  if (UPDATE) {
    writeFileSync(file, actual);
    return;
  }
  assert.ok(existsSync(file), `missing snapshot ${name}; run npm run test:update and review it`);
  assert.equal(actual, readFileSync(file, "utf8"), `${name} changed; if intended, run npm run test:update and review the diff`);
}

const tailnet: ProxyProfile = {
  kind: "proxy",
  id: "tailnet",
  name: "Tailnet",
  servers: [{ scheme: "socks5", host: "100.64.0.10", port: 1080 }],
  failOpen: false,
  bypass: ["<local>", "*.example.com"],
};

const failover: ProxyProfile = {
  kind: "proxy",
  id: "failover",
  name: "Failover",
  servers: [
    { scheme: "socks5", host: "100.64.0.10", port: 1080 },
    { scheme: "https", host: "proxy.example.net", port: 443 },
    { scheme: "http", host: "[fd7a:115c:a1e0::1]", port: 3128 },
  ],
  failOpen: false,
  bypass: [],
};

const failOpen: ProxyProfile = { ...failover, id: "fail-open", name: "Fail open", servers: failover.servers.slice(0, 1), failOpen: true };

const auto: SwitchProfile = {
  kind: "switch",
  id: "auto",
  name: "Auto",
  rules: [
    { condition: { t: "local" }, target: "direct", enabled: true },
    { condition: { t: "host", p: "*.corp.example.com" }, target: { proxyId: "tailnet" }, enabled: true },
    { condition: { t: "cidr", p: "100.64.0.0/10" }, target: "direct", enabled: true },
    { condition: { t: "host", p: "old.example.com" }, target: { proxyId: "failover" }, enabled: false },
    { condition: { t: "cidr", p: "fd7a:115c:a1e0::/48" }, target: { proxyId: "failover" }, enabled: true },
  ],
  defaultTarget: { proxyId: "fail-open" },
};

const empty: SwitchProfile = { kind: "switch", id: "empty", name: "Empty", rules: [], defaultTarget: "direct" };

const profiles: StoredProfile[] = [tailnet, failover, failOpen, auto, empty];

function apply(activeProfileId: string): chrome.proxy.ProxyConfig {
  const state: State = { schemaVersion: 1, activeProfileId, profiles };
  const r = applyProfile(state);
  assert.ok(r.ok, r.ok ? "" : r.error);
  return r.config;
}

function pac(activeProfileId: string): string {
  const config = apply(activeProfileId);
  assert.equal(config.mode, "pac_script");
  assert.equal(config.pacScript?.mandatory, true);
  return config.pacScript?.data ?? "";
}

test("fixed modes", () => {
  const configs = Object.fromEntries(["direct", "system", "tailnet"].map((id) => [id, apply(id)]));
  matchSnapshot("fixed-modes.json", `${JSON.stringify(configs, null, 2)}\n`);
});

test("proxy with failover", () => matchSnapshot("proxy-failover.pac", pac("failover")));
test("proxy with fail open", () => matchSnapshot("proxy-fail-open.pac", pac("fail-open")));
test("switch with every condition type", () => matchSnapshot("switch-auto.pac", pac("auto")));
test("switch with no rules", () => matchSnapshot("switch-empty.pac", pac("empty")));

test("every PAC script embeds core.js verbatim", () => {
  const core = readFileSync(new URL("../src/pac/core.js", import.meta.url), "utf8");
  for (const id of ["failover", "fail-open", "auto", "empty"]) assert.ok(pac(id).includes(core), id);
});
