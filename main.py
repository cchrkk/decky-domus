"""Domus - Decky Loader backend.

Serves a small setup/remote page on the LAN (opened by scanning the QR shown in
the Decky panel) and proxies the selected entities to Home Assistant.

The page is reachable only with the pairing key embedded in the QR URL.  The
Home Assistant long-lived token is stored on the Deck, never returned by the
API and never sent to the phone.
"""

from __future__ import annotations

import asyncio
import json
import os
import secrets
import socket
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
REQUEST_TIMEOUT = 10
VERSION = "0.2.0"
SUPPORTED_LANGS = ("en", "it", "de", "fr", "es", "pt-BR")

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
        "available": str(item.get("state", "")) not in ("unavailable", "unknown"),
    }


def _service_for(entity_id: str) -> tuple[str, str]:
    domain = entity_id.split(".", 1)[0]
    if domain in ("light", "switch", "fan", "input_boolean", "cover"):
        return domain, "toggle"
    if domain == "scene":
        return "scene", "turn_on"
    if domain == "script":
        return "script", "turn_on"
    if domain == "automation":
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
        data.setdefault("selected", [])
        data.setdefault("lang", "en")
        if data["lang"] not in SUPPORTED_LANGS:
            data["lang"] = "en"
        data.setdefault("pair_key", secrets.token_urlsafe(18))
        if not isinstance(data["selected"], list):
            data["selected"] = []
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
            except OSError:
                pass
            os.replace(tmp, STATE_FILE)
            try:
                os.chmod(STATE_FILE, 0o600)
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
    def selected(self) -> list[str]:
        return [e for e in self.data.get("selected", []) if isinstance(e, str)]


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
                    raise HAError(
                        f"Home Assistant returned HTTP {response.status}", "ha_status"
                    )
                if not text:
                    return None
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

    async def call_service(self, entity_id: str) -> None:
        store = self.plugin.store
        domain, service = _service_for(entity_id)
        await self._request(
            "POST",
            store.data["ha_url"],
            store.data["token"],
            f"/api/services/{domain}/{service}",
            {"entity_id": entity_id},
        )


class Plugin:
    # -- Decky lifecycle -----------------------------------------------------

    async def _main(self) -> None:
        self.store = StateStore()
        self.session = aiohttp.ClientSession(trust_env=False)
        self.ha = HomeAssistant(self)
        self._states_cache: dict[str, dict[str, Any]] = {}
        self._qr_cache: tuple[str, str] | None = None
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
            "tiles": await self._tiles(),
        }

    async def press_entity(self, entity_id: str) -> list[dict[str, Any]]:
        if entity_id.split(".", 1)[0] not in ALLOWED_DOMAINS:
            raise ValueError("Unsupported entity")
        await self.ha.call_service(entity_id)
        return await self._tiles()

    async def refresh(self) -> list[dict[str, Any]]:
        return await self._tiles()

    async def clear_config(self) -> dict[str, Any]:
        self.store.data["ha_url"] = ""
        self.store.data["token"] = ""
        self.store.data["selected"] = []
        self.store.save()
        self._states_cache.clear()
        return await self._pairing_payload()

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
            "selected": len(self.store.selected),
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

    async def _tiles(self) -> list[dict[str, Any]]:
        selected = self.store.selected
        if not selected:
            return []
        try:
            await self._fetch_states()
        except Exception as exc:
            decky.logger.warning("Domus: entity states not refreshed: %s", exc)

        tiles: list[dict[str, Any]] = []
        for entity_id in selected:
            item = self._states_cache.get(entity_id)
            if item is None:
                tiles.append(
                    {
                        "entity_id": entity_id,
                        "name": entity_id.split(".", 1)[-1].replace("_", " "),
                        "domain": entity_id.split(".", 1)[0],
                        "state": "unknown",
                        "unit": None,
                        "available": False,
                    }
                )
            else:
                tiles.append(_entity_payload(item))
        return tiles

    # -- HTTP server --------------------------------------------------------

    def _build_app(self) -> web.Application:
        app = web.Application(middlewares=[self._security_headers, self._require_key])
        app.router.add_get("/", self._handle_index)
        app.router.add_get("/app.js", self._handle_asset)
        app.router.add_get("/style.css", self._handle_asset)
        app.router.add_get("/locales.js", self._handle_locales)
        app.router.add_get("/assets/{name}", self._handle_asset_file)
        app.router.add_get("/api/ping", self._handle_ping)
        app.router.add_get("/api/status", self._handle_status)
        app.router.add_get("/api/entities", self._handle_entities)
        app.router.add_get("/api/states", self._handle_states)
        app.router.add_post("/api/config", self._handle_config)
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
                "selected": self.store.selected,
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
        return web.json_response({"tiles": await self._tiles()})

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
            self.store.data["selected"] = []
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

        self.store.data["selected"] = selected
        self.store.save()
        return web.json_response({"ok": True, "selected": selected})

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
        return web.json_response({"ok": True, "tiles": await self._tiles()})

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
        self.store.data["selected"] = []
        self.store.save()
        self._states_cache.clear()
        return web.json_response({"ok": True})
