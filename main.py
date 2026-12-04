"""Domus - Decky Loader backend.

Serves a small setup/remote page on the LAN (opened by scanning the QR shown in
the Decky panel) and proxies the selected entities to Home Assistant.

The page is reachable only with the pairing key embedded in the QR URL.  The
Home Assistant long-lived token is stored on the Deck, never returned by the
API and never sent to the phone.
"""

from __future__ import annotations

import asyncio
import glob
import json
import os
import secrets
import select
import socket
import struct
import threading
import time
from pathlib import Path
from typing import Any
from urllib.parse import urlparse

import aiohttp
from aiohttp import web

import decky
from qrcodegen import QrCode

PAIR_PORT = 8791
PORT_TRIES = 15
MAX_TILES = 60
MAX_TEMPLATES = 20
MAX_TEMPLATE_LEN = 2000
REQUEST_TIMEOUT = 10
VERSION = "0.3.3"
SUPPORTED_LANGS = ("en", "it", "de", "fr", "es", "pt-BR")
SUPPORTED_SIZES = ("small", "normal", "large")
SUPPORTED_VIEWS = ("list", "glance")
HOTKEY_ACTIONS = ("toggle", "on", "off", "press")

HOTKEY_CODES: dict[str, int] = {}
for _i in range(1, 11):
    HOTKEY_CODES[f"F{_i}"] = 58 + _i
HOTKEY_CODES.update({"F11": 87, "F12": 88})
for _i in range(13, 25):
    HOTKEY_CODES[f"F{_i}"] = 170 + _i
for _i, _letter in enumerate("ABCDEFGHIJKLMNOPQRSTUVWXYZ"):
    HOTKEY_CODES[_letter] = (30, 48, 46, 32, 18, 33, 34, 35, 23, 36, 37, 38, 50, 49, 24, 25, 16, 19, 31, 20, 22, 47, 17, 45, 21, 44)[_i]
for _i, _digit in enumerate("1234567890"):
    HOTKEY_CODES[_digit] = (2, 3, 4, 5, 6, 7, 8, 9, 10, 11)[_i]
HOTKEY_CODES.update(
    {
        "SPACE": 57,
        "ENTER": 28,
        "TAB": 15,
        "ESC": 1,
        "BACKSPACE": 14,
        "INSERT": 110,
        "DELETE": 111,
        "HOME": 102,
        "END": 107,
        "PAGEUP": 104,
        "PAGEDOWN": 109,
        "UP": 103,
        "DOWN": 108,
        "LEFT": 105,
        "RIGHT": 106,
    }
)
KEY_NAMES = {code: name for name, code in HOTKEY_CODES.items()}


def _default_hotkeys() -> list[dict[str, Any]]:
    return [
        {"id": f"h{index}", "key": f"F{index}", "entity_id": "", "action": "toggle"}
        for index in range(1, 13)
    ]

ALLOWED_DOMAINS = (
    "light",
    "switch",
    "fan",
    "input_boolean",
    "scene",
    "script",
    "automation",
    "button",
    "input_button",
    "cover",
)

DOMAIN_ORDER = {
    "light": 10,
    "switch": 20,
    "fan": 30,
    "input_boolean": 40,
    "cover": 50,
    "scene": 60,
    "script": 70,
    "automation": 80,
    "button": 90,
    "input_button": 100,
}

PLUGIN_DIR = Path(decky.DECKY_PLUGIN_DIR or Path(__file__).resolve().parent)
WEB_DIR = PLUGIN_DIR / "web"
ASSETS_DIR = PLUGIN_DIR / "assets"
SETTINGS_DIR = Path(
    decky.DECKY_PLUGIN_SETTINGS_DIR
    or decky.DECKY_PLUGIN_RUNTIME_DIR
    or (PLUGIN_DIR / "data")
)
STATE_FILE = SETTINGS_DIR / "state.json"


class HAError(Exception):
    """A readable Home Assistant error with a stable code for the UI."""

    def __init__(self, message: str, code: str = "ha_error") -> None:
        super().__init__(message)
        self.code = code


def _normalize_url(raw: Any) -> str:
    url = str(raw or "").strip()
    if not url:
        raise ValueError("Home Assistant URL is required")
    if "://" not in url:
        url = "http://" + url
    parsed = urlparse(url)
    if parsed.scheme not in ("http", "https") or not parsed.hostname:
        raise ValueError("Invalid URL")
    url = url.rstrip("/")
    if url.endswith("/api"):
        url = url[:-4].rstrip("/")
    return url


def _detect_lan_ip(ha_url: str = "") -> str:
    """Best-effort LAN address of the interface that reaches Home Assistant."""
    targets: list[str] = []
    if ha_url:
        try:
            host = urlparse(ha_url).hostname
            if host:
                targets.append(host)
        except ValueError:
            pass
    targets.extend(["10.255.255.255", "8.8.8.8"])

    for target in targets:
        try:
            with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as sock:
                sock.connect((target, 9))
                ip = sock.getsockname()[0]
            if ip and not ip.startswith("127."):
                return ip
        except OSError:
            continue

    try:
        for info in socket.getaddrinfo(socket.gethostname(), None, socket.AF_INET):
            ip = info[4][0]
            if ip and not ip.startswith("127."):
                return ip
    except OSError:
        pass
    return "127.0.0.1"


def _qr_svg(text: str) -> str:
    qr = QrCode.encode_text(text, QrCode.Ecc.MEDIUM)
    border = 2
    size = qr.get_size() + border * 2
    parts = [
        f'<svg xmlns="http://www.w3.org/2000/svg" width="{size}" height="{size}" '
        f'viewBox="0 0 {size} {size}" shape-rendering="crispEdges">',
        f'<rect width="{size}" height="{size}" fill="#ffffff"/>',
        '<path fill="#000000" d="',
    ]
    for y in range(qr.get_size()):
        for x in range(qr.get_size()):
            if qr.get_module(x, y):
                parts.append(f"M{x + border},{y + border}h1v1h-1z")
    parts.append('"/></svg>')
    return "".join(parts)


def _entity_payload(item: dict[str, Any]) -> dict[str, Any]:
    entity_id = str(item.get("entity_id", ""))
    attrs = item.get("attributes") or {}
    domain = entity_id.split(".", 1)[0]
    name = attrs.get("friendly_name") or entity_id.split(".", 1)[-1]
    return {
        "entity_id": entity_id,
        "name": str(name),
        "domain": domain,
        "state": str(item.get("state", "")),
        "unit": attrs.get("unit_of_measurement"),
        "available": str(item.get("state", "")) != "unavailable",
    }


def _normalize_items(raw: Any) -> list[dict[str, Any]]:
    """Validate a panel item list and give every item a stable id."""
    if not isinstance(raw, list):
        return []
    result: list[dict[str, Any]] = []
    seen_entities: set[str] = set()
    seen_templates: set[str] = set()
    template_count = 0

    for entry in raw:
        if not isinstance(entry, dict):
            continue
        kind = entry.get("type")
        if kind == "entity":
            entity_id = str(entry.get("entity_id") or "").strip()
            domain = entity_id.split(".", 1)[0]
            if not entity_id or domain not in ALLOWED_DOMAINS:
                continue
            if entity_id in seen_entities:
                continue
            seen_entities.add(entity_id)
            result.append(
                {
                    "id": f"e:{entity_id}",
                    "type": "entity",
                    "entity_id": entity_id,
                    "name": str(entry.get("name") or "").strip()[:80],
                    "icon": str(entry.get("icon") or "").strip()[:64],
                }
            )
        elif kind == "template":
            if template_count >= MAX_TEMPLATES:
                continue
            template = str(entry.get("template") or "").strip()
            if not template:
                continue
            template = template[:MAX_TEMPLATE_LEN]
            ident = str(entry.get("id") or "")
            if not ident.startswith("t:") or ident in seen_templates:
                ident = f"t:{secrets.token_hex(6)}"
            seen_templates.add(ident)
            template_count += 1
            result.append(
                {
                    "id": ident,
                    "type": "template",
                    "title": str(entry.get("title") or "").strip()[:80] or "Info",
                    "template": template,
                    "icon": str(entry.get("icon") or "").strip()[:64],
                }
            )
        if len(result) >= MAX_TILES:
            break
    return result


def _normalize_hotkeys(raw: Any) -> list[dict[str, Any]]:
    defaults = _default_hotkeys()
    if not isinstance(raw, list):
        return defaults
    result: list[dict[str, Any]] = []
    for index, default in enumerate(defaults):
        entry = raw[index] if index < len(raw) and isinstance(raw[index], dict) else {}
        key = str(entry.get("key") or default["key"]).strip().upper()
        if key not in HOTKEY_CODES:
            key = default["key"]
        entity_id = str(entry.get("entity_id") or "").strip()
        if entity_id.split(".", 1)[0] not in ALLOWED_DOMAINS:
            entity_id = ""
        action = str(entry.get("action") or "toggle")
        if action not in HOTKEY_ACTIONS:
            action = "toggle"
        result.append(
            {
                "id": default["id"],
                "key": key,
                "entity_id": entity_id,
                "action": action,
            }
        )
    for index, entry in enumerate(result):
        if not entry["entity_id"] and entry["key"] == f"F{13 + index}":
            entry["key"] = f"F{1 + index}"
    return result


def _service_for(entity_id: str, action: str = "toggle") -> tuple[str, str]:
    domain = entity_id.split(".", 1)[0]
    if domain in ("light", "switch", "fan", "input_boolean", "cover"):
        if action == "on":
            return domain, "turn_on"
        if action == "off":
            return domain, "turn_off"
        return domain, "toggle"
    if domain == "scene":
        return "scene", "turn_on"
    if domain == "script":
        return "script", "turn_on"
    if domain == "automation":
        if action == "on":
            return "automation", "turn_on"
        if action == "off":
            return "automation", "turn_off"
        return "automation", "toggle"
    if domain in ("button", "input_button"):
        return domain, "press"
    raise ValueError(f"Unsupported domain: {domain}")


class StateStore:
    def __init__(self) -> None:
        self.data: dict[str, Any] = {}
        self.load()

    def load(self) -> None:
        data: dict[str, Any] = {}
        try:
            raw = STATE_FILE.read_text("utf-8")
            parsed = json.loads(raw)
            if isinstance(parsed, dict):
                data = parsed
        except FileNotFoundError:
            pass
        except Exception:
            decky.logger.exception("Failed to read plugin state")

        data.setdefault("ha_url", "")
        data.setdefault("token", "")
        data.setdefault("lang", "en")
        if data["lang"] not in SUPPORTED_LANGS:
            data["lang"] = "en"
        data.setdefault("tile_size", "normal")
        if data["tile_size"] not in SUPPORTED_SIZES:
            data["tile_size"] = "normal"
        data.setdefault("view", "list")
        if data["view"] not in SUPPORTED_VIEWS:
            data["view"] = "list"
        data.setdefault("press_count", 0)
        try:
            data["press_count"] = max(0, int(data["press_count"]))
        except (TypeError, ValueError):
            data["press_count"] = 0
        data["hotkeys"] = _normalize_hotkeys(data.get("hotkeys"))
        data.setdefault("pair_key", secrets.token_urlsafe(18))

        # Migrate the old flat entity list to ordered panel items.
        if not isinstance(data.get("items"), list):
            legacy = data.get("selected")
            legacy_items: list[dict[str, Any]] = []
            if isinstance(legacy, list):
                legacy_items = [
                    {"type": "entity", "entity_id": value}
                    for value in legacy
                    if isinstance(value, str)
                ]
            data["items"] = legacy_items
        data["items"] = _normalize_items(data["items"])
        data.pop("selected", None)

        self.data = data
        self.save()

    def save(self) -> None:
        try:
            SETTINGS_DIR.mkdir(parents=True, exist_ok=True)
            tmp = STATE_FILE.with_name(STATE_FILE.name + ".tmp")
            tmp.write_text(json.dumps(self.data, indent=2), "utf-8")
            try:
                os.chmod(SETTINGS_DIR, 0o700)
                os.chmod(tmp, 0o600)
                os.chown(tmp, 1000, 1000)
            except OSError:
                pass
            os.replace(tmp, STATE_FILE)
            try:
                os.chmod(STATE_FILE, 0o600)
                os.chown(STATE_FILE, 1000, 1000)
                os.chown(SETTINGS_DIR, 1000, 1000)
            except OSError:
                pass
        except Exception:
            decky.logger.exception("Failed to save plugin state")

    @property
    def configured(self) -> bool:
        return bool(self.data.get("ha_url") and self.data.get("token"))

    @property
    def pair_key(self) -> str:
        return str(self.data["pair_key"])

    @property
    def items(self) -> list[dict[str, Any]]:
        raw = self.data.get("items", [])
        return raw if isinstance(raw, list) else []

    @property
    def tile_size(self) -> str:
        value = str(self.data.get("tile_size", "normal"))
        return value if value in SUPPORTED_SIZES else "normal"

    @property
    def view(self) -> str:
        value = str(self.data.get("view", "list"))
        return value if value in SUPPORTED_VIEWS else "list"

    @property
    def press_count(self) -> int:
        try:
            return max(0, int(self.data.get("press_count", 0)))
        except (TypeError, ValueError):
            return 0

    @property
    def hotkeys(self) -> list[dict[str, Any]]:
        raw = self.data.get("hotkeys", [])
        return raw if isinstance(raw, list) else []


class HomeAssistant:
    def __init__(self, plugin: "Plugin") -> None:
        self.plugin = plugin

    async def _request(
        self,
        method: str,
        url: str,
        token: str,
        path: str,
        payload: dict[str, Any] | None = None,
        parse_json: bool = True,
    ) -> Any:
        headers = {"Authorization": f"Bearer {token}"}
        timeout = aiohttp.ClientTimeout(total=REQUEST_TIMEOUT)
        try:
            async with self.plugin.session.request(
                method,
                f"{url}{path}",
                json=payload,
                headers=headers,
                timeout=timeout,
            ) as response:
                text = await response.text()
                if response.status == 401:
                    raise HAError("Invalid or expired Home Assistant token", "ha_auth")
                if response.status >= 400:
                    detail = " ".join(text.strip().split())[:200]
                    message = f"Home Assistant returned HTTP {response.status}"
                    if detail:
                        message = f"{message}: {detail}"
                    raise HAError(message, "ha_status")
                if not text:
                    return None
                if not parse_json:
                    return text
                try:
                    return json.loads(text)
                except ValueError as exc:
                    raise HAError(
                        "Invalid response from Home Assistant", "ha_bad_response"
                    ) from exc
        except HAError:
            raise
        except asyncio.TimeoutError as exc:
            raise HAError("Home Assistant did not respond (timeout)", "ha_timeout") from exc
        except aiohttp.ClientError as exc:
            raise HAError(
                f"Cannot reach Home Assistant: {exc}", "ha_unreachable"
            ) from exc

    async def verify(self, url: str, token: str) -> None:
        await self._request("GET", url, token, "/api/")

    async def states(self, url: str, token: str) -> list[dict[str, Any]]:
        data = await self._request("GET", url, token, "/api/states")
        if not isinstance(data, list):
            raise HAError("Invalid entity list from Home Assistant", "ha_bad_response")
        return data

    async def render_template(self, template: str) -> str:
        store = self.plugin.store
        text = await self._request(
            "POST",
            store.data["ha_url"],
            store.data["token"],
            "/api/template",
            {"template": template},
            parse_json=False,
        )
        return str(text or "").strip()[:4000]

    async def call_service(self, entity_id: str, action: str = "toggle") -> None:
        store = self.plugin.store
        domain, service = _service_for(entity_id, action)
        await self._request(
            "POST",
            store.data["ha_url"],
            store.data["token"],
            f"/api/services/{domain}/{service}",
            {"entity_id": entity_id},
        )


class HotkeyListener(threading.Thread):
    """Reads key presses from /dev/input without grabbing the devices."""

    def __init__(self, plugin: "Plugin") -> None:
        super().__init__(daemon=True, name="DomusHotkeys")
        self.plugin = plugin
        self.stop_event = threading.Event()
        self.fds: list[int] = []

    def stop(self) -> None:
        self.stop_event.set()

    def _scan(self, fds: dict[int, str], initial: bool = False) -> None:
        known = set(fds.values())
        for path in glob.glob("/dev/input/event*"):
            if path in known:
                continue
            try:
                fds[os.open(path, os.O_RDONLY | os.O_NONBLOCK)] = path
            except OSError:
                continue
            if not initial:
                decky.logger.info("Domus: input device added: %s", path)
        self.fds = list(fds)
        self.plugin.hotkeys_ready = bool(fds)
        self.plugin.hotkeys_error = "" if fds else "No read access to /dev/input"
        if initial:
            if fds:
                decky.logger.info("Domus: hotkey listener on %s input devices", len(fds))
            else:
                decky.logger.warning("Domus: cannot read /dev/input; hotkeys disabled")

    def run(self) -> None:
        event_struct = struct.Struct("llHHi")
        event_size = event_struct.size
        fds: dict[int, str] = {}
        try:
            self._scan(fds, initial=True)
            last_scan = time.monotonic()
            while not self.stop_event.is_set():
                now = time.monotonic()
                if now - last_scan >= 2.0:
                    self._scan(fds)
                    last_scan = now
                if fds:
                    try:
                        ready, _, _ = select.select(list(fds), [], [], 0.5)
                    except OSError:
                        break
                else:
                    ready = []
                    self.stop_event.wait(0.5)
                for fd in ready:
                    try:
                        data = os.read(fd, event_size * 64)
                    except BlockingIOError:
                        continue
                    except OSError:
                        path = fds.pop(fd, None)
                        try:
                            os.close(fd)
                        except OSError:
                            pass
                        if path:
                            decky.logger.info("Domus: input device closed: %s", path)
                        continue
                    for offset in range(0, len(data) - event_size + 1, event_size):
                        try:
                            _, _, kind, code, value = event_struct.unpack_from(
                                data, offset
                            )
                        except struct.error:
                            break
                        if kind == 1 and value == 1:
                            name = KEY_NAMES.get(code)
                            if name:
                                self.plugin.last_key = name
                                self.plugin.last_key_at = time.monotonic()
                                self.plugin.on_hotkey(name)
        finally:
            for fd in list(fds):
                try:
                    os.close(fd)
                except OSError:
                    pass


class Plugin:
    # -- Decky lifecycle -----------------------------------------------------

    async def _main(self) -> None:
        self.loop = asyncio.get_event_loop()
        self.store = StateStore()
        self.session = aiohttp.ClientSession(trust_env=False)
        self.ha = HomeAssistant(self)
        self._states_cache: dict[str, dict[str, Any]] = {}
        self._qr_cache: tuple[str, str] | None = None
        self._last_hotkey: dict[str, float] = {}
        self.hotkeys_ready = False
        self.hotkeys_error = ""
        self.last_key = ""
        self.last_key_at = 0.0
        self.hotkey_listener = HotkeyListener(self)
        self.hotkey_listener.start()
        self.port = PAIR_PORT
        self.runner: web.AppRunner | None = None

        app = self._build_app()
        for port in range(PAIR_PORT, PAIR_PORT + PORT_TRIES):
            runner = web.AppRunner(app)
            try:
                await runner.setup()
                site = web.TCPSite(runner, "0.0.0.0", port)
                await site.start()
            except OSError:
                await runner.cleanup()
                continue
            self.runner = runner
            self.port = port
            decky.logger.info("Domus listening on port %s", port)
            break
        else:
            decky.logger.error("Domus: no free port for the pairing server")

    async def _unload(self) -> None:
        if getattr(self, "hotkey_listener", None) is not None:
            self.hotkey_listener.stop()
        if getattr(self, "runner", None) is not None:
            await self.runner.cleanup()
            self.runner = None
        if getattr(self, "session", None) is not None:
            await self.session.close()

    async def _uninstall(self) -> None:
        pass

    async def _migration(self) -> None:
        """Move the state of the pre-rename HA Touch plugin, if present."""
        old_state = os.path.join(
            decky.DECKY_HOME, "settings", "ha-touch", "state.json"
        )
        if os.path.exists(old_state) and not STATE_FILE.exists():
            try:
                SETTINGS_DIR.mkdir(parents=True, exist_ok=True)
                try:
                    os.chmod(SETTINGS_DIR, 0o700)
                except OSError:
                    pass
                decky.logger.info("Migrating state from HA Touch")
                decky.migrate_settings(old_state)
                # The old path held the HA token; do not leave a second copy.
                if os.path.exists(old_state):
                    os.remove(old_state)
                old_dir = os.path.dirname(old_state)
                try:
                    os.rmdir(old_dir)
                except OSError:
                    pass
            except Exception:
                decky.logger.exception("State migration from HA Touch failed")

    # -- frontend API -------------------------------------------------------

    async def get_snapshot(self) -> dict[str, Any]:
        return {
            "pairing": await self._pairing_payload(),
            "items": await self._render_items(),
            "settings": {
                "tile_size": self.store.tile_size,
                "view": self.store.view,
            },
        }

    async def press_entity(self, entity_id: str) -> list[dict[str, Any]]:
        if entity_id.split(".", 1)[0] not in ALLOWED_DOMAINS:
            raise ValueError("Unsupported entity")
        await self.ha.call_service(entity_id)
        self._count_press()
        return await self._render_items()

    def _count_press(self) -> None:
        self.store.data["press_count"] = self.store.press_count + 1
        self.store.save()

    async def refresh(self) -> list[dict[str, Any]]:
        return await self._render_items()

    async def clear_config(self) -> dict[str, Any]:
        self.store.data["ha_url"] = ""
        self.store.data["token"] = ""
        self.store.data["items"] = []
        self.store.save()
        self._states_cache.clear()
        return await self._pairing_payload()

    def on_hotkey(self, key: str) -> None:
        if not self.store.configured:
            return
        entry = next(
            (
                hotkey
                for hotkey in self.store.hotkeys
                if hotkey.get("key") == key and hotkey.get("entity_id")
            ),
            None,
        )
        if not entry:
            return
        now = time.monotonic()
        if now - self._last_hotkey.get(key, 0.0) < 0.45:
            return
        self._last_hotkey[key] = now
        if self.loop and self.loop.is_running():
            asyncio.run_coroutine_threadsafe(self._trigger_hotkey(entry), self.loop)

    async def _trigger_hotkey(self, entry: dict[str, Any]) -> None:
        entity_id = str(entry.get("entity_id") or "")
        action = str(entry.get("action") or "toggle")
        if not entity_id:
            return
        try:
            await self.ha.call_service(entity_id, action)
            self._count_press()
            decky.logger.info("Domus: hotkey %s -> %s", entry.get("key"), entity_id)
        except Exception as exc:
            decky.logger.warning("Domus: hotkey failed: %s", exc)

    # -- helpers ------------------------------------------------------------

    async def _pairing_payload(self) -> dict[str, Any]:
        ha_url = str(self.store.data.get("ha_url") or "")
        ip = _detect_lan_ip(ha_url)
        url = f"http://{ip}:{self.port}/?k={self.store.pair_key}"
        if self._qr_cache is None or self._qr_cache[0] != url:
            self._qr_cache = (url, _qr_svg(url))
        return {
            "url": url,
            "qr_svg": self._qr_cache[1],
            "configured": self.store.configured,
            "selected": len(self.store.items),
            "port": self.port,
            "version": VERSION,
            "lang": str(self.store.data.get("lang", "en")),
        }

    async def _fetch_states(self) -> None:
        store = self.store
        if not store.configured:
            return
        data = await self.ha.states(store.data["ha_url"], store.data["token"])
        self._states_cache = {
            item["entity_id"]: item
            for item in data
            if isinstance(item, dict) and isinstance(item.get("entity_id"), str)
        }

    async def _render_items(self) -> list[dict[str, Any]]:
        items = self.store.items
        if not items:
            return []
        try:
            await self._fetch_states()
        except Exception as exc:
            decky.logger.warning("Domus: entity states not refreshed: %s", exc)

        rendered: list[dict[str, Any]] = []
        templates: list[tuple[int, dict[str, Any]]] = []
        for definition in items:
            if definition.get("type") == "entity":
                entity_id = str(definition.get("entity_id", ""))
                item = self._states_cache.get(entity_id)
                if item is None:
                    payload = {
                        "entity_id": entity_id,
                        "name": entity_id.split(".", 1)[-1].replace("_", " "),
                        "domain": entity_id.split(".", 1)[0],
                        "state": "unknown",
                        "unit": None,
                        "available": False,
                    }
                else:
                    payload = _entity_payload(item)
                custom_name = str(definition.get("name") or "").strip()
                if custom_name:
                    payload["name"] = custom_name
                payload.update(
                    {
                        "id": definition.get("id"),
                        "type": "entity",
                        "icon": definition.get("icon") or "",
                    }
                )
                rendered.append(payload)
            elif definition.get("type") == "template":
                index = len(rendered)
                rendered.append(
                    {
                        "id": definition.get("id"),
                        "type": "template",
                        "title": definition.get("title", "Info"),
                        "text": "",
                        "error": None,
                        "icon": definition.get("icon") or "",
                    }
                )
                templates.append((index, definition))

        if templates:
            results = await asyncio.gather(
                *(
                    self.ha.render_template(str(definition.get("template", "")))
                    for _, definition in templates
                ),
                return_exceptions=True,
            )
            for (index, _), result in zip(templates, results):
                if isinstance(result, Exception):
                    rendered[index]["error"] = str(result)
                else:
                    rendered[index]["text"] = result
        return rendered

    # -- HTTP server --------------------------------------------------------

    def _build_app(self) -> web.Application:
        app = web.Application(middlewares=[self._security_headers, self._require_key])
        app.router.add_get("/", self._handle_index)
        app.router.add_get("/app.js", self._handle_asset)
        app.router.add_get("/style.css", self._handle_asset)
        app.router.add_get("/locales.js", self._handle_locales)
        app.router.add_get("/icons.js", self._handle_icons)
        app.router.add_get("/assets/{name}", self._handle_asset_file)
        app.router.add_get("/api/ping", self._handle_ping)
        app.router.add_get("/api/status", self._handle_status)
        app.router.add_get("/api/entities", self._handle_entities)
        app.router.add_get("/api/states", self._handle_states)
        app.router.add_post("/api/config", self._handle_config)
        app.router.add_post("/api/items", self._handle_items)
        app.router.add_post("/api/settings", self._handle_settings)
        app.router.add_post("/api/template/preview", self._handle_template_preview)
        app.router.add_post("/api/hotkeys", self._handle_hotkeys)
        app.router.add_post("/api/selection", self._handle_selection)
        app.router.add_post("/api/press", self._handle_press)
        app.router.add_post("/api/disconnect", self._handle_disconnect)
        app.router.add_post("/api/lang", self._handle_lang)
        return app

    @web.middleware
    async def _security_headers(
        self, request: web.Request, handler: Any
    ) -> web.StreamResponse:
        response = await handler(request)
        response.headers["X-Content-Type-Options"] = "nosniff"
        response.headers["Referrer-Policy"] = "no-referrer"
        if request.path == "/":
            response.headers["Cache-Control"] = "no-store"
            response.headers["X-Frame-Options"] = "DENY"
            response.headers["Content-Security-Policy"] = (
                "default-src 'self'; img-src 'self' data:; style-src 'self'; "
                "script-src 'self'; connect-src 'self'; base-uri 'none'; "
                "form-action 'none'; frame-ancestors 'none'"
            )
        elif request.path.startswith("/api/"):
            response.headers["Cache-Control"] = "no-store"
        return response

    @web.middleware
    async def _require_key(self, request: web.Request, handler: Any) -> web.StreamResponse:
        if request.path.startswith("/api/") and request.path != "/api/ping":
            supplied = request.headers.get("X-Pair-Key") or request.query.get("k") or ""
            if not secrets.compare_digest(str(supplied), self.store.pair_key):
                return web.json_response(
                    {"error": "Invalid pairing key", "code": "pairing_key"}, status=403
                )
        return await handler(request)

    async def _handle_index(self, request: web.Request) -> web.StreamResponse:
        path = WEB_DIR / "index.html"
        if not path.exists():
            return web.Response(text="web/index.html missing", status=500)
        return web.FileResponse(path, headers={"Cache-Control": "no-cache"})

    async def _handle_asset(self, request: web.Request) -> web.StreamResponse:
        name = request.path.lstrip("/")
        path = WEB_DIR / name
        if not path.is_file():
            raise web.HTTPNotFound()
        return web.FileResponse(path, headers={"Cache-Control": "no-cache"})

    async def _handle_locales(self, request: web.Request) -> web.StreamResponse:
        path = PLUGIN_DIR / "src" / "locales.js"
        if not path.is_file():
            raise web.HTTPNotFound()
        return web.FileResponse(path, headers={"Cache-Control": "no-cache"})

    async def _handle_icons(self, request: web.Request) -> web.StreamResponse:
        path = PLUGIN_DIR / "src" / "icons.js"
        if not path.is_file():
            raise web.HTTPNotFound()
        return web.FileResponse(path, headers={"Cache-Control": "no-cache"})

    async def _handle_asset_file(self, request: web.Request) -> web.StreamResponse:
        name = request.match_info.get("name", "")
        if "/" in name or "\\" in name or not name:
            raise web.HTTPNotFound()
        path = ASSETS_DIR / name
        if not path.is_file():
            raise web.HTTPNotFound()
        return web.FileResponse(path, headers={"Cache-Control": "no-cache"})

    async def _handle_ping(self, request: web.Request) -> web.StreamResponse:
        return web.json_response({"ok": True, "version": VERSION})

    async def _handle_status(self, request: web.Request) -> web.StreamResponse:
        return web.json_response(
            {
                "configured": self.store.configured,
                "ha_url": self.store.data.get("ha_url", ""),
                "items": self.store.items,
                "tile_size": self.store.tile_size,
                "view": self.store.view,
                "press_count": self.store.press_count,
                "hotkeys": self.store.hotkeys,
                "hotkeys_ready": self.hotkeys_ready,
                "hotkeys_error": self.hotkeys_error,
                "last_key": self.last_key,
                "max_tiles": MAX_TILES,
                "version": VERSION,
                "lang": str(self.store.data.get("lang", "en")),
            }
        )

    async def _handle_entities(self, request: web.Request) -> web.StreamResponse:
        if not self.store.configured:
            return web.json_response(
                {"error": "Home Assistant is not connected", "code": "not_configured"},
                status=409,
            )
        try:
            data = await self.ha.states(self.store.data["ha_url"], self.store.data["token"])
        except HAError as exc:
            return web.json_response({"error": str(exc), "code": exc.code}, status=502)

        entities = []
        for item in data:
            if not isinstance(item, dict):
                continue
            entity_id = str(item.get("entity_id", ""))
            if entity_id.split(".", 1)[0] not in ALLOWED_DOMAINS:
                continue
            entities.append(_entity_payload(item))

        entities.sort(
            key=lambda e: (
                DOMAIN_ORDER.get(e["domain"], 999),
                e["name"].lower(),
            )
        )
        return web.json_response({"entities": entities, "max_tiles": MAX_TILES})

    async def _handle_states(self, request: web.Request) -> web.StreamResponse:
        if not self.store.configured:
            return web.json_response(
                {"error": "Home Assistant is not connected", "code": "not_configured"},
                status=409,
            )
        return web.json_response({"items": await self._render_items()})

    async def _handle_config(self, request: web.Request) -> web.StreamResponse:
        try:
            body = await request.json()
        except Exception:
            return web.json_response(
                {"error": "Invalid request", "code": "invalid_request"}, status=400
            )
        if not isinstance(body, dict):
            return web.json_response(
                {"error": "Invalid request", "code": "invalid_request"}, status=400
            )

        try:
            url = _normalize_url(body.get("url"))
        except ValueError as exc:
            return web.json_response(
                {"error": str(exc), "code": "invalid_url"}, status=400
            )

        token = str(body.get("token") or "").strip()
        if not token:
            token = str(self.store.data.get("token") or "")
        if not token:
            return web.json_response(
                {"error": "Token is required", "code": "missing_token"}, status=400
            )

        try:
            await self.ha.verify(url, token)
        except HAError as exc:
            return web.json_response({"error": str(exc), "code": exc.code}, status=400)

        old_url = str(self.store.data.get("ha_url") or "")
        if old_url and old_url != url:
            self.store.data["items"] = []
        self.store.data["ha_url"] = url
        self.store.data["token"] = token
        self.store.save()
        self._states_cache.clear()

        count = 0
        try:
            data = await self.ha.states(url, token)
            count = sum(
                1
                for item in data
                if isinstance(item, dict)
                and str(item.get("entity_id", "")).split(".", 1)[0] in ALLOWED_DOMAINS
            )
        except HAError:
            pass
        return web.json_response({"ok": True, "entity_count": count})

    async def _handle_items(self, request: web.Request) -> web.StreamResponse:
        try:
            body = await request.json()
        except Exception:
            return web.json_response(
                {"error": "Invalid request", "code": "invalid_request"}, status=400
            )
        raw = body.get("items") if isinstance(body, dict) else None
        if not isinstance(raw, list):
            return web.json_response(
                {"error": "Invalid item list", "code": "invalid_items"}, status=400
            )
        if len(raw) > MAX_TILES:
            return web.json_response(
                {"error": f"At most {MAX_TILES} items", "code": "too_many"},
                status=400,
            )
        items = _normalize_items(raw)
        self.store.data["items"] = items
        self.store.save()
        return web.json_response({"ok": True, "items": items})

    async def _handle_settings(self, request: web.Request) -> web.StreamResponse:
        try:
            body = await request.json()
        except Exception:
            return web.json_response(
                {"error": "Invalid request", "code": "invalid_request"}, status=400
            )
        if not isinstance(body, dict):
            return web.json_response(
                {"error": "Invalid request", "code": "invalid_request"}, status=400
            )
        changed = False
        if "tile_size" in body:
            size = str(body.get("tile_size") or "")
            if size not in SUPPORTED_SIZES:
                return web.json_response(
                    {"error": "Unsupported size", "code": "invalid_size"}, status=400
                )
            self.store.data["tile_size"] = size
            changed = True
        if "view" in body:
            view = str(body.get("view") or "")
            if view not in SUPPORTED_VIEWS:
                return web.json_response(
                    {"error": "Unsupported view", "code": "invalid_view"}, status=400
                )
            self.store.data["view"] = view
            changed = True
        if not changed:
            return web.json_response(
                {"error": "Nothing to update", "code": "invalid_request"}, status=400
            )
        self.store.save()
        return web.json_response(
            {
                "ok": True,
                "tile_size": self.store.tile_size,
                "view": self.store.view,
            }
        )

    async def _handle_template_preview(self, request: web.Request) -> web.StreamResponse:
        if not self.store.configured:
            return web.json_response(
                {"error": "Home Assistant is not connected", "code": "not_configured"},
                status=409,
            )
        try:
            body = await request.json()
        except Exception:
            return web.json_response(
                {"error": "Invalid request", "code": "invalid_request"}, status=400
            )
        template = str(body.get("template") or "").strip() if isinstance(body, dict) else ""
        if not template:
            return web.json_response(
                {"error": "Template is required", "code": "missing_template"},
                status=400,
            )
        if len(template) > MAX_TEMPLATE_LEN:
            return web.json_response(
                {"error": "Template is too long", "code": "template_too_long"},
                status=400,
            )
        try:
            text = await self.ha.render_template(template)
        except HAError as exc:
            return web.json_response({"error": str(exc), "code": exc.code}, status=502)
        return web.json_response({"ok": True, "text": text})

    async def _handle_hotkeys(self, request: web.Request) -> web.StreamResponse:
        try:
            body = await request.json()
        except Exception:
            return web.json_response(
                {"error": "Invalid request", "code": "invalid_request"}, status=400
            )
        raw = body.get("hotkeys") if isinstance(body, dict) else None
        if not isinstance(raw, list):
            return web.json_response(
                {"error": "Invalid hotkey list", "code": "invalid_hotkeys"}, status=400
            )
        hotkeys = _normalize_hotkeys(raw)
        self.store.data["hotkeys"] = hotkeys
        self.store.save()
        return web.json_response({"ok": True, "hotkeys": hotkeys})

    async def _handle_selection(self, request: web.Request) -> web.StreamResponse:
        try:
            body = await request.json()
        except Exception:
            return web.json_response(
                {"error": "Invalid request", "code": "invalid_request"}, status=400
            )
        raw = body.get("entities") if isinstance(body, dict) else None
        if not isinstance(raw, list):
            return web.json_response(
                {"error": "Invalid entity list", "code": "invalid_selection"}, status=400
            )

        selected: list[str] = []
        for entity_id in raw:
            if not isinstance(entity_id, str):
                continue
            if entity_id.split(".", 1)[0] not in ALLOWED_DOMAINS:
                continue
            if entity_id not in selected:
                selected.append(entity_id)
        if len(selected) > MAX_TILES:
            return web.json_response(
                {"error": f"At most {MAX_TILES} entities", "code": "too_many"},
                status=400,
            )

        templates = [
            item
            for item in self.store.items
            if item.get("type") == "template"
        ]
        items = _normalize_items(
            [{"type": "entity", "entity_id": entity_id} for entity_id in selected]
            + templates
        )
        self.store.data["items"] = items
        self.store.save()
        return web.json_response(
            {
                "ok": True,
                "selected": selected,
                "items": items,
            }
        )

    async def _handle_press(self, request: web.Request) -> web.StreamResponse:
        try:
            body = await request.json()
        except Exception:
            return web.json_response(
                {"error": "Invalid request", "code": "invalid_request"}, status=400
            )
        entity_id = str(body.get("entity_id") or "") if isinstance(body, dict) else ""
        if not entity_id or entity_id.split(".", 1)[0] not in ALLOWED_DOMAINS:
            return web.json_response(
                {"error": "Invalid entity", "code": "invalid_entity"}, status=400
            )
        try:
            await self.ha.call_service(entity_id)
        except HAError as exc:
            return web.json_response({"error": str(exc), "code": exc.code}, status=502)
        except ValueError as exc:
            return web.json_response(
                {"error": str(exc), "code": "unsupported_domain"}, status=400
            )
        self._count_press()
        return web.json_response({"ok": True, "items": await self._render_items()})

    async def _handle_lang(self, request: web.Request) -> web.StreamResponse:
        try:
            body = await request.json()
        except Exception:
            return web.json_response(
                {"error": "Invalid request", "code": "invalid_request"}, status=400
            )
        lang = str(body.get("lang") or "") if isinstance(body, dict) else ""
        if lang not in SUPPORTED_LANGS:
            return web.json_response(
                {"error": "Unsupported language", "code": "invalid_language"}, status=400
            )
        self.store.data["lang"] = lang
        self.store.save()
        return web.json_response({"ok": True, "lang": lang})

    async def _handle_disconnect(self, request: web.Request) -> web.StreamResponse:
        self.store.data["ha_url"] = ""
        self.store.data["token"] = ""
        self.store.data["items"] = []
        self.store.save()
        self._states_cache.clear()
        return web.json_response({"ok": True})
