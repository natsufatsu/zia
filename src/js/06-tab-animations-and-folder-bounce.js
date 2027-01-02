  // Closing one of a split's two tabs: Zen unsplits first, so the closing one shrank
  // as a row and the other slid up from under it, a jump. It goes at once instead.
  function closeSplitTabsInPlace() {
    gBrowser.tabContainer.addEventListener(
      "TabClose",
      (event) => {
        const tab = event.target;
        const split = tab?.group?.hasAttribute?.("split-view-group") ? tab.group : null;
        if (split && split.tabs.filter((t) => !t.closing || t === tab).length <= 2) {
          tab.setAttribute("zia-split-closing", "true");
        }
      },
      true
    );
  }

  function watchTabAnimations() {
    gBrowser.tabContainer.addEventListener("TabOpen", (event) => {
      const tab = event.target;
      if (tab.hasAttribute("zen-essential")) {
        return;
      }
      tab.setAttribute("zia-opening", "true");
      setTimeout(() => tab.removeAttribute("zia-opening"), 350);
    });

    const essentials = document.getElementById("zen-essentials");
    if (!essentials) {
      return;
    }
    const known = new WeakSet(essentials.querySelectorAll(".tabbrowser-tab"));
    new MutationObserver((mutations) => {
      for (const mutation of mutations) {
        for (const node of mutation.addedNodes) {
          if (!node.classList?.contains("tabbrowser-tab") || known.has(node)) {
            continue;
          }
          known.add(node);
          if (node.hasAttribute("zia-to-essential")) {
            continue;
          }
          node.setAttribute("zia-essential-enter", "true");
          setTimeout(() => node.removeAttribute("zia-essential-enter"), 450);
        }
      }
    }).observe(essentials, { childList: true, subtree: true });
  }

  // Zen's even 0.18s folder slide becomes a spring: quick in, a pixel or two past (the
  // same whatever the folder's size), then back. Opening, the box stretches past;
  // closing, what's below bounces up. Only the slide of the folder's start changes.
  const FOLDER_SPRING_MS = 420;
  const FOLDER_OVERSHOOT_PX = 2;
  const FOLDER_CLOSE_BOUNCE_PX = 1.5;
  const FOLDER_SELECTOR = "zen-folder, tab-group:not([split-view-group])";

  // The spring moved by fractions of a pixel, and the box's 1px outline fades for a
  // frame between pixels, so its bottom edge flickered: the motion is held steps,
  // each on a whole screen pixel counted from where it comes to rest.
  const cubicBezier = (x1, y1, x2, y2) => (t) => {
    let u = t;
    for (let i = 0; i < 8; i++) {
      const x = 3 * (1 - u) * (1 - u) * u * x1 + 3 * (1 - u) * u * u * x2 + u * u * u - t;
      const dx = 3 * (1 - u) * (1 - u) * x1 + 6 * (1 - u) * u * (x2 - x1) + 3 * u * u * (1 - x2);
      if (Math.abs(x) < 1e-5 || !dx) {
        break;
      }
      u = Math.min(1, Math.max(0, u - x / dx));
    }
    return 3 * (1 - u) * (1 - u) * u * y1 + 3 * (1 - u) * u * u * y2 + u * u * u;
  };
  const EASE_OUT = cubicBezier(0.25, 1, 0.5, 1);
  const EASE_IN_OUT = cubicBezier(0.42, 0, 0.58, 1);
  const STEPS_PER_SECOND = 120;

  // points: [offset, value, easing to the next point]
  function pixelSteps(prop, points, duration, restValue) {
    const scale = window.devicePixelRatio || 1;
    const count = Math.max(2, Math.ceil((duration / 1000) * STEPS_PER_SECOND));
    const valueAt = (t) => {
      for (let i = 0; i < points.length - 1; i++) {
        const [a, from, ease] = points[i];
        const [b, to] = points[i + 1];
        if (t <= b) {
          const local = b > a ? (t - a) / (b - a) : 1;
          return from + (to - from) * (ease ? ease(local) : local);
        }
      }
      return points.at(-1)[1];
    };
    const frames = [];
    let last = null;
    for (let i = 0; i <= count; i++) {
      const offset = i / count;
      const exact = i === count ? restValue : valueAt(offset);
      const value = i === count ? restValue : restValue + Math.round((exact - restValue) * scale) / scale;
      if (value === last && i !== count) {
        continue;
      }
      last = value;
      frames.push({ [prop]: `${value}px`, offset, easing: "steps(1, end)" });
    }
    if (frames[0].offset !== 0) {
      frames.unshift({ [prop]: `${points[0][1]}px`, offset: 0, easing: "steps(1, end)" });
    }
    delete frames.at(-1).easing;
    return frames;
  }

  // Zen's folder slides: two keyframes and a duration
  const isSlide = (keyframes, options) =>
    Array.isArray(keyframes) && keyframes.length === 2 && typeof options === "object" && options?.duration > 0;

  const bounceOn = () => {
    try {
      return Services.prefs.getBoolPref("zia.folders.bounce", true);
    } catch (err) {
      return false;
    }
  };

  // a few pixels past the end, whichever way it's going
  const pastEnd = (from, to) => to + Math.sign(to - from) * Math.min(FOLDER_OVERSHOOT_PX, Math.abs(to - from) / 4);

  // the folder's height animated outright, held for the time (zia-folder-holding)
  function animateFolderHeight(container, from, to, options, animate = Element.prototype.animate) {
    container.setAttribute("zia-folder-holding", "true");
    const done = () => {
      if (!container.ziaHold) {
        container.removeAttribute("zia-folder-holding");
      }
    };
    animate.call(container, [{ height: `${from}px` }, { height: `${to}px` }], options).finished.then(done, done);
  }

  const isFolder = (el) =>
    el?.localName === "zen-folder" || (el?.localName === "tab-group" && !el.hasAttribute("split-view-group"));

  function springFolderAnimation(element, keyframes, options) {
    // (a space's pinned tabs, hidden by clicking its name, are a folder to Zen too:
    // the same start and slide, so the tabs below spring the same way)
    const spaceStart = element.classList?.contains("space-fake-collapsible-start");
    if (
      !element.classList?.contains("zen-tab-group-start") ||
      !(spaceStart || isFolder(element.parentElement?.parentElement)) ||
      !isSlide(keyframes, options)
    ) {
      return null;
    }
    // Clicked open and shut quickly, Zen's ends go stale (opening "from 0 to 0"): the
    // way comes from the folder, and the ends from where open (0) and shut really are
    const folder = spaceStart ? element.closest("zen-workspace") : element.parentElement.parentElement;
    if (!folder) {
      return null;
    }
    // With a tab selected inside, Zen shows just that tab and the other tabs' own
    // animations carry the motion (springFolderItem), so Zen's slide is left as it was.
    // The same for a space's pinned tabs holding the selected tab (or one kept showing):
    // Zen's slide goes nowhere then, and Zia's slid the whole section up out of sight,
    // that tab with it, for it to snap back once done (and opening, down from nothing)
    const holdsShown = spaceStart
      ? folder.collapsiblePins?.hasAttribute("has-active") || element.parentElement.contains(gBrowser.selectedTab)
      : folder.hasAttribute("has-active") || folder.contains(gBrowser.selectedTab);
    if (holdsShown) {
      element.parentElement.ziaHold?.();
      return null;
    }
    const closing = spaceStart ? folder.hasAttribute("collapsedpinnedtabs") : folder.hasAttribute("collapsed");
    // (a folder whose one showing tab was just dragged out of it already
    // looks shut: its room closes, without the bounce, 28-tab-dragging)
    const lentOut = (folder.ziaLentUntil || 0) > Date.now();
    const zenFrom = parseFloat(keyframes[0]?.marginTop);
    const zenTo = parseFloat(keyframes[1]?.marginTop);
    // (a space's pinned section keeps its bottom line when hidden: shut by its whole
    // height, the line vanished and came back, and the tabs below snapped down)
    const line = spaceStart ? element.parentElement.querySelector(":scope > .pinned-tabs-container-separator") : null;
    const lineHeight = line ? line.getBoundingClientRect().height : 0;
    const shut = -Math.max(
      1,
      element.parentElement.getBoundingClientRect().height - lineHeight,
      ...(spaceStart ? [] : [closing ? -zenTo : -zenFrom].filter(Number.isFinite))
    );
    const from = closing ? 0 : Number.isFinite(zenFrom) && zenFrom < 0 ? zenFrom : shut;
    // (a space's own end is where Zen leaves it once done: ended anywhere
    // else, the tabs below jumped the difference as Zen's took over)
    const zenShut = Number.isFinite(zenTo) && zenTo < 0;
    const to = closing ? (spaceStart && zenShut ? zenTo : zenShut ? Math.min(zenTo, shut) : shut) : 0;
    // Spring off: Zen's own timing, but still the folder opening over its
    // tabs (holdFolderContents); the setting is for the bounce only
    // (a folder just dropped into it opens it, its room already made by the drag: at
    // once, rather than shut and springing open again, 28-tab-dragging)
    if ((folder.ziaDroppedUntil || 0) > Date.now() && !closing) {
      return { from: to, to, closing, plain: true, keyframes: [{ marginTop: `${to}px` }, { marginTop: `${to}px` }], options: { ...options, duration: 0 } };
    }
    if (!bounceOn() || lentOut) {
      return { from, to, closing, plain: true, keyframes: [{ marginTop: `${from}px` }, { marginTop: `${to}px` }], options };
    }
    // Opening, the margin goes a little past 0; closing, a little past shut, so the
    // rows below rise past their place and drop back.
    // Pinned-tabs section (spaceStart) has no 1px glass-folder border outline, so use
    // native full-refresh-rate WAAPI interpolation instead of quantized pixelSteps.
    const past = pastEnd(from, to);
    return {
      from,
      to,
      closing,
      keyframes: spaceStart
        ? [
            { marginTop: `${from}px`, offset: 0, easing: "cubic-bezier(0.25, 1, 0.5, 1)" },
            { marginTop: `${past}px`, offset: 0.62, easing: "cubic-bezier(0.42, 0, 0.58, 1)" },
            { marginTop: `${to}px`, offset: 1 },
          ]
        : pixelSteps("marginTop", [[0, from, EASE_OUT], [0.62, past, EASE_IN_OUT], [1, to]], FOLDER_SPRING_MS, to),
      options: { ...options, duration: FOLDER_SPRING_MS, easing: "linear" },
    };
  }

  // Closing, the contents shrink to nothing before the overshoot, and a height can't
  // go below nothing, so the overshoot moved nothing: a negative bottom margin pulls
  // the folder's box and everything below up past their place and back.
  function bounceUpAfterClosing(container, animate) {
    if (!container?.classList?.contains("tab-group-container") && !container?.classList?.contains("zen-workspace-pinned-tabs-section")) {
      return;
    }
    // A space's pinned section never shrinks to nothing (its line stays), so the slide's
    // own overshoot already moves line and tabs together; this on top over-bounced the tabs
    const line = container.querySelector(":scope > .pinned-tabs-container-separator");
    if (line && line.getBoundingClientRect().height > 0) {
      return;
    }
    animate.call(
      container,
      pixelSteps("marginBottom", [[0, 0, null], [0.45, 0, EASE_OUT], [0.66, -FOLDER_CLOSE_BOUNCE_PX, EASE_IN_OUT], [1, 0]], FOLDER_SPRING_MS, 0),
      { duration: FOLDER_SPRING_MS }
    );
  }

  // Unified per-item shrink + fade for a space's Pinned section when no pinned tab is
  // selected (matching the active-tab Pinned collapse and Recents collapse). Holds
  // space-fake-collapsible-start at marginTop: 0 during the animation, animates each
  // visible pinned item's height + opacity, and settles start.style.marginTop cleanly
  // at the end so Zen's collapsed layout stays untouched.
  function holdPinnedSectionContents(start, spring, animate) {
    const container = start?.parentElement;
    if (!start?.classList?.contains("space-fake-collapsible-start") || !container?.classList?.contains("zen-workspace-pinned-tabs-section")) {
      return null;
    }
    const ws = container.closest("zen-workspace");
    if (!ws) {
      return null;
    }

    const settledStates = new Map();
    let settledStartMargin = null;
    let settledBounceMargin = 0;
    let prevEndHoldMargin = null;
    if (container.__ziaPinnedAnim) {
      const prev = container.__ziaPinnedAnim;
      prevEndHoldMargin = prev.endHoldMargin;
      // Zen's #animateItem cancels start's prior animation right before calling start.animate(),
      // so spring.from carries the exact mid-flight marginTop Zen sampled before canceling.
      if (Number.isFinite(spring.from)) {
        settledStartMargin = spring.from;
      }
      if (prev.bounceTarget?.isConnected && prev.bounceProp) {
        const curB = parseFloat(getComputedStyle(prev.bounceTarget)[prev.bounceProp]);
        if (Number.isFinite(curB)) {
          settledBounceMargin = curB;
        }
      }
      for (const el of prev.itemEls || []) {
        if (!el.isConnected) {
          continue;
        }
        const cs = getComputedStyle(el);
        settledStates.set(el, {
          height: el.getBoundingClientRect().height,
          opacity: parseFloat(cs.opacity),
          marginTop: parseFloat(cs.marginTop) || 0,
          marginBottom: parseFloat(cs.marginBottom) || 0,
        });
      }
      prev.cancel();
      container.__ziaPinnedAnim = null;
    }

    const { closing, from, to, plain } = spring;
    const token = (container.__ziaPinnedAnimToken || 0) + 1;
    container.__ziaPinnedAnimToken = token;

    const items = [...container.children].filter((el) => {
      if (el === start || el.classList?.contains("pinned-tabs-container-separator")) {
        return false;
      }
      if (el.hidden || el.hasAttribute("zen-empty-tab")) {
        return false;
      }
      return el.classList?.contains("tabbrowser-tab") || el.localName === "tab-group" || el.localName === "zen-folder";
    });

    // On expand, ZenFolders.animateExpand starts its own itemsToReveal WAAPI animations
    // right before animating groupStart. Cancel those competing item animations after
    // snapshotting settledStates so we measure true natural heights and avoid double-animating.
    for (const el of items) {
      for (const a of el.getAnimations?.() || []) {
        try {
          a.cancel();
        } catch {}
      }
    }

    const measured = [];
    let deltaItems = 0;
    for (const el of items) {
      const h = el.getBoundingClientRect().height;
      if (h > 0) {
        const cs = getComputedStyle(el);
        const mT = parseFloat(cs.marginTop) || 0;
        const mB = parseFloat(cs.marginBottom) || 0;
        measured.push({ el, height: h, mT, mB });
        deltaItems += h + mT + mB;
      }
    }
    if (!measured.length) {
      return null;
    }

    // Match Zen's exact collapsed resting offset (includes collapsedMarginOffset -4px and any
    // flex row-gap remaining between 0-height items) so Recents lands with 0.0px jolt when
    // Zen commits start.style.marginTop = to at animation end.
    const collapsedMargin = closing ? to : from;
    const endHoldMargin =
      !closing && prevEndHoldMargin !== null ? prevEndHoldMargin : Math.min(0, collapsedMargin + deltaItems);

    const duration = plain ? spring.options.duration || 240 : FOLDER_SPRING_MS;
    const anims = [];
    const touchedEls = [];
    const activeItemEls = [];

    const cleanup = (isComplete = false) => {
      // On natural completion of collapse, commit Zen's negative marginTop BEFORE
      // releasing item height animations so there is zero 1-frame flash.
      if (isComplete && closing && ws.hasAttribute("collapsedpinnedtabs")) {
        start.style.marginTop = `${to}px`;
      }
      for (const a of anims) {
        try {
          a.cancel();
        } catch {}
      }
      for (const el of touchedEls) {
        el.style.removeProperty("overflow");
        el.style.removeProperty("min-height");
      }
      if (container.__ziaPinnedAnimToken === token) {
        container.__ziaPinnedAnim = null;
      }
    };

    for (const { el, height, mT, mB } of measured) {
      const settled = settledStates.get(el);
      const fromH = settled && Number.isFinite(settled.height) ? settled.height : closing ? height : 0;
      const fromOp = settled && Number.isFinite(settled.opacity) ? settled.opacity : closing ? 1 : 0;
      const fromMT = settled && Number.isFinite(settled.marginTop) ? settled.marginTop : closing ? mT : 0;
      const fromMB = settled && Number.isFinite(settled.marginBottom) ? settled.marginBottom : closing ? mB : 0;
      const toH = closing ? 0 : height;
      const toOp = closing ? 0 : 1;
      const toMT = closing ? 0 : mT;
      const toMB = closing ? 0 : mB;

      el.style.overflow = "hidden";
      el.style.minHeight = "0px";
      touchedEls.push(el);
      activeItemEls.push(el);
      if (!plain) {
        anims.push(
          animate.call(
            el,
            [
              {
                height: `${fromH}px`,
                marginTop: `${fromMT}px`,
                marginBottom: `${fromMB}px`,
                opacity: String(fromOp),
                offset: 0,
                easing: "cubic-bezier(0.25, 1, 0.5, 1)",
              },
              {
                height: `${toH}px`,
                marginTop: `${toMT}px`,
                marginBottom: `${toMB}px`,
                opacity: String(toOp),
                offset: FOLDER_ARRIVE,
              },
              {
                height: `${toH}px`,
                marginTop: `${toMT}px`,
                marginBottom: `${toMB}px`,
                opacity: String(toOp),
                offset: 1,
              },
            ],
            { duration, easing: "linear", fill: "forwards" }
          )
        );
      } else {
        anims.push(
          animate.call(
            el,
            [
              { height: `${fromH}px`, marginTop: `${fromMT}px`, marginBottom: `${fromMB}px`, opacity: String(fromOp) },
              { height: `${toH}px`, marginTop: `${toMT}px`, marginBottom: `${toMB}px`, opacity: String(toOp) },
            ],
            { duration, easing: spring.options.easing || "cubic-bezier(0.32, 0.72, 0, 1)", fill: "forwards" }
          )
        );
      }
    }

    let bounceTarget = null;
    let bounceProp = null;
    if (!plain) {
      const bouncePx = closing ? -FOLDER_CLOSE_BOUNCE_PX : FOLDER_OVERSHOOT_PX;
      const line = container.querySelector(":scope > .pinned-tabs-container-separator");
      const target = line && line.getBoundingClientRect().height > 0 ? line : container;
      const prop = target === line ? "marginTop" : "marginBottom";
      bounceTarget = target;
      bounceProp = prop;
      anims.push(
        animate.call(
          target,
          [
            { [prop]: `${settledBounceMargin}px`, offset: 0, easing: "cubic-bezier(0.25, 1, 0.5, 1)" },
            { [prop]: `${bouncePx}px`, offset: FOLDER_ARRIVE, easing: "cubic-bezier(0.42, 0, 0.58, 1)" },
            { [prop]: "0px", offset: 1 },
          ],
          { duration, easing: "linear" }
        )
      );
    }

    container.__ziaPinnedAnim = {
      cancel: () => cleanup(false),
      token,
      itemEls: activeItemEls,
      endHoldMargin,
      bounceTarget,
      bounceProp,
    };
    Promise.all(anims.map((a) => a.finished.catch(() => {}))).then(() => {
      if (container.__ziaPinnedAnimToken === token) {
        cleanup(true);
      }
    });

    const startFrom =
      settledStartMargin !== null
        ? Math.max(endHoldMargin, Math.min(0, settledStartMargin))
        : closing
          ? 0
          : endHoldMargin;
    const startTo = closing ? endHoldMargin : 0;

    // Never jump start.marginTop to `to` inside the keyframes (interpolating 0.999->1
    // causes a 1-frame offscreen slam); cleanup(true) commits start.style.marginTop = to
    // synchronously right before canceling the item animations.
    if (closing) {
      return plain
        ? [
            { marginTop: `${startFrom}px`, offset: 0, easing: spring.options.easing || "cubic-bezier(0.32, 0.72, 0, 1)" },
            { marginTop: `${startTo}px`, offset: 1 },
          ]
        : [
            { marginTop: `${startFrom}px`, offset: 0, easing: "cubic-bezier(0.25, 1, 0.5, 1)" },
            { marginTop: `${startTo}px`, offset: FOLDER_ARRIVE },
            { marginTop: `${startTo}px`, offset: 1 },
          ];
    }
    return plain
      ? [
          { marginTop: `${startFrom}px`, offset: 0, easing: spring.options.easing || "cubic-bezier(0.32, 0.72, 0, 1)" },
          { marginTop: "0px", offset: 1 },
        ]
      : [
          { marginTop: `${startFrom}px`, offset: 0, easing: "cubic-bezier(0.25, 1, 0.5, 1)" },
          { marginTop: "0px", offset: FOLDER_ARRIVE },
          { marginTop: "0px", offset: 1 },
        ];
  }

  // Zen opens a folder by sliding its contents down from under its name (a clipped
  // margin). As in Dia, the tabs stay put and the folder opens over them: the margin
  // jumps to its end (closing, waits for it) and the folder's height takes the motion,
  // so the rows below move as before. Closing, the tabs fade out in place.
  function holdFolderContents(start, spring, animate) {
    const container = start.parentElement;
    if (!container?.classList?.contains("tab-group-container")) {
      return null;
    }
    const { to, closing } = spring;
    // From the height it's at (turned round part way); reopened mid-close, the height
    // kept when that close was stopped a moment ago
    const kept = container.ziaShown;
    container.ziaShown = null;
    const fromHeight = kept && performance.now() - kept.at < 100 ? kept.height : container.getBoundingClientRect().height;
    container.ziaHold?.();
    // to the measured height open or shut, not the margin's: Zen's ends go stale, and an
    // empty folder's margin moves just a few pixels, which stepped the height
    const knownOpen = container.__ziaKnownOpenHeight;
    container.__ziaKnownOpenHeight = null;
    let openHeight;
    let toHeight;
    if (!closing && knownOpen && performance.now() - knownOpen.at < 50) {
      openHeight = knownOpen.height;
      toHeight = openHeight;
    } else {
      const saved = start.style.marginTop;
      start.style.marginTop = "0px";
      openHeight = container.getBoundingClientRect().height;
      toHeight = openHeight;
      if (closing) {
        start.style.marginTop = `${-2 * openHeight - 1}px`;
        toHeight = container.getBoundingClientRect().height;
      }
      start.style.marginTop = saved;
    }
    // Shut, the margin takes everything in the folder out of sight (Zen's
    // own end can fall short when it's turned round part way)
    const shut = Math.min(to, -openHeight);
    // Already there: nothing moves (Zen's own slide would move the tabs)
    if (!(Math.abs(toHeight - fromHeight) > 0.5)) {
      const still = `${closing ? shut : 0}px`;
      return [{ marginTop: still }, { marginTop: still }];
    }
    const heights = spring.plain
      ? [{ height: `${fromHeight}px` }, { height: `${toHeight}px` }]
      : pixelSteps(
          "height",
          [
            [0, fromHeight, EASE_OUT],
            [0.62, Math.max(0, pastEnd(fromHeight, toHeight)), EASE_IN_OUT],
            [1, toHeight],
          ],
          spring.options.duration,
          toHeight
        );
    const margin = closing
      ? [{ marginTop: "0px" }, { marginTop: "0px", offset: 0.999 }, { marginTop: `${shut}px` }]
      : [{ marginTop: "0px" }, { marginTop: "0px" }];

    const fades = [];
    if (closing) {
      const ws = container.closest?.("zen-workspace");
      const getBounds = (el) =>
        window.windowUtils?.getBoundsWithoutFlushing
          ? window.windowUtils.getBoundsWithoutFlushing(el)
          : el.getBoundingClientRect();
      const wsRect = ws ? getBounds(ws) : null;
      const vpTop = wsRect && wsRect.height > 0 ? wsRect.top : 0;
      const vpBottom = wsRect && wsRect.height > 0 ? wsRect.bottom : window.innerHeight;
      for (const child of container.children) {
        if (child === start) {
          continue;
        }
        const r = getBounds(child);
        if (r.height <= 0 || r.bottom < vpTop - 80) {
          continue;
        }
        if (r.top > vpBottom + 80) {
          break;
        }
        fades.push(
          animate.call(child, [{ opacity: 1 }, { opacity: 0 }], { duration: 220, easing: "ease-in", fill: "forwards" })
        );
      }
    }
    container.setAttribute("zia-folder-holding", "true");
    const growing = animate.call(container, heights, { duration: spring.options.duration, easing: spring.options.easing || "linear" });
    let done = false;
    const unfade = () => {
      for (const fade of fades) {
        fade.cancel();
      }
      gBrowser.tabContainer.removeEventListener("TabSelect", onSelect);
      window.removeEventListener("TabGroupExpand", onOpen, true);
    };
    // (however it's opened: not every opening comes through here)
    const onOpen = (event) => {
      if (event.target !== container.parentElement) {
        return;
      }
      // Opened again part way through closing: it grows back from where it got to, not
      // snapping open (Zen doesn't animate it, its margin never having got to closed)
      const midway = growing.playState === "running";
      const shown = container.getBoundingClientRect().height;
      // (for Zen's opening animation, which comes just after)
      container.ziaShown = { height: shown, at: performance.now() };
      stop();
      if (!midway) {
        return;
      }
      requestAnimationFrame(() => {
        if (container.ziaHold || !container.isConnected) {
          return;
        }
        const full = container.getBoundingClientRect().height;
        if (Math.abs(full - shown) < 1) {
          return;
        }
        animateFolderHeight(container, shown, full, { duration: FOLDER_SPRING_MS, easing: "cubic-bezier(0.25, 1, 0.5, 1)" }, animate);
      });
    };
    // A tab selected inside the closed folder is shown by Zen: it can't
    // stay faded out
    const onSelect = () => {
      if (container.contains(gBrowser.selectedTab)) {
        unfade();
      }
    };
    const stop = () => {
      if (done) {
        return;
      }
      done = true;
      if (container.ziaHold === stop) {
        container.ziaHold = null;
      }
      container.removeAttribute("zia-folder-holding");
      growing.cancel();
      unfade();
    };
    container.ziaHold = stop;
    // Closing, it's watched for opening again: that opening needn't come back through
    // here, and the tabs were left faded out in an open folder
    if (closing) {
      window.addEventListener("TabGroupExpand", onOpen, true);
    }
    growing.finished.then(() => {
      if (!closing || !container.parentElement?.hasAttribute("collapsed")) {
        stop();
        return;
      }
      // Closed, the tabs stay faded out: Zen leaves them just above the folder, where they
      // flashed over the rows above. They come back as it opens again or one is selected.
      // It's shut all the way whatever end Zen keeps: Zen writes its own (short, turned
      // round part way) just after, so this waits a frame, before anything's drawn.
      requestAnimationFrame(() => {
        if (done || !container.parentElement?.hasAttribute("collapsed")) {
          return;
        }
        if (parseFloat(getComputedStyle(start).marginTop) > shut + 0.5) {
          start.style.marginTop = `${shut}px`;
        }
        container.removeAttribute("zia-folder-holding");
        growing.cancel();
      });
      gBrowser.tabContainer.addEventListener("TabSelect", onSelect);
    }, () => {});
    return margin;
  }

  // With a tab selected inside, Zen shrinks the other tabs away (or grows them back)
  // instead of sliding, so the spring never ran: their own animations get its first leg
  // (arriving at 62%), and the contents stretch or pull past, then settle.
  const FOLDER_ARRIVE = 0.62;
  let folderMotion = null;

  function noteFolderMotion(event) {
    const group = event.target;
    // (a space's pinned tabs, hidden or shown by clicking its name, too: holding the open tab,
    // in a folder there or not, they shut without a bounce, as Zen's slide is skipped then)
    if (!isFolder(group) && group?.localName !== "zen-workspace-collapsible-pins") {
      return;
    }
    const motion = {
      group,
      closing: event.type === "TabGroupCollapse",
      hadActive: group.hasAttribute("has-active"),
      bounced: false,
    };
    folderMotion = motion;
    setTimeout(() => {
      if (folderMotion === motion) {
        folderMotion = null;
      }
    }, 0);
  }

  function springFolderItem(element, keyframes, options) {
    const motion = folderMotion;
    if (
      !motion ||
      !isSlide(keyframes, options) ||
      !(motion.closing ? motion.group.hasAttribute("has-active") : motion.hadActive) ||
      // (a folder opened where it is inside a closed one: Zen's own grow and shrink.
      // Held at no height till the end, as here, its tabs popped in once done, as
      // there's no shrinking rule round them to carry the motion)
      motion.group.matches("[zia-open-in-closed], [zia-closing-in-closed]")
    ) {
      return null;
    }
    const container = motion.group.groupContainer;
    if (!container?.contains(element) || container === element) {
      return null;
    }
    const [a, b] = keyframes;
    const props = Object.keys(b).filter((prop) => prop !== "offset" && prop !== "easing" && prop !== "composite");
    if (!props.includes("height")) {
      return null;
    }
    const scale = window.devicePixelRatio || 1;
    // Growing back to its own size ("auto"): to the size it has open, measured,
    // and handed back to auto at the end. Held at the size it started at till
    // then, the tabs faded in squashed onto one row and popped to their height
    // once done.
    const natural = {};
    if (Number.isFinite(parseFloat(a?.height)) && !Number.isFinite(parseFloat(b.height))) {
      const style = element.style;
      const saved = [style.height, style.minHeight];
      style.height = "";
      style.minHeight = "";
      natural.height = element.getBoundingClientRect().height;
      natural.minHeight = parseFloat(getComputedStyle(element).minHeight);
      [style.height, style.minHeight] = saved;
    }
    const tracks = [];
    for (const prop of props) {
      const from = parseFloat(a?.[prop]);
      let to = parseFloat(b[prop]);
      let end;
      if (Number.isFinite(from) && !Number.isFinite(to) && Number.isFinite(natural[prop]) && natural[prop] > 0) {
        to = natural[prop];
        end = b[prop];
      }
      const numeric = Number.isFinite(from) && Number.isFinite(to);
      if (prop === "height" && (!numeric || from === to)) {
        return null;
      }
      if (numeric) {
        tracks.push({ prop, from, to, end, unit: prop === "opacity" ? "" : "px" });
      } else if (Number.isFinite(from)) {
        // (anything else growing back to its own size holds where it starts
        // until the very end)
        tracks.push({ prop, hold: a[prop], end: b[prop] });
      } else {
        tracks.push({ prop, hold: b[prop], end: b[prop] });
      }
    }
    if (!bounceOn()) {
      return null;
    }
    const isCollapsiblePins = motion.group?.localName === "zen-workspace-collapsible-pins";
    let frames;
    if (isCollapsiblePins) {
      const f0 = { offset: 0, easing: "cubic-bezier(0.25, 1, 0.5, 1)" };
      const fMid = { offset: FOLDER_ARRIVE };
      const fEnd = { offset: 1 };
      for (const track of tracks) {
        if (track.hold !== undefined) {
          f0[track.prop] = track.hold;
          fMid[track.prop] = track.hold;
          fEnd[track.prop] = track.end;
        } else {
          f0[track.prop] = `${track.from}${track.unit}`;
          fMid[track.prop] = `${track.to}${track.unit}`;
          fEnd[track.prop] = track.end !== undefined ? track.end : `${track.to}${track.unit}`;
        }
      }
      frames = [f0, fMid, fEnd];
    } else {
      const count = Math.max(2, Math.ceil((FOLDER_SPRING_MS / 1000) * STEPS_PER_SECOND));
      frames = [];
      for (let i = 0; i <= count; i++) {
        const offset = i / count;
        const k = offset >= FOLDER_ARRIVE ? 1 : EASE_OUT(offset / FOLDER_ARRIVE);
        const frame = { offset, easing: "steps(1, end)" };
        for (const track of tracks) {
          if (track.hold !== undefined) {
            frame[track.prop] = i === count ? track.end : track.hold;
            continue;
          }
          if (track.end !== undefined && i === count) {
            frame[track.prop] = track.end;
            continue;
          }
          let value = track.from + (track.to - track.from) * k;
          if (track.unit) {
            value = track.to + Math.round((value - track.to) * scale) / scale;
          }
          frame[track.prop] = `${value}${track.unit}`;
        }
        frames.push(frame);
      }
      delete frames.at(-1).easing;
    }
    const bouncePx = motion.closing ? -FOLDER_CLOSE_BOUNCE_PX : FOLDER_OVERSHOOT_PX;
    const bounce = motion.bounced
      ? null
      : {
          container,
          keyframes: isCollapsiblePins
            ? [
                { marginBottom: "0px", offset: 0, easing: "cubic-bezier(0.25, 1, 0.5, 1)" },
                { marginBottom: `${bouncePx}px`, offset: FOLDER_ARRIVE, easing: "cubic-bezier(0.42, 0, 0.58, 1)" },
                { marginBottom: "0px", offset: 1 },
              ]
            : pixelSteps(
                "marginBottom",
                [
                  [0, 0, EASE_OUT],
                  [FOLDER_ARRIVE, bouncePx, EASE_IN_OUT],
                  [1, 0],
                ],
                FOLDER_SPRING_MS,
                0
              ),
        };
    motion.bounced = true;
    return {
      bounce,
      keyframes: frames,
      options: { ...options, duration: FOLDER_SPRING_MS, easing: "linear" },
    };
  }

  function allowEmojiFolderIcons() {
    const picker = window.gZenEmojiPicker;
    if (!picker || typeof picker.open !== "function" || picker.open.__zia) {
      return;
    }
    const original = picker.open;
    const patched = function (anchor, options = {}) {
      if (glassFoldersOn() && options?.onlySvgIcons && anchor?.closest?.("zen-folder")) {
        options = { ...options, onlySvgIcons: false, emojiAsSVG: true };
      }
      return original.call(this, anchor, options);
    };
    patched.__zia = true;
    picker.open = patched;
  }

  // Opening a folder that showed just its open tab, Zen restores the other tabs'
  // "own" opacity, which can't be animated to, so they popped in: they fade instead.
  function fadeBackIn(element, keyframes) {
    if (element.localName !== "tab" || !element.closest?.(FOLDER_SELECTOR)) {
      return keyframes;
    }
    if (Array.isArray(keyframes)) {
      const last = keyframes.at(-1);
      if (keyframes.length >= 2 && last && "opacity" in last && (last.opacity === "" || last.opacity == null)) {
        return [...keyframes.slice(0, -1), { ...last, opacity: 1 }];
      }
      return keyframes;
    }
    const opacity = keyframes?.opacity;
    if (Array.isArray(opacity) && opacity.length >= 2 && (opacity.at(-1) === "" || opacity.at(-1) == null)) {
      return { ...keyframes, opacity: [...opacity.slice(0, -1), 1] };
    }
    return keyframes;
  }

  // Pinned tabs tucked away and no longer showing a tab: Zen pushed the list up by the
  // shrinking folder's height too, so the separator shot out of sight and snapped back
  // to -4px. Zen's push is made to end there, the separator travelling to its place.
  function settleTuckedPins(element, keyframes) {
    const pins = window.gZenWorkspaces?.activeWorkspaceElement?.collapsiblePins;
    if (!pins || element !== pins.groupStartElement || !pins.collapsed || pins.hasAttribute("has-active")) {
      return keyframes;
    }
    // (only with folders squashed from showing one tab, held there by Zen's finished
    // animations; Zen's placeholder tab and hidden rows are always 0 high, so don't count)
    const rows = (pins.allItems || []).filter((item) => !item.hasAttribute("zen-empty-tab") && !item.hidden && getComputedStyle(item).display !== "none");
    if (!rows.some((item) => item.getBoundingClientRect().height < 1)) {
      return keyframes;
    }
    const px = (v) => parseFloat(v);
    const target = -4;
    // each margin moved so the last lands on the target, or null where it can't
    const rescaled = (values) => {
      const from = px(values[0]);
      const to = px(values.at(-1));
      if (!Number.isFinite(from) || !Number.isFinite(to) || to >= target || from === to) {
        return null;
      }
      const scale = (target - from) / (to - from);
      return values.map((v) => (Number.isFinite(px(v)) ? `${from + (px(v) - from) * scale}px` : null));
    };
    if (Array.isArray(keyframes) && keyframes.length >= 2) {
      const margins = rescaled(keyframes.map((frame) => frame?.marginTop));
      return margins ? keyframes.map((frame, i) => (margins[i] === null ? frame : { ...frame, marginTop: margins[i] })) : keyframes;
    }
    const list = keyframes?.marginTop;
    if (Array.isArray(list) && list.length >= 2) {
      const margins = rescaled(list);
      return margins ? { ...keyframes, marginTop: margins.map((v, i) => v ?? list[i]) } : keyframes;
    }
    return keyframes;
  }

  // Fast O(visible) GPU OMTA collapse/expand/select/unload for zen-workspace-collapsible-pins
  // ("Pinned"). Bypasses ZenFolders.mjs's recursive childGroupsAndTabs walk and ~3,000
  // interleaved style-dirty -> synchronous layout flushes on 1,000+ pinned tabs & nested
  // folders, animating only the visible viewport rows on the GPU compositor thread.
  const PINS_PLAIN_MS = 240;
  const PINS_PLAIN_EASING = "cubic-bezier(0.32, 0.72, 0, 1)";
  const PINS_MAX_ANIM_ITEMS = 60;
  const PINS_COLLAPSED_OFFSET = 4;

  const isCollapsiblePinsGroup = (group) => group?.localName === "zen-workspace-collapsible-pins";

  function getActivePinnedTabs(pins, container) {
    if (!pins || !container) {
      return [];
    }
    const found = new Set();
    const consider = (tab) => {
      if (
        !tab ||
        tab.localName !== "tab" ||
        !tab.pinned ||
        tab.hasAttribute("zen-essential") ||
        tab.hasAttribute("zen-empty-tab") ||
        !container.contains(tab)
      ) {
        return;
      }
      found.add(tab);
    };
    consider(gBrowser.selectedTab);
    if (Array.isArray(gBrowser.selectedTabs)) {
      for (const t of gBrowser.selectedTabs) {
        if (t?.multiselected || t?.selected) {
          consider(t);
        }
      }
    }
    for (const t of container.querySelectorAll('.tabbrowser-tab[folder-active="true"], .tabbrowser-tab[glance-id]')) {
      if (t.glanceTab?.selected || (t.hasAttribute("folder-active") && t.group === pins)) {
        consider(t);
      }
    }
    const list = [...found];
    if (list.length > 1) {
      list.sort((a, b) => (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1));
    }
    return list;
  }

  function syncPinnedKeepMarks(ws, container, activeTabs) {
    if (container) {
      for (const el of container.querySelectorAll("[zia-pins-keep]")) {
        el.removeAttribute("zia-pins-keep");
      }
    }
    if (!ws || !container || !activeTabs || !activeTabs.length) {
      ws?.removeAttribute("zia-pins-has-active");
      return;
    }
    for (const tab of activeTabs) {
      if (!tab?.isConnected || !container.contains(tab)) {
        continue;
      }
      const topItem = tab.group?.hasAttribute?.("split-view-group") ? tab.group : tab;
      topItem.setAttribute("zia-pins-keep", "true");
      for (let cur = topItem.parentElement; cur && cur !== container; cur = cur.parentElement) {
        if (cur.localName === "zen-folder" || cur.localName === "tab-group") {
          cur.setAttribute("zia-pins-keep", "true");
        }
      }
    }
    ws.setAttribute("zia-pins-has-active", "true");
  }

  function cleanStrayPinStyles(container) {
    if (!container) {
      return;
    }
    for (const el of container.querySelectorAll("[style]")) {
      if (el.classList.contains("zen-tab-group-start") || el.classList.contains("pinned-tabs-container-separator")) {
        continue;
      }
      const st = el.style;
      if (!st.opacity && !st.height && !st.minHeight) {
        continue;
      }
      if (el.closest("zen-folder[collapsed][has-active]")) {
        continue;
      }
      st.removeProperty("opacity");
      st.removeProperty("height");
      st.removeProperty("min-height");
    }
  }

  function collectVisiblePinItems(container, vpTop, vpBottom, keepBranchSet, getBounds) {
    const fadingItems = [];
    const keptItems = [];
    const keptHeaders = [];
    const walkContainer = (box) => {
      for (const el of box.children) {
        if (fadingItems.length >= PINS_MAX_ANIM_ITEMS && !keepBranchSet?.has(el)) {
          break;
        }
        if (
          el.classList?.contains("zen-tab-group-start") ||
          el.classList?.contains("pinned-tabs-container-separator") ||
          el.hidden ||
          el.hasAttribute("zen-empty-tab")
        ) {
          continue;
        }
        const isTab = el.classList?.contains("tabbrowser-tab");
        const isGroup = el.localName === "tab-group" || el.localName === "zen-folder";
        if (!isTab && !isGroup) {
          continue;
        }
        const r = getBounds(el);
        if (r.height <= 0) {
          continue;
        }
        if (r.bottom < vpTop - 80) {
          continue;
        }
        if (r.top > vpBottom + 80) {
          break;
        }
        if (keepBranchSet?.has(el)) {
          if (isGroup && !el.hasAttribute("split-view-group")) {
            const labelEl = el.querySelector(":scope > .tab-group-label-container");
            if (labelEl) {
              const lr = getBounds(labelEl);
              if (lr.height > 0 && lr.bottom >= vpTop - 80 && lr.top <= vpBottom + 80) {
                if (glassFoldersOn()) {
                  keptHeaders.push({ el: labelEl, top: lr.top, height: lr.height });
                } else {
                  fadingItems.push({ el: labelEl, top: lr.top, height: lr.height, isTallFolder: false });
                }
              }
            }
            const inner = el.groupContainer || el.querySelector(":scope > .tab-group-container");
            if (inner && !inner.hidden) {
              walkContainer(inner);
            }
          } else {
            keptItems.push({ el, top: r.top, height: r.height });
          }
        } else {
          fadingItems.push({
            el,
            top: r.top,
            height: r.height,
            isTallFolder: el.localName === "zen-folder" && r.height > 200,
          });
        }
      }
    };
    walkContainer(container);
    return { fadingItems, keptItems, keptHeaders };
  }

  function pinTranslateY(el) {
    try {
      const tf = getComputedStyle(el).transform;
      if (!tf || tf === "none") {
        return 0;
      }
      const m = new DOMMatrixReadOnly(tf);
      return Number.isFinite(m.m42) ? m.m42 : 0;
    } catch {
      return 0;
    }
  }

  function startPinGpuAnim(rawAnimate, anims, activeEls, el, fromY, toY, fromOp, toOp, bouncePx, useBounce, duration) {
    activeEls.push(el);
    if (useBounce) {
      const midY = toY + bouncePx;
      anims.push(
        rawAnimate.call(
          el,
          [
            { transform: `translateY(${fromY}px)`, opacity: String(fromOp), offset: 0, easing: "cubic-bezier(0.25, 1, 0.5, 1)" },
            { transform: `translateY(${midY}px)`, opacity: String(toOp), offset: FOLDER_ARRIVE, easing: "cubic-bezier(0.42, 0, 0.58, 1)" },
            { transform: `translateY(${toY}px)`, opacity: String(toOp), offset: 1 },
          ],
          { duration, easing: "linear", fill: "forwards" }
        )
      );
    } else {
      anims.push(
        rawAnimate.call(
          el,
          [
            { transform: `translateY(${fromY}px)`, opacity: String(fromOp) },
            { transform: `translateY(${toY}px)`, opacity: String(toOp) },
          ],
          { duration, easing: PINS_PLAIN_EASING, fill: "forwards" }
        )
      );
    }
  }

  function snapshotAndCancelFastPins(container) {
    const settledStates = new Map();
    if (container?.__ziaFastPinsAnim) {
      const prev = container.__ziaFastPinsAnim;
      for (const el of prev.itemEls || []) {
        if (!el?.isConnected) {
          continue;
        }
        const op = parseFloat(getComputedStyle(el).opacity);
        settledStates.set(el, {
          y: pinTranslateY(el),
          opacity: Number.isFinite(op) ? op : 1,
        });
      }
      prev.cancel();
      container.__ziaFastPinsAnim = null;
    }
    return settledStates;
  }

  async function fastAnimatePinsCollapse(zen, pins, rawAnimate) {
    zen.cancelPopupTimer?.();
    const container = pins?.groupContainer;
    const start = pins?.groupStartElement;
    const ws = container?.closest?.("zen-workspace");
    if (!container || !start || !ws) {
      return;
    }
    const sep = container.separatorElement || container.querySelector(":scope > .pinned-tabs-container-separator");
    const normalSection = ws.tabsContainer || ws.querySelector(":scope .zen-workspace-normal-tabs-section");

    const settledStates = snapshotAndCancelFastPins(container);
    const token = (container.__ziaFastPinsToken || 0) + 1;
    container.__ziaFastPinsToken = token;

    const selectedTabs = getActivePinnedTabs(pins, container);
    const hasActive = selectedTabs.length > 0;
    const collapsedOffset = zen.collapsedMarginOffset ?? PINS_COLLAPSED_OFFSET;

    if (hasActive) {
      container.removeAttribute("hidden");
      pins.setAttribute("has-active", "true");
      pins.activeTabs = selectedTabs;
      for (const tab of selectedTabs) {
        zen.setFolderIndentation([tab], pins, true);
      }
      syncPinnedKeepMarks(ws, container, selectedTabs);
    } else {
      syncPinnedKeepMarks(ws, container, []);
    }
    gBrowser.tabContainer._invalidateCachedVisibleTabs();

    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (zen._dontAnimateFolder || reducedMotion || typeof container.animate !== "function") {
      ws.removeAttribute("zia-pins-animating");
      start.style.marginTop = "0px";
      if (!hasActive) {
        const cRect = container.getBoundingClientRect();
        const sH = sep ? sep.getBoundingClientRect().height : 0;
        const fullH = Math.max(0, cRect.height - sH);
        start.style.marginTop = `${-(fullH + collapsedOffset)}px`;
      }
      return;
    }

    // Hold expanded layout while we measure and run the GPU accordion.
    ws.setAttribute("zia-pins-animating", "true");
    start.style.marginTop = "0px";

    const containerRect = container.getBoundingClientRect();
    const getBounds = (el) =>
      window.windowUtils?.getBoundsWithoutFlushing
        ? window.windowUtils.getBoundsWithoutFlushing(el)
        : el.getBoundingClientRect();
    const wsRect = getBounds(ws);
    const vpTop = wsRect.height > 0 ? wsRect.top : 0;
    const vpBottom = wsRect.height > 0 ? wsRect.bottom : window.innerHeight;
    const vpHeight = wsRect.height > 0 ? wsRect.height : window.innerHeight;
    const anchorTop = containerRect.top;

    const sepRect = sep ? getBounds(sep) : null;
    const sepHeight = sepRect ? sepRect.height : 0;
    const fullPinnedHeight = Math.max(0, containerRect.height - sepHeight);
    const collapsedMarginTop = -(fullPinnedHeight + collapsedOffset);

    const keepBranchSet = hasActive ? new Set(container.querySelectorAll("[zia-pins-keep]")) : null;
    const { fadingItems, keptItems, keptHeaders } = collectVisiblePinItems(
      container,
      vpTop,
      vpBottom,
      keepBranchSet,
      getBounds
    );

    const sepOnscreen = !!sepRect && sepRect.top <= vpBottom + 80;
    let exactSepDelta = null;
    const exactKeptTops = new Map();

    // Only when the entire pinned section fits near/within one viewport (small pinned list,
    // never 1,000 tabs!), probe the exact resting collapsed tops so landing jolt is 0.000px.
    if (sepOnscreen && fullPinnedHeight <= vpHeight + 120) {
      if (!hasActive) {
        start.style.marginTop = `${collapsedMarginTop}px`;
        const sepAfter = sep.getBoundingClientRect().top;
        start.style.marginTop = "0px";
        exactSepDelta = sepAfter - sepRect.top;
      } else {
        ws.removeAttribute("zia-pins-animating");
        const sepAfter = sep.getBoundingClientRect().top;
        for (const k of keptHeaders) {
          exactKeptTops.set(k.el, getBounds(k.el).top);
        }
        for (const k of keptItems) {
          exactKeptTops.set(k.el, getBounds(k.el).top);
        }
        ws.setAttribute("zia-pins-animating", "true");
        exactSepDelta = sepAfter - sepRect.top;
      }
    }

    if (!fadingItems.length && !keptItems.length && exactSepDelta === null) {
      ws.removeAttribute("zia-pins-animating");
      if (!hasActive) {
        start.style.marginTop = `${collapsedMarginTop}px`;
      }
      return;
    }

    const useBounce = bounceOn();
    const duration = useBounce ? FOLDER_SPRING_MS : PINS_PLAIN_MS;
    const largeOverflow = exactSepDelta === null;
    const fadeDuration = largeOverflow ? Math.round(duration * (useBounce ? FOLDER_ARRIVE : 0.68)) : duration;
    const settleDuration = Math.max(100, duration - fadeDuration);

    const anims = [];
    const touchedEls = [];
    const activeEls = [];
    let settleTimer = null;
    let resolveDone = null;
    const donePromise = new Promise((r) => {
      resolveDone = r;
    });

    const clearTouched = () => {
      for (const el of touchedEls) {
        el.style.removeProperty("pointer-events");
        el.style.removeProperty("position");
        el.style.removeProperty("z-index");
      }
      touchedEls.length = 0;
    };

    const cleanup = (isComplete = false) => {
      if (settleTimer !== null) {
        clearTimeout(settleTimer);
        settleTimer = null;
      }
      if (isComplete && ws.hasAttribute("collapsedpinnedtabs")) {
        if (!hasActive) {
          start.style.marginTop = `${collapsedMarginTop}px`;
        }
        ws.removeAttribute("zia-pins-animating");
      }
      for (const a of anims) {
        try {
          a.cancel();
        } catch {}
      }
      anims.length = 0;
      clearTouched();
      if (container.__ziaFastPinsToken === token) {
        ws.removeAttribute("zia-pins-animating");
        container.__ziaFastPinsAnim = null;
      }
      resolveDone?.();
    };

    container.__ziaFastPinsAnim = {
      cancel: () => cleanup(false),
      token,
      itemEls: activeEls,
    };

    // Determine kept anchor span for fading items below the active tab
    let keptFirstTop = Infinity;
    let keptTargetBottom = anchorTop;
    for (const k of [...keptHeaders, ...keptItems]) {
      if (k.top < keptFirstTop) {
        keptFirstTop = k.top;
      }
      const restTop = exactKeptTops.has(k.el) ? exactKeptTops.get(k.el) : keptTargetBottom;
      keptTargetBottom = Math.max(keptTargetBottom, restTop + k.height);
    }

    // Animate visible non-kept pinned items smoothly up + fade out on GPU
    for (const item of fadingItems) {
      const targetY = hasActive && keptFirstTop < Infinity && item.top > keptFirstTop ? keptTargetBottom : anchorTop;
      let collapsedDy = targetY - item.top;
      if (item.isTallFolder && Math.abs(collapsedDy) < 16) {
        collapsedDy = -18;
      }
      const settled = settledStates.get(item.el);
      const fromY = settled ? settled.y : 0;
      const fromOp = settled ? settled.opacity : 1;
      item.el.style.pointerEvents = "none";
      touchedEls.push(item.el);
      if (largeOverflow) {
        activeEls.push(item.el);
        anims.push(
          rawAnimate.call(
            item.el,
            [
              { transform: `translateY(${fromY}px)`, opacity: String(fromOp) },
              { transform: `translateY(${collapsedDy}px)`, opacity: "0" },
            ],
            { duration: fadeDuration, easing: "cubic-bezier(0.25, 1, 0.5, 1)", fill: "forwards" }
          )
        );
      } else {
        startPinGpuAnim(rawAnimate, anims, activeEls, item.el, fromY, collapsedDy, fromOp, 0, 0, useBounce, duration);
      }
    }

    // Animate kept active tab(s) and kept ancestor folder headers to their exact resting slot
    let estKeptY = anchorTop;
    for (const k of [...keptHeaders, ...keptItems]) {
      const restTop = exactKeptTops.has(k.el) ? exactKeptTops.get(k.el) : estKeptY;
      estKeptY = restTop + k.height;
      const toY = restTop - k.top;
      const settled = settledStates.get(k.el);
      const fromY = settled ? settled.y : 0;
      const fromOp = settled ? settled.opacity : 1;
      k.el.style.position = "relative";
      k.el.style.zIndex = "2";
      touchedEls.push(k.el);
      const bouncePx = -FOLDER_CLOSE_BOUNCE_PX;
      if (largeOverflow) {
        activeEls.push(k.el);
        anims.push(
          rawAnimate.call(
            k.el,
            [
              { transform: `translateY(${fromY}px)`, opacity: String(fromOp) },
              { transform: `translateY(${toY}px)`, opacity: "1" },
            ],
            { duration: fadeDuration, easing: "cubic-bezier(0.25, 1, 0.5, 1)", fill: "forwards" }
          )
        );
      } else {
        startPinGpuAnim(rawAnimate, anims, activeEls, k.el, fromY, toY, fromOp, 1, bouncePx, useBounce, duration);
      }
    }

    // Small/normal pinned list: glide Recents separator + normalSection continuously in lockstep
    if (!largeOverflow && Math.abs(exactSepDelta) > 0.5) {
      const bouncePx = -FOLDER_CLOSE_BOUNCE_PX;
      for (const follower of [sep, normalSection]) {
        if (!follower) {
          continue;
        }
        const settled = settledStates.get(follower);
        const fromY = settled ? settled.y : 0;
        startPinGpuAnim(rawAnimate, anims, activeEls, follower, fromY, exactSepDelta, 1, 1, bouncePx, useBounce, duration);
      }
      await Promise.all(anims.map((a) => a.finished.catch(() => {})));
      if (container.__ziaFastPinsToken === token) {
        cleanup(true);
      }
      return donePromise;
    }

    // Huge overflowing pinned list (e.g. 1,000 pinned tabs):
    // Phase 1 (0..fadeDuration): visible pinned rows glide up and fade to 0 on GPU.
    // Phase 2 (fadeDuration..duration): commit collapsed state while pinned rows are at 0
    // opacity, then smoothly settle Recents into view with zero pop or reflow.
    await Promise.all(anims.map((a) => a.finished.catch(() => {})));
    if (container.__ziaFastPinsToken !== token || !ws.hasAttribute("collapsedpinnedtabs")) {
      return donePromise;
    }

    if (!hasActive) {
      start.style.marginTop = `${collapsedMarginTop}px`;
    }
    ws.removeAttribute("zia-pins-animating");
    for (const a of anims) {
      try {
        a.cancel();
      } catch {}
    }
    anims.length = 0;
    clearTouched();
    activeEls.length = 0;

    const settleAnims = [];
    for (const follower of [sep, normalSection]) {
      if (!follower) {
        continue;
      }
      activeEls.push(follower);
      const frames = useBounce
        ? [
            { transform: "translateY(20px)", opacity: "0", offset: 0, easing: "cubic-bezier(0.25, 1, 0.5, 1)" },
            { transform: `translateY(${-FOLDER_CLOSE_BOUNCE_PX}px)`, opacity: "1", offset: 0.65, easing: "cubic-bezier(0.42, 0, 0.58, 1)" },
            { transform: "translateY(0px)", opacity: "1", offset: 1 },
          ]
        : [
            { transform: "translateY(16px)", opacity: "0" },
            { transform: "translateY(0px)", opacity: "1" },
          ];
      const a = rawAnimate.call(follower, frames, { duration: settleDuration, easing: useBounce ? "linear" : PINS_PLAIN_EASING });
      anims.push(a);
      settleAnims.push(a);
    }
    await Promise.all(settleAnims.map((a) => a.finished.catch(() => {})));
    if (container.__ziaFastPinsToken === token) {
      cleanup(true);
    }
    return donePromise;
  }

  async function fastAnimatePinsExpand(zen, pins, rawAnimate) {
    zen.cancelPopupTimer?.();
    const container = pins?.groupContainer;
    const start = pins?.groupStartElement;
    const ws = container?.closest?.("zen-workspace");
    if (!container || !start || !ws) {
      return;
    }
    const sep = container.separatorElement || container.querySelector(":scope > .pinned-tabs-container-separator");
    const normalSection = ws.tabsContainer || ws.querySelector(":scope .zen-workspace-normal-tabs-section");

    const settledStates = snapshotAndCancelFastPins(container);
    const token = (container.__ziaFastPinsToken || 0) + 1;
    container.__ziaFastPinsToken = token;

    const getBounds = (el) =>
      window.windowUtils?.getBoundsWithoutFlushing
        ? window.windowUtils.getBoundsWithoutFlushing(el)
        : el.getBoundingClientRect();

    // Snapshot pre-expand positions of Recents separator and any currently visible kept active items
    const hadActive = pins.hasAttribute("has-active");
    const prevSepTop = sep ? getBounds(sep).top : null;
    const prevKeptBranch = new Set();
    const prevKeptTops = new Map();
    if (hadActive || ws.hasAttribute("zia-pins-has-active")) {
      for (const el of container.querySelectorAll("[zia-pins-keep]")) {
        prevKeptBranch.add(el);
        if (el.localName === "zen-folder" || (el.localName === "tab-group" && !el.hasAttribute("split-view-group"))) {
          const lbl = el.querySelector(":scope > .tab-group-label-container");
          if (lbl) {
            const lr = getBounds(lbl);
            if (lr.height > 0) {
              prevKeptTops.set(lbl, { top: lr.top, height: lr.height });
            }
          }
        } else {
          const r = getBounds(el);
          if (r.height > 0) {
            prevKeptTops.set(el, { top: r.top, height: r.height });
          }
        }
      }
    }

    // Replicate ZenFolders.animateExpand's exact active-tab & folder-indent cleanup (O(activeTabs))
    container.removeAttribute("hidden");
    if (hadActive) {
      const activeTabs = pins.activeTabs || [];
      pins.removeAttribute("has-active");
      for (const tab of activeTabs) {
        const tabGroup = tab?.group?.hasAttribute?.("split-view-group") ? tab.group.group : tab?.group;
        const activeGroup = tabGroup?.activeGroups?.at(-1);
        if (activeGroup) {
          zen.setFolderIndentation([tab], activeGroup, true);
        } else {
          tab.removeAttribute("folder-active");
          (tab.group?.hasAttribute?.("split-view-group") ? tab.group : tab).style.removeProperty("--zen-folder-indent");
        }
      }
    }
    pins.activeTabs = [];
    syncPinnedKeepMarks(ws, container, []);
    cleanStrayPinStyles(container);
    start.style.marginTop = "0px";
    container.style.overflowY = "";
    gBrowser.tabContainer._invalidateCachedVisibleTabs();

    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (zen._dontAnimateFolder || reducedMotion || typeof container.animate !== "function") {
      ws.removeAttribute("zia-pins-animating");
      return;
    }

    ws.setAttribute("zia-pins-animating", "true");

    // Single layout flush to establish exact final expanded coordinates
    const containerRect = container.getBoundingClientRect();
    const wsRect = getBounds(ws);
    const vpTop = wsRect.height > 0 ? wsRect.top : 0;
    const vpBottom = wsRect.height > 0 ? wsRect.bottom : window.innerHeight;
    const anchorTop = containerRect.top;

    // Early-exit viewport scan (O(visible) — never touches hundreds of offscreen tabs/folders!)
    const { fadingItems, keptItems, keptHeaders } = collectVisiblePinItems(
      container,
      vpTop,
      vpBottom,
      prevKeptBranch.size ? prevKeptBranch : null,
      getBounds
    );

    const newSepRect = sep ? getBounds(sep) : null;
    const sepFollowerDy =
      newSepRect && prevSepTop !== null && newSepRect.top <= vpBottom + 120 ? prevSepTop - newSepRect.top : 0;

    if (!fadingItems.length && !keptItems.length && !keptHeaders.length && Math.abs(sepFollowerDy) <= 0.5) {
      ws.removeAttribute("zia-pins-animating");
      return;
    }

    const useBounce = bounceOn();
    const duration = useBounce ? FOLDER_SPRING_MS : PINS_PLAIN_MS;
    const anims = [];
    const touchedEls = [];
    const activeEls = [];

    const cleanup = () => {
      for (const a of anims) {
        try {
          a.cancel();
        } catch {}
      }
      for (const el of touchedEls) {
        el.style.removeProperty("pointer-events");
        el.style.removeProperty("position");
        el.style.removeProperty("z-index");
      }
      if (container.__ziaFastPinsToken === token) {
        ws.removeAttribute("zia-pins-animating");
        container.__ziaFastPinsAnim = null;
      }
    };

    container.__ziaFastPinsAnim = {
      cancel: cleanup,
      token,
      itemEls: activeEls,
    };

    let prevKeptFirstNewTop = Infinity;
    let prevKeptBottom = anchorTop;
    for (const k of [...keptHeaders, ...keptItems]) {
      if (k.top < prevKeptFirstNewTop) {
        prevKeptFirstNewTop = k.top;
      }
      const prevInfo = prevKeptTops.get(k.el);
      if (prevInfo) {
        prevKeptBottom = Math.max(prevKeptBottom, prevInfo.top + prevInfo.height);
      }
    }

    const bouncePx = FOLDER_OVERSHOOT_PX;

    // Unfold visible pinned items smoothly down from anchorTop (or below previously-kept active item)
    for (const item of fadingItems) {
      const originY = prevKeptFirstNewTop < Infinity && item.top > prevKeptFirstNewTop ? prevKeptBottom : anchorTop;
      let collapsedDy = originY - item.top;
      if (item.isTallFolder && Math.abs(collapsedDy) < 16) {
        collapsedDy = -18;
      }
      const settled = settledStates.get(item.el);
      const fromY = settled ? settled.y : collapsedDy;
      const fromOp = settled ? settled.opacity : 0;
      item.el.style.pointerEvents = "none";
      touchedEls.push(item.el);
      startPinGpuAnim(rawAnimate, anims, activeEls, item.el, fromY, 0, fromOp, 1, 0, useBounce, duration);
    }

    // Glide previously-visible kept active tab(s) & headers smoothly down to their expanded positions
    for (const k of [...keptHeaders, ...keptItems]) {
      const prevInfo = prevKeptTops.get(k.el);
      const settled = settledStates.get(k.el);
      const fromY = settled ? settled.y : prevInfo ? prevInfo.top - k.top : anchorTop - k.top;
      const fromOp = settled ? settled.opacity : prevInfo ? 1 : 0;
      k.el.style.position = "relative";
      k.el.style.zIndex = "2";
      touchedEls.push(k.el);
      startPinGpuAnim(rawAnimate, anims, activeEls, k.el, fromY, 0, fromOp, 1, bouncePx, useBounce, duration);
    }

    // Small/normal pinned list: glide Recents separator + normalSection smoothly down in lockstep
    if (Math.abs(sepFollowerDy) > 0.5) {
      for (const follower of [sep, normalSection]) {
        if (!follower) {
          continue;
        }
        const settled = settledStates.get(follower);
        const fromY = settled ? settled.y : sepFollowerDy;
        startPinGpuAnim(rawAnimate, anims, activeEls, follower, fromY, 0, 1, 1, bouncePx, useBounce, duration);
      }
    }

    await Promise.all(anims.map((a) => a.finished.catch(() => {})));
    if (container.__ziaFastPinsToken === token) {
      cleanup();
    }
  }

  async function fastAnimatePinsSelect(zen, pins, rawAnimate) {
    zen.cancelPopupTimer?.();
    const container = pins?.groupContainer;
    const start = pins?.groupStartElement;
    const ws = container?.closest?.("zen-workspace");
    if (!container || !start || !ws || !pins.collapsed) {
      return false;
    }
    const selectedTabs = getActivePinnedTabs(pins, container);
    if (!selectedTabs.length) {
      return false;
    }
    const prevActive = pins.activeTabs || [];
    const newlyActive = selectedTabs.filter((t) => !prevActive.includes(t));

    // Ensure any collapsed ancestor zen-folder along the selected tab's branch shows it
    for (const tab of selectedTabs) {
      let cur = tab.group?.hasAttribute?.("split-view-group") ? tab.group.group : tab.group;
      while (cur && cur.isZenFolder && !isCollapsiblePinsGroup(cur)) {
        if (cur.collapsed) {
          cur.setAttribute("has-active", "true");
          cur.activeTabs = [...new Set([...(cur.activeTabs || []), tab])];
          cur.groupContainer?.removeAttribute("hidden");
          if (cur.groupStartElement) {
            cur.groupStartElement.style.marginTop = "0px";
          }
          zen.setFolderIndentation([tab], cur, true, false);
        }
        cur = cur.group;
      }
    }

    pins.setAttribute("has-active", "true");
    pins.activeTabs = [...new Set([...prevActive, ...selectedTabs])];
    for (const tab of selectedTabs) {
      zen.setFolderIndentation([tab], pins, true, false);
    }
    container.removeAttribute("hidden");
    start.style.marginTop = "0px";
    syncPinnedKeepMarks(ws, container, pins.activeTabs);
    ws.removeAttribute("zia-pins-animating");
    gBrowser.tabContainer._invalidateCachedVisibleTabs();

    if (!zen._dontAnimateFolder && !window.matchMedia("(prefers-reduced-motion: reduce)").matches && newlyActive.length) {
      const anims = [];
      for (const tab of newlyActive) {
        const el = tab.group?.hasAttribute?.("split-view-group") ? tab.group : tab;
        anims.push(
          rawAnimate.call(
            el,
            [
              { transform: "translateY(-10px)", opacity: "0" },
              { transform: "translateY(0px)", opacity: "1" },
            ],
            { duration: 200, easing: PINS_PLAIN_EASING }
          )
        );
      }
      await Promise.all(anims.map((a) => a.finished.catch(() => {})));
    }
    return false;
  }

  async function fastAnimatePinsUnload(zen, origUnload, group, tabToUnload, ungroup, rawAnimate) {
    const isSplitView = tabToUnload?.group?.hasAttribute?.("split-view-group");
    if ((!group?.isZenFolder || !isSplitView) && !tabToUnload?.hasAttribute?.("folder-active")) {
      return;
    }
    const activeGroups = group?.activeGroups || [];
    const ws = group?.closest?.("zen-workspace") || tabToUnload?.closest?.("zen-workspace");
    const pins =
      activeGroups.find((g) => isCollapsiblePinsGroup(g)) ||
      (isCollapsiblePinsGroup(group) ? group : ws?.collapsiblePins) ||
      null;
    const container = pins?.groupContainer;
    if (!pins || !container || !ws?.hasAttribute("zia-pins-has-active") || !pins.collapsed) {
      return origUnload.call(zen, group, tabToUnload, ungroup);
    }

    const remaining = (pins.activeTabs || []).filter((t) => t !== tabToUnload);
    if (remaining.length > 0) {
      const res = await origUnload.call(zen, group, tabToUnload, ungroup);
      pins.activeTabs = (pins.activeTabs || []).filter((t) => t !== tabToUnload);
      syncPinnedKeepMarks(ws, container, pins.activeTabs);
      return res;
    }

    // Last active pinned tab leaving a collapsed Pinned section: fade out that 1 visible row
    // and glide Recents up in O(1), then restore negative marginTop without flashing 1,000 tabs.
    const start = pins.groupStartElement;
    const sep = container.separatorElement || container.querySelector(":scope > .pinned-tabs-container-separator");
    const normalSection = ws.tabsContainer || ws.querySelector(":scope .zen-workspace-normal-tabs-section");
    const collapsedOffset = zen.collapsedMarginOffset ?? PINS_COLLAPSED_OFFSET;
    const keptEls = [...container.querySelectorAll("[zia-pins-keep]")];
    const visibleHeight = sep
      ? Math.max(0, sep.getBoundingClientRect().top - container.getBoundingClientRect().top)
      : 0;

    if (
      visibleHeight > 0.5 &&
      !zen._dontAnimateFolder &&
      !window.matchMedia("(prefers-reduced-motion: reduce)").matches
    ) {
      const anims = [];
      const dur = PINS_PLAIN_MS;
      for (const el of keptEls) {
        if (el.parentElement === container) {
          anims.push(
            rawAnimate.call(
              el,
              [
                { transform: "translateY(0px)", opacity: "1" },
                { transform: `translateY(${-visibleHeight}px)`, opacity: "0" },
              ],
              { duration: dur, easing: PINS_PLAIN_EASING, fill: "forwards" }
            )
          );
        }
      }
      for (const follower of [sep, normalSection]) {
        if (follower) {
          anims.push(
            rawAnimate.call(
              follower,
              [
                { transform: "translateY(0px)" },
                { transform: `translateY(${-visibleHeight}px)` },
              ],
              { duration: dur, easing: PINS_PLAIN_EASING, fill: "forwards" }
            )
          );
        }
      }
      await Promise.all(anims.map((a) => a.finished.catch(() => {})));
      for (const a of anims) {
        try {
          a.cancel();
        } catch {}
      }
    }

    // Clear active state on pins and any collapsed inner folders (activeGroups on a zen-folder
    // does not include zen-workspace-collapsible-pins, so always include pins explicitly).
    const groupsToClean = new Set([...activeGroups, pins]);
    for (const folder of groupsToClean) {
      folder.activeTabs = (folder.activeTabs || []).filter((t) => t !== tabToUnload);
      if (folder.activeTabs.length === 0) {
        folder.removeAttribute("has-active");
        if (!isCollapsiblePinsGroup(folder) && folder.collapsed) {
          zen.styleCleanup?.(folder.allItems || []);
          folder.groupContainer?.setAttribute("hidden", "true");
          if (folder.groupStartElement) {
            folder.groupStartElement.style.marginTop = `-${collapsedOffset}px`;
          }
        }
      }
    }
    tabToUnload.removeAttribute("folder-active");
    (isSplitView ? tabToUnload.group : tabToUnload).style.removeProperty("--zen-folder-indent");
    syncPinnedKeepMarks(ws, container, []);

    if (pins.collapsed && !pins.hasAttribute("has-active") && start) {
      start.style.marginTop = "0px";
      const cRect = container.getBoundingClientRect();
      const sH = sep ? sep.getBoundingClientRect().height : 0;
      const fullH = Math.max(0, cRect.height - sH);
      start.style.marginTop = `${-(fullH + collapsedOffset)}px`;
    }
    gBrowser.tabContainer._invalidateCachedTabs?.();
    gBrowser.tabContainer._invalidateCachedVisibleTabs?.();
  }

  // Fast O(visible) expand & collapse for regular <zen-folder>s containing many tabs or
  // nested subfolders. Eliminates ZenFolders.mjs's recursive childGroupsAndTabs 3x-per-item
  // forced reflow loop on every folder expand, and uses GPU-only OMTA transform+opacity
  // when a folder overflows the viewport instead of 50+ offscreen height reflows.
  const isRegularZenFolder = (group) =>
    group?.localName === "zen-folder" && !group.matches?.("[zia-open-in-closed], [zia-closing-in-closed]");

  function getActiveFolderTabs(folder, container) {
    if (!folder || !container) {
      return [];
    }
    const found = new Set();
    const consider = (tab) => {
      if (!tab || tab.localName !== "tab" || tab.hasAttribute("zen-empty-tab") || !container.contains(tab)) {
        return;
      }
      found.add(tab);
    };
    consider(gBrowser.selectedTab);
    if (Array.isArray(gBrowser.selectedTabs)) {
      for (const t of gBrowser.selectedTabs) {
        if (t?.multiselected || t?.selected) {
          consider(t);
        }
      }
    }
    for (const t of container.querySelectorAll('.tabbrowser-tab[folder-active="true"], .tabbrowser-tab[glance-id]')) {
      if (t.glanceTab?.selected || (t.hasAttribute("folder-active") && t.group === folder)) {
        consider(t);
      }
    }
    const list = [...found];
    if (list.length > 1) {
      list.sort((a, b) => (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1));
    }
    return list;
  }

  function cleanStrayFolderStyles(container, folder) {
    if (!container) {
      return;
    }
    for (const el of container.querySelectorAll("[style]")) {
      if (el.classList.contains("zen-tab-group-start") || el.classList.contains("pinned-tabs-container-separator")) {
        continue;
      }
      const st = el.style;
      if (!st.opacity && !st.height && !st.minHeight) {
        continue;
      }
      const collapsedActiveAncestor = el.closest("zen-folder[collapsed][has-active]");
      if (collapsedActiveAncestor && collapsedActiveAncestor !== folder) {
        continue;
      }
      st.removeProperty("opacity");
      st.removeProperty("height");
      st.removeProperty("min-height");
    }
  }

  function collectFollowingVisibleSiblings(folder, vpTop, vpBottom, getBounds) {
    const out = [];
    const parent = folder?.parentElement;
    if (!parent) {
      return out;
    }
    for (let sib = folder.nextElementSibling; sib && out.length < 30; sib = sib.nextElementSibling) {
      if (sib.hidden) {
        continue;
      }
      const r = getBounds(sib);
      if (r.height <= 0) {
        continue;
      }
      if (r.bottom < vpTop - 80) {
        continue;
      }
      if (r.top > vpBottom + 80) {
        break;
      }
      out.push({ el: sib, top: r.top, height: r.height });
    }
    // Also include normal-tabs-section if folder sits in pinnedTabsContainer and normalSection is onscreen
    const ws = folder.closest?.("zen-workspace");
    const normalSec = ws?.tabsContainer || ws?.querySelector?.(":scope .zen-workspace-normal-tabs-section");
    if (normalSec && !parent.contains(normalSec) && folder.closest?.(".zen-workspace-pinned-tabs-section")) {
      const nr = getBounds(normalSec);
      if (nr.height > 0 && nr.top <= vpBottom + 80 && nr.bottom >= vpTop - 80) {
        out.push({ el: normalSec, top: nr.top, height: nr.height });
      }
    }
    return out;
  }

  function getFolderGlassMetrics(folder, vpBottom, getBounds) {
    const folderRect = getBounds(folder);
    const labelEl = folder.querySelector(":scope > .tab-group-label-container");
    const labelH = labelEl ? getBounds(labelEl).height : 38;
    const csBefore = getComputedStyle(folder, "::before");
    const topInset = parseFloat(csBefore.top) || 0;
    const bottomInset = parseFloat(csBefore.bottom) || topInset;
    const collapsedBoxH = Math.max(20, labelH - topInset * 2);
    const overflowing = folderRect.bottom > vpBottom + 40;
    const visBottom = overflowing ? vpBottom + 40 : folderRect.bottom;
    const visBoxH = Math.max(
      collapsedBoxH + 1,
      visBottom - folderRect.top - topInset - (overflowing ? 0 : bottomInset)
    );
    return { folderRect, labelH, topInset, bottomInset, collapsedBoxH, visBoxH, overflowing };
  }

  function startFolderGlassBoxAnim(rawAnimate, anims, folder, fromH, toH, overshootPx, useBounce, duration, easing) {
    if (!glassFoldersOn() || !folder || Math.abs(toH - fromH) <= 0.5) {
      return false;
    }
    const frames = useBounce
      ? [
          { bottom: "auto", height: `${fromH}px`, offset: 0, easing: "cubic-bezier(0.25, 1, 0.5, 1)" },
          {
            bottom: "auto",
            height: `${Math.max(16, toH + overshootPx)}px`,
            offset: FOLDER_ARRIVE,
            easing: "cubic-bezier(0.42, 0, 0.58, 1)",
          },
          { bottom: "auto", height: `${toH}px`, offset: 1 },
        ]
      : [
          { bottom: "auto", height: `${fromH}px` },
          { bottom: "auto", height: `${toH}px` },
        ];
    const optsBase = { duration, easing: useBounce ? "linear" : easing, fill: "forwards" };
    let started = false;
    for (const pseudoElement of ["::before", "::after"]) {
      try {
        anims.push(rawAnimate.call(folder, frames, { ...optsBase, pseudoElement }));
        started = true;
      } catch {}
    }
    return started;
  }

  function snapshotAndCancelFastFolder(folder, container) {
    const settledStates = new Map();
    const settledChildOps = new Map();
    let settledBoxHeight = null;
    let settledHeight = null;
    let wasHeightPath = false;
    let wasGpuPath = false;

    if (container?.__ziaHeightAnim) {
      const prev = container.__ziaHeightAnim;
      wasHeightPath = true;
      const h = container.getBoundingClientRect().height;
      if (Number.isFinite(h) && h >= 0) {
        settledHeight = h;
      }
      for (const el of prev.fadeEls || []) {
        if (!el?.isConnected) {
          continue;
        }
        const op = parseFloat(getComputedStyle(el).opacity);
        if (Number.isFinite(op)) {
          settledChildOps.set(el, op);
        }
      }
      prev.cancel();
      container.__ziaHeightAnim = null;
    }

    if (container?.__ziaFastFolderAnim) {
      const prev = container.__ziaFastFolderAnim;
      wasGpuPath = true;
      if (prev.hasGlassBox && folder?.isConnected) {
        const h = parseFloat(getComputedStyle(folder, "::before").height);
        if (Number.isFinite(h) && h > 0) {
          settledBoxHeight = h;
        }
      }
      for (const el of prev.itemEls || []) {
        if (!el?.isConnected) {
          continue;
        }
        const op = parseFloat(getComputedStyle(el).opacity);
        settledStates.set(el, {
          y: pinTranslateY(el),
          opacity: Number.isFinite(op) ? op : 1,
        });
      }
      prev.cancel();
      container.__ziaFastFolderAnim = null;
    }

    if (typeof container?.ziaHold === "function") {
      if (settledHeight === null) {
        const h = container.getBoundingClientRect().height;
        if (Number.isFinite(h) && h >= 0) {
          settledHeight = h;
        }
      }
      container.ziaHold();
    }

    return {
      settledStates,
      settledChildOps,
      settledBoxHeight,
      settledHeight,
      wasHeightPath,
      wasGpuPath,
    };
  }

  async function runSmallFolderHeightSpring(
    folder,
    container,
    start,
    rawAnimate,
    { closing, openHeight, fromHeight, settledChildOps, token, collapsedOffset, ws }
  ) {
    const toHeight = closing ? 0 : openHeight;
    const droppedInstant = (folder.ziaDroppedUntil || 0) > Date.now() && !closing;
    const lentOut = (folder.ziaLentUntil || 0) > Date.now();

    const commitFinal = () => {
      if (closing && folder.collapsed) {
        start.style.marginTop = `${-(openHeight + collapsedOffset)}px`;
        container.setAttribute("hidden", "true");
      } else if (!closing && !folder.collapsed) {
        start.style.marginTop = "0px";
        container.removeAttribute("hidden");
      }
    };

    if (droppedInstant || !(Math.abs(toHeight - fromHeight) > 0.5)) {
      commitFinal();
      container.removeAttribute("zia-folder-holding");
      folder.removeAttribute("zia-folder-animating");
      container.style.overflowY = "";
      return;
    }

    const useBounce = bounceOn() && !lentOut;
    const ratio = openHeight > 1 ? Math.min(1, Math.abs(toHeight - fromHeight) / openHeight) : 1;
    const baseMs = useBounce ? FOLDER_SPRING_MS : PINS_PLAIN_MS;
    const duration = Math.max(160, Math.round(baseMs * (0.45 + 0.55 * ratio)));

    const heightFrames = useBounce
      ? pixelSteps(
          "height",
          [
            [0, fromHeight, EASE_OUT],
            [0.62, Math.max(0, pastEnd(fromHeight, toHeight)), EASE_IN_OUT],
            [1, toHeight],
          ],
          duration,
          toHeight
        )
      : [{ height: `${fromHeight}px` }, { height: `${toHeight}px` }];

    start.style.marginTop = "0px";
    container.style.overflowY = "hidden";
    container.setAttribute("zia-folder-holding", "true");
    folder.setAttribute("zia-folder-animating", "true");

    const anims = [];
    const fadeEls = [];

    const heightAnim = rawAnimate.call(container, heightFrames, {
      duration,
      easing: useBounce ? "linear" : PINS_PLAIN_EASING,
      fill: "forwards",
    });
    anims.push(heightAnim);

    const getBounds = (el) =>
      window.windowUtils?.getBoundsWithoutFlushing
        ? window.windowUtils.getBoundsWithoutFlushing(el)
        : el.getBoundingClientRect();
    const wsRect = ws ? getBounds(ws) : null;
    const vpTop = wsRect && wsRect.height > 0 ? wsRect.top : 0;
    const vpBottom = wsRect && wsRect.height > 0 ? wsRect.bottom : window.innerHeight;

    const fadeMs = closing ? Math.min(220, Math.round(duration * 0.55)) : Math.min(180, Math.round(duration * 0.45));
    for (const child of container.children) {
      if (child === start || child.hasAttribute?.("zen-empty-tab")) {
        continue;
      }
      const r = getBounds(child);
      if (r.height <= 0 || r.bottom < vpTop - 80) {
        continue;
      }
      if (r.top > vpBottom + 80) {
        break;
      }
      const prevOp = settledChildOps.has(child) ? settledChildOps.get(child) : 1;
      if (closing) {
        fadeEls.push(child);
        anims.push(
          rawAnimate.call(child, [{ opacity: prevOp }, { opacity: 0 }], {
            duration: fadeMs,
            easing: "ease-in",
            fill: "forwards",
          })
        );
      } else if (prevOp < 0.99) {
        fadeEls.push(child);
        anims.push(
          rawAnimate.call(child, [{ opacity: prevOp }, { opacity: 1 }], {
            duration: fadeMs,
            easing: "ease-out",
            fill: "forwards",
          })
        );
      }
    }

    if (closing && useBounce && fromHeight > 4) {
      const line = container.querySelector(":scope > .pinned-tabs-container-separator");
      if (!line || !(line.getBoundingClientRect().height > 0)) {
        anims.push(
          rawAnimate.call(
            container,
            pixelSteps(
              "marginBottom",
              [
                [0, 0, null],
                [0.45, 0, EASE_OUT],
                [0.66, -FOLDER_CLOSE_BOUNCE_PX, EASE_IN_OUT],
                [1, 0],
              ],
              duration,
              0
            ),
            { duration }
          )
        );
      }
    }

    const cleanup = (isComplete = false) => {
      if (isComplete) {
        commitFinal();
      }
      for (const a of anims) {
        try {
          a.cancel();
        } catch {}
      }
      anims.length = 0;
      if (container.__ziaFastFolderToken === token) {
        container.removeAttribute("zia-folder-holding");
        folder.removeAttribute("zia-folder-animating");
        container.style.overflowY = "";
        container.__ziaHeightAnim = null;
      }
    };

    container.__ziaHeightAnim = {
      cancel: () => cleanup(false),
      token,
      closing,
      openHeight,
      fadeEls,
    };

    await Promise.all(anims.map((a) => a.finished.catch(() => {})));
    if (container.__ziaFastFolderToken === token) {
      cleanup(true);
    }
  }

  function batchHideNonActiveFolderItems(folder, container, selectedTabs) {
    const selectedSet = new Set(selectedTabs);
    const keepBranch = new Set();
    const splitViewIds = new Set();
    for (const tab of selectedTabs) {
      const topItem = tab.group?.hasAttribute?.("split-view-group") ? tab.group : tab;
      if (topItem !== tab && topItem.id) {
        splitViewIds.add(topItem.id);
      }
      keepBranch.add(topItem);
      for (let cur = topItem.parentElement; cur && cur !== container; cur = cur.parentElement) {
        if (cur.localName === "zen-folder" || cur.localName === "tab-group") {
          keepBranch.add(cur);
        }
      }
    }
    const hideBox = (box) => {
      for (const el of box.children) {
        if (el.classList?.contains("zen-tab-group-start") || el.hasAttribute?.("zen-empty-tab")) {
          continue;
        }
        if (selectedSet.has(el) || (el.hasAttribute?.("split-view-group") && splitViewIds.has(el.id))) {
          continue;
        }
        if (el.localName === "zen-folder" || (el.localName === "tab-group" && !el.hasAttribute("split-view-group"))) {
          const lbl = el.querySelector(":scope > .tab-group-label-container");
          if (lbl) {
            lbl.style.opacity = "0";
            lbl.style.height = "0px";
          }
          const inner = el.groupContainer || el.querySelector(":scope > .tab-group-container");
          if (inner && (!el.hasAttribute("collapsed") || keepBranch.has(el))) {
            hideBox(inner);
          }
        } else if (el.classList?.contains("tabbrowser-tab") || el.localName === "tab-group") {
          el.style.opacity = "0";
          el.style.height = "0px";
        }
      }
    };
    hideBox(container);
  }

  async function fastAnimateFolderExpand(zen, origExpand, folder, rawAnimate) {
    const container = folder?.groupContainer;
    const start = folder?.groupStartElement;
    if (!container || !start) {
      return origExpand.call(zen, folder);
    }

    zen.cancelPopupTimer?.();
    const prev = snapshotAndCancelFastFolder(folder, container);
    const { settledStates, settledChildOps, settledBoxHeight, settledHeight, wasGpuPath } = prev;
    const token = (container.__ziaFastFolderToken || 0) + 1;
    container.__ziaFastFolderToken = token;

    const getBounds = (el) =>
      window.windowUtils?.getBoundsWithoutFlushing
        ? window.windowUtils.getBoundsWithoutFlushing(el)
        : el.getBoundingClientRect();

    const ws = folder.closest?.("zen-workspace");
    const hadActive = folder.hasAttribute("has-active");
    const wasHidden = container.hasAttribute("hidden");
    const prevFolderRect = getBounds(folder);
    const prevFolderBottom = prevFolderRect.bottom;
    const prevFolderHeight = prevFolderRect.height;
    const prevContainerHeight = wasHidden ? 0 : getBounds(container).height;

    const prevKeptBranch = new Set();
    const prevKeptTops = new Map();
    if (hadActive) {
      for (const tab of folder.activeTabs || []) {
        const topItem = tab?.group?.hasAttribute?.("split-view-group") ? tab.group : tab;
        if (!topItem?.isConnected || !container.contains(topItem)) {
          continue;
        }
        prevKeptBranch.add(topItem);
        const r = getBounds(topItem);
        if (r.height > 0) {
          prevKeptTops.set(topItem, { top: r.top, height: r.height });
        }
        for (let cur = topItem.parentElement; cur && cur !== container; cur = cur.parentElement) {
          if (cur.localName === "zen-folder" || cur.localName === "tab-group") {
            prevKeptBranch.add(cur);
            const lbl = cur.querySelector(":scope > .tab-group-label-container");
            if (lbl) {
              const lr = getBounds(lbl);
              if (lr.height > 0) {
                prevKeptTops.set(lbl, { top: lr.top, height: lr.height });
              }
            }
          }
        }
      }
    }

    // Replicate ZenFolders.animateExpand's exact state cleanup in O(activeTabs) + 1 pure-write pass
    container.removeAttribute("hidden");
    if (hadActive) {
      const activeTabs = folder.activeTabs || [];
      folder.removeAttribute("has-active");
      for (const tab of activeTabs) {
        const tabGroup = tab?.group?.hasAttribute?.("split-view-group") ? tab.group.group : tab?.group;
        const activeGroup = tabGroup?.activeGroups?.at(-1);
        if (activeGroup) {
          zen.setFolderIndentation([tab], activeGroup, true);
        } else {
          tab.removeAttribute("folder-active");
          (tab.group?.hasAttribute?.("split-view-group") ? tab.group : tab).style.removeProperty("--zen-folder-indent");
        }
      }
    }
    folder.activeTabs = [];
    cleanStrayFolderStyles(container, folder);
    zen.updateFolderIcon?.(folder);
    gBrowser.tabContainer._invalidateCachedVisibleTabs?.();

    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (zen._dontAnimateFolder || reducedMotion || typeof container.animate !== "function") {
      start.style.marginTop = "0px";
      container.style.overflowY = "";
      container.removeAttribute("zia-folder-holding");
      folder.removeAttribute("zia-folder-animating");
      return;
    }

    const collapsedOffset = zen.collapsedMarginOffset ?? PINS_COLLAPSED_OFFSET;
    start.style.marginTop = "0px";
    container.style.overflowY = "";
    container.removeAttribute("zia-folder-holding");

    // Single layout flush to measure true open height and flush any cancelled transforms
    const containerRect = container.getBoundingClientRect();
    const openHeight = containerRect.height;
    const wsRect = ws ? getBounds(ws) : null;
    const vpTop = wsRect && wsRect.height > 0 ? wsRect.top : 0;
    const vpBottom = wsRect && wsRect.height > 0 ? wsRect.bottom : window.innerHeight;
    const vpHeight = wsRect && wsRect.height > 0 ? wsRect.height : window.innerHeight;

    // Small/medium folder without active tab: unified interruptible height-spring controller
    if (!hadActive && !wasGpuPath && openHeight <= vpHeight + 80 && container.children.length <= 45) {
      const fromHeight =
        settledHeight !== null ? settledHeight : wasHidden ? 0 : Math.min(openHeight, Math.max(0, prevContainerHeight));
      return runSmallFolderHeightSpring(folder, container, start, rawAnimate, {
        closing: false,
        openHeight,
        fromHeight,
        settledChildOps,
        token,
        collapsedOffset,
        ws,
      });
    }

    // Large overflowing folder (openHeight > vpHeight + 80 or >45 children) OR hadActive folder:
    // Pure GPU OMTA (transform + opacity) on ONLY the ~20-25 visible viewport rows.
    folder.setAttribute("zia-folder-animating", "true");
    const anchorTop = containerRect.top;
    const { fadingItems, keptItems, keptHeaders } = collectVisiblePinItems(
      container,
      vpTop,
      vpBottom,
      prevKeptBranch.size ? prevKeptBranch : null,
      getBounds
    );

    const newFolderBottom = getBounds(folder).bottom;
    const followerDy = newFolderBottom <= vpBottom + 120 ? prevFolderBottom - newFolderBottom : 0;
    const followers = Math.abs(followerDy) > 0.5 ? collectFollowingVisibleSiblings(folder, vpTop, vpBottom, getBounds) : [];

    if (!fadingItems.length && !keptItems.length && !keptHeaders.length && !followers.length) {
      folder.removeAttribute("zia-folder-animating");
      return;
    }

    const useBounce = bounceOn();
    const baseDuration = useBounce ? FOLDER_SPRING_MS : PINS_PLAIN_MS;
    let duration = baseDuration;
    if (settledStates.size > 0 && fadingItems.length > 0) {
      let opSum = 0;
      let opCnt = 0;
      for (const item of fadingItems) {
        const s = settledStates.get(item.el);
        if (s) {
          opSum += s.opacity;
          opCnt += 1;
        }
      }
      if (opCnt > 0) {
        const remRatio = Math.max(0.15, Math.min(1, 1 - opSum / opCnt));
        duration = Math.max(180, Math.round(baseDuration * (0.45 + 0.55 * remRatio)));
      }
    }
    const anims = [];
    const touchedEls = [];
    const activeEls = [];

    const cleanup = () => {
      for (const a of anims) {
        try {
          a.cancel();
        } catch {}
      }
      for (const el of touchedEls) {
        el.style.removeProperty("pointer-events");
        el.style.removeProperty("position");
        el.style.removeProperty("z-index");
      }
      if (container.__ziaFastFolderToken === token) {
        folder.removeAttribute("zia-folder-animating");
        container.__ziaFastFolderAnim = null;
      }
    };

    const glassMetrics = glassFoldersOn() ? getFolderGlassMetrics(folder, vpBottom, getBounds) : null;
    let hasGlassBox = false;
    if (glassMetrics) {
      const fromBoxH =
        settledBoxHeight !== null
          ? settledBoxHeight
          : hadActive
            ? Math.max(glassMetrics.collapsedBoxH, prevFolderHeight - glassMetrics.topInset - glassMetrics.bottomInset)
            : glassMetrics.collapsedBoxH;
      const boxOvershoot = glassMetrics.overflowing ? 0 : FOLDER_OVERSHOOT_PX;
      hasGlassBox = startFolderGlassBoxAnim(
        rawAnimate,
        anims,
        folder,
        fromBoxH,
        glassMetrics.visBoxH,
        boxOvershoot,
        useBounce,
        duration,
        PINS_PLAIN_EASING
      );
    }

    container.__ziaFastFolderAnim = {
      cancel: cleanup,
      token,
      itemEls: activeEls,
      hasGlassBox,
    };

    let prevKeptFirstNewTop = Infinity;
    let prevKeptBottom = anchorTop;
    for (const k of [...keptHeaders, ...keptItems]) {
      if (k.top < prevKeptFirstNewTop) {
        prevKeptFirstNewTop = k.top;
      }
      const prevInfo = prevKeptTops.get(k.el);
      if (prevInfo) {
        prevKeptBottom = Math.max(prevKeptBottom, prevInfo.top + prevInfo.height);
      }
    }

    for (const item of fadingItems) {
      const originY = prevKeptFirstNewTop < Infinity && item.top > prevKeptFirstNewTop ? prevKeptBottom : anchorTop;
      let collapsedDy = originY - item.top;
      if (Math.abs(collapsedDy) < 12) {
        collapsedDy = -16;
      }
      const settled = settledStates.get(item.el);
      const fromY = settled ? settled.y : collapsedDy;
      const fromOp = settled ? settled.opacity : 0;
      item.el.style.pointerEvents = "none";
      touchedEls.push(item.el);
      startPinGpuAnim(rawAnimate, anims, activeEls, item.el, fromY, 0, fromOp, 1, 0, useBounce, duration);
    }

    for (const k of [...keptHeaders, ...keptItems]) {
      const prevInfo = prevKeptTops.get(k.el);
      const settled = settledStates.get(k.el);
      const fromY = settled ? settled.y : prevInfo ? prevInfo.top - k.top : anchorTop - k.top;
      const fromOp = settled ? settled.opacity : prevInfo ? 1 : 0;
      k.el.style.position = "relative";
      k.el.style.zIndex = "2";
      touchedEls.push(k.el);
      startPinGpuAnim(rawAnimate, anims, activeEls, k.el, fromY, 0, fromOp, 1, FOLDER_OVERSHOOT_PX, useBounce, duration);
    }

    for (const { el } of followers) {
      const settled = settledStates.get(el);
      const fromY = settled ? settled.y : followerDy;
      startPinGpuAnim(rawAnimate, anims, activeEls, el, fromY, 0, 1, 1, FOLDER_OVERSHOOT_PX, useBounce, duration);
    }

    await Promise.all(anims.map((a) => a.finished.catch(() => {})));
    if (container.__ziaFastFolderToken === token) {
      cleanup();
    }
  }

  async function fastAnimateFolderCollapse(zen, origCollapse, folder, rawAnimate) {
    const container = folder?.groupContainer;
    const start = folder?.groupStartElement;
    if (!container || !start) {
      return origCollapse.call(zen, folder);
    }

    zen.cancelPopupTimer?.();
    const prev = snapshotAndCancelFastFolder(folder, container);
    const { settledStates, settledChildOps, settledBoxHeight, settledHeight, wasGpuPath } = prev;
    const token = (container.__ziaFastFolderToken || 0) + 1;
    container.__ziaFastFolderToken = token;

    const getBounds = (el) =>
      window.windowUtils?.getBoundsWithoutFlushing
        ? window.windowUtils.getBoundsWithoutFlushing(el)
        : el.getBoundingClientRect();

    const ws = folder.closest?.("zen-workspace");
    const selectedTabs = getActiveFolderTabs(folder, container);
    const hasActive = selectedTabs.length > 0;
    const collapsedOffset = zen.collapsedMarginOffset ?? PINS_COLLAPSED_OFFSET;

    container.removeAttribute("hidden");
    if (hasActive) {
      folder.setAttribute("has-active", "true");
      folder.activeTabs = selectedTabs;
      for (const tab of selectedTabs) {
        zen.setFolderIndentation([tab], folder, true);
      }
    }
    zen.updateFolderIcon?.(folder);
    gBrowser.tabContainer._invalidateCachedVisibleTabs?.();

    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (zen._dontAnimateFolder || reducedMotion || typeof container.animate !== "function") {
      container.removeAttribute("zia-folder-holding");
      folder.removeAttribute("zia-folder-animating");
      container.style.overflowY = "";
      if (hasActive) {
        start.style.marginTop = "0px";
        batchHideNonActiveFolderItems(folder, container, selectedTabs);
      } else {
        start.style.marginTop = "0px";
        const fullH = container.getBoundingClientRect().height;
        start.style.marginTop = `${-(fullH + collapsedOffset)}px`;
        container.setAttribute("hidden", "true");
      }
      return;
    }

    start.style.marginTop = "0px";
    container.style.overflowY = "";
    container.removeAttribute("zia-folder-holding");

    // Always do 1 layout flush so cancelled transforms/heights from mid-flight reversal are cleared
    // before reading containerRect and calling getBoundsWithoutFlushing on visible children.
    const containerRect = container.getBoundingClientRect();
    const openHeight = containerRect.height;
    const anchorTop = containerRect.top;
    const wsRect = ws ? getBounds(ws) : null;
    const vpTop = wsRect && wsRect.height > 0 ? wsRect.top : 0;
    const vpBottom = wsRect && wsRect.height > 0 ? wsRect.bottom : window.innerHeight;
    const vpHeight = wsRect && wsRect.height > 0 ? wsRect.height : window.innerHeight;

    // Small/medium folder without active tab: unified interruptible height-spring controller
    if (!hasActive && !wasGpuPath && openHeight <= vpHeight + 80 && container.children.length <= 45) {
      const fromHeight = settledHeight !== null ? settledHeight : openHeight;
      return runSmallFolderHeightSpring(folder, container, start, rawAnimate, {
        closing: true,
        openHeight,
        fromHeight,
        settledChildOps,
        token,
        collapsedOffset,
        ws,
      });
    }

    folder.setAttribute("zia-folder-animating", "true");

    let keepBranchSet = null;
    if (hasActive) {
      keepBranchSet = new Set();
      for (const tab of selectedTabs) {
        const topItem = tab.group?.hasAttribute?.("split-view-group") ? tab.group : tab;
        keepBranchSet.add(topItem);
        for (let cur = topItem.parentElement; cur && cur !== container; cur = cur.parentElement) {
          if (cur.localName === "zen-folder" || cur.localName === "tab-group") {
            keepBranchSet.add(cur);
          }
        }
      }
    }

    const { fadingItems, keptItems, keptHeaders } = collectVisiblePinItems(
      container,
      vpTop,
      vpBottom,
      keepBranchSet,
      getBounds
    );

    const useBounce = bounceOn();
    const duration = useBounce ? FOLDER_SPRING_MS : PINS_PLAIN_MS;
    let fadeDuration = Math.round(duration * (useBounce ? FOLDER_ARRIVE : 0.68));
    if (settledStates.size > 0 && fadingItems.length > 0) {
      let opSum = 0;
      let opCnt = 0;
      for (const item of fadingItems) {
        const s = settledStates.get(item.el);
        if (s) {
          opSum += s.opacity;
          opCnt += 1;
        }
      }
      if (opCnt > 0) {
        const remRatio = Math.max(0.15, Math.min(1, opSum / opCnt));
        fadeDuration = Math.max(130, Math.round(fadeDuration * (0.4 + 0.6 * remRatio)));
      }
    }
    const settleDuration = Math.max(100, duration - fadeDuration);

    const anims = [];
    const touchedEls = [];
    const activeEls = [];

    const clearTouched = () => {
      for (const el of touchedEls) {
        el.style.removeProperty("pointer-events");
        el.style.removeProperty("position");
        el.style.removeProperty("z-index");
      }
      touchedEls.length = 0;
    };

    const commitCollapsed = () => {
      if (!folder.collapsed) {
        return;
      }
      if (hasActive) {
        start.style.marginTop = "0px";
        batchHideNonActiveFolderItems(folder, container, selectedTabs);
      } else {
        start.style.marginTop = `${-(openHeight + collapsedOffset)}px`;
        container.setAttribute("hidden", "true");
      }
    };

    const cleanup = (isComplete = false) => {
      if (isComplete) {
        commitCollapsed();
      }
      for (const a of anims) {
        try {
          a.cancel();
        } catch {}
      }
      anims.length = 0;
      clearTouched();
      if (container.__ziaFastFolderToken === token) {
        folder.removeAttribute("zia-folder-animating");
        container.__ziaFastFolderAnim = null;
      }
    };

    let keptTotalH = 0;
    for (const k of [...keptHeaders, ...keptItems]) {
      keptTotalH += k.height;
    }
    const glassMetrics = glassFoldersOn() ? getFolderGlassMetrics(folder, vpBottom, getBounds) : null;
    let hasGlassBox = false;
    if (glassMetrics) {
      const fromBoxH = settledBoxHeight !== null ? settledBoxHeight : glassMetrics.visBoxH;
      const toBoxH = hasActive
        ? Math.max(glassMetrics.collapsedBoxH, glassMetrics.labelH + keptTotalH - glassMetrics.topInset - glassMetrics.bottomInset)
        : glassMetrics.collapsedBoxH;
      hasGlassBox = startFolderGlassBoxAnim(
        rawAnimate,
        anims,
        folder,
        fromBoxH,
        toBoxH,
        0,
        false,
        fadeDuration,
        "cubic-bezier(0.25, 1, 0.5, 1)"
      );
    }

    container.__ziaFastFolderAnim = {
      cancel: () => cleanup(false),
      token,
      itemEls: activeEls,
      hasGlassBox,
    };

    for (const item of fadingItems) {
      let collapsedDy = anchorTop - item.top;
      if (Math.abs(collapsedDy) < 12) {
        collapsedDy = -16;
      }
      const settled = settledStates.get(item.el);
      const fromY = settled ? settled.y : 0;
      const fromOp = settled ? settled.opacity : 1;
      item.el.style.pointerEvents = "none";
      touchedEls.push(item.el);
      activeEls.push(item.el);
      anims.push(
        rawAnimate.call(
          item.el,
          [
            { transform: `translateY(${fromY}px)`, opacity: String(fromOp) },
            { transform: `translateY(${collapsedDy}px)`, opacity: "0" },
          ],
          { duration: fadeDuration, easing: "cubic-bezier(0.25, 1, 0.5, 1)", fill: "forwards" }
        )
      );
    }

    let estKeptY = anchorTop;
    for (const k of [...keptHeaders, ...keptItems]) {
      const toY = estKeptY - k.top;
      estKeptY += k.height;
      const settled = settledStates.get(k.el);
      const fromY = settled ? settled.y : 0;
      k.el.style.position = "relative";
      k.el.style.zIndex = "2";
      touchedEls.push(k.el);
      activeEls.push(k.el);
      anims.push(
        rawAnimate.call(
          k.el,
          [
            { transform: `translateY(${fromY}px)`, opacity: "1" },
            { transform: `translateY(${toY}px)`, opacity: "1" },
          ],
          { duration: fadeDuration, easing: "cubic-bezier(0.25, 1, 0.5, 1)", fill: "forwards" }
        )
      );
    }

    await Promise.all(anims.map((a) => a.finished.catch(() => {})));
    if (container.__ziaFastFolderToken !== token || !folder.collapsed) {
      return;
    }

    commitCollapsed();
    for (const a of anims) {
      try {
        a.cancel();
      } catch {}
    }
    anims.length = 0;
    clearTouched();
    activeEls.length = 0;
    if (container.__ziaFastFolderAnim?.token === token) {
      container.__ziaFastFolderAnim.hasGlassBox = false;
    }

    const followers = collectFollowingVisibleSiblings(folder, vpTop, vpBottom, getBounds);
    const settleAnims = [];
    for (const { el } of followers) {
      activeEls.push(el);
      const frames = useBounce
        ? [
            { transform: "translateY(20px)", opacity: "0", offset: 0, easing: "cubic-bezier(0.25, 1, 0.5, 1)" },
            { transform: `translateY(${-FOLDER_CLOSE_BOUNCE_PX}px)`, opacity: "1", offset: 0.65, easing: "cubic-bezier(0.42, 0, 0.58, 1)" },
            { transform: "translateY(0px)", opacity: "1", offset: 1 },
          ]
        : [
            { transform: "translateY(16px)", opacity: "0" },
            { transform: "translateY(0px)", opacity: "1" },
          ];
      const a = rawAnimate.call(el, frames, { duration: settleDuration, easing: useBounce ? "linear" : PINS_PLAIN_EASING });
      anims.push(a);
      settleAnims.push(a);
    }
    await Promise.all(settleAnims.map((a) => a.finished.catch(() => {})));
    if (container.__ziaFastFolderToken === token) {
      cleanup(true);
    }
  }

  function installFastCollapsiblePins(rawAnimate) {
    const zen = window.gZenFolders;
    if (!zen || zen.__ziaFastPinsInstalled) {
      if (!zen) {
        setTimeout(() => installFastCollapsiblePins(rawAnimate), 50);
      }
      return;
    }
    zen.__ziaFastPinsInstalled = true;

    const origCollapse = zen.animateCollapse;
    if (typeof origCollapse === "function") {
      zen.animateCollapse = function (group) {
        if (isCollapsiblePinsGroup(group)) {
          return fastAnimatePinsCollapse(this, group, rawAnimate);
        }
        if (isRegularZenFolder(group)) {
          return fastAnimateFolderCollapse(this, origCollapse, group, rawAnimate);
        }
        return origCollapse.call(this, group);
      };
    }

    const origExpand = zen.animateExpand;
    if (typeof origExpand === "function") {
      zen.animateExpand = function (group) {
        if (isCollapsiblePinsGroup(group)) {
          return fastAnimatePinsExpand(this, group, rawAnimate);
        }
        if (isRegularZenFolder(group)) {
          return fastAnimateFolderExpand(this, origExpand, group, rawAnimate);
        }
        return origExpand.call(this, group);
      };
    }

    const origSelect = zen.animateSelect;
    if (typeof origSelect === "function") {
      zen.animateSelect = function (group) {
        if (isCollapsiblePinsGroup(group) && group.collapsed) {
          return fastAnimatePinsSelect(this, group, rawAnimate);
        }
        return origSelect.call(this, group);
      };
    }

    const origUnload = zen.animateUnload;
    if (typeof origUnload === "function") {
      zen.animateUnload = function (group, tabToUnload, ungroup = false) {
        return fastAnimatePinsUnload(this, origUnload, group, tabToUnload, ungroup, rawAnimate);
      };
    }
  }

  function addFolderBounce() {
    const animate = Element.prototype.animate;
    if (animate.__zia) {
      return;
    }
    installFastCollapsiblePins(animate);
    const patched = function (keyframes, options) {
      const isSpacePins =
        this?.classList?.contains?.("space-fake-collapsible-start") ||
        folderMotion?.group?.localName === "zen-workspace-collapsible-pins";
      if (!glassFoldersOn() && !isSpacePins) {
        return animate.call(this, keyframes, options);
      }
      try {
        keyframes = fadeBackIn(this, keyframes);
        keyframes = settleTuckedPins(this, keyframes);
      } catch (err) {
        noteError("folder bounce: fade back in", err);
      }
      const spring = springFolderAnimation(this, keyframes, options);
      if (!spring) {
        const item = springFolderItem(this, keyframes, options);
        if (!item) {
          return animate.call(this, keyframes, options);
        }
        if (item.bounce) {
          // (a space's pinned section: its line is inside it, so the section's margin moved only
          // the tabs below, the line standing still as they bounced past it. The line's own top
          // margin carries it and the tabs below together)
          const line = item.bounce.container.querySelector(":scope > .pinned-tabs-container-separator");
          if (line && line.getBoundingClientRect().height > 0) {
            const frames = item.bounce.keyframes.map(({ marginBottom, ...frame }) => ({ ...frame, marginTop: marginBottom }));
            animate.call(line, frames, { duration: FOLDER_SPRING_MS });
          } else {
            animate.call(item.bounce.container, item.bounce.keyframes, { duration: FOLDER_SPRING_MS });
          }
        }
        return animate.call(this, item.keyframes, item.options);
      }
      if (spring.closing && !spring.plain) {
        bounceUpAfterClosing(this.parentElement, animate);
      }
      let margin = null;
      try {
        margin = holdPinnedSectionContents(this, spring, animate) || holdFolderContents(this, spring, animate);
      } catch (err) {
        noteError("folder bounce: hold contents", err);
      }
      return animate.call(this, margin || spring.keyframes, spring.options);
    };
    patched.__zia = true;
    Element.prototype.animate = patched;
    window.addEventListener("TabGroupCollapse", noteFolderMotion, true);
    window.addEventListener("TabGroupExpand", noteFolderMotion, true);
  }

  function hideWwwInUrlbar() {
    const original = gURLBar?._zenTrimURL;
    if (typeof original !== "function" || original.__zia) {
      return;
    }
    const wrapped = function (url) {
      const trimmed = original.call(this, url);
      return typeof trimmed === "string" ? plainAddress(trimmed) : trimmed;
    };
    wrapped.__zia = true;
    gURLBar._zenTrimURL = wrapped;
    try {
      gURLBar.setURI();
    } catch (err) {
      noteError("tab animations and folder bounce: hideWwwInUrlbar", err);
    }
  }

  // A collapsed space keeps the names of folders its open tab is in
  // (06-folders-and-sidebar.css), from collapsing until it has finished opening.
  const SPACE_OPEN_MS = 700;

  // A closed folder showing its selected tab keeps the other tabs see-through. When Zen
  // stops showing the tab (unloaded, or a tab chosen elsewhere), they showed piled on one
  // row as it shut: the folder keeps its layout while they fade, then shrinks shut.
  function keepTabsHiddenAfterActiveLeaves() {
    const tabs = gBrowser.tabContainer;
    if (!tabs) {
      return;
    }
    // (which tab it shows, and which folders in it keep their names: Zen
    // may clear its own marks for them as it lets go)
    const unmark = (folder) => {
      for (const el of folder.querySelectorAll("[zia-kept-tab], [zia-keeps-name]")) {
        el.removeAttribute("zia-kept-tab");
        el.removeAttribute("zia-keeps-name");
      }
    };
    const mark = (folder) => {
      unmark(folder);
      for (const tab of folder.querySelectorAll('.tabbrowser-tab:is([selected], [folder-active="true"])')) {
        tab.setAttribute("zia-kept-tab", "true");
        for (let el = tab.parentElement?.closest(FOLDER_SELECTOR); el && el !== folder; el = el.parentElement?.closest(FOLDER_SELECTOR)) {
          el.setAttribute("zia-keeps-name", "true");
        }
      }
    };
    const clear = (folder) => {
      clearTimeout(folder.ziaWasActiveTimer);
      folder.removeAttribute("zia-was-active");
      unmark(folder);
    };
    // Faded out, the folder lets go of them: Zen had already pulled them
    // out of sight, all at once, and the folder's box shrinks to match
    const settle = (folder) => {
      const container = folder.groupContainer;
      const before = container?.getBoundingClientRect().height ?? 0;
      clear(folder);
      if (!container || container.ziaHold || !folder.hasAttribute("collapsed")) {
        return;
      }
      const after = container.getBoundingClientRect().height;
      if (before - after < 0.5) {
        return;
      }
      animateFolderHeight(container, before, after, { duration: 220, easing: "cubic-bezier(0.42, 0, 0.58, 1)" });
    };
    new MutationObserver((records) => {
      if (!glassFoldersOn()) {
        return;
      }
      for (const { target, oldValue } of records) {
        if (!isFolder(target)) {
          continue;
        }
        if (target.hasAttribute("has-active")) {
          if (target.hasAttribute("collapsed")) {
            clear(target);
            mark(target);
          }
          continue;
        }
        if (oldValue === null || !target.hasAttribute("collapsed")) {
          // (opening, the names stay while it does: gone at once, the tab
          // under one jumped up and back down)
          if (!target.hasAttribute("zia-revealing")) {
            unmark(target);
          }
          continue;
        }
        target.setAttribute("zia-was-active", "true");
        clearTimeout(target.ziaWasActiveTimer);
        target.ziaWasActiveTimer = setTimeout(() => settle(target), 170);
      }
    }).observe(tabs, { subtree: true, attributes: true, attributeFilter: ["has-active"], attributeOldValue: true });
    window.addEventListener(
      "TabGroupExpand",
      (event) => {
        if (!glassFoldersOn()) {
          return;
        }
        const folder = event.target;
        if (folder?.hasAttribute?.("zia-was-active")) {
          clear(folder);
        }
        // Opening a folder that showed just its open tab, it's marked for a
        // moment, so the inner folder names it kept stay while it opens
        if (isFolder(folder) && folder.hasAttribute("has-active")) {
          folder.setAttribute("zia-revealing", "true");
          clearTimeout(folder.ziaRevealTimer);
          folder.ziaRevealTimer = setTimeout(() => {
            folder.removeAttribute("zia-revealing");
            if (!folder.hasAttribute("has-active")) {
              unmark(folder);
            }
          }, 500);
        }
      },
      true
    );
  }

  // Clicking the name of a folder kept inside a closed folder (it holds the tab the
  // closed one shows) opens it where it is: its tabs show under its name, and the rest
  // of the closed folder stays hidden (zia-open-in-closed, 06-folders-and-sidebar.css).
  // The folders round it had opened too, bringing back every other folder in them.
  // Clicked again, it closes back to the tab it shows.
  const OPEN_IN_CLOSED = "zia-open-in-closed";
  // (while one shuts: its tabs still let show, for the shrink)
  const CLOSING_IN_CLOSED = "zia-closing-in-closed";
  const IN_CLOSED_MS = 200;

  function openKeptFolderNames() {
    const inShowingClosedFolder = (folder) => {
      for (let el = folder.parentElement?.closest(FOLDER_SELECTOR); el; el = el.parentElement?.closest(FOLDER_SELECTOR)) {
        if (el.hasAttribute("collapsed") && el.hasAttribute("has-active")) {
          return true;
        }
      }
      return false;
    };
    const unmarkWithin = (folder) => {
      for (const el of folder.querySelectorAll(`[${OPEN_IN_CLOSED}]`)) {
        el.removeAttribute(OPEN_IN_CLOSED);
      }
    };

    // Its tabs come and go as it opens and shuts (all but the one it keeps showing).
    // Zen's grow and shrink go nowhere for them, as it's the closed folder's rules
    // that hide them, not Zen: shutting, they dropped to nothing at once and faded on
    // top of the tab shown; opening again, they were there at once. So Zia moves them,
    // each tab's height and fade together, measured now and started before the next
    // paint, over whatever Zen starts.
    const passing = (folder) =>
      [...(folder.groupContainer?.children || [])].filter(
        (item) =>
          (item.matches(".tabbrowser-tab:not([zen-empty-tab])") || item.matches("tab-group[split-view-group]")) &&
          !item.matches('[selected], [visuallyselected], [folder-active="true"], [zia-kept-tab]') &&
          !item.querySelector?.('.tabbrowser-tab:is([selected], [folder-active="true"])')
      );
    const swing = (folder, opening) => {
      const items = passing(folder).map((item) => {
        const style = item.style;
        const saved = [style.height, style.minHeight];
        style.height = "";
        style.minHeight = "";
        const height = item.getBoundingClientRect().height;
        [style.height, style.minHeight] = saved;
        return { item, height };
      });
      const moving = [];
      requestAnimationFrame(() => {
        for (const { item, height } of items) {
          if (!height) {
            continue;
          }
          // (opening, from under whatever hid them shut, below)
          if (opening) {
            for (const prop of ["height", "min-height", "opacity"]) {
              item.style.removeProperty(prop);
            }
          }
          const open = { height: `${height}px`, minHeight: `${height}px`, opacity: 1 };
          const shut = { height: "0px", minHeight: "0px", opacity: 0 };
          moving.push(item.animate(opening ? [shut, open] : [open, shut], { duration: IN_CLOSED_MS, easing: "ease-in-out", fill: opening ? "none" : "forwards" }));
        }
      });
      return moving;
    };

    window.addEventListener(
      "click",
      (event) => {
        if (!glassFoldersOn() || event.button !== 0) {
          return;
        }
        const label = event.target?.closest?.(".tab-group-label-container");
        const folder = label?.parentElement;
        if (!isFolder(folder) || folder.hasAttribute(OPEN_IN_CLOSED) || !folder.querySelector('.tabbrowser-tab:is([selected], [folder-active="true"])')) {
          return;
        }
        if (event.target.closest(".tab-group-label-container toolbarbutton, .tab-close-button, .tab-reset-button, [anonid], button")) {
          return;
        }
        if (!inShowingClosedFolder(folder)) {
          return;
        }
        const box = folder.groupContainer;
        const before = box?.getBoundingClientRect().height ?? 0;
        folder.setAttribute(OPEN_IN_CLOSED, "true");
        // (open already, hidden with the rest as the folder round it closed: shown as
        // it is, rather than Zen closing it, growing to its height)
        if (!folder.hasAttribute("collapsed")) {
          event.stopPropagation();
          event.preventDefault();
          const hidden = (folder.allItems || []).filter((item) => item.style.height === "0px" || item.style.opacity === "0");
          if (hidden.length) {
            window.gZenFolders?.styleCleanup?.(hidden);
          }
          const after = box?.getBoundingClientRect().height ?? 0;
          if (Math.abs(after - before) > 0.5) {
            animateFolderHeight(box, before, after, { duration: 220, easing: "cubic-bezier(0.42, 0, 0.58, 1)" });
          }
        }
      },
      true
    );

    // Closed again, or a folder round it opened or closed, or the closed folder no
    // longer showing a tab, it's back to how Zen has it
    window.addEventListener(
      "TabGroupCollapse",
      (event) => {
        if (!glassFoldersOn()) {
          return;
        }
        const folder = event.target;
        if (!isFolder(folder)) {
          return;
        }
        unmarkWithin(folder);
        if (!folder.hasAttribute(OPEN_IN_CLOSED)) {
          return;
        }
        // (the closed folder's rules take them once they've shrunk away)
        folder.setAttribute(CLOSING_IN_CLOSED, "true");
        const moving = swing(folder, false);
        clearTimeout(folder.ziaClosingTimer);
        folder.ziaClosingTimer = setTimeout(() => {
          folder.removeAttribute(CLOSING_IN_CLOSED);
          if (folder.hasAttribute("collapsed")) {
            folder.removeAttribute(OPEN_IN_CLOSED);
          }
          // shut as Zen leaves the tabs it hides, held so in their own style: left to
          // the closed folder's rules alone, they sprang back to full height for a
          // moment as the folder round it next opened, the tab shown dropping down
          for (const animation of moving) {
            try {
              animation.commitStyles();
            } catch (err) {}
            animation.cancel();
          }
        }, IN_CLOSED_MS + 40);
      },
      true
    );
    window.addEventListener(
      "TabGroupExpand",
      (event) => {
        if (!glassFoldersOn()) {
          return;
        }
        const folder = event.target;
        if (!isFolder(folder)) {
          return;
        }
        unmarkWithin(folder);
        if (folder.hasAttribute(OPEN_IN_CLOSED)) {
          clearTimeout(folder.ziaClosingTimer);
          folder.removeAttribute(CLOSING_IN_CLOSED);
          swing(folder, true);
        }
      },
      true
    );
    const tabs = gBrowser.tabContainer;
    if (tabs) {
      new MutationObserver((records) => {
        for (const { target } of records) {
          if (isFolder(target) && !target.hasAttribute("has-active")) {
            unmarkWithin(target);
          }
        }
      }).observe(tabs, { subtree: true, attributes: true, attributeFilter: ["has-active"] });
    }
  }

  // Pinned tabs tucked away keep showing the open tab among them, as a closed folder
  // does. Once a tab outside is chosen they all shut at the name's speed, and folders
  // that were showing the tab are closed properly once out of sight.
  function tuckAwayUnopenedPins() {
    gBrowser.tabContainer.addEventListener("TabSelect", async (event) => {
      if (!glassFoldersOn()) {
        return;
      }
      const tab = event.target;
      if (!tab || (tab.pinned && !tab.hasAttribute("zen-essential"))) {
        return;
      }
      const pins = window.gZenWorkspaces?.activeWorkspaceElement?.collapsiblePins;
      const zen = window.gZenFolders;
      if (!zen || !pins?.collapsed || !pins.hasAttribute("has-active") || pins.contains(tab)) {
        return;
      }
      try {
        // As its "-" does (the tab left open): the tab shown goes, its folder
        // and the pinned tabs shutting round it together
        const shown = [...(pins.groupContainer?.querySelectorAll?.(".tabbrowser-tab[folder-active]") || [])];
        if (shown.length && zen.animateUnload) {
          await Promise.all(
            shown.map((one) => {
              const folder = one.group?.hasAttribute("split-view-group") ? one.group.group : one.group;
              return zen.animateUnload(folder || pins, one);
            })
          );
          return;
        }
        const folders = pins.childActiveGroups || [];
        pins.removeAttribute("has-active");
        pins.activeTabs = [];
        await zen.animateCollapse(pins);
        if (!pins.collapsed || pins.hasAttribute("has-active")) {
          return;
        }
        for (const folder of folders) {
          if (!folder.isConnected || !folder.hasAttribute("has-active")) {
            continue;
          }
          folder.removeAttribute("has-active");
          folder.activeTabs = [];
          for (const shown of folder.querySelectorAll("[folder-active]")) {
            shown.removeAttribute("folder-active");
            (shown.group?.hasAttribute("split-view-group") ? shown.group : shown).style.removeProperty("--zen-folder-indent");
          }
          zen.styleCleanup(folder.allItemsRecursive || folder.allItems || []);
          if (folder.collapsed) {
            folder.groupContainer?.setAttribute("hidden", "true");
            if (folder.groupStartElement) {
              folder.groupStartElement.style.marginTop = "-4px";
            }
          }
        }
      } catch (err) {
        noteError("tuck away pins", err);
      }
    });
  }

  // Pinned tabs tucked away with none shown any more: Zen measured the push while the
  // folders were still squashed, so pushed too little and the separator went with
  // them. Once Zen is done they're pushed their whole height, the separator staying.
  function keepSeparatorWhenPinsTuck() {
    const fix = (pins) => {
      if (!glassFoldersOn() || !pins?.isConnected || !pins.collapsed || pins.hasAttribute("has-active")) {
        return;
      }
      const start = pins.groupStartElement;
      const box = pins.groupContainer;
      const sep = box?.separatorElement || box?.querySelector?.(".pinned-tabs-container-separator");
      const ws = box?.closest?.("zen-workspace");
      if (!start || !box || box.hasAttribute("hidden") || ws?.hasAttribute("zia-pins-animating")) {
        return;
      }
      if (start.getAnimations().some((a) => a.playState === "running")) {
        requestAnimationFrame(() => fix(pins));
        return;
      }
      const items = pins.allItems || [];
      window.gZenFolders?.styleCleanup?.(items.filter((item) => item.style.height === "0px" || item.style.opacity === "0"));
      start.style.marginTop = "0px";
      const full = box.getBoundingClientRect().height - (sep ? sep.getBoundingClientRect().height : 0);
      start.style.marginTop = `${-(full + 4)}px`;
    };
    // (the moment the list shrinks, before it's drawn: put right later, the separator
    // went and came back)
    const watched = new WeakSet();
    const watch = () => {
      const pins = window.gZenWorkspaces?.activeWorkspaceElement?.collapsiblePins;
      const box = pins?.groupContainer;
      if (!box || watched.has(box)) {
        return;
      }
      watched.add(box);
      new ResizeObserver(() => {
        const sep = box.separatorElement || box.querySelector(".pinned-tabs-container-separator");
        if (sep && sep.getBoundingClientRect().bottom <= box.getBoundingClientRect().top + 1) {
          fix(pins);
        }
      }).observe(box);
    };
    watch();
    window.addEventListener("ZenWorkspacesUIUpdate", watch);
    gBrowser.tabContainer.addEventListener("TabSelect", watch);
    new MutationObserver((records) => {
      for (const record of records) {
        const pins = record.target;
        if (pins === window.gZenWorkspaces?.activeWorkspaceElement?.collapsiblePins && record.oldValue !== null && !pins.hasAttribute("has-active")) {
          requestAnimationFrame(() => fix(pins));
        }
      }
    }).observe(document.documentElement, {
      subtree: true,
      attributes: true,
      attributeOldValue: true,
      attributeFilter: ["has-active"],
    });
  }

  // A folder opening round an open inner folder: Zen reveals only its own rows, so
  // the inner folder's tabs stayed hidden until tidied, then snapped in.
  function revealOpenSubfolders() {
    window.addEventListener(
      "TabGroupExpand",
      (event) => {
        if (!glassFoldersOn()) {
          return;
        }
        const folder = event.target;
        if (folder?.localName !== "zen-folder") {
          return;
        }
        for (const inner of folder.querySelectorAll("zen-folder:not([collapsed]):not([has-active])")) {
          const hidden = (inner.allItems || []).filter((item) => item.style.height === "0px" || item.style.opacity === "0");
          if (hidden.length) {
            window.gZenFolders?.styleCleanup?.(hidden);
          }
        }
      },
      true
    );
  }

  function keepFolderNamesInCollapsedSpaces() {
    const timers = new WeakMap();
    const update = (space) => {
      clearTimeout(timers.get(space));
      if (!glassFoldersOn()) {
        space.removeAttribute("zia-keep-folder-names");
        return;
      }
      if (space.hasAttribute("collapsedpinnedtabs")) {
        if (space.collapsiblePins?.hasAttribute("has-active") || space.hasAttribute("zia-pins-has-active")) {
          space.setAttribute("zia-keep-folder-names", "true");
        }
        return;
      }
      if (space.hasAttribute("zia-keep-folder-names")) {
        timers.set(space, setTimeout(() => {
          if (!space.hasAttribute("collapsedpinnedtabs")) {
            space.removeAttribute("zia-keep-folder-names");
          }
        }, SPACE_OPEN_MS));
      }
    };
    const syncAll = () => {
      for (const space of document.querySelectorAll("zen-workspace")) {
        update(space);
      }
    };
    new MutationObserver((records) => {
      if (!glassFoldersOn()) {
        return;
      }
      for (const record of records) {
        if (record.target.localName === "zen-workspace") {
          update(record.target);
        }
      }
    }).observe(document.documentElement, {
      subtree: true,
      attributes: true,
      attributeFilter: ["collapsedpinnedtabs"],
    });
    watchPrefs(GLASS_FOLDERS_PREF, syncAll);
    syncAll();
  }
