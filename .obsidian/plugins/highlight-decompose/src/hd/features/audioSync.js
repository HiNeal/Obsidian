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
