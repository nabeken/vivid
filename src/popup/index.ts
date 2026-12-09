// Popup (docs/design.md section 12): switch the active profile and show what
// is in effect. All changes go through the service worker.

import { byId, el } from "../dom.ts";
import type { ProxyProfile, State } from "../model/types.ts";
import { activeProfileName, problems, type Request, type Response, type Status } from "../status.ts";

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
      detail: p.kind === "proxy" ? describeProxy(p) : "auto switch",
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
byId("open-options").addEventListener("click", () => void chrome.runtime.openOptionsPage());
void run({ cmd: "getStatus" });
