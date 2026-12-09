// Settings export / import (docs/design.md section 12). Pure functions; the
// options page does the file handling. The file is the State itself, so an
// import goes through exactly the same validation as any save.

import type { State } from "./types.ts";
import { validateState, type Result } from "./validate.ts";

/** Imports larger than this are refused before parsing. */
export const MAX_IMPORT_BYTES = 1024 * 1024;

export function exportJson(state: State): string {
  return `${JSON.stringify(state, null, 2)}\n`;
}

/** "vivid-settings-2026-12-10.json", in local time. */
export function exportFileName(now: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `vivid-settings-${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}.json`;
}

export function parseImport(text: string): Result<State> {
  if (new TextEncoder().encode(text).length > MAX_IMPORT_BYTES) {
    return { ok: false, errors: [{ path: "", message: `file is larger than ${MAX_IMPORT_BYTES / 1024} KiB` }] };
  }
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return { ok: false, errors: [{ path: "", message: "file is not valid JSON" }] };
  }
  return validateState(data);
}
