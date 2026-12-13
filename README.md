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

Releases are cut by [release-please](https://github.com/googleapis/release-please). PRs are squash-merged with the PR title as the commit title, so write PR titles as [Conventional Commits](https://www.conventionalcommits.org/); the `pr-title` workflow checks this. On each push to `main`, release-please opens or updates a release PR that bumps `version` in `package.json`, `package-lock.json` and `manifest.json` and updates `CHANGELOG.md`. Run [docs/release-qa.md](docs/release-qa.md) against the release PR, then merge it to tag the release and publish the GitHub release.
