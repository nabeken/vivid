// Settings export / import (docs/design.md section 12). Pure functions; the
// options page does the file handling. The file is the State itself, so an
// import goes through exactly the same validation as any save.

import type { State } from "./types.ts";
import { validateState, type Result } from "./validate.ts";

/**
 * chrome.storage.local.QUOTA_BYTES without the unlimitedStorage permission.
 * Chrome measures it as the JSON of every stored value plus every key's
 * length, so no saved state is larger than this.
 */
export const STORAGE_QUOTA_BYTES = 10 * 1024 * 1024;

/**
 * Imports larger than this are refused before parsing. The export is compact
 * JSON of the stored keys, which adds only braces, quotes, colons and commas
 * to what the quota counts, so every state that fits in storage can be
 * exported and imported again.
 */
export const MAX_IMPORT_BYTES = STORAGE_QUOTA_BYTES + 1024;

/** Compact JSON: pretty-printing could push a state that fits in storage past MAX_IMPORT_BYTES. */
export function exportJson(state: State): string {
  return `${JSON.stringify(state)}\n`;
}

/** "vivid-settings-2026-12-10.json", in local time. */
export function exportFileName(now: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `vivid-settings-${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}.json`;
}

export function parseImport(text: string): Result<State> {
  if (new TextEncoder().encode(text).length > MAX_IMPORT_BYTES) {
    return { ok: false, errors: [{ path: "", message: `file is larger than ${STORAGE_QUOTA_BYTES / (1024 * 1024)} MiB` }] };
  }
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return { ok: false, errors: [{ path: "", message: "file is not valid JSON" }] };
  }
  return validateState(data);
}
