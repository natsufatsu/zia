  /* ---------- Dia-style top-bar Add button, popover & split-tab Chat pane ---------- */
  const ZIA_CHAT_URL = "chrome://sine/content/zia/chat/index.html";
  const ZIA_CHAT_DOCS = new Set();
  const ZIA_CHAT_PENDING_PROMPTS = new WeakMap();

  function isZiaChat(uri) {
    const spec = typeof uri === "string" ? uri : uri?.spec || "";
    return spec === ZIA_CHAT_URL || spec.startsWith(`${ZIA_CHAT_URL}?`) || spec.startsWith(`${ZIA_CHAT_URL}#`);
  }

  function collectChatContextForDoc(doc) {
    const browser = doc?.defaultView?.browsingContext?.embedderElement || null;
    const chatTab = browser ? gBrowser.getTabForBrowser(browser) : null;
    let siblingTab = null;
    try {
      const splitter = window.gZenViewSplitter;
      const viewData = splitter && splitter.currentView >= 0 ? splitter._data?.[splitter.currentView] : null;
      if (viewData?.tabs?.length && chatTab && viewData.tabs.includes(chatTab)) {
        siblingTab =
          viewData.tabs.find((t) => t !== chatTab && !isZiaChat(t?.linkedBrowser?.currentURI)) || null;
      }
    } catch {}
    if (!siblingTab && gBrowser?.selectedTab && gBrowser.selectedTab !== chatTab && !isZiaChat(gBrowser.selectedTab?.linkedBrowser?.currentURI)) {
      siblingTab = gBrowser.selectedTab;
    }

    const siblingBrowser = siblingTab?.linkedBrowser || null;
    const siblingUri = siblingBrowser?.currentURI?.spec || "";
    const isBlankSibling =
      !siblingUri ||
      siblingUri === "about:blank" ||
      siblingUri === "about:newtab" ||
      siblingUri === "about:home" ||
      isZiaNewTab(siblingUri) ||
      isZiaChat(siblingUri);
    const siblingTitle = isBlankSibling
      ? ""
      : (siblingBrowser?.contentTitle || siblingTab?.label || "").trim();

    const workspaceIcons = [];
    const seen = new Set();
    try {
      const tabs = gBrowser.visibleTabs || [];
      for (const tab of tabs) {
        if (!tab || tab === chatTab || tab.hasAttribute("zen-empty-tab")) {
          continue;
        }
        const u = tab.linkedBrowser?.currentURI?.spec || "";
        if (!u || isZiaNewTab(u) || isZiaChat(u) || u.startsWith("about:")) {
          continue;
        }
        const img =
          tab.getAttribute("image") ||
          tab.querySelector?.(".tab-icon-image")?.getAttribute("src") ||
          (/^https?:\/\//i.test(u) ? `page-icon:${u}` : "");
        if (!img || seen.has(img)) {
          continue;
        }
        seen.add(img);
        workspaceIcons.push(img);
        if (workspaceIcons.length >= 6) {
          break;
        }
      }
    } catch {}

    return {
      siblingTitle,
      siblingUrl: isBlankSibling ? "" : siblingUri,
      workspaceIcons,
    };
  }

  function pushThemeToZiaChat(doc, theme = null) {
    try {
      const resolved = theme || currentNewTabTheme();
      doc.dispatchEvent(new doc.defaultView.CustomEvent("ZiaChat:Theme", { detail: JSON.stringify(resolved) }));
    } catch {
      ZIA_CHAT_DOCS.delete(doc);
    }
  }

  function pushContextToZiaChat(doc) {
    try {
      const ctx = collectChatContextForDoc(doc);
      doc.dispatchEvent(new doc.defaultView.CustomEvent("ZiaChat:Context", { detail: JSON.stringify(ctx) }));
    } catch {
      ZIA_CHAT_DOCS.delete(doc);
    }
  }

  function syncZiaAddButtonAccent(theme = null) {
    try {
      const resolved = theme || currentNewTabTheme();
      const accent = resolved?.accent || "#c46a82";
      root.style.setProperty("--zia-chat-accent", accent);
      if (resolved?.cardBg) {
        root.style.setProperty("--zia-chat-surface", resolved.cardBg);
      }
      if (resolved?.spaceA) {
        root.style.setProperty("--zia-chat-bg-top", resolved.spaceA);
      }
    } catch {}
  }

  function broadcastToZiaChats(theme = null) {
    const resolved = theme || currentNewTabTheme();
    syncZiaAddButtonAccent(resolved);
    for (const doc of [...ZIA_CHAT_DOCS]) {
      if (!doc.defaultView || doc.defaultView.closed) {
        ZIA_CHAT_DOCS.delete(doc);
        continue;
      }
      pushThemeToZiaChat(doc, resolved);
    }
  }

  function attachZiaChatDoc(doc) {
    if (!doc || ZIA_CHAT_DOCS.has(doc)) {
      return;
    }
    ZIA_CHAT_DOCS.add(doc);
    const browser = doc.defaultView?.browsingContext?.embedderElement || null;
    syncNewTabBrowserTransparency(browser, ZIA_CHAT_URL);

    const flushInitial = () => {
      pushThemeToZiaChat(doc);
      pushContextToZiaChat(doc);
      try {
        const container = browser?.closest?.(".browserSidebarContainer");
        if (container && typeof updatePaneBar === "function") {
          updatePaneBar(container);
        } else if (typeof refreshPanes === "function") {
          refreshPanes();
        }
      } catch {}
      const pendingPrompt = browser ? ZIA_CHAT_PENDING_PROMPTS.get(browser) : null;
      if (pendingPrompt) {
        ZIA_CHAT_PENDING_PROMPTS.delete(browser);
        try {
          doc.dispatchEvent(
            new doc.defaultView.CustomEvent("ZiaChat:Submit", { detail: JSON.stringify({ text: pendingPrompt }) })
          );
        } catch {}
      }
    };

    const onReady = () => flushInitial();
    const onTitle = (event) => {
      try {
        const data = JSON.parse(event.detail);
        if (typeof data?.title === "string" && data.title.trim()) {
          doc.title = data.title.trim();
        }
      } catch {}
      try {
        const container = browser?.closest?.(".browserSidebarContainer");
        if (container && typeof updatePaneBar === "function") {
          updatePaneBar(container);
        }
      } catch {}
    };

    doc.addEventListener("ZiaChat:Ready", onReady);
    doc.addEventListener("ZiaChat:Title", onTitle);
    doc.defaultView?.addEventListener(
      "unload",
      () => {
        doc.removeEventListener("ZiaChat:Ready", onReady);
        doc.removeEventListener("ZiaChat:Title", onTitle);
        ZIA_CHAT_DOCS.delete(doc);
      },
      { once: true }
    );

    if (doc.readyState === "complete" || doc.readyState === "interactive") {
      flushInitial();
    }
  }

  function openZiaChatSplit(initialPrompt = "") {
    const currentTab = gBrowser.selectedTab;
    const userContextId = Number(currentTab?.getAttribute("usercontextid")) || 0;
    const chatTab = gBrowser.addTrustedTab(ZIA_CHAT_URL, {
      triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal(),
      userContextId,
      skipAnimation: true,
    });
    if (!chatTab) {
      return null;
    }
    const browser = chatTab.linkedBrowser;
    syncNewTabBrowserTransparency(browser, ZIA_CHAT_URL);
    const cleanPrompt = typeof initialPrompt === "string" ? initialPrompt.trim() : "";
    if (cleanPrompt && browser) {
      ZIA_CHAT_PENDING_PROMPTS.set(browser, cleanPrompt);
    }

    const splitter = window.gZenViewSplitter;
    const canSplitCurrent =
      !!currentTab &&
      currentTab !== chatTab &&
      !currentTab.hidden &&
      !currentTab.hasAttribute("zen-empty-tab") &&
      !currentTab.hasAttribute("zen-essential") &&
      !!splitter;

    let didSplit = false;
    if (canSplitCurrent) {
      try {
        const viewData = splitter.currentView >= 0 ? splitter._data?.[splitter.currentView] : null;
        if (viewData?.tabs?.includes(currentTab)) {
          if (typeof splitter.addTabToSplit === "function") {
            splitter.addTabToSplit(chatTab);
            didSplit = true;
          } else if (typeof splitter.splitTabs === "function") {
            const groupTabs = [...viewData.tabs, chatTab];
            splitter.splitTabs(groupTabs, "vsep", groupTabs.length - 1);
            didSplit = true;
          }
        } else if (typeof splitter.splitTabs === "function") {
          splitter.splitTabs([currentTab, chatTab], "vsep", 1);
          didSplit = true;
          try {
            const newView = splitter.currentView >= 0 ? splitter._data?.[splitter.currentView] : null;
            const tree = newView?.layoutTree;
            if (tree?.children?.length === 2 && typeof splitter.applyGridLayout === "function") {
              tree.children[0].sizeInParent = 62;
              tree.children[1].sizeInParent = 38;
              splitter.applyGridLayout(tree);
            }
          } catch {}
        }
      } catch (err) {
        noteError("chat pane: splitTabs", err);
      }
    }

    gBrowser.selectedTab = chatTab;
    if (didSplit && typeof scheduleRefreshPanes === "function") {
      scheduleRefreshPanes();
    }
    setTimeout(() => {
      try {
        const doc = chatTab.linkedBrowser?.contentDocument;
        if (doc && isZiaChat(doc.documentURI)) {
          attachZiaChatDoc(doc);
          doc.dispatchEvent(new doc.defaultView.CustomEvent("ZiaChat:Focus"));
        }
      } catch {}
    }, 120);
    return chatTab;
  }

  let ziaAddPopover = null;
  let ziaAddPopoverInput = null;
  let ziaAddPopoverAnchor = null;

  function closeZiaAddPopover() {
    if (!ziaAddPopover || ziaAddPopover.hidden) {
      return;
    }
    ziaAddPopover.hidden = true;
    ziaAddPopover.removeAttribute("open");
    if (ziaAddPopoverAnchor) {
      ziaAddPopoverAnchor.setAttribute("aria-expanded", "false");
      ziaAddPopoverAnchor = null;
    }
  }

  function ensureZiaAddPopover() {
    if (ziaAddPopover && ziaAddPopover.isConnected) {
      return ziaAddPopover;
    }
    const pop = document.createElementNS(XHTML_NS, "div");
    pop.id = "zia-add-popover";
    pop.className = "zia-add-popover";
    pop.setAttribute("role", "dialog");
    pop.setAttribute("aria-label", "Add pane");
    pop.hidden = true;

    const arrow = document.createElementNS(XHTML_NS, "div");
    arrow.className = "zia-add-popover-arrow";

    const inputWrap = document.createElementNS(XHTML_NS, "div");
    inputWrap.className = "zia-add-popover-input-wrap";

    const input = document.createElementNS(XHTML_NS, "input");
    input.id = "zia-add-popover-input";
    input.className = "zia-add-popover-input";
    input.type = "text";
    input.placeholder = "What do you want to know?";
    input.setAttribute("autocomplete", "off");
    input.setAttribute("spellcheck", "false");
    input.addEventListener("keydown", (event) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        closeZiaAddPopover();
        return;
      }
      if (event.key === "Enter" && !event.isComposing) {
        event.preventDefault();
        event.stopPropagation();
        const text = input.value.trim();
        input.value = "";
        closeZiaAddPopover();
        openZiaChatSplit(text);
      }
    });

    const inputSend = document.createElementNS(XHTML_NS, "button");
    inputSend.type = "button";
    inputSend.className = "zia-add-popover-send";
    inputSend.setAttribute("title", "Start Chat");
    inputSend.setAttribute("aria-label", "Start Chat");
    const plusSvg = document.createElementNS(SVG_NS, "svg");
    plusSvg.setAttribute("viewBox", "0 0 24 24");
    plusSvg.setAttribute("width", "14");
    plusSvg.setAttribute("height", "14");
    plusSvg.setAttribute("fill", "none");
    plusSvg.setAttribute("stroke", "currentColor");
    plusSvg.setAttribute("stroke-width", "2");
    plusSvg.setAttribute("stroke-linecap", "round");
    plusSvg.setAttribute("stroke-linejoin", "round");
    for (const d of ["M12 19V5", "m6 11 6-6 6 6"]) {
      const p = document.createElementNS(SVG_NS, "path");
      p.setAttribute("d", d);
      plusSvg.append(p);
    }
    inputSend.append(plusSvg);
    inputSend.addEventListener("click", (event) => {
      event.stopPropagation();
      const text = input.value.trim();
      input.value = "";
      closeZiaAddPopover();
      openZiaChatSplit(text);
    });
    inputWrap.append(input, inputSend);

    const grid = document.createElementNS(XHTML_NS, "div");
    grid.className = "zia-add-popover-grid";

    // Chat option tile (Dia-style "Ask Zia" speech-bubble sticker)
    const chatTile = document.createElementNS(XHTML_NS, "button");
    chatTile.id = "zia-add-chat-tile";
    chatTile.type = "button";
    chatTile.className = "zia-add-tile";

    const stickerWrap = document.createElementNS(XHTML_NS, "div");
    stickerWrap.className = "zia-add-tile-art";
    const stickerSvg = document.createElementNS(SVG_NS, "svg");
    stickerSvg.setAttribute("class", "zia-chat-sticker-svg");
    stickerSvg.setAttribute("viewBox", "0 0 92 64");
    stickerSvg.setAttribute("width", "74");
    stickerSvg.setAttribute("height", "52");
    stickerSvg.setAttribute("aria-hidden", "true");
    const bubblePath = document.createElementNS(SVG_NS, "path");
    bubblePath.setAttribute(
      "d",
      "M20 11 C40 8 60 9 74 13 C82 15.5 85 22 84 30 C83 38 78 44 68 46 L69 54 C69 55.8 67 56.6 65.6 55.4 L56 47.2 C42 48.2 28 47.4 17 44.5 C9.5 42.5 7 36.5 7.5 28 C8 19.5 11.5 12.2 20 11 Z"
    );
    bubblePath.setAttribute("class", "zia-chat-sticker-bubble");
    const stickerText = document.createElementNS(SVG_NS, "text");
    stickerText.setAttribute("x", "46");
    stickerText.setAttribute("y", "33");
    stickerText.setAttribute("text-anchor", "middle");
    stickerText.setAttribute("transform", "rotate(3 46 31)");
    stickerText.setAttribute("class", "zia-chat-sticker-label");
    stickerText.textContent = "Ask Zia";
    stickerSvg.append(bubblePath, stickerText);
    stickerWrap.append(stickerSvg);

    const tileLabel = document.createElementNS(XHTML_NS, "span");
    tileLabel.className = "zia-add-tile-label";
    tileLabel.textContent = "Chat";

    chatTile.append(stickerWrap, tileLabel);
    chatTile.addEventListener("click", (event) => {
      event.stopPropagation();
      const text = input.value.trim();
      input.value = "";
      closeZiaAddPopover();
      openZiaChatSplit(text);
    });

    grid.append(chatTile);
    pop.append(arrow, inputWrap, grid);
    pop.addEventListener("mousedown", (event) => event.stopPropagation());

    document.documentElement.append(pop);
    ziaAddPopover = pop;
    ziaAddPopoverInput = input;
    return pop;
  }

  function toggleZiaAddPopover(anchorBtn) {
    const pop = ensureZiaAddPopover();
    if (!pop.hidden && ziaAddPopoverAnchor === anchorBtn) {
      closeZiaAddPopover();
      return;
    }
    syncZiaAddButtonAccent();
    pop.hidden = false;
    pop.setAttribute("open", "true");
    ziaAddPopoverAnchor = anchorBtn;
    anchorBtn?.setAttribute("aria-expanded", "true");

    const rect = anchorBtn.getBoundingClientRect();
    const popW = pop.offsetWidth || 340;
    const margin = 12;
    const anchorCenterX = rect.left + rect.width / 2;
    const left = Math.max(margin, Math.min(window.innerWidth - popW - margin, rect.right - popW + 6));
    const top = Math.round(rect.bottom + 9);
    const arrowLeft = Math.max(20, Math.min(popW - 20, anchorCenterX - left));

    pop.style.left = `${Math.round(left)}px`;
    pop.style.top = `${top}px`;
    pop.style.setProperty("--zia-add-arrow-x", `${Math.round(arrowLeft)}px`);

    requestAnimationFrame(() => {
      ziaAddPopoverInput?.focus();
    });
  }

  function makeSplitAddIconSvg() {
    const svg = document.createElementNS(SVG_NS, "svg");
    svg.setAttribute("viewBox", "0 0 18 14");
    svg.setAttribute("width", "14");
    svg.setAttribute("height", "11");
    svg.setAttribute("fill", "none");
    svg.setAttribute("aria-hidden", "true");
    const outer = document.createElementNS(SVG_NS, "rect");
    outer.setAttribute("x", "1");
    outer.setAttribute("y", "1");
    outer.setAttribute("width", "16");
    outer.setAttribute("height", "12");
    outer.setAttribute("rx", "3");
    outer.setAttribute("stroke", "currentColor");
    outer.setAttribute("stroke-width", "1.6");
    const rightHalf = document.createElementNS(SVG_NS, "rect");
    rightHalf.setAttribute("x", "10.5");
    rightHalf.setAttribute("y", "2.6");
    rightHalf.setAttribute("width", "4.9");
    rightHalf.setAttribute("height", "8.8");
    rightHalf.setAttribute("rx", "1.4");
    rightHalf.setAttribute("fill", "currentColor");
    svg.append(outer, rightHalf);
    return svg;
  }

  function installZiaAddButton() {
    const navBar = document.getElementById("nav-bar");
    if (!navBar) {
      return null;
    }
    let btn = document.getElementById("zia-add-pane-btn");
    if (!btn) {
      btn = document.createElementNS(XHTML_NS, "button");
      btn.id = "zia-add-pane-btn";
      btn.type = "button";
      btn.className = "zia-add-pane-btn";
      btn.setAttribute("title", "Add pane (Chat)");
      btn.setAttribute("aria-label", "Add pane");
      btn.setAttribute("aria-haspopup", "dialog");
      btn.setAttribute("aria-expanded", "false");

      const label = document.createElementNS(XHTML_NS, "span");
      label.className = "zia-add-pane-label";
      label.textContent = "Add";
      btn.append(makeSplitAddIconSvg(), label);

      btn.addEventListener("mousedown", (event) => {
        event.stopPropagation();
      });
      btn.addEventListener("click", (event) => {
        event.preventDefault();
        event.stopPropagation();
        toggleZiaAddPopover(btn);
      });
    }

    // Place right next to pinned extensions / unified extensions button, before PanelUI & window controls
    const unifiedExt = document.getElementById("unified-extensions-button");
    const panelUi = document.getElementById("PanelUI-button");
    const winBtns = navBar.querySelector(":scope > .titlebar-buttonbox-container");
    const navTarget = document.getElementById("nav-bar-customization-target");

    if (unifiedExt && unifiedExt.parentNode === navBar) {
      if (btn.previousElementSibling !== unifiedExt) {
        unifiedExt.after(btn);
      }
    } else if (panelUi && panelUi.parentNode === navBar) {
      if (btn.nextElementSibling !== panelUi) {
        panelUi.before(btn);
      }
    } else if (winBtns && winBtns.parentNode === navBar) {
      if (btn.nextElementSibling !== winBtns) {
        winBtns.before(btn);
      }
    } else if (navTarget && navTarget.parentNode === navBar) {
      if (btn.previousElementSibling !== navTarget) {
        navTarget.after(btn);
      }
    } else if (!btn.isConnected) {
      navBar.append(btn);
    }
    return btn;
  }

  function installFastSplitResize() {
    const splitter = window.gZenViewSplitter;
    if (!splitter || splitter.__ziaFastResizeInstalled || typeof splitter.handleSplitterMouseDown !== "function") {
      return;
    }
    const origHandler = splitter.handleSplitterMouseDown;
    const fastHandler = (event) => {
      if (event.button !== 0) {
        return;
      }
      const target = event.target;
      const splitNode = target?.parentSplitNode;
      if (!splitNode?.children?.length || !splitter.tabBrowserPanel) {
        return origHandler(event);
      }
      event.preventDefault();
      splitter.tabBrowserPanel.setAttribute("zen-split-resizing", "true");
      const isVertical = target.getAttribute("orient") === "vertical";
      const dimension = isVertical ? "width" : "height";
      const clientAxis = isVertical ? "clientX" : "clientY";
      const gridIdx = parseInt(target.getAttribute("gridIdx"), 10);
      const startPosition = event[clientAxis];
      const panelSize = splitter.tabBrowserPanel.getBoundingClientRect()[dimension] || 1;
      const pos = splitNode.positionToRoot || { top: 0, right: 0, bottom: 0, left: 0 };
      const rootToNodeSize = isVertical
        ? 100 / Math.max(1, 100 - pos.right - pos.left)
        : 100 / Math.max(1, 100 - pos.bottom - pos.top);
      const originalSizes = splitNode.children.map((c) => c.sizeInParent);
      const minW = typeof splitter.minResizeWidth === "number" ? splitter.minResizeWidth : 10;

      let latestPos = startPosition;
      let lastAppliedPos = startPosition;
      let rafId = 0;

      const applyAt = (curPos) => {
        if (curPos === lastAppliedPos) {
          return;
        }
        lastAppliedPos = curPos;
        for (let i = 0; i < originalSizes.length; i++) {
          splitNode.children[i].sizeInParent = originalSizes[i];
        }
        const movement = curPos - startPosition;
        const movementPercent = (movement / panelSize) * rootToNodeSize * 100;
        let reducingMovement = Math.abs(movementPercent);
        const dir = movementPercent < 0 ? -1 : 1;
        for (let i = gridIdx + (movementPercent < 0 ? 0 : 1); i >= 0 && i < originalSizes.length; i += dir) {
          const current = originalSizes[i];
          const newSize = Math.max(minW, current - reducingMovement);
          splitNode.children[i].sizeInParent = newSize;
          reducingMovement -= current - newSize;
          if (reducingMovement <= 0) {
            break;
          }
        }
        const increasingMovement = Math.abs(movementPercent) - reducingMovement;
        const increaseIndex = gridIdx + (movementPercent < 0 ? 1 : 0);
        splitNode.children[increaseIndex].sizeInParent = originalSizes[increaseIndex] + increasingMovement;
        splitter.applyGridLayout(splitNode);
      };

      const onMove = (dEvent) => {
        latestPos = dEvent[clientAxis];
        if (!rafId) {
          rafId = requestAnimationFrame(() => {
            rafId = 0;
            applyAt(latestPos);
          });
        }
      };

      const finish = () => {
        if (rafId) {
          cancelAnimationFrame(rafId);
          rafId = 0;
        }
        applyAt(latestPos);
        document.removeEventListener("mousemove", onMove, true);
        document.removeEventListener("mouseup", finish, true);
        window.removeEventListener("blur", finish);
        window.setCursor("auto");
        splitter.tabBrowserPanel.removeAttribute("zen-split-resizing");
        if (typeof schedulePanes === "function") {
          schedulePanes();
        }
      };

      window.setCursor(isVertical ? "ew-resize" : "ns-resize");
      document.addEventListener("mousemove", onMove, true);
      document.addEventListener("mouseup", finish, true);
      window.addEventListener("blur", finish, { once: true });
    };

    splitter.handleSplitterMouseDown = fastHandler;
    splitter.__ziaFastResizeInstalled = true;
    splitter.__ziaOrigSplitterMouseDown = origHandler;
    // Rebind any splitters already in the overlay
    for (const el of splitter.overlay?.querySelectorAll?.(".zen-split-view-splitter") || []) {
      el.removeEventListener("mousedown", origHandler);
      el.addEventListener("mousedown", fastHandler);
    }
  }

  function watchZiaChatPane() {
    syncZiaAddButtonAccent();
    installZiaAddButton();
    installFastSplitResize();

    const onDocReady = (event) => {
      const doc = event.target;
      if (doc && isZiaChat(doc.documentURI)) {
        attachZiaChatDoc(doc);
      }
    };
    gBrowser.addEventListener("DOMContentLoaded", onDocReady, true);

    const onContextChange = () => {
      for (const doc of [...ZIA_CHAT_DOCS]) {
        pushContextToZiaChat(doc);
      }
      const tab = gBrowser.selectedTab;
      const doc = tab?.linkedBrowser?.contentDocument;
      if (doc && isZiaChat(doc.documentURI)) {
        attachZiaChatDoc(doc);
      }
    };
    gBrowser.tabContainer.addEventListener("TabSelect", onContextChange);
    gBrowser.tabContainer.addEventListener("TabOpen", onContextChange);
    gBrowser.tabContainer.addEventListener("TabClose", onContextChange);
    gBrowser.tabContainer.addEventListener("TabAttrModified", onContextChange);

    const onDocMouseDown = (event) => {
      if (!ziaAddPopover || ziaAddPopover.hidden) {
        return;
      }
      if (ziaAddPopover.contains(event.target) || ziaAddPopoverAnchor?.contains(event.target)) {
        return;
      }
      closeZiaAddPopover();
    };
    const onWinKeyDown = (event) => {
      if (event.key === "Escape" && ziaAddPopover && !ziaAddPopover.hidden) {
        closeZiaAddPopover();
      }
    };
    const onWinBlur = () => closeZiaAddPopover();
    document.addEventListener("mousedown", onDocMouseDown, true);
    window.addEventListener("keydown", onWinKeyDown, true);
    window.addEventListener("blur", onWinBlur);

    // Attach to any already-open Zia Chat tabs
    for (const tab of gBrowser.tabs || []) {
      const doc = tab.linkedBrowser?.contentDocument;
      if (doc && isZiaChat(doc.documentURI)) {
        attachZiaChatDoc(doc);
      }
    }

    const onWsUpdate = () => {
      setTimeout(() => {
        installZiaAddButton();
        broadcastToZiaChats();
      }, 80);
    };
    window.addEventListener("ZenWorkspacesUIUpdate", onWsUpdate);
    watchPrefs("zen.workspaces.active", onWsUpdate);

    window.addEventListener(
      "unload",
      () => {
        gBrowser.removeEventListener("DOMContentLoaded", onDocReady, true);
        gBrowser.tabContainer.removeEventListener("TabSelect", onContextChange);
        gBrowser.tabContainer.removeEventListener("TabOpen", onContextChange);
        gBrowser.tabContainer.removeEventListener("TabClose", onContextChange);
        gBrowser.tabContainer.removeEventListener("TabAttrModified", onContextChange);
        document.removeEventListener("mousedown", onDocMouseDown, true);
        window.removeEventListener("keydown", onWinKeyDown, true);
        window.removeEventListener("blur", onWinBlur);
        window.removeEventListener("ZenWorkspacesUIUpdate", onWsUpdate);
        ziaAddPopover?.remove();
        ZIA_CHAT_DOCS.clear();
      },
      { once: true }
    );
  }
