// Settings -> PAC script (docs/design.md section 6).
//
// The script is core.js verbatim plus three JSON values: the conditions, the
// return string for each condition, and the default. User input is only ever
// embedded as JSON (safeJson), never as code.

import CORE_SOURCE from "./core-source.gen.mjs";
import type { Condition, ProxyProfile, ProxyServer, StoredProfile, SwitchProfile, TargetRef } from "../model/types.ts";

/**
 * What a PAC script evaluates. The popup evaluates the same plan with
 * core.gen.mjs to show which rule matched, so the two cannot disagree.
 */
export type PacPlan = {
  /** Conditions of the enabled rules, in order. */
  rules: Condition[];
  /** Return string for each entry of `rules` (same indices). */
  results: string[];
  /** Return string when no rule matches. */
  defaultResult: string;
  /** Index in the profile's own rule list for each entry of `rules` (disabled rules are dropped). */
  ruleIndices: number[];
};

export type PlanResult = { ok: true; plan: PacPlan } | { ok: false; error: string };

const KEYWORDS: Record<ProxyServer["scheme"], string> = { socks5: "SOCKS5", http: "PROXY", https: "HTTPS" };

/** A proxy profile needs PAC when fixed_servers cannot express it (docs/design.md section 5). */
export function needsPac(p: ProxyProfile): boolean {
  return p.servers.length > 1 || p.failOpen;
}

/** "SOCKS5 100.64.0.10:1080; SOCKS5 100.64.0.11:1080" (+ "; DIRECT" when failOpen). */
export function proxyResult(p: ProxyProfile): string {
  const entries = p.servers.map((s) => `${KEYWORDS[s.scheme]} ${s.host}:${s.port}`);
  if (p.failOpen) entries.push("DIRECT");
  return entries.join("; ");
}

/** Plan for a proxy profile run as PAC: no rules, everything goes to its servers. */
export function planForProxy(p: ProxyProfile): PacPlan {
  return { rules: [], results: [], defaultResult: proxyResult(p), ruleIndices: [] };
}

export function planForSwitch(sw: SwitchProfile, profiles: readonly StoredProfile[]): PlanResult {
  const target = (t: TargetRef): string | null => {
    if (t === "direct") return "DIRECT";
    const p = profiles.find((x) => x.id === t.proxyId);
    return p?.kind === "proxy" ? proxyResult(p) : null;
  };
  const plan: PacPlan = { rules: [], results: [], defaultResult: "", ruleIndices: [] };
  for (const [i, rule] of sw.rules.entries()) {
    if (!rule.enabled) continue;
    const result = target(rule.target);
    if (result === null) return { ok: false, error: `rule ${i + 1} of "${sw.name}" refers to a missing proxy profile` };
    plan.rules.push(rule.condition);
    plan.results.push(result);
    plan.ruleIndices.push(i);
  }
  const fallback = target(sw.defaultTarget);
  if (fallback === null) return { ok: false, error: `the default target of "${sw.name}" is a missing proxy profile` };
  plan.defaultResult = fallback;
  return { ok: true, plan };
}

/**
 * JSON with every non-ASCII character escaped as \uXXXX, including U+2028
 * and U+2029. The result is plain ASCII and a valid JavaScript expression.
 */
export function safeJson(value: unknown): string {
  return JSON.stringify(value).replace(/[\u007f-\uffff]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);
}

// What a return string may look like. Built only from validated values, and
// checked again here so that nothing else can reach the script.
const ENTRY = /^(DIRECT|(SOCKS5|PROXY|HTTPS) ([0-9.]+|\[[0-9a-f:.]+\]|[a-z0-9.-]+):\d{1,5})$/;

function checkResult(result: string): void {
  if (!result.split("; ").every((e) => ENTRY.test(e))) throw new Error(`invalid PAC return string: ${JSON.stringify(result)}`);
}

/** Throws if the plan contains a return string that is not well formed. */
export function generatePac(plan: PacPlan): string {
  if (plan.rules.length !== plan.results.length) throw new Error("rules and results differ in length");
  [...plan.results, plan.defaultResult].forEach(checkResult);
  return `// vivid PAC script. Generated; do not edit.

${CORE_SOURCE}
var RULES = ${safeJson(plan.rules)};
var RESULTS = ${safeJson(plan.results)};
var DEFAULT = ${safeJson(plan.defaultResult)};

var COMPILED = compileRules(RULES);
function FindProxyForURL(url, host) {
  var i = matchRule(COMPILED, url, host);
  return i < 0 ? DEFAULT : RESULTS[i];
}
`;
}
