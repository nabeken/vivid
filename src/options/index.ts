// Options page (docs/design.md section 12): edit proxy and switch profiles.
//
// The editor works on a draft (plain strings, as typed). Saving turns the
// draft into a candidate profile and passes it through updateState, which
// validates the whole state before writing. The service worker sees the
// change through chrome.storage.onChanged and reapplies.

import { byId, el } from "../dom.ts";
import { exportFileName, exportJson, parseImport } from "../model/backup.ts";
import { decodeTarget, encodeTarget, targetName, usersOf } from "../model/describe.ts";
import type { ProxyProfile, Scheme, State, StoredProfile, SwitchProfile } from "../model/types.ts";
import { LIMITS, type ValidationError } from "../model/validate.ts";
import { preview } from "../preview.ts";
import { loadState, replaceState, updateState } from "../storage.ts";

// ---------------------------------------------------------------- drafts

type ServerDraft = { scheme: Scheme; host: string; port: string };
type ProxyDraft = { kind: "proxy"; id: string; isNew: boolean; name: string; servers: ServerDraft[]; failOpen: boolean; bypass: string };

type RuleDraft = { enabled: boolean; t: "host" | "cidr" | "local"; p: string; target: string };
type SwitchDraft = { kind: "switch"; id: string; isNew: boolean; name: string; rules: RuleDraft[]; defaultTarget: string };

type Draft = ProxyDraft | SwitchDraft;

/** The open editor's draft, or null. Survives re-renders of the lists. */
let draft: Draft | null = null;
/** Latest saved state, for target menus and reference checks. */
let current: State | null = null;

function proxyDraft(p: ProxyProfile | null): ProxyDraft {
  return {
    kind: "proxy",
    id: p?.id ?? crypto.randomUUID(),
    isNew: p === null,
    name: p?.name ?? "",
    servers: p?.servers.map((s) => ({ scheme: s.scheme, host: s.host, port: String(s.port) })) ?? [{ scheme: "socks5", host: "", port: "" }],
    failOpen: p?.failOpen ?? false,
    bypass: p?.bypass.join("\n") ?? "",
  };
}

function switchDraft(p: SwitchProfile | null): SwitchDraft {
  return {
    kind: "switch",
    id: p?.id ?? crypto.randomUUID(),
    isNew: p === null,
    name: p?.name ?? "",
    rules:
      p?.rules.map((r) => ({ enabled: r.enabled, t: r.condition.t, p: r.condition.t === "local" ? "" : r.condition.p, target: encodeTarget(r.target) })) ??
      [{ enabled: true, t: "local", p: "", target: "direct" }],
    defaultTarget: p === null ? firstProxyTarget() : encodeTarget(p.defaultTarget),
  };
}

function firstProxyTarget(): string {
  const proxy = current?.profiles.find((p) => p.kind === "proxy");
  return proxy === undefined ? "direct" : encodeTarget({ proxyId: proxy.id });
}

/** Draft -> candidate profile. Validation happens afterwards, on the whole state. */
function toCandidate(d: Draft): unknown {
  if (d.kind === "proxy") {
    return {
      kind: "proxy",
      id: d.id,
      name: d.name,
      servers: d.servers.map((s) => ({
        scheme: s.scheme,
        host: s.host.trim(),
        port: /^\d{1,5}$/.test(s.port.trim()) ? Number(s.port.trim()) : NaN,
      })),
      failOpen: d.failOpen,
      bypass: d.bypass
        .split("\n")
        .map((l) => l.trim())
        .filter((l) => l !== ""),
    };
  }
  return {
    kind: "switch",
    id: d.id,
    name: d.name,
    rules: d.rules.map((r) => ({
      enabled: r.enabled,
      condition: r.t === "local" ? { t: "local" } : { t: r.t, p: r.p },
      target: decodeTarget(r.target),
    })),
    defaultTarget: decodeTarget(d.defaultTarget),
  };
}

// ---------------------------------------------------------------- problems

function showProblems(list: HTMLElement, messages: string[]): void {
  list.replaceChildren(...messages.map((m) => el("li", {}, m)));
  list.hidden = messages.length === 0;
}

const LABELS: Record<string, string> = {
  name: "Name",
  servers: "Server",
  scheme: "scheme",
  host: "host",
  port: "port",
  failOpen: "Fail open",
  bypass: "Bypass line",
  rules: "Rule",
  condition: "",
  t: "condition type",
  p: "pattern",
  target: "target",
  enabled: "enabled",
  defaultTarget: "Otherwise",
};

/** "rules[2].condition.p" -> "Rule 3, pattern"; "bypass" -> "Bypass list". */
function describePath(path: string): string {
  if (path === "") return "Profile";
  if (path === "bypass") return "Bypass list";
  const words = path.split(".").map((segment) => {
    const m = /^(\w+)(?:\[(\d+)\])?$/.exec(segment);
    if (m === null) return segment;
    const [, key = "", index] = m;
    const label = LABELS[key] ?? key;
    return index === undefined ? label : `${label} ${Number(index) + 1}`;
  });
  return words.filter((w) => w !== "").join(", ");
}

// ---------------------------------------------------------------- lists

async function refresh(): Promise<void> {
  const loaded = await loadState();
  const problems = byId("problems");
  if (!loaded.ok) {
    showProblems(problems, loaded.errors.map((e) => `Saved settings are invalid: ${e.path}: ${e.message}`));
    return;
  }
  showProblems(problems, []);
  current = loaded.value;
  renderLists(loaded.value);
  renderPreview(loaded.value);
}

function actionButtons(state: State, p: StoredProfile): HTMLElement {
  const edit = el("button", { type: "button" }, "Edit");
  edit.addEventListener("click", () => openEditor(p.kind === "proxy" ? proxyDraft(p) : switchDraft(p)));
  const del = el("button", { type: "button" }, "Delete");
  const users = usersOf(p.id, state.profiles);
  if (p.id === state.activeProfileId) {
    del.disabled = true;
    del.title = "Switch to another profile before deleting this one.";
  } else if (users.length > 0) {
    del.disabled = true;
    del.title = `Used by ${users.map((u) => u.name).join(", ")}.`;
  }
  del.addEventListener("click", () => void remove(p));
  return el("td", { class: "actions" }, edit, " ", del);
}

function nameCell(state: State, p: StoredProfile): HTMLElement {
  return el("td", {}, p.name, ...(p.id === state.activeProfileId ? [el("span", { class: "badge" }, "active")] : []));
}

function renderLists(state: State): void {
  const proxies = state.profiles.filter((p) => p.kind === "proxy");
  byId("proxy-empty").hidden = proxies.length > 0;
  byId("proxy-list").hidden = proxies.length === 0;
  byId("proxy-list").querySelector("tbody")?.replaceChildren(
    ...proxies.map((p) =>
      el(
        "tr",
        {},
        nameCell(state, p),
        el(
          "td",
          {},
          el("code", {}, p.servers.map((s) => `${s.scheme}://${s.host}:${s.port}`).join(", ")),
          ...(p.failOpen ? [el("div", { class: "warning" }, "Falls back to a direct connection")] : []),
        ),
        el("td", {}, el("code", {}, p.bypass.join(" "))),
        actionButtons(state, p),
      ),
    ),
  );

  const switches = state.profiles.filter((p) => p.kind === "switch");
  byId("switch-empty").hidden = switches.length > 0;
  byId("switch-list").hidden = switches.length === 0;
  byId("switch-list").querySelector("tbody")?.replaceChildren(
    ...switches.map((p) => {
      const enabled = p.rules.filter((r) => r.enabled).length;
      const count = enabled === p.rules.length ? String(enabled) : `${enabled} (${p.rules.length - enabled} off)`;
      return el("tr", {}, nameCell(state, p), el("td", {}, count), el("td", {}, targetName(p.defaultTarget, state.profiles)), actionButtons(state, p));
    }),
  );
}

async function remove(p: StoredProfile): Promise<void> {
  if (!confirm(`Delete "${p.name}"?`)) return;
  // Refuse to delete the active profile rather than silently switching to
  // DIRECT. validateState also rejects a dangling activeProfileId or switch
  // target, in case the state changed since the list was drawn.
  const result = await updateState((s) => ({ ...s, profiles: s.profiles.filter((x) => x.id !== p.id) }));
  if (!result.ok) {
    const messages = result.errors.map((e) => {
      if (e.path === "activeProfileId") return `"${p.name}" is active. Switch to another profile before deleting it.`;
      if (/target|defaultTarget/i.test(e.path)) return `"${p.name}" is used by a switch profile. Change that profile first.`;
      return `${e.path}: ${e.message}`;
    });
    showProblems(byId("problems"), [...new Set(messages)]);
  }
  if (draft?.id === p.id) closeEditor();
  await refresh();
}

// ---------------------------------------------------------------- editor

const editor = byId("editor");

function openEditor(d: Draft): void {
  draft = d;
  renderEditor();
  editor.hidden = false;
  editor.scrollIntoView({ block: "nearest" });
  editor.querySelector<HTMLInputElement>("input[name=name]")?.focus();
}

function closeEditor(): void {
  draft = null;
  editor.hidden = true;
  editor.replaceChildren();
}

/** An input bound to a draft field; `path` ties it to validation errors. */
function textInput(value: string, path: string, onInput: (v: string) => void, attrs: Record<string, string> = {}): HTMLInputElement {
  const input = el("input", { autocomplete: "off", spellcheck: "false", "data-path": path, ...attrs });
  input.value = value;
  input.addEventListener("input", () => onInput(input.value));
  return input;
}

function select(options: [string, string][], value: string, path: string, onChange: (v: string) => void): HTMLSelectElement {
  const s = el("select", { "data-path": path }, ...options.map(([v, label]) => el("option", { value: v }, label)));
  s.value = value;
  s.addEventListener("change", () => onChange(s.value));
  return s;
}

function iconButton(label: string, title: string, onClick: () => void, disabled = false): HTMLButtonElement {
  const b = el("button", { type: "button", class: "icon", title, "aria-label": title }, label);
  b.disabled = disabled;
  b.addEventListener("click", onClick);
  return b;
}

function move<T>(xs: T[], i: number, by: number): void {
  const j = i + by;
  if (j < 0 || j >= xs.length) return;
  [xs[i], xs[j]] = [xs[j] as T, xs[i] as T];
}

function renderEditor(errors: ValidationError[] = []): void {
  if (draft === null) return;
  const d = draft;
  const title = `${d.isNew ? "Add" : "Edit"} ${d.kind} profile`;
  const errorList = el("ul", { class: "problems", hidden: "" });
  const form = el(
    "form",
    { novalidate: "" },
    el("label", { class: "field" }, "Name", textInput(d.name, "name", (v) => (d.name = v), { name: "name", maxlength: String(LIMITS.nameLength) })),
    ...(d.kind === "proxy" ? proxyFields(d) : switchFields(d)),
    errorList,
    el("div", { class: "actions" }, el("button", { type: "submit" }, "Save"), iconButton("Cancel", "Cancel", closeEditor)),
  );
  form.addEventListener("submit", (ev) => {
    ev.preventDefault();
    void save();
  });
  editor.replaceChildren(el("h2", {}, title), form);

  for (const node of form.querySelectorAll<HTMLElement>("[data-path]")) {
    const path = node.dataset.path ?? "";
    node.setAttribute("aria-invalid", String(errors.some((e) => e.path === path || e.path.startsWith(`${path}[`))));
  }
  showProblems(errorList, errors.map((e) => `${describePath(e.path)}: ${e.message}`));
}

function proxyFields(d: ProxyDraft): HTMLElement[] {
  const rows = d.servers.map((s, i) =>
    el(
      "tr",
      {},
      el("td", { class: "num" }, String(i + 1)),
      el(
        "td",
        {},
        select(
          [
            ["socks5", "SOCKS5"],
            ["http", "HTTP"],
            ["https", "HTTPS"],
          ],
          s.scheme,
          `servers[${i}].scheme`,
          (v) => (s.scheme = v as Scheme),
        ),
      ),
      el("td", {}, textInput(s.host, `servers[${i}].host`, (v) => (s.host = v), { class: "host", placeholder: "100.64.0.10", "aria-label": "Host" })),
      el("td", {}, textInput(s.port, `servers[${i}].port`, (v) => (s.port = v), { class: "port", inputmode: "numeric", placeholder: "1080", "aria-label": "Port" })),
      el(
        "td",
        { class: "actions" },
        iconButton("↑", "Move up", () => (move(d.servers, i, -1), renderEditor()), i === 0),
        iconButton("↓", "Move down", () => (move(d.servers, i, 1), renderEditor()), i === d.servers.length - 1),
        iconButton("✕", "Remove server", () => (d.servers.splice(i, 1), renderEditor()), d.servers.length === 1),
      ),
    ),
  );
  const add = iconButton("Add server", "Add server", () => {
    d.servers.push({ scheme: d.servers.at(-1)?.scheme ?? "socks5", host: "", port: "" });
    renderEditor();
  }, d.servers.length >= LIMITS.servers);

  const failOpen = el("input", { type: "checkbox", "data-path": "failOpen" });
  failOpen.checked = d.failOpen;
  failOpen.addEventListener("change", () => {
    d.failOpen = failOpen.checked;
    renderEditor();
  });

  const bypass = el("textarea", { rows: "4", spellcheck: "false", "data-path": "bypass", placeholder: "<local>\n*.example.com\n10.0.0.0/8" });
  bypass.value = d.bypass;
  bypass.addEventListener("input", () => (d.bypass = bypass.value));
  const pac = d.servers.length > 1 || d.failOpen;

  return [
    el(
      "div",
      {},
      el("h3", {}, "Servers"),
      el("p", { class: "hint" }, "Tried in order. If one cannot be reached, Chrome tries the next."),
      el("table", { class: "rows" }, el("tbody", {}, ...rows)),
      add,
    ),
    el(
      "div",
      {},
      el("label", { class: "check" }, failOpen, "Fail open: connect directly when no server can be reached"),
      ...(d.failOpen ? [el("p", { class: "warning" }, "Traffic will leave without the proxy whenever the servers are down.")] : []),
    ),
    el(
      "label",
      { class: "field" },
      "Bypass list (one per line)",
      bypass,
      el(
        "p",
        { class: "hint" },
        pac
          ? "Not available with several servers or fail open. Use a switch profile to send some sites directly."
          : "Hosts that connect directly, in Chrome's bypass syntax.",
      ),
    ),
  ];
}

function targetOptions(): [string, string][] {
  const proxies = current?.profiles.filter((p) => p.kind === "proxy") ?? [];
  return [["direct", "Direct"], ...proxies.map((p): [string, string] => [encodeTarget({ proxyId: p.id }), p.name])];
}

function switchFields(d: SwitchDraft): HTMLElement[] {
  const targets = targetOptions();
  const rows = d.rules.map((r, i) => {
    const enabled = el("input", { type: "checkbox", "data-path": `rules[${i}].enabled`, title: "Enabled", "aria-label": "Enabled" });
    enabled.checked = r.enabled;
    enabled.addEventListener("change", () => {
      r.enabled = enabled.checked;
      renderEditor();
    });
    const pattern =
      r.t === "local"
        ? el("span", { class: "hint" }, "plain names, localhost, private IPs")
        : textInput(r.p, `rules[${i}].condition.p`, (v) => (r.p = v), {
            class: "pattern",
            placeholder: r.t === "host" ? "*.example.com" : "10.0.0.0/8",
            "aria-label": "Pattern",
          });
    return el(
      "tr",
      r.enabled ? {} : { class: "disabled" },
      el("td", { class: "num" }, String(i + 1)),
      el("td", {}, enabled),
      el(
        "td",
        {},
        select(
          [
            ["host", "Host"],
            ["cidr", "IP range"],
            ["local", "Local"],
          ],
          r.t,
          `rules[${i}].condition.t`,
          (v) => {
            r.t = v as RuleDraft["t"];
            renderEditor();
          },
        ),
      ),
      el("td", {}, pattern),
      el("td", {}, "→ ", select(targets, r.target, `rules[${i}].target`, (v) => (r.target = v))),
      el(
        "td",
        { class: "actions" },
        iconButton("↑", "Move up", () => (move(d.rules, i, -1), renderEditor()), i === 0),
        iconButton("↓", "Move down", () => (move(d.rules, i, 1), renderEditor()), i === d.rules.length - 1),
        iconButton("✕", "Remove rule", () => (d.rules.splice(i, 1), renderEditor())),
      ),
    );
  });
  const add = iconButton("Add rule", "Add rule", () => {
    d.rules.push({ enabled: true, t: "host", p: "", target: d.rules.at(-1)?.target ?? "direct" });
    renderEditor();
  }, d.rules.length >= LIMITS.rules);

  return [
    el(
      "div",
      {},
      el("h3", {}, "Rules"),
      el("p", { class: "hint" }, '"*.example.com" also matches example.com. IP ranges apply only when the address is typed as an IP.'),
      el("table", { class: "rows" }, el("tbody", {}, ...rows)),
      add,
    ),
    el("label", { class: "field" }, "Otherwise", select(targets, d.defaultTarget, "defaultTarget", (v) => (d.defaultTarget = v))),
  ];
}

async function save(): Promise<void> {
  if (draft === null) return;
  const d = draft;
  const candidate = toCandidate(d) as StoredProfile;
  let index = -1;
  const result = await updateState((s) => {
    const profiles = [...s.profiles];
    index = profiles.findIndex((p) => p.id === d.id);
    if (index < 0) {
      index = profiles.length;
      profiles.push(candidate);
    } else {
      profiles[index] = candidate;
    }
    return { ...s, profiles };
  });
  if (!result.ok) {
    // Errors about this profile come back as "profiles[i]....": make them relative.
    const prefix = `profiles[${index}].`;
    renderEditor(result.errors.map((e) => (e.path.startsWith(prefix) ? { ...e, path: e.path.slice(prefix.length) } : e)));
    return;
  }
  closeEditor();
  await refresh();
}

// ---------------------------------------------------------------- generated settings

const previewSelect = byId<HTMLSelectElement>("preview-profile");

function renderPreview(state: State): void {
  const selected = previewSelect.value || state.activeProfileId;
  const options: [string, string][] = [
    ["direct", "Direct"],
    ["system", "System"],
    ...state.profiles.map((p): [string, string] => [p.id, p.name]),
  ];
  previewSelect.replaceChildren(
    ...options.map(([id, name]) => el("option", { value: id }, id === state.activeProfileId ? `${name} (active)` : name)),
  );
  previewSelect.value = options.some(([id]) => id === selected) ? selected : state.activeProfileId;

  const result = preview(state, previewSelect.value);
  const summary = byId("preview-summary");
  const output = byId("preview-output");
  if (result.ok) {
    summary.textContent = result.summary;
    output.textContent = result.text;
    showProblems(byId("preview-error"), []);
  } else {
    summary.textContent = "";
    output.textContent = "";
    showProblems(byId("preview-error"), [result.error]);
  }
}

previewSelect.addEventListener("change", () => {
  if (current !== null) renderPreview(current);
});

// ---------------------------------------------------------------- backup

function backupMessage(text: string, errors: string[] = []): void {
  byId("backup-message").textContent = text;
  showProblems(byId("backup-errors"), errors);
}

async function exportSettings(): Promise<void> {
  const loaded = await loadState();
  if (!loaded.ok) {
    backupMessage("", ["Saved settings are invalid and cannot be exported."]);
    return;
  }
  const url = URL.createObjectURL(new Blob([exportJson(loaded.value)], { type: "application/json" }));
  const a = el("a", { href: url, download: exportFileName(new Date()) });
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
  backupMessage(`Exported ${loaded.value.profiles.length} profiles.`);
}

async function importSettings(file: File): Promise<void> {
  const parsed = parseImport(await file.text());
  if (!parsed.ok) {
    backupMessage(`Nothing was imported from ${file.name}.`, parsed.errors.map((e) => (e.path === "" ? e.message : `${e.path}: ${e.message}`)));
    return;
  }
  const next = parsed.value;
  const active = next.profiles.find((p) => p.id === next.activeProfileId)?.name ?? next.activeProfileId;
  const ok = confirm(
    `Replace all profiles with the ${next.profiles.length} profiles in ${file.name}?\n\nThe active profile will become "${active}", and traffic will be routed by it at once.`,
  );
  if (!ok) {
    backupMessage("Import cancelled.");
    return;
  }
  const result = await replaceState(next);
  if (!result.ok) {
    backupMessage("Nothing was imported.", result.errors.map((e) => `${e.path}: ${e.message}`));
    return;
  }
  closeEditor();
  backupMessage(`Imported ${result.value.profiles.length} profiles from ${file.name}.`);
}

const importFile = byId<HTMLInputElement>("import-file");
byId("export").addEventListener("click", () => void exportSettings());
byId("import").addEventListener("click", () => importFile.click());
importFile.addEventListener("change", () => {
  const file = importFile.files?.[0];
  importFile.value = ""; // allow importing the same file again
  if (file !== undefined) void importSettings(file);
});

// ---------------------------------------------------------------- wiring

byId("add-proxy").addEventListener("click", () => openEditor(proxyDraft(null)));
byId("add-switch").addEventListener("click", () => openEditor(switchDraft(null)));
chrome.storage.onChanged.addListener((_c, area) => {
  if (area === "local") void refresh();
});
void refresh();
