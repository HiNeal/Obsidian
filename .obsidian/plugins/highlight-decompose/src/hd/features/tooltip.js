const { isChunkHeader, isPhraseCategoryHeader } = require("../../shared/headers");
const { Platform } = require("obsidian");
const { QTYPE, definitionOnly } = require("../columns");
const { LEADING_BREAKS, cellMarkdown, cleanText, headerText, normalize, wordCellOf } = require("../dom");
const { appendMorphemeHeadword } = require("../morpheme");
const { candidates, cellHeadword, composeDecomp, detailColumn, libraryKind } = require("../library");
const { parseSenseId, parseEnglishSenseId, englishSenseTarget, EN_POS, appendInline, appendMeaningInline, frontContextSense, frontContextEnglish, chunkMatchesContext, highlightReadingSense, readingNotePath, readingSenseMatches, unwrapCardMarks } = require("../reading");
const { articleNotePath, isInScope, isPluginExcludedNote, listeningNotePath } = require("../../shared/notes");
const { contextCardColumn } = require("../tables");

// 文章没有 search 注释时, 在本篇词条里找这处高亮对应的行:
// 1. 意群原句包含这处高亮, 且词头与高亮至少有一个词同根;
// 2. 否则取词头实词全部能在高亮里找到同根词的行(took over → take over, a trusted circle → circle)。
const PLACEHOLDER = /^(?:\.\.\.\S*|…\S*|aaa|bbb|ccc|ddd|one's|someone's|sb|sth|doing|\(be\))$/;
const STOP = new Set(["a", "an", "the", "of", "to", "in", "on", "at", "for", "by", "with", "and", "or", "as", "is", "are", "was", "were", "be"]);
function wordsOf(text) {
  return normalize(text || "").replace(/[^\p{L}\p{N}'’\-. ]+/gu, " ").split(/\s+/)
    .map(w => w.replace(/^\.+(?=\p{L})/u, "").replace(/(?<=\p{L})\.+$/u, "")).filter(w => w && !/^\.$/.test(w));
}
function parts(words) {
  return words.flatMap(w => [w, ...(w.includes("-") ? w.split("-") : [])]).filter(Boolean);
}
function sameRoot(a, b) {
  if (a === b || a.replace(/-/g, "") === b.replace(/-/g, "")) return true;
  const n = Math.min(a.length, b.length);
  if (n < 4) return false;
  let i = 0;
  while (i < n && a[i] === b[i]) i++;
  // 较短词最多允许 2 个词尾变化字符, 且共享前缀占比至少 75%, 避免 multi-/inter-/trans- 等前缀误撞。
  if (i === n) return n >= 5;
  return i >= 4 && n - i <= 2 && i / n >= 0.75;
}
function articleFallback(local, text) {
  const words = wordsOf(text);
  const target = words.join(" ");
  if (!target) return null;
  const advOnly = words.length === 1 && words[0].length > 4 && words[0].endsWith("ly");
  const forms = parts(words).flatMap(w => candidates(w));
  const has = h => forms.some(t => sameRoot(h, t));
  let best = null, bestScore = 0;
  for (const e of local) {
    const head = wordsOf(e.word).filter(w => !PLACEHOLDER.test(w));
    const content = head.filter(w => !STOP.has(w));
    const shared = content.filter(has).length;
    const inSentence = (" " + wordsOf(e.chunk).join(" ") + " ").includes(" " + target + " ");
    if (advOnly && !inSentence && !head.some(w => w.endsWith("ly"))) continue;
    const covered = content.length > 0 && shared === content.length;
    const insideHead = inSentence && words.some(w => !STOP.has(w)) && words.every(w => STOP.has(w) || head.includes(w));
    if (!((inSentence && shared) || covered || insideHead)) continue;
    const score = (inSentence ? 100 : 0) + (covered ? 50 : 0) + shared * 10 - Math.abs(head.length - words.length);
    if (score > bestScore) { best = e; bestScore = score; }
  }
  return best;
}

function phraseContextFallback(local, text, context) {
  if (!context) return null;
  const expandContraction = (s) => String(s || "").replace(/\bit['’]s\b/gi, "it is");
  const uWords = wordsOf(expandContraction(text));
  if (!uWords.length) return null;
  const ctxWords = new Set(wordsOf(context));
  const uWordForms = uWords.map(w => new Set(parts([w]).flatMap(p => candidates(p))));
  let best = null, bestScore = 0;
  for (const e of local) {
    if (!e.isPhrase) continue;
    const exactCtx = chunkMatchesContext(e, context);
    let relaxedCtx = false;
    if (!exactCtx) {
      const cWords = wordsOf(e.chunk).filter(w => !STOP.has(w));
      if (cWords.length >= 3) {
        const hit = cWords.filter(w => ctxWords.has(w)).length;
        relaxedCtx = hit >= 3 && hit / cWords.length >= 0.6;
      }
    }
    if (!exactCtx && !relaxedCtx) continue;
    const head = wordsOf(e.word).filter(w => !PLACEHOLDER.test(w));
    if (!head.length) continue;
    const headForms = head.map(h => new Set(parts([h]).flatMap(p => candidates(p))));
    let exactHits = 0;
    const allMatch = uWords.every((uw, i) => {
      for (let j = 0; j < head.length; j++) {
        if (head[j] === uw) { exactHits++; return true; }
        for (const f of uWordForms[i]) {
          if (headForms[j].has(f) || sameRoot(head[j], f)) return true;
        }
      }
      return false;
    });
    if (!allMatch) continue;
    const score = (exactCtx ? 100 : 50) + uWords.length * 10 + exactHits * 5 - Math.abs(head.length - uWords.length);
    if (score > bestScore) { best = e; bestScore = score; }
  }
  return best;
}

const DICT_SOURCES = [
  { dir: "a. language/20. resource/18. dict-index/01. 牛津高阶英汉双解词典第10版完美版", label: "牛津高阶" },
  { dir: "a. language/20. resource/18. dict-index/02. 剑桥在线英汉双解词典完美版", label: "剑桥" },
  { dir: "a. language/20. resource/18. dict-index/03. 韦氏高阶英汉双解词典2019完美版", label: "韦氏" },
  { dir: "a. language/20. resource/18. dict-index/05. 新牛津英汉双解大词典第2版", label: "新牛津" },
  { dir: "a. language/20. resource/18. dict-index/06. The Little Dict", label: "Little" },
  { dir: "a. language/20. resource/18. dict-index/07. 牛津大词典", label: "牛津大词典" },
];
const ROOTS_INDEX_DIR = "a. language/20. resource/18. dict-index/04. 词根词缀字典（合并增强版）";

function isSpellingVariant(a, b) {
  const x = (a || "").toLowerCase().replace(/-/g, "");
  const y = (b || "").toLowerCase().replace(/-/g, "");
  if (x === y) return true;
  for (const [p, q] of [["ise", "ize"], ["isation", "ization"], ["iser", "izer"], ["ae", "e"], ["oe", "e"], ["our", "or"], ["re", "er"], ["ller", "ler"], ["lling", "ling"], ["lled", "led"]]) {
    if (x.replace(p, q) === y.replace(p, q)) return true;
  }
  return false;
}

function sentenceAround(el) {
  const block = el.closest("p, li, blockquote, .cm-line") || el.parentElement;
  if (!block) return "";
  const full = block.textContent || "";
  try {
    if (typeof document === "undefined" || !document.createRange) return full;
    const range = document.createRange();
    range.selectNodeContents(block);
    range.setEndBefore(el);
    const offset = range.toString().length;
    const endOffset = offset + (el.textContent || "").length;
    const before = full.slice(0, offset);
    const after = full.slice(endOffset);
    const startIdx = Math.max(before.lastIndexOf(". "), before.lastIndexOf("? "), before.lastIndexOf("! "), before.lastIndexOf("。"), before.lastIndexOf("？"), before.lastIndexOf("！"));
    const endMatch = after.search(/[.?!](?:\s|$)|[。？！]/);
    const start = startIdx >= 0 ? startIdx + 1 : 0;
    const end = endMatch >= 0 ? endOffset + endMatch + 1 : full.length;
    return full.slice(start, end).trim() || full;
  } catch {
    return full;
  }
}

class TooltipMethods {
  async loadDictShard(dir, bucket) {
    if (!this.dictShardCache) this.dictShardCache = new Map();
    const cacheKey = `${dir}/${bucket}`;
    if (this.dictShardCache.has(cacheKey)) return this.dictShardCache.get(cacheKey);
    const adapter = this.app?.vault?.adapter;
    if (!adapter?.read) return null;
    const path = `${dir}/${bucket}.json`;
    const promise = (async () => {
      try {
        if (adapter.exists && !(await adapter.exists(path))) return null;
        const raw = await adapter.read(path);
        return JSON.parse(raw);
      } catch {
        return null;
      }
    })();
    this.dictShardCache.set(cacheKey, promise);
    const data = await promise;
    this.dictShardCache.set(cacheKey, data);
    return data;
  }

  async lookupRootMemory(word) {
    if (!word) return "";
    const bucket = /^[a-z]/.test(word) ? word[0] : "_";
    const shard = await this.loadDictShard(ROOTS_INDEX_DIR, bucket);
    return shard && typeof shard[word] === "string" ? shard[word] : "";
  }

  async lookupDictionary(text) {
    const rawKeys = candidates(text);
    // 优先查找还原后的原型（如 Casting -> cast），找不到再回退原词（如 morning 等无更好原型时）。
    const keys = rawKeys.length > 1 ? [...rawKeys.slice(1), rawKeys[0]] : rawKeys;
    const primarySources = DICT_SOURCES.slice(0, 4);
    const secondarySources = DICT_SOURCES.slice(4);
    // 先在主流词典（牛津高阶、剑桥、韦氏、新牛津）里按原型优先找独立词条，
    // 避免 Little 等补充词典里的冷门缩写（如 accus）抢占主流词典里的真词（如 accuse）。
    for (const sources of [primarySources, secondarySources]) {
      for (const allowDerivedRedirect of [false, true]) {
        for (const key of keys) {
          if (!key) continue;
          const bucket = /^[a-z]/.test(key) ? key[0] : "_";
          for (const source of sources) {
            const shard = await this.loadDictShard(source.dir, bucket);
            if (!shard || !(key in shard)) continue;
            let val = shard[key];
            let headword = key;
            if (typeof val === "string") {
              const target = val;
              if (!allowDerivedRedirect && !isSpellingVariant(key, target)) continue;
              const targetBucket = /^[a-z]/.test(target) ? target[0] : "_";
              const targetShard = targetBucket === bucket ? shard : await this.loadDictShard(source.dir, targetBucket);
              if (!targetShard || typeof targetShard[target] !== "object" || !targetShard[target]) continue;
              val = targetShard[target];
              headword = target;
            }
            if (!val || typeof val !== "object") continue;
            const mem = (await this.lookupRootMemory(headword)) || (headword !== key ? await this.lookupRootMemory(key) : "");
            const decomp = composeDecomp(val.zh || "", val.en || "", mem);
            if (!decomp.trim()) continue;
            return { word: headword, decomp, ph: val.ph || "", fromDictionary: source.label };
          }
        }
      }
    }
    return null;
  }

  // 中文释义：每个词性一行，直接取自笔记。
  renderMeaning(meaning, annotation = null, preserveHighlights = !annotation, highlightLeads = true) {
    const box = this.tip.createDiv({ cls: "hd-meaning hd-zh-block" });
    const lines = meaning.split(/<br\s*\/?>/i).map(l => l.trim()).filter(Boolean);
    lines.forEach((line, i) => {
      // 不同词性之间空一行
      const gap = i > 0 && /^[a-z]+\.\s/.test(line.replace(/<[^>]*>|\*\*|==/g, ""));
      appendMeaningInline(box.createDiv({ cls: gap ? "hd-zh-line hd-pos-gap" : "hd-zh-line" }), line, preserveHighlights, highlightLeads);
    });
    if (annotation && !parseEnglishSenseId(annotation.gloss)) highlightReadingSense(box, annotation.gloss);
  }

  // 注释为英文编号(#e1 / #ev1.2)时, 在英文块里高亮对应的主项或子项。
  highlightEnglishSense(box, gloss) {
    const id = parseEnglishSenseId(gloss);
    if (!id) return false;
    const groups = [], holders = [];
    let current = null;
    for (const el of box.children) {
      if (el.classList.contains("hd-en-pos-tag")) {
        current = { pos: el.textContent.trim(), rows: [] };
        groups.push(current); holders.push([]);
      } else if (el.classList.contains("hd-en-body") && current) {
        for (const row of el.children) {
          if (row.classList.contains("hd-en-examples")) continue;
          const sub = row.classList.contains("hd-en-sub");
          current.rows.push(sub ? "sub" : "main");
          holders[holders.length - 1].push(sub ? row.lastElementChild : row);
        }
      }
    }
    const hit = englishSenseTarget(groups, id);
    const holder = hit && holders[hit.group][hit.row];
    if (!holder) return false;
    const mark = document.createElement("mark");
    mark.className = "hd-context-sense";
    mark.textContent = holder.textContent;
    holder.textContent = "";
    holder.appendChild(mark);
    return true;
  }

  // Explicit dictionary cross-references stay article-local. They never change
  // the primary word card or the hovered source range.
  renderSenseReference(annotation, path) {
    const entry = this.lookupAnnotation({ word: annotation.reference, gloss: annotation.gloss }, path);
    this.tip.createDiv({ cls: "hd-current-sense", text: `本文用法参见: ${annotation.reference}` });
    if (!entry) {
      this.tip.createDiv({ cls: "hd-current-sense", text: "参照词条未找到, 请核对" });
      return false;
    }
    const meaning = entry.decomp.split(/<br\s*\/?>\s*<br\s*\/?>/i).map(s => s.trim()).find(s => s && !/^\/[^/]+\/$/.test(s)) || "";
    this.renderMeaning(meaning, annotation, !annotation, !entry.isPhrase);
    return true;
  }

  // 牛津英文释义：`v. 主项<br>&emsp;• 子项<br>主项<br>n. 主项`，不编号。
  // 整块是两列网格：左列词性，右列释义；所有词性的主项共用右列左对齐，子项圆点再缩进一级。
  // 若有「例句」列（与英意按 <br> 逐行一一对应），每条义项正下方紧跟对应例句。
  renderEnglishBlock(enText, container, gloss = null, examplesText = "", markedLines = null) {
    const box = container.createDiv({ cls: "hd-en-block" });
    let body = null;
    const group = (pos) => {
      box.createDiv({ cls: "hd-en-pos-tag", text: pos });
      body = box.createDiv({ cls: "hd-en-body" });
    };
    const enLines = enText.split(/<br\s*\/?>/i).map(r => r.replace(/&emsp;|&nbsp;/g, " ").trim()).filter(Boolean);
    const exLines = examplesText ? examplesText.split(/<br\s*\/?>/i).map(r => r.replace(/&emsp;|&nbsp;/g, " ").trim()) : [];
    const appendExamples = (idx) => {
      const rawEx = (exLines[idx] || "").replace(/^(?:n|v|vb|vt|vi|adj|adv|prep|conj|pron|int|det|num|abbr|comb|contr|inf|symbol|exclam|prefix|suffix|phr)\.\s+/i, "").trim();
      if (!rawEx || rawEx === "-" || rawEx === "—") return;
      const items = rawEx.split(/;\s+/).map(s => s.trim()).filter(Boolean);
      if (!items.length) return;
      const exBox = body.createDiv({ cls: "hd-en-examples" });
      for (const item of items) exBox.createDiv({ cls: "hd-en-example", text: item });
    };
    enLines.forEach((line, idx) => {
      const isMarked = Boolean(markedLines && markedLines[idx]);
      const sub = line.match(/^•\s*(.+)$/);
      if (sub) {
        if (!body) group("");
        const item = body.createDiv({ cls: "hd-en-sub" });
        item.createSpan({ cls: "hd-en-bullet", text: "•" });
        if (isMarked) item.createEl("strong", { text: sub[1] });
        else item.createSpan({ text: sub[1] });
        appendExamples(idx);
        return;
      }
      const pos = line.match(EN_POS);
      if (pos || !body) group(pos ? pos[1] : "");
      const text = pos ? pos[2] || "" : line;
      if (text) {
        if (isMarked) {
          const div = body.createDiv({ cls: "hd-en-main" });
          div.createEl("strong", { text });
        } else {
          body.createDiv({ cls: "hd-en-main", text });
        }
        appendExamples(idx);
      }
    });
    if (gloss) this.highlightEnglishSense(box, gloss);
  }

  fileFor(el) {
    for (const leaf of this.app.workspace.getLeavesOfType("markdown")) {
      if (leaf.view.containerEl.contains(el)) return leaf.view.file;
    }
    return this.app.workspace.getActiveFile();
  }

  // 文章只查本篇自己的表; 找不到时在 show() 中直接回退本地词典检索。
  lookup(text, path, context = "", preferPhrase = false) {
    return this.lookupLocal(text, path, context, preferPhrase);
  }

  lookupLocal(text, path, context = "", preferPhrase = false) {
    const keys = candidates(text);
    const { list: local, byWord, byKey } = this.lookupIndexFor(path);
    const pick = (list) => {
      if (!list.length) return null;
      if (preferPhrase) {
        const phrases = list.filter(e => e.isPhrase);
        if (phrases.length) return phrases.find(e => chunkMatchesContext(e, context)) || phrases[0];
      }
      return list.find(e => chunkMatchesContext(e, context)) || list[0];
    };
    // Prefer an actual headword over another entry's bold-example alias.
    // Otherwise sustainable can resolve to sustain, or negotiate to a phrase.
    const exact = [];
    for (const key of keys) {
      const bucket = byWord.get(key);
      if (bucket) exact.push(...bucket);
    }
    if (exact.length) {
      if (!preferPhrase || exact.some(e => e.isPhrase)) return pick(exact);
    }
    const singleWord = !/\s/.test(normalize(text));
    for (const key of keys) {
      const bucket = byKey.get(key);
      if (!bucket) continue;
      if (preferPhrase) {
        const pHits = bucket.filter(e => e.isPhrase);
        if (pHits.length) {
          const ctxHit = context ? pHits.find(e => chunkMatchesContext(e, context)) : pHits[0];
          if (ctxHit) return ctxHit;
        }
      }
      // `harbour / harbor` 这类英美拼写词头仍算单词。
      const hits = singleWord ? bucket.filter((e) => !/\s/.test(e.word.replace(/\s*\/\s*/g, "/"))) : bucket;
      if (hits.length && (!preferPhrase || hits.some(e => e.isPhrase))) return pick(hits);
      if (singleWord) {
        const ctxHit = context ? bucket.find((e) => chunkMatchesContext(e, context)) : bucket[0];
        if (ctxHit && (!preferPhrase || ctxHit.isPhrase)) return ctxHit;
      }
    }
    if (preferPhrase && articleNotePath(path)) {
      const ctxPhrase = phraseContextFallback(local, text, context);
      if (ctxPhrase) return ctxPhrase;
    }
    if (exact.length) return pick(exact);
    return articleNotePath(path) ? articleFallback(local, text) : null;
  }

  lookupListening(text, path, context = "") {
    const source = listeningNotePath(path);
    if (!source) return null;
    const keys = candidates(text);
    if (!this.entriesCache) this.entriesCache = new Map();
    const cacheKey = `listening:${this.libraryRevision}:${source}`;
    let rows = this.entriesCache.get(cacheKey);
    if (!rows) {
      rows = [];
      for (const bucket of this.fileEntries.values()) {
        for (const entry of bucket) {
          if (entry.sourcePath && listeningNotePath(entry.sourcePath) === source) rows.push(entry);
        }
      }
      if (this.entriesCache.size > 24) this.entriesCache.clear();
      this.entriesCache.set(cacheKey, rows);
    }
    const entries = rows.filter(entry => entry.decomp && keys.some(key => entry.keys.has(key)));
    // Prefer a real headword, then this occurrence's complete chunk.
    const exact = entries.filter(entry => keys.includes(entry.word));
    const matches = exact.length ? exact : entries;
    return matches.find(entry => chunkMatchesContext(entry, context)) || matches[0] || null;
  }

  // Article annotations select an exact headword and a compatible part of speech.
  // Prefer a definition containing the selected sense across duplicate wordbooks.
  lookupAnnotation(annotation, path) {
    const id = parseSenseId(annotation.gloss);
    const tagged = !annotation.reference && (id?.pos ? [null, id.pos + "."] : annotation.gloss.match(/^(n\.|v\.|vb\.|vt\.|vi\.|adj\.|adv\.|prep\.|conj\.|pron\.|int\.|det\.|num\.)\s+/));
    const bucket = this.lookupIndexFor(path).byWord.get(normalize(annotation.word)) || [];
    const matches = bucket.map(entry => {
      const meaning = entry.decomp.split(/<br\s*\/?>\s*<br\s*\/?>/i).map(s => s.trim()).find(s => s && !/^\/[^/]+\/$/.test(s)) || "";
      const lines = meaning.split(/<br\s*\/?>/i).map(s => s.replace(/<[^>]*>|\*\*|==/g, "").trim()).filter(Boolean);
      const positions = lines.map(s => s.match(/^(n\.|v\.|vb\.|vt\.|vi\.|adj\.|adv\.|prep\.|conj\.|pron\.|int\.|det\.|num\.)\s*/)?.[1]).filter(Boolean);
      const verbTag = tagged?.[1] === "v." && positions.some(p => p === "vi." || p === "vt." || p === "vb.");
      return { entry, lines, compatible: !tagged || !positions.length || positions.includes(tagged[1]) || verbTag };
    }).filter(hit => hit.compatible);
    return (matches.find(hit => readingSenseMatches(hit.lines, annotation.gloss).length === 1) || matches[0])?.entry || null;
  }

  // 表格行只读取本行释义与拆解; 拆解为空时仍可单独显示本行意群。
  lookupRow(row, path) {
    const table = row.closest("table");
    const headers = Array.from(table?.querySelector("thead tr, tr")?.cells || [], headerText);
    const column = detailColumn(headers);
    if (column < 0) return null;
    let decomp = cellMarkdown(row.cells[column]).replace(LEADING_BREAKS, "");
    const meaningColumn = headers[column] === "释义" || !headers.some((h) => /拆解|英意/.test(h)) ? -1 : headers.indexOf("释义");
    const memoryColumn = headers[column] === "释义" ? -1 : headers.indexOf("记忆");
    const meaningMd = meaningColumn >= 0 && row.cells[meaningColumn] ? cellMarkdown(row.cells[meaningColumn]) : "";
    const memoryMd = memoryColumn >= 0 && row.cells[memoryColumn] ? cellMarkdown(row.cells[memoryColumn]) : "";
    if (meaningMd || memoryMd) decomp = composeDecomp(meaningMd, decomp, memoryMd);
    if (!decomp.trim()) return null;
    const synColumn = headers.indexOf("同义词");
    const syn = synColumn >= 0 && row.cells[synColumn] ? cellMarkdown(row.cells[synColumn]).trim() : "";
    const exColumn = headers.indexOf("例句");
    const examples = exColumn >= 0 && row.cells[exColumn] ? cellMarkdown(row.cells[exColumn]).trim() : "";
    const phColumn = headers.indexOf("音标");
    const phBlock = decomp.split(/<br\s*\/?>\s*<br\s*\/?>/i).find((part) => /^\/[^/]+\/$/.test(part.trim()));
    // 单词表的音标写在单词格第二行(`word<br>/音标/`), 页面上隐藏, 只在卡片显示。
    const wordLines = cellMarkdown(wordCellOf(row)).replace(LEADING_BREAKS, "").split(/<br\s*\/?>/i).map((s) => s.trim());
    const wordPh = wordLines.slice(1).find((s) => /^\/[^/]+\/$/.test(s)) || "";
    const ph = (phColumn >= 0 ? cellMarkdown(row.cells[phColumn]) : phBlock || wordPh).replace(/^\/|\/$/g, "").trim();
    const wordIdx = isChunkHeader(headers[0]) ? 1 : 0;
    const isPhrase = /短语|词块|^表达$/.test(headers[wordIdx] || "") || isPhraseCategoryHeader(headers[wordIdx] || "") || ["phrase", "context"].includes(libraryKind(path));
    return { word: normalize(cellHeadword(wordCellOf(row))), decomp, ph, path, isMeaning: headers[column] === "释义", isPhrase, ...(syn ? { syn } : {}), ...(examples ? { examples } : {}) };
  }

  appendEntrySources(entry, path) {
    // 文章卡片不显示来源。
    if (!entry?.path || !readingNotePath(path) || articleNotePath(path)) return;
    const paths = new Set([entry.path]);
    for (const other of this.entriesFor(path)) {
      if (other.word === entry.word && other.path) paths.add(other.path);
    }
    const footer = this.tip.createDiv({ cls: "hd-entry-sources" });
    for (const source of paths) {
      footer.createDiv({ text: source.replace(/\.md$/i, "") });
    }
  }

  appendQuestionTypes(row) {
    const types = [];
    for (const q of row.querySelectorAll(".hd-qtype")) {
      const m = q.textContent.trim().match(QTYPE);
      if (m && !types.includes(m[1])) types.push(m[1]);
    }
    if (types.length) this.tip.createDiv({ cls: "hd-qtypes", text: types.join(" · ") });
  }

  appendRowContext(row, parent = this.tip) {
    const table = row.closest("table.hd-context-card");
    if (!table) return false;
    const names = Array.from(table.querySelector("thead tr, tr")?.cells || [], headerText);
    const column = contextCardColumn(names, this.fileFor(row)?.path || "");
    const cell = row.cells[column];
    const content = cell && (cell.querySelector(":scope > .table-cell-wrapper") || cell).cloneNode(true);
    if (!content) return false;
    content.querySelectorAll("button, .audio-playback-btn, .hd-promote, .cm-editor, .hd-br-space, .hd-qtype").forEach(node => node.remove());
    content.querySelectorAll(".hd-br-hidden").forEach(br => br.classList.remove("hd-br-hidden"));
    if (!content.textContent.trim()) return false;
    const block = parent.createDiv({ cls: "hd-card-context" });
    block.createSpan({ cls: "hd-card-context-body" }).append(...content.childNodes);
    return true;
  }

  showRowContext(row, anchor) {
    this.tip.empty();
    if (!this.appendRowContext(row)) return this.hide();
    this.appendQuestionTypes(row);
    this.tip.show();
    this.position(row, anchor);
  }

  showPhrase(row, anchor) {
    const isBase = !!row.closest(".hd-base-table");
    const cell = isBase ? row.cells[1] : row.cells[0];
    const hidden = cell && cell.querySelector(".hd-phrase-meaning");
    if (!hidden || !hidden.textContent.trim()) return this.hide();
    this.tip.empty();
    const body = this.tip.createDiv({ cls: "hd-meaning hd-phrase-body" });
    body.append(...hidden.cloneNode(true).childNodes);
    unwrapCardMarks(body);
    // The clone starts with the two <br> that separated phrase from 释义.
    Array.from(body.querySelectorAll("br")).slice(0, 2).forEach((br) => br.remove());
    if (isBase) {
      const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
      const gloss = walker.nextNode();
      if (gloss && /[;；]/.test(gloss.nodeValue)) {
        const fragment = document.createDocumentFragment();
        gloss.nodeValue.split(/[;；]/).map((part) => part.trim()).filter(Boolean).forEach((part, i) => {
          if (i) fragment.appendChild(document.createElement("br"));
          fragment.appendChild(document.createTextNode(part));
        });
        gloss.replaceWith(fragment);
      }
    }
    const examples = row.querySelectorAll(".hd-ex-meaning");
    if (examples.length) {
      const list = this.tip.createDiv({ cls: "hd-decomp hd-examples" });
      examples.forEach((ex, i) => {
        if (i > 0) list.createEl("br");
        list.createEl("strong", { text: ex.dataset.word });
        list.appendText(" " + ex.textContent.trim());
      });
    }
    this.appendQuestionTypes(row);
    this.tip.show();
    this.position(row, anchor);
  }

  // Column tables: the hidden cells' rendered content, one block per column.
  showColumns(row, anchor) {
    const hidden = row.closest(".hd-column-table").dataset.hdHidden.split(",").map(Number);
    this.tip.empty();
    for (const i of hidden) {
      const cell = row.cells[i];
      if (!cell) continue;
      const content = (cell.querySelector(":scope > .table-cell-wrapper") || cell).cloneNode(true);
      content.querySelectorAll("button, .audio-playback-btn").forEach((b) => b.remove());
      if (!content.textContent.trim()) continue;
      const block = this.tip.createDiv({ cls: this.tip.childElementCount ? "hd-decomp" : "hd-meaning" });
      block.append(...content.childNodes);
      unwrapCardMarks(block);
    }
    if (!this.tip.childElementCount) return this.hide();
    this.tip.show();
    this.position(row, anchor);
  }

  showBaseExamples(row) {
    const cell = row.cells[2];
    const content = cell && (cell.querySelector(":scope > .table-cell-wrapper") || cell).cloneNode(true);
    if (!content) return this.hide();
    content.querySelectorAll("button, .audio-playback-btn, .cm-editor").forEach((node) => node.remove());
    if (!content.textContent.trim()) return this.hide();
    this.tip.empty();
    this.tip.createDiv({ cls: "hd-base-examples-body" }).append(...content.childNodes);
    this.tip.show();
    this.position(row, row.cells[0]);
  }

  async show(el, anchor) {
    this.cancelHide();
    // Clear the previous card before any asynchronous lookup for the new content.
    this.stopListeningHover();
    this.activeEntry = null;
    this.tip.hide();
    this.clearReadingHighlight();
    const scopeFile = this.fileFor(el);
    if (!isInScope(scopeFile)) return this.hide();
    if (isPluginExcludedNote(scopeFile)) {
      const row = el.closest(".hd-base-examples-table tr.hd-row");
      const cell = anchor && anchor.closest("td, th");
      if (!row || (cell !== row.cells[0] && cell !== row.cells[1])) return this.hide();
      ++this.hoverToken;
      this.activeEl = el;
      this.activeCell = anchor;
      return this.showBaseExamples(row);
    }
    // 高亮更新期间不弹卡片。
    if (this.promotePending) return;
    if (el.matches("tr.hd-row") && el.closest(".hd-phrase-library") && !el.closest(".hd-context-card")) return this.hide();
    const token = ++this.hoverToken;
    this.activeEl = el;
    this.activeCell = anchor || (el.matches("tr") ? wordCellOf(el) : el);
    if (el.matches("tr.hd-row") && el.closest(".hd-phrase-library.hd-context-card")) return this.showRowContext(el, anchor);
    if (el.matches("tr.hd-row") && el.closest(".hd-writing-example-table")) return this.showWritingExample(el, anchor);
    const para = (el.closest?.("[data-hd-para]") || el.querySelector?.("[data-hd-para]"))?.dataset?.hdPara;
    if (para) return this.showParaphrase(el, anchor, para);
    const slotNode = el.closest?.("[data-hd-slot-name]") || el.querySelector?.("[data-hd-slot-name]");
    if (slotNode?.dataset?.hdSlotName) {
      return this.showSlot(el, anchor, slotNode.dataset.hdSlotName, slotNode.dataset.hdSlotRole || "");
    }
    if (el.matches("tr.hd-row") && el.closest(".hd-phrase-table, .hd-base-table")) return this.showPhrase(el, anchor);
    if (el.matches("tr.hd-row") && el.closest(".hd-column-table")) return this.showColumns(el, anchor);
    const isRow = el.matches("tr.hd-row");
    const text = isRow ? cellHeadword(wordCellOf(el)) : el.textContent || "";
    if (!text.trim()) return this.hide();
    const file = this.fileFor(el);
    if (!isRow) await this.ensureIndex(file);
    const path = file ? file.path : "";
    const occurrence = isRow ? null : this.readingOccurrence(el, path);
    const annotation = occurrence?.annotation || null;
    if (annotation?.changed) {
      if (token !== this.hoverToken || this.activeEl !== el) return;
      this.tip.empty();
      this.tip.createDiv({ cls: "hd-current-sense", text: "正文已改动, 请核对词义" });
      this.tip.show();
      this.position(el, anchor);
      return;
    }
    if (!annotation && text.length > 60) return this.hide();
    const context = isRow ? "" : sentenceAround(el);
    const isUnderline = el.matches("u");
    const isInlineMark = el.matches("mark, .cm-highlight") || isUnderline;
    let entry = isRow ? this.lookupRow(el, path) : annotation
      ? this.lookupAnnotation(annotation, path)
      : isInlineMark ? this.lookup(occurrence?.text || text, path, context, isUnderline) : null;
    let fromDict = false;
    if (!entry?.decomp && !isRow && !annotation && isInlineMark) {
      entry = await this.lookupDictionary(occurrence?.text || text);
      fromDict = Boolean(entry?.decomp);
    }
    if (token !== this.hoverToken || this.activeEl !== el) return;
    if (!entry?.decomp) {
      if (isRow && el.closest(".hd-context-card")) return this.showRowContext(el, anchor);
      if (!annotation) return this.hide();
      this.tip.empty();
      this.tip.createDiv({ cls: "hd-head-row" }).createDiv({ cls: "hd-headword", text: cleanText(annotation.word) });
      this.tip.createDiv({ cls: "hd-current-sense", text: parseSenseId(annotation.gloss) ? `本文义编号 ${annotation.gloss}, 词库未收录` : `本文义: ${annotation.gloss}` });
      this.highlightReadingOccurrence(el, path, occurrence);
      this.tip.show();
      this.position(el, anchor);
      return;
    }

    if (!isRow && !fromDict && listeningNotePath(path)) {
      this.tip.empty();
      // 听力原文卡片: 词条来自本篇词表, 释义里的 **...** 是本篇最佳释义, 排到最前并加粗。
      this.renderMeaning(frontContextSense(definitionOnly(entry.decomp)), null, false, !entry.isPhrase);
      const resolved = this.tableSound?.resolveListeningAudio(entry);
      this.activeEntry = entry;
      this.highlightReadingOccurrence(el, path, occurrence, this.siblingPhraseNodes(el, path, entry, context));
      this.tip.show();
      this.position(el, anchor);
      if (resolved?.paths.length && this.tableSound?.settings?.listeningHoverAudio) {
        this.listeningHoverAudio = true;
        this.tableSound.stopCurrentAudio();
        void this.tableSound.playResolvedAudio(el, resolved, { silent: true, owner: "listening-hover" });
      }
      return;
    }

    let parts = entry.decomp.split(/<br\s*\/?>\s*<br\s*\/?>/).map((p) => p.trim()).filter(Boolean);
    let ph = entry.ph || "";

    parts = parts.filter((part) => {
      if (!/^\/[^/]+\/$/.test(part)) return true;
      if (!ph) ph = part.slice(1, -1).trim();
      return false;
    });

    let meaning = parts[0] || "";
    let remaining = parts.slice(1);
    const enParts = [];

    // 末尾连续的不含中文段落全部归入「英意」区，避免英意内出现 <br><br> 时把前段英文漏进「记忆」区。
    while (remaining.length > 0 && !/[\u4e00-\u9fa5]/.test(remaining[remaining.length - 1])) {
      enParts.unshift(remaining.pop());
    }
    const enBlock = enParts.length ? enParts.join("<br>") : null;
    const decompParts = remaining;

    this.tip.empty();
    const phText = ph ? (ph.startsWith("/") ? ph : `/${ph}/`) : "";
    const libraryRow = isRow && !!el.closest(".hd-context-card");
    const rowWord = isRow && !entry.isPhrase ? cleanText(cellHeadword(wordCellOf(el)) || entry.displayWord || entry.word) : "";
    const headword = !isRow && readingNotePath(path)
      ? (annotation?.word ? cleanText(annotation.word) : (entry.displayWord || entry.word))
      : rowWord;
    const decompText = decompParts.join("<br>");
    if (libraryRow && entry.isPhrase) {
      const line = this.tip.createDiv({ cls: "hd-table-card-topline" });
      this.appendRowContext(el, line);
      if (phText) line.createSpan({ cls: "hd-ph", text: phText });
    } else if (headword) {
      // 阅读卡片与单词表卡片首行一致: 单词在左(按记忆拆解深浅划分词根词缀), 音标在右, 同一行对齐。
      const head = this.tip.createDiv({ cls: "hd-head-row" });
      const titleEl = head.createDiv({ cls: "hd-headword" });
      appendMorphemeHeadword(titleEl, headword, decompText);
      if (entry.fromDictionary) titleEl.createSpan({ cls: "hd-dict-badge", text: typeof entry.fromDictionary === "string" ? entry.fromDictionary : "词典" });
      if (phText) head.createDiv({ cls: "hd-ph", text: phText });
      if (libraryRow) this.appendRowContext(el, this.tip);
    } else if (libraryRow) {
      const line = this.tip.createDiv({ cls: "hd-table-card-topline" });
      this.appendRowContext(el, line);
      if (phText) line.createSpan({ cls: "hd-ph", text: phText });
    } else if (phText || entry.fromDictionary) {
      const head = this.tip.createDiv({ cls: "hd-head-row" });
      if (entry.fromDictionary) {
        const titleEl = head.createDiv({ cls: "hd-headword" });
        appendMorphemeHeadword(titleEl, entry.displayWord || entry.word || "", decompText);
        titleEl.createSpan({ cls: "hd-dict-badge", text: typeof entry.fromDictionary === "string" ? entry.fromDictionary : "词典" });
      }
      if (phText) head.createDiv({ cls: "hd-ph", text: phText });
    }
    // Library tables already show the definition beside the headword.
    if (meaning && meaning.trim() && !(isRow && el.closest(".hd-context-card"))) {
      // 渲染层: 文章原文卡片里的语境义项排到最前; 所有卡片都不再高亮 ==...== (源码不变)。
      // 短语不标紫色首词(.hd-sense-lead), 保持正常文字显示。
      const shown = annotation ? meaning : frontContextSense(meaning);
      this.renderMeaning(shown, annotation?.reference ? null : annotation, false, !entry.isPhrase);
    }
    if (annotation?.reference) this.renderSenseReference(annotation, path);
    if (decompParts.length) {
      // 记忆锚点与中文释义同属中文部分，不加分割线
      appendInline(this.tip.createDiv({ cls: "hd-decomp hd-anchor" }), decompParts.join("<br>"));
    }
    this.appendSynonyms(entry.syn);
    if (enBlock) {
      const ordered = !annotation && meaning ? frontContextEnglish(meaning, enBlock, entry.examples || "") : { en: enBlock, examples: entry.examples || "", marked: [] };
      this.renderEnglishBlock(ordered.en, this.tip, annotation?.reference ? null : annotation?.gloss, ordered.examples, ordered.marked);
    }
    if (el.matches("tr.hd-row")) this.appendQuestionTypes(el);
    if (!this.tip.textContent.trim()) return this.hide();
    if (!isRow) {
      this.activeEntry = entry;
      this.appendEntrySources(entry, path);
      this.highlightReadingOccurrence(el, path, occurrence, this.siblingPhraseNodes(el, path, entry, context));
    }
    this.tip.show();
    this.position(el, anchor);
  }

  // 分段短语（如 `<u>point to</u> it <u>as</u>` 对应 `point to AAA as BBB`）：
  // 悬停其中一段时，把同一句子里指向同一词条的其他 `<u>` 也一并高亮。
  siblingPhraseNodes(el, path, entry, context) {
    if (!el?.matches?.("u") || !entry?.isPhrase || !context) return [];
    const block = el.closest?.("p, li, blockquote, .cm-line") || el.parentElement;
    if (!block?.querySelectorAll) return [];
    const sameEntry = (other) => other === entry || (
      Boolean(other) && Boolean(entry.word)
      && other.word === entry.word
      && (other.chunk || "") === (entry.chunk || "")
    );
    const extras = [];
    for (const sib of block.querySelectorAll("u")) {
      if (sib === el) continue;
      if (sib.closest?.("table, pre, code, .internal-embed")) continue;
      if (!sib.textContent?.trim()) continue;
      const sibCtx = sentenceAround(sib);
      if (sibCtx !== context) continue;
      if (sameEntry(this.lookup(sib.textContent, path, sibCtx, true))) extras.push(sib);
    }
    return extras;
  }

  // 同义词: 来自表格「同义词」列, `n. a, b<br>v. c, d` 每个词性一行, 词典没有的词该格为空, 不显示。
  appendSynonyms(syn) {
    if (!syn || !syn.trim()) return;
    const items = syn.split(/<br\s*\/?>/i).map((s) => s.trim()).filter(Boolean);
    if (!items.length) return;
    const box = this.tip.createDiv({ cls: "hd-synonyms" });
    for (const text of items) {
      const m = text.match(/^([a-z]+\.)\s+(.*)$/);
      const line = box.createDiv({ cls: "hd-syn-line" });
      if (m) line.createSpan({ cls: "hd-syn-pos", text: m[1] });
      line.createSpan({ cls: "hd-syn-words", text: m ? m[2] : text });
    }
  }

  // Vocabulary cards span the full table; other table cards keep their two-column width.
  position(el, anchor) {
    let target = anchor || this.activeCell || (el && el.matches("tr") ? el.cells[0] : el) || this.activeEl;
    if (!target) return;

    let row = el && el.matches("tr.hd-row") ? el : (target.closest ? target.closest("tr") : null);
    const pad = 4;

    if (this.tip.querySelector(".hd-slot-card")) {
      const r = target.getBoundingClientRect();
      const gap = 4;
      const edge = 8;
      this.tip.style.width = "max-content";
      this.tip.style.maxWidth = `${Math.min(360, window.innerWidth - edge * 2)}px`;
      this.tip.style.top = `${r.bottom + gap}px`;
      this.tip.style.maxHeight = "";
      this.tip.style.overflowY = "visible";
      const w = this.tip.offsetWidth || 0;
      const left = Math.max(edge, Math.min(r.left, window.innerWidth - w - edge));
      this.tip.style.left = `${left}px`;
      return;
    }

    if (row && row.cells.length >= 2) {
      const cell1 = row.cells[0];
      // 第二列可能是隐藏的音标列: 取第一个可见的非词头格。
      const cell2 = Array.from(row.cells).slice(1).find(cell => !cell.classList.contains("hd-hidden-col")) || cell1;
      const r1 = cell1.getBoundingClientRect();
      const r2 = cell2.getBoundingClientRect();
      const tableRect = row.closest(".hd-decomp-table, .hd-context-card, .hd-writing-example-table")?.getBoundingClientRect();
      const rawLeft = tableRect ? tableRect.left : r1.left;
      const rawWidth = tableRect ? tableRect.width : r2.right - r1.left;
      const maxWidth = window.innerWidth ? Math.max(0, window.innerWidth - pad * 2) : rawWidth;
      const width = maxWidth > 0 ? Math.min(rawWidth, maxWidth) : rawWidth;
      const left = window.innerWidth
        ? Math.max(pad, Math.min(rawLeft, Math.max(pad, window.innerWidth - width - pad)))
        : rawLeft;

      this.tip.style.width = `${width}px`;
      this.tip.style.maxWidth = `${width}px`;
      this.tip.style.left = `${left}px`;

      this.placeBelow(Math.max(r1.bottom, r2.bottom), pad);
    } else {
      // In-article highlights (or non-table elements)
      const container = target.closest(".markdown-rendered, .cm-content, .markdown-preview-view") || target.parentElement;
      const cr = container ? container.getBoundingClientRect() : null;
      const r = target.getBoundingClientRect();
      const pad = 4;

      let left = r.left;
      let width = 0;

      if (cr) {
        left = cr.left;
        width = cr.width;
      } else {
        width = Math.min(window.innerWidth - 32, 720);
        left = Math.max(pad, (window.innerWidth - width) / 2);
      }

      this.tip.style.width = `${width}px`;
      this.tip.style.maxWidth = `${width}px`;
      this.tip.style.left = `${left}px`;

      this.placeBelow(r.bottom, pad);
    }
  }

  // Always tightly below the anchor (0px gap), never flipped above or shifted
  // over it; when the viewport bottom is too close, the card scrolls instead.
  placeBelow(top, pad) {
    this.tip.style.top = `${top}px`;
    this.tip.style.maxHeight = `${Math.max(0, window.innerHeight - top - pad)}px`;
    this.tip.style.overflowY = "auto";
  }

  // 对错标记的卡片: 在 ✅/❌ 正上方, 留 10px 间距, 宽度与正文列一致; 上方空间不够时卡片内部滚动。
  positionAbove(el) {
    const pad = 4;
    const container = el.closest(".markdown-rendered, .cm-content, .markdown-preview-view") || el.parentElement;
    const cr = container ? container.getBoundingClientRect() : null;
    const r = el.getBoundingClientRect();
    let left, width;
    if (cr) { left = cr.left; width = cr.width; }
    else { width = Math.min(window.innerWidth - 32, 720); left = Math.max(pad, (window.innerWidth - width) / 2); }
    this.tip.style.width = `${width}px`;
    this.tip.style.maxWidth = `${width}px`;
    this.tip.style.left = `${left}px`;
    const gap = 10;
    const room = Math.max(0, r.top - pad - gap);
    this.tip.style.maxHeight = `${room}px`;
    this.tip.style.overflowY = "auto";
    const height = Math.min(this.tip.offsetHeight, room);
    this.tip.style.top = `${r.top - gap - height}px`;
  }

  // 写作卡槽表: 悬停行时以卡片展示隐藏的「例句」列, 并将例句中对应第一列短语的加粗/高亮片段标为高亮。
  showWritingExample(row, anchor) {
    const table = row.closest("table");
    const headers = Array.from(table?.querySelector("thead tr, tr")?.cells || [], headerText);
    const exCol = headers.indexOf("例句");
    const exCell = exCol >= 0 ? row.cells[exCol] : null;
    const md = exCell ? cellMarkdown(exCell).trim() : "";
    if (!md) return this.hide();
    this.tip.empty();
    const card = this.tip.createDiv({ cls: "hd-writing-example-card" });
    const lines = md.split(/<br\s*\/?>/i).map((s) => s.trim()).filter(Boolean);
    lines.forEach((line, idx) => {
      const p = card.createDiv({ cls: "hd-writing-example-line" });
      if (idx > 0) p.classList.add("hd-writing-example-sep");
      let bold = false;
      let mark = false;
      for (const part of line.split(/(\*\*|==)/)) {
        if (part === "**") bold = !bold;
        else if (part === "==") mark = !mark;
        else if (part) {
          if (bold || mark) p.createSpan({ cls: "hd-writing-ex-hl", text: part });
          else p.appendText(part);
        }
      }
    });
    this.tip.show();
    this.position(row, anchor);
  }

  // 写作范例卡槽: 悬停仅显示该片段的卡槽名与句法成分（紧凑浮层，不展开表格条目）。
  showSlot(el, anchor, slotName, slotRole) {
    this.tip.empty();
    const card = this.tip.createDiv({ cls: "hd-slot-card" });
    const head = card.createDiv({ cls: "hd-slot-head" });
    head.createSpan({ cls: "hd-slot-name", text: slotName });
    if (slotRole) head.createSpan({ cls: "hd-slot-role", text: slotRole });
    this.highlightReadingOccurrence(el, this.fileFor(el)?.path || "", null);
    this.tip.show();
    this.position(el, anchor);
  }

  // 题目里的同义改写: 悬停显示原文表达（多个以 / 分隔, 每条后的【反】表示反义对立）。
  showParaphrase(el, anchor, text) {
    const phrases = text.split(/\s+\/\s+/).map(p => p.trim()).filter(Boolean);
    if (!phrases.length) return this.hide();
    this.tip.empty();
    const box = this.tip.createDiv({ cls: "hd-meaning hd-para-body" });
    phrases.forEach((phrase, i) => {
      if (i) box.createEl("br");
      const negated = phrase.includes("【反】");
      box.appendText((negated ? "（反）" : "") + phrase.replace(/【反】/g, "").trim());
    });
    this.highlightReadingOccurrence(el, this.fileFor(el)?.path || "", null);
    this.tip.show();
    this.position(el, anchor);
  }

  // 离开词条后留一小段时间让鼠标移到卡片上; 期间进入卡片或回到词条就取消, 否则收起。
  scheduleHide(delay = 0) {
    // 离开即消失: 默认不留延迟, 直接收起。
    if (delay <= 0) return this.hide();
    if (this.hideTimer) return;
    this.hideTimer = setTimeout(() => { this.hideTimer = null; this.hide(); }, delay);
  }

  cancelHide() {
    clearTimeout(this.hideTimer);
    this.hideTimer = null;
  }

  hide() {
    this.cancelHide();
    this.hoverToken++;
    this.stopListeningHover();
    this.clearReadingHighlight();
    this.activeEl = null;
    this.activeCell = null;
    this.activeEntry = null;
    this.tip.hide();
  }

  stopListeningHover() {
    if (this.listeningHoverAudio) this.tableSound?.stopCurrentAudio("listening-hover");
    this.listeningHoverAudio = false;
  }
}

module.exports = { TooltipMethods, sentenceAround };
