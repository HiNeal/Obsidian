// 移动端悬浮卡片弹窗: 轻点卡片中间区域弹出, 与桌面端 .mc-peek 保持完全一致的结构、顺序与排版。
// 点卡片外空白处即可关闭; 阻止触摸事件冒泡到外层翻页与 Obsidian 侧栏手势。

const { phraseHtml, memoryHtml, englishHtml } = require("../text");

class DetailSheet {
  constructor(app, view, card) {
    this.app = app;
    this.view = view;
    this.host = view.contentEl;
    this.card = card;
    this.isOpen = false;
    this.onKeyDown = (e) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      this.close();
    };
  }

  open() {
    const host = this.host || document.body;
    if (host.mcSheet) host.mcSheet.close();
    host.mcSheet = this;
    this.isOpen = true;

    this.containerEl = host.createDiv("mc-sheet-container mc-peek-modal");
    const stop = (e) => e.stopPropagation();
    for (const evt of ["touchstart", "touchmove", "touchend", "touchcancel", "pointerdown", "pointermove"]) {
      this.containerEl.addEventListener(evt, stop, { passive: true });
    }

    const backdrop = this.containerEl.createDiv("mc-sheet-backdrop");
    backdrop.addEventListener("click", () => this.close());

    const peek = this.containerEl.createDiv({
      cls: "mc-peek is-visible is-mobile-card",
      attr: { role: "dialog", "aria-modal": "true" },
    });
    const body = peek.createDiv("mc-peek-body");

    const head = body.createDiv("mc-peek-head");
    head.createDiv({ cls: "mc-peek-word", text: this.card.zhEn ? (this.card.meaning || "") : (this.card.word || "") });
    const phonetic = head.createDiv({ cls: "mc-peek-phonetic", text: this.card.phonetic || "" });
    phonetic.toggleClass("is-hidden", !this.card.phonetic);

    const addSection = (label, cls, text, toHtml) => {
      if (!text) return;
      const el = body.createDiv("mc-peek-section");
      el.createDiv({ cls: "mc-peek-label", text: label });
      el.createDiv(cls).innerHTML = toHtml(text);
    };
    if (this.card.zhEn) {
      addSection("例句", "mc-peek-phrase", this.card.sentences, phraseHtml);
      addSection("补充说明", "mc-peek-phrase", this.card.note, phraseHtml);
    } else {
      // 第一行已显示语块时, 详情卡不再重复
      if (this.view.store.topLine !== "phrase") addSection("意群", "mc-peek-phrase", this.card.phrase, phraseHtml);
      addSection("对应单词", "mc-peek-examples mc-peek-phrase", this.card.examples, phraseHtml);
      addSection("记忆", "mc-peek-memory", this.card.memory, memoryHtml);
      addSection("同义词", "mc-peek-syn", this.card.synonyms, englishHtml);
      addSection("英意", "mc-peek-en", this.card.english, (text) => englishHtml(text, this.card.sentences, this.card.meaning));
    }

    window.addEventListener("keydown", this.onKeyDown, true);
  }

  close() {
    if (!this.isOpen) return;
    this.isOpen = false;
    window.removeEventListener("keydown", this.onKeyDown, true);
    const host = this.host || document.body;
    if (host.mcSheet === this) host.mcSheet = null;
    this.containerEl.remove();
    if (this.onClosed) this.onClosed();
  }
}

module.exports = { DetailSheet };
