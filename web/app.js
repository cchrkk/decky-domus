import { LANGUAGES, LOCALES } from "./locales.js";
import { DOMAIN_ICON, MDI_ICONS, MDI_NAMES } from "./icons.js";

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

  const HOTKEY_KEY_OPTIONS = [
    ...Array.from({ length: 12 }, (_, index) => `F${index + 1}`),
    ..."ABCDEFGHIJKLMNOPQRSTUVWXYZ".split(""),
    ..."1234567890".split(""),
    "SPACE",
    "ENTER",
    "TAB",
    "ESC",
    "BACKSPACE",
    "INSERT",
    "DELETE",
    "HOME",
    "END",
    "PAGEUP",
    "PAGEDOWN",
    "UP",
    "DOWN",
    "LEFT",
    "RIGHT",
  ];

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
    haUrl: "",
    version: "",
    panelCount: 0,
    templateCount: 0,
    pressCount: 0,
    entities: [],
    selected: new Set(),
    filter: "all",
    items: [],
    tiles: [],
    tileSize: "normal",
    view: "list",
    hotkeys: [],
    hotkeysReady: false,
    hotkeysError: "",
    lastKey: "",
    iconTarget: null,
    iconCurrent: "",
    editingTemplate: null,
    editingEntity: null,
    pickerReturn: "panel",
    configured: false,
    max: 60,
    polling: null,
    lastKeyPolling: null,
    busy: false,
  };

  let bannerTimer = null;
  let toastTimer = null;

  function iconSvg(name, size = 18) {
    const pathData =
      MDI_ICONS[name] ||
      MDI_ICONS["mdi:information-outline"] ||
      MDI_ICONS["mdi:home"];
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("width", String(size));
    svg.setAttribute("height", String(size));
    svg.setAttribute("fill", "currentColor");
    svg.setAttribute("aria-hidden", "true");
    const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
    path.setAttribute("d", pathData);
    svg.appendChild(path);
    return svg;
  }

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
    ["noKey", "setup", "picker", "panel", "editor", "hotkeys"].forEach((id) => {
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
    wrap.dataset.size = state.tileSize;

    if (!state.tiles.length) {
      const empty = document.createElement("div");
      empty.className = "empty";
      const text = document.createElement("p");
      text.textContent = t("panel.empty");
      const button = document.createElement("button");
      button.type = "button";
      button.className = "primary";
      button.textContent = t("panel.choose");
      button.addEventListener("click", () => openEditor());
      empty.append(text, button);
      wrap.appendChild(empty);
      $("panelSub").textContent = "";
      return;
    }

    for (const tile of state.tiles) {
      if (tile.type === "template") {
        const card = document.createElement("div");
        card.className = "info-card";
        if (tile.error) card.classList.add("info-error");
        const title = document.createElement("div");
        title.className = "info-title";
        title.appendChild(
          iconSvg(tile.icon || "mdi:information-outline", 14),
        );
        const titleText = document.createElement("span");
        titleText.textContent = tile.title || t("editor.template");
        title.appendChild(titleText);
        const body = document.createElement("div");
        body.className = "info-text";
        body.textContent = tile.error
          ? `${t("template.previewError")}: ${tile.error}`
          : tile.text || "";
        card.append(title, body);
        wrap.appendChild(card);
        continue;
      }

      const button = document.createElement("button");
      button.type = "button";
      button.className = "tile";
      button.dataset.on = String(isOn(tile));
      button.dataset.id = tile.entity_id;
      button.disabled = !tile.available;

      const icon = iconSvg(tile.icon || DOMAIN_ICON[tile.domain], 20);
      icon.classList.add("tile-icon");

      const name = document.createElement("span");
      name.className = "tile-name";
      name.textContent = tile.name;

      const label = document.createElement("span");
      label.className = "tile-state";
      label.textContent = stateLabel(tile);

      button.append(icon, name, label);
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
      state.tiles = result.items || state.tiles;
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
      state.tiles = data.items || [];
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
    stopLastKeyPolling();
  }

  function updateLastKey() {
    const lastKey = $("lastKey");
    if (!lastKey) return;
    lastKey.textContent = state.lastKey
      ? t("hotkeys.lastKey", { key: state.lastKey })
      : "";
    lastKey.hidden = !state.lastKey;
  }

  function stopLastKeyPolling() {
    if (state.lastKeyPolling) {
      clearInterval(state.lastKeyPolling);
      state.lastKeyPolling = null;
    }
  }

  function startLastKeyPolling() {
    stopLastKeyPolling();
    state.lastKeyPolling = setInterval(async () => {
      if (document.visibilityState !== "visible" || $("hotkeys").hidden) return;
      try {
        const status = await api("/api/status");
        state.lastKey = status.last_key || "";
        updateLastKey();
      } catch (_) {
        /* keep the previous key */
      }
    }, 2000);
  }

  async function openPanel() {
    if (!state.configured) {
      show("setup");
      return;
    }
    await refreshStatus();
    show("panel");
    await refreshStates(true);
    startPolling();
  }

  function goHome() {
    if (!key) {
      show("noKey");
      return;
    }
    if (state.configured) {
      void openPanel();
    } else {
      show("setup");
    }
  }

  async function loadEntities() {
    const data = await api("/api/entities");
    state.entities = data.entities || [];
    state.max = data.max_tiles || state.max;
    renderChips();
    renderEntities();
    updateCount();
  }

  async function openPicker(source = "panel") {
    state.pickerReturn = source;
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

  function entityLabel(entityId) {
    const raw = String(entityId || "");
    const entity = state.entities.find((entry) => entry.entity_id === raw);
    if (entity) return entity.name;
    const parts = raw.split(".");
    const name = parts.length > 1 ? parts.pop() : raw;
    return name.split("_").join(" ");
  }

  function renderItemsEditor() {
    const wrap = $("itemList");
    if (!wrap) return;
    wrap.textContent = "";
    $("itemCount").textContent = `${state.items.length}/${state.max}`;

    if (!state.items.length) {
      const empty = document.createElement("p");
      empty.className = "empty-inline";
      empty.textContent = t("editor.empty");
      wrap.appendChild(empty);
      return;
    }

    state.items.forEach((item, index) => {
      const row = document.createElement("div");
      row.className = "item-row";
      row.dataset.index = index;

      const handle = document.createElement("span");
      handle.className = "item-handle";
      handle.textContent = "≡";
      handle.title = t("editor.drag");
      handle.addEventListener("pointerdown", (event) =>
        startItemDrag(event, index, row),
      );

      const body = document.createElement("div");
      body.className = "item-body";
      const iconButton = document.createElement("button");
      iconButton.type = "button";
      iconButton.className = "item-icon";
      iconButton.title = t("icons.choose");
      const domain = item.type === "entity"
        ? String(item.entity_id || "").split(".", 1)[0]
        : "";
      iconButton.appendChild(
        iconSvg(
          item.icon || DOMAIN_ICON[domain] || "mdi:information-outline",
          18,
        ),
      );
      iconButton.addEventListener("click", () => openIconPicker(index));
      const name = document.createElement("span");
      name.className = "item-name";
      const meta = document.createElement("span");
      meta.className = "item-meta";

      if (item.type === "template") {
        name.textContent = item.title || t("editor.template");
        meta.textContent = String(item.template || "").slice(0, 120);
      } else {
        const entityId = String(item.entity_id || "");
        name.textContent = item.name || entityLabel(entityId);
        meta.textContent = entityId;
      }
      body.append(iconButton, name, meta);

      const actions = document.createElement("span");
      actions.className = "item-actions";
      const edit = document.createElement("button");
      edit.type = "button";
      edit.className = "icon-button";
      edit.title = t("editor.edit");
      edit.appendChild(iconSvg("mdi:pencil", 14));
      edit.addEventListener("click", () => {
        if (item.type === "template") {
          openTemplateEditor(index);
        } else {
          openNameEditor(index);
        }
      });
      const up = document.createElement("button");
      up.type = "button";
      up.className = "icon-button";
      up.textContent = "↑";
      up.title = t("editor.up");
      up.disabled = index === 0;
      up.addEventListener("click", () => moveItem(index, -1));
      const down = document.createElement("button");
      down.type = "button";
      down.className = "icon-button";
      down.textContent = "↓";
      down.title = t("editor.down");
      down.disabled = index === state.items.length - 1;
      down.addEventListener("click", () => moveItem(index, 1));
      const remove = document.createElement("button");
      remove.type = "button";
      remove.className = "icon-button danger-icon";
      remove.textContent = "×";
      remove.title = t("editor.remove");
      remove.addEventListener("click", () => removeItem(index));
      actions.append(edit, up, down, remove);

      row.append(handle, body, actions);
      wrap.appendChild(row);
    });
  }

  function renderIconGrid(query = "") {
    const grid = $("iconGrid");
    if (!grid) return;
    grid.textContent = "";
    const needle = query.trim().toLowerCase();

    const auto = document.createElement("button");
    auto.type = "button";
    auto.className = "icon-choice auto";
    auto.title = t("icons.auto");
    auto.setAttribute("aria-pressed", String(!state.iconCurrent));
    auto.appendChild(iconSvg("mdi:home-outline", 20));
    const autoLabel = document.createElement("span");
    autoLabel.textContent = t("icons.auto");
    auto.appendChild(autoLabel);
    auto.addEventListener("click", () => chooseIcon(""));
    grid.appendChild(auto);

    const names = MDI_NAMES.filter((name) =>
      name.slice(4).toLowerCase().includes(needle),
    );
    for (const name of names) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "icon-choice";
      button.title = name.slice(4);
      button.setAttribute("aria-pressed", String(name === state.iconCurrent));
      button.appendChild(iconSvg(name, 20));
      button.addEventListener("click", () => chooseIcon(name));
      grid.appendChild(button);
    }

    if (!names.length) {
      const empty = document.createElement("p");
      empty.className = "empty-inline";
      empty.textContent = t("icons.empty");
      grid.appendChild(empty);
    }
  }

  function openIconPicker(index) {
    state.iconTarget = index;
    state.iconCurrent = state.items[index]?.icon || "";
    $("iconSearch").value = "";
    renderIconGrid();
    $("iconPicker").hidden = false;
  }

  function closeIconPicker() {
    state.iconTarget = null;
    $("iconPicker").hidden = true;
  }

  function chooseIcon(name) {
    if (state.iconTarget === null) return;
    state.items[state.iconTarget].icon = name;
    renderItemsEditor();
    closeIconPicker();
    void saveLayout(true);
  }

  function moveItem(index, delta) {
    const target = index + delta;
    if (target < 0 || target >= state.items.length) return;
    const [moved] = state.items.splice(index, 1);
    state.items.splice(target, 0, moved);
    renderItemsEditor();
    void saveLayout(true);
  }

  let itemDrag = null;

  function startItemDrag(event, index, row) {
    if (event.button !== 0) return;
    event.preventDefault();
    itemDrag = { from: index, to: index, row };
    row.classList.add("dragging");
    window.addEventListener("pointermove", onItemDragMove);
    window.addEventListener("pointerup", endItemDrag, { once: true });
    window.addEventListener("pointercancel", endItemDrag, { once: true });
  }

  function onItemDragMove(event) {
    if (!itemDrag) return;
    const rows = [...$("itemList").querySelectorAll(".item-row")];
    let target = itemDrag.from;
    rows.forEach((row, index) => {
      const rect = row.getBoundingClientRect();
      if (event.clientY >= rect.top + rect.height / 2) target = index;
    });
    itemDrag.to = target;
    rows.forEach((row, index) => {
      row.classList.toggle(
        "drag-over",
        index === target && target !== itemDrag.from,
      );
    });
    const margin = 48;
    if (event.clientY < margin) window.scrollBy(0, -12);
    else if (event.clientY > window.innerHeight - margin) {
      window.scrollBy(0, 12);
    }
  }

  function endItemDrag() {
    if (!itemDrag) return;
    const { from, to } = itemDrag;
    $("itemList")
      .querySelectorAll(".item-row")
      .forEach((row) => row.classList.remove("dragging", "drag-over"));
    window.removeEventListener("pointermove", onItemDragMove);
    window.removeEventListener("pointerup", endItemDrag);
    window.removeEventListener("pointercancel", endItemDrag);
    itemDrag = null;
    if (to === from) return;
    const [moved] = state.items.splice(from, 1);
    state.items.splice(to, 0, moved);
    renderItemsEditor();
    void saveLayout(true);
  }

  function openTemplateEditor(index) {
    const item = state.items[index];
    if (!item || item.type !== "template") return;
    state.editingTemplate = index;
    $("templateTitle").value = item.title || "";
    $("templateText").value = item.template || "";
    $("templatePreview").classList.remove("info-error");
    $("templatePreview").textContent = t("template.previewEmpty");
    $("templateForm").hidden = false;
    $("addTemplate").dataset.i18n = "editor.saveChanges";
    $("addTemplate").textContent = t("editor.saveChanges");
    $("cancelTemplate").hidden = false;
    $("templateForm").scrollIntoView({ behavior: "smooth", block: "center" });
    $("templateTitle").focus();
  }

  function cancelTemplateEdit() {
    state.editingTemplate = null;
    $("templateTitle").value = "";
    $("templateText").value = "";
    $("templatePreview").classList.remove("info-error");
    $("templatePreview").textContent = t("template.previewEmpty");
    $("templateForm").hidden = true;
    $("addTemplate").dataset.i18n = "template.add";
    $("addTemplate").textContent = t("template.add");
    $("cancelTemplate").hidden = true;
  }

  function openNameEditor(index) {
    const item = state.items[index];
    if (!item || item.type !== "entity") return;
    state.editingEntity = index;
    $("itemName").value = item.name || "";
    $("itemEntityId").textContent = item.entity_id || "";
    $("nameEditor").hidden = false;
    $("itemName").focus();
  }

  function closeNameEditor() {
    state.editingEntity = null;
    $("nameEditor").hidden = true;
  }

  function saveItemName() {
    if (state.editingEntity === null) return;
    const item = state.items[state.editingEntity];
    if (!item) {
      closeNameEditor();
      return;
    }
    const name = $("itemName").value.trim();
    if (name) item.name = name;
    else delete item.name;
    closeNameEditor();
    renderItemsEditor();
    void saveLayout(true);
  }

  function removeItem(index) {
    state.items.splice(index, 1);
    renderItemsEditor();
    void saveLayout(true);
  }

  async function saveLayout(silent = false) {
    try {
      const data = await api("/api/items", {
        method: "POST",
        body: { items: state.items },
      });
      state.items = data.items || state.items;
      await refreshStatus();
      renderItemsEditor();
      if (!silent) toast(t("editor.saved"));
    } catch (error) {
      banner(error.message);
    }
  }

  async function openEditor() {
    if (!state.configured) {
      show("setup");
      return;
    }
    if (state.editingTemplate !== null) cancelTemplateEdit();
    if (!$("nameEditor").hidden) closeNameEditor();
    stopPolling();
    try {
      await refreshStatus();
      if (!state.entities.length) await loadEntities();
      show("editor");
      renderItemsEditor();
    } catch (error) {
      setConn("err");
      banner(error.message);
    }
  }

  async function previewTemplate() {
    const template = $("templateText").value.trim();
    if (!template) {
      banner(t("template.required"));
      return;
    }
    const output = $("templatePreview");
    output.classList.remove("info-error");
    output.textContent = "…";
    try {
      const data = await api("/api/template/preview", {
        method: "POST",
        body: { template },
      });
      output.textContent = data.text || t("template.previewEmpty");
    } catch (error) {
      output.classList.add("info-error");
      output.textContent = `${t("template.previewError")}: ${error.message}`;
    }
  }

  async function addTemplate() {
    const title = $("templateTitle").value.trim();
    const template = $("templateText").value.trim();
    if (!template) {
      banner(t("template.required"));
      return;
    }
    if (state.editingTemplate !== null) {
      const item = state.items[state.editingTemplate];
      if (item) {
        item.title = title;
        item.template = template;
      }
      cancelTemplateEdit();
      await saveLayout(true);
      toast(t("editor.saved"));
      return;
    }
    state.items.push({ type: "template", title, template });
    $("templateTitle").value = "";
    $("templateText").value = "";
    $("templatePreview").textContent = t("template.previewEmpty");
    $("templateForm").hidden = true;
    await saveLayout(true);
    toast(t("template.added"));
  }

  async function applySetting(payload) {
    try {
      const data = await api("/api/settings", { method: "POST", body: payload });
      state.tileSize = data.tile_size || state.tileSize;
      state.view = data.view || state.view;
      $("tileSize").value = state.tileSize;
      $("viewMode").value = state.view;
      renderTiles();
      toast(t("size.saved"));
    } catch (error) {
      banner(error.message);
      $("tileSize").value = state.tileSize;
      $("viewMode").value = state.view;
    }
  }

  function renderHotkeys() {
    const list = $("hotkeyList");
    if (!list) return;
    const status = $("hotkeyStatus");
    if (status) {
      status.textContent = state.hotkeysReady
        ? t("hotkeys.ready")
        : t("hotkeys.unavailable", { error: state.hotkeysError || "unknown" });
      status.classList.toggle("hotkey-warning", !state.hotkeysReady);
    }
    updateLastKey();

    list.textContent = "";
    const hotkeys = state.hotkeys.length
      ? state.hotkeys
      : Array.from({ length: 12 }, (_, index) => ({
          key: `F${1 + index}`,
          entity_id: "",
          action: "toggle",
        }));

    for (const hotkey of hotkeys) {
      const row = document.createElement("div");
      row.className = "hotkey-row";

      const key = document.createElement("select");
      key.className = "hotkey-key";
      const keyOptions = HOTKEY_KEY_OPTIONS.includes(hotkey.key)
        ? HOTKEY_KEY_OPTIONS
        : [hotkey.key, ...HOTKEY_KEY_OPTIONS];
      for (const name of keyOptions) {
        const option = document.createElement("option");
        option.value = name;
        option.textContent = name;
        key.appendChild(option);
      }
      key.value = hotkey.key || "F1";

      const entity = document.createElement("select");
      entity.className = "hotkey-entity";
      const none = document.createElement("option");
      none.value = "";
      none.textContent = t("hotkeys.none");
      entity.appendChild(none);
      const entities = [...state.entities].sort((a, b) =>
        a.name.localeCompare(b.name),
      );
      let found = false;
      for (const item of entities) {
        const option = document.createElement("option");
        option.value = item.entity_id;
        option.textContent = item.name;
        entity.appendChild(option);
        if (item.entity_id === hotkey.entity_id) found = true;
      }
      if (hotkey.entity_id && !found) {
        const option = document.createElement("option");
        option.value = hotkey.entity_id;
        option.textContent = hotkey.entity_id;
        entity.appendChild(option);
      }
      entity.value = hotkey.entity_id || "";

      const action = document.createElement("select");
      action.className = "hotkey-action";
      for (const name of ["toggle", "on", "off", "press"]) {
        const option = document.createElement("option");
        option.value = name;
        option.textContent = t(`hotkeys.${name}`);
        action.appendChild(option);
      }
      action.value = hotkey.action || "toggle";

      row.append(key, entity, action);
      list.appendChild(row);
    }
  }

  async function openHotkeys() {
    if (!state.configured) {
      show("setup");
      return;
    }
    stopPolling();
    try {
      await refreshStatus();
      if (!state.entities.length) await loadEntities();
      show("hotkeys");
      renderHotkeys();
      startLastKeyPolling();
    } catch (error) {
      setConn("err");
      banner(error.message);
    }
  }

  async function saveHotkeys() {
    const rows = [...$("hotkeyList").children];
    const hotkeys = rows.map((row) => ({
      key: row.querySelector(".hotkey-key").value,
      entity_id: row.querySelector(".hotkey-entity").value,
      action: row.querySelector(".hotkey-action").value,
    }));
    try {
      const data = await api("/api/hotkeys", {
        method: "POST",
        body: { hotkeys },
      });
      state.hotkeys = data.hotkeys || hotkeys;
      renderHotkeys();
      toast(t("hotkeys.saved"));
    } catch (error) {
      banner(error.message);
    }
  }

  async function refreshStatus() {
    const status = await api("/api/status");
    state.configured = Boolean(status.configured);
    state.max = status.max_tiles || state.max;
    state.items = status.items || [];
    state.selected = new Set(
      state.items
        .filter((item) => item.type === "entity")
        .map((item) => item.entity_id),
    );
    state.tileSize = status.tile_size || "normal";
    state.view = status.view || "list";
    state.hotkeys = status.hotkeys || state.hotkeys;
    state.hotkeysReady = Boolean(status.hotkeys_ready);
    state.hotkeysError = status.hotkeys_error || "";
    state.lastKey = status.last_key || "";
    $("haUrl").value = status.ha_url || "";
    state.haUrl = status.ha_url || "";
    state.version = status.version || "";
    state.pressCount = Number(status.press_count) || 0;
    const items = Array.isArray(status.items) ? status.items : [];
    state.panelCount = items.length;
    state.templateCount = items.filter((item) => item.type === "template").length;
    const version = $("version");
    if (version) {
      version.textContent = state.version ? `v${state.version}` : "";
      version.hidden = !state.version;
    }
    const diagnostics = $("diagnostics");
    if (diagnostics) {
      diagnostics.hidden = !state.configured;
      $("diagItems").textContent = String(state.panelCount);
      $("diagTemplates").textContent = String(state.templateCount);
      $("diagPresses").textContent = String(state.pressCount);
      $("diagVersion").textContent = state.version ? `v${state.version}` : "—";
    }
    $("tileSize").value = state.tileSize;
    $("viewMode").value = state.view;
    $("disconnect").hidden = !state.configured;
    $("setupToPanel").hidden = !state.configured;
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

    if ($("tileSize")) $("tileSize").value = state.tileSize;
    if ($("viewMode")) $("viewMode").value = state.view;
    setConn(state.conn.mode, state.conn.key);
    updateTokenPlaceholder();
    updateCount();
    renderChips();
    renderEntities();
    renderTiles();
    renderItemsEditor();
    renderHotkeys();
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
    const wasConfigured = state.configured;
    const urlChanged = state.haUrl !== url;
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
      if (wasConfigured && !urlChanged) {
        await openPanel();
      } else {
        await openPicker("panel");
      }
    } catch (error) {
      setConn("err");
      banner(error.message);
    } finally {
      button.disabled = false;
      button.textContent = label;
    }
  });

  $("setupToPanel").addEventListener("click", () => void openPanel());
  $("brandHome").addEventListener("click", goHome);
  $("brandHome").addEventListener("keydown", (event) => {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      goHome();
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
      state.items = [];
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
      const knownEntities = new Set(
        state.items
          .filter((item) => item.type === "entity")
          .map((item) => item.entity_id),
      );
      const items = [];
      for (const item of state.items) {
        if (item.type === "template") {
          items.push(item);
        } else if (state.selected.has(item.entity_id)) {
          items.push(item);
        }
      }
      for (const entityId of state.selected) {
        if (!knownEntities.has(entityId)) {
          items.push({ type: "entity", entity_id: entityId });
        }
      }
      await api("/api/items", { method: "POST", body: { items } });
      toast(t("picker.saved"));
      if (state.pickerReturn === "editor") {
        await openEditor();
      } else {
        await openPanel();
      }
    } catch (error) {
      banner(error.message);
    }
  });

  $("toPanel").addEventListener("click", openPanel);
  $("toPicker").addEventListener("click", () => openPicker("panel"));
  $("toEditor").addEventListener("click", openEditor);
  $("addEntities").addEventListener("click", () => openPicker("editor"));
  $("editorToPanel").addEventListener("click", openPanel);
  $("saveLayout").addEventListener("click", () => void saveLayout(false));
  $("showTemplateForm").addEventListener("click", () => {
    if (state.editingTemplate !== null) {
      cancelTemplateEdit();
      return;
    }
    $("templateForm").hidden = !$("templateForm").hidden;
    if (!$("templateForm").hidden) $("templateTitle").focus();
  });
  $("previewTemplate").addEventListener("click", () => void previewTemplate());
  $("addTemplate").addEventListener("click", () => void addTemplate());
  $("cancelTemplate").addEventListener("click", cancelTemplateEdit);
  $("closeNameEditor").addEventListener("click", closeNameEditor);
  $("cancelItemName").addEventListener("click", closeNameEditor);
  $("saveItemName").addEventListener("click", saveItemName);
  $("nameEditor").addEventListener("click", (event) => {
    if (event.target === $("nameEditor")) closeNameEditor();
  });
  $("closeIconPicker").addEventListener("click", closeIconPicker);
  $("iconSearch").addEventListener("input", () =>
    renderIconGrid($("iconSearch").value),
  );
  $("iconPicker").addEventListener("click", (event) => {
    if (event.target === $("iconPicker")) closeIconPicker();
  });
  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;
    if (!$("iconPicker").hidden) closeIconPicker();
    else if (!$("nameEditor").hidden) closeNameEditor();
    else if (state.editingTemplate !== null) cancelTemplateEdit();
  });
  $("tileSize").addEventListener("change", () => {
    void applySetting({ tile_size: $("tileSize").value });
  });
  $("viewMode").addEventListener("change", () => {
    void applySetting({ view: $("viewMode").value });
  });
  $("toSetup").addEventListener("click", () => {
    stopPolling();
    show("setup");
  });
  $("toHotkeys").addEventListener("click", openHotkeys);
  $("saveHotkeys").addEventListener("click", () => void saveHotkeys());
  $("hotkeysToSetup").addEventListener("click", () => {
    stopPolling();
    show("setup");
  });
  $("hotkeysToPanel").addEventListener("click", openPanel);

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible" && !$("panel").hidden) {
      refreshStates(false);
    }
  });

  boot();
})();
