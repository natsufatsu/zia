(() => {
  "use strict";

  const root = document.documentElement;
  const backdropCanvas = document.getElementById("backdrop-canvas");
  const feedEl = document.getElementById("chat-feed");
  const emptyEl = document.getElementById("chat-empty");
  const contextIconsEl = document.getElementById("context-icons");
  const emptyTitleEl = document.getElementById("empty-title");
  const composerEl = document.getElementById("composer");
  const inputEl = document.getElementById("chat-input");
  const attachmentsEl = document.getElementById("attachments");
  const fileInputEl = document.getElementById("chat-file-input");
  const attachBtn = document.getElementById("attach-btn");
  const visionBtn = document.getElementById("vision-btn");
  const sendBtn = document.getElementById("send-btn");

  const composerSweep = document.getElementById("composer-sweep");
  const sweepBloomRect = document.getElementById("sweep-bloom-rect");
  const sweepRimRect = document.getElementById("sweep-rim-rect");
  const sweepRimL = document.getElementById("sweep-rim-l");
  const sweepRimR = document.getElementById("sweep-rim-r");
  const sweepBloomL = document.getElementById("sweep-bloom-l");
  const sweepBloomR = document.getElementById("sweep-bloom-r");

  const SVG_NS = "http://www.w3.org/2000/svg";
  const SWEEP_DURATION_MS = 560;
  const SWEEP_PAD = 14;

  let sweepEnabled = true;
  let sweepPlayed = false;
  let sweepRaf = 0;
  let sweepGeom = null;
  let visionEnabled = false;
  let attachedImages = []; // [{ id, name, objectUrl }]
  let chatContext = { siblingTitle: "", siblingUrl: "", workspaceIcons: [] };
  let messages = [];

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
    if (w < 60 || h < 30) {
      return null;
    }
    const r = Math.min(19.5, h / 2);
    const pad = SWEEP_PAD;
    const vbX = -pad;
    const vbY = -pad;
    const vbW = w + pad * 2;
    const vbH = h + pad * 2;
    composerSweep.setAttribute("viewBox", `${vbX} ${vbY} ${vbW} ${vbH}`);
    for (const maskId of ["chat-sweep-rim-mask", "chat-sweep-bloom-mask"]) {
      const mask = document.getElementById(maskId);
      if (mask) {
        mask.setAttribute("x", String(vbX));
        mask.setAttribute("y", String(vbY));
        mask.setAttribute("width", String(vbW));
        mask.setAttribute("height", String(vbH));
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
      const g = sweepGeom || geom;
      const left = sampleHalfPerimeter(g.w, g.h, g.r, -1, eased);
      const right = sampleHalfPerimeter(g.w, g.h, g.r, 1, eased);
      setSpot(sweepRimL, left.x, left.y, left.angle);
      setSpot(sweepBloomL, left.x, left.y, left.angle);
      setSpot(sweepRimR, right.x, right.y, right.angle);
      setSpot(sweepBloomR, right.x, right.y, right.angle);
      let alpha = 1;
      if (raw < 0.14) alpha = raw / 0.14;
      else if (raw > 0.72) alpha = Math.max(0, (1 - raw) / 0.28);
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
      workspaceIcons: Array.isArray(ctx.workspaceIcons) ? ctx.workspaceIcons : [],
    };
    const nextJson = JSON.stringify(next);
    if (nextJson === lastContextJson) {
      return;
    }
    lastContextJson = nextJson;
    chatContext = next;
    renderEmptyState();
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

  /* ---------- Attachments ---------- */
  function renderAttachments() {
    attachmentsEl.replaceChildren();
    if (!attachedImages.length) {
      attachmentsEl.hidden = true;
      updateSendState();
      return;
    }
    for (const att of attachedImages) {
      const chip = document.createElement("div");
      chip.className = "attachment-chip";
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
    }
    attachmentsEl.hidden = false;
    updateSendState();
  }

  function addImageFile(file) {
    if (!file || !file.type?.startsWith("image/")) {
      return;
    }
    const objectUrl = URL.createObjectURL(file);
    attachedImages.push({
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      name: file.name || "image.png",
      objectUrl,
    });
    renderAttachments();
  }

  /* ---------- Composer & messaging ---------- */
  function resizeInput() {
    inputEl.style.height = "auto";
    inputEl.style.height = `${Math.min(140, Math.max(24, inputEl.scrollHeight))}px`;
  }

  function updateSendState() {
    const canSend = !!inputEl.value.trim() || attachedImages.length > 0;
    sendBtn.disabled = !canSend;
  }

  function notifyTitle(titleText) {
    const clean = (titleText || "").trim().slice(0, 64) || "New Chat";
    document.title = clean;
    document.dispatchEvent(new CustomEvent("ZiaChat:Title", { detail: JSON.stringify({ title: clean }) }));
  }

  function renderAssistantPlaceholder(promptText, hadVision) {
    const target = chatContext.siblingTitle ? ` ("${chatContext.siblingTitle}")` : "";
    const visionNote = hadVision ? " with a tab screenshot attached" : "";
    return {
      text: `Ready for AI integration — your prompt${visionNote}${target ? ` about ${chatContext.siblingTitle}` : ""} was captured in the chat UI.`,
      note: "UI preview · Connect an AI provider later to stream live answers here.",
    };
  }

  function appendTurn(promptText, images, hadVision) {
    const isFirst = messages.length === 0;
    messages.push({ role: "user", text: promptText, images, hadVision });

    if (isFirst) {
      emptyEl.hidden = true;
      feedEl.hidden = false;
      inputEl.placeholder = "Ask anything...";
      notifyTitle(promptText || "Image chat");
    }

    const turn = document.createElement("div");
    turn.className = "msg-turn";

    // User bubble (right-aligned Dia accent pill)
    const userWrap = document.createElement("div");
    userWrap.className = "msg-user-wrap";
    if (images.length) {
      const imgGrid = document.createElement("div");
      imgGrid.className = "msg-user-images";
      for (const att of images) {
        const im = document.createElement("img");
        im.src = att.objectUrl;
        im.alt = att.name;
        imgGrid.append(im);
      }
      userWrap.append(imgGrid);
    }
    if (promptText) {
      const bubble = document.createElement("div");
      bubble.className = "msg-user-bubble";
      bubble.textContent = promptText;
      userWrap.append(bubble);
    }
    if (hadVision) {
      const tag = document.createElement("span");
      tag.className = "msg-vision-tag";
      tag.textContent = "Tab vision enabled";
      userWrap.append(tag);
    }
    turn.append(userWrap);

    // Assistant reply (left-aligned borderless prose + subtle Dia action icons)
    const reply = renderAssistantPlaceholder(promptText, hadVision);
    const asst = document.createElement("div");
    asst.className = "msg-assistant";

    const body = document.createElement("div");
    body.className = "msg-assistant-body";
    body.textContent = reply.text;

    const note = document.createElement("div");
    note.className = "msg-assistant-note";
    note.textContent = reply.note;

    const actions = document.createElement("div");
    actions.className = "msg-actions";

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
    const copySvg = () => svgIcon(["M8 8m0 2a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-8a2 2 0 0 1-2-2z", "M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"]);
    copyBtn.append(copySvg());
    copyBtn.addEventListener("click", () => {
      navigator.clipboard?.writeText(reply.text).catch(() => {});
      copyBtn.replaceChildren(svgIcon(["M20 6 9 17l-5-5"]));
      setTimeout(() => copyBtn.replaceChildren(copySvg()), 1200);
    });

    actions.append(upBtn, downBtn, copyBtn);
    asst.append(body, note, actions);
    turn.append(asst);
    feedEl.append(turn);
    feedEl.scrollTop = feedEl.scrollHeight;
  }

  function submitPrompt(overrideText = null) {
    const text = (overrideText !== null ? overrideText : inputEl.value).trim();
    const imgs = overrideText !== null ? [] : attachedImages.slice();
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
    appendTurn(text, imgs, visionEnabled);
  }

  /* ---------- Event wiring ---------- */
  inputEl.addEventListener("input", () => {
    resizeInput();
    updateSendState();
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

  attachBtn.addEventListener("click", () => fileInputEl.click());
  fileInputEl.addEventListener("change", () => {
    for (const file of fileInputEl.files || []) {
      addImageFile(file);
    }
    fileInputEl.value = "";
    inputEl.focus();
  });

  visionBtn.addEventListener("click", () => {
    visionEnabled = !visionEnabled;
    visionBtn.setAttribute("aria-pressed", String(visionEnabled));
  });

  sendBtn.addEventListener("click", () => submitPrompt());

  composerEl.addEventListener("dragover", (event) => {
    if (event.dataTransfer?.types?.includes("Files")) {
      event.preventDefault();
    }
  });
  composerEl.addEventListener("drop", (event) => {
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

  document.addEventListener("ZiaChat:Submit", (event) => {
    try {
      const payload = JSON.parse(event.detail);
      if (payload?.text) {
        submitPrompt(payload.text);
      }
    } catch {}
  });

  document.addEventListener("ZiaChat:Focus", () => {
    inputEl.focus();
    if (!sweepPlayed && document.visibilityState === "visible") {
      requestAnimationFrame(() => playComposerSweep());
    }
  });

  // Paint default cached backdrop immediately, then notify chrome host
  paintBackdrop();
  document.dispatchEvent(new CustomEvent("ZiaChat:Ready"));
  requestAnimationFrame(() => {
    inputEl.focus();
    playComposerSweep();
  });
})();
