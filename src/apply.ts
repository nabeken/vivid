// Active profile -> chrome.proxy value (docs/design.md section 5).
// A pure function: no chrome.* calls, so it can be unit-tested in Node.

import type { ProxyProfile, ProxyServer, State } from "./model/types.ts";

export type ProxyConfig = chrome.proxy.ProxyConfig;

export type ApplyResult = { ok: true; config: ProxyConfig } | { ok: false; error: string };

/**
 * Computes the chrome.proxy.settings value for the active profile.
 *
 * `state` must already have passed validateState. Configurations that need a
 * PAC script (switch profiles, and proxy profiles with failover or failOpen)
 * are reported as errors until PAC generation lands in Phase 2. The caller
 * then leaves the current proxy settings untouched (fail closed).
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
    case "switch":
      return { ok: false, error: `"${profile.name}" is a switch profile; switch profiles are not supported yet` };
  }
}

function applyProxy(profile: ProxyProfile): ApplyResult {
  const [server, ...rest] = profile.servers;
  if (server === undefined) return { ok: false, error: `"${profile.name}" has no servers` };
  if (rest.length > 0 || profile.failOpen) {
    return { ok: false, error: `"${profile.name}" uses failover or fail-open, which needs PAC support (not implemented yet)` };
  }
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
