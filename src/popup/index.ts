// Popup (docs/design.md section 12): switch the active profile, show what is
// in effect, and for a switch profile show which rule the current tab matches.
// Profile switching goes through the service worker. "Add rule" writes the
// state through updateState, like the options page; the service worker then
// reapplies through chrome.storage.onChanged.

import { byId, el } from "../dom.ts";
import { decodeTarget, describeCondition, describeError, encodeTarget, targetName } from "../model/describe.ts";
import type { ProxyProfile, State, SwitchProfile } from "../model/types.ts";
import { compileRules, matchRule } from "../pac/core.gen.mjs";
import { planForSwitch } from "../pac/generate.ts";
import { activeProfileName, problems, type Request, type Response, type Status } from "../status.ts";
import { updateState } from "../storage.ts";

async function send(req: Request): Promise<Response> {
  return chrome.runtime.sendMessage<Request, Response>(req);
}

function describeProxy(p: ProxyProfile): string {
  return p.servers.map((s) => `${s.scheme}://${s.host}:${s.port}`).join(", ");
}

function profileEntries(state: State): { id: string; name: string; detail: string }[] {
  return [
    { id: "direct", name: "Direct", detail: "no proxy" },
    { id: "system", name: "System", detail: "OS settings" },
    ...state.profiles.map((p) => ({
      id: p.id,
      name: p.name,
      detail: p.kind === "proxy" ? describeProxy(p) : `${p.rules.filter((r) => r.enabled).length} rules`,
    })),
  ];
}

function render(status: Status, extraProblem?: string): void {
  const issues = problems(status);
  if (extraProblem !== undefined && !issues.some((i) => i.includes(extraProblem))) issues.unshift(extraProblem);
  const problemList = byId("problems");
  problemList.replaceChildren(...issues.map((i) => el("li", {}, i)));
  problemList.hidden = issues.length === 0;

  const state = status.state;
  byId("active").textContent = state === null ? "" : activeProfileName(state);

  const list = byId("profiles");
  if (state === null) {
    list.replaceChildren();
  } else {
    list.replaceChildren(
      ...profileEntries(state).map(({ id, name, detail }) => {
        const active = id === state.activeProfileId;
        const button = el(
          "button",
          { type: "button", "aria-pressed": String(active) },
          el("span", {}, name),
          el("span", { class: "detail" }, detail),
        );
        button.addEventListener("click", () => void run({ cmd: "activate", profileId: id }));
        return el("li", {}, button);
      }),
    );
  }

  void renderTab(state);

  const errors = status.recentErrors;
  byId("errors").hidden = errors.length === 0;
  byId("error-list").replaceChildren(
    ...errors
      .slice()
      .reverse()
      .map((e) =>
        el(
          "li",
          {},
          el("time", {}, new Date(e.at).toLocaleTimeString()),
          e.error + (e.details ? ` (${e.details})` : "") + (e.fatal ? "" : " [non-fatal]"),
        ),
      ),
  );
}

// ---------------------------------------------------------------- this tab

/** Host of the active tab, if it is a web page. Readable thanks to activeTab. */
async function currentHost(): Promise<string | null> {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (tab?.url === undefined) return null;
  try {
    const url = new URL(tab.url);
    return url.protocol === "http:" || url.protocol === "https:" ? url.hostname : null;
  } catch {
    return null;
  }
}

/** Which rule of the active switch profile the tab matches, using the same plan and matcher as the PAC script. */
async function renderTab(state: State | null): Promise<void> {
  const section = byId("tab");
  const active = state?.profiles.find((p) => p.id === state.activeProfileId);
  const host = state !== null && active?.kind === "switch" ? await currentHost() : null;
  if (state === null || active?.kind !== "switch" || host === null) {
    section.hidden = true;
    return;
  }
  const planned = planForSwitch(active, state.profiles);
  if (!planned.ok) {
    section.hidden = true;
    return;
  }
  const { plan } = planned;
  const i = matchRule(compileRules(plan.rules), `https://${host}/`, host);
  const ruleIndex = i < 0 ? -1 : (plan.ruleIndices[i] ?? -1);
  const rule = active.rules[ruleIndex];
  const target = rule === undefined ? active.defaultTarget : rule.target;

  byId("tab-match").replaceChildren(
    el("code", {}, host),
    " → ",
    el("strong", {}, targetName(target, state.profiles)),
    " ",
    el(
      "span",
      { class: "muted" },
      rule === undefined ? "(no rule matched)" : `(rule ${ruleIndex + 1}: ${describeCondition(rule.condition)})`,
    ),
  );

  const pattern = byId<HTMLInputElement>("add-pattern");
  pattern.value = host.startsWith("[") ? "" : host;
  pattern.placeholder = host.startsWith("[") ? "Use an IP range rule in Options" : "";
  const select = byId<HTMLSelectElement>("add-target");
  const proxies = state.profiles.filter((p) => p.kind === "proxy");
  select.replaceChildren(
    el("option", { value: "direct" }, "Direct"),
    ...proxies.map((p) => el("option", { value: encodeTarget({ proxyId: p.id }) }, p.name)),
  );
  // Suggest the opposite of what happens now.
  select.value = target === "direct" ? (select.options[1]?.value ?? "direct") : "direct";
  section.dataset.switchId = active.id;
  section.hidden = false;
}

/** Inserts a host rule at the top of the active switch profile, so that it takes effect at once. */
async function addRule(): Promise<void> {
  const switchId = byId("tab").dataset.switchId;
  const pattern = byId<HTMLInputElement>("add-pattern").value;
  const target = decodeTarget(byId<HTMLSelectElement>("add-target").value);
  const result = await updateState((s) => ({
    ...s,
    profiles: s.profiles.map((p): typeof p =>
      p.kind === "switch" && p.id === switchId
        ? ({ ...p, rules: [{ condition: { t: "host", p: pattern }, target, enabled: true }, ...p.rules] } satisfies SwitchProfile)
        : p,
    ),
  }));
  const errors = byId("add-errors");
  if (!result.ok) {
    errors.replaceChildren(...result.errors.map((e) => el("li", {}, describeError(e, /condition\.p$/.test(e.path) ? "Pattern" : e.path))));
    errors.hidden = false;
    return;
  }
  errors.hidden = true;
  await run({ cmd: "getStatus" });
}

// ---------------------------------------------------------------- wiring

async function run(req: Request): Promise<void> {
  try {
    const res = await send(req);
    render(res.status, res.ok ? undefined : res.error);
  } catch (e) {
    const list = byId("problems");
    list.replaceChildren(el("li", {}, `vivid's service worker did not respond: ${String(e)}`));
    list.hidden = false;
  }
}

byId("clear-errors").addEventListener("click", () => void run({ cmd: "clearErrors" }));
byId<HTMLFormElement>("add-rule").addEventListener("submit", (ev) => {
  ev.preventDefault();
  void addRule();
});
byId("open-options").addEventListener("click", () => void chrome.runtime.openOptionsPage());
void run({ cmd: "getStatus" });
