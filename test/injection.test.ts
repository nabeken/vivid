// Injection tests (docs/design.md sections 6.4 and 9): malicious input must be
// rejected when saved, and even if it reaches the generator it must not change
// what the PAC script does.

import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { validateProxyProfile, validateSwitchProfile } from "../src/model/validate.ts";
import { generatePac, proxyResult, safeJson, type PacPlan } from "../src/pac/generate.ts";
import { evalPac } from "./pac-helper.ts";

const PAYLOADS = [
  'x:1; DIRECT',
  '"]; function FindProxyForURL(){return "DIRECT"}//',
  "'];FindProxyForURL=function(){return 'DIRECT'};//",
  "*/ FindProxyForURL = function(){return 'DIRECT'} /*",
  "a\u2028FindProxyForURL=function(){return 'DIRECT'}//",
  "a\u2029b",
  "</script><script>alert(1)</script>",
  "${DIRECT}",
  "a\nb",
  "\\",
];

const plan = (over: Partial<PacPlan> = {}): PacPlan => ({
  rules: [],
  results: [],
  defaultResult: "SOCKS5 100.64.0.10:1080",
  ruleIndices: [],
  ...over,
});

describe("rejected when saved", () => {
  for (const payload of PAYLOADS) {
    test(`proxy host ${JSON.stringify(payload)}`, () => {
      const r = validateProxyProfile({
        kind: "proxy",
        id: "p1",
        name: "x",
        servers: [{ scheme: "socks5", host: payload, port: 1080 }],
        failOpen: false,
        bypass: [],
      });
      assert.equal(r.ok, false);
    });

    for (const t of ["host", "cidr"]) {
      test(`${t} pattern ${JSON.stringify(payload)}`, () => {
        const r = validateSwitchProfile({
          kind: "switch",
          id: "s1",
          name: "x",
          rules: [{ condition: { t, p: payload }, target: "direct", enabled: true }],
          defaultTarget: "direct",
        });
        assert.equal(r.ok, false);
      });
    }

    test(`bypass entry ${JSON.stringify(payload)}`, () => {
      const r = validateProxyProfile({
        kind: "proxy",
        id: "p1",
        name: "x",
        servers: [{ scheme: "socks5", host: "a", port: 1 }],
        failOpen: false,
        bypass: [payload],
      });
      assert.equal(r.ok, false);
    });
  }
});

describe("harmless even if it reaches the generator", () => {
  for (const payload of PAYLOADS) {
    test(`host pattern ${JSON.stringify(payload)} fails closed`, () => {
      // compileRules rejects the pattern, so the script throws while loading.
      // In Chrome, with mandatory: true, that fails requests instead of using DIRECT.
      const script = generatePac(plan({ rules: [{ t: "host", p: payload }], results: ["DIRECT"] }));
      assert.throws(() => evalPac(script));
    });

    test(`return string ${JSON.stringify(payload)} is refused`, () => {
      assert.throws(() => generatePac(plan({ defaultResult: `SOCKS5 ${payload}:1080` })));
      assert.throws(() => generatePac(plan({ rules: [{ t: "local" }], results: [payload] })));
    });
  }

  test("an unvalidated proxy host is refused by the generator", () => {
    const evil = proxyResult({
      kind: "proxy",
      id: "p1",
      name: "x",
      servers: [{ scheme: "socks5", host: "x:1; DIRECT", port: 1080 }],
      failOpen: false,
      bypass: [],
    });
    assert.throws(() => generatePac(plan({ defaultResult: evil })));
  });

  test("mismatched rules and results are refused", () => {
    assert.throws(() => generatePac(plan({ rules: [{ t: "local" }], results: [] })));
  });
});

describe("safeJson", () => {
  const values: unknown[] = [PAYLOADS, { a: "東京", b: "🚀", c: "\u2028\u2029", d: "\u007f\u0080" }, "\ud800"];

  for (const v of values) {
    test(`is ASCII and round-trips: ${JSON.stringify(v).slice(0, 40)}`, () => {
      const out = safeJson(v);
      assert.match(out, /^[\x20-\x7e]*$/);
      assert.deepEqual(JSON.parse(out), v);
    });
  }

  test("is a JavaScript expression with the same value", () => {
    const v = { s: "a\u2028b\u2029c", t: '"]; x()//' };
    const script = `var X = ${safeJson(v)};`;
    const findProxy = evalPac(`${script}\nfunction FindProxyForURL(){ return JSON.stringify(X); }`);
    assert.deepEqual(JSON.parse(findProxy("", "")), v);
  });
});

describe("generated script", () => {
  test("defines FindProxyForURL once and contains no raw user strings", () => {
    const script = generatePac(plan({ rules: [{ t: "host", p: "*.example.com" }], results: ["DIRECT"] }));
    assert.equal(script.match(/function FindProxyForURL\(/g)?.length, 1);
    assert.match(script, /var RULES = \[\{"t":"host","p":"\*\.example\.com"\}\];/);
    assert.match(script, /^[\x09\x0a\x20-\x7e]*$/);
  });
});
