// Native-only adapter for the bookmark renderer ported from Library Tweaks.
"use strict";
(() => {
  if (window.gStandaloneLibraryBookmarksIntegration) return;
  const PREF = "zen.library.bookmarks.";
  const TAG = "zen-standalone-bookmarks-section";
  const NS = "http://www.w3.org/1999/xhtml";
  const bool = (name, fallback = false) => Services.prefs.getBoolPref(PREF + name, fallback);
  const enabled = () => bool("enabled", true);
  let Native = null;
  let renderer = null;
  let stopped = false;
  let originalGetInstance = null;
  let wrappedGetInstance = null;
  let originalUpdated = null;
  let wrappedUpdated = null;
  let iconTemplate = null;
  fetch("chrome://sine/content/zia/library-addons/bookmark-icon.svg")
    .then(response => response.text()).then(svg => {
      iconTemplate = new DOMParser().parseFromString(svg, "image/svg+xml").documentElement;
      if (iconTemplate.localName !== "svg") throw new Error("Invalid bookmark icon");
      document.querySelectorAll("zen-library").forEach(label);
    }).catch(error => console.error("[Library Bookmarks] Icon load failed", error));

  const el = (tag, props = {}, children = []) => {
    const node = document.createElementNS(NS, tag);
    for (const [key, value] of Object.entries(props)) {
      if (key === "className" || key === "textContent" || key === "innerHTML" || key === "value") node[key] = value;
      else if (key === "dataset") Object.assign(node.dataset, value);
      else if (key.startsWith("on") && typeof value === "function") node.addEventListener(key.slice(2), value);
      else if (value !== false && value != null) node.setAttribute(key, value === true ? "true" : String(value));
    }
    for (const child of Array.isArray(children) ? children : [children]) if (child) node.appendChild(child);
    return node;
  };
  const shell = section => ({
    el, style: section?.style || { setProperty() {}, getPropertyValue() { return ""; } },
    store: null, enterContent: node => node,
    get activeTab() { return Native?.getInstance(false)?.activeTab; }
  });
  function ensureRenderer(section) {
    if (!renderer) {
      renderer = new window.ZenStandaloneBookmarkRenderer(shell(section));
      renderer.init();
    }
    if (section) renderer.library = shell(section);
    return renderer;
  }

  class BookmarksElement extends HTMLElement {
    connectedCallback() {
      if (!enabled() || stopped || this._mounted) return;
      this._mounted = true;
      const module = ensureRenderer(this);
      this.replaceChildren();
      this.appendChild(module.renderHeaderControls());
      const list = module.render();
      list.classList.add("zen-library-search-results");
      this.appendChild(list);
      this._keyboard = event => {
        const row = event.target.closest?.(".bookmark-row");
        if (!row || event.target !== row) return;
        if (event.key === "Enter" || event.key === " ") { event.preventDefault(); row.click(); }
        else if (event.key === "ContextMenu" || event.key === "F10" && event.shiftKey) {
          event.preventDefault();
          const rect = row.getBoundingClientRect();
          row.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true,
            screenX: window.mozInnerScreenX + rect.x + 8, screenY: window.mozInnerScreenY + rect.y + 8 }));
        }
      };
      this.addEventListener("keydown", this._keyboard);
    }
    disconnectedCallback() {
      this.removeEventListener("keydown", this._keyboard);
      this._mounted = false;
      if (renderer?._container?.closest(TAG) === this) {
        renderer._renderToken = {};
        renderer._container = null;
        renderer._headerEls = null;
      }
    }
  }
  if (!customElements.get(TAG)) customElements.define(TAG, BookmarksElement);
  class BookmarksSection {
    static id = "bookmarks";
    static label = "library-history-section-title";
    static elements = new WeakMap();
    static render(library) {
      // Native Lit accepts a Node in its section slot. Reuse it across updates
      // so search fields and folder expansion never remount unnecessarily.
      let section = this.elements.get(library);
      if (!section) {
        section = document.createElementNS(NS, TAG);
        section.className = "zen-library-section";
        section.dataset.section = "bookmarks";
        section.library = library;
        this.elements.set(library, section);
      }
      return section;
    }
  }

  function label(host) {
    if (host.zenLibrarySections?.bookmarks !== BookmarksSection) return;
    const tab = host.querySelector('.zen-library-tab[data-section="bookmarks"]');
    const text = tab?.querySelector("label");
    if (text) {
      text.removeAttribute("data-l10n-id");
      if (text.textContent !== "Bookmarks") text.textContent = "Bookmarks";
    }
    const icon = tab?.querySelector(".zen-library-tab-icon");
    if (icon && iconTemplate && !icon.querySelector(".zen-bookmarks-icon")) {
      icon.appendChild(document.importNode(iconTemplate, true));
    }
  }
  function register(host) {
    if (!host?.zenLibrarySections || stopped) return;
    const sections = host.zenLibrarySections;
    if (!enabled()) {
      if (sections.bookmarks === BookmarksSection) {
        if (host.activeTab === "bookmarks") host.activeTab = sections.history ? "history" : Object.keys(sections).find(id => id !== "bookmarks");
        delete sections.bookmarks;
        host.requestUpdate();
      }
      return;
    }
    if (!sections.bookmarks) { sections.bookmarks = BookmarksSection; host.requestUpdate(); }
    // Leave another owner's Bookmarks section alone if both mods are enabled.
    if (sections.bookmarks !== BookmarksSection) return;
    host.updateComplete?.then(() => { if (!stopped && host.isConnected) label(host); });
  }
  const api = {
    get renderer() { return renderer; },
    get sectionClass() { return BookmarksSection; },
    async open() {
      if (!Native || !enabled()) return false;
      const host = Native.getInstance();
      register(host);
      if (host.zenLibrarySections.bookmarks !== BookmarksSection) return false;
      host.activeTab = "bookmarks";
      await host.updateComplete;
      if (!Native.isLibraryOpen) await Native.animateProgress(1);
      return true;
    },
    _scheduleOpenNativeBookmarks() { this.open().catch(error => console.error("[Library Bookmarks]", error)); },
    _closeLibraryAfterOpen() { Native?.animateProgress(0); }
  };
  // Names used by the extracted renderer's bookmark actions and toasts.
  window.gStandaloneLibraryBookmarksIntegration = api;

  const prefs = { observe() {
    if (!enabled()) { renderer?.destroy(); renderer = null; }
    else if (renderer) { renderer._unwatchLibraryDrop(); renderer._watchLibraryDrop(); }
    for (const host of document.querySelectorAll("zen-library")) register(host);
  } };
  Services.prefs.addObserver(PREF, prefs);
  const onKey = event => {
    if (!enabled() || event.defaultPrevented || event.altKey) return;
    const modifier = Services.appinfo.OS === "Darwin" ? event.metaKey : event.ctrlKey;
    if (!modifier) return;
    const target = event.composedPath()[0];
    if (target?.matches?.("input, textarea") || target?.isContentEditable) return;
    if (event.code === "KeyB" && event.shiftKey && bool("shortcut")) {
      event.preventDefault(); event.stopImmediatePropagation(); api._scheduleOpenNativeBookmarks();
    } else if (event.code === "KeyD" && !event.shiftKey && bool("smart-save")) {
      event.preventDefault(); event.stopImmediatePropagation();
      ensureRenderer().saveCurrentPageWithSmartTags();
    }
  };
  window.addEventListener("keydown", onKey, true);
  customElements.whenDefined("zen-library").then(() => {
    if (stopped) return;
    Native = customElements.get("zen-library");
    originalGetInstance = Native.getInstance;
    wrappedGetInstance = function (...args) {
      const previous = Native.instance;
      const wanted = Services.prefs.getStringPref("zen.library.last-tab", "");
      const host = originalGetInstance.apply(this, args);
      register(host);
      if (!previous && enabled() && wanted === "bookmarks" && host?.zenLibrarySections.bookmarks === BookmarksSection) host.activeTab = "bookmarks";
      return host;
    };
    Native.getInstance = wrappedGetInstance;
    originalUpdated = Native.prototype.updated;
    wrappedUpdated = function (...args) { const result = originalUpdated?.apply(this, args); label(this); return result; };
    Native.prototype.updated = wrappedUpdated;
    document.querySelectorAll("zen-library").forEach(register);
  }).catch(error => console.error("[Library Bookmarks] Native registration failed", error));
  window.addEventListener("unload", () => {
    stopped = true;
    Services.prefs.removeObserver(PREF, prefs);
    window.removeEventListener("keydown", onKey, true);
    renderer?.destroy(); renderer = null;
    if (Native?.getInstance === wrappedGetInstance) Native.getInstance = originalGetInstance;
    if (Native?.prototype.updated === wrappedUpdated) Native.prototype.updated = originalUpdated;
  }, { once: true });
})();
