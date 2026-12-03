# Security

## What Domus stores

The plugin keeps one file on the Deck:

`~/homebrew/settings/domus/state.json`

It contains:

- `ha_url` — the Home Assistant URL.
- `token` — the long-lived access token.
- `selected` — the entity IDs on the panel.
- `lang` — the UI language.
- `pair_key` — the bearer key embedded in the QR URL.

The directory is chmod `0700` and the file chmod `0600`, so only the `deck`
user (and root) can read it.

## What this protects against

Another unprivileged account on the same Deck cannot read the token. The token
is never written to logs, never returned by any HTTP endpoint, and never sent
back to the phone.

## What this does not protect against

- Anyone with access to the `deck` account or root can read the token.
- The token is not encrypted at rest. A key stored on the same machine would be
  readable by the same user, and a passphrase would prevent Domus from starting
  automatically. Plain `0600` is the same model used by SSH keys and most
  desktop Home Assistant tools.
- The phone setup page is served over plain HTTP on the LAN. The token travels
  from the phone to the Deck unencrypted on that network. Do not expose port
  `8791` to the internet and do not use Domus on an untrusted Wi-Fi network.
- The pairing key is a bearer secret. Anyone who scans the QR can toggle the
  supported entities until the key is rotated. Rotate it by deleting
  `state.json` and reloading the plugin; this also removes the token and the
  selection.

## Hardening already in the plugin

- Random pairing key, compared in constant time, required by every `/api/*`
  route except `/api/ping`.
- Long-lived token verified against Home Assistant before it is saved.
- HTTPS to Home Assistant uses normal certificate verification.
- `Cache-Control: no-store` on API and page responses.
- `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`,
  `X-Frame-Options: DENY` and a restrictive Content Security Policy on the page.
- Entity IDs and domains are validated against an allow-list before a service
  call.
- The optional hotkey listener opens `/dev/input/event*` read-only, does not
  grab the devices, and only acts on the key names configured in the Hotkeys
  page. Decky starts plugin backends without supplementary groups, so Domus
  carries the Decky `root` flag to read the Steam Input virtual keyboard without
  a udev rule. That means the plugin backend runs as root: a bug in the plugin
  or its Python dependencies would run with full privileges on the Deck. The
  HTTP API is still gated by the pairing key and binds only the LAN. If you do
  not need hotkeys, remove the `root` flag from `plugin.json` before installing.

## Reporting

Open a private security advisory in the repository, or open an issue without
including real tokens, URLs or entity IDs.
