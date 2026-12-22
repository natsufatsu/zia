  function applyZenDefaults() {
    const defaults = Services.prefs.getDefaultBranch("");
    const set = (name, value) => {
      try {
        if (defaults.getPrefType(name) === Services.prefs.PREF_BOOL && defaults.getBoolPref(name) === value) {
          return;
        }
        defaults.setBoolPref(name, value);
      } catch (err) {
        console.error(`[Zia] Could not set default for ${name}:`, err);
      }
    };
    const clearIfSet = (name) => {
      try {
        if (Services.prefs.prefHasUserValue(name)) {
          Services.prefs.clearUserPref(name);
        }
      } catch (err) {
        noteError(`zen defaults: ${name}`, err);
      }
    };
    // The icon names cached for the Phosphor icons (before 2.42.0) aren't
    // used any more; the Tabler ones have their own file.
    IOUtils.remove(PathUtils.join(PathUtils.profileDir, "zia-icon-vectors.json"), { ignoreAbsent: true }).catch(() => {});
    set("zen.widget.mac.mono-window-controls", false);
    set("zen.urlbar.replace-newtab", !Services.prefs.getBoolPref("zia.newtab.real-tab", true));
    // (Zia's "Real new tabs" decides, over a value of Zen's own saved for it, #618)
    clearIfSet("zen.urlbar.replace-newtab");
    set("zia.newtab.dia-page", true);
    set("zen.splitView.enable-tab-drop", !Services.prefs.getBoolPref("zia.split.drop-cards", true));
    // (not with "Full address" on, which shows the address as it is, #519; a choice of your own
    // in about:config stays)
    const trimHttps = () => set("browser.urlbar.trimHttps", !Services.prefs.getBoolPref("zia.urlbar.full-url", false));
    trimHttps();
    watchPrefs("zia.urlbar.full-url", trimHttps);
    // answers in the address bar: maths, and units and time zones (Firefox's own)
    set("browser.urlbar.suggest.calculator", true);
    set("browser.urlbar.unitConversion.enabled", true);
    set("browser.urlbar.untrimOnUserInteraction.featureGate", false);
    try {
      if (Services.prefs.getBoolPref("browser.urlbar.untrimOnUserInteraction", true) !== false) {
        Services.prefs.setBoolPref("browser.urlbar.untrimOnUserInteraction", false);
      }
      // (trimHttps was written as your own choice at every start, which outranked the default
      // above, "Full address" included, and any choice of yours: put back once, it's left to
      // the default from then on, #519)
      if (!Services.prefs.getBoolPref("zia.trim-https-reset", false)) {
        clearIfSet("browser.urlbar.trimHttps");
        Services.prefs.setBoolPref("zia.trim-https-reset", true);
      }
    } catch (err) {
      noteError("zen defaults: set", err);
    }
    set("zia.install-count", true);
    for (const feature of FEATURES) {
      set(`zia.features.${feature}`, true);
    }
    // Ultra's effects, on unless switched off (the stylesheet reads it too)
    set("zia.ultra", true);

    for (const name of ZIA_OPTIONS) {
      set(name, true);
    }
    set("zia.tabs.favicon-glow", false);
    set("zia.tabs.no-pin-slash", false);
    set("zia.swipe.dia-arrow", true);
    // Dimming asleep tabs was on by default for a few releases and is now
    // off: switched off once for anyone who had it from then.
    set("zia.tabs.dim-asleep", false);
    try {
      if (!Services.prefs.getBoolPref("zia.tabs.dim-asleep-reset", false)) {
        Services.prefs.clearUserPref("zia.tabs.dim-asleep");
        Services.prefs.setBoolPref("zia.tabs.dim-asleep-reset", true);
      }
    } catch (err) {
      noteError("zen defaults: dim asleep", err);
    }
    // Zen 1.23 turned its see-through "acrylic" sidebar on for everyone, under Zia's own:
    // off once for anyone who hadn't chosen it (from the next start; zen.theme.acrylic-elements).
    try {
      if (!Services.prefs.getBoolPref("zia.acrylic-reset", false)) {
        if (!Services.prefs.prefHasUserValue("zen.theme.acrylic-elements")) {
          Services.prefs.setBoolPref("zen.theme.acrylic-elements", false);
        }
        Services.prefs.setBoolPref("zia.acrylic-reset", true);
      }
    } catch (err) {
      noteError("zen defaults: acrylic", err);
    }
    // Zia 2.104–2.106's "Wallpaper tint" setting switched Zen's see-through window off
    // (zen.widget.macos.window-vibrancy), and 2.107 took the setting away, leaving it off
    // with nothing to turn it back on: back to Zen's own once (from the next start).
    try {
      if (!Services.prefs.getBoolPref("zia.vibrancy-reset", false)) {
        Services.prefs.clearUserPref("zen.widget.macos.window-vibrancy");
        Services.prefs.setBoolPref("zia.vibrancy-reset", true);
      }
    } catch (err) {
      noteError("zen defaults: vibrancy", err);
    }
    // With Zia's real new tabs (zen.urlbar.replace-newtab = false), Zen's default
    // zen.workspaces.continue-where-left-off = false makes selectEmptyTab() create
    // and focus a fresh New Tab on every startup. Enable it once for anyone who
    // hadn't chosen otherwise (persisted so Zen reads it before mods load next start).
    try {
      if (!Services.prefs.getBoolPref("zia.continue-where-left-off-reset", false)) {
        if (!Services.prefs.prefHasUserValue("zen.workspaces.continue-where-left-off")) {
          Services.prefs.setBoolPref("zen.workspaces.continue-where-left-off", true);
        }
        Services.prefs.setBoolPref("zia.continue-where-left-off-reset", true);
      }
    } catch (err) {
      noteError("zen defaults: continue where left off", err);
    }
    // Optional: a playing video goes picture-in-picture as its tab is left (Firefox's own).
    // Zia's setting starts as Firefox's is and passes on a change made in Zia's settings,
    // so one made in Firefox's own stays.
    const FIREFOX_FOR_ZIA = {
      "zia.pip.auto-on-tab-switch": ["media.videocontrols.picture-in-picture.enable-when-switching-tabs.enabled", false],
    };
    for (const [zia, [firefox, fallback]] of Object.entries(FIREFOX_FOR_ZIA)) {
      set(zia, Services.prefs.getBoolPref(firefox, fallback));
    }
    watchPrefs(Object.keys(FIREFOX_FOR_ZIA), (_subject, _topic, zia) => {
      Services.prefs.setBoolPref(FIREFOX_FOR_ZIA[zia][0], Services.prefs.getBoolPref(zia));
    });
    set("zia.urlbar.zia-look", true);
    set("zia.glass", false);
    set("zia.folders.glass", false);
    set("zia.folders.bounce", true);
    set("zia.folders.tint-when-open", false);
    set("zia.folders.tint-card", false);
    set("zia.folders.filing-box", true);
    // 2.95.11's "Zen's own address bar" is now "Zia's address bar", the other
    // way round, as the other options are: anyone who'd turned Zen's on
    // keeps it
    try {
      if (Services.prefs.getBoolPref("zia.urlbar.zen-look", false)) {
        Services.prefs.setBoolPref("zia.urlbar.zia-look", false);
      }
      Services.prefs.clearUserPref("zia.urlbar.zen-look");
    } catch (err) {
      noteError("zen defaults: address bar look", err);
    }
    // the ⋯ menu at the end of the toolbar, shown unless it's been switched off
    set("zia.toolbar.menu-button", true);
    set("zia.essentials.fill-row", false);
    set("zia.essentials.split", true);
    set("zia.essentials.glow", false);
    set("zia.spaces.pill", true);
    try {
      if (defaults.getPrefType("zia.essentials.style") !== Services.prefs.PREF_STRING || defaults.getStringPref("zia.essentials.style") !== "default") {
        defaults.setStringPref("zia.essentials.style", "default");
      }
      if (Services.prefs.getBoolPref("zia.essentials.active-tab-style", false)) {
        Services.prefs.setStringPref("zia.essentials.style", "active-tab");
        Services.prefs.clearUserPref("zia.essentials.active-tab-style");
      }
    } catch (err) {
      noteError("zen defaults: essentials style", err);
    }
    set("zia.pip.dia-style", true);
    set("zia.pip.tuck", true);
    set("zia.multiview", true);
    // Dia's picture-in-picture has skip buttons and a progress line, which
    // Firefox only shows with its improved controls.
    set("media.videocontrols.picture-in-picture.improved-video-controls.enabled", true);
    try {
      if (defaults.getPrefType("zia.urlbar.position") !== Services.prefs.PREF_STRING || defaults.getStringPref("zia.urlbar.position") !== "top") {
        defaults.setStringPref("zia.urlbar.position", "top");
      }
    } catch (err) {
      noteError("zen defaults: set (2)", err);
    }
  }

  // Zen's gap round the page followed once it's been set (zen.theme.content-element-separation):
  // Zia keeps its own 6px over Zen's default, and 0 was already followed (zen-no-padding)
  function followZenGap() {
    const name = "zen.theme.content-element-separation";
    const update = () => setFlag("zia-zen-gap", Services.prefs.prefHasUserValue(name));
    watchPrefs(name, update);
    update();
  }

  // The toolbar's right-click menu without a separator next to another, or at either end:
  // Zen hides Set Profile with no profiles to pick, but not the separator after it, so the
  // sidebar's foot showed two in a row (thanks Poumpky). Run once Zen and Firefox have
  // shown and hidden their items (the event bubbles to the window after them).
  function tidyMenuSeparators() {
    window.addEventListener("popupshowing", (event) => {
      const menu = event.target;
      if (menu.id !== "toolbar-context-menu") {
        return;
      }
      for (const el of menu.querySelectorAll(":scope > menuseparator[zia-tidied]")) {
        el.hidden = false;
        el.removeAttribute("zia-tidied");
      }
      const shown = [...menu.children].filter((el) => !el.hidden && !el.collapsed && getComputedStyle(el).display !== "none");
      let last = null;
      for (const el of shown) {
        if (el.localName === "menuseparator" && (!last || last.localName === "menuseparator")) {
          el.hidden = true;
          el.setAttribute("zia-tidied", "true");
          continue;
        }
        last = el;
      }
      if (last?.localName === "menuseparator") {
        last.hidden = true;
        last.setAttribute("zia-tidied", "true");
      }
    });
  }
