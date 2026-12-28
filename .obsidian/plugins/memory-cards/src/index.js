// 入口: 注册视图、入口按钮与命令。导出纯函数给 test.js。

const { Plugin, MarkdownView, TFile, addIcon } = require("obsidian");
const { VIEW_TYPE, DECK_ROOTS } = require("./constants");
const { hasDeckCards } = require("./parse");
const { normalizeDeckPaths } = require("./multiDeck");
const { PrefsStore } = require("./store");
const { MemoryCardsSettingTab } = require("./settings");
const { AudioLibrary } = require("./audio");
const { registerIcons } = require("./ui/icons");
const { DeckSheet } = require("./ui/sheets");
const { registerNoteTables } = require("./noteTables");
const { CardView } = require("./view/CardView");

// Obsidian 把 aria-label 显示成悬浮提示; 用户不要任何悬浮提示, 入口按钮创建后去掉。
const noTooltip = (el) => { el.removeAttribute("aria-label"); return el; };
const isDeckCandidate = (file) => file instanceof TFile && file.extension === "md";
const inDeckRoots = (path) => DECK_ROOTS.some((r) => path.startsWith(r));

class MemoryCardsPlugin extends Plugin {
  async onload() {
    registerIcons(addIcon);
    this.store = await PrefsStore.load(this);
    this.addSettingTab(new MemoryCardsSettingTab(this.app, this));
    this.audio = new AudioLibrary(this.app);
    this.views = new Set();
    this._activeExplorerEls = new Set();
    this.registerView(VIEW_TYPE, (leaf) => new CardView(leaf, this));
    // 必须紧跟 registerView 注册: 卸载时 register 回调倒序执行, 这一条会先于「注销视图 + 关闭卡片页」运行
    this.register(() => this.restoreNotesOnDisable());
    registerNoteTables(this);

    // 按模块设置自动展示卡片。点「返回笔记」后这个标签页记住「这篇要看笔记」,
    // 直到它换成别的文件, 免得刚回到笔记又被切回卡片。
    // 若标签页刚从卡片页切去另一篇可上卡的笔记 (而非点「返回笔记」), 保持卡片模式。
    this.noteByChoice = new WeakMap();
    this.wasCardLeaf = new WeakMap();
    this.registerEvent(this.app.workspace.on("file-open", (file) => {
      this.syncFileExplorer();
      this.autoOpenCards(file);
    }));

    const ribbon = this.addRibbonIcon("mc-cards", "单词卡", () => {
      const file = this.app.workspace.getActiveFile();
      if (isDeckCandidate(file) && inDeckRoots(file.path)) this.openDeck(file.path);
      else this.pickDeck();
    });

    noTooltip(ribbon);

    this.addCommand({
      id: "study-current-note",
      name: "把当前笔记展示成单词卡",
      checkCallback: (checking) => {
        const view = this.app.workspace.getActiveViewOfType(MarkdownView);
        if (!view || !view.file || !inDeckRoots(view.file.path)) return false;
        if (!checking) this.openDeck(view.file.path, view.leaf);
        return true;
      },
    });
    this.addCommand({ id: "pick-deck", name: "切换卡组", callback: () => this.pickDeck() });
    this.addCommand({
      id: "resume-last-deck",
      name: "继续上次的卡组",
      callback: () => (this.store.lastDeck ? this.openDeck(this.store.lastDeck) : this.pickDeck()),
    });

    // 笔记改名时迁移它的学习进度与设置 (卡片页没开着也要迁)
    this.registerEvent(this.app.vault.on("rename", (file, oldPath) => {
      if (file instanceof TFile && oldPath.endsWith(".md")) this.store.rename(oldPath, file.path);
    }));

    this.registerEvent(this.app.workspace.on("file-menu", (menu, file) => {
      if (!isDeckCandidate(file) || !inDeckRoots(file.path)) return;
      menu.addItem((item) => item.setTitle("展示成单词卡").setIcon("mc-cards").onClick(() => this.openDeck(file.path)));
    }));

    // 每篇笔记标题栏右上角: 一键展示成卡片 (手机同样显示在标题栏); 同步 body 状态类供移动端隐藏底部导航条
    const onWorkspaceChange = () => {
      this.app.workspace.getLeavesOfType("markdown").forEach((leaf) => this.addHeaderButton(leaf.view));
      this.syncActiveClass();
    };
    this.app.workspace.onLayoutReady(() => {
      this.patchNativeChrome();
      onWorkspaceChange();
    });
    this.registerEvent(this.app.workspace.on("layout-change", onWorkspaceChange));
    this.registerEvent(this.app.workspace.on("active-leaf-change", onWorkspaceChange));
    // iOS 1.16 原生悬浮底栏: 键盘收起时 Obsidian 会重新调用 mobileNavbar.show(), 卡片模式下需立刻压回隐藏
    this.registerDomEvent(window, "keyboardWillHide", () => {
      if (this._hidMobileNavbar) setTimeout(() => this.syncMobileNavbar(), 0);
    });
  }

  activeCardView() {
    const active = this.app.workspace.getActiveViewOfType(CardView);
    if (active) return active;
    const recent = this.app.workspace.getMostRecentLeaf?.()?.view;
    return recent instanceof CardView ? recent : null;
  }

  /** 卡片页继承 ItemView 而非 FileView, Obsidian 不会自动高亮左侧文件目录; 同步给 file-explorer 保持当前文章唯一标记。 */
  syncFileExplorer() {
    const apply = () => {
      const view = this.activeCardView();
      const targetPath = view?.deckPath || "";
      if (!targetPath) {
        const activePath = this.app.workspace.getActiveFile()?.path || "";
        for (const el of this._activeExplorerEls) {
          if (el.dataset?.path !== activePath) el.classList.remove("is-active");
        }
        this._activeExplorerEls.clear();
        return;
      }
      const nextEls = new Set();
      for (const leaf of this.app.workspace.getLeavesOfType("file-explorer")) {
        const explorer = leaf.view;
        const item = explorer?.fileItems?.[targetPath];
        const selfEl = item?.selfEl || null;
        explorer?.containerEl?.querySelectorAll(".tree-item-self.is-active, .nav-file-title.is-active").forEach((el) => {
          if (el !== selfEl) el.classList.remove("is-active");
        });
        if (selfEl) {
          selfEl.classList.add("is-active");
          nextEls.add(selfEl);
        }
      }
      for (const el of this._activeExplorerEls) {
        if (!nextEls.has(el)) el.classList.remove("is-active");
      }
      this._activeExplorerEls = nextEls;
    };
    apply();
    if (this._explorerFrame) cancelAnimationFrame(this._explorerFrame);
    this._explorerFrame = requestAnimationFrame(() => {
      this._explorerFrame = null;
      apply();
    });
  }

  isCardActive() {
    return Boolean(this.app.workspace.getActiveViewOfType(CardView));
  }

  /**
   * iOS 1.16 原生顶栏适配:
   * - 顶部左侧: 卡片模式下把目录入口键换成 iOS 导航返回箭头 (chevron.backward), 点击返回原文;
   * - 顶部右侧: 过滤掉强行追加的右侧大纲按钮, 并重新收紧胶囊宽度。
   */
  patchNativeChrome() {
    const nc = this.app.nativeChrome;
    if (!this.app.isMobile || !nc || this._nativeChromePatched) return;
    this._nativeChromePatched = true;
    const plugin = this;
    if (typeof nc.getSidebarToggle === "function") {
      const origLeft = nc.getSidebarToggle;
      this._origGetSidebarToggle = origLeft;
      nc.getSidebarToggle = function (openSidebar) {
        if (!openSidebar && plugin.isCardActive()) {
          const metrics = typeof this.getHeaderMetrics === "function" ? this.getHeaderMetrics() : { left: 16, top: 54, height: 44 };
          const size = metrics.height || 44;
          const backId = "left-sidebar:mc-back";
          if (this.sources && typeof this.sources.set === "function") {
            this.sources.set(backId, {
              el: null,
              onClick: () => plugin.activeCardView()?.backToNote(),
            });
          }
          return {
            id: "left-sidebar",
            hidden: false,
            interactive: true,
            frame: { x: metrics.left, y: metrics.top, width: size, height: size },
            buttons: [{
              id: backId,
              title: "返回原文",
              enabled: true,
              symbol: "chevron.backward",
              frame: { x: 0, y: 0, width: size, height: size },
            }],
          };
        }
        return origLeft.call(this, openSidebar);
      };
    }
    if (typeof nc.getViewActions === "function") {
      const origRight = nc.getViewActions;
      this._origGetViewActions = origRight;
      nc.getViewActions = function (openSidebar) {
        const res = origRight.call(this, openSidebar);
        if (!openSidebar && plugin.isCardActive() && res && Array.isArray(res.buttons)) {
          const filtered = res.buttons.filter((b) => b.id !== "view-actions:right-sidebar");
          if (filtered.length !== res.buttons.length) {
            if (!filtered.length) return { ...res, hidden: true, interactive: false, buttons: [] };
            const last = filtered[filtered.length - 1].frame;
            const rightEdge = res.frame.x + res.frame.width;
            const newWidth = last.x + last.width;
            return {
              ...res,
              frame: { ...res.frame, x: rightEdge - newWidth, width: newWidth },
              buttons: filtered,
            };
          }
        }
        return res;
      };
    }
  }

  unpatchNativeChrome() {
    const nc = this.app.nativeChrome;
    if (nc && this._nativeChromePatched) {
      if (this._origGetSidebarToggle) nc.getSidebarToggle = this._origGetSidebarToggle;
      if (this._origGetViewActions) nc.getViewActions = this._origGetViewActions;
      this._origGetSidebarToggle = null;
      this._origGetViewActions = null;
      this._nativeChromePatched = false;
      nc.requestPost && nc.requestPost();
    }
  }

  syncMobileNavbar(active = this.isCardActive()) {
    const navbar = this.app.mobileNavbar;
    if (!this.app.isMobile || !navbar) return;
    if (active) {
      this._hidMobileNavbar = true;
      if (typeof navbar.hide === "function") navbar.hide();
      if (navbar.buttons && !navbar.buttons.hidden && typeof navbar.buttons.setHidden === "function") {
        navbar.buttons.setHidden(true);
      }
    } else if (this._hidMobileNavbar) {
      this._hidMobileNavbar = false;
      if (typeof navbar.show === "function") navbar.show();
    }
  }

  syncActiveClass() {
    const active = this.isCardActive();
    document.body.classList.toggle("mc-card-active", active);
    this.patchNativeChrome();
    this.syncMobileNavbar(active);
    this.app.nativeChrome?.requestPost?.();
    this.syncFileExplorer();
  }

  /** 同一时刻只允许一张卡片页播音或自动播放: 当前卡片页开始播放时, 其余卡片页全部暂停。 */
  pauseOtherViews(currentView) {
    if (!this.views) return;
    for (const view of this.views) {
      if (view !== currentView) view.pausePlayback();
    }
  }

  onunload() {
    if (this._explorerFrame) { cancelAnimationFrame(this._explorerFrame); this._explorerFrame = null; }
    for (const el of this._activeExplorerEls || []) el.classList.remove("is-active");
    this._activeExplorerEls && this._activeExplorerEls.clear();
    for (const view of this.views || []) view.pausePlayback();
    this.views && this.views.clear();
    document.body.classList.remove("mc-card-active");
    this.syncMobileNavbar(false);
    this.unpatchNativeChrome();
    if (document.body.mcSheet) document.body.mcSheet.close();
    this.store.flush();
    this.app.workspace.getLeavesOfType("markdown").forEach((leaf) => {
      const view = leaf.view;
      if (view.mcCardAction) { view.mcCardAction.remove(); delete view.mcCardAction; }
    });
  }

  /**
   * 用户关闭插件时, Obsidian 会直接关掉所有卡片标签页 (detachLeavesOfType)。
   * 改成把每个卡片页换回它原本的笔记: 换页是异步的, 所以先让这次 detach 落空, 换完再恢复。
   * 只在用户手动关闭时处理; 重载插件或退出 Obsidian 时卡片页本来就会保留。
   */
  restoreNotesOnDisable() {
    if (!this._userDisabled) return;
    for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE)) {
      const view = leaf.view;
      const file = this.app.vault.getAbstractFileByPath(view.deckPath || "");
      if (!(file instanceof TFile)) continue; // 笔记已不存在: 照常关闭
      leaf.detach = () => {}; // 实例上临时遮住原型方法
      Promise.resolve(view.backToNote())
        .catch((e) => console.error("memory-cards: 换回笔记失败", e))
        .finally(() => { delete leaf.detach; });
    }
  }

  addHeaderButton(view) {
    if (!(view instanceof MarkdownView)) return;
    const allowed = Boolean(view.file && inDeckRoots(view.file.path));
    if (!view.mcCardAction) {
      if (!allowed) return;
      view.mcCardAction = noTooltip(view.addAction("mc-cards", "展示成单词卡", () => {
        if (view.file) this.openDeck(view.file.path, view.leaf);
      }));
    }
    const anchor = (view.hdScoreSortAction?.parentElement === view.mcCardAction.parentElement && view.hdScoreSortAction)
      || (view.hdHlAction?.parentElement === view.mcCardAction.parentElement && view.hdHlAction)
      || null;
    if (anchor && (anchor.compareDocumentPosition(view.mcCardAction) & Node.DOCUMENT_POSITION_PRECEDING)) {
      anchor.after(view.mcCardAction);
    }
    view.mcCardAction.style.display = allowed ? "" : "none";
  }

  setMemoryHints(value) {
    this.store.memoryHints = value;
    for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE)) {
      const view = leaf.view;
      if (!view.face) continue;
      view.face.setMemoryHints(this.store.memoryHints);
      view.face.fit();
      view.placeDict();
    }
  }

  /** 语块显示位置变化: 已打开的卡片页重绘当前卡 (保留当前词与揭晓状态)。 */
  setTopLine(value) {
    this.store.topLine = value;
    for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE)) {
      const view = leaf.view;
      if (!view.face || !view.session) continue;
      view.render({ keepReveal: true, deferLayout: false, save: false });
    }
  }

  /** 音标显示开关变化: 已打开的卡片页立即重绘当前卡 (保留当前词与揭晓状态)。 */
  setShowPhonetic(value) {
    this.store.showPhonetic = value;
    for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE)) {
      const view = leaf.view;
      if (!view.face || !view.session) continue;
      view.render({ keepReveal: true, deferLayout: false, save: false });
    }
  }

  markCardLeaf(leaf) {
    if (leaf) this.wasCardLeaf.set(leaf, Date.now());
  }

  consumeCardLeaf(leaf) {
    if (!leaf || !this.wasCardLeaf.has(leaf)) return false;
    const at = this.wasCardLeaf.get(leaf);
    this.wasCardLeaf.delete(leaf);
    return Date.now() - at < 2000;
  }

  async autoOpenCards(file) {
    if (!isDeckCandidate(file)) return;
    const view = this.app.workspace.getActiveViewOfType(MarkdownView);
    if (!view || view.file !== file) return;
    const leaf = view.leaf;
    const keepCardMode = this.consumeCardLeaf(leaf);
    if (this.noteByChoice.has(leaf)) {
      if (this.noteByChoice.get(leaf) === file.path) return;
      this.noteByChoice.delete(leaf);
    }
    if (!keepCardMode && !this.store.shouldAutoOpen(file.path)) return;
    if (keepCardMode && !inDeckRoots(file.path)) return;
    const text = await this.app.vault.cachedRead(file);
    if (!hasDeckCards(text, { path: file.path })) return;
    if (leaf.view !== view || view.file !== file) return; // 读文件期间已切走
    if (this.noteByChoice.get(leaf) === file.path) return;
    if (!keepCardMode && !this.store.shouldAutoOpen(file.path)) return;
    await this.openDeck(file.path, leaf);
  }

  pickDeck(leaf) {
    const cardView = leaf && leaf.view instanceof CardView ? leaf.view : null;
    new DeckSheet(this.app, {
      store: this.store,
      currentPath: cardView ? cardView.deckPath : "",
      currentPaths: cardView ? cardView.deckPaths : [],
      host: cardView ? cardView.contentEl : null,
      onChoose: (target) => this.openDeck(target, leaf),
    }).open();
  }

  /** 传入 leaf 时在原标签页切换 (笔记 ⇄ 卡片), 否则复用已有卡片页或新开一个。支持单篇路径或多篇路径数组。 */
  async openDeck(pathOrPaths, leaf, tableKey = null) {
    const paths = normalizeDeckPaths(pathOrPaths);
    if (!paths.length) return;
    const target = leaf || this.app.workspace.getLeavesOfType(VIEW_TYPE)[0] || this.app.workspace.getLeaf(true);
    const state = paths.length > 1 ? { files: paths, tableKey } : { file: paths[0], tableKey };
    const sameNote = paths.length === 1 && target.view?.file?.path === paths[0];
    await target.setViewState({ type: VIEW_TYPE, active: true, state, ...(sameNote ? { popstate: true } : {}) });
    this.app.workspace.revealLeaf(target);
  }
}

module.exports = MemoryCardsPlugin;
module.exports.parseDeck = require("./parse").parseDeck;
module.exports.arrangeDeck = require("./session").arrangeDeck;
module.exports.StudySession = require("./session").StudySession;
module.exports.toSlug = require("./text").toSlug;
module.exports.multiDeck = require("./multiDeck");
