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
