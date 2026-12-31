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
