  function searchEngineHomePage(engine) {
    try {
      if (engine.searchForm) {
        return engine.searchForm;
      }
    } catch (err) {
      noteError("new tabs: searchEngineHomePage", err);
    }
    try {
      const prePath = engine.getSubmission("zia").uri.prePath;
      return prePath ? `${prePath}/` : null;
    } catch (err) {
      return null;
    }
  }

  let searchHomeUrl = null;
  // the address Zia itself made the new tab page, so it only ever undoes
  // its own: a new tab page an extension set is left as it is
  let ziaNewTabUrl = null;

  // An extension's new tab page (Yet another speed dial and the like), if
  // one is in charge, put back after Zia's own is undone
  async function restoreExtensionNewTab(AboutNewTabModule) {
    try {
      const { ExtensionSettingsStore } = ChromeUtils.importESModule("resource://gre/modules/ExtensionSettingsStore.sys.mjs");
      await ExtensionSettingsStore.initialize();
      const setting = ExtensionSettingsStore.getSetting("url_overrides", "newTabURL");
      if (setting?.value) {
        AboutNewTabModule.newTabURL = setting.value;
      }
    } catch (err) {
      noteError("new tabs: restoreExtensionNewTab", err);
    }
  }

  const aboutNewTab = () => window.AboutNewTab || ChromeUtils.importESModule("resource:///modules/AboutNewTab.sys.mjs").AboutNewTab;

  // the new tab page as it is now: Zia's, an extension's, or Zen's own
  function currentNewTabUrl() {
    try {
      return aboutNewTab().newTabURL || "about:newtab";
    } catch (err) {
      return "about:newtab";
    }
  }

  // Firefox marks a new tab page an extension sets, kept over restarts, so it's known
  // before the extension itself is back
  const EXTENSION_NEW_TAB_PREF = "browser.newtab.extensionControlled";

  // Zia's search page, unless an extension has a new tab page of its own: that comes
  // first, as whoever added it wants it. Replaced by Zia's, the extension looked broken,
  // and only on some starts, as the two raced (#543).
  // Only with real new tabs: Zen hands Cmd/Ctrl+T to a tab, not its floating address bar,
  // whenever the new tab page is someone else's, and Zia's search page counts (#618).
  function newTabSearchEnabled() {
    return (
      Services.prefs.getBoolPref("zia.newtab.real-tab", true) &&
      Services.prefs.getBoolPref("zia.newtab.search-engine", true) &&
      !Services.prefs.getBoolPref(EXTENSION_NEW_TAB_PREF, false)
    );
  }

  async function applyNewTabPage() {
    try {
      const AboutNewTabModule = aboutNewTab();
      if (newTabDiaPageEnabled()) {
        searchHomeUrl = null;
        try {
          AboutNewTabModule.newTabURL = ZIA_NEWTAB_URL;
          ziaNewTabUrl = ZIA_NEWTAB_URL;
        } catch (err) {
          noteError("new tabs: applyNewTabPage (zia)", err);
        }
        return;
      }
      if (!newTabSearchEnabled()) {
        searchHomeUrl = null;
        // only Zia's own page is undone (turned off, or an extension taking over, while
        // running); one an extension set stays, and is put back if Zia had replaced it
        if (ziaNewTabUrl && AboutNewTabModule.newTabURL === ziaNewTabUrl) {
          AboutNewTabModule.resetNewTabURL();
          await restoreExtensionNewTab(AboutNewTabModule);
        }
        ziaNewTabUrl = null;
        return;
      }

      const search =
        Services.search ||
        ChromeUtils.importESModule("moz-src:///toolkit/components/search/SearchService.sys.mjs").SearchService;
      await search.init();
      const engine = await search.getDefault();
      searchHomeUrl = (engine && searchEngineHomePage(engine)) || null;
      if (!searchHomeUrl) {
        console.warn("[Zia] Couldn't find the search engine's home page; keeping Zen's new tab page.");
        return;
      }
      try {
        AboutNewTabModule.newTabURL = searchHomeUrl;
        ziaNewTabUrl = searchHomeUrl;
      } catch (err) {
        noteError("new tabs: applyNewTabPage", err);
      }
    } catch (err) {
      console.error("[Zia] Could not set the new tab page:", err);
    }
  }

  function redirectBlankNewTab(browser, location, flags) {
    if (flags & Ci.nsIWebProgressListener.LOCATION_CHANGE_SAME_DOCUMENT) {
      return;
    }
    const spec = location?.spec;
    if (newTabDiaPageEnabled() && (spec === "about:newtab" || spec === "about:home")) {
      try {
        browser.loadURI(Services.io.newURI(ZIA_NEWTAB_URL), {
          triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal(),
          loadFlags: Ci.nsIWebNavigation.LOAD_FLAGS_REPLACE_HISTORY,
        });
      } catch (err) {
        console.error("[Zia] Could not open Zia's new tab page:", err);
      }
      return;
    }
    if (!searchHomeUrl || !newTabSearchEnabled()) {
      return;
    }
    if (spec !== "about:newtab") {
      return;
    }
    try {
      browser.loadURI(Services.io.newURI(searchHomeUrl), {
        triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal(),
        loadFlags: Ci.nsIWebNavigation.LOAD_FLAGS_REPLACE_HISTORY,
      });
    } catch (err) {
      console.error("[Zia] Could not open the search page in the new tab:", err);
    }
  }

  // Optional: Cmd/Ctrl+T leaves the address bar ready to type in, with the
  // search page showing behind it (off: the page's own search box)
  const focusAddressBarOnNewTab = () => Services.prefs.getBoolPref("zia.newtab.focus-address-bar", false);

  function keepNewTabUrlbar(tab) {
    const focus = () => {
      if (gBrowser.selectedTab !== tab || tab.ziaTypedInPage) {
        return;
      }
      if (compactToolbarHidden()) {
        floatUrlbar();
        return;
      }
      if (!gURLBar.focused) {
        gURLBar.focus();
        gURLBar.select();
      }
    };
    // the search page loading after can pull focus to its own box: put it
    // back, until something's been typed or clicked in the page
    tab.ziaBlankAddress = true;
    tab.linkedBrowser?.addEventListener("mousedown", () => (tab.ziaTypedInPage = true), { once: true });
    requestAnimationFrame(focus);
    for (const ms of [250, 700, 1500]) {
      setTimeout(() => {
        if (document.activeElement === tab.linkedBrowser) {
          focus();
        }
      }, ms);
    }
  }

  // The search page arriving in a new tab put its address in the address
  // bar, already open to type in, so it had to be deleted first (Zen 1.23
  // writes a page's address in as it loads, even with the bar in use). It's
  // kept empty instead, until something's typed there or in the page.
  function isSearchHome(uri) {
    try {
      const home = Services.io.newURI(searchHomeUrl);
      return uri.prePath === home.prePath && uri.filePath === home.filePath;
    } catch (err) {
      return false;
    }
  }

  // Typing in the address bar, told apart from the address a new tab opens: Firefox keeps that
  // in the browser as if typed until the page arrives, so the bar marks it typed too, and it was
  // taken for typing, the search page's address never cleared and the cursor never let go (#518)
  function typedInUrlbar(browser) {
    if (!gURLBar?.valueIsTyped || !gURLBar.value) {
      return false;
    }
    try {
      const uri = Services.io.newURI(browser?.userTypedValue);
      return !isSearchHome(uri) && !isZiaNewTab(uri) && uri.spec !== currentNewTabUrl();
    } catch (err) {
      return true;
    }
  }

  function clearNewTabAddress(browser, tab, uri) {
    const clear = () => {
      if (gBrowser.selectedTab !== tab || tab.ziaTypedInPage || !tab.ziaBlankAddress) {
        return;
      }
      if (typedInUrlbar(browser)) {
        tab.ziaBlankAddress = false;
        return;
      }
      browser.userTypedValue = "";
      gURLBar.value = "";
    };
    clear();
    requestAnimationFrame(clear);
  }

  function keepNewTabAddressEmpty(browser, location) {
    const tab = gBrowser.getTabForBrowser?.(browser);
    if (!tab?.ziaBlankAddress || (!searchHomeUrl && !newTabDiaPageEnabled()) || !location) {
      return;
    }
    if (tab.ziaTypedInPage || location.spec === "about:newtab" || location.spec === "about:blank") {
      return;
    }
    // (the search page or Zia's new tab page itself: a search from it, or
    // anywhere else, shows its address as usual from then on)
    if (!isSearchHome(location) && !isZiaNewTab(location)) {
      tab.ziaBlankAddress = false;
      return;
    }
    clearNewTabAddress(browser, tab, location);
  }

  // Firefox shows the address a new tab is loading as soon as the load
  // starts, so the search page's sat in the bar until it arrived, a second
  // or two on a slow connection: it's cleared from the start of the load
  function blankLoadingNewTabAddress(browser, request) {
    const tab = gBrowser.getTabForBrowser?.(browser);
    if (!tab?.ziaBlankAddress || tab.ziaTypedInPage || (!searchHomeUrl && !newTabDiaPageEnabled())) {
      return;
    }
    let uri = null;
    try {
      uri = request?.QueryInterface(Ci.nsIChannel).originalURI;
    } catch (err) {
      return;
    }
    if (uri && (isSearchHome(uri) || isZiaNewTab(uri))) {
      clearNewTabAddress(browser, tab, uri);
    }
  }

  // Compact mode with Zen's top toolbar hidden: Zen brings the toolbar out while
  // the address bar has the cursor, so a new tab's, ready to type in, held it out
  // till the tab was left
  function compactToolbarHidden() {
    return (
      root.getAttribute("zen-compact-mode") === "true" &&
      root.getAttribute("zen-single-toolbar") !== "true" &&
      root.getAttribute("zia-urlbar-position") !== "bottom" &&
      Services.prefs.getBoolPref("zen.view.compact.hide-toolbar", false)
    );
  }

  // ...so there it opens floating over the new tab, as Zen's own new tab does,
  // and the toolbar stays hidden (16-compact-mode.css). (Zen's way in: an empty
  // search, which opens the bar's list.)
  function floatUrlbar() {
    try {
      if (!gURLBar.focused || !gURLBar.hasAttribute("breakout-extend")) {
        gURLBar.search("");
      }
    } catch (err) {
      noteError("new tabs: floatUrlbar", err);
    }
  }

  function floatNewTabUrlbar(tab) {
    requestAnimationFrame(() => {
      if (gBrowser.selectedTab === tab && gURLBar.focused && !gURLBar.value) {
        floatUrlbar();
      }
    });
  }

  // A new tab's address bar, empty and with the cursor in it as Firefox leaves it, is let
  // go of unless "New tabs start in the address bar" is on: the page has the typing (its
  // own search box). For any new tab page, an extension's or Zen's as well as the search
  // engine's: left with the cursor, Zen floated the bar over the middle of the page,
  // the toolbar's address field left empty.
  function closeNewTabUrlbar(tab) {
    if (focusAddressBarOnNewTab()) {
      if ((searchHomeUrl && newTabSearchEnabled()) || newTabDiaPageEnabled()) {
        keepNewTabUrlbar(tab);
      } else if (compactToolbarHidden()) {
        floatNewTabUrlbar(tab);
      }
      return;
    }
    if (newTabDiaPageEnabled()) {
      tab.ziaBlankAddress = true;
    }
    let touched = false;
    const touch = () => {
      touched = true;
      tab.ziaUrlbarTouched = true;
    };
    gURLBar?.textbox?.addEventListener("mousedown", touch, { once: true });
    gURLBar?.inputField?.addEventListener("input", touch, { once: true });
    const letGo = () => {
      try {
        // (typed in, it stays; the new tab page's own address, written in as it loads, doesn't keep it)
        if (touched || tab.ziaUrlbarTouched || typedInUrlbar(tab.linkedBrowser) || gBrowser.selectedTab !== tab) {
          return;
        }
        if (gURLBar?.focused) {
          gURLBar.view?.close();
          gURLBar.blur();
          gBrowser.selectedBrowser?.focus();
          if (newTabDiaPageEnabled() && focusZiaNewTabInput(tab.linkedBrowser)) {
            const doc = tab.linkedBrowser?.contentDocument;
            if (doc) {
              ZIA_NEWTAB_AUTOFOCUSED.add(doc);
            }
          }
          return;
        }
        if (newTabDiaPageEnabled()) {
          const doc = tab.linkedBrowser?.contentDocument;
          if (doc && isZiaNewTab(doc.documentURI) && !ZIA_NEWTAB_AUTOFOCUSED.has(doc) && !tab.ziaTypedInPage) {
            tab.linkedBrowser?.focus();
            if (focusZiaNewTabInput(tab.linkedBrowser)) {
              ZIA_NEWTAB_AUTOFOCUSED.add(doc);
            }
          }
        }
      } catch (err) {
        noteError("new tabs: closeNewTabUrlbar", err);
      }
    };
    requestAnimationFrame(letGo);
    // (an extension's page, arriving, can put the cursor back in the bar)
    for (const ms of [250, 700]) {
      setTimeout(letGo, ms);
    }
    setTimeout(() => {
      gURLBar?.textbox?.removeEventListener("mousedown", touch);
      gURLBar?.inputField?.removeEventListener("input", touch);
    }, 800);
  }

  const NEW_TAB_BUTTON_SELECTOR = "#tabs-newtab-button, #vertical-tabs-newtab-button, #new-tab-button";

  function focusCurrentNewTabSearch() {
    const tab = gBrowser?.selectedTab;
    const browser = tab?.linkedBrowser;
    if (!tab || !browser || tab.hasAttribute("zen-empty-tab")) {
      return false;
    }
    const uri = browser.currentURI;
    const spec = uri?.spec || "";
    const isZia = isZiaNewTab(spec);
    const isBuiltinNewTab = spec === "about:newtab" || spec === "about:home";
    const isSearchPage = !!(searchHomeUrl && newTabSearchEnabled() && isSearchHome(uri));
    if (!isZia && !isBuiltinNewTab && !isSearchPage) {
      return false;
    }
    try {
      const useUrlbar =
        focusAddressBarOnNewTab() ||
        (!isZia && !(isBuiltinNewTab && newTabDiaPageEnabled()));
      if (useUrlbar) {
        if (compactToolbarHidden()) {
          floatUrlbar();
        } else {
          gURLBar.focus();
          gURLBar.select();
        }
        return true;
      }
      if (gURLBar?.focused) {
        gURLBar.view?.close();
        gURLBar.blur();
      }
      browser.focus();
      if (isZia) {
        focusZiaNewTabInput(browser);
      }
      return true;
    } catch (err) {
      noteError("new tabs: focusCurrentNewTabSearch", err);
      return false;
    }
  }

  function onNewTabButtonCommand(event) {
    let source = event;
    while (source?.sourceEvent) {
      source = source.sourceEvent;
    }
    if (!source?.target?.closest?.(NEW_TAB_BUTTON_SELECTOR)) {
      return;
    }
    if (source.button > 0 || source.ctrlKey || source.metaKey || source.shiftKey || source.altKey) {
      return;
    }
    if (focusCurrentNewTabSearch()) {
      event.preventDefault();
      event.stopPropagation();
    }
  }

  function watchNewTabPage() {
    applyNewTabPage();
    gBrowser.tabContainer.addEventListener("TabOpen", (event) => closeNewTabUrlbar(event.target));
    const cmdNewTab = document.getElementById("cmd_newNavigatorTab");
    cmdNewTab?.addEventListener("command", onNewTabButtonCommand, true);
    Services.obs.addObserver(applyNewTabPage, "browser-search-engine-modified");
    // (and back to Zia's once the extension's gone or switched off)
    watchPrefs(["zia.newtab.real-tab", "zia.newtab.search-engine", EXTENSION_NEW_TAB_PREF], applyNewTabPage);
    window.addEventListener("unload", () => {
      cmdNewTab?.removeEventListener("command", onNewTabButtonCommand, true);
      Services.obs.removeObserver(applyNewTabPage, "browser-search-engine-modified");
    });
  }

