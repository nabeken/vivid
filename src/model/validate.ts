// The one validator (docs/design.md sections 6.4 and 14).
//
// Everything is validated here before it is saved, whether it comes from the
// UI or from an import. Validators take `unknown` and return either a
// normalized value or a list of errors. They never throw.
//
// Values accepted here end up in proxy settings and in PAC scripts, so the
// rules are deliberately strict: a host such as "x:1; DIRECT" must never get
// through.

import { compileRules } from "../pac/core.gen.mjs";
import {
  SCHEMA_VERSION,
  type Condition,
  type ProxyProfile,
  type ProxyServer,
  type Rule,
  type Scheme,
  type State,
  type StoredProfile,
  type SwitchProfile,
  type TargetRef,
} from "./types.ts";

export type ValidationError = { path: string; message: string };
export type Result<T> = { ok: true; value: T } | { ok: false; errors: ValidationError[] };

export const LIMITS = {
  nameLength: 64,
  idLength: 64,
  servers: 8,
  bypassEntries: 256,
  bypassEntryLength: 253,
  profiles: 256,
  rules: 1000,
  patternLength: 253,
} as const;

const SCHEMES: readonly Scheme[] = ["socks5", "http", "https"];
const BUILTIN_IDS: readonly string[] = ["direct", "system"];

type Errors = ValidationError[];

function fail(errs: Errors, path: string, message: string): undefined {
  errs.push({ path, message });
  return undefined;
}

function run<T>(parse: (errs: Errors) => T | undefined): Result<T> {
  const errs: Errors = [];
  const value = parse(errs);
  if (errs.length > 0 || value === undefined) {
    return { ok: false, errors: errs.length > 0 ? errs : [{ path: "", message: "invalid" }] };
  }
  return { ok: true, value };
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** Rejects keys outside `allowed`, so that typos in imported files are not silently dropped. */
function checkKeys(obj: Record<string, unknown>, allowed: readonly string[], path: string, errs: Errors): void {
  for (const key of Object.keys(obj)) {
    if (!allowed.includes(key)) fail(errs, join(path, key), "unknown field");
  }
}

function join(path: string, key: string | number): string {
  if (typeof key === "number") return `${path}[${key}]`;
  return path === "" ? key : `${path}.${key}`;
}

// ---------------------------------------------------------------- host

const IPV4 = /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/;
const IPV6_BRACKETED = /^\[[0-9a-f:.]+\]$/;
const LABEL = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;
// The URL standard treats a host whose last label looks like a number
// ("1", "0x7f") as IPv4. Such a host must be a valid dotted IPv4 address.
const NUMERIC_LABEL = /^(\d+|0x[0-9a-f]*)$/;

function parseHost(input: unknown, path: string, errs: Errors): string | undefined {
  if (typeof input !== "string") return fail(errs, path, "must be a string");
  let host = input.toLowerCase();
  if (host.endsWith(".")) host = host.slice(0, -1);
  if (host === "") return fail(errs, path, "must not be empty");

  if (host.startsWith("[")) {
    if (!IPV6_BRACKETED.test(host)) return fail(errs, path, "invalid IPv6 address");
    try {
      // Canonical form, e.g. "[0:0:0:0:0:0:0:1]" -> "[::1]".
      return new URL(`http://${host}/`).hostname;
    } catch {
      return fail(errs, path, "invalid IPv6 address");
    }
  }

  const labels = host.split(".");
  if (NUMERIC_LABEL.test(labels[labels.length - 1] ?? "")) {
    return IPV4.test(host) ? host : fail(errs, path, "invalid IPv4 address");
  }

  if (host.length > 253 || !labels.every((l) => LABEL.test(l))) {
    return fail(errs, path, "must be an IPv4 address, a bracketed IPv6 address, or a hostname (letters, digits, '-', '.')");
  }
  return host;
}

// ---------------------------------------------------------------- fields

function parsePort(input: unknown, path: string, errs: Errors): number | undefined {
  if (typeof input !== "number" || !Number.isInteger(input) || input < 1 || input > 65535) {
    return fail(errs, path, "must be an integer from 1 to 65535");
  }
  return input;
}

function parseScheme(input: unknown, path: string, errs: Errors): Scheme | undefined {
  const scheme = SCHEMES.find((s) => s === input);
  return scheme ?? fail(errs, path, `must be one of ${SCHEMES.join(", ")}`);
}

function parseName(input: unknown, path: string, errs: Errors): string | undefined {
  if (typeof input !== "string") return fail(errs, path, "must be a string");
  const name = input.trim();
  if (name === "") return fail(errs, path, "must not be empty");
  if ([...name].length > LIMITS.nameLength) return fail(errs, path, `must be at most ${LIMITS.nameLength} characters`);
  if (/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/.test(name)) return fail(errs, path, "must not contain control characters");
  return name;
}

const ID = new RegExp(`^[A-Za-z0-9_-]{1,${LIMITS.idLength}}$`);

function parseId(input: unknown, path: string, errs: Errors): string | undefined {
  if (typeof input !== "string" || !ID.test(input)) return fail(errs, path, "must be 1-64 characters of letters, digits, '_' or '-'");
  if (BUILTIN_IDS.includes(input)) return fail(errs, path, `"${input}" is reserved`);
  return input;
}

// Chrome's bypassList syntax: "<local>", "*.example.com", "10.0.0.0/8", "[::1]:80", ...
const BYPASS = new RegExp(`^[A-Za-z0-9.*:\\[\\]/<>_-]{1,${LIMITS.bypassEntryLength}}$`);

function parseBypass(input: unknown, path: string, errs: Errors): string[] | undefined {
  if (!Array.isArray(input)) return fail(errs, path, "must be an array");
  if (input.length > LIMITS.bypassEntries) return fail(errs, path, `must have at most ${LIMITS.bypassEntries} entries`);
  const out: string[] = [];
  input.forEach((entry: unknown, i) => {
    if (typeof entry !== "string" || !BYPASS.test(entry)) {
      fail(errs, join(path, i), "must be a host pattern without spaces (letters, digits, and . * : [ ] / < > _ -)");
    } else {
      out.push(entry);
    }
  });
  return out;
}

function parseServer(input: unknown, path: string, errs: Errors): ProxyServer | undefined {
  if (!isObject(input)) return fail(errs, path, "must be an object");
  checkKeys(input, ["scheme", "host", "port"], path, errs);
  const scheme = parseScheme(input.scheme, join(path, "scheme"), errs);
  const host = parseHost(input.host, join(path, "host"), errs);
  const port = parsePort(input.port, join(path, "port"), errs);
  if (scheme === undefined || host === undefined || port === undefined) return undefined;
  return { scheme, host, port };
}

// ---------------------------------------------------------------- profiles

function parseProxyProfile(input: Record<string, unknown>, path: string, errs: Errors): ProxyProfile | undefined {
  checkKeys(input, ["kind", "id", "name", "servers", "failOpen", "bypass"], path, errs);
  const id = parseId(input.id, join(path, "id"), errs);
  const name = parseName(input.name, join(path, "name"), errs);
  const bypass = parseBypass(input.bypass, join(path, "bypass"), errs);

  const failOpen = input.failOpen;
  if (typeof failOpen !== "boolean") fail(errs, join(path, "failOpen"), "must be true or false");

  let servers: ProxyServer[] | undefined;
  const serversPath = join(path, "servers");
  if (!Array.isArray(input.servers)) {
    fail(errs, serversPath, "must be an array");
  } else if (input.servers.length < 1 || input.servers.length > LIMITS.servers) {
    fail(errs, serversPath, `must have 1 to ${LIMITS.servers} servers`);
  } else {
    const parsed = input.servers.map((s: unknown, i) => parseServer(s, join(serversPath, i), errs));
    if (parsed.every((s) => s !== undefined)) servers = parsed;
  }

  if (id === undefined || name === undefined || bypass === undefined || servers === undefined || typeof failOpen !== "boolean") {
    return undefined;
  }
  // A bypass list is Chrome's fixed_servers feature. Failover and fail-open
  // run as a PAC script, where it would not apply.
  if (bypass.length > 0 && (servers.length > 1 || failOpen)) {
    return fail(
      errs,
      join(path, "bypass"),
      "applies only to a single server without fail-open; use a switch profile to send some hosts DIRECT",
    );
  }
  return { kind: "proxy", id, name, servers, failOpen, bypass };
}

// ---------------------------------------------------------------- switch profiles

const HOST_PATTERN = /^[a-z0-9._*-]+$/;

function parseCondition(input: unknown, path: string, errs: Errors): Condition | undefined {
  if (!isObject(input)) return fail(errs, path, "must be an object");
  let cond: Condition | undefined;
  switch (input.t) {
    case "local":
      checkKeys(input, ["t"], path, errs);
      cond = { t: "local" };
      break;
    case "host": {
      checkKeys(input, ["t", "p"], path, errs);
      const p = input.p;
      if (typeof p !== "string") return fail(errs, join(path, "p"), "must be a string");
      let pattern = p.trim().toLowerCase();
      if (pattern.endsWith(".")) pattern = pattern.slice(0, -1);
      if (pattern === "") return fail(errs, join(path, "p"), "must not be empty");
      if (pattern.length > LIMITS.patternLength || !HOST_PATTERN.test(pattern)) {
        return fail(errs, join(path, "p"), "must be a host pattern of letters, digits, '.', '-', '_' and '*'");
      }
      cond = { t: "host", p: pattern };
      break;
    }
    case "cidr": {
      checkKeys(input, ["t", "p"], path, errs);
      const p = input.p;
      if (typeof p !== "string") return fail(errs, join(path, "p"), "must be a string");
      cond = { t: "cidr", p: p.trim().toLowerCase() };
      break;
    }
    default:
      return fail(errs, join(path, "t"), 'must be "host", "cidr" or "local"');
  }
  // The matcher has the last word: whatever passes here compiles in the PAC script.
  try {
    compileRules([cond]);
  } catch {
    return fail(errs, join(path, "p"), cond.t === "cidr" ? 'must be an IP range such as "10.0.0.0/8" or "fd00::/8"' : "is invalid");
  }
  return cond;
}

/** Syntax only. Whether a proxyId exists is checked against the whole state. */
function parseTarget(input: unknown, path: string, errs: Errors): TargetRef | undefined {
  if (input === "direct") return "direct";
  if (isObject(input)) {
    checkKeys(input, ["proxyId"], path, errs);
    if (typeof input.proxyId === "string" && ID.test(input.proxyId) && !BUILTIN_IDS.includes(input.proxyId)) {
      return { proxyId: input.proxyId };
    }
  }
  return fail(errs, path, 'must be "direct" or { proxyId } of a proxy profile');
}

function parseRule(input: unknown, path: string, errs: Errors): Rule | undefined {
  if (!isObject(input)) return fail(errs, path, "must be an object");
  checkKeys(input, ["condition", "target", "enabled"], path, errs);
  const condition = parseCondition(input.condition, join(path, "condition"), errs);
  const target = parseTarget(input.target, join(path, "target"), errs);
  const enabled = input.enabled;
  if (typeof enabled !== "boolean") fail(errs, join(path, "enabled"), "must be true or false");
  if (condition === undefined || target === undefined || typeof enabled !== "boolean") return undefined;
  return { condition, target, enabled };
}

function parseSwitchProfile(input: Record<string, unknown>, path: string, errs: Errors): SwitchProfile | undefined {
  checkKeys(input, ["kind", "id", "name", "rules", "defaultTarget"], path, errs);
  const id = parseId(input.id, join(path, "id"), errs);
  const name = parseName(input.name, join(path, "name"), errs);
  const defaultTarget = parseTarget(input.defaultTarget, join(path, "defaultTarget"), errs);

  let rules: Rule[] | undefined;
  const rulesPath = join(path, "rules");
  if (!Array.isArray(input.rules)) {
    fail(errs, rulesPath, "must be an array");
  } else if (input.rules.length > LIMITS.rules) {
    fail(errs, rulesPath, `must have at most ${LIMITS.rules} rules`);
  } else {
    const parsed = input.rules.map((r: unknown, i) => parseRule(r, join(rulesPath, i), errs));
    if (parsed.every((r) => r !== undefined)) rules = parsed;
  }

  if (id === undefined || name === undefined || defaultTarget === undefined || rules === undefined) return undefined;
  return { kind: "switch", id, name, rules, defaultTarget };
}

/** Every proxyId a switch refers to must be a stored proxy profile. */
function checkTargets(profiles: StoredProfile[], errs: Errors): void {
  const proxyIds = new Set(profiles.filter((p) => p.kind === "proxy").map((p) => p.id));
  const check = (t: TargetRef, path: string) => {
    if (t !== "direct" && !proxyIds.has(t.proxyId)) fail(errs, path, `refers to a proxy profile that does not exist ("${t.proxyId}")`);
  };
  profiles.forEach((p, i) => {
    if (p.kind !== "switch") return;
    const base = join("profiles", i);
    p.rules.forEach((r, j) => check(r.target, join(join(join(base, "rules"), j), "target")));
    check(p.defaultTarget, join(base, "defaultTarget"));
  });
}

function parseStoredProfile(input: unknown, path: string, errs: Errors): StoredProfile | undefined {
  if (!isObject(input)) return fail(errs, path, "must be an object");
  switch (input.kind) {
    case "proxy":
      return parseProxyProfile(input, path, errs);
    case "switch":
      return parseSwitchProfile(input, path, errs);
    default:
      return fail(errs, join(path, "kind"), 'must be "proxy" or "switch"');
  }
}

function parseState(input: unknown, errs: Errors): State | undefined {
  if (!isObject(input)) return fail(errs, "", "must be an object");
  checkKeys(input, ["schemaVersion", "activeProfileId", "profiles"], "", errs);

  if (input.schemaVersion !== SCHEMA_VERSION) fail(errs, "schemaVersion", `must be ${SCHEMA_VERSION}`);

  let profiles: StoredProfile[] | undefined;
  if (!Array.isArray(input.profiles)) {
    fail(errs, "profiles", "must be an array");
  } else if (input.profiles.length > LIMITS.profiles) {
    fail(errs, "profiles", `must have at most ${LIMITS.profiles} profiles`);
  } else {
    const parsed = input.profiles.map((p: unknown, i) => parseStoredProfile(p, join("profiles", i), errs));
    if (parsed.every((p) => p !== undefined)) profiles = parsed;
  }

  const seen = new Set<string>();
  profiles?.forEach((p, i) => {
    if (seen.has(p.id)) fail(errs, join(join("profiles", i), "id"), `duplicate id "${p.id}"`);
    seen.add(p.id);
  });
  if (profiles !== undefined) checkTargets(profiles, errs);

  // Look up the active id among the raw entries too, so that one invalid
  // profile is reported once and not again as a dangling activeProfileId.
  const rawIds = Array.isArray(input.profiles)
    ? input.profiles.map((p: unknown) => (isObject(p) ? p.id : undefined))
    : [];
  const active = input.activeProfileId;
  if (typeof active !== "string" || !(BUILTIN_IDS.includes(active) || seen.has(active) || rawIds.includes(active))) {
    fail(errs, "activeProfileId", "must be direct, system, or the id of a stored profile");
  }

  if (profiles === undefined || typeof active !== "string" || errs.length > 0) return undefined;
  return { schemaVersion: SCHEMA_VERSION, activeProfileId: active, profiles };
}

// ---------------------------------------------------------------- public API

export function validateState(input: unknown): Result<State> {
  return run((errs) => parseState(input, errs));
}

export function validateProxyProfile(input: unknown): Result<ProxyProfile> {
  return run((errs) => {
    if (!isObject(input) || input.kind !== "proxy") return fail(errs, "kind", 'must be "proxy"');
    return parseProxyProfile(input, "", errs);
  });
}

/** Syntax only: proxyId targets are checked by validateState. */
export function validateSwitchProfile(input: unknown): Result<SwitchProfile> {
  return run((errs) => {
    if (!isObject(input) || input.kind !== "switch") return fail(errs, "kind", 'must be "switch"');
    return parseSwitchProfile(input, "", errs);
  });
}

export function validateHost(input: unknown): Result<string> {
  return run((errs) => parseHost(input, "host", errs));
}
