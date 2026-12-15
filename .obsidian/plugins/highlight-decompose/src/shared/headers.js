// 意群列的表头: 现在写「语块」, 旧表头「意群」仍认 (两种表头在插件里等价)。
const CHUNK_HEADERS = ["语块", "意群"];
const PHRASE_CATEGORY_HEADERS = ["对象", "动作", "修饰", "关系", "句型"];

const isChunkHeader = (name) => CHUNK_HEADERS.includes(name);
const isPhraseCategoryHeader = (name) => PHRASE_CATEGORY_HEADERS.includes(name);
const isPhraseHeadHeader = (name) => name === "短语" || name === "表达" || isPhraseCategoryHeader(name);

function rawHeaderText(cell) {
  if (!cell) return "";
  const wrapper = cell.querySelector ? cell.querySelector(":scope > .table-cell-wrapper") : null;
  return ((wrapper || cell).textContent || "").replace(/[\*_~`#]/g, "").trim();
}

// 含「评分」列的表格里的释义格（排除词头格与表头行），供桌面点击评分、移动端轻点评分及音频拦截共用。
function isScoreMeaningCell(table, cell) {
  if (!table || !cell || cell.tagName !== "TD") return false;
  const row = cell.parentElement;
  if (!row || row.tagName !== "TR" || row.parentElement?.tagName !== "TBODY") return false;
  const headerRow = table.querySelector && table.querySelector("thead tr, tr");
  if (!headerRow) return false;
  const headerCells = Array.from(headerRow.querySelectorAll("th, td"));
  const headers = headerCells.map(rawHeaderText);
  if (!headers.includes("评分")) return false;
  const wordCol = headers[0] && isChunkHeader(headers[0]) ? 1 : 0;
  const col = typeof cell.cellIndex === "number" && cell.cellIndex >= 0
    ? cell.cellIndex
    : Array.from(row.cells || []).indexOf(cell);
  if (col < 0 || col === wordCol) return false;
  if (cell.classList && (
    cell.classList.contains("hd-meaning-cell")
    || cell.classList.contains("hd-mobile-definition")
    || cell.classList.contains("hd-chunk-meaning-cell")
  )) return true;
  return headers[col] === "释义";
}

module.exports = { CHUNK_HEADERS, PHRASE_CATEGORY_HEADERS, isChunkHeader, isPhraseCategoryHeader, isPhraseHeadHeader, isScoreMeaningCell };
