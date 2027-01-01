(() => {
  "use strict";

  const root = document.documentElement;
  const backdropCanvas = document.getElementById("backdrop-canvas");
  const feedEl = document.getElementById("chat-feed");
  const setupEl = document.getElementById("chat-setup");
  const setupIconsEl = document.getElementById("setup-icons");
  const setupGridEl = document.getElementById("setup-grid");
  const setupInstallEl = document.getElementById("setup-install");
  const setupInstallCmdEl = document.getElementById("setup-install-cmd");
  const setupInstallCopyBtn = document.getElementById("setup-install-copy");
  const setupInstallRecheckBtn = document.getElementById("setup-install-recheck");
  const setupContinueBtn = document.getElementById("setup-continue-btn");
  const emptyEl = document.getElementById("chat-empty");
  const composerDockEl = document.getElementById("composer-dock");
  const contextIconsEl = document.getElementById("context-icons");
  const emptyTitleEl = document.getElementById("empty-title");
  const composerEl = document.getElementById("composer");
  const inputEl = document.getElementById("chat-input");
  const attachmentsEl = document.getElementById("attachments");
  const fileInputEl = document.getElementById("chat-file-input");
  const attachBtn = document.getElementById("attach-btn");
  const visionBtn = document.getElementById("vision-btn");
  const sendBtn = document.getElementById("send-btn");
  const sandboxBtn = document.getElementById("sandbox-btn");
  const sandboxLabel = document.getElementById("sandbox-label");
  const historyBtn = document.getElementById("history-btn");
  const historyPopoverEl = document.getElementById("history-popover");
  const hpSearchEl = document.getElementById("hp-search");
  const hpListEl = document.getElementById("hp-list");
  const hpFooterEl = document.getElementById("hp-footer");
  const hpCountEl = document.getElementById("hp-count");
  const hpClearBtn = document.getElementById("hp-clear-btn");
  const newChatBtn = document.getElementById("new-chat-btn");
  const contextPickerEl = document.getElementById("context-picker");
  const cpSearchEl = document.getElementById("cp-search");
  const cpListEl = document.getElementById("cp-list");

  const composerSweep = document.getElementById("composer-sweep");
  const sweepBloomRect = document.getElementById("sweep-bloom-rect");
  const sweepRimRect = document.getElementById("sweep-rim-rect");
  const sweepRimL = document.getElementById("sweep-rim-l");
  const sweepRimR = document.getElementById("sweep-rim-r");
  const sweepBloomL = document.getElementById("sweep-bloom-l");
  const sweepBloomR = document.getElementById("sweep-bloom-r");

  const SVG_NS = "http://www.w3.org/2000/svg";
  const SWEEP_DURATION_MS = 560;

  let sweepEnabled = true;
  let sweepPlayed = false;
  let sweepRaf = 0;
  let sweepGeom = null;
  let visionEnabled = false;
  let attachedImages = []; // [{ id, name, mimeType, base64, objectUrl }]
  let attachedTabs = new Map(); // tabKey -> { key, title, url, host, icon }
  let autoAttachedSiblingKey = null;
  let dismissedSiblingKeys = new Set();
  let pickerShowAllTabs = false;
  let pickerShowAllDomains = false;
  let chatContext = {
    siblingTitle: "",
    siblingUrl: "",
    siblingTab: null,
    workspaceIcons: [],
    groups: [],
    tabs: [],
    domains: [],
  };
  let agyStatus = {
    sandboxDir: "",
    sandboxName: "zia-chat-sandbox",
    provider: "",
    activeProvider: "antigravity",
    providerName: "Antigravity",
    model: "",
    setupRequired: false,
    providers: [],
    agyFound: true,
    connected: false,
  };
  let selectedSetupProvider = "";
  let wasShowingSetup = false;
  let messages = []; // [{ promptText, tabs, images, responseText, note, isError, ts }]
  let currentThreadId = "";
  let currentThreadTitle = "";
  let currentThreadCreatedAt = 0;
  let needsHistoryReplay = false;
  let historyThreads = [];
  let clearArmedTimer = 0;
  let reqSeq = 0;
  let activeTurn = null; // { requestId, promptText, tabKeys, images, bodyEl, noteEl, actionsEl, authRowEl, responseText, hasChunk, record }
  const turnsById = new Map();

  function svgIcon(paths, size = 14) {
    const svg = document.createElementNS(SVG_NS, "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("width", String(size));
    svg.setAttribute("height", String(size));
    svg.setAttribute("fill", "none");
    svg.setAttribute("stroke", "currentColor");
    svg.setAttribute("stroke-width", "1.8");
    svg.setAttribute("stroke-linecap", "round");
    svg.setAttribute("stroke-linejoin", "round");
    svg.setAttribute("aria-hidden", "true");
    for (const d of paths) {
      const p = document.createElementNS(SVG_NS, "path");
      p.setAttribute("d", d);
      svg.append(p);
    }
    return svg;
  }

  /* ---------- Composer border sweep (reused from newtab.js) ---------- */
  function sampleHalfPerimeter(w, h, r, side, t) {
    const halfW = w / 2;
    const flatH = Math.max(0, halfW - r);
    const flatV = Math.max(0, h - 2 * r);
    const arc = (Math.PI / 2) * r;
    const total = flatH + arc + flatV + arc + flatH;
    let d = Math.max(0, Math.min(1, t)) * total;
    const s = side < 0 ? -1 : 1;

    if (d <= flatH) {
      return { x: halfW + s * d, y: h, angle: side < 0 ? 180 : 0 };
    }
    d -= flatH;
    if (d <= arc) {
      const a = r > 0 ? d / r : 0;
      return {
        x: halfW + s * (flatH + r * Math.sin(a)),
        y: h - r + r * Math.cos(a),
        angle: side < 0 ? 180 + (a * 180) / Math.PI : (-a * 180) / Math.PI,
      };
    }
    d -= arc;
    if (d <= flatV) {
      return { x: side < 0 ? 0 : w, y: h - r - d, angle: -90 };
    }
    d -= flatV;
    if (d <= arc) {
      const a = r > 0 ? d / r : 0;
      return {
        x: halfW + s * (flatH + r * Math.cos(a)),
        y: r - r * Math.sin(a),
        angle: side < 0 ? 270 + (a * 180) / Math.PI : -90 - (a * 180) / Math.PI,
      };
    }
    d -= arc;
    return { x: halfW + s * Math.max(0, flatH - d), y: 0, angle: side < 0 ? 0 : 180 };
  }

  function setSpot(el, x, y, angleDeg) {
    if (el) {
      el.setAttribute("transform", `translate(${x.toFixed(2)} ${y.toFixed(2)}) rotate(${angleDeg.toFixed(2)})`);
    }
  }

  function stopComposerSweep() {
    if (sweepRaf) {
      cancelAnimationFrame(sweepRaf);
      sweepRaf = 0;
    }
    if (composerSweep) {
      composerSweep.classList.remove("sweeping");
      composerSweep.style.opacity = "0";
    }
  }

  function syncSweepGeom() {
    if (!composerEl || !composerSweep || !sweepBloomRect || !sweepRimRect) {
      return null;
    }
    const w = Math.round(composerEl.offsetWidth);
    const h = Math.round(composerEl.offsetHeight);
    if (w < 40 || h < 40) {
      return null;
    }
    if (sweepGeom && sweepGeom.w === w && sweepGeom.h === h) {
      return sweepGeom;
    }
    const r = Math.min(19.5, (h - 1) / 2, (w - 1) / 2);
    composerSweep.setAttribute("viewBox", `0 0 ${w} ${h}`);
    for (const maskId of ["chat-sweep-rim-mask", "chat-sweep-bloom-mask"]) {
      const mask = document.getElementById(maskId);
      if (mask) {
        mask.setAttribute("x", "-40");
        mask.setAttribute("y", "-40");
        mask.setAttribute("width", String(w + 80));
        mask.setAttribute("height", String(h + 80));
      }
    }
    for (const rect of [sweepBloomRect, sweepRimRect]) {
      rect.setAttribute("x", "0.5");
      rect.setAttribute("y", "0.5");
      rect.setAttribute("width", String(w - 1));
      rect.setAttribute("height", String(h - 1));
      rect.setAttribute("rx", String(r));
      rect.setAttribute("ry", String(r));
    }
    sweepGeom = { w, h, r };
    return sweepGeom;
  }

  function playComposerSweep() {
    if (
      sweepPlayed ||
      !sweepEnabled ||
      !composerSweep ||
      window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches
    ) {
      return;
    }
    const geom = syncSweepGeom();
    if (!geom) {
      return;
    }
    sweepPlayed = true;
    composerSweep.classList.add("sweeping");
    const t0 = performance.now();
    const step = (now) => {
      const raw = Math.min(1, (now - t0) / SWEEP_DURATION_MS);
      const eased = raw < 0.5 ? 2 * raw * raw : 1 - Math.pow(-2 * raw + 2, 2) / 2;
      const g = syncSweepGeom() || geom;
      const left = sampleHalfPerimeter(g.w, g.h, g.r, -1, eased);
      const right = sampleHalfPerimeter(g.w, g.h, g.r, 1, eased);
      setSpot(sweepRimL, left.x, left.y, left.angle);
      setSpot(sweepBloomL, left.x, left.y, left.angle);
      setSpot(sweepRimR, right.x, right.y, right.angle);
      setSpot(sweepBloomR, right.x, right.y, right.angle);
      let alpha = 1;
      if (raw < 0.14) alpha = raw / 0.14;
      else if (raw > 0.78) alpha = Math.max(0, (1 - raw) / 0.22);
      composerSweep.style.opacity = alpha.toFixed(3);
      if (raw < 1) {
        sweepRaf = requestAnimationFrame(step);
      } else {
        stopComposerSweep();
      }
    };
    sweepRaf = requestAnimationFrame(step);
  }

  /* ---------- Theme & workspace context ---------- */
  let lastThemeJson = "";
  let lastContextJson = "";
  let backdropState = {
    spaceA: "#24252c",
    bgBase: "#1f2026",
    spaceB: "#1a1b20",
    accentARgb: "143, 149, 163",
    accentBRgb: "143, 149, 163",
    opacity: 0.78,
  };

  function paintBackdrop() {
    if (!backdropCanvas) {
      return;
    }
    const ctx = backdropCanvas.getContext("2d");
    if (!ctx) {
      return;
    }
    const w = backdropCanvas.width;
    const h = backdropCanvas.height;
    ctx.clearRect(0, 0, w, h);
    ctx.save();
    ctx.globalAlpha = Math.max(0, Math.min(1, backdropState.opacity));

    const lin = ctx.createLinearGradient(0, 0, 0, h);
    lin.addColorStop(0, backdropState.spaceA);
    lin.addColorStop(0.56, backdropState.bgBase);
    lin.addColorStop(1, backdropState.spaceB);
    ctx.fillStyle = lin;
    ctx.fillRect(0, 0, w, h);

    const drawGlow = (cx, cy, rx, ry, rgb, alpha, stop) => {
      ctx.save();
      ctx.translate(cx * w, cy * h);
      ctx.scale(rx * w, ry * h);
      const grad = ctx.createRadialGradient(0, 0, 0, 0, 0, 1);
      grad.addColorStop(0, `rgba(${rgb}, ${alpha})`);
      grad.addColorStop(stop, `rgba(${rgb}, 0)`);
      grad.addColorStop(1, `rgba(${rgb}, 0)`);
      ctx.fillStyle = grad;
      ctx.fillRect(-1, -1, 2, 2);
      ctx.restore();
    };
    drawGlow(0.18, 0.48, 0.56, 0.48, backdropState.accentARgb, 0.055, 0.72);
    drawGlow(0.84, 0.72, 0.52, 0.46, backdropState.accentBRgb, 0.045, 0.74);
    ctx.restore();
  }

  function applyTheme(theme) {
    if (!theme || typeof theme !== "object") {
      return;
    }
    const nextJson = JSON.stringify(theme);
    if (nextJson === lastThemeJson) {
      return;
    }
    lastThemeJson = nextJson;
    root.dataset.theme = theme.light ? "light" : "dark";
    if (theme.accent) root.style.setProperty("--nt-accent", theme.accent);
    if (theme.accentRgb) root.style.setProperty("--nt-accent-rgb", theme.accentRgb);
    if (theme.accentARgb) {
      root.style.setProperty("--nt-accent-a-rgb", theme.accentARgb);
      backdropState.accentARgb = theme.accentARgb;
    } else if (theme.accentRgb) {
      backdropState.accentARgb = theme.accentRgb;
    }
    if (theme.accentBRgb) {
      root.style.setProperty("--nt-accent-b-rgb", theme.accentBRgb);
      backdropState.accentBRgb = theme.accentBRgb;
    } else if (theme.accentRgb) {
      backdropState.accentBRgb = theme.accentRgb;
    }
    if (theme.bgBase) {
      root.style.setProperty("--nt-bg-base", theme.bgBase);
      backdropState.bgBase = theme.bgBase;
    }
    if (theme.spaceA) {
      root.style.setProperty("--nt-space-a", theme.spaceA);
      backdropState.spaceA = theme.spaceA;
    }
    if (theme.spaceB) {
      root.style.setProperty("--nt-space-b", theme.spaceB);
      backdropState.spaceB = theme.spaceB;
    }
    if (theme.cardBg) root.style.setProperty("--nt-card-bg", theme.cardBg);
    if (theme.cardBgFocus) root.style.setProperty("--nt-card-bg-focus", theme.cardBgFocus);
    if (typeof theme.backdropOpacity === "number" && Number.isFinite(theme.backdropOpacity)) {
      root.style.setProperty("--nt-backdrop-opacity", String(theme.backdropOpacity));
      backdropState.opacity = theme.backdropOpacity;
    } else {
      backdropState.opacity = theme.light ? 0.84 : 0.78;
    }
    if (typeof theme.sweepEnabled === "boolean") {
      sweepEnabled = theme.sweepEnabled;
    }
    paintBackdrop();
  }

  function applyContext(ctx) {
    if (!ctx || typeof ctx !== "object") {
      return;
    }
    const next = {
      siblingTitle: typeof ctx.siblingTitle === "string" ? ctx.siblingTitle.trim() : "",
      siblingUrl: typeof ctx.siblingUrl === "string" ? ctx.siblingUrl : "",
      siblingTab: ctx.siblingTab && typeof ctx.siblingTab === "object" ? ctx.siblingTab : null,
      workspaceIcons: Array.isArray(ctx.workspaceIcons) ? ctx.workspaceIcons : [],
      groups: Array.isArray(ctx.groups) ? ctx.groups : [],
      tabs: Array.isArray(ctx.tabs) ? ctx.tabs : [],
      domains: Array.isArray(ctx.domains) ? ctx.domains : [],
    };
    const nextJson = JSON.stringify(next);
    if (nextJson === lastContextJson) {
      return;
    }
    lastContextJson = nextJson;
    chatContext = next;

    // Sync metadata for any already-attached tabs and drop closed tabs
    const liveByKey = new Map(next.tabs.map((t) => [t.key, t]));
    if (next.siblingTab?.key) {
      liveByKey.set(next.siblingTab.key, next.siblingTab);
    }
    for (const [k] of [...attachedTabs]) {
      const fresh = liveByKey.get(k);
      if (fresh) {
        attachedTabs.set(k, fresh);
      } else {
        attachedTabs.delete(k);
      }
    }

    // Auto-attach the adjacent sibling webpage when opening Chat next to a tab
    const sib = next.siblingTab;
    if (sib?.key && !dismissedSiblingKeys.has(sib.key)) {
      if (autoAttachedSiblingKey && autoAttachedSiblingKey !== sib.key && attachedTabs.has(autoAttachedSiblingKey)) {
        attachedTabs.delete(autoAttachedSiblingKey);
      }
      if (!attachedTabs.has(sib.key)) {
        attachedTabs.set(sib.key, sib);
      }
      autoAttachedSiblingKey = sib.key;
    }

    renderEmptyState();
    renderAttachments();
    if (contextPickerEl && !contextPickerEl.hidden) {
      renderContextPicker();
    }
  }

  function renderEmptyState() {
    if (!emptyTitleEl || !contextIconsEl) {
      return;
    }
    emptyTitleEl.replaceChildren();
    if (chatContext.siblingTitle) {
      emptyTitleEl.append(document.createTextNode("Ask a question about "));
      const span = document.createElement("span");
      span.className = "tab-name";
      span.textContent = chatContext.siblingTitle;
      emptyTitleEl.append(span);
    } else {
      emptyTitleEl.textContent = "Ask a question";
    }

    contextIconsEl.replaceChildren();
    for (const iconUrl of chatContext.workspaceIcons.slice(0, 6)) {
      if (!iconUrl) continue;
      const tile = document.createElement("span");
      tile.className = "context-icon-tile";
      const img = document.createElement("img");
      img.alt = "";
      img.decoding = "async";
      img.src = iconUrl;
      img.addEventListener("error", () => tile.remove(), { once: true });
      tile.append(img);
      contextIconsEl.append(tile);
    }
  }

  /* ---------- Attachments (Tabs & Images) ---------- */
  const globeSvg = (size = 14) =>
    svgIcon(["M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20z", "M2 12h20", "M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z"], size);
  const folderSvg = (size = 14) =>
    svgIcon(["M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"], size);
  const imageSvg = (size = 14) =>
    svgIcon(["M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z", "m21 15-5-5L5 21"], size);
  const checkSvg = (size = 13) => svgIcon(["M20 6 9 17l-5-5"], size);
  const chevronRightSvg = (size = 13) => svgIcon(["m9 6 6 6-6 6"], size);

  function buildFaviconNode(iconUrl, fallbackFn = globeSvg) {
    if (!iconUrl) {
      return fallbackFn(14);
    }
    if (!/^(https?:|chrome:|resource:|data:|page-icon:|moz-icon:)/i.test(iconUrl)) {
      // Emoji or short glyph (e.g. Zen folder icon)
      const span = document.createElement("span");
      span.textContent = iconUrl;
      return span;
    }
    const img = document.createElement("img");
    img.alt = "";
    img.decoding = "async";
    img.src = iconUrl;
    img.addEventListener("error", () => img.replaceWith(fallbackFn(14)), { once: true });
    return img;
  }

  function renderAttachments() {
    attachmentsEl.replaceChildren();
    const hasAny = attachedTabs.size > 0 || attachedImages.length > 0;
    if (!hasAny) {
      attachmentsEl.hidden = true;
      updateSendState();
      return;
    }

    for (const [key, tab] of attachedTabs) {
      const chip = document.createElement("div");
      chip.className = "tab-chip";
      chip.title = `${tab.title}\n${tab.url}`;

      const iconWrap = document.createElement("span");
      iconWrap.className = "tab-chip-icon";
      iconWrap.append(buildFaviconNode(tab.icon, globeSvg));

      const meta = document.createElement("span");
      meta.className = "tab-chip-meta";
      const title = document.createElement("span");
      title.className = "tab-chip-title";
      title.textContent = tab.title || tab.host || "Tab";
      const host = document.createElement("span");
      host.className = "tab-chip-host";
      host.textContent = tab.host || tab.url || "";
      meta.append(title, host);

      const rm = document.createElement("button");
      rm.type = "button";
      rm.className = "tab-chip-remove";
      rm.textContent = "\u00d7";
      rm.setAttribute("aria-label", `Remove ${tab.title || "tab"}`);
      rm.addEventListener("click", () => {
        attachedTabs.delete(key);
        if (key === autoAttachedSiblingKey || key === chatContext.siblingTab?.key) {
          dismissedSiblingKeys.add(key);
        }
        renderAttachments();
        if (contextPickerEl && !contextPickerEl.hidden) {
          renderContextPicker();
        }
      });

      chip.append(iconWrap, meta, rm);
      attachmentsEl.append(chip);
    }

    const openPreviewForList = (list, startIndex) => {
      const items = list
        .filter((x) => x?.base64 && x?.mimeType)
        .map((x) => ({
          name: x.name || "image.png",
          mimeType: x.mimeType,
          dataUrl: `data:${x.mimeType};base64,${x.base64}`,
          meta: "today",
        }));
      if (!items.length) return;
      document.dispatchEvent(
        new CustomEvent("ZiaChat:PreviewImage", {
          detail: JSON.stringify({ items, index: Math.max(0, Math.min(items.length - 1, startIndex)) }),
        })
      );
    };

    attachedImages.forEach((att, idx) => {
      const chip = document.createElement("div");
      chip.className = "attachment-chip";
      chip.title = "Click to preview image";
      chip.addEventListener("click", (event) => {
        if (event.target.closest(".attachment-remove")) {
          return;
        }
        openPreviewForList(attachedImages, idx);
      });
      const img = document.createElement("img");
      img.className = "attachment-thumb";
      img.src = att.objectUrl;
      img.alt = "";
      const name = document.createElement("span");
      name.className = "attachment-name";
      name.textContent = att.name;
      const rm = document.createElement("button");
      rm.type = "button";
      rm.className = "attachment-remove";
      rm.textContent = "\u00d7";
      rm.setAttribute("aria-label", `Remove ${att.name}`);
      rm.addEventListener("click", () => {
        try {
          URL.revokeObjectURL(att.objectUrl);
        } catch {}
        attachedImages = attachedImages.filter((x) => x.id !== att.id);
        renderAttachments();
      });
      chip.append(img, name, rm);
      attachmentsEl.append(chip);
    });
    attachmentsEl.hidden = false;
    updateSendState();
  }

  function addImageBase64({ name = "snip.png", mimeType = "image/png", base64 = "" }) {
    if (!base64 || !mimeType?.startsWith("image/")) {
      return;
    }
    try {
      const bin = atob(base64);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) {
        bytes[i] = bin.charCodeAt(i);
      }
      const blob = new Blob([bytes], { type: mimeType });
      const objectUrl = URL.createObjectURL(blob);
      attachedImages.push({
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        name: name || "snip.png",
        mimeType,
        base64,
        objectUrl,
      });
      renderAttachments();
      inputEl.focus();
    } catch {}
  }

  function addImageFile(file) {
    if (!file || !file.type?.startsWith("image/") || file.size > 15 * 1024 * 1024) {
      return;
    }
    const objectUrl = URL.createObjectURL(file);
    const entry = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      name: file.name || "image.png",
      mimeType: file.type,
      base64: "",
      objectUrl,
    };
    attachedImages.push(entry);
    renderAttachments();

    const reader = new FileReader();
    reader.addEventListener("load", () => {
      const dataUrl = typeof reader.result === "string" ? reader.result : "";
      const comma = dataUrl.indexOf(",");
      if (comma >= 0) {
        entry.base64 = dataUrl.slice(comma + 1);
      }
    });
    reader.readAsDataURL(file);
  }

  /* ---------- Dia-style + Context Picker popover ---------- */
  function toggleTabKey(tab) {
    if (!tab?.key) {
      return;
    }
    if (attachedTabs.has(tab.key)) {
      attachedTabs.delete(tab.key);
      if (tab.key === chatContext.siblingTab?.key) {
        dismissedSiblingKeys.add(tab.key);
      }
    } else {
      dismissedSiblingKeys.delete(tab.key);
      attachedTabs.set(tab.key, tab);
    }
    renderAttachments();
    renderContextPicker();
  }

  function toggleTabSet(keys) {
    if (!Array.isArray(keys) || !keys.length) {
      return;
    }
    const byKey = new Map(chatContext.tabs.map((t) => [t.key, t]));
    const valid = keys.map((k) => byKey.get(k)).filter(Boolean);
    if (!valid.length) {
      return;
    }
    const allAttached = valid.every((t) => attachedTabs.has(t.key));
    if (allAttached) {
      for (const t of valid) {
        attachedTabs.delete(t.key);
        if (t.key === chatContext.siblingTab?.key) {
          dismissedSiblingKeys.add(t.key);
        }
      }
    } else {
      for (const t of valid) {
        dismissedSiblingKeys.delete(t.key);
        attachedTabs.set(t.key, t);
      }
    }
    renderAttachments();
    renderContextPicker();
  }

  function closeContextPicker() {
    if (!contextPickerEl || contextPickerEl.hidden) {
      return;
    }
    contextPickerEl.hidden = true;
    attachBtn?.setAttribute("aria-expanded", "false");
  }

  function openContextPicker() {
    if (!contextPickerEl) {
      return;
    }
    closeHistoryPopover();
    pickerShowAllTabs = false;
    pickerShowAllDomains = false;
    if (cpSearchEl) {
      cpSearchEl.value = "";
    }
    document.dispatchEvent(new CustomEvent("ZiaChat:GetSources"));
    contextPickerEl.hidden = false;
    attachBtn?.setAttribute("aria-expanded", "true");
    renderContextPicker();
    requestAnimationFrame(() => cpSearchEl?.focus());
  }

  function makePickerRow({ iconNode, label, countText = "", checked = false, onClick }) {
    const row = document.createElement("button");
    row.type = "button";
    row.className = "cp-row";
    row.setAttribute("role", "option");
    row.setAttribute("aria-selected", String(checked));

    const icon = document.createElement("span");
    icon.className = "cp-row-icon";
    icon.append(iconNode);

    const text = document.createElement("span");
    text.className = "cp-row-text";
    text.textContent = label;

    row.append(icon, text);
    if (countText) {
      const cnt = document.createElement("span");
      cnt.className = "cp-row-count";
      cnt.textContent = countText;
      row.append(cnt);
    }
    if (checked) {
      const chk = document.createElement("span");
      chk.className = "cp-row-check";
      chk.append(checkSvg(13));
      row.append(chk);
    }
    row.addEventListener("click", (event) => {
      event.stopPropagation();
      onClick();
    });
    return row;
  }

  function renderContextPicker() {
    if (!cpListEl) {
      return;
    }
    cpListEl.replaceChildren();
    const q = (cpSearchEl?.value || "").trim().toLowerCase();
    const matches = (str) => !q || String(str || "").toLowerCase().includes(q);

    // 1. Add image action row
    if (!q || "add image upload photo picture".includes(q)) {
      const imgRow = makePickerRow({
        iconNode: imageSvg(14),
        label: "Add image",
        onClick: () => {
          closeContextPicker();
          fileInputEl.click();
        },
      });
      imgRow.dataset.action = "add-image";
      cpListEl.append(imgRow);
    }

    // 2. GROUPS (Zen folders)
    const filteredGroups = (chatContext.groups || []).filter((g) => matches(g.name));
    if (filteredGroups.length) {
      const sep = document.createElement("div");
      sep.className = "cp-sep";
      const hdr = document.createElement("div");
      hdr.className = "cp-section-label";
      hdr.textContent = "Groups";
      cpListEl.append(sep, hdr);

      for (const grp of filteredGroups) {
        const allIn = grp.tabKeys.length > 0 && grp.tabKeys.every((k) => attachedTabs.has(k));
        cpListEl.append(
          makePickerRow({
            iconNode: buildFaviconNode(grp.icon, folderSvg),
            label: grp.name,
            countText: `(${grp.tabKeys.length})`,
            checked: allIn,
            onClick: () => toggleTabSet(grp.tabKeys),
          })
        );
      }
    }

    // 3. TABS
    const filteredTabs = (chatContext.tabs || []).filter((t) => matches(t.title) || matches(t.host) || matches(t.url));
    if (filteredTabs.length) {
      const sep = document.createElement("div");
      sep.className = "cp-sep";
      const hdr = document.createElement("div");
      hdr.className = "cp-section-label";
      hdr.textContent = "Tabs";
      cpListEl.append(sep, hdr);

      const tabLimit = q || pickerShowAllTabs ? filteredTabs.length : 5;
      for (const tab of filteredTabs.slice(0, tabLimit)) {
        cpListEl.append(
          makePickerRow({
            iconNode: buildFaviconNode(tab.icon, globeSvg),
            label: tab.title || tab.host || tab.url,
            checked: attachedTabs.has(tab.key),
            onClick: () => toggleTabKey(tab),
          })
        );
      }
      if (!q && !pickerShowAllTabs && filteredTabs.length > 5) {
        const more = document.createElement("button");
        more.type = "button";
        more.className = "cp-row cp-row-more";
        more.append(document.createTextNode("View more"), chevronRightSvg(13));
        more.addEventListener("click", (event) => {
          event.stopPropagation();
          pickerShowAllTabs = true;
          renderContextPicker();
        });
        cpListEl.append(more);
      }
    }

    // 4. All open tabs & per-domain groups
    const allTabs = chatContext.tabs || [];
    const filteredDomains = (chatContext.domains || []).filter((d) => matches(d.host));
    const showAllOpen = allTabs.length > 1 && (!q || "all open tabs".includes(q));
    if (showAllOpen || filteredDomains.length) {
      const sep = document.createElement("div");
      sep.className = "cp-sep";
      cpListEl.append(sep);

      if (showAllOpen) {
        const allKeys = allTabs.map((t) => t.key);
        const allIn = allKeys.every((k) => attachedTabs.has(k));
        cpListEl.append(
          makePickerRow({
            iconNode: globeSvg(14),
            label: "All open tabs",
            countText: `(${allTabs.length})`,
            checked: allIn,
            onClick: () => toggleTabSet(allKeys),
          })
        );
      }

      const domLimit = q || pickerShowAllDomains ? filteredDomains.length : 4;
      for (const dom of filteredDomains.slice(0, domLimit)) {
        const allIn = dom.tabKeys.every((k) => attachedTabs.has(k));
        cpListEl.append(
          makePickerRow({
            iconNode: buildFaviconNode(dom.icon, globeSvg),
            label: `All open ${dom.host} tabs`,
            countText: `(${dom.tabKeys.length})`,
            checked: allIn,
            onClick: () => toggleTabSet(dom.tabKeys),
          })
        );
      }
      if (!q && !pickerShowAllDomains && filteredDomains.length > 4) {
        const more = document.createElement("button");
        more.type = "button";
        more.className = "cp-row cp-row-more";
        more.append(document.createTextNode("View more"), chevronRightSvg(13));
        more.addEventListener("click", (event) => {
          event.stopPropagation();
          pickerShowAllDomains = true;
          renderContextPicker();
        });
        cpListEl.append(more);
      }
    }

    if (!cpListEl.childElementCount) {
      const empty = document.createElement("div");
      empty.className = "cp-empty";
      empty.textContent = "No matching tabs or folders";
      cpListEl.append(empty);
    }
  }

  /* ---------- Composer & messaging ---------- */
  function resizeInput() {
    inputEl.style.height = "auto";
    inputEl.style.height = `${Math.min(150, Math.max(30, inputEl.scrollHeight))}px`;
  }

  const sendArrowIcon = () => svgIcon(["M12 19V5", "m6 11 6-6 6 6"], 16);
  const stopSquareIcon = () => {
    const svg = document.createElementNS(SVG_NS, "svg");
    svg.setAttribute("viewBox", "0 0 16 16");
    svg.setAttribute("width", "16");
    svg.setAttribute("height", "16");
    svg.setAttribute("fill", "currentColor");
    svg.setAttribute("aria-hidden", "true");
    const rect = document.createElementNS(SVG_NS, "rect");
    rect.setAttribute("x", "3");
    rect.setAttribute("y", "3");
    rect.setAttribute("width", "10");
    rect.setAttribute("height", "10");
    rect.setAttribute("rx", "2");
    svg.append(rect);
    return svg;
  };

  function updateSendState() {
    const isStreaming = !!activeTurn;
    sendBtn.classList.toggle("is-streaming", isStreaming);
    if (isStreaming) {
      sendBtn.disabled = false;
      sendBtn.setAttribute("aria-label", "Stop generating");
      sendBtn.title = "Stop generating";
      sendBtn.replaceChildren(stopSquareIcon());
      return;
    }
    const canSend = !!inputEl.value.trim() || attachedImages.length > 0;
    sendBtn.disabled = !canSend;
    sendBtn.setAttribute("aria-label", "Send message");
    sendBtn.title = "Send message";
    sendBtn.replaceChildren(sendArrowIcon());
  }

  /* ---------- Agent logos & one-time setup onboarding ---------- */
  const DEFAULT_PROVIDERS = [
    { id: "claude", name: "Claude Code", found: false, installHint: "irm https://claude.ai/install.ps1 | iex" },
    { id: "codex", name: "Codex", found: false, installHint: "npm i -g @openai/codex" },
    { id: "antigravity", name: "Antigravity", found: false, installHint: "irm https://antigravity.google/cli/install.ps1 | iex" },
    { id: "opencode", name: "OpenCode", found: false, installHint: "npm i -g opencode-ai" },
  ];

  function makeAgentLogoSvg(id) {
    const img = document.createElement("img");
    img.alt = "";
    img.decoding = "async";
    img.draggable = false;
    const slug = ["claude", "codex", "antigravity", "opencode"].includes(id) ? id : "antigravity";
    img.src = `chrome://sine/content/zia/icons/agents/${slug}.svg`;
    return img;
  }

  function renderSetupOnboarding() {
    if (!setupEl || !setupGridEl || !setupIconsEl) {
      return;
    }
    const list = Array.isArray(agyStatus.providers) && agyStatus.providers.length
      ? agyStatus.providers
      : DEFAULT_PROVIDERS;

    if (!setupIconsEl.childElementCount) {
      for (const item of list) {
        const tile = document.createElement("span");
        tile.className = "context-icon-tile";
        tile.append(makeAgentLogoSvg(item.id));
        setupIconsEl.append(tile);
      }
    }

    if (!selectedSetupProvider || !list.some((p) => p.id === selectedSetupProvider)) {
      const firstInstalled = list.find((p) => p.found);
      selectedSetupProvider = firstInstalled ? firstInstalled.id : "";
    }

    setupGridEl.replaceChildren();
    for (const item of list) {
      const card = document.createElement("button");
      card.type = "button";
      card.className = "setup-card";
      card.dataset.provider = item.id;
      card.setAttribute("role", "radio");
      card.setAttribute("aria-checked", String(item.id === selectedSetupProvider));

      const iconBox = document.createElement("span");
      iconBox.className = "setup-card-icon";
      iconBox.append(makeAgentLogoSvg(item.id));

      const info = document.createElement("span");
      info.className = "setup-card-info";
      const nameEl = document.createElement("span");
      nameEl.className = "setup-card-name";
      nameEl.textContent = item.name;
      const statusEl = document.createElement("span");
      statusEl.className = item.found ? "setup-card-status is-ready" : "setup-card-status";
      const dot = document.createElement("span");
      dot.className = "setup-status-dot";
      statusEl.append(dot, document.createTextNode(item.found ? "Installed" : "Not installed"));
      info.append(nameEl, statusEl);

      card.append(iconBox, info);
      card.addEventListener("click", () => {
        selectedSetupProvider = item.id;
        renderSetupOnboarding();
      });
      card.addEventListener("dblclick", () => {
        selectedSetupProvider = item.id;
        commitSetupSelection();
      });
      setupGridEl.append(card);
    }

    const chosen = list.find((p) => p.id === selectedSetupProvider) || null;
    if (setupInstallEl && setupInstallCmdEl) {
      const showInstall = !!chosen && !chosen.found && !!chosen.installHint;
      setupInstallEl.hidden = !showInstall;
      if (showInstall) {
        setupInstallCmdEl.textContent = chosen.installHint;
      }
    }
    if (setupContinueBtn) {
      setupContinueBtn.disabled = !chosen;
      setupContinueBtn.textContent = chosen ? `Continue with ${chosen.name}` : "Continue";
    }
  }

  function commitSetupSelection() {
    if (!selectedSetupProvider) {
      return;
    }
    const chosenId = selectedSetupProvider;
    const list = Array.isArray(agyStatus.providers) && agyStatus.providers.length
      ? agyStatus.providers
      : DEFAULT_PROVIDERS;
    const chosen = list.find((p) => p.id === chosenId);
    agyStatus.provider = chosenId;
    agyStatus.activeProvider = chosenId;
    if (chosen?.name) {
      agyStatus.providerName = chosen.name;
    }
    agyStatus.setupRequired = false;
    document.dispatchEvent(new CustomEvent("ZiaChat:SetProvider", { detail: JSON.stringify({ provider: chosenId }) }));
    syncSetupView();
  }

  function syncSetupView() {
    const needsSetup = !!agyStatus.setupRequired && messages.length === 0;
    if (setupEl) {
      setupEl.hidden = !needsSetup;
    }
    if (emptyEl) {
      emptyEl.hidden = needsSetup || messages.length > 0;
    }
    if (composerDockEl) {
      composerDockEl.hidden = needsSetup;
    }
    if (needsSetup) {
      wasShowingSetup = true;
      renderSetupOnboarding();
    } else if (wasShowingSetup) {
      wasShowingSetup = false;
      if (document.visibilityState === "visible") {
        requestAnimationFrame(() => {
          inputEl.focus();
          if (!sweepPlayed) {
            playComposerSweep();
          }
        });
      }
    }
  }

  function applyStatus(status) {
    if (!status || typeof status !== "object") {
      return;
    }
    agyStatus = { ...agyStatus, ...status };
    if (sandboxLabel) {
      sandboxLabel.textContent = agyStatus.sandboxName || "Sandbox folder";
    }
    if (sandboxBtn) {
      const pathNote = agyStatus.sandboxDir ? `${agyStatus.sandboxDir}\n` : "";
      const agentName = agyStatus.providerName || "Agent";
      sandboxBtn.title = `${pathNote}${agentName} sandbox folder (no writes outside) — click to change`;
    }
    syncSetupView();
  }

  function notifyTitle(titleText) {
    const clean = (titleText || "").trim().slice(0, 64) || "New Chat";
    document.title = clean;
    document.dispatchEvent(new CustomEvent("ZiaChat:Title", { detail: JSON.stringify({ title: clean }) }));
  }

  function scrollFeedToBottom(force = false) {
    if (!feedEl) {
      return;
    }
    const nearBottom = feedEl.scrollHeight - feedEl.scrollTop - feedEl.clientHeight < 96;
    if (force || nearBottom) {
      feedEl.scrollTop = feedEl.scrollHeight;
    }
  }

  function persistCurrentThread() {
    if (!messages.length) {
      return;
    }
    const now = Date.now();
    if (!currentThreadId) {
      currentThreadId = `chat-${now.toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
      currentThreadCreatedAt = messages[0]?.ts || now;
    }
    const title = (currentThreadTitle || messages[0]?.promptText || "Image chat").trim().slice(0, 80) || "New Chat";
    currentThreadTitle = title;
    const thread = {
      id: currentThreadId,
      title,
      createdAt: currentThreadCreatedAt || now,
      updatedAt: now,
      turns: messages.map((m) => ({
        promptText: m.promptText || "",
        responseText: m.responseText || "",
        thoughtText: m.thoughtText || "",
        workedMs: Number(m.workedMs) || 0,
        note: m.note || "",
        isError: !!m.isError,
        tabs: (m.tabs || []).map((t) => ({
          title: t.title || "",
          url: t.url || "",
          host: t.host || "",
          icon: t.icon || "",
        })),
        images: (m.images || []).map((im) => ({
          name: im.name || "image",
          mimeType: im.mimeType || "",
        })),
        answerImages: Array.isArray(m.answerImages) ? m.answerImages : [],
        ts: m.ts || now,
      })),
    };
    document.dispatchEvent(new CustomEvent("ZiaChat:SaveThread", { detail: JSON.stringify({ thread }) }));
  }

  function formatMessageTime(ts) {
    try {
      return new Date(Number(ts) || Date.now()).toLocaleTimeString([], {
        hour: "numeric",
        minute: "2-digit",
      });
    } catch {
      return "";
    }
  }

  function formatWorkedDuration(ms) {
    const totalSec = Math.max(0, Math.round((Number(ms) || 0) / 1000));
    if (totalSec < 1) return "<1s";
    if (totalSec < 60) return `${totalSec}s`;
    const mins = Math.floor(totalSec / 60);
    const secs = totalSec % 60;
    return secs ? `${mins}m ${secs}s` : `${mins}m`;
  }

  function makeThinkingBubble() {
    const bubble = document.createElement("div");
    bubble.className = "msg-thinking-bubble";
    bubble.setAttribute("role", "status");
    bubble.setAttribute("aria-label", "Thinking");
    for (let i = 0; i < 3; i++) {
      const dot = document.createElement("span");
      dot.className = "msg-thinking-dot";
      bubble.append(dot);
    }
    return bubble;
  }

  function stopThoughtTimer(turnState) {
    if (turnState?.thoughtTimer) {
      clearInterval(turnState.thoughtTimer);
      turnState.thoughtTimer = 0;
    }
  }

  function finalizeTurnThinking(turnState) {
    if (!turnState || turnState.thinkingFinalized) {
      return;
    }
    turnState.thinkingFinalized = true;
    stopThoughtTimer(turnState);
    const elapsed = Math.max(0, Date.now() - (turnState.startedAt || Date.now()));
    turnState.workedMs = elapsed;
    if (turnState.record) {
      turnState.record.thoughtText = turnState.thoughtText || "";
      turnState.record.workedMs = elapsed;
    }
    turnState.setThoughtState?.({
      working: false,
      workedMs: elapsed,
      thoughtText: turnState.thoughtText || "",
    });
  }

  function sendPromptToHost(turnState) {
    activeTurn = turnState;
    turnsById.set(turnState.requestId, turnState);
    turnState.responseText = "";
    turnState.thoughtText = "";
    turnState.workedMs = 0;
    turnState.startedAt = Date.now();
    turnState.thinkingFinalized = false;
    turnState.hasChunk = false;
    turnState.bodyEl.replaceChildren(makeThinkingBubble());
    turnState.bodyEl.classList.add("is-pending");
    turnState.setThoughtState?.({ working: true, workedMs: 0, thoughtText: "" });
    stopThoughtTimer(turnState);
    turnState.thoughtTimer = setInterval(() => {
      if (turnState.hasChunk || turnState.thinkingFinalized) {
        stopThoughtTimer(turnState);
        return;
      }
      const elapsed = Date.now() - turnState.startedAt;
      if (elapsed >= 1200 || turnState.thoughtText) {
        turnState.setThoughtState?.({
          working: true,
          workedMs: elapsed,
          thoughtText: turnState.thoughtText || "",
        });
      }
    }, 500);
    turnState.noteEl.textContent = "";
    turnState.noteEl.classList.remove("is-error");
    turnState.noteEl.hidden = true;
    turnState.authRowEl.replaceChildren();
    turnState.authRowEl.hidden = true;
    turnState.actionsEl.hidden = true;
    updateSendState();

    const priorTurns = needsHistoryReplay
      ? messages
          .filter((m) => m !== turnState.record && (m.promptText || m.responseText))
          .slice(-12)
          .map((m) => ({ promptText: m.promptText || "", responseText: m.responseText || "" }))
      : [];
    needsHistoryReplay = false;

    document.dispatchEvent(
      new CustomEvent("ZiaChat:Prompt", {
        detail: JSON.stringify({
          requestId: turnState.requestId,
          text: turnState.promptText,
          tabKeys: turnState.tabKeys || [],
          priorTurns,
          images: (turnState.images || [])
            .filter((im) => im.base64 && im.mimeType)
            .map((im) => ({ name: im.name, mimeType: im.mimeType, base64: im.base64 })),
        }),
      })
    );
  }

  function rerunFromEditedTurn(record, nextText) {
    const clean = (nextText || "").trim();
    if (!clean) {
      return;
    }
    const idx = messages.indexOf(record);
    if (idx === -1) {
      return;
    }
    if (activeTurn?.renderRaf) {
      cancelAnimationFrame(activeTurn.renderRaf);
      activeTurn.renderRaf = 0;
    }
    if (activeTurn) {
      stopThoughtTimer(activeTurn);
      document.dispatchEvent(new CustomEvent("ZiaChat:Cancel"));
      activeTurn = null;
    }
    turnsById.clear();
    document.dispatchEvent(new CustomEvent("ZiaChat:NewSession"));

    messages = messages.slice(0, idx);
    while (feedEl.children.length > idx) {
      feedEl.lastElementChild?.remove();
    }
    needsHistoryReplay = messages.length > 0;
    if (idx === 0) {
      currentThreadTitle = clean.slice(0, 64);
      notifyTitle(currentThreadTitle);
    }
    const tabsForTurn = [...attachedTabs.values()];
    appendTurn(clean, [], tabsForTurn, visionEnabled);
  }

  function buildTurnElement({
    promptText,
    images = [],
    tabs = [],
    responseText = "",
    answerImages = [],
    thoughtText = "",
    workedMs = 0,
    note = "",
    isError = false,
    pending = false,
    ts = Date.now(),
    record = null,
  }) {
    const turn = document.createElement("div");
    turn.className = "msg-turn";

    const copySvg = (size = 13.5) =>
      svgIcon(["M8 8m0 2a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-8a2 2 0 0 1-2-2z", "M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"], size);
    const editSvg = (size = 13) =>
      svgIcon(["M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z"], size);

    // User bubble (right-aligned Dia accent pill)
    const userWrap = document.createElement("div");
    userWrap.className = "msg-user-wrap";
    if (tabs.length) {
      const ctxTags = document.createElement("div");
      ctxTags.className = "msg-context-tags";
      for (const tab of tabs.slice(0, 4)) {
        const tag = document.createElement("span");
        tag.className = "msg-context-tag";
        tag.textContent = tab.title || tab.host || "Tab";
        tag.title = tab.url || "";
        ctxTags.append(tag);
      }
      if (tabs.length > 4) {
        const extra = document.createElement("span");
        extra.className = "msg-context-tag";
        extra.textContent = `+${tabs.length - 4} more`;
        ctxTags.append(extra);
      }
      userWrap.append(ctxTags);
    }
    const liveImages = images.filter((im) => im?.objectUrl);
    const savedImageMeta = images.filter((im) => !im?.objectUrl && im?.name);
    if (liveImages.length) {
      const imgGrid = document.createElement("div");
      imgGrid.className = "msg-user-images";
      liveImages.forEach((att, idx) => {
        const im = document.createElement("img");
        im.src = att.objectUrl;
        im.alt = att.name || "";
        im.title = "Click to preview image";
        im.addEventListener("click", () => {
          const items = liveImages
            .filter((x) => x?.base64 && x?.mimeType)
            .map((x) => ({
              name: x.name || "image.png",
              mimeType: x.mimeType,
              dataUrl: `data:${x.mimeType};base64,${x.base64}`,
              meta: "today",
            }));
          if (!items.length) return;
          document.dispatchEvent(
            new CustomEvent("ZiaChat:PreviewImage", {
              detail: JSON.stringify({ items, index: Math.max(0, Math.min(items.length - 1, idx)) }),
            })
          );
        });
        imgGrid.append(im);
      });
      userWrap.append(imgGrid);
    } else if (savedImageMeta.length) {
      const imgTags = document.createElement("div");
      imgTags.className = "msg-context-tags";
      for (const att of savedImageMeta.slice(0, 4)) {
        const tag = document.createElement("span");
        tag.className = "msg-context-tag";
        tag.textContent = att.name;
        imgTags.append(tag);
      }
      userWrap.append(imgTags);
    }
    let bubbleEl = null;
    if (promptText) {
      bubbleEl = document.createElement("div");
      bubbleEl.className = "msg-user-bubble";
      bubbleEl.textContent = promptText;
      userWrap.append(bubbleEl);
    }

    // Hover info row under user message: timestamp + copy + edit (matches Dia)
    const userMeta = document.createElement("div");
    userMeta.className = "msg-user-meta";
    const timeEl = document.createElement("span");
    timeEl.className = "msg-user-time";
    timeEl.textContent = formatMessageTime(ts);
    userMeta.append(timeEl);

    if (promptText) {
      const userCopyBtn = document.createElement("button");
      userCopyBtn.type = "button";
      userCopyBtn.className = "msg-user-meta-btn";
      userCopyBtn.title = "Copy message";
      userCopyBtn.setAttribute("aria-label", "Copy message");
      userCopyBtn.append(copySvg(12.5));
      userCopyBtn.addEventListener("click", () => {
        navigator.clipboard?.writeText(promptText).catch(() => {});
        userCopyBtn.replaceChildren(svgIcon(["M20 6 9 17l-5-5"], 12.5));
        setTimeout(() => userCopyBtn.replaceChildren(copySvg(12.5)), 1200);
      });
      userMeta.append(userCopyBtn);

      if (record) {
        const userEditBtn = document.createElement("button");
        userEditBtn.type = "button";
        userEditBtn.className = "msg-user-meta-btn";
        userEditBtn.title = "Edit message";
        userEditBtn.setAttribute("aria-label", "Edit message");
        userEditBtn.append(editSvg(12.5));
        userEditBtn.addEventListener("click", () => {
          if (!bubbleEl || userWrap.querySelector(".msg-edit-box")) {
            return;
          }
          bubbleEl.hidden = true;
          userMeta.hidden = true;
          const editBox = document.createElement("div");
          editBox.className = "msg-edit-box";
          const ta = document.createElement("textarea");
          ta.className = "msg-edit-input";
          ta.value = promptText;
          ta.rows = Math.min(6, Math.max(1, promptText.split("\n").length));
          const editActions = document.createElement("div");
          editActions.className = "msg-edit-actions";
          const cancelBtn = document.createElement("button");
          cancelBtn.type = "button";
          cancelBtn.className = "msg-edit-btn";
          cancelBtn.textContent = "Cancel";
          const saveBtn = document.createElement("button");
          saveBtn.type = "button";
          saveBtn.className = "msg-edit-btn is-primary";
          saveBtn.textContent = "Send";
          const closeEditor = () => {
            editBox.remove();
            bubbleEl.hidden = false;
            userMeta.hidden = false;
          };
          const commitEdit = () => {
            const next = ta.value.trim();
            if (!next) return;
            closeEditor();
            rerunFromEditedTurn(record, next);
          };
          cancelBtn.addEventListener("click", closeEditor);
          saveBtn.addEventListener("click", commitEdit);
          ta.addEventListener("keydown", (ev) => {
            if (ev.key === "Escape") {
              ev.preventDefault();
              closeEditor();
            } else if (ev.key === "Enter" && !ev.shiftKey && !ev.isComposing) {
              ev.preventDefault();
              commitEdit();
            }
          });
          editActions.append(cancelBtn, saveBtn);
          editBox.append(ta, editActions);
          userWrap.append(editBox);
          ta.focus();
          ta.setSelectionRange(ta.value.length, ta.value.length);
        });
        userMeta.append(userEditBtn);
      }
    }
    userWrap.append(userMeta);
    turn.append(userWrap);

    // Assistant reply
    const asst = document.createElement("div");
    asst.className = "msg-assistant";

    // Expandable thinking indicator ("Worked for 15s >" / "Thinking · 3s >")
    const thoughtWrap = document.createElement("div");
    thoughtWrap.className = "msg-thought";
    thoughtWrap.hidden = true;

    const thoughtToggle = document.createElement("button");
    thoughtToggle.type = "button";
    thoughtToggle.className = "msg-thought-toggle";
    thoughtToggle.setAttribute("aria-expanded", "false");
    const thoughtLabel = document.createElement("span");
    thoughtLabel.className = "msg-thought-label";
    const thoughtChevron = chevronRightSvg(12.5);
    thoughtChevron.classList.add("msg-thought-chevron");
    thoughtToggle.append(thoughtLabel, thoughtChevron);

    const thoughtBody = document.createElement("div");
    thoughtBody.className = "msg-thought-body";
    thoughtBody.hidden = true;

    thoughtToggle.addEventListener("click", () => {
      const next = thoughtToggle.getAttribute("aria-expanded") !== "true";
      thoughtToggle.setAttribute("aria-expanded", String(next));
      thoughtBody.hidden = !next;
    });

    thoughtWrap.append(thoughtToggle, thoughtBody);

    const setThoughtState = ({ working = false, workedMs: wMs = 0, thoughtText: tText = "" }) => {
      const cleanThought = String(tText || "").trim();
      const show = working ? !!(cleanThought || wMs >= 1200) : !!(cleanThought || wMs >= 1000);
      thoughtWrap.hidden = !show;
      if (!show) {
        return;
      }
      thoughtToggle.classList.toggle("is-working", !!working);
      if (working) {
        const secs = Math.floor(Math.max(0, wMs) / 1000);
        thoughtLabel.textContent = secs >= 1 ? `Thinking \u00b7 ${formatWorkedDuration(wMs)}` : "Thinking";
      } else {
        thoughtLabel.textContent = `Worked for ${formatWorkedDuration(wMs)}`;
      }
      if (cleanThought) {
        thoughtBody.replaceChildren(renderMarkdownBlocks(cleanThought));
      } else {
        const fallback = document.createElement("p");
        fallback.className = "md-p";
        fallback.textContent = working
          ? "Reasoning through your request..."
          : `Completed in ${formatWorkedDuration(wMs)}.`;
        thoughtBody.replaceChildren(fallback);
      }
    };

    if (!pending && (thoughtText || workedMs >= 1000)) {
      setThoughtState({ working: false, workedMs, thoughtText });
    }

    const galleryCtx = createGalleryContext(record, answerImages);
    const body = document.createElement("div");
    body.className = pending ? "msg-assistant-body is-pending" : "msg-assistant-body";
    if (pending) {
      body.replaceChildren(makeThinkingBubble());
    } else if (responseText) {
      body.replaceChildren(renderMarkdownBlocks(responseText, galleryCtx));
    } else {
      body.textContent = "(No response)";
    }

    const noteEl = document.createElement("div");
    noteEl.className = isError ? "msg-assistant-note is-error" : "msg-assistant-note";
    noteEl.textContent = note || "";
    noteEl.hidden = !note;

    const authRow = document.createElement("div");
    authRow.className = "msg-auth-row";
    authRow.hidden = true;

    const actions = document.createElement("div");
    actions.className = "msg-actions";
    actions.hidden = pending || !responseText;

    let copySourceText = () => stripZiaImageMarkers(responseText || body.textContent || "");

    const upBtn = document.createElement("button");
    upBtn.type = "button";
    upBtn.className = "msg-action-btn";
    upBtn.title = "Helpful";
    upBtn.setAttribute("aria-label", "Helpful");
    upBtn.setAttribute("aria-pressed", "false");
    upBtn.append(svgIcon(["M7 10v12", "M15 5.88 14 10h5.83a2 2 0 0 1 1.92 2.56l-2.33 8A2 2 0 0 1 17.5 22H4a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2h2.76a2 2 0 0 0 1.79-1.11L12 2a3.13 3.13 0 0 1 3 3.88Z"]));

    const downBtn = document.createElement("button");
    downBtn.type = "button";
    downBtn.className = "msg-action-btn";
    downBtn.title = "Not helpful";
    downBtn.setAttribute("aria-label", "Not helpful");
    downBtn.setAttribute("aria-pressed", "false");
    downBtn.append(svgIcon(["M17 14V2", "M9 18.12 10 14H4.17a2 2 0 0 1-1.92-2.56l2.33-8A2 2 0 0 1 6.5 2H20a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-2.76a2 2 0 0 0-1.79 1.11L12 22a3.13 3.13 0 0 1-3-3.88Z"]));

    upBtn.addEventListener("click", () => {
      const next = upBtn.getAttribute("aria-pressed") !== "true";
      upBtn.setAttribute("aria-pressed", String(next));
      if (next) downBtn.setAttribute("aria-pressed", "false");
    });
    downBtn.addEventListener("click", () => {
      const next = downBtn.getAttribute("aria-pressed") !== "true";
      downBtn.setAttribute("aria-pressed", String(next));
      if (next) upBtn.setAttribute("aria-pressed", "false");
    });

    const copyBtn = document.createElement("button");
    copyBtn.type = "button";
    copyBtn.className = "msg-action-btn";
    copyBtn.title = "Copy";
    copyBtn.setAttribute("aria-label", "Copy response");
    copyBtn.append(copySvg(14));
    copyBtn.addEventListener("click", () => {
      navigator.clipboard?.writeText(copySourceText()).catch(() => {});
      copyBtn.replaceChildren(svgIcon(["M20 6 9 17l-5-5"]));
      setTimeout(() => copyBtn.replaceChildren(copySvg(14)), 1200);
    });

    actions.append(upBtn, downBtn, copyBtn);
    asst.append(thoughtWrap, body, noteEl, authRow, actions);
    turn.append(asst);
    return {
      turn,
      body,
      noteEl,
      authRow,
      actions,
      galleryCtx,
      setThoughtState,
      setCopySource(fn) {
        copySourceText = fn;
      },
    };
  }

  function appendTurn(promptText, images, tabsForTurn, hadVision, opts = {}) {
    const isFirst = messages.length === 0;
    const now = Date.now();
    const record = {
      promptText,
      tabs: tabsForTurn.map((t) => ({
        title: t.title || "",
        url: t.url || "",
        host: t.host || "",
        icon: t.icon || "",
      })),
      images: images.map((im) => ({ name: im.name || "image", mimeType: im.mimeType || "" })),
      answerImages: [],
      responseText: "",
      thoughtText: "",
      workedMs: 0,
      note: "",
      isError: false,
      ts: now,
    };
    messages.push(record);

    if (isFirst) {
      if (setupEl) setupEl.hidden = true;
      if (composerDockEl) composerDockEl.hidden = false;
      emptyEl.hidden = true;
      feedEl.hidden = false;
      inputEl.placeholder = "Ask anything...";
      currentThreadTitle = (promptText || "Image chat").trim().slice(0, 64);
      if (!currentThreadId) {
        currentThreadId = `chat-${now.toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
        currentThreadCreatedAt = now;
      }
      notifyTitle(currentThreadTitle);
    }

    const dom = buildTurnElement({ promptText, images, tabs: tabsForTurn, pending: true, ts: now, record });
    if (opts?.instant) {
      dom.turn.classList.add("is-handoff");
    }
    const requestId = `req-${Date.now().toString(36)}-${++reqSeq}`;
    const turnState = {
      requestId,
      promptText,
      tabKeys: tabsForTurn.map((t) => t.key),
      images,
      bodyEl: dom.body,
      noteEl: dom.noteEl,
      authRowEl: dom.authRow,
      actionsEl: dom.actions,
      galleryCtx: dom.galleryCtx,
      setThoughtState: dom.setThoughtState,
      responseText: "",
      thoughtText: "",
      workedMs: 0,
      startedAt: now,
      thoughtTimer: 0,
      thinkingFinalized: false,
      hasChunk: false,
      record,
    };
    dom.setCopySource(() => stripZiaImageMarkers(turnState.responseText || dom.body.textContent || ""));

    feedEl.append(dom.turn);
    scrollFeedToBottom(true);

    sendPromptToHost(turnState);
  }

  /* ---------- Safe DOM Markdown renderer (headings, lists, code, tables, links, inline) ---------- */
  function isSafeHref(raw) {
    if (!raw || typeof raw !== "string") {
      return "";
    }
    const trimmed = raw.trim();
    if (/^(https?:\/\/|mailto:)/i.test(trimmed)) {
      return trimmed;
    }
    return "";
  }

  function makeLinkNode(label, href) {
    const a = document.createElement("a");
    a.className = "md-link";
    a.href = href;
    a.target = "_blank";
    a.rel = "noopener noreferrer";
    a.title = href;
    a.addEventListener("click", (event) => {
      event.preventDefault();
      document.dispatchEvent(new CustomEvent("ZiaChat:OpenUrl", { detail: JSON.stringify({ url: href }) }));
    });
    if (typeof label === "string") {
      appendInlineMarkdown(a, label, true);
    } else {
      a.textContent = href;
    }
    return a;
  }

  function appendInlineMarkdown(parent, text, insideLink = false) {
    if (!text) {
      return;
    }
    const len = text.length;
    let i = 0;
    let buf = "";
    const flush = () => {
      if (buf) {
        parent.append(document.createTextNode(buf));
        buf = "";
      }
    };

    while (i < len) {
      const ch = text[i];

      // Backslash escape for punctuation
      if (ch === "\\" && i + 1 < len && /[\\`*_{}[\]()#+\-.!~|>]/.test(text[i + 1])) {
        buf += text[i + 1];
        i += 2;
        continue;
      }

      // Inline code (`...` or ``...``)
      if (ch === "`") {
        let ticks = 1;
        while (i + ticks < len && text[i + ticks] === "`") ticks++;
        const delim = "`".repeat(ticks);
        const close = text.indexOf(delim, i + ticks);
        if (close !== -1) {
          flush();
          let codeText = text.slice(i + ticks, close);
          if (codeText.length >= 2 && codeText.startsWith(" ") && codeText.endsWith(" ") && /[^ ]/.test(codeText)) {
            codeText = codeText.slice(1, -1);
          }
          const code = document.createElement("code");
          code.className = "md-inline-code";
          code.textContent = codeText;
          parent.append(code);
          i = close + ticks;
          continue;
        }
      }

      // Markdown link [label](url)
      if (!insideLink && ch === "[") {
        const closeBracket = text.indexOf("]", i + 1);
        if (closeBracket !== -1 && text[closeBracket + 1] === "(") {
          let depth = 1;
          let j = closeBracket + 2;
          while (j < len && depth > 0) {
            if (text[j] === "(") depth++;
            else if (text[j] === ")") depth--;
            if (depth > 0) j++;
          }
          if (depth === 0) {
            const label = text.slice(i + 1, closeBracket);
            const rawTarget = text.slice(closeBracket + 2, j).trim().split(/\s+/)[0].replace(/^<|>$/g, "");
            const safe = isSafeHref(rawTarget);
            if (safe) {
              flush();
              parent.append(makeLinkNode(label || safe, safe));
              i = j + 1;
              continue;
            }
          }
        }
      }

      // Bare URL https://... or http://...
      if (!insideLink && (ch === "h" || ch === "H") && /^https?:\/\//i.test(text.slice(i))) {
        const m = text.slice(i).match(/^https?:\/\/[^\s<>()]+(?:\([^\s<>()]*\)[^\s<>()]*)*/i);
        if (m) {
          let url = m[0];
          while (/[.,;:!?]$/.test(url)) {
            url = url.slice(0, -1);
          }
          const safe = isSafeHref(url);
          if (safe) {
            flush();
            const a = document.createElement("a");
            a.className = "md-link";
            a.href = safe;
            a.target = "_blank";
            a.rel = "noopener noreferrer";
            a.textContent = safe;
            a.addEventListener("click", (event) => {
              event.preventDefault();
              document.dispatchEvent(new CustomEvent("ZiaChat:OpenUrl", { detail: JSON.stringify({ url: safe }) }));
            });
            parent.append(a);
            i += url.length;
            continue;
          }
        }
      }

      // Bold + italic ***...***
      if (text.startsWith("***", i)) {
        const close = text.indexOf("***", i + 3);
        if (close > i + 3) {
          flush();
          const strong = document.createElement("strong");
          const em = document.createElement("em");
          appendInlineMarkdown(em, text.slice(i + 3, close), insideLink);
          strong.append(em);
          parent.append(strong);
          i = close + 3;
          continue;
        }
      }

      // Bold **...** or __...__
      if (text.startsWith("**", i) || (text.startsWith("__", i) && (i === 0 || !/\w/.test(text[i - 1])))) {
        const marker = text.slice(i, i + 2);
        const close = text.indexOf(marker, i + 2);
        if (close > i + 2 && text[i + 2] !== " ") {
          flush();
          const strong = document.createElement("strong");
          appendInlineMarkdown(strong, text.slice(i + 2, close), insideLink);
          parent.append(strong);
          i = close + 2;
          continue;
        }
      }

      // Strikethrough ~~...~~
      if (text.startsWith("~~", i)) {
        const close = text.indexOf("~~", i + 2);
        if (close > i + 2) {
          flush();
          const del = document.createElement("del");
          appendInlineMarkdown(del, text.slice(i + 2, close), insideLink);
          parent.append(del);
          i = close + 2;
          continue;
        }
      }

      // Italic *...* or _..._ (word-boundary safe for underscores)
      if ((ch === "*" && text[i + 1] !== "*") || (ch === "_" && text[i + 1] !== "_" && (i === 0 || !/\w/.test(text[i - 1])))) {
        if (i + 1 < len && text[i + 1] !== " ") {
          let close = -1;
          let searchFrom = i + 1;
          while (searchFrom < len) {
            const idx = text.indexOf(ch, searchFrom);
            if (idx === -1) break;
            if (text[idx - 1] !== "\\" && text[idx - 1] !== " " && text[idx + 1] !== ch) {
              if (ch === "_" && idx + 1 < len && /\w/.test(text[idx + 1])) {
                searchFrom = idx + 1;
                continue;
              }
              close = idx;
              break;
            }
            searchFrom = idx + 1;
          }
          if (close > i + 1) {
            flush();
            const em = document.createElement("em");
            appendInlineMarkdown(em, text.slice(i + 1, close), insideLink);
            parent.append(em);
            i = close + 1;
            continue;
          }
        }
      }

      buf += ch;
      i++;
    }
    flush();
  }

  function splitTableCells(line) {
    let s = line.trim();
    if (s.startsWith("|")) s = s.slice(1);
    if (s.endsWith("|")) s = s.slice(0, -1);
    return s.split(/(?<!\\)\|/).map((c) => c.trim().replace(/\\\|/g, "|"));
  }

  function isTableDivider(line) {
    const trimmed = line.trim();
    if (!trimmed.includes("|") && !trimmed.includes("-")) return false;
    const cells = splitTableCells(trimmed);
    return cells.length > 0 && cells.every((c) => /^:?-{3,}:?$/.test(c));
  }

  function buildCodeBlockNode(lang, codeText) {
    const wrap = document.createElement("div");
    wrap.className = "md-code-block";

    const bar = document.createElement("div");
    bar.className = "md-code-bar";
    const langEl = document.createElement("span");
    langEl.className = "md-code-lang";
    langEl.textContent = lang || "code";

    const copy = document.createElement("button");
    copy.type = "button";
    copy.className = "md-code-copy";
    copy.textContent = "Copy";
    copy.addEventListener("click", () => {
      navigator.clipboard?.writeText(codeText).catch(() => {});
      copy.textContent = "Copied";
      setTimeout(() => {
        copy.textContent = "Copy";
      }, 1200);
    });
    bar.append(langEl, copy);

    const pre = document.createElement("pre");
    const code = document.createElement("code");
    if (lang) {
      code.dataset.lang = lang;
    }
    code.textContent = codeText;
    pre.append(code);
    wrap.append(bar, pre);
    return wrap;
  }

  /* ---------- Dia-style Smart Answer Image Strips ---------- */
  const ZIA_IMAGE_MARKER_LINE_RE = /^\s*<!--\s*zia-images:\s*([^<>]+?)\s*-->\s*$/i;
  const ZIA_IMAGE_MARKER_GLOBAL_RE = /<!--\s*zia-images:\s*[^<>]+?\s*-->/gi;
  const pendingImageGalleries = new Map(); // fetchId -> { entry, galleryCtx }
  let imageFetchSeq = 0;

  function stripZiaImageMarkers(text) {
    return String(text || "")
      .replace(ZIA_IMAGE_MARKER_GLOBAL_RE, "")
      .replace(/\n{3,}/g, "\n\n")
      .trim();
  }

  function createGalleryContext(record, savedAnswerImages = []) {
    const galleries = new Map(); // lowerQuery -> { key, query, el, status, images }
    const ctx = { record, galleries };
    if (Array.isArray(savedAnswerImages)) {
      for (const saved of savedAnswerImages) {
        if (!saved?.query || !Array.isArray(saved.images) || !saved.images.length) continue;
        const entry = buildGalleryEntry(ctx, saved.query, saved.images);
        galleries.set(entry.key, entry);
      }
    }
    return ctx;
  }

  function syncRecordAnswerImages(galleryCtx) {
    if (!galleryCtx?.record) return;
    const saved = [];
    for (const entry of galleryCtx.galleries.values()) {
      if (entry.images.length) {
        saved.push({ query: entry.query, images: entry.images });
      }
    }
    galleryCtx.record.answerImages = saved;
  }

  function updateGalleryNavVisibility(strip, track, prevBtn, nextBtn) {
    if (!strip || !track) return;
    const maxScroll = track.scrollWidth - track.clientWidth;
    if (maxScroll <= 4) {
      prevBtn.hidden = true;
      nextBtn.hidden = true;
      return;
    }
    prevBtn.hidden = track.scrollLeft <= 4;
    nextBtn.hidden = track.scrollLeft >= maxScroll - 4;
  }

  function renderGalleryCards(entry) {
    const { el, images, status } = entry;
    el.replaceChildren();
    el.hidden = false;
    el.classList.toggle("is-loading", status === "loading");

    const track = document.createElement("div");
    track.className = "md-image-strip-track";

    if (status === "loading") {
      for (let i = 0; i < 4; i++) {
        const skel = document.createElement("div");
        skel.className = "md-image-card is-skeleton";
        skel.setAttribute("aria-hidden", "true");
        track.append(skel);
      }
      el.append(track);
      return;
    }

    if (!images.length) {
      el.hidden = true;
      return;
    }

    const prevBtn = document.createElement("button");
    prevBtn.type = "button";
    prevBtn.className = "md-image-strip-nav is-prev";
    prevBtn.setAttribute("aria-label", "Previous images");
    prevBtn.append(svgIcon(["m15 18-6-6 6-6"], 15));
    prevBtn.hidden = true;

    const nextBtn = document.createElement("button");
    nextBtn.type = "button";
    nextBtn.className = "md-image-strip-nav is-next";
    nextBtn.setAttribute("aria-label", "More images");
    nextBtn.append(svgIcon(["m9 18 6-6-6-6"], 15));
    nextBtn.hidden = true;

    const syncNav = () => updateGalleryNavVisibility(el, track, prevBtn, nextBtn);
    prevBtn.addEventListener("click", () => {
      track.scrollBy({ left: -Math.max(220, track.clientWidth * 0.78), behavior: "smooth" });
    });
    nextBtn.addEventListener("click", () => {
      track.scrollBy({ left: Math.max(220, track.clientWidth * 0.78), behavior: "smooth" });
    });
    track.addEventListener("scroll", syncNav, { passive: true });

    const liveItems = [];
    images.forEach((im) => {
      const card = document.createElement("button");
      card.type = "button";
      card.className = "md-image-card";
      card.title = im.title ? `${im.title}${im.sourceHost ? ` — ${im.sourceHost}` : ""}` : im.sourceHost || entry.query;

      const img = document.createElement("img");
      img.alt = im.title || entry.query;
      img.loading = "lazy";
      img.decoding = "async";
      img.referrerPolicy = "no-referrer";

      let triedFallback = false;
      img.addEventListener("load", () => {
        if (img.naturalWidth < 40 || img.naturalHeight < 40) {
          card.remove();
          const idx = liveItems.indexOf(im);
          if (idx >= 0) liveItems.splice(idx, 1);
          if (!track.childElementCount) el.hidden = true;
          syncNav();
          return;
        }
        card.classList.add("is-loaded");
        syncNav();
      });
      img.addEventListener("error", () => {
        if (!triedFallback && im.url && im.url !== im.thumb) {
          triedFallback = true;
          img.src = im.url;
          return;
        }
        card.remove();
        const idx = liveItems.indexOf(im);
        if (idx >= 0) liveItems.splice(idx, 1);
        if (!track.childElementCount) {
          el.hidden = true;
        }
        syncNav();
      });
      img.src = im.thumb || im.url;
      card.append(img);

      if (im.sourceHost) {
        const badge = document.createElement("span");
        badge.className = "md-image-card-host";
        badge.textContent = im.sourceHost;
        card.append(badge);
      }

      liveItems.push(im);
      card.addEventListener("click", () => {
        const previewIdx = Math.max(0, liveItems.indexOf(im));
        const previewItems = liveItems.map((it) => ({
          name: it.title || entry.query,
          mimeType: "image/jpeg",
          dataUrl: it.url || it.thumb,
          thumbUrl: it.thumb || it.url,
          sourceUrl: it.sourceUrl || "",
          meta: it.sourceHost || "web",
        }));
        if (!previewItems.length) return;
        document.dispatchEvent(
          new CustomEvent("ZiaChat:PreviewImage", {
            detail: JSON.stringify({ items: previewItems, index: previewIdx }),
          })
        );
      });

      track.append(card);
    });

    el.append(track, prevBtn, nextBtn);
    requestAnimationFrame(syncNav);
  }

  function buildGalleryEntry(galleryCtx, query, preloadedImages = null) {
    const cleanQuery = String(query || "").replace(/\s+/g, " ").trim().slice(0, 120);
    const key = cleanQuery.toLowerCase();
    const el = document.createElement("div");
    el.className = "md-image-strip";
    el.dataset.query = cleanQuery;
    const entry = {
      key,
      query: cleanQuery,
      el,
      status: Array.isArray(preloadedImages) ? "ready" : "loading",
      images: Array.isArray(preloadedImages) ? preloadedImages.slice(0, 8) : [],
    };
    renderGalleryCards(entry);
    if (!Array.isArray(preloadedImages)) {
      const fetchId = `img-${Date.now().toString(36)}-${++imageFetchSeq}`;
      pendingImageGalleries.set(fetchId, { entry, galleryCtx });
      document.dispatchEvent(
        new CustomEvent("ZiaChat:FetchImages", {
          detail: JSON.stringify({ requestId: fetchId, query: cleanQuery }),
        })
      );
    }
    return entry;
  }

  function getOrCreateGalleryNode(galleryCtx, query) {
    if (!galleryCtx || !query) return null;
    const cleanQuery = String(query).replace(/\s+/g, " ").trim().slice(0, 120);
    if (!cleanQuery) return null;
    const key = cleanQuery.toLowerCase();
    let entry = galleryCtx.galleries.get(key);
    if (!entry) {
      if (galleryCtx.galleries.size >= 3) {
        return null;
      }
      entry = buildGalleryEntry(galleryCtx, cleanQuery, null);
      galleryCtx.galleries.set(key, entry);
    }
    return entry.el;
  }

  function handleImagesResult(data) {
    const fetchId = String(data?.requestId || "");
    const pending = pendingImageGalleries.get(fetchId);
    if (!pending) return;
    pendingImageGalleries.delete(fetchId);
    const { entry, galleryCtx } = pending;
    const imgs = Array.isArray(data?.images) ? data.images : [];
    entry.images = imgs;
    entry.status = "ready";
    renderGalleryCards(entry);
    syncRecordAnswerImages(galleryCtx);
    if (messages.length && !activeTurn) {
      persistCurrentThread();
    }
    scrollFeedToBottom(false);
  }

  function renderMarkdownBlocks(markdown, galleryCtx = null) {
    const frag = document.createDocumentFragment();
    // Hide an in-progress streaming HTML comment marker (e.g. `<!-- zia-images: dr...`)
    // before its closing `-->` arrives so raw comment syntax never flashes on screen.
    let rawMd = String(markdown || "").replace(/\r\n?/g, "\n");
    const trailingOpen = rawMd.lastIndexOf("<!--");
    if (trailingOpen >= 0 && rawMd.indexOf("-->", trailingOpen) === -1) {
      const tail = rawMd.slice(trailingOpen);
      if (/^<!--(?:\s*(?:z(?:i(?:a(?:-?(?:i(?:m(?:a(?:g(?:e(?:s(?::[^>]*)?)?)?)?)?)?)?)?)?)?)?)?$/i.test(tail)) {
        rawMd = rawMd.slice(0, trailingOpen);
      }
    }
    // Split inline `<!-- zia-images: ... -->` onto its own line so it renders as a clean block strip
    rawMd = rawMd.replace(/([^\n])[ \t]*(<!--\s*zia-images:\s*[^<>]+?\s*-->)/gi, "$1\n$2");
    rawMd = rawMd.replace(/(<!--\s*zia-images:\s*[^<>]+?\s*-->)[ \t]*([^\n])/gi, "$1\n$2");
    const lines = rawMd.split("\n");
    const n = lines.length;
    let i = 0;

    const isBlockStart = (idx) => {
      if (idx >= n) return true;
      const l = lines[idx];
      if (!l.trim()) return true;
      if (ZIA_IMAGE_MARKER_LINE_RE.test(l)) return true;
      if (/^\s*(`{3,}|~{3,})/.test(l)) return true;
      if (/^\s{0,3}#{1,6}\s+/.test(l)) return true;
      if (/^\s{0,3}(?:[-*_]\s*){3,}$/.test(l)) return true;
      if (/^\s{0,3}>/.test(l)) return true;
      if (/^\s*(?:[-*+]|\d+[.)])\s+/.test(l)) return true;
      if (idx + 1 < n && l.includes("|") && isTableDivider(lines[idx + 1])) return true;
      return false;
    };

    while (i < n) {
      const line = lines[i];

      if (!line.trim()) {
        i++;
        continue;
      }

      // Smart visual answer image strip marker (`<!-- zia-images: query -->`)
      const imgMarkerMatch = line.match(ZIA_IMAGE_MARKER_LINE_RE);
      if (imgMarkerMatch) {
        const galleryNode = getOrCreateGalleryNode(galleryCtx, imgMarkerMatch[1]);
        if (galleryNode) {
          frag.append(galleryNode);
        }
        i++;
        continue;
      }

      // Fenced code block (``` or ~~~)
      const fenceMatch = line.match(/^\s*(`{3,}|~{3,})\s*([^\s`~]*)/);
      if (fenceMatch) {
        const fenceChar = fenceMatch[1][0];
        const fenceLen = fenceMatch[1].length;
        const lang = fenceMatch[2] || "";
        const closeRe = new RegExp(`^\\s*${fenceChar}{${fenceLen},}\\s*$`);
        i++;
        const codeLines = [];
        while (i < n && !closeRe.test(lines[i])) {
          codeLines.push(lines[i]);
          i++;
        }
        if (i < n) i++; // skip closing fence
        frag.append(buildCodeBlockNode(lang, codeLines.join("\n")));
        continue;
      }

      // Heading (# .. ######)
      const headMatch = line.match(/^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/);
      if (headMatch) {
        const level = Math.min(6, headMatch[1].length);
        const h = document.createElement(`h${level}`);
        h.className = `md-h md-h${level}`;
        appendInlineMarkdown(h, headMatch[2]);
        frag.append(h);
        i++;
        continue;
      }

      // Horizontal rule
      if (/^\s{0,3}(?:[-*_]\s*){3,}$/.test(line)) {
        const hr = document.createElement("hr");
        hr.className = "md-hr";
        frag.append(hr);
        i++;
        continue;
      }

      // Blockquote
      if (/^\s{0,3}>/.test(line)) {
        const qLines = [];
        while (i < n && /^\s{0,3}>/.test(lines[i])) {
          qLines.push(lines[i].replace(/^\s{0,3}>\s?/, ""));
          i++;
        }
        const bq = document.createElement("blockquote");
        bq.className = "md-blockquote";
        bq.append(renderMarkdownBlocks(qLines.join("\n")));
        frag.append(bq);
        continue;
      }

      // GFM Table
      if (i + 1 < n && line.includes("|") && isTableDivider(lines[i + 1])) {
        const headers = splitTableCells(line);
        const aligns = splitTableCells(lines[i + 1]).map((c) => {
          if (c.startsWith(":") && c.endsWith(":")) return "center";
          if (c.endsWith(":")) return "right";
          return "left";
        });
        i += 2;
        const wrap = document.createElement("div");
        wrap.className = "md-table-wrap";
        const table = document.createElement("table");
        table.className = "md-table";
        const thead = document.createElement("thead");
        const htr = document.createElement("tr");
        headers.forEach((cell, idx) => {
          const th = document.createElement("th");
          if (aligns[idx]) th.style.textAlign = aligns[idx];
          appendInlineMarkdown(th, cell);
          htr.append(th);
        });
        thead.append(htr);
        table.append(thead);

        const tbody = document.createElement("tbody");
        while (i < n && lines[i].trim() && lines[i].includes("|")) {
          const rowCells = splitTableCells(lines[i]);
          const tr = document.createElement("tr");
          for (let c = 0; c < Math.max(headers.length, rowCells.length); c++) {
            const td = document.createElement("td");
            if (aligns[c]) td.style.textAlign = aligns[c];
            appendInlineMarkdown(td, rowCells[c] || "");
            tr.append(td);
          }
          tbody.append(tr);
          i++;
        }
        table.append(tbody);
        wrap.append(table);
        frag.append(wrap);
        continue;
      }

      // Lists (supports nested indentation and ul/ol switching)
      const listMatch = line.match(/^(\s*)([-*+]|\d+[.)])\s+(.*)$/);
      if (listMatch) {
        const stack = []; // [{ indent, tag, el }]
        while (i < n) {
          const cur = lines[i];
          const m = cur.match(/^(\s*)([-*+]|\d+[.)])\s+(.*)$/);
          if (m) {
            const indent = m[1].replace(/\t/g, "  ").length;
            const tag = /^\d/.test(m[2]) ? "ol" : "ul";
            let content = m[3];
            let taskState = null;
            const taskMatch = content.match(/^\[([ xX])\]\s+(.*)$/);
            if (taskMatch) {
              taskState = taskMatch[1].toLowerCase() === "x";
              content = taskMatch[2];
            }

            while (stack.length > 1 && indent < stack[stack.length - 1].indent) {
              stack.pop();
            }
            if (!stack.length || indent > stack[stack.length - 1].indent) {
              const listEl = document.createElement(tag);
              listEl.className = tag === "ol" ? "md-ol" : "md-ul";
              if (tag === "ol") {
                const startNum = parseInt(m[2], 10);
                if (startNum && startNum !== 1) listEl.start = startNum;
              }
              if (stack.length) {
                const parentList = stack[stack.length - 1].el;
                const lastLi = parentList.lastElementChild;
                if (lastLi) {
                  lastLi.append(listEl);
                } else {
                  parentList.append(listEl);
                }
              } else {
                frag.append(listEl);
              }
              stack.push({ indent, tag, el: listEl });
            } else if (stack[stack.length - 1].tag !== tag) {
              const parentEntry = stack.length > 1 ? stack[stack.length - 2] : null;
              stack.pop();
              const listEl = document.createElement(tag);
              listEl.className = tag === "ol" ? "md-ol" : "md-ul";
              if (parentEntry?.el?.lastElementChild) {
                parentEntry.el.lastElementChild.append(listEl);
              } else {
                frag.append(listEl);
              }
              stack.push({ indent, tag, el: listEl });
            }

            const li = document.createElement("li");
            if (taskState !== null) {
              li.className = "md-task-item";
              const cb = document.createElement("input");
              cb.type = "checkbox";
              cb.checked = taskState;
              cb.disabled = true;
              cb.className = "md-task-box";
              li.append(cb);
            }
            appendInlineMarkdown(li, content);
            stack[stack.length - 1].el.append(li);
            i++;
          } else if (cur.trim() && stack.length && /^\s+/.test(cur) && !isBlockStart(i)) {
            // Indented continuation line of previous list item
            const lastLi = stack[stack.length - 1].el.lastElementChild;
            if (lastLi) {
              lastLi.append(document.createTextNode(" "));
              appendInlineMarkdown(lastLi, cur.trim());
            }
            i++;
          } else {
            break;
          }
        }
        continue;
      }

      // Paragraph (joins consecutive non-block lines with soft line breaks)
      const pLines = [];
      while (i < n && !isBlockStart(i)) {
        pLines.push(lines[i]);
        i++;
      }
      if (pLines.length) {
        const p = document.createElement("p");
        p.className = "md-p";
        pLines.forEach((pl, idx) => {
          if (idx > 0) p.append(document.createElement("br"));
          appendInlineMarkdown(p, pl);
        });
        frag.append(p);
      } else {
        i++;
      }
    }
    return frag;
  }

  function renderTurnMarkdown(turnState) {
    if (!turnState?.bodyEl) {
      return;
    }
    if (turnState.renderRaf) {
      cancelAnimationFrame(turnState.renderRaf);
      turnState.renderRaf = 0;
    }
    turnState.bodyEl.replaceChildren(renderMarkdownBlocks(turnState.responseText, turnState.galleryCtx));
  }

  function scheduleTurnMarkdown(turnState) {
    if (!turnState || turnState.renderRaf) {
      return;
    }
    turnState.renderRaf = requestAnimationFrame(() => {
      turnState.renderRaf = 0;
      renderTurnMarkdown(turnState);
      scrollFeedToBottom(false);
    });
  }

  function handleStreamEvent(data) {
    const turnState = turnsById.get(data?.requestId);
    if (!turnState) {
      return;
    }
    if (data.type === "chunk" && typeof data.text === "string") {
      if (!turnState.hasChunk) {
        turnState.hasChunk = true;
        finalizeTurnThinking(turnState);
        turnState.bodyEl.classList.remove("is-pending");
        turnState.bodyEl.textContent = "";
      }
      turnState.responseText += data.text;
      scheduleTurnMarkdown(turnState);
    } else if (data.type === "thought") {
      if (typeof data.text === "string" && data.text) {
        turnState.thoughtText = (turnState.thoughtText || "") + data.text;
      }
      if (!turnState.hasChunk) {
        turnState.setThoughtState?.({
          working: true,
          workedMs: Date.now() - (turnState.startedAt || Date.now()),
          thoughtText: turnState.thoughtText || "",
        });
      }
    } else if (data.type === "tool" && typeof data.title === "string" && data.title.trim()) {
      const stepLine = `- ${data.title.trim()}`;
      turnState.thoughtText = turnState.thoughtText ? `${turnState.thoughtText}\n${stepLine}` : stepLine;
      if (!turnState.hasChunk) {
        turnState.setThoughtState?.({
          working: true,
          workedMs: Date.now() - (turnState.startedAt || Date.now()),
          thoughtText: turnState.thoughtText,
        });
      }
    } else if (data.type === "blocked") {
      const reason = data.reason || "Blocked write outside sandbox folder.";
      turnState.noteEl.textContent = reason;
      turnState.noteEl.classList.remove("is-error");
      turnState.noteEl.hidden = false;
      if (turnState.record) {
        turnState.record.note = reason;
        turnState.record.isError = false;
      }
      scrollFeedToBottom(false);
    } else if (data.type === "done") {
      finalizeTurnThinking(turnState);
      if (!turnState.hasChunk) {
        turnState.bodyEl.classList.remove("is-pending");
        turnState.bodyEl.textContent = data.stopReason === "cancelled" ? "Stopped." : "(No response)";
      } else {
        renderTurnMarkdown(turnState);
      }
      if (turnState.record) {
        turnState.record.responseText = turnState.responseText;
        turnState.record.thoughtText = turnState.thoughtText || "";
        turnState.record.workedMs = turnState.workedMs || 0;
        turnState.record.ts = turnState.record.ts || Date.now();
        syncRecordAnswerImages(turnState.galleryCtx);
      }
      turnState.actionsEl.hidden = !turnState.responseText;
      if (activeTurn === turnState) {
        activeTurn = null;
        updateSendState();
      }
      turnsById.delete(turnState.requestId);
      if (turnState.responseText || turnState.promptText) {
        persistCurrentThread();
      }
      scrollFeedToBottom(false);
    } else if (data.type === "auth_required") {
      stopThoughtTimer(turnState);
      turnState.setThoughtState?.({ working: false, workedMs: 0, thoughtText: "" });
      turnState.bodyEl.classList.remove("is-pending");
      turnState.bodyEl.textContent = "Sign in to your Google Antigravity account to chat.";
      turnState.authRowEl.replaceChildren();
      const signInBtn = document.createElement("button");
      signInBtn.type = "button";
      signInBtn.className = "msg-auth-btn";
      signInBtn.textContent = "Sign in with Google";
      signInBtn.addEventListener("click", () => {
        signInBtn.disabled = true;
        signInBtn.textContent = "Waiting for sign-in...";
        document.dispatchEvent(
          new CustomEvent("ZiaChat:Auth", { detail: JSON.stringify({ requestId: turnState.requestId }) })
        );
      });
      turnState.authRowEl.append(signInBtn);
      turnState.authRowEl.hidden = false;
      if (activeTurn === turnState) {
        activeTurn = null;
        updateSendState();
      }
      scrollFeedToBottom(true);
    } else if (data.type === "error") {
      stopThoughtTimer(turnState);
      finalizeTurnThinking(turnState);
      turnState.bodyEl.classList.remove("is-pending");
      if (!turnState.hasChunk) {
        turnState.bodyEl.textContent = "Could not get a reply from Antigravity.";
      } else {
        renderTurnMarkdown(turnState);
      }
      const errMsg = data.message || "Unknown error.";
      turnState.noteEl.textContent = errMsg;
      turnState.noteEl.classList.add("is-error");
      turnState.noteEl.hidden = false;
      if (turnState.record) {
        turnState.record.responseText = turnState.responseText;
        turnState.record.note = errMsg;
        turnState.record.isError = true;
      }
      if (activeTurn === turnState) {
        activeTurn = null;
        updateSendState();
      }
      turnsById.delete(turnState.requestId);
      if (turnState.hasChunk) {
        persistCurrentThread();
      }
      scrollFeedToBottom(true);
    }
  }

  /* ---------- Chat History Popover ---------- */
  const trashSvg = () =>
    svgIcon(["M3 6h18", "M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6", "M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"], 13);

  function disarmClearHistory() {
    if (clearArmedTimer) {
      clearTimeout(clearArmedTimer);
      clearArmedTimer = 0;
    }
    if (hpClearBtn) {
      hpClearBtn.classList.remove("is-armed");
      hpClearBtn.textContent = "Clear all";
    }
  }

  function closeHistoryPopover() {
    if (!historyPopoverEl || historyPopoverEl.hidden) {
      return;
    }
    historyPopoverEl.hidden = true;
    historyBtn?.setAttribute("aria-expanded", "false");
    disarmClearHistory();
    document.dispatchEvent(new CustomEvent("ZiaChat:HistoryState", { detail: JSON.stringify({ open: false }) }));
  }

  function openHistoryPopover() {
    if (!historyPopoverEl) {
      return;
    }
    closeContextPicker();
    if (hpSearchEl) {
      hpSearchEl.value = "";
    }
    disarmClearHistory();
    document.dispatchEvent(new CustomEvent("ZiaChat:GetHistory"));
    historyPopoverEl.hidden = false;
    historyBtn?.setAttribute("aria-expanded", "true");
    document.dispatchEvent(new CustomEvent("ZiaChat:HistoryState", { detail: JSON.stringify({ open: true }) }));
    renderHistoryPopover();
    requestAnimationFrame(() => hpSearchEl?.focus());
  }

  function formatRelativeTime(ts) {
    const diffSec = Math.max(0, Math.floor((Date.now() - (Number(ts) || 0)) / 1000));
    if (diffSec < 60) return "Just now";
    const diffMin = Math.floor(diffSec / 60);
    if (diffMin < 60) return `${diffMin}m ago`;
    const diffHr = Math.floor(diffMin / 60);
    if (diffHr < 24) return `${diffHr}h ago`;
    const diffDay = Math.floor(diffHr / 24);
    if (diffDay < 7) return `${diffDay}d ago`;
    try {
      return new Date(ts).toLocaleDateString(undefined, { month: "short", day: "numeric" });
    } catch {
      return "";
    }
  }

  function historyDateBucket(ts) {
    const now = new Date();
    const startToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    const t = Number(ts) || 0;
    if (t >= startToday) return "Today";
    if (t >= startToday - 86400000) return "Yesterday";
    if (t >= startToday - 7 * 86400000) return "Previous 7 days";
    return "Older";
  }

  function openHistoryThread(thread) {
    if (!thread || !Array.isArray(thread.turns) || !thread.turns.length) {
      return;
    }
    if (activeTurn?.renderRaf) {
      cancelAnimationFrame(activeTurn.renderRaf);
      activeTurn.renderRaf = 0;
    }
    if (activeTurn) {
      stopThoughtTimer(activeTurn);
      document.dispatchEvent(new CustomEvent("ZiaChat:Cancel"));
      activeTurn = null;
    }
    turnsById.clear();
    document.dispatchEvent(new CustomEvent("ZiaChat:NewSession"));

    currentThreadId = thread.id;
    currentThreadTitle = thread.title || "Chat";
    currentThreadCreatedAt = thread.createdAt || Date.now();
    needsHistoryReplay = true;
    messages = thread.turns.map((t) => ({
      promptText: t.promptText || "",
      tabs: Array.isArray(t.tabs) ? t.tabs : [],
      images: Array.isArray(t.images) ? t.images : [],
      answerImages: Array.isArray(t.answerImages) ? t.answerImages : [],
      responseText: t.responseText || "",
      thoughtText: t.thoughtText || "",
      workedMs: Number(t.workedMs) || 0,
      note: t.note || "",
      isError: !!t.isError,
      ts: t.ts || thread.updatedAt || Date.now(),
    }));

    feedEl.replaceChildren();
    for (const m of messages) {
      const dom = buildTurnElement({
        promptText: m.promptText,
        images: m.images,
        tabs: m.tabs,
        responseText: m.responseText,
        answerImages: m.answerImages,
        thoughtText: m.thoughtText,
        workedMs: m.workedMs,
        note: m.note,
        isError: m.isError,
        pending: false,
        ts: m.ts,
        record: m,
      });
      feedEl.append(dom.turn);
    }

    emptyEl.hidden = true;
    feedEl.hidden = false;
    inputEl.placeholder = "Ask anything...";
    notifyTitle(currentThreadTitle);
    closeHistoryPopover();
    updateSendState();
    scrollFeedToBottom(true);
    inputEl.focus();
  }

  function collectThreadSiteIcons(thread, maxCount = 4) {
    const sites = [];
    const seen = new Set();
    for (const turn of thread?.turns || []) {
      for (const tab of turn?.tabs || []) {
        if (!tab || typeof tab !== "object") continue;
        const url = typeof tab.url === "string" ? tab.url.trim() : "";
        let host = typeof tab.host === "string" ? tab.host.trim().toLowerCase().replace(/^www\./, "") : "";
        if (!host && url) {
          try {
            host = new URL(url).hostname.toLowerCase().replace(/^www\./, "");
          } catch {}
        }
        const key = host || url;
        if (!key || seen.has(key)) continue;
        const fallbackIcon = /^https?:\/\//i.test(url) ? `page-icon:${url}` : "";
        const rawIcon = typeof tab.icon === "string" ? tab.icon.trim() : "";
        const validIcon = /^(https?:|page-icon:|chrome:|resource:|data:image\/)/i.test(rawIcon) ? rawIcon : "";
        const iconUrl = validIcon || fallbackIcon;
        if (!iconUrl) continue;
        seen.add(key);
        sites.push({
          key,
          host: host || tab.title || url,
          icon: iconUrl,
          fallbackIcon,
        });
        if (sites.length >= maxCount) {
          return sites;
        }
      }
    }
    return sites;
  }

  function renderHistoryPopover() {
    if (!hpListEl) {
      return;
    }
    const q = (hpSearchEl?.value || "").trim().toLowerCase();
    hpListEl.replaceChildren();

    const filtered = historyThreads.filter((th) => {
      if (!q) return true;
      if ((th.title || "").toLowerCase().includes(q)) return true;
      return (th.turns || []).some(
        (t) =>
          (t.promptText || "").toLowerCase().includes(q) ||
          (t.responseText || "").toLowerCase().includes(q)
      );
    });

    if (hpFooterEl && hpCountEl) {
      hpFooterEl.hidden = historyThreads.length === 0;
      hpCountEl.textContent = `${historyThreads.length} ${historyThreads.length === 1 ? "chat" : "chats"}`;
    }

    if (!filtered.length) {
      const empty = document.createElement("div");
      empty.className = "cp-empty";
      empty.textContent = q ? "No matching chats" : "No saved chats yet";
      hpListEl.append(empty);
      return;
    }

    const bucketOrder = ["Today", "Yesterday", "Previous 7 days", "Older"];
    const buckets = new Map();
    for (const th of filtered) {
      const b = historyDateBucket(th.updatedAt || th.createdAt);
      if (!buckets.has(b)) buckets.set(b, []);
      buckets.get(b).push(th);
    }

    for (const bucketName of bucketOrder) {
      const list = buckets.get(bucketName);
      if (!list?.length) continue;
      const lbl = document.createElement("div");
      lbl.className = "cp-section-label";
      lbl.textContent = bucketName;
      hpListEl.append(lbl);

      for (const th of list) {
        const row = document.createElement("div");
        row.className = "hp-row";
        row.setAttribute("role", "option");
        const isCurrent = th.id === currentThreadId;
        row.dataset.active = String(isCurrent);
        row.setAttribute("aria-selected", String(isCurrent));

        const mainBtn = document.createElement("button");
        mainBtn.type = "button";
        mainBtn.className = "hp-row-main";
        const textWrap = document.createElement("span");
        textWrap.className = "hp-row-text";
        const titleEl = document.createElement("span");
        titleEl.className = "hp-row-title";
        titleEl.textContent = th.title || "Untitled chat";
        const metaEl = document.createElement("span");
        metaEl.className = "hp-row-meta";
        const turnCount = (th.turns || []).length;
        const rel = formatRelativeTime(th.updatedAt || th.createdAt);
        metaEl.textContent = `${rel} \u00b7 ${turnCount} ${turnCount === 1 ? "turn" : "turns"}`;
        textWrap.append(titleEl, metaEl);
        mainBtn.append(textWrap);

        const siteIcons = collectThreadSiteIcons(th, 4);
        if (siteIcons.length) {
          const iconsWrap = document.createElement("span");
          iconsWrap.className = "hp-row-icons";
          iconsWrap.setAttribute("aria-hidden", "true");
          iconsWrap.title = siteIcons.map((s) => s.host).filter(Boolean).join(", ");
          for (const site of siteIcons) {
            const tile = document.createElement("span");
            tile.className = "hp-icon-tile";
            const img = document.createElement("img");
            img.alt = "";
            img.decoding = "async";
            img.src = site.icon;
            let triedFallback = false;
            img.addEventListener("error", () => {
              if (!triedFallback && site.fallbackIcon && img.src !== site.fallbackIcon) {
                triedFallback = true;
                img.src = site.fallbackIcon;
                return;
              }
              tile.remove();
              if (!iconsWrap.childElementCount) {
                iconsWrap.remove();
              }
            });
            tile.append(img);
            iconsWrap.append(tile);
          }
          mainBtn.append(iconsWrap);
        }

        mainBtn.addEventListener("click", () => openHistoryThread(th));

        const delBtn = document.createElement("button");
        delBtn.type = "button";
        delBtn.className = "hp-row-delete";
        delBtn.title = "Delete chat";
        delBtn.setAttribute("aria-label", `Delete ${th.title || "chat"}`);
        delBtn.append(trashSvg());
        delBtn.addEventListener("click", (event) => {
          event.stopPropagation();
          historyThreads = historyThreads.filter((x) => x.id !== th.id);
          document.dispatchEvent(new CustomEvent("ZiaChat:DeleteThread", { detail: JSON.stringify({ id: th.id }) }));
          if (th.id === currentThreadId) {
            resetChat();
          } else {
            renderHistoryPopover();
          }
        });

        row.append(mainBtn, delBtn);
        hpListEl.append(row);
      }
    }
  }

  function resetChat() {
    closeHistoryPopover();
    if (activeTurn?.renderRaf) {
      cancelAnimationFrame(activeTurn.renderRaf);
      activeTurn.renderRaf = 0;
    }
    if (activeTurn) {
      stopThoughtTimer(activeTurn);
      document.dispatchEvent(new CustomEvent("ZiaChat:Cancel"));
      activeTurn = null;
    }
    turnsById.clear();
    messages = [];
    currentThreadId = "";
    currentThreadTitle = "";
    currentThreadCreatedAt = 0;
    needsHistoryReplay = false;
    feedEl.replaceChildren();
    feedEl.hidden = true;
    inputEl.placeholder = "What do you want to know?";
    notifyTitle("New Chat");
    document.dispatchEvent(new CustomEvent("ZiaChat:NewSession"));
    syncSetupView();
    updateSendState();
    if (!agyStatus.setupRequired) {
      inputEl.focus();
    }
  }

  function submitPrompt(overrideText = null) {
    if (activeTurn && overrideText === null) {
      document.dispatchEvent(new CustomEvent("ZiaChat:Cancel"));
      return;
    }
    closeContextPicker();
    const text = (overrideText !== null ? overrideText : inputEl.value).trim();
    const imgs = overrideText !== null ? [] : attachedImages.slice();
    const tabsForTurn = [...attachedTabs.values()];
    if (!text && !imgs.length) {
      return;
    }
    if (overrideText === null) {
      inputEl.value = "";
      attachedImages = [];
      renderAttachments();
      resizeInput();
      updateSendState();
    }
    appendTurn(text, imgs, tabsForTurn, visionEnabled);
  }

  let warmSignalSent = false;
  function requestLazyWarm() {
    if (warmSignalSent || agyStatus.setupRequired || document.visibilityState !== "visible") {
      return;
    }
    warmSignalSent = true;
    document.dispatchEvent(new CustomEvent("ZiaChat:Warm"));
  }

  /* ---------- Event wiring ---------- */
  inputEl.addEventListener("input", () => {
    resizeInput();
    updateSendState();
    if (inputEl.value.trim()) {
      requestLazyWarm();
    }
  });

  inputEl.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      submitPrompt();
    }
  });

  inputEl.addEventListener("paste", (event) => {
    const items = event.clipboardData?.items;
    if (!items) return;
    for (const item of items) {
      if (item.type?.startsWith("image/")) {
        const file = item.getAsFile();
        if (file) {
          event.preventDefault();
          addImageFile(file);
        }
      }
    }
  });

  attachBtn.addEventListener("click", (event) => {
    event.stopPropagation();
    if (contextPickerEl && !contextPickerEl.hidden) {
      closeContextPicker();
    } else {
      openContextPicker();
    }
  });
  cpSearchEl?.addEventListener("input", () => renderContextPicker());
  cpSearchEl?.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      closeContextPicker();
      inputEl.focus();
    }
  });
  document.addEventListener("mousedown", (event) => {
    if (
      contextPickerEl &&
      !contextPickerEl.hidden &&
      !contextPickerEl.contains(event.target) &&
      !attachBtn.contains(event.target)
    ) {
      closeContextPicker();
    }
    if (
      historyPopoverEl &&
      !historyPopoverEl.hidden &&
      !historyPopoverEl.contains(event.target) &&
      !historyBtn?.contains(event.target)
    ) {
      closeHistoryPopover();
    }
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      if (contextPickerEl && !contextPickerEl.hidden) {
        closeContextPicker();
        inputEl.focus();
      } else if (historyPopoverEl && !historyPopoverEl.hidden) {
        closeHistoryPopover();
        inputEl.focus();
      }
    }
  });
  historyBtn?.addEventListener("click", (event) => {
    event.stopPropagation();
    if (historyPopoverEl && !historyPopoverEl.hidden) {
      closeHistoryPopover();
    } else {
      openHistoryPopover();
    }
  });
  hpSearchEl?.addEventListener("input", () => renderHistoryPopover());
  hpSearchEl?.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      closeHistoryPopover();
      inputEl.focus();
    }
  });
  hpClearBtn?.addEventListener("click", () => {
    if (!hpClearBtn.classList.contains("is-armed")) {
      hpClearBtn.classList.add("is-armed");
      hpClearBtn.textContent = "Click again to clear";
      clearArmedTimer = setTimeout(disarmClearHistory, 3500);
      return;
    }
    disarmClearHistory();
    historyThreads = [];
    document.dispatchEvent(new CustomEvent("ZiaChat:ClearHistory"));
    if (currentThreadId) {
      resetChat();
    } else {
      renderHistoryPopover();
    }
  });
  fileInputEl.addEventListener("change", () => {
    for (const file of fileInputEl.files || []) {
      addImageFile(file);
    }
    fileInputEl.value = "";
    inputEl.focus();
  });

  visionBtn.addEventListener("click", () => {
    closeContextPicker();
    closeHistoryPopover();
    if (visionEnabled) {
      document.dispatchEvent(new CustomEvent("ZiaChat:CancelSnip"));
    } else {
      visionEnabled = true;
      visionBtn.setAttribute("aria-pressed", "true");
      document.dispatchEvent(new CustomEvent("ZiaChat:StartSnip"));
    }
  });

  sendBtn.addEventListener("click", () => submitPrompt());
  setupContinueBtn?.addEventListener("click", () => commitSetupSelection());
  setupInstallCopyBtn?.addEventListener("click", () => {
    const cmd = setupInstallCmdEl?.textContent?.trim();
    if (!cmd) return;
    navigator.clipboard?.writeText(cmd).catch(() => {});
    setupInstallCopyBtn.textContent = "Copied";
    setTimeout(() => {
      setupInstallCopyBtn.textContent = "Copy";
    }, 1200);
  });
  setupInstallRecheckBtn?.addEventListener("click", () => {
    document.dispatchEvent(new CustomEvent("ZiaChat:RefreshStatus"));
  });
  sandboxBtn?.addEventListener("click", () => {
    document.dispatchEvent(new CustomEvent("ZiaChat:PickSandbox"));
  });
  newChatBtn?.addEventListener("click", () => resetChat());

  composerEl.addEventListener("click", (event) => {
    if (event.target.closest("button, input, textarea, a")) {
      return;
    }
    inputEl.focus();
  });
  composerEl.addEventListener("dragover", (event) => {
    if (event.dataTransfer?.types?.includes("Files")) {
      event.preventDefault();
      composerEl.classList.add("file-drag-over");
    }
  });
  composerEl.addEventListener("dragleave", (event) => {
    if (!composerEl.contains(event.relatedTarget)) {
      composerEl.classList.remove("file-drag-over");
    }
  });
  composerEl.addEventListener("drop", (event) => {
    composerEl.classList.remove("file-drag-over");
    const files = event.dataTransfer?.files;
    if (files?.length) {
      event.preventDefault();
      for (const file of files) {
        addImageFile(file);
      }
    }
  });

  /* ---------- Chrome bridge events ---------- */
  document.addEventListener("ZiaChat:Theme", (event) => {
    try {
      applyTheme(JSON.parse(event.detail));
    } catch {}
  });

  document.addEventListener("ZiaChat:Context", (event) => {
    try {
      applyContext(JSON.parse(event.detail));
    } catch {}
  });

  document.addEventListener("ZiaChat:Status", (event) => {
    try {
      applyStatus(JSON.parse(event.detail));
    } catch {}
  });

  document.addEventListener("ZiaChat:SnipState", (event) => {
    try {
      const payload = JSON.parse(event.detail);
      visionEnabled = !!payload?.active;
      visionBtn.setAttribute("aria-pressed", String(visionEnabled));
    } catch {}
  });

  document.addEventListener("ZiaChat:AddImage", (event) => {
    try {
      const payload = JSON.parse(event.detail);
      addImageBase64(payload || {});
    } catch {}
  });

  document.addEventListener("ZiaChat:History", (event) => {
    try {
      const payload = JSON.parse(event.detail);
      if (Array.isArray(payload?.threads)) {
        historyThreads = payload.threads;
        if (historyPopoverEl && !historyPopoverEl.hidden) {
          renderHistoryPopover();
        }
      }
    } catch {}
  });

  document.addEventListener("ZiaChat:ToggleHistory", () => {
    if (historyPopoverEl && !historyPopoverEl.hidden) {
      closeHistoryPopover();
    } else {
      openHistoryPopover();
    }
  });

  document.addEventListener("ZiaChat:Stream", (event) => {
    try {
      handleStreamEvent(JSON.parse(event.detail));
    } catch {}
  });

  document.addEventListener("ZiaChat:ImagesResult", (event) => {
    try {
      handleImagesResult(JSON.parse(event.detail));
    } catch {}
  });

  document.addEventListener("ZiaChat:AuthResult", (event) => {
    try {
      const res = JSON.parse(event.detail);
      const turnState = res?.requestId ? turnsById.get(res.requestId) : null;
      if (!turnState) {
        return;
      }
      if (res.ok) {
        sendPromptToHost(turnState);
      } else {
        turnState.noteEl.textContent = res.message || "Sign-in did not complete.";
        turnState.noteEl.classList.add("is-error");
        turnState.noteEl.hidden = false;
        const btn = turnState.authRowEl.querySelector(".msg-auth-btn");
        if (btn) {
          btn.disabled = false;
          btn.textContent = "Sign in with Google";
        }
      }
    } catch {}
  });

  document.addEventListener("ZiaChat:Submit", (event) => {
    try {
      const payload = JSON.parse(event.detail);
      if (payload?.text) {
        submitPrompt(payload.text);
      }
    } catch {}
  });

  document.addEventListener("ZiaChat:HandoffSubmit", (event) => {
    try {
      const payload = JSON.parse(event.detail);
      const text = typeof payload?.text === "string" ? payload.text.trim() : "";
      const imgs = [];
      if (payload?.image?.base64 && /^image\/[a-z0-9.+-]+$/i.test(payload.image.mimeType || "")) {
        const dataUrl = `data:${payload.image.mimeType};base64,${payload.image.base64}`;
        imgs.push({
          id: `img-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
          name: String(payload.image.name || "image.png").slice(0, 120),
          mimeType: payload.image.mimeType,
          base64: payload.image.base64,
          objectUrl: dataUrl,
        });
      }
      if (!text && !imgs.length) {
        return;
      }
      sweepPlayed = true;
      stopComposerSweep();
      closeContextPicker();
      closeHistoryPopover();
      appendTurn(text, imgs, [], false, { instant: true });
    } catch {}
  });

  document.addEventListener("ZiaChat:Focus", (event) => {
    let skipSweep = false;
    try {
      if (event?.detail) {
        skipSweep = !!JSON.parse(event.detail)?.skipSweep;
      }
    } catch {}
    if (skipSweep) {
      sweepPlayed = true;
      stopComposerSweep();
    }
    inputEl.focus();
    requestLazyWarm();
    if (!sweepPlayed && document.visibilityState === "visible") {
      requestAnimationFrame(() => playComposerSweep());
    }
  });

  // Paint default cached backdrop immediately, then notify chrome host
  paintBackdrop();
  root.dataset.ziaChatReady = "true";
  document.dispatchEvent(new CustomEvent("ZiaChat:Ready"));
  requestAnimationFrame(() => {
    if (document.visibilityState === "visible") {
      inputEl.focus();
      playComposerSweep();
    }
  });
})();
