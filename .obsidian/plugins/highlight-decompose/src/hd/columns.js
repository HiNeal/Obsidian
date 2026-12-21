const { isChunkHeader } = require("../shared/headers");
const { cellMarkdown, createSpan, headerText } = require("./dom");
const { appendMeaningInline } = require("./reading");

// Moves everything from the first <br><br> of a phrase cell into a hidden span.
// Text is moved, not removed, so table-sound still reads the headword (it splits
// innerHTML at the first <br>) and the cell's textContent is unchanged.
function hidePhraseMeaning(cell) {
  const root = cell.querySelector(":scope > .table-cell-wrapper") || cell;
  if (root.querySelector(".hd-phrase-meaning, .cm-editor")) return;
  const first = firstDoubleBreak(root);
  if (!first || !root.lastChild) return;
  const before = document.createRange();
  before.setStart(root, 0);
  before.setEndBefore(first);
  if (!before.toString().trim()) return;
  const range = document.createRange();
  range.setStartBefore(first);
  range.setEndAfter(root.lastChild);
  const span = document.createElement("span");
  span.className = "hd-phrase-meaning";
  span.appendChild(range.extractContents());
  root.appendChild(span);
}

function hideWordCellPhonetic(cell) {
  const root = cell.querySelector(":scope > .table-cell-wrapper") || cell;
  if (root.querySelector(".hd-cell-phonetic, .cm-editor")) return;
  const br = root.querySelector("br");
  if (!br) return;
  let next = br.nextSibling;
  while (next && next.nodeType === 3 && !next.nodeValue.trim()) next = next.nextSibling;
  if (!next || (next.nodeType === 3 && !next.nodeValue.trim().startsWith("/"))) return;

  const range = document.createRange();
  range.setStartBefore(br);
  range.setEndAfter(root.lastChild);
  const span = document.createElement("span");
  span.className = "hd-cell-phonetic";
  span.appendChild(range.extractContents());
  root.appendChild(span);
}

const BASE_FILE = /(^|\/)01\. base\/[xyz]\.word-[a-z]+\.md$/;

// The first <br> of the first <br><br> in a cell's content root, if any.
function firstDoubleBreak(root) {
  return Array.from(root.querySelectorAll("br")).find((br) => {
    let next = br.nextSibling;
    while (next && next.nodeType === 3 && !next.nodeValue.trim()) next = next.nextSibling;
    return next && next.nodeName === "BR";
  });
}

// Base 例子 cell: `释义<br><br>例词` — hide 释义 and the <br><br> after it.
function hideLeadingMeaning(cell) {
  const root = cell.querySelector(":scope > .table-cell-wrapper") || cell;
  if (root.querySelector(".hd-phrase-meaning, .cm-editor")) return;
  const first = firstDoubleBreak(root);
  if (!first) return;
  let second = first.nextSibling;
  while (second.nodeName !== "BR") second = second.nextSibling;
  const range = document.createRange();
  range.setStart(root, 0);
  range.setEndAfter(second);
  if (!range.toString().trim()) return;
  const span = document.createElement("span");
  span.className = "hd-phrase-meaning";
  span.appendChild(range.extractContents());
  root.prepend(span);
  hideExampleMeanings(root);
  joinExamples(root);
}

// Several examples on one line: each <br> run between them becomes a space.
function joinExamples(root) {
  let seenText = false;
  let run = [];
  const flush = (more) => {
    if (!run.length) return;
    run.forEach((br) => br.classList.add("hd-br-hidden"));
    if (seenText && more) run[run.length - 1].after(createSpan({ cls: "hd-br-space", text: " " }));
    run = [];
  };
  for (const node of Array.from(root.childNodes)) {
    if (node.nodeName === "BR") {
      run.push(node);
      continue;
    }
    const hidden = node.classList && (node.classList.contains("hd-phrase-meaning") || node.classList.contains("hd-ex-meaning"));
    if (hidden || !node.textContent.trim()) continue;
    flush(true);
    seenText = true;
  }
  flush(false);
}

// `apathy  n.冷漠` → keep `apathy`, hide `  n.冷漠` (data-word remembers `apathy`).
function hideExampleMeanings(root) {
  let word = "";
  for (const node of Array.from(root.childNodes)) {
    if (node.nodeName === "BR") {
      word = "";
      continue;
    }
    if (node.nodeType !== 3) {
      if (!(node.classList && node.classList.contains("hd-phrase-meaning"))) word += node.textContent;
      continue;
    }
    const m = node.nodeValue.match(/^([\s\S]*?)(\s{2,})(\S[\s\S]*)$/);
    if (!m) {
      word += node.nodeValue;
      continue;
    }
    word += m[1];
    const meaning = createSpan({ cls: "hd-ex-meaning", text: m[2] + m[3] });
    meaning.dataset.word = word.trim();
    node.nodeValue = m[1];
    node.after(meaning);
    word = "";
  }
}

const QTYPE = /^[(（]\s*([^()（）]*[\u4e00-\u9fa5][^()（）]*?)\s*[)）]$/;

// Visible text before / after a <br>, ignoring the hidden 题型 labels.
function textAround(root, br) {
  let before = "";
  let after = "";
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node.parentElement.closest(".hd-qtype")) continue;
    if (br.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_PRECEDING) before += node.nodeValue;
    else after += node.nodeValue;
  }
  return [before.trim(), after.trim()];
}

// "(判断题)" lines in a 短语 cell are hidden and shown in the card instead.
function hideQuestionTypes(root) {
  for (const node of Array.from(root.childNodes)) {
    if (node.nodeType !== 3 || !QTYPE.test(node.nodeValue.trim())) continue;
    const span = createSpan({ cls: "hd-qtype" });
    node.replaceWith(span);
    span.appendChild(node);
  }
}

// Leading/trailing <br>s are hidden; a lone inner <br> becomes a space; runs of
// two or more (the separator between several examples) are kept.
function flattenChunk(cell) {
  const root = cell.querySelector(":scope > .table-cell-wrapper") || cell;
  if (root.hasAttribute("data-hd-flat") || root.querySelector(".cm-editor")) return;
  root.setAttribute("data-hd-flat", "");
  hideQuestionTypes(root);
  const brs = Array.from(root.querySelectorAll("br"));
  const runs = [];
  for (const br of brs) {
    const last = runs[runs.length - 1];
    let prev = br.previousSibling;
    while (prev && prev.nodeType === 3 && !prev.nodeValue.trim()) prev = prev.previousSibling;
    if (last && prev === last[last.length - 1]) last.push(br);
    else runs.push([br]);
  }
  for (const run of runs) {
    const [beforeText, afterText] = textAround(root, run[0]);
    const edge = !beforeText || !afterText;
    if (!edge && run.length > 1) continue;
    for (const br of run) br.classList.add("hd-br-hidden");
    if (!edge) run[0].after(createSpan({ cls: "hd-br-space", text: " " }));
  }
}

function markBaseTable(table) {
  const headers = Array.from(table.querySelector("thead tr, tr").querySelectorAll("th, td"));
  if (headers.length !== 2 || headerText(headers[1]) !== "例子") return;
  table.classList.add("hd-base-table");
  for (const row of table.querySelectorAll("tr")) {
    if (row.cells.length < 2 || row.cells[0].tagName !== "TD") continue;
    row.classList.add("hd-row");
    hideLeadingMeaning(row.cells[1]);
  }
}

// 词表末尾的「评分」列 (0–5, memory-cards 写入) 只给插件读, 显示层一律隐藏。
const SCORE_HEADER = "评分";
// 「同义词」「例句」列同样只在悬浮卡片显示, 与评分列一起隐藏。
const HIDDEN_HEADERS = [SCORE_HEADER, "同义词", "例句"];

function findScoreColumn(table) {
  const headerRow = table && table.querySelector ? table.querySelector("thead tr, tr") : null;
  if (!headerRow) return -1;
  const cells = headerRow.querySelectorAll("th, td");
  for (let i = 0; i < cells.length; i++) {
    if (headerText(cells[i]) === SCORE_HEADER) return i;
  }
  return -1;
}

function rowScore(cell) {
  if (!cell) return 0;
  const wrapper = cell.querySelector ? cell.querySelector(":scope > .table-cell-wrapper") : null;
  const raw = ((wrapper || cell).textContent || "").trim();
  if (!raw) return 0;
  const n = Number(raw);
  return Number.isFinite(n) ? Math.min(5, Math.max(0, Math.round(n))) : 0;
}

// 返回无需移动的行集合 (当前 DOM 位置的最长递增子序列), 把 DOM 搬移数降到理论最少
// (例如改一条评分只搬移 1 行, 而不是把整张表几百行全部摘下重插)。
function keepRowSet(rows, target) {
  const n = target.length;
  const pos = new Map();
  for (let i = 0; i < rows.length; i++) pos.set(rows[i], i);
  const seq = new Array(n);
  for (let i = 0; i < n; i++) seq[i] = pos.get(target[i]);
  const tails = [];
  const prev = new Int32Array(n).fill(-1);
  for (let i = 0; i < n; i++) {
    const v = seq[i];
    let lo = 0, hi = tails.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (seq[tails[mid]] < v) lo = mid + 1;
      else hi = mid;
    }
    if (lo > 0) prev[i] = tails[lo - 1];
    tails[lo] = i;
  }
  const keep = new Set();
  for (let k = tails.length ? tails[tails.length - 1] : -1; k >= 0; k = prev[k]) {
    keep.add(target[k]);
  }
  return keep;
}

// 仅显示层按「评分」列 5 → 0 降序排列 (同分保持原顺序), 不改 Markdown 源码。
// 无变动时不触碰 DOM; 关闭时按记录的原始序号恢复顺序; 正在编辑的表格跳过。
function sortTableByScore(table, enabled) {
  const scoreCol = findScoreColumn(table);
  if (scoreCol < 0) return false;
  if (table.dataset && table.dataset.hdHasScore !== "1") table.dataset.hdHasScore = "1";
  if (!enabled && !table._hdScoreSorted) return false;
  if (table._hdScoreAdjusting) return false;
  if (table.querySelector && table.querySelector(".cm-editor.cm-focused")) return false;
  const tbody = (table.tBodies && table.tBodies[0]) || (table.querySelector && table.querySelector("tbody"));
  if (!tbody) return false;
  const headerRow = table.querySelector("thead tr, tr");
  const rows = Array.from(tbody.children || tbody.rows || []).filter(
    (el) => el.tagName === "TR" && el !== headerRow
  );
  if (rows.length < 2) {
    table._hdScoreSorted = false;
    return false;
  }
  if (typeof tbody._hdNextOrigIdx !== "number") tbody._hdNextOrigIdx = 0;
  for (let i = 0; i < rows.length; i++) {
    if (rows[i]._hdOrigIdx === undefined) rows[i]._hdOrigIdx = tbody._hdNextOrigIdx++;
  }
  let target;
  if (enabled) {
    const keyed = new Array(rows.length);
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];
      const cell = row.cells ? row.cells[scoreCol] : row.querySelectorAll("th, td")[scoreCol];
      keyed[i] = { row, score: rowScore(cell), orig: row._hdOrigIdx };
    }
    keyed.sort((a, b) => (b.score - a.score) || (a.orig - b.orig));
    target = keyed.map((item) => item.row);
  } else {
    target = rows.slice().sort((a, b) => a._hdOrigIdx - b._hdOrigIdx);
  }
  let alreadyOrdered = true;
  for (let i = 0; i < rows.length; i++) {
    if (target[i] !== rows[i]) { alreadyOrdered = false; break; }
  }
  let inOrigOrder = true;
  for (let i = 1; i < target.length; i++) {
    if (target[i - 1]._hdOrigIdx > target[i]._hdOrigIdx) { inOrigOrder = false; break; }
  }
  if (alreadyOrdered) {
    table._hdScoreSorted = !inOrigOrder;
    return false;
  }
  tbody._hdJustSorted = true;
  const keep = keepRowSet(rows, target);
  const moves = target.length - keep.size;
  const doc = tbody.ownerDocument || (typeof document !== "undefined" ? document : null);
  // 少量行变动 (如改 1 条评分) 用 LIS 局部 insertBefore (< 1ms);
  // 整表切换排序 (大量行搬移) 用单个 DocumentFragment 批量提交, 避免数百次独立 DOM 变更。
  if (typeof tbody.insertBefore === "function" && (moves <= 32 || !doc || typeof doc.createDocumentFragment !== "function")) {
    for (let i = target.length - 1; i >= 0; i--) {
      const row = target[i];
      if (keep.has(row)) continue;
      tbody.insertBefore(row, i + 1 < target.length ? target[i + 1] : null);
    }
  } else if (doc && typeof doc.createDocumentFragment === "function") {
    const frag = doc.createDocumentFragment();
    for (let i = 0; i < target.length; i++) frag.appendChild(target[i]);
    tbody.appendChild(frag);
  } else {
    for (let i = 0; i < target.length; i++) tbody.appendChild(target[i]);
  }
  const clear = () => { tbody._hdJustSorted = false; };
  if (typeof queueMicrotask === "function") queueMicrotask(clear);
  else Promise.resolve().then(clear);
  table._hdScoreSorted = !inOrigOrder;
  return true;
}

// Which columns a table hides behind the card, by header; null = not handled.
// 判断表型时不把评分列算进列数, 否则 `X | 释义 | 评分` 不再被识别成两列释义表。
function hiddenColumnsFor(headers) {
  const names = headers.map(headerText).filter((n) => !HIDDEN_HEADERS.includes(n));
  // 现代词表含意群或拆解时, 释义列是正常展示列, 拆解列由后面的 isVocab 逻辑单独隐藏
  if (names.some(isChunkHeader) || names.some((n) => /拆解|英意/.test(n)) || names.includes("短语")) return null;
  if (names.length === 2 && names[1] === "释义") return [1];
  return null;
}

// Hidden cells are still in the DOM, so themes keep drawing the right edge and
// right-hand corners on the real :last-child. Mark the last visible cell instead.
function markHiddenColumns(table, hidden) {
  const headerRow = table.querySelector("thead tr, tr");
  const headerCells = headerRow ? Array.from(headerRow.querySelectorAll("th, td")) : [];
  headerCells.forEach((cell, i) => {
    if (HIDDEN_HEADERS.includes(headerText(cell)) && !hidden.includes(i)) hidden = [...hidden, i];
  });
  for (const row of table.querySelectorAll("tr")) {
    const cells = Array.from(row.querySelectorAll("th, td"));
    const visible = cells.filter((_, i) => !hidden.includes(i));
    const last = visible[visible.length - 1];
    cells.forEach((cell, i) => {
      cell.classList.toggle("hd-hidden-col", hidden.includes(i));
      cell.classList.toggle("hd-visible-last", cell === last && hidden.some(j => j > i));
    });
  }
}

function detailBlocks(text) {
  return String(text || "").split(/<br\s*\/?>\s*<br\s*\/?>/i)
    .map(part => part.trim()).filter(Boolean);
}

// 释义列的不同词性之间空一行(`n. …<br><br>v. …`): 首个非音标块后面紧跟的词性块都属于释义。
const POS_BLOCK = /^(?:n|v|vb|vt|vi|adj|adv|prep|conj|pron|int|det|num|abbr|exclam|prefix|suffix|phr)\.\s*/;
function definitionOnly(text) {
  const blocks = detailBlocks(text);
  const start = blocks.findIndex(part => !/^\/[^/]+\/$/.test(part));
  if (start < 0) return "";
  let end = start + 1;
  while (end < blocks.length && POS_BLOCK.test(blocks[end])) end++;
  return blocks.slice(start, end).join("<br><br>");
}

// Keep native cells and source text intact: table editing, audio and cards still
// read the original columns. Only the mobile display uses this projection.
function markMobileDefinitions(table, headers, meaningCol, wordCol = 0) {
  table.classList.add("hd-mobile-table");
  markHiddenColumns(table, headers.map((_, i) => i).filter(i => i !== wordCol && i !== meaningCol));
  for (const row of table.querySelectorAll("tr")) {
    const cell = row.cells[meaningCol];
    if (!cell) continue;
    const heading = cell === headers[meaningCol];
    const meaning = heading ? "" : definitionOnly(cellMarkdown(cell));
    let source = cell.querySelector(":scope > .table-cell-wrapper, :scope > .hd-mobile-source");
    if (!source) {
      source = document.createElement("span");
      source.className = "hd-mobile-source";
      source.append(...cell.childNodes);
      cell.appendChild(source);
    }
    cell.classList.add("hd-mobile-definition");
    if (heading) {
      cell.dataset.hdMobileLabel = "释义";
      continue;
    }
    let display = cell.querySelector(":scope > .hd-mobile-meaning");
    if (!display) {
      display = document.createElement("span");
      display.className = "hd-mobile-meaning";
      cell.appendChild(display);
    }
    if (display.dataset.meaning === meaning) continue;
    display.dataset.meaning = meaning;
    display.replaceChildren();
    meaning.split(/<br\s*\/?>/i).forEach((line, i) => {
      if (i) display.appendChild(document.createElement("br"));
      appendMeaningInline(display, line);
    });
  }
}

// 第二列的「释义」模式（设置 → 单词表第二列）。短语内容包进可隐藏的源容器，释义写进
// 单元格属性，由 CSS ::after 在 body.hd-second-column-meaning 下显示。属性不是正文，
// 不改变 textContent 与 innerHTML 的文字，音频与行键的读取不受影响。
function wrapChunkSource(cell) {
  if (cell.querySelector(":scope > .table-cell-wrapper, :scope > .hd-chunk-source") || cell.querySelector(".cm-editor")) return;
  const source = document.createElement("span");
  source.className = "hd-chunk-source";
  // 耳机按钮留在外面，两种模式下都可点。
  source.append(...Array.from(cell.childNodes).filter(node => !(node.nodeType === 1 && node.matches("button, .audio-playback-btn"))));
  cell.appendChild(source);
}

function meaningText(cell) {
  return definitionOnly(cellMarkdown(cell))
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/\*\*|==/g, "")
    .trim();
}

function markChunkMeaning(table, headerRow, chunkCol, decompCol) {
  table.classList.add("hd-meaning-table");
  for (const row of table.querySelectorAll("tr")) {
    const chunk = row.cells[chunkCol];
    if (!chunk) continue;
    wrapChunkSource(chunk);
    if (row === headerRow) {
      chunk.classList.add("hd-chunk-meaning-head");
      chunk.dataset.hdMeaningLabel = "释义";
      continue;
    }
    if (!row.cells[decompCol]) continue;
    chunk.classList.add("hd-chunk-meaning-cell");
    chunk.dataset.hdMeaning = meaningText(row.cells[decompCol]);
  }
}

// 单词表最多三列 (设置 → 单词表): 第一列 单词/语块, 第二列 中文/英文释义/记忆, 第三列 无/中文释义/记忆/同义词。
// 源码列不动: 要换内容的格子把原文收进隐藏的 .hd-slot-source, 显示层 .hd-slot-display 放来源格的文字。
// 读取词头的函数 (cellMarkdown、cellHeadword、extractTargetWord) 跳过显示层, 查词、音频、评分仍按词头工作。
const SLOT_SOURCE = "hd-slot-source";
const SLOT_DISPLAY = "hd-slot-display";

// 行内 Markdown 切段: ** 与 == 开关, 返回 {text, bold, mark}。
function inlineSegments(text) {
  const out = [];
  let bold = false;
  let mark = false;
  for (const part of String(text).split(/(\*\*|==)/)) {
    if (part === "**") bold = !bold;
    else if (part === "==") mark = !mark;
    else if (part) out.push({ text: part, bold, mark });
  }
  return out;
}

// 语块列是一整句短语: 压成一行; 其余列按 <br> 分行。
function slotLines(source, kind) {
  const md = cellMarkdown(source);
  if (kind === "chunk") return [inlineSegments(md.replace(/<br\s*\/?>/gi, " ").replace(/\s+/g, " ").trim())];
  return md.split(/<br\s*\/?>/i).map((line) => inlineSegments(line.trim()));
}

// 靶心词（语块中的加粗）用紫色; 其余加粗、==高亮 用普通样式 (不用 <mark>/<strong>, 避免触发原文高亮的悬浮卡片)。
function segmentNode({ text, bold, mark }, chunk) {
  if (bold && chunk) return createSpan({ cls: "hd-phrase-target", text });
  if (!bold && !mark) return document.createTextNode(text);
  return createSpan({ cls: [bold && "hd-slot-bold", mark && "hd-slot-mark"].filter(Boolean).join(" "), text });
}

// 表头只换标签: 标签走 CSS ::after (属性), 不往表头 DOM 里写文字, 列名读取 (headerText) 保持原样。
function applyHeaderSlot(host, label) {
  if (!host) return;
  if (!label) {
    host.classList.remove("hd-slot-head");
    delete host.dataset.hdSlotLabel;
    return;
  }
  host.classList.add("hd-slot-head");
  host.dataset.hdSlotLabel = label;
}

function unwrapSlot(host) {
  const root = host.querySelector(":scope > .table-cell-wrapper") || host;
  for (const el of root.querySelectorAll(`:scope > .${SLOT_DISPLAY}`)) el.remove();
  for (const el of root.querySelectorAll(`:scope > .${SLOT_SOURCE}`)) el.replaceWith(...el.childNodes);
}

// lines=null: 恢复为原文 (不显示来源)。否则把 lines 显示在格子里, 原文隐藏; 实际重绘时返回 display 节点。
function applySlot(host, lines, chunk = false, kind = "") {
  if (host.querySelector(".cm-editor")) return null;
  if (!lines) {
    unwrapSlot(host);
    return null;
  }
  const root = host.querySelector(":scope > .table-cell-wrapper") || host;
  if (!root.querySelector(`:scope > .${SLOT_SOURCE}`)) {
    for (const el of root.querySelectorAll(`:scope > .${SLOT_DISPLAY}`)) el.remove();
    const source = createSpan({ cls: SLOT_SOURCE });
    const kept = Array.from(root.childNodes).filter((node) => !(node.nodeType === 1 && node.matches("button, .audio-playback-btn, .hd-promote")));
    source.append(...kept);
    root.prepend(source);
  }
  let display = root.querySelector(`:scope > .${SLOT_DISPLAY}`);
  if (!display) {
    display = createSpan({ cls: SLOT_DISPLAY });
    root.append(display);
  }
  const key = `${chunk ? "c" : kind || "t"}:` + lines.map((line) => line.map((seg) => (seg.bold ? "*" : "") + (seg.mark ? "=" : "") + seg.text).join("")).join("\n");
  if (display.dataset.slotKey === key) return null;
  display.dataset.slotKey = key;
  const nodes = [];
  lines.forEach((line, i) => {
    if (i) nodes.push(document.createElement("br"));
    for (const seg of line) nodes.push(segmentNode(seg, chunk));
  });
  display.replaceChildren(...nodes);
  return display;
}

function markColumnTable(table, hidden) {
  table.classList.add("hd-column-table");
  markHiddenColumns(table, hidden);
  table.dataset.hdHidden = hidden.join(",");
  for (const row of table.querySelectorAll("tr")) {
    if (row.cells[0] && row.cells[0].tagName === "TD") row.classList.add("hd-row");
  }
}

module.exports = { SLOT_DISPLAY, applySlot, applyHeaderSlot, inlineSegments, slotLines, SCORE_HEADER, findScoreColumn, rowScore, sortTableByScore, hidePhraseMeaning, hideWordCellPhonetic, BASE_FILE, firstDoubleBreak, hideLeadingMeaning, joinExamples, hideExampleMeanings, QTYPE, textAround, hideQuestionTypes, flattenChunk, markBaseTable, hiddenColumnsFor, markHiddenColumns, detailBlocks, definitionOnly, markMobileDefinitions, markColumnTable, markChunkMeaning };
