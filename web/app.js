import { LANGUAGES, LOCALES } from "./locales.js";

(() => {
  "use strict";

  const $ = (id) => document.getElementById(id);
  const params = new URLSearchParams(location.search);
  let key = params.get("k") || "";

  if (key) {
    localStorage.setItem("domusKey", key);
    history.replaceState(null, "", location.pathname);
  } else {
    key =
      localStorage.getItem("domusKey") ||
      localStorage.getItem("haTouchKey") ||
      "";
    if (key) localStorage.setItem("domusKey", key);
  }

  const DOMAIN_CODES = {
    light: "LT",
    switch: "SW",
    fan: "FN",
    input_boolean: "HB",
    cover: "CV",
    scene: "SC",
    script: "SR",
    automation: "AU",
    button: "BT",
    input_button: "IB",
  };

  const LOCALE_TAGS = {
    en: "en-GB",
    it: "it-IT",
    de: "de-DE",
    fr: "fr-FR",
    es: "es-ES",
    "pt-BR": "pt-BR",
  };

  const state = {
    lang: "en",
    conn: { mode: "idle", key: null },
    entities: [],
    selected: new Set(),
    filter: "all",
    tiles: [],
    configured: false,
    max: 60,
    polling: null,
    busy: false,
  };

  let bannerTimer = null;
  let toastTimer = null;

  function t(key, vars) {
    const dict = LOCALES[state.lang] || LOCALES.en;
    let text = dict[key] ?? LOCALES.en[key] ?? key;
    if (vars) {
      for (const [name, value] of Object.entries(vars)) {
        text = text.split(`{${name}}`).join(String(value));
      }
    }
    return text;
  }

  function domainLabel(domain) {
    const key = `domain.${domain}`;
    const dict = LOCALES[state.lang] || LOCALES.en;
    return dict[key] ?? LOCALES.en[key] ?? domain;
  }

  function apiError(data, status) {
    const code = data && data.code;
    const dict = LOCALES[state.lang] || LOCALES.en;
    if (code && dict[`error.${code}`]) return t(`error.${code}`);
    if (data && data.error) return data.error;
    return t("error.generic", { status });
  }

  async function api(path, options = {}) {
    const response = await fetch(path, {
      method: options.method || "GET",
      headers: {
        "Content-Type": "application/json",
        "X-Pair-Key": key,
      },
      body: options.body ? JSON.stringify(options.body) : undefined,
      cache: "no-store",
    });
    let data = null;
    try {
      data = await response.json();
    } catch (_) {
      /* non-JSON response */
    }
    if (!response.ok) {
      const error = new Error(apiError(data, response.status));
      error.status = response.status;
      error.code = data && data.code;
      throw error;
    }
    return data || {};
  }

  function show(section) {
    ["noKey", "setup", "picker", "panel"].forEach((id) => {
      $(id).hidden = id !== section;
    });
    window.scrollTo({ top: 0, behavior: "instant" });
  }

  function setConn(mode, key) {
    state.conn = { mode, key: key || null };
    const el = $("conn");
    el.dataset.state = mode;
    $("connText").textContent = key
      ? t(key)
      : mode === "ok"
        ? t("conn.online")
        : mode === "err"
          ? t("conn.offline")
          : t("conn.deck");
  }

  function banner(message) {
    const el = $("banner");
    el.textContent = message;
    el.hidden = false;
    clearTimeout(bannerTimer);
    bannerTimer = setTimeout(() => {
      el.hidden = true;
    }, 7000);
  }

  function toast(message, isError) {
    const el = $("toast");
    el.textContent = message;
    el.classList.toggle("err", Boolean(isError));
    el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      el.hidden = true;
    }, 3200);
  }

  function isOn(tile) {
    return tile.state === "on" || tile.state === "open" || tile.state === "playing";
  }

  function stateLabel(tile) {
    if (!tile.available) return t("state.unavailable");
    switch (tile.domain) {
      case "light":
      case "switch":
      case "fan":
      case "input_boolean":
        return tile.state === "on" ? t("state.on") : t("state.off");
      case "cover":
        if (tile.state === "open") return t("state.open");
        if (tile.state === "closed") return t("state.closed");
        return tile.state;
      case "scene":
        return t("state.activate");
      case "script":
        return t("state.run");
      case "automation":
        return tile.state === "on" ? t("state.enabled") : t("state.disabled");
      case "button":
      case "input_button":
        return t("state.press");
      default:
        return tile.state;
    }
  }

  function updateTokenPlaceholder() {
    $("haToken").placeholder = state.configured
      ? t("setup.tokenSaved")
      : "eyJhbGciOi...";
  }

  function updateCount() {
    $("selCount").textContent = `${state.selected.size}/${state.max}`;
  }

  function buildLanguageSelect() {
    const select = $("langSelect");
    select.textContent = "";
    for (const lang of LANGUAGES) {
      const option = document.createElement("option");
      option.value = lang.code;
      option.textContent = lang.name;
      select.appendChild(option);
    }
  }

  function renderChips() {
    const wrap = $("chips");
    wrap.textContent = "";
    const counts = new Map();
    for (const entity of state.entities) {
      counts.set(entity.domain, (counts.get(entity.domain) || 0) + 1);
    }

    const makeChip = (value, label, count) => {
      const chip = document.createElement("button");
      chip.type = "button";
      chip.className = "chip";
      chip.dataset.active = String(state.filter === value);
      chip.textContent = `${label} ${count}`;
      chip.addEventListener("click", () => {
        state.filter = value;
        renderChips();
        renderEntities();
      });
      wrap.appendChild(chip);
    };

    makeChip("all", t("picker.all"), state.entities.length);
    for (const [domain, count] of counts) {
      makeChip(domain, domainLabel(domain), count);
    }
  }

  function renderEntities() {
    const wrap = $("entityList");
    wrap.textContent = "";
    const query = $("search").value.trim().toLowerCase();

    const visible = state.entities.filter((entity) => {
      if (state.filter !== "all" && entity.domain !== state.filter) return false;
      if (!query) return true;
      return (
        entity.name.toLowerCase().includes(query) ||
        entity.entity_id.toLowerCase().includes(query)
      );
    });

    if (!visible.length) {
      const empty = document.createElement("p");
      empty.className = "empty-inline";
      empty.textContent = t("picker.empty");
      wrap.appendChild(empty);
      return;
    }

    let lastDomain = "";
    for (const entity of visible) {
      if (entity.domain !== lastDomain) {
        lastDomain = entity.domain;
        const head = document.createElement("div");
        head.className = "domain-head";
        head.textContent = domainLabel(entity.domain);
        wrap.appendChild(head);
      }

      const label = document.createElement("label");
      label.className = "entity";

      const checkbox = document.createElement("input");
      checkbox.type = "checkbox";
      checkbox.checked = state.selected.has(entity.entity_id);
      checkbox.addEventListener("change", () => {
        if (checkbox.checked) {
          if (state.selected.size >= state.max) {
            checkbox.checked = false;
            toast(t("picker.max", { max: state.max }), true);
            return;
          }
          state.selected.add(entity.entity_id);
        } else {
          state.selected.delete(entity.entity_id);
        }
        updateCount();
      });

      const text = document.createElement("span");
      text.className = "e-text";
      const name = document.createElement("span");
      name.className = "e-name";
      name.textContent = entity.name;
      const meta = document.createElement("span");
      meta.className = "e-meta";
      meta.textContent = `${entity.entity_id} · ${entity.state}`;
      text.append(name, meta);

      label.append(checkbox, text);
      wrap.appendChild(label);
    }
  }

  function renderTiles() {
    const wrap = $("tiles");
    wrap.textContent = "";

    if (!state.tiles.length) {
      const empty = document.createElement("div");
      empty.className = "empty";
      const text = document.createElement("p");
      text.textContent = t("panel.empty");
      const button = document.createElement("button");
      button.type = "button";
      button.className = "primary";
      button.textContent = t("panel.choose");
      button.addEventListener("click", openPicker);
      empty.append(text, button);
      wrap.appendChild(empty);
      $("panelSub").textContent = "";
      return;
    }

    for (const tile of state.tiles) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "tile";
      button.dataset.on = String(isOn(tile));
      button.dataset.id = tile.entity_id;
      button.disabled = !tile.available;

      const code = document.createElement("span");
      code.className = "tile-code";
      code.textContent = DOMAIN_CODES[tile.domain] || "··";

      const name = document.createElement("span");
      name.className = "tile-name";
      name.textContent = tile.name;

      const label = document.createElement("span");
      label.className = "tile-state";
      label.textContent = stateLabel(tile);

      button.append(code, name, label);
      button.addEventListener("click", () => pressTile(tile, button));
      wrap.appendChild(button);
    }

    const time = new Date().toLocaleTimeString(
      LOCALE_TAGS[state.lang] || "en-GB",
      { hour: "2-digit", minute: "2-digit" },
    );
    $("panelSub").textContent = t("panel.subtitle", {
      count: state.tiles.length,
      time,
    });
  }

  async function pressTile(tile, button) {
    if (state.busy) return;
    state.busy = true;
    button.classList.add("busy");
    try {
      const result = await api("/api/press", {
        method: "POST",
        body: { entity_id: tile.entity_id },
      });
      state.tiles = result.tiles || state.tiles;
      renderTiles();
      setConn("ok");
    } catch (error) {
      setConn("err");
      banner(error.message);
    } finally {
      state.busy = false;
    }
  }

  async function refreshStates(showErrors) {
    try {
      const data = await api("/api/states");
      state.tiles = data.tiles || [];
      renderTiles();
      setConn("ok");
    } catch (error) {
      setConn("err");
      if (showErrors) banner(error.message);
    }
  }

  function startPolling() {
    stopPolling();
    state.polling = setInterval(() => {
      if (document.visibilityState === "visible" && !$("panel").hidden) {
        refreshStates(false);
      }
    }, 5000);
  }

  function stopPolling() {
    if (state.polling) {
      clearInterval(state.polling);
      state.polling = null;
    }
  }

  async function openPanel() {
    if (!state.configured) {
      show("setup");
      return;
    }
    show("panel");
    await refreshStates(true);
    startPolling();
  }

  async function loadEntities() {
    const data = await api("/api/entities");
    state.entities = data.entities || [];
    state.max = data.max_tiles || state.max;
    renderChips();
    renderEntities();
    updateCount();
  }

  async function openPicker() {
    stopPolling();
    try {
      await loadEntities();
      show("picker");
      updateCount();
    } catch (error) {
      setConn("err");
      banner(error.message);
    }
  }

  async function refreshStatus() {
    const status = await api("/api/status");
    state.configured = Boolean(status.configured);
    state.max = status.max_tiles || state.max;
    state.selected = new Set(status.selected || []);
    $("haUrl").value = status.ha_url || "";
    $("disconnect").hidden = !state.configured;
    if (status.lang && LOCALES[status.lang] && status.lang !== state.lang) {
      setLanguage(status.lang, false);
    }
    updateTokenPlaceholder();
    return status;
  }

  function setLanguage(lang, persist = true) {
    state.lang = LOCALES[lang] ? lang : "en";
    if (persist) localStorage.setItem("domusLang", state.lang);
    document.documentElement.lang = state.lang;

    document.querySelectorAll("[data-i18n]").forEach((el) => {
      el.textContent = t(el.dataset.i18n);
    });
    document.querySelectorAll("[data-i18n-html]").forEach((el) => {
      el.innerHTML = t(el.dataset.i18nHtml);
    });
    document.querySelectorAll("[data-i18n-placeholder]").forEach((el) => {
      el.placeholder = t(el.dataset.i18nPlaceholder);
    });

    const select = $("langSelect");
    if (select) select.value = state.lang;
    const current = LANGUAGES.find((item) => item.code === state.lang);
    $("langBtn").textContent = state.lang === "pt-BR" ? "PT" : state.lang.toUpperCase();
    $("langBtn").title = current ? current.name : t("setup.languageLabel");

    setConn(state.conn.mode, state.conn.key);
    updateTokenPlaceholder();
    updateCount();
    renderChips();
    renderEntities();
    renderTiles();
  }

  async function applyLanguage(lang) {
    setLanguage(lang);
    try {
      await api("/api/lang", { method: "POST", body: { lang: state.lang } });
    } catch (_) {
      /* the local choice still applies; the Deck will sync next time */
    }
  }

  async function boot() {
    buildLanguageSelect();
    const stored =
      localStorage.getItem("domusLang") ||
      localStorage.getItem("haTouchLang") ||
      "en";
    setLanguage(LOCALES[stored] ? stored : "en", false);

    if (!key) {
      show("noKey");
      setConn("err", "conn.noQr");
      return;
    }

    try {
      const status = await refreshStatus();
      if (status.configured) {
        await openPanel();
      } else {
        show("setup");
      }
      setConn("ok");
    } catch (error) {
      setConn("err");
      if (error.status === 403) {
        show("noKey");
        setConn("err", "conn.noQr");
        return;
      }
      show("setup");
      banner(error.message);
    }
  }

  $("langBtn").addEventListener("click", () => {
    const index = LANGUAGES.findIndex((item) => item.code === state.lang);
    const next = LANGUAGES[(index + 1) % LANGUAGES.length];
    void applyLanguage(next.code);
  });

  $("langSelect").addEventListener("change", () => {
    void applyLanguage($("langSelect").value);
  });

  $("saveConfig").addEventListener("click", async () => {
    const url = $("haUrl").value.trim();
    const token = $("haToken").value.trim();

    if (!url) {
      banner(t("setup.errUrl"));
      return;
    }
    if (!token && !state.configured) {
      banner(t("setup.errToken"));
      return;
    }

    const button = $("saveConfig");
    const label = button.textContent;
    button.disabled = true;
    button.textContent = t("setup.checking");
    try {
      const result = await api("/api/config", {
        method: "POST",
        body: { url, token },
      });
      $("haToken").value = "";
      await refreshStatus();
      setConn("ok");
      toast(t("setup.connected", { count: result.entity_count }));
      await openPicker();
    } catch (error) {
      setConn("err");
      banner(error.message);
    } finally {
      button.disabled = false;
      button.textContent = label;
    }
  });

  $("openHa").addEventListener("click", () => {
    const url = $("haUrl").value.trim();
    if (!url) {
      banner(t("setup.errUrl"));
      return;
    }
    window.open(url, "_blank", "noopener");
  });

  $("disconnect").addEventListener("click", async () => {
    if (!confirm(t("setup.confirmDisconnect"))) return;
    try {
      await api("/api/disconnect", { method: "POST" });
      state.configured = false;
      state.selected = new Set();
      state.tiles = [];
      await refreshStatus();
      stopPolling();
      show("setup");
      toast(t("setup.disconnected"));
    } catch (error) {
      banner(error.message);
    }
  });

  $("search").addEventListener("input", renderEntities);

  $("saveSelection").addEventListener("click", async () => {
    try {
      await api("/api/selection", {
        method: "POST",
        body: { entities: Array.from(state.selected) },
      });
      toast(t("picker.saved"));
      await openPanel();
    } catch (error) {
      banner(error.message);
    }
  });

  $("toPanel").addEventListener("click", openPanel);
  $("toPicker").addEventListener("click", openPicker);
  $("toSetup").addEventListener("click", () => {
    stopPolling();
    show("setup");
  });

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible" && !$("panel").hidden) {
      refreshStates(false);
    }
  });

  boot();
})();
