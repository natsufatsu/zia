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
    let cachedUrlbarAskMods = undefined;
    const extractedSiteColors = new Map();

    const ZIA_ASK_ICON_URI =
      "data:image/svg+xml," +
      encodeURIComponent(
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="#1b181c" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z"/></svg>'
      );

    const getUrlbarAskMods = () => {
      if (cachedUrlbarAskMods !== undefined) {
        return cachedUrlbarAskMods;
      }
      try {
        const { UrlbarResult } = ChromeUtils.importESModule("chrome://browser/content/urlbar/UrlbarResult.mjs");
        const { UrlbarShared } = ChromeUtils.importESModule("chrome://browser/content/urlbar/UrlbarShared.mjs");
        cachedUrlbarAskMods = UrlbarResult && UrlbarShared ? { UrlbarResult, UrlbarShared } : null;
      } catch {
        cachedUrlbarAskMods = null;
      }
      return cachedUrlbarAskMods;
    };

    const getRowResult = (row) => {
      if (!row) {
        return null;
      }
      try {
        return row.result || gURLBar?.view?.getResultFromElement?.(row) || null;
      } catch {
        return null;
      }
    };

    const markUrlbarAskRows = () => {
      const container = document.getElementById("urlbar-results");
      if (!container) {
        return;
      }
      for (const row of container.children) {
        const res = getRowResult(row);
        const isAsk = !!res?._ziaAsk;
        row.toggleAttribute("zia-ask", isAsk);
        if (isAsk) {
          const urlEl = row.querySelector(".urlbarView-url");
          if (urlEl && urlEl.textContent !== "Ask") {
            urlEl.textContent = "Ask";
          }
        }
      }
    };

    const injectUrlbarAskResult = (queryContext) => {
      if (!Array.isArray(queryContext?.results) || !queryContext.results.length) {
        return;
      }
      // Strip any previously spliced Ask row before re-evaluating Row 0
      for (let i = queryContext.results.length - 1; i >= 0; i--) {
        if (queryContext.results[i]?._ziaAsk) {
          queryContext.results.splice(i, 1);
        }
      }
      if (attachedImage || queryContext.searchMode || urlbar.hasAttribute("zia-classic")) {
        return;
      }
      const mods = getUrlbarAskMods();
      if (!mods) {
        return;
      }
      const RT = mods.UrlbarShared.RESULT_TYPE;
      const RS = mods.UrlbarShared.RESULT_SOURCE;
      const r0 = queryContext.results[0];
      if (!r0 || !r0.heuristic || r0.type !== RT.SEARCH || r0.autofill || r0.payload?.keyword) {
        return;
      }
      const askQuery = (r0.payload?.query || queryContext.searchString || "").trim();
      if (!askQuery) {
        return;
      }
      let askRes =
        queryContext._ziaAskCache?.query === askQuery ? queryContext._ziaAskCache.result : null;
      if (!askRes) {
        askRes = new mods.UrlbarResult({
          type: RT.URL,
          source: RS.SEARCH,
          payload: {
            url: `https://www.google.com/search?udm=50&q=${encodeURIComponent(askQuery)}`,
            title: askQuery,
            icon: ZIA_ASK_ICON_URI,
          },
        });
        askRes._ziaAsk = true;
        queryContext._ziaAskCache = { query: askQuery, result: askRes };
      }
      queryContext.results.splice(1, 0, askRes);
      if (typeof queryContext.maxResults === "number" && queryContext.results.length > queryContext.maxResults) {
        queryContext.results.length = queryContext.maxResults;
      }
    };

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

    const URLBAR_MONO_SITE_GLYPHS = {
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

    const lookupUrlbarMonoGlyph = (siteId, name) => {
      const idKey = (siteId || "").toLowerCase().trim();
      if (idKey && URLBAR_MONO_SITE_GLYPHS[idKey]) {
        return URLBAR_MONO_SITE_GLYPHS[idKey];
      }
      const n = (name || "").toLowerCase().trim();
      if (!n) {
        return null;
      }
      if (URLBAR_MONO_SITE_GLYPHS[n]) {
        return URLBAR_MONO_SITE_GLYPHS[n];
      }
      if (n.includes("youtube")) return URLBAR_MONO_SITE_GLYPHS.youtube;
      if (n.includes("spotify")) return URLBAR_MONO_SITE_GLYPHS.spotify;
      if (n.includes("reddit")) return URLBAR_MONO_SITE_GLYPHS.reddit;
      if (n.includes("github")) return URLBAR_MONO_SITE_GLYPHS.github;
      if (n.includes("twitch")) return URLBAR_MONO_SITE_GLYPHS.twitch;
      if (n === "x" || n.includes("twitter")) return URLBAR_MONO_SITE_GLYPHS.twitter;
      if (n.includes("wikipedia")) return URLBAR_MONO_SITE_GLYPHS.wikipedia;
      if (n.includes("hacker news")) return URLBAR_MONO_SITE_GLYPHS["hacker-news"];
      if (n === "google" || n.startsWith("google ")) return URLBAR_MONO_SITE_GLYPHS.google;
      return null;
    };

    const createUrlbarMonoGlyphSvg = (glyph) => {
      const svg = document.createElementNS(SVG_NS, "svg");
      svg.setAttribute("class", "zia-urlbar-site-glyph");
      svg.setAttribute("viewBox", "0 0 24 24");
      svg.setAttribute("aria-hidden", "true");
      const path = document.createElementNS(SVG_NS, "path");
      path.setAttribute("fill", "currentColor");
      if (glyph.rule && glyph.rule !== "nonzero") {
        path.setAttribute("fill-rule", glyph.rule);
      }
      path.setAttribute("d", glyph.d);
      svg.append(path);
      return svg;
    };

    const getUrlbarSiteBtnStyle = () => {
      try {
        return Services.prefs.getStringPref(ZIA_NEWTAB_SITE_BTN_STYLE_PREF, "solid") === "minimal"
          ? "minimal"
          : "solid";
      } catch {
        return "solid";
      }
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
      const textOnLight = contrast(0.855, lum) >= 5.2 ? colorStr : tuneForBg(0.855, 5.2, 0.88, false);
      if (lum >= 0.52) {
        return { bg: colorStr, ink: "#14151a", textOnLight };
      }
      if (1.05 / (lum + 0.05) >= 7.2) {
        return { bg: colorStr, ink: "#ffffff", textOnLight };
      }
      return { bg: tuneForBg(1.0, 7.2, 0.78, false), ink: "#ffffff", textOnLight };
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
        goBtn.style.setProperty("--zia-sm-text-light", resolved.textOnLight);
      } else if (colorStr) {
        goBtn.style.setProperty("--zia-sm-color", colorStr);
        goBtn.style.removeProperty("--zia-sm-ink");
        goBtn.style.removeProperty("--zia-sm-text-light");
      } else {
        goBtn.style.removeProperty("--zia-sm-color");
        goBtn.style.setProperty("--zia-sm-ink", "var(--zia-urlbar-action-ink)");
        goBtn.style.removeProperty("--zia-sm-text-light");
      }
    };

    const renderUrlbarSiteIcon = (key, iconSrc, hasFixedColor, monoGlyph, style) => {
      const renderSig = `${style}:${monoGlyph ? "mono" : "img"}:${iconSrc || ""}`;
      if (activeSiteIconSrc === renderSig && siteIconWrap.firstChild) {
        siteIconWrap.hidden = false;
        return;
      }
      siteIconWrap.replaceChildren();
      siteIconWrap.classList.remove("zia-is-badge");
      goBtn.classList.remove("zia-has-badge");

      if (style === "solid" && monoGlyph) {
        activeSiteIconSrc = renderSig;
        siteIconWrap.append(createUrlbarMonoGlyphSvg(monoGlyph));
        siteIconWrap.hidden = false;
        return;
      }
      if (!iconSrc) {
        activeSiteIconSrc = "";
        siteIconWrap.hidden = true;
        return;
      }
      activeSiteIconSrc = renderSig;
      if (style === "solid") {
        siteIconWrap.classList.add("zia-is-badge");
        goBtn.classList.add("zia-has-badge");
      }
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
            siteIconWrap.classList.remove("zia-is-badge");
            goBtn.classList.remove("zia-has-badge");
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
        const monoGlyph = lookupUrlbarMonoGlyph(sm.zenSiteSearch, name);
        const icon = site && typeof getZenSiteIconSync === "function" ? getZenSiteIconSync(site, null) : null;
        if (site && typeof warmZenSiteIcon === "function") {
          warmZenSiteIcon(site, null).then((resolved) => {
            if (resolved && activeSiteKey === key) {
              renderUrlbarSiteIcon(key, resolved, !!(site.color || monoGlyph?.color), monoGlyph, getUrlbarSiteBtnStyle());
            }
          });
        }
        return {
          key,
          siteId: sm.zenSiteSearch,
          name,
          monoGlyph,
          color: site?.color || monoGlyph?.color || extractedSiteColors.get(key) || null,
          hasFixedColor: !!(site?.color || monoGlyph?.color),
          icon,
        };
      }
      if (sm.engineName) {
        const key = `engine:${sm.engineName}`;
        const monoGlyph = lookupUrlbarMonoGlyph(null, sm.engineName);
        const cachedIcon =
          typeof ZIA_NEWTAB_ENGINE_ICONS !== "undefined" && ZIA_NEWTAB_ENGINE_ICONS.has(sm.engineName)
            ? ZIA_NEWTAB_ENGINE_ICONS.get(sm.engineName)
            : null;
        if (!cachedIcon && typeof getEngineIconUrlCached === "function") {
          getEngineIconUrlCached(sm.engineName).then((resolved) => {
            if (resolved && activeSiteKey === key) {
              renderUrlbarSiteIcon(key, resolved, !!monoGlyph?.color, monoGlyph, getUrlbarSiteBtnStyle());
            }
          });
        }
        return {
          key,
          siteId: null,
          name: sm.engineName,
          monoGlyph,
          color: monoGlyph?.color || extractedSiteColors.get(key) || null,
          hasFixedColor: !!monoGlyph?.color,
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

      const siteBtnStyle = getUrlbarSiteBtnStyle();
      if (urlbar.getAttribute("zia-site-btn-style") !== siteBtnStyle) {
        urlbar.setAttribute("zia-site-btn-style", siteBtnStyle);
      }

      if (siteMode) {
        if (urlbar.getAttribute("zia-urlbar-site-mode") !== "true") {
          urlbar.setAttribute("zia-urlbar-site-mode", "true");
        }
        goBtn.classList.add("zia-site-mode");
        siteClearBtn.hidden = false;
        activeSiteKey = siteMode.key;
        applyGoSiteColor(siteMode.color);
        renderUrlbarSiteIcon(siteMode.key, siteMode.icon, siteMode.hasFixedColor, siteMode.monoGlyph, siteBtnStyle);
      } else {
        if (urlbar.hasAttribute("zia-urlbar-site-mode")) {
          urlbar.removeAttribute("zia-urlbar-site-mode");
        }
        goBtn.classList.remove("zia-site-mode", "zia-has-badge");
        goBtn.style.removeProperty("--zia-sm-color");
        goBtn.style.removeProperty("--zia-sm-ink");
        goBtn.style.removeProperty("--zia-sm-text-light");
        siteClearBtn.hidden = true;
        activeSiteKey = "";
        activeSiteIconSrc = "";
        siteIconWrap.classList.remove("zia-is-badge");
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
        const isAskRow =
          selectedRow.hasAttribute("zia-ask") || !!getRowResult(selectedRow)?._ziaAsk;
        if (isAskRow) {
          label = "Ask";
        } else if (type === "switchtab") {
          label = "Switch";
        } else if (type === "search") {
          label = "Search";
        } else {
          label = "Go";
        }
      } else if (typed && !looksLikeUrl(typed)) {
        label = "Search";
      }
      if (siteMode && !attachedImage && siteMode.name) {
        goLabel.replaceChildren();
        goLabel.append(document.createTextNode("Search "));
        const nameSpan = document.createElementNS(XHTML_NS, "span");
        nameSpan.className = "zia-urlbar-site-name";
        nameSpan.textContent = siteMode.name;
        goLabel.append(nameSpan);
      } else {
        goLabel.textContent = label;
      }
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

    const origOnQueryResults = gURLBar?.view?.onQueryResults;
    if (typeof origOnQueryResults === "function" && !gURLBar.view._ziaAskWrapped) {
      gURLBar.view._ziaAskWrapped = true;
      gURLBar.view.onQueryResults = function ziaAskOnQueryResults(queryContext) {
        try {
          injectUrlbarAskResult(queryContext);
        } catch (err) {
          noteError("urlbar: ask inject", err);
        }
        const rv = origOnQueryResults.call(this, queryContext);
        try {
          markUrlbarAskRows();
        } catch {}
        return rv;
      };
    }

    const origSetValueFromResult = gURLBar?.setValueFromResult;
    if (typeof origSetValueFromResult === "function" && !gURLBar._ziaAskSetValueWrapped) {
      gURLBar._ziaAskSetValueWrapped = true;
      gURLBar.setValueFromResult = function ziaAskSetValueFromResult(options) {
        if (options?.result?._ziaAsk) {
          try {
            this.setPageProxyState("invalid", true);
            this.setValue(options.result.payload.title || "");
            this.setResultForCurrentValue(options.result);
            return false;
          } catch {}
        }
        return origSetValueFromResult.call(this, options);
      };
    }

    input.addEventListener("input", scheduleState);
    urlbar.addEventListener("focus", scheduleState, true);
    urlbar.addEventListener("blur", scheduleState, true);
    watchPrefs(ZIA_NEWTAB_SITE_BTN_STYLE_PREF, () => {
      activeSiteIconSrc = "";
      scheduleState();
    });

    window.addEventListener(
      "unload",
      () => {
        clearTimeout(errorTimer);
        cancelAnimationFrame(pendingState);
        urlbarObserver.disconnect();
        resultsObserver?.disconnect();
        if (gURLBar?.view?._ziaAskWrapped && typeof origOnQueryResults === "function") {
          gURLBar.view.onQueryResults = origOnQueryResults;
          delete gURLBar.view._ziaAskWrapped;
        }
        if (gURLBar?._ziaAskSetValueWrapped && typeof origSetValueFromResult === "function") {
          gURLBar.setValueFromResult = origSetValueFromResult;
          delete gURLBar._ziaAskSetValueWrapped;
        }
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
