const { isChunkHeader } = require("../shared/headers");

const SCORE_HEADER = "评分";
const SCORE_MAX = 5;

const clampScore = (n) => Math.min(SCORE_MAX, Math.max(0, Math.round(Number(n) || 0)));

const isTableLine = (line) => /^\s*\|/.test(line || "");
const isSeparatorLine = (line) => /^\s*\|(?:\s*:?-+:?\s*\|)+\s*$/.test(line || "");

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

function splitRowCells(line) {
  return cellSpans(line).map(([s, e]) => line.slice(s, e).trim());
}

function cleanHeader(raw) {
  return String(raw || "").replace(/[\*_~`#]/g, "").trim();
}

function cleanHeadword(raw) {
  const first = String(raw || "").split(/<br\s*\/?>/i)[0] || "";
  return first
    .replace(/<[^>]+>/g, " ")
    .replace(/\*\*|==|__|~~|`/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

/** 扫描 Markdown 中所有表格 (跳过围栏代码块), 返回每张表的行范围与列索引。 */
function parseScoreTables(lines) {
  const tables = [];
  let inCode = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/^\s*```/.test(line)) { inCode = !inCode; continue; }
    if (inCode) continue;
    if (!isTableLine(line) || !isSeparatorLine(lines[i + 1])) continue;
    const headers = splitRowCells(line).map(cleanHeader);
    const headerLine = i;
    const firstDataLine = i + 2;
    let endLine = i + 1;
    while (endLine + 1 < lines.length && isTableLine(lines[endLine + 1])) endLine++;
    const scoreCol = headers.indexOf(SCORE_HEADER);
    const wordCol = headers.length > 1 && isChunkHeader(headers[0]) ? 1 : 0;
    tables.push({ headerLine, firstDataLine, endLine, headers, scoreCol, wordCol });
    i = endLine;
  }
  return tables;
}

function headAt(lines, table, lineIdx) {
  if (lineIdx < table.firstDataLine || lineIdx > table.endLine) return null;
  const cells = splitRowCells(lines[lineIdx]);
  if (cells.length <= table.scoreCol) return null;
  return cleanHeadword(cells[table.wordCol] || "");
}

function findInTable(lines, table, targetWord, origIdx) {
  if (!table || table.scoreCol < 0) return -1;
  const expected = origIdx >= 0 ? table.firstDataLine + origIdx : -1;
  if (expected >= table.firstDataLine && expected <= table.endLine) {
    const actual = headAt(lines, table, expected);
    if (actual !== null && (!targetWord || actual === targetWord)) return expected;
  }
  if (!targetWord) return -1;
  let best = -1;
  let bestDist = Infinity;
  for (let i = table.firstDataLine; i <= table.endLine; i++) {
    if (headAt(lines, table, i) !== targetWord) continue;
    const dist = expected >= 0 ? Math.abs(i - expected) : i;
    if (dist < bestDist) { best = i; bestDist = dist; }
  }
  return best;
}

/**
 * 定位表格中某一行在 Markdown 源码里的 0-based 行号。
 * 优先按表头行号 (实时预览 TableWidget) 或表序号命中目标表, 再用 origIdx + 词头双重校验;
 * 若文件被外部编辑导致行号偏移, 或虚拟滚动导致 DOM tableIndex 错位,
 * 在含「评分」列的表内按词头跨表兜底 (多表同名时按首列表头 / 评分列序号 / 最近表头行号消歧);
 * 找不到或无法唯一确定时返回 -1 (绝不误改别行)。
 */
function locateScoreRow(
  lines,
  { headerLine = -1, tableIndex = -1, origIdx = -1, headword = "", scoreCol = -1, firstHeader = "" }
) {
  const tables = parseScoreTables(lines);
  if (!tables.length) return -1;
  const targetWord = cleanHeadword(headword);
  let primary = null;
  if (headerLine >= 0) {
    primary = tables.find((t) => t.headerLine === headerLine) || null;
  }
  if (!primary && tableIndex >= 0 && tableIndex < tables.length) {
    primary = tables[tableIndex];
  }
  if (primary && primary.scoreCol >= 0) {
    const hit = findInTable(lines, primary, targetWord, origIdx);
    if (hit >= 0) return hit;
  }
  if (!targetWord) return -1;

  const candidates = [];
  for (const t of tables) {
    if (t === primary || t.scoreCol < 0) continue;
    const hit = findInTable(lines, t, targetWord, origIdx);
    if (hit >= 0) candidates.push({ table: t, lineIdx: hit });
  }
  if (!candidates.length) return -1;
  if (candidates.length === 1) return candidates[0].lineIdx;

  let narrowed = candidates;
  const cleanFirst = cleanHeader(firstHeader);
  if (cleanFirst) {
    const byHeader = narrowed.filter((c) => c.table.headers[0] === cleanFirst);
    if (byHeader.length) narrowed = byHeader;
  }
  if (narrowed.length > 1 && scoreCol >= 0) {
    const byCol = narrowed.filter((c) => c.table.scoreCol === scoreCol);
    if (byCol.length) narrowed = byCol;
  }
  if (narrowed.length === 1) return narrowed[0].lineIdx;
  if (headerLine >= 0) {
    let best = null;
    let bestDist = Infinity;
    let tied = false;
    for (const c of narrowed) {
      const dist = Math.abs(c.table.headerLine - headerLine);
      if (dist < bestDist) { best = c; bestDist = dist; tied = false; }
      else if (dist === bestDist) { tied = true; }
    }
    if (best && !tied) return best.lineIdx;
  }
  return -1;
}

/** 只改写评分格内容, 其余列与分隔符字节级原样保留; 列数不够时返回 null。 */
function rewriteScoreLine(line, scoreCol, score) {
  const spans = cellSpans(line);
  if (scoreCol < 0 || scoreCol >= spans.length) return null;
  const [start, end] = spans[scoreCol];
  return line.slice(0, start) + ` ${clampScore(score)} ` + line.slice(end);
}

module.exports = {
  SCORE_HEADER,
  SCORE_MAX,
  clampScore,
  cellSpans,
  cleanHeadword,
  parseScoreTables,
  locateScoreRow,
  rewriteScoreLine,
};
