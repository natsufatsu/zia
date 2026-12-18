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
    const goLabel = document.createElementNS(XHTML_NS, "span");
    goLabel.className = "zia-urlbar-send-label";
    goLabel.textContent = "Go";
    goWrap.append(goLabel, svgEl(12, 12, 2, ["M18 6v7a3 3 0 0 1-3 3H5", "m9 12-4 4 4 4"]));
    goBtn.append(arrowSvg, goWrap);

    bar.append(addBtn, goBtn);
    footer.append(attachments, bar);
    urlbar.append(footer);

    let attachedImage = null; // { name, mimeType, rawBytes, objectUrl }
    let errorTimer = 0;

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
      const hasRow = !!selectedRow && !urlbar.hasAttribute("zia-urlbar-has-image");
      const canSubmit = !!attachedImage || !!typed || hasRow;
      goBtn.disabled = !canSubmit;

      let label = "Go";
      if (attachedImage) {
        label = "Lens";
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
    goBtn.addEventListener("mousedown", preventBlur);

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
      attributeFilter: ["breakout-extend", "zen-floating-urlbar", "zia-classic", "pageproxystate", "zia-urlbar-has-image"],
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
