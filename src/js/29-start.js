  function safely(name, fn) {
    try {
      const result = fn();
      result?.catch?.((err) => console.error(`[Zia] ${name} failed:`, err));
    } catch (err) {
      console.error(`[Zia] ${name} failed:`, err);
    }
  }

  // Give Sine's other scripts, session restore, and the first browser paint
  // a turn before optional panels, icon menus and decoration initialize. Each
  // idle slice is short so the UI stays responsive with thousands of tabs.
  const startupTasks = [];
  let startupIdle = 0;
  let startupTimer = 0;
  let startupWaitTimer = 0;
  let startupStopped = false;
  let sessionReady = false;

  const sessionWaiters = [];
  const whenSessionReady = (fn) => {
    if (sessionReady) {
      fn();
    } else if (!startupStopped) {
      sessionWaiters.push(fn);
    }
  };

  const markSessionReady = () => {
    if (sessionReady || startupStopped) {
      return;
    }
    sessionReady = true;
    clearTimeout(startupWaitTimer);
    startupWaitTimer = 0;
    while (sessionWaiters.length && !startupStopped) {
      sessionWaiters.shift()();
    }
    scheduleStartupTasks();
  };

  if (window.SessionStore?.promiseAllWindowsRestored) {
    startupWaitTimer = setTimeout(markSessionReady, 8000);
    window.SessionStore.promiseAllWindowsRestored.then(markSessionReady, markSessionReady);
  } else {
    sessionReady = true;
  }

  function scheduleStartupTasks() {
    if (startupStopped || !sessionReady || startupIdle || !startupTasks.length) {
      return;
    }
    startupIdle = requestIdleCallback(
      (deadline) => {
        startupIdle = 0;
        const started = performance.now();
        do {
          const [name, fn] = startupTasks.shift();
          safely(name, fn);
        } while (startupTasks.length && !startupStopped && performance.now() - started < 4 && deadline.timeRemaining() > 1);
        scheduleStartupTasks();
      },
      { timeout: 250 }
    );
  }

  function afterStartup(name, fn) {
    startupTasks.push([name, fn]);
    scheduleStartupTasks();
  }

  window.addEventListener(
    "unload",
    () => {
      startupStopped = true;
      startupTasks.length = 0;
      sessionWaiters.length = 0;
      cancelIdleCallback(startupIdle);
      clearTimeout(startupTimer);
      clearTimeout(startupWaitTimer);
    },
    { once: true }
  );

  let zenHaptic = null;

  // Zen buzzes on its own drag events, which would double up with Zia's taps,
  // so its haptics are switched off for the length of a drag. That's a saved
  // pref, so Zia marks when it's done so (MUTE_MARK) and undoes its own change
  // rather than writing one: a drag that never finishes cleanly (Zen quit
  // mid-drag, a cancelled drop) is put right shortly after the pointer is
  // released, or on the next launch at the latest.
  const HAPTIC_PREF = "zen.haptic-feedback.enabled";
  const MUTE_MARK = "zia.haptics.muted";
  const REPAIRED_MARK = "zia.haptics.repaired";
  let hapticsWereOn = null;
  let hapticsHadUserValue = false;
  function restoreHaptics(hadUserValue) {
    if (hadUserValue) {
      Services.prefs.setBoolPref(HAPTIC_PREF, true);
    } else {
      Services.prefs.clearUserPref(HAPTIC_PREF);
      if (!Services.prefs.getBoolPref(HAPTIC_PREF, true)) {
        Services.prefs.setBoolPref(HAPTIC_PREF, true);
      }
    }
    Services.prefs.clearUserPref(MUTE_MARK);
  }
  function muteZenHaptics(muted) {
    try {
      if (muted && hapticsWereOn === null) {
        hapticsWereOn = Services.prefs.getBoolPref(HAPTIC_PREF, true);
        hapticsHadUserValue = Services.prefs.prefHasUserValue(HAPTIC_PREF);
        if (hapticsWereOn) {
          Services.prefs.setBoolPref(MUTE_MARK, true);
          Services.prefs.setBoolPref(HAPTIC_PREF, false);
        }
      } else if (!muted && hapticsWereOn !== null) {
        const was = hapticsWereOn;
        hapticsWereOn = null;
        if (was) {
          restoreHaptics(hapticsHadUserValue);
        }
      }
    } catch (err) {
      noteError("start: muteZenHaptics", err);
    }
  }

  function watchHapticsMute() {
    // Left muted by a drag that didn't finish (or a quit mid-drag)
    try {
      if (Services.prefs.getBoolPref(MUTE_MARK, false) && hapticsWereOn === null) {
        restoreHaptics(false);
      }
      // Before 2.40.1 the mute wasn't marked, so a drag that didn't finish left
      // haptics off with no trace. Put them back once. Anyone who turns them
      // off again afterwards is left alone.
      if (!Services.prefs.getBoolPref(REPAIRED_MARK, false)) {
        Services.prefs.setBoolPref(REPAIRED_MARK, true);
        if (hapticsWereOn === null && !Services.prefs.getBoolPref(HAPTIC_PREF, true)) {
          restoreHaptics(false);
        }
      }
    } catch (err) {
      noteError("start: watchHapticsMute", err);
    }
    let timer = 0;
    const settle = () => {
      if (hapticsWereOn === null) {
        return;
      }
      clearTimeout(timer);
      timer = setTimeout(() => {
        if (hapticsWereOn === null) {
          return;
        }
        const dragging =
          root.hasAttribute("zia-dragging-tab") || !!document.querySelector(".tabbrowser-tab[zia-essential-dragged]");
        if (!dragging) {
          muteZenHaptics(false);
        }
      }, 800);
    };
    for (const type of ["dragend", "drop", "mouseup"]) {
      window.addEventListener(type, settle, true);
    }
  }

  function quietZenHaptics() {
    const service = Services.zen;
    if (typeof service?.playHapticFeedback === "function") {
      zenHaptic = () => service.playHapticFeedback();
    }
  }

  function canUnload(tab) {
    return tab?.linkedBrowser?.isRemoteBrowser !== false;
  }

  function watchUnloadable() {
    const mark = (tab) => {
      if (!tab?.isConnected) {
        return;
      }
      if (!tab.pinned || tab.hasAttribute("zen-essential")) {
        tab.removeAttribute("zia-no-unload");
        return;
      }
      tab.toggleAttribute("zia-no-unload", !canUnload(tab));
    };
    const markAll = () => {
      for (const tab of gBrowser.tabContainer.querySelectorAll(".tabbrowser-tab[pinned]:not([zen-essential])")) {
        mark(tab);
      }
    };
    for (const type of ["TabOpen", "TabPinned", "TabUnpinned", "TabSelect", "TabAttrModified"]) {
      gBrowser.tabContainer.addEventListener(type, (event) => mark(event.target));
    }
    gBrowser.addTabsProgressListener({
      onLocationChange(browser) {
        mark(gBrowser.getTabForBrowser(browser));
      },
    });
    markAll();
  }

  function currentSeparator() {
    const own = window.gZenWorkspaces?.pinnedTabsContainer?.querySelector?.(".pinned-tabs-container-separator");
    if (own) {
      return own;
    }
    const all = document.querySelectorAll(".pinned-tabs-container-separator");
    for (const sep of all) {
      const box = sep.getBoundingClientRect();
      if (box.width > 0 && sep.checkVisibility?.({ visibilityProperty: true }) !== false) {
        return sep;
      }
    }
    return all[0] || null;
  }

  // The sidebar only ever scrolls up and down. Where its tab list is a few
  // pixels wider than the sidebar (on Linux), selecting a tab scrolled it
  // sideways into view too, so the tabs shifted over against the page and
  // the essentials were cut off on both sides. Any sideways scroll goes
  // straight back.
  function keepSidebarUnscrolledSideways() {
    const toolbox = document.getElementById("navigator-toolbox");
    const LISTS = "#zen-tabs-wrapper, .workspace-arrowscrollbox, #tabbrowser-arrowscrollbox, .zen-essentials-container";
    const pending = new Set();
    let rafId = 0;
    const flush = () => {
      rafId = 0;
      if (compactSliding()) {
        whenCompactSettled(() => {
          if (pending.size && !rafId) {
            rafId = requestAnimationFrame(flush);
          }
        });
        return;
      }
      for (const target of pending) {
        for (const el of [target, target.scrollbox]) {
          if (el?.scrollLeft) {
            el.scrollLeft = 0;
          }
        }
      }
      pending.clear();
    };
    toolbox?.addEventListener("scroll", (event) => {
      const target = event.target;
      if (!target?.matches?.(LISTS)) {
        return;
      }
      pending.add(target);
      if (!rafId) {
        rafId = requestAnimationFrame(flush);
      }
    }, { capture: true, passive: true });
  }

  function firstVisibleSidebarRow(rootNode) {
    const rectOf = (el) => {
      try {
        if (typeof window.windowUtils?.getBoundsWithoutFlushing === "function") {
          return window.windowUtils.getBoundsWithoutFlushing(el);
        }
      } catch {}
      return el.getBoundingClientRect();
    };
    for (let node = rootNode?.firstElementChild; node; node = node.nextElementSibling) {
      if (node.localName === "tab") {
        if (!node.hasAttribute("zen-essential") && !node.hasAttribute("zen-empty-tab") && !node.hasAttribute("hidden")) {
          const box = rectOf(node);
          if (box.height > 4) {
            return node;
          }
        }
        continue;
      }
      if (node.localName === "zen-folder" || (node.localName === "tab-group" && !node.hasAttribute("split-view-group"))) {
        if (!node.hasAttribute("hidden")) {
          const label = node.querySelector(":scope > .tab-group-label-container");
          if (label) {
            const box = rectOf(label);
            if (box.height > 4) {
              return label;
            }
          }
          if (!node.hasAttribute("collapsed")) {
            const inner = firstVisibleSidebarRow(node.querySelector(":scope > .tab-group-container"));
            if (inner) {
              return inner;
            }
          }
        }
        continue;
      }
      if (node.localName === "arrowscrollbox" || node.classList?.contains("zen-workspace-pinned-tabs-section") || node.classList?.contains("zen-workspace-normal-tabs-section") || node.classList?.contains("zen-workspace-tabs-section")) {
        const inner = firstVisibleSidebarRow(node);
        if (inner) {
          return inner;
        }
      }
    }
    return null;
  }

  function watchEdgeGlow() {
    let pending = 0;
    let settled = 0;
    let marked = null;
    const mark = (next) => {
      if (next === marked) {
        return;
      }
      marked?.removeAttribute("zia-no-glow");
      marked = next;
      marked?.setAttribute("zia-no-glow", "true");
    };
    // the row that goes without the glow, if any: the open tab (or its split) when nothing
    // sits above it. It stops at the first row that settles it, and only touches the mark
    // when it moves (it ran over every row, and took the mark off and on again, at every
    // tab switch and once a second; #593)
    const unglowed = () => {
      const tab = gBrowser?.selectedTab;
      if (!tab || tab.hasAttribute("zen-essential")) {
        return null;
      }
      // (a split glows as a whole: at the top, it's the split that goes
      // without, whichever of its tabs is open)
      const split = tab.group?.hasAttribute?.("split-view-group") ? tab.group : null;
      const glowing = split || tab;
      const sections = [
        window.gZenWorkspaces?.pinnedTabsContainer,
        window.gZenWorkspaces?.activeWorkspaceStrip,
      ].filter(Boolean);
      if (sections.length) {
        let first = null;
        for (const section of sections) {
          first = firstVisibleSidebarRow(section);
          if (!first) {
            for (const row of section.querySelectorAll(
              ".tabbrowser-tab:not([zen-essential], [zen-empty-tab], [hidden]), .tab-group-label-container"
            )) {
              const box = row.getBoundingClientRect();
              if (box.height > 4 && row.checkVisibility?.({ opacityProperty: true, visibilityProperty: true }) !== false) {
                first = row;
                break;
              }
            }
          }
          if (first) {
            return first === tab || (split && split.contains(first)) ? glowing : null;
          }
        }
        return null;
      }
      const mine = glowing.getBoundingClientRect();
      if (!mine.height) {
        return null;
      }
      for (const row of document.querySelectorAll(
        "#tabbrowser-tabs .tabbrowser-tab:not([zen-essential], [zen-empty-tab], [hidden]), #tabbrowser-tabs .tab-group-label-container"
      )) {
        if (row === tab || (split && split.contains(row))) {
          continue;
        }
        const box = row.getBoundingClientRect();
        if (!box.height || !box.width || box.right <= mine.left || box.left >= mine.right) {
          continue;
        }
        if (row.checkVisibility?.({ opacityProperty: true, visibilityProperty: true }) === false) {
          continue;
        }
        if (box.bottom <= mine.top + 1) {
          return null;
        }
      }
      return glowing;
    };
    const update = () => {
      pending = 0;
      if (!gBrowser?.selectedTab || document.querySelector("zen-library")?.hasAttribute("open")) {
        return;
      }
      if (window.gZenWorkspaces?._animatingChange) {
        clearTimeout(settled);
        settled = setTimeout(schedule, 280);
        return;
      }
      mark(unglowed());
    };
    // (once per frame however many tab events fire: changing space hides and shows
    // every tab of both, and each laid the list out again; #594)
    const schedule = () => {
      if (!pending) {
        pending = requestAnimationFrame(update);
      }
    };
    const soon = () => {
      schedule();
      clearTimeout(settled);
      settled = setTimeout(schedule, 250);
    };
    for (const type of [
      "TabSelect", "TabOpen", "TabClose", "TabMove", "TabPinned", "TabUnpinned", "TabGrouped",
      "TabUngrouped", "TabGroupCollapse", "TabGroupExpand", "TabShow", "TabHide",
    ]) {
      gBrowser.tabContainer.addEventListener(type, soon);
    }
    window.addEventListener("dragend", soon, true);
    window.addEventListener("resize", soon);
    window.addEventListener("ZenWorkspacesUIUpdate", soon);
    gBrowser.tabContainer.addEventListener("transitionend", schedule);
    gBrowser.tabContainer.addEventListener("animationend", schedule);
    const changes = new MutationObserver(soon);
    changes.observe(gBrowser.tabContainer, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["hidden", "collapsed", "split-view-group"],
    });
    Services.prefs.addObserver("zen.workspaces.active", soon);
    window.addEventListener(
      "unload",
      () => {
        cancelAnimationFrame(pending);
        clearTimeout(settled);
        changes.disconnect();
        Services.prefs.removeObserver("zen.workspaces.active", soon);
      },
      { once: true }
    );
    soon();
  }

  // Zen slides workspace strips (and essentials) with Motion's spring animation
  // alongside a no-op `paddingTop: [p, p]` keyframe. Because `paddingTop` is a
  // layout property, Motion runs the slide on a main-thread loop that forces
  // per-frame restyles and display-list rebuilds (dropping well below 240 FPS on
  // high-refresh displays). Offload pure-transform workspace springs to Web
  // Animations (`Element.animate` with a sampled `linear()` spring curve) so they
  // run on Gecko's GPU compositor at full display refresh rate.
  function accelerateWorkspaceSwitches() {
    const motion = window.gZenUIManager?.motion;
    if (!motion || typeof motion.animate !== "function" || typeof motion.spring?.applyToOptions !== "function" || motion.__ziaWsAccelerated) {
      return;
    }
    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
    const curveCache = new Map();
    const getSpringCurve = (bounce, durationMs) => {
      const key = `${bounce}|${durationMs}`;
      let cached = curveCache.get(key);
      if (!cached) {
        const { ease, duration: ms } = motion.spring.applyToOptions({ bounce, duration: durationMs });
        const steps = Array.from({ length: 65 }, (_, i) => Number(ease(i / 64).toFixed(5)));
        cached = { ms, easing: `linear(${steps.join(", ")})` };
        curveCache.set(key, cached);
      }
      return cached;
    };

    const isWorkspaceStrip = (target) =>
      !!target &&
      target.nodeType === 1 &&
      (target.localName === "zen-workspace" ||
        (target.classList?.contains("zen-workspace-tabs-section") && !!target.closest?.("#zen-essentials")));

    const patchWorkspaceVisibilityRule = () => {
      try {
        const walk = (rules) => {
          for (const rule of rules) {
            if (
              rule.selectorText &&
              (rule.selectorText.includes("[animating-background]") || rule.selectorText.includes("[movingtab]")) &&
              rule.cssText?.includes("subtree-hidden-only-visually")
            ) {
              // Neutralize Zen's inherited `-moz-subtree-hidden-only-visually: 1` rule
              // (which forces Stylo to restyle every tab descendant on workspace hide/unhide —
              // 65-90ms each way per space). Non-inherited `clip-path: inset(100%)`
              // in 08-sidebar-details.css hides inactive spaces in O(1) (1 element restyled).
              rule.selectorText = "#zia-never";
            } else if (
              rule.selectorText &&
              rule.selectorText.includes("[active]") &&
              rule.selectorText.includes(".zen-workspace-empty-space") &&
              !rule.selectorText.includes("> .zen-workspace-empty-space")
            ) {
              // .zen-workspace-empty-space is a direct child of zen-workspace; using `>`
              // avoids walking every tab descendant of zen-workspace on every [active] toggle.
              rule.selectorText = rule.selectorText.replace(
                /\s+\.zen-workspace-empty-space\b/,
                " > .zen-workspace-empty-space"
              );
            }
            if (rule.styleSheet) {
              try {
                walk(rule.styleSheet.cssRules);
              } catch {}
            }
            if (rule.cssRules) {
              try {
                walk(rule.cssRules);
              } catch {}
            }
          }
        };
        for (const sheet of document.styleSheets) {
          try {
            walk(sheet.cssRules);
          } catch {}
        }
      } catch {}
    };
    patchWorkspaceVisibilityRule();

    // Zen calls gZenThemePicker.onWorkspaceChange(workspace) on the very first rAF of a
    // workspace switch. Mutating :root theme attributes/custom properties (--zen-primary-color,
    // zen-should-be-dark-mode, --toolbar-color-scheme, etc.) right on Frame 0 forces Stylo to
    // restyle every tab across every workspace (140-280ms+) before the GPU slide can start.
    // Split it during switches: swap the 2 background layers immediately on Frame 0 so the
    // gradient crossfade starts cleanly, and defer the :root theme update until the slide
    // settles (cancelling intermediate spaces during rapid back-and-forth switches).
    const picker = window.gZenThemePicker;
    const wsManager = window.gZenWorkspaces;
    if (picker && typeof picker.onWorkspaceChange === "function" && !picker.__ziaSwitchSplit) {
      const origOnWorkspaceChange = picker.onWorkspaceChange.bind(picker);
      let deferredThemeTimer = 0;
      let deferredThemeWorkspace = null;
      const flushDeferredTheme = () => {
        deferredThemeTimer = 0;
        const targetWs = deferredThemeWorkspace;
        if (!targetWs) {
          return;
        }
        if (wsManager?._animatingChange || wsManager?.isChangingWorkspace) {
          deferredThemeTimer = setTimeout(flushDeferredTheme, 50);
          return;
        }
        deferredThemeWorkspace = null;
        if (targetWs.uuid !== wsManager?.activeWorkspace) {
          return;
        }
        try {
          origOnWorkspaceChange(targetWs, false, null);
        } catch (err) {
          noteError("start: deferred onWorkspaceChange", err);
        }
      };
      picker.onWorkspaceChange = function (workspace, skipUpdate = false, theme = null) {
        const switching =
          !skipUpdate &&
          theme === null &&
          !!workspace &&
          workspace.uuid === wsManager?.activeWorkspace &&
          !!(wsManager?._animatingChange || wsManager?.isChangingWorkspace);
        if (!switching) {
          clearTimeout(deferredThemeTimer);
          deferredThemeTimer = 0;
          deferredThemeWorkspace = null;
          return origOnWorkspaceChange(workspace, skipUpdate, theme);
        }
        try {
          if (picker.promiseInitialized) {
            const bgEl = picker.browserBackgroundElement;
            const tbEl = picker.toolbarBackgroundElement;
            const wsTheme = typeof picker.fixTheme === "function" ? picker.fixTheme(workspace.theme || { gradientColors: [] }) : workspace.theme || {};
            if (bgEl && tbEl) {
              bgEl.style.setProperty(
                "--zen-main-browser-background-old",
                bgEl.style.getPropertyValue("--zen-main-browser-background")
              );
              tbEl.style.setProperty(
                "--zen-main-browser-background-toolbar-old",
                tbEl.style.getPropertyValue("--zen-main-browser-background-toolbar")
              );
              for (const el of [bgEl, tbEl]) {
                picker.keepGrainAsOld?.(el);
                el.style.setProperty("--zen-background-opacity", 1);
              }
              const cached = picker.getGradientForWorkspace?.(workspace);
              const gradient = cached?.gradient ?? picker.getGradient?.(wsTheme.gradientColors || []);
              const gradientToolbar = cached?.toolbarGradient ?? picker.getGradient?.(wsTheme.gradientColors || [], true);
              picker.updateNoise?.(wsTheme.texture ?? 0, wsTheme.textureType);
              if (gradientToolbar != null) {
                tbEl.style.setProperty("--zen-main-browser-background-toolbar", gradientToolbar);
              }
              if (gradient != null) {
                bgEl.style.setProperty("--zen-main-browser-background", gradient);
              }
            }
          }
        } catch (err) {
          noteError("start: fast background swap", err);
          return origOnWorkspaceChange(workspace, skipUpdate, theme);
        }
        deferredThemeWorkspace = workspace;
        clearTimeout(deferredThemeTimer);
        deferredThemeTimer = setTimeout(flushDeferredTheme, 80);
      };
      picker.__ziaSwitchSplit = true;
    }

    // During a live swipe:
    // 1. Only the active workspace and its immediate left/right neighbors can enter
    //    view; strip [swipe-gesture] from further-away spaces so Gecko doesn't
    //    unhide and walk all off-screen workspaces on every swipe frame.
    // 2. Keep workspace strip `transform` updating at unthrottled display rate
    //    (240 Hz), while throttling full-screen `--zen-background-opacity` repaints
    //    to ~60 Hz (16 ms) and skipping redundant gradient lookups/off-screen updates.
    if (wsManager && typeof wsManager._organizeWorkspaceStripLocations === "function" && !wsManager.__ziaSwipePruned) {
      const origOrganize = wsManager._organizeWorkspaceStripLocations.bind(wsManager);
      let lastSwipeDir = 0;
      let lastBgPaintAt = 0;
      const bgLayers = () => [
        document.getElementById("zen-browser-background"),
        document.getElementById("zen-toolbar-background"),
      ].filter(Boolean);

      wsManager._organizeWorkspaceStripLocations = function (workspace, justMove = false, offsetPixels = 0) {
        if (!offsetPixels || !workspace) {
          lastSwipeDir = 0;
          lastBgPaintAt = 0;
          return origOrganize(workspace, justMove, offsetPixels);
        }
        const workspaces = this.getWorkspaces?.() || [];
        const len = workspaces.length;
        const curIdx = workspaces.findIndex((w) => w.uuid === workspace.uuid);
        if (curIdx === -1) {
          return origOrganize(workspace, justMove, offsetPixels);
        }
        const half = Math.floor(len / 2);
        const dir = offsetPixels > 0 ? 1 : -1;
        const nextIdx = offsetPixels > 0 ? (curIdx - 1 + len) % len : (curIdx + 1) % len;
        if (len > 2) {
          for (let i = 0; i < len; i++) {
            const el = this.workspaceElement?.(workspaces[i].uuid);
            if (!el) {
              continue;
            }
            const needed = i === curIdx || i === nextIdx;
            if (needed) {
              if (!el.hasAttribute("swipe-gesture")) {
                el.setAttribute("swipe-gesture", "true");
              }
            } else if (el.hasAttribute("swipe-gesture")) {
              el.removeAttribute("swipe-gesture");
            }
          }
        }
        if (!justMove || !this._hasAnimatedBackgrounds || dir !== lastSwipeDir) {
          lastSwipeDir = dir;
          lastBgPaintAt = performance.now();
          return origOrganize(workspace, justMove, offsetPixels);
        }
        this._organizingWorkspaceStrip = true;
        try {
          for (const i of curIdx === nextIdx ? [curIdx] : [curIdx, nextIdx]) {
            let diff = i - curIdx;
            if (diff > half) {
              diff -= len;
            } else if (diff < -half) {
              diff += len;
            }
            const el = this.workspaceElement?.(workspaces[i].uuid);
            if (!el) {
              continue;
            }
            const tf = `translateX(${diff * 100 + offsetPixels / 2}%)`;
            if (el.style.transform !== tf) {
              el.style.transform = tf;
            }
          }
          const wsCtx = workspace.containerTabId;
          const nextCtx = workspaces[nextIdx]?.containerTabId;
          if (nextCtx !== wsCtx && this.shouldAnimateEssentials) {
            for (const container of document.querySelectorAll("#zen-essentials .zen-workspace-tabs-section")) {
              const cAttr = container.getAttribute("container");
              if (cAttr == nextCtx || cAttr == wsCtx) {
                const tf =
                  cAttr == wsCtx
                    ? `translateX(${offsetPixels / 2}%)`
                    : `translateX(${offsetPixels / 2 + (offsetPixels > 0 ? -100 : 100)}%)`;
                if (container.style.transform !== tf) {
                  container.style.transform = tf;
                }
              }
            }
          }
          const now = performance.now();
          if (now - lastBgPaintAt >= 16) {
            lastBgPaintAt = now;
            const opacity = String(1 - Math.abs(offsetPixels) / 200);
            for (const layer of bgLayers()) {
              layer.style.setProperty("--zen-background-opacity", opacity);
            }
          }
        } finally {
          delete this._organizingWorkspaceStrip;
        }
      };
      wsManager.__ziaSwipePruned = true;
    }

    // Defer gBrowser.selectedTab = tabToSelect from inside Zen's #animateTabs loop
    // until immediately after the GPU slide animation commits (anim.ready). Zen has
    // already marked tabToSelect._visuallySelected = true and called warmupTab(), so
    // letting the compositor animation commit first avoids 40-100ms of synchronous
    // TabSelect / updateCurrentBrowser / scrollIntoView work blocking Frame 0.
    let deferSelectedTabForSwitch = false;
    let pendingSwitchTab = null;
    let switchBatchSeq = 0;
    let selectedTabOrigGet = null;
    let selectedTabOrigSet = null;
    let deferClearQueued = false;
    const flushPendingSwitchTab = (seq) => {
      if (seq !== switchBatchSeq || !pendingSwitchTab || !selectedTabOrigSet) {
        return;
      }
      const tab = pendingSwitchTab;
      pendingSwitchTab = null;
      if (!tab.closing && tab.isConnected && selectedTabOrigGet.call(gBrowser) !== tab) {
        const tabWs = tab.getAttribute("zen-workspace-id");
        if (!tabWs || tabWs === wsManager?.activeWorkspace || tab.hasAttribute("zen-essential") || tab.hasAttribute("zen-empty-tab")) {
          try {
            selectedTabOrigSet.call(gBrowser, tab);
          } catch (err) {
            noteError("start: deferred selectedTab", err);
          }
        }
      }
    };
    try {
      let proto = gBrowser;
      let desc = null;
      while (proto && !desc) {
        desc = Object.getOwnPropertyDescriptor(proto, "selectedTab");
        proto = Object.getPrototypeOf(proto);
      }
      if (desc?.get && desc?.set && !gBrowser.__ziaSelectedTabDeferred) {
        selectedTabOrigGet = desc.get;
        selectedTabOrigSet = desc.set;
        Object.defineProperty(gBrowser, "selectedTab", {
          configurable: true,
          enumerable: desc.enumerable ?? true,
          get() {
            return selectedTabOrigGet.call(this);
          },
          set(tab) {
            if (
              deferSelectedTabForSwitch &&
              wsManager?._animatingChange &&
              tab &&
              !tab.closing &&
              tab.isConnected &&
              tab !== selectedTabOrigGet.call(this)
            ) {
              pendingSwitchTab = tab;
              return tab;
            }
            pendingSwitchTab = null;
            return selectedTabOrigSet.call(this, tab);
          },
        });
        gBrowser.__ziaSelectedTabDeferred = true;
      }
    } catch (err) {
      noteError("start: wrap selectedTab", err);
    }

    let preservedPendingForWs = null;
    if (wsManager && typeof wsManager._handleTabSelection === "function" && !wsManager.__ziaHandleTabWrapped) {
      const origHandleTabSelection = wsManager._handleTabSelection.bind(wsManager);
      wsManager._handleTabSelection = async function (workspace, onInit, previousWorkspaceId) {
        const saved = preservedPendingForWs;
        preservedPendingForWs = null;
        const result = await origHandleTabSelection(workspace, onInit, previousWorkspaceId);
        if (saved && saved.wsId === previousWorkspaceId && saved.wsId !== workspace?.uuid && this.lastSelectedWorkspaceTabs) {
          this.lastSelectedWorkspaceTabs[saved.wsId] = saved.tab;
        }
        return result;
      };
      wsManager.__ziaHandleTabWrapped = true;
    }

    if (wsManager && typeof wsManager.changeWorkspace === "function" && !wsManager.__ziaChangeWrapped) {
      const origChangeWorkspace = wsManager.changeWorkspace.bind(wsManager);
      wsManager.changeWorkspace = function (workspace, ...args) {
        // If switching to a different space rapidly before the previous space's
        // deferred selectedTab committed, clean up its visual-selected state and
        // preserve its remembered tab so Zen's _handleTabSelection doesn't overwrite
        // lastSelectedWorkspaceTabs[prevSpace] with an older space's tab.
        if (workspace && workspace.uuid !== this.activeWorkspace) {
          const prevPending = pendingSwitchTab;
          const prevActiveId = this.activeWorkspace;
          pendingSwitchTab = null;
          switchBatchSeq++;
          if (prevPending && selectedTabOrigGet) {
            const curSelected = selectedTabOrigGet.call(gBrowser);
            if (prevPending !== curSelected) {
              prevPending._visuallySelected = false;
              if (curSelected) {
                if (!curSelected.hasAttribute("selected")) {
                  curSelected._selected = true;
                }
                if (!curSelected.hasAttribute("visuallyselected")) {
                  curSelected._visuallySelected = true;
                }
              }
            }
            if (prevActiveId && !prevPending.closing && prevPending.isConnected) {
              const preserved = window.gZenGlanceManager?.getTabOrGlanceParent?.(prevPending) || prevPending;
              preservedPendingForWs = { wsId: prevActiveId, tab: preserved };
            }
          }
        }
        return origChangeWorkspace(workspace, ...args);
      };
      wsManager.__ziaChangeWrapped = true;
    }

    // Mirror #navigator-toolbox[animating-background] onto #tabbrowser-tabs[zia-ws-clip]
    // so 08-sidebar-details.css sets overflow-clip-margin without forcing Stylo to scan
    // all 40,000 descendants of #navigator-toolbox on every switch start/end.
    const navToolbox = document.getElementById("navigator-toolbox");
    const tabbrowserTabs = document.getElementById("tabbrowser-tabs");
    if (navToolbox && tabbrowserTabs && !navToolbox.__ziaClipMirrored) {
      const syncClip = () => {
        tabbrowserTabs.toggleAttribute("zia-ws-clip", navToolbox.hasAttribute("animating-background"));
      };
      new MutationObserver(syncClip).observe(navToolbox, { attributes: true, attributeFilter: ["animating-background"] });
      syncClip();
      navToolbox.__ziaClipMirrored = true;
    }

    // Zen calls makeSureEmptyTabIsFirst() right before #animateTabs AND again after
    // #animateTabs (inside updateTabsContainers). Moving _emptyTab to firstChild of
    // tabsContainer on Frame 0 triggers CSS :first-child / sibling invalidation across
    // every unpinned tab in both spaces (5,000+ elements / 24-100ms). When the target
    // space already has a selectable remembered tab, skip the Frame-0 DOM move and let
    // the post-slide updateTabsContainers() call move _emptyTab once settled.
    if (wsManager && typeof wsManager.makeSureEmptyTabIsFirst === "function" && !wsManager.__ziaEmptyDeferred) {
      const origMakeEmpty = wsManager.makeSureEmptyTabIsFirst.bind(wsManager);
      wsManager.makeSureEmptyTabIsFirst = function (...args) {
        if (this.isChangingWorkspace && !this._animatingChange) {
          const activeId = this.activeWorkspace;
          const remembered = this.lastSelectedWorkspaceTabs?.[activeId];
          if (
            remembered &&
            !remembered.closing &&
            remembered.isConnected &&
            remembered !== this._emptyTab &&
            (remembered.getAttribute("zen-workspace-id") === activeId || remembered.hasAttribute("zen-essential"))
          ) {
            return;
          }
        }
        return origMakeEmpty(...args);
      };
      wsManager.__ziaEmptyDeferred = true;
    }

    const origAnimate = motion.animate.bind(motion);
    motion.animate = function (target, keyframes, options) {
      if (
        !reducedMotion.matches &&
        isWorkspaceStrip(target) &&
        keyframes?.transform &&
        options?.type === "spring" &&
        !options.delay &&
        typeof target.animate === "function"
      ) {
        const keys = Object.keys(keyframes);
        const canOffload = keys.every((k) => {
          if (k === "transform") {
            return true;
          }
          if (k === "paddingTop") {
            const v = keyframes.paddingTop;
            return !Array.isArray(v) || v[0] === v[1];
          }
          return false;
        });
        if (canOffload) {
          const tf = keyframes.transform;
          const from = Array.isArray(tf) ? tf[0] : (target.style.transform || "translateX(0%)");
          const to = Array.isArray(tf) ? tf[tf.length - 1] : tf;
          const isWs = target.localName === "zen-workspace";
          if (isWs && wsManager?._animatingChange && selectedTabOrigSet) {
            if (!deferSelectedTabForSwitch) {
              deferSelectedTabForSwitch = true;
              switchBatchSeq++;
              if (!deferClearQueued) {
                deferClearQueued = true;
                Promise.resolve().then(() => {
                  deferClearQueued = false;
                  deferSelectedTabForSwitch = false;
                });
              }
            }
          }
          const batchSeq = switchBatchSeq;
          if (target.__ziaWsAnim) {
            try {
              target.__ziaWsAnim.cancel();
            } catch {}
            target.__ziaWsAnim = null;
          }
          if (from === to) {
            target.style.transform = to;
            if (isWs) {
              target.removeAttribute("zia-ws-visible");
            }
            return {
              complete() {},
              stop() {},
              cancel() {},
              then: (res, rej) => Promise.resolve().then(res, rej),
            };
          }
          if (isWs) {
            target.setAttribute("zia-ws-visible", "true");
          }
          const { ms, easing } = getSpringCurve(options.bounce ?? 0, (options.duration ?? 0.25) * 1000);
          const anim = target.animate({ transform: [from, to] }, { duration: ms, easing, fill: "forwards" });
          target.__ziaWsAnim = anim;
          if (isWs && selectedTabOrigSet) {
            anim.ready.then(
              () => {
                if (batchSeq === switchBatchSeq && pendingSwitchTab) {
                  setTimeout(() => flushPendingSwitchTab(batchSeq), 0);
                }
              },
              () => {}
            );
          }
          let done = false;
          const clearVisible = () => {
            if (isWs && target.__ziaWsAnim === null) {
              target.removeAttribute("zia-ws-visible");
            }
          };
          const finalize = () => {
            if (done) {
              return;
            }
            done = true;
            if (target.__ziaWsAnim === anim) {
              target.style.transform = to;
              target.__ziaWsAnim = null;
              clearVisible();
            }
            if (isWs && batchSeq === switchBatchSeq && pendingSwitchTab) {
              flushPendingSwitchTab(batchSeq);
            }
            try {
              anim.cancel();
            } catch {}
          };
          const finished = anim.finished.then(finalize, () => {
            if (target.__ziaWsAnim === anim) {
              target.__ziaWsAnim = null;
              clearVisible();
            }
          });
          return {
            complete() {
              try {
                anim.finish();
              } catch {}
              finalize();
            },
            stop() {
              if (target.__ziaWsAnim === anim) {
                target.__ziaWsAnim = null;
                clearVisible();
              }
              try {
                anim.cancel();
              } catch {}
            },
            cancel() {
              if (target.__ziaWsAnim === anim) {
                target.__ziaWsAnim = null;
                clearVisible();
              }
              try {
                anim.cancel();
              } catch {}
            },
            then: (res, rej) => finished.then(res, rej),
          };
        }
      }
      return origAnimate(target, keyframes, options);
    };
    motion.__ziaWsAccelerated = true;
  }

  // Zen's switchTabIfNeeded checks parseInt(tab.parentNode.getAttribute("container"))
  // even for non-essential tabs (folders and tab strips lack that attribute, yielding NaN),
  // which forces a bogus async changeWorkspace(activeWorkspace) on same-space switches.
  // That calls _cancelSwipeAnimation() -> #animateTabs(ws, true, null) and lets
  // UrlbarParentController.switchToTab remove the empty new tab before selecting the target,
  // or bail out entirely if _workspaceChangeInProgress is set.
  function fixSameSpaceTabSwitch() {
    const wsManager = window.gZenWorkspaces;
    if (!wsManager || typeof wsManager.switchTabIfNeeded !== "function" || wsManager.__ziaSameSpaceSwitchFixed) {
      return;
    }
    const origSwitchTabIfNeeded = wsManager.switchTabIfNeeded.bind(wsManager);
    wsManager.switchTabIfNeeded = async function (tab) {
      if (
        this.workspaceEnabled &&
        tab &&
        !window.closed &&
        !tab.closing &&
        tab.documentGlobal &&
        !tab.documentGlobal.closed &&
        tab.linkedBrowser &&
        !tab.hasAttribute("zen-essential") &&
        tab.getAttribute("zen-workspace-id") === this.activeWorkspace
      ) {
        try {
          gBrowser.selectedTab = tab;
        } catch (err) {
          noteError("start: same-space switchTabIfNeeded", err);
        }
        return;
      }
      return origSwitchTabIfNeeded(tab);
    };
    wsManager.__ziaSameSpaceSwitchFixed = true;
  }

  function start() {
    if (isLittleZenWindow()) {
      return;
    }
    const urlbar = gURLBar.textbox || document.getElementById("urlbar");

    safely("followZenGap", followZenGap);
    safely("tidyMenuSeparators", tidyMenuSeparators);
    afterStartup("setupIconPack", setupIconPack);
    safely("watchOptions", watchOptions);
    safely("watchUrlbarPosition", watchUrlbarPosition);
    safely("watchPipWindows", watchPipWindows);
    safely("watchMultiview", watchMultiview);
    safely("watchNewTabPage", watchNewTabPage);
    safely("watchZiaNewTabPage", watchZiaNewTabPage);
    safely("watchUrlbarWindowDrag", () => watchUrlbarWindowDrag(urlbar));
    safely("createWorkspaceSlot", createWorkspaceSlot);
    safely("watchTabAnimations", watchTabAnimations);
    safely("closeSplitTabsInPlace", closeSplitTabsInPlace);
    safely("throttleHighPollTabDrag", throttleHighPollTabDrag);
    safely("moveTabsLikeDia", moveTabsLikeDia);
    safely("hideTabListScrollbars", hideTabListScrollbars);
    safely("addFolderBounce", addFolderBounce);
    safely("keepFolderNamesInCollapsedSpaces", keepFolderNamesInCollapsedSpaces);
    safely("tuckAwayUnopenedPins", tuckAwayUnopenedPins);
    safely("revealOpenSubfolders", revealOpenSubfolders);
    safely("keepSeparatorWhenPinsTuck", keepSeparatorWhenPinsTuck);
    safely("keepTabsHiddenAfterActiveLeaves", keepTabsHiddenAfterActiveLeaves);
    safely("openKeptFolderNames", openKeptFolderNames);
    safely("nameNewGroupsInPlace", nameNewGroupsInPlace);
    safely("hintNameFields", hintNameFields);
    safely("holdSidebarAfterNaming", holdSidebarAfterNaming);
    safely("allowEmojiFolderIcons", allowEmojiFolderIcons);
    afterStartup("addFolderBookmarkItem", addFolderBookmarkItem);
    afterStartup("addSettingsMenuItem", addSettingsMenuItem);
    safely("hideWwwInUrlbar", hideWwwInUrlbar);
    afterStartup("watchRightEdges", watchRightEdges);
    ifOn("media-player", "watchMediaGlow", watchMediaGlow);
    ifOn("media-player", "cardForPositionlessMedia", cardForPositionlessMedia);
    safely("keepMediaCardsInPlace", keepMediaCardsInPlace);
    safely("watchTabSoundBars", watchTabSoundBars);
    safely("watchSelectedTabGlow", watchSelectedTabGlow);
    safely("watchSplitDrop", watchSplitDrop);
    safely("watchSplitPanes", watchSplitPanes);
    ifOn("find-bar", "watchFindBars", watchFindBars);
    afterStartup("watchSpaceColor", watchSpaceColor);
    safely("animateEssentialsAdds", animateEssentialsAdds);
    ifOn("undo-close", "watchUndoClose", watchUndoClose);
    ifOn("tab-numbers", "watchTabNumbers", watchTabNumbers);
    afterStartup("watchWelcome", watchWelcome);
    afterStartup("watchGlanceThumbs", watchGlanceThumbs);
    safely("watchGlanceLinks", watchGlanceLinks);
    safely("watchGlanceGenie", watchGlanceGenie);
    safely("placeSidebarToggle", placeSidebarToggle);
    afterStartup("watchButtonTooltips", watchButtonTooltips);
    afterStartup("watchTipCards", watchTipCards);
    afterStartup("watchSidebarPanels", watchSidebarPanels);
    safely("watchTypedAddress", watchTypedAddress);
    safely("setupAddressBarCommands", setupAddressBarCommands);
    safely("setupUrlbarActions", setupUrlbarActions);
    safely("guardAddressBarProviders", guardAddressBarProviders);
    safely("registerScrollActor", registerScrollActor);
    safely("registerPdfActor", registerPdfActor);
    safely("registerVideoActor", registerVideoActor);
    safely("watchVideoInView", watchVideoInView);
    safely("watchScrollInput", watchScrollInput);
    safely("createTitleElement", createTitleElement);
    safely("watchTitleOnly", watchTitleOnly);
    safely("watchCenteredAddress", watchCenteredAddress);
    safely("watchCenteredBar", watchCenteredBar);
    afterStartup("watchScreenshotButtons", watchScreenshotButtons);
    safely("watchUltra", watchUltra);
    afterStartup("addDownloadProgress", addDownloadProgress);
    afterStartup("flyFirstDownloadToButton", flyFirstDownloadToButton);
    afterStartup("flyDownloadRows", flyDownloadRows);
    afterStartup("watchDownloadDialog", watchDownloadDialog);
    afterStartup("addIconPicker", () => ifOn("icon-picker", "addIconPicker", addIconPicker));
    safely("watchCompactTopRow", watchCompactTopRow);
    afterStartup("watchOldIcons", watchOldIcons);
    safely("watchReopenedFolders", watchReopenedFolders);
    afterStartup("keepRoomForEssentials", keepRoomForEssentials);
    afterStartup("watchFolderColors", watchFolderColors);
    afterStartup("watchFolderIcon", watchFolderIcon);
    afterStartup("addFolderColorPicker", addFolderColorPicker);
    afterStartup("watchGroupColors", watchGroupColors);
    afterStartup("watchFolderCloseButtons", watchFolderCloseButtons);
    afterStartup("watchEmptyFolders", watchEmptyFolders);
    afterStartup("watchEssentialRows", watchEssentialRows);
    safely("watchSplitEssentials", watchSplitEssentials);
    safely("watchLightSpace", watchLightSpace);
    afterStartup("watchSidebarPaint", watchSidebarPaint);
    safely("watchWindowButtonsSide", watchWindowButtonsSide);
    afterStartup("addTabHoverCards", addTabHoverCards);

    gBrowser.tabContainer.addEventListener("TabSelect", () => {
      const browser = gBrowser.selectedBrowser;
      if (isLoading(browser) && !isErrorPage(browser)) {
        startLoader(0.25,  true);
      } else {
        cancelLoader();
      }
      snapColorForTab(browser);
      scheduleColor(60);
      scheduleColor(400);
      updateTitle();
    });

    gBrowser.tabContainer.addEventListener("TabAttrModified", (event) => {
      if (event.target === gBrowser.selectedTab) {
        updateTitle();
      }
    });

    const { STATE_START, STATE_STOP, STATE_IS_WINDOW } = Ci.nsIWebProgressListener;
    const { LOCATION_CHANGE_SAME_DOCUMENT, LOCATION_CHANGE_ERROR_PAGE } = Ci.nsIWebProgressListener;

    gBrowser.addTabsProgressListener({
      onStateChange(browser, webProgress, request, stateFlags) {
        if (webProgress.isTopLevel && stateFlags & STATE_START) {
          blankLoadingNewTabAddress(browser, request);
        }
        if (!webProgress.isTopLevel || !(stateFlags & STATE_IS_WINDOW)) {
          return;
        }
        if (browser !== gBrowser.selectedBrowser) {
          return;
        }
        if (stateFlags & STATE_START) {
          scrollPositions.delete(browser);
          startLoader();
          colorRequestId++;
        } else if (stateFlags & STATE_STOP) {
          if (isErrorPage(browser)) {
            cancelLoader();
            showColor(ERROR_PAGE_COLOR);
          } else {
            finishLoader();
            scheduleColor(50);
            scheduleColor(800);
            scheduleColor(2000);
            scheduleColor(4500);
          }
          updateTitle();
        }
      },

      onProgressChange(browser, webProgress, request, curSelf, maxSelf, curTotal, maxTotal) {
        if (browser === gBrowser.selectedBrowser && maxTotal > 0) {
          reportRealProgress(curTotal / maxTotal);
        }
      },

      onLocationChange(browser, webProgress, request, location, flags) {
        if (!webProgress.isTopLevel) {
          return;
        }
        redirectBlankNewTab(browser, location, flags);
        keepNewTabAddressEmpty(browser, location);

        if (flags & LOCATION_CHANGE_ERROR_PAGE) {
          errorBrowsers.add(browser);
        } else if (!(flags & LOCATION_CHANGE_SAME_DOCUMENT)) {
          errorBrowsers.delete(browser);
          scrollPositions.delete(browser);
        }
        if (browser !== gBrowser.selectedBrowser) {
          return;
        }
        if (flags & LOCATION_CHANGE_ERROR_PAGE) {
          cancelLoader();
          showColor(ERROR_PAGE_COLOR);
        } else if (flags & LOCATION_CHANGE_SAME_DOCUMENT) {
          scheduleColor(150);
        } else {
          const known = rememberedSiteColor(browser);
          if (known) {
            applyColor(known);
          }
        }
        updateTitle();
      },
    });

    new MutationObserver(updateTitle).observe(urlbar, {
      attributes: true,
      attributeFilter: ["pageproxystate"],
    });

    urlbar.addEventListener("mouseenter", rememberClosedText);
    urlbar.addEventListener(
      "mousedown",
      () => {
        rememberClosedText();
        clickedUrlbarAt = Date.now();
      },
      true
    );
    const rememberBottomBarSoon = () => {
      if (sessionReady && urlbarAtBottom()) {
        requestAnimationFrame(rememberClosedText);
      }
    };
    gBrowser.tabContainer.addEventListener("TabSelect", rememberBottomBarSoon);
    window.addEventListener("resize", rememberBottomBarSoon);
    afterStartup("rememberClosedText", () => {
      if (urlbarAtBottom()) {
        rememberClosedText();
      }
    });
    new MutationObserver(alignOpenedUrlbarSoon).observe(urlbar, {
      attributes: true,
      attributeFilter: ["breakout-extend"],
    });
    window.addEventListener("resize", alignOpenedUrlbarSoon);

    safely("keepWholeUrlSelected", () => keepWholeUrlSelected(urlbar));
    afterStartup("addCopyLinkButton", addCopyLinkButton);
    safely("addToastCloseButtons", addToastCloseButtons);
    safely("suckInEssentialGlances", suckInEssentialGlances);
    safely("animateNavButtons", animateNavButtons);
    safely("springReloadHover", springReloadHover);
    afterStartup("watchEdgeGlow", watchEdgeGlow);
    safely("accelerateWorkspaceSwitches", accelerateWorkspaceSwitches);
    safely("fixSameSpaceTabSwitch", fixSameSpaceTabSwitch);
    afterStartup("watchExtensionIcons", watchExtensionIcons);
    safely("keepSidebarUnscrolledSideways", keepSidebarUnscrolledSideways);
    safely("watchColorDrift", watchColorDrift);
    safely("watchPopUpColor", watchPopUpColor);
    afterStartup("addToolbarColorMenuItems", addToolbarColorMenuItems);
    safely("quietZenHaptics", quietZenHaptics);
    safely("watchHapticsMute", watchHapticsMute);
    afterStartup("watchUnloadable", watchUnloadable);
    safely("watchPageFullscreen", watchPageFullscreen);
    safely("watchSwipeArrow", watchSwipeArrow);
    safely("revertTypedTextOnLeave", () => revertTypedTextOnLeave(urlbar));
    safely("neverShowScheme", neverShowScheme);
    afterStartup("dressLibrary", dressLibrary);
    safely("patchZenLibraryCore", patchZenLibraryCore);
    safely("clearLibraryBadgeSoon", clearLibraryBadgeSoon);
    afterStartup("loadTidyDownloads", loadTidyDownloads);
    safely("watchLiquidGlass", watchLiquidGlass);
    afterStartup("fixSettingsConditions", fixSettingsConditions);
    afterStartup("watchInstallCount", watchInstallCount);

    afterStartup("updateColor", updateColor);
    updateTitle();
  }

  const queueStart = () => {
    if (startupStopped || isLittleZenWindow()) {
      return;
    }
    safely("applyZenDefaults", applyZenDefaults);
    whenSessionReady(() => {
      if (!startupStopped) {
        startupTimer = setTimeout(() => {
          startupTimer = 0;
          if (!startupStopped) {
            safely("start", start);
          }
        }, 0);
      }
    });
  };

  if (window.gBrowserInit?.delayedStartupFinished) {
    queueStart();
  } else {
    const observer = (subject) => {
      if (subject === window) {
        Services.obs.removeObserver(observer, "browser-delayed-startup-finished");
        queueStart();
      }
    };
    Services.obs.addObserver(observer, "browser-delayed-startup-finished");
  }
})();
