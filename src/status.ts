// What is in effect and what is wrong (docs/design.md section 13).
// Pure functions shared by the service worker (badge) and the popup.

import type { RecentError, State } from "./model/types.ts";

export type LevelOfControl = `${chrome.types.LevelOfControl}`;

/** Snapshot assembled by the service worker for the popup and the badge. */
export type Status = {
  /** null when the saved state failed validation. */
  state: State | null;
  /** Why the saved state is unusable. */
  stateError?: string;
  /** Why the active profile could not be turned into proxy settings. */
  applyError?: string;
  levelOfControl: LevelOfControl;
  recentErrors: RecentError[];
};

/** Messages accepted by the service worker. */
export type Request =
  | { cmd: "getStatus" }
  | { cmd: "activate"; profileId: string }
  | { cmd: "clearErrors" };

export type Response = { ok: true; status: Status } | { ok: false; error: string; status: Status };

export function activeProfileName(state: State): string {
  const id = state.activeProfileId;
  if (id === "direct") return "Direct";
  if (id === "system") return "System";
  return state.profiles.find((p) => p.id === id)?.name ?? id;
}

/** User-facing description of a levelOfControl value that needs attention, or null if all is well. */
export function describeLevel(level: LevelOfControl): string | null {
  switch (level) {
    case "controlled_by_this_extension":
      return null;
    case "controllable_by_this_extension":
      return "Not applied: vivid's proxy settings are not in effect.";
    case "controlled_by_other_extensions":
      return "Another extension controls the proxy settings. Disable other proxy extensions.";
    case "not_controllable":
      return "Proxy settings are fixed by administrator policy.";
  }
}

/** Every problem worth showing to the user, most important first. */
export function problems(status: Status): string[] {
  const out: string[] = [];
  if (status.stateError !== undefined) out.push(`Saved settings are invalid: ${status.stateError}`);
  if (status.applyError !== undefined) out.push(`Cannot apply the active profile: ${status.applyError}`);
  const level = describeLevel(status.levelOfControl);
  if (level !== null) out.push(level);
  const n = status.recentErrors.length;
  if (n > 0) out.push(`${n} recent proxy error${n === 1 ? "" : "s"}.`);
  return out;
}

export const BADGE_COLORS = {
  direct: "#80868b",
  system: "#1a73e8",
  proxy: "#188038",
  problem: "#d93025",
} as const;

export type Badge = { text: string; color: string; title: string };

export function badgeFor(status: Status): Badge {
  const issues = problems(status);
  const name = status.state === null ? "unknown" : activeProfileName(status.state);
  const title = ["vivid: " + name, ...issues].join("\n");
  if (issues.length > 0 || status.state === null) return { text: "!", color: BADGE_COLORS.problem, title };

  const id = status.state.activeProfileId;
  if (id === "direct") return { text: "DIR", color: BADGE_COLORS.direct, title };
  if (id === "system") return { text: "SYS", color: BADGE_COLORS.system, title };
  return { text: [...name].slice(0, 3).join(""), color: BADGE_COLORS.proxy, title };
}
