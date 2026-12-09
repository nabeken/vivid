// Differential tests (docs/design.md section 9): for the same plans and hosts,
//   (a) the extension path: compileRules/matchRule from core.gen.mjs, then the plan's results
//   (b) the PAC path: the generated script evaluated in a fresh V8 context
// must return the same string.

import assert from "node:assert/strict";
import { describe, test } from "node:test";

import type { Condition, ProxyProfile, SwitchProfile } from "../src/model/types.ts";
import { compileRules, matchRule } from "../src/pac/core.gen.mjs";
import { generatePac, planForSwitch, type PacPlan } from "../src/pac/generate.ts";
import { evalPac } from "./pac-helper.ts";

function viaExtension(plan: PacPlan, url: string, host: string): string {
  const i = matchRule(compileRules(plan.rules), url, host);
  return i < 0 ? plan.defaultResult : (plan.results[i] ?? "missing");
}

// Small deterministic PRNG (mulberry32), so failures are reproducible.
function rng(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const CONDITIONS: Condition[] = [
  { t: "local" },
  { t: "host", p: "*.example.com" },
  { t: "host", p: "example.org" },
  { t: "host", p: "*.corp.*" },
  { t: "host", p: "*" },
  { t: "host", p: "www.*" },
  { t: "cidr", p: "10.0.0.0/8" },
  { t: "cidr", p: "100.64.0.0/10" },
  { t: "cidr", p: "192.168.1.0/24" },
  { t: "cidr", p: "fd7a:115c:a1e0::/48" },
  { t: "cidr", p: "::/0" },
];

const HOSTS = [
  "example.com",
  "www.example.com",
  "EXAMPLE.COM.",
  "example.org",
  "sub.example.org",
  "a.corp.b",
  "corp",
  "nas",
  "localhost",
  "app.localhost",
  "www.foo.net",
  "10.1.2.3",
  "100.100.100.100",
  "192.168.1.200",
  "192.168.2.1",
  "8.8.8.8",
  "127.0.0.1",
  "::1",
  "[::1]",
  "fd7a:115c:a1e0::1",
  "[2001:db8::1]",
  "fe80::1",
  "not:an:ip",
  "1::2::3",
];

const RESULTS = ["DIRECT", "SOCKS5 100.64.0.10:1080", "PROXY [fd7a::1]:3128; DIRECT", "HTTPS proxy.example:443; SOCKS5 10.0.0.1:1080"];

describe("extension path and PAC path agree", () => {
  const random = rng(20261210);
  const pick = <T>(xs: readonly T[]): T => xs[Math.floor(random() * xs.length)] as T;

  for (let n = 0; n < 50; n++) {
    const size = Math.floor(random() * 6);
    const rules = Array.from({ length: size }, () => pick(CONDITIONS));
    const plan: PacPlan = {
      rules,
      results: rules.map(() => pick(RESULTS)),
      defaultResult: pick(RESULTS),
      ruleIndices: rules.map((_, i) => i),
    };
    test(`plan ${n}: ${JSON.stringify(rules)}`, () => {
      const findProxy = evalPac(generatePac(plan));
      for (const host of HOSTS) {
        for (const url of [`https://${host}/`, `http://${host}/path?q=1`]) {
          assert.equal(findProxy(url, host), viaExtension(plan, url, host), `${url} ${host}`);
        }
      }
    });
  }
});

describe("planForSwitch", () => {
  const proxy: ProxyProfile = {
    kind: "proxy",
    id: "p1",
    name: "Tailnet",
    servers: [{ scheme: "socks5", host: "100.64.0.10", port: 1080 }],
    failOpen: false,
    bypass: [],
  };
  const sw: SwitchProfile = {
    kind: "switch",
    id: "s1",
    name: "Auto",
    rules: [
      { condition: { t: "host", p: "a.example" }, target: "direct", enabled: false },
      { condition: { t: "host", p: "*.example" }, target: { proxyId: "p1" }, enabled: true },
      { condition: { t: "local" }, target: "direct", enabled: true },
    ],
    defaultTarget: "direct",
  };

  test("drops disabled rules and keeps indices aligned", () => {
    const r = planForSwitch(sw, [proxy, sw]);
    assert.ok(r.ok);
    assert.deepEqual(r.plan, {
      rules: [{ t: "host", p: "*.example" }, { t: "local" }],
      results: ["SOCKS5 100.64.0.10:1080", "DIRECT"],
      defaultResult: "DIRECT",
      ruleIndices: [1, 2],
    });
    // a.example is matched by the second rule, not the disabled first one.
    const findProxy = evalPac(generatePac(r.plan));
    assert.equal(findProxy("https://a.example/", "a.example"), "SOCKS5 100.64.0.10:1080");
    assert.equal(viaExtension(r.plan, "https://a.example/", "a.example"), "SOCKS5 100.64.0.10:1080");
  });
});
