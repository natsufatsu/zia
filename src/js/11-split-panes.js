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
    if (!panels) {
      return [];
    }
    const isZenSplit = panels.getAttribute("zen-split-view") === "true";
    const isEssPeek = panels.getAttribute("data-zia-ess-peek") === "true";
    if (isZenSplit) {
      const list = [...panels.querySelectorAll(":scope > .browserSidebarContainer[zen-split='true']")].filter(
        (container) => !container.classList.contains("zen-glance-overlay")
      );
      if (isEssPeek) {
        const peek = panels.querySelector(":scope > .browserSidebarContainer[data-zia-ess-peek-pane='true']");
        if (peek && !list.includes(peek)) {
          list.push(peek);
        }
      }
      return list;
    }
    if (isEssPeek) {
      const peek = panels.querySelector(":scope > .browserSidebarContainer[data-zia-ess-peek-pane='true']");
      const main =
        gBrowser.selectedTab?.linkedBrowser?.closest?.(".browserSidebarContainer") ||
        panels.querySelector(":scope > .browserSidebarContainer.deck-selected:not([data-zia-ess-peek-pane='true'])");
      if (main && peek && main !== peek && !main.classList.contains("zen-glance-overlay")) {
        return [main, peek];
      }
    }
    return [];
  }

  function focusedSplitContainer(containers) {
    if (!containers.length) {
      return null;
    }
    const panels = gBrowser.tabpanels;
    if (panels?.getAttribute("data-zia-ess-peek") === "true") {
      if (typeof isEssentialPeekFocused === "function" && isEssentialPeekFocused()) {
        const peek = containers.find((c) => c.hasAttribute("data-zia-ess-peek-pane"));
        if (peek) {
          return peek;
        }
      }
      const nonPeek = containers.find((c) => c.classList.contains("deck-selected") && !c.hasAttribute("data-zia-ess-peek-pane"));
      if (nonPeek) {
        return nonPeek;
      }
    }
    return containers.find((c) => c.classList.contains("deck-selected")) || containers[0];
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

  const DRAG_CARD_SHADOW_PAD = 44;

  function useBakedSplitDragCard() {
    try {
      return Services.prefs.getStringPref("zia.perf.split-drag-mode", "live") === "baked";
    } catch {
      return false;
    }
  }

  function limitSplitDrag60Hz() {
    try {
      return Services.prefs.getBoolPref("zia.perf.split-drag-60hz", false);
    } catch {
      return false;
    }
  }

  function useOpaqueSplitDragBackdrop() {
    try {
      return Services.prefs.getBoolPref("zia.perf.split-drag-opaque", false);
    } catch {
      return false;
    }
  }

  // Smooth workspace-color-matched opaque backdrop for split-pane drags.
  // Fades an opaque workspace-gradient layer 0 -> 1 over 150ms above desktop
  // vibrancy and behind chrome/panes, then disables window vibrancy underneath
  // once solid (zero pop), and restores vibrancy + fades 1 -> 0 over 180ms on drop.
  const opaqueDragBackdrop = {
    el: null,
    active: false,
    solidTimer: 0,
    cleanupTimer: 0,
    onFadeInEnd: null,
    onFadeOutEnd: null,
    copiedVars: [],
  };

  function computeOpaqueDragBackdropStyle() {
    const bgLayer = document.getElementById("zen-browser-background");
    const wsMgr = window.gZenWorkspaces;
    const ws = wsMgr?.getActiveWorkspace?.() || wsMgr?.getWorkspaceFromId?.(wsMgr?.activeWorkspace) || null;
    const picker = window.gZenThemePicker;
    const info = ws ? picker?.getGradientForWorkspace?.(ws, { getGradient: true }) || null : null;

    const systemLight = window.matchMedia("(prefers-color-scheme: light)").matches;
    let wsLight = systemLight;
    if (info) {
      wsLight = info.isExplicitMode ? !info.isDarkMode : !picker?.isDarkMode;
    } else if (root.hasAttribute("zen-should-be-dark-mode")) {
      wsLight = root.getAttribute("zen-should-be-dark-mode") === "false";
    } else if (root.hasAttribute("zia-light")) {
      wsLight = root.getAttribute("zia-light") === "true";
    } else if (root.getAttribute("lwt-toolbar") === "light") {
      wsLight = true;
    }

    const base = wsLight ? "rgb(238, 238, 242)" : "rgb(24, 24, 26)";
    const isVisibleColor = (c) => !!c && c !== "transparent" && c !== "rgba(0, 0, 0, 0)";

    // Prefer Gecko's already-resolved computed backgroundImage / backgroundColor from
    // #zen-browser-background::after (and ::before / element) so there are zero
    // unresolved --zen-gradient-base-* custom properties that silently fail to grey.
    let grad = "none";
    let tintColor = "transparent";
    let tintOpacity = "1";
    if (bgLayer) {
      const candidates = [
        getComputedStyle(bgLayer, "::after"),
        getComputedStyle(bgLayer, "::before"),
        getComputedStyle(bgLayer),
      ];
      for (const cs of candidates) {
        if (!cs) {
          continue;
        }
        const op = parseFloat(cs.opacity);
        if (!Number.isNaN(op) && op <= 0.01) {
          continue;
        }
        const img = cs.backgroundImage?.trim() || "";
        const col = cs.backgroundColor?.trim() || "";
        if (img && img !== "none") {
          grad = img;
          tintOpacity = Number.isNaN(op) ? "1" : String(op);
          if (isVisibleColor(col)) {
            tintColor = col;
          }
          break;
        }
        if (isVisibleColor(col)) {
          tintColor = col;
          grad = `linear-gradient(0deg, ${col}, ${col})`;
          tintOpacity = Number.isNaN(op) ? "1" : String(op);
          break;
        }
      }
    }

    // Fallback: synthesize pure literal rgba() gradient directly from workspace theme
    // gradientColors so custom colored spaces never drop to flat grey.
    if (grad === "none" && !isVisibleColor(tintColor) && ws?.theme?.gradientColors?.length) {
      const op = typeof ws.theme.opacity === "number" ? Math.max(0.25, Math.min(1, ws.theme.opacity)) : 0.55;
      const stops = ws.theme.gradientColors
        .map((entry) =>
          Array.isArray(entry?.c) && entry.c.length >= 3
            ? `rgba(${Math.round(entry.c[0])}, ${Math.round(entry.c[1])}, ${Math.round(entry.c[2])}, ${op.toFixed(3)})`
            : null
        )
        .filter(Boolean);
      if (stops.length === 1) {
        tintColor = stops[0];
        grad = `linear-gradient(0deg, ${stops[0]}, ${stops[0]})`;
      } else if (stops.length >= 2) {
        grad = `linear-gradient(135deg, ${stops.join(", ")})`;
      }
    }

    return { base, grad, tintColor, tintOpacity, bgLayer };
  }

  function clearOpaqueDragTimers() {
    const st = opaqueDragBackdrop;
    if (st.solidTimer) {
      clearTimeout(st.solidTimer);
      st.solidTimer = 0;
    }
    if (st.cleanupTimer) {
      clearTimeout(st.cleanupTimer);
      st.cleanupTimer = 0;
    }
    if (st.el && st.onFadeInEnd) {
      st.el.removeEventListener("transitionend", st.onFadeInEnd);
      st.onFadeInEnd = null;
    }
    if (st.el && st.onFadeOutEnd) {
      st.el.removeEventListener("transitionend", st.onFadeOutEnd);
      st.onFadeOutEnd = null;
    }
  }

  function beginOpaqueDragBackdrop() {
    if (!useOpaqueSplitDragBackdrop()) {
      return;
    }
    const st = opaqueDragBackdrop;
    clearOpaqueDragTimers();
    st.active = true;

    const { base, grad, tintColor, tintOpacity, bgLayer } = computeOpaqueDragBackdropStyle();
    let el = st.el && st.el.isConnected ? st.el : document.getElementById("zia-opaque-drag-backdrop");
    if (!el) {
      el = document.createElementNS(XHTML_NS, "div");
      el.id = "zia-opaque-drag-backdrop";
      const tint = document.createElementNS(XHTML_NS, "div");
      tint.className = "zia-opaque-drag-tint";
      el.appendChild(tint);
      if (bgLayer?.parentNode) {
        bgLayer.after(el);
      } else {
        (document.body || root).prepend(el);
      }
    }
    st.el = el;

    el.style.setProperty("--zia-opaque-drag-base", base);
    el.style.setProperty("--zia-opaque-drag-grad", grad);
    el.style.setProperty("--zia-opaque-drag-tint-color", tintColor);
    el.style.setProperty("--zia-opaque-drag-tint-opacity", tintOpacity);
    root.style.setProperty("--zia-opaque-drag-base", base);
    root.style.setProperty("--zia-opaque-drag-grad", grad);

    const alreadyVisible = el.getAttribute("data-visible") === "true";
    el.removeAttribute("data-fading-out");
    if (!alreadyVisible) {
      el.getBoundingClientRect();
      el.setAttribute("data-visible", "true");
    }

    const markSolid = () => {
      if (!st.active) {
        return;
      }
      if (st.solidTimer) {
        clearTimeout(st.solidTimer);
        st.solidTimer = 0;
      }
      if (st.el && st.onFadeInEnd) {
        st.el.removeEventListener("transitionend", st.onFadeInEnd);
        st.onFadeInEnd = null;
      }
      root.setAttribute("zia-opaque-drag-solid", "true");
    };

    if (alreadyVisible && root.hasAttribute("zia-opaque-drag-solid")) {
      return;
    }
    st.onFadeInEnd = (ev) => {
      if (ev.target === el && ev.propertyName === "opacity") {
        markSolid();
      }
    };
    el.addEventListener("transitionend", st.onFadeInEnd);
    st.solidTimer = setTimeout(markSolid, 175);
  }

  function endOpaqueDragBackdrop() {
    const st = opaqueDragBackdrop;
    if (!st.active && !st.el?.isConnected && !root.hasAttribute("zia-opaque-drag-solid")) {
      return;
    }
    st.active = false;
    clearOpaqueDragTimers();
    // Restore macOS vibrancy underneath while the backdrop is still at opacity: 1
    // so there is zero visual pop before the 180ms fade-out reveals frosted glass.
    root.removeAttribute("zia-opaque-drag-solid");

    const el = st.el;
    if (!el?.isConnected) {
      st.el = null;
      root.style.removeProperty("--zia-opaque-drag-base");
      root.style.removeProperty("--zia-opaque-drag-grad");
      return;
    }

    const finishRemove = () => {
      if (st.active) {
        return;
      }
      clearOpaqueDragTimers();
      el.remove();
      if (st.el === el) {
        st.el = null;
      }
      root.style.removeProperty("--zia-opaque-drag-base");
      root.style.removeProperty("--zia-opaque-drag-grad");
    };

    el.setAttribute("data-fading-out", "true");
    el.removeAttribute("data-visible");
    st.onFadeOutEnd = (ev) => {
      if (ev.target === el && ev.propertyName === "opacity") {
        finishRemove();
      }
    };
    el.addEventListener("transitionend", st.onFadeOutEnd);
    st.cleanupTimer = setTimeout(finishRemove, 220);
  }

  async function capturePaneBitmap(browser, fallbackBg, scaleFactor = 1, dprCap = 1) {
    if (!browser) {
      return { bitmap: null, transparent: false };
    }
    const bRect = browser.getBoundingClientRect();
    const pageW = Math.max(1, bRect.width || browser.clientWidth || 1);
    const pageH = Math.max(1, bRect.height || browser.clientHeight || 1);
    const zoom = Math.max(0.1, Number(browser.fullZoom) || 1);
    const cssW = pageW / zoom;
    const cssH = pageH / zoom;
    const dpr = Math.min(window.devicePixelRatio || 1, dprCap) * scaleFactor;
    const scroll = (typeof scrollPositions !== "undefined" && scrollPositions?.get?.(browser)) || { x: 0, y: 0 };
    const transparent = browser.getAttribute("transparent") === "true";
    const backing = transparent ? "transparent" : fallbackBg || "rgb(28, 28, 30)";

    let bitmap = null;
    try {
      const wg = browser.browsingContext?.currentWindowGlobal;
      if (wg?.drawSnapshot) {
        bitmap = await wg.drawSnapshot(new DOMRect(scroll.x, scroll.y, cssW, cssH), dpr * zoom, backing);
      } else if (browser.drawSnapshot) {
        bitmap = await browser.drawSnapshot(scroll.x, scroll.y, cssW, cssH, dpr * zoom, backing);
      }
    } catch {
      // fallback solid backdrop painted by caller
    }
    return { bitmap, transparent };
  }

  // Pre-bake a split drag card (soft drop shadow + rounded corners + header bar +
  // optional bookmarks strip + page snapshot + 1px specular rim) ONCE into a single
  // static PNG <img>. Eliminates WebRender's per-frame rotated 70px box-shadow blur
  // and live DOM glyph/SVG cache thrashing (BlockOnResources), cutting macOS drag
  // GPU power by 63-80% and GPU-process CPU by up to 89% at full 120Hz.
  async function bakeSplitDragCardImage(opts) {
    const paneW = Math.max(1, opts.paneW || 300);
    const paneH = Math.max(1, opts.paneH || 300);
    const radius = Math.max(0, opts.radius ?? 12);
    const scale = opts.scale || 0.66;
    const pad = DRAG_CARD_SHADOW_PAD;
    const renderScale = scale * Math.min(window.devicePixelRatio || 1, 1);
    const totalW = paneW + pad * 2;
    const totalH = paneH + pad * 2;

    const canvas = document.createElementNS(XHTML_NS, "canvas");
    canvas.width = Math.max(1, Math.round(totalW * renderScale));
    canvas.height = Math.max(1, Math.round(totalH * renderScale));
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      return null;
    }

    const traceRoundRect = (x, y, w, h, r) => {
      const rr = Math.min(r, w / 2, h / 2);
      ctx.beginPath();
      if (typeof ctx.roundRect === "function") {
        ctx.roundRect(x, y, w, h, rr);
      } else {
        ctx.moveTo(x + rr, y);
        ctx.arcTo(x + w, y, x + w, y + h, rr);
        ctx.arcTo(x + w, y + h, x, y + h, rr);
        ctx.arcTo(x, y + h, x, y, rr);
        ctx.arcTo(x, y, x + w, y, rr);
        ctx.closePath();
      }
    };

    ctx.scale(renderScale, renderScale);

    // 1. Two-layer soft drop shadow strictly outside the rounded card silhouette
    ctx.save();
    ctx.fillStyle = "rgb(0, 0, 0)";
    ctx.shadowColor = "rgba(0, 0, 0, 0.44)";
    ctx.shadowBlur = 28 * renderScale;
    ctx.shadowOffsetX = 0;
    ctx.shadowOffsetY = 12 * renderScale;
    traceRoundRect(pad, pad, paneW, paneH, radius);
    ctx.fill();
    ctx.shadowColor = "rgba(0, 0, 0, 0.28)";
    ctx.shadowBlur = 10 * renderScale;
    ctx.shadowOffsetY = 5 * renderScale;
    traceRoundRect(pad, pad, paneW, paneH, radius);
    ctx.fill();
    ctx.restore();

    // Punch out the interior so transparent New Tab / Chat panes stay translucent
    ctx.save();
    ctx.globalCompositeOperation = "destination-out";
    ctx.fillStyle = "#000";
    traceRoundRect(pad, pad, paneW, paneH, radius);
    ctx.fill();
    ctx.restore();

    // 2. Clipped card interior
    ctx.save();
    traceRoundRect(pad, pad, paneW, paneH, radius);
    ctx.clip();

    const barBg = opts.barBg || "rgb(28, 28, 30)";
    const isLight = !!opts.isLight;
    const ink = isLight ? "rgba(24, 24, 28, 0.84)" : "rgba(255, 255, 255, 0.86)";
    const mutedInk = isLight ? "rgba(24, 24, 28, 0.48)" : "rgba(255, 255, 255, 0.48)";
    const dividerColor = isLight ? "rgba(0, 0, 0, 0.08)" : "rgba(255, 255, 255, 0.08)";
    const barH = Math.max(0, opts.barH || 0);
    const bmH = Math.max(0, opts.bmH || 0);
    const isOverlayBar = !!opts.isOverlayBar;
    const isBottomBar = !!opts.isBottomBar;

    if (!opts.transparent) {
      ctx.fillStyle = barBg;
      ctx.fillRect(pad, pad, paneW, paneH);
    }

    let bodyY = 0;
    let bodyH = paneH;
    let barY = 0;
    let bmY = 0;
    if (!isOverlayBar) {
      if (isBottomBar) {
        bmY = 0;
        bodyY = bmH;
        bodyH = Math.max(0, paneH - barH - bmH);
        barY = paneH - barH;
      } else {
        barY = 0;
        bmY = barH;
        bodyY = barH + bmH;
        bodyH = Math.max(0, paneH - barH - bmH);
      }
    }

    // Draw captured page bitmap
    if (opts.bitmap && bodyH > 0) {
      const bm = opts.bitmap;
      if (opts.coverFit && bm.width > 0 && bm.height > 0) {
        const srcRatio = bm.width / bm.height;
        const dstRatio = paneW / bodyH;
        let sx = 0;
        let sy = 0;
        let sw = bm.width;
        let sh = bm.height;
        if (srcRatio > dstRatio) {
          sw = bm.height * dstRatio;
          sx = (bm.width - sw) / 2;
        } else {
          sh = bm.width / dstRatio;
          sy = 0;
        }
        ctx.drawImage(bm, sx, sy, sw, sh, pad, pad + bodyY, paneW, bodyH);
      } else {
        ctx.drawImage(bm, pad, pad + bodyY, paneW, bodyH);
      }
    } else if (!opts.bitmap && opts.placeholderTitle && bodyH > 40) {
      ctx.fillStyle = mutedInk;
      ctx.font = '500 14px -apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", system-ui, sans-serif';
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(opts.placeholderTitle.slice(0, 60), pad + paneW / 2, pad + bodyY + bodyH / 2, paneW * 0.78);
      ctx.textAlign = "start";
    }

    // Draw header bar
    if (barH > 0) {
      const bx = pad;
      const by = pad + barY;
      if (!isOverlayBar) {
        ctx.fillStyle = barBg;
        ctx.fillRect(bx, by, paneW, barH);
        ctx.fillStyle = dividerColor;
        if (isBottomBar) {
          ctx.fillRect(bx, by, paneW, 1);
        } else if (bmH === 0) {
          ctx.fillRect(bx, by + barH - 1, paneW, 1);
        }
      }
      const cy = by + barH / 2;
      // 6-dot drag grip on left
      ctx.fillStyle = mutedInk;
      for (let gx = 0; gx < 2; gx++) {
        for (let gy = -1; gy <= 1; gy++) {
          ctx.beginPath();
          ctx.arc(bx + 15 + gx * 4, cy + gy * 3.5, 1.15, 0, Math.PI * 2);
          ctx.fill();
        }
      }
      // Subtle nav chevrons + URL text on regular webpage bars
      if (!isOverlayBar) {
        ctx.strokeStyle = mutedInk;
        ctx.lineWidth = 1.4;
        ctx.lineCap = "round";
        ctx.lineJoin = "round";
        // Back chevron
        ctx.beginPath();
        ctx.moveTo(bx + 42, cy - 4);
        ctx.lineTo(bx + 38, cy);
        ctx.lineTo(bx + 42, cy + 4);
        ctx.stroke();
        // Forward chevron
        ctx.beginPath();
        ctx.moveTo(bx + 62, cy - 4);
        ctx.lineTo(bx + 66, cy);
        ctx.lineTo(bx + 62, cy + 4);
        ctx.stroke();
        // URL label
        const urlText = (opts.urlText || "").trim();
        if (urlText) {
          ctx.fillStyle = ink;
          ctx.font = '400 12.5px -apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", system-ui, sans-serif';
          ctx.textBaseline = "middle";
          ctx.fillText(urlText, bx + 92, cy + 0.5, Math.max(40, paneW - 148));
        }
      }
      // Close glyph on right
      ctx.strokeStyle = mutedInk;
      ctx.lineWidth = 1.4;
      ctx.lineCap = "round";
      const rx = bx + paneW - 20;
      ctx.beginPath();
      ctx.moveTo(rx - 3.5, cy - 3.5);
      ctx.lineTo(rx + 3.5, cy + 3.5);
      ctx.moveTo(rx + 3.5, cy - 3.5);
      ctx.lineTo(rx - 3.5, cy + 3.5);
      ctx.stroke();
    }

    // Draw docked bookmarks strip if present
    if (!isOverlayBar && bmH > 0) {
      const mx = pad;
      const my = pad + bmY;
      ctx.fillStyle = barBg;
      ctx.fillRect(mx, my, paneW, bmH);
      ctx.fillStyle = dividerColor;
      ctx.fillRect(mx, my + bmH - 1, paneW, 1);
      const labels = opts.bmLabels || [];
      if (labels.length) {
        ctx.fillStyle = opts.bmFg || mutedInk;
        ctx.font = '400 11.5px -apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", system-ui, sans-serif';
        ctx.textBaseline = "middle";
        let cursorX = mx + 14;
        const maxX = mx + paneW - 16;
        for (const label of labels) {
          if (cursorX >= maxX - 24) {
            break;
          }
          const text = label.slice(0, 26);
          const tw = Math.min(120, ctx.measureText(text).width);
          ctx.fillText(text, cursorX, my + bmH / 2 + 0.5, tw);
          cursorX += tw + 18;
        }
      }
    }

    ctx.restore();

    // 3. Crisp 1px inner specular rim
    ctx.save();
    ctx.strokeStyle = isLight ? "rgba(0, 0, 0, 0.1)" : "rgba(255, 255, 255, 0.14)";
    ctx.lineWidth = 1;
    traceRoundRect(pad + 0.5, pad + 0.5, paneW - 1, paneH - 1, Math.max(0, radius - 0.5));
    ctx.stroke();
    ctx.restore();

    const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
    if (!blob) {
      return null;
    }
    return { url: URL.createObjectURL(blob), shadowPad: pad };
  }

  async function paintPaneSnapshot(browser, canvas, fallbackBg) {
    if (!browser || !canvas) {
      return;
    }
    const { bitmap } = await capturePaneBitmap(browser, fallbackBg, 1, 1.5);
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

  const unsplitRowCleanups = new WeakMap();

  function cleanupUnsplitRow(el) {
    const clean = unsplitRowCleanups.get(el);
    if (clean) {
      clean();
      unsplitRowCleanups.delete(el);
    }
    el.removeAttribute("zia-unsplit-snap");
    el.removeAttribute("zia-unsplit-sliding");
    el.style.removeProperty("transform");
    el.style.removeProperty("opacity");
  }

  function visibleSidebarRowsIn(ws) {
    const scope = ws || document.getElementById("tabbrowser-tabs");
    if (!scope) {
      return [];
    }
    const vpTop = -240;
    const vpBottom = (window.innerHeight || 1000) + 240;
    const out = [];
    const seen = new Set();
    const walkContainer = (parent) => {
      if (!parent) {
        return;
      }
      for (const child of parent.children) {
        if (!child.isConnected) {
          continue;
        }
        const tag = child.localName;
        if (
          tag === "tab" &&
          !child.hasAttribute("zen-essential") &&
          !child.hasAttribute("zen-empty-tab") &&
          !child.hasAttribute("zia-split-of") &&
          !child.hasAttribute("zia-drag-companion")
        ) {
          if (!seen.has(child)) {
            seen.add(child);
            const r =
              typeof window.windowUtils?.getBoundsWithoutFlushing === "function"
                ? window.windowUtils.getBoundsWithoutFlushing(child)
                : child.getBoundingClientRect();
            if (r.height >= 4 && r.bottom >= vpTop && r.top <= vpBottom) {
              out.push(child);
            }
          }
        } else if (tag === "tab-group" && child.hasAttribute("split-view-group")) {
          if (!seen.has(child)) {
            seen.add(child);
            const r =
              typeof window.windowUtils?.getBoundsWithoutFlushing === "function"
                ? window.windowUtils.getBoundsWithoutFlushing(child)
                : child.getBoundingClientRect();
            if (r.height >= 4 && r.bottom >= vpTop && r.top <= vpBottom) {
              out.push(child);
            }
          }
        } else if (tag === "zen-folder" || (tag === "tab-group" && !child.hasAttribute("split-view-group"))) {
          const collapsed = child.collapsed === true || child.hasAttribute("collapsed");
          if (collapsed) {
            if (!seen.has(child)) {
              seen.add(child);
              const r =
                typeof window.windowUtils?.getBoundsWithoutFlushing === "function"
                  ? window.windowUtils.getBoundsWithoutFlushing(child)
                  : child.getBoundingClientRect();
              if (r.height >= 4 && r.bottom >= vpTop && r.top <= vpBottom) {
                out.push(child);
              }
            }
          } else {
            const header = child.querySelector(":scope > .tab-group-label-container");
            if (header && !seen.has(header)) {
              seen.add(header);
              const r =
                typeof window.windowUtils?.getBoundsWithoutFlushing === "function"
                  ? window.windowUtils.getBoundsWithoutFlushing(header)
                  : header.getBoundingClientRect();
              if (r.height >= 4 && r.bottom >= vpTop && r.top <= vpBottom) {
                out.push(header);
              }
            }
            walkContainer(child.querySelector(":scope > .tab-group-container"));
          }
        } else if (
          child.classList?.contains("pinned-tabs-container-separator") ||
          child.id === "tabs-newtab-button" ||
          child.id === "vertical-tabs-newtab-button"
        ) {
          if (!seen.has(child)) {
            seen.add(child);
            const r =
              typeof window.windowUtils?.getBoundsWithoutFlushing === "function"
                ? window.windowUtils.getBoundsWithoutFlushing(child)
                : child.getBoundingClientRect();
            if (r.height >= 1 && r.bottom >= vpTop && r.top <= vpBottom) {
              out.push(child);
            }
          }
        } else if (
          child.classList?.contains("zen-workspace-pinned-tabs-section") ||
          child.classList?.contains("zen-workspace-normal-tabs-section") ||
          child.classList?.contains("zen-workspace-tabs-section") ||
          tag === "arrowscrollbox"
        ) {
          walkContainer(child);
        }
      }
    };
    walkContainer(scope);
    return out;
  }

  function flipSidebarRowNodes(fromMap, extraFadeNodes = []) {
    const fadeSet = new Set(extraFadeNodes);
    const moved = [];
    for (const [el, fromTop] of fromMap) {
      if (!el?.isConnected) {
        continue;
      }
      cleanupUnsplitRow(el);
      const toRect = el.getBoundingClientRect();
      if (toRect.height < 1) {
        continue;
      }
      const dy = fromTop - toRect.top;
      const shouldFade = fadeSet.has(el);
      if (Math.abs(dy) < 0.5 && !shouldFade) {
        continue;
      }
      el.setAttribute("zia-unsplit-snap", "true");
      if (Math.abs(dy) >= 0.5) {
        el.style.setProperty("transform", `translate3d(0px, ${dy.toFixed(2)}px, 0px)`, "important");
      }
      if (shouldFade) {
        el.style.setProperty("opacity", "0.35", "important");
      }
      moved.push({ el, dy, shouldFade });
    }
    if (!moved.length) {
      return;
    }
    // Single batch style flush, then transition all moved rows smoothly to rest
    moved[0].el.getBoundingClientRect();
    for (const { el, shouldFade } of moved) {
      el.removeAttribute("zia-unsplit-snap");
      el.setAttribute("zia-unsplit-sliding", "true");
      el.style.setProperty("transform", "translate3d(0px, 0px, 0px)", "important");
      if (shouldFade) {
        el.style.setProperty("opacity", "1", "important");
      }
      const onEnd = (ev) => {
        if (ev.target === el && ev.propertyName === "transform") {
          cleanupUnsplitRow(el);
        }
      };
      el.addEventListener("transitionend", onEnd);
      const timer = setTimeout(() => cleanupUnsplitRow(el), 270);
      unsplitRowCleanups.set(el, () => {
        clearTimeout(timer);
        el.removeEventListener("transitionend", onEnd);
      });
    }
  }

  let inAnimatedUnsplit = false;

  function animateSidebarUnsplit(tab, unsplitFn) {
    if (inAnimatedUnsplit) {
      unsplitFn();
      return;
    }
    inAnimatedUnsplit = true;
    try {
      const ws =
        window.gZenWorkspaces?.activeWorkspaceElement ||
        document.querySelector("zen-workspace[active]") ||
        document.getElementById("tabbrowser-tabs");
      const splitGroup = tab?.group?.hasAttribute?.("split-view-group") ? tab.group : null;
      const groupTabs = splitGroup ? [...splitGroup.tabs].filter((t) => t.isConnected) : [];
      const groupTop = splitGroup ? splitGroup.getBoundingClientRect().top : null;
      const visibleBefore = visibleSidebarRowsIn(ws);
      const fromMap = new Map();
      for (const el of visibleBefore) {
        if (el !== splitGroup) {
          fromMap.set(el, el.getBoundingClientRect().top);
        }
      }
      if (groupTop != null) {
        for (const gt of groupTabs) {
          fromMap.set(gt, groupTop);
        }
      }

      unsplitFn();

      if (fromMap.size) {
        const fadeTabs = groupTabs.length > 1 ? [tab] : [];
        flipSidebarRowNodes(fromMap, fadeTabs);
      }
    } finally {
      inAnimatedUnsplit = false;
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
    const useBaked = useBakedSplitDragCard();

    let shotCanvas = null;
    let bakedImg = null;
    let bakedUrl = null;
    let dragDisposed = false;
    let shotReady = false;
    let cardRevealed = false;
    let revealTimer = 0;
    let onShotReady = null;
    const revokeBakedUrl = () => {
      if (bakedUrl) {
        try {
          URL.revokeObjectURL(bakedUrl);
        } catch {}
        bakedUrl = null;
      }
    };

    if (useBaked) {
      const isLightBar = !!(bar && bar.hasAttribute("light"));
      const isOverlayBar = !!(bar && (bar.hasAttribute("zia-newtab-pane") || bar.hasAttribute("zia-chat-pane")));
      const isBottomBar = root.getAttribute("zia-urlbar-position") === "bottom";
      const hasBm =
        document.getElementById("PersonalToolbar")?.getAttribute("zia-split-bookmarks") === "docked" &&
        container.hasAttribute("zia-pane-has-bookmarks");
      const bmMirror = hasBm ? container.querySelector(".zia-pane-bookmarks-mirror") : null;
      const preRect = container.getBoundingClientRect();
      const preBarH = bar ? bar.getBoundingClientRect().height : 0;
      const preBmH = bmMirror ? bmMirror.getBoundingClientRect().height : 0;
      const cardRadius = parseFloat(getComputedStyle(root).getPropertyValue("--zia-card-radius")) || 12;
      const urlText = bar?.querySelector?.(".zia-pane-address, .zia-pane-url")?.textContent || "";
      let bmFg = "";
      const bmLabels = [];
      if (bmMirror) {
        const ptSample = container.hasAttribute("zia-pane-bookmarks-host")
          ? document.querySelector("#PersonalToolbar toolbarbutton.bookmark-item, #PersonalToolbar #import-button")
          : null;
        bmFg = getComputedStyle(ptSample || bmMirror).color || "";
        for (const item of bmMirror.querySelectorAll(".zia-bm-item, toolbarbutton")) {
          const lbl = (item.textContent || item.getAttribute("label") || "").trim();
          if (lbl) {
            bmLabels.push(lbl);
            if (bmLabels.length >= 12) {
              break;
            }
          }
        }
      }

      bakedImg = document.createElementNS(XHTML_NS, "img");
      bakedImg.className = "zia-drag-card-baked";
      bakedImg.setAttribute("alt", "");
      (async () => {
        const { bitmap, transparent } = await capturePaneBitmap(browser, barBg, 0.66, 1);
        try {
          if (dragDisposed) {
            return;
          }
          const baked = await bakeSplitDragCardImage({
            paneW: preRect.width,
            paneH: preRect.height,
            radius: cardRadius,
            barBg,
            isLight: isLightBar,
            isBottomBar,
            isOverlayBar,
            barH: preBarH,
            urlText,
            bmH: preBmH,
            bmLabels,
            bmFg,
            bitmap,
            transparent,
            scale: 0.66,
          });
          if (!baked || dragDisposed) {
            if (baked?.url) {
              try {
                URL.revokeObjectURL(baked.url);
              } catch {}
            }
            return;
          }
          bakedUrl = baked.url;
          bakedImg.src = baked.url;
          try {
            await bakedImg.decode();
          } catch {}
        } finally {
          bitmap?.close?.();
        }
      })().finally(() => {
        shotReady = true;
        onShotReady?.();
      });
    } else {
      // Default: full live card with high-res page snapshot canvas
      shotCanvas = document.createElementNS(XHTML_NS, "canvas");
      shotCanvas.className = "zia-drag-card-shot";
      shotCanvas.__ziaPending = true;
      shotCanvas.style.backgroundColor = barBg;
      paintPaneSnapshot(browser, shotCanvas, barBg).finally(() => {
        shotReady = true;
        onShotReady?.();
      });
    }

    let active = false;
    let rafId = 0;
    let lastTime = 0;
    let lastCommitTime = 0;
    const limit60Hz = limitSplitDrag60Hz();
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

    // Two-way Split View -> Sidebar dragging state
    const FOLDER_SEL = "zen-folder, tab-group:not([split-view-group])";
    const toolbox = document.getElementById("navigator-toolbox");
    const dragTab = gBrowser.getTabForBrowser(browser);
    let toolboxBox = null;
    let overSidebar = false;
    let compactRevealed = false;
    let sidebarState = null;
    let sidebarPill = null;
    let lastPillW = "";
    let lastPillH = "";
    let sidebarLeaveTimer = 0;
    let compactSyncRaf = 0;
    let sidebarScrollBound = false;
    const shiftedNodes = new Set();

    const TARGET_SCALE = 0.66;
    const MAX_TILT = 14;
    const TILT_GAIN = 0.0095;
    const SPRING_K = 190;
    const SPRING_C = 20;
    const SWAP_INSET = 12;

    const boundsNoFlush = (node) => {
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

    const isFolderEl = (el) =>
      !!el && (el.localName === "zen-folder" || el.isZenFolder || (el.localName === "tab-group" && !el.hasAttribute("split-view-group")));
    const isCollapsed = (el) => !!el && (el.collapsed === true || el.hasAttribute("collapsed"));
    const headerOf = (folder) => folder?.querySelector?.(":scope > .tab-group-label-container") || null;
    const isRightSidebar = () => root.getAttribute("zen-right-side") === "true";
    const inCompactMode = () => root.getAttribute("zen-compact-mode") === "true";

    const sidebarHaptic = () => {
      try {
        if (Services.prefs.getBoolPref("zen.haptic-feedback.enabled", true)) {
          Services.zen?.playHapticFeedback?.();
        }
      } catch {}
    };

    const activeWorkspaceEl = () =>
      window.gZenWorkspaces?.activeWorkspaceElement ||
      document.querySelector("zen-workspace[active]") ||
      document.getElementById("tabbrowser-tabs");

    const setShifted = (node, y) => {
      if (!node?.isConnected) {
        return;
      }
      const py = Math.round(y);
      if (node.__ziaPaneShiftY === py) {
        return;
      }
      node.__ziaPaneShiftY = py;
      node.style.setProperty("transform", `translateY(${py}px)`, "important");
      node.style.setProperty("position", "relative", "important");
      node.style.setProperty("z-index", "1", "important");
      node.setAttribute("zia-shift", "true");
      shiftedNodes.add(node);
    };

    const clearSidebarShifts = (immediate) => {
      if (sidebarLeaveTimer) {
        clearTimeout(sidebarLeaveTimer);
        sidebarLeaveTimer = 0;
      }
      if (!shiftedNodes.size) {
        return;
      }
      const nodes = [...shiftedNodes];
      if (immediate) {
        shiftedNodes.clear();
        for (const node of nodes) {
          node.__ziaPaneShiftY = undefined;
          node.removeAttribute("zia-shift");
          node.style.removeProperty("transform");
          node.style.removeProperty("position");
          node.style.removeProperty("z-index");
        }
        return;
      }
      for (const node of nodes) {
        if (node.isConnected) {
          node.__ziaPaneShiftY = 0;
          node.style.setProperty("transform", "translateY(0px)", "important");
        }
      }
      sidebarLeaveTimer = setTimeout(() => {
        sidebarLeaveTimer = 0;
        if (overSidebar) {
          return;
        }
        for (const node of nodes) {
          if (node.__ziaPaneShiftY === 0) {
            node.__ziaPaneShiftY = undefined;
            node.removeAttribute("zia-shift");
            node.style.removeProperty("transform");
            node.style.removeProperty("position");
            node.style.removeProperty("z-index");
            shiftedNodes.delete(node);
          }
        }
      }, 140);
    };

    const clearSidebarHighlights = () => {
      if (!sidebarState) {
        return;
      }
      if (sidebarState.hoveredFolder) {
        sidebarState.hoveredFolder.removeAttribute("zia-drop-slot");
        sidebarState.hoveredFolder = null;
      }
      if (sidebarState.essentialsEl) {
        sidebarState.essentialsEl.removeAttribute("zia-pane-ess-drop");
      }
    };

    const ensureSidebarPill = () => {
      if (sidebarPill) {
        return sidebarPill;
      }
      const pill = document.createElementNS(XHTML_NS, "div");
      pill.className = "zia-pane-sidebar-pill";
      pill.setAttribute("zia-pill-hidden", "true");
      const iconSrc =
        dragTab?.getAttribute?.("image") ||
        dragTab?.iconImage?.getAttribute?.("src") ||
        "";
      const icon = document.createElementNS(XHTML_NS, "img");
      icon.className = "zia-pane-sidebar-pill-icon";
      icon.setAttribute("alt", "");
      if (iconSrc) {
        icon.setAttribute("src", iconSrc);
      } else {
        icon.setAttribute("data-empty", "true");
      }
      const label = document.createElementNS(XHTML_NS, "span");
      label.className = "zia-pane-sidebar-pill-label";
      label.textContent = dragTab?.label || dragTab?.getAttribute?.("label") || "Tab";
      pill.appendChild(icon);
      pill.appendChild(label);
      root.appendChild(pill);
      sidebarPill = pill;
      return pill;
    };

    const measureSidebar = () => {
      const ws = activeWorkspaceEl();
      const tBox = toolbox ? boundsNoFlush(toolbox) : { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 };
      toolboxBox = tBox;
      const essentialsEl =
        window.gZenWorkspaces?.getCurrentEssentialsContainer?.() ||
        document.querySelector(".zen-essentials-container");
      const essentialsWrap = document.getElementById("zen-essentials");
      let essentialsBox = essentialsEl ? boundsNoFlush(essentialsEl) : null;
      if (!essentialsBox || essentialsBox.height < 4) {
        const wrapBox = essentialsWrap ? boundsNoFlush(essentialsWrap) : null;
        if (wrapBox && wrapBox.height >= 4) {
          essentialsBox = wrapBox;
        }
      }
      let canEssential = false;
      try {
        canEssential =
          !!dragTab &&
          !!(essentialsEl || essentialsWrap) &&
          (typeof window.gZenPinnedTabManager?.canEssentialBeAdded === "function"
            ? !!window.gZenPinnedTabManager.canEssentialBeAdded(dragTab)
            : true);
      } catch {
        canEssential = false;
      }

      const essTiles = [];
      let essW = 56;
      let essH = 44;
      if (essentialsEl) {
        for (const tile of essentialsEl.querySelectorAll(":scope > .tabbrowser-tab[zen-essential]")) {
          const b = boundsNoFlush(tile);
          if (b.width > 8 && b.height > 8) {
            essTiles.push({ node: tile, box: b });
            essW = b.width;
            essH = b.height;
          }
        }
      }

      const sep =
        ws?.querySelector?.(".pinned-tabs-container-separator") ||
        document.querySelector(".pinned-tabs-container-separator");
      const sepBox = sep ? boundsNoFlush(sep) : null;
      const sepTop = sepBox && sepBox.height > 1 ? sepBox.top + sepBox.height / 2 : null;
      const newTabBtn = Services.prefs.getBoolPref("zen.view.show-newtab-button-top", false)
        ? ws?.newTabButton || document.querySelector("#tabs-newtab-button, #vertical-tabs-newtab-button")
        : null;

      const rows = [];
      const seen = new Set();
      let listLeft = tBox.left + 8;
      let listWidth = Math.max(120, tBox.width - 16);
      let samplePitch = 0;
      let tabVisualH = 34;

      const vpTop = -260;
      const vpBottom = (window.innerHeight || 1000) + 260;
      const addRowNode = (node, item) => {
        if (!node || seen.has(node)) {
          return;
        }
        seen.add(node);
        const box = boundsNoFlush(node);
        if (box.height < 4 || box.width < 12) {
          return;
        }
        if (box.bottom < vpTop || box.top > vpBottom) {
          return;
        }
        if (!samplePitch && node.classList?.contains("tabbrowser-tab") && !node.group) {
          const bg = node.querySelector(":scope > .tab-stack > .tab-background");
          const bgBox = bg ? boundsNoFlush(bg) : box;
          if (bgBox.width > 40 && bgBox.height > 12) {
            listLeft = bgBox.left;
            listWidth = bgBox.width;
            tabVisualH = bgBox.height;
            samplePitch = box.height;
          }
        }
        let folder = null;
        let isHeader = false;
        if (isFolderEl(node)) {
          folder = node;
          isHeader = true;
        } else if (node.classList?.contains("tab-group-label-container") && isFolderEl(node.parentElement)) {
          folder = node.parentElement;
          isHeader = true;
        } else {
          folder = node.parentElement?.closest?.(FOLDER_SEL) || null;
        }
        rows.push({
          item: item || node,
          node,
          folder,
          isHeader,
          top: box.top,
          mid: box.top + box.height / 2,
          height: box.height,
          placedY: 0,
        });
      };

      // Walk ONLY the active workspace's DOM sections and cull to the visible
      // viewport so 4,500+ tab profiles stay sub-millisecond on entry & scroll.
      const walkScope = (parent) => {
        if (!parent) {
          return;
        }
        for (const child of parent.children) {
          if (!child.isConnected) {
            continue;
          }
          const tag = child.localName;
          if (tag === "tab") {
            if (
              child.hasAttribute("zen-essential") ||
              child.hasAttribute("zen-empty-tab") ||
              child.hasAttribute("zia-split-of") ||
              child.hasAttribute("zia-drag-companion")
            ) {
              continue;
            }
            addRowNode(child, child);
          } else if (tag === "tab-group" && child.hasAttribute("split-view-group")) {
            addRowNode(child, child.tabs?.[0] || child);
          } else if (isFolderEl(child)) {
            if (isCollapsed(child)) {
              addRowNode(child, child);
            } else {
              const header = headerOf(child);
              if (header) {
                addRowNode(header, child);
              }
              walkScope(child.querySelector(":scope > .tab-group-container"));
            }
          } else if (
            child.classList?.contains("zen-workspace-pinned-tabs-section") ||
            child.classList?.contains("zen-workspace-normal-tabs-section") ||
            child.classList?.contains("zen-workspace-tabs-section") ||
            tag === "arrowscrollbox"
          ) {
            walkScope(child);
          }
        }
      };

      walkScope(ws);
      if (!rows.length) {
        const items = gBrowser.tabContainer?.ariaFocusableItems || [];
        for (const item of items) {
          if (!item?.isConnected || item.hasAttribute?.("zen-essential") || item.hasAttribute?.("zen-empty-tab")) {
            continue;
          }
          if (ws && ws.localName === "zen-workspace" && !ws.contains(item)) {
            continue;
          }
          let node = item.group?.hasAttribute?.("split-view-group") ? item.group : item;
          if (node.localName === "label" && node.closest?.(".tab-group-label-container")) {
            node = node.closest(".tab-group-label-container");
          }
          addRowNode(node, item);
        }
      }

      if (rows.length > 1) {
        let ordered = true;
        for (let i = 1; i < rows.length; i++) {
          if (rows[i].top < rows[i - 1].top - 1) {
            ordered = false;
            break;
          }
        }
        if (!ordered) {
          rows.sort((a, b) => a.top - b.top);
        }
      }

      const pitch = samplePitch || (rows.length ? Math.min(44, Math.max(28, rows[0].height)) : 36);
      sidebarState = {
        ws,
        rows,
        pitch,
        tabVisualH,
        toolboxLeft: tBox.left,
        toolboxWidth: tBox.width,
        listLeft,
        listWidth,
        sep,
        sepTop,
        sepDelta: 0,
        newTabBtn,
        essentialsEl,
        essentialsBox,
        canEssential,
        essTiles,
        essW,
        essH,
        hoveredFolder: null,
        overEssentials: false,
        target: null,
        lastKey: "",
      };
      return sidebarState;
    };

    const setHoveredFolder = (folder) => {
      if (!sidebarState || sidebarState.hoveredFolder === folder) {
        return;
      }
      sidebarState.hoveredFolder?.removeAttribute("zia-drop-slot");
      sidebarState.hoveredFolder = folder || null;
      folder?.setAttribute("zia-drop-slot", "true");
    };

    const isPointInSidebar = (clientX, clientY) => {
      if (!toolbox) {
        return false;
      }
      if (inCompactMode()) {
        const right = isRightSidebar();
        if (!compactRevealed) {
          const hitEdge = right ? clientX >= window.innerWidth - 14 : clientX <= 14;
          if (!hitEdge) {
            return false;
          }
          toolbox.setAttribute("zen-has-hover", "true");
          compactRevealed = true;
          toolboxBox = boundsNoFlush(toolbox);
          return true;
        }
        const box = boundsNoFlush(toolbox);
        if (box.width > 30) {
          toolboxBox = box;
        }
        const width = Math.max(toolboxBox?.width || 0, 220);
        const inside = right
          ? clientX >= window.innerWidth - width - 10
          : clientX <= width + 10;
        if (!inside) {
          toolbox.removeAttribute("zen-has-hover");
          compactRevealed = false;
          return false;
        }
        return true;
      }
      if (!toolboxBox || toolboxBox.width < 16) {
        toolboxBox = boundsNoFlush(toolbox);
      }
      if (!toolboxBox || toolboxBox.width < 16) {
        return false;
      }
      return (
        clientX >= toolboxBox.left - 4 &&
        clientX <= toolboxBox.right + 4 &&
        clientY >= toolboxBox.top &&
        clientY <= toolboxBox.bottom
      );
    };

    const onCompactTransitionEnd = (ev) => {
      if (!active || !overSidebar || !compactRevealed || ev.target !== toolbox) {
        return;
      }
      clearSidebarShifts(true);
      measureSidebar();
      updateSidebar(lastClientX, lastClientY);
    };

    const stopCompactSync = () => {
      if (compactSyncRaf) {
        cancelAnimationFrame(compactSyncRaf);
        compactSyncRaf = 0;
      }
      toolbox?.removeEventListener("transitionend", onCompactTransitionEnd);
    };

    const onSidebarScroll = () => {
      if (!overSidebar || !active) {
        return;
      }
      clearSidebarShifts(true);
      measureSidebar();
      updateSidebar(lastClientX, lastClientY);
    };

    const onSidebarWheel = (ev) => {
      if (!overSidebar || !active) {
        return;
      }
      const sb =
        activeWorkspaceEl()?.querySelector?.("#tabbrowser-arrowscrollbox, arrowscrollbox") ||
        document.getElementById("tabbrowser-arrowscrollbox");
      const scroller = sb?.scrollbox || sb;
      if (scroller && typeof scroller.scrollBy === "function") {
        const dy = ev.deltaMode === 1 ? ev.deltaY * 32 : ev.deltaY;
        scroller.scrollBy({ top: dy, behavior: "instant" });
      }
    };

    const bindSidebarScroll = () => {
      if (sidebarScrollBound) {
        return;
      }
      sidebarScrollBound = true;
      toolbox?.addEventListener("scroll", onSidebarScroll, { capture: true, passive: true });
      window.addEventListener("wheel", onSidebarWheel, { capture: true, passive: true });
    };

    const unbindSidebarScroll = () => {
      if (!sidebarScrollBound) {
        return;
      }
      sidebarScrollBound = false;
      toolbox?.removeEventListener("scroll", onSidebarScroll, true);
      window.removeEventListener("wheel", onSidebarWheel, true);
    };

    const startCompactSync = () => {
      stopCompactSync();
      if (!compactRevealed || !toolbox) {
        return;
      }
      toolbox.addEventListener("transitionend", onCompactTransitionEnd);
      const started = performance.now();
      const right = isRightSidebar();
      let stableFrames = 0;
      let prevLeft = sidebarState?.toolboxLeft ?? boundsNoFlush(toolbox).left;
      const step = () => {
        compactSyncRaf = 0;
        if (!active || !overSidebar || !compactRevealed) {
          return;
        }
        const curBox = boundsNoFlush(toolbox);
        const curLeft = curBox.left;
        const onScreen = right ? curBox.right <= window.innerWidth + 16 : curLeft >= -16;
        if (Math.abs(curLeft - prevLeft) > 0.5) {
          prevLeft = curLeft;
          stableFrames = 0;
          clearSidebarShifts(true);
          measureSidebar();
          updateSidebar(lastClientX, lastClientY);
        } else if (onScreen) {
          stableFrames++;
        }
        if (stableFrames < 6 && performance.now() - started < 800) {
          compactSyncRaf = requestAnimationFrame(step);
        }
      };
      compactSyncRaf = requestAnimationFrame(step);
    };

    const enterSidebar = (clientX, clientY) => {
      if (sidebarLeaveTimer) {
        clearTimeout(sidebarLeaveTimer);
        sidebarLeaveTimer = 0;
      }
      overSidebar = true;
      sidebarHaptic();
      measureSidebar();
      bindSidebarScroll();
      card?.classList.add("zia-drag-card-in-sidebar");
      ensureSidebarPill();
      updateSidebar(clientX, clientY);
      if (compactRevealed) {
        startCompactSync();
      }
    };

    const leaveSidebar = () => {
      if (!overSidebar) {
        return;
      }
      overSidebar = false;
      stopCompactSync();
      unbindSidebarScroll();
      clearSidebarHighlights();
      clearSidebarShifts(false);
      if (sidebarPill) {
        sidebarPill.setAttribute("zia-pill-hidden", "true");
        sidebarPill.removeAttribute("as-essential");
      }
      card?.classList.remove("zia-drag-card-in-sidebar");
      if (sidebarState) {
        sidebarState.target = null;
        sidebarState.lastKey = "";
      }
    };

    const updateSidebar = (clientX, clientY) => {
      if (
        !sidebarState ||
        (compactRevealed &&
          (sidebarState.rows.length === 0 ||
            Math.abs(boundsNoFlush(toolbox).left - (sidebarState.toolboxLeft ?? 0)) > 2))
      ) {
        clearSidebarShifts(true);
        measureSidebar();
      }
      const st = sidebarState;
      const pill = ensureSidebarPill();

      // 1. Check Essentials drop zone (including empty essentials strip above first row)
      const eb = st.essentialsBox;
      const firstRowTop = st.rows.length ? st.rows[0].top : null;
      const inEssBox =
        eb &&
        eb.width > 12 &&
        eb.height > 12 &&
        clientX >= eb.left - 8 &&
        clientX <= eb.right + 8 &&
        clientY >= eb.top - 6 &&
        clientY <= eb.bottom + 6;
      const inEmptyEss =
        !inEssBox &&
        st.essTiles.length === 0 &&
        eb &&
        eb.width > 12 &&
        clientX >= eb.left - 8 &&
        clientX <= eb.right + 8 &&
        clientY >= eb.top - 10 &&
        clientY < (firstRowTop != null ? firstRowTop - 4 : eb.top + 48);
      const inEss = st.canEssential && (inEssBox || inEmptyEss);

      if (inEss) {
        st.overEssentials = true;
        setHoveredFolder(null);
        clearSidebarShifts(false);
        st.essentialsEl?.setAttribute("zia-pane-ess-drop", "true");

        let beforeTile = null;
        for (const t of st.essTiles) {
          const b = t.box;
          const sameRow = clientY >= b.top - 8 && clientY <= b.bottom + 8;
          if (sameRow && clientX < b.left + b.width / 2) {
            beforeTile = t.node;
            break;
          }
          if (clientY < b.top - 8) {
            beforeTile = t.node;
            break;
          }
        }
        st.target = { kind: "essentials", beforeTile };
        const key = `ess:${beforeTile ? st.essTiles.findIndex((t) => t.node === beforeTile) : "end"}`;
        if (st.lastKey !== key) {
          st.lastKey = key;
          sidebarHaptic();
        }
        pill.setAttribute("as-essential", "true");
        pill.removeAttribute("zia-pill-hidden");
        const ew = `${st.essW.toFixed(1)}px`;
        const eh = `${st.essH.toFixed(1)}px`;
        if (lastPillW !== ew) {
          lastPillW = ew;
          pill.style.width = ew;
        }
        if (lastPillH !== eh) {
          lastPillH = eh;
          pill.style.height = eh;
        }
        const px = clientX - st.essW / 2;
        const py = clientY - st.essH / 2;
        pill.style.transform = `translate3d(${px.toFixed(1)}px, ${py.toFixed(1)}px, 0)`;
        return;
      }

      if (st.overEssentials) {
        st.overEssentials = false;
        st.essentialsEl?.removeAttribute("zia-pane-ess-drop");
      }
      pill.removeAttribute("as-essential");

      // 2. Check direct hover over a collapsed folder row
      const vpTop = -300;
      const vpBottom = (window.innerHeight || 1000) + 300;
      let collapsedTarget = null;
      for (const row of st.rows) {
        if (row.folder && row.isHeader && isCollapsed(row.folder)) {
          if (clientY >= row.top + 5 && clientY <= row.top + row.height - 5) {
            collapsedTarget = row.folder;
            break;
          }
        }
      }

      if (collapsedTarget) {
        setHoveredFolder(collapsedTarget);
        for (const row of st.rows) {
          if (row.placedY !== 0) {
            row.placedY = 0;
            setShifted(row.node, 0);
          }
        }
        if (st.sep && st.sepDelta !== 0) {
          st.sepDelta = 0;
          setShifted(st.sep, 0);
          if (st.newTabBtn) {
            setShifted(st.newTabBtn, 0);
          }
        }
        const below = st.sepTop != null ? clientY >= st.sepTop : false;
        st.target = { kind: "folder", folder: collapsedTarget, below };
        const key = `cf:${collapsedTarget.id || st.rows.findIndex((r) => r.folder === collapsedTarget)}`;
        if (st.lastKey !== key) {
          st.lastKey = key;
          sidebarHaptic();
        }
      } else {
        // 3. Regular list slot parting (viewport-culled)
        let insertIdx = st.rows.length;
        for (let i = 0; i < st.rows.length; i++) {
          if (clientY < st.rows[i].mid) {
            insertIdx = i;
            break;
          }
        }

        for (let i = 0; i < st.rows.length; i++) {
          const row = st.rows[i];
          const want = i >= insertIdx ? st.pitch : 0;
          const near = row.top + row.height >= vpTop && row.top <= vpBottom;
          if (near || row.placedY !== 0) {
            if (row.placedY !== want) {
              row.placedY = want;
              setShifted(row.node, want);
            }
          }
        }

        const below = st.sepTop != null ? clientY >= st.sepTop : true;
        if (st.sep && st.sepTop != null) {
          const sepWant = !below ? st.pitch : 0;
          if (st.sepDelta !== sepWant) {
            st.sepDelta = sepWant;
            setShifted(st.sep, sepWant);
            if (st.newTabBtn) {
              setShifted(st.newTabBtn, sepWant);
            }
          }
        }

        const prevRow = insertIdx > 0 ? st.rows[insertIdx - 1] : null;
        const nextRow = insertIdx < st.rows.length ? st.rows[insertIdx] : null;
        let targetFolder = null;
        let beforeNode = null;
        const topNodeOf = (r) => (r.node.classList?.contains("tab-group-label-container") ? r.node.parentElement : r.node);

        if (nextRow && nextRow.folder && !nextRow.isHeader && !isCollapsed(nextRow.folder)) {
          targetFolder = nextRow.folder;
          beforeNode = nextRow.node;
        } else if (prevRow && prevRow.folder && !isCollapsed(prevRow.folder) && (!below || prevRow.folder.pinned === false)) {
          if (prevRow.isHeader || (prevRow.folder === nextRow?.folder && !nextRow?.isHeader)) {
            targetFolder = prevRow.folder;
            beforeNode = nextRow && nextRow.folder === targetFolder && !nextRow.isHeader ? nextRow.node : null;
          }
        } else if (nextRow) {
          const nextBelow = st.sepTop != null ? nextRow.top >= st.sepTop : true;
          if (nextBelow === below) {
            beforeNode = topNodeOf(nextRow);
          }
        }

        setHoveredFolder(targetFolder);
        st.target = {
          kind: "list",
          below,
          folder: targetFolder,
          beforeNode,
        };
        const key = `list:${insertIdx}:${below ? "n" : "p"}:${targetFolder ? "f" : ""}`;
        if (st.lastKey !== key) {
          st.lastKey = key;
          sidebarHaptic();
        }
      }

      const pillH = Math.max(28, Math.min(38, st.tabVisualH || 34));
      const pillW = Math.max(120, st.listWidth);
      const centerX = st.listLeft + pillW / 2;
      const driftX = Math.max(-10, Math.min(10, (clientX - centerX) * 0.15));
      const px = st.listLeft + driftX;
      const py = clientY - pillH / 2;
      const pw = `${pillW.toFixed(1)}px`;
      const ph = `${pillH.toFixed(1)}px`;
      if (lastPillW !== pw) {
        lastPillW = pw;
        pill.style.width = pw;
      }
      if (lastPillH !== ph) {
        lastPillH = ph;
        pill.style.height = ph;
      }
      pill.style.transform = `translate3d(${px.toFixed(1)}px, ${py.toFixed(1)}px, 0)`;
      pill.removeAttribute("zia-pill-hidden");
    };

    const finishSidebarDrop = () => {
      const st = sidebarState;
      const target = st?.target;
      const activePill = sidebarPill;
      sidebarPill = null;
      const activeCard = card;
      card = null;
      overSidebar = false;
      stopCompactSync();
      unbindSidebarScroll();

      // Snapshot exact pre-drop visual tops (including active parting shifts) of
      // visible sidebar rows BEFORE clearing shifts or unsplitting so FLIP keeps
      // rows below the drop slot completely stationary and smoothly slides any
      // closing gap.
      const preDropTops = new Map();
      if (st?.rows?.length) {
        for (const r of st.rows) {
          if (r.node?.isConnected) {
            preDropTops.set(r.node, r.node.getBoundingClientRect().top);
          }
        }
      }
      if (st?.sep?.isConnected) {
        preDropTops.set(st.sep, st.sep.getBoundingClientRect().top);
      }
      if (st?.newTabBtn?.isConnected) {
        preDropTops.set(st.newTabBtn, st.newTabBtn.getBoundingClientRect().top);
      }

      clearSidebarHighlights();
      clearSidebarShifts(true);
      cleanupAllSiblingSlides();
      activeCard?.remove();
      gBrowser.tabpanels?.classList.remove("zen-split-view-no-transition");
      container.removeAttribute("zia-pane-drag-placeholder");
      setZiaSplitDragging(false);

      if (!dragTab?.isConnected || !target) {
        activePill?.remove();
        if (compactRevealed) {
          toolbox?.removeAttribute("zen-has-hover");
          compactRevealed = false;
        }
        schedulePanes();
        return;
      }

      const splitGroup = dragTab.group?.hasAttribute?.("split-view-group") ? dragTab.group : null;
      const splitGroupTop = splitGroup ? preDropTops.get(splitGroup) ?? splitGroup.getBoundingClientRect().top : null;
      const remainingSibling = splitGroup
        ? [...splitGroup.tabs].find((t) => t !== dragTab && t.isConnected)
        : null;
      if (remainingSibling && splitGroupTop != null) {
        preDropTops.set(remainingSibling, splitGroupTop);
      }
      const beforeWasOwnSplit = !!(splitGroup && target.beforeNode === splitGroup);

      const isEssPeekOnlyDrop =
        gBrowser.tabpanels?.getAttribute("data-zia-ess-peek") === "true" &&
        gBrowser.tabpanels?.getAttribute("zen-split-view") !== "true";

      // 1. Separate the dragged pane from the split view (or close Essential Peek)
      inAnimatedUnsplit = true;
      try {
        if (isEssPeekOnlyDrop) {
          if (typeof closeEssentialPeek === "function") {
            closeEssentialPeek();
          }
        } else {
          const splitter = window.gZenViewSplitter;
          if (typeof splitter?.removeTabFromGroup === "function") {
            splitter.removeTabFromGroup(dragTab, undefined, { forUnsplit: true });
          } else if (typeof splitter?.unsplitCurrentView === "function") {
            splitter.unsplitCurrentView();
          }
        }
      } catch (err) {
        noteError("split panes: unsplit into sidebar", err);
      } finally {
        inAnimatedUnsplit = false;
      }

      // 2. Place the now-standalone tab into the exact sidebar destination
      let landedEl = dragTab;
      let landedInCollapsedFolder = false;
      try {
        if (target.kind === "essentials") {
          if (dragTab.group) {
            gBrowser.ungroupTab?.(dragTab);
          }
          if (!dragTab.hasAttribute("zen-essential")) {
            window.gZenPinnedTabManager?.addToEssentials?.(dragTab);
          }
          if (target.beforeTile?.isConnected && target.beforeTile !== dragTab) {
            gBrowser.moveTabBefore?.(dragTab, target.beforeTile);
          }
        } else {
          if (dragTab.hasAttribute("zen-essential")) {
            if (typeof window.gZenPinnedTabManager?.removeEssentials === "function") {
              window.gZenPinnedTabManager.removeEssentials([dragTab]);
            } else {
              dragTab.removeAttribute("zen-essential");
              gBrowser.unpinTab(dragTab);
            }
          }
          if (target.kind === "folder" && target.folder?.isConnected) {
            const folder = target.folder;
            const wasShut = isCollapsed(folder);
            if (!dragTab.pinned && (folder.pinned || !target.below)) {
              gBrowser.pinTab(dragTab);
            } else if (dragTab.pinned && !folder.pinned && target.below) {
              gBrowser.unpinTab(dragTab);
            }
            if (typeof folder.addTabs === "function") {
              folder.addTabs([dragTab]);
            } else {
              folder.querySelector(":scope > .tab-group-container")?.appendChild(dragTab);
            }
            if (wasShut) {
              folder.collapsed = true;
              try {
                window.gZenFolders?.on_TabGroupCollapse?.({ target: folder });
              } catch {}
              landedEl = headerOf(folder) || folder;
              landedInCollapsedFolder = true;
            }
          } else {
            const wantPinned = !target.below;
            if (wantPinned && !dragTab.pinned) {
              gBrowser.pinTab(dragTab);
            } else if (!wantPinned && dragTab.pinned) {
              gBrowser.unpinTab(dragTab);
            }

            if (target.folder?.isConnected) {
              const folder = target.folder;
              if (typeof folder.addTabs === "function") {
                folder.addTabs([dragTab]);
              } else {
                folder.querySelector(":scope > .tab-group-container")?.appendChild(dragTab);
              }
              if (target.beforeNode?.isConnected && target.beforeNode !== dragTab && folder.contains(target.beforeNode)) {
                gBrowser.moveTabBefore?.(dragTab, target.beforeNode);
              }
            } else {
              if (dragTab.group) {
                gBrowser.ungroupTab?.(dragTab);
              }
              const before = beforeWasOwnSplit
                ? remainingSibling?.isConnected && remainingSibling !== dragTab
                  ? remainingSibling
                  : null
                : target.beforeNode?.isConnected && target.beforeNode !== dragTab
                  ? target.beforeNode
                  : null;
              if (before) {
                gBrowser.moveTabBefore?.(dragTab, before);
              } else if (!wantPinned) {
                gBrowser.moveTabToEnd?.(dragTab);
              }
            }
          }
        }
        if (isEssPeekOnlyDrop && dragTab.isConnected && !dragTab.closing) {
          gBrowser.selectedTab = dragTab;
        }
        gBrowser.tabContainer?._invalidateCachedTabs?.();
      } catch (err) {
        noteError("split panes: place dropped sidebar tab", err);
      }

      // 3. FLIP any visible sidebar rows whose Y actually changed (rows below a
      //    list drop already match their parted position -> 0px jump!).
      preDropTops.delete(dragTab);
      if (splitGroup && !splitGroup.isConnected) {
        preDropTops.delete(splitGroup);
      }
      flipSidebarRowNodes(preDropTops);

      // 4. Hide the real tab while the pill glides into its exact slot, then
      //    swap them atomically on arrival.
      if (activePill) {
        const destRect = landedEl?.isConnected ? landedEl.getBoundingClientRect() : null;
        const hideLanded = !landedInCollapsedFolder && dragTab?.isConnected;
        if (destRect && destRect.width > 8 && destRect.height > 8) {
          if (hideLanded) {
            dragTab.setAttribute("zia-pane-landing", "true");
          }
          activePill.getBoundingClientRect();
          activePill.setAttribute("zia-pill-settling", "true");
          activePill.style.width = `${destRect.width.toFixed(1)}px`;
          activePill.style.height = `${destRect.height.toFixed(1)}px`;
          activePill.style.transform = `translate3d(${destRect.left.toFixed(1)}px, ${destRect.top.toFixed(1)}px, 0)`;
          let done = false;
          const finishPill = () => {
            if (done) {
              return;
            }
            done = true;
            dragTab?.removeAttribute("zia-pane-landing");
            activePill.remove();
          };
          const onEnd = (ev) => {
            if (ev.target === activePill && ev.propertyName === "transform") {
              activePill.removeEventListener("transitionend", onEnd);
              finishPill();
            }
          };
          activePill.addEventListener("transitionend", onEnd);
          setTimeout(() => {
            activePill.removeEventListener("transitionend", onEnd);
            finishPill();
          }, 210);
        } else {
          activePill.remove();
        }
      }

      if (compactRevealed) {
        setTimeout(() => {
          toolbox?.removeAttribute("zen-has-hover");
          compactRevealed = false;
        }, 320);
      }

      schedulePanes();
    };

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
      const isEssPeekOnlySwap =
        gBrowser.tabpanels?.getAttribute("data-zia-ess-peek") === "true" &&
        gBrowser.tabpanels?.getAttribute("zen-split-view") !== "true";
      if (isEssPeekOnlySwap) {
        try {
          cleanupSiblingSlide(targetContainer);
          const fromRect = targetContainer.getBoundingClientRect();
          if (typeof toggleEssentialPeekSide === "function") {
            toggleEssentialPeekSide();
          }
          swapHistory.push(["ess-peek-side"]);
          const toRect = targetContainer.getBoundingClientRect();
          nextSwapAllowedAt = now + 240;
          refreshOtherPanes();
          animateSiblingShift(targetContainer, fromRect, toRect);
          schedulePanes();
        } catch (err) {
          noteError("split panes: essential peek live swap", err);
        }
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

    let lastCommittedDx = NaN;
    let lastCommittedDy = NaN;
    let lastCommittedAngle = NaN;
    let lastCommittedScale = NaN;

    const applyTransform = (force = false) => {
      if (!card) {
        return;
      }
      const dx = lastClientX - startX;
      const dy = lastClientY - startY;
      if (
        !force &&
        Math.abs(dx - lastCommittedDx) < 0.15 &&
        Math.abs(dy - lastCommittedDy) < 0.15 &&
        Math.abs(angle - lastCommittedAngle) < 0.03 &&
        Math.abs(scale - lastCommittedScale) < 0.0008
      ) {
        return;
      }
      lastCommittedDx = dx;
      lastCommittedDy = dy;
      lastCommittedAngle = angle;
      lastCommittedScale = scale;
      card.style.transform = `translate3d(${dx.toFixed(2)}px, ${dy.toFixed(2)}px, 0) rotate(${angle.toFixed(2)}deg) scale(${scale.toFixed(4)})`;
    };

    const tick = (now) => {
      rafId = 0;
      if (!active) {
        return;
      }
      if (limit60Hz && lastCommitTime && now - lastCommitTime < 15.0) {
        rafId = requestAnimationFrame(tick);
        return;
      }
      lastCommitTime = now;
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

      const settled =
        Math.abs(frameDx) < 0.01 &&
        Math.abs(smoothVx) < 0.5 &&
        Math.abs(angle) < 0.03 &&
        Math.abs(angVel) < 0.05 &&
        Math.abs(TARGET_SCALE - scale) < 0.001;

      if (settled) {
        lastCommitTime = 0;
        smoothVx = 0;
        angle = 0;
        angVel = 0;
        scale = TARGET_SCALE;
        applyTransform(true);
        return;
      }

      applyTransform();
      rafId = requestAnimationFrame(tick);
    };

    const begin = () => {
      active = true;
      startRect = container.getBoundingClientRect();
      const gripRect = grip.getBoundingClientRect();
      pivotX = Math.max(8, gripRect.left + gripRect.width / 2 - startRect.left);
      pivotY = Math.max(8, gripRect.top + gripRect.height / 2 - startRect.top);
      toolboxBox = toolbox ? boundsNoFlush(toolbox) : null;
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
      card.className = useBaked ? "zia-drag-card zia-drag-card-baked-mode" : "zia-drag-card";
      card.style.left = `${startRect.left.toFixed(1)}px`;
      card.style.top = `${startRect.top.toFixed(1)}px`;
      card.style.width = `${startRect.width.toFixed(1)}px`;
      card.style.height = `${startRect.height.toFixed(1)}px`;
      card.style.transformOrigin = `${pivotX.toFixed(1)}px ${pivotY.toFixed(1)}px`;

      if (useBaked) {
        bakedImg.style.left = `${-DRAG_CARD_SHADOW_PAD}px`;
        bakedImg.style.top = `${-DRAG_CARD_SHADOW_PAD}px`;
        bakedImg.style.width = `${(startRect.width + DRAG_CARD_SHADOW_PAD * 2).toFixed(1)}px`;
        bakedImg.style.height = `${(startRect.height + DRAG_CARD_SHADOW_PAD * 2).toFixed(1)}px`;
        card.appendChild(bakedImg);
      } else {
        card.style.backgroundColor = barBg;

        const isBottomBar = root.getAttribute("zia-urlbar-position") === "bottom";
        const hasBm =
          document.getElementById("PersonalToolbar")?.getAttribute("zia-split-bookmarks") === "docked" &&
          container.hasAttribute("zia-pane-has-bookmarks");
        const bmMirror = hasBm ? container.querySelector(".zia-pane-bookmarks-mirror") : null;

        let barClone = null;
        if (bar) {
          const barH = bar.getBoundingClientRect().height;
          barClone = bar.cloneNode(true);
          barClone.style.setProperty("--zia-pane-bg", barBg);
          if (barH > 0) {
            barClone.style.height = `${barH.toFixed(2)}px`;
          }
          if (hasBm && !isBottomBar) {
            barClone.style.setProperty("border-bottom-color", "transparent", "important");
          }
          barClone.setAttribute("active", "true");
          barClone.removeAttribute("window-buttons");
        }

        let bmClone = null;
        if (bmMirror) {
          const bmH = bmMirror.getBoundingClientRect().height;
          const ptSample = container.hasAttribute("zia-pane-bookmarks-host")
            ? document.querySelector("#PersonalToolbar toolbarbutton.bookmark-item, #PersonalToolbar #import-button")
            : null;
          const bmFg = getComputedStyle(ptSample || bmMirror).color;
          bmClone = bmMirror.cloneNode(true);
          bmClone.style.setProperty("--zia-pane-bg", barBg);
          if (bmFg) {
            bmClone.style.setProperty("--zia-bm-fg", bmFg);
          }
          if (bmH > 0) {
            bmClone.style.height = `${bmH.toFixed(2)}px`;
          }
          bmClone.style.removeProperty("visibility");
          bmClone.style.removeProperty("opacity");
        }

        if (isBottomBar) {
          if (bmClone) card.appendChild(bmClone);
          card.appendChild(shotCanvas);
          if (barClone) card.appendChild(barClone);
        } else {
          if (barClone) card.appendChild(barClone);
          if (bmClone) card.appendChild(bmClone);
          card.appendChild(shotCanvas);
        }
      }

      const revealCard = () => {
        if (cardRevealed || !active || !card) {
          return;
        }
        cardRevealed = true;
        onShotReady = null;
        if (revealTimer) {
          clearTimeout(revealTimer);
          revealTimer = 0;
        }
        card.style.visibility = "";
        container.setAttribute("zia-pane-drag-placeholder", "true");
        lastTime = performance.now();
        applyTransform(true);
        if (!rafId) {
          rafId = requestAnimationFrame(tick);
        }
      };

      root.appendChild(shield);
      setZiaSplitDragging(true);
      beginOpaqueDragBackdrop();
      if (shotReady) {
        root.appendChild(card);
        revealCard();
      } else {
        card.style.visibility = "hidden";
        root.appendChild(card);
        onShotReady = revealCard;
        revealTimer = setTimeout(revealCard, useBaked ? 120 : 80);
      }
    };

    const finish = (cancelled) => {
      window.removeEventListener("pointermove", onMove, true);
      window.removeEventListener("pointerup", onUp, true);
      window.removeEventListener("pointercancel", onCancel, true);
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("blur", onBlur, false);
      if (shotCanvas) {
        shotCanvas.__ziaPending = false;
      }
      onShotReady = null;
      if (revealTimer) {
        clearTimeout(revealTimer);
        revealTimer = 0;
      }
      if (rafId) {
        cancelAnimationFrame(rafId);
        rafId = 0;
      }
      shield?.remove();
      shield = null;

      if (!active) {
        dragDisposed = true;
        revokeBakedUrl();
        endOpaqueDragBackdrop();
        return;
      }
      active = false;
      endOpaqueDragBackdrop();

      if (!cardRevealed) {
        dragDisposed = true;
        revokeBakedUrl();
        card?.remove();
        card = null;
        gBrowser.tabpanels?.classList.remove("zen-split-view-no-transition");
        container.removeAttribute("zia-pane-drag-placeholder");
        setZiaSplitDragging(false);
        return;
      }

      if (!cancelled && overSidebar) {
        dragDisposed = true;
        revokeBakedUrl();
        finishSidebarDrop();
        return;
      }

      if (overSidebar || sidebarPill || shiftedNodes.size || compactRevealed || compactSyncRaf || sidebarScrollBound) {
        overSidebar = false;
        stopCompactSync();
        unbindSidebarScroll();
        clearSidebarHighlights();
        clearSidebarShifts(true);
        sidebarPill?.remove();
        sidebarPill = null;
        card?.classList.remove("zia-drag-card-in-sidebar");
        if (compactRevealed) {
          toolbox?.removeAttribute("zen-has-hover");
          compactRevealed = false;
        }
      }

      if (cancelled && swapHistory.length) {
        cleanupAllSiblingSlides();
        try {
          if (swapHistory[0]?.[0] === "ess-peek-side") {
            if (swapHistory.length % 2 === 1 && typeof toggleEssentialPeekSide === "function") {
              toggleEssentialPeekSide();
            }
            schedulePanes();
          } else {
            const splitter = window.gZenViewSplitter;
            const viewData = splitter?._data?.[splitter?.currentView];
            if (splitter && viewData?.layoutTree) {
              for (let i = swapHistory.length - 1; i >= 0; i--) {
                const [n1, n2] = swapHistory[i];
                swapSplitNodes(splitter, n1, n2);
              }
              splitter.applyGridLayout(viewData.layoutTree);
            }
          }
        } catch (err) {
          noteError("split panes: cancel revert", err);
        }
      } else if (swapHistory.length) {
        try {
          if (swapHistory[0]?.[0] === "ess-peek-side") {
            if (typeof setEssentialPeekFocused === "function") {
              setEssentialPeekFocused(container.hasAttribute("data-zia-ess-peek-pane"));
            }
            schedulePanes();
          } else {
            const dragTab = gBrowser.getTabForBrowser(paneBrowser(container));
            if (dragTab && gBrowser.selectedTab !== dragTab) {
              gBrowser.selectedTab = dragTab;
            }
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
        setZiaSplitDragging(false);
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
        dragDisposed = true;
        revokeBakedUrl();
        cleanupAllSiblingSlides();
        gBrowser.tabpanels?.classList.remove("zen-split-view-no-transition");
        container.removeAttribute("zia-pane-drag-placeholder");
        refreshPanes();
        setZiaSplitDragging(false);
        activeCard.remove();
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
      if (active && cardRevealed && !rafId) {
        lastTime = performance.now();
        rafId = requestAnimationFrame(tick);
      }
      if (isPointInSidebar(ev.clientX, ev.clientY)) {
        if (!overSidebar) {
          enterSidebar(ev.clientX, ev.clientY);
        } else {
          updateSidebar(ev.clientX, ev.clientY);
        }
      } else {
        if (overSidebar) {
          leaveSidebar();
        }
        checkLiveSwap(ev.clientX, ev.clientY);
      }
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
    const isEssPeekPane = () => container.hasAttribute("data-zia-ess-peek-pane");
    const isEssPeekOnly = () =>
      gBrowser.tabpanels?.getAttribute("data-zia-ess-peek") === "true" &&
      gBrowser.tabpanels?.getAttribute("zen-split-view") !== "true";
    const selectPane = () => {
      if (isEssPeekPane()) {
        if (typeof setEssentialPeekFocused === "function") {
          setEssentialPeekFocused(true);
        }
        try {
          paneBrowser(container)?.focus();
        } catch {}
        return;
      }
      if (typeof setEssentialPeekFocused === "function") {
        setEssentialPeekFocused(false);
      }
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
    const chatCaret = document.createElementNS(XHTML_NS, "span");
    chatCaret.className = "zia-pane-chat-caret";
    chatCaret.setAttribute("aria-hidden", "true");
    const caretSvg = document.createElementNS(SVG_NS, "svg");
    caretSvg.setAttribute("viewBox", "0 0 24 24");
    caretSvg.setAttribute("width", "12");
    caretSvg.setAttribute("height", "12");
    caretSvg.setAttribute("fill", "none");
    caretSvg.setAttribute("stroke", "currentColor");
    caretSvg.setAttribute("stroke-width", "2.1");
    caretSvg.setAttribute("stroke-linecap", "round");
    caretSvg.setAttribute("stroke-linejoin", "round");
    const caretPath = document.createElementNS(SVG_NS, "path");
    caretPath.setAttribute("d", "m6 9 6 6 6-6");
    caretSvg.appendChild(caretPath);
    chatCaret.appendChild(caretSvg);

    address.append(host, rest, chatCaret, addressActions);
    address.addEventListener("click", (event) => {
      if (bar.getAttribute("zia-chat-pane") === "true") {
        event.preventDefault();
        event.stopPropagation();
        selectPane();
        const chatDoc = paneBrowser(container)?.contentDocument;
        if (chatDoc?.defaultView) {
          chatDoc.dispatchEvent(new chatDoc.defaultView.CustomEvent("ZiaChat:ToggleHistory"));
        }
        return;
      }
      if (isEssPeekPane()) {
        event.preventDefault();
        event.stopPropagation();
        selectPane();
        return;
      }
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
          if (isEssPeekPane()) {
            if (typeof closeEssentialPeek === "function") {
              closeEssentialPeek(true, {
                direction: "expand-peek",
                onBeforeFinalize: () => {
                  if (tab?.isConnected && !tab.closing) {
                    gBrowser.selectedTab = tab;
                  }
                },
              });
            } else if (tab?.isConnected && !tab.closing) {
              gBrowser.selectedTab = tab;
            }
            return;
          }
          if (isEssPeekOnly()) {
            if (typeof closeEssentialPeek === "function") {
              closeEssentialPeek(true);
            }
            return;
          }
          if (!tab) {
            return;
          }
          const runUnsplit = () => {
            try {
              animateSidebarUnsplit(tab, () => {
                if (typeof window.gZenViewSplitter?.removeTabFromGroup === "function") {
                  window.gZenViewSplitter.removeTabFromGroup(tab, undefined, { forUnsplit: true });
                } else {
                  selectPane();
                  window.gZenViewSplitter?.unsplitCurrentView?.();
                }
              });
            } catch (err) {
              noteError("split panes: unsplit", err);
            }
          };
          if (typeof animateSplitPaneCollapse === "function") {
            animateSplitPaneCollapse(tab, runUnsplit);
          } else {
            runUnsplit();
          }
        },
        unsplitSvg
      )
    );

    bar.appendChild(
      // Closes the pane's tab, as Dia's does (or closes the Essential peek without deleting the Essential tab)
      paneButton("close", "Close", () => {
        if (isEssPeekPane()) {
          if (typeof closeEssentialPeek === "function") {
            closeEssentialPeek(true);
          }
          return;
        }
        const tab = tabOf();
        if (tab && !tab.closing) {
          if (typeof closeSplitTabAnimated === "function" && closeSplitTabAnimated(tab)) {
            return;
          }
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

  function isTransparentNewTabURI(uri) {
    return (
      typeof isZiaNewTab === "function" &&
      isZiaNewTab(uri) &&
      (typeof newTabDiaPageEnabled !== "function" || newTabDiaPageEnabled())
    );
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
    let isChatPane = false;
    let isNewTabPane = false;
    try {
      const uri = browser.currentURI;
      isChatPane = typeof isZiaChat === "function" && isZiaChat(uri);
      isNewTabPane = !isChatPane && isTransparentNewTabURI(uri);
      isBlankNewTab =
        isNewTabPane ||
        uri.spec === "about:blank" ||
        uri.spec === "about:newtab" ||
        uri.spec === "about:home" ||
        uri.spec === "chrome://browser/content/blanktab.html" ||
        uri.spec === "chrome://sine/content/zia/newtab/index.html";
      if (!isMultiviewURI(uri) && !isBlankNewTab && !isChatPane) {
        host = /^https?$/.test(uri.scheme) ? uri.displayHost.replace(/^www\./, "") : uri.spec;
      }
      isHomePage = (uri.filePath === "/" || uri.filePath === "") && !uri.query && !uri.ref;
    } catch (err) {
      // (no address yet, or one without a host or path)
    }
    const title = (browser.contentTitle || tab?.label || "").trim();
    const addressEl = bar.querySelector(".zia-pane-address");
    const wasChatPane = bar.getAttribute("zia-chat-pane") === "true";
    const wasNewTabPane = bar.getAttribute("zia-newtab-pane") === "true";
    if (isChatPane) {
      bar.setAttribute("zia-chat-pane", "true");
      bar.removeAttribute("zia-newtab-pane");
      bar.style.setProperty("--zia-pane-bg", "transparent");
      container.style.setProperty("--zia-pane-bg", "transparent");
      bar.toggleAttribute("light", root.hasAttribute("zia-light"));
      bar.querySelector(".zia-pane-host").textContent = "Chat";
      bar.querySelector(".zia-pane-rest").textContent = ` / ${title || "New Chat"}`;
      if (addressEl) addressEl.title = "Chat history";
    } else if (isNewTabPane) {
      bar.removeAttribute("zia-chat-pane");
      bar.removeAttribute("zia-chat-history-open");
      bar.setAttribute("zia-newtab-pane", "true");
      bar.style.setProperty("--zia-pane-bg", "transparent");
      container.style.setProperty("--zia-pane-bg", "transparent");
      bar.toggleAttribute("light", root.hasAttribute("zia-light"));
      if (typeof syncNewTabBrowserTransparency === "function") {
        syncNewTabBrowserTransparency(browser, browser.currentURI);
      }
      bar.querySelector(".zia-pane-host").textContent = "";
      bar.querySelector(".zia-pane-rest").textContent = "";
      if (addressEl) addressEl.removeAttribute("title");
    } else {
      bar.removeAttribute("zia-chat-pane");
      bar.removeAttribute("zia-chat-history-open");
      bar.removeAttribute("zia-newtab-pane");
      bar.querySelector(".zia-pane-host").textContent = isBlankNewTab ? "" : host || title;
      bar.querySelector(".zia-pane-rest").textContent =
        !isBlankNewTab && host && title && title !== host && !isHomePage ? ` / ${title}` : "";
      if (addressEl) addressEl.removeAttribute("title");
    }

    bar.querySelector(".zia-pane-back").disabled = !browser.canGoBack;
    bar.querySelector(".zia-pane-forward").disabled = !browser.canGoForward;
    const busy = !!tab?.hasAttribute("busy");
    const reload = bar.querySelector(".zia-pane-reload");
    reload.querySelector("img").setAttribute("src", `${ICONS}${busy ? "stop" : "reload"}.svg`);
    reload.setAttribute("title", busy ? "Stop" : "Reload");
    if (wasChatPane !== isChatPane || wasNewTabPane !== isNewTabPane) {
      schedulePanes();
    }
  }

  async function colorPaneBar(container) {
    const bar = container.querySelector(".zia-pane-bar");
    const browser = paneBrowser(container);
    if (!bar || !browser) {
      return;
    }
    if (
      (typeof isZiaChat === "function" && isZiaChat(browser.currentURI)) ||
      isTransparentNewTabURI(browser.currentURI)
    ) {
      bar.style.setProperty("--zia-pane-bg", "transparent");
      container.style.setProperty("--zia-pane-bg", "transparent");
      bar.toggleAttribute("light", root.hasAttribute("zia-light"));
      if (container.hasAttribute("zia-pane-bookmarks-host")) {
        syncSplitBookmarksTheme(container);
      }
      if (container.hasAttribute("zia-pane-has-bookmarks")) {
        syncMirrorTheme(container);
      }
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
    const bg = cssColor(reading.rgb);
    bar.style.setProperty("--zia-pane-bg", bg);
    container.style.setProperty("--zia-pane-bg", bg);
    bar.toggleAttribute("light", wantsDarkInk(reading.rgb));
    if (container.hasAttribute("zia-pane-bookmarks-host")) {
      syncSplitBookmarksTheme(container);
    }
    if (container.hasAttribute("zia-pane-has-bookmarks")) {
      syncMirrorTheme(container);
    }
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

  const SPLIT_MODE_HOST_IDS = [
    "zen-appcontent-wrapper",
    "nav-bar",
    "PersonalToolbar",
    "urlbar",
    "zen-sidebar-top-buttons",
    "zia-add-pane-btn",
  ];
  let ziaSplitActive = false;

  function isZiaSplitActive() {
    return ziaSplitActive;
  }

  function setZiaSplitActive(on) {
    const active = !!on;
    if (ziaSplitActive === active && document.getElementById("zen-appcontent-wrapper")?.hasAttribute("zia-split") === active) {
      return;
    }
    ziaSplitActive = active;
    for (const id of SPLIT_MODE_HOST_IDS) {
      const el = document.getElementById(id);
      if (!el) {
        continue;
      }
      if (active) {
        if (el.getAttribute("zia-split") !== "true") {
          el.setAttribute("zia-split", "true");
        }
      } else if (el.hasAttribute("zia-split")) {
        el.removeAttribute("zia-split");
      }
    }
  }

  function setZiaSplitDragging(on) {
    for (const id of ["zen-appcontent-wrapper", "PersonalToolbar"]) {
      const el = document.getElementById(id);
      if (!el) {
        continue;
      }
      if (on) {
        if (el.getAttribute("zia-split-dragging") !== "true") {
          el.setAttribute("zia-split-dragging", "true");
        }
      } else if (el.hasAttribute("zia-split-dragging")) {
        el.removeAttribute("zia-split-dragging");
      }
    }
  }

  function isContainerInAnySplit(container) {
    if (!container || !container.isConnected) {
      return false;
    }
    if (container.hasAttribute("data-zia-ess-peek-pane")) {
      return true;
    }
    const browser = paneBrowser(container);
    const tab = browser ? gBrowser.getTabForBrowser?.(browser) : null;
    if (!tab || tab.closing || !tab.isConnected) {
      return false;
    }
    if (tab.group?.hasAttribute?.("split-view-group")) {
      return true;
    }
    try {
      const list = window.gZenViewSplitter?._data;
      if (Array.isArray(list)) {
        for (const view of list) {
          if (Array.isArray(view?.tabs) && view.tabs.length >= 2 && view.tabs.includes(tab)) {
            return true;
          }
        }
      }
    } catch {}
    return false;
  }

  function splitBoundsOf(el) {
    if (!el) {
      return null;
    }
    try {
      if (typeof window.windowUtils?.getBoundsWithoutFlushing === "function") {
        const r = window.windowUtils.getBoundsWithoutFlushing(el);
        if (r && (r.width > 0 || r.height > 0)) {
          return r;
        }
      }
    } catch {}
    return el.getBoundingClientRect();
  }

  function clearWindowButtonsAttrs() {
    for (const id of ["zen-appcontent-wrapper", "nav-bar"]) {
      const el = document.getElementById(id);
      if (!el) {
        continue;
      }
      if (el.hasAttribute("zia-window-buttons")) {
        el.removeAttribute("zia-window-buttons");
      }
      if (el.hasAttribute("zia-window-buttons-light")) {
        el.removeAttribute("zia-window-buttons-light");
      }
    }
  }

  let lastSplitPanelsRect = null;
  let lastSplitPanelsWinSize = "";

  function refreshPanes() {
    if (paneFrame) {
      cancelAnimationFrame(paneFrame);
      paneFrame = null;
    }
    if (gBrowser.tabpanels?.hasAttribute("zen-split-resizing")) {
      return;
    }
    const containers = splitContainers();
    const inSplit = containers.length > 1;
    let preSplitPanelsRect = null;
    if (inSplit && !isZiaSplitActive()) {
      const r = splitBoundsOf(gBrowser.tabpanels);
      if (r && r.width > 0 && r.height > 0) {
        preSplitPanelsRect = { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
      }
    }
    setZiaSplitActive(inSplit);
    if (inSplit && preSplitPanelsRect) {
      // Match background/outgoing single tabs to their exact pre-split viewport rect
      // inside expanded #tabbrowser-tabpanels[zen-split-view="true"], so Single Tab
      // <-> Split Tab switching triggers 0px size change and zero webpage reflow.
      const wrapRect = splitBoundsOf(document.getElementById("zen-appcontent-wrapper"));
      const winSize = `${window.innerWidth}x${window.innerHeight}:${Math.round(wrapRect?.left || 0)}:${Math.round(wrapRect?.width || 0)}`;
      let sp = lastSplitPanelsWinSize === winSize ? lastSplitPanelsRect : null;
      if (!sp) {
        const sr = gBrowser.tabpanels.getBoundingClientRect();
        if (sr && sr.width > 0 && sr.height > 0) {
          sp = { left: sr.left, top: sr.top, right: sr.right, bottom: sr.bottom };
          lastSplitPanelsRect = sp;
          lastSplitPanelsWinSize = winSize;
        }
      }
      if (sp) {
        const mt = Math.max(0, Math.round(preSplitPanelsRect.top - sp.top));
        const mr = Math.max(0, Math.round(sp.right - preSplitPanelsRect.right));
        const mb = Math.max(0, Math.round(sp.bottom - preSplitPanelsRect.bottom));
        const ml = Math.max(0, Math.round(preSplitPanelsRect.left - sp.left));
        const mVal = `${mt}px ${mr}px ${mb}px ${ml}px`;
        if (gBrowser.tabpanels.style.getPropertyValue("--zia-bg-single-margin") !== mVal) {
          gBrowser.tabpanels.style.setProperty("--zia-bg-single-margin", mVal);
        }
      }
    } else if (inSplit) {
      const wrapRect = splitBoundsOf(document.getElementById("zen-appcontent-wrapper"));
      const winSize = `${window.innerWidth}x${window.innerHeight}:${Math.round(wrapRect?.left || 0)}:${Math.round(wrapRect?.width || 0)}`;
      if (lastSplitPanelsWinSize !== winSize) {
        const sr = splitBoundsOf(gBrowser.tabpanels);
        if (sr && sr.width > 0 && sr.height > 0) {
          lastSplitPanelsRect = { left: sr.left, top: sr.top, right: sr.right, bottom: sr.bottom };
          lastSplitPanelsWinSize = winSize;
        }
      }
    }

    // Keep .zia-pane-bar and --zia-pane-bg alive on containers that still belong
    // to a background split group so switching Single Tab <-> Split Tab never
    // changes .browserStack height (0px delta = zero webpage reflow / flicker!).
    for (const bar of gBrowser.tabpanels.querySelectorAll(".zia-pane-bar")) {
      const container = bar.closest(".browserSidebarContainer");
      if (!containers.includes(container) && !isContainerInAnySplit(container)) {
        bar.remove();
        container?.style.removeProperty("--zia-pane-bg");
      }
    }
    if (!inSplit) {
      clearWindowButtonsAttrs();
      restorePaneExtensions();
      const pt = document.getElementById("PersonalToolbar");
      const bmEnabled = !!pt && !pt.collapsed && pt.getAttribute("collapsed") !== "true" && !pt.hidden;
      clearSplitBookmarks(!bmEnabled);
      return;
    }

    let leftmost = null;
    for (const container of containers) {
      if (!container.querySelector(".zia-pane-bar")) {
        createPaneBar(container);
        colorPaneSoon(container, 0);
      }
      const rect = splitBoundsOf(container);
      if (!leftmost || rect.left < leftmost.rect.left - 1 || (Math.abs(rect.left - leftmost.rect.left) <= 1 && rect.top < leftmost.rect.top)) {
        leftmost = { container, rect };
      }
      updatePaneBar(container);
    }
    const focused = focusedSplitContainer(containers);
    for (const container of containers) {
      const bar = container.querySelector(".zia-pane-bar");
      if (bar) {
        const isFirst = container === leftmost?.container;
        const isFocused = container === focused;
        if (bar.hasAttribute("first") !== isFirst) {
          bar.toggleAttribute("first", isFirst);
        }
        if (bar.hasAttribute("active") !== isFocused) {
          bar.toggleAttribute("active", isFocused);
        }
      }
      const isFocused = container === focused;
      if (container.hasAttribute("data-zia-ess-peek-active") !== isFocused) {
        container.toggleAttribute("data-zia-ess-peek-active", isFocused);
      }
    }
    placeWindowButtons(containers);
    placeOpenedAddressBar(containers, focused);
    placePaneExtensions(containers, focused);
    placeSplitBookmarks(containers, focused);
  }

  function fastFocusSplitPanes(containersOverride = null) {
    if (gBrowser.tabpanels?.hasAttribute("zen-split-resizing")) {
      return;
    }
    const containers = containersOverride || splitContainers();
    if (containers.length < 2) {
      refreshPanes();
      return;
    }
    for (const c of containers) {
      if (!c.querySelector(".zia-pane-bar")) {
        refreshPanes();
        return;
      }
    }
    const focused = focusedSplitContainer(containers);
    for (const container of containers) {
      const isFocused = container === focused;
      const bar = container.querySelector(".zia-pane-bar");
      if (bar && bar.hasAttribute("active") !== isFocused) {
        bar.toggleAttribute("active", isFocused);
      }
      if (container.hasAttribute("data-zia-ess-peek-active") !== isFocused) {
        container.toggleAttribute("data-zia-ess-peek-active", isFocused);
      }
    }
    placeOpenedAddressBar(containers, focused);
    placePaneExtensions(containers, focused);
    placeSplitBookmarks(containers, focused, true);
  }

  const PANE_EXTENSION_ITEMS = "#nav-bar-customization-target > .unified-extensions-item";
  let movedExtensions = [];
  const extensionHomes = new Map();

  function placePaneExtensions(containers, focused = focusedSplitContainer(containers)) {
    if (root.getAttribute("zia-sidebar-extensions") === "true") {
      return;
    }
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

  const lastRootSplitVars = new Map();
  function setRootSplitVar(name, value) {
    if (lastRootSplitVars.get(name) === value) {
      return;
    }
    lastRootSplitVars.set(name, value);
    root.style.setProperty(name, value);
  }

  const lastUrlbarSplitVars = new Map();
  function setUrlbarSplitVar(urlbar, name, value) {
    if (!urlbar || lastUrlbarSplitVars.get(name) === value) {
      return;
    }
    lastUrlbarSplitVars.set(name, value);
    urlbar.style.setProperty(name, value);
  }

  function placeOpenedAddressBar(containers = splitContainers(), focused = focusedSplitContainer(containers)) {
    const bar = focused?.querySelector(".zia-pane-bar");
    const urlbar = gURLBar?.textbox || document.getElementById("urlbar");
    if (!bar || !urlbar) {
      return;
    }
    const rect = splitBoundsOf(bar);
    // Scope --zia-pane-url-* directly to #urlbar (never :root) so clicking
    // between split panes doesn't restyle all ~125k chrome nodes on large profiles.
    setUrlbarSplitVar(urlbar, "--zia-pane-url-left", `${Math.round(rect.left + 6)}px`);
    setUrlbarSplitVar(urlbar, "--zia-pane-url-top", `${Math.round(rect.top + 4)}px`);
    setUrlbarSplitVar(urlbar, "--zia-pane-url-width", `${Math.round(rect.width - 12)}px`);
    setUrlbarSplitVar(urlbar, "--zia-pane-url-bottom", `${Math.round(window.innerHeight - rect.bottom + 4)}px`);
  }

  // The window's buttons (minimise, maximise, close) at the end of the top-right pane's
  // toolbar: they're in the main toolbar, which a split hides (#524). Room is kept for them
  // there, and they're drawn over it.
  let lastBookmarksHost = null;
  let lastMeasuredBookmarksHeight = 31;
  let bookmarksResizeObserver = null;
  const observedBookmarksContainers = new Set();
  let lastBookmarksSnapshotSig = "";
  let cachedBookmarksSnapshot = null;
  let bookmarksItemsFrame = 0;
  const lastPtSplitVars = new Map();
  function setPtSplitVar(pt, name, value) {
    if (!pt || lastPtSplitVars.get(name) === value) {
      return;
    }
    lastPtSplitVars.set(name, value);
    pt.style.setProperty(name, value);
  }
  function clearPtSplitVars(pt) {
    if (pt) {
      for (const name of lastPtSplitVars.keys()) {
        pt.style.removeProperty(name);
      }
      pt.removeAttribute("zia-split-bookmarks-light");
      pt.removeAttribute("zia-split-bookmarks-transparent");
      pt.removeAttribute("zia-split-bookmarks-inactive");
    }
    lastPtSplitVars.clear();
  }

  function isChatPaneContainer(container) {
    if (!container) {
      return false;
    }
    const bar = container.querySelector(".zia-pane-bar");
    if (bar?.getAttribute("zia-chat-pane") === "true") {
      return true;
    }
    const browser = paneBrowser(container);
    return !!(browser && typeof isZiaChat === "function" && isZiaChat(browser.currentURI));
  }

  function clearRootSplitVar(name) {
    if (lastRootSplitVars.has(name)) {
      lastRootSplitVars.delete(name);
      root.style.removeProperty(name);
    }
  }

  function makeBmSvg(kind) {
    const svg = document.createElementNS(SVG_NS, "svg");
    svg.setAttribute("viewBox", "0 0 16 16");
    svg.setAttribute("aria-hidden", "true");
    svg.setAttribute("fill", "none");
    svg.setAttribute("stroke", "currentColor");
    svg.setAttribute("stroke-width", "1.4");
    svg.setAttribute("stroke-linecap", "round");
    svg.setAttribute("stroke-linejoin", "round");
    if (kind === "folder") {
      const path = document.createElementNS(SVG_NS, "path");
      path.setAttribute("d", "M2.2 4.3A1.3 1.3 0 0 1 3.5 3h2.8l1.4 1.5h4.8a1.3 1.3 0 0 1 1.3 1.3v6a1.3 1.3 0 0 1-1.3 1.3h-9A1.3 1.3 0 0 1 2.2 11.8z");
      svg.appendChild(path);
    } else if (kind === "import") {
      const p1 = document.createElementNS(SVG_NS, "path");
      p1.setAttribute("d", "M2.5 8h6.5m0 0-2.2-2.2M9 8l-2.2 2.2");
      const p2 = document.createElementNS(SVG_NS, "path");
      p2.setAttribute("d", "M6.5 4.2V3.3A1.3 1.3 0 0 1 7.8 2h4.4a1.3 1.3 0 0 1 1.3 1.3v9.4A1.3 1.3 0 0 1 12.2 14H7.8a1.3 1.3 0 0 1-1.3-1.3v-.9");
      svg.append(p1, p2);
    } else if (kind === "chevron") {
      const path = document.createElementNS(SVG_NS, "path");
      path.setAttribute("d", "M6 4.2 9.8 8 6 11.8");
      svg.appendChild(path);
    } else {
      const circle = document.createElementNS(SVG_NS, "circle");
      circle.setAttribute("cx", "8");
      circle.setAttribute("cy", "8");
      circle.setAttribute("r", "5.5");
      const line1 = document.createElementNS(SVG_NS, "path");
      line1.setAttribute("d", "M2.8 8h10.4M8 2.5c1.6 1.5 2.4 3.4 2.4 5.5S9.6 12 8 13.5C6.4 12 5.6 10.1 5.6 8S6.4 4 8 2.5z");
      svg.append(circle, line1);
    }
    return svg;
  }

  function snapshotBookmarksItems() {
    const pt = document.getElementById("PersonalToolbar");
    const items = [];
    if (!pt) {
      return { items, sig: "" };
    }
    const importBtn = pt.querySelector("#import-button");
    if (importBtn && !importBtn.hidden && !importBtn.collapsed && importBtn.getAttribute("hidden") !== "true") {
      const cs = getComputedStyle(importBtn);
      if (cs.display !== "none" && cs.visibility !== "collapse") {
        items.push({
          kind: "import",
          label: importBtn.label || importBtn.getAttribute("label") || "Import bookmarks\u2026",
          image: "chrome://browser/skin/import.svg",
        });
      }
    }
    const placesContainer = document.getElementById("PlacesToolbarItems");
    if (placesContainer) {
      let btnIdx = 0;
      for (const child of placesContainer.children) {
        const tag = child.localName;
        if (tag === "toolbarseparator") {
          items.push({ kind: "sep" });
          continue;
        }
        if (tag !== "toolbarbutton" || !child.classList.contains("bookmark-item")) {
          continue;
        }
        const idx = btnIdx++;
        if (child.hidden || child.collapsed || child.getAttribute("hidden") === "true") {
          continue;
        }
        const node = child._placesNode || null;
        const isFolder =
          child.getAttribute("container") === "true" ||
          child.getAttribute("type") === "menu" ||
          node?.type === 6;
        const label = (child.label || child.getAttribute("label") || node?.title || "").trim();
        const uri = (!isFolder && node?.uri) || "";
        const image = child.image || child.getAttribute("image") || "";
        const guid = node?.bookmarkGuid || "";
        items.push({
          kind: isFolder ? "folder" : "bookmark",
          label,
          uri,
          image,
          guid,
          index: idx,
        });
      }
    }
    const sig = items.map((it) => `${it.kind}|${it.label}|${it.image || ""}|${it.uri || ""}|${it.guid || ""}`).join("\n");
    return { items, sig };
  }

  function selectSplitPaneContainer(container) {
    if (!container) {
      return null;
    }
    const browser = paneBrowser(container);
    const tab = browser ? gBrowser.getTabForBrowser(browser) : null;
    if (container.hasAttribute("data-zia-ess-peek-pane")) {
      if (typeof focusEssentialPeek === "function") {
        focusEssentialPeek();
      }
    } else if (tab && tab.isConnected && !tab.closing) {
      if (typeof blurEssentialPeek === "function") {
        blurEssentialPeek();
      }
      gBrowser.selectedTab = tab;
    }
    return { browser, tab };
  }

  function openBookmarkFromMirror(container, item, event) {
    if (item.kind === "import") {
      document.getElementById("import-button")?.click();
      return;
    }
    if (item.kind === "folder") {
      selectSplitPaneContainer(container);
      requestAnimationFrame(() => {
        refreshPanes();
        requestAnimationFrame(() => {
          const places = document.getElementById("PlacesToolbarItems");
          const buttons = [...(places?.querySelectorAll(":scope > toolbarbutton.bookmark-item") || [])];
          const realBtn =
            (item.guid && buttons.find((b) => b._placesNode?.bookmarkGuid === item.guid)) ||
            buttons[item.index] ||
            null;
          if (realBtn && getComputedStyle(realBtn).visibility === "visible") {
            realBtn.open = true;
            if (!realBtn.open) {
              realBtn.click();
            }
          } else {
            const chev = document.getElementById("PlacesChevron");
            if (chev && !chev.collapsed) {
              chev.open = true;
              if (!chev.open) {
                chev.click();
              }
            }
          }
        });
      });
      return;
    }
    if (!item.uri) {
      return;
    }
    const middleOrMod = event.button === 1 || event.ctrlKey || event.metaKey;
    if (middleOrMod) {
      try {
        if (typeof openTrustedLinkIn === "function") {
          openTrustedLinkIn(item.uri, "tab");
        } else {
          gBrowser.addTrustedTab(item.uri);
        }
      } catch (err) {
        noteError("split bookmarks mirror: open in tab", err);
      }
      return;
    }
    const { browser } = selectSplitPaneContainer(container) || {};
    if (!browser) {
      return;
    }
    try {
      const principal = Services.scriptSecurityManager.getSystemPrincipal();
      if (typeof browser.loadURI === "function") {
        browser.loadURI(Services.io.newURI(item.uri), { triggeringPrincipal: principal });
      } else if (typeof openTrustedLinkIn === "function") {
        openTrustedLinkIn(item.uri, "current", { targetBrowser: browser });
      }
    } catch (err) {
      noteError("split bookmarks mirror: navigate", err);
    }
  }

  function layoutMirrorOverflow(mirror, force = false) {
    const track = mirror?.querySelector(".zia-bm-track");
    const chevron = mirror?.querySelector(".zia-bm-chevron");
    if (!track || !chevron) {
      return;
    }
    const avail = Math.round(track.clientWidth);
    const sig = mirror.dataset.bmSig || "";
    if (!force && mirror._lastAvailW === avail && mirror._lastOverflowSig === sig) {
      return;
    }
    mirror._lastAvailW = avail;
    mirror._lastOverflowSig = sig;
    const children = [...track.children];
    if (!children.length || avail <= 0) {
      chevron.hidden = true;
      return;
    }
    for (const el of children) {
      if (el.hidden) {
        el.hidden = false;
      }
    }
    if (!chevron.hidden) {
      chevron.hidden = true;
    }
    if (track.scrollWidth <= avail + 1) {
      return;
    }
    const trackRect = track.getBoundingClientRect();
    const maxRight = trackRect.left + Math.max(0, avail - 24);
    const rights = children.map((el) => el.getBoundingClientRect().right);
    chevron.hidden = false;
    for (let i = 0; i < children.length; i++) {
      const shouldHide = rights[i] > maxRight + 1;
      if (children[i].hidden !== shouldHide) {
        children[i].hidden = shouldHide;
      }
    }
  }

  function ensurePaneBookmarksMirror(container, snapshot) {
    const stack = container.querySelector(".browserStack");
    const holder = stack?.parentNode || container.querySelector(".browserContainer") || container;
    let mirror = holder.querySelector(":scope > .zia-pane-bookmarks-mirror");
    if (!mirror) {
      mirror = document.createElementNS(XHTML_NS, "div");
      mirror.className = "zia-pane-bookmarks-mirror";
      mirror.setAttribute("role", "toolbar");
      mirror.setAttribute("aria-label", "Bookmarks");
      const track = document.createElementNS(XHTML_NS, "div");
      track.className = "zia-bm-track";
      const chevron = document.createElementNS(XHTML_NS, "button");
      chevron.className = "zia-bm-chevron";
      chevron.setAttribute("title", "More bookmarks");
      chevron.setAttribute("aria-label", "More bookmarks");
      chevron.hidden = true;
      chevron.appendChild(makeBmSvg("chevron"));
      chevron.addEventListener("click", (event) => {
        event.stopPropagation();
        selectSplitPaneContainer(container);
        requestAnimationFrame(() => {
          refreshPanes();
          requestAnimationFrame(() => {
            const realChev = document.getElementById("PlacesChevron");
            if (realChev && !realChev.collapsed) {
              realChev.open = true;
              if (!realChev.open) {
                realChev.click();
              }
            }
          });
        });
      });
      mirror.append(track, chevron);
      mirror.addEventListener("mousedown", (event) => {
        if (event.button === 1) {
          event.preventDefault();
        }
      });
      const bar = holder.querySelector(":scope > .zia-pane-bar");
      if (bar?.nextSibling) {
        holder.insertBefore(mirror, bar.nextSibling);
      } else {
        holder.insertBefore(mirror, holder.firstChild);
      }
    }

    if (mirror.dataset.bmSig !== snapshot.sig) {
      mirror.dataset.bmSig = snapshot.sig;
      const track = mirror.querySelector(".zia-bm-track");
      track.textContent = "";
      for (const item of snapshot.items) {
        if (item.kind === "sep") {
          const sep = document.createElementNS(XHTML_NS, "span");
          sep.className = "zia-bm-sep";
          track.appendChild(sep);
          continue;
        }
        const btn = document.createElementNS(XHTML_NS, "button");
        btn.className = "zia-bm-item";
        if (item.kind === "folder") {
          btn.dataset.bmFolder = "true";
        }
        btn.setAttribute("title", item.uri ? `${item.label}\n${item.uri}` : item.label);
        if (item.image) {
          const img = document.createElementNS(XHTML_NS, "img");
          img.className = "zia-bm-icon";
          img.setAttribute("src", item.image);
          img.setAttribute("alt", "");
          img.addEventListener("error", () => {
            const svg = makeBmSvg(item.kind === "import" ? "import" : item.kind === "folder" ? "folder" : "globe");
            svg.classList.add("zia-bm-icon");
            img.replaceWith(svg);
          });
          btn.appendChild(img);
        } else {
          const svg = makeBmSvg(item.kind === "import" ? "import" : item.kind === "folder" ? "folder" : "globe");
          svg.classList.add("zia-bm-icon");
          btn.appendChild(svg);
        }
        if (item.label) {
          const span = document.createElementNS(XHTML_NS, "span");
          span.className = "zia-bm-label";
          span.textContent = item.label;
          btn.appendChild(span);
        }
        btn.addEventListener("click", (event) => {
          event.stopPropagation();
          openBookmarkFromMirror(container, item, event);
        });
        btn.addEventListener("auxclick", (event) => {
          if (event.button === 1) {
            event.stopPropagation();
            openBookmarkFromMirror(container, item, event);
          }
        });
        track.appendChild(btn);
      }
    }
    syncMirrorTheme(container, mirror);
    layoutMirrorOverflow(mirror);
    return mirror;
  }

  function syncMirrorTheme(container, mirrorOverride = null) {
    const mirror = mirrorOverride || container?.querySelector?.(".zia-pane-bookmarks-mirror");
    const bar = container?.querySelector?.(".zia-pane-bar");
    if (!mirror || !bar) {
      return;
    }
    const isNewTab = bar.getAttribute("zia-newtab-pane") === "true";
    const isLight = isNewTab ? root.hasAttribute("zia-light") : bar.hasAttribute("light");
    mirror.toggleAttribute("transparent", isNewTab);
    mirror.toggleAttribute("light", isLight);
    if (isNewTab) {
      mirror.style.setProperty("--zia-pane-bg", "transparent");
    } else {
      const paneBg = bar.style.getPropertyValue("--zia-pane-bg").trim() || getComputedStyle(bar).backgroundColor;
      if (paneBg) {
        mirror.style.setProperty("--zia-pane-bg", paneBg);
      }
    }
  }

  function clearSplitBookmarks(purgeMirrors = true) {
    lastBookmarksHost = null;
    if (purgeMirrors) {
      lastBookmarksSnapshotSig = "";
      cachedBookmarksSnapshot = null;
    }
    if (bookmarksResizeObserver) {
      for (const el of observedBookmarksContainers) {
        bookmarksResizeObserver.unobserve(el);
      }
      observedBookmarksContainers.clear();
    }
    const pt = document.getElementById("PersonalToolbar");
    if (pt) {
      if (pt.hasAttribute("zia-split-bookmarks")) {
        pt.removeAttribute("zia-split-bookmarks");
      }
      clearPtSplitVars(pt);
    }
    if (purgeMirrors) {
      gBrowser.tabpanels?.style?.removeProperty("--zia-split-bookmarks-height");
      for (const el of gBrowser.tabpanels?.querySelectorAll?.("[zia-pane-has-bookmarks], [zia-pane-bookmarks-host]") || []) {
        el.removeAttribute("zia-pane-has-bookmarks");
        el.removeAttribute("zia-pane-bookmarks-host");
      }
      for (const mirror of gBrowser.tabpanels?.querySelectorAll?.(".zia-pane-bookmarks-mirror") || []) {
        mirror.remove();
      }
    } else {
      // Switching away to a single tab: only clear unsplit containers; keep
      // [zia-pane-has-bookmarks] + mirrors on background split tabs so switching
      // back never shifts .browserStack margin-top or reflows the webpage.
      for (const el of gBrowser.tabpanels?.querySelectorAll?.("[zia-pane-has-bookmarks], [zia-pane-bookmarks-host]") || []) {
        if (!isContainerInAnySplit(el)) {
          el.removeAttribute("zia-pane-has-bookmarks");
          el.removeAttribute("zia-pane-bookmarks-host");
          el.querySelector(".zia-pane-bookmarks-mirror")?.remove();
        }
      }
    }
  }

  function syncSplitBookmarksTheme(host) {
    const pt = document.getElementById("PersonalToolbar");
    const bar = host?.querySelector?.(".zia-pane-bar");
    if (!pt || !bar) {
      return;
    }
    const isNewTab = bar.getAttribute("zia-newtab-pane") === "true";
    const isLight = isNewTab ? root.hasAttribute("zia-light") : bar.hasAttribute("light");
    if (pt.hasAttribute("zia-split-bookmarks-transparent") !== isNewTab) {
      pt.toggleAttribute("zia-split-bookmarks-transparent", isNewTab);
    }
    if (pt.hasAttribute("zia-split-bookmarks-light") !== isLight) {
      pt.toggleAttribute("zia-split-bookmarks-light", isLight);
    }
    if (isNewTab) {
      setPtSplitVar(pt, "--zia-split-bookmarks-bg", "transparent");
    } else {
      const paneBg = bar.style.getPropertyValue("--zia-pane-bg").trim() || getComputedStyle(bar).backgroundColor;
      if (paneBg) {
        setPtSplitVar(pt, "--zia-split-bookmarks-bg", paneBg);
      }
    }
  }

  function placeSplitBookmarks(containers = splitContainers(), focused = focusedSplitContainer(containers), focusOnly = false) {
    const pt = document.getElementById("PersonalToolbar");
    const enabled = !!pt && !pt.collapsed && pt.getAttribute("collapsed") !== "true" && !pt.hidden;
    if (!enabled || containers.length < 2) {
      clearSplitBookmarks(!enabled);
      return;
    }

    const nonChatContainers = containers.filter((c) => !isChatPaneContainer(c));

    // Active non-Chat pane hosts the real native #PersonalToolbar; every other
    // non-Chat split pane displays a pixel-matched clickable mirror so all non-Chat
    // split panes show the bookmarks bar simultaneously with zero layout jump on
    // focus switch. Chat panes never show a bookmarks bar.
    let host = null;
    if (focused && !isChatPaneContainer(focused)) {
      host = focused;
    } else if (lastBookmarksHost && nonChatContainers.includes(lastBookmarksHost)) {
      host = lastBookmarksHost;
    } else {
      host = nonChatContainers[0] || null;
    }

    const nonChatSet = new Set(nonChatContainers);
    if (!focusOnly) {
      for (const el of gBrowser.tabpanels?.querySelectorAll?.("[zia-pane-has-bookmarks], [zia-pane-bookmarks-host]") || []) {
        if (!nonChatSet.has(el) && !isContainerInAnySplit(el)) {
          el.removeAttribute("zia-pane-has-bookmarks");
          el.removeAttribute("zia-pane-bookmarks-host");
          el.querySelector(".zia-pane-bookmarks-mirror")?.remove();
        }
      }
    }
    for (const c of containers) {
      const wantsBm = nonChatSet.has(c);
      const isHost = c === host;
      if (c.hasAttribute("zia-pane-has-bookmarks") !== wantsBm) {
        c.toggleAttribute("zia-pane-has-bookmarks", wantsBm);
      }
      if (c.hasAttribute("zia-pane-bookmarks-host") !== isHost) {
        c.toggleAttribute("zia-pane-bookmarks-host", isHost);
      }
      if (!wantsBm) {
        c.querySelector(".zia-pane-bookmarks-mirror")?.remove();
      }
    }

    if (!focusOnly && bookmarksResizeObserver) {
      for (const el of [...observedBookmarksContainers]) {
        if (!nonChatSet.has(el)) {
          bookmarksResizeObserver.unobserve(el);
          observedBookmarksContainers.delete(el);
        }
      }
      for (const c of nonChatContainers) {
        if (!observedBookmarksContainers.has(c)) {
          bookmarksResizeObserver.observe(c);
          observedBookmarksContainers.add(c);
        }
      }
    }

    if (!host) {
      lastBookmarksHost = null;
      if (pt.getAttribute("zia-split-bookmarks") !== "hidden") {
        pt.setAttribute("zia-split-bookmarks", "hidden");
      }
      if (pt.hasAttribute("zia-split-bookmarks-inactive")) {
        pt.removeAttribute("zia-split-bookmarks-inactive");
      }
      return;
    }

    lastBookmarksHost = host;
    const bar = host.querySelector(".zia-pane-bar");
    const hostRect = splitBoundsOf(host);
    const barRect = bar ? splitBoundsOf(bar) : null;
    const atBottom = root.getAttribute("zia-urlbar-position") === "bottom";
    const refRect = barRect && barRect.width > 0 ? barRect : hostRect;
    const left = refRect.left;
    const width = refRect.width;
    const top = atBottom ? hostRect.top : barRect ? barRect.bottom : hostRect.top;
    if (width < 40) {
      if (pt.getAttribute("zia-split-bookmarks") !== "hidden") {
        pt.setAttribute("zia-split-bookmarks", "hidden");
      }
      return;
    }

    const ptRect = splitBoundsOf(pt);
    if (ptRect.height >= 18 && ptRect.height <= 48) {
      lastMeasuredBookmarksHeight = ptRect.height;
    }
    const measuredH = lastMeasuredBookmarksHeight;
    const hVal = `${measuredH.toFixed(2)}px`;

    setPtSplitVar(pt, "--zia-split-bookmarks-left", `${left.toFixed(2)}px`);
    setPtSplitVar(pt, "--zia-split-bookmarks-top", `${top.toFixed(2)}px`);
    setPtSplitVar(pt, "--zia-split-bookmarks-width", `${width.toFixed(2)}px`);
    if (gBrowser.tabpanels && gBrowser.tabpanels.style.getPropertyValue("--zia-split-bookmarks-height") !== hVal) {
      gBrowser.tabpanels.style.setProperty("--zia-split-bookmarks-height", hVal);
    }
    syncSplitBookmarksTheme(host);
    if (pt.getAttribute("zia-split-bookmarks") !== "docked") {
      pt.setAttribute("zia-split-bookmarks", "docked");
    }
    const isInactive = host !== focused;
    if (pt.hasAttribute("zia-split-bookmarks-inactive") !== isInactive) {
      pt.toggleAttribute("zia-split-bookmarks-inactive", isInactive);
    }

    if (focusOnly && cachedBookmarksSnapshot) {
      return;
    }
    const snapshot = cachedBookmarksSnapshot || (cachedBookmarksSnapshot = snapshotBookmarksItems());
    lastBookmarksSnapshotSig = snapshot.sig;
    for (const c of nonChatContainers) {
      ensurePaneBookmarksMirror(c, snapshot);
    }
  }

  const lastBtnSplitVars = new Map();
  function setBtnSplitVar(el, name, value) {
    const key = `${el?.id || ""}|${name}`;
    if (!el || lastBtnSplitVars.get(key) === value) {
      return;
    }
    lastBtnSplitVars.set(key, value);
    el.style.setProperty(name, value);
  }

  function placeWindowButtons(containers) {
    let corner = null;
    for (const container of containers) {
      const bar = container.querySelector(".zia-pane-bar");
      const rect = bar ? splitBoundsOf(bar) : null;
      if (rect && (!corner || rect.top < corner.rect.top - 1 || (Math.abs(rect.top - corner.rect.top) <= 1 && rect.right > corner.rect.right))) {
        corner = { bar, rect };
      }
    }
    const navBar = document.getElementById("nav-bar");
    const appWrapper = document.getElementById("zen-appcontent-wrapper");
    const box = navBar?.querySelector(".titlebar-buttonbox-container");
    const width = box ? splitBoundsOf(box).width : 0;
    if (!corner || !width) {
      clearWindowButtonsAttrs();
      return;
    }
    for (const container of containers) {
      const bar = container.querySelector(".zia-pane-bar");
      if (bar) {
        const shouldHave = bar === corner.bar;
        if (bar.hasAttribute("window-buttons") !== shouldHave) {
          bar.toggleAttribute("window-buttons", shouldHave);
        }
      }
    }
    const isLight = corner.bar.hasAttribute("light");
    for (const el of [appWrapper, navBar]) {
      if (!el) {
        continue;
      }
      if (el.getAttribute("zia-window-buttons") !== "true") {
        el.setAttribute("zia-window-buttons", "true");
      }
      if (el.hasAttribute("zia-window-buttons-light") !== isLight) {
        el.toggleAttribute("zia-window-buttons-light", isLight);
      }
    }
    setBtnSplitVar(navBar, "--zia-split-buttons-top", `${Math.round(corner.rect.top)}px`);
    setBtnSplitVar(navBar, "--zia-split-buttons-right", `${Math.round(window.innerWidth - corner.rect.right)}px`);
    setBtnSplitVar(gBrowser.tabpanels, "--zia-split-buttons-width", `${Math.ceil(width)}px`);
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
      attributeFilter: ["zen-split-view", "zen-split", "data-zia-ess-peek", "data-zia-ess-peek-pane"],
    });
    window.addEventListener("ZenViewSplitter:SplitViewActivated", () => {
      refreshPanes();
    });
    window.addEventListener("ZenViewSplitter:SplitViewDeactivated", () => {
      refreshPanes();
    });
    gBrowser.tabContainer.addEventListener("TabSelect", () => {
      const containers = splitContainers();
      const wantSplit = containers.length > 1;
      if (wantSplit && isZiaSplitActive()) {
        fastFocusSplitPanes(containers);
      } else if (wantSplit !== isZiaSplitActive()) {
        // Transitioning Single Tab <-> Split Tab (or Ess Peek): sync immediately in
        // the same frame so chrome and split bars never lag 1 frame behind deck switch.
        refreshPanes();
      }
    });
    window.addEventListener("beforecustomization", () => {
      restorePaneExtensions();
      clearSplitBookmarks(true);
    });
    window.addEventListener("aftercustomization", schedulePanes);
    const pt = document.getElementById("PersonalToolbar");
    if (pt) {
      new MutationObserver(schedulePanes).observe(pt, {
        attributes: true,
        attributeFilter: ["collapsed", "hidden"],
      });
    }
    const placesItems = document.getElementById("PlacesToolbarItems");
    if (placesItems) {
      new MutationObserver(() => {
        if (!isZiaSplitActive() || bookmarksItemsFrame) {
          return;
        }
        bookmarksItemsFrame = requestAnimationFrame(() => {
          bookmarksItemsFrame = 0;
          if (!isZiaSplitActive()) {
            return;
          }
          const snap = snapshotBookmarksItems();
          cachedBookmarksSnapshot = snap;
          if (snap.sig !== lastBookmarksSnapshotSig) {
            lastBookmarksSnapshotSig = snap.sig;
            for (const c of splitContainers()) {
              if (c.hasAttribute("zia-pane-has-bookmarks")) {
                ensurePaneBookmarksMirror(c, snap);
              }
            }
          }
        });
      }).observe(placesItems, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ["label", "image", "hidden", "collapsed"],
      });
    }
    if (typeof ResizeObserver === "function") {
      bookmarksResizeObserver = new ResizeObserver(() => {
        if (!isZiaSplitActive()) {
          return;
        }
        if (panels.hasAttribute("zen-split-resizing")) {
          for (const m of panels.querySelectorAll(".zia-pane-bookmarks-mirror")) {
            layoutMirrorOverflow(m);
          }
          return;
        }
        schedulePanes();
      });
      if (pt) {
        bookmarksResizeObserver.observe(pt);
      }
      const appWrapper = document.getElementById("zen-appcontent-wrapper");
      if (appWrapper) {
        bookmarksResizeObserver.observe(appWrapper);
      }
    }
    gBrowser.tabContainer.addEventListener("TabAttrModified", (event) => {
      const container = paneOfBrowser(event.target.linkedBrowser);
      if (container) {
        updatePaneBar(container);
      }
    });
    window.addEventListener("resize", () => {
      if (!panels.hasAttribute("zen-split-resizing")) {
        schedulePanes();
      }
    });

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

    const splitter = window.gZenViewSplitter;
    if (splitter && typeof splitter.unsplitCurrentView === "function" && !splitter.__ziaUnsplitWrapped) {
      splitter.__ziaUnsplitWrapped = true;
      const origUnsplit = splitter.unsplitCurrentView.bind(splitter);
      splitter.unsplitCurrentView = function (...args) {
        const activeTab = gBrowser.selectedTab;
        if (!inAnimatedUnsplit && activeTab?.group?.hasAttribute?.("split-view-group")) {
          let result;
          animateSidebarUnsplit(activeTab, () => {
            result = origUnsplit(...args);
          });
          return result;
        }
        return origUnsplit(...args);
      };
    }
    if (splitter && typeof splitter.splitTabs === "function" && !splitter.__ziaSplitWrapped) {
      splitter.__ziaSplitWrapped = true;
      const origSplitTabs = splitter.splitTabs.bind(splitter);
      splitter.splitTabs = function (tabs, ...rest) {
        if (inAnimatedUnsplit || splitter._sessionRestoring || !Array.isArray(tabs) || tabs.length < 2) {
          return origSplitTabs(tabs, ...rest);
        }
        inAnimatedUnsplit = true;
        try {
          const ws =
            window.gZenWorkspaces?.activeWorkspaceElement ||
            document.querySelector("zen-workspace[active]") ||
            document.getElementById("tabbrowser-tabs");
          const visibleBefore = visibleSidebarRowsIn(ws);
          const fromMap = new Map();
          for (const el of visibleBefore) {
            fromMap.set(el, el.getBoundingClientRect().top);
          }
          const anchorTab = tabs.find((t) => t?.isConnected && !t.hasAttribute?.("zen-essential"));
          const anchorNode = anchorTab?.group?.hasAttribute?.("split-view-group") ? anchorTab.group : anchorTab;
          const anchorTop = anchorNode ? fromMap.get(anchorNode) ?? anchorNode.getBoundingClientRect().top : null;

          const result = origSplitTabs(tabs, ...rest);

          const groupTab = (result?.tabs || tabs).find((t) => t?.group?.hasAttribute?.("split-view-group"));
          const newGroup = groupTab?.group || null;
          if (newGroup && !fromMap.has(newGroup) && anchorTop != null) {
            fromMap.set(newGroup, anchorTop);
          }
          if (fromMap.size) {
            flipSidebarRowNodes(fromMap, newGroup ? [newGroup] : []);
          }
          return result;
        } finally {
          inAnimatedUnsplit = false;
        }
      };
    }

    schedulePanes();
  }

