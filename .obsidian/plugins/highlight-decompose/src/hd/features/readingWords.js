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
