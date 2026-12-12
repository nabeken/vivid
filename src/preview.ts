// What vivid hands to Chrome for a profile (docs/design.md section 12,
// "View the generated PAC script"). Computed by applyProfile itself, so the
// preview is exactly what activating the profile would apply.

import { applyProfile } from "./apply.ts";
import type { State } from "./model/types.ts";

export type Preview = { ok: true; summary: string; text: string } | { ok: false; error: string };

export function preview(state: State, profileId: string): Preview {
  const applied = applyProfile({ ...state, activeProfileId: profileId });
  if (!applied.ok) return applied;
  const { config } = applied;
  switch (config.mode) {
    case "pac_script":
      return {
        ok: true,
        summary: `PAC script (mode: pac_script, mandatory: ${String(config.pacScript?.mandatory ?? false)})`,
        text: config.pacScript?.data ?? "",
      };
    case "fixed_servers":
      return { ok: true, summary: "Fixed proxy server (mode: fixed_servers)", text: `${JSON.stringify(config, null, 2)}\n` };
    default:
      return { ok: true, summary: `mode: ${config.mode}`, text: `${JSON.stringify(config, null, 2)}\n` };
  }
}
