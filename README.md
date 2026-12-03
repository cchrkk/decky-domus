<p align="center">
  <img src="assets/lockup-on-dark.svg" alt="Domus" width="420">
</p>

<h1 align="center">Domus</h1>

<p align="center">
  Home Assistant in the Steam Deck Quick Access menu.<br>
  Scan a QR from your phone, pick the entities, tap them from the Deck.
</p>

<p align="center">
  <strong>VIBECODED</strong> — AI-written. Human-decided, tried and corrected.
</p>

<p align="center">
  <img src="assets/screenshots/setup.jpg" alt="Domus phone setup page" width="45%">
  <img src="assets/screenshots/panel.jpg" alt="Domus phone panel with four entities" width="45%">
</p>

<p align="center">
  <img src="assets/screenshots/decky.png" alt="Domus panel inside the Decky Quick Access menu" width="55%">
</p>

<p align="center"><sub>Phone setup · phone panel · Decky Quick Access menu.</sub></p>

Domus is a Decky Loader plugin. The phone page is served by the Deck on the local
network; nothing leaves your LAN.

## What it does

| | |
|---|---|
| **Pairing** | QR pairing from the phone, no config file editing |
| **Entities** | search and filter lights, switches, fans, helpers, covers, scenes, scripts, automations and buttons |
| **Tap actions** | toggle, activate, run, enable/disable, press |
| **Panel** | the selected entities appear as buttons in the Quick Access menu |
| **Phone panel** | the same page works as a touch panel from the phone |
| **Languages** | English, Italiano, Deutsch, Français, Español, Português (Brasil); the choice applies to the phone page and the Decky panel |
| **Theme** | dark, soft blue, rounded cards, no gradients or glow |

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
`~/homebrew/plugins/Domus` and reload Decky.

## Usage

1. Open Domus in the Quick Access menu.
2. Scan the QR with your phone (same LAN).
3. Enter the Home Assistant URL (e.g. `http://homeassistant.local:8123`) and a
   long-lived token.
4. Pick entities and save. They appear in the QAM; tap to toggle/run.
5. Use **Show QR / pairing** to reopen the page later and change the selection.
6. Change the language from the header or from **Settings → Language**.

## How this was built — vibecoded

**The code and most of this documentation were written by prompting an AI.** A
human decided what to build, tried it, reported what did not work, and chose the
name, theme and logos.

What that means before you point it at your home:

- **The parts claimed here were tried for real** — the phone page in a browser,
  the setup flow, the entity picker, the panel toggles, the six languages, the
  release workflow, and the plugin page inside the Decky Quick Access menu on a
  real Steam Machine.
- **AI-written code has specific failure modes.** The first version imported a
  Python module from the wrong directory and the plugin silently failed to load;
  the first release workflow failed because `archiver` changed its ESM export.
  The causes and fixes are in the commit history, not hidden.
- **Read the code before trusting it with your home.** It is plain Python,
  vanilla JS and a small TypeScript frontend, with no native binaries.

## Security

Short version: the Home Assistant token is stored on the Deck in
`state.json` with mode `0600` inside a `0700` directory. It is never logged and
never returned by the API. It is **not encrypted**: the `deck` user and root can
read it, and the phone page is plain HTTP on the LAN, so the token crosses that
network unencrypted. Do not expose port `8791` to the internet.

The pairing key is a bearer secret: anyone who scans the QR can control the
supported entities until the key is rotated (delete `state.json` and reload the
plugin). Full details in [SECURITY.md](SECURITY.md).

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

A tag with a hyphen (`v0.3.0-beta.1`) is published as a prerelease.

## Layout

```
main.py              Decky backend, HA proxy, QR + LAN web server
py_modules/qrcodegen.py  Nayuki QR Code generator (MIT), vendored
web/                 phone setup page (HTML/CSS/JS)
src/locales.js       shared EN/IT/DE/FR/ES/PT-BR strings
src/index.tsx        Decky QAM frontend
src/DomusIcon.tsx    QAM icon component
assets/              logos, banner, screenshots
dist/index.js        built frontend
```

## Limitations

- Plain HTTP on the LAN; no TLS termination.
- Token not encrypted at rest.
- Polling every ~5 seconds, not a WebSocket subscription.
- Entity order follows the selection order; drag-and-drop ordering is not
  implemented yet.

Domus is an independent project and is not affiliated with Home Assistant or
Valve.

## License

BSD-3-Clause. See [LICENSE](LICENSE). The QR generator in `py_modules/` is
MIT-licensed by Project Nayuki.
