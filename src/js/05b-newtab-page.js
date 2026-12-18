  // ---------- Zia Dia-inspired New Tab page (newtab/index.html)
  // Zero startup disk I/O or tab-list work: shortcuts, favicons and queries
  // only run when a Zia new tab page is actually opened or interacted with.
  const ZIA_NEWTAB_URL = "chrome://sine/content/zia/newtab/index.html";
  const ZIA_NEWTAB_LENS_UPLOAD_URL = "https://lens.google.com/v3/upload";
  const ZIA_NEWTAB_MAX_IMAGE_BYTES = 15 * 1024 * 1024;
  const ZIA_NEWTAB_PREF = "zia.newtab.dia-page";
  const ZIA_NEWTAB_SHORTCUTS_FILE = PathUtils.join(PathUtils.profileDir, "zia-newtab-shortcuts.json");
  const ZIA_NEWTAB_MAX_SHORTCUTS = 8;
  const ZIA_NEWTAB_DOCS = new Set();
  const ZIA_NEWTAB_DOC_SPACE = new WeakMap();
  let shortcutsWriteQueue = Promise.resolve();
  let cachedSearchEngineName = "";
  async function refreshSearchEngineName() {
    try {
      const search =
        Services.search ||
        ChromeUtils.importESModule("moz-src:///toolkit/components/search/SearchService.sys.mjs").SearchService;
      await search.init();
      const engine = await search.getDefault();
      cachedSearchEngineName = engine?.name || "";
    } catch {
      cachedSearchEngineName = "";
    }
    return cachedSearchEngineName;
  }

  function newTabDiaPageEnabled() {
    return (
      Services.prefs.getBoolPref(ZIA_NEWTAB_PREF, true) &&
      !Services.prefs.getBoolPref(EXTENSION_NEW_TAB_PREF, false)
    );
  }

  function isZiaNewTab(uri) {
    const spec = typeof uri === "string" ? uri : uri?.spec;
    return !!spec && spec.split("#")[0].split("?")[0] === ZIA_NEWTAB_URL;
  }

  function normalizeHttpUrl(raw) {
    if (typeof raw !== "string") {
      return null;
    }
    const trimmed = raw.trim();
    if (!trimmed) {
      return null;
    }
    let parsed;
    try {
      parsed = Services.io.newURI(trimmed);
    } catch {
      return null;
    }
    return parsed.schemeIs("http") || parsed.schemeIs("https") ? parsed.spec : null;
  }

  function mixRgb(a, b, t) {
    return [0, 1, 2].map((i) => Math.round(a[i] + (b[i] - a[i]) * t));
  }

  function rgbHex(rgb) {
    return `#${rgb.map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, "0")).join("")}`;
  }

  function hexToRgb(hex) {
    const m = typeof hex === "string" ? hex.match(/^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i) : null;
    return m ? [parseInt(m[1], 16), parseInt(m[2], 16), parseInt(m[3], 16)] : null;
  }

  function extractGradientAccents(bgVal, lightScheme) {
    if (!bgVal || !/gradient\(/.test(bgVal) || typeof resolveColor !== "function" || typeof COLOR_TOKEN === "undefined") {
      return null;
    }
    const stops = (bgVal.match(COLOR_TOKEN) || [])
      .map((token) => resolveColor(token, lightScheme))
      .filter((c) => c && c[3] > 0);
    if (stops.length < 2) {
      return null;
    }
    return [stops[0].slice(0, 3), stops[stops.length - 1].slice(0, 3)];
  }

  function currentNewTabTheme() {
    const light = root.hasAttribute("zia-light");
    const rootStyle = getComputedStyle(root);
    const scheme = rootStyle.colorScheme || "";
    const lightScheme =
      scheme.includes("light") && !scheme.includes("dark")
        ? true
        : scheme.includes("dark") && !scheme.includes("light")
          ? false
          : light;

    let raw = null;
    let gradPair = null;
    if (root.getAttribute("zen-default-theme") !== "true") {
      const layer = document.getElementById("zen-browser-background");
      const bgVal = layer ? getComputedStyle(layer).getPropertyValue("--zen-main-browser-background") : "";
      const primaryVal = rootStyle.getPropertyValue("--zen-primary-color").trim();
      gradPair = bgVal ? extractGradientAccents(bgVal, lightScheme) : null;
      raw =
        (bgVal && typeof paintColor === "function" ? paintColor(bgVal, lightScheme) : null) ||
        (primaryVal && typeof resolveColor === "function" ? resolveColor(primaryVal, lightScheme) : null);
    }

    let colored = false;
    if (raw) {
      const [r, g, b] = raw;
      const max = Math.max(r, g, b);
      const min = Math.min(r, g, b);
      const sat = max === 0 ? 0 : (max - min) / max;
      colored = sat > 0.05 && max > 32;
    }

    let theme;
    if (light) {
      if (colored) {
        const tint = [raw[0], raw[1], raw[2]];
        const accent = mixRgb(tint, [32, 42, 64], 0.25);
        const accentA = gradPair ? mixRgb(gradPair[0], [32, 42, 64], 0.25) : accent;
        const accentB = gradPair ? mixRgb(gradPair[1], [32, 42, 64], 0.25) : accent;
        theme = {
          light: true,
          accent: rgbHex(accent),
          accentRgb: accent.join(", "),
          accentARgb: accentA.join(", "),
          accentBRgb: accentB.join(", "),
          bgBase: rgbHex(mixRgb([244, 245, 248], tint, 0.08)),
          spaceA: rgbHex(mixRgb([248, 249, 252], tint, 0.1)),
          spaceB: rgbHex(mixRgb([236, 239, 245], tint, 0.11)),
          cardBg: rgbHex(mixRgb([252, 253, 255], tint, 0.05)),
          cardBgFocus: "#ffffff",
          cardBorder: `rgba(${accent.join(", ")}, 0.18)`,
          cardBorderFocus: `rgba(${accent.join(", ")}, 0.3)`,
        };
      } else {
        theme = {
          light: true,
          accent: "#6e7b8f",
          accentRgb: "110, 123, 143",
          accentARgb: "110, 123, 143",
          accentBRgb: "110, 123, 143",
          bgBase: "#f3f4f6",
          spaceA: "#f7f8fa",
          spaceB: "#eaecf0",
          cardBg: "#fcfdfe",
          cardBgFocus: "#ffffff",
          cardBorder: "rgba(20, 24, 34, 0.12)",
          cardBorderFocus: "rgba(20, 24, 34, 0.24)",
        };
      }
    } else if (colored) {
      // Solid opaque composer with strong figure-ground separation over the
      // scrimmed backdrop: lift above dark spaces (Dia-style), or drop cleanly
      // below brighter spaces like Sol/School so it never reads like tinted glass.
      const tint = [raw[0], raw[1], raw[2]];
      const accent = mixRgb(tint, [220, 232, 246], 0.25);
      const accentA = gradPair ? mixRgb(gradPair[0], [220, 232, 246], 0.25) : accent;
      const accentB = gradPair ? mixRgb(gradPair[1], [220, 232, 246], 0.25) : accent;
      const bg = mixRgb([26, 28, 34], tint, 0.22);
      const toLinear = (v) => {
        const s = v / 255;
        return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
      };
      const scrimmed = tint.map((c) => Math.round(c * 0.62));
      const scrimmedLum = 0.2126 * toLinear(scrimmed[0]) + 0.7152 * toLinear(scrimmed[1]) + 0.0722 * toLinear(scrimmed[2]);
      let card;
      if (scrimmedLum < 0.045) {
        const mx = Math.max(tint[0], tint[1], tint[2], 1);
        const scale = 84 / mx;
        const scaled = tint.map((c) => Math.min(255, Math.round(c * scale)));
        card = mixRgb([44, 44, 46], scaled, 0.56);
      } else {
        card = mixRgb([24, 25, 27], tint, 0.1);
      }
      const cardFocus = mixRgb(card, [255, 255, 255], 0.04);
      const borderRgb = mixRgb(tint, [235, 244, 255], 0.45);
      theme = {
        light: false,
        accent: rgbHex(accent),
        accentRgb: accent.join(", "),
        accentARgb: accentA.join(", "),
        accentBRgb: accentB.join(", "),
        bgBase: rgbHex(bg),
        spaceA: rgbHex(mixRgb(bg, [44, 48, 56], 0.24)),
        spaceB: rgbHex(mixRgb(bg, [12, 14, 18], 0.22)),
        cardBg: rgbHex(card),
        cardBgFocus: rgbHex(cardFocus),
        cardBorder: `rgba(${borderRgb.join(", ")}, 0.11)`,
        cardBorderFocus: `rgba(${borderRgb.join(", ")}, 0.22)`,
      };
    } else {
      theme = {
        light: false,
        accent: "#9b93a0",
        accentRgb: "155, 147, 160",
        accentARgb: "155, 147, 160",
        accentBRgb: "155, 147, 160",
        bgBase: "#201d21",
        spaceA: "#252125",
        spaceB: "#1a171b",
        cardBg: "#38363a",
        cardBgFocus: "#3f3d42",
        cardBorder: "rgba(255, 255, 255, 0.11)",
        cardBorderFocus: "rgba(255, 255, 255, 0.22)",
      };
    }

    theme.searchEngineName = cachedSearchEngineName;
    return theme;
  }

  function syncNewTabBrowserTransparency(browser, uriOverride = null) {
    if (!browser) {
      return false;
    }
    const targetUri = uriOverride || browser.currentURI;
    const shouldBeTransparent = newTabDiaPageEnabled() && isZiaNewTab(targetUri);
    if (shouldBeTransparent) {
      if (!browser.hasAttribute("zia-transparent-newtab")) {
        browser.setAttribute("zia-transparent-newtab", "true");
      }
      if (browser.getAttribute("transparent") !== "true") {
        browser.setAttribute("transparent", "true");
      }
    } else if (browser.hasAttribute("zia-transparent-newtab")) {
      browser.removeAttribute("zia-transparent-newtab");
      browser.removeAttribute("transparent");
    }
    return shouldBeTransparent;
  }

  function applyNewTabToolbarColor(theme = null) {
    const wrapper = document.getElementById("zen-appcontent-wrapper");
    const browser = gBrowser?.selectedBrowser;
    const onNewTab = syncNewTabBrowserTransparency(browser);
    if (wrapper) {
      if (onNewTab) {
        wrapper.setAttribute("zia-on-newtab", "true");
      } else {
        wrapper.removeAttribute("zia-on-newtab");
      }
    }
    if (!onNewTab) {
      return false;
    }
    const resolved = theme || currentNewTabTheme();
    // Toolbar stays transparent over #zen-browser-background via CSS; feed a
    // matching dark/light tone (<= BLACKISH for dark mode) so toolbar ink stays
    // crisp white/dark instead of dimmed gray.
    applyColor(resolved.light ? [247, 248, 250] : [0, 0, 0]);
    return true;
  }

  let newTabPlacesPromise = null;
  function getNewTabPlaces() {
    newTabPlacesPromise ??= Promise.resolve().then(() => {
      const { PlacesUtils } = ChromeUtils.importESModule("resource://gre/modules/PlacesUtils.sys.mjs");
      return PlacesUtils;
    });
    return newTabPlacesPromise;
  }

  const newTabFaviconCache = new Map();
  async function newTabFaviconFor(url) {
    const safe = normalizeHttpUrl(url);
    if (!safe) {
      return null;
    }
    if (newTabFaviconCache.has(safe)) {
      return newTabFaviconCache.get(safe);
    }
    let icon = null;
    try {
      const PlacesUtils = await getNewTabPlaces();
      const uri = Services.io.newURI(safe);
      if (typeof PlacesUtils.favicons?.getFaviconForPage === "function") {
        const res = await PlacesUtils.favicons.getFaviconForPage(uri, 64);
        if (res?.dataURI?.spec) {
          icon = res.dataURI.spec;
        } else if (res?.rawData?.length && res?.mimeType) {
          let bin = "";
          for (let i = 0; i < res.rawData.length; i++) {
            bin += String.fromCharCode(res.rawData[i]);
          }
          icon = `data:${res.mimeType};base64,${btoa(bin)}`;
        }
      }
      if (!icon && typeof PlacesUtils.favicons?.getFaviconDataForPage === "function") {
        icon = await new Promise((resolve) => {
          PlacesUtils.favicons.getFaviconDataForPage(
            uri,
            (_uri, _len, data, mimeType) => {
              if (!data?.length || !mimeType) {
                resolve(null);
                return;
              }
              let bin = "";
              for (let i = 0; i < data.length; i++) {
                bin += String.fromCharCode(data[i]);
              }
              resolve(`data:${mimeType};base64,${btoa(bin)}`);
            },
            64
          );
        });
      }
    } catch (err) {
      noteError("newtab: favicon", err);
    }
    if (newTabFaviconCache.size > 120) {
      newTabFaviconCache.clear();
    }
    newTabFaviconCache.set(safe, icon);
    return icon;
  }

  function cleanTitleForHost(title, url) {
    let host = "";
    try {
      host = new URL(url).host.replace(/^www\./, "");
    } catch {
      return title || url;
    }
    const text = (title || "").trim().replace(/^\(\d+\+?\)\s*/, "");
    if (!text) {
      return host;
    }
    // Strip trailing boilerplate separators if very long
    const short = text.split(/\s+[|\u2013\u2014\u00b7-]\s+/)[0].trim();
    return (short && short.length >= 2 && short.length <= 22 ? short : text.slice(0, 22)).trim() || host;
  }

  async function seedTopSiteShortcuts() {
    const out = [];
    const seenHosts = new Set();
    try {
      const PlacesUtils = await getNewTabPlaces();
      const db = await PlacesUtils.promiseDBConnection();
      const rows = await db.execute(
        `SELECT url, title, frecency
         FROM moz_places
         WHERE hidden = 0
           AND visit_count > 0
           AND (substr(url, 1, 8) = 'https://' OR substr(url, 1, 7) = 'http://')
           AND instr(url, 'localhost') = 0
           AND instr(url, '127.0.0.1') = 0
         ORDER BY frecency DESC
         LIMIT 60`
      );
      for (const row of rows) {
        const url = normalizeHttpUrl(row.getResultByName("url"));
        if (!url) {
          continue;
        }
        let origin;
        let host;
        try {
          const parsed = new URL(url);
          origin = `${parsed.origin}/`;
          host = parsed.host.replace(/^www\./, "").toLowerCase();
        } catch {
          continue;
        }
        if (seenHosts.has(host)) {
          continue;
        }
        seenHosts.add(host);
        out.push({
          title: cleanTitleForHost(row.getResultByName("title"), url),
          url: origin,
        });
        if (out.length >= 6) {
          break;
        }
      }
    } catch (err) {
      noteError("newtab: seed top sites", err);
    }
    return out;
  }

  async function decorateShortcuts(list) {
    return Promise.all(
      list.slice(0, ZIA_NEWTAB_MAX_SHORTCUTS).map(async (entry) => ({
        title: String(entry.title || "").slice(0, 60),
        url: entry.url,
        icon: await newTabFaviconFor(entry.url),
      }))
    );
  }

  function newTabSpaceId(doc) {
    try {
      const browser = doc?.defaultView?.browsingContext?.embedderElement;
      const tab = browser ? gBrowser?.getTabForBrowser?.(browser) : null;
      const tabWs = tab?.getAttribute?.("zen-workspace-id");
      if (tabWs) {
        return tabWs;
      }
    } catch {}
    return (
      window.gZenWorkspaces?.activeWorkspace ||
      Services.prefs.getStringPref("zen.workspaces.active", "") ||
      "default"
    );
  }

  function cleanShortcutList(list) {
    return (Array.isArray(list) ? list : [])
      .map((item) => ({ title: String(item?.title || "").trim().slice(0, 60), url: normalizeHttpUrl(item?.url) }))
      .filter((item) => item.url)
      .slice(0, ZIA_NEWTAB_MAX_SHORTCUTS)
      .map((item) => ({
        title: item.title || (() => {
          try {
            return new URL(item.url).host.replace(/^www\./, "");
          } catch {
            return item.url;
          }
        })(),
        url: item.url,
      }));
  }

  async function readShortcutsStore() {
    try {
      if (await IOUtils.exists(ZIA_NEWTAB_SHORTCUTS_FILE)) {
        const parsed = await IOUtils.readJSON(ZIA_NEWTAB_SHORTCUTS_FILE);
        if (Array.isArray(parsed)) {
          return { version: 2, spaces: {}, legacy: cleanShortcutList(parsed), isFresh: false };
        }
        if (parsed && typeof parsed === "object" && parsed.spaces && typeof parsed.spaces === "object" && !Array.isArray(parsed.spaces)) {
          const spaces = {};
          for (const [key, val] of Object.entries(parsed.spaces)) {
            if (Array.isArray(val)) {
              spaces[key] = cleanShortcutList(val);
            }
          }
          return { version: 2, spaces, legacy: null, isFresh: false };
        }
      }
    } catch (err) {
      noteError("newtab: read shortcuts", err);
    }
    return { version: 2, spaces: {}, legacy: null, isFresh: true };
  }

  function queueShortcutsOp(fn) {
    const next = shortcutsWriteQueue.then(fn, fn);
    shortcutsWriteQueue = next.catch(() => {});
    return next;
  }

  function pushShortcutsToNewTab(doc, shortcuts) {
    try {
      doc.dispatchEvent(new doc.defaultView.CustomEvent("ZiaNewTab:Shortcuts", { detail: JSON.stringify({ shortcuts }) }));
    } catch {
      ZIA_NEWTAB_DOCS.delete(doc);
    }
  }

  function broadcastShortcutsForSpace(spaceId, shortcuts, excludeDoc = null) {
    for (const other of [...ZIA_NEWTAB_DOCS]) {
      if (other === excludeDoc) {
        continue;
      }
      if (!other.defaultView || other.defaultView.closed) {
        ZIA_NEWTAB_DOCS.delete(other);
        continue;
      }
      if (newTabSpaceId(other) === spaceId) {
        ZIA_NEWTAB_DOC_SPACE.set(other, spaceId);
        pushShortcutsToNewTab(other, shortcuts);
      }
    }
  }

  async function loadNewTabShortcuts(spaceId = "default") {
    return queueShortcutsOp(async () => {
      const store = await readShortcutsStore();
      if (Object.prototype.hasOwnProperty.call(store.spaces, spaceId)) {
        return decorateShortcuts(store.spaces[spaceId]);
      }
      if (store.legacy) {
        store.spaces[spaceId] = store.legacy;
        try {
          await IOUtils.writeJSON(ZIA_NEWTAB_SHORTCUTS_FILE, { version: 2, spaces: store.spaces });
        } catch (err) {
          noteError("newtab: migrate shortcuts", err);
        }
        return decorateShortcuts(store.legacy);
      }
      if (store.isFresh) {
        const seeded = cleanShortcutList(await seedTopSiteShortcuts());
        if (seeded.length) {
          store.spaces[spaceId] = seeded;
          try {
            await IOUtils.writeJSON(ZIA_NEWTAB_SHORTCUTS_FILE, { version: 2, spaces: store.spaces });
          } catch (err) {
            noteError("newtab: seed shortcuts", err);
          }
        }
        return decorateShortcuts(seeded);
      }
      // Existing store for other spaces: keep uncustomized spaces cleanly empty instead of copying another space's sites
      return [];
    });
  }

  async function saveNewTabShortcuts(spaceId, list, excludeDoc = null) {
    const clean = cleanShortcutList(list);
    const decorated = await queueShortcutsOp(async () => {
      const store = await readShortcutsStore();
      if (store.legacy && !Object.keys(store.spaces).length) {
        const activeId = window.gZenWorkspaces?.activeWorkspace || spaceId;
        if (activeId !== spaceId) {
          store.spaces[activeId] = store.legacy;
        }
      }
      store.spaces[spaceId] = clean;
      try {
        await IOUtils.writeJSON(ZIA_NEWTAB_SHORTCUTS_FILE, { version: 2, spaces: store.spaces });
      } catch (err) {
        noteError("newtab: save shortcuts", err);
      }
      return decorateShortcuts(clean);
    });
    broadcastShortcutsForSpace(spaceId, decorated, excludeDoc);
    return decorated;
  }

  async function resetNewTabShortcuts(spaceId, excludeDoc = null) {
    const seeded = cleanShortcutList(await seedTopSiteShortcuts());
    const decorated = await queueShortcutsOp(async () => {
      const store = await readShortcutsStore();
      store.spaces[spaceId] = seeded;
      try {
        await IOUtils.writeJSON(ZIA_NEWTAB_SHORTCUTS_FILE, { version: 2, spaces: store.spaces });
      } catch (err) {
        noteError("newtab: reset shortcuts", err);
      }
      return decorateShortcuts(seeded);
    });
    broadcastShortcutsForSpace(spaceId, decorated, excludeDoc);
    return decorated;
  }

  async function queryOpenTabs(q, limit = 10) {
    const needle = q.toLowerCase();
    const out = [];
    for (const win of Services.wm.getEnumerator("navigator:browser")) {
      for (const tab of win.gBrowser?.tabs || []) {
        if (tab.closing || tab.hasAttribute("zen-empty-tab")) {
          continue;
        }
        const browser = tab.linkedBrowser;
        const spec = browser?.currentURI?.spec || "";
        if (!spec || spec === "about:blank" || spec === "about:newtab" || isZiaNewTab(spec)) {
          continue;
        }
        const title = (tab.label || browser?.contentTitle || "").trim();
        if (needle && !title.toLowerCase().includes(needle) && !spec.toLowerCase().includes(needle)) {
          continue;
        }
        out.push({
          kind: "tab",
          title: title || spec,
          subtitle: spec.replace(/^https?:\/\/(www\.)?/i, ""),
          url: spec,
          browserId: browser?.browserId ?? null,
          icon: tab.getAttribute("image") || null,
        });
        if (out.length >= limit) {
          return out;
        }
      }
    }
    return out;
  }

  async function queryBookmarks(q, limit = 10) {
    const out = [];
    try {
      const PlacesUtils = await getNewTabPlaces();
      const db = await PlacesUtils.promiseDBConnection();
      const needle = `%${q.toLowerCase().replace(/[\\%_]/g, "\\$&")}%`;
      const rows = await db.execute(
        q
          ? `SELECT h.url, COALESCE(NULLIF(b.title, ''), h.title) AS title
             FROM moz_bookmarks b
             JOIN moz_places h ON h.id = b.fk
             WHERE b.type = 1
               AND (substr(h.url, 1, 8) = 'https://' OR substr(h.url, 1, 7) = 'http://')
               AND (LOWER(COALESCE(b.title, '')) LIKE :q ESCAPE '\\' OR LOWER(COALESCE(h.title, '')) LIKE :q ESCAPE '\\' OR LOWER(h.url) LIKE :q ESCAPE '\\')
             ORDER BY h.frecency DESC
             LIMIT :lim`
          : `SELECT h.url, COALESCE(NULLIF(b.title, ''), h.title) AS title
             FROM moz_bookmarks b
             JOIN moz_places h ON h.id = b.fk
             WHERE b.type = 1
               AND (substr(h.url, 1, 8) = 'https://' OR substr(h.url, 1, 7) = 'http://')
             ORDER BY b.lastModified DESC, h.frecency DESC
             LIMIT :lim`,
        q ? { q: needle, lim: limit } : { lim: limit }
      );
      for (const row of rows) {
        const url = normalizeHttpUrl(row.getResultByName("url"));
        if (!url) {
          continue;
        }
        out.push({
          kind: "bookmark",
          title: row.getResultByName("title") || url,
          subtitle: url.replace(/^https?:\/\/(www\.)?/i, ""),
          url,
          icon: null,
        });
      }
      await Promise.all(
        out.map(async (item) => {
          item.icon = await newTabFaviconFor(item.url);
        })
      );
    } catch (err) {
      noteError("newtab: query bookmarks", err);
    }
    return out;
  }

  async function queryHistory(q, limit = 10) {
    const out = [];
    try {
      const PlacesUtils = await getNewTabPlaces();
      const db = await PlacesUtils.promiseDBConnection();
      const needle = `%${q.toLowerCase().replace(/[\\%_]/g, "\\$&")}%`;
      const rows = await db.execute(
        q
          ? `SELECT url, title
             FROM moz_places
             WHERE hidden = 0
               AND visit_count > 0
               AND (substr(url, 1, 8) = 'https://' OR substr(url, 1, 7) = 'http://')
               AND (LOWER(COALESCE(title, '')) LIKE :q ESCAPE '\\' OR LOWER(url) LIKE :q ESCAPE '\\')
             ORDER BY frecency DESC, last_visit_date DESC
             LIMIT :lim`
          : `SELECT url, title
             FROM moz_places
             WHERE hidden = 0
               AND visit_count > 0
               AND (substr(url, 1, 8) = 'https://' OR substr(url, 1, 7) = 'http://')
             ORDER BY last_visit_date DESC
             LIMIT :lim`,
        q ? { q: needle, lim: limit } : { lim: limit }
      );
      for (const row of rows) {
        const url = normalizeHttpUrl(row.getResultByName("url"));
        if (!url) {
          continue;
        }
        out.push({
          kind: "history",
          title: row.getResultByName("title") || url,
          subtitle: url.replace(/^https?:\/\/(www\.)?/i, ""),
          url,
          icon: null,
        });
      }
      await Promise.all(
        out.map(async (item) => {
          item.icon = await newTabFaviconFor(item.url);
        })
      );
    } catch (err) {
      noteError("newtab: query history", err);
    }
    return out;
  }

  function navigateFromNewTab(doc, url, newTab = false) {
    const safe = normalizeHttpUrl(url);
    if (!safe) {
      return;
    }
    const triggeringPrincipal = Services.scriptSecurityManager.createNullPrincipal({});
    if (newTab) {
      gBrowser.selectedTab = gBrowser.addTrustedTab(safe, {
        triggeringPrincipal,
        relatedToCurrent: true,
      });
      return;
    }
    const browser = doc.defaultView?.browsingContext?.embedderElement || gBrowser.selectedBrowser;
    browser?.loadURI(Services.io.newURI(safe), { triggeringPrincipal });
  }

  async function searchFromNewTab(doc, query, newTab = false) {
    const text = typeof query === "string" ? query.trim() : "";
    if (!text) {
      return;
    }
    try {
      const search =
        Services.search ||
        ChromeUtils.importESModule("moz-src:///toolkit/components/search/SearchService.sys.mjs").SearchService;
      await search.init();
      const engine = await search.getDefault();
      const url = engine?.getSubmission(text)?.uri?.spec;
      if (url) {
        navigateFromNewTab(doc, url, newTab);
      }
    } catch (err) {
      noteError("newtab: search", err);
    }
  }

  function submitGoogleLensUpload(browser, rawBytes, mimeType, fileName = "image.png", query = "", newTab = false) {
    if (!rawBytes?.length || rawBytes.length > ZIA_NEWTAB_MAX_IMAGE_BYTES || !/^image\/[a-z0-9.+-]+$/i.test(mimeType || "")) {
      return false;
    }
    const safeName = String(fileName || "image.png")
      .replace(/[^\w.\- ]+/g, "_")
      .slice(0, 80) || "image.png";
    const boundary = `----ZiaLens${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
    const parts = [
      `--${boundary}\r\n`,
      `Content-Disposition: form-data; name="encoded_image"; filename="${safeName}"\r\n`,
      `Content-Type: ${mimeType}\r\n\r\n`,
      rawBytes,
      `\r\n`,
    ];
    const cleanQuery = typeof query === "string" ? query.trim() : "";
    if (cleanQuery) {
      const utf8Bytes = new TextEncoder().encode(cleanQuery);
      let utf8 = "";
      for (let i = 0; i < utf8Bytes.length; i++) {
        utf8 += String.fromCharCode(utf8Bytes[i]);
      }
      parts.push(
        `--${boundary}\r\n`,
        `Content-Disposition: form-data; name="q"\r\n\r\n`,
        utf8,
        `\r\n`
      );
    }
    parts.push(`--${boundary}--\r\n`);
    const body = parts.join("");

    try {
      const dataStream = Cc["@mozilla.org/io/string-input-stream;1"].createInstance(Ci.nsIStringInputStream);
      dataStream.setByteStringData(body);
      const mimeStream = Cc["@mozilla.org/network/mime-input-stream;1"].createInstance(Ci.nsIMIMEInputStream);
      mimeStream.addHeader("Content-Type", `multipart/form-data; boundary=${boundary}`);
      mimeStream.setData(dataStream);

      const uri = Services.io.newURI(ZIA_NEWTAB_LENS_UPLOAD_URL);
      const triggeringPrincipal = Services.scriptSecurityManager.createNullPrincipal({});
      if (newTab) {
        gBrowser.selectedTab = gBrowser.addTrustedTab(ZIA_NEWTAB_LENS_UPLOAD_URL, {
          triggeringPrincipal,
          postData: mimeStream,
          relatedToCurrent: true,
        });
      } else {
        (browser || gBrowser.selectedBrowser)?.loadURI(uri, { triggeringPrincipal, postData: mimeStream });
      }
      return true;
    } catch (err) {
      noteError("newtab: image search", err);
      return false;
    }
  }

  function imageSearchFromNewTab(doc, payload, newTab = false) {
    const base64 = typeof payload?.base64 === "string" ? payload.base64 : "";
    const mimeRaw = typeof payload?.mimeType === "string" ? payload.mimeType : "";
    if (!base64 || !/^image\/[a-z0-9.+-]+$/i.test(mimeRaw)) {
      return false;
    }
    let rawBytes;
    try {
      rawBytes = atob(base64);
    } catch {
      return false;
    }
    const browser = doc?.defaultView?.browsingContext?.embedderElement || gBrowser.selectedBrowser;
    return submitGoogleLensUpload(browser, rawBytes, mimeRaw, payload.name, payload.query, newTab);
  }

  function switchToTabFromNewTab(browserId) {
    for (const win of Services.wm.getEnumerator("navigator:browser")) {
      for (const tab of win.gBrowser?.tabs || []) {
        if (tab.linkedBrowser?.browserId === browserId) {
          win.gBrowser.selectedTab = tab;
          win.focus();
          return true;
        }
      }
    }
    return false;
  }

  function respondToNewTab(doc, id, data) {
    try {
      doc.dispatchEvent(new doc.defaultView.CustomEvent("ZiaNewTab:Response", { detail: JSON.stringify({ id, data }) }));
    } catch (err) {
      noteError("newtab: respond", err);
    }
  }

  function pushThemeToNewTab(doc, theme = currentNewTabTheme()) {
    try {
      doc.dispatchEvent(new doc.defaultView.CustomEvent("ZiaNewTab:Theme", { detail: JSON.stringify(theme) }));
    } catch {
      ZIA_NEWTAB_DOCS.delete(doc);
    }
  }

  function broadcastNewTabTheme() {
    if (!ZIA_NEWTAB_DOCS.size) {
      applyNewTabToolbarColor();
      return;
    }
    const theme = currentNewTabTheme();
    for (const doc of [...ZIA_NEWTAB_DOCS]) {
      if (!doc.defaultView || doc.defaultView.closed) {
        ZIA_NEWTAB_DOCS.delete(doc);
        continue;
      }
      pushThemeToNewTab(doc, theme);
      const spaceId = newTabSpaceId(doc);
      if (ZIA_NEWTAB_DOC_SPACE.has(doc) && ZIA_NEWTAB_DOC_SPACE.get(doc) !== spaceId) {
        ZIA_NEWTAB_DOC_SPACE.set(doc, spaceId);
        loadNewTabShortcuts(spaceId).then((shortcuts) => {
          if (ZIA_NEWTAB_DOCS.has(doc) && ZIA_NEWTAB_DOC_SPACE.get(doc) === spaceId) {
            pushShortcutsToNewTab(doc, shortcuts);
          }
        });
      }
    }
    applyNewTabToolbarColor(theme);
  }

  function attachZiaNewTabDoc(doc) {
    if (!doc || ZIA_NEWTAB_DOCS.has(doc)) {
      return;
    }
    ZIA_NEWTAB_DOCS.add(doc);
    syncNewTabBrowserTransparency(doc.defaultView?.browsingContext?.embedderElement);
    applyNewTabToolbarColor();

    const onRequest = async (event) => {
      let msg;
      try {
        msg = JSON.parse(event.detail);
      } catch {
        return;
      }
      const { id, type, payload = {} } = msg || {};
      if (!id || !type) {
        return;
      }
      if (type === "getState") {
        const spaceId = newTabSpaceId(doc);
        ZIA_NEWTAB_DOC_SPACE.set(doc, spaceId);
        const [shortcuts, engineName] = await Promise.all([
          loadNewTabShortcuts(spaceId),
          cachedSearchEngineName ? cachedSearchEngineName : refreshSearchEngineName(),
        ]);
        const theme = currentNewTabTheme();
        theme.searchEngineName = engineName;
        respondToNewTab(doc, id, { theme, shortcuts });
      } else if (type === "saveShortcuts") {
        const spaceId = newTabSpaceId(doc);
        ZIA_NEWTAB_DOC_SPACE.set(doc, spaceId);
        const shortcuts = await saveNewTabShortcuts(spaceId, payload.shortcuts, doc);
        respondToNewTab(doc, id, { shortcuts });
      } else if (type === "resetShortcuts") {
        const spaceId = newTabSpaceId(doc);
        ZIA_NEWTAB_DOC_SPACE.set(doc, spaceId);
        const shortcuts = await resetNewTabShortcuts(spaceId, doc);
        respondToNewTab(doc, id, { shortcuts });
      } else if (type === "query") {
        const q = typeof payload.q === "string" ? payload.q.trim() : "";
        const scope = payload.scope || "all";
        let items = [];
        if (scope === "tabs") {
          items = await queryOpenTabs(q, 12);
        } else if (scope === "bookmarks") {
          items = await queryBookmarks(q, 12);
        } else if (scope === "history") {
          items = await queryHistory(q, 12);
        } else if (q) {
          const [tabs, bookmarks, history] = await Promise.all([
            queryOpenTabs(q, 3),
            queryBookmarks(q, 3),
            queryHistory(q, 4),
          ]);
          const seen = new Set();
          for (const entry of [...tabs, ...bookmarks, ...history]) {
            const key = entry.url || entry.title;
            if (!seen.has(key)) {
              seen.add(key);
              items.push(entry);
            }
          }
          items = items.slice(0, 8);
        }
        respondToNewTab(doc, id, { items });
      } else if (type === "navigate") {
        navigateFromNewTab(doc, payload.url, !!payload.newTab);
        respondToNewTab(doc, id, { ok: true });
      } else if (type === "search") {
        await searchFromNewTab(doc, payload.query, !!payload.newTab);
        respondToNewTab(doc, id, { ok: true });
      } else if (type === "imageSearch") {
        respondToNewTab(doc, id, { ok: imageSearchFromNewTab(doc, payload, !!payload.newTab) });
      } else if (type === "switchToTab") {
        respondToNewTab(doc, id, { ok: switchToTabFromNewTab(payload.browserId) });
      }
    };

    const detach = () => {
      ZIA_NEWTAB_DOCS.delete(doc);
      doc.removeEventListener("ZiaNewTab:Request", onRequest);
    };
    doc.addEventListener("ZiaNewTab:Request", onRequest);
    doc.defaultView?.addEventListener("pagehide", detach, { once: true });
    pushThemeToNewTab(doc);
  }

  function focusZiaNewTabInput(browser) {
    const doc = browser?.contentDocument;
    if (doc && isZiaNewTab(doc.documentURI)) {
      try {
        doc.dispatchEvent(new doc.defaultView.CustomEvent("ZiaNewTab:Focus"));
      } catch {
        // ignore
      }
    }
  }

  function watchZiaNewTabPage() {
    // Register with Firefox's initial pages so the address bar natively stays
    // blank on Zia's new tab page (including switching back to it).
    let addedInitialPage = false;
    try {
      const initial = window.gInitialPages;
      if (initial instanceof Set && !initial.has(ZIA_NEWTAB_URL)) {
        initial.add(ZIA_NEWTAB_URL);
        addedInitialPage = true;
      } else if (Array.isArray(initial) && !initial.includes(ZIA_NEWTAB_URL)) {
        initial.push(ZIA_NEWTAB_URL);
        addedInitialPage = true;
      }
    } catch (err) {
      noteError("newtab: gInitialPages", err);
    }

    const onDocument = (doc) => {
      if (
        !doc ||
        !isZiaNewTab(doc.documentURI) ||
        doc.defaultView?.browsingContext?.topChromeWindow !== window
      ) {
        return;
      }
      attachZiaNewTabDoc(doc);
    };
    Services.obs.addObserver(onDocument, "document-element-inserted");

    let themeFrame = 0;
    const scheduleTheme = () => {
      if (!ZIA_NEWTAB_DOCS.size || themeFrame) {
        return;
      }
      themeFrame = requestAnimationFrame(() => {
        themeFrame = 0;
        broadcastNewTabTheme();
      });
    };
    const rootObserver = new MutationObserver(scheduleTheme);
    rootObserver.observe(root, {
      attributes: true,
      attributeFilter: ["zia-light", "zen-default-theme", "zen-should-be-dark-mode", "zia-urlbar-position", "style"],
    });
    const bgLayer = document.getElementById("zen-browser-background");
    let bgObserver = null;
    if (bgLayer) {
      bgObserver = new MutationObserver(scheduleTheme);
      bgObserver.observe(bgLayer, { attributes: true, attributeFilter: ["style"] });
    }
    const wsTabObserver = new MutationObserver((mutations) => {
      if (!ZIA_NEWTAB_DOCS.size) {
        return;
      }
      for (const m of mutations) {
        const doc = m.target?.linkedBrowser?.contentDocument;
        if (!doc || !ZIA_NEWTAB_DOCS.has(doc)) {
          continue;
        }
        const spaceId = newTabSpaceId(doc);
        if (ZIA_NEWTAB_DOC_SPACE.get(doc) !== spaceId) {
          ZIA_NEWTAB_DOC_SPACE.set(doc, spaceId);
          loadNewTabShortcuts(spaceId).then((shortcuts) => {
            if (ZIA_NEWTAB_DOCS.has(doc) && ZIA_NEWTAB_DOC_SPACE.get(doc) === spaceId) {
              pushShortcutsToNewTab(doc, shortcuts);
            }
          });
        }
      }
    });
    wsTabObserver.observe(gBrowser.tabContainer, {
      subtree: true,
      attributes: true,
      attributeFilter: ["zen-workspace-id"],
    });
    window.addEventListener("ZenWorkspacesUIUpdate", scheduleTheme);
    watchPrefs("zen.workspaces.active", scheduleTheme);
    watchPrefs(ZIA_NEWTAB_PREF, () => {
      scheduleTheme();
      applyNewTabPage();
    });
    const onSearchEngineModified = () => {
      refreshSearchEngineName().then(() => scheduleTheme());
    };
    Services.obs.addObserver(onSearchEngineModified, "browser-search-engine-modified");

    const transparencyListener = {
      onLocationChange(browser, _webProgress, _request, location, flags) {
        if (flags & Ci.nsIWebProgressListener.LOCATION_CHANGE_SAME_DOCUMENT) {
          return;
        }
        syncNewTabBrowserTransparency(browser, location);
        if (browser === gBrowser?.selectedBrowser) {
          applyNewTabToolbarColor();
        }
      },
    };
    gBrowser.addTabsProgressListener(transparencyListener);

    // Attach to any Zia new tab already loaded in this window
    for (const tab of gBrowser.tabs || []) {
      const browser = tab.linkedBrowser;
      syncNewTabBrowserTransparency(browser);
      const doc = browser?.contentDocument;
      if (doc && isZiaNewTab(doc.documentURI)) {
        attachZiaNewTabDoc(doc);
      }
    }
    applyNewTabToolbarColor();

    window.addEventListener(
      "unload",
      () => {
        Services.obs.removeObserver(onDocument, "document-element-inserted");
        Services.obs.removeObserver(onSearchEngineModified, "browser-search-engine-modified");
        window.removeEventListener("ZenWorkspacesUIUpdate", scheduleTheme);
        gBrowser.removeTabsProgressListener(transparencyListener);
        wsTabObserver.disconnect();
        rootObserver.disconnect();
        bgObserver?.disconnect();
        for (const tab of gBrowser.tabs || []) {
          const browser = tab.linkedBrowser;
          if (browser?.hasAttribute("zia-transparent-newtab")) {
            browser.removeAttribute("zia-transparent-newtab");
            browser.removeAttribute("transparent");
          }
        }
        if (addedInitialPage) {
          try {
            const initial = window.gInitialPages;
            if (initial instanceof Set) {
              initial.delete(ZIA_NEWTAB_URL);
            } else if (Array.isArray(initial)) {
              const idx = initial.indexOf(ZIA_NEWTAB_URL);
              if (idx >= 0) {
                initial.splice(idx, 1);
              }
            }
          } catch {
            // ignore
          }
        }
        ZIA_NEWTAB_DOCS.clear();
      },
      { once: true }
    );
  }
