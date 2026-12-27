const { parseDeck } = require("./parse");

const SYNC_ARTICLE_RE = /(?:^|\/)(?:05\. listening|06\. reading|07\. writing|09\. speaking|11\. passages|12\. books)\/.*\.md$/i;
const WORD_HEADER_RE = /单词|答案词|考点词/;
const PHRASE_HEADER_RE = /短语|词块|^表达$|待整理|对象|动作|修饰|关系|句型/;

function cleanSurface(text) {
  return String(text || "")
    .replace(/==/g, "")
    .replace(/\*\*/g, "")
    .replace(/<\/?u>/gi, "")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function normalize(text) {
  return cleanSurface(text).toLowerCase();
}

function normalizeContext(text) {
  return normalize(text).replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

function stripPhrasePlaceholders(headword) {
  return normalize(headword)
    .replace(/\b(?:aaa|bbb|ccc|sb|sth|oneself)\b/gi, " ")
    .replace(/\bto do\b/gi, " ")
    .replace(/\.{2,}|…/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function candidates(text) {
  const t = normalize(text);
  const out = [t];
  const add = (s) => s && s.length > 1 && !out.includes(s) && out.push(s);
  const contractions = /^(?:it|that|there|here|what|who|where|when|how|let|he|she)['’]s$/;
  if (/['’]s$/.test(t) && !contractions.test(t)) {
    for (const form of candidates(t.slice(0, -2))) add(form);
  } else if (/s['’]$/.test(t)) {
    for (const form of candidates(t.slice(0, -1))) add(form);
  }
  const irregular = {
    bore: "bear", borne: "bear", clung: "cling", dwelt: "dwell", dug: "dig", laid: "lay",
    bred: "breed", fed: "feed", foresaw: "foresee", foreseen: "foresee", grew: "grow", grown: "grow",
    shook: "shake", shaken: "shake", sought: "seek", caught: "catch", taught: "teach", thought: "think",
    brought: "bring", found: "find", ground: "grind", froze: "freeze", frozen: "freeze", arose: "arise",
    arisen: "arise", withdrew: "withdraw", withdrawn: "withdraw", swelled: "swell", swollen: "swell",
    sank: "sink", sunk: "sink", shrank: "shrink", shrunk: "shrink", shrunken: "shrink", swung: "swing",
    threw: "throw", thrown: "throw", lay: "lie", lain: "lie", wrote: "write", written: "write",
    took: "take", taken: "take", went: "go", gone: "go", made: "make", ran: "run", rose: "rise", risen: "rise",
    mice: "mouse", children: "child", men: "man", women: "woman", teeth: "tooth", feet: "foot",
    geese: "goose", oxen: "ox", phenomena: "phenomenon", criteria: "criterion", stimuli: "stimulus",
    hypotheses: "hypothesis", knives: "knife", wives: "wife", calves: "calf",
    overtook: "overtake", overtaken: "overtake", spun: "spin", stuck: "stick", misled: "mislead",
    woven: "weave", wove: "weave", felt: "feel", sawn: "saw", done: "do", did: "do", blown: "blow", blew: "blow",
    bacteria: "bacterium", rebuilt: "rebuild", drawn: "draw", drew: "draw", spoilt: "spoil", rethought: "rethink",
    fishermen: "fisherman",
  };
  add(irregular[t]);
  if (t.endsWith("ies") || t.endsWith("ied")) add(t.slice(0, -3) + "y");
  if (t.endsWith("es")) add(t.slice(0, -2));
  if (t.endsWith("s")) add(t.slice(0, -1));
  if (t.endsWith("ed")) { add(t.slice(0, -2)); add(t.slice(0, -1)); }
  if (t.endsWith("ing")) {
    if (/[sczv]ing$/.test(t)) add(t.slice(0, -3) + "e");
    add(t.slice(0, -3));
    add(t.slice(0, -3) + "e");
  }
  for (const s of out.slice(1)) if (/([b-df-hj-np-tv-z])\1$/.test(s)) add(s.slice(0, -1));
  return out;
}

function maskProseSource(content) {
  const blank = (s) => s.replace(/[^\n]/g, " ");
  let fence = null;
  return content.split("\n").map((line) => {
    const marker = line.match(/^ {0,3}(`{3,}|~{3,})(.*)$/);
    if (fence) {
      if (marker && marker[1][0] === fence.char && marker[1].length >= fence.length && !marker[2].trim()) fence = null;
      return blank(line);
    }
    if (marker) { fence = { char: marker[1][0], length: marker[1].length }; return blank(line); }
    return line;
  }).join("\n")
    .replace(/<!--[\s\S]*?(?:-->|$)/g, blank)
    .replace(/(`+)[\s\S]*?\1(?!`)/g, blank)
    .replace(/\\[\\`*{}\[\]()#+.!_>~=|-]/g, blank)
    .replace(/^[ \t]*\|[^\n]*$/gm, blank);
}

function paragraphAround(source, pos) {
  const prev = source.lastIndexOf("\n", Math.max(0, pos - 1));
  const next = source.indexOf("\n", pos);
  return source.slice(prev + 1, next < 0 ? source.length : next);
}

function cardMeta(card) {
  const headword = normalize(card.word);
  const headParts = headword.split(/\s*\/\s*/).map((s) => s.trim()).filter(Boolean);
  const chunk = String(card.phrase || "");
  const chunkBoldPieces = [...chunk.matchAll(/\*\*(.+?)\*\*/g)].map((m) => normalize(m[1])).filter(Boolean);
  let chunkBoldSpan = "";
  const boldMatches = [...chunk.matchAll(/\*\*(.+?)\*\*/g)];
  if (boldMatches.length >= 2) {
    const first = boldMatches[0];
    const last = boldMatches[boldMatches.length - 1];
    chunkBoldSpan = normalize(chunk.slice(first.index, last.index + last[0].length));
  }
  return {
    headword,
    headParts,
    chunkPlain: normalizeContext(chunk),
    chunkBoldPieces,
    chunkBoldSpan,
  };
}

function matchWordCard(meta, wordText) {
  const target = normalize(wordText);
  if (!target || !meta.headword) return false;
  if (meta.headword === target || meta.headParts.includes(target) || meta.chunkBoldPieces.includes(target)) return true;
  const targetCands = candidates(target);
  for (const part of meta.headParts) {
    if (targetCands.includes(part) || candidates(part).includes(target)) return true;
  }
  return false;
}

function phraseWordsMatch(a, b) {
  if (!a || !b) return false;
  if (a === b) return true;
  const wa = a.split(" ");
  const wb = b.split(" ");
  if (wa.length !== wb.length || !wa.length) return false;
  for (let i = 0; i < wa.length; i++) {
    if (wa[i] === wb[i]) continue;
    if (!candidates(wa[i]).includes(wb[i]) && !candidates(wb[i]).includes(wa[i])) return false;
  }
  return true;
}

function matchPhraseCard(meta, phraseText, contextParagraph = "") {
  const target = normalize(phraseText);
  if (!target || !meta.headword) return false;
  if (meta.headword === target || meta.headParts.includes(target)) return true;
  const stripped = stripPhrasePlaceholders(meta.headword);
  if (stripped && stripped === target) return true;
  if (meta.chunkBoldPieces.length === 1) {
    const piece = meta.chunkBoldPieces[0];
    if (piece === target) return true;
    if (contextParagraph && meta.chunkPlain) {
      const paraNorm = normalizeContext(contextParagraph);
      const sameContext = paraNorm.includes(meta.chunkPlain) || (paraNorm.length >= 16 && meta.chunkPlain.includes(paraNorm));
      if (sameContext && (piece.includes(target) || target.includes(piece))) return true;
    }
  } else if (meta.chunkBoldPieces.length > 1) {
    if (meta.chunkBoldSpan && meta.chunkBoldSpan === target) return true;
    if (meta.chunkBoldPieces.includes(target)) {
      if (!contextParagraph || !meta.chunkPlain) return true;
      const paraNorm = normalizeContext(contextParagraph);
      if (paraNorm.includes(meta.chunkPlain)) return true;
      if (meta.chunkBoldPieces.every((p) => paraNorm.includes(p))) return true;
    }
  }
  return Boolean(stripped && phraseWordsMatch(target, stripped));
}

function cardKind(card) {
  const header = String(card.tableHeader || "");
  if (WORD_HEADER_RE.test(header)) return "word";
  if (PHRASE_HEADER_RE.test(header) || /^(?:语块|短语)$/.test(String(card.h1 || ""))) return "phrase";
  return "";
}

function stripProseHighlightsForCard(markdown, target, path = "") {
  if (!SYNC_ARTICLE_RE.test(String(path || ""))) return { markdown, count: 0 };
  const kind = cardKind(target);
  if (!kind) return { markdown, count: 0 };
  const meta = cardMeta(target);
  if (!meta.headword) return { markdown, count: 0 };

  const masked = maskProseSource(markdown);
  const headings = [...masked.matchAll(/^#\s+(.+?)\s*#*\s*$/gm)];
  const isInQuestion = (pos) => {
    let q = false;
    for (const hm of headings) {
      if (hm.index >= pos) break;
      q = hm[1].trim() === "题目";
    }
    return q;
  };

  const edits = [];
  if (kind === "word") {
    for (const m of masked.matchAll(/==([^=\n]+)==/g)) {
      const end = m.index + m[0].length;
      if (isInQuestion(m.index)) continue;
      if (/^[ \t]*<!--\s*(?:para|slot)[:：]/i.test(markdown.slice(end))) continue;
      const rawInner = markdown.slice(m.index + 2, end - 2);
      if (matchWordCard(meta, rawInner)) {
        edits.push({ from: m.index, to: end, insert: rawInner });
      }
    }
  } else if (kind === "phrase") {
    for (const m of masked.matchAll(/<u>([^\n]*?)<\/u>/g)) {
      const end = m.index + m[0].length;
      if (isInQuestion(m.index)) continue;
      const rawInner = markdown.slice(m.index + 3, end - 4);
      const para = paragraphAround(markdown, m.index);
      if (matchPhraseCard(meta, rawInner, para)) {
        edits.push({ from: m.index, to: end, insert: rawInner });
      }
    }
  }

  if (!edits.length) return { markdown, count: 0 };
  let out = markdown;
  for (const edit of edits.sort((a, b) => b.from - a.from)) {
    out = out.slice(0, edit.from) + edit.insert + out.slice(edit.to);
  }
  return { markdown: out, count: edits.length };
}

// 重读当前表, 按同名词的出现次序定位。行号会随外部插入漂移, 不能直接拿旧行号删除。
function removeCardRow(markdown, target, expectedCards, opts = {}) {
  if (target?.grid) return null;
  const sameWord = (card) => card.tableKey === target.tableKey && card.word === target.word;
  const before = expectedCards.filter(sameWord);
  const freshAll = parseDeck(markdown, opts);
  const fresh = freshAll.filter(sameWord);
  const occurrence = before.indexOf(target);
  const fields = ["meaning", "phonetic", "paired", "memory", "english", "phrase", "examples", "sentences", "note", "source"];
  // 同名行数量或内容变了就停止, 交给界面重读, 不猜要删哪一条。评分与高亮可由待写队列更新。
  if (occurrence < 0 || before.length !== fresh.length ||
      !before.every((card, i) => fields.every((key) => card[key] === fresh[i][key]))) return null;
  const removedCard = fresh[occurrence];
  const lines = markdown.split("\n");
  const isTodoTable = removedCard.tableHeader === "待整理";
  const sameTableRows = freshAll.filter((card) => card.tableKey === removedCard.tableKey);
  if (isTodoTable && sameTableRows.length === 1 && removedCard.tableStart >= 0) {
    // 「待整理」表删掉最后一条时一并移除空表及前导空行。
    let start = removedCard.tableStart;
    if (start > 0 && lines[start - 1].trim() === "") start -= 1;
    lines.splice(start, removedCard.line - start + 1);
  } else {
    lines.splice(removedCard.line, 1);
  }
  const afterRowDelete = lines.join("\n");
  // 若表里还存在同名同表卡片, 暂不取消正文高亮。
  if (fresh.length > 1) {
    if (opts.meta) opts.meta.removedHighlights = 0;
    return afterRowDelete;
  }
  const stripped = stripProseHighlightsForCard(afterRowDelete, removedCard, opts.path || "");
  if (opts.meta) opts.meta.removedHighlights = stripped.count;
  return stripped.markdown;
}

module.exports = { removeCardRow, stripProseHighlightsForCard };
