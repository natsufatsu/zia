// ==UserScript==
// @name Library Masonry
// @include chrome://browser/content/browser.xhtml
// ==/UserScript==
"use strict";

(() => {
  if (window.ZenLibraryMasonry) return;
  const PREFIX = "zen.library.masonry.";
  const states = new Map();
  const info = new WeakMap();
  const NS = "http://www.w3.org/1999/xhtml";
  // Media is the entire scope of this mod. Ignore any Downloads preference
  // left behind by an earlier build.
  const enabled = section => section.dataset.section === "media" && Services.prefs.getBoolPref(PREFIX + "media", true);
  const make = (tag, cls) => {
    const node = document.createElementNS(NS, tag);
    node.className = cls;
    return node;
  };
  const kindOf = name => {
    const ext = name.split(".").pop().toLowerCase();
    if (/^(png|jpe?g|webp|gif|avif|bmp|ico)$/.test(ext)) return "images";
    if (/^(mp4|webm|m4v|mov|mkv|ogv)$/.test(ext)) return "video";
    if (/^(mp3|wav|flac|m4a|aac|ogg|opus)$/.test(ext)) return "audio";
    return "files";
  };
  function duration(card, seconds) {
    if (!Number.isFinite(seconds) || seconds <= 0) return;
    let badge = card.querySelector(".zm-duration");
    if (!badge) card.appendChild(badge = make("span", "zm-duration"));
    const whole = Math.floor(seconds);
    const label = whole >= 3600
      ? `${Math.floor(whole / 3600)}:${String(Math.floor(whole / 60) % 60).padStart(2, "0")}:${String(whole % 60).padStart(2, "0")}`
      : `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")}`;
    if (badge.textContent !== label) badge.textContent = label;
  }
  function isSectionVisible(section) {
    return section.isConnected && !section.hidden && (!section.library || section.library.hasAttribute("open"));
  }
  function schedule(state) {
    if (!state.active) return;
    if (!isSectionVisible(state.section)) {
      state.dirty = true;
      return;
    }
    if (state.frame) return;
    state.frame = requestAnimationFrame(() => {
      state.frame = 0;
      if (state.active && isSectionVisible(state.section) && enabled(state.section)) {
        state.dirty = false;
        layout(state);
      }
    });
  }
  function ratio(card, width, height, state) {
    const data = info.get(card);
    if (data && width > 0 && height > 0) {
      data.ratio = Math.max(.45, Math.min(2.4, width / height));
      schedule(state);
    }
  }
  function pathOf(icon) {
    const src = icon?.getAttribute("src") || "";
    if (src.startsWith("file:")) return src;
    if (!src.startsWith("moz-icon://") || !src.endsWith("&state=normal")) return null;
    const path = src.slice(11, src.lastIndexOf("?size="));
    try { return PathUtils.toFileURI(path); } catch { return null; }
  }
  function loadMedia(card, state) {
    const data = info.get(card);
    if (!data || data.loaded || !data.url || card.hasAttribute("pending")) return;
    data.loaded = true;
    if (data.kind !== "video" && data.kind !== "audio") return;
    const media = make(data.kind, "zm-video");
    data.media = media;
    media.preload = "metadata";
    media.muted = true;
    media.tabIndex = -1;
    media.setAttribute("aria-hidden", "true");
    media.addEventListener("loadedmetadata", () => {
      if (!state.active || info.get(card) !== data) return;
      duration(card, media.duration);
      if (data.kind === "video") {
        ratio(card, media.videoWidth, media.videoHeight, state);
        card.setAttribute("zm-preview", "");
        card.setAttribute("zm-video", "");
        try { media.currentTime = Math.min(.1, media.duration / 2); } catch {}
      }
    }, { once: true });
    media.addEventListener("error", () => {
      if (!state.active || info.get(card) !== data) return;
      card.removeAttribute("zm-video");
      card.removeAttribute("zm-preview");
      media.removeAttribute("src");
      media.remove();
      card.querySelector(".zm-duration")?.remove();
      data.ratio = 1;
      schedule(state);
    }, { once: true });
    if (data.kind === "video") card.appendChild(media);
    // Detached audio is metadata-only; clicking still uses Zen's native action.
    media.src = data.url;
  }
  function prepare(card, state) {
    const download = state.section.dataset.section === "downloads";
    const icon = card.querySelector(download ? ".zen-library-row-icon" : ".zen-library-media-thumb");
    const name = download ? card.querySelector(".zen-library-row-title")?.textContent || "" : card.title;
    const kind = download ? kindOf(name) : card.querySelector(".zen-library-media-frame")?.dataset.kind === "video" ? "video" : "images";
    const url = download ? pathOf(icon) : null;
    let data = info.get(card);
    if (data && (data.url !== url || data.kind !== kind)) {
      release(card);
      data = null;
    }
    if (!data) {
      data = { kind, url, ratio: kind === "video" ? 16 / 9 : 1, loaded: false };
      info.set(card, data);
      card.classList.add("zm-card");
      card.tabIndex = 0;
      card.setAttribute("role", "button");
      state.thumbs.observe(card);
    }
    card.setAttribute("aria-label", name);
    card.setAttribute("zm-kind", kind);
    const imagePreview = download ? icon?.hasAttribute("preview") : icon && !icon.classList.contains("zen-library-media-file");
    card.toggleAttribute("zm-preview", !!imagePreview || card.hasAttribute("zm-video"));
    if (imagePreview && icon?.localName === "img" && icon.naturalWidth) ratioIfChanged(data, icon.naturalWidth, icon.naturalHeight);
    if (!download && icon?.localName === "video" && icon.videoWidth) {
      ratioIfChanged(data, icon.videoWidth, icon.videoHeight);
      duration(card, icon.duration);
    }
    if (!download) card.toggleAttribute("zm-filtered", state.filter !== "all" && state.filter !== kind);
  }
  function ratioIfChanged(data, w, h) {
    if (w > 0 && h > 0) data.ratio = Math.max(.45, Math.min(2.4, w / h));
  }
  function layout(state) {
    const section = state.section;
    const download = section.dataset.section === "downloads";
    const grids = section.querySelectorAll(download ? ".zen-library-group:not(.lt-disk-group)" : ".zen-library-media-grid");
    const alive = new Set();
    syncBar(state);
    for (const grid of grids) {
      grid.classList.add("zm-grid");
      const cards = [...grid.children].filter(node => node.matches(download ? ".zen-library-row" : ".zen-library-media-item"));
      for (const card of cards) { alive.add(card); prepare(card, state); }
      const available = grid.clientWidth;
      if (!available) continue;
      // Always three columns, as in the reference. No CSS multi-column balancing
      // or node moves: Lit's repeat() and every native event listener stay intact.
      const gap = 16;
      const width = Math.max(1, (available - 2 * gap) / 3);
      const heights = [0, 0, 0];
      for (const card of cards) {
        if (card.hasAttribute("zm-filtered")) continue;
        const col = heights.indexOf(Math.min(...heights));
        const height = width / info.get(card).ratio;
        for (const [key, value] of Object.entries({ x: col * (width + gap), y: heights[col], width, height })) {
          const css = `${value.toFixed(2)}px`;
          if (card.style.getPropertyValue(`--zm-${key}`) !== css) card.style.setProperty(`--zm-${key}`, css);
        }
        heights[col] += height + gap;
      }
      const height = `${Math.max(0, ...heights) - (cards.some(c => !c.hasAttribute("zm-filtered")) ? gap : 0)}px`;
      if (grid.style.height !== height) grid.style.height = height;
    }
    for (const card of state.cards) if (!alive.has(card)) {
      state.thumbs.unobserve(card);
      release(card);
    }
    state.cards = alive;
  }
  const icons = {
    all: '<rect x="3" y="3" width="6" height="6" rx="1"/><rect x="15" y="3" width="6" height="6" rx="1"/><rect x="3" y="15" width="6" height="6" rx="1"/><rect x="15" y="15" width="6" height="6" rx="1"/>',
    images: '<rect x="3" y="3" width="18" height="18" rx="3"/><circle cx="8" cy="8" r="2"/><path d="m3 18 6-6 4 4 3-3 5 5"/>',
    video: '<rect x="3" y="3" width="18" height="18" rx="2"/><path d="M7 3v18M17 3v18M3 8h4m-4 8h4m10-8h4m-4 8h4"/>',
    audio: '<path d="M3 10v4m4-5v6m5-11v16m5-13v10m4-7v4"/>'
  };
  function syncBar(state) {
    const section = state.section;
    const results = section.querySelector(".zen-library-search-results");
    if (!results || section.hasAttribute("needs-opt-in")) { state.bar?.remove(); state.bar = null; return; }
    if (!state.bar?.isConnected) {
      const bar = make("div", "zm-kind-bar");
      bar.setAttribute("role", "group");
      bar.setAttribute("aria-label", "File types");
      for (const kind of Object.keys(icons)) {
        const button = make("button", "");
        button.type = "button";
        button.title = {all:"All files", images:"Images", video:"Videos", audio:"Audio"}[kind];
        button.setAttribute("aria-label", button.title);
        button.dataset.kind = kind;
        // Static SVG paths only; no file names or external data enter innerHTML.
        button.innerHTML = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round">${icons[kind]}</svg>`;
        button.addEventListener("click", () => {
          state.filter = kind;
          if (section.dataset.section === "downloads") {
            for (const filter of section.activeFilters) if (filter.startsWith("type:")) section.activeFilters.delete(filter);
            if (kind !== "all") section.activeFilters.add("type:" + kind);
            section.onFiltersChanged();
            section.requestUpdate();
          }
          schedule(state);
        });
        bar.appendChild(button);
      }
      results.before(bar);
      state.bar = bar;
    }
    if (section.dataset.section === "downloads") {
      const types = [...section.activeFilters].filter(f => f.startsWith("type:"));
      state.filter = types.length === 0 ? "all" : types.length === 1 ? types[0].slice(5) : "custom";
    }
    for (const button of state.bar.children) button.setAttribute("aria-pressed", String(button.dataset.kind === state.filter));
  }
  function release(card) {
    const data = info.get(card);
    if (data?.media) {
      data.media.pause();
      data.media.removeAttribute("src");
      data.media.load();
      data.media.remove();
    }
    card.querySelector(".zm-duration")?.remove();
    info.delete(card);
  }
  function syncGridObserver(state) {
    const grid = state.section.querySelector(".zen-library-media-grid, .zen-library-group");
    if (grid && state.gridTarget !== grid) {
      state.mutations.disconnect();
      state.gridTarget = grid;
      state.mutations.observe(grid, { childList: true });
    }
  }
  function attach(section) {
    if (!section.isConnected || !enabled(section)) return;
    if (states.has(section)) {
      const existing = states.get(section);
      syncGridObserver(existing);
      schedule(existing);
      return;
    }
    section.setAttribute("zm-enabled", "");
    const state = { section, cards: new Set(), frame: 0, filter: "all", bar: null, active: true, dirty: false, gridTarget: null };
    states.set(section, state);
    state.thumbs = new IntersectionObserver(entries => {
      for (const entry of entries) if (entry.isIntersecting) {
        loadMedia(entry.target, state);
        if (info.get(entry.target)?.loaded) state.thumbs.unobserve(entry.target);
      }
    }, { root: section.querySelector(".zen-library-search-results"), rootMargin: "200px" });
    state.resize = new ResizeObserver(() => schedule(state));
    state.resize.observe(section);
    // Watch grid childList directly once mounted so inner thumb loads and badges don't loop layout.
    state.mutations = new MutationObserver(() => schedule(state));
    state.gridTarget = section.querySelector(".zen-library-media-grid, .zen-library-group") || section;
    state.mutations.observe(state.gridTarget, { childList: true });
    state.load = event => {
      const card = event.target.closest?.(".zm-card");
      if (card) schedule(state);
    };
    section.addEventListener("load", state.load, true);
    section.addEventListener("error", state.load, true);
    section.addEventListener("loadedmetadata", state.load, true);
    state.keys = event => {
      const card = event.target.closest?.(".zm-card");
      if (!card || event.target !== card) return;
      if (event.key === "Enter" || event.key === " ") { event.preventDefault(); card.click(); }
      else if (event.key === "ContextMenu" || event.key === "F10" && event.shiftKey) {
        event.preventDefault();
        const rect = card.getBoundingClientRect();
        card.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true,
          screenX: window.mozInnerScreenX + rect.x + 10, screenY: window.mozInnerScreenY + rect.y + 10 }));
      }
    };
    section.addEventListener("keydown", state.keys);
    schedule(state);
  }
  function detach(section) {
    const state = states.get(section);
    if (!state) return;
    state.active = false;
    cancelAnimationFrame(state.frame);
    state.resize.disconnect();
    state.mutations.disconnect();
    state.thumbs.disconnect();
    section.removeEventListener("load", state.load, true);
    section.removeEventListener("error", state.load, true);
    section.removeEventListener("loadedmetadata", state.load, true);
    section.removeEventListener("keydown", state.keys);
    state.bar?.remove();
    for (const card of state.cards) {
      release(card);
      card.classList.remove("zm-card");
      for (const attr of ["zm-preview", "zm-video", "zm-kind", "zm-filtered", "role", "tabindex", "aria-label"]) card.removeAttribute(attr);
      for (const key of ["x", "y", "width", "height"]) card.style.removeProperty("--zm-" + key);
    }
    for (const grid of section.querySelectorAll(".zm-grid")) { grid.classList.remove("zm-grid"); grid.style.removeProperty("height"); }
    section.removeAttribute("zm-enabled");
    states.delete(section);
  }
  const selector = "zen-library-media-section";
  for (const name of selector.split(", ")) {
    // Wait for Zen's own registration to avoid importing native modules in
    // the wrong global. This follows Library Tweaks' native integration pattern.
    customElements.whenDefined(name).then(() => {
      const proto = customElements.get(name).prototype;
      if (proto._zmPatched) return;
      proto._zmPatched = true;
      const updated = proto.updated;
      const disconnected = proto.disconnectedCallback;
      const onShown = proto.onShown;
      const onOpening = proto.onLibraryOpening;
      const flushVisible = (sec) => {
        const st = states.get(sec);
        if (st && st.dirty) {
          schedule(st);
        }
      };
      proto.updated = function (...args) { const result = updated?.apply(this, args); attach(this); return result; };
      proto.onShown = function (...args) { const result = onShown?.apply(this, args); flushVisible(this); return result; };
      proto.onLibraryOpening = function (...args) { const result = onOpening?.apply(this, args); flushVisible(this); return result; };
      proto.disconnectedCallback = function (...args) { detach(this); return disconnected?.apply(this, args); };
      document.querySelectorAll(name).forEach(attach);
    }).catch(error => console.error("[Library Masonry]", error));
  }
  const observer = { observe() { document.querySelectorAll(selector).forEach(section => enabled(section) ? attach(section) : detach(section)); } };
  Services.prefs.addObserver(PREFIX, observer);
  window.addEventListener("unload", () => {
    Services.prefs.removeObserver(PREFIX, observer);
    for (const section of [...states.keys()]) detach(section);
  }, { once: true });
  window.ZenLibraryMasonry = { refresh: observer.observe, version: "1.0.0" };
})();
