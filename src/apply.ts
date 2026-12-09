// Active profile -> chrome.proxy value (docs/design.md section 5).
// A pure function: no chrome.* calls, so it can be unit-tested in Node.

import type { ProxyProfile, ProxyServer, State } from "./model/types.ts";
import { generatePac, needsPac, planForProxy, planForSwitch, type PacPlan } from "./pac/generate.ts";

export type ProxyConfig = chrome.proxy.ProxyConfig;

export type ApplyResult = { ok: true; config: ProxyConfig } | { ok: false; error: string };

/**
 * Computes the chrome.proxy.settings value for the active profile.
 *
 * `state` must already have passed validateState. On an error the caller
 * leaves the current proxy settings untouched (fail closed).
 */
export function applyProfile(state: State): ApplyResult {
  const id = state.activeProfileId;
  if (id === "direct") return { ok: true, config: { mode: "direct" } };
  if (id === "system") return { ok: true, config: { mode: "system" } };

  const profile = state.profiles.find((p) => p.id === id);
  if (profile === undefined) return { ok: false, error: `active profile "${id}" does not exist` };

  switch (profile.kind) {
    case "proxy":
      return applyProxy(profile);
    case "switch": {
      const planned = planForSwitch(profile, state.profiles);
      return planned.ok ? pac(planned.plan) : planned;
    }
  }
}

function pac(plan: PacPlan): ApplyResult {
  try {
    // mandatory: an invalid script fails requests instead of falling back to DIRECT.
    return { ok: true, config: { mode: "pac_script", pacScript: { data: generatePac(plan), mandatory: true } } };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

function applyProxy(profile: ProxyProfile): ApplyResult {
  const [server] = profile.servers;
  if (server === undefined) return { ok: false, error: `"${profile.name}" has no servers` };
  if (needsPac(profile)) return pac(planForProxy(profile));
  const rules: chrome.proxy.ProxyRules = { singleProxy: toChromeServer(server) };
  if (profile.bypass.length > 0) rules.bypassList = [...profile.bypass];
  return { ok: true, config: { mode: "fixed_servers", rules } };
}

function toChromeServer(server: ProxyServer): chrome.proxy.ProxyServer {
  // We store IPv6 hosts bracketed ("[::1]") because PAC strings need that form.
  // chrome.proxy's ProxyServer.host takes the bare address and adds the
  // brackets itself.
  const host = server.host.startsWith("[") ? server.host.slice(1, -1) : server.host;
  return { scheme: server.scheme, host, port: server.port };
}
