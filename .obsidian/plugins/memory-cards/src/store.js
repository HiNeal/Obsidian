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
