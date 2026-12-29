  function splitLightDark(text) {
    const body = text.trim().match(/^light-dark\(([\s\S]*)\)$/i)?.[1];
    if (!body) {
      return null;
    }
    let depth = 0;
    for (let i = 0; i < body.length; i++) {
      const ch = body[i];
      if (ch === "(") {
        depth++;
      } else if (ch === ")") {
        depth--;
      } else if (ch === "," && depth === 0) {
        return [body.slice(0, i).trim(), body.slice(i + 1).trim()];
      }
    }
    return null;
  }

  function resolveColor(text, lightScheme) {
    if (!text) {
      return null;
    }
    const trimmed = text.trim();
    const pair = splitLightDark(trimmed);
    if (pair && !/light-dark|currentcolor/i.test(pair[lightScheme ? 0 : 1])) {
      const chosen = InspectorUtils.colorToRGBA(pair[lightScheme ? 0 : 1]);
      if (chosen) {
        return [Math.round(chosen.r), Math.round(chosen.g), Math.round(chosen.b), Math.round(chosen.a * 255)];
      }
    }
    // (a plain colour read as it is, without a style pass: a space's gradient has dozens of
    // stops, and restyling the probe for each took tens of milliseconds a reading; #594)
    // (light-dark() and currentcolor depend on the element, so those still go through it)
    const plain = /light-dark|currentcolor/i.test(trimmed) ? null : InspectorUtils.colorToRGBA(trimmed);
    if (plain) {
      return [Math.round(plain.r), Math.round(plain.g), Math.round(plain.b), Math.round(plain.a * 255)];
    }
    let probe = document.getElementById("zia-color-probe");
    if (!probe) {
      probe = document.createElementNS(XHTML_NS, "div");
      probe.id = "zia-color-probe";
      probe.hidden = true;
      root.appendChild(probe);
    }
    probe.style.color = "";
    probe.style.color = trimmed;
    if (!probe.style.color) {
      return null;
    }
    return parseColor(getComputedStyle(probe).color);
  }

  const COLOR_TOKEN = /(?:rgba?|hsla?|color-mix|light-dark|oklch|oklab|lab|lch|color)\((?:[^()]|\([^()]*\))*\)|#[0-9a-fA-F]{3,8}\b|\btransparent\b/g;

  function paintColor(value, lightScheme) {
    if (!/gradient\(/.test(value)) {
      return resolveColor(value, lightScheme);
    }
    const stops = (value.match(COLOR_TOKEN) || []).map((token) => resolveColor(token, lightScheme)).filter(Boolean);
    if (!stops.length) {
      return null;
    }
    return [0, 1, 2, 3].map((i) => Math.round(stops.reduce((sum, c) => sum + c[i], 0) / stops.length));
  }

  let lastMediaSolid = undefined;

  function syncSidebarPaint() {
    const compact = root.getAttribute("zen-compact-mode") === "true";
    const layer = document.getElementById(compact ? "zen-toolbar-background" : "zen-browser-background");
    if (!layer) {
      return;
    }
    const name = compact ? "--zen-main-browser-background-toolbar" : "--zen-main-browser-background";
    const rootStyle = getComputedStyle(root);
    const scheme = rootStyle.colorScheme || "";
    const lightScheme =
      scheme.includes("light") && !scheme.includes("dark")
        ? true
        : scheme.includes("dark") && !scheme.includes("light")
          ? false
          : window.matchMedia("(prefers-color-scheme: light)").matches;
    const mediaHostStyle = getComputedStyle(document.getElementById("zen-media-controls-toolbar") || root);
    const paint = paintColor(getComputedStyle(layer).getPropertyValue(name), lightScheme);
    const tint = resolveColor(mediaHostStyle.getPropertyValue("--zia-media-bg"), lightScheme);
    const base = resolveColor(mediaHostStyle.getPropertyValue("--zia-media-card-base"), lightScheme);
    const next = !paint || !tint || !base ? "" : cssColor(colorOver(tint, colorOver(paint, base)));
    if (next === lastMediaSolid) {
      return;
    }
    lastMediaSolid = next;
    // Set --zia-media-solid on its small consumer containers instead of :root so
    // switching between differently-themed spaces never restyles every tab in the window.
    for (const id of ["zen-media-controls-toolbar", "zen-sidebar-foot-buttons", "zia-download-flight"]) {
      const host = document.getElementById(id);
      if (!host) {
        continue;
      }
      if (!next) {
        host.style.removeProperty("--zia-media-solid");
      } else {
        host.style.setProperty("--zia-media-solid", next);
      }
    }
    if (typeof tintAllMediaCards === "function") {
      tintAllMediaCards();
    }
  }

  function getWorkspaceThemeState(workspace) {
    const picker = window.gZenThemePicker;
    if (picker && workspace && typeof picker.getGradientForWorkspace === "function") {
      try {
        const info = picker.getGradientForWorkspace(workspace, { getGradient: false });
        const hasColors = !!(workspace.theme?.gradientColors?.length);
        return {
          isDarkMode: !!info.isDarkMode,
          isExplicitMode: !!info.isExplicitMode,
          isLight: !info.isDarkMode,
          isDefaultTheme: !info.isExplicitMode && !hasColors,
          primaryColor: info.primaryColor || "",
          paletteStyles: info.paletteStyles || null,
        };
      } catch (err) {
        noteError("light space: workspace theme state", err);
      }
    }
    const isDarkMode = picker ? !!picker.isDarkMode : !window.matchMedia("(prefers-color-scheme: light)").matches;
    return {
      isDarkMode,
      isExplicitMode: false,
      isLight: !isDarkMode,
      isDefaultTheme: true,
      primaryColor: "",
      paletteStyles: null,
    };
  }

  function syncWorkspaceLightState(workspace, lightOverride = null) {
    const wsManager = window.gZenWorkspaces;
    if (!workspace || !wsManager) {
      return;
    }
    const isEl = workspace.nodeType === 1 && workspace.localName === "zen-workspace";
    const wsEl = isEl ? workspace : wsManager.workspaceElement?.(workspace.uuid);
    const wsObj = isEl ? wsManager.getWorkspaceFromId?.(workspace.id) : workspace;
    if (!wsEl) {
      return;
    }
    if (lightOverride === null && typeof wsEl.onGradientCacheChanged === "function" && !wsEl.style.getPropertyValue("--toolbox-textcolor")) {
      try {
        wsEl.onGradientCacheChanged();
      } catch {}
    }
    const light = typeof lightOverride === "boolean" ? lightOverride : getWorkspaceThemeState(wsObj).isLight;
    if (wsEl.hasAttribute("zia-ws-light") !== light) {
      wsEl.toggleAttribute("zia-ws-light", light);
    }
  }

  function syncAllWorkspaceLightStates(forceRefresh = false) {
    const wsManager = window.gZenWorkspaces;
    const picker = window.gZenThemePicker;
    const workspaces = wsManager?.getWorkspaces?.() || [];
    for (const ws of workspaces) {
      if (forceRefresh && picker && typeof picker.invalidateGradientCache === "function") {
        try {
          picker.invalidateGradientCache(ws.uuid);
        } catch {}
      }
      syncWorkspaceLightState(ws);
    }
  }

  const LIGHT_HOST_IDS = [
    "zen-appcontent-wrapper",
    "zen-essentials",
    "zen-sidebar-top-buttons",
    "zen-sidebar-foot-buttons",
    "zia-workspace-slot",
    "zen-media-controls-toolbar",
    "zen-overflow-extensions-list",
    "nav-bar",
    "urlbar",
    "zia-rename-card",
    "zia-settings",
    "zia-welcome",
    "zia-tab-card",
    "zia-folder-card",
    "zia-tip-card",
    "zia-add-popover",
    "zia-snip-overlay",
    "zia-media-preview",
    "zia-swipe",
    "zia-split-drop",
    "zia-download-flight",
    "mainPopupSet",
  ];
  const LIGHT_HOST_ID_SET = new Set(LIGHT_HOST_IDS);
  const LIGHT_HOST_TAGS = new Set(["zen-library", "zen-workspace-creation", "screenshots-buttons"]);

  function applyLightHostAttr(el, light) {
    if (!el || el.nodeType !== 1) {
      return;
    }
    const on = el.getAttribute("zia-light-host") === "true";
    if (light && !on) {
      el.setAttribute("zia-light-host", "true");
    } else if (!light && on) {
      el.removeAttribute("zia-light-host");
    }
  }

  function syncCompactLightToolbarBg() {
    const tbg = document.getElementById("zen-toolbar-background");
    if (!tbg) {
      return;
    }
    const wantBg =
      root.hasAttribute("zia-light") &&
      root.getAttribute("zen-should-be-dark-mode") === "false" &&
      root.getAttribute("privatebrowsingmode") !== "temporary";
    const hasBg = tbg.getAttribute("zia-light-bg") === "true";
    if (wantBg && !hasBg) {
      tbg.setAttribute("zia-light-bg", "true");
    } else if (!wantBg && hasBg) {
      tbg.removeAttribute("zia-light-bg");
    }
    const bbg = document.getElementById("zen-browser-background");
    if (wantBg && bbg) {
      const cur = bbg.style.getPropertyValue("--zen-main-browser-background").trim();
      const old = bbg.style.getPropertyValue("--zen-main-browser-background-old").trim();
      if (cur) {
        if (tbg.style.getPropertyValue("--zia-compact-light-bg") !== cur) {
          tbg.style.setProperty("--zia-compact-light-bg", cur);
        }
      } else if (tbg.style.getPropertyValue("--zia-compact-light-bg")) {
        tbg.style.removeProperty("--zia-compact-light-bg");
      }
      if (old) {
        if (tbg.style.getPropertyValue("--zia-compact-light-bg-old") !== old) {
          tbg.style.setProperty("--zia-compact-light-bg-old", old);
        }
      } else if (tbg.style.getPropertyValue("--zia-compact-light-bg-old")) {
        tbg.style.removeProperty("--zia-compact-light-bg-old");
      }
    } else {
      if (tbg.style.getPropertyValue("--zia-compact-light-bg")) {
        tbg.style.removeProperty("--zia-compact-light-bg");
      }
      if (tbg.style.getPropertyValue("--zia-compact-light-bg-old")) {
        tbg.style.removeProperty("--zia-compact-light-bg-old");
      }
    }
  }

  function syncLightHosts(light) {
    for (const id of LIGHT_HOST_IDS) {
      applyLightHostAttr(document.getElementById(id), light);
    }
    for (const tag of LIGHT_HOST_TAGS) {
      for (const el of document.getElementsByTagName(tag)) {
        applyLightHostAttr(el, light);
      }
    }
    for (const bg of document.getElementsByClassName("zen-toolbar-background")) {
      applyLightHostAttr(bg, light);
    }
    const mainWrap = document.getElementById("zen-main-app-wrapper");
    if (mainWrap) {
      const wantBg =
        light &&
        root.getAttribute("zen-should-be-dark-mode") === "false" &&
        root.getAttribute("privatebrowsingmode") !== "temporary";
      const hasBg = mainWrap.getAttribute("zia-light-bg") === "true";
      if (wantBg && !hasBg) {
        mainWrap.setAttribute("zia-light-bg", "true");
      } else if (!wantBg && hasBg) {
        mainWrap.removeAttribute("zia-light-bg");
      }
    }
    syncCompactLightToolbarBg();
  }

  function syncRootLightSpace() {
    const mark = root.getAttribute("zen-should-be-dark-mode");
    let light = mark === "false";
    if (mark === null) {
      try {
        light = window.gZenThemePicker ? !window.gZenThemePicker.isDarkMode : window.matchMedia("(prefers-color-scheme: light)").matches;
      } catch (err) {
        light = false;
      }
    }
    if (root.hasAttribute("zia-light") !== light) {
      root.toggleAttribute("zia-light", light);
    }
    syncLightHosts(light);
    const wsManager = window.gZenWorkspaces;
    if (wsManager && !wsManager._animatingChange && !wsManager.isChangingWorkspace) {
      const activeWs = wsManager.getActiveWorkspace?.();
      if (activeWs) {
        syncWorkspaceLightState(activeWs, light);
      }
    }
  }

  function wrapPickerInvalidateCache() {
    const picker = window.gZenThemePicker;
    if (!picker || typeof picker.invalidateGradientCache !== "function" || picker.__ziaWsLightInvalidateWrapped) {
      return;
    }
    const origInvalidate = picker.invalidateGradientCache.bind(picker);
    picker.invalidateGradientCache = function (uuid) {
      const res = origInvalidate(uuid);
      try {
        const ws = window.gZenWorkspaces?.getWorkspaceFromId?.(uuid);
        if (ws) {
          syncWorkspaceLightState(ws);
        }
      } catch {}
      return res;
    };
    picker.__ziaWsLightInvalidateWrapped = true;
  }

  // Light spaces (23-light-spaces.css): a space whose colour is light, which
  // Zen marks zen-should-be-dark-mode="false", and also a window with no
  // space colour at all in light mode: Zen leaves the mark off then and
  // goes by the window's own light or dark, so Zia drew its dark look, white
  // text on the pale window. Mirrored to :root[zia-light] and per-workspace
  // zen-workspace[zia-ws-light].
  function watchLightSpace() {
    const onSystemChange = () => {
      syncRootLightSpace();
      syncAllWorkspaceLightStates(true);
    };
    const onThemeObs = () => {
      syncRootLightSpace();
      syncAllWorkspaceLightStates(false);
    };
    const onWsEvent = () => {
      wrapPickerInvalidateCache();
      syncAllWorkspaceLightStates(false);
    };
    syncRootLightSpace();
    wrapPickerInvalidateCache();
    syncAllWorkspaceLightStates(false);
    if (window.gZenWorkspaces?.promiseInitialized) {
      Promise.resolve(window.gZenWorkspaces.promiseInitialized).then(onWsEvent, () => {});
    }
    if (window.gZenThemePicker?.promiseInitialized) {
      Promise.resolve(window.gZenThemePicker.promiseInitialized).then(onWsEvent, () => {});
    }
    const browserBg = document.getElementById("zen-browser-background");
    if (browserBg) {
      new MutationObserver(syncCompactLightToolbarBg).observe(browserBg, {
        attributes: true,
        attributeFilter: ["style"],
      });
    }
    new MutationObserver(syncRootLightSpace).observe(root, { attributes: true, attributeFilter: ["zen-should-be-dark-mode", "zen-default-theme"] });
    new MutationObserver(() => syncLightHosts(root.hasAttribute("zia-light"))).observe(root, {
      attributes: true,
      attributeFilter: ["zia-light"],
    });
    // Shallow childList observer on top-level containers so dynamically mounted
    // overlays/dialogs/library receive zia-light-host without touching #tabbrowser-tabs.
    const onTopMount = (records) => {
      const light = root.hasAttribute("zia-light");
      for (const r of records) {
        for (const node of r.addedNodes) {
          if (node.nodeType !== 1) {
            continue;
          }
          if (
            LIGHT_HOST_ID_SET.has(node.id) ||
            LIGHT_HOST_TAGS.has(node.localName) ||
            node.classList?.contains("zen-toolbar-background")
          ) {
            applyLightHostAttr(node, light);
          }
        }
      }
    };
    const mountObserver = new MutationObserver(onTopMount);
    mountObserver.observe(root, { childList: true });
    if (document.body) {
      mountObserver.observe(document.body, { childList: true });
    }
    const mainWrap = document.getElementById("zen-main-app-wrapper");
    if (mainWrap) {
      mountObserver.observe(mainWrap, { childList: true });
    }
    const mq = window.matchMedia("(prefers-color-scheme: light)");
    mq.addEventListener("change", onSystemChange);
    Services.obs.addObserver(onThemeObs, "zen-theme-change");
    Services.obs.addObserver(onThemeObs, "zen-space-gradient-update");
    watchPrefs("zen.theme.use-system-colors", () => {
      syncAllWorkspaceLightStates(true);
      syncRootLightSpace();
    });
    watchPrefs("zen.view.window.scheme", () => {
      syncAllWorkspaceLightStates(true);
      syncRootLightSpace();
    });
    for (const type of ["ZenWorkspacesUIUpdate", "ZenWorkspaceDataChanged", "AfterWorkspacesSessionRestore"]) {
      window.addEventListener(type, onWsEvent);
    }
    window.addEventListener(
      "unload",
      () => {
        mq.removeEventListener("change", onSystemChange);
        Services.obs.removeObserver(onThemeObs, "zen-theme-change");
        Services.obs.removeObserver(onThemeObs, "zen-space-gradient-update");
      },
      { once: true }
    );
  }

  function watchSidebarPaint() {
    syncSidebarPaint();
    // (once the space's colour has settled: Zen restyles these layers on every frame as it
    // blends one space's colours into the next, and reading each colour stop then
    // recalculated styles several times a frame, more for a gradient with more stops; #594)
    let settling = 0;
    const runSync = () => {
      settling = 0;
      if (window.gZenWorkspaces?._animatingChange) {
        settling = setTimeout(runSync, 200);
        return;
      }
      syncSidebarPaint();
    };
    const settled = new MutationObserver(() => {
      clearTimeout(settling);
      settling = setTimeout(runSync, 120);
    });
    for (const id of ["zen-browser-background", "zen-toolbar-background"]) {
      const layer = document.getElementById(id);
      if (layer) {
        settled.observe(layer, { attributes: true, attributeFilter: ["style"] });
      }
    }
    // (a light space has its own, white music card; compact mode too once it has slid)
    settled.observe(root, { attributes: true, attributeFilter: ["zen-compact-mode", "zen-should-be-dark-mode", "zia-light"] });
  }

  function keepWindowButtonsInSidebar() {
    const manager = window.gZenVerticalTabsManager;
    if (!manager || manager.isWindowsStyledButtons) {
      return;
    }
    const wanted =
      root.getAttribute("zen-right-side") === "true" &&
      root.getAttribute("zen-compact-mode") !== "true" &&
      root.hasAttribute("zen-sidebar-expanded");
    if (!wanted) {
      return;
    }
    const buttons = manager.actualWindowButtons;
    const topButtons = document.getElementById("zen-sidebar-top-buttons");
    if (buttons && topButtons && buttons.parentNode !== topButtons) {
      topButtons.prepend(buttons);
    }
  }

  function watchWindowButtonsSide() {
    const soon = () => setTimeout(keepWindowButtonsInSidebar, 0);
    soon();
    setTimeout(keepWindowButtonsInSidebar, 1000);
    const watcher = new MutationObserver(soon);
    watcher.observe(root, {
      attributes: true,
      attributeFilter: ["zen-right-side", "zen-compact-mode", "zen-sidebar-expanded", "zen-single-toolbar"],
    });
    const navBar = document.getElementById("nav-bar");
    if (navBar) {
      watcher.observe(navBar, { childList: true });
    }
  }

