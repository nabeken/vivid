// Concurrent saves (src/storage.ts). The popup, the options page and the
// service worker each call updateState; the state lock must keep their
// read, validate and write steps from interleaving.

import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";

import type { ProxyProfile, State } from "../src/model/types.ts";
import { validateState } from "../src/model/validate.ts";
import { loadState, replaceState, updateState } from "../src/storage.ts";

// A fake chrome.storage.local whose get and set each wait a few event-loop
// turns, so that unsynchronized callers would interleave. Like Chrome, set
// rejects and stores nothing when the result would exceed the quota (counted
// as every key's length plus the JSON of every value).
let stored: Record<string, unknown> = {};
let quota = Infinity;
let failWith: Error | undefined;
const usedBytes = (items: Record<string, unknown>) =>
  Object.entries(items).reduce((n, [k, v]) => n + k.length + JSON.stringify(v).length, 0);
const turns = async (n: number) => {
  for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r));
};
Object.assign(globalThis, {
  chrome: {
    storage: {
      local: {
        async get(_keys: null) {
          await turns(3);
          return structuredClone(stored);
        },
        async set(items: Record<string, unknown>) {
          await turns(3);
          if (failWith !== undefined) throw failWith;
          const next = { ...stored, ...structuredClone(items) };
          if (usedBytes(next) > quota) throw new Error("QUOTA_BYTES quota exceeded");
          stored = next;
        },
      },
    },
  },
});

const proxy = (id: string): ProxyProfile => ({
  kind: "proxy",
  id,
  name: id,
  servers: [{ scheme: "socks5", host: "127.0.0.1", port: 1080 }],
  failOpen: false,
  bypass: [],
});

beforeEach(() => {
  quota = Infinity;
  failWith = undefined;
  stored = { schemaVersion: 1, activeProfileId: "direct", profiles: [proxy("p")] } satisfies State;
});

test("deleting a profile and activating it at the same time leaves a valid state", async () => {
  const [removed, activated] = await Promise.all([
    updateState((s) => ({ ...s, profiles: s.profiles.filter((p) => p.id !== "p") })),
    updateState((s) => ({ ...s, activeProfileId: "p" })),
  ]);
  assert.ok(removed.ok);
  assert.equal(activated.ok, false, "activating a deleted profile must be refused");
  assert.ok(validateState(stored).ok, JSON.stringify(stored));
  assert.ok((await loadState()).ok);
});

test("two saves of profiles at the same time both survive", async () => {
  const results = await Promise.all([
    updateState((s) => ({ ...s, profiles: [...s.profiles, proxy("a")] })),
    updateState((s) => ({ ...s, profiles: [...s.profiles, proxy("b")] })),
    updateState((s) => ({ ...s, activeProfileId: "p" })),
  ]);
  assert.ok(results.every((r) => r.ok));
  const loaded = await loadState();
  assert.ok(loaded.ok);
  assert.deepEqual(loaded.value.profiles.map((p) => p.id).sort(), ["a", "b", "p"]);
  assert.equal(loaded.value.activeProfileId, "p");
});

test("an import and a save do not interleave", async () => {
  const imported: State = { schemaVersion: 1, activeProfileId: "q", profiles: [proxy("q")] };
  await Promise.all([replaceState(imported), updateState((s) => ({ ...s, profiles: [...s.profiles, proxy("a")] }))]);
  // The import was requested first, so the save must apply on top of it
  // rather than to the state the import replaced.
  const loaded = await loadState();
  assert.ok(loaded.ok);
  assert.equal(loaded.value.activeProfileId, "q");
  assert.deepEqual(loaded.value.profiles.map((p) => p.id).sort(), ["a", "q"]);
});

test("a save over the storage quota is reported, and nothing is stored", async () => {
  const before = structuredClone(stored);
  quota = usedBytes(stored) + 50;
  const r = await updateState((s) => ({ ...s, profiles: [...s.profiles, proxy("a")] }));
  assert.equal(r.ok, false);
  assert.ok(!r.ok && r.errors.length === 1);
  assert.ok(!r.ok && r.errors[0]?.path === "");
  assert.match(!r.ok ? (r.errors[0]?.message ?? "") : "", /^Not saved: the settings would exceed Chrome's storage limit of 10 MiB\./);
  assert.deepEqual(stored, before);

  // A smaller change still fits.
  assert.ok((await updateState((s) => ({ ...s, activeProfileId: "p" }))).ok);
});

test("an import over the storage quota is reported, and nothing is stored", async () => {
  const before = structuredClone(stored);
  quota = usedBytes(stored) + 50;
  const r = await replaceState({ schemaVersion: 1, activeProfileId: "q", profiles: [proxy("q"), proxy("r"), proxy("s")] } satisfies State);
  assert.ok(!r.ok && /storage limit/.test(r.errors[0]?.message ?? ""));
  assert.deepEqual(stored, before);
});

test("other storage failures are reported with Chrome's message", async () => {
  failWith = new Error("IO error: disk full");
  const r = await updateState((s) => ({ ...s, activeProfileId: "p" }));
  assert.deepEqual(r, { ok: false, errors: [{ path: "", message: "Not saved: IO error: disk full" }] });
});

test("a fresh install that cannot be written is reported too", async () => {
  stored = {};
  failWith = new Error("QUOTA_BYTES quota exceeded");
  const r = await updateState((s) => ({ ...s, activeProfileId: "direct" }));
  assert.ok(!r.ok && /storage limit/.test(r.errors[0]?.message ?? ""));
});
