// Options page (docs/design.md section 12): edit proxy profiles.
// Saves go through updateState, which validates before writing. The service
// worker sees the change through chrome.storage.onChanged and reapplies.

import { byId, el } from "../dom.ts";
import type { ProxyProfile, State } from "../model/types.ts";
import { validateProxyProfile, type ValidationError } from "../model/validate.ts";
import { loadState, updateState } from "../storage.ts";

const form = byId<HTMLFormElement>("form");
const FIELDS = ["name", "scheme", "host", "port", "bypass"] as const;
type Field = (typeof FIELDS)[number];

/** The profile being edited, or null when adding a new one. */
let editing: ProxyProfile | null = null;

function input(name: Field): HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement {
  const node = form.elements.namedItem(name);
  if (!(node instanceof HTMLInputElement || node instanceof HTMLSelectElement || node instanceof HTMLTextAreaElement)) {
    throw new Error(`missing field ${name}`);
  }
  return node;
}

function showProblems(id: string, messages: string[]): void {
  const list = byId(id);
  list.replaceChildren(...messages.map((m) => el("li", {}, m)));
  list.hidden = messages.length === 0;
}

// ---------------------------------------------------------------- list

async function refresh(): Promise<void> {
  const loaded = await loadState();
  if (!loaded.ok) {
    showProblems("problems", loaded.errors.map((e) => `Saved settings are invalid: ${e.path}: ${e.message}`));
    return;
  }
  showProblems("problems", []);
  renderList(loaded.value);
}

function renderList(state: State): void {
  const proxies = state.profiles.filter((p) => p.kind === "proxy");
  byId("empty").hidden = proxies.length > 0;
  byId("profiles").hidden = proxies.length === 0;
  byId("profiles").querySelector("tbody")?.replaceChildren(
    ...proxies.map((p) => {
      const active = p.id === state.activeProfileId;
      const edit = el("button", { type: "button" }, "Edit");
      edit.addEventListener("click", () => openEditor(p));
      const del = el("button", { type: "button" }, "Delete");
      if (active) {
        del.disabled = true;
        del.title = "Switch to another profile before deleting this one.";
      }
      del.addEventListener("click", () => void remove(p));
      return el(
        "tr",
        {},
        el("td", {}, p.name, ...(active ? [el("span", { class: "badge" }, "active")] : [])),
        el("td", {}, el("code", {}, p.servers.map((s) => `${s.scheme}://${s.host}:${s.port}`).join(", "))),
        el("td", {}, el("code", {}, p.bypass.join(" "))),
        el("td", { class: "actions" }, edit, " ", del),
      );
    }),
  );
}

async function remove(p: ProxyProfile): Promise<void> {
  if (!confirm(`Delete "${p.name}"?`)) return;
  // Deleting the active profile would leave nothing to apply. Refuse rather
  // than silently switching to DIRECT. (If it became active meanwhile,
  // validateState rejects the result because activeProfileId dangles.)
  const result = await updateState((s) => ({ ...s, profiles: s.profiles.filter((x) => x.id !== p.id) }));
  if (!result.ok) {
    const dangling = result.errors.some((e) => e.path === "activeProfileId");
    showProblems(
      "problems",
      dangling
        ? [`"${p.name}" is active. Switch to another profile before deleting it.`]
        : result.errors.map((e) => `${e.path}: ${e.message}`),
    );
  }
  if (editing?.id === p.id) closeEditor();
  await refresh();
}

// ---------------------------------------------------------------- editor

function openEditor(p: ProxyProfile | null): void {
  editing = p;
  byId("editor-title").textContent = p === null ? "Add proxy profile" : `Edit "${p.name}"`;
  const server = p?.servers[0];
  input("name").value = p?.name ?? "";
  input("scheme").value = server?.scheme ?? "socks5";
  input("host").value = server?.host ?? "";
  input("port").value = server === undefined ? "" : String(server.port);
  input("bypass").value = p?.bypass.join("\n") ?? "";
  markInvalid([]);
  showProblems("form-errors", []);
  byId("editor").hidden = false;
  input("name").focus();
}

function closeEditor(): void {
  editing = null;
  byId("editor").hidden = true;
}

/** Reads the form into a candidate profile. Validation happens afterwards. */
function readForm(): unknown {
  const port = input("port").value.trim();
  const edited = {
    scheme: input("scheme").value,
    host: input("host").value.trim(),
    port: /^\d{1,5}$/.test(port) ? Number(port) : NaN,
  };
  return {
    kind: "proxy",
    id: editing?.id ?? crypto.randomUUID(),
    name: input("name").value,
    // Failover servers and failOpen are not editable until Phase 2; keep any that exist.
    servers: [edited, ...(editing?.servers.slice(1) ?? [])],
    failOpen: editing?.failOpen ?? false,
    bypass: input("bypass")
      .value.split("\n")
      .map((l) => l.trim())
      .filter((l) => l !== ""),
  };
}

function fieldFor(path: string): Field | null {
  if (path === "name") return "name";
  if (path.startsWith("servers[0].")) {
    const f = path.slice("servers[0].".length);
    if (f === "scheme" || f === "host" || f === "port") return f;
  }
  if (path.startsWith("bypass")) return "bypass";
  return null;
}

function markInvalid(errors: ValidationError[]): void {
  const bad = new Set(errors.map((e) => fieldFor(e.path)));
  for (const f of FIELDS) input(f).setAttribute("aria-invalid", String(bad.has(f)));
}

function describe(e: ValidationError): string {
  const field = fieldFor(e.path);
  if (field === "bypass") {
    const line = /^bypass\[(\d+)\]$/.exec(e.path)?.[1];
    return `Bypass list${line === undefined ? "" : ` line ${Number(line) + 1}`}: ${e.message}`;
  }
  const label = field === null ? e.path : field[0]!.toUpperCase() + field.slice(1);
  return `${label}: ${e.message}`;
}

async function save(): Promise<void> {
  const checked = validateProxyProfile(readForm());
  if (!checked.ok) {
    markInvalid(checked.errors);
    showProblems("form-errors", checked.errors.map(describe));
    return;
  }
  const profile = checked.value;
  const result = await updateState((s) => {
    const i = s.profiles.findIndex((p) => p.id === profile.id);
    const profiles = [...s.profiles];
    if (i < 0) profiles.push(profile);
    else profiles[i] = profile;
    return { ...s, profiles };
  });
  if (!result.ok) {
    markInvalid([]);
    showProblems("form-errors", result.errors.map((e) => `${e.path}: ${e.message}`));
    return;
  }
  closeEditor();
  await refresh();
}

form.addEventListener("submit", (ev) => {
  ev.preventDefault();
  void save();
});
byId("cancel").addEventListener("click", closeEditor);
byId("add").addEventListener("click", () => openEditor(null));
chrome.storage.onChanged.addListener((_c, area) => {
  if (area === "local") void refresh();
});
void refresh();
