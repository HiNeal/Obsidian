// 进度条: 只有一条滑杆, 填充色实时跟手, 松手才真正跳转。不显示计数, 不做悬浮气泡。

const { paintRange } = require("../ui/components");

class ProgressBar {
  /**
   * @param {{ onScrubStart(): void, onCommit(index): void }} handlers
   */
  constructor(parent, handlers) {
    this.handlers = handlers;
    this.el = parent.createDiv("mc-progress");
    this.track = this.el.createDiv("mc-progress-track");
    this.input = this.track.createEl("input", {
      cls: "mc-range mc-progress-range",
      attr: { type: "range", min: "0", max: "0", step: "1", value: "0" },
    });
    this.scrubbing = false;

    // 阻止触摸与指针事件冒泡到 Obsidian 移动端外层抽屉手势，避免拖进度条时页面跟着滑动
    const stop = (e) => e.stopPropagation();
    for (const evt of ["touchstart", "touchmove", "touchend", "pointerdown", "pointermove"]) {
      this.el.addEventListener(evt, stop, { passive: true });
    }

    this.onWindowUp = () => setTimeout(this.end, 0);
    this.end = () => {
      if (!this.scrubbing) return;
      this.scrubbing = false;
      this.unbindWindow();
      this.el.removeClass("is-scrubbing");
      this.handlers.onCommit(Number(this.input.value));
    };

    this.input.addEventListener("pointerdown", () => this.begin());
    this.input.addEventListener("input", () => {
      this.begin();
      this.paint();
    });
    this.input.addEventListener("change", this.end);
    this.input.addEventListener("pointerup", this.onWindowUp);
    this.input.addEventListener("pointercancel", this.end);
  }

  bindWindow() {
    const win = this.input.ownerDocument?.defaultView || window;
    win.addEventListener("pointerup", this.onWindowUp);
    win.addEventListener("pointercancel", this.end);
    win.addEventListener("blur", this.end);
  }

  unbindWindow() {
    const win = this.input.ownerDocument?.defaultView || window;
    win.removeEventListener("pointerup", this.onWindowUp);
    win.removeEventListener("pointercancel", this.end);
    win.removeEventListener("blur", this.end);
  }

  begin() {
    if (this.scrubbing) return;
    this.scrubbing = true;
    this.bindWindow();
    this.el.addClass("is-scrubbing");
    this.handlers.onScrubStart();
  }

  paint() {
    paintRange(this.input);
    this.track.style.setProperty("--mc-fill", this.input.style.getPropertyValue("--mc-fill"));
  }

  set(index, total) {
    this.input.max = String(Math.max(total - 1, 0));
    if (!this.scrubbing) this.input.value = String(index);
    this.input.disabled = total <= 1;
    this.paint();
  }
}

module.exports = { ProgressBar };
