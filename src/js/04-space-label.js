  let workspaceSlot = null;
  let movedIndicator = null;
  let movedFromSpace = null;
  let spaceAttrObserver = null;
  let lastSpaceLabelColor = "";
  let activeSpaceLabelAnimMeta = null;

  function animateSpaceLabelColor(label, fromColor, durationMs, easing, startOffsetMs = 0) {
    if (!label || !fromColor || window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      return;
    }
    if (startOffsetMs >= durationMs) {
      activeSpaceLabelAnimMeta = null;
      return;
    }
    if (label.__ziaColorAnim) {
      try {
        label.__ziaColorAnim.cancel();
      } catch {}
      label.__ziaColorAnim = null;
    }
    const toColor = getComputedStyle(label).color;
    if (!toColor || toColor === fromColor || typeof label.animate !== "function") {
      return;
    }
    const meta = { fromColor, durationMs, easing };
    activeSpaceLabelAnimMeta = meta;
    const anim = label.animate(
      { color: [fromColor, toColor] },
      { duration: durationMs, easing }
    );
    if (startOffsetMs > 0) {
      anim.currentTime = startOffsetMs;
    }
    label.__ziaColorAnim = anim;
    const clear = () => {
      if (label.__ziaColorAnim === anim) {
        label.__ziaColorAnim = null;
      }
      if (activeSpaceLabelAnimMeta === meta) {
        activeSpaceLabelAnimMeta = null;
      }
    };
    anim.finished.then(clear, clear);
  }
  const spaceSvgCache = new Map();
  const spaceSvgPending = new Map();
  const MIRRORED_SPACE_ATTRS = ["haspinnedtabs", "collapsedpinnedtabs"];
  // Where the open space's name and icon show: "top" of the sidebar, beside the window
  // buttons; the "icon" only there (with none, the slot has nothing to show); above the tabs,
  // where Zen puts it ("list"); or "none", hidden
  const SPACE_LABEL_PREF = "zia.sidebar.space-label";
  const spaceLabelPlace = () => Services.prefs.getStringPref(SPACE_LABEL_PREF, "top");
  // (in Zen's collapsed sidebar the icon column has no room beside the window buttons: the
  // space's icon goes back above the tabs, where Zen puts it)
  const spaceNameInList = () =>
    spaceLabelPlace() === "list" || document.documentElement.getAttribute("zen-sidebar-expanded") !== "true";

  // (until 2.116.0, two checkboxes: the name above the tabs, and the name hidden with the
  // icon kept. Carried over once, unless a place has been chosen since)
  // (only over the default, which Sine saves as soon as its settings are opened)
  function carryOverSpaceLabelPrefs() {
    const P = Services.prefs;
    const IN_LIST = "zia.sidebar.space-name-in-list";
    const HIDE_NAME = "zia.sidebar.hide-space-name";
    try {
      if (spaceLabelPlace() === "top") {
        if (P.getBoolPref(IN_LIST, false)) {
          P.setStringPref(SPACE_LABEL_PREF, "list");
        } else if (P.getBoolPref(HIDE_NAME, false)) {
          P.setStringPref(SPACE_LABEL_PREF, "icon");
        }
      }
      P.clearUserPref(IN_LIST);
      P.clearUserPref(HIDE_NAME);
    } catch (err) {
      noteError("space label: carry over", err);
    }
  }

  function createWorkspaceSlot() {
    const topButtons = document.getElementById("zen-sidebar-top-buttons");
    if (!topButtons || !window.gZenWorkspaces) {
      return;
    }
    carryOverSpaceLabelPrefs();
    workspaceSlot = document.createElementNS(XHTML_NS, "div");
    workspaceSlot.id = "zia-workspace-slot";
    // (beside the window buttons only where they start the row: where they're elsewhere
    // in it, the name went in after the ⋯ menu and reload rather than first, #489)
    const buttonBox = topButtons.querySelector(":scope > .titlebar-buttonbox-container");
    if (buttonBox && buttonBox === topButtons.firstElementChild) {
      buttonBox.after(workspaceSlot);
    } else {
      topButtons.prepend(workspaceSlot);
    }

    for (const type of ["ZenWorkspacesUIUpdate", "ZenWorkspaceDataChanged", "AfterWorkspacesSessionRestore"]) {
      window.addEventListener(type, () => {
        prewarmSpaceSvgs();
        setTimeout(() => {
          placeWorkspaceIndicator();
          syncSidebarSectionHeaders();
        }, 0);
      });
    }

    let lastPlacedWsId = null;
    const onSpaceSwitch = () => setTimeout(() => {
      lastPlacedWsId = window.gZenWorkspaces?.activeWorkspace || null;
      placeWorkspaceIndicator();
      if (document.documentElement.getAttribute("zen-single-toolbar") === "true") {
        requestAnimationFrame(() => {
          document.getElementById("zen-sidebar-top-buttons")?.overflowable?._onLazyResize?.();
        });
      }
    }, 0);
    watchPrefs(SPACE_LABEL_PREF, onSpaceSwitch);
    new MutationObserver(onSpaceSwitch).observe(document.documentElement, { attributes: true, attributeFilter: ["zen-sidebar-expanded", "zen-single-toolbar"] });
    watchPrefs("zen.workspaces.active", onSpaceSwitch);
    gBrowser.tabContainer.addEventListener("TabSelect", () => {
      const activeId = window.gZenWorkspaces?.activeWorkspace || null;
      if (activeId && activeId === lastPlacedWsId && movedIndicator?.isConnected) {
        return;
      }
      onSpaceSwitch();
    });
    prewarmSpaceSvgs();
    placeWorkspaceIndicator();
    installWorkspaceSwitcherDropdown();
    installSidebarSectionHeaders();
    setTimeout(() => {
      prewarmSpaceSvgs();
      placeWorkspaceIndicator();
      syncSidebarSectionHeaders();
    }, 500);
    setTimeout(() => {
      placeWorkspaceIndicator();
      syncSidebarSectionHeaders();
    }, 2000);
  }

  function syncSpaceLabel(indicator) {
    if (!indicator) {
      return;
    }
    let workspace = null;
    try {
      workspace = gZenWorkspaces.getActiveWorkspace();
    } catch (err) {
      return;
    }
    if (!workspace) {
      return;
    }
    let label = indicator.querySelector("#zia-space-label");
    if (!label) {
      label = document.createElementNS(XHTML_NS, "div");
      label.id = "zia-space-label";
      indicator.prepend(label);
    }

    const rawIcon = typeof workspace.icon === "string" ? workspace.icon : "";
    const visibleIcon = rawIcon.replace(/[\s\u200b-\u200f\u2060\ufe00-\ufe0f\p{Cf}]/gu, "");
    const hasIcon = visibleIcon !== "";
    const icon = hasIcon ? rawIcon.trim() : "";

    const blank = /^[\s\u200b-\u200f\u2060\ufe00-\ufe0f]+|[\s\u200b-\u200f\u2060\ufe00-\ufe0f]+$/gu;
    let text = label.querySelector(".zia-space-name");
    if (!text) {
      label.textContent = "";
      text = document.createElementNS(XHTML_NS, "span");
      text.className = "zia-space-name";
      label.appendChild(text);
    }
    const cleanName = (workspace.name || "").replace(blank, "");
    const labelKey = `${workspace.uuid || ""}\0${cleanName}\0${hasIcon ? icon : ""}`;
    if (label.dataset.ziaLabelKey === labelKey) {
      return;
    }
    label.dataset.ziaLabelKey = labelKey;
    if (text.textContent !== cleanName) {
      text.textContent = cleanName;
    }
    setAttr(label, "title", cleanName || null);

    const mark = label.querySelector(".zia-space-svg");
    for (const name of ["zia-icon", "zia-has-icon", "zia-has-svg"]) {
      label.removeAttribute(name);
    }
    if (!hasIcon) {
      mark?.remove();
      return;
    }
    if (!icon.endsWith(".svg")) {
      mark?.remove();
      label.setAttribute("zia-icon", icon);
      label.setAttribute("zia-has-icon", "true");
      return;
    }
    // Only the browser's and mods' own icon files: never a web address or a
    // file elsewhere on the computer.
    if (!isOwnIconUrl(icon)) {
      mark?.remove();
      return;
    }
    label.setAttribute("zia-has-svg", "true");
    let svgSlot = mark;
    if (!svgSlot) {
      svgSlot = document.createElementNS(XHTML_NS, "span");
      svgSlot.className = "zia-space-svg";
      label.prepend(svgSlot);
    }
    if (svgSlot.dataset.src === icon && svgSlot.firstChild) {
      return;
    }
    svgSlot.dataset.src = icon;
    const cached = spaceSvgCache.get(icon);
    if (cached) {
      svgSlot.replaceChildren(document.importNode(cached, true));
      return;
    }
    svgSlot.replaceChildren();
    loadSpaceSvg(icon).then((node) => {
      if (node && svgSlot.dataset.src === icon) {
        svgSlot.replaceChildren(document.importNode(node, true));
      }
    });
  }

  function loadSpaceSvg(icon) {
    if (!icon || !icon.endsWith(".svg") || !isOwnIconUrl(icon)) {
      return Promise.resolve(null);
    }
    if (spaceSvgCache.has(icon)) {
      return Promise.resolve(spaceSvgCache.get(icon));
    }
    if (spaceSvgPending.has(icon)) {
      return spaceSvgPending.get(icon);
    }
    const req = fetch(icon)
      .then((response) => response.text())
      .then((source) => {
        // (only a real SVG is parsed: anything else, or a file still
        // carrying the build's # lines, logged an XML parsing error for
        // every space)
        const svgText = svgSourceOf(source);
        if (!svgText) {
          return null;
        }
        const colored = svgText
          .replace(/context-(?:fill|stroke)-opacity/g, "1")
          .replace(/context-(?:fill|stroke)/g, "currentColor")
          .replace(/\b(fill|stroke)="(?:#000(?:000)?|black)"/gi, '$1="currentColor"')
          .replace(/(fill|stroke)\s*:\s*(?:#000(?:000)?|black)/gi, "$1:currentColor");
        const parsed = new DOMParser().parseFromString(colored, "image/svg+xml");
        const node = parsed.documentElement;
        if (!node || node.localName !== "svg") {
          return null;
        }
        cleanSvg(node);
        spaceSvgCache.set(icon, node);
        return node;
      })
      .catch(() => null)
      .finally(() => {
        spaceSvgPending.delete(icon);
      });
    spaceSvgPending.set(icon, req);
    return req;
  }

  function prewarmSpaceSvgs() {
    try {
      const workspaces = window.gZenWorkspaces?.getWorkspaces?.() || [];
      for (const workspace of workspaces) {
        const icon = typeof workspace?.icon === "string" ? workspace.icon.trim() : "";
        if (icon.endsWith(".svg") && isOwnIconUrl(icon) && !spaceSvgCache.has(icon)) {
          loadSpaceSvg(icon);
        }
      }
    } catch {}
  }

  const OWN_ICON_SCHEMES = ["chrome:", "resource:"];

  function isOwnIconUrl(icon) {
    try {
      return OWN_ICON_SCHEMES.includes(new URL(icon, "chrome://browser/content/browser.xhtml").protocol);
    } catch (err) {
      return false;
    }
  }

  // An icon is only shapes: drop anything that could run or load something
  // before it goes into the browser's own window.
  function cleanSvg(svg) {
    for (const node of svg.querySelectorAll("script, foreignObject, iframe, embed, object, audio, video")) {
      node.remove();
    }
    for (const node of [svg, ...svg.querySelectorAll("*")]) {
      for (const attr of [...node.attributes]) {
        const name = attr.name.toLowerCase();
        const value = attr.value.trim().toLowerCase();
        const isLink = name === "href" || name.endsWith(":href") || name === "src";
        if (name.startsWith("on") || (isLink && !value.startsWith("#")) || value.startsWith("javascript:")) {
          node.removeAttributeNode(attr);
        }
      }
    }
  }

  function removeSpaceLabel(indicator) {
    indicator?.querySelector("#zia-space-label")?.remove();
  }

  function mirrorSpaceAttributes(space) {
    for (const name of MIRRORED_SPACE_ATTRS) {
      setAttr(workspaceSlot, name, space?.hasAttribute(name) ? space.getAttribute(name) : null);
    }
  }

  function placeWorkspaceIndicator() {
    if (!workspaceSlot) {
      return;
    }
    let space = null;
    let indicator = null;
    try {
      space = gZenWorkspaces.activeWorkspaceElement;
      indicator = space?.indicator;
    } catch (err) {
      return;
    }

    const inList = spaceNameInList();
    setFlag("zia-space-name-in-list", inList);
    if (inList) {
      indicator = null;
      spaceAttrObserver?.disconnect();
      mirrorSpaceAttributes(null);
    }

    let carryMeta = null;
    let carryElapsed = 0;
    if (movedIndicator && movedIndicator !== indicator && movedFromSpace?.isConnected) {
      const oldLabel = movedIndicator.querySelector("#zia-space-label");
      if (oldLabel?.__ziaColorAnim && activeSpaceLabelAnimMeta) {
        carryMeta = activeSpaceLabelAnimMeta;
        carryElapsed = Number(oldLabel.__ziaColorAnim.currentTime) || 0;
        try {
          oldLabel.__ziaColorAnim.cancel();
        } catch {}
        oldLabel.__ziaColorAnim = null;
      } else if (oldLabel) {
        lastSpaceLabelColor = getComputedStyle(oldLabel).color || lastSpaceLabelColor;
      }
      removeSpaceLabel(movedIndicator);
      movedFromSpace.prepend(movedIndicator);
      movedIndicator = null;
      movedFromSpace = null;
    }

    if (indicator && indicator.parentNode !== workspaceSlot) {
      workspaceSlot.append(indicator);
      movedIndicator = indicator;
      movedFromSpace = space;
    }

    if (inList) {
      setFlag("zia-workspace-slot", false);
      return;
    }

    syncSpaceLabel(indicator);
    const syncedLabel = indicator?.querySelector("#zia-space-label");
    if (carryMeta && syncedLabel) {
      animateSpaceLabelColor(syncedLabel, carryMeta.fromColor, carryMeta.durationMs, carryMeta.easing, carryElapsed);
      lastSpaceLabelColor = "";
    } else if (lastSpaceLabelColor && syncedLabel) {
      const topBtns = document.getElementById("zen-sidebar-top-buttons");
      if (topBtns?.hasAttribute("zia-ws-theme-anim")) {
        const ms = parseFloat(topBtns.style.getPropertyValue("--zia-ws-theme-ms")) || 340;
        const ease = topBtns.style.getPropertyValue("--zia-ws-theme-ease") || "cubic-bezier(0.22, 1, 0.36, 1)";
        animateSpaceLabelColor(syncedLabel, lastSpaceLabelColor, ms, ease);
        lastSpaceLabelColor = "";
      }
    }
    // (hidden, or the icon only with no icon to show: the slot is blank, and where it starts the
    // row it steps out, as with the name above the tabs. Empty, it still stretched across the
    // row and kept the buttons pushed to its end; beside macOS's traffic lights it stays: the
    // stylesheet)
    const label = indicator?.querySelector("#zia-space-label");
    const place = spaceLabelPlace();
    const single = document.documentElement.getAttribute("zen-single-toolbar") === "true";
    const iconOnly = place === "icon" || (single && place === "top");
    const blank = !!label && (place === "none" || (iconOnly && !label.matches("[zia-has-icon], [zia-has-svg]")));
    const wasBlank = workspaceSlot.getAttribute("zia-blank") === "true";
    setAttr(workspaceSlot, "zia-blank", blank ? "true" : null);
    if (single && wasBlank !== blank) {
      requestAnimationFrame(() => {
        document.getElementById("zen-sidebar-top-buttons")?.overflowable?._onLazyResize?.();
      });
    }

    spaceAttrObserver?.disconnect();
    mirrorSpaceAttributes(space);
    if (space) {
      spaceAttrObserver = new MutationObserver(() => mirrorSpaceAttributes(space));
      spaceAttrObserver.observe(space, { attributes: true, attributeFilter: MIRRORED_SPACE_ATTRS });
    }
    setFlag("zia-workspace-slot", !!indicator);
  }

  // ---------- Native Dia-style Space Switcher dropdown on workspace icon click ----------
  let spaceSwitcherPopup = null;
  let spaceSwitcherBound = false;
  let lastSpacePopupHiddenAt = 0;

  function spaceDotSvgDataUri(ws) {
    let fill = "rgba(155, 162, 178, 0.9)";
    try {
      const colors = ws?.theme?.gradientColors;
      if (Array.isArray(colors) && colors.length) {
        const primary = colors.find((c) => c?.isPrimary) || colors[0];
        if (Array.isArray(primary?.c) && primary.c.length >= 3) {
          fill = `rgb(${Math.round(primary.c[0])},${Math.round(primary.c[1])},${Math.round(primary.c[2])})`;
        } else if (typeof primary?.c === "string" && primary.c.trim()) {
          fill = primary.c.trim();
        }
      }
    } catch {}
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 12 12"><circle cx="6" cy="6" r="4.8" fill="${fill}"/></svg>`;
    return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  }

  function getWorkspacesSync() {
    try {
      const direct = window.gZenWorkspaces?.getWorkspaces?.();
      if (Array.isArray(direct) && direct.length) {
        return direct;
      }
      const cached = window.gZenWorkspaces?._workspaceCache?.workspaces;
      if (Array.isArray(cached) && cached.length) {
        return cached;
      }
    } catch {}
    return [];
  }

  function populateSpaceSwitcherPopup(popup) {
    popup.replaceChildren();
    const workspaces = getWorkspacesSync();
    const activeId = window.gZenWorkspaces?.activeWorkspace || "";
    const blank = /^[\s\u200b-\u200f\u2060\ufe00-\ufe0f]+|[\s\u200b-\u200f\u2060\ufe00-\ufe0f]+$/gu;

    for (const ws of workspaces) {
      if (!ws?.uuid) {
        continue;
      }
      const item = document.createXULElement("menuitem");
      item.setAttribute("type", "checkbox");
      item.className = "menuitem-iconic zia-space-menu-item";
      const cleanName = (ws.name || "Space").replace(blank, "") || "Space";
      item.setAttribute("label", cleanName);
      item.setAttribute("image", spaceDotSvgDataUri(ws));
      if (ws.uuid === activeId) {
        item.setAttribute("checked", "true");
      }
      item.addEventListener("command", () => {
        try {
          if (ws.uuid !== window.gZenWorkspaces?.activeWorkspace) {
            window.gZenWorkspaces?.changeWorkspaceWithID?.(ws.uuid);
          }
        } catch (err) {
          noteError("space switcher: change workspace", err);
        }
      });
      popup.appendChild(item);
    }

    const newItem = document.createXULElement("menuitem");
    newItem.setAttribute("label", "New Space\u2026");
    newItem.addEventListener("command", () => {
      try {
        const cmd = document.getElementById("cmd_zenOpenWorkspaceCreation");
        if (cmd) {
          cmd.doCommand();
        } else {
          window.gZenWorkspaces?.openWorkspaceCreation?.();
        }
      } catch (err) {
        noteError("space switcher: new space", err);
      }
    });
    popup.appendChild(newItem);

    popup.appendChild(document.createXULElement("menuseparator"));

    const themeItem = document.createXULElement("menuitem");
    themeItem.setAttribute("label", "Change Theme\u2026");
    themeItem.addEventListener("command", () => {
      try {
        document.getElementById("cmd_zenOpenZenThemePicker")?.doCommand();
      } catch (err) {
        noteError("space switcher: theme picker", err);
      }
    });
    popup.appendChild(themeItem);

    const settingsItem = document.createXULElement("menuitem");
    settingsItem.setAttribute("label", "Space Settings");
    settingsItem.addEventListener("command", () => {
      try {
        const manageCmd = Services.prefs.getBoolPref("zen.library.enabled", false)
          ? document.getElementById("cmd_zenManageWorkspaces")
          : null;
        const routeCmd = document.getElementById("cmd_zenOpenSpaceRoutingSettings");
        if (manageCmd) {
          manageCmd.doCommand();
        } else if (routeCmd) {
          routeCmd.doCommand();
        } else if (typeof window.openPreferences === "function") {
          window.openPreferences("paneZenLooks");
        }
      } catch (err) {
        noteError("space switcher: settings", err);
      }
    });
    popup.appendChild(settingsItem);
  }

  function ensureSpaceSwitcherPopup() {
    if (spaceSwitcherPopup?.isConnected) {
      return spaceSwitcherPopup;
    }
    const popupSet = document.getElementById("mainPopupSet") || root;
    const popup = document.createXULElement("menupopup");
    popup.id = "zia-space-switcher-popup";
    popup.addEventListener("popupshowing", (ev) => {
      if (ev.target === popup) {
        populateSpaceSwitcherPopup(popup);
      }
    });
    popup.addEventListener("popuphidden", (ev) => {
      if (ev.target === popup) {
        lastSpacePopupHiddenAt = performance.now();
      }
    });
    popupSet.appendChild(popup);
    spaceSwitcherPopup = popup;
    return popup;
  }

  function installWorkspaceSwitcherDropdown() {
    if (spaceSwitcherBound) {
      return;
    }
    spaceSwitcherBound = true;
    document.addEventListener(
      "click",
      (event) => {
        if (event.button !== 0) {
          return;
        }
        const indicator = event.target?.closest?.(".zen-current-workspace-indicator");
        if (!indicator) {
          return;
        }
        if (event.target?.closest?.(".zen-workspaces-actions, .zen-workspace-move-tabs-button")) {
          return;
        }
        event.preventDefault();
        event.stopPropagation();
        event.stopImmediatePropagation();
        const popup = ensureSpaceSwitcherPopup();
        if (popup.state === "open" || popup.state === "showing") {
          popup.hidePopup();
          return;
        }
        if (performance.now() - lastSpacePopupHiddenAt < 180) {
          return;
        }
        const anchor = indicator.querySelector("#zia-space-label") || indicator;
        try {
          popup.openPopup(anchor, "after_start", 0, 4, false, false);
        } catch (err) {
          noteError("space switcher: open popup", err);
        }
      },
      true
    );
  }

  // ---------- Interactive Collapsible "Pinned" & "Recents" Section Headers ----------
  let sectionHeadersBound = false;
  // GPU-only OMTA accordion collapse/expand (transform + opacity only: zero per-frame
  // layout/reflow, zero offscreen tab frame teardown, early-exit viewport scan).
  // Matches Pinned tabs' 420ms spring (0.62 arrival + bounce) when zia.folders.bounce is on,
  // or Zen's 240ms cubic-bezier(0.32, 0.72, 0, 1) when off.
  const RECENTS_PLAIN_MS = 240;
  const RECENTS_PLAIN_EASING = "cubic-bezier(0.32, 0.72, 0, 1)";
  const RECENTS_MAX_ANIM_ITEMS = 60;

  function isSelectedRecentsChild(el) {
    if (!el) {
      return false;
    }
    if (el.classList?.contains("tabbrowser-tab")) {
      return el.hasAttribute("visuallyselected");
    }
    if (el.localName === "tab-group" || el.localName === "zen-folder") {
      return !!el.querySelector(".tabbrowser-tab[visuallyselected]");
    }
    return false;
  }

  function currentTranslateY(el) {
    try {
      const tf = getComputedStyle(el).transform;
      if (!tf || tf === "none") {
        return 0;
      }
      const m = new DOMMatrixReadOnly(tf);
      return Number.isFinite(m.m42) ? m.m42 : 0;
    } catch {
      return 0;
    }
  }

  function setRecentsCollapsed(ws, collapse) {
    if (!ws) {
      return;
    }
    const currentlyCollapsed = ws.hasAttribute("zia-recents-collapsed");
    if (currentlyCollapsed === collapse) {
      return;
    }

    const normalSection = ws.querySelector(":scope .zen-workspace-normal-tabs-section");
    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (!normalSection || reducedMotion || typeof normalSection.animate !== "function") {
      ws.__ziaRecentsAnim?.cancel();
      ws.__ziaRecentsAnim = null;
      setAttr(ws, "zia-recents-animating", null);
      setAttr(ws, "zia-recents-collapsed", collapse ? "true" : null);
      return;
    }

    // Snapshot mid-flight compositor states (translateY + opacity) before canceling
    // so rapid clicks reverse seamlessly on the GPU without snapping.
    const settledStates = new Map();
    if (ws.__ziaRecentsAnim) {
      const prev = ws.__ziaRecentsAnim;
      for (const el of prev.itemEls || []) {
        if (!el.isConnected) {
          continue;
        }
        const op = parseFloat(getComputedStyle(el).opacity);
        settledStates.set(el, {
          y: currentTranslateY(el),
          opacity: Number.isFinite(op) ? op : 1,
        });
      }
      prev.cancel();
      ws.__ziaRecentsAnim = null;
    }

    const token = (ws.__ziaRecentsAnimToken || 0) + 1;
    ws.__ziaRecentsAnimToken = token;

    // On expand, unhide the container first (with zia-recents-animating active) and do one
    // layout flush via normalSection.getBoundingClientRect() so getBoundsWithoutFlushing works.
    if (!collapse) {
      setAttr(ws, "zia-recents-animating", "true");
      setAttr(ws, "zia-recents-collapsed", null);
    }

    const sectionRect = normalSection.getBoundingClientRect();
    const wsRect = window.windowUtils?.getBoundsWithoutFlushing
      ? window.windowUtils.getBoundsWithoutFlushing(ws)
      : ws.getBoundingClientRect();
    const vpTop = wsRect.height > 0 ? wsRect.top : 0;
    const vpBottom = wsRect.height > 0 ? wsRect.bottom : window.innerHeight;
    const anchorTop = sectionRect.top;

    const getBounds = (el) =>
      window.windowUtils?.getBoundsWithoutFlushing
        ? window.windowUtils.getBoundsWithoutFlushing(el)
        : el.getBoundingClientRect();

    const selectedChild = normalSection.querySelector(
      ":scope > .tabbrowser-tab[visuallyselected], :scope > :is(tab-group, zen-folder):has(.tabbrowser-tab[visuallyselected])"
    );
    const selRect = selectedChild ? getBounds(selectedChild) : null;
    const selHeight = selRect && selRect.height > 0 ? selRect.height : 0;
    const selTop = selRect ? selRect.top : Infinity;
    const selOnscreen = !!selRect && selRect.height > 0 && selRect.bottom >= vpTop - 80 && selRect.top <= vpBottom + 120;

    // Early-exit viewport scan: check periphery first (order: -1 when show-newtab-button-top),
    // then scan children top-to-bottom and break immediately past vpBottom + 80 (O(visible),
    // never scanning hundreds of offscreen tabs).
    const visibleItems = [];
    const seen = new Set();
    const considerItem = (el) => {
      if (!el || seen.has(el) || el === selectedChild) {
        return "skip";
      }
      if (el.id !== "tabbrowser-arrowscrollbox-periphery") {
        if (el.classList?.contains("tabbrowser-tab")) {
          if (el.hidden) {
            return "skip";
          }
        } else if (el.localName !== "tab-group" && el.localName !== "zen-folder") {
          return "skip";
        }
      }
      const r = getBounds(el);
      if (r.height <= 0) {
        return "skip";
      }
      if (r.bottom < vpTop - 80) {
        return "above";
      }
      if (r.top > vpBottom + 80) {
        return "below";
      }
      seen.add(el);
      visibleItems.push({ el, top: r.top });
      return "added";
    };

    const periphery = normalSection.querySelector(":scope > #tabbrowser-arrowscrollbox-periphery");
    if (periphery) {
      considerItem(periphery);
    }

    for (const el of normalSection.children) {
      if (visibleItems.length >= RECENTS_MAX_ANIM_ITEMS) {
        break;
      }
      const status = considerItem(el);
      if (status === "below") {
        break;
      }
    }

    if (collapse) {
      setAttr(ws, "zia-recents-animating", "true");
      setAttr(ws, "zia-recents-collapsed", "true");
    }

    if (!visibleItems.length && !selectedChild) {
      setAttr(ws, "zia-recents-animating", null);
      return;
    }

    const useBounce = bounceOn();
    const anims = [];
    const touchedEls = [];
    const activeItemEls = [];

    const cleanup = () => {
      for (const anim of anims) {
        try {
          anim.cancel();
        } catch {}
      }
      for (const el of touchedEls) {
        el.style.removeProperty("z-index");
        el.style.removeProperty("position");
        el.style.removeProperty("pointer-events");
      }
      if (ws.__ziaRecentsAnimToken === token) {
        setAttr(ws, "zia-recents-animating", null);
        ws.__ziaRecentsAnim = null;
      }
    };

    const runTransformFade = (el, fromY, toY, fromOp, toOp, bouncePx = 0) => {
      activeItemEls.push(el);
      if (useBounce) {
        const midY = toY + bouncePx;
        anims.push(
          el.animate(
            [
              { transform: `translateY(${fromY}px)`, opacity: String(fromOp), offset: 0, easing: "cubic-bezier(0.25, 1, 0.5, 1)" },
              { transform: `translateY(${midY}px)`, opacity: String(toOp), offset: FOLDER_ARRIVE, easing: "cubic-bezier(0.42, 0, 0.58, 1)" },
              { transform: `translateY(${toY}px)`, opacity: String(toOp), offset: 1 },
            ],
            { duration: FOLDER_SPRING_MS, easing: "linear", fill: "forwards" }
          )
        );
      } else {
        anims.push(
          el.animate(
            [
              { transform: `translateY(${fromY}px)`, opacity: String(fromOp) },
              { transform: `translateY(${toY}px)`, opacity: String(toOp) },
            ],
            { duration: RECENTS_PLAIN_MS, easing: RECENTS_PLAIN_EASING, fill: "forwards" }
          )
        );
      }
    };

    // Visible non-selected items glide along the exact accordion trajectory:
    // items above selectedChild collapse into anchorTop; items below collapse into anchorTop + selHeight.
    // Because layout heights never change mid-animation, offscreen tabs remain offscreen below the fold
    // with zero display:none frame teardown and zero per-frame layout reflow.
    for (const { el, top } of visibleItems) {
      const targetY = selectedChild && top > selTop ? anchorTop + selHeight : anchorTop;
      const collapsedDy = targetY - top;
      const settled = settledStates.get(el);
      const fromY = settled ? settled.y : collapse ? 0 : collapsedDy;
      const toY = collapse ? collapsedDy : 0;
      const fromOp = settled ? settled.opacity : collapse ? 1 : 0;
      const toOp = collapse ? 0 : 1;

      el.style.pointerEvents = "none";
      touchedEls.push(el);
      runTransformFade(el, fromY, toY, fromOp, toOp, 0);
    }

    // Selected unpinned tab stays above fading siblings and glides smoothly to/from slot #1 (anchorTop)
    // with the subtle spring overshoot bounce matching Pinned tabs.
    if (selectedChild && selRect && selRect.height > 0) {
      const collapsedDy = anchorTop - selRect.top;
      const settled = settledStates.get(selectedChild);
      let fromY;
      let fromOp;
      let toY;
      let toOp;
      if (selOnscreen || settled) {
        fromY = settled ? settled.y : collapse ? 0 : collapsedDy;
        toY = collapse ? collapsedDy : 0;
        fromOp = settled ? settled.opacity : 1;
        toOp = 1;
      } else {
        // Active tab is far offscreen below: gently glide into/out of anchorTop instead of flying 1500px.
        fromY = collapse ? collapsedDy + 48 : collapsedDy;
        toY = collapse ? collapsedDy : collapsedDy + 48;
        fromOp = collapse ? 0 : 1;
        toOp = collapse ? 1 : 0;
      }
      selectedChild.style.position = "relative";
      selectedChild.style.zIndex = "2";
      touchedEls.push(selectedChild);
      const bouncePx = collapse ? -FOLDER_CLOSE_BOUNCE_PX : FOLDER_OVERSHOOT_PX;
      runTransformFade(selectedChild, fromY, toY, fromOp, toOp, bouncePx);
    }

    ws.__ziaRecentsAnim = { cancel: cleanup, token, itemEls: activeItemEls };
    Promise.all(anims.map((a) => a.finished.catch(() => {}))).then(() => {
      if (ws.__ziaRecentsAnimToken === token) {
        cleanup();
      }
    });
  }

  function makeSectionChevronSvg() {
    const svg = document.createElementNS(SVG_NS, "svg");
    svg.setAttribute("class", "zia-section-chevron");
    svg.setAttribute("viewBox", "0 0 12 12");
    svg.setAttribute("width", "11");
    svg.setAttribute("height", "11");
    svg.setAttribute("fill", "none");
    svg.setAttribute("aria-hidden", "true");
    const path = document.createElementNS(SVG_NS, "path");
    path.setAttribute("d", "M2.5 4.25 L6 7.75 L9.5 4.25");
    path.setAttribute("stroke", "currentColor");
    path.setAttribute("stroke-width", "1.5");
    path.setAttribute("stroke-linecap", "round");
    path.setAttribute("stroke-linejoin", "round");
    svg.appendChild(path);
    return svg;
  }

  function makeSectionHeaderButton(label, extraClass, onClick) {
    const btn = document.createElementNS(XHTML_NS, "button");
    btn.type = "button";
    btn.className = `zia-section-header ${extraClass}`;
    const span = document.createElementNS(XHTML_NS, "span");
    span.textContent = label;
    btn.append(span, makeSectionChevronSvg());
    btn.addEventListener("click", (event) => {
      if (event.button !== 0) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      onClick();
    });
    return btn;
  }

  function patchWorkspaceScrollableElements(ws) {
    const scrollbox = ws?.scrollbox || ws?.querySelector?.(":scope > .workspace-arrowscrollbox");
    if (!scrollbox || typeof scrollbox._getScrollableElements !== "function" || scrollbox._getScrollableElements.__ziaPatched) {
      return;
    }
    const origGetScrollable = scrollbox._getScrollableElements.bind(scrollbox);
    const wrapped = () => {
      let els = origGetScrollable();
      if (ws.hasAttribute("collapsedpinnedtabs")) {
        const pinnedSec = ws.pinnedTabsContainer || ws.querySelector(":scope .zen-workspace-pinned-tabs-section");
        if (pinnedSec) {
          const hasPinsActive = ws.hasAttribute("zia-pins-has-active");
          const selectedInPins = hasPinsActive || pinnedSec.contains(gBrowser.selectedTab);
          // Collapsed pinned items are shifted above the scrollbox top via negative marginTop,
          // which makes arrowscrollbox's isAtEdge(elements[0], true) return false even at scrollTop === 0
          // and leaves Zen's top overflow divider line stuck visible.
          els = els.filter((el) => {
            if (!pinnedSec.contains(el)) {
              return true;
            }
            if (el.classList?.contains("pinned-tabs-container-separator")) {
              return true;
            }
            if (!selectedInPins) {
              return false;
            }
            if (hasPinsActive) {
              return el.hasAttribute?.("zia-pins-keep");
            }
            if (el.classList?.contains("tabbrowser-tab")) {
              return el.hasAttribute("visuallyselected") || el.selected;
            }
            return !!el.querySelector?.(".tabbrowser-tab:is([visuallyselected], [selected])");
          });
        }
      }
      if (ws.hasAttribute("zia-recents-collapsed")) {
        const normalSec = ws.tabsContainer || ws.querySelector(":scope .zen-workspace-normal-tabs-section");
        if (normalSec) {
          els = els.filter((el) => !normalSec.contains(el) || isSelectedRecentsChild(el));
        }
      }
      const header = ws.querySelector(":scope .zia-pinned-header");
      if (header && ws.hasAttribute("haspinnedtabs") && document.documentElement.getAttribute("zen-sidebar-expanded") === "true") {
        els = [header, ...els];
      }
      return els;
    };
    wrapped.__ziaPatched = true;
    scrollbox._getScrollableElements = wrapped;
  }

  function syncSidebarSectionHeaders() {
    const workspaces = document.querySelectorAll("zen-workspace");
    for (const ws of workspaces) {
      patchWorkspaceScrollableElements(ws);
      const pinnedSection = ws.querySelector(":scope .zen-workspace-pinned-tabs-section");
      if (pinnedSection?.parentNode) {
        const prev = pinnedSection.previousElementSibling;
        if (!prev || !prev.classList.contains("zia-pinned-header")) {
          // Insert as a sibling BEFORE pinnedTabsContainer so pinnedTabsContainer.children.length
          // is never altered (ZenSpace.checkPinsExistence depends on that exact count).
          const pinnedBtn = makeSectionHeaderButton("Pinned", "zia-pinned-header", () => {
            try {
              ws.collapsiblePins?.toggle?.();
            } catch (err) {
              noteError("section header: toggle pinned", err);
            }
          });
          pinnedSection.before(pinnedBtn);
        }
      }
      const sep = pinnedSection?.querySelector(":scope > .pinned-tabs-container-separator");
      if (sep && !sep.querySelector(":scope > .zia-recents-header")) {
        const recentsBtn = makeSectionHeaderButton("Recents", "zia-recents-header", () => {
          setRecentsCollapsed(ws, !ws.hasAttribute("zia-recents-collapsed"));
        });
        sep.prepend(recentsBtn);
      }
    }
  }

  function installSidebarSectionHeaders() {
    syncSidebarSectionHeaders();
    if (sectionHeadersBound) {
      return;
    }
    sectionHeadersBound = true;
    // Auto-expand Recents when a new unpinned tab opens in a collapsed workspace
    gBrowser.tabContainer.addEventListener("TabOpen", (event) => {
      const tab = event.target;
      if (!tab || tab.pinned || tab.hasAttribute("zen-essential")) {
        return;
      }
      const ws = tab.closest?.("zen-workspace") || window.gZenWorkspaces?.activeWorkspaceElement;
      if (ws?.hasAttribute("zia-recents-collapsed")) {
        setRecentsCollapsed(ws, false);
      }
    });
  }

