// chrome.storage access (docs/design.md section 14).
// Every write of State goes through validateState first.

import { initialState, type RecentError, type State } from "./model/types.ts";
import { validateState, type Result } from "./model/validate.ts";

export const RECENT_ERRORS_MAX = 20;

/** Loads and validates the saved state. Empty storage means a fresh install. */
export async function loadState(): Promise<Result<State>> {
  return (await load()).result;
}

async function load(): Promise<{ result: Result<State>; fresh: boolean }> {
  const raw = await chrome.storage.local.get(null);
  if (Object.keys(raw).length === 0) return { result: { ok: true, value: initialState() }, fresh: true };
  return { result: validateState(raw), fresh: false };
}

/**
 * Loads the state, applies `update`, validates the result, and saves it.
 * Only top-level keys whose value changed are written, so that an options
 * page saving `profiles` and the popup changing `activeProfileId` at the
 * same time do not overwrite each other.
 */
export async function updateState(update: (state: State) => State): Promise<Result<State>> {
  const { result: loaded, fresh } = await load();
  if (!loaded.ok) return loaded;
  const result = validateState(update(structuredClone(loaded.value)));
  if (!result.ok) return result;

  if (fresh) {
    // Nothing is stored yet: write every key once.
    await chrome.storage.local.set(result.value);
    return result;
  }
  const changed: Partial<State> = {};
  for (const key of Object.keys(result.value) as (keyof State)[]) {
    if (JSON.stringify(result.value[key]) !== JSON.stringify(loaded.value[key])) {
      Object.assign(changed, { [key]: result.value[key] });
    }
  }
  if (Object.keys(changed).length > 0) await chrome.storage.local.set(changed);
  return result;
}

/**
 * Replaces the whole state, e.g. from an imported file. Validated like any
 * other save. Every key is written, so nothing of the old state survives.
 */
export async function replaceState(input: unknown): Promise<Result<State>> {
  const result = validateState(input);
  if (result.ok) await chrome.storage.local.set(result.value);
  return result;
}

export async function loadRecentErrors(): Promise<RecentError[]> {
  const { recentErrors } = await chrome.storage.session.get("recentErrors");
  return Array.isArray(recentErrors) ? (recentErrors as RecentError[]) : [];
}

/** Keeps the last RECENT_ERRORS_MAX entries, newest last. */
export async function appendRecentError(entry: RecentError): Promise<void> {
  const errors = await loadRecentErrors();
  errors.push(entry);
  await chrome.storage.session.set({ recentErrors: errors.slice(-RECENT_ERRORS_MAX) });
}

export async function clearRecentErrors(): Promise<void> {
  await chrome.storage.session.remove("recentErrors");
}
