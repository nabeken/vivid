// Display helpers shared by the popup and the options page.

import type { Condition, StoredProfile, TargetRef } from "./types.ts";
import type { ValidationError } from "./validate.ts";

/** "path: message", or just the message for errors about the whole state (empty path), such as a failed save. */
export function describeError(e: ValidationError, path: string = e.path): string {
  return e.path === "" ? e.message : `${path}: ${e.message}`;
}

/** Encodes a target as a <select> value: "direct" or "proxy:<id>". */
export function encodeTarget(t: TargetRef): string {
  return t === "direct" ? "direct" : `proxy:${t.proxyId}`;
}

export function decodeTarget(value: string): TargetRef {
  return value.startsWith("proxy:") ? { proxyId: value.slice("proxy:".length) } : "direct";
}

export function targetName(t: TargetRef, profiles: readonly StoredProfile[]): string {
  if (t === "direct") return "Direct";
  return profiles.find((p) => p.id === t.proxyId)?.name ?? `missing profile (${t.proxyId})`;
}

export function describeCondition(c: Condition): string {
  switch (c.t) {
    case "host":
      return c.p;
    case "cidr":
      return c.p;
    case "local":
      return "local addresses";
  }
}

/** Switch profiles whose rules or default refer to `proxyId`. */
export function usersOf(proxyId: string, profiles: readonly StoredProfile[]): StoredProfile[] {
  const refers = (t: TargetRef) => t !== "direct" && t.proxyId === proxyId;
  return profiles.filter((p) => p.kind === "switch" && (refers(p.defaultTarget) || p.rules.some((r) => refers(r.target))));
}
