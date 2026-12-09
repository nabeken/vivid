import assert from "node:assert/strict";
import { test } from "node:test";

import { applyProfile } from "../src/apply.ts";
import type { ProxyProfile, State, SwitchProfile } from "../src/model/types.ts";
import { evalPac } from "./pac-helper.ts";

function findProxy(config: chrome.proxy.ProxyConfig, url: string, host: string): string {
  const data = config.pacScript?.data;
  assert.ok(data !== undefined);
  return evalPac(data)(url, host);
}

const proxy = (over: Partial<ProxyProfile> = {}): ProxyProfile => ({
  kind: "proxy",
  id: "p1",
  name: "Tailnet",
  servers: [{ scheme: "socks5", host: "100.64.0.10", port: 1080 }],
  failOpen: false,
  bypass: [],
  ...over,
});

const state = (activeProfileId: string, profiles: State["profiles"] = [proxy()]): State => ({
  schemaVersion: 1,
  activeProfileId,
  profiles,
});

test("direct", () => {
  assert.deepEqual(applyProfile(state("direct")), { ok: true, config: { mode: "direct" } });
});

test("system", () => {
  assert.deepEqual(applyProfile(state("system")), { ok: true, config: { mode: "system" } });
});

test("proxy with one server maps to fixed_servers", () => {
  assert.deepEqual(applyProfile(state("p1")), {
    ok: true,
    config: { mode: "fixed_servers", rules: { singleProxy: { scheme: "socks5", host: "100.64.0.10", port: 1080 } } },
  });
});

test("bypass list is passed through", () => {
  const r = applyProfile(state("p1", [proxy({ bypass: ["<local>", "*.example.com"] })]));
  assert.ok(r.ok);
  assert.deepEqual(r.config.rules?.bypassList, ["<local>", "*.example.com"]);
});

test("bypass list is a copy", () => {
  const p = proxy({ bypass: ["<local>"] });
  const r = applyProfile(state("p1", [p]));
  assert.ok(r.ok);
  assert.notEqual(r.config.rules?.bypassList, p.bypass);
});

test("IPv6 hosts are passed without brackets", () => {
  const r = applyProfile(state("p1", [proxy({ servers: [{ scheme: "http", host: "[fd7a::1]", port: 3128 }] })]));
  assert.ok(r.ok);
  assert.deepEqual(r.config.rules?.singleProxy, { scheme: "http", host: "fd7a::1", port: 3128 });
});

test("selects the active profile among several", () => {
  const profiles = [proxy(), proxy({ id: "p2", name: "B", servers: [{ scheme: "https", host: "b.example", port: 443 }] })];
  const r = applyProfile(state("p2", profiles));
  assert.ok(r.ok);
  assert.deepEqual(r.config.rules?.singleProxy, { scheme: "https", host: "b.example", port: 443 });
});

test("failover runs as a mandatory PAC script", () => {
  const two = proxy({
    servers: [
      { scheme: "socks5", host: "100.64.0.10", port: 1080 },
      { scheme: "http", host: "[fd7a::1]", port: 3128 },
    ],
  });
  const r = applyProfile(state("p1", [two]));
  assert.ok(r.ok);
  assert.equal(r.config.mode, "pac_script");
  assert.equal(r.config.pacScript?.mandatory, true);
  assert.equal(findProxy(r.config, "https://example.com/", "example.com"), "SOCKS5 100.64.0.10:1080; PROXY [fd7a::1]:3128");
});

test("failOpen appends DIRECT", () => {
  const r = applyProfile(state("p1", [proxy({ failOpen: true })]));
  assert.ok(r.ok);
  assert.equal(findProxy(r.config, "http://a/", "a"), "SOCKS5 100.64.0.10:1080; DIRECT");
});

test("switch profiles route per rule", () => {
  const sw: SwitchProfile = {
    kind: "switch",
    id: "s1",
    name: "Auto",
    rules: [
      { condition: { t: "local" }, target: "direct", enabled: true },
      { condition: { t: "host", p: "*.example.com" }, target: { proxyId: "p1" }, enabled: true },
      { condition: { t: "host", p: "*" }, target: "direct", enabled: false },
    ],
    defaultTarget: { proxyId: "p1" },
  };
  const r = applyProfile(state("s1", [proxy(), sw]));
  assert.ok(r.ok);
  assert.equal(r.config.mode, "pac_script");
  assert.equal(r.config.pacScript?.mandatory, true);
  assert.equal(findProxy(r.config, "http://nas/", "nas"), "DIRECT");
  assert.equal(findProxy(r.config, "https://www.example.com/", "www.example.com"), "SOCKS5 100.64.0.10:1080");
  assert.equal(findProxy(r.config, "https://other.org/", "other.org"), "SOCKS5 100.64.0.10:1080");
});

test("a switch with a dangling target is an error", () => {
  const sw: SwitchProfile = { kind: "switch", id: "s1", name: "Auto", rules: [], defaultTarget: { proxyId: "gone" } };
  assert.equal(applyProfile(state("s1", [sw])).ok, false);
});

test("a missing active profile is an error, not a fallback to direct", () => {
  const r = applyProfile(state("gone"));
  assert.equal(r.ok, false);
});
