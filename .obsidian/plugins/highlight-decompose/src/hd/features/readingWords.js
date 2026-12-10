const { normalize } = require("../dom");
const { parseSlotTables } = require("../library");
const { highlightsForDoc, readingNotePath, surfaceForm, questionBlanks } = require("../reading");
const { articleNotePath, isInScope } = require("../../shared/notes");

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
        this.rebuild(view);
      }
      update(update) {
        const path = update.state.field(editorInfoField, false)?.file?.path || "";
        const live = update.state.field(editorLivePreviewField, false);
        const revision = plugin.libraryRevision;
        const highlightRevision = plugin.highlightRevision || 0;
        const selChanged = update.selectionSet && live && this.highlightRanges.length > 0
          && activeHighlightKey(this.highlightRanges, update.state.selection) !== this.activeKey;
        if (update.docChanged || path !== this.path || live !== this.live || revision !== this.libraryRevision
          || highlightRevision !== this.highlightRevision || selChanged) {
          this.rebuild(update.view);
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
        const at = cm.posAtDOM(el);
        return highlightsForDoc(cm.state.doc).find(r => r.from <= at && at < r.to) || null;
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

  highlightReadingOccurrence(el, path, occurrence) {
    this.clearReadingHighlight();
    if (!occurrence || !readingNotePath(path)) return;
    const nodes = [];
    if (el.closest(".cm-editor")) {
      const leaf = this.app.workspace.getLeavesOfType("markdown").find(l => l.view.containerEl.contains(el));
      const cm = leaf?.view.editor?.cm;
      if (!cm || occurrence.from === undefined) return;
      // One source occurrence may have several rendered spans (bold, wrapping,
      // token boundaries). Highlight only spans inside that exact occurrence.
      for (const node of el.closest(".cm-editor").querySelectorAll(".hd-reading-word")) {
        try {
          const at = cm.posAtDOM(node);
          if (occurrence.from + 2 <= at && at < occurrence.to - 2) nodes.push(node);
        } catch (_) { /* A redraw can detach a span while moving the pointer. */ }
      }
    } else {
      const mark = el.closest("mark.hd-reading-word");
      if (mark) nodes.push(mark);
    }
    const scope = el.closest(".markdown-rendered, .cm-content") || el.parentElement;
    const background = scope && getComputedStyle(scope).getPropertyValue("--text-highlight-bg").trim();
    for (const node of nodes) {
      if (background) node.style.setProperty("--hd-reading-active-bg", background);
      node.classList.add("hd-reading-active");
    }
    this.activeReadingNodes = nodes;
  }
}

module.exports = { ReadingWordMethods };
