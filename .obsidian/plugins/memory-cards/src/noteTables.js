const { Platform, setIcon } = require("obsidian");
const { DECK_ROOTS } = require("./constants");
const { scanTableScopes } = require("./tableScopes");

const inDeckRoots = (path) => DECK_ROOTS.some((r) => (path || "").startsWith(r));

const EDIT_DEBOUNCE = 180;

function hasTableMutation(records) {
  for (const r of records) {
    for (const n of r.addedNodes) {
      if (n.nodeType !== 1 || n.classList?.contains('mc-table-study')) continue;
      if (n.tagName === 'TABLE' || n.querySelector?.('table')) return true;
    }
    for (const n of r.removedNodes) {
      if (n.nodeType !== 1 || n.classList?.contains('mc-table-study')) continue;
      if (n.tagName === 'TABLE' || n.querySelector?.('table')) return true;
    }
  }
  return false;
}

// 单表入口挂在第一列表头, 按钮不参与编辑, 不修改笔记源码; 移动端无悬停不注入。
function registerNoteTables(plugin) {
  if (Platform?.isMobile) return;
  const contexts = new WeakMap();
  const cache = new WeakMap();
  const dirtyViews = new WeakSet();
  const observed = new WeakSet();
  const observers = [];
  const buttons = new Set();
  let frame = null;
  let editTimer = null;
  let scanAllViews = true;

  const schedule = (view = null) => {
    if (view) dirtyViews.add(view);
    else scanAllViews = true;
    if (frame === null) frame = requestAnimationFrame(refresh);
  };
  const scheduleEdit = () => {
    clearTimeout(editTimer);
    editTimer = setTimeout(() => schedule(), EDIT_DEBOUNCE);
  };

  const observeSource = (view) => {
    const src = view.contentEl.querySelector('.markdown-source-view');
    if (!src || observed.has(src)) return;
    observed.add(src);
    const observer = new MutationObserver((records) => {
      if (!view.file || !inDeckRoots(view.file.path)) return;
      if (hasTableMutation(records)) schedule(view);
    });
    observer.observe(src, { childList: true, subtree: true });
    observers.push(observer);
  };

  const refresh = () => {
    frame = null;
    const all = scanAllViews;
    scanAllViews = false;
    for (const button of buttons) if (!button.isConnected) buttons.delete(button);
    for (const leaf of plugin.app.workspace.getLeavesOfType('markdown')) {
      const view = leaf.view;
      if (!view.file || !view.contentEl.isConnected || (!view.contentEl.offsetWidth && !view.contentEl.offsetHeight)) continue;
      const isDirty = all || dirtyViews.has(view);
      dirtyViews.delete(view);
      if (!isDirty) continue;
      if (!inDeckRoots(view.file.path)) {
        for (const table of view.contentEl.querySelectorAll('.markdown-preview-view table, .markdown-source-view table')) {
          if (table.mcStudyButton) { table.mcStudyButton.remove(); delete table.mcStudyButton; }
        }
        continue;
      }
      observeSource(view);

      const docObj = view.editor?.cm?.state?.doc || null;
      let cached = cache.get(view);
      let tablesChanged = false;
      if (!cached || (docObj ? cached.docObj !== docObj : cached.text !== (view.editor?.getValue() ?? view.data ?? ''))) {
        const text = docObj ? docObj.toString() : (view.editor?.getValue() ?? view.data ?? '');
        if (!cached || cached.text !== text || cached.path !== view.file.path) {
          cached = { docObj, text, path: view.file.path, tables: scanTableScopes(text, { path: view.file.path }) };
          tablesChanged = true;
        } else {
          cached.docObj = docObj;
        }
        cache.set(view, cached);
      } else if (cached.path !== view.file.path) {
        cached.path = view.file.path;
        tablesChanged = true;
      }

      if (!cached.tables.length && !tablesChanged) continue;
      if (!tablesChanged && !all && !view.contentEl.querySelector('table:not(:has(.mc-table-study))')) continue;

      for (const table of view.contentEl.querySelectorAll('.markdown-preview-view table, .markdown-source-view table')) {
        let button = table.mcStudyButton;
        if (button && !button.isConnected) { delete table.mcStudyButton; button = null; }
        if (button && !tablesChanged) continue;

        let line = null;
        try {
          if (table.closest('.markdown-source-view') && view.editor?.cm) {
            const cm = view.editor.cm;
            line = cm.state.doc.lineAt(cm.posAtDOM(table)).number - 1;
          } else {
            const ctx = contexts.get(table);
            line = ctx?.getSectionInfo(table)?.lineStart ?? null;
          }
        } catch (_) { /* 未完成挂载的表格等下一次刷新。 */ }
        const scope = line == null ? null : cached.tables.find(t => line >= t.line && line <= t.end);
        if (!scope) { if (button) { button.remove(); delete table.mcStudyButton; } continue; }
        const host = table.querySelector('thead tr, tr')?.firstElementChild;
        if (!host) continue;
        if (button && button.parentElement !== host) { button.remove(); button = null; }
        if (!button) {
          host.classList.add('mc-table-host');
          button = host.createEl('button', { cls: 'mc-table-study', attr: { type: 'button', contenteditable: 'false' } });
          setIcon(button, 'mc-cards');
          button.addEventListener('pointerdown', e => { e.preventDefault(); e.stopPropagation(); });
          button.addEventListener('click', e => {
            e.preventDefault(); e.stopPropagation();
            plugin.openDeck(button.mcPath, leaf, button.mcKey);
          });
          table.mcStudyButton = button;
          buttons.add(button);
        }
        button.mcPath = view.file.path;
        button.mcKey = scope.key;
        const label = `学习 ${scope.label} · ${scope.count} 张`;
        if (button.getAttribute('aria-label') !== label) button.setAttribute('aria-label', label);
      }
    }
  };

  plugin.registerMarkdownPostProcessor((el, ctx) => {
    const tables = el.querySelectorAll('table');
    if (!tables.length) return;
    tables.forEach(table => contexts.set(table, ctx));
    schedule();
  });
  plugin.registerEvent(plugin.app.workspace.on('layout-change', schedule));
  plugin.registerEvent(plugin.app.workspace.on('active-leaf-change', schedule));
  plugin.registerEvent(plugin.app.workspace.on('file-open', schedule));
  plugin.registerEvent(plugin.app.workspace.on('editor-change', scheduleEdit));
  plugin.app.workspace.onLayoutReady(schedule);
  schedule();
  plugin.register(() => {
    for (const observer of observers) observer.disconnect();
    observers.length = 0;
    clearTimeout(editTimer);
    if (frame !== null) cancelAnimationFrame(frame);
    buttons.forEach(button => button.remove());
    document.querySelectorAll('.mc-table-host').forEach(el => el.classList.remove('mc-table-host'));
    document.querySelectorAll('table').forEach(table => { delete table.mcStudyButton; });
  });
}
module.exports = { registerNoteTables };
