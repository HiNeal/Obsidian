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
