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
    const paint = paintColor(getComputedStyle(layer).getPropertyValue(name), lightScheme);
    const tint = resolveColor(rootStyle.getPropertyValue("--zia-media-bg"), lightScheme);
    const base = resolveColor(rootStyle.getPropertyValue("--zia-media-card-base"), lightScheme);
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

  // Light spaces (23-light-spaces.css): a space whose colour is light, which
  // Zen marks zen-should-be-dark-mode="false", and also a window with no
  // space colour at all in light mode: Zen leaves the mark off then and
  // goes by the window's own light or dark, so Zia drew its dark look, white
  // text on the pale window. Mirrored to :root[zia-light].
  function watchLightSpace() {
    const update = () => {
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
    };
    update();
    new MutationObserver(update).observe(root, { attributes: true, attributeFilter: ["zen-should-be-dark-mode", "zen-default-theme"] });
    window.matchMedia("(prefers-color-scheme: light)").addEventListener("change", update);
    Services.obs.addObserver(update, "zen-theme-change");
    window.addEventListener("unload", () => Services.obs.removeObserver(update, "zen-theme-change"), { once: true });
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

