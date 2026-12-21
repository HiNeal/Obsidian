const { isChunkHeader, isPhraseHeadHeader } = require("../shared/headers");
const { Platform } = require("obsidian");
const { BASE_FILE, applyHeaderSlot, applySlot, flattenChunk, hiddenColumnsFor, hidePhraseMeaning, hideWordCellPhonetic, inlineSegments, markBaseTable, markChunkMeaning, markColumnTable, markHiddenColumns, slotLines, sortTableByScore } = require("./columns");
const { cellMarkdown, headerText, wordColumnIndex } = require("./dom");
const { detailColumn, libraryKind } = require("./library");
const { EN_POS, frontContextEnglish, senseLeadRanges } = require("./reading");
const { articleNotePath, isPluginExcludedNote } = require("../shared/notes");

// 阅读、听力文章里的 `# 单词` / `# 短语` 表按 02. word / 03. phrase 的词表规则显示; 源码不变。
function displayPath(path, firstHeader) {
  if (!articleNotePath(path)) return path;
  if (firstHeader === "单词" || firstHeader === "答案词") return "02. word/__article__.md";
  if (isPhraseHeadHeader(firstHeader)) return "03. phrase/__article__.md";
  return path;
}

function markBaseExampleTable(table) {
  const headerRow = table.querySelector("thead tr, tr");
  if (!headerRow) return;
  const headers = Array.from(headerRow.querySelectorAll("th, td")).map(headerText);
  // Overview tables remain untouched. Read only the current row's third cell.
  const visibleHeaders = headers.filter(name => name !== "评分" && name !== "同义词" && name !== "例句");
  if (visibleHeaders.length !== 3 || headers[1] !== "释义" || headers[2] !== "例子") return;
  table.classList.add("hd-base-examples-table");
  markHiddenColumns(table, [2]);
  for (const row of table.querySelectorAll("tbody tr")) {
    if (row.cells.length === headers.length && row.cells[0].tagName === "TD") row.classList.add("hd-row");
  }
}

// 单词库、短语库以及文章词表的「意群」列隐藏进悬浮卡片，表格只保留「词头 | 释义」两列。
function contextCardColumn(names, path) {
  path = displayPath(path, names[0]);
  if (!["word", "phrase", "context"].includes(libraryKind(path)) || !names.includes("释义")) return -1;
  const word = isChunkHeader(names[0]) ? 1 : 0;
  return names.findIndex((name, i) => i !== word && (isChunkHeader(name) || name === "短语"));
}

function markContextCard(table, names, path, hidden) {
  const context = contextCardColumn(names, path);
  table.classList.toggle("hd-context-card", context >= 0);
  if (context < 0) return hidden;
  table.classList.add("hd-meaning-visible");
  return [...new Set([...hidden.filter(i => names[i] !== "释义"), context])];
}

// 默认只显示词头与释义两列；桌面端开启「展示记忆列」后在第三列展示「记忆」列。
// 音标列(第二列, 显示层始终隐藏)存在时, 释义列后移, 不能再按「前两列」取。
function mobileHiddenColumns(headers, showMemoryColumn = false) {
  const names = headers.map(headerText);
  const keep = new Set([0, names[1] === "音标" && names.includes("释义") ? names.indexOf("释义") : 1]);
  if (showMemoryColumn && !Platform.isMobile && names.includes("记忆")) keep.add(names.indexOf("记忆"));
  return names.map((_, i) => i).filter(i => !keep.has(i));
}

const isWritingPath = (path) => (path || "").replace(/^a\. language\//, "").startsWith("07. writing/");

// settings: 单词表三列设置 (vocabColumn1/2/3) 与按评分排序 (sortTablesByScore), 见 audio/settings.js。
function markTable(table, path, settings = {}) {
  // 所有含「评分」列的表 (含 Base 表、短语表、文章词表) 按配置决定是否 5 → 0 显示排序。
  sortTableByScore(table, Boolean(settings.sortTablesByScore));
  const rawHeaderRow = table.querySelector("thead tr, tr");
  const rawFirstHeader = rawHeaderRow ? headerText(rawHeaderRow.querySelector("th, td") || {}) : "";
  const writingSlotTable = isWritingPath(path) && rawFirstHeader !== "单词" && rawFirstHeader !== "答案词";
  // 最佳释义排到最前: 所有带「释义」列的表同一规则; 紫色首词只给单词表。
  markMeaningLeads(table, !writingSlotTable && !["phrase", "context"].includes(libraryKind(path)));
  if (isPluginExcludedNote(path)) return markBaseExampleTable(table);
  const headerRow = table.querySelector("thead tr, tr");
  if (!headerRow) return;
  if (BASE_FILE.test(path)) return markBaseTable(table);
  path = displayPath(path, headerText(headerRow.querySelector("th, td") || {}));
  // 短语库保留可见释义, 词头挂载与单词表相同的高亮按钮。
  if ((path || "").replace(/^a\. language\//, "").startsWith("03. phrase/")) {
    table.classList.add("hd-meaning-visible");
    const headers = Array.from(headerRow.querySelectorAll("th, td"));
    const wordCol = wordColumnIndex(table);
    if (isPhraseHeadHeader(headerText(headers[wordCol] || {}))) {
      table.classList.add("hd-phrase-library");
      for (const row of table.querySelectorAll("tbody tr")) {
        if (row.cells[wordCol]?.tagName !== "TD") continue;
        row.classList.add("hd-row");
        row.cells[wordCol].classList.add("hd-word-cell");
      }
    }
    const hidden = headers.map((_, i) => i).filter(i => i > 1);
    markHiddenColumns(table, markContextCard(table, headers.map(headerText), path, hidden));
    return;
  }
  const headers = Array.from(headerRow.querySelectorAll("th, td"));
  // 写作卡槽表 (`| <卡槽> | 释义 |` 或 `| <卡槽> | 释义 | 例句 |`): 显示前两列, 隐藏「例句」列并在悬停行时以卡片展示例句。
  if (writingSlotTable) {
    table.classList.remove("hd-column-table");
    delete table.dataset.hdHidden;
    for (const lead of table.querySelectorAll(".hd-sense-lead")) lead.replaceWith(...lead.childNodes);
    table.classList.add("hd-meaning-visible");
    const hasExampleCol = headers.some((h) => headerText(h) === "例句");
    table.classList.toggle("hd-writing-example-table", hasExampleCol);
    for (const row of table.querySelectorAll("tr")) {
      const isDataRow = row.cells[0]?.tagName === "TD";
      row.classList.toggle("hd-row", hasExampleCol && isDataRow);
    }
    markHiddenColumns(table, []);
    return;
  }
  const hidden = hiddenColumnsFor(headers);
  if (hidden) {
    markColumnTable(table, Platform.isMobile ? headers.map((_, i) => i).filter(i => i > 1) : hidden);
    return;
  }
  const decompCol = detailColumn(headers.map(headerText));
  const wordCol = wordColumnIndex(table);
  const chunkCol = headers.findIndex((h, i) => i !== wordCol && (headerText(h) === "短语" || isChunkHeader(headerText(h))));
  // 其余表型不做卡片处理, 但评分列仍要隐藏
  if (chunkCol < 0) return markHiddenColumns(table, []);
  const isVocab = decompCol >= 0;
  const isPhrase = !isVocab && chunkCol >= 0;
  if (!isVocab && !isPhrase) return markHiddenColumns(table, []);
  table.classList.add(isVocab ? "hd-decomp-table" : "hd-phrase-table");
  const hiddenColumns = mobileHiddenColumns(headers, settings.vocabColumn3 === "memory");
  markHiddenColumns(table, markContextCard(table, headers.map(headerText), path, hiddenColumns));
  for (const row of table.querySelectorAll("tr")) {
    const cells = row.querySelectorAll("th, td");
    if (!cells[0] || cells[0].tagName !== "TD") continue;
    row.classList.add("hd-row");
    if (cells[wordCol]) cells[wordCol].classList.add("hd-word-cell");
    if (isVocab) hideWordCellPhonetic(cells[wordCol]);
    if (isPhrase) hidePhraseMeaning(cells[wordCol]);
    if (cells[chunkCol]) flattenChunk(cells[chunkCol]);
  }
  // 必须在 flattenChunk、词头音标处理之后: 三列显示会把格子内容收进隐藏的包装里。
  const hasExplicitMeaning = headers.some((h) => headerText(h) === "释义");
  if (isVocab && hasExplicitMeaning) return markVocabSlots(table, headerRow, headers.map(headerText), path, settings, wordCol);
  if (isVocab && !Platform.isMobile && !hasExplicitMeaning) markChunkMeaning(table, headerRow, chunkCol, decompCol);
}

// 单词表三列显示 (设置 → 单词表):
//   第一列 单词 | 语块 (语块中的靶心词紫色); 第二列 释义 | 英意 | 记忆; 第三列 无 | 释义 | 记忆 | 同义词。
// 只决定显示哪一列、用哪一列的内容; 列位不动, 其余列隐藏进悬浮卡片。
const SLOT_LABELS = { chunk: "语块", zh: "释义", en: "英意", memory: "记忆", synonym: "同义词" };

function vocabPlan(names, wordCol, settings) {
  const zh = names.indexOf("释义");
  const chunk = names.findIndex((n, i) => i !== wordCol && isChunkHeader(n));
  const en = names.findIndex((n) => n === "英意" || n === "拆解");
  const memory = names.indexOf("记忆");
  const synonym = names.indexOf("同义词");
  let col2Kind = null;
  let col2Source = -1;
  if (settings.vocabColumn2 === "en" && en >= 0) {
    col2Kind = "en";
    col2Source = en;
  } else if (settings.vocabColumn2 === "memory" && memory >= 0) {
    col2Kind = "memory";
    col2Source = memory;
  }
  let third = -1;
  let thirdKind = null;
  let thirdSource = -1;
  if (settings.vocabColumn3 === "memory") {
    third = memory;
  } else if (settings.vocabColumn3 === "synonym" && synonym >= 0) {
    third = memory >= 0 ? memory : synonym;
    if (third !== synonym) {
      thirdKind = "synonym";
      thirdSource = synonym;
    }
  } else if (settings.vocabColumn3 === "zh" && zh >= 0) {
    // 第三列宿主必须排在第二列(释义)之后: 优先用记忆列, 无记忆列时回退到英意或同义词列。
    const host = [memory, en, synonym].find((i) => i > zh);
    if (host !== undefined) {
      third = host;
      thirdKind = "zh";
      thirdSource = zh;
    }
  }
  return {
    zh,
    chunk: settings.vocabColumn1 === "chunk" ? chunk : -1,
    col2Kind,
    col2Source,
    third,
    thirdKind,
    thirdSource,
  };
}

function englishSlotLines(enCell, zhCell) {
  const enMd = cellMarkdown(enCell);
  const zhMd = zhCell ? cellMarkdown(zhCell) : "";
  const ordered = zhMd ? frontContextEnglish(zhMd, enMd) : { en: enMd, marked: [] };
  return ordered.en.split(/<br\s*\/?>/i).map((raw, i) => {
    const line = raw.trim();
    if (!ordered.marked?.[i] || !line) return inlineSegments(line);
    const pm = line.match(EN_POS);
    if (pm) return [{ text: `${pm[1]} `, bold: false, mark: false }, { text: pm[2] || "", bold: true, mark: false }];
    return [{ text: line, bold: true, mark: false }];
  });
}

function markVocabSlots(table, headerRow, names, path, settings, wordCol) {
  const plan = vocabPlan(names, wordCol, settings);
  const visible = [wordCol, plan.zh, plan.third].filter((i) => i >= 0);
  const hidden = names.map((_, i) => i).filter((i) => !visible.includes(i));
  markHiddenColumns(table, markContextCard(table, names, path, hidden));
  const leads = !["phrase", "context"].includes(libraryKind(path))
    && !(/短语|词块|^表达$/.test(names[wordCol] || "") || isPhraseHeadHeader(names[wordCol] || ""));
  const slot = (cell, lines, chunk = false, kind = "") => {
    if (!cell) return null;
    // 语块列为空时保留词头原文; 英意、记忆、同义词、第三列释义为空时显示空白, 不回退原文。
    const usable = chunk ? (lines && lines.some((line) => line.length) ? lines : null) : lines || null;
    return applySlot(cell, usable, chunk, kind);
  };
  for (const row of table.querySelectorAll("tr")) {
    const cells = Array.from(row.querySelectorAll("th, td"));
    if (row === headerRow) {
      applyHeaderSlot(cells[wordCol], plan.chunk >= 0 ? SLOT_LABELS.chunk : null);
      applyHeaderSlot(cells[plan.zh], plan.col2Source >= 0 ? SLOT_LABELS[plan.col2Kind] : null);
      if (plan.third >= 0) applyHeaderSlot(cells[plan.third], plan.thirdSource >= 0 ? SLOT_LABELS[plan.thirdKind] : null);
      continue;
    }
    if (!cells[0] || cells[0].tagName !== "TD") continue;
    slot(cells[wordCol], plan.chunk >= 0 ? slotLines(cells[plan.chunk], "chunk") : null, true, "chunk");
    if (cells[plan.zh]) cells[plan.zh].classList.toggle("hd-meaning-cell", plan.col2Source < 0);
    const col2Lines = plan.col2Source >= 0
      ? (plan.col2Kind === "en" ? englishSlotLines(cells[plan.col2Source], cells[plan.zh]) : slotLines(cells[plan.col2Source], plan.col2Kind))
      : null;
    slot(cells[plan.zh], col2Lines, false, plan.col2Kind || "");
    if (plan.third >= 0 && cells[plan.third]) {
      cells[plan.third].classList.toggle("hd-meaning-cell", plan.thirdKind === "zh");
      const display = slot(cells[plan.third], plan.thirdSource >= 0 ? slotLines(cells[plan.thirdSource], plan.thirdKind) : null, false, plan.thirdKind || "");
      if (display && plan.thirdKind === "zh") decorateMeaningDisplay(display, leads);
    }
  }
}

// 释义列每个语义方向(括号外 `;` 分隔)的第一个释义(括号外 `,` 之前)套 .hd-sense-lead; 编辑态跳过。
function collectTextNodes(node, out) {
  if (node.nodeType === 3) {
    if (node.nodeValue) out.push(node);
    return;
  }
  if (node.nodeType !== 1) return;
  if (node.matches(".cm-editor, button, .hd-sense-lead, .hd-meaning-pos, .hd-slot-display")) return;
  for (const child of Array.from(node.childNodes)) collectTextNodes(child, out);
}

function wrapLineLeads(lineNodes) {
  const textNodes = [];
  for (const n of lineNodes) collectTextNodes(n, textNodes);
  if (!textNodes.length) return;
  let lineText = "";
  const spans = [];
  for (const node of textNodes) {
    const start = lineText.length;
    lineText += node.nodeValue;
    spans.push({ node, start, end: lineText.length });
  }
  const ranges = senseLeadRanges(lineText, true);
  if (!ranges.length) return;
  for (const item of spans) {
    const hits = [];
    for (const [a, b] of ranges) {
      const s = Math.max(a, item.start), e = Math.min(b, item.end);
      if (e > s) hits.push([s - item.start, e - item.start]);
    }
    if (!hits.length) continue;
    const text = item.node.nodeValue;
    const frag = document.createDocumentFragment();
    let pos = 0;
    for (const [s, e] of hits) {
      if (s > pos) frag.appendChild(document.createTextNode(text.slice(pos, s)));
      const el = document.createElement("span");
      el.className = "hd-sense-lead";
      el.textContent = text.slice(s, e);
      frag.appendChild(el);
      pos = e;
    }
    if (pos < text.length) frag.appendChild(document.createTextNode(text.slice(pos)));
    item.node.replaceWith(frag);
  }
}

// 渲染层: 释义格里 **...** 标的本篇最佳释义所在行提到最前, 它所在的整个义项 (括号外 ; 之间的一段, 含括号补充)
// 排到词性之后第一位, 保持加粗。源码不变; 旧写法 ==...== 同样处理并改为加粗。与 frontContextSense (reading.js) 同一规则。
const SENSE_MARKER = new Set(["STRONG", "B", "MARK"]);
const POS_LEAD = /^[a-z]+\.\s+/;
const hasMarker = (nodes) => nodes.some(n => SENSE_MARKER.has(n.nodeName));

// 一行节点按括号外的 ; / ； 切成义项, 每个义项是节点数组 (文本节点会被切开, 元素节点整体归入所在义项)。
function splitSenseNodes(nodes) {
  const senses = [[]];
  let depth = 0;
  const track = (text) => {
    for (const ch of text) {
      if (ch === "(" || ch === "（") depth++;
      else if ((ch === ")" || ch === "）") && depth > 0) depth--;
    }
  };
  for (const node of nodes) {
    if (node.nodeType !== 3) { senses[senses.length - 1].push(node); track(node.textContent || ""); continue; }
    let buf = "";
    for (const ch of node.nodeValue) {
      if ((ch === ";" || ch === "；") && depth === 0) {
        if (buf) senses[senses.length - 1].push(document.createTextNode(buf));
        senses.push([]);
        buf = "";
        continue;
      }
      if (ch === "(" || ch === "（") depth++;
      else if ((ch === ")" || ch === "）") && depth > 0) depth--;
      buf += ch;
    }
    if (buf) senses[senses.length - 1].push(document.createTextNode(buf));
  }
  // 去掉每个义项首尾空白
  return senses.map((sense) => {
    const list = sense.slice();
    if (list[0]?.nodeType === 3) {
      const t = list[0].nodeValue.replace(/^\s+/, "");
      t ? (list[0] = document.createTextNode(t)) : list.shift();
    }
    const last = list.length - 1;
    if (list[last]?.nodeType === 3) {
      const t = list[last].nodeValue.replace(/\s+$/, "");
      t ? (list[last] = document.createTextNode(t)) : list.pop();
    }
    return list;
  }).filter(sense => sense.length);
}

// lines: 每行的节点数组。返回 { hit, front }: 标记所在行号与重排后的该行节点; 没有标记或已在最前时返回 null。
function frontMarkedSense(lines) {
  const hit = lines.findIndex(hasMarker);
  if (hit < 0) return null;
  const nodes = lines[hit].slice();
  let pos = [];
  const lead = nodes[0]?.nodeType === 3 ? nodes[0].nodeValue.match(POS_LEAD) : null;
  if (lead) {
    pos = [document.createTextNode(lead[0])];
    const rest = nodes[0].nodeValue.slice(lead[0].length);
    rest ? (nodes[0] = document.createTextNode(rest)) : nodes.shift();
  }
  const senses = splitSenseNodes(nodes);
  const k = senses.findIndex(hasMarker);
  const legacy = senses[k].some(n => n.nodeName === "MARK");
  // 已经在第一行的第一个义项: 不动 DOM (幂等, 重复渲染不会反复改写)。
  if (hit === 0 && k === 0 && !legacy) return null;
  const best = senses[k].map((n) => {
    if (n.nodeName !== "MARK") return n;
    const strong = document.createElement("strong");
    strong.append(...n.childNodes);
    return strong;
  });
  const front = [...pos];
  [best, ...senses.filter((_, i) => i !== k)].forEach((sense, i) => {
    if (i) front.push(document.createTextNode("; "));
    front.push(...sense);
  });
  return { hit, front };
}

// 词性前缀 (v. / n. / adj. 等) 套 .hd-meaning-pos, 颜色与卡片 .mc-pos (--mc-ink-3) 一致。
const MEANING_POS_LEAD = /^(\s*)((?:n|v|vb|vt|vi|adj|adv|prep|conj|pron|int|det|num|abbr|exclam|art|aux|modal|phr|prefix|suffix|comb)\.)(\s+[\s\S]*)$/;
function wrapLinePos(lineNodes) {
  const first = lineNodes[0];
  if (!first || first.nodeType !== 3) return;
  const m = first.nodeValue.match(MEANING_POS_LEAD);
  if (!m) return;
  const frag = document.createDocumentFragment();
  const inserted = [];
  if (m[1]) {
    const lead = document.createTextNode(m[1]);
    frag.appendChild(lead);
    inserted.push(lead);
  }
  const el = document.createElement("span");
  el.className = "hd-meaning-pos";
  el.textContent = m[2];
  frag.appendChild(el);
  inserted.push(el);
  const rest = document.createTextNode(m[3]);
  frag.appendChild(rest);
  inserted.push(rest);
  first.replaceWith(frag);
  lineNodes.splice(0, 1, ...inserted);
}

function decorateMeaningDisplay(host, leads) {
  let bucket = [];
  const lines = [];
  for (const child of Array.from(host.childNodes)) {
    if (child.nodeName === "BR") {
      if (bucket.length) lines.push(bucket);
      bucket = [];
    } else {
      bucket.push(child);
    }
  }
  if (bucket.length) lines.push(bucket);
  for (const line of lines) wrapLinePos(line);
  if (leads) for (const line of lines) wrapLineLeads(line);
}

function markMeaningLeads(table, leads = true) {
  if (typeof document === "undefined") return;
  const headerRow = table.querySelector("thead tr, tr");
  if (!headerRow) return;
  const headers = Array.from(headerRow.querySelectorAll("th, td")).map(headerText);
  if (/短语|词块|^表达$/.test(headers[wordColumnIndex(table)] || "") || isPhraseHeadHeader(headers[wordColumnIndex(table)] || "")) leads = false;
  const meaningCol = headers.indexOf("释义");
  if (meaningCol < 0) return;
  for (const row of table.querySelectorAll("tbody tr")) {
    const cell = row.cells[meaningCol];
    if (!cell || cell.tagName !== "TD") continue;
    cell.classList.add("hd-meaning-cell");
    if (cell.querySelector(".cm-editor, .hd-sense-lead, .hd-meaning-pos, .hd-slot-display")) continue;
    const host = cell.querySelector(":scope > .table-cell-wrapper") || cell;
    // 按 <br> 分行, 记下每行前面连着几个 <br> (词性之间的 <br><br> 空行要原样保留)。
    let bucket = [], run = 0;
    const lines = [], breaks = [];
    for (const child of Array.from(host.childNodes)) {
      if (child.nodeName === "BR") {
        if (bucket.length) lines.push(bucket);
        bucket = [];
        run++;
      } else {
        if (!bucket.length) breaks.push(lines.length ? run : 0);
        run = 0;
        bucket.push(child);
      }
    }
    if (bucket.length) lines.push(bucket);
    let ordered = lines;
    const moved = frontMarkedSense(lines);
    if (moved) {
      const order = [moved.hit, ...lines.map((_, i) => i).filter(i => i !== moved.hit)];
      ordered = order.map(i => i === moved.hit ? moved.front : lines[i]);
      // 被提前那行原来前面的换行数交给原来的第一行。
      const gaps = order.map(i => i === 0 ? breaks[moved.hit] : breaks[i]);
      gaps[0] = 0;
      const br = (n) => Array.from({ length: n || 1 }, () => document.createElement("br"));
      host.replaceChildren(...ordered.flatMap((line, i) => i ? [...br(gaps[i]), ...line] : line));
    }
    for (const line of ordered) wrapLinePos(line);
    if (leads) for (const line of ordered) wrapLineLeads(line);
  }
}

module.exports = { markBaseExampleTable, markTable, markMeaningLeads, contextCardColumn, vocabPlan };
