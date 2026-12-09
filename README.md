# vivid

`vivid` is a Chromium extension that switches proxies based on the URL. It builds a PAC script and passes it to `chrome.proxy.settings`.

See [docs/design.md](docs/design.md) for the design.

## Development

```sh
npm ci
npm run check   # typecheck, tests, build
```

`npm run build` writes the unpacked extension to `dist/`. Load it from `chrome://extensions` with Developer mode on, using "Load unpacked". Chrome 150 or later is required.
