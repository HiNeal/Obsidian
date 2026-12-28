// 卡面: 上半区单词, 细分隔, 下半区释义。负责渲染、单词自适应字号、揭晓与分数徽章。

const { meaningHtml, englishHtml, phraseHtml, exampleWords, memoryHtml } = require("../text");
const { WORD_HINT_MOTION } = require("../constants");

const SCORE_LINGER = 900; // 最后一次操作后停留多久再收起 (毫秒)
const LEAVE_GRACE = 500; // 离开触发区后留多久再收起, 够鼠标移到悬浮卡上 (毫秒)
const PEEK_DELAY = 0; // 鼠标停在单词、分割线或释义上立即浮出英意与意群 (毫秒)

// 标注和单词随同一张卡片变换, 必须使用布局坐标, 避免翻页旋转影响测量。
function layoutBox(el, ancestor) {
  let left = 0, top = 0, node = el;
  while (node && node !== ancestor) {
    left += node.offsetLeft;
    top += node.offsetTop;
    node = node.offsetParent;
  }
  return { left, top, width: el.offsetWidth, height: el.offsetHeight, bottom: top + el.offsetHeight };
}

class CardFace {
  constructor(stage) {
    // 卡片背后的一张「下一张」纸, 给牌堆一点厚度
    stage.createDiv("mc-card-under");
    this.el = stage.createDiv("mc-card");
    // 评分弹窗: 从卡片顶部弹出, 只显示分数
    this.scoreEl = this.el.createDiv("mc-score");
    this.scoreNum = this.scoreEl.createDiv("mc-score-num");
    this.scoreHint = this.scoreEl.createDiv("mc-score-hint");
    const upper = this.el.createDiv("mc-upper");
    this.wordEl = upper.createDiv("mc-word");
    this.annotationEl = upper.createDiv("mc-root-annotations");
    this.rootAnnotations = [];
    this.dividerEl = this.el.createDiv("mc-divider");
    this.dividerEl.createSpan("mc-divider-line");
    this.phoneticEl = this.dividerEl.createSpan("mc-phonetic is-hidden");
    this.dividerEl.createSpan("mc-divider-line");
    const lower = this.el.createDiv("mc-lower");
    this.meaningEl = lower.createDiv("mc-meaning");
    this.examplesEl = this.el.createDiv("mc-examples is-hidden");
    this.exampleWordsEl = this.examplesEl.createDiv("mc-example-words");
    this.hintEl = this.el.createDiv("mc-hint");
    // 悬浮卡: 鼠标停在单词、分割线或释义上时, 在释义下面浮出另一张卡片 (顶边贴释义底部, 三角指向释义中间),
    // 顶行单词 + 音标, 下面依次是意群、记忆、英意 (ODE 英文释义); 只认鼠标, 触屏不触发
    this.peekEl = this.el.createDiv("mc-peek");
    this.peekBody = this.peekEl.createDiv("mc-peek-body");
    const head = this.peekBody.createDiv("mc-peek-head");
    this.peekWord = head.createDiv("mc-peek-word");
    this.peekPhonetic = head.createDiv("mc-peek-phonetic");
    const section = (label, cls) => {
      const el = this.peekBody.createDiv("mc-peek-section");
      const labelEl = el.createDiv({ cls: "mc-peek-label", text: label });
      return { el, labelEl, body: el.createDiv(cls) };
    };
    this.peekPhrase = section("意群", "mc-peek-phrase");
    this.peekExamples = section("对应单词", "mc-peek-examples mc-peek-phrase");
    this.peekMemory = section("记忆", "mc-peek-memory");
    this.peekSyn = section("同义词", "mc-peek-syn");
    this.peekEn = section("英意", "mc-peek-en");
    this.peekExtra = section("例句", "mc-peek-phrase");
    this.peekArrow = this.peekEl.createDiv("mc-peek-arrow");
    this.revealed = true;
    this.hintAltCount = 0;
    this.hintReadyAt = 0;
    this.hintWaiting = false;
    this.scoreTimer = null;
    this.peekTimer = null;
    this.hovering = false;
    this.leaveTimer = null;
    // 翻页时鼠标还停在原处: 记下鼠标位置与旧悬浮卡的位置, 新卡停稳后若鼠标仍在单词或旧悬浮卡范围内, 继续浮出
    this.pointer = null;
    this.lastDy = 0; // 最近一次垂直移动方向 (正 = 向下)
    this.resumeHover = false;
    this.resumeRect = null;
    this.resuming = false;
    this.onPointerMove = (e) => {
      if (e.pointerType !== "mouse") return;
      if (this.pointer && e.clientY !== this.pointer.y) this.lastDy = e.clientY - this.pointer.y;
      this.pointer = { x: e.clientX, y: e.clientY };
    };
    this.el.ownerDocument.addEventListener("pointermove", this.onPointerMove, true);
    // 鼠标停在单词 (.mc-word-text)、分割线 (.mc-divider) 或释义 (.mc-meaning) 上时浮出; 单词每次换卡重建, 用事件委托
    const inTrigger = (t) => this.inTrigger(t);
    const inPeek = (t) => Boolean(t && this.peekEl.contains(t));
    // 回到触发区或进入悬浮卡: 取消收起
    const stay = () => {
      clearTimeout(this.leaveTimer);
      this.hovering = true;
    };
    // 离开触发区或悬浮卡: 默认立即收起; 只有鼠标向下移动离开时才留 LEAVE_GRACE 毫秒, 让鼠标移到下方的悬浮卡上
    const leave = (e) => {
      clearTimeout(this.leaveTimer);
      const dy = e && this.pointer ? e.clientY - this.pointer.y : 0;
      const down = dy > 0 || (dy === 0 && this.lastDy > 0);
      if (!down) {
        this.hovering = false;
        this.hidePeek();
        return;
      }
      this.leaveTimer = setTimeout(() => {
        this.hovering = false;
        this.hidePeek();
      }, LEAVE_GRACE);
    };
    this.el.addEventListener("pointerover", (e) => {
      if (e.pointerType !== "mouse" || !inTrigger(e.target)) return;
      const was = this.hovering;
      stay();
      if (!was) this.schedulePeek();
    });
    this.el.addEventListener("pointerout", (e) => {
      if (!inTrigger(e.target) || inTrigger(e.relatedTarget) || inPeek(e.relatedTarget)) return;
      // 悬浮卡还没浮出时, 离开触发区直接取消, 不等
      if (!this.peekEl.hasClass("is-visible")) {
        clearTimeout(this.leaveTimer);
        this.hovering = false;
        this.hidePeek();
        return;
      }
      leave(e);
    });
    this.peekEl.addEventListener("pointerenter", (e) => {
      if (e.pointerType === "mouse") stay();
    });
    this.peekEl.addEventListener("pointerleave", (e) => {
      if (inTrigger(e.relatedTarget)) return;
      leave(e);
    });
    // 按下即收起: 不挡拖动翻页与轻点
    this.el.addEventListener("pointerdown", () => this.hidePeek());
  }

  inTrigger(t) {
    return Boolean(
      t && (
        (t.closest && (t.closest(".mc-word-text") || t.closest(".mc-phonetic") || t.closest(".mc-divider"))) ||
        (this.meaningEl && this.meaningEl.contains(t))
      )
    );
  }

  get hasPeek() {
    const c = this.card;
    if (!c) return false;
    if (c.zhEn) return Boolean(c.sentences || c.note);
    return Boolean(!c.paired && (c.english || this.showPhrasePeek && c.phrase || c.examples || c.memory || c.synonyms));
  }

  /** 第一行显示语块时, 意群已在第一行, 悬浮卡不再重复显示。 */
  get showPhrasePeek() { return this.topLine !== "phrase"; }

  /** 开关控制主卡分隔线处是否展示音标 (不影响悬浮卡)。 */
  setShowPhonetic(enabled) {
    this.showPhonetic = enabled !== false;
  }

  /** 第一行显示内容变化: 收起悬浮卡, 下一次渲染按新设置生成。 */
  setTopLine(mode) {
    if (this.topLine === mode) return;
    this.topLine = mode;
    this.peekCard = null;
    this.hidePeek();
  }

  /** 开关只控制构词交替深浅提示与旁边的词根释义, 悬浮卡片的记忆段始终显示; 保留当前词、揭晓状态与播放进度。 */
  setMemoryHints(enabled) {
    if (this.memoryHints === enabled) return;
    this.memoryHints = enabled;
    this.el.toggleClass("hide-memory-hints", !enabled);
    if (!enabled || !this.hintAltCount || this.hintWaiting) {
      this.hintReadyAt = 0;
    } else if (this.revealed) {
      const immediate = this.el.hasClass("is-hint-immediate");
      const delay = immediate ? WORD_HINT_MOTION.immediateDelay : WORD_HINT_MOTION.delay;
      this.hintReadyAt = performance.now() + delay + (this.hintAltCount - 1) * WORD_HINT_MOTION.stagger + WORD_HINT_MOTION.duration;
    }
    this.peekCard = null;
    this.hidePeek();
  }

  /** 音频播放结束后放行合拢动画: 从拆解态略作停留后平滑合拢成完整词。 */
  releaseWordHints() {
    if (!this.hintWaiting) return;
    this.hintWaiting = false;
    this.el.removeClass("is-hint-waiting");
    this.el.addClass("is-hint-immediate");
    this.hintReadyAt = this.hintAltCount > 0 && this.revealed && this.memoryHints !== false
      ? performance.now() + WORD_HINT_MOTION.immediateDelay + (this.hintAltCount - 1) * WORD_HINT_MOTION.stagger + WORD_HINT_MOTION.duration
      : 0;
  }

  /** 暂停后重新播放时, 从头重跑当前卡的「完整 → 拆解 → 回归完整」构词动画并重置结束时间。 */
  restartWordHints({ immediate = false } = {}) {
    if (this.memoryHints === false || !this.revealed || !this.hintAltCount) {
      this.hintReadyAt = 0;
      return;
    }
    this.hintWaiting = false;
    this.el.removeClass("is-hint-waiting");
    this.el.toggleClass("is-hint-immediate", immediate);
    const parts = this.wordEl.querySelectorAll(".mc-word-part.is-alt");
    if (!parts.length) {
      this.hintReadyAt = 0;
      return;
    }
    for (const part of parts) part.style.animation = "none";
    void this.wordEl.offsetWidth;
    for (const part of parts) part.style.animation = "";
    const delay = immediate ? WORD_HINT_MOTION.immediateDelay : WORD_HINT_MOTION.delay;
    this.hintReadyAt = performance.now() + delay + (this.hintAltCount - 1) * WORD_HINT_MOTION.stagger + WORD_HINT_MOTION.duration;
  }

  /** 当前卡构词合拢动画还剩多少秒结束 (无动画或已结束返回 0)。 */
  hintRemainingSec(now = performance.now()) {
    if (this.memoryHints === false || !this.hintAltCount || !this.hintReadyAt) return 0;
    return Math.max(0, (this.hintReadyAt - now) / 1000);
  }

  /** 复习模式揭晓后构词合拢所需的总时长 (秒)。 */
  hintImmediateDurationSec() {
    if (this.memoryHints === false || !this.hintAltCount) return 0;
    return (WORD_HINT_MOTION.immediateDelay + (this.hintAltCount - 1) * WORD_HINT_MOTION.stagger + WORD_HINT_MOTION.duration) / 1000;
  }

  schedulePeek(delay = PEEK_DELAY) {
    clearTimeout(this.peekTimer);
    if (!this.hovering || !this.revealed || !this.hasPeek) return;
    this.peekTimer = setTimeout(() => {
      if (!this.hovering || !this.revealed || this.el.hasClass("is-dragging")) return;
      // 翻页动画中 (卡片滑过鼠标底下也会触发悬停) 不浮出, 等卡片停稳再判断
      if (this.el.getAnimations().length) { this.schedulePeek(delay); return; }
      if (this.resuming && !this.pointerStillOver()) {
        this.resuming = false;
        this.hovering = false;
        return;
      }
      this.resuming = false;
      // 内容在浮出这一刻才换成当前卡: 旧悬浮卡淡出途中换卡, 不会闪出新卡的内容
      if (this.peekCard !== this.card) this.renderPeek(this.card);
      this.placePeek();
      this.peekEl.addClass("is-visible");
    }, delay);
  }

  /** 翻页后判断鼠标是否还停在新单词、分割线或释义上, 或还在翻页前悬浮卡所占的范围内。 */
  pointerStillOver() {
    const p = this.pointer;
    if (!p) return false;
    const t = this.el.ownerDocument.elementFromPoint(p.x, p.y);
    if (this.inTrigger(t)) return true;
    const r = this.resumeRect;
    return Boolean(r && p.x >= r.left && p.x <= r.right && p.y >= r.top && p.y <= r.bottom);
  }

  /**
   * 悬浮卡放在释义下面: 顶边贴释义底部, 顶部三角指向释义中间; 下方放不下 (不足 MIN_BELOW) 时
   * 改放单词上方 (底边贴单词顶部, 三角朝下)。内容超高时在悬浮卡内滚动。
   * 挂在整个卡片标签页 (.mc-view) 上而不是卡片里, 宽度不受手机卡片比例限制。
   */
  placePeek() {
    const host = this.el.closest(".mc-view") || this.el.parentElement;
    if (this.peekEl.parentElement !== host) host.appendChild(this.peekEl);
    const box = host.getBoundingClientRect();
    const ARROW = 8; // 三角高度, 与 CSS 一致
    const GAP = 4;
    const EDGE = 16; // 离标签页四边的最小距离
    const MIN_BELOW = 140;

    // 释义区可滚动: 释义底部超出可见区时以可见区底部为准
    const meaning = this.meaningEl.getBoundingClientRect();
    const lower = this.meaningEl.parentElement.getBoundingClientRect();
    const below = Math.min(meaning.bottom, lower.bottom) - box.top + ARROW + GAP;
    const roomBelow = box.height - below - EDGE;
    const above = roomBelow < MIN_BELOW;

    let anchor;
    this.peekEl.toggleClass("is-above", above);
    if (above) {
      const word = (this.wordEl.querySelector(".mc-word-text") || this.wordEl).getBoundingClientRect();
      const bottom = box.bottom - word.top + ARROW + GAP;
      this.peekEl.style.top = "";
      this.peekEl.style.bottom = `${bottom}px`;
      this.peekBody.style.maxHeight = `${Math.max(box.height - bottom - EDGE, 80)}px`;
      anchor = word;
    } else {
      this.peekEl.style.bottom = "";
      this.peekEl.style.top = `${below}px`;
      this.peekBody.style.maxHeight = `${roomBelow}px`;
      anchor = meaning;
    }

    // 宽度跟着内容走 (CSS 460–800px), 不超出标签页; 尽量以锚点中心为中线, 靠边时往里收
    const centerX = anchor.left + anchor.width / 2 - box.left;
    this.peekEl.style.left = "0px"; // 先归零再量宽, 否则上一张卡的位置会把宽度挤窄
    const width = Math.min(this.peekEl.offsetWidth, box.width - EDGE * 2);
    const left = Math.min(Math.max(centerX - width / 2, EDGE), box.width - EDGE - width);
    this.peekEl.style.left = `${left}px`;
    this.peekArrow.style.left = `${Math.min(Math.max(centerX - left, 16), width - 16)}px`;
  }

  /** 翻页开始时调用: 立刻收起并忘掉悬停, 旧卡的悬浮卡不跟着飞出动画停留。 */
  dismissPeek() {
    clearTimeout(this.leaveTimer);
    const wasVisible = this.peekEl.hasClass("is-visible");
    if (this.hovering) {
      this.resumeHover = true;
      if (wasVisible) this.resumeRect = this.peekEl.getBoundingClientRect();
    }
    this.hovering = false;
    if (!wasVisible) {
      this.hidePeek();
      return;
    }
    // 翻页时不淡出, 直接消失
    this.peekEl.addClass("is-instant");
    this.hidePeek();
    void this.peekEl.offsetWidth;
    this.peekEl.removeClass("is-instant");
  }

  hidePeek() {
    clearTimeout(this.peekTimer);
    this.peekEl.removeClass("is-visible");
  }

  renderPeek(card) {
    this.peekCard = card;
    this.peekWord.setText(card.zhEn ? card.meaning : card.word);
    this.peekPhonetic.setText(card.phonetic || "");
    this.peekPhonetic.toggleClass("is-hidden", !card.phonetic);
    const fill = (sec, text, toHtml) => {
      sec.body.innerHTML = text ? toHtml(text) : "";
      sec.el.toggleClass("is-hidden", !text);
    };
    fill(this.peekPhrase, this.showPhrasePeek ? card.phrase : "", phraseHtml);
    fill(this.peekExamples, card.examples, phraseHtml);
    fill(this.peekMemory, card.memory, memoryHtml);
    fill(this.peekSyn, card.synonyms, englishHtml);
    fill(this.peekEn, card.english, (text) => englishHtml(text, card.sentences, card.meaning));
    const extra = card.zhEn ? (card.sentences || card.note || "") : "";
    if (extra) this.peekExtra.labelEl.setText(card.sentences ? "例句" : "补充说明");
    fill(this.peekExtra, extra, phraseHtml);
    this.peekBody.scrollTop = 0;
  }

  /** dictation: 遮住单词并藏释义; review: 只藏释义, 到点淡入。 */
  render(card, { dictation, review, deferHints = false }) {
    this.card = card;
    const zhFirst = Boolean(card.tableHeader === "中文" || card.zhEn);
    this.revealed = !(dictation || review);
    this.hintWaiting = Boolean(deferHints);
    this.el.toggleClass("is-paired", card.paired);
    this.el.toggleClass("is-zh-first", zhFirst);
    this.el.toggleClass("is-dictation", dictation);
    this.el.toggleClass("is-concealed", !this.revealed);
    this.el.removeClass("is-hinted");
    this.el.removeClass("is-hint-immediate");
    this.el.toggleClass("is-hint-waiting", this.hintWaiting);
    this.scoreEl.removeClass("is-visible");
    this.meaningEl.style.fontSize = "";

    this.wordEl.empty();
    this.annotationEl.empty();
    this.annotationEl.removeClass("is-ready");
    this.rootAnnotations = [];
    const word = this.wordEl.createSpan("mc-word-text");
    // 第一行可选显示语块 (意群): 有语块时整行换成语块, 不画词根线; 没有语块的卡仍显示单词
    const showPhrase = this.topLine === "phrase" && !card.paired && Boolean(card.phrase);
    let altOrder = 0;
    if (showPhrase) {
      word.innerHTML = phraseHtml(card.phrase);
    } else {
      const ranges = selectUnderlineRanges(card.rootRanges, card.word.length);
      let offset = 0;
      for (let i = 0; i < ranges.length; ) {
        const gap = card.word.slice(offset, ranges[i].start);
        if (gap) word.appendText(gap);
        // 连续紧邻的成分归为一组: 以第一个词根为深色基准向左右交替 (无词根时以首段为基准)
        let j = i + 1;
        while (j < ranges.length && ranges[j].start === ranges[j - 1].end) j++;
        let anchor = i;
        for (let k = i; k < j; k++) {
          if (ranges[k].kind === "root") { anchor = k; break; }
        }
        for (let k = i; k < j; k++) {
          const isAlt = Math.abs(k - anchor) % 2 === 1;
          const span = word.createSpan({ cls: isAlt ? "mc-word-part is-alt" : "mc-word-part", text: card.word.slice(ranges[k].start, ranges[k].end) });
          if (isAlt) span.style.setProperty("--mc-part-i", String(altOrder++));
        }
        offset = ranges[j - 1].end;
        i = j;
      }
      word.appendText(card.word.slice(offset));
    }
    this.hintAltCount = altOrder;
    this.hintReadyAt = altOrder > 0 && this.revealed && !this.hintWaiting && this.memoryHints !== false
      ? performance.now() + WORD_HINT_MOTION.delay + (altOrder - 1) * WORD_HINT_MOTION.stagger + WORD_HINT_MOTION.duration
      : 0;
    if (dictation) word.addClass("mc-mask");
    this.wordEl.toggleClass("is-multi", showPhrase || /\s/.test(card.word) || zhFirst);
    const showPhonetic = this.showPhonetic !== false && Boolean(card.phonetic) && !card.paired && !showPhrase;
    this.phoneticEl.empty();
    if (showPhonetic) {
      for (const token of card.phonetic.trim().split(/\s+/)) {
        this.phoneticEl.createSpan({ cls: "mc-phonetic-item", text: token });
      }
    }
    this.phoneticEl.toggleClass("is-hidden", !showPhonetic);
    this.dividerEl.toggleClass("has-phonetic", showPhonetic);

    // 英英对仗卡 / 中英口语卡的下半区是英文原文, 换用英文排版
    if (card.paired) this.meaningEl.setText(card.meaning);
    else this.meaningEl.innerHTML = meaningHtml(card.meaning, { highlightLeads: !card.plainMeaning });
    const examples = card.paired ? [] : exampleWords(card.examples || "");
    this.exampleWordsEl.empty();
    for (const text of examples) this.exampleWordsEl.createSpan({ cls: "mc-example-word", text });
    this.examplesEl.toggleClass("is-hidden", !examples.length);
    this.meaningEl.scrollTop = 0;
    this.meaningEl.parentElement.scrollTop = 0;
    this.hintEl.setText(dictation ? "轻点单词揭晓" : (card.zhEn ? "轻点揭晓英文" : "轻点揭晓释义"));

    // 换卡时收起, 不为新卡自动浮出: 要鼠标重新移到新单词上才出 (翻页时不打扰)
    this.dismissPeek();
    // 翻页前鼠标就停在单词 / 悬浮卡上: 保持悬停状态, 等新卡停稳后再核对鼠标位置并浮出
    if (this.resumeHover && this.hasPeek) {
      this.resumeHover = false;
      this.resuming = true;
      this.hovering = true;
      this.schedulePeek();
    } else {
      this.resumeHover = false;
      this.resuming = false;
      this.resumeRect = null;
    }
  }

  /** 单词尽量大, 放不下就缩: 单个词不折行, 多词短语最多三行。中文第一列卡片上下同字号。 */
  fit() {
    const el = this.wordEl;
    const boxWidth = el.clientWidth;
    if (!el.isConnected || !boxWidth) return;
    const width = this.el.clientWidth;
    el.style.paddingTop = "";
    el.style.paddingBottom = "";
    const zhFirst = Boolean(this.card && (this.card.tableHeader === "中文" || this.card.zhEn));
    if (zhFirst) {
      const upper = el.parentElement;
      const view = el.ownerDocument && el.ownerDocument.defaultView;
      const upperStyle = upper && view ? view.getComputedStyle(upper) : null;
      const padY = upperStyle ? (parseFloat(upperStyle.paddingTop) || 0) + (parseFloat(upperStyle.paddingBottom) || 0) : 0;
      const maxHeight = upper && upper.clientHeight ? Math.max(48, upper.clientHeight - padY) : 0;
      const max = Math.round(Math.min(15, Math.max(13, width * 0.042)));
      const min = 13;
      const fitsZh = (size) => {
        el.style.fontSize = `${size}px`;
        return el.scrollWidth <= boxWidth + 1 && (!maxHeight || el.scrollHeight <= maxHeight + 1);
      };
      let best = max;
      if (!fitsZh(max)) {
        let lo = min, hi = max - 1;
        best = min;
        while (lo <= hi) {
          const mid = (lo + hi) >> 1;
          if (fitsZh(mid)) { best = mid; lo = mid + 1; }
          else hi = mid - 1;
        }
      }
      el.style.fontSize = `${best}px`;
      this.meaningEl.style.fontSize = `${best}px`;
      this.placeRootMeanings();
      return;
    }
    this.meaningEl.style.fontSize = "";
    const multi = el.hasClass("is-multi");
    const max = Math.round(Math.min(multi ? 30 : 44, width * (multi ? 0.09 : 0.13)));
    const min = 16;
    const lineHeight = multi ? 1.3 : 1.15;
    const glyphRoom = 0.72; // 与 CSS 里 .mc-word 上下 padding (0.4em + 0.32em) 一致
    const fits = (size) => {
      el.style.fontSize = `${size}px`;
      return el.scrollWidth <= boxWidth + 1 && (!multi || el.scrollHeight <= size * (lineHeight * 3 + glyphRoom) + 2);
    };
    el.style.fontSize = `${max}px`;
    const sw = el.scrollWidth;
    const maxFits = sw <= boxWidth + 1 && (!multi || el.scrollHeight <= max * (lineHeight * 3 + glyphRoom) + 2);
    if (!maxFits) {
      let lo = min, hi = max - 1, best = min;
      if (!multi && sw > boxWidth + 1) {
        const est = Math.max(min, Math.min(max - 1, Math.floor((max * boxWidth) / sw)));
        if (fits(est)) { best = est; lo = est + 1; }
        else { hi = est - 1; }
      }
      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        if (fits(mid)) { best = mid; lo = mid + 1; }
        else hi = mid - 1;
      }
      if (el.style.fontSize !== `${best}px`) el.style.fontSize = `${best}px`;
    }
    this.placeRootMeanings();
  }

  /** 线只盖住成分字母的可见墨迹: 按首字母左侧、末字母右侧的实际侧边距收线, 不含字距与字形留白。 */
  fitRootLines() {
    const marks = this.wordEl.querySelectorAll(".mc-word-root");
    if (!marks.length) return;
    const doc = this.wordEl.ownerDocument;
    if (!this._measureCtx) this._measureCtx = doc.createElement("canvas").getContext("2d");
    const ctx = this._measureCtx;
    const style = doc.defaultView.getComputedStyle(marks[0]);
    ctx.font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
    if ("letterSpacing" in ctx) ctx.letterSpacing = style.letterSpacing === "normal" ? "0px" : style.letterSpacing;
    const trim = 3; // 再向内收 3px, 让线比字母略短一点点, 两端不顶到字形边缘。
    const minLine = 5; // 至少留出一个点 (与 CSS background-size: 5px 一致), 避免单字母或窄字形收没了。
    const insets = [];
    for (const mark of marks) {
      const text = mark.textContent;
      if (!text) { insets.push([0, 0]); continue; }
      const full = ctx.measureText(text).width;
      const first = ctx.measureText(text[0]);
      const last = ctx.measureText(text[text.length - 1]);
      const lsb = Math.max(0, -first.actualBoundingBoxLeft);
      const rsb = Math.max(0, last.width - last.actualBoundingBoxRight);
      const ink = full - lsb - rsb;
      if (ink >= minLine) {
        const pad = Math.min(trim, (ink - minLine) / 2);
        insets.push([lsb + pad, rsb + pad]);
      } else {
        const side = Math.max(0, (full - minLine) / 2);
        insets.push([side, side]);
      }
    }
    for (let i = 0; i < marks.length; i++) {
      marks[i].style.setProperty("--mc-root-inset-l", `${insets[i][0].toFixed(2)}px`);
      marks[i].style.setProperty("--mc-root-inset-r", `${insets[i][1].toFixed(2)}px`);
    }
  }

  /** 释义贴着本词根的线, 同侧释义各占互不重叠的横向空间。读写分批减少强制同步回流。 */
  placeRootMeanings() {
    this.annotationEl.removeClass("is-ready");
    this.fitRootLines();
    if (this.memoryHints === false || !this.rootAnnotations.length) return;
    const parent = this.annotationEl.offsetParent;
    const width = this.annotationEl.clientWidth;
    if (!parent || !width) return;

    // 1. 集中读取所有词根初始位置
    let box = layoutBox(this.annotationEl, parent);
    const items = [];
    for (const above of [false, true]) {
      const entries = this.rootAnnotations.filter(entry => entry.above === above)
        .map(entry => {
          const rect = layoutBox(entry.mark, parent);
          return { ...entry, center: rect.left + rect.width / 2 - box.left };
        }).sort((a, b) => a.center - b.center);
      entries.forEach((entry, i) => {
        entry.leftBound = i ? (entries[i - 1].center + entry.center) / 2 + 4 : 0;
        entry.rightBound = i + 1 < entries.length ? (entry.center + entries[i + 1].center) / 2 - 4 : width;
        items.push(entry);
      });
    }

    // 2. 集中写入 maxWidth
    for (const entry of items) {
      entry.label.style.maxWidth = `${Math.max(1, Math.min(180, entry.rightBound - entry.leftBound))}px`;
    }

    // 3. 集中测量每个释义标签的宽高 (仅触发一次回流)
    let aboveHeight = 0, belowHeight = 0;
    for (const entry of items) {
      entry.labelWidth = entry.label.offsetWidth;
      entry.labelHeight = entry.label.offsetHeight;
      if (entry.above) aboveHeight = Math.max(aboveHeight, entry.labelHeight);
      else belowHeight = Math.max(belowHeight, entry.labelHeight);
    }

    // 4. 集中写入 left 与字形区上下留白
    for (const entry of items) {
      entry.label.style.left = `${Math.max(entry.leftBound, Math.min(entry.center - entry.labelWidth / 2, entry.rightBound - entry.labelWidth))}px`;
    }
    this.wordEl.style.paddingTop = `calc(0.4em + ${aboveHeight ? aboveHeight + 8 : 0}px)`;
    this.wordEl.style.paddingBottom = `calc(0.32em + ${belowHeight ? belowHeight + 8 : 0}px)`;

    // 5. 集中读取留白后的最终位置与 ::after 线高 (仅触发一次回流)
    box = layoutBox(this.annotationEl, parent);
    const tops = items.map(({ mark, labelHeight, above }) => {
      const rect = layoutBox(mark, parent);
      const line = mark.ownerDocument.defaultView.getComputedStyle(mark, "::after");
      const thickness = parseFloat(line.borderBottomWidth) || 5;
      const lineTop = above ? rect.top + parseFloat(line.top)
        : rect.bottom - parseFloat(line.bottom) - thickness;
      const top = above ? lineTop - 6 - labelHeight : lineTop + thickness + 6;
      return `${top - box.top}px`;
    });

    // 6. 集中写入 top 并显露
    for (let i = 0; i < items.length; i++) {
      items[i].label.style.top = tops[i];
    }
    this.annotationEl.addClass("is-ready");
  }

  /** 听写但这个词没有录音: 单词照常遮着, 释义先亮出来, 看义拼词。 */
  hintMeaning() {
    if (!this.revealed) this.el.addClass("is-hinted");
  }

  isOnMask(target) {
    return Boolean(target && target.closest && target.closest(".mc-mask"));
  }

  reveal() {
    if (this.revealed) return false;
    this.revealed = true;
    if (!this.hintWaiting) this.el.addClass("is-hint-immediate");
    this.el.removeClass("is-concealed");
    this.hintReadyAt = this.hintAltCount > 0 && !this.hintWaiting && this.memoryHints !== false
      ? performance.now() + WORD_HINT_MOTION.immediateDelay + (this.hintAltCount - 1) * WORD_HINT_MOTION.stagger + WORD_HINT_MOTION.duration
      : 0;
    this.el.querySelectorAll(".mc-mask").forEach((m) => m.addClass("is-revealed"));
    this.schedulePeek();
    return true;
  }

  /**
   * 弹出当前分数。连续调用时弹窗不收起, 只让数字跳一下; 最后一次调用 SCORE_LINGER 毫秒后自动收起。
   * @param {{ changed?: boolean, down?: boolean, blocked?: boolean, hint?: string }} opts
   *   changed: 分数刚变过 (数字弹跳); down: 这次是减分 (绿色, 加分与单纯看分是原本的红色);
   *   blocked: 已到 0 或 5 的边界 (左右晃一下); hint: 小字说明
   */
  showScore({ changed = false, down = false, blocked = false, hint = "" } = {}) {
    if (!this.card) return;
    if (document.body.classList.contains("is-mobile")) {
      const leaf = this.el.closest(".workspace-leaf-content");
      const header = leaf && leaf.querySelector(".view-header");
      if (leaf && header) {
        if (this.scoreEl.parentElement !== leaf) leaf.appendChild(this.scoreEl);
        const top = Math.round(header.getBoundingClientRect().bottom - leaf.getBoundingClientRect().top + 4);
        this.scoreEl.style.top = `${Math.max(top, 4)}px`;
      }
    }
    const score = this.card.score;
    this.scoreNum.setText(String(score));
    this.scoreHint.setText(hint);
    this.scoreHint.toggleClass("is-hidden", !hint);
    this.scoreEl.toggleClass("is-zero", score === 0);
    this.scoreEl.toggleClass("is-down", down);
    this.scoreEl.addClass("is-visible");
    const restart = (cls) => {
      this.scoreEl.removeClass(cls);
      void this.scoreEl.offsetWidth; // 重新触发动画
      this.scoreEl.addClass(cls);
    };
    if (changed) restart("is-bump");
    if (blocked) restart("is-blocked");
    clearTimeout(this.scoreTimer);
    this.scoreTimer = setTimeout(() => this.scoreEl.removeClass("is-visible", "is-bump", "is-blocked"), SCORE_LINGER);
  }

  /** 分数弹窗是否正在显示 (用于「第一下只看分」)。 */
  get scoreShown() {
    return this.scoreEl.hasClass("is-visible");
  }

  destroy() {
    clearTimeout(this.scoreTimer);
    clearTimeout(this.peekTimer);
    clearTimeout(this.leaveTimer);
    this.el.ownerDocument.removeEventListener("pointermove", this.onPointerMove, true);
    this.scoreEl.remove();
    this.peekEl.remove();
  }
}

/** 选出需要切分的构词范围：按顺序保留所有构词成分（前缀、词根、后缀、连接成分）。 */
function selectUnderlineRanges(rootRanges, wordLength) {
  let end = 0;
  return (rootRanges || []).filter(range => {
    const ok = range.start >= end && range.end <= wordLength && range.end > range.start;
    if (ok) end = range.end;
    return ok;
  });
}

module.exports = { CardFace, selectUnderlineRanges };
