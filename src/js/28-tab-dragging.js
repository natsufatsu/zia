  function nodeToMove(element) {
    if (!element) {
      return null;
    }
    if (element.hasAttribute?.("split-view-group") || element.group?.hasAttribute?.("split-view-group")) {
      return element.group || element;
    }
    if (gBrowser.isTab(element)) {
      return element;
    }
    if (gBrowser.isTabGroupLabel?.(element)) {
      return element.closest(".tab-group-label-container") || element;
    }
    if (gBrowser.isTabGroup?.(element)) {
      return element.labelContainerElement || element;
    }
    return element;
  }

  function moveTabsLikeDia() {
    const moved = new Set();
    const everShifted = new Set();
    const dragScope = { workspaces: [], essentials: [], hosts: [], sections: [], hiddenBtns: [] };
    let activeCompanions = [];
    let activeCountTab = null;
    let blank = null;
    let drag = null;
    let pending = null;
    let raf = 0;
    let lastDy = 0;

    // Zen's zen-workspaces.css uses `#navigator-toolbox:not([movingtab], [animating-background])
    // zen-workspace:not([swipe-gesture], [active]) { -moz-subtree-hidden-only-visually: 1 }`.
    // Toggling [movingtab] on drop/dragend flips that inherited property across every inactive
    // workspace (re-styling tens of thousands of elements on 1000+ tab profiles). Active,
    // swiping, and animating workspaces already drop out of the rule without [movingtab].
    const patchWorkspaceMovingTabRule = () => {
      try {
        const walk = (rules) => {
          for (const rule of rules) {
            if (
              rule.selectorText?.includes("[movingtab]") &&
              rule.cssText?.includes("subtree-hidden-only-visually")
            ) {
              rule.selectorText = rule.selectorText
                .replace("[movingtab], ", "")
                .replace(", [movingtab]", "")
                .replace("[movingtab]", "");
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
    };
    patchWorkspaceMovingTabRule();

    // Gecko ignores ::part() selectors in USER_SHEET (how Sine loads chrome.css),
    // so inject the non-overflowing scrollbox unclip rule as an author <style> once
    // to override xul.css's `scrollbox { overflow: hidden }` during tab drags.
    if (!document.getElementById("zia-drag-scrollbox-style")) {
      const style = document.createElementNS(XHTML_NS, "style");
      style.id = "zia-drag-scrollbox-style";
      style.textContent =
        "zen-workspace[zia-drag-workspace] > arrowscrollbox:not([overflowing])::part(scrollbox) { overflow: visible !important; }";
      document.documentElement.appendChild(style);
    }

    const markDragScope = (moving) => {
      clearDragScope();
      const ws = moving?.closest?.("zen-workspace") || window.gZenWorkspaces?.activeWorkspaceElement || document.querySelector("zen-workspace[active]");
      if (ws) {
        ws.setAttribute("zia-drag-workspace", "true");
        dragScope.workspaces.push(ws);
      }
      const essSeen = new Set();
      for (const el of [
        document.getElementById("zen-essentials"),
        window.gZenWorkspaces?.getCurrentEssentialsContainer?.(),
      ]) {
        if (el && !essSeen.has(el)) {
          essSeen.add(el);
          el.setAttribute("zia-drag-essentials", "true");
          dragScope.essentials.push(el);
        }
      }
      for (let el = moving?.parentElement; el && el !== document.documentElement; el = el.parentElement) {
        if (el.localName === "zen-folder" || (el.localName === "tab-group" && !el.hasAttribute("split-view-group"))) {
          el.setAttribute("zia-drag-host", "true");
          dragScope.hosts.push(el);
        }
        if (
          el.localName === "zen-workspace" ||
          el.classList?.contains("zen-workspace-pinned-tabs-section") ||
          el.classList?.contains("zen-workspace-normal-tabs-section")
        ) {
          el.setAttribute("zia-drag-section", "true");
          dragScope.sections.push(el);
        }
      }
      // Only hide close/reset buttons on the 1-3 tabs that could show them during drag
      // (selected/hovered) instead of a workspace-wide descendant selector.
      const btnSeen = new Set();
      const candidates = [...(gBrowser?.selectedTabs || [])];
      const hovered = (ws || document).querySelector(".tabbrowser-tab:hover");
      if (hovered) {
        candidates.push(hovered);
      }
      for (const t of candidates) {
        if (t && t !== moving && !moving?.contains?.(t) && !btnSeen.has(t)) {
          btnSeen.add(t);
          t.setAttribute("zia-hide-btn", "true");
          dragScope.hiddenBtns.push(t);
        }
      }
    };

    let lastOverEvent = null;
    let appliedDy = null;
    let overEssentialsOn = false;
    const setOverEssentials = (on) => {
      const next = !!on;
      if (overEssentialsOn === next) {
        return;
      }
      overEssentialsOn = next;
      for (const el of dragScope.sections) {
        el.toggleAttribute("zia-drag-over-essentials", next);
      }
    };

    const clearDragScope = () => {
      overEssentialsOn = false;
      for (const el of dragScope.workspaces) {
        el.removeAttribute("zia-drag-workspace");
      }
      for (const el of dragScope.essentials) {
        el.removeAttribute("zia-drag-essentials");
      }
      for (const el of dragScope.hosts) {
        el.removeAttribute("zia-drag-host");
      }
      for (const el of dragScope.sections) {
        el.removeAttribute("zia-drag-section");
        el.removeAttribute("zia-drag-over-essentials");
      }
      for (const el of dragScope.hiddenBtns) {
        el.removeAttribute("zia-hide-btn");
      }
      dragScope.workspaces.length = 0;
      dragScope.essentials.length = 0;
      dragScope.hosts.length = 0;
      dragScope.sections.length = 0;
      dragScope.hiddenBtns.length = 0;
    };

    const blankImage = () => {
      if (!blank) {
        blank = document.createElement("div");
        blank.style.cssText = "position:fixed;left:0;top:0;width:1px;height:1px;opacity:0;pointer-events:none;";
        document.documentElement.appendChild(blank);
      }
      return blank;
    };

    // What's dragged in the sidebar has Zia's own stand-in, so the system's picture is
    // blanked (for an essential, anything: it showed as a window-wide blurred band).
    // A drag in the Library (its spaces' tabs) is Zen's own, with its own picture
    // under the pointer and its drop line: Zia leaves it alone.
    const inLibrary = (event) => event.composedPath?.().some((node) => node.localName === "zen-library");
    let libraryDragging = false;
    window.addEventListener("dragstart", (event) => (libraryDragging = !!inLibrary(event)), true);
    window.addEventListener("dragend", () => (libraryDragging = false), true);

    // (handed to Zen mid-drag, by a switch of space: Zen's own picture of the tab, as Zia's
    // rows stay in the space it left, releaseToZen)
    let zenDragImage = false;
    // (Zen's picture is swapped for a blank one only in a drag Zia moves itself, a tab or a
    // Zen folder with its drag on: anything else, as Advanced Tab Groups' groups, keeps it,
    // or nothing at all showed moving under the pointer, #567)
    let ziaMoves = false;
    window.addEventListener("dragstart", (event) => {
      zenDragImage = false;
      ziaMoves = featureOn("dia-tab-drag") && !!tabFromEvent(event);
    }, true);
    const isTabGhost = (node) =>
      !libraryDragging &&
      !zenDragImage &&
      (node?.id === "zen-split-view-drag-image" ||
        !!window.__ziaDiaSplitActive ||
        (ziaMoves && !!(node?.querySelector?.("[drag-image]") || node?.hasAttribute?.("drag-image"))) ||
        !!essentialDragging ||
        !!node?.closest?.("#zen-essentials, .zen-essentials-container") ||
        !!node?.querySelector?.(".tabbrowser-tab[zen-essential]"));
    let essentialDragging = false;
    const origSetDragImage = DataTransfer.prototype.setDragImage;
    DataTransfer.prototype.setDragImage = function (node, x, y) {
      return isTabGhost(node) ? origSetDragImage.call(this, blankImage(), 0, 0) : origSetDragImage.call(this, node, x, y);
    };
    // Once dragstart has blanked the OS drag image, skip redundant updateDragImage
    // calls from Zen when crossing into/out of essentials (avoids synchronous Win32
    // OLE HBITMAP rasterization/COM RPCs on every boundary crossing).
    const origUpdateDragImage = DataTransfer.prototype.updateDragImage;
    DataTransfer.prototype.updateDragImage = function (node, x, y) {
      if (isTabGhost(node)) {
        return;
      }
      return origUpdateDragImage.call(this, node, x, y);
    };

    const tabFromEvent = (event) => {
      const seen = [event.explicitOriginalTarget, event.originalTarget, event.target];
      for (const start of seen) {
        let node = start;
        while (node) {
          if (node.classList?.contains("tabbrowser-tab")) {
            return node.hasAttribute("zen-essential") ? null : node;
          }
          // (an Advanced Tab Groups group slides as a folder does: it was left to Zen's picture,
          // the row standing still while that went with the pointer, #567. Plain Firefox groups,
          // off in Zen and shaped differently, keep Zen's picture)
          if (node.localName === "zen-folder" || node.isZenFolder || (isTabGroup(node) && !!window.advancedTabGroups)) {
            return node;
          }
          node = node.parentElement || node.getRootNode?.()?.host;
        }
      }
      return null;
    };

    const boundsOf = (node) => {
      if (!node?.isConnected) {
        return { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 };
      }
      try {
        if (typeof window.windowUtils?.getBoundsWithoutFlushing === "function") {
          return window.windowUtils.getBoundsWithoutFlushing(node);
        }
      } catch {}
      return node.getBoundingClientRect();
    };

    const layoutTop = (node) => {
      const box = boundsOf(node);
      return { top: box.top, height: box.height };
    };

    const viewportRange = () => ({ top: -300, bottom: (window.innerHeight || 1000) + 300 });
    const rowNearViewport = (row, vp) =>
      row.height > 0 && row.top + row.height >= vp.top && row.top <= vp.bottom;
    const syncRowPlacement = (row, y, vp) => {
      if (rowNearViewport(row, vp)) {
        if (row.placedY !== y) {
          row.placedY = y;
          place(row.node, y, false);
        }
      } else if (row.placedY !== undefined && row.placedY !== y) {
        row.placedY = y;
        place(row.node, y, false);
      }
    };

    const ancestorsOf = (row) => {
      if (row.ancestors !== undefined) {
        return row.ancestors;
      }
      const list = [];
      for (let f = rowFolder(row); f; f = f.parentElement?.closest?.(FOLDER_SELECTOR)) {
        list.push(f);
      }
      row.ancestors = list;
      return list;
    };

    const measureRows = (keepOpen = null) => {
      const rows = [];
      const seen = new Set();
      for (const item of gBrowser.tabContainer.ariaFocusableItems) {
        if (item.hasAttribute?.("zen-essential")) {
          continue;
        }
        // a split essential's own tabs, kept hidden in the list, aren't rows (as 0-high rows
        // between a folder and the next, no tab could be dropped into the folder)
        if (item.hasAttribute?.("zia-split-of") || item.group?.querySelector?.(":scope .tabbrowser-tab[zia-split-of]")) {
          continue;
        }
        // nor the selected tabs folded into the one dragged: hidden, as 0-high rows each step
        // past them moved nothing, and the dragged tab slid over the rows that should part
        if (item.hasAttribute?.("zia-drag-companion")) {
          continue;
        }
        let node = nodeToMove(item);
        // A closed folder is one row, its name and the tab it shows (that tab as a row too
        // moved aside twice and came apart from it, uncovering the tabs it hides).
        let closed = null;
        for (
          let host = node?.closest?.(FOLDER_SELECTOR);
          host;
          host = host.parentElement?.closest?.(FOLDER_SELECTOR)
        ) {
          if (host !== node && (host.hasAttribute("collapsed") || host.collapsed) && !host.contains(keepOpen)) {
            closed = host;
          }
        }
        // (only a folder showing a tab: a plain closed folder is its name, so a tab dragged
        // up past the separator lands below it first)
        if (closed?.hasAttribute("has-active")) {
          node = closed;
        } else {
          const host = node?.closest?.(FOLDER_SELECTOR);
          if (
            host &&
            host !== node &&
            (host.hasAttribute("collapsed") || host.collapsed) &&
            node.classList?.contains("tab-group-label-container") &&
            !host.contains(keepOpen)
          ) {
            node = host;
          }
        }
        if (!node || seen.has(node)) {
          continue;
        }
        seen.add(node);
        const box = layoutTop(node);
        // (showing its open tab: the name's height, where a tab can go in above that one)
        const header = closed?.hasAttribute("has-active") && node === closed ? headerOf(closed) : null;
        const head = header ? layoutTop(header).height : 0;
        rows.push({
          item,
          node,
          index: rows.length,
          top: box.top,
          mid: box.top + box.height / 2,
          height: box.height,
          head: head > 0 && head < box.height - 4 ? head : 0,
          delta: 0,
        });
      }
      // Numbered by place in the sidebar, not Firefox's tab count: that can lag a move,
      // and the folders a tab sat under all moved up out of its way. Check linear order
      // first so already-ordered 1000+ tab lists avoid an O(N log N) DOM-walk sort.
      let ordered = true;
      for (let i = 1; i < rows.length; i++) {
        if (!(rows[i - 1].node.compareDocumentPosition(rows[i].node) & Node.DOCUMENT_POSITION_FOLLOWING)) {
          ordered = false;
          break;
        }
      }
      if (!ordered) {
        rows.sort((a, b) => (a.node === b.node ? 0 : a.node.compareDocumentPosition(b.node) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1));
      }
      rows.forEach((row, i) => {
        row.index = i;
      });
      return rows;
    };

    // An empty folder's "Drag tabs here" slot is drawn on its tab container,
    // so it follows the folder's header when that moves aside.
    const slotFolderOf = (node) =>
      node?.classList?.contains("tab-group-label-container") && node.parentElement?.hasAttribute("zia-empty")
        ? node.parentElement
        : null;

    const clearNode = (node) => {
      const slotFolder = slotFolderOf(node);
      if (slotFolder) {
        slotFolder.style.removeProperty("--zia-slot-y");
      }
      for (const name of ["top", "position", "z-index", "transform"]) {
        node.style.removeProperty(name);
      }
      node.removeAttribute("zia-dragging");
      node.removeAttribute("zia-shift");
    };

    const clearMoved = () => {
      for (const node of moved) {
        clearNode(node);
      }
      moved.clear();
      everShifted.clear();
    };

    const place = (node, y, above) => {
      if (!node) {
        return;
      }
      const py = Math.round(y);
      slotFolderOf(node)?.style.setProperty("--zia-slot-y", `${py}px`);
      node.style.removeProperty("top");
      node.style.setProperty("transform", `translateY(${py}px)`, "important");
      node.style.setProperty("position", "relative", "important");
      node.style.setProperty("z-index", above ? "40" : "1", "important");
      if (above) {
        node.setAttribute("zia-dragging", "true");
        node.removeAttribute("zia-shift");
      } else {
        node.setAttribute("zia-shift", "true");
        node.removeAttribute("zia-dragging");
      }
      moved.add(node);
      if (above || py !== 0) {
        everShifted.add(node);
      }
    };

    const isFolderEl = (el) =>
      !!el && (el.localName === "zen-folder" || el.isZenFolder || (el.localName === "tab-group" && !el.hasAttribute("split-view-group")));
    const isTabGroup = (el) => el?.localName === "tab-group" && !el.isZenFolder && !el.hasAttribute("split-view-group");
    const headerOf = (folder) => folder?.querySelector?.(":scope > .tab-group-label-container") || null;
    const isCollapsed = (folder) => !!folder && (folder.collapsed === true || folder.hasAttribute("collapsed"));

    // An open empty folder's slot takes a tab's room under its header without being a
    // row: its height (measured once per drag) counts toward the folder's size, and a
    // tab dragged in takes its place instead of more room.
    const slotPitchOf = (folder) => {
      if (!drag || !folder?.hasAttribute?.("zia-empty") || isCollapsed(folder)) {
        return 0;
      }
      drag.slotPitch ||= new Map();
      if (!drag.slotPitch.has(folder)) {
        const container = folder.querySelector(":scope > .tab-group-container");
        drag.slotPitch.set(folder, container ? window.windowUtils.getBoundsWithoutFlushing(container).height : 0);
      }
      return drag.slotPitch.get(folder);
    };
    const slotAfterHeader = (row) =>
      row?.node?.classList?.contains("tab-group-label-container") ? slotPitchOf(row.node.parentElement) : 0;

    const rowFolder = (row) => {
      const node = row?.node;
      if (!node) {
        return null;
      }
      if (isFolderEl(node)) {
        return node;
      }
      if (node.classList?.contains("tab-group-label-container")) {
        return isFolderEl(node.parentElement) ? node.parentElement : null;
      }
      return node.parentElement?.closest?.(FOLDER_SELECTOR) || null;
    };
    const isFolderStart = (row, folder) => !!row && !!folder && (row.node === folder || row.node === headerOf(folder));
    const notARow = (row) => row.node === drag.moving || (drag.folder && drag.folder.contains(row.node));
    const rowBelowSep = (row) => drag.sepTop != null && row.top > drag.sepTop;
    const tabBelowSep = () => {
      if (drag.sepTop == null) {
        return false;
      }
      const startedBelow = drag.origin > drag.sepTop;
      return startedBelow ? !drag.sepDelta : !!drag.sepDelta;
    };

    const topLevel = (row) => (row.node.classList?.contains("tab-group-label-container") ? row.node.parentElement : row.node);

    const setDropSlot = (folder) => {
      if (!drag || drag.slot === folder) {
        return;
      }
      drag.slot?.removeAttribute("zia-drop-slot");
      drag.slot = folder || null;
      folder?.setAttribute("zia-drop-slot", "true");
      // The folder it came from loses its highlight once it's dragged out (Firefox kept
      // it hovered until the mouse next moved, after the drop), and regains it coming back
      for (let home = drag.moving?.parentElement?.closest?.(FOLDER_SELECTOR); home; home = home.parentElement?.closest?.(FOLDER_SELECTOR)) {
        home.toggleAttribute("zia-left", !folder || (folder !== home && !home.contains(folder)));
      }
      // Over an empty folder the tab (or a split's box) covers its slot, so it wears the
      // slot's dashes instead (chrome.css), in the folder's colour.
      const tabs = drag.moving === drag.tab || (drag.split && drag.moving === drag.split) ? [drag.moving] : [];
      const into = !!folder?.hasAttribute("zia-empty");
      const border = into ? getComputedStyle(folder).getPropertyValue("--zia-slot-border") : "";
      for (const tab of tabs) {
        if (into) {
          tab.style.setProperty("--zia-slot-border", border);
        }
        tab.toggleAttribute("zia-into-empty", into);
      }
    };

    // Room for a tab going in at the top of a closed folder showing its open tab: that
    // tab moves down a tab's height or, coming from above, the folder's name moves up
    let topRoom = null;
    const roomAtTop = (folder, way) => {
      const key = folder ? `${way}` : null;
      if (topRoom?.folder === folder && topRoom?.key === key) {
        return;
      }
      if (topRoom) {
        topRoom.node.style.removeProperty("translate");
        topRoom = null;
      }
      if (!folder || !drag) {
        return;
      }
      const node = way === "up" ? headerOf(folder) : folder.querySelector(":scope > .tab-group-container");
      if (!node) {
        return;
      }
      node.style.setProperty("transition", "translate 0.15s ease");
      node.style.setProperty("translate", `0 ${way === "up" ? -drag.pitch : drag.pitch}px`);
      topRoom = { folder, key, node };
    };

    const updateTarget = (visualMid) => {
      let prev = null;
      let next = null;
      for (const row of drag.rows) {
        if (notARow(row)) {
          continue;
        }
        const above = row.index < drag.index ? !drag.shifted.has(row.node) : drag.shifted.has(row.node);
        if (above) {
          prev = row;
        } else if (!next) {
          next = row;
        }
      }
      const below = tabBelowSep();
      const same = (row) => !!row && rowBelowSep(row) === below;
      const slotTop = same(prev) ? prev.top + prev.delta + prev.height + Math.max(0, drag.pitch - drag.height) : null;
      const pf = same(prev) ? rowFolder(prev) : null;
      const nf = same(next) ? rowFolder(next) : null;

      const leaveUp = (row) =>
        row.index < drag.index ? row.top + row.height - 8 : row.top - 10;
      const leaveDown = (row) => {
        if (!row || !same(row)) {
          return drag.sepTop != null ? drag.sepTop + 2 : null;
        }
        return row.index > drag.index ? row.top + 8 : row.top + row.height + 10;
      };
      let cut = slotTop != null ? slotTop + drag.height / 2 - 2 : null;
      if (prev && same(prev)) {
        // the last folder before the separator: its slot is a whole tab tall, not the sliver
        // down to the separator
        if (!same(next) && slotTop != null) {
          // Coming up past the separator, the tab lands below the last folder first and goes
          // in once its middle is a little way into the slot (half: a band of a few pixels,
          // so it seemed to drop straight in; a third: so tall it seemed not to go in at all;
          // 4 tenths from below, where it counts as past the separator a fifth of the way in).
          // Leaving downward it stays in until its bottom meets the folder's (any earlier left
          // a tiny gap under the folder).
          const fromBelow = drag.sepTop != null && drag.origin > drag.sepTop;
          const inIt = drag.target?.folder === pf;
          cut = slotTop + drag.height * (fromBelow && !inIt ? 0.4 : 0.5);
        } else {
          const down = leaveDown(next);
          if (down != null) {
            cut = (leaveUp(prev) + down) / 2;
          }
        }
      }
      let folder = null;
      let atEnd = false;
      if (pf && nf === pf && !isFolderStart(next, pf)) {
        folder = pf;
      } else if (pf && cut != null && visualMid < cut && !(drag.folder && isCollapsed(pf))) {
        // (a folder dragged goes in at the end only of an open one: just below a closed
        // one, where a tab goes in, it's beside it, as a folder lost in one it can't see
        // into was hard to get out again, #567)
        folder = pf;
        atEnd = true;
      } else if (nf && !isFolderStart(next, nf)) {
        folder = nf;
      }
      // Between two rows inside the same open folder: that folder, not the list (it went
      // full width though still inside)
      if (!folder && prev && next && same(prev) && same(next)) {
        const holder = (node) => node?.parentElement?.closest?.(FOLDER_SELECTOR) || null;
        let common = holder(prev.node);
        while (common && !common.contains(next.node)) {
          common = holder(common);
        }
        if (common && !isCollapsed(common) && !drag.moving.contains?.(common) && !(drag.folder && !canNest(drag.folder, common))) {
          folder = common;
        }
      }
      // Out past the end of a folder inside another that ends there too: the outer one
      // takes it before the list (it went full width for a moment, still inside)
      if (!folder && pf && cut != null && visualMid >= cut) {
        const outer = pf.parentElement?.closest?.(FOLDER_SELECTOR);
        if (outer && !isCollapsed(outer) && outer.contains(prev.node) && !(next && outer.contains(next.node)) && !drag.moving.contains?.(outer)) {
          const down = same(next) ? leaveDown(next) : null;
          const outerCut = down != null && down > cut ? (cut + down) / 2 : cut + drag.height / 2;
          if (visualMid < outerCut) {
            folder = outer;
            atEnd = true;
          }
        }
      }
      // Between a closed folder's name and the tab it shows: into it at the top (a tab only;
      // the shown tab moves down to make room, or the name up)
      let first = null;
      const shows = (row) => !!row?.head && isFolderEl(row.node) && isCollapsed(row.node) && same(row);
      if (!drag.folder) {
        if (folder === pf && shows(prev) && visualMid < prev.top + (prev.delta || 0) + prev.head + (prev.height - prev.head) / 2) {
          first = "down";
        } else if (!folder && shows(next) && !drag.shifted.has(next.node) && visualMid > next.top + (next.delta || 0) + next.head / 2) {
          folder = next.node;
          first = "up";
        }
        if (first) {
          atEnd = false;
        }
      }
      if (folder && drag.moving.contains?.(folder)) {
        folder = null;
        first = null;
      }
      // a folder goes into another only where Zen allows that deep
      if (drag.folder && folder && !canNest(drag.folder, folder)) {
        folder = null;
        atEnd = false;
      }
      roomAtTop(first ? folder : null, first);

      const crosses = below === !!drag.tab.pinned;

      // A split is always Zia's to place: Zen won't take one across the separator, dropped
      // it outside a closed or empty folder, and went by what's under the pointer (at the
      // top of the list, below the first folder or back where it came from)
      // (and several selected tabs: Firefox placed them by its measure of the list, which the
      // drag had shifted, and two dragged a few rows down went to the end of it)
      const hand = !!(drag.folder || drag.split || folder || pf || (nf && isFolderStart(next, nf)) || crosses || drag.companions);
      // a tap going into or out of a folder (Zen's own are muted during a drag), not for
      // the one it's in as it starts
      if (drag.target && folder !== drag.target.folder) {
        tap();
      }
      drag.target = { folder, atEnd, first: !!first, prev, next, below, sameNext: same(next), slotTop, hand };
      setDropSlot(folder);
    };

    const paintedFolders = new Set();
    // Folders' boxes stretched round the room made for what's dragged: a tab, or
    // (listRoom) an essential brought down into the list, whose folders didn't open
    const paintFolders = (
      { rows, target, pitch, height, skip, outer, moving } =
        { rows: drag.rows, target: drag.target, pitch: drag.pitch, height: drag.height, skip: notARow, outer: drag.folder, moving: drag.moving }
    ) => {
      const vp = viewportRange();
      const folders = new Set(paintedFolders);
      if (target?.folder) {
        for (let f = target.folder; f; f = f.parentElement?.closest?.(FOLDER_SELECTOR)) {
          folders.add(f);
        }
      }
      for (const row of rows) {
        if (!rowNearViewport(row, vp) && row.placedY === undefined) {
          continue;
        }
        const anc = ancestorsOf(row);
        for (let i = 0; i < anc.length; i++) {
          folders.add(anc[i]);
        }
      }
      if (!folders.size) {
        return;
      }
      // Single linear pass to bucket rows for open visible folders instead of O(F * N)
      // nested f.contains() DOM walks on every dragover.
      const openBuckets = new Map();
      for (const f of folders) {
        if (outer && (f === outer || outer.contains(f))) {
          continue;
        }
        if (!(isCollapsed(f) && !f.contains(moving))) {
          openBuckets.set(f, []);
        }
      }
      if (openBuckets.size) {
        for (const row of rows) {
          const anc = ancestorsOf(row);
          for (let i = 0; i < anc.length; i++) {
            const f = anc[i];
            if (row.node !== f) {
              openBuckets.get(f)?.push(row);
            }
          }
        }
      }
      for (const f of folders) {
        if (outer && (f === outer || outer.contains(f))) {
          continue;
        }
        const into = !!target?.folder && (target.folder === f || f.contains(target.folder));
        let top = 0;
        let grow = 0;
        const bucket = openBuckets.get(f);
        if (!bucket) {
          grow = into ? pitch : 0;
          if (into && topRoom?.folder === f && topRoom.key === "up") {
            top = -pitch;
            grow = 0;
          }
        } else {
          const hdr = headerOf(f);
          let origBottom = -Infinity;
          let shownBottom = -Infinity;
          let showsTab = false;
          for (const row of bucket) {
            const slot = slotAfterHeader(row);
            origBottom = Math.max(origBottom, row.top + row.height + slot);
            if (row.node === hdr) {
              top = row.delta || 0;
            }
            if (!skip(row)) {
              const intoThisSlot = slot && into && target.folder === row.node.parentElement;
              shownBottom = Math.max(shownBottom, row.top + (row.delta || 0) + row.height + (intoThisSlot ? 0 : slot));
              showsTab ||= row.node !== hdr;
            }
          }
          if (into && target.slotTop != null) {
            shownBottom = Math.max(shownBottom, target.slotTop + height);
            showsTab = true;
          }
          if (Number.isFinite(origBottom) && Number.isFinite(shownBottom)) {
            grow = shownBottom - origBottom;
          }
          // closed, its open tab dragged out, it loses the padding below that tab too
          // (chrome.css): the box closed up less that and snapped the rest on the drop
          if (isCollapsed(f) && !showsTab) {
            grow -= parseFloat(getComputedStyle(f).getPropertyValue("--zia-folder-inner-gap")) || 0;
          }
        }
        const rTop = Math.round(top);
        const rGrow = Math.round(grow);
        // Never set inherited --zia-drag-bg-* custom properties on untouched folders:
        // clearing them in settle() otherwise forces Gecko to restyle every pinned tab
        // inside every folder in the active workspace.
        if (!rTop && !rGrow && !paintedFolders.has(f)) {
          continue;
        }
        if (f.ziaBgTop === rTop && f.ziaBgGrow === rGrow && paintedFolders.has(f)) {
          continue;
        }
        f.ziaBgTop = rTop;
        f.ziaBgGrow = rGrow;
        f.style.setProperty("--zia-drag-bg-top", `${rTop}px`);
        f.style.setProperty("--zia-drag-bg-grow", `${rGrow}px`);
        if (!f.hasAttribute("zia-bg-shift")) {
          f.setAttribute("zia-bg-shift", "true");
        }
        paintedFolders.add(f);
      }
    };

    const clearFolderPaint = () => {
      if (topRoom) {
        const { node } = topRoom;
        topRoom = null;
        node.style.removeProperty("translate");
        setTimeout(() => node.style.removeProperty("transition"), 200);
      }
      for (const f of paintedFolders) {
        f.ziaBgTop = undefined;
        f.ziaBgGrow = undefined;
        f.removeAttribute("zia-bg-shift");
        f.style.removeProperty("--zia-drag-bg-top");
        f.style.removeProperty("--zia-drag-bg-grow");
      }
      paintedFolders.clear();
    };

    const FOLDER_TAB_INSET = { start: 14.5, end: 5 };
    const bgOf = (tab) => tab?.querySelector?.(":scope > .tab-stack > .tab-background");
    const contentOf = (tab) => tab?.querySelector?.(":scope > .tab-stack > .tab-content");
    const showing = (tab) => {
      if (tab?.visible === false || tab?.checkVisibility?.({ opacityProperty: true, visibilityProperty: true }) === false) {
        return null;
      }
      const bg = bgOf(tab);
      const box = bg?.getBoundingClientRect();
      return box && box.width > 20 && box.height > 8 ? box : null;
    };
    const folderBox = (folder) => {
      const box = folder.getBoundingClientRect();
      const before = getComputedStyle(folder, "::before");
      return { left: box.left + (parseFloat(before.left) || 0), right: box.right - (parseFloat(before.right) || 0) };
    };
    const sampleTab = (inside) =>
      [...(inside?.tabs || gBrowser.visibleTabs)].find(
        (tab) => tab !== drag?.tab && !tab.hasAttribute("zen-essential") && !tab.hasAttribute("zen-empty-tab") && showing(tab) &&
          (inside ? true : !tab.group || tab.group.hasAttribute("split-view-group") ? !inside : true)
      );
    const widthFor = (folder) => {
      if (folder) {
        const own = sampleTab(folder);
        if (own && own.group === folder) {
          return showing(own);
        }
        let inset = FOLDER_TAB_INSET;
        const other = [...gBrowser.visibleTabs].find(
          (tab) => tab !== drag?.tab && tab.group && isFolderEl(tab.group) && !tab.group.group && showing(tab)
        );
        if (other) {
          const box = showing(other);
          const fb = folderBox(other.group);
          inset = { start: box.left - fb.left, end: fb.right - box.right };
        }
        const fb = folderBox(folder);
        return { left: fb.left + inset.start, right: fb.right - inset.end };
      }
      const plain = [...gBrowser.visibleTabs].find(
        (tab) => tab !== drag?.tab && !tab.group && !tab.hasAttribute("zen-essential") && !tab.hasAttribute("zen-empty-tab") && showing(tab)
      );
      if (plain) {
        return showing(plain);
      }
      const anyFolder = document.querySelector("#tabbrowser-tabs zen-folder");
      return anyFolder ? folderBox(anyFolder) : null;
    };

    // A dragged folder narrows the same way over a folder it would go into, to the
    // width of folders already inside one (its margins, eased)
    const morphFolderWidth = (into) => {
      const moving = drag.folder;
      const key = into || "plain";
      if (drag.widthKey === key) {
        return;
      }
      drag.widthKey = key;
      if (!drag.folderBase) {
        const style = getComputedStyle(moving);
        drag.folderBase = {
          box: folderBox(moving),
          start: parseFloat(style.marginInlineStart) || 0,
          end: parseFloat(style.marginInlineEnd) || 0,
        };
      }
      const base = drag.folderBase;
      // (back among the rows it started in, it's its own width again)
      const startedIn = moving.parentElement?.closest?.(FOLDER_SELECTOR) || null;
      const want = into || startedIn ? widthFor(into) : null;
      let start = want ? want.left - base.box.left : 0;
      let end = want ? base.box.right - want.right : 0;
      if (Math.abs(start) > 60 || Math.abs(end) > 60) {
        start = 0;
        end = 0;
      }
      moving.setAttribute("zia-morph-folder", "true");
      // eased frame by frame (the drag's own rules turn transitions off)
      const from = drag.folderShown || { start: base.start, end: base.end };
      const to = { start: base.start + start, end: base.end + end };
      const began = performance.now();
      const id = (drag.folderMorphId = (drag.folderMorphId || 0) + 1);
      const draw = (at) => {
        moving.style.setProperty("margin-inline-start", `${at.start}px`, "important");
        moving.style.setProperty("margin-inline-end", `${at.end}px`, "important");
        if (drag) {
          drag.folderShown = at;
        }
      };
      const step = (now) => {
        if (!drag || drag.folder !== moving || drag.folderMorphId !== id || !moving.hasAttribute("zia-morph-folder")) {
          return;
        }
        const t = Math.min(1, (now - began) / 140);
        const k = 1 - Math.pow(1 - t, 3);
        draw({ start: from.start + (to.start - from.start) * k, end: from.end + (to.end - from.end) * k });
        if (t < 1) {
          requestAnimationFrame(step);
        }
      };
      requestAnimationFrame(step);
    };
    const unmorphFolder = (folder) => {
      if (!folder?.hasAttribute?.("zia-morph-folder")) {
        return;
      }
      folder.removeAttribute("zia-morph-folder");
      for (const name of ["margin-inline-start", "margin-inline-end"]) {
        folder.style.removeProperty(name);
      }
    };

    const morphWidth = (folder) => {
      if (drag.folder) {
        morphFolderWidth(folder);
        return;
      }
      const key = folder || "plain";
      // (out of a folder inside another into none waits a moment: passing to the outer
      // one it counted as in none for a sliver and went full width in between)
      if (key !== "plain" || drag.widthKey === "plain") {
        clearTimeout(drag.widthTimer);
        drag.widthTimer = 0;
      } else if (!drag.widthGo && drag.widthKey && drag.widthKey !== "plain" && drag.widthKey.parentElement?.closest?.(FOLDER_SELECTOR)) {
        if (!drag.widthTimer) {
          const current = drag;
          drag.widthTimer = setTimeout(() => {
            if (drag !== current) {
              return;
            }
            drag.widthTimer = 0;
            drag.widthGo = true;
            morphWidth(null);
            drag.widthGo = false;
          }, 200);
        }
        return;
      }
      if (drag.widthKey === key || !drag.bg) {
        return;
      }
      drag.widthKey = key;
      const want = widthFor(folder);
      let start = want ? want.left - drag.bgBox.left : 0;
      let end = want ? drag.bgBox.right - want.right : 0;
      if (Math.abs(start) > 40 || Math.abs(end) > 40) {
        start = 0;
        end = 0;
      }
      const tab = drag.split || drag.tab;
      tab.style.setProperty("--zia-morph-bg-start", `${drag.bgBase.start + start}px`);
      tab.style.setProperty("--zia-morph-bg-end", `${drag.bgBase.end + end}px`);
      tab.style.setProperty("--zia-morph-content-start", `${drag.contentBase.start + start}px`);
      tab.style.setProperty("--zia-morph-content-end", `${drag.contentBase.end + end}px`);
      tab.setAttribute("zia-morph", "true");
    };

    // Dropped, its narrower look goes straight to the row's own and the landing glide
    // starts from there: eased while the glide moved the row the other way (a folder's
    // indent changing), the two didn't cancel and it bulged sideways. Only a width that
    // differs from the one it was let go at eases, by its right edge.
    const MORPH_PROPS = ["--zia-morph-bg-start", "--zia-morph-bg-end", "--zia-morph-content-start", "--zia-morph-content-end"];
    // a dropped tab and, if it's in a split, the split: whichever wears the look
    const morphNodes = (tab) => [tab, tab?.group?.hasAttribute?.("split-view-group") ? tab.group : null];
    const settleDroppedWidth = (tab, width) => {
      const node = morphNodes(tab).find((n) => n?.hasAttribute?.("zia-morph"));
      if (!node) {
        return;
      }
      const split = node.localName === "tab-group";
      const box = split ? node.querySelector(":scope > .tab-group-container") : node.querySelector(".tab-background");
      const content = split ? null : node.querySelector(".tab-content");
      node.setAttribute("zia-morph-done", "true");
      node.removeAttribute("zia-morph");
      for (const name of MORPH_PROPS) {
        node.style.removeProperty(name);
      }
      const own = box?.getBoundingClientRect();
      const off = own && width > 0 ? own.width - width : 0;
      if (Math.abs(off) >= 0.5 && Math.abs(off) < 60) {
        const bs = getComputedStyle(box);
        const cs = content ? getComputedStyle(content) : null;
        node.style.setProperty("--zia-morph-bg-start", bs.marginInlineStart);
        node.style.setProperty("--zia-morph-bg-end", `${(parseFloat(bs.marginInlineEnd) || 0) + off}px`);
        if (cs) {
          node.style.setProperty("--zia-morph-content-start", cs.marginInlineStart);
          node.style.setProperty("--zia-morph-content-end", `${(parseFloat(cs.marginInlineEnd) || 0) + off}px`);
        }
        node.setAttribute("zia-morph", "true");
        box.getBoundingClientRect();
        node.removeAttribute("zia-morph-done");
        easeOutWidth(tab);
        return;
      }
      box?.getBoundingClientRect();
      node.removeAttribute("zia-morph-done");
    };

    const easeOutWidth = (tab) => {
      for (const node of morphNodes(tab)) {
        if (!node?.hasAttribute?.("zia-morph")) {
          continue;
        }
        node.setAttribute("zia-morph-out", "true");
        node.removeAttribute("zia-morph");
        for (const name of MORPH_PROPS) {
          node.style.removeProperty(name);
        }
        clearTimeout(node.ziaMorphOutTimer);
        node.ziaMorphOutTimer = setTimeout(() => node.removeAttribute("zia-morph-out"), 450);
      }
    };

    const newTabOnTop = () => Services.prefs.getBoolPref("zen.view.show-newtab-button-top", false);
    const newTabButton = () =>
      window.gZenWorkspaces?.activeWorkspaceElement?.newTabButton ||
      document.querySelector("#tabs-newtab-button, #vertical-tabs-newtab-button");

    let lastTap = 0;
    // Zia's own tap. Only if haptics are on in Zen; while a drag has them
    // muted, they're let through for just this one.
    const tap = () => {
      const muted = hapticsWereOn !== null;
      if (muted ? !hapticsWereOn : !Services.prefs.getBoolPref(HAPTIC_PREF, true)) {
        return;
      }
      const now = Date.now();
      if (now - lastTap < 140) {
        return;
      }
      lastTap = now;
      try {
        if (muted) {
          Services.prefs.setBoolPref(HAPTIC_PREF, true);
        }
        zenHaptic?.();
      } catch (err) {
        noteError("tab dragging: tap", err);
      } finally {
        if (muted) {
          Services.prefs.setBoolPref(HAPTIC_PREF, false);
        }
      }
    };

    const placeSep = (sepDelta) => {
      const sep = currentSeparator();
      if (sep && drag.sepDelta !== sepDelta) {
        drag.sepDelta = sepDelta;
        drag.sepShownY = sepDelta;
        place(sep, sepDelta, false);
        const button = newTabOnTop() ? newTabButton() : null;
        if (button) {
          place(button, sepDelta, false);
        }
      }
    };

    // A dragged folder whose height changed since the list was measured (it shut after
    // the drag began): measured again, or rows moved by the old height and it dropped wrong
    const remeasureFolderDrag = (folder) => {
      const strip = document.getElementById("tabbrowser-tabs");
      // measured where they sit, not partway through sliding back
      strip?.setAttribute("zia-measuring", "true");
      for (const row of drag.rows) {
        if (row.node !== folder && !folder.contains(row.node)) {
          if (row.placedY !== undefined || moved.has(row.node)) {
            place(row.node, 0, false);
            row.placedY = 0;
          }
          row.delta = 0;
          row.shownY = 0;
        }
      }
      placeSep(0);
      const kept = folder.style.getPropertyValue("transform");
      const keptPriority = folder.style.getPropertyPriority("transform");
      folder.style.removeProperty("transform");
      // (a real layout read first: the measuring below reads it unflushed)
      folder.getBoundingClientRect();
      const rows = measureRows(null);
      const box = layoutTop(folder);
      folder.style.setProperty("transform", kept, keptPriority);
      strip?.removeAttribute("zia-measuring");
      const mine = rows.find((row) => row.node === folder || folder.contains(row.node));
      const sep = currentSeparator();
      let firstTop = Infinity;
      for (const row of rows) {
        if (row.top < firstTop) {
          firstTop = row.top;
        }
      }
      drag.rows = rows;
      drag.firstTop = Number.isFinite(firstTop) ? firstTop : null;
      drag.origin = box.top;
      drag.height = box.height;
      drag.pitch = box.height;
      drag.index = mine?.index ?? drag.index;
      drag.shifted = new Set();
      drag.sepTop = sep ? sep.getBoundingClientRect().top : null;
    };

    const apply = (dy) => {
      const moving = drag?.moving;
      if (!moving?.isConnected || !drag.rows) {
        return;
      }
      appliedDy = dy;
      const vp = viewportRange();
      if (drag.folder && !drag.essentials && Math.abs(boundsOf(drag.folder).height - drag.height) > 3) {
        remeasureFolderDrag(drag.folder);
      }
      // A tab group stays on its side of the separator, stopping there (Zen folders live
      // above it, and a group taken across landed among the pinned ones, #567)
      if (drag.group && drag.sepTop != null) {
        dy = drag.origin > drag.sepTop ? Math.max(dy, drag.sepTop + 1 - drag.origin) : Math.min(dy, drag.sepTop - 1 - drag.height - drag.origin);
      }
      const visualMid = drag.origin + dy + drag.height / 2;
      place(moving, dy, true);

      // New Tab at the foot of the list, when the list closes up (only if the
      // row taken out was above it)
      const shiftNewTab = (by) => {
        if (newTabOnTop()) {
          return;
        }
        const button = newTabButton();
        if (!button) {
          return;
        }
        drag.newTabTop ??= boundsOf(button).top;
        const want = by && drag.origin < drag.newTabTop ? by : 0;
        if ((drag.newTabShift || 0) !== want) {
          drag.newTabShift = want;
          place(button, want, false);
        }
      };
      // over the essentials (a tab or a split): the list closes up behind it
      if (drag.essentials || drag.splitEssential) {
        for (const row of drag.rows) {
          if (notARow(row)) {
            continue;
          }
          const gone = row.index > drag.index;
          if (gone) {
            drag.shifted.add(row.node);
          } else {
            drag.shifted.delete(row.node);
          }
          const delta = gone ? -drag.pitch : 0;
          row.delta = delta;
          row.shownY = delta;
          syncRowPlacement(row, delta, vp);
        }
        if (drag.sepTop != null) {
          placeSep(drag.origin > drag.sepTop ? 0 : -drag.pitch);
        }
        // (New Tab under the list too: it stayed, leaving a gap above it
        // until the drop)
        shiftNewTab(-drag.pitch);
        drag.target = null;
        setDropSlot(null);
        takeEmptySlot(vp);
        paintFolders();
        return;
      }

      shiftNewTab(0);
      let rowsMoved = false;
      for (const row of drag.rows) {
        if (notARow(row)) {
          continue;
        }
        const was = drag.shifted.has(row.node);
        let shift = false;
        // (a closed folder showing a tab moves aside only once the tab is
        // past its name: over the tab it shows, the tab goes in above it)
        if (row.index > drag.index) {
          shift = visualMid > row.top + (row.head || 0) + (was ? -10 : 8);
        } else if (row.index < drag.index) {
          shift = visualMid < row.top + (row.head || row.height) - (was ? -10 : 8);
        }
        if (shift) {
          drag.shifted.add(row.node);
        } else {
          drag.shifted.delete(row.node);
        }
        const delta = shift ? (row.index > drag.index ? -drag.pitch : drag.pitch) : 0;
        if (row.delta !== delta) {
          row.delta = delta;
          row.shownY = delta;
          rowsMoved = true;
        }
        syncRowPlacement(row, delta, vp);
      }
      if (drag.sepTop != null && !drag.group) {
        const startedBelow = drag.origin > drag.sepTop;
        let sepDelta = 0;
        // Coming up from below, it's over the separator a fifth of the way into the space that
        // opens (halfway, the gap under the last folder came first and it went in still in the
        // space made for it); back down, just past that point with a few pixels' give.
        const upTo = drag.sepTop + drag.pitch * 0.8 + (drag.sepDelta ? 4 : 0);
        if (startedBelow && visualMid < upTo) {
          sepDelta = drag.pitch;
        } else if (!startedBelow && visualMid > drag.sepTop + 2) {
          sepDelta = -drag.pitch;
        }
        // crossing the separator taps like a row moving does
        if (drag.sepDelta !== sepDelta && (drag.sepDelta || sepDelta)) {
          rowsMoved = true;
        }
        placeSep(sepDelta);
      }
      if (rowsMoved) {
        tap();
      }
      updateTarget(visualMid);
      takeEmptySlot(vp);
      paintFolders();
      morphWidth(drag.target?.folder || null);
    };

    // Dropping into an open empty folder uses its slot as the tab's room: rows after the
    // folder move up by the slot's height too, and the slot fades (chrome.css).
    const takeEmptySlot = (vp = viewportRange()) => {
      const folder = drag.target?.folder;
      const pitch = slotPitchOf(folder);
      if (!pitch && !drag.hadEmptySlotPitch) {
        return;
      }
      drag.hadEmptySlotPitch = !!pitch;
      const headerRow = pitch ? drag.rows.find((row) => row.node === headerOf(folder)) : null;
      const after = (row) => !!headerRow && row.index > headerRow.index && !folder.contains(row.node);
      for (const row of drag.rows) {
        if (notARow(row)) {
          continue;
        }
        const want = (row.delta || 0) + (after(row) ? -pitch : 0);
        row.shownY = want;
        syncRowPlacement(row, want, vp);
      }
      const sep = currentSeparator();
      if (sep && drag.sepTop != null) {
        const sepAfter = !!headerRow && drag.sepTop > headerRow.top;
        const want = (drag.sepDelta || 0) + (sepAfter ? -pitch : 0);
        if ((drag.sepShownY ?? drag.sepDelta ?? 0) !== want) {
          place(sep, want, false);
          const button = newTabOnTop() ? newTabButton() : null;
          if (button) {
            place(button, want, false);
          }
        }
        drag.sepShownY = want;
      }
    };

    const pinFor = (tab, pinned) => {
      try {
        if (pinned && !tab.pinned) {
          gBrowser.pinTab(tab);
        } else if (!pinned && tab.pinned) {
          gBrowser.unpinTab(tab);
        }
      } catch (err) {
        noteError("tab dragging: pinFor", err);
      }
    };

    const placeBefore = (tab, before) => {
      if (!tab || !before?.parentNode || tab === before) {
        return;
      }
      try {
        if (typeof gBrowser.moveTabBefore === "function" && (gBrowser.isTab(before) || isFolderEl(before) || before.localName === "tab-group")) {
          gBrowser.moveTabBefore(tab, before);
        }
      } catch (err) {
        noteError("tab dragging: placeBefore", err);
      }
      if (tab.nextElementSibling !== before) {
        try {
          // (a tab only: a split's own group is the split itself)
          if (gBrowser.isTab(tab) && tab.group && !before.closest?.("tab-group")) {
            gBrowser.ungroupTab?.(tab);
          }
        } catch (err) {
          noteError("tab dragging: placeBefore (2)", err);
        }
        before.parentNode.insertBefore(tab, before);
      }
    };

    const placeAfter = (tab, after) => {
      try {
        gBrowser.moveTabAfter(tab, after);
      } catch (err) {
        noteError("tab dragging: placeAfter", err);
      }
      if (after.nextElementSibling !== tab) {
        after.after(tab);
      }
    };

    // The row a drop into a folder goes before, as one of the folder's own
    // (none at its end, or when it's closed)
    const nextInFolder = (folder, box, target) => {
      let next = !target.atEnd && !isCollapsed(folder) && target.next && folder.contains(target.next.node) ? target.next.node : null;
      while (next && next.parentElement !== box) {
        next = next.parentElement;
      }
      return next;
    };

    // A split let go in a folder goes where it was shown (beside the hidden tab Zen
    // keeps in an empty one), and a closed folder shuts on it again
    const splitIntoFolder = (split, folder, target) => {
      folder.removeAttribute("zia-drop-slot");
      const box = folder.querySelector(":scope > .tab-group-container");
      if (!box) {
        return;
      }
      const items = [...box.children].filter(
        (item) => item !== split && ((gBrowser.isTab(item) && !item.hasAttribute("zen-empty-tab")) || isFolderEl(item) || item.localName === "tab-group")
      );
      // (a closed folder is marked as showing a tab before the split goes in,
      // as for a tab: with the open tab in the split, Zen opened the folder)
      const shut = isCollapsed(folder);
      const selected = [...split.tabs].some((t) => t.selected);
      const hadActive = folder.hasAttribute("has-active");
      if (shut && !hadActive) {
        folder.setAttribute("has-active", "true");
        folder.activeTabs = [];
      }
      let next = nextInFolder(folder, box, target);
      if (target.first && items.length) {
        next = items[0];
      }
      if (next && next !== split) {
        placeBefore(split, next);
      } else if (items.length) {
        placeAfter(split, items.at(-1));
      } else {
        const empty = box.querySelector(":scope > .tabbrowser-tab[zen-empty-tab]");
        if (empty) {
          placeAfter(split, empty);
        }
      }
      if (split.parentElement !== box) {
        box.appendChild(split);
      }
      if (!shut) {
        return;
      }
      if (!hadActive && !selected) {
        folder.removeAttribute("has-active");
        folder.activeTabs = [];
      }
      try {
        if (!isCollapsed(folder)) {
          folder.collapsed = true;
        } else if (selected) {
          const open = [...split.tabs].filter((t) => t.selected);
          if (!showOpenTabShut(folder, open)) {
            window.gZenFolders?.animateSelect?.(folder);
          }
        } else {
          window.gZenFolders?.on_TabGroupCollapse?.({ target: folder });
        }
      } catch (err) {
        noteError("tab dragging: split into a closed folder", err);
      }
      jumpToEnd(folder);
    };

    // Several selected tabs let go together: the others (folded into the dragged one) land
    // beside it in the order they had, as Firefox lays out a multiple drop. Firefox's own
    // drop placed them by its measure of the list, which Zia's drag had moved, so they
    // went to its end.
    const finishDrop = (tab, target, party = null) => {
      placeDropped(tab, target);
      const at = party?.indexOf(tab) ?? -1;
      if (at < 0 || !tab.isConnected || tab.group?.hasAttribute("split-view-group")) {
        return;
      }
      const pinned = !target.below;
      let anchor = tab;
      for (const other of party.slice(at + 1)) {
        pinFor(other, pinned);
        placeAfter(other, anchor);
        anchor = other;
      }
      anchor = tab;
      for (const other of party.slice(0, at).reverse()) {
        pinFor(other, pinned);
        placeBefore(other, anchor);
        anchor = other;
      }
    };

    const placeDropped = (tab, target) => {
      if (!tab?.isConnected) {
        return;
      }
      // A split crossing the separator: both its tabs pinned (or not), then
      // the split as a whole goes to the spot
      const split = tab.group?.hasAttribute("split-view-group") ? tab.group : null;
      if (split) {
        for (const t of [...split.tabs]) {
          pinFor(t, !target.below);
        }
        // (read after pinning, which can give the split a new group)
        const group = tab.group || split;
        const folder = target.folder?.isConnected && !split.contains(target.folder) ? target.folder : null;
        if (folder) {
          splitIntoFolder(split, folder, target);
          return;
        }
        if (target.next && target.sameNext) {
          placeBefore(group, topLevel(target.next));
        } else if (!target.below && currentSeparator()) {
          placeBefore(group, currentSeparator());
        } else {
          try {
            gBrowser.moveTabToEnd?.(group);
          } catch (err) {
            noteError("tab dragging: finishDrop (split)", err);
          }
        }
        return;
      }
      if (target.below && tab.group && !tab.group.hasAttribute("split-view-group")) {
        try {
          gBrowser.ungroupTab?.(tab);
        } catch (err) {
          noteError("tab dragging: finishDrop", err);
        }
      }
      pinFor(tab, !target.below);
      const folder = target.folder;
      if (folder && isCollapsed(folder)) {
        parkInFolder(tab, folder, target.first);
        return;
      }
      if (folder && target.atEnd) {
        const last = target.prev?.item;
        // (a tab of this folder's own: the row above can be in a folder
        // inside it, which the tab isn't going into)
        if (last && gBrowser.isTab(last) && last.group === folder) {
          placeAfter(tab, last);
        } else {
          folder.addTabs?.([tab]);
        }
        return;
      }
      if (target.next && target.sameNext) {
        placeBefore(tab, topLevel(target.next));
        return;
      }
      if (target.below) {
        try {
          gBrowser.moveTabToEnd?.(tab);
        } catch (err) {
          noteError("tab dragging: finishDrop (2)", err);
        }
        return;
      }
      const sep = currentSeparator();
      if (sep) {
        placeBefore(tab, sep);
      }
    };

    // Zen drops a folder by what's under the pointer, often a closed folder it then nests
    // it in: straight after, it's put where Zia showed it, never inside another folder.
    // (canNest: Zen's own limit on how deep folders go)
    const canNest = (folder, into) => {
      try {
        const inside = into.querySelector(":scope > .tab-group-container > .tabbrowser-tab") || into.labelElement || into;
        return window.gZenFolders?.canDropElement?.(folder, inside) ?? true;
      } catch (err) {
        return true;
      }
    };
    const outermostRow = (node) => {
      let row = topLevel({ node });
      for (let up = row.parentElement?.closest?.(FOLDER_SELECTOR); up; up = up.parentElement?.closest?.(FOLDER_SELECTOR)) {
        row = up;
      }
      return row;
    };
    const finishFolderDrop = (folder, target) => {
      if (!folder?.isConnected || !target) {
        return;
      }
      const nestedIn = folder.parentElement?.closest?.(FOLDER_SELECTOR) || null;
      // (the folder it comes out of, emptied, shuts itself: without the bounce, as when a
      // tab is taken out, or the line below jolted)
      if (nestedIn) {
        nestedIn.ziaLentUntil = Date.now() + 800;
      }
      const into = target.folder?.isConnected && target.folder !== folder && !folder.contains(target.folder) ? target.folder : null;
      if (into) {
        // (no longer empty: its slot went only on the next frame, and the folder opened
        // round both, twice the room, for a moment)
        into.removeAttribute("zia-empty");
        if (isCollapsed(into)) {
          into.ziaDroppedUntil = Date.now() + 500;
        }
        // Dropped where Zia showed it inside a folder: there, before the row
        // it was shown above (at the end, if none or the folder is closed)
        const box = into.querySelector(":scope > .tab-group-container");
        const next = nextInFolder(into, box, target);
        if (next && next !== folder) {
          placeBefore(folder, next);
        } else if (box) {
          const last = [...box.children].reverse().find((item) => item !== folder && (gBrowser.isTab(item) || isFolderEl(item)));
          if (last) {
            placeAfter(folder, last);
          }
          if (folder.parentElement !== box) {
            box.appendChild(folder);
          }
        }
        // a closed one keeps showing only its open tab
        if (isCollapsed(into)) {
          try {
            window.gZenFolders?.on_TabGroupCollapse?.({ target: into });
          } catch (err) {
            noteError("tab dragging: folder into a closed folder", err);
          }
          jumpToEnd(into);
        }
      } else {
        const group = isTabGroup(folder);
        const next = target.next && target.sameNext && (group || !target.below) ? outermostRow(target.next.node) : null;
        if (next && next !== folder && !folder.contains(next)) {
          placeBefore(folder, next);
        } else if (group) {
          // (a group let go below the last row: the end of its own section)
          const section = folder.closest(".zen-workspace-tabs-section") || folder.parentElement;
          const last = [...section.children].reverse().find((item) => item !== folder && !item.hasAttribute?.("zen-empty-tab") && (gBrowser.isTab(item) || isFolderEl(item)));
          if (last && last.nextElementSibling !== folder) {
            placeAfter(folder, last);
          }
        } else if (currentSeparator()) {
          placeBefore(folder, currentSeparator());
        }
        if (folder.parentElement?.closest?.(FOLDER_SELECTOR)) {
          console.warn("[Zia] The dropped folder is still inside another folder");
        }
      }
      // a closed folder it was taken back out of fits its new contents
      if (nestedIn && nestedIn !== folder.parentElement?.closest?.(FOLDER_SELECTOR) && isCollapsed(nestedIn)) {
        try {
          window.gZenFolders?.on_TabGroupCollapse?.({ target: nestedIn });
        } catch (err) {
          noteError("tab dragging: refold folder", err);
        }
      }
    };

    // A folder's animations straight to their last moment (not past it:
    // Zen only leaves its end styles once they've finished)
    const jumpToEnd = (folder) => {
      for (const anim of folder.getAnimations?.({ subtree: true }) || []) {
        try {
          const end = anim.effect?.getComputedTiming?.().endTime;
          if (anim.id !== "zia-land" && end > 1) {
            anim.currentTime = end - 1;
          }
        } catch (err) {
          noteError("tab dragging: folder animations", err);
        }
      }
    };

    // A closed folder showing the open tab just put in. Zen does it (animateSelect) unless
    // every tab in the folder is the open one: then it opened the folder, flashing open and
    // shut, so it's laid out here as Zen would. False when Zen's own way is fine.
    const showOpenTabShut = (folder, open) => {
      const zen = window.gZenFolders;
      const others = (folder.tabs || []).filter(
        (t) => !t.hasAttribute("zen-empty-tab") && !open.includes(t) && !(t.group?.hasAttribute?.("split-view-group") && open.some((o) => o.group === t.group))
      );
      if (others.length || !zen?.setFolderIndentation || folder.group) {
        return false;
      }
      folder.setAttribute("has-active", "true");
      folder.activeTabs = open;
      const container = folder.groupContainer || folder.querySelector(":scope > .tab-group-container");
      container?.removeAttribute("hidden");
      const start = folder.groupStartElement;
      if (start) {
        start.style.marginTop = "0px";
      }
      for (const tab of open) {
        zen.setFolderIndentation([tab], folder, true, false);
      }
      return true;
    };

    const parkInFolder = (tab, folder, first = false) => {
      folder?.removeAttribute("zia-drop-slot");
      if (!tab || !folder) {
        return;
      }
      if (!folder.contains(tab)) {
        const hadActive = folder.hasAttribute("has-active");
        if (!hadActive) {
          folder.setAttribute("has-active", "true");
          folder.activeTabs = [];
        }
        try {
          folder.addTabs?.([tab]);
        } catch (err) {
          console.error("[Zia] Could not add the tab to the folder:", err);
        }
        if (!hadActive && !tab.selected) {
          folder.removeAttribute("has-active");
          folder.activeTabs = [];
        }
      }
      // (let go between its name and the tab it shows: first in it)
      if (first) {
        const container = folder.querySelector(":scope > .tab-group-container");
        const head = [...(container?.children || [])].find(
          (el) => el !== tab && (gBrowser.isTab(el) || isFolderEl(el) || el.localName === "tab-group")
        );
        if (head) {
          placeBefore(tab, head);
        }
      }
      try {
        if (!isCollapsed(folder)) {
          folder.collapsed = true;
        } else if (tab.selected) {
          if (!showOpenTabShut(folder, [tab])) {
            window.gZenFolders?.animateSelect?.(folder);
          }
        } else {
          window.gZenFolders?.on_TabGroupCollapse?.({ target: folder });
        }
      } catch (err) {
        console.error("[Zia] Could not settle the folder:", err);
      }
      // Zen slides the folder's list down into place, so the tab just dropped blinked out
      // and slid in from above: it's where it landed already
      jumpToEnd(folder);
    };

    let proxy = null;
    let proxyLeaveTimer = 0;
    let landingTab = null;
    let essentialDirty = false;
    const PROXY_MS = 140;
    // (back into a row quicker than it became a tile: as long, it lagged)
    const PROXY_BACK_MS = 100;

    // A drag's copies are clones of the tab, so Zen could take one for a real tab: taking
    // an essential out mid-drag, it moved the copy into the list and put it back after the
    // drop (a duplicate row). A copy is live until removed; one put back after is taken out.
    const liveCopies = new WeakSet();
    // Once in the list the copy was in the browser's cached tabs, which a removal doesn't
    // refresh: closing the selected tab then picked the copy, failed, and wouldn't close
    const dropCopy = (node) => {
      const inTabStrip = !!node.closest?.("#tabbrowser-tabs");
      liveCopies.delete(node);
      if (node.ziaPlacementGuard) {
        node.ziaPlacementGuard.disconnect();
        node.ziaPlacementGuard = null;
      }
      Element.prototype.remove.call(node);
      if (inTabStrip) {
        try {
          gBrowser.tabContainer._invalidateCachedTabs?.();
          gBrowser.tabContainer._invalidateCachedVisibleTabs?.();
        } catch (err) {
          noteError("tab dragging: forget the copy", err);
        }
      }
    };
    const trackCopy = (node) => {
      liveCopies.add(node);
      node.remove = function () {
        dropCopy(this);
      };
      return node;
    };
    // A floating copy of a tab, without the drag's own marks on it (among
    // them what a drop just before left: a lock that pins position, so the
    // copy stuck where it started and the drag was trapped)
    const cloneCopy = (tab) => {
      const copy = trackCopy(tab.cloneNode(true));
      copy.removeAttribute("id");
      for (const name of [
        "dragtarget", "pending-drag", "multiselected", "zen-pinned-changed", "folder-active", "zen-folder-active",
        "zia-drop-lock", "zia-landing", "zia-hover-held", "zia-held-pinned", "zia-shift", "zia-dragging", "zia-to-essential",
      ]) {
        copy.removeAttribute(name);
      }
      copy.setAttribute("zia-essential-proxy", "true");
      essentialDirty = true;
      floatCopy(copy);
      return copy;
    };
    // its size eased (the drag's own rules turn transitions off)
    const easeSize = (node, ms) =>
      node.style.setProperty(
        "transition",
        ["width", "height", "min-width", "max-width", "min-height", "max-height"].map((name) => `${name} ${ms}ms ease-out`).join(", "),
        "important"
      );
    // a copy floating over everything, positioned via GPU-composited translate3d
    // from its middle so every mousemove avoids layout reflows
    const setCopyPos = (node, x, y) => {
      const rx = Math.round(x);
      const ry = Math.round(y);
      if (node.ziaPosX === rx && node.ziaPosY === ry) {
        return;
      }
      node.ziaPosX = rx;
      node.ziaPosY = ry;
      node.style.setProperty("transform", `translate3d(${rx}px, ${ry}px, 0)`, "important");
    };
    const floatCopy = (node) => {
      node.style.cssText = "";
      node.ziaPosX = NaN;
      node.ziaPosY = NaN;
      node.ziaW = NaN;
      node.ziaH = NaN;
      for (const [name, value] of [
        ["position", "fixed"],
        ["left", "0"],
        ["top", "0"],
        ["margin", "0"],
        ["z-index", "2147483646"],
        ["pointer-events", "none"],
        ["translate", "-50% -50%"],
        ["will-change", "transform"],
      ]) {
        node.style.setProperty(name, value, "important");
      }
    };

    let roomFor = null;
    const makeRoom = (container) => {
      if (roomFor === container) {
        return;
      }
      roomFor?.removeAttribute("zia-make-room");
      roomFor = container || null;
      if (roomFor) {
        roomFor.style.setProperty("--zia-room", `${Math.round(tileSize().height + 8)}px`);
        roomFor.setAttribute("zia-make-room", "true");
      }
    };

    const canBeEssential = (tab) => {
      try {
        return window.gZenPinnedTabManager?.canEssentialBeAdded?.(tab) ?? true;
      } catch (err) {
        return false;
      }
    };

    const tileSize = (forIncoming = false) => {
      const usable = (el) => {
        const box = el?.isConnected ? window.windowUtils.getBoundsWithoutFlushing(el) : null;
        return box && box.width > 8 && box.height > 8 ? box : null;
      };

      const ownGrid = window.gZenWorkspaces?.getCurrentEssentialsContainer?.();
      const grid = ownGrid || document.getElementById("zen-essentials");
      const realTiles = [...(grid || document).querySelectorAll(".tabbrowser-tab[zen-essential]:not([zia-essential-proxy])")].filter(
        (tile) => usable(tile)
      );
      const real = realTiles[0] || null;
      const realBox = usable(real);
      const rootStyle = getComputedStyle(root);
      const essH = parseFloat(rootStyle.getPropertyValue("--zia-essential-height")) || 41;
      const minW = parseFloat(rootStyle.getPropertyValue("--zia-essential-min-width")) || 54;
      const bg = realBox ? usable(real.querySelector(".tab-background")) || realBox : null;
      const stack = realBox ? usable(real.querySelector(".tab-stack")) || realBox : null;
      const half = realBox
        ? usable(
            (grid || document).querySelector(".tabbrowser-tab[zen-essential][zia-split-tile]:not([zia-essential-proxy]) .zia-split-half")
          )
        : null;
      const bgInset = realBox && bg ? Math.max(0, realBox.width - bg.width) : 4;
      const height = bg ? bg.height : essH;
      const cellHeight = realBox ? realBox.height : essH + 4;
      const stackHeight = stack ? stack.height : cellHeight;

      // Compute the exact grid column width for the post-drop essential count so
      // 0 -> 1 spans the full essentials row and 2 -> 3 matches the 3-column width
      // even before Zen inserts/lays out _fakeEssentialTab.
      let innerW = 0;
      let gap = parseFloat(rootStyle.getPropertyValue("--zia-essential-gap")) || 3;
      if (grid) {
        const gs = getComputedStyle(grid);
        const padL = parseFloat(gs.paddingLeft) || 0;
        const padR = parseFloat(gs.paddingRight) || 0;
        const rawW = grid.clientWidth || boundsOf(grid).width || boundsOf(document.getElementById("zen-essentials")).width || boundsOf(document.getElementById("navigator-toolbox")).width;
        innerW = Math.max(0, rawW - padL - padR);
        if (!realTiles.length && !gap) {
          gap = parseFloat(gs.columnGap) || 3;
        }
      }

      if (innerW > 20) {
        const nextCount = Math.max(1, realTiles.length + (forIncoming ? 1 : 0));
        const expanded = root.getAttribute("zen-sidebar-expanded") === "true";
        const twoPerRow = Services.prefs.getBoolPref("zia.essentials.two-per-row", false);
        const ziaWidth = Services.prefs.getBoolPref("zia.essentials.zia-width", true);
        let cols = 1;
        if (expanded) {
          if (twoPerRow) {
            cols = 2;
          } else if (ziaWidth) {
            const maxCols = Math.max(1, Math.floor((innerW + gap) / (minW + gap)));
            cols = Math.min(nextCount, maxCols);
          } else {
            const zenMinW = Math.max(innerW * 0.237, height + 4);
            const maxCols = Math.max(1, Math.floor((innerW + gap) / (zenMinW + gap)));
            cols = Math.min(nextCount, maxCols);
          }
        }
        const colWidth = (innerW - (cols - 1) * gap) / cols;
        const width = Math.max(minW - bgInset, colWidth - bgInset);
        return { width, height, colWidth, cellHeight, stackHeight, half };
      }

      if (realBox) {
        return { width: bg.width, height: bg.height, colWidth: realBox.width, cellHeight, stackHeight, half };
      }
      const box = usable(gBrowser.tabContainer.tabDragAndDrop?._fakeEssentialTab);
      if (box) {
        return { width: Math.max(8, box.width - bgInset), height: Math.max(8, box.height - 4), colWidth: box.width, cellHeight: box.height, stackHeight: box.height, half: null };
      }
      return { width: 56, height: essH, colWidth: 60, cellHeight, stackHeight, half: null };
    };

    // A split tile's halves fill an essential's inner box less 8px all round; a stand-in
    // isn't that size, so its halves get the real ones' size, centred. With none to measure,
    // worked out as the tile does it: 4:5, at most half its box less 3px (left to the
    // stand-in's own narrower box, each landed 2px wider)
    const fitSplitHalves = (node, stackHeight, half = null, tileWidth = 0) => {
      if (half) {
        node.style.setProperty("--zia-split-half-height", `${half.height}px`);
        node.style.setProperty("--zia-split-half-width", `${half.width}px`);
      } else if (stackHeight > 16) {
        const height = stackHeight - 16;
        node.style.setProperty("--zia-split-half-height", `${height}px`);
        if (tileWidth > 16) {
          node.style.setProperty("--zia-split-half-width", `${Math.min(height * 0.8, (tileWidth - 16) / 2 - 3)}px`);
        }
      }
    };

    const moveProxy = (x, y) => {
      const off = proxy.ziaOffset || { x: 0, y: 0 };
      setCopyPos(proxy, x - off.x, y - off.y);
    };

    // A stand-in changing between a row and a tile hides what's in it while the box morphs
    // (an icon stretched a row wide, a split's icons sliding, looked broken), then blurs
    // into focus once it's the new shape, as Dia's morphs do
    const fadeSplitContent = (node, ms) => {
      if (!node) {
        return;
      }
      const content = node.querySelector(".tab-content");
      if (!content) {
        return;
      }
      for (const anim of content.getAnimations?.() || []) {
        anim.cancel();
      }
      const blur = matchMedia("(prefers-reduced-motion: reduce)").matches ? "blur(0px)" : "blur(6px)";
      content.animate(
        [
          { opacity: 0, filter: blur },
          { opacity: 0, filter: blur, offset: 0.45 },
          { opacity: 1, filter: "blur(0px)" },
        ],
        { duration: Math.round(ms * 1.5), easing: "ease-out" }
      );
    };

    const showProxy = (x, y) => {
      clearTimeout(proxyLeaveTimer);
      if (!proxy) {
        const host = root;
        if (!host || !drag?.tab) {
          return;
        }
        proxy = cloneCopy(drag.tab);
        proxy.setAttribute("zen-essential", "true");
        proxy.setAttribute("pinned", "true");
        proxy.id = "zia-essential-proxy";
        const row = boundsOf(drag.moving);
        sizeCopy(proxy, row.width, row.height);
        host.appendChild(proxy);
        if (drag.split) {
          // a split starts as its row (both sites, icon and title), and
          // morphs into its tile below
          dressSplitProxy(proxy, drag.tab);
          proxy.removeAttribute("zen-essential");
          proxy.removeAttribute("pinned");
        }
        try {
          window.gZenPinnedTabManager?.setEssentialTabIcon?.(proxy);
        } catch (err) {
          noteError("tab dragging: showProxy", err);
        }
        moveProxy(x, y);

        const box = proxy.getBoundingClientRect();
        proxy.ziaOffset = { x: box.left + box.width / 2 - x, y: box.top + box.height / 2 - y };
      } else if (proxy.ziaHidden) {
        // Reuse the already-mounted proxy instead of cloning/appending/flushing on
        // every crossing back into essentials.
        proxy.ziaHidden = false;
        proxy.style.setProperty("transition", "none", "important");
        const row = boundsOf(drag.moving);
        sizeCopy(proxy, row.width, row.height);
        moveProxy(x, y);
        proxy.removeAttribute("zia-proxy-hidden");
        // Commit starting row size before easeSize() triggers the tile morph.
        proxy.getBoundingClientRect();
      }
      proxy.ziaLeaving = false;
      easeSize(proxy, PROXY_MS);
      if (!drag.moving.hasAttribute("zia-to-essential")) {
        tap();
      }
      drag.moving.setAttribute("zia-to-essential", "true");
      essentialDirty = true;
      const tile = (drag.tileCache ||= tileSize(true));

      // (and back into a tile, headed back over the essentials)
      if (!proxy.hasAttribute("zen-essential")) {
        proxy.setAttribute("zen-essential", "true");
        proxy.setAttribute("pinned", "true");
        if (drag.split) {
          fitSplitHalves(proxy, tile.stackHeight, tile.half, tile.width);
        }
        fadeSplitContent(proxy, PROXY_MS);
      }
      sizeCopy(proxy, tile.width, tile.height);
      moveProxy(x, y);
    };

    const hideProxy = () => {
      if (!proxy || proxy.ziaLeaving || proxy.ziaHidden || !drag?.moving) {
        return;
      }
      proxy.ziaLeaving = true;
      // (back to its row, not a tile stretched to a row's size, as a split does)
      if (proxy.hasAttribute("zen-essential")) {
        const current = boundsOf(proxy);
        proxy.removeAttribute("zen-essential");
        proxy.removeAttribute("pinned");
        sizeCopy(proxy, current.width, current.height);
        fadeSplitContent(proxy, PROXY_BACK_MS);
      }
      // Eased frame by frame to wherever its row is now: Zen slides the list
      // up as its cell in the essentials goes, so the row's place moves as
      // the tile travels (sent to where it was, it landed off and jumped)
      const leaving = proxy;
      const moving = drag.moving;
      const from = boundsOf(leaving);
      const began = performance.now();
      leaving.style.setProperty("transition", "none", "important");
      const step = (now) => {
        if (proxy !== leaving || !leaving.ziaLeaving) {
          return;
        }
        const t = Math.min(1, (now - began) / PROXY_BACK_MS);
        const k = 1 - (1 - t) * (1 - t);
        const row = boundsOf(moving);
        const at = (a, b) => a + (b - a) * k;
        sizeCopy(leaving, at(from.width, row.width), at(from.height, row.height));
        moveProxy(at(from.left + from.width / 2, row.left + row.width / 2), at(from.top + from.height / 2, row.top + row.height / 2));
        if (t < 1) {
          requestAnimationFrame(step);
        }
      };
      requestAnimationFrame(step);
      proxyLeaveTimer = setTimeout(() => {
        if (proxy === leaving && leaving.ziaLeaving) {
          leaving.ziaLeaving = false;
          leaving.ziaHidden = true;
          leaving.setAttribute("zia-proxy-hidden", "true");
          moving.removeAttribute("zia-to-essential");
        }
      }, PROXY_BACK_MS);
    };

    const landProxy = (tab) => {
      const tile = proxy;
      proxy = null;
      clearTimeout(proxyLeaveTimer);
      if (!tile) {
        return;
      }
      if (tile.ziaHidden) {
        tile.ziaHidden = false;
        tile.removeAttribute("zia-proxy-hidden");
      }
      landingTab = tab;
      const done = () => {
        tile.remove();
        tab.removeAttribute("zia-to-essential");
        if (landingTab === tab) {
          landingTab = null;
        }
      };

      const whenEssential = (then, tries = 0) => {
        if (tab.isConnected && tab.hasAttribute("zen-essential")) {
          then();
        } else if (tries < 30) {
          requestAnimationFrame(() => whenEssential(then, tries + 1));
        } else {
          done();
        }
      };
      setTimeout(
        () =>
          whenEssential(() => {
            tab.removeAttribute("zia-essential-enter");
            for (const animation of tab.querySelector(".tab-stack")?.getAnimations?.() || []) {
              if (animation.effect?.getComputedTiming().endTime !== Infinity) {
                animation.finish();
              }
            }
            const own = tab.getBoundingClientRect();
            const drawn = tab.querySelector(".tab-background")?.getBoundingClientRect() || own;
            const box = { left: drawn.left, width: drawn.width, top: drawn.top, height: drawn.height };
            const off = tile.ziaOffset || { x: 0, y: 0 };
            tile.style.setProperty(
              "transition",
              ["transform", "width", "height", "min-width", "max-width", "min-height", "max-height"]
                .map((name) => `${name} ${PROXY_MS}ms ease-out`)
                .join(", "),
              "important"
            );
            setCopyPos(tile, box.left + box.width / 2 - off.x, box.top + box.height / 2 - off.y);
            sizeCopy(tile, box.width, box.height);
            setTimeout(done, PROXY_MS + 20);
          }),
        0
      );
    };

    const fitZenSlot = () => fitSlot(gBrowser.tabContainer.tabDragAndDrop?._fakeEssentialTab);
    const fitSlot = (slot) => {
      if (!slot?.isConnected || slot.ziaFitted) {
        return;
      }
      const tile = drag?.tileCache || tileSize(true);
      const width = tile.colWidth || tile.width;
      const height = tile.cellHeight || tile.height;
      if (!(width > 8 && height > 8)) {
        return;
      }
      slot.style.setProperty("width", `${width}px`, "important");
      slot.style.setProperty("min-width", "0px", "important");
      slot.style.setProperty("max-width", `${width}px`, "important");
      slot.style.setProperty("height", `${height}px`, "important");
      slot.style.setProperty("min-height", `${height}px`, "important");
      slot.style.setProperty("margin-inline-end", "0px", "important");
      slot.style.setProperty("margin-block-end", "0px", "important");
      slot.ziaFitted = true;
    };

    // Zen opens a cell for a tab dragged over the essentials but turns a split down there,
    // so Zia opens the same cell for a split essential, where the pointer is (always at the
    // end, the others never moved aside); over a tile it takes that tile's side, swapping.
    let splitSlot = null;
    const holdSplitSlot = (on, point = null) => {
      const grid = on ? window.gZenWorkspaces?.getCurrentEssentialsContainer?.() : null;
      if (!grid) {
        splitSlot?.remove();
        splitSlot = null;
        return;
      }
      if (!splitSlot || splitSlot.parentElement !== grid) {
        splitSlot?.remove();
        splitSlot = document.createXULElement("vbox");
        splitSlot.setAttribute("zia-split-slot", "true");
        grid.appendChild(splitSlot);
        fitSlot(splitSlot);
      }
      if (!point?.x && !point?.y) {
        return;
      }
      const cells = [...grid.children];
      // (not one still sliding: it's drawn where it was, under the pointer,
      // and swapped straight back, over and over)
      const tile = cells.find(
        (cell) =>
          cell !== splitSlot &&
          cell.classList?.contains("tabbrowser-tab") &&
          !cell.hasAttribute("zia-essential-proxy") &&
          !cell.getAnimations().some((a) => a.id === "zia-slot-slide") &&
          inBox(cell, point)
      );
      if (!tile) {
        return;
      }
      // (the tiles slide to their new places with a tap, as Zen's do: they jumped silently)
      const tiles = cells.filter((cell) => cell !== splitSlot && cell.classList?.contains("tabbrowser-tab") && !cell.hasAttribute("zia-essential-proxy"));
      const was = new Map(tiles.map((cell) => [cell, cell.getBoundingClientRect()]));
      if (cells.indexOf(splitSlot) < cells.indexOf(tile)) {
        tile.after(splitSlot);
      } else {
        tile.before(splitSlot);
      }
      tap();
      for (const cell of tiles) {
        const from = was.get(cell);
        const to = cell.getBoundingClientRect();
        const dx = from.left - to.left;
        const dy = from.top - to.top;
        if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) {
          continue;
        }
        const slide = cell.animate([{ translate: `${dx}px ${dy}px` }, { translate: "0 0" }], { duration: 180, easing: "cubic-bezier(0.2, 0.8, 0.2, 1)" });
        slide.id = "zia-slot-slide";
      }
    };

    const dropProxy = () => {
      clearTimeout(proxyLeaveTimer);
      proxy?.remove();
      proxy = null;
      document.querySelectorAll("[zia-to-essential]").forEach((node) => {
        if (node !== landingTab) {
          node.removeAttribute("zia-to-essential");
        }
      });
    };

    const THUMB_MS = 150;
    let thumb = null;
    let thumbTimer = 0;

    const pictureSource = () => {
      const source = document.getElementById("zia-split-drag-picture");
      return source?.width ? source : null;
    };
    const pictureSize = () => {
      const source = pictureSource();
      const width = parseFloat(source?.style.width) || DRAG_PICTURE_W;
      const height = parseFloat(source?.style.height) || DRAG_PICTURE_H;
      return { width, height };
    };

    const fillPicture = (node, tab) => {
      if (!node) {
        return;
      }
      const source = pictureSource();
      if (source) {
        let canvas = node.querySelector("canvas");
        if (!canvas) {
          canvas = document.createElementNS(XHTML_NS, "canvas");
          node.replaceChildren(canvas);
        }
        if (canvas.width !== source.width || canvas.height !== source.height) {
          canvas.width = source.width;
          canvas.height = source.height;
        }
        const ctx = canvas.getContext("2d");
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(source, 0, 0);
        node.removeAttribute("zia-card");
      } else if (!node.firstChild && tab) {
        const icon = document.createElementNS(XHTML_NS, "img");
        icon.setAttribute("src", gBrowser.getIcon(tab) || DEFAULT_TAB_ICON);
        node.replaceChildren(icon);
        node.setAttribute("zia-card", "true");
      }
    };
    const fillThumb = () => fillPicture(thumb, drag?.tab);

    const sizeThumb = (node, width, height) => {
      node.style.width = `${Math.round(width)}px`;
      node.style.height = `${Math.round(height)}px`;
    };
    // sized to a box and centred on it (it's drawn from its middle)
    const fitThumb = (node, box) => {
      sizeThumb(node, box.width, box.height);
      node.style.left = `${Math.round(box.left + box.width / 2)}px`;
      node.style.top = `${Math.round(box.top + box.height / 2)}px`;
    };

    const diaSplitSuppressesThumb = (tab, x, y) => {
      if (window.__ziaDiaSplitActive) {
        return true;
      }
      if (
        !tab ||
        typeof splitDropStyle !== "function" ||
        splitDropStyle() !== "dia" ||
        !Services.prefs.getBoolPref("zia.split.drop-cards", true)
      ) {
        return false;
      }
      if (x < 0 || y < 0 || x > (window.innerWidth || 0) || y > (window.innerHeight || 0)) {
        return false;
      }
      try {
        const target = typeof splitTargetFor === "function" ? splitTargetFor(tab) : gBrowser.selectedTab;
        return typeof canSplitWith === "function" ? canSplitWith(tab, target) : false;
      } catch {
        return false;
      }
    };

    window.__ziaHideDragThumb = () => {
      clearTimeout(thumbTimer);
      if (thumb) {
        thumb.remove();
        thumb = null;
      }
      if (drag?.moving && !drag.moving.hasAttribute("zia-drag-away")) {
        drag.moving.setAttribute("zia-drag-away", "true");
      }
      if (essentialDrag?.thumb) {
        clearTimeout(essentialDrag.thumbTimer);
        essentialDrag.thumb.remove();
        essentialDrag.thumb = null;
      }
      if (essentialDrag?.copy && !essentialDrag.copy.hasAttribute("zia-over-page")) {
        essentialDrag.copy.setAttribute("zia-over-page", "true");
      }
    };

    const showThumb = (x, y) => {
      clearTimeout(thumbTimer);
      if (diaSplitSuppressesThumb(drag?.tab, x, y)) {
        if (thumb) {
          thumb.remove();
          thumb = null;
        }
        if (!drag.moving.hasAttribute("zia-drag-away")) {
          tap();
          drag.moving.setAttribute("zia-drag-away", "true");
        }
        return;
      }
      if (!thumb) {
        thumb = document.createElementNS(XHTML_NS, "div");
        thumb.id = "zia-drag-thumb";
        fitThumb(thumb, boundsOf(bgOf(drag.tab) || drag.moving));
        root.appendChild(thumb);
        thumb.getBoundingClientRect();
      }
      fillThumb();
      thumb.removeAttribute("zia-leaving");
      const size = pictureSize();
      sizeThumb(thumb, size.width, size.height);
      thumb.style.left = `${Math.round(x)}px`;
      thumb.style.top = `${Math.round(y)}px`;
      if (!drag.moving.hasAttribute("zia-drag-away")) {
        tap();
      }
      drag.moving.setAttribute("zia-drag-away", "true");
    };

    const hideThumb = (instant = false) => {
      if (!thumb) {
        if (drag?.moving?.hasAttribute("zia-drag-away")) {
          drag.moving.removeAttribute("zia-drag-away");
        }
        return;
      }
      if (thumb.hasAttribute("zia-leaving")) {
        return;
      }
      const leaving = thumb;
      const moving = drag?.moving;
      const done = () => {
        leaving.remove();
        if (thumb === leaving) {
          thumb = null;
        }
        moving?.removeAttribute("zia-drag-away");
      };
      if (instant || !moving?.isConnected) {
        done();
        return;
      }
      leaving.setAttribute("zia-leaving", "true");
      fitThumb(leaving, boundsOf(bgOf(drag.tab) || moving));
      thumbTimer = setTimeout(done, THUMB_MS);
    };

    const noLanding = () => {
      const dnd = gBrowser.tabContainer.tabDragAndDrop;
      if (!dnd) {
        return;
      }
      if (!dnd._landDragImageOnElements?.ziaQuiet) {
        const original = dnd._landDragImageOnElements;
        const isMac = window.AppConstants?.platform === "macosx";
        const quiet = function (elements, ...rest) {
          try {
            if (isMac) {
              for (const element of elements || []) {
                const { width, height } = window.windowUtils.getBoundsWithoutFlushing(element);
                this.ZenDragAndDropService.addDropLandingRect(
                  Math.round(element.screenX),
                  Math.round(element.screenY),
                  Math.round(width),
                  Math.round(height)
                );
              }
            }
            this._landingElements = [];
          } catch (err) {
            return original?.call(this, elements, ...rest);
          }
          return undefined;
        };
        quiet.ziaQuiet = true;
        dnd._landDragImageOnElements = quiet;
      }
      // Zen's _setDragOverGroupColor sets/removes 3 inherited custom properties directly on
      // #tabbrowser-tabs, forcing Stylo to re-inherit and restyle every single tab across
      // all workspaces (~38,000 elements / ~90-160ms) when dragging over a folder and dropping.
      if (dnd._setDragOverGroupColor && !dnd._setDragOverGroupColor.ziaQuiet) {
        const originalColor = dnd._setDragOverGroupColor;
        const quietColor = function (groupColorCode) {
          if (this._tabbrowserTabs?.verticalMode && featureOn("dia-tab-drag")) {
            if (!groupColorCode && this._tabbrowserTabs.style.getPropertyValue("--dragover-tab-group-color")) {
              return originalColor.call(this, null);
            }
            return;
          }
          return originalColor.call(this, groupColorCode);
        };
        quietColor.ziaQuiet = true;
        dnd._setDragOverGroupColor = quietColor;
      }
      // Zen's _updateTabStylesOnDrag returns early before setting per-tab inline styles,
      // yet Firefox's _resetTabsAfterDrop still iterates every .tabbrowser-tab in the
      // document twice (drop + dragend) clearing 7 properties on each (~40ms on 2000 tabs).
      if (dnd._resetTabsAfterDrop && !dnd._resetTabsAfterDrop.ziaFast) {
        const originalReset = dnd._resetTabsAfterDrop;
        const fastReset = function (draggedTab) {
          const draggedDoc = draggedTab?.ownerDocument ?? document;
          if (!this._tabbrowserTabs?.verticalMode || draggedDoc !== document) {
            return originalReset.call(this, draggedTab);
          }
          try {
            if (this._tabbrowserTabs.expandOnHover && window.MousePosTracker) {
              window.MousePosTracker.addListener(window.SidebarController);
            }
            const pinnedDropIndicator = document.getElementById("pinned-drop-indicator");
            pinnedDropIndicator?.removeAttribute("visible");
            pinnedDropIndicator?.removeAttribute("interactive");
            const container = gBrowser.tabContainer;
            if (container.style.maxWidth) {
              container.style.maxWidth = "";
            }
            const clearTab = (tab) => {
              if (!tab) {
                return;
              }
              const s = tab.style;
              if (s.width) s.width = "";
              if (s.left) s.left = "";
              if (s.top) s.top = "";
              if (s.maxWidth) s.maxWidth = "";
              if (s.pointerEvents) s.pointerEvents = "";
              if (tab.hasAttribute("small-stack")) tab.removeAttribute("small-stack");
              if (tab.hasAttribute("big-stack")) tab.removeAttribute("big-stack");
              if (tab.hasAttribute("dragtarget")) tab.removeAttribute("dragtarget");
            };
            clearTab(draggedTab);
            for (const t of draggedTab?._dragData?.movingTabs || []) {
              clearTab(t);
            }
            const periphery = document.getElementById("tabbrowser-arrowscrollbox-periphery");
            if (periphery) {
              if (periphery.style.left) periphery.style.left = "";
              if (periphery.style.top) periphery.style.top = "";
              if (!gBrowser.isTabGroupLabel?.(draggedTab) || !draggedTab.group?.collapsedByDrag) {
                if (periphery.style.marginBlockStart) periphery.style.marginBlockStart = "";
                if (periphery.style.marginInlineStart) periphery.style.marginInlineStart = "";
              }
            }
            const pinnedTabsContainer = document.getElementById("pinned-tabs-container");
            if (pinnedTabsContainer) {
              document.getElementById("pinned-tabs-container-periphery")?.remove();
              if (pinnedTabsContainer.hasAttribute("dragActive")) {
                pinnedTabsContainer.removeAttribute("dragActive");
              }
              if (pinnedTabsContainer.style.minHeight) pinnedTabsContainer.style.minHeight = "";
              if (pinnedTabsContainer.scrollbox) {
                if (pinnedTabsContainer.scrollbox.style.height) pinnedTabsContainer.scrollbox.style.height = "";
                if (pinnedTabsContainer.scrollbox.style.width) pinnedTabsContainer.scrollbox.style.width = "";
              }
            }
            window.SidebarController?.updatePinnedTabsHeightOnResize?.();
            const arrowScrollbox = document.getElementById("tabbrowser-arrowscrollbox");
            if (arrowScrollbox?.scrollbox) {
              if (arrowScrollbox.scrollbox.style.height) arrowScrollbox.scrollbox.style.height = "";
              if (arrowScrollbox.scrollbox.style.width) arrowScrollbox.scrollbox.style.width = "";
            }
            for (const wrapper of container.getElementsByTagName("tab-split-view-wrapper")) {
              const s = wrapper.style;
              if (s.width) s.width = "";
              if (s.maxWidth) s.maxWidth = "";
              if (s.height) s.height = "";
              if (s.left) s.left = "";
              if (s.top) s.top = "";
              if (s.pointerEvents) s.pointerEvents = "";
              wrapper.removeAttribute("dragtarget");
              wrapper.removeAttribute("small-stack");
              wrapper.removeAttribute("big-stack");
            }
          } catch (err) {
            return originalReset.call(this, draggedTab);
          }
          return undefined;
        };
        fastReset.ziaFast = true;
        dnd._resetTabsAfterDrop = fastReset;
      }
      // When Zia owns vertical tab-list dragging, Zen's _animateTabMove still ran on
      // every non-essentials dragover, triggering synchronous .screenY layout flushes
      // (~6-11ms/event), hidden #zen-drag-indicator updates, and #tabbrowser-tabs
      // attribute churn. Keep Zen's handler exclusively for the essentials grid, and
      // detach Zen's unused OS drag-image clone from #tabbrowser-tabs so
      // #makeDragImageEssential never dirties #tabbrowser-tabs styles/layout.
      if (dnd._animateTabMove && !dnd._animateTabMove.ziaFastDrag) {
        const originalAnimateTabMove = dnd._animateTabMove;
        const fastAnimateTabMove = function (event) {
          if (
            this._tabbrowserTabs?.verticalMode &&
            featureOn("dia-tab-drag") &&
            (drag || essentialDrag)
          ) {
            const overEss =
              !!event.target?.closest?.("#zen-essentials") &&
              !event.target?.closest?.("zen-essentials-promo");
            if (!overEss) {
              if (this._fakeEssentialTab) {
                this._fakeEssentialTab.remove();
                delete this._fakeEssentialTab;
                const grid = window.gZenWorkspaces?.getCurrentEssentialsContainer?.();
                if (grid) {
                  for (const tile of grid.querySelectorAll(".tabbrowser-tab[zen-essential]:not([zia-essential-proxy])")) {
                    if (tile.style.transform) {
                      tile.style.transform = "";
                    }
                  }
                }
              }
              if (window.gZenPinnedTabManager?._dragIndicator) {
                window.gZenPinnedTabManager.removeTabContainersDragoverClass?.();
              }
              return undefined;
            }
            if (ziaMoves && !zenDragImage && this._tempDragImageParent?.isConnected) {
              this._ziaDetachedDragImgParent = this._tempDragImageParent.parentNode;
              this._tempDragImageParent.remove();
            }
          }
          return originalAnimateTabMove.call(this, event);
        };
        fastAnimateTabMove.ziaFastDrag = true;
        dnd._animateTabMove = fastAnimateTabMove;
      }
      // Zen's updateTabsContainers / onPinnedTabsResize runs makeSureEmptyTabIsFirst,
      // toggles data-hack-type, scans arrowScrollbox.children across workspaces, and
      // schedules rAF paddingTop writes on every _fakeEssentialTab add/remove.
      // 25c-space-essentials-room.js already maintains active workspace paddingTop via
      // ResizeObserver only when the essentials height actually changes.
      const ws = window.gZenWorkspaces;
      if (ws?.updateTabsContainers && !ws.updateTabsContainers.ziaFastDrag) {
        const originalUpdateContainers = ws.updateTabsContainers;
        const fastUpdateContainers = function (target = undefined, forAnimation = false) {
          if (
            (root.hasAttribute("zia-dragging-tab") || root.hasAttribute("zia-essential-dragging")) &&
            !forAnimation
          ) {
            return undefined;
          }
          return originalUpdateContainers.call(this, target, forAnimation);
        };
        fastUpdateContainers.ziaFastDrag = true;
        ws.updateTabsContainers = fastUpdateContainers;
      }
      if (ws?.onPinnedTabsResize && !ws.onPinnedTabsResize.ziaFastDrag) {
        const originalPinnedResize = ws.onPinnedTabsResize;
        const fastPinnedResize = function (entries, forAnimation = false) {
          if (
            (root.hasAttribute("zia-dragging-tab") || root.hasAttribute("zia-essential-dragging")) &&
            !forAnimation &&
            typeof this.getWorkspaces === "function"
          ) {
            const active = this.getActiveWorkspaceFromCache?.() || this.getActiveWorkspace?.();
            const activeEl = this.activeWorkspaceElement;
            if (active) {
              const filtered = Array.isArray(entries)
                ? entries.filter((entry) => {
                    const t = entry?.target;
                    if (!t) return false;
                    if (t.closest?.("#zen-essentials")) return true;
                    const ownerWs = t.closest?.("zen-workspace");
                    return !ownerWs || !activeEl || ownerWs === activeEl;
                  })
                : entries;
              if (Array.isArray(filtered) && !filtered.length) {
                return undefined;
              }
              const origGetWorkspaces = this.getWorkspaces;
              this.getWorkspaces = () => [active];
              try {
                return originalPinnedResize.call(this, filtered, forAnimation);
              } finally {
                this.getWorkspaces = origGetWorkspaces;
              }
            }
          }
          return originalPinnedResize.call(this, entries, forAnimation);
        };
        fastPinnedResize.ziaFastDrag = true;
        ws.onPinnedTabsResize = fastPinnedResize;
      }
    };

    // A closed folder whose one showing tab is dragged out is marked, so its room closes
    // smoothly once the tab lands (06: Zen's easing, as the spring's steps stuttered)
    const lendOut = (row) => {
      const home = row?.parentElement?.closest?.("zen-folder");
      if (!home || !isCollapsed(home) || !home.hasAttribute("has-active")) {
        return;
      }
      const showing = (home.activeTabs || []).filter((t) => t?.isConnected);
      if (showing.some((t) => t !== row && !row.contains?.(t))) {
        return;
      }
      home.setAttribute("zia-lent", "true");
    };
    // As the tab leaves, the folder's box is held where it ended through the drag, then
    // eased to its own height (in one step it snapped; held by its whole height it showed
    // more first, opening a little before closing)
    let lentHomes = [];
    const holdLent = () => {
      const homes = lentHomes;
      lentHomes = [];
      for (const home of homes) {
        let held = home.ziaHeldHeight;
        const boxBottom = home.ziaBoxBottom;
        const below = home.ziaBelow;
        home.ziaHeldHeight = home.ziaBoxBottom = home.ziaBelow = null;
        if (!home.isConnected || !(held > 0) || boxBottom == null) {
          continue;
        }
        // held so what's below stays where it was seen
        if (below?.node?.isConnected && !below.node.hasAttribute("zia-landing")) {
          const height = home.getBoundingClientRect().height;
          held = Math.max(0, height + below.top - below.node.getBoundingClientRect().top);
        }
        // its whole height (what's below stays) and its box's bottom where it was: as the tab
        // leaves, padding and inset change, and held by either alone the other moved
        home.style.setProperty("height", `${held}px`, "important");
        const inset = home.getBoundingClientRect().top + held - boxBottom;
        home.style.setProperty("--zia-hold-inset", `${inset}px`);
        home.setAttribute("zia-holding", "true");
        setTimeout(() => {
          home.style.removeProperty("height");
          home.removeAttribute("zia-holding");
          home.style.removeProperty("--zia-hold-inset");
          if (!home.isConnected) {
            return;
          }
          // (closed and showing no tab, it ends as its name alone: Zen is still shutting it,
          // a few pixels taller, so it eased open to that and snapped back)
          const shut = isCollapsed(home) && !home.hasAttribute("has-active") && !home.querySelector(".tabbrowser-tab[selected]");
          const own = shut && headerOf(home) ? headerOf(home).getBoundingClientRect().height : home.getBoundingClientRect().height;
          const ownInset = parseFloat(getComputedStyle(home, "::before").bottom) || 0;
          const timing = { duration: 200, easing: "cubic-bezier(0.25, 1, 0.5, 1)" };
          if (shut) {
            // ...held there until Zen has shut its list (sooner, it showed it part shut)
            const easing = home.animate([{ height: `${held}px` }, { height: `${own}px` }], { ...timing, fill: "forwards" });
            const until = performance.now() + 1000;
            const release = () => {
              const list = home.querySelector(":scope > .tab-group-container");
              const busy = home.getAnimations({ subtree: true }).some((a) => a !== easing && a.playState === "running");
              if (home.isConnected && performance.now() < until && (busy || (list && !list.hidden) || easing.playState === "running")) {
                requestAnimationFrame(release);
                return;
              }
              easing.cancel();
            };
            requestAnimationFrame(release);
          } else if (Math.abs(own - held) >= 0.5) {
            home.animate([{ height: `${held}px` }, { height: `${own}px` }], timing);
          }
          if (Math.abs(ownInset - inset) >= 0.5) {
            for (const pseudoElement of ["::before", "::after"]) {
              home.animate([{ bottom: `${inset}px` }, { bottom: `${ownInset}px` }], { ...timing, pseudoElement });
            }
          }
        }, 60);
      }
    };

    // What shows next below a folder (for holdLent: where it was seen)
    const shownAfter = (home) => {
      const strip = document.getElementById("tabbrowser-tabs");
      for (let at = home; at && at !== strip && strip?.contains(at); at = at.parentElement) {
        for (let next = at.nextElementSibling; next; next = next.nextElementSibling) {
          if (next.hasAttribute("zia-landing") || next.hasAttribute("zia-dragging")) {
            continue;
          }
          if (next.getBoundingClientRect().height > 0) {
            return next;
          }
        }
      }
      return null;
    };

    const unlend = () => {
      for (const home of document.querySelectorAll("zen-folder[zia-lent]")) {
        home.ziaLentUntil = Date.now() + 800;
        home.removeAttribute("zia-lent");
        // where its box ended through the drag (its visible bottom), for holdLent
        home.ziaBoxBottom = home.getBoundingClientRect().bottom - (parseFloat(getComputedStyle(home, "::before").bottom) || 0);
        home.ziaHeldHeight = home.getBoundingClientRect().height;
        // and where what's below was seen: the rows round it were shifted to show the tab gone,
        // so held by its height alone, what's below dropped a row first
        const below = shownAfter(home);
        home.ziaBelow = below ? { node: below, top: below.getBoundingClientRect().top } : null;
        lentHomes.push(home);
      }
    };

    const begin = (target, event) => {
      if (!target || target.hasAttribute?.("zen-essential")) {
        return;
      }
      const folder = isFolderEl(target) ? target : null;

      // an open folder that the drag caught before it shut: shut now
      if (folder && !isCollapsed(folder)) {
        snapShut(folder);
      }
      const split = !folder && target.group?.hasAttribute?.("split-view-group") ? target.group : null;
      const moving = folder || split || target;
      // Several tabs selected: the others fold into the one dragged (out of the list, the
      // rows closing up, a count on it), as macOS drags several things; Firefox moves them
      // all on the drop, and they show again there. (Only the dragged one moved, and the
      // rest jumped across on the drop.)
      let companions = 0;
      // (where the dragged tab was before those above it folded away, for the first move to
      // measure how far it rose, #396)
      let foldedFrom = null;
      let foldSlides = null;
      if (!folder && !split && target.multiselected) {
        const startTop = target.getBoundingClientRect().top;
        const others = gBrowser.selectedTabs.filter((tab) => tab !== target && !tab.hasAttribute("zen-essential") && tab.isConnected);
        // (the rows round them close up smoothly as they fold away, rather than at once)
        const before = new Map();
        if (others.length) {
          for (const item of gBrowser.tabContainer.ariaFocusableItems) {
            const node = nodeToMove(item);
            if (node && node !== target && !others.includes(item) && !before.has(node)) {
              before.set(node, node.getBoundingClientRect().top);
            }
          }
        }
        // (the list let out of its box before they fold: the rows closing up overflow it a
        // moment, it looked scrollable, stayed clipped, and cut the dragged tab off, #396)
        unclipAround(target);
        for (const tab of others) {
          tab.setAttribute("zia-drag-companion", "true");
        }
        if (others.length) {
          activeCompanions = others;
          activeCountTab = target;
          target.setAttribute("zia-drag-count", String(others.length + 1));
          companions = others.length;
          foldedFrom = startTop;
          // Measure post-fold resting tops before starting any WAAPI translate animation:
          // starting node.animate() inside this loop flushed each earlier row's t=0 translate
          // into measureRows(), shifting row.top by +N rows so the drop gap opened N rows above
          // the pointer.
          foldSlides = [];
          for (const [node, top] of before) {
            const now = node.getBoundingClientRect().top;
            if (Math.abs(top - now) > 0.5) {
              foldSlides.push([node, top - now]);
            }
          }
        }
      }
      const rows = measureRows(folder ? null : target);
      const mine = rows.find((row) => row.item === target || row.node === moving || (folder && folder.contains(row.node)));
      const box = layoutTop(moving);
      if (foldSlides) {
        for (const [node, delta] of foldSlides) {
          node.animate([{ translate: `0 ${delta}px` }, { translate: "0 0" }], { duration: 160, easing: "cubic-bezier(0.2, 0.8, 0.2, 1)" });
        }
      }
      const sep = currentSeparator();

      if (sep && !folder && (sep.hidden || sep.closest?.("[hide-separator]") || !sep.getBoundingClientRect().height)) {
        sep.setAttribute("zia-sep-open", "true");
      }
      const sepTop = sep ? sep.getBoundingClientRect().top : null;
      const side = (top) => (sepTop == null ? 0 : top > sepTop ? 1 : -1);
      let pitch = box.height;

      if (!folder && mine) {
        const fits = (gap) => gap > 8 && gap < box.height * 1.6;
        // (only between two side-by-side rows in the same list: a folder's name-to-tab gap and
        // its padding made the step short or long, and everything snapped the rest on the drop)
        const head = (row) => !!row.node?.classList?.contains("tab-group-label-container");
        const pair = (a, b) => !head(a) && !head(b) && a.node?.parentElement === b.node?.parentElement && side(a.top) === side(b.top);
        let best = Infinity;
        for (const row of rows) {
          if (Math.abs(row.index - mine.index) !== 1 || !pair(row, mine)) {
            continue;
          }
          const gap = Math.abs(row.top - mine.top);
          if (fits(gap) && gap < best) {
            best = gap;
          }
        }
        if (best === Infinity) {
          const sorted = [...rows].sort((a, b) => a.top - b.top);
          for (let i = 1; i < sorted.length; i++) {
            if (!pair(sorted[i - 1], sorted[i])) {
              continue;
            }
            const gap = sorted[i].top - sorted[i - 1].top;
            if (fits(gap) && gap < best) {
              best = gap;
            }
          }
        }
        if (best < Infinity) {
          pitch = best;
        }
      }
      document.documentElement.setAttribute("zia-dragging-tab", "true");
      markDragScope(moving);
      muteZenHaptics(true);

      // a split's row narrows into a folder as a tab does, by its box
      const bg = folder ? null : split ? split.querySelector(":scope > .tab-group-container") : bgOf(target);
      const content = folder || split ? null : contentOf(target);
      const margins = (node) => {
        const style = node ? getComputedStyle(node) : null;
        return { start: parseFloat(style?.marginInlineStart) || 0, end: parseFloat(style?.marginInlineEnd) || 0 };
      };
      unclipAround(moving);
      noLanding();
      const scroller = moving.closest?.("arrowscrollbox")?.scrollbox || moving.closest?.("arrowscrollbox") || null;
      const startClientY = event.clientY || pending?.clientY || 0;
      const startScreenY = event.screenY || pending?.screenY || 0;
      const foldLift = foldedFrom != null ? foldedFrom - box.top : 0;
      let firstTop = Infinity;
      for (const row of rows) {
        if (row.top < firstTop) {
          firstTop = row.top;
        }
      }
      drag = {
        split,
        bg,
        content,
        bgBox: bg ? bg.getBoundingClientRect() : null,
        bgBase: margins(bg),
        contentBase: margins(content),
        widthKey: target.group && isFolderEl(target.group) ? target.group : "plain",
        tab: target,
        folder,
        // (a tab group, not a Zen folder: kept to its own side of the separator, #567)
        group: !!folder && isTabGroup(folder),
        moving,
        rows,
        firstTop: Number.isFinite(firstTop) ? firstTop : null,
        origin: box.top,
        height: box.height,
        index: mine?.index ?? 0,
        pitch,
        shifted: new Set(),
        sepTop,
        sepDelta: 0,
        clientY: startClientY ? startClientY - foldLift : 0,
        screenY: startScreenY ? startScreenY - foldLift : 0,
        scrollEl: scroller,
        scrollTop: scroller ? scroller.scrollTop : 0,
        companions,
        space: window.gZenWorkspaces?.activeWorkspace,
      };
      lastDy = 0;
      appliedDy = null;
      lendOut(split || (folder ? null : target));
      // Only pre-warm transform transitions for rows near the visible viewport so a
      // large workspace (hundreds/thousands of tabs) doesn't mutate and later clear
      // every offscreen tab on dragstart and drop.
      const vp = viewportRange();
      for (const row of rows) {
        if (row.node === moving || (folder && folder.contains(row.node))) {
          continue;
        }
        if (!rowNearViewport(row, vp)) {
          continue;
        }
        row.placedY = 0;
        place(row.node, 0, false);
      }
    };

    window.addEventListener(
      "mousedown",
      (event) => {
        if (event.button !== 0) {
          return;
        }
        const tab = tabFromEvent(event);
        pending = tab ? { tab, clientY: event.clientY, screenY: event.screenY } : null;
      },
      true
    );

    // An open folder is shut the moment it starts to be dragged (before the drag begins,
    // its animations jumped to their end so the list is closed at once), and dragged as a
    // closed folder. A plain click still just closes it.
    let snapping = null;
    const snapShut = (folder) => {
      try {
        folder.collapsed = true;
      } catch (err) {
        noteError("tab dragging: shut folder", err);
        return;
      }
      jumpToEnd(folder);
      folder.getBoundingClientRect();
    };
    window.addEventListener("mousedown", (event) => {
      snapping = null;
      if (event.button !== 0 || !featureOn("dia-tab-drag")) {
        return;
      }
      const label = event.target?.closest?.(".tab-group-label-container");
      const folder = label?.closest?.(FOLDER_SELECTOR);
      if (!folder || label.parentElement !== folder || isCollapsed(folder) || (isTabGroup(folder) && !window.advancedTabGroups)) {
        return;
      }
      snapping = { folder, x: event.screenX, y: event.screenY, shut: false };
    }, true);
    window.addEventListener("mousemove", (event) => {
      if (!snapping || snapping.shut) {
        return;
      }
      if (!(event.buttons & 1)) {
        snapping = null;
        return;
      }
      if (Math.hypot(event.screenX - snapping.x, event.screenY - snapping.y) < 2) {
        return;
      }
      snapping.shut = true;
      snapShut(snapping.folder);
    }, true);
    // shut already: the click that would have shut it isn't let reopen it
    window.addEventListener("click", (event) => {
      const shut = snapping?.shut && snapping.folder.contains(event.target);
      snapping = null;
      if (shut) {
        event.stopPropagation();
        event.preventDefault();
      }
    }, true);

    let lastStartEvent = null;
    const onStart = (event) => {
      if (event === lastStartEvent || inLibrary(event)) {
        return;
      }
      lastStartEvent = event;
      const tab = tabFromEvent(event);
      if (tab) {
        begin(tab, event);
        return;
      }
      const inSidebar = event.target?.closest?.("#navigator-toolbox, #tabbrowser-tabs");
      if (inSidebar && pending?.tab) {
        begin(pending.tab, event);
      }
    };
    window.addEventListener("dragstart", onStart, true);
    document.getElementById("tabbrowser-tabs")?.addEventListener("dragstart", onStart, true);

    const acceptSplitDrop = (event) => {
      event.preventDefault();
      if (event.dataTransfer) {
        event.dataTransfer.dropEffect = "move";
      }
    };

    const pointerOf = (event) => ({
      x: event.clientX || (event.screenX ? event.screenX - window.mozInnerScreenX : 0),
      y: event.clientY || (event.screenY ? event.screenY - window.mozInnerScreenY : 0),
    });
    const inBox = (element, point) => {
      if (!element) {
        return false;
      }
      const box = boundsOf(element);
      return box.width > 0 && point.x >= box.left && point.x <= box.right && point.y >= box.top && point.y <= box.bottom;
    };

    const essentialsGrid = () => window.gZenWorkspaces?.getCurrentEssentialsContainer?.() || document.querySelector(".zen-essentials-container");

    // the lowest of a bottom and the essentials' tiles' bottoms
    const tilesBottom = (bottom, grid = essentialsGrid()) => {
      for (const tile of grid?.querySelectorAll(".tabbrowser-tab[zen-essential]:not([zia-essential-proxy])") || []) {
        bottom = Math.max(bottom, boundsOf(tile).bottom);
      }
      return bottom;
    };
    const essentialsBottom = () => tilesBottom(boundsOf(document.getElementById("zen-essentials")).bottom || -Infinity);

    // Over the tiles themselves or just below the last row: the essentials' own box stops
    // a little short of it, so a drag along it kept flipping into a list row.
    const overAnyTile = (point) => {
      const grid = essentialsGrid();
      if (!grid) {
        return false;
      }
      const box = boundsOf(grid);
      return box.width > 0 && point.x >= box.left && point.x <= box.right && point.y >= box.top && point.y <= tilesBottom(box.bottom, grid) + 6;
    };

    const onOver = (event) => {
      if (event === lastOverEvent || !drag?.moving?.isConnected) {
        return;
      }
      lastOverEvent = event;
      // Keep drag coordinates in sync whenever the tab list scrolls during a drag
      // (auto-scroll, wheel scroll, or post-fold scroll clamping in a scrolled list).
      if (drag.scrollEl?.isConnected) {
        const curScroll = drag.scrollEl.scrollTop;
        const scrolled = curScroll - drag.scrollTop;
        if (Math.abs(scrolled) > 0.5) {
          appliedDy = null;
          drag.scrollTop = curScroll;
          const shift = -scrolled;
          drag.origin += shift;
          drag.clientY &&= drag.clientY + shift;
          drag.screenY &&= drag.screenY + shift;
          if (drag.firstTop != null) {
            drag.firstTop += shift;
          }
          if (drag.sepTop != null) {
            drag.sepTop += shift;
          }
          if (drag.newTabTop != null) {
            drag.newTabTop += shift;
          }
          for (const row of drag.rows || []) {
            row.top += shift;
            row.mid += shift;
          }
        }
      }
      let dy = null;
      if (event.clientY) {
        dy = event.clientY - drag.clientY;
      } else if (event.screenY && drag.screenY) {
        dy = event.screenY - drag.screenY;
      }
      if (dy === null) {
        return;
      }
      lastDy = dy;
      let zoneChanged = false;
      try {
        const wasOver = !!(drag.essentials || drag.splitEssential);
        const over = event.target;
        const point = pointerOf(event);
        const sideBox = boundsOf(document.getElementById("navigator-toolbox"));
        drag.away =
          !drag.folder && !!point.x && !over?.closest?.("#navigator-toolbox") && !!sideBox?.width &&
          (point.x < sideBox.left || point.x > sideBox.right);

        if (drag.away) {
          drag.essentials = false;
          setOverEssentials(false);
          hideProxy();
          if (!drag.folder && !drag.split) {
            showThumb(point.x, point.y);
          }
          return;
        }
        hideThumb();
        const essentials =
          document.getElementById("zen-essentials") ||
          window.gZenWorkspaces?.getCurrentEssentialsContainer?.() ||
          document.querySelector(".zen-essentials-container");
        const grid = essentialsGrid();
        const hasTiles = !!grid?.querySelector(".tabbrowser-tab[zen-essential]:not([zia-essential-proxy])");
        const promo = over?.closest?.("zen-essentials-promo") || null;

        // (#zen-essentials can measure 0px tall with the tiles drawn above
        // it, so the space's own grid is measured too)
        let overEssentials =
          !!promo || !!over?.closest?.("#zen-essentials, .zen-essentials-container") || inBox(essentials, point) || inBox(grid, point);

        if (!overEssentials && !hasTiles && drag.firstTop != null) {
          overEssentials = point.y < drag.firstTop + 4;
        }
        drag.hasTiles = hasTiles;
        drag.canBeEss ??= !drag.folder && !drag.split && canBeEssential(drag.tab);
        drag.canBeSplitEss ??= !!drag.split && canBecomeSplitEssential(drag.tab);
        drag.essentials = overEssentials && drag.canBeEss;
        // A two-site split over the essentials becomes a split essential
        // (24b-split-essentials.js)
        drag.splitEssential = overEssentials && drag.canBeSplitEss;
        zoneChanged = wasOver !== !!(drag.essentials || drag.splitEssential);
        if (drag.split && overEssentials && !drag.splitEssential && !drag.splitRefusalNoted) {
          drag.splitRefusalNoted = true;
          console.warn(`[Zia] Split essentials: this split can't go in the essentials: ${splitEssentialRefusal(drag.tab)}`);
        }
        // Zen turns a split down over the essentials, and without a yes
        // there'd be no drop at all
        holdSplitSlot(drag.splitEssential, point);
        if (drag.splitEssential) {
          acceptSplitDrop(event);
          if (point.x) {
            tapOnNewTile(point, null);
            showProxy(point.x, point.y);
          }
        } else if (drag.split) {
          hideProxy();
        }
        // the dragged tab's section stops covering the essentials, so Zen
        // sees them under the pointer and takes the drop
        setOverEssentials(!!(drag.essentials || drag.splitEssential));
        drag.noTiles = drag.essentials && !hasTiles && !promo;
        makeRoom(drag.noTiles ? document.getElementById("zen-essentials") || grid : null);
        if (drag.essentials) {
          fitZenSlot();
        }
        if (drag.essentials && point.x) {
          tapOnTileShift();
          showProxy(point.x, point.y);
        } else if (!drag.essentials && !drag.splitEssential) {
          drag.tileShifts = null;
          hideProxy();
        }
        if (zoneChanged) {
          if (raf) {
            cancelAnimationFrame(raf);
            raf = 0;
          }
          apply(dy);
        } else {
          // Keep the dragged row glued to the pointer immediately, and coalesce
          // row/folder layout updates to once per animation frame.
          if (drag.moving?.isConnected && !(drag.essentials || drag.splitEssential)) {
            place(drag.moving, dy, true);
          }
          if (!raf) {
            raf = requestAnimationFrame(() => {
              raf = 0;
              if (drag && appliedDy !== lastDy) {
                apply(lastDy);
              }
            });
          }
        }
      } catch (err) {
        console.error("[Zia] Tab drag failed:", err);
      }
    };
    const fixDrop = (event) => {
      if (raf && drag) {
        cancelAnimationFrame(raf);
        raf = 0;
        apply(lastDy);
      }
      const tab = drag?.tab;
      const data = tab?._dragData;
      if (drag?.splitEssential) {
        acceptSplitDrop(event);
        return;
      }
      if (data && drag.essentials && drag.noTiles) {
        data.dropElement = tab;
        data.dropBefore = true;
        return;
      }
      if (!data || !event.clientY || drag.folder || drag.essentials || drag.away) {
        return;
      }
      if (drag.target?.hand) {
        data.dropElement = tab;
        data.dropBefore = true;
        if (typeof tab.elementIndex === "number") {
          data.animDropElementIndex = tab.elementIndex;
        }
        return;
      }
      const y = event.clientY;
      let target = null;
      for (const item of gBrowser.tabContainer.ariaFocusableItems) {
        if (item === tab || item.hasAttribute?.("zen-essential")) {
          continue;
        }
        const node = nodeToMove(item);
        if (!node) {
          continue;
        }
        const box = window.windowUtils.getBoundsWithoutFlushing(node);
        if (y < box.top || y > box.bottom) {
          continue;
        }
        target = { item, node, box };
        break;
      }
      if (!target) {
        return;
      }
      const folder = target.node.closest?.(FOLDER_SELECTOR);
      const header = folder?.querySelector(":scope > .tab-group-label-container");
      const headerBox = header ? window.windowUtils.getBoundsWithoutFlushing(header) : null;
      if (folder && headerBox && y > headerBox.top + headerBox.height * 0.2 && y < headerBox.bottom - headerBox.height * 0.2) {
        const first = folder.tabs?.[0];
        if (first) {
          data.dropElement = first;
          data.dropBefore = true;
          data.animDropElementIndex = first.elementIndex;
          return;
        }
      }
      data.dropElement = target.item;
      data.dropBefore = y < target.box.top + target.box.height / 2;
      if (typeof target.item.elementIndex === "number") {
        data.animDropElementIndex = target.item.elementIndex;
      }
    };

    // Everything let go glides into place the same way: tabs, splits,
    // folders and essentials
    const LAND_MS = 180;
    const LAND_EASE = "cubic-bezier(0.2, 0.8, 0.2, 1)";
    // that curve, for a glide stepped frame by frame
    const landEase = (t) => {
      const bez = (a, b, u) => 3 * a * u * (1 - u) ** 2 + 3 * b * u * u * (1 - u) + u ** 3;
      let lo = 0;
      let hi = 1;
      for (let i = 0; i < 20; i++) {
        const mid = (lo + hi) / 2;
        if (bez(0.2, 0.2, mid) < t) {
          lo = mid;
        } else {
          hi = mid;
        }
      }
      return bez(0.8, 1, (lo + hi) / 2);
    };

    let essentialDrag = null;
    let essentialDropped = null;
    const ESSENTIAL_MS = 140;

    // Zen clears the size and place of every essential when a drop lands:
    // a floating copy with none stretches across the window and falls to
    // its bottom. Whatever of those it loses, it gets straight back.
    const PLACEMENT = [
      "position", "left", "top", "translate", "transform", "margin", "z-index",
      "width", "height", "min-width", "max-width", "min-height", "max-height",
    ];
    const keepPlacement = (node) => {
      if (node.ziaPlacementGuard) {
        return;
      }
      const seen = {};
      const note = () => {
        for (const name of PLACEMENT) {
          const value = node.style.getPropertyValue(name);
          if (value) {
            seen[name] = value;
          }
        }
      };
      note();
      node.ziaPlacementGuard = new MutationObserver(() => {
        const expectedW = node.ziaSize ? `${Math.round(node.ziaSize.width)}px` : "";
        if (
          node.style.getPropertyValue("position") === "fixed" &&
          (!expectedW || node.style.getPropertyValue("width") === expectedW) &&
          (!Number.isFinite(node.ziaPosX) || !!node.style.getPropertyValue("transform"))
        ) {
          return;
        }
        for (const name of PLACEMENT) {
          if (seen[name] && !node.style.getPropertyValue(name)) {
            node.style.setProperty(name, seen[name], "important");
          }
        }
        if (Number.isFinite(node.ziaPosX) && Number.isFinite(node.ziaPosY) && !node.style.getPropertyValue("transform")) {
          node.style.setProperty("transform", `translate3d(${node.ziaPosX}px, ${node.ziaPosY}px, 0)`, "important");
        }
        if (expectedW && node.style.getPropertyValue("width") !== expectedW) {
          sizeCopy(node, node.ziaSize.width, node.ziaSize.height);
        }
        note();
      });
      node.ziaPlacementGuard.observe(node, { attributes: true, attributeFilter: ["style"] });
    };

    const sizeCopy = (node, width, height) => {
      const rw = Math.round(width);
      const rh = Math.round(height);
      node.ziaSize = { width, height };
      if (node.ziaW === rw && node.ziaH === rh && node.ziaPlacementGuard) {
        return;
      }
      node.ziaW = rw;
      node.ziaH = rh;
      for (const [name, value] of [
        ["width", rw],
        ["height", rh],
        ["min-width", rw],
        ["max-width", rw],
        ["min-height", rh],
        ["max-height", rh],
      ]) {
        node.style.setProperty(name, `${value}px`, "important");
      }
      keepPlacement(node);
    };

    const moveCopyTo = (copy, host, state = null) => {
      if (!host || copy.parentNode === host) {
        return;
      }
      const box = boundsOf(copy);
      const want = { x: box.left + box.width / 2, y: box.top + box.height / 2 };
      host.appendChild(copy);
      if (host === root) {
        copy.ziaHostShift = { x: 0, y: 0 };
        setCopyPos(copy, want.x, want.y);
        return;
      }
      if (state?.tabHostShift) {
        copy.ziaHostShift = state.tabHostShift;
        setCopyPos(copy, want.x - copy.ziaHostShift.x, want.y - copy.ziaHostShift.y);
        return;
      }
      copy.ziaHostShift = { x: 0, y: 0 };
      setCopyPos(copy, want.x, want.y);
      const now = copy.getBoundingClientRect();
      copy.ziaHostShift = { x: now.left + now.width / 2 - want.x, y: now.top + now.height / 2 - want.y };
      if (state) {
        state.tabHostShift = copy.ziaHostShift;
      }
      setCopyPos(copy, want.x - copy.ziaHostShift.x, want.y - copy.ziaHostShift.y);
    };

    const plainTabSize = () => {
      // (a tab on its own in the list: half of a split, or a tab in a
      // folder, is narrower, and an essential dragged off came out that size)
      const sample = [...gBrowser.visibleTabs].find(
        (tab) => !tab.hasAttribute("zen-essential") && !tab.hasAttribute("zen-empty-tab") && !tab.group && boundsOf(tab).height > 8
      );
      const splitBox = sample
        ? null
        : [...document.querySelectorAll("#tabbrowser-tabs tab-group[split-view-group] > .tab-group-container")].find(
            (box) => !box.closest(FOLDER_SELECTOR) && boundsOf(box).height > 8
          );
      const bg = boundsOf(sample?.querySelector(".tab-background") || splitBox);
      if (bg?.width) {
        return { width: bg.width, height: bg.height };
      }
      const sidebar = boundsOf(document.getElementById("navigator-toolbox"));
      return { width: (sidebar?.width || 240) - 16, height: 35 };
    };

    const sweepLeftovers = () => {
      if (!essentialDirty && !essentialDrag && !proxy && !landingTab) {
        return;
      }
      const keep = new Set([essentialDrag?.copy, proxy].filter(Boolean));
      for (const node of document.querySelectorAll(".tabbrowser-tab[zia-essential-proxy]")) {
        if (!keep.has(node)) {
          node.remove();
        }
      }
      if (!essentialDrag) {
        for (const tab of document.querySelectorAll(".tabbrowser-tab[zia-essential-dragged]")) {
          tab.removeAttribute("zia-essential-dragged");
          tab.style.visibility = "";
        }
      }
      if (!drag) {
        for (const tab of document.querySelectorAll(".tabbrowser-tab[zia-to-essential]")) {
          if (tab !== landingTab) {
            tab.removeAttribute("zia-to-essential");
          }
        }
      }
      if (!essentialDrag && !drag && !proxy && !landingTab) {
        essentialDirty = false;
      }
    };
    window.addEventListener("mousedown", () => {
      if (!drag && !essentialDrag) {
        sweepLeftovers();
      }
    }, true);
    new MutationObserver((records) => {
      for (const record of records) {
        for (const node of record.addedNodes) {
          if (node.nodeType === 1 && node.hasAttribute("zia-essential-proxy") && !liveCopies.has(node)) {
            dropCopy(node);
          }
        }
      }
    }).observe(document.getElementById("navigator-toolbox") || document.documentElement, { childList: true, subtree: true });

    // Zen's placeholder for a tab dragged over the essentials is a cell, and Zen sets the
    // grid's columns by cell count (eight essentials and it went three to a row) but shifts
    // the tiles by the old columns, past the sidebar's edge: the columns are kept meanwhile.
    new MutationObserver((records) => {
      for (const { target: grid, oldValue } of records) {
        const slot = grid.querySelector(":scope > vbox:not(.tabbrowser-tab)");
        if (!slot) {
          continue;
        }
        if (grid.ziaColumns?.slot !== slot) {
          grid.ziaColumns = { slot, value: oldValue };
        }
        const value = grid.ziaColumns.value;
        if (grid.getAttribute("data-hack-type") !== value) {
          if (value === null) {
            grid.removeAttribute("data-hack-type");
          } else {
            grid.setAttribute("data-hack-type", value);
          }
        }
      }
    }).observe(document.getElementById("navigator-toolbox") || document.documentElement, {
      subtree: true,
      attributes: true,
      attributeFilter: ["data-hack-type"],
      attributeOldValue: true,
    });

    window.addEventListener("mousemove", (event) => {
      if (essentialDrag && event.buttons === 0 && Date.now() - (essentialDrag.startedAt || 0) > 300) {
        endEssentialDrag();
      }
    }, true);

    const onEssentialStart = (event) => {
      const tab = event.target?.closest?.(".tabbrowser-tab[zen-essential]");
      if (!tab || tab.hasAttribute("zia-essential-proxy") || !featureOn("dia-tab-drag") || inLibrary(event)) {
        return;
      }
      essentialDragging = true;
      try {
        event.dataTransfer?.setDragImage(blankImage(), 0, 0);
      } catch (err) {
        noteError("tab dragging: essential drag picture", err);
      }
      if (essentialDrag) {
        essentialDrag.copy?.remove();
        essentialDrag.tab?.removeAttribute("zia-essential-dragged");
        essentialDrag = null;
      }
      sweepLeftovers();
      const tile = tab.getBoundingClientRect();
      const drawn = tab.querySelector(".tab-background")?.getBoundingClientRect() || tile;
      const copy = cloneCopy(tab);
      sizeCopy(copy, drawn.width, drawn.height);
      fitSplitHalves(copy, 0, tab.querySelector(".zia-split-half")?.getBoundingClientRect() || null);
      const point = pointerOf(event);
      setCopyPos(copy, drawn.left + drawn.width / 2, drawn.top + drawn.height / 2);
      root.appendChild(copy);
      try {
        window.gZenPinnedTabManager?.setEssentialTabIcon?.(copy);
      } catch (err) {
        noteError("tab dragging: onEssentialStart", err);
      }
      dressSplitCopy(copy, tab);
      tab.setAttribute("zia-essential-dragged", "true");
      root.setAttribute("zia-essential-dragging", "true");
      essentialDirty = true;
      noLanding();

      muteZenHaptics(true);
      // The drag starts on its own tile (which tileUnder skips), so the very
      // first neighbour it moves onto taps too.
      lastTileUnder = tab;
      lastTapPoint = null;
      essentialDrag = {
        tab,
        copy,
        tile: { width: drawn.width, height: drawn.height },
        offset: { x: point.x - (drawn.left + drawn.width / 2), y: point.y - (drawn.top + drawn.height / 2) },
        asTab: false,
        listOpen: false,
        plainSize: null,
        widthCache: new Map(),
        startedAt: Date.now(),
      };
    };

    const tileUnder = (point, skip) => {
      const grid = window.gZenWorkspaces?.getCurrentEssentialsContainer?.();
      for (const tile of (grid || document).querySelectorAll(".tabbrowser-tab[zen-essential]:not([zia-essential-proxy])")) {
        if (tile !== skip && inBox(tile, point)) {
          return tile;
        }
      }
      return null;
    };

    // A tab over the essentials taps as Zen moves the tiles aside for it (by the tile under
    // the pointer, it tapped crossing tiles that didn't move and missed some that did)
    let tileShiftTimer = 0;
    const tapOnTileShift = () => {
      if (tileShiftTimer) {
        return;
      }
      tileShiftTimer = setTimeout(() => {
        tileShiftTimer = 0;
        if (!drag?.essentials) {
          if (drag) {
            drag.tileShifts = null;
          }
          return;
        }
        const grid = window.gZenWorkspaces?.getCurrentEssentialsContainer?.();
        const tiles = grid ? [...grid.children].filter((cell) => cell.classList?.contains("tabbrowser-tab") && !cell.hasAttribute("zia-essential-proxy") && cell !== drag.tab) : [];
        const shifts = tiles.map((cell) => `${cell.style.transform}${cell.style.translate}`).join("|");
        if (drag.tileShifts != null && shifts !== drag.tileShifts) {
          tap();
        }
        drag.tileShifts = shifts;
      }, 0);
    };

    const OVER_GAP = {};
    let lastTileUnder = null;
    let lastTapPoint = null;
    let lastTapAt = 0;
    const tapOnNewTile = (point, skip) => {
      const tile = tileUnder(point, skip);
      if (tile && tile !== lastTileUnder && lastTileUnder !== null) {
        const box = tile.getBoundingClientRect();
        // half a tile on from the last tap, or long enough after: edge jitter doesn't tap twice,
        // but heading back over the same edge does
        const far =
          !lastTapPoint ||
          Math.abs(point.x - lastTapPoint.x) >= box.width / 2 ||
          Math.abs(point.y - lastTapPoint.y) >= box.height / 2 ||
          Date.now() - lastTapAt > 300;
        if (far) {
          tap();
          lastTapPoint = { x: point.x, y: point.y };
          lastTapAt = Date.now();
        }
      }
      if (tile) {
        lastTileUnder = tile;
        lastTapPoint ||= { x: point.x, y: point.y };
      } else if (skip && inBox(window.gZenWorkspaces?.getCurrentEssentialsContainer?.(), point)) {
        // over the essentials but on no tile (the drop's gap, or its own spot): the next tile is
        // a new one, so moving back onto the tile that just slid aside taps again
        lastTileUnder = OVER_GAP;
      }
    };

    const listRoom = { rows: null, pitch: 0, sep: null, sepTop: null, sepDelta: 0, first: undefined, folder: null };

    // An essential dragged into the list goes into a folder as a tab does:
    // over a closed folder (its end), between the tabs of an open one, or
    // over an open empty one's slot
    const listRoomFolder = (prev, first, y) => {
      if (!prev) {
        return null;
      }
      if (isFolderEl(prev.node) && isCollapsed(prev.node)) {
        // Once in, it stays until its bottom meets the slot's, as a tab's does (it's drawn
        // centred on the pointer, so half a row past the name, plus the gap): at four
        // tenths it left the folder with its bottom still well inside
        const reach = listRoom.folder === prev.node ? listRoom.pitch / 2 + 2 : listRoom.pitch * 0.4;
        return listMid(y) < prev.top + prev.height + reach ? prev.node : null;
      }
      const label = prev.node.classList?.contains("tab-group-label-container");
      const folder = label ? prev.node.parentElement : prev.node.parentElement?.closest?.(FOLDER_SELECTOR);
      if (!folder || !isFolderEl(folder) || isCollapsed(folder)) {
        return null;
      }
      const firstInside = first && folder.contains(first.node) && first.node !== folder.labelContainerElement;
      if (firstInside) {
        return folder;
      }
      if (label && folder.hasAttribute("zia-empty") && y < prev.top + prev.height * 2) {
        return folder;
      }
      return null;
    };
    const markListRoomFolder = (folder) => {
      if (listRoom.folder === folder) {
        return;
      }
      listRoom.folder?.removeAttribute("zia-drop-slot");
      listRoom.folder = folder || null;
      folder?.setAttribute("zia-drop-slot", "true");
    };
    const openListRoom = () => {
      listRoom.rows = measureRows(null);
      listRoom.sep = currentSeparator();
      listRoom.sepTop = listRoom.sep ? listRoom.sep.getBoundingClientRect().top : null;
      const side = (top) => (listRoom.sepTop == null ? 0 : top > listRoom.sepTop ? 1 : -1);
      const sorted = [...listRoom.rows].sort((a, b) => a.top - b.top);
      let best = Infinity;
      for (let i = 1; i < sorted.length; i++) {
        const gap = sorted[i].top - sorted[i - 1].top;
        if (side(sorted[i].top) === side(sorted[i - 1].top) && gap > 8 && gap < sorted[i - 1].height * 1.6 && gap < best) {
          best = gap;
        }
      }
      listRoom.pitch = best < Infinity ? best : (sorted[0]?.height || 35) + 4;
      listRoom.sepDelta = 0;
      listRoom.first = undefined;

      listRoom.button = newTabButton();
      // (its bottom: over the last row or the button itself the drop still
      // goes above it, so it makes way; its top left half a gap there)
      listRoom.buttonBottom = listRoom.button?.getBoundingClientRect().bottom ?? null;
      listRoom.buttonDelta = 0;

      unclipAround(listRoom.button || listRoom.rows[listRoom.rows.length - 1]?.node);
    };
    // Where it counts as being, for where it goes: as a dragged tab's, a row past
    // once it's 8px into where that row is shown, pushed down to make room. By the
    // rows' own middles it went into a folder, and out, three quarters of a row early.
    const listAt = (y) => y - (listRoom.pitch / 2 + 8);
    // The cuts a tab coming up past the separator uses, by the dragged row's middle (listAt
    // plus half a tab and 8px): above the separator until four fifths of a tab past its top,
    // and into the closed folder before it only four tenths of a tab into that folder's slot.
    // Cut at the separator's top and the folder's bottom, the place after the last folder
    // (the line right under it) was a sliver: it went into the folder sooner, and skipped it.
    const listMid = (y) => y + listRoom.pitch / 2 + 8;
    const aboveListSep = (y) => listRoom.sepTop != null && listMid(y) < listRoom.sepTop + listRoom.pitch * 0.8;
    const shapeListRoom = (pointerY) => {
      if (!listRoom.rows) {
        openListRoom();
      }
      const vp = viewportRange();
      const y = listAt(pointerY);
      let first = null;
      let prev = null;
      for (const row of listRoom.rows) {
        const down = row.mid > y;
        if (down && !first) {
          first = row;
        }
        if (!down) {
          prev = row;
        }
        const delta = down ? listRoom.pitch : 0;
        row.delta = delta;
        syncRowPlacement(row, delta, vp);
      }
      if (listRoom.sep) {
        const delta = aboveListSep(y) ? listRoom.pitch : 0;
        if (listRoom.sepDelta !== delta) {
          listRoom.sepDelta = delta;
          place(listRoom.sep, delta, false);
        }
      }
      if (listRoom.button && listRoom.buttonBottom != null) {
        // New Tab at the top (Zen's option) sits under the separator, where nothing drops above
        // it: it moves with the separator rather than making way as at the foot of the list
        const delta = newTabOnTop() ? listRoom.sepDelta : listRoom.buttonBottom > y ? listRoom.pitch : 0;
        if (listRoom.buttonDelta !== delta) {
          listRoom.buttonDelta = delta;
          place(listRoom.button, delta, false);
        }
      }
      // a tap as the rows make way, or going into or out of a folder, as a tab's drag taps
      const folder = listRoomFolder(prev, first, y) || null;
      if (listRoom.first !== undefined && (first !== listRoom.first || folder !== listRoom.folder)) {
        tap();
      }
      listRoom.first = first;
      markListRoomFolder(folder);
      paintFolders({
        rows: listRoom.rows,
        target: { folder: listRoom.folder, slotTop: prev ? prev.top + prev.height : null },
        pitch: listRoom.pitch,
        height: listRoom.pitch,
        skip: () => false,
        outer: null,
        moving: null,
      });
    };
    const closeListRoom = (keepCache = false) => {
      if (!listRoom.rows) {
        return;
      }
      for (const row of listRoom.rows) {
        row.delta = 0;
        if (row.placedY !== undefined && row.placedY !== 0) {
          row.placedY = 0;
          place(row.node, 0, false);
        }
      }
      if (listRoom.sep && listRoom.sepDelta) {
        listRoom.sepDelta = 0;
        place(listRoom.sep, 0, false);
      }
      if (listRoom.button && listRoom.buttonDelta) {
        listRoom.buttonDelta = 0;
        place(listRoom.button, 0, false);
      }
      markListRoomFolder(null);
      clearFolderPaint();
      listRoom.first = undefined;
      if (!keepCache) {
        reclip();
        listRoom.rows = null;
      }
    };

    const dropIntoListRoom = (tab, y) => {
      const first = listRoom.first || null;
      const sep = listRoom.sep;
      const sepTop = listRoom.sepTop;
      const below = sepTop != null && !aboveListSep(listAt(y));
      const folder = listRoom.folder?.isConnected ? listRoom.folder : null;
      markListRoomFolder(null);
      listRoom.rows = null;
      listRoom.first = undefined;
      // Zen takes the tab out of the essentials in its own time after the drop: it's placed
      // once that's happened (or Zia does it after a second), or Zen's own placing (the end
      // of the list) stuck
      return new Promise((resolve) => {
        let frames = 0;
        const whenOut = () => {
          if (tab.isConnected && tab.hasAttribute("zen-essential")) {
            if (++frames < 60) {
              requestAnimationFrame(whenOut);
              return;
            }
            try {
              window.gZenPinnedTabManager?.removeEssentials?.(tab, false);
            } catch (err) {
              noteError("tab dragging: out of the essentials", err);
            }
          }
          place();
          holdDropped();
          resolve();
        };
        requestAnimationFrame(whenOut);
      });

      // It lands under the pointer, which the browser doesn't see until it next moves: its x
      // (or -) is kept on, as for a dropped tab (nothing under the pointer at the drop counts)
      function holdDropped() {
        if (!tab.isConnected || tab.hasAttribute("zen-essential") || tab.group?.hasAttribute("split-view-group")) {
          return;
        }
        try {
          shownAtDrop = { row: null, buttons: [] };
          heldFolder = null;
          heldPinned = null;
          holdFolderHover(tab);
        } catch (err) {
          noteError("tab dragging: hold the dropped essential", err);
        }
      }

      function place() {
        try {
          if (!tab.isConnected || tab.hasAttribute("zen-essential")) {
            return;
          }
          // A split essential: its split goes straight to the spot
          if (tab.ziaSplit?.id) {
            splitBackToList(tab, (group, tabs) => {
              for (const t of tabs) {
                pinFor(t, !below);
              }
              if (folder) {
                const inside = first && folder.contains(first.node) ? first : null;
                splitIntoFolder(group, folder, { first: false, atEnd: !inside, next: inside });
                return;
              }
              if (first && (below || sepTop == null || first.top < sepTop)) {
                placeBefore(group, topLevel(first));
              } else if (!below && sep) {
                placeBefore(group, sep);
              } else {
                gBrowser.moveTabToEnd?.(group);
              }
            });
            return;
          }
          pinFor(tab, !below);
          if (folder) {
            if (isCollapsed(folder)) {
              parkInFolder(tab, folder);
            } else if (first && folder.contains(first.node) && gBrowser.isTab(first.node)) {
              placeBefore(tab, first.node);
            } else {
              folder.addTabs?.([tab]);
            }
            return;
          }
          if (first && (below || sepTop == null || first.top < sepTop)) {
            placeBefore(tab, topLevel(first));
          } else if (!below && sep) {
            placeBefore(tab, sep);
          } else {
            gBrowser.moveTabToEnd?.(tab);
          }
        } catch (err) {
          console.error("[Zia] Placing the essential in the list failed:", err);
        }
      }
    };

    // The essentials slide from where they were to where a change puts them
    const slideTiles = (change) => {
      const grid = window.gZenWorkspaces?.getCurrentEssentialsContainer?.();
      const tiles = grid ? [...grid.querySelectorAll(":scope > .tabbrowser-tab")].filter((t) => !t.hasAttribute("zia-essential-proxy")) : [];
      const was = new Map(tiles.map((t) => [t, boundsOf(t)]));
      change();
      for (const t of tiles) {
        const from = was.get(t);
        const to = t.getBoundingClientRect();
        if (!from.width || !to.width) {
          continue;
        }
        const dx = from.left - to.left;
        const dy = from.top - to.top;
        if (Math.abs(dx) >= 0.5 || Math.abs(dy) >= 0.5) {
          t.animate([{ translate: `${dx}px ${dy}px` }, { translate: "0 0" }], { duration: 180, easing: "cubic-bezier(0.2, 0.8, 0.2, 1)" });
        }
      }
    };

    // An essential dragged out over the page (to the split cards) turns into
    // its page's picture, as a tab does, and back into its tile coming back
    // (it stayed a tile out there)
    const essentialThumb = (state, point) => {
      if (diaSplitSuppressesThumb(state?.tab, point?.x ?? 0, point?.y ?? 0)) {
        if (state.thumb) {
          clearTimeout(state.thumbTimer);
          state.thumb.remove();
          state.thumb = null;
        }
        if (!state.copy.hasAttribute("zia-over-page")) {
          state.copy.setAttribute("zia-over-page", "true");
          tap();
        }
        return;
      }
      if (!state.thumb || state.thumb.hasAttribute("zia-leaving")) {
        clearTimeout(state.thumbTimer);
        state.thumb?.remove();
        const node = document.createElementNS(XHTML_NS, "div");
        node.id = "zia-drag-thumb";
        fitThumb(node, boundsOf(state.copy));
        root.appendChild(node);
        node.getBoundingClientRect();
        state.thumb = node;
        state.copy.setAttribute("zia-over-page", "true");
        tap();
      }
      fillPicture(state.thumb, state.tab);
      const size = pictureSize();
      sizeThumb(state.thumb, size.width, size.height);
      state.thumb.style.left = `${Math.round(point.x)}px`;
      state.thumb.style.top = `${Math.round(point.y)}px`;
    };
    const essentialThumbBack = (state) => {
      const node = state.thumb;
      if (!node) {
        state.copy?.removeAttribute("zia-over-page");
        return;
      }
      if (node.hasAttribute("zia-leaving")) {
        return;
      }
      node.setAttribute("zia-leaving", "true");
      fitThumb(node, boundsOf(state.copy));
      state.thumbTimer = setTimeout(() => {
        node.remove();
        if (state.thumb === node) {
          state.thumb = null;
          state.copy?.removeAttribute("zia-over-page");
        }
      }, THUMB_MS);
    };

    const onEssentialOver = (event) => {
      const state = essentialDrag;
      if (!state?.copy?.isConnected) {
        return;
      }
      const point = pointerOf(event);
      if (!point.x && !point.y) {
        return;
      }
      const toolbox = document.getElementById("navigator-toolbox");
      const sideBox = boundsOf(toolbox);
      if (sideBox?.width && !event.target?.closest?.("#navigator-toolbox") && (point.x < sideBox.left || point.x > sideBox.right)) {
        essentialThumb(state, point);
        return;
      }
      essentialThumbBack(state);
      tapOnNewTile(point, state.tab);
      const essentials = document.getElementById("zen-essentials");
      const overTiles = !!event.target?.closest?.("#zen-essentials") || inBox(essentials, point) || overAnyTile(point);
      // A row only once below the essentials altogether, so a drag along their last row stays
      // a tile; by their bottom as the drag began (afresh, the grid losing a row moved the line
      // past the pointer and back, flipping between tile and row)
      state.bottom ??= essentialsBottom();
      const asTab = !overTiles && inBox(toolbox, point) && point.y > state.bottom + 8;
      const copy = state.copy;
      if (asTab && !state.plainSize) {
        state.plainSize = plainTabSize();
      }
      if (asTab !== state.asTab) {
        state.asTab = asTab;
        state.rowFor = undefined;
        easeSize(copy, ESSENTIAL_MS);
        // (the others close up behind it out over the list, and open again if it comes back;
        // the only one keeps its cell: given up, the essentials emptied, the list jumped up under
        // the pointer and the row flashed over the first tab)
        const others = [...(essentialsGrid()?.querySelectorAll(".tabbrowser-tab[zen-essential]:not([zia-essential-proxy])") || [])].some((tile) => tile !== state.tab);
        if (others) {
          slideTiles(() => state.tab.toggleAttribute("zia-essential-out", asTab));
        }
        state.curBottom = essentialsBottom();
        const current = boundsOf(copy);
        // Keep copy mounted on documentElement instead of reparenting into/out of
        // #tabbrowser-tabs (which triggered a ~20ms tab-strip reflow on every crossing).
        sizeCopy(copy, current.width, current.height);
        copy.getBoundingClientRect();
        for (const name of ["zen-essential", "pinned"]) {
          if (asTab) {
            copy.removeAttribute(name);
          } else {
            copy.setAttribute(name, "true");
          }
        }
        fadeSplitContent(copy, ESSENTIAL_MS);
        const size = asTab ? state.plainSize : state.tile;
        sizeCopy(copy, size.width, size.height);
        state.offset = asTab ? { x: 0, y: 0 } : state.offset;
      }
      // (as a row, the width a tab takes where it would go: over a folder, its
      // tabs' narrower width, as a dragged tab does; it stayed full width)
      let row = null;
      if (asTab) {
        state.listOpen = true;
        shapeListRoom(point.y);
        const key = listRoom.folder || "plain";
        if (!state.widthCache.has(key)) {
          state.widthCache.set(key, widthFor(listRoom.folder));
        }
        row = state.widthCache.get(key);
        if (row && state.rowFor !== key) {
          state.rowFor = key;
          sizeCopy(copy, row.right - row.left, state.plainSize.height);
        }
      } else if (state.listOpen) {
        state.listOpen = false;
        closeListRoom(true);
      }
      const x = !asTab
        ? point.x - state.offset.x
        : row
          ? (row.left + row.right) / 2
          : (sideBox.left || 0) + 8 + state.plainSize.width / 2;
      // (as a row, never over the essentials: turned into a row just below
      // them, it's centred on the pointer, and its top half showed over them)
      const curBottom = state.curBottom ?? state.bottom;
      const y = asTab ? Math.max(point.y, curBottom + state.plainSize.height / 2 + 2) : point.y - state.offset.y;
      const shift = copy.ziaHostShift || { x: 0, y: 0 };
      setCopyPos(copy, x - shift.x, y - shift.y);
    };

    const dropPastLast = (tab, point) => {
      const grid = window.gZenWorkspaces?.getCurrentEssentialsContainer?.();
      const tiles = [...(grid || document).querySelectorAll(".tabbrowser-tab[zen-essential]:not([zia-essential-proxy])")].filter(
        (tile) => tile !== tab && tile.getBoundingClientRect().width > 8
      );
      const last = tiles[tiles.length - 1];
      if (!last || !point) {
        return;
      }
      const box = last.getBoundingClientRect();
      const past = point.y > box.bottom || (point.y >= box.top && point.x > box.left + box.width / 2);
      if (!past) {
        return;
      }
      setTimeout(() => {
        if (tab.isConnected && tab.hasAttribute("zen-essential") && last.isConnected && tab.previousElementSibling !== last) {
          try {
            gBrowser.moveTabAfter(tab, last);
          } catch (err) {
            console.error("[Zia] Could not move the essential to the end:", err);
          }
        }
      }, 0);
    };

    const endEssentialDrag = (event) => {
      const state = essentialDrag;
      essentialDrag = null;
      essentialDragging = false;
      root.removeAttribute("zia-essential-dragging");
      if (!state) {
        return;
      }
      clearTimeout(state.thumbTimer);
      state.thumb?.remove();
      state.thumb = null;
      if (event?.type === "drop") {
        const point = pointerOf(event);
        const essentials = document.getElementById("zen-essentials");
        if (inBox(essentials, point) || event.target?.closest?.("#zen-essentials") || overAnyTile(point)) {
          state.asTab = false;
          dropPastLast(state.tab, point);
        } else if (state.asTab && listRoom.rows) {
          state.placing = dropIntoListRoom(state.tab, point.y);
        }
      }
      if (listRoom.rows) {
        closeListRoom();
      }
      muteZenHaptics(false);
      essentialDropped = event?.type === "drop" ? state.tab : null;
      setTimeout(sweepLeftovers, 400);
      const copy = state.copy;
      const reveal = (now = false) => {
        state.tab.style.visibility = "";
        state.tab.removeAttribute("zia-essential-dragged");
        state.tab.removeAttribute("zia-essential-out");
        // (dropped into the list, the tab's already showing in its place:
        // the copy goes with it, not a frame later)
        if (now === true) {
          copy.remove();
        } else {
          requestAnimationFrame(() => copy.remove());
        }
      };
      // Dropped among the essentials: the tile glides from where it was let
      // go into its place (once that's settled) before the real one shows
      const glideHome = () => {
        // dropped into the list: it shows once it's in its place, not first
        // wherever Zen put it
        if (state.placing) {
          state.placing.finally(() => reveal(true));
          return;
        }
        if (!event || state.asTab || !copy.isConnected || !state.tab.isConnected ||
            !state.tab.hasAttribute("zen-essential") || matchMedia("(prefers-reduced-motion: reduce)").matches) {
          reveal();
          return;
        }
        // Heads for wherever the tile is on each frame, so it still lands
        // right while Zen is sliding the tiles into their new order
        const shift = copy.ziaHostShift || { x: 0, y: 0 };
        // from where it was last drawn under the pointer (its left and top
        // are its centre), not wherever Zen's drop may have knocked it
        const from = copy.getBoundingClientRect();
        const start = Number.isFinite(copy.ziaPosX) && Number.isFinite(copy.ziaPosY)
          ? { x: copy.ziaPosX + shift.x, y: copy.ziaPosY + shift.y }
          : { x: from.left + from.width / 2, y: from.top + from.height / 2 };
        // the same glide as a dropped tab or folder (LAND_MS, LAND_EASE)
        const began = performance.now();
        copy.style.setProperty("transition", "none", "important");
        const follow = () => {
          if (!copy.isConnected || !state.tab.isConnected) {
            reveal();
            return;
          }
          const box = state.tab.getBoundingClientRect();
          const drawn = state.tab.querySelector(".tab-background")?.getBoundingClientRect() || box;
          const to = { x: box.left + box.width / 2, y: drawn.top + drawn.height / 2 };
          const t = Math.min(1, (performance.now() - began) / LAND_MS);
          const ease = landEase(t);
          setCopyPos(copy, start.x + (to.x - start.x) * ease - shift.x, start.y + (to.y - start.y) * ease - shift.y);
          if (t < 1) {
            requestAnimationFrame(follow);
          } else {
            reveal();
          }
        };
        requestAnimationFrame(follow);
      };
      setTimeout(glideHome, 0);
    };

    window.addEventListener("dragstart", onEssentialStart, true);
    window.addEventListener("dragover", onEssentialOver, true);
    window.addEventListener("drop", endEssentialDrag, true);
    window.addEventListener("dragend", endEssentialDrag, true);

    window.addEventListener("dragover", onOver, true);
    document.getElementById("tabbrowser-tabs")?.addEventListener("dragover", onOver, true);
    window.addEventListener("dragover", fixDrop);
    // Firefox moves the dragged tab too, after Zia, and stops it at the last tab: under the
    // list its move won, two of the tab showing. Zia's move is put back after Firefox's go.
    window.addEventListener("dragover", () => {
      const moving = drag?.moving;
      if (!moving?.isConnected || drag.away || drag.essentials || drag.splitEssential) {
        return;
      }
      if (moving.style.getPropertyPriority("transform") !== "important") {
        place(moving, lastDy, true);
      }
    });

    window.addEventListener(
      "drop",
      (event) => {
        if (raf && drag) {
          cancelAnimationFrame(raf);
          raf = 0;
          apply(lastDy);
        }
        const tab = drag?.tab;
        heldFolder = null;
        heldPinned = null;

        if (tab && drag.splitEssential) {
          event.preventDefault();
          event.stopPropagation();
          let essential = null;
          // (it goes where the cell was opened for it)
          const before = splitSlot?.isConnected ? splitSlot.nextElementSibling : null;
          try {
            essential = addSplitToEssentials(tab);
            if (essential && before?.hasAttribute?.("zen-essential") && before !== essential) {
              gBrowser.moveTabBefore(essential, before);
            }
          } catch (err) {
            console.error("[Zia] Could not make a split essential:", err);
          }
          if (essential) {
            // hidden where it lands until the tile flying to it gets there
            essential.setAttribute("zia-to-essential", "true");
            essentialDirty = true;
            landProxy(essential);
          } else {
            hideProxy();
          }
          return;
        }
        if (tab && !drag.essentials && !drag.folder && !drag.split) {
          const point = pointerOf(event);
          const over = event.target;
          if (
            over?.closest?.("#zen-essentials, .zen-essentials-container") ||
            inBox(document.getElementById("zen-essentials"), point) ||
            inBox(window.gZenWorkspaces?.getCurrentEssentialsContainer?.(), point)
          ) {
            drag.essentials = true;
            drag.target = null;
          }
        }
        if (tab && drag.essentials) {
          if (drag.noTiles) {
            setTimeout(() => {
              try {
                window.gZenPinnedTabManager?.addToEssentials?.(tab);
              } catch (err) {
                console.error("[Zia] Could not add the first essential:", err);
              }
            }, 0);
          }
          landProxy(tab);
        } else if (drag?.folder && !drag.away && drag.target) {
          const folder = drag.folder;
          const target = drag.target;
          // Into a closed folder Zia puts it there, Zen's drop not run: that opened the folder,
          // the dropped one missing for a frame, and left it open. Into an empty one too: Zen
          // moved it back out under the folder after Zia had put it in, and the folder, emptied,
          // shut over the gap
          if (target.folder && (isCollapsed(target.folder) || target.folder.hasAttribute("zia-empty")) && target.folder !== folder && !folder.contains(target.folder)) {
            event.preventDefault();
            event.stopPropagation();
          }
          // (the folder it goes into keeps its hover box too, as for a tab:
          // it went blank until the pointer next moved)
          heldFolder = target.folder || null;
          pendingFinish = true;
          setTimeout(() => {
            try {
              finishFolderDrop(folder, target);
              // (held where it was let go in the same step, as a tab is: a frame showed it at its
              // new place still shifted by the drag, up and back down)
              repinLanding?.();
            } catch (err) {
              console.error("[Zia] Folder drop failed:", err);
            }
            pendingFinish = false;
          }, 0);
        } else if (tab && !drag.folder && !drag.away && drag.target?.hand) {
          const target = drag.target;
          // Zia places it, Zen's drop not run: told to drop it where it was, Zen still took a tab
          // in a closed folder out of it for a frame (its favicon flashing left of where it lands).
          // Several selected go with it (finishDrop), in the order they're in now.
          const party = tab.multiselected
            ? gBrowser.selectedTabs.filter((t) => t.isConnected && !t.hasAttribute("zen-essential") && !t.group?.hasAttribute?.("split-view-group"))
            : null;
          event.preventDefault();
          event.stopPropagation();
          heldFolder = target.folder || null;
          heldPinned = !target.below;
          pendingFinish = true;
          // Put in place as the drop settles, in the same step (see settle): a moment later, the
          // room made for it in a folder had closed and it showed outside, full width, for a frame.
          // When invoked synchronously inside settle(), glideIn() runs on rAF before the very next
          // paint and already performs settleDroppedWidth + getBoundingClientRect once, avoiding
          // redundant synchronous layout flushes inside the drop handler.
          const run = (sync = false) => {
            try {
              finishDrop(tab, target, party);
              if (!sync) {
                // (its width put right as it moves: the row's new width showed
                // first otherwise, 14px narrower)
                refitLanding?.();
                repinLanding?.();
              }
              refitHeld?.();
            } catch (err) {
              console.error("[Zia] Tab drop failed:", err);
            }
            pendingFinish = false;
          };
          const syncRun = () => run(true);
          finishNow = syncRun;
          setTimeout(() => {
            if (finishNow === syncRun) {
              finishNow = null;
              run(false);
            }
          }, 0);
        } else if (tab && !drag.folder && !drag.away && !drag.essentials && !drag.splitEssential && !drag.target?.hand) {
          // Since Zia skips Zen's _animateTabMove over the tab list, populate
          // dragData's drop target directly from drag.target before Zen's handle_drop.
          const data = tab._dragData;
          if (data && drag.target) {
            if (drag.target.next && drag.target.sameNext && drag.target.next.item) {
              data.dropElement = drag.target.next.item;
              data.dropBefore = true;
              if (typeof drag.target.next.item.elementIndex === "number") {
                data.animDropElementIndex = drag.target.next.item.elementIndex;
              }
            } else if (drag.target.prev?.item && !!drag.target.prev.item.pinned === !!tab.pinned) {
              data.dropElement = drag.target.prev.item;
              data.dropBefore = false;
              if (typeof drag.target.prev.item.elementIndex === "number") {
                data.animDropElementIndex = drag.target.prev.item.elementIndex;
              }
            } else {
              fixDrop(event);
            }
          }
        }
        const dnd = gBrowser.tabContainer.tabDragAndDrop;
        if (dnd) {
          dnd._dontAnimateTabMove = true;
        }
      },
      true
    );
    let lockTimer = 0;
    let blockAnimUntil = 0;
    const ui = window.gZenUIManager;
    if (ui?.elementAnimate && !ui.elementAnimate.ziaTabLock) {
      const originalAnimate = ui.elementAnimate.bind(ui);
      const wrappedAnimate = function (ele, ...args) {
        if (Date.now() < blockAnimUntil && ele?.closest?.("#tabbrowser-tabs")) {
          ele.style.removeProperty("transform");
          return Promise.resolve();
        }
        return originalAnimate(ele, ...args);
      };
      wrappedAnimate.ziaTabLock = true;
      ui.elementAnimate = wrappedAnimate;
    }
    const MOVEMENT = new Set(["transform", "translate"]);
    const movesOnly = (anim) => {
      try {
        const frames = anim.effect?.getKeyframes?.() || [];
        const props = new Set();
        for (const frame of frames) {
          for (const key of Object.keys(frame)) {
            if (!["offset", "computedOffset", "easing", "composite"].includes(key)) {
              props.add(key);
            }
          }
        }
        return props.size > 0 && [...props].every((prop) => MOVEMENT.has(prop));
      } catch (err) {
        return false;
      }
    };

    const unclipped = [];
    const unclipAround = (node) => {
      const stop = document.getElementById("navigator-toolbox");
      const remember = (el, props) => {
        unclipped.push([el, props.map((prop) => [prop, el.style.getPropertyValue(prop), el.style.getPropertyPriority(prop)])]);
      };
      // (every ancestor read first, then the clipping ones changed: a change before the
      // next read made the browser lay the sidebar out again for each one, slow on
      // Windows at the start of every drag, #566)
      const clipping = (el) => {
        const style = getComputedStyle(el);
        const clips =
          ["hidden", "auto", "scroll", "clip"].includes(style.overflowY) || /paint|strict|content/.test(style.contain);
        const scrolls = el.scrollTop > 0 || el.scrollHeight > el.clientHeight + 1;
        return clips && !scrolls;
      };
      const lifted = [];
      let el = node?.parentNode;
      while (el && el !== stop && el !== document.documentElement) {
        if (el.nodeType === 1) {
          lifted.push(el);
          const inner = el.shadowRoot?.querySelector?.('[part~="scrollbox"]');
          if (inner) {
            lifted.push(inner);
          }
        }
        el = el.parentNode || el.host;
      }
      const props = ["overflow", "overflow-x", "overflow-y", "contain"];
      // (never a scroll box, such as the tab list's own: let out, Firefox builds it and every
      // row in it again, and once more as it's put back, about 1,000 rows' worth at the start
      // of every drag and as many at the drop, the drag starting late on Windows; #566)
      const scrollBox = (style) => ["hidden", "auto", "scroll"].includes(style.overflowY) || ["hidden", "auto", "scroll"].includes(style.overflowX);
      for (const each of lifted.filter(clipping).filter((el) => !scrollBox(getComputedStyle(el)))) {
        remember(each, props);
        for (const prop of props) {
          each.style.setProperty(prop, prop === "contain" ? "none" : "visible", "important");
        }
      }
    };
    const reclip = () => {
      while (unclipped.length) {
        const [el, props] = unclipped.pop();
        for (const [prop, value, priority] of props) {
          if (value) {
            el.style.setProperty(prop, value, priority);
          } else {
            el.style.removeProperty(prop);
          }
        }
      }
    };

    // What's just dropped keeps its hover look (box, x): the drag's look ends a frame before
    // the browser sees the pointer still over it, and Firefox forgets what's hovered until the
    // pointer next moves (Zen shows x and - only on hover), so what showed is noted and kept
    let shownAtDrop = { row: null, buttons: [] };
    window.addEventListener("drop", (event) => {
      shownAtDrop = { row: null, buttons: [] };
      const point = pointerOf(event);
      const row = document.elementsFromPoint(point.x, point.y)
        .map((el) => el.closest?.(".tabbrowser-tab:not([zia-essential-proxy]), zen-folder, tab-group"))
        .find(Boolean);
      if (!row) {
        return;
      }
      // a split shows the x of both its tabs while it's hovered
      const split = row.closest?.("tab-group[split-view-group]");
      const rows = split ? [...split.querySelectorAll(".tabbrowser-tab")] : [row];
      const buttons = rows.flatMap((one) => [...one.querySelectorAll(".tab-close-button, .tab-reset-button")]).filter((button) => {
        if (!rows.includes(button.closest(".tabbrowser-tab, zen-folder, tab-group"))) {
          return false;
        }
        const box = button.getBoundingClientRect();
        return box.width > 0 && getComputedStyle(button).display !== "none";
      });
      shownAtDrop = { row: row.closest(".tabbrowser-tab") || null, buttons };
    }, true);

    const holdFolderHover = (folder) => {
      const held = [folder];
      // a tab dropped into a folder: the folder keeps its hover box too
      if (heldFolder?.isConnected && !held.includes(heldFolder)) {
        held.push(heldFolder);
      }
      heldFolder = null;
      if (shownAtDrop.row && shownAtDrop.row !== folder && shownAtDrop.row.isConnected) {
        held.push(shownAtDrop.row);
      }
      let buttons = shownAtDrop.buttons.filter((button) => button.isConnected);
      shownAtDrop = { row: null, buttons: [] };
      // The dragged tab lets the pointer through, so its own button wasn't noted: dropped into
      // a folder it showed nothing until the browser found the pointer on it (a split: both
      // its tabs' x, as it shows both while hovered)
      const dropSplit = gBrowser.isTab(folder) && folder.group?.hasAttribute?.("split-view-group") ? folder.group : null;
      if (gBrowser.isTab(folder) && !buttons.some((button) => (dropSplit || folder).contains(button))) {
        for (const tab of dropSplit ? [...dropSplit.querySelectorAll(".tabbrowser-tab")] : [folder]) {
          const own = tab.querySelector(tab.pinned ? ".tab-reset-button" : ".tab-close-button");
          if (own) {
            buttons.push(own);
          }
        }
      }
      for (const node of held) {
        node.setAttribute("zia-hover-held", "true");
      }
      for (const button of buttons) {
        button.setAttribute("zia-held-shown", "true");
      }
      // A tab dropped into a folder is pinned there and shows a - where it had an x (the other
      // way pulled out): swapped as soon as it's let go, not when the pointer next moved
      refitHeld = (pinned) => {
        buttons = buttons.map((button) => {
          const tab = button.closest(".tabbrowser-tab");
          const want = pinned ?? tab?.pinned;
          tab?.toggleAttribute("zia-held-pinned", !!want && !tab.pinned);
          const kind = want ? ".tab-reset-button" : ".tab-close-button";
          const right = tab?.isConnected && !button.matches(kind) ? tab.querySelector(kind) : null;
          if (!right) {
            return button;
          }
          button.removeAttribute("zia-held-shown");
          right.setAttribute("zia-held-shown", "true");
          return right;
        });
      };
      if (heldPinned != null) {
        refitHeld(heldPinned);
      }
      heldPinned = null;
      let timer = 0;
      // Over a node by where the pointer is, not :hover: Zen tidies a folder just after a drop
      // and Firefox forgets the hover, so a move then let go and the folder's box flashed
      const over = (node, event) => {
        if (node.matches(":hover")) {
          return true;
        }
        if (!event?.clientX && !event?.clientY) {
          return false;
        }
        const box = node.getBoundingClientRect();
        return event.clientX >= box.left && event.clientX <= box.right && event.clientY >= box.top && event.clientY <= box.bottom;
      };
      const check = (event) => {
        if (!held.some((node) => node.isConnected && over(node, event))) {
          release();
          return;
        }
        // a button is held only while the pointer is on its own tab (on to the next tab in the
        // same folder, both showed their -)
        buttons = buttons.filter((button) => {
          const tab = button.closest(".tabbrowser-tab");
          // (a split's x's are held while it's hovered, either tab)
          const host = tab?.closest("tab-group[split-view-group]") || tab;
          if (host && over(host, event)) {
            return true;
          }
          button.removeAttribute("zia-held-shown");
          tab?.removeAttribute("zia-held-pinned");
          if (tab && held.includes(tab)) {
            tab.removeAttribute("zia-hover-held");
          }
          return false;
        });
      };
      const release = () => {
        if (releaseHeld === release) {
          releaseHeld = null;
        }
        refitHeld = null;
        for (const node of held) {
          node.removeAttribute("zia-hover-held");
        }
        for (const button of buttons) {
          button.removeAttribute("zia-held-shown");
          button.closest(".tabbrowser-tab")?.removeAttribute("zia-held-pinned");
        }
        window.removeEventListener("mousemove", check, true);
        clearTimeout(timer);
      };
      window.addEventListener("mousemove", check, true);
      timer = setTimeout(release, 4000);
      releaseHeld?.();
      releaseHeld = release;
    };

    let droppedFrom = null;
    let isRealDrop = false;
    let pendingFinish = false;
    let heldFolder = null;
    let repinLanding = null;
    let refitLanding = null;
    let finishNow = null;
    let refitHeld = null;
    let heldPinned = null;
    let dragGen = 0;
    let settledGen = -1;
    let wipeRaf = 0;
    let activeUnlock = null;
    let releaseHeld = null;
    window.addEventListener("drop", () => (isRealDrop = true), true);
    window.addEventListener("dragstart", () => (isRealDrop = false), true);
    // Held over a space's icon, Zen switches to that space mid-drag, and the rest of the drag
    // is Zen's: Zia's moved rows were the space it left, hidden now, and it went on steering the
    // drop by them (fixDrop), so the tab landed back in that space, pinned there (#488). Zen
    // announces no switch (ZenWorkspacesUIUpdate only comes at start-up), so it's seen as the
    // drag goes on, and Zia lets go: its rows put back and its steering stopped, Zen's drop
    // left as it is. (Not settle(): that turns Zen's drop off, and in 2.113.0 the tab went
    // back where it was.)
    const releaseToZen = (event) => {
      const tab = drag.split || drag.tab;
      zenDragImage = true;
      try {
        const dnd = gBrowser.tabContainer.tabDragAndDrop;
        if (dnd?._tempDragImageParent && !dnd._tempDragImageParent.isConnected && dnd._ziaDetachedDragImgParent?.isConnected) {
          dnd._ziaDetachedDragImgParent.appendChild(dnd._tempDragImageParent);
          dnd._ziaDetachedDragImgParent = null;
        }
        const image = dnd?.originalDragImageArgs;
        if (image?.length) {
          event.dataTransfer?.updateDragImage(...image);
        }
      } catch (err) {
        noteError("tab dragging: Zen's picture back", err);
      }
      hideThumb(true);
      clearMoved();
      if (drag.folder) {
        unmorphFolder(drag.folder);
      }
      easeOutWidth(tab);
      makeRoom(null);
      dropProxy();
      drag = null;
      pending = null;
      clearDragScope();
      document.documentElement.removeAttribute("zia-dragging-tab");
    };
    // A tab (or a split) goes with the drag instead: moved into the space now showing, and
    // dragged on there as before, under the pointer and inside the sidebar until pulled out to
    // the page. Handed to Zen, its loose picture went anywhere, over the split's panes too.
    // (A folder, a tab in one, or several at once: still handed to Zen.)
    const followIntoSpace = (event) => {
      const { tab, folder, companions } = drag;
      const space = window.gZenWorkspaces?.activeWorkspace;
      const group = tab?.group;
      if (folder || companions || !tab?.isConnected || (group && !group.hasAttribute?.("split-view-group")) || !space) {
        releaseToZen(event);
        return;
      }
      hideThumb(true);
      clearMoved();
      easeOutWidth(drag.split || tab);
      makeRoom(null);
      dropProxy();
      drag = null;
      pending = null;
      clearDragScope();
      try {
        window.gZenWorkspaces.moveTabsToWorkspace([tab], space);
      } catch (err) {
        noteError("tab dragging: follow into space", err);
        document.documentElement.removeAttribute("zia-dragging-tab");
        return;
      }
      begin(tab, event);
      if (drag) {
        // (measured from the tab's new place, at the end of the list: under the pointer now)
        const box = (drag.moving || tab).getBoundingClientRect();
        drag.clientY = box.top + box.height / 2;
        drag.screenY = 0;
      }
    };
    window.addEventListener(
      "dragover",
      (event) => {
        if (drag && drag.space !== window.gZenWorkspaces?.activeWorkspace) {
          followIntoSpace(event);
        }
      },
      true
    );

    const settle = () => {
      // Avoid redundant re-settling on dragend / setTimeout(0) when drop already settled
      // this drag generation (each extra settle otherwise triggered a full style flush
      // and spawned duplicate 400ms rAF wipe loops).
      if (
        settledGen === dragGen &&
        !drag &&
        !essentialDropped &&
        !finishNow &&
        !moved.size &&
        !thumb &&
        !dragScope.sections.length &&
        !dragScope.workspaces.length &&
        !activeCompanions.length &&
        !activeCountTab &&
        !document.documentElement.hasAttribute("zia-dragging-tab") &&
        !document.getElementById("zia-drag-thumb")
      ) {
        return;
      }
      settledGen = dragGen;

      const droppedTab = drag?.tab || essentialDropped || null;
      if (drag?.moving && !drag.essentials && !drag.away && droppedFrom === null && isRealDrop) {
        const from = drag.moving.getBoundingClientRect();
        // (and where its background showed: a tab over a folder is drawn
        // narrower, indented like the folder's tabs)
        const bg = drag.bg?.isConnected ? drag.bg : null;
        const bgBox = bg?.getBoundingClientRect();
        droppedFrom = { node: drag.moving, top: from.top, left: from.left, tab: drag.tab, bg, bgLeft: bgBox?.left, bgWidth: bgBox?.width };
      }
      essentialDropped = null;
      // (a folder let go is moved a step later: its folders keep their look till then)
      const folderLanding = !!drag?.folder && pendingFinish;
      // drag.companions is a count (number), not an array; also track the exact
      // folded tabs and badge owner directly so cross-space releases clean up in O(k).
      const hadCompanions = !!drag?.companions || activeCompanions.length > 0 || !!activeCountTab;
      const hadAway = !!drag?.away;
      if (drag?.folder) {
        const dropped = drag.folder;
        // (a landing one goes just before its glide, which measures it)
        setTimeout(() => {
          if (!dropped.hasAttribute("zia-landing")) {
            unmorphFolder(dropped);
          }
        }, 0);
      }
      if (drag?.bg) {
        setTimeout(() => requestAnimationFrame(() => easeOutWidth(droppedTab)), 0);
      }
      drag = null;
      pending = null;
      clearDragScope();
      document.documentElement.removeAttribute("zia-dragging-tab");

      const strip = document.getElementById("tabbrowser-tabs");
      const scope = window.gZenWorkspaces?.activeWorkspaceElement || strip || document;
      // The tabs folded into the dragged one unfold where they've landed, growing out under
      // it: shown again at once, they showed back where they'd been for a frame and then
      // jumped across as the drop placed them a step later
      const folded = activeCompanions.length
        ? activeCompanions.splice(0)
        : hadCompanions
          ? [...scope.querySelectorAll("[zia-drag-companion]")]
          : [];
      if (folded.length) {
        setTimeout(() => {
          for (const tab of folded) {
            tab.removeAttribute("zia-drag-companion");
          }
          for (const tab of folded) {
            if (!tab.isConnected) {
              continue;
            }
            const height = tab.getBoundingClientRect().height;
            if (height > 0) {
              tab.animate(
                [
                  { height: "0px", minHeight: "0px", opacity: 0, overflow: "clip" },
                  { height: `${height}px`, minHeight: `${height}px`, opacity: 1, overflow: "clip" },
                ],
                { duration: 180, easing: "cubic-bezier(0.2, 0.8, 0.2, 1)" }
              );
            }
          }
        }, 0);
      }
      if (activeCountTab) {
        activeCountTab.removeAttribute("zia-drag-count");
        activeCountTab = null;
      }
      if (hadCompanions) {
        for (const tab of scope.querySelectorAll("[zia-drag-count]")) {
          tab.removeAttribute("zia-drag-count");
        }
      }
      setOverEssentials(false);
      muteZenHaptics(false);
      reclip();
      scope.querySelectorAll("[zia-drop-slot]").forEach((folder) => folder.removeAttribute("zia-drop-slot"));
      if (scope.querySelector("[zia-left]")) {
        // (until the mouse moves, when Firefox works out what's hovered)
        window.addEventListener("mousemove", () => scope.querySelectorAll("[zia-left]").forEach((folder) => folder.removeAttribute("zia-left")), { once: true, capture: true });
      }
      unlend();
      scope.querySelectorAll("[zia-into-empty]").forEach((tab) => {
        tab.removeAttribute("zia-into-empty");
        tab.style.removeProperty("--zia-slot-border");
      });
      // (cleared at once, the folder it left wrapped it again, or the one it went into shut
      // to its name, for a frame before it moved)
      if (folderLanding) {
        setTimeout(clearFolderPaint, 0);
      } else {
        clearFolderPaint();
      }
      dropProxy();
      hideThumb(true);
      document.getElementById("zia-drag-thumb")?.remove();
      if (hadAway) {
        scope.querySelectorAll("[zia-drag-away]").forEach((node) => node.removeAttribute("zia-drag-away"));
      }
      makeRoom(null);
      holdSplitSlot(false);
      scope.querySelectorAll("[zia-sep-open]").forEach((node) => node.removeAttribute("zia-sep-open"));

      if (raf) {
        cancelAnimationFrame(raf);
        raf = 0;
      }
      if (tileShiftTimer) {
        clearTimeout(tileShiftTimer);
        tileShiftTimer = 0;
      }
      if (wipeRaf) {
        cancelAnimationFrame(wipeRaf);
        wipeRaf = 0;
      }
      activeUnlock?.();

      blockAnimUntil = Date.now() + 400;
      const dnd = gBrowser.tabContainer.tabDragAndDrop;
      if (dnd) {
        dnd._dontAnimateTabMove = true;
        if (!dnd.handle_drop_transition?.ziaNeutered) {
          const skip = function () {
            this._dontAnimateTabMove = true;
          };
          skip.ziaNeutered = true;
          dnd.handle_drop_transition = skip;
        }
      }

      const landing = droppedFrom;
      droppedFrom = null;
      const locked = new Set(everShifted);
      if (droppedTab) {
        locked.add(droppedTab);
      }
      if (landing?.node) {
        locked.add(landing.node);
      }
      clearMoved();
      for (const node of locked) {
        node.style.removeProperty("transform");
        node.setAttribute("zia-drop-lock", "true");
      }
      if (landing?.node?.isConnected) {
        const node = landing.node;
        holdFolderHover(node);

        node.setAttribute("zia-landing", "true");
        const held = node.getBoundingClientRect();
        node.style.setProperty("transform", `translate(${landing.left - held.left}px, ${landing.top - held.top}px)`, "important");
        // Firefox clears every tab's transform as its drag ends, so the tab painted a frame at
        // its new spot before the glide: it's pinned where let go each frame until the drop moves it
        const pin = () => {
          if (!node.isConnected) {
            return;
          }
          node.style.removeProperty("transform");
          const at = node.getBoundingClientRect();
          node.style.setProperty("transform", `translate(${landing.left - at.left}px, ${landing.top - at.top}px)`, "important");
        };
        repinLanding = pin;
        refitLanding = landing.bg ? () => settleDroppedWidth(landing.tab, landing.bgWidth) : null;
        const glideIn = () => {
          if (pendingFinish) {
            pin();
            requestAnimationFrame(glideIn);
            return;
          }
          repinLanding = null;
          refitLanding = null;
          refitHeld?.();
          node.style.removeProperty("transform");
          // the narrower look goes before the glide, which then starts the background where it
          // showed (in a folder, it stepped left as the glide began and slid back)
          if (landing.bg) {
            settleDroppedWidth(landing.tab, landing.bgWidth);
          }
          unmorphFolder(node);
          const to = node.getBoundingClientRect();
          const dy = landing.top - to.top;
          const dx = landing.bg?.isConnected ? landing.bgLeft - landing.bg.getBoundingClientRect().left : landing.left - to.left;
          if (!node.isConnected || node.hasAttribute("zen-essential") || (Math.abs(dy) < 2 && Math.abs(dx) < 2) || !to.height) {
            // kept a moment, past Firefox's own drop animation (see chrome.css)
            setTimeout(() => node.removeAttribute("zia-landing"), gBrowser.isTab(node) ? 0 : 400);
            return;
          }
          const glide = node.animate([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: "translate(0, 0)" }], {
            duration: LAND_MS,
            easing: LAND_EASE,
          });
          glide.id = "zia-land";
          const end = () => setTimeout(() => node.removeAttribute("zia-landing"), gBrowser.isTab(node) ? 0 : 250);
          glide.finished.then(end, end);
        };
        requestAnimationFrame(glideIn);
      }
      // A new drag started within the settling time is left alone: the wipe undid the offsets
      // Zen gives the other essentials to open a gap
      const gen = dragGen;
      const wipeTargets = new Set(locked);
      if (droppedTab && !gBrowser.isTab(droppedTab)) {
        for (const part of droppedTab.querySelectorAll?.(":scope > .tab-group-label-container, :scope > .tab-group-container") || []) {
          wipeTargets.add(part);
        }
      }
      const unlock = () => {
        if (activeUnlock === unlock) {
          activeUnlock = null;
        }
        for (const node of locked) {
          node.style.removeProperty("top");
          node.removeAttribute("zia-drop-lock");
        }
      };
      activeUnlock = unlock;
      const clearStrayStyles = () => {
        for (const node of wipeTargets) {
          if (!node?.isConnected) {
            continue;
          }
          if (node.style.transform && !node.hasAttribute("zia-landing")) {
            node.style.transform = "";
          }
          // Firefox hides what's dragged until its own drop animation ends: for a folder, a part
          // inside it, so the whole folder vanished for a moment after landing
          if (node.style.visibility === "hidden") {
            node.style.visibility = "";
          }
        }
      };
      let wipeFrames = 0;
      const wipe = () => {
        wipeRaf = 0;
        if (gen !== dragGen) {
          unlock();
          return;
        }
        // Check only the shifted/dropped nodes (O(1)) instead of walking the entire
        // #tabbrowser-tabs subtree via strip.getAnimations({ subtree: true }). On the
        // first 2 frames (when Firefox's rAF #animateDrop fires), also inspect
        // document.getAnimations() in O(active animations) for any other animated row.
        for (const node of wipeTargets) {
          if (!node?.isConnected) {
            continue;
          }
          if (node.hasAttribute("tabdrop-samewindow")) {
            node.removeAttribute("tabdrop-samewindow");
          }
          const appearing = node === droppedTab && !node.group;
          for (const anim of node.getAnimations()) {
            if (anim.id === "zia-land") {
              continue;
            }
            if (movesOnly(anim) || appearing) {
              anim.cancel();
            }
          }
        }
        if (strip && wipeFrames < 2) {
          for (const anim of document.getAnimations()) {
            if (anim.id === "zia-land") {
              continue;
            }
            const node = anim.effect?.target;
            if (!node || !strip.contains(node) || !node.matches?.(".tabbrowser-tab, .tab-group-label-container, tab-group, zen-folder")) {
              continue;
            }
            if (node.hasAttribute("tabdrop-samewindow")) {
              node.removeAttribute("tabdrop-samewindow");
              if (!node.hasAttribute("zia-landing")) {
                node.style.transform = "";
              }
            }
            const appearing = node === droppedTab && !node.group;
            if (movesOnly(anim) || appearing) {
              anim.cancel();
            }
          }
        }
        clearStrayStyles();
        wipeFrames++;
        const remaining = blockAnimUntil - Date.now();
        if (wipeFrames < 6 && remaining > 0) {
          wipeRaf = requestAnimationFrame(wipe);
        } else if (remaining > 0) {
          lockTimer = setTimeout(() => {
            if (gen === dragGen) {
              clearStrayStyles();
              unlock();
            }
          }, remaining);
        } else {
          unlock();
        }
      };
      clearTimeout(lockTimer);
      clearStrayStyles();
      wipeRaf = requestAnimationFrame(wipe);
      // the drop's own placing, now its landing is set up
      if (finishNow) {
        const run = finishNow;
        finishNow = null;
        run();
      }
      holdLent();
    };
    window.addEventListener("drop", settle, true);
    window.addEventListener("dragstart", () => {
      // (and what the last drop kept showing: dragged straight back into
      // the essentials, a tab kept its x on the tile)
      releaseHeld?.();
      if (wipeRaf) {
        cancelAnimationFrame(wipeRaf);
        wipeRaf = 0;
      }
      activeUnlock?.();
      dragGen++;
      blockAnimUntil = 0;
    }, true);
    window.addEventListener(
      "dragend",
      () => {
        settle();
        setTimeout(settle, 0);
      },
      true
    );

    // A drag that ends where this window can't see (another window, the desktop, its tab
    // closed) never sends dragend, leaving every tab's x hidden until a restart. No mouse
    // moves arrive during a drag, so a move with no button held means it's over: tidy up.
    let lastTidy = 0;
    window.addEventListener(
      "mousemove",
      (event) => {
        if (event.buttons || event.timeStamp - lastTidy < 500) {
          return;
        }
        lastTidy = event.timeStamp;
        if (drag || activeCompanions.length || activeCountTab || document.documentElement.hasAttribute("zia-dragging-tab")) {
          settle();
        }
        if (activeUnlock && Date.now() > blockAnimUntil + 1000) {
          activeUnlock();
        }
        for (const tab of document.querySelectorAll(".tabbrowser-tab[zia-essential-dragged]")) {
          if (!essentialDrag) {
            tab.removeAttribute("zia-essential-dragged");
            tab.style.visibility = "";
          }
        }
      },
      true
    );
  }

