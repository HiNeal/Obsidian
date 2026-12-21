// 纯文本工具: Markdown 表格行切分、单元格清洗、HTML 转义、音频 slug。不依赖 Obsidian, test.js 直接调用。

function splitRow(line) {
  let s = line.trim();
  if (s.startsWith("|")) s = s.slice(1);
  if (s.endsWith("|") && !s.endsWith("\\|")) s = s.slice(0, -1);
  const cells = [];
  let cur = "";
  for (let i = 0; i < s.length; i++) {
    if (s[i] === "\\" && s[i + 1] === "|") { cur += "|"; i++; continue; }
    if (s[i] === "|") { cells.push(cur.trim()); cur = ""; continue; }
    cur += s[i];
  }
  cells.push(cur.trim());
  return cells;
}

const isSeparator = (line) => /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(line || "");
const isTableLine = (line) => Boolean(line) && line.trim().startsWith("|");
const stripComments = (s) => s.replace(/<!--[\s\S]*?-->/g, "");
const brToNewline = (s) => s.replace(/<br\s*\/?>/gi, "\n");
const stripTags = (s) => s.replace(/<[^>]*>/g, "");
const decodeEntities = (s) => s
  .replace(/&emsp;|&ensp;|&nbsp;/g, " ")
  .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, "\"").replace(/&#39;/g, "'").replace(/&#124;/g, "|")
  .replace(/&amp;/g, "&");
const escapeHtml = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const isPhonetic = (s) => /^\/[^/]+\/$/.test(s.trim());

/** 单元格 → 纯文本: 去注释、标签、实体与 ** / == 标记。 */
const plain = (s) => decodeEntities(stripTags(stripComments(s))).replace(/\*\*|==/g, "").replace(/\\_/g, "_").trim();

/** 单元格 → 多行文本 (保留 <br> 换行与 ==标记==, 去其余标签)。 */
const multiline = (s) => decodeEntities(stripTags(brToNewline(stripComments(s)))).replace(/\\_/g, "_");

// 释义行开头的词性标签, 单独成列显示
const POS_RE = /^((?:n|v|vb|vt|vi|adj|adv|prep|conj|pron|int|det|num|abbr|exclam|art|aux|modal|phr|prefix|suffix|comb)\.)\s*/;

/**
 * 找出单行释义中每个语义方向(括号外 `;` 分隔)的第一个释义(括号外 `,` 之前)的起止区间。
 * 单义项行同样高亮其第一个释义。
 */
function senseLeadRanges(text, skipPos = false) {
  let start = 0;
  if (skipPos) {
    const m = text.match(POS_RE);
    if (m) start = m[0].length;
  }
  const ranges = [];
  let depth = 0;
  let segStart = start, firstComma = -1;
  const flush = (end) => {
    const cut = firstComma >= 0 ? firstComma : end;
    let a = segStart, b = cut;
    while (a < b && /\s/.test(text[a])) a++;
    while (b > a && /\s/.test(text[b - 1])) b--;
    if (b > a) ranges.push([a, b]);
  };
  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (ch === "(" || ch === "（") { depth++; continue; }
    if ((ch === ")" || ch === "）") && depth > 0) { depth--; continue; }
    if (depth > 0) continue;
    if (ch === "," && firstComma < 0) firstComma = i;
    else if (ch === ";") {
      flush(i);
      segStart = i + 1;
      firstComma = -1;
    }
  }
  flush(text.length);
  return ranges;
}

// 本篇最佳释义标记: 源码写 **...** (旧写法 ==...== 兼容)。
const SENSE_MARK = /(\*\*|==)(.+?)\1/;

// 一行释义按括号外的 ; / ； 切成义项。
function splitSenses(body) {
  const out = [];
  let depth = 0, start = 0;
  for (let i = 0; i < body.length; i++) {
    const ch = body[i];
    if (ch === "(" || ch === "（") depth++;
    else if ((ch === ")" || ch === "）") && depth > 0) depth--;
    else if ((ch === ";" || ch === "；") && depth === 0) { out.push(body.slice(start, i)); start = i + 1; }
  }
  out.push(body.slice(start));
  return out.map((x) => x.trim()).filter(Boolean);
}

/**
 * 渲染层: 最佳释义所在词性行提到最前, 它所在的整个义项 (含括号补充) 排到词性之后第一位, 保持加粗;
 * 其余词性行按原序, 词性之间的空行逐行保留。源码不变, 没有标记时原样返回。
 * 与 highlight-decompose 的 frontContextSense 同一规则。
 */
function frontBestSense(text) {
  const lines = [];
  let blank = false;
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (!line) { blank = lines.length > 0; continue; }
    lines.push({ line, gap: blank });
    blank = false;
  }
  const hit = lines.findIndex((l) => SENSE_MARK.test(l.line));
  if (hit < 0) return text;
  const reorderLine = (line) => {
    if (!SENSE_MARK.test(line)) return line;
    const pos = line.match(POS_RE)?.[0] ?? "";
    const senses = splitSenses(line.slice(pos.length));
    const marked = [];
    const rest = [];
    for (const s of senses) {
      if (SENSE_MARK.test(s)) marked.push(s.replace(/==(.+?)==/g, "**$1**"));
      else rest.push(s);
    }
    return pos + [...marked, ...rest].join("; ");
  };
  const { line, gap } = lines[hit];
  const front = { line: reorderLine(line), gap: false };
  const rest = lines.filter((_, i) => i !== hit).map((l) => ({ ...l, line: reorderLine(l.line) }));
  if (hit > 0) rest[0] = { ...rest[0], gap };
  return [front, ...rest].map((l, i) => (i && l.gap ? "\n" : "") + l.line).join("\n");
}

/**
 * 释义 → HTML: 每行一条, 行首词性 (n. / adj. ...) 放在左侧一列, 释义在右侧左对齐,
 * 折行时对齐到释义起点; **最佳释义** 排到最前并加粗; 每个方向的第一个释义高亮着色; 空行 = 词性之间留一点空。
 */
function meaningHtml(text, { highlightLeads = true } = {}) {
  text = frontBestSense(text);
  const formatBody = (body) => {
    const tokens = [];
    let plain = "", offset = 0;
    for (const match of body.matchAll(/(\*\*|==)(.+?)\1/g)) {
      if (match.index > offset) {
        const part = body.slice(offset, match.index);
        tokens.push({ mark: false, text: part, start: plain.length, end: plain.length + part.length });
        plain += part;
      }
      const inner = match[2];
      tokens.push({ mark: true, text: inner, start: plain.length, end: plain.length + inner.length });
      plain += inner;
      offset = match.index + match[0].length;
    }
    if (offset < body.length) {
      const part = body.slice(offset);
      tokens.push({ mark: false, text: part, start: plain.length, end: plain.length + part.length });
      plain += part;
    }
    const ranges = highlightLeads ? senseLeadRanges(plain, false) : [];
    const renderText = (part, start, end) => {
      if (!ranges.length) return escapeHtml(part);
      let out = "", pos = 0;
      for (const [a, b] of ranges) {
        const s = Math.max(a, start), e = Math.min(b, end);
        if (e <= s) continue;
        const ls = s - start, le = e - start;
        if (ls > pos) out += escapeHtml(part.slice(pos, ls));
        out += `<span class="mc-sense-lead">${escapeHtml(part.slice(ls, le))}</span>`;
        pos = le;
      }
      if (pos < part.length) out += escapeHtml(part.slice(pos));
      return out;
    };
    return tokens.map((t) => {
      const inner = renderText(t.text, t.start, t.end);
      return t.mark ? `<strong class="mc-best">${inner}</strong>` : inner;
    }).join("");
  };
  const out = [];
  let gap = false;
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (!line) { gap = out.length > 0; continue; }
    const cls = gap ? "mc-sense is-gap" : "mc-sense";
    gap = false;
    const m = line.match(POS_RE);
    out.push(m
      ? `<div class="${cls}"><span class="mc-pos">${escapeHtml(m[1])}</span><span class="mc-def">${formatBody(line.slice(m[0].length))}</span></div>`
      : `<div class="${cls} is-plain"><span class="mc-def">${formatBody(line)}</span></div>`);
  }
  return out.join("");
}

/**
 * 英意 → HTML: 两栏网格, 左栏词性(只有该词性的第一条主义项才有, 其余留空), 右栏义项文字,
 * 这样同一词性下的多条主义项文字起点对齐; 「•」子义项在右栏缩进一档。输入是 parseMeaning() 之后的文本。
 * 若提供例句 (按行与英意一一对应), 每条义项正下方紧跟对应例句。
 */
const EN_POS = /^((?:n|v|vb|vt|vi|adj|adv|prep|conj|pron|int|det|num|abbr|exclam|prefix|suffix|phr)\.)\s+/;

function normPosTag(pos) {
  const p = (pos || "").toLowerCase().trim();
  return p === "vt." || p === "vi." || p === "vb." ? "v." : p;
}

function verbTagToZhPos(enBody) {
  const m = (enBody || "").match(/^\[([^\]]+)\]/);
  if (!m) return "v.";
  const t = m[1].replace(/\s+/g, "");
  if (t === "I,T" || t === "T,I") return "vb.";
  if (t === "I") return "vi.";
  if (t === "T" || t.startsWith("T+")) return "vt.";
  return "v.";
}

/**
 * 与 frontBestSense 同步重排「英意」与「例句」: 按中文释义里的 **...** / ==...== 位置,
 * 将命中的词性组提到最前, 并将组内命中的义项及其对应例句排到该词性第一位, 同时返回每行是否命中(用于加粗)。
 */
function frontBestEnglish(meaning, english, sentences = "") {
  if (!meaning || !english || !SENSE_MARK.test(meaning)) return { english, sentences, marked: [] };
  const zhGroups = meaning.split("\n").map((l) => l.trim()).filter(Boolean).map((line) => {
    const pos = line.match(POS_RE)?.[1] ?? "";
    const body = pos ? line.slice(pos.length).trim() : line;
    const flags = splitSenses(body).map((s) => SENSE_MARK.test(s));
    return { rawPos: pos.toLowerCase().trim(), pos: normPosTag(pos), flags, hasMark: flags.some(Boolean) };
  });
  const hitZh = zhGroups.findIndex((g) => g.hasMark);
  if (hitZh < 0) return { english, sentences, marked: [] };

  const enLines = english.split("\n").map((l) => l.trim()).filter(Boolean);
  const hasEx = Boolean(sentences && sentences.trim());
  const exLines = hasEx ? sentences.split("\n").map((l) => l.trim()) : [];
  const enGroups = [];
  enLines.forEach((line, idx) => {
    const m = line.match(EN_POS);
    const exRaw = hasEx ? (exLines[idx] || "").replace(EN_POS, "").trim() : "";
    const item = { enBody: m ? line.slice(m[0].length) : line, exBody: exRaw, marked: false };
    if (m || !enGroups.length) {
      enGroups.push({ pos: m ? m[1] : "", normPos: normPosTag(m ? m[1] : ""), items: [item] });
    } else {
      enGroups[enGroups.length - 1].items.push(item);
    }
  });
  if (!enGroups.length) return { english, sentences, marked: [] };

  const pairPosMatch = zhGroups.length === enGroups.length
    && zhGroups.every((zg, i) => !zg.pos || !enGroups[i].normPos || zg.pos === enGroups[i].normPos);
  let hitEn = pairPosMatch ? hitZh : enGroups.findIndex((g) => g.normPos && g.normPos === zhGroups[hitZh].pos);
  if (hitEn < 0 && hitZh < enGroups.length) hitEn = hitZh;

  const markGroupItems = (group, idx) => {
    if (group.normPos === "v.") {
      const zhVerbGroups = zhGroups.filter((z) => z.pos === "v.");
      const hasVerbTags = group.items.some((it) => /^\[(?:I|T|L)\b/.test(it.enBody));
      if (hasVerbTags && zhVerbGroups.length && zhVerbGroups.some((z) => z.rawPos !== "v.")) {
        const subMap = {};
        for (const zg of zhVerbGroups) {
          const key = zg.rawPos || "v.";
          subMap[key] = (subMap[key] || []).concat(zg.flags);
        }
        const subIdx = {};
        return group.items.map((it) => {
          const subPos = verbTagToZhPos(it.enBody);
          const k = subIdx[subPos] || 0;
          subIdx[subPos] = k + 1;
          return { ...it, marked: Boolean(subMap[subPos]?.[k]) };
        });
      }
      if (zhVerbGroups.length) {
        const merged = zhVerbGroups.flatMap((z) => z.flags);
        return group.items.map((it, k) => ({ ...it, marked: Boolean(merged[k]) }));
      }
    }
    const zg = pairPosMatch ? zhGroups[idx] : (idx === hitEn ? zhGroups[hitZh] : zhGroups.find((z) => z.pos && z.pos === group.normPos));
    return group.items.map((it, k) => ({ ...it, marked: Boolean(zg?.flags?.[k]) }));
  };

  const reorderedGroups = enGroups.map((g, idx) => {
    const tagged = markGroupItems(g, idx);
    const markedItems = tagged.filter((it) => it.marked);
    const restItems = tagged.filter((it) => !it.marked);
    return { ...g, items: markedItems.length ? [...markedItems, ...restItems] : tagged };
  });
  const ordered = hitEn >= 0
    ? [reorderedGroups[hitEn], ...reorderedGroups.filter((_, idx) => idx !== hitEn)]
    : reorderedGroups;

  const outEn = [];
  const outEx = [];
  const outMarked = [];
  for (const g of ordered) {
    g.items.forEach((item, idx) => {
      const prefix = idx === 0 && g.pos ? `${g.pos} ` : "";
      outEn.push(prefix + item.enBody);
      if (hasEx) outEx.push(prefix + (item.exBody || "-"));
      outMarked.push(Boolean(item.marked));
    });
  }
  return { english: outEn.join("\n"), sentences: hasEx ? outEx.join("\n") : "", marked: outMarked };
}

function englishHtml(text, sentences = "", meaning = "") {
  let marked = [];
  if (meaning) {
    const ordered = frontBestEnglish(meaning, text, sentences);
    text = ordered.english;
    sentences = ordered.sentences;
    marked = ordered.marked || [];
  }
  const exLines = sentences ? sentences.split("\n").map((l) => l.trim()) : [];
  const rows = [];
  const enLines = text.split("\n").map((l) => l.trim()).filter(Boolean);
  enLines.forEach((line, idx) => {
    const isMarked = Boolean(marked[idx]);
    if (/^•/.test(line)) {
      const inner = escapeHtml(line.replace(/^•\s*/, ""));
      const content = isMarked ? `<strong class="mc-best">${inner}</strong>` : inner;
      rows.push(`<span class="mc-en-pos"></span><div class="mc-en is-sub">${content}</div>`);
    } else {
      const m = line.match(EN_POS);
      const pos = m ? escapeHtml(m[1]) : "";
      const body = escapeHtml(m ? line.slice(m[0].length) : line);
      const content = isMarked ? `<strong class="mc-best">${body}</strong>` : body;
      rows.push(`<span class="mc-en-pos is-main">${pos}</span><div class="mc-en is-main">${content}</div>`);
    }
    const rawEx = (exLines[idx] || "").replace(EN_POS, "").trim();
    if (rawEx && rawEx !== "-" && rawEx !== "—") {
      const items = rawEx.split(/;\s+/).map((s) => s.trim()).filter(Boolean);
      if (items.length) {
        const exHtml = items.map((s) => `<div class="mc-en-ex-item">${escapeHtml(s)}</div>`).join("");
        rows.push(`<span class="mc-en-pos"></span><div class="mc-en-ex">${exHtml}</div>`);
      }
    }
  });
  return `<div class="mc-en-grid">${rows.join("")}</div>`;
}

/** 意群 → HTML: **靶心词** 加粗, 多条意群各占一行。 */
function phraseHtml(text) {
  return text.split("\n").map((l) => l.trim()).filter(Boolean)
    .map((l) => `<div class="mc-phrase-line">${escapeHtml(l).replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")}</div>`)
    .join("");
}

/** Base「例子」列只取词头, 保留词形与顺序, 词性及后面的释义留在原文中。 */
function exampleWords(text = "") {
  const words = [], seen = new Set();
  const pos = /\s+(?:n|v|vb|vt|vi|adj|adv|prep|conj|pron|int|det|num|abbr|exclam|art|aux|modal|phr)\.\s*/;
  for (const raw of multiline(text).split("\n")) {
    const line = plain(raw);
    if (!line) continue;
    const match = line.match(pos);
    if (!match && !/^[A-Za-z][A-Za-z0-9'’ .-]*$/.test(line)) continue;
    const word = (match ? line.slice(0, match.index) : line).trim();
    if (!word || seen.has(word.toLowerCase())) continue;
    seen.add(word.toLowerCase());
    words.push(word);
  }
  return words;
}

/**
 * 按「括号段结束」切分构词行: "rad, ras(根: 刮), -ity(性质)" → ["rad, ras(根: 刮)", "-ity(性质)"]。
 * 只在 ")" 之后断开, 词根变体 "muscl, muscul(...)" 里的逗号不会被切开。
 */
function splitParts(line) {
  const parts = [];
  let depth = 0;
  let cur = "";
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === "(") depth++;
    if (ch === ")") depth = Math.max(0, depth - 1);
    cur += ch;
    if (ch === ")" && depth === 0 && /^\s*(?:,|$)/.test(line.slice(i + 1))
        && !/^[a-z]+$/i.test(memoryPart(cur.trim()).meaning)) {
      parts.push(cur.replace(/^[,\s]+/, "").trim()); cur = "";
    }
  }
  const rest = cur.replace(/^[,\s]+/, "").trim();
  if (rest) parts.push(rest);
  return parts;
}

/**
 * 记忆 → HTML。构词行 (`out(词: 向外), cry(词: 喊叫)`) 拆成一枚枚成分: 片段加粗, 括号释义灰色;
 * 其余行 (核心意象 / 引申解释) 作正文。输入是 parseMeaning() 之后的文本。
 */
function memoryParts(line) {
  const parts = /^[A-Za-z(\-]/.test(line) && line.includes("(") ? splitParts(line) : null;
  const ok = (p) => /\(.*\)$/.test(p) || /^-?[a-z]{1,3}-?$/.test(p);
  return parts && parts.every(ok) && parts.some((p) => p.includes("(")) ? parts : null;
}

/** 最后一组外层括号才是释义, 保留 my(o) 等词根自带的可选字母。 */
function memoryPart(part) {
  let depth = 0;
  if (part.endsWith(")")) {
    for (let i = part.length - 1; i >= 0; i--) {
      if (part[i] === ")") depth++;
      if (part[i] === "(" && --depth === 0) {
        return { word: part.slice(0, i).trim(), meaning: part.slice(i + 1, -1) };
      }
    }
  }
  return { word: part, meaning: "" };
}

/** 记忆列分为构词说明与核心意象, 不把无构词的首行误当拆解。 */
function splitMemory(text = "") {
  const decomposition = [], memory = [];
  for (const line of text.split("\n").map((l) => l.trim()).filter(Boolean)) {
    const bare = line.replace(/\*\*/g, "");
    const formation = memoryParts(bare)
      || /^由\s*.+(?:混合构成|截短形成)$/.test(line)
      || /^[A-Za-z].*的首字母缩写$/.test(line);
    (formation ? decomposition : memory).push(formation ? bare : line);
  }
  return { decomposition: decomposition.join("\n"), memory: memory.join("\n") };
}

function memoryHtml(text) {
  return text.split("\n").map((l) => l.trim()).filter(Boolean)
    .map((line) => `<div class="mc-mem-line">${escapeHtml(line)}</div>`).join("");
}

/** 与 tts-audio-engine 的 to_slug() 及 Memory App 的 MTDeckAudioIndex.slug 逐条一致。 */
function toSlug(str) {
  if (!str) return "";
  return str.normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .toLowerCase().trim()
    .replace(/[*=_~`#]/g, "")
    .replace(/['’`]/g, "_")
    .replace(/\s+/g, "_")
    .replace(/[^\w\-]/g, "_")
    .replace(/_+/g, "_")
    .replace(/^_|_$/g, "");
}

/** someone's 类短语的录音按 someone_s 命名, 两种都试。 */
function slugVariants(text) {
  const s = toSlug(text);
  if (!s) return [];
  const out = [s];
  if (s.includes("_s_") || s.endsWith("_s")) out.push(s.replace(/_s_/g, "_someone_s_").replace(/_s$/g, "_someone_s"));
  return out;
}

/** 听写判分用: 忽略大小写, 忽略空格与连字符的差别 (well known = well-known), 弯引号当直引号。 */
const spellKey = (s) => (s || "")
  .replace(/[\u2018\u2019]/g, "'").replace(/[\u201C\u201D]/g, '"')
  .replace(/[\s\-\u2010-\u2014]+/g, "").toLowerCase();

const baseName = (path) => (path || "").split("/").pop().replace(/\.md$/i, "");
const folderOf = (path) => (path || "").split("/").slice(0, -1).join(" / ");

module.exports = {
  splitRow, isSeparator, isTableLine, stripComments, brToNewline, stripTags, decodeEntities,
  escapeHtml, isPhonetic, plain, multiline, frontBestSense, frontBestEnglish, meaningHtml, englishHtml, phraseHtml, exampleWords, memoryHtml, splitMemory, splitParts, memoryPart, toSlug, slugVariants, baseName, folderOf, spellKey,
};
