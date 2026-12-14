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

`npm run build` writes the unpacked extension to `dist/`. Load it from `chrome://extensions` with Developer mode on, using "Load unpacked". Chrome 150 or later is required. `npm run package` builds and also packs `dist/` into `vivid-X.Y.Z.zip`, the file that releases ship.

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
3. Merge the release PR. release-please tags the commit and creates the GitHub release as a draft.
4. The `release` workflow builds `vivid-X.Y.Z.zip` from the tag, attests its build provenance, attaches it to the draft, and publishes the release. Published releases are immutable, so assets can only be attached while the release is a draft.

To choose a version yourself, merge a commit with a `Release-As: x.y.z` line at the end of its message.

### Verifying a release

Each release has a `vivid-X.Y.Z.zip`, built by [`.github/workflows/release.yml`](.github/workflows/release.yml) from the release tag. To check that a ZIP was built by that workflow from that tag, use the [GitHub CLI](https://cli.github.com/):

```sh
gh attestation verify vivid-X.Y.Z.zip --repo nabeken/vivid \
  --signer-workflow nabeken/vivid/.github/workflows/release.yml \
  --source-ref refs/tags/vX.Y.Z
```

The ZIP is reproducible, so you can also rebuild it yourself and compare. The build is not minified, and the ZIP's bytes depend only on its files' paths and contents (see [`scripts/package.mjs`](scripts/package.mjs)):

```sh
git checkout vX.Y.Z
mise install && npm ci
npm run package    # writes vivid-X.Y.Z.zip and prints its SHA-256
```

The SHA-256 should match the release asset's.
