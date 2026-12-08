  function watchCompactTopRow() {
    const navBar = document.getElementById("nav-bar");
    if (!navBar) {
      return;
    }
    const inCompactMode = () => root.getAttribute("zen-compact-mode") === "true";

    function moveTopRow() {
      if (!inCompactMode()) {
        return;
      }
      const titlebar = document.getElementById("titlebar");
      const topButtons = document.getElementById("zen-sidebar-top-buttons");
      if (!titlebar || !topButtons) {
        return;
      }
      // Zen's collapsed sidebar, an icon column: too narrow for the row. It stays in the
      // toolbar, where Zen keeps it, the window buttons first (31-collapsed-sidebar)
      if (root.getAttribute("zen-sidebar-expanded") !== "true") {
        if (topButtons.parentElement === titlebar) {
          navBar.prepend(topButtons);
          const buttons = window.gZenVerticalTabsManager?.actualWindowButtons;
          if (buttons && buttons.parentElement === topButtons && !window.gZenVerticalTabsManager?.isWindowsStyledButtons) {
            navBar.prepend(buttons);
          }
        }
        return;
      }
      if (topButtons.parentElement !== titlebar) {
        titlebar.prepend(topButtons);
      }
      // Windows' minimise, maximise and close stay top right, where Zen puts
      // them; only macOS's traffic lights join the sidebar's top row.
      if (window.gZenVerticalTabsManager?.isWindowsStyledButtons) {
        return;
      }
      const buttons = window.gZenVerticalTabsManager?.actualWindowButtons;
      if (buttons && buttons.parentElement !== topButtons) {
        topButtons.prepend(buttons);
      }
    }

    new MutationObserver(moveTopRow).observe(navBar, { childList: true });

    const toolbox = document.getElementById("navigator-toolbox");
    const SIDEBAR_SHOWN_ATTRS = ["zen-has-hover", "zen-user-show", "zen-has-empty-tab", "flash-popup", "has-popup-menu", "movingtab", "zen-compact-mode-active"];

    const isPanelShown = () => inCompactMode() && !!toolbox && SIDEBAR_SHOWN_ATTRS.some((name) => toolbox.hasAttribute(name));

    const hideToolbarOnPanel = () => {
      try {
        return Services.prefs.getBoolPref("zia.compact.hide-toolbar", false);
      } catch {
        return false;
      }
    };

    function syncPanelOpen() {
      setFlag("zia-panel-open", hideToolbarOnPanel() && isPanelShown());
      if (covered().length > 0 || coverLast !== "") {
        followCover();
      }
    }

    // The top toolbar stays up while the sidebar is out, cut away only where
    // the sidebar covers it (see-through, the address showed through it).
    // It follows the sidebar as it slides, frame by frame, until it settles,
    // without forcing a synchronous layout flush on #navigator-toolbox (which
    // would stall every frame on profiles with thousands of tabs).
    const boundsOf = (el) => {
      try {
        if (typeof window.windowUtils?.getBoundsWithoutFlushing === "function") {
          return window.windowUtils.getBoundsWithoutFlushing(el);
        }
      } catch {}
      return el.getBoundingClientRect();
    };
    const covered = () => {
      if (root.getAttribute("zen-single-toolbar") === "true" || hideToolbarOnPanel()) {
        return [];
      }
      try {
        if (Services.prefs.getBoolPref("zen.view.compact.hide-toolbar", false)) {
          const navWrap = document.getElementById("zen-appcontent-navbar-wrapper");
          if (
            !navWrap ||
            (!navWrap.hasAttribute("zen-has-hover") &&
              !navWrap.hasAttribute("has-popup-menu") &&
              !navWrap.hasAttribute("zen-compact-mode-active"))
          ) {
            return [];
          }
        }
      } catch {}
      return [
        document.getElementById("zen-appcontent-navbar-container"),
        document.getElementById("urlbar"),
      ].filter((el) => el && !toolbox?.contains(el));
    };
    const clearCoveredClips = () => {
      for (const id of ["zen-appcontent-navbar-container", "urlbar"]) {
        const el = document.getElementById(id);
        if (el && el.style.clipPath) {
          el.style.clipPath = "";
        }
      }
      coverLast = "";
    };
    function cutUnder(el, over) {
      let start = 0;
      let end = 0;
      if (over && el.getAttribute("breakout-extend") !== "true") {
        const box = boundsOf(el);
        const across = over.bottom > box.top && over.top < box.bottom && over.right > box.left && over.left < box.right;
        if (across) {
          const onLeft = over.left + over.width / 2 < window.innerWidth / 2;
          start = onLeft ? Math.min(box.width, Math.max(0, over.right - box.left)) : 0;
          end = onLeft ? 0 : Math.min(box.width, Math.max(0, box.right - over.left));
        }
      }
      const clip = start || end ? `inset(0 ${Math.ceil(end)}px 0 ${Math.ceil(start)}px)` : "";
      if (el.style.clipPath !== clip) {
        el.style.clipPath = clip;
      }
      return clip;
    }
    let coverFrame = 0;
    let coverStill = 0;
    let coverLast = "";
    let coverPad = null;
    let coverGeo = null;
    const parseTranslateX = (raw, width, closedDelta) => {
      if (!raw || raw === "none") {
        return 0;
      }
      const text = String(raw).trim();
      const first = text.split(/\s+/)[0];
      if (first.endsWith("px")) {
        const n = parseFloat(first);
        return Number.isFinite(n) ? n : closedDelta;
      }
      if (first.endsWith("%")) {
        const n = parseFloat(first);
        return Number.isFinite(n) ? (n / 100) * width : closedDelta;
      }
      return closedDelta;
    };
    function toolboxPaintedBox() {
      const box = boundsOf(toolbox);
      const anim = toolbox.getAnimations?.().find((a) => a.transitionProperty === "translate" && a.playState === "running");
      if (!anim) {
        return { box, animating: false };
      }
      const progress = anim.effect?.getComputedTiming?.().progress;
      if (typeof progress !== "number" || !Number.isFinite(progress)) {
        return { box, animating: true };
      }
      const onRight = root.getAttribute("zen-right-side") === "true";
      if (!coverGeo) {
        const style = getComputedStyle(toolbox);
        const floatPx = parseFloat(style.getPropertyValue("--zen-compact-float")) || 6;
        const edge = onRight ? parseFloat(style.right) || 0 : parseFloat(style.left) || 0;
        coverGeo = { floatPx, edge, onRight };
      }
      const hiddenDist = Math.max(0, box.width - coverGeo.floatPx - 1);
      const closedDelta = onRight ? hiddenDist : -hiddenDist;
      const openLeft = onRight ? window.innerWidth - box.width - coverGeo.edge : coverGeo.edge;
      let fromDelta = isPanelShown() ? closedDelta : 0;
      let toDelta = isPanelShown() ? 0 : closedDelta;
      try {
        const kf = anim.effect?.getKeyframes?.();
        if (kf && kf.length >= 2) {
          fromDelta = parseTranslateX(kf[0].translate, box.width, fromDelta);
          toDelta = parseTranslateX(kf[kf.length - 1].translate, box.width, toDelta);
        }
      } catch {}
      const left = openLeft + fromDelta + (toDelta - fromDelta) * progress;
      return {
        box: { left, right: left + box.width, top: box.top, bottom: box.bottom, width: box.width, height: box.height },
        animating: true,
      };
    }
    function cover() {
      coverFrame = 0;
      const targets = covered();
      if (!targets.length) {
        if (coverLast !== "") {
          clearCoveredClips();
        }
        coverStill = 8;
        return;
      }
      const compact = inCompactMode() && !!toolbox;
      let over = null;
      let animating = false;
      if (compact) {
        const wsSwitching = !!(window.gZenWorkspaces?._animatingChange || window.gZenWorkspaces?.isChangingWorkspace);
        const painted = wsSwitching ? { box: boundsOf(toolbox), animating: false } : toolboxPaintedBox();
        const box = painted.box;
        animating = painted.animating;
        if (box.right > 0 && box.left < window.innerWidth) {
          if (!coverPad && !wsSwitching) {
            const style = getComputedStyle(toolbox);
            coverPad = {
              left: parseFloat(style.paddingLeft) || 0,
              right: parseFloat(style.paddingRight) || 0,
            };
          }
          const pad = coverPad || { left: 0, right: 0 };
          const left = box.left + pad.left;
          const right = box.right - pad.right;
          if (right > 0 && left < window.innerWidth) {
            over = { left, right, top: box.top, bottom: box.bottom, width: Math.max(0, right - left) };
          }
        }
      }
      const now = targets.map((el) => cutUnder(el, over && over.width ? over : null)).join("|");
      coverStill = now === coverLast ? coverStill + 1 : 0;
      coverLast = now;
      if (!compact || (!over && !now && !isPanelShown() && !animating)) {
        coverStill = 8;
        return;
      }
      if (animating || coverStill < 8) {
        coverFrame = requestAnimationFrame(cover);
      }
    }
    function followCover() {
      if (!covered().length && coverLast === "") {
        return;
      }
      coverStill = 0;
      if (!coverFrame) {
        coverFrame = requestAnimationFrame(cover);
      }
    }

    if (toolbox) {
      new MutationObserver(syncPanelOpen).observe(toolbox, { attributes: true, attributeFilter: SIDEBAR_SHOWN_ATTRS });
      toolbox.addEventListener("transitionend", (event) => {
        if (event.target === toolbox && event.propertyName === "translate") {
          followCover();
        }
      });
    }
    watchPrefs("zia.compact.hide-toolbar", syncPanelOpen);
    window.addEventListener("resize", () => {
      coverPad = null;
      coverGeo = null;
      followCover();
    });
    const urlbar = document.getElementById("urlbar");
    const syncFloatingUrlbar = () => {
      const titlebar = document.getElementById("titlebar");
      if (!titlebar || !urlbar) {
        return;
      }
      const floating = urlbar.hasAttribute("open") && urlbar.getAttribute("zen-floating-urlbar") === "true";
      setAttr(titlebar, "zia-floating-urlbar", floating ? "true" : null);
    };
    if (urlbar) {
      urlbar.addEventListener("focus", followCover, true);
      urlbar.addEventListener("blur", followCover, true);
      new MutationObserver(() => {
        syncFloatingUrlbar();
        followCover();
      }).observe(urlbar, { attributes: true, attributeFilter: ["breakout-extend", "open", "zen-floating-urlbar"] });
      syncFloatingUrlbar();
    }
    new MutationObserver(() => {
      coverPad = null;
      coverGeo = null;
      moveTopRow();
      syncPanelOpen();
    }).observe(root, { attributes: true, attributeFilter: ["zen-compact-mode", "zen-sidebar-expanded", "zen-right-side", "zen-single-toolbar"] });

    // Zen's ZenHasPolyfill observes #navigator-toolbox with { childList: true, subtree: true }
    // in compact mode and runs a full-subtree querySelector across all tabs on every mutation
    // (a ~75-180ms freeze per tab click on large profiles). Replace that observer with an
    // incremental Set tracker that only inspects mutated targets and newly added nodes.
    function optimizeCompactHasPolyfill() {
      const polyfill = window.ZenHasPolyfill;
      const manager = window.gZenCompactModeManager;
      if (!polyfill || !Array.isArray(polyfill.observers) || !toolbox || polyfill.__ziaFastSidebar) {
        return;
      }
      const SIDEBAR_ACTIVE_SELECTOR =
        ":where([panelopen], [open], [breakout-extend]):not(#urlbar[zen-floating-urlbar='true']):not(tab):not(.zen-compact-mode-ignore)";
      const matchesValid = (el) => {
        if (!el || el.nodeType !== 1 || el.tagName?.toLowerCase() === "menu") {
          return false;
        }
        try {
          return el.matches(SIDEBAR_ACTIVE_SELECTOR);
        } catch {
          return false;
        }
      };

      let activeMatches = new Set();
      let upgradedId = null;

      const syncActiveAttr = () => {
        if (activeMatches.size > 0) {
          for (const el of activeMatches) {
            if (!el.isConnected || !toolbox.contains(el) || !matchesValid(el)) {
              activeMatches.delete(el);
            }
          }
        }
        const hasMatch = activeMatches.size > 0;
        if (hasMatch) {
          if (!toolbox.hasAttribute("zen-compact-mode-active")) {
            manager?._setElementExpandAttribute?.(toolbox, true, "zen-compact-mode-active");
          }
        } else if (toolbox.hasAttribute("zen-compact-mode-active")) {
          manager?._setElementExpandAttribute?.(toolbox, false, "zen-compact-mode-active");
        }
      };

      const seedMatches = () => {
        activeMatches = new Set();
        for (const el of toolbox.querySelectorAll(SIDEBAR_ACTIVE_SELECTOR)) {
          if (el.tagName?.toLowerCase() !== "menu") {
            activeMatches.add(el);
          }
        }
      };

      const fastObserver = new MutationObserver((records) => {
        let removedAny = false;
        for (const record of records) {
          if (record.type === "attributes") {
            const target = record.target;
            if (matchesValid(target)) {
              activeMatches.add(target);
            } else {
              activeMatches.delete(target);
            }
          } else if (record.type === "childList") {
            if (record.removedNodes.length > 0) {
              removedAny = true;
            }
            for (const node of record.addedNodes) {
              if (node.nodeType !== 1) {
                continue;
              }
              if (matchesValid(node)) {
                activeMatches.add(node);
              }
              if (node.firstElementChild) {
                for (const desc of node.querySelectorAll(SIDEBAR_ACTIVE_SELECTOR)) {
                  if (desc.tagName?.toLowerCase() !== "menu") {
                    activeMatches.add(desc);
                  }
                }
              }
            }
          }
        }
        if (removedAny && activeMatches.size > 0) {
          for (const el of activeMatches) {
            if (!el.isConnected || !toolbox.contains(el)) {
              activeMatches.delete(el);
            }
          }
        }
        syncActiveAttr();
      });

      const upgradeEntry = (id) => {
        if (typeof id !== "number") {
          return false;
        }
        const entry = polyfill.observers.find((o) => o.id === id);
        if (!entry || entry.element !== toolbox || entry.observer === fastObserver) {
          return entry?.observer === fastObserver;
        }
        entry.observer.disconnect();
        entry.observer = fastObserver;
        upgradedId = id;
        return true;
      };

      const origConnect = polyfill.connectObserver.bind(polyfill);
      polyfill.connectObserver = function (observerId) {
        if (observerId === manager?.sidebarObserverId) {
          upgradeEntry(observerId);
          seedMatches();
        }
        return origConnect(observerId);
      };

      const origDisconnect = polyfill.disconnectObserver.bind(polyfill);
      polyfill.disconnectObserver = function (observerId) {
        if (observerId === upgradedId || observerId === manager?.sidebarObserverId) {
          activeMatches.clear();
        }
        return origDisconnect(observerId);
      };

      polyfill.__ziaFastSidebar = true;

      if (upgradeEntry(manager?.sidebarObserverId) && inCompactMode()) {
        seedMatches();
        origConnect(upgradedId);
      }
    }

    // Zen's zen-compact-mode.css hides an empty #zen-sidebar-top-buttons with
    // `:not(:has(#zen-sidebar-top-buttons-customization-target > :not(#zen-sidebar-top-buttons-separator), .titlebar-buttonbox-container))`.
    // In Gecko, moving any non-separator element (such as .zen-current-workspace-indicator
    // on workspace switch) triggers a full-document ~30,000-element :has() invalidation
    // (~170ms freeze on 1,200 tabs). Replace that :has() with a direct-child-observed
    // [zia-top-empty="true"] attribute for identical behavior at O(1) cost.
    function patchCompactTopButtonsHasRule() {
      const topButtons = document.getElementById("zen-sidebar-top-buttons");
      if (!topButtons || topButtons.__ziaEmptyAttrPatched) {
        return;
      }
      const target = document.getElementById("zen-sidebar-top-buttons-customization-target");
      const syncTopEmpty = () => {
        const hasWinButtons = !!topButtons.querySelector(".titlebar-buttonbox-container");
        const hasCustom = !![...(target?.children || [])].some((el) => el.id !== "zen-sidebar-top-buttons-separator");
        setAttr(topButtons, "zia-top-empty", !hasWinButtons && !hasCustom ? "true" : null);
      };
      let patched = false;
      try {
        const walk = (rules) => {
          for (const rule of rules) {
            if (
              rule.selectorText?.includes("#zen-sidebar-top-buttons:not(:has(") &&
              rule.selectorText?.includes("#zen-sidebar-top-buttons-customization-target")
            ) {
              rule.selectorText = rule.selectorText.replace(
                /#zen-sidebar-top-buttons:not\(:has\([^)]*\([^)]*\)[^)]*\)\)/g,
                '#zen-sidebar-top-buttons[zia-top-empty="true"]'
              );
              patched = true;
            }
            if (rule.styleSheet) {
              try {
                walk(rule.styleSheet.cssRules);
              } catch {}
            }
            if (rule.cssRules) {
              try {
                walk(rule.cssRules);
              } catch {}
            }
          }
        };
        for (const sheet of document.styleSheets) {
          try {
            walk(sheet.cssRules);
          } catch {}
        }
      } catch {}
      if (!patched) {
        return;
      }
      topButtons.__ziaEmptyAttrPatched = true;
      syncTopEmpty();
      const obs = new MutationObserver(syncTopEmpty);
      obs.observe(topButtons, { childList: true });
      if (target) {
        obs.observe(target, { childList: true });
      }
    }

    // Zen's stylesheets attach descendant-combinator rules to #navigator-toolbox[zen-has-implicit-hover="true"]
    // and #navigator-toolbox:is([zen-has-hover], ...) #titlebar. Toggling either attribute forces Gecko's
    // Stylo engine to walk every tab and descendant inside #navigator-toolbox (~50,000+ nodes at 2,000 tabs).
    // Scope the #titlebar rules to direct child `> #titlebar` and redirect the 4 implicit-hover rules onto
    // the few actual target elements (#nav-bar, active pinned separator, active workspace indicator) via
    // [zia-tb-hover="true"], turning open/close invalidation from O(tabs) to O(1).
    function patchCompactHoverRules() {
      if (!toolbox || toolbox.__ziaHoverRulesPatched) {
        return;
      }
      let patchedImplicit = false;
      const IMPLICIT_RE = /#navigator-toolbox\[zen-has-implicit-hover=["']true["']\]/g;
      const IMPLICIT_AMP_RE = /#navigator-toolbox\[zen-has-implicit-hover=["']true["']\]\s+&/g;
      try {
        const walk = (rules, href, parentIsToolbox = false) => {
          for (const rule of rules) {
            const sel = rule.selectorText;
            const isToolboxRule = !!sel && (
              (sel.includes("#navigator-toolbox") && !sel.includes("#titlebar") && !sel.includes("#zen-")) ||
              (parentIsToolbox && /^\s*&(?::|\.|\[)/.test(sel))
            );
            if (sel) {
              if (href?.includes("zen-compact-mode.css")) {
                if (/#navigator-toolbox[^\s,>+~]*\s+#titlebar\b/.test(sel)) {
                  rule.selectorText = sel.replace(/(#navigator-toolbox[^\s,>+~]*)\s+#titlebar\b/g, "$1 > #titlebar");
                } else if (parentIsToolbox && /^\s*&\s+#titlebar\b/.test(sel)) {
                  rule.selectorText = sel.replace(/^(\s*&)\s+#titlebar\b/, "$1 > #titlebar");
                  if (rule.style?.visibility) {
                    rule.style.removeProperty("visibility");
                    rule.style.removeProperty("transition");
                  }
                }
              } else if (IMPLICIT_RE.test(sel)) {
                IMPLICIT_RE.lastIndex = 0;
                if (href?.includes("urlbar.css") || href?.includes("zen-omnibox.css")) {
                  rule.selectorText = sel.replace(IMPLICIT_RE, '#nav-bar[zia-tb-hover="true"]');
                  patchedImplicit = true;
                } else if (href?.includes("zen-tabs.css") || href?.includes("vertical-tabs.css") || href?.includes("zen-workspaces.css")) {
                  rule.selectorText = sel.replace(IMPLICIT_AMP_RE, '&[zia-tb-hover="true"]');
                  patchedImplicit = true;
                }
              }
            }
            if (rule.styleSheet) {
              try {
                walk(rule.styleSheet.cssRules, rule.styleSheet.href || href, false);
              } catch {}
            }
            if (rule.cssRules) {
              try {
                walk(rule.cssRules, href, isToolboxRule || (parentIsToolbox && !sel));
              } catch {}
            }
          }
        };
        for (const sheet of document.styleSheets) {
          try {
            walk(sheet.cssRules, sheet.href, false);
          } catch {}
        }
      } catch {}

      toolbox.__ziaHoverRulesPatched = true;
      if (!patchedImplicit) {
        return;
      }

      const marked = new Set();
      const clearMarked = () => {
        for (const el of marked) {
          el.removeAttribute("zia-tb-hover");
        }
        marked.clear();
      };
      const mark = (el) => {
        if (el && !marked.has(el)) {
          el.setAttribute("zia-tb-hover", "true");
          marked.add(el);
        }
      };
      const syncImplicitHover = () => {
        clearMarked();
        if (!toolbox.hasAttribute("zen-has-implicit-hover")) {
          return;
        }
        if (toolbox.contains(navBar)) {
          mark(navBar);
        }
        const activeWs = window.gZenWorkspaces?.activeWorkspaceElement || document.querySelector("zen-workspace[active]");
        if (activeWs) {
          mark(activeWs.querySelector(".pinned-tabs-container-separator"));
          if (root.getAttribute("zen-unsynced-window") === "true") {
            mark(activeWs.querySelector(".zen-current-workspace-indicator"));
          }
        }
      };

      syncImplicitHover();
      new MutationObserver(syncImplicitHover).observe(toolbox, {
        attributes: true,
        attributeFilter: ["zen-has-implicit-hover"],
      });
      window.addEventListener("ZenWorkspaceChanged", () => {
        if (toolbox.hasAttribute("zen-has-implicit-hover")) {
          syncImplicitHover();
        }
      });
    }

    // Zen's _setElementExpandAttribute calls gURLBar.updateTextOverflow() right between
    // removing zen-has-implicit-hover and zen-has-hover on close, forcing a synchronous
    // layout flush mid-close. Defer it until after the close slide settles so both attribute
    // removals batch into one style pass.
    function optimizeCompactExpandClose() {
      const manager = window.gZenCompactModeManager;
      if (!toolbox || !manager || typeof manager._setElementExpandAttribute !== "function" || manager.__ziaFastExpand) {
        return;
      }
      const orig = manager._setElementExpandAttribute.bind(manager);
      let deferredOverflowTimer = 0;
      manager._setElementExpandAttribute = function (element, value, attr = "zen-has-hover") {
        if (element === toolbox && value) {
          clearTimeout(deferredOverflowTimer);
          deferredOverflowTimer = 0;
          return orig(element, value, attr);
        }
        if (element === toolbox && !value && attr === "zen-has-hover" && window.gURLBar?.updateTextOverflow) {
          const origUpdate = window.gURLBar.updateTextOverflow;
          window.gURLBar.updateTextOverflow = () => {};
          try {
            return orig(element, value, attr);
          } finally {
            window.gURLBar.updateTextOverflow = origUpdate;
            clearTimeout(deferredOverflowTimer);
            deferredOverflowTimer = setTimeout(() => {
              deferredOverflowTimer = 0;
              if (!toolbox.hasAttribute("zen-has-implicit-hover") && !window.gURLBar?.focused) {
                try {
                  window.gURLBar?.updateTextOverflow?.();
                } catch {}
              }
            }, 230);
          }
        }
        return orig(element, value, attr);
      };
      manager.__ziaFastExpand = true;
    }

    patchCompactTopButtonsHasRule();
    patchCompactHoverRules();
    optimizeCompactHasPolyfill();
    optimizeCompactExpandClose();
    moveTopRow();
    syncPanelOpen();
  }

