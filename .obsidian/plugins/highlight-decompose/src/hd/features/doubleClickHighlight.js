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
