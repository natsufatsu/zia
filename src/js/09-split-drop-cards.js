  const TAB_DROP_TYPE = "application/x-moz-tabbrowser-tab";
  const SPLIT_DROP_STYLE_PREF = "zia.split.drop-style";
  const MAGNET_SHARE = 0.32;
  const DIA_SIDE_SHARE = 0.38;
  const MAGNET_PULL_X = 0.55;
  const MAGNET_PULL_Y = 0.35;

  const ZONE_EDGE = 44;
  const ZONE_ACTIVE_W = 350;
  const ZONE_ACTIVE_H = 580;

  const splitDrop = {
    overlay: null,
    zones: {},
    tab: null,
    target: null,
    dragInitialSelected: null,
    autoSwitchedFrom: null,
    lastSelect: null,
    dragStartedAt: 0,
    side: null,
    thumb: null,
    dragImageSet: false,
    pageBox: null, // the page's box, measured once a drag
    mode: "cards",
    dia: null,
    diaCache: null,
    diaGap: null,
    diaFallbackBg: null,
    joinState: null,
    joinIndex: null,
    joinRestoreTimer: 0,
    singlePush: null,
  };

  function splitDropStyle() {
    try {
      return Services.prefs.getStringPref(SPLIT_DROP_STYLE_PREF, "dia") === "cards" ? "cards" : "dia";
    } catch (err) {
      return "dia";
    }
  }

  function splitCardGap() {
    if (splitDrop.diaGap != null) {
      return splitDrop.diaGap;
    }
    const raw = parseFloat(getComputedStyle(root).getPropertyValue("--zia-card-gap"));
    splitDrop.diaGap = Number.isFinite(raw) ? raw : 6;
    return splitDrop.diaGap;
  }

  function splitHostBox() {
    const host = document.getElementById("zen-appcontent-wrapper") || gBrowser.tabbox;
    try {
      if (typeof window.windowUtils?.getBoundsWithoutFlushing === "function") {
        return window.windowUtils.getBoundsWithoutFlushing(host);
      }
    } catch {}
    return host.getBoundingClientRect();
  }

  function splitHalfRect(box, side) {
    const gap = splitCardGap();
    const w = Math.max(120, (box.width - gap) / 2);
    const h = Math.max(120, box.height);
    const left = side === "right" ? box.left + w + gap : box.left;
    return { left, top: box.top, width: w, height: h };
  }

  function parseSplitInsetPct(el, panelsBox) {
    const raw = (el.style.inset || "").trim();
    if (raw) {
      const parts = raw.split(/\s+/).map((p) => parseFloat(p));
      if (parts.length && parts.every((n) => Number.isFinite(n))) {
        const top = parts[0];
        const right = parts.length >= 2 ? parts[1] : top;
        const bottom = parts.length >= 3 ? parts[2] : top;
        const left = parts.length >= 4 ? parts[3] : right;
        return { top, right, bottom, left };
      }
    }
    const r =
      typeof window.windowUtils?.getBoundsWithoutFlushing === "function"
        ? window.windowUtils.getBoundsWithoutFlushing(el)
        : el.getBoundingClientRect();
    const pw = Math.max(1, panelsBox.width);
    const ph = Math.max(1, panelsBox.height);
    return {
      top: Math.max(0, ((r.top - panelsBox.top) / ph) * 100),
      right: Math.max(0, ((panelsBox.right - r.right) / pw) * 100),
      bottom: Math.max(0, ((panelsBox.bottom - r.bottom) / ph) * 100),
      left: Math.max(0, ((r.left - panelsBox.left) / pw) * 100),
    };
  }

  function initJoinSplitState(target) {
    if (splitDrop.joinRestoreTimer) {
      clearTimeout(splitDrop.joinRestoreTimer);
      splitDrop.joinRestoreTimer = 0;
    }
    if (splitDrop.joinState) {
      return splitDrop.joinState;
    }
    const panels = gBrowser.tabpanels;
    if (!target || panels?.getAttribute("zen-split-view") !== "true") {
      return null;
    }
    const splitter = window.gZenViewSplitter;
    const group = splitter?._data?.find?.((g) => g.tabs.includes(target));
    if (!group || group.tabs.length < 2 || group.tabs.length >= (splitter.MAX_TABS || 4)) {
      return null;
    }
    const containers = [...panels.querySelectorAll(":scope > .browserSidebarContainer[zen-split='true']")].filter(
      (c) => !c.classList.contains("zen-glance-overlay")
    );
    if (containers.length < 2) {
      return null;
    }
    const panelsBox =
      typeof window.windowUtils?.getBoundsWithoutFlushing === "function"
        ? window.windowUtils.getBoundsWithoutFlushing(panels)
        : panels.getBoundingClientRect();
    const panes = containers.map((container) => {
      const pct = parseSplitInsetPct(container, panelsBox);
      return {
        container,
        origInset: container.style.inset,
        top: pct.top,
        right: pct.right,
        bottom: pct.bottom,
        left: pct.left,
      };
    });
    const dir = group.layoutTree?.direction;
    const isRowLayout = dir === "row";
    const isColLayout = dir === "column";
    // Nested mixed grids (e.g. a column nested inside a row) use the standard
    // drop zone rather than distorting the grid with a 1D push preview.
    const flatLeaves =
      (isRowLayout || isColLayout) &&
      Array.isArray(group.layoutTree?.children) &&
      group.layoutTree.children.every((c) => !c.children?.length);
    if (!flatLeaves) {
      return null;
    }
    panes.sort(isColLayout ? (a, b) => a.top - b.top || a.left - b.left : (a, b) => a.left - b.left || a.top - b.top);
    const state = { panels, group, panes, isRowLayout, isColLayout, pushed: false };
    splitDrop.joinState = state;
    return state;
  }

  function joinSlotRect(box, insertIdx, joinState) {
    const gap = splitCardGap();
    const n = joinState?.panes?.length || 2;
    const total = n + 1;
    const slotPct = 100 / total;
    const reduce = n / total;
    if (joinState?.isColLayout) {
      let slotTopPct;
      if (insertIdx <= 0) {
        slotTopPct = 0;
      } else if (insertIdx >= n) {
        slotTopPct = 100 - slotPct;
      } else {
        const prevPane = joinState.panes[insertIdx - 1];
        const prevB = 100 - prevPane.bottom;
        slotTopPct = prevB * reduce;
      }
      const top = box.top + (slotTopPct / 100) * (box.height + gap);
      const height = Math.max(120, (slotPct / 100) * (box.height + gap) - gap);
      return { left: box.left, top, width: Math.max(120, box.width), height };
    }
    let slotLeftPct;
    if (insertIdx <= 0) {
      slotLeftPct = 0;
    } else if (insertIdx >= n || !joinState?.isRowLayout) {
      slotLeftPct = 100 - slotPct;
    } else {
      const prevPane = joinState.panes[insertIdx - 1];
      const prevR = 100 - prevPane.right;
      slotLeftPct = prevR * reduce;
    }
    const left = box.left + (slotLeftPct / 100) * (box.width + gap);
    const width = Math.max(120, (slotPct / 100) * (box.width + gap) - gap);
    return { left, top: box.top, width, height: Math.max(120, box.height) };
  }

  const joinSlideCleanup = new WeakMap();

  function cleanupJoinSlide(container) {
    const clean = joinSlideCleanup.get(container);
    if (clean) {
      clean();
      joinSlideCleanup.delete(container);
    }
    container.removeAttribute("zia-split-push-snap");
    container.removeAttribute("zia-split-push-sliding");
    container.style.transform = "";
  }

  function flipJoinPanes(js, applyLayout) {
    const live = js.panes.filter((p) => p.container.isConnected);
    if (!live.length) {
      return;
    }

    // 1. Capture exact live on-screen rects (including any mid-flight slide)
    const fromRects = live.map((p) => p.container.getBoundingClientRect());
    for (const p of live) {
      cleanupJoinSlide(p.container);
    }

    // 2. Disable Zen's inset transition so toRect reflects final layout immediately
    js.panels.classList.add("zen-split-view-no-transition");
    applyLayout();

    // 3. Invert via axis-aligned 2D translate3d (pure GPU, safe for OOP <browser>)
    const moved = [];
    for (let i = 0; i < live.length; i++) {
      const el = live[i].container;
      const toRect = el.getBoundingClientRect();
      const tx = fromRects[i].left - toRect.left;
      const ty = fromRects[i].top - toRect.top;
      if (Math.abs(tx) < 0.5 && Math.abs(ty) < 0.5) {
        continue;
      }
      el.setAttribute("zia-split-push-snap", "true");
      el.style.transform = `translate3d(${tx.toFixed(2)}px, ${ty.toFixed(2)}px, 0)`;
      moved.push(el);
    }
    if (!moved.length) {
      return;
    }

    // 4. Single batch style flush, then transition transform smoothly to 0
    js.panels.getBoundingClientRect();
    for (const el of moved) {
      el.removeAttribute("zia-split-push-snap");
      el.setAttribute("zia-split-push-sliding", "true");
      el.style.transform = "translate3d(0px, 0px, 0px)";

      const onEnd = (ev) => {
        if (ev.target === el && ev.propertyName === "transform") {
          cleanupJoinSlide(el);
        }
      };
      el.addEventListener("transitionend", onEnd);
      const timer = setTimeout(() => cleanupJoinSlide(el), 290);
      joinSlideCleanup.set(el, () => {
        clearTimeout(timer);
        el.removeEventListener("transitionend", onEnd);
      });
    }
  }

  function applyJoinSplitPush(insertIdx) {
    const js = splitDrop.joinState;
    if (!js) {
      return;
    }
    if (splitDrop.joinRestoreTimer) {
      clearTimeout(splitDrop.joinRestoreTimer);
      splitDrop.joinRestoreTimer = 0;
    }
    if (splitDrop.joinIndex === insertIdx && js.pushed) {
      return;
    }
    splitDrop.joinIndex = insertIdx;
    js.pushed = true;
    js.panels.setAttribute("zia-split-push", "true");
    document.getElementById("zen-splitview-overlay")?.setAttribute("zia-split-push", "true");

    const n = js.panes.length;
    const total = n + 1;
    const slotPct = 100 / total;
    const reduce = n / total;

    flipJoinPanes(js, () => {
      for (let i = 0; i < n; i++) {
        const p = js.panes[i];
        if (js.isColLayout) {
          const t = p.top;
          const b = 100 - p.bottom;
          const shiftDown = i >= insertIdx;
          const newT = (shiftDown ? slotPct : 0) + t * reduce;
          const newB = (shiftDown ? slotPct : 0) + b * reduce;
          p.container.style.inset = `${newT.toFixed(4)}% ${p.right}% ${(100 - newB).toFixed(4)}% ${p.left}%`;
        } else {
          const l = p.left;
          const r = 100 - p.right;
          const shiftRight = js.isRowLayout ? i >= insertIdx : insertIdx === 0;
          const newL = (shiftRight ? slotPct : 0) + l * reduce;
          const newR = (shiftRight ? slotPct : 0) + r * reduce;
          p.container.style.inset = `${p.top}% ${(100 - newR).toFixed(4)}% ${p.bottom}% ${newL.toFixed(4)}%`;
        }
      }
    });
  }

  function restoreJoinSplitPush(immediate = false, keepState = false) {
    const js = splitDrop.joinState;
    if (!js) {
      return;
    }
    if (splitDrop.joinRestoreTimer) {
      clearTimeout(splitDrop.joinRestoreTimer);
      splitDrop.joinRestoreTimer = 0;
    }
    const overlayEl = document.getElementById("zen-splitview-overlay");
    if (immediate) {
      for (const p of js.panes) {
        if (p.container.isConnected) {
          cleanupJoinSlide(p.container);
        }
      }
      js.panels.removeAttribute("zia-split-push");
      js.panels.classList.remove("zen-split-view-no-transition");
      overlayEl?.removeAttribute("zia-split-push");
      if (!keepState) {
        splitDrop.joinState = null;
        splitDrop.joinIndex = null;
      } else {
        js.pushed = false;
        splitDrop.joinIndex = null;
      }
      return;
    }
    flipJoinPanes(js, () => {
      for (const p of js.panes) {
        if (p.container.isConnected) {
          p.container.style.inset = p.origInset;
        }
      }
    });
    js.pushed = false;
    splitDrop.joinIndex = null;
    if (!keepState) {
      splitDrop.joinState = null;
    }
    splitDrop.joinRestoreTimer = setTimeout(() => {
      splitDrop.joinRestoreTimer = 0;
      if (!splitDrop.joinState?.pushed) {
        js.panels.removeAttribute("zia-split-push");
        js.panels.classList.remove("zen-split-view-no-transition");
        overlayEl?.removeAttribute("zia-split-push");
      }
    }, 280);
  }

  const singleSlideCleanup = new WeakMap();
  const selfSplitRevealCleanup = new WeakMap();

  function cleanupSelfSplitReveal(host) {
    const clean = selfSplitRevealCleanup.get(host);
    if (clean) {
      clean();
      selfSplitRevealCleanup.delete(host);
    }
    host?.removeAttribute?.("zia-self-split-revealing");
  }

  function revealSelfSplitHost(host) {
    if (!host?.isConnected) {
      return;
    }
    cleanupSelfSplitReveal(host);
    host.setAttribute("zia-self-split-revealing", "true");
    const onEnd = (ev) => {
      if (ev.target === host && ev.propertyName === "opacity") {
        cleanupSelfSplitReveal(host);
      }
    };
    host.addEventListener("transitionend", onEnd);
    const timer = setTimeout(() => cleanupSelfSplitReveal(host), 220);
    selfSplitRevealCleanup.set(host, () => {
      clearTimeout(timer);
      host.removeEventListener("transitionend", onEnd);
    });
  }

  function isSelfSplitPair(tab, target) {
    if (!tab || !target) {
      return false;
    }
    const glance = window.gZenGlanceManager;
    const dragged = glance?.getTabOrGlanceParent?.(tab) ?? tab;
    const base = glance?.getTabOrGlanceParent?.(target) ?? target;
    return dragged === base;
  }

  function cleanupSingleSlide(host) {
    const clean = singleSlideCleanup.get(host);
    if (clean) {
      clean();
      singleSlideCleanup.delete(host);
    }
    host.removeAttribute("zia-single-push-snap");
    host.removeAttribute("zia-single-push-sliding");
    host.style.transform = "";
  }

  function flipSingleHost(host, applyLayout) {
    if (!host?.isConnected) {
      return;
    }
    const fromRect = host.getBoundingClientRect();
    cleanupSingleSlide(host);
    applyLayout();
    const toRect = host.getBoundingClientRect();
    const tx = fromRect.left - toRect.left;
    const ty = fromRect.top - toRect.top;
    if (Math.abs(tx) < 0.5 && Math.abs(ty) < 0.5) {
      return;
    }
    host.setAttribute("zia-single-push-snap", "true");
    host.style.transform = `translate3d(${tx.toFixed(2)}px, ${ty.toFixed(2)}px, 0)`;
    host.getBoundingClientRect();
    host.removeAttribute("zia-single-push-snap");
    host.setAttribute("zia-single-push-sliding", "true");
    host.style.transform = "translate3d(0px, 0px, 0px)";

    const onEnd = (ev) => {
      if (ev.target === host && ev.propertyName === "transform") {
        cleanupSingleSlide(host);
      }
    };
    host.addEventListener("transitionend", onEnd);
    const timer = setTimeout(() => cleanupSingleSlide(host), 290);
    singleSlideCleanup.set(host, () => {
      clearTimeout(timer);
      host.removeEventListener("transitionend", onEnd);
    });
  }

  function initSingleSplitPush(box, selfSplit = false) {
    if (splitDrop.singlePush?.host?.isConnected) {
      splitDrop.singlePush.selfSplit = !!selfSplit;
      return splitDrop.singlePush;
    }
    const host = document.getElementById("zen-appcontent-wrapper");
    if (!host) {
      return null;
    }
    const cs = getComputedStyle(host);
    const origLeft = parseFloat(cs.marginLeft) || 0;
    const origRight = parseFloat(cs.marginRight) || 0;
    const shiftPx = (box.width + splitCardGap()) / 2;
    const sp = { host, origLeft, origRight, shiftPx, side: null, selfSplit: !!selfSplit, waitingForTarget: false, hideTimer: 0 };
    splitDrop.singlePush = sp;
    return sp;
  }

  function hideSelfSplitHost(sp) {
    if (!sp?.selfSplit || !sp.host?.isConnected) {
      return;
    }
    if (sp.hideTimer) {
      clearTimeout(sp.hideTimer);
      sp.hideTimer = 0;
    }
    if (splitDrop.singlePush !== sp || !splitDrop.overlay?.hasAttribute("open")) {
      return;
    }
    cleanupSelfSplitReveal(sp.host);
    cleanupSingleSlide(sp.host);
    sp.host.removeAttribute("zia-single-push");
    sp.host.style.removeProperty("--zia-single-push-offset");
    sp.host.setAttribute("zia-self-split-blank", "true");
  }

  function applySingleSplitPush(side) {
    const sp = splitDrop.singlePush;
    if (!sp?.host?.isConnected || !side) {
      return;
    }
    if (sp.selfSplit || sp.waitingForTarget) {
      if (sp.selfSplit) {
        sp.side = side;
      }
      return;
    }
    if (sp.side === side) {
      return;
    }
    sp.side = side;
    const offset = (side === "left" ? sp.origLeft : sp.origRight) + sp.shiftPx;
    flipSingleHost(sp.host, () => {
      sp.host.style.setProperty("--zia-single-push-offset", `${offset.toFixed(2)}px`);
      sp.host.setAttribute("zia-single-push", side);
    });
  }

  function restoreSingleSplitPush(immediate = false, keepState = false) {
    const sp = splitDrop.singlePush;
    if (!sp || (!immediate && sp.dropping)) {
      return;
    }
    if (sp.hideTimer) {
      clearTimeout(sp.hideTimer);
      sp.hideTimer = 0;
    }
    sp.waitingForTarget = false;
    const host = sp.host;
    const wasBlank = !!host?.hasAttribute?.("zia-self-split-blank");
    if (!keepState) {
      splitDrop.singlePush = null;
    } else {
      sp.side = null;
    }
    if (!host?.isConnected) {
      return;
    }
    if (wasBlank || sp.selfSplit) {
      host.removeAttribute("zia-self-split-blank");
      cleanupSingleSlide(host);
      host.removeAttribute("zia-single-push");
      host.style.removeProperty("--zia-single-push-offset");
      if (immediate) {
        cleanupSelfSplitReveal(host);
      } else if (wasBlank) {
        revealSelfSplitHost(host);
      }
      return;
    }
    if (immediate) {
      cleanupSingleSlide(host);
      host.removeAttribute("zia-single-push");
      host.style.removeProperty("--zia-single-push-offset");
      return;
    }
    flipSingleHost(host, () => {
      host.removeAttribute("zia-single-push");
      host.style.removeProperty("--zia-single-push-offset");
    });
  }

  function joinSlotAt(event, box, js) {
    if (event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom) {
      return null;
    }
    const n = js.panes.length;
    if (js.isColLayout) {
      const ratioY = (event.clientY - box.top) / Math.max(1, box.height);
      return Math.min(n, Math.max(0, Math.floor(ratioY * (n + 1))));
    }
    const ratio = (event.clientX - box.left) / Math.max(1, box.width);
    if (js.isRowLayout) {
      return Math.min(n, Math.max(0, Math.floor(ratio * (n + 1))));
    }
    return ratio < 0.5 ? 0 : n;
  }

  function makeDiaPreviewBar(tab) {
    const bar = document.createElementNS(XHTML_NS, "div");
    bar.className = "zia-pane-bar";
    bar.setAttribute("active", "true");

    const addBtn = (name, icon) => {
      const btn = document.createElementNS(XHTML_NS, "button");
      btn.className = `zia-pane-button zia-pane-${name}`;
      if (typeof icon === "function") {
        btn.appendChild(icon());
      } else {
        const img = document.createElementNS(XHTML_NS, "img");
        img.setAttribute("src", icon);
        img.setAttribute("alt", "");
        btn.appendChild(img);
      }
      bar.appendChild(btn);
      return btn;
    };

    const icons = "chrome://sine/content/zia/icons/";
    addBtn("grip", gripSvg);
    const back = addBtn("back", `${icons}back.svg`);
    const forward = addBtn("forward", `${icons}forward.svg`);
    addBtn("reload", `${icons}reload.svg`);

    const browser = tab?.linkedBrowser;
    back.disabled = !browser?.canGoBack;
    forward.disabled = !browser?.canGoForward;

    const address = document.createElementNS(XHTML_NS, "div");
    address.className = "zia-pane-address";
    const hostEl = document.createElementNS(XHTML_NS, "span");
    hostEl.className = "zia-pane-host";
    const restEl = document.createElementNS(XHTML_NS, "span");
    restEl.className = "zia-pane-rest";

    let host = "";
    let isHomePage = false;
    let isBlankNewTab = false;
    try {
      const uri = browser?.currentURI;
      if (uri) {
        const isTransparentNT =
          typeof isZiaNewTab === "function" &&
          isZiaNewTab(uri) &&
          (typeof newTabDiaPageEnabled !== "function" || newTabDiaPageEnabled());
        const isChat = typeof isZiaChat === "function" && isZiaChat(uri);
        if (isChat) {
          bar.setAttribute("zia-chat-pane", "true");
          bar.toggleAttribute("light", root.hasAttribute("zia-light"));
        } else if (isTransparentNT) {
          bar.setAttribute("zia-newtab-pane", "true");
          bar.toggleAttribute("light", root.hasAttribute("zia-light"));
        }
        isBlankNewTab =
          isTransparentNT ||
          uri.spec === "about:blank" ||
          uri.spec === "about:newtab" ||
          uri.spec === "about:home" ||
          uri.spec === "chrome://browser/content/blanktab.html";
        if (!isMultiviewURI(uri) && !isBlankNewTab && !isChat) {
          host = /^https?$/.test(uri.scheme) ? uri.displayHost.replace(/^www\./, "") : uri.spec;
        }
        isHomePage = (uri.filePath === "/" || uri.filePath === "") && !uri.query && !uri.ref;
      }
    } catch (err) {
      // ignore URI read errors on pending tabs
    }
    const title = (browser?.contentTitle || tab?.label || "").trim();
    hostEl.textContent = isBlankNewTab ? "" : host || title;
    restEl.textContent = !isBlankNewTab && host && title && title !== host && !isHomePage ? ` / ${title}` : "";
    address.append(hostEl, restEl);
    bar.appendChild(address);

    const sep = document.createElementNS(XHTML_NS, "span");
    sep.className = "zia-pane-actions-sep";
    bar.appendChild(sep);

    addBtn("unsplit", unsplitSvg);
    addBtn("close", `${icons}close.svg`);
    return bar;
  }

  function startDiaSplitCard(tab, box, cursorX, cursorY, colCount = 2, isColLayout = false) {
    const initX = cursorX || box.left + box.width / 2;
    const initY = cursorY || box.top + box.height / 2;
    const useBaked = useBakedSplitDragCard();
    const limit60Hz = limitSplitDrag60Hz();
    const layoutKey = `${isColLayout ? "col" : "row"}:${colCount}:${useBaked ? "baked" : "live"}`;

    // Fast path: reuse the already-built, already-snapshotted card if the user
    // dragged back into the sidebar and back out onto the page in the same drag.
    const cached = splitDrop.diaCache;
    if (cached && cached.tab === tab && cached.layoutKey === layoutKey && cached.card?.isConnected) {
      splitDrop.dia = cached;
      cached.box = box;
      cached.targetX = initX;
      cached.targetY = initY;
      cached.smoothX = initX;
      cached.smoothY = initY;
      cached.lastX = initX;
      cached.frameDx = 0;
      cached.smoothVx = 0;
      cached.angle = 0;
      cached.angVel = 0;
      cached.scale = 0.36;
      cached.active = true;
      cached.limit60Hz = limit60Hz;
      cached.lastCommitTime = 0;
      cached.lastTime = performance.now();
      cached.card.classList.remove("zia-split-create-dismissing", "zia-drag-card-settling", "zia-split-create-fadeout");
      cached.card.removeAttribute("zia-dia-hidden");
      beginOpaqueDragBackdrop();
      cached.applyTransform(true);
      if (!cached.rafId) {
        cached.rafId = requestAnimationFrame(cached.tick);
      }
      return cached.shotPromise || Promise.resolve(true);
    }

    destroyDiaSplitCache();
    const gap = splitCardGap();
    const cols = Math.max(2, colCount || 2);
    const paneW = isColLayout ? Math.max(180, box.width) : Math.max(180, (box.width - gap * (cols - 1)) / cols);
    const paneH = isColLayout ? Math.max(140, (box.height - gap * (cols - 1)) / cols) : Math.max(180, box.height);
    const pivotX = paneW / 2;
    const pivotY = Math.min(44, paneH * 0.12);

    const fallbackHost = document.getElementById("zen-appcontent-wrapper") || root;
    const fallbackBg = (splitDrop.diaFallbackBg ||= getComputedStyle(fallbackHost).getPropertyValue("--zia-fallback-bg").trim() || "rgb(28, 28, 30)");
    const cardRadius = parseFloat(getComputedStyle(root).getPropertyValue("--zia-card-radius")) || 12;
    const isBottomBar = root.getAttribute("zia-urlbar-position") === "bottom";
    const card = document.createElementNS(XHTML_NS, "div");
    card.className = useBaked ? "zia-drag-card zia-split-create-card zia-drag-card-baked-mode" : "zia-drag-card zia-split-create-card";
    card.style.left = "0px";
    card.style.top = "0px";
    card.style.width = `${paneW.toFixed(1)}px`;
    card.style.height = `${paneH.toFixed(1)}px`;
    card.style.transformOrigin = `${pivotX.toFixed(1)}px ${pivotY.toFixed(1)}px`;

    let bar = null;
    let body = null;
    let shotCanvas = null;
    let bakedImg = null;
    if (useBaked) {
      bakedImg = document.createElementNS(XHTML_NS, "img");
      bakedImg.className = "zia-drag-card-baked";
      bakedImg.setAttribute("alt", "");
      bakedImg.style.left = `${-DRAG_CARD_SHADOW_PAD}px`;
      bakedImg.style.top = `${-DRAG_CARD_SHADOW_PAD}px`;
      bakedImg.style.width = `${(paneW + DRAG_CARD_SHADOW_PAD * 2).toFixed(1)}px`;
      bakedImg.style.height = `${(paneH + DRAG_CARD_SHADOW_PAD * 2).toFixed(1)}px`;
      card.appendChild(bakedImg);
    } else {
      card.style.backgroundColor = fallbackBg;

      bar = makeDiaPreviewBar(tab);
      bar.style.setProperty("--zia-pane-bg", fallbackBg);
      card.appendChild(bar);

      body = document.createElementNS(XHTML_NS, "div");
      body.className = "zia-split-create-body";
      body.style.backgroundColor = fallbackBg;

      const placeholder = document.createElementNS(XHTML_NS, "div");
      placeholder.className = "zia-split-create-placeholder";
      const iconUrl = gBrowser.getIcon?.(tab) || tab?.getAttribute?.("image") || "";
      if (iconUrl) {
        const iconImg = document.createElementNS(XHTML_NS, "img");
        iconImg.className = "zia-split-create-icon";
        iconImg.setAttribute("src", iconUrl);
        iconImg.setAttribute("alt", "");
        placeholder.appendChild(iconImg);
      }
      const labelEl = document.createElementNS(XHTML_NS, "div");
      labelEl.className = "zia-split-create-title";
      labelEl.textContent = (tab?.label || "").trim();
      placeholder.appendChild(labelEl);

      shotCanvas = document.createElementNS(XHTML_NS, "canvas");
      shotCanvas.className = "zia-drag-card-shot";
      shotCanvas.__ziaPending = true;

      body.append(placeholder, shotCanvas);
      card.appendChild(body);
    }
    root.appendChild(card);

    const tabLabel = (tab?.label || "").trim();
    let tabUrlText = "";
    try {
      const spec = tab?.linkedBrowser?.currentURI?.spec || "";
      if (spec && !spec.startsWith("about:")) {
        tabUrlText = new URL(spec).host.replace(/^www\./, "");
      }
    } catch {}
    if (!tabUrlText) {
      tabUrlText = tabLabel;
    }

    const state = {
      tab,
      colCount: cols,
      layoutKey,
      card,
      bar,
      body,
      shotCanvas,
      bakedImg,
      bakedUrl: null,
      disposed: false,
      box,
      paneW,
      paneH,
      pivotX,
      pivotY,
      targetX: initX,
      targetY: initY,
      smoothX: initX,
      smoothY: initY,
      lastX: initX,
      frameDx: 0,
      smoothVx: 0,
      scale: 0.36,
      angle: 0,
      angVel: 0,
      lastTx: NaN,
      lastTy: NaN,
      lastAngle: NaN,
      lastScale: NaN,
      rafId: 0,
      limit60Hz,
      lastCommitTime: 0,
      lastTime: performance.now(),
      active: true,
      shotPromise: null,
      applyTransform: null,
      tick: null,
      revokeBaked() {
        if (this.bakedUrl) {
          try {
            URL.revokeObjectURL(this.bakedUrl);
          } catch {}
          this.bakedUrl = null;
        }
      },
    };

    const MAX_TILT = 14;
    const TILT_GAIN = 0.0095;
    const SPRING_K = 190;
    const SPRING_C = 20;

    state.applyTransform = (force = false) => {
      const tx = state.smoothX - state.pivotX;
      const ty = state.smoothY - state.pivotY;
      if (
        !force &&
        Math.abs(tx - state.lastTx) < 0.15 &&
        Math.abs(ty - state.lastTy) < 0.15 &&
        Math.abs(state.angle - state.lastAngle) < 0.03 &&
        Math.abs(state.scale - state.lastScale) < 0.0008
      ) {
        return;
      }
      state.lastTx = tx;
      state.lastTy = ty;
      state.lastAngle = state.angle;
      state.lastScale = state.scale;
      card.style.transform = `translate3d(${tx.toFixed(2)}px, ${ty.toFixed(2)}px, 0) rotate(${state.angle.toFixed(2)}deg) scale(${state.scale.toFixed(4)})`;
    };

    state.tick = (now) => {
      state.rafId = 0;
      if (!state.active) {
        return;
      }
      if (state.limit60Hz && state.lastCommitTime && now - state.lastCommitTime < 15.0) {
        state.rafId = requestAnimationFrame(state.tick);
        return;
      }
      state.lastCommitTime = now;
      const dt = Math.min(Math.max((now - state.lastTime) / 1000, 0.001), 0.05);
      state.lastTime = now;

      const follow = 1 - Math.exp(-36 * dt);
      state.smoothX += (state.targetX - state.smoothX) * follow;
      state.smoothY += (state.targetY - state.smoothY) * follow;

      const instVx = state.frameDx / dt;
      state.frameDx = 0;
      state.smoothVx += (instVx - state.smoothVx) * (1 - Math.exp(-22 * dt));

      const targetAngle = Math.max(-MAX_TILT, Math.min(MAX_TILT, state.smoothVx * TILT_GAIN));
      const accel = (targetAngle - state.angle) * SPRING_K - state.angVel * SPRING_C;
      state.angVel += accel * dt;
      state.angle += state.angVel * dt;

      const wantScale = splitDrop.joinState ? 0.62 : splitDrop.side ? 0.58 : 0.5;
      state.scale += (wantScale - state.scale) * (1 - Math.exp(-18 * dt));

      const settled =
        Math.abs(state.targetX - state.smoothX) < 0.15 &&
        Math.abs(state.targetY - state.smoothY) < 0.15 &&
        Math.abs(state.frameDx) < 0.01 &&
        Math.abs(state.smoothVx) < 0.5 &&
        Math.abs(state.angle) < 0.03 &&
        Math.abs(state.angVel) < 0.05 &&
        Math.abs(wantScale - state.scale) < 0.001;

      if (settled) {
        state.lastCommitTime = 0;
        state.smoothX = state.targetX;
        state.smoothY = state.targetY;
        state.smoothVx = 0;
        state.angle = 0;
        state.angVel = 0;
        state.scale = wantScale;
        state.applyTransform(true);
        return;
      }

      state.applyTransform();
      state.rafId = requestAnimationFrame(state.tick);
    };

    splitDrop.dia = state;
    splitDrop.diaCache = state;
    beginOpaqueDragBackdrop();
    state.applyTransform(true);
    state.rafId = requestAnimationFrame(state.tick);

    const isPending = !!tab?.hasAttribute?.("pending");
    const browser = !isPending ? tab?.linkedBrowser : null;
    let shotPromise = Promise.resolve(false);

    if (useBaked) {
      const swapBakedImage = async (baked) => {
        if (!baked?.url) {
          return;
        }
        if (state.disposed || splitDrop.diaCache !== state || !card.isConnected) {
          try {
            URL.revokeObjectURL(baked.url);
          } catch {}
          return;
        }
        const prevUrl = state.bakedUrl;
        state.bakedUrl = baked.url;
        bakedImg.src = baked.url;
        try {
          await bakedImg.decode();
        } catch {}
        if (prevUrl) {
          try {
            URL.revokeObjectURL(prevUrl);
          } catch {}
        }
      };

      // Paint an instant placeholder card first (zero live CSS shadow / live DOM),
      // then upgrade once site color + snapshot resolve.
      bakeSplitDragCardImage({
        paneW,
        paneH,
        radius: cardRadius,
        barBg: fallbackBg,
        isLight: false,
        isBottomBar,
        isOverlayBar: false,
        barH: 34,
        urlText: tabUrlText,
        bmH: 0,
        bitmap: null,
        transparent: false,
        placeholderTitle: tabLabel,
        scale: 0.62,
      }).then((baked) => {
        if (!state.bakedUrl) {
          swapBakedImage(baked);
        } else if (baked?.url) {
          try {
            URL.revokeObjectURL(baked.url);
          } catch {}
        }
      });

      shotPromise = browser
        ? (async () => {
            let bg = fallbackBg;
            let isLight = false;
            try {
              const reading = await sampleTopColor(browser);
              if (reading?.rgb && splitDrop.diaCache === state) {
                bg = cssColor(reading.rgb);
                isLight = wantsDarkInk(reading.rgb);
              }
            } catch {}
            if (state.disposed || splitDrop.diaCache !== state) {
              return false;
            }
            const { bitmap, transparent } = await capturePaneBitmap(browser, bg, 0.62);
            try {
              if (state.disposed || splitDrop.diaCache !== state) {
                return false;
              }
              const baked = await bakeSplitDragCardImage({
                paneW,
                paneH,
                radius: cardRadius,
                barBg: bg,
                isLight,
                isBottomBar,
                isOverlayBar: transparent,
                barH: 34,
                urlText: tabUrlText,
                bmH: 0,
                bitmap,
                transparent,
                coverFit: true,
                placeholderTitle: tabLabel,
                scale: 0.62,
              });
              await swapBakedImage(baked);
              return !!bitmap;
            } finally {
              bitmap?.close?.();
            }
          })().catch(() => false)
        : Promise.resolve(false);
    } else {
      const colorPromise = browser
        ? sampleTopColor(browser)
            .then((reading) => {
              if (!reading?.rgb || splitDrop.diaCache !== state) {
                return fallbackBg;
              }
              const bg = cssColor(reading.rgb);
              const isLight = wantsDarkInk(reading.rgb);
              bar.style.setProperty("--zia-pane-bg", bg);
              bar.toggleAttribute("light", isLight);
              card.toggleAttribute("light", isLight);
              card.style.backgroundColor = bg;
              body.style.backgroundColor = bg;
              return bg;
            })
            .catch(() => fallbackBg)
        : Promise.resolve(fallbackBg);

      shotPromise = browser
        ? colorPromise.then((bg) =>
            paintPaneSnapshot(browser, shotCanvas, bg)
              .then((ok) => {
                if (ok && card.isConnected) {
                  card.setAttribute("zia-has-shot", "true");
                }
                return ok;
              })
              .catch(() => false)
          )
        : Promise.resolve(false);
    }

    state.shotPromise = shotPromise;
    return shotPromise;
  }

  function wakeDiaSplitCard() {
    const state = splitDrop.dia;
    if (state?.active && !state.rafId) {
      state.lastTime = performance.now();
      state.rafId = requestAnimationFrame(state.tick);
    }
  }

  function updateDiaSplitCard(x, y) {
    const state = splitDrop.dia;
    if (!state?.active) {
      return;
    }
    if (!x && !y) {
      return;
    }
    const dx = x - state.lastX;
    const dy = y - state.targetY;
    if (Math.abs(dx) < 0.1 && Math.abs(dy) < 0.1) {
      return;
    }
    state.frameDx += dx;
    state.lastX = x;
    state.targetX = x;
    state.targetY = y;
    wakeDiaSplitCard();
  }

  function pauseDiaSplitCard() {
    const state = splitDrop.dia;
    if (!state) {
      return;
    }
    splitDrop.dia = null;
    state.active = false;
    if (state.rafId) {
      cancelAnimationFrame(state.rafId);
      state.rafId = 0;
    }
    state.card?.setAttribute("zia-dia-hidden", "true");
    endOpaqueDragBackdrop();
  }

  function destroyDiaSplitCache(immediate = true) {
    const state = splitDrop.dia || splitDrop.diaCache;
    splitDrop.dia = null;
    splitDrop.diaCache = null;
    endOpaqueDragBackdrop();
    if (!state) {
      return;
    }
    state.active = false;
    state.disposed = true;
    if (state.shotCanvas) {
      state.shotCanvas.__ziaPending = false;
    }
    if (state.rafId) {
      cancelAnimationFrame(state.rafId);
      state.rafId = 0;
    }
    const card = state.card;
    if (!card?.isConnected) {
      state.revokeBaked?.();
      return;
    }
    if (immediate || card.hasAttribute("zia-dia-hidden")) {
      state.revokeBaked?.();
      card.remove();
      return;
    }
    card.classList.add("zia-split-create-dismissing");
    setTimeout(() => {
      state.revokeBaked?.();
      card.remove();
    }, 170);
  }

  function settleDiaSplitCard(side, destRectOverride = null) {
    const state = splitDrop.dia || splitDrop.diaCache;
    splitDrop.dia = null;
    splitDrop.diaCache = null;
    endOpaqueDragBackdrop();
    if (!state) {
      return;
    }
    state.active = false;
    state.disposed = true;
    if (state.shotCanvas) {
      state.shotCanvas.__ziaPending = false;
    }
    if (state.rafId) {
      cancelAnimationFrame(state.rafId);
      state.rafId = 0;
    }
    const card = state.card;
    if (!card?.isConnected) {
      state.revokeBaked?.();
      return;
    }
    card.removeAttribute("zia-dia-hidden");
    const dest = destRectOverride || splitHalfRect(state.box, side);
    const sx = state.paneW > 0 ? dest.width / state.paneW : 1;
    const sy = state.paneH > 0 ? dest.height / state.paneH : 1;
    const endTx = dest.left - state.pivotX * (1 - sx);
    const endTy = dest.top - state.pivotY * (1 - sy);

    card.getBoundingClientRect();
    card.classList.add("zia-drag-card-settling");
    card.style.transform = `translate3d(${endTx.toFixed(2)}px, ${endTy.toFixed(2)}px, 0) rotate(0deg) scale(${sx.toFixed(4)}, ${sy.toFixed(4)})`;

    let cleaned = false;
    const fadeOut = () => {
      if (cleaned) {
        return;
      }
      cleaned = true;
      card.classList.add("zia-split-create-fadeout");
      setTimeout(() => {
        state.revokeBaked?.();
        card.remove();
      }, 110);
    };
    const onEnd = (ev) => {
      if (ev.target === card && ev.propertyName === "transform") {
        card.removeEventListener("transitionend", onEnd);
        fadeOut();
      }
    };
    card.addEventListener("transitionend", onEnd);
    setTimeout(() => {
      card.removeEventListener("transitionend", onEnd);
      fadeOut();
    }, 300);
  }

  function draggedTabOf(event) {
    const dt = event.dataTransfer;
    if (!dt || !dt.types.includes(TAB_DROP_TYPE)) {
      return null;
    }
    try {
      return dt.mozGetDataAt(TAB_DROP_TYPE, 0) || null;
    } catch (err) {
      return null;
    }
  }

  const PRESS_SELECT_MS = 1500;

  function adjacentSplitNeighbor(tab) {
    if (!tab || !gBrowser.isTab?.(tab)) {
      return null;
    }
    const workspaceId = tab.getAttribute("zen-workspace-id") || window.gZenWorkspaces?.activeWorkspace || "";
    const list = (gBrowser.visibleTabs || [...gBrowser.tabs]).filter((c) => {
      if (!c || c.closing || !c.isConnected || c.hidden) {
        return false;
      }
      if (c.hasAttribute("zen-empty-tab") || c.hasAttribute("zen-essential")) {
        return false;
      }
      if (workspaceId && c.getAttribute("zen-workspace-id") && c.getAttribute("zen-workspace-id") !== workspaceId) {
        return false;
      }
      if (c.closest?.("zen-folder[collapsed], tab-group[collapsed]")) {
        return false;
      }
      return true;
    });
    const idx = list.indexOf(tab);
    if (idx === -1) {
      return null;
    }
    const isUsable = (c) =>
      c &&
      c !== tab &&
      !c.splitView &&
      !c.group?.hasAttribute?.("split-view-group") &&
      !c.ziaSplit?.id &&
      !c.hasAttribute("zia-split-tile") &&
      c.pinned === tab.pinned &&
      canSplitWith(tab, c);
    for (let i = idx + 1; i < list.length; i++) {
      if (isUsable(list[i])) {
        return list[i];
      }
    }
    for (let i = idx - 1; i >= 0; i--) {
      if (isUsable(list[i])) {
        return list[i];
      }
    }
    return null;
  }

  function splitTargetFor(tab) {
    const initial = splitDrop.dragInitialSelected;
    if (initial && !initial.closing && initial.isConnected && !initial.hidden) {
      if (initial !== tab) {
        return initial;
      }
      const neighbor = adjacentSplitNeighbor(tab);
      if (neighbor) {
        return neighbor;
      }
      return initial;
    }
    if (gBrowser.selectedTab && gBrowser.selectedTab !== tab) {
      return gBrowser.selectedTab;
    }
    if (!window.__ziaDeferredTabSelectInstalled) {
      const last = splitDrop.lastSelect;
      const selectedByThisDrag =
        last &&
        last.tab === tab &&
        gBrowser.selectedTab === tab &&
        splitDrop.dragStartedAt - last.time < PRESS_SELECT_MS &&
        splitDrop.dragStartedAt >= last.time;
      const previous = last?.previous;
      if (selectedByThisDrag && previous && !previous.closing && previous.isConnected && !previous.hidden) {
        return previous;
      }
    }
    const current = gBrowser.selectedTab;
    if (current === tab) {
      const neighbor = adjacentSplitNeighbor(tab);
      if (neighbor) {
        return neighbor;
      }
    }
    return current;
  }

  function canSplitWith(tab, current = gBrowser.selectedTab) {
    const splitter = window.gZenViewSplitter;
    if (!splitter || !tab || !current || tab.closing || tab.hasAttribute("zen-empty-tab")) {
      return false;
    }
    // (a folder dragged is its name, not a tab: it can't be split; the tabs
    // in one still can)
    if (!gBrowser.isTab?.(tab)) {
      return false;
    }
    if (tab.hasAttribute("zen-live-folder-item-id")) {
      return false;
    }
    // A tab that's already in a split (or a split essential) can't be split
    // again: the cards came up for one, and dropping it there broke things
    if (tab.splitView || tab.group?.hasAttribute?.("split-view-group") || tab.ziaSplit?.id || tab.hasAttribute("zia-split-tile")) {
      return false;
    }
    if (tab === current && current.splitView) {
      return false;
    }
    if (tab !== current && tab.splitView && current.splitView && tab.group && tab.group === current.group) {
      return false;
    }
    const group = splitter._data?.find?.((g) => g.tabs.includes(current));
    return !(group && group.tabs.length >= (splitter.MAX_TABS || 4));
  }

  function makeZone(side) {
    const zone = document.createElementNS(XHTML_NS, "div");
    zone.className = "zia-split-zone";
    zone.setAttribute("side", side);
    const inner = document.createElementNS(XHTML_NS, "div");
    inner.className = "zia-split-zone-inner";
    const icon = document.createElementNS(XHTML_NS, "div");
    icon.className = "zia-split-zone-icon";
    const label = document.createElementNS(XHTML_NS, "div");
    label.className = "zia-split-zone-label";
    label.textContent = side === "left" ? "Add left split" : "Add right split";
    inner.append(icon, label);
    zone.appendChild(inner);
    return zone;
  }

  function ensureSplitOverlay() {
    if (splitDrop.overlay) {
      return splitDrop.overlay;
    }
    const overlay = document.createElementNS(XHTML_NS, "div");
    overlay.id = "zia-split-drop";
    splitDrop.zones.left = makeZone("left");
    splitDrop.zones.right = makeZone("right");
    overlay.append(splitDrop.zones.left, splitDrop.zones.right);

    overlay.addEventListener("dragover", onSplitDragOver);
    overlay.addEventListener("drop", onSplitDrop);
    overlay.addEventListener("dragleave", (event) => {
      if (!event.relatedTarget) {
        hideSplitDrop();
      }
    });
    root.appendChild(overlay);
    splitDrop.overlay = overlay;
    return overlay;
  }

  const DRAG_PICTURE_W = 200;
  const DRAG_PICTURE_H = 125;
  let blankDragImage = null;
  const lastCursor = { x: 0, y: 0 };
  let lastBlankAt = 0;

  function hideSystemDragImage(dt, force = true) {
    // When Dia tab dragging is enabled, 28-tab-dragging.js already blanked the
    // OS drag image on dragstart; skipping updateDragImage avoids synchronous
    // Win32 OLE bitmap rasterization RPCs on every sidebar <-> page crossing.
    if (featureOn("dia-tab-drag")) {
      return;
    }
    if (!dt || (!force && Date.now() - lastBlankAt < 250)) {
      return;
    }
    lastBlankAt = Date.now();
    try {
      if (!blankDragImage) {
        blankDragImage = document.createElementNS(XHTML_NS, "canvas");
        blankDragImage.id = "zia-split-blank-drag-image";
        blankDragImage.width = 32;
        blankDragImage.height = 32;
        blankDragImage.getContext("2d").clearRect(0, 0, 32, 32);
        root.appendChild(blankDragImage);
      }
      dt.updateDragImage(blankDragImage, 16, 16);
      splitDrop.dragImageSet = true;
    } catch (err) {
      noteError("split drop cards: hideSystemDragImage", err);
    }
  }

  function movePicture(x, y) {
    lastCursor.x = x;
    lastCursor.y = y;
    const canvas = splitDrop.thumb;
    if (canvas?.hasAttribute("following")) {
      canvas.style.translate = `${Math.round(x - DRAG_PICTURE_W / 2)}px ${Math.round(y - DRAG_PICTURE_H / 2)}px`;
    }
  }

  async function makeDragPicture(tab) {
    const width = DRAG_PICTURE_W;
    const height = DRAG_PICTURE_H;
    const canvas = splitDrop.thumb || document.createElementNS(XHTML_NS, "canvas");
    canvas.id = "zia-split-drag-picture";
    const ratio = window.devicePixelRatio || 1;
    canvas.width = Math.round(width * ratio);
    canvas.height = Math.round(height * ratio);
    canvas.style.width = `${width}px`;
    canvas.style.height = `${height}px`;
    if (!canvas.isConnected) {
      root.appendChild(canvas);
    }
    splitDrop.thumb = canvas;
    const ctx = canvas.getContext("2d");
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    ctx.clearRect(0, 0, width, height);
    ctx.save();
    ctx.beginPath();
    ctx.roundRect(0.5, 0.5, width - 1, height - 1, 7);
    ctx.clip();
    ctx.fillStyle = "#1f1f1f";
    ctx.fillRect(0, 0, width, height);
    try {
      const browser = tab.linkedBrowser;
      const pageW = browser?.clientWidth;
      const pageH = browser?.clientHeight;
      if (!browser?.drawSnapshot || !pageW || !pageH) {
        throw new Error("page not drawable");
      }
      const cover = Math.max(width / pageW, height / pageH);
      const cropW = width / cover;
      const cropH = height / cover;
      const scroll = scrollPositions.get(browser) || { x: 0, y: 0 };
      const bitmap = await browser.drawSnapshot(
        scroll.x + (pageW - cropW) / 2,
        scroll.y,
        cropW,
        cropH,
        cover * ratio,
        "rgb(31, 31, 31)"
      );
      if (!bitmap) {
        throw new Error("no snapshot");
      }
      ctx.drawImage(bitmap, 0, 0, width, height);
      bitmap.close?.();
    } catch (err) {
      console.warn("[Zia] Drag picture: couldn't draw the page, showing its icon instead.", err);
      const icon = new Image();
      icon.src = tab.getAttribute("image") || "";
      await icon.decode().catch(() => {});
      if (icon.naturalWidth) {
        ctx.drawImage(icon, width / 2 - 12, height / 2 - 12, 24, 24);
      }
    }
    ctx.restore();
    ctx.strokeStyle = "rgba(255, 255, 255, 0.28)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.roundRect(0.5, 0.5, width - 1, height - 1, 7);
    ctx.stroke();
    return canvas;
  }

  function showSplitDrop(tab, event) {
    const overlay = ensureSplitOverlay();
    const mode = splitDropStyle();
    splitDrop.mode = mode;
    if (overlay.getAttribute("style-mode") !== mode) {
      overlay.setAttribute("style-mode", mode);
    }

    const box = splitDrop.pageBox || (mode === "dia" ? splitHostBox() : gBrowser.tabbox.getBoundingClientRect());
    overlay.style.setProperty("--zia-drop-left", `${box.left}px`);
    overlay.style.setProperty("--zia-drop-top", `${box.top}px`);
    overlay.style.setProperty("--zia-drop-width", `${box.width}px`);
    overlay.style.setProperty("--zia-drop-height", `${box.height}px`);
    splitDrop.tab = tab;
    splitDrop.side = null;
    splitDrop.dragImageSet = false;

    const target = splitDrop.target;
    let switched = false;
    const showTarget = () => {
      if (switched) {
        return;
      }
      switched = true;
      if (target && splitDrop.tab === tab && overlay.hasAttribute("open")) {
        if (gBrowser.selectedTab !== target) {
          if (gBrowser.selectedTab === tab && !splitDrop.autoSwitchedFrom) {
            splitDrop.autoSwitchedFrom = tab;
          }
          gBrowser.selectedTab = target;
        }
        if (splitDrop.singlePush?.waitingForTarget) {
          splitDrop.singlePush.waitingForTarget = false;
          if (splitDrop.side) {
            applySingleSplitPush(splitDrop.side);
          }
        }
      }
    };

    if (mode === "dia") {
      window.__ziaDiaSplitActive = true;
      window.__ziaHideDragThumb?.();
      document.getElementById("zia-drag-thumb")?.remove();
      document.getElementById("zen-split-view-drag-image")?.remove();
      hideSystemDragImage(event.dataTransfer);
      const joinState = initJoinSplitState(target);
      const selfSplit = !joinState && isSelfSplitPair(tab, target);
      const sp = !joinState ? initSingleSplitPush(box, selfSplit) : null;
      if (sp && !selfSplit && target && gBrowser.selectedTab !== target) {
        sp.waitingForTarget = true;
      }
      const colCount = joinState ? joinState.panes.length + 1 : 2;
      const isColLayout = !!joinState?.isColLayout;
      const layoutKey = `${isColLayout ? "col" : "row"}:${colCount}`;
      if (joinState) {
        overlay.setAttribute("joining-split", "true");
      } else {
        overlay.removeAttribute("joining-split");
      }
      const reusing = !!(
        splitDrop.diaCache &&
        splitDrop.diaCache.tab === tab &&
        splitDrop.diaCache.layoutKey === layoutKey &&
        splitDrop.diaCache.card?.isConnected
      );
      const shot = startDiaSplitCard(tab, box, event.clientX || lastCursor.x, event.clientY || lastCursor.y, colCount, isColLayout);
      overlay.setAttribute("open", "true");
      if (selfSplit && sp) {
        if (reusing) {
          hideSelfSplitHost(sp);
        } else {
          shot.finally(() => hideSelfSplitHost(sp));
          sp.hideTimer = setTimeout(() => hideSelfSplitHost(sp), 120);
        }
      }
      if (target && gBrowser.selectedTab !== target) {
        if (reusing) {
          showTarget();
        } else {
          shot.finally(showTarget);
          setTimeout(showTarget, 180);
        }
      }
      requestAnimationFrame(() => {
        if (overlay.hasAttribute("open")) {
          overlay.setAttribute("shown", "true");
        }
      });
      return;
    }

    overlay.removeAttribute("joining-split");

    window.__ziaDiaSplitActive = false;
    const picture = makeDragPicture(tab);
    picture.finally(showTarget);
    setTimeout(showTarget, 450);
    overlay.setAttribute("open", "true");

    requestAnimationFrame(() => {
      if (overlay.hasAttribute("open")) {
        overlay.setAttribute("shown", "true");
      }
    });

    const dt = event.dataTransfer;
    picture.then((canvas) => {
      if (splitDrop.tab !== tab || !overlay.hasAttribute("open") || splitDrop.mode !== "cards") {
        return;
      }
      hideSystemDragImage(dt);
      canvas.setAttribute("following", "true");
      movePicture(lastCursor.x, lastCursor.y);
    });
  }

  function hideSplitDrop(event, settleSide = null, keepCache = false, settleRect = null) {
    const overlay = splitDrop.overlay;
    window.__ziaDiaSplitActive = false;
    const restoreAutoSwitchedTab = () => {
      const prev = splitDrop.autoSwitchedFrom;
      splitDrop.autoSwitchedFrom = null;
      if (prev && prev.isConnected && !prev.closing && !prev.hidden && gBrowser.selectedTab !== prev) {
        try {
          gBrowser.selectedTab = prev;
        } catch {}
      }
    };
    if (!overlay?.hasAttribute("open")) {
      if (!keepCache) {
        if (splitDrop.dia || splitDrop.diaCache) {
          destroyDiaSplitCache(true);
        }
        if (splitDrop.joinState) {
          restoreJoinSplitPush(false, false);
        }
        if (splitDrop.singlePush) {
          restoreSingleSplitPush(false, false);
        }
        if (!settleSide) {
          restoreAutoSwitchedTab();
        } else {
          splitDrop.autoSwitchedFrom = null;
        }
        splitDrop.tab = null;
        splitDrop.target = null;
        splitDrop.side = null;
      }
      return;
    }
    if (settleSide) {
      splitDrop.autoSwitchedFrom = null;
    } else {
      restoreAutoSwitchedTab();
    }
    overlay.removeAttribute("shown");
    overlay.removeAttribute("open");
    overlay.removeAttribute("joining-split");
    splitDrop.thumb?.removeAttribute("following");
    setDropSide(null);
    if (splitDrop.joinState) {
      if (settleSide) {
        // Dropping into the existing split: clear transition flag without
        // snapping panes back, since splitTabToSide immediately applies the
        // exact same layout geometry.
        restoreJoinSplitPush(true, false);
      } else {
        restoreJoinSplitPush(false, keepCache);
      }
    }
    if (splitDrop.singlePush) {
      if (settleSide) {
        // Keep the single page pushed until splitTabToSide runs on the next tick
        // so there is zero 1-frame snap-back to full width before the 2-pane split appears.
        splitDrop.singlePush.dropping = true;
        cleanupSingleSlide(splitDrop.singlePush.host);
      } else {
        restoreSingleSplitPush(false, keepCache);
      }
    }
    if (splitDrop.dia || splitDrop.diaCache) {
      if (settleSide) {
        settleDiaSplitCard(settleSide, settleRect);
      } else if (keepCache) {
        pauseDiaSplitCard();
      } else {
        destroyDiaSplitCache(false);
      }
    }
    if (splitDrop.dragImageSet && !featureOn("dia-tab-drag") && event?.dataTransfer) {
      try {
        const original = gBrowser.tabContainer.tabDragAndDrop?.originalDragImageArgs;
        if (original) {
          event.dataTransfer.updateDragImage(...original);
        }
      } catch (err) {
        noteError("split drop cards: hideSplitDrop", err);
      }
    }
    splitDrop.tab = null;
    if (!keepCache) {
      splitDrop.target = null;
    }
    splitDrop.dragImageSet = false;
  }

  function setDropSide(side, cursorX = 0, cursorY = 0) {
    const changed = splitDrop.side !== side;
    splitDrop.side = side;
    if (changed && splitDrop.mode === "dia") {
      wakeDiaSplitCard();
    }
    const overlay = splitDrop.overlay;
    if (!overlay) {
      return;
    }
    overlay.toggleAttribute("has-side", !!side);
    const isDia = splitDrop.mode === "dia";
    for (const [name, zone] of Object.entries(splitDrop.zones)) {
      const active = name === side;
      zone.toggleAttribute("active", active);
      if (!active || isDia) {
        zone.style.setProperty("--zia-zone-tx", "0px");
        zone.style.setProperty("--zia-zone-ty", "0px");
        continue;
      }
      const box = overlay.getBoundingClientRect();
      const w = Math.min(ZONE_ACTIVE_W, box.width * 0.45);
      const h = Math.min(ZONE_ACTIVE_H, box.height * 0.86);
      const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
      let tx;
      if (name === "left") {
        const baseCentre = box.left + ZONE_EDGE + w / 2;
        tx = clamp((cursorX - baseCentre) * MAGNET_PULL_X, 8 - (box.left + ZONE_EDGE), box.width / 2 - ZONE_EDGE - w);
      } else {
        const baseCentre = box.right - ZONE_EDGE - w / 2;
        tx = clamp((cursorX - baseCentre) * MAGNET_PULL_X, -(box.width / 2 - ZONE_EDGE - w), window.innerWidth - 8 - (box.right - ZONE_EDGE));
      }
      const room = Math.max(0, box.height / 2 - h / 2 - 8);
      const ty = clamp((cursorY - (box.top + box.height / 2)) * MAGNET_PULL_Y, -room, room);
      zone.style.setProperty("--zia-zone-tx", `${tx.toFixed(1)}px`);
      zone.style.setProperty("--zia-zone-ty", `${ty.toFixed(1)}px`);
    }
  }

  function sideAt(event) {
    const box = splitDrop.pageBox || (splitDrop.mode === "dia" ? splitHostBox() : gBrowser.tabbox.getBoundingClientRect());
    if (event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom) {
      return null;
    }
    const share = splitDrop.mode === "dia" ? DIA_SIDE_SHARE : MAGNET_SHARE;
    const x = event.clientX - box.left;
    if (x < box.width * share) {
      return "left";
    }
    if (x > box.width * (1 - share)) {
      return "right";
    }
    return null;
  }

  function followDrag(event) {
    if (splitDrop.mode === "dia") {
      lastCursor.x = event.clientX;
      lastCursor.y = event.clientY;
      updateDiaSplitCard(event.clientX, event.clientY);
      hideSystemDragImage(event.dataTransfer, false);
      if (splitDrop.joinState) {
        const box = splitDrop.pageBox || splitHostBox();
        const slotIdx = joinSlotAt(event, box, splitDrop.joinState);
        if (slotIdx != null) {
          if (slotIdx !== splitDrop.joinIndex) {
            Services.zen?.playHapticFeedback?.();
          }
          applyJoinSplitPush(slotIdx);
          splitDrop.side = slotIdx === 0 ? "left" : "right";
        } else {
          splitDrop.side = null;
        }
        return;
      }
      if (splitDrop.singlePush) {
        const box = splitDrop.pageBox || splitHostBox();
        if (event.clientX >= box.left && event.clientX <= box.right && event.clientY >= box.top && event.clientY <= box.bottom) {
          const side = event.clientX < box.left + box.width * 0.5 ? "left" : "right";
          if (side !== splitDrop.side) {
            Services.zen?.playHapticFeedback?.();
            splitDrop.side = side;
            wakeDiaSplitCard();
          }
          applySingleSplitPush(side);
        } else {
          splitDrop.side = null;
        }
        return;
      }
    } else {
      movePicture(event.clientX, event.clientY);
      if (splitDrop.thumb?.hasAttribute("following")) {
        hideSystemDragImage(event.dataTransfer, false);
      }
    }
    const side = sideAt(event);
    if (side !== splitDrop.side && side) {
      Services.zen?.playHapticFeedback?.();
    }
    setDropSide(side, event.clientX, event.clientY);
  }

  function onSplitDragOver(event) {
    if (!splitDrop.tab) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    event.dataTransfer.dropEffect = "move";
  }

  function onSplitDrop(event) {
    const tab = splitDrop.tab;
    const target = splitDrop.target;
    const side = splitDrop.side;
    const isDia = splitDrop.mode === "dia";
    const js = splitDrop.joinState;
    const joinIndex = js && splitDrop.joinIndex != null ? splitDrop.joinIndex : null;
    const joinIsCol = !!js?.isColLayout;
    const box = splitDrop.pageBox || splitHostBox();
    const settleRect = isDia && js && joinIndex != null ? joinSlotRect(box, joinIndex, js) : null;
    event.preventDefault();
    event.stopPropagation();
    hideSplitDrop(event, isDia && tab && side ? side : null, false, settleRect);
    splitDrop.pageBox = null;
    splitDrop.diaGap = null;
    if (!tab || !side) {
      return;
    }
    setTimeout(() => {
      try {
        const sp = splitDrop.singlePush;
        const wasSelfSplit = !!sp?.selfSplit;
        if (!wasSelfSplit) {
          restoreSingleSplitPush(true, false);
        }
        splitTabToSide(tab, side, target, joinIndex, joinIsCol);
        if (wasSelfSplit && splitDrop.singlePush === sp) {
          sp.dropping = false;
          restoreSingleSplitPush(false, false);
        }
      } catch (err) {
        restoreSingleSplitPush(true, false);
        console.error("[Zia] Split on drop failed:", err);
      }
    }, 0);
  }

  function splitTabToSide(tab, side, onTab = gBrowser.selectedTab, joinIndex = null, joinIsCol = false) {
    const splitter = window.gZenViewSplitter;
    const glance = window.gZenGlanceManager;
    const base = onTab && !onTab.closing ? onTab : gBrowser.selectedTab;
    let target = glance?.getTabOrGlanceParent?.(base) ?? base;
    let dragged = glance?.getTabOrGlanceParent?.(tab) ?? tab;

    if (dragged === target) {
      // the new tab page as it is (the search page, an extension's, Zen's)
      const url = searchHomeUrl && newTabSearchEnabled() ? searchHomeUrl : currentNewTabUrl();
      const newTab = gBrowser.addTrustedTab(url, { inBackground: true });
      const left = side === "left";
      splitter.splitTabs(left ? [target, newTab] : [newTab, target], "vsep", left ? 1 : 0);
      gBrowser.selectedTab = newTab;
      return;
    }

    const pair = [dragged, target];
    const anyEssential = pair.some((t) => t.hasAttribute("zen-essential"));
    const somePinned = pair.some((t) => t.pinned) && !pair.every((t) => t.pinned);
    if (anyEssential || somePinned) {
      [dragged, target] = pair.map((t) => (t.pinned ? gBrowser.duplicateTab(t, true) : t));
    }

    const left = side === "left";
    const gridType = joinIsCol ? "hsep" : "vsep";
    splitter.splitTabs(left ? [dragged, target] : [target, dragged], gridType, left ? 0 : 1);

    // If joining an existing split view at a specific column slot (left, middle,
    // or right), place the new pane at that exact column index in layoutTree.
    if (joinIndex != null) {
      try {
        const group = splitter._data?.find?.((g) => g.tabs.includes(dragged));
        const newNode = splitter.getSplitNodeFromTab?.(dragged);
        const children = group?.layoutTree?.children;
        if (children && newNode && newNode.parent === group.layoutTree) {
          const curIdx = children.indexOf(newNode);
          const wantIdx = Math.max(0, Math.min(children.length - 1, joinIndex));
          if (curIdx !== -1 && curIdx !== wantIdx) {
            children.splice(curIdx, 1);
            children.splice(wantIdx, 0, newNode);
            splitter.applyGridLayout(group.layoutTree);
          }
        }
      } catch (err) {
        noteError("split drop cards: place joined split pane", err);
      }
    }

    gBrowser.selectedTab = dragged;
  }

  function installDeferredTabSelect() {
    if (window.__ziaDeferredTabSelectInstalled) {
      return;
    }
    const TabClass = customElements.get("tab");
    const proto = TabClass?.prototype;
    const origMouseDown = proto?.on_mousedown;
    if (typeof origMouseDown !== "function") {
      return;
    }
    window.__ziaDeferredTabSelectInstalled = true;

    let deferred = null;
    const BUTTON_SEL =
      ".tab-close-button, .tab-reset-button, .tab-reset-pin-button, .tab-icon-overlay, .tab-audio-button";

    proto.on_mousedown = function (event) {
      const plainLeft =
        event?.button === 0 &&
        !event.shiftKey &&
        !event.altKey &&
        !event.ctrlKey &&
        !event.metaKey &&
        !event.getModifierState?.("Accel");
      if (
        plainLeft &&
        !this.selected &&
        !this.multiselected &&
        !this.closing &&
        !this.hasAttribute?.("zen-empty-tab") &&
        (gBrowser.multiSelectedTabsCount || 0) <= 1 &&
        !event.target?.closest?.(BUTTON_SEL)
      ) {
        this._selectedOnFirstMouseDown = false;
        deferred = {
          tab: this,
          x: event.clientX,
          y: event.clientY,
          dragged: false,
        };
        return;
      }
      deferred = null;
      return origMouseDown.call(this, event);
    };

    const clearDeferred = () => {
      deferred = null;
    };

    window.addEventListener(
      "dragstart",
      () => {
        if (deferred) {
          deferred.dragged = true;
          deferred = null;
        }
      },
      true
    );

    window.addEventListener(
      "mouseup",
      (event) => {
        const pending = deferred;
        deferred = null;
        if (!pending || pending.dragged || event.button !== 0) {
          return;
        }
        const tab = pending.tab;
        if (!tab?.isConnected || tab.closing || tab.selected) {
          return;
        }
        const sameTab = event.target?.closest?.(".tabbrowser-tab") === tab;
        const closeEnough = Math.hypot(event.clientX - pending.x, event.clientY - pending.y) < 12;
        if (sameTab || closeEnough) {
          try {
            gBrowser.selectedTab = tab;
          } catch (err) {
            noteError("split drop cards: deferred tab select", err);
          }
        }
      },
      true
    );

    window.addEventListener("blur", clearDeferred, false);
    window.addEventListener("contextmenu", clearDeferred, true);

    // Prevent Firefox's startTabDrag from switching selectedItem to an
    // unselected dragged tab (which otherwise loads/shows it in the background
    // and breaks splitting it with the currently open tab).
    const dnd = gBrowser.tabContainer?.tabDragAndDrop;
    if (dnd && typeof dnd.startTabDrag === "function" && !dnd.__ziaNoSelectWrapped) {
      dnd.__ziaNoSelectWrapped = true;
      const origStartTabDrag = dnd.startTabDrag;
      dnd.startTabDrag = function (event, tab, opts) {
        const keepCurrent =
          !opts?.fromTabList &&
          gBrowser.isTab?.(tab) &&
          !tab.selected &&
          !tab.multiselected &&
          !tab.hasAttribute?.("zen-empty-tab") &&
          gBrowser.selectedTab &&
          gBrowser.selectedTab !== tab;
        if (!keepCurrent) {
          return origStartTabDrag.call(this, event, tab, opts);
        }
        const tabsEl = this._tabbrowserTabs;
        const prevSelected = gBrowser.selectedTab;
        let patchedSelected = false;
        let patchedElements = false;
        try {
          if (tabsEl && !Object.prototype.hasOwnProperty.call(tabsEl, "selectedItem")) {
            Object.defineProperty(tabsEl, "selectedItem", {
              configurable: true,
              get() {
                return prevSelected;
              },
              set() {},
            });
            patchedSelected = true;
          }
          if (!Object.prototype.hasOwnProperty.call(gBrowser, "selectedElements")) {
            Object.defineProperty(gBrowser, "selectedElements", {
              configurable: true,
              get() {
                return [tab];
              },
            });
            patchedElements = true;
          }
          return origStartTabDrag.call(this, event, tab, opts);
        } finally {
          if (patchedSelected) {
            delete tabsEl.selectedItem;
          }
          if (patchedElements) {
            delete gBrowser.selectedElements;
          }
        }
      };
    }
  }

  function watchSplitDrop() {
    if (!window.gZenViewSplitter || !gBrowser.tabbox) {
      return;
    }
    safely("installDeferredTabSelect", installDeferredTabSelect);
    window.addEventListener(
      "dragover",
      (event) => {
        const open = splitDrop.overlay?.hasAttribute("open");
        if (!open && !Services.prefs.getBoolPref("zia.split.drop-cards", true)) {
          return;
        }
        // (the page's box measured once a drag, not on every move: each read laid the
        // sidebar out again mid-drag, slow on Windows, #566)
        splitDrop.pageBox ||= (splitDropStyle() === "dia" ? splitHostBox() : gBrowser.tabbox.getBoundingClientRect());
        const overPage = pointIn(splitDrop.pageBox, event) && !isOverCollapsedSidebar(event);
        if (open) {
          if (overPage) {
            gBrowser.tabContainer.tabDragAndDrop?.clearSpaceSwitchTimer?.();
            event.preventDefault();
            event.stopPropagation();
            if (event.dataTransfer) {
              event.dataTransfer.dropEffect = "move";
            }
          } else {
            hideSplitDrop(event, null, splitDrop.mode === "dia");
            return;
          }
          followDrag(event);
          return;
        }
        if (!overPage) {
          return;
        }
        const tab = draggedTabOf(event);
        const target = splitDrop.target || (tab && splitTargetFor(tab));
        if (tab && canSplitWith(tab, target)) {
          splitDrop.target = target;
          gBrowser.tabContainer.tabDragAndDrop?.clearSpaceSwitchTimer?.();
          showSplitDrop(tab, event);
          followDrag(event);
          event.preventDefault();
          event.stopPropagation();
          if (event.dataTransfer) {
            event.dataTransfer.dropEffect = "move";
          }
        }
      },
      true
    );
    const clearDragState = () => {
      splitDrop.pageBox = null;
      splitDrop.diaGap = null;
      splitDrop.diaFallbackBg = null;
      splitDrop.dragInitialSelected = null;
      splitDrop.autoSwitchedFrom = null;
      splitDrop.tab = null;
      splitDrop.target = null;
      splitDrop.side = null;
      restoreJoinSplitPush(false, false);
      restoreSingleSplitPush(false, false);
      const appWrapper = document.getElementById("zen-appcontent-wrapper");
      if (appWrapper?.hasAttribute("zia-self-split-blank") && !splitDrop.singlePush?.dropping) {
        appWrapper.removeAttribute("zia-self-split-blank");
        revealSelfSplitHost(appWrapper);
      }
      destroyDiaSplitCache(true);
    };
    window.addEventListener("dragend", (event) => {
      hideSplitDrop(event);
      clearDragState();
    }, true);

    gBrowser.tabContainer.addEventListener("TabSelect", (event) => {
      splitDrop.lastSelect = { tab: event.target, previous: event.detail?.previousTab || null, time: Date.now() };
    });
    window.addEventListener(
      "dragstart",
      () => {
        splitDrop.dragStartedAt = Date.now();
        clearDragState();
        splitDrop.dragInitialSelected = gBrowser.selectedTab || null;
      },
      true
    );
    window.addEventListener(
      "drop",
      (event) => {
        if (!event.target?.closest?.("#zia-split-drop")) {
          hideSplitDrop(event);
          splitDrop.pageBox = null;
          splitDrop.diaGap = null;
        }
      },
      true
    );
  }

