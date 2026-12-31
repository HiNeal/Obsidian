/* 由 build.js 从 src/ 生成，请改 src/ 而不是这个文件。 */
const __defs = {
"index": function (module, exports, require) {
// 插件入口：只负责组装。hd/ 是悬浮拆解，audio/ 是耳机点读，两边互不引用，
// 仅由 hd/plugin.js 把 audio 作为子组件挂载。
const HighlightDecomposePlugin = require("./hd/plugin");
const TableSoundPlugin = require("./audio/plugin");
const audioSettings = require("./audio/settings");
const audioConstants = require("./audio/constants");
const audioDom = require("./audio/dom");
const audioExtract = require("./audio/extract");
const reading = require("./hd/reading");
const library = require("./hd/library");
const columns = require("./hd/columns");
const tables = require("./hd/tables");
const dom = require("./hd/dom");
const marks = require("./hd/marks");
const morpheme = require("./hd/morpheme");
const scoreWrite = require("./hd/scoreWrite");
const sharedHeaders = require("./shared/headers");
const tableScoreEdit = require("./hd/features/tableScoreEdit");

module.exports = HighlightDecomposePlugin;
module.exports.TableSound = TableSoundPlugin;
// 供 test.js 访问的纯函数（不依赖 Obsidian 运行时）。
module.exports.__test__ = {
  pairChunkColumnWithWord: audioDom.pairChunkColumnWithWord,
  extractTargetWord: audioExtract.extractTargetWord,
  toSlug: audioExtract.toSlug,
  parseListText: audioSettings.parseListText,
  serializeListText: audioSettings.serializeListText,
  parseCsvList: audioSettings.parseCsvList,
  serializeCsvList: audioSettings.serializeCsvList,
  parseGroupedText: audioSettings.parseGroupedText,
  serializeGroupedText: audioSettings.serializeGroupedText,
  AUDIO_COLUMN_TYPES: audioConstants.AUDIO_COLUMN_TYPES,
  VAULT_PREFIX: audioConstants.VAULT_PREFIX,
  AUDIO_ROOT: audioConstants.AUDIO_ROOT,
  DEFAULT_SETTINGS: audioSettings.DEFAULT_SETTINGS,
  readingNotePath: reading.readingNotePath,
  senseContext: reading.senseContext,
  chunkMatchesContext: reading.chunkMatchesContext,
  appendMeaningInline: reading.appendMeaningInline,
  sourceHighlights: reading.sourceHighlights,
  nearestSense: reading.nearestSense,
  bindReadingSenses: reading.bindReadingSenses,
  highlightReadingSense: reading.highlightReadingSense,
  readingSenseMatches: reading.readingSenseMatches,
  parseSenseId: reading.parseSenseId,
  parseEnglishSenseId: reading.parseEnglishSenseId,
  englishSenseTarget: reading.englishSenseTarget,
  parseTables: library.parseTables,
  parseSlotTables: library.parseSlotTables,
  libraryKind: library.libraryKind,
  candidates: library.candidates,
  listeningNotePath: library.listeningNotePath,
  listeningMetadata: library.listeningMetadata,
  definitionOnly: columns.definitionOnly,
  sortTableByScore: columns.sortTableByScore,
  locateScoreRow: scoreWrite.locateScoreRow,
  rewriteScoreLine: scoreWrite.rewriteScoreLine,
  isScoreMeaningCell: sharedHeaders.isScoreMeaningCell,
  scoreDeltaForPoint: tableScoreEdit.scoreDeltaForPoint,
  TableScoreEditMethods: tableScoreEdit.TableScoreEditMethods,
  mutationHasExternalDomChange: audioDom.mutationHasExternalDomChange,
  markTable: tables.markTable,
  contextCardColumn: tables.contextCardColumn,
  vocabPlan: tables.vocabPlan,
  cellMarkdown: dom.cellMarkdown,
  hoverElement: dom.hoverElement,
  splitMarks: marks.splitMarks,
  morphemeSegments: morpheme.morphemeSegments,
};

},
"hd/plugin": function (module, exports, require) {
// Hover a ==highlight== (reading view <mark>, live preview .cm-highlight) to see
// the matching row's 拆解 cell. Passage lookup searches the current note and
// all of 02. word and 03. phrase; a table row still owns its own cell (an empty
// cell shows no card). A row is keyed by its headword and
// by every **bold** word in its 短语 cell, so inflected highlights (herds,
// dwelt) still hit the lemma row.
// Vocabulary tables (any table with 拆解 + 短语 headers) get their 拆解 column
// hidden; phrase, grammar and listening tables (`短语 | 短语 | 释义`) get their
// 释义 column hidden the same way. A legacy table whose second column is 短语
// but has no 释义 column gets the 释义 after the first <br><br> of its first
// cell hidden. Prefix, root and suffix notes use a separate examples-only
// card: meanings stay visible, with a highlight toggle and matching headphones entry
// (playback is intentionally inactive in these three notes). Column tables hide
// whole columns: `| 单词 | 释义 |` (and 538 / speaking variants) hide 释义.
// 同义替换 / 同义改写 tables are English on both sides and stay fully visible. Hovering anywhere in such a row shows the card pinned just right of
// the row's first column (a highlight: just right of the highlight). 短语 cells lose their line breaks except the <br><br> between examples.
// Display only: the Markdown is untouched, and hidden <br>s stay in the DOM so
// table-sound parses the cells exactly as before.
const { Platform, Plugin } = require("obsidian");
const { installMixins } = require("../mixin");
const { hoverElement, pointerHitsText, pointerOnText, wordCellOf } = require("./dom");
const { libraryKind, parseSlotTables } = require("./library");
const { bindParaphrase, bindReadingSenses, readingNotePath } = require("./reading");
const { listeningNotePath, articleNotePath, isInScope, isPluginExcludedNote } = require("../shared/notes");
const { markTable } = require("./tables");
const { sortTableByScore } = require("./columns");
const { PromoteMethods } = require("./features/promote");
const { TableSessionMethods } = require("./features/tableSession");
const { LibraryMethods } = require("./features/library");
const { ReadingWordMethods } = require("./features/readingWords");
const { TooltipMethods, sentenceAround } = require("./features/tooltip");
const { ReadingAudioMethods } = require("./features/readingAudio");
const { HighlightVisibilityMethods } = require("./features/highlightVisibility");
const { ScoreSortMethods } = require("./features/scoreSort");
const { TableScoreEditMethods } = require("./features/tableScoreEdit");
const { DoubleClickHighlightMethods } = require("./features/doubleClickHighlight");
const { AudioSeekMethods } = require("./features/audioSeek");
const { AudioSyncMethods } = require("./features/audioSync");
const TableSoundPlugin = require("../audio/plugin");

class HighlightDecomposePlugin extends Plugin {
  constructor() {
    super(...arguments);
    this.libraryRevision = 0;
    this.entriesCache = new Map();
    this.fileEntries = new Map();
    this.slotTables = new Map();
    this.sourceContents = new Map();
  }
  onload() {
    this.unloading = false;
    // 耳机点读先于本插件的表格处理加载，与合并前的插件加载顺序一致。
    this.tableSound = new TableSoundPlugin(this.app, this.manifest);
    this.tableSound.onMobileTableTap = (td) => this.handleMobileWordTap(td);
    this.addChild(this.tableSound);
    // 它启动时只处理「有变化的表格」，首次完整扫描靠之后的布局事件；插件热重载时
    // 没有那次事件，耳机会缺。界面就绪后（它的异步 onload 也已跑完）主动扫一次。
    this.app.workspace.onLayoutReady(() => {
      this.audioStartupTimer = setTimeout(() => {
        const ts = this.tableSound;
        if (!ts || !ts.requestUpdate) return;
        // 与它自己的 layout-change 处理完全相同。
        ts.managedContextsCache = null;
        ts.syncViewObservers();
        ts.requestUpdate(true);
      }, 300);
    });

    this.fileEntries = new Map();
    this.slotTables = new Map();
    this.sourceContents = new Map();
    this.readingRenderVersions = new WeakMap();
    this.libraryRevision = 0;
    this.libraryReady = false;
    this.libraryLoad = null;
    this.hoverToken = 0;
    this.activeEl = null;
    this.tip = document.body.createDiv({ cls: "hd-tooltip" });
    this.tip.hide();
    this.setupPromoteButton();
    this.setupDoubleClickHighlight();
    this.setupAudioSeek();
    this.setupAudioSync();
    this.setupReadingWords();
    this.setupHighlightVisibility();
    this.setupScoreSortAction();
    this.setupTableScoreEdit();
    this.registerMarkdownPostProcessor(async (el, ctx) => {
      if (!isInScope(ctx.sourcePath)) return;
      if (listeningNotePath(ctx.sourcePath) && !el.closest(".hd-tooltip")) {
        // 听力笔记只绑定题目里的同义改写悬停。
        const section = ctx.getSectionInfo(el);
        const file = this.app.vault.getAbstractFileByPath(ctx.sourcePath);
        if (!section || !file) return;
        const source = await this.app.vault.cachedRead(file);
        if (!this.unloading) {
          const lines = source.split("\n");
          const question = lines.slice(0, section.lineStart + 1).filter(line => /^#\s+/.test(line)).at(-1)?.trim() === "# 题目";
          bindParaphrase(el, lines.slice(section.lineStart, section.lineEnd + 1).join("\n"), question);
          // 本篇表格里查不到的高亮标为纯高亮: 「隐藏原文高亮底色」开启时仍保留底色。
          await this.ensureIndex(file);
          for (const mark of el.querySelectorAll("mark, u")) {
            if (mark.closest("table, pre, code, .internal-embed") || mark.dataset.hdPara) continue;
            mark.classList.toggle("hd-plain-highlight", !this.lookup(mark.textContent || "", ctx.sourcePath, sentenceAround(mark), true));
          }
          await this.bindAudioSyncSentences(el, ctx.sourcePath);
        }
        return;
      }
      if (!readingNotePath(ctx.sourcePath) || el.closest(".hd-tooltip")) return;
      const version = {};
      this.readingRenderVersions.set(el, version);
      const section = ctx.getSectionInfo(el);
      const file = this.app.vault.getAbstractFileByPath(ctx.sourcePath);
      if (!section || !file) return;
      const source = await this.app.vault.cachedRead(file);
      if (this.unloading || this.readingRenderVersions.get(el) !== version) return;
      const lines = source.split("\n");
      const question = lines.slice(0, section.lineStart + 1).filter(line => /^#\s+/.test(line)).at(-1)?.trim() === "# 题目";
      const slotMap = /<!--\s*slot[:：]/.test(source) ? parseSlotTables(source) : null;
      bindReadingSenses(
        el,
        lines.slice(section.lineStart, section.lineEnd + 1).join("\n"),
        ctx.sourcePath,
        (text, note) => this.hasReadingEntry(text, note, ctx.sourcePath, true),
        question,
        slotMap ? (name) => Boolean(slotMap.get(name)?.length) : null,
      );
      await this.ensureIndex(file);
      if (!this.unloading && this.readingRenderVersions.get(el) === version) {
        this.markPlainUnderlines(el, ctx.sourcePath);
        await this.bindAudioSyncSentences(el, ctx.sourcePath);
      }
    });
    this.app.workspace.onLayoutReady(() => {
      this.loadLibraries().then(() => Promise.all(this.app.workspace.getLeavesOfType("markdown")
        .map(leaf => leaf.view.file).filter(file => file && isInScope(file) && articleNotePath(file.path))
        .map(file => this.ensureIndex(file))))
        .then(() => this.refreshLibraryViews()).catch(error => console.error("[HighlightDecompose] Library indexing failed", error));
    });
    this.registerEvent(this.app.workspace.on("file-open", file => {
      if (file && isInScope(file) && articleNotePath(file.path)) this.ensureIndex(file)
        .catch(error => console.error("[HighlightDecompose] Article indexing failed", error));
    }));

    let scanQueued = false;
    let scanAll = false;
    let forceAll = false;
    let dirtyTables = new Set();
    const OWN_MUTATION_SELECTOR = ".audio-playback-btn, .hd-promote, .hd-slot-display, .hd-sense-lead, .hd-meaning-pos, .hd-br-space, .hd-mobile-meaning, .hd-floating-audio, .hd-score-badge, .mc-table-study, .hd-tooltip, .hd-sync-sent";
    const isOwnNode = (node) => node?.nodeType === 1 && Boolean(node.matches?.(OWN_MUTATION_SELECTOR));
    const tableSignature = (table, path, settings) =>
      `${path}\0${settings.vocabColumn1 || ""}\0${settings.vocabColumn2 || ""}\0${settings.vocabColumn3 || ""}\0${settings.sortTablesByScore ? "1" : "0"}\0${table.rows?.length || 0}\0${table.rows?.[0]?.cells?.length || 0}`;

    const scan = () => {
      this.tableScanFrame = null;
      if (this.unloading) return;
      scanQueued = false;
      const doAll = scanAll;
      const doForce = forceAll;
      const dirty = dirtyTables;
      scanAll = false;
      forceAll = false;
      dirtyTables = new Set();
      const settings = this.tableSound?.settings || {};
      let touched = false;
      for (const leaf of this.app.workspace.getLeavesOfType("markdown")) {
        const container = leaf.view.containerEl;
        const path = (leaf.view.file && leaf.view.file.path) || "";
        if (!isInScope(path)) {
          container.removeAttribute("data-hd-excluded");
          container.removeAttribute("data-hd-reading");
          container.removeAttribute("data-hd-passage");
          continue;
        }
        if (!doForce && (!leaf.view.contentEl?.isConnected || (!leaf.view.contentEl.offsetWidth && !leaf.view.contentEl.offsetHeight))) {
          continue;
        }
        const excluded = isPluginExcludedNote(path);
        container.toggleAttribute("data-hd-excluded", excluded);
        container.toggleAttribute("data-hd-reading", Boolean(readingNotePath(path)));
        container.toggleAttribute("data-hd-passage", Boolean(readingNotePath(path) || listeningNotePath(path)));
        const tables = (doAll || doForce)
          ? container.querySelectorAll("table")
          : [...dirty].filter((t) => t.isConnected && container.contains(t));
        if (!tables.length) continue;
        let resized = false;
        tables.forEach((t) => {
          const sig = tableSignature(t, path, settings);
          if (!doForce && !dirty.has(t) && t._hdMarkSig === sig) return;
          // Live preview caches each table's height and only re-measures on the
          // next click, then scrolls to correct it. Hiding columns / <br>s shrinks
          // the table, so tell CodeMirror right away instead.
          const live = t.closest(".cm-editor");
          if (live) this.patchTableRender(t);
          const before = live ? t.offsetHeight : 0;
          markTable(t, path, settings);
          if (excluded && this.tableSound) this.tableSound.bindBaseReferenceEntry(t);
          t._hdMarkSig = tableSignature(t, path, settings);
          touched = true;
          if (live && t.offsetHeight !== before) resized = true;
        });
        const cm = resized && leaf.view.editor && leaf.view.editor.cm;
        if (cm) cm.requestMeasure();
      }
      if (touched) {
        this.refreshPromoteSoon();
        this.syncScoreSortActions();
      }
    };
    const scheduleScan = ({ all = false, force = false } = {}) => {
      if (all) scanAll = true;
      if (force) forceAll = true;
      if (scanQueued) return;
      scanQueued = true;
      this.tableScanFrame = requestAnimationFrame(scan);
    };
    this.scheduleTableScan = scheduleScan;
    this.registerEvent(this.app.workspace.on("file-open", () => scheduleScan({ all: true })));
    this.registerEvent(this.app.workspace.on("active-leaf-change", () => scheduleScan({ all: true })));
    this.registerEvent(this.app.workspace.on("highlight-decompose:settings", () => scheduleScan({ all: true, force: true })));
    this.observer = new MutationObserver((records) => {
      let hasWork = false;
      for (const record of records) {
        const target = record.target instanceof Element ? record.target : record.target?.parentElement;
        if (!target || target._hdJustSorted || target.closest(".hd-tooltip, .mc-view, .mc-sheet, .hd-floating-audio, .hd-score-badge")) continue;
        let hasRelevantNode = false;
        for (const list of [record.addedNodes, record.removedNodes]) {
          for (const node of list) {
            if (!isOwnNode(node)) { hasRelevantNode = true; break; }
          }
          if (hasRelevantNode) break;
        }
        if (!hasRelevantNode) continue;
        const inMarkdown = target.closest('.workspace-leaf-content[data-type="markdown"]');
        if (inMarkdown) {
          const ownTable = target.closest("table");
          if (ownTable) {
            dirtyTables.add(ownTable);
            hasWork = true;
            continue;
          }
          for (const node of record.addedNodes) {
            if (node.nodeType !== 1 || isOwnNode(node)) continue;
            if (node.tagName === "TABLE") { dirtyTables.add(node); hasWork = true; }
            else if (node.querySelectorAll) {
              const nested = node.querySelectorAll("table");
              if (nested.length) { nested.forEach((t) => dirtyTables.add(t)); hasWork = true; }
            }
          }
        } else {
          for (const node of record.addedNodes) {
            if (node.nodeType !== 1 || isOwnNode(node)) continue;
            if (node.matches?.('.workspace-leaf-content[data-type="markdown"]') || node.querySelector?.('.workspace-leaf-content[data-type="markdown"]')) {
              scanAll = true;
              hasWork = true;
              break;
            }
          }
        }
      }
      if (hasWork) scheduleScan();
    });
    const observeRoot = this.app.workspace?.containerEl || document.body;
    this.observer.observe(observeRoot, { childList: true, subtree: true });
    this.app.workspace.onLayoutReady(() => scheduleScan({ all: true }));

    this.registerEvent(this.app.vault.on("modify", (f) => this.scheduleReindex(f)));
    this.registerEvent(this.app.vault.on("create", (f) => this.scheduleReindex(f)));
    this.registerEvent(this.app.vault.on("delete", (f) => {
      this.fileEntries.delete(f.path);
      this.slotTables.delete(f.path);
      this.sourceContents.delete(f.path);
      this.entrySignatures?.delete(f.path);
      if (libraryKind(f.path)) { this.libraryRevision++; this.refreshLibraryViews(); }
    }));
    this.registerEvent(
      this.app.vault.on("rename", (f, oldPath) => {
        this.fileEntries.delete(oldPath);
        this.slotTables.delete(oldPath);
        this.sourceContents.delete(oldPath);
        this.entrySignatures?.delete(oldPath);
        if (libraryKind(oldPath)) this.libraryRevision++;
        this.scheduleReindex(f);
        if (libraryKind(oldPath)) this.refreshLibraryViews();
      })
    );

    const isOverActualContent = (e, el, cell) => {
      if (!el) return false;
      const meaningCell = e.target instanceof Element
        && e.target.closest(".hd-base-examples-table tr.hd-row > td:nth-child(2)");
      if (meaningCell) return pointerHitsText(e, meaningCell);
      if (el.matches("mark, u, .cm-highlight, strong, em, b, i, a, code")) return true;
      // If hovering cell or row
      const targetCell = cell?.closest("td, th") || cell || (el.matches("td, th") ? el : null);
      if (!targetCell) return true;
      // 词汇表/短语表: 鼠标在「释义」「意群」等非词头列上时不弹卡片, 只有词头格触发。
      if (el.matches("tr.hd-row") && el.closest(".hd-decomp-table, .hd-phrase-table, .hd-context-card")
        && targetCell.parentElement && targetCell !== wordCellOf(targetCell.parentElement)) return false;
      // In first cell (headword column), check if cell has text
      if (targetCell.parentElement && targetCell === wordCellOf(targetCell.parentElement)) {
        // 词头格整格都触发卡片, 但耳机、高亮按钮所在的竖向整条区域(含上下空白)不触发。
        const buttons = [...targetCell.querySelectorAll(".audio-playback-btn, .hd-promote")];
        if (this.promoteBtn?.isConnected) buttons.push(this.promoteBtn);
        for (const btn of buttons) {
          const r = btn.getBoundingClientRect();
          if (r.width > 0 && e.clientX >= r.left - 4 && e.clientX <= r.right + 4) return false;
        }
        return true;
      }
      // In 短语 cell (or other cells), check if mouse is within the text range or text nodes
      if (document.caretRangeFromPoint) {
        const range = document.caretRangeFromPoint(e.clientX, e.clientY);
        if (range && range.startContainer) {
          const node = range.startContainer;
          if (node.nodeType === 3 && node.nodeValue.trim().length > 0) {
            // Check character bounding box if possible
            const testRange = document.createRange();
            testRange.setStart(node, Math.max(0, range.startOffset - 1));
            testRange.setEnd(node, Math.min(node.nodeValue.length, range.startOffset + 1));
            const rect = testRange.getBoundingClientRect();
            // allow a 16px tolerance around the character
            if (rect.width > 0 && Math.abs(e.clientX - (rect.left + rect.right) / 2) < 24 && Math.abs(e.clientY - (rect.top + rect.bottom) / 2) < 20) {
              return true;
            }
          }
        }
      }
      // Fallback: check inner wrapper bounds
      const wrapper = targetCell.querySelector(":scope > .table-cell-wrapper") || targetCell;
      const textSpan = wrapper.querySelector("strong, mark, .cm-highlight, span") || wrapper;
      const wr = textSpan.getBoundingClientRect();
      return e.clientX >= wr.left - 8 && e.clientX <= wr.right + 8 && e.clientY >= wr.top - 4 && e.clientY <= wr.bottom + 4;
    };

    if (Platform.isMobile) {
      this.registerDomEvent(document, "click", (e) => {
        const el = hoverElement(e.target);
        const cell = e.target instanceof Element && e.target.closest("td, th, mark, u, .cm-highlight");
        if (el && isOverActualContent(e, el, cell) && (el !== this.activeEl || cell !== this.activeCell)) this.show(el, cell);
        else if (!(e.target instanceof Element && e.target.closest(".hd-tooltip"))) this.hide();
      });
      this.registerDomEvent(document, "scroll", (e) => {
        if (e.target instanceof Element && e.target.closest(".hd-tooltip")) return;
        if (this.activeEl) this.hide();
      }, true);
      return;
    }

    // 鼠标离开高亮或词头格(包括移到卡片上)时立即收起卡片。
    const rowCardActive = () => Boolean(this.activeEl);
    const leaveCard = () => rowCardActive() ? this.hide() : this.scheduleHide();
    const updateHover = (e) => {
      const target = e.target instanceof Element ? e.target : null;
      if (target && !this.activeEl && !this.hideTimer && !target.closest(".markdown-preview-view, .markdown-source-view, .hd-tooltip")) return;
      this.hoverReadingAudio(target || document.body);
      // 鼠标移进卡片: 保持显示, 可以在卡片里停留、选字
      if (target && target.closest(".hd-tooltip")) return rowCardActive() ? this.hide() : this.cancelHide();
      if (!target || target.closest(".audio-playback-btn, .hd-promote")) return this.hide();
      const el = hoverElement(target);
      const cell = target.closest("td, th, mark, u, .cm-highlight");
      if (!el || !isOverActualContent(e, el, cell)) return leaveCard();
      if (el !== this.activeEl || cell !== this.activeCell) this.show(el, cell);
      else this.cancelHide();
    };
    this.registerDomEvent(document, "mouseover", updateHover);
    this.registerDomEvent(document, "mousemove", updateHover);
    this.registerDomEvent(document, "mouseout", (e) => {
      const target = e.relatedTarget instanceof Element ? e.relatedTarget : null;
      if (target && target.closest(".hd-tooltip")) return rowCardActive() ? this.hide() : this.cancelHide();
      if (!target || target.closest(".audio-playback-btn, .hd-promote")) return this.hide();
      const next = hoverElement(target);
      const cell = target.closest("td, th, mark, u, .cm-highlight");
      // Moving between child elements of the same content keeps its card.
      if (next === this.activeEl && cell === this.activeCell) return this.cancelHide();
      leaveCard();
    });
    const leavePassage = () => {
      this.hide();
    };
    this.registerDomEvent(window, "blur", leavePassage);
    this.registerDomEvent(document, "mouseleave", leavePassage);
    this.registerDomEvent(document, "scroll", (e) => {
      if (e.target instanceof Element && e.target.closest(".hd-tooltip")) return;
      leavePassage();
      this.refreshPromoteSoon();
    }, true);
  }
  handleMobileWordTap(td) {
    const row = td && typeof td.closest === "function" ? td.closest("tr.hd-row") : null;
    if (!row || td !== wordCellOf(row)) {
      this.hide();
      return;
    }
    if (row === this.activeEl && td === this.activeCell) {
      this.hide();
      return;
    }
    void this.show(row, td);
  }
  onunload() {
    this.unloading = true;
    if (this.tableSound) this.tableSound.onMobileTableTap = null;
    this.stopListeningHover();
    this.clearReadingHighlight();
    document.querySelectorAll("[data-hd-passage]").forEach(el => el.removeAttribute("data-hd-passage"));
    document.querySelectorAll(".hd-answer-blank").forEach(el => el.replaceWith(document.createTextNode("________")));
    clearTimeout(this.audioStartupTimer);
    if (this.reindexTimers) {
      for (const timer of this.reindexTimers.values()) clearTimeout(timer);
      this.reindexTimers.clear();
    }
    cancelAnimationFrame(this.tableScanFrame);
    cancelAnimationFrame(this.promoteRefreshFrame);
    if (this.tableRenderProto) {
      this.tableRenderProto.proto.render = this.tableRenderProto.original;
      if (this.tableRenderProto.originalGetClosestCell) {
        this.tableRenderProto.proto.getClosestCell = this.tableRenderProto.originalGetClosestCell;
      }
    }
    this.cleanupScoreSortActions();
    this.cleanupTableScoreEdit();
    this.observer.disconnect();
    document.querySelectorAll("table").forEach((t) => {
      sortTableByScore(t, false);
      delete t._hdScoreSorted;
      delete t.dataset.hdHasScore;
      delete t._hdMarkSig;
    });
    document.querySelectorAll(".hd-passage-phrase").forEach(span => span.replaceWith(...span.childNodes));
    document.querySelectorAll(".hd-sync-sent").forEach(span => span.replaceWith(...span.childNodes));
    document.querySelectorAll("[data-hd-excluded]").forEach((el) => el.removeAttribute("data-hd-excluded"));
    document.querySelectorAll(".hd-decomp-table").forEach((t) => t.classList.remove("hd-decomp-table"));
    document.querySelectorAll(".hd-column-table").forEach((t) => {
      t.classList.remove("hd-column-table");
      delete t.dataset.hdHidden;
    });
    document.querySelectorAll(".hd-mobile-meaning").forEach((el) => el.remove());
    document.querySelectorAll(".hd-mobile-source").forEach((el) => el.replaceWith(...el.childNodes));
    document.querySelectorAll(".hd-mobile-definition").forEach((cell) => {
      cell.classList.remove("hd-mobile-definition");
      delete cell.dataset.hdMobileLabel;
    });
    document.querySelectorAll(".hd-mobile-table").forEach((table) => table.classList.remove("hd-mobile-table"));
    document.querySelectorAll(".hd-slot-display").forEach((el) => el.remove());
    document.querySelectorAll(".hd-slot-source").forEach((el) => el.replaceWith(...el.childNodes));
    document.querySelectorAll(".hd-chunk-source").forEach((el) => el.replaceWith(...el.childNodes));
    document.querySelectorAll(".hd-chunk-meaning-cell, .hd-chunk-meaning-head").forEach((cell) => {
      cell.classList.remove("hd-chunk-meaning-cell", "hd-chunk-meaning-head");
      delete cell.dataset.hdMeaning;
      delete cell.dataset.hdMeaningLabel;
    });
    document.querySelectorAll(".hd-meaning-table").forEach((table) => table.classList.remove("hd-meaning-table"));
    document.querySelectorAll(".hd-context-card").forEach((table) => table.classList.remove("hd-context-card"));
    document.querySelectorAll(".hd-writing-example-table").forEach((table) => table.classList.remove("hd-writing-example-table"));
    document.querySelectorAll(".hd-hidden-col").forEach((c) => c.classList.remove("hd-hidden-col"));
    document.querySelectorAll(".hd-visible-last").forEach((c) => c.classList.remove("hd-visible-last"));
    document.querySelectorAll(".hd-phrase-table").forEach((t) => t.classList.remove("hd-phrase-table"));
    document.querySelectorAll(".hd-base-table").forEach((t) => t.classList.remove("hd-base-table"));
    document.querySelectorAll(".hd-base-examples-table").forEach((t) => t.classList.remove("hd-base-examples-table"));
    document.querySelectorAll(".hd-row").forEach((r) => r.classList.remove("hd-row"));
    document.querySelectorAll(".hd-phrase-meaning").forEach((m) => m.replaceWith(...m.childNodes));
    document.querySelectorAll(".hd-sense-lead, .hd-meaning-pos").forEach((el) => el.replaceWith(...el.childNodes));
    document.querySelectorAll(".hd-meaning-cell").forEach((el) => el.classList.remove("hd-meaning-cell"));
    document.querySelectorAll(".hd-cell-phonetic").forEach((m) => m.replaceWith(...m.childNodes));
    document.querySelectorAll(".hd-br-space").forEach((sp) => sp.remove());
    document.querySelectorAll(".hd-qtype").forEach((q) => q.replaceWith(...q.childNodes));
    document.querySelectorAll(".hd-ex-meaning").forEach((ex) => {
      const word = ex.previousSibling;
      if (word && word.nodeType === 3) word.nodeValue += ex.textContent;
      else ex.before(ex.textContent);
      ex.remove();
    });
    document.querySelectorAll(".hd-br-hidden").forEach((br) => br.classList.remove("hd-br-hidden"));
    document.querySelectorAll("[data-hd-flat]").forEach((el) => el.removeAttribute("data-hd-flat"));
    this.tip.remove();
    if (this.promoteBtn) this.promoteBtn.remove();
  }
}

installMixins(HighlightDecomposePlugin, AudioSeekMethods, AudioSyncMethods, DoubleClickHighlightMethods, PromoteMethods, TableSessionMethods, LibraryMethods, ReadingWordMethods, TooltipMethods, ReadingAudioMethods, HighlightVisibilityMethods, ScoreSortMethods, TableScoreEditMethods);

module.exports = HighlightDecomposePlugin;

},
"mixin": function (module, exports, require) {
// 把一组「方法类」的方法拷到目标类的原型上。每个功能文件只负责自己那组方法，
// 通过 this 访问插件实例；同名方法重复安装会直接报错，避免静默覆盖。
function installMixins(target, ...mixins) {
  for (const mixin of mixins) {
    for (const key of Object.getOwnPropertyNames(mixin.prototype)) {
      if (key === "constructor") continue;
      if (Object.prototype.hasOwnProperty.call(target.prototype, key)) {
        throw new Error(`${target.name}.${key} 被重复定义`);
      }
      Object.defineProperty(target.prototype, key, Object.getOwnPropertyDescriptor(mixin.prototype, key));
    }
  }
}

module.exports = { installMixins };

},
"hd/dom": function (module, exports, require) {
const { isChunkHeader } = require("../shared/headers");
const HIGHLIGHT_SELECTOR = "mark, u, .cm-highlight, tr.hd-row";

const hoverElement = (target) => target instanceof Element
  && !target.closest(".hd-tooltip")
  ? target.closest("tr.hd-row") || target.closest("mark, .cm-highlight") || target.closest("u")
  : null;

const PROMOTE_CELL_SELECTOR = ".hd-decomp-table tr.hd-row > td.hd-word-cell, .hd-phrase-library tr.hd-row > td.hd-word-cell, .hd-base-examples-table tr.hd-row > td:first-child";

// 选中整列时 Obsidian 会在表头再挂一个编辑器（原 wrapper 被隐藏但仍在 DOM 里），
// 直接读 textContent 会得到「释义释义」，列名匹配失败，意群列就会被重新露出来。
// 所以只读第一个直接子 wrapper（原始文字）。
const headerText = (cell) => {
  const wrapper = cell.querySelector(":scope > .table-cell-wrapper");
  return ((wrapper || cell).textContent || "").replace(/[\*_~`#]/g, "").trim();
};

// 意群列在首列的表（`意群 | 单词 | 释义 | 拆解`、`意群 | 短语 | 释义`）词在第 2 列，其余表词在第 1 列。
function wordColumnIndex(table) {
  const headerRow = table && table.querySelector ? table.querySelector("thead tr, tr") : null;
  const first = headerRow && headerRow.cells && headerRow.cells[0];
  return first && isChunkHeader(headerText(first)) ? 1 : 0;
}

// 这一行的词条格（词头所在格）。
function wordCellOf(row) {
  if (!row || !row.cells) return null;
  const table = row.closest ? row.closest("table") : null;
  return row.cells[wordColumnIndex(table)] || row.cells[0] || null;
}

// Read the current cell, including unsaved edits' static rendering, without
// borrowing cached definitions or serializing editor/button UI into the card.
function cellMarkdown(cell) {
  if (!cell) return "";
  const root = cell.querySelector(":scope > .table-cell-wrapper, :scope > .hd-mobile-source") || cell;
  const read = (node) => {
    if (node.nodeType === 3) return node.nodeValue;
    if (node.nodeType !== 1) return "";
    if (node.matches("button, .audio-playback-btn, .hd-promote, .clickable-icon, .cm-editor, .hd-slot-display")) return "";
    if (node.tagName === "BR") return "<br>";
    const text = Array.from(node.childNodes, read).join("");
    if (node.matches("strong, b")) return `**${text}**`;
    if (node.matches("mark, .cm-highlight")) return `==${text}==`;
    return text;
  };
  return Array.from(root.childNodes, read).join("").trim();
}

// Hit the actual character under the pointer, not the cell's padding or the
// nearest caret (which browsers also return for empty space beside a line).
function pointerHitsText(event, root) {
  const caret = document.caretRangeFromPoint && document.caretRangeFromPoint(event.clientX, event.clientY);
  const node = caret && caret.startContainer;
  if (!node || node.nodeType !== Node.TEXT_NODE || !root.contains(node)) return false;
  const range = document.createRange();
  for (const offset of [caret.startOffset, caret.startOffset - 1]) {
    if (offset < 0 || offset >= node.length || !/\S/.test(node.nodeValue[offset])) continue;
    range.setStart(node, offset);
    range.setEnd(node, offset + 1);
    for (const rect of range.getClientRects()) {
      if (rect.width > 0 && event.clientX >= rect.left && event.clientX <= rect.right
          && event.clientY >= rect.top && event.clientY <= rect.bottom) return true;
    }
  }
  return false;
}

// 词头格: 只在词头文字本身(含词间空格)的行框内才算命中, 格子留白不算。
function pointerOnText(event, root, pad = 2) {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    // .cm-editor 只排除词头格内部嵌套的编辑器; 实时预览里整篇笔记本身就在 .cm-editor 内, 不能按祖先判断。
    acceptNode: (n) => {
      if (!/\S/.test(n.nodeValue) || !n.parentElement) return NodeFilter.FILTER_REJECT;
      if (n.parentElement.closest("button, .audio-playback-btn, .hd-promote, .clickable-icon")) return NodeFilter.FILTER_REJECT;
      const editor = n.parentElement.closest(".cm-editor");
      return editor && root.contains(editor) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT;
    },
  });
  const range = document.createRange();
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    range.selectNodeContents(n);
    for (const r of range.getClientRects()) {
      if (r.width > 0 && event.clientX >= r.left - pad && event.clientX <= r.right + pad
          && event.clientY >= r.top - pad && event.clientY <= r.bottom + pad) return true;
    }
  }
  return false;
}

function splitCells(line) {
  return line.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map((c) => c.trim());
}

function cleanText(text) {
  return (text || "").replace(/\*\*/g, "").replace(/==/g, "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
}

function normalize(text) {
  return cleanText(text).toLowerCase();
}

// Leading <br>s only align a cell with multi-line neighbours; the headword is
// the first non-empty line.
const LEADING_BREAKS = /^(?:\s*<br\s*\/?>)+/i;

function firstLine(html) {
  return html.replace(LEADING_BREAKS, "").split(/<br\s*\/?>/i)[0];
}

// 单词表第一列显示短语时, 短语放在 .hd-slot-display 里; 读词头的函数都跳过它。
function createSpan({ cls, text }) {
  const span = document.createElement("span");
  span.className = cls;
  if (text) span.textContent = text;
  return span;
}

module.exports = { createSpan, HIGHLIGHT_SELECTOR, hoverElement, PROMOTE_CELL_SELECTOR, headerText, wordColumnIndex, wordCellOf, cellMarkdown, pointerHitsText, pointerOnText, splitCells, cleanText, normalize, LEADING_BREAKS, firstLine };

},
"shared/headers": function (module, exports, require) {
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

},
"hd/library": function (module, exports, require) {
const { isChunkHeader, isPhraseCategoryHeader } = require("../shared/headers");
const { LEADING_BREAKS, cleanText, firstLine, normalize, splitCells } = require("./dom");
const { SCORE_HEADER, clampScore, cleanHeadword } = require("./scoreWrite");
const { articleNotePath, isPluginExcludedNote, listeningNotePath } = require("../shared/notes");

const CENTRAL_WORD_ROOT = "02. word/b. 剑雅阅读真题/";

const LISTENING_WORD_ROOT = "02. word/m. 剑雅听力真题/";

function listeningMetadata(cell) {
  const tag = String(cell || "").match(/<span\b[^>]*\bclass="hd-listening-source"[^>]*>/)?.[0] || "";
  const decode = value => value.replace(/&quot;/g, '"').replace(/&#x27;|&#39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
  const source = decode(tag.match(/\bdata-source="([^"]*)"/)?.[1] || "");
  const forms = decode(tag.match(/\bdata-forms="([^"]*)"/)?.[1] || "");
  return { sourcePath: listeningNotePath(source) ? source : "", forms: forms.split(";").map(normalize).filter(Boolean) };
}

function listeningSectionSource(title) {
  return listeningNotePath(`05. listening/${title.replace(/\.md$/i, "")}.md`);
}

const CENTRAL_CONTEXT_PHRASE_ROOT = "03. phrase/未整理短语.md";

const CENTRAL_PHRASE_ROOT = "03. phrase/a. 剑雅通用短语/";

function libraryKind(path) {
  const relative = (path || "").replace(/^a\. language\//, "");
  return relative.startsWith("02. word/") ? "word"
    : relative.startsWith(CENTRAL_CONTEXT_PHRASE_ROOT) ? "context"
    : relative.startsWith("03. phrase/") ? "phrase" : "";
}

function libraryPriority(path) {
  const relative = (path || "").replace(/^a\. language\//, "");
  return relative.startsWith(CENTRAL_WORD_ROOT) ? 0
    : relative.startsWith(CENTRAL_CONTEXT_PHRASE_ROOT) ? 1
    : relative.startsWith(CENTRAL_PHRASE_ROOT) ? 2
    : libraryKind(path) === "word" ? 3 : 4;
}

function headwordOf(cell) {
  return normalize(firstLine(cell));
}

// The hidden detail column: 拆解 in vocabulary tables, or 释义 in phrase /
// grammar / listening tables (`短语 | 短语 | 释义`). Both start with the meaning.
function detailColumn(names) {
  const decomp = names.findIndex((h) => /拆解|英意/.test(h));
  if (decomp >= 0) return decomp;
  return (names[1] === "短语" || isChunkHeader(names[1]) || isChunkHeader(names[0])) ? names.indexOf("释义") : -1;
}

// 词汇表(`单词 | 释义 | 记忆 | 意群 | 拆解`)的中文释义只存在「释义」列, 记忆锚点只存在「记忆」列;
// 拆解格是 `/音标/<br><br>英文释义`。卡片的渲染链路按「音标 / 中文释义 / 记忆锚点 / 英文释义」四段读,
// 所以在读入时把释义列、记忆列依次插回音标之后。
function composeDecomp(meaning, decomp, memory) {
  // 释义列词性之间的空行只是版式, 合并时收成单换行, 免得被当成下一块; 卡片按词性自行留白。
  const flatMeaning = (meaning || "").replace(/(?:<br\s*\/?>\s*){2,}/gi, "<br>");
  const inserts = [flatMeaning, memory].map((s) => (s || "").trim()).filter(Boolean);
  if (!inserts.length) return decomp;
  const parts = (decomp || "").split(/<br\s*\/?>\s*<br\s*\/?>/).map((p) => p.trim()).filter(Boolean);
  const at = parts.length && /^\/[^/]+\/$/.test(parts[0]) ? 1 : 0;
  parts.splice(at, 0, ...inserts);
  return parts.join("<br><br>");
}

function parseTables(content, path) {
  if (isPluginExcludedNote(path)) return [];
  const entries = [];
  const lines = content.split("\n");
  const listeningLibrary = (path || "").replace(/^a\. language\//, "").startsWith(LISTENING_WORD_ROOT);
  let sectionSource = "";
  let inCode = false;
  let tableIndex = -1;
  for (let i = 0; i + 1 < lines.length; i++) {
    if (/^\s*```/.test(lines[i])) { inCode = !inCode; continue; }
    if (inCode) continue;
    // 听力集中表按文章分节: `# 02. 咨询办理/Accommodation Options` 即来源 05. listening/….md
    const heading = listeningLibrary && lines[i].match(/^#\s+(.+?)\s*$/);
    if (heading) sectionSource = listeningSectionSource(heading[1]);
    if (!lines[i].trim().startsWith("|") || !/^\s*\|\s*:?-{3,}/.test(lines[i + 1])) continue;
    tableIndex++;
    const header = splitCells(lines[i]).map((h) => h.replace(/[\*=_`]/g, "").trim());
    const wordIdx = isChunkHeader(header[0]) ? 1 : 0; // 意群列在首列时词在第 2 列
    const decompCol = detailColumn(header) >= 0 ? detailColumn(header)
      : (libraryKind(path) || articleNotePath(path)) && (/单词|答案词|短语|词块|考点词|^表达$/.test(header[wordIdx]) || isPhraseCategoryHeader(header[wordIdx])) ? header.indexOf("释义") : -1;
    if (decompCol < 0) {
      let end = i + 1;
      while (end + 1 < lines.length && lines[end + 1].trim().startsWith("|")) end++;
      i = end;
      continue;
    }
    const isMeaning = header[decompCol] === "释义";
    const isPhrase = /短语|词块|^表达$/.test(header[wordIdx] || "") || isPhraseCategoryHeader(header[wordIdx] || "") || ["phrase", "context"].includes(libraryKind(path));
    const meaningCol = !isMeaning && header.some((h) => /拆解|英意/.test(h)) ? header.indexOf("释义") : -1;
    const memoryCol = !isMeaning && header.some((h) => /拆解|英意/.test(h)) ? header.indexOf("记忆") : -1;
    const chunkCol = header.findIndex((h, i) => i !== wordIdx && (h === "短语" || isChunkHeader(h)));
    const phCol = isMeaning ? -1 : header.indexOf("音标");
    const synCol = header.indexOf("同义词");
    const exCol = header.indexOf("例句");
    const scoreCol = header.indexOf(SCORE_HEADER);
    let j = i + 2;
    for (; j < lines.length && lines[j].trim().startsWith("|"); j++) {
      const cells = splitCells(lines[j]);
      const rawWord = firstLine(cells[wordIdx] || "");
      const displayWord = cleanText(rawWord);
      const word = displayWord.toLowerCase();
      let decomp = (cells[decompCol] || "").replace(LEADING_BREAKS, "");
      if (meaningCol >= 0 || memoryCol >= 0) {
        decomp = composeDecomp(meaningCol >= 0 ? cells[meaningCol] : "", decomp, memoryCol >= 0 ? cells[memoryCol] : "");
      }
      if (!word) continue;
      const keys = new Set([word]);
      const chunk = chunkCol >= 0 ? cells[chunkCol] || "" : "";
      for (const m of chunk.matchAll(/\*\*(.+?)\*\*/g)) keys.add(normalize(m[1]));
      const listening = listeningMetadata(cells[wordIdx]);
      if (!listening.sourcePath && sectionSource) listening.sourcePath = sectionSource;
      // 听力笔记自己的单词表与短语表: 来源即本篇。
      if (!listening.sourcePath && listeningNotePath(path)) listening.sourcePath = listeningNotePath(path);
      if (listening.sourcePath) {
        for (const form of [...word.split(/\s*\/\s*/), ...listening.forms]) keys.add(normalize(form));
      }
      let ph = phCol >= 0 ? (cells[phCol] || "").replace(/^\/|\/$/g, "").trim() : "";
      if (!ph && cells[wordIdx] && cells[wordIdx].includes("<br>")) {
        const parts = cells[wordIdx].split(/<br\s*\/?>/i);
        if (parts.length > 1 && parts[1].trim().startsWith("/")) {
          ph = parts[1].replace(/^\/|\/$/g, "").trim();
        }
      }
      if (!ph && decomp) {
        const dparts = decomp.split(/<br\s*\/?>\s*<br\s*\/?>/);
        for (const part of dparts) {
          const trimmed = part.trim();
          if (trimmed.startsWith("/") && trimmed.endsWith("/")) {
            ph = trimmed.replace(/^\/|\/$/g, "").trim();
            break;
          }
        }
      }
      const syn = synCol >= 0 ? (cells[synCol] || "").trim() : "";
      const examples = exCol >= 0 ? (cells[exCol] || "").trim() : "";
      entries.push({ word, ...(displayWord && displayWord !== word ? { displayWord } : {}), chunk: normalize(chunk), decomp, keys, path, isMeaning, isPhrase, ph, ...(syn ? { syn } : {}), ...(examples ? { examples } : {}),
        ...(scoreCol >= 0 ? {
          score: clampScore(cells[scoreCol]),
          scoreMeta: {
            headerLine: i,
            tableIndex,
            origIdx: j - (i + 2),
            scoreCol,
            headword: cleanHeadword(cells[wordIdx] || ""),
          },
        } : {}),
        ...(listening.sourcePath ? { sourcePath: listening.sourcePath,
          chunkText: chunk.replace(/\*\*|==/g, "").replace(/<br\s*\/?>/gi, " ").trim() } : {}) });
    }
    i = j - 1;
  }
  return entries;
}

// Cheap lemma guesses for when the highlight's form is not bolded in any 短语.
function candidates(text) {
  const t = normalize(text);
  const out = [t];
  const add = (s) => s && s.length > 1 && !out.includes(s) && out.push(s);
  const contractions = /^(?:it|that|there|here|what|who|where|when|how|let|he|she)['’]s$/;
  if (/['’]s$/.test(t) && !contractions.test(t)) {
    for (const form of candidates(t.slice(0, -2))) add(form);
  } else if (/s['’]$/.test(t)) {
    for (const form of candidates(t.slice(0, -1))) add(form);
  }
  const irregular = { bore: "bear", borne: "bear", clung: "cling", dwelt: "dwell", dug: "dig", laid: "lay", bred: "breed", fed: "feed", foresaw: "foresee", foreseen: "foresee", grew: "grow", grown: "grow", shook: "shake", shaken: "shake", sought: "seek", caught: "catch", taught: "teach", thought: "think", brought: "bring", found: "find", ground: "grind", froze: "freeze", frozen: "freeze", arose: "arise", arisen: "arise", withdrew: "withdraw", withdrawn: "withdraw", swelled: "swell", swollen: "swell", sank: "sink", sunk: "sink", shrank: "shrink", shrunk: "shrink", shrunken: "shrink", swung: "swing", threw: "throw", thrown: "throw", lay: "lie", lain: "lie", wrote: "write", written: "write", took: "take", taken: "take", went: "go", gone: "go", made: "make", ran: "run", rose: "rise", risen: "rise" };
  add(irregular[t]);
  // Genuine inflections only; -ly and other derivations need their own entries.
  add(({ mice: "mouse", children: "child", men: "man", women: "woman", teeth: "tooth", feet: "foot",
    geese: "goose", oxen: "ox", phenomena: "phenomenon", criteria: "criterion", stimuli: "stimulus",
    hypotheses: "hypothesis", knives: "knife", wives: "wife", calves: "calf",
    overtook: "overtake", overtaken: "overtake", spun: "spin", stuck: "stick", misled: "mislead", woven: "weave", wove: "weave", felt: "feel", sawn: "saw", done: "do", did: "do", blown: "blow", blew: "blow", bacteria: "bacterium", rebuilt: "rebuild", drawn: "draw", drew: "draw",
    spoilt: "spoil", rethought: "rethink", fishermen: "fisherman" })[t]);
  if (t.endsWith("ies") || t.endsWith("ied")) add(t.slice(0, -3) + "y");
  if (t.endsWith("ves") && t.length > 4) {
    add(t.slice(0, -3) + "f");
    add(t.slice(0, -3) + "fe");
  }
  if (t.endsWith("es")) add(t.slice(0, -2));
  if (t.endsWith("s")) add(t.slice(0, -1));
  if (t.endsWith("ed")) {
    if (t.endsWith("cked") && t.length > 5) add(t.slice(0, -3));
    if (/[sczvg]ed$/.test(t)) add(t.slice(0, -1));
    add(t.slice(0, -2));
    add(t.slice(0, -1));
  }
  if (t.endsWith("ing")) {
    if (t.endsWith("ying") && t.length > 4) add(t.slice(0, -4) + "ie");
    if (t.endsWith("cking") && t.length > 6) add(t.slice(0, -4));
    // emphasising → emphasise 先于 emphasis; 词表里只有一个时两种都能命中。
    if (/[sczv]ing$/.test(t)) add(t.slice(0, -3) + "e");
    add(t.slice(0, -3));
    add(t.slice(0, -3) + "e");
  }
  if (t.endsWith("ier") && t.length > 4) add(t.slice(0, -3) + "y");
  if (t.endsWith("iest") && t.length > 5) add(t.slice(0, -4) + "y");
  if (t.endsWith("er") && t.length > 4) {
    add(t.slice(0, -2));
    add(t.slice(0, -1));
  }
  if (t.endsWith("est") && t.length > 5) {
    add(t.slice(0, -3));
    add(t.slice(0, -2));
  }
  for (const s of out.slice(1)) if (/([b-df-hj-np-tv-z])\1$/.test(s)) add(s.slice(0, -1));
  return out;
}

function cellHeadword(cell) {
  const clone = cell.cloneNode(true);
  clone.querySelectorAll("button, .clickable-icon, .hd-slot-display").forEach((b) => b.remove());
  const first = firstLine(clone.innerHTML);
  const div = document.createElement("div");
  div.innerHTML = first;
  return (div.textContent || "").trim();
}

function parseSlotTables(content) {
  const map = new Map();
  if (!content) return map;
  const lines = String(content).split("\n");
  let fence = null;
  for (let i = 0; i + 1 < lines.length; i++) {
    const marker = lines[i].match(/^ {0,3}(`{3,}|~{3,})(.*)$/);
    if (fence) {
      if (marker && marker[1][0] === fence.char && marker[1].length >= fence.length && !marker[2].trim()) fence = null;
      continue;
    }
    if (marker) { fence = { char: marker[1][0], length: marker[1].length }; continue; }
    if (!lines[i].trim().startsWith("|") || !/^\s*\|\s*:?-{3,}/.test(lines[i + 1])) continue;
    const header = splitCells(lines[i]).map((h) => h.replace(/[\*=_`]/g, "").trim());
    if (header.length < 2 || !header[0]) continue;
    const slotName = header[0];
    const meaningCol = header.indexOf("释义", 1);
    const valCol = meaningCol >= 0 ? meaningCol : 1;
    let rows = map.get(slotName);
    if (!rows) { rows = []; map.set(slotName, rows); }
    const seen = new Set(rows.map((r) => r.phrase));
    let j = i + 2;
    for (; j < lines.length && lines[j].trim().startsWith("|"); j++) {
      const cells = splitCells(lines[j]);
      const phrase = (cells[0] || "").replace(/==/g, "").trim();
      const meaning = (cells[valCol] || "").replace(/==/g, "").trim();
      if (!phrase || seen.has(phrase)) continue;
      seen.add(phrase);
      rows.push({ phrase, meaning });
    }
    i = j - 1;
  }
  return map;
}

module.exports = { listeningSectionSource, CENTRAL_WORD_ROOT, LISTENING_WORD_ROOT, listeningMetadata, CENTRAL_CONTEXT_PHRASE_ROOT, CENTRAL_PHRASE_ROOT, libraryKind, libraryPriority, headwordOf, detailColumn, composeDecomp, parseTables, parseSlotTables, candidates, cellHeadword };

},
"hd/scoreWrite": function (module, exports, require) {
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

},
"shared/notes": function (module, exports, require) {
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

},
"hd/reading": function (module, exports, require) {
const { normalize } = require("./dom");

function appendInline(parent, text) {
  text.split(/<br\s*\/?>/).forEach((line, i) => {
    if (i > 0) parent.createEl("br");
    line.split(/\*\*(.+?)\*\*/).forEach((part, k) => {
      if (!part) return;
      if (k % 2) parent.createEl("strong", { text: part });
      else parent.appendText(part);
    });
  });
}

// 牛津英文释义块的词性行：`v. 主项`（词性与第一个主项同行）。
const EN_POS = /^(n\.|v\.|vb\.|vt\.|vi\.|adj\.|adv\.|prep\.|conj\.|pron\.|int\.|det\.|num\.|abbr\.|comb\.|contr\.|inf\.|symbol\.)(?:\s+(.*))?$/;

// A reading occurrence owns its sense: ==issued==<!--search: issue | 签发-->.
// The shared entry never owns an article's choice of sense.
function readingNotePath(path) {
  return String(path || "").match(/(?:^|\/)((?:02\. word|05\. listening\/30\. 拓展语料|06\. reading|07\. writing|09\. speaking|10\. practice\/reading|11\. passages|12\. books)\/.*\.md)$/i)?.[1] || "";
}

function senseContext(text) {
  return normalize(String(text || "")).replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

function chunkMatchesContext(entry, context) {
  const chunk = senseContext(entry.chunk);
  const surrounding = senseContext(context);
  return !!chunk && (" " + surrounding + " ").includes(" " + chunk + " ");
}

// Vocabulary cards keep the reading-tested senses stored in the current cell.
// Article cards read the entry from the article's own table, where ==...== marks
// this article's context sense: preserveHighlights === "context" keeps them as such.
// false drops the marks (old annotation-driven cards pick their own sense).
const MEANING_POS_RE = /^(?:n|v|vb|vt|vi|adj|adv|prep|conj|pron|int|det|num|abbr|exclam|art|aux|modal|phr|prefix|suffix|comb)\.\s*/;

// 找出单行释义中每个语义方向(括号外 `;` 分隔)的第一个释义(括号外 `,` 之前)的起止区间。
// 单义项行同样高亮其第一个释义; 跳过行首词性标签。
function senseLeadRanges(text, skipPos = true) {
  let start = 0;
  if (skipPos) {
    const m = text.match(MEANING_POS_RE);
    if (m) start = m[0].length;
  }
  const ranges = [];
  let depth = 0;
  let segStart = start, firstComma = -1;
  const flush = (end) => {
    const cut = firstComma >= 0 ? firstComma : end;
    let a = segStart, b = cut;
    while (a < b && /\s/.test(text[a])) a++;
    while (b > a && /\s/.test(text[b - 1])) b--;
    if (b > a) ranges.push([a, b]);
  };
  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (ch === "(" || ch === "（") { depth++; continue; }
    if ((ch === ")" || ch === "）") && depth > 0) { depth--; continue; }
    if (depth > 0) continue;
    if (ch === "," && firstComma < 0) firstComma = i;
    else if (ch === ";") {
      flush(i);
      segStart = i + 1;
      firstComma = -1;
    }
  }
  flush(text.length);
  return ranges;
}

function parseMeaningNodes(text, state = { plain: "" }) {
  const nodes = [];
  let offset = 0;
  for (const match of text.matchAll(/(\*\*|==)(.+?)\1/g)) {
    if (match.index > offset) {
      const part = text.slice(offset, match.index);
      const start = state.plain.length;
      state.plain += part;
      nodes.push({ type: "text", text: part, start, end: state.plain.length });
    }
    nodes.push({
      type: match[1] === "**" ? "strong" : "mark",
      children: parseMeaningNodes(match[2], state),
    });
    offset = match.index + match[0].length;
  }
  if (offset < text.length) {
    const part = text.slice(offset);
    const start = state.plain.length;
    state.plain += part;
    nodes.push({ type: "text", text: part, start, end: state.plain.length });
  }
  return nodes;
}

function renderMeaningNodes(parent, nodes, ranges, preserveHighlights) {
  for (const node of nodes) {
    if (node.type === "text") {
      let pos = 0;
      for (const [a, b] of ranges) {
        const s = Math.max(a, node.start), e = Math.min(b, node.end);
        if (e <= s) continue;
        const ls = s - node.start, le = e - node.start;
        if (ls > pos) parent.appendText(node.text.slice(pos, ls));
        parent.createEl("span", { cls: "hd-sense-lead", text: node.text.slice(ls, le) });
        pos = le;
      }
      if (pos < node.text.length) parent.appendText(node.text.slice(pos));
      continue;
    }
    const target = node.type === "strong" ? parent.createEl("strong")
      : preserveHighlights === "context" ? parent.createEl("mark", { cls: "hd-context-sense" })
      : preserveHighlights ? parent.createEl("mark", { cls: "hd-tested-sense" }) : parent;
    renderMeaningNodes(target, node.children, ranges, preserveHighlights);
  }
}

function appendMeaningInline(parent, text, preserveHighlights = true, highlightLeads = true) {
  const state = { plain: "" };
  const nodes = parseMeaningNodes(text, state);
  const ranges = highlightLeads ? senseLeadRanges(state.plain, true) : [];
  renderMeaningNodes(parent, nodes, ranges, preserveHighlights);
}

// 卡片渲染层: 释义里 **...** 标的本篇最佳释义所在词性行提到最前, 它所在的整个义项 (括号外 ; 之间的一段,
// 含后面的括号补充) 排到词性之后第一位, 保持加粗。只改显示, 不改源码; 旧写法 ==...== 同样处理并改为加粗。
// "n. 银行存款; **定金**(押金); 放置<br>v. 放下" -> "n. **定金**(押金); 银行存款; 放置<br>v. 放下"
const SENSE_MARK = /(\*\*|==)(.+?)\1/;
function splitSenses(body) {
  const out = [];
  let depth = 0, start = 0;
  for (let i = 0; i < body.length; i++) {
    const ch = body[i];
    if (ch === "(" || ch === "（") depth++;
    else if ((ch === ")" || ch === "）") && depth > 0) depth--;
    else if ((ch === ";" || ch === "；") && depth === 0) { out.push(body.slice(start, i)); start = i + 1; }
  }
  out.push(body.slice(start));
  return out.map(x => x.trim()).filter(Boolean);
}
function frontContextSense(meaning) {
  const lines = meaning.split(/<br\s*\/?>/i).map(l => l.trim()).filter(Boolean);
  const hit = lines.findIndex(l => SENSE_MARK.test(l));
  if (hit < 0) return meaning;
  const reorderLine = (line) => {
    if (!SENSE_MARK.test(line)) return line;
    const pos = line.match(/^([a-z]+\.\s+)/)?.[1] ?? "";
    const senses = splitSenses(line.slice(pos.length));
    const marked = [];
    const rest = [];
    for (const s of senses) {
      if (SENSE_MARK.test(s)) marked.push(s.replace(/==(.+?)==/g, "**$1**"));
      else rest.push(s);
    }
    return pos + [...marked, ...rest].join("; ");
  };
  const front = reorderLine(lines[hit]);
  const rest = lines.filter((_, i) => i !== hit).map(reorderLine);
  return [front, ...rest].join("<br>");
}

function normContextPos(pos) {
  const p = (pos || "").toLowerCase().trim();
  return p === "vt." || p === "vi." || p === "vb." ? "v." : p;
}

function verbTagToZhPos(enBody) {
  const m = (enBody || "").match(/^\[([^\]]+)\]/);
  if (!m) return "v.";
  const t = m[1].replace(/\s+/g, "");
  if (t === "I,T" || t === "T,I") return "vb.";
  if (t === "I") return "vi.";
  if (t === "T" || t.startsWith("T+")) return "vt.";
  return "v.";
}

// 与 frontContextSense 同步重排「英意」与「例句」: 按中文释义里的 **...** / ==...== 位置,
// 将命中的词性组提到最前, 并将组内命中的义项及其对应例句排到该词性第一位, 同时返回每行是否命中(用于加粗)。
function frontContextEnglish(meaning, enText, examplesText = "") {
  if (!meaning || !enText || !SENSE_MARK.test(meaning)) return { en: enText, examples: examplesText, marked: [] };
  const zhGroups = meaning.split(/<br\s*\/?>/i).map(l => l.trim()).filter(Boolean).map(line => {
    const pos = line.match(/^([a-z]+\.)\s+/i)?.[1] ?? "";
    const body = pos ? line.slice(pos.length).trim() : line;
    const flags = splitSenses(body).map(s => SENSE_MARK.test(s));
    return { rawPos: pos.toLowerCase().trim(), pos: normContextPos(pos), flags, hasMark: flags.some(Boolean) };
  });
  const hitZh = zhGroups.findIndex(g => g.hasMark);
  if (hitZh < 0) return { en: enText, examples: examplesText, marked: [] };

  const enLines = enText.split(/<br\s*\/?>/i).map(r => r.replace(/&emsp;|&nbsp;/g, " ").trim()).filter(Boolean);
  const hasEx = Boolean(examplesText && examplesText.trim());
  const exLines = hasEx ? examplesText.split(/<br\s*\/?>/i).map(r => r.replace(/&emsp;|&nbsp;/g, " ").trim()) : [];
  const exPosLead = /^(?:n|v|vb|vt|vi|adj|adv|prep|conj|pron|int|det|num|abbr|comb|contr|inf|symbol|exclam|prefix|suffix|phr)\.\s+/i;
  const enGroups = [];
  enLines.forEach((line, idx) => {
    const pm = line.match(EN_POS);
    const exRaw = hasEx ? (exLines[idx] || "").replace(exPosLead, "").trim() : "";
    const item = { enBody: pm ? (pm[2] || "").trim() : line, exBody: exRaw, marked: false };
    if (pm || !enGroups.length) {
      enGroups.push({ pos: pm ? pm[1] : "", normPos: normContextPos(pm ? pm[1] : ""), items: [item] });
    } else {
      enGroups[enGroups.length - 1].items.push(item);
    }
  });
  if (!enGroups.length) return { en: enText, examples: examplesText, marked: [] };

  const pairPosMatch = zhGroups.length === enGroups.length
    && zhGroups.every((zg, i) => !zg.pos || !enGroups[i].normPos || zg.pos === enGroups[i].normPos);
  let hitEn = pairPosMatch ? hitZh : enGroups.findIndex(g => g.normPos && g.normPos === zhGroups[hitZh].pos);
  if (hitEn < 0 && hitZh < enGroups.length) hitEn = hitZh;

  const markGroupItems = (group, idx) => {
    if (group.normPos === "v.") {
      const zhVerbGroups = zhGroups.filter(z => z.pos === "v.");
      const hasVerbTags = group.items.some(it => /^\[(?:I|T|L)\b/.test(it.enBody));
      if (hasVerbTags && zhVerbGroups.length && zhVerbGroups.some(z => z.rawPos !== "v.")) {
        const subMap = {};
        for (const zg of zhVerbGroups) {
          const key = zg.rawPos || "v.";
          subMap[key] = (subMap[key] || []).concat(zg.flags);
        }
        const subIdx = {};
        return group.items.map(it => {
          const subPos = verbTagToZhPos(it.enBody);
          const k = subIdx[subPos] || 0;
          subIdx[subPos] = k + 1;
          return { ...it, marked: Boolean(subMap[subPos]?.[k]) };
        });
      }
      if (zhVerbGroups.length) {
        const merged = zhVerbGroups.flatMap(z => z.flags);
        return group.items.map((it, k) => ({ ...it, marked: Boolean(merged[k]) }));
      }
    }
    const zg = pairPosMatch ? zhGroups[idx] : (idx === hitEn ? zhGroups[hitZh] : zhGroups.find(z => z.pos && z.pos === group.normPos));
    return group.items.map((it, k) => ({ ...it, marked: Boolean(zg?.flags?.[k]) }));
  };

  const reorderedGroups = enGroups.map((g, idx) => {
    const tagged = markGroupItems(g, idx);
    const markedItems = tagged.filter(it => it.marked);
    const restItems = tagged.filter(it => !it.marked);
    return { ...g, items: markedItems.length ? [...markedItems, ...restItems] : tagged };
  });
  const ordered = hitEn >= 0
    ? [reorderedGroups[hitEn], ...reorderedGroups.filter((_, idx) => idx !== hitEn)]
    : reorderedGroups;

  const outEn = [];
  const outEx = [];
  const outMarked = [];
  for (const g of ordered) {
    g.items.forEach((item, idx) => {
      const prefix = idx === 0 && g.pos ? `${g.pos} ` : "";
      outEn.push(prefix + item.enBody);
      if (hasEx) outEx.push(prefix + (item.exBody || "-"));
      outMarked.push(Boolean(item.marked));
    });
  }
  return { en: outEn.join("<br>"), examples: hasEx ? outEx.join("<br>") : "", marked: outMarked };
}

function surfaceForm(text) {
  return String(text).replace(/\*\*/g, "").replace(/\s+/g, " ").trim();
}

// Preserve offsets while masking code, comments and tables. Annotation
// comments are read from the original source, never from their rendered DOM.
function maskSource(content) {
  const blank = s => s.replace(/[^\n]/g, " ");
  let fence = null;
  const masked = content.split("\n").map(line => {
    const marker = line.match(/^ {0,3}(`{3,}|~{3,})(.*)$/);
    if (fence) {
      if (marker && marker[1][0] === fence.char && marker[1].length >= fence.length && !marker[2].trim()) fence = null;
      return blank(line);
    }
    if (marker) { fence = { char: marker[1][0], length: marker[1].length }; return blank(line); }
    return line;
  }).join("\n").replace(/<!--[\s\S]*?(?:-->|$)/g, blank)
    .replace(/(`+)[\s\S]*?\1(?!`)/g, blank)
    .replace(/\\[\\`*{}\[\]()#+.!_>~=|-]/g, blank)
    .replace(/^[ \t]*\|[^\n]*$/gm, blank);
  return masked;
}

function sourceHighlights(content) {
  const masked = maskSource(content);
  const out = [];
  for (const m of masked.matchAll(/==([^=\n]+)==/g)) {
    const end = m.index + m[0].length;
    // 题目里的同义改写: ==题目短语==<!--para: 原文表达 / 原文表达-->, 悬停显示原文表达。
    const para = content.slice(end).match(/^[ \t]*<!--\s*para[:：]\s*([^\n]*?)\s*-->/);
    if (para) {
      out.push({ from: m.index, to: end, text: normalize(content.slice(m.index + 2, end - 2)), annotation: null, para: para[1].trim(),
        annotationRange: { from: end + para[0].indexOf("<!--"), to: end + para[0].length } });
      continue;
    }
    // 写作范例里的句法卡槽: ==句中片段==<!--slot: 卡槽名 | 句法成分-->, 悬停展示成分标签与本篇同名卡槽表的全部替换短语。
    const slotMatch = content.slice(end).match(/^[ \t]*<!--\s*slot[:：]\s*([^\n]*?)\s*-->/);
    if (slotMatch) {
      const parts = slotMatch[1].trim().split(/\s*[|｜]\s*/).map(s => s.trim()).filter(Boolean);
      if (parts.length && !/[<>]/.test(slotMatch[1])) {
        out.push({
          from: m.index,
          to: end,
          text: normalize(content.slice(m.index + 2, end - 2)),
          annotation: null,
          slot: { name: parts[0], role: parts[1] || "" },
          annotationRange: { from: end + slotMatch[0].indexOf("<!--"), to: end + slotMatch[0].length },
        });
        continue;
      }
    }
    const note = content.slice(end).match(/^(?:\*\*)?[ \t]*<!--\s*search[:：]\s*([^\n]*?)\s*-->/);
    let annotation = null;
    if (note) {
      const value = note[1].trim();
      const pair = value.includes("|") ? value.split("|") : value.match(/^(\S+)\s+(.+)$/)?.slice(1);
      if ((pair?.length >= 2 && pair?.length <= 4) && pair.every(s => s.trim()) && !/[<>]/.test(value)) {
        const surface = pair.length >= 3 ? surfaceForm(pair[2]) : null;
        annotation = { word: normalize(pair[0]), gloss: pair[1].trim(), surface,
          ...(pair.length === 4 ? { reference: normalize(pair[3]) } : {}),
          changed: surface !== null && surface !== surfaceForm(content.slice(m.index + 2, end - 2)) };
      }
    }
    const annotationRange = note ? { from: end + note[0].indexOf("<!--"), to: end + note[0].length } : null;
    out.push({ from: m.index, to: end, text: normalize(content.slice(m.index + 2, end - 2)), annotation, annotationRange });
  }
  let question = false;
  const headings = [...masked.matchAll(/^#\s+(.+?)\s*#*\s*$/gm)];
  let heading = 0;
  for (const range of out) {
    while (heading < headings.length && headings[heading].index < range.from) {
      question = headings[heading++][1].trim() === "题目";
    }
    if (question || range.para) range.question = true;
  }
  return out;
}

function bindReadingSenses(root, source, path = "", hasEntry = null, question = false, hasSlotTable = null) {
  const marks = (root.matches("mark") ? [root] : [...root.querySelectorAll("mark")])
    .filter(el => !el.closest("table, pre, code, .internal-embed"));
  for (const el of marks) {
    delete el.dataset.hdSenseWord; delete el.dataset.hdSenseGloss; delete el.dataset.hdSenseSurface; delete el.dataset.hdSenseReference;
    el.dataset.hdSensePath = path;
  }
  const ranges = sourceHighlights(source);
  const matchedLength = marks.length === ranges.length && marks.every((el, i) => normalize(el.textContent) === ranges[i].text);
  marks.forEach((el, i) => {
    el.classList.toggle("hd-question-highlight", question || Boolean(matchedLength && ranges[i].question));
    delete el.dataset.hdPara;
    delete el.dataset.hdSlotName;
    delete el.dataset.hdSlotRole;
    if (matchedLength && ranges[i].para) {
      el.dataset.hdPara = ranges[i].para;
      el.classList.toggle("hd-para-word", true);
      el.classList.toggle("hd-slot-word", false);
      el.classList.toggle("hd-slot-has-table", false);
      el.classList.toggle("hd-slot-no-table", false);
      el.classList.toggle("hd-reading-word", false);
      el.classList.toggle("hd-plain-highlight", false);
      return;
    }
    if (matchedLength && ranges[i].slot) {
      const hasTable = hasSlotTable ? Boolean(hasSlotTable(ranges[i].slot.name)) : false;
      el.dataset.hdSlotName = ranges[i].slot.name;
      if (ranges[i].slot.role) el.dataset.hdSlotRole = ranges[i].slot.role;
      el.classList.toggle("hd-slot-word", true);
      el.classList.toggle("hd-slot-has-table", hasTable);
      el.classList.toggle("hd-slot-no-table", !hasTable);
      el.classList.toggle("hd-para-word", false);
      el.classList.toggle("hd-reading-word", false);
      el.classList.toggle("hd-plain-highlight", false);
      return;
    }
    el.classList.toggle("hd-para-word", false);
    el.classList.toggle("hd-slot-word", false);
    el.classList.toggle("hd-slot-has-table", false);
    el.classList.toggle("hd-slot-no-table", false);
    const note = matchedLength ? ranges[i].annotation : null;
    if (note) {
      el.dataset.hdSenseWord = note.word; el.dataset.hdSenseGloss = note.gloss;
      if (note.surface !== null) el.dataset.hdSenseSurface = note.surface;
      if (note.reference) el.dataset.hdSenseReference = note.reference;
    }
    const isEnglish = /[a-z]/i.test(el.textContent) && !/[\u3400-\u9fff]/.test(el.textContent);
    const text = matchedLength ? ranges[i].text : normalize(el.textContent);
    const matched = isEnglish && (!hasEntry || hasEntry(text, note));
    el.classList.toggle("hd-reading-word", Boolean(matched));
    // 纯高亮: 既无注释, 本篇也查不到词条。
    el.classList.toggle("hd-plain-highlight", Boolean(matchedLength && !note && !ranges[i].para && !ranges[i].slot && !matched));
  });
}

// 听力笔记: 只给带 para 注释的高亮绑定同义改写悬停, 其余高亮交给听力自己的逻辑。
function bindParaphrase(root, source, question = false) {
  const marks = (root.matches("mark") ? [root] : [...root.querySelectorAll("mark")])
    .filter(el => !el.closest("table, pre, code, .internal-embed"));
  const ranges = sourceHighlights(source);
  const matchedLength = marks.length === ranges.length && marks.every((el, i) => normalize(el.textContent) === ranges[i].text);
  marks.forEach((el, i) => {
    el.classList.toggle("hd-question-highlight", question || Boolean(matchedLength && ranges[i].question));
    delete el.dataset.hdPara;
    const para = matchedLength ? ranges[i].para : null;
    el.classList.toggle("hd-para-word", Boolean(para));
    if (para) el.dataset.hdPara = para;
  });
}

function questionBlanks(content, includeTables = false) {
  const out = [];
  let question = false, fence = null, offset = 0;
  for (const line of content.split("\n")) {
    const marker = line.match(/^ {0,3}(`{3,}|~{3,})(.*)$/);
    if (fence) {
      if (marker && marker[1][0] === fence.char && marker[1].length >= fence.length && !marker[2].trim()) fence = null;
    } else if (marker) {
      fence = { char: marker[1][0], length: marker[1].length };
    } else {
      const heading = line.match(/^#\s+(.+?)\s*#*\s*$/);
      if (heading) question = heading[1].trim() === "题目";
      if (question && (includeTables || !/^\s*\|/.test(line))) {
        for (const match of line.replace(/<!--.*?-->|(`+).*?\1/g, text => " ".repeat(text.length)).matchAll(/(?:\\_){8}|(?<![\\_])_{8}(?!_)/g)) {
          const end = match.index + match[0].length;
          const before = line.slice(0, match.index).match(/<!--\s*q:\s*(\d+(?:[–-]\d+)?)\s*-->$/);
          const after = line.slice(end).match(/^<!--\s*q:\s*(\d+(?:[–-]\d+)?)\s*-->/);
          const label = after || before;
          const labelFrom = after ? offset + end : offset + match.index - (before?.[0].length || 0);
          out.push({ from: offset + match.index, to: offset + end,
            ...(label ? { number: label[1], labelFrom, labelTo: labelFrom + label[0].length } : {}) });
        }
      }
    }
    offset += line.length + 1;
  }
  return out;
}

const readingDocRanges = new WeakMap();

function highlightsForDoc(doc) {
  if (!readingDocRanges.has(doc)) readingDocRanges.set(doc, sourceHighlights(doc.toString()));
  return readingDocRanges.get(doc);
}


// `#adj1` selects one main sense; `#n2.3` selects its third Chinese gloss.
// `#1` counts main senses across POS-less lines.
// It indexes the card's own Chinese block, so rewording a sense never breaks it.
const POS_RE = "n|v|vb|vt|vi|adj|adv|prep|conj|pron|int|det|num";
function parseSenseId(value) {
  const m = String(value || "").trim().match(new RegExp(`^(?:zh)?#(${POS_RE})?(\\d+)(?:\\.(\\d+))?$`));
  return m ? { pos: m[1] || "", main: +m[2], sub: m[3] ? +m[3] : 0 } : null;
}

// Semicolons delimit main senses. Top-level commas delimit selectable Chinese
// glosses; commas inside a parenthetical usage label do not change numbering.
function senseItems(text) {
  const start = text.match(new RegExp(`^(?:${POS_RE})\\.\\s*`))?.[0].length || 0;
  const items = [];
  let from = start;
  const close = (end) => {
    let a = from, b = end;
    while (a < b && /\s/.test(text[a])) a++;
    while (b > a && /\s/.test(text[b - 1])) b--;
    if (b > a) {
      const subs = [];
      let depth = 0, part = a;
      const finish = end => {
        let x = part, y = end;
        while (x < y && /\s/.test(text[x])) x++;
        while (y > x && /\s/.test(text[y - 1])) y--;
        if (y > x) subs.push({ from: x, to: y });
        part = end + 1;
      };
      for (let i = a; i < b; i++) {
        if (/[（(]/.test(text[i])) depth++;
        else if (/[）)]/.test(text[i])) depth = Math.max(0, depth - 1);
        else if (!depth && /[,，]/.test(text[i])) finish(i);
      }
      finish(b);
      items.push({ from: a, to: b, subs });
    }
    from = end + 1;
  };
  for (let i = start; i < text.length; i++) if (/[;；]/.test(text[i])) close(i);
  close(text.length);
  return items;
}

function senseIdMatches(lines, id) {
  let count = 0;
  for (const [lineIndex, text] of lines.entries()) {
    const pos = text.match(new RegExp(`^(${POS_RE})\\.`))?.[1] || "";
    const posMatch = !id.pos || pos === id.pos || (id.pos === "v" && (pos === "vi" || pos === "vt" || pos === "vb"));
    if (!posMatch) continue;
    const items = senseItems(text);
    const item = items[id.main - 1 - (id.pos ? 0 : count)];
    if (item) {
      // Ambiguous legacy main IDs never highlight several translations.
      const gloss = id.sub ? item.subs[id.sub - 1] : item.subs.length === 1 ? item.subs[0] : null;
      return gloss ? [{ lineIndex, from: gloss.from, to: gloss.to }] : [];
    }
    if (id.pos) return [];
    count += items.length;
  }
  return [];
}

function readingSenseMatches(lines, gloss) {
  if (!gloss) return [];
  const id = parseSenseId(gloss);
  if (id) return senseIdMatches(lines, id);
  // Optional POS disambiguates repeated definitions: "v. 发布".
  const tagged = gloss.match(/^(n\.|v\.|vb\.|vt\.|vi\.|adj\.|adv\.|prep\.|conj\.|pron\.|int\.|det\.|num\.)\s+(.+)$/);
  const target = tagged ? tagged[2] : gloss;
  if (!target) return [];
  const hits = [], loose = [];
  let pos = "";
  for (const [lineIndex, text] of lines.entries()) {
    const prefix = text.match(/^(n\.|v\.|vb\.|vt\.|vi\.|adj\.|adv\.|prep\.|conj\.|pron\.|int\.|det\.|num\.)\s*/);
    if (prefix) pos = prefix[1];
    if (tagged && tagged[1] !== pos && !(tagged[1] === "v." && normContextPos(pos) === "v.")) continue;
    let at = 0;
    while ((at = text.indexOf(target, at)) >= 0) {
      const start = prefix ? prefix[0].length : 0, end = at + target.length;
      // Full-width parentheses are part of a Chinese usage label, e.g.
      // 消费者（生物） or （植物的）腺, not a second occurrence of the generic sense.
      const before = c => !c || /[\s;；,，(]/.test(c);
      const after = c => !c || /[\s;；,，()]/.test(c);
      if ((at === start || before(text[at - 1])) && after(text[end])) hits.push({ lineIndex, from: at, to: end });
      else if (after(text[end]) && /[㐀-鿿]/.test(text[at - 1] || "")) {
        // A gloss that ends a longer item still names that sense: 长条 in 狭长条.
        let from = at;
        while (from > start && !before(text[from - 1])) from--;
        loose.push({ lineIndex, from, to: end });
      }
      at = end;
    }
  }
  return hits.length ? hits : loose;
}

// When no listed sense matches the gloss, pick the sense sharing the most
// characters with it (Dice score over character sets); the first one wins ties.
function nearestSense(lines, gloss) {
  if (parseSenseId(gloss)) return null;
  const target = new Set(String(gloss || "").replace(/^(?:n|v|vb|vt|vi|adj|adv|prep|conj|pron|int|det|num)\.\s*/, "").replace(/[的地]/g, ""));
  if (!target.size) return null;
  let best = null, bestScore = 0;
  for (const [lineIndex, text] of lines.entries()) {
    const start = text.match(/^(?:n|v|vb|vt|vi|adj|adv|prep|conj|pron|int|det|num)\.\s*/)?.[0].length || 0;
    for (const m of text.slice(start).matchAll(/[^;；,，()（）\s]+/g)) {
      const chars = new Set(m[0].replace(/[的地]/g, ""));
      const shared = [...chars].filter(c => target.has(c)).length;
      const score = chars.size ? 2 * shared / (chars.size + target.size) : 0;
      if (score > bestScore) {
        bestScore = score;
        best = { lineIndex, from: start + m.index, to: start + m.index + m[0].length };
      }
    }
  }
  return best;
}

function highlightReadingSense(root, gloss) {
  const lines = Array.from(root.children);
  const texts = lines.map(line => line.textContent);
  const hits = readingSenseMatches(texts, gloss);
  if (hits.length > 1) return false;
  const hit = hits[0];
  if (!hit) return false;
  const { lineIndex, from, to } = hit;
  const selected = senseItems(texts[lineIndex].slice(from, to));
  if (selected.length !== 1 || selected[0].subs.length !== 1) return false;
  const line = lines[lineIndex];
  const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT), parts = [];
  let node, offset = 0;
  while ((node = walker.nextNode())) {
    if (offset < to && from < offset + node.length) parts.push({ node, from: Math.max(0, from - offset), to: Math.min(node.length, to - offset) });
    offset += node.length;
  }
  for (const part of parts) {
    const range = document.createRange();
    range.setStart(part.node, part.from); range.setEnd(part.node, part.to);
    const mark = document.createElement("mark");
    mark.className = "hd-context-sense";
    range.surroundContents(mark);
  }
  return true;
}

// 英文释义编号: `en#1` / `en#v1` / `en#v1.2`。en 表示英文块(中文块写 zh#, 裸 # 兼容为 zh); 词性可省; 数字是该词性下第几个
// 主项(英文块里不带 • 的行, 词性行本身即第 1 主项); `.k` 是该主项下第 k 个 • 子项。
function parseEnglishSenseId(value) {
  const m = String(value || "").trim().match(new RegExp(`^en#(${POS_RE})?(\\d+)(?:\\.(\\d+))?$`));
  return m ? { pos: m[1] || "", main: +m[2], sub: m[3] ? +m[3] : 0 } : null;
}

// groups: [{ pos: "v.", rows: ["main", "sub", "sub", "main", ...] }], 与英文块渲染顺序一致。
// 返回 { group, row }(下标), 编号越界或无法唯一定位时返回 null。
function englishSenseTarget(groups, id) {
  if (!id) return null;
  let count = 0;
  for (const [group, g] of groups.entries()) {
    if (id.pos && g.pos !== id.pos + ".") continue;
    for (let row = 0; row < g.rows.length; row++) {
      if (g.rows[row] !== "main") continue;
      if (++count !== id.main) continue;
      if (!id.sub) return { group, row };
      let seen = 0;
      for (let k = row + 1; k < g.rows.length && g.rows[k] === "sub"; k++) {
        if (++seen === id.sub) return { group, row: k };
      }
      return null;
    }
  }
  return null;
}

function unwrapCardMarks(root) {
  root.querySelectorAll("mark, .cm-highlight").forEach(mark => mark.replaceWith(...mark.childNodes));
}

module.exports = { questionBlanks, bindParaphrase, parseSenseId, parseEnglishSenseId, englishSenseTarget, appendInline, EN_POS, readingNotePath, senseContext, chunkMatchesContext, senseLeadRanges, appendMeaningInline, frontContextSense, frontContextEnglish, surfaceForm, sourceHighlights, bindReadingSenses, readingDocRanges, highlightsForDoc, readingSenseMatches, nearestSense, highlightReadingSense, unwrapCardMarks };

},
"hd/tables": function (module, exports, require) {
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

},
"hd/columns": function (module, exports, require) {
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

},
"hd/features/promote": function (module, exports, require) {
const { PROMOTE_CELL_SELECTOR } = require("../dom");

// 词头格右侧动作区(耳机所在)的悬浮状态。
class PromoteMethods {
  setupPromoteButton() {
    this.lastMouse = null;
    this.registerDomEvent(document, "mousemove", (e) => {
      this.lastMouse = { x: e.clientX, y: e.clientY };
    }, true);
    // 耳机只在鼠标移到词头格右侧区域时才显示; 鼠标在词头文字一侧时不显示。
    const sync = (e) => {
      const t = e.target instanceof Element ? e.target : null;
      if (!t) return;
      this.syncActionZone(t.closest(PROMOTE_CELL_SELECTOR), e.clientX);
    };
    this.registerDomEvent(document, "mouseover", sync);
    this.registerDomEvent(document, "mousemove", sync);
  }

  // 词头格右侧按钮区域 = 格子的右内边距(耳机的地盘)。
  pointerInActionZone(td, x) {
    const rect = td.getBoundingClientRect();
    const pad = parseFloat(getComputedStyle(td).paddingRight) || 44;
    return x >= rect.right - pad;
  }

  syncActionZone(td, x) {
    if (this.zoneCell && this.zoneCell !== td) this.zoneCell.classList.remove("hd-actions-zone");
    this.zoneCell = td || null;
    if (!td) return this.hidePromote();
    const inZone = this.pointerInActionZone(td, x);
    td.classList.toggle("hd-actions-zone", inZone);
    if (inZone) this.setHoverCell(td);
    else this.hidePromote();
  }

  // 鼠标不动而内容在动(滚动、表格重绘)时浏览器不会补发 mouseover, 按鼠标最后的位置重新找它下面的单词格。
  refreshPromoteSoon() {
    if (this.unloading) return;
    cancelAnimationFrame(this.promoteRefreshFrame);
    this.promoteRefreshFrame = requestAnimationFrame(() => {
      const m = this.lastMouse;
      const stack = m ? document.elementsFromPoint(m.x, m.y) : [];
      const td = stack.map((el) => el.closest(PROMOTE_CELL_SELECTOR)).find(Boolean);
      this.syncActionZone(td || null, m ? m.x : 0);
    });
  }

  hidePromote() {
    this.setHoverCell(null);
    if (this.zoneCell) this.zoneCell.classList.remove("hd-actions-zone");
  }

  // 当前悬浮的单词格: 单词表的耳机只在这一格显示。
  setHoverCell(td) {
    if (this.hoverCell === td) return;
    if (this.hoverCell) this.hoverCell.classList.remove("hd-hover");
    this.hoverCell = td;
    if (td) td.classList.add("hd-hover");
  }
}

module.exports = { PromoteMethods };

},
"hd/features/tableSession": function (module, exports, require) {
const { markTable } = require("../tables");

class TableSessionMethods {
  // Finalize presentation as part of rendering, before native code measures
  // a cell, locks its dimensions, focuses its editor or scrolls to it.
  patchTableRender(table) {
    if (this.tableRenderProto) return;
    let widget = null;
    for (let n = table; n && !widget; n = n.parentElement) {
      const w = n.cmTile && n.cmTile.widget;
      if (w && typeof w.getClosestCell === "function") widget = w;
    }
    if (!widget) return;
    const proto = Object.getPrototypeOf(widget);
    if (typeof proto.render !== "function") return;
    const plugin = this;
    const originalRender = proto.render;
    const originalGetClosestCell = proto.getClosestCell;
    proto.render = function (...args) {
      const result = originalRender.apply(this, args);
      if (this.tableEl) plugin.markTableNow(this.tableEl);
      return result;
    };
    // 按评分重排 DOM 行后, this.rows 的垂直坐标不再单调递增;
    // 原生 getClosestCell 在距离增大时会提前 break, 导致实时预览点选错行。
    // 未重排的表格零开销直通原实现。
    proto.getClosestCell = function (x, y) {
      if (!this.tableEl?._hdScoreSorted) return originalGetClosestCell.apply(this, arguments);
      const doc = this.tableEl.ownerDocument;
      const hit = doc?.elementFromPoint ? doc.elementFromPoint(x, y) : null;
      const td = hit?.closest ? hit.closest("td, th") : null;
      if (td && this.tableEl.contains(td)) {
        const tr = td.parentElement;
        for (const row of this.rows) {
          if (row[0]?.el?.parentElement === tr) {
            for (const cell of row) if (cell.el === td) return cell;
          }
        }
      }
      let bestRow = this.rows[0];
      let bestDist = Infinity;
      for (const row of this.rows) {
        const first = row[0]?.el;
        if (!first) continue;
        const rect = first.getBoundingClientRect();
        if (rect.top <= y && y <= rect.bottom) { bestRow = row; break; }
        const dist = Math.min(Math.abs(rect.bottom - y), Math.abs(rect.top - y));
        if (dist < bestDist) { bestRow = row; bestDist = dist; }
      }
      if (!bestRow) return originalGetClosestCell.apply(this, arguments);
      let bestCell = bestRow[0];
      let bestX = Infinity;
      for (const cell of bestRow) {
        if (!cell.el) continue;
        const rect = cell.el.getBoundingClientRect();
        if (rect.left <= x && x <= rect.right) return cell;
        const dist = Math.min(Math.abs(rect.left - x), Math.abs(rect.right - x));
        if (dist < bestX) { bestCell = cell; bestX = dist; }
      }
      return bestCell;
    };
    this.tableRenderProto = { proto, original: originalRender, originalGetClosestCell };
  }

  markTableNow(table) {
    const leaf = this.app.workspace.getLeavesOfType("markdown").find((l) => l.view.containerEl.contains(table));
    const path = (leaf && leaf.view.file && leaf.view.file.path)
      || (!table.isConnected && this.app.workspace.getActiveFile()?.path)
      || "";
    const settings = this.tableSound?.settings || {};
    markTable(table, path, settings);
    table._hdMarkSig = `${path}\0${settings.vocabColumn1 || ""}\0${settings.vocabColumn2 || ""}\0${settings.vocabColumn3 || ""}\0${settings.sortTablesByScore ? "1" : "0"}\0${table.rows?.length || 0}\0${table.rows?.[0]?.cells?.length || 0}`;
  }
}

module.exports = { TableSessionMethods };

},
"hd/features/library": function (module, exports, require) {
const { TFile } = require("obsidian");
const { libraryKind, libraryPriority, parseTables, parseSlotTables } = require("../library");
const { articleNotePath, isInScope, isPluginExcludedNote } = require("../../shared/notes");

const REINDEX_DEBOUNCE_MS = 250;
const LOAD_BATCH_SIZE = 16;

function fastHash(str) {
  let h1 = 0xdeadbeef ^ str.length;
  let h2 = 0x41c6ce57 ^ str.length;
  for (let i = 0; i < str.length; i++) {
    const ch = str.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return `${str.length}:${(h1 >>> 0).toString(36)}:${(h2 >>> 0).toString(36)}`;
}

function entriesHash(entries) {
  if (!entries.length) return "0";
  const parts = new Array(entries.length);
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i];
    parts[i] = [
      e.word, e.chunk, e.decomp, e.ph || "", e.syn || "", e.examples || "",
      e.sourcePath || "", e.chunkText || "", e.isMeaning ? "1" : "0", e.isPhrase ? "1" : "0",
      [...e.keys].join(","),
    ].join("\u0001");
  }
  return fastHash(parts.join("\u0002"));
}

function buildLookupIndex(entries) {
  const list = [];
  const byWord = new Map();
  const byKey = new Map();
  for (const e of entries) {
    if (!e.decomp) continue;
    list.push(e);
    let w = byWord.get(e.word);
    if (!w) { w = []; byWord.set(e.word, w); }
    w.push(e);
    for (const k of e.keys) {
      let bucket = byKey.get(k);
      if (!bucket) { bucket = []; byKey.set(k, bucket); }
      bucket.push(e);
    }
  }
  return { list, byWord, byKey };
}

class LibraryMethods {
  scheduleReindex(file) {
    if (!(file instanceof TFile) || file.extension !== "md") return;
    if (!isInScope(file) || isPluginExcludedNote(file)) {
      this.fileEntries.delete(file.path);
      this.slotTables?.delete(file.path);
      this.sourceContents.delete(file.path);
      this.entrySignatures?.delete(file.path);
      return;
    }
    if (!this.reindexTimers) this.reindexTimers = new Map();
    const prev = this.reindexTimers.get(file.path);
    if (prev) clearTimeout(prev);
    const timer = setTimeout(() => {
      this.reindexTimers.delete(file.path);
      if (!this.unloading) this.reindex(file);
    }, REINDEX_DEBOUNCE_MS);
    this.reindexTimers.set(file.path, timer);
  }

  async reindex(file) {
    if (!(file instanceof TFile) || file.extension !== "md") return;
    if (!isInScope(file) || isPluginExcludedNote(file)) {
      this.fileEntries.delete(file.path);
      this.slotTables?.delete(file.path);
      this.sourceContents.delete(file.path);
      this.entrySignatures?.delete(file.path);
      return;
    }
    const content = await this.app.vault.cachedRead(file);
    if (this.unloading) return;
    if (!this.entrySignatures) this.entrySignatures = new Map();
    const contentHash = fastHash(content);
    const firstIndex = !this.sourceContents.has(file.path);
    if (!firstIndex && this.sourceContents.get(file.path) === contentHash) return;
    this.sourceContents.set(file.path, contentHash);
    if (!this.slotTables) this.slotTables = new Map();
    const slots = parseSlotTables(content);
    if (slots.size) this.slotTables.set(file.path, slots);
    else this.slotTables.delete(file.path);
    const entries = parseTables(content, file.path);
    const nextSig = entriesHash(entries);
    const entriesChanged = !firstIndex && this.entrySignatures.get(file.path) !== nextSig;
    this.entrySignatures.set(file.path, nextSig);
    if (entries.length) this.fileEntries.set(file.path, entries);
    else this.fileEntries.delete(file.path);
    // 仅评分等不改变词条内容的修改: 不递增版本号、不强制重绘所有打开的笔记视图。
    if (libraryKind(file.path) && (firstIndex || entriesChanged)) {
      this.libraryRevision++;
      if (this.libraryReady) this.refreshLibraryViews();
    }
    if (articleNotePath(file.path) && (firstIndex || entriesChanged)) {
      this.libraryRevision++;
      for (const leaf of this.app.workspace.getLeavesOfType("markdown")) {
        if (leaf.view.file?.path === file.path) leaf.view.editor?.cm?.dispatch({});
      }
    }
    if (entriesChanged) {
      this.hide();
      for (const leaf of this.app.workspace.getLeavesOfType("markdown")) {
        if (leaf.view.file?.path === file.path && leaf.view.getMode?.() === "preview") leaf.view.previewMode?.rerender(true);
      }
    }
  }

  refreshLibraryViews() {
    if (this.unloading) return;
    this.hide();
    for (const leaf of this.app.workspace.getLeavesOfType("markdown")) {
      leaf.view.editor?.cm?.dispatch({});
      if (leaf.view.getMode?.() === "preview") leaf.view.previewMode?.rerender(true);
    }
  }

  async loadLibraries() {
    if (this.libraryReady) return;
    if (this.libraryLoad) return this.libraryLoad;
    const files = this.app.vault.getMarkdownFiles().filter(file => isInScope(file) && libraryKind(file.path))
      .sort((a, b) => a.path.localeCompare(b.path));
    this.libraryLoad = (async () => {
      for (let i = 0; i < files.length; i += LOAD_BATCH_SIZE) {
        if (this.unloading) return;
        await Promise.all(files.slice(i, i + LOAD_BATCH_SIZE).map(file => this.reindex(file)));
        if (i + LOAD_BATCH_SIZE < files.length) await new Promise((resolve) => setTimeout(resolve, 0));
      }
      if (!this.unloading) this.libraryReady = true;
    })().finally(() => { this.libraryLoad = null; });
    return this.libraryLoad;
  }

  entriesFor(path) {
    // 文章只查本篇自己的单词表与短语表; 直接读最新索引, 不缓存, 以免文章改动后仍用旧词条。
    if (articleNotePath(path)) return this.fileEntries.get(path) || [];
    if (!this.entriesCache) this.entriesCache = new Map();
    const revision = Number.isFinite(this.libraryRevision) ? this.libraryRevision : 0;
    const cacheKey = `${revision}:${path}`;
    if (this.entriesCache.has(cacheKey)) return this.entriesCache.get(cacheKey);
    const entries = [...(this.fileEntries.get(path) || [])];
    // Context phrases used to live beside words. Keep them ahead of generic
    // phrases when both libraries contain the same expression after migration.
    for (const [other, rows] of [...this.fileEntries].sort(([a], [b]) => libraryPriority(a) - libraryPriority(b) || a.localeCompare(b))) {
      if (other !== path && libraryKind(other)) entries.push(...rows);
    }
    if (this.entriesCache.size > 20) this.entriesCache.clear();
    this.entriesCache.set(cacheKey, entries);
    return entries;
  }

  lookupIndexFor(path) {
    if (articleNotePath(path)) return buildLookupIndex(this.fileEntries.get(path) || []);
    if (!this.entriesCache) this.entriesCache = new Map();
    const revision = Number.isFinite(this.libraryRevision) ? this.libraryRevision : 0;
    const cacheKey = `idx:${revision}:${path}`;
    let idx = this.entriesCache.get(cacheKey);
    if (!idx) {
      idx = buildLookupIndex(this.entriesFor(path));
      if (this.entriesCache.size > 24) this.entriesCache.clear();
      this.entriesCache.set(cacheKey, idx);
    }
    return idx;
  }

  // Index both complete library trees and the hovered note; vault events keep them current.
  async ensureIndex(file) {
    await this.loadLibraries();
    if (file && !this.sourceContents.has(file.path)) await this.reindex(file);
  }

  slotEntriesFor(path, slotName, liveContent = "") {
    if (!slotName) return [];
    if (liveContent) {
      const hash = fastHash(liveContent);
      if (!this.liveSlotCache || this.liveSlotCache.hash !== hash) {
        this.liveSlotCache = { hash, map: parseSlotTables(liveContent) };
      }
      const hit = this.liveSlotCache.map.get(slotName);
      if (hit) return hit;
    }
    return this.slotTables?.get(path)?.get(slotName) || [];
  }

  hasReadingEntry(text, annotation, path, library = false) {
    // 文章不再写 search 注释: 本篇表里查得到即为词条高亮。
    if (!annotation?.gloss?.trim()) return articleNotePath(path) ? Boolean(this.lookup(text, path, "", !library)) : false;
    if (!this.libraryReady && !this.fileEntries.size) return false;
    if (annotation) {
      if (this.lookupAnnotation(annotation, path)) return true;
      if (annotation.reference && this.lookup(annotation.reference, path, "", !library)) return true;
      if (annotation.word && this.lookup(annotation.word, path, "", !library)) return true;
    }
    return Boolean(this.lookup(text, path, "", !library));
  }
}

module.exports = { LibraryMethods, fastHash, entriesHash };

},
"hd/features/readingWords": function (module, exports, require) {
const { normalize } = require("../dom");
const { parseSlotTables } = require("../library");
const { highlightsForDoc, readingNotePath, surfaceForm, questionBlanks } = require("../reading");
const { articleNotePath, isInScope } = require("../../shared/notes");
const { sentenceAround } = require("./tooltip");

const NESTED_HIGHLIGHT_RE = /==([^=\n]+)==/g;

// Obsidian 实时预览会把行内 HTML <u>...</u> 当作整体 widget 渲染, 内部嵌套的 ==word== 不会被二次解析。
// 这里在 DOM 层把 <u> 内残留的 ==word== 转成 <mark>, 不改动笔记源码, 保留「单词 == / 短语 <u>」规范。
function hydrateNestedHighlightsInUnderlines(root, { docText = "", ranges = [], getPos = null, decorateRange = null } = {}) {
  if (!root || typeof root.querySelectorAll !== "function") return 0;
  let count = 0;
  for (const u of root.querySelectorAll("u")) {
    if (u.closest?.("table, .cm-table-widget, pre, code, .internal-embed")) continue;
    if (!u.textContent || !u.textContent.includes("==")) continue;
    let uFrom = -1;
    let uTo = -1;
    if (typeof getPos === "function") {
      try {
        const pos = getPos(u);
        if (typeof pos === "number" && pos >= 0) {
          uFrom = pos;
          const endIdx = docText ? docText.indexOf("</u>", pos) : -1;
          uTo = endIdx >= 0 ? endIdx : pos + u.textContent.length + 16;
        }
      } catch (_) {}
    }
    const localRanges = uFrom >= 0 && ranges.length
      ? ranges.filter(r => r.from >= uFrom && r.to <= uTo)
      : [];
    let rangeCursor = 0;
    const textNodes = [];
    const doc = u.ownerDocument || document;
    const walker = doc.createTreeWalker(u, 4);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      if (n.nodeValue && n.nodeValue.includes("==")) textNodes.push(n);
    }
    for (const node of textNodes) {
      const value = node.nodeValue || "";
      NESTED_HIGHLIGHT_RE.lastIndex = 0;
      let last = 0;
      let m;
      let frag = null;
      while ((m = NESTED_HIGHLIGHT_RE.exec(value)) !== null) {
        if (!frag) frag = doc.createDocumentFragment();
        if (m.index > last) frag.appendChild(doc.createTextNode(value.slice(last, m.index)));
        const inner = m[1];
        const mark = doc.createElement("mark");
        let matched = null;
        for (let i = rangeCursor; i < localRanges.length; i++) {
          if (localRanges[i].text === inner) {
            matched = localRanges[i];
            rangeCursor = i + 1;
            break;
          }
        }
        const meta = typeof decorateRange === "function" ? decorateRange(matched, inner) : null;
        mark.className = meta?.className || "cm-highlight hd-passage-highlight hd-nested-highlight";
        if (meta?.attributes) {
          for (const [k, v] of Object.entries(meta.attributes)) {
            if (v !== undefined && v !== null && v !== "") mark.setAttribute(k, String(v));
          }
        } else if (matched) {
          mark.setAttribute("data-hd-highlight", String(matched.from));
        }
        mark.textContent = inner;
        frag.appendChild(mark);
        last = m.index + m[0].length;
        count++;
      }
      if (frag) {
        if (last < value.length) frag.appendChild(doc.createTextNode(value.slice(last)));
        node.parentNode?.replaceChild(frag, node);
      }
    }
  }
  return count;
}

class ReadingWordMethods {
  setupReadingWords() {
    const { Decoration, ViewPlugin, EditorView, WidgetType } = require("@codemirror/view");
    class AnswerBlank extends WidgetType {
      constructor(number = "") { super(); this.number = number; }
      eq(other) { return other.number === this.number; }
      toDOM() {
        const span = document.createElement("span");
        span.className = "hd-answer-blank";
        span.textContent = "________";
        if (this.number) span.dataset.hdQuestionNumber = this.number;
        return span;
      }
    }
    const { editorInfoField, editorLivePreviewField } = require("obsidian");
    const plugin = this;
    const selectionOverlaps = (selection, from, to) =>
      selection.ranges.some(s => s.from <= to && s.to >= from);
    const activeHighlightKey = (ranges, selection) =>
      ranges.filter(r => selectionOverlaps(selection, r.from, r.to)).map(r => r.from).join(",");
    const fallbackMarkers = (ranges, selection) => ranges
      .filter(r => !selectionOverlaps(selection, r.from, r.to))
      .flatMap(r => [
        Decoration.replace({}).range(r.from, r.from + 2),
        Decoration.replace({}).range(r.to - 2, r.to),
      ]);
    this.registerEditorExtension(ViewPlugin.fromClass(class {
      constructor(view) {
        this.libraryRevision = -1;
        this.highlightRanges = [];
        this.activeKey = "";
        this.hydrateFrame = null;
        this.slotMap = null;
        this.rebuild(view);
        this.scheduleHydrate(view);
      }
      destroy() {
        if (this.hydrateFrame !== null && typeof cancelAnimationFrame === "function") {
          cancelAnimationFrame(this.hydrateFrame);
          this.hydrateFrame = null;
        }
      }
      scheduleHydrate(view) {
        if (!this.live || !isInScope(this.path) || !view?.contentDOM) return;
        if (this.hydrateFrame !== null) return;
        const run = () => {
          this.hydrateFrame = null;
          if (!this.live || !isInScope(this.path) || !view?.contentDOM) return;
          this.hydrateUnderlines(view);
        };
        if (typeof requestAnimationFrame === "function") {
          this.hydrateFrame = requestAnimationFrame(run);
        } else {
          run();
        }
      }
      hydrateUnderlines(view) {
        const docText = view.state.doc.toString();
        const ranges = this.highlightRanges.length ? this.highlightRanges : highlightsForDoc(view.state.doc);
        const isReading = Boolean(readingNotePath(this.path));
        hydrateNestedHighlightsInUnderlines(view.contentDOM, {
          docText,
          ranges,
          getPos: node => view.posAtDOM(node),
          decorateRange: (r) => {
            if (!r) return null;
            const isPlain = !r.para && !r.slot && (articleNotePath(this.path)
              ? !plugin.hasReadingEntry(r.text, r.annotation, this.path) && !plugin.lookup(r.text, this.path, "", true)
              : !r.annotation);
            const classes = ["cm-highlight", "hd-passage-highlight", "hd-nested-highlight"];
            if (r.question) classes.push("hd-question-highlight");
            if (isPlain) classes.push("hd-plain-highlight");
            const attributes = { "data-hd-highlight": String(r.from) };
            if (r.para) {
              classes.push("hd-para-word");
              attributes["data-hd-para"] = r.para;
            }
            if (isReading && r.slot) {
              const hasTable = Boolean(this.slotMap?.get(r.slot.name)?.length);
              classes.push("hd-slot-word", hasTable ? "hd-slot-has-table" : "hd-slot-no-table");
              attributes["data-hd-slot-name"] = r.slot.name;
              if (r.slot.role) attributes["data-hd-slot-role"] = r.slot.role;
            }
            if (isReading && !r.para && !r.slot && /[a-z]/i.test(r.text) && !/[\u3400-\u9fff]/.test(r.text)
              && plugin.hasReadingEntry(r.text, r.annotation, this.path)) {
              classes.push("hd-reading-word");
            }
            return { className: classes.join(" "), attributes };
          },
        });
        plugin.markPlainUnderlines(view.contentDOM, this.path);
      }
      update(update) {
        const path = update.state.field(editorInfoField, false)?.file?.path || "";
        const live = update.state.field(editorLivePreviewField, false);
        const revision = plugin.libraryRevision;
        const highlightRevision = plugin.highlightRevision || 0;
        const metaChanged = path !== this.path || live !== this.live || revision !== this.libraryRevision
          || highlightRevision !== this.highlightRevision;
        const selChanged = update.selectionSet && live && this.highlightRanges.length > 0
          && activeHighlightKey(this.highlightRanges, update.state.selection) !== this.activeKey;
        if (update.docChanged || metaChanged || selChanged) {
          this.rebuild(update.view);
        }
        if (live && isInScope(path) && (update.docChanged || update.viewportChanged || update.selectionSet || metaChanged)) {
          this.scheduleHydrate(update.view);
        }
      }
      rebuild(view) {
        this.path = view.state.field(editorInfoField, false)?.file?.path || "";
        this.live = view.state.field(editorLivePreviewField, false);
        this.libraryRevision = plugin.libraryRevision;
        this.highlightRevision = plugin.highlightRevision || 0;
        this.highlightRanges = [];
        this.activeKey = "";
        this.decorations = Decoration.none;
        this.hiddenAnnotations = Decoration.none;
        if (!isInScope(this.path)) return;
        const blankRanges = this.live && /(?:^|\/)(?:05\. listening|06\. reading|11\. passages)\//.test(this.path)
          ? questionBlanks(view.state.doc.toString()) : [];
        const blankLabels = blankRanges.filter(r => r.labelFrom !== undefined).map(r =>
          Decoration.replace({}).range(r.labelFrom, r.labelTo));
        const blanks = [...blankLabels, ...blankRanges.map(r =>
          Decoration.replace({ widget: new AnswerBlank(r.number) }).range(r.from, r.to))];
        const passageMarks = ranges => ranges.map(r => {
          // 文章(阅读、听力)里以本篇表格是否收录判断; 其余笔记沿用「无注释即纯高亮」。
          const isPlain = !r.para && !r.slot && (articleNotePath(this.path)
            ? !plugin.hasReadingEntry(r.text, r.annotation, this.path) && !plugin.lookup(r.text, this.path, "", true)
            : !r.annotation);
          // 补加 cm-highlight: 当上文存在未闭合的 <...> 占位符导致 Obsidian 原生解析跳过 ==...== 时仍保持高亮底色。
          let cls = this.live ? "cm-highlight hd-passage-highlight" : "hd-passage-highlight";
          if (r.question) cls += " hd-question-highlight";
          if (isPlain) cls += " hd-plain-highlight";
          return Decoration.mark({
            class: cls,
            attributes: { "data-hd-highlight": String(r.from) },
          }).range(r.from + 2, r.to - 2);
        });
        // 听力笔记只隐藏 search 注释(与阅读一致), 悬浮卡片仍走听力专用逻辑。
        if (/(?:^|\/)05\. listening\//.test(this.path) && this.live) {
          const all = highlightsForDoc(view.state.doc);
          this.highlightRanges = all;
          this.activeKey = activeHighlightKey(all, view.state.selection);
          const notes = all.filter(r => r.annotationRange).map(r =>
            Decoration.replace({}).range(r.annotationRange.from, r.annotationRange.to));
          this.hiddenAnnotations = Decoration.set([...notes, ...blanks], true);
          const paras = all.filter(r => r.para).map(r =>
            Decoration.mark({ class: "hd-para-word", attributes: { "data-hd-para": r.para } }).range(r.from + 2, r.to - 2));
          const markers = fallbackMarkers(all, view.state.selection);
          this.decorations = Decoration.set([...notes, ...blanks, ...markers, ...passageMarks(all), ...paras], true);
          return;
        }
        if (!readingNotePath(this.path)) return;
        const ranges = highlightsForDoc(view.state.doc);
        const hidden = this.live ? ranges.filter(r => r.annotationRange).map(r =>
          Decoration.replace({}).range(r.annotationRange.from, r.annotationRange.to)) : [];
        if (this.live) this.hiddenAnnotations = Decoration.set([...hidden, ...blanks], true);
        const paras = ranges.filter(r => r.para).map(r =>
          Decoration.mark({ class: "hd-para-word", attributes: { "data-hd-para": r.para } }).range(r.from + 2, r.to - 2));
        const slotRanges = ranges.filter(r => r.slot);
        const slotMap = slotRanges.length ? parseSlotTables(view.state.doc.toString()) : null;
        this.slotMap = slotMap;
        const slots = slotRanges.map(r => {
          const hasTable = Boolean(slotMap?.get(r.slot.name)?.length);
          return Decoration.mark({
            class: hasTable ? "hd-slot-word hd-slot-has-table" : "hd-slot-word hd-slot-no-table",
            attributes: {
              "data-hd-slot-name": r.slot.name,
              ...(r.slot.role ? { "data-hd-slot-role": r.slot.role } : {}),
            },
          }).range(r.from + 2, r.to - 2);
        });
        const words = ranges
          .filter(r => !r.para && !r.slot && /[a-z]/i.test(r.text) && !/[\u3400-\u9fff]/.test(r.text) && plugin.hasReadingEntry(r.text, r.annotation, this.path))
          .map(r => Decoration.mark({ class: "hd-reading-word" }).range(r.from + 2, r.to - 2));
        // 关闭展示高亮: 两侧 == 标记隐藏, 高亮词不加底色; 纯高亮(无 search/para/slot)不加隐藏 marker 保持原生展示; 悬浮卡片与朗读仍靠词标记工作, 源码模式同样生效。
        if (typeof plugin.hideReadingHighlights === "function" && plugin.hideReadingHighlights()) {
          const markers = ranges.filter(r => !r.para && (r.slot || r.annotation || plugin.hasReadingEntry(r.text, null, this.path))).flatMap(r => [
            Decoration.replace({}).range(r.from, r.from + 2),
            Decoration.replace({}).range(r.to - 2, r.to)]);
          this.decorations = Decoration.set([...hidden, ...blanks, ...markers, ...passageMarks(ranges), ...words, ...paras, ...slots], true);
          return;
        }
        if (!this.live) return;
        this.highlightRanges = ranges;
        this.activeKey = activeHighlightKey(ranges, view.state.selection);
        const markers = fallbackMarkers(ranges, view.state.selection);
        this.decorations = Decoration.set([...hidden, ...blanks, ...markers, ...passageMarks(ranges), ...words, ...paras, ...slots], true);
      }
    }, {
      decorations: instance => instance.decorations,
      // Arrow keys skip invisible metadata rather than moving through dozens
      // of hidden characters. Source mode remains fully editable.
      provide: extension => EditorView.atomicRanges.of(view =>
        view.plugin(extension)?.hiddenAnnotations || Decoration.none),
    }));
  }

  readingOccurrence(el, path) {
    if (!readingNotePath(path)) return null;
    const leaf = this.app.workspace.getLeavesOfType("markdown").find(l => l.view.containerEl.contains(el));
    const cm = leaf?.view.editor?.cm;
    if (el.closest(".cm-editor")) {
      if (!cm) return null;
      try {
        const { editorInfoField } = require("obsidian");
        const editorPath = cm.state.field?.(editorInfoField, false)?.file?.path;
        if (editorPath && editorPath !== path) return null;
        const all = highlightsForDoc(cm.state.doc);
        const target = el.closest?.("[data-hd-highlight]") || el;
        if (target?.dataset?.hdHighlight) {
          const hit = all.find(r => String(r.from) === target.dataset.hdHighlight);
          if (hit) return hit;
        }
        const at = cm.posAtDOM(el);
        return all.find(r => r.from <= at && at < r.to) || null;
      } catch (_) { return null; }
    }
    const mark = el.closest("mark");
    if (mark?.dataset.hdSensePath && mark.dataset.hdSensePath !== path) return null;
    return mark ? { text: normalize(mark.textContent),
      ...(mark.dataset.hdSlotName ? { slot: { name: mark.dataset.hdSlotName, role: mark.dataset.hdSlotRole || "" } } : {}),
      annotation: mark.dataset.hdSenseWord
      ? { word: mark.dataset.hdSenseWord, gloss: mark.dataset.hdSenseGloss,
        surface: mark.dataset.hdSenseSurface ?? null,
        ...(mark.dataset.hdSenseReference ? { reference: mark.dataset.hdSenseReference } : {}),
        changed: mark.dataset.hdSenseSurface !== undefined && mark.dataset.hdSenseSurface !== surfaceForm(mark.textContent) } : null } : null;
  }

  readingSense(el, path) {
    return this.readingOccurrence(el, path)?.annotation || null;
  }

  clearReadingHighlight() {
    for (const node of this.activeReadingNodes || []) {
      node.classList.remove("hd-reading-active");
      node.style.removeProperty("--hd-reading-active-bg");
    }
    this.activeReadingNodes = null;
  }

  // 标记本篇查不到释义的 <u> 短语为 hd-plain-highlight，闭眼隐藏时仍保持高亮以便补录。
  markPlainUnderlines(root, path) {
    if (!root?.querySelectorAll || !path) return;
    for (const u of root.querySelectorAll("u")) {
      if (u.closest?.("table, .cm-table-widget, pre, code, .internal-embed") || u.dataset?.hdPara) continue;
      const text = (u.textContent || "").trim();
      if (!text) continue;
      const context = sentenceAround(u);
      const found = this.lookup(text, path, context, true);
      u.classList.toggle("hd-plain-highlight", !found);
    }
  }

  highlightReadingOccurrence(el, path, occurrence, extraNodes = []) {
    this.clearReadingHighlight();
    if (!el || el.matches?.("tr.hd-row")) return;
    let nodes = [];
    const editor = el.closest?.(".cm-editor");
    const isUnderline = Boolean(el.matches?.("u"));
    if (!isUnderline && editor && occurrence?.from !== undefined) {
      const targetAttr = String(occurrence.from);
      for (const node of editor.querySelectorAll(`[data-hd-highlight="${targetAttr}"]`)) {
        nodes.push(node);
      }
      if (!nodes.length) {
        const leaf = this.app.workspace.getLeavesOfType("markdown").find(l => l.view.containerEl.contains(el));
        const cm = leaf?.view.editor?.cm;
        if (cm) {
          // One source occurrence may have several rendered spans (bold, wrapping,
          // token boundaries). Highlight only spans inside that exact occurrence.
          for (const node of editor.querySelectorAll(".hd-reading-word, .hd-passage-highlight, .cm-highlight")) {
            try {
              const at = cm.posAtDOM(node);
              if (occurrence.from + 2 <= at && at < occurrence.to - 2) nodes.push(node);
            } catch (_) { /* A redraw can detach a span while moving the pointer. */ }
          }
        }
      }
    }
    if (!nodes.length) {
      const direct = isUnderline ? el : (el.closest?.("mark, .cm-highlight, u") || (el.matches?.("mark, .cm-highlight, u") ? el : null));
      if (direct) nodes.push(direct);
    }
    if (extraNodes?.length) {
      for (const node of extraNodes) {
        if (node && !nodes.includes(node)) nodes.push(node);
      }
    }
    // 避免嵌套的 .cm-highlight 叠加出双层底色。
    if (nodes.length > 1) {
      nodes = nodes.filter(node => !nodes.some(other => other !== node && other.contains?.(node)));
    }
    const scope = el.closest?.(".markdown-rendered, .cm-content") || el.parentElement;
    const background = scope && typeof getComputedStyle === "function"
      ? getComputedStyle(scope).getPropertyValue("--text-highlight-bg").trim()
      : "";
    for (const node of nodes) {
      if (background) node.style.setProperty("--hd-reading-active-bg", background);
      node.classList.add("hd-reading-active");
    }
    this.activeReadingNodes = nodes;
  }
}

module.exports = { ReadingWordMethods, hydrateNestedHighlightsInUnderlines };

},
"hd/features/tooltip": function (module, exports, require) {
const { isChunkHeader, isPhraseCategoryHeader } = require("../../shared/headers");
const { Platform } = require("obsidian");
const { QTYPE, definitionOnly } = require("../columns");
const { LEADING_BREAKS, cellMarkdown, cleanText, headerText, normalize, wordCellOf } = require("../dom");
const { appendMorphemeHeadword } = require("../morpheme");
const { candidates, cellHeadword, composeDecomp, detailColumn, libraryKind } = require("../library");
const { parseSenseId, parseEnglishSenseId, englishSenseTarget, EN_POS, appendInline, appendMeaningInline, frontContextSense, frontContextEnglish, chunkMatchesContext, highlightReadingSense, readingNotePath, readingSenseMatches, unwrapCardMarks } = require("../reading");
const { articleNotePath, isInScope, isPluginExcludedNote, listeningNotePath } = require("../../shared/notes");
const { contextCardColumn } = require("../tables");

// 文章没有 search 注释时, 在本篇词条里找这处高亮对应的行:
// 1. 意群原句包含这处高亮, 且词头与高亮至少有一个词同根;
// 2. 否则取词头实词全部能在高亮里找到同根词的行(took over → take over, a trusted circle → circle)。
const PLACEHOLDER = /^(?:\.\.\.\S*|…\S*|aaa|bbb|ccc|ddd|one's|someone's|sb|sth|doing|\(be\))$/;
const STOP = new Set(["a", "an", "the", "of", "to", "in", "on", "at", "for", "by", "with", "and", "or", "as", "is", "are", "was", "were", "be"]);
function wordsOf(text) {
  return normalize(text || "").replace(/[^\p{L}\p{N}'’\-. ]+/gu, " ").split(/\s+/)
    .map(w => w.replace(/^\.+(?=\p{L})/u, "").replace(/(?<=\p{L})\.+$/u, "")).filter(w => w && !/^\.$/.test(w));
}
function parts(words) {
  return words.flatMap(w => [w, ...(w.includes("-") ? w.split("-") : [])]).filter(Boolean);
}
function sameRoot(a, b) {
  if (a === b || a.replace(/-/g, "") === b.replace(/-/g, "")) return true;
  const n = Math.min(a.length, b.length);
  if (n < 4) return false;
  let i = 0;
  while (i < n && a[i] === b[i]) i++;
  // 较短词最多允许 2 个词尾变化字符, 且共享前缀占比至少 75%, 避免 multi-/inter-/trans- 等前缀误撞。
  if (i === n) return n >= 5;
  return i >= 4 && n - i <= 2 && i / n >= 0.75;
}
function articleFallback(local, text) {
  const words = wordsOf(text);
  const target = words.join(" ");
  if (!target) return null;
  const advOnly = words.length === 1 && words[0].length > 4 && words[0].endsWith("ly");
  const forms = parts(words).flatMap(w => candidates(w));
  const has = h => forms.some(t => sameRoot(h, t));
  let best = null, bestScore = 0;
  for (const e of local) {
    const head = wordsOf(e.word).filter(w => !PLACEHOLDER.test(w));
    const content = head.filter(w => !STOP.has(w));
    const shared = content.filter(has).length;
    const inSentence = (" " + wordsOf(e.chunk).join(" ") + " ").includes(" " + target + " ");
    if (advOnly && !inSentence && !head.some(w => w.endsWith("ly"))) continue;
    const covered = content.length > 0 && shared === content.length;
    const insideHead = inSentence && words.some(w => !STOP.has(w)) && words.every(w => STOP.has(w) || head.includes(w));
    if (!((inSentence && shared) || covered || insideHead)) continue;
    const score = (inSentence ? 100 : 0) + (covered ? 50 : 0) + shared * 10 - Math.abs(head.length - words.length);
    if (score > bestScore) { best = e; bestScore = score; }
  }
  return best;
}

function phraseContextFallback(local, text, context) {
  if (!context) return null;
  const expandContraction = (s) => String(s || "").replace(/\bit['’]s\b/gi, "it is");
  const uWords = wordsOf(expandContraction(text));
  if (!uWords.length) return null;
  const ctxWords = new Set(wordsOf(context));
  const uWordForms = uWords.map(w => new Set(parts([w]).flatMap(p => candidates(p))));
  let best = null, bestScore = 0;
  for (const e of local) {
    if (!e.isPhrase) continue;
    const exactCtx = chunkMatchesContext(e, context);
    let relaxedCtx = false;
    if (!exactCtx) {
      const cWords = wordsOf(e.chunk).filter(w => !STOP.has(w));
      if (cWords.length >= 3) {
        const hit = cWords.filter(w => ctxWords.has(w)).length;
        relaxedCtx = hit >= 3 && hit / cWords.length >= 0.6;
      }
    }
    if (!exactCtx && !relaxedCtx) continue;
    const head = wordsOf(e.word).filter(w => !PLACEHOLDER.test(w));
    if (!head.length) continue;
    const headForms = head.map(h => new Set(parts([h]).flatMap(p => candidates(p))));
    let exactHits = 0;
    const allMatch = uWords.every((uw, i) => {
      for (let j = 0; j < head.length; j++) {
        if (head[j] === uw) { exactHits++; return true; }
        for (const f of uWordForms[i]) {
          if (headForms[j].has(f) || sameRoot(head[j], f)) return true;
        }
      }
      return false;
    });
    if (!allMatch) continue;
    const score = (exactCtx ? 100 : 50) + uWords.length * 10 + exactHits * 5 - Math.abs(head.length - uWords.length);
    if (score > bestScore) { best = e; bestScore = score; }
  }
  return best;
}

const DICT_SOURCES = [
  { dir: "a. language/20. resource/18. dict-index/01. 牛津高阶英汉双解词典第10版完美版", label: "牛津高阶" },
  { dir: "a. language/20. resource/18. dict-index/02. 剑桥在线英汉双解词典完美版", label: "剑桥" },
  { dir: "a. language/20. resource/18. dict-index/03. 韦氏高阶英汉双解词典2019完美版", label: "韦氏" },
  { dir: "a. language/20. resource/18. dict-index/05. 新牛津英汉双解大词典第2版", label: "新牛津" },
  { dir: "a. language/20. resource/18. dict-index/06. The Little Dict", label: "Little" },
  { dir: "a. language/20. resource/18. dict-index/07. 牛津大词典", label: "牛津大词典" },
];
const ROOTS_INDEX_DIR = "a. language/20. resource/18. dict-index/04. 词根词缀字典（合并增强版）";

function isSpellingVariant(a, b) {
  const x = (a || "").toLowerCase().replace(/-/g, "");
  const y = (b || "").toLowerCase().replace(/-/g, "");
  if (x === y) return true;
  for (const [p, q] of [["ise", "ize"], ["isation", "ization"], ["iser", "izer"], ["ae", "e"], ["oe", "e"], ["our", "or"], ["re", "er"], ["ller", "ler"], ["lling", "ling"], ["lled", "led"]]) {
    if (x.replace(p, q) === y.replace(p, q)) return true;
  }
  return false;
}

function sentenceAround(el) {
  const block = el.closest("p, li, blockquote, .cm-line") || el.parentElement;
  if (!block) return "";
  const full = block.textContent || "";
  try {
    if (typeof document === "undefined" || !document.createRange) return full;
    const range = document.createRange();
    range.selectNodeContents(block);
    range.setEndBefore(el);
    const offset = range.toString().length;
    const endOffset = offset + (el.textContent || "").length;
    const before = full.slice(0, offset);
    const after = full.slice(endOffset);
    const startIdx = Math.max(before.lastIndexOf(". "), before.lastIndexOf("? "), before.lastIndexOf("! "), before.lastIndexOf("。"), before.lastIndexOf("？"), before.lastIndexOf("！"));
    const endMatch = after.search(/[.?!](?:\s|$)|[。？！]/);
    const start = startIdx >= 0 ? startIdx + 1 : 0;
    const end = endMatch >= 0 ? endOffset + endMatch + 1 : full.length;
    return full.slice(start, end).trim() || full;
  } catch {
    return full;
  }
}

class TooltipMethods {
  async loadDictShard(dir, bucket) {
    if (!this.dictShardCache) this.dictShardCache = new Map();
    const cacheKey = `${dir}/${bucket}`;
    if (this.dictShardCache.has(cacheKey)) return this.dictShardCache.get(cacheKey);
    const adapter = this.app?.vault?.adapter;
    if (!adapter?.read) return null;
    const path = `${dir}/${bucket}.json`;
    const promise = (async () => {
      try {
        if (adapter.exists && !(await adapter.exists(path))) return null;
        const raw = await adapter.read(path);
        return JSON.parse(raw);
      } catch {
        return null;
      }
    })();
    this.dictShardCache.set(cacheKey, promise);
    const data = await promise;
    this.dictShardCache.set(cacheKey, data);
    return data;
  }

  async lookupRootMemory(word) {
    if (!word) return "";
    const bucket = /^[a-z]/.test(word) ? word[0] : "_";
    const shard = await this.loadDictShard(ROOTS_INDEX_DIR, bucket);
    return shard && typeof shard[word] === "string" ? shard[word] : "";
  }

  async lookupDictionary(text) {
    const rawKeys = candidates(text);
    // 优先查找还原后的原型（如 Casting -> cast），找不到再回退原词（如 morning 等无更好原型时）。
    const keys = rawKeys.length > 1 ? [...rawKeys.slice(1), rawKeys[0]] : rawKeys;
    const primarySources = DICT_SOURCES.slice(0, 4);
    const secondarySources = DICT_SOURCES.slice(4);
    // 先在主流词典（牛津高阶、剑桥、韦氏、新牛津）里按原型优先找独立词条，
    // 避免 Little 等补充词典里的冷门缩写（如 accus）抢占主流词典里的真词（如 accuse）。
    for (const sources of [primarySources, secondarySources]) {
      for (const allowDerivedRedirect of [false, true]) {
        for (const key of keys) {
          if (!key) continue;
          const bucket = /^[a-z]/.test(key) ? key[0] : "_";
          for (const source of sources) {
            const shard = await this.loadDictShard(source.dir, bucket);
            if (!shard || !(key in shard)) continue;
            let val = shard[key];
            let headword = key;
            if (typeof val === "string") {
              const target = val;
              if (!allowDerivedRedirect && !isSpellingVariant(key, target)) continue;
              const targetBucket = /^[a-z]/.test(target) ? target[0] : "_";
              const targetShard = targetBucket === bucket ? shard : await this.loadDictShard(source.dir, targetBucket);
              if (!targetShard || typeof targetShard[target] !== "object" || !targetShard[target]) continue;
              val = targetShard[target];
              headword = target;
            }
            if (!val || typeof val !== "object") continue;
            const mem = (await this.lookupRootMemory(headword)) || (headword !== key ? await this.lookupRootMemory(key) : "");
            const decomp = composeDecomp(val.zh || "", val.en || "", mem);
            if (!decomp.trim()) continue;
            return { word: headword, decomp, ph: val.ph || "", fromDictionary: source.label };
          }
        }
      }
    }
    return null;
  }

  // 中文释义：每个词性一行，直接取自笔记。
  renderMeaning(meaning, annotation = null, preserveHighlights = !annotation, highlightLeads = true) {
    const box = this.tip.createDiv({ cls: "hd-meaning hd-zh-block" });
    const lines = meaning.split(/<br\s*\/?>/i).map(l => l.trim()).filter(Boolean);
    lines.forEach((line, i) => {
      // 不同词性之间空一行
      const gap = i > 0 && /^[a-z]+\.\s/.test(line.replace(/<[^>]*>|\*\*|==/g, ""));
      appendMeaningInline(box.createDiv({ cls: gap ? "hd-zh-line hd-pos-gap" : "hd-zh-line" }), line, preserveHighlights, highlightLeads);
    });
    if (annotation && !parseEnglishSenseId(annotation.gloss)) highlightReadingSense(box, annotation.gloss);
  }

  // 注释为英文编号(#e1 / #ev1.2)时, 在英文块里高亮对应的主项或子项。
  highlightEnglishSense(box, gloss) {
    const id = parseEnglishSenseId(gloss);
    if (!id) return false;
    const groups = [], holders = [];
    let current = null;
    for (const el of box.children) {
      if (el.classList.contains("hd-en-pos-tag")) {
        current = { pos: el.textContent.trim(), rows: [] };
        groups.push(current); holders.push([]);
      } else if (el.classList.contains("hd-en-body") && current) {
        for (const row of el.children) {
          if (row.classList.contains("hd-en-examples")) continue;
          const sub = row.classList.contains("hd-en-sub");
          current.rows.push(sub ? "sub" : "main");
          holders[holders.length - 1].push(sub ? row.lastElementChild : row);
        }
      }
    }
    const hit = englishSenseTarget(groups, id);
    const holder = hit && holders[hit.group][hit.row];
    if (!holder) return false;
    const mark = document.createElement("mark");
    mark.className = "hd-context-sense";
    mark.textContent = holder.textContent;
    holder.textContent = "";
    holder.appendChild(mark);
    return true;
  }

  // Explicit dictionary cross-references stay article-local. They never change
  // the primary word card or the hovered source range.
  renderSenseReference(annotation, path) {
    const entry = this.lookupAnnotation({ word: annotation.reference, gloss: annotation.gloss }, path);
    this.tip.createDiv({ cls: "hd-current-sense", text: `本文用法参见: ${annotation.reference}` });
    if (!entry) {
      this.tip.createDiv({ cls: "hd-current-sense", text: "参照词条未找到, 请核对" });
      return false;
    }
    const meaning = entry.decomp.split(/<br\s*\/?>\s*<br\s*\/?>/i).map(s => s.trim()).find(s => s && !/^\/[^/]+\/$/.test(s)) || "";
    this.renderMeaning(meaning, annotation, !annotation, !entry.isPhrase);
    return true;
  }

  // 牛津英文释义：`v. 主项<br>&emsp;• 子项<br>主项<br>n. 主项`，不编号。
  // 整块是两列网格：左列词性，右列释义；所有词性的主项共用右列左对齐，子项圆点再缩进一级。
  // 若有「例句」列（与英意按 <br> 逐行一一对应），每条义项正下方紧跟对应例句。
  renderEnglishBlock(enText, container, gloss = null, examplesText = "", markedLines = null) {
    const box = container.createDiv({ cls: "hd-en-block" });
    let body = null;
    const group = (pos) => {
      box.createDiv({ cls: "hd-en-pos-tag", text: pos });
      body = box.createDiv({ cls: "hd-en-body" });
    };
    const enLines = enText.split(/<br\s*\/?>/i).map(r => r.replace(/&emsp;|&nbsp;/g, " ").trim()).filter(Boolean);
    const exLines = examplesText ? examplesText.split(/<br\s*\/?>/i).map(r => r.replace(/&emsp;|&nbsp;/g, " ").trim()) : [];
    const appendExamples = (idx) => {
      const rawEx = (exLines[idx] || "").replace(/^(?:n|v|vb|vt|vi|adj|adv|prep|conj|pron|int|det|num|abbr|comb|contr|inf|symbol|exclam|prefix|suffix|phr)\.\s+/i, "").trim();
      if (!rawEx || rawEx === "-" || rawEx === "—") return;
      const items = rawEx.split(/;\s+/).map(s => s.trim()).filter(Boolean);
      if (!items.length) return;
      const exBox = body.createDiv({ cls: "hd-en-examples" });
      for (const item of items) exBox.createDiv({ cls: "hd-en-example", text: item });
    };
    enLines.forEach((line, idx) => {
      const isMarked = Boolean(markedLines && markedLines[idx]);
      const sub = line.match(/^•\s*(.+)$/);
      if (sub) {
        if (!body) group("");
        const item = body.createDiv({ cls: "hd-en-sub" });
        item.createSpan({ cls: "hd-en-bullet", text: "•" });
        if (isMarked) item.createEl("strong", { text: sub[1] });
        else item.createSpan({ text: sub[1] });
        appendExamples(idx);
        return;
      }
      const pos = line.match(EN_POS);
      if (pos || !body) group(pos ? pos[1] : "");
      const text = pos ? pos[2] || "" : line;
      if (text) {
        if (isMarked) {
          const div = body.createDiv({ cls: "hd-en-main" });
          div.createEl("strong", { text });
        } else {
          body.createDiv({ cls: "hd-en-main", text });
        }
        appendExamples(idx);
      }
    });
    if (gloss) this.highlightEnglishSense(box, gloss);
  }

  fileFor(el) {
    for (const leaf of this.app.workspace.getLeavesOfType("markdown")) {
      if (leaf.view.containerEl.contains(el)) return leaf.view.file;
    }
    return this.app.workspace.getActiveFile();
  }

  // 文章只查本篇自己的表; 找不到时在 show() 中直接回退本地词典检索。
  lookup(text, path, context = "", preferPhrase = false) {
    return this.lookupLocal(text, path, context, preferPhrase);
  }

  lookupLocal(text, path, context = "", preferPhrase = false) {
    const keys = candidates(text);
    const { list: local, byWord, byKey } = this.lookupIndexFor(path);
    const pick = (list) => {
      if (!list.length) return null;
      if (preferPhrase) {
        const phrases = list.filter(e => e.isPhrase);
        if (phrases.length) return phrases.find(e => chunkMatchesContext(e, context)) || phrases[0];
      }
      return list.find(e => chunkMatchesContext(e, context)) || list[0];
    };
    // Prefer an actual headword over another entry's bold-example alias.
    // Otherwise sustainable can resolve to sustain, or negotiate to a phrase.
    const exact = [];
    for (const key of keys) {
      const bucket = byWord.get(key);
      if (bucket) exact.push(...bucket);
    }
    if (exact.length) {
      if (!preferPhrase || exact.some(e => e.isPhrase)) return pick(exact);
    }
    const singleWord = !/\s/.test(normalize(text));
    for (const key of keys) {
      const bucket = byKey.get(key);
      if (!bucket) continue;
      if (preferPhrase) {
        const pHits = bucket.filter(e => e.isPhrase);
        if (pHits.length) {
          const ctxHit = context ? pHits.find(e => chunkMatchesContext(e, context)) : pHits[0];
          if (ctxHit) return ctxHit;
        }
      }
      // `harbour / harbor` 这类英美拼写词头仍算单词。
      const hits = singleWord ? bucket.filter((e) => !/\s/.test(e.word.replace(/\s*\/\s*/g, "/"))) : bucket;
      if (hits.length && (!preferPhrase || hits.some(e => e.isPhrase))) return pick(hits);
      if (singleWord) {
        const ctxHit = context ? bucket.find((e) => chunkMatchesContext(e, context)) : bucket[0];
        if (ctxHit && (!preferPhrase || ctxHit.isPhrase)) return ctxHit;
      }
    }
    if (preferPhrase && articleNotePath(path)) {
      const ctxPhrase = phraseContextFallback(local, text, context);
      if (ctxPhrase) return ctxPhrase;
    }
    if (exact.length) return pick(exact);
    return articleNotePath(path) ? articleFallback(local, text) : null;
  }

  lookupListening(text, path, context = "") {
    const source = listeningNotePath(path);
    if (!source) return null;
    const keys = candidates(text);
    if (!this.entriesCache) this.entriesCache = new Map();
    const cacheKey = `listening:${this.libraryRevision}:${source}`;
    let rows = this.entriesCache.get(cacheKey);
    if (!rows) {
      rows = [];
      for (const bucket of this.fileEntries.values()) {
        for (const entry of bucket) {
          if (entry.sourcePath && listeningNotePath(entry.sourcePath) === source) rows.push(entry);
        }
      }
      if (this.entriesCache.size > 24) this.entriesCache.clear();
      this.entriesCache.set(cacheKey, rows);
    }
    const entries = rows.filter(entry => entry.decomp && keys.some(key => entry.keys.has(key)));
    // Prefer a real headword, then this occurrence's complete chunk.
    const exact = entries.filter(entry => keys.includes(entry.word));
    const matches = exact.length ? exact : entries;
    return matches.find(entry => chunkMatchesContext(entry, context)) || matches[0] || null;
  }

  // Article annotations select an exact headword and a compatible part of speech.
  // Prefer a definition containing the selected sense across duplicate wordbooks.
  lookupAnnotation(annotation, path) {
    const id = parseSenseId(annotation.gloss);
    const tagged = !annotation.reference && (id?.pos ? [null, id.pos + "."] : annotation.gloss.match(/^(n\.|v\.|vb\.|vt\.|vi\.|adj\.|adv\.|prep\.|conj\.|pron\.|int\.|det\.|num\.)\s+/));
    const bucket = this.lookupIndexFor(path).byWord.get(normalize(annotation.word)) || [];
    const matches = bucket.map(entry => {
      const meaning = entry.decomp.split(/<br\s*\/?>\s*<br\s*\/?>/i).map(s => s.trim()).find(s => s && !/^\/[^/]+\/$/.test(s)) || "";
      const lines = meaning.split(/<br\s*\/?>/i).map(s => s.replace(/<[^>]*>|\*\*|==/g, "").trim()).filter(Boolean);
      const positions = lines.map(s => s.match(/^(n\.|v\.|vb\.|vt\.|vi\.|adj\.|adv\.|prep\.|conj\.|pron\.|int\.|det\.|num\.)\s*/)?.[1]).filter(Boolean);
      const verbTag = tagged?.[1] === "v." && positions.some(p => p === "vi." || p === "vt." || p === "vb.");
      return { entry, lines, compatible: !tagged || !positions.length || positions.includes(tagged[1]) || verbTag };
    }).filter(hit => hit.compatible);
    return (matches.find(hit => readingSenseMatches(hit.lines, annotation.gloss).length === 1) || matches[0])?.entry || null;
  }

  // 表格行只读取本行释义与拆解; 拆解为空时仍可单独显示本行意群。
  lookupRow(row, path) {
    const table = row.closest("table");
    const headers = Array.from(table?.querySelector("thead tr, tr")?.cells || [], headerText);
    const column = detailColumn(headers);
    if (column < 0) return null;
    let decomp = cellMarkdown(row.cells[column]).replace(LEADING_BREAKS, "");
    const meaningColumn = headers[column] === "释义" || !headers.some((h) => /拆解|英意/.test(h)) ? -1 : headers.indexOf("释义");
    const memoryColumn = headers[column] === "释义" ? -1 : headers.indexOf("记忆");
    const meaningMd = meaningColumn >= 0 && row.cells[meaningColumn] ? cellMarkdown(row.cells[meaningColumn]) : "";
    const memoryMd = memoryColumn >= 0 && row.cells[memoryColumn] ? cellMarkdown(row.cells[memoryColumn]) : "";
    if (meaningMd || memoryMd) decomp = composeDecomp(meaningMd, decomp, memoryMd);
    if (!decomp.trim()) return null;
    const synColumn = headers.indexOf("同义词");
    const syn = synColumn >= 0 && row.cells[synColumn] ? cellMarkdown(row.cells[synColumn]).trim() : "";
    const exColumn = headers.indexOf("例句");
    const examples = exColumn >= 0 && row.cells[exColumn] ? cellMarkdown(row.cells[exColumn]).trim() : "";
    const phColumn = headers.indexOf("音标");
    const phBlock = decomp.split(/<br\s*\/?>\s*<br\s*\/?>/i).find((part) => /^\/[^/]+\/$/.test(part.trim()));
    // 单词表的音标写在单词格第二行(`word<br>/音标/`), 页面上隐藏, 只在卡片显示。
    const wordLines = cellMarkdown(wordCellOf(row)).replace(LEADING_BREAKS, "").split(/<br\s*\/?>/i).map((s) => s.trim());
    const wordPh = wordLines.slice(1).find((s) => /^\/[^/]+\/$/.test(s)) || "";
    const ph = (phColumn >= 0 ? cellMarkdown(row.cells[phColumn]) : phBlock || wordPh).replace(/^\/|\/$/g, "").trim();
    const wordIdx = isChunkHeader(headers[0]) ? 1 : 0;
    const isPhrase = /短语|词块|^表达$/.test(headers[wordIdx] || "") || isPhraseCategoryHeader(headers[wordIdx] || "") || ["phrase", "context"].includes(libraryKind(path));
    return { word: normalize(cellHeadword(wordCellOf(row))), decomp, ph, path, isMeaning: headers[column] === "释义", isPhrase, ...(syn ? { syn } : {}), ...(examples ? { examples } : {}) };
  }

  appendEntrySources(entry, path) {
    // 文章卡片不显示来源。
    if (!entry?.path || !readingNotePath(path) || articleNotePath(path)) return;
    const paths = new Set([entry.path]);
    for (const other of this.entriesFor(path)) {
      if (other.word === entry.word && other.path) paths.add(other.path);
    }
    const footer = this.tip.createDiv({ cls: "hd-entry-sources" });
    for (const source of paths) {
      footer.createDiv({ text: source.replace(/\.md$/i, "") });
    }
  }

  appendQuestionTypes(row) {
    const types = [];
    for (const q of row.querySelectorAll(".hd-qtype")) {
      const m = q.textContent.trim().match(QTYPE);
      if (m && !types.includes(m[1])) types.push(m[1]);
    }
    if (types.length) this.tip.createDiv({ cls: "hd-qtypes", text: types.join(" · ") });
  }

  appendRowContext(row, parent = this.tip) {
    const table = row.closest("table.hd-context-card");
    if (!table) return false;
    const names = Array.from(table.querySelector("thead tr, tr")?.cells || [], headerText);
    const column = contextCardColumn(names, this.fileFor(row)?.path || "");
    const cell = row.cells[column];
    const content = cell && (cell.querySelector(":scope > .table-cell-wrapper") || cell).cloneNode(true);
    if (!content) return false;
    content.querySelectorAll("button, .audio-playback-btn, .hd-promote, .cm-editor, .hd-br-space, .hd-qtype").forEach(node => node.remove());
    content.querySelectorAll(".hd-br-hidden").forEach(br => br.classList.remove("hd-br-hidden"));
    if (!content.textContent.trim()) return false;
    const block = parent.createDiv({ cls: "hd-card-context" });
    block.createSpan({ cls: "hd-card-context-body" }).append(...content.childNodes);
    return true;
  }

  showRowContext(row, anchor) {
    this.tip.empty();
    if (!this.appendRowContext(row)) return this.hide();
    this.appendQuestionTypes(row);
    this.tip.show();
    this.position(row, anchor);
  }

  showPhrase(row, anchor) {
    const isBase = !!row.closest(".hd-base-table");
    const cell = isBase ? row.cells[1] : row.cells[0];
    const hidden = cell && cell.querySelector(".hd-phrase-meaning");
    if (!hidden || !hidden.textContent.trim()) return this.hide();
    this.tip.empty();
    const body = this.tip.createDiv({ cls: "hd-meaning hd-phrase-body" });
    body.append(...hidden.cloneNode(true).childNodes);
    unwrapCardMarks(body);
    // The clone starts with the two <br> that separated phrase from 释义.
    Array.from(body.querySelectorAll("br")).slice(0, 2).forEach((br) => br.remove());
    if (isBase) {
      const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
      const gloss = walker.nextNode();
      if (gloss && /[;；]/.test(gloss.nodeValue)) {
        const fragment = document.createDocumentFragment();
        gloss.nodeValue.split(/[;；]/).map((part) => part.trim()).filter(Boolean).forEach((part, i) => {
          if (i) fragment.appendChild(document.createElement("br"));
          fragment.appendChild(document.createTextNode(part));
        });
        gloss.replaceWith(fragment);
      }
    }
    const examples = row.querySelectorAll(".hd-ex-meaning");
    if (examples.length) {
      const list = this.tip.createDiv({ cls: "hd-decomp hd-examples" });
      examples.forEach((ex, i) => {
        if (i > 0) list.createEl("br");
        list.createEl("strong", { text: ex.dataset.word });
        list.appendText(" " + ex.textContent.trim());
      });
    }
    this.appendQuestionTypes(row);
    this.tip.show();
    this.position(row, anchor);
  }

  // Column tables: the hidden cells' rendered content, one block per column.
  showColumns(row, anchor) {
    const hidden = row.closest(".hd-column-table").dataset.hdHidden.split(",").map(Number);
    this.tip.empty();
    for (const i of hidden) {
      const cell = row.cells[i];
      if (!cell) continue;
      const content = (cell.querySelector(":scope > .table-cell-wrapper") || cell).cloneNode(true);
      content.querySelectorAll("button, .audio-playback-btn").forEach((b) => b.remove());
      if (!content.textContent.trim()) continue;
      const block = this.tip.createDiv({ cls: this.tip.childElementCount ? "hd-decomp" : "hd-meaning" });
      block.append(...content.childNodes);
      unwrapCardMarks(block);
    }
    if (!this.tip.childElementCount) return this.hide();
    this.tip.show();
    this.position(row, anchor);
  }

  showBaseExamples(row) {
    const cell = row.cells[2];
    const content = cell && (cell.querySelector(":scope > .table-cell-wrapper") || cell).cloneNode(true);
    if (!content) return this.hide();
    content.querySelectorAll("button, .audio-playback-btn, .cm-editor").forEach((node) => node.remove());
    if (!content.textContent.trim()) return this.hide();
    this.tip.empty();
    this.tip.createDiv({ cls: "hd-base-examples-body" }).append(...content.childNodes);
    this.tip.show();
    this.position(row, row.cells[0]);
  }

  async show(el, anchor) {
    this.cancelHide();
    // Clear the previous card before any asynchronous lookup for the new content.
    this.stopListeningHover();
    this.activeEntry = null;
    this.tip.hide();
    this.clearReadingHighlight();
    const scopeFile = this.fileFor(el);
    if (!isInScope(scopeFile)) return this.hide();
    if (isPluginExcludedNote(scopeFile)) {
      const row = el.closest(".hd-base-examples-table tr.hd-row");
      const cell = anchor && anchor.closest("td, th");
      if (!row || (cell !== row.cells[0] && cell !== row.cells[1])) return this.hide();
      ++this.hoverToken;
      this.activeEl = el;
      this.activeCell = anchor;
      return this.showBaseExamples(row);
    }
    // 高亮更新期间不弹卡片。
    if (this.promotePending) return;
    if (el.matches("tr.hd-row") && el.closest(".hd-phrase-library") && !el.closest(".hd-context-card")) return this.hide();
    const token = ++this.hoverToken;
    this.activeEl = el;
    this.activeCell = anchor || (el.matches("tr") ? wordCellOf(el) : el);
    if (el.matches("tr.hd-row") && el.closest(".hd-phrase-library.hd-context-card")) return this.showRowContext(el, anchor);
    if (el.matches("tr.hd-row") && el.closest(".hd-writing-example-table")) return this.showWritingExample(el, anchor);
    const para = (el.closest?.("[data-hd-para]") || el.querySelector?.("[data-hd-para]"))?.dataset?.hdPara;
    if (para) return this.showParaphrase(el, anchor, para);
    const slotNode = el.closest?.("[data-hd-slot-name]") || el.querySelector?.("[data-hd-slot-name]");
    if (slotNode?.dataset?.hdSlotName) {
      return this.showSlot(el, anchor, slotNode.dataset.hdSlotName, slotNode.dataset.hdSlotRole || "");
    }
    if (el.matches("tr.hd-row") && el.closest(".hd-phrase-table, .hd-base-table")) return this.showPhrase(el, anchor);
    if (el.matches("tr.hd-row") && el.closest(".hd-column-table")) return this.showColumns(el, anchor);
    const isRow = el.matches("tr.hd-row");
    const text = isRow ? cellHeadword(wordCellOf(el)) : el.textContent || "";
    if (!text.trim()) return this.hide();
    const file = this.fileFor(el);
    if (!isRow) await this.ensureIndex(file);
    const path = file ? file.path : "";
    const occurrence = isRow ? null : this.readingOccurrence(el, path);
    const annotation = occurrence?.annotation || null;
    if (annotation?.changed) {
      if (token !== this.hoverToken || this.activeEl !== el) return;
      this.tip.empty();
      this.tip.createDiv({ cls: "hd-current-sense", text: "正文已改动, 请核对词义" });
      this.tip.show();
      this.position(el, anchor);
      return;
    }
    if (!annotation && text.length > 60) return this.hide();
    const context = isRow ? "" : sentenceAround(el);
    const isUnderline = el.matches("u");
    const isInlineMark = el.matches("mark, .cm-highlight") || isUnderline;
    let entry = isRow ? this.lookupRow(el, path) : annotation
      ? this.lookupAnnotation(annotation, path)
      : isInlineMark ? this.lookup(occurrence?.text || text, path, context, isUnderline) : null;
    let fromDict = false;
    if (!entry?.decomp && !isRow && !annotation && isInlineMark) {
      entry = await this.lookupDictionary(occurrence?.text || text);
      fromDict = Boolean(entry?.decomp);
    }
    if (token !== this.hoverToken || this.activeEl !== el) return;
    if (!entry?.decomp) {
      if (isRow && el.closest(".hd-context-card")) return this.showRowContext(el, anchor);
      if (!annotation) return this.hide();
      this.tip.empty();
      this.tip.createDiv({ cls: "hd-head-row" }).createDiv({ cls: "hd-headword", text: cleanText(annotation.word) });
      this.tip.createDiv({ cls: "hd-current-sense", text: parseSenseId(annotation.gloss) ? `本文义编号 ${annotation.gloss}, 词库未收录` : `本文义: ${annotation.gloss}` });
      this.highlightReadingOccurrence(el, path, occurrence);
      this.tip.show();
      this.position(el, anchor);
      return;
    }

    if (!isRow && !fromDict && listeningNotePath(path)) {
      this.tip.empty();
      // 听力原文卡片: 词条来自本篇词表, 释义里的 **...** 是本篇最佳释义, 排到最前并加粗。
      this.renderMeaning(frontContextSense(definitionOnly(entry.decomp)), null, false, !entry.isPhrase);
      const resolved = this.tableSound?.resolveListeningAudio(entry);
      this.activeEntry = entry;
      this.highlightReadingOccurrence(el, path, occurrence, this.siblingPhraseNodes(el, path, entry, context));
      this.tip.show();
      this.position(el, anchor);
      if (resolved?.paths.length && this.tableSound?.settings?.listeningHoverAudio) {
        this.listeningHoverAudio = true;
        this.tableSound.stopCurrentAudio();
        void this.tableSound.playResolvedAudio(el, resolved, { silent: true, owner: "listening-hover" });
      }
      return;
    }

    let parts = entry.decomp.split(/<br\s*\/?>\s*<br\s*\/?>/).map((p) => p.trim()).filter(Boolean);
    let ph = entry.ph || "";

    parts = parts.filter((part) => {
      if (!/^\/[^/]+\/$/.test(part)) return true;
      if (!ph) ph = part.slice(1, -1).trim();
      return false;
    });

    let meaning = parts[0] || "";
    let remaining = parts.slice(1);
    const enParts = [];

    // 末尾连续的不含中文段落全部归入「英意」区，避免英意内出现 <br><br> 时把前段英文漏进「记忆」区。
    while (remaining.length > 0 && !/[\u4e00-\u9fa5]/.test(remaining[remaining.length - 1])) {
      enParts.unshift(remaining.pop());
    }
    const enBlock = enParts.length ? enParts.join("<br>") : null;
    const decompParts = remaining;

    this.tip.empty();
    const phText = ph ? (ph.startsWith("/") ? ph : `/${ph}/`) : "";
    const libraryRow = isRow && !!el.closest(".hd-context-card");
    const rowWord = isRow && !entry.isPhrase ? cleanText(cellHeadword(wordCellOf(el)) || entry.displayWord || entry.word) : "";
    const headword = !isRow && readingNotePath(path)
      ? (annotation?.word ? cleanText(annotation.word) : (entry.displayWord || entry.word))
      : rowWord;
    const decompText = decompParts.join("<br>");
    if (libraryRow && entry.isPhrase) {
      const line = this.tip.createDiv({ cls: "hd-table-card-topline" });
      this.appendRowContext(el, line);
      if (phText) line.createSpan({ cls: "hd-ph", text: phText });
    } else if (headword) {
      // 阅读卡片与单词表卡片首行一致: 单词在左(按记忆拆解深浅划分词根词缀), 音标在右, 同一行对齐。
      const head = this.tip.createDiv({ cls: "hd-head-row" });
      const titleEl = head.createDiv({ cls: "hd-headword" });
      appendMorphemeHeadword(titleEl, headword, decompText);
      if (entry.fromDictionary) titleEl.createSpan({ cls: "hd-dict-badge", text: typeof entry.fromDictionary === "string" ? entry.fromDictionary : "词典" });
      if (phText) head.createDiv({ cls: "hd-ph", text: phText });
      if (libraryRow) this.appendRowContext(el, this.tip);
    } else if (libraryRow) {
      const line = this.tip.createDiv({ cls: "hd-table-card-topline" });
      this.appendRowContext(el, line);
      if (phText) line.createSpan({ cls: "hd-ph", text: phText });
    } else if (phText || entry.fromDictionary) {
      const head = this.tip.createDiv({ cls: "hd-head-row" });
      if (entry.fromDictionary) {
        const titleEl = head.createDiv({ cls: "hd-headword" });
        appendMorphemeHeadword(titleEl, entry.displayWord || entry.word || "", decompText);
        titleEl.createSpan({ cls: "hd-dict-badge", text: typeof entry.fromDictionary === "string" ? entry.fromDictionary : "词典" });
      }
      if (phText) head.createDiv({ cls: "hd-ph", text: phText });
    }
    // Library tables already show the definition beside the headword.
    if (meaning && meaning.trim() && !(isRow && el.closest(".hd-context-card"))) {
      // 渲染层: 文章原文卡片里的语境义项排到最前; 所有卡片都不再高亮 ==...== (源码不变)。
      // 短语不标紫色首词(.hd-sense-lead), 保持正常文字显示。
      const shown = annotation ? meaning : frontContextSense(meaning);
      this.renderMeaning(shown, annotation?.reference ? null : annotation, false, !entry.isPhrase);
    }
    if (annotation?.reference) this.renderSenseReference(annotation, path);
    if (decompParts.length) {
      // 记忆锚点与中文释义同属中文部分，不加分割线
      appendInline(this.tip.createDiv({ cls: "hd-decomp hd-anchor" }), decompParts.join("<br>"));
    }
    this.appendSynonyms(entry.syn);
    if (enBlock) {
      const ordered = !annotation && meaning ? frontContextEnglish(meaning, enBlock, entry.examples || "") : { en: enBlock, examples: entry.examples || "", marked: [] };
      this.renderEnglishBlock(ordered.en, this.tip, annotation?.reference ? null : annotation?.gloss, ordered.examples, ordered.marked);
    }
    if (el.matches("tr.hd-row")) this.appendQuestionTypes(el);
    if (!this.tip.textContent.trim()) return this.hide();
    if (!isRow) {
      this.activeEntry = entry;
      this.appendEntrySources(entry, path);
      this.highlightReadingOccurrence(el, path, occurrence, this.siblingPhraseNodes(el, path, entry, context));
    }
    this.tip.show();
    this.position(el, anchor);
  }

  // 分段短语（如 `<u>point to</u> it <u>as</u>` 对应 `point to AAA as BBB`）：
  // 悬停其中一段时，把同一句子里指向同一词条的其他 `<u>` 也一并高亮。
  siblingPhraseNodes(el, path, entry, context) {
    if (!el?.matches?.("u") || !entry?.isPhrase || !context) return [];
    const block = el.closest?.("p, li, blockquote, .cm-line") || el.parentElement;
    if (!block?.querySelectorAll) return [];
    const sameEntry = (other) => other === entry || (
      Boolean(other) && Boolean(entry.word)
      && other.word === entry.word
      && (other.chunk || "") === (entry.chunk || "")
    );
    const extras = [];
    for (const sib of block.querySelectorAll("u")) {
      if (sib === el) continue;
      if (sib.closest?.("table, pre, code, .internal-embed")) continue;
      if (!sib.textContent?.trim()) continue;
      const sibCtx = sentenceAround(sib);
      if (sibCtx !== context) continue;
      if (sameEntry(this.lookup(sib.textContent, path, sibCtx, true))) extras.push(sib);
    }
    return extras;
  }

  // 同义词: 来自表格「同义词」列, `n. a, b<br>v. c, d` 每个词性一行, 词典没有的词该格为空, 不显示。
  appendSynonyms(syn) {
    if (!syn || !syn.trim()) return;
    const items = syn.split(/<br\s*\/?>/i).map((s) => s.trim()).filter(Boolean);
    if (!items.length) return;
    const box = this.tip.createDiv({ cls: "hd-synonyms" });
    for (const text of items) {
      const m = text.match(/^([a-z]+\.)\s+(.*)$/);
      const line = box.createDiv({ cls: "hd-syn-line" });
      if (m) line.createSpan({ cls: "hd-syn-pos", text: m[1] });
      line.createSpan({ cls: "hd-syn-words", text: m ? m[2] : text });
    }
  }

  // Vocabulary cards span the full table; other table cards keep their two-column width.
  position(el, anchor) {
    let target = anchor || this.activeCell || (el && el.matches("tr") ? el.cells[0] : el) || this.activeEl;
    if (!target) return;

    let row = el && el.matches("tr.hd-row") ? el : (target.closest ? target.closest("tr") : null);
    const pad = 4;

    if (this.tip.querySelector(".hd-slot-card")) {
      const r = target.getBoundingClientRect();
      const gap = 4;
      const edge = 8;
      this.tip.style.width = "max-content";
      this.tip.style.maxWidth = `${Math.min(360, window.innerWidth - edge * 2)}px`;
      this.tip.style.top = `${r.bottom + gap}px`;
      this.tip.style.maxHeight = "";
      this.tip.style.overflowY = "visible";
      const w = this.tip.offsetWidth || 0;
      const left = Math.max(edge, Math.min(r.left, window.innerWidth - w - edge));
      this.tip.style.left = `${left}px`;
      return;
    }

    if (row && row.cells.length >= 2) {
      const cell1 = row.cells[0];
      // 第二列可能是隐藏的音标列: 取第一个可见的非词头格。
      const cell2 = Array.from(row.cells).slice(1).find(cell => !cell.classList.contains("hd-hidden-col")) || cell1;
      const r1 = cell1.getBoundingClientRect();
      const r2 = cell2.getBoundingClientRect();
      const tableRect = row.closest(".hd-decomp-table, .hd-context-card, .hd-writing-example-table")?.getBoundingClientRect();
      const rawLeft = tableRect ? tableRect.left : r1.left;
      const rawWidth = tableRect ? tableRect.width : r2.right - r1.left;
      const maxWidth = window.innerWidth ? Math.max(0, window.innerWidth - pad * 2) : rawWidth;
      const width = maxWidth > 0 ? Math.min(rawWidth, maxWidth) : rawWidth;
      const left = window.innerWidth
        ? Math.max(pad, Math.min(rawLeft, Math.max(pad, window.innerWidth - width - pad)))
        : rawLeft;

      this.tip.style.width = `${width}px`;
      this.tip.style.maxWidth = `${width}px`;
      this.tip.style.left = `${left}px`;

      this.placeBelow(Math.max(r1.bottom, r2.bottom), pad);
    } else {
      // In-article highlights (or non-table elements)
      const container = target.closest(".markdown-rendered, .cm-content, .markdown-preview-view") || target.parentElement;
      const cr = container ? container.getBoundingClientRect() : null;
      const r = target.getBoundingClientRect();
      const pad = 4;

      let left = r.left;
      let width = 0;

      if (cr) {
        left = cr.left;
        width = cr.width;
      } else {
        width = Math.min(window.innerWidth - 32, 720);
        left = Math.max(pad, (window.innerWidth - width) / 2);
      }

      this.tip.style.width = `${width}px`;
      this.tip.style.maxWidth = `${width}px`;
      this.tip.style.left = `${left}px`;

      this.placeBelow(r.bottom, pad);
    }
  }

  // Always tightly below the anchor (0px gap), never flipped above or shifted
  // over it; when the viewport bottom is too close, the card scrolls instead.
  placeBelow(top, pad) {
    this.tip.style.top = `${top}px`;
    this.tip.style.maxHeight = `${Math.max(0, window.innerHeight - top - pad)}px`;
    this.tip.style.overflowY = "auto";
  }

  // 对错标记的卡片: 在 ✅/❌ 正上方, 留 10px 间距, 宽度与正文列一致; 上方空间不够时卡片内部滚动。
  positionAbove(el) {
    const pad = 4;
    const container = el.closest(".markdown-rendered, .cm-content, .markdown-preview-view") || el.parentElement;
    const cr = container ? container.getBoundingClientRect() : null;
    const r = el.getBoundingClientRect();
    let left, width;
    if (cr) { left = cr.left; width = cr.width; }
    else { width = Math.min(window.innerWidth - 32, 720); left = Math.max(pad, (window.innerWidth - width) / 2); }
    this.tip.style.width = `${width}px`;
    this.tip.style.maxWidth = `${width}px`;
    this.tip.style.left = `${left}px`;
    const gap = 10;
    const room = Math.max(0, r.top - pad - gap);
    this.tip.style.maxHeight = `${room}px`;
    this.tip.style.overflowY = "auto";
    const height = Math.min(this.tip.offsetHeight, room);
    this.tip.style.top = `${r.top - gap - height}px`;
  }

  // 写作卡槽表: 悬停行时以卡片展示隐藏的「例句」列, 并将例句中对应第一列短语的加粗/高亮片段标为高亮。
  showWritingExample(row, anchor) {
    const table = row.closest("table");
    const headers = Array.from(table?.querySelector("thead tr, tr")?.cells || [], headerText);
    const exCol = headers.indexOf("例句");
    const exCell = exCol >= 0 ? row.cells[exCol] : null;
    const md = exCell ? cellMarkdown(exCell).trim() : "";
    if (!md) return this.hide();
    this.tip.empty();
    const card = this.tip.createDiv({ cls: "hd-writing-example-card" });
    const lines = md.split(/<br\s*\/?>/i).map((s) => s.trim()).filter(Boolean);
    lines.forEach((line, idx) => {
      const p = card.createDiv({ cls: "hd-writing-example-line" });
      if (idx > 0) p.classList.add("hd-writing-example-sep");
      let bold = false;
      let mark = false;
      for (const part of line.split(/(\*\*|==)/)) {
        if (part === "**") bold = !bold;
        else if (part === "==") mark = !mark;
        else if (part) {
          if (bold || mark) p.createSpan({ cls: "hd-writing-ex-hl", text: part });
          else p.appendText(part);
        }
      }
    });
    this.tip.show();
    this.position(row, anchor);
  }

  // 写作范例卡槽: 悬停仅显示该片段的卡槽名与句法成分（紧凑浮层，不展开表格条目）。
  showSlot(el, anchor, slotName, slotRole) {
    this.tip.empty();
    const card = this.tip.createDiv({ cls: "hd-slot-card" });
    const head = card.createDiv({ cls: "hd-slot-head" });
    head.createSpan({ cls: "hd-slot-name", text: slotName });
    if (slotRole) head.createSpan({ cls: "hd-slot-role", text: slotRole });
    this.highlightReadingOccurrence(el, this.fileFor(el)?.path || "", null);
    this.tip.show();
    this.position(el, anchor);
  }

  // 题目里的同义改写: 悬停显示原文表达（多个以 / 分隔, 每条后的【反】表示反义对立）。
  showParaphrase(el, anchor, text) {
    const phrases = text.split(/\s+\/\s+/).map(p => p.trim()).filter(Boolean);
    if (!phrases.length) return this.hide();
    this.tip.empty();
    const box = this.tip.createDiv({ cls: "hd-meaning hd-para-body" });
    phrases.forEach((phrase, i) => {
      if (i) box.createEl("br");
      const negated = phrase.includes("【反】");
      box.appendText((negated ? "（反）" : "") + phrase.replace(/【反】/g, "").trim());
    });
    this.highlightReadingOccurrence(el, this.fileFor(el)?.path || "", null);
    this.tip.show();
    this.position(el, anchor);
  }

  // 离开词条后留一小段时间让鼠标移到卡片上; 期间进入卡片或回到词条就取消, 否则收起。
  scheduleHide(delay = 0) {
    // 离开即消失: 默认不留延迟, 直接收起。
    if (delay <= 0) return this.hide();
    if (this.hideTimer) return;
    this.hideTimer = setTimeout(() => { this.hideTimer = null; this.hide(); }, delay);
  }

  cancelHide() {
    clearTimeout(this.hideTimer);
    this.hideTimer = null;
  }

  hide() {
    this.cancelHide();
    this.hoverToken++;
    this.stopListeningHover();
    this.clearReadingHighlight();
    this.activeEl = null;
    this.activeCell = null;
    this.activeEntry = null;
    this.tip.hide();
  }

  stopListeningHover() {
    if (this.listeningHoverAudio) this.tableSound?.stopCurrentAudio("listening-hover");
    this.listeningHoverAudio = false;
  }
}

module.exports = { TooltipMethods, sentenceAround };

},
"hd/morpheme": function (module, exports, require) {
// 与 memory-cards 一致的词根词缀切分与深浅交替逻辑:
// 只依据「记忆」区已有的构词拆解完整拼回单词, 不从拼写猜测词根。

const LINK_ONLY_RE = /连接(?:元音|字母|成分)|双写/;
const LINK_MEANING_RE = /连接(?:元音|字母|成分)|双写|所有格|复数/;
const isConnector = ({ word, meaning }) => !word || /词:/.test(meaning || "") || LINK_MEANING_RE.test(meaning || "") || /→/.test(word);
const isDashed = ({ word }) => word.startsWith("-") || word.endsWith("-");

function rootForms(word) {
  const expand = (form) => {
    const m = form.match(/\(\p{Script=Latin}+\)/u);
    if (!m) return /^\p{Script=Latin}+$/u.test(form) ? [form.toLowerCase()] : [];
    return ["", m[0].slice(1, -1)].flatMap((value) =>
      expand(form.slice(0, m.index) + value + form.slice(m.index + m[0].length))
    );
  };
  return [...new Set(String(word || "").split(/[,/]/).flatMap((form) => expand(form.trim().replace(/^-+|-+$/g, ""))))];
}

/** 最后一组外层括号才是释义, 保留 my(o) 等词根自带的可选字母。 */
function memoryPart(part) {
  let depth = 0;
  if (part.endsWith(")")) {
    for (let i = part.length - 1; i >= 0; i--) {
      if (part[i] === ")") depth++;
      if (part[i] === "(" && --depth === 0) {
        return { word: part.slice(0, i).trim(), meaning: part.slice(i + 1, -1) };
      }
    }
  }
  return { word: part, meaning: "" };
}

function splitParts(line) {
  const parts = [];
  let depth = 0;
  let cur = "";
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === "(") depth++;
    if (ch === ")") depth = Math.max(0, depth - 1);
    cur += ch;
    if (ch === ")" && depth === 0 && /^\s*(?:,|$)/.test(line.slice(i + 1))
        && !/^[a-z]+$/i.test(memoryPart(cur.trim()).meaning)) {
      parts.push(cur.replace(/^[,\s]+/, "").trim());
      cur = "";
    }
  }
  const rest = cur.replace(/^[,\s]+/, "").trim();
  if (rest) parts.push(rest);
  return parts;
}

function memoryParts(line) {
  const parts = /^[A-Za-z(\-]/.test(line) && line.includes("(") ? splitParts(line) : null;
  const ok = (p) => /\(.*\)$/.test(p) || /^-?[a-z]{1,3}-?$/.test(p);
  return parts && parts.every(ok) && parts.some((p) => p.includes("(")) ? parts : null;
}

function splitMemory(text = "") {
  const decomposition = [];
  const lines = String(text || "").replace(/<br\s*\/?>/gi, "\n").split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  for (const line of lines) {
    const bare = line.replace(/\*\*|==/g, "").trim();
    if (memoryParts(bare)) decomposition.push(bare);
  }
  return decomposition;
}

function pickRoots(parts) {
  if (parts.length === 1 && !isDashed(parts[0])) return [null];
  return parts.map((part) => (isConnector(part) || isDashed(part) || /-/.test(part.word) || !rootForms(part.word).length
    ? null
    : { word: part.word, meaning: part.meaning || "", kind: "root" }));
}

function partCandidates(forms, isLast) {
  const out = [];
  const seen = new Set();
  const add = (form, cost) => {
    if (!form || seen.has(form)) return;
    seen.add(form);
    out.push({ form, cost });
  };
  for (const form of forms) add(form, 0);
  if (!isLast) {
    for (const form of forms) {
      if (form.length >= 2 && form.endsWith("e")) add(form.slice(0, -1), 1);
      if (form.length >= 3 && form.endsWith("le")) add(form.slice(0, -2), 1);
      if (form.length >= 2 && form.endsWith("y")) {
        add(form.slice(0, -1) + "i", 1);
        add(form.slice(0, -1), 1);
      }
      if (form.length >= 2 && /[bcdfglmnprstz]$/.test(form)) add(form + form.slice(-1), 1);
    }
  }
  return out;
}

function alignParts(word, parts) {
  const lower = String(word || "").toLowerCase();
  const rawOptions = parts.map((part) => rootForms(part.word.split("→").pop().replace(/^-+|-+$/g, "")));
  const options = rawOptions.map((forms, i) => partCandidates(forms, i === parts.length - 1));
  let best = null;
  let bestCost = Infinity;

  const walk = (i, offset, spans, cost) => {
    if (cost >= bestCost) return;
    while (offset < lower.length && /[\s\-’']/.test(lower[offset])) offset++;
    if (i === parts.length) {
      if (offset === lower.length) {
        best = spans;
        bestCost = cost;
      } else if (offset === lower.length - 1 && lower[offset] === "e" && cost + 1 < bestCost) {
        best = spans;
        bestCost = cost + 1;
      }
      return;
    }
    const nextForms = i < parts.length - 1 ? options[i + 1] : null;
    for (const { form, cost: stepCost } of options[i]) {
      if (lower.startsWith(form, offset)) {
        walk(i + 1, offset + form.length, [...spans, { start: offset, end: offset + form.length }], cost + stepCost);
      }
      if (nextForms && form.length >= 2 && lower.startsWith(form.slice(0, -1), offset)) {
        const shared = form.slice(-1);
        if (nextForms.some((nf) => nf.form.startsWith(shared))) {
          walk(i + 1, offset + form.length - 1, [...spans, { start: offset, end: offset + form.length - 1 }], cost + stepCost + 2);
        }
      }
    }
  };
  walk(0, 0, [], 0);
  return best;
}

function resolveMorphemeRanges(word, decompText) {
  if (!word || !decompText) return [];
  const lines = splitMemory(decompText);
  for (const line of lines) {
    const parts = splitParts(line).map(memoryPart);
    if (parts.length <= 1) continue;
    const matched = pickRoots(parts);
    const spans = alignParts(word, parts);
    if (!spans) continue;
    const ranges = [];
    for (let i = 0; i < spans.length; i++) {
      const span = spans[i];
      const root = matched[i];
      let end = span.end;
      let next = i + 1;
      if (root) {
        const forms = rootForms(root.word);
        for (let j = i + 1; j < parts.length && LINK_MEANING_RE.test(parts[j].meaning || ""); j++) {
          const combined = word.slice(span.start, spans[j].end).toLowerCase();
          if (!forms.some((form) => form.startsWith(combined))) break;
          if (forms.includes(combined)) { end = spans[j].end; next = j + 1; }
        }
      }
      const part = parts[i];
      const kind = LINK_ONLY_RE.test(part.meaning || "") ? "link"
        : part.word.startsWith("-") ? "suffix"
        : part.word.endsWith("-") ? "prefix"
        : LINK_MEANING_RE.test(part.meaning || "") ? "link"
        : "root";
      ranges.push({ start: span.start, end, kind });
      i = next - 1;
    }
    return ranges;
  }
  return [];
}

function selectRanges(rootRanges, wordLength) {
  let end = 0;
  return (rootRanges || []).filter((range) => {
    const ok = range.start >= end && range.end <= wordLength && range.end > range.start;
    if (ok) end = range.end;
    return ok;
  });
}

/**
 * 把单词按构词成分切分成深浅交替的片段。
 * 连续紧邻的成分归为一组: 以第一个词根(kind === "root")为深色基准向左右交替 (无词根时以首段为基准)。
 */
function morphemeSegments(word, decompText) {
  const text = String(word || "");
  if (!text) return [];
  const ranges = selectRanges(resolveMorphemeRanges(text, decompText), text.length);
  if (!ranges.length) return [{ text, isPart: false, isAlt: false }];
  const segments = [];
  let offset = 0;
  for (let i = 0; i < ranges.length;) {
    if (ranges[i].start > offset) {
      segments.push({ text: text.slice(offset, ranges[i].start), isPart: false, isAlt: false });
    }
    let j = i + 1;
    while (j < ranges.length && ranges[j].start === ranges[j - 1].end) j++;
    let anchor = i;
    for (let k = i; k < j; k++) {
      if (ranges[k].kind === "root") { anchor = k; break; }
    }
    for (let k = i; k < j; k++) {
      segments.push({
        text: text.slice(ranges[k].start, ranges[k].end),
        isPart: true,
        isAlt: Math.abs(k - anchor) % 2 === 1,
        kind: ranges[k].kind,
      });
    }
    offset = ranges[j - 1].end;
    i = j;
  }
  if (offset < text.length) {
    segments.push({ text: text.slice(offset), isPart: false, isAlt: false });
  }
  return segments;
}

function appendMorphemeHeadword(parent, word, decompText) {
  const segments = morphemeSegments(word, decompText);
  if (segments.length === 1 && !segments[0].isPart) {
    parent.appendText(segments[0].text);
    return;
  }
  for (const seg of segments) {
    if (seg.isPart) {
      parent.createSpan({ cls: seg.isAlt ? "hd-word-part is-alt" : "hd-word-part", text: seg.text });
    } else {
      parent.appendText(seg.text);
    }
  }
}

module.exports = { resolveMorphemeRanges, morphemeSegments, appendMorphemeHeadword };

},
"hd/features/readingAudio": function (module, exports, require) {
const { findAudioFilePath } = require("../../audio/lookup");
const { readingNotePath } = require("../reading");
const { articleModule } = require("../../shared/notes");

// 阅读原文里鼠标移到高亮词上时朗读该词（规范原形音频，取本篇音频目录）。
// 移到别的高亮词立即切换，移开立即停止；缺失音频直接跳过。
class ReadingAudioMethods {
  hoverReadingAudio(target) {
    const el = target.closest(".hd-reading-word");
    if (el === this.readingAudioEl) return;
    this.readingAudioEl = el;
    this.stopReadingAudio();
    if (!el) return;
    const file = this.fileFor(el);
    if (!file || !readingNotePath(file.path)) return;
    const occurrence = this.readingOccurrence(el, file.path);
    // 无注释时先查本篇词条, 用词头找音频(pupils → pupil.mp3)。
    const entry = occurrence?.annotation ? null : this.lookup(occurrence?.text || el.textContent || "", file.path);
    const word = occurrence?.annotation?.word || entry?.word || occurrence?.text;
    // 先取本篇音频目录; 单词已归口词库时, 再取词条所在笔记的镜像音频目录。
    let path = word && findAudioFilePath(this.app, word, file);
    if (word && !path && occurrence?.annotation) {
      const entry = this.lookupAnnotation(occurrence.annotation, file.path);
      if (entry?.path) path = findAudioFilePath(this.app, word, { path: entry.path });
    }
    const setting = `${articleModule(file.path) || "reading"}HoverAudio`;
    if (!path || !this.tableSound?.settings?.[setting]) return;
    this.readingAudioOn = true;
    this.tableSound.stopCurrentAudio();
    void this.tableSound.playResolvedAudio(el, { label: word, paths: [path], word }, { silent: true, owner: "reading-hover" });
  }

  stopReadingAudio() {
    if (this.readingAudioOn) this.tableSound?.stopCurrentAudio("reading-hover");
    this.readingAudioOn = false;
  }
}

module.exports = { ReadingAudioMethods };

},
"audio/lookup": function (module, exports, require) {
const { AUDIO_ROOT, AUDIO_SUBDIR, VAULT_PREFIX } = require("./constants");
const { PHONEME_ALIASES, toSlug } = require("./extract");

// 跨平台目录清单缓存（iOS 无 Node fs，用 vault.adapter.list 列出被 excludedFiles 隐藏的 mp3）
const dirListingCache = new Map();
const dirListingPending = new Map();

async function ensureDirListed(app, dir) {
  if (!app || !app.vault || !app.vault.adapter || !dir) return;
  if (dirListingCache.has(dir)) return;
  if (dirListingPending.has(dir)) return dirListingPending.get(dir);
  const task = (async () => {
    const set = new Set();
    try {
      const adapter = app.vault.adapter;
      if (typeof adapter.exists === "function" && typeof adapter.list === "function" && await adapter.exists(dir)) {
        const listed = await adapter.list(dir);
        for (const f of (listed && listed.files) || []) {
          set.add(String(f).normalize("NFC").toLowerCase());
        }
      }
    } catch (e) {}
    dirListingCache.set(dir, set);
    dirListingPending.delete(dir);
  })();
  dirListingPending.set(dir, task);
  return task;
}

async function ensureArticleAudioDirsListed(app, contextFile = null) {
  const dirs = getArticleAudioDirectories(app, contextFile);
  if (!dirs.length) return;
  await Promise.all(dirs.map((d) => ensureDirListed(app, d)));
}

function vaultPathExists(app, vaultPath) {
  if (!app || !app.vault || !vaultPath) return false;
  if (app.vault.getAbstractFileByPath(vaultPath)) return true;

  const slash = vaultPath.lastIndexOf("/");
  const dir = slash > 0 ? vaultPath.slice(0, slash) : "";
  const listed = dir ? dirListingCache.get(dir) : null;
  const normKey = vaultPath.normalize("NFC").toLowerCase();
  if (listed && listed.has(normKey)) return true;

  // MP3 files are deliberately excluded from the file explorer, so they do
  // not appear in Vault.getFiles(). Use the desktop adapter as a fallback
  // (also catches newly sliced/generated mp3s after dirListingCache was populated).
  try {
    const adapter = app.vault.adapter;
    if (!adapter || typeof adapter.getFullPath !== "function") return false;
    if (require("fs").existsSync(adapter.getFullPath(vaultPath))) {
      if (listed) listed.add(normKey);
      return true;
    }
    return false;
  } catch (e) {
    return false;
  }
}

// 「源目录 => 音频目录」逐行映射
// 返回当前文章的音频目录：音频根目录 + 笔记完整相对路径，与文档目录 1:1 一致。
//   02. word/a. 雅思词汇真经/03-动物保护.md
// ➔ 20. resource/02. word/a. 雅思词汇真经/03-动物保护/audio/
function getArticleAudioDirectories(app, contextFile = null) {
  const activeFile = contextFile || (app && app.workspace && app.workspace.getActiveFile
    ? app.workspace.getActiveFile()
    : null);
  const activePath = typeof activeFile === "string" ? activeFile : (activeFile && activeFile.path ? activeFile.path : "");
  if (!activePath.toLowerCase().endsWith(".md")) return [];

  const hasPrefix = activePath.startsWith(VAULT_PREFIX);
  const articleRelPath = (hasPrefix ? activePath.slice(VAULT_PREFIX.length) : activePath).replace(/\.md$/i, "");
  if (!articleRelPath) return [];

  const articlePaths = [articleRelPath];
  // Reading notes may carry the Cambridge/test tag in the filename while
  // their audio directory was generated from the clean article title, e.g.
  // `Roman shipbuilding and navigation (C16-Test 3-Passage 1).md` →
  // `Roman shipbuilding and navigation/`. Keep the exact path first, then
  // try the clean reading-title variant without weakening article isolation.
  if (articleRelPath.startsWith("06. reading/") || articleRelPath.startsWith("11. passages/") || articleRelPath.startsWith("10. practice/reading/")) {
    const cleanArticlePath = articleRelPath.replace(/\s+\([^/]*\)$/, "");
    if (cleanArticlePath !== articleRelPath) articlePaths.push(cleanArticlePath);
  }

  // 外层总库固定在 a. language/20. resource/ 下查找；若传入的是不含前缀的相对路径（如听力来源），也优先尝试带 VAULT_PREFIX。
  return [...new Set(articlePaths.flatMap((path) => hasPrefix
    ? [`${VAULT_PREFIX}${AUDIO_ROOT}/${path}/${AUDIO_SUBDIR}`]
    : [`${VAULT_PREFIX}${AUDIO_ROOT}/${path}/${AUDIO_SUBDIR}`, `${AUDIO_ROOT}/${path}/${AUDIO_SUBDIR}`]))];
}

function findAudioFilePath(app, targetWord, contextFile = null) {
  if (!targetWord) return null;

  // 没有活动的 .md 笔记就没有「这篇文章的音频目录」可言。
  // 按文章级隔离的约定，此时宁可报缺失，也不跨文章去捞同名音频。
  const articleAudioDirs = getArticleAudioDirectories(app, contextFile);
  if (!articleAudioDirs.length) return null;

  const exactSlug = toSlug(targetWord);
  const exactSlugNoPunct = targetWord.toLowerCase().trim()
    .replace(/[*_~`#'’`]/g, "")
    .replace(/\s+/g, "_")
    .replace(/[^\w\-]/g, "_")
    .replace(/_+/g, "_")
    .replace(/^_|_$/g, "");

  const slugs = [exactSlug, exactSlugNoPunct];
  if (exactSlug.includes("_s_") || exactSlug.endsWith("_s")) {
    slugs.push(
      exactSlug.replace(/_s_/g, "_someone_s_").replace(/_s$/g, "_someone_s"),
      exactSlugNoPunct.replace(/_s_/g, "_someone_s_").replace(/_s$/g, "_someone_s")
    );
  }

  const articleCandidates = [...new Set(
    articleAudioDirs.flatMap((dir) =>
      slugs.flatMap((slug) => [
        `${dir}/${slug}.mp3`,
        `${dir}/${slug}.wav`,
        `${dir}/chunk_${slug}.mp3`,
        `${dir}/chunk_${slug}.wav`,
        `${dir}/cs_${slug}.mp3`,
        `${dir}/cs_${slug}.wav`,
        `${dir}/cs_chunk_${slug}.mp3`,
        `${dir}/cs_chunk_${slug}.wav`,
      ])
    )
  )];
  for (const candidate of articleCandidates) {
    if (vaultPathExists(app, candidate)) return candidate;
  }
  return null;
}

function findPhonemeAudioPath(app, phoneme, contextFile = null) {
  if (!phoneme) return null;
  const pClean = phoneme.trim().replace(/:/g, "ː");
  const aliases = PHONEME_ALIASES.get(pClean) || [pClean];
  if (!aliases.includes(pClean)) aliases.unshift(pClean);

  const articleAudioDirs = getArticleAudioDirectories(app, contextFile);
  const adapter = app && app.vault ? app.vault.adapter : null;
  const fs = require("fs");

  const searchSubDirs = [
    "",
    "01. 元音",
    "02. 辅音",
    "音标/01. 元音",
    "音标/02. 辅音",
    "音标"
  ];

  // 1. 优先在当前文章的音频目录及其子目录下查找（如 20. resource/01. base/a.phonemes/audio/）
  if (articleAudioDirs && articleAudioDirs.length && adapter) {
    try {
      for (const articleAudioDir of articleAudioDirs) {
        for (const sub of searchSubDirs) {
          const vaultDir = sub ? `${articleAudioDir}/${sub}` : articleAudioDir;
          const fullDir = adapter.getFullPath(vaultDir);
          if (!fs.existsSync(fullDir)) continue;
          const names = fs.readdirSync(fullDir);
          for (const name of names) {
            if (!name.toLowerCase().endsWith(".mp3")) continue;
            const basename = name.slice(0, -4);
            const pure = basename.replace(/^\d+[\.\-_\s]+/, "").trim();
            if (pure === pClean || aliases.includes(pure) || aliases.includes(pure.toLowerCase())) {
              return `${vaultDir}/${name}`;
            }
          }
        }
      }
    } catch (e) {}
  }

  // 自然拼读只使用本篇已同步的录音，缺失时不跨文章借用。
  if (articleAudioDirs.some((dir) => /\/01\. base\/[deno]\.phonics[^/]*\/audio$/i.test(`/${dir}`))) return null;

  // 2. 音标为全库公共基础音库：在当前文章未找到时，回退到全局音标目录
  if (adapter) {
    try {
      const globalPhonemeDirs = [
        `${VAULT_PREFIX}${AUDIO_ROOT}/01. base/k.元音与辅音/${AUDIO_SUBDIR}`,
        `${AUDIO_ROOT}/01. base/k.元音与辅音/${AUDIO_SUBDIR}`,
        `${VAULT_PREFIX}${AUDIO_ROOT}/01. base/a.phonemes/${AUDIO_SUBDIR}`,
        `${AUDIO_ROOT}/01. base/a.phonemes/${AUDIO_SUBDIR}`,
        "00. base/音标/01. 元音",
        "00. base/音标/02. 辅音",
        "00. base/音标"
      ];
      for (const gDir of globalPhonemeDirs) {
        const fullDir = adapter.getFullPath(gDir);
        if (!fs.existsSync(fullDir)) continue;
        const names = fs.readdirSync(fullDir);
        for (const name of names) {
          if (!name.toLowerCase().endsWith(".mp3")) continue;
          const basename = name.slice(0, -4);
          const pure = basename.replace(/^\d+[\.\-_\s]+/, "").trim();
          if (pure === pClean || aliases.includes(pure) || aliases.includes(pure.toLowerCase())) {
            return `${gDir}/${name}`;
          }
        }
      }
    } catch (e) {}
  }

  const files = getAudioFileIndex(app);

  // 3. 兜底：从文件索引中查找
  if (files && files.length) {
    for (let i = 0; i < files.length; i++) {
      const f = files[i];
      if (f.extension === "mp3" && (f.path.includes("/01. base/k.元音与辅音/") || f.path.includes("/01. base/a.phonemes/") || f.path.includes("/音标/"))) {
        const b = f.basename;
        const bPure = b.replace(/^\d+[\.\-\_\s]+/, "").trim();
        if (bPure === pClean || aliases.includes(b) || aliases.includes(bPure) || aliases.includes(bPure.toLowerCase())) {
          return f.path;
        }
      }
    }
  }

  return null;
}

// 音频索引缓存：库内有两万多个 mp3，每次点击都重扫全库并逐个 toLowerCase()
// 会造成明显启动延迟。这里只在库结构变化时重建一次。
let audioFileIndexCache = null;

function getAudioFileIndex(app) {
  if (audioFileIndexCache) return audioFileIndexCache;
  const entries = [];
  const all = app.vault.getFiles();
  for (let i = 0; i < all.length; i++) {
    const f = all[i];
    if (!f.path.startsWith(VAULT_PREFIX)) continue;
    if (f.extension !== "mp3" && f.extension !== "wav") continue;
    entries.push({
      path: f.path,
      extension: f.extension,
      basename: f.basename,
      base: f.basename.toLowerCase(),  // 预先小写，避免每次查找重复分配字符串
    });
  }
  audioFileIndexCache = entries;
  return entries;
}

function invalidateAudioFileIndex() {
  audioFileIndexCache = null;
  dirListingCache.clear();
  dirListingPending.clear();
}

function findSentenceAudioPath(app, sentenceText, contextFile = null) {
  if (!sentenceText) return null;

  const articleAudioDirs = getArticleAudioDirectories(app, contextFile);
  if (!articleAudioDirs.length) return null;

  const sSlug = toSlug(sentenceText);
  const articleCandidates = articleAudioDirs.flatMap((dir) => [
    `${dir}/cs_${sSlug}.mp3`,
    `${dir}/${sSlug}.mp3`,
  ]);
  for (const candidate of articleCandidates) {
    if (vaultPathExists(app, candidate)) return candidate;
  }
  return null;
}

function findChunkAudioPath(app, chunkText, targetWord, contextFile = null) {
  if (!chunkText && !targetWord) return null;

  const articleAudioDirs = getArticleAudioDirectories(app, contextFile);
  if (!articleAudioDirs.length) return null;

  const rawTexts = [chunkText, targetWord].filter(Boolean);
  const slugs = [];
  for (const t of rawTexts) {
    const s = toSlug(t);
    if (!s) continue;
    slugs.push(s);
    if (s.includes("_s_") || s.endsWith("_s")) {
      slugs.push(s.replace(/_s_/g, "_someone_s_").replace(/_s$/g, "_someone_s"));
    }
  }

  const articleCandidates = [...new Set(
    articleAudioDirs.flatMap((dir) =>
      slugs.flatMap((sSlug) => [
        `${dir}/chunk_${sSlug}.mp3`,
        `${dir}/chunk_${sSlug}.wav`,
        `${dir}/cs_chunk_${sSlug}.mp3`,
        `${dir}/cs_chunk_${sSlug}.wav`,
        `${dir}/${sSlug}.mp3`,
        `${dir}/${sSlug}.wav`,
        `${dir}/cs_${sSlug}.mp3`,
        `${dir}/cs_${sSlug}.wav`,
      ])
    )
  )];
  for (const candidate of articleCandidates) {
    if (vaultPathExists(app, candidate)) return candidate;
  }
  return null;
}

module.exports = { vaultPathExists, ensureArticleAudioDirsListed, getArticleAudioDirectories, findAudioFilePath, findPhonemeAudioPath, getAudioFileIndex, invalidateAudioFileIndex, findSentenceAudioPath, findChunkAudioPath };

},
"audio/constants": function (module, exports, require) {
const WORD_COL_CLASS = "td-word-col";

const HEADPHONES_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 14h3a2 2 0 0 1 2 2v3a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-7a9 9 0 0 1 18 0v7a2 2 0 0 1-2 2h-1a2 2 0 0 1-2-2v-3a2 2 0 0 1 2-2h3"/></svg>`;

// 1. 白名单表头配置 (严格精准匹配，仅当表头完全匹配下列名称时才挂载对应类型音频)
// 音频列白名单：类型是固定的有限集合，因此按「类型 → 列名数组」组织，
// 而不是让 44 个列名各写一行等号。
const AUDIO_COLUMN_TYPES = ["auto", "word", "chunk", "phoneme", "phonetic", "sentence"];

const DEFAULT_AUDIO_COLUMNS = {
  // 自适应：无论填音标、单词还是句子都自动识别
  auto: ["音频", "读音", "朗读", "播放", "发音", "Audio", "audio"],
  // 单词单字标准发音
  word: ["单词", "音义词块", "单词短语", "词块", "原声词块", "核心表达",
         "核心词", "词汇", "生词", "答案", "答案词", "Word", "word"],
  // 听力短语切片
  chunk: ["短语", "意群", "听力短语", "语块", "Chunk", "chunk"],
  // 音标与辅音发音
  phoneme: ["清音", "浊音", "清辅音", "浊辅音"],
  phonetic: ["音标", "Phonetic", "phonetic"],
  // 整句原声
  sentence: ["原句", "句子", "例句", "整句", "Sentence", "sentence"],
};

// 2. 排除黑名单配置 (命中的路径或表头坚决不挂载耳机)
const DEFAULT_EXCLUDE_RULES = {
  pathKeywords: [],

  // 表头黑名单：只要表格包含以下列名，整表判定为纯文本分析，不挂载耳机
  headerKeywords: [
    "同义改写",
    "改写机制",
  ],

  // 解释说明列黑名单：包含这些关键词的列，坚决不挂载耳机
  columnExcludeKeywords: [
    "技巧",
    "要领",
    "方法",
    "说明",
    "解释",
    "规则",
    "接触面",
    "器官",
    "动作",
    "滑动",
    "起点",
    "释义",
    "拆解",
    "英意",
    "备注",
  ],
};

// 插件自己插进单元格的节点。任何「读正文」或「清理插件痕迹」的地方都用这一份，
// 漏掉一个就会让指纹或变更检测把自家节点当成正文。
const PLUGIN_CHROME_SELECTOR = ".audio-playback-btn";

const PLUGIN_OWNED_SELECTOR = PLUGIN_CHROME_SELECTOR;

// ==================== 库结构常量 ====================
// 这三个值描述的是「库的形状」，不是用户偏好：只有重构整个目录结构时才会变，
// 而那种改动本来就要连带改代码。暴露成可编辑设置反而是脚枪——
// 前缀少个斜杠就整条音频链路静默失效，面板不会给任何提示。
const VAULT_PREFIX = "a. language/";            // 笔记所在的库内子目录（含结尾斜杠）

const AUDIO_ROOT = "20. resource";              // 资源根目录：<根>/<笔记路径>/audio/ 与笔记路径 1:1 镜像
const AUDIO_SUBDIR = "audio";                   // 笔记文件夹内的音频类型子目录

// ==================== 正在播放高亮的抗重渲染定位 ====================
// Live Preview / 阅读视图会在编辑、滚动时整块重建表格 DOM。
// 只握着 <td> 节点引用的话，重建后手里的引用变成游离节点，
// 浅绿色的「正在播放」高亮就凭空消失（音频还在响）。
// 因此额外记一份「内容根 + 表格序号 + 行号 + 列号 + 文本指纹」的坐标，
// 重建后据此找回新节点并把高亮补回去。
const PLAYING_CELL_CLASS = "audio-is-playing";

const PAUSED_CELL_CLASS = "audio-is-paused";

module.exports = { WORD_COL_CLASS, HEADPHONES_SVG, AUDIO_COLUMN_TYPES, DEFAULT_AUDIO_COLUMNS, DEFAULT_EXCLUDE_RULES, PLUGIN_CHROME_SELECTOR, PLUGIN_OWNED_SELECTOR, VAULT_PREFIX, AUDIO_ROOT, AUDIO_SUBDIR, PLAYING_CELL_CLASS, PAUSED_CELL_CLASS };

},
"audio/extract": function (module, exports, require) {
const { PLUGIN_CHROME_SELECTOR } = require("./constants");
const { getDefinitionContentRoot } = require("./dom");

function extractTargetWord(cell) {
  if (!cell) return "";
  // 从内容根克隆，而不是整个 <td>：单元格进入编辑态后，Obsidian 会在同一个 <td> 里
  // 同时留下渲染副本和可编辑副本，直接读 td 会把正文读成两遍。
  const contentRoot = getDefinitionContentRoot(cell) || cell;
  let clone = contentRoot.cloneNode ? contentRoot.cloneNode(true) : null;
  if (clone) {
    // 单词表显示短语时 .hd-slot-display 只是显示层, 词头仍是 .hd-slot-source 里的原文。
    const btns = clone.querySelectorAll(`${PLUGIN_CHROME_SELECTOR}, .hd-slot-display`);
    for (let i = 0; i < btns.length; i++) btns[i].remove();
  }
  let text = clone ? (clone.innerHTML || clone.textContent || "") : (contentRoot.innerHTML || contentRoot.textContent || "");
  text = text.replace(/[🎧🔊]/g, " ");
  // 开头的 <br> 只为和多行的邻格对齐，词头是第一个非空行。
  text = text.replace(/^(?:\s*<br\s*\/?>)+/i, "").split(/<br\s*\/?>/i)[0];
  text = text.replace(/&[#\w]+;/g, " ");
  text = text.replace(/<[^>]+>/g, " ");
  text = text.split(/[\n\r]/)[0];
  // 词头后的括注一律是词形或同义说明，不属于词头本身：
  //   "**dinghies** (单数 dinghy)" / "**cleansed** (原形 cleanse)" / "**expenses** (travel expenses)"
  // 旧实现把括号内容拼接到词头之后，生成 "dinghies dinghy" 这类根本不存在的
  // 文件名，导致这类词条的音频永远查不到。整段丢弃。
  text = text.replace(/\([^)]*\)/g, " ");
  text = text.split(/[\u4e00-\u9fa5]/)[0];
  text = text.split(/\b(n|v|vb|adj|adv|prep|conj|pron|art|num|int|vi|vt)\.\s*/i)[0];
  text = text.replace(/[\*=_~`#]/g, "").trim();
  return text;
}

function toSlug(str) {
  if (!str) return "";
  return str
    // 先折叠重音符号，否则 é / ñ 会被后面的 [^\w\-] 整个吞掉，
    // 生成 saut / ni_o 这类既对不上原词、也无法反查的文件名。
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase().trim()
    .replace(/[*=_~`#]/g, "")
    .replace(/['’`]/g, "_")
    .replace(/\s+/g, "_")
    .replace(/[^\w\-]/g, "_")
    .replace(/_+/g, "_")
    .replace(/^_|_$/g, "");
}

const PHONEME_ALIASES = new Map([
  ["iː", ["iː", "i_long", "i:"]],
  ["i:", ["iː", "i_long", "i:"]],
  ["ɪ", ["ɪ", "i_short", "i"]],
  ["ʊ", ["ʊ", "u_short", "u"]],
  ["uː", ["uː", "u_long", "u:"]],
  ["u:", ["uː", "u_long", "u:"]],
  ["e", ["e"]],
  ["ə", ["ə", "schwa"]],
  ["ɜː", ["ɜː", "ɜ:", "er_long", "3:", "3_long"]],
  ["ɜ:", ["ɜː", "ɜ:", "er_long", "3:", "3_long"]],
  ["ɔː", ["ɔː", "ɔ:", "o_long"]],
  ["ɔ:", ["ɔː", "ɔ:", "o_long"]],
  ["æ", ["æ", "ae"]],
  ["ʌ", ["ʌ", "wedge", "caret"]],
  ["ɑː", ["ɑː", "ɑ:", "a_long"]],
  ["ɑ:", ["ɑː", "ɑ:", "a_long"]],
  ["ɒ", ["ɒ", "short_o"]],
  // 双元音 (8)
  ["eɪ", ["eɪ", "ei"]],
  ["ei", ["eɪ", "ei"]],
  ["aɪ", ["aɪ", "ai"]],
  ["ai", ["aɪ", "ai"]],
  ["ɔɪ", ["ɔɪ", "oi"]],
  ["oi", ["ɔɪ", "oi"]],
  ["aʊ", ["aʊ", "au"]],
  ["au", ["aʊ", "au"]],
  ["əʊ", ["əʊ", "ou", "eu"]],
  ["ou", ["əʊ", "ou", "eu"]],
  ["ʊə", ["ʊə", "uə", "ua"]],
  ["uə", ["ʊə", "uə", "ua"]],
  ["eə", ["eə", "ea", "air"]],
  ["ea", ["eə", "ea", "air"]],
  ["ɪə", ["ɪə", "iə", "ia", "ear"]],
  ["iə", ["ɪə", "iə", "ia", "ear"]],
  // 辅音
  ["p", ["p"]], ["b", ["b"]], ["t", ["t"]], ["d", ["d"]],
  ["k", ["k"]], ["g", ["g", "ɡ"]], ["ɡ", ["g", "ɡ"]], ["f", ["f"]], ["v", ["v"]],
  ["s", ["s"]], ["z", ["z"]], ["m", ["m"]], ["n", ["n"]],
  ["ŋ", ["ŋ", "eng", "ng"]],
  ["h", ["h"]], ["l", ["l"]], ["ɫ", ["ɫ", "dark_l"]], ["r", ["r"]], ["w", ["w"]], ["j", ["j"]],
  ["tʃ", ["tʃ", "tch", "tf", "ch"]],
  ["tf", ["tʃ", "tch", "tf", "ch"]],
  ["dʒ", ["dʒ", "d3", "dz3", "dj"]],
  ["d3", ["dʒ", "d3", "dz3", "dj"]],
  ["θ", ["θ", "theta", "th", "th_voiceless"]],
  ["ð", ["ð", "eth", "dh", "th_voiced"]],
  ["ʃ", ["ʃ", "esh", "sh"]],
  ["ʒ", ["ʒ", "ezh", "zh", "j_voiced"]],
  ["ts", ["ts"]],
  ["dz", ["dz"]],
  ["tr", ["tr"]],
  ["dr", ["dr"]],
]);

function isKnownPhoneme(p) {
  if (!p) return false;
  const pClean = p.trim().replace(/:/g, "ː");
  return PHONEME_ALIASES.has(pClean);
}

function isPurePhonemeCell(cell) {
  if (!cell) return false;
  // 从内容根克隆，而不是整个 <td>：单元格进入编辑态后，Obsidian 会在同一个 <td> 里
  // 同时留下渲染副本和可编辑副本，直接读 td 会把正文读成两遍。
  const contentRoot = getDefinitionContentRoot(cell) || cell;
  let clone = contentRoot.cloneNode ? contentRoot.cloneNode(true) : null;
  if (clone) {
    const btns = clone.querySelectorAll(PLUGIN_CHROME_SELECTOR);
    for (let i = 0; i < btns.length; i++) btns[i].remove();
  }
  let text = clone ? (clone.innerHTML || clone.textContent || "") : (contentRoot.innerHTML || contentRoot.textContent || "");
  text = text.replace(/[🎧🔊]/g, "").trim();
  text = text.split(/<br\s*\/?>/i)[0].trim();
  text = text.replace(/&[#\w]+;/g, " ");
  text = text.replace(/<[^>]+>/g, " ");
  if (!text.trim()) return false;

  // 1. 纯音标格绝对不允许包含任何汉字（排除说明性文字与例句）
  if (/[\u4e00-\u9fa5]/.test(text)) return false;

  // 2. 去除 Markdown 粗体/斜体以及音标常见斜线与中括号
  const clean = text.replace(/[\*_~`#\[\]\/]/g, "").trim().replace(/:/g, "ː");
  if (!clean || clean.length > 8) return false;

  return isKnownPhoneme(clean);
}

function extractAllTargetPhonemes(cell, allowClusters = false) {
  if (!cell) return [];
  // 从内容根克隆，而不是整个 <td>：单元格进入编辑态后，Obsidian 会在同一个 <td> 里
  // 同时留下渲染副本和可编辑副本，直接读 td 会把正文读成两遍。
  const contentRoot = getDefinitionContentRoot(cell) || cell;
  let clone = contentRoot.cloneNode ? contentRoot.cloneNode(true) : null;
  if (clone) {
    const btns = clone.querySelectorAll(PLUGIN_CHROME_SELECTOR);
    for (let i = 0; i < btns.length; i++) btns[i].remove();
  }
  let text = clone ? (clone.innerHTML || clone.textContent || "") : (contentRoot.innerHTML || contentRoot.textContent || "");
  text = text.replace(/[🎧🔊]/g, " ");
  // 音标格开头的换行用于与邻列对齐，不是音标内容的结束。
  text = text.replace(/^(?:\s*<br\s*\/?>)+/i, "").split(/<br\s*\/?>/i)[0];
  text = text.replace(/&[#\w]+;/g, " ");
  text = text.replace(/<[^>]+>/g, " ").trim();

  const results = [];
  // 1. 优先提取所有 // 包含的音标片段: /.../
  const regex = /\/([^\/]+)\//g;
  let match;
  while ((match = regex.exec(text)) !== null) {
    const rawP = match[1].trim().replace(/:/g, "ː");
    if (isKnownPhoneme(rawP) || (allowClusters && /^[pbtdkgfvszmnŋhlrwjθðʃʒ]{2,4}$/.test(rawP))) {
      results.push(rawP);
    } else {
      const parts = rawP.split(/[\s,，、]+/).map(s => s.trim().replace(/:/g, "ː")).filter(Boolean);
      for (const part of parts) {
        if (isKnownPhoneme(part)) {
          results.push(part);
        }
      }
    }
  }

  // 2. 如果没有 /.../ 格式，尝试按换行或分隔符拆分纯文本
  if (results.length === 0) {
    const lines = text.split(/[\n\r,，、]+/).map(s => s.replace(/[\*_~`#\[\]\/]/g, "").trim().replace(/:/g, "ː")).filter(Boolean);
    for (const line of lines) {
      if (isKnownPhoneme(line)) {
        results.push(line);
      }
    }
  }

  return results;
}

function extractTargetPhoneme(cell) {
  const list = extractAllTargetPhonemes(cell);
  return list.length > 0 ? list[0] : "";
}

function extractTargetSentence(cell) {
  if (!cell) return "";
  // 从内容根克隆，而不是整个 <td>：单元格进入编辑态后，Obsidian 会在同一个 <td> 里
  // 同时留下渲染副本和可编辑副本，直接读 td 会把正文读成两遍。
  const contentRoot = getDefinitionContentRoot(cell) || cell;
  let clone = contentRoot.cloneNode ? contentRoot.cloneNode(true) : null;
  if (clone) {
    const btns = clone.querySelectorAll(PLUGIN_CHROME_SELECTOR);
    for (let i = 0; i < btns.length; i++) btns[i].remove();
  }
  let text = clone ? (clone.innerHTML || clone.textContent || "") : (contentRoot.innerHTML || contentRoot.textContent || "");
  text = text.replace(/[🎧🔊]/g, " ");
  // 阅读笔记的短语格以 <br> 开头（`<br>例句<br>(判断题)<br>`），取第一段非空内容，
  // 否则读到空串，耳机只念短语、不接短语原声。
  const segments = text.split(/<br\s*\/?>/i);
  text = segments.find((seg) => seg.replace(/<[^>]+>|&[#\w]+;/g, "").trim()) || "";
  text = text.replace(/&[#\w]+;/g, " ");
  // Inline emphasis can split a hyphenated word; removing it must not add spaces.
  text = text.replace(/<\/?(?:strong|b|em|i|mark|span|s|del|code)\b[^>]*>/gi, "");
  text = text.replace(/<[^>]+>/g, " ");
  text = text.replace(/[*_~`#]/g, " ");
  text = text.replace(/[\u4e00-\u9fa5]/g, " ");
  text = text.replace(/^[.\s]+|[.\s]+$/g, "");
  text = text.replace(/\s+/g, " ");
  return text.trim();
}

module.exports = { extractTargetWord, toSlug, PHONEME_ALIASES, isKnownPhoneme, isPurePhonemeCell, extractAllTargetPhonemes, extractTargetPhoneme, extractTargetSentence };

},
"audio/dom": function (module, exports, require) {
const { isChunkHeader } = require("../shared/headers");
const { setIcon } = require("obsidian");
const { HEADPHONES_SVG, PLUGIN_OWNED_SELECTOR } = require("./constants");

function createAudioBtn(titleText, onClickHandler) {
  const btn = document.createElement("span");
  btn.className = "audio-playback-btn";
  try {
    if (typeof setIcon === "function") {
      setIcon(btn, "headphones");
    } else {
      btn.innerHTML = HEADPHONES_SVG;
    }
  } catch (e) {
    btn.innerHTML = HEADPHONES_SVG;
  }
  for (const type of ["pointerdown", "mousedown"]) {
    btn.addEventListener(type, (e) => {
      if (e.button !== undefined && e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
    });
  }
  btn.addEventListener("click", (e) => {
    if (e.button !== undefined && e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    onClickHandler();
  });
  return btn;
}

function getAudioBindingText(cell) {
  if (!cell) return "";
  const content = cell.querySelector(":scope > .table-cell-wrapper") || cell;
  return (content.textContent || "").replace(/\s+/g, " ").trim();
}

function fastStringHash(value) {
  let hash = 2166136261;
  for (let index = 0; index < value.length; index++) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(36);
}

// 短语列的原声接在单词列的播放队列后面，所以要先按列的音频类型把两者配起来。
// 听力表的表头是「短语 | 音义词块」，单词列认不出文字里的“单词”二字，
// 因此配对只看白名单判出的音频类型，不看表头字面。
function pairChunkColumnWithWord(colTypes) {
  const wordColIndex = Array.isArray(colTypes) ? colTypes.indexOf("word") : -1;
  // 没有单词列的表（例如纯短语切片表）保留短语自己的耳机，否则整表哑掉。
  const chunkColIndex = wordColIndex === -1 ? -1 : colTypes.indexOf("chunk");
  return { wordColIndex, chunkColIndex };
}

function getAudioBindingKey(cell, type, context) {
  const wordText = context && context.wordCell ? getAudioBindingText(context.wordCell) : "";
  // 单词格会接着播本行短语原声，所以短语文字变了也必须重新绑定，
  // 否则旧闭包会一直指向上一段切片。
  const chunkText = context && context.chunkCell ? getAudioBindingText(context.chunkCell) : "";
  return fastStringHash(
    `${type}\u241f${getAudioBindingText(cell)}\u241f${wordText}\u241f${chunkText}`
  );
}

// 与 hd/dom.js 的 headerText 相同: 选中整列时表头会多出一个编辑器副本, 只读原始 wrapper。
function normalizeHeaderText(headerCell) {
  if (!headerCell) return "";
  const wrapper = headerCell.querySelector(":scope > .table-cell-wrapper");
  return ((wrapper || headerCell).textContent || "")
    .replace(/[\*_~`#]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

// 词条列表头的第三种写法：以「短语」收尾。
// 题目短语 / 原文通用短语 / 原文语境短语 / 逻辑短语的「短语」都算，
// 它们和词书的「单词」列是同一种东西——词头 + 释义，同样挂耳机。
// 必须是收尾而不是包含：规则文档里的「典型短语与功能示例」「短语动词」
// 是讲解列和分组名，不是词条列，一旦放行整列会平白多出耳机。
function isPhraseHeaderText(text) {
  return /短语$/.test(text);
}

function getDefinitionContentRoot(cell) {
  if (!cell) return null;
  // 调用方也可能传进纯文本桩（单元测试）或文本节点，没有 querySelector，原样返回。
  if (typeof cell.querySelector !== "function") return cell;
  return cell.querySelector(":scope > .table-cell-wrapper") || cell;
}

function isPluginOwnedNode(node) {
  if (!node) return false;
  const element = node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement;
  if (!element || typeof element.closest !== "function") return false;
  // 连「插件节点的子节点」一起认：setIcon 是往自家 span 里换 <svg>，那也会作为
  // 新增节点报上来。只认自身的话，每换一次图标就白跑一轮整表更新。
  return Boolean(element.closest(PLUGIN_OWNED_SELECTOR));
}

// 该回调在滚动时每帧同步执行，必须保持廉价：不展开数组、命中即短路。
function mutationHasExternalDomChange(mutation) {
  if (mutation.target && mutation.target._hdJustSorted) return false;
  for (const node of mutation.addedNodes) {
    if (!isPluginOwnedNode(node)) return true;
  }
  for (const node of mutation.removedNodes) {
    if (!isPluginOwnedNode(node)) return true;
  }
  return false;
}

function collectTablesFromNode(node, contentRoot, tables) {
  if (!node || node.nodeType !== Node.ELEMENT_NODE) return;
  const element = node;
  // 已脱离文档的节点（如被移除的行）无需扫描，其影响由仍在文档中的 target 覆盖。
  if (!contentRoot.contains(element)) return;
  // 节点本身就在某个表格内时，直接归位，省掉一次全子树 querySelectorAll。
  const parentTable = element.closest("table");
  if (parentTable) {
    tables.add(parentTable);
    return;
  }
  for (const table of element.querySelectorAll("table")) tables.add(table);
}

function collectChangedTables(mutations, contentRoot) {
  const tables = new Set();
  for (const mutation of mutations) {
    collectTablesFromNode(mutation.target, contentRoot, tables);
    for (const node of mutation.addedNodes) collectTablesFromNode(node, contentRoot, tables);
    // removedNodes 已脱离文档，contains() 必为 false，遍历它们纯属浪费。
  }
  return tables;
}

function getDataRows(table) {
  const tbodyRows = table.querySelectorAll("tbody tr");
  if (tbodyRows && tbodyRows.length > 0) {
    return Array.from(tbodyRows);
  }
  const allRows = Array.from(table.querySelectorAll("tr"));
  return allRows.length > 1 ? allRows.slice(1) : [];
}

function getContentRootOfNode(node) {
  if (!node || !node.closest) return null;
  return node.closest(".markdown-source-view.is-live-preview, .markdown-preview-view");
}

// 词汇表表头: 同时含「短语」与「拆解」。
function isVocabularyHeaderRow(row) {
  if (!row) return false;
  const names = Array.from(row.querySelectorAll("th, td")).map((h) => (h.textContent || "").replace(/[\*_~`#]/g, "").trim());
  return (names.includes("短语") || names.some(isChunkHeader)) && names.some((n) => /拆解|英意/.test(n));
}

module.exports = { createAudioBtn, getAudioBindingText, fastStringHash, pairChunkColumnWithWord, getAudioBindingKey, normalizeHeaderText, isPhraseHeaderText, getDefinitionContentRoot, isPluginOwnedNode, mutationHasExternalDomChange, collectTablesFromNode, collectChangedTables, getDataRows, getContentRootOfNode, isVocabularyHeaderRow };

},
"hd/features/highlightVisibility": function (module, exports, require) {
const { readingNotePath, questionBlanks } = require("../reading");
const { articleHighlightSetting, articleModule, isInScope } = require("../../shared/notes");
const { orderHeaderActions } = require("./scoreSort");

// 「原文展示高亮」「题目展示高亮」: 听力、阅读各两个开关。开启时持续显示, 关闭时仅悬停显示。
// 悬浮卡片与朗读照常工作, 其他笔记不受影响。
const HIDDEN_CLASS = "hd-highlight-hidden";
const QUESTION_SHOWN_CLASS = "hd-question-shown";

class HighlightVisibilityMethods {
  setupHighlightVisibility() {
    const { workspace } = this.app;
    this.registerEvent(workspace.on("active-leaf-change", () => this.syncHighlightVisibility()));
    this.registerEvent(workspace.on("layout-change", () => this.syncHighlightVisibility()));
    this.registerEvent(workspace.on("highlight-decompose:settings", () => this.refreshHighlightSettings()));
    workspace.onLayoutReady(() => this.syncHighlightVisibility());
    if (typeof this.addCommand === "function") {
      this.addCommand({
        id: "toggle-article-highlights",
        name: "显示 / 隐藏原文高亮",
        checkCallback: (checking) => {
          const path = workspace.getActiveFile?.()?.path || "";
          if (!isInScope(path) || !articleHighlightSetting(path) || !this.tableSound?.settings) return false;
          if (!checking) this.toggleArticleHighlights(path);
          return true;
        },
      });
    }
    this.setupHighlightToggleButton();
  }

  // 「# 原文」标题后的开关: 点击切换本篇所属模块的「隐藏原文高亮」。
  toggleArticleHighlights(path) {
    const key = articleHighlightSetting(path);
    const ts = this.tableSound;
    if (!key || !ts?.settings) return;
    ts.settings[key] = !ts.settings[key];
    void ts.saveSettings();
  }

  paintHighlightToggle(btn) {
    const hidden = Boolean(this.tableSound?.settings?.[articleHighlightSetting(btn.dataset.hdPath)]);
    btn.classList.toggle("is-off", hidden);
    require("obsidian").setIcon(btn, hidden ? "eye-off" : "eye");
    btn.setAttribute("aria-label", hidden ? "显示原文高亮" : "隐藏原文高亮");
  }

  makeHighlightToggle(path) {
    const btn = document.createElement("span");
    btn.className = "hd-hl-toggle";
    btn.dataset.hdPath = path;
    this.paintHighlightToggle(btn);
    btn.addEventListener("mousedown", e => e.preventDefault());
    btn.addEventListener("click", e => { e.preventDefault(); e.stopPropagation(); this.toggleArticleHighlights(path); });
    return btn;
  }

  setupHighlightToggleButton() {}

  // 开关变化后让已打开的编辑器重算装饰, 并刷新显示。
  refreshHighlightSettings() {
    this.highlightRevision = (this.highlightRevision || 0) + 1;
    for (const leaf of this.app.workspace.getLeavesOfType("markdown")) {
      leaf.view?.editor?.cm?.dispatch({});
    }
    for (const btn of document.querySelectorAll(".hd-hl-toggle")) this.paintHighlightToggle(btn);
    this.syncHighlightVisibility();
  }

  syncHighlightVisibility() {
    const settings = this.tableSound?.settings;
    for (const leaf of this.app.workspace.getLeavesOfType("markdown")) {
      const el = leaf.view?.containerEl;
      if (!el) continue;
      const path = leaf.view.file?.path || "";
      const inScope = isInScope(path);
      const hidden = inScope && Boolean(settings?.[articleHighlightSetting(path)]);
      el.classList.toggle(HIDDEN_CLASS, hidden);
      // 闭眼隐藏时保留未入库/无解释的纯高亮(hd-plain-highlight), 方便标注时识别待入库项。
      el.classList.toggle("hd-hide-unlisted-highlights", false);
      // 开关放进标签页标题栏的操作图标里, 与其他图标并排, 不随正文滚动。
      const view = leaf.view;
      if (!view.hdHlAction && typeof view.addAction === "function") {
        view.hdHlAction = view.addAction("eye", "隐藏原文高亮", () => this.toggleArticleHighlights(view.file?.path || ""));
        view.hdHlAction.addClass("hd-hl-action");
      }
      const act = view.hdHlAction;
      if (act) {
        const on = inScope && Boolean(articleHighlightSetting(path));
        act.toggleClass("hd-hl-action-hidden", !on);
        act.dataset.hdPath = path;
        require("obsidian").setIcon(act, hidden ? "eye-off" : "eye");
        act.setAttribute("aria-label", hidden ? "显示原文高亮" : "隐藏原文高亮");
        orderHeaderActions(view);
      }
      const questionShown = false;
      el.classList.toggle(QUESTION_SHOWN_CLASS, questionShown);
    }
  }
}

module.exports = { HighlightVisibilityMethods };

},
"hd/features/scoreSort": function (module, exports, require) {
const { setIcon } = require("obsidian");
const { sortTableByScore } = require("../columns");
const { isInScope, isPluginExcludedNote } = require("../../shared/notes");

const SCORE_SORT_ROOT = /(?:^|\/)(?:02\. word|03\. phrase|05\. listening|06\. reading|07\. writing|11\. passages|13\. movies)\//i;
const ICON_DEFAULT_ORDER = "list";
const ICON_SCORE_SORTED = "arrow-down-wide-narrow";

function mayHaveScoreTable(view, path) {
  if (!isInScope(path)) return false;
  if (SCORE_SORT_ROOT.test(path) || isPluginExcludedNote(path)) return true;
  return Boolean(view?.containerEl?.querySelector?.("table[data-hd-has-score]"));
}

// 锁定标题栏自定义按钮从左到右的顺序: 眼睛 → 排序 → 单词卡 (无论插件加载先后)。
function orderHeaderActions(view) {
  const eye = view?.hdHlAction;
  const sort = view?.hdScoreSortAction;
  const card = view?.mcCardAction;
  if (sort && card && sort.parentElement && card.parentElement === sort.parentElement
      && (sort.compareDocumentPosition(card) & Node.DOCUMENT_POSITION_PRECEDING)) {
    sort.parentElement.insertBefore(sort, card);
  }
  const next = (sort && sort.parentElement === eye?.parentElement ? sort : null)
    || (card && card.parentElement === eye?.parentElement ? card : null);
  if (eye && next && (eye.compareDocumentPosition(next) & Node.DOCUMENT_POSITION_PRECEDING)) {
    eye.parentElement.insertBefore(eye, next);
  }
}

class ScoreSortMethods {
  setupScoreSortAction() {
    const { workspace } = this.app;
    this.registerEvent(workspace.on("active-leaf-change", () => this.syncScoreSortActions()));
    this.registerEvent(workspace.on("layout-change", () => this.syncScoreSortActions()));
    this.registerEvent(workspace.on("file-open", () => this.syncScoreSortActions()));
    this.registerEvent(workspace.on("highlight-decompose:settings", () => this.syncScoreSortActions()));
    workspace.onLayoutReady(() => this.syncScoreSortActions());
  }

  toggleScoreSort() {
    const ts = this.tableSound;
    if (!ts?.settings) return;
    const enabled = !ts.settings.sortTablesByScore;
    ts.settings.sortTablesByScore = enabled;
    // 仅刷新按钮状态并对可见表格做最小行重排, 不重跑列隐藏/释义标注/音频重绑与全量重绘。
    this.syncScoreSortActions();
    this.applyScoreSortToVisibleTables(enabled);
    void ts.saveData(ts.settings);
  }

  applyScoreSortToVisibleTables(enabled) {
    const settings = this.tableSound?.settings || {};
    let needFullScan = false;
    for (const leaf of this.app.workspace.getLeavesOfType("markdown")) {
      const view = leaf.view;
      const path = view?.file?.path || "";
      if (!isInScope(path)) continue;
      if (!view.contentEl?.isConnected || (!view.contentEl.offsetWidth && !view.contentEl.offsetHeight)) continue;
      for (const table of view.containerEl.querySelectorAll("table")) {
        if (!table._hdMarkSig) { needFullScan = true; continue; }
        sortTableByScore(table, enabled);
        table._hdMarkSig = `${path}\0${settings.vocabColumn1 || ""}\0${settings.vocabColumn2 || ""}\0${settings.vocabColumn3 || ""}\0${enabled ? "1" : "0"}\0${table.rows?.length || 0}\0${table.rows?.[0]?.cells?.length || 0}`;
      }
    }
    if (needFullScan && this.scheduleTableScan) this.scheduleTableScan({ all: true });
  }

  syncScoreSortActions() {
    const enabled = Boolean(this.tableSound?.settings?.sortTablesByScore);
    const iconName = enabled ? ICON_SCORE_SORTED : ICON_DEFAULT_ORDER;
    for (const leaf of this.app.workspace.getLeavesOfType("markdown")) {
      const view = leaf.view;
      if (!view) continue;
      const path = view.file?.path || "";
      const visible = mayHaveScoreTable(view, path);
      if (!view.hdScoreSortAction && visible && typeof view.addAction === "function") {
        view.hdScoreSortAction = view.addAction(iconName, "按评分排序（5 → 0）", () => this.toggleScoreSort());
        view.hdScoreSortAction.addClass("hd-score-sort-action");
        view.hdScoreSortAction.dataset.hdSortIcon = iconName;
      }
      const act = view.hdScoreSortAction;
      if (!act) continue;
      orderHeaderActions(view);
      act.toggleClass("hd-score-sort-action-hidden", !visible);
      act.toggleClass("is-active", enabled);
      if (act.dataset.hdSortIcon !== iconName) {
        setIcon(act, iconName);
        act.dataset.hdSortIcon = iconName;
      }
      act.setAttribute("aria-label", enabled ? "已按评分排序（5 → 0），点击恢复默认顺序" : "默认顺序，点击按评分排序（5 → 0）");
    }
  }

  cleanupScoreSortActions() {
    for (const leaf of this.app.workspace.getLeavesOfType("markdown")) {
      const view = leaf.view;
      if (view?.hdScoreSortAction) {
        view.hdScoreSortAction.remove();
        delete view.hdScoreSortAction;
      }
    }
  }
}

module.exports = { ScoreSortMethods, mayHaveScoreTable, orderHeaderActions };

},
"hd/features/tableScoreEdit": function (module, exports, require) {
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

},
"hd/features/doubleClickHighlight": function (module, exports, require) {
const { Platform } = require("obsidian");
const { isScoreMeaningCell } = require("../../shared/headers");
const { isInScope } = require("../../shared/notes");

const MOBILE_GUARD_SKIP_SELECTOR = [
  "a",
  "button",
  "input",
  "textarea",
  "select",
  "summary",
  ".task-list-item-checkbox",
  ".audio-playback-btn",
  ".hd-tooltip",
  ".hd-mobile-hl-btn",
  ".collapse-indicator",
  ".copy-code-button",
  ".edit-block-button",
  ".metadata-container",
  ".frontmatter-container",
  ".cm-editor",
].join(", ");

function toElement(target) {
  return target?.nodeType === 1 ? target : target?.parentElement || null;
}

// 移动端阅读视图双击拦截状态机: 防止 Obsidian 移动端内置的「双击进编辑并弹键盘」,
// 同时保留单击/滚动/长按选字, 并在两次快速轻点时通知调用方执行高亮。
function createMobileReadingDoubleTapState(options = {}) {
  const moveLimit = options.moveLimit ?? 14;
  const maxTapDuration = options.maxTapDuration ?? 350;
  const doubleTapDelay = options.doubleTapDelay ?? 450;
  const doubleTapDistance = options.doubleTapDistance ?? 36;
  const passedTapGuardDelay = options.passedTapGuardDelay ?? 500;
  const swallowAfterMs = options.swallowAfterMs ?? 500;
  let active = null;
  let lastTap = null;
  let lastPassedTap = null;
  let swallowUntil = 0;
  let swallowPreview = null;

  return {
    start({ previewEl, x, y, time, target }) {
      if (active && !active.resolved && active.previewEl === previewEl && Math.abs(time - active.time) <= 80) return;
      swallowUntil = 0;
      swallowPreview = null;
      active = { previewEl, x, y, time, moved: false, target, resolved: false, blocked: false };
    },
    move({ x, y }) {
      if (!active || active.resolved) return;
      if (Math.hypot(x - active.x, y - active.y) > moveLimit) active.moved = true;
    },
    cancel() {
      active = null;
    },
    swallow(previewEl, time) {
      active = null;
      lastTap = null;
      swallowUntil = time + swallowAfterMs;
      swallowPreview = previewEl;
    },
    shouldSwallowFollowup(previewEl, time) {
      return Boolean(previewEl && swallowPreview === previewEl && time <= swallowUntil);
    },
    end({ previewEl, x, y, time, isTouchEnd = false }) {
      if (!active) {
        return { block: false, highlight: false, coords: null };
      }
      if (active.resolved) {
        const block = active.blocked;
        if (isTouchEnd) active = null;
        return { block, highlight: false, coords: null };
      }
      active.resolved = true;
      const isTap = !active.moved
        && active.previewEl === previewEl
        && Math.hypot(x - active.x, y - active.y) <= moveLimit
        && (time - active.time) <= maxTapDuration;
      if (!isTap) {
        lastTap = null;
        active.blocked = false;
        if (isTouchEnd) active = null;
        return { block: false, highlight: false, coords: null };
      }
      const isDoubleTap = Boolean(
        lastTap
        && lastTap.previewEl === previewEl
        && (time - lastTap.time) <= doubleTapDelay
        && Math.hypot(x - lastTap.x, y - lastTap.y) <= doubleTapDistance
      );
      if (isDoubleTap) {
        lastTap = null;
        swallowUntil = time + swallowAfterMs;
        swallowPreview = previewEl;
        active.blocked = true;
        if (isTouchEnd) active = null;
        return { block: true, highlight: true, coords: { x, y } };
      }
      // 3 连击时第 2 下已被拦截, 需同样吞掉同位置第 3 下, 避免 Obsidian 把第 1 下与第 3 下配成双击进编辑。
      const tooCloseToPassed = Boolean(
        !lastTap
        && lastPassedTap
        && lastPassedTap.previewEl === previewEl
        && (time - lastPassedTap.time) <= passedTapGuardDelay
        && Math.hypot(x - lastPassedTap.x, y - lastPassedTap.y) <= doubleTapDistance
      );
      if (tooCloseToPassed) {
        lastTap = { previewEl, x, y, time };
        swallowUntil = time + swallowAfterMs;
        swallowPreview = previewEl;
        active.blocked = true;
        if (isTouchEnd) active = null;
        return { block: true, highlight: false, coords: null };
      }
      lastTap = { previewEl, x, y, time };
      lastPassedTap = { previewEl, x, y, time };
      active.blocked = false;
      if (isTouchEnd) active = null;
      return { block: false, highlight: false, coords: null };
    },
  };
}

// 双击正文切换单词高亮 ==...==, 拖选多词切换短语下划线 <u>...</u>, 拖选单词添加 ==...==, 支持 <u>... ==word== ...</u> 嵌套。
function wordRange(text, offset) {
  for (const m of text.matchAll(/[A-Za-z]+(?:[’'-][A-Za-z]+)*/g)) {
    if (offset >= m.index && offset < m.index + m[0].length) return { from: m.index, to: m.index + m[0].length };
  }
  return null;
}
function isPhraseFragment(fragment) {
  const plain = fragment.replace(/==|\*\*|<\/?u>/g, '').trim();
  return /\s/.test(plain);
}
function highlightChange(text, range) {
  // 已在 ==...== 高亮内就保持原状; 处于 <u>...</u> 内部时仍允许给单词加 ==...==。
  const lineStart = text.lastIndexOf('\n', range.from - 1) + 1;
  if ((text.slice(lineStart, range.from).match(/==/g) || []).length % 2) return null;
  return { from: range.from, to: range.to, insert: `==${text.slice(range.from, range.to)}==` };
}
function toggleHighlightChange(text, range) {
  const lineStart = text.lastIndexOf('\n', range.from - 1) + 1;
  const lineEnd = text.indexOf('\n', range.from);
  const line = text.slice(lineStart, lineEnd < 0 ? text.length : lineEnd);
  // 1. 优先: 双击在 ==...== 单词内, 取消单词高亮(保留外层 <u>...</u>)。
  for (const match of line.matchAll(/==([^\n]*?)==/g)) {
    const from = lineStart + match.index;
    const to = from + match[0].length;
    if (range.from >= from + 2 && range.from < to - 2) {
      return { from, to, insert: match[1] };
    }
  }
  // 2. 其次: 双击在 <u>...</u> 短语内(非 ==...== 单词), 取消整个短语高亮(保留内部 ==...==)。
  for (const match of line.matchAll(/<u>([^\n]*?)<\/u>/g)) {
    const from = lineStart + match.index;
    const to = from + match[0].length;
    if (range.from >= from + 3 && range.from < to - 4) {
      return { from, to, insert: match[1] };
    }
  }
  return highlightChange(text, range);
}
function toggleUnderlineChange(text, range) {
  const lineStart = text.lastIndexOf('\n', range.from - 1) + 1;
  const lineEnd = text.indexOf('\n', range.from);
  const line = text.slice(lineStart, lineEnd < 0 ? text.length : lineEnd);
  // 若选区已位于某个 <u>...</u> 内部(含嵌套 ==...==), 则取消该 <u>...</u> 保留内部文字与高亮。
  for (const match of line.matchAll(/<u>([^\n]*?)<\/u>/g)) {
    const from = lineStart + match.index;
    const to = from + match[0].length;
    if (range.from >= from && range.to <= to) {
      return { from, to, insert: match[1] };
    }
  }
  let { from, to } = range;
  // 若选区起止刚好贴在已有 ==...== 的内侧, 自动外扩把 == 包进 <u>...</u>, 避免标签交叉。
  if (from >= lineStart + 2 && text.slice(from - 2, from) === '==' && ((text.slice(lineStart, from).match(/==/g) || []).length % 2 === 1)) {
    from -= 2;
  }
  const absLineEnd = lineEnd < 0 ? text.length : lineEnd;
  if (to + 2 <= absLineEnd && text.slice(to, to + 2) === '==' && ((text.slice(lineStart, to).match(/==/g) || []).length % 2 === 1)) {
    to += 2;
  }
  const slice = text.slice(from, to);
  if (/<\/?u>/.test(slice)) return null;
  if ((slice.match(/==/g) || []).length % 2) return null;
  return { from, to, insert: `<u>${slice}</u>` };
}
function selectionChanges(text, range) {
  const changes = [];
  let offset = range.from;
  for (const line of text.slice(range.from, range.to).split('\n')) {
    const lead = line.length - line.trimStart().length;
    const end = line.trimEnd().length;
    if (end > lead) {
      const sub = { from: offset + lead, to: offset + end };
      const fragment = text.slice(sub.from, sub.to);
      if (isPhraseFragment(fragment)) {
        const change = toggleUnderlineChange(text, sub);
        if (change) changes.push(change);
      } else if (!fragment.includes('==')) {
        const change = highlightChange(text, sub);
        if (change) changes.push(change);
      }
    }
    offset += line.length + 1;
  }
  return changes;
}
function pointInsideRange(range, event, pad = 0) {
  return [...range.getClientRects()].some(r =>
    event.clientX >= r.left - pad
    && event.clientX <= r.right + pad
    && event.clientY >= r.top - pad
    && event.clientY <= r.bottom + pad
  );
}

// 阅读视图的正文不包含高亮、加粗和下划线标记。保留每个可见字符的源码位置,
// 使口语母版中的 **加粗文字** 和 <u>短语下划线</u> 内的单词也能精准切换高亮。
function previewHighlightChanges(source, specs, selected = false) {
  const hidden = new Set();
  for (const pattern of [/==([^\n]*?)==/g, /\*\*(?=\S)([^\n]+?)\*\*/g]) {
    for (const match of source.matchAll(pattern)) {
      for (const i of [match.index, match.index + 1, match.index + match[0].length - 2, match.index + match[0].length - 1]) hidden.add(i);
    }
  }
  for (const match of source.matchAll(/<u>|<\/u>/g)) {
    for (let i = match.index; i < match.index + match[0].length; i++) hidden.add(i);
  }
  let plain = "";
  const offsets = [];
  for (let i = 0; i < source.length; i++) {
    if (hidden.has(i)) continue;
    plain += source[i];
    offsets.push(i);
  }
  const edits = [];
  for (const { visible, offset, length } of specs) {
    const start = plain.indexOf(visible);
    // 重复段落或渲染文字无法精确对应时保持源码不变。
    if (start < 0 || plain.indexOf(visible, start + 1) !== -1 || !length) return [];
    const from = offsets[start + offset];
    const to = offsets[start + offset + length - 1] + 1;
    if (!Number.isFinite(from) || !Number.isFinite(to)) return [];
    if (selected) edits.push(...selectionChanges(source, { from, to }));
    else {
      const edit = toggleHighlightChange(source, { from, to });
      if (edit) edits.push(edit);
    }
  }
  return edits;
}

class DoubleClickHighlightMethods {
  setupDoubleClickHighlight() {
    this.register(() => this.doubleClickScrollCleanup?.());
    const context = (event) => {
      const target = toElement(event.target);
      const el = target?.closest?.('.markdown-source-view, .markdown-preview-view');
      if (!el || target.closest('table, pre, code, a, button, input, textarea, .internal-embed, .cm-formatting, .cm-inline-code, .cm-hmd-codeblock')) return null;
      const leaf = this.app.workspace.getLeavesOfType('markdown').find(l => l.view.containerEl.contains(el));
      return leaf?.view.file && isInScope(leaf.view.file) ? { view: leaf.view, el } : null;
    };
    if (Platform.isMobile) this.setupMobileReadingDoubleTapGuard(context);
    let pendingSelection = null;
    this.registerDomEvent(document, 'mousedown', event => {
      pendingSelection = null;
      if (event.button !== 0 || event.detail !== 1 || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
      const ctx = context(event);
      if (!ctx) return;
      const cm = ctx.view.getMode() === 'source' && ctx.view.editor?.cm;
      let selected;
      if (cm) {
        const range = cm.state.selection.main;
        const pos = cm.posAtCoords({ x: event.clientX, y: event.clientY });
        if (range.empty || pos == null || pos < range.from || pos >= range.to) return;
        selected = { from: range.from, to: range.to };
      } else {
        const selection = ctx.el.ownerDocument.defaultView.getSelection();
        if (!selection?.rangeCount || selection.isCollapsed) return;
        const range = selection.getRangeAt(0);
        if (!ctx.el.contains(range.commonAncestorContainer) || !pointInsideRange(range, event)) return;
        selected = range.cloneRange();
      }
      event.preventDefault();
      event.stopPropagation();
      pendingSelection = { ctx, selected, x: event.clientX, y: event.clientY };
    }, true);
    this.registerDomEvent(document, 'mouseup', event => {
      const pending = pendingSelection;
      pendingSelection = null;
      if (!pending || event.button !== 0 || Math.hypot(event.clientX - pending.x, event.clientY - pending.y) > 4) return;
      event.preventDefault();
      event.stopPropagation();
      this.highlightDoubleClickedWord(event, pending.ctx, pending.selected).catch(error => console.error('[HighlightDecompose] Selection highlight failed', error));
    }, true);
    // detail>=2 的按下一律拦截: 连点第 3 次起浏览器/CodeMirror 会选中整个自然段。
    // 连续高亮再取消 = 4 连击, 偶数次(第 2、4 次…)按双击切换高亮, 奇数次(第 3、5 次…)只吞掉。
    let toggledAt = null;
    this.registerDomEvent(document, 'mousedown', event => {
      if (event.button !== 0 || event.detail < 2 || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey || !context(event)) return;
      event.preventDefault();
      event.stopPropagation();
      event.target.ownerDocument.defaultView.getSelection()?.removeAllRanges();
    }, true);
    this.registerDomEvent(document, 'click', event => {
      if (event.button !== 0 || event.detail < 4 || event.detail % 2 || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
      const ctx = context(event);
      if (!ctx) return;
      toggledAt = event.timeStamp;
      event.preventDefault();
      event.stopPropagation();
      this.highlightDoubleClickedWord(event, ctx).catch(error => console.error('[HighlightDecompose] Double click highlight failed', error));
    }, true);
    this.registerDomEvent(document, 'dblclick', event => {
      if (event.button !== 0 || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
      const ctx = context(event);
      if (!ctx) return;
      event.preventDefault();
      event.stopPropagation();
      // 同一次点击已由 click 处理(4 连击以上)时不重复切换。
      if (toggledAt !== null && event.timeStamp - toggledAt < 100) return;
      this.highlightDoubleClickedWord(event, ctx).catch(error => console.error('[HighlightDecompose] Double click highlight failed', error));
    }, true);
  }

  // 仅移动端阅读视图生效: 全局拦截 Obsidian 原生「双击进编辑并弹键盘」,
  // 作用域内正文支持双击高亮与选区高亮(兼顾 iOS 在点击前清空选区或吞掉选区内点击), 不影响桌面端与编辑模式。
  setupMobileReadingDoubleTapGuard(context) {
    const guard = createMobileReadingDoubleTapState();
    const SELECTION_GRACE_MS = 450;
    let pendingSelection = null;
    let savedSelection = null;
    let mobileHlBtn = null;

    const guardedPreview = (target) => {
      const el = toElement(target);
      if (!el) return null;
      const previewEl = el.closest?.('.markdown-preview-view');
      if (!previewEl || el.closest(MOBILE_GUARD_SKIP_SELECTOR)) return null;
      // 表格点读行与释义评分格已由 audio/plugin.js 与 tableScoreEdit.js 完整接管并防弹键盘, 不影响快速连点重播或连点评分。
      const td = el.closest?.('td');
      if (td && (
        td.hasAttribute('data-audio-bound')
        || td.closest('tr')?.querySelector('td[data-audio-bound]')
        || isScoreMeaningCell(td.closest('table'), td)
      )) return null;
      const leaf = this.app.workspace.getLeavesOfType('markdown').find(l => l.view.containerEl.contains(previewEl));
      if (!leaf || leaf.view.getMode?.() !== 'preview') return null;
      return { previewEl, view: leaf.view };
    };
    const blockEvent = (event) => {
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation();
    };
    const hideMobileHlBtn = () => {
      if (mobileHlBtn) mobileHlBtn.classList.remove('is-visible');
    };
    const ensureMobileHlBtn = () => {
      if (mobileHlBtn || typeof document?.createElement !== 'function' || !document.body) return mobileHlBtn;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'hd-mobile-hl-btn';
      btn.textContent = '高亮';
      const triggerHighlight = (event) => {
        blockEvent(event);
        const saved = savedSelection;
        savedSelection = null;
        pendingSelection = null;
        hideMobileHlBtn();
        if (!saved || saved.ctx.view.getMode?.() !== 'preview') return;
        guard.swallow(saved.previewEl, Date.now());
        this.hide?.();
        this.highlightDoubleClickedWord({ clientX: 0, clientY: 0 }, saved.ctx, saved.range)
          .catch(error => console.error('[HighlightDecompose] Mobile button selection highlight failed', error));
        saved.ctx.el.ownerDocument.defaultView?.getSelection()?.removeAllRanges();
      };
      // 按下按钮自身时阻止默认行为, 防止 iOS 先把选区清掉。
      this.registerDomEvent(btn, 'touchstart', (event) => { blockEvent(event); }, { passive: false });
      this.registerDomEvent(btn, 'touchend', triggerHighlight, { passive: false });
      this.registerDomEvent(btn, 'click', triggerHighlight);
      document.body.appendChild(btn);
      this.register(() => btn.remove());
      mobileHlBtn = btn;
      return btn;
    };
    const positionMobileHlBtn = (range) => {
      const btn = ensureMobileHlBtn();
      if (!btn || !range) return;
      const rawRects = typeof range.getClientRects === 'function' ? [...range.getClientRects()] : [];
      const rects = rawRects.filter(r => r.width > 0 || r.height > 0);
      if (!rects.length && typeof range.getBoundingClientRect === 'function') {
        const b = range.getBoundingClientRect();
        if (b && (b.width > 0 || b.height > 0)) rects.push(b);
      }
      if (!rects.length) { hideMobileHlBtn(); return; }
      let minTop = Infinity;
      let maxBottom = -Infinity;
      let sumLeft = Infinity;
      let sumRight = -Infinity;
      for (const r of rects) {
        if (r.top < minTop) minTop = r.top;
        if (r.bottom > maxBottom) maxBottom = r.bottom;
        if (r.left < sumLeft) sumLeft = r.left;
        if (r.right > sumRight) sumRight = r.right;
      }
      const last = rects[rects.length - 1];
      const anchorX = rects.length === 1 ? (last.left + last.right) / 2 : (sumLeft + sumRight) / 2;
      btn.classList.add('is-visible');
      const bw = btn.offsetWidth || 56;
      const bh = btn.offsetHeight || 30;
      const vw = window.innerWidth || 390;
      const vh = window.innerHeight || 844;
      const left = Math.max(12, Math.min(vw - bw - 12, Math.round(anchorX - bw / 2)));
      let top = Math.round(maxBottom + 14);
      if (top + bh > vh - 24) top = Math.max(12, Math.round(minTop - bh - 14));
      btn.style.left = `${left}px`;
      btn.style.top = `${top}px`;
    };
    const syncSavedSelection = () => {
      const selection = document.defaultView?.getSelection?.() || window.getSelection?.();
      if (!selection?.rangeCount || selection.isCollapsed) {
        if (savedSelection && !savedSelection.clearedAt) savedSelection.clearedAt = Date.now();
        hideMobileHlBtn();
        return;
      }
      const range = selection.getRangeAt(0);
      if (!range.toString().trim()) {
        if (savedSelection && !savedSelection.clearedAt) savedSelection.clearedAt = Date.now();
        hideMobileHlBtn();
        return;
      }
      const commonEl = toElement(range.commonAncestorContainer);
      const hit = guardedPreview(commonEl);
      const ctx = hit && context({ target: commonEl });
      if (!hit || !ctx || ctx.view.getMode?.() !== 'preview' || !ctx.el.contains(range.commonAncestorContainer)) {
        savedSelection = null;
        hideMobileHlBtn();
        return;
      }
      savedSelection = {
        previewEl: hit.previewEl,
        ctx,
        range: range.cloneRange(),
        startContainer: range.startContainer,
        startOffset: range.startOffset,
        endContainer: range.endContainer,
        endOffset: range.endOffset,
        updatedAt: Date.now(),
        clearedAt: 0,
      };
      positionMobileHlBtn(savedSelection.range);
    };
    const matchingSavedSelection = (previewEl, x, y, now) => {
      if (!savedSelection || savedSelection.previewEl !== previewEl) return null;
      if (savedSelection.clearedAt && (now - savedSelection.clearedAt) > SELECTION_GRACE_MS) return null;
      if (!pointInsideRange(savedSelection.range, { clientX: x, clientY: y }, 10)) return null;
      return savedSelection;
    };
    this.registerDomEvent(document, 'selectionchange', syncSavedSelection);
    this.registerDomEvent(window, 'scroll', () => {
      if (savedSelection && !savedSelection.clearedAt) positionMobileHlBtn(savedSelection.range);
      else hideMobileHlBtn();
    }, { capture: true, passive: true });
    if (this.app?.workspace?.on) {
      this.registerEvent(this.app.workspace.on('active-leaf-change', () => { savedSelection = null; hideMobileHlBtn(); }));
      this.registerEvent(this.app.workspace.on('file-open', () => { savedSelection = null; hideMobileHlBtn(); }));
    }

    // iOS 在点击选区时可能先触发 selectionchange 清空选区再派发 pointerdown/touchstart,
    // 优先取当前选区, 若刚被 iOS 清空则回退到 selectionchange 快照; 不 preventDefault, 不影响拖蓝点手柄。
    const captureSelection = (event, hit, x, y, now) => {
      if (pendingSelection && !pendingSelection.resolved && pendingSelection.previewEl === hit.previewEl && Math.abs(now - pendingSelection.time) <= 80) return;
      pendingSelection = null;
      const ctx = context(event);
      if (!ctx || ctx.view.getMode?.() !== 'preview') return;
      const selection = ctx.el.ownerDocument.defaultView?.getSelection();
      let source = null;
      if (selection?.rangeCount && !selection.isCollapsed) {
        const range = selection.getRangeAt(0);
        if (ctx.el.contains(range.commonAncestorContainer) && pointInsideRange(range, { clientX: x, clientY: y }, 10)) {
          source = {
            ctx,
            range: range.cloneRange(),
            startContainer: range.startContainer,
            startOffset: range.startOffset,
            endContainer: range.endContainer,
            endOffset: range.endOffset,
          };
        }
      } else {
        const saved = matchingSavedSelection(hit.previewEl, x, y, now);
        if (saved) source = saved;
      }
      if (!source) return;
      pendingSelection = {
        previewEl: hit.previewEl,
        ctx: source.ctx,
        range: source.range.cloneRange ? source.range.cloneRange() : source.range,
        startContainer: source.startContainer,
        startOffset: source.startOffset,
        endContainer: source.endContainer,
        endOffset: source.endOffset,
        x,
        y,
        time: now,
        moved: false,
        resolved: false,
        blocked: false,
      };
    };
    const tryFinishSelectionTap = (event, hit, x, y, now, isTouchEnd) => {
      const pending = pendingSelection;
      if (!pending) return false;
      if (pending.resolved) {
        const wasBlocked = pending.blocked;
        if (isTouchEnd) pendingSelection = null;
        if (wasBlocked) blockEvent(event);
        return wasBlocked;
      }
      pending.resolved = true;
      const isCleanTap = !pending.moved
        && pending.previewEl === hit.previewEl
        && Math.hypot(x - pending.x, y - pending.y) <= 14
        && (now - pending.time) <= 350;
      const curSel = pending.ctx.el.ownerDocument.defaultView?.getSelection();
      const curRange = curSel?.rangeCount && !curSel.isCollapsed ? curSel.getRangeAt(0) : null;
      const resized = Boolean(curRange && (
        curRange.startContainer !== pending.startContainer
        || curRange.startOffset !== pending.startOffset
        || curRange.endContainer !== pending.endContainer
        || curRange.endOffset !== pending.endOffset
      ));
      if (!isCleanTap || resized) {
        pending.blocked = false;
        if (resized) guard.cancel();
        if (isTouchEnd) pendingSelection = null;
        return false;
      }
      pending.blocked = true;
      savedSelection = null;
      hideMobileHlBtn();
      guard.swallow(hit.previewEl, now);
      blockEvent(event);
      this.hide?.();
      this.highlightDoubleClickedWord({ clientX: x, clientY: y }, pending.ctx, pending.range)
        .catch(error => console.error('[HighlightDecompose] Mobile selection highlight failed', error));
      curSel?.removeAllRanges();
      if (isTouchEnd) pendingSelection = null;
      return true;
    };
    const finishTap = (event, x, y, isTouchEnd) => {
      if (event.defaultPrevented) {
        if (isTouchEnd) { guard.cancel(); pendingSelection = null; }
        return;
      }
      const hit = guardedPreview(event.target);
      if (!hit) {
        if (isTouchEnd) { guard.cancel(); pendingSelection = null; }
        return;
      }
      const now = Date.now();
      if (tryFinishSelectionTap(event, hit, x, y, now, isTouchEnd)) return;
      const result = guard.end({ previewEl: hit.previewEl, x, y, time: now, isTouchEnd });
      if (!result.block) return;
      blockEvent(event);
      hit.previewEl.ownerDocument.defaultView?.getSelection()?.removeAllRanges();
      if (!result.highlight) return;
      this.hide?.();
      const ctx = context(event);
      if (!ctx || ctx.view.getMode?.() !== 'preview') return;
      this.highlightDoubleClickedWord({ clientX: result.coords.x, clientY: result.coords.y }, ctx)
        .catch(error => console.error('[HighlightDecompose] Mobile double tap highlight failed', error));
    };

    this.registerDomEvent(window, 'pointerdown', (event) => {
      if (event.pointerType !== 'touch') return;
      const hit = guardedPreview(event.target);
      if (!hit) { guard.cancel(); pendingSelection = null; return; }
      const now = Date.now();
      captureSelection(event, hit, event.clientX, event.clientY, now);
      guard.start({ previewEl: hit.previewEl, x: event.clientX, y: event.clientY, time: now, target: event.target });
    }, { capture: true, passive: true });
    this.registerDomEvent(window, 'touchstart', (event) => {
      if (!event.touches || event.touches.length !== 1) { guard.cancel(); pendingSelection = null; return; }
      const hit = guardedPreview(event.target);
      if (!hit) { guard.cancel(); pendingSelection = null; return; }
      const t = event.touches[0];
      const now = Date.now();
      captureSelection(event, hit, t.clientX, t.clientY, now);
      guard.start({ previewEl: hit.previewEl, x: t.clientX, y: t.clientY, time: now, target: event.target });
    }, { capture: true, passive: true });
    this.registerDomEvent(window, 'pointermove', (event) => {
      if (event.pointerType !== 'touch') return;
      if (pendingSelection && !pendingSelection.resolved && Math.hypot(event.clientX - pendingSelection.x, event.clientY - pendingSelection.y) > 14) {
        pendingSelection.moved = true;
      }
      guard.move({ x: event.clientX, y: event.clientY });
    }, { capture: true, passive: true });
    this.registerDomEvent(window, 'touchmove', (event) => {
      if (!event.touches || event.touches.length !== 1) { guard.cancel(); pendingSelection = null; return; }
      const t = event.touches[0];
      if (pendingSelection && !pendingSelection.resolved && Math.hypot(t.clientX - pendingSelection.x, t.clientY - pendingSelection.y) > 14) {
        pendingSelection.moved = true;
      }
      guard.move({ x: t.clientX, y: t.clientY });
    }, { capture: true, passive: true });
    this.registerDomEvent(window, 'pointercancel', () => { guard.cancel(); pendingSelection = null; }, { capture: true, passive: true });
    this.registerDomEvent(window, 'touchcancel', () => { guard.cancel(); pendingSelection = null; }, { capture: true, passive: true });
    this.registerDomEvent(window, 'pointerup', (event) => {
      if (event.pointerType !== 'touch') return;
      finishTap(event, event.clientX, event.clientY, false);
    }, { capture: true });
    this.registerDomEvent(window, 'touchend', (event) => {
      const t = event.changedTouches?.[0];
      if (!t) { guard.cancel(); return; }
      finishTap(event, t.clientX, t.clientY, true);
    }, { capture: true, passive: false });

    const swallowFollowup = (event) => {
      const hit = guardedPreview(event.target);
      if (!hit) return;
      const now = Date.now();
      if (guard.shouldSwallowFollowup(hit.previewEl, now) || (event.type === 'click' && event.detail >= 2)) {
        blockEvent(event);
        return;
      }
      // iOS 偶尔在点选区时发 touchcancel 吞掉 touchend, 但仍会补发一次 click。
      if (event.type === 'click' && event.detail === 1) {
        const saved = matchingSavedSelection(hit.previewEl, event.clientX, event.clientY, now);
        if (saved) {
          savedSelection = null;
          pendingSelection = null;
          hideMobileHlBtn();
          guard.swallow(hit.previewEl, now);
          blockEvent(event);
          this.hide?.();
          this.highlightDoubleClickedWord(event, saved.ctx, saved.range)
            .catch(error => console.error('[HighlightDecompose] Mobile click selection highlight failed', error));
          saved.ctx.el.ownerDocument.defaultView?.getSelection()?.removeAllRanges();
        }
      }
    };
    for (const type of ['mousedown', 'mouseup', 'click']) {
      this.registerDomEvent(window, type, swallowFollowup, { capture: true });
    }
    this.registerDomEvent(window, 'dblclick', (event) => {
      const hit = guardedPreview(event.target);
      if (!hit) return;
      const alreadyHandled = guard.shouldSwallowFollowup(hit.previewEl, Date.now());
      blockEvent(event);
      hit.previewEl.ownerDocument.defaultView?.getSelection()?.removeAllRanges();
      if (alreadyHandled) return;
      this.hide?.();
      const ctx = context(event);
      if (!ctx || ctx.view.getMode?.() !== 'preview') return;
      this.highlightDoubleClickedWord(event, ctx)
        .catch(error => console.error('[HighlightDecompose] Mobile dblclick highlight failed', error));
    }, { capture: true });
  }

  async highlightDoubleClickedWord(event, { view, el }, selected = null) {
    const cm = view.getMode() === 'source' && view.editor?.cm;
    if (cm) {
      const pos = cm.posAtCoords({ x: event.clientX, y: event.clientY });
      if (pos == null) return;
      const line = cm.state.doc.lineAt(pos);
      const range = selected ? { from: 0, to: 0 } : wordRange(line.text, pos - line.from);
      if (!range) return;
      range.from += line.from;
      range.to += line.from;
      const source = cm.state.doc.toString();
      const changes = selected ? selectionChanges(source, selected) : [toggleHighlightChange(source, range)].filter(Boolean);
      // 保留当前光标并映射它的位置, 同时保留视口锚点。不要把光标移到新标记旁。
      if (changes.length) {
        const spec = { changes, effects: cm.scrollSnapshot(), scrollIntoView: false };
        if (selected) spec.selection = { anchor: selected.to + changes.reduce((n, c) => n + c.insert.length - (c.to - c.from), 0) };
        cm.dispatch(spec);
      }
      el.ownerDocument.defaultView.getSelection()?.removeAllRanges();
      return;
    }
    // 阅读视图只在段落的完整可见文字能唯一对应源码时落盘, 避免同词误改。
    const doc = el.ownerDocument;
    const specs = [];
    if (selected) {
      for (const block of el.querySelectorAll('p, li, h1, h2, h3, h4, h5, h6')) {
        if (block.closest('table, pre, code, .internal-embed') || !selected.intersectsNode(block)) continue;
        // 松散列表 <li><p>...</p></li> 已由内部 <p> 匹配, 避免父子重复写入。
        if (block.tagName === 'LI' && block.querySelector('p')) continue;
        const full = doc.createRange();
        full.selectNodeContents(block);
        const part = full.cloneRange();
        if (selected.compareBoundaryPoints(0, full) > 0) part.setStart(selected.startContainer, selected.startOffset);
        if (selected.compareBoundaryPoints(2, full) < 0) part.setEnd(selected.endContainer, selected.endOffset);
        if (!part.toString().trim()) continue;
        const prefix = full.cloneRange();
        prefix.setEnd(part.startContainer, part.startOffset);
        specs.push({ visible: block.textContent, offset: prefix.toString().length, length: part.toString().length });
      }
    } else {
      const caret = doc.caretRangeFromPoint(event.clientX, event.clientY);
      if (!caret || caret.startContainer.nodeType !== 3) return;
      const node = caret.startContainer;
      const range = wordRange(node.nodeValue, caret.startOffset)
        || (caret.startOffset > 0 && caret.startOffset === node.nodeValue.length ? wordRange(node.nodeValue, caret.startOffset - 1) : null);
      const block = node.parentElement.closest('p, li, h1, h2, h3, h4, h5, h6');
      if (!range || !block || !el.contains(block)) return;
      const prefix = doc.createRange();
      prefix.selectNodeContents(block);
      prefix.setEnd(node, range.from);
      specs.push({ visible: block.textContent, offset: prefix.toString().length, length: range.to - range.from });
    }
    if (!specs.length) return;
    // 阅读视图更新会重新排版整篇文章。用逻辑滚动位置跨过重绘,
    // 并在用户主动滚动/切换页面时立即停止恢复。
    const preview = view.previewMode;
    const scroll = preview.getScroll();
    const restore = () => { if (view.getMode() === 'preview') preview.applyScroll(scroll); };
    let timer;
    const observer = new MutationObserver(restore);
    const stop = () => {
      observer.disconnect();
      clearTimeout(timer);
      for (const type of ['wheel', 'touchstart', 'pointerdown', 'keydown']) doc.removeEventListener(type, stop, true);
    };
    for (const type of ['wheel', 'touchstart', 'pointerdown', 'keydown']) doc.addEventListener(type, stop, true);
    observer.observe(el, { childList: true, subtree: true });
    timer = setTimeout(stop, 800);
    this.doubleClickScrollCleanup?.();
    this.doubleClickScrollCleanup = stop;
    try {
    await this.app.vault.process(view.file, source => {
      const edits = previewHighlightChanges(source, specs, Boolean(selected));
      for (const edit of edits.sort((a, b) => b.from - a.from)) source = source.slice(0, edit.from) + edit.insert + source.slice(edit.to);
      return source;
    });
    restore();
    } catch (error) { stop(); throw error; }
    doc.defaultView.getSelection()?.removeAllRanges();
  }
}
module.exports = { DoubleClickHighlightMethods, wordRange, isPhraseFragment, highlightChange, toggleHighlightChange, toggleUnderlineChange, selectionChanges, previewHighlightChanges, createMobileReadingDoubleTapState, MOBILE_GUARD_SKIP_SELECTOR };

},
"hd/features/audioSeek": function (module, exports, require) {
const { setIcon } = require("obsidian");

function seekAudio(audio, seconds) {
  if (!Number.isFinite(audio.duration) || audio.duration <= 0) return;
  audio.currentTime = Math.max(0, Math.min(audio.duration, audio.currentTime + seconds));
}
class AudioSeekMethods {
  setupAudioSeek() {
    let lastAudio = null;
    let lastSource = null;
    let lastContainer = null;
    let lastAudioParent = null;
    let wantsPlayback = false;
    let recoveringAudio = false;
    let lastPosition = 0;
    let audioKeyboardActive = false;
    const POS_STORAGE_KEY = 'hd-audio-positions-v1';
    const RATE_STORAGE_KEY = 'hd-audio-rate-v1';
    const RATES = [0.8, 0.9, 1.0, 1.1, 1.2, 1.5];
    const loadPositions = () => {
      try { const raw = localStorage.getItem(POS_STORAGE_KEY); return raw ? JSON.parse(raw) : {}; } catch (_) { return {}; }
    };
    const positions = loadPositions();
    let lastSaveAt = 0;
    const restoredAudios = new WeakSet();
    let playbackRate = (() => {
      try {
        const v = Number(localStorage.getItem(RATE_STORAGE_KEY));
        return RATES.includes(v) ? v : 1.0;
      } catch (_) { return 1.0; }
    })();
    const savePosition = (audio, container, force = false) => {
      const key = this.notePathForContainer?.(container) || audio?.getAttribute('src') || '';
      if (!key || !audio) return;
      const now = Date.now();
      if (!force && now - lastSaveAt < 2000) return;
      lastSaveAt = now;
      const t = audio.currentTime || 0;
      const dur = Number.isFinite(audio.duration) ? audio.duration : 0;
      if (audio.ended || (dur > 5 && t >= dur - 2) || t < 2) delete positions[key];
      else positions[key] = Math.round(t * 10) / 10;
      const keys = Object.keys(positions);
      if (keys.length > 200) delete positions[keys[0]];
      try { localStorage.setItem(POS_STORAGE_KEY, JSON.stringify(positions)); } catch (_) {}
    };
    const restorePosition = (audio, container) => {
      if (!audio || restoredAudios.has(audio)) return;
      restoredAudios.add(audio);
      audio.playbackRate = playbackRate;
      const key = this.notePathForContainer?.(container) || audio.getAttribute('src') || '';
      const saved = key ? Number(positions[key]) : 0;
      if (!Number.isFinite(saved) || saved < 2 || audio.currentTime > 1) return;
      const apply = () => {
        if (audio.currentTime > 1) return;
        const dur = Number.isFinite(audio.duration) ? audio.duration : 0;
        if (dur > 0 && saved >= dur - 2) return;
        audio.currentTime = dur > 0 ? Math.min(saved, dur) : saved;
        lastPosition = audio.currentTime;
        renderFloating();
        void this.handleAudioSyncTimeUpdate?.(audio, container);
      };
      if (audio.readyState >= 1) apply();
      else audio.addEventListener('loadedmetadata', apply, { once: true });
    };
    const setPlaybackRate = next => {
      playbackRate = next;
      try { localStorage.setItem(RATE_STORAGE_KEY, String(next)); } catch (_) {}
      const audio = targetAudio();
      if (audio) audio.playbackRate = next;
      return next;
    };
    const audioDock = document.createElement('div');
    audioDock.hidden = true;
    document.body.appendChild(audioDock);
    this.audioControlDiagnostics = {};
    this.audioControlTarget = () => targetAudio();
    let audioObserver = null;
    let observedAudioRoot = null;
    const syncAudioObserver = () => {
      if (!audioObserver) return;
      if (lastAudio && lastContainer?.isConnected) {
        if (observedAudioRoot !== lastContainer) {
          audioObserver.disconnect();
          audioObserver.observe(lastContainer, { childList: true, subtree: true });
          observedAudioRoot = lastContainer;
        }
      } else if (observedAudioRoot) {
        audioObserver.disconnect();
        observedAudioRoot = null;
      }
    };
    const isNoteAudio = audio => audio?.matches?.('.workspace-leaf-content audio[controls]');
    const pauseOtherAudios = except => {
      if (lastAudio && lastAudio !== except && !lastAudio.paused) lastAudio.pause();
      for (const a of document.querySelectorAll('audio')) {
        if (a !== except && !a.paused) a.pause();
      }
      for (const a of audioDock.querySelectorAll('audio')) {
        if (a !== except) { a.pause(); a.remove(); }
      }
    };
    const remember = audio => {
      if (audio === lastAudio) { syncAudioObserver(); return audio; }
      pauseOtherAudios(audio);
      if (lastAudio?.parentElement === audioDock) {
        lastAudio.pause();
        lastAudio.remove();
      }
      wantsPlayback = !audio.paused && !audio.ended;
      lastPosition = audio.currentTime || 0;
      lastAudio = audio;
      lastAudioParent = audio.parentElement;
      lastSource = audio.getAttribute('src');
      lastContainer = audio.closest('.workspace-leaf-content');
      watchAudio(audio);
      restorePosition(audio, lastContainer);
      syncAudioObserver();
      return audio;
    };
    const targetAudio = () => {
      if (lastAudio && !lastAudio.paused && !lastAudio.ended) return lastAudio;
      const all = [...document.querySelectorAll('.workspace-leaf-content audio[controls]')];
      const playing = all.filter(a => !a.paused && !a.ended);
      if (playing.length) return remember(playing.includes(lastAudio) ? lastAudio : playing[0]);
      if (lastAudio?.isConnected) return lastAudio;
      const replacement = all.find(a => a.getAttribute('src') === lastSource && a.closest('.workspace-leaf-content') === lastContainer);
      if (replacement) {
        // CodeMirror 重建播放器时保留暂停位置, 不把进度重置到开头。
        if (lastAudio && replacement !== lastAudio && lastAudio.currentTime > 0 && replacement.currentTime === 0) {
          const position = lastAudio.currentTime;
          if (replacement.readyState >= 1) replacement.currentTime = position;
          else replacement.addEventListener('loadedmetadata', () => {
            if (replacement.currentTime === 0) replacement.currentTime = Math.min(position, replacement.duration || position);
          }, { once: true });
        }
        return remember(replacement);
      }
      // 实时预览编辑/滚动会卸载媒体 DOM, 音频对象仍可正常播放与定位。
      if (lastAudio?.getAttribute('src')) return lastAudio;
      const active = this.app.workspace.getMostRecentLeaf?.()?.view?.containerEl;
      const audio = active?.querySelector('audio[controls]');
      return audio ? remember(audio) : null;
    };
    const play = () => targetAudio()?.play().catch(error => console.error('[HighlightDecompose] Audio playback failed', error));
    const pause = () => { wantsPlayback = false; targetAudio()?.pause(); };
    const togglePlayback = () => {
      const audio = targetAudio();
      if (audio) audio.paused ? play() : pause();
    };
    const seek = seconds => { const audio = targetAudio(); if (audio) { seekAudio(audio, seconds); syncSession(audio); } };
    const floating = document.createElement('div');
    floating.className = 'hd-floating-audio';
    floating.setAttribute('role', 'region');
    floating.setAttribute('aria-label', '悬浮音频播放器');
    floating.hidden = true;
    const POS_KEY = 'hd-floating-audio-pos';
    const applySavedPos = () => {
      try {
        const raw = localStorage.getItem(POS_KEY);
        if (!raw) return;
        const pos = JSON.parse(raw);
        if (typeof pos?.top === 'number') {
          floating.style.top = `${pos.top}px`;
          floating.style.bottom = 'auto';
        }
      } catch {}
    };
    const resetPos = () => {
      floating.style.top = '';
      floating.style.bottom = '';
      floating.style.transform = '';
      try { localStorage.removeItem(POS_KEY); } catch {}
      positionFloating();
    };
    applySavedPos();
    let dragState = null;
    this.registerDomEvent(floating, 'pointerdown', (e) => {
      if (e.button !== 0 || e.target.closest('button, input, select, .hd-floating-audio-rate-menu, .hd-floating-audio-rate-opt')) return;
      const parent = floating.parentElement;
      if (!parent) return;
      const pRect = parent.getBoundingClientRect();
      const fRect = floating.getBoundingClientRect();
      dragState = {
        id: e.pointerId,
        startY: e.clientY,
        origTop: fRect.top - pRect.top,
        maxTop: Math.max(0, window.innerHeight - fRect.height),
      };
      floating.style.top = `${dragState.origTop}px`;
      floating.style.bottom = 'auto';
      floating.classList.add('is-dragging');
      floating.setPointerCapture?.(e.pointerId);
      e.preventDefault();
    });
    this.registerDomEvent(floating, 'pointermove', (e) => {
      if (!dragState || e.pointerId !== dragState.id) return;
      const top = Math.min(dragState.maxTop, Math.max(0, dragState.origTop + e.clientY - dragState.startY));
      floating.style.top = `${Math.round(top)}px`;
    });
    const endDrag = (e) => {
      if (!dragState || (e.pointerId != null && e.pointerId !== dragState.id)) return;
      const top = parseFloat(floating.style.top);
      floating.classList.remove('is-dragging');
      floating.releasePointerCapture?.(dragState.id);
      dragState = null;
      if (Number.isFinite(top)) {
        try { localStorage.setItem(POS_KEY, JSON.stringify({ top: Math.round(top) })); } catch {}
      }
    };
    this.registerDomEvent(floating, 'pointerup', endDrag);
    this.registerDomEvent(floating, 'pointercancel', endDrag);
    this.registerDomEvent(floating, 'dblclick', (e) => {
      if (e.target.closest('button, input, select, .hd-floating-audio-rate-menu')) return;
      resetPos();
    });
    const button = (label, icon, action) => {
      const el = document.createElement('button');
      el.type = 'button';
      el.setAttribute('aria-label', label);
      el.title = label;
      setIcon(el, icon);
      this.registerDomEvent(el, 'click', () => { el.blur(); action(); renderFloating(); });
      floating.appendChild(el);
      return el;
    };
    const handle = document.createElement('span');
    handle.className = 'hd-floating-audio-handle';
    handle.setAttribute('aria-hidden', 'true');
    handle.title = '拖动移动（双击重置位置）';
    handle.innerHTML = '<svg viewBox="0 0 8 16" fill="currentColor" aria-hidden="true"><circle cx="4" cy="3" r="1.3"/><circle cx="4" cy="8" r="1.3"/><circle cx="4" cy="13" r="1.3"/></svg>';
    floating.appendChild(handle);
    const prevSentBtn = button('上一句', 'skip-back', () => { void this.audioSyncStep?.(lastContainer, -1); });
    prevSentBtn.classList.add('hd-floating-audio-sync');
    const toggle = button('播放', 'play', togglePlayback);
    toggle.classList.add('hd-floating-audio-toggle');
    const nextSentBtn = button('下一句', 'skip-forward', () => { void this.audioSyncStep?.(lastContainer, 1); });
    nextSentBtn.classList.add('hd-floating-audio-sync');
    const locateBtn = button('定位当前句', 'locate-fixed', () => { void this.audioSyncLocate?.(lastContainer); });
    locateBtn.classList.add('hd-floating-audio-sync', 'hd-floating-audio-locate');
    locateBtn.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="12" y1="2.2" x2="12" y2="5.2"/><line x1="12" y1="18.8" x2="12" y2="21.8"/><line x1="2.2" y1="12" x2="5.2" y2="12"/><line x1="18.8" y1="12" x2="21.8" y2="12"/><circle cx="12" cy="12" r="6.5"/><circle cx="12" cy="12" r="2.2" fill="currentColor" stroke="none"/></svg>';
    const REPEAT_COUNTS = [1, 2, 3, 5];
    const repeatWrap = document.createElement('div');
    repeatWrap.className = 'hd-floating-audio-rate-wrap hd-floating-audio-sync';
    const repeatBtn = document.createElement('button');
    repeatBtn.type = 'button';
    repeatBtn.className = 'hd-floating-audio-pill';
    repeatBtn.textContent = '1遍';
    repeatBtn.setAttribute('aria-label', '每句朗读次数');
    repeatBtn.setAttribute('aria-haspopup', 'listbox');
    repeatBtn.setAttribute('aria-expanded', 'false');
    repeatBtn.title = '选择每句朗读次数';
    const repeatMenu = document.createElement('div');
    repeatMenu.className = 'hd-floating-audio-rate-menu';
    repeatMenu.setAttribute('role', 'listbox');
    const closeRepeatMenu = () => {
      repeatMenu.classList.remove('is-open');
      repeatBtn.setAttribute('aria-expanded', 'false');
    };
    const repeatOptions = REPEAT_COUNTS.map(n => {
      const opt = document.createElement('button');
      opt.type = 'button';
      opt.className = 'hd-floating-audio-rate-opt';
      opt.setAttribute('role', 'option');
      opt.dataset.repeat = String(n);
      opt.textContent = `${n}遍`;
      this.registerDomEvent(opt, 'click', event => {
        event.stopPropagation();
        this.audioSyncSetRepeat?.(n);
        closeRepeatMenu();
        renderFloating();
      });
      repeatMenu.appendChild(opt);
      return opt;
    });
    repeatWrap.appendChild(repeatBtn);
    repeatWrap.appendChild(repeatMenu);
    floating.appendChild(repeatWrap);
    const rateWrap = document.createElement('div');
    rateWrap.className = 'hd-floating-audio-rate-wrap';
    const rateBtn = document.createElement('button');
    rateBtn.type = 'button';
    rateBtn.className = 'hd-floating-audio-pill';
    rateBtn.textContent = `${playbackRate.toFixed(1)}×`;
    rateBtn.setAttribute('aria-label', '播放倍速');
    rateBtn.setAttribute('aria-haspopup', 'listbox');
    rateBtn.setAttribute('aria-expanded', 'false');
    rateBtn.title = '选择播放倍速';
    const rateMenu = document.createElement('div');
    rateMenu.className = 'hd-floating-audio-rate-menu';
    rateMenu.setAttribute('role', 'listbox');
    const closeRateMenu = () => {
      rateMenu.classList.remove('is-open');
      rateBtn.setAttribute('aria-expanded', 'false');
    };
    const rateOptions = RATES.map(r => {
      const opt = document.createElement('button');
      opt.type = 'button';
      opt.className = 'hd-floating-audio-rate-opt';
      opt.setAttribute('role', 'option');
      opt.dataset.rate = String(r);
      opt.textContent = `${r.toFixed(1)}×`;
      this.registerDomEvent(opt, 'click', event => {
        event.stopPropagation();
        setPlaybackRate(r);
        closeRateMenu();
        renderFloating();
      });
      rateMenu.appendChild(opt);
      return opt;
    });
    const updateMenuDirection = (btn, menu) => {
      const rect = btn.getBoundingClientRect();
      const parentRect = lastContainer?.isConnected ? lastContainer.getBoundingClientRect() : null;
      const topLimit = parentRect ? Math.max(0, parentRect.top) : 0;
      const bottomLimit = parentRect ? Math.min(window.innerHeight, parentRect.bottom) : window.innerHeight;
      const spaceAbove = rect.top - topLimit;
      const spaceBelow = bottomLimit - rect.bottom;
      const openDown = spaceAbove < 200 && spaceBelow > spaceAbove;
      menu.classList.toggle('is-down', openDown);
    };
    this.registerDomEvent(repeatBtn, 'click', event => {
      event.stopPropagation();
      closeRateMenu();
      const open = !repeatMenu.classList.contains('is-open');
      if (open) updateMenuDirection(repeatBtn, repeatMenu);
      repeatMenu.classList.toggle('is-open', open);
      repeatBtn.setAttribute('aria-expanded', String(open));
    });
    this.registerDomEvent(rateBtn, 'click', event => {
      event.stopPropagation();
      closeRepeatMenu();
      const open = !rateMenu.classList.contains('is-open');
      if (open) updateMenuDirection(rateBtn, rateMenu);
      rateMenu.classList.toggle('is-open', open);
      rateBtn.setAttribute('aria-expanded', String(open));
    });
    this.registerDomEvent(document, 'click', event => {
      if (rateMenu.classList.contains('is-open') && !rateWrap.contains(event.target)) closeRateMenu();
      if (repeatMenu.classList.contains('is-open') && !repeatWrap.contains(event.target)) closeRepeatMenu();
    });
    this.registerDomEvent(window, 'keydown', event => {
      if (event.key === 'Escape') { closeRateMenu(); closeRepeatMenu(); }
    });
    rateWrap.appendChild(rateBtn);
    rateWrap.appendChild(rateMenu);
    floating.appendChild(rateWrap);
    const progress = document.createElement('input');
    progress.type = 'range';
    progress.min = '0';
    progress.step = '0.1';
    floating.appendChild(progress);
    const time = document.createElement('span');
    time.className = 'hd-floating-audio-time';
    floating.appendChild(time);
    const formatTime = value => {
      const seconds = Math.floor(Number.isFinite(value) ? value : 0);
      return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
    };
    const syncMultiAudioClass = () => {
      for (const leaf of document.querySelectorAll('.workspace-leaf-content')) {
        const srcs = new Set(
          [...leaf.querySelectorAll('audio[controls]')].map(a => a.getAttribute('src') || '')
        );
        leaf.classList.toggle('hd-multi-audio', srcs.size > 1);
      }
    };
    const positionFloating = () => {
      if (!lastContainer?.isConnected) return;
      // 挂载到 document.body 以突破窗格 stacking context, 确保始终在状态栏之上。
      if (floating.parentElement !== document.body) document.body.appendChild(floating);
      const rect = lastContainer.getBoundingClientRect();
      if (rect.width > 0) {
        floating.style.left = `${Math.round(rect.left)}px`;
        floating.style.width = `${Math.round(rect.width)}px`;
        floating.style.right = 'auto';
      }
      if (floating.style.top) {
        const maxTop = Math.max(0, window.innerHeight - floating.offsetHeight);
        const curTop = parseFloat(floating.style.top);
        if (Number.isFinite(curTop) && curTop > maxTop) {
          floating.style.top = '';
          floating.style.bottom = '';
        }
      }
    };
    const paneObserver = new ResizeObserver(positionFloating);
    let observedPane = null;
    const renderFloating = () => {
      syncMultiAudioClass();
      const audio = lastAudio;
      floating.hidden = !audio || !lastContainer?.isConnected;
      if (floating.hidden) return;
      if (observedPane !== lastContainer) {
        paneObserver.disconnect();
        paneObserver.observe(lastContainer);
        observedPane = lastContainer;
      }
      positionFloating();
      const playing = !audio.paused && !audio.ended;
      const icon = playing ? 'pause' : 'play';
      if (toggle.dataset.icon !== icon) {
        setIcon(toggle, icon);
        toggle.dataset.icon = icon;
      }
      const hasSync = Boolean(this.hasAudioSyncForContainer?.(lastContainer));
      prevSentBtn.hidden = !hasSync;
      nextSentBtn.hidden = !hasSync;
      locateBtn.hidden = !hasSync;
      repeatWrap.hidden = !hasSync;
      const repeatCount = this.audioSyncRepeatCount || 1;
      repeatBtn.textContent = `${repeatCount}遍`;
      repeatBtn.classList.toggle('is-active', repeatCount > 1);
      repeatBtn.title = `每句朗读 ${repeatCount} 遍（点击选择）`;
      for (const opt of repeatOptions) {
        const active = Number(opt.dataset.repeat) === repeatCount;
        opt.classList.toggle('is-selected', active);
        opt.setAttribute('aria-selected', String(active));
      }
      rateBtn.textContent = `${playbackRate.toFixed(1)}×`;
      rateBtn.classList.toggle('is-active', playbackRate !== 1.0);
      rateBtn.title = `当前倍速 ${playbackRate.toFixed(1)}×（点击选择）`;
      for (const opt of rateOptions) {
        const active = Number(opt.dataset.rate) === playbackRate;
        opt.classList.toggle('is-selected', active);
        opt.setAttribute('aria-selected', String(active));
      }
      const duration = Number.isFinite(audio.duration) ? audio.duration : 0;
      progress.disabled = duration <= 0;
      progress.max = String(duration || 1);
      progress.value = String(audio.currentTime || 0);
      time.textContent = `${formatTime(audio.currentTime)} / ${formatTime(duration)}`;
    };
    this.registerDomEvent(progress, 'input', () => {
      const audio = targetAudio();
      if (audio && Number.isFinite(audio.duration)) {
        audio.currentTime = Math.max(0, Math.min(audio.duration, Number(progress.value)));
        syncSession(audio);
        renderFloating();
      }
    });
    document.body.appendChild(floating);
    this.registerDomEvent(window, 'resize', positionFloating);
    this.registerEvent(this.app.workspace.on('layout-change', () => { syncAudioObserver(); positionFloating(); }));
    this.registerEvent(this.app.workspace.on('resize', positionFloating));
    for (const [id, name, run] of [
      ['audio-rewind-5s', '音频后退 5 秒', () => seek(-5)],
      ['audio-toggle-playback', '音频暂停 / 继续', togglePlayback],
      ['audio-forward-5s', '音频前进 5 秒', () => seek(5)],
    ]) this.addCommand({ id, name, checkCallback: checking => {
      if (!targetAudio()) return false;
      if (!checking) run();
      return true;
    } });
    const isEditableTarget = el => {
      if (!(el instanceof Element)) return false;
      return Boolean(el.closest('input:not([type="range"]), textarea, select, [contenteditable="true"], .cm-editor, .modal-container, .prompt, .suggestion-container'));
    };
    const isActiveAudioLeaf = () => {
      if (!lastContainer?.isConnected) return false;
      const activeEl = this.app.workspace.getMostRecentLeaf?.()?.view?.containerEl;
      return !activeEl || activeEl === lastContainer || activeEl.contains(lastContainer) || lastContainer.contains(activeEl);
    };
    // 使用单一键盘入口, 不再同时注册默认快捷键, 避免一次触发两遍。
    this.registerDomEvent(window, 'keydown', event => {
      if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey || event.isComposing) return;
      const key = ({ MediaTrackPrevious: 'F7', MediaTrackNext: 'F9', MediaPlayPause: 'F8', AudioTrackPrevious: 'F7', AudioTrackNext: 'F9' })[event.key] || event.key;
      const localKey = [' ', 'ArrowLeft', 'ArrowRight'].includes(key);
      if (localKey) {
        if (!lastContainer?.isConnected || floating.hidden) return;
        if (!audioKeyboardActive && !isActiveAudioLeaf()) return;
        if (isEditableTarget(event.target) || isEditableTarget(document.activeElement)) return;
      } else if (!['F7', 'F8', 'F9'].includes(key)) {
        return;
      }
      if (!targetAudio()) return;
      this.audioControlDiagnostics.lastKey = event.key;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (key === 'F8' || key === ' ') { if (!event.repeat) togglePlayback(); }
      else if (this.hasAudioSyncForContainer?.(lastContainer)) { void this.audioSyncStep?.(lastContainer, key === 'F7' || key === 'ArrowLeft' ? -1 : 1); }
      else seek(key === 'F7' || key === 'ArrowLeft' ? -5 : 5);
    }, true);
    // Mac 媒体键通过系统媒体会话接入, 不要求焦点位于播放器。
    const session = navigator.mediaSession;
    const handlers = { previoustrack: () => seek(-5), nexttrack: () => seek(5),
      seekbackward: () => seek(-5), seekforward: () => seek(5), play, pause,
      seekto: detail => { const audio = targetAudio(); if (audio && Number.isFinite(detail.seekTime)) { audio.currentTime = Math.max(0, Math.min(audio.duration, detail.seekTime)); syncSession(audio); } } };
    let bound = false;
    const bind = () => {
      if (!session) return;
      for (const [action, handler] of Object.entries(handlers)) {
        try { session.setActionHandler(action, detail => { this.audioControlDiagnostics.lastAction = action; handler(detail); }); } catch (_) {}
      }
      bound = true;
    };
    const watched = new Set();
    const syncSession = audio => {
      renderFloating();
      if (!session || !audio) return;
      session.playbackState = audio.paused ? 'paused' : 'playing';
      if (!session.metadata && typeof MediaMetadata !== 'undefined') {
        session.metadata = new MediaMetadata({ title: 'Obsidian 音频' });
      }
      if (Number.isFinite(audio.duration) && audio.duration > 0) {
        try { session.setPositionState({ duration: audio.duration, playbackRate: audio.playbackRate || 1, position: Math.max(0, Math.min(audio.duration, audio.currentTime)) }); } catch (_) {}
      }
    };
    const onAudioState = event => {
      if (event.target !== lastAudio) return;
      if (event.type === 'play') { pauseOtherAudios(event.target); wantsPlayback = true; event.target.playbackRate = playbackRate; }
      if (event.type === 'pause' && event.target.isConnected && !recoveringAudio) { wantsPlayback = false; savePosition(event.target, lastContainer, true); }
      if (event.type === 'ended') { wantsPlayback = false; savePosition(event.target, lastContainer, true); }
      if (event.type === 'seeked') savePosition(event.target, lastContainer, true);
      if (event.type === 'timeupdate') savePosition(event.target, lastContainer, false);
      if (event.target.currentTime > 0) lastPosition = event.target.currentTime;
      syncSession(event.target);
      void this.handleAudioSyncTimeUpdate?.(event.target, lastContainer);
      // 原生播放器及宿主可能在播放事件中重设媒体会话, 在其后恢复控制入口。
      if (event.type === 'play') { bind(); queueMicrotask(bind); }
    };
    const watchAudio = audio => {
      if (watched.has(audio)) return;
      watched.add(audio);
      for (const type of ['play', 'pause', 'ended', 'timeupdate', 'seeked', 'loadedmetadata', 'durationchange']) audio.addEventListener(type, onAudioState);
    };
    this.registerDomEvent(document, 'play', event => {
      if (isNoteAudio(event.target)) { pauseOtherAudios(event.target); remember(event.target); syncSession(event.target); bind(); queueMicrotask(bind); }
    }, true);
    for (const type of ['pointerdown', 'focusin']) this.registerDomEvent(document, type, event => {
      const audio = event.composedPath().find(isNoteAudio);
      // 点击播放器后接管按键; 回到文章或其他区域立即交还原有快捷键。
      audioKeyboardActive = !!audio || event.composedPath().includes(floating);
      if (audio) { remember(audio); bind(); renderFloating(); }
    }, true);
    const discoverActiveAudio = () => {
      syncMultiAudioClass();
      const active = this.app.workspace.getMostRecentLeaf?.()?.view?.containerEl;
      const audio = active?.querySelector('audio[controls]');
      if (audio) {
        if (audio !== lastAudio) remember(audio);
        bind();
        syncSession(audio);
        syncAudioObserver();
      } else {
        renderFloating();
      }
    };
    let discoverTimers = [];
    const scheduleDiscoverAudio = () => {
      for (const t of discoverTimers) clearTimeout(t);
      discoverTimers = [];
      discoverActiveAudio();
      for (const delay of [120, 400, 900]) {
        discoverTimers.push(setTimeout(discoverActiveAudio, delay));
      }
    };
    this.registerEvent(this.app.workspace.on('active-leaf-change', () => { audioKeyboardActive = false; scheduleDiscoverAudio(); }));
    this.registerEvent(this.app.workspace.on('layout-change', () => { syncAudioObserver(); positionFloating(); scheduleDiscoverAudio(); }));
    // 实时预览滚动会卸载播放器。将同一个媒体节点暂存到页面外的隐藏容器,
    // 回滚时再交还给新建的播放器位置, 进度与原生控件共用同一音频对象。
    const keepAudioAlive = () => {
      if (!lastAudio || !lastContainer?.isConnected) return;
      if (lastAudio.parentElement !== audioDock && lastAudio.parentElement) lastAudioParent = lastAudio.parentElement;
      if (!lastAudio.isConnected) {
        recoveringAudio = true;
        audioDock.appendChild(lastAudio);
        if (!lastAudio.getAttribute('src') && lastSource) lastAudio.setAttribute('src', lastSource);
        if (lastAudio.currentTime === 0 && lastPosition > 0) {
          const restore = () => { lastAudio.currentTime = Math.min(lastPosition, lastAudio.duration || lastPosition); };
          if (lastAudio.readyState >= 1) restore();
          else lastAudio.addEventListener('loadedmetadata', restore, { once: true });
        }
        if (wantsPlayback && lastAudio.paused && !lastAudio.ended) {
          lastAudio.play().catch(error => console.error('[HighlightDecompose] Audio recovery failed', error))
            .finally(() => { recoveringAudio = false; });
        } else recoveringAudio = false;
      }
      if (lastAudio.parentElement === audioDock && lastAudioParent?.isConnected) {
        lastAudioParent.appendChild(lastAudio);
      }
      if (lastAudio.parentElement === audioDock) {
        const replacement = [...lastContainer.querySelectorAll('audio[controls]')]
          .find(audio => audio !== lastAudio && audio.getAttribute('src') === lastSource);
        if (replacement) { replacement.pause(); lastAudioParent = replacement.parentElement; replacement.replaceWith(lastAudio); }
      }
    };
    audioObserver = new MutationObserver(records => {
      if (!lastAudio) { syncAudioObserver(); return; }
      if (records.every(record => floating.contains(record.target))) return;
      keepAudioAlive();
      // 仅在显隐改变时刷新, 避免时间文字触发观察器循环。
      const hidden = !lastAudio || !lastContainer?.isConnected;
      if (floating.hidden !== hidden) renderFloating();
      syncAudioObserver();
    });
    const initialAudio = targetAudio();
    if (initialAudio) { bind(); syncSession(initialAudio); }
    syncAudioObserver();
    scheduleDiscoverAudio();
    this.register(() => {
      for (const t of discoverTimers) clearTimeout(t);
      discoverTimers = [];
      for (const leaf of document.querySelectorAll('.workspace-leaf-content.hd-multi-audio')) {
        leaf.classList.remove('hd-multi-audio');
      }
      if (lastAudio) savePosition(lastAudio, lastContainer, true);
      audioObserver.disconnect();
      paneObserver.disconnect();
      floating.remove();
      if (lastAudio?.parentElement === audioDock) {
        lastAudio.pause();
        // 重载时还原宿主持有的嵌入节点, 包括暂时被编辑器卸载的容器。
        if (lastAudioParent) lastAudioParent.appendChild(lastAudio);
      }
      audioDock.remove();
      for (const audio of watched) for (const type of ['play', 'pause', 'ended', 'timeupdate', 'seeked', 'loadedmetadata', 'durationchange']) audio.removeEventListener(type, onAudioState);
      if (!bound) return;
      for (const action of Object.keys(handlers)) {
        try { session.setActionHandler(action, null); } catch (_) {}
      }
    });
  }
}
module.exports = { AudioSeekMethods, seekAudio };

},
"hd/features/audioSync": function (module, exports, require) {
const { isInScope } = require("../../shared/notes");

// 将文本规范化为小写单空格，用于把旁路时间戳句子对齐到渲染后的段落 DOM。
function normText(s) {
  return String(s || "").replace(/\s+/g, " ").trim().toLowerCase();
}

// 构造规范化文本到原始字符偏移的映射表，确保切割文本节点时不破坏内部 <mark>/<u> 嵌套。
function buildTextMap(root) {
  const nodes = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      if (!node.nodeValue) return NodeFilter.FILTER_REJECT;
      if (node.parentElement?.closest("table, pre, code, .internal-embed, .audio-playback-btn, .hd-sync-sent")) {
        return NodeFilter.FILTER_REJECT;
      }
      return NodeFilter.FILTER_ACCEPT;
    },
  });
  let raw = "";
  let n;
  while ((n = walker.nextNode())) {
    const start = raw.length;
    raw += n.nodeValue;
    nodes.push({ node: n, start, end: raw.length });
  }
  let norm = "";
  const map = [];
  let inSpace = true;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (/\s/.test(ch)) {
      if (!inSpace) {
        norm += " ";
        map.push(i);
        inSpace = true;
      }
    } else {
      norm += ch.toLowerCase();
      map.push(i);
      inSpace = false;
    }
  }
  if (norm.endsWith(" ")) {
    norm = norm.slice(0, -1);
    map.pop();
  }
  return { nodes, raw, norm, map };
}

// 用单个 <span class="hd-sync-sent"> 整句连续包裹区间（含内部 <mark>/<u>），消除高亮分段断口。
function wrapRawRange(root, nodes, rawStart, rawEnd, meta) {
  const targets = nodes.filter(entry => entry.end > rawStart && entry.start < rawEnd && entry.node.isConnected);
  if (!targets.length) return;

  const first = targets[0];
  const last = targets[targets.length - 1];
  const startOffset = Math.max(0, rawStart - first.start);
  const endOffset = Math.min(last.node.nodeValue.length, rawEnd - last.start);
  if (first === last && endOffset <= startOffset) return;

  const span = document.createElement("span");
  span.className = "hd-sync-sent";
  span.dataset.hdIdx = String(meta.idx);
  span.dataset.hdStart = String(meta.start);
  span.dataset.hdEnd = String(meta.end);

  const range = document.createRange();
  // 若句子起止正好贴着直接子元素（如 <mark>/<u>/<strong>）边界，把边界扩到该元素外侧，保持单一连续包裹。
  let startEl = first.node.parentElement;
  while (startEl && startEl !== root && startEl.parentElement !== root) startEl = startEl.parentElement;
  if (startEl && startEl !== root && startOffset === 0 && first.node === startEl.firstChild) {
    range.setStartBefore(startEl);
  } else {
    range.setStart(first.node, startOffset);
  }

  let endEl = last.node.parentElement;
  while (endEl && endEl !== root && endEl.parentElement !== root) endEl = endEl.parentElement;
  if (endEl && endEl !== root && endOffset === last.node.nodeValue.length && last.node === endEl.lastChild) {
    range.setEndAfter(endEl);
  } else {
    range.setEnd(last.node, endOffset);
  }

  try {
    const frag = range.extractContents();
    span.appendChild(frag);
    range.insertNode(span);
  } catch (_) {
    // 兜底：极端跨结构边界时退回逐节点包裹。
    for (const entry of targets) {
      let textNode = entry.node;
      const localStart = Math.max(0, rawStart - entry.start);
      const localEnd = Math.min(textNode.nodeValue.length, rawEnd - entry.start);
      if (localEnd <= localStart) continue;
      if (localEnd < textNode.nodeValue.length) textNode.splitText(localEnd);
      if (localStart > 0) textNode = textNode.splitText(localStart);
      const fallback = span.cloneNode(false);
      textNode.parentNode.insertBefore(fallback, textNode);
      fallback.appendChild(textNode);
    }
  }
}

function findSentenceAtTime(sentences, t) {
  if (!Array.isArray(sentences) || !sentences.length) return -1;
  let lo = 0;
  let hi = sentences.length - 1;
  let best = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (sentences[mid].start <= t + 0.05) {
      best = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  if (best >= 0 && t <= sentences[best].end + 0.35) return best;
  return -1;
}

class AudioSyncMethods {
  setupAudioSync() {
    this.audioSyncCache = new Map();
    this.audioSyncActiveIdx = new WeakMap();
    this.audioSyncBinding = new WeakMap();
    this.audioSyncRepeatCount = 1;
    this.audioSyncRepeatState = { idx: -1, done: 0 };
    this.audioSyncLastScroll = 0;

    // 旁路时间戳 JSON 变更时清缓存，并解包已打开页面里的旧句子 span 以便自动重绑。
    const invalidate = file => {
      if (!file?.path?.endsWith(".timestamps.json")) return;
      this.audioSyncCache.delete(file.path);
      for (const leaf of this.app.workspace.getLeavesOfType("markdown")) {
        const notePath = leaf?.view?.file?.path;
        if (!notePath || this.timestampPathFor(notePath) !== file.path) continue;
        const root = leaf.view.containerEl;
        if (!root) continue;
        this.unwrapAudioSyncSpans(root);
        void this.ensureBoundForContainer(root, notePath);
      }
    };
    this.registerEvent(this.app.vault.on("modify", invalidate));
    this.registerEvent(this.app.vault.on("delete", invalidate));
    this.registerEvent(this.app.vault.on("create", invalidate));

    // 插件加载/重载时，主动为已打开的阅读视图补绑句子，无需手动重开笔记。
    this.app.workspace.onLayoutReady(() => {
      for (const leaf of this.app.workspace.getLeavesOfType("markdown")) {
        const notePath = leaf?.view?.file?.path;
        const root = leaf?.view?.containerEl;
        if (notePath && root && this.timestampPathFor(notePath)) {
          void this.ensureBoundForContainer(root, notePath);
        }
      }
    });

    // 检测用户手动滚轮，4 秒内不自动抢滚。
    this.registerDomEvent(document, "wheel", () => {
      this.audioSyncLastScroll = Date.now();
    }, { passive: true, capture: true });

    // 阅读视图仅在纯按住 Command（且无文本选区、未组合快捷键）时显示手指定位样式，Command+单击立即跳播对应句子。
    const setCmdHeld = held => {
      document.body.classList.toggle("hd-sync-cmd", Boolean(held));
    };
    const hasSelection = () => {
      const sel = window.getSelection();
      return Boolean(sel && !sel.isCollapsed);
    };
    this.registerDomEvent(window, "keydown", event => {
      if (event.key === "Meta" && !event.ctrlKey && !event.altKey && !event.shiftKey && !hasSelection()) {
        setCmdHeld(true);
      } else {
        setCmdHeld(false);
      }
    });
    this.registerDomEvent(window, "keyup", event => {
      if (event.key === "Meta" || !event.metaKey) setCmdHeld(false);
    });
    this.registerDomEvent(window, "pointermove", event => {
      if (document.body.classList.contains("hd-sync-cmd") && !event.metaKey) setCmdHeld(false);
    }, { passive: true });
    this.registerDomEvent(document, "selectionchange", () => {
      if (document.body.classList.contains("hd-sync-cmd") && hasSelection()) setCmdHeld(false);
    });
    this.registerDomEvent(window, "blur", () => setCmdHeld(false));
    this.registerDomEvent(document, "visibilitychange", () => {
      if (document.hidden) setCmdHeld(false);
    });

    this.registerDomEvent(document, "click", event => {
      if (!event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) {
        if (document.body.classList.contains("hd-sync-cmd") && !event.metaKey) setCmdHeld(false);
        return;
      }
      const target = event.target;
      if (!(target instanceof Element)) return;
      const preview = target.closest(".markdown-preview-view");
      if (!preview) return;
      const sent = target.closest(".hd-sync-sent");
      if (!sent) return;
      if (target.closest("a, button, input, .audio-playback-btn")) return;

      const idx = Number(sent.dataset.hdIdx);
      const start = Number(sent.dataset.hdStart);
      const end = Number(sent.dataset.hdEnd);
      if (!Number.isFinite(start)) return;

      const sel = window.getSelection();
      if (sel && !sel.isCollapsed) return;

      event.preventDefault();
      this.audioSyncJumpTo(preview.closest(".workspace-leaf-content"), { idx, start, end });
    });

    this.register(() => {
      setCmdHeld(false);
      this.audioSyncCache.clear();
    });
  }

  timestampPathFor(notePath) {
    if (!notePath || !isInScope(notePath) || !notePath.endsWith(".md")) return "";
    const rel = notePath.slice("a. language/".length, -3);
    const base = rel.split("/").pop();
    if (!base) return "";
    return `a. language/20. resource/${rel}/audio/${base}.timestamps.json`;
  }

  async loadTimestampsForNote(notePath) {
    const tsPath = this.timestampPathFor(notePath);
    if (!tsPath) return null;
    const file = this.app.vault.getAbstractFileByPath(tsPath);
    if (!file) return null;
    if (this.audioSyncCache.has(tsPath)) return this.audioSyncCache.get(tsPath);
    try {
      const raw = await this.app.vault.cachedRead(file);
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) return null;
      const items = parsed
        .filter(x => x && typeof x.text === "string" && Number.isFinite(Number(x.start)) && Number.isFinite(Number(x.end)))
        .map((x, idx) => ({
          idx,
          start: Number(x.start),
          end: Number(x.end),
          text: x.text,
          norm: normText(x.text),
          p: typeof x.p === "string" ? normText(x.p) : "",
        }));
      this.audioSyncCache.set(tsPath, items);
      return items;
    } catch (error) {
      console.error("[HighlightDecompose] Failed to load timestamps", tsPath, error);
      return null;
    }
  }

  hasAudioSyncForContainer(container) {
    const notePath = this.notePathForContainer(container);
    if (!notePath) return false;
    const tsPath = this.timestampPathFor(notePath);
    return Boolean(tsPath && this.app.vault.getAbstractFileByPath(tsPath));
  }

  notePathForContainer(container) {
    if (!container) return "";
    const leaves = this.app.workspace.getLeavesOfType("markdown");
    for (const leaf of leaves) {
      if (leaf?.view?.containerEl && (leaf.view.containerEl === container || leaf.view.containerEl.contains(container) || container.contains(leaf.view.containerEl))) {
        return leaf.view.file?.path || "";
      }
    }
    return this.app.workspace.getActiveFile?.()?.path || "";
  }

  async bindAudioSyncSentences(el, sourcePath) {
    if (!el || el.closest(".hd-tooltip")) return;
    const items = await this.loadTimestampsForNote(sourcePath);
    if (!items || !items.length || this.unloading) return;

    const paragraphs = el.matches("p") ? [el] : [...el.querySelectorAll("p")];
    for (const p of paragraphs) {
      if (p.closest("table, pre, code, .internal-embed, blockquote")) continue;
      if (p.querySelector(".hd-sync-sent")) continue;
      const pNorm = normText(p.textContent || "");
      if (!pNorm || pNorm.length < 4) continue;

      // 优先筛选属于当前段落的时间戳项（解决对话里多处出现 "Yes." / "Hmm." 等短句的歧义）。
      const hasParaTags = items.some(x => x.p);
      const candidates = hasParaTags
        ? items.filter(x => !x.p || x.p === pNorm || pNorm.startsWith(x.p) || x.p.startsWith(pNorm))
        : items;
      const pool = candidates.length ? candidates : items;

      // 找出落在本段内的所有时间戳句子（允许连续匹配）。
      const matched = [];
      let cursor = 0;
      for (const item of pool) {
        if (!item.norm) continue;
        const pos = pNorm.indexOf(item.norm, cursor);
        if (pos !== -1) {
          matched.push({ item, normStart: pos, normEnd: pos + item.norm.length });
          cursor = pos + item.norm.length;
        }
      }
      if (!matched.length) continue;

      // 反向从后往前包裹，避免前面的文本节点切分偏移影响后面的区间。
      const { nodes, map } = buildTextMap(p);
      for (let i = matched.length - 1; i >= 0; i--) {
        const { item, normStart, normEnd } = matched[i];
        const rawStart = map[normStart];
        const rawEnd = (map[normEnd - 1] ?? rawStart) + 1;
        if (!Number.isFinite(rawStart) || !Number.isFinite(rawEnd) || rawEnd <= rawStart) continue;
        wrapRawRange(p, nodes, rawStart, rawEnd, item);
      }
    }

    // 懒加载段落刚绑定完时，若当前正在播放该段内的句子，立即补亮。
    const container = el.closest?.(".workspace-leaf-content");
    if (container) {
      const audio = container.querySelector("audio[controls]") || this.audioControlTarget?.();
      if (audio && Number.isFinite(audio.currentTime) && audio.currentTime > 0) {
        const curIdx = findSentenceAtTime(items, audio.currentTime);
        if (curIdx >= 0 && el.querySelector(`.hd-sync-sent[data-hd-idx="${curIdx}"]`)) {
          this.highlightPlayingSentence(container, curIdx, false);
        }
      }
    }
  }

  leafForContainer(container) {
    if (!container) return null;
    for (const leaf of this.app.workspace.getLeavesOfType("markdown")) {
      if (leaf?.view?.containerEl && (leaf.view.containerEl === container || leaf.view.containerEl.contains(container) || container.contains(leaf.view.containerEl))) {
        return leaf;
      }
    }
    return null;
  }

  async scrollVirtualizedToItem(container, notePath, item) {
    const leaf = this.leafForContainer(container);
    const previewMode = leaf?.view?.previewMode;
    const file = notePath ? this.app.vault.getAbstractFileByPath(notePath) : null;
    if (!previewMode?.applyScroll || !file || !item) return false;
    try {
      const source = await this.app.vault.cachedRead(file);
      const lines = source.split("\n");
      const pTag = item.p || "";
      const needle = item.norm || "";
      let targetLine = -1;
      for (let i = 0; i < lines.length; i++) {
        const plain = normText(lines[i].replace(/==/g, "").replace(/<\/?u>/g, "").replace(/\*\*/g, ""));
        if (!plain) continue;
        if (pTag && (plain === pTag || plain.startsWith(pTag) || pTag.startsWith(plain)) && (!needle || plain.includes(needle))) {
          targetLine = i;
          break;
        }
      }
      if (targetLine < 0 && needle) {
        for (let i = 0; i < lines.length; i++) {
          const plain = normText(lines[i].replace(/==/g, "").replace(/<\/?u>/g, "").replace(/\*\*/g, ""));
          if (plain.includes(needle)) { targetLine = i; break; }
        }
      }
      if (targetLine < 0) return false;
      previewMode.applyScroll(Math.max(0, targetLine - 3));
      return true;
    } catch (_) {
      return false;
    }
  }

  unwrapAudioSyncSpans(root) {
    if (!root) return;
    for (const span of [...root.querySelectorAll(".hd-sync-sent")]) {
      const parent = span.parentNode;
      if (!parent) continue;
      while (span.firstChild) parent.insertBefore(span.firstChild, span);
      parent.removeChild(span);
      parent.normalize();
    }
    this.audioSyncActiveIdx.delete(root);
  }

  async ensureBoundForContainer(container, notePath) {
    if (!container?.isConnected || !notePath) return;
    const preview = container.querySelector(".markdown-preview-view");
    if (!preview) return;
    const hasUnbound = [...preview.querySelectorAll("p")].some(
      p => !p.closest("table, pre, code, .internal-embed, blockquote") && !p.querySelector(".hd-sync-sent") && normText(p.textContent || "").length >= 4
    );
    if (!hasUnbound) return;
    const running = this.audioSyncBinding.get(container);
    if (running) { await running; return; }
    const task = this.bindAudioSyncSentences(preview, notePath).finally(() => {
      if (this.audioSyncBinding.get(container) === task) this.audioSyncBinding.delete(container);
    });
    this.audioSyncBinding.set(container, task);
    await task;
  }

  async audioSyncLocate(container) {
    const target = container || this.app.workspace.getMostRecentLeaf?.()?.view?.containerEl;
    if (!target?.isConnected) return;
    const audio = target.querySelector("audio[controls]") || this.audioControlTarget?.();
    const notePath = this.notePathForContainer(target);
    const items = await this.loadTimestampsForNote(notePath);
    if (!audio || !items || !items.length) return;

    this.audioSyncLastScroll = 0;
    const t = audio.currentTime || 0;
    let idx = findSentenceAtTime(items, t);
    if (idx < 0) {
      idx = items.findIndex(s => s.start >= t);
      if (idx < 0) idx = items.length - 1;
    }

    const focusSpan = () => {
      const spans = [...target.querySelectorAll(`.hd-sync-sent[data-hd-idx="${idx}"]`)];
      if (!spans.length) return false;
      for (const el of target.querySelectorAll(".hd-sync-sent.hd-sync-playing")) {
        el.classList.remove("hd-sync-playing");
      }
      for (const s of spans) s.classList.add("hd-sync-playing");
      this.audioSyncActiveIdx.set(target, idx);
      spans[0].scrollIntoView({ behavior: "smooth", block: "center" });
      return true;
    };

    if (focusSpan()) return;
    await this.ensureBoundForContainer(target, notePath);
    if (focusSpan()) return;
    const scrolled = await this.scrollVirtualizedToItem(target, notePath, items[idx]);
    if (!scrolled) return;
    for (const delay of [80, 200, 450]) {
      setTimeout(() => { void this.ensureBoundForContainer(target, notePath).then(() => focusSpan()); }, delay);
    }
  }

  audioSyncJumpTo(container, range) {
    const audio = container?.querySelector("audio[controls]") || this.audioControlTarget?.();
    if (!audio) return;
    const seekAndPlay = () => {
      const targetTime = Number.isFinite(audio.duration) ? Math.max(0, Math.min(audio.duration, range.start)) : Math.max(0, range.start);
      audio.currentTime = targetTime;
      this.audioSyncRepeatState = { idx: range.idx, done: 0 };
      audio.play().catch(error => console.error("[HighlightDecompose] Audio sync play failed", error));
      this.highlightPlayingSentence(container, range.idx, false);
    };
    if (audio.readyState >= 1) seekAndPlay();
    else {
      audio.addEventListener("loadedmetadata", seekAndPlay, { once: true });
      audio.load();
    }
  }

  highlightPlayingSentence(container, idx, allowScroll) {
    if (!container?.isConnected) return;
    const prev = this.audioSyncActiveIdx.get(container);
    if (prev === idx) return;
    for (const el of container.querySelectorAll(".hd-sync-sent.hd-sync-playing")) {
      el.classList.remove("hd-sync-playing");
    }
    if (idx < 0) {
      this.audioSyncActiveIdx.set(container, -1);
      return;
    }
    const spans = [...container.querySelectorAll(`.hd-sync-sent[data-hd-idx="${idx}"]`)];
    if (!spans.length) {
      // 长文虚拟滚动尚未渲染出该段时，不锁死 activeIdx，以便段落加载后立即补亮。
      this.audioSyncActiveIdx.set(container, -1);
      if (allowScroll && Date.now() - this.audioSyncLastScroll > 4000) {
        const notePath = this.notePathForContainer(container);
        const items = this.audioSyncCache.get(this.timestampPathFor(notePath));
        if (items?.[idx]) void this.scrollVirtualizedToItem(container, notePath, items[idx]);
      }
      return;
    }
    this.audioSyncActiveIdx.set(container, idx);
    for (const s of spans) s.classList.add("hd-sync-playing");
    if (allowScroll && Date.now() - this.audioSyncLastScroll > 4000) {
      const preview = container.querySelector(".markdown-preview-view");
      if (preview) {
        const pRect = preview.getBoundingClientRect();
        const sRect = spans[0].getBoundingClientRect();
        if (sRect.top < pRect.top + 80 || sRect.bottom > pRect.bottom - 120) {
          spans[0].scrollIntoView({ behavior: "smooth", block: "center" });
        }
      }
    }
  }

  async handleAudioSyncTimeUpdate(audio, container) {
    if (!audio || !container?.isConnected) return;
    const notePath = this.notePathForContainer(container);
    if (!notePath) return;
    const items = await this.loadTimestampsForNote(notePath);
    if (!items || !items.length) return;

    const t = audio.currentTime || 0;
    const idx = findSentenceAtTime(items, t);
    if (this.audioSyncRepeatCount > 1 && !audio.paused && !audio.ended) {
      let st = this.audioSyncRepeatState;
      if (st.idx < 0 && idx >= 0) {
        st = this.audioSyncRepeatState = { idx, done: 0 };
      }
      const curSent = st.idx >= 0 ? items[st.idx] : null;
      if (curSent) {
        if (t >= curSent.end - 0.08) {
          if (st.done + 1 < this.audioSyncRepeatCount) {
            st.done += 1;
            audio.currentTime = curSent.start;
            this.highlightPlayingSentence(container, st.idx, false);
            return;
          }
          if (idx >= 0 && idx !== st.idx) {
            this.audioSyncRepeatState = { idx, done: 0 };
          }
        } else if (idx >= 0 && idx !== st.idx && (t < curSent.start - 0.5 || idx > st.idx)) {
          this.audioSyncRepeatState = { idx, done: 0 };
        }
      }
    } else if (idx >= 0 && this.audioSyncRepeatState.idx !== idx) {
      this.audioSyncRepeatState = { idx, done: 0 };
    }

    if (idx >= 0 && !container.querySelector(`.hd-sync-sent[data-hd-idx="${idx}"]`)) {
      await this.ensureBoundForContainer(container, notePath);
    }
    this.highlightPlayingSentence(container, idx, !audio.paused && !audio.ended);
  }

  async audioSyncStep(container, delta) {
    const audio = container?.querySelector("audio[controls]") || this.audioControlTarget?.();
    if (!audio) return;
    const notePath = this.notePathForContainer(container);
    const items = await this.loadTimestampsForNote(notePath);
    if (!items || !items.length) return;

    const t = audio.currentTime || 0;
    let cur = findSentenceAtTime(items, t);
    if (cur < 0) {
      cur = items.findIndex(s => s.start > t);
      if (cur < 0) cur = items.length - 1;
      else if (delta < 0) cur = Math.max(0, cur - 1);
    }
    const nextIdx = Math.max(0, Math.min(items.length - 1, cur + delta));
    this.audioSyncJumpTo(container, items[nextIdx]);
  }

  audioSyncSetRepeat(count) {
    const n = Math.max(1, Number(count) || 1);
    this.audioSyncRepeatCount = n;
    this.audioSyncRepeatState.done = 0;
    return n;
  }
}

module.exports = { AudioSyncMethods, findSentenceAtTime };

},
"audio/plugin": function (module, exports, require) {
// 耳机点读（原 table-sound 插件，2026-10-05 并入）：作为 hd 插件的子组件加载（addChild），设置存在同一份 data.json。
const { Plugin } = require("obsidian");
const { installMixins } = require("../mixin");
const { collectChangedTables, mutationHasExternalDomChange } = require("./dom");
const { invalidateAudioFileIndex } = require("./lookup");
const { getSettings } = require("./settings");
const { TableSoundSettingTab } = require("./settingsTab");
const { RuleMethods } = require("./features/rules");
const { PlaybackMethods } = require("./features/playback");
const { ResolveMethods } = require("./features/resolve");
const { TableMethods } = require("./features/tables");
const { SettingsStoreMethods } = require("./features/settingsStore");
const { isScoreMeaningCell } = require("../shared/headers");

class TableSoundPlugin extends Plugin {
  async onload() {
    await this.loadSettings();
    this.addSettingTab(new TableSoundSettingTab(this.app, this));

    this.scheduled = false;
    this.debounceTimer = null;
    this.viewObservers = new Map();
    this.pendingTables = new Set();
    this.pendingAudioTables = new Set();
    this.pendingFullUpdate = false;
    this.audioBindingFrame = null;
    this.updateFrame = null;

    this.queueAudioBinding = (table) => {
      this.pendingAudioTables.add(table);
      if (this.audioBindingFrame !== null) return;
      // 耳机按钮推迟到下一帧补，不和表格首帧绘制争抢。
      this.audioBindingFrame = requestAnimationFrame(() => {
        this.audioBindingFrame = null;
        const contexts = this.getManagedContexts();
        const tables = Array.from(this.pendingAudioTables);
        this.pendingAudioTables.clear();
        for (const pendingTable of tables) {
          const matchedCtx = contexts.find((ctx) => ctx.root.contains(pendingTable));
          if (matchedCtx) {
            this.bindAudioButtons(pendingTable, matchedCtx);
          }
        }
      });
    };

    this.runScheduledUpdate = () => {
      const tables = this.pendingFullUpdate ? null : Array.from(this.pendingTables);
      this.pendingTables.clear();
      this.pendingFullUpdate = false;
      try {
        this.updateManagedTables(tables);
      } catch (err) {
        console.error("[TableSound] Table update error:", err);
      } finally {
        // DOM 变动异常时也必须释放调度锁，否则后续 Live Preview 更新会永久停滞。
        this.scheduled = false;
      }
    };

    // Register exclusive audio playback state.
    this.currentPlayingAudio = null;
    this.currentPlayingCell = null;
    this.playingCellDescriptor = null;
    this.playingCellToken = 0;
    this.isPaused = false;
    this.pauseWaiters = [];
    this.currentBlobUrl = null;
    this.currentPlayRequest = null;
    this.currentPlaybackResolve = null;
    this.hoveredAudioCell = null;
    this.audioOwner = null;

    this.addCommand({
      id: "toggle-playback-pause",
      name: "暂停 / 继续当前播放",
      callback: () => this.togglePlaybackPause(),
    });

    this.addCommand({
      id: "report-missing-audio",
      name: "体检：列出当前笔记缺失音频的单元格",
      callback: () => this.reportMissingAudio(),
    });

    // 按 Escape 键停止当前正在播放的音频
    this.registerDomEvent(window, "keydown", (e) => {
      if (e.key === "Escape") {
        if (this.currentPlayingAudio || this.currentPlayRequest) {
          this.stopCurrentAudio();
        }
      }
    });

    // 桌面端：鼠标悬停到绑定音频的单元格（如单词格）直接发音；移到另一格立即切换，移开立即停止。
    if (typeof document !== "undefined") {
      const toHoverElement = (target) => (target && target.nodeType === 1 ? target : target && target.parentElement);
      const resolveHoverAudioCell = (target) => {
        if (document.body && document.body.classList.contains("is-mobile")) return null;
        const el = toHoverElement(target);
        if (!el || typeof el.closest !== "function") return null;
        if (el.closest(".hd-tooltip")) return null;
        const cell = el.closest("td[data-audio-bound], th[data-audio-bound]");
        if (!cell || typeof cell.__tableSoundPlayFn !== "function") return null;
        // 正在 Live Preview 编辑该单元格时不打断输入。
        if (cell.querySelector(".cm-editor")) return null;
        return cell;
      };
      this.hoverTableAudio = (target) => {
        const cell = resolveHoverAudioCell(target);
        if (cell === this.hoveredAudioCell) return;
        this.hoveredAudioCell = cell;
        if (!cell) {
          this.stopCurrentAudio("table-hover");
          return;
        }
        cell.__tableSoundPlayFn({ fromHover: true });
      };
      this.clearHoverTableAudio = () => {
        if (!this.hoveredAudioCell) return;
        this.hoveredAudioCell = null;
        this.stopCurrentAudio("table-hover");
      };
      this.registerDomEvent(document, "mouseover", (e) => this.hoverTableAudio(e.target));
      this.registerDomEvent(document, "mouseleave", () => this.clearHoverTableAudio());
      this.registerDomEvent(window, "blur", () => this.clearHoverTableAudio());
    }

    // 移动端表格模式：轻点有发音行的词头列等非评分解释单元格直接播放本行读音，不唤起软键盘（滑动滚动照常放行）；
    // 含「评分」列的释义格交给 tableScoreEdit 做左右轻点加减分。
    if (typeof document !== "undefined") {
      let mobileTap = null;
      let lastHandledTap = { td: null, time: 0 };
      const toElement = (target) => (target && target.nodeType === 1 ? target : target && target.parentElement);
      const resolveRowAudio = (target) => {
        if (!document.body || !document.body.classList.contains("is-mobile")) return null;
        const el = toElement(target);
        if (!el || typeof el.closest !== "function") return null;
        if (el.closest(".audio-playback-btn, a, button, input, textarea")) return null;
        const td = el.closest("td");
        if (!td) return null;
        const table = td.closest("table");
        if (table && isScoreMeaningCell(table, td)) return null;
        if (td.hasAttribute("data-audio-bound") && typeof td.__tableSoundPlayFn === "function") {
          return { td, audioCell: td };
        }
        const row = td.closest("tr");
        const audioCell = row && row.querySelector("td[data-audio-bound]");
        if (!audioCell || typeof audioCell.__tableSoundPlayFn !== "function") return null;
        return { td, audioCell };
      };
      this.registerDomEvent(document, "touchstart", (e) => {
        if (!e.touches || e.touches.length !== 1) { mobileTap = null; return; }
        const hit = resolveRowAudio(e.target);
        if (!hit) { mobileTap = null; return; }
        const t = e.touches[0];
        mobileTap = { ...hit, x: t.clientX, y: t.clientY, moved: false };
      }, { capture: true, passive: true });
      this.registerDomEvent(document, "touchmove", (e) => {
        if (!mobileTap || !e.touches || !e.touches[0]) return;
        const t = e.touches[0];
        if (Math.hypot(t.clientX - mobileTap.x, t.clientY - mobileTap.y) > 8) mobileTap.moved = true;
      }, { capture: true, passive: true });
      this.registerDomEvent(document, "touchend", (e) => {
        const tap = mobileTap;
        mobileTap = null;
        if (!tap || tap.moved) return;
        const hit = resolveRowAudio(e.target);
        if (hit && hit.td !== tap.td) return;
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        lastHandledTap = { td: tap.td, time: Date.now() };
        if (document.activeElement && typeof document.activeElement.blur === "function") {
          document.activeElement.blur();
        }
        tap.audioCell.__tableSoundPlayFn();
        if (typeof this.onMobileTableTap === "function") {
          this.onMobileTableTap(tap.td, e);
        }
      }, { capture: true, passive: false });
      this.registerDomEvent(document, "touchcancel", () => { mobileTap = null; }, { capture: true, passive: true });
      const swallowAfterTap = (e) => {
        if (!lastHandledTap.td || Date.now() - lastHandledTap.time > 500) return;
        const el = toElement(e.target);
        const td = el && el.closest && el.closest("td");
        if (td === lastHandledTap.td) {
          e.preventDefault();
          e.stopPropagation();
          e.stopImmediatePropagation();
        }
      };
      for (const evt of ["pointerup", "mousedown", "mouseup", "click"]) {
        this.registerDomEvent(document, evt, swallowAfterTap, { capture: true });
      }
      this.registerDomEvent(document, "focusin", (e) => {
        if (!lastHandledTap.td || Date.now() - lastHandledTap.time > 500) return;
        const el = toElement(e.target);
        if (el && typeof el.blur === "function") el.blur();
      }, { capture: true });
    }

    // Debounce table processing while Markdown views update.
    this.requestUpdate = (immediate = false, tables = null) => {
      if (tables === null) {
        this.pendingFullUpdate = true;
        this.pendingTables.clear();
      } else if (!this.pendingFullUpdate) {
        for (const table of tables) this.pendingTables.add(table);
      }
      if (immediate) {
        if (!this.scheduled) {
          this.scheduled = true;
          this.updateFrame = requestAnimationFrame(() => {
            this.updateFrame = null;
            this.runScheduledUpdate();
          });
        }
        return;
      }

      if (this.debounceTimer) clearTimeout(this.debounceTimer);
      this.debounceTimer = setTimeout(() => {
        if (!this.scheduled) {
          this.scheduled = true;
          this.updateFrame = requestAnimationFrame(() => {
            this.updateFrame = null;
            this.runScheduledUpdate();
          });
        }
      }, getSettings().updateDebounceMs);
    };

    // 为每个当前可见的 Markdown 视图各挂一个观察者。
    // 旧实现只认 .workspace-leaf.mod-active，分屏时未聚焦的那一栏
    // 从不更新，新开的第二栏在点进去之前答案是露着的。
    this.syncViewObservers = () => {
      const roots = new Set(this.getManagedContexts().map((ctx) => ctx.root));

      for (const [root, observer] of this.viewObservers) {
        if (roots.has(root)) continue;
        observer.disconnect();
        this.viewObservers.delete(root);
      }

      for (const root of roots) {
        if (this.viewObservers.has(root)) continue;
        const observer = new MutationObserver((mutations) => {
          // 忽略本插件插入/移除耳机按钮造成的变动，避免自己唤醒自己。
          if (!mutations.some(mutationHasExternalDomChange)) return;
          // 高亮先当帧补回来，不等 debounce，否则重建瞬间会闪掉一段。
          this.reassertPlayingHighlight();
          const changedTables = collectChangedTables(mutations, root);
          if (changedTables.size > 0) this.requestUpdate(false, changedTables);
        });
        observer.observe(root, { childList: true, subtree: true });
        this.viewObservers.set(root, observer);
      }
    };

    // Stop playback when leaving the current note.
    this.registerEvent(
      this.app.workspace.on("active-leaf-change", () => {
        this.managedContextsCache = null;
        this.stopCurrentAudio();
        this.syncViewObservers();
        this.requestUpdate(true);
      })
    );

    // 同一标签页里切换阅读 / 编辑模式不会触发 active-leaf-change，
    // 但可见容器换了一个，必须重新接管，否则切过去的那一侧没有耳机。
    this.registerEvent(
      this.app.workspace.on("layout-change", () => {
        this.managedContextsCache = null;
        this.syncViewObservers();
        this.requestUpdate(true);
      })
    );

    this.register(() => {
      if (this.debounceTimer) clearTimeout(this.debounceTimer);
      for (const observer of this.viewObservers.values()) observer.disconnect();
      this.viewObservers.clear();
      if (this.audioBindingFrame !== null) cancelAnimationFrame(this.audioBindingFrame);
      if (this.updateFrame !== null) cancelAnimationFrame(this.updateFrame);
      this.pendingAudioTables.clear();
    });

    // 库结构变化（新生成音频、重命名、删除）后让音频索引失效，下次查找时重建。
    this.registerEvent(this.app.vault.on("create", invalidateAudioFileIndex));
    this.registerEvent(this.app.vault.on("delete", invalidateAudioFileIndex));
    this.registerEvent(this.app.vault.on("rename", invalidateAudioFileIndex));

    this.syncViewObservers();
    this.requestUpdate(false);
  }
  onunload() {
    this.hoveredAudioCell = null;
    this.stopCurrentAudio();
    invalidateAudioFileIndex();
    const tables = document.querySelectorAll("table");
    for (let index = 0; index < tables.length; index++) {
      this.clearAudioFromTable(tables[index]);
    }
  }
}

installMixins(TableSoundPlugin, RuleMethods, PlaybackMethods, ResolveMethods, TableMethods, SettingsStoreMethods);

module.exports = TableSoundPlugin;

},
"audio/settings": function (module, exports, require) {
const { AUDIO_COLUMN_TYPES, DEFAULT_AUDIO_COLUMNS, DEFAULT_EXCLUDE_RULES } = require("./constants");
const { invalidateAudioFileIndex } = require("./lookup");

const DEFAULT_SETTINGS = {
  // --- 表格识别 ---
  audioColumns: JSON.parse(JSON.stringify(DEFAULT_AUDIO_COLUMNS)),
  excludePathKeywords: [...DEFAULT_EXCLUDE_RULES.pathKeywords],
  excludeHeaderKeywords: [...DEFAULT_EXCLUDE_RULES.headerKeywords],
  excludeColumnKeywords: [...DEFAULT_EXCLUDE_RULES.columnExcludeKeywords],

  // --- 音频匹配 ---
  // 严格模式只认「文章级同名目录内的精确匹配」，命中不了直接报缺失，
  // 不做跨文章的全库模糊回退（对应知识库「不得跨文章回退读取同名音频」的约定）。

  // --- 表格显示 ---
  // 单词表最多三列 (仅显示层, 源码不动):
  //   vocabColumn1: "word" 单词 | "chunk" 语块 (靶心词紫色)
  //   vocabColumn2: "zh" 中文释义 | "en" 英文释义 (英意) | "memory" 记忆
  //   vocabColumn3: "none" 无 | "zh" 中文释义 | "memory" 记忆 | "synonym" 同义词
  vocabColumn1: "word",
  vocabColumn2: "zh",
  vocabColumn3: "none",
  // 所有含「评分」列的表格按 5 → 0 降序显示 (同分保持原顺序, 不改源码)
  sortTablesByScore: false,

  // --- 高亮显示 ---
  showListeningHighlights: false,
  showReadingHighlights: false,
  showListeningQuestionHighlights: false,
  showReadingQuestionHighlights: false,
  // 听说读写各自的开关: 读听隐藏已收录词, 写说隐藏全部正文高亮; 不隐藏 ==, 卡片与朗读照常。
  hideReadingArticleHighlights: false,
  hideListeningArticleHighlights: false,
  hideWritingArticleHighlights: false,
  hideSpeakingArticleHighlights: false,

  // --- 悬停朗读 ---
  listeningHoverAudio: true,
  readingHoverAudio: false,
  writingHoverAudio: false,
  speakingHoverAudio: false,

  // --- 播放 ---
  playbackRate: 1,
  phonemeGapMs: 300,

  updateDebounceMs: 32,
};

let runtimeSettings = { ...DEFAULT_SETTINGS };

let audioColumnLookup = buildAudioColumnLookup(DEFAULT_SETTINGS.audioColumns);

// 配置按类型分组便于阅读，运行时按列名查找，因此建一份反向索引。
function buildAudioColumnLookup(grouped) {
  const lookup = new Map();
  for (const type of Object.keys(grouped || {})) {
    for (const name of grouped[type] || []) lookup.set(name, type);
  }
  return lookup;
}

function getSettings() {
  return runtimeSettings;
}

function applyRuntimeSettings(next) {
  runtimeSettings = next;
  audioColumnLookup = buildAudioColumnLookup(next.audioColumns);
  invalidateAudioFileIndex();
}

// --- 设置面板用的文本序列化助手 ---------------------------------------
function parseListText(text) {
  return String(text || "")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
}

function serializeListText(list) {
  return (list || []).join("\n");
}

// 逗号分隔的一行列表，用于列名、关键词这类短条目。
function parseCsvList(text) {
  return String(text || "")
    .split(/[,，\n]/)
    .map((item) => item.trim())
    .filter(Boolean);
}

function serializeCsvList(list) {
  return (list || []).join(", ");
}

// 「类型: 名称1, 名称2」逐行分组
function parseGroupedText(text) {
  const grouped = {};
  for (const line of parseListText(text)) {
    const at = line.indexOf(":");
    if (at === -1) continue;
    const type = line.slice(0, at).trim();
    if (!AUDIO_COLUMN_TYPES.includes(type)) continue;
    grouped[type] = parseCsvList(line.slice(at + 1));
  }
  return grouped;
}

function serializeGroupedText(grouped) {
  return AUDIO_COLUMN_TYPES
    .filter((type) => (grouped || {})[type] && grouped[type].length)
    .map((type) => `${type}: ${serializeCsvList(grouped[type])}`)
    .join("\n");
}

function getAudioColumnLookup() {
  return audioColumnLookup;
}

module.exports = { DEFAULT_SETTINGS, buildAudioColumnLookup, getSettings, applyRuntimeSettings, parseListText, serializeListText, parseCsvList, serializeCsvList, parseGroupedText, serializeGroupedText, getAudioColumnLookup };

},
"audio/settingsTab": function (module, exports, require) {
const { Platform, PluginSettingTab, Setting, Notice } = require("obsidian");
const { DEFAULT_SETTINGS } = require("./settings");

class TableSoundSettingTab extends PluginSettingTab {
  constructor(app, plugin) {
    super(app, plugin);
    this.plugin = plugin;
  }

  display() {
    const { containerEl } = this;
    const settings = this.plugin.settings;
    const save = async () => this.plugin.saveSettings();
    containerEl.empty();

    // ---------- 单词表（最多三列，仅改显示，源码不动） ----------
    new Setting(containerEl).setName("单词表").setHeading();
    const dropdown = (name, desc, key, options) => new Setting(containerEl)
      .setName(name)
      .setDesc(desc)
      .addDropdown((d) => {
        for (const [value, label] of options) d.addOption(value, label);
        d.setValue(settings[key]).onChange(async (value) => {
          settings[key] = value;
          await save();
        });
      });
    dropdown("第一列", "展示单词, 或展示本行语块 (语块中的靶心词紫色高亮)", "vocabColumn1",
      [["word", "单词"], ["chunk", "语块"]]);
    dropdown("第二列", "展示中文释义, 或展示英文释义 (英意), 或展示记忆", "vocabColumn2",
      [["zh", "中文释义"], ["en", "英文释义"], ["memory", "记忆"]]);
    dropdown("第三列", "不显示, 或显示中文释义, 或显示记忆, 或显示同义词", "vocabColumn3",
      [["none", "无"], ["zh", "中文释义"], ["memory", "记忆"], ["synonym", "同义词"]]);
    new Setting(containerEl)
      .setName("按评分排序")
      .setDesc("将含「评分」列的表格按 5 → 0 降序显示，同分保持原顺序（仅改显示，不改源码）")
      .addToggle((toggle) => toggle.setValue(settings.sortTablesByScore).onChange(async (value) => {
        settings.sortTablesByScore = value;
        await save();
      }));

    // ---------- 音频 ----------
    // ---------- 听力 ----------
    new Setting(containerEl).setName("听力").setHeading();




    new Setting(containerEl)
      .setName("悬停朗读")
      .addToggle((toggle) => toggle.setValue(settings.listeningHoverAudio).onChange(async (value) => {
        settings.listeningHoverAudio = value;
        await save();
      }));


    // ---------- 阅读 ----------
    new Setting(containerEl).setName("阅读").setHeading();




    new Setting(containerEl)
      .setName("悬停朗读")
      .addToggle((toggle) => toggle.setValue(settings.readingHoverAudio).onChange(async (value) => {
        settings.readingHoverAudio = value;
        await save();
      }));


    for (const [label, kind] of [["写作", "Writing"], ["口语", "Speaking"]]) {
      new Setting(containerEl).setName(label).setHeading();
      const audioKey = `${kind.toLowerCase()}HoverAudio`;
      new Setting(containerEl)
        .setName("悬停朗读")
        .addToggle(toggle => toggle.setValue(settings[audioKey]).onChange(async value => {
          settings[audioKey] = value;
          await save();
        }));
    }

    new Setting(containerEl).setName("音频").setHeading();

    new Setting(containerEl)
      .setName("播放速度")
      .addSlider((slider) =>
        slider
          .setLimits(0.5, 1.5, 0.05)
          .setValue(settings.playbackRate)
          .setDynamicTooltip()
          .onChange(async (value) => {
            settings.playbackRate = value;
            await save();
          })
      );

    // ---------- 恢复默认 ----------
    new Setting(containerEl)
      .setName("恢复默认设置")
      .addButton((button) =>
        button
          .setButtonText("恢复默认")
          .setWarning()
          .onClick(async () => {
            this.plugin.settings = JSON.parse(JSON.stringify(DEFAULT_SETTINGS));
            await save();
            this.display();
            new Notice("已恢复默认设置", 2000);
          })
      );
  }
}

module.exports = { TableSoundSettingTab };

},
"audio/features/rules": function (module, exports, require) {
const { MarkdownView } = require("obsidian");
const { getSettings } = require("../settings");
const { isInScope, isPluginExcludedNote } = require("../../shared/notes");

class RuleMethods {
  // 路径黑名单：命中的笔记整篇不挂耳机。
  isPathExcluded(contextFile) {
    const activeView = this.app.workspace.getActiveViewOfType(MarkdownView);
    const file = contextFile
      || (activeView && activeView.file ? activeView.file : this.app.workspace.getActiveFile());
    if (isPluginExcludedNote(file)) return true;
    if (!file) return false;
    if (!isInScope(file)) return true;
    const path = (typeof file === "string" ? file : (file.path || "")).toLowerCase();
    if (!path) return false;
    for (const kw of getSettings().excludePathKeywords) {
      if (path.includes(kw.toLowerCase())) return true;
    }
    return false;
  }

  isReadingFile(contextFile) {
    const activeView = this.app.workspace.getActiveViewOfType(MarkdownView);
    const file = contextFile
      || (activeView && activeView.file ? activeView.file : this.app.workspace.getActiveFile());
    if (!file) return false;
    const path = (typeof file === "string" ? file : (file.path || "")).toLowerCase();
    return path.includes("02. word") || path.includes("06. reading") || path.includes("11. passages") || path.includes("10. practice/reading") || path.includes("/reading/");
  }

  // 01. base 默认把耳机留在最后一列；连音与重音笔记例外，按普通语音表挂在第一列。
  isBaseFile(contextFile) {
    const file = contextFile || this.app.workspace.getActiveFile();
    if (!file) return false;
    const path = typeof file === "string" ? file : (file.path || "");
    if (/(^|\/)01\. base\/(?:[bc]\d*\.connected[^/]*|[bd]\.prosody[^/]*|[a-jlm]\.[^/]*)\.md$/i.test(path)) return false;
    return /(^|\/)01\. base\//.test(path);
  }

  isPronunciationFile(contextFile) {
    const activeView = this.app.workspace.getActiveViewOfType(MarkdownView);
    const file = contextFile
      || (activeView && activeView.file ? activeView.file : this.app.workspace.getActiveFile());
    if (!file) return false;
    const path = (typeof file === "string" ? file : (file.path || "")).toLowerCase();
    // 只认文件名主干，不认字母序号：笔记改过序号（a./b./c.）后仍能识别。
    return path.endsWith("phonemes.md") || path.endsWith("pronunciation.md") || /(?:^|\/)01\. base\/k\.元音与辅音\.md$/i.test(path);
  }

  isPhonemesFile(contextFile) {
    const file = contextFile || this.app.workspace.getActiveFile();
    if (!file) return false;
    const path = (typeof file === "string" ? file : (file.path || "")).toLowerCase();
    return path.endsWith("a.phonemes.md") || /(?:^|\/)01\. base\/k\.元音与辅音\.md$/i.test(path);
  }

  // 表头黑名单（“同义改写”、“改写机制”等纯文本分析表）：整表不挂耳机。
  hasExcludedHeader(table) {
    const headerRow = table.querySelector("thead tr, tr:first-child");
    if (!headerRow) return false;
    const headers = headerRow.querySelectorAll("th, td");
    for (let i = 0; i < headers.length; i++) {
      const text = (headers[i].textContent || "").replace(/[\*_~`#]/g, "").trim();
      for (const hKw of getSettings().excludeHeaderKeywords) {
        if (text.includes(hKw)) return true;
      }
    }
    return false;
  }

  // 音标篇的例词/例句表由内容列识别，不再依赖音频来源状态列。
  // 基础动作与机制表仍保持纯文本；纯音标表继续走音标单元格挂载。
  isPronunciationExampleTable(table) {
    const headerRow = table.querySelector("thead tr, tr:first-child");
    if (!headerRow) return false;
    const headers = Array.from(headerRow.querySelectorAll("th, td"))
      .map((h) => (h.textContent || "").replace(/[\*_~`#]/g, "").trim());
    return ["单词", "例句", "句子", "地名"].includes(headers[0])
      || (headers.length === 2 && headers[1] === "解释");
  }

  isAudioExcluded(table, contextFile) {
    return this.isPathExcluded(contextFile) || this.hasExcludedHeader(table);
  }

  // 当前需要接管的 Markdown 视图（内容根 + 所属文件）。
  // 未聚焦但可见的分栏也会被接管；隐藏标签页（display:none，offsetParent 为 null）跳过。
  getManagedContexts() {
    // 同一帧里有四处会问同一个问题（表格更新、滚动补测、按钮绑定帧、观察者同步），
    // 而每次都要读 offsetParent/offsetHeight 触发一次布局。按帧缓存，下一帧自动作废；
    // 分栏切换会即时改变答案，所以 active-leaf-change 里显式清一次。
    if (this.managedContextsCache) return this.managedContextsCache;

    const contexts = [];
    const seen = new Set();
    const collect = (view) => {
      if (!view || !view.contentEl) return;
      if (!isInScope(view.file) || isPluginExcludedNote(view.file)) return;
      // 同一视图里编辑区与阅读区两个容器都在 DOM 中，只是其一被隐藏；
      // 编辑区排在前面，只取第一个匹配会让阅读模式整篇被当成「隐藏标签页」跳过。
      const root = Array.from(view.contentEl.querySelectorAll(
        ".markdown-source-view.is-live-preview, .markdown-preview-view"
      )).find((el) => el.offsetParent || el.offsetHeight > 0);
      if (!root || seen.has(root)) return;  // 隐藏标签页
      seen.add(root);
      // view 是算「这张表在源码里是第几张」的唯一精确来源，见 tableOrdinal()。
      contexts.push({ root, file: view.file || null, view });
    };

    for (const leaf of this.app.workspace.getLeavesOfType("markdown")) collect(leaf.view);
    this.managedContextsCache = contexts;
    requestAnimationFrame(() => { this.managedContextsCache = null; });
    return contexts;
  }
}

module.exports = { RuleMethods };

},
"audio/features/playback": function (module, exports, require) {
const { Notice } = require("obsidian");
const { playClip, prepareClipSafe, releaseClip } = require("../clip");
const { PAUSED_CELL_CLASS, PLAYING_CELL_CLASS } = require("../constants");
const { ensureArticleAudioDirsListed, findAudioFilePath, findChunkAudioPath } = require("../lookup");
const { describePlayingCell, resolvePlayingCell } = require("../playingCell");
const { getSettings } = require("../settings");
const { listeningNotePath } = require("../../shared/notes");

class PlaybackMethods {
  // 标记某个单元格为「正在播放」，同时记下可跨重建复原的坐标。
  // 返回递增令牌，调用方在 finally 里凭令牌判断该由不由自己收尾。
  markPlayingCell(cell) {
    if (!cell) return this.playingCellToken;
    this.clearPlayingCellHighlight();
    this.currentPlayingCell = cell;
    this.playingCellDescriptor = describePlayingCell(cell);
    cell.classList.add(PLAYING_CELL_CLASS);
    return ++this.playingCellToken;
  }

  isPlayingCell(cell) {
    return Boolean(cell) && cell === this.currentPlayingCell;
  }

  clearPlayingCellHighlight() {
    const descriptor = this.playingCellDescriptor;
    this.playingCellDescriptor = null;
    if (this.currentPlayingCell) {
      this.currentPlayingCell.classList.remove(PLAYING_CELL_CLASS, PAUSED_CELL_CLASS);
      this.currentPlayingCell = null;
    }
    // 高亮可能已被补写到重建后的新节点上，按坐标再擦一次，避免残留。
    const rebuilt = resolvePlayingCell(descriptor);
    if (rebuilt) rebuilt.classList.remove(PLAYING_CELL_CLASS, PAUSED_CELL_CLASS);
  }

  // 表格被 Obsidian 重建后，把高亮补回到新的单元格节点上。
  reassertPlayingHighlight() {
    const descriptor = this.playingCellDescriptor;
    if (!descriptor) return;
    if (this.currentPlayingCell &&
        this.currentPlayingCell.isConnected &&
        this.currentPlayingCell.classList.contains(PLAYING_CELL_CLASS)) {
      return;
    }
    const cell = resolvePlayingCell(descriptor);
    if (!cell) return;
    if (this.currentPlayingCell && this.currentPlayingCell !== cell) {
      this.currentPlayingCell.classList.remove(PLAYING_CELL_CLASS);
    }
    this.currentPlayingCell = cell;
    cell.classList.add(PLAYING_CELL_CLASS);
    cell.classList.toggle(PAUSED_CELL_CLASS, this.isPaused);
  }

  // ==================== 暂停 / 继续 ====================
  // 暂停不同于停止：停止会作废当前播放任务，暂停只是把这一格按住不放，
  // 恢复后从断点接着播放，不必重新点一遍。
  togglePlaybackPause() {
    if (!this.currentPlayingAudio && !this.currentPlayRequest) {
      new Notice("当前没有正在播放的音频", 1500);
      return;
    }
    if (this.isPaused) this.resumePlayback();
    else this.pausePlayback();
  }

  pausePlayback() {
    if (this.isPaused) return;
    this.isPaused = true;
    const audio = this.currentPlayingAudio;
    // awaitClipPlayback 的 onpause 只在请求已作废时才收尾，
    // 因此这里按下去不会让挂起的 Promise 提前兑现，播放任务原地暂停。
    if (audio && !audio.paused) {
      try { audio.pause(); } catch (e) {}
    }
    if (this.currentPlayingCell) this.currentPlayingCell.classList.add(PAUSED_CELL_CLASS);
  }

  resumePlayback() {
    if (!this.isPaused) return;
    this.isPaused = false;
    if (this.currentPlayingCell) this.currentPlayingCell.classList.remove(PAUSED_CELL_CLASS);
    const audio = this.currentPlayingAudio;
    if (audio && audio.paused && !audio.ended) {
      audio.play().catch(() => {});
    }
    this.wakePauseWaiters();
  }

  wakePauseWaiters() {
    const waiters = this.pauseWaiters;
    this.pauseWaiters = [];
    for (const wake of waiters) {
      try { wake(); } catch (e) {}
    }
  }

  // 同一格包含多个音标时，音标之间的间隔必须认暂停。
  async sleepRespectingPause(ms) {
    await new Promise((resolve) => setTimeout(resolve, ms));
    while (this.isPaused) {
      await new Promise((resolve) => this.pauseWaiters.push(resolve));
    }
  }

  stopCurrentAudio(expectedOwner = null) {
    if (expectedOwner && this.audioOwner !== expectedOwner) return;
    this.audioOwner = null;
    // 停止会作废当前任务，因此必须先解除暂停并唤醒所有等待者。
    this.isPaused = false;
    this.wakePauseWaiters();

    // 标记当前进行中的单音频异步请求已废弃
    if (this.currentPlayRequest) {
      this.currentPlayRequest.aborted = true;
      this.currentPlayRequest = null;
    }

    // 必须先兑现挂起的播放 Promise，再摘掉事件处理器，否则等待方永远醒不过来。
    if (this.currentPlaybackResolve) {
      const resolvePending = this.currentPlaybackResolve;
      this.currentPlaybackResolve = null;
      try { resolvePending(); } catch (e) {}
    }

    if (this.currentPlayingAudio) {
      const audio = this.currentPlayingAudio;
      audio.onended = null;
      audio.onerror = null;
      audio.onpause = null;
      try {
        audio.pause();
        audio.currentTime = 0;
        audio.src = "";
      } catch (e) {}
      this.currentPlayingAudio = null;
    }

    this.clearPlayingCellHighlight();

    if (this.currentBlobUrl) {
      try {
        URL.revokeObjectURL(this.currentBlobUrl);
      } catch (e) {}
      this.currentBlobUrl = null;
    }
  }

  async playSingleCellAudio(cell, type, context, options = {}) {
    const fromHover = Boolean(options && options.fromHover);
    // 同一格再次点击作为暂停 / 继续；悬停触发不走暂停切换，点另一格则立即停止旧音频并播放新格。
    if (!fromHover && this.isPlayingCell(cell) && (this.currentPlayingAudio || this.currentPlayRequest)) {
      this.togglePlaybackPause();
      return;
    }

    const owner = fromHover ? "table-hover" : "manual";
    this.stopCurrentAudio();
    this.audioOwner = owner;

    await ensureArticleAudioDirsListed(this.app, context && context.file);
    // 悬停期间异步列出目录后，若鼠标已离开该格或被其他播放接管，直接放弃，避免滞后发声。
    if (fromHover && (this.hoveredAudioCell !== cell || this.audioOwner !== owner)) return;
    const resolved = this.resolveAudioForCell(cell, type, context);
    if (fromHover && (!resolved || !resolved.paths || resolved.paths.length === 0)) {
      if (this.audioOwner === owner) this.audioOwner = null;
      return;
    }
    return this.playResolvedAudio(cell, resolved, { silent: fromHover, owner });
  }

  resolveListeningAudio(entry) {
    if (!entry?.sourcePath || !listeningNotePath(entry.sourcePath)) return null;
    const file = { path: entry.sourcePath };
    const forms = [entry.word, ...entry.word.split(/\s*\/\s*/)].map(word => word.replace(/\([^)]*\)/g, "").trim());
    const word = forms.map(form => findAudioFilePath(this.app, form, file)).find(Boolean);
    const chunk = findChunkAudioPath(this.app, entry.chunk, entry.word, file);
    return { label: entry.word, paths: [...new Set([word, chunk].filter(Boolean))], word, chunk };
  }

  async playResolvedAudio(cell, resolved, options = {}) {
    if (!resolved || !resolved.paths || resolved.paths.length === 0) {
      if (!options.silent) {
        const label = resolved && resolved.label ? resolved.label : "当前单元格";
        new Notice(`⚠️ [${label}] 未找到可播放音频`, 2000);
      }
      return;
    }

    if (options.owner) this.audioOwner = options.owner;
    const request = { aborted: false };
    this.currentPlayRequest = request;
    const isStillCurrent = () => !request.aborted && this.currentPlayRequest === request;
    const playingToken = this.markPlayingCell(cell);

    try {
      let prepared = prepareClipSafe(this, resolved.paths[0]);

      // 一个音标单元格可能含多个音标文件；它们仍属于当前单元格，
      // 可以逐个播放，但绝不再扫描或播放下一行。
      for (let index = 0; index < resolved.paths.length; index++) {
        if (!isStillCurrent()) {
          releaseClip(this, prepared);
          return;
        }

        const current = prepared;
        prepared = index + 1 < resolved.paths.length
          ? prepareClipSafe(this, resolved.paths[index + 1])
          : null;

        const outcome = await playClip(this, resolved.paths[index], isStillCurrent, current);
        if (outcome === "aborted" || !isStillCurrent()) {
          releaseClip(this, prepared);
          return;
        }

        if (index < resolved.paths.length - 1) {
          await this.sleepRespectingPause(getSettings().phonemeGapMs);
        }
      }
    } catch (err) {
      console.error("[TableSound] 单元格音频播放失败:", err);
    } finally {
      if (this.currentPlayRequest === request) {
        this.currentPlayRequest = null;
        this.audioOwner = null;
      }
      // 节点可能已被重建，因此凭令牌判断是否仍由本次播放负责收尾。
      if (this.playingCellToken === playingToken) this.clearPlayingCellHighlight();
    }
  }
}

module.exports = { PlaybackMethods };

},
"audio/clip": function (module, exports, require) {
const { getSettings } = require("./settings");

function applyPlaybackRate(audio) {
  const rate = Number(getSettings().playbackRate) || 1;
  if (rate > 0 && rate !== 1) audio.playbackRate = rate;
}

function prepareClip(plugin, path) {
  const audio = new Audio(plugin.app.vault.adapter.getResourcePath(path));
  audio.preload = "auto";
  applyPlaybackRate(audio);
  try { audio.load(); } catch (e) {}
  return { path, audio, blobUrl: null };
}

// 预取用：构造失败不应打断播放，返回 null 让调用方走常规路径。
function prepareClipSafe(plugin, path) {
  try {
    return prepareClip(plugin, path);
  } catch (err) {
    console.error("[TableSound] 预取失败:", path, err);
    return null;
  }
}

async function prepareClipViaBlob(plugin, path) {
  const arrayBuffer = await plugin.app.vault.adapter.readBinary(path);
  const blobUrl = URL.createObjectURL(new Blob([arrayBuffer], { type: "audio/mpeg" }));
  plugin.currentBlobUrl = blobUrl;
  const audio = new Audio(blobUrl);
  applyPlaybackRate(audio);
  return { path, audio, blobUrl };
}

function releaseClip(plugin, clip) {
  if (!clip) return;
  if (clip.blobUrl) {
    try { URL.revokeObjectURL(clip.blobUrl); } catch (e) {}
    if (plugin.currentBlobUrl === clip.blobUrl) plugin.currentBlobUrl = null;
  }
  if (plugin.currentPlayingAudio === clip.audio) plugin.currentPlayingAudio = null;
  // 中止仍在进行的缓冲并释放已缓存数据（预取后未被播放的片段尤其需要）。
  try {
    clip.audio.pause();
    clip.audio.removeAttribute("src");
    clip.audio.load();
  } catch (e) {}
}

// 等待一条音频结束，返回 "ended" | "error" | "aborted"。
// stopCurrentAudio() 通过 currentPlaybackResolve 主动兑现，
// 避免它摘掉事件处理器之后等待方永远醒不过来。
function awaitClipPlayback(plugin, audio, isStillCurrent) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (outcome) => {
      if (settled) return;
      settled = true;
      audio.onended = null;
      audio.onerror = null;
      audio.onpause = null;
      if (plugin.currentPlaybackResolve === abort) plugin.currentPlaybackResolve = null;
      resolve(outcome);
    };
    const abort = () => finish("aborted");

    plugin.currentPlaybackResolve = abort;
    audio.onended = () => finish("ended");
    audio.onerror = () => {
      const code = audio.error ? audio.error.code : "unknown";
      console.error("[TableSound] 音频加载/解码失败, code:", code);
      finish("error");
    };
    audio.onpause = () => { if (!isStillCurrent()) finish("aborted"); };
    audio.play().catch(() => finish("error"));
  });
}

// 播放一条音频。prepared 可以是 prepareClip() 预取好的片段。
// 资源地址播放失败时，回落到 Blob 再试一次，保证不会因路径编码问题彻底放不出声。
async function playClip(plugin, path, isStillCurrent, prepared) {
  if (!isStillCurrent()) {
    releaseClip(plugin, prepared);
    return "aborted";
  }

  const clip = prepared || prepareClipSafe(plugin, path);
  if (clip) {
    plugin.currentPlayingAudio = clip.audio;
    const outcome = await awaitClipPlayback(plugin, clip.audio, isStillCurrent);
    releaseClip(plugin, clip);
    if (outcome !== "error") return outcome;
    console.warn("[TableSound] 资源地址播放失败，回落到 Blob 重试:", path);
  }

  if (!isStillCurrent()) return "aborted";
  let fallback = null;
  try {
    fallback = await prepareClipViaBlob(plugin, path);
  } catch (err) {
    console.error("[TableSound] 读取音频失败:", path, err);
    return "error";
  }
  if (!isStillCurrent()) {
    releaseClip(plugin, fallback);
    return "aborted";
  }

  plugin.currentPlayingAudio = fallback.audio;
  const outcome = await awaitClipPlayback(plugin, fallback.audio, isStillCurrent);
  releaseClip(plugin, fallback);
  return outcome;
}

module.exports = { applyPlaybackRate, prepareClip, prepareClipSafe, prepareClipViaBlob, releaseClip, awaitClipPlayback, playClip };

},
"audio/playingCell": function (module, exports, require) {
const { getAudioBindingText, getContentRootOfNode, getDataRows } = require("./dom");

// 指纹只取正文文本：插件自己插入的耳机和挡板都是空文本节点，
// 因此重建前后（有无按钮）算出来的指纹一致。
function playingCellFingerprint(cell) {
  return getAudioBindingText(cell).slice(0, 160);
}

function describePlayingCell(cell) {
  if (!cell || !cell.closest) return null;
  const table = cell.closest("table");
  const root = getContentRootOfNode(cell);
  if (!table || !root) return null;
  const tableIndex = Array.from(root.querySelectorAll("table")).indexOf(table);
  const rowIndex = getDataRows(table).indexOf(cell.closest("tr"));
  if (tableIndex === -1 || rowIndex === -1) return null;
  return {
    root,
    tableIndex,
    rowIndex,
    colIndex: cell.cellIndex,
    fingerprint: playingCellFingerprint(cell),
  };
}

function resolvePlayingCell(descriptor) {
  if (!descriptor || !descriptor.root || !descriptor.root.isConnected) return null;
  const table = descriptor.root.querySelectorAll("table")[descriptor.tableIndex];
  if (!table) return null;
  const row = getDataRows(table)[descriptor.rowIndex];
  if (!row) return null;
  const cell = row.querySelectorAll("td, th")[descriptor.colIndex];
  if (!cell) return null;
  // 指纹不符说明表格结构真的改了（增删行列），宁可不高亮也不要点亮错误的格子。
  if (playingCellFingerprint(cell) !== descriptor.fingerprint) return null;
  return cell;
}

module.exports = { playingCellFingerprint, describePlayingCell, resolvePlayingCell };

},
"audio/features/resolve": function (module, exports, require) {
const { Notice } = require("obsidian");
const { getDataRows, normalizeHeaderText } = require("../dom");
const { extractAllTargetPhonemes, extractTargetPhoneme, extractTargetSentence, extractTargetWord, isKnownPhoneme } = require("../extract");
const { findAudioFilePath, findChunkAudioPath, findPhonemeAudioPath, findSentenceAudioPath } = require("../lookup");
const { listeningNotePath, sectionSourceOf } = require("../../shared/notes");

class ResolveMethods {
  resolveAudioMetadataForCell(cell, type, context) {
    if (!cell || !type) return null;

    let resolvedType = type;
    if (resolvedType === "auto") {
      const phonemes = extractAllTargetPhonemes(cell);
      if (phonemes.length > 0) {
        resolvedType = "phoneme";
      } else {
        const sentenceText = extractTargetSentence(cell);
        resolvedType = sentenceText.split(/\s+/).filter(Boolean).length >= 4
          ? "sentence"
          : "word";
      }
    }

    if (resolvedType === "word") {
      // 耳机可能挂在拆解/短语格，词头必须取配对的单词格，不能解析按钮所在格。
      const targetWord = extractTargetWord(context && context.wordCell ? context.wordCell : cell);
      if (!targetWord) return null;
      // 短语格空着时不许诺连播：整列存在不代表这一行有切片。
      const followsChunk = Boolean(
        context && context.chunkCell && extractTargetSentence(context.chunkCell)
      );
      return {
        resolvedType,
        label: targetWord,
        itemCount: followsChunk ? 2 : 1,
        followsChunk
      };
    }

    if (resolvedType === "chunk") {
      const chunkText = extractTargetSentence(cell);
      const wordCell = context ? context.wordCell : null;
      const targetWord = wordCell ? extractTargetWord(wordCell) : "";
      const label = chunkText || targetWord;
      return label ? { resolvedType, label, itemCount: 1 } : null;
    }

    if (resolvedType === "phoneme" || resolvedType === "phonetic") {
      const phonemes = extractAllTargetPhonemes(cell, resolvedType === "phonetic");
      const wordCell = context ? context.wordCell : null;
      const targetWord = wordCell ? extractTargetWord(wordCell) : "";
      if (phonemes.length === 0 && !targetWord) return null;
      return {
        resolvedType: "phoneme",
        label: phonemes.length > 0 ? phonemes.map((p) => `/${p}/`).join(" ") : targetWord,
        itemCount: Math.max(phonemes.length, 1),
      };
    }

    if (resolvedType === "sentence") {
      const sentenceText = extractTargetSentence(cell);
      return sentenceText ? { resolvedType, label: sentenceText, itemCount: 1 } : null;
    }

    return null;
  }

  resolveAudioForCell(cell, type, context) {
    if (!cell || !type) return null;
    // Central listening rows retain the original article's isolated audio directory.
    const contextFile = context?.file || this.app?.workspace?.getActiveFile?.();
    const contextPath = typeof contextFile === "string" ? contextFile : contextFile?.path || "";
    const centralListening = /(?:^|\/)02\. word\/m\. 剑雅听力真题\/音义词块\.md$/i.test(contextPath);
    const source = context?.wordCell?.querySelector?.(".hd-listening-source")?.dataset.source
      || (centralListening ? sectionSourceOf(context?.wordCell) : "");
    if (source && listeningNotePath(source)) context = { ...context, file: { path: source } };

    let resolvedType = type;
    if (resolvedType === "auto") {
      const p = extractTargetPhoneme(cell);
      if (p && (isKnownPhoneme(p) || findPhonemeAudioPath(this.app, p))) {
        resolvedType = "phoneme";
      } else {
        const w = extractTargetWord(cell);
        if (w && findAudioFilePath(this.app, w, context && context.file)) {
          resolvedType = "word";
        } else {
          const s = extractTargetSentence(cell);
          if (s && findSentenceAudioPath(this.app, s, context && context.file)) {
            resolvedType = "sentence";
          } else if (p) {
            resolvedType = "phoneme";
          } else {
            resolvedType = "word";
          }
        }
      }
    }

    if (resolvedType === "word") {
      // 耳机可能挂在拆解/短语格，词头必须取配对的单词格，不能解析按钮所在格。
      const targetWord = extractTargetWord(context && context.wordCell ? context.wordCell : cell);
      if (!targetWord) return null;
      const foundPath = findAudioFilePath(this.app, targetWord, context && context.file);
      const paths = foundPath ? [foundPath] : [];
      return {
        resolvedType: "word",
        label: targetWord,
        paths
      };
    } else if (resolvedType === "chunk") {
      const chunkText = extractTargetSentence(cell);
      const wordCell = context ? context.wordCell : null;
      const targetWord = wordCell ? extractTargetWord(wordCell) : "";
      if (!chunkText && !targetWord) return null;
      const foundPath = findChunkAudioPath(this.app, chunkText, targetWord, context && context.file);
      return {
        resolvedType: "chunk",
        label: chunkText || targetWord,
        paths: foundPath ? [foundPath] : []
      };
    } else if (resolvedType === "phoneme" || resolvedType === "phonetic") {
      const phonemes = extractAllTargetPhonemes(cell, resolvedType === "phonetic");
      const wordCell = context ? context.wordCell : null;
      const targetWord = wordCell ? extractTargetWord(wordCell) : "";

      if (phonemes.length === 0 && !targetWord) return null;

      const displayLabel = phonemes.length > 0 ? phonemes.map(p => `/${p}/`).join(" ") : targetWord;
      const foundPaths = [];
      for (const p of phonemes) {
        const pPath = findPhonemeAudioPath(this.app, p, context && context.file);
        if (pPath) foundPaths.push(pPath);
      }
      if (foundPaths.length === 0 && targetWord) {
        const wPath = findAudioFilePath(this.app, targetWord, context && context.file);
        if (wPath) foundPaths.push(wPath);
      }
      return {
        resolvedType: "phoneme",
        label: displayLabel,
        paths: foundPaths
      };
    } else if (resolvedType === "sentence") {
      const sentenceText = extractTargetSentence(cell);
      if (!sentenceText) return null;
      const foundPath = findSentenceAudioPath(this.app, sentenceText, context && context.file);
      return {
        resolvedType: "sentence",
        label: sentenceText,
        paths: foundPath ? [foundPath] : []
      };
    }

    return null;
  }

  // ==================== 缺失音频体检 ====================
  // 逐格解析当前笔记的音频列，列出解析不到文件的单元格。
  // 对应知识库「交付前必须核验词块双声音频与短语切片全覆盖」的要求。
  reportMissingAudio() {
    const contexts = this.getManagedContexts();
    if (!contexts.length) {
      new Notice("没有找到可体检的 Markdown 视图", 2000);
      return;
    }

    const missing = [];
    let checked = 0;

    for (const ctx of contexts) {
      for (const table of ctx.root.querySelectorAll("table")) {
        if (this.isAudioExcluded(table, ctx.file)) continue;

        const headerRow = table.querySelector("thead tr, tr:first-child");
        if (!headerRow) continue;
        const headers = headerRow.querySelectorAll("th, td");
        if (!headers.length) continue;

        const colTypes = [];
        for (let c = 0; c < headers.length; c++) colTypes.push(this.getColumnAudioType(headers[c]));
        const wordColIndex = this.getWordColIndex(headers);

        for (const row of getDataRows(table)) {
          const cells = row.querySelectorAll("td");
          for (let c = 0; c < colTypes.length; c++) {
            if (!colTypes[c] || c >= cells.length) continue;
            const cell = cells[c];
            const wordCell = wordColIndex !== -1 ? cells[wordColIndex] : null;
            checked++;
            let res = null;
            try {
              res = this.resolveAudioForCell(cell, colTypes[c], { wordCell, table });
            } catch (err) {
              console.error("[TableSound] 体检解析失败:", err);
            }
            if (res && res.paths && res.paths.length > 0) continue;

            const label = (cell.textContent || "").replace(/[🎧🔊]/g, "").trim().slice(0, 40);
            missing.push({
              file: ctx.file ? ctx.file.path : "(未知文件)",
              column: normalizeHeaderText(headers[c]),
              text: label || "(空单元格)",
            });
          }
        }
      }
    }

    if (!missing.length) {
      new Notice(`音频体检通过：${checked} 个单元格全部可解析`, 3000);
      console.info(`[TableSound] 音频体检通过，共检查 ${checked} 个单元格。`);
      return;
    }

    console.group(`[TableSound] 音频体检：${checked} 个单元格中有 ${missing.length} 个缺失`);
    console.table(missing);
    console.groupEnd();
    new Notice(`音频体检：${missing.length}/${checked} 个单元格缺失音频，明细见控制台`, 5000);
  }
}

module.exports = { ResolveMethods };

},
"audio/features/tables": function (module, exports, require) {
const { isChunkHeader, isPhraseCategoryHeader, CHUNK_HEADERS } = require("../../shared/headers");
const { PLAYING_CELL_CLASS, PLUGIN_CHROME_SELECTOR, WORD_COL_CLASS } = require("../constants");
const { getAudioBindingKey, getDataRows, isPhraseHeaderText, isVocabularyHeaderRow } = require("../dom");
const { isKnownPhoneme, isPurePhonemeCell } = require("../extract");
const { getAudioColumnLookup, getSettings } = require("../settings");
const { isPluginExcludedNote } = require("../../shared/notes");

class TableMethods {
  updateManagedTables(tables = null) {
    this.syncViewObservers();
    // 重建后的新节点先认领高亮，后面的解绑逻辑才知道哪一格不能擦。
    this.reassertPlayingHighlight();
    const contexts = this.getManagedContexts();
    if (!contexts.length) return;

    for (const ctx of contexts) {
      const scoped = tables === null
        ? Array.from(ctx.root.querySelectorAll("table"))
        : tables.filter((table) => ctx.root.contains(table));

      for (let i = 0; i < scoped.length; i++) {
        try {
          this.processTable(scoped[i], ctx);
        } catch (err) {
          console.error("[TableSound] Error processing table index " + i + ":", err);
        }
      }
    }

    this.reassertPlayingHighlight();
  }

  processTable(table, ctx) {
    const file = ctx && ctx.file ? ctx.file : null;

    // 表头黑名单：整表判定为纯文本分析，不挂耳机，保持纯净文本。
    if (this.hasExcludedHeader(table)) {
      this.clearAudioFromTable(table);
      return;
    }

    // 路径黑名单：整篇不挂耳机。
    if (this.isPathExcluded(file)) {
      this.clearAudioFromTable(table);
      return;
    }

    const headerRow = table.querySelector("thead tr, tr:first-child");
    if (!headerRow) return;
    const headers = headerRow.querySelectorAll("th, td");
    if (headers.length < 1) return;

    // 首次打开表格时耳机推迟一帧挂载；已有绑定的编辑刷新仍走同步 O(1) 指纹快路。
    if (table.querySelector("[data-audio-bound]")) {
      this.bindAudioButtons(table, ctx);
    } else {
      this.queueAudioBinding(table);
    }
  }

  getWordColIndex(headers) {
    if (!headers) return -1;
    for (let i = 0; i < headers.length; i++) {
      const text = (headers[i].textContent || "").replace(/[\*_~`#]/g, "").trim();
      if (
        getAudioColumnLookup().get(text) === "word" ||
        text.includes("单词") ||
        text.includes("答案词") ||
        text.includes("核心词") ||
        text.includes("考点词") ||
        text.includes("词形") ||
        text.includes("词块") ||
        text.includes("介词") ||
        text.includes("连词") ||
        text.includes("副词") ||
        isPhraseHeaderText(text) ||
        text.toLowerCase().includes("word") ||
        text.includes("答案") ||
        text.includes("语料") ||
        text.includes("例子") ||
        text.includes("表达")
      ) {
        return i;
      }
    }
    return -1;
  }

  clearAudioFromTable(table) {
    const btns = table.querySelectorAll(PLUGIN_CHROME_SELECTOR);
    for (let i = 0; i < btns.length; i++) btns[i].remove();
    const boundCells = table.querySelectorAll("[data-audio-bound], [data-sentence-audio-bound]");
    for (let i = 0; i < boundCells.length; i++) {
      boundCells[i].removeAttribute("data-audio-bound");
      boundCells[i].removeAttribute("data-sentence-audio-bound");
      boundCells[i].removeAttribute("data-audio-source-key");
      boundCells[i].__tableSoundPlayFn = null;
      boundCells[i].style.cursor = "";
      // 解绑按钮不等于播放结束：正在播放的那一格必须保住浅绿色高亮。
      if (!this.isPlayingCell(boundCells[i])) {
        boundCells[i].classList.remove(PLAYING_CELL_CLASS);
      }
    }
  }

  removeAudioFromCell(cell) {
    const btns = cell.querySelectorAll(PLUGIN_CHROME_SELECTOR);
    for (let i = 0; i < btns.length; i++) btns[i].remove();
    cell.removeAttribute("data-audio-bound");
    cell.removeAttribute("data-sentence-audio-bound");
    cell.removeAttribute("data-audio-source-key");
    cell.__tableSoundPlayFn = null;
    cell.style.cursor = "";
    if (!this.isPlayingCell(cell)) {
      cell.classList.remove(PLAYING_CELL_CLASS);
    }
  }

  getColumnAudioType(headerCell) {
    if (!headerCell) return null;
    const raw = (headerCell.textContent || "").trim();
    // 清洗掉 Markdown 格式符号 (如 **单词** -> 单词)
    const clean = raw.replace(/[\*_~`#]/g, "").trim();

    // 0. 词汇表（`单词 | 短语 | 拆解 | 音标`）的音标列只供悬浮卡片读取，不挂耳机。
    if (clean === "音标" && isVocabularyHeaderRow(headerCell.closest("tr"))) return null;

    // 1. 优先精确匹配白名单
    const matched = getAudioColumnLookup().get(clean);
    // 「短语」既是第一列的词条列表头，也是第二列的短语（原意群）列表头：第一列算 word，第二列起算 chunk。
    // 意群列在首列的表（`意群 | 短语 | 释义`）里，「短语」是第二列的词条列。
    const firstHeaderCell = headerCell.parentElement && headerCell.parentElement.firstElementChild;
    const chunkLeads = !!firstHeaderCell && firstHeaderCell !== headerCell
      && isChunkHeader((firstHeaderCell.textContent || "").replace(/[\*_~`#]/g, "").trim());
    if (matched === "chunk" && clean === "短语" && headerCell.parentElement && (firstHeaderCell === headerCell || chunkLeads)) return "word";
    if (matched) return matched;

    // 2. 包含“单词”“核心词”或以“短语”收尾的表头默认判定为 word 列。
    // 必须排在黑名单之前：词书表头形如「行为动作单词」「滑动练习单词」，
    // 前缀是主题名，可能正好撞上「动作」「说明」这类给解释列准备的黑名单词；
    // 一旦让黑名单先跑，整列会被判空，耳机与 R / L 标记会一起消失。
    // 带「单词 / 核心词」或以「短语」收尾的表头是词条列，语义上已无歧义，直接放行。
    if (clean.includes("单词") || clean.includes("答案词") || clean.includes("核心词") || clean === "表达" || isPhraseHeaderText(clean)) {
      return "word";
    }

    // 2.5 第二列是「短语」，第一列就是词条列——表头叫什么随便（系列名、分类名都算）。
    // 这条必须排在黑名单与斜杠规则之前，否则两头都会漏：
    //   - 黑名单：「for 系列（目的 ➔ 原因 / 解释 / 追求）」「解释副词」撞上「解释」被判空，整列没按钮；
    //   - 斜杠规则：「to 系列（方向 ➔ 目标 / 顺应 / 导致）」里的 / 是顿隔符不是音标公式，
    //     被判成 auto 后整表没有 word 列，短语列于是保住了本该并入词条格连播的耳机。
    // 放在白名单之后是关键：音标 / 清音 / 浊音 这类发音列已在第 1 条精确匹配走，不会误伤。
    const ownRow = headerCell.closest("tr");
    if (ownRow) {
      const ownCells = ownRow.querySelectorAll("th, td");
      if (ownCells.length >= 2 && headerCell === ownCells[0]) {
        const secondClean = (ownCells[1].textContent || "").replace(/[\*_~`#]/g, "").trim();
        if (getAudioColumnLookup().get(secondClean) === "chunk") return "word";
        if (isPhraseCategoryHeader(clean) && secondClean === "释义") return "word";
      }
    }

    // 3. 检查解释说明类黑名单 (如 "发音技巧", "两个接触面", "释义", "解释", "拆解", "机制" 等坚决排除)
    for (const exKw of getSettings().excludeColumnKeywords) {
      if (clean.includes(exKw)) {
        return null;
      }
    }

    // 4. 用户核心规则：只要表头包含“音”（连音、加音、爆破音、浊音、清音、读音、发音、语音、音标、音素、省音、重音等），判定为 auto 音频列
    if (clean.includes("音")) {
      return "auto";
    }

    // 5. 包含音标斜杠或加号公式（如 /ə/ + /r/、/u:/ + /w/）判定为 auto 音频列
    if (clean.includes("/") || clean.includes("+")) {
      return "auto";
    }

    // 6. 双列表格智能推断：如果表格只有 2 列，且第二列为解释/说明/释义列，
    // 第一列非解释黑名单时，判定为 auto 音频列（挂载耳机与朗读）
    const headerRow = headerCell.closest("tr");
    if (headerRow) {
      const rowHeaders = headerRow.querySelectorAll("th, td");
      if (rowHeaders.length === 2 && headerCell === rowHeaders[0]) {
        const nextClean = (rowHeaders[1].textContent || "").replace(/[\*_~`#]/g, "").trim();
        if (nextClean.includes("解释") || nextClean.includes("说明") || nextClean.includes("释义") || nextClean.includes("原理") || nextClean.includes("机制")) {
          return "auto";
        }
      }
    }

    return null;
  }

  lastVisibleColumnIndex(headers, lastColIndex) {
    const plugins = this.app.plugins;
    if (!plugins || !plugins.enabledPlugins || !plugins.enabledPlugins.has("highlight-decompose")) {
      return lastColIndex;
    }
    const names = Array.from(headers).map((h) => (h.textContent || "").replace(/[\*_~`#]/g, "").trim());
    const hidden = new Set();
    const hasChunk = names.includes("短语") || names.some(isChunkHeader);
    const table = headers[0] && headers[0].closest ? headers[0].closest("table") : null;
    // 03. phrase 与 02. word 单词表的「释义」列是直接显示的列（后者拆解列才是卡片源），不能算作隐藏列。
    const meaningVisible = (table && table.classList.contains("hd-meaning-visible")) || names.some((n) => /拆解|英意/.test(n));
    names.forEach((name, i) => /拆解|英意/.test(name) && hasChunk && hidden.add(i));
    // 评分列在显示层隐藏, 耳机不能挂到它上面
    if (names.includes("评分")) hidden.add(names.indexOf("评分"));
    if (names.includes("同义词")) hidden.add(names.indexOf("同义词"));
    if (names.includes("例句")) hidden.add(names.indexOf("例句"));
    if (names.some((n) => /拆解|英意/.test(n)) && hasChunk && names.includes("音标")) hidden.add(names.indexOf("音标"));
    if ((names[1] === "短语" || isChunkHeader(names[1])) && names.includes("释义") && !meaningVisible) hidden.add(names.indexOf("释义"));
    if (names[1] === "释义" && !meaningVisible) hidden.add(1);
    for (let i = lastColIndex; i >= 0; i--) if (!hidden.has(i)) return i;
    return lastColIndex;
  }

  mountAudioToCell(cell, type, context) {
    if (!cell || !type) return;

    const bindingKey = getAudioBindingKey(cell, type, context);
    if (
      cell.dataset.audioBound === type &&
      cell.dataset.audioSourceKey === bindingKey &&
      typeof cell.__tableSoundPlayFn === "function"
    ) {
      return;
    }

    // 首次挂载和编辑刷新只解析文字；真正悬停或轻点时再查找音频文件。
    const metadata = this.resolveAudioMetadataForCell(cell, type, context);
    if (!metadata) {
      this.removeAudioFromCell(cell);
      return;
    }

    cell.__tableSoundPlayFn = (options) => this.playSingleCellAudio(cell, type, context, options);

    // 清理可能残留的旧耳机按钮
    const existingDirectAudio = cell.querySelectorAll(":scope > .audio-playback-btn");
    for (const audioButton of existingDirectAudio) audioButton.remove();

    cell.style.cursor = "";
    cell.dataset.audioBound = type;
    cell.dataset.audioSourceKey = bindingKey;
  }

  // 单词列不换行：表头含「单词 / 核心词」的那一列打上 WORD_COL_CLASS，
  // 样式只作用在这个类上（见 styles.css），普通表格不受影响。
  markWordColumn(table, headers) {
    let wordCol = -1;
    for (let c = 0; c < headers.length; c++) {
      const clean = (headers[c].textContent || "").replace(/[\*_~`#]/g, "").trim();
      if (clean.includes("单词") || clean.includes("答案词") || clean.includes("核心词")) { wordCol = c; break; }
    }
    for (const row of table.querySelectorAll("tr")) {
      const cells = row.querySelectorAll("th, td");
      for (let i = 0; i < cells.length; i++) cells[i].classList.toggle(WORD_COL_CLASS, i === wordCol);
    }
  }

  // Base reference notes do not render headphone buttons.
  bindBaseReferenceEntry(table) {
    if (!table.classList.contains("hd-base-examples-table")) return;
    for (const btn of table.querySelectorAll(".audio-playback-btn")) btn.remove();
  }

  bindAudioButtons(table, ctx = null) {
    const contextFile = (ctx && ctx.file) || (this.getManagedContexts().find((c) => c.root.contains(table)) || {}).file;
    if (isPluginExcludedNote(contextFile)) {
      this.clearAudioFromTable(table);
      return;
    }
    const headerRow = table.querySelector("thead tr, tr:first-child");
    if (!headerRow) return;
    const headers = headerRow.querySelectorAll("th, td");
    if (!headers.length) return;
    this.markWordColumn(table, headers);

    if (this.isAudioExcluded(table, contextFile)) {
      this.clearAudioFromTable(table);
      return;
    }

    // 1. 解析每一列的白名单类型，并检测表头是否为常规文字表头
    const colTypes = [];
    let wordColIndex = this.getWordColIndex(headers);
    let hasAnyWhitelistedCol = false;
    let hasAnyStandardHeader = false;

    for (let c = 0; c < headers.length; c++) {
      const type = this.getColumnAudioType(headers[c]);
      colTypes.push(type);
      if (type) hasAnyWhitelistedCol = true;

      const raw = (headers[c].textContent || "").replace(/[\*_~`#]/g, "").trim();
      if (raw.length > 0 && !isKnownPhoneme(raw) && !getAudioColumnLookup().has(raw)) {
        hasAnyStandardHeader = true;
      }
    }

    // 2. 如果整表没有任何一列命中白名单：
    if (!hasAnyWhitelistedCol) {
      if (!hasAnyStandardHeader) {
        const allCells = Array.from(table.querySelectorAll("th, td"));
        const purePhonemeCells = new Set();

        for (let i = 0; i < allCells.length; i++) {
          const cell = allCells[i];
          if (isPurePhonemeCell(cell)) {
            purePhonemeCells.add(cell);
          }
        }

        if (purePhonemeCells.size >= 8) {
          const rows = getDataRows(table);
          for (let i = 0; i < allCells.length; i++) {
            const cell = allCells[i];
            if (purePhonemeCells.has(cell)) {
              const rowIndex = rows.indexOf(cell.closest("tr"));
              if (rowIndex === -1) {
                // 第一行仍是表头：不在表头放耳机。
                this.removeAudioFromCell(cell);
              } else {
                this.mountAudioToCell(cell, "phoneme", {
                  table,
                  colIndex: cell.cellIndex,
                  rowIndex,
                  file: contextFile,
                });
              }
            } else {
              this.removeAudioFromCell(cell);
            }
          }
          return;
        }
      }

      this.clearAudioFromTable(table);
      return;
    }

    // 3. 表头只保留列名；音频只由正文单元格里的耳机按钮触发。
    for (let c = 0; c < headers.length; c++) {
      this.removeAudioFromCell(headers[c]);
    }

    // 4. 判定是否为发音/音标专项目录或表格
    // 词汇表(单词 | 音标 | ... | 英意)的音标列只供悬浮卡片读取, 不能让整表被当成发音表。
    const isVocabTable = isVocabularyHeaderRow(headerRow);
    const isPhoneticsTable = colTypes.some((t) => t === "phoneme" || t === "phonetic") ||
      !isVocabTable && Array.from(headers).some((h) => {
        const text = (h.textContent || "").replace(/[\*_~`#]/g, "").trim();
        return text === "清音" || text === "浊音" || text === "清辅音" || text === "浊辅音" || text === "音标";
      });

    const isPronunciationDoc = this.isPronunciationFile(contextFile);

    const rows = getDataRows(table);

    if (isPhoneticsTable) {
      // 发音专项目录：按列白名单类型分别挂载（如清音列挂清音、浊音列挂浊音、音标列挂音标）
      for (let r = 0; r < rows.length; r++) {
        const cells = rows[r].querySelectorAll("td");
        for (let c = 0; c < cells.length; c++) {
          const cell = cells[c];
          const type = colTypes[c];
          if (!type || (type !== "phoneme" && type !== "phonetic")) {
            this.removeAudioFromCell(cell);
            continue;
          }
          this.mountAudioToCell(cell, type, {
            table,
            colIndex: c,
            rowIndex: r,
            file: contextFile,
          });
        }
      }
      return;
    }

    // 音标篇只给音标表与例词/例句表挂耳机，基础机制表保持纯文本。
    if (isPronunciationDoc && !this.isPronunciationExampleTable(table)) {
      this.clearAudioFromTable(table);
      return;
    }

    // 5. 非发音通用表格（词汇/短语/语法/阅读/听力等）：
    // 耳机挂在第一列（单词/词块格），悬浮才显示；只有 01. base 仍挂在最后一个可见列。
    // 播放严格按序连播：先念单词/短语标准发音，再念短语语流原声
    const lastColIndex = headers.length - 1;
    wordColIndex = this.getWordColIndex(headers);
    if (wordColIndex === -1 || wordColIndex === lastColIndex) {
      const candidateIndex = Array.from(headers).findIndex((h, idx) => {
        if (idx === lastColIndex) return false;
        const text = (h.textContent || "").replace(/[\*_~`#]/g, "").trim();
        return !(idx >= 1 && (text.includes("短语") || CHUNK_HEADERS.some((h) => text.includes(h)))) && !text.includes("例子");
      });
      if (candidateIndex !== -1) wordColIndex = candidateIndex;
      else if (wordColIndex === -1) wordColIndex = 0;
    }
    const chunkColIndex = Array.from(headers).findIndex((h, idx) => {
      const text = (h.textContent || "").replace(/[\*_~`#]/g, "").trim();
      return (idx >= 1 && (text.includes("短语") || CHUNK_HEADERS.some((h) => text.includes(h)))) || text.includes("语块") || text.includes("Chunk");
    });

    // highlight-decompose 会把部分列收起、改为悬浮卡片（规则须与它的 hiddenColumnsFor 一致）：
    // 拆解列；短语表的「释义」列；第 2 列为「释义」的释义列。
    // 耳机挂到最后一个仍可见的列上，否则会跟着被收起的列一起消失。
    // 01. base 以外的笔记（以及任何带「拆解」列的词汇表）挂在单词列，
    // 悬浮该单词格时才显示（见 styles.css 的 table.ts-word-led）。
    const isWordLed = true;
    table.classList.toggle("ts-word-led", isWordLed && wordColIndex !== -1);
    const audioColIndex = isWordLed && wordColIndex !== -1
      ? wordColIndex
      : this.lastVisibleColumnIndex(headers, lastColIndex);

    for (let r = 0; r < rows.length; r++) {
      const cells = rows[r].querySelectorAll("td");
      const wordCell = wordColIndex !== -1 && wordColIndex < cells.length ? cells[wordColIndex] : null;
      const chunkCell = chunkColIndex !== -1 && chunkColIndex < cells.length ? cells[chunkColIndex] : null;

      for (let c = 0; c < cells.length; c++) {
        const cell = cells[c];
        if (c === audioColIndex) {
          this.mountAudioToCell(cell, "word", {
            wordCell,
            chunkCell,
            table,
            colIndex: c,
            rowIndex: r,
            file: contextFile,
          });
        } else {
          this.removeAudioFromCell(cell);
        }
      }
    }
  }
}

module.exports = { TableMethods };

},
"audio/features/settingsStore": function (module, exports, require) {
const { AUDIO_COLUMN_TYPES } = require("../constants");
const { DEFAULT_SETTINGS, applyRuntimeSettings } = require("../settings");

class SettingsStoreMethods {
  // ==================== 设置读写 ====================
  async loadSettings() {
    const stored = (await this.loadData()) || {};
    const merged = { ...DEFAULT_SETTINGS, ...stored };
    // 迁移: 旧的统一开关拆成阅读、听力两个开关。
    if (typeof stored.hideArticleHighlights === "boolean") {
      if (!("hideReadingArticleHighlights" in stored)) merged.hideReadingArticleHighlights = stored.hideArticleHighlights;
      if (!("hideListeningArticleHighlights" in stored)) merged.hideListeningArticleHighlights = stored.hideArticleHighlights;
      delete merged.hideArticleHighlights;
    }

    // 迁移：旧版把列名配置存成扁平的「列名 -> 类型」，现按「类型 -> 列名数组」组织。
    if (merged.audioColumns && typeof merged.audioColumns === "object") {
      const values = Object.values(merged.audioColumns);
      if (values.length && values.every((value) => typeof value === "string")) {
        const grouped = {};
        for (const [name, type] of Object.entries(merged.audioColumns)) {
          if (!AUDIO_COLUMN_TYPES.includes(type)) continue;
          (grouped[type] = grouped[type] || []).push(name);
        }
        merged.audioColumns = grouped;
      }
    }
    // 迁移：旧结构回退映射已整体移除，音频一律走 1:1 新结构，陈旧键直接丢弃。
    delete merged.articleAudioRoots;
    delete merged.legacyAudioRoots;
    // 迁移：三个库结构路径已固化为代码常量，不再作为可编辑设置。
    // 迁移：文章级隔离已成结构性事实，跨文章模糊回退整段移除，两个开关随之作废。
    delete merged.strictAudioMatch;
    delete merged.logMatchTier;
    delete merged.vaultPrefix;
    delete merged.audioRoot;
    delete merged.listeningPathPrefix;

    // 迁移：释义遮罩整体移除（改由 highlight-decompose 的悬浮卡片显示释义），丢弃全部遮罩配置。
    for (const key of ["maskColumns", "maskGap", "maskGapX", "maskGapBottom", "maskModes",
                       "maskAllVisibleLeaves", "revealMode"]) {
      delete merged[key];
    }

    // 旧版支持按列连续播放；现已改为只播放当前单元格，丢弃条目间隔。
    delete merged.clipGapMs;

    // 形状校验，避免旧版或手改过的 data.json 让插件崩掉。
    // 迁移：「单词表第二列」与「展示释义」开关均已移除。
    delete merged.secondColumn;
    delete merged.showMeaning;
    if (!merged.audioColumns || typeof merged.audioColumns !== "object") {
      merged.audioColumns = JSON.parse(JSON.stringify(DEFAULT_SETTINGS.audioColumns));
    }
    for (const type of AUDIO_COLUMN_TYPES) {
      if (!Array.isArray(merged.audioColumns[type])) merged.audioColumns[type] = [];
    }
    for (const key of ["excludePathKeywords", "excludeHeaderKeywords",
                       "excludeColumnKeywords"]) {
      if (!Array.isArray(merged[key])) merged[key] = DEFAULT_SETTINGS[key];
    }
    // 迁移：「展示记忆列」开关 → 第三列「记忆」; 「单词表第一列」→ 第一列「语块」。
    if (stored.vocabColumn3 === undefined) merged.vocabColumn3 = stored.showMemoryColumn === true ? "memory" : DEFAULT_SETTINGS.vocabColumn3;
    if (stored.vocabColumn1 === undefined) merged.vocabColumn1 = stored.wordFirstColumn === "phrase" ? "chunk" : DEFAULT_SETTINGS.vocabColumn1;
    delete merged.showMemoryColumn;
    delete merged.wordFirstColumn;
    if (!["word", "chunk"].includes(merged.vocabColumn1)) merged.vocabColumn1 = DEFAULT_SETTINGS.vocabColumn1;
    if (!["zh", "en", "memory"].includes(merged.vocabColumn2)) merged.vocabColumn2 = DEFAULT_SETTINGS.vocabColumn2;
    if (!["none", "zh", "memory", "synonym"].includes(merged.vocabColumn3)) merged.vocabColumn3 = DEFAULT_SETTINGS.vocabColumn3;
    for (const key of ["sortTablesByScore",
                       "listeningHoverAudio", "readingHoverAudio", "writingHoverAudio", "speakingHoverAudio",
                       "hideListeningArticleHighlights", "hideReadingArticleHighlights",
                       "hideWritingArticleHighlights", "hideSpeakingArticleHighlights",
                       "showListeningHighlights", "showReadingHighlights",
                       "showListeningQuestionHighlights", "showReadingQuestionHighlights"]) {
      if (typeof merged[key] !== "boolean") merged[key] = DEFAULT_SETTINGS[key];
    }
    this.settings = merged;
    applyRuntimeSettings(merged);
    // Initial loading is asynchronous; update views that mounted before it finished.
    this.app.workspace.trigger("highlight-decompose:settings");
  }

  async saveSettings() {
    await this.saveData(this.settings);
    applyRuntimeSettings(this.settings);
    this.app.workspace.trigger("highlight-decompose:settings");
    this.requestUpdate(true);
  }
}

module.exports = { SettingsStoreMethods };

},
"hd/marks": function (module, exports, require) {
// ---- 两层词汇标记：0 基础（不标），1 高亮 ==w== ----
function splitMarks(text, preserveBold = false) {
  const metadata = text.match(/\s*<span\b[^>]*\bclass="hd-listening-source"[^>]*><\/span>\s*$/)?.[0] || "";
  if (metadata) text = text.slice(0, -metadata.length);
  let lead = text.match(/^\s*/)[0];
  let trail = text.slice(lead.length).match(/\s*$/)[0];
  let core = text.slice(lead.length, text.length - trail.length);
  const markers = new Set();
  for (;;) {
    const m = ["**", "=="].find((mk) => core.length > 4 && core.startsWith(mk) && core.endsWith(mk));
    if (!m) break;
    const inner = core.slice(2, -2);
    if (inner[0] === m[0] || inner[inner.length - 1] === m[0] || inner.includes(m)) break;
    core = inner;
    if (preserveBold && m === "**") {
      lead += m;
      trail = m + trail;
    } else markers.add(m);
  }
  return { lead, core, trail: trail + metadata, level: markers.size ? 1 : 0 };
}

function wrapLevel(core, level) {
  if (level === 1) return `==${core}==`;
  return core;
}

module.exports = { splitMarks, wrapLevel };

},
};
const __cache = {};
const __resolve = (fromId, request) => {
  const parts = fromId.split("/").slice(0, -1);
  for (const seg of request.split("/")) {
    if (seg === "..") parts.pop();
    else if (seg !== "." && seg !== "") parts.push(seg);
  }
  const base = parts.join("/");
  return base in __defs ? base : base + "/index";
};
function __load(id) {
  if (__cache[id]) return __cache[id].exports;
  const module = (__cache[id] = { exports: {} });
  __defs[id].call(module.exports, module, module.exports, (request) =>
    request.startsWith(".") ? __load(__resolve(id, request)) : require(request));
  return module.exports;
}
module.exports = __load("index");
