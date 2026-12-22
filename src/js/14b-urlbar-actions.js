  // ---------- Zia URL bar action footer (+ Add image & Go / Search / Switch / Lens)
  let urlbarPickingImage = false;

  function setupUrlbarActions() {
    const urlbar = gURLBar?.textbox || document.getElementById("urlbar");
    const input = urlbar?.querySelector(".urlbar-input") || gURLBar?.inputField;
    if (!urlbar || !input || document.getElementById("zia-urlbar-footer")) {
      return;
    }

    const SVG_NS = "http://www.w3.org/2000/svg";
    const IMAGE_MIME_BY_EXT = {
      png: "image/png",
      jpg: "image/jpeg",
      jpeg: "image/jpeg",
      webp: "image/webp",
      gif: "image/gif",
      bmp: "image/bmp",
      avif: "image/avif",
    };

    const svgEl = (width, height, strokeWidth, paths) => {
      const svg = document.createElementNS(SVG_NS, "svg");
      svg.setAttribute("viewBox", "0 0 24 24");
      svg.setAttribute("width", String(width));
      svg.setAttribute("height", String(height));
      svg.setAttribute("fill", "none");
      svg.setAttribute("stroke", "currentColor");
      svg.setAttribute("stroke-width", String(strokeWidth));
      svg.setAttribute("stroke-linecap", "round");
      svg.setAttribute("stroke-linejoin", "round");
      svg.setAttribute("aria-hidden", "true");
      for (const d of paths) {
        const p = document.createElementNS(SVG_NS, "path");
        p.setAttribute("d", d);
        svg.append(p);
      }
      return svg;
    };

    const footer = document.createElementNS(XHTML_NS, "div");
    footer.id = "zia-urlbar-footer";
    footer.className = "zia-urlbar-footer";

    const attachments = document.createElementNS(XHTML_NS, "div");
    attachments.id = "zia-urlbar-attachments";
    attachments.className = "zia-urlbar-attachments";
    attachments.hidden = true;

    const bar = document.createElementNS(XHTML_NS, "div");
    bar.className = "zia-urlbar-footer-bar";

    const addBtn = document.createElementNS(XHTML_NS, "button");
    addBtn.type = "button";
    addBtn.id = "zia-urlbar-add-image";
    addBtn.className = "zia-urlbar-add-image";
    addBtn.setAttribute("aria-label", "Add image for Google Lens search");
    const addLabel = document.createElementNS(XHTML_NS, "span");
    addLabel.textContent = "Add image";
    addBtn.append(svgEl(12.5, 12.5, 1.9, ["M12 5v14", "M5 12h14"]), addLabel);

    const rightWrap = document.createElementNS(XHTML_NS, "div");
    rightWrap.className = "zia-urlbar-footer-right";

    const siteClearBtn = document.createElementNS(XHTML_NS, "button");
    siteClearBtn.type = "button";
    siteClearBtn.id = "zia-urlbar-site-clear";
    siteClearBtn.className = "zia-urlbar-site-clear";
    siteClearBtn.hidden = true;
    siteClearBtn.setAttribute("aria-label", "Exit site search");
    siteClearBtn.setAttribute("title", "Exit site search (Esc or Backspace)");
    siteClearBtn.append(svgEl(12, 12, 2, ["M6 6l12 12", "M18 6L6 18"]));

    const goBtn = document.createElementNS(XHTML_NS, "button");
    goBtn.type = "button";
    goBtn.id = "zia-urlbar-go-btn";
    goBtn.className = "zia-urlbar-go-btn";
    goBtn.setAttribute("aria-label", "Search");
    goBtn.disabled = true;

    const arrowSvg = svgEl(15, 15, 1.9, ["M12 19V5", "m6 11 6-6 6 6"]);
    arrowSvg.setAttribute("class", "zia-urlbar-send-arrow");

    const goWrap = document.createElementNS(XHTML_NS, "span");
    goWrap.className = "zia-urlbar-send-go";
    goWrap.setAttribute("aria-hidden", "true");
    const siteIconWrap = document.createElementNS(XHTML_NS, "span");
    siteIconWrap.id = "zia-urlbar-site-icon";
    siteIconWrap.className = "zia-urlbar-site-icon";
    siteIconWrap.hidden = true;
    const goLabel = document.createElementNS(XHTML_NS, "span");
    goLabel.className = "zia-urlbar-send-label";
    goLabel.textContent = "Go";
    goWrap.append(siteIconWrap, goLabel, svgEl(12, 12, 2, ["M18 6v7a3 3 0 0 1-3 3H5", "m9 12-4 4 4 4"]));
    goBtn.append(arrowSvg, goWrap);

    rightWrap.append(siteClearBtn, goBtn);
    bar.append(addBtn, rightWrap);
    footer.append(attachments, bar);
    urlbar.append(footer);

    let attachedImage = null; // { name, mimeType, rawBytes, objectUrl }
    let errorTimer = 0;
    let activeSiteKey = "";
    let activeSiteIconSrc = "";
    let cachedUrlbarZenSiteSearch = undefined;
    const extractedSiteColors = new Map();

    const getUrlbarZenSiteSearch = () => {
      if (cachedUrlbarZenSiteSearch !== undefined) {
        return cachedUrlbarZenSiteSearch;
      }
      try {
        cachedUrlbarZenSiteSearch =
          ChromeUtils.importESModule("resource:///modules/ZenSiteSearch.sys.mjs")?.ZenSiteSearch || null;
      } catch {
        cachedUrlbarZenSiteSearch = null;
      }
      return cachedUrlbarZenSiteSearch;
    };

    const resolveReadableSiteColors = (colorStr) => {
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
      const lum = relLum(r, g, b);
      if (lum >= 0.52) {
        return { bg: colorStr, ink: "#14151a" };
      }
      if (1.05 / (lum + 0.05) >= 7.2) {
        return { bg: colorStr, ink: "#ffffff" };
      }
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
      const sAdj = Math.min(s, 0.78);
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
      let lo = 0;
      let hi = l0;
      for (let i = 0; i < 20; i++) {
        const mid = (lo + hi) / 2;
        const [rr, gg, bb] = hslToRgb(h, sAdj, mid);
        if (1.05 / (relLum(rr, gg, bb) + 0.05) >= 7.2) {
          lo = mid;
        } else {
          hi = mid;
        }
      }
      const [rr, gg, bb] = hslToRgb(h, sAdj, lo);
      return { bg: `rgb(${rr}, ${gg}, ${bb})`, ink: "#ffffff" };
    };

    const extractIconColor = (img) => {
      try {
        const canvas = document.createElementNS(XHTML_NS, "canvas");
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
        return `rgb(${Math.round(rSum / wSum)}, ${Math.round(gSum / wSum)}, ${Math.round(bSum / wSum)})`;
      } catch {
        return null;
      }
    };

    const applyGoSiteColor = (colorStr) => {
      const resolved = resolveReadableSiteColors(colorStr);
      if (resolved) {
        goBtn.style.setProperty("--zia-sm-color", resolved.bg);
        goBtn.style.setProperty("--zia-sm-ink", resolved.ink);
      } else if (colorStr) {
        goBtn.style.setProperty("--zia-sm-color", colorStr);
        goBtn.style.removeProperty("--zia-sm-ink");
      } else {
        goBtn.style.removeProperty("--zia-sm-color");
        goBtn.style.setProperty("--zia-sm-ink", "var(--zia-urlbar-action-ink)");
      }
    };

    const renderUrlbarSiteIcon = (key, iconSrc, hasFixedColor) => {
      if (!iconSrc) {
        activeSiteIconSrc = "";
        siteIconWrap.replaceChildren();
        siteIconWrap.hidden = true;
        return;
      }
      if (activeSiteIconSrc === iconSrc && siteIconWrap.firstChild) {
        siteIconWrap.hidden = false;
        return;
      }
      activeSiteIconSrc = iconSrc;
      siteIconWrap.replaceChildren();
      const img = document.createElementNS(XHTML_NS, "img");
      img.alt = "";
      img.decoding = "async";
      img.src = iconSrc;
      img.addEventListener(
        "load",
        () => {
          if (activeSiteKey !== key || hasFixedColor) {
            return;
          }
          const extracted = extractIconColor(img);
          if (extracted) {
            extractedSiteColors.set(key, extracted);
            applyGoSiteColor(extracted);
          }
        },
        { once: true }
      );
      img.addEventListener(
        "error",
        () => {
          if (activeSiteKey === key) {
            siteIconWrap.hidden = true;
          }
        },
        { once: true }
      );
      siteIconWrap.append(img);
      siteIconWrap.hidden = false;
    };

    const resolveUrlbarSiteMode = () => {
      if (attachedImage || !isOpen()) {
        return null;
      }
      const sm = gURLBar?.searchMode;
      if (!sm) {
        return null;
      }
      if (sm.zenSiteSearch) {
        const zss = getUrlbarZenSiteSearch();
        const site = zss?.getById?.(sm.zenSiteSearch) || null;
        const name = site?.name || sm.zenSiteSearch;
        const key = `zenSite:${sm.zenSiteSearch}`;
        const icon = site && typeof getZenSiteIconSync === "function" ? getZenSiteIconSync(site, null) : null;
        if (site && typeof warmZenSiteIcon === "function") {
          warmZenSiteIcon(site, null).then((resolved) => {
            if (resolved && activeSiteKey === key && activeSiteIconSrc !== resolved) {
              renderUrlbarSiteIcon(key, resolved, !!site.color);
            }
          });
        }
        return {
          key,
          name,
          color: site?.color || extractedSiteColors.get(key) || null,
          hasFixedColor: !!site?.color,
          icon,
        };
      }
      if (sm.engineName) {
        const key = `engine:${sm.engineName}`;
        const cachedIcon =
          typeof ZIA_NEWTAB_ENGINE_ICONS !== "undefined" && ZIA_NEWTAB_ENGINE_ICONS.has(sm.engineName)
            ? ZIA_NEWTAB_ENGINE_ICONS.get(sm.engineName)
            : null;
        if (!cachedIcon && typeof getEngineIconUrlCached === "function") {
          getEngineIconUrlCached(sm.engineName).then((resolved) => {
            if (resolved && activeSiteKey === key && activeSiteIconSrc !== resolved) {
              renderUrlbarSiteIcon(key, resolved, false);
            }
          });
        }
        return {
          key,
          name: sm.engineName,
          color: extractedSiteColors.get(key) || null,
          hasFixedColor: false,
          icon: cachedIcon,
        };
      }
      return null;
    };

    const isOpen = () =>
      urlbar.hasAttribute("breakout-extend") ||
      (urlbar.getAttribute("zen-floating-urlbar") === "true" && !urlbar.hasAttribute("zia-classic"));

    const looksLikeUrl = (raw) => {
      const text = raw.trim();
      if (!text || /\s/.test(text)) {
        return false;
      }
      if (/^https?:\/\//i.test(text) || /^localhost(:\d+)?(\/|$)/i.test(text)) {
        return true;
      }
      return /^([a-z0-9-]+\.)+[a-z]{2,}(:\d+)?(\/.*)?$/i.test(text);
    };

    const clearAttachedImage = () => {
      if (attachedImage?.objectUrl) {
        try {
          URL.revokeObjectURL(attachedImage.objectUrl);
        } catch {}
      }
      attachedImage = null;
      urlbar.removeAttribute("zia-urlbar-has-image");
      attachments.replaceChildren();
      attachments.hidden = true;
      updateActionState();
    };

    const showAttachmentError = (message) => {
      clearTimeout(errorTimer);
      attachments.replaceChildren();
      const err = document.createElementNS(XHTML_NS, "span");
      err.className = "zia-urlbar-attachment-error";
      err.textContent = message;
      attachments.append(err);
      attachments.hidden = false;
      fitPopoverBottom();
      errorTimer = setTimeout(() => {
        if (!attachedImage && attachments.contains(err)) {
          attachments.replaceChildren();
          attachments.hidden = true;
          fitPopoverBottom();
        }
      }, 3200);
    };

    const renderAttachedImage = () => {
      clearTimeout(errorTimer);
      attachments.replaceChildren();
      if (!attachedImage) {
        urlbar.removeAttribute("zia-urlbar-has-image");
        attachments.hidden = true;
        updateActionState();
        requestAnimationFrame(() => fitPopoverBottom());
        return;
      }
      const chip = document.createElementNS(XHTML_NS, "div");
      chip.className = "zia-urlbar-chip";

      const thumb = document.createElementNS(XHTML_NS, "img");
      thumb.className = "zia-urlbar-chip-thumb";
      thumb.src = attachedImage.objectUrl;
      thumb.alt = "";

      const name = document.createElementNS(XHTML_NS, "span");
      name.className = "zia-urlbar-chip-name";
      name.textContent = attachedImage.name || "image";

      const remove = document.createElementNS(XHTML_NS, "button");
      remove.type = "button";
      remove.className = "zia-urlbar-chip-remove";
      remove.textContent = "\u00d7";
      remove.setAttribute("aria-label", "Remove attached image");
      remove.addEventListener("mousedown", (event) => {
        event.preventDefault();
        event.stopPropagation();
      });
      remove.addEventListener("click", (event) => {
        event.preventDefault();
        event.stopPropagation();
        clearAttachedImage();
        input.focus();
        requestAnimationFrame(() => fitPopoverBottom());
      });

      chip.append(thumb, name, remove);
      attachments.append(chip);
      attachments.hidden = false;
      urlbar.setAttribute("zia-urlbar-has-image", "true");
      updateActionState();
      requestAnimationFrame(() => fitPopoverBottom());
    };

    const attachBytes = (bytes, mimeType, fileName) => {
      if (!mimeType || !mimeType.startsWith("image/")) {
        showAttachmentError("Choose an image file (PNG, JPG, WebP, GIF).");
        return false;
      }
      if (!bytes?.byteLength) {
        showAttachmentError("Could not read image.");
        return false;
      }
      if (bytes.byteLength > ZIA_NEWTAB_MAX_IMAGE_BYTES) {
        showAttachmentError("Image must be under 15 MB.");
        return false;
      }
      const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
      let rawBytes = "";
      const CHUNK = 0x8000;
      for (let i = 0; i < u8.length; i += CHUNK) {
        rawBytes += String.fromCharCode.apply(null, u8.subarray(i, i + CHUNK));
      }
      if (attachedImage?.objectUrl) {
        try {
          URL.revokeObjectURL(attachedImage.objectUrl);
        } catch {}
      }
      const objectUrl = URL.createObjectURL(new Blob([u8], { type: mimeType }));
      attachedImage = {
        name: fileName || "image.png",
        mimeType,
        rawBytes,
        objectUrl,
      };
      renderAttachedImage();
      return true;
    };

    const attachFileObject = async (file) => {
      if (!file) {
        return;
      }
      const mimeType = file.type || "";
      if (!mimeType.startsWith("image/")) {
        showAttachmentError("Choose an image file (PNG, JPG, WebP, GIF).");
        return;
      }
      if (file.size > ZIA_NEWTAB_MAX_IMAGE_BYTES) {
        showAttachmentError("Image must be under 15 MB.");
        return;
      }
      try {
        const buf = await file.arrayBuffer();
        attachBytes(new Uint8Array(buf), mimeType, file.name || "image.png");
      } catch (err) {
        noteError("urlbar: attach image", err);
        showAttachmentError("Could not read image.");
      }
    };

    const updateActionState = () => {
      const selectedRow = urlbar.querySelector(".urlbarView-row[selected]");
      const typed = (input.value || gURLBar.value || "").trim();
      const siteMode = resolveUrlbarSiteMode();
      const hasRow = !!selectedRow && !urlbar.hasAttribute("zia-urlbar-has-image");
      const canSubmit = !!attachedImage || !!siteMode || !!typed || hasRow;
      goBtn.disabled = !canSubmit;

      if (siteMode) {
        if (urlbar.getAttribute("zia-urlbar-site-mode") !== "true") {
          urlbar.setAttribute("zia-urlbar-site-mode", "true");
        }
        goBtn.classList.add("zia-site-mode");
        siteClearBtn.hidden = false;
        activeSiteKey = siteMode.key;
        applyGoSiteColor(siteMode.color);
        renderUrlbarSiteIcon(siteMode.key, siteMode.icon, siteMode.hasFixedColor);
      } else {
        if (urlbar.hasAttribute("zia-urlbar-site-mode")) {
          urlbar.removeAttribute("zia-urlbar-site-mode");
        }
        goBtn.classList.remove("zia-site-mode");
        goBtn.style.removeProperty("--zia-sm-color");
        goBtn.style.removeProperty("--zia-sm-ink");
        siteClearBtn.hidden = true;
        activeSiteKey = "";
        activeSiteIconSrc = "";
        siteIconWrap.replaceChildren();
        siteIconWrap.hidden = true;
      }

      let label = "Go";
      if (attachedImage) {
        label = "Lens";
      } else if (siteMode) {
        label = `Search ${siteMode.name}`.trim();
      } else if (hasRow) {
        const type = selectedRow.getAttribute("type") || "";
        if (type === "switchtab") {
          label = "Switch";
        } else if (type === "search") {
          label = "Search";
        } else {
          label = "Go";
        }
      } else if (typed && !looksLikeUrl(typed)) {
        label = "Search";
      }
      goLabel.textContent = label;
      goBtn.setAttribute("aria-label", label);
    };

    const submitAttachedImage = (newTab = false) => {
      if (!attachedImage) {
        return false;
      }
      const img = attachedImage;
      const query = urlbar.getAttribute("pageproxystate") === "valid" ? "" : (input.value || "").trim();
      const ok = submitGoogleLensUpload(
        gBrowser.selectedBrowser,
        img.rawBytes,
        img.mimeType,
        img.name,
        query,
        newTab
      );
      clearAttachedImage();
      try {
        gURLBar.handleRevert();
        gURLBar.blur();
      } catch {}
      return ok;
    };

    const keepUrlbarOpenWithValue = (priorValue) => {
      try {
        input.focus();
        gURLBar.focus();
        if (priorValue && gURLBar.value !== priorValue) {
          gURLBar.value = priorValue;
        }
        if (typeof gURLBar.startQuery === "function") {
          gURLBar.startQuery({ allowAutofill: false });
        }
      } catch (err) {
        noteError("urlbar: restore after picker", err);
      }
    };

    const openImagePicker = async () => {
      if (urlbarPickingImage) {
        return;
      }
      urlbarPickingImage = true;
      const priorValue = urlbar.getAttribute("pageproxystate") === "valid" ? "" : (input.value || "");
      try {
        const fp = Cc["@mozilla.org/filepicker;1"].createInstance(Ci.nsIFilePicker);
        fp.init(window.browsingContext, "Add image for Google Lens", Ci.nsIFilePicker.modeOpen);
        fp.appendFilters(Ci.nsIFilePicker.filterImages);
        const result = await new Promise((resolve) => fp.open(resolve));
        if (result === Ci.nsIFilePicker.returnOK && fp.file) {
          const path = fp.file.path;
          const name = fp.file.leafName || "image.png";
          const ext = (name.match(/\.([a-z0-9]+)$/i)?.[1] || "").toLowerCase();
          const mimeType = IMAGE_MIME_BY_EXT[ext] || "image/png";
          const bytes = await IOUtils.read(path);
          attachBytes(bytes, mimeType, name);
        }
      } catch (err) {
        noteError("urlbar: file picker", err);
        showAttachmentError("Could not open image.");
      } finally {
        keepUrlbarOpenWithValue(priorValue);
        setTimeout(() => {
          urlbarPickingImage = false;
        }, 120);
        updateActionState();
        requestAnimationFrame(() => fitPopoverBottom());
      }
    };

    const preventBlur = (event) => {
      event.preventDefault();
      event.stopPropagation();
    };
    addBtn.addEventListener("mousedown", preventBlur);
    siteClearBtn.addEventListener("mousedown", preventBlur);
    goBtn.addEventListener("mousedown", preventBlur);

    siteClearBtn.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      try {
        if (typeof gURLBar.setSearchMode === "function") {
          gURLBar.setSearchMode(null, gBrowser.selectedBrowser);
        } else {
          gURLBar.searchMode = null;
        }
        input.focus();
        gURLBar.focus();
      } catch (err) {
        noteError("urlbar: clear site mode", err);
      }
      scheduleState();
    });

    addBtn.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      openImagePicker();
    });

    const handleGo = (event, newTab = false) => {
      event.preventDefault();
      event.stopPropagation();
      if (attachedImage) {
        submitAttachedImage(newTab);
        return;
      }
      if (goBtn.disabled) {
        return;
      }
      try {
        const where = newTab ? "tab" : "current";
        gURLBar.handleCommand(event, where);
      } catch (err) {
        noteError("urlbar: go button", err);
      }
    };

    goBtn.addEventListener("click", (event) => {
      handleGo(event, event.ctrlKey || event.metaKey || event.button === 1);
    });
    goBtn.addEventListener("auxclick", (event) => {
      if (event.button === 1) {
        handleGo(event, true);
      }
    });

    const onKeyDown = (event) => {
      if (!attachedImage) {
        return;
      }
      if (event.key === "Enter") {
        event.preventDefault();
        event.stopPropagation();
        submitAttachedImage(event.ctrlKey || event.metaKey);
      } else if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        clearAttachedImage();
        requestAnimationFrame(() => fitPopoverBottom());
      }
    };
    urlbar.addEventListener("keydown", onKeyDown, true);

    const onPaste = (event) => {
      if (!isOpen()) {
        return;
      }
      const file = [...(event.clipboardData?.files || [])].find((f) => f.type?.startsWith("image/"));
      if (file) {
        event.preventDefault();
        event.stopPropagation();
        attachFileObject(file);
      }
    };
    input.addEventListener("paste", onPaste, true);

    let pendingState = 0;
    const scheduleState = () => {
      if (pendingState) {
        return;
      }
      pendingState = requestAnimationFrame(() => {
        pendingState = 0;
        if (!isOpen() && !urlbarPickingImage && attachedImage) {
          clearAttachedImage();
        }
        updateActionState();
      });
    };

    const urlbarObserver = new MutationObserver(scheduleState);
    urlbarObserver.observe(urlbar, {
      attributes: true,
      attributeFilter: ["breakout-extend", "zen-floating-urlbar", "zia-classic", "pageproxystate", "zia-urlbar-has-image", "searchmode"],
    });

    const results = document.getElementById("urlbar-results");
    let resultsObserver = null;
    if (results) {
      resultsObserver = new MutationObserver(scheduleState);
      resultsObserver.observe(results, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ["selected", "type"],
      });
    }

    input.addEventListener("input", scheduleState);
    urlbar.addEventListener("focus", scheduleState, true);
    urlbar.addEventListener("blur", scheduleState, true);

    window.addEventListener(
      "unload",
      () => {
        clearTimeout(errorTimer);
        cancelAnimationFrame(pendingState);
        urlbarObserver.disconnect();
        resultsObserver?.disconnect();
        urlbar.removeEventListener("keydown", onKeyDown, true);
        input.removeEventListener("paste", onPaste, true);
        if (attachedImage?.objectUrl) {
          try {
            URL.revokeObjectURL(attachedImage.objectUrl);
          } catch {}
        }
      },
      { once: true }
    );

    scheduleState();
  }
