  let edgeFrame = null;
  let edgeRetryTimer = null;
  let edgeRetries = 0;
  // the tab everything is measured against, kept between passes so a long
  // strip isn't walked from the top every time
  let edgeTab = null;
  const EDGE_MAX_FIX = 24;
  const EDGE_RETRY_MS = 100;
  const EDGE_MAX_RETRIES = 30;

  function visibleRect(el) {
    const rect = el?.getBoundingClientRect();
    return rect && rect.width > 0 && rect.height > 0 ? rect : null;
  }

  function isSliding(el) {
    for (let node = el; node && node.id !== "navigator-toolbox"; node = node.parentElement) {
      const style = getComputedStyle(node);
      const transform = style.transform || "none";
      const moved =
        transform !== "none" &&
        !/^matrix\(1, 0, 0, 1, 0, 0\)$/.test(transform) &&
        !/^matrix3d\(1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1\)$/.test(transform);
      const translate = style.translate || "none";
      if (moved || !/^(none|0px( 0px)?( 0px)?)$/.test(translate)) {
        return true;
      }
    }
    return false;
  }

  function retryEdgeAlignSoon() {
    if (edgeRetryTimer || edgeRetries >= EDGE_MAX_RETRIES) {
      return;
    }
    edgeRetries++;
    edgeRetryTimer = setTimeout(() => {
      edgeRetryTimer = null;
      scheduleEdgeAlign(true);
    }, EDGE_RETRY_MS);
  }

  const halfPx = (value) => `${Math.round(value * 2) / 2}px`;

  // The tab the edges are measured against, kept from the pass before: on a
  // long strip, walking it from the top and reading each candidate's box is
  // the expensive part of a pass, and the tab that qualifies rarely changes.
  function edgeMeasureTab(space) {
    const usable = (tab) =>
      tab?.isConnected && !tab.closest(FOLDER_SELECTOR);
    if (usable(edgeTab) && visibleRect(edgeTab.querySelector(".tab-background"))) {
      return edgeTab;
    }
    edgeTab = null;
    for (const tab of space.querySelectorAll(".tabbrowser-tab:not([zen-essential])")) {
      if (usable(tab) && visibleRect(tab.querySelector(".tab-background"))) {
        edgeTab = tab;
        break;
      }
    }
    return edgeTab;
  }

  // Native tag-name lookup avoids CSS selector matching across thousands of tab
  // nodes inside a workspace when collecting zen-folder / non-split tab-groups.
  function foldersIn(container) {
    if (!container) {
      return [];
    }
    const out = [];
    for (const f of container.getElementsByTagName("zen-folder")) {
      out.push(f);
    }
    for (const g of container.getElementsByTagName("tab-group")) {
      if (!g.hasAttribute("split-view-group")) {
        out.push(g);
      }
    }
    return out;
  }

  function alignRightEdges() {
    edgeFrame = null;
    const sidebar = document.getElementById("navigator-toolbox");
    if (!sidebar || document.documentElement.getAttribute("zen-sidebar-expanded") !== "true") {
      return;
    }
    // the slide is already relaying out every tab row; a pass of ours in the
    // middle of it (or while a workspace switch or tab drag is active) only forces
    // an extra full-strip layout and custom-property restyle across every tab
    if (
      compactSliding() ||
      window.gZenWorkspaces?._animatingChange ||
      window.gZenWorkspaces?.isChangingWorkspace ||
      root.hasAttribute("zia-dragging-tab") ||
      root.hasAttribute("zia-essential-dragging")
    ) {
      retryEdgeAlignSoon();
      return;
    }

    const space = gZenWorkspaces?.activeWorkspaceElement || sidebar;
    const fixNames = ["--zia-tab-right-fix", "--zia-folder-right-fix", "--zia-folder-left-fix"];
    const setSpaceProp = (name, value) => {
      if (space.style.getPropertyValue(name) !== value) {
        space.style.setProperty(name, value);
      }
    };
    const clearSpaceProps = () => {
      for (const name of fixNames) {
        if (space.style.getPropertyValue(name)) {
          space.style.removeProperty(name);
        }
        if (root.style.getPropertyValue(name)) {
          root.style.removeProperty(name);
        }
      }
    };

    let essentialsRight = null;
    let essentialsLeft = null;
    let essentialTile = null;
    // only the essentials on screen: other spaces' are kept too, some shifted
    // aside, and measuring those pushed the tabs out past the sidebar's edge
    const grid = window.gZenWorkspaces?.getCurrentEssentialsContainer?.() || document.getElementById("zen-essentials");
    for (const bg of grid?.querySelectorAll(".tabbrowser-tab[zen-essential] > .tab-stack > .tab-background") || []) {
      const rect = bg.checkVisibility?.({ visibilityProperty: true, opacityProperty: true }) === false ? null : visibleRect(bg);
      if (rect) {
        essentialTile ||= bg;
        essentialsRight = Math.max(essentialsRight ?? -Infinity, rect.right);
        essentialsLeft = Math.min(essentialsLeft ?? Infinity, rect.left);
      }
    }
    if (essentialsRight === null) {
      // Read folder bottoms BEFORE mutating custom properties so we never force a
      // synchronous layout flush immediately after dirtying style.
      const bottomPlan = planFolderBottoms(space);
      clearSpaceProps();
      applyFolderBottoms(bottomPlan.updates);
      return;
    }

    if ((isSliding(space) || isSliding(essentialTile)) && edgeRetries < EDGE_MAX_RETRIES) {
      retryEdgeAlignSoon();
      return;
    }
    const currentFix = (name) => parseFloat(space.style.getPropertyValue(name)) || 0;
    let suspicious = false;
    const tab = edgeMeasureTab(space);
    // (a tab still opening is measured once it's in place: measured as it
    // came in, the tabs kept a wrong right edge until the sidebar was
    // resized)
    if (tab && (isSliding(tab) || tab.getAnimations().length) && edgeRetries < EDGE_MAX_RETRIES) {
      retryEdgeAlignSoon();
      return;
    }

    const pendingProps = [];
    if (tab) {
      const rect = visibleRect(tab.querySelector(".tab-background"));
      const fix = rect.right + currentFix("--zia-tab-right-fix") - essentialsRight;
      if (Math.abs(fix) <= EDGE_MAX_FIX) {
        pendingProps.push(["--zia-tab-right-fix", halfPx(fix)]);
      } else {
        suspicious = true;
      }
    }

    const spaceFolders = foldersIn(space);
    let folder = null;
    for (const f of spaceFolders) {
      if (!f.parentElement?.closest(FOLDER_SELECTOR) && visibleRect(f)) {
        folder = f;
        break;
      }
    }
    if (folder) {
      const rect = visibleRect(folder);
      const rightFix = rect.right - essentialsRight;
      const leftFix = essentialsLeft - rect.left;
      if (Math.abs(rightFix) <= EDGE_MAX_FIX && Math.abs(leftFix) <= EDGE_MAX_FIX) {
        pendingProps.push(["--zia-folder-right-fix", halfPx(rightFix)]);
        pendingProps.push(["--zia-folder-left-fix", halfPx(leftFix)]);
      } else {
        suspicious = true;
      }
    }

    // Batch all geometry reads before applying custom-property writes to avoid
    // read-after-write layout thrashing across large workspaces.
    const bottomPlan = planFolderBottoms(space, spaceFolders);
    if (!bottomPlan.ok) {
      suspicious = true;
    }
    for (const [name, value] of pendingProps) {
      setSpaceProp(name, value);
    }
    applyFolderBottoms(bottomPlan.updates);

    if (suspicious) {
      retryEdgeAlignSoon();
    } else {
      edgeRetries = 0;
    }
  }

  function planFolderBottoms(space, preloadedFolders = null) {
    let ok = true;
    const updates = [];
    for (const folder of preloadedFolders || foldersIn(space)) {
      const rect = visibleRect(folder);
      const open = folder.hasAttribute("collapsed") === false;
      const container = folder.querySelector(":scope > .tab-group-container");
      let last = null;
      if (rect && open && container) {
        // Walk backwards so large folders inspect only their last visible row.
        for (let i = container.children.length - 1; i >= 0; i--) {
          const el = container.children[i];
          if ((isFolder(el) || el.classList.contains("tabbrowser-tab")) && visibleRect(el)) {
            last = el;
            break;
          }
        }
      }
      const current = parseFloat(folder.style.getPropertyValue("--zia-folder-bottom-extra")) || 0;
      if (!isFolder(last)) {
        if (current) {
          updates.push([folder, null]);
        }
        continue;
      }
      const gap = parseFloat(getComputedStyle(folder).getPropertyValue("--zia-folder-inner-gap")) || 5;
      const innerInset = parseFloat(getComputedStyle(last, "::before").bottom) || 0;
      const innerBoxBottom = last.getBoundingClientRect().bottom - innerInset;
      const outerInset = parseFloat(getComputedStyle(folder, "::before").bottom) || 0;
      const baseInset = outerInset + current;
      const wantedInset = rect.bottom - (innerBoxBottom + gap);
      const extra = Math.round((baseInset - wantedInset) * 2) / 2;
      if (Math.abs(extra) > EDGE_MAX_FIX) {
        ok = false;
        continue;
      }
      if (extra !== current) {
        updates.push([folder, `${extra}px`]);
      }
    }
    return { ok, updates };
  }

  function applyFolderBottoms(updates) {
    for (const [folder, value] of updates) {
      if (value === null) {
        folder.style.removeProperty("--zia-folder-bottom-extra");
      } else {
        folder.style.setProperty("--zia-folder-bottom-extra", value);
      }
    }
  }

  function scheduleEdgeAlign(isRetry = false) {
    if (root.hasAttribute("zia-dragging-tab") || root.hasAttribute("zia-essential-dragging")) {
      return;
    }
    if (isRetry !== true) {
      edgeRetries = 0;
    }
    if (!edgeFrame) {
      edgeFrame = requestAnimationFrame(alignRightEdges);
    }
  }

  function scheduleEdgeAlignAfterSwitch() {
    scheduleEdgeAlign();
    setTimeout(scheduleEdgeAlign, 350);
    setTimeout(scheduleEdgeAlign, 800);
  }

  function watchRightEdges() {
    const sidebar = document.getElementById("navigator-toolbox");
    if (!sidebar) {
      return;
    }
    new ResizeObserver(scheduleEdgeAlign).observe(sidebar);
    const essentials = document.getElementById("zen-essentials");
    if (essentials) {
      new ResizeObserver(scheduleEdgeAlign).observe(essentials);
      new MutationObserver(scheduleEdgeAlign).observe(essentials, { childList: true, subtree: true });
    }
    new MutationObserver(scheduleEdgeAlign).observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["zen-sidebar-expanded"],
    });
    const tabs = document.getElementById("tabbrowser-tabs");
    if (tabs) {
      new MutationObserver(scheduleEdgeAlign).observe(tabs, {
        subtree: true,
        attributes: true,
        attributeFilter: ["collapsed"],
      });
    }
    let lastEdgeSpace = window.gZenWorkspaces?.activeWorkspaceElement || null;
    gBrowser.tabContainer.addEventListener("TabSelect", () => {
      const curSpace = window.gZenWorkspaces?.activeWorkspaceElement || null;
      if (curSpace === lastEdgeSpace && edgeTab?.isConnected) {
        return;
      }
      lastEdgeSpace = curSpace;
      scheduleEdgeAlign();
    });
    for (const type of ["TabOpen", "TabClose"]) {
      gBrowser.tabContainer.addEventListener(type, (event) => {
        if (event.target?.closest?.(FOLDER_SELECTOR) || !edgeTab?.isConnected) {
          scheduleEdgeAlignAfterSwitch();
        } else {
          scheduleEdgeAlign();
        }
      });
    }
    const onSpaceSwitch = () => scheduleEdgeAlignAfterSwitch();
    for (const type of ["TabGroupExpand", "TabGroupCollapse", "TabGrouped", "TabUngrouped"]) {
      window.addEventListener(type, onSpaceSwitch);
    }
    watchPrefs("zen.workspaces.active", onSpaceSwitch);
    window.addEventListener("ZenWorkspacesUIUpdate", onSpaceSwitch);
    window.addEventListener("dragend", () => setTimeout(scheduleEdgeAlign, 200));
    scheduleEdgeAlign();
    setTimeout(scheduleEdgeAlign, 600);
    setTimeout(scheduleEdgeAlign, 2000);
  }

  // No scrollbar down the tab list: Zen gives each space's list its own
  // (shown once it overflows), inside its scroll box, where the stylesheet's
  // "no scrollbars" didn't reach. Set on the scroll box itself, for every
  // space, including ones made later.
  function hideTabListScrollbars() {
    const toolbox = document.getElementById("navigator-toolbox");
    if (!toolbox) {
      return;
    }
    const apply = () => {
      for (const box of document.querySelectorAll("zen-workspace arrowscrollbox, #tabbrowser-arrowscrollbox")) {
        const inner = box.scrollbox || box.shadowRoot?.querySelector('[part~="scrollbox"]');
        if (inner && inner.style.getPropertyValue("scrollbar-width") !== "none") {
          inner.style.setProperty("scrollbar-width", "none", "important");
        }
      }
    };
    let frame = null;
    new MutationObserver((records) => {
      let relevant = false;
      for (const record of records) {
        for (const node of record.addedNodes) {
          if (node.nodeType === Node.ELEMENT_NODE &&
              (node.localName === "zen-workspace" || node.localName === "arrowscrollbox" || node.id === "tabbrowser-arrowscrollbox" || node.querySelector?.("zen-workspace, arrowscrollbox"))) {
            relevant = true;
            break;
          }
        }
        if (relevant) {
          break;
        }
      }
      if (relevant && !frame) {
        frame = requestAnimationFrame(() => {
          frame = null;
          apply();
        });
      }
    }).observe(toolbox, { childList: true, subtree: true });
    apply();
  }

