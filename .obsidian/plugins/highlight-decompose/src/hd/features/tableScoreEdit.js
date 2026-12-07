const { MarkdownView, Notice, TFile } = require("obsidian");
const { findScoreColumn, rowScore, sortTableByScore } = require("../columns");
const { cellMarkdown, wordColumnIndex } = require("../dom");
const { SCORE_MAX, clampScore, cleanHeadword, locateScoreRow, parseScoreTables, rewriteScoreLine } = require("../scoreWrite");
const { isInScope } = require("../../shared/notes");

const SCORE_BADGE_HIDE_MS = 900;
const SCORE_WRITE_DELAY_MS = 500;

function findTableWidget(table) {
  for (let n = table; n; n = n.parentElement) {
    const w = n.cmTile && n.cmTile.widget;
    if (w && typeof w.getClosestCell === "function") return w;
  }
  return null;
}

function resolveRowMeta(table, row, view) {
  const scoreCol = findScoreColumn(table);
  if (scoreCol < 0) return null;
  const wordCol = wordColumnIndex(table);
  const headword = cleanHeadword(cellMarkdown(row.cells?.[wordCol]));
  let headerLine = -1;
  let origIdx = typeof row._hdOrigIdx === "number" ? row._hdOrigIdx : -1;
  const widget = findTableWidget(table);
  if (widget) {
    const cm = view?.editor?.cm;
    if (cm && typeof widget.start === "number") {
      try { headerLine = cm.state.doc.lineAt(widget.start).number - 1; } catch {}
    }
    if (origIdx < 0 && Array.isArray(widget.rows)) {
      for (let i = 1; i < widget.rows.length; i++) {
        if (widget.rows[i]?.[0]?.el?.parentElement === row) { origIdx = i - 1; break; }
      }
    }
  }
  if (origIdx < 0) {
    const tbody = (table.tBodies && table.tBodies[0]) || table.querySelector("tbody");
    const headerRow = table.querySelector("thead tr, tr");
    if (tbody) {
      const dataRows = Array.from(tbody.children).filter((el) => el.tagName === "TR" && el !== headerRow);
      origIdx = dataRows.indexOf(row);
    }
  }
  const scopeRoot = table.closest(".markdown-preview-view, .markdown-source-view") || view?.containerEl;
  const allTables = scopeRoot ? Array.from(scopeRoot.querySelectorAll("table")) : [];
  const tableIndex = allTables.indexOf(table);
  return { scoreCol, wordCol, headword, headerLine, tableIndex, origIdx };
}

function updateDomScoreCell(table, row, scoreCol, score) {
  const cell = row.cells?.[scoreCol];
  if (!cell) return;
  const tbody = (table.tBodies && table.tBodies[0]) || table.querySelector("tbody");
  if (tbody) tbody._hdJustSorted = true;
  const root = cell.querySelector(":scope > .table-cell-wrapper") || cell;
  if (root.textContent.trim() !== String(score)) root.textContent = String(score);
  if (tbody) {
    const clear = () => { tbody._hdJustSorted = false; };
    if (typeof queueMicrotask === "function") queueMicrotask(clear);
    else Promise.resolve().then(clear);
  }
}

class TableScoreEditMethods {
  setupTableScoreEdit() {
    this.pendingTableScores = new Map(); // path -> Map<row, { meta, score, table }>
    this.scoreSaveTimers = new Map();    // path -> timeoutId
    this.scoreBadgeTimer = null;
    this.scoreBadgeRow = null;
    this.scoreBadgeTable = null;
    this.scoreBadgeDirty = false;
    this.scoreBadgeEl = document.body.createDiv({ cls: "hd-score-badge" });
    this.scoreBadgeNumEl = this.scoreBadgeEl.createDiv({ cls: "hd-score-badge-num" });
    this.scoreBadgeHintEl = this.scoreBadgeEl.createDiv({ cls: "hd-score-badge-hint is-hidden" });

    this.registerDomEvent(window, "keydown", (e) => this.onTableScoreKey(e), true);
    this.registerDomEvent(document, "scroll", (e) => {
      if (e.target instanceof Element && e.target.closest(".hd-tooltip")) return;
      if (this.scoreBadgeRow) this.hideTableScoreBadge();
    }, true);
    this.registerEvent(this.app.workspace.on("active-leaf-change", () => {
      if (this.scoreBadgeRow) this.hideTableScoreBadge();
      this.flushAllTableScores();
    }));
  }

  hoveredScoreRow(view) {
    const m = this.lastMouse;
    if (!m || !view?.containerEl) return null;
    const hit = document.elementFromPoint(m.x, m.y);
    if (!hit || !view.containerEl.contains(hit)) return null;
    const row = hit.closest("tr");
    if (!row || row.parentElement?.tagName !== "TBODY") return null;
    const table = row.closest("table");
    if (!table || !view.containerEl.contains(table)) return null;
    const scoreCol = findScoreColumn(table);
    if (scoreCol < 0) return null;
    return { table, row, scoreCol };
  }

  onTableScoreKey(e) {
    if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
    if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
    if (document.querySelector(".modal-container, .menu, .suggestion-container, .mc-sheet-container")) return;
    const ae = document.activeElement;
    if (ae && (/^(INPUT|TEXTAREA|SELECT)$/.test(ae.tagName) || ae.closest?.(".inline-title"))) return;
    const view = this.app.workspace.getActiveViewOfType(MarkdownView);
    if (!view?.file || !isInScope(view.file.path)) return;
    // 只要鼠标停在含「评分」列的表格行内即响应 ↑ / ↓ (兼容阅读模式与实时预览); 鼠标移出表格即恢复默认方向键。
    const hit = this.hoveredScoreRow(view);
    if (!hit) return;

    e.preventDefault();
    e.stopPropagation();
    const { table, row, scoreCol } = hit;
    const path = view.file.path;
    const pendingForFile = this.pendingTableScores.get(path);
    const current = pendingForFile?.has(row)
      ? pendingForFile.get(row).score
      : rowScore(row.cells?.[scoreCol]);
    const sameRowShown = this.scoreBadgeRow === row && this.scoreBadgeEl.classList.contains("is-visible");

    // 切换到了另一行: 先收尾上一张表的临时锁
    if (this.scoreBadgeTable && this.scoreBadgeTable !== table) {
      this.releaseScoreAdjustLock(this.scoreBadgeTable, this.scoreBadgeDirty);
      this.scoreBadgeDirty = false;
    }

    // 与 Memory Cards 一致: 第一下只展示当前分数, 弹窗显示期间再按才 ±1 分 (0–5)。
    if (!sameRowShown) {
      this.scoreBadgeRow = row;
      this.scoreBadgeTable = table;
      this.showTableScoreBadge(row, current, {});
      return;
    }

    const delta = e.key === "ArrowUp" ? 1 : -1;
    const next = clampScore(current + delta);
    if (next === current) {
      this.showTableScoreBadge(row, current, {
        blocked: true,
        hint: next === SCORE_MAX ? "已是最高分" : "已是最低分",
      });
      return;
    }

    const meta = pendingForFile?.get(row)?.meta || resolveRowMeta(table, row, view);
    if (!meta) return;
    table._hdScoreAdjusting = true;
    this.scoreBadgeDirty = true;
    updateDomScoreCell(table, row, scoreCol, next);
    this.queueTableScoreWrite(path, row, meta, next, table);
    this.showTableScoreBadge(row, next, { changed: true, down: delta < 0 });
  }

  showTableScoreBadge(row, score, { changed = false, down = false, blocked = false, hint = "" } = {}) {
    const el = this.scoreBadgeEl;
    if (!el) return;
    const wordCell = row.cells?.[wordColumnIndex(row.closest("table"))] || row.cells?.[0];
    const rect = (wordCell || row).getBoundingClientRect();
    const x = Math.min(window.innerWidth - 16, Math.max(56, rect.right - 8));
    const y = Math.min(window.innerHeight - 36, Math.max(36, rect.top + rect.height / 2));
    el.style.left = `${x}px`;
    el.style.top = `${y}px`;
    this.scoreBadgeNumEl.textContent = String(score);
    this.scoreBadgeHintEl.textContent = hint;
    this.scoreBadgeHintEl.classList.toggle("is-hidden", !hint);
    el.classList.toggle("is-zero", score === 0 && !down);
    el.classList.toggle("is-down", down);
    el.classList.remove("is-bump", "is-blocked");
    if (changed || blocked) void el.offsetWidth;
    if (changed) el.classList.add("is-bump");
    if (blocked) el.classList.add("is-blocked");
    el.classList.add("is-visible");

    clearTimeout(this.scoreBadgeTimer);
    this.scoreBadgeTimer = setTimeout(() => this.hideTableScoreBadge(), SCORE_BADGE_HIDE_MS);
  }

  releaseScoreAdjustLock(table, dirty) {
    if (!table) return;
    table._hdScoreAdjusting = false;
    if (dirty && this.tableSound?.settings?.sortTablesByScore && table.isConnected) {
      sortTableByScore(table, true);
    }
  }

  hideTableScoreBadge() {
    clearTimeout(this.scoreBadgeTimer);
    this.scoreBadgeTimer = null;
    if (this.scoreBadgeEl) {
      this.scoreBadgeEl.classList.remove("is-visible", "is-bump", "is-blocked");
    }
    const table = this.scoreBadgeTable;
    const dirty = this.scoreBadgeDirty;
    this.scoreBadgeRow = null;
    this.scoreBadgeTable = null;
    this.scoreBadgeDirty = false;
    this.releaseScoreAdjustLock(table, dirty);
  }

  queueTableScoreWrite(path, row, meta, score, table) {
    let map = this.pendingTableScores.get(path);
    if (!map) { map = new Map(); this.pendingTableScores.set(path, map); }
    map.set(row, { meta, score, table });
    clearTimeout(this.scoreSaveTimers.get(path));
    this.scoreSaveTimers.set(path, setTimeout(() => this.flushTableScores(path), SCORE_WRITE_DELAY_MS));
  }

  async flushTableScores(path) {
    clearTimeout(this.scoreSaveTimers.get(path));
    this.scoreSaveTimers.delete(path);
    const map = this.pendingTableScores.get(path);
    if (!map || !map.size) return;
    const entries = [...map.values()];
    map.clear();
    this.pendingTableScores.delete(path);
    const file = this.app.vault.getAbstractFileByPath(path);
    if (!(file instanceof TFile)) return;
    const failed = [];
    try {
      await this.app.vault.process(file, (data) => {
        const lines = data.split("\n");
        const tables = parseScoreTables(lines);
        for (const { meta, score } of entries) {
          const lineIdx = locateScoreRow(lines, meta);
          const tableInfo = lineIdx >= 0
            ? tables.find((t) => lineIdx >= t.firstDataLine && lineIdx <= t.endLine)
            : null;
          const col = tableInfo ? tableInfo.scoreCol : meta.scoreCol;
          const rewritten = lineIdx >= 0 ? rewriteScoreLine(lines[lineIdx], col, score) : null;
          if (rewritten == null) failed.push(meta.headword || "当前行");
          else lines[lineIdx] = rewritten;
        }
        return lines.join("\n");
      });
    } catch (err) {
      console.error("[HighlightDecompose] 表格评分写回失败", err);
      failed.push(...entries.map((e) => e.meta.headword || "当前行"));
    }
    if (failed.length) new Notice(`评分未写回: ${failed.join(", ")}`, 3500);
  }

  flushAllTableScores() {
    if (!this.pendingTableScores) return;
    for (const path of [...this.pendingTableScores.keys()]) {
      void this.flushTableScores(path);
    }
  }

  cleanupTableScoreEdit() {
    clearTimeout(this.scoreBadgeTimer);
    this.scoreBadgeTimer = null;
    if (this.scoreSaveTimers) {
      for (const timer of this.scoreSaveTimers.values()) clearTimeout(timer);
      this.scoreSaveTimers.clear();
    }
    this.flushAllTableScores();
    if (this.scoreBadgeTable) this.scoreBadgeTable._hdScoreAdjusting = false;
    this.scoreBadgeRow = null;
    this.scoreBadgeTable = null;
    this.scoreBadgeDirty = false;
    if (this.scoreBadgeEl) this.scoreBadgeEl.remove();
  }
}

module.exports = { TableScoreEditMethods };
