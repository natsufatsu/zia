// Zia's Dia-inspired new tab page.
// Zero inline scripts, zero innerHTML with untrusted data, zero background timers.
// Talks to chrome via CustomEvent ("ZiaNewTab:Request" / "ZiaNewTab:Response").
"use strict";

(() => {
  const SVG_NS = "http://www.w3.org/2000/svg";
  const DEFAULT_PLACEHOLDER = "Search or enter address...";
  const MAX_SHORTCUTS = 8;
  const MAX_RESULT_ROWS = 5;
  const MAX_IMAGE_BYTES = 15 * 1024 * 1024;

  const root = document.documentElement;
  const composer = document.getElementById("composer");
  const composerSweep = document.getElementById("composer-sweep");
  const sweepBloomRect = document.getElementById("sweep-bloom-rect");
  const sweepRimRect = document.getElementById("sweep-rim-rect");
  const sweepRimMask = document.getElementById("composer-sweep-rim-mask");
  const sweepBloomMask = document.getElementById("composer-sweep-bloom-mask");
  const sweepRimL = document.getElementById("sweep-rim-l");
  const sweepRimR = document.getElementById("sweep-rim-r");
  const sweepBloomL = document.getElementById("sweep-bloom-l");
  const sweepBloomR = document.getElementById("sweep-bloom-r");
  const leadingIcon = document.getElementById("leading-icon");
  const input = document.getElementById("search-input");
  const tabToSearchHint = document.getElementById("tab-to-search-hint");
  const ttsLabel = document.getElementById("tts-label");
  const addImageBtn = document.getElementById("add-image-btn");
  const imageFileInput = document.getElementById("image-file-input");
  const attachmentsEl = document.getElementById("attachments");
  const searchModeClearBtn = document.getElementById("search-mode-clear");
  const sendBtn = document.getElementById("send-btn");
  const sendSiteIcon = document.getElementById("send-site-icon");
  const sendGoLabel = sendBtn.querySelector(".send-go-label");
  const resultsWrap = document.getElementById("results-wrap");
  const resultsEl = document.getElementById("results");
  const shortcutsEl = document.getElementById("shortcuts");
  const ctxMenu = document.getElementById("ctx-menu");
  const modalScrim = document.getElementById("modal-scrim");
  const form = document.getElementById("shortcut-form");
  const modalTitle = document.getElementById("modal-title");
  const titleInput = document.getElementById("shortcut-title");
  const urlInput = document.getElementById("shortcut-url");
  const modalError = document.getElementById("modal-error");
  const modalCancel = document.getElementById("modal-cancel");
  const emblemBtn = document.getElementById("emblem-btn");
  const emblemWrap = emblemBtn?.parentElement || null;
  const emblemFullSweepLayer = document.getElementById("emblem-full-sweep-layer");
  const emblemFullRimL = document.getElementById("emblem-full-rim-l");
  const emblemFullRimR = document.getElementById("emblem-full-rim-r");
  const emblemFullBloomL = document.getElementById("emblem-full-bloom-l");
  const emblemFullBloomR = document.getElementById("emblem-full-bloom-r");
  const emblemHoverLayer = document.getElementById("emblem-hover-layer");
  const emblemHoverRim = document.getElementById("emblem-hover-rim");
  const emblemHoverBloom = document.getElementById("emblem-hover-bloom");
  const settingsScrim = document.getElementById("settings-scrim");
  const settingsScrimBg = document.getElementById("settings-scrim-bg");
  const settingsCard3d = document.getElementById("settings-card-3d");
  const settingsFrontEmblem = document.getElementById("settings-front-emblem");
  const morphEmblemGlow = document.getElementById("morph-emblem-glow");
  const morphRimL = document.getElementById("morph-rim-l");
  const morphRimR = document.getElementById("morph-rim-r");
  const morphBloomL = document.getElementById("morph-bloom-l");
  const morphBloomR = document.getElementById("morph-bloom-r");
  const settingsPanel = document.getElementById("settings-panel");
  const settingsPanelInner = document.getElementById("settings-panel-inner");
  const settingsCloseBtn = document.getElementById("settings-close");
  const transparencyInput = document.getElementById("setting-transparency");
  const transparencyVal = document.getElementById("setting-transparency-val");
  const resetShortcutsBtn = document.getElementById("settings-reset-shortcuts");
  const openZiaSettingsBtn = document.getElementById("settings-open-zia");

  let nextReqId = 1;
  const pending = new Map();
  let items = [];
  let staleRowsTimer = 0;
  let pendingFreshItems = null;
  let selectedIndex = -1;
  let userMovedSelection = false;
  let shortcuts = [];
  let shortcutsSig = "";
  let searchEngineName = "";
  let searchSuggestionsEnabled = true;
  let askUsesChat = false;
  let morphInFlight = false;
  let navigatingOut = false;
  let sweepEnabled = true;
  let logoGlowMode = "full"; // "full" | "cursor"
  let siteButtonStyle = "solid"; // "minimal" | "solid"
  let currentSettings = null;
  let querySeq = 0;
  let dragIndex = -1;
  let ctxIndex = -1;
  let editingIndex = -1;
  let lastTyped = "";
  let activeQueryTyped = "";
  let allowAutofill = false;
  let queryAutofilled = false;
  let activeSearchMode = null; // { mode: "zenSite"|"engine", siteId?, engineName?, name, color?, icon? }
  let activeSiteSearchHint = null;
  let isComposing = false;
  let currentLeadingUrl = null;
  let attachedImage = null; // { name, mimeType, dataUrl, base64 }
  let sweepPlayed = false;
  let sweepRaf = 0;
  let sweepGeom = null;
  let emblemLoopLut = null;
  let emblemFullSweepRaf = 0;
  let emblemFullHovered = false;
  let emblemFullLeaveStart = 0;
  let emblemHoverRaf = 0;
  let emblemHoverTarget = false;
  let emblemHoverAlpha = 0;
  let emblemHoverS = 0;
  let emblemHoverTargetS = 0;
  let emblemHoverLastTs = 0;
  let morphArchSolid = null;
  let clickSweepActive = false;
  let clickSweepOriginS = 0;
  let settingsState = "closed"; // "closed" | "opening" | "open" | "closing"
  let settingsRaf = 0;
  let settingsProgress = 0;
  let settingsMorphGeom = null;
  let frontEmblemReady = false;
  let resetFeedbackTimer = 0;

  function stopComposerSweep() {
    if (sweepRaf) {
      cancelAnimationFrame(sweepRaf);
      sweepRaf = 0;
    }
    if (!composerSweep) {
      return;
    }
    composerSweep.classList.remove("sweeping");
    composerSweep.style.opacity = "";
    composerSweep.style.removeProperty("--sweep-color");
  }

  function syncComposerSweepGeom() {
    if (!composer || !composerSweep) {
      return false;
    }
    const w = composer.offsetWidth;
    const h = composer.offsetHeight;
    if (w < 40 || h < 40) {
      return false;
    }
    if (sweepGeom && sweepGeom.w === w && sweepGeom.h === h) {
      return true;
    }
    const x0 = 0.5;
    const y0 = 0.5;
    const r = Math.min(19.5, (h - 1) / 2, (w - 1) / 2);
    const bot = Math.max(0, w / 2 - (x0 + r));
    const arc = (Math.PI / 2) * r;
    const side = Math.max(0, h - 1 - 2 * r);
    sweepGeom = {
      w,
      h,
      cx: w / 2,
      x0,
      y0,
      y1: h - 0.5,
      r,
      bot,
      arc,
      side,
      top: bot,
      halfLen: bot + arc + side + arc + bot,
    };
    composerSweep.setAttribute("viewBox", `0 0 ${w} ${h}`);
    for (const mask of [sweepRimMask, sweepBloomMask]) {
      mask?.setAttribute("x", String(-40));
      mask?.setAttribute("y", String(-40));
      mask?.setAttribute("width", String(w + 80));
      mask?.setAttribute("height", String(h + 80));
    }
    for (const rect of [sweepBloomRect, sweepRimRect]) {
      rect?.setAttribute("x", String(x0));
      rect?.setAttribute("y", String(y0));
      rect?.setAttribute("width", String(w - 1));
      rect?.setAttribute("height", String(h - 1));
      rect?.setAttribute("rx", String(r));
      rect?.setAttribute("ry", String(r));
    }
    return true;
  }

  // Exact point + tangent angle along the left half-perimeter of the rounded
  // composer border, from bottom-center (u = 0) up around the left side to top-center (u = 1).
  function sampleSweepLeft(g, u) {
    let s = Math.max(0, Math.min(1, u)) * g.halfLen;
    if (s <= g.bot) {
      return { x: g.cx - s, y: g.y1, deg: 0 };
    }
    s -= g.bot;
    if (s <= g.arc) {
      const a = s / g.r;
      return {
        x: g.x0 + g.r - g.r * Math.sin(a),
        y: g.y1 - g.r + g.r * Math.cos(a),
        deg: (a * 180) / Math.PI,
      };
    }
    s -= g.arc;
    if (s <= g.side) {
      return { x: g.x0, y: g.y1 - g.r - s, deg: 90 };
    }
    s -= g.side;
    if (s <= g.arc) {
      const a = s / g.r;
      return {
        x: g.x0 + g.r - g.r * Math.cos(a),
        y: g.y0 + g.r - g.r * Math.sin(a),
        deg: 90 + (a * 180) / Math.PI,
      };
    }
    s -= g.arc;
    return { x: g.x0 + g.r + Math.min(s, g.top), y: g.y0, deg: 180 };
  }

  function renderComposerSweepAt(progress) {
    if (!sweepGeom || !composerSweep) {
      return;
    }
    const p = Math.max(0, Math.min(1, progress));
    // Smooth ease-in-out curve along the perimeter
    const eased = p < 0.5 ? 2 * p * p : 1 - Math.pow(-2 * p + 2, 2) / 2;
    const { x, y, deg } = sampleSweepLeft(sweepGeom, eased);
    const rx = sweepGeom.w - x;
    const leftTf = `translate(${x.toFixed(1)} ${y.toFixed(1)}) rotate(${deg.toFixed(1)})`;
    const rightTf = `translate(${rx.toFixed(1)} ${y.toFixed(1)}) rotate(${(-deg).toFixed(1)})`;
    sweepRimL?.setAttribute("transform", leftTf);
    sweepRimR?.setAttribute("transform", rightTf);
    sweepBloomL?.setAttribute("transform", leftTf);
    sweepBloomR?.setAttribute("transform", rightTf);
    // Smooth fade-in at bottom-center and gentle fade-out as both sides converge at top-center
    let alpha = 1;
    if (p < 0.14) {
      alpha = p / 0.14;
    } else if (p > 0.78) {
      alpha = (1 - p) / 0.22;
    }
    composerSweep.style.opacity = String(Math.max(0, Math.min(1, alpha)).toFixed(3));
  }

  function playComposerSweep(opts = null) {
    const force = !!opts?.force;
    const color = typeof opts?.color === "string" && opts.color ? opts.color : null;
    if (
      (!force && sweepPlayed) ||
      !sweepEnabled ||
      !composerSweep ||
      !composer ||
      document.visibilityState !== "visible" ||
      window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches
    ) {
      return;
    }
    if (sweepRaf) {
      cancelAnimationFrame(sweepRaf);
      sweepRaf = 0;
    }
    if (!syncComposerSweepGeom()) {
      return;
    }
    if (!force) {
      sweepPlayed = true;
    }
    if (color) {
      composerSweep.style.setProperty("--sweep-color", color);
    } else {
      composerSweep.style.removeProperty("--sweep-color");
    }
    composerSweep.classList.add("sweeping");
    const DURATION_MS = 560;
    const t0 = performance.now();
    renderComposerSweepAt(0);
    const tick = (now) => {
      const p = (now - t0) / DURATION_MS;
      if (p >= 1) {
        stopComposerSweep();
        return;
      }
      syncComposerSweepGeom();
      renderComposerSweepAt(p);
      sweepRaf = requestAnimationFrame(tick);
    };
    sweepRaf = requestAnimationFrame(tick);
  }

  // Closed-loop arc-length LUT around the full Dia arch perimeter (clockwise from top crest (60, 9)).
  function getEmblemLoopLut() {
    if (emblemLoopLut) {
      return emblemLoopLut;
    }
    const segs = [
      [60, 9, 87.6, 9, 110, 31.4, 110, 59],
      [110, 59, 110, 68.1, 107.5, 77, 102.9, 84.8],
      [102.9, 84.8, 100.1, 89.4, 97.6, 91.7, 92.8, 90.4],
      [92.8, 90.4, 81.5, 87.3, 71.5, 83.2, 60, 83.2],
      [60, 83.2, 48.5, 83.2, 38.5, 87.3, 27.2, 90.4],
      [27.2, 90.4, 22.4, 91.7, 19.9, 89.4, 17.1, 84.8],
      [17.1, 84.8, 12.5, 77, 10, 68.1, 10, 59],
      [10, 59, 10, 31.4, 32.4, 9, 60, 9],
    ];
    const STEPS = 24;
    const pts = [];
    let total = 0;
    for (let si = 0; si < segs.length; si++) {
      const [x0, y0, x1, y1, x2, y2, x3, y3] = segs[si];
      const start = si === 0 ? 0 : 1;
      for (let i = start; i <= STEPS; i++) {
        const t = i / STEPS;
        const mt = 1 - t;
        const x = mt * mt * mt * x0 + 3 * mt * mt * t * x1 + 3 * mt * t * t * x2 + t * t * t * x3;
        const y = mt * mt * mt * y0 + 3 * mt * mt * t * y1 + 3 * mt * t * t * y2 + t * t * t * y3;
        const dx = 3 * mt * mt * (x1 - x0) + 6 * mt * t * (x2 - x1) + 3 * t * t * (x3 - x2);
        const dy = 3 * mt * mt * (y1 - y0) + 6 * mt * t * (y2 - y1) + 3 * t * t * (y3 - y2);
        if (pts.length) {
          const prev = pts[pts.length - 1];
          total += Math.hypot(x - prev.x, y - prev.y);
        }
        pts.push({ s: total, x, y, dx, dy });
      }
    }
    emblemLoopLut = { pts, total };
    return emblemLoopLut;
  }

  function sampleEmblemLoop(s) {
    const { pts, total } = getEmblemLoopLut();
    const wrapped = ((s % total) + total) % total;
    let lo = 0;
    let hi = pts.length - 1;
    while (lo + 1 < hi) {
      const mid = (lo + hi) >> 1;
      if (pts[mid].s <= wrapped) {
        lo = mid;
      } else {
        hi = mid;
      }
    }
    const a = pts[lo];
    const b = pts[hi];
    const span = b.s - a.s;
    const f = span > 1e-6 ? (wrapped - a.s) / span : 0;
    const x = a.x + (b.x - a.x) * f;
    const y = a.y + (b.y - a.y) * f;
    const dx = a.dx + (b.dx - a.dx) * f;
    const dy = a.dy + (b.dy - a.dy) * f;
    return {
      x,
      y,
      deg: (Math.atan2(dy, dx) * 180) / Math.PI,
    };
  }

  function nearestEmblemS(clientX, clientY) {
    const { pts, total } = getEmblemLoopLut();
    const rect = emblemBtn?.getBoundingClientRect();
    if (!rect || rect.width < 1 || rect.height < 1) {
      return total * 0.5;
    }
    const vx = ((clientX - rect.left) / rect.width) * 120;
    const vy = ((clientY - rect.top) / rect.height) * 96;
    let bestD2 = Infinity;
    let bestS = total * 0.5;
    for (let i = 0; i < pts.length - 1; i++) {
      const pt = pts[i];
      const ddx = vx - pt.x;
      const ddy = vy - pt.y;
      const d2 = ddx * ddx + ddy * ddy;
      if (d2 < bestD2) {
        bestD2 = d2;
        bestS = pt.s;
      }
    }
    return bestS;
  }

  function stopEmblemFullSweep() {
    if (emblemFullSweepRaf) {
      cancelAnimationFrame(emblemFullSweepRaf);
      emblemFullSweepRaf = 0;
    }
    emblemFullLeaveStart = 0;
    if (emblemFullSweepLayer) {
      emblemFullSweepLayer.classList.remove("sweeping");
      emblemFullSweepLayer.style.opacity = "";
    }
  }

  function renderEmblemFullSweepAt(progress, opacityScale = 1) {
    if (!emblemFullSweepLayer) {
      return;
    }
    const { total } = getEmblemLoopLut();
    const p = Math.max(0, Math.min(1, progress));
    const eased = p < 0.5 ? 2 * p * p : 1 - Math.pow(-2 * p + 2, 2) / 2;
    // Bottom-center (60, 80.5) is exactly half-way around the symmetric clockwise loop from top crest (60, 9)
    const originS = total * 0.5;
    const dist = eased * (total * 0.5);
    const leftPt = sampleEmblemLoop(originS + dist);
    const rightPt = sampleEmblemLoop(originS - dist);
    const leftTf = `translate(${leftPt.x.toFixed(2)} ${leftPt.y.toFixed(2)}) rotate(${leftPt.deg.toFixed(1)})`;
    const rightTf = `translate(${rightPt.x.toFixed(2)} ${rightPt.y.toFixed(2)}) rotate(${rightPt.deg.toFixed(1)})`;
    emblemFullRimL?.setAttribute("transform", leftTf);
    emblemFullBloomL?.setAttribute("transform", leftTf);
    emblemFullRimR?.setAttribute("transform", rightTf);
    emblemFullBloomR?.setAttribute("transform", rightTf);
    let alpha = 1;
    if (p < 0.14) {
      alpha = p / 0.14;
    } else if (p > 0.74) {
      alpha = (1 - p) / 0.26;
    }
    emblemFullSweepLayer.style.opacity = Math.max(0, Math.min(1, alpha * opacityScale)).toFixed(3);
  }

  function playEmblemFullSweep() {
    if (
      logoGlowMode !== "full" ||
      !emblemFullSweepLayer ||
      settingsState !== "closed" ||
      window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches
    ) {
      return;
    }
    if (emblemFullSweepRaf) {
      cancelAnimationFrame(emblemFullSweepRaf);
      emblemFullSweepRaf = 0;
    }
    emblemFullLeaveStart = 0;
    emblemFullSweepLayer.classList.add("sweeping");
    const DURATION_MS = 520;
    const LEAVE_FADE_MS = 180;
    const t0 = performance.now();
    renderEmblemFullSweepAt(0, 1);
    const tick = (now) => {
      const p = (now - t0) / DURATION_MS;
      if (p >= 1) {
        stopEmblemFullSweep();
        return;
      }
      let scale = 1;
      if (!emblemFullHovered) {
        if (!emblemFullLeaveStart) {
          emblemFullLeaveStart = now;
        }
        const fade = 1 - (now - emblemFullLeaveStart) / LEAVE_FADE_MS;
        if (fade <= 0) {
          stopEmblemFullSweep();
          return;
        }
        scale = fade;
      }
      renderEmblemFullSweepAt(p, scale);
      emblemFullSweepRaf = requestAnimationFrame(tick);
    };
    emblemFullSweepRaf = requestAnimationFrame(tick);
  }

  function hideEmblemHoverGlow() {
    stopEmblemFullSweep();
    emblemFullHovered = false;
    if (emblemHoverRaf) {
      cancelAnimationFrame(emblemHoverRaf);
      emblemHoverRaf = 0;
    }
    emblemHoverTarget = false;
    emblemHoverAlpha = 0;
    emblemHoverLastTs = 0;
    if (emblemHoverLayer) {
      emblemHoverLayer.classList.remove("active");
      emblemHoverLayer.style.opacity = "";
    }
  }

  function applyLogoGlowMode(mode) {
    const next = mode === "cursor" ? "cursor" : "full";
    if (next !== logoGlowMode) {
      logoGlowMode = next;
      hideEmblemHoverGlow();
    }
    root.dataset.logoGlow = logoGlowMode;
    if (settingsScrim) {
      for (const btn of settingsScrim.querySelectorAll('[data-setting-segment="logoGlow"] .nt-seg-btn')) {
        btn.setAttribute("aria-checked", String(btn.dataset.value === logoGlowMode));
      }
    }
  }

  function applySiteButtonStyle(style) {
    const next = style === "minimal" ? "minimal" : "solid";
    const changed = next !== siteButtonStyle;
    siteButtonStyle = next;
    root.dataset.siteBtnStyle = siteButtonStyle;
    if (settingsScrim) {
      for (const btn of settingsScrim.querySelectorAll('[data-setting-segment="siteButtonStyle"] .nt-seg-btn')) {
        btn.setAttribute("aria-checked", String(btn.dataset.value === siteButtonStyle));
      }
    }
    if (changed && activeSearchMode) {
      renderSearchModePill();
    }
  }

  function renderEmblemHoverSpot() {
    if (!emblemHoverLayer) {
      return;
    }
    const { x, y, deg } = sampleEmblemLoop(emblemHoverS);
    const tf = `translate(${x.toFixed(2)} ${y.toFixed(2)}) rotate(${deg.toFixed(1)})`;
    emblemHoverRim?.setAttribute("transform", tf);
    emblemHoverBloom?.setAttribute("transform", tf);
    emblemHoverLayer.style.opacity = Math.max(0, Math.min(1, emblemHoverAlpha)).toFixed(3);
  }

  function ensureEmblemHoverTick() {
    if (emblemHoverRaf || !emblemHoverLayer) {
      return;
    }
    emblemHoverLayer.classList.add("active");
    emblemHoverLastTs = performance.now();
    const tick = (now) => {
      const dt = Math.min(0.05, Math.max(0.001, (now - emblemHoverLastTs) / 1000));
      emblemHoverLastTs = now;
      const { total } = getEmblemLoopLut();

      // Shortest signed delta around the closed arch loop
      let delta = ((emblemHoverTargetS - emblemHoverS) % total + total) % total;
      if (delta > total / 2) {
        delta -= total;
      }
      const posStep = 1 - Math.exp(-dt * 28);
      if (Math.abs(delta) < 0.15) {
        emblemHoverS = emblemHoverTargetS;
      } else {
        emblemHoverS = ((emblemHoverS + delta * posStep) % total + total) % total;
      }

      const targetAlpha = emblemHoverTarget ? 1 : 0;
      const alphaRate = emblemHoverTarget ? 1 / 0.15 : 1 / 0.19;
      if (emblemHoverAlpha < targetAlpha) {
        emblemHoverAlpha = Math.min(targetAlpha, emblemHoverAlpha + dt * alphaRate);
      } else if (emblemHoverAlpha > targetAlpha) {
        emblemHoverAlpha = Math.max(targetAlpha, emblemHoverAlpha - dt * alphaRate);
      }

      renderEmblemHoverSpot();

      const settledPos = Math.abs(delta) < 0.15;
      const settledAlpha = Math.abs(emblemHoverAlpha - targetAlpha) < 0.002;
      if (settledPos && settledAlpha) {
        emblemHoverRaf = 0;
        if (!emblemHoverTarget) {
          emblemHoverLayer.classList.remove("active");
          emblemHoverLayer.style.opacity = "";
        }
        return;
      }
      emblemHoverRaf = requestAnimationFrame(tick);
    };
    emblemHoverRaf = requestAnimationFrame(tick);
  }

  function renderMorphClickSweep(sweepP) {
    if (!morphEmblemGlow) {
      return;
    }
    if (!clickSweepActive || sweepP >= 1) {
      morphEmblemGlow.classList.remove("sweeping");
      morphEmblemGlow.style.opacity = "";
      return;
    }
    const { total } = getEmblemLoopLut();
    const p = Math.max(0, Math.min(1, sweepP));
    const eased = p < 0.5 ? 2 * p * p : 1 - Math.pow(-2 * p + 2, 2) / 2;
    const dist = eased * (total / 2);
    const leftPt = sampleEmblemLoop(clickSweepOriginS - dist);
    const rightPt = sampleEmblemLoop(clickSweepOriginS + dist);
    const leftTf = `translate(${leftPt.x.toFixed(2)} ${leftPt.y.toFixed(2)}) rotate(${leftPt.deg.toFixed(1)})`;
    const rightTf = `translate(${rightPt.x.toFixed(2)} ${rightPt.y.toFixed(2)}) rotate(${rightPt.deg.toFixed(1)})`;
    morphRimL?.setAttribute("transform", leftTf);
    morphBloomL?.setAttribute("transform", leftTf);
    morphRimR?.setAttribute("transform", rightTf);
    morphBloomR?.setAttribute("transform", rightTf);
    const alpha = p > 0.78 ? (1 - p) / 0.22 : 1;
    morphEmblemGlow.classList.add("sweeping");
    morphEmblemGlow.style.opacity = Math.max(0, Math.min(1, alpha)).toFixed(3);
  }

  function request(type, payload = {}) {
    const id = nextReqId++;
    return new Promise((resolve) => {
      pending.set(id, resolve);
      document.dispatchEvent(new CustomEvent("ZiaNewTab:Request", { detail: JSON.stringify({ id, type, payload }) }));
      setTimeout(() => {
        if (pending.has(id)) {
          pending.delete(id);
          resolve(null);
        }
      }, 6000);
    });
  }

  document.addEventListener("ZiaNewTab:Response", (event) => {
    let msg;
    try {
      msg = JSON.parse(event.detail);
    } catch {
      return;
    }
    const resolve = pending.get(msg?.id);
    if (resolve) {
      pending.delete(msg.id);
      resolve(msg.data ?? null);
    }
  });

  document.addEventListener("ZiaNewTab:Theme", (event) => {
    try {
      applyTheme(JSON.parse(event.detail));
    } catch {
      // ignore malformed theme payloads
    }
  });

  document.addEventListener("ZiaNewTab:Settings", (event) => {
    try {
      applySettings(JSON.parse(event.detail));
    } catch {
      // ignore malformed settings payloads
    }
  });

  document.addEventListener("ZiaNewTab:QueryUpdate", (event) => {
    let data;
    try {
      data = JSON.parse(event.detail);
    } catch {
      return;
    }
    handleNativeQueryUpdate(data);
  });

  document.addEventListener("ZiaNewTab:Shortcuts", (event) => {
    try {
      const data = JSON.parse(event.detail);
      if (Array.isArray(data?.shortcuts)) {
        const nextSig = JSON.stringify(data.shortcuts);
        if (nextSig !== shortcutsSig) {
          shortcuts = data.shortcuts;
          shortcutsSig = nextSig;
          renderShortcuts();
        }
      }
    } catch {
      // ignore malformed shortcut payloads
    }
  });

  document.addEventListener("ZiaNewTab:Focus", () => {
    input?.focus();
    if (!sweepPlayed && document.visibilityState === "visible") {
      requestAnimationFrame(playComposerSweep);
    }
  });

  document.addEventListener("visibilitychange", () => {
    if (!sweepPlayed && document.visibilityState === "visible") {
      requestAnimationFrame(playComposerSweep);
    }
  });

  function applyTheme(theme) {
    if (!theme) {
      return;
    }
    root.dataset.theme = theme.light ? "light" : "dark";
    if (theme.accent) {
      root.style.setProperty("--nt-accent", theme.accent);
    }
    if (theme.accentRgb) {
      root.style.setProperty("--nt-accent-rgb", theme.accentRgb);
    }
    if (theme.accentARgb) {
      root.style.setProperty("--nt-accent-a-rgb", theme.accentARgb);
    } else if (theme.accentRgb) {
      root.style.setProperty("--nt-accent-a-rgb", theme.accentRgb);
    }
    if (theme.accentBRgb) {
      root.style.setProperty("--nt-accent-b-rgb", theme.accentBRgb);
    } else if (theme.accentRgb) {
      root.style.setProperty("--nt-accent-b-rgb", theme.accentRgb);
    }
    if (theme.spaceA) {
      root.style.setProperty("--nt-space-a", theme.spaceA);
    }
    if (theme.spaceB) {
      root.style.setProperty("--nt-space-b", theme.spaceB);
    }
    if (theme.bgBase) {
      root.style.setProperty("--nt-bg-base", theme.bgBase);
    }
    if (theme.cardBg) {
      root.style.setProperty("--nt-card-bg", theme.cardBg);
    }
    if (theme.cardBgFocus) {
      root.style.setProperty("--nt-card-bg-focus", theme.cardBgFocus);
    }
    if (theme.cardBorder) {
      root.style.setProperty("--nt-card-border", theme.cardBorder);
    }
    if (theme.cardBorderFocus) {
      root.style.setProperty("--nt-card-border-focus", theme.cardBorderFocus);
    }
    if (typeof theme.searchEngineName === "string") {
      searchEngineName = theme.searchEngineName;
      updatePlaceholder();
    }
    if (typeof theme.searchSuggestions === "boolean") {
      searchSuggestionsEnabled = theme.searchSuggestions;
    }
    if (typeof theme.askUsesChat === "boolean") {
      askUsesChat = theme.askUsesChat;
    }
    if (typeof theme.backdropOpacity === "number" && Number.isFinite(theme.backdropOpacity)) {
      root.style.setProperty("--nt-backdrop-opacity", String(theme.backdropOpacity));
    }
    if (typeof theme.showShortcuts === "boolean") {
      shortcutsEl.hidden = !theme.showShortcuts;
    }
    if (typeof theme.sweepEnabled === "boolean") {
      sweepEnabled = theme.sweepEnabled;
    }
    if (theme.logoGlow === "full" || theme.logoGlow === "cursor") {
      applyLogoGlowMode(theme.logoGlow);
    }
    if (theme.siteButtonStyle === "minimal" || theme.siteButtonStyle === "solid") {
      applySiteButtonStyle(theme.siteButtonStyle);
    }
  }

  function applySettings(settings) {
    if (!settings || typeof settings !== "object") {
      return;
    }
    currentSettings = { ...(currentSettings || {}), ...settings };
    if (typeof settings.backdropOpacity === "number" && Number.isFinite(settings.backdropOpacity)) {
      root.style.setProperty("--nt-backdrop-opacity", String(settings.backdropOpacity));
    }
    if (typeof settings.transparency === "number" && Number.isFinite(settings.transparency)) {
      const pct = Math.max(0, Math.min(45, Math.round(settings.transparency)));
      if (transparencyInput && document.activeElement !== transparencyInput) {
        transparencyInput.value = String(pct);
      }
      if (transparencyVal) {
        transparencyVal.textContent = `${pct}%`;
      }
    }
    if (typeof settings.sweep === "boolean") {
      sweepEnabled = settings.sweep;
      if (!sweepEnabled) {
        stopComposerSweep();
      }
    }
    if (settings.logoGlow === "full" || settings.logoGlow === "cursor") {
      applyLogoGlowMode(settings.logoGlow);
    }
    if (settings.siteButtonStyle === "minimal" || settings.siteButtonStyle === "solid") {
      applySiteButtonStyle(settings.siteButtonStyle);
    }
    if (typeof settings.showShortcuts === "boolean") {
      shortcutsEl.hidden = !settings.showShortcuts;
    }
    if (typeof settings.suggestSearches === "boolean") {
      searchSuggestionsEnabled = settings.suggestSearches;
    }
    if (typeof settings.askUsesChat === "boolean") {
      askUsesChat = settings.askUsesChat;
    }
    if (settingsScrim) {
      for (const sw of settingsScrim.querySelectorAll("[data-setting-switch]")) {
        const key = sw.dataset.settingSwitch;
        if (key && typeof settings[key] === "boolean") {
          sw.setAttribute("aria-checked", String(settings[key]));
        }
      }
    }
  }

  function updatePlaceholder() {
    if (attachedImage) {
      input.placeholder = "Search or ask about this image...";
    } else if (activeSearchMode?.name) {
      input.placeholder = `Search ${activeSearchMode.name}...`;
    } else if (searchEngineName) {
      input.placeholder = `Search ${searchEngineName} or enter address...`;
    } else {
      input.placeholder = DEFAULT_PLACEHOLDER;
    }
  }

  function extractIconAccentColor(img) {
    try {
      const canvas = document.createElement("canvas");
      canvas.width = 16;
      canvas.height = 16;
      const ctx = canvas.getContext("2d", { willReadFrequently: true });
      if (!ctx) {
        return null;
      }
      ctx.drawImage(img, 0, 0, 16, 16);
      const data = ctx.getImageData(0, 0, 16, 16).data;
      let rSum = 0;
      let gSum = 0;
      let bSum = 0;
      let wSum = 0;
      for (let i = 0; i < data.length; i += 4) {
        const a = data[i + 3];
        if (a < 140) {
          continue;
        }
        const r = data[i];
        const g = data[i + 1];
        const b = data[i + 2];
        const max = Math.max(r, g, b);
        const min = Math.min(r, g, b);
        const sat = max > 0 ? (max - min) / max : 0;
        const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
        // Skip near-white / near-black / near-gray pixels so brand color dominates
        if (sat < 0.22 || lum > 0.92 || lum < 0.08) {
          continue;
        }
        const w = sat * sat * (a / 255);
        rSum += r * w;
        gSum += g * w;
        bSum += b * w;
        wSum += w;
      }
      if (wSum < 0.4) {
        return null;
      }
      const rr = Math.round(rSum / wSum);
      const gg = Math.round(gSum / wSum);
      const bb = Math.round(bSum / wSum);
      return `rgb(${rr}, ${gg}, ${bb})`;
    } catch {
      return null;
    }
  }

  function updateSendState() {
    const hasText = !!input.value.trim();
    sendBtn.disabled = !hasText && !attachedImage && !activeSearchMode;
    const active = selectedIndex >= 0 ? items[selectedIndex] : null;
    const isSiteMode = !!activeSearchMode && !attachedImage;
    sendBtn.classList.toggle("site-mode", isSiteMode);
    if (searchModeClearBtn) {
      searchModeClearBtn.hidden = !isSiteMode;
    }
    if (sendGoLabel) {
      if (attachedImage) {
        sendGoLabel.textContent = active?.kind === "image-ask" ? "Ask" : "Lens";
      } else if (isSiteMode) {
        const siteName = (activeSearchMode.name || activeSearchMode.engineName || "").trim();
        sendGoLabel.replaceChildren();
        if (siteName) {
          sendGoLabel.append(document.createTextNode("Search "));
          const nameSpan = document.createElement("span");
          nameSpan.className = "send-site-name";
          nameSpan.textContent = siteName;
          sendGoLabel.append(nameSpan);
        } else {
          sendGoLabel.textContent = "Search";
        }
      } else if (active?.kind === "ask") {
        sendGoLabel.textContent = "Ask";
      } else if (active?.kind === "tab" || active?.kind === "space") {
        sendGoLabel.textContent = "Switch";
      } else if (active?.kind === "calculator") {
        sendGoLabel.textContent = "Copy";
      } else if (active?.kind === "action") {
        sendGoLabel.textContent = "Run";
      } else if (
        active?.kind === "search" ||
        active?.kind === "recent-search" ||
        active?.kind === "engine" ||
        active?.kind === "site-search"
      ) {
        sendGoLabel.textContent = "Search";
      } else {
        sendGoLabel.textContent = "Go";
      }
    }
    sendBtn.setAttribute(
      "aria-label",
      attachedImage
        ? active?.kind === "image-ask"
          ? "Ask about this image"
          : "Search with Google Lens"
        : isSiteMode
          ? `Search ${activeSearchMode.name || activeSearchMode.engineName || ""}`.trim()
          : "Search"
    );
  }

  function renderSiteSearchHint() {
    if (!tabToSearchHint || !ttsLabel) {
      return;
    }
    if (!activeSiteSearchHint || activeSearchMode || attachedImage || !input.value.trim()) {
      tabToSearchHint.hidden = true;
      ttsLabel.textContent = "";
      return;
    }
    ttsLabel.textContent = activeSiteSearchHint.label || `Search ${activeSiteSearchHint.name}`;
    tabToSearchHint.hidden = false;
  }

  const MONO_SITE_GLYPHS = {
    youtube: {
      color: "#ff0033",
      d: "M5.2 4.5h13.6A4.2 4.2 0 0 1 23 8.7v6.6a4.2 4.2 0 0 1-4.2 4.2H5.2A4.2 4.2 0 0 1 1 15.3V8.7a4.2 4.2 0 0 1 4.2-4.2ZM10 9.1v5.8l5.7-2.9L10 9.1Z",
      rule: "evenodd",
    },
    spotify: {
      color: "#1db954",
      d: "M12 1a11 11 0 1 0 0 22 11 11 0 0 0 0-22ZM6.6 9.3c3.7-1.1 7.9-.9 11 .9a.95.95 0 0 1-.95 1.65c-2.7-1.55-6.4-1.7-9.55-.75a.95.95 0 0 1-.5-1.8Zm.8 3.2c3-.85 6.4-.65 9 .85a.85.85 0 0 1-.85 1.48c-2.25-1.3-5.2-1.45-7.7-.72a.85.85 0 0 1-.45-1.61Zm.85 3c2.35-.55 5-.4 7.1.72a.75.75 0 0 1-.7 1.33c-1.8-.95-4.05-1.08-6.05-.6a.75.75 0 0 1-.35-1.45Z",
      rule: "evenodd",
    },
    reddit: {
      color: "#ff4500",
      d: "M12 1a11 11 0 1 0 0 22 11 11 0 0 0 0-22Zm4.7 5.2a1.4 1.4 0 1 1 0 2.8 1.4 1.4 0 0 1-1.3-.9l-2-.4-1 2.7c1.9.1 3.6.7 4.8 1.6a1.6 1.6 0 1 1 1.7 2.5c0 .3.1.5.1.8 0 2.5-3.1 4.5-7 4.5s-7-2-7-4.5c0-.3 0-.5.1-.8a1.6 1.6 0 1 1 1.7-2.5c1.2-.9 2.9-1.5 4.8-1.6l1.2-3.4a.7.7 0 0 1 .8-.4l2.7.6a1.4 1.4 0 0 1 .4-.6Zm-7 6.8a1.2 1.2 0 1 0 0 2.4 1.2 1.2 0 0 0 0-2.4Zm4.6 0a1.2 1.2 0 1 0 0 2.4 1.2 1.2 0 0 0 0-2.4Z",
      rule: "evenodd",
    },
    github: {
      color: "#24292e",
      d: "M12 1.5a10.5 10.5 0 0 0-3.32 20.46c.52.1.72-.23.72-.5v-1.78c-2.92.64-3.54-1.4-3.54-1.4-.48-1.22-1.17-1.54-1.17-1.54-.95-.65.07-.64.07-.64 1.05.08 1.6 1.08 1.6 1.08.94 1.6 2.46 1.14 3.06.87.1-.68.37-1.14.67-1.4-2.33-.26-4.78-1.16-4.78-5.18 0-1.15.41-2.08 1.08-2.82-.11-.26-.47-1.33.1-2.77 0 0 .88-.28 2.89 1.08a10 10 0 0 1 5.26 0c2-1.36 2.88-1.08 2.88-1.08.58 1.44.22 2.51.11 2.77.67.74 1.08 1.67 1.08 2.82 0 4.03-2.45 4.91-4.79 5.17.38.33.71.97.71 1.96v2.9c0 .28.19.61.73.5A10.5 10.5 0 0 0 12 1.5Z",
      rule: "nonzero",
    },
    twitch: {
      color: "#9146ff",
      d: "M4.2 2 2 5.7v13.6h4.6V22l2.9-2.7h3.8L21 12V2H4.2Zm14.8 9.1-3.1 3.1h-4.4l-2.6 2.5v-2.5H5.5V4h13.5v7.1ZM15.5 6.8h-1.8v4.8h1.8V6.8Zm-4.8 0H8.9v4.8h1.8V6.8Z",
      rule: "evenodd",
    },
    twitter: {
      color: "#0f1419",
      d: "M18.24 2.25h3.31l-7.23 8.26L22.82 21.75h-6.66l-5.22-6.82-5.97 6.82H1.66l7.73-8.84L1.25 2.25h6.83l4.71 6.23 5.45-6.23Zm-1.16 17.52h1.83L7.08 4.13H5.12l11.96 15.64Z",
      rule: "nonzero",
    },
    wikipedia: {
      color: "#3366cc",
      d: "M2 5.5h2.6l3.1 9.6 2.9-8.8h2.8l2.9 8.8 3.1-9.6H22l-4.6 13.5h-2.5L12 10.3 9.1 19H6.6L2 5.5Z",
      rule: "nonzero",
    },
    "hacker-news": {
      color: "#ff6600",
      d: "M4.5 2h15A2.5 2.5 0 0 1 22 4.5v15a2.5 2.5 0 0 1-2.5 2.5h-15A2.5 2.5 0 0 1 2 19.5v-15A2.5 2.5 0 0 1 4.5 2Zm2.8 4.3 3.7 7.1V18h2v-4.6l3.7-7.1h-2.2l-2.5 5-2.5-5H7.3Z",
      rule: "evenodd",
    },
    google: {
      color: "#4285f4",
      d: "M21.35 11.1H12v2.9h5.35c-.23 1.25-.94 2.31-2 3.01v2.5h3.23c1.89-1.74 2.97-4.3 2.97-7.35 0-.71-.07-1.39-.2-2.06ZM12 21.5c2.7 0 4.96-.9 6.61-2.43l-3.23-2.5c-.9.6-2.04.96-3.38.96-2.6 0-4.8-1.76-5.59-4.12H3.07v2.58A9.99 9.99 0 0 0 12 21.5ZM6.41 13.41A6.01 6.01 0 0 1 6.1 12c0-.49.09-.97.31-1.41V8.01H3.07A9.99 9.99 0 0 0 2 12c0 1.61.39 3.14 1.07 4.49l3.34-3.08ZM12 6.47c1.47 0 2.79.51 3.83 1.5l2.87-2.87C16.95 3.47 14.7 2.5 12 2.5A9.99 9.99 0 0 0 3.07 8.01l3.34 2.58C7.2 8.23 9.4 6.47 12 6.47Z",
      rule: "nonzero",
    },
  };

  function lookupMonoSiteGlyph(siteId, name) {
    const idKey = (siteId || "").toLowerCase().trim();
    if (idKey && MONO_SITE_GLYPHS[idKey]) {
      return MONO_SITE_GLYPHS[idKey];
    }
    const n = (name || "").toLowerCase().trim();
    if (!n) {
      return null;
    }
    if (MONO_SITE_GLYPHS[n]) {
      return MONO_SITE_GLYPHS[n];
    }
    if (n.includes("youtube")) return MONO_SITE_GLYPHS.youtube;
    if (n.includes("spotify")) return MONO_SITE_GLYPHS.spotify;
    if (n.includes("reddit")) return MONO_SITE_GLYPHS.reddit;
    if (n.includes("github")) return MONO_SITE_GLYPHS.github;
    if (n.includes("twitch")) return MONO_SITE_GLYPHS.twitch;
    if (n === "x" || n.includes("twitter")) return MONO_SITE_GLYPHS.twitter;
    if (n.includes("wikipedia")) return MONO_SITE_GLYPHS.wikipedia;
    if (n.includes("hacker news")) return MONO_SITE_GLYPHS["hacker-news"];
    if (n === "google" || n.startsWith("google ")) return MONO_SITE_GLYPHS.google;
    return null;
  }

  function createMonoGlyphSvg(glyph) {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("class", "send-site-glyph");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("aria-hidden", "true");
    const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
    path.setAttribute("fill", "currentColor");
    if (glyph.rule && glyph.rule !== "nonzero") {
      path.setAttribute("fill-rule", glyph.rule);
    }
    path.setAttribute("d", glyph.d);
    svg.append(path);
    return svg;
  }

  function resolveReadableSiteColors(colorStr) {
    if (!colorStr || typeof colorStr !== "string") {
      return null;
    }
    let r = 0;
    let g = 0;
    let b = 0;
    const hex = colorStr.trim().match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i);
    if (hex) {
      const h = hex[1].length === 3
        ? hex[1].split("").map((c) => c + c).join("")
        : hex[1];
      r = parseInt(h.slice(0, 2), 16);
      g = parseInt(h.slice(2, 4), 16);
      b = parseInt(h.slice(4, 6), 16);
    } else {
      const rgb = colorStr.trim().match(/^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i);
      if (!rgb) {
        return null;
      }
      r = Number(rgb[1]);
      g = Number(rgb[2]);
      b = Number(rgb[3]);
    }
    const toLin = (c) => {
      const v = c / 255;
      return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
    };
    const relLum = (rr, gg, bb) => 0.2126 * toLin(rr) + 0.7152 * toLin(gg) + 0.0722 * toLin(bb);
    const contrast = (l1, l2) => (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
    const lum = relLum(r, g, b);
    const rn = r / 255;
    const gn = g / 255;
    const bn = b / 255;
    const max = Math.max(rn, gn, bn);
    const min = Math.min(rn, gn, bn);
    const d = max - min;
    const l0 = (max + min) / 2;
    let h = 0;
    let s = 0;
    if (d > 0) {
      s = d / (1 - Math.abs(2 * l0 - 1));
      if (max === rn) {
        h = ((gn - bn) / d + (gn < bn ? 6 : 0)) / 6;
      } else if (max === gn) {
        h = ((bn - rn) / d + 2) / 6;
      } else {
        h = ((rn - gn) / d + 4) / 6;
      }
    }
    const hslToRgb = (hh, ss, ll) => {
      const c = (1 - Math.abs(2 * ll - 1)) * ss;
      const x = c * (1 - Math.abs(((hh * 6) % 2) - 1));
      const m = ll - c / 2;
      const sector = Math.floor(hh * 6) % 6;
      let rr = 0;
      let gg = 0;
      let bb = 0;
      if (sector === 0) [rr, gg, bb] = [c, x, 0];
      else if (sector === 1) [rr, gg, bb] = [x, c, 0];
      else if (sector === 2) [rr, gg, bb] = [0, c, x];
      else if (sector === 3) [rr, gg, bb] = [0, x, c];
      else if (sector === 4) [rr, gg, bb] = [x, 0, c];
      else [rr, gg, bb] = [c, 0, x];
      return [
        Math.round((rr + m) * 255),
        Math.round((gg + m) * 255),
        Math.round((bb + m) * 255),
      ];
    };
    const tuneForBg = (bgLum, targetC, sCap, lighten) => {
      const sAdj = Math.min(s, sCap);
      let lo = lighten ? l0 : 0;
      let hi = lighten ? 0.92 : l0;
      for (let i = 0; i < 20; i++) {
        const mid = (lo + hi) / 2;
        const [rr, gg, bb] = hslToRgb(h, sAdj, mid);
        const ok = contrast(bgLum, relLum(rr, gg, bb)) >= targetC;
        if (lighten) {
          if (ok) hi = mid;
          else lo = mid;
        } else {
          if (ok) lo = mid;
          else hi = mid;
        }
      }
      const [rr, gg, bb] = hslToRgb(h, sAdj, lighten ? hi : lo);
      return `rgb(${rr}, ${gg}, ${bb})`;
    };

    // Text color on off-white pill (#eceef2, lum ≈ 0.855)
    const textOnLight = contrast(0.855, lum) >= 5.2 ? colorStr : tuneForBg(0.855, 5.2, 0.88, false);
    // Text color on dark pill (#1a1d24, lum ≈ 0.012)
    const textOnDark = contrast(0.012, lum) >= 5.5 ? colorStr : tuneForBg(0.012, 5.5, 0.88, true);

    if (lum >= 0.52) {
      return { bg: colorStr, ink: "#14151a", textOnLight, textOnDark };
    }
    if (1.05 / (lum + 0.05) >= 7.2) {
      return { bg: colorStr, ink: "#ffffff", textOnLight, textOnDark };
    }
    const bg = tuneForBg(1.0, 7.2, 0.78, false);
    return { bg, ink: "#ffffff", textOnLight, textOnDark };
  }

  function applySendSiteColor(colorStr) {
    const resolved = resolveReadableSiteColors(colorStr);
    if (resolved) {
      sendBtn.style.setProperty("--sm-color", resolved.bg);
      sendBtn.style.setProperty("--sm-ink", resolved.ink);
      sendBtn.style.setProperty("--sm-text-light", resolved.textOnLight);
      sendBtn.style.setProperty("--sm-text-dark", resolved.textOnDark);
    } else if (colorStr) {
      sendBtn.style.setProperty("--sm-color", colorStr);
      sendBtn.style.removeProperty("--sm-ink");
      sendBtn.style.removeProperty("--sm-text-light");
      sendBtn.style.removeProperty("--sm-text-dark");
    } else {
      sendBtn.style.removeProperty("--sm-color");
      sendBtn.style.setProperty("--sm-ink", "var(--nt-send-ready-ink)");
      sendBtn.style.removeProperty("--sm-text-light");
      sendBtn.style.removeProperty("--sm-text-dark");
    }
  }

  function renderSearchModePill() {
    if (!sendBtn || !sendSiteIcon) {
      return;
    }
    if (!activeSearchMode || attachedImage) {
      sendBtn.classList.remove("site-mode", "has-badge");
      sendBtn.style.removeProperty("--sm-color");
      sendBtn.style.removeProperty("--sm-ink");
      sendBtn.style.removeProperty("--sm-text-light");
      sendBtn.style.removeProperty("--sm-text-dark");
      sendSiteIcon.classList.remove("is-badge");
      sendSiteIcon.replaceChildren();
      sendSiteIcon.hidden = true;
      if (searchModeClearBtn) {
        searchModeClearBtn.hidden = true;
      }
      leadingIcon.hidden = false;
      updatePlaceholder();
      updateSendState();
      return;
    }
    const modeRef = activeSearchMode;
    const monoGlyph = lookupMonoSiteGlyph(modeRef.siteId, modeRef.name || modeRef.engineName);
    const effectiveColor = modeRef.color || monoGlyph?.color || null;
    applySendSiteColor(effectiveColor);
    sendSiteIcon.replaceChildren();
    sendSiteIcon.classList.remove("is-badge");
    sendBtn.classList.remove("has-badge");

    if (siteButtonStyle === "solid" && monoGlyph) {
      sendSiteIcon.append(createMonoGlyphSvg(monoGlyph));
      sendSiteIcon.hidden = false;
    } else if (modeRef.icon) {
      const useBadge = siteButtonStyle === "solid";
      if (useBadge) {
        sendSiteIcon.classList.add("is-badge");
        sendBtn.classList.add("has-badge");
      }
      const img = document.createElement("img");
      img.alt = "";
      img.decoding = "async";
      img.src = modeRef.icon;
      img.addEventListener(
        "load",
        () => {
          if (activeSearchMode !== modeRef || modeRef.color) {
            return;
          }
          const extracted = extractIconAccentColor(img);
          if (extracted) {
            modeRef.color = extracted;
            applySendSiteColor(extracted);
            if (sweepRaf && composerSweep) {
              composerSweep.style.setProperty("--sweep-color", extracted);
            }
          }
        },
        { once: true }
      );
      img.addEventListener(
        "error",
        () => {
          if (activeSearchMode === modeRef) {
            sendSiteIcon.hidden = true;
            sendSiteIcon.classList.remove("is-badge");
            sendBtn.classList.remove("has-badge");
          }
        },
        { once: true }
      );
      sendSiteIcon.append(img);
      sendSiteIcon.hidden = false;
    } else {
      sendSiteIcon.hidden = true;
    }
    setLeadingIcon(null);
    leadingIcon.hidden = false;
    renderSiteSearchHint();
    updatePlaceholder();
    updateSendState();
  }

  function enterSearchMode(hint) {
    if (!hint || attachedImage) {
      return;
    }
    activeSearchMode = {
      mode: hint.mode,
      siteId: hint.siteId || null,
      engineName: hint.engineName || null,
      name: hint.name || hint.engineName || "Search",
      color: hint.color || null,
      icon: hint.icon || null,
    };
    activeSiteSearchHint = null;
    input.value = "";
    lastTyped = "";
    activeQueryTyped = "";
    allowAutofill = false;
    queryAutofilled = false;
    renderSearchModePill();
    playComposerSweep({ color: activeSearchMode.color || null, force: true });
    input.focus();
    scheduleQuery();
  }

  function exitSearchMode() {
    if (!activeSearchMode) {
      return;
    }
    activeSearchMode = null;
    activeSiteSearchHint = null;
    renderSearchModePill();
    renderSiteSearchHint();
    if (input.value.trim()) {
      scheduleQuery();
    } else {
      hideResults();
    }
    input.focus();
  }

  function showAttachmentError(message) {
    attachmentsEl.replaceChildren();
    const err = document.createElement("span");
    err.className = "attachment-error";
    err.textContent = message;
    attachmentsEl.append(err);
    attachmentsEl.hidden = false;
    setTimeout(() => {
      if (!attachedImage && attachmentsEl.contains(err)) {
        attachmentsEl.replaceChildren();
        attachmentsEl.hidden = true;
      }
    }, 3200);
  }

  function renderImageActionRows() {
    if (!attachedImage) {
      return;
    }
    const typed = input.value.trim();
    const prevKey = selectedIndex >= 0 ? itemSelectionKey(items[selectedIndex]) : null;
    const imageItems = [
      {
        kind: "lens",
        heuristic: true,
        title: typed || "Search this image",
        subtitle: "Lens",
        query: typed,
      },
      {
        kind: "image-ask",
        title: typed || "Ask about this image",
        subtitle: "Ask",
        query: typed,
      },
    ];
    renderResults(imageItems, typed, false, true, prevKey, null);
  }

  function renderAttachment() {
    attachmentsEl.replaceChildren();
    if (!attachedImage) {
      attachmentsEl.hidden = true;
      hideResults();
      updatePlaceholder();
      updateSendState();
      return;
    }
    const chip = document.createElement("div");
    chip.className = "attachment-chip";
    chip.title = "Click to preview image";
    chip.addEventListener("click", (event) => {
      if (event.target.closest(".attachment-remove") || !attachedImage?.dataUrl) {
        return;
      }
      request("previewImage", {
        items: [
          {
            name: attachedImage.name || "image.png",
            mimeType: attachedImage.mimeType || "image/png",
            dataUrl: attachedImage.dataUrl,
            meta: "today",
          },
        ],
        index: 0,
      });
    });

    const thumb = document.createElement("img");
    thumb.className = "attachment-thumb";
    thumb.src = attachedImage.dataUrl;
    thumb.alt = "";

    const name = document.createElement("span");
    name.className = "attachment-name";
    name.textContent = attachedImage.name || "image";

    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "attachment-remove";
    remove.textContent = "\u00d7";
    remove.setAttribute("aria-label", "Remove attached image");
    remove.addEventListener("click", () => {
      attachedImage = null;
      imageFileInput.value = "";
      renderAttachment();
      input.focus();
      scheduleQuery(true);
    });

    chip.append(thumb, name, remove);
    attachmentsEl.append(chip);
    attachmentsEl.hidden = false;
    if (activeSearchMode) {
      activeSearchMode = null;
      renderSearchModePill();
    }
    stopComposerSweep();
    request("urlbarCancel");
    request("stopSearchSuggestions");
    updatePlaceholder();
    renderImageActionRows();
  }

  function attachImageFile(file) {
    if (!file) {
      return;
    }
    if (!file.type || !file.type.startsWith("image/")) {
      showAttachmentError("Choose an image file (PNG, JPG, WebP, GIF).");
      return;
    }
    if (file.size > MAX_IMAGE_BYTES) {
      showAttachmentError("Image must be under 15 MB.");
      return;
    }
    const reader = new FileReader();
    reader.addEventListener("load", () => {
      const dataUrl = typeof reader.result === "string" ? reader.result : "";
      const comma = dataUrl.indexOf(",");
      if (comma < 0) {
        showAttachmentError("Could not read image.");
        return;
      }
      attachedImage = {
        name: file.name || "image.png",
        mimeType: file.type,
        dataUrl,
        base64: dataUrl.slice(comma + 1),
      };
      renderAttachment();
      input.focus();
    });
    reader.addEventListener("error", () => {
      showAttachmentError("Could not read image.");
    });
    reader.readAsDataURL(file);
  }

  function setLeadingIcon(iconUrl) {
    const next = iconUrl || null;
    if (next === currentLeadingUrl) {
      return;
    }
    currentLeadingUrl = next;
    leadingIcon.replaceChildren();
    if (next) {
      const img = document.createElement("img");
      img.alt = "";
      img.decoding = "async";
      img.src = next;
      img.addEventListener("error", () => {
        if (currentLeadingUrl === next) {
          currentLeadingUrl = null;
          leadingIcon.replaceChildren(svgIcon("search"));
        }
      }, { once: true });
      leadingIcon.append(img);
    } else {
      const svg = svgIcon("search");
      svg.setAttribute("class", "search-icon");
      svg.setAttribute("width", "17");
      svg.setAttribute("height", "17");
      leadingIcon.append(svg);
    }
  }

  function stripUrlForDisplay(raw) {
    if (!raw) {
      return "";
    }
    const clean = raw.replace(/^https?:\/\/(www\.)?/i, "").replace(/\/$/, "");
    if (clean.length <= 54) {
      return clean;
    }
    return `${clean.slice(0, 26)}\u2026${clean.slice(-24)}`;
  }

  function findAutofill(typed, list) {
    const lower = typed.toLowerCase();
    // Only autofill domains after 2+ chars (so typing "y" stays a clean search query like Dia)
    if (lower.length < 2 || /\s/.test(lower)) {
      return null;
    }
    for (const item of list) {
      if (!item.url) {
        continue;
      }
      const bare = item.url.replace(/^https?:\/\/(www\.)?/i, "").replace(/\/$/, "");
      if (bare.toLowerCase().startsWith(lower) && bare.length > lower.length) {
        return { text: typed + bare.slice(typed.length), url: item.url, icon: item.icon || null };
      }
    }
    return null;
  }

  function svgIcon(kind) {
    const svg = document.createElementNS(SVG_NS, "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("width", "13");
    svg.setAttribute("height", "13");
    svg.setAttribute("fill", "none");
    svg.setAttribute("stroke", "currentColor");
    svg.setAttribute("stroke-width", "1.9");
    svg.setAttribute("stroke-linecap", "round");
    svg.setAttribute("stroke-linejoin", "round");
    const add = (tag, attrs) => {
      const node = document.createElementNS(SVG_NS, tag);
      for (const [k, v] of Object.entries(attrs)) {
        node.setAttribute(k, v);
      }
      svg.append(node);
    };
    if (kind === "bookmarks") {
      add("path", { d: "M6 4h12a1 1 0 0 1 1 1v15l-7-4-7 4V5a1 1 0 0 1 1-1z" });
    } else if (kind === "history") {
      add("path", { d: "M3 12a9 9 0 1 0 3-6.7L3 8" });
      add("path", { d: "M3 3v5h5" });
      add("path", { d: "M12 7v5l3 2" });
    } else if (kind === "tabs") {
      add("rect", { x: "3", y: "5", width: "18", height: "14", rx: "2.5" });
      add("path", { d: "M3 10h18" });
      add("path", { d: "M9 5v5" });
    } else if (kind === "clipboard") {
      add("rect", { x: "6", y: "5", width: "12", height: "16", rx: "2" });
      add("path", { d: "M9 5a2 2 0 0 1 2-2h2a2 2 0 0 1 2 2" });
      add("path", { d: "M9 11h6M9 15h4" });
    } else if (kind === "lens") {
      add("path", { d: "M4 8V6a2 2 0 0 1 2-2h2" });
      add("path", { d: "M16 4h2a2 2 0 0 1 2 2v2" });
      add("path", { d: "M20 16v2a2 2 0 0 1-2 2h-2" });
      add("path", { d: "M8 20H6a2 2 0 0 1-2-2v-2" });
      add("circle", { cx: "12", cy: "12", r: "3.2" });
    } else if (kind === "ask") {
      add("path", { d: "M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z" });
    } else if (kind === "url") {
      add("circle", { cx: "12", cy: "12", r: "9" });
      add("path", { d: "M3.6 9h16.8M3.6 15h16.8M11.5 3a17 17 0 0 0 0 18M12.5 3a17 17 0 0 1 0 18" });
    } else if (kind === "calculator") {
      add("rect", { x: "4", y: "3", width: "16", height: "18", rx: "2.5" });
      add("path", { d: "M8 7h8M8 12h2M14 12h2M8 16h2M14 16h2" });
    } else if (kind === "action") {
      add("path", { d: "M13 2 4 14h7l-1 8 9-12h-7l1-8z" });
    } else if (kind === "space") {
      add("rect", { x: "3", y: "4", width: "8", height: "7", rx: "1.5" });
      add("rect", { x: "13", y: "4", width: "8", height: "7", rx: "1.5" });
      add("rect", { x: "3", y: "13", width: "18", height: "7", rx: "1.5" });
    } else if (kind === "plus") {
      svg.setAttribute("width", "20");
      svg.setAttribute("height", "20");
      svg.setAttribute("stroke-width", "1.7");
      add("path", { d: "M12 5v14M5 12h14" });
    } else {
      add("circle", { cx: "11", cy: "11", r: "7" });
      add("path", { d: "m20 20-3.5-3.5" });
    }
    return svg;
  }

  const BROWSER_SCHEME_RE = /^(https?:\/\/|about:[a-z0-9._-]+|chrome:\/\/|file:\/\/|view-source:|moz-extension:\/\/|resource:\/\/)/i;

  function looksLikeUrl(raw) {
    const text = raw.trim();
    if (!text || /\s/.test(text)) {
      return false;
    }
    if (BROWSER_SCHEME_RE.test(text)) {
      return true;
    }
    if (/^localhost(:\d+)?(\/|$)/i.test(text)) {
      return true;
    }
    return /^([a-z0-9-]+\.)+[a-z]{2,}(:\d+)?(\/.*)?$/i.test(text);
  }

  function displayHost(url) {
    try {
      return new URL(url).host.replace(/^www\./, "");
    } catch {
      return url;
    }
  }

  function monogramColor(seed) {
    let hash = 2166136261;
    for (let i = 0; i < seed.length; i++) {
      hash = Math.imul(hash ^ seed.charCodeAt(i), 16777619);
    }
    const hue = Math.abs(hash) % 360;
    return `linear-gradient(145deg, hsl(${hue} 58% 54%), hsl(${(hue + 28) % 360} 52% 40%))`;
  }

  function monogramLetter(label, url) {
    const text = (label || displayHost(url) || "?").trim();
    return text.charAt(0).toUpperCase() || "?";
  }

  function buildTileVisual(entry) {
    const wrap = document.createElement("span");
    const makeMono = () => {
      const mono = document.createElement("span");
      mono.className = "shortcut-monogram";
      mono.style.background = monogramColor(entry.url || entry.title || "");
      mono.textContent = monogramLetter(entry.title, entry.url);
      return mono;
    };
    if (entry.icon) {
      const img = document.createElement("img");
      img.className = "shortcut-icon";
      img.alt = "";
      img.decoding = "async";
      img.src = entry.icon;
      img.addEventListener("error", () => {
        img.replaceWith(makeMono());
      }, { once: true });
      wrap.append(img);
    } else {
      wrap.append(makeMono());
    }
    return wrap.firstChild;
  }

  function clearStaleRowsTimer() {
    if (staleRowsTimer) {
      clearTimeout(staleRowsTimer);
      staleRowsTimer = 0;
    }
    pendingFreshItems = null;
  }

  function mergeWithStaleRows(freshList, prevList) {
    const targetLen = Math.min(6, prevList.length);
    if (freshList.length >= targetLen) {
      return { list: freshList, hasStale: false };
    }
    const seenKeys = new Set();
    const seenTitles = new Set();
    for (const it of freshList) {
      const k = itemSelectionKey(it);
      if (k) seenKeys.add(k);
      const t = (it.title || "").trim().toLowerCase();
      if (t) seenTitles.add(t);
    }
    const merged = freshList.slice();
    for (const prev of prevList) {
      if (merged.length >= targetLen) {
        break;
      }
      if (!prev || prev.heuristic || prev.kind === "ask") {
        continue;
      }
      const k = itemSelectionKey(prev);
      const t = (prev.title || "").trim().toLowerCase();
      if ((k && seenKeys.has(k)) || (t && seenTitles.has(t))) {
        continue;
      }
      if (k) seenKeys.add(k);
      if (t) seenTitles.add(t);
      // Drop expired nativeId so clicking a carried-over row still navigates/searches cleanly.
      merged.push({ ...prev, nativeId: null, _stale: true });
    }
    return { list: merged, hasStale: merged.length > freshList.length };
  }

  function hideResults() {
    clearStaleRowsTimer();
    querySeq++;
    items = [];
    selectedIndex = -1;
    userMovedSelection = false;
    activeSiteSearchHint = null;
    renderSiteSearchHint();
    resultsEl.replaceChildren();
    resultsWrap.hidden = true;
    input.setAttribute("aria-expanded", "false");
    setLeadingIcon(null);
    updateSendState();
    request("urlbarCancel");
    request("stopSearchSuggestions");
  }

  function updateSelectedRow() {
    const rows = resultsEl.querySelectorAll(".result-row");
    rows.forEach((row, i) => {
      row.setAttribute("aria-selected", String(i === selectedIndex));
    });
    if (selectedIndex >= 0 && rows[selectedIndex]) {
      rows[selectedIndex].scrollIntoView({ block: "nearest" });
    }
    updateSendState();
  }

  function renderResults(
    list,
    typed = "",
    enableAutofill = true,
    allowEmptyQuery = false,
    preserveSelectionKey = null,
    nativeAutofill = null
  ) {
    items = list;
    selectedIndex = -1;
    resultsEl.replaceChildren();
    const raw = input.value.trim();
    if (!raw && !allowEmptyQuery && !activeSearchMode) {
      hideResults();
      return;
    }
    if (!list.length) {
      if (!nativeAutofill) {
        setLeadingIcon(null);
      }
      resultsWrap.hidden = true;
      input.setAttribute("aria-expanded", "false");
      updateSendState();
      return;
    }
    const canMutateInput =
      enableAutofill &&
      allowAutofill &&
      !isComposing &&
      !activeSearchMode &&
      typed &&
      document.activeElement === input &&
      input.value === typed &&
      input.selectionStart === typed.length &&
      input.selectionEnd === typed.length;

    if (nativeAutofill !== undefined && nativeAutofill !== null) {
      // Native Zen/Firefox UrlbarProviderAutofill value (e.g. "youtube.com/")
      if (canMutateInput && nativeAutofill.value) {
        let displayVal = nativeAutofill.value;
        if (displayVal.endsWith("/") && displayVal.indexOf("/") === displayVal.length - 1 && !typed.endsWith("/")) {
          displayVal = displayVal.slice(0, -1);
        }
        if (displayVal.length > typed.length && displayVal.toLowerCase().startsWith(typed.toLowerCase())) {
          const filledText = typed + displayVal.slice(typed.length);
          input.value = filledText;
          input.setSelectionRange(typed.length, filledText.length);
          queryAutofilled = true;
        }
        allowAutofill = false;
      }
      setLeadingIcon(nativeAutofill.icon || null);
    } else if (nativeAutofill === undefined && canMutateInput) {
      // Legacy fallback path only
      const fill = findAutofill(typed, list.filter((it) => it.kind !== "clipboard"));
      if (fill) {
        input.value = fill.text;
        input.setSelectionRange(typed.length, fill.text.length);
        setLeadingIcon(fill.icon);
        queryAutofilled = true;
      } else {
        setLeadingIcon(
          list[0]?.kind === "search" || list[0]?.kind === "recent-search" || list[0]?.kind === "engine"
            ? null
            : list[0]?.icon || null
        );
      }
      allowAutofill = false;
    } else if (!queryAutofilled) {
      const top = list[0];
      if (
        activeSearchMode ||
        !typed ||
        !top ||
        top.kind === "search" ||
        top.kind === "recent-search" ||
        top.kind === "calculator"
      ) {
        setLeadingIcon(null);
      } else if (top.isAutofill || top.heuristic) {
        setLeadingIcon(top.icon || null);
      } else {
        setLeadingIcon(null);
      }
    }

    if (preserveSelectionKey) {
      const kept = list.findIndex((it) => itemSelectionKey(it) === preserveSelectionKey);
      if (kept >= 0) {
        selectedIndex = kept;
      }
    }
    // Highlight the heuristic primary row (autofilled URL, default search, or site-search)
    if (selectedIndex < 0 && (list[0]?.heuristic || list[0]?.kind === "search" || list[0]?.kind === "site-search")) {
      selectedIndex = 0;
    }

    const fallbackIconKind = (kind) =>
      kind === "lens"
        ? "lens"
        : kind === "ask" || kind === "image-ask"
          ? "ask"
          : kind === "bookmark"
        ? "bookmarks"
        : kind === "history" || kind === "recent-search"
          ? "history"
          : kind === "tab"
            ? "tabs"
            : kind === "clipboard"
              ? "clipboard"
              : kind === "calculator"
                ? "calculator"
                : kind === "action"
                  ? "action"
                  : kind === "space"
                    ? "space"
                    : kind === "shortcut" || kind === "url"
                      ? "url"
                      : "search";

    list.forEach((item, index) => {
      const row = document.createElement("button");
      row.type = "button";
      row.className = "result-row";
      row.setAttribute("role", "option");
      row.setAttribute("aria-selected", String(index === selectedIndex));

      const iconBox = document.createElement("span");
      iconBox.className = "result-icon";
      if (item.icon) {
        const img = document.createElement("img");
        img.alt = "";
        img.decoding = "async";
        img.src = item.icon;
        img.addEventListener("error", () => {
          img.replaceWith(svgIcon(fallbackIconKind(item.kind)));
        }, { once: true });
        iconBox.append(img);
      } else {
        iconBox.append(svgIcon(fallbackIconKind(item.kind)));
      }

      const line = document.createElement("span");
      line.className = "result-line";
      const title = document.createElement("span");
      title.className = "result-title";
      title.textContent = item.title || item.url || "";
      line.append(title);

      const suffix =
        item.kind === "tab"
          ? "Switch to tab"
          : item.kind === "clipboard"
            ? item.subtitle || "From clipboard"
            : item.kind === "shortcut"
              ? "Shortcut"
              : item.kind === "calculator" ||
                  item.kind === "action" ||
                  item.kind === "space" ||
                  item.kind === "site-search" ||
                  item.kind === "lens" ||
                  item.kind === "image-ask" ||
                  item.kind === "ask" ||
                  item.kind === "search" ||
                  item.kind === "recent-search" ||
                  item.kind === "engine"
                ? item.subtitle || ""
                : item.url
                  ? stripUrlForDisplay(item.url)
                  : "";
      if (suffix && suffix !== title.textContent) {
        const sep = document.createElement("span");
        sep.className = "result-sep";
        sep.textContent = " \u2014 ";
        const sub = document.createElement("span");
        sub.className = "result-sub";
        sub.textContent = suffix;
        line.append(sep, sub);
      }

      row.append(iconBox, line);

      const actionLabel =
        item.kind === "tab"
          ? "Switch to tab \u2192"
          : item.kind === "space"
            ? "Switch space \u2192"
            : item.kind === "calculator"
              ? "Copy"
              : item.kind === "action"
                ? "Run \u2192"
                : item.kind === "site-search" || item.kind === "engine" || item.kind === "recent-search"
                  ? "Search \u2192"
                  : item.kind === "url" || item.kind === "bookmark" || item.kind === "history" || item.kind === "clipboard" || item.kind === "shortcut"
                    ? "Go \u2192"
                    : null;
      if (actionLabel) {
        const action = document.createElement("span");
        action.className = "result-action";
        action.textContent = actionLabel;
        row.append(action);
      }

      row.addEventListener("mouseenter", () => {
        userMovedSelection = true;
        selectedIndex = index;
        updateSelectedRow();
      });
      row.addEventListener("click", (event) => {
        activateItem(item, event.ctrlKey || event.metaKey || event.button === 1, row);
      });
      row.addEventListener("auxclick", (event) => {
        if (event.button === 1) {
          event.preventDefault();
          activateItem(item, true, row);
        }
      });
      resultsEl.append(row);
    });
    resultsWrap.hidden = false;
    if (sweepRaf) {
      syncComposerSweepGeom();
    }
    input.setAttribute("aria-expanded", "true");
    updateSendState();
  }

  function handleNativeQueryUpdate(data) {
    if (!data || attachedImage) {
      return;
    }
    if (data.searchModeKey && data.searchModeIcon) {
      if (activeSearchMode) {
        const curKey = activeSearchMode.mode === "zenSite"
          ? `zenSite:${activeSearchMode.siteId}`
          : `engine:${activeSearchMode.engineName}`;
        if (data.searchModeKey === curKey && data.searchModeIcon !== activeSearchMode.icon) {
          activeSearchMode.icon = data.searchModeIcon;
          renderSearchModePill();
        }
      }
      if (activeSiteSearchHint) {
        const hintKey = activeSiteSearchHint.mode === "zenSite"
          ? `zenSite:${activeSiteSearchHint.siteId}`
          : `engine:${activeSiteSearchHint.engineName}`;
        if (data.searchModeKey === hintKey) {
          activeSiteSearchHint.icon = data.searchModeIcon;
        }
      }
    }
    if (!Array.isArray(data.items) || data.seq !== querySeq) {
      return;
    }
    const freshList = data.items.slice(0, 6);
    activeSiteSearchHint = data.siteSearchHint || null;
    renderSiteSearchHint();
    const prevKey = userMovedSelection && selectedIndex >= 0 ? itemSelectionKey(items[selectedIndex]) : null;
    const isEmpty = !activeQueryTyped.trim();
    if (!freshList.length && !data.autofill && !activeSearchMode) {
      if (data.done) {
        clearStaleRowsTimer();
        items = [];
        selectedIndex = -1;
        resultsEl.replaceChildren();
        resultsWrap.hidden = true;
        input.setAttribute("aria-expanded", "false");
        updateSendState();
      }
      return;
    }

    // Keep previous tail suggestions in place while the new query is still streaming
    // so rapid typing never shrinks and re-grows the searchbox between keystrokes.
    const canKeepStale =
      !data.done &&
      !isEmpty &&
      !activeSearchMode &&
      !resultsWrap.hidden &&
      items.length > freshList.length;
    let displayList = freshList;
    if (canKeepStale) {
      const merged = mergeWithStaleRows(freshList, items);
      displayList = merged.list;
      if (merged.hasStale) {
        clearStaleRowsTimer();
        const staleSeq = data.seq;
        pendingFreshItems = {
          seq: staleSeq,
          list: freshList,
          typed: activeQueryTyped,
          isEmpty,
          autofill: data.autofill || null,
        };
        staleRowsTimer = setTimeout(() => {
          staleRowsTimer = 0;
          const snap = pendingFreshItems;
          pendingFreshItems = null;
          if (!snap || snap.seq !== querySeq || attachedImage || morphInFlight) {
            return;
          }
          const keepKey = userMovedSelection && selectedIndex >= 0 ? itemSelectionKey(items[selectedIndex]) : null;
          renderResults(snap.list, snap.typed, false, snap.isEmpty || !!activeSearchMode, keepKey, snap.autofill);
        }, 200);
      } else {
        clearStaleRowsTimer();
      }
    } else {
      clearStaleRowsTimer();
    }

    renderResults(
      displayList,
      activeQueryTyped,
      !isEmpty && !activeSearchMode,
      isEmpty || !!activeSearchMode,
      prevKey,
      data.autofill || null
    );
  }

  function scheduleZeroPrefixQuery() {
    if (attachedImage || input.value.trim()) {
      return;
    }
    const seq = ++querySeq;
    activeQueryTyped = "";
    userMovedSelection = false;
    queryAutofilled = false;
    request("urlbarQuery", {
      seq,
      q: "",
      allowAutofill: false,
      searchMode: activeSearchMode,
    }).then((res) => {
      if (seq !== querySeq || !res?.fallback) {
        return;
      }
      request("query", { q: "", scope: "all" }).then((data) => {
        if (seq !== querySeq || input.value.trim()) {
          return;
        }
        const list = Array.isArray(data?.items) ? data.items : [];
        if (!list.length) {
          hideResults();
          return;
        }
        renderResults(list.slice(0, MAX_RESULT_ROWS), "", false, true, null, undefined);
      });
    });
  }

  function itemSelectionKey(item) {
    if (!item) {
      return null;
    }
    if (item.kind === "lens" || item.kind === "image-ask") {
      return item.kind;
    }
    if (item.kind === "search" || item.kind === "recent-search" || item.kind === "engine" || item.kind === "site-search") {
      return `${item.kind}:${item.engineName || ""}:${(item.query || item.title || "").toLowerCase()}`;
    }
    if (item.kind === "tab") {
      return `tab:${item.tabKey || item.browserId || item.url}`;
    }
    if (item.kind === "calculator") {
      return `calc:${item.copyValue || item.title}`;
    }
    return `${item.kind}:${item.url || item.title}`;
  }

  function mergeSuggestionLists(typed, localList, remoteList, searchPrefs, isAutofilled = false) {
    const showSearchRow = searchPrefs.searchSuggestions !== false;
    const hasStrongUrlMatch =
      typed.length >= 2 &&
      localList.some((it) => {
        const bare = (it.url || "").replace(/^https?:\/\/(www\.)?/i, "").toLowerCase();
        return bare.startsWith(typed.toLowerCase());
      });
    const isUrl = looksLikeUrl(typed);
    if (isUrl) {
      if (!localList.length || !hasStrongUrlMatch) {
        return [
          { kind: "url", title: typed, url: /^https?:\/\//i.test(typed) ? typed : `https://${typed}` },
          ...localList,
        ].slice(0, MAX_RESULT_ROWS);
      }
      return localList.slice(0, MAX_RESULT_ROWS);
    }

    const explicitEngines = typed.startsWith("@") ? localList.filter((it) => it.kind === "engine").slice(0, 1) : [];
    const tabs = localList.filter((it) => it.kind === "tab").slice(0, 2);
    const bookmarks = localList.filter((it) => it.kind === "bookmark").slice(0, 1);
    const history = localList.filter((it) => it.kind === "history").slice(0, 1);
    const shortcuts = localList.filter((it) => it.kind === "shortcut").slice(0, 1);
    const otherEngines = typed.startsWith("@") ? [] : localList.filter((it) => it.kind === "engine").slice(0, 1);
    const recentSearches = localList.filter((it) => it.kind === "recent-search");
    const maxLocal = showSearchRow ? MAX_RESULT_ROWS - 1 : MAX_RESULT_ROWS;
    const rankedLocal = [...explicitEngines, ...tabs, ...bookmarks, ...history, ...shortcuts, ...otherEngines].slice(
      0,
      maxLocal
    );

    const existingQueries = new Set(
      recentSearches
        .filter((it) => it.query)
        .map((it) => it.query.toLowerCase())
    );
    const remotes = showSearchRow
      ? remoteList.filter((it) => it?.query && !existingQueries.has(it.query.toLowerCase()))
      : [];
    const wantPrimary =
      !explicitEngines.length &&
      ((!rankedLocal.length && !recentSearches.length) ||
        showSearchRow);
    const primary = wantPrimary
      ? [{ kind: "search", title: typed, subtitle: searchEngineName || "Search", query: typed }]
      : [];

    if (!isAutofilled && primary.length) {
      const askRow = typed
        ? [{ kind: "ask", title: typed, subtitle: "Ask", query: typed, url: `https://www.google.com/search?udm=50&q=${encodeURIComponent(typed)}` }]
        : [];
      return [...primary, ...askRow, ...rankedLocal, ...remotes, ...recentSearches].slice(0, MAX_RESULT_ROWS);
    }
    return [...rankedLocal, ...primary, ...remotes, ...recentSearches].slice(0, MAX_RESULT_ROWS);
  }

  function scheduleLegacyQuery(seq, typed) {
    let localList = [];
    let searchPrefs = { searchSuggestions: searchSuggestionsEnabled };
    let remoteList = [];
    let localReady = false;

    const localPromise = request("query", { q: typed, scope: "all" });
    const shouldFetchRemote = searchSuggestionsEnabled && !looksLikeUrl(typed) && !typed.startsWith("@");
    const remotePromise = shouldFetchRemote
      ? request("searchSuggestions", { q: typed, limit: 6 })
      : null;
    if (!shouldFetchRemote) {
      request("stopSearchSuggestions");
    }

    localPromise.then((data) => {
      if (seq !== querySeq) {
        return;
      }
      localReady = true;
      localList = Array.isArray(data?.items) ? data.items : [];
      searchPrefs = data?.searchPrefs || {};
      if (typeof searchPrefs.searchSuggestions === "boolean") {
        searchSuggestionsEnabled = searchPrefs.searchSuggestions;
      }
      const willAutofill =
        searchPrefs.autoFill !== false &&
        allowAutofill &&
        !isComposing &&
        document.activeElement === input &&
        input.value === typed &&
        input.selectionStart === typed.length &&
        input.selectionEnd === typed.length &&
        !!findAutofill(typed, localList.filter((it) => it.kind !== "clipboard"));
      const merged = mergeSuggestionLists(typed, localList, remoteList, searchPrefs, willAutofill);
      let displayMerged = merged;
      if (shouldFetchRemote && !resultsWrap.hidden && items.length > merged.length) {
        displayMerged = mergeWithStaleRows(merged, items).list;
      }
      renderResults(displayMerged, typed, searchPrefs.autoFill !== false, false, null, undefined);
    });

    if (remotePromise) {
      remotePromise.then((data) => {
        if (seq !== querySeq) {
          return;
        }
        remoteList = Array.isArray(data?.items) ? data.items : [];
        if (!localReady) {
          return;
        }
        const prevKey = userMovedSelection && selectedIndex >= 0 ? itemSelectionKey(items[selectedIndex]) : null;
        const merged = mergeSuggestionLists(typed, localList, remoteList, searchPrefs, queryAutofilled);
        renderResults(merged, typed, false, false, prevKey, undefined);
      });
    }
  }

  function scheduleQuery() {
    // Invalidate any in-flight query immediately so stale responses cannot overwrite newer typing.
    clearStaleRowsTimer();
    const seq = ++querySeq;
    userMovedSelection = false;
    queryAutofilled = false;
    const raw = input.value;
    const typed = raw.trim();
    activeQueryTyped = raw;
    if (attachedImage) {
      renderImageActionRows();
      return;
    }
    if (!typed && !activeSearchMode) {
      hideResults();
      return;
    }
    request("urlbarQuery", {
      seq,
      q: raw,
      allowAutofill: allowAutofill && !activeSearchMode && !/\s/.test(raw),
      searchMode: activeSearchMode,
    }).then((res) => {
      if (seq !== querySeq || !res?.fallback) {
        return;
      }
      scheduleLegacyQuery(seq, typed);
    });
  }

  function buildMorphComposerRow() {
    const row = document.createElement("div");
    row.className = "morph-composer-row";
    row.setAttribute("aria-hidden", "true");

    const ph = document.createElement("span");
    ph.className = "morph-composer-placeholder";
    ph.textContent = "Ask anything...";

    const actions = document.createElement("div");
    actions.className = "morph-composer-actions";

    const makeIcon = (paths) => {
      const wrap = document.createElement("span");
      wrap.className = "morph-icon-btn";
      const svg = document.createElementNS(SVG_NS, "svg");
      svg.setAttribute("viewBox", "0 0 24 24");
      svg.setAttribute("width", "15");
      svg.setAttribute("height", "15");
      svg.setAttribute("fill", "none");
      svg.setAttribute("stroke", "currentColor");
      svg.setAttribute("stroke-width", "1.9");
      svg.setAttribute("stroke-linecap", "round");
      svg.setAttribute("stroke-linejoin", "round");
      for (const d of paths) {
        const p = document.createElementNS(SVG_NS, "path");
        p.setAttribute("d", d);
        svg.append(p);
      }
      wrap.append(svg);
      return wrap;
    };

    const plusBtn = makeIcon(["M12 5v14", "M5 12h14"]);
    const snipBtn = makeIcon([
      "M5 3a2 2 0 0 0-2 2",
      "M19 3a2 2 0 0 1 2 2",
      "M21 19a2 2 0 0 1-2 2",
      "M5 21a2 2 0 0 1-2-2",
      "M9 3h1",
      "M9 21h1",
      "M14 3h1",
      "M14 21h1",
      "M3 9v1",
      "M21 9v1",
      "M3 14v1",
      "M21 14v1",
    ]);

    const stopBtn = document.createElement("span");
    stopBtn.className = "morph-stop-btn";
    const stopSvg = document.createElementNS(SVG_NS, "svg");
    stopSvg.setAttribute("viewBox", "0 0 16 16");
    stopSvg.setAttribute("width", "16");
    stopSvg.setAttribute("height", "16");
    stopSvg.setAttribute("fill", "currentColor");
    const stopRect = document.createElementNS(SVG_NS, "rect");
    stopRect.setAttribute("x", "3");
    stopRect.setAttribute("y", "3");
    stopRect.setAttribute("width", "10");
    stopRect.setAttribute("height", "10");
    stopRect.setAttribute("rx", "2");
    stopSvg.append(stopRect);
    stopBtn.append(stopSvg);

    actions.append(plusBtn, snipBtn, stopBtn);
    row.append(ph, actions);
    return row;
  }

  async function startAskChatMorph(queryText, imageObj = null, newTab = false) {
    if (morphInFlight) {
      return true;
    }
    const cleanQuery = typeof queryText === "string" ? queryText.trim() : "";
    if (!cleanQuery && !imageObj) {
      return false;
    }
    const imagePayload = imageObj?.base64
      ? {
          name: imageObj.name || "image.png",
          mimeType: imageObj.mimeType || "image/png",
          base64: imageObj.base64,
        }
      : null;

    morphInFlight = true;
    const prep = await request("prepareChatHandoff", {
      query: cleanQuery,
      image: imagePayload,
      newTab: !!newTab,
    });
    if (!prep?.ok) {
      morphInFlight = false;
      return false;
    }
    if (prep.openedInNewTab) {
      morphInFlight = false;
      return true;
    }

    stopComposerSweep();
    request("urlbarCancel");
    request("stopSearchSuggestions");
    input.blur();

    const reduced = !!window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches;
    if (reduced) {
      const committed = await request("commitChatHandoff", { handoffId: prep.handoffId });
      if (!committed?.ok) {
        morphInFlight = false;
      }
      return true;
    }

    // Measure exact start rect of the searchbox card before detaching into fixed FLIP layer
    const startRect = composer.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const sidePad = Math.max(16, Math.min(34, vw * 0.045));
    const targetW = Math.min(736, Math.max(200, vw - 2 * sidePad));
    const targetH = 54; // 52px .composer-row + 2px borders in chat/chat.css
    const targetLeft = (vw - targetW) / 2;
    const targetTop = vh - 16 - targetH;

    // Build emerging user pill + 3-dot thinking bubble aligned 1:1 with chat/chat.css
    const stage = document.createElement("div");
    stage.className = "morph-chat-stage";
    stage.setAttribute("aria-hidden", "true");

    const feed = document.createElement("div");
    feed.className = "morph-chat-feed";
    const turn = document.createElement("div");
    turn.className = "morph-chat-turn";

    const userWrap = document.createElement("div");
    userWrap.className = "morph-user-wrap";
    if (imageObj?.dataUrl) {
      const imgGrid = document.createElement("div");
      imgGrid.className = "morph-user-images";
      const im = document.createElement("img");
      im.src = imageObj.dataUrl;
      im.alt = "";
      imgGrid.append(im);
      userWrap.append(imgGrid);
    }
    if (cleanQuery) {
      const bubble = document.createElement("div");
      bubble.className = "morph-user-bubble";
      bubble.textContent = cleanQuery;
      userWrap.append(bubble);
    }
    const metaSpacer = document.createElement("div");
    metaSpacer.className = "morph-user-meta-spacer";
    userWrap.append(metaSpacer);

    const asstWrap = document.createElement("div");
    asstWrap.className = "morph-assistant-wrap";
    const thinkBubble = document.createElement("div");
    thinkBubble.className = "morph-thinking-bubble";
    for (let i = 0; i < 3; i++) {
      const dot = document.createElement("span");
      dot.className = "morph-thinking-dot";
      thinkBubble.append(dot);
    }
    asstWrap.append(thinkBubble);

    turn.append(userWrap, asstWrap);
    feed.append(turn);
    stage.append(feed);
    document.body.append(stage);

    const morphRow = buildMorphComposerRow();
    composer.append(morphRow);

    // Reparent composer out of `.center` (which has `transform: translateY(-2.5vh)` and
    // would otherwise trap `position: fixed` inside its transformed containing block).
    const composerOriginParent = composer.parentNode;
    document.body.append(composer);

    // Pin composer at its exact starting rect before enabling transition
    composer.style.position = "fixed";
    composer.style.left = `${startRect.left}px`;
    composer.style.top = `${startRect.top}px`;
    composer.style.width = `${startRect.width}px`;
    composer.style.height = `${startRect.height}px`;
    composer.style.right = "auto";
    composer.style.margin = "0";
    composer.style.zIndex = "20";
    // Force layout flush so the transition starts cleanly from startRect
    void composer.offsetHeight;

    document.body.classList.add("is-morphing-chat");
    composer.classList.add("is-morphing");

    const MORPH_MS = 285;
    requestAnimationFrame(() => {
      composer.classList.add("is-morphing-go");
      composer.style.left = `${targetLeft}px`;
      composer.style.top = `${targetTop}px`;
      composer.style.width = `${targetW}px`;
      composer.style.height = `${targetH}px`;
      composer.style.backgroundColor = "var(--nt-card-bg)";
      composer.style.borderColor = "var(--nt-card-border)";
      stage.classList.add("is-active");
    });

    const restoreAfterAbort = () => {
      morphInFlight = false;
      document.body.classList.remove("is-morphing-chat");
      composer.classList.remove("is-morphing", "is-morphing-go");
      composer.removeAttribute("style");
      morphRow.remove();
      if (composerOriginParent && composer.parentNode !== composerOriginParent) {
        composerOriginParent.append(composer);
      }
      stage.remove();
    };

    setTimeout(async () => {
      const committed = await request("commitChatHandoff", { handoffId: prep.handoffId });
      if (!committed?.ok) {
        restoreAfterAbort();
      }
    }, MORPH_MS);

    return true;
  }

  const NON_NAVIGATING_KINDS = new Set(["tab", "calculator", "action", "space", "site-search"]);

  function beginNavigatingOut() {
    if (navigatingOut || morphInFlight) {
      return;
    }
    navigatingOut = true;
    querySeq++;
    clearTimeout(staleRowsTimer);
    staleRowsTimer = 0;
    pendingFreshItems = null;
    resultsWrap.hidden = true;
    input.setAttribute("aria-expanded", "false");
    input.blur();
    document.body.classList.add("is-navigating");
  }

  function cancelNavigatingOut() {
    if (!navigatingOut) {
      return;
    }
    navigatingOut = false;
    document.body.classList.remove("is-navigating");
  }

  function activateItem(item, newTab = false, rowEl = null) {
    if (!item || morphInFlight || navigatingOut) {
      return;
    }
    if ((item.kind === "lens" || item.kind === "image-ask") && attachedImage) {
      if (item.kind === "image-ask" && askUsesChat) {
        const imgSnap = attachedImage;
        const qSnap = input.value.trim();
        startAskChatMorph(qSnap, imgSnap, newTab).then((handled) => {
          if (!handled && imgSnap) {
            if (!newTab) {
              beginNavigatingOut();
            }
            request("imageSearch", {
              name: imgSnap.name,
              mimeType: imgSnap.mimeType,
              base64: imgSnap.base64,
              query: qSnap,
              mode: "ask",
              newTab,
            }).then((res) => {
              if (!newTab && !res?.ok) {
                cancelNavigatingOut();
              }
            });
          }
        });
        return;
      }
      if (!newTab) {
        beginNavigatingOut();
      }
      request("imageSearch", {
        name: attachedImage.name,
        mimeType: attachedImage.mimeType,
        base64: attachedImage.base64,
        query: input.value.trim(),
        mode: item.kind === "image-ask" ? "ask" : "lens",
        newTab,
      }).then((res) => {
        if (!newTab && !res?.ok) {
          cancelNavigatingOut();
        }
      });
      return;
    }
    if (item.kind === "ask" && askUsesChat) {
      const qSnap = (item.query || item.title || input.value).trim();
      startAskChatMorph(qSnap, null, newTab).then((handled) => {
        if (!handled && item.url) {
          if (!newTab) {
            beginNavigatingOut();
          }
          request("navigate", { url: item.url, newTab });
        }
      });
      return;
    }
    if (item.nativeId) {
      const willNavigate = !newTab && !NON_NAVIGATING_KINDS.has(item.kind);
      if (willNavigate) {
        beginNavigatingOut();
      }
      request("urlbarPick", {
        nativeId: item.nativeId,
        newTab,
        typed: activeQueryTyped.trim() || input.value.trim(),
      }).then((res) => {
        if (willNavigate && (!res?.ok || res?.copied || res?.stayed)) {
          cancelNavigatingOut();
        }
        if (res?.copied && rowEl) {
          const act = rowEl.querySelector(".result-action");
          if (act) {
            act.textContent = "Copied";
          }
        }
      });
      return;
    }
    if (item.kind === "tab" && ((typeof item.tabKey === "number" && item.tabKey > 0) || (typeof item.browserId === "number" && item.browserId > 0))) {
      request("switchToTab", { tabKey: item.tabKey ?? null, browserId: item.browserId ?? null });
      return;
    }
    if (item.kind === "engine" && !item.query) {
      enterSearchMode({ mode: "engine", engineName: item.engineName, name: item.engineName, icon: item.icon || null });
      return;
    }
    if (item.kind === "search" || item.kind === "recent-search" || item.kind === "engine") {
      if (!newTab) {
        beginNavigatingOut();
      }
      request("search", { query: item.query, engineName: item.engineName || null, newTab });
      return;
    }
    if (item.url) {
      if (!newTab) {
        beginNavigatingOut();
      }
      request("navigate", { url: item.url, newTab });
    }
  }

  function submitCurrent(newTab = false) {
    if (morphInFlight || navigatingOut) {
      return;
    }
    if (attachedImage) {
      const mode = items[selectedIndex]?.kind === "image-ask" ? "ask" : "lens";
      if (mode === "ask" && askUsesChat) {
        const imgSnap = attachedImage;
        const qSnap = input.value.trim();
        startAskChatMorph(qSnap, imgSnap, newTab).then((handled) => {
          if (!handled && imgSnap) {
            if (!newTab) {
              beginNavigatingOut();
            }
            request("imageSearch", {
              name: imgSnap.name,
              mimeType: imgSnap.mimeType,
              base64: imgSnap.base64,
              query: qSnap,
              mode: "ask",
              newTab,
            }).then((res) => {
              if (!newTab && !res?.ok) {
                cancelNavigatingOut();
              }
            });
          }
        });
        return;
      }
      if (!newTab) {
        beginNavigatingOut();
      }
      request("imageSearch", {
        name: attachedImage.name,
        mimeType: attachedImage.mimeType,
        base64: attachedImage.base64,
        query: input.value.trim(),
        mode,
        newTab,
      }).then((res) => {
        if (!newTab && !res?.ok) {
          cancelNavigatingOut();
        }
      });
      return;
    }
    if (selectedIndex >= 0 && items[selectedIndex]) {
      const rowEl = resultsEl.querySelectorAll(".result-row")[selectedIndex] || null;
      activateItem(items[selectedIndex], newTab, rowEl);
      return;
    }
    const raw = input.value.trim();
    if (!raw) {
      return;
    }
    if (!newTab) {
      beginNavigatingOut();
    }
    if (activeSearchMode?.mode === "engine" && activeSearchMode.engineName) {
      request("search", { query: raw, engineName: activeSearchMode.engineName, newTab });
      return;
    }
    if (looksLikeUrl(raw)) {
      const target = BROWSER_SCHEME_RE.test(raw) ? raw : `https://${raw}`;
      request("navigate", { url: target, newTab });
    } else {
      request("search", { query: raw, newTab });
    }
  }

  // ---------- Shortcuts ----------
  function renderShortcuts() {
    shortcutsEl.replaceChildren();
    shortcuts.forEach((entry, index) => {
      const wrap = document.createElement("div");
      wrap.className = "shortcut";
      wrap.draggable = true;
      wrap.dataset.index = String(index);

      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "shortcut-hit";
      btn.title = entry.title || displayHost(entry.url);

      const tile = document.createElement("span");
      tile.className = "shortcut-tile";
      tile.append(buildTileVisual(entry));

      const label = document.createElement("span");
      label.className = "shortcut-label";
      label.textContent = entry.title || displayHost(entry.url);

      btn.append(tile, label);

      const removeBtn = document.createElement("button");
      removeBtn.type = "button";
      removeBtn.className = "shortcut-remove";
      removeBtn.textContent = "\u00d7";
      removeBtn.setAttribute("aria-label", `Remove ${label.textContent}`);
      removeBtn.addEventListener("click", (event) => {
        event.stopPropagation();
        removeShortcut(index);
      });

      wrap.append(btn, removeBtn);

      btn.addEventListener("click", (event) => {
        const openInNewTab = event.ctrlKey || event.metaKey;
        if (!openInNewTab) {
          beginNavigatingOut();
        }
        request("navigate", { url: entry.url, newTab: openInNewTab });
      });
      btn.addEventListener("auxclick", (event) => {
        if (event.button === 1) {
          event.preventDefault();
          request("navigate", { url: entry.url, newTab: true });
        }
      });
      wrap.addEventListener("contextmenu", (event) => {
        event.preventDefault();
        openContextMenu(event.clientX, event.clientY, index);
      });

      wrap.addEventListener("dragstart", (event) => {
        dragIndex = index;
        wrap.classList.add("dragging");
        event.dataTransfer.effectAllowed = "move";
        event.dataTransfer.setData("text/plain", String(index));
      });
      wrap.addEventListener("dragend", () => {
        dragIndex = -1;
        wrap.classList.remove("dragging");
        for (const el of shortcutsEl.querySelectorAll(".drag-over")) {
          el.classList.remove("drag-over");
        }
      });
      wrap.addEventListener("dragover", (event) => {
        if (dragIndex < 0 || dragIndex === index) {
          return;
        }
        event.preventDefault();
        event.dataTransfer.dropEffect = "move";
        wrap.classList.add("drag-over");
      });
      wrap.addEventListener("dragleave", () => {
        wrap.classList.remove("drag-over");
      });
      wrap.addEventListener("drop", (event) => {
        event.preventDefault();
        wrap.classList.remove("drag-over");
        if (dragIndex < 0 || dragIndex === index) {
          return;
        }
        moveShortcut(dragIndex, index);
      });

      shortcutsEl.append(wrap);
    });

    if (shortcuts.length < MAX_SHORTCUTS) {
      const add = document.createElement("button");
      add.type = "button";
      add.className = "shortcut shortcut-add";
      add.setAttribute("aria-label", "Add shortcut");
      const tile = document.createElement("span");
      tile.className = "shortcut-tile";
      tile.append(svgIcon("plus"));
      const label = document.createElement("span");
      label.className = "shortcut-label";
      label.textContent = "Add";
      add.append(tile, label);
      add.addEventListener("click", () => openModal(-1));
      shortcutsEl.append(add);
    }
  }

  async function persistShortcuts() {
    const clean = shortcuts.map((s) => ({ title: s.title, url: s.url }));
    const res = await request("saveShortcuts", { shortcuts: clean });
    if (Array.isArray(res?.shortcuts)) {
      shortcuts = res.shortcuts;
    }
    renderShortcuts();
  }

  function removeShortcut(index) {
    shortcuts.splice(index, 1);
    persistShortcuts();
  }

  function moveShortcut(from, to) {
    if (from < 0 || to < 0 || from >= shortcuts.length || to >= shortcuts.length || from === to) {
      return;
    }
    const [item] = shortcuts.splice(from, 1);
    shortcuts.splice(to, 0, item);
    persistShortcuts();
  }

  // ---------- Context menu ----------
  function closeContextMenu() {
    ctxMenu.hidden = true;
    ctxIndex = -1;
  }

  function openContextMenu(x, y, index) {
    ctxIndex = index;
    const leftBtn = ctxMenu.querySelector('[data-action="move-left"]');
    const rightBtn = ctxMenu.querySelector('[data-action="move-right"]');
    leftBtn.disabled = index <= 0;
    rightBtn.disabled = index >= shortcuts.length - 1;
    ctxMenu.hidden = false;
    const w = ctxMenu.offsetWidth || 170;
    const h = ctxMenu.offsetHeight || 190;
    ctxMenu.style.left = `${Math.max(8, Math.min(x, window.innerWidth - w - 8))}px`;
    ctxMenu.style.top = `${Math.max(8, Math.min(y, window.innerHeight - h - 8))}px`;
  }

  ctxMenu.addEventListener("click", async (event) => {
    const btn = event.target.closest("[data-action]");
    if (!btn || ctxIndex < 0) {
      return;
    }
    const index = ctxIndex;
    const action = btn.dataset.action;
    closeContextMenu();
    if (action === "edit") {
      openModal(index);
    } else if (action === "open-tab") {
      request("navigate", { url: shortcuts[index].url, newTab: true });
    } else if (action === "move-left") {
      moveShortcut(index, index - 1);
    } else if (action === "move-right") {
      moveShortcut(index, index + 1);
    } else if (action === "remove") {
      removeShortcut(index);
    } else if (action === "reset") {
      const res = await request("resetShortcuts");
      if (Array.isArray(res?.shortcuts)) {
        shortcuts = res.shortcuts;
        renderShortcuts();
      }
    }
  });

  // ---------- Modal ----------
  function openModal(index) {
    editingIndex = index;
    modalError.hidden = true;
    modalError.textContent = "";
    if (index >= 0 && shortcuts[index]) {
      modalTitle.textContent = "Edit shortcut";
      titleInput.value = shortcuts[index].title || "";
      urlInput.value = shortcuts[index].url || "";
    } else {
      modalTitle.textContent = "Add shortcut";
      titleInput.value = "";
      urlInput.value = "";
    }
    modalScrim.hidden = false;
    (index >= 0 ? titleInput : urlInput).focus();
  }

  function closeModal() {
    modalScrim.hidden = true;
    editingIndex = -1;
  }

  function normalizeUserUrl(raw) {
    const text = raw.trim();
    if (!text) {
      return null;
    }
    const withScheme = /^[a-z]+:\/\//i.test(text) ? text : `https://${text}`;
    try {
      const parsed = new URL(withScheme);
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
        return null;
      }
      return parsed.href;
    } catch {
      return null;
    }
  }

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const url = normalizeUserUrl(urlInput.value);
    if (!url) {
      modalError.textContent = "Enter a valid http:// or https:// address.";
      modalError.hidden = false;
      return;
    }
    const title = titleInput.value.trim() || displayHost(url);
    if (editingIndex >= 0 && shortcuts[editingIndex]) {
      shortcuts[editingIndex] = { title, url };
    } else if (shortcuts.length < MAX_SHORTCUTS) {
      shortcuts.push({ title, url });
    }
    closeModal();
    await persistShortcuts();
  });

  modalCancel.addEventListener("click", closeModal);
  modalScrim.addEventListener("click", (event) => {
    if (event.target === modalScrim) {
      closeModal();
    }
  });

  // ---------- Events ----------
  addImageBtn.addEventListener("click", () => imageFileInput.click());
  imageFileInput.addEventListener("change", () => {
    const file = imageFileInput.files?.[0];
    imageFileInput.value = "";
    if (file) {
      attachImageFile(file);
    }
  });

  composer.addEventListener("dragover", (event) => {
    if (dragIndex >= 0) {
      return;
    }
    if ([...(event.dataTransfer?.types || [])].includes("Files")) {
      event.preventDefault();
      event.dataTransfer.dropEffect = "copy";
      composer.classList.add("file-drag-over");
    }
  });
  composer.addEventListener("dragleave", (event) => {
    if (!composer.contains(event.relatedTarget)) {
      composer.classList.remove("file-drag-over");
    }
  });
  composer.addEventListener("drop", (event) => {
    composer.classList.remove("file-drag-over");
    if (dragIndex >= 0) {
      return;
    }
    const file = event.dataTransfer?.files?.[0];
    if (file) {
      event.preventDefault();
      attachImageFile(file);
    }
  });

  input.addEventListener("paste", (event) => {
    const file = [...(event.clipboardData?.files || [])].find((f) => f.type?.startsWith("image/"));
    if (file) {
      event.preventDefault();
      attachImageFile(file);
    }
  });

  input.addEventListener("compositionstart", () => {
    isComposing = true;
    allowAutofill = false;
  });
  input.addEventListener("compositionend", () => {
    isComposing = false;
  });

  searchModeClearBtn?.addEventListener("click", () => {
    exitSearchMode();
  });

  tabToSearchHint?.addEventListener("mousedown", (event) => {
    event.preventDefault();
  });
  tabToSearchHint?.addEventListener("click", () => {
    if (activeSiteSearchHint) {
      enterSearchMode(activeSiteSearchHint);
    }
  });

  input.addEventListener("input", (event) => {
    const type = event.inputType || "";
    const cur = input.value;
    // Typing a trailing Space after a keyword trigger (e.g. "yt ", "@ddg ", "github ")
    // enters site/engine search mode immediately, matching Zen's native urlbar!
    if (
      !activeSearchMode &&
      !attachedImage &&
      !isComposing &&
      activeSiteSearchHint?.triggerType === "keyword" &&
      cur.endsWith(" ") &&
      cur.trim() === lastTyped.trim() &&
      cur.trim().length > 0
    ) {
      enterSearchMode(activeSiteSearchHint);
      return;
    }
    allowAutofill =
      !isComposing &&
      !activeSearchMode &&
      !type.startsWith("delete") &&
      cur.length > lastTyped.length &&
      input.selectionStart === cur.length &&
      input.selectionEnd === cur.length;
    lastTyped = cur;
    if (!cur.trim()) {
      activeSiteSearchHint = null;
      renderSiteSearchHint();
    }
    updateSendState();
    scheduleQuery();
  });

  input.addEventListener("click", () => {
    if (!attachedImage && !input.value.trim() && resultsWrap.hidden) {
      scheduleZeroPrefixQuery();
    }
  });

  input.addEventListener("keydown", (event) => {
    if (event.key === "ArrowDown") {
      if (items.length) {
        event.preventDefault();
        userMovedSelection = true;
        selectedIndex = (selectedIndex + 1) % items.length;
        updateSelectedRow();
      } else if (!attachedImage && !input.value.trim()) {
        event.preventDefault();
        scheduleZeroPrefixQuery();
      }
    } else if (event.key === "ArrowUp") {
      if (items.length) {
        event.preventDefault();
        userMovedSelection = true;
        selectedIndex = selectedIndex <= 0 ? items.length - 1 : selectedIndex - 1;
        updateSelectedRow();
      }
    } else if (event.key === "Tab") {
      if (!event.shiftKey && !activeSearchMode && activeSiteSearchHint && !attachedImage) {
        event.preventDefault();
        enterSearchMode(activeSiteSearchHint);
      } else if (!resultsWrap.hidden && items.length) {
        event.preventDefault();
        userMovedSelection = true;
        selectedIndex = event.shiftKey
          ? (selectedIndex <= 0 ? items.length - 1 : selectedIndex - 1)
          : (selectedIndex + 1) % items.length;
        updateSelectedRow();
      }
    } else if (event.key === "Backspace") {
      if (activeSearchMode && !input.value && input.selectionStart === 0 && input.selectionEnd === 0) {
        event.preventDefault();
        exitSearchMode();
      }
    } else if (event.key === "Enter") {
      event.preventDefault();
      submitCurrent(event.ctrlKey || event.metaKey);
    } else if (event.key === "Escape") {
      if (attachedImage) {
        event.preventDefault();
        if (input.value) {
          input.value = "";
          lastTyped = "";
          renderImageActionRows();
        } else {
          attachedImage = null;
          imageFileInput.value = "";
          renderAttachment();
        }
      } else if (!resultsWrap.hidden) {
        event.preventDefault();
        hideResults();
      } else if (input.value) {
        event.preventDefault();
        input.value = "";
        lastTyped = "";
        activeSiteSearchHint = null;
        renderSiteSearchHint();
        updateSendState();
      } else if (activeSearchMode) {
        event.preventDefault();
        exitSearchMode();
      }
    }
  });

  sendBtn.addEventListener("click", (event) => submitCurrent(event.ctrlKey || event.metaKey));

  document.addEventListener("mousedown", (event) => {
    if (!ctxMenu.hidden && !ctxMenu.contains(event.target)) {
      closeContextMenu();
    }
    if (!resultsWrap.hidden && !document.getElementById("composer").contains(event.target)) {
      hideResults();
    }
  });

  // ---------- Settings panel (180deg spin + expand morph from Dia logo) ----------
  function ensureFrontEmblemClone() {
    if (frontEmblemReady || !settingsFrontEmblem || !emblemBtn) {
      return;
    }
    const sourceSvg = emblemBtn.querySelector(".emblem");
    if (!sourceSvg) {
      return;
    }
    const clone = sourceSvg.cloneNode(true);
    const idMap = new Map();
    for (const node of clone.querySelectorAll("[id]")) {
      const oldId = node.getAttribute("id");
      if (!oldId) {
        continue;
      }
      const nextId = `${oldId}-morph`;
      idMap.set(oldId, nextId);
      node.setAttribute("id", nextId);
    }
    if (idMap.size) {
      const urlAttrs = ["clip-path", "fill", "stroke", "filter"];
      for (const node of [clone, ...clone.querySelectorAll("*")]) {
        for (const attr of urlAttrs) {
          const val = node.getAttribute(attr);
          if (!val || !val.includes("url(#")) {
            continue;
          }
          const updated = val.replace(/url\(#([^)]+)\)/g, (m, id) =>
            idMap.has(id) ? `url(#${idMap.get(id)})` : m
          );
          if (updated !== val) {
            node.setAttribute(attr, updated);
          }
        }
      }
    }
    // Insert a solid arch-shaped silhouette behind the carved recess so the popping-out
    // Dia emblem reads as a sculpted 3D arch object rather than a hollow hole (no rectangular card).
    const archBack = document.createElementNS(SVG_NS, "path");
    archBack.setAttribute(
      "d",
      "M10 59 C10 31.4 32.4 9 60 9 C87.6 9 110 31.4 110 59 C110 68.1 107.5 77 102.9 84.8 C100.1 89.4 97.6 91.7 92.8 90.4 C81.5 87.3 71.5 83.2 60 83.2 C48.5 83.2 38.5 87.3 27.2 90.4 C22.4 91.7 19.9 89.4 17.1 84.8 C12.5 77 10 68.1 10 59 Z"
    );
    archBack.setAttribute("class", "morph-arch-solid");
    archBack.style.opacity = "0";
    const defsEl = clone.querySelector("defs");
    if (defsEl && defsEl.nextSibling) {
      clone.insertBefore(archBack, defsEl.nextSibling);
    } else {
      clone.appendChild(archBack);
    }
    morphArchSolid = archBack;

    if (morphEmblemGlow && morphEmblemGlow.parentElement === settingsFrontEmblem) {
      settingsFrontEmblem.insertBefore(clone, morphEmblemGlow);
    } else {
      settingsFrontEmblem.prepend(clone);
    }
    frontEmblemReady = true;
  }

  function solveCubicBezier(x1, y1, x2, y2, t) {
    if (t <= 0) {
      return 0;
    }
    if (t >= 1) {
      return 1;
    }
    const cx = 3 * x1;
    const bx = 3 * (x2 - x1) - cx;
    const ax = 1 - cx - bx;
    const cy = 3 * y1;
    const by = 3 * (y2 - y1) - cy;
    const ay = 1 - cy - by;
    const sampleX = (u) => ((ax * u + bx) * u + cx) * u;
    const sampleY = (u) => ((ay * u + by) * u + cy) * u;
    const sampleDX = (u) => (3 * ax * u + 2 * bx) * u + cx;
    let u = t;
    for (let i = 0; i < 6; i++) {
      const err = sampleX(u) - t;
      const slope = sampleDX(u);
      if (Math.abs(err) < 1e-5 || Math.abs(slope) < 1e-6) {
        break;
      }
      u -= err / slope;
    }
    u = Math.max(0, Math.min(1, u));
    return sampleY(u);
  }

  function measureSettingsMorph(useRestingAnchor = false) {
    const anchor = useRestingAnchor ? emblemWrap || emblemBtn : emblemBtn || emblemWrap;
    const r = anchor?.getBoundingClientRect();
    const startW = r && r.width > 10 ? r.width : 76;
    const startH = r && r.height > 10 ? r.height : 61;
    const startCx = r ? r.left + r.width / 2 : window.innerWidth / 2;
    const startCy = r ? r.top + r.height / 2 : window.innerHeight * 0.32;
    const targetW = Math.min(440, Math.max(296, window.innerWidth - 36));
    const targetH = Math.min(548, Math.max(320, window.innerHeight - 48));
    const targetCx = window.innerWidth / 2;
    const targetCy = window.innerHeight / 2;
    return {
      startW,
      startH,
      dx: startCx - targetCx,
      dy: startCy - targetCy,
      targetW,
      targetH,
    };
  }

  function renderSettingsMorph(e) {
    if (!settingsMorphGeom || !settingsCard3d || !settingsScrimBg) {
      return;
    }
    const clamped = Math.max(0, Math.min(1, e));
    const g = settingsMorphGeom;
    const curX = g.dx * (1 - clamped);
    const curY = g.dy * (1 - clamped);
    const liftZ = Math.sin(clamped * Math.PI) * 86;
    const deg = clamped * 180;

    // Front half (0deg -> 90deg): ONLY the sculpted Dia arch pops out and rotates.
    // Back half (90deg -> 180deg): transformation into the settings box begins at 90deg!
    const frontP = Math.min(1, clamped / 0.5);
    const backP = Math.max(0, (clamped - 0.5) / 0.5);
    const popScale = 1 + frontP * 0.75; // 1.0x -> 1.75x at 90deg
    const midW = g.startW * 1.75;
    const midH = g.startH * 1.75;

    let curW;
    let curH;
    let rTop;
    let rBot;
    if (clamped < 0.5) {
      curW = g.startW;
      curH = g.startH;
      rTop = 38;
      rBot = 24;
    } else {
      const boxE = 1 - Math.pow(1 - backP, 2.3);
      curW = midW + (g.targetW - midW) * boxE;
      curH = midH + (g.targetH - midH) * boxE;
      rTop = 44 + (22 - 44) * boxE;
      rBot = 32 + (22 - 32) * boxE;
    }

    settingsCard3d.style.width = `${curW.toFixed(1)}px`;
    settingsCard3d.style.height = `${curH.toFixed(1)}px`;
    settingsCard3d.style.borderRadius = `${rTop.toFixed(1)}px ${rTop.toFixed(1)}px ${rBot.toFixed(1)}px ${rBot.toFixed(1)}px`;
    settingsCard3d.style.transform = `translate3d(calc(-50% + ${curX.toFixed(1)}px), calc(-50% + ${curY.toFixed(1)}px), ${liftZ.toFixed(1)}px) rotateY(${deg.toFixed(2)}deg)`;

    if (settingsFrontEmblem) {
      const shadowBlur = (frontP * 18).toFixed(1);
      const shadowY = (frontP * 10).toFixed(1);
      const shadowAlpha = (frontP * 0.34).toFixed(3);
      settingsFrontEmblem.style.transform = `scale(${popScale.toFixed(3)})`;
      settingsFrontEmblem.style.opacity = clamped < 0.5 ? "1" : "0";
      settingsFrontEmblem.style.filter =
        frontP > 0.02 ? `drop-shadow(0 ${shadowY}px ${shadowBlur}px rgba(0, 0, 0, ${shadowAlpha}))` : "";
    }
    if (morphArchSolid) {
      morphArchSolid.style.opacity = String(Math.min(1, frontP * 2.2).toFixed(3));
    }

    if (clamped < 0.5 && clickSweepActive) {
      renderMorphClickSweep(clamped / 0.46);
    } else {
      renderMorphClickSweep(1);
    }

    if (settingsPanel) {
      settingsPanel.style.visibility = clamped < 0.5 ? "hidden" : "visible";
    }
    if (settingsPanelInner) {
      const innerP = Math.max(0, Math.min(1, (backP - 0.06) / 0.58));
      const sx = curW / g.targetW;
      const sy = curH / g.targetH;
      settingsPanelInner.style.width = `${g.targetW}px`;
      settingsPanelInner.style.height = `${g.targetH}px`;
      settingsPanelInner.style.opacity = String(innerP.toFixed(3));
      settingsPanelInner.style.transform = `translate(-50%, -50%) scale(${sx.toFixed(4)}, ${sy.toFixed(4)})`;
    }
    settingsScrimBg.style.opacity = String(Math.max(0, Math.min(1, clamped * 1.25)).toFixed(3));
  }

  function finishSettingsOpen() {
    settingsRaf = 0;
    settingsProgress = 1;
    settingsState = "open";
    clickSweepActive = false;
    renderMorphClickSweep(1);
    if (settingsPanel) {
      settingsPanel.style.visibility = "visible";
    }
    if (settingsMorphGeom && settingsCard3d) {
      settingsCard3d.style.width = `${settingsMorphGeom.targetW}px`;
      settingsCard3d.style.height = `${settingsMorphGeom.targetH}px`;
      settingsCard3d.style.borderRadius = "22px";
      settingsCard3d.classList.add("settled");
    }
    if (settingsScrimBg) {
      settingsScrimBg.style.opacity = "1";
    }
    settingsPanel?.focus({ preventScroll: true });
  }

  function finishSettingsClose(restoreFocus = true) {
    settingsRaf = 0;
    settingsProgress = 0;
    settingsState = "closed";
    clickSweepActive = false;
    renderMorphClickSweep(1);
    settingsCard3d?.classList.remove("settled");
    if (settingsScrim) {
      settingsScrim.hidden = true;
    }
    emblemBtn?.classList.remove("morph-hidden");
    emblemBtn?.setAttribute("aria-expanded", "false");
    if (restoreFocus) {
      emblemBtn?.focus({ preventScroll: true });
    }
  }

  function animateSettingsMorph(targetState, durationMs, restoreFocus = true) {
    if (settingsRaf) {
      cancelAnimationFrame(settingsRaf);
      settingsRaf = 0;
    }
    const reduced = !!window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches;
    if (reduced || durationMs <= 0) {
      if (targetState === "open") {
        renderSettingsMorph(1);
        finishSettingsOpen();
      } else {
        renderSettingsMorph(0);
        finishSettingsClose(restoreFocus);
      }
      return;
    }
    const fromP = settingsProgress;
    const toP = targetState === "open" ? 1 : 0;
    const span = Math.abs(toP - fromP);
    if (span < 0.001) {
      if (targetState === "open") {
        finishSettingsOpen();
      } else {
        finishSettingsClose(restoreFocus);
      }
      return;
    }
    const scaledDuration = Math.max(120, durationMs * span);
    const t0 = performance.now();
    const tick = (now) => {
      const rawT = Math.min(1, (now - t0) / scaledDuration);
      const easedT =
        targetState === "open"
          ? solveCubicBezier(0.28, 0.06, 0.16, 1, rawT)
          : solveCubicBezier(0.32, 0.04, 0.22, 1, rawT);
      settingsProgress = fromP + (toP - fromP) * easedT;
      renderSettingsMorph(settingsProgress);
      if (rawT >= 1) {
        if (targetState === "open") {
          finishSettingsOpen();
        } else {
          finishSettingsClose(restoreFocus);
        }
        return;
      }
      settingsRaf = requestAnimationFrame(tick);
    };
    settingsRaf = requestAnimationFrame(tick);
  }

  function openSettingsPanel(originS = null) {
    if (!settingsScrim || !emblemBtn || settingsState === "open" || settingsState === "opening") {
      return;
    }
    closeContextMenu();
    if (!resultsWrap.hidden) {
      hideResults();
    }
    stopComposerSweep();
    hideEmblemHoverGlow();
    ensureFrontEmblemClone();

    const { total } = getEmblemLoopLut();
    clickSweepOriginS = typeof originS === "number" && Number.isFinite(originS) ? originS : total * 0.5;
    clickSweepActive = !window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches;

    if (settingsState === "closed") {
      settingsMorphGeom = measureSettingsMorph(false);
      settingsProgress = 0;
      settingsCard3d?.classList.remove("settled");
      emblemBtn.classList.add("morph-hidden");
      emblemBtn.setAttribute("aria-expanded", "true");
      settingsScrim.hidden = false;
      renderSettingsMorph(0);
    } else {
      settingsCard3d?.classList.remove("settled");
      emblemBtn.setAttribute("aria-expanded", "true");
    }

    settingsState = "opening";
    // Refresh live prefs in parallel so any external changes show immediately
    request("getSettings").then((res) => {
      if (res?.settings) {
        applySettings(res.settings);
      }
    });
    animateSettingsMorph("open", 660);
  }

  function closeSettingsPanel(restoreFocus = true) {
    if (!settingsScrim || settingsState === "closed" || settingsState === "closing") {
      return;
    }
    clickSweepActive = false;
    renderMorphClickSweep(1);
    if (settingsState === "open") {
      settingsMorphGeom = measureSettingsMorph(true);
      settingsCard3d?.classList.remove("settled");
      settingsProgress = 1;
      renderSettingsMorph(1);
    }
    settingsState = "closing";
    animateSettingsMorph("closed", 480, restoreFocus);
  }

  function toggleSettingsKey(key) {
    if (!key) {
      return;
    }
    const sw = settingsScrim?.querySelector(`[data-setting-switch="${key}"]`);
    const nextVal = sw ? sw.getAttribute("aria-checked") !== "true" : !(currentSettings?.[key]);
    if (sw) {
      sw.setAttribute("aria-checked", String(nextVal));
    }
    applySettings({ [key]: nextVal });
    request("setSetting", { key, value: nextVal }).then((res) => {
      if (res?.settings) {
        applySettings(res.settings);
      }
    });
  }

  emblemBtn?.addEventListener("pointerenter", (event) => {
    if (settingsState !== "closed") {
      return;
    }
    if (logoGlowMode === "full") {
      emblemFullHovered = true;
      playEmblemFullSweep();
      return;
    }
    const s = nearestEmblemS(event.clientX, event.clientY);
    if (!emblemHoverTarget && emblemHoverAlpha < 0.02) {
      emblemHoverS = s;
    }
    emblemHoverTargetS = s;
    emblemHoverTarget = true;
    renderEmblemHoverSpot();
    ensureEmblemHoverTick();
  });

  emblemBtn?.addEventListener("pointermove", (event) => {
    if (settingsState !== "closed" || logoGlowMode !== "cursor") {
      return;
    }
    emblemHoverTargetS = nearestEmblemS(event.clientX, event.clientY);
    if (!emblemHoverTarget) {
      emblemHoverS = emblemHoverTargetS;
      emblemHoverTarget = true;
    }
    ensureEmblemHoverTick();
  });

  emblemBtn?.addEventListener("pointerleave", () => {
    emblemFullHovered = false;
    emblemHoverTarget = false;
    if (emblemHoverAlpha > 0.002) {
      ensureEmblemHoverTick();
    }
  });

  emblemBtn?.addEventListener("focus", () => {
    if (settingsState !== "closed" || !emblemBtn.matches(":focus-visible")) {
      return;
    }
    if (logoGlowMode === "full") {
      emblemFullHovered = true;
      playEmblemFullSweep();
      return;
    }
    const { total } = getEmblemLoopLut();
    emblemHoverS = total * 0.5;
    emblemHoverTargetS = total * 0.5;
    emblemHoverTarget = true;
    renderEmblemHoverSpot();
    ensureEmblemHoverTick();
  });

  emblemBtn?.addEventListener("blur", () => {
    emblemFullHovered = false;
    emblemHoverTarget = false;
    if (emblemHoverAlpha > 0.002) {
      ensureEmblemHoverTick();
    }
  });

  emblemBtn?.addEventListener("click", (event) => {
    let originS = null;
    if (logoGlowMode === "cursor") {
      if (event.detail > 0) {
        originS = nearestEmblemS(event.clientX, event.clientY);
      } else if (emblemHoverAlpha > 0.05) {
        originS = emblemHoverS;
      }
    }
    openSettingsPanel(originS);
  });

  settingsCloseBtn?.addEventListener("click", () => {
    closeSettingsPanel(true);
  });

  settingsScrimBg?.addEventListener("click", () => {
    closeSettingsPanel(true);
  });

  settingsScrim?.addEventListener("click", (event) => {
    const segBtn = event.target.closest(".nt-seg-btn");
    if (segBtn) {
      const segGroup = segBtn.closest("[data-setting-segment]");
      const key = segGroup?.dataset.settingSegment;
      const val = segBtn.dataset.value;
      if (key === "logoGlow" && (val === "full" || val === "cursor")) {
        event.stopPropagation();
        applyLogoGlowMode(val);
        request("setSetting", { key: "logoGlow", value: val }).then((res) => {
          if (res?.settings) {
            applySettings(res.settings);
          }
        });
      } else if (key === "siteButtonStyle" && (val === "minimal" || val === "solid")) {
        event.stopPropagation();
        applySiteButtonStyle(val);
        request("setSetting", { key: "siteButtonStyle", value: val }).then((res) => {
          if (res?.settings) {
            applySettings(res.settings);
          }
        });
      }
      return;
    }
    const sw = event.target.closest("[data-setting-switch]");
    if (sw) {
      event.stopPropagation();
      toggleSettingsKey(sw.dataset.settingSwitch);
      return;
    }
    const row = event.target.closest(".settings-row-toggle[data-setting]");
    if (row) {
      toggleSettingsKey(row.dataset.setting);
    }
  });

  transparencyInput?.addEventListener("input", () => {
    const pct = Math.max(0, Math.min(45, Math.round(Number(transparencyInput.value) || 0)));
    const opacity = Number(((100 - pct) / 100).toFixed(2));
    if (transparencyVal) {
      transparencyVal.textContent = `${pct}%`;
    }
    root.style.setProperty("--nt-backdrop-opacity", String(opacity));
    request("setSetting", { key: "transparency", value: pct });
  });

  resetShortcutsBtn?.addEventListener("click", async () => {
    const res = await request("resetShortcuts");
    if (Array.isArray(res?.shortcuts)) {
      shortcuts = res.shortcuts;
      shortcutsSig = JSON.stringify(shortcuts);
      renderShortcuts();
    }
    if (resetShortcutsBtn) {
      resetShortcutsBtn.textContent = "Shortcuts reset";
      clearTimeout(resetFeedbackTimer);
      resetFeedbackTimer = setTimeout(() => {
        resetShortcutsBtn.textContent = "Reset shortcuts";
      }, 1600);
    }
  });

  openZiaSettingsBtn?.addEventListener("click", () => {
    closeSettingsPanel(false);
    request("openZiaSettings");
  });

  window.addEventListener("resize", () => {
    if (settingsState === "open" && settingsCard3d) {
      settingsMorphGeom = measureSettingsMorph(true);
      settingsCard3d.style.width = `${settingsMorphGeom.targetW}px`;
      settingsCard3d.style.height = `${settingsMorphGeom.targetH}px`;
    }
  });

  document.addEventListener("ZiaNewTab:NavReset", cancelNavigatingOut);
  window.addEventListener("pageshow", cancelNavigatingOut);

  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      if (navigatingOut) {
        cancelNavigatingOut();
      } else if (settingsState !== "closed") {
        event.preventDefault();
        closeSettingsPanel(true);
      } else if (!modalScrim.hidden) {
        closeModal();
      } else if (!ctxMenu.hidden) {
        closeContextMenu();
      }
    }
  });

  // Clicking empty card focuses input for effortless typing
  composer.addEventListener("click", (event) => {
    if (!event.target.closest("button, input, a")) {
      input.focus();
    }
  });

  async function init() {
    root.dataset.logoGlow = logoGlowMode;
    root.dataset.siteBtnStyle = siteButtonStyle;
    updateSendState();
    const state = await request("getState");
    if (state?.theme) {
      applyTheme(state.theme);
    }
    if (state?.settings) {
      applySettings(state.settings);
    }
    if (Array.isArray(state?.shortcuts)) {
      const nextSig = JSON.stringify(state.shortcuts);
      if (nextSig !== shortcutsSig) {
        shortcuts = state.shortcuts;
        shortcutsSig = nextSig;
        renderShortcuts();
      }
    } else if (!shortcutsSig) {
      renderShortcuts();
    }
    if (!sweepPlayed && document.visibilityState === "visible") {
      requestAnimationFrame(playComposerSweep);
    }
  }

  init();
})();
