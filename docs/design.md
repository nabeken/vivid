# Design: vivid

**vivid** is a minimal proxy-switching Chrome extension. This document describes its design. It is informed by an analysis of [ZeroOmega](https://github.com/zero-peak/ZeroOmega) (a Manifest V3 fork of SwitchyOmega) and is intended to guide implementation.

---

## 1. Scope

- A self-contained proxy switcher that runs entirely in the browser. No background daemon or installer is required.
- Two capabilities:
  1. **Fixed modes**: direct / system / a single proxy
  2. **Automatic routing**: choose a proxy or DIRECT per request based on conditions such as the host (implemented via a generated PAC script)
- Upstream proxies are expected to live on an L3 overlay network such as Tailscale, where reachability itself acts as authorization. **Proxy authentication is out of scope.**
- The primary motivation is reducing supply-chain risk. **Being short enough to audit in full is a design goal in itself**, and removing features takes priority over adding them.

## 2. Design principles

When in doubt, come back to these.

1. **Generate PAC scripts from data.** Rules are embedded as JSON and evaluated by a fixed matcher function. Do not build a compiler that expands rules into code structure (as ZeroOmega does by assembling UglifyJS ASTs).
2. **Share one matcher source.** The matcher that runs inside the PAC script and the matcher the popup uses to show "which rule matched the current tab" are generated from **the same source file**. Do not reintroduce ZeroOmega's duplicated match/compile implementations.
3. **Do not use PAC when it is not needed.** Direct, system, and single-proxy modes map onto the native `chrome.proxy.settings` modes (`direct` / `system` / `fixed_servers`).
4. **Minimal permissions.** Only `proxy`, `storage`, and `activeTab`. No `webRequest`, `webRequestAuthProvider`, `<all_urls>`, or `tabs`.
5. **The service worker does not stay alive.** It is a pure event handler. Keepalive tricks are prohibited. Proxy settings are persisted by Chrome and stay in effect while the service worker is suspended. State is read from `chrome.storage` every time.
6. **No outbound network access.** No sync, telemetry, or remote rule-list fetching.
7. **Fail closed by default.** Traffic that is meant to go through a proxy must never silently leak out via DIRECT.
8. **Make failures visible.** Being able to tell what is in effect and why a connection fails is treated as a feature.

## 3. PAC constraints in Chrome

These constraints shape the rest of the design.

| Constraint | Design consequence |
|---|---|
| PAC scripts run in an isolated environment inside Chrome's network service, separate from the extension's JS. There is no fetch, DOM, console, or extension API. | The matcher is a pure function with no external references. |
| The top level of the PAC script is evaluated once at load time; `FindProxyForURL(url, host)` is then called synchronously for every request. | Preprocess rules (e.g. compile patterns to regexes) once at the top level. |
| **For https URLs, the path and query are stripped before being passed to the PAC script** (only `https://example.com/` is visible). | Path-based conditions do not work for https. v1 condition types are host-centric. |
| `dnsResolve`, `isInNet`, etc. trigger DNS lookups, adding latency and leaking DNS queries unintentionally. | Do not use PAC built-in functions. IP conditions are evaluated only when the host is an IP literal. |
| Chrome does not report back which rule matched. | Run the same matcher inside the extension for display purposes (principle 2). |
| With `mandatory: false`, Chrome silently falls back to DIRECT if the PAC script is invalid. | Always set `mandatory: true` (fail closed). |
| A PAC return value can list fallbacks, e.g. `"SOCKS5 h:p; PROXY h:p; DIRECT"`. Chrome tries the next entry when one is unreachable. | Used for static failover and for choosing fail-open vs fail-closed (section 8). |

## 4. Profile model

```ts
type ProxyServer = {
  scheme: "socks5" | "http" | "https";
  host: string;            // IPv4 / [IPv6] / hostname. For Tailscale, prefer literal 100.x.y.z addresses
  port: number;
};

type Profile =
  | { kind: "direct" }                                   // built-in
  | { kind: "system" }                                   // built-in
  | { kind: "proxy";  id: string; name: string;
      servers: ProxyServer[];                            // tried in order (failover)
      failOpen: boolean;                                 // default false; if true, DIRECT is appended
      bypass: string[] }                                 // bypassList; only for one server without failOpen
  | { kind: "switch"; id: string; name: string;
      rules: Rule[];                                     // evaluated top to bottom; first match wins
      defaultTarget: TargetRef };

type Rule = { condition: Condition; target: TargetRef; enabled: boolean };
type TargetRef = "direct" | { proxyId: string };         // a switch cannot reference another switch
type Condition = { t: "host"; p: string } | { t: "cidr"; p: string } | { t: "local" };  // section 7
```

- **Switch profiles can only reference direct or proxy profiles (no nesting).** This removes the need for ZeroOmega's reference-graph resolution, cycle detection, and VirtualProfile.
- Exactly one profile is active at a time: direct, system, any proxy profile, or any switch profile.
- `bypass` is Chrome's `fixed_servers` bypass list, so it is allowed only on a proxy profile with one server and `failOpen: false`. A profile with failover or fail-open runs as PAC, where the list would not apply; the validator rejects the combination and points to switch profiles instead. When a proxy profile is the target of a switch rule, its bypass list does not apply either.
- A proxy profile that a switch refers to cannot be deleted until the switch no longer refers to it.

## 5. Mapping the active profile to `chrome.proxy`

| Active profile | `chrome.proxy` value |
|---|---|
| direct | `{ mode: "direct" }` |
| system | `{ mode: "system" }` |
| proxy (one server, `failOpen: false`) | `{ mode: "fixed_servers", rules: { singleProxy, bypassList } }` |
| proxy (multiple servers or `failOpen: true`) | `{ mode: "pac_script", pacScript: { data, mandatory: true } }` (a PAC script with no rules) |
| switch | `{ mode: "pac_script", pacScript: { data, mandatory: true } }` |

- `fixed_servers` cannot express a fallback list, so proxy profiles that need failover or fail-open fall back to PAC. Since there is only one PAC generator, this branch is cheap.
- Implement this mapping as a pure function `applyProfile(state) → chrome.proxy value` and unit-test it.

## 6. PAC generation

### 6.1 Sharing the matcher

```
src/pac/core.js        ← matcher implementation; embedded verbatim into the PAC script
   │  scripts/gen-core.mjs (run by npm build / test / typecheck)
   ├──→ core-source.gen.mjs  the text of core.js as a string; generate.ts embeds it in PAC scripts
   └──→ core.gen.mjs         core.js + "export { compileRules, matchRule }"; imported by the popup and the validator
```

- Both generated files are derived from the same bytes and are not committed (`*.gen.mjs` in `.gitignore`).
- Their types are hand-written in `core.gen.d.mts` and `core-source.gen.d.mts` (TypeScript looks for a declaration file named after the module).
- The validator also uses `compileRules`: a condition is accepted only if the matcher compiles it, so what passes validation always loads in the PAC script.

Constraints on `src/pac/core.js` (state these in a comment at the top of the file):

- No `import` / `export` (they are syntax errors in a PAC script). The build script appends the export for the extension.
- No global references. No browser APIs and no PAC built-ins (`shExpMatch`, `isInNet`, `dnsResolve`, etc.).
- Only language features supported by Chrome's PAC environment (V8). Stay conservative, roughly ES2015.
- Plain JavaScript, not TypeScript, so that what gets reviewed is exactly what ends up in the PAC script. Types live in a separate `core.gen.d.mts`.
- The MV3 content security policy forbids `eval` and `new Function`, so the extension cannot evaluate the PAC string and reuse it. That is why the build produces two forms.

### 6.2 Matcher interface

```js
// src/pac/core.js (pseudocode)

// Called once at the top level. Preprocessing such as splitting wildcard patterns into literal segments.
function compileRules(rules) { /* → compiled */ }

// Called for every request. Returns the index of the first matching rule, or -1.
function matchRule(compiled, url, host) { /* → number */ }
```

The matcher **returns only a rule index and knows nothing about PAC return strings**. The generator precomputes the return strings and stores them in an array. As a result:

- the PAC script simply returns `RESULTS[i]`, and
- the popup can use the same index to display the matched rule and its target profile.

### 6.3 Shape of the generated PAC script

```js
// Example output of the generator (src/pac/generate.ts)
/* --- contents of core.js, verbatim --- */
function compileRules(rules) { ... }
function matchRule(compiled, url, host) { ... }

/* --- data embedded by the generator --- */
var RULES   = [{"t":"host","p":"*.example.com"}, ...];              // conditions only
var RESULTS = ["SOCKS5 100.64.0.10:1080", "DIRECT", ...];             // same indices as RULES
var DEFAULT = "SOCKS5 100.64.0.10:1080; SOCKS5 100.64.0.11:1080";

var COMPILED = compileRules(RULES);
function FindProxyForURL(url, host) {
  var i = matchRule(COMPILED, url, host);
  return i < 0 ? DEFAULT : RESULTS[i];
}
```

- Disabled rules (`enabled: false`) are dropped at generation time. The popup evaluates against the same filtered array so the indices stay aligned.
- `planForSwitch` / `planForProxy` in `generate.ts` build a `PacPlan` (`rules`, `results`, `defaultResult`, and `ruleIndices` mapping back to the profile's own rule list). `generatePac` turns a plan into the script, and the popup evaluates the same plan with `core.gen.mjs`.
- `compileRules` throws on anything it does not understand. In a PAC script that makes the script fail to load, and with `mandatory: true` requests fail instead of going DIRECT.

### 6.4 Preventing code injection (required)

A PAC script is executable code that decides where all traffic goes. User input must never be interpreted as code.

1. **Always embed data as JSON.** Take the output of `JSON.stringify`, additionally escape non-ASCII characters and U+2028/U+2029 as `\uXXXX`, and only then concatenate. Keep this in a single `safeJson()` function. Never wrap strings in quotes by hand.
2. **Build return strings only from validated values.** `host` must strictly match an IPv4 address, a bracketed IPv6 address, or a hostname (`[A-Za-z0-9.-]`); `port` must be an integer from 1 to 65535; `scheme` must be one of the enumerated values. Reject invalid values when saving. Without this, a `host` such as `x:1; DIRECT` could silently turn a profile into fail-open.
3. **Check return strings again before embedding.** `generatePac` refuses any return string that is not `DIRECT` or `SOCKS5|PROXY|HTTPS host:port` entries joined with `"; "`, as a second line of defense behind validation.
4. User-supplied regular expressions (if supported) are stored as strings in the JSON and compiled inside the PAC script with `new RegExp(src)`. They are never expanded as code. The extension also runs `new RegExp` at save time to detect syntax errors and rejects invalid patterns. A syntax check is not enough on its own: a valid regular expression can still backtrack exponentially and stall every request, so regex conditions would also need a guard against that.

## 7. Condition types (v1)

| Type | Example | Meaning |
|---|---|---|
| `host` | `*.example.com` | Wildcard match on the host. `*.example.com` also matches `example.com` itself (same convention as ZeroOmega). Any other `*` matches any run of characters, dots included. Matched by a linear segment matcher, not a RegExp: a RegExp with several `.*` can backtrack exponentially, and one bad pattern would stall every request. |
| `host` | `internal.example.com` | Exact match. |
| `cidr` | `10.0.0.0/8`, `100.64.0.0/10`, `fd7a:115c:a1e0::/48` | Evaluated **only when the host is an IP literal**. No DNS resolution. |
| `local` | (no parameters) | Dotless hostnames, `localhost` and `*.localhost`, and IP literals in `127.0.0.0/8`, `10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`, `169.254.0.0/16`, `::1`, `fc00::/7`, `fe80::/10`. Not `100.64.0.0/10` (shared address space, used by Tailscale); add a `cidr` rule for that. |

- Hosts are lowercased and stripped of a trailing dot and of IPv6 brackets before comparison.
- Host patterns may contain only `a-z 0-9 . - _ *`. CIDRs are written without brackets. IPv4 ranges do not match IPv4-mapped IPv6 hosts (`::ffff:10.0.0.1`).
- `url` conditions (matching on scheme or path) are left out of v1 because paths are invisible for https. If needed later, start with scheme matching.
- ZeroOmega's Weekday, Time, HostLevels, Keyword, and Bypass conditions, and its AutoProxy (gfwlist) and Switchy rule-list formats, are not ported.
- Up to a few hundred rules are expected, so a linear scan is fine. If thousands of rules become a requirement, switch exact and suffix `host` matches to map lookups. This can be done entirely inside `compileRules` without changing the interface.

## 8. Failover and fail-closed

- A proxy profile's return value is its `servers` joined with `"; "`. Chrome tries them in order.
- `DIRECT` is appended only when `failOpen: true`. **The default is false.** The UI presents it as an opt-in with a warning.
- `pacScript.mandatory` is always `true`, so a broken PAC script does not fall back to DIRECT.
- There is no dynamic selection (health checks, latency measurement). A PAC script is a static snapshot, and running a monitoring loop in the extension would require a long-lived service worker. Failover lists are used instead.

## 9. Verifying equivalence (testing strategy)

The assumption that the matcher is shared must be enforced mechanically by tests.

1. **Unit tests**: run test vectors `{ rules, url, host, expectedIndex }` against `core.js`.
2. **Differential tests**: for the same vectors, check that
   - (a) the extension path, calling `matchRule` from `core.gen.mjs` directly, and
   - (b) the PAC path, evaluating the generated PAC string in Node's `vm` and calling `FindProxyForURL`,

   produce the same result. Because `core.js` does not depend on PAC built-ins, no stubs are needed in the `vm` context.
3. **Injection tests**: generate PAC scripts from malicious input (e.g. `"; DIRECT` in `host`, or `"]; function FindProxyForURL(){return "DIRECT"}//` in a rule pattern) and verify that behavior is unchanged or that the input is rejected at save time.
4. **Snapshot tests**: pin the PAC output for representative configurations so that changes show up in review as diffs. They live in `test/snapshots/` as plain `.pac` files (and one JSON file for the fixed modes). A missing or changed snapshot fails the test; `npm run test:update` rewrites them, and the diff is then reviewed like code. Any change to `core.js` changes every PAC snapshot, by design.

## 10. manifest.json

```json
{
  "manifest_version": 3,
  "name": "vivid",
  "version": "0.1.0",
  "minimum_chrome_version": "150",
  "permissions": ["proxy", "storage", "activeTab"],
  "background": { "service_worker": "background.js", "type": "module" },
  "action": { "default_popup": "popup/index.html" },
  "options_ui": { "page": "options/index.html", "open_in_tab": true }
}
```

- `activeTab` is used only to read the URL of the active tab when the popup is opened. It does not trigger a permission warning. The `tabs` permission is not requested.
- No host permissions are requested.
- `minimum_chrome_version` is 150: a version that is actually tested, with about six months of margin for managed machines that update late. The lowest version the APIs allow is 102 (`chrome.storage.session`). The esbuild target (`chrome150`) is kept in step with it.

## 11. Service worker behavior

```ts
// Pseudocode. All listeners are registered synchronously at the top level.
chrome.runtime.onMessage.addListener((msg, _s, sendResponse) => {
  if (msg.cmd === "activate")  { activate(msg.profileId).then(sendResponse); return true; }
  if (msg.cmd === "getStatus") { getStatus().then(sendResponse);            return true; }
});

chrome.storage.onChanged.addListener((changes) => {
  // If the active profile (or a proxy profile referenced by the active switch) changed,
  // regenerate the PAC script and reapply.
});

chrome.proxy.onProxyError.addListener((d) => {
  // Record proxy connection failures and PAC errors (last N) in storage.session; turn the badge red.
});

chrome.runtime.onStartup.addListener(reconcile);
chrome.runtime.onInstalled.addListener(reconcile);
// reconcile: recompute the settings value from the saved active profile and reapply it.
//            Setting the same value again is harmless, so it always reapplies.
chrome.proxy.settings.onChange.addListener(updateBadge);  // e.g. another extension takes over
```

- Handlers run one at a time through an in-memory promise queue. Otherwise two reconciles started close together could finish out of order and apply a stale profile. The queue holds no state; every task reads storage itself.
- If the saved state fails validation, or the active profile cannot be turned into a settings value, the current proxy settings are left as they are (no fallback to DIRECT) and the problem is shown in the badge and the popup.
- Messages are accepted only from the extension's own pages (`sender.id === chrome.runtime.id`).
- Activating a profile clears `recentErrors`, since they describe the previous profile.

- PAC generation is a pure function from saved settings to a PAC string, so it produces the same result no matter how many times the service worker is restarted. Nothing depends on in-memory caches.
- `scope` is `"regular"`. Incognito handling is an open question.

## 12. UI

### Popup

- Switch the active profile (direct / system / each proxy / each switch).
- When a switch profile is active, **show which rule the current tab matched and where its traffic goes** (using the index from 6.2).
- "Add this site to a rule": build a `host` condition from the current tab's host (editable, e.g. to `*.example.com`), choose a target, and insert it **at the top** of the switch profile so it takes effect at once. The target menu suggests the opposite of what happens now.
- Show `levelOfControl` problems and recent proxy errors.

### Options page

- Edit proxy profiles (server order, `failOpen`, bypass list), with the validation from 6.4 at save time.
- Edit switch profiles (add, reorder, enable/disable rules; set the default target).
- View the generated PAC script (read-only). **Letting users inspect exactly what will run** is treated as part of earning their trust. The viewer shows, for any profile, the exact value `applyProfile` would hand to Chrome: the full script for PAC-based profiles, and the `chrome.proxy` value as JSON otherwise (`src/preview.ts`).
- Export / import settings as a JSON file. Imports go through the same validation as saves.
  - The file is the stored state itself (`schemaVersion`, `activeProfileId`, `profiles`) as compact JSON, named `vivid-settings-YYYY-MM-DD.json`.
  - Import replaces everything, including the active profile, after a confirmation that names the profile that will become active. Files larger than the `chrome.storage.local` quota (10 MiB, plus 1 KiB for JSON punctuation), invalid JSON, unknown fields, and other schema versions are rejected, and nothing is changed.

## 13. Making state visible

Check `levelOfControl` from `chrome.proxy.settings.get({})` and display it:

| Value | Meaning | Display |
|---|---|---|
| `controlled_by_this_extension` | Normal | Name of the active profile |
| `controllable_by_this_extension` | Not applied | "Not applied" |
| `controlled_by_other_extensions` | Another extension has taken control | Warning: suggest disabling other proxy extensions |
| `not_controllable` | Locked by policy | Warning: proxy settings are fixed by administrator policy |

Badge:

- Text: `DIR` for direct, `SYS` for system, otherwise the first three characters of the profile name.
- Color: direct = gray, system = blue, proxy/switch = green. Per-profile colors chosen by the user are not implemented yet.
- Red with the text `!` on `onProxyError`, when `levelOfControl` indicates a problem, or when the saved state cannot be applied. The tooltip lists the problems.

## 14. Storage schema

```ts
// chrome.storage.local
{
  schemaVersion: 1,
  activeProfileId: "direct" | "system" | string,
  profiles: Profile[]        // types from section 4; direct/system are built-in and not stored
}
// chrome.storage.session
{ recentErrors: Array<{ at: number; error: string; details?: string; fatal: boolean }> }  // last 20 entries
```

- `schemaVersion` exists from day one so that future migrations stay a single simple function.
- Empty storage means a fresh install: the state is `{ schemaVersion: 1, activeProfileId: "system", profiles: [] }`.
- Writes go through `updateState(fn)` in `src/storage.ts`: load, apply `fn`, validate, and write only the top-level keys that changed. `updateState` and `replaceState` hold one Web Lock (`navigator.locks`, shared by the popup, the options page and the service worker) for the whole sequence, so concurrent saves cannot lose each other's changes or combine into an invalid state. `fn` gets the latest saved state and makes its change relative to it.
- A failed write (most likely the 10 MiB `chrome.storage.local` quota) comes back as an error result with an empty path, not a rejected promise, so the popup and the options page show it where they show validation errors. Chrome stores nothing from a failed write.
- A profile that is active cannot be deleted. The user switches to another profile first.
- Everything goes through the validator before being saved, whether it comes from the UI or from an import. There is exactly one validator, in `src/model/validate.ts`.

## 15. Project layout (proposed)

The extension lives at the repository root.

```
vivid/
├── manifest.json
├── build.mjs                  # esbuild bundle into dist/
├── scripts/
│   └── gen-core.mjs           # core.js → core.gen.mjs and core-source.gen.mjs (6.1)
├── src/
│   ├── pac/
│   │   ├── core.js            # matcher (embedded into PAC scripts; follows the constraints in 6.1)
│   │   ├── core.gen.d.mts
│   │   ├── core-source.gen.d.mts
│   │   └── generate.ts        # plan → PAC string (safeJson, building and checking return strings)
│   ├── model/
│   │   ├── types.ts
│   │   ├── validate.ts        # validation of every saved value
│   │   ├── describe.ts        # display helpers shared by popup and options
│   │   └── backup.ts          # export / import format
│   ├── apply.ts               # active profile → chrome.proxy value (mapping in section 5)
│   ├── preview.ts             # what a profile would apply, for the options page viewer
│   ├── storage.ts             # chrome.storage access; every write is validated
│   ├── status.ts              # status, problems, and badge (pure; shared by background and popup)
│   ├── background.ts
│   ├── dom.ts                 # DOM helpers; text only via textContent
│   ├── common.css
│   ├── popup/
│   └── options/
└── test/
    ├── apply.test.ts
    ├── validate.test.ts
    ├── status.test.ts
    ├── core.test.ts
    ├── equivalence.test.ts    # differential tests from section 9
    ├── injection.test.ts
    ├── backup.test.ts         # export / import and preview
    ├── snapshot.test.ts
    ├── pac-helper.ts          # evaluates a PAC script in a fresh vm context
    └── snapshots/             # pinned PAC scripts (*.pac) and fixed-mode values
```

- `npm run build` writes the unpacked extension to `dist/` (not minified, so it can be read). `npm test` runs the tests with Node's built-in test runner, which runs TypeScript directly. `npm run test:update` rewrites the snapshots. `npm run check` runs typecheck, tests, and build.

- Language: TypeScript (except `core.js`, which is plain JavaScript). Build with a minimal esbuild setup.
- **Zero runtime dependencies** is the goal. No UI framework (Preact at most, if needed).
- Keep devDependencies minimal and commit the lockfile. Currently: `esbuild`, `typescript`, `@types/chrome`, `@types/node`. No test framework.
- npm install scripts are denied (`allowScripts` in `package.json`). esbuild's postinstall is not needed: its binary comes from the platform package in `optionalDependencies`.
- The Node toolchain is pinned with mise: `mise.toml` sets the version, and `mise.lock` records download URLs and checksums. `locked = true` refuses installs that are not in the lockfile.

## 16. Implementation phases and completion criteria

### Phase 1: Fixed modes

Implemented and checked by hand in Chrome.

- [x] Switch between direct / system / proxy (single server, `fixed_servers`)
- [x] Proxy profile editing with validation
- [x] `levelOfControl` display, badge, visibility of `onProxyError`
- [x] Reconcile after browser restart
- [x] Unit tests for `apply.ts` and `validate.ts`

### Phase 2: PAC generation and automatic routing

Implemented and checked by hand in Chrome.

- [x] `core.js` (`host` / `cidr` / `local` conditions) with unit tests
- [x] `generate.ts` with injection tests
- [x] Differential tests (extension path vs. PAC evaluated in `vm`)
- [x] Switch profile editing UI
- [x] Multiple servers and `failOpen` for proxy profiles (via PAC)
- [x] Popup: "which rule matched the current tab" and "Add this site to a rule"

### Phase 3: Polish

Implemented. Not yet checked by hand in Chrome.

- [x] Generated PAC viewer
- [x] Settings export / import
- [x] Snapshot tests of generated output

## 17. Intentionally not implemented

These exist in ZeroOmega but are deliberately left out. Do not port them, even when using ZeroOmega as a reference.

| Feature | Reason |
|---|---|
| PAC compiler built by assembling UglifyJS ASTs | Replaced by data-driven PAC with a shared matcher. The generated code does not grow with the number of rules, which keeps it reviewable. |
| Duplicated match/compile implementations | One matcher source, emitted in two forms (6.1). |
| Nested switches, VirtualProfile, reference-graph resolution | Switches reference only direct or proxy profiles. |
| 12 condition types, rule-list subscriptions (gfwlist, etc.) | v1 has only `host` / `cidr` / `local`. Subscriptions require network access. |
| Proxy authentication (`onAuthRequired`, auth preflight via a fake domain) | Upstreams live on an L3 overlay; reachability is authorization. |
| Service worker keepalive / localStorage polyfill | Do not carry over a design that assumes a persistent background page. |
| Gist / WebDAV sync | No outbound network access. Local export/import instead. |
| External extension API (`onConnectExternal`, hard-coded extension IDs) | Unnecessary attack surface. |
| Settings migration from other extensions | No backward-compatibility debt. |
| Per-tab traffic monitor, context menus | Would require `tabs` / `webRequest` / `contextMenus` permissions. |

## 18. Open questions

- Incognito handling (whether to use `incognito_persistent`)
- Whether to include regex conditions in v1 (if so, follow 6.4 item 3)
- Whether to support `scheme: "https"` (TLS connection to the proxy)
- Distribution (public on the Chrome Web Store, or unpacked / pinned CRX). Note that an auto-update channel is itself a trust risk for users.

## 19. Alternatives considered

- **A local routing daemon with the extension as its frontend.** Moving routing into a local process (e.g. written in Go) would allow per-request dynamic selection and health checks, free of PAC's constraints. It was rejected because it requires a resident process and an installer for every user, and because a localhost configuration API becomes a new trust boundary (CSRF / DNS rebinding from web pages, other local processes) that needs its own pairing and authentication design.

## 20. Notes from the ZeroOmega analysis

- Repository: https://github.com/zero-peak/ZeroOmega (Manifest V3 fork of SwitchyOmega; CoffeeScript, AngularJS 1.x, grunt).
- On Chromium, ZeroOmega's main path is to combine all profiles into a single PAC script and pass it to `chrome.proxy.settings`. This design does the same. The differences are how the script is generated (embedded data instead of an assembled AST) and the shared matcher.
- Why ZeroOmega assembles PAC scripts as ASTs: (1) Chrome offers no per-request hook, so routing logic has to live inside the PAC script; (2) execution speed with the thousands of rules common at the time; (3) protection against injection from remotely fetched rule lists; (4) PAC export for reuse in other environments. This design covers (2) by assuming hundreds of rules with map lookups as an escape hatch, and (3) by `safeJson` plus value validation. (4) is not a requirement.
- ZeroOmega's Manifest V3 workarounds (service worker keepalive, a localStorage polyfill, auth preflight via a fake domain) follow from running a design built for a persistent background page inside an ephemeral service worker. This design writes the service worker as a stateless event handler from the start and does not handle authentication, so none of them are needed.
