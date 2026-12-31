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
