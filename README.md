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
  <img src="assets/screenshots/decky.png" alt="Domus list inside the Decky Quick Access menu" width="55%">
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
| **Panel** | ordered entity buttons in the Quick Access menu, with a list or compact glance layout |
| **Templates** | add read-only Home Assistant template cards above/below the buttons; Jinja is rendered by HA |
| **Layout** | add, remove, reorder (drag or arrows) and size the buttons from Settings → Layout / Hotkeys |
| **Icons** | pick any Material Design icon per item, or keep the domain default |
| **Phone panel** | the same page works as a touch panel from the phone |
| **Hotkeys** | 12 slots default to F1–F12; map any key to an entity and action, then bind it in Steam Input |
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
5. Open **Layout** to reorder items, add a template card, change an icon, or
   change the button size.
6. In **Settings**, choose the Deck view (List or Glance), language and button size.
7. Open **Hotkeys** to bind F1–F12 (or another key) to an entity/action. In
   Steam Input, map a controller button or combo to the same key.
8. Use **Show QR / pairing** to reopen the page later and change the selection.

## Hotkeys

**Panel → Hotkeys** has 12 slots, defaulting to `F1`–`F12`. Each slot has an
entity and an action (toggle, turn on, turn off, press). Any key name in the
selector can be used.

Steam Input cannot bind `F13`–`F24`, so the defaults use the function keys that
its keyboard actually offers. Pick keys your game does not already use.

The Deck cannot intercept a controller button from a normal plugin, so the
mapping is done by Steam Input:

1. In Steam Input, map the button or combo you want to a key such as `F1`.
2. In Domus, set that same key and choose the entity/action.
3. The backend listens on `/dev/input/event*` read-only and calls Home
   Assistant when the key arrives.

Decky starts plugin backends without supplementary groups, so the `deck` user
being in the `input` group is not enough. Grant read access to the event devices
with this udev rule, then reload udev and restart Decky:

```sh
sudo tee /etc/udev/rules.d/99-domus-input.rules >/dev/null <<'EOF'
# Domus: Decky plugins start without supplementary groups.
SUBSYSTEM=="input", KERNEL=="event*", RUN+="/usr/bin/setfacl -m u:deck:rw /dev/input/%k"
EOF
sudo udevadm control --reload-rules
sudo udevadm trigger --subsystem-match=input
```

The listener rescans `/dev/input` every two seconds, so controller virtual
keyboards that appear later are picked up. The Hotkeys page shows the last key
received: press the mapped button and check that the key appears there before
blaming Home Assistant.

## Layout and icons

**Layout** lists every item in panel order. Drag the `≡` handle (or use the
arrows) to move it, tap the pencil to edit a template or rename an entity, and
`×` to remove it. Tap the icon to open the icon picker: 111 Material Design
icons bundled with the plugin, searchable by name. Without a choice, an item
uses the icon for its entity domain (light, switch, scene...).

<p align="center">
  <img src="assets/screenshots/icons.jpg" alt="Domus icon picker on the phone" width="45%">
</p>

## Templates

**Layout → Add template** creates a read-only info card. The template is Jinja
sent to Home Assistant's `/api/template` endpoint and rendered there; it can
read states and attributes, but it cannot call services. Use **Preview** to
check it before adding. Template cards can be placed above or below entity
buttons and reordered with the same layout controls. Tap the pencil in
**Layout** to edit the title or template; tap the icon to give the card any
Material Design icon.

## How this was built — vibecoded

**The code and most of this documentation were written by prompting an AI.** A
human decided what to build, tried it, reported what did not work, and chose the
name, theme and logos.

What that means before you point it at your home:

- **The parts claimed here were tried for real** — the phone page in a browser,
  the setup flow, the entity picker, the ordered layout, template previews, the
  six languages, the release workflow, the plugin page inside the Decky Quick
  Access menu (list and glance) on a real Steam Machine, and the hotkey listener
  starting with access to `/dev/input`. The final key-to-HA action has not been
  fired against a real light from a controller mapping; test your own mapping
  before relying on it.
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
plugin). The hotkey listener reads `/dev/input/event*` without grabbing the
devices; it only acts on the keys configured in the Hotkeys page and needs the
Deck user to be in the `input` group (the default `deck` user is). Full details
in [SECURITY.md](SECURITY.md).

## Build

```sh
npm ci
npm run build
npm run package
```

`npm run build` writes `dist/index.js`; `npm run package` writes one ZIP to
`release/` with the runtime files only. The icon table in `src/icons.js` is
generated from `@mdi/js`: edit `scripts/build-icons.mjs` and run
`node scripts/build-icons.mjs` to regenerate it.

## Releases

The version in `package.json` is the release version; the tag must be `v` plus
that version. The release workflow checks the pair, builds, packages exactly one
ZIP and creates the GitHub release.

```sh
npm version 0.3.1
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
