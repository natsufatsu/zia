  const ICONS = "chrome://sine/content/zia/icons/";
  const paneColorTimers = new WeakMap();

  function makeInlineSvg(draw) {
    const svg = document.createElementNS(SVG_NS, "svg");
    svg.setAttribute("viewBox", "0 0 16 16");
    svg.setAttribute("aria-hidden", "true");
    draw(svg);
    return svg;
  }

  function gripSvg() {
    return makeInlineSvg((svg) => {
      svg.setAttribute("fill", "currentColor");
      for (const cy of [4, 8, 12]) {
        for (const cx of [5.5, 10.5]) {
          const dot = document.createElementNS(SVG_NS, "circle");
          dot.setAttribute("cx", String(cx));
          dot.setAttribute("cy", String(cy));
          dot.setAttribute("r", "1.2");
          svg.appendChild(dot);
        }
      }
    });
  }

  function unsplitSvg() {
    return makeInlineSvg((svg) => {
      svg.setAttribute("fill", "none");
      svg.setAttribute("stroke", "currentColor");
      svg.setAttribute("stroke-width", "1.5");
      svg.setAttribute("stroke-linecap", "round");
      const line = document.createElementNS(SVG_NS, "line");
      line.setAttribute("x1", "3.5");
      line.setAttribute("y1", "8");
      line.setAttribute("x2", "12.5");
      line.setAttribute("y2", "8");
      svg.appendChild(line);
    });
  }

  function splitContainers() {
    const panels = gBrowser.tabpanels;
    if (panels?.getAttribute("zen-split-view") !== "true") {
      return [];
    }
    return [...panels.querySelectorAll(":scope > .browserSidebarContainer[zen-split='true']")].filter(
      (container) => !container.classList.contains("zen-glance-overlay")
    );
  }

  function paneBrowser(container) {
    return container.querySelector("browser");
  }

  function paneOfBrowser(browser) {
    const container = browser?.closest?.(".browserSidebarContainer");
    return container?.querySelector(":scope .zia-pane-bar") ? container : null;
  }

  function paneButton(name, label, onClick, icon = `${ICONS}${name}.svg`) {
    const button = document.createElementNS(XHTML_NS, "button");
    button.className = `zia-pane-button zia-pane-${name}`;
    button.setAttribute("title", label);
    button.setAttribute("aria-label", label);
    if (typeof icon === "function") {
      button.appendChild(icon());
    } else {
      const img = document.createElementNS(XHTML_NS, "img");
      img.setAttribute("src", icon);
      img.setAttribute("alt", "");
      button.appendChild(img);
    }
    button.addEventListener("click", (event) => {
      event.stopPropagation();
      onClick(event, button);
    });
    return button;
  }

  async function paintPaneSnapshot(browser, canvas, fallbackBg) {
    if (!browser || !canvas) {
      return;
    }
    const pageW = Math.max(1, Math.round(browser.clientWidth || canvas.clientWidth || 1));
    const pageH = Math.max(1, Math.round(browser.clientHeight || canvas.clientHeight || 1));
    const zoom = Math.max(0.1, Number(browser.fullZoom) || 1);
    const cssW = pageW / zoom;
    const cssH = pageH / zoom;
    const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    const scroll = (typeof scrollPositions !== "undefined" && scrollPositions?.get?.(browser)) || { x: 0, y: 0 };
    const backing = browser.getAttribute("transparent") === "true" ? "transparent" : fallbackBg || "rgb(28, 28, 30)";

    let bitmap = null;
    try {
      const wg = browser.browsingContext?.currentWindowGlobal;
      if (wg?.drawSnapshot) {
        bitmap = await wg.drawSnapshot(new DOMRect(scroll.x, scroll.y, cssW, cssH), dpr * zoom, backing);
      } else if (browser.drawSnapshot) {
        bitmap = await browser.drawSnapshot(scroll.x, scroll.y, cssW, cssH, dpr * zoom, backing);
      }
    } catch (err) {
      // (fallback solid backdrop already painted)
    }
    if (!bitmap) {
      return false;
    }
    try {
      if (!canvas.isConnected && !canvas.__ziaPending) {
        return false;
      }
      canvas.width = bitmap.width;
      canvas.height = bitmap.height;
      const ctx = canvas.getContext("2d");
      if (ctx) {
        ctx.drawImage(bitmap, 0, 0);
        return true;
      }
      return false;
    } finally {
      bitmap.close();
    }
  }

  function startPaneDrag(container, grip, downEvent) {
    if (downEvent.button !== 0) {
      return;
    }
    const containers = splitContainers();
    if (containers.length < 2) {
      return;
    }

    const pointerId = downEvent.pointerId;
    const startX = downEvent.clientX;
    const startY = downEvent.clientY;
    const bar = container.querySelector(".zia-pane-bar");
    const browser = paneBrowser(container);
    const barBg = (bar && getComputedStyle(bar).backgroundColor) || "rgb(28, 28, 30)";

    // Kick off page snapshot immediately on pointerdown so it is already ready
    // when the pointer crosses the 4px drag threshold.
    const shotCanvas = document.createElementNS(XHTML_NS, "canvas");
    shotCanvas.className = "zia-drag-card-shot";
    shotCanvas.__ziaPending = true;
    shotCanvas.style.backgroundColor = barBg;
    paintPaneSnapshot(browser, shotCanvas, barBg);

    let active = false;
    let rafId = 0;
    let lastTime = 0;
    let lastClientX = startX;
    let lastClientY = startY;
    let frameDx = 0;
    let smoothVx = 0;
    let scale = 1;
    let angle = 0;
    let angVel = 0;
    let startRect = null;
    let pivotX = 18;
    let pivotY = 18;
    let otherPanes = [];
    let siblingSlideTimers = new Map();
    let swapHistory = [];
    let nextSwapAllowedAt = 0;
    let shield = null;
    let card = null;

    const TARGET_SCALE = 0.66;
    const MAX_TILT = 14;
    const TILT_GAIN = 0.0095;
    const SPRING_K = 190;
    const SPRING_C = 20;
    const SWAP_INSET = 12;

    const refreshOtherPanes = () => {
      otherPanes = containers
        .filter((c) => c !== container)
        .map((c) => ({ container: c, rect: c.getBoundingClientRect() }));
    };

    // Preserve each pane's sizeInParent when swapping siblings in the same
    // row/column so neither website resizes or reflows during rearrangement.
    const swapSplitNodes = (splitter, n1, n2) => {
      if (n1.parent && n1.parent === n2.parent) {
        const children = n1.parent.children;
        const idx1 = children.indexOf(n1);
        const idx2 = children.indexOf(n2);
        if (idx1 !== -1 && idx2 !== -1) {
          children[idx1] = n2;
          children[idx2] = n1;
          return;
        }
      }
      splitter.swapNodes(n1, n2);
    };

    const cleanupSiblingSlide = (target) => {
      const timer = siblingSlideTimers.get(target);
      if (timer) {
        clearTimeout(timer);
        siblingSlideTimers.delete(target);
      }
      target.removeAttribute("zia-pane-sibling-snap");
      target.removeAttribute("zia-pane-sibling-sliding");
      target.style.transform = "";
    };

    const cleanupAllSiblingSlides = () => {
      for (const target of [...siblingSlideTimers.keys()]) {
        cleanupSiblingSlide(target);
      }
    };

    const animateSiblingShift = (target, fromRect, toRect) => {
      cleanupSiblingSlide(target);
      const tx = fromRect.left - toRect.left;
      const ty = fromRect.top - toRect.top;
      if (Math.abs(tx) < 0.5 && Math.abs(ty) < 0.5) {
        return;
      }

      // Pure axis-aligned 2D translate on the live sibling pane (no rotate,
      // no scale, no snapshot swap) so its web content never stretches, jumps,
      // or reflows while sliding into the vacated slot.
      target.setAttribute("zia-pane-sibling-snap", "true");
      target.style.transform = `translate3d(${tx.toFixed(2)}px, ${ty.toFixed(2)}px, 0)`;
      target.getBoundingClientRect();

      target.removeAttribute("zia-pane-sibling-snap");
      target.setAttribute("zia-pane-sibling-sliding", "true");
      target.style.transform = "translate3d(0px, 0px, 0px)";

      const onEnd = (ev) => {
        if (ev.target === target && ev.propertyName === "transform") {
          target.removeEventListener("transitionend", onEnd);
          cleanupSiblingSlide(target);
        }
      };
      target.addEventListener("transitionend", onEnd);
      const timer = setTimeout(() => {
        target.removeEventListener("transitionend", onEnd);
        cleanupSiblingSlide(target);
      }, 280);
      siblingSlideTimers.set(target, timer);
    };

    const performLiveSwap = (targetContainer) => {
      const now = performance.now();
      if (now < nextSwapAllowedAt) {
        return;
      }
      try {
        const splitter = window.gZenViewSplitter;
        const dragTab = gBrowser.getTabForBrowser(paneBrowser(container));
        const targetTab = gBrowser.getTabForBrowser(paneBrowser(targetContainer));
        const dragNode = dragTab && splitter?.getSplitNodeFromTab?.(dragTab);
        const targetNode = targetTab && splitter?.getSplitNodeFromTab?.(targetTab);
        const viewData = splitter?._data?.[splitter?.currentView];
        if (!dragNode || !targetNode || dragNode === targetNode || !viewData?.layoutTree) {
          return;
        }
        cleanupSiblingSlide(targetContainer);
        const fromRect = targetContainer.getBoundingClientRect();
        swapSplitNodes(splitter, dragNode, targetNode);
        splitter.applyGridLayout(viewData.layoutTree);
        swapHistory.push([dragNode, targetNode]);
        const toRect = targetContainer.getBoundingClientRect();
        nextSwapAllowedAt = now + 240;
        refreshOtherPanes();
        animateSiblingShift(targetContainer, fromRect, toRect);
      } catch (err) {
        noteError("split panes: live swap", err);
      }
    };

    const checkLiveSwap = (clientX, clientY) => {
      for (const entry of otherPanes) {
        const r = entry.rect;
        const ix = Math.min(SWAP_INSET, r.width * 0.15);
        const iy = Math.min(SWAP_INSET, r.height * 0.15);
        if (clientX >= r.left + ix && clientX <= r.right - ix && clientY >= r.top + iy && clientY <= r.bottom - iy) {
          performLiveSwap(entry.container);
          return;
        }
      }
    };

    const applyTransform = () => {
      if (!card) {
        return;
      }
      const dx = lastClientX - startX;
      const dy = lastClientY - startY;
      card.style.transform = `translate3d(${dx.toFixed(2)}px, ${dy.toFixed(2)}px, 0) rotate(${angle.toFixed(2)}deg) scale(${scale.toFixed(4)})`;
    };

    const tick = (now) => {
      rafId = 0;
      if (!active) {
        return;
      }
      const dt = Math.min(Math.max((now - lastTime) / 1000, 0.001), 0.05);
      lastTime = now;

      const instVx = frameDx / dt;
      frameDx = 0;
      smoothVx += (instVx - smoothVx) * (1 - Math.exp(-22 * dt));

      const targetAngle = Math.max(-MAX_TILT, Math.min(MAX_TILT, smoothVx * TILT_GAIN));
      const accel = (targetAngle - angle) * SPRING_K - angVel * SPRING_C;
      angVel += accel * dt;
      angle += angVel * dt;

      scale += (TARGET_SCALE - scale) * (1 - Math.exp(-18 * dt));
      applyTransform();
      rafId = requestAnimationFrame(tick);
    };

    const begin = () => {
      active = true;
      startRect = container.getBoundingClientRect();
      const gripRect = grip.getBoundingClientRect();
      pivotX = Math.max(8, gripRect.left + gripRect.width / 2 - startRect.left);
      pivotY = Math.max(8, gripRect.top + gripRect.height / 2 - startRect.top);
      refreshOtherPanes();

      // Disable Zen's 90ms inset transition during drag so swaps snap layout
      // cleanly in one frame without intermediate browser width changes.
      gBrowser.tabpanels?.classList.add("zen-split-view-no-transition");

      // Full-window transparent chrome shield prevents OOP <browser> frames
      // from swallowing pointer events without using setPointerCapture or
      // rotating/scaling any live remote <browser> surface.
      shield = document.createElementNS(XHTML_NS, "div");
      shield.className = "zia-drag-shield";

      card = document.createElementNS(XHTML_NS, "div");
      card.className = "zia-drag-card";
      card.style.left = `${startRect.left.toFixed(1)}px`;
      card.style.top = `${startRect.top.toFixed(1)}px`;
      card.style.width = `${startRect.width.toFixed(1)}px`;
      card.style.height = `${startRect.height.toFixed(1)}px`;
      card.style.transformOrigin = `${pivotX.toFixed(1)}px ${pivotY.toFixed(1)}px`;
      card.style.backgroundColor = barBg;

      if (bar) {
        const barClone = bar.cloneNode(true);
        barClone.style.setProperty("--zia-pane-bg", barBg);
        barClone.setAttribute("active", "true");
        barClone.removeAttribute("window-buttons");
        card.appendChild(barClone);
      }
      card.appendChild(shotCanvas);

      root.appendChild(shield);
      root.appendChild(card);
      container.setAttribute("zia-pane-drag-placeholder", "true");
      root.setAttribute("zia-split-dragging", "true");

      lastTime = performance.now();
      applyTransform();
      rafId = requestAnimationFrame(tick);
    };

    const finish = (cancelled) => {
      window.removeEventListener("pointermove", onMove, true);
      window.removeEventListener("pointerup", onUp, true);
      window.removeEventListener("pointercancel", onCancel, true);
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("blur", onBlur, false);
      shotCanvas.__ziaPending = false;
      if (rafId) {
        cancelAnimationFrame(rafId);
        rafId = 0;
      }
      shield?.remove();
      shield = null;

      if (!active) {
        return;
      }
      active = false;

      if (cancelled && swapHistory.length) {
        cleanupAllSiblingSlides();
        try {
          const splitter = window.gZenViewSplitter;
          const viewData = splitter?._data?.[splitter?.currentView];
          if (splitter && viewData?.layoutTree) {
            for (let i = swapHistory.length - 1; i >= 0; i--) {
              const [n1, n2] = swapHistory[i];
              swapSplitNodes(splitter, n1, n2);
            }
            splitter.applyGridLayout(viewData.layoutTree);
          }
        } catch (err) {
          noteError("split panes: cancel revert", err);
        }
      } else if (swapHistory.length) {
        try {
          const dragTab = gBrowser.getTabForBrowser(paneBrowser(container));
          if (dragTab && gBrowser.selectedTab !== dragTab) {
            gBrowser.selectedTab = dragTab;
          }
        } catch (err) {
          noteError("split panes: select after swap", err);
        }
      }

      const destRect = container.getBoundingClientRect();
      const sx = startRect.width > 0 ? destRect.width / startRect.width : 1;
      const sy = startRect.height > 0 ? destRect.height / startRect.height : 1;
      const endTx = destRect.left - startRect.left - pivotX * (1 - sx);
      const endTy = destRect.top - startRect.top - pivotY * (1 - sy);

      const activeCard = card;
      card = null;

      if (!activeCard) {
        cleanupAllSiblingSlides();
        gBrowser.tabpanels?.classList.remove("zen-split-view-no-transition");
        container.removeAttribute("zia-pane-drag-placeholder");
        root.removeAttribute("zia-split-dragging");
        schedulePanes();
        return;
      }

      activeCard.getBoundingClientRect();
      activeCard.classList.add("zia-drag-card-settling");
      activeCard.style.transform = `translate3d(${endTx.toFixed(2)}px, ${endTy.toFixed(2)}px, 0) rotate(0deg) scale(${sx.toFixed(4)}, ${sy.toFixed(4)})`;

      let cleaned = false;
      const cleanup = () => {
        if (cleaned) {
          return;
        }
        cleaned = true;
        cleanupAllSiblingSlides();
        gBrowser.tabpanels?.classList.remove("zen-split-view-no-transition");
        container.removeAttribute("zia-pane-drag-placeholder");
        activeCard.remove();
        root.removeAttribute("zia-split-dragging");
        schedulePanes();
      };

      const onEnd = (ev) => {
        if (ev.target === activeCard && ev.propertyName === "transform") {
          activeCard.removeEventListener("transitionend", onEnd);
          cleanup();
        }
      };
      activeCard.addEventListener("transitionend", onEnd);
      setTimeout(() => {
        activeCard.removeEventListener("transitionend", onEnd);
        cleanup();
      }, 300);
    };

    const onMove = (ev) => {
      if (ev.pointerId !== pointerId) {
        return;
      }
      const stepDx = ev.clientX - lastClientX;
      lastClientX = ev.clientX;
      lastClientY = ev.clientY;
      if (!active) {
        if (Math.hypot(ev.clientX - startX, ev.clientY - startY) < 4) {
          return;
        }
        begin();
      }
      frameDx += stepDx;
      checkLiveSwap(ev.clientX, ev.clientY);
    };

    const onUp = (ev) => {
      if (ev.pointerId !== pointerId) {
        return;
      }
      finish(false);
    };

    const onCancel = (ev) => {
      if (ev.pointerId !== pointerId) {
        return;
      }
      finish(true);
    };

    const onKeyDown = (ev) => {
      if (ev.key === "Escape") {
        ev.preventDefault();
        finish(true);
      }
    };

    const onBlur = (ev) => {
      if (ev.target === window) {
        finish(true);
      }
    };

    window.addEventListener("pointermove", onMove, true);
    window.addEventListener("pointerup", onUp, true);
    window.addEventListener("pointercancel", onCancel, true);
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("blur", onBlur, false);
  }

  function createPaneBar(container) {
    const bar = document.createElementNS(XHTML_NS, "div");
    bar.className = "zia-pane-bar";
    const tabOf = () => gBrowser.getTabForBrowser(paneBrowser(container));
    const selectPane = () => {
      const tab = tabOf();
      if (tab && gBrowser.selectedTab !== tab) {
        gBrowser.selectedTab = tab;
      }
    };

    bar.addEventListener("mousedown", selectPane);

    // Dia's 6-dot drag grip: shrinks the live pane around the top-left grip,
    // swings with horizontal pendulum physics, and FLIP-swaps panes on drop.
    const grip = paneButton("grip", "Drag to rearrange split pane", () => {}, gripSvg);
    grip.addEventListener("dragstart", (event) => event.preventDefault());
    grip.addEventListener("pointerdown", (event) => {
      event.stopPropagation();
      selectPane();
      startPaneDrag(container, grip, event);
    });
    bar.appendChild(grip);

    bar.appendChild(paneButton("back", "Back", () => paneBrowser(container)?.goBack()));
    bar.appendChild(paneButton("forward", "Forward", () => paneBrowser(container)?.goForward()));
    bar.appendChild(
      paneButton("reload", "Reload", () => {
        const browser = paneBrowser(container);
        const tab = tabOf();
        if (tab?.hasAttribute("busy")) {
          browser?.stop();
        } else {
          browser?.reload();
        }
      })
    );

    const address = document.createElementNS(XHTML_NS, "div");
    address.className = "zia-pane-address";
    const host = document.createElementNS(XHTML_NS, "span");
    host.className = "zia-pane-host";
    const rest = document.createElementNS(XHTML_NS, "span");
    rest.className = "zia-pane-rest";
    const addressActions = document.createElementNS(XHTML_NS, "div");
    addressActions.className = "zia-pane-address-actions";
    addressActions.addEventListener("mousedown", (event) => event.stopPropagation());
    addressActions.addEventListener("click", (event) => event.stopPropagation());
    addressActions.appendChild(
      paneButton(
        "copy-link",
        "Copy link",
        (event, button) => {
          try {
            copyLink(tabOf());
            showCopied(button);
          } catch (err) {
            console.error("[Zia] Copy link failed:", err);
          }
        },
        COPY_ICON
      )
    );
    addressActions.appendChild(
      paneButton("site-settings", "Site settings and extensions", (event, button) => {
        selectPane();
        try {
          const panel = document.getElementById("zen-unified-site-data-panel");
          if (panel) {
            if (panel.state === "open") {
              panel.hidePopup();
              return;
            }
            if (window.gUnifiedExtensions?.togglePanel) {
              window.gUnifiedExtensions.togglePanel(event, null, panel, "unified-extensions-view", button);
              return;
            }
          }
        } catch (err) {
          noteError("split panes: site-settings", err);
        }
        placeOpenedAddressBar();
        requestAnimationFrame(() =>
          document
            .getElementById("zen-site-data-icon-button")
            ?.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, button: 0, view: window }))
        );
      })
    );
    address.append(host, rest, addressActions);
    address.addEventListener("click", () => {
      selectPane();
      requestAnimationFrame(() => {
        placeOpenedAddressBar();
        document.getElementById("Browser:OpenLocation").doCommand();
      });
    });
    bar.appendChild(address);

    const extensions = document.createElementNS(XHTML_NS, "div");
    extensions.className = "zia-pane-extensions";
    bar.appendChild(extensions);

    const sep = document.createElementNS(XHTML_NS, "span");
    sep.className = "zia-pane-actions-sep";
    bar.appendChild(sep);

    // Dia's minus (—) button: separates this pane out of split view into its
    // own standalone tab without closing it.
    bar.appendChild(
      paneButton(
        "unsplit",
        "Separate from split view",
        () => {
          const tab = tabOf();
          if (!tab) {
            return;
          }
          try {
            if (typeof window.gZenViewSplitter?.removeTabFromGroup === "function") {
              window.gZenViewSplitter.removeTabFromGroup(tab, undefined, { forUnsplit: true });
            } else {
              selectPane();
              window.gZenViewSplitter?.unsplitCurrentView?.();
            }
          } catch (err) {
            noteError("split panes: unsplit", err);
          }
        },
        unsplitSvg
      )
    );

    bar.appendChild(
      // Closes the pane's tab, as Dia's does
      paneButton("close", "Close", () => {
        const tab = tabOf();
        if (tab && !tab.closing) {
          gBrowser.removeTab(tab);
        }
      })
    );

    const stack = container.querySelector(".browserStack");
    const holder = stack?.parentNode || container.querySelector(".browserContainer") || container;
    holder.insertBefore(bar, holder.firstChild);
    return bar;
  }

  const paneLoads = new WeakMap();

  function setPaneProgress(container, value) {
    const address = container.querySelector(".zia-pane-address");
    if (!address) {
      return;
    }
    const state = paneLoads.get(container) || { progress: 0, timer: null };
    state.progress = Math.max(state.progress, Math.min(1, value));
    paneLoads.set(container, state);
    address.style.setProperty("--zia-load-progress", state.progress.toFixed(3));
  }

  function startPaneLoad(container) {
    const address = container.querySelector(".zia-pane-address");
    if (!address) {
      return;
    }
    const old = paneLoads.get(container);
    clearInterval(old?.timer);
    const state = { progress: 0, timer: null };
    paneLoads.set(container, state);
    address.style.setProperty("--zia-load-progress", "0");
    address.setAttribute("zia-loading", "true");
    state.startedAt = Date.now();
    setPaneProgress(container, 0.12);

    state.timer = setInterval(() => {
      if (state.progress < 0.85) {
        setPaneProgress(container, state.progress + (0.85 - state.progress) * 0.08);
      }
    }, 120);
  }

  function finishPaneLoad(container) {
    const address = container.querySelector(".zia-pane-address");
    const state = paneLoads.get(container);
    clearInterval(state?.timer);
    if (!address || !address.hasAttribute("zia-loading")) {
      return;
    }

    const shownFor = Date.now() - (state?.startedAt || 0);
    const stillThisLoad = () => paneLoads.get(container) === state;
    setTimeout(() => stillThisLoad() && setPaneProgress(container, 1), Math.max(0, 450 - shownFor));
    setTimeout(() => {
      if (!stillThisLoad()) {
        return;
      }
      address.removeAttribute("zia-loading");
      setTimeout(() => {
        if (!address.hasAttribute("zia-loading")) {
          address.style.setProperty("--zia-load-progress", "0");
          paneLoads.delete(container);
        }
      }, 320);
    }, 250 + Math.max(0, 450 - shownFor));
  }

  function updatePaneBar(container) {
    const bar = container.querySelector(".zia-pane-bar");
    const browser = paneBrowser(container);
    if (!bar || !browser) {
      return;
    }
    const tab = gBrowser.getTabForBrowser(browser);

    let host = "";
    let isHomePage = false;
    let isBlankNewTab = false;
    try {
      const uri = browser.currentURI;
      isBlankNewTab =
        uri.spec === "about:blank" ||
        uri.spec === "about:newtab" ||
        uri.spec === "about:home" ||
        uri.spec === "chrome://browser/content/blanktab.html";
      if (!isMultiviewURI(uri) && !isBlankNewTab) {
        host = /^https?$/.test(uri.scheme) ? uri.displayHost.replace(/^www\./, "") : uri.spec;
      }
      isHomePage = (uri.filePath === "/" || uri.filePath === "") && !uri.query && !uri.ref;
    } catch (err) {
      // (no address yet, or one without a host or path)
    }
    const title = (browser.contentTitle || tab?.label || "").trim();
    bar.querySelector(".zia-pane-host").textContent = isBlankNewTab ? "" : host || title;
    bar.querySelector(".zia-pane-rest").textContent =
      !isBlankNewTab && host && title && title !== host && !isHomePage ? ` / ${title}` : "";

    bar.querySelector(".zia-pane-back").disabled = !browser.canGoBack;
    bar.querySelector(".zia-pane-forward").disabled = !browser.canGoForward;
    const busy = !!tab?.hasAttribute("busy");
    const reload = bar.querySelector(".zia-pane-reload");
    reload.querySelector("img").setAttribute("src", `${ICONS}${busy ? "stop" : "reload"}.svg`);
    reload.setAttribute("title", busy ? "Stop" : "Reload");
  }

  async function colorPaneBar(container) {
    const bar = container.querySelector(".zia-pane-bar");
    const browser = paneBrowser(container);
    if (!bar || !browser) {
      return;
    }
    let reading = null;
    try {
      reading = await sampleTopColor(browser);
    } catch (err) {
      noteError("split panes: colorPaneBar", err);
    }
    if (!reading?.rgb) {
      return;
    }
    bar.style.setProperty("--zia-pane-bg", cssColor(reading.rgb));
    bar.toggleAttribute("light", wantsDarkInk(reading.rgb));
  }

  function colorPaneSoon(container, delay = 60) {
    if (!container || paneColorTimers.get(container)) {
      return;
    }
    paneColorTimers.set(
      container,
      setTimeout(() => {
        paneColorTimers.delete(container);
        colorPaneBar(container);
      }, delay)
    );
  }

  let paneFrame = null;

  function refreshPanes() {
    paneFrame = null;
    const containers = splitContainers();
    setFlag("zia-split", containers.length > 1);

    for (const bar of gBrowser.tabpanels.querySelectorAll(".zia-pane-bar")) {
      const container = bar.closest(".browserSidebarContainer");
      if (!containers.includes(container)) {
        bar.remove();
      }
    }
    if (containers.length < 2) {
      restorePaneExtensions();
      return;
    }

    let leftmost = null;
    for (const container of containers) {
      if (!container.querySelector(".zia-pane-bar")) {
        createPaneBar(container);
        colorPaneSoon(container, 0);
      }
      const rect = container.getBoundingClientRect();
      if (!leftmost || rect.left < leftmost.rect.left - 1 || (Math.abs(rect.left - leftmost.rect.left) <= 1 && rect.top < leftmost.rect.top)) {
        leftmost = { container, rect };
      }
      updatePaneBar(container);
    }
    const focused = containers.find((c) => c.classList.contains("deck-selected")) || containers[0];
    for (const container of containers) {
      const bar = container.querySelector(".zia-pane-bar");
      bar?.toggleAttribute("first", container === leftmost?.container);
      bar?.toggleAttribute("active", container === focused);
    }
    placeWindowButtons(containers);
    placeOpenedAddressBar(containers);
    placePaneExtensions(containers);
  }

  const PANE_EXTENSION_ITEMS = "#nav-bar-customization-target > .unified-extensions-item";
  let movedExtensions = [];
  const extensionHomes = new Map();

  function placePaneExtensions(containers) {
    const focused = containers.find((c) => c.classList.contains("deck-selected")) || containers[0];
    const slot = focused?.querySelector(".zia-pane-extensions");
    if (!slot) {
      return;
    }

    for (const node of document.querySelectorAll(PANE_EXTENSION_ITEMS)) {
      if (!extensionHomes.has(node)) {
        extensionHomes.set(node, { parent: node.parentNode, next: node.nextSibling });
        movedExtensions.push(node);
      }
    }
    for (const node of movedExtensions) {
      if (node.parentNode !== slot) {
        slot.appendChild(node);
      }
    }
  }

  function restorePaneExtensions() {
    for (const node of [...movedExtensions].reverse()) {
      const home = extensionHomes.get(node);
      if (!home?.parent?.isConnected) {
        continue;
      }
      const next = home.next?.parentNode === home.parent ? home.next : null;
      home.parent.insertBefore(node, next);
    }
    movedExtensions = [];
    extensionHomes.clear();
  }

  function placeOpenedAddressBar(containers = splitContainers()) {
    const focused = containers.find((c) => c.classList.contains("deck-selected")) || containers[0];
    const bar = focused?.querySelector(".zia-pane-bar");
    if (!bar) {
      return;
    }
    const rect = bar.getBoundingClientRect();
    root.style.setProperty("--zia-pane-url-left", `${Math.round(rect.left + 6)}px`);
    root.style.setProperty("--zia-pane-url-top", `${Math.round(rect.top + 4)}px`);
    root.style.setProperty("--zia-pane-url-width", `${Math.round(rect.width - 12)}px`);
    root.style.setProperty("--zia-pane-url-bottom", `${Math.round(window.innerHeight - rect.bottom + 4)}px`);
  }

  // The window's buttons (minimise, maximise, close) at the end of the top-right pane's
  // toolbar: they're in the main toolbar, which a split hides (#524). Room is kept for them
  // there, and they're drawn over it.
  function placeWindowButtons(containers) {
    let corner = null;
    for (const container of containers) {
      const bar = container.querySelector(".zia-pane-bar");
      bar?.removeAttribute("window-buttons");
      const rect = bar?.getBoundingClientRect();
      if (rect && (!corner || rect.top < corner.rect.top - 1 || (Math.abs(rect.top - corner.rect.top) <= 1 && rect.right > corner.rect.right))) {
        corner = { bar, rect };
      }
    }
    const box = document.querySelector("#nav-bar .titlebar-buttonbox-container");
    const width = box?.getBoundingClientRect().width || 0;
    if (!corner || !width) {
      return;
    }
    corner.bar.setAttribute("window-buttons", "true");
    root.style.setProperty("--zia-split-buttons-top", `${Math.round(corner.rect.top)}px`);
    root.style.setProperty("--zia-split-buttons-right", `${Math.round(window.innerWidth - corner.rect.right)}px`);
    root.style.setProperty("--zia-split-buttons-width", `${Math.ceil(width)}px`);
  }

  function schedulePanes() {
    if (!paneFrame) {
      paneFrame = requestAnimationFrame(refreshPanes);
    }
  }

  function watchSplitPanes() {
    const panels = gBrowser.tabpanels;
    if (!panels) {
      return;
    }
    new MutationObserver(schedulePanes).observe(panels, {
      attributes: true,
      subtree: true,
      attributeFilter: ["zen-split-view", "zen-split"],
    });
    gBrowser.tabContainer.addEventListener("TabSelect", schedulePanes);
    window.addEventListener("beforecustomization", restorePaneExtensions);
    window.addEventListener("aftercustomization", schedulePanes);
    gBrowser.tabContainer.addEventListener("TabAttrModified", (event) => {
      const container = paneOfBrowser(event.target.linkedBrowser);
      if (container) {
        updatePaneBar(container);
      }
    });
    window.addEventListener("resize", schedulePanes);

    const { STATE_START, STATE_STOP, STATE_IS_WINDOW } = Ci.nsIWebProgressListener;
    gBrowser.addTabsProgressListener({
      onProgressChange(browser, webProgress, request, curSelf, maxSelf, curTotal, maxTotal) {
        const container = paneOfBrowser(browser);
        if (container && maxTotal > 0) {
          setPaneProgress(container, 0.12 + (curTotal / maxTotal) * 0.8);
        }
      },
      onLocationChange(browser, webProgress) {
        const container = webProgress.isTopLevel && paneOfBrowser(browser);
        if (container) {
          updatePaneBar(container);
          colorPaneSoon(container, 150);
        }
      },
      onStateChange(browser, webProgress, request, stateFlags) {
        const container = webProgress.isTopLevel && paneOfBrowser(browser);
        if (!container) {
          return;
        }
        updatePaneBar(container);
        if (stateFlags & STATE_START && stateFlags & STATE_IS_WINDOW) {
          startPaneLoad(container);
        }
        if (stateFlags & STATE_STOP && stateFlags & STATE_IS_WINDOW) {
          finishPaneLoad(container);
          colorPaneSoon(container, 50);
          colorPaneSoon(container, 800);
        }
      },
    });

    const onScroll = window.ziaOnPageScroll;
    window.ziaOnPageScroll = (browser, position) => {
      onScroll?.(browser, position);
      const container = paneOfBrowser(browser);
      if (container) {
        colorPaneSoon(container);
      }
    };
    const onPainted = window.ziaOnPagePainted;
    window.ziaOnPagePainted = (browser) => {
      onPainted?.(browser);
      const container = paneOfBrowser(browser);
      if (container) {
        colorPaneSoon(container, 0);
      }
    };

    schedulePanes();
  }

