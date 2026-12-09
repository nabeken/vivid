import assert from "node:assert/strict";
import { test } from "node:test";

import { applyProfile } from "../src/apply.ts";
import type { ProxyProfile, State } from "../src/model/types.ts";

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

test("failover and failOpen need PAC and are refused until Phase 2", () => {
  const two = proxy({
    servers: [
      { scheme: "socks5", host: "100.64.0.10", port: 1080 },
      { scheme: "socks5", host: "100.64.0.11", port: 1080 },
    ],
  });
  assert.equal(applyProfile(state("p1", [two])).ok, false);
  assert.equal(applyProfile(state("p1", [proxy({ failOpen: true })])).ok, false);
});

test("switch profiles are refused until Phase 2", () => {
  const sw = { kind: "switch", id: "s1", name: "Auto", rules: [], defaultTarget: "direct" } satisfies State["profiles"][number];
  assert.equal(applyProfile(state("s1", [sw])).ok, false);
});

test("a missing active profile is an error, not a fallback to direct", () => {
  const r = applyProfile(state("gone"));
  assert.equal(r.ok, false);
});
