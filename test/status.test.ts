import assert from "node:assert/strict";
import { test } from "node:test";

import type { State } from "../src/model/types.ts";
import { BADGE_COLORS, badgeFor, problems, type Status } from "../src/status.ts";

const state = (activeProfileId: string): State => ({
  schemaVersion: 1,
  activeProfileId,
  profiles: [
    { kind: "proxy", id: "p1", name: "Tailnet", servers: [{ scheme: "socks5", host: "100.64.0.10", port: 1080 }], failOpen: false, bypass: [] },
  ],
});

const status = (over: Partial<Status> = {}): Status => ({
  state: state("p1"),
  levelOfControl: "controlled_by_this_extension",
  recentErrors: [],
  ...over,
});

test("no problems when controlled and error-free", () => {
  assert.deepEqual(problems(status()), []);
});

test("badge per profile kind", () => {
  assert.deepEqual(badgeFor(status({ state: state("direct") })), { text: "DIR", color: BADGE_COLORS.direct, title: "vivid: Direct" });
  assert.deepEqual(badgeFor(status({ state: state("system") })), { text: "SYS", color: BADGE_COLORS.system, title: "vivid: System" });
  assert.deepEqual(badgeFor(status()), { text: "Tai", color: BADGE_COLORS.proxy, title: "vivid: Tailnet" });
});

test("badge text does not split surrogate pairs", () => {
  const s = state("p1");
  s.profiles[0]!.name = "🚀🚀🚀🚀";
  assert.equal(badgeFor(status({ state: s })).text, "🚀🚀🚀");
});

test("every non-normal levelOfControl is a problem", () => {
  for (const levelOfControl of ["controllable_by_this_extension", "controlled_by_other_extensions", "not_controllable"] as const) {
    const s = status({ levelOfControl });
    assert.equal(problems(s).length, 1, levelOfControl);
    const badge = badgeFor(s);
    assert.equal(badge.color, BADGE_COLORS.problem);
    assert.equal(badge.text, "!");
    assert.match(badge.title, /^vivid: Tailnet\n/);
  }
});

test("recent proxy errors turn the badge red", () => {
  const s = status({ recentErrors: [{ at: 0, error: "net::ERR_PROXY_CONNECTION_FAILED", fatal: true }] });
  assert.deepEqual(problems(s), ["1 recent proxy error."]);
  assert.equal(badgeFor(s).color, BADGE_COLORS.problem);
});

test("invalid saved state and apply errors are reported", () => {
  const invalid = status({ state: null, stateError: "schemaVersion: must be 1" });
  assert.deepEqual(problems(invalid), ["Saved settings are invalid: schemaVersion: must be 1"]);
  assert.equal(badgeFor(invalid).text, "!");

  const unapplied = status({ applyError: "needs PAC" });
  assert.deepEqual(problems(unapplied), ["Cannot apply the active profile: needs PAC"]);
});
