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

/**
 * 定位表格中某一行在 Markdown 源码里的 0-based 行号。
 * 优先按表头行号 (实时预览 TableWidget) 或表序号命中目标表, 再用 origIdx + 词头双重校验;
 * 若文件被外部编辑导致行号偏移, 在同一张表内就近按词头匹配; 找不到返回 -1 (绝不误改别行)。
 */
function locateScoreRow(lines, { headerLine = -1, tableIndex = -1, origIdx = -1, headword = "" }) {
  const tables = parseScoreTables(lines);
  if (!tables.length) return -1;
  let table = null;
  if (headerLine >= 0) {
    table = tables.find((t) => t.headerLine === headerLine) || null;
  }
  if (!table && tableIndex >= 0 && tableIndex < tables.length) {
    table = tables[tableIndex];
  }
  if (!table || table.scoreCol < 0) return -1;
  const targetWord = cleanHeadword(headword);
  const headAt = (lineIdx) => {
    if (lineIdx < table.firstDataLine || lineIdx > table.endLine) return null;
    const cells = splitRowCells(lines[lineIdx]);
    if (cells.length <= table.scoreCol) return null;
    return cleanHeadword(cells[table.wordCol] || "");
  };
  const expected = origIdx >= 0 ? table.firstDataLine + origIdx : -1;
  if (expected >= table.firstDataLine && expected <= table.endLine) {
    const actual = headAt(expected);
    if (actual !== null && (!targetWord || actual === targetWord)) return expected;
  }
  if (!targetWord) return -1;
  let best = -1;
  let bestDist = Infinity;
  for (let i = table.firstDataLine; i <= table.endLine; i++) {
    if (headAt(i) !== targetWord) continue;
    const dist = expected >= 0 ? Math.abs(i - expected) : i;
    if (dist < bestDist) { best = i; bestDist = dist; }
  }
  return best;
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
