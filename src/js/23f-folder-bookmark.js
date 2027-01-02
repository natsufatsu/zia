  // ---------- Folder <-> Bookmarks Bar round-trip (subfolders, order, metadata intact)
  // Zen's folder menu has no built-in way to move a folder with nested subfolders to the
  // Bookmarks Bar and back.
  //   - "Bookmark Folder" copies the folder tree (with all nested subfolders & unloaded
  //     pinned tabs) into Firefox's default bookmark location.
  //   - "Move to Bookmarks" inserts the full nested tree into the Bookmarks Bar, verifies
  //     every folder and bookmark in Places before removing the sidebar folder, and saves
  //     Zia folder styling (color/icon) keyed by bookmark GUID.
  //   - "Move to Sidebar" (in #placesContext on any non-root bookmark folder) reconstructs
  //     the exact nested zen-folder hierarchy as unloaded/lazy pinned tabs in the active
  //     workspace, verifies every folder and tab URL in order, and only then removes the
  //     bookmark folder.

  const BOOKMARKED_FOLDER_META_PREF = "zia.bookmarked-folder-meta";
  const BOOKMARKED_FOLDER_META_LIMIT = 300;
  const movingSidebarFolders = new WeakSet();
  const movingBookmarkGuids = new Set();

  function readBookmarkedFolderMeta() {
    try {
      const parsed = JSON.parse(Services.prefs.getStringPref(BOOKMARKED_FOLDER_META_PREF, "{}"));
      return parsed && typeof parsed === "object" ? parsed : {};
    } catch (err) {
      return {};
    }
  }

  function writeBookmarkedFolderMeta(map) {
    try {
      const entries = Object.entries(map);
      if (entries.length > BOOKMARKED_FOLDER_META_LIMIT) {
        entries.sort((a, b) => (b[1]?.savedAt || 0) - (a[1]?.savedAt || 0));
        map = Object.fromEntries(entries.slice(0, BOOKMARKED_FOLDER_META_LIMIT));
      }
      Services.prefs.setStringPref(BOOKMARKED_FOLDER_META_PREF, JSON.stringify(map));
    } catch (err) {
      noteError("folder bookmark: save meta", err);
    }
  }

  function normalizeBookmarkUrl(rawUrl) {
    if (typeof rawUrl !== "string") {
      return null;
    }
    const trimmed = rawUrl.trim();
    if (!trimmed || trimmed === "about:blank") {
      return null;
    }
    try {
      return Services.io.newURI(trimmed).spec;
    } catch (err) {
      return null;
    }
  }

  function extractTabBookmarkInfo(tab) {
    if (!tab || tab.hasAttribute("zen-empty-tab") || tab.hasAttribute("zen-glance-tab")) {
      return { skip: true };
    }

    let rawUrl = "";
    let lazyTitle = "";
    const isLazyOrPending =
      tab.hasAttribute("pending") ||
      (tab.linkedBrowser && !tab.linkedBrowser.isConnected);

    if (isLazyOrPending && typeof SessionStore?.getLazyTabValue === "function") {
      try {
        rawUrl = SessionStore.getLazyTabValue(tab, "url") || "";
        lazyTitle = SessionStore.getLazyTabValue(tab, "title") || "";
      } catch (err) {
        // Fall through to other sources
      }
    }

    if (!rawUrl || rawUrl === "about:blank") {
      const currentSpec = tab.linkedBrowser?.currentURI?.spec || "";
      if (currentSpec && currentSpec !== "about:blank") {
        rawUrl = currentSpec;
      }
    }

    if ((!rawUrl || rawUrl === "about:blank") && typeof SessionStore?.getLazyTabValue === "function") {
      try {
        const val = SessionStore.getLazyTabValue(tab, "url") || "";
        if (val && val !== "about:blank") {
          rawUrl = val;
        }
        if (!lazyTitle) {
          lazyTitle = SessionStore.getLazyTabValue(tab, "title") || "";
        }
      } catch (err) {
        // Fall through
      }
    }

    if (!rawUrl || rawUrl === "about:blank") {
      const pinnedUrl = tab._zenPinnedInitialState?.entry?.url || "";
      if (pinnedUrl && pinnedUrl !== "about:blank") {
        rawUrl = pinnedUrl;
      }
    }

    if ((!rawUrl || rawUrl === "about:blank") && typeof SessionStore?.getTabState === "function") {
      try {
        const state = JSON.parse(SessionStore.getTabState(tab));
        const entries = state?.entries;
        if (Array.isArray(entries) && entries.length) {
          const idx = Math.max(0, Math.min(entries.length - 1, (state.index || entries.length) - 1));
          const entryUrl = entries[idx]?.url || "";
          if (entryUrl && entryUrl !== "about:blank") {
            rawUrl = entryUrl;
          }
          if (!lazyTitle && entries[idx]?.title) {
            lazyTitle = entries[idx].title;
          }
        }
      } catch (err) {
        // Fall through
      }
    }

    const trimmed = typeof rawUrl === "string" ? rawUrl.trim() : "";
    if (!trimmed || trimmed === "about:blank") {
      return { skip: true };
    }

    const url = normalizeBookmarkUrl(trimmed);
    if (!url) {
      return {
        skip: false,
        unbookmarkable: true,
        rawUrl: trimmed,
        title: tab.label || lazyTitle || trimmed,
      };
    }

    const tabLabel = (tab.label || "").trim();
    const title = (
      (tabLabel && tabLabel !== "New Tab" ? tabLabel : "") ||
      lazyTitle ||
      tab._zenPinnedInitialState?.entry?.title ||
      tabLabel ||
      url
    ).slice(0, 4096);

    return { skip: false, unbookmarkable: false, url, title };
  }

  function collectFolderTree(folder, { collectMeta = false } = {}) {
    const stats = { folders: 0, bookmarks: 0, unbookmarkable: [] };
    const folderColorMap = collectMeta && glassFoldersOn() ? readFolderColors() : null;

    function walk(node) {
      stats.folders += 1;
      const children = [];
      const childMeta = collectMeta ? [] : null;

      const pushTab = (tab) => {
        const info = extractTabBookmarkInfo(tab);
        if (info.skip) {
          return;
        }
        if (info.unbookmarkable) {
          stats.unbookmarkable.push(info);
          return;
        }
        stats.bookmarks += 1;
        children.push({
          type: PlacesUtils.bookmarks.TYPE_BOOKMARK,
          url: info.url,
          title: info.title,
        });
      };

      for (const item of node.allItems) {
        if (item.isZenFolder) {
          const sub = walk(item);
          children.push(sub.tree);
          if (collectMeta) {
            childMeta.push(sub.meta);
          }
        } else if (gBrowser.isTab(item)) {
          pushTab(item);
        } else if (gBrowser.isTabGroup(item)) {
          // Split views or plain tab groups nested in a folder: keep all member tabs in order
          for (const tab of item.tabs || []) {
            pushTab(tab);
          }
        }
      }

      const tree = {
        type: PlacesUtils.bookmarks.TYPE_FOLDER,
        title: (node.label || "Folder").slice(0, 4096),
        children,
      };
      const meta = collectMeta
        ? {
            color: folderColorMap?.[node.id] || node.getAttribute("zia-folder-color") || null,
            icon: node.iconURL || null,
            iconOnFolder: node.hasAttribute("zia-icon-on-folder") || false,
            subfolders: childMeta,
          }
        : null;
      return { tree, meta };
    }

    const result = walk(folder);
    return { tree: result.tree, meta: result.meta, stats };
  }

  function bookmarkTreeOf(folder) {
    return collectFolderTree(folder).tree;
  }

  function verifyPersistedBookmarkTree(expectedNode, actualNode) {
    if (!actualNode) {
      return { ok: false, reason: "missing node in Places tree" };
    }
    if (expectedNode.type === PlacesUtils.bookmarks.TYPE_FOLDER) {
      if (actualNode.typeCode !== PlacesUtils.bookmarks.TYPE_FOLDER) {
        return { ok: false, reason: `expected folder "${expectedNode.title}", got typeCode=${actualNode.typeCode}` };
      }
      if ((actualNode.title || "") !== (expectedNode.title || "")) {
        return { ok: false, reason: `folder title mismatch: "${actualNode.title}" !== "${expectedNode.title}"` };
      }
      const expectedChildren = expectedNode.children || [];
      const actualChildren = (actualNode.children || []).filter(
        (child) => child.typeCode !== PlacesUtils.bookmarks.TYPE_SEPARATOR
      );
      if (expectedChildren.length !== actualChildren.length) {
        return {
          ok: false,
          reason: `child count mismatch in "${expectedNode.title}": expected ${expectedChildren.length}, got ${actualChildren.length}`,
        };
      }
      for (let i = 0; i < expectedChildren.length; i++) {
        const sub = verifyPersistedBookmarkTree(expectedChildren[i], actualChildren[i]);
        if (!sub.ok) {
          return sub;
        }
      }
      return { ok: true };
    }

    if (actualNode.typeCode !== PlacesUtils.bookmarks.TYPE_BOOKMARK) {
      return { ok: false, reason: `expected bookmark "${expectedNode.url}", got typeCode=${actualNode.typeCode}` };
    }
    const expectedSpec = normalizeBookmarkUrl(expectedNode.url);
    const actualSpec = normalizeBookmarkUrl(actualNode.uri);
    if (!expectedSpec || expectedSpec !== actualSpec) {
      return { ok: false, reason: `bookmark URL mismatch: "${actualNode.uri}" !== "${expectedNode.url}"` };
    }
    return { ok: true };
  }

  function saveFolderMetaForPersistedTree(metaNode, persistedNode, metaMap, now) {
    if (!metaNode || !persistedNode?.guid) {
      return;
    }
    if (metaNode.color || metaNode.icon || metaNode.iconOnFolder) {
      metaMap[persistedNode.guid] = {
        color: metaNode.color || null,
        icon: metaNode.icon || null,
        iconOnFolder: !!metaNode.iconOnFolder,
        savedAt: now,
      };
    }
    const persistedSubfolders = (persistedNode.children || []).filter(
      (child) => child.typeCode === PlacesUtils.bookmarks.TYPE_FOLDER
    );
    const metaSubfolders = metaNode.subfolders || [];
    const len = Math.min(metaSubfolders.length, persistedSubfolders.length);
    for (let i = 0; i < len; i++) {
      saveFolderMetaForPersistedTree(metaSubfolders[i], persistedSubfolders[i], metaMap, now);
    }
  }

  function collectBookmarkFolderGuids(node, out = []) {
    if (!node) {
      return out;
    }
    if (node.typeCode === PlacesUtils.bookmarks.TYPE_FOLDER && node.guid) {
      out.push(node.guid);
      for (const child of node.children || []) {
        collectBookmarkFolderGuids(child, out);
      }
    }
    return out;
  }

  function showBookmarkConfirmation(preferredAnchor) {
    try {
      const toolbar = document.getElementById("PersonalToolbar");
      const toolbarVisible = toolbar && !toolbar.collapsed && toolbar.getBoundingClientRect().height > 0;
      const anchor =
        (preferredAnchor?.isConnected && preferredAnchor.getBoundingClientRect().width > 0 ? preferredAnchor : null) ||
        (toolbarVisible ? toolbar : null) ||
        document.getElementById("navigator-toolbox") ||
        gBrowser.tabContainer;
      if (anchor && typeof ConfirmationHint?.show === "function") {
        ConfirmationHint.show(anchor, "confirmation-hint-page-bookmarked");
      }
    } catch (err) {
      noteError("folder bookmark: confirmation hint", err);
    }
  }

  async function bookmarkFolder(folder) {
    const parentGuid = (await PlacesUIUtils.defaultParentGuid) || PlacesUtils.bookmarks.toolbarGuid;
    const { tree } = collectFolderTree(folder);
    await PlacesUtils.bookmarks.insertTree({ guid: parentGuid, children: [tree] });
    showBookmarkConfirmation(folder.labelElement || folder);
  }

  async function removeSidebarFolderTree(folder) {
    if (!folder?.isConnected) {
      return;
    }
    // Remove nested subfolders bottom-up first so no orphaned subfolder nodes remain if
    // gBrowser.removeTabGroup only strips direct tabs, then delete the root folder itself.
    const nested = Array.from(folder.querySelectorAll("zen-folder")).reverse();
    for (const sub of nested) {
      if (sub.isConnected) {
        await sub.delete();
      }
    }
    if (folder.isConnected) {
      await folder.delete();
    }
    gBrowser.tabContainer._invalidateCachedTabs?.();
  }

  async function moveFolderToBookmarks(folder) {
    if (!folder?.isZenFolder || !folder.isConnected || folder.isLiveFolder) {
      return { ok: false, reason: "invalid folder" };
    }
    if (movingSidebarFolders.has(folder)) {
      return { ok: false, reason: "already moving" };
    }
    movingSidebarFolders.add(folder);
    let insertedRootGuid = null;
    try {
      const { tree, meta, stats } = collectFolderTree(folder, { collectMeta: true });
      if (stats.unbookmarkable.length > 0) {
        const msg = `Skipped moving "${folder.label}" to bookmarks: ${stats.unbookmarkable.length} tab(s) have unbookmarkable URLs.`;
        console.warn("[Zia]", msg, stats.unbookmarkable);
        return { ok: false, reason: msg };
      }

      const inserted = await PlacesUtils.bookmarks.insertTree({
        guid: PlacesUtils.bookmarks.toolbarGuid,
        children: [tree],
      });
      insertedRootGuid = inserted?.[0]?.guid || null;
      if (!insertedRootGuid) {
        throw new Error("PlacesUtils.bookmarks.insertTree did not return a root folder GUID");
      }

      const persisted = await PlacesUtils.promiseBookmarksTree(insertedRootGuid);
      const check = verifyPersistedBookmarkTree(tree, persisted);
      if (!check.ok) {
        throw new Error(`Bookmark verification failed (${check.reason})`);
      }

      // Persist Zia folder styling (color/icon) keyed by the new bookmark folder GUIDs
      const metaMap = readBookmarkedFolderMeta();
      saveFolderMetaForPersistedTree(meta, persisted, metaMap, Date.now());
      writeBookmarkedFolderMeta(metaMap);

      await removeSidebarFolderTree(folder);
      showBookmarkConfirmation(null);
      return {
        ok: true,
        guid: insertedRootGuid,
        folders: stats.folders,
        bookmarks: stats.bookmarks,
      };
    } catch (err) {
      console.error("[Zia] Move folder to bookmarks failed; sidebar folder kept intact:", err);
      if (insertedRootGuid) {
        await PlacesUtils.bookmarks.remove(insertedRootGuid).catch(() => {});
      }
      return { ok: false, reason: String(err) };
    } finally {
      movingSidebarFolders.delete(folder);
    }
  }

  function createLazySidebarTab(url, title, workspaceId, userContextId) {
    const scheme = (() => {
      try {
        return Services.io.newURI(url).scheme.toLowerCase();
      } catch (err) {
        return "";
      }
    })();
    const triggeringPrincipal =
      scheme === "http" || scheme === "https"
        ? Services.scriptSecurityManager.createNullPrincipal({ userContextId })
        : Services.scriptSecurityManager.getSystemPrincipal();

    const tab = gBrowser.addTab(url, {
      triggeringPrincipal,
      userContextId,
      createLazyBrowser: true,
      inBackground: true,
      skipAnimation: true,
      skipBackgroundNotify: true,
      noInitialLabel: true,
      lazyTabTitle: title || url,
      skipRoute: true,
    });
    if (workspaceId) {
      tab.setAttribute("zen-workspace-id", workspaceId);
    }
    return tab;
  }

  async function hydrateTabFaviconsFromPlaces(faviconJobs) {
    if (!faviconJobs.length || typeof PlacesUtils?.favicons?.getFaviconForPage !== "function") {
      return;
    }
    for (const { tab, url } of faviconJobs) {
      if (!tab?.isConnected) {
        continue;
      }
      try {
        const uri = Services.io.newURI(url);
        const favicon = await PlacesUtils.favicons.getFaviconForPage(uri, 32);
        const iconUrl = favicon?.dataURI?.spec || "";
        if (iconUrl && tab.isConnected) {
          gBrowser.setIcon(tab, iconUrl);
        }
      } catch (err) {
        // Best-effort cached icon lookup only
      }
    }
  }

  function expectedTreeFromBookmarkNode(bmNode) {
    const children = [];
    for (const child of bmNode.children || []) {
      if (child.typeCode === PlacesUtils.bookmarks.TYPE_FOLDER) {
        children.push(expectedTreeFromBookmarkNode(child));
      } else if (child.typeCode === PlacesUtils.bookmarks.TYPE_BOOKMARK) {
        const url = normalizeBookmarkUrl(child.uri);
        if (!url) {
          throw new Error(`Invalid bookmark URL "${child.uri}" in "${bmNode.title || "Folder"}"`);
        }
        children.push({
          type: PlacesUtils.bookmarks.TYPE_BOOKMARK,
          url,
          title: (child.title || url).slice(0, 4096),
        });
      }
      // TYPE_SEPARATOR is skipped cleanly
    }
    return {
      type: PlacesUtils.bookmarks.TYPE_FOLDER,
      title: (bmNode.title || "Folder").slice(0, 4096),
      children,
    };
  }

  function verifyImportedSidebarTree(expectedNode, actualTreeNode) {
    if (!actualTreeNode) {
      return { ok: false, reason: "missing sidebar node" };
    }
    if (expectedNode.type === PlacesUtils.bookmarks.TYPE_FOLDER) {
      if (actualTreeNode.type !== PlacesUtils.bookmarks.TYPE_FOLDER) {
        return { ok: false, reason: `expected folder "${expectedNode.title}"` };
      }
      if ((actualTreeNode.title || "") !== (expectedNode.title || "")) {
        return { ok: false, reason: `sidebar folder title mismatch: "${actualTreeNode.title}" !== "${expectedNode.title}"` };
      }
      const expectedChildren = expectedNode.children || [];
      const actualChildren = actualTreeNode.children || [];
      if (expectedChildren.length !== actualChildren.length) {
        return {
          ok: false,
          reason: `sidebar child count mismatch in "${expectedNode.title}": expected ${expectedChildren.length}, got ${actualChildren.length}`,
        };
      }
      for (let i = 0; i < expectedChildren.length; i++) {
        const sub = verifyImportedSidebarTree(expectedChildren[i], actualChildren[i]);
        if (!sub.ok) {
          return sub;
        }
      }
      return { ok: true };
    }

    if (actualTreeNode.type !== PlacesUtils.bookmarks.TYPE_BOOKMARK) {
      return { ok: false, reason: `expected tab "${expectedNode.url}"` };
    }
    const expectedSpec = normalizeBookmarkUrl(expectedNode.url);
    const actualSpec = normalizeBookmarkUrl(actualTreeNode.url);
    if (!expectedSpec || expectedSpec !== actualSpec) {
      return { ok: false, reason: `sidebar tab URL mismatch: "${actualTreeNode.url}" !== "${expectedNode.url}"` };
    }
    return { ok: true };
  }

  function importBookmarkFolderIntoSidebar(
    bmNode,
    workspaceId,
    userContextId,
    parentFolder,
    metaMap,
    createdFolders,
    faviconJobs
  ) {
    const folder = gZenFolders.createFolder([], {
      label: (bmNode.title || "Folder").slice(0, 4096),
      collapsed: true,
      workspaceId,
      insertAfter: parentFolder ? parentFolder.groupContainer.lastElementChild : null,
    });
    createdFolders.push({ folder, guid: bmNode.guid });

    const saved = bmNode.guid ? metaMap[bmNode.guid] : null;
    if (saved?.icon) {
      try {
        gZenFolders.setFolderUserIcon?.(folder, saved.icon);
      } catch (err) {
        noteError("folder bookmark: restore icon", err);
      }
    }
    if (saved?.color && glassFoldersOn()) {
      setFolderColor(folder, saved.color);
    }
    if (saved?.iconOnFolder && glassFoldersOn()) {
      setIconOnFolder(folder, true);
    }

    folder.creating = true;
    try {
      for (const child of bmNode.children || []) {
        if (child.typeCode === PlacesUtils.bookmarks.TYPE_FOLDER) {
          importBookmarkFolderIntoSidebar(
            child,
            workspaceId,
            userContextId,
            folder,
            metaMap,
            createdFolders,
            faviconJobs
          );
        } else if (child.typeCode === PlacesUtils.bookmarks.TYPE_BOOKMARK) {
          const url = normalizeBookmarkUrl(child.uri);
          if (!url) {
            throw new Error(`Invalid bookmark URL "${child.uri}"`);
          }
          const title = (child.title || url).slice(0, 4096);
          const tab = createLazySidebarTab(url, title, workspaceId, userContextId);
          gBrowser.pinTab(tab);
          folder.addTabs([tab]);
          // Preserve exact mixed child order (e.g., [Tab A, Subfolder, Tab B])
          if (tab.parentElement === folder.groupContainer && tab !== folder.groupContainer.lastElementChild) {
            folder.groupContainer.appendChild(tab);
          }
          faviconJobs.push({ tab, url });
        }
      }
    } finally {
      folder.creating = false;
    }

    return folder;
  }

  async function moveBookmarkFolderToSidebar(folderGuid) {
    if (!folderGuid || gZenWorkspaces?.privateWindowOrDisabled || !window.gZenFolders?.createFolder) {
      return { ok: false, reason: "unavailable" };
    }
    if (
      folderGuid === PlacesUtils.bookmarks.rootGuid ||
      folderGuid === PlacesUtils.bookmarks.tagsGuid ||
      PlacesUtils.bookmarks.userContentRoots.includes(folderGuid)
    ) {
      return { ok: false, reason: "cannot move root bookmark folder" };
    }
    if (movingBookmarkGuids.has(folderGuid)) {
      return { ok: false, reason: "already moving" };
    }
    movingBookmarkGuids.add(folderGuid);

    let rootFolder = null;
    try {
      const bmTree = await PlacesUtils.promiseBookmarksTree(folderGuid);
      if (!bmTree || bmTree.typeCode !== PlacesUtils.bookmarks.TYPE_FOLDER) {
        return { ok: false, reason: "not a bookmark folder" };
      }

      const expectedTree = expectedTreeFromBookmarkNode(bmTree);
      const workspaceId = gZenWorkspaces.activeWorkspace;
      const userContextId = gZenWorkspaces.getActiveWorkspaceFromCache?.()?.containerTabId || 0;
      const metaMap = readBookmarkedFolderMeta();
      const createdFolders = [];
      const faviconJobs = [];

      window.ziaReopeningUntil = Date.now() + 5000;
      rootFolder = importBookmarkFolderIntoSidebar(
        bmTree,
        workspaceId,
        userContextId,
        null,
        metaMap,
        createdFolders,
        faviconJobs
      );

      for (const { folder } of createdFolders) {
        folder.collapsed = true;
        gZenFolders.updateFolderIcon?.(folder, "auto");
      }
      gBrowser.tabContainer._invalidateCachedTabs?.();

      // Verify the created sidebar folder tree matches the bookmark tree 100% before removing bookmarks
      const actualCollected = collectFolderTree(rootFolder);
      const check = verifyImportedSidebarTree(expectedTree, actualCollected.tree);
      if (!check.ok) {
        throw new Error(`Sidebar verification failed (${check.reason})`);
      }

      // Remove the bookmark folder only after full verification passes
      await PlacesUtils.bookmarks.remove(folderGuid);

      // Clean up consumed Zia metadata entries
      let metaChanged = false;
      for (const g of collectBookmarkFolderGuids(bmTree)) {
        if (g in metaMap) {
          delete metaMap[g];
          metaChanged = true;
        }
      }
      if (metaChanged) {
        writeBookmarkedFolderMeta(metaMap);
      }

      // Trigger session-store update & visual feedback
      rootFolder.dispatchEvent(new CustomEvent("TabGroupUpdate", { bubbles: true }));
      gZenUIManager?.shakeElement?.(rootFolder);

      // Best-effort cached favicon hydration (non-blocking, zero network)
      hydrateTabFaviconsFromPlaces(faviconJobs).catch(() => {});

      return {
        ok: true,
        folderId: rootFolder.id,
        folders: actualCollected.stats.folders,
        tabs: actualCollected.stats.bookmarks,
      };
    } catch (err) {
      console.error("[Zia] Move bookmark folder to sidebar failed; bookmark kept intact:", err);
      if (rootFolder?.isConnected) {
        await removeSidebarFolderTree(rootFolder).catch(() => {});
      }
      return { ok: false, reason: String(err) };
    } finally {
      movingBookmarkGuids.delete(folderGuid);
    }
  }

  function placesFolderNodeFromMenu(menu) {
    const trigger = menu?.triggerNode;
    let node = trigger?._placesNode || null;
    if (!node) {
      const view = trigger ? PlacesUIUtils?.getViewForNode?.(trigger) : null;
      const nodes = view?.selectedNodes;
      if (nodes && nodes.length > 1) {
        return null;
      }
      node = (nodes && nodes.length === 1 ? nodes[0] : null) || view?.selectedNode || null;
    }
    if (!node || !node.bookmarkGuid) {
      return null;
    }
    if (node.type !== Ci.nsINavHistoryResultNode.RESULT_TYPE_FOLDER) {
      return null;
    }
    const guid = node.bookmarkGuid;
    if (
      guid === PlacesUtils.bookmarks.rootGuid ||
      guid === PlacesUtils.bookmarks.tagsGuid ||
      PlacesUtils.bookmarks.userContentRoots.includes(guid)
    ) {
      return null;
    }
    return node;
  }

  function addPlacesMoveToSidebarItem() {
    const menu = document.getElementById("placesContext");
    if (!menu || document.getElementById("zia-places-move-to-sidebar")) {
      return;
    }
    const item = document.createXULElement("menuitem");
    item.id = "zia-places-move-to-sidebar";
    item.setAttribute("label", "Move to Sidebar");
    // Let Zia manage visibility directly so PlacesController.buildContextMenu doesn't override it
    item.setAttribute("ignore-item", "true");
    item.hidden = true;

    const anchor = document.getElementById("placesContext_openBookmarkContainer:tabs");
    if (anchor?.parentElement === menu) {
      anchor.after(item);
    } else {
      menu.prepend(item);
    }

    let targetGuid = null;
    menu.addEventListener("popupshowing", (event) => {
      if (event.target !== menu) {
        return;
      }
      if (gZenWorkspaces?.privateWindowOrDisabled || !window.gZenFolders?.createFolder) {
        targetGuid = null;
        item.hidden = true;
        return;
      }
      const node = placesFolderNodeFromMenu(menu);
      targetGuid = node?.bookmarkGuid || null;
      item.hidden = !targetGuid;
    });
    item.addEventListener("command", () => {
      const guid = targetGuid;
      targetGuid = null;
      if (guid) {
        moveBookmarkFolderToSidebar(guid).catch((err) => noteError("places move to sidebar", err));
      }
    });
  }

  function addFolderBookmarkItem() {
    const menu = document.getElementById("zenFolderActions");
    if (menu && !document.getElementById("zia-folder-bookmark")) {
      const bookmarkItem = document.createXULElement("menuitem");
      bookmarkItem.id = "zia-folder-bookmark";
      bookmarkItem.setAttribute("label", "Bookmark Folder");

      const moveItem = document.createXULElement("menuitem");
      moveItem.id = "zia-folder-move-to-bookmarks";
      moveItem.setAttribute("label", "Move to Bookmarks");

      const share = menu.querySelector("#context_zenShareFolder");
      if (share) {
        share.before(bookmarkItem, moveItem);
      } else {
        menu.append(bookmarkItem, moveItem);
      }

      let folder = null;
      menu.addEventListener("popupshowing", (event) => {
        if (event.target === menu) {
          folder = folderFromNode(menu.triggerNode || event.explicitOriginalTarget);
          const isFolder = !!folder?.isZenFolder;
          bookmarkItem.hidden = !isFolder;
          moveItem.hidden = !isFolder || !!folder.isLiveFolder;
        }
      });
      bookmarkItem.addEventListener("command", () => {
        const target = folder;
        if (target?.isConnected) {
          bookmarkFolder(target).catch((err) => noteError("folder bookmark", err));
        }
      });
      moveItem.addEventListener("command", () => {
        const target = folder;
        if (target?.isConnected) {
          moveFolderToBookmarks(target).catch((err) => noteError("folder move to bookmarks", err));
        }
      });
    }

    addPlacesMoveToSidebarItem();
  }
