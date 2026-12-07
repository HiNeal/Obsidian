// 控制栏: [顺序] [‹] [▶/❚❚] [›] [设置], 与 Memory App 一致。
// 按钮不设 aria-label: Obsidian 会把它显示成悬浮提示, 用户不需要。

const { icon, setIconEl } = require("../ui/icons");
const { SCORE_ORDER_MODES } = require("../constants");

class ControlBar {
  /** handlers: { order(e), prev(), play(), next(), settings() } */
  constructor(parent, handlers) {
    this.el = parent.createDiv("mc-controls");
    this.orderBtn = this.button("loop", "mc-side", handlers.order);
    this.button("prev", "mc-step", handlers.prev);
    this.playBtn = this.button("play", "mc-play", handlers.play);
    this.button("next", "mc-step", handlers.next);
    this.button("settings", "mc-side", handlers.settings);
  }

  button(name, cls, onClick) {
    const btn = this.el.createEl("button", { cls: `mc-ctrl ${cls}`, attr: { type: "button" } });
    btn.appendChild(icon(name));
    btn.addEventListener("click", (e) => { e.stopPropagation(); onClick(e); });
    return btn;
  }

  setOrder(order) {
    if (order === this._order) return;
    this._order = order;
    const scoreMode = SCORE_ORDER_MODES.find((m) => m.key === order);
    this.orderBtn.querySelectorAll(":scope > .mc-order-badge").forEach((el) => el.remove());
    if (scoreMode) {
      this.orderBtn.querySelectorAll(":scope > svg.mc-svg").forEach((s) => s.remove());
      this.orderBtn.createSpan({ cls: "mc-order-badge", text: scoreMode.badge });
    } else {
      setIconEl(this.orderBtn, order === "smart" ? "smart" : "loop");
    }
    this.orderBtn.toggleClass("is-smart", order === "smart");
    this.orderBtn.toggleClass("is-score", Boolean(scoreMode));
  }

  setPlaying(playing) {
    const next = Boolean(playing);
    if (next === this._playing) return;
    this._playing = next;
    setIconEl(this.playBtn, next ? "pause" : "play");
    this.playBtn.toggleClass("is-playing", next);
  }
}

module.exports = { ControlBar };
