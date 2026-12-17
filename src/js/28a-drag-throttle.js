  // ---------- High-polling-rate mouse tab drag throttler (Mozilla Bug 1306925 / 1914114)
  // On Windows, Win32 OLE ::DoDragDrop dispatches dragover on every USB mouse poll
  // (500Hz–8000Hz) without coalescing, starving Gecko's RefreshDriver paint ticks while
  // ZenDragAndDrop and Dia tab drag run redundant layout/transform work hundreds of times
  // per second. When enabled via zia.tabs.throttle-high-poll-drag, redundant sidebar
  // dragover events are short-circuited in capture phase while synchronously preserving
  // preventDefault() + dropEffect so Windows OLE cursor feedback stays intact.
  const TAB_DRAG_THROTTLE_PREF = "zia.tabs.throttle-high-poll-drag";
  const TAB_DRAG_THROTTLE_MS_PREF = "zia.tabs.drag-throttle-ms";
  const TAB_DROP_MIME = "application/x-moz-tabbrowser-tab";

  function throttleHighPollTabDrag() {
    let enabled = Services.prefs.getBoolPref(TAB_DRAG_THROTTLE_PREF, false);
    let minIntervalMs = Math.max(2, Math.min(32, Services.prefs.getIntPref(TAB_DRAG_THROTTLE_MS_PREF, 8)));

    watchPrefs(TAB_DRAG_THROTTLE_PREF, () => {
      enabled = Services.prefs.getBoolPref(TAB_DRAG_THROTTLE_PREF, false);
      reset();
    });
    watchPrefs(TAB_DRAG_THROTTLE_MS_PREF, () => {
      minIntervalMs = Math.max(2, Math.min(32, Services.prefs.getIntPref(TAB_DRAG_THROTTLE_MS_PREF, 8)));
    });

    let active = false;
    let lastPass = 0;
    let lastX = NaN;
    let lastY = NaN;
    let lastZone = "";
    let lastMods = -1;
    let lastDropEffect = "";

    const reset = () => {
      active = false;
      lastPass = 0;
      lastX = NaN;
      lastY = NaN;
      lastZone = "";
      lastMods = -1;
      lastDropEffect = "";
    };

    const isTabDragEvent = (event) => {
      const types = event.dataTransfer?.types;
      if (types && typeof types.includes === "function" && types.includes(TAB_DROP_MIME)) {
        return true;
      }
      if (types && typeof types.contains === "function" && types.contains(TAB_DROP_MIME)) {
        return true;
      }
      return false;
    };

    const zoneOf = (event) => {
      const target = event.target;
      if (!target || typeof target.closest !== "function") {
        return "other";
      }
      if (target.closest("zen-library")) {
        return "library";
      }
      if (target.closest("#zia-split-drop")) {
        return "split-drop";
      }
      const toolbox = target.closest("#navigator-toolbox");
      if (!toolbox) {
        return "other";
      }
      const scrollbox = gBrowser?.tabContainer?.arrowScrollbox;
      if (scrollbox && (event.originalTarget === scrollbox._scrollButtonUp || event.originalTarget === scrollbox._scrollButtonDown)) {
        return "scroll-btn";
      }
      if (target.closest("#zen-essentials, .zen-essentials-container")) {
        return "essentials";
      }
      if (target.closest("zen-essentials-promo")) {
        return "promo";
      }
      if (target.closest("#zen-workspaces-button")) {
        return "workspaces";
      }
      if (target.closest("#tabbrowser-tabs")) {
        return "tabs";
      }
      return "sidebar";
    };

    window.addEventListener(
      "dragstart",
      (event) => {
        reset();
        if (!enabled) {
          return;
        }
        const target = event.target;
        if (target?.closest?.("zen-library")) {
          return;
        }
        if (
          isTabDragEvent(event) ||
          target?.closest?.(".tabbrowser-tab, zen-folder, tab-group")
        ) {
          active = true;
        }
      },
      true
    );

    window.addEventListener(
      "dragover",
      (event) => {
        if (!enabled) {
          return;
        }
        if (!active) {
          if (!isTabDragEvent(event)) {
            return;
          }
          active = true;
        }

        const zone = zoneOf(event);
        // Never interfere with Zen Library drags or drags outside the sidebar / split overlay.
        if (zone === "library" || zone === "other") {
          lastPass = 0;
          lastZone = zone;
          lastDropEffect = "";
          return;
        }

        const mods =
          (event.ctrlKey ? 1 : 0) |
          (event.shiftKey ? 2 : 0) |
          (event.altKey ? 4 : 0) |
          (event.metaKey ? 8 : 0);
        const now = performance.now();
        const samePos = event.screenX === lastX && event.screenY === lastY;
        const tooSoon = now - lastPass < minIntervalMs;
        // Rapid back-and-forth across the essentials/tabs boundary still fires at
        // USB mouse poll rate (500-8000Hz); capping transitions across those
        // intra-sidebar zones to minIntervalMs prevents Zen from creating/destroying
        // _fakeEssentialTab multiple times within a single animation frame.
        const intraSidebar =
          (zone === "essentials" || zone === "tabs" || zone === "sidebar") &&
          (lastZone === "essentials" || lastZone === "tabs" || lastZone === "sidebar");

        if (
          lastPass > 0 &&
          mods === lastMods &&
          lastDropEffect &&
          lastDropEffect !== "none" &&
          ((zone === lastZone && (samePos || tooSoon)) || (intraSidebar && tooSoon))
        ) {
          event.preventDefault();
          if (event.dataTransfer) {
            try {
              event.dataTransfer.dropEffect = lastDropEffect;
            } catch {}
          }
          event.stopImmediatePropagation();
          return;
        }

        lastPass = now;
        lastX = event.screenX;
        lastY = event.screenY;
        lastZone = zone;
        lastMods = mods;

        if (zone === "split-drop") {
          lastDropEffect = "move";
        } else {
          let effect = "";
          try {
            effect = gBrowser?.tabContainer?.tabDragAndDrop?.getDropEffectForTabDrag?.(event) || "";
          } catch {}
          lastDropEffect = effect || (event.ctrlKey ? "copy" : "move");
        }
      },
      true
    );

    window.addEventListener("drop", reset, true);
    window.addEventListener("dragend", reset, true);
    window.addEventListener("blur", reset);
  }
