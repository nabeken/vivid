# Release QA checklist

Run this by hand before every release. The automated tests (`npm run check`) cover the matcher, the PAC generator, validation, and injection. This checklist covers what only a real browser can show: that Chrome actually routes traffic the way vivid says it does.

**How to use it:** copy everything from [Record](#record) to the end into the release issue (or a file next to the release notes). Tick each item, and write down anything unexpected, even if it passed. An item marked **(blocking)** that fails stops the release. Other failures need a decision recorded in the issue.

Allow about 45 minutes.

---

## Before you start

### Test environment

Use a **separate Chrome profile**, so that the test cannot change the proxy settings of the profile you browse with, and other extensions do not interfere:

```sh
# macOS. A fresh, throwaway profile:
open -na "Google Chrome" --args --user-data-dir="$HOME/tmp/vivid-qa" --no-first-run
```

You need:

| Name in this document | What it is |
|---|---|
| **Proxy A** | A reachable SOCKS5 proxy (e.g. on your tailnet). |
| **Proxy B** | A second reachable proxy, ideally HTTP, with a **different public IP** from Proxy A. |
| **Dead** | A proxy address that refuses connections: `socks5`, host `127.0.0.1`, port `9`. A request routed to Dead fails, which proves which rule it took. |
| **IP page** | Any web page that shows your public IP address. It tells you whether a request went direct, via Proxy A, or via Proxy B. Write the three IPs down first. |
| **LAN server** | A small local web server reachable by LAN IP, e.g. `python3 -m http.server 8000` on this machine, opened as `http://<LAN IP>:8000/`. |

Optional: an IPv6 proxy or IPv6-only site (section K), and a second proxy-control extension (item F-1).

### Preflight (blocking)

- [ ] **P-1** The release commit is on `main`, `git status` is clean, and `version` is bumped to the same value in `manifest.json` and `package.json`.
- [ ] **P-2** `mise install && npm ci && npm run check` passes on the release commit.
- [ ] **P-3** Review what changed since the last release: `git diff <last-release-tag> -- manifest.json package.json package-lock.json test/snapshots/`.
  - Permissions are still only `proxy`, `storage`, `activeTab`. No host permissions, no new keys you cannot explain.
  - Any new or upgraded dev dependency is intended.
  - Every change to a snapshot under `test/snapshots/` is intended and understood.
- [ ] **P-4** Build from the release commit (`npm run build`) and load `dist/` with **Load unpacked** in `chrome://extensions` (Developer mode on) in the test profile. No errors are shown on the extension's card.

---

## Record

```
Release version:
Commit:
Chrome version (chrome://version):     (must be 150 or later; also test the current stable)
OS:
Tester:
Date:
Proxy A IP / Proxy B IP / direct IP:
```

## A. First run

- [ ] **A-1** Right after loading: the badge reads `SYS` (blue). The popup lists Direct, System (selected), and no problems.
- [ ] **A-2** "Edit profiles…" in the popup opens the options page in a tab.
- [ ] **A-3** Light and dark mode (switch the OS appearance): popup and options page are readable in both.

## B. Proxy profiles and fixed modes

- [ ] **B-1** Create profile "Proxy A" (SOCKS5, its host and port). Activate it in the popup. The badge shows `Pro` (green). The IP page shows **Proxy A's IP**. **(blocking)**
- [ ] **B-2** Activate Direct. The badge shows `DIR` (gray). The IP page shows your **direct IP**. **(blocking)**
- [ ] **B-3** Activate System. The badge shows `SYS`. Traffic follows the OS proxy settings.
- [ ] **B-4** Validation: try to save a profile with each of these; each is refused with a message next to the field, and nothing is saved. **(blocking)**
  - host `x:1; DIRECT`
  - host `proxy example` (space)
  - port `0`, port `70000`, port `abc`
  - empty name
- [ ] **B-5** Bypass: give Proxy A the bypass list `<local>` and the IP page's host name. Reload the IP page: it shows the **direct IP**. Remove the entry: Proxy A's IP again.
- [ ] **B-6** Edit the active profile (change Proxy A's port to a wrong one) and save. Without re-activating anything, the next page load fails. Change it back: pages load again.

## C. Fail closed (all blocking)

- [ ] **C-1** Create profile "Dead" (`socks5`, `127.0.0.1`, `9`) and activate it. Every page **fails to load** (e.g. `ERR_PROXY_CONNECTION_FAILED`). Nothing loads directly. **(blocking)**
- [ ] **C-2** While Dead is active: the badge turns red with `!`. Its tooltip names the problem. The popup lists recent proxy errors with times. **(blocking)**
- [ ] **C-3** "Clear" in the popup removes the errors and the badge returns to normal until the next failure.
- [ ] **C-4** Activating another profile clears the old errors.

## D. Failover and fail open

- [ ] **D-1** Create a profile with servers Dead, then Proxy A (in that order). Activate it. Pages load and the IP page shows **Proxy A's IP**. **(blocking)**
- [ ] **D-2** Reorder to Proxy B, Proxy A (move-up/down buttons). The IP page shows **Proxy B's IP**.
- [ ] **D-3** A profile with only Dead and **fail open off**: pages fail (as in C-1). **(blocking)**
- [ ] **D-4** Same profile with **fail open on**: the editor and the profile list show a warning. Pages load **directly** (direct IP).
- [ ] **D-5** Adding a bypass entry to a profile with two servers or fail open is refused, with a message that points to switch profiles.

## E. Switch profiles

Create a switch profile "Auto" with these rules, top to bottom, and Otherwise = Direct:

1. IP range `<LAN subnet, e.g. 192.168.1.0/24>` → Dead
2. Local → Direct
3. Host `*.<IP page's domain>` → Proxy A (e.g. `*.example.net` for `ip.example.net`)

Rule 1 must stay above rule 2: the LAN IP is a private address, so "Local" matches it too.

- [ ] **E-1** Activate Auto. The IP page shows **Proxy A's IP**. Another site loads directly. **(blocking)**
- [ ] **E-2** `*.<domain>` also matches the bare domain: if the IP page answers on the bare domain, it also shows Proxy A's IP.
- [ ] **E-3** `http://<LAN IP>:8000/` **fails** (rule 1 sends it to Dead). This proves the IP range matched. **(blocking)**
- [ ] **E-4** No DNS: open the LAN server by a **host name** that resolves into the same subnet (e.g. `http://<machine>.local:8000/`). It loads, because IP ranges never apply to names. Record if not possible.
- [ ] **E-5** First match wins: move rule 2 (Local → Direct) above rule 1 and save. The LAN IP now loads. Move it back: it fails again.
- [ ] **E-6** Local: turn rule 1 off, set Otherwise to Dead, and save. The LAN IP loads (rule 2) while a public site fails (Otherwise). Restore rule 1 and Otherwise = Direct.
- [ ] **E-7** Invalid rules are refused with a message on the rule: host pattern `a b`, `a/b`; IP range `10.0.0.0`, `10.0.0.0/33`, `[::1]/128`.

Do not use `localhost` to test rules: Chrome may connect to it directly whatever the PAC script says.

## F. Popup: this tab

- [ ] **F-1** With Auto active, on the IP page: the popup shows `<host> → Proxy A (rule 3: *.<domain>)`, and that matches what the IP page shows. **(blocking)**
- [ ] **F-2** On a site no rule matches: `→ Direct (no rule matched)`.
- [ ] **F-3** "Add rule" on that site with target Proxy B: the rule appears at the **top** of Auto in the options page, the popup now shows `(rule 1: …)`, and the IP page (if that is the site) shows **Proxy B's IP** without reloading the extension.
- [ ] **F-4** Edit the pattern in the popup to something invalid (`a b`) and add: an error is shown and nothing is added.
- [ ] **F-5** On `chrome://extensions` or a new tab page, the "This tab" section is not shown.

## G. Deleting

- [ ] **G-1** The active profile's Delete button is disabled, and its tooltip explains why.
- [ ] **G-2** Proxy A's Delete button is disabled while Auto uses it; the tooltip names Auto.
- [ ] **G-3** Delete an unused profile: it disappears after confirmation, and the active profile keeps working.

## H. Control and persistence

- [ ] **H-1** Install a second extension that controls the proxy (any proxy switcher) and activate one of its proxies. vivid's badge turns red, and the popup says another extension controls the proxy settings. Disable the other extension: vivid's profile is in effect again (check the IP page). **(blocking)**
- [ ] **H-2** Quit Chrome completely and restart the test profile. The active profile is still in effect (IP page) and the badge is correct. **(blocking)**
- [ ] **H-3** Stop the service worker (`chrome://serviceworker-internals`, or wait several minutes idle). Routing keeps working, and the popup still opens and switches profiles.
- [ ] **H-4** Reload the extension on `chrome://extensions`. Profiles are kept and the active profile is reapplied.
- [ ] **H-5** Optional: with an administrator policy that fixes proxy settings, the popup says the settings are fixed by policy, and vivid does not override them.

## I. Generated settings and backup

- [ ] **I-1** Options → Generated settings, choose Auto: a PAC script is shown. Its `var RULES` line lists your enabled rules in order, without disabled ones, and the summary says `mandatory: true`. **(blocking)**
- [ ] **I-2** Choose the single-server Proxy A profile: a `fixed_servers` JSON value with its host, port, and bypass list.
- [ ] **I-3** Export: a file `vivid-settings-<date>.json` is downloaded. It contains all profiles and nothing else (no secrets, no history).
- [ ] **I-4** Import the same file: a confirmation names the profile that will become active. Accept: nothing changes.
- [ ] **I-5** Import a broken file (delete a brace) and a file with a bad host (`x:1; DIRECT`): each is refused with an error, and the settings are unchanged. **(blocking)**
- [ ] **I-6** Import a valid file with a different active profile, and **cancel** the confirmation: nothing changes. Import again and accept: the new profiles appear and routing follows the new active profile.

## J. Incognito (record only)

Incognito handling is an open question in the design. Do not fail the release on it, but record what happens, since users may rely on it.

- [ ] **J-1** With Auto active, open an incognito window (allow the extension in incognito first if asked) and load the IP page. Record which IP it shows.

## K. IPv6 (optional, if available)

- [ ] **K-1** A proxy profile whose host is an IPv6 address (`[fd7a:…]`) works, single-server and with failover.
- [ ] **K-2** An IP range rule `fd7a:115c:a1e0::/48` (or your range) → Dead makes `http://[<address in range>]/` fail.

---

## Sign-off

```
Blocking items passed:   yes / no
Non-blocking failures and decisions:
Notes (anything unexpected, even if it passed):
Approved for release by:
```
