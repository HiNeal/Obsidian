const { MarkdownView, Notice, TFile } = require("obsidian");
const { findScoreColumn, rowScore, sortTableByScore } = require("../columns");
const { cellMarkdown, wordColumnIndex } = require("../dom");
const { SCORE_MAX, clampScore, cleanHeadword, locateScoreRow, parseScoreTables, rewriteScoreLine } = require("../scoreWrite");
const { isScoreMeaningCell } = require("../../shared/headers");
const { isInScope } = require("../../shared/notes");

const SCORE_BADGE_HIDE_MS = 900;
const SCORE_WRITE_DELAY_MS = 500;
const SCORE_TAP_MOVE_LIMIT = 8;
const SCORE_CLICK_MOVE_LIMIT = 6;
const SCORE_INTERACTIVE_SELECTOR = ".audio-playback-btn, .hd-promote, .clickable-icon, .hd-tooltip, a, button, input, textarea, select";
const SCORE_OVERLAY_SELECTOR = ".modal-container, .menu, .suggestion-container, .mc-sheet-container";

function toElement(target) {
  return target?.nodeType === 1 ? target : target?.parentElement || null;
}

function isMobileBody() {
  return Boolean(typeof document !== "undefined" && document.body && document.body.classList.contains("is-mobile"));
}

function scoreDeltaForPoint(cell, clientX) {
  const rect = cell?.getBoundingClientRect ? cell.getBoundingClientRect() : null;
  if (!rect || !(rect.width > 0) || typeof clientX !== "number") return 1;
  const mid = rect.left + rect.width / 2;
  return clientX >= mid ? 1 : -1;
}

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
  const headerRow = table.querySelector("thead tr, tr");
  const firstHeader = (headerRow?.cells?.[0]?.textContent || "").trim();
  const scopeRoot = table.closest(".markdown-preview-view, .markdown-source-view") || view?.containerEl;
  const allTables = scopeRoot ? Array.from(scopeRoot.querySelectorAll("table")) : [];
  const tableIndex = allTables.indexOf(table);
  return { scoreCol, wordCol, headword, headerLine, tableIndex, origIdx, firstHeader };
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

function metaMatches(a, b) {
  if (!a || !b) return false;
  if (a.origIdx >= 0 && b.origIdx >= 0 && a.origIdx !== b.origIdx) return false;
  if (a.headword && b.headword && a.headword !== b.headword) return false;
  if (a.headerLine >= 0 && b.headerLine >= 0) return a.headerLine === b.headerLine;
  if (a.tableIndex >= 0 && b.tableIndex >= 0) return a.tableIndex === b.tableIndex;
  return Boolean(a.headword && a.headword === b.headword);
}

function cardScoreKey(path, meta) {
  return `${path}\0${meta.headerLine}:${meta.tableIndex}:${meta.origIdx}:${meta.headword}`;
}

class TableScoreEditMethods {
  setupTableScoreEdit() {
    this.pendingTableScores = new Map(); // path -> Map<row|key, { meta, score, table }>
    this.scoreSaveTimers = new Map();    // path -> timeoutId
    this.scoreBadgeTimer = null;
    this.scoreBadgeRow = null;
    this.scoreBadgeKey = null;
    this.scoreBadgeTable = null;
    this.scoreBadgeDirty = false;
    this.scoreMouseDown = null;
    this.scoreMobileTap = null;
    this.lastHandledScoreTap = { cell: null, time: 0 };
    this.scoreBadgeEl = document.body.createDiv({ cls: "hd-score-badge" });
    this.scoreBadgeNumEl = this.scoreBadgeEl.createDiv({ cls: "hd-score-badge-num" });
    this.scoreBadgeHintEl = this.scoreBadgeEl.createDiv({ cls: "hd-score-badge-hint is-hidden" });

    this.registerDomEvent(window, "keydown", (e) => this.onTableScoreKey(e), true);
    this.registerDomEvent(document, "mousedown", (e) => this.onTableScoreMouseDown(e), true);
    this.registerDomEvent(document, "click", (e) => this.onTableScoreClick(e), true);

    // 移动端: 轻点含「评分」列的释义格左半区减分、右半区加分，不触发点读发音也不唤起软键盘（滑动滚动照常放行）
    this.registerDomEvent(document, "touchstart", (e) => {
      if (!isMobileBody()) return;
      if (!e.touches || e.touches.length !== 1) { this.scoreMobileTap = null; return; }
      const hit = this.resolveMeaningScoreHit(e.target);
      if (!hit) { this.scoreMobileTap = null; return; }
      const t = e.touches[0];
      this.scoreMobileTap = { ...hit, x: t.clientX, y: t.clientY, moved: false };
    }, { capture: true, passive: true });
    this.registerDomEvent(document, "touchmove", (e) => {
      const tap = this.scoreMobileTap;
      if (!tap || !e.touches || !e.touches[0]) return;
      const t = e.touches[0];
      if (Math.hypot(t.clientX - tap.x, t.clientY - tap.y) > SCORE_TAP_MOVE_LIMIT) tap.moved = true;
    }, { capture: true, passive: true });
    this.registerDomEvent(document, "touchend", (e) => {
      const tap = this.scoreMobileTap;
      this.scoreMobileTap = null;
      if (!tap || tap.moved || !isMobileBody()) return;
      const endHit = this.resolveMeaningScoreHit(e.target);
      if (endHit && endHit.cell !== tap.cell) return;
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
      this.lastHandledScoreTap = { cell: tap.cell, time: Date.now() };
      if (document.activeElement && typeof document.activeElement.blur === "function") {
        document.activeElement.blur();
      }
      if (this.activeEl && typeof this.hide === "function") this.hide();
      const touch = e.changedTouches && e.changedTouches[0];
      const clientX = touch ? touch.clientX : tap.x;
      this.adjustRowScore(tap.view, tap.table, tap.row, tap.scoreCol, scoreDeltaForPoint(tap.cell, clientX));
    }, { capture: true, passive: false });
    this.registerDomEvent(document, "touchcancel", () => { this.scoreMobileTap = null; }, { capture: true, passive: true });

    const swallowAfterScoreTap = (e) => {
      if (!this.lastHandledScoreTap?.cell || Date.now() - this.lastHandledScoreTap.time > 500) return;
      const el = toElement(e.target);
      const td = el && el.closest && el.closest("td");
      if (td === this.lastHandledScoreTap.cell) {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
      }
    };
    for (const evt of ["pointerup", "mousedown", "mouseup", "click"]) {
      this.registerDomEvent(document, evt, swallowAfterScoreTap, { capture: true });
    }
    this.registerDomEvent(document, "focusin", (e) => {
      if (!this.lastHandledScoreTap?.cell || Date.now() - this.lastHandledScoreTap.time > 500) return;
      const el = toElement(e.target);
      if (el && typeof el.blur === "function") el.blur();
    }, { capture: true });

    this.registerDomEvent(document, "scroll", (e) => {
      if (e.target instanceof Element && e.target.closest(".hd-tooltip")) return;
      if (this.scoreBadgeRow || this.scoreBadgeKey) this.hideTableScoreBadge();
    }, true);
    this.registerEvent(this.app.workspace.on("active-leaf-change", () => {
      if (this.scoreBadgeRow || this.scoreBadgeKey) this.hideTableScoreBadge();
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

  resolveMeaningScoreHit(target) {
    if (document.querySelector(SCORE_OVERLAY_SELECTOR)) return null;
    const el = toElement(target);
    if (!el || typeof el.closest !== "function") return null;
    if (el.closest(SCORE_INTERACTIVE_SELECTOR)) return null;
    const cell = el.closest("td");
    if (!cell || cell.querySelector(".cm-editor")) return null;
    const row = cell.closest("tr");
    const table = row?.closest("table");
    if (!table || !isScoreMeaningCell(table, cell)) return null;
    const scoreCol = findScoreColumn(table);
    if (scoreCol < 0) return null;
    const leaf = this.app.workspace.getLeavesOfType("markdown")
      .find((l) => l.view?.containerEl?.contains(cell));
    const view = leaf?.view || this.app.workspace.getActiveViewOfType(MarkdownView);
    if (!view?.file || !isInScope(view.file.path)) return null;
    if (view.containerEl && !view.containerEl.contains(cell)) return null;
    return { view, table, row, cell, scoreCol };
  }

  onTableScoreMouseDown(e) {
    this.scoreMouseDown = null;
    if (isMobileBody()) return;
    if (e.button !== 0 || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
    const hit = this.resolveMeaningScoreHit(e.target);
    if (!hit) return;
    const isLivePreview = Boolean(hit.cell.closest(".markdown-source-view"));
    // 实时预览里普通左键点击释义格直接评分，不切进单元格编辑器；按住 Alt/Cmd/Shift 点击仍可进入编辑。
    if (isLivePreview) {
      e.preventDefault();
      e.stopPropagation();
    }
    this.scoreMouseDown = { cell: hit.cell, x: e.clientX, y: e.clientY, isLivePreview };
  }

  onTableScoreClick(e) {
    const down = this.scoreMouseDown;
    this.scoreMouseDown = null;
    if (isMobileBody()) return;
    if (e.button !== 0 || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
    const hit = this.resolveMeaningScoreHit(e.target);
    if (!hit) return;
    if (down) {
      if (down.cell !== hit.cell) return;
      if (Math.hypot(e.clientX - down.x, e.clientY - down.y) > SCORE_CLICK_MOVE_LIMIT) return;
    }
    if (!down?.isLivePreview) {
      const sel = typeof window !== "undefined" && window.getSelection ? window.getSelection().toString().trim() : "";
      if (sel) return;
    }
    e.preventDefault();
    e.stopPropagation();
    if (this.activeEl && typeof this.hide === "function") this.hide();
    this.adjustRowScore(hit.view, hit.table, hit.row, hit.scoreCol, scoreDeltaForPoint(hit.cell, e.clientX));
  }

  hoveredCardScoreTarget() {
    const el = this.activeEl;
    const entry = this.activeEntry;
    if (!el || !entry || !entry.path || !entry.scoreMeta) return null;
    if (el.isConnected === false) return null;
    if (this.tip && this.tip.style && this.tip.style.display === "none") return null;
    if (!isInScope(entry.path)) return null;
    const meta = entry.scoreMeta;
    if (!(meta.scoreCol >= 0)) return null;
    return { el, anchor: this.activeCell || el, entry, path: entry.path, meta };
  }

  onTableScoreKey(e) {
    if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
    if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
    if (document.querySelector(SCORE_OVERLAY_SELECTOR)) return;
    const ae = document.activeElement;
    if (ae && (/^(INPUT|TEXTAREA|SELECT)$/.test(ae.tagName) || ae.closest?.(".inline-title"))) return;
    const delta = e.key === "ArrowUp" ? 1 : -1;
    const view = this.app.workspace.getActiveViewOfType(MarkdownView);
    if (view?.file && isInScope(view.file.path)) {
      // 只要鼠标停在含「评分」列的表格行内即响应 ↑ / ↓ (兼容阅读模式与实时预览); 鼠标移出表格即恢复默认方向键。
      const hit = this.hoveredScoreRow(view);
      if (hit) {
        e.preventDefault();
        e.stopPropagation();
        this.adjustRowScore(view, hit.table, hit.row, hit.scoreCol, delta);
        return;
      }
    }

    // 阅读文章时鼠标悬浮在单词/短语上显示了卡片，且该词条来自含「评分」列的词表: ↑ / ↓ 直接对其评分。
    const cardTarget = this.hoveredCardScoreTarget();
    if (!cardTarget) return;

    e.preventDefault();
    e.stopPropagation();
    this.adjustCardEntryScore(cardTarget, delta);
  }

  findPendingScore(path, meta) {
    const map = this.pendingTableScores?.get(path);
    if (!map || !meta) return null;
    for (const item of map.values()) {
      if (metaMatches(item.meta, meta)) return item;
    }
    return null;
  }

  syncEntryScore(path, meta, score) {
    const entries = this.fileEntries?.get(path);
    if (!entries || !meta) return;
    for (const entry of entries) {
      if (entry.scoreMeta && metaMatches(entry.scoreMeta, meta)) {
        entry.score = score;
      }
    }
  }

  syncDomScoreForMeta(path, meta, score) {
    if (!meta || !this.app?.workspace?.getLeavesOfType) return;
    for (const leaf of this.app.workspace.getLeavesOfType("markdown")) {
      const view = leaf.view;
      if (view?.file?.path !== path || !view.containerEl) continue;
      const scopeRoot = view.containerEl.querySelector?.(".markdown-preview-view, .markdown-source-view") || view.containerEl;
      const allTables = Array.from(scopeRoot.querySelectorAll?.("table") || []);
      for (let tIdx = 0; tIdx < allTables.length; tIdx++) {
        const table = allTables[tIdx];
        const scoreCol = findScoreColumn(table);
        if (scoreCol < 0) continue;
        let headerLine = -1;
        const widget = findTableWidget(table);
        if (widget) {
          const cm = view?.editor?.cm;
          if (cm && typeof widget.start === "number") {
            try { headerLine = cm.state.doc.lineAt(widget.start).number - 1; } catch {}
          }
        }
        const tableMatch = (headerLine >= 0 && meta.headerLine >= 0)
          ? headerLine === meta.headerLine
          : (meta.tableIndex >= 0 && tIdx === meta.tableIndex);
        if (!tableMatch) continue;
        const wordCol = wordColumnIndex(table);
        const tbody = (table.tBodies && table.tBodies[0]) || table.querySelector?.("tbody");
        const headerRow = table.querySelector?.("thead tr, tr");
        const rows = tbody ? Array.from(tbody.children || []).filter((el) => el.tagName === "TR" && el !== headerRow) : [];
        let matchedRow = null;
        for (let rIdx = 0; rIdx < rows.length; rIdx++) {
          const row = rows[rIdx];
          const origIdx = typeof row._hdOrigIdx === "number" ? row._hdOrigIdx : rIdx;
          const headword = cleanHeadword(cellMarkdown(row.cells?.[wordCol]));
          if (origIdx === meta.origIdx && (!meta.headword || headword === meta.headword)) {
            matchedRow = row;
            break;
          }
        }
        if (!matchedRow && meta.headword) {
          matchedRow = rows.find((row) => cleanHeadword(cellMarkdown(row.cells?.[wordCol])) === meta.headword) || null;
        }
        if (!matchedRow) continue;
        updateDomScoreCell(table, matchedRow, scoreCol, score);
        if (this.tableSound?.settings?.sortTablesByScore && table.isConnected) {
          sortTableByScore(table, true);
        }
      }
    }
  }

  adjustCardEntryScore({ anchor, entry, path, meta }, delta) {
    const pending = this.findPendingScore(path, meta);
    const current = pending ? pending.score : clampScore(entry.score);
    const key = cardScoreKey(path, meta);
    const sameShown = this.scoreBadgeKey === key && this.scoreBadgeEl.classList.contains("is-visible");

    if (this.scoreBadgeTable) {
      this.releaseScoreAdjustLock(this.scoreBadgeTable, this.scoreBadgeDirty);
      this.scoreBadgeTable = null;
      this.scoreBadgeDirty = false;
    }

    // 与表格评分 / Memory Cards 一致: 第一下只展示当前分数, 弹窗显示期间再按才 ±1 分 (0–5)。
    if (!sameShown) {
      this.scoreBadgeRow = null;
      this.scoreBadgeKey = key;
      this.showCardScoreBadge(anchor, current, {});
      return;
    }

    const next = clampScore(current + delta);
    if (next === current) {
      this.showCardScoreBadge(anchor, current, {
        blocked: true,
        hint: next === SCORE_MAX ? "已是最高分" : "已是最低分",
      });
      return;
    }

    entry.score = next;
    this.syncEntryScore(path, meta, next);
    this.syncDomScoreForMeta(path, meta, next);
    this.queueTableScoreWrite(path, key, meta, next, null);
    this.showCardScoreBadge(anchor, next, { changed: true, down: delta < 0 });
  }

  adjustRowScore(view, table, row, scoreCol, delta) {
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

    // 与 Memory Cards 一致: 第一下只展示当前分数, 弹窗显示期间再按/再点才 ±1 分 (0–5)。
    if (!sameRowShown) {
      this.scoreBadgeRow = row;
      this.scoreBadgeKey = null;
      this.scoreBadgeTable = table;
      this.showTableScoreBadge(row, current, {});
      return;
    }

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
    this.syncEntryScore(path, meta, next);
    this.queueTableScoreWrite(path, row, meta, next, table);
    this.showTableScoreBadge(row, next, { changed: true, down: delta < 0 });
  }

  renderScoreBadge(x, y, score, { changed = false, down = false, blocked = false, hint = "" } = {}) {
    const el = this.scoreBadgeEl;
    if (!el) return;
    const clampedX = Math.min(window.innerWidth - 16, Math.max(56, x));
    const clampedY = Math.min(window.innerHeight - 36, Math.max(36, y));
    el.style.left = `${clampedX}px`;
    el.style.top = `${clampedY}px`;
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

  showCardScoreBadge(anchor, score, opts = {}) {
    const tipRect = this.tip?.getBoundingClientRect ? this.tip.getBoundingClientRect() : null;
    if (tipRect && tipRect.width > 0 && tipRect.height > 0) {
      this.renderScoreBadge(tipRect.right - 12, tipRect.top + 24, score, opts);
      return;
    }
    const rect = anchor?.getBoundingClientRect ? anchor.getBoundingClientRect() : { right: 120, top: 80, height: 24 };
    this.renderScoreBadge(rect.right - 8, rect.top + rect.height / 2, score, opts);
  }

  showTableScoreBadge(row, score, opts = {}) {
    const wordCell = row.cells?.[wordColumnIndex(row.closest("table"))] || row.cells?.[0];
    const rect = (wordCell || row).getBoundingClientRect();
    this.renderScoreBadge(rect.right - 8, rect.top + rect.height / 2, score, opts);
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
    this.scoreBadgeKey = null;
    this.scoreBadgeTable = null;
    this.scoreBadgeDirty = false;
    this.releaseScoreAdjustLock(table, dirty);
  }

  queueTableScoreWrite(path, key, meta, score, table) {
    let map = this.pendingTableScores.get(path);
    if (!map) { map = new Map(); this.pendingTableScores.set(path, map); }
    for (const [existingKey, item] of map.entries()) {
      if (existingKey !== key && metaMatches(item.meta, meta)) map.delete(existingKey);
    }
    map.set(key, { meta, score, table });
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
    this.scoreBadgeKey = null;
    this.scoreBadgeTable = null;
    this.scoreBadgeDirty = false;
    this.scoreMouseDown = null;
    this.scoreMobileTap = null;
    this.lastHandledScoreTap = { cell: null, time: 0 };
    if (this.scoreBadgeEl) this.scoreBadgeEl.remove();
  }
}

module.exports = { TableScoreEditMethods, scoreDeltaForPoint };
