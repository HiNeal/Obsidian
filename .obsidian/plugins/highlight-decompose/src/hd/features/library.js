const { TFile } = require("obsidian");
const { libraryKind, libraryPriority, parseTables, parseSlotTables } = require("../library");
const { articleNotePath, isInScope, isPluginExcludedNote } = require("../../shared/notes");

const REINDEX_DEBOUNCE_MS = 250;
const LOAD_BATCH_SIZE = 16;

function fastHash(str) {
  let h1 = 0xdeadbeef ^ str.length;
  let h2 = 0x41c6ce57 ^ str.length;
  for (let i = 0; i < str.length; i++) {
    const ch = str.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return `${str.length}:${(h1 >>> 0).toString(36)}:${(h2 >>> 0).toString(36)}`;
}

function entriesHash(entries) {
  if (!entries.length) return "0";
  const parts = new Array(entries.length);
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i];
    parts[i] = [
      e.word, e.chunk, e.decomp, e.ph || "", e.syn || "", e.examples || "",
      e.sourcePath || "", e.chunkText || "", e.isMeaning ? "1" : "0", e.isPhrase ? "1" : "0",
      [...e.keys].join(","),
    ].join("\u0001");
  }
  return fastHash(parts.join("\u0002"));
}

function buildLookupIndex(entries) {
  const list = [];
  const byWord = new Map();
  const byKey = new Map();
  for (const e of entries) {
    if (!e.decomp) continue;
    list.push(e);
    let w = byWord.get(e.word);
    if (!w) { w = []; byWord.set(e.word, w); }
    w.push(e);
    for (const k of e.keys) {
      let bucket = byKey.get(k);
      if (!bucket) { bucket = []; byKey.set(k, bucket); }
      bucket.push(e);
    }
  }
  return { list, byWord, byKey };
}

class LibraryMethods {
  scheduleReindex(file) {
    if (!(file instanceof TFile) || file.extension !== "md") return;
    if (!isInScope(file) || isPluginExcludedNote(file)) {
      this.fileEntries.delete(file.path);
      this.slotTables?.delete(file.path);
      this.sourceContents.delete(file.path);
      this.entrySignatures?.delete(file.path);
      return;
    }
    if (!this.reindexTimers) this.reindexTimers = new Map();
    const prev = this.reindexTimers.get(file.path);
    if (prev) clearTimeout(prev);
    const timer = setTimeout(() => {
      this.reindexTimers.delete(file.path);
      if (!this.unloading) this.reindex(file);
    }, REINDEX_DEBOUNCE_MS);
    this.reindexTimers.set(file.path, timer);
  }

  async reindex(file) {
    if (!(file instanceof TFile) || file.extension !== "md") return;
    if (!isInScope(file) || isPluginExcludedNote(file)) {
      this.fileEntries.delete(file.path);
      this.slotTables?.delete(file.path);
      this.sourceContents.delete(file.path);
      this.entrySignatures?.delete(file.path);
      return;
    }
    const content = await this.app.vault.cachedRead(file);
    if (this.unloading) return;
    if (!this.entrySignatures) this.entrySignatures = new Map();
    const contentHash = fastHash(content);
    const firstIndex = !this.sourceContents.has(file.path);
    if (!firstIndex && this.sourceContents.get(file.path) === contentHash) return;
    this.sourceContents.set(file.path, contentHash);
    if (!this.slotTables) this.slotTables = new Map();
    const slots = parseSlotTables(content);
    if (slots.size) this.slotTables.set(file.path, slots);
    else this.slotTables.delete(file.path);
    const entries = parseTables(content, file.path);
    const nextSig = entriesHash(entries);
    const entriesChanged = !firstIndex && this.entrySignatures.get(file.path) !== nextSig;
    this.entrySignatures.set(file.path, nextSig);
    if (entries.length) this.fileEntries.set(file.path, entries);
    else this.fileEntries.delete(file.path);
    // 仅评分等不改变词条内容的修改: 不递增版本号、不强制重绘所有打开的笔记视图。
    if (libraryKind(file.path) && (firstIndex || entriesChanged)) {
      this.libraryRevision++;
      if (this.libraryReady) this.refreshLibraryViews();
    }
    if (articleNotePath(file.path) && (firstIndex || entriesChanged)) {
      this.libraryRevision++;
      for (const leaf of this.app.workspace.getLeavesOfType("markdown")) {
        if (leaf.view.file?.path === file.path) leaf.view.editor?.cm?.dispatch({});
      }
    }
    if (entriesChanged) {
      this.hide();
      for (const leaf of this.app.workspace.getLeavesOfType("markdown")) {
        if (leaf.view.file?.path === file.path && leaf.view.getMode?.() === "preview") leaf.view.previewMode?.rerender(true);
      }
    }
  }

  refreshLibraryViews() {
    if (this.unloading) return;
    this.hide();
    for (const leaf of this.app.workspace.getLeavesOfType("markdown")) {
      leaf.view.editor?.cm?.dispatch({});
      if (leaf.view.getMode?.() === "preview") leaf.view.previewMode?.rerender(true);
    }
  }

  async loadLibraries() {
    if (this.libraryReady) return;
    if (this.libraryLoad) return this.libraryLoad;
    const files = this.app.vault.getMarkdownFiles().filter(file => isInScope(file) && libraryKind(file.path))
      .sort((a, b) => a.path.localeCompare(b.path));
    this.libraryLoad = (async () => {
      for (let i = 0; i < files.length; i += LOAD_BATCH_SIZE) {
        if (this.unloading) return;
        await Promise.all(files.slice(i, i + LOAD_BATCH_SIZE).map(file => this.reindex(file)));
        if (i + LOAD_BATCH_SIZE < files.length) await new Promise((resolve) => setTimeout(resolve, 0));
      }
      if (!this.unloading) this.libraryReady = true;
    })().finally(() => { this.libraryLoad = null; });
    return this.libraryLoad;
  }

  entriesFor(path) {
    // 文章只查本篇自己的单词表与短语表; 直接读最新索引, 不缓存, 以免文章改动后仍用旧词条。
    if (articleNotePath(path)) return this.fileEntries.get(path) || [];
    if (!this.entriesCache) this.entriesCache = new Map();
    const revision = Number.isFinite(this.libraryRevision) ? this.libraryRevision : 0;
    const cacheKey = `${revision}:${path}`;
    if (this.entriesCache.has(cacheKey)) return this.entriesCache.get(cacheKey);
    const entries = [...(this.fileEntries.get(path) || [])];
    // Context phrases used to live beside words. Keep them ahead of generic
    // phrases when both libraries contain the same expression after migration.
    for (const [other, rows] of [...this.fileEntries].sort(([a], [b]) => libraryPriority(a) - libraryPriority(b) || a.localeCompare(b))) {
      if (other !== path && libraryKind(other)) entries.push(...rows);
    }
    if (this.entriesCache.size > 20) this.entriesCache.clear();
    this.entriesCache.set(cacheKey, entries);
    return entries;
  }

  lookupIndexFor(path) {
    if (articleNotePath(path)) return buildLookupIndex(this.fileEntries.get(path) || []);
    if (!this.entriesCache) this.entriesCache = new Map();
    const revision = Number.isFinite(this.libraryRevision) ? this.libraryRevision : 0;
    const cacheKey = `idx:${revision}:${path}`;
    let idx = this.entriesCache.get(cacheKey);
    if (!idx) {
      idx = buildLookupIndex(this.entriesFor(path));
      if (this.entriesCache.size > 24) this.entriesCache.clear();
      this.entriesCache.set(cacheKey, idx);
    }
    return idx;
  }

  // Index both complete library trees and the hovered note; vault events keep them current.
  async ensureIndex(file) {
    await this.loadLibraries();
    if (file && !this.sourceContents.has(file.path)) await this.reindex(file);
  }

  slotEntriesFor(path, slotName, liveContent = "") {
    if (!slotName) return [];
    if (liveContent) {
      const hash = fastHash(liveContent);
      if (!this.liveSlotCache || this.liveSlotCache.hash !== hash) {
        this.liveSlotCache = { hash, map: parseSlotTables(liveContent) };
      }
      const hit = this.liveSlotCache.map.get(slotName);
      if (hit) return hit;
    }
    return this.slotTables?.get(path)?.get(slotName) || [];
  }

  hasReadingEntry(text, annotation, path, library = false) {
    // 文章不再写 search 注释: 本篇表里查得到即为词条高亮。
    if (!annotation?.gloss?.trim()) return articleNotePath(path) ? Boolean(this.lookup(text, path, "", !library)) : false;
    if (!this.libraryReady && !this.fileEntries.size) return false;
    if (annotation) {
      if (this.lookupAnnotation(annotation, path)) return true;
      if (annotation.reference && this.lookup(annotation.reference, path, "", !library)) return true;
      if (annotation.word && this.lookup(annotation.word, path, "", !library)) return true;
    }
    return Boolean(this.lookup(text, path, "", !library));
  }
}

module.exports = { LibraryMethods, fastHash, entriesHash };
