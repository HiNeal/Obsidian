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
    this.pointerDown = false;
    this.endTimer = null;

    // 阻止触摸与指针事件冒泡到 Obsidian 移动端外层抽屉手势，避免拖进度条时页面跟着滑动
    const stop = (e) => e.stopPropagation();
    for (const evt of ["touchstart", "touchmove", "touchend", "touchcancel", "pointerdown", "pointermove"]) {
      this.el.addEventListener(evt, stop, { passive: true });
    }

    this.scheduleEnd = () => {
      this.pointerDown = false;
      clearTimeout(this.endTimer);
      this.endTimer = setTimeout(this.end, 0);
    };
    this.end = () => {
      this.pointerDown = false;
      clearTimeout(this.endTimer);
      this.endTimer = null;
      if (!this.scrubbing) return;
      this.scrubbing = false;
      this.unbindWindow();
      this.el.removeClass("is-scrubbing");
      this.handlers.onCommit(Number(this.input.value));
    };

    const onDown = () => {
      if (this.input.disabled) return;
      this.pointerDown = true;
      this.begin();
    };
    this.input.addEventListener("pointerdown", onDown);
    this.input.addEventListener("touchstart", onDown, { passive: true });
    this.input.addEventListener("input", () => {
      this.paint();
      if (this.pointerDown) this.begin();
      else if (!this.scrubbing) this.handlers.onCommit(Number(this.input.value));
    });
    this.input.addEventListener("change", this.end);
    this.input.addEventListener("pointerup", this.scheduleEnd);
    this.input.addEventListener("touchend", this.scheduleEnd, { passive: true });
    this.input.addEventListener("pointercancel", this.end);
    this.input.addEventListener("touchcancel", this.end, { passive: true });
    this.input.addEventListener("lostpointercapture", this.end);
    this.input.addEventListener("blur", this.end);
  }

  bindWindow() {
    const win = this.input.ownerDocument?.defaultView || window;
    win.addEventListener("pointerup", this.scheduleEnd);
    win.addEventListener("pointercancel", this.end);
    win.addEventListener("touchend", this.scheduleEnd, { passive: true });
    win.addEventListener("touchcancel", this.end, { passive: true });
    win.addEventListener("blur", this.end);
  }

  unbindWindow() {
    const win = this.input.ownerDocument?.defaultView || window;
    win.removeEventListener("pointerup", this.scheduleEnd);
    win.removeEventListener("pointercancel", this.end);
    win.removeEventListener("touchend", this.scheduleEnd);
    win.removeEventListener("touchcancel", this.end);
    win.removeEventListener("blur", this.end);
  }

  begin() {
    clearTimeout(this.endTimer);
    this.endTimer = null;
    if (this.scrubbing) return;
    this.scrubbing = true;
    this.bindWindow();
    this.el.addClass("is-scrubbing");
    this.handlers.onScrubStart();
  }

  cancel() {
    this.pointerDown = false;
    clearTimeout(this.endTimer);
    this.endTimer = null;
    if (!this.scrubbing) return;
    this.scrubbing = false;
    this.unbindWindow();
    this.el.removeClass("is-scrubbing");
  }

  destroy() {
    this.cancel();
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
