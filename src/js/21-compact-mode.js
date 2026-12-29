  function watchCompactTopRow() {
    const navBar = document.getElementById("nav-bar");
    if (!navBar) {
      return;
    }
    const toolbox = document.getElementById("navigator-toolbox");
    const urlbar = document.getElementById("urlbar");
    const SIDEBAR_SHOWN_ATTRS = [
      "zen-has-hover",
      "zen-user-show",
      "zen-has-empty-tab",
      "flash-popup",
      "has-popup-menu",
      "movingtab",
      "zen-compact-mode-active",
    ];
    const COMPACT_CLOSE_MS = 240;

    const inCompactMode = () => root.getAttribute("zen-compact-mode") === "true";
    const hideToolbarWithSidebar = () => Services.prefs.getBoolPref("zia.compact.hide-toolbar", false);
    const zenHideToolbar = () => Services.prefs.getBoolPref("zen.view.compact.hide-toolbar", false);
    const isPanelShown = () => inCompactMode() && !!toolbox && SIDEBAR_SHOWN_ATTRS.some((name) => toolbox.hasAttribute(name));
    const isSidebarVisible = () =>
      inCompactMode() &&
      !!toolbox &&
      (SIDEBAR_SHOWN_ATTRS.some((name) => toolbox.hasAttribute(name)) ||
        root.getAttribute("zen-renaming-tab") === "true" ||
        toolbox.hasAttribute("zia-renaming-group-input"));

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
        // Append after #TabsToolbar (visual top via CSS flexbox order: -2) so
        // inserting before #TabsToolbar never triggers Firefox's ~ #TabsToolbar
        // sibling invalidation across every tab in the strip.
        titlebar.append(topButtons);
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

    let hideTimer = 0;
    let overflowTimer = 0;
    let groupRenameObs = null;

    function clearCompactHidden() {
      if (hideTimer) {
        clearTimeout(hideTimer);
        hideTimer = 0;
      }
      document.getElementById("titlebar")?.removeAttribute("zia-compact-hidden");
    }

    function applyCompactHidden() {
      if (hideTimer) {
        clearTimeout(hideTimer);
        hideTimer = 0;
      }
      if (
        !inCompactMode() ||
        !toolbox ||
        isSidebarVisible() ||
        toolbox.getAttribute("animate") === "true" ||
        root.hasAttribute("zen-compact-animating")
      ) {
        return;
      }
      document.getElementById("titlebar")?.setAttribute("zia-compact-hidden", "true");
    }

    function syncCompactHidden(immediate = false) {
      if (
        !inCompactMode() ||
        !toolbox ||
        isSidebarVisible() ||
        toolbox.getAttribute("animate") === "true" ||
        root.hasAttribute("zen-compact-animating")
      ) {
        clearCompactHidden();
        return;
      }
      const titlebar = document.getElementById("titlebar");
      if (!titlebar || titlebar.hasAttribute("zia-compact-hidden")) {
        return;
      }
      if (immediate) {
        applyCompactHidden();
      } else if (!hideTimer) {
        hideTimer = setTimeout(applyCompactHidden, COMPACT_CLOSE_MS);
      }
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
    const navbarContainer = document.getElementById("zen-appcontent-navbar-container");
    const covered = () =>
      [navbarContainer, urlbar].filter(
        (el) => el && el.isConnected && !toolbox?.contains(el)
      );
    const needsToolbarCut = () => {
      if (
        !inCompactMode() ||
        !toolbox ||
        root.getAttribute("zen-single-toolbar") === "true" ||
        hideToolbarWithSidebar() ||
        root.hasAttribute("zen-compact-animating") ||
        toolbox.getAttribute("animate") === "true"
      ) {
        return false;
      }
      if (zenHideToolbar()) {
        const wrapper = document.getElementById("zen-appcontent-navbar-wrapper");
        return (
          !!wrapper &&
          (wrapper.hasAttribute("zen-has-hover") ||
            wrapper.hasAttribute("has-popup-menu") ||
            wrapper.hasAttribute("zen-compact-mode-active"))
        );
      }
      return true;
    };
    let coverFrame = 0;
    let coverStill = 0;
    let coverLast = "";
    let coverGeom = null;
    let coverAnimCache = null;
    let slideClearTimer = 0;
    function setCompactSliding(on) {
      if (!toolbox) {
        return;
      }
      if (slideClearTimer) {
        clearTimeout(slideClearTimer);
        slideClearTimer = 0;
      }
      if (on) {
        setAttr(toolbox, "zia-compact-sliding", "true");
        slideClearTimer = setTimeout(() => {
          slideClearTimer = 0;
          toolbox.removeAttribute("zia-compact-sliding");
        }, 320);
      } else {
        toolbox.removeAttribute("zia-compact-sliding");
      }
    }
    function parseTranslateX(val, width, rightSide) {
      if (!val || val === "none") {
        return 0;
      }
      const s = String(val).trim();
      if (/^-?[\d.]+px(?:\s|$)/i.test(s)) {
        return parseFloat(s);
      }
      if (/^-?[\d.]+%(?:\s|$)/i.test(s)) {
        return (parseFloat(s) / 100) * width;
      }
      return rightSide ? width : -width;
    }
    function clearToolbarCut() {
      for (const el of covered()) {
        if (el.style.clipPath) {
          el.style.clipPath = "";
        }
      }
      coverLast = "";
      coverStill = 8;
    }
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
    function cover() {
      coverFrame = 0;
      if (!needsToolbarCut()) {
        clearToolbarCut();
        return;
      }
      let over = null;
      let animRunning = false;
      const wsSwitching = !!(window.gZenWorkspaces?._animatingChange || window.gZenWorkspaces?.isChangingWorkspace);
      const rawBox = boundsOf(toolbox);
      if (!coverGeom && !wsSwitching) {
        const style = getComputedStyle(toolbox);
        coverGeom = {
          padLeft: parseFloat(style.paddingLeft) || 0,
          padRight: parseFloat(style.paddingRight) || 0,
          left: parseFloat(style.left) || 0,
          right: parseFloat(style.right) || 0,
        };
      }
      let boxLeft = rawBox.left;
      let boxRight = rawBox.right;
      const anim = toolbox
        .getAnimations()
        .find((a) => a.transitionProperty === "translate" && a.playState === "running");
      if (anim && coverGeom && rawBox.width > 0) {
        const progress = anim.effect?.getComputedTiming?.().progress;
        if (typeof progress === "number") {
          animRunning = true;
          const rightSide = root.getAttribute("zen-right-side") === "true";
          if (!coverAnimCache || coverAnimCache.anim !== anim || coverAnimCache.width !== rawBox.width || coverAnimCache.rightSide !== rightSide) {
            const kfs = anim.effect.getKeyframes();
            coverAnimCache = {
              anim,
              width: rawBox.width,
              rightSide,
              fromX: parseTranslateX(kfs[0]?.translate, rawBox.width, rightSide),
              toX: parseTranslateX(kfs[kfs.length - 1]?.translate, rawBox.width, rightSide),
            };
          }
          const curX = coverAnimCache.fromX + (coverAnimCache.toX - coverAnimCache.fromX) * progress;
          const baseLeft = rightSide ? window.innerWidth - coverGeom.right - rawBox.width : coverGeom.left;
          boxLeft = baseLeft + curX;
          boxRight = boxLeft + rawBox.width;
        }
      } else {
        coverAnimCache = null;
      }
      if (boxRight > 0 && boxLeft < window.innerWidth) {
        const pad = coverGeom || { padLeft: 0, padRight: 0 };
        const left = boxLeft + pad.padLeft;
        const right = boxRight - pad.padRight;
        if (right > 0 && left < window.innerWidth) {
          over = { left, right, top: rawBox.top, bottom: rawBox.bottom, width: Math.max(0, right - left) };
        }
      }
      const now = covered()
        .map((el) => cutUnder(el, over && over.width ? over : null))
        .join("|");
      coverStill = now === coverLast ? coverStill + 1 : 0;
      coverLast = now;
      if (animRunning) {
        coverStill = 0;
      }
      if (!animRunning && ((!over && !now && !isPanelShown()) || coverStill >= 8)) {
        coverStill = 8;
        return;
      }
      coverFrame = requestAnimationFrame(cover);
    }
    function followCover() {
      if (!needsToolbarCut()) {
        if (coverFrame) {
          cancelAnimationFrame(coverFrame);
          coverFrame = 0;
        }
        clearToolbarCut();
        return;
      }
      coverStill = 0;
      if (!coverFrame) {
        coverFrame = requestAnimationFrame(cover);
      }
    }

    function syncPanelOpen() {
      setFlag("zia-panel-open", hideToolbarWithSidebar() && isPanelShown());
      syncCompactHidden();
      followCover();
    }

    function syncFloatingUrlbar() {
      const titlebar = document.getElementById("titlebar");
      if (!titlebar || !urlbar) {
        return;
      }
      const floating = urlbar.hasAttribute("open") && urlbar.getAttribute("zen-floating-urlbar") === "true";
      setAttr(titlebar, "zia-floating-urlbar", floating ? "true" : null);
    }

    function syncRenamingGroupInput() {
      if (!toolbox) {
        return;
      }
      if (root.getAttribute("zen-renaming-group") !== "true") {
        if (groupRenameObs) {
          groupRenameObs.disconnect();
          groupRenameObs = null;
        }
        if (toolbox.hasAttribute("zia-renaming-group-input")) {
          toolbox.removeAttribute("zia-renaming-group-input");
          syncCompactHidden();
        }
        return;
      }
      const updateGroupInputFlag = () => {
        const input = document.getElementById("tab-label-input");
        const hasInput = !!input && toolbox.contains(input);
        if (hasInput !== toolbox.hasAttribute("zia-renaming-group-input")) {
          setAttr(toolbox, "zia-renaming-group-input", hasInput ? "true" : null);
          syncCompactHidden();
        }
      };
      if (!groupRenameObs) {
        groupRenameObs = new MutationObserver(updateGroupInputFlag);
        groupRenameObs.observe(toolbox, { childList: true, subtree: true });
      }
      updateGroupInputFlag();
    }

    let lastSepBtn = null;
    let lastWsIndicator = null;
    function syncToolboxHover() {
      const hovered = !!toolbox && toolbox.getAttribute("zen-has-implicit-hover") === "true";
      if (toolbox && toolbox.contains(navBar)) {
        setAttr(navBar, "zia-tb-hover", hovered ? "true" : null);
      } else {
        navBar.removeAttribute("zia-tb-hover");
      }

      const activeWs =
        window.gZenWorkspaces?.activeWorkspaceElement || document.querySelector("zen-workspace[active], .zen-workspace-tabs-section[active]");
      const sepBtn = activeWs?.querySelector(".pinned-tabs-container-separator toolbarbutton") || null;
      if (lastSepBtn && lastSepBtn !== sepBtn) {
        lastSepBtn.removeAttribute("zia-tb-hover");
      }
      lastSepBtn = sepBtn;
      if (sepBtn) {
        setAttr(sepBtn, "zia-tb-hover", hovered ? "true" : null);
      }

      let wsIndicator = null;
      if (root.getAttribute("zen-unsynced-window") === "true") {
        wsIndicator =
          document.querySelector("#zia-workspace-slot > .zen-current-workspace-indicator") ||
          activeWs?.querySelector(".zen-current-workspace-indicator") ||
          null;
      }
      if (lastWsIndicator && lastWsIndicator !== wsIndicator) {
        lastWsIndicator.removeAttribute("zia-tb-hover");
      }
      lastWsIndicator = wsIndicator;
      if (wsIndicator) {
        setAttr(wsIndicator, "zia-tb-hover", hovered ? "true" : null);
      }
    }

    // Rewrite Zen's O(N) descendant #titlebar and #navigator-toolbox[zen-has-implicit-hover]
    // rules, and strip toggled inherited custom properties + #titlebar visibility/transition/
    // position declarations (including CSSNestedDeclarations, rule.type === 0) from
    // zen-compact-mode.css so hover open/close and compact-mode toggling avoid full-strip
    // restyles.
    let patchedCompactTitlebar = false;
    let patchedImplicitHover = false;
    function patchCompactHoverRules() {
      if (!toolbox || (patchedCompactTitlebar && patchedImplicitHover)) {
        return;
      }
      let compactTitlebarPatched = 0;
      let implicitHoverPatched = 0;

      const splitTopLevelCommas = (text) => {
        const parts = [];
        let depth = 0;
        let start = 0;
        for (let i = 0; i < text.length; i++) {
          const ch = text[i];
          if (ch === "(" || ch === "[") {
            depth++;
          } else if ((ch === ")" || ch === "]") && depth > 0) {
            depth--;
          } else if (ch === "," && depth === 0) {
            parts.push(text.slice(start, i).trim());
            start = i + 1;
          }
        }
        parts.push(text.slice(start).trim());
        return parts;
      };

      const isToolboxSelector = (sel, parentIsToolbox) => {
        const branches = splitTopLevelCommas(sel);
        const isDirect =
          sel.includes("#navigator-toolbox") &&
          !sel.includes("#titlebar") &&
          !sel.includes("#zen-") &&
          branches.every((b) => /#navigator-toolbox(?::[a-z-]+\([^)]*\)|\[[^\]]*\]|\.[a-z0-9_-]+)*$/i.test(b));
        const isNested =
          parentIsToolbox && branches.every((b) => /(?:^|[\s>+~])&(?::[a-z-]+\([^)]*\)|\[[^\]]*\]|\.[a-z0-9_-]+)*$/i.test(b));
        return isDirect || isNested;
      };

      const stripCompactCustomProps = (style) => {
        if (!style || !style.length) {
          return;
        }
        const toRemove = [];
        for (let i = 0; i < style.length; i++) {
          const prop = style[i];
          if (prop.startsWith("--zen-")) {
            toRemove.push(prop);
          }
        }
        for (const prop of toRemove) {
          style.removeProperty(prop);
        }
      };

      const patchRule = (rule, parentIsToolbox, parentIsTitlebar, sheetHref) => {
        const sel = rule.selectorText;
        if (!sel) {
          return { nextIsToolbox: parentIsToolbox, nextIsTitlebar: parentIsTitlebar };
        }
        const nextIsToolbox = isToolboxSelector(sel, parentIsToolbox);
        let nextIsTitlebar = parentIsTitlebar;

        if (sheetHref.includes("zen-compact-mode.css")) {
          if (sel.includes("#navigator-toolbox") && sel.includes("#titlebar")) {
            rule.selectorText = sel.replace(/(#navigator-toolbox(?::[a-z-]+\([^)]*\)|\[[^\]]*\])*)\s+(#titlebar\b)/g, "$1 > $2");
            rule.style?.removeProperty("visibility");
            rule.style?.removeProperty("transition");
            rule.style?.removeProperty("position");
            nextIsTitlebar = true;
            compactTitlebarPatched++;
          } else if (parentIsToolbox && /^\s*(?:&\s+)?#titlebar\b/.test(sel)) {
            rule.selectorText = sel.replace(/^\s*(?:&\s+)?(#titlebar\b)/, "& > $1");
            rule.style?.removeProperty("visibility");
            rule.style?.removeProperty("transition");
            rule.style?.removeProperty("position");
            nextIsTitlebar = true;
            compactTitlebarPatched++;
          } else if (sel.includes("#titlebar")) {
            nextIsTitlebar = true;
          }
        }

        const latestSel = rule.selectorText || sel;
        if (latestSel.includes("zen-has-implicit-hover")) {
          if (sheetHref.includes("urlbar.css") || sheetHref.includes("zen-omnibox.css")) {
            const rewritten = latestSel.replace(/#navigator-toolbox\[zen-has-implicit-hover=["']true["']\]/g, '#nav-bar[zia-tb-hover="true"]');
            if (rewritten !== latestSel) {
              rule.selectorText = rewritten;
              implicitHoverPatched++;
            }
          } else if (
            sheetHref.includes("zen-tabs") ||
            sheetHref.includes("vertical-tabs.css") ||
            sheetHref.includes("zen-workspaces.css")
          ) {
            const rewritten = latestSel.replace(/#navigator-toolbox\[zen-has-implicit-hover=["']true["']\]\s+&/g, '&[zia-tb-hover="true"]');
            if (rewritten !== latestSel) {
              rule.selectorText = rewritten;
              implicitHoverPatched++;
            }
          }
        }

        return { nextIsToolbox, nextIsTitlebar };
      };

      const walk = (rules, parentIsToolbox, parentIsTitlebar, sheetHref) => {
        const inCompactSheet = sheetHref.includes("zen-compact-mode.css");
        for (const rule of rules) {
          let nextIsToolbox = parentIsToolbox;
          let nextIsTitlebar = parentIsTitlebar;
          if (rule.type === 1) {
            const next = patchRule(rule, parentIsToolbox, parentIsTitlebar, sheetHref);
            nextIsToolbox = next.nextIsToolbox;
            nextIsTitlebar = next.nextIsTitlebar;
          }
          if (inCompactSheet && rule.style) {
            stripCompactCustomProps(rule.style);
            if (nextIsTitlebar) {
              rule.style.removeProperty("visibility");
              rule.style.removeProperty("transition");
              rule.style.removeProperty("position");
            }
          }
          if (rule.styleSheet) {
            try {
              const subHref = rule.styleSheet.href || sheetHref;
              walk(rule.styleSheet.cssRules, false, false, subHref);
            } catch {}
          }
          if (rule.cssRules) {
            try {
              walk(rule.cssRules, nextIsToolbox, nextIsTitlebar, sheetHref);
            } catch {}
          }
        }
      };

      try {
        for (const sheet of document.styleSheets) {
          try {
            walk(sheet.cssRules, false, false, sheet.href || "");
          } catch {}
        }
      } catch {}

      if (compactTitlebarPatched >= 2) {
        patchedCompactTitlebar = true;
      }
      if (implicitHoverPatched >= 3) {
        patchedImplicitHover = true;
      }
      syncToolboxHover();
    }

    // Clear clip synchronously before hover-open starts, and defer Zen's synchronous
    // gURLBar.updateTextOverflow() flush until after the 200ms close slide finishes.
    function optimizeCompactExpandClose() {
      const manager = window.gZenCompactModeManager;
      if (!toolbox || !manager || manager.__ziaCloseOptimized || typeof manager._setElementExpandAttribute !== "function") {
        return;
      }
      const origSetExpand = manager._setElementExpandAttribute;
      manager._setElementExpandAttribute = function (element, value, attr = "zen-has-hover") {
        if (element === toolbox) {
          if (value) {
            if (overflowTimer) {
              clearTimeout(overflowTimer);
              overflowTimer = 0;
            }
            clearCompactHidden();
            if (
              attr === "zen-has-hover" &&
              toolbox.getAttribute("zen-has-hover") === "true" &&
              toolbox.getAttribute("zen-has-implicit-hover") === "true"
            ) {
              return;
            }
          } else if (attr === "zen-has-hover") {
            const bar = window.gURLBar;
            const origOverflow = bar?.updateTextOverflow;
            if (typeof origOverflow === "function") {
              bar.updateTextOverflow = () => {};
              try {
                return origSetExpand.apply(this, arguments);
              } finally {
                bar.updateTextOverflow = origOverflow;
                if (overflowTimer) {
                  clearTimeout(overflowTimer);
                }
                overflowTimer = setTimeout(() => {
                  overflowTimer = 0;
                  if (!toolbox.hasAttribute("zen-has-hover")) {
                    try {
                      window.gURLBar?.updateTextOverflow?.();
                    } catch {}
                  }
                }, COMPACT_CLOSE_MS);
              }
            }
          }
        }
        return origSetExpand.apply(this, arguments);
      };
      manager.__ziaCloseOptimized = true;
    }

    // Optimize compact-mode toggling on large tab strips while keeping Zen's native
    // marginLeft/marginRight slide animation intact:
    // 1) Guard no-op setAttribute("orient"/"closebuttons") & --zen-toolbox-min-width writes
    //    inside ZenVerticalTabsManager._updateEvent / tabContainer._updateCloseButtons.
    // 2) Route #titlebar.prepend / moveBefore for #zen-sidebar-top-buttons and #nav-bar to
    //    #titlebar.append (ordered to the top via CSS flexbox order) to avoid Firefox's
    //    ~ #TabsToolbar sibling invalidation across every tab.
    // 3) Avoid redundant relative -> fixed -> relative flashes before enter / after exit
    //    and defer synthetic resize + ZenHasPolyfill connect until the slide finishes.
    function optimizeCompactToggle() {
      const manager = window.gZenCompactModeManager;
      const vtm = window.gZenVerticalTabsManager;
      const titlebar = document.getElementById("titlebar");
      const topButtons = document.getElementById("zen-sidebar-top-buttons");
      if (!toolbox || !manager || !vtm || !titlebar || manager.__ziaToggleOptimized) {
        return;
      }

      if (!titlebar.__ziaAppendOrderWrapped && topButtons) {
        const origTitlebarBefore = titlebar.before.bind(titlebar);
        titlebar.before = function (...nodes) {
          if (nodes.length === 1 && (nodes[0] === topButtons || nodes[0] === navBar)) {
            if (nodes[0].parentElement === toolbox && (nodes[0].compareDocumentPosition(titlebar) & Node.DOCUMENT_POSITION_PRECEDING)) {
              return;
            }
            return toolbox.append(nodes[0]);
          }
          return origTitlebarBefore(...nodes);
        };
        for (const container of [titlebar, toolbox]) {
          const origPrepend = container.prepend.bind(container);
          container.prepend = function (...nodes) {
            if (nodes.length === 1 && (nodes[0] === topButtons || nodes[0] === navBar)) {
              if (
                nodes[0].parentElement === container &&
                (container === titlebar || (nodes[0].compareDocumentPosition(titlebar) & Node.DOCUMENT_POSITION_PRECEDING))
              ) {
                return;
              }
              return container.append(nodes[0]);
            }
            return origPrepend(...nodes);
          };
          if (typeof container.moveBefore === "function") {
            const origMoveBefore = container.moveBefore.bind(container);
            container.moveBefore = function (node, ref) {
              if (node === topButtons || node === navBar) {
                if (
                  node.parentElement === container &&
                  (container === titlebar || (node.compareDocumentPosition(titlebar) & Node.DOCUMENT_POSITION_PRECEDING))
                ) {
                  return;
                }
                return container.append(node);
              }
              return origMoveBefore(node, ref);
            };
          }
        }
        // Place topButtons/navBar after #titlebar once at startup (ordered to top via CSS flexbox
        // order) so future compact-mode toggles never insert or remove nodes before #titlebar.
        for (const node of [topButtons, navBar]) {
          if (node.parentElement === toolbox && (node.compareDocumentPosition(titlebar) & Node.DOCUMENT_POSITION_FOLLOWING)) {
            toolbox.append(node);
          }
        }
        titlebar.__ziaAppendOrderWrapped = true;
      }

      const tabContainer = window.gBrowser?.tabContainer;
      if (tabContainer && typeof tabContainer._updateCloseButtons === "function" && !tabContainer.__ziaCloseBtnGuarded) {
        const origUpdateCloseButtons = tabContainer._updateCloseButtons;
        tabContainer._updateCloseButtons = function () {
          if (this.overflowing && this.getAttribute("closebuttons") === "activetab") {
            return;
          }
          return origUpdateCloseButtons.apply(this, arguments);
        };
        tabContainer.__ziaCloseBtnGuarded = true;
      }

      if (typeof vtm._updateMaxWidth === "function" && !vtm.__ziaMaxWidthGuarded) {
        vtm._updateMaxWidth = function () {
          const maxWidth = Services.prefs.getIntPref("zen.view.sidebar-expanded.max-width");
          const nextMin = `${this.getSidebarMinWidth()}px`;
          if (toolbox.style.getPropertyValue("--zen-toolbox-min-width") !== nextMin) {
            toolbox.style.setProperty("--zen-toolbox-min-width", nextMin);
          }
          if (!this._prefsCompactMode) {
            const nextMax = `${maxWidth}px`;
            if (toolbox.style.maxWidth !== nextMax) {
              toolbox.style.maxWidth = nextMax;
            }
          } else if (toolbox.style.maxWidth) {
            toolbox.style.removeProperty("max-width");
          }
        };
        vtm.__ziaMaxWidthGuarded = true;
      }

      let deferredResizeAfterToggle = false;
      if (typeof vtm._updateEvent === "function" && !vtm.__ziaUpdateEventOptimized) {
        const origVtmUpdate = vtm._updateEvent;
        vtm._updateEvent = function () {
          const tc = window.gBrowser?.tabContainer;
          const guarded = [tc, tc?.arrowScrollbox, tc?.arrowScrollbox?.scrollbox, toolbox, root].filter(Boolean);
          const savedAttrs = guarded.map((el) => [el, el.setAttribute, el.removeAttribute]);
          for (const [el, origSet, origRm] of savedAttrs) {
            el.setAttribute = function (k, v) {
              if (el.getAttribute(k) === String(v)) {
                return;
              }
              return origSet.call(this, k, v);
            };
            el.removeAttribute = function (k) {
              if (!el.hasAttribute(k)) {
                return;
              }
              return origRm.call(this, k);
            };
          }
          const origNavPrepend = navBar.prepend;
          const ziaKeepsTopInTitlebar =
            !!topButtons &&
            inCompactMode() &&
            root.getAttribute("zen-sidebar-expanded") === "true" &&
            root.getAttribute("zen-single-toolbar") !== "true";
          if (ziaKeepsTopInTitlebar) {
            navBar.prepend = function (...nodes) {
              if (nodes.length === 1 && nodes[0] === topButtons) {
                return;
              }
              return origNavPrepend.apply(this, nodes);
            };
          }
          const origDispatch = window.dispatchEvent;
          const deferResize = compactSliding();
          if (deferResize) {
            window.dispatchEvent = function (ev) {
              if (ev?.type === "resize") {
                deferredResizeAfterToggle = true;
                return true;
              }
              return origDispatch.apply(this, arguments);
            };
          }
          try {
            return origVtmUpdate.apply(this, arguments);
          } finally {
            if (deferResize) {
              window.dispatchEvent = origDispatch;
            }
            if (ziaKeepsTopInTitlebar) {
              navBar.prepend = origNavPrepend;
            }
            for (const [el, origSet, origRm] of savedAttrs) {
              el.setAttribute = origSet;
              el.removeAttribute = origRm;
            }
          }
        };
        vtm.__ziaUpdateEventOptimized = true;
      }

      if (typeof manager._updateEvent === "function" && typeof manager.animateCompactMode === "function") {
        const mainAppWrapper = document.getElementById("zen-main-app-wrapper");
        const origAnimate = manager.animateCompactMode.bind(manager);
        manager._updateEvent = async function () {
          const value = !this.preference;
          const setAttrs = () => {
            mainAppWrapper?.setAttribute("zen-compact-mode", value);
            root.setAttribute("zen-compact-mode", value);
            if (typeof this._wasInCompactMode === "undefined") {
              Services.prefs.setBoolPref("zen.view.compact.enable-at-startup", value);
            }
          };
          const isUrlbarFocused = window.gURLBar?.focused;
          const willAnimate =
            !this.isSidebarPotentiallyOpen?.() &&
            !this._preventAnimateCollapse &&
            typeof this._wasInCompactMode === "undefined" &&
            Services.prefs.getBoolPref("zen.view.compact.animate-sidebar", true);
          deferredResizeAfterToggle = false;
          if (window.gZenWorkspaces) {
            window.gZenWorkspaces._processingResize = true;
          }
          if (!this.preference) {
            if (willAnimate && this.sidebar) {
              root.setAttribute("zen-compact-animating", "true");
              this.sidebar.setAttribute("animate", "true");
            }
            setAttrs();
            this._dispatchLayoutUpdate();
            await origAnimate(value);
          } else {
            const origRm = root.removeAttribute.bind(root);
            let deferredRm = false;
            root.removeAttribute = function (name) {
              if (name === "zen-compact-animating") {
                deferredRm = true;
                return;
              }
              return origRm(name);
            };
            const motion = window.gZenUIManager?.motion;
            const origMotionAnimate = motion?.animate;
            if (motion && typeof origMotionAnimate === "function") {
              motion.animate = function (el) {
                if (el === toolbox && !value) {
                  // Commit position: fixed -> relative at -sidebarWidth before the
                  // 100ms exit spring starts its clock so every frame renders smoothly.
                  void toolbox.offsetWidth;
                }
                return origMotionAnimate.apply(this, arguments);
              };
            }
            try {
              await origAnimate(value);
              setAttrs();
              this._dispatchLayoutUpdate();
            } finally {
              if (motion && typeof origMotionAnimate === "function") {
                motion.animate = origMotionAnimate;
              }
              root.removeAttribute = origRm;
              if (deferredRm) {
                origRm("zen-compact-animating");
              }
            }
          }
          this.updateContextMenu?.();
          if (window.gZenWorkspaces) {
            window.gZenWorkspaces._processingResize = false;
          }
          if (isUrlbarFocused) {
            window.gURLBar?.focus();
          }
          if (this.preference) {
            const obsId = this.sidebarObserverId;
            setTimeout(() => {
              if (this.preference) {
                window.ZenHasPolyfill?.connectObserver?.(obsId);
              }
            }, 0);
          } else {
            window.ZenHasPolyfill?.disconnectObserver?.(this.sidebarObserverId);
          }
          window.dispatchEvent(new CustomEvent("ZenCompactMode:Toggled", { detail: this.preference }));
          if (deferredResizeAfterToggle) {
            deferredResizeAfterToggle = false;
            setTimeout(() => window.dispatchEvent(new Event("resize")), 0);
          }
        };
        manager.__ziaToggleOptimized = true;
      }
    }

    if (toolbox) {
      new MutationObserver((records) => {
        let panelChanged = false;
        let hoverChanged = false;
        for (const record of records) {
          if (record.attributeName === "zen-has-implicit-hover") {
            hoverChanged = true;
          } else {
            panelChanged = true;
          }
        }
        if (hoverChanged) {
          syncToolboxHover();
        }
        if (panelChanged) {
          syncPanelOpen();
        }
      }).observe(toolbox, { attributes: true, attributeFilter: [...SIDEBAR_SHOWN_ATTRS, "zen-has-implicit-hover", "animate"] });

      toolbox.addEventListener("transitionrun", (event) => {
        if (event.target === toolbox && event.propertyName === "translate" && inCompactMode()) {
          setCompactSliding(true);
        }
      });

      toolbox.addEventListener("transitioncancel", (event) => {
        if (event.target === toolbox && event.propertyName === "translate") {
          setCompactSliding(false);
        }
      });

      toolbox.addEventListener("transitionend", (event) => {
        if (event.target === toolbox && event.propertyName === "translate") {
          setCompactSliding(false);
          applyCompactHidden();
          followCover();
        }
      });
    }
    window.addEventListener("resize", () => {
      coverGeom = null;
      followCover();
    });
    for (const type of ["ZenWorkspacesUIUpdate", "ZenWorkspaceDataChanged", "AfterWorkspacesSessionRestore"]) {
      window.addEventListener(type, syncToolboxHover);
    }
    watchPrefs("zen.workspaces.active", syncToolboxHover);
    if (urlbar) {
      urlbar.addEventListener("focus", followCover, true);
      urlbar.addEventListener("blur", followCover, true);
      new MutationObserver(() => {
        syncFloatingUrlbar();
        followCover();
      }).observe(urlbar, { attributes: true, attributeFilter: ["breakout-extend", "open", "zen-floating-urlbar"] });
    }
    const navbarWrapper = document.getElementById("zen-appcontent-navbar-wrapper");
    if (navbarWrapper) {
      new MutationObserver(followCover).observe(navbarWrapper, {
        attributes: true,
        attributeFilter: ["zen-has-hover", "has-popup-menu", "zen-compact-mode-active"],
      });
    }
    new MutationObserver(() => {
      coverGeom = null;
      moveTopRow();
      syncRenamingGroupInput();
      syncToolboxHover();
      syncPanelOpen();
    }).observe(root, {
      attributes: true,
      attributeFilter: [
        "zen-compact-mode",
        "zen-sidebar-expanded",
        "zen-compact-animating",
        "zen-renaming-tab",
        "zen-renaming-group",
        "zen-single-toolbar",
        "zen-unsynced-window",
      ],
    });
    watchPrefs(["zia.compact.hide-toolbar", "zen.view.compact.hide-toolbar"], () => {
      syncPanelOpen();
    });
    window.addEventListener(
      "unload",
      () => {
        clearTimeout(hideTimer);
        clearTimeout(overflowTimer);
        if (coverFrame) {
          cancelAnimationFrame(coverFrame);
          coverFrame = 0;
        }
        groupRenameObs?.disconnect();
      },
      { once: true }
    );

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
        const activeManager = window.gZenCompactModeManager;
        const hasMatch = activeMatches.size > 0;
        if (hasMatch) {
          if (!toolbox.hasAttribute("zen-compact-mode-active")) {
            activeManager?._setElementExpandAttribute?.(toolbox, true, "zen-compact-mode-active");
          }
        } else if (toolbox.hasAttribute("zen-compact-mode-active")) {
          activeManager?._setElementExpandAttribute?.(toolbox, false, "zen-compact-mode-active");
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
        const activeManager = window.gZenCompactModeManager;
        if (observerId === activeManager?.sidebarObserverId) {
          upgradeEntry(observerId);
          seedMatches();
        }
        return origConnect(observerId);
      };

      const origDisconnect = polyfill.disconnectObserver.bind(polyfill);
      polyfill.disconnectObserver = function (observerId) {
        const activeManager = window.gZenCompactModeManager;
        if (observerId === upgradedId || observerId === activeManager?.sidebarObserverId) {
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
      let observedSlot = null;
      const obs = new MutationObserver(() => syncTopEmpty());
      const syncTopEmpty = () => {
        const slot = document.getElementById("zia-workspace-slot");
        if (slot && slot !== observedSlot) {
          observedSlot = slot;
          obs.observe(slot, { childList: true, attributes: true, attributeFilter: ["zia-blank"] });
        }
        const hasWinButtons = !!topButtons.querySelector(".titlebar-buttonbox-container");
        const hasCustom = !![...(target?.children || [])].some((el) => el.id !== "zen-sidebar-top-buttons-separator");
        const hasWorkspaceSlot =
          !!slot &&
          slot.parentElement === topButtons &&
          slot.childElementCount > 0 &&
          root.getAttribute("zia-space-name-in-list") !== "true" &&
          root.getAttribute("customizing") !== "true" &&
          slot.getAttribute("zia-blank") !== "true";
        setAttr(topButtons, "zia-top-empty", !hasWinButtons && !hasCustom && !hasWorkspaceSlot ? "true" : null);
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
      obs.observe(topButtons, { childList: true });
      if (target) {
        obs.observe(target, { childList: true });
      }
      obs.observe(root, { attributes: true, attributeFilter: ["zia-space-name-in-list", "customizing"] });
    }

    function retryCompactPatches() {
      patchCompactTopButtonsHasRule();
      patchCompactHoverRules();
      optimizeCompactHasPolyfill();
      optimizeCompactExpandClose();
      optimizeCompactToggle();
    }

    retryCompactPatches();
    if (
      !patchedCompactTitlebar ||
      !patchedImplicitHover ||
      !window.gZenCompactModeManager?.__ziaCloseOptimized ||
      !window.gZenCompactModeManager?.__ziaToggleOptimized ||
      !window.ZenHasPolyfill?.__ziaFastSidebar
    ) {
      if (document.readyState !== "complete") {
        window.addEventListener("load", retryCompactPatches, { once: true });
      }
      afterStartup("retryCompactPatches", retryCompactPatches);
    }
    syncFloatingUrlbar();
    syncRenamingGroupInput();
    syncToolboxHover();
    moveTopRow();
    syncPanelOpen();
    syncCompactHidden(true);
  }

