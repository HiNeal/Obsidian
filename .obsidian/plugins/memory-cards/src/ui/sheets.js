// 三个弹窗: 播放顺序、设置、切换卡组。全部继承 Sheet, 纯文字, 不放图标。
// 只通过 view 的公开方法改状态, 不直接碰卡片 DOM。

const { Platform } = require("obsidian");
const { Sheet } = require("./sheet");
const { toggle, rangeField } = require("./components");
const { LIMITS, DECK_ROOTS, SCORE_ORDER_MODES } = require("../constants");
const { SCORE_MAX } = require("../score");
const { isHeadingScope } = require("../tableScopes");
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
    this.row(basic, { title: "智能播放", desc: "每张表各自按评分从高到低", selected: current === "smart", onClick: choose("smart") });

    const headings = this.view.headings || [];
    const currentScope = this.view.tableKey ?? null;
    if (headings.length > 1 || currentScope != null) {
      const chooseScope = (key) => () => { this.close(); this.view.selectScope(key); };
      const byHeading = this.group(body, { label: "按标题", footnote: "同一标题下的表格合为一个卡片组, 各自记住进度。" });
      const totalCount = (this.view.allCards || cards).length;
      this.row(byHeading, {
        title: "整篇笔记",
        desc: `共 ${totalCount} 个词`,
        selected: currentScope == null,
        onClick: chooseScope(null),
      });
      if (currentScope != null && !isHeadingScope(currentScope)) {
        const table = (this.view.tables || []).find((t) => t.key === currentScope);
        if (table) {
          this.row(byHeading, {
            title: table.label,
            desc: `当前单表 · ${table.count} 个词`,
            selected: true,
            onClick: chooseScope(table.key),
          });
        }
      }
      for (const h of headings) {
        this.row(byHeading, {
          title: h.label,
          desc: h.tableCount > 1 ? `${h.tableCount} 张表 · ${h.count} 个词` : `${h.count} 个词`,
          selected: currentScope === h.key,
          onClick: chooseScope(h.key),
        });
      }
    }
  }
}

/** 设置: 学习方式、自动播放、复习、发音、卡组, 合在一个弹窗里。 */
class SettingsSheet extends Sheet {
  constructor(app, view) {
    super(app, { title: "设置", host: view.contentEl });
    this.view = view;
  }

  build(body) {
    const view = this.view;
    const prefs = view.prefs;
    const session = view.session;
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

    const play = this.group(body, { label: "播放", footnote: "发音只读单词本身, 没有录音就跳过。" });
    this.block(play, rangeField({
      title: reviewOn ? "释义后停顿" : "读完后停顿", ...LIMITS.interval, value: prefs.interval, format: seconds,
      onInput: (v) => view.setPause(v),
    }).el);
    this.row(play, {
      title: "播放发音",
      trailing: toggle({ value: view.store.speech, onChange: (v) => view.setSpeech(v) }).el,
    });

    const deck = this.group(body, { label: "卡组" });
    this.row(deck, {
      title: "在笔记中定位本词", desc: session.card ? session.card.word : "", disabled: !session.card,
      onClick: () => { this.close(); view.backToNote(); },
    });
    this.row(deck, {
      title: "切换卡组", desc: baseName(view.deckPath),
      onClick: () => { this.close(); view.openDeckSheet(); },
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
  constructor(app, { store, currentPath, onChoose, host = null }) {
    super(app, { title: "切换卡组", host });
    this.store = store;
    this.currentPath = currentPath;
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
    const choose = (path) => () => { this.close(); this.onChoose(path); };
    const addRow = (group, item) => this.row(group, {
      title: item.title, desc: item.folder, selected: item.path === this.currentPath, onClick: choose(item.path),
    });

    if (!tokens.length) {
      const byPath = new Map(all.map((item) => [item.path, item]));
      const recent = this.store.recent.map((p) => byPath.get(p)).filter(Boolean);
      if (recent.length) {
        const group = this.group(body, { label: "最近学习" });
        recent.forEach((item) => addRow(group, item));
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

module.exports = { OrderSheet, SettingsSheet, RoundSheet, DeckSheet, ScopeSheet, DeleteConfirmSheet };
