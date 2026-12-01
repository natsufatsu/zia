  // ---------- Zen's Library: Clear in Downloads, and rows measured off the tabs
  // Off with "Zen's own Library look" (zia.library.zen-look): Zia leaves the
  // Library as Zen draws it (24-library.css is off then too).
  const LIBRARY_ZEN_LOOK_PREF = "zia.library.zen-look";
  const libraryZenLook = () => Services.prefs.getBoolPref(LIBRARY_ZEN_LOOK_PREF, false);

  function setStyleIfChanged(el, name, value) {
    if (!el) {
      return;
    }
    const next = value ?? "";
    if (el.style.getPropertyValue(name) !== next) {
      setStyle(el, name, value);
    }
  }

  // The Library's rows (and the downloads that fan out above its button)
  // take the tabs' own padding before the icon and gap after it, measured
  // off a tab as the Bookmarks and History panels' rows are
  // (28h-sidebar-panels.js)
  function matchLibraryRowsToTabs(library = document.querySelector("zen-library")) {
    if (!library) {
      return;
    }
    const sizes = tabMeasurements();
    if (!sizes) {
      return;
    }
    // Scope to <zen-library> rather than :root so opening the Library doesn't
    // re-style every tab and node in the window.
    setStyleIfChanged(library, "--zia-lib-row-pad", sizes["--zia-row-pad"]);
    setStyleIfChanged(library, "--zia-lib-icon-gap", sizes["--zia-row-icon-gap"]);
    library.__ziaRowsMeasured = true;
  }

  // ---------- Media's tiles catch the light
  // Over a picture in the Library's Media, the tile leans a little towards
  // the cursor, its fine edge lights up nearest it, and the picture on it
  // lifts a touch, its shadow falling the other way (24-library.css draws
  // it from where the cursor is, set here). Still for anyone whose system
  // asks for less motion.
  function liftMediaUnderCursor(library) {
    const still = window.matchMedia("(prefers-reduced-motion: reduce)");
    const TILT = 8;
    let current = null;
    let pendingEvent = null;
    let moveRaf = 0;
    const settle = (item) => {
      if (!item) {
        return;
      }
      item.removeAttribute("zia-lifting");
      item.setAttribute("zia-settling", "true");
      clearTimeout(item.__ziaSettleTimer);
      item.__ziaSettleTimer = setTimeout(() => {
        item.__ziaSettleTimer = 0;
        item.removeAttribute("zia-settling");
      }, 460);
      for (const name of ["--zia-lift-rx", "--zia-lift-ry", "--zia-lift-sx", "--zia-lift-sy", "--zia-lift-mx", "--zia-lift-my", "--zia-lift"]) {
        item.style.removeProperty(name);
      }
    };
    const applyMove = () => {
      moveRaf = 0;
      const event = pendingEvent;
      pendingEvent = null;
      if (!event) {
        return;
      }
      const item = event.target.closest?.(".zen-library-media-item");
      if (item !== current) {
        settle(current);
        current = item;
      }
      if (!item || still.matches || libraryZenLook()) {
        return;
      }
      clearTimeout(item.__ziaSettleTimer);
      item.removeAttribute("zia-settling");
      const box = item.getBoundingClientRect();
      if (!box.width || !box.height) {
        return;
      }
      const x = Math.min(1, Math.max(0, (event.clientX - box.left) / box.width));
      const y = Math.min(1, Math.max(0, (event.clientY - box.top) / box.height));
      item.setAttribute("zia-lifting", "true");
      item.style.setProperty("--zia-lift", "1");
      item.style.setProperty("--zia-lift-ry", `${((x - 0.5) * 2 * TILT).toFixed(2)}deg`);
      item.style.setProperty("--zia-lift-rx", `${((0.5 - y) * 2 * TILT).toFixed(2)}deg`);
      item.style.setProperty("--zia-lift-sx", `${(-(x - 0.5) * 8).toFixed(1)}px`);
      item.style.setProperty("--zia-lift-sy", `${(-(y - 0.5) * 8).toFixed(1)}px`);
      item.style.setProperty("--zia-lift-mx", `${(x * 100).toFixed(1)}%`);
      item.style.setProperty("--zia-lift-my", `${(y * 100).toFixed(1)}%`);
    };
    library.addEventListener("pointermove", (event) => {
      pendingEvent = event;
      if (!moveRaf) {
        moveRaf = requestAnimationFrame(applyMove);
      }
    });
    library.addEventListener("pointerleave", () => {
      pendingEvent = null;
      if (moveRaf) {
        cancelAnimationFrame(moveRaf);
        moveRaf = 0;
      }
      settle(current);
      current = null;
    });
  }

  // ---------- The chosen section's tile slides between sections
  // One lit tile behind the section buttons, moved to the chosen one, so
  // choosing another slides it there along the column, with Zia's spring,
  // rather than one going out and the other coming on (24-library.css).
  // Each space's card in the Library light or dark as that space makes the window (Zen's own
  // call for it, from its colour), whatever the space now open: a light space's card had white
  // text in a dark one, and the other way round, its tabs too (24-library.css, #514)
  function inkLibrarySpaces(library) {
    for (const card of library.querySelectorAll(".zen-library-space[data-uuid]")) {
      const space = window.gZenWorkspaces?.getWorkspaceFromId?.(card.dataset.uuid);
      const dark = space ? window.gZenThemePicker?.getGradientForWorkspace?.(space, { getGradient: false })?.isDarkMode : undefined;
      if (typeof dark === "boolean" && card.getAttribute("zia-card-dark") !== String(dark)) {
        card.setAttribute("zia-card-dark", String(dark));
      }
    }
  }

  // Advanced Tab Groups' groups in the Library's Spaces get their folder icon too: Zen copies
  // each row bare and fills a folder's icon box itself, but a group's box is one Advanced Tab
  // Groups adds to the real group (its folder look), so the copy had none and its name sat
  // beside an empty space (#567). The copy takes the real group's box as it is now.
  function iconLibraryGroups(library) {
    for (const copy of library.querySelectorAll("tab-group[zen-library-copy][atg-folder-look]:not([split-view-group])")) {
      const head = copy.querySelector(":scope > .tab-group-label-container");
      if (!head || head.querySelector(":scope > .tab-group-folder-icon") || !copy.id.endsWith("-copy")) {
        continue;
      }
      const real = document.getElementById(copy.id.slice(0, -"-copy".length));
      const box = real?.localName === "tab-group" ? real.querySelector(":scope > .tab-group-label-container > .tab-group-folder-icon") : null;
      if (!box) {
        continue;
      }
      const clone = box.cloneNode(true);
      for (const el of clone.querySelectorAll("[id]")) {
        el.removeAttribute("id");
      }
      head.prepend(clone);
    }
  }

  // How far the page beside the open Library covers its edge, measured as it is (24-library.css
  // keeps the Library clear of it by that much): Zen moves the page aside by its own reckoning
  // of the gaps round it, not Zia's, so it fell short or over by a few pixels, more or less
  // with the sidebar pinned or hidden (#476, #512)
  function fitLibraryToPage(library) {
    clearTimeout(library.__ziaOverlapTimer);
    const measure = () => {
      library.__ziaOverlapTimer = 0;
      if (!library.hasAttribute("open")) {
        return;
      }
      const pageEl = document.getElementById("zen-appcontent-wrapper");
      const getBounds = window.windowUtils?.getBoundsWithoutFlushing;
      const page = getBounds ? getBounds.call(window.windowUtils, pageEl) : pageEl?.getBoundingClientRect();
      const box = getBounds ? getBounds.call(window.windowUtils, library) : library.getBoundingClientRect();
      if (!page?.width || !box?.width) {
        return;
      }
      const onRight = root.getAttribute("zen-right-side") === "true";
      const overlap = Math.max(0, Math.ceil(onRight ? page.right - box.left : box.right - page.left));
      setStyleIfChanged(library, "--zia-lib-page-overlap", overlap ? `${overlap}px` : null);
    };
    // Measure once after Zen's opening slide settles without flushing layout per frame.
    library.__ziaOverlapTimer = setTimeout(measure, 480);
  }

  function railLibrarySections(library) {
    if (!library.hasAttribute("open")) {
      return;
    }
    const column = library.querySelector("#zen-library-sidebar-tabs");
    if (!column) {
      return;
    }
    let rail = column.querySelector(":scope > .zia-library-rail");
    // (none with Zen's own Library look: unstyled but for its glass edge, it sat
    // as an empty box under the sections)
    if (libraryZenLook()) {
      rail?.remove();
      return;
    }
    if (!rail) {
      rail = document.createElementNS(XHTML_NS, "div");
      rail.className = "zia-library-rail";
      column.appendChild(rail);
      column.__ziaScrollTop = 0;
      column.addEventListener("scroll", () => {
        column.__ziaScrollTop = column.scrollTop;
      }, { passive: true });
      new ResizeObserver(() => placeRail(column, rail, true)).observe(column);
    }
    placeRail(column, rail, !rail.hasAttribute("placed"));
  }

  function placeRail(column, rail, instantly) {
    const tab = column.querySelector(".zen-library-tab[active]");
    if (!tab) {
      rail.hidden = true;
      return;
    }
    const sectionId = tab.dataset?.section || "";
    if (!instantly && rail.hasAttribute("placed") && rail.dataset.ziaSection === sectionId) {
      return;
    }
    const ub = window.windowUtils?.getBoundsWithoutFlushing;
    const tRect = ub ? ub.call(window.windowUtils, tab) : null;
    const cRect = tRect && tRect.height > 0 ? ub.call(window.windowUtils, column) : null;
    const height = (tRect && tRect.height > 0) ? tRect.height : tab.offsetHeight;
    if (!height) {
      return;
    }
    const top = (tRect && tRect.height > 0 && cRect) ? (tRect.top - cRect.top + (column.__ziaScrollTop || 0)) : tab.offsetTop;
    const moved = rail.hasAttribute("placed") && rail.style.transform !== `translateY(${top}px)`;
    rail.hidden = false;
    rail.dataset.ziaSection = sectionId;
    rail.toggleAttribute("instant", instantly);
    rail.style.height = `${height}px`;
    rail.style.transform = `translateY(${top}px)`;
    rail.setAttribute("placed", "true");
    if (instantly) {
      requestAnimationFrame(() => rail.removeAttribute("instant"));
    } else if (moved && ultraOn()) {
      // (with Ultra on, it stretches and squashes on the way, 28s-ultra.js)
      ultraRailSquash(rail);
    }
  }

  // ---------- The Library button's picture of the last download clears itself
  // Zen leaves a small picture of the last download on the Library button
  // until the button is next hovered. It shows as the file flies in, then
  // clears a few seconds later (a download under way keeps its ring).
  function clearLibraryBadgeSoon() {
    const foot = document.getElementById("zen-sidebar-foot-buttons");
    if (!foot) {
      return;
    }
    let timer = null;
    const check = () => {
      clearTimeout(timer);
      if (!foot.hasAttribute("zen-library-badge")) {
        return;
      }
      timer = setTimeout(() => {
        const badge = document.getElementById("library-button-badge");
        if (!badge?.hasAttribute("downloading") && !foot.hasAttribute("zen-library-stack-open")) {
          foot.removeAttribute("zen-library-badge");
        }
      }, 4000);
    };
    new MutationObserver(check).observe(foot, { attributes: true, attributeFilter: ["zen-library-badge"] });
    check();
  }

  // ---------- Clear in the Library's Downloads and History
  // Zen's Library can only remove downloads one by one: Clear does what Firefox's
  // Clear Downloads does (finished ones leave the list and history, the files stay).
  // Zen redraws the section, so it's put back whenever missing. History's Clear
  // opens Firefox's Clear browsing data dialog.
  // ---------- Keep visited Library sections alive, virtualize large Space strips,
  // and downscale/throttle Downloads previews (fixes Zen's Library freeze & close wipe)
    const LIB_STRIP_EVENTS = [
      "TabOpen", "TabClose", "TabMove", "TabPinned", "TabUnpinned", "TabHide", "TabShow",
      "TabAttrModified", "TabGrouped", "TabUngrouped", "TabGroupCreate", "TabGroupRemoved", "TabGroupMoved",
    ];
    const LIB_SHOWN_ATTRS = ["label", "image", "pending", "muted", "soundplaying"];
    const LIB_GROUP_TAGS = new Set(["tab-group", "zen-folder", "tab-split-view-wrapper"]);
    const LIB_CHUNK_THRESHOLD = 20;
    const LIB_ROW_H = 36;
    const LIB_OVERSCAN = 3;
    const EMPTY_THUMB_SVG = "data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg'/>";

    function renameCopyIds(copy) {
      copy.setAttribute("zen-library-copy", "true");
      if (copy.id) {
        copy.id = `${copy.id}-copy`;
      }
      for (const el of copy.querySelectorAll("[id]")) {
        el.id = `${el.id}-copy`;
      }
    }

    function spaceIdForTarget(target) {
      return (
        target?.getAttribute?.("zen-workspace-id") ??
        target?.closest?.("[zen-workspace-id]")?.getAttribute("zen-workspace-id") ??
        null
      );
    }

    function flattenSpaceRows(section, space) {
      const rows = [];
      const walk = (container, depth) => {
        for (let el = container?.firstElementChild; el; el = el.nextElementSibling) {
          if (el.nodeType !== Node.ELEMENT_NODE || el.hasAttribute("hidden") || el.hasAttribute("zen-empty-tab") || el.closing || el.classList.contains("zen-tab-group-start")) {
            continue;
          }
          if (gBrowser.isTab(el)) {
            rows.push({ kind: "tab", node: el, depth });
            continue;
          }
          if (LIB_GROUP_TAGS.has(el.localName)) {
            if (el.hasAttribute("split-view-group")) {
              rows.push({ kind: "split", node: el, depth });
              continue;
            }
            const collapsed = section.__ziaCollapsed?.has(el) ? section.__ziaCollapsed.get(el) : el.hasAttribute("collapsed");
            rows.push({ kind: "group", node: el, depth, collapsed });
            if (!collapsed) {
              walk(el.querySelector(":scope > .tab-group-container") ?? el, depth + 1);
            }
            continue;
          }
          if (el.querySelector("tab, tab-group, zen-folder")) {
            walk(el, depth);
          } else {
            rows.push({ kind: "node", node: el, depth });
          }
        }
      };
      walk(space?.pinnedTabsContainer, 0);
      walk(space?.tabsContainer, 0);
      return rows;
    }

    function buildVirtualCopy(section, card, item) {
      const pool = (card.__ziaCopyPool ||= new WeakMap());
      let copy = pool.get(item.node);
      if (!copy) {
        if (item.kind === "tab") {
          copy = item.node.cloneNode(false);
          renameCopyIds(copy);
          copy.removeAttribute("selected");
          copy.removeAttribute("visuallyselected");
          copy.removeAttribute("multiselected");
          copy.__ziaReal = item.node;
          if (item.node.glanceTab) {
            copy.initialize?.();
            const gCopy = buildVirtualCopy(section, card, { kind: "tab", node: item.node.glanceTab, depth: 0 });
            copy.querySelector(".tab-content")?.appendChild(gCopy);
          }
        } else if (item.kind === "split") {
          copy = item.node.cloneNode(false);
          renameCopyIds(copy);
          copy.__ziaReal = item.node;
          const inner = item.node.querySelector(":scope > .tab-group-container") ?? item.node;
          for (const ch of inner.children) {
            if (!ch.hasAttribute("hidden") && !ch.closing && gBrowser.isTab(ch)) {
              copy.appendChild(buildVirtualCopy(section, card, { kind: "tab", node: ch, depth: 0 }));
            }
          }
        } else if (item.kind === "group") {
          copy = item.node.cloneNode(false);
          renameCopyIds(copy);
          copy.toggleAttribute("collapsed", !!item.collapsed);
          copy.__ziaReal = item.node;
          const icon = copy.querySelector(".tab-group-folder-icon");
          const realIcon = item.node.querySelector(".tab-group-folder-icon");
          if (icon && realIcon) {
            icon.replaceChildren(...[...realIcon.children].map((c) => c.cloneNode(true)));
          }
          const head = copy.querySelector(":scope > .tab-group-label-container");
          const realHead = item.node.querySelector(":scope > .tab-group-label-container > .tab-group-folder-icon");
          if (head && !head.querySelector(":scope > .tab-group-folder-icon") && realHead) {
            const clone = realHead.cloneNode(true);
            for (const el of clone.querySelectorAll("[id]")) {
              el.removeAttribute("id");
            }
            head.prepend(clone);
          }
        } else {
          copy = item.node.cloneNode(true);
          renameCopyIds(copy);
        }
        pool.set(item.node, copy);
      } else if (item.kind === "group") {
        copy.toggleAttribute("collapsed", !!item.collapsed);
        window.gZenFolders?.updateFolderIcon?.(copy);
      }
      if (item.depth > 0) {
        copy.setAttribute("data-zia-depth", String(Math.min(2, item.depth)));
      } else {
        copy.removeAttribute("data-zia-depth");
      }
      return copy;
    }

    function attachVirtualHandlers(section, card, strip) {
      if (strip.__ziaChunkHandlers) {
        return;
      }
      strip.__ziaChunkHandlers = true;
      strip.addEventListener("click", (event) => {
        const label = event.target.closest?.(".tab-group-label-container");
        if (label) {
          const copy = label.closest("tab-group, zen-folder, tab-split-view-wrapper");
          const realGroup = copy?.__ziaReal;
          if (!realGroup) {
            return;
          }
          if (event.target.closest(".tab-reset-button")) {
            event.stopPropagation();
            return;
          }
          event.stopPropagation();
          event.preventDefault();
          const wasCollapsed = section.__ziaCollapsed?.has(realGroup) ? section.__ziaCollapsed.get(realGroup) : copy.hasAttribute("collapsed");
          const next = !wasCollapsed;
          section.__ziaCollapsed ||= new WeakMap();
          section.__ziaCollapsed.set(realGroup, next);
          const space = window.gZenWorkspaces?.workspaceElement?.(card.dataset.uuid);
          if (card.__ziaVirtualState && space) {
            card.__ziaVirtualState.rows = flattenSpaceRows(section, space);
            renderVirtualWindow(section, card, true);
          }
          return;
        }
        const copyTab = event.target.closest?.("tab");
        const realTab = copyTab?.__ziaReal;
        if (!realTab) {
          return;
        }
        event.stopPropagation();
        event.preventDefault();
        if (event.target.closest(".tab-close-button")) {
          window.gZenVerticalTabsManager?.animateItemClose?.(copyTab);
          gBrowser.removeTab(realTab, { animate: true });
          const st = card.__ziaVirtualState;
          if (st) {
            st.rows = st.rows.filter((r) => r.node !== realTab);
            renderVirtualWindow(section, card, true);
          }
          return;
        }
        gBrowser.selectedTab = realTab;
        section.library?.constructor?.toggle?.();
      }, true);

      strip.addEventListener("contextmenu", (event) => {
        const label = event.target.closest?.(".tab-group-label-container");
        let real = null;
        if (label) {
          const copyGroup = label.closest("tab-group, zen-folder, tab-split-view-wrapper");
          real = copyGroup?.__ziaReal?.labelElement?.parentElement || null;
        } else {
          real = event.target.closest?.("tab")?.__ziaReal || null;
        }
        if (!real) {
          return;
        }
        const menu = document.getElementById(real.getAttribute("context"));
        event.preventDefault();
        event.stopPropagation();
        if (!menu) {
          return;
        }
        const trigger = new MouseEvent("ZenLibraryContextMenu", { screenX: event.screenX, screenY: event.screenY });
        real.dispatchEvent(trigger);
        menu.openPopupAtScreen(event.screenX, event.screenY, true, trigger);
      });
    }

    function renderVirtualWindow(section, card, force = false) {
      const st = card.__ziaVirtualState;
      const strip = card.querySelector(".zen-library-space-tabs");
      const body = card.querySelector(".zen-library-space-body");
      if (!st || !strip || !body) {
        return;
      }
      const rowH = st.rowH || LIB_ROW_H;
      const viewH = body.clientHeight || 720;
      const scrollTop = body.scrollTop || 0;
      const visFirst = Math.max(0, Math.floor(scrollTop / rowH));
      const visLast = Math.min(st.rows.length, Math.ceil((scrollTop + viewH) / rowH));

      if (!force && st.start <= visFirst && st.end >= visLast && Math.abs(visFirst - st.start) <= LIB_OVERSCAN + 4) {
        return;
      }
      const nextStart = Math.max(0, visFirst - LIB_OVERSCAN);
      const nextEnd = Math.min(st.rows.length, visLast + LIB_OVERSCAN);
      st.start = nextStart;
      st.end = nextEnd;

      st.topSpacer.style.height = `${nextStart * rowH}px`;
      st.bottomSpacer.style.height = `${Math.max(0, st.rows.length - nextEnd) * rowH}px`;

      const frag = document.createDocumentFragment();
      frag.appendChild(st.sentinel);
      frag.appendChild(st.topSpacer);
      for (let i = nextStart; i < nextEnd; i++) {
        frag.appendChild(buildVirtualCopy(section, card, st.rows[i]));
      }
      frag.appendChild(st.bottomSpacer);
      strip.replaceChildren(frag);
    }

    function cancelChunkFill(card) {
      if (card?.__ziaScrollFrame) {
        cancelAnimationFrame(card.__ziaScrollFrame);
        card.__ziaScrollFrame = 0;
      }
    }

    function mountVirtualSpaceCard(section, card, space) {
      const strip = card.querySelector(".zen-library-space-tabs");
      const body = card.querySelector(".zen-library-space-body");
      if (!strip || !body) {
        return false;
      }
      const rows = flattenSpaceRows(section, space);
      if (rows.length <= LIB_CHUNK_THRESHOLD) {
        return false;
      }
      attachVirtualHandlers(section, card, strip);
      const sentinel = document.createElementNS(XHTML_NS, "div");
      sentinel.className = "zia-lib-chunk-sentinel";
      sentinel.hidden = true;
      const topSpacer = document.createElementNS(XHTML_NS, "div");
      topSpacer.className = "zia-lib-spacer";
      const bottomSpacer = document.createElementNS(XHTML_NS, "div");
      bottomSpacer.className = "zia-lib-spacer";

      card.__ziaVirtualState = { rows, rowH: LIB_ROW_H, start: -1, end: -1, sentinel, topSpacer, bottomSpacer };
      renderVirtualWindow(section, card, true);

      if (!body.__ziaVirtualScroll) {
        body.__ziaVirtualScroll = () => {
          if (card.__ziaScrollFrame) {
            return;
          }
          card.__ziaScrollFrame = requestAnimationFrame(() => {
            card.__ziaScrollFrame = 0;
            renderVirtualWindow(section, card, false);
          });
        };
        body.addEventListener("scroll", body.__ziaVirtualScroll, { passive: true });
      }
      return true;
    }

    function withCardObserverIntercepted(section, fn) {
      const PrevIO = window.IntersectionObserver;
      if (section.__ziaHasObserver || typeof PrevIO !== "function") {
        return fn();
      }
      const pendingCards = [];
      let cardRaf = 0;
      const filterUnhandledCards = (entries) => entries.filter((e) => {
        const card = e.target;
        if (!card || card.__ziaVirtualState) {
          return false;
        }
        const strip = card.querySelector?.(".zen-library-space-tabs");
        return !strip || !strip.childElementCount;
      });
      const pumpCards = () => {
        cardRaf = 0;
        if (!section.isConnected || section.hidden || (section.library && !section.library.hasAttribute("open"))) {
          pendingCards.length = 0;
          return;
        }
        // Hold non-active card population until the slide-open spring settles so
        // DOM insertions don't cause mid-animation frame drops.
        if (section.library?.hasAttribute("transitioning") && performance.now() < (section.__ziaOpenHoldUntil || 0)) {
          cardRaf = requestAnimationFrame(pumpCards);
          return;
        }
        const next = pendingCards.shift();
        if (next) {
          prepareLargeSpaceCards(section, [next.entry.target]);
          const unhandled = filterUnhandledCards([next.entry]);
          if (unhandled.length) {
            next.callback(unhandled, next.obs);
          }
        }
        if (pendingCards.length) {
          cardRaf = requestAnimationFrame(pumpCards);
        }
      };
      section.__ziaCancelCardQueue = () => {
        pendingCards.length = 0;
        if (cardRaf) {
          cancelAnimationFrame(cardRaf);
          cardRaf = 0;
        }
      };
      window.IntersectionObserver = class extends PrevIO {
        constructor(callback, options) {
          if (options?.root?.classList?.contains?.("zen-library-spaces")) {
            section.__ziaHasObserver = true;
            super((entries, obs) => {
              const activeId = window.gZenWorkspaces?.activeWorkspace;
              const immediate = [];
              for (const entry of entries) {
                if (!entry.isIntersecting || !entry.target?.dataset?.uuid) {
                  continue;
                }
                if (entry.target.dataset.uuid === activeId || entry.target.querySelector(".zen-library-space-tabs")?.childElementCount) {
                  immediate.push(entry);
                } else {
                  pendingCards.push({ entry, callback, obs });
                }
              }
              if (immediate.length) {
                prepareLargeSpaceCards(section, immediate.map((e) => e.target));
                const unhandled = filterUnhandledCards(immediate);
                if (unhandled.length) {
                  callback(unhandled, obs);
                }
              }
              if (pendingCards.length && !cardRaf) {
                cardRaf = requestAnimationFrame(pumpCards);
              }
            }, options);
            return;
          }
          super(callback, options);
        }
      };
      try {
        return fn();
      } finally {
        window.IntersectionObserver = PrevIO;
      }
    }

    function prepareLargeSpaceCards(section, cards) {
      for (const card of cards) {
        const uuid = card.dataset.uuid;
        const strip = card.querySelector(".zen-library-space-tabs");
        if (!strip) {
          continue;
        }
        if (section.__ziaCleanSpaces?.has(uuid) && card.__ziaStripStash && !strip.childElementCount) {
          strip.appendChild(card.__ziaStripStash);
          card.__ziaStripStash = null;
          continue;
        }
        if (strip.childElementCount) {
          continue;
        }
        const space = window.gZenWorkspaces?.workspaceElement?.(uuid);
        if (space) {
          mountVirtualSpaceCard(section, card, space);
        }
      }
    }

    function patchZenLibraryCore() {
      if (patchZenLibraryCore.done) {
        return;
      }
      patchZenLibraryCore.done = true;

      // Avoid full-window style invalidation from background --zen-library-stack-height updates
      // when the hover download stack isn't open or height didn't change.
      const guardStackHeightHost = (host) => {
        if (!host || host.__ziaStackGuarded) {
          return;
        }
        host.__ziaStackGuarded = true;
        const origSetProp = host.style.setProperty.bind(host.style);
        host.style.setProperty = function (prop, val, priority) {
          if (prop === "--zen-library-stack-height") {
            const next = val ?? "";
            if (!host.hasAttribute("zen-library-stack-open")) {
              host.__ziaPendingStackHeight = next;
              return;
            }
            if (host.style.getPropertyValue(prop) === next) {
              return;
            }
          }
          return origSetProp(prop, val, priority);
        };
        new MutationObserver(() => {
          if (host.hasAttribute("zen-library-stack-open") && host.__ziaPendingStackHeight != null) {
            const pending = host.__ziaPendingStackHeight;
            host.__ziaPendingStackHeight = null;
            if (host.style.getPropertyValue("--zen-library-stack-height") !== pending) {
              origSetProp("--zen-library-stack-height", pending);
            }
          }
        }).observe(host, { attributes: true, attributeFilter: ["zen-library-stack-open"] });
      };
      guardStackHeightHost(document.getElementById("zen-sidebar-foot-buttons"));
      guardStackHeightHost(document.getElementById("TabsToolbar-customization-target"));

      // Patch Library custom elements synchronously on define() so connectedCallback
      // and first render never race customElements.whenDefined().then() microtasks.
      const cePatchers = new Map();
      const origCeDefine = window.customElements.define.bind(window.customElements);
      window.customElements.define = function (name, ctor, opts) {
        const entry = cePatchers.get(name);
        if (entry) {
          cePatchers.delete(name);
          try {
            entry.patch(ctor);
          } catch (err) {
            noteError(entry.label, err);
          }
        }
        return origCeDefine(name, ctor, opts);
      };
      const whenElementDefinedSync = (name, label, patch) => {
        const existing = window.customElements.get(name);
        if (existing) {
          try {
            patch(existing);
          } catch (err) {
            noteError(label, err);
          }
          return;
        }
        cePatchers.set(name, { label, patch });
      };

      whenElementDefinedSync("zen-library", "library: patch zen-library", (ZenLibraryCtor) => {
        const proto = ZenLibraryCtor?.prototype;
        if (!proto || proto.__ziaPatched) {
          return;
        }
        proto.__ziaPatched = true;

        // Avoid scaling/fading #navigator-toolbox (30k-75k tab nodes) during Library
        // open/close slides in expanded mode; clip non-inherited paint instead.
        const tb = document.getElementById("navigator-toolbox");
        if (tb && !tb.__ziaClipGuarded) {
          tb.__ziaClipGuarded = true;
          const origTbSet = tb.style.setProperty.bind(tb.style);
          const origTbRem = tb.style.removeProperty.bind(tb.style);
          const inCompactLib = () =>
            !!window.gZenCompactModeManager?.preference &&
            (Services.prefs.getBoolPref("zen.view.compact.hide-tabbar", false) ||
              Services.prefs.getBoolPref("zen.view.use-single-toolbar", false));
          let inLibProgress = false;
          const opDesc = Object.getOwnPropertyDescriptor(proto, "openProgress");
          if (opDesc?.set && opDesc?.get) {
            Object.defineProperty(proto, "openProgress", {
              configurable: true,
              get: opDesc.get,
              set(value) {
                inLibProgress = true;
                try {
                  if (!value && tb.style.clipPath) {
                    tb.style.clipPath = "";
                  }
                  return opDesc.set.call(this, value);
                } finally {
                  inLibProgress = false;
                }
              },
            });
          }
          tb.style.setProperty = function (prop, val, priority) {
            if (inLibProgress && !inCompactLib() && (prop === "transform" || prop === "opacity")) {
              if (prop === "opacity") {
                const clip = Number(val) < 0.85 ? "inset(100%)" : "";
                if (tb.style.clipPath !== clip) {
                  tb.style.clipPath = clip;
                }
              }
              return;
            }
            return origTbSet(prop, val, priority);
          };
          tb.style.removeProperty = function (prop) {
            if ((prop === "transform" || prop === "opacity") && tb.style.clipPath) {
              tb.style.clipPath = "";
            }
            return origTbRem(prop);
          };
        }

        const origAnimateProgress = ZenLibraryCtor.animateProgress;
        if (typeof origAnimateProgress === "function") {
          ZenLibraryCtor.animateProgress = function (target) {
            const lib = this.getInstance?.();
            if (lib?.__ziaHasRendered && !lib.hidden && lib.querySelector("link[rel='stylesheet']")?.sheet) {
              const origFlush = window.promiseDocumentFlushed;
              let restored = false;
              const restore = () => {
                if (!restored && window.promiseDocumentFlushed !== origFlush) {
                  restored = true;
                  window.promiseDocumentFlushed = origFlush;
                }
              };
              window.promiseDocumentFlushed = (fn) => {
                restore();
                try {
                  return Promise.resolve(fn?.());
                } catch {
                  return Promise.resolve();
                }
              };
              setTimeout(restore, 0);
            }
            return origAnimateProgress.call(this, target);
          };
        }

        const hiddenDesc = Object.getOwnPropertyDescriptor(proto, "isHidden");
        if (hiddenDesc?.set) {
          Object.defineProperty(proto, "isHidden", {
            configurable: true,
            set(value) {
              // Prevent ZenLibrary's 30s idle cleanup timer (#scheduleIdleCleanup) from clearing
              // #contentMounted / #stylesLoaded while we intentionally keep sections cached.
              if (value && this.__ziaHasRendered) {
                const origSetTimeout = window.setTimeout;
                const guarded = function (fn, delay, ...args) {
                  if (delay >= 25000) {
                    return 0;
                  }
                  return origSetTimeout.call(this, fn, delay, ...args);
                };
                window.setTimeout = guarded;
                queueMicrotask(() => {
                  if (window.setTimeout === guarded) {
                    window.setTimeout = origSetTimeout;
                  }
                });
                // Keep <zen-library> hidden via visibility:hidden + contain:strict instead of
                // display:none so closing/reopening skips frame destruction/reconstruction.
                this.requestUpdate();
                return;
              }
              return hiddenDesc.set.call(this, value);
            },
          });
        }

        const origShouldUpdate = proto.shouldUpdate;
        proto.shouldUpdate = function (changedProperties) {
          if (this.__ziaHasRendered && !this.hasAttribute("open") && !this.hasAttribute("transitioning")) {
            return false;
          }
          return origShouldUpdate ? origShouldUpdate.call(this, changedProperties) : true;
        };

        const origPerformUpdate = proto.performUpdate;
        proto.performUpdate = function () {
          const isOpeningOrOpen = this.hasAttribute("open") || this.hasAttribute("transitioning");
          if (isOpeningOrOpen && !this.__ziaRestoringMounted) {
            this.__ziaVisited ||= new Set();
            for (const sec of this.querySelectorAll("#zen-library-content > [data-section]")) {
              if (sec.dataset.section) {
                this.__ziaVisited.add(sec.dataset.section);
              }
            }
            if (this.activeTab) {
              this.__ziaVisited.add(this.activeTab);
            }
            const target = this.activeTab;
            if (target && this.__ziaVisited.size > 1 && this.zenLibrarySections) {
              this.__ziaRestoringMounted = true;
              try {
                for (const id of this.__ziaVisited) {
                  if (id !== target && id in this.zenLibrarySections) {
                    this.activeTab = id;
                  }
                }
                this.activeTab = target;
              } finally {
                this.__ziaRestoringMounted = false;
              }
            }
            this.__ziaHasRendered = true;
          }
          return origPerformUpdate.call(this);
        };
      });

      whenElementDefinedSync("zen-library-spaces-section", "library: patch zen-library-spaces", (SpacesCtor) => {
        const proto = SpacesCtor?.prototype;
        if (!proto || proto.__ziaPatched) {
          return;
        }
        proto.__ziaPatched = true;

        const STRIP_EVENTS_SET = new Set(LIB_STRIP_EVENTS);

        const syncCopyTabAttrs = (section, realTab, changed) => {
          if (!realTab || !gBrowser.isTab(realTab)) {
            return false;
          }
          const uuid = spaceIdForTarget(realTab);
          const card = uuid
            ? section.querySelector(`.zen-library-space[data-uuid="${CSS.escape(uuid)}"]`)
            : null;
          if (!card) {
            return false;
          }
          const strip = card.querySelector(".zen-library-space-tabs");
          const container = strip?.childElementCount ? strip : card.__ziaStripStash;
          if (!container) {
            return true;
          }
          let copy = realTab.id ? container.querySelector(`[id="${CSS.escape(`${realTab.id}-copy`)}"]`) : null;
          if (!copy) {
            for (const c of container.querySelectorAll("tab")) {
              if (c.__ziaReal === realTab || section.realElementFor?.(c) === realTab) {
                copy = c;
                break;
              }
            }
          }
          if (!copy) {
            return true;
          }
          const attrs = changed?.length ? changed : LIB_SHOWN_ATTRS;
          for (const attr of attrs) {
            if (!LIB_SHOWN_ATTRS.includes(attr)) {
              continue;
            }
            if (realTab.hasAttribute(attr)) {
              const v = realTab.getAttribute(attr);
              if (copy.getAttribute(attr) !== v) {
                copy.setAttribute(attr, v);
              }
            } else if (copy.hasAttribute(attr)) {
              copy.removeAttribute(attr);
            }
          }
          return true;
        };

        const markDirtySpace = (section, uuid) => {
          section.__ziaDirtySpaces ||= new Set();
          section.__ziaCleanSpaces ||= new Set();
          if (!uuid) {
            section.__ziaDirtySpaces.add("*");
            section.__ziaCleanSpaces.clear();
          } else {
            section.__ziaDirtySpaces.add(uuid);
            section.__ziaCleanSpaces.delete(uuid);
          }
        };

        const clearSpaceCard = (card) => {
          card.__ziaStripStash = null;
          card.__ziaVirtualState = null;
          card.querySelector(".zen-library-space-tabs")?.replaceChildren();
        };

        const flushDirtySpaces = (section, onlyActive = false) => {
          const dirty = section.__ziaDirtySpaces;
          if (!dirty || !dirty.size) {
            return;
          }
          const allDirty = dirty.has("*");
          const activeId = window.gZenWorkspaces?.activeWorkspace;
          const cards = [...section.querySelectorAll(".zen-library-space[data-uuid]")];
          for (const card of cards) {
            const uuid = card.dataset.uuid;
            if (onlyActive && uuid !== activeId) {
              continue;
            }
            if (allDirty || dirty.has(uuid)) {
              dirty.delete(uuid);
              clearSpaceCard(card);
            }
          }
          if (allDirty && !onlyActive) {
            dirty.clear();
          } else if (allDirty && activeId) {
            dirty.delete("*");
            for (const card of cards) {
              if (card.dataset.uuid !== activeId) {
                dirty.add(card.dataset.uuid);
              }
            }
          }
        };

        const origRequestUpdate = proto.requestUpdate;
        proto.requestUpdate = function (name, oldValue, options) {
          if (this.hasUpdated && this.library && (!this.library.hasAttribute("open") || this.hidden)) {
            this.__ziaSpacesDirtyUpdate = true;
            return;
          }
          return origRequestUpdate.call(this, name, oldValue, options);
        };

        const flushSpacesUpdate = function () {
          if (this.__ziaSpacesDirtyUpdate) {
            this.__ziaSpacesDirtyUpdate = false;
            origRequestUpdate.call(this);
          }
        };

        const scheduleWidthSettle = (section) => {
          clearTimeout(section.__ziaWidthSettleTimer);
          section.__ziaWidthSettleTimer = setTimeout(() => {
            section.__ziaWidthSettleTimer = 0;
            if (!section.isConnected || section.hidden || !section.library?.hasAttribute("open")) {
              return;
            }
            const w = section.library.style.getPropertyValue("--zen-library-content-width");
            if (parseFloat(w) > 0) {
              section.__ziaCachedContentWidth = w;
              section.__ziaWidthSettled = true;
              section.__ziaSpacesDirtyWidth = false;
            }
          }, 350);
        };

        const guardLibraryWidthStyle = (section) => {
          const lib = section.library;
          if (!lib || lib.__ziaSpaceWidthGuarded) {
            return;
          }
          lib.__ziaSpaceWidthGuarded = true;
          const origSet = lib.style.setProperty.bind(lib.style);
          lib.style.setProperty = function (prop, val, priority) {
            if (prop === "--zen-library-content-width") {
              const next = val ?? "";
              const cached = lib.style.getPropertyValue(prop);
              if (cached && cached === next) {
                return;
              }
              if (section.__ziaWidthSettled && next) {
                section.__ziaCachedContentWidth = next;
              }
            }
            return origSet(prop, val, priority);
          };
          const origQS = lib.querySelector.bind(lib);
          lib.querySelector = function (sel) {
            if (sel === "#zen-library-side") {
              const cached = lib.style.getPropertyValue("--zen-library-content-width");
              const busy = lib.hasAttribute("transitioning") || performance.now() < (section.__ziaOpenHoldUntil || 0);
              if (section.__ziaWidthSettled && cached && !section.__ziaSpacesDirtyWidth && busy) {
                return null;
              }
            }
            return origQS(sel);
          };
        };

        const installSpacesEventGuard = () => {
          if (window.__ziaSpacesGuardInstalled) {
            return;
          }
          window.__ziaSpacesGuardInstalled = true;
          let suppressingTurn = false;
          const suppressRefreshTimerForTurn = () => {
            if (suppressingTurn) {
              return;
            }
            suppressingTurn = true;
            const origTimeout = window.setTimeout;
            window.setTimeout = function (fn, delay, ...args) {
              if (delay === 100 && typeof fn === "function" && String(fn).includes("#refreshStrips")) {
                return 0;
              }
              return origTimeout.call(this, fn, delay, ...args);
            };
            Promise.resolve().then(() => {
              suppressingTurn = false;
              if (window.setTimeout !== origTimeout) {
                window.setTimeout = origTimeout;
              }
            });
          };
          const handleCaptureStripEvent = (event) => {
            const sec = document.querySelector("zen-library-spaces-section");
            if (!sec || sec.contains(event.target) || event.target?.hasAttribute?.("zen-library-copy")) {
              return;
            }
            if (event.type === "TabAttrModified") {
              if (event.detail?.changed?.some((a) => LIB_SHOWN_ATTRS.includes(a))) {
                syncCopyTabAttrs(sec, event.target, event.detail.changed);
              }
              suppressRefreshTimerForTurn();
              return;
            }
            const isOpen = !!sec.library?.hasAttribute("open") && !sec.hidden;
            const uuid = spaceIdForTarget(event.target);
            if (!isOpen) {
              markDirtySpace(sec, uuid);
              suppressRefreshTimerForTurn();
              return;
            }
            const card = uuid ? sec.querySelector(`.zen-library-space[data-uuid="${CSS.escape(uuid)}"]`) : null;
            if (card?.__ziaVirtualState) {
              clearTimeout(card.__ziaLiveStructTimer);
              card.__ziaLiveStructTimer = setTimeout(() => {
                card.__ziaLiveStructTimer = 0;
                const space = card.__ziaVirtualState && window.gZenWorkspaces?.workspaceElement?.(uuid);
                if (space && sec.isConnected) {
                  card.__ziaVirtualState.rows = flattenSpaceRows(sec, space);
                  renderVirtualWindow(sec, card, true);
                }
              }, 80);
              suppressRefreshTimerForTurn();
            }
          };
          for (const type of LIB_STRIP_EVENTS) {
            window.addEventListener(type, handleCaptureStripEvent, true);
          }
          const handleCaptureDataEvent = () => {
            const sec = document.querySelector("zen-library-spaces-section");
            if (!sec) {
              return;
            }
            sec.__ziaSpacesDirtyWidth = true;
            sec.__ziaWidthSettled = false;
            if (sec.library && (!sec.library.hasAttribute("open") || sec.hidden)) {
              sec.__ziaSpacesDirtyUpdate = true;
              markDirtySpace(sec, null);
            }
          };
          for (const type of ["ZenWorkspaceDataChanged", "ZenWorkspacesUIUpdate", "ZenCompactMode:Toggled"]) {
            window.addEventListener(type, handleCaptureDataEvent, true);
          }
          window.addEventListener("resize", () => {
            const sec = document.querySelector("zen-library-spaces-section");
            if (sec) {
              sec.__ziaSpacesDirtyWidth = true;
              sec.__ziaWidthSettled = false;
            }
          });
        };
        installSpacesEventGuard();

        const withCachedWidthGuard = (section, fn) => {
          const lib = section.library;
          const cached = lib?.style.getPropertyValue("--zen-library-content-width");
          if (!lib || !section.__ziaWidthSettled || !cached || section.__ziaSpacesDirtyWidth) {
            return fn();
          }
          const origQS = lib.querySelector;
          lib.querySelector = function (sel) {
            if (sel === "#zen-library-side") {
              return null;
            }
            return origQS.call(this, sel);
          };
          try {
            return fn();
          } finally {
            lib.querySelector = origQS;
          }
        };

        const cancelStashPump = (section) => {
          if (section.__ziaStashRaf) {
            cancelAnimationFrame(section.__ziaStashRaf);
            section.__ziaStashRaf = 0;
          }
        };

        const stashNonActiveCards = (section) => {
          const activeId = window.gZenWorkspaces?.activeWorkspace;
          section.__ziaCleanSpaces ||= new Set();
          for (const card of section.querySelectorAll(".zen-library-space[data-uuid]")) {
            const uuid = card.dataset.uuid;
            if (uuid === activeId) {
              continue;
            }
            const strip = card.querySelector(".zen-library-space-tabs");
            if (strip && strip.childElementCount && !section.__ziaDirtySpaces?.has(uuid) && !section.__ziaDirtySpaces?.has("*")) {
              const stash = document.createDocumentFragment();
              while (strip.firstChild) {
                stash.appendChild(strip.firstChild);
              }
              card.__ziaStripStash = stash;
              section.__ziaCleanSpaces.add(uuid);
            }
          }
        };

        const pumpStashedCards = (section) => {
          cancelStashPump(section);
          const activeId = window.gZenWorkspaces?.activeWorkspace;
          const queue = [...section.querySelectorAll(".zen-library-space[data-uuid]")]
            .filter((c) => c.dataset.uuid !== activeId && c.__ziaStripStash);
          if (!queue.length) {
            return;
          }
          const step = () => {
            section.__ziaStashRaf = 0;
            if (!section.isConnected || section.hidden || (section.library && !section.library.hasAttribute("open"))) {
              return;
            }
            // Wait until the slide-open spring settles before re-attaching non-active space strips
            // so neither Frame 0 nor mid-slide frames pay ContentRangeInserted style flushes.
            if (section.library?.hasAttribute("transitioning") && performance.now() < (section.__ziaOpenHoldUntil || 0)) {
              section.__ziaStashRaf = requestAnimationFrame(step);
              return;
            }
            while (queue.length) {
              const card = queue.shift();
              const uuid = card.dataset.uuid;
              const strip = card.querySelector(".zen-library-space-tabs");
              const stash = card.__ziaStripStash;
              if (!strip || !stash || section.__ziaDirtySpaces?.has(uuid) || section.__ziaDirtySpaces?.has("*")) {
                continue;
              }
              strip.appendChild(stash);
              card.__ziaStripStash = null;
              break;
            }
            if (queue.length) {
              section.__ziaStashRaf = requestAnimationFrame(step);
            }
          };
          section.__ziaStashRaf = requestAnimationFrame(step);
        };

        const origDisconnected = proto.disconnectedCallback;
        proto.disconnectedCallback = function () {
          this.__ziaHasObserver = false;
          this.__ziaCancelCardQueue?.();
          cancelStashPump(this);
          for (const card of this.querySelectorAll(".zen-library-space")) {
            clearTimeout(card.__ziaLiveStructTimer);
            card.__ziaLiveStructTimer = 0;
            cancelChunkFill(card);
            card.__ziaStripStash = null;
            card.__ziaVirtualState = null;
          }
          origDisconnected.call(this);
        };

        const origClosing = proto.onLibraryClosing;
        proto.onLibraryClosing = function () {
          this.__ziaCancelCardQueue?.();
          cancelStashPump(this);
          this.__ziaCleanSpaces ||= new Set();
          stashNonActiveCards(this);
          const preserved = [];
          for (const card of this.querySelectorAll(".zen-library-space[data-uuid]")) {
            cancelChunkFill(card);
            const strip = card.querySelector(".zen-library-space-tabs");
            const uuid = card.dataset.uuid;
            if (strip && strip.childElementCount && !this.__ziaDirtySpaces?.has(uuid) && !this.__ziaDirtySpaces?.has("*")) {
              this.__ziaCleanSpaces.add(uuid);
              // Keep clean active strip mounted inside hidden Library so reopening doesn't
              // re-run custom element upgrades or pop the active card in mid-slide.
              preserved.push([strip, strip.replaceChildren]);
              strip.replaceChildren = () => {};
            }
          }
          try {
            origClosing?.call(this);
          } finally {
            for (const [strip, origFn] of preserved) {
              strip.replaceChildren = origFn;
            }
          }
        };

        const origOpening = proto.onLibraryOpening;
        proto.onLibraryOpening = function () {
          guardLibraryWidthStyle(this);
          this.__ziaOpenHoldUntil = performance.now() + 280;
          if (this.__ziaWidthSettled && !this.__ziaSpacesDirtyWidth && this.__ziaCachedContentWidth && !this.library?.style.getPropertyValue("--zen-library-content-width")) {
            this.library?.style.setProperty("--zen-library-content-width", this.__ziaCachedContentWidth);
          }
          flushSpacesUpdate.call(this);
          flushDirtySpaces(this, true);
          const activeId = window.gZenWorkspaces?.activeWorkspace;
          const allCards = [...this.querySelectorAll(".zen-library-space[data-uuid]")];
          const activeCards = allCards.filter((c) => c.dataset.uuid === activeId);
          prepareLargeSpaceCards(this, activeCards);
          withCardObserverIntercepted(this, () => withCachedWidthGuard(this, () => origOpening?.call(this)));
          pumpStashedCards(this);
          scheduleWidthSettle(this);
          // Reconcile any background-dirtied non-active Space cards after the slide settles.
          if (this.__ziaDirtySpaces?.size) {
            setTimeout(() => {
              if (this.isConnected && this.library?.hasAttribute("open")) {
                flushDirtySpaces(this, false);
                prepareLargeSpaceCards(this, allCards.filter((c) => c.dataset.uuid !== activeId));
              }
            }, 280);
          }
        };

        const origUpdated = proto.updated;
        proto.updated = function (changedProperties) {
          guardLibraryWidthStyle(this);
          const activeId = window.gZenWorkspaces?.activeWorkspace;
          const cards = [...this.querySelectorAll(".zen-library-space[data-uuid]")];
          const activeCards = cards.filter((c) => c.dataset.uuid === activeId);
          prepareLargeSpaceCards(this, activeCards);
          withCardObserverIntercepted(this, () => withCachedWidthGuard(this, () => origUpdated?.call(this, changedProperties)));
          if (!this.hidden && this.library?.hasAttribute("open")) {
            scheduleWidthSettle(this);
          }
        };

        const origHidden = proto.onHidden;
        proto.onHidden = function () {
          clearTimeout(this.__ziaWidthSettleTimer);
          cancelStashPump(this);
          this.__ziaCancelCardQueue?.();
          stashNonActiveCards(this);
          if (this.__ziaWidthSettled) {
            const currentWidth = this.library?.style.getPropertyValue("--zen-library-content-width");
            if (parseFloat(currentWidth) > 0) {
              this.__ziaCachedContentWidth = currentWidth;
            }
          }
          origHidden?.call(this);
        };

        const origShown = proto.onShown;
        proto.onShown = function () {
          guardLibraryWidthStyle(this);
          this.__ziaOpenHoldUntil = performance.now() + 280;
          flushSpacesUpdate.call(this);
          flushDirtySpaces(this, true);
          const activeId = window.gZenWorkspaces?.activeWorkspace;
          const activeCards = [...this.querySelectorAll(".zen-library-space[data-uuid]")].filter((c) => c.dataset.uuid === activeId);
          prepareLargeSpaceCards(this, activeCards);
          pumpStashedCards(this);
          const hasWidth = !!this.library?.style.getPropertyValue("--zen-library-content-width");
          if (this.__ziaWidthSettled && !this.__ziaSpacesDirtyWidth && (hasWidth || this.__ziaCachedContentWidth)) {
            if (!hasWidth && this.__ziaCachedContentWidth) {
              this.library?.style.setProperty("--zen-library-content-width", this.__ziaCachedContentWidth);
            }
          } else {
            this.__ziaSpacesDirtyWidth = false;
            origShown?.call(this);
            scheduleWidthSettle(this);
          }
        };

        const origReal = proto.realElementFor;
        proto.realElementFor = function (copy) {
          return origReal?.call(this, copy) || copy?.__ziaReal;
        };
      });

      // Downloads: throttle updates while hidden/closed, and replace full-res disk previews
      // Shared concurrency-limited thumbnail downscaler for Downloads (32x32) and Media (<=384px).
      const DL_THUMB_CAP = 300;
      const DL_THUMB_CONCURRENCY = 2;
      const DL_REFRESH_DELAY_MS = 1200;
      const DL_REFRESH_BATCH = 5;
      const DL_REFRESH_INTERVAL_MS = 220;
      const DL_SHOWN_REFRESH_COOLDOWN_MS = 30000;
      const DL_ANIM_HOLD_MS = 280;
      const DL_VIRT_MIN = 36;
      const DL_VIRT_OVERSCAN = 10;
      const DL_VIRT_TRIGGER = 4;
      const MEDIA_THUMB_MAX_DIM = 240;
      const MEDIA_CHUNK_INIT = 24;
      const MEDIA_CHUNK_STEP = 12;

      function createThumbResolver({ size, square = true, mime = "image/png", quality, cap = DL_THUMB_CAP, concurrency = DL_THUMB_CONCURRENCY }) {
        const cache = new Map();
        const pending = new Map();
        const queue = [];
        let active = 0;
        let canvas = null;
        let ctx = null;

        const getCanvas = () => {
          if (!canvas) {
            if (typeof OffscreenCanvas === "function") {
              canvas = new OffscreenCanvas(size, size);
            } else {
              canvas = document.createElementNS(XHTML_NS, "canvas");
              canvas.width = size;
              canvas.height = size;
            }
            ctx = canvas.getContext("2d");
          }
          return [canvas, ctx];
        };

        const encodeBlob = async (bitmap) => {
          const [c, cx] = getCanvas();
          let w = bitmap.width || size;
          let h = bitmap.height || size;
          if (!square && (w > size || h > size)) {
            const scale = size / Math.max(w, h);
            w = Math.max(1, Math.round(w * scale));
            h = Math.max(1, Math.round(h * scale));
          }
          if (c.width !== w) c.width = w;
          if (c.height !== h) c.height = h;
          cx?.clearRect(0, 0, w, h);
          cx?.drawImage(bitmap, 0, 0, w, h);
          bitmap.close();
          if (typeof c.convertToBlob === "function") {
            return c.convertToBlob(quality !== undefined ? { type: mime, quality } : { type: mime });
          }
          return new Promise((resolve) => c.toBlob(resolve, mime, quality));
        };

        const pump = () => {
          while (active < concurrency && queue.length) {
            const item = queue.shift();
            active++;
            (async () => {
              try {
                const res = await fetch(item.src);
                const blob = await res.blob();
                const bmpOpts = square
                  ? { resizeWidth: size, resizeHeight: size, resizeQuality: "medium" }
                  : { resizeWidth: size, resizeQuality: "medium" };
                const bitmap = await createImageBitmap(blob, bmpOpts);
                const thumbBlob = await encodeBlob(bitmap);
                if (!thumbBlob) {
                  item.resolve(item.src);
                  return;
                }
                const objUrl = URL.createObjectURL(thumbBlob);
                if (cache.size >= cap) {
                  const firstKey = cache.keys().next().value;
                  const oldUrl = cache.get(firstKey);
                  if (oldUrl?.startsWith("blob:")) {
                    URL.revokeObjectURL(oldUrl);
                  }
                  cache.delete(firstKey);
                }
                cache.set(item.src, objUrl);
                item.resolve(objUrl);
              } catch {
                cache.set(item.src, item.src);
                item.resolve(item.src);
              } finally {
                pending.delete(item.src);
                active--;
                pump();
              }
            })();
          }
        };

        const resolve = (src) => {
          if (cache.has(src)) {
            return Promise.resolve(cache.get(src));
          }
          if (pending.has(src)) {
            return pending.get(src);
          }
          const job = new Promise((done) => {
            queue.push({ src, resolve: done });
            pump();
          });
          pending.set(src, job);
          return job;
        };

        return { cache, resolve };
      }

      const { cache: dlThumbCache, resolve: resolveDownscaledThumb } = createThumbResolver({
        size: 32,
        square: true,
        mime: "image/png",
      });
      const { cache: mediaThumbCache, resolve: resolveMediaThumb } = createThumbResolver({
        size: MEDIA_THUMB_MAX_DIM,
        square: false,
        mime: "image/webp",
        quality: 0.85,
      });

      let dlSectionInUpdated = null;
      let dlOrigRefresh = null;

      function ensureDlRefreshPatched() {
        if (dlOrigRefresh) {
          return true;
        }
        try {
          const { Download } = ChromeUtils.importESModule("resource://gre/modules/DownloadCore.sys.mjs");
          const dlProto = Download?.prototype;
          if (!dlProto || typeof dlProto.refresh !== "function") {
            return false;
          }
          if (!dlProto.__ziaDlRefreshPatched) {
            dlProto.__ziaDlRefreshPatched = true;
            const orig = dlProto.refresh;
            dlProto.refresh = function () {
              const sec = dlSectionInUpdated;
              if (sec && this.stopped) {
                if (!sec.__ziaRefreshQueue) {
                  sec.__ziaRefreshQueue = new Set();
                }
                sec.__ziaRefreshQueue.add(this);
                return Promise.resolve();
              }
              return orig.call(this);
            };
            dlOrigRefresh = orig;
          }
          return true;
        } catch {
          return false;
        }
      }

      function scheduleDlIdleRefresh(sec, delayMs = DL_REFRESH_DELAY_MS) {
        if (!sec || !sec.isConnected) {
          return;
        }
        if (sec.__ziaRefreshTimer) {
          clearTimeout(sec.__ziaRefreshTimer);
        }
        sec.__ziaRefreshTimer = setTimeout(() => {
          sec.__ziaRefreshTimer = 0;
          if (!sec.isConnected || (sec.library && (!sec.library.hasAttribute("open") || sec.hidden))) {
            return;
          }
          const q = sec.__ziaRefreshQueue;
          if (!q || !q.size || !dlOrigRefresh) {
            return;
          }
          let count = 0;
          for (const dl of q) {
            q.delete(dl);
            try {
              dlOrigRefresh.call(dl);
            } catch {}
            if (++count >= DL_REFRESH_BATCH) {
              break;
            }
          }
          if (q.size) {
            scheduleDlIdleRefresh(sec, DL_REFRESH_INTERVAL_MS);
          }
        }, delayMs);
      }

      whenElementDefinedSync("zen-library-downloads-section", "library: patch zen-library-downloads", (DownloadsCtor) => {
        const proto = DownloadsCtor?.prototype;
        if (!proto || proto.__ziaPatched) {
          return;
        }
        proto.__ziaPatched = true;
        ensureDlRefreshPatched();

        const origRequestUpdate = proto.requestUpdate;
        proto.requestUpdate = function (name, oldValue, options) {
          if (this.hasUpdated && this.library && (!this.library.hasAttribute("open") || this.hidden)) {
            this.__ziaDlDirty = true;
            return;
          }
          return origRequestUpdate.call(this, name, oldValue, options);
        };

        const flushIfDirty = function () {
          if (this.__ziaDlDirty) {
            this.__ziaDlDirty = false;
            origRequestUpdate.call(this);
          }
        };

        const origOnChanged = proto.onDownloadChanged;
        if (typeof origOnChanged === "function") {
          proto.onDownloadChanged = function (download) {
            if (this.library && (!this.library.hasAttribute("open") || this.hidden)) {
              this.__ziaDlDirty = true;
              return;
            }
            if (!this.__ziaActiveDls) {
              this.__ziaActiveDls = new WeakSet();
            }
            if (download && !download.stopped) {
              this.__ziaActiveDls.add(download);
              const now = performance.now();
              if (now - (this.__ziaLastActiveChange || 0) >= 100) {
                this.__ziaLastActiveChange = now;
                return origOnChanged.call(this, download);
              }
            } else if (download && this.__ziaActiveDls.delete(download)) {
              return origOnChanged.call(this, download);
            }
            if (!this.__ziaPendingChanges) {
              this.__ziaPendingChanges = new Set();
            }
            if (download) {
              this.__ziaPendingChanges.add(download);
            }
            if (!this.__ziaChangeTimer) {
              this.__ziaChangeTimer = setTimeout(() => {
                this.__ziaChangeTimer = 0;
                const pending = this.__ziaPendingChanges;
                this.__ziaPendingChanges = null;
                if (!this.isConnected) {
                  return;
                }
                if (this.library && (!this.library.hasAttribute("open") || this.hidden)) {
                  this.__ziaDlDirty = true;
                  return;
                }
                this.__ziaLastActiveChange = performance.now();
                if (pending && pending.size) {
                  for (const dl of pending) {
                    origOnChanged.call(this, dl);
                  }
                } else {
                  origOnChanged.call(this);
                }
              }, 120);
            }
          };
        }

        const origOpening = proto.onLibraryOpening;
        proto.onLibraryOpening = function () {
          this.__ziaAnimHoldUntil = performance.now() + DL_ANIM_HOLD_MS;
          if (this.__ziaRefreshTimer && this.__ziaRefreshQueue?.size) {
            scheduleDlIdleRefresh(this, DL_REFRESH_DELAY_MS);
          }
          flushIfDirty.call(this);
          origOpening?.call(this);
        };

        const searchProto = Object.getPrototypeOf(proto);
        proto.onShown = function () {
          this.__ziaAnimHoldUntil = performance.now() + DL_ANIM_HOLD_MS;
          if (searchProto && typeof searchProto.onShown === "function") {
            searchProto.onShown.call(this);
          }
          flushIfDirty.call(this);
          const now = performance.now();
          if (!this.__ziaLastShownAt) {
            this.__ziaLastShownAt = now;
          } else if (now - this.__ziaLastShownAt > DL_SHOWN_REFRESH_COOLDOWN_MS && this.__ziaRefreshQueue?.size) {
            this.__ziaLastShownAt = now;
            scheduleDlIdleRefresh(this, DL_REFRESH_DELAY_MS);
          } else if (this.__ziaRefreshTimer && this.__ziaRefreshQueue?.size) {
            scheduleDlIdleRefresh(this, DL_REFRESH_DELAY_MS);
          }
        };

        const origRenderItems = proto.renderItems;
        if (typeof origRenderItems === "function") {
          proto.renderItems = function () {
            const tpl = origRenderItems.call(this);
            const items = tpl?.values?.[0]?.values?.[0];
            if (!Array.isArray(items)) {
              this.__ziaDlTotal = 0;
              this.__ziaDlWin = null;
              return tpl;
            }
            const total = items.length;
            this.__ziaDlTotal = total;
            if (total <= DL_VIRT_MIN) {
              this.__ziaDlWin = null;
              return tpl;
            }
            const pitch = this.__ziaDlRowPitch || 54;
            const scroller = this.querySelector(".zen-library-search-results");
            const scrollTop = scroller ? scroller.scrollTop : 0;
            const viewH = (scroller && scroller.clientHeight) || 680;
            const firstVis = Math.max(0, Math.floor(scrollTop / pitch));
            const visCount = Math.max(12, Math.ceil(viewH / pitch));
            let start = Math.max(0, firstVis - DL_VIRT_OVERSCAN);
            const end = Math.min(total, firstVis + visCount + DL_VIRT_OVERSCAN);
            if (end - start < DL_VIRT_MIN && start > 0) {
              start = Math.max(0, end - DL_VIRT_MIN);
            }
            this.__ziaDlWin = {
              start,
              end,
              total,
              topPx: Math.round(start * pitch),
              botPx: Math.round((total - end) * pitch),
            };
            tpl.values[0].values[0] = items.slice(start, end);
            return tpl;
          };
        }

        const origSetAttr = Element.prototype.setAttribute;
        const patchedSetAttr = function (name, value) {
          if (name === "src" && this.localName === "img" && typeof value === "string") {
            this.decoding = "async";
            if (value.startsWith("file://")) {
              this.dataset.ziaPreviewSrc = value;
              value = dlThumbCache.get(value) || EMPTY_THUMB_SVG;
            }
          }
          return origSetAttr.call(this, name, value);
        };

        const origUpdate = proto.update;
        proto.update = function (changedProperties) {
          Element.prototype.setAttribute = patchedSetAttr;
          try {
            return origUpdate.call(this, changedProperties);
          } finally {
            Element.prototype.setAttribute = origSetAttr;
          }
        };

        const applyThumb = (sec, img, origSrc) => {
          const run = () => {
            if (!img.isConnected || img.dataset.ziaPreviewSrc !== origSrc) {
              return;
            }
            resolveDownscaledThumb(origSrc).then((url) => {
              if (img.isConnected && img.dataset.ziaPreviewSrc === origSrc) {
                img.decoding = "async";
                img.src = url;
              }
            });
          };
          const delay = Math.max(0, (sec.__ziaAnimHoldUntil || 0) - performance.now());
          if (delay > 16) {
            setTimeout(run, delay);
          } else {
            run();
          }
        };

        const origUpdated = proto.updated;
        proto.updated = function (changedProperties) {
          if (!this.__ziaFirstAnimHeld) {
            this.__ziaFirstAnimHeld = true;
            this.__ziaAnimHoldUntil = performance.now() + DL_ANIM_HOLD_MS;
          }
          ensureDlRefreshPatched();
          const prevSec = dlSectionInUpdated;
          dlSectionInUpdated = this;
          try {
            origUpdated?.call(this, changedProperties);
          } finally {
            dlSectionInUpdated = prevSec;
          }
          if (this.__ziaRefreshQueue?.size) {
            scheduleDlIdleRefresh(this);
          }
          const scroller = this.querySelector(".zen-library-search-results");
          const group = this.querySelector(".zen-library-group");
          if (group) {
            if (!this.__ziaDlRowPitch) {
              const rows = group.querySelectorAll(".zen-library-row");
              if (rows.length >= 2) {
                const span = rows[rows.length - 1].getBoundingClientRect().bottom - rows[0].getBoundingClientRect().top;
                if (span > 0) {
                  this.__ziaDlRowPitch = span / rows.length;
                }
              }
            }
            const win = this.__ziaDlWin;
            group.style.paddingTop = win && win.topPx ? `${win.topPx}px` : "";
            group.style.paddingBottom = win && win.botPx ? `${win.botPx}px` : "";
          }
          if (scroller && !this.__ziaDlVirtBound) {
            this.__ziaDlVirtBound = true;
            scroller.addEventListener(
              "scroll",
              () => {
                const win = this.__ziaDlWin;
                if (!win || this.__ziaDlTotal <= DL_VIRT_MIN || this.__ziaDlVirtRaf) {
                  return;
                }
                const pitch = this.__ziaDlRowPitch || 54;
                const firstVis = Math.max(0, Math.floor(scroller.scrollTop / pitch));
                const visCount = Math.max(12, Math.ceil((scroller.clientHeight || 680) / pitch));
                const needStart = Math.max(0, firstVis - DL_VIRT_TRIGGER);
                const needEnd = Math.min(win.total, firstVis + visCount + DL_VIRT_TRIGGER);
                if (needStart >= win.start && needEnd <= win.end) {
                  return;
                }
                this.__ziaDlVirtRaf = requestAnimationFrame(() => {
                  this.__ziaDlVirtRaf = 0;
                  if (this.isConnected) {
                    origRequestUpdate.call(this);
                  }
                });
              },
              { passive: true }
            );
          }
          if (scroller && !this.__ziaImgObserver) {
            this.__ziaImgObserver = new IntersectionObserver(
              (entries) => {
                for (const entry of entries) {
                  if (!entry.isIntersecting) {
                    continue;
                  }
                  const img = entry.target;
                  this.__ziaImgObserver.unobserve(img);
                  const origSrc = img.dataset.ziaPreviewSrc;
                  if (origSrc && img.isConnected) {
                    applyThumb(this, img, origSrc);
                  }
                }
              },
              { root: scroller, rootMargin: "200px" }
            );
          }
          for (const img of this.querySelectorAll('.zen-library-row-icon[preview]')) {
            if (img.decoding !== "async") {
              img.decoding = "async";
            }
            const origSrc = img.dataset.ziaPreviewSrc;
            const rawAttr = origSrc || img.getAttribute("src") || "";
            if (rawAttr.startsWith("file://")) {
              img.dataset.ziaPreviewSrc = rawAttr;
              if (dlThumbCache.has(rawAttr)) {
                const cached = dlThumbCache.get(rawAttr);
                if (img.getAttribute("src") !== cached) {
                  img.src = cached;
                }
                continue;
              }
              if (img.getAttribute("src") !== EMPTY_THUMB_SVG) {
                img.src = EMPTY_THUMB_SVG;
              }
              this.__ziaImgObserver?.observe(img);
            }
          }
        };

        const origDisconnected = proto.disconnectedCallback;
        proto.disconnectedCallback = function () {
          if (this.__ziaChangeTimer) {
            clearTimeout(this.__ziaChangeTimer);
            this.__ziaChangeTimer = 0;
          }
          if (this.__ziaRefreshTimer) {
            clearTimeout(this.__ziaRefreshTimer);
            this.__ziaRefreshTimer = 0;
          }
          if (this.__ziaDlVirtRaf) {
            cancelAnimationFrame(this.__ziaDlVirtRaf);
            this.__ziaDlVirtRaf = 0;
          }
          this.__ziaRefreshQueue?.clear();
          this.__ziaImgObserver?.disconnect();
          this.__ziaImgObserver = null;
          origDisconnected?.call(this);
        };
      });

      // Optimize Zen Library Media: hold thumb decoding past open animation, downscale file://
      // images to <=384px WebP blobs before full-res load, and chunk initial large grids.
      whenElementDefinedSync("zen-library-media-section", "library: patch zen-library-media", (MediaCtor) => {
        const proto = MediaCtor?.prototype;
        if (!proto || proto.__ziaMediaPatched) {
          return;
        }
        proto.__ziaMediaPatched = true;

        const origRequestUpdate = proto.requestUpdate;
        proto.requestUpdate = function (name, oldValue, options) {
          if (this.hasUpdated && this.library && (!this.library.hasAttribute("open") || this.hidden)) {
            this.__ziaMedDirty = true;
            return;
          }
          return origRequestUpdate.call(this, name, oldValue, options);
        };

        const flushMedDirty = function () {
          if (this.__ziaMedDirty) {
            this.__ziaMedDirty = false;
            origRequestUpdate.call(this);
          }
        };

        const origOpening = proto.onLibraryOpening;
        proto.onLibraryOpening = function () {
          this.__ziaAnimHoldUntil = performance.now() + DL_ANIM_HOLD_MS;
          flushMedDirty.call(this);
          origOpening?.call(this);
        };

        const origShown = proto.onShown;
        proto.onShown = function () {
          this.__ziaAnimHoldUntil = performance.now() + DL_ANIM_HOLD_MS;
          flushMedDirty.call(this);
          origShown?.call(this);
        };

        const imgSrcDesc = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, "src");
        const canInterceptImgSrc = !!(imgSrcDesc?.configurable && typeof imgSrcDesc.set === "function");

        const cancelChunking = (sec) => {
          if (sec.__ziaMedChunkTimer) {
            clearTimeout(sec.__ziaMedChunkTimer);
            sec.__ziaMedChunkTimer = 0;
          }
          if (sec.__ziaMedChunkRaf) {
            cancelAnimationFrame(sec.__ziaMedChunkRaf);
            sec.__ziaMedChunkRaf = 0;
          }
          sec.__ziaMedChunkQueue = null;
        };

        const kickChunkAppend = (sec, grid) => {
          const pump = () => {
            sec.__ziaMedChunkRaf = 0;
            const q = sec.__ziaMedChunkQueue;
            if (!q || !q.length || !sec.isConnected || !grid.isConnected) {
              sec.__ziaMedChunkQueue = null;
              return;
            }
            const batch = q.splice(0, MEDIA_CHUNK_STEP);
            const frag = document.createDocumentFragment();
            for (const card of batch) {
              frag.appendChild(card);
            }
            grid.appendChild(frag);
            if (sec.__ziaMedObs) {
              for (const card of batch) {
                sec.__ziaMedObs.observe(card);
              }
            }
            if (q.length) {
              sec.__ziaMedChunkRaf = requestAnimationFrame(pump);
            } else {
              sec.__ziaMedChunkQueue = null;
            }
          };
          const delay = Math.max(0, (sec.__ziaAnimHoldUntil || 0) - performance.now());
          if (delay > 16) {
            sec.__ziaMedChunkTimer = setTimeout(() => {
              sec.__ziaMedChunkTimer = 0;
              pump();
            }, delay);
          } else {
            sec.__ziaMedChunkRaf = requestAnimationFrame(pump);
          }
        };

        const OrigIO = window.IntersectionObserver;
        const origReplaceChildren = Element.prototype.replaceChildren;

        const origUpdated = proto.updated;
        proto.updated = function (changedProperties) {
          if (!this.__ziaFirstAnimHeld) {
            this.__ziaFirstAnimHeld = true;
            this.__ziaAnimHoldUntil = performance.now() + DL_ANIM_HOLD_MS;
          }
          const sec = this;
          let pendingObsEntries = [];
          let holdTimer = 0;

          const runIOEntries = (origCb, entries, obs) => {
            if (canInterceptImgSrc) {
              Object.defineProperty(HTMLImageElement.prototype, "src", {
                configurable: true,
                enumerable: imgSrcDesc.enumerable,
                get: imgSrcDesc.get,
                set(val) {
                  if (typeof val === "string" && val.startsWith("file://") && this.classList?.contains("zen-library-media-thumb")) {
                    const origUrl = val;
                    this.dataset.ziaMediaSrc = origUrl;
                    const cached = mediaThumbCache.get(origUrl);
                    imgSrcDesc.set.call(this, cached || EMPTY_THUMB_SVG);
                    if (!cached) {
                      resolveMediaThumb(origUrl).then((blobUrl) => {
                        if (this.isConnected && this.dataset.ziaMediaSrc === origUrl) {
                          this.decoding = "async";
                          imgSrcDesc.set.call(this, blobUrl);
                        }
                      });
                    }
                    return;
                  }
                  imgSrcDesc.set.call(this, val);
                },
              });
            }
            try {
              origCb(entries, obs);
            } finally {
              if (canInterceptImgSrc) {
                Object.defineProperty(HTMLImageElement.prototype, "src", imgSrcDesc);
              }
            }
          };

          window.IntersectionObserver = function (cb, opts) {
            const wrappedCb = (entries, observer) => {
              const hit = entries.filter((e) => e.isIntersecting);
              if (!hit.length) {
                return;
              }
              const waitMs = Math.max(0, (sec.__ziaAnimHoldUntil || 0) - performance.now());
              if (waitMs > 16) {
                pendingObsEntries.push(...hit);
                if (!holdTimer) {
                  holdTimer = setTimeout(() => {
                    holdTimer = 0;
                    const flush = pendingObsEntries;
                    pendingObsEntries = [];
                    if (!sec.isConnected || !flush.length) {
                      return;
                    }
                    if (sec.hidden || (sec.library && !sec.library.hasAttribute("open"))) {
                      for (const entry of flush) {
                        observer.observe(entry.target);
                      }
                      return;
                    }
                    runIOEntries(cb, flush, observer);
                  }, waitMs);
                }
                return;
              }
              runIOEntries(cb, hit, observer);
            };
            const obs = new OrigIO(wrappedCb, opts);
            sec.__ziaMedObs = obs;
            const origObsMethod = obs.observe;
            obs.observe = function (target) {
              if (sec.__ziaMedChunkQueue && !target?.isConnected) {
                return;
              }
              return origObsMethod.call(this, target);
            };
            sec.__ziaMedObsTimerKill = () => {
              if (holdTimer) {
                clearTimeout(holdTimer);
                holdTimer = 0;
              }
              pendingObsEntries = [];
            };
            return obs;
          };

          Element.prototype.replaceChildren = function (...nodes) {
            if (
              this.classList?.contains("zen-library-media-grid") &&
              nodes.length === 1 &&
              nodes[0]?.nodeType === Node.DOCUMENT_FRAGMENT_NODE &&
              nodes[0].childNodes.length > MEDIA_CHUNK_INIT + 6
            ) {
              cancelChunking(sec);
              const all = [...nodes[0].childNodes];
              const head = document.createDocumentFragment();
              for (const card of all.slice(0, MEDIA_CHUNK_INIT)) {
                head.appendChild(card);
              }
              origReplaceChildren.call(this, head);
              sec.__ziaMedChunkQueue = all.slice(MEDIA_CHUNK_INIT);
              kickChunkAppend(sec, this);
              return;
            }
            return origReplaceChildren.apply(this, nodes);
          };

          try {
            origUpdated?.call(this, changedProperties);
          } finally {
            window.IntersectionObserver = OrigIO;
            Element.prototype.replaceChildren = origReplaceChildren;
          }
        };

        const origDisconnected = proto.disconnectedCallback;
        proto.disconnectedCallback = function () {
          cancelChunking(this);
          this.__ziaMedObsTimerKill?.();
          this.__ziaMedObsTimerKill = null;
          this.__ziaMedObs = null;
          origDisconnected?.call(this);
        };
      });

      // Defer History re-renders while Library or History section is closed/hidden.
      whenElementDefinedSync("zen-library-history-section", "library: patch zen-library-history", (HistoryCtor) => {
        const proto = HistoryCtor?.prototype;
        if (!proto || proto.__ziaHistoryPatched) {
          return;
        }
        proto.__ziaHistoryPatched = true;
        const origRequestUpdate = proto.requestUpdate;
        proto.requestUpdate = function (name, oldValue, options) {
          if (this.hasUpdated && this.library && (!this.library.hasAttribute("open") || this.hidden)) {
            this.__ziaHistDirty = true;
            return;
          }
          return origRequestUpdate.call(this, name, oldValue, options);
        };
        const flushHistDirty = function () {
          if (this.__ziaHistDirty) {
            this.__ziaHistDirty = false;
            origRequestUpdate.call(this);
          }
        };
        const origOpening = proto.onLibraryOpening;
        proto.onLibraryOpening = function () {
          flushHistDirty.call(this);
          origOpening?.call(this);
        };
        const origShown = proto.onShown;
        proto.onShown = function () {
          flushHistDirty.call(this);
          origShown?.call(this);
        };
      });
    }

  // ---------- Clear in the Library's Downloads and History
  // Zen's Library can only remove downloads one by one: Clear does what Firefox's
  // Clear Downloads does (finished ones leave the list and history, the files stay).
  // Zen redraws the section, so it's put back whenever missing. History's Clear
  // opens Firefox's Clear browsing data dialog.
  function dressLibrary() {
    patchZenLibraryCore();
    const clearDownloads = () => {
      try {
        window.DownloadsCommon.getData(window, true).removeFinished();
      } catch (err) {
        console.warn("[Zia] Couldn't clear the downloads:", err);
      }
      if (!window.PrivateBrowsingUtils?.isWindowPrivate(window)) {
        PlacesUtils.history
          .removeVisitsByFilter({ transition: PlacesUtils.history.TRANSITIONS.DOWNLOAD })
          .catch((err) => console.warn("[Zia] Couldn't clear the downloads' history:", err));
      }
    };

    const clearHistory = () => {
      try {
        if (window.Sanitizer?.showUI) {
          window.Sanitizer.showUI(window);
        } else {
          document.getElementById("Tools:Sanitize")?.doCommand();
        }
      } catch (err) {
        console.warn("[Zia] Couldn't open Clear browsing data:", err);
      }
    };

    const CLEARS = [
      ["zen-library-downloads-section", "Clear downloads", "Clear downloads (the files stay)", clearDownloads],
      ["zen-library-history-section", "Clear history", "Clear history…", clearHistory],
    ];

    const addButtons = (library) => {
      if (libraryZenLook()) {
        for (const button of library.querySelectorAll(".zia-library-clear")) {
          button.remove();
        }
        return;
      }
      for (const [section, label, title, clear] of CLEARS) {
        for (const header of library.querySelectorAll(`${section} .zen-library-search-header`)) {
          if (header.querySelector(".zia-library-clear")) {
            continue;
          }
          const button = document.createElementNS(XHTML_NS, "button");
          button.className = "zen-library-filter-button zia-library-clear";
          button.setAttribute("aria-label", label);
          button.title = title;
          button.addEventListener("click", clear);
          header.appendChild(button);
        }
      }
    };

    // the Library is only made the first time it's opened
    let watched = null;
    let watchFrame = 0;
    let pendingButtons = false;
    let pendingSpaces = false;
    let pendingGroups = false;
    let pendingRail = false;
    let pendingOverlap = false;

    const flushWatch = () => {
      watchFrame = 0;
      if (!watched?.hasAttribute("open")) {
        pendingButtons = pendingSpaces = pendingGroups = pendingRail = pendingOverlap = false;
        return;
      }
      if (pendingButtons) {
        pendingButtons = false;
        addButtons(watched);
      }
      if (pendingSpaces) {
        pendingSpaces = false;
        safely("library: space inks", () => inkLibrarySpaces(watched));
      }
      if (pendingGroups) {
        pendingGroups = false;
        safely("library: group icons", () => iconLibraryGroups(watched));
      }
      if (pendingRail) {
        pendingRail = false;
        safely("library: rail", () => railLibrarySections(watched));
      }
      if (pendingOverlap) {
        pendingOverlap = false;
        if (!watched.__ziaRowsMeasured) {
          clearTimeout(watched.__ziaRowsTimer);
          watched.__ziaRowsTimer = setTimeout(() => {
            watched.__ziaRowsTimer = 0;
            if (watched?.hasAttribute("open")) {
              watched.__ziaRowsMeasured = true;
              safely("library: rows", () => matchLibraryRowsToTabs(watched));
            }
          }, 480);
        }
        safely("library: page overlap", () => fitLibraryToPage(watched));
      }
    };

    const sectionWatcher = new MutationObserver((records) => {
      for (const record of records) {
        const target = record.target;
        if (target === watched && record.attributeName === "open") {
          const isOpen = watched.hasAttribute("open");
          document.getElementById("zia-rename-card")?.toggleAttribute("hidden", isOpen);
          if (!isOpen) {
            clearTimeout(watched.__ziaRowsTimer);
            clearTimeout(watched.__ziaOverlapTimer);
          } else {
            pendingButtons = pendingSpaces = pendingGroups = pendingRail = pendingOverlap = true;
          }
          continue;
        }
        if (!watched?.hasAttribute("open") || target.classList?.contains("zia-library-rail")) {
          continue;
        }
        if (record.attributeName === "active" && target.classList?.contains("zen-library-tab")) {
          pendingRail = true;
          continue;
        }
        if (record.type === "childList" && record.addedNodes.length) {
          for (const node of record.addedNodes) {
            if (node.nodeType !== Node.ELEMENT_NODE) {
              continue;
            }
            if (node.matches?.(".zen-library-search-header") || node.querySelector?.(".zen-library-search-header")) {
              pendingButtons = true;
            }
            if (node.matches?.(".zen-library-space[data-uuid]") || node.querySelector?.(".zen-library-space[data-uuid]")) {
              pendingSpaces = true;
            }
            if (node.matches?.("tab-group[zen-library-copy][atg-folder-look]") || node.querySelector?.("tab-group[zen-library-copy][atg-folder-look]")) {
              pendingGroups = true;
            }
            if (node.matches?.("zen-library-downloads-section, zen-library-history-section, zen-library-spaces-section, .zen-library-tab") || target.id === "zen-library-sidebar-tabs") {
              pendingRail = true;
            }
          }
        }
      }
      if (!watchFrame && watched?.hasAttribute("open") && (pendingButtons || pendingSpaces || pendingGroups || pendingRail || pendingOverlap)) {
        watchFrame = requestAnimationFrame(flushWatch);
      }
    });
    const watchLibrary = () => {
      const library = document.querySelector("zen-library");
      if (!library || library === watched) {
        return;
      }
      watched = library;
      sectionWatcher.disconnect();
      sectionWatcher.observe(library, { childList: true, subtree: true, attributes: true, attributeFilter: ["open", "active"] });
      addButtons(library);
      safely("library: lift media", () => liftMediaUnderCursor(library));
    };
    const toolbox = document.getElementById("navigator-toolbox");
    if (toolbox?.parentNode) {
      new MutationObserver(watchLibrary).observe(toolbox.parentNode, { childList: true });
    }
    watchLibrary();
    window.addEventListener("resize", () => watched && safely("library: page overlap", () => fitLibraryToPage(watched)));
    // Pre-measure tab spacing and warm squircle SVG masks when idle so first open doesn't stall.
    const prewarmSquircleMasks = () => {
      const rootStyle = getComputedStyle(document.documentElement);
      const vars = [
        "--zia-sq-tl", "--zia-sq-tr", "--zia-sq-bl", "--zia-sq-br",
        "--zia-row-tl", "--zia-row-tr", "--zia-row-bl", "--zia-row-br",
      ];
      const imgs = [];
      for (const name of vars) {
        const raw = rootStyle.getPropertyValue(name);
        const match = raw && raw.match(/url\(["']?(data:image\/svg\+xml[^"')]+)["']?\)/);
        if (match?.[1]) {
          const img = new Image();
          img.src = match[1];
          img.decode?.().catch(() => {});
          imgs.push(img);
        }
      }
      window.__ziaWarmedMasks = imgs;
    };
    document.getElementById("zen-library-button")?.addEventListener("mouseenter", () => safely("library: rows", matchLibraryRowsToTabs));
    if (typeof requestIdleCallback === "function") {
      requestIdleCallback(() => {
        safely("library: rows", matchLibraryRowsToTabs);
        safely("library: masks", prewarmSquircleMasks);
      }, { timeout: 2500 });
    }
    watchPrefs(LIBRARY_ZEN_LOOK_PREF, () => {
      if (watched) {
        addButtons(watched);
        safely("library: rail", () => railLibrarySections(watched));
      }
    });
  }

