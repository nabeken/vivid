# vivid

[![check](https://github.com/nabeken/vivid/actions/workflows/check.yml/badge.svg?branch=main)](https://github.com/nabeken/vivid/actions/workflows/check.yml?query=branch%3Amain)

`vivid` is a Chromium extension that switches proxies based on the URL. It builds a PAC script and passes it to `chrome.proxy.settings`.

See [docs/design.md](docs/design.md) for the design, and [docs/release-qa.md](docs/release-qa.md) for the manual checks before a release.

## Development

Dev tools are managed with [mise](https://mise.jdx.dev/). `mise.toml` pins Node, and `mise.lock` pins its download URLs and checksums. Installs are refused for anything not in the lockfile.

```sh
mise install    # Node, as pinned in mise.lock
npm ci          # dev dependencies, as pinned in package-lock.json
npm run check   # typecheck, tests, build
```

Generated PAC scripts are pinned in `test/snapshots/`. When a change to them is intended, run `npm run test:update` and review the diff before committing.

To upgrade Node, change the version in `mise.toml` and run `mise lock`.

`npm run build` writes the unpacked extension to `dist/`. Load it from `chrome://extensions` with Developer mode on, using "Load unpacked". Chrome 150 or later is required.

## Releases

Releases are automated with [release-please](https://github.com/googleapis/release-please). You don't bump versions or edit `CHANGELOG.md` by hand.

### PR titles

PRs are squash-merged, and the PR title becomes the commit title. Write the PR title as a [Conventional Commit](https://www.conventionalcommits.org/). The `pr-title` check fails otherwise.

| Title | Effect on the next release |
|---|---|
| `feat: add a profile picker` | Minor bump (0.1.0 → 0.2.0) |
| `fix: keep the PAC script on restart` | Patch bump (0.1.0 → 0.1.1) |
| `feat!: require Chrome 151` | Breaking. Minor bump while on 0.x, major bump from 1.0.0 |
| `chore: …`, `ci: …`, `docs: …`, `test: …` | No release |

### Cutting a release

1. When a `feat` or `fix` lands on `main`, release-please opens a release PR, and keeps it up to date as more PRs are merged. It bumps `version` in `package.json`, `package-lock.json` and `manifest.json`, and adds the changes to `CHANGELOG.md`.
2. Run the manual checks in [docs/release-qa.md](docs/release-qa.md) on the release PR's branch.
3. Merge the release PR. release-please tags the commit and publishes the GitHub release.

To choose a version yourself, merge a commit with a `Release-As: x.y.z` line at the end of its message.
