const { setIcon } = require("obsidian");
const { sortTableByScore } = require("../columns");
const { isInScope, isPluginExcludedNote } = require("../../shared/notes");

const SCORE_SORT_ROOT = /(?:^|\/)(?:02\. word|03\. phrase|05\. listening|06\. reading|07\. writing|11\. passages|13\. movies)\//i;
const ICON_DEFAULT_ORDER = "list";
const ICON_SCORE_SORTED = "arrow-down-wide-narrow";

function mayHaveScoreTable(view, path) {
  if (!isInScope(path)) return false;
  if (SCORE_SORT_ROOT.test(path) || isPluginExcludedNote(path)) return true;
  return Boolean(view?.containerEl?.querySelector?.("table[data-hd-has-score]"));
}

// 锁定标题栏自定义按钮从左到右的顺序: 眼睛 → 排序 → 单词卡 (无论插件加载先后)。
function orderHeaderActions(view) {
  const eye = view?.hdHlAction;
  const sort = view?.hdScoreSortAction;
  const card = view?.mcCardAction;
  if (sort && card && sort.parentElement && card.parentElement === sort.parentElement
      && (sort.compareDocumentPosition(card) & Node.DOCUMENT_POSITION_PRECEDING)) {
    sort.parentElement.insertBefore(sort, card);
  }
  const next = (sort && sort.parentElement === eye?.parentElement ? sort : null)
    || (card && card.parentElement === eye?.parentElement ? card : null);
  if (eye && next && (eye.compareDocumentPosition(next) & Node.DOCUMENT_POSITION_PRECEDING)) {
    eye.parentElement.insertBefore(eye, next);
  }
}

class ScoreSortMethods {
  setupScoreSortAction() {
    const { workspace } = this.app;
    this.registerEvent(workspace.on("active-leaf-change", () => this.syncScoreSortActions()));
    this.registerEvent(workspace.on("layout-change", () => this.syncScoreSortActions()));
    this.registerEvent(workspace.on("file-open", () => this.syncScoreSortActions()));
    this.registerEvent(workspace.on("highlight-decompose:settings", () => this.syncScoreSortActions()));
    workspace.onLayoutReady(() => this.syncScoreSortActions());
  }

  toggleScoreSort() {
    const ts = this.tableSound;
    if (!ts?.settings) return;
    const enabled = !ts.settings.sortTablesByScore;
    ts.settings.sortTablesByScore = enabled;
    // 仅刷新按钮状态并对可见表格做最小行重排, 不重跑列隐藏/释义标注/音频重绑与全量重绘。
    this.syncScoreSortActions();
    this.applyScoreSortToVisibleTables(enabled);
    void ts.saveData(ts.settings);
  }

  applyScoreSortToVisibleTables(enabled) {
    const settings = this.tableSound?.settings || {};
    let needFullScan = false;
    for (const leaf of this.app.workspace.getLeavesOfType("markdown")) {
      const view = leaf.view;
      const path = view?.file?.path || "";
      if (!isInScope(path)) continue;
      if (!view.contentEl?.isConnected || (!view.contentEl.offsetWidth && !view.contentEl.offsetHeight)) continue;
      for (const table of view.containerEl.querySelectorAll("table")) {
        if (!table._hdMarkSig) { needFullScan = true; continue; }
        sortTableByScore(table, enabled);
        table._hdMarkSig = `${path}\0${settings.vocabColumn1 || ""}\0${settings.vocabColumn2 || ""}\0${settings.vocabColumn3 || ""}\0${enabled ? "1" : "0"}\0${table.rows?.length || 0}\0${table.rows?.[0]?.cells?.length || 0}`;
      }
    }
    if (needFullScan && this.scheduleTableScan) this.scheduleTableScan({ all: true });
  }

  syncScoreSortActions() {
    const enabled = Boolean(this.tableSound?.settings?.sortTablesByScore);
    const iconName = enabled ? ICON_SCORE_SORTED : ICON_DEFAULT_ORDER;
    for (const leaf of this.app.workspace.getLeavesOfType("markdown")) {
      const view = leaf.view;
      if (!view) continue;
      const path = view.file?.path || "";
      const visible = mayHaveScoreTable(view, path);
      if (!view.hdScoreSortAction && visible && typeof view.addAction === "function") {
        view.hdScoreSortAction = view.addAction(iconName, "按评分排序（5 → 0）", () => this.toggleScoreSort());
        view.hdScoreSortAction.addClass("hd-score-sort-action");
        view.hdScoreSortAction.dataset.hdSortIcon = iconName;
      }
      const act = view.hdScoreSortAction;
      if (!act) continue;
      orderHeaderActions(view);
      act.toggleClass("hd-score-sort-action-hidden", !visible);
      act.toggleClass("is-active", enabled);
      if (act.dataset.hdSortIcon !== iconName) {
        setIcon(act, iconName);
        act.dataset.hdSortIcon = iconName;
      }
      act.setAttribute("aria-label", enabled ? "已按评分排序（5 → 0），点击恢复默认顺序" : "默认顺序，点击按评分排序（5 → 0）");
    }
  }

  cleanupScoreSortActions() {
    for (const leaf of this.app.workspace.getLeavesOfType("markdown")) {
      const view = leaf.view;
      if (view?.hdScoreSortAction) {
        view.hdScoreSortAction.remove();
        delete view.hdScoreSortAction;
      }
    }
  }
}

module.exports = { ScoreSortMethods, mayHaveScoreTable, orderHeaderActions };
