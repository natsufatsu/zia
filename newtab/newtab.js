// Zia's Dia-inspired new tab page.
// Zero inline scripts, zero innerHTML with untrusted data, zero background timers.
// Talks to chrome via CustomEvent ("ZiaNewTab:Request" / "ZiaNewTab:Response").
"use strict";

(() => {
  const SVG_NS = "http://www.w3.org/2000/svg";
  const PLACEHOLDERS = {
    all: "Search or enter address...",
    bookmarks: "Search bookmarks...",
    history: "Search history...",
    tabs: "Search open tabs...",
  };
  const MAX_SHORTCUTS = 8;

  const root = document.documentElement;
  const input = document.getElementById("search-input");
  const sendBtn = document.getElementById("send-btn");
  const resultsWrap = document.getElementById("results-wrap");
  const resultsEl = document.getElementById("results");
  const shortcutsEl = document.getElementById("shortcuts");
  const ctxMenu = document.getElementById("ctx-menu");
  const modalScrim = document.getElementById("modal-scrim");
  const form = document.getElementById("shortcut-form");
  const modalTitle = document.getElementById("modal-title");
  const titleInput = document.getElementById("shortcut-title");
  const urlInput = document.getElementById("shortcut-url");
  const modalError = document.getElementById("modal-error");
  const modalCancel = document.getElementById("modal-cancel");
  const pills = [...document.querySelectorAll(".pill[data-scope]")];

  let nextReqId = 1;
  const pending = new Map();
  let scope = null; // null | "bookmarks" | "history" | "tabs"
  let items = [];
  let selectedIndex = -1;
  let shortcuts = [];
  let searchEngineName = "";
  let querySeq = 0;
  let queryTimer = 0;
  let dragIndex = -1;
  let ctxIndex = -1;
  let editingIndex = -1;

  function request(type, payload = {}) {
    const id = nextReqId++;
    return new Promise((resolve) => {
      pending.set(id, resolve);
      document.dispatchEvent(new CustomEvent("ZiaNewTab:Request", { detail: JSON.stringify({ id, type, payload }) }));
      setTimeout(() => {
        if (pending.has(id)) {
          pending.delete(id);
          resolve(null);
        }
      }, 6000);
    });
  }

  document.addEventListener("ZiaNewTab:Response", (event) => {
    let msg;
    try {
      msg = JSON.parse(event.detail);
    } catch {
      return;
    }
    const resolve = pending.get(msg?.id);
    if (resolve) {
      pending.delete(msg.id);
      resolve(msg.data ?? null);
    }
  });

  document.addEventListener("ZiaNewTab:Theme", (event) => {
    try {
      applyTheme(JSON.parse(event.detail));
    } catch {
      // ignore malformed theme payloads
    }
  });

  document.addEventListener("ZiaNewTab:Focus", () => {
    input?.focus();
  });

  function applyTheme(theme) {
    if (!theme) {
      return;
    }
    root.dataset.theme = theme.light ? "light" : "dark";
    if (theme.accent) {
      root.style.setProperty("--nt-accent", theme.accent);
    }
    if (theme.accentRgb) {
      root.style.setProperty("--nt-accent-rgb", theme.accentRgb);
    }
    if (theme.spaceA) {
      root.style.setProperty("--nt-space-a", theme.spaceA);
    }
    if (theme.spaceB) {
      root.style.setProperty("--nt-space-b", theme.spaceB);
    }
    if (theme.bgBase) {
      root.style.setProperty("--nt-bg-base", theme.bgBase);
    }
    if (theme.cardBg) {
      root.style.setProperty("--nt-card-bg", theme.cardBg);
    }
    if (theme.cardBgFocus) {
      root.style.setProperty("--nt-card-bg-focus", theme.cardBgFocus);
    }
    if (theme.cardBorder) {
      root.style.setProperty("--nt-card-border", theme.cardBorder);
    }
    if (theme.cardBorderFocus) {
      root.style.setProperty("--nt-card-border-focus", theme.cardBorderFocus);
    }
    if (typeof theme.searchEngineName === "string") {
      searchEngineName = theme.searchEngineName;
      updatePlaceholder();
    }
  }

  function updatePlaceholder() {
    if (scope) {
      input.placeholder = PLACEHOLDERS[scope];
    } else if (searchEngineName) {
      input.placeholder = `Search ${searchEngineName} or enter address...`;
    } else {
      input.placeholder = PLACEHOLDERS.all;
    }
  }

  function updateSendState() {
    sendBtn.disabled = !input.value.trim();
  }

  function setScope(next) {
    scope = scope === next ? null : next;
    for (const pill of pills) {
      pill.setAttribute("aria-pressed", String(pill.dataset.scope === scope));
    }
    updatePlaceholder();
    input.focus();
    selectedIndex = -1;
    scheduleQuery(true);
  }

  function svgIcon(kind) {
    const svg = document.createElementNS(SVG_NS, "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("width", "13");
    svg.setAttribute("height", "13");
    svg.setAttribute("fill", "none");
    svg.setAttribute("stroke", "currentColor");
    svg.setAttribute("stroke-width", "1.9");
    svg.setAttribute("stroke-linecap", "round");
    svg.setAttribute("stroke-linejoin", "round");
    const add = (tag, attrs) => {
      const node = document.createElementNS(SVG_NS, tag);
      for (const [k, v] of Object.entries(attrs)) {
        node.setAttribute(k, v);
      }
      svg.append(node);
    };
    if (kind === "bookmarks") {
      add("path", { d: "M6 4h12a1 1 0 0 1 1 1v15l-7-4-7 4V5a1 1 0 0 1 1-1z" });
    } else if (kind === "history") {
      add("path", { d: "M3 12a9 9 0 1 0 3-6.7L3 8" });
      add("path", { d: "M3 3v5h5" });
      add("path", { d: "M12 7v5l3 2" });
    } else if (kind === "tabs") {
      add("rect", { x: "3", y: "5", width: "18", height: "14", rx: "2.5" });
      add("path", { d: "M3 10h18" });
      add("path", { d: "M9 5v5" });
    } else if (kind === "url") {
      add("circle", { cx: "12", cy: "12", r: "9" });
      add("path", { d: "M3.6 9h16.8M3.6 15h16.8M11.5 3a17 17 0 0 0 0 18M12.5 3a17 17 0 0 1 0 18" });
    } else if (kind === "plus") {
      svg.setAttribute("width", "20");
      svg.setAttribute("height", "20");
      svg.setAttribute("stroke-width", "1.7");
      add("path", { d: "M12 5v14M5 12h14" });
    } else {
      add("circle", { cx: "11", cy: "11", r: "7" });
      add("path", { d: "m20 20-3.5-3.5" });
    }
    return svg;
  }

  function looksLikeUrl(raw) {
    const text = raw.trim();
    if (!text || /\s/.test(text)) {
      return false;
    }
    if (/^https?:\/\//i.test(text)) {
      return true;
    }
    if (/^localhost(:\d+)?(\/|$)/i.test(text)) {
      return true;
    }
    return /^([a-z0-9-]+\.)+[a-z]{2,}(:\d+)?(\/.*)?$/i.test(text);
  }

  function displayHost(url) {
    try {
      return new URL(url).host.replace(/^www\./, "");
    } catch {
      return url;
    }
  }

  function monogramColor(seed) {
    let hash = 2166136261;
    for (let i = 0; i < seed.length; i++) {
      hash = Math.imul(hash ^ seed.charCodeAt(i), 16777619);
    }
    const hue = Math.abs(hash) % 360;
    return `linear-gradient(145deg, hsl(${hue} 58% 54%), hsl(${(hue + 28) % 360} 52% 40%))`;
  }

  function monogramLetter(label, url) {
    const text = (label || displayHost(url) || "?").trim();
    return text.charAt(0).toUpperCase() || "?";
  }

  function buildTileVisual(entry) {
    const wrap = document.createElement("span");
    const makeMono = () => {
      const mono = document.createElement("span");
      mono.className = "shortcut-monogram";
      mono.style.background = monogramColor(entry.url || entry.title || "");
      mono.textContent = monogramLetter(entry.title, entry.url);
      return mono;
    };
    if (entry.icon) {
      const img = document.createElement("img");
      img.className = "shortcut-icon";
      img.alt = "";
      img.decoding = "async";
      img.src = entry.icon;
      img.addEventListener("error", () => {
        img.replaceWith(makeMono());
      }, { once: true });
      wrap.append(img);
    } else {
      wrap.append(makeMono());
    }
    return wrap.firstChild;
  }

  function hideResults() {
    items = [];
    selectedIndex = -1;
    resultsEl.replaceChildren();
    resultsWrap.hidden = true;
    input.setAttribute("aria-expanded", "false");
  }

  function updateSelectedRow() {
    const rows = resultsEl.querySelectorAll(".result-row");
    rows.forEach((row, i) => {
      row.setAttribute("aria-selected", String(i === selectedIndex));
    });
    if (selectedIndex >= 0 && rows[selectedIndex]) {
      rows[selectedIndex].scrollIntoView({ block: "nearest" });
    }
  }

  function renderResults(list) {
    items = list;
    selectedIndex = -1;
    resultsEl.replaceChildren();
    if (!scope && !input.value.trim()) {
      hideResults();
      return;
    }
    if (!list.length) {
      const empty = document.createElement("div");
      empty.className = "results-empty";
      empty.textContent = scope ? `No matching ${scope}` : "No matches";
      resultsEl.append(empty);
      resultsWrap.hidden = false;
      input.setAttribute("aria-expanded", "true");
      return;
    }
    const kindLabels = {
      bookmark: "Bookmark",
      history: "History",
      tab: "Open tab",
      url: "Visit",
      search: searchEngineName || "Search",
    };
    list.forEach((item, index) => {
      const row = document.createElement("button");
      row.type = "button";
      row.className = "result-row";
      row.setAttribute("role", "option");
      row.setAttribute("aria-selected", "false");

      const iconBox = document.createElement("span");
      iconBox.className = "result-icon";
      if (item.icon) {
        const img = document.createElement("img");
        img.alt = "";
        img.decoding = "async";
        img.src = item.icon;
        img.addEventListener("error", () => {
          img.replaceWith(svgIcon(item.kind === "bookmark" ? "bookmarks" : item.kind === "history" ? "history" : item.kind === "tab" ? "tabs" : "url"));
        }, { once: true });
        iconBox.append(img);
      } else {
        iconBox.append(svgIcon(item.kind === "bookmark" ? "bookmarks" : item.kind === "history" ? "history" : item.kind === "tab" ? "tabs" : item.kind === "url" ? "url" : "search"));
      }

      const body = document.createElement("span");
      body.className = "result-body";
      const title = document.createElement("span");
      title.className = "result-title";
      title.textContent = item.title || item.url || "";
      const sub = document.createElement("span");
      sub.className = "result-sub";
      sub.textContent = item.subtitle || (item.url ? displayHost(item.url) : "");
      body.append(title);
      if (sub.textContent) {
        body.append(sub);
      }

      const badge = document.createElement("span");
      badge.className = "result-kind";
      badge.textContent = kindLabels[item.kind] || "";

      row.append(iconBox, body);
      if (badge.textContent) {
        row.append(badge);
      }
      row.addEventListener("mouseenter", () => {
        selectedIndex = index;
        updateSelectedRow();
      });
      row.addEventListener("click", (event) => {
        activateItem(item, event.ctrlKey || event.metaKey || event.button === 1);
      });
      row.addEventListener("auxclick", (event) => {
        if (event.button === 1) {
          event.preventDefault();
          activateItem(item, true);
        }
      });
      resultsEl.append(row);
    });
    resultsWrap.hidden = false;
    input.setAttribute("aria-expanded", "true");
  }

  function scheduleQuery(immediate = false) {
    clearTimeout(queryTimer);
    const q = input.value.trim();
    if (!scope && !q) {
      hideResults();
      return;
    }
    const run = async () => {
      const seq = ++querySeq;
      const data = await request("query", { q, scope: scope || "all" });
      if (seq !== querySeq) {
        return;
      }
      const list = Array.isArray(data?.items) ? data.items : [];
      if (!scope && q) {
        const primary = looksLikeUrl(q)
          ? { kind: "url", title: q, subtitle: "Open address", url: /^https?:\/\//i.test(q) ? q : `https://${q}` }
          : { kind: "search", title: q, subtitle: `Search with ${searchEngineName || "default engine"}`, query: q };
        renderResults([primary, ...list]);
      } else {
        renderResults(list);
      }
    };
    if (immediate) {
      run();
    } else {
      queryTimer = setTimeout(run, 80);
    }
  }

  function activateItem(item, newTab = false) {
    if (!item) {
      return;
    }
    if (item.kind === "tab" && item.browserId != null) {
      request("switchToTab", { browserId: item.browserId });
      return;
    }
    if (item.kind === "search") {
      request("search", { query: item.query, newTab });
      return;
    }
    if (item.url) {
      request("navigate", { url: item.url, newTab });
    }
  }

  function submitCurrent(newTab = false) {
    if (selectedIndex >= 0 && items[selectedIndex]) {
      activateItem(items[selectedIndex], newTab);
      return;
    }
    const raw = input.value.trim();
    if (!raw) {
      return;
    }
    if (!scope) {
      if (looksLikeUrl(raw)) {
        const target = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;
        request("navigate", { url: target, newTab });
      } else {
        request("search", { query: raw, newTab });
      }
      return;
    }
    if (items.length) {
      activateItem(items[0], newTab);
    }
  }

  // ---------- Shortcuts ----------
  function renderShortcuts() {
    shortcutsEl.replaceChildren();
    shortcuts.forEach((entry, index) => {
      const wrap = document.createElement("div");
      wrap.className = "shortcut";
      wrap.draggable = true;
      wrap.dataset.index = String(index);

      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "shortcut-hit";
      btn.title = entry.title || displayHost(entry.url);

      const tile = document.createElement("span");
      tile.className = "shortcut-tile";
      tile.append(buildTileVisual(entry));

      const label = document.createElement("span");
      label.className = "shortcut-label";
      label.textContent = entry.title || displayHost(entry.url);

      btn.append(tile, label);

      const removeBtn = document.createElement("button");
      removeBtn.type = "button";
      removeBtn.className = "shortcut-remove";
      removeBtn.textContent = "\u00d7";
      removeBtn.setAttribute("aria-label", `Remove ${label.textContent}`);
      removeBtn.addEventListener("click", (event) => {
        event.stopPropagation();
        removeShortcut(index);
      });

      wrap.append(btn, removeBtn);

      btn.addEventListener("click", (event) => {
        request("navigate", { url: entry.url, newTab: event.ctrlKey || event.metaKey });
      });
      btn.addEventListener("auxclick", (event) => {
        if (event.button === 1) {
          event.preventDefault();
          request("navigate", { url: entry.url, newTab: true });
        }
      });
      wrap.addEventListener("contextmenu", (event) => {
        event.preventDefault();
        openContextMenu(event.clientX, event.clientY, index);
      });

      wrap.addEventListener("dragstart", (event) => {
        dragIndex = index;
        wrap.classList.add("dragging");
        event.dataTransfer.effectAllowed = "move";
        event.dataTransfer.setData("text/plain", String(index));
      });
      wrap.addEventListener("dragend", () => {
        dragIndex = -1;
        wrap.classList.remove("dragging");
        for (const el of shortcutsEl.querySelectorAll(".drag-over")) {
          el.classList.remove("drag-over");
        }
      });
      wrap.addEventListener("dragover", (event) => {
        if (dragIndex < 0 || dragIndex === index) {
          return;
        }
        event.preventDefault();
        event.dataTransfer.dropEffect = "move";
        wrap.classList.add("drag-over");
      });
      wrap.addEventListener("dragleave", () => {
        wrap.classList.remove("drag-over");
      });
      wrap.addEventListener("drop", (event) => {
        event.preventDefault();
        wrap.classList.remove("drag-over");
        if (dragIndex < 0 || dragIndex === index) {
          return;
        }
        moveShortcut(dragIndex, index);
      });

      shortcutsEl.append(wrap);
    });

    if (shortcuts.length < MAX_SHORTCUTS) {
      const add = document.createElement("button");
      add.type = "button";
      add.className = "shortcut shortcut-add";
      add.setAttribute("aria-label", "Add shortcut");
      const tile = document.createElement("span");
      tile.className = "shortcut-tile";
      tile.append(svgIcon("plus"));
      const label = document.createElement("span");
      label.className = "shortcut-label";
      label.textContent = "Add";
      add.append(tile, label);
      add.addEventListener("click", () => openModal(-1));
      shortcutsEl.append(add);
    }
  }

  async function persistShortcuts() {
    const clean = shortcuts.map((s) => ({ title: s.title, url: s.url }));
    const res = await request("saveShortcuts", { shortcuts: clean });
    if (Array.isArray(res?.shortcuts)) {
      shortcuts = res.shortcuts;
    }
    renderShortcuts();
  }

  function removeShortcut(index) {
    shortcuts.splice(index, 1);
    persistShortcuts();
  }

  function moveShortcut(from, to) {
    if (from < 0 || to < 0 || from >= shortcuts.length || to >= shortcuts.length || from === to) {
      return;
    }
    const [item] = shortcuts.splice(from, 1);
    shortcuts.splice(to, 0, item);
    persistShortcuts();
  }

  // ---------- Context menu ----------
  function closeContextMenu() {
    ctxMenu.hidden = true;
    ctxIndex = -1;
  }

  function openContextMenu(x, y, index) {
    ctxIndex = index;
    const leftBtn = ctxMenu.querySelector('[data-action="move-left"]');
    const rightBtn = ctxMenu.querySelector('[data-action="move-right"]');
    leftBtn.disabled = index <= 0;
    rightBtn.disabled = index >= shortcuts.length - 1;
    ctxMenu.hidden = false;
    const w = ctxMenu.offsetWidth || 170;
    const h = ctxMenu.offsetHeight || 190;
    ctxMenu.style.left = `${Math.max(8, Math.min(x, window.innerWidth - w - 8))}px`;
    ctxMenu.style.top = `${Math.max(8, Math.min(y, window.innerHeight - h - 8))}px`;
  }

  ctxMenu.addEventListener("click", async (event) => {
    const btn = event.target.closest("[data-action]");
    if (!btn || ctxIndex < 0) {
      return;
    }
    const index = ctxIndex;
    const action = btn.dataset.action;
    closeContextMenu();
    if (action === "edit") {
      openModal(index);
    } else if (action === "open-tab") {
      request("navigate", { url: shortcuts[index].url, newTab: true });
    } else if (action === "move-left") {
      moveShortcut(index, index - 1);
    } else if (action === "move-right") {
      moveShortcut(index, index + 1);
    } else if (action === "remove") {
      removeShortcut(index);
    } else if (action === "reset") {
      const res = await request("resetShortcuts");
      if (Array.isArray(res?.shortcuts)) {
        shortcuts = res.shortcuts;
        renderShortcuts();
      }
    }
  });

  // ---------- Modal ----------
  function openModal(index) {
    editingIndex = index;
    modalError.hidden = true;
    modalError.textContent = "";
    if (index >= 0 && shortcuts[index]) {
      modalTitle.textContent = "Edit shortcut";
      titleInput.value = shortcuts[index].title || "";
      urlInput.value = shortcuts[index].url || "";
    } else {
      modalTitle.textContent = "Add shortcut";
      titleInput.value = "";
      urlInput.value = "";
    }
    modalScrim.hidden = false;
    (index >= 0 ? titleInput : urlInput).focus();
  }

  function closeModal() {
    modalScrim.hidden = true;
    editingIndex = -1;
  }

  function normalizeUserUrl(raw) {
    const text = raw.trim();
    if (!text) {
      return null;
    }
    const withScheme = /^[a-z]+:\/\//i.test(text) ? text : `https://${text}`;
    try {
      const parsed = new URL(withScheme);
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
        return null;
      }
      return parsed.href;
    } catch {
      return null;
    }
  }

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const url = normalizeUserUrl(urlInput.value);
    if (!url) {
      modalError.textContent = "Enter a valid http:// or https:// address.";
      modalError.hidden = false;
      return;
    }
    const title = titleInput.value.trim() || displayHost(url);
    if (editingIndex >= 0 && shortcuts[editingIndex]) {
      shortcuts[editingIndex] = { title, url };
    } else if (shortcuts.length < MAX_SHORTCUTS) {
      shortcuts.push({ title, url });
    }
    closeModal();
    await persistShortcuts();
  });

  modalCancel.addEventListener("click", closeModal);
  modalScrim.addEventListener("click", (event) => {
    if (event.target === modalScrim) {
      closeModal();
    }
  });

  // ---------- Events ----------
  for (const pill of pills) {
    pill.addEventListener("click", () => setScope(pill.dataset.scope));
  }

  input.addEventListener("input", () => {
    updateSendState();
    scheduleQuery(false);
  });

  input.addEventListener("keydown", (event) => {
    if (event.key === "ArrowDown") {
      if (items.length) {
        event.preventDefault();
        selectedIndex = (selectedIndex + 1) % items.length;
        updateSelectedRow();
      }
    } else if (event.key === "ArrowUp") {
      if (items.length) {
        event.preventDefault();
        selectedIndex = selectedIndex <= 0 ? items.length - 1 : selectedIndex - 1;
        updateSelectedRow();
      }
    } else if (event.key === "Enter") {
      event.preventDefault();
      submitCurrent(event.ctrlKey || event.metaKey);
    } else if (event.key === "Escape") {
      if (!resultsWrap.hidden) {
        event.preventDefault();
        hideResults();
      } else if (scope) {
        event.preventDefault();
        setScope(scope);
      } else if (input.value) {
        input.value = "";
        updateSendState();
      }
    } else if (event.key === "Backspace" && !input.value && scope) {
      setScope(scope);
    }
  });

  sendBtn.addEventListener("click", (event) => submitCurrent(event.ctrlKey || event.metaKey));

  document.addEventListener("mousedown", (event) => {
    if (!ctxMenu.hidden && !ctxMenu.contains(event.target)) {
      closeContextMenu();
    }
    if (!resultsWrap.hidden && !document.getElementById("composer").contains(event.target)) {
      hideResults();
    }
  });

  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      if (!modalScrim.hidden) {
        closeModal();
      } else if (!ctxMenu.hidden) {
        closeContextMenu();
      }
    }
  });

  // Clicking empty card focuses input for effortless typing
  document.getElementById("composer").addEventListener("click", (event) => {
    if (!event.target.closest("button, input, a")) {
      input.focus();
    }
  });

  async function init() {
    updateSendState();
    const state = await request("getState");
    if (state?.theme) {
      applyTheme(state.theme);
    }
    if (Array.isArray(state?.shortcuts)) {
      shortcuts = state.shortcuts;
    }
    renderShortcuts();
  }

  init();
})();
