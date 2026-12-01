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

    function syncPanelOpen() {
      setFlag("zia-panel-open", isPanelShown());
      followCover();
    }

    // The top toolbar stays up while the sidebar is out, cut away only where
    // the sidebar covers it (see-through, the address showed through it).
    // It follows the sidebar as it slides, frame by frame, until it settles.
    const boundsOf = (el) => {
      try {
        if (typeof window.windowUtils?.getBoundsWithoutFlushing === "function") {
          return window.windowUtils.getBoundsWithoutFlushing(el);
        }
      } catch {}
      return el.getBoundingClientRect();
    };
    const covered = () => [
      document.getElementById("zen-appcontent-navbar-container"),
      document.getElementById("urlbar"),
    ].filter((el) => el && !toolbox?.contains(el));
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
    function cover() {
      coverFrame = 0;
      const compact = inCompactMode() && !!toolbox;
      let over = null;
      if (compact) {
        // (the sidebar's own card: the toolbox's padding round it is clear;
        // avoid forcing a synchronous style/layout flush during workspace switch start)
        const wsSwitching = !!(window.gZenWorkspaces?._animatingChange || window.gZenWorkspaces?.isChangingWorkspace);
        const box = wsSwitching && typeof window.windowUtils?.getBoundsWithoutFlushing === "function"
          ? window.windowUtils.getBoundsWithoutFlushing(toolbox)
          : toolbox.getBoundingClientRect();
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
      const now = covered().map((el) => cutUnder(el, over && over.width ? over : null)).join("|");
      coverStill = now === coverLast ? coverStill + 1 : 0;
      coverLast = now;
      if (!compact || (!over && !now && !isPanelShown())) {
        coverStill = 8;
        return;
      }
      if (coverStill < 8) {
        coverFrame = requestAnimationFrame(cover);
      }
    }
    function followCover() {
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
    window.addEventListener("resize", () => {
      coverPad = null;
      followCover();
    });
    const urlbar = document.getElementById("urlbar");
    if (urlbar) {
      urlbar.addEventListener("focus", followCover, true);
      urlbar.addEventListener("blur", followCover, true);
      new MutationObserver(followCover).observe(urlbar, { attributes: true, attributeFilter: ["breakout-extend"] });
    }
    new MutationObserver(() => {
      coverPad = null;
      moveTopRow();
      syncPanelOpen();
    }).observe(root, { attributes: true, attributeFilter: ["zen-compact-mode", "zen-sidebar-expanded"] });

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

    patchCompactTopButtonsHasRule();
    optimizeCompactHasPolyfill();
    moveTopRow();
    syncPanelOpen();
  }

