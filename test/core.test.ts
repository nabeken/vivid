// Unit tests for the matcher (src/pac/core.js), through its module form.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";
import vm from "node:vm";

import { compileRules, matchRule } from "../src/pac/core.gen.mjs";
import type { Condition } from "../src/model/types.ts";

const matches = (c: Condition, host: string) => matchRule(compileRules([c]), "", host) === 0;

function table(c: Condition, yes: string[], no: string[]): void {
  for (const h of yes) test(`${JSON.stringify(c)} matches ${h}`, () => assert.ok(matches(c, h)));
  for (const h of no) test(`${JSON.stringify(c)} does not match ${h}`, () => assert.ok(!matches(c, h)));
}

describe("host", () => {
  table(
    { t: "host", p: "*.example.com" },
    ["example.com", "www.example.com", "a.b.example.com", "EXAMPLE.COM", "www.example.com."],
    ["example.org", "notexample.com", "example.com.evil", "wwwexample.com", "example", "com"],
  );
  table({ t: "host", p: "internal.example.com" }, ["internal.example.com", "Internal.Example.Com."], ["x.internal.example.com", "example.com"]);
  table({ t: "host", p: "www.*.com" }, ["www.a.com", "www.a.b.com"], ["www.com", "a.www.a.com", "www.a.org"]);
  table({ t: "host", p: "*" }, ["a", "a.b", "10.0.0.1", "[::1]"], []);
  table({ t: "host", p: "*foo" }, ["foo", "xfoo", "a.foo"], ["foox"]);
  table({ t: "host", p: "a-b_c.example" }, ["a-b_c.example"], ["abc.example"]);
  table({ t: "host", p: "10.0.0.1" }, ["10.0.0.1"], ["10.0.0.10", "10.0.0.1.example"]);
  table({ t: "host", p: "a.b" }, ["a.b"], ["axb"]);
  table({ t: "host", p: "a**b" }, ["ab", "axb", "a.x.b"], ["ba", "abx"]);
  table({ t: "host", p: "*.*.example.com" }, ["a.example.com", "a.b.example.com"], ["example.com", "xexample.com"]);
  table({ t: "host", p: "ab*ba" }, ["abba", "abxba"], ["aba", "ab", "ba"]);

  // The matcher used to be a RegExp, where several "*" could backtrack
  // exponentially. This pattern and host took about 48 seconds then.
  test("many wildcards stay fast", () => {
    const compiled = compileRules([{ t: "host", p: `${"*a".repeat(60)}*b` }]);
    const host = `${"a".repeat(240)}.example.com`;
    const start = performance.now();
    assert.equal(matchRule(compiled, "", host), -1);
    assert.equal(matchRule(compiled, "", `${host}b`), 0);
    assert.ok(performance.now() - start < 100, "matching took too long");
  });

  // Reference semantics: the RegExp the matcher replaced. Short random
  // patterns and hosts keep its backtracking harmless here.
  test("agrees with the RegExp reference on random patterns", () => {
    const reference = (p: string) => {
      let prefix = "";
      if (p.startsWith("*.")) {
        prefix = "(?:.*\\.)?";
        p = p.slice(2);
      }
      return new RegExp(`^${prefix}${p.replace(/\./g, "\\.").replace(/\*/g, ".*")}$`);
    };
    let seed = 42;
    const next = (n: number) => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed % n;
    };
    const pick = (chars: string, max: number) => {
      let out = "";
      for (let len = 1 + next(max); out.length < len; ) out += chars[next(chars.length)];
      return out;
    };
    for (let i = 0; i < 2000; i++) {
      const p = (next(4) === 0 ? "*." : "") + pick("ab.*", 6);
      const host = pick("ab.", 8);
      assert.equal(matches({ t: "host", p }, host), reference(p).test(host.replace(/\.$/, "")), `${p} vs ${host}`);
    }
  });
});

describe("cidr", () => {
  table({ t: "cidr", p: "10.0.0.0/8" }, ["10.0.0.0", "10.255.255.255", "10.1.2.3"], ["11.0.0.0", "9.255.255.255", "10.example.com", "::ffff:10.0.0.1", "010.0.0.1"]);
  table({ t: "cidr", p: "100.64.0.0/10" }, ["100.64.0.1", "100.127.255.255"], ["100.128.0.0", "100.63.255.255"]);
  table({ t: "cidr", p: "192.168.1.7/32" }, ["192.168.1.7"], ["192.168.1.6", "192.168.1.8"]);
  table({ t: "cidr", p: "10.1.2.3/8" }, ["10.200.0.1"], ["11.1.2.3"]);
  table({ t: "cidr", p: "0.0.0.0/0" }, ["1.2.3.4", "255.255.255.255"], ["::1", "example.com"]);
  table(
    { t: "cidr", p: "fd7a:115c:a1e0::/48" },
    ["fd7a:115c:a1e0::1", "[fd7a:115c:a1e0:ab12:4843:cd96:6258:b240]", "FD7A:115C:A1E0::"],
    ["fd7a:115c:a1e1::1", "fd7a::1", "100.64.0.1"],
  );
  table({ t: "cidr", p: "fe80::/10" }, ["fe80::1", "febf:ffff::1"], ["fec0::1", "fe7f::1"]);
  table({ t: "cidr", p: "::/0" }, ["::", "::1", "2001:db8::1"], ["1.2.3.4"]);
  table({ t: "cidr", p: "::ffff:0:0/96" }, ["::ffff:1.2.3.4", "::ffff:102:304"], ["::1"]);
  table({ t: "cidr", p: "2001:db8::/32" }, ["2001:db8:0:0:0:0:0:1", "2001:0db8::"], ["2001:db9::", "2001:db8"]);

  test("malformed IPv6 literals are not IPs", () => {
    const all = { t: "cidr", p: "::/0" } as const;
    for (const h of ["1::2::3", "1:2:3:4:5:6:7:8:9", "1:2:3:4:5:6:7", "12345::", "1.2.3.4::", "::1.2.3", "g::1", ":1", "1:"]) {
      assert.ok(!matches(all, h), h);
    }
    assert.ok(matches(all, "1:2:3:4:5:6:7::"));
    assert.ok(matches(all, "::2:3:4:5:6:7:8"));
    assert.ok(matches(all, "1:2:3:4:5:6:1.2.3.4"));
  });
});

describe("local", () => {
  table(
    { t: "local" },
    [
      "nas",
      "localhost",
      "LOCALHOST.",
      "app.localhost",
      "127.0.0.1",
      "127.255.0.1",
      "10.0.0.1",
      "172.16.0.1",
      "172.31.255.255",
      "192.168.0.1",
      "169.254.1.1",
      "::1",
      "[::1]",
      "fd7a:115c:a1e0::1",
      "fc00::1",
      "fe80::1",
    ],
    ["example.com", "localhost.example.com", "172.32.0.1", "172.15.255.255", "100.64.0.1", "8.8.8.8", "2001:db8::1", "::2", "fec0::1"],
  );
});

describe("compileRules and matchRule", () => {
  test("first match wins and -1 means no match", () => {
    const compiled = compileRules([
      { t: "host", p: "a.example" },
      { t: "host", p: "*.example" },
      { t: "local" },
    ]);
    assert.equal(matchRule(compiled, "", "a.example"), 0);
    assert.equal(matchRule(compiled, "", "b.example"), 1);
    assert.equal(matchRule(compiled, "", "nas"), 2);
    assert.equal(matchRule(compiled, "", "example.org"), -1);
    assert.equal(matchRule(compileRules([]), "", "a"), -1);
  });

  test("throws on anything it does not understand", () => {
    const bad: unknown[] = [
      { t: "regex", p: "." },
      { t: "host", p: "a(b" },
      { t: "host", p: "A.example" },
      { t: "host", p: "" },
      { t: "host" },
      { t: "cidr", p: "10.0.0.0" },
      { t: "cidr", p: "10.0.0.0/33" },
      { t: "cidr", p: "::/129" },
    ];
    for (const c of bad) assert.throws(() => compileRules([c as Condition]), JSON.stringify(c));
  });
});

describe("core.js source", () => {
  const source = readFileSync(new URL("../src/pac/core.js", import.meta.url), "utf8");

  test("has no import or export", () => {
    assert.doesNotMatch(source, /^\s*(import|export)\b/m);
  });

  test("runs in an empty context and defines only its own globals", () => {
    const context = vm.createContext({});
    vm.runInContext(source, context);
    const defined = Object.keys(context).sort();
    assert.deepEqual(defined, [
      "HOST_PATTERN",
      "LOCAL_CIDRS",
      "LOCAL_COMPILED",
      "compileHostPattern",
      "compileRules",
      "globMatch",
      "hostMatches",
      "inCidr",
      "isLocal",
      "matchRule",
      "normalizeHost",
      "parseCidr",
      "parseIP",
      "parseIPv4",
      "parseIPv6",
      "parseIPv6Groups",
    ]);
  });

  test("does not use PAC built-ins or DNS", () => {
    const code = source.replace(/\/\/.*$/gm, ""); // the header comment names them
    assert.doesNotMatch(code, /\b(dnsResolve|isInNet|isResolvable|myIpAddress|shExpMatch|dnsDomainIs|localHostOrDomainIs|isPlainHostName|dnsDomainLevels|weekdayRange|dateRange|timeRange)\b/);
  });

  test("is ASCII", () => {
    assert.match(source, /^[\x00-\x7f]*$/);
  });
});
