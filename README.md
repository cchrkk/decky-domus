# Domus

<p>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/lockup-on-dark.svg">
    <img src="assets/lockup-on-light.svg" alt="Domus" width="180">
  </picture>
</p>

Control Home Assistant from the Steam Deck Quick Access menu. Pairing happens on
your phone: scan the QR shown by the plugin, paste the Home Assistant URL and a
long-lived access token, and pick the entities you care about. They show up as
buttons in the Decky panel.

Domus is a Decky Loader plugin. The phone page is served by the Deck on the local
network; nothing leaves your LAN.

## Features

- QR pairing from the phone, no manual IP or config file editing.
- Entity picker with search and domain filters.
- Tap to toggle lights, switches, fans, helpers and covers.
- Tap to activate scenes, run scripts, enable/disable automations, press buttons.
- Panel state refreshes while the Quick Access menu is open.
- The same page works as a phone touch panel.
- Six UI languages: English, Italiano, Deutsch, Français, Español, Português
  (Brasil). The choice is stored on the Deck and applies to the phone page and
  the Decky panel.
- Theme: charcoal, Steam blue, square corners, monospace labels. No gradients,
  no glow.

## Supported entities

| Domain | Tap action |
| --- | --- |
| `light`, `switch`, `fan`, `input_boolean`, `cover` | toggle |
| `scene` | activate |
| `script` | run |
| `automation` | enable / disable |
| `button`, `input_button` | press |

## Requirements

- Steam Deck or SteamOS machine with [Decky Loader](https://decky.xyz/) 3.x.
- Home Assistant reachable from the Deck on the LAN.
- A Home Assistant long-lived access token (**Profile → Security → Long-lived
  access tokens → Create token**).

## Install

Download the latest `domus-v*.zip` from [Releases](https://github.com/cchrkk/decky-domus/releases)
and install it with Decky's zip installer, or extract it to
`~/homebrew/plugins/domus` and reload Decky.

Domus is also submitted to the
[Decky Plugins Extended](https://github.com/beallio/decky-plugins-extended)
catalog, which can install and update it like a normal store plugin.

## Build

```sh
npm ci
npm run build
npm run package
```

`npm run build` writes `dist/index.js`; `npm run package` writes one ZIP to
`release/` with the runtime files only.

## Releases

The version in `package.json` is the release version; the tag must be `v` plus
that version. The release workflow checks the pair, builds, packages exactly one
ZIP and creates the GitHub release.

```sh
npm version 0.2.1
git push origin main --follow-tags
```

A tag with a hyphen (`v0.3.0-beta.1`) is published as a prerelease; the extended
catalog keeps prereleases in its testing channel.

## Usage

1. Open Domus in the Quick Access menu.
2. Scan the QR with your phone (same LAN).
3. Enter the Home Assistant URL (e.g. `http://homeassistant.local:8123`) and a
   long-lived token.
4. Pick entities and save. They appear in the QAM; tap to toggle/run.
5. Use **Show QR / pairing** to reopen the page later and change the selection.
6. Change the language from the header or from **Settings → Language**.

## How it works

```
Deck (Decky plugin)                         Phone
┌──────────────────────────────┐            ┌────────────────────┐
│ QAM panel: QR + tiles        │  scan QR   │ setup page (LAN)   │
│ backend: aiohttp on :8791  ◄─┼────────────┤ URL + HA token     │
│ state: settings/domus/...    │   HTTP     │ entity picker      │
└──────────────┬───────────────┘            └────────────────────┘
               │ REST /api
        Home Assistant
```

The QR URL carries a random pairing key. Every `/api/*` call must send it in
the `X-Pair-Key` header. The Home Assistant token is stored on the Deck, never
returned by the API and never stored on the phone.

## Security

Read [SECURITY.md](SECURITY.md) for the full model. Short version:

- `state.json` is written with mode `0600` in a `0700` directory.
- The Home Assistant token is stored in plain text. It is readable by the
  `deck` user and by root. A local encryption key stored next to it would not
  change that; a passphrase would break automatic startup.
- The token never appears in logs or API responses.
- The phone page is plain HTTP on the LAN. The token travels from the phone to
  the Deck unencrypted on that network. Do not expose port `8791` to the
  internet.
- The pairing key is a bearer secret: anyone who scans the QR can control the
  supported entities until the key is rotated. Delete `state.json` and reload
  the plugin to rotate it; this also removes the token and selection.
- Security headers and a restrictive CSP are set on the page.

## Languages

Locales live in `src/locales.js` and are shared by the phone page and the Decky
frontend (the backend serves the same file to the browser). To add a language,
add an entry to `LANGUAGES` and a matching `LOCALES` object, then add the code
to `SUPPORTED_LANGS` in `main.py`.

## Layout

```
main.py              Decky backend, HA proxy, QR + LAN web server
py_modules/qrcodegen.py  Nayuki QR Code generator (MIT), vendored
web/                 phone setup page (HTML/CSS/JS)
src/locales.js       shared EN/IT/DE/FR/ES/PT-BR strings
src/index.tsx        Decky QAM frontend
src/DomusIcon.tsx    QAM icon component
assets/              Domus SVG logos
dist/index.js        built frontend
```

## Limitations

- Plain HTTP on the LAN; no TLS termination.
- Tokens are not encrypted at rest.
- Entity order follows the selection order; drag-and-drop ordering is not
  implemented yet.
- State updates use polling every ~5 seconds, not a WebSocket subscription.

Domus is an independent project and is not affiliated with Home Assistant or
Valve.

## License

BSD-3-Clause. See [LICENSE](LICENSE). The QR generator in `py_modules/` is
MIT-licensed by Project Nayuki.
