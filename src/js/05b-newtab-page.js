  // ---------- Zia Dia-inspired New Tab page (newtab/index.html)
  // Zero startup disk I/O or tab-list work: shortcuts, favicons and queries
  // only run when a Zia new tab page is actually opened or interacted with.
  const ZIA_NEWTAB_URL = "chrome://sine/content/zia/newtab/index.html";
  const ZIA_NEWTAB_ICON_URL = "chrome://sine/content/zia/icons/newtab-dia.svg";
  const ZIA_NEWTAB_LENS_UPLOAD_URL = "https://lens.google.com/v3/upload";
  const ZIA_NEWTAB_MAX_IMAGE_BYTES = 15 * 1024 * 1024;
  const ZIA_NEWTAB_PREF = "zia.newtab.dia-page";
  const ZIA_NEWTAB_SHORTCUTS_FILE = PathUtils.join(PathUtils.profileDir, "zia-newtab-shortcuts.json");
  const ZIA_NEWTAB_MAX_SHORTCUTS = 8;
  const ZIA_NEWTAB_DOCS = new Set();
  const ZIA_NEWTAB_DOC_SPACE = new WeakMap();
  const ZIA_NEWTAB_AUTOFOCUSED = new WeakSet();
  const ZIA_NEWTAB_SHORTCUTS_CACHE = new Map();
  let shortcutsWriteQueue = Promise.resolve();
  let cachedSearchEngineName = "";
  let cachedDefaultSearchEngine = null;
  let cachedSearchService = null;
  let cachedSearchSuggestionControllerCtor = null;
  let cachedFormHistory = null;
  let cachedFormHistoryField = "searchbar-history";
  const ZIA_NEWTAB_SUGGEST_CTRLS = new WeakMap();
  const ZIA_NEWTAB_URLBAR_SESSIONS = new WeakMap();
  const ZIA_NEWTAB_ENGINE_ICONS = new Map();
  const ZIA_NEWTAB_SITE_ICONS = new Map();
  const ZIA_NEWTAB_SITE_ICON_PENDING = new Map();
  let cachedNativeUrlbarPromise = null;

  async function getNativeUrlbarModules() {
    if (!cachedNativeUrlbarPromise) {
      cachedNativeUrlbarPromise = (async () => {
        try {
          const { UrlbarParentController } = ChromeUtils.importESModule(
            "moz-src:///browser/components/urlbar/UrlbarParentController.sys.mjs"
          );
          const [{ UrlbarShared }, { UrlbarQueryContext }] = await Promise.all([
            import("chrome://browser/content/urlbar/UrlbarShared.mjs"),
            import("chrome://browser/content/urlbar/UrlbarQueryContext.mjs"),
          ]);
          if (!UrlbarParentController || !UrlbarShared || !UrlbarQueryContext) {
            return null;
          }
          let ZenSiteSearch = null;
          try {
            ZenSiteSearch =
              ChromeUtils.importESModule("resource:///modules/ZenSiteSearch.sys.mjs")?.ZenSiteSearch || null;
          } catch {
            // Optional Zen site search module
          }
          return { UrlbarParentController, UrlbarShared, UrlbarQueryContext, ZenSiteSearch };
        } catch (err) {
          noteError("newtab: native urlbar modules", err);
          return null;
        }
      })();
    }
    return cachedNativeUrlbarPromise;
  }

  async function getEngineIconUrlCached(engineName) {
    if (!engineName) {
      return null;
    }
    if (ZIA_NEWTAB_ENGINE_ICONS.has(engineName)) {
      return ZIA_NEWTAB_ENGINE_ICONS.get(engineName);
    }
    let icon = null;
    try {
      const search = await getNewTabSearchService();
      const engine =
        (typeof search.getEngineByName === "function" ? search.getEngineByName(engineName) : null) ||
        (await search.getVisibleEngines()).find((e) => e.name === engineName) ||
        null;
      if (engine?.getIconURL) {
        icon = (await engine.getIconURL()) || null;
      }
    } catch {
      icon = null;
    }
    ZIA_NEWTAB_ENGINE_ICONS.set(engineName, icon);
    return icon;
  }

  function cleanNativeIcon(rawIcon) {
    if (typeof rawIcon !== "string" || !rawIcon) {
      return null;
    }
    if (rawIcon === "chrome://global/skin/icons/search-glass.svg") {
      return null;
    }
    return rawIcon;
  }

  function switchToTabByUrl(url, userContextId = null) {
    if (!url) {
      return false;
    }
    const wantCtx = typeof userContextId === "number" && Number.isFinite(userContextId) ? userContextId : null;
    const matchInWin = (win, strictCtx) => {
      for (const tab of win.gBrowser?.tabs || []) {
        if (tab.closing || !tab.isConnected) {
          continue;
        }
        const browser = tab.linkedBrowser;
        const spec = browser?.currentURI?.spec;
        if (spec !== url) {
          continue;
        }
        if (strictCtx && wantCtx !== null) {
          const ctx = Number(tab.getAttribute("usercontextid")) || 0;
          if (ctx !== wantCtx) {
            continue;
          }
        }
        win.gBrowser.selectedTab = tab;
        win.focus();
        return true;
      }
      return false;
    };
    if (matchInWin(window, true) || matchInWin(window, false)) {
      return true;
    }
    for (const win of Services.wm.getEnumerator("navigator:browser")) {
      if (win === window) {
        continue;
      }
      if (matchInWin(win, true) || matchInWin(win, false)) {
        return true;
      }
    }
    return false;
  }

  function pushNativeQueryUpdate(doc, detail) {
    try {
      doc.dispatchEvent(new doc.defaultView.CustomEvent("ZiaNewTab:QueryUpdate", { detail: JSON.stringify(detail) }));
    } catch {
      destroyNewTabUrlbarSession(doc);
      ZIA_NEWTAB_DOCS.delete(doc);
    }
  }

  function destroyNewTabUrlbarSession(doc) {
    const session = ZIA_NEWTAB_URLBAR_SESSIONS.get(doc);
    if (!session) {
      return;
    }
    ZIA_NEWTAB_URLBAR_SESSIONS.delete(doc);
    session.activeSeq = -1;
    session.liveMap.clear();
    try {
      session.ctrl?.cancelQuery?.();
      session.ctrl?.destroy?.();
    } catch {
      // ignore teardown errors
    }
  }

  function siteSearchOrigin(site) {
    if (site?.searchUrl) {
      try {
        return new URL(site.searchUrl).origin + "/";
      } catch {
        // fall through
      }
    }
    return site?.domains?.[0] ? `https://${site.domains[0]}/` : null;
  }

  function siteSearchCandidateHosts(site) {
    const hosts = [];
    const add = (raw) => {
      const h = typeof raw === "string" ? raw.trim().toLowerCase() : "";
      if (h && !hosts.includes(h)) {
        hosts.push(h);
      }
    };
    if (site?.searchUrl) {
      try {
        add(new URL(site.searchUrl).host);
      } catch {
        // ignore invalid searchUrl
      }
    }
    for (const d of site?.domains || []) {
      const clean = String(d || "").trim().toLowerCase().replace(/^https?:\/\//i, "").replace(/\/.*$/, "");
      if (!clean) {
        continue;
      }
      add(clean);
      if (!clean.startsWith("www.")) {
        add(`www.${clean}`);
      }
    }
    return hosts;
  }

  function siteMatchesUrl(site, url) {
    if (!site || !url) {
      return false;
    }
    try {
      const host = new URL(url).host.toLowerCase();
      const bare = host.replace(/^www\./, "");
      if (site.searchUrl && new URL(site.searchUrl).host.toLowerCase() === host) {
        return true;
      }
      return (site.domains || []).some((d) => {
        const clean = String(d || "").toLowerCase().replace(/^www\./, "");
        return clean === host || clean === bare;
      });
    } catch {
      return false;
    }
  }

  function getZenSiteIconSync(site, autofill) {
    if (!site) {
      return null;
    }
    if (ZIA_NEWTAB_SITE_ICONS.has(site.id)) {
      const cached = ZIA_NEWTAB_SITE_ICONS.get(site.id);
      if (cached) {
        return cached;
      }
    }
    if (autofill?.icon && siteMatchesUrl(site, autofill.url)) {
      return autofill.icon;
    }
    const origin = siteSearchOrigin(site);
    return origin ? `page-icon:${origin}` : null;
  }

  function pushSearchModeIconUpdate(doc, searchModeKey, searchModeIcon) {
    if (!doc || !searchModeKey || !searchModeIcon || !ZIA_NEWTAB_DOCS.has(doc)) {
      return;
    }
    pushNativeQueryUpdate(doc, { searchModeKey, searchModeIcon });
  }

  function warmZenSiteIcon(site, doc) {
    if (!site?.id) {
      return Promise.resolve(null);
    }
    if (ZIA_NEWTAB_SITE_ICONS.has(site.id)) {
      const cached = ZIA_NEWTAB_SITE_ICONS.get(site.id);
      if (cached && doc) {
        pushSearchModeIconUpdate(doc, `zenSite:${site.id}`, cached);
      }
      return Promise.resolve(cached);
    }
    let pending = ZIA_NEWTAB_SITE_ICON_PENDING.get(site.id);
    if (!pending) {
      pending = (async () => {
        const hosts = siteSearchCandidateHosts(site);
        let icon = null;
        for (const host of hosts) {
          icon = await newTabFaviconFor(`https://${host}/`);
          if (icon) {
            break;
          }
        }
        if (!icon && hosts.length) {
          try {
            const db = await getNewTabQueryDB();
            for (const host of hosts) {
              const rows = await db.executeCached(
                `SELECT p.url
                 FROM moz_origins o
                 JOIN moz_places p ON p.origin_id = o.id
                 WHERE o.host = :host AND o.prefix = 'https://'
                 ORDER BY p.frecency DESC
                 LIMIT 6`,
                { host }
              );
              for (const row of rows) {
                const candidateUrl = row.getResultByName("url");
                if (!candidateUrl) {
                  continue;
                }
                icon = await newTabFaviconFor(candidateUrl);
                if (icon) {
                  break;
                }
              }
              if (icon) {
                break;
              }
            }
          } catch {
            // ignore subpage favicon fallback errors
          }
        }
        ZIA_NEWTAB_SITE_ICONS.set(site.id, icon || null);
        ZIA_NEWTAB_SITE_ICON_PENDING.delete(site.id);
        return icon || null;
      })();
      ZIA_NEWTAB_SITE_ICON_PENDING.set(site.id, pending);
    }
    if (doc) {
      pending.then((icon) => {
        if (icon) {
          pushSearchModeIconUpdate(doc, `zenSite:${site.id}`, icon);
        }
      }).catch(() => {});
    }
    return pending;
  }

  function resolveNativeSiteSearchHint(mods, typed, autofill, nativeResults) {
    const rawTyped = typeof typed === "string" ? typed.trim() : "";
    if (!rawTyped) {
      return null;
    }
    const zss = mods.ZenSiteSearch;
    if (zss?.match) {
      try {
        // First check if the typed text itself is an exact keyword match (e.g. "yt", "@ddg", "github")
        const kwMatch = zss.match(rawTyped, "");
        if (kwMatch?.id && kwMatch?.searchUrl) {
          return {
            mode: "zenSite",
            siteId: kwMatch.id,
            name: kwMatch.name,
            label: `Search ${kwMatch.name}`,
            color: kwMatch.color || null,
            icon: getZenSiteIconSync(kwMatch, autofill),
            triggerType: "keyword",
            _site: kwMatch,
          };
        }
        if (kwMatch?.engineName) {
          return {
            mode: "engine",
            engineName: kwMatch.engineName,
            name: kwMatch.engineName,
            label: `Search ${kwMatch.engineName}`,
            color: null,
            icon: ZIA_NEWTAB_ENGINE_ICONS.get(kwMatch.engineName) || null,
            triggerType: "keyword",
          };
        }
        // Next check domain match against the autofilled URL or typed domain (e.g. "you" -> "youtube.com/")
        const domainCandidate = autofill?.value || rawTyped;
        const domMatch = zss.match("", domainCandidate);
        if (domMatch?.id && domMatch?.searchUrl) {
          return {
            mode: "zenSite",
            siteId: domMatch.id,
            name: domMatch.name,
            label: `Search ${domMatch.name}`,
            color: domMatch.color || null,
            icon: getZenSiteIconSync(domMatch, autofill),
            triggerType: "domain",
            _site: domMatch,
          };
        }
        if (domMatch?.engineName) {
          return {
            mode: "engine",
            engineName: domMatch.engineName,
            name: domMatch.engineName,
            label: `Search ${domMatch.engineName}`,
            color: null,
            icon: ZIA_NEWTAB_ENGINE_ICONS.get(domMatch.engineName) || null,
            triggerType: "domain",
          };
        }
      } catch {
        // ignore ZenSiteSearch errors
      }
    }
    // Fallback to Firefox's native UrlbarProviderTabToSearch result if present
    for (const r of nativeResults || []) {
      if (r?.providerName === "UrlbarProviderTabToSearch" && r.payload?.engine) {
        return {
          mode: "engine",
          engineName: r.payload.engine,
          name: r.payload.engine,
          label: `Search ${r.payload.engine}`,
          color: null,
          icon: cleanNativeIcon(r.payload.icon) || ZIA_NEWTAB_ENGINE_ICONS.get(r.payload.engine) || null,
          triggerType: "domain",
        };
      }
    }
    return null;
  }

  function serializeNativeResults(mods, doc, session, queryContext, typed, searchMode) {
    const RT = mods.UrlbarShared.RESULT_TYPE;
    const RS = mods.UrlbarShared.RESULT_SOURCE;
    const results = Array.isArray(queryContext?.results) ? queryContext.results : [];
    const liveMap = new Map();
    let autofill = null;
    const items = [];
    let idx = 0;

    // Detect heuristic autofill first so siteSearchHint can match against it
    for (const r of results) {
      if (r?.heuristic && r?.autofill?.value) {
        autofill = {
          value: String(r.autofill.value),
          selectionStart: Number(r.autofill.selectionStart) || typed.length,
          selectionEnd: Number(r.autofill.selectionEnd) || String(r.autofill.value).length,
          type: r.autofill.type || "origin",
          url: r.payload?.url || null,
          title: r.payload?.title || "",
          icon: cleanNativeIcon(r.payload?.icon),
        };
        break;
      }
    }

    const rawHint = !searchMode
      ? resolveNativeSiteSearchHint(mods, typed, autofill, results)
      : null;
    let siteSearchHint = null;
    if (rawHint) {
      const { _site, ...cleanHint } = rawHint;
      siteSearchHint = cleanHint;
      if (rawHint.mode === "zenSite" && _site && !ZIA_NEWTAB_SITE_ICONS.has(_site.id)) {
        warmZenSiteIcon(_site, doc).catch(() => {});
      } else if (rawHint.mode === "engine" && rawHint.engineName && !rawHint.icon) {
        getEngineIconUrlCached(rawHint.engineName).then((icon) => {
          if (icon) {
            pushSearchModeIconUpdate(doc, `engine:${rawHint.engineName}`, icon);
          }
        }).catch(() => {});
      }
    }

    const SKIP_PROVIDERS = new Set([
      "UrlbarProviderSearchTips",
      "UrlbarProviderInterventions",
      "UrlbarProviderAddonsShortcutMoved",
      "UrlbarProviderTabToSearch",
    ]);

    for (const r of results) {
      if (!r || r.type === RT.TIP || SKIP_PROVIDERS.has(r.providerName)) {
        continue;
      }
      const p = r.payload || {};
      const nativeId = `r${idx++}`;
      let item = null;

      if (r.type === RT.TAB_SWITCH) {
        if (!p.url) {
          continue;
        }
        item = {
          nativeId,
          kind: "tab",
          heuristic: !!r.heuristic,
          title: p.title || p.displayUrl || p.url,
          subtitle: p.displayUrl || p.url.replace(/^https?:\/\/(www\.)?/i, ""),
          url: p.url,
          userContextId: typeof p.userContextId === "number" ? p.userContextId : null,
          icon: cleanNativeIcon(p.icon) || newTabFaviconCache.get(p.url) || `page-icon:${p.url}`,
        };
      } else if (r.type === RT.DYNAMIC) {
        if (p.dynamicType === "calculator" && p.value != null) {
          item = {
            nativeId,
            kind: "calculator",
            heuristic: !!r.heuristic,
            title: `= ${p.value}`,
            subtitle: p.input || typed,
            copyValue: String(p.value),
          };
        } else if (p.dynamicType === "unitConversion" && p.output != null) {
          item = {
            nativeId,
            kind: "calculator",
            heuristic: !!r.heuristic,
            title: `= ${p.output}`,
            subtitle: p.input || typed,
            copyValue: String(p.output),
          };
        } else if (r.source === RS.ZEN_ACTIONS) {
          item = {
            nativeId,
            kind: "action",
            heuristic: !!r.heuristic,
            title: p.title || p.label || p.zenAction || "Zen Action",
            subtitle: "Action",
            icon: cleanNativeIcon(p.icon),
          };
        } else if (r.source === RS.WORKSPACES) {
          item = {
            nativeId,
            kind: "space",
            heuristic: !!r.heuristic,
            title: p.title || p.workspaceName || "Workspace",
            subtitle: "Switch Space",
            icon: cleanNativeIcon(p.icon),
          };
        } else if (p.url) {
          item = {
            nativeId,
            kind: "url",
            heuristic: !!r.heuristic,
            title: p.title || p.displayUrl || p.url,
            subtitle: p.displayUrl || p.url.replace(/^https?:\/\/(www\.)?/i, ""),
            url: p.url,
            icon: cleanNativeIcon(p.icon) || `page-icon:${p.url}`,
          };
        }
      } else if (r.type === RT.SEARCH) {
        const engineName = p.engine || cachedSearchEngineName || "";
        const isRecent = r.providerName === "UrlbarProviderRecentSearches";
        const queryText = typeof p.suggestion === "string" && p.suggestion ? p.suggestion : (p.query || "");
        if (!queryText && !r.heuristic) {
          continue;
        }
        item = {
          nativeId,
          kind: isRecent ? "recent-search" : "search",
          heuristic: !!r.heuristic,
          title: queryText || (engineName ? `Search with ${engineName}` : typed),
          subtitle: isRecent
            ? `Recent \u00b7 ${engineName || "Search"}`
            : r.heuristic
              ? engineName
                ? `Search with ${engineName}`
                : "Search"
              : engineName,
          query: queryText,
          engineName,
          icon: p.icon && p.icon !== "chrome://global/skin/icons/search-glass.svg" && engineName !== cachedSearchEngineName
            ? p.icon
            : null,
        };
      } else if (r.type === RT.URL || r.type === RT.KEYWORD || r.type === RT.REMOTE_TAB) {
        if (!p.url) {
          continue;
        }
        const isClipboard = r.providerName === "UrlbarProviderClipboard";
        const kind = isClipboard
          ? "clipboard"
          : r.source === RS.BOOKMARKS
            ? "bookmark"
            : r.source === RS.ZEN_SITE_SEARCH
              ? "site-search"
              : r.source === RS.HISTORY
                ? "history"
                : "url";
        const cleanDisp = p.displayUrl || p.url.replace(/^https?:\/\/(www\.)?/i, "").replace(/\/$/, "");
        item = {
          nativeId,
          kind,
          heuristic: !!r.heuristic,
          isAutofill: !!(r.heuristic && r.autofill?.value),
          title: p.title || cleanDisp,
          subtitle: isClipboard ? "From clipboard" : cleanDisp,
          url: p.url,
          icon: cleanNativeIcon(p.icon) || newTabFaviconCache.get(p.url) || `page-icon:${p.url}`,
        };
        if (item.isAutofill && autofill) {
          autofill.nativeId = nativeId;
        }
      } else if (r.type === RT.RESTRICT && p.keyword) {
        // Restrict keyword token (e.g. "* Bookmarks", "^ History") — skip unless explicitly helpful
        continue;
      }

      if (item) {
        liveMap.set(nativeId, { result: r, queryContext });
        items.push(item);
        if (items.length >= 6) {
          break;
        }
      }
    }

    const firstNative = items[0]?.nativeId ? liveMap.get(items[0].nativeId)?.result : null;
    if (
      !searchMode &&
      !autofill &&
      typed.trim() &&
      items.length > 0 &&
      items[0].heuristic === true &&
      items[0].kind === "search" &&
      firstNative?.type === RT.SEARCH &&
      !firstNative?.autofill &&
      !firstNative?.payload?.keyword
    ) {
      const askQuery = (items[0].query || typed).trim();
      if (askQuery) {
        items.splice(1, 0, {
          kind: "ask",
          title: askQuery,
          subtitle: "Ask",
          query: askQuery,
          url: `https://www.google.com/search?udm=50&q=${encodeURIComponent(askQuery)}`,
          icon: null,
        });
        if (items.length > 6) {
          items.length = 6;
        }
      }
    }

    session.liveMap = liveMap;
    return { items, autofill, siteSearchHint };
  }

  async function ensureNewTabUrlbarSession(doc) {
    let session = ZIA_NEWTAB_URLBAR_SESSIONS.get(doc);
    if (session) {
      return session;
    }
    const mods = await getNativeUrlbarModules();
    if (!mods) {
      return null;
    }
    const browser = doc.defaultView?.browsingContext?.embedderElement;
    const isPrivate = cachedPrivateWindow;
    const stubInput = {
      window,
      browserWindow: window,
      document,
      sapName: "urlbar",
      isPrivate,
      searchMode: null,
      focused: false,
      setResultForCurrentValue() {},
    };
    const ctrl = new mods.UrlbarParentController({
      browserWindow: window,
      sapName: "urlbar",
      input: stubInput,
    });
    session = {
      mods,
      ctrl,
      stubInput,
      browser,
      activeSeq: 0,
      typed: "",
      searchMode: null,
      liveMap: new Map(),
    };
    ctrl.setChild({
      notify(name, ...args) {
        if (!ZIA_NEWTAB_DOCS.has(doc) || ZIA_NEWTAB_URLBAR_SESSIONS.get(doc) !== session) {
          return;
        }
        const N = mods.UrlbarShared.NOTIFICATIONS;
        if (name === N.QUERY_RESULTS && args[0]) {
          const qc = args[0];
          if (qc._ziaSeq !== session.activeSeq) {
            return;
          }
          const serialized = serializeNativeResults(mods, doc, session, qc, session.typed, session.searchMode);
          pushNativeQueryUpdate(doc, {
            seq: session.activeSeq,
            done: false,
            ...serialized,
          });
        } else if (name === N.QUERY_FINISHED && args[0]) {
          const qc = args[0];
          if (qc._ziaSeq !== session.activeSeq) {
            return;
          }
          const serialized = serializeNativeResults(mods, doc, session, qc, session.typed, session.searchMode);
          pushNativeQueryUpdate(doc, {
            seq: session.activeSeq,
            done: true,
            ...serialized,
          });
        }
      },
    });
    ZIA_NEWTAB_URLBAR_SESSIONS.set(doc, session);
    return session;
  }

  async function startNativeUrlbarQuery(doc, payload) {
    const session = await ensureNewTabUrlbarSession(doc);
    if (!session) {
      return { fallback: true };
    }
    const seq = Number(payload?.seq) || 0;
    const q = typeof payload?.q === "string" ? payload.q : "";
    const allowAutofill = !!payload?.allowAutofill;
    const searchMode = payload?.searchMode || null;
    session.activeSeq = seq;
    session.typed = q;
    session.searchMode = searchMode;

    // Zen Site Search mode: build instant native ZenSiteSearch URL directly via ZenSiteSearch.urlFor
    if (searchMode?.mode === "zenSite" && searchMode.siteId) {
      session.ctrl.cancelQuery();
      session.liveMap.clear();
      const site = session.mods.ZenSiteSearch?.getById?.(searchMode.siteId);
      if (site) {
        const cleanQ = q.trim();
        const url = session.mods.ZenSiteSearch.urlFor(site, cleanQ);
        const icon = getZenSiteIconSync(site, null);
        const cachedIcon = ZIA_NEWTAB_SITE_ICONS.get(site.id) || null;
        if (!ZIA_NEWTAB_SITE_ICONS.has(site.id)) {
          warmZenSiteIcon(site, doc).catch(() => {});
        }
        const items = [
          {
            nativeId: "zenSite:0",
            kind: "site-search",
            heuristic: true,
            title: cleanQ || `Open ${site.name}`,
            subtitle: cleanQ ? `Search ${site.name}` : site.domains?.[0] || site.name,
            url,
            icon,
          },
        ];
        session.liveMap.set("zenSite:0", { zenSiteUrl: url });
        pushNativeQueryUpdate(doc, {
          seq,
          done: true,
          items,
          autofill: null,
          siteSearchHint: null,
          searchModeKey: cachedIcon ? `zenSite:${site.id}` : null,
          searchModeIcon: cachedIcon,
        });
        return { ok: true };
      }
    }

    if (searchMode?.mode === "engine" && searchMode.engineName && !ZIA_NEWTAB_ENGINE_ICONS.get(searchMode.engineName)) {
      getEngineIconUrlCached(searchMode.engineName).then((icon) => {
        if (icon) {
          pushSearchModeIconUpdate(doc, `engine:${searchMode.engineName}`, icon);
        }
      }).catch(() => {});
    }

    const browser = doc.defaultView?.browsingContext?.embedderElement || session.browser;
    const userContextId = Number(browser?.getAttribute("usercontextid")) || 0;
    const nativeSearchMode =
      searchMode?.mode === "engine" && searchMode.engineName
        ? { engineName: searchMode.engineName, entry: "tabtosearch", isPreview: false }
        : null;
    session.stubInput.searchMode = nativeSearchMode;

    const qcOpts = {
      allowAutofill: allowAutofill && !nativeSearchMode,
      isPrivate: cachedPrivateWindow,
      maxResults: 8,
      sapName: "urlbar",
      searchString: q,
      userContextId,
    };
    if (nativeSearchMode) {
      qcOpts.searchMode = nativeSearchMode;
    }
    const qc = new session.mods.UrlbarQueryContext(qcOpts);
    qc._ziaSeq = seq;
    session.ctrl.startQuery(qc).catch((err) => {
      if (!String(err).includes("cancel")) {
        noteError("newtab: native urlbar query", err);
      }
    });
    return { ok: true };
  }

  function cancelNativeUrlbarQuery(doc) {
    const session = ZIA_NEWTAB_URLBAR_SESSIONS.get(doc);
    if (!session) {
      return;
    }
    session.activeSeq = -1;
    try {
      session.ctrl.cancelQuery();
    } catch {
      // ignore
    }
  }

  async function pickNativeUrlbarResult(doc, payload) {
    const session = ZIA_NEWTAB_URLBAR_SESSIONS.get(doc);
    const entry = session?.liveMap?.get(payload?.nativeId);
    const newTab = !!payload?.newTab;
    const typed = typeof payload?.typed === "string" ? payload.typed.trim() : "";
    if (!entry) {
      return { ok: false };
    }
    if (entry.zenSiteUrl) {
      navigateFromNewTab(doc, entry.zenSiteUrl, newTab);
      return { ok: true };
    }
    const { result } = entry;
    const RT = session.mods.UrlbarShared.RESULT_TYPE;
    const RS = session.mods.UrlbarShared.RESULT_SOURCE;
    const p = result?.payload || {};

    if (result.type === RT.TAB_SWITCH) {
      const switched = switchToTabByUrl(p.url, p.userContextId);
      if (!switched && p.url) {
        navigateFromNewTab(doc, p.url, newTab);
        return { ok: true };
      }
      return { ok: true, stayed: true };
    }

    if (result.type === RT.DYNAMIC) {
      if ((p.dynamicType === "calculator" && p.value != null) || (p.dynamicType === "unitConversion" && p.output != null)) {
        const str = String(p.dynamicType === "calculator" ? p.value : p.output);
        try {
          Cc["@mozilla.org/widget/clipboardhelper;1"].getService(Ci.nsIClipboardHelper).copyString(str);
        } catch (err) {
          noteError("newtab: copy calc", err);
        }
        return { ok: true, copied: str, stayed: true };
      }
      if (result.source === RS.WORKSPACES) {
        try {
          if (p.workspaceId) {
            window.gZenWorkspaces?.changeWorkspaceWithID?.(p.workspaceId);
          }
        } catch (err) {
          noteError("newtab: workspace switch", err);
        }
        return { ok: true, stayed: true };
      }
      if (result.source === RS.ZEN_ACTIONS) {
        try {
          if (typeof p.zenCommand === "function") {
            p.zenCommand(window);
          } else if (p.extensionId) {
            const action = window.gUnifiedExtensions?.browserActionFor?.(
              window.WebExtensionPolicy?.getByID?.(p.extensionId)
            );
            action?.triggerAction?.(window);
          } else if (typeof p.zenCommand === "string" && p.zenCommand) {
            document.getElementById(p.zenCommand)?.doCommand?.();
          }
        } catch (err) {
          noteError("newtab: zen action", err);
        }
        return { ok: true, stayed: true };
      }
    }

    if (result.type === RT.SEARCH) {
      const qText = (typeof p.suggestion === "string" && p.suggestion) || p.query || typed;
      await searchFromNewTab(doc, qText, newTab, p.engine || null);
      return { ok: true };
    }

    if (p.url) {
      if (!cachedPrivateWindow && typed) {
        try {
          session.ctrl.addToInputHistory?.(p.url, typed);
        } catch {
          // ignore
        }
      }
      navigateFromNewTab(doc, p.url, newTab);
      return { ok: true };
    }

    return { ok: false };
  }

  function getNewTabSuggestController(doc) {
    let ctrl = ZIA_NEWTAB_SUGGEST_CTRLS.get(doc);
    if (!ctrl) {
      if (!cachedSearchSuggestionControllerCtor) {
        const mod = ChromeUtils.importESModule(
          "moz-src:///toolkit/components/search/SearchSuggestionController.sys.mjs"
        );
        cachedSearchSuggestionControllerCtor = mod.SearchSuggestionController;
      }
      ctrl = new cachedSearchSuggestionControllerCtor();
      ZIA_NEWTAB_SUGGEST_CTRLS.set(doc, ctrl);
    }
    return ctrl;
  }

  function stopNewTabSearchSuggestions(doc) {
    try {
      ZIA_NEWTAB_SUGGEST_CTRLS.get(doc)?.stop?.();
    } catch {
      // ignore
    }
  }

  async function queryRemoteSearchSuggestions(doc, q, limit = 6) {
    const text = typeof q === "string" ? q.trim() : "";
    if (!text || text.length > 255) {
      return [];
    }
    const prefs = readNewTabSearchPrefs();
    if (!prefs.searchSuggestions) {
      stopNewTabSearchSuggestions(doc);
      return [];
    }
    try {
      const search = await getNewTabSearchService();
      const engine = await search.getDefault();
      if (!engine?.getSubmission) {
        return [];
      }
      const ctrl = getNewTabSuggestController(doc);
      const res = await ctrl.fetch({
        searchString: text,
        inPrivateBrowsing: !!cachedPrivateWindow,
        engine,
        maxLocalResults: 0,
        maxRemoteResults: limit + 1,
      });
      const lower = text.toLowerCase();
      const out = [];
      const seen = new Set([lower]);
      for (const entry of res?.remote || []) {
        const val = typeof entry?.value === "string" ? entry.value.trim() : typeof entry === "string" ? entry.trim() : "";
        if (!val) {
          continue;
        }
        const key = val.toLowerCase();
        if (seen.has(key)) {
          continue;
        }
        seen.add(key);
        out.push({
          kind: "search",
          title: val,
          subtitle: "",
          query: val,
          remote: true,
        });
        if (out.length >= limit) {
          break;
        }
      }
      return out;
    } catch {
      // Aborted by newer keystroke or network unavailable.
      return [];
    }
  }

  async function getNewTabSearchService() {
    if (!cachedSearchService) {
      cachedSearchService =
        Services.search ||
        ChromeUtils.importESModule("moz-src:///toolkit/components/search/SearchService.sys.mjs").SearchService;
    }
    await cachedSearchService.init();
    return cachedSearchService;
  }

  function getNewTabFormHistory() {
    if (!cachedFormHistory) {
      try {
        cachedFormHistory = ChromeUtils.importESModule("resource://gre/modules/FormHistory.sys.mjs").FormHistory;
      } catch {
        return null;
      }
      try {
        const mod = ChromeUtils.importESModule(
          "moz-src:///toolkit/components/search/SearchSuggestionController.sys.mjs"
        );
        if (typeof mod.DEFAULT_FORM_HISTORY_PARAM === "string" && mod.DEFAULT_FORM_HISTORY_PARAM) {
          cachedFormHistoryField = mod.DEFAULT_FORM_HISTORY_PARAM;
        }
      } catch {
        // fallback to "searchbar-history"
      }
    }
    return cachedFormHistory;
  }

  async function refreshSearchEngineName() {
    try {
      const search = await getNewTabSearchService();
      const engine = await search.getDefault();
      cachedDefaultSearchEngine = engine || null;
      cachedSearchEngineName = engine?.name || "";
    } catch {
      cachedDefaultSearchEngine = null;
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

  const NAVIGABLE_SCHEMES = new Set([
    "http",
    "https",
    "about",
    "file",
    "view-source",
    "chrome",
    "moz-extension",
    "resource",
  ]);

  function normalizeNavigableUrl(raw) {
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
    if (!NAVIGABLE_SCHEMES.has(parsed.scheme)) {
      return null;
    }
    return parsed.spec;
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
          cardBg: `rgba(255, 255, 255, 0.72)`,
          cardBgFocus: `rgba(255, 255, 255, 0.88)`,
          cardBorder: `rgba(${accent.join(", ")}, 0.16)`,
          cardBorderFocus: `rgba(${accent.join(", ")}, 0.28)`,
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
          cardBg: "rgba(255, 255, 255, 0.74)",
          cardBgFocus: "rgba(255, 255, 255, 0.9)",
          cardBorder: "rgba(20, 24, 34, 0.1)",
          cardBorderFocus: "rgba(20, 24, 34, 0.22)",
        };
      }
    } else if (colored) {
      // Calm Dia-style matte pairing: deep muted background in the space's hue,
      // and a clean lifted surface of the same hue for the composer (not neon, not muddy grey).
      const tint = [raw[0], raw[1], raw[2]];
      const accent = mixRgb(tint, [220, 232, 246], 0.25);
      const accentA = gradPair ? mixRgb(gradPair[0], [220, 232, 246], 0.25) : accent;
      const accentB = gradPair ? mixRgb(gradPair[1], [220, 232, 246], 0.25) : accent;
      const bg = mixRgb([26, 28, 34], tint, 0.22);
      const card = mixRgb([38, 44, 54], tint, 0.34);
      const cardFocus = mixRgb(card, [255, 255, 255], 0.05);
      const borderRgb = mixRgb(tint, [235, 244, 255], 0.55);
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
        cardBorder: `rgba(${borderRgb.join(", ")}, 0.09)`,
        cardBorderFocus: `rgba(${borderRgb.join(", ")}, 0.13)`,
      };
    } else {
      theme = {
        light: false,
        accent: "#8f95a3",
        accentRgb: "143, 149, 163",
        accentARgb: "143, 149, 163",
        accentBRgb: "143, 149, 163",
        bgBase: "#1f2026",
        spaceA: "#24252c",
        spaceB: "#1a1b20",
        cardBg: "#303036",
        cardBgFocus: "#35353c",
        cardBorder: "rgba(255, 255, 255, 0.08)",
        cardBorderFocus: "rgba(255, 255, 255, 0.11)",
      };
    }

    theme.searchEngineName = cachedSearchEngineName;
    const settings = readNewTabSettings(theme.light);
    theme.backdropOpacity = settings.backdropOpacity;
    theme.showShortcuts = settings.showShortcuts;
    theme.sweepEnabled = settings.sweep;
    theme.logoGlow = settings.logoGlow;
    theme.siteButtonStyle = settings.siteButtonStyle;
    theme.searchSuggestions = settings.suggestSearches;
    theme.askUsesChat = settings.askUsesChat;
    return theme;
  }

  const ZIA_NEWTAB_TRANSPARENCY_PREF = "zia.newtab.transparency";
  const ZIA_NEWTAB_SWEEP_PREF = "zia.newtab.sweep";
  const ZIA_NEWTAB_LOGO_GLOW_PREF = "zia.newtab.logo-glow";
  const ZIA_NEWTAB_SITE_BTN_STYLE_PREF = "zia.newtab.site-button-style";
  const ZIA_NEWTAB_SHOW_SHORTCUTS_PREF = "zia.newtab.show-shortcuts";
  const ZIA_CHAT_PROVIDER_PREF = "zia.chat.provider";
  const ZIA_CHAT_NEWTAB_ASK_PREF = "zia.chat.newtab-ask";

  function shouldNewTabAskUseChat() {
    try {
      const provider = Services.prefs.getStringPref(ZIA_CHAT_PROVIDER_PREF, "").trim();
      if (!provider) {
        return false;
      }
      return Services.prefs.getBoolPref(ZIA_CHAT_NEWTAB_ASK_PREF, true);
    } catch {
      return false;
    }
  }

  function readNewTabSettings(lightOverride = null) {
    const light = typeof lightOverride === "boolean" ? lightOverride : root.hasAttribute("zia-light");
    const defaultTransparency = light ? 16 : 22;
    let transparency = defaultTransparency;
    let transparencyCustom = false;
    if (Services.prefs.prefHasUserValue(ZIA_NEWTAB_TRANSPARENCY_PREF)) {
      const raw = Services.prefs.getIntPref(ZIA_NEWTAB_TRANSPARENCY_PREF, -1);
      if (raw >= 0 && raw <= 45) {
        transparency = raw;
        transparencyCustom = true;
      }
    }
    const backdropOpacity = Number(((100 - transparency) / 100).toFixed(2));
    const rawLogoGlow = Services.prefs.getStringPref(ZIA_NEWTAB_LOGO_GLOW_PREF, "full");
    const logoGlow = rawLogoGlow === "cursor" ? "cursor" : "full";
    const rawSiteBtnStyle = Services.prefs.getStringPref(ZIA_NEWTAB_SITE_BTN_STYLE_PREF, "solid");
    const siteButtonStyle = rawSiteBtnStyle === "minimal" ? "minimal" : "solid";
    const searchPrefs = readNewTabSearchPrefs();
    return {
      transparency,
      transparencyCustom,
      backdropOpacity,
      sweep: Services.prefs.getBoolPref(ZIA_NEWTAB_SWEEP_PREF, true),
      logoGlow,
      siteButtonStyle,
      showShortcuts: Services.prefs.getBoolPref(ZIA_NEWTAB_SHOW_SHORTCUTS_PREF, true),
      focusAddressBar: Services.prefs.getBoolPref("zia.newtab.focus-address-bar", false),
      continueWhereLeftOff: Services.prefs.getBoolPref("zen.workspaces.continue-where-left-off", true),
      suggestSearches: searchPrefs.searchSuggestions,
      suggestOpenTabs: searchPrefs.openTabs,
      suggestBookmarks: searchPrefs.bookmarks,
      suggestHistory: searchPrefs.history,
      autoFill: searchPrefs.autoFill,
      suggestRecent: searchPrefs.recentSearches,
      askUsesChat: shouldNewTabAskUseChat(),
    };
  }

  function writeNewTabSetting(key, value) {
    try {
      if (key === "transparency") {
        if (value === null) {
          Services.prefs.clearUserPref(ZIA_NEWTAB_TRANSPARENCY_PREF);
          return true;
        }
        const n = Math.round(Number(value));
        if (!Number.isFinite(n)) {
          return false;
        }
        Services.prefs.setIntPref(ZIA_NEWTAB_TRANSPARENCY_PREF, Math.max(0, Math.min(45, n)));
        return true;
      }
      if (key === "logoGlow") {
        if (value !== "full" && value !== "cursor") {
          return false;
        }
        Services.prefs.setStringPref(ZIA_NEWTAB_LOGO_GLOW_PREF, value);
        return true;
      }
      if (key === "siteButtonStyle") {
        if (value !== "minimal" && value !== "solid") {
          return false;
        }
        Services.prefs.setStringPref(ZIA_NEWTAB_SITE_BTN_STYLE_PREF, value);
        return true;
      }
      if (typeof value !== "boolean") {
        return false;
      }
      switch (key) {
        case "sweep":
          Services.prefs.setBoolPref(ZIA_NEWTAB_SWEEP_PREF, value);
          return true;
        case "showShortcuts":
          Services.prefs.setBoolPref(ZIA_NEWTAB_SHOW_SHORTCUTS_PREF, value);
          return true;
        case "focusAddressBar":
          Services.prefs.setBoolPref("zia.newtab.focus-address-bar", value);
          return true;
        case "continueWhereLeftOff":
          Services.prefs.setBoolPref("zen.workspaces.continue-where-left-off", value);
          return true;
        case "suggestSearches":
          Services.prefs.setBoolPref("browser.urlbar.suggest.searches", value);
          if (value && !Services.prefs.getBoolPref("browser.search.suggest.enabled", false)) {
            Services.prefs.setBoolPref("browser.search.suggest.enabled", true);
          }
          return true;
        case "suggestOpenTabs":
          Services.prefs.setBoolPref("browser.urlbar.suggest.openpage", value);
          return true;
        case "suggestBookmarks":
          Services.prefs.setBoolPref("browser.urlbar.suggest.bookmark", value);
          return true;
        case "suggestHistory":
          Services.prefs.setBoolPref("browser.urlbar.suggest.history", value);
          return true;
        case "autoFill":
          Services.prefs.setBoolPref("browser.urlbar.autoFill", value);
          return true;
        case "suggestRecent":
          Services.prefs.setBoolPref("browser.urlbar.suggest.recentsearches", value);
          return true;
        default:
          return false;
      }
    } catch (err) {
      noteError("newtab: writeSetting", err);
      return false;
    }
  }

  function pushSettingsToNewTab(doc, settings = readNewTabSettings()) {
    try {
      doc.dispatchEvent(new doc.defaultView.CustomEvent("ZiaNewTab:Settings", { detail: JSON.stringify(settings) }));
    } catch {
      ZIA_NEWTAB_DOCS.delete(doc);
    }
  }

  function broadcastNewTabSettings() {
    const settings = readNewTabSettings();
    const theme = currentNewTabTheme();
    for (const doc of [...ZIA_NEWTAB_DOCS]) {
      if (!doc.defaultView || doc.defaultView.closed) {
        ZIA_NEWTAB_DOCS.delete(doc);
        continue;
      }
      pushThemeToNewTab(doc, theme);
      pushSettingsToNewTab(doc, settings);
    }
    applyNewTabToolbarColor(theme);
    for (const bar of gBrowser?.tabpanels?.querySelectorAll?.('.zia-pane-bar:is([zia-newtab-pane="true"], [zia-chat-pane="true"])') || []) {
      bar.toggleAttribute("light", !!theme?.light);
    }
    if (typeof broadcastToZiaChats === "function") {
      broadcastToZiaChats(theme);
    }
  }

  function syncNewTabBrowserTransparency(browser, uriOverride = null) {
    if (!browser) {
      return false;
    }
    const targetUri = uriOverride || browser.currentURI;
    const isChat = typeof isZiaChat === "function" && isZiaChat(targetUri);
    const shouldBeTransparent = isChat || (newTabDiaPageEnabled() && isZiaNewTab(targetUri));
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
    const onChat = !!browser && typeof isZiaChat === "function" && isZiaChat(browser.currentURI);
    const onNewTab = !!browser && ((isZiaNewTab(browser.currentURI) && newTabDiaPageEnabled()) || onChat);
    if (wrapper) {
      if (onChat) {
        wrapper.setAttribute("zia-on-chat", "true");
      } else {
        wrapper.removeAttribute("zia-on-chat");
      }
      if (onNewTab) {
        wrapper.setAttribute("zia-on-newtab", "true");
      } else {
        wrapper.removeAttribute("zia-on-newtab");
        wrapper.style.removeProperty("--zia-newtab-alpha");
      }
    }
    if (!onNewTab) {
      return false;
    }
    const resolved = theme || currentNewTabTheme();
    if (wrapper && typeof resolved.backdropOpacity === "number") {
      wrapper.style.setProperty("--zia-newtab-alpha", `${Math.round(resolved.backdropOpacity * 100)}%`);
    }
    const edgeHex = urlbarAtBottom() ? resolved.spaceB : resolved.spaceA;
    const rgb = hexToRgb(edgeHex);
    if (rgb) {
      applyColor(rgb);
    }
    return true;
  }

  let newTabPlacesPromise = null;
  let newTabQueryDbPromise = null;
  function getNewTabPlaces() {
    newTabPlacesPromise ??= Promise.resolve().then(() => {
      const { PlacesUtils } = ChromeUtils.importESModule("resource://gre/modules/PlacesUtils.sys.mjs");
      return PlacesUtils;
    });
    return newTabPlacesPromise;
  }

  function getNewTabQueryDB() {
    newTabQueryDbPromise ??= getNewTabPlaces().then((PlacesUtils) =>
      typeof PlacesUtils.promiseLargeCacheDBConnection === "function"
        ? PlacesUtils.promiseLargeCacheDBConnection()
        : PlacesUtils.promiseDBConnection()
    );
    return newTabQueryDbPromise;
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
        const decorated = decorateShortcuts(store.spaces[spaceId]);
        ZIA_NEWTAB_SHORTCUTS_CACHE.set(spaceId, decorated);
        return decorated;
      }
      if (store.legacy) {
        store.spaces[spaceId] = store.legacy;
        try {
          await IOUtils.writeJSON(ZIA_NEWTAB_SHORTCUTS_FILE, { version: 2, spaces: store.spaces });
        } catch (err) {
          noteError("newtab: migrate shortcuts", err);
        }
        const decorated = decorateShortcuts(store.legacy);
        ZIA_NEWTAB_SHORTCUTS_CACHE.set(spaceId, decorated);
        return decorated;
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
        const decorated = decorateShortcuts(seeded);
        ZIA_NEWTAB_SHORTCUTS_CACHE.set(spaceId, decorated);
        return decorated;
      }
      // Existing store for other spaces: keep uncustomized spaces cleanly empty instead of copying another space's sites
      ZIA_NEWTAB_SHORTCUTS_CACHE.set(spaceId, []);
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
    ZIA_NEWTAB_SHORTCUTS_CACHE.set(spaceId, decorated);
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
    ZIA_NEWTAB_SHORTCUTS_CACHE.set(spaceId, decorated);
    broadcastShortcutsForSpace(spaceId, decorated, excludeDoc);
    return decorated;
  }

  function tabBelongsToSpace(tab, spaceId) {
    const wsMgr = window.gZenWorkspaces;
    if (!wsMgr?.workspaceEnabled || !spaceId || spaceId === "default") {
      return true;
    }
    if (tab.hasAttribute("zen-glance-tab")) {
      return true;
    }
    if (tab.getAttribute("zen-essential") === "true") {
      if (!wsMgr.containerSpecificEssentials) {
        return true;
      }
      const workspaces = wsMgr.getWorkspaces?.() || [];
      const ws = wsMgr.getWorkspaceFromId?.(spaceId) || workspaces.find((w) => w.uuid === spaceId);
      const containerId = ws?.containerTabId;
      const tabContextId = tab.getAttribute("usercontextid") ?? "0";
      if (containerId) {
        return tabContextId == containerId;
      }
      return (
        !tabContextId ||
        tabContextId === "0" ||
        !workspaces.some((w) => w.containerTabId === parseInt(tabContextId, 10))
      );
    }
    const tabWs = tab.getAttribute("zen-workspace-id");
    return tabWs === spaceId;
  }

  // Unloaded/lazy/discarded tabs all share linkedBrowser.browserId === 0, so
  // switching by browserId jumps to the first unloaded tab in the window (often
  // an essential). Track each tab by a unique key instead.
  const ZIA_NEWTAB_TAB_KEYS = new WeakMap();
  let ziaNewTabNextTabKey = 1;

  function keyForNewTab(tab) {
    let key = ZIA_NEWTAB_TAB_KEYS.get(tab);
    if (!key) {
      key = ziaNewTabNextTabKey++;
      ZIA_NEWTAB_TAB_KEYS.set(tab, key);
    }
    return key;
  }

  async function queryOpenTabs(q, limit = 10, doc = null) {
    const needle = q.toLowerCase();
    const spaceId = newTabSpaceId(doc);
    const out = [];
    for (const tab of window.gBrowser?.tabs || []) {
      if (tab.closing || tab.hasAttribute("zen-empty-tab") || !tabBelongsToSpace(tab, spaceId)) {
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
        tabKey: keyForNewTab(tab),
        browserId: browser?.browserId > 0 ? browser.browserId : null,
        icon: tab.getAttribute("image") || null,
      });
      if (out.length >= limit) {
        return out;
      }
    }
    return out;
  }

  let cachedPrivateWindow = null;
  function readNewTabSearchPrefs() {
    if (cachedPrivateWindow === null) {
      try {
        const { PrivateBrowsingUtils } = ChromeUtils.importESModule("resource://gre/modules/PrivateBrowsingUtils.sys.mjs");
        cachedPrivateWindow = PrivateBrowsingUtils.isWindowPrivate(window);
      } catch {
        cachedPrivateWindow = false;
      }
    }
    const searchSuggestions =
      Services.prefs.getBoolPref("browser.search.suggest.enabled", false) &&
      Services.prefs.getBoolPref("browser.urlbar.suggest.searches", true) &&
      (!cachedPrivateWindow || Services.prefs.getBoolPref("browser.search.suggest.enabled.private", false));
    return {
      history: Services.prefs.getBoolPref("browser.urlbar.suggest.history", true),
      bookmarks: Services.prefs.getBoolPref("browser.urlbar.suggest.bookmark", true),
      openTabs: Services.prefs.getBoolPref("browser.urlbar.suggest.openpage", true),
      searchSuggestions,
      searchSuggestionsFirst: Services.prefs.getBoolPref("browser.urlbar.showSearchSuggestionsFirst", true),
      autoFill: Services.prefs.getBoolPref("browser.urlbar.autoFill", true),
      clipboard:
        Services.prefs.getBoolPref("browser.urlbar.clipboard.featureGate", true) &&
        Services.prefs.getBoolPref("browser.urlbar.suggest.clipboard", true),
      shortcuts: Services.prefs.getBoolPref("browser.urlbar.suggest.topsites", true),
      recentSearches:
        Services.prefs.getBoolPref("browser.urlbar.recentsearches.featureGate", true) &&
        Services.prefs.getBoolPref("browser.urlbar.suggest.recentsearches", true),
      searchEngines: Services.prefs.getBoolPref("browser.urlbar.suggest.engines", true),
    };
  }

  function queryClipboardUrl() {
    try {
      if (!Services.clipboard?.hasDataMatchingFlavors(["text/plain"], Services.clipboard.kGlobalClipboard)) {
        return [];
      }
      const trans = Cc["@mozilla.org/widget/transferable;1"].createInstance(Ci.nsITransferable);
      trans.init(null);
      trans.addDataFlavor("text/plain");
      Services.clipboard.getData(trans, Services.clipboard.kGlobalClipboard);
      const data = {};
      trans.getTransferData("text/plain", data);
      const raw = data.value?.QueryInterface(Ci.nsISupportsString)?.data?.trim();
      if (!raw || /\s/.test(raw) || raw.length > 2048) {
        return [];
      }
      const url = normalizeHttpUrl(raw);
      if (!url) {
        return [];
      }
      return [
        {
          kind: "clipboard",
          title: url.replace(/^https?:\/\/(www\.)?/i, "").replace(/\/$/, ""),
          subtitle: "From clipboard",
          url,
          icon: newTabFaviconCache.get(url) || `page-icon:${url}`,
        },
      ];
    } catch {
      return [];
    }
  }

  async function queryShortcuts(q, limit = 6, doc = null) {
    const spaceId = newTabSpaceId(doc);
    let list = ZIA_NEWTAB_SHORTCUTS_CACHE.get(spaceId);
    if (!Array.isArray(list)) {
      list = await loadNewTabShortcuts(spaceId);
    }
    const needle = q.toLowerCase();
    const out = [];
    for (const entry of list || []) {
      const url = normalizeHttpUrl(entry?.url);
      if (!url) {
        continue;
      }
      const title = (entry.title || "").trim();
      if (needle && !title.toLowerCase().includes(needle) && !url.toLowerCase().includes(needle)) {
        continue;
      }
      out.push({
        kind: "shortcut",
        title: title || url.replace(/^https?:\/\/(www\.)?/i, "").replace(/\/$/, ""),
        subtitle: "Shortcut",
        url,
        icon: entry.icon || newTabFaviconCache.get(url) || `page-icon:${url}`,
      });
      if (out.length >= limit) {
        break;
      }
    }
    return out;
  }

  async function queryRecentSearches(q, limit = 4) {
    const out = [];
    try {
      const formHistory = getNewTabFormHistory();
      if (!formHistory?.enabled) {
        return out;
      }
      const search = await getNewTabSearchService();
      const engine = await search.getDefault();
      if (!engine?.name) {
        return out;
      }
      const rows = await formHistory.search(["value", "lastUsed"], {
        fieldname: cachedFormHistoryField,
        source: engine.name,
      });
      const now = Date.now();
      let expiration = Services.prefs.getIntPref("browser.urlbar.recentsearches.expirationMs", 259200000);
      const lastDefaultChanged = Services.prefs.getIntPref("browser.urlbar.recentsearches.lastDefaultChanged", -1);
      if (lastDefaultChanged !== -1) {
        expiration = Math.min(expiration, Math.max(0, now - lastDefaultChanged));
      }
      const maxResults = Math.max(1, Services.prefs.getIntPref("browser.urlbar.recentsearches.maxResults", 5));
      const needle = q.toLowerCase();
      const filtered = [];
      for (const row of rows || []) {
        const val = typeof row?.value === "string" ? row.value.trim() : "";
        if (!val) {
          continue;
        }
        if (now - Math.floor((row.lastUsed || 0) / 1000) >= expiration) {
          continue;
        }
        if (needle && !val.toLowerCase().includes(needle)) {
          continue;
        }
        filtered.push(row);
      }
      filtered.sort((a, b) => (b.lastUsed || 0) - (a.lastUsed || 0));
      const seen = new Set();
      const cap = Math.min(limit, maxResults);
      for (const row of filtered) {
        const val = row.value.trim();
        const key = val.toLowerCase();
        if (seen.has(key)) {
          continue;
        }
        seen.add(key);
        out.push({
          kind: "recent-search",
          title: val,
          subtitle: `Recent \u00b7 ${engine.name}`,
          query: val,
          engineName: engine.name,
        });
        if (out.length >= cap) {
          break;
        }
      }
    } catch (err) {
      noteError("newtab: query recent searches", err);
    }
    return out;
  }

  async function querySearchEngines(q, limit = 3) {
    const out = [];
    if (!q || (q.length < 2 && !q.startsWith("@"))) {
      return out;
    }
    try {
      const search = await getNewTabSearchService();
      const [defaultEngine, engines] = await Promise.all([
        search.getDefault(),
        search.getVisibleEngines(),
      ]);
      const defaultName = defaultEngine?.name || "";
      const lower = q.toLowerCase();
      const spaceIdx = q.indexOf(" ");
      const head = (spaceIdx > 0 ? q.slice(0, spaceIdx) : q).toLowerCase();
      const tail = spaceIdx > 0 ? q.slice(spaceIdx + 1).trim() : "";
      for (const engine of engines || []) {
        if (!engine?.name || engine.hidden) {
          continue;
        }
        const nameLower = engine.name.toLowerCase();
        const aliases = [
          ...(Array.isArray(engine.aliases) ? engine.aliases : []),
          ...(engine.alias ? [engine.alias] : []),
        ]
          .filter((a) => typeof a === "string" && a.trim())
          .map((a) => a.trim().toLowerCase());
        const aliasMatch = aliases.find((a) => (q.startsWith("@") ? a.startsWith(head) || a === head : a === head));
        const nameMatch = !q.startsWith("@") && nameLower.includes(lower);
        if (!aliasMatch && !nameMatch) {
          continue;
        }
        if (!aliasMatch && engine.name === defaultName) {
          continue;
        }
        const searchTerms = aliasMatch && spaceIdx > 0 ? tail : aliasMatch && q.startsWith("@") ? "" : q;
        let icon = null;
        try {
          icon = (await engine.getIconURL?.()) || null;
        } catch {
          icon = null;
        }
        out.push({
          kind: "engine",
          title: searchTerms || `Search with ${engine.name}`,
          subtitle: searchTerms ? engine.name : "Search engine",
          query: searchTerms || "",
          engineName: engine.name,
          icon,
        });
        if (out.length >= limit) {
          break;
        }
      }
    } catch (err) {
      noteError("newtab: query search engines", err);
    }
    return out;
  }

  async function queryBookmarks(q, limit = 10) {
    const out = [];
    try {
      const db = await getNewTabQueryDB();
      const needle = `%${q.toLowerCase().replace(/[\\%_]/g, "\\$&")}%`;
      const sql = q
        ? `SELECT h.url, COALESCE(NULLIF(b.title, ''), h.title) AS title
           FROM moz_bookmarks b
           JOIN moz_places h ON h.id = b.fk
           WHERE b.type = 1
             AND (substr(h.url, 1, 8) = 'https://' OR substr(h.url, 1, 7) = 'http://')
             AND (b.title LIKE :q ESCAPE '\\' OR h.title LIKE :q ESCAPE '\\' OR h.url LIKE :q ESCAPE '\\')
           ORDER BY h.frecency DESC
           LIMIT :lim`
        : `SELECT h.url, COALESCE(NULLIF(b.title, ''), h.title) AS title
           FROM moz_bookmarks b
           JOIN moz_places h ON h.id = b.fk
           WHERE b.type = 1
             AND (substr(h.url, 1, 8) = 'https://' OR substr(h.url, 1, 7) = 'http://')
           ORDER BY b.lastModified DESC, h.frecency DESC
           LIMIT :lim`;
      const rows = await (typeof db.executeCached === "function" ? db.executeCached : db.execute).call(
        db,
        sql,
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
          icon: newTabFaviconCache.get(url) || `page-icon:${url}`,
        });
      }
    } catch (err) {
      noteError("newtab: query bookmarks", err);
    }
    return out;
  }

  async function queryHistory(q, limit = 10) {
    const out = [];
    try {
      const db = await getNewTabQueryDB();
      const needle = `%${q.toLowerCase().replace(/[\\%_]/g, "\\$&")}%`;
      const sql = q
        ? `SELECT url, title
           FROM moz_places INDEXED BY moz_places_frecencyindex
           WHERE hidden = 0
             AND visit_count > 0
             AND (substr(url, 1, 8) = 'https://' OR substr(url, 1, 7) = 'http://')
             AND (title LIKE :q ESCAPE '\\' OR url LIKE :q ESCAPE '\\')
           ORDER BY frecency DESC
           LIMIT :lim`
        : `SELECT url, title
           FROM moz_places INDEXED BY moz_places_lastvisitdateindex
           WHERE hidden = 0
             AND visit_count > 0
             AND (substr(url, 1, 8) = 'https://' OR substr(url, 1, 7) = 'http://')
           ORDER BY last_visit_date DESC
           LIMIT :lim`;
      const rows = await (typeof db.executeCached === "function" ? db.executeCached : db.execute).call(
        db,
        sql,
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
          icon: newTabFaviconCache.get(url) || `page-icon:${url}`,
        });
      }
    } catch (err) {
      noteError("newtab: query history", err);
    }
    return out;
  }

  function watchNewTabNavReset(doc, browser) {
    if (!doc?.defaultView || !browser?.webProgress) {
      return;
    }
    let done = false;
    const detach = () => {
      if (done) {
        return;
      }
      done = true;
      try {
        browser.webProgress?.removeProgressListener?.(listener);
      } catch {}
      try {
        doc.defaultView?.removeEventListener?.("pagehide", detach);
      } catch {}
    };
    const listener = {
      QueryInterface: ChromeUtils.generateQI(["nsIWebProgressListener", "nsISupportsWeakReference"]),
      onStateChange(_wp, _req, stateFlags) {
        if (done) {
          return;
        }
        const stopped = (stateFlags & Ci.nsIWebProgressListener.STATE_STOP) &&
          (stateFlags & Ci.nsIWebProgressListener.STATE_IS_NETWORK);
        if (!stopped) {
          return;
        }
        detach();
        try {
          if (doc.defaultView && !doc.defaultView.closed && isZiaNewTab(browser.currentURI)) {
            doc.dispatchEvent(new doc.defaultView.CustomEvent("ZiaNewTab:NavReset"));
          }
        } catch {}
      },
    };
    try {
      browser.webProgress.addProgressListener(listener, Ci.nsIWebProgress.NOTIFY_STATE_NETWORK);
      doc.defaultView.addEventListener("pagehide", detach, { once: true });
    } catch {
      detach();
    }
  }

  function navigateFromNewTab(doc, url, newTab = false) {
    const safe = normalizeNavigableUrl(url);
    if (!safe) {
      try {
        if (!newTab && doc?.defaultView && !doc.defaultView.closed) {
          doc.dispatchEvent(new doc.defaultView.CustomEvent("ZiaNewTab:NavReset"));
        }
      } catch {}
      return;
    }
    // Stop background suggestion/urlbar queries so they don't compete with the page load.
    cancelNativeUrlbarQuery(doc);
    stopNewTabSearchSuggestions(doc);
    // Use system principal (matching Firefox's address bar / openTrustedLinkIn) so
    // about: / chrome: / file: pages load cleanly and Gecko sends Sec-Fetch-Site: none.
    const triggeringPrincipal = Services.scriptSecurityManager.getSystemPrincipal();
    if (newTab) {
      gBrowser.selectedTab = gBrowser.addTrustedTab(safe, {
        triggeringPrincipal,
        relatedToCurrent: true,
      });
      return;
    }
    const browser = doc.defaultView?.browsingContext?.embedderElement || gBrowser.selectedBrowser;
    watchNewTabNavReset(doc, browser);
    browser?.loadURI(Services.io.newURI(safe), { triggeringPrincipal });
  }

  function bumpNewTabSearchHistory(engineName, text) {
    if (cachedPrivateWindow || !engineName) {
      return;
    }
    try {
      const formHistory = getNewTabFormHistory();
      if (formHistory?.enabled) {
        formHistory
          .update({
            op: "bump",
            fieldname: cachedFormHistoryField,
            value: text,
            source: engineName,
          })
          ?.catch?.(() => {});
      }
    } catch {
      // ignore disabled or unavailable form history
    }
  }

  async function searchFromNewTab(doc, query, newTab = false, engineName = null) {
    const text = typeof query === "string" ? query.trim() : "";
    if (!text) {
      return;
    }
    const explicitName = typeof engineName === "string" ? engineName.trim() : "";
    // Fast synchronous path: use cached default engine so browser.loadURI fires on the
    // exact same tick as Enter with zero async SearchService round-trip.
    if (!explicitName && cachedDefaultSearchEngine) {
      try {
        const fastUrl = cachedDefaultSearchEngine.getSubmission(text)?.uri?.spec;
        if (fastUrl) {
          navigateFromNewTab(doc, fastUrl, newTab);
          bumpNewTabSearchHistory(cachedDefaultSearchEngine.name, text);
          return;
        }
      } catch {
        // fall through to async SearchService lookup
      }
    }
    try {
      const search = await getNewTabSearchService();
      let engine = null;
      if (explicitName) {
        engine =
          (typeof search.getEngineByName === "function" ? search.getEngineByName(explicitName) : null) ||
          ((await search.getVisibleEngines()).find((e) => e.name === explicitName) || null);
      }
      if (!engine) {
        engine = await search.getDefault();
        if (engine) {
          cachedDefaultSearchEngine = engine;
          cachedSearchEngineName = engine.name || cachedSearchEngineName;
        }
      }
      const url = engine?.getSubmission(text)?.uri?.spec;
      if (url) {
        navigateFromNewTab(doc, url, newTab);
        bumpNewTabSearchHistory(engine?.name, text);
      } else if (!newTab && doc?.defaultView && !doc.defaultView.closed) {
        doc.dispatchEvent(new doc.defaultView.CustomEvent("ZiaNewTab:NavReset"));
      }
    } catch (err) {
      noteError("newtab: search", err);
      if (!newTab && doc?.defaultView && !doc.defaultView.closed) {
        try {
          doc.dispatchEvent(new doc.defaultView.CustomEvent("ZiaNewTab:NavReset"));
        } catch {}
      }
    }
  }

  function armGoogleLensAskRedirect(uploadUrl) {
    const state = { bcId: null, done: false, timer: 0 };
    const cleanup = () => {
      if (state.done) {
        return;
      }
      state.done = true;
      clearTimeout(state.timer);
      try {
        Services.obs.removeObserver(observer, "http-on-examine-response");
      } catch {}
    };
    const observer = {
      observe(subject, topic) {
        if (state.done || topic !== "http-on-examine-response") {
          return;
        }
        try {
          const channel = subject.QueryInterface(Ci.nsIHttpChannel);
          if (channel.requestMethod !== "POST" || channel.URI?.spec !== uploadUrl) {
            return;
          }
          if (state.bcId) {
            const li = channel.loadInfo;
            const chBcId = li?.browsingContextID || li?.topBrowsingContextID || 0;
            if (chBcId && chBcId !== state.bcId) {
              return;
            }
          }
          const status = channel.responseStatus;
          if (status < 300 || status >= 400) {
            cleanup();
            return;
          }
          const loc = channel.getResponseHeader("Location");
          if (!loc) {
            cleanup();
            return;
          }
          const target = new URL(loc, uploadUrl);
          if (target.pathname === "/search") {
            target.searchParams.set("udm", "50");
            channel.setResponseHeader("Location", target.toString(), false);
          }
          cleanup();
        } catch (err) {
          noteError("lens: ask redirect", err);
          cleanup();
        }
      },
    };
    Services.obs.addObserver(observer, "http-on-examine-response");
    state.timer = setTimeout(cleanup, 15000);
    return {
      setBrowser(targetBrowser) {
        try {
          state.bcId = targetBrowser?.browsingContext?.id || null;
        } catch {}
      },
      cancel: cleanup,
    };
  }

  function submitGoogleLensUpload(
    browser,
    rawBytes,
    mimeType,
    fileName = "image.png",
    query = "",
    newTab = false,
    askMode = false
  ) {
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

    let askHook = null;
    try {
      const dataStream = Cc["@mozilla.org/io/string-input-stream;1"].createInstance(Ci.nsIStringInputStream);
      dataStream.setByteStringData(body);
      const mimeStream = Cc["@mozilla.org/network/mime-input-stream;1"].createInstance(Ci.nsIMIMEInputStream);
      mimeStream.addHeader("Content-Type", `multipart/form-data; boundary=${boundary}`);
      mimeStream.setData(dataStream);

      const uploadUrl = ZIA_NEWTAB_LENS_UPLOAD_URL;
      const uri = Services.io.newURI(uploadUrl);
      const triggeringPrincipal = Services.scriptSecurityManager.createNullPrincipal({});
      if (askMode) {
        askHook = armGoogleLensAskRedirect(uploadUrl);
      }
      if (newTab) {
        const tab = gBrowser.addTrustedTab(uploadUrl, {
          triggeringPrincipal,
          postData: mimeStream,
          relatedToCurrent: true,
        });
        askHook?.setBrowser(tab?.linkedBrowser);
        gBrowser.selectedTab = tab;
      } else {
        const targetBrowser = browser || gBrowser.selectedBrowser;
        askHook?.setBrowser(targetBrowser);
        targetBrowser?.loadURI(uri, { triggeringPrincipal, postData: mimeStream });
      }
      return true;
    } catch (err) {
      askHook?.cancel();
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
    const askMode = payload?.mode === "ask";
    return submitGoogleLensUpload(browser, rawBytes, mimeRaw, payload.name, payload.query, newTab, askMode);
  }

  function switchToTabFromNewTab(tabKey, browserId) {
    const select = (win, tab) => {
      win.gBrowser.selectedTab = tab;
      win.focus();
      return true;
    };
    if (typeof tabKey === "number" && tabKey > 0) {
      for (const tab of window.gBrowser?.tabs || []) {
        if (!tab.closing && tab.isConnected && ZIA_NEWTAB_TAB_KEYS.get(tab) === tabKey) {
          return select(window, tab);
        }
      }
    }
    if (typeof browserId === "number" && browserId > 0) {
      for (const win of Services.wm.getEnumerator("navigator:browser")) {
        for (const tab of win.gBrowser?.tabs || []) {
          if (!tab.closing && tab.isConnected && tab.linkedBrowser?.browserId === browserId) {
            return select(win, tab);
          }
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

  let lastBroadcastThemeJson = "";
  function broadcastNewTabTheme() {
    const theme = currentNewTabTheme();
    const themeJson = JSON.stringify(theme);
    if (themeJson === lastBroadcastThemeJson) {
      return;
    }
    lastBroadcastThemeJson = themeJson;
    for (const bar of gBrowser?.tabpanels?.querySelectorAll?.('.zia-pane-bar:is([zia-newtab-pane="true"], [zia-chat-pane="true"])') || []) {
      bar.toggleAttribute("light", !!theme?.light);
    }
    if (typeof broadcastToZiaChats === "function") {
      broadcastToZiaChats(theme);
    }
    if (!ZIA_NEWTAB_DOCS.size) {
      applyNewTabToolbarColor(theme);
      return;
    }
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

  let cachedZenDragService;
  function getZenDragService() {
    if (cachedZenDragService !== undefined) {
      return cachedZenDragService;
    }
    try {
      cachedZenDragService = Cc["@mozilla.org/zen/drag-and-drop;1"]?.getService(Ci.nsIZenDragAndDrop) || null;
    } catch {
      cachedZenDragService = null;
    }
    return cachedZenDragService;
  }

  let cachedZenDragUtils;
  function getZenDragUtils() {
    if (cachedZenDragUtils !== undefined) {
      return cachedZenDragUtils;
    }
    try {
      cachedZenDragUtils = Cc["@mozilla.org/zen/window-drag-utils;1"]?.getService(Ci.nsIZenWindowDragUtils) || null;
    } catch {
      cachedZenDragUtils = null;
    }
    return cachedZenDragUtils;
  }

  const ZIA_DRAG_START_PX = 4;
  const ZIA_DRAG_SNAPPED_PX = 50;
  const ZIA_DRAG_INTERACTIVE_ROLES = new Set([
    "button", "checkbox", "combobox", "grid", "link", "listbox", "menu", "menubar",
    "menuitem", "option", "radio", "scrollbar", "searchbox", "slider", "spinbutton",
    "switch", "tab", "textbox", "toolbar", "tree", "treegrid",
  ]);
  const ZIA_DRAG_GESTURE_OPTS = { mozSystemGroup: true, capture: true };
  const ZIA_DRAG_GESTURE_EVENTS = ["mousemove", "mouseup", "dragstart", "unload"];

  // Zen's ZenWindowDrag actor only attaches to remoteTypes ["web", "file"], so
  // parent-process chrome:// new tabs need the same top-strip drag gesture.
  function attachNewTabWindowDrag(doc) {
    const contentWin = doc?.defaultView;
    if (!contentWin) {
      return () => {};
    }
    let tracking = false;
    let dragging = false;
    let startX = 0;
    let startY = 0;
    let thresholdPx = 0;

    const screenPoint = (event) => {
      const dpr = contentWin.devicePixelRatio || 1;
      return [Math.round(event.screenX * dpr), Math.round(event.screenY * dpr)];
    };

    const isBlockedTarget = (event) => {
      if (event.originalTarget?.isNativeAnonymous) {
        return true;
      }
      let target = event.explicitOriginalTarget;
      if (target?.nodeType === Node.TEXT_NODE) {
        const parent = target.parentElement;
        if (!parent || contentWin.getComputedStyle(parent).userSelect !== "none") {
          return true;
        }
        target = parent;
      }
      if (!target || target.nodeType !== Node.ELEMENT_NODE) {
        return true;
      }
      if (target.closest?.(".composer, .shortcuts, .ctx-menu, .modal-scrim, .emblem-btn, .settings-scrim")) {
        return true;
      }
      const dragUtils = getZenDragUtils();
      for (let node = target; node; node = node.flattenedTreeParentNode) {
        if (node.nodeType !== Node.ELEMENT_NODE) {
          continue;
        }
        if (dragUtils?.isInteractiveContent?.(node)) {
          return true;
        }
        if (node.localName === "audio" || node.localName === "canvas" || node.localName === "video") {
          return true;
        }
        if (node.tabIndex >= 0 && node !== doc.body && node !== doc.documentElement) {
          return true;
        }
        const role = node.getAttribute?.("role");
        if (role && ZIA_DRAG_INTERACTIVE_ROLES.has(role.toLowerCase())) {
          return true;
        }
      }
      try {
        return !!dragUtils?.isInteractiveCursor?.(event.composedTarget, event.clientX, event.clientY);
      } catch {
        return false;
      }
    };

    const onGesture = (event) => {
      if (!event.isTrusted) {
        return;
      }
      if (event.type === "mousemove") {
        if (!tracking) {
          return;
        }
        if (!(event.buttons & 1)) {
          reset();
          return;
        }
        if (dragging) {
          event.preventDefault();
          return;
        }
        const [x, y] = screenPoint(event);
        const dpr = contentWin.devicePixelRatio || 1;
        if (Math.hypot(x - startX, y - startY) < thresholdPx * dpr) {
          return;
        }
        dragging = true;
        contentWin.getSelection()?.removeAllRanges();
        if (window.windowState !== window.STATE_FULLSCREEN) {
          if (Cu.isInAutomation) {
            Services.obs.notifyObservers(window, "zen-window-drag-started");
          } else {
            try {
              getZenDragService()?.beginNativeWindowMove(window);
            } catch (err) {
              noteError("newtab: window drag", err);
            }
          }
        }
        event.preventDefault();
      } else if (event.type === "mouseup") {
        if (!tracking || event.button !== 0) {
          return;
        }
        if (dragging) {
          event.preventDefault();
          event.preventClickEvent?.();
        }
        reset();
      } else {
        reset();
      }
    };

    const reset = () => {
      tracking = false;
      dragging = false;
      for (const type of ZIA_DRAG_GESTURE_EVENTS) {
        contentWin.removeEventListener(type, onGesture, ZIA_DRAG_GESTURE_OPTS);
      }
    };

    const onMouseDown = (event) => {
      if (!event.isTrusted) {
        return;
      }
      if (tracking || dragging) {
        reset();
      }
      if (!Services.prefs.getBoolPref("zen.view.drag-window-from-content", true)) {
        return;
      }
      if (
        event.button !== 0 ||
        event.buttons !== 1 ||
        event.detail !== 1 ||
        event.defaultPrevented ||
        event.ctrlKey ||
        event.altKey ||
        event.shiftKey ||
        event.metaKey ||
        window.windowState === window.STATE_FULLSCREEN ||
        doc.fullscreenElement ||
        doc.pointerLockElement ||
        event.composedTarget?.ownerDocument !== doc
      ) {
        return;
      }
      const pct = Math.max(0, Math.min(100, Services.prefs.getIntPref("zen.view.drag-window-from-content.height-percentage", 5))) / 100;
      if (event.clientY > contentWin.innerHeight * pct) {
        return;
      }
      try {
        if (isBlockedTarget(event)) {
          return;
        }
      } catch (err) {
        noteError("newtab: window drag hit-test", err);
        return;
      }
      [startX, startY] = screenPoint(event);
      thresholdPx =
        window.windowState === window.STATE_MAXIMIZED || root.hasAttribute("tiled")
          ? ZIA_DRAG_SNAPPED_PX
          : ZIA_DRAG_START_PX;
      tracking = true;
      for (const type of ZIA_DRAG_GESTURE_EVENTS) {
        contentWin.addEventListener(type, onGesture, ZIA_DRAG_GESTURE_OPTS);
      }
    };

    contentWin.addEventListener("mousedown", onMouseDown, { mozSystemGroup: true });
    return () => {
      contentWin.removeEventListener("mousedown", onMouseDown, { mozSystemGroup: true });
      reset();
    };
  }

  function isDraggableUrlbarTarget(urlbar, target) {
    if (!target || target.nodeType !== Node.ELEMENT_NODE) {
      return false;
    }
    return (
      target === urlbar ||
      target === gURLBar?.inputField ||
      target.id === "urlbar-input-container" ||
      target.id === "urlbar-input-box" ||
      target.classList?.contains("urlbar-background") ||
      target.classList?.contains("urlbar-input-container") ||
      !!target.closest?.("#zia-url-title, #zia-url-plain")
    );
  }

  // Zia hides #urlbar's background when unfocused, so most of the top bar looks
  // like draggable chrome while #urlbar-input actually sits underneath it.
  // Match ZenLittleWindowChrome: drag >= threshold moves the window, a plain
  // click still focuses the address bar, and focused drags keep text selection.
  function watchUrlbarWindowDrag(urlbar) {
    if (!urlbar) {
      return;
    }
    let tracking = false;
    let dragging = false;
    let startX = 0;
    let startY = 0;
    let thresholdPx = 0;
    let pendingOpen = false;

    const screenPoint = (event) => {
      const dpr = window.devicePixelRatio || 1;
      return [Math.round(event.screenX * dpr), Math.round(event.screenY * dpr)];
    };

    const openUrlbar = (event) => {
      if (gBrowser?.selectedTab) {
        gBrowser.selectedTab.ziaUrlbarTouched = true;
      }
      if (typeof rememberClosedText === "function") {
        rememberClosedText();
      }
      clickedUrlbarAt = Date.now();
      if (gURLBar) {
        // Mark this focus as a direct click on the bar (matching UrlbarInput._on_mousedown),
        // so Zen's default "floating-on-type" behavior expands the bar from the top
        // instead of treating the click like Ctrl+L and floating it in the center.
        gURLBar.focusedViaMousedown = true;
      }
      const cmd = document.getElementById("Browser:OpenLocation");
      if (cmd) {
        cmd.doCommand();
      } else {
        gURLBar?.focus();
        gURLBar?.select();
      }
      // Open the address bar dropdown just like UrlbarInput._on_mousedown.
      try {
        if (gURLBar?.view && !gURLBar.view.isOpen) {
          gURLBar.view.autoOpen({ event, suppressFocusBorder: true });
        }
      } catch {}
    };

    const onGesture = (event) => {
      if (!event.isTrusted) {
        return;
      }
      if (event.type === "mousemove") {
        if (!tracking) {
          return;
        }
        if (!(event.buttons & 1)) {
          reset();
          return;
        }
        if (dragging) {
          event.preventDefault();
          return;
        }
        const [x, y] = screenPoint(event);
        const dpr = window.devicePixelRatio || 1;
        if (Math.hypot(x - startX, y - startY) < thresholdPx * dpr) {
          return;
        }
        dragging = true;
        pendingOpen = false;
        if (window.windowState !== window.STATE_FULLSCREEN) {
          if (Cu.isInAutomation) {
            Services.obs.notifyObservers(window, "zen-window-drag-started");
          } else {
            try {
              getZenDragService()?.beginNativeWindowMove(window);
            } catch (err) {
              noteError("urlbar: window drag", err);
            }
          }
        }
        event.preventDefault();
      } else if (event.type === "mouseup") {
        if (!tracking || event.button !== 0) {
          return;
        }
        const shouldOpen = pendingOpen && !dragging;
        const wasDragging = dragging;
        reset();
        if (wasDragging) {
          event.preventDefault();
          event.preventClickEvent?.();
        } else if (shouldOpen) {
          event.preventDefault();
          openUrlbar(event);
        }
      } else {
        reset();
      }
    };

    const reset = () => {
      tracking = false;
      dragging = false;
      pendingOpen = false;
      for (const type of ZIA_DRAG_GESTURE_EVENTS) {
        window.removeEventListener(type, onGesture, ZIA_DRAG_GESTURE_OPTS);
      }
    };

    const onMouseDown = (event) => {
      if (!event.isTrusted) {
        return;
      }
      if (tracking || dragging) {
        reset();
      }
      if (
        event.button !== 0 ||
        event.buttons !== 1 ||
        event.detail !== 1 ||
        event.defaultPrevented ||
        event.ctrlKey ||
        event.altKey ||
        event.shiftKey ||
        event.metaKey ||
        window.windowState === window.STATE_FULLSCREEN ||
        root.hasAttribute("zen-single-toolbar") ||
        document.getElementById("zen-appcontent-wrapper")?.getAttribute("zia-split") === "true" ||
        gURLBar?.focused ||
        urlbar.hasAttribute("breakout-extend") ||
        urlbar.hasAttribute("zen-floating-urlbar") ||
        !isDraggableUrlbarTarget(urlbar, event.target)
      ) {
        return;
      }
      // Stop UrlbarInput._on_mousedown (bubble phase) from opening the popup
      // or focusing before we know whether this is a click or a window drag.
      event.preventDefault();
      if (event.target === urlbar) {
        event.stopImmediatePropagation();
      } else {
        event.stopPropagation();
      }
      [startX, startY] = screenPoint(event);
      thresholdPx =
        window.windowState === window.STATE_MAXIMIZED || root.hasAttribute("tiled")
          ? ZIA_DRAG_SNAPPED_PX
          : ZIA_DRAG_START_PX;
      tracking = true;
      pendingOpen = true;
      for (const type of ZIA_DRAG_GESTURE_EVENTS) {
        window.addEventListener(type, onGesture, ZIA_DRAG_GESTURE_OPTS);
      }
    };

    urlbar.addEventListener("mousedown", onMouseDown, true);
    window.addEventListener(
      "unload",
      () => {
        urlbar.removeEventListener("mousedown", onMouseDown, true);
        reset();
      },
      { once: true }
    );
  }

  function syncNewTabIcon(browser) {
    if (!browser) {
      return;
    }
    try {
      const tab = gBrowser?.getTabForBrowser?.(browser);
      if (!tab || tab.closing) {
        return;
      }
      if (tab.getAttribute("image") !== ZIA_NEWTAB_ICON_URL) {
        gBrowser.setIcon?.(tab, ZIA_NEWTAB_ICON_URL);
      }
    } catch {}
  }

  function attachZiaNewTabDoc(doc) {
    if (!doc || ZIA_NEWTAB_DOCS.has(doc)) {
      return;
    }
    ZIA_NEWTAB_DOCS.add(doc);
    const embedBrowser = doc.defaultView?.browsingContext?.embedderElement;
    syncNewTabBrowserTransparency(embedBrowser);
    syncNewTabIcon(embedBrowser);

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
        autoFocusZiaNewTab(doc);
        getNewTabQueryDB().catch(() => {});
        const spaceId = newTabSpaceId(doc);
        ZIA_NEWTAB_DOC_SPACE.set(doc, spaceId);
        const [shortcuts, engineName] = await Promise.all([
          loadNewTabShortcuts(spaceId),
          cachedSearchEngineName ? cachedSearchEngineName : refreshSearchEngineName(),
        ]);
        const theme = currentNewTabTheme();
        theme.searchEngineName = engineName;
        const settings = readNewTabSettings(theme.light);
        theme.searchSuggestions = settings.suggestSearches;
        respondToNewTab(doc, id, { theme, shortcuts, settings });
      } else if (type === "getSettings") {
        respondToNewTab(doc, id, { settings: readNewTabSettings() });
      } else if (type === "setSetting") {
        writeNewTabSetting(payload.key, payload.value);
        const settings = readNewTabSettings();
        broadcastNewTabSettings();
        respondToNewTab(doc, id, { settings });
      } else if (type === "openZiaSettings") {
        if (typeof showZiaSettings === "function") {
          showZiaSettings().catch((err) => noteError("newtab: openZiaSettings", err));
        }
        respondToNewTab(doc, id, { ok: true });
      } else if (type === "previewImage") {
        if (typeof openZiaImagePreview === "function") {
          openZiaImagePreview(payload);
        }
        respondToNewTab(doc, id, { ok: true });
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
      } else if (type === "urlbarQuery") {
        const res = await startNativeUrlbarQuery(doc, payload);
        respondToNewTab(doc, id, res);
      } else if (type === "urlbarCancel") {
        cancelNativeUrlbarQuery(doc);
        respondToNewTab(doc, id, { ok: true });
      } else if (type === "urlbarPick") {
        const res = await pickNativeUrlbarResult(doc, payload);
        respondToNewTab(doc, id, res);
      } else if (type === "query") {
        const q = typeof payload.q === "string" ? payload.q.trim() : "";
        const scope = payload.scope || "all";
        const searchPrefs = readNewTabSearchPrefs();
        let items = [];
        if (scope === "tabs") {
          items = searchPrefs.openTabs ? await queryOpenTabs(q, 12, doc) : [];
        } else if (scope === "bookmarks") {
          items = searchPrefs.bookmarks ? await queryBookmarks(q, 12) : [];
        } else if (scope === "history") {
          items = searchPrefs.history ? await queryHistory(q, 12) : [];
        } else if (!q) {
          // Zero-prefix suggestions when the user explicitly clicks / ArrowDowns on an empty box.
          const clip = searchPrefs.clipboard ? queryClipboardUrl() : [];
          const [recent, shortcutItems] = await Promise.all([
            searchPrefs.recentSearches ? queryRecentSearches("", 4) : Promise.resolve([]),
            searchPrefs.shortcuts ? queryShortcuts("", 4, doc) : Promise.resolve([]),
          ]);
          const seen = new Set();
          for (const entry of [...clip, ...recent, ...shortcutItems]) {
            const key = entry.kind === "recent-search" ? `rs:${entry.query.toLowerCase()}` : entry.url || entry.title;
            if (!seen.has(key)) {
              seen.add(key);
              items.push(entry);
            }
          }
          items = items.slice(0, 6);
        } else {
          const [tabs, shortcutItems, bookmarks, history, recent, engines] = await Promise.all([
            searchPrefs.openTabs ? queryOpenTabs(q, 3, doc) : Promise.resolve([]),
            searchPrefs.shortcuts ? queryShortcuts(q, 3, doc) : Promise.resolve([]),
            searchPrefs.bookmarks ? queryBookmarks(q, 3) : Promise.resolve([]),
            searchPrefs.history ? queryHistory(q, 4) : Promise.resolve([]),
            searchPrefs.recentSearches ? queryRecentSearches(q, 3) : Promise.resolve([]),
            searchPrefs.searchEngines ? querySearchEngines(q, 2) : Promise.resolve([]),
          ]);
          const seen = new Set();
          for (const entry of [...engines, ...tabs, ...shortcutItems, ...bookmarks, ...history, ...recent]) {
            const key =
              entry.kind === "recent-search"
                ? `rs:${entry.query.toLowerCase()}`
                : entry.kind === "engine"
                  ? `eng:${entry.engineName}:${entry.query}`
                  : entry.url || entry.title;
            if (!seen.has(key)) {
              seen.add(key);
              items.push(entry);
            }
          }
          items = items.slice(0, 8);
        }
        respondToNewTab(doc, id, { items, searchPrefs });
      } else if (type === "searchSuggestions") {
        const q = typeof payload.q === "string" ? payload.q.trim() : "";
        const limit = typeof payload.limit === "number" && payload.limit > 0 ? Math.min(payload.limit, 10) : 6;
        const items = q ? await queryRemoteSearchSuggestions(doc, q, limit) : [];
        respondToNewTab(doc, id, { items });
      } else if (type === "stopSearchSuggestions") {
        stopNewTabSearchSuggestions(doc);
        respondToNewTab(doc, id, { ok: true });
      } else if (type === "navigate") {
        navigateFromNewTab(doc, payload.url, !!payload.newTab);
        respondToNewTab(doc, id, { ok: true });
      } else if (type === "search") {
        await searchFromNewTab(doc, payload.query, !!payload.newTab, payload.engineName || null);
        respondToNewTab(doc, id, { ok: true });
      } else if (type === "siteSearch") {
        let ok = false;
        try {
          const mods = await getNativeUrlbarModules();
          const site = payload?.siteId ? mods?.ZenSiteSearch?.getById?.(payload.siteId) : null;
          if (site) {
            const url = mods.ZenSiteSearch.urlFor(site, String(payload.query || "").trim());
            if (url) {
              navigateFromNewTab(doc, url, !!payload.newTab);
              ok = true;
            }
          }
        } catch {}
        if (!ok && payload?.query) {
          await searchFromNewTab(doc, payload.query, !!payload.newTab, null);
          ok = true;
        }
        respondToNewTab(doc, id, { ok });
      } else if (type === "imageSearch") {
        respondToNewTab(doc, id, { ok: imageSearchFromNewTab(doc, payload, !!payload.newTab) });
      } else if (type === "warmChatAgent") {
        if (typeof warmZiaChatAgent === "function") {
          warmZiaChatAgent();
        }
        respondToNewTab(doc, id, { ok: true });
      } else if (type === "prepareChatHandoff") {
        const res =
          typeof prepareNewTabChatHandoff === "function"
            ? prepareNewTabChatHandoff(doc, payload)
            : { ok: false };
        respondToNewTab(doc, id, res);
      } else if (type === "commitChatHandoff") {
        const res =
          typeof commitNewTabChatHandoff === "function"
            ? commitNewTabChatHandoff(doc, payload)
            : { ok: false };
        respondToNewTab(doc, id, res);
      } else if (type === "cancelChatHandoff") {
        if (typeof cancelNewTabChatHandoff === "function") {
          cancelNewTabChatHandoff(payload?.handoffId, doc);
        }
        respondToNewTab(doc, id, { ok: true });
      } else if (type === "switchToTab") {
        respondToNewTab(doc, id, { ok: switchToTabFromNewTab(payload.tabKey, payload.browserId) });
      }
    };

    const detachWindowDrag = attachNewTabWindowDrag(doc);
    const detach = () => {
      if (typeof cancelNewTabChatHandoff === "function") {
        cancelNewTabChatHandoff(null, doc);
      }
      destroyNewTabUrlbarSession(doc);
      stopNewTabSearchSuggestions(doc);
      ZIA_NEWTAB_SUGGEST_CTRLS.delete(doc);
      ZIA_NEWTAB_DOCS.delete(doc);
      doc.removeEventListener("ZiaNewTab:Request", onRequest);
      detachWindowDrag();
    };
    doc.addEventListener("ZiaNewTab:Request", onRequest);
    doc.defaultView?.addEventListener("pagehide", detach, { once: true });
    const initialTheme = currentNewTabTheme();
    if (cachedSearchEngineName) {
      initialTheme.searchEngineName = cachedSearchEngineName;
    }
    pushThemeToNewTab(doc, initialTheme);
    const spaceId = newTabSpaceId(doc);
    ZIA_NEWTAB_DOC_SPACE.set(doc, spaceId);
    if (ZIA_NEWTAB_SHORTCUTS_CACHE.has(spaceId)) {
      pushShortcutsToNewTab(doc, ZIA_NEWTAB_SHORTCUTS_CACHE.get(spaceId));
    }
  }

  function focusZiaNewTabInput(browser) {
    const doc = browser?.contentDocument;
    if (doc && isZiaNewTab(doc.documentURI)) {
      try {
        doc.dispatchEvent(new doc.defaultView.CustomEvent("ZiaNewTab:Focus"));
        return true;
      } catch {
        // ignore
      }
    }
    return false;
  }

  function autoFocusZiaNewTab(doc) {
    if (!doc || ZIA_NEWTAB_AUTOFOCUSED.has(doc) || !newTabDiaPageEnabled() || focusAddressBarOnNewTab()) {
      return false;
    }
    const browser = doc.defaultView?.browsingContext?.embedderElement;
    const tab = browser ? gBrowser?.getTabForBrowser?.(browser) : null;
    if (!tab || gBrowser.selectedTab !== tab || tab.ziaTypedInPage || tab.ziaUrlbarTouched || typedInUrlbar(browser)) {
      return false;
    }
    ZIA_NEWTAB_AUTOFOCUSED.add(doc);
    try {
      if (gURLBar?.focused) {
        gURLBar.view?.close();
        gURLBar.blur();
      }
      browser.focus();
      focusZiaNewTabInput(browser);
      return true;
    } catch {
      return false;
    }
  }

  function installZiaNewTabPreloading() {
    try {
      const { NewTabPagePreloading } = ChromeUtils.importESModule(
        "moz-src:///browser/components/tabbrowser/NewTabPagePreloading.sys.mjs"
      );
      const { AboutNewTab } = ChromeUtils.importESModule("resource:///modules/AboutNewTab.sys.mjs");
      const { PrivateBrowsingUtils } = ChromeUtils.importESModule("resource://gre/modules/PrivateBrowsingUtils.sys.mjs");
      if (!NewTabPagePreloading.__ziaEnabledPatched) {
        const desc = Object.getOwnPropertyDescriptor(NewTabPagePreloading, "enabled");
        if (desc?.configurable && typeof desc.get === "function") {
          const origGet = desc.get;
          Object.defineProperty(NewTabPagePreloading, "enabled", {
            configurable: true,
            enumerable: desc.enumerable ?? true,
            get() {
              if (origGet.call(this)) {
                return true;
              }
              return !!(
                this.prefEnabled &&
                this.newTabEnabled &&
                newTabDiaPageEnabled() &&
                AboutNewTab.newTabURL === ZIA_NEWTAB_URL
              );
            },
          });
          NewTabPagePreloading.__ziaEnabledPatched = true;
        }
      }
      if (!NewTabPagePreloading.__ziaCreatePatched && typeof NewTabPagePreloading.maybeCreatePreloadedBrowser === "function") {
        const origCreate = NewTabPagePreloading.maybeCreatePreloadedBrowser.bind(NewTabPagePreloading);
        NewTabPagePreloading.maybeCreatePreloadedBrowser = function (win) {
          const res = origCreate(win);
          try {
            const pre = win?.gBrowser?.preloadedBrowser;
            if (
              pre &&
              !PrivateBrowsingUtils.isWindowPrivate(win) &&
              newTabDiaPageEnabled() &&
              !focusAddressBarOnNewTab() &&
              isZiaNewTab(win.BROWSER_NEW_TAB_URL)
            ) {
              const st = win.gURLBar?.getBrowserState?.(pre);
              if (st) {
                st.urlbarFocused = false;
              }
              syncNewTabBrowserTransparency(pre, ZIA_NEWTAB_URL);
            }
          } catch {}
          return res;
        };
        NewTabPagePreloading.__ziaCreatePatched = true;
      }
      // Tabbrowser.#createBrowserForTab skips preloading when userContextId > 0, which
      // would disable preloading on container-backed workspaces. Keep one warm
      // container-matched preloaded browser and swap its docShell into the new tab's
      // browser (created with skipLoad: true) so originAttributes.userContextId stays exact.
      let containerPreload = null;
      const dropContainerPreload = () => {
        if (!containerPreload) {
          return;
        }
        const { browser } = containerPreload;
        containerPreload = null;
        try {
          gBrowser.getPanel(browser)?.remove();
        } catch {}
      };
      const ensureContainerPreload = (ctx) => {
        if (
          !(ctx > 0) ||
          window.closed ||
          !newTabDiaPageEnabled() ||
          PrivateBrowsingUtils.isWindowPrivate(window)
        ) {
          dropContainerPreload();
          return;
        }
        if (containerPreload?.userContextId === ctx && containerPreload.browser?.isConnected) {
          return;
        }
        dropContainerPreload();
        try {
          const remoteType = ChromeUtils.predictRemoteTypeForURI(ZIA_NEWTAB_URL, {
            window,
            userContextId: ctx,
          });
          const browser = gBrowser.createBrowser({
            isPreloadBrowser: true,
            remoteType,
            userContextId: ctx,
          });
          const panel = gBrowser.getPanel(browser);
          gBrowser.tabpanels.appendChild(panel);
          const uri = Services.io.newURI(ZIA_NEWTAB_URL);
          browser.loadURI(uri, {
            triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal(),
          });
          browser.docShellIsActive = false;
          syncNewTabBrowserTransparency(browser, ZIA_NEWTAB_URL);
          if (!focusAddressBarOnNewTab()) {
            const st = window.gURLBar?.getBrowserState?.(browser);
            if (st) {
              st.urlbarFocused = false;
            }
          }
          containerPreload = { browser, userContextId: ctx };
        } catch (err) {
          noteError("newtab: container preload", err);
          dropContainerPreload();
        }
      };
      let onConsumed = null;
      if (!gBrowser.__ziaPreloadContainerPatched && typeof gBrowser.addTab === "function") {
        const origAddTab = gBrowser.addTab.bind(gBrowser);
        gBrowser.addTab = function (uriString, options) {
          const rawCtx = options?.userContextId;
          const activeWsCtx = Number(window.gZenWorkspaces?.getActiveWorkspaceFromCache?.()?.containerTabId || 0);
          const ctx = rawCtx !== undefined && rawCtx !== null ? Number(rawCtx) : activeWsCtx;
          if (
            ctx > 0 &&
            containerPreload?.userContextId === ctx &&
            containerPreload.browser?.isConnected &&
            isZiaNewTab(containerPreload.browser.currentURI?.spec) &&
            newTabDiaPageEnabled() &&
            !PrivateBrowsingUtils.isWindowPrivate(window) &&
            (uriString === ZIA_NEWTAB_URL || uriString === window.BROWSER_NEW_TAB_URL) &&
            !options?.skipLoad
          ) {
            const pre = containerPreload.browser;
            containerPreload = null;
            // Hand the preloaded browser straight to Tabbrowser.#createBrowserForTab
            // so tab listeners, #tabForBrowser, permanentKey, and tabpanels stay
            // natively wired (swapBrowsers strands the new tab's progress listener
            // on the discarded browser, making the tab throw NS_ERROR_FAILURE on close).
            const origCreateBrowser = gBrowser.createBrowser;
            let usedPreload = false;
            gBrowser.createBrowser = function (createOpts) {
              gBrowser.createBrowser = origCreateBrowser;
              if (
                Number(createOpts?.userContextId || 0) === ctx &&
                !createOpts?.uriIsAboutBlank &&
                !createOpts?._forZenEmptyTab &&
                pre?.isConnected
              ) {
                usedPreload = true;
                pre.removeAttribute("preloadedState");
                pre.setAttribute("autocompletepopup", "PopupAutoComplete");
                pre.setAttribute("usercontextid", String(ctx));
                return pre;
              }
              return origCreateBrowser.call(this, createOpts);
            };
            let tab = null;
            try {
              tab = origAddTab(ZIA_NEWTAB_URL, { ...options, userContextId: ctx, skipLoad: true });
            } finally {
              gBrowser.createBrowser = origCreateBrowser;
            }
            if (!usedPreload) {
              try {
                gBrowser.getPanel(pre)?.remove();
              } catch {}
              if (tab?.linkedBrowser) {
                tab.linkedBrowser.loadURI(Services.io.newURI(ZIA_NEWTAB_URL), {
                  triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal(),
                });
              }
            } else if (tab?.linkedBrowser) {
              const doc = tab.linkedBrowser.contentDocument;
              if (doc && isZiaNewTab(doc.documentURI)) {
                attachZiaNewTabDoc(doc);
                syncNewTabIcon(tab.linkedBrowser);
                if (!focusAddressBarOnNewTab()) {
                  const st = window.gURLBar?.getBrowserState?.(tab.linkedBrowser);
                  if (st) {
                    st.urlbarFocused = false;
                  }
                }
                if (gBrowser.selectedTab === tab) {
                  autoFocusZiaNewTab(doc);
                }
              }
            }
            onConsumed?.();
            return tab;
          }
          return origAddTab(uriString, options);
        };
        gBrowser.__ziaPreloadContainerPatched = true;
      }
      return {
        NewTabPagePreloading,
        PrivateBrowsingUtils,
        ensureContainerPreload,
        dropContainerPreload,
        setOnConsumed(fn) {
          onConsumed = fn;
        },
      };
    } catch (err) {
      noteError("newtab: preloading", err);
      return null;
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

    const preload = installZiaNewTabPreloading();
    let replenishTimer = 0;
    const schedulePreload = (delay = 120) => {
      if (!preload || window.closed || !newTabDiaPageEnabled() || preload.PrivateBrowsingUtils.isWindowPrivate(window)) {
        return;
      }
      clearTimeout(replenishTimer);
      replenishTimer = setTimeout(() => {
        replenishTimer = 0;
        if (window.closed || !newTabDiaPageEnabled()) {
          return;
        }
        try {
          const wsCtx = Number(window.gZenWorkspaces?.getActiveWorkspaceFromCache?.()?.containerTabId || 0);
          if (wsCtx > 0) {
            preload.ensureContainerPreload(wsCtx);
          } else {
            preload.dropContainerPreload();
            const existing = gBrowser.preloadedBrowser;
            if (existing && !isZiaNewTab(existing.currentURI?.spec)) {
              preload.NewTabPagePreloading.removePreloadedBrowser(window);
            }
            preload.NewTabPagePreloading.maybeCreatePreloadedBrowser(window);
          }
        } catch {}
      }, delay);
    };
    preload?.setOnConsumed?.(() => schedulePreload(120));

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

    const onTabSelect = (event) => {
      const tab = event?.target;
      const browser = tab?.linkedBrowser;
      syncNewTabBrowserTransparency(browser);
      const doc = browser?.contentDocument;
      if (!doc || !isZiaNewTab(doc.documentURI)) {
        return;
      }
      attachZiaNewTabDoc(doc);
      syncNewTabIcon(browser);
      const spaceId = newTabSpaceId(doc);
      if (ZIA_NEWTAB_DOC_SPACE.get(doc) !== spaceId) {
        ZIA_NEWTAB_DOC_SPACE.set(doc, spaceId);
        const theme = currentNewTabTheme();
        if (cachedSearchEngineName) {
          theme.searchEngineName = cachedSearchEngineName;
        }
        pushThemeToNewTab(doc, theme);
        if (ZIA_NEWTAB_SHORTCUTS_CACHE.has(spaceId)) {
          pushShortcutsToNewTab(doc, ZIA_NEWTAB_SHORTCUTS_CACHE.get(spaceId));
        } else {
          loadNewTabShortcuts(spaceId).then((shortcuts) => {
            if (ZIA_NEWTAB_DOCS.has(doc) && ZIA_NEWTAB_DOC_SPACE.get(doc) === spaceId) {
              pushShortcutsToNewTab(doc, shortcuts);
            }
          });
        }
      }
      autoFocusZiaNewTab(doc);
      schedulePreload(120);
    };
    gBrowser.tabContainer.addEventListener("TabSelect", onTabSelect);

    let themeFrame = 0;
    const scheduleTheme = () => {
      if ((!ZIA_NEWTAB_DOCS.size && !ZIA_CHAT_DOCS?.size) || themeFrame) {
        return;
      }
      if (gBrowser.tabpanels?.hasAttribute("zen-split-resizing")) {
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
    const onWsUiUpdate = () => {
      scheduleTheme();
      schedulePreload(120);
      if (newTabDiaPageEnabled()) {
        const activeSpace = newTabSpaceId(null);
        if (!ZIA_NEWTAB_SHORTCUTS_CACHE.has(activeSpace)) {
          loadNewTabShortcuts(activeSpace).catch(() => {});
        }
      }
    };
    window.addEventListener("ZenWorkspacesUIUpdate", onWsUiUpdate);
    watchPrefs("zen.workspaces.active", onWsUiUpdate);
    watchPrefs(ZIA_NEWTAB_PREF, () => {
      scheduleTheme();
      applyNewTabPage();
    });
    watchPrefs(
      [
        ZIA_NEWTAB_TRANSPARENCY_PREF,
        ZIA_NEWTAB_SWEEP_PREF,
        ZIA_NEWTAB_LOGO_GLOW_PREF,
        ZIA_NEWTAB_SITE_BTN_STYLE_PREF,
        ZIA_NEWTAB_SHOW_SHORTCUTS_PREF,
        "zia.newtab.focus-address-bar",
        "zen.workspaces.continue-where-left-off",
        "browser.urlbar.suggest.searches",
        "browser.search.suggest.enabled",
        "browser.urlbar.suggest.openpage",
        "browser.urlbar.suggest.bookmark",
        "browser.urlbar.suggest.history",
        "browser.urlbar.autoFill",
        "browser.urlbar.suggest.recentsearches",
        ZIA_CHAT_PROVIDER_PREF,
        ZIA_CHAT_NEWTAB_ASK_PREF,
      ],
      () => {
        if (ZIA_NEWTAB_DOCS.size) {
          broadcastNewTabSettings();
        } else {
          applyNewTabToolbarColor();
        }
      }
    );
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
        if (isZiaNewTab(location)) {
          syncNewTabIcon(browser);
        }
        if (browser === gBrowser?.selectedBrowser) {
          applyNewTabToolbarColor();
        }
      },
    };
    gBrowser.addTabsProgressListener(transparencyListener);
    const syncChatWrapperFlag = () => {
      const wrapper = document.getElementById("zen-appcontent-wrapper");
      const browser = gBrowser?.selectedBrowser;
      if (wrapper) {
        const onChat = !!browser && typeof isZiaChat === "function" && isZiaChat(browser.currentURI);
        if (onChat) {
          wrapper.setAttribute("zia-on-chat", "true");
        } else {
          wrapper.removeAttribute("zia-on-chat");
        }
      }
    };
    gBrowser.tabContainer.addEventListener("TabSelect", syncChatWrapperFlag);
    syncChatWrapperFlag();

    // Attach to any Zia new tab already loaded in this window
    for (const tab of gBrowser.tabs || []) {
      const browser = tab.linkedBrowser;
      syncNewTabBrowserTransparency(browser);
      const doc = browser?.contentDocument;
      if (doc && isZiaNewTab(doc.documentURI)) {
        attachZiaNewTabDoc(doc);
        syncNewTabIcon(browser);
      }
    }
    applyNewTabToolbarColor();
    if (newTabDiaPageEnabled()) {
      const activeSpace = newTabSpaceId(null);
      loadNewTabShortcuts(activeSpace).catch(() => {});
      refreshSearchEngineName().catch(() => {});
      schedulePreload(0);
    }

    window.addEventListener(
      "unload",
      () => {
        clearTimeout(replenishTimer);
        preload?.dropContainerPreload?.();
        gBrowser.tabContainer.removeEventListener("TabSelect", onTabSelect);
        gBrowser.removeTabsProgressListener(transparencyListener);
        Services.obs.removeObserver(onDocument, "document-element-inserted");
        Services.obs.removeObserver(onSearchEngineModified, "browser-search-engine-modified");
        window.removeEventListener("ZenWorkspacesUIUpdate", onWsUiUpdate);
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
        for (const doc of [...ZIA_NEWTAB_DOCS]) {
          destroyNewTabUrlbarSession(doc);
        }
        ZIA_NEWTAB_DOCS.clear();
      },
      { once: true }
    );
  }
