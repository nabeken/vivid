// Data model. See docs/design.md sections 4 and 14.

export type Scheme = "socks5" | "http" | "https";

export type ProxyServer = {
  scheme: Scheme;
  /** IPv4, bracketed IPv6 ("[::1]"), or a lowercase ASCII hostname. */
  host: string;
  port: number;
};

export type ProxyProfile = {
  kind: "proxy";
  id: string;
  name: string;
  /** Tried in order (failover). At least one. */
  servers: ProxyServer[];
  /** If true, DIRECT is appended after the servers. Default false (fail closed). */
  failOpen: boolean;
  /** bypassList when applied as fixed_servers. */
  bypass: string[];
};

export type TargetRef = "direct" | { proxyId: string };

/**
 * Rule conditions (docs/design.md section 7). Evaluated by src/pac/core.js.
 *  - host:  wildcard pattern on the host. "*.example.com" also matches example.com.
 *  - cidr:  IP range; matches only when the host is an IP literal (no DNS).
 *  - local: dotless names, localhost, and loopback/private/link-local IP literals.
 */
export type Condition = { t: "host"; p: string } | { t: "cidr"; p: string } | { t: "local" };

export type Rule = { condition: Condition; target: TargetRef; enabled: boolean };

export type SwitchProfile = {
  kind: "switch";
  id: string;
  name: string;
  /** Evaluated top to bottom; first match wins. */
  rules: Rule[];
  defaultTarget: TargetRef;
};

/** Profiles that are stored. direct and system are built in and never stored. */
export type StoredProfile = ProxyProfile | SwitchProfile;

export type BuiltinProfileId = "direct" | "system";

export type Profile = { kind: "direct" } | { kind: "system" } | StoredProfile;

export const SCHEMA_VERSION = 1;

/** Contents of chrome.storage.local. */
export type State = {
  schemaVersion: typeof SCHEMA_VERSION;
  activeProfileId: BuiltinProfileId | string;
  profiles: StoredProfile[];
};

/** One entry of chrome.storage.session `recentErrors`. */
export type RecentError = { at: number; error: string; details?: string; fatal: boolean };

/** State before the user has configured anything. "system" is Chrome's own default. */
export function initialState(): State {
  return { schemaVersion: SCHEMA_VERSION, activeProfileId: "system", profiles: [] };
}
