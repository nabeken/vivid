import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { initialState } from "../src/model/types.ts";
import { validateHost, validateProxyProfile, validateState } from "../src/model/validate.ts";

const proxy = (over: Record<string, unknown> = {}) => ({
  kind: "proxy",
  id: "p1",
  name: "Tailnet",
  servers: [{ scheme: "socks5", host: "100.64.0.10", port: 1080 }],
  failOpen: false,
  bypass: [],
  ...over,
});

const server = (over: Record<string, unknown>) => proxy({ servers: [{ scheme: "socks5", host: "100.64.0.10", port: 1080, ...over }] });

function errorPaths(r: { ok: boolean; errors?: { path: string }[] }): string[] {
  assert.equal(r.ok, false);
  return (r.errors ?? []).map((e) => e.path);
}

describe("validateHost", () => {
  const accepted: [string, string][] = [
    ["100.64.0.10", "100.64.0.10"],
    ["0.0.0.0", "0.0.0.0"],
    ["255.255.255.255", "255.255.255.255"],
    ["proxy.example.com", "proxy.example.com"],
    ["Proxy.Example.COM.", "proxy.example.com"],
    ["localhost", "localhost"],
    ["a-b.c1", "a-b.c1"],
    ["xn--bcher-kva.example", "xn--bcher-kva.example"],
    ["[::1]", "[::1]"],
    ["[0:0:0:0:0:0:0:1]", "[::1]"],
    ["[FD7A:115C:A1E0::1]", "[fd7a:115c:a1e0::1]"],
    ["[::ffff:1.2.3.4]", "[::ffff:102:304]"],
  ];
  for (const [input, expected] of accepted) {
    test(`accepts ${input}`, () => assert.deepEqual(validateHost(input), { ok: true, value: expected }));
  }

  const rejected = [
    "",
    ".",
    " 100.64.0.10",
    "100.64.0.10 ",
    "x:1; DIRECT",
    "host:8080",
    "a b",
    "exa_mple.com",
    "-a.com",
    "a-.com",
    "a..b",
    "256.1.1.1",
    "1.2.3",
    "01.2.3.4",
    "1.2.3.999",
    "0x7f000001",
    "example.0x1",
    "123",
    "::1",
    "[::1",
    "[::1]:80",
    "[fe80::1%en0]",
    "[1:2:3:4:5:6:7:8:9]",
    "[]",
    "bücher.example",
    `${"a".repeat(64)}.com`,
    `${"a.".repeat(127)}aa`,
    "a\nb",
    "a;b",
    'a"b',
  ];
  for (const input of rejected) {
    test(`rejects ${JSON.stringify(input)}`, () => assert.equal(validateHost(input).ok, false));
  }

  test("rejects non-strings", () => {
    for (const v of [undefined, null, 1, {}, ["a"]]) assert.equal(validateHost(v).ok, false);
  });
});

describe("validateProxyProfile", () => {
  test("accepts and normalizes a valid profile", () => {
    const r = validateProxyProfile(proxy({ name: "  Tailnet  ", servers: [{ scheme: "http", host: "Proxy.Example.", port: 3128 }] }));
    assert.deepEqual(r, {
      ok: true,
      value: {
        kind: "proxy",
        id: "p1",
        name: "Tailnet",
        servers: [{ scheme: "http", host: "proxy.example", port: 3128 }],
        failOpen: false,
        bypass: [],
      },
    });
  });

  test("accepts bypass patterns in Chrome's syntax", () => {
    const bypass = ["<local>", "<-loopback>", "*.example.com", "10.0.0.0/8", "[::1]", "[fd00::]/8", "example.com:8080"];
    const r = validateProxyProfile(proxy({ bypass }));
    assert.ok(r.ok);
    assert.deepEqual(r.value.bypass, bypass);
  });

  test("accepts several servers and failOpen (applied in Phase 2)", () => {
    const servers = [
      { scheme: "socks5", host: "100.64.0.10", port: 1080 },
      { scheme: "https", host: "[fd7a::1]", port: 443 },
    ];
    assert.ok(validateProxyProfile(proxy({ servers, failOpen: true })).ok);
  });

  test("ports", () => {
    for (const port of [1, 80, 65535]) assert.ok(validateProxyProfile(server({ port })).ok, String(port));
    for (const port of [0, -1, 65536, 1.5, NaN, Infinity, "1080", null, undefined]) {
      assert.deepEqual(errorPaths(validateProxyProfile(server({ port }))), ["servers[0].port"], String(port));
    }
  });

  test("schemes", () => {
    for (const scheme of ["socks5", "http", "https"]) assert.ok(validateProxyProfile(server({ scheme })).ok);
    for (const scheme of ["socks4", "quic", "SOCKS5", "direct", "", undefined]) {
      assert.deepEqual(errorPaths(validateProxyProfile(server({ scheme }))), ["servers[0].scheme"], String(scheme));
    }
  });

  test("names", () => {
    for (const name of ["", "   ", "a\u0000b", "a\nb", "a\u2028b", "x".repeat(65), 1, null]) {
      assert.deepEqual(errorPaths(validateProxyProfile(proxy({ name }))), ["name"], JSON.stringify(name));
    }
    assert.ok(validateProxyProfile(proxy({ name: "東京 proxy 🚀" })).ok);
    assert.ok(validateProxyProfile(proxy({ name: "x".repeat(64) })).ok);
  });

  test("ids", () => {
    for (const id of ["", "direct", "system", "a b", "a/b", "x".repeat(65), 1]) {
      assert.deepEqual(errorPaths(validateProxyProfile(proxy({ id }))), ["id"], JSON.stringify(id));
    }
    assert.ok(validateProxyProfile(proxy({ id: "0b8f2c1e-6a4d-4f3b-9c2a-1d2e3f4a5b6c" })).ok);
  });

  test("servers list", () => {
    assert.deepEqual(errorPaths(validateProxyProfile(proxy({ servers: [] }))), ["servers"]);
    assert.deepEqual(errorPaths(validateProxyProfile(proxy({ servers: "x" }))), ["servers"]);
    const nine = Array.from({ length: 9 }, () => ({ scheme: "socks5", host: "a", port: 1 }));
    assert.deepEqual(errorPaths(validateProxyProfile(proxy({ servers: nine }))), ["servers"]);
  });

  test("bypass entries", () => {
    for (const entry of ["", "a b", "a;DIRECT", "a,b", 'a"', "a\n", 1]) {
      assert.deepEqual(errorPaths(validateProxyProfile(proxy({ bypass: ["ok.com", entry] }))), ["bypass[1]"], JSON.stringify(entry));
    }
    assert.deepEqual(errorPaths(validateProxyProfile(proxy({ bypass: "a" }))), ["bypass"]);
  });

  test("failOpen must be a boolean", () => {
    for (const failOpen of [undefined, "false", 0]) {
      assert.deepEqual(errorPaths(validateProxyProfile(proxy({ failOpen }))), ["failOpen"]);
    }
  });

  test("rejects unknown fields", () => {
    assert.deepEqual(errorPaths(validateProxyProfile(proxy({ extra: 1 }))), ["extra"]);
    assert.deepEqual(errorPaths(validateProxyProfile(server({ user: "x" }))), ["servers[0].user"]);
  });

  test("reports every error at once", () => {
    const r = validateProxyProfile({ kind: "proxy", id: "", name: "", servers: [{ scheme: "x", host: "", port: 0 }], failOpen: 1, bypass: [" "] });
    assert.deepEqual(errorPaths(r).sort(), ["bypass[0]", "failOpen", "id", "name", "servers[0].host", "servers[0].port", "servers[0].scheme"]);
  });

  test("rejects the injection example from the design", () => {
    assert.deepEqual(errorPaths(validateProxyProfile(server({ host: "x:1; DIRECT" }))), ["servers[0].host"]);
  });
});

describe("validateState", () => {
  const state = (over: Record<string, unknown> = {}) => ({ schemaVersion: 1, activeProfileId: "p1", profiles: [proxy()], ...over });

  test("accepts the initial state", () => assert.deepEqual(validateState(initialState()), { ok: true, value: initialState() }));

  test("accepts a valid state", () => assert.ok(validateState(state()).ok));

  test("accepts builtin active profiles", () => {
    for (const activeProfileId of ["direct", "system"]) assert.ok(validateState(state({ activeProfileId })).ok);
  });

  test("rejects a dangling activeProfileId", () => {
    assert.deepEqual(errorPaths(validateState(state({ activeProfileId: "nope" }))), ["activeProfileId"]);
    assert.deepEqual(errorPaths(validateState(state({ profiles: [] }))), ["activeProfileId"]);
  });

  test("rejects duplicate ids", () => {
    assert.deepEqual(errorPaths(validateState(state({ profiles: [proxy(), proxy({ name: "B" })] }))), ["profiles[1].id"]);
  });

  test("rejects other schema versions", () => {
    for (const schemaVersion of [0, 2, "1", undefined]) {
      assert.deepEqual(errorPaths(validateState(state({ schemaVersion }))), ["schemaVersion"]);
    }
  });

  test("rejects switch profiles until Phase 2", () => {
    const sw = { kind: "switch", id: "s1", name: "Auto", rules: [], defaultTarget: "direct" };
    assert.deepEqual(errorPaths(validateState(state({ profiles: [proxy(), sw] }))), ["profiles[1].kind"]);
  });

  test("rejects unknown kinds, fields and shapes", () => {
    assert.deepEqual(errorPaths(validateState(state({ profiles: [proxy({ kind: "pac" })] }))), ["profiles[0].kind"]);
    assert.deepEqual(errorPaths(validateState(state({ extra: true }))), ["extra"]);
    for (const v of [null, [], "x", 1]) assert.equal(validateState(v).ok, false);
  });

  test("reports nested paths", () => {
    const r = validateState(state({ profiles: [proxy({ servers: [{ scheme: "socks5", host: "a b", port: 1 }] })] }));
    assert.deepEqual(errorPaths(r), ["profiles[0].servers[0].host"]);
  });
});
