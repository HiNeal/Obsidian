const SCOPE_PREFIX = "a. language/";

function isInScope(fileOrPath) {
  const path = typeof fileOrPath === "string" ? fileOrPath : (fileOrPath && fileOrPath.path) || "";
  return path.startsWith(SCOPE_PREFIX);
}

function listeningNotePath(path) {
  const m = String(path || "").match(/(?:^|\/)(05\. listening\/.*\.md)$/i)?.[1] || "";
  return /^05\. listening\/30\. 拓展语料\//i.test(m) ? "" : m;
}

// 听力集中表按文章分节: 表格前最近的一级标题即来源笔记 `文件夹/笔记名`。
function sectionSourceOf(cell) {
  const table = cell?.closest?.("table");
  if (!table) return "";
  const root = table.closest(".markdown-preview-view, .markdown-source-view, .view-content") || table.ownerDocument;
  let title = "";
  for (const node of root.querySelectorAll("h1, .cm-header-1, table")) {
    if (node === table) break;
    if (node.tagName !== "TABLE") title = node.textContent.replace(/^#\s*/, "").trim();
  }
  return title ? listeningNotePath(`05. listening/${title}.md`) : "";
}

// Match these three reference notes, including a vault-relative parent folder.
// These notes opt out of normal features; only their dedicated example cards run.
// This is separate from the configurable audio-only exclusions.
function isPluginExcludedNote(file) {
  const path = typeof file === "string" ? file : (file && file.path) || "";
  return /(?:^|\/)01\. base\/(?:x\.word-prefix|y\.word-root|z\.word-suffix)\.md$/i.test(path);
}

// 听说读写篇章与 02. word 词书共用本篇词表、卡片与高亮交互。
function articleNotePath(path) {
  return String(path || "").match(/(?:^|\/)((?:02\. word|05\. listening|06\. reading|07\. writing|09\. speaking|11\. passages|12\. books)\/.*\.md)$/i)?.[1] || "";
}

function articleModule(path) {
  const matched = articleNotePath(path);
  if (!matched) return "";
  if (/^05\. listening\/30\. 拓展语料\//i.test(matched)) return "reading";
  const kind = matched.match(/^\d+\. (word|listening|reading|writing|speaking|passages|books)\//i)?.[1].toLowerCase() || "";
  return kind === "books" || kind === "passages" || kind === "word" ? "reading" : kind;
}

function articleHighlightSetting(path) {
  const kind = articleModule(path);
  return kind ? `hide${kind[0].toUpperCase()}${kind.slice(1)}ArticleHighlights` : "";
}

module.exports = { SCOPE_PREFIX, isInScope, sectionSourceOf, listeningNotePath, articleNotePath, articleModule, articleHighlightSetting, isPluginExcludedNote };
