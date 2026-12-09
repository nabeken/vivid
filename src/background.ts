// Service worker (docs/design.md section 11).
//
// A pure event handler: all listeners are registered synchronously at the top
// level, state is read from chrome.storage every time, and nothing keeps the
// worker alive. Chrome persists the proxy settings while the worker sleeps.

import { applyProfile } from "./apply.ts";
import { appendRecentError, clearRecentErrors, loadRecentErrors, loadState, updateState } from "./storage.ts";
import { badgeFor, type Request, type Response, type Status } from "./status.ts";

const SCOPE = "regular";

// Runs tasks one at a time. Without this, two reconciles started close
// together could finish in the wrong order and apply a stale profile, and
// bursts of proxy errors could drop entries. It is a queue, not a cache:
// every task still reads storage itself.
let queue: Promise<unknown> = Promise.resolve();
function serialize<T>(task: () => Promise<T>): Promise<T> {
  const run = queue.then(task, task);
  queue = run.catch(() => undefined);
  return run;
}

// ---------------------------------------------------------------- listeners

chrome.runtime.onMessage.addListener((msg: Request, sender, sendResponse: (r: Response) => void) => {
  // Accept messages only from this extension's own pages.
  if (sender.id !== chrome.runtime.id) return false;
  handle(msg).then(sendResponse, async (e: unknown) =>
    sendResponse({ ok: false, error: String(e), status: await getStatus() }),
  );
  return true;
});

chrome.storage.onChanged.addListener((_changes, area) => {
  if (area === "local") void serialize(reconcile);
});

chrome.proxy.onProxyError.addListener((details) => {
  void serialize(async () => {
    const entry = { at: Date.now(), error: details.error, fatal: details.fatal, ...(details.details ? { details: details.details } : {}) };
    await appendRecentError(entry);
    await updateBadge();
  });
});

// levelOfControl changes, e.g. another extension takes over.
chrome.proxy.settings.onChange.addListener(() => void serialize(updateBadge));

chrome.runtime.onStartup.addListener(() => void serialize(reconcile));
chrome.runtime.onInstalled.addListener(() => void serialize(reconcile));

// ---------------------------------------------------------------- handlers

async function handle(msg: Request): Promise<Response> {
  switch (msg.cmd) {
    case "getStatus":
      return { ok: true, status: await getStatus() };
    case "activate":
      return serialize(() => activate(msg.profileId));
    case "clearErrors":
      return serialize(async () => {
        await clearRecentErrors();
        await updateBadge();
        return { ok: true, status: await getStatus() };
      });
  }
}

async function activate(profileId: string): Promise<Response> {
  const saved = await updateState((s) => ({ ...s, activeProfileId: profileId }));
  if (!saved.ok) {
    return { ok: false, error: saved.errors.map((e) => e.message).join("; "), status: await getStatus() };
  }
  // Errors from the previous profile no longer describe what is in effect.
  await clearRecentErrors();
  await reconcile();
  const status = await getStatus();
  return status.applyError === undefined ? { ok: true, status } : { ok: false, error: status.applyError, status };
}

/**
 * Recomputes the proxy settings from storage and applies them. Idempotent.
 * If the saved state is invalid or cannot be applied, the current settings are
 * left as they are rather than falling back to DIRECT (fail closed), and the
 * problem is shown in the badge and the popup.
 */
async function reconcile(): Promise<void> {
  const loaded = await loadState();
  if (loaded.ok) {
    const applied = applyProfile(loaded.value);
    const { levelOfControl } = await chrome.proxy.settings.get({});
    if (applied.ok && levelOfControl !== "not_controllable") {
      await chrome.proxy.settings.set({ value: applied.config, scope: SCOPE });
    }
  }
  await updateBadge();
}

async function getStatus(): Promise<Status> {
  const [loaded, setting, recentErrors] = await Promise.all([
    loadState(),
    chrome.proxy.settings.get({}),
    loadRecentErrors(),
  ]);
  const status: Status = { state: null, levelOfControl: setting.levelOfControl, recentErrors };
  if (!loaded.ok) {
    status.stateError = loaded.errors.map((e) => `${e.path}: ${e.message}`).join("; ");
    return status;
  }
  status.state = loaded.value;
  const applied = applyProfile(loaded.value);
  if (!applied.ok) status.applyError = applied.error;
  return status;
}

async function updateBadge(): Promise<void> {
  const badge = badgeFor(await getStatus());
  await Promise.all([
    chrome.action.setBadgeText({ text: badge.text }),
    chrome.action.setBadgeBackgroundColor({ color: badge.color }),
    chrome.action.setTitle({ title: badge.title }),
  ]);
}
