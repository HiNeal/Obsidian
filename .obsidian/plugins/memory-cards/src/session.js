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
