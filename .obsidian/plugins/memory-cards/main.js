/* 由 build.js 从 src/ 生成，请改 src/ 而不是这个文件。 */
const __defs = {
"index": function (module, exports, require) {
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

},
"constants": function (module, exports, require) {
// 全插件共用的常量。改默认值只改这里。

const VIEW_TYPE = "memory-cards-view";

const SCOPE_PREFIX = "a. language/";

// 音频与笔记 1:1 镜像: a. language/20. resource/<笔记相对路径去 .md>/audio/
const AUDIO_ROOT = `${SCOPE_PREFIX}20. resource`;
const AUDIO_EXTENSIONS = [".mp3", ".wav", ".m4a"];

// 卡组候选范围 (切换卡组列表与笔记标题栏按钮只在 a. language/ 下的这些模块出现)
const DECK_ROOTS = [
  "01. base/", "02. word/", "03. phrase/", "04. grammer/",
  "05. listening/", "06. reading/", "07. writing/", "09. speaking/", "10. practice/", "11. passages/",
].map((r) => `${SCOPE_PREFIX}${r}`);

// 打开这些模块里的笔记时默认直接展示成卡片 (笔记里有能上卡的表才切)
const AUTO_CARD_CATEGORIES = [
  { key: "word", label: "单词", roots: [`${SCOPE_PREFIX}02. word/`, `${SCOPE_PREFIX}03. phrase/`] },
  { key: "listening", label: "听力", roots: [`${SCOPE_PREFIX}05. listening/`] },
  { key: "reading", label: "阅读", roots: [`${SCOPE_PREFIX}06. reading/`] },
  { key: "passages", label: "文章", roots: [`${SCOPE_PREFIX}11. passages/`] },
  { key: "writing", label: "写作", roots: [`${SCOPE_PREFIX}07. writing/`] },
  { key: "speaking", label: "口语", roots: [`${SCOPE_PREFIX}09. speaking/`] },
];

// 集中听力词块: 每行的音频在来源文章的镜像目录里, 来源 = 表格上方的一级标题
const LISTENING_CENTRAL = /(?:^|\/)02\. word\/m\. 剑雅听力真题\/音义词块\.md$/i;

// 按评分筛选的播放模式 (与循环/智能共用播放顺序入口)
const SCORE_ORDER_MODES = Object.freeze([
  { key: "score5", minScore: 5, title: "五分模式", badge: "5" },
  { key: "score4", minScore: 4, title: "四分模式", badge: "4+" },
  { key: "score3", minScore: 3, title: "三分模式", badge: "3+" },
  { key: "score2", minScore: 2, title: "二分模式", badge: "2+" },
  { key: "score1", minScore: 1, title: "一分模式", badge: "1+" },
]);

// 每个卡组独立保存的学习偏好, 与 Memory App 的 MTAutoplaySettings 默认值一致
const DEFAULT_PREFS = Object.freeze({
  interval: 2.3,       // 读完后停顿 (秒)
  revealDelay: 0.3,    // 复习模式释义渐显延迟 (秒)
  order: "smart",      // loop 循环 | smart 智能 | score5..score1 按评分筛选 (默认智能)
  dictation: false,
  review: false,
  progress: 0,
});

const LIMITS = Object.freeze({
  interval: { min: 0, max: 6, step: 0.1 },
  revealDelay: { min: 0.3, max: 3, step: 0.1 },
});

const RECENT_LIMIT = 6;

// 卡片第一行 (上半区) 显示的内容: word 单词 | phrase 语块 (意群)。全局保存, 改默认值只改这里。
const TOP_LINE_MODES = Object.freeze({ word: "单词", phrase: "语块" });
const DEFAULT_TOP_LINE = "word";

// 动效时长 (毫秒)。系统开启「减弱动态效果」时全部缩短。
const MOTION = Object.freeze({
  outTap: 110,
  outSwipe: 90,
  in: 200,
  snapBack: 220,
  swipeThreshold: 0.22, // 拖过舞台宽度的比例即翻页
  swipeVelocity: 0.5,   // px/ms
});

// 构词「完整 → 拆解 → 回归完整」时长 (毫秒, 与 styles.css 中 .mc-word-part.is-alt 保持一致)
// 450ms 完整词初看 + 750ms 柔和拆解 + 1200ms 拆解停留 + 750ms 柔和合拢 = 2700ms 动画
const WORD_HINT_MOTION = Object.freeze({
  delay: 450,
  immediateDelay: 0,
  duration: 2700,
  stagger: 60,
});

// 单条录音的安全超时, 防止某条坏音频把自动播放卡死
const AUDIO_ITEM_TIMEOUT = 15000;

module.exports = {
  VIEW_TYPE, SCOPE_PREFIX, AUDIO_ROOT, AUDIO_EXTENSIONS, DECK_ROOTS, AUTO_CARD_CATEGORIES, LISTENING_CENTRAL,
  SCORE_ORDER_MODES, DEFAULT_PREFS, LIMITS, RECENT_LIMIT, MOTION, WORD_HINT_MOTION, AUDIO_ITEM_TIMEOUT, TOP_LINE_MODES, DEFAULT_TOP_LINE,
};

},
"parse": function (module, exports, require) {
// 笔记 → 卡片。只读 Markdown 源码, 不碰 DOM。
//
// 能上卡的表: 必须有「释义」列 (或同义改写表的「原文表达」列, 或中英口语表的「中文」「英文」列)。
//   单词表  | 单词 | 音标 | 释义 | 记忆 | 英意 | 意群 | 同义词 | 评分 |   (记忆用于定位词根, 其余内容在悬浮卡展示)
//   短语表  | 短语 | 释义 | 意群 |
//   语法表  | 语法词条 | 意群 | 释义 |
//   Base    | <主题> | 释义 | 例子 | 评分 |
//   同义改写 | 题目表达 | 原文表达 |       → 英英对仗卡
//   中英口语 | 中文 | 英文 | [例句/补充说明] | → 中英反面卡 (上中文, 下英文)
// 评分: 表末「评分」列 (0–5) 是唯一来源; 没有评分列的表按词头整格高亮推导 (==word== = 1, 否则 0)。

const { splitRow, isSeparator, isTableLine, stripComments, stripTags, brToNewline, plain, multiline, isPhonetic } = require("./text");
const { SCORE_HEADER, clampScore, isPhraseLibrary } = require("./score");
const { resolveRootHints } = require("./roots");

const headerName = (h) => plain(h).replace(/\*/g, "").trim();
const isPhonemeGrid = (heading, header) => /(?:^|·\s*)音标总?表$/.test(heading) && header.length >= 2 && header.every((h) => !h);
const isExplainDeck = (path = "") => /(?:^|\/)01\. base\/(?:[bc]\d*\.connected[^/]*|[bd]\.prosody[^/]*|[a-jlm]\.[^/]*)\.md$/i.test(path);
const isPhonicsDeck = (path = "") => /(?:^|\/)01\. base\/[a-z]\.phonics[^/]*\.md$/i.test(path);
const isWritingDeck = (path = "") => (path || "").replace(/^a\. language\//, "").startsWith("07. writing/");
const normPhoneme = (raw) => plain(raw).replace(/^\/+|\/+$/g, "").trim();
const allPhonemes = (raw) => {
  const out = [];
  for (const m of String(raw || "").matchAll(/\/([^/]+)\//g)) {
    const p = m[1].trim().replace(/:/g, "ː").replace(/ɡ/g, "g");
    if (p) out.push(p);
  }
  return out;
};

// 同一个子标题 (如 ## Introduction) 在多个一级标题下重复出现时,
// 补全为「一级标题 · 子标题」, 避免按标题分组与单表标签串台; 唯一子标题保持原样, 兼容旧进度。
function duplicateSubHeadings(lines) {
  const h1ByHeading = new Map();
  let h1 = "";
  let inCode = false;
  for (const line of lines) {
    if (/^\s*```/.test(line)) { inCode = !inCode; continue; }
    if (inCode) continue;
    const hm = line.match(/^(#{1,6})\s+(.+?)\s*#*\s*$/);
    if (!hm) continue;
    const text = plain(hm[2]);
    if (hm[1].length === 1) {
      h1 = text;
    } else if (h1 && text && text !== h1) {
      if (!h1ByHeading.has(text)) h1ByHeading.set(text, new Set());
      h1ByHeading.get(text).add(h1);
    }
  }
  const dup = new Set();
  for (const [text, set] of h1ByHeading) {
    if (set.size > 1) dup.add(text);
  }
  return dup;
}

function gridLabel(lines, tableStart, fallbackIndex) {
  for (let j = tableStart - 1; j >= 0; j--) {
    const t = lines[j].trim();
    if (!t) continue;
    if (/^#{1,6}\s/.test(t) || isTableLine(t)) break;
    const m = t.match(/^\*\*(.+?)\*\*$/);
    if (m) return plain(m[1]).replace(/[（(][^）)]*[）)]/g, "").trim();
  }
  return `音标表 ${fallbackIndex}`;
}

/** 从音标笔记后续分节表中提取每个音标的发音技巧。 */
function parsePhonemeDetails(lines) {
  const details = new Map();
  let inCode = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/^\s*```/.test(line)) { inCode = !inCode; continue; }
    if (inCode) continue;
    if (!isTableLine(line) || !isSeparator(lines[i + 1])) continue;
    const header = splitRow(line).map(headerName);
    const symCol = header.indexOf("音标");
    const tipCol = header.indexOf("发音技巧");
    const vlCol = header.indexOf("清音");
    const vdCol = header.indexOf("浊音");
    const glideCol = header.indexOf("滑动方向");
    const btnCol = header.findIndex((h) => h.includes("按钮"));
    i += 1;
    while (isTableLine(lines[i + 1])) {
      i++;
      const row = splitRow(lines[i]);
      if (symCol >= 0 && tipCol >= 0) {
        const sym = normPhoneme(row[symCol] || "");
        const tip = parseMeaning(row[tipCol] || "");
        if (sym && tip && !details.has(sym)) details.set(sym, tip);
      } else if (vlCol >= 0 && vdCol >= 0 && tipCol >= 0) {
        const tip = parseMeaning(row[tipCol] || "");
        if (!tip) continue;
        for (const col of [vlCol, vdCol]) {
          const sym = normPhoneme(row[col] || "");
          if (sym && !details.has(sym)) details.set(sym, tip);
        }
      } else if (symCol >= 0 && glideCol >= 0) {
        const splitBr = (cell) => (cell || "").split(/<br\s*\/?>\s*<br\s*\/?>/i);
        const syms = splitBr(row[symCol]).map(normPhoneme).filter(Boolean);
        const glides = splitBr(row[glideCol]).map(parseMeaning).filter(Boolean);
        const btns = btnCol >= 0 ? splitBr(row[btnCol]).map(parseMeaning).filter(Boolean) : [];
        for (let k = 0; k < syms.length; k++) {
          if (details.has(syms[k])) continue;
          const parts = [glides[k], btns[k]].filter(Boolean);
          if (parts.length) details.set(syms[k], parts.join("\n\n"));
        }
      }
    }
  }
  return details;
}

function tableColumns(header, { allowExplain = false, isPhrase = false, isWriting = false, isPhonics = false } = {}) {
  const names = header.map(headerName);
  const score = names.indexOf(SCORE_HEADER);
  if (isPhonics) {
    if (names[0] === "字母" && names.length >= 2 && /^一声/.test(names[1] || "")) {
      return { word: 0, score, paired: false, plainMeaning: true, phonics: "letter", toneHeaders: names };
    }
    if (names[0] === "组合音" && names.includes("例子")) {
      return {
        word: 0,
        meaning: names.indexOf("例子"),
        note: names.indexOf("备注"),
        score,
        paired: false,
        plainMeaning: true,
        phonics: "combo",
      };
    }
    if (names[0] === "音标" && names.includes("字母或组合") && names.includes("例子")) {
      return {
        word: 0,
        letters: names.indexOf("字母或组合"),
        examples: names.indexOf("例子"),
        score,
        paired: false,
        plainMeaning: true,
        phonics: "phoneme",
      };
    }
  }
  let meaning = names.indexOf("释义");
  const isExplain = meaning < 0 && allowExplain;
  if (isExplain) meaning = names.indexOf("解释");
  const original = names.indexOf("原文表达");
  if (meaning < 0 && original < 0) {
    const zh = names.indexOf("中文");
    const en = names.indexOf("英文");
    if (zh < 0 || en < 0) return null;
    const sentences = names.indexOf("例句");
    const note = names.indexOf("补充说明");
    return { word: zh, meaning: en, score, paired: true, zhEn: true, plainMeaning: false, sentences, note };
  }
  const word = (names[0] === "意群" || names[0] === "语块") && names.length > 1 ? 1 : 0;
  // 悬浮卡片用: 英意 (旧表头「拆解」) 与意群; 意群就是词头列时不重复展示
  const english = names.findIndex((n) => n === "英意" || n === "拆解");
  const phraseCol = names.findIndex((n) => n === "意群" || n === "语块");
  const phrase = phraseCol === word ? -1 : phraseCol;
  const memory = names.indexOf("记忆");
  const examples = names.indexOf("例子");
  const sentences = names.indexOf("例句");
  const synonyms = names.indexOf("同义词");
  const phonetic = names.indexOf("音标"); // 独立音标列 (词头格第二行的旧写法仍可读)
  // 短语/词块/表达、阅读短语分类表及写作非单词表(如小作文卡槽表)的释义不标紫色首词(.mc-sense-lead)
  const plainMeaning = isExplain || isPhrase || (isWriting && names[word] !== "单词") || /短语|词块|^表达$|^(?:对象|动作|修饰|关系|句型)$/.test(names[word] || "");
  // 「逻辑」列不是词头 (如介词表 空间/时间), 卡片词头取所在小节标题 (介词本身)
  const headingWord = names[word] === "逻辑";
  return meaning >= 0
    ? { word, meaning, score, paired: false, plainMeaning, english, phrase, memory, examples, sentences, synonyms, phonetic, headingWord }
    : { word, meaning: original, score, paired: true, plainMeaning: false };
}

function parseHeadCell(raw) {
  const lines = brToNewline(stripComments(raw)).split("\n").map((l) => l.trim()).filter(Boolean);
  const bare = stripTags(lines[0] || "").trim();
  const focus = /^(\*\*)?==[^=]+==(\*\*)?$/.test(bare) || /^\*\*[^*]+\*\*$/.test(bare) ? 1 : 0;
  return {
    word: plain(lines[0] || ""),
    focus,
    phonetic: lines.slice(1).map(plain).find(isPhonetic) || "",
    source: (raw.match(/data-source="([^"]+)"/) || [])[1] || "",
  };
}

function parseMeaning(raw, { keepBold = false, keepPhonetic = false } = {}) {
  const text = multiline(raw)
    .split("\n").map((l) => l.trim())
    .filter((l) => keepPhonetic || !isPhonetic(l)) // 听力集中表把音标写在释义末尾, 卡面不显示音标
    .join("\n")
    .replace(/\n{3,}/g, "\n\n");
  return (keepBold ? text : text.replace(/\*\*/g, "")).trim();
}

function buildPhonicsCard(row, cols, head) {
  if (cols.phonics === "letter") {
    const items = [];
    for (let c = 1; c < cols.toneHeaders.length; c++) {
      if (c === cols.score) continue;
      items.push(...allPhonemes(row[c]));
    }
    return {
      meaning: items.map((p) => `/${p}/`).join("\n"),
      phonetic: "",
      audioText: items[0] || "",
      audioItems: items,
      note: "",
    };
  }
  if (cols.phonics === "combo") {
    const items = allPhonemes(row[cols.meaning]);
    return {
      meaning: items.map((p) => `/${p}/`).join("\n"),
      phonetic: "",
      audioText: items[0] || "",
      audioItems: items,
      note: "",
    };
  }
  // n.phonics.md: | 音标 | 字母或组合 | 例子 |
  const splitBr = (cell) => (cell || "").split(/<br\s*\/?>\s*<br\s*\/?>/i);
  const letters = splitBr(row[cols.letters]).map((s) => parseMeaning(s, { keepBold: true, keepPhonetic: true }));
  const examples = splitBr(row[cols.examples]).map((s) => parseMeaning(s, { keepBold: true, keepPhonetic: true }));
  const pairs = [];
  const count = Math.max(letters.length, examples.length);
  for (let k = 0; k < count; k++) {
    const l = letters[k] || "";
    const ex = examples[k] || "";
    if (l && ex) pairs.push(`${l}  ${ex}`);
    else if (l || ex) pairs.push(l || ex);
  }
  const sym = normPhoneme(head.word);
  return {
    meaning: pairs.join("\n"),
    phonetic: "",
    audioText: sym,
    audioItems: sym ? [sym] : [],
    note: "",
  };
}

/**
 * @returns {Array<{id,word,score,focus,phonetic,meaning,paired,table,memory,english,phrase,h1,source,line,wordCol,scoreCol}>}
 *   table: 所在表格的序号 (智能播放按表格隔离排序, 每张表各排各的);
 *   score: 0–5; focus: score ≥ 1 (进阶); h1: 最近的一级标题 (集中听力表定位来源文章);
 *   line: 源码行号; wordCol / scoreCol: 写回评分时定位单元格 (scoreCol = -1 表示该表没有评分列)
 */
function parseDeck(markdown, { rootIndex = null, path = "" } = {}) {
  const lines = markdown.split(/\r?\n/);
  const cards = [];
  const allowExplain = isExplainDeck(path);
  const isPhonics = isPhonicsDeck(path);
  const isPhrase = isPhraseLibrary(path);
  const isWriting = isWritingDeck(path);
  const dupSub = duplicateSubHeadings(lines);
  let h1 = "";
  let heading = "";
  const occurrences = new Map();
  let table = -1;
  let inCode = false;
  let phonemeDetails = null;
  let gridCount = 0;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/^\s*```/.test(line)) { inCode = !inCode; continue; }
    if (inCode) continue;
    const hm = line.match(/^(#{1,6})\s+(.+?)\s*#*\s*$/);
    if (hm) {
      const text = plain(hm[2]);
      if (hm[1].length === 1) {
        h1 = text;
        heading = text;
      } else {
        heading = h1 && dupSub.has(text) ? `${h1} · ${text}` : text;
      }
      continue;
    }
    if (!isTableLine(line) || !isSeparator(lines[i + 1])) continue;
    const header = splitRow(line).map(headerName);
    const grid = isPhonemeGrid(heading, header);
    const cols = grid ? null : tableColumns(header, { allowExplain, isPhrase, isWriting, isPhonics });
    const tableStart = i;
    const tableHeader = grid ? gridLabel(lines, tableStart, ++gridCount) : header[0];
    const identity = JSON.stringify([heading, tableHeader]);
    const occurrence = (occurrences.get(identity) || 0) + 1;
    occurrences.set(identity, occurrence);
    const tableKey = JSON.stringify([heading, tableHeader, occurrence]);
    table += 1;
    i += 1;
    if (grid && !phonemeDetails) phonemeDetails = parsePhonemeDetails(lines);
    const gridCards = grid ? [] : null;
    while (isTableLine(lines[i + 1])) {
      i++;
      if (grid) {
        const row = splitRow(lines[i]);
        for (let c = 0; c < row.length; c++) {
          const head = parseHeadCell(row[c] || "");
          const sym = normPhoneme(head.word);
          if (!sym) continue;
          const score = head.focus;
          gridCards.push({
            sym,
            card: {
              id: 0,
              word: `/${sym}/`,
              score,
              focus: score >= 1 ? 1 : 0,
              phonetic: "",
              meaning: phonemeDetails.get(sym) || tableHeader,
              paired: false,
              zhEn: false,
              audioText: "",
              grid: true,
              plainMeaning: true,
              table,
              tableKey,
              tableStart,
              tableHeading: heading,
              tableHeader,
              roots: [],
              rootRanges: [],
              memory: "",
              english: "",
              synonyms: "",
              phrase: "",
              examples: "",
              sentences: "",
              note: "",
              h1,
              source: "",
              line: i,
              wordCol: c,
              scoreCol: -1,
            },
          });
        }
        continue;
      }
      if (!cols) continue;
      const row = splitRow(lines[i]);
      const head = cols.headingWord
        ? { word: heading, focus: 0, phonetic: "", source: "" }
        : parseHeadCell(row[cols.word] || "");
      if (!head.word) continue;
      const rawScore = cols.score >= 0 ? plain(row[cols.score] || "") : "";
      const score = /^\d+$/.test(rawScore) ? clampScore(rawScore) : head.focus;
      if (cols.phonics) {
        const ph = buildPhonicsCard(row, cols, head);
        if (!ph.meaning) continue;
        cards.push({
          id: cards.length,
          word: head.word,
          score,
          focus: score >= 1 ? 1 : 0,
          phonetic: head.phonetic || ph.phonetic,
          meaning: ph.meaning,
          paired: false,
          zhEn: false,
          audioText: ph.audioText,
          audioItems: ph.audioItems,
          plainMeaning: true,
          table,
          tableKey,
          tableStart,
          tableHeading: heading,
          tableHeader,
          roots: [],
          rootRanges: [],
          memory: "",
          english: "",
          synonyms: "",
          phrase: "",
          examples: "",
          sentences: "",
          note: ph.note,
          h1,
          source: head.source,
          line: i,
          wordCol: cols.word,
          scoreCol: cols.score,
        });
        continue;
      }
      const meaningCell = row[cols.meaning] || "";
      const memory = cols.memory >= 0 ? parseMeaning(row[cols.memory] || "") : "";
      cards.push({
        id: cards.length,
        word: head.word,
        score,
        focus: score >= 1 ? 1 : 0,
        phonetic: head.phonetic || (cols.phonetic >= 0 ? plain(row[cols.phonetic] || "").trim() : ""),
        meaning: cols.zhEn ? parseMeaning(meaningCell) : (cols.paired ? plain(meaningCell) : parseMeaning(meaningCell, { keepBold: true })),
        paired: cols.paired,
        zhEn: Boolean(cols.zhEn),
        audioText: cols.zhEn ? plain(meaningCell) : "",
        plainMeaning: Boolean(cols.plainMeaning),
        table,
        tableKey,
        tableStart,
        tableHeading: heading,
        tableHeader,
        ...(cols.paired ? { roots: [], rootRanges: [] } : resolveRootHints(memory, head.word, rootIndex)),
        memory,
        english: cols.english >= 0 ? parseMeaning(row[cols.english] || "") : "",
        synonyms: cols.synonyms >= 0 ? parseMeaning(row[cols.synonyms] || "") : "",
        phrase: cols.phrase >= 0 ? multiline(row[cols.phrase] || "").replace(/==/g, "").trim() : "",
        examples: cols.examples >= 0 ? multiline(row[cols.examples] || "").replace(/==/g, "").trim() : "",
        sentences: cols.sentences >= 0 ? multiline(row[cols.sentences] || "").replace(/==/g, "").trim() : "",
        note: cols.note >= 0 ? multiline(row[cols.note] || "").replace(/==/g, "").trim() : "",
        h1,
        source: head.source,
        line: i,
        wordCol: cols.word,
        scoreCol: cols.score,
      });
    }
    if (gridCards) {
      // 音标总表按后续分节表顺序排列 (如元音区先单元音后双元音, 再辅音), 未在分节表出现的保留原表顺序。
      const rank = new Map([...phonemeDetails.keys()].map((sym, idx) => [sym, idx]));
      gridCards.sort((a, b) => {
        const ra = rank.has(a.sym) ? rank.get(a.sym) : Infinity;
        const rb = rank.has(b.sym) ? rank.get(b.sym) : Infinity;
        return ra - rb;
      });
      for (const { card } of gridCards) {
        card.id = cards.length;
        cards.push(card);
      }
    }
  }
  return cards;
}

/** 轻量判断单元格第一行是否有有效词头, 避免运行 parseMeaning / resolveRootHints。 */
function hasHeadWord(raw) {
  if (!raw) return false;
  const first = brToNewline(stripComments(raw)).split("\n").find((l) => l.trim());
  return Boolean(first && plain(first));
}

/** 仅扫描可用于学习范围的表格与行数, 不解析释义/构词/英意等重字段。 */
function scanTables(markdown, { path = "" } = {}) {
  const lines = markdown.split(/\r?\n/);
  const rows = [];
  const allowExplain = isExplainDeck(path);
  const isPhonics = isPhonicsDeck(path);
  const isPhrase = isPhraseLibrary(path);
  const isWriting = isWritingDeck(path);
  const dupSub = duplicateSubHeadings(lines);
  let h1 = "";
  let heading = "";
  const occurrences = new Map();
  let inCode = false;
  let gridCount = 0;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/^\s*```/.test(line)) { inCode = !inCode; continue; }
    if (inCode) continue;
    const hm = line.match(/^(#{1,6})\s+(.+?)\s*#*\s*$/);
    if (hm) {
      const text = plain(hm[2]);
      if (hm[1].length === 1) {
        h1 = text;
        heading = text;
      } else {
        heading = h1 && dupSub.has(text) ? `${h1} · ${text}` : text;
      }
      continue;
    }
    if (!isTableLine(line) || !isSeparator(lines[i + 1])) continue;
    const header = splitRow(line).map(headerName);
    const grid = isPhonemeGrid(heading, header);
    const cols = grid ? null : tableColumns(header, { allowExplain, isPhrase, isWriting, isPhonics });
    const tableStart = i;
    const tableHeader = grid ? gridLabel(lines, tableStart, ++gridCount) : header[0];
    const identity = JSON.stringify([heading, tableHeader]);
    const occurrence = (occurrences.get(identity) || 0) + 1;
    occurrences.set(identity, occurrence);
    const tableKey = JSON.stringify([heading, tableHeader, occurrence]);
    i += 1;
    while (isTableLine(lines[i + 1])) {
      i++;
      if (grid) {
        for (const cell of splitRow(lines[i])) {
          if (!normPhoneme(cell)) continue;
          rows.push({
            tableKey,
            tableStart,
            tableHeading: heading,
            tableHeader,
            line: i,
          });
        }
        continue;
      }
      if (!cols) continue;
      const cell = splitRow(lines[i])[cols.word] || "";
      if (!hasHeadWord(cell)) continue;
      rows.push({
        tableKey,
        tableStart,
        tableHeading: heading,
        tableHeader,
        line: i,
      });
    }
  }
  return rows;
}

/** 找到第一张有效卡片即立刻返回, 供打开笔记时快速判定是否自动切卡片。 */
function hasDeckCards(markdown, { path = "" } = {}) {
  const lines = markdown.split(/\r?\n/);
  const allowExplain = isExplainDeck(path);
  const isPhonics = isPhonicsDeck(path);
  const isPhrase = isPhraseLibrary(path);
  let heading = "";
  let inCode = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/^\s*```/.test(line)) { inCode = !inCode; continue; }
    if (inCode) continue;
    const hm = line.match(/^(#{1,6})\s+(.+?)\s*#*\s*$/);
    if (hm) { heading = plain(hm[2]); continue; }
    if (!isTableLine(line) || !isSeparator(lines[i + 1])) continue;
    const header = splitRow(line).map(headerName);
    const grid = isPhonemeGrid(heading, header);
    const cols = grid ? null : tableColumns(header, { allowExplain, isPhrase, isPhonics });
    i += 1;
    while (isTableLine(lines[i + 1])) {
      i++;
      if (grid) {
        if (splitRow(lines[i]).some((cell) => normPhoneme(cell))) return true;
        continue;
      }
      if (!cols) continue;
      if (hasHeadWord(splitRow(lines[i])[cols.word] || "")) return true;
    }
  }
  return false;
}

module.exports = { parseDeck, tableColumns, scanTables, hasDeckCards };

},
"text": function (module, exports, require) {
// 纯文本工具: Markdown 表格行切分、单元格清洗、HTML 转义、音频 slug。不依赖 Obsidian, test.js 直接调用。

function splitRow(line) {
  let s = line.trim();
  if (s.startsWith("|")) s = s.slice(1);
  if (s.endsWith("|") && !s.endsWith("\\|")) s = s.slice(0, -1);
  const cells = [];
  let cur = "";
  for (let i = 0; i < s.length; i++) {
    if (s[i] === "\\" && s[i + 1] === "|") { cur += "|"; i++; continue; }
    if (s[i] === "|") { cells.push(cur.trim()); cur = ""; continue; }
    cur += s[i];
  }
  cells.push(cur.trim());
  return cells;
}

const isSeparator = (line) => /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(line || "");
const isTableLine = (line) => Boolean(line) && line.trim().startsWith("|");
const stripComments = (s) => s.replace(/<!--[\s\S]*?-->/g, "");
const brToNewline = (s) => s.replace(/<br\s*\/?>/gi, "\n");
const stripTags = (s) => s.replace(/<[^>]*>/g, "");
const decodeEntities = (s) => s
  .replace(/&emsp;|&ensp;|&nbsp;/g, " ")
  .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, "\"").replace(/&#39;/g, "'").replace(/&#124;/g, "|")
  .replace(/&amp;/g, "&");
const escapeHtml = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const isPhonetic = (s) => /^\/[^/]+\/$/.test(s.trim());

/** 单元格 → 纯文本: 去注释、标签、实体与 ** / == 标记。 */
const plain = (s) => decodeEntities(stripTags(stripComments(s))).replace(/\*\*|==/g, "").replace(/\\_/g, "_").trim();

/** 单元格 → 多行文本 (保留 <br> 换行与 ==标记==, 去其余标签)。 */
const multiline = (s) => decodeEntities(stripTags(brToNewline(stripComments(s)))).replace(/\\_/g, "_");

// 释义行开头的词性标签, 单独成列显示
const POS_RE = /^((?:n|v|vb|vt|vi|adj|adv|prep|conj|pron|int|det|num|abbr|exclam|art|aux|modal|phr|prefix|suffix|comb)\.)\s*/;

/**
 * 找出单行释义中每个语义方向(括号外 `;` 分隔)的第一个释义(括号外 `,` 之前)的起止区间。
 * 单义项行同样高亮其第一个释义。
 */
function senseLeadRanges(text, skipPos = false) {
  let start = 0;
  if (skipPos) {
    const m = text.match(POS_RE);
    if (m) start = m[0].length;
  }
  const ranges = [];
  let depth = 0;
  let segStart = start, firstComma = -1;
  const flush = (end) => {
    const cut = firstComma >= 0 ? firstComma : end;
    let a = segStart, b = cut;
    while (a < b && /\s/.test(text[a])) a++;
    while (b > a && /\s/.test(text[b - 1])) b--;
    if (b > a) ranges.push([a, b]);
  };
  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (ch === "(" || ch === "（") { depth++; continue; }
    if ((ch === ")" || ch === "）") && depth > 0) { depth--; continue; }
    if (depth > 0) continue;
    if (ch === "," && firstComma < 0) firstComma = i;
    else if (ch === ";") {
      flush(i);
      segStart = i + 1;
      firstComma = -1;
    }
  }
  flush(text.length);
  return ranges;
}

// 本篇最佳释义标记: 源码写 **...** (旧写法 ==...== 兼容)。
const SENSE_MARK = /(\*\*|==)(.+?)\1/;

// 一行释义按括号外的 ; / ； 切成义项。
function splitSenses(body) {
  const out = [];
  let depth = 0, start = 0;
  for (let i = 0; i < body.length; i++) {
    const ch = body[i];
    if (ch === "(" || ch === "（") depth++;
    else if ((ch === ")" || ch === "）") && depth > 0) depth--;
    else if ((ch === ";" || ch === "；") && depth === 0) { out.push(body.slice(start, i)); start = i + 1; }
  }
  out.push(body.slice(start));
  return out.map((x) => x.trim()).filter(Boolean);
}

/**
 * 渲染层: 最佳释义所在词性行提到最前, 它所在的整个义项 (含括号补充) 排到词性之后第一位, 保持加粗;
 * 其余词性行按原序, 词性之间的空行逐行保留。源码不变, 没有标记时原样返回。
 * 与 highlight-decompose 的 frontContextSense 同一规则。
 */
function frontBestSense(text) {
  const lines = [];
  let blank = false;
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (!line) { blank = lines.length > 0; continue; }
    lines.push({ line, gap: blank });
    blank = false;
  }
  const hit = lines.findIndex((l) => SENSE_MARK.test(l.line));
  if (hit < 0) return text;
  const reorderLine = (line) => {
    if (!SENSE_MARK.test(line)) return line;
    const pos = line.match(POS_RE)?.[0] ?? "";
    const senses = splitSenses(line.slice(pos.length));
    const marked = [];
    const rest = [];
    for (const s of senses) {
      if (SENSE_MARK.test(s)) marked.push(s.replace(/==(.+?)==/g, "**$1**"));
      else rest.push(s);
    }
    return pos + [...marked, ...rest].join("; ");
  };
  const { line, gap } = lines[hit];
  const front = { line: reorderLine(line), gap: false };
  const rest = lines.filter((_, i) => i !== hit).map((l) => ({ ...l, line: reorderLine(l.line) }));
  if (hit > 0) rest[0] = { ...rest[0], gap };
  return [front, ...rest].map((l, i) => (i && l.gap ? "\n" : "") + l.line).join("\n");
}

/**
 * 释义 → HTML: 每行一条, 行首词性 (n. / adj. ...) 放在左侧一列, 释义在右侧左对齐,
 * 折行时对齐到释义起点; **最佳释义** 排到最前并加粗; 每个方向的第一个释义高亮着色; 空行 = 词性之间留一点空。
 */
function meaningHtml(text, { highlightLeads = true } = {}) {
  text = frontBestSense(text);
  const formatBody = (body) => {
    const tokens = [];
    let plain = "", offset = 0;
    for (const match of body.matchAll(/(\*\*|==)(.+?)\1/g)) {
      if (match.index > offset) {
        const part = body.slice(offset, match.index);
        tokens.push({ mark: false, text: part, start: plain.length, end: plain.length + part.length });
        plain += part;
      }
      const inner = match[2];
      tokens.push({ mark: true, text: inner, start: plain.length, end: plain.length + inner.length });
      plain += inner;
      offset = match.index + match[0].length;
    }
    if (offset < body.length) {
      const part = body.slice(offset);
      tokens.push({ mark: false, text: part, start: plain.length, end: plain.length + part.length });
      plain += part;
    }
    const ranges = highlightLeads ? senseLeadRanges(plain, false) : [];
    const renderText = (part, start, end) => {
      if (!ranges.length) return escapeHtml(part);
      let out = "", pos = 0;
      for (const [a, b] of ranges) {
        const s = Math.max(a, start), e = Math.min(b, end);
        if (e <= s) continue;
        const ls = s - start, le = e - start;
        if (ls > pos) out += escapeHtml(part.slice(pos, ls));
        out += `<span class="mc-sense-lead">${escapeHtml(part.slice(ls, le))}</span>`;
        pos = le;
      }
      if (pos < part.length) out += escapeHtml(part.slice(pos));
      return out;
    };
    return tokens.map((t) => {
      const inner = renderText(t.text, t.start, t.end);
      return t.mark ? `<strong class="mc-best">${inner}</strong>` : inner;
    }).join("");
  };
  const out = [];
  let gap = false;
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (!line) { gap = out.length > 0; continue; }
    const cls = gap ? "mc-sense is-gap" : "mc-sense";
    gap = false;
    const m = line.match(POS_RE);
    out.push(m
      ? `<div class="${cls}"><span class="mc-pos">${escapeHtml(m[1])}</span><span class="mc-def">${formatBody(line.slice(m[0].length))}</span></div>`
      : `<div class="${cls} is-plain"><span class="mc-def">${formatBody(line)}</span></div>`);
  }
  return out.join("");
}

/**
 * 英意 → HTML: 两栏网格, 左栏词性(只有该词性的第一条主义项才有, 其余留空), 右栏义项文字,
 * 这样同一词性下的多条主义项文字起点对齐; 「•」子义项在右栏缩进一档。输入是 parseMeaning() 之后的文本。
 * 若提供例句 (按行与英意一一对应), 每条义项正下方紧跟对应例句。
 */
const EN_POS = /^((?:n|v|vb|vt|vi|adj|adv|prep|conj|pron|int|det|num|abbr|exclam|prefix|suffix|phr)\.)\s+/;

function normPosTag(pos) {
  const p = (pos || "").toLowerCase().trim();
  return p === "vt." || p === "vi." || p === "vb." ? "v." : p;
}

function verbTagToZhPos(enBody) {
  const m = (enBody || "").match(/^\[([^\]]+)\]/);
  if (!m) return "v.";
  const t = m[1].replace(/\s+/g, "");
  if (t === "I,T" || t === "T,I") return "vb.";
  if (t === "I") return "vi.";
  if (t === "T" || t.startsWith("T+")) return "vt.";
  return "v.";
}

/**
 * 与 frontBestSense 同步重排「英意」与「例句」: 按中文释义里的 **...** / ==...== 位置,
 * 将命中的词性组提到最前, 并将组内命中的义项及其对应例句排到该词性第一位, 同时返回每行是否命中(用于加粗)。
 */
function frontBestEnglish(meaning, english, sentences = "") {
  if (!meaning || !english || !SENSE_MARK.test(meaning)) return { english, sentences, marked: [] };
  const zhGroups = meaning.split("\n").map((l) => l.trim()).filter(Boolean).map((line) => {
    const pos = line.match(POS_RE)?.[1] ?? "";
    const body = pos ? line.slice(pos.length).trim() : line;
    const flags = splitSenses(body).map((s) => SENSE_MARK.test(s));
    return { rawPos: pos.toLowerCase().trim(), pos: normPosTag(pos), flags, hasMark: flags.some(Boolean) };
  });
  const hitZh = zhGroups.findIndex((g) => g.hasMark);
  if (hitZh < 0) return { english, sentences, marked: [] };

  const enLines = english.split("\n").map((l) => l.trim()).filter(Boolean);
  const hasEx = Boolean(sentences && sentences.trim());
  const exLines = hasEx ? sentences.split("\n").map((l) => l.trim()) : [];
  const enGroups = [];
  enLines.forEach((line, idx) => {
    const m = line.match(EN_POS);
    const exRaw = hasEx ? (exLines[idx] || "").replace(EN_POS, "").trim() : "";
    const item = { enBody: m ? line.slice(m[0].length) : line, exBody: exRaw, marked: false };
    if (m || !enGroups.length) {
      enGroups.push({ pos: m ? m[1] : "", normPos: normPosTag(m ? m[1] : ""), items: [item] });
    } else {
      enGroups[enGroups.length - 1].items.push(item);
    }
  });
  if (!enGroups.length) return { english, sentences, marked: [] };

  const pairPosMatch = zhGroups.length === enGroups.length
    && zhGroups.every((zg, i) => !zg.pos || !enGroups[i].normPos || zg.pos === enGroups[i].normPos);
  let hitEn = pairPosMatch ? hitZh : enGroups.findIndex((g) => g.normPos && g.normPos === zhGroups[hitZh].pos);
  if (hitEn < 0 && hitZh < enGroups.length) hitEn = hitZh;

  const markGroupItems = (group, idx) => {
    if (group.normPos === "v.") {
      const zhVerbGroups = zhGroups.filter((z) => z.pos === "v.");
      const hasVerbTags = group.items.some((it) => /^\[(?:I|T|L)\b/.test(it.enBody));
      if (hasVerbTags && zhVerbGroups.length && zhVerbGroups.some((z) => z.rawPos !== "v.")) {
        const subMap = {};
        for (const zg of zhVerbGroups) {
          const key = zg.rawPos || "v.";
          subMap[key] = (subMap[key] || []).concat(zg.flags);
        }
        const subIdx = {};
        return group.items.map((it) => {
          const subPos = verbTagToZhPos(it.enBody);
          const k = subIdx[subPos] || 0;
          subIdx[subPos] = k + 1;
          return { ...it, marked: Boolean(subMap[subPos]?.[k]) };
        });
      }
      if (zhVerbGroups.length) {
        const merged = zhVerbGroups.flatMap((z) => z.flags);
        return group.items.map((it, k) => ({ ...it, marked: Boolean(merged[k]) }));
      }
    }
    const zg = pairPosMatch ? zhGroups[idx] : (idx === hitEn ? zhGroups[hitZh] : zhGroups.find((z) => z.pos && z.pos === group.normPos));
    return group.items.map((it, k) => ({ ...it, marked: Boolean(zg?.flags?.[k]) }));
  };

  const reorderedGroups = enGroups.map((g, idx) => {
    const tagged = markGroupItems(g, idx);
    const markedItems = tagged.filter((it) => it.marked);
    const restItems = tagged.filter((it) => !it.marked);
    return { ...g, items: markedItems.length ? [...markedItems, ...restItems] : tagged };
  });
  const ordered = hitEn >= 0
    ? [reorderedGroups[hitEn], ...reorderedGroups.filter((_, idx) => idx !== hitEn)]
    : reorderedGroups;

  const outEn = [];
  const outEx = [];
  const outMarked = [];
  for (const g of ordered) {
    g.items.forEach((item, idx) => {
      const prefix = idx === 0 && g.pos ? `${g.pos} ` : "";
      outEn.push(prefix + item.enBody);
      if (hasEx) outEx.push(prefix + (item.exBody || "-"));
      outMarked.push(Boolean(item.marked));
    });
  }
  return { english: outEn.join("\n"), sentences: hasEx ? outEx.join("\n") : "", marked: outMarked };
}

function englishHtml(text, sentences = "", meaning = "") {
  let marked = [];
  if (meaning) {
    const ordered = frontBestEnglish(meaning, text, sentences);
    text = ordered.english;
    sentences = ordered.sentences;
    marked = ordered.marked || [];
  }
  const exLines = sentences ? sentences.split("\n").map((l) => l.trim()) : [];
  const rows = [];
  const enLines = text.split("\n").map((l) => l.trim()).filter(Boolean);
  enLines.forEach((line, idx) => {
    const isMarked = Boolean(marked[idx]);
    if (/^•/.test(line)) {
      const inner = escapeHtml(line.replace(/^•\s*/, ""));
      const content = isMarked ? `<strong class="mc-best">${inner}</strong>` : inner;
      rows.push(`<span class="mc-en-pos"></span><div class="mc-en is-sub">${content}</div>`);
    } else {
      const m = line.match(EN_POS);
      const pos = m ? escapeHtml(m[1]) : "";
      const body = escapeHtml(m ? line.slice(m[0].length) : line);
      const content = isMarked ? `<strong class="mc-best">${body}</strong>` : body;
      rows.push(`<span class="mc-en-pos is-main">${pos}</span><div class="mc-en is-main">${content}</div>`);
    }
    const rawEx = (exLines[idx] || "").replace(EN_POS, "").trim();
    if (rawEx && rawEx !== "-" && rawEx !== "—") {
      const items = rawEx.split(/;\s+/).map((s) => s.trim()).filter(Boolean);
      if (items.length) {
        const exHtml = items.map((s) => `<div class="mc-en-ex-item">${escapeHtml(s)}</div>`).join("");
        rows.push(`<span class="mc-en-pos"></span><div class="mc-en-ex">${exHtml}</div>`);
      }
    }
  });
  return `<div class="mc-en-grid">${rows.join("")}</div>`;
}

/** 意群 → HTML: **靶心词** 加粗, 多条意群各占一行。 */
function phraseHtml(text) {
  return text.split("\n").map((l) => l.trim()).filter(Boolean)
    .map((l) => `<div class="mc-phrase-line">${escapeHtml(l).replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")}</div>`)
    .join("");
}

/** Base「例子」列只取词头, 保留词形与顺序, 词性及后面的释义留在原文中。 */
function exampleWords(text = "") {
  const words = [], seen = new Set();
  const pos = /\s+(?:n|v|vb|vt|vi|adj|adv|prep|conj|pron|int|det|num|abbr|exclam|art|aux|modal|phr)\.\s*/;
  for (const raw of multiline(text).split("\n")) {
    const line = plain(raw);
    if (!line) continue;
    const match = line.match(pos);
    if (!match && !/^[A-Za-z][A-Za-z0-9'’ .-]*$/.test(line)) continue;
    const word = (match ? line.slice(0, match.index) : line).trim();
    if (!word || seen.has(word.toLowerCase())) continue;
    seen.add(word.toLowerCase());
    words.push(word);
  }
  return words;
}

/**
 * 按「括号段结束」切分构词行: "rad, ras(根: 刮), -ity(性质)" → ["rad, ras(根: 刮)", "-ity(性质)"]。
 * 只在 ")" 之后断开, 词根变体 "muscl, muscul(...)" 里的逗号不会被切开。
 */
function splitParts(line) {
  const parts = [];
  let depth = 0;
  let cur = "";
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === "(") depth++;
    if (ch === ")") depth = Math.max(0, depth - 1);
    cur += ch;
    if (ch === ")" && depth === 0 && /^\s*(?:,|$)/.test(line.slice(i + 1))
        && !/^[a-z]+$/i.test(memoryPart(cur.trim()).meaning)) {
      parts.push(cur.replace(/^[,\s]+/, "").trim()); cur = "";
    }
  }
  const rest = cur.replace(/^[,\s]+/, "").trim();
  if (rest) parts.push(rest);
  return parts;
}

/**
 * 记忆 → HTML。构词行 (`out(词: 向外), cry(词: 喊叫)`) 拆成一枚枚成分: 片段加粗, 括号释义灰色;
 * 其余行 (核心意象 / 引申解释) 作正文。输入是 parseMeaning() 之后的文本。
 */
function memoryParts(line) {
  const parts = /^[A-Za-z(\-]/.test(line) && line.includes("(") ? splitParts(line) : null;
  const ok = (p) => /\(.*\)$/.test(p) || /^-?[a-z]{1,3}-?$/.test(p);
  return parts && parts.every(ok) && parts.some((p) => p.includes("(")) ? parts : null;
}

/** 最后一组外层括号才是释义, 保留 my(o) 等词根自带的可选字母。 */
function memoryPart(part) {
  let depth = 0;
  if (part.endsWith(")")) {
    for (let i = part.length - 1; i >= 0; i--) {
      if (part[i] === ")") depth++;
      if (part[i] === "(" && --depth === 0) {
        return { word: part.slice(0, i).trim(), meaning: part.slice(i + 1, -1) };
      }
    }
  }
  return { word: part, meaning: "" };
}

/** 记忆列分为构词说明与核心意象, 不把无构词的首行误当拆解。 */
function splitMemory(text = "") {
  const decomposition = [], memory = [];
  for (const line of text.split("\n").map((l) => l.trim()).filter(Boolean)) {
    const bare = line.replace(/\*\*/g, "");
    const formation = memoryParts(bare)
      || /^由\s*.+(?:混合构成|截短形成)$/.test(line)
      || /^[A-Za-z].*的首字母缩写$/.test(line);
    (formation ? decomposition : memory).push(formation ? bare : line);
  }
  return { decomposition: decomposition.join("\n"), memory: memory.join("\n") };
}

function memoryHtml(text) {
  return text.split("\n").map((l) => l.trim()).filter(Boolean)
    .map((line) => `<div class="mc-mem-line">${escapeHtml(line)}</div>`).join("");
}

/** 与 tts-audio-engine 的 to_slug() 及 Memory App 的 MTDeckAudioIndex.slug 逐条一致。 */
function toSlug(str) {
  if (!str) return "";
  return str.normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .toLowerCase().trim()
    .replace(/[*=_~`#]/g, "")
    .replace(/['’`]/g, "_")
    .replace(/\s+/g, "_")
    .replace(/[^\w\-]/g, "_")
    .replace(/_+/g, "_")
    .replace(/^_|_$/g, "");
}

/** someone's 类短语的录音按 someone_s 命名, 两种都试。 */
function slugVariants(text) {
  const s = toSlug(text);
  if (!s) return [];
  const out = [s];
  if (s.includes("_s_") || s.endsWith("_s")) out.push(s.replace(/_s_/g, "_someone_s_").replace(/_s$/g, "_someone_s"));
  return out;
}

/** 听写判分用: 忽略大小写, 忽略空格与连字符的差别 (well known = well-known), 弯引号当直引号。 */
const spellKey = (s) => (s || "")
  .replace(/[\u2018\u2019]/g, "'").replace(/[\u201C\u201D]/g, '"')
  .replace(/[\s\-\u2010-\u2014]+/g, "").toLowerCase();

const baseName = (path) => (path || "").split("/").pop().replace(/\.md$/i, "");
const folderOf = (path) => (path || "").split("/").slice(0, -1).join(" / ");

module.exports = {
  splitRow, isSeparator, isTableLine, stripComments, brToNewline, stripTags, decodeEntities,
  escapeHtml, isPhonetic, plain, multiline, frontBestSense, frontBestEnglish, meaningHtml, englishHtml, phraseHtml, exampleWords, memoryHtml, splitMemory, splitParts, memoryPart, toSlug, slugVariants, baseName, folderOf, spellKey,
};

},
"score": function (module, exports, require) {
// 评分: 单词、短语及 Base 词根词缀表末尾的「评分」列, 0–5 分。源码词头不写 ==。
// 其余笔记没有评分列, 只能看分不能打分。
// 纯文本函数, 不依赖 Obsidian, test.js 直接测; 写盘由 CardView 通过 vault.process 调用 rewriteRow。
//
// 标记规则与 highlight-decompose 的 marks.js 保持一致:
//   单词表: 整格 **word** / ==word== / **==word==** 都算高亮, 改写时统一成 ==word== 或去掉标记;
//   短语库 (03. phrase): 用户的 **加粗** 原样保留, 只增删外层 ==。

const SCORE_HEADER = "评分";
const SCORE_MAX = 5;

const clampScore = (n) => Math.min(SCORE_MAX, Math.max(0, Math.round(Number(n) || 0)));
const isPhraseLibrary = (path) => (path || "").replace(/^a\. language\//, "").startsWith("03. phrase/");

/** 与 highlight-decompose marks.js 的 splitMarks 相同。preserveBold: 短语库的 ** 是用户标记, 不算高亮。 */
function splitMarks(text, preserveBold = false) {
  // 听力集中表词头末尾可能挂着隐藏的来源标签, 它不属于词头, 必须留在 == 外面
  const metadata = text.match(/\s*<span\b[^>]*\bclass="hd-listening-source"[^>]*><\/span>\s*$/)?.[0] || "";
  if (metadata) text = text.slice(0, -metadata.length);
  let lead = text.match(/^\s*/)[0];
  let trail = text.slice(lead.length).match(/\s*$/)[0];
  let core = text.slice(lead.length, text.length - trail.length);
  let level = 0;
  for (;;) {
    const m = ["**", "=="].find((mk) => core.length > 4 && core.startsWith(mk) && core.endsWith(mk));
    if (!m) break;
    const inner = core.slice(2, -2);
    if (inner[0] === m[0] || inner[inner.length - 1] === m[0] || inner.includes(m)) break;
    core = inner;
    if (preserveBold && m === "**") { lead += m; trail = m + trail; } else level = 1;
  }
  return { lead, core, trail: trail + metadata, level };
}

/** 一行表格里每个单元格在原文中的 [start, end) 位置 (不含竖线), 跳过转义竖线 \| 。 */
function cellSpans(line) {
  const pipes = [];
  for (let i = 0; i < line.length; i++) {
    if (line[i] === "|" && line[i - 1] !== "\\") pipes.push(i);
  }
  const spans = [];
  for (let k = 0; k + 1 < pipes.length; k++) spans.push([pipes[k] + 1, pipes[k + 1]]);
  return spans;
}

/** 词头格只改第一行 (`word<br>/音标/` 的音标原样保留)。 */
function rewriteHead(cell, highlighted, preserveBold = false) {
  const br = cell.search(/<br\s*\/?>/i);
  const head = br < 0 ? cell : cell.slice(0, br);
  const rest = br < 0 ? "" : cell.slice(br);
  const { lead, core, trail } = splitMarks(head, preserveBold);
  return lead + (highlighted ? `==${core}==` : core) + trail + rest;
}

/**
 * 改写一行: 只改评分格, 词头不写 ==。
 * 其余字符原样保留。
 * @returns 新行; 列数不够时返回 null (调用方据此放弃写盘)
 */
function rewriteRow(line, { scoreCol, score }) {
  const spans = cellSpans(line);
  if (scoreCol >= spans.length) return null;
  const [start, end] = spans[scoreCol];
  return line.slice(0, start) + ` ${clampScore(score)} ` + line.slice(end);
}

module.exports = { SCORE_HEADER, SCORE_MAX, clampScore, isPhraseLibrary, splitMarks, cellSpans, rewriteHead, rewriteRow };

},
"roots": function (module, exports, require) {
// 只把笔记里已有的构词成分与 Base 精确匹配, 不从单词拼写或分组标题推断词根。
const { splitRow, isSeparator, isTableLine, plain, multiline, splitMemory, splitParts, memoryPart } = require("./text");

const { SCOPE_PREFIX } = require("./constants");

const ROOT_BASE_PATH = `${SCOPE_PREFIX}02. word/y.word-root.md`;
const PREFIX_BASE_PATH = `${SCOPE_PREFIX}02. word/x.word-prefix.md`;
const SUFFIX_BASE_PATH = `${SCOPE_PREFIX}02. word/z.word-suffix.md`;
const BASE_SOURCES = [
  { path: ROOT_BASE_PATH, kind: "root" },
  { path: PREFIX_BASE_PATH, kind: "prefix" },
  { path: SUFFIX_BASE_PATH, kind: "suffix" },
];

function rootForms(word) {
  const expand = form => {
    const m = form.match(/\(\p{Script=Latin}+\)/u);
    if (!m) return /^\p{Script=Latin}+$/u.test(form) ? [form.toLowerCase()] : [];
    return ["", m[0].slice(1, -1)].flatMap(value => expand(form.slice(0, m.index) + value + form.slice(m.index + m[0].length)));
  };
  return [...new Set(word.split(/[,/]/).flatMap(form => expand(form.trim().replace(/^-+|-+$/g, ""))))];
}

/** 词根表首列表头含「词根」; 前缀/后缀文件里每张带「释义」列的表都是词缀表 (总表没有释义列, 自然跳过)。 */
function createRootIndex(markdown, kind = "root", index = new Map()) {
  const lines = markdown.split(/\r?\n/);
  let inCode = false;
  for (let i = 0; i < lines.length; i++) {
    if (/^\s*```/.test(lines[i])) { inCode = !inCode; continue; }
    if (inCode || !isTableLine(lines[i]) || !isSeparator(lines[i + 1])) continue;
    const header = splitRow(lines[i]).map(plain);
    const meaningCol = header.indexOf("释义");
    const isRootTable = meaningCol >= 0 && (kind !== "root" || header[0].includes("词根"));
    i++;
    while (isTableLine(lines[i + 1])) {
      const cells = splitRow(lines[++i]);
      if (!isRootTable) continue;
      const word = plain(cells[0] || "");
      const meaning = multiline(cells[meaningCol] || "").replace(/\*\*|==/g, "").trim();
      if (!word || !meaning) continue;
      const root = { word, meaning, kind };
      for (const form of rootForms(word)) {
        const key = `${kind}:${form}`;
        const entries = index.get(key) || [];
        if (!entries.some(entry => entry.word === word && entry.meaning === meaning)) entries.push(root);
        index.set(key, entries);
      }
    }
  }
  return index;
}

const LINK_ONLY_RE = /连接(?:元音|字母|成分)|双写/;
const LINK_MEANING_RE = /连接(?:元音|字母|成分)|双写|所有格|复数/;
const isConnector = ({ word, meaning }) => !word || /词:/.test(meaning || "") || LINK_MEANING_RE.test(meaning || "") || /→/.test(word);
const isDashed = ({ word }) => word.startsWith("-") || word.endsWith("-");

/**
 * 画线规则: 拆解行里不带连字符、也不是连接成分的成分都画 (前缀 pre-、后缀 -ion 不画)。
 * 只看拆解行本身, 不比对 Base; 只有一个成分且不带连字符 (没有真正拆开) 的行不画。
 * 返回与 parts 等长的数组, 画线的给 {word, meaning, kind}, 其余 null。
 */
function pickRoots(parts) {
  if (parts.length === 1 && !isDashed(parts[0])) return [null];
  return parts.map(part => (isConnector(part) || isDashed(part) || /-/.test(part.word) || !rootForms(part.word).length
    ? null : { word: part.word, meaning: part.meaning || "", kind: "root" }));
}

/** 为非末段生成常见英语接缀拼写变体 (去尾 e、-le 省 le、y→i/省 y、双写尾辅音), 精确拼写优先。 */
function partCandidates(forms, isLast) {
  const out = [];
  const seen = new Set();
  const add = (form, cost) => {
    if (!form || seen.has(form)) return;
    seen.add(form);
    out.push({ form, cost });
  };
  for (const form of forms) add(form, 0);
  if (!isLast) {
    for (const form of forms) {
      if (form.length >= 2 && form.endsWith("e")) add(form.slice(0, -1), 1);
      if (form.length >= 3 && form.endsWith("le")) add(form.slice(0, -2), 1);
      if (form.length >= 2 && form.endsWith("y")) {
        add(form.slice(0, -1) + "i", 1);
        add(form.slice(0, -1), 1);
      }
      if (form.length >= 2 && /[bcdfglmnprstz]$/.test(form)) add(form + form.slice(-1), 1);
    }
  }
  return out;
}

/** 必须按已有拆解完整拼回单词, 才能标出位置; 不靠子串搜索猜词根。
 *  精确拼写优先 (cost=0), 失败时按常见英语拼写规则回退: 跳过连字符/空格、去哑音 e、y→i、双写辅音、相邻共用 1 字母、末尾哑音 e。 */
function alignParts(word, parts) {
  const lower = word.toLowerCase();
  const rawOptions = parts.map(part => rootForms(part.word.split("→").pop().replace(/^-+|-+$/g, "")));
  const options = rawOptions.map((forms, i) => partCandidates(forms, i === parts.length - 1));
  let best = null;
  let bestCost = Infinity;

  const walk = (i, offset, spans, cost) => {
    if (cost >= bestCost) return;
    while (offset < lower.length && /[\s\-’']/.test(lower[offset])) offset++;
    if (i === parts.length) {
      if (offset === lower.length) {
        best = spans;
        bestCost = cost;
      } else if (offset === lower.length - 1 && lower[offset] === "e" && cost + 1 < bestCost) {
        best = spans;
        bestCost = cost + 1;
      }
      return;
    }
    const nextForms = i < parts.length - 1 ? options[i + 1] : null;
    for (const { form, cost: stepCost } of options[i]) {
      if (lower.startsWith(form, offset)) {
        walk(i + 1, offset + form.length, [...spans, { start: offset, end: offset + form.length }], cost + stepCost);
      }
      if (nextForms && form.length >= 2 && lower.startsWith(form.slice(0, -1), offset)) {
        const shared = form.slice(-1);
        if (nextForms.some(nf => nf.form.startsWith(shared))) {
          walk(i + 1, offset + form.length - 1, [...spans, { start: offset, end: offset + form.length - 1 }], cost + stepCost + 2);
        }
      }
    }
  };
  walk(0, 0, [], 0);
  return best;
}

function resolveRootHints(memory, word, index) {
  const roots = [], rootRanges = [];
  if (!memory) return { roots, rootRanges };
  const { decomposition } = splitMemory(memory);
  for (const line of decomposition.split("\n")) {
    const parts = splitParts(line).map(memoryPart);
    const matched = pickRoots(parts);
    for (const root of matched.filter(Boolean)) {
      if (!roots.some(entry => entry.word === root.word && entry.meaning === root.meaning)) roots.push(root);
    }
    const spans = alignParts(word, parts);
    if (spans && !rootRanges.length && parts.length > 1) {
      // 每个成分 (词根、前缀、后缀、连接成分) 都画线, 各自一段范围; 词根的 rootIndex 指向 roots, 其余为 -1
      for (let i = 0; i < spans.length; i++) {
        const span = spans[i], root = matched[i];
        let end = span.end, next = i + 1;
        if (root) {
          const forms = rootForms(root.word);
          // hem + o 等连接成分, 仅当拼成 Base 已有的 hemo 形式时并入同色范围。
          for (let j = i + 1; j < parts.length && LINK_MEANING_RE.test(parts[j].meaning || ""); j++) {
            const combined = word.slice(span.start, spans[j].end).toLowerCase();
            if (!forms.some(form => form.startsWith(combined))) break;
            if (forms.includes(combined)) { end = spans[j].end; next = j + 1; }
          }
        }
        const rootIndex = root ? roots.findIndex(entry => entry.word === root.word && entry.meaning === root.meaning) : -1;
        const part = parts[i];
        const kind = LINK_ONLY_RE.test(part.meaning || "") ? "link"
          : part.word.startsWith("-") ? "suffix"
          : part.word.endsWith("-") ? "prefix"
          : LINK_MEANING_RE.test(part.meaning || "") ? "link"
          : "root";
        rootRanges.push({ start: span.start, end, rootIndex, kind });
        i = next - 1;
      }
    }
  }
  return { roots, rootRanges };
}

module.exports = { ROOT_BASE_PATH, BASE_SOURCES, createRootIndex, resolveRootHints, pickRoots };

},
"multiDeck": function (module, exports, require) {
// 多篇文章合集工具: 路径归一化、持久化键编解码、展示标题与按文章范围分组。纯函数, 不依赖 Obsidian。

const { baseName, folderOf } = require("./text");

const MULTI_PREFIX = "multi:\n";
const FILE_SCOPE_PREFIX = "file:";
const WORD_HEADER_RE = /单词|答案词|考点词/;
const CHUNK_HEADER_RE = /短语|词块|语块|^表达$|待整理|对象|动作|修饰|关系|句型/;

const isMultiDeckKey = (key) => typeof key === "string" && key.startsWith(MULTI_PREFIX);
const isFileScope = (key) => typeof key === "string" && key.startsWith(FILE_SCOPE_PREFIX);
const fileScopeKey = (path) => `${FILE_SCOPE_PREFIX}${path}`;

/** 归一化为去重后的路径数组, 保持首次出现顺序。接受单路径、multi 键或路径数组。 */
function normalizeDeckPaths(input) {
  let raw = [];
  if (Array.isArray(input)) raw = input;
  else if (isMultiDeckKey(input)) raw = input.slice(MULTI_PREFIX.length).split("\n");
  else if (typeof input === "string" && input) raw = [input];
  const seen = new Set();
  const out = [];
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const p = item.trim();
    if (!p || seen.has(p)) continue;
    seen.add(p);
    out.push(p);
  }
  return out;
}

/** 持久化键: 单篇保持原路径 (完全兼容旧数据), 多篇排序后编码确保 [A,B] 与 [B,A] 共享偏好与进度。 */
function encodeDeckKey(paths) {
  const list = normalizeDeckPaths(paths);
  if (list.length <= 1) return list[0] || "";
  const sorted = list.slice().sort((a, b) => a.localeCompare(b));
  return `${MULTI_PREFIX}${sorted.join("\n")}`;
}

function decodeDeckKey(key) {
  return normalizeDeckPaths(key);
}

/** 笔记改名时同步迁移单篇键或多篇合集键。 */
function renameDeckKey(key, from, to) {
  if (!key || !from || !to) return key;
  if (key === from) return to;
  if (!isMultiDeckKey(key)) return key;
  const paths = decodeDeckKey(key);
  if (!paths.includes(from)) return key;
  return encodeDeckKey(paths.map((p) => (p === from ? to : p)));
}

function deckDisplayTitle(paths) {
  const list = normalizeDeckPaths(paths);
  if (!list.length) return "单词卡";
  if (list.length === 1) return baseName(list[0]);
  return "合集";
}

/** 按来源文章统计卡片数量, 保持文章在合集中的顺序。 */
function fileScopes(cards) {
  const groups = new Map();
  for (const card of cards) {
    const path = card.sourcePath || "";
    if (!path) continue;
    if (!groups.has(path)) {
      groups.set(path, {
        key: fileScopeKey(path),
        path,
        label: baseName(path),
        folder: folderOf(path),
        count: 0,
      });
    }
    groups.get(path).count++;
  }
  return [...groups.values()];
}

/** 卡片大类: 单词表归一为 "word", 语块/短语/对象/动作/修饰/句型等归一为 "chunk", 其余归为 "other"。 */
function cardKind(card) {
  const header = (card && card.tableHeader) || "";
  if (WORD_HEADER_RE.test(header)) return "word";
  if (CHUNK_HEADER_RE.test(header)) return "chunk";
  return "other";
}

/**
 * 多篇合集去重: 同大类 (单词/语块) 下拼写相同的词头 (忽略大小写与首尾空白) 只保留一张。
 * 保留评分更高的一张, 同分保留首次出现; 位置保持首次出现顺序。
 */
function dedupeCards(cards) {
  const out = [];
  const indexByKey = new Map();
  for (const card of cards || []) {
    const word = typeof card?.word === "string" ? card.word.trim().toLowerCase() : "";
    if (!word || card.grid) {
      out.push(card);
      continue;
    }
    const key = `${cardKind(card)}\0${word}`;
    if (!indexByKey.has(key)) {
      indexByKey.set(key, out.length);
      out.push(card);
    } else {
      const idx = indexByKey.get(key);
      if ((card.score || 0) > (out[idx].score || 0)) out[idx] = card;
    }
  }
  return out;
}

/** 统计一组卡片中的单词数、语块数与总数。 */
function countCardKinds(cards) {
  let words = 0;
  let chunks = 0;
  for (const card of cards || []) {
    const kind = cardKind(card);
    if (kind === "word") words++;
    else if (kind === "chunk") chunks++;
  }
  return { words, chunks, total: (cards || []).length };
}

function formatMergeTitle({ words, chunks, total }) {
  if (words > 0 && chunks > 0) return `合并文章 (${words} 词 · ${chunks} 语块)`;
  if (words > 0) return `合并文章 (${words} 词)`;
  if (chunks > 0) return `合并文章 (${chunks} 语块)`;
  if (total > 0) return `合并文章 (${total} 张)`;
  return "合并文章";
}

module.exports = {
  MULTI_PREFIX,
  FILE_SCOPE_PREFIX,
  isMultiDeckKey,
  isFileScope,
  fileScopeKey,
  normalizeDeckPaths,
  encodeDeckKey,
  decodeDeckKey,
  renameDeckKey,
  deckDisplayTitle,
  fileScopes,
  cardKind,
  dedupeCards,
  countCardKinds,
  formatMergeTitle,
};

},
"store": function (module, exports, require) {
// 持久化: 插件 data.json。每个卡组 (笔记路径) 一份学习偏好, 另有全局发音开关与最近卡组。
// 写入合并 600ms 再落盘, 卸载时立即落盘。

const { DEFAULT_PREFS, RECENT_LIMIT, AUTO_CARD_CATEGORIES, TOP_LINE_MODES, DEFAULT_TOP_LINE } = require("./constants");
const { renameDeckKey } = require("./multiDeck");

class PrefsStore {
  constructor(plugin, data) {
    this.plugin = plugin;
    this.data = Object.assign({ speech: false, lastDeck: "", recent: [], decks: {} }, data || {});
    if (!Array.isArray(this.data.recent)) this.data.recent = [];
    this.data.autoCards = Object.fromEntries(AUTO_CARD_CATEGORIES.map(({ key }) => [key, this.data.autoCards?.[key] !== false]));
    this.timer = null;
    // 一次性迁移: 清掉旧版存下的播放顺序, 让所有卡组回到默认的智能播放。
    if ((this.data.prefsVersion || 0) < 2) {
      for (const prefs of Object.values(this.data.decks || {})) delete prefs.order;
      this.data.prefsVersion = 2;
      this.save();
    }
  }

  static async load(plugin) {
    return new PrefsStore(plugin, await plugin.loadData());
  }

  deck(path) {
    return Object.assign({}, DEFAULT_PREFS, this.data.decks[path] || {});
  }

  setDeck(path, patch) {
    if (!path || !patch) return;
    const prev = this.data.decks[path] || {};
    const changed = Object.entries(patch).some(([k, v]) => JSON.stringify(prev[k]) !== JSON.stringify(v));
    if (!changed) return;
    this.data.decks[path] = Object.assign({}, prev, patch);
    this.save();
  }

  get speech() { return Boolean(this.data.speech); }
  set speech(value) { this.data.speech = Boolean(value); this.save(); }

  get memoryHints() { return this.data.memoryHints !== false; }
  set memoryHints(value) { this.data.memoryHints = Boolean(value); this.save(); }

  get showPhonetic() { return this.data.showPhonetic !== false; }
  set showPhonetic(value) { this.data.showPhonetic = Boolean(value); this.save(); }

  get topLine() { return TOP_LINE_MODES[this.data.topLine] ? this.data.topLine : DEFAULT_TOP_LINE; }
  set topLine(value) {
    if (!TOP_LINE_MODES[value]) return;
    this.data.topLine = value;
    this.save();
  }

  autoCardsEnabled(category) { return this.data.autoCards[category] === true; }

  setAutoCards(category, value) {
    if (!AUTO_CARD_CATEGORIES.some(({ key }) => key === category)) return;
    this.data.autoCards[category] = Boolean(value);
    this.save();
  }

  shouldAutoOpen(path) {
    const category = AUTO_CARD_CATEGORIES.find(({ roots }) => roots.some(root => path.startsWith(root)));
    return Boolean(category && this.autoCardsEnabled(category.key));
  }

  get lastDeck() { return this.data.lastDeck; }
  get recent() { return this.data.recent.slice(); }

  touch(path) {
    const nextRecent = [path, ...this.data.recent.filter((p) => p !== path)].slice(0, RECENT_LIMIT);
    if (this.data.lastDeck === path && this.data.recent.length === nextRecent.length
      && this.data.recent.every((p, i) => p === nextRecent[i])) return;
    this.data.lastDeck = path;
    this.data.recent = nextRecent;
    this.save();
  }

  rename(from, to) {
    let changed = false;
    const decks = this.data.decks || {};
    for (const key of Object.keys(decks)) {
      const next = renameDeckKey(key, from, to);
      if (next !== key) {
        decks[next] = decks[key];
        delete decks[key];
        changed = true;
      }
    }
    const nextLast = renameDeckKey(this.data.lastDeck, from, to);
    if (nextLast !== this.data.lastDeck) {
      this.data.lastDeck = nextLast;
      changed = true;
    }
    const seen = new Set();
    const nextRecent = [];
    for (const item of this.data.recent) {
      const mapped = renameDeckKey(item, from, to);
      if (mapped !== item) changed = true;
      if (mapped && !seen.has(mapped)) {
        seen.add(mapped);
        nextRecent.push(mapped);
      }
    }
    if (changed || nextRecent.length !== this.data.recent.length) {
      this.data.recent = nextRecent;
      this.save();
    }
  }

  forget(path) {
    this.data.recent = this.data.recent.filter((p) => p !== path);
    this.save();
  }

  save() {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.flush(), 600);
  }

  flush() {
    clearTimeout(this.timer);
    this.timer = null;
    return this.plugin.saveData(this.data);
  }
}

module.exports = { PrefsStore };

},
"settings": function (module, exports, require) {
const { PluginSettingTab, Setting } = require("obsidian");
const { AUTO_CARD_CATEGORIES, TOP_LINE_MODES } = require("./constants");

class MemoryCardsSettingTab extends PluginSettingTab {
  constructor(app, plugin) {
    super(app, plugin);
    this.plugin = plugin;
  }

  display() {
    this.containerEl.empty();
    new Setting(this.containerEl).setName("卡片显示").setHeading();
    new Setting(this.containerEl)
      .setName("词根提示")
      .addToggle(toggle => toggle
        .setValue(this.plugin.store.memoryHints)
        .onChange(async value => {
          this.plugin.setMemoryHints(value);
          await this.plugin.store.flush();
        }));
    new Setting(this.containerEl)
      .setName("显示音标")
      .setDesc("在单词卡片分隔线处显示音标")
      .addToggle(toggle => toggle
        .setValue(this.plugin.store.showPhonetic)
        .onChange(async value => {
          this.plugin.setShowPhonetic(value);
          await this.plugin.store.flush();
        }));
    new Setting(this.containerEl)
      .setName("第一行显示")
      .setDesc("卡片第一行显示单词或语块 (语块即意群)")
      .addDropdown(dropdown => dropdown
        .addOptions(TOP_LINE_MODES)
        .setValue(this.plugin.store.topLine)
        .onChange(async value => {
          this.plugin.setTopLine(value);
          await this.plugin.store.flush();
        }));
    for (const { key, label } of AUTO_CARD_CATEGORIES) {
      new Setting(this.containerEl).setName(label).setHeading();
      new Setting(this.containerEl)
        .setName("自动展示卡片")
        .addToggle(toggle => toggle
          .setValue(this.plugin.store.autoCardsEnabled(key))
          .onChange(async value => {
            this.plugin.store.setAutoCards(key, value);
            await this.plugin.store.flush();
          }));
    }
  }
}

module.exports = { MemoryCardsSettingTab };

},
"audio": function (module, exports, require) {
// 录音: 只播放 20. resource/<笔记路径>/audio/ 里已有的文件。缺失或损坏就跳过, 不合成语音, 不朗读释义。
// 目录清单每个卡组只列一次 (vault.adapter.list, 桌面与手机都可用), 之后的查找全在内存里。

const { SCOPE_PREFIX, AUDIO_ROOT, AUDIO_EXTENSIONS, LISTENING_CENTRAL, AUDIO_ITEM_TIMEOUT } = require("./constants");
const { slugVariants } = require("./text");

const key = (name) => name.normalize("NFC").toLowerCase();

class AudioLibrary {
  constructor(app) {
    this.app = app;
    this.listings = new Map(); // dir -> Promise<Map<小写文件名, vault 路径>>
  }

  clear() { this.listings.clear(); }

  list(dir) {
    if (!this.listings.has(dir)) this.listings.set(dir, this.readDir(dir));
    return this.listings.get(dir);
  }

  async readDir(dir) {
    const files = new Map();
    try {
      const adapter = this.app.vault.adapter;
      if (!(await adapter.exists(dir))) return files;
      for (const path of (await adapter.list(dir)).files) {
        const name = path.split("/").pop();
        if (AUDIO_EXTENSIONS.some((ext) => name.toLowerCase().endsWith(ext))) files.set(key(name), path);
      }
    } catch (e) { /* 读不到就当没有音频 */ }
    return files;
  }

  /** 笔记路径 → 音频目录。集中听力词块按行来源; 阅读笔记额外试去掉 (Cxx-Test x-Passage x) 的标题。 */
  directoriesFor(deckPath, card) {
    const owner = (card && card.sourcePath) || deckPath;
    let note = owner;
    if (card.source) note = card.source;
    else if (LISTENING_CENTRAL.test(owner) && card.h1 && card.h1 !== "音义词块") note = `05. listening/${card.h1}.md`;
    const rel = note.replace(new RegExp(`^${SCOPE_PREFIX.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`), "").replace(/\.md$/i, "");
    const dirs = [`${AUDIO_ROOT}/${rel}/audio`];
    if (/^(06\. reading|10\. practice\/reading|11\. passages)\//.test(rel)) {
      const clean = rel.replace(/\s+\([^/]*\)$/, "");
      if (clean !== rel) dirs.push(`${AUDIO_ROOT}/${clean}/audio`);
    }
    return dirs;
  }

  async find(dirs, text) {
    const raw = (text || "").trim().replace(/^\/+|\/+$/g, "").trim();
    const slugs = slugVariants(text);
    for (const dir of dirs) {
      const files = await this.list(dir);
      if (!files.size) continue;
      if (raw) {
        // 先试原样文件名 (如音标 iː.mp3 / eɪ.mp3 / tʃ.mp3), 避免 toSlug 丢失 IPA 字符后误命中 e.mp3 / t.mp3
        const rawNorm = raw.replace(/ɡ/g, "g").replace(/:/g, "ː");
        const rawCandidates = rawNorm === raw ? [raw] : [raw, rawNorm];
        for (const cand of rawCandidates) {
          for (const ext of AUDIO_EXTENSIONS) {
            const hit = files.get(key(cand + ext));
            if (hit) return hit;
          }
        }
      }
      for (const slug of slugs) {
        // 单词录音优先; 短语词条的录音按 chunk_ 命名, 作为后备
        const bases = [slug, `chunk_${slug}`, `cs_${slug}`];
        for (const base of bases) {
          for (const ext of AUDIO_EXTENSIONS) {
            const hit = files.get(key(base + ext));
            if (hit) return hit;
          }
        }
      }
    }
    return null;
  }

  /** 把复合音标 (如 eɪk / kw / bl) 贪心拆成目录中已有的单音标录音序列。 */
  splitPhonemes(raw, files) {
    const clean = (raw || "").replace(/[ˈˌ()\s]/g, "").replace(/ɡ/g, "g").replace(/:/g, "ː");
    if (!clean) return [];
    const hits = [];
    let pos = 0;
    while (pos < clean.length) {
      let matched = null;
      let step = 0;
      for (const len of [2, 1]) {
        if (pos + len > clean.length) continue;
        const part = clean.slice(pos, pos + len);
        for (const ext of AUDIO_EXTENSIONS) {
          const hit = files.get(key(part + ext));
          if (hit) { matched = hit; step = len; break; }
        }
        if (matched) break;
      }
      if (!matched) return [];
      hits.push(matched);
      pos += step;
    }
    return hits;
  }

  async findMany(dirs, text) {
    const exact = await this.find(dirs, text);
    if (exact) return [exact];
    const raw = (text || "").trim().replace(/^\/+|\/+$/g, "").trim();
    if (!raw) return [];
    for (const dir of dirs) {
      const files = await this.list(dir);
      if (!files.size) continue;
      const parts = this.splitPhonemes(raw, files);
      if (parts.length) return parts;
    }
    return [];
  }

  /** 只播单词本身的录音 (中英反面卡播英文格; 多音标卡依次播放全部音标)。返回可直接给 <audio> 的资源地址, 没有录音时为空数组。 */
  async urlsFor(deckPath, card) {
    const dirs = this.directoriesFor(deckPath, card);
    if (Array.isArray(card.audioItems) && card.audioItems.length) {
      const paths = [];
      for (const item of card.audioItems) {
        const found = await this.findMany(dirs, item);
        for (const p of found) paths.push(p);
      }
      return paths.map((p) => this.app.vault.adapter.getResourcePath(p));
    }
    const path = await this.find(dirs, card.audioText || card.word);
    return path ? [this.app.vault.adapter.getResourcePath(path)] : [];
  }
}

let activePlayer = null;

class Player {
  constructor() {
    this.audio = null;
    this.generation = 0;
    this.abort = null;
  }

  ensureAudio() {
    if (!this.audio) {
      this.audio = new Audio();
      this.audio.preload = "auto";
    }
    return this.audio;
  }

  stop() {
    if (activePlayer === this) activePlayer = null;
    this.generation++;
    if (this.abort) { this.abort(); this.abort = null; }
    if (this.audio) {
      try { this.audio.pause(); } catch (e) { /* ignore */ }
    }
  }

  /** 依次播放; 全部结束 (坏文件跳过) 返回 true, 被 stop() 打断返回 false。 */
  async play(urls) {
    if (activePlayer && activePlayer !== this) activePlayer.stop();
    this.stop();
    if (!urls || !urls.length) return true;
    activePlayer = this;
    const generation = this.generation;
    for (const url of urls) {
      if (generation !== this.generation) return false;
      await this.playOne(url);
    }
    if (activePlayer === this && generation === this.generation) activePlayer = null;
    return generation === this.generation;
  }

  playOne(url) {
    return new Promise((resolve) => {
      const audio = this.ensureAudio();
      let timer = null;
      const finish = () => {
        clearTimeout(timer);
        audio.onended = audio.onerror = null;
        if (this.abort === finish) this.abort = null;
        try { audio.pause(); } catch (e) { /* ignore */ }
        resolve();
      };
      timer = setTimeout(finish, AUDIO_ITEM_TIMEOUT);
      audio.onended = finish;
      audio.onerror = finish;
      this.abort = finish;
      if (audio.src !== url) audio.src = url;
      else audio.currentTime = 0;
      audio.play().catch(finish);
    });
  }
}

module.exports = { AudioLibrary, Player };

},
"ui/icons": function (module, exports, require) {
// 自绘图标: 24 网格, 线宽 1.8, 圆头圆角, 统一视觉重量。只用在控制栏、空状态和 Obsidian 入口按钮; 弹窗不放图标。
// 线条图标用 stroke, 播放/暂停等实心图标在路径上写 fill。
// icon(name) 给插件自己的界面用; registerIcons(addIcon) 注册给 Obsidian (功能区、标题栏按钮)。

const stroke = (width = 1.8) => `fill="none" stroke="currentColor" stroke-width="${width}" stroke-linecap="round" stroke-linejoin="round"`;
const S = stroke();
const F = 'fill="currentColor" stroke="none"';

const ICONS = {
  // 两张错落叠放的卡片: 插件图标
  cards: `<g ${S}><rect x="4" y="7" width="12" height="14" rx="2.6"/><path d="M8.5 4.6A2.6 2.6 0 0 1 10.8 3h6.6A2.6 2.6 0 0 1 20 5.6v10.2a2.6 2.6 0 0 1-1.7 2.4"/></g>`,
  note: `<g ${S}><path d="M13.5 3H7.4A2.4 2.4 0 0 0 5 5.4v13.2A2.4 2.4 0 0 0 7.4 21h9.2a2.4 2.4 0 0 0 2.4-2.4V8.5z"/><path d="M13.5 3v3.6a1.9 1.9 0 0 0 1.9 1.9H19"/><path d="M8.8 13h6.4M8.8 16.6h4"/></g>`,
  // 三层叠放: 合并同级文章 (注册为 mc-layers 避免 iOS 原生栏把 lucide-layers 替换成 SF Symbol square.stack)
  layers: `<g ${S}><path d="M12.83 2.18a2 2 0 0 0-1.66 0L2.6 6.08a1 1 0 0 0 0 1.83l8.58 3.91a2 2 0 0 0 1.66 0l8.58-3.9a1 1 0 0 0 0-1.83z"/><path d="M2 12a1 1 0 0 0 .58.91l8.6 3.91a2 2 0 0 0 1.65 0l8.58-3.9A1 1 0 0 0 22 12"/><path d="M2 17a1 1 0 0 0 .58.91l8.6 3.91a2 2 0 0 0 1.65 0l8.58-3.9A1 1 0 0 0 22 17"/></g>`,
  // 三角形的视觉重心在左侧 1/3 处, 包围盒中心比按钮中心偏右 1 个单位才显得居中
  play: `<path ${F} d="M6.7 5.9v12.2c0 1.2 1.3 1.9 2.3 1.3l9.7-6.1c1-.6 1-2 0-2.6L9 4.6C8 4 6.7 4.7 6.7 5.9z"/>`,
  pause: `<g ${F}><rect x="6.2" y="5" width="4" height="14" rx="1.6"/><rect x="13.8" y="5" width="4" height="14" rx="1.6"/></g>`,
  prev: `<path ${stroke(2)} d="M14.5 5.5 8 12l6.5 6.5"/>`,
  next: `<path ${stroke(2)} d="M9.5 5.5 16 12l-6.5 6.5"/>`,
  loop: `<g ${S}><path d="M4 11.2V10a4 4 0 0 1 4-4h11"/><path d="m16 3 3 3-3 3"/><path d="M20 12.8V14a4 4 0 0 1-4 4H5"/><path d="m8 21-3-3 3-3"/></g>`,
  smart: `<g ${S}><path d="M10.5 4.5 12 9l4.5 1.5L12 12l-1.5 4.5L9 12 4.5 10.5 9 9z"/><path d="M17.5 14.5 18.3 17l2.2.8-2.2.8-.8 2.4-.8-2.4-2.2-.8 2.2-.8z"/></g>`,
  settings: `<g ${S}><circle cx="12" cy="12" r="3"/><path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z"/></g>`,
  empty: `<g ${S}><rect x="4" y="7" width="12" height="14" rx="2.6" stroke-dasharray="2.4 2.6"/><path d="M8.5 4.6A2.6 2.6 0 0 1 10.8 3h6.6A2.6 2.6 0 0 1 20 5.6v10.2a2.6 2.6 0 0 1-1.7 2.4"/></g>`,
};

const SVG_NS = "http://www.w3.org/2000/svg";

function icon(name, cls = "") {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("class", `mc-svg mc-svg-${name}${cls ? ` ${cls}` : ""}`);
  svg.innerHTML = ICONS[name] || "";
  return svg;
}

function setIconEl(el, name) {
  el.querySelectorAll(":scope > svg.mc-svg").forEach((s) => s.remove());
  el.prepend(icon(name));
}

/** Obsidian 的 addIcon 用 0-100 视口; 等比放大 24 网格。 */
function registerIcons(addIcon) {
  for (const name of ["cards", "note", "layers"]) {
    addIcon(`mc-${name}`, `<g transform="scale(4.1667)">${ICONS[name]}</g>`);
  }
}

module.exports = { icon, setIconEl, registerIcons, ICONS };

},
"ui/sheets": function (module, exports, require) {
// 三个弹窗: 播放顺序、设置、切换卡组。全部继承 Sheet, 纯文字, 不放图标。
// 只通过 view 的公开方法改状态, 不直接碰卡片 DOM。

const { Platform, TFile } = require("obsidian");
const { Sheet } = require("./sheet");
const { toggle, rangeField } = require("./components");
const { LIMITS, DECK_ROOTS, SCORE_ORDER_MODES } = require("../constants");
const { parseDeck } = require("../parse");
const { SCORE_MAX } = require("../score");
const { isAnyHeadingScope, decodeHeadingScopes, encodeHeadingScopes } = require("../tableScopes");
const { isMultiDeckKey, decodeDeckKey, encodeDeckKey, deckDisplayTitle, dedupeCards, countCardKinds, formatMergeTitle } = require("../multiDeck");
const { baseName, folderOf } = require("../text");

const seconds = (v) => (v === 0 ? "不停顿" : `${Number(v).toFixed(1)} 秒`);

class OrderSheet extends Sheet {
  constructor(app, view) {
    super(app, { title: "播放顺序", host: view.contentEl });
    this.view = view;
  }

  build(body) {
    const current = this.view.prefs.order;
    const cards = this.view.session.cards || [];
    const choose = (order) => () => { this.view.setOrder(order); this.close(); };

    const byScore = this.group(body, { label: "按评分筛选" });
    for (const mode of SCORE_ORDER_MODES) {
      const count = cards.filter((c) => (c.score || 0) >= mode.minScore).length;
      const range = mode.minScore === SCORE_MAX ? `${mode.minScore} 分` : `${mode.minScore} 分及以上`;
      const selected = current === mode.key;
      this.row(byScore, {
        title: mode.title,
        desc: count > 0 ? `只刷 ${range}的 ${count} 个词` : `还没有 ${range}的词`,
        selected,
        disabled: count === 0 && !selected,
        onClick: choose(mode.key),
      });
    }

    const basic = this.group(body, { label: "全部", footnote: "切换后回到第一张, 并停止自动播放。" });
    this.row(basic, { title: "循环播放", desc: "按笔记顺序", selected: current === "loop", onClick: choose("loop") });
    this.row(basic, {
      title: "智能播放",
      desc: this.view.isMulti ? "单词与语块各自合并, 按评分从高到低" : "每张表各自按评分从高到低",
      selected: current === "smart",
      onClick: choose("smart"),
    });

    const currentScope = this.view.tableKey ?? null;
    if (this.view.isMulti) {
      const files = this.view.files || [];
      if (files.length > 0 || currentScope != null) {
        const chooseScope = (key) => () => { this.close(); this.view.selectScope(key); };
        const byFile = this.group(body, { label: "按文章", footnote: "可只刷合集里的某一篇, 各自记住进度。" });
        const totalCount = (this.view.mergedCards || this.view.allCards || cards).length;
        this.row(byFile, {
          title: "全部合集",
          desc: `${this.view.deckPaths.length} 篇 · 共 ${totalCount} 个词`,
          selected: currentScope == null,
          onClick: chooseScope(null),
        });
        for (const f of files) {
          this.row(byFile, {
            title: f.label,
            desc: `${f.count} 个词`,
            selected: currentScope === f.key,
            onClick: chooseScope(f.key),
          });
        }
      }
      return;
    }

    const headings = this.view.headings || [];
    if (headings.length > 1 || currentScope != null) {
      const byHeading = this.group(body, { label: "按标题", footnote: "不选为全部, 可勾选一个或多个标题。" });
      const allHeadingNames = headings.map((h) => h.heading);
      const selectedHeadings = isAnyHeadingScope(currentScope)
        ? new Set(decodeHeadingScopes(currentScope))
        : new Set();

      if (currentScope != null && !isAnyHeadingScope(currentScope)) {
        const table = (this.view.tables || []).find((t) => t.key === currentScope);
        if (table) {
          this.row(byHeading, {
            title: table.label,
            desc: `当前单表 · ${table.count} 个词`,
            selected: true,
            onClick: () => { this.close(); this.view.selectScope(table.key); },
          });
        }
      }
      for (const h of headings) {
        const checked = selectedHeadings.has(h.heading);
        this.row(byHeading, {
          title: h.label,
          desc: h.tableCount > 1 ? `${h.tableCount} 张表 · ${h.count} 个词` : `${h.count} 个词`,
          selected: checked,
          onClick: async () => {
            const next = new Set(selectedHeadings);
            if (next.has(h.heading)) next.delete(h.heading);
            else next.add(h.heading);
            const ordered = allHeadingNames.filter((name) => next.has(name));
            const nextKey = encodeHeadingScopes(ordered);
            await this.view.selectScope(nextKey);
            if (this.isOpen) this.refresh();
          },
        });
      }
    }
  }
}

/** 设置: 学习方式、显示、播放, 合在一个弹窗里。 */
class SettingsSheet extends Sheet {
  constructor(app, view) {
    super(app, { title: "设置", host: view.contentEl });
    this.view = view;
  }

  build(body) {
    const view = this.view;
    const prefs = view.prefs;
    const reviewOn = prefs.review && !prefs.dictation;

    const study = this.group(body, { label: "学习方式", footnote: "按 ↑ / ↓ 给单词表、短语表的词加减分 (0–5)。" });
    this.row(study, {
      title: "听写模式", desc: "遮住单词与释义, 在卡片旁听音拼写, 只判对错、不改分",
      trailing: toggle({ value: prefs.dictation, onChange: (v) => { view.setDictation(v); this.refresh(); } }).el,
    });
    this.row(study, {
      title: "复习模式", desc: prefs.dictation ? "听写模式下不可用" : "释义延迟淡入, 点卡片提前揭晓",
      disabled: prefs.dictation,
      trailing: toggle({
        value: reviewOn, disabled: prefs.dictation,
        onChange: (v) => { view.setReview(v); this.refresh(); },
      }).el,
    });
    if (reviewOn) {
      this.block(study, rangeField({
        title: "释义渐显延迟", ...LIMITS.revealDelay, value: prefs.revealDelay, format: seconds,
        onInput: (v) => view.setRevealDelay(v),
      }).el);
    }

    const display = this.group(body, { label: "显示" });
    this.row(display, {
      title: "词根提示",
      desc: "显示单词中的词根标记线及旁边的词根释义; 词根、前缀和后缀卡片的对应单词始终显示",
      trailing: toggle({ value: view.store.memoryHints, onChange: (v) => view.plugin.setMemoryHints(v) }).el,
    });
    this.row(display, {
      title: "显示音标",
      desc: "在单词卡片分隔线处显示音标 (听写揭晓前隐藏)",
      trailing: toggle({ value: view.store.showPhonetic, onChange: (v) => view.plugin.setShowPhonetic(v) }).el,
    });

    const play = this.group(body, { label: "播放", footnote: "动画与发音结束后再按此停顿切卡；无录音自动跳过。" });
    this.block(play, rangeField({
      title: reviewOn ? "释义后停顿" : "切卡前停顿", ...LIMITS.interval, value: prefs.interval, format: seconds,
      onInput: (v) => view.setPause(v),
    }).el);
    this.row(play, {
      title: "播放发音",
      trailing: toggle({ value: view.store.speech, onChange: (v) => view.setSpeech(v) }).el,
    });
  }
}

/** 听写刷完一轮的小结: 拼了几个、错了几个, 可以只重刷拼错的。关闭 (完成 / Esc / 点遮罩) = 继续下一轮。 */
class RoundSheet extends Sheet {
  constructor(app, view, { judged, wrong, onDrill }) {
    super(app, { title: "本轮听写", host: view.contentEl });
    Object.assign(this, { judged, wrong, onDrill });
  }

  onOpen() {
    // 焦点从输入框移到弹窗: 回车直接选第一行
    setTimeout(() => {
      if (!this.isOpen) return;
      const first = this.body.querySelector(".mc-row.is-clickable");
      if (first) first.focus();
    }, 30);
  }

  build(body) {
    const { judged, wrong } = this;
    const stats = this.group(body, { label: "结果" });
    this.row(stats, { title: `拼写 ${judged} 个`, desc: wrong ? `拼对 ${judged - wrong} 个, 拼错 ${wrong} 个` : "全部拼对" });
    const next = this.group(body, { label: "接下来" });
    if (wrong) {
      this.row(next, {
        title: `只重刷拼错的 ${wrong} 个`, desc: "刷完回到整副牌",
        onClick: () => { this.drill = true; this.close(); this.onDrill(); },
      });
    }
    this.row(next, { title: "继续下一轮", onClick: () => this.close() });
  }
}

class DeckSheet extends Sheet {
  /** host: 从卡片页打开时传卡片页的内容区, 弹窗在该标签页内居中; 从功能区 / 命令打开时为空, 相对窗口居中。 */
  constructor(app, { store, currentPath = "", currentPaths = null, onChoose, host = null }) {
    super(app, { title: "切换卡组", host });
    this.store = store;
    const initPaths = Array.isArray(currentPaths) && currentPaths.length
      ? currentPaths
      : (currentPath ? decodeDeckKey(currentPath) : []);
    this.currentKey = encodeDeckKey(initPaths);
    this.onChoose = onChoose;
    this.query = "";
  }

  onOpen() {
    // 搜索框放在可滚动区之外, 输入时不被重绘打断
    const search = createDiv("mc-search");
    const input = search.createEl("input", { attr: { type: "search", placeholder: "搜索笔记", spellcheck: "false" } });
    input.addEventListener("input", () => { this.query = input.value; this.refresh(); });
    this.body.before(search);
    if (!Platform.isMobile) setTimeout(() => input.focus(), 30);
  }

  decks() {
    if (!this._decks) {
      this._decks = this.app.vault.getMarkdownFiles()
        .filter((f) => DECK_ROOTS.some((r) => f.path.startsWith(r)))
        .map((f) => f.path)
        .sort((a, b) => a.localeCompare(b, "zh"))
        .map((path) => ({ path, lower: path.toLowerCase(), title: baseName(path), folder: folderOf(path) }));
    }
    return this._decks;
  }

  build(body) {
    const tokens = this.query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const all = this.decks();
    const byPath = new Map(all.map((item) => [item.path, item]));
    const choose = (target) => () => { this.close(); this.onChoose(target); };
    const addRow = (group, item) => this.row(group, {
      title: item.title, desc: item.folder, selected: item.path === this.currentKey, onClick: choose(item.path),
    });

    if (!tokens.length) {
      const recentEntries = [];
      for (const entry of this.store.recent) {
        if (isMultiDeckKey(entry)) {
          const paths = decodeDeckKey(entry).filter((p) => byPath.has(p));
          if (paths.length >= 2) {
            recentEntries.push({
              multi: true,
              key: entry,
              paths,
              title: deckDisplayTitle(paths),
              desc: `合集 · ${paths.map((p) => baseName(p)).slice(0, 3).join(" / ")}${paths.length > 3 ? " …" : ""}`,
            });
          }
        } else if (byPath.has(entry)) {
          recentEntries.push({ multi: false, item: byPath.get(entry) });
        }
      }
      if (recentEntries.length) {
        const group = this.group(body, { label: "最近学习" });
        for (const rec of recentEntries) {
          if (rec.multi) {
            this.row(group, {
              title: rec.title,
              desc: rec.desc,
              selected: rec.key === this.currentKey,
              onClick: choose(rec.paths),
            });
          } else {
            addRow(group, rec.item);
          }
        }
      }
    }

    const matches = tokens.length ? all.filter((item) => tokens.every((t) => item.lower.includes(t))) : all;
    const shown = matches.slice(0, 80);
    const group = this.group(body, {
      label: tokens.length ? `搜索结果 · ${matches.length}` : "全部笔记",
      footnote: matches.length > shown.length ? `还有 ${matches.length - shown.length} 篇, 输入关键词缩小范围。` : "",
    });
    if (!shown.length) this.row(group, { title: "没有匹配的笔记" });
    shown.forEach((item) => addRow(group, item));
  }
}

/** 同层级文章多选合并弹窗: 直接列出同目录文章, 勾选打钩, 标题实时显示单词与语块数, 点右上角「完成」即合并。 */
class MergeSheet extends Sheet {
  constructor(app, view) {
    super(app, { title: "合并文章", host: view.contentEl });
    this.view = view;
    this.anchorPath = view.deckPaths[0] || "";
    this.folder = folderOf(this.anchorPath);
    this.selected = new Set(view.deckPaths);
    this.cardsByPath = new Map(); // path -> Card[]
    // 已加载的文章直接复用内存卡片, 零 IO
    for (const card of view.allCards || []) {
      const p = card.sourcePath || this.anchorPath;
      if (!p) continue;
      if (!this.cardsByPath.has(p)) this.cardsByPath.set(p, []);
      this.cardsByPath.get(p).push(card);
    }
  }

  onOpen() {
    this.updateTitle();
    this.preloadCounts();
  }

  async preloadCounts() {
    const items = this.siblings();
    await Promise.all(items.map(async ({ path }) => {
      if (this.cardsByPath.has(path)) return;
      const file = this.app.vault.getAbstractFileByPath(path);
      if (!(file instanceof TFile)) {
        this.cardsByPath.set(path, []);
        return;
      }
      try {
        const data = await this.app.vault.cachedRead(file);
        if (!this.isOpen) return;
        this.cardsByPath.set(path, parseDeck(data, { path }));
        if (this.selected.has(path)) this.updateTitle();
      } catch (e) {
        this.cardsByPath.set(path, []);
      }
    }));
    if (this.isOpen) this.updateTitle();
  }

  updateTitle() {
    if (!this.titleEl) return;
    const combined = [];
    for (const path of this.selected) {
      const cards = this.cardsByPath.get(path);
      if (cards) combined.push(...cards);
    }
    const list = this.selected.size > 1 ? dedupeCards(combined) : combined;
    this.titleEl.textContent = formatMergeTitle(countCardKinds(list));
  }

  siblings() {
    if (!this._siblings) {
      const targetFolder = this.folder;
      this._siblings = this.app.vault.getMarkdownFiles()
        .filter((f) => folderOf(f.path) === targetFolder)
        .map((f) => f.path)
        .sort((a, b) => a.localeCompare(b, "zh", { numeric: true }))
        .map((path) => ({ path, title: baseName(path) }));
    }
    return this._siblings;
  }

  onDone() {
    if (!this.selected.size) { this.close(); return; }
    const ordered = this.siblings().map((s) => s.path).filter((p) => this.selected.has(p));
    const paths = ordered.length ? ordered : [...this.selected];
    const changed = encodeDeckKey(paths) !== this.view.deckKey;
    this.close();
    if (changed) this.view.loadDeck(paths.length === 1 ? paths[0] : paths);
  }

  build(body) {
    const items = this.siblings();
    const group = this.group(body);
    if (!items.length) {
      this.row(group, { title: "当前目录没有其他文章" });
      return;
    }
    for (const item of items) {
      const checked = this.selected.has(item.path);
      this.row(group, {
        title: item.title,
        selected: checked,
        onClick: () => {
          if (this.selected.has(item.path)) this.selected.delete(item.path);
          else this.selected.add(item.path);
          if (this.closeBtn) this.closeBtn.disabled = this.selected.size === 0;
          this.updateTitle();
          this.refresh();
        },
      });
    }
  }
}

class ScopeSheet extends Sheet {
  constructor(app, view) {
    super(app, { title: "学习范围", host: view.contentEl });
    this.view = view;
  }
  build(body) {
    const view = this.view;
    const group = this.group(body, { label: baseName(view.deckPath), footnote: "每个范围分别记住进度, 评分仍保存在原表中。" });
    const choose = key => () => { this.close(); view.selectScope(key); };
    this.row(group, { title: "整篇笔记", desc: `${view.allCards.length} 张`, selected: view.tableKey == null, onClick: choose(null) });
    for (const table of view.tables) this.row(group, {
      title: table.label, desc: `${table.count} 张`, selected: view.tableKey === table.key, onClick: choose(table.key),
    });
  }
}

/** 删除确认弹窗: 极简提示 + 左右「取消 / 确认」两个按钮。 */
class DeleteConfirmSheet extends Sheet {
  constructor(app, view, { card, onConfirm }) {
    super(app, { title: "删除卡片", host: view.contentEl, showClose: false, sheetClass: "mc-confirm-sheet" });
    this.view = view;
    this.card = card;
    this.onConfirm = onConfirm;
    this.confirmed = false;
  }

  onOpen() {
    setTimeout(() => {
      if (!this.isOpen) return;
      const confirmBtn = this.body.querySelector(".mc-confirm-btn.is-danger");
      if (confirmBtn) confirmBtn.focus();
    }, 30);
  }

  build(body) {
    body.createDiv({ cls: "mc-confirm-msg", text: `确定删除「${this.card.word}」及笔记对应整行？` });
    const actions = body.createDiv("mc-confirm-actions");
    const cancelBtn = actions.createEl("button", { cls: "mc-confirm-btn", text: "取消", attr: { type: "button" } });
    cancelBtn.addEventListener("click", () => this.close());
    const confirmBtn = actions.createEl("button", { cls: "mc-confirm-btn is-danger", text: "确认", attr: { type: "button" } });
    confirmBtn.addEventListener("click", () => {
      this.confirmed = true;
      this.close();
      this.onConfirm();
    });
  }
}

module.exports = { OrderSheet, SettingsSheet, RoundSheet, DeckSheet, MergeSheet, ScopeSheet, DeleteConfirmSheet };

},
"ui/sheet": function (module, exports, require) {
// 统一弹窗: 所有弹出层 (播放顺序、设置、切换卡组) 都继承 Sheet,
// 共用同一套纯文字结构: 顶部标题 + 「完成」, 下面是分组卡片 (组标题 → 行 → 组脚注)。
// 子类只实现 build(body), 状态变化后调用 refresh() 重绘。
//
// 不用 Obsidian 的 Modal: Modal 永远相对整个窗口居中。Sheet 挂在宿主元素 (卡片页的标签页内容区) 里,
// 遮罩只盖住这个标签页, 弹窗相对它居中, 分栏或缩放时跟着走; 没有宿主时退回整个窗口。

class Sheet {
  /** @param {{ title: string, host?: HTMLElement, closeLabel?: string, showClose?: boolean, sheetClass?: string }} opts */
  constructor(app, { title, host = null, closeLabel = "完成", showClose = true, sheetClass = "" }) {
    this.app = app;
    this.sheetTitle = title;
    this.host = host;
    this.closeLabel = closeLabel;
    this.showClose = showClose;
    this.sheetClass = sheetClass;
    this.isOpen = false;
    this.onKeyDown = (e) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      this.close();
    };
  }

  open() {
    const host = this.host || document.body;
    if (host.mcSheet) host.mcSheet.close(); // 同一个宿主同时只开一个弹窗
    host.mcSheet = this;
    this.isOpen = true;

    this.containerEl = host.createDiv({ cls: `mc-sheet-container${this.host ? "" : " is-global"}` });
    // 阻止触摸与指针事件冒泡到 Obsidian 移动端外层抽屉手势, 避免在弹窗内操作滑块或滑动时页面跟着移动
    const stop = (e) => e.stopPropagation();
    for (const evt of ["touchstart", "touchmove", "touchend", "touchcancel", "pointerdown", "pointermove"]) {
      this.containerEl.addEventListener(evt, stop, { passive: true });
    }
    const backdrop = this.containerEl.createDiv("mc-sheet-backdrop");
    backdrop.addEventListener("click", () => this.close());
    this.modalEl = this.containerEl.createDiv({
      cls: `mc-sheet${this.sheetClass ? ` ${this.sheetClass}` : ""}`,
      attr: { role: "dialog", "aria-modal": "true" },
    });
    this.contentEl = this.modalEl;
    window.addEventListener("keydown", this.onKeyDown, true);

    const header = this.contentEl.createDiv("mc-sheet-header");
    this.titleEl = header.createDiv({ cls: "mc-sheet-title", text: this.sheetTitle });
    if (this.showClose) {
      this.closeBtn = header.createEl("button", { cls: "mc-sheet-close", text: this.closeLabel, attr: { type: "button" } });
      this.closeBtn.addEventListener("click", () => this.onDone());
    }

    this.body = this.contentEl.createDiv("mc-sheet-body");
    this.onOpen();
    this.refresh();
  }

  close() {
    if (!this.isOpen) return;
    this.isOpen = false;
    window.removeEventListener("keydown", this.onKeyDown, true);
    const host = this.host || document.body;
    if (host.mcSheet === this) host.mcSheet = null;
    this.containerEl.remove();
    if (this.onClosed) this.onClosed();
  }

  /** 子类可覆盖: 点击右上角「完成」时触发, 默认直接关闭。 */
  onDone() { this.close(); }

  /** 子类可覆盖: 骨架建好、第一次 build 之前调用 (比如加搜索框)。 */
  onOpen() {}

  refresh() {
    const scroll = this.body.scrollTop;
    this.body.empty();
    this.build(this.body);
    this.body.scrollTop = scroll;
  }

  build() { /* 子类实现 */ }

  // ---------- 布局积木 ----------

  /** 分组: 返回组容器, 行都加在里面。 */
  group(parent, { label = "", footnote = "" } = {}) {
    const section = parent.createDiv("mc-section");
    if (label) section.createDiv({ cls: "mc-section-label", text: label });
    const group = section.createDiv("mc-group");
    if (footnote) section.createDiv({ cls: "mc-section-footnote", text: footnote });
    return group;
  }

  /**
   * 一行: 标题 / 说明 [尾部控件]。selected 的行标题换强调色并在右侧显示 ✓。
   * trailing: 控件元素 (开关等); onClick 存在时整行可点。
   */
  row(group, { title, desc = "", trailing = null, onClick = null, disabled = false, selected = false, danger = false }) {
    const row = group.createDiv("mc-row");
    row.toggleClass("is-disabled", disabled);
    row.toggleClass("is-selected", selected);
    row.toggleClass("is-danger", danger);
    const text = row.createDiv("mc-row-text");
    text.createDiv({ cls: "mc-row-title", text: title });
    if (desc) text.createDiv({ cls: "mc-row-desc", text: desc });
    const tail = row.createDiv("mc-row-trailing");
    if (trailing) tail.appendChild(trailing);
    else if (selected) tail.createSpan({ cls: "mc-row-check", text: "✓" });
    if (onClick && !disabled) {
      row.addClass("is-clickable");
      row.setAttr("role", "button");
      row.setAttr("tabindex", "0");
      row.addEventListener("click", onClick);
      row.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onClick(e); } });
    }
    return row;
  }

  /** 整块控件 (分段选择、滑杆) 直接放进组里。 */
  block(group, el) {
    const wrap = group.createDiv("mc-block");
    wrap.appendChild(el);
    return wrap;
  }
}

module.exports = { Sheet };

},
"ui/components": function (module, exports, require) {
// 可复用控件: 开关、滑杆。卡片页进度条与弹窗滑杆共用 paintRange, 拖动时填充色实时跟手。

/** 按当前值刷新滑杆填充 (--mc-fill)。input 事件与代码赋值都要调用。 */
function paintRange(input) {
  const min = Number(input.min) || 0;
  const max = Number(input.max) || 0;
  const pct = max > min ? ((Number(input.value) - min) / (max - min)) * 100 : 0;
  input.style.setProperty("--mc-fill", `${Math.min(100, Math.max(0, pct))}%`);
  return pct;
}

function toggle({ value, disabled = false, onChange }) {
  const el = createEl("button", {
    cls: "mc-switch",
    attr: { type: "button", role: "switch", "aria-checked": String(Boolean(value)) },
  });
  el.createSpan("mc-switch-knob");
  let current = Boolean(value);
  const sync = () => {
    el.toggleClass("is-on", current);
    el.setAttr("aria-checked", String(current));
  };
  sync();
  el.disabled = disabled;
  el.addEventListener("click", (e) => {
    e.stopPropagation();
    if (el.disabled) return;
    current = !current;
    sync();
    onChange(current);
  });
  return { el, set(v) { current = Boolean(v); sync(); } };
}

/** 滑杆字段: 标题 + 数值胶囊 + 滑杆 + 两端刻度。onInput 每次拖动触发, onChange 松手触发。 */
function rangeField({ title, min, max, step, value, format, onInput, onChange }) {
  const el = createDiv("mc-field");
  const head = el.createDiv("mc-field-head");
  head.createDiv({ cls: "mc-field-title", text: title });
  const pill = head.createDiv({ cls: "mc-value-pill", text: format(value) });
  const input = el.createEl("input", {
    cls: "mc-range",
    attr: { type: "range", min: String(min), max: String(max), step: String(step), value: String(value) },
  });
  const scale = el.createDiv("mc-field-scale");
  scale.createSpan({ text: format(min) });
  scale.createSpan({ text: format(max) });
  paintRange(input);

  // 阻止触摸与指针事件冒泡到 Obsidian 移动端外层抽屉手势, 避免拖滑块时整个页面跟着滑动
  const stop = (e) => e.stopPropagation();
  for (const evt of ["touchstart", "touchmove", "touchend", "touchcancel", "pointerdown", "pointermove"]) {
    el.addEventListener(evt, stop, { passive: true });
  }

  input.addEventListener("input", () => {
    const v = Math.round(Number(input.value) / step) * step;
    paintRange(input);
    pill.setText(format(v));
    onInput && onInput(v);
  });
  input.addEventListener("change", () => onChange && onChange(Number(input.value)));
  return { el, input };
}

module.exports = { paintRange, toggle, rangeField };

},
"tableScopes": function (module, exports, require) {
const { scanTables } = require("./parse");
const { FILE_SCOPE_PREFIX, isFileScope } = require("./multiDeck");

const HEADING_PREFIX = "heading:";
const HEADINGS_PREFIX = "headings:";
const headingScopeKey = (heading) => `${HEADING_PREFIX}${heading}`;
const isHeadingScope = (key) => typeof key === "string" && key.startsWith(HEADING_PREFIX);
const isHeadingsScope = (key) => typeof key === "string" && key.startsWith(HEADINGS_PREFIX);
const isAnyHeadingScope = (key) => isHeadingScope(key) || isHeadingsScope(key);

function decodeHeadingScopes(key) {
  if (isHeadingScope(key)) return [key.slice(HEADING_PREFIX.length)];
  if (isHeadingsScope(key)) {
    try {
      const list = JSON.parse(key.slice(HEADINGS_PREFIX.length));
      if (Array.isArray(list)) return list.filter((s) => typeof s === "string" && s);
    } catch { /* ignore */ }
  }
  return [];
}

function encodeHeadingScopes(headings) {
  const unique = [...new Set(headings.filter(Boolean))];
  if (!unique.length) return null;
  if (unique.length === 1) return headingScopeKey(unique[0]);
  return `${HEADINGS_PREFIX}${JSON.stringify(unique)}`;
}

// 表格身份来自标题、首列表头与同名表顺序; 不依赖渲染出的表格数量。
function tableScopes(cards) {
  const groups = new Map();
  for (const card of cards) {
    if (!groups.has(card.tableKey)) groups.set(card.tableKey, {
      key: card.tableKey, heading: card.tableHeading, header: card.tableHeader,
      line: card.tableStart, end: card.line, count: 0,
    });
    const group = groups.get(card.tableKey);
    group.count++;
    group.end = Math.max(group.end, card.line);
  }
  const tables = [...groups.values()];
  for (const table of tables) {
    const siblings = tables.filter(t => t.heading === table.heading);
    table.label = table.heading || table.header;
    if (table.heading && siblings.length > 1) table.label += ` · ${table.header}`;
    const same = siblings.filter(t => t.header === table.header);
    if (same.length > 1) table.label += ` ${same.indexOf(table) + 1}`;
  }
  return tables;
}

// 按标题合并: 同一标题下的所有表格作为一个卡片组。
function headingScopes(cards) {
  const groups = new Map();
  for (const card of cards) {
    if (!card.tableHeading) continue;
    const key = headingScopeKey(card.tableHeading);
    if (!groups.has(key)) groups.set(key, {
      key,
      heading: card.tableHeading,
      label: card.tableHeading,
      line: card.tableStart,
      end: card.line,
      count: 0,
      tables: new Set(),
    });
    const group = groups.get(key);
    group.count++;
    group.end = Math.max(group.end, card.line);
    if (card.tableKey) group.tables.add(card.tableKey);
  }
  return [...groups.values()].map(({ tables, ...group }) => ({ ...group, tableCount: tables.size }));
}

const scanTableScopes = (markdown, opts) => tableScopes(scanTables(markdown, opts));

function scopeCards(cards, key) {
  if (key == null) return cards;
  if (isFileScope(key)) {
    const path = key.slice(FILE_SCOPE_PREFIX.length);
    return cards.filter(c => c.sourcePath === path);
  }
  if (isHeadingScope(key)) {
    const heading = key.slice(HEADING_PREFIX.length);
    return cards.filter(c => c.tableHeading === heading);
  }
  if (isHeadingsScope(key)) {
    const set = new Set(decodeHeadingScopes(key));
    return cards.filter(c => set.has(c.tableHeading));
  }
  return cards.filter(c => c.tableKey === key);
}

module.exports = {
  tableScopes,
  headingScopes,
  headingScopeKey,
  isHeadingScope,
  isHeadingsScope,
  isAnyHeadingScope,
  decodeHeadingScopes,
  encodeHeadingScopes,
  scanTableScopes,
  scopeCards,
};

},
"noteTables": function (module, exports, require) {
const { Platform, setIcon } = require("obsidian");
const { DECK_ROOTS } = require("./constants");
const { scanTableScopes } = require("./tableScopes");

const inDeckRoots = (path) => DECK_ROOTS.some((r) => (path || "").startsWith(r));

const EDIT_DEBOUNCE = 180;

function hasTableMutation(records) {
  for (const r of records) {
    for (const n of r.addedNodes) {
      if (n.nodeType !== 1 || n.classList?.contains('mc-table-study')) continue;
      if (n.tagName === 'TABLE' || n.querySelector?.('table')) return true;
    }
    for (const n of r.removedNodes) {
      if (n.nodeType !== 1 || n.classList?.contains('mc-table-study')) continue;
      if (n.tagName === 'TABLE' || n.querySelector?.('table')) return true;
    }
  }
  return false;
}

// 单表入口挂在第一列表头, 按钮不参与编辑, 不修改笔记源码; 移动端无悬停不注入。
function registerNoteTables(plugin) {
  if (Platform?.isMobile) return;
  const contexts = new WeakMap();
  const cache = new WeakMap();
  const dirtyViews = new WeakSet();
  const observed = new WeakSet();
  const observers = [];
  const buttons = new Set();
  let frame = null;
  let editTimer = null;
  let scanAllViews = true;

  const schedule = (view = null) => {
    if (view) dirtyViews.add(view);
    else scanAllViews = true;
    if (frame === null) frame = requestAnimationFrame(refresh);
  };
  const scheduleEdit = () => {
    clearTimeout(editTimer);
    editTimer = setTimeout(() => schedule(), EDIT_DEBOUNCE);
  };

  const observeSource = (view) => {
    const src = view.contentEl.querySelector('.markdown-source-view');
    if (!src || observed.has(src)) return;
    observed.add(src);
    const observer = new MutationObserver((records) => {
      if (!view.file || !inDeckRoots(view.file.path)) return;
      if (hasTableMutation(records)) schedule(view);
    });
    observer.observe(src, { childList: true, subtree: true });
    observers.push(observer);
  };

  const refresh = () => {
    frame = null;
    const all = scanAllViews;
    scanAllViews = false;
    for (const button of buttons) if (!button.isConnected) buttons.delete(button);
    for (const leaf of plugin.app.workspace.getLeavesOfType('markdown')) {
      const view = leaf.view;
      if (!view.file || !view.contentEl.isConnected || (!view.contentEl.offsetWidth && !view.contentEl.offsetHeight)) continue;
      const isDirty = all || dirtyViews.has(view);
      dirtyViews.delete(view);
      if (!isDirty) continue;
      if (!inDeckRoots(view.file.path)) {
        for (const table of view.contentEl.querySelectorAll('.markdown-preview-view table, .markdown-source-view table')) {
          if (table.mcStudyButton) { table.mcStudyButton.remove(); delete table.mcStudyButton; }
        }
        continue;
      }
      observeSource(view);

      const docObj = view.editor?.cm?.state?.doc || null;
      let cached = cache.get(view);
      let tablesChanged = false;
      if (!cached || (docObj ? cached.docObj !== docObj : cached.text !== (view.editor?.getValue() ?? view.data ?? ''))) {
        const text = docObj ? docObj.toString() : (view.editor?.getValue() ?? view.data ?? '');
        if (!cached || cached.text !== text || cached.path !== view.file.path) {
          cached = { docObj, text, path: view.file.path, tables: scanTableScopes(text, { path: view.file.path }) };
          tablesChanged = true;
        } else {
          cached.docObj = docObj;
        }
        cache.set(view, cached);
      } else if (cached.path !== view.file.path) {
        cached.path = view.file.path;
        tablesChanged = true;
      }

      if (!cached.tables.length && !tablesChanged) continue;
      if (!tablesChanged && !all && !view.contentEl.querySelector('table:not(:has(.mc-table-study))')) continue;

      for (const table of view.contentEl.querySelectorAll('.markdown-preview-view table, .markdown-source-view table')) {
        let button = table.mcStudyButton;
        if (button && !button.isConnected) { delete table.mcStudyButton; button = null; }
        if (button && !tablesChanged) continue;

        let line = null;
        try {
          if (table.closest('.markdown-source-view') && view.editor?.cm) {
            const cm = view.editor.cm;
            line = cm.state.doc.lineAt(cm.posAtDOM(table)).number - 1;
          } else {
            const ctx = contexts.get(table);
            line = ctx?.getSectionInfo(table)?.lineStart ?? null;
          }
        } catch (_) { /* 未完成挂载的表格等下一次刷新。 */ }
        const scope = line == null ? null : cached.tables.find(t => line >= t.line && line <= t.end);
        if (!scope) { if (button) { button.remove(); delete table.mcStudyButton; } continue; }
        const host = table.querySelector('thead tr, tr')?.firstElementChild;
        if (!host) continue;
        if (button && button.parentElement !== host) { button.remove(); button = null; }
        if (!button) {
          host.classList.add('mc-table-host');
          button = host.createEl('button', { cls: 'mc-table-study', attr: { type: 'button', contenteditable: 'false' } });
          setIcon(button, 'mc-cards');
          button.addEventListener('pointerdown', e => { e.preventDefault(); e.stopPropagation(); });
          button.addEventListener('click', e => {
            e.preventDefault(); e.stopPropagation();
            plugin.openDeck(button.mcPath, leaf, button.mcKey);
          });
          table.mcStudyButton = button;
          buttons.add(button);
        }
        button.mcPath = view.file.path;
        button.mcKey = scope.key;
        const label = `学习 ${scope.label} · ${scope.count} 张`;
        if (button.getAttribute('aria-label') !== label) button.setAttribute('aria-label', label);
      }
    }
  };

  plugin.registerMarkdownPostProcessor((el, ctx) => {
    const tables = el.querySelectorAll('table');
    if (!tables.length) return;
    tables.forEach(table => contexts.set(table, ctx));
    schedule();
  });
  plugin.registerEvent(plugin.app.workspace.on('layout-change', schedule));
  plugin.registerEvent(plugin.app.workspace.on('active-leaf-change', schedule));
  plugin.registerEvent(plugin.app.workspace.on('file-open', schedule));
  plugin.registerEvent(plugin.app.workspace.on('editor-change', scheduleEdit));
  plugin.app.workspace.onLayoutReady(schedule);
  schedule();
  plugin.register(() => {
    for (const observer of observers) observer.disconnect();
    observers.length = 0;
    clearTimeout(editTimer);
    if (frame !== null) cancelAnimationFrame(frame);
    buttons.forEach(button => button.remove());
    document.querySelectorAll('.mc-table-host').forEach(el => el.classList.remove('mc-table-host'));
    document.querySelectorAll('table').forEach(table => { delete table.mcStudyButton; });
  });
}
module.exports = { registerNoteTables };

},
"view/CardView": function (module, exports, require) {
// 卡片页: 把 StudySession (牌堆) 与各个界面组件装配起来, 是唯一同时知道它们的地方。
// 对弹窗公开 setXxx() 一组方法, 弹窗只调这些方法, 不碰 DOM。

const { ItemView, TFile, Notice } = require("obsidian");
const { VIEW_TYPE, MOTION, WORD_HINT_MOTION } = require("../constants");
const { parseDeck } = require("../parse");
const { removeCardRow } = require("../delete");
const { makeBookmark, restorePosition, progressPatch } = require("../progress");
const { tableScopes, headingScopes, isHeadingScope, isHeadingsScope, isAnyHeadingScope, decodeHeadingScopes, scopeCards } = require("../tableScopes");
const {
  FILE_SCOPE_PREFIX, isFileScope, fileScopeKey, normalizeDeckPaths, encodeDeckKey, deckDisplayTitle, fileScopes, dedupeCards,
} = require("../multiDeck");
const { baseName, splitRow, plain, spellKey } = require("../text");
const cardKey = (card) => `${card.sourcePath || ""}\u0000${card.table || 0}\u0000${card.word}`;
const { StudySession, scoreMinOf } = require("../session");
const { SCORE_MAX, clampScore, rewriteRow } = require("../score");
const { Player } = require("../audio");
const { icon } = require("../ui/icons");
const { OrderSheet, SettingsSheet, RoundSheet, DeleteConfirmSheet, MergeSheet } = require("../ui/sheets");
const { DetailSheet } = require("../ui/detailSheet");
const { CardFace } = require("./cardFace");
const { ProgressBar } = require("./progress");
const { ControlBar } = require("./controls");
const { bindSwipe } = require("./gestures");
const { Autoplay } = require("./autoplay");
const { DictationPanel } = require("./dictation");

const reduceMotion = () => window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
// ← → 翻页, ↑ ↓ 调整评分, 空格自动播放, 回车揭晓, ⌘ + Delete 删除当前卡片及整行
const KEY_ACTIONS = {
  ArrowLeft: "prev", ArrowRight: "next",
  ArrowUp: "scoreUp", ArrowDown: "scoreDown",
  " ": "play", Enter: "reveal",
};
const SCORE_SAVE_DELAY = 500; // 连续按键合并成一次写盘

function fastHash(str) {
  let h1 = 0xdeadbeef ^ str.length;
  let h2 = 0x41c6ce57 ^ str.length;
  for (let i = 0; i < str.length; i++) {
    const ch = str.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return `${str.length}:${(h1 >>> 0).toString(36)}:${(h2 >>> 0).toString(36)}`;
}

/** 等动画结束, 但最多等 duration + 400ms: 窗口最小化时动画可能迟迟不结束, 不能让翻页卡死。 */
function settle(animation, duration) {
  return Promise.race([
    animation.finished.catch(() => {}),
    new Promise((resolve) => setTimeout(resolve, duration + 400)),
  ]);
}

class CardView extends ItemView {
  constructor(leaf, plugin) {
    super(leaf);
    this.plugin = plugin;
    this.store = plugin.store;
    this.deckPath = "";
    this.deckPaths = [];
    this.deckKey = "";
    this.tableKey = null;
    this.tables = [];
    this.headings = [];
    this.files = [];
    this.allCards = [];
    this.session = new StudySession();
    this.player = new Player();
    this.transitioning = false;
    this.revealTimer = null;
    this.pendingScores = new Map(); // card -> 待写回的分数
    this.scoreSaveTimer = null;
    this.reloadTimer = null;
    this.ownWrites = new Map(); // path -> { hash, mtime } 最近一次评分写盘记录, 跳过重复读盘
    this.ownWriteHash = null;
    this.ownWriteMtime = 0;
    this._headerTitle = "";
    this.loadToken = 0;      // 每次切换卡组自增, 晚到的旧结果直接丢弃
    this.speakToken = 0;     // 每次播音或被暂停自增, 晚到的异步取音频结果直接丢弃
    this.reloadSeq = 0;      // 笔记编辑触发的重读: 只应用比已应用的更新的那一次
    this.appliedSeq = 0;
    this.closed = false;
    this.deleting = false;
    this.round = { judged: 0, wrong: new Set() }; // 听写这一轮: 判了几张, 拼错的词 (cardKey)
    this.autoplay = new Autoplay({
      speak: () => this.speakCurrent(),
      stopSpeech: () => { this.speakToken++; this.player.stop(); },
      delayAfter: (elapsed) => {
        const p = this.prefs;
        const deckHasHints = this.store.memoryHints !== false
          && Boolean(this.session?.cards?.some((c) => c.memory && !c.paired && !c.zhEn));
        const pause = p.interval > 0 ? p.interval : (deckHasHints ? 0.35 : 0);
        if (p.review && !p.dictation) {
          const minAfterReveal = deckHasHints ? WORD_HINT_MOTION.duration / 1000 : 0;
          if (this.face && !this.face.revealed) {
            const reveal = Math.max(0, p.revealDelay - elapsed);
            const hint = Math.max(minAfterReveal, this.face.hintImmediateDurationSec());
            return reveal + hint + pause;
          }
          const rem = this.face ? this.face.hintRemainingSec() : 0;
          const afterReveal = Math.max(0, elapsed - p.revealDelay);
          const baseRem = Math.max(0, minAfterReveal - afterReveal, rem);
          return baseRem + pause;
        }
        const minTotal = deckHasHints ? (WORD_HINT_MOTION.delay + WORD_HINT_MOTION.duration) / 1000 : 0;
        const rem = this.face ? this.face.hintRemainingSec() : 0;
        const baseRem = Math.max(0, minTotal - elapsed, rem);
        return baseRem + pause;
      },
      advance: () => this.move(1),
      onState: (on) => {
        if (on) {
          this.plugin.pauseOtherViews && this.plugin.pauseOtherViews(this);
          const p = this.prefs;
          this.face && this.face.restartWordHints({ immediate: Boolean(p.review && !p.dictation) });
        }
        this.controls && this.controls.setPlaying(on);
      },
    });
    this.plugin.views && this.plugin.views.add(this);
  }

  get isMulti() { return Array.isArray(this.deckPaths) && this.deckPaths.length > 1; }

  currentScope() {
    if (this.tableKey == null) return null;
    if (isFileScope(this.tableKey)) return (this.files || []).find(f => f.key === this.tableKey) || null;
    if (isHeadingScope(this.tableKey)) return (this.headings || []).find(h => h.key === this.tableKey) || null;
    if (isHeadingsScope(this.tableKey)) {
      const selected = new Set(decodeHeadingScopes(this.tableKey));
      const matched = (this.headings || []).filter(h => selected.has(h.heading));
      if (!matched.length) return null;
      return {
        key: this.tableKey,
        label: matched.length === 1 ? matched[0].label : `${matched[0].label} 等 ${matched.length} 项`,
      };
    }
    return (this.tables || []).find(t => t.key === this.tableKey) || null;
  }

  getViewType() { return VIEW_TYPE; }
  getDisplayText() {
    if (!this.deckPaths.length) return "单词卡";
    const name = deckDisplayTitle(this.deckPaths);
    const scope = this.currentScope();
    return scope ? `${name} · ${scope.label}` : name;
  }
  getIcon() { return "mc-cards"; }
  getState() {
    if (this.isMulti) return { files: this.deckPaths.slice(), tableKey: this.tableKey };
    return { file: this.deckPath, tableKey: this.tableKey };
  }

  syncHeaderTitle() {
    const title = this.getDisplayText();
    if (title === this._headerTitle) return;
    this._headerTitle = title;
    const titleEl = this.titleEl || (this.containerEl && this.containerEl.querySelector(".view-header-title"));
    if (titleEl) titleEl.textContent = title;
    this.leaf.updateHeader && this.leaf.updateHeader();
  }

  async setState(state, result) {
    this.ensureBuilt();
    const target = state && Array.isArray(state.files) && state.files.length ? state.files : state?.file;
    if (target) await this.loadDeck(target, state.tableKey ?? null);
    return super.setState(state, result);
  }

  get prefs() { return this.store.deck(this.deckKey); }
  setPrefs(patch) { this.store.setDeck(this.deckKey, patch); }

  // ==================== 生命周期 ====================

  async onOpen() {
    this.ensureBuilt();
    this.backButton = this.addAction("chevron-left", "返回原文", () => this.backToNote());
    this.backButton.addClass("mc-back-action");
    this.backButton.removeAttribute("aria-label");
    this.noteButton = this.addAction("mc-note", "返回笔记", () => this.backToNote());
    this.noteButton.addClass("mc-note-action");
    this.noteButton.removeAttribute("aria-label"); // 不要悬浮提示，仅作非原生移动端兜底
    this.mergeButton = this.addAction("mc-layers", "合并同级文章", () => this.openMergeSheet());
    this.mergeButton.addClass("mc-merge-action");
    this.mergeButton.removeAttribute("aria-label");
    this.deleteButton = this.addAction("trash-2", "删除当前卡片及笔记整行 (⌘⌫)", () => this.deleteCurrentCard());
    this.deleteButton.addClass("mc-delete-action");
    // 桌面端左侧导航区: 返回原文箭头 + 删除键 (替代原先后退/前进按钮)
    const nav = this.containerEl.querySelector(".view-header-nav-buttons");
    if (nav) {
      nav.prepend(this.backButton);
      nav.appendChild(this.deleteButton);
    }
    this.renderChrome();

    this.registerEvent(this.app.vault.on("modify", (file) => {
      if (!this.deckPaths.includes(file.path)) return;
      const own = this.ownWrites.get(file.path);
      if (!this.pendingScores.size && own?.mtime && file.stat?.mtime === own.mtime) return;
      this.scheduleReload();
    }));
    // 偏好的改名迁移由插件统一处理 (卡片页没开时也要迁移), 这里只跟着改自己的路径
    this.registerEvent(this.app.vault.on("rename", (file, oldPath) => {
      const idx = this.deckPaths.indexOf(oldPath);
      if (idx < 0) return;
      this.deckPaths[idx] = file.path;
      this.deckKey = encodeDeckKey(this.deckPaths);
      this.deckPath = this.deckPaths.length === 1 ? this.deckPaths[0] : "";
      if (this.tableKey === fileScopeKey(oldPath)) this.tableKey = fileScopeKey(file.path);
      for (const c of this.allCards) if (c.sourcePath === oldPath) c.sourcePath = file.path;
      for (const c of this.session.cards) if (c.sourcePath === oldPath) c.sourcePath = file.path;
      if (this.ownWrites.has(oldPath)) {
        this.ownWrites.set(file.path, this.ownWrites.get(oldPath));
        this.ownWrites.delete(oldPath);
      }
      this.files = fileScopes(this.allCards);
      this.syncHeaderTitle();
      this.plugin.syncFileExplorer && this.plugin.syncFileExplorer();
    }));
    this.registerEvent(this.app.vault.on("delete", (file) => {
      if (this.deckPaths.includes(file.path)) this.loadDeck(this.deckPaths, this.tableKey);
    }));
    this.registerDomEvent(window, "keydown", (e) => this.onKey(e), true);
  }

  async onClose() {
    // 先停下所有会继续动的东西, 再等评分写盘, 避免关闭途中还在翻页或发声
    this.closed = true;
    const returningToNote = Boolean(this.deckPath) && this.plugin.noteByChoice && this.plugin.noteByChoice.get(this.leaf) === this.deckPath;
    if (!returningToNote && !this.plugin._userDisabled && this.plugin.markCardLeaf) {
      this.plugin.markCardLeaf(this.leaf);
    }
    this.plugin.views && this.plugin.views.delete(this);
    this.loadToken++;
    if (this.contentEl.mcSheet) this.contentEl.mcSheet.close();
    this.autoplay.stop();
    this.player.stop();
    this.clearReveal();
    clearTimeout(this.reloadTimer);
    this.reloadTimer = null;
    this.face && this.face.destroy();
    this.progress && this.progress.destroy();
    this.resizeObserver && this.resizeObserver.disconnect();
    await this.deleteWrite;
    await this.flushScores();
  }

  ensureBuilt() {
    if (this.root) return;
    this.contentEl.empty();
    this.contentEl.addClass("mc-view");
    this.root = this.contentEl.createDiv("mc-root");


    this.stage = this.root.createDiv("mc-stage");
    this.face = new CardFace(this.stage);
    this.emptyEl = this.stage.createDiv("mc-empty");

    // 听写输入框: 在幕布上 (卡片外), 够宽时贴在卡片右侧, 不够宽时排在卡片下面
    this.dict = new DictationPanel(this.root, {
      onSubmit: (typed) => this.submitSpelling(typed),
      onReplay: () => { this.player.stop(); this.speakCurrent(); },
      onTyping: () => this.autoplay.stop(),
      onNav: (direction) => this.step(direction),
      onScore: (delta) => this.adjustScore(delta),
    });

    this.progress = new ProgressBar(this.root, {
      onScrubStart: () => this.autoplay.stop(),
      onCommit: (i) => this.jumpTo(i),
    });
    this.controls = new ControlBar(this.root, {
      order: () => new OrderSheet(this.app, this).open(),
      prev: () => this.step(-1),
      play: () => { if (!this.loading && !this.deleting && (this.autoplay.on || this.session.size > 0)) this.autoplay.toggle(); },
      next: () => this.step(1),
      settings: () => {
        const sheet = new SettingsSheet(this.app, this);
        sheet.onClosed = () => this.focusDict(); // 在设置里打开听写后, 关掉弹窗直接可以打字
        sheet.open();
      },
    });

    bindSwipe(this.stage, this.face.el, {
      canStart: () => !this.loading && !this.deleting && !this.transitioning && this.session.size > 0,
      onDragStart: () => { this.progress && this.progress.cancel(); this.autoplay.interrupt(); },
      onTap: (target, e) => this.onTap(target, e),
      onCommit: (direction, dx) => this.move(direction, dx),
      onCancel: () => this.autoplay.on && this.autoplay.cycle(),
    });

    // 卡片尺寸随窗口/分栏变化, 单词字号跟着重算
    this.resizeObserver = new ResizeObserver(() => { this.face.fit(); this.placeDict(); });
    this.resizeObserver.observe(this.stage);
    this.resizeObserver.observe(this.contentEl); // 标签页变宽变窄: 输入框在卡片右侧与下方之间切换
  }

  // ==================== 卡组 ====================

  async loadDeck(pathOrPaths, tableKey = null) {
    const token = ++this.loadToken;
    this.loading = true;
    this.progress && this.progress.cancel();
    this.autoplay.stop();
    this.player.stop();
    this.clearReveal();
    try {
      await this.deleteWrite;
      await this.flushScores();
      if (token !== this.loadToken || this.closed) return;
      const paths = normalizeDeckPaths(pathOrPaths);
      const nextKey = encodeDeckKey(paths);
      const changedDeck = nextKey !== this.deckKey;
      this.deckPaths = paths;
      this.deckKey = nextKey;
      this.deckPath = paths.length === 1 ? paths[0] : "";
      this.tableKey = tableKey;
      this.syncHeaderTitle();
      this.plugin.syncFileExplorer && this.plugin.syncFileExplorer();
      this.ownWrites.clear();
      this.ownWriteHash = null;
      this.ownWriteMtime = 0;
      if (changedDeck) this.plugin.audio.clear();
      const existing = paths
        .map((p) => ({ path: p, file: this.app.vault.getAbstractFileByPath(p) }))
        .filter(({ file }) => file instanceof TFile);
      if (!existing.length) {
        if (nextKey) this.store.forget(nextKey);
        this.allCards = [];
        this.mergedCards = [];
        this.tables = [];
        this.headings = [];
        this.files = [];
        this.session.arrange([], this.arrangePrefs());
        this.render();
        return;
      }
      const entries = await Promise.all(
        existing.map(async ({ path, file }) => ({ path, data: await this.app.vault.cachedRead(file) })),
      );
      if (token !== this.loadToken || this.closed) return;
      this.appliedSeq = this.reloadSeq;
      const cards = this.readEntries(entries);
      this.resetRound();
      const prefs = this.prefs;
      const index = tableKey == null ? prefs.progress : (prefs.tableProgress?.[tableKey] || 0);
      const bookmark = tableKey == null ? prefs.bookmark : prefs.tableBookmarks?.[tableKey];
      this.session.arrange(cards, this.arrangePrefs());
      this.session.index = restorePosition(this.session, bookmark, index);
      if (nextKey) this.store.touch(nextKey);
      this.syncHeaderTitle();
      this.render();
    } finally {
      if (token === this.loadToken) {
        this.loading = false;
        this.renderChrome();
      }
    }
  }

  scheduleReload() {
    clearTimeout(this.reloadTimer);
    this.reloadTimer = setTimeout(() => {
      this.reloadTimer = null;
      this.reload();
    }, 180);
  }

  /**
   * 笔记被编辑: 表格结构没变就原地更新卡片内容, 不重排 (一轮刷到一半顺序不能变);
   * 增删了行或改了词头才重排, 并留在同一个词上。外部编辑时先把待写的评分写进去再读。
   */
  async reload({ force = false } = {}) {
    if (this.loading || this.deleting) return;
    const token = this.loadToken;
    const tableKey = this.tableKey;
    const seq = ++this.reloadSeq;
    const deckKey = this.deckKey || this.deckPath;
    const paths = this.deckPaths && this.deckPaths.length ? this.deckPaths.slice() : (this.deckPath ? [this.deckPath] : []);
    if (!this.ownWrites) this.ownWrites = new Map();
    const existing = paths
      .map((p) => ({ path: p, file: this.app.vault.getAbstractFileByPath(p) }))
      .filter(({ file }) => file instanceof TFile);
    if (!existing.length) return;
    const hadPending = this.pendingScores.size > 0;
    if (hadPending) await this.flushScores();
    if (!force && !hadPending && existing.every(({ path, file }) => {
      const own = this.ownWrites.get(path);
      const mtime = own?.mtime || (path === this.deckPath ? this.ownWriteMtime : 0);
      return mtime && file.stat?.mtime === mtime;
    })) return;
    const entries = await Promise.all(
      existing.map(async ({ path, file }) => ({ path, data: await this.app.vault.read(file) })),
    );
    const currentKey = this.deckKey || this.deckPath;
    if (this.closed || this.loading || this.deleting || token !== this.loadToken || tableKey !== this.tableKey || deckKey !== currentKey || seq < this.appliedSeq) return;
    // 内容正好是自己刚写的评分: 卡片已在内存里更新过, 不重排。
    // 先写了待存评分的那次除外: 它读到的内容里还带着外部的编辑, 必须应用。
    if (!force && !hadPending && entries.every(({ path, data }) => {
      const own = this.ownWrites.get(path);
      const hash = own?.hash || (path === this.deckPath ? this.ownWriteHash : null);
      return hash && fastHash(data) === hash;
    })) return;
    this.appliedSeq = seq;
    const cards = this.readEntries(entries);
    // 表格结构没变 (只是评分、高亮、释义等内容变了): 原地更新卡片, 牌堆顺序不动,
    // 新分数等刷完这一轮回到第一张时才参与排序。只有增删行、改词头或当前筛选牌堆为空时才重排。
    if (!this.session.size || !this.session.refresh(cards, this.pendingScores)) {
      const bookmark = makeBookmark(this.session);
      const index = this.session.index;
      this.session.arrange(cards, this.arrangePrefs());
      this.session.index = restorePosition(this.session, bookmark, index);
    }
    this.render({ keepReveal: true });
  }

  readEntries(entries) {
    const all = [];
    for (const { path, data } of entries) {
      const parsed = parseDeck(data, { path });
      for (const card of parsed) card.sourcePath = path;
      all.push(...parsed);
    }
    this.allCards = all;
    if (this.isMulti) {
      this.mergedCards = dedupeCards(all);
      this.tables = [];
      this.headings = [];
      this.files = fileScopes(all);
      return this.tableKey == null ? this.mergedCards : scopeCards(all, this.tableKey);
    }
    this.mergedCards = all;
    this.tables = tableScopes(all);
    this.headings = headingScopes(all);
    this.files = [];
    return scopeCards(all, this.tableKey);
  }

  async selectScope(key) {
    if (key === this.tableKey || this.transitioning) return;
    await this.loadDeck(this.deckPaths, key);
    this.app.workspace.requestSaveLayout();
  }

  saveProgress() {
    const patch = progressPatch(this.prefs, this.tableKey, this.session);
    if (patch) this.setPrefs(patch);
  }

  arrangePrefs() {
    const prefs = this.prefs;
    return this.isMulti && !isFileScope(this.tableKey) ? { ...prefs, groupByKind: true } : prefs;
  }

  rearrange() {
    this.progress && this.progress.cancel();
    this.autoplay.stop();
    this.resetRound();
    this.session.arrange(this.session.cards, this.arrangePrefs(), { index: 0 });
    this.render();
    this.startCardCycle({ speak: false });
  }

  // ==================== 渲染 ====================

  render({ keepReveal = false, deferLayout = true, save = true, deferHints = false } = {}) {
    const card = this.session.card;
    const prefs = this.prefs;
    const wasRevealed = this.face.revealed;
    this.face.el.toggleClass("is-hidden", !card);
    this.stage.toggleClass("is-empty", !card);
    this.emptyEl.toggleClass("is-hidden", Boolean(card));
    if (!card) this.renderEmpty();
    else {
      this.face.setMemoryHints(this.store.memoryHints);
      this.face.setShowPhonetic(this.store.showPhonetic);
      this.face.setTopLine(this.store.topLine);
      this.face.render(card, {
        dictation: prefs.dictation,
        review: prefs.review && !prefs.dictation,
        deferHints: false,
      });
      if (keepReveal && wasRevealed) this.face.reveal();
      if (deferLayout) requestAnimationFrame(() => { this.face.fit(); this.placeDict(); });
      else { this.face.fit(); this.placeDict(); }
      if (save) this.saveProgress();
    }
    this.syncDict(card, keepReveal);
    this.progress.set(this.session.index, this.session.size);
    this.renderChrome();
  }

  renderEmpty() {
    this.emptyEl.empty();
    this.emptyEl.appendChild(icon("empty", "mc-empty-icon"));
    const scoreMin = scoreMinOf(this.prefs.order);
    if (this.session.cards.length > 0 && scoreMin > 0) {
      const range = scoreMin === SCORE_MAX ? `${scoreMin} 分` : `${scoreMin} 分及以上`;
      this.emptyEl.createDiv({ cls: "mc-empty-title", text: `没有 ${range}的词` });
      this.emptyEl.createDiv({ cls: "mc-empty-desc", text: "可切换其他播放模式继续学习" });
      const btn = this.emptyEl.createEl("button", { cls: "mc-empty-btn", text: "切换模式", attr: { type: "button" } });
      btn.addEventListener("click", () => new OrderSheet(this.app, this).open());
      return;
    }
    if (this.tableKey != null && this.allCards.length > 0) {
      const title = isFileScope(this.tableKey)
        ? "该文章已移除或没有可学习的表格"
        : isAnyHeadingScope(this.tableKey)
          ? "所选标题已移除或没有可学习的表格"
          : "这张表已移除或没有可学习的条目";
      const backLabel = this.isMulti ? "切回全部合集" : "切回整篇笔记";
      this.emptyEl.createDiv({ cls: "mc-empty-title", text: title });
      this.emptyEl.createDiv({ cls: "mc-empty-desc", text: `可${backLabel}继续学习` });
      const btn = this.emptyEl.createEl("button", { cls: "mc-empty-btn", text: backLabel, attr: { type: "button" } });
      btn.addEventListener("click", () => this.selectScope(null));
      return;
    }
    const emptyTitle = this.tableKey != null
      ? "这张表已移除或没有可学习的条目"
      : this.deckPaths.length
        ? (this.isMulti ? "所选文章没有可学习的表格" : "这篇笔记没有可学习的表格")
        : "还没有选择卡组";
    this.emptyEl.createDiv({ cls: "mc-empty-title", text: emptyTitle });
    this.emptyEl.createDiv({ cls: "mc-empty-desc", text: "带「释义」列的单词表、短语表都会变成卡片" });
    const btn = this.emptyEl.createEl("button", { cls: "mc-empty-btn", text: "选择卡组", attr: { type: "button" } });
    btn.addEventListener("click", () => this.openDeckSheet());
  }

  renderChrome() {
    const prefs = this.prefs;
    if (this.mergeButton) {
      const disabled = !this.deckPaths.length || this.deleting || this.loading;
      this.mergeButton.setAttribute("aria-disabled", String(disabled));
      this.mergeButton.toggleClass("is-disabled", disabled);
      this.mergeButton.toggleClass("is-active", this.isMulti);
    }
    if (this.deleteButton) {
      const disabled = !this.session.card || Boolean(this.session.card.grid) || this.deleting || this.loading;
      this.deleteButton.setAttribute("aria-disabled", String(disabled));
      this.deleteButton.toggleClass("is-disabled", disabled);
    }
    this.app.nativeChrome?.requestPost?.();
    this.controls.setOrder(prefs.order);
    this.controls.setPlaying(this.autoplay.on);
    this.syncHeaderTitle();
  }

  // ==================== 翻页 ====================

  step(direction) {
    this.autoplay.interrupt();
    this.move(direction);
  }

  async move(direction, fromDx = 0, { skipSummary = false } = {}) {
    if (this.loading || this.deleting || this.transitioning || !this.session.size) return;
    // 听写刷到这一轮最后一张再往后: 先出小结, 关掉小结才进下一轮
    if (!skipSummary && direction > 0 && this.prefs.dictation && this.round.judged > 0 && this.session.index >= this.session.size - 1) {
      this.showRoundSummary();
      return;
    }
    this.transitioning = true;
    this.progress && this.progress.cancel();
    this.speakToken++;
    this.player.stop();
    this.clearReveal();
    this.face.dismissPeek();
    const card = this.face.el;
    const quick = reduceMotion();
    const width = this.stage.clientWidth || 360;
    const inDuration = quick ? 1 : 160;
    const startX = direction * Math.min(width * 0.22, 90);
    let spoke = false;
    try {
      this.session.advance(direction, this.arrangePrefs());
      this.render({ deferLayout: false, save: false, deferHints: true });
      card.style.transform = "";
      card.style.opacity = "";
      const inAnim = card.animate(
        [
          { transform: `translateX(${startX}px)`, opacity: 0.6 },
          { transform: "translateX(0)", opacity: 1 },
        ],
        { duration: inDuration, easing: "cubic-bezier(.22,1,.36,1)" },
      );
      if (!this.closed) {
        spoke = true;
        requestAnimationFrame(() => {
          if (this.closed) return;
          if (this.autoplay.on) this.autoplay.cycle();
          else this.speakCurrent();
        });
      }
      await settle(inAnim, inDuration);
    } finally {
      card.getAnimations().forEach((a) => a.cancel());
      card.style.transform = "";
      card.style.opacity = "";
      this.transitioning = false;
    }
    if (!this.closed) {
      if (!this.session.size) {
        this.autoplay.stop();
      } else {
        this.saveProgress();
        this.scheduleReveal();
        if (!spoke) {
          if (this.autoplay.on) this.autoplay.cycle();
          else this.speakCurrent();
        }
      }
    }
  }

  jumpTo(index) {
    if (this.loading || this.deleting) return;
    this.autoplay.stop();
    const target = this.session.clamp(index);
    if (target === this.session.index) { this.progress.set(target, this.session.size); return; }
    this.player.stop();
    this.session.index = target;
    this.render({ deferHints: true });
    this.startCardCycle();
  }

  /** 卡片上屏之后: 复习揭晓计时, 然后自动播放的下一轮或单次朗读。 */
  startCardCycle({ speak = true } = {}) {
    this.scheduleReveal();
    if (this.autoplay.on) this.autoplay.cycle();
    else if (speak) this.speakCurrent();
  }

  /** 被其他卡片页接管播放时调用: 立刻停止本页自动播放与音频, 并作废进行中的取音频异步任务。 */
  pausePlayback() {
    this.speakToken++;
    this.autoplay.stop();
    this.player.stop();
  }

  async speakCurrent() {
    const card = this.session.card;
    // 听写靠听音拼写 (单词与释义都遮着): 听写模式下不管「发音」开关都朗读
    if (this.closed || !card || !(this.store.speech || this.prefs.dictation)) {
      if (this.face) this.face.releaseWordHints();
      return true;
    }
    const token = ++this.speakToken;
    this.plugin.pauseOtherViews && this.plugin.pauseOtherViews(this);
    const urls = await this.plugin.audio.urlsFor(this.deckPath, card);
    if (this.closed || token !== this.speakToken || card !== this.session.card) return false;
    const finished = await this.player.play(urls);
    if (!this.closed && card === this.session.card && finished) this.face.releaseWordHints();
    return finished;
  }

  // ==================== 揭晓 ====================

  clearReveal() {
    clearTimeout(this.revealTimer);
    this.revealTimer = null;
  }

  scheduleReveal() {
    this.clearReveal();
    const p = this.prefs;
    if (!p.review || p.dictation || this.face.revealed) return;
    this.revealTimer = setTimeout(() => this.face.reveal(), Math.max(p.revealDelay, 0.05) * 1000);
  }

  reveal() {
    // 听写时没拼就揭晓 (点单词 / 回车): 等于没拼出来, 按拼错算
    if (this.prefs.dictation && this.session.card && !this.face.revealed && !this.dict.locked && !this.dict.retrying) {
      this.submitSpelling("");
      return;
    }
    this.clearReveal();
    this.face.reveal();
  }

  // ==================== 听写 ====================

  /** 换了卡就清空输入框; 同一张卡重绘 (笔记被编辑) 时保留已输入的内容与判分结果。 */
  syncDict(card, keep) {
    const on = Boolean(card) && this.prefs.dictation;
    this.dict.show(on);
    if (!on) { this.dictCard = null; return; }
    if (!(keep && card === this.dictCard)) {
      this.dictCard = card;
      this.dict.reset();
      this.focusDict();
    }
    if (!this.dict.locked && !this.dict.retrying) this.hintIfSilent(card);
    this.placeDict();
  }

  /** 这个词没有录音就没法听写: 单词照常遮着, 先把释义亮出来, 改成看义拼词。 */
  async hintIfSilent(card) {
    const urls = await this.plugin.audio.urlsFor(this.deckPath, card);
    if (this.closed || urls.length || card !== this.session.card || !this.prefs.dictation || this.face.revealed) return;
    this.face.hintMeaning();
    this.dict.hint("没有录音 · 看释义拼写");
  }

  resetRound() {
    this.round = { judged: 0, wrong: new Set() };
  }

  /** 一轮刷完: 报告拼了几个、错了几个; 可以只重刷拼错的, 否则关掉弹窗进下一轮。 */
  showRoundSummary() {
    this.autoplay.stop();
    const { judged, wrong } = this.round;
    this.resetRound();
    if (document.activeElement && document.activeElement.blur) document.activeElement.blur(); // 回车别再落进输入框
    const sheet = new RoundSheet(this.app, this, { judged, wrong: wrong.size, onDrill: () => this.drillWrong(wrong) });
    sheet.onClosed = () => { if (!sheet.drill && !this.closed) this.move(1, 0, { skipSummary: true }); };
    sheet.open();
  }

  /** 只重刷拼错的词 (保持当前顺序); 刷到头自动回到整副牌。 */
  drillWrong(keys) {
    const cards = this.session.deck.filter((c) => keys.has(cardKey(c)));
    this.player.stop();
    if (!this.session.drill(cards)) { this.move(1, 0, { skipSummary: true }); return; }
    this.render({ deferHints: true });
    this.startCardCycle();
  }

  placeDict() {
    if (this.dict) this.dict.place({ view: this.contentEl, root: this.root, stage: this.stage, card: this.face.el, word: this.face.wordEl });
  }

  /** 只在自己是当前标签页、没有弹窗挡着、且不是触屏 (免得每张卡都弹键盘) 时自动聚焦。 */
  focusDict() {
    if (this.closed || !this.dict || !this.dict.visible || this.dict.locked) return;
    if (this.app.workspace.getActiveViewOfType(CardView) !== this) return;
    if (document.querySelector(".modal-container, .mc-sheet-container")) return;
    if (window.matchMedia && window.matchMedia("(pointer: coarse)").matches) return;
    this.dict.focus();
  }

  /**
   * 回车提交拼写, 每张卡只判一次, 只判对错、不改分。
   * 拼对后再回车 = 下一张; 拼错后要照着揭晓的卡片再拼对一遍才下一张。
   */
  submitSpelling(typed) {
    const card = this.session.card;
    if (!card || this.loading || this.deleting || this.transitioning) return;
    if (this.dict.locked) { this.step(1); return; }
    const correct = spellKey(typed) === spellKey(card.word);
    if (this.dict.retrying) {
      if (correct) this.step(1);
      else this.dict.shake();
      return;
    }
    this.clearReveal();
    this.face.reveal();
    this.round.judged++;
    if (!correct) this.round.wrong.add(cardKey(card));
    if (correct) this.dict.pass("拼写正确");
    else this.dict.retry(spellKey(typed) ? "拼写错误" : "没拼出来");
  }

  /** 移动端弹出词根拆解、核心意象、意群、同义词与英意详情抽屉; 打开期间暂停自动翻页, 关闭后继续。 */
  openDetail() {
    const card = this.session.card;
    if (!card || this.loading || this.deleting || this.transitioning || !this.face.revealed || !this.face.hasPeek) return;
    if (this.autoplay.on) this.autoplay.interrupt();
    const sheet = new DetailSheet(this.app, this, card);
    sheet.onClosed = () => {
      if (this.autoplay.on && !this.closed) this.autoplay.cycle();
    };
    sheet.open();
  }

  /** 轻点: 复习模式任意处揭晓; 听写模式点单词揭晓; 触屏/移动端中间 30% 打开详情卡片, 左右各 35% 加减分; 桌面端左右加减分。 */
  onTap(target, e) {
    if (this.loading || this.deleting || this.transitioning || !this.session.card) return;
    if (target && this.face.peekEl && this.face.peekEl.contains(target)) return;
    const p = this.prefs;
    if (!this.face.revealed && ((p.review && !p.dictation) || (p.dictation && this.face.isOnMask(target)))) {
      this.reveal();
      return;
    }
    if (e && typeof e.clientX === "number") {
      const rect = this.face.el.getBoundingClientRect();
      const isTouch = e.pointerType !== "mouse" || document.body.classList.contains("is-mobile");
      if (isTouch && rect.width > 0 && this.face.hasPeek) {
        const ratio = (e.clientX - rect.left) / rect.width;
        if (ratio >= 0.35 && ratio <= 0.65) {
          this.openDetail();
          return;
        }
        this.adjustScore(ratio > 0.65 ? 1 : -1);
        return;
      }
      const mid = rect.left + rect.width / 2;
      this.adjustScore(e.clientX >= mid ? 1 : -1);
      return;
    }
    this.face.showScore();
  }

  onKey(e) {
    if (this.deleting || this.loading) return;
    if (this.app.workspace.getActiveViewOfType(CardView) !== this || e.ctrlKey || e.altKey) return;
    // 任何弹窗开着时, 方向键等留给弹窗, 不翻卡也不打分
    if (document.querySelector(".modal-container, .menu, .suggestion-container, .mc-sheet-container")) return;
    const t = e.target;
    if (t && (t.isContentEditable || /^(TEXTAREA|SELECT)$/.test(t.tagName))) return;
    if (t && t.tagName === "INPUT" && !t.hasClass("mc-range")) return;
    const action = e.metaKey
      ? (!e.shiftKey && (e.key === "Backspace" || e.key === "Delete") ? "delete" : null)
      : KEY_ACTIONS[e.key];
    if (!action) return;
    e.preventDefault();
    e.stopPropagation();
    if (e.repeat && (action === "play" || action === "reveal" || action === "delete")) return;
    if (action === "prev") this.step(-1);
    else if (action === "next") this.step(1);
    else if (action === "scoreUp") this.adjustScore(1);
    else if (action === "scoreDown") this.adjustScore(-1);
    else if (action === "play") { if (this.autoplay.on || this.session.size > 0) this.autoplay.toggle(); }
    else if (action === "delete") this.deleteCurrentCard();
    else this.reveal();
  }

  // ==================== 评分 ====================

  /**
   * ↑ / ↓: 分数弹窗未显示时, 第一下只弹出当前分数, 不改分; 弹窗显示期间再按才 ±1 分 (0–5)。
   * 写回笔记合并到最后一次按键之后。
   */
  adjustScore(delta) {
    const card = this.session.card;
    if (!card || this.loading || this.deleting || this.transitioning) return;
    if (card.scoreCol < 0) {
      this.face.showScore({ blocked: true, hint: "此表没有评分列, 暂不支持打分" });
      return;
    }
    if (!this.face.scoreShown) {
      this.face.showScore();
      return;
    }
    const next = clampScore(card.score + delta);
    if (next === card.score) {
      this.face.showScore({ blocked: true, hint: next === SCORE_MAX ? "已是最高分" : "已是最低分" });
      return;
    }
    this.commitScore(card, next);
    this.face.showScore({ changed: true, down: delta < 0 });
  }

  /** 改内存里的分数并排队写回笔记 (↑ / ↓)。 */
  commitScore(card, next) {
    card.score = next;
    card.focus = next >= 1 ? 1 : 0;
    this.renderChrome();
    this.pendingScores.set(card, next);
    clearTimeout(this.scoreSaveTimer);
    this.scoreSaveTimer = setTimeout(() => this.flushScores(), SCORE_SAVE_DELAY);
  }

  /** 把待写的分数一次性写回对应原笔记: 只改每行的评分格和词头高亮, 其余字符不动。 */
  async flushScores() {
    clearTimeout(this.scoreSaveTimer);
    this.scoreSaveTimer = null;
    if (!this.pendingScores.size) return;
    const pending = [...this.pendingScores];
    this.pendingScores.clear();
    const byPath = new Map();
    for (const [card, score] of pending) {
      const path = card.sourcePath || this.deckPath;
      if (!path) continue;
      if (!byPath.has(path)) byPath.set(path, []);
      byPath.get(path).push([card, score]);
    }
    const failed = [];
    for (const [path, items] of byPath) {
      const file = this.app.vault.getAbstractFileByPath(path);
      if (!(file instanceof TFile)) {
        failed.push(...items.map(([card]) => card.word));
        continue;
      }
      const mtimeBefore = file.stat?.mtime || 0;
      try {
        const written = await this.app.vault.process(file, (data) => {
          const lines = data.split("\n");
          for (const [card, score] of items) {
            const index = this.locateRow(lines, card);
            const next = index < 0 ? null : rewriteRow(lines[index], { wordCol: card.wordCol, scoreCol: card.scoreCol, score });
            if (next == null) failed.push(card.word);
            else lines[index] = next;
          }
          return lines.join("\n");
        });
        const hash = fastHash(written);
        const mtimeAfter = file.stat?.mtime || 0;
        const mtime = mtimeAfter > mtimeBefore ? mtimeAfter : 0;
        if (!this.ownWrites) this.ownWrites = new Map();
        this.ownWrites.set(path, { hash, mtime });
        if (path === this.deckPath) {
          this.ownWriteHash = hash;
          this.ownWriteMtime = mtime;
        }
      } catch (error) {
        console.error("[MemoryCards] 评分写回失败", error);
        failed.push(...items.map(([card]) => card.word));
      }
    }
    if (failed.length) new Notice(`评分未写回: ${failed.join(", ")} (笔记里找不到这一行)`, 4000);
  }

  /** 先信解析时记下的行号, 词头对不上 (笔记被改过) 再按词头在全文里找离原行最近的一行。 */
  locateRow(lines, card) {
    const headOf = (line) => {
      if (!line || !line.trim().startsWith("|")) return null;
      const cells = splitRow(line);
      return cells.length > card.scoreCol ? plain((cells[card.wordCol] || "").split(/<br\s*\/?>/i)[0]) : null;
    };
    if (headOf(lines[card.line]) === card.word) return card.line;
    let best = -1;
    lines.forEach((line, i) => {
      if (headOf(line) === card.word && (best < 0 || Math.abs(i - card.line) < Math.abs(best - card.line))) best = i;
    });
    if (best >= 0) card.line = best;
    return best;
  }

  // ==================== 删除 ====================

  deleteCurrentCard() {
    const card = this.session.card;
    if (!card || card.grid || this.loading || this.deleting || this.transitioning || this.closed) return;
    this.autoplay.stop();
    this.player.stop();
    const sheet = new DeleteConfirmSheet(this.app, this, {
      card,
      onConfirm: () => this.confirmDeleteCard(card),
    });
    sheet.onClosed = () => {
      if (!sheet.confirmed && !this.closed) this.focusDict();
    };
    sheet.open();
  }

  confirmDeleteCard(card) {
    if (!card || card.grid || this.loading || this.deleting || this.transitioning || this.closed) return;
    if (this.session.card !== card) {
      new Notice("当前卡片已变更, 请重新选择后删除", 3500);
      return;
    }
    this.deleting = true;
    this.autoplay.stop();
    this.player.stop();
    this.clearReveal();
    this.face.dismissPeek();
    this.renderChrome();
    this.deleteWrite = this.removeCurrentRow(card);
    return this.deleteWrite;
  }

  async removeCurrentRow(card) {
    const deckKey = this.deckKey;
    const cardPath = card.sourcePath || this.deckPath;
    const token = this.loadToken;
    const tableKey = this.tableKey;
    const expectedCards = this.allCards.filter((c) => (c.sourcePath || this.deckPath) === cardPath);
    const index = this.session.index;
    const next = this.session.deck[(index + 1) % this.session.size];
    const bookmark = next !== card ? makeBookmark({ cards: this.session.cards, card: next }) : null;
    const removedBookmark = makeBookmark({ cards: this.session.cards, card });
    if (bookmark && (bookmark.sourcePath || "") === (removedBookmark.sourcePath || "")
      && bookmark.tableKey === removedBookmark.tableKey && bookmark.word === removedBookmark.word
      && bookmark.occurrence > removedBookmark.occurrence) bookmark.occurrence--;
    const isCurrent = () => !this.closed && token === this.loadToken && deckKey === this.deckKey && tableKey === this.tableKey;
    let removed = false;
    const deleteMeta = { removedHighlights: 0 };
    try {
      // 先存完待写评分, 免得删除后旧队列又命中别的同名行。
      await this.flushScores();
      const file = this.app.vault.getAbstractFileByPath(cardPath);
      if (!(file instanceof TFile)) return;
      const updatedText = await this.app.vault.process(file, text => {
        deleteMeta.removedHighlights = 0;
        const updated = removeCardRow(text, card, expectedCards, { path: cardPath, meta: deleteMeta });
        removed = updated !== null;
        return updated ?? text;
      });
      if (isCurrent()) {
        this.appliedSeq = ++this.reloadSeq;
        this.ownWrites.delete(cardPath);
        this.resetRound();
        let entries;
        if (this.isMulti) {
          entries = [];
          for (const p of this.deckPaths) {
            if (p === cardPath) {
              entries.push({ path: p, data: updatedText });
            } else {
              const f = this.app.vault.getAbstractFileByPath(p);
              if (f instanceof TFile) entries.push({ path: p, data: await this.app.vault.read(f) });
            }
          }
        } else {
          entries = [{ path: cardPath, data: updatedText }];
        }
        if (isCurrent()) {
          this.session.arrange(this.readEntries(entries), this.arrangePrefs());
          this.session.index = restorePosition(this.session, bookmark, index);
          this.render();
        }
      }
      const msg = !removed
        ? "这一行已变更, 卡片已刷新, 请重新选择后删除"
        : deleteMeta.removedHighlights > 0
          ? `已删除 ${card.word}、笔记对应整行及正文 ${deleteMeta.removedHighlights} 处高亮`
          : `已删除 ${card.word} 及笔记对应整行`;
      new Notice(msg, 3500);
    } catch (error) {
      console.error("[MemoryCards] 删除卡片失败", error);
      new Notice("删除失败, 请重新打开笔记后重试", 4000);
    } finally {
      this.deleting = false;
      if (isCurrent()) {
        this.renderChrome();
        if (removed && this.session.card) this.startCardCycle();
        else this.scheduleReveal();
        this.focusDict();
      }
    }
  }

  // ==================== 弹窗调用的公开方法 ====================

  setOrder(order) {
    if (order === this.prefs.order) { this.autoplay.stop(); return; }
    this.setPrefs({ order });
    this.rearrange();
  }

  setDictation(dictation) {
    this.setPrefs({ dictation });
    this.resetRound();
    this.render();
    this.scheduleReveal();
    this.autoplay.restart();
  }

  setReview(review) {
    this.setPrefs({ review });
    this.render();
    this.scheduleReveal();
    this.autoplay.restart();
  }

  setPause(interval) {
    this.setPrefs({ interval: Math.round(interval * 10) / 10 });
    this.autoplay.restart();
  }

  setRevealDelay(revealDelay) {
    this.setPrefs({ revealDelay: Math.round(revealDelay * 10) / 10 });
    this.autoplay.restart();
  }

  setSpeech(on) {
    this.store.speech = on;
    if (!on) {
      this.player.stop();
      this.face && this.face.releaseWordHints();
    }
    this.autoplay.restart();
  }

  openDeckSheet() {
    this.plugin.pickDeck(this.leaf);
  }

  openMergeSheet() {
    if (!this.deckPaths.length || this.loading || this.deleting || this.closed) return;
    new MergeSheet(this.app, this).open();
  }

  async backToNote() {
    const card = this.session && this.session.card;
    const targetPath = card?.sourcePath
      || (isFileScope(this.tableKey) ? this.tableKey.slice(FILE_SCOPE_PREFIX.length) : "")
      || this.deckPath
      || this.deckPaths[0];
    if (!targetPath) return;
    const file = this.app.vault.getAbstractFileByPath(targetPath);
    if (!(file instanceof TFile)) return;
    this.autoplay.stop();
    this.plugin.noteByChoice && this.plugin.noteByChoice.set(this.leaf, targetPath); // 别再被自动切回卡片
    // popstate: true 避免把卡片视图写入标签页的前进/后退历史, 保持原文原本的导航历史不变
    await this.leaf.setViewState(
      { type: "markdown", active: true, state: { file: file.path }, popstate: true },
      { scroll: 0 },
    );
  }
}

module.exports = { CardView };

},
"delete": function (module, exports, require) {
const { parseDeck } = require("./parse");

const SYNC_ARTICLE_RE = /(?:^|\/)(?:05\. listening|06\. reading|07\. writing|09\. speaking|11\. passages|12\. books)\/.*\.md$/i;
const WORD_HEADER_RE = /单词|答案词|考点词/;
const PHRASE_HEADER_RE = /短语|词块|^表达$|待整理|对象|动作|修饰|关系|句型/;

function cleanSurface(text) {
  return String(text || "")
    .replace(/==/g, "")
    .replace(/\*\*/g, "")
    .replace(/<\/?u>/gi, "")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function normalize(text) {
  return cleanSurface(text).toLowerCase();
}

function normalizeContext(text) {
  return normalize(text).replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

function stripPhrasePlaceholders(headword) {
  return normalize(headword)
    .replace(/\b(?:aaa|bbb|ccc|sb|sth|oneself)\b/gi, " ")
    .replace(/\bto do\b/gi, " ")
    .replace(/\.{2,}|…/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function candidates(text) {
  const t = normalize(text);
  const out = [t];
  const add = (s) => s && s.length > 1 && !out.includes(s) && out.push(s);
  const contractions = /^(?:it|that|there|here|what|who|where|when|how|let|he|she)['’]s$/;
  if (/['’]s$/.test(t) && !contractions.test(t)) {
    for (const form of candidates(t.slice(0, -2))) add(form);
  } else if (/s['’]$/.test(t)) {
    for (const form of candidates(t.slice(0, -1))) add(form);
  }
  const irregular = {
    bore: "bear", borne: "bear", clung: "cling", dwelt: "dwell", dug: "dig", laid: "lay",
    bred: "breed", fed: "feed", foresaw: "foresee", foreseen: "foresee", grew: "grow", grown: "grow",
    shook: "shake", shaken: "shake", sought: "seek", caught: "catch", taught: "teach", thought: "think",
    brought: "bring", found: "find", ground: "grind", froze: "freeze", frozen: "freeze", arose: "arise",
    arisen: "arise", withdrew: "withdraw", withdrawn: "withdraw", swelled: "swell", swollen: "swell",
    sank: "sink", sunk: "sink", shrank: "shrink", shrunk: "shrink", shrunken: "shrink", swung: "swing",
    threw: "throw", thrown: "throw", lay: "lie", lain: "lie", wrote: "write", written: "write",
    took: "take", taken: "take", went: "go", gone: "go", made: "make", ran: "run", rose: "rise", risen: "rise",
    mice: "mouse", children: "child", men: "man", women: "woman", teeth: "tooth", feet: "foot",
    geese: "goose", oxen: "ox", phenomena: "phenomenon", criteria: "criterion", stimuli: "stimulus",
    hypotheses: "hypothesis", knives: "knife", wives: "wife", calves: "calf",
    overtook: "overtake", overtaken: "overtake", spun: "spin", stuck: "stick", misled: "mislead",
    woven: "weave", wove: "weave", felt: "feel", sawn: "saw", done: "do", did: "do", blown: "blow", blew: "blow",
    bacteria: "bacterium", rebuilt: "rebuild", drawn: "draw", drew: "draw", spoilt: "spoil", rethought: "rethink",
    fishermen: "fisherman",
  };
  add(irregular[t]);
  if (t.endsWith("ies") || t.endsWith("ied")) add(t.slice(0, -3) + "y");
  if (t.endsWith("es")) add(t.slice(0, -2));
  if (t.endsWith("s")) add(t.slice(0, -1));
  if (t.endsWith("ed")) { add(t.slice(0, -2)); add(t.slice(0, -1)); }
  if (t.endsWith("ing")) {
    if (/[sczv]ing$/.test(t)) add(t.slice(0, -3) + "e");
    add(t.slice(0, -3));
    add(t.slice(0, -3) + "e");
  }
  for (const s of out.slice(1)) if (/([b-df-hj-np-tv-z])\1$/.test(s)) add(s.slice(0, -1));
  return out;
}

function maskProseSource(content) {
  const blank = (s) => s.replace(/[^\n]/g, " ");
  let fence = null;
  return content.split("\n").map((line) => {
    const marker = line.match(/^ {0,3}(`{3,}|~{3,})(.*)$/);
    if (fence) {
      if (marker && marker[1][0] === fence.char && marker[1].length >= fence.length && !marker[2].trim()) fence = null;
      return blank(line);
    }
    if (marker) { fence = { char: marker[1][0], length: marker[1].length }; return blank(line); }
    return line;
  }).join("\n")
    .replace(/<!--[\s\S]*?(?:-->|$)/g, blank)
    .replace(/(`+)[\s\S]*?\1(?!`)/g, blank)
    .replace(/\\[\\`*{}\[\]()#+.!_>~=|-]/g, blank)
    .replace(/^[ \t]*\|[^\n]*$/gm, blank);
}

function paragraphAround(source, pos) {
  const prev = source.lastIndexOf("\n", Math.max(0, pos - 1));
  const next = source.indexOf("\n", pos);
  return source.slice(prev + 1, next < 0 ? source.length : next);
}

function cardMeta(card) {
  const headword = normalize(card.word);
  const headParts = headword.split(/\s*\/\s*/).map((s) => s.trim()).filter(Boolean);
  const chunk = String(card.phrase || "");
  const chunkBoldPieces = [...chunk.matchAll(/\*\*(.+?)\*\*/g)].map((m) => normalize(m[1])).filter(Boolean);
  let chunkBoldSpan = "";
  const boldMatches = [...chunk.matchAll(/\*\*(.+?)\*\*/g)];
  if (boldMatches.length >= 2) {
    const first = boldMatches[0];
    const last = boldMatches[boldMatches.length - 1];
    chunkBoldSpan = normalize(chunk.slice(first.index, last.index + last[0].length));
  }
  return {
    headword,
    headParts,
    chunkPlain: normalizeContext(chunk),
    chunkBoldPieces,
    chunkBoldSpan,
  };
}

function matchWordCard(meta, wordText) {
  const target = normalize(wordText);
  if (!target || !meta.headword) return false;
  if (meta.headword === target || meta.headParts.includes(target) || meta.chunkBoldPieces.includes(target)) return true;
  const targetCands = candidates(target);
  for (const part of meta.headParts) {
    if (targetCands.includes(part) || candidates(part).includes(target)) return true;
  }
  return false;
}

function phraseWordsMatch(a, b) {
  if (!a || !b) return false;
  if (a === b) return true;
  const wa = a.split(" ");
  const wb = b.split(" ");
  if (wa.length !== wb.length || !wa.length) return false;
  for (let i = 0; i < wa.length; i++) {
    if (wa[i] === wb[i]) continue;
    if (!candidates(wa[i]).includes(wb[i]) && !candidates(wb[i]).includes(wa[i])) return false;
  }
  return true;
}

function matchPhraseCard(meta, phraseText, contextParagraph = "") {
  const target = normalize(phraseText);
  if (!target || !meta.headword) return false;
  if (meta.headword === target || meta.headParts.includes(target)) return true;
  const stripped = stripPhrasePlaceholders(meta.headword);
  if (stripped && stripped === target) return true;
  if (meta.chunkBoldPieces.length === 1) {
    const piece = meta.chunkBoldPieces[0];
    if (piece === target) return true;
    if (contextParagraph && meta.chunkPlain) {
      const paraNorm = normalizeContext(contextParagraph);
      const sameContext = paraNorm.includes(meta.chunkPlain) || (paraNorm.length >= 16 && meta.chunkPlain.includes(paraNorm));
      if (sameContext && (piece.includes(target) || target.includes(piece))) return true;
    }
  } else if (meta.chunkBoldPieces.length > 1) {
    if (meta.chunkBoldSpan && meta.chunkBoldSpan === target) return true;
    if (meta.chunkBoldPieces.includes(target)) {
      if (!contextParagraph || !meta.chunkPlain) return true;
      const paraNorm = normalizeContext(contextParagraph);
      if (paraNorm.includes(meta.chunkPlain)) return true;
      if (meta.chunkBoldPieces.every((p) => paraNorm.includes(p))) return true;
    }
  }
  return Boolean(stripped && phraseWordsMatch(target, stripped));
}

function cardKind(card) {
  const header = String(card.tableHeader || "");
  if (WORD_HEADER_RE.test(header)) return "word";
  if (PHRASE_HEADER_RE.test(header) || /^(?:语块|短语)$/.test(String(card.h1 || ""))) return "phrase";
  return "";
}

function stripProseHighlightsForCard(markdown, target, path = "") {
  if (!SYNC_ARTICLE_RE.test(String(path || ""))) return { markdown, count: 0 };
  const kind = cardKind(target);
  if (!kind) return { markdown, count: 0 };
  const meta = cardMeta(target);
  if (!meta.headword) return { markdown, count: 0 };

  const masked = maskProseSource(markdown);
  const headings = [...masked.matchAll(/^#\s+(.+?)\s*#*\s*$/gm)];
  const isInQuestion = (pos) => {
    let q = false;
    for (const hm of headings) {
      if (hm.index >= pos) break;
      q = hm[1].trim() === "题目";
    }
    return q;
  };

  const edits = [];
  if (kind === "word") {
    for (const m of masked.matchAll(/==([^=\n]+)==/g)) {
      const end = m.index + m[0].length;
      if (isInQuestion(m.index)) continue;
      if (/^[ \t]*<!--\s*(?:para|slot)[:：]/i.test(markdown.slice(end))) continue;
      const rawInner = markdown.slice(m.index + 2, end - 2);
      if (matchWordCard(meta, rawInner)) {
        edits.push({ from: m.index, to: end, insert: rawInner });
      }
    }
  } else if (kind === "phrase") {
    for (const m of masked.matchAll(/<u>([^\n]*?)<\/u>/g)) {
      const end = m.index + m[0].length;
      if (isInQuestion(m.index)) continue;
      const rawInner = markdown.slice(m.index + 3, end - 4);
      const para = paragraphAround(markdown, m.index);
      if (matchPhraseCard(meta, rawInner, para)) {
        edits.push({ from: m.index, to: end, insert: rawInner });
      }
    }
  }

  if (!edits.length) return { markdown, count: 0 };
  let out = markdown;
  for (const edit of edits.sort((a, b) => b.from - a.from)) {
    out = out.slice(0, edit.from) + edit.insert + out.slice(edit.to);
  }
  return { markdown: out, count: edits.length };
}

// 重读当前表, 按同名词的出现次序定位。行号会随外部插入漂移, 不能直接拿旧行号删除。
function removeCardRow(markdown, target, expectedCards, opts = {}) {
  if (target?.grid) return null;
  const sameWord = (card) => card.tableKey === target.tableKey && card.word === target.word;
  const before = expectedCards.filter(sameWord);
  const freshAll = parseDeck(markdown, opts);
  const fresh = freshAll.filter(sameWord);
  const occurrence = before.indexOf(target);
  const fields = ["meaning", "phonetic", "paired", "memory", "english", "phrase", "examples", "sentences", "note", "source"];
  // 同名行数量或内容变了就停止, 交给界面重读, 不猜要删哪一条。评分与高亮可由待写队列更新。
  if (occurrence < 0 || before.length !== fresh.length ||
      !before.every((card, i) => fields.every((key) => card[key] === fresh[i][key]))) return null;
  const removedCard = fresh[occurrence];
  const lines = markdown.split("\n");
  const isTodoTable = removedCard.tableHeader === "待整理";
  const sameTableRows = freshAll.filter((card) => card.tableKey === removedCard.tableKey);
  if (isTodoTable && sameTableRows.length === 1 && removedCard.tableStart >= 0) {
    // 「待整理」表删掉最后一条时一并移除空表及前导空行。
    let start = removedCard.tableStart;
    if (start > 0 && lines[start - 1].trim() === "") start -= 1;
    lines.splice(start, removedCard.line - start + 1);
  } else {
    lines.splice(removedCard.line, 1);
  }
  const afterRowDelete = lines.join("\n");
  // 若表里还存在同名同表卡片, 暂不取消正文高亮。
  if (fresh.length > 1) {
    if (opts.meta) opts.meta.removedHighlights = 0;
    return afterRowDelete;
  }
  const stripped = stripProseHighlightsForCard(afterRowDelete, removedCard, opts.path || "");
  if (opts.meta) opts.meta.removedHighlights = stripped.count;
  return stripped.markdown;
}

module.exports = { removeCardRow, stripProseHighlightsForCard };

},
"progress": function (module, exports, require) {
// 序号兼容旧进度; 书签优先跟随同一文章同一表中的同一个词, 不随智能排序漂移。
function makeBookmark(session) {
  const card = session.card;
  if (!card) return null;
  const sourcePath = card.sourcePath || "";
  const same = session.cards.filter(c => (c.sourcePath || "") === sourcePath && c.tableKey === card.tableKey && c.word === card.word);
  const bm = { tableKey: card.tableKey, word: card.word, occurrence: same.indexOf(card) };
  if (sourcePath) bm.sourcePath = sourcePath;
  return bm;
}
function restorePosition(session, bookmark, fallback = 0) {
  if (bookmark) {
    const same = session.cards.filter(c =>
      (!bookmark.sourcePath || (c.sourcePath || "") === bookmark.sourcePath)
      && c.tableKey === bookmark.tableKey
      && c.word === bookmark.word);
    const card = same[bookmark.occurrence || 0];
    const index = session.deck.indexOf(card);
    if (index >= 0) return index;
  }
  return session.clamp(fallback);
}
function progressPatch(prefs, tableKey, session) {
  // 错词小牌堆是临时练习, 不能把它的序号存成正常牌堆的进度。
  if (session.drilling || !session.card) return null;
  const bookmark = makeBookmark(session);
  if (tableKey == null) return { progress: session.index, bookmark };
  return {
    tableProgress: { ...prefs.tableProgress, [tableKey]: session.index },
    tableBookmarks: { ...prefs.tableBookmarks, [tableKey]: bookmark },
  };
}
module.exports = { makeBookmark, restorePosition, progressPatch };

},
"session": function (module, exports, require) {
// 牌堆逻辑: 播放顺序、评分筛选、当前位置。纯数据, 不碰 DOM, test.js 直接测。

const { SCORE_MAX } = require("./score");
const { cardKind } = require("./multiDeck");

/** 按评分筛选模式的最低分 (score5 → 5, ..., score1 → 1); loop / smart 返回 0。 */
function scoreMinOf(order) {
  const m = typeof order === "string" && order.match(/^score([1-5])$/);
  return m ? Number(m[1]) : 0;
}

/**
 * 智能播放: 每张表格各自成组 (单词表、短语表、同义改写表……), 组与组保持笔记里的先后顺序, 不互相穿插;
 * 组内按评分 5 → 0 分桶, 同分保持笔记顺序 (分桶本身稳定, 不依赖 sort 的稳定性)。
 * 所以 5 分的短语排在短语表那一组的最前, 而不是跑到单词前面。
 */
function bySmartOrder(cards, { groupByKind = false, kindOrder = null } = {}) {
  const groups = new Map();
  if (groupByKind && kindOrder) {
    for (const k of kindOrder) groups.set(k, Array.from({ length: SCORE_MAX + 1 }, () => []));
  }
  for (const card of cards) {
    const key = groupByKind ? cardKind(card) : (card.table || 0);
    if (!groups.has(key)) groups.set(key, Array.from({ length: SCORE_MAX + 1 }, () => []));
    groups.get(key)[SCORE_MAX - (card.score || 0)].push(card);
  }
  return [...groups.values()].flatMap((buckets) => buckets.flat());
}

/** 多篇合集循环播放: 单词与单词合并, 语块与语块合并, 组内保持文章与笔记顺序。 */
function byKindOrder(cards) {
  const groups = new Map();
  for (const card of cards) {
    const key = cardKind(card);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(card);
  }
  return [...groups.values()].flat();
}

/**
 * 循环播放保持笔记顺序 (多篇合集按单词/语块分别合并);
 * 智能播放按评分从高到低 (单篇按表格隔离, 多篇合集按单词/语块分别合并后排序);
 * 评分模式 (score5..score1) 只保留评分 ≥ N 的词, 按评分从高到低。
 */
function arrangeDeck(cards, { order, groupByKind = false } = {}) {
  const scoreMin = scoreMinOf(order);
  const kindOrder = groupByKind ? [...new Set(cards.map(cardKind))] : null;
  let deck;
  if (scoreMin > 0) {
    deck = bySmartOrder(cards.filter((c) => (c.score || 0) >= scoreMin), { groupByKind, kindOrder });
  } else if (order === "smart") {
    deck = bySmartOrder(cards, { groupByKind, kindOrder });
  } else {
    deck = groupByKind ? byKindOrder(cards) : cards.slice();
  }
  return { deck, scoreMin };
}

class StudySession {
  constructor() {
    this.cards = [];
    this.deck = [];
    this.index = 0;
    this.scoreMin = 0;
    this.drilling = false; // 正在只重刷一部分卡 (听写拼错的词)
  }

  get size() { return this.deck.length; }
  get card() { return this.deck[this.index] || null; }

  /**
   * 重新排牌。keepWord 优先 (笔记被编辑后留在同一个词上), 其次 index。
   */
  arrange(cards, prefs, { index = 0, keepWord = null } = {}) {
    this.cards = cards;
    this.drilling = false;
    const result = arrangeDeck(cards, prefs);
    Object.assign(this, result);
    let next = index;
    if (keepWord) {
      const found = this.deck.findIndex((c) => c.word === keepWord);
      next = found >= 0 ? found : this.index;
    }
    this.index = this.clamp(next);
    return this;
  }

  /**
   * 笔记被改写但表格结构没变 (行数、词头、所在表格都一样, 比如评分写回或改了高亮 / 释义):
   * 把新内容抄到原来的卡片对象上, 牌堆顺序、筛选和当前位置一律不动。
   * keepScore 里的卡片 (评分还没写盘) 保留内存里的分数。结构变了返回 false, 由调用方重排。
   */
  refresh(cards, keepScore = null) {
    const old = this.cards;
    if (cards.length !== old.length) return false;
    if (!cards.every((c, i) => (c.sourcePath || "") === (old[i].sourcePath || "") && c.word === old[i].word && c.table === old[i].table)) return false;
    cards.forEach((fresh, i) => {
      const { score, focus } = old[i];
      Object.assign(old[i], fresh);
      if (keepScore && keepScore.has(old[i])) Object.assign(old[i], { score, focus });
    });
    return true;
  }

  /** 临时只刷这几张 (保持传入顺序); 刷到头 (见 advance) 或任何一次重排后回到整副牌。 */
  drill(cards) {
    if (!cards.length) return false;
    this.deck = cards.slice();
    this.index = 0;
    this.drilling = true;
    return true;
  }

  clamp(index) {
    return Math.min(Math.max(Number(index) || 0, 0), Math.max(this.deck.length - 1, 0));
  }

  /**
   * 翻一张。智能播放或评分筛选模式走到头循环时, 按最新评分重排 / 重新筛选,
   * 这样一轮里打过的分在下一轮就体现在顺序与筛选上; 循环播放照常首尾相接。
   * 重刷 (drill) 走到头: 不管哪种顺序都回到整副牌。
   */
  advance(direction, prefs) {
    const n = this.deck.length;
    const wraps = direction > 0 ? this.index >= n - 1 : this.index <= 0;
    if (wraps && prefs && (prefs.order === "smart" || scoreMinOf(prefs.order) > 0 || this.drilling)) {
      this.arrange(this.cards, prefs);
      this.index = direction > 0 ? 0 : Math.max(this.deck.length - 1, 0);
    } else {
      this.index = this.offset(direction);
    }
  }

  /** 首尾循环 */
  offset(direction) {
    const n = this.deck.length;
    return n ? (this.index + direction + n) % n : 0;
  }
}

module.exports = { StudySession, arrangeDeck, scoreMinOf };

},
"ui/detailSheet": function (module, exports, require) {
// 移动端悬浮卡片弹窗: 轻点卡片中间区域弹出, 与桌面端 .mc-peek 保持完全一致的结构、顺序与排版。
// 点卡片外空白处即可关闭; 阻止触摸事件冒泡到外层翻页与 Obsidian 侧栏手势。

const { phraseHtml, memoryHtml, englishHtml } = require("../text");

class DetailSheet {
  constructor(app, view, card) {
    this.app = app;
    this.view = view;
    this.host = view.contentEl;
    this.card = card;
    this.isOpen = false;
    this.onKeyDown = (e) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      this.close();
    };
  }

  open() {
    const host = this.host || document.body;
    if (host.mcSheet) host.mcSheet.close();
    host.mcSheet = this;
    this.isOpen = true;

    this.containerEl = host.createDiv("mc-sheet-container mc-peek-modal");
    const stop = (e) => e.stopPropagation();
    for (const evt of ["touchstart", "touchmove", "touchend", "touchcancel", "pointerdown", "pointermove"]) {
      this.containerEl.addEventListener(evt, stop, { passive: true });
    }

    const backdrop = this.containerEl.createDiv("mc-sheet-backdrop");
    backdrop.addEventListener("click", () => this.close());

    const peek = this.containerEl.createDiv({
      cls: "mc-peek is-visible is-mobile-card",
      attr: { role: "dialog", "aria-modal": "true" },
    });
    const body = peek.createDiv("mc-peek-body");

    const head = body.createDiv("mc-peek-head");
    head.createDiv({ cls: "mc-peek-word", text: this.card.zhEn ? (this.card.meaning || "") : (this.card.word || "") });
    const phonetic = head.createDiv({ cls: "mc-peek-phonetic", text: this.card.phonetic || "" });
    phonetic.toggleClass("is-hidden", !this.card.phonetic);

    const addSection = (label, cls, text, toHtml) => {
      if (!text) return;
      const el = body.createDiv("mc-peek-section");
      el.createDiv({ cls: "mc-peek-label", text: label });
      el.createDiv(cls).innerHTML = toHtml(text);
    };
    if (this.card.zhEn) {
      addSection("例句", "mc-peek-phrase", this.card.sentences, phraseHtml);
      addSection("补充说明", "mc-peek-phrase", this.card.note, phraseHtml);
    } else {
      // 第一行已显示语块时, 详情卡不再重复
      if (this.view.store.topLine !== "phrase") addSection("意群", "mc-peek-phrase", this.card.phrase, phraseHtml);
      addSection("对应单词", "mc-peek-examples mc-peek-phrase", this.card.examples, phraseHtml);
      addSection("记忆", "mc-peek-memory", this.card.memory, memoryHtml);
      addSection("同义词", "mc-peek-syn", this.card.synonyms, englishHtml);
      addSection("英意", "mc-peek-en", this.card.english, (text) => englishHtml(text, this.card.sentences, this.card.meaning));
    }

    window.addEventListener("keydown", this.onKeyDown, true);
  }

  close() {
    if (!this.isOpen) return;
    this.isOpen = false;
    window.removeEventListener("keydown", this.onKeyDown, true);
    const host = this.host || document.body;
    if (host.mcSheet === this) host.mcSheet = null;
    this.containerEl.remove();
    if (this.onClosed) this.onClosed();
  }
}

module.exports = { DetailSheet };

},
"view/cardFace": function (module, exports, require) {
// 卡面: 上半区单词, 细分隔, 下半区释义。负责渲染、单词自适应字号、揭晓与分数徽章。

const { meaningHtml, englishHtml, phraseHtml, exampleWords, memoryHtml } = require("../text");
const { WORD_HINT_MOTION } = require("../constants");

const SCORE_LINGER = 900; // 最后一次操作后停留多久再收起 (毫秒)
const LEAVE_GRACE = 500; // 离开触发区后留多久再收起, 够鼠标移到悬浮卡上 (毫秒)
const PEEK_DELAY = 0; // 鼠标停在单词、分割线或释义上立即浮出英意与意群 (毫秒)

// 标注和单词随同一张卡片变换, 必须使用布局坐标, 避免翻页旋转影响测量。
function layoutBox(el, ancestor) {
  let left = 0, top = 0, node = el;
  while (node && node !== ancestor) {
    left += node.offsetLeft;
    top += node.offsetTop;
    node = node.offsetParent;
  }
  return { left, top, width: el.offsetWidth, height: el.offsetHeight, bottom: top + el.offsetHeight };
}

class CardFace {
  constructor(stage) {
    // 卡片背后的一张「下一张」纸, 给牌堆一点厚度
    stage.createDiv("mc-card-under");
    this.el = stage.createDiv("mc-card");
    // 评分弹窗: 从卡片顶部弹出, 只显示分数
    this.scoreEl = this.el.createDiv("mc-score");
    this.scoreNum = this.scoreEl.createDiv("mc-score-num");
    this.scoreHint = this.scoreEl.createDiv("mc-score-hint");
    const upper = this.el.createDiv("mc-upper");
    this.wordEl = upper.createDiv("mc-word");
    this.annotationEl = upper.createDiv("mc-root-annotations");
    this.rootAnnotations = [];
    this.dividerEl = this.el.createDiv("mc-divider");
    this.dividerEl.createSpan("mc-divider-line");
    this.phoneticEl = this.dividerEl.createSpan("mc-phonetic is-hidden");
    this.dividerEl.createSpan("mc-divider-line");
    const lower = this.el.createDiv("mc-lower");
    this.meaningEl = lower.createDiv("mc-meaning");
    this.examplesEl = this.el.createDiv("mc-examples is-hidden");
    this.exampleWordsEl = this.examplesEl.createDiv("mc-example-words");
    this.hintEl = this.el.createDiv("mc-hint");
    // 悬浮卡: 鼠标停在单词、分割线或释义上时, 在释义下面浮出另一张卡片 (顶边贴释义底部, 三角指向释义中间),
    // 顶行单词 + 音标, 下面依次是意群、记忆、英意 (ODE 英文释义); 只认鼠标, 触屏不触发
    this.peekEl = this.el.createDiv("mc-peek");
    this.peekBody = this.peekEl.createDiv("mc-peek-body");
    const head = this.peekBody.createDiv("mc-peek-head");
    this.peekWord = head.createDiv("mc-peek-word");
    this.peekPhonetic = head.createDiv("mc-peek-phonetic");
    const section = (label, cls) => {
      const el = this.peekBody.createDiv("mc-peek-section");
      const labelEl = el.createDiv({ cls: "mc-peek-label", text: label });
      return { el, labelEl, body: el.createDiv(cls) };
    };
    this.peekPhrase = section("意群", "mc-peek-phrase");
    this.peekExamples = section("对应单词", "mc-peek-examples mc-peek-phrase");
    this.peekMemory = section("记忆", "mc-peek-memory");
    this.peekSyn = section("同义词", "mc-peek-syn");
    this.peekEn = section("英意", "mc-peek-en");
    this.peekExtra = section("例句", "mc-peek-phrase");
    this.peekArrow = this.peekEl.createDiv("mc-peek-arrow");
    this.revealed = true;
    this.hintAltCount = 0;
    this.hintReadyAt = 0;
    this.hintWaiting = false;
    this.scoreTimer = null;
    this.peekTimer = null;
    this.hovering = false;
    this.leaveTimer = null;
    // 翻页时鼠标还停在原处: 记下鼠标位置与旧悬浮卡的位置, 新卡停稳后若鼠标仍在单词或旧悬浮卡范围内, 继续浮出
    this.pointer = null;
    this.lastDy = 0; // 最近一次垂直移动方向 (正 = 向下)
    this.resumeHover = false;
    this.resumeRect = null;
    this.resuming = false;
    this.onPointerMove = (e) => {
      if (e.pointerType !== "mouse") return;
      if (this.pointer && e.clientY !== this.pointer.y) this.lastDy = e.clientY - this.pointer.y;
      this.pointer = { x: e.clientX, y: e.clientY };
    };
    this.el.ownerDocument.addEventListener("pointermove", this.onPointerMove, true);
    // 鼠标停在单词 (.mc-word-text)、分割线 (.mc-divider) 或释义 (.mc-meaning) 上时浮出; 单词每次换卡重建, 用事件委托
    const inTrigger = (t) => this.inTrigger(t);
    const inPeek = (t) => Boolean(t && this.peekEl.contains(t));
    // 回到触发区或进入悬浮卡: 取消收起
    const stay = () => {
      clearTimeout(this.leaveTimer);
      this.hovering = true;
    };
    // 离开触发区或悬浮卡: 默认立即收起; 只有鼠标向下移动离开时才留 LEAVE_GRACE 毫秒, 让鼠标移到下方的悬浮卡上
    const leave = (e) => {
      clearTimeout(this.leaveTimer);
      const dy = e && this.pointer ? e.clientY - this.pointer.y : 0;
      const down = dy > 0 || (dy === 0 && this.lastDy > 0);
      if (!down) {
        this.hovering = false;
        this.hidePeek();
        return;
      }
      this.leaveTimer = setTimeout(() => {
        this.hovering = false;
        this.hidePeek();
      }, LEAVE_GRACE);
    };
    this.el.addEventListener("pointerover", (e) => {
      if (e.pointerType !== "mouse" || !inTrigger(e.target)) return;
      const was = this.hovering;
      stay();
      if (!was) this.schedulePeek();
    });
    this.el.addEventListener("pointerout", (e) => {
      if (!inTrigger(e.target) || inTrigger(e.relatedTarget) || inPeek(e.relatedTarget)) return;
      // 悬浮卡还没浮出时, 离开触发区直接取消, 不等
      if (!this.peekEl.hasClass("is-visible")) {
        clearTimeout(this.leaveTimer);
        this.hovering = false;
        this.hidePeek();
        return;
      }
      leave(e);
    });
    this.peekEl.addEventListener("pointerenter", (e) => {
      if (e.pointerType === "mouse") stay();
    });
    this.peekEl.addEventListener("pointerleave", (e) => {
      if (inTrigger(e.relatedTarget)) return;
      leave(e);
    });
    // 按下即收起: 不挡拖动翻页与轻点
    this.el.addEventListener("pointerdown", () => this.hidePeek());
  }

  inTrigger(t) {
    return Boolean(
      t && (
        (t.closest && (t.closest(".mc-word-text") || t.closest(".mc-phonetic") || t.closest(".mc-divider"))) ||
        (this.meaningEl && this.meaningEl.contains(t))
      )
    );
  }

  get hasPeek() {
    const c = this.card;
    if (!c) return false;
    if (c.zhEn) return Boolean(c.sentences || c.note);
    return Boolean(!c.paired && (c.english || this.showPhrasePeek && c.phrase || c.examples || c.memory || c.synonyms));
  }

  /** 第一行显示语块时, 意群已在第一行, 悬浮卡不再重复显示。 */
  get showPhrasePeek() { return this.topLine !== "phrase"; }

  /** 开关控制主卡分隔线处是否展示音标 (不影响悬浮卡)。 */
  setShowPhonetic(enabled) {
    this.showPhonetic = enabled !== false;
  }

  /** 第一行显示内容变化: 收起悬浮卡, 下一次渲染按新设置生成。 */
  setTopLine(mode) {
    if (this.topLine === mode) return;
    this.topLine = mode;
    this.peekCard = null;
    this.hidePeek();
  }

  /** 开关只控制构词交替深浅提示与旁边的词根释义, 悬浮卡片的记忆段始终显示; 保留当前词、揭晓状态与播放进度。 */
  setMemoryHints(enabled) {
    if (this.memoryHints === enabled) return;
    this.memoryHints = enabled;
    this.el.toggleClass("hide-memory-hints", !enabled);
    if (!enabled || !this.hintAltCount || this.hintWaiting) {
      this.hintReadyAt = 0;
    } else if (this.revealed) {
      const immediate = this.el.hasClass("is-hint-immediate");
      const delay = immediate ? WORD_HINT_MOTION.immediateDelay : WORD_HINT_MOTION.delay;
      this.hintReadyAt = performance.now() + delay + (this.hintAltCount - 1) * WORD_HINT_MOTION.stagger + WORD_HINT_MOTION.duration;
    }
    this.peekCard = null;
    this.hidePeek();
  }

  /** 音频播放结束后放行合拢动画: 从拆解态略作停留后平滑合拢成完整词。 */
  releaseWordHints() {
    if (!this.hintWaiting) return;
    this.hintWaiting = false;
    this.el.removeClass("is-hint-waiting");
    this.el.addClass("is-hint-immediate");
    this.hintReadyAt = this.hintAltCount > 0 && this.revealed && this.memoryHints !== false
      ? performance.now() + WORD_HINT_MOTION.immediateDelay + (this.hintAltCount - 1) * WORD_HINT_MOTION.stagger + WORD_HINT_MOTION.duration
      : 0;
  }

  /** 暂停后重新播放时, 从头重跑当前卡的「完整 → 拆解 → 回归完整」构词动画并重置结束时间。 */
  restartWordHints({ immediate = false } = {}) {
    if (this.memoryHints === false || !this.revealed || !this.hintAltCount) {
      this.hintReadyAt = 0;
      return;
    }
    this.hintWaiting = false;
    this.el.removeClass("is-hint-waiting");
    this.el.toggleClass("is-hint-immediate", immediate);
    const parts = this.wordEl.querySelectorAll(".mc-word-part.is-alt");
    if (!parts.length) {
      this.hintReadyAt = 0;
      return;
    }
    for (const part of parts) part.style.animation = "none";
    void this.wordEl.offsetWidth;
    for (const part of parts) part.style.animation = "";
    const delay = immediate ? WORD_HINT_MOTION.immediateDelay : WORD_HINT_MOTION.delay;
    this.hintReadyAt = performance.now() + delay + (this.hintAltCount - 1) * WORD_HINT_MOTION.stagger + WORD_HINT_MOTION.duration;
  }

  /** 当前卡构词合拢动画还剩多少秒结束 (无动画或已结束返回 0)。 */
  hintRemainingSec(now = performance.now()) {
    if (this.memoryHints === false || !this.hintAltCount || !this.hintReadyAt) return 0;
    return Math.max(0, (this.hintReadyAt - now) / 1000);
  }

  /** 复习模式揭晓后构词合拢所需的总时长 (秒)。 */
  hintImmediateDurationSec() {
    if (this.memoryHints === false || !this.hintAltCount) return 0;
    return (WORD_HINT_MOTION.immediateDelay + (this.hintAltCount - 1) * WORD_HINT_MOTION.stagger + WORD_HINT_MOTION.duration) / 1000;
  }

  schedulePeek(delay = PEEK_DELAY) {
    clearTimeout(this.peekTimer);
    if (!this.hovering || !this.revealed || !this.hasPeek) return;
    this.peekTimer = setTimeout(() => {
      if (!this.hovering || !this.revealed || this.el.hasClass("is-dragging")) return;
      // 翻页动画中 (卡片滑过鼠标底下也会触发悬停) 不浮出, 等卡片停稳再判断
      if (this.el.getAnimations().length) { this.schedulePeek(delay); return; }
      if (this.resuming && !this.pointerStillOver()) {
        this.resuming = false;
        this.hovering = false;
        return;
      }
      this.resuming = false;
      // 内容在浮出这一刻才换成当前卡: 旧悬浮卡淡出途中换卡, 不会闪出新卡的内容
      if (this.peekCard !== this.card) this.renderPeek(this.card);
      this.placePeek();
      this.peekEl.addClass("is-visible");
    }, delay);
  }

  /** 翻页后判断鼠标是否还停在新单词、分割线或释义上, 或还在翻页前悬浮卡所占的范围内。 */
  pointerStillOver() {
    const p = this.pointer;
    if (!p) return false;
    const t = this.el.ownerDocument.elementFromPoint(p.x, p.y);
    if (this.inTrigger(t)) return true;
    const r = this.resumeRect;
    return Boolean(r && p.x >= r.left && p.x <= r.right && p.y >= r.top && p.y <= r.bottom);
  }

  /**
   * 悬浮卡放在释义下面: 顶边贴释义底部, 顶部三角指向释义中间; 下方放不下 (不足 MIN_BELOW) 时
   * 改放单词上方 (底边贴单词顶部, 三角朝下)。内容超高时在悬浮卡内滚动。
   * 挂在整个卡片标签页 (.mc-view) 上而不是卡片里, 宽度不受手机卡片比例限制。
   */
  placePeek() {
    const host = this.el.closest(".mc-view") || this.el.parentElement;
    if (this.peekEl.parentElement !== host) host.appendChild(this.peekEl);
    const box = host.getBoundingClientRect();
    const ARROW = 8; // 三角高度, 与 CSS 一致
    const GAP = 4;
    const EDGE = 16; // 离标签页四边的最小距离
    const MIN_BELOW = 140;

    // 释义区可滚动: 释义底部超出可见区时以可见区底部为准
    const meaning = this.meaningEl.getBoundingClientRect();
    const lower = this.meaningEl.parentElement.getBoundingClientRect();
    const below = Math.min(meaning.bottom, lower.bottom) - box.top + ARROW + GAP;
    const roomBelow = box.height - below - EDGE;
    const above = roomBelow < MIN_BELOW;

    let anchor;
    this.peekEl.toggleClass("is-above", above);
    if (above) {
      const word = (this.wordEl.querySelector(".mc-word-text") || this.wordEl).getBoundingClientRect();
      const bottom = box.bottom - word.top + ARROW + GAP;
      this.peekEl.style.top = "";
      this.peekEl.style.bottom = `${bottom}px`;
      this.peekBody.style.maxHeight = `${Math.max(box.height - bottom - EDGE, 80)}px`;
      anchor = word;
    } else {
      this.peekEl.style.bottom = "";
      this.peekEl.style.top = `${below}px`;
      this.peekBody.style.maxHeight = `${roomBelow}px`;
      anchor = meaning;
    }

    // 宽度跟着内容走 (CSS 460–800px), 不超出标签页; 尽量以锚点中心为中线, 靠边时往里收
    const centerX = anchor.left + anchor.width / 2 - box.left;
    this.peekEl.style.left = "0px"; // 先归零再量宽, 否则上一张卡的位置会把宽度挤窄
    const width = Math.min(this.peekEl.offsetWidth, box.width - EDGE * 2);
    const left = Math.min(Math.max(centerX - width / 2, EDGE), box.width - EDGE - width);
    this.peekEl.style.left = `${left}px`;
    this.peekArrow.style.left = `${Math.min(Math.max(centerX - left, 16), width - 16)}px`;
  }

  /** 翻页开始时调用: 立刻收起并忘掉悬停, 旧卡的悬浮卡不跟着飞出动画停留。 */
  dismissPeek() {
    clearTimeout(this.leaveTimer);
    const wasVisible = this.peekEl.hasClass("is-visible");
    if (this.hovering) {
      this.resumeHover = true;
      if (wasVisible) this.resumeRect = this.peekEl.getBoundingClientRect();
    }
    this.hovering = false;
    if (!wasVisible) {
      this.hidePeek();
      return;
    }
    // 翻页时不淡出, 直接消失
    this.peekEl.addClass("is-instant");
    this.hidePeek();
    void this.peekEl.offsetWidth;
    this.peekEl.removeClass("is-instant");
  }

  hidePeek() {
    clearTimeout(this.peekTimer);
    this.peekEl.removeClass("is-visible");
  }

  renderPeek(card) {
    this.peekCard = card;
    this.peekWord.setText(card.zhEn ? card.meaning : card.word);
    this.peekPhonetic.setText(card.phonetic || "");
    this.peekPhonetic.toggleClass("is-hidden", !card.phonetic);
    const fill = (sec, text, toHtml) => {
      sec.body.innerHTML = text ? toHtml(text) : "";
      sec.el.toggleClass("is-hidden", !text);
    };
    fill(this.peekPhrase, this.showPhrasePeek ? card.phrase : "", phraseHtml);
    fill(this.peekExamples, card.examples, phraseHtml);
    fill(this.peekMemory, card.memory, memoryHtml);
    fill(this.peekSyn, card.synonyms, englishHtml);
    fill(this.peekEn, card.english, (text) => englishHtml(text, card.sentences, card.meaning));
    const extra = card.zhEn ? (card.sentences || card.note || "") : "";
    if (extra) this.peekExtra.labelEl.setText(card.sentences ? "例句" : "补充说明");
    fill(this.peekExtra, extra, phraseHtml);
    this.peekBody.scrollTop = 0;
  }

  /** dictation: 遮住单词并藏释义; review: 只藏释义, 到点淡入。 */
  render(card, { dictation, review, deferHints = false }) {
    this.card = card;
    const zhFirst = Boolean(card.tableHeader === "中文" || card.zhEn);
    this.revealed = !(dictation || review);
    this.hintWaiting = Boolean(deferHints);
    this.el.toggleClass("is-paired", card.paired);
    this.el.toggleClass("is-zh-first", zhFirst);
    this.el.toggleClass("is-dictation", dictation);
    this.el.toggleClass("is-concealed", !this.revealed);
    this.el.removeClass("is-hinted");
    this.el.removeClass("is-hint-immediate");
    this.el.toggleClass("is-hint-waiting", this.hintWaiting);
    this.scoreEl.removeClass("is-visible");
    this.meaningEl.style.fontSize = "";

    this.wordEl.empty();
    this.annotationEl.empty();
    this.annotationEl.removeClass("is-ready");
    this.rootAnnotations = [];
    const word = this.wordEl.createSpan("mc-word-text");
    // 第一行可选显示语块 (意群): 有语块时整行换成语块, 不画词根线; 没有语块的卡仍显示单词
    const showPhrase = this.topLine === "phrase" && !card.paired && Boolean(card.phrase);
    let altOrder = 0;
    if (showPhrase) {
      word.innerHTML = phraseHtml(card.phrase);
    } else {
      const ranges = selectUnderlineRanges(card.rootRanges, card.word.length);
      let offset = 0;
      for (let i = 0; i < ranges.length; ) {
        const gap = card.word.slice(offset, ranges[i].start);
        if (gap) word.appendText(gap);
        // 连续紧邻的成分归为一组: 以第一个词根为深色基准向左右交替 (无词根时以首段为基准)
        let j = i + 1;
        while (j < ranges.length && ranges[j].start === ranges[j - 1].end) j++;
        let anchor = i;
        for (let k = i; k < j; k++) {
          if (ranges[k].kind === "root") { anchor = k; break; }
        }
        for (let k = i; k < j; k++) {
          const isAlt = Math.abs(k - anchor) % 2 === 1;
          const span = word.createSpan({ cls: isAlt ? "mc-word-part is-alt" : "mc-word-part", text: card.word.slice(ranges[k].start, ranges[k].end) });
          if (isAlt) span.style.setProperty("--mc-part-i", String(altOrder++));
        }
        offset = ranges[j - 1].end;
        i = j;
      }
      word.appendText(card.word.slice(offset));
    }
    this.hintAltCount = altOrder;
    this.hintReadyAt = altOrder > 0 && this.revealed && !this.hintWaiting && this.memoryHints !== false
      ? performance.now() + WORD_HINT_MOTION.delay + (altOrder - 1) * WORD_HINT_MOTION.stagger + WORD_HINT_MOTION.duration
      : 0;
    if (dictation) word.addClass("mc-mask");
    this.wordEl.toggleClass("is-multi", showPhrase || /\s/.test(card.word) || zhFirst);
    const showPhonetic = this.showPhonetic !== false && Boolean(card.phonetic) && !card.paired && !showPhrase;
    this.phoneticEl.empty();
    if (showPhonetic) {
      for (const token of card.phonetic.trim().split(/\s+/)) {
        this.phoneticEl.createSpan({ cls: "mc-phonetic-item", text: token });
      }
    }
    this.phoneticEl.toggleClass("is-hidden", !showPhonetic);
    this.dividerEl.toggleClass("has-phonetic", showPhonetic);

    // 英英对仗卡 / 中英口语卡的下半区是英文原文, 换用英文排版
    if (card.paired) this.meaningEl.setText(card.meaning);
    else this.meaningEl.innerHTML = meaningHtml(card.meaning, { highlightLeads: !card.plainMeaning });
    const examples = card.paired ? [] : exampleWords(card.examples || "");
    this.exampleWordsEl.empty();
    for (const text of examples) this.exampleWordsEl.createSpan({ cls: "mc-example-word", text });
    this.examplesEl.toggleClass("is-hidden", !examples.length);
    this.meaningEl.scrollTop = 0;
    this.meaningEl.parentElement.scrollTop = 0;
    this.hintEl.setText(dictation ? "轻点单词揭晓" : (card.zhEn ? "轻点揭晓英文" : "轻点揭晓释义"));

    // 换卡时收起, 不为新卡自动浮出: 要鼠标重新移到新单词上才出 (翻页时不打扰)
    this.dismissPeek();
    // 翻页前鼠标就停在单词 / 悬浮卡上: 保持悬停状态, 等新卡停稳后再核对鼠标位置并浮出
    if (this.resumeHover && this.hasPeek) {
      this.resumeHover = false;
      this.resuming = true;
      this.hovering = true;
      this.schedulePeek();
    } else {
      this.resumeHover = false;
      this.resuming = false;
      this.resumeRect = null;
    }
  }

  /** 单词尽量大, 放不下就缩: 单个词不折行, 多词短语最多三行。中文第一列卡片上下同字号。 */
  fit() {
    const el = this.wordEl;
    const boxWidth = el.clientWidth;
    if (!el.isConnected || !boxWidth) return;
    const width = this.el.clientWidth;
    el.style.paddingTop = "";
    el.style.paddingBottom = "";
    const zhFirst = Boolean(this.card && (this.card.tableHeader === "中文" || this.card.zhEn));
    if (zhFirst) {
      const upper = el.parentElement;
      const view = el.ownerDocument && el.ownerDocument.defaultView;
      const upperStyle = upper && view ? view.getComputedStyle(upper) : null;
      const padY = upperStyle ? (parseFloat(upperStyle.paddingTop) || 0) + (parseFloat(upperStyle.paddingBottom) || 0) : 0;
      const maxHeight = upper && upper.clientHeight ? Math.max(48, upper.clientHeight - padY) : 0;
      const max = Math.round(Math.min(15, Math.max(13, width * 0.042)));
      const min = 13;
      const fitsZh = (size) => {
        el.style.fontSize = `${size}px`;
        return el.scrollWidth <= boxWidth + 1 && (!maxHeight || el.scrollHeight <= maxHeight + 1);
      };
      let best = max;
      if (!fitsZh(max)) {
        let lo = min, hi = max - 1;
        best = min;
        while (lo <= hi) {
          const mid = (lo + hi) >> 1;
          if (fitsZh(mid)) { best = mid; lo = mid + 1; }
          else hi = mid - 1;
        }
      }
      el.style.fontSize = `${best}px`;
      this.meaningEl.style.fontSize = `${best}px`;
      this.placeRootMeanings();
      return;
    }
    this.meaningEl.style.fontSize = "";
    const multi = el.hasClass("is-multi");
    const max = Math.round(Math.min(multi ? 30 : 44, width * (multi ? 0.09 : 0.13)));
    const min = 16;
    const lineHeight = multi ? 1.3 : 1.15;
    const glyphRoom = 0.72; // 与 CSS 里 .mc-word 上下 padding (0.4em + 0.32em) 一致
    const fits = (size) => {
      el.style.fontSize = `${size}px`;
      return el.scrollWidth <= boxWidth + 1 && (!multi || el.scrollHeight <= size * (lineHeight * 3 + glyphRoom) + 2);
    };
    el.style.fontSize = `${max}px`;
    const sw = el.scrollWidth;
    const maxFits = sw <= boxWidth + 1 && (!multi || el.scrollHeight <= max * (lineHeight * 3 + glyphRoom) + 2);
    if (!maxFits) {
      let lo = min, hi = max - 1, best = min;
      if (!multi && sw > boxWidth + 1) {
        const est = Math.max(min, Math.min(max - 1, Math.floor((max * boxWidth) / sw)));
        if (fits(est)) { best = est; lo = est + 1; }
        else { hi = est - 1; }
      }
      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        if (fits(mid)) { best = mid; lo = mid + 1; }
        else hi = mid - 1;
      }
      if (el.style.fontSize !== `${best}px`) el.style.fontSize = `${best}px`;
    }
    this.placeRootMeanings();
  }

  /** 线只盖住成分字母的可见墨迹: 按首字母左侧、末字母右侧的实际侧边距收线, 不含字距与字形留白。 */
  fitRootLines() {
    const marks = this.wordEl.querySelectorAll(".mc-word-root");
    if (!marks.length) return;
    const doc = this.wordEl.ownerDocument;
    if (!this._measureCtx) this._measureCtx = doc.createElement("canvas").getContext("2d");
    const ctx = this._measureCtx;
    const style = doc.defaultView.getComputedStyle(marks[0]);
    ctx.font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
    if ("letterSpacing" in ctx) ctx.letterSpacing = style.letterSpacing === "normal" ? "0px" : style.letterSpacing;
    const trim = 3; // 再向内收 3px, 让线比字母略短一点点, 两端不顶到字形边缘。
    const minLine = 5; // 至少留出一个点 (与 CSS background-size: 5px 一致), 避免单字母或窄字形收没了。
    const insets = [];
    for (const mark of marks) {
      const text = mark.textContent;
      if (!text) { insets.push([0, 0]); continue; }
      const full = ctx.measureText(text).width;
      const first = ctx.measureText(text[0]);
      const last = ctx.measureText(text[text.length - 1]);
      const lsb = Math.max(0, -first.actualBoundingBoxLeft);
      const rsb = Math.max(0, last.width - last.actualBoundingBoxRight);
      const ink = full - lsb - rsb;
      if (ink >= minLine) {
        const pad = Math.min(trim, (ink - minLine) / 2);
        insets.push([lsb + pad, rsb + pad]);
      } else {
        const side = Math.max(0, (full - minLine) / 2);
        insets.push([side, side]);
      }
    }
    for (let i = 0; i < marks.length; i++) {
      marks[i].style.setProperty("--mc-root-inset-l", `${insets[i][0].toFixed(2)}px`);
      marks[i].style.setProperty("--mc-root-inset-r", `${insets[i][1].toFixed(2)}px`);
    }
  }

  /** 释义贴着本词根的线, 同侧释义各占互不重叠的横向空间。读写分批减少强制同步回流。 */
  placeRootMeanings() {
    this.annotationEl.removeClass("is-ready");
    this.fitRootLines();
    if (this.memoryHints === false || !this.rootAnnotations.length) return;
    const parent = this.annotationEl.offsetParent;
    const width = this.annotationEl.clientWidth;
    if (!parent || !width) return;

    // 1. 集中读取所有词根初始位置
    let box = layoutBox(this.annotationEl, parent);
    const items = [];
    for (const above of [false, true]) {
      const entries = this.rootAnnotations.filter(entry => entry.above === above)
        .map(entry => {
          const rect = layoutBox(entry.mark, parent);
          return { ...entry, center: rect.left + rect.width / 2 - box.left };
        }).sort((a, b) => a.center - b.center);
      entries.forEach((entry, i) => {
        entry.leftBound = i ? (entries[i - 1].center + entry.center) / 2 + 4 : 0;
        entry.rightBound = i + 1 < entries.length ? (entry.center + entries[i + 1].center) / 2 - 4 : width;
        items.push(entry);
      });
    }

    // 2. 集中写入 maxWidth
    for (const entry of items) {
      entry.label.style.maxWidth = `${Math.max(1, Math.min(180, entry.rightBound - entry.leftBound))}px`;
    }

    // 3. 集中测量每个释义标签的宽高 (仅触发一次回流)
    let aboveHeight = 0, belowHeight = 0;
    for (const entry of items) {
      entry.labelWidth = entry.label.offsetWidth;
      entry.labelHeight = entry.label.offsetHeight;
      if (entry.above) aboveHeight = Math.max(aboveHeight, entry.labelHeight);
      else belowHeight = Math.max(belowHeight, entry.labelHeight);
    }

    // 4. 集中写入 left 与字形区上下留白
    for (const entry of items) {
      entry.label.style.left = `${Math.max(entry.leftBound, Math.min(entry.center - entry.labelWidth / 2, entry.rightBound - entry.labelWidth))}px`;
    }
    this.wordEl.style.paddingTop = `calc(0.4em + ${aboveHeight ? aboveHeight + 8 : 0}px)`;
    this.wordEl.style.paddingBottom = `calc(0.32em + ${belowHeight ? belowHeight + 8 : 0}px)`;

    // 5. 集中读取留白后的最终位置与 ::after 线高 (仅触发一次回流)
    box = layoutBox(this.annotationEl, parent);
    const tops = items.map(({ mark, labelHeight, above }) => {
      const rect = layoutBox(mark, parent);
      const line = mark.ownerDocument.defaultView.getComputedStyle(mark, "::after");
      const thickness = parseFloat(line.borderBottomWidth) || 5;
      const lineTop = above ? rect.top + parseFloat(line.top)
        : rect.bottom - parseFloat(line.bottom) - thickness;
      const top = above ? lineTop - 6 - labelHeight : lineTop + thickness + 6;
      return `${top - box.top}px`;
    });

    // 6. 集中写入 top 并显露
    for (let i = 0; i < items.length; i++) {
      items[i].label.style.top = tops[i];
    }
    this.annotationEl.addClass("is-ready");
  }

  /** 听写但这个词没有录音: 单词照常遮着, 释义先亮出来, 看义拼词。 */
  hintMeaning() {
    if (!this.revealed) this.el.addClass("is-hinted");
  }

  isOnMask(target) {
    return Boolean(target && target.closest && target.closest(".mc-mask"));
  }

  reveal() {
    if (this.revealed) return false;
    this.revealed = true;
    if (!this.hintWaiting) this.el.addClass("is-hint-immediate");
    this.el.removeClass("is-concealed");
    this.hintReadyAt = this.hintAltCount > 0 && !this.hintWaiting && this.memoryHints !== false
      ? performance.now() + WORD_HINT_MOTION.immediateDelay + (this.hintAltCount - 1) * WORD_HINT_MOTION.stagger + WORD_HINT_MOTION.duration
      : 0;
    this.el.querySelectorAll(".mc-mask").forEach((m) => m.addClass("is-revealed"));
    this.schedulePeek();
    return true;
  }

  /**
   * 弹出当前分数。连续调用时弹窗不收起, 只让数字跳一下; 最后一次调用 SCORE_LINGER 毫秒后自动收起。
   * @param {{ changed?: boolean, down?: boolean, blocked?: boolean, hint?: string }} opts
   *   changed: 分数刚变过 (数字弹跳); down: 这次是减分 (绿色, 加分与单纯看分是原本的红色);
   *   blocked: 已到 0 或 5 的边界 (左右晃一下); hint: 小字说明
   */
  showScore({ changed = false, down = false, blocked = false, hint = "" } = {}) {
    if (!this.card) return;
    if (document.body.classList.contains("is-mobile")) {
      const leaf = this.el.closest(".workspace-leaf-content");
      const header = leaf && leaf.querySelector(".view-header");
      if (leaf && header) {
        if (this.scoreEl.parentElement !== leaf) leaf.appendChild(this.scoreEl);
        const top = Math.round(header.getBoundingClientRect().bottom - leaf.getBoundingClientRect().top + 4);
        this.scoreEl.style.top = `${Math.max(top, 4)}px`;
      }
    }
    const score = this.card.score;
    this.scoreNum.setText(String(score));
    this.scoreHint.setText(hint);
    this.scoreHint.toggleClass("is-hidden", !hint);
    this.scoreEl.toggleClass("is-zero", score === 0);
    this.scoreEl.toggleClass("is-down", down);
    this.scoreEl.addClass("is-visible");
    const restart = (cls) => {
      this.scoreEl.removeClass(cls);
      void this.scoreEl.offsetWidth; // 重新触发动画
      this.scoreEl.addClass(cls);
    };
    if (changed) restart("is-bump");
    if (blocked) restart("is-blocked");
    clearTimeout(this.scoreTimer);
    this.scoreTimer = setTimeout(() => this.scoreEl.removeClass("is-visible", "is-bump", "is-blocked"), SCORE_LINGER);
  }

  /** 分数弹窗是否正在显示 (用于「第一下只看分」)。 */
  get scoreShown() {
    return this.scoreEl.hasClass("is-visible");
  }

  destroy() {
    clearTimeout(this.scoreTimer);
    clearTimeout(this.peekTimer);
    clearTimeout(this.leaveTimer);
    this.el.ownerDocument.removeEventListener("pointermove", this.onPointerMove, true);
    this.scoreEl.remove();
    this.peekEl.remove();
  }
}

/** 选出需要切分的构词范围：按顺序保留所有构词成分（前缀、词根、后缀、连接成分）。 */
function selectUnderlineRanges(rootRanges, wordLength) {
  let end = 0;
  return (rootRanges || []).filter(range => {
    const ok = range.start >= end && range.end <= wordLength && range.end > range.start;
    if (ok) end = range.end;
    return ok;
  });
}

module.exports = { CardFace, selectUnderlineRanges };

},
"view/progress": function (module, exports, require) {
// 进度条: 只有一条滑杆, 填充色实时跟手, 松手才真正跳转。不显示计数, 不做悬浮气泡。

const { paintRange } = require("../ui/components");

class ProgressBar {
  /**
   * @param {{ onScrubStart(): void, onCommit(index): void }} handlers
   */
  constructor(parent, handlers) {
    this.handlers = handlers;
    this.el = parent.createDiv("mc-progress");
    this.track = this.el.createDiv("mc-progress-track");
    this.input = this.track.createEl("input", {
      cls: "mc-range mc-progress-range",
      attr: { type: "range", min: "0", max: "0", step: "1", value: "0" },
    });
    this.scrubbing = false;
    this.pointerDown = false;
    this.endTimer = null;

    // 阻止触摸与指针事件冒泡到 Obsidian 移动端外层抽屉手势，避免拖进度条时页面跟着滑动
    const stop = (e) => e.stopPropagation();
    for (const evt of ["touchstart", "touchmove", "touchend", "touchcancel", "pointerdown", "pointermove"]) {
      this.el.addEventListener(evt, stop, { passive: true });
    }

    this.scheduleEnd = () => {
      this.pointerDown = false;
      clearTimeout(this.endTimer);
      this.endTimer = setTimeout(this.end, 0);
    };
    this.end = () => {
      this.pointerDown = false;
      clearTimeout(this.endTimer);
      this.endTimer = null;
      if (!this.scrubbing) return;
      this.scrubbing = false;
      this.unbindWindow();
      this.el.removeClass("is-scrubbing");
      this.handlers.onCommit(Number(this.input.value));
    };

    const onDown = () => {
      if (this.input.disabled) return;
      this.pointerDown = true;
      this.begin();
    };
    this.input.addEventListener("pointerdown", onDown);
    this.input.addEventListener("touchstart", onDown, { passive: true });
    this.input.addEventListener("input", () => {
      this.paint();
      if (this.pointerDown) this.begin();
      else if (!this.scrubbing) this.handlers.onCommit(Number(this.input.value));
    });
    this.input.addEventListener("change", this.end);
    this.input.addEventListener("pointerup", this.scheduleEnd);
    this.input.addEventListener("touchend", this.scheduleEnd, { passive: true });
    this.input.addEventListener("pointercancel", this.end);
    this.input.addEventListener("touchcancel", this.end, { passive: true });
    this.input.addEventListener("lostpointercapture", this.end);
    this.input.addEventListener("blur", this.end);
  }

  bindWindow() {
    const win = this.input.ownerDocument?.defaultView || window;
    win.addEventListener("pointerup", this.scheduleEnd);
    win.addEventListener("pointercancel", this.end);
    win.addEventListener("touchend", this.scheduleEnd, { passive: true });
    win.addEventListener("touchcancel", this.end, { passive: true });
    win.addEventListener("blur", this.end);
  }

  unbindWindow() {
    const win = this.input.ownerDocument?.defaultView || window;
    win.removeEventListener("pointerup", this.scheduleEnd);
    win.removeEventListener("pointercancel", this.end);
    win.removeEventListener("touchend", this.scheduleEnd);
    win.removeEventListener("touchcancel", this.end);
    win.removeEventListener("blur", this.end);
  }

  begin() {
    clearTimeout(this.endTimer);
    this.endTimer = null;
    if (this.scrubbing) return;
    this.scrubbing = true;
    this.bindWindow();
    this.el.addClass("is-scrubbing");
    this.handlers.onScrubStart();
  }

  cancel() {
    this.pointerDown = false;
    clearTimeout(this.endTimer);
    this.endTimer = null;
    if (!this.scrubbing) return;
    this.scrubbing = false;
    this.unbindWindow();
    this.el.removeClass("is-scrubbing");
  }

  destroy() {
    this.cancel();
  }

  paint() {
    paintRange(this.input);
    this.track.style.setProperty("--mc-fill", this.input.style.getPropertyValue("--mc-fill"));
  }

  set(index, total) {
    this.input.max = String(Math.max(total - 1, 0));
    if (!this.scrubbing) this.input.value = String(index);
    this.input.disabled = total <= 1;
    this.paint();
  }
}

module.exports = { ProgressBar };

},
"view/controls": function (module, exports, require) {
// 控制栏: [顺序] [‹] [▶/❚❚] [›] [设置], 与 Memory App 一致。
// 按钮不设 aria-label: Obsidian 会把它显示成悬浮提示, 用户不需要。

const { icon, setIconEl } = require("../ui/icons");
const { SCORE_ORDER_MODES } = require("../constants");

class ControlBar {
  /** handlers: { order(e), prev(), play(), next(), settings() } */
  constructor(parent, handlers) {
    this.el = parent.createDiv("mc-controls");
    this.orderBtn = this.button("loop", "mc-side", handlers.order);
    this.button("prev", "mc-step", handlers.prev);
    this.playBtn = this.button("play", "mc-play", handlers.play);
    this.button("next", "mc-step", handlers.next);
    this.button("settings", "mc-side", handlers.settings);
  }

  button(name, cls, onClick) {
    const btn = this.el.createEl("button", { cls: `mc-ctrl ${cls}`, attr: { type: "button" } });
    btn.appendChild(icon(name));
    btn.addEventListener("click", (e) => { e.stopPropagation(); onClick(e); });
    return btn;
  }

  setOrder(order) {
    if (order === this._order) return;
    this._order = order;
    const scoreMode = SCORE_ORDER_MODES.find((m) => m.key === order);
    this.orderBtn.querySelectorAll(":scope > .mc-order-badge").forEach((el) => el.remove());
    if (scoreMode) {
      this.orderBtn.querySelectorAll(":scope > svg.mc-svg").forEach((s) => s.remove());
      this.orderBtn.createSpan({ cls: "mc-order-badge", text: scoreMode.badge });
    } else {
      setIconEl(this.orderBtn, order === "smart" ? "smart" : "loop");
    }
    this.orderBtn.toggleClass("is-smart", order === "smart");
    this.orderBtn.toggleClass("is-score", Boolean(scoreMode));
  }

  setPlaying(playing) {
    const next = Boolean(playing);
    if (next === this._playing) return;
    this._playing = next;
    setIconEl(this.playBtn, next ? "pause" : "play");
    this.playBtn.toggleClass("is-playing", next);
  }
}

module.exports = { ControlBar };

},
"view/gestures": function (module, exports, require) {
// 手势: 横向拖动卡片 = 翻页 (左滑下一张, 右滑上一张), 轻点 = 揭晓 / 看分与左右加减分。纵向滑动留给释义滚动。

const { MOTION } = require("../constants");

/**
 * @param {HTMLElement} stage   接收手势的区域 (卡片外起手也能翻)
 * @param {HTMLElement} card    跟手移动的卡片
 * @param {{ canStart(): boolean, onDragStart(): void, onTap(target, e): void, onCommit(direction, dx): void, onCancel(): void }} h
 */
function bindSwipe(stage, card, h) {
  let s = null;
  let touchEdge = false; // 从屏幕最左边缘起手时放行给 Obsidian 左侧栏手势

  const onTouchStart = (e) => {
    const t = e.touches && e.touches[0];
    touchEdge = Boolean(t && t.clientX <= 20);
    if (!touchEdge) e.stopPropagation();
  };
  const onTouchMove = (e) => {
    if (!touchEdge) e.stopPropagation();
  };
  const onTouchEnd = (e) => {
    if (!touchEdge) e.stopPropagation();
    touchEdge = false;
  };

  const onDown = (e) => {
    if (e.button > 0 || !h.canStart()) return;
    if (e.pointerType === "touch" && e.clientX <= 20) return;
    if (e.pointerType === "touch") e.stopPropagation();
    s = { x: e.clientX, y: e.clientY, t: performance.now(), dx: 0, dragging: false, id: e.pointerId };
  };

  const onMove = (e) => {
    if (!s || e.pointerId !== s.id) return;
    if (e.pointerType === "touch") e.stopPropagation();
    const dx = e.clientX - s.x;
    const dy = e.clientY - s.y;
    if (!s.dragging) {
      if (Math.abs(dy) > 12 && Math.abs(dy) > Math.abs(dx)) { s = null; return; } // 纵向: 交给滚动
      if (Math.abs(dx) < 8) return;
      if (!h.canStart()) { s = null; return; } // 按下之后才开始翻页 (键盘 / 自动播放): 不再跟手
      s.dragging = true;
      try { stage.setPointerCapture(e.pointerId); } catch (err) { /* 不支持就算了 */ }
      card.addClass("is-dragging");
      h.onDragStart();
    }
    s.dx = dx;
    card.style.transform = `translateX(${dx}px)`;
    e.preventDefault();
  };

  const onUp = (e) => {
    if (!s || e.pointerId !== s.id) return;
    const g = s;
    s = null;
    if (!g.dragging) {
      if (e.type === "pointerup" && Math.hypot(e.clientX - g.x, e.clientY - g.y) < 10) h.onTap(e.target, e);
      return;
    }
    card.removeClass("is-dragging");
    const velocity = g.dx / Math.max(performance.now() - g.t, 1);
    const width = stage.clientWidth || 360;
    if (Math.abs(g.dx) > width * MOTION.swipeThreshold || Math.abs(velocity) > MOTION.swipeVelocity) {
      h.onCommit(g.dx < 0 ? 1 : -1, g.dx);
    } else {
      card.animate(
        [{ transform: card.style.transform }, { transform: "translateX(0)" }],
        { duration: MOTION.snapBack, easing: "cubic-bezier(.2,1.3,.4,1)" },
      );
      card.style.transform = "";
      h.onCancel();
    }
  };

  stage.addEventListener("touchstart", onTouchStart, { passive: true });
  stage.addEventListener("touchmove", onTouchMove, { passive: true });
  stage.addEventListener("touchend", onTouchEnd, { passive: true });
  stage.addEventListener("touchcancel", onTouchEnd, { passive: true });
  stage.addEventListener("pointerdown", onDown);
  stage.addEventListener("pointermove", onMove, { passive: false });
  stage.addEventListener("pointerup", onUp);
  stage.addEventListener("pointercancel", onUp);
}

module.exports = { bindSwipe };

},
"view/autoplay": function (module, exports, require) {
// 自动播放节奏: 朗读 → 停顿 → 翻下一张。每一轮带代号, 任何打断 (手动翻页、拖动、换设置) 都让旧回调作废。

class Autoplay {
  /**
   * @param {{
   *   speak(): Promise<unknown>,        朗读当前卡 (发音关闭时立即结束)
   *   stopSpeech(): void,
   *   delayAfter(elapsed): number,      朗读用了 elapsed 秒之后还要停多久
   *   advance(): void,                  翻到下一张 (翻完会再调用 cycle)
   *   onState(on): void,
   * }} h
   */
  constructor(h) {
    this.h = h;
    this.on = false;
    this.generation = 0;
    this.timer = null;
  }

  start() {
    if (this.on) return;
    this.on = true;
    this.h.onState(true);
    this.cycle();
  }

  stop() {
    const was = this.on;
    this.on = false;
    this.interrupt();
    if (was) this.h.onState(false);
  }

  toggle() { this.on ? this.stop() : this.start(); }

  /** 打断当前这一轮但保持「正在自动播放」, 等卡片就位后再 cycle()。 */
  interrupt() {
    this.generation++;
    clearTimeout(this.timer);
    this.timer = null;
    this.h.stopSpeech();
  }

  /** 用新设置重新开始当前这一轮。 */
  restart() {
    if (!this.on) return;
    this.interrupt();
    this.cycle();
  }

  async cycle() {
    if (!this.on) return;
    const generation = ++this.generation;
    clearTimeout(this.timer);
    const started = performance.now();
    await this.h.speak();
    if (generation !== this.generation || !this.on) return;
    const delay = Math.max(this.h.delayAfter((performance.now() - started) / 1000), 0.05);
    this.timer = setTimeout(() => {
      if (generation !== this.generation || !this.on) return;
      this.h.advance();
    }, delay * 1000);
  }
}

module.exports = { Autoplay };

},
"view/dictation": function (module, exports, require) {
// 听写输入框: 放在幕布上 (卡片之外)。标签页够宽时贴在卡片右侧、与被遮住的单词同一水平线;
// 不够宽时排在卡片下面。
// 只管输入与判分结果的展示, 判分与改分由 CardView 决定。

const SPEAKER = '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4.5 9.5v5h3.2l4.3 3.6V5.9L7.7 9.5z"/><path d="M15.6 9.2a4 4 0 0 1 0 5.6"/><path d="M18.2 6.6a7.6 7.6 0 0 1 0 10.8"/></svg>';

const GAP = 28;        // 与卡片右边缘的距离
const EDGE = 16;       // 离标签页右边缘的最小距离
const HYSTERESIS = 12; // 临界宽度附近不来回切换
const SIDE_WIDTH = 240;   // 贴在卡片右侧时的宽度, 与 CSS .mc-dict.is-side 一致

class DictationPanel {
  /**
   * @param {HTMLElement} parent
   * @param {{
   *   onSubmit(typed: string): void,   回车
   *   onReplay(): void,                再听一遍
   *   onTyping(): void,                开始输入
   *   onNav(direction: number): void,  判分后 ← / → 翻页
   *   onScore(delta: number): void,    ↑ / ↓ 看分、加减分
   * }} h
   */
  constructor(parent, h) {
    this.h = h;
    this.locked = false;   // 已判分 (拼对), 输入框只读, 回车下一张
    this.retrying = false; // 拼错了, 等着照卡片再拼对一遍
    this.el = parent.createDiv("mc-dict is-hidden");
    this.el.createDiv({ cls: "mc-dict-label", text: "听写" });
    this.field = this.el.createDiv("mc-dict-field");
    this.input = this.field.createEl("input", {
      cls: "mc-dict-input",
      attr: {
        type: "text", placeholder: "拼写单词", // 不加 aria-label: Obsidian 会把它显示成黑色悬浮提示
        autocomplete: "off", autocorrect: "off", autocapitalize: "off", spellcheck: "false", enterkeyhint: "done",
      },
    });
    this.replay = this.field.createEl("button", { cls: "mc-dict-replay", attr: { type: "button", tabindex: "-1" } });
    this.replay.innerHTML = SPEAKER;
    // 按下时不抢输入框的焦点
    this.replay.addEventListener("pointerdown", (e) => e.preventDefault());
    this.replay.addEventListener("click", () => this.h.onReplay());
    this.badge = this.field.createSpan({ cls: "mc-dict-badge", attr: { "aria-hidden": "true" } });
    this.status = this.el.createDiv({ cls: "mc-dict-status", attr: { "aria-live": "polite" } });

    this.input.addEventListener("input", () => this.h.onTyping());
    this.input.addEventListener("keydown", (e) => {
      if (e.isComposing || e.metaKey || e.ctrlKey || e.altKey) return;
      let handled = true;
      if (e.key === "Enter") { if (!e.repeat) this.h.onSubmit(this.input.value); }
      else if (e.key === "ArrowUp") this.h.onScore(1);
      else if (e.key === "ArrowDown") this.h.onScore(-1);
      else if (e.key === "Tab") this.h.onReplay();
      else if (e.key === "Escape") this.input.blur();
      // 判分之后输入框只读, 左右键不再用来移动光标, 拿来翻页
      else if (this.locked && e.key === "ArrowRight") this.h.onNav(1);
      else if (this.locked && e.key === "ArrowLeft") this.h.onNav(-1);
      else handled = false;
      if (handled) { e.preventDefault(); e.stopPropagation(); }
    });
    this.reset();
  }

  get visible() { return !this.el.hasClass("is-hidden"); }

  show(on) { this.el.toggleClass("is-hidden", !on); }

  focus() { this.input.focus({ preventScroll: true }); }

  /** 新的一张卡: 清空并等待输入。 */
  reset() {
    this.locked = false;
    this.retrying = false;
    this.input.value = "";
    this.input.readOnly = false;
    this.input.placeholder = "拼写单词";
    this.el.removeClass("is-correct", "is-wrong", "is-locked", "is-shake");
    this.badge.setText("↵");
    this.status.setText("回车提交 · Tab 再听一遍");
  }

  /** 还没提交时改一下提示语 (比如这个词没有录音)。 */
  hint(note) {
    if (!this.locked && !this.retrying) this.status.setText(note);
  }

  /** 拼对: 锁住, 回车 / → 下一张。 */
  pass(note) {
    this.locked = true;
    this.retrying = false;
    this.input.readOnly = true;
    this.el.removeClass("is-wrong");
    this.el.addClass("is-locked", "is-correct");
    this.badge.setText("✓");
    this.status.setText(note);
  }

  /** 拼错: 清空, 照着揭晓的卡片再拼对一遍才能下一张 (不再计分)。 */
  retry(note) {
    this.retrying = true;
    this.input.value = "";
    this.input.placeholder = "照着再拼一遍";
    this.el.addClass("is-wrong");
    this.status.setText(note);
    this.shake();
  }

  /** 输入框左右晃一下。 */
  shake() {
    this.el.removeClass("is-shake");
    void this.el.offsetWidth; // 重新触发动画
    this.el.addClass("is-shake");
  }

  /**
   * 够宽就贴到卡片右侧 (输入框中线对齐单词), 否则留在卡片下面的文档流里。
   * 只用不受翻页动画 (transform) 影响的布局尺寸; 是否够宽按「贴右侧时卡片的宽度」估算, 两种摆法结论一致, 不会来回跳。
   */
  place({ view, root, stage, card, word }) {
    if (!this.visible || !stage.clientWidth) return;
    const el = this.el;
    const wasSide = el.hasClass("is-side");
    const flowHeight = wasSide ? 0 : el.offsetHeight + 14;
    const cardWidth = Math.min(stage.clientWidth, (stage.clientHeight + flowHeight) * 430 / 932);
    const viewBox = view.getBoundingClientRect();
    const stageBox = stage.getBoundingClientRect();
    const centerX = stageBox.left + stageBox.width / 2;
    const room = viewBox.right - EDGE - (centerX + cardWidth / 2 + GAP + SIDE_WIDTH);
    const side = room >= (wasSide ? 0 : HYSTERESIS);
    el.toggleClass("is-side", side);
    if (!side) {
      el.style.left = "";
      el.style.top = "";
      return;
    }
    const rootBox = root.getBoundingClientRect();
    const wordCenter = stageBox.top + card.offsetTop + word.offsetTop + word.offsetHeight / 2;
    const fieldCenter = this.field.offsetTop + this.field.offsetHeight / 2;
    el.style.left = `${Math.round(centerX + card.offsetWidth / 2 + GAP - rootBox.left)}px`;
    el.style.top = `${Math.round(wordCenter - rootBox.top - fieldCenter)}px`;
  }
}

module.exports = { DictationPanel };

},
};
const __cache = {};
const __resolve = (fromId, request) => {
  const parts = fromId.split("/").slice(0, -1);
  for (const seg of request.split("/")) {
    if (seg === "..") parts.pop();
    else if (seg !== "." && seg !== "") parts.push(seg);
  }
  const base = parts.join("/");
  return base in __defs ? base : base + "/index";
};
function __load(id) {
  if (__cache[id]) return __cache[id].exports;
  const module = (__cache[id] = { exports: {} });
  __defs[id].call(module.exports, module, module.exports, (request) =>
    request.startsWith(".") ? __load(__resolve(id, request)) : require(request));
  return module.exports;
}
module.exports = __load("index");
