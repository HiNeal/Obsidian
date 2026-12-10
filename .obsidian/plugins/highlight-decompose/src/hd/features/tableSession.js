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
