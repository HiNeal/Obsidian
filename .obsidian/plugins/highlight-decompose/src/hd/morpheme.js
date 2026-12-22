// 与 memory-cards 一致的词根词缀切分与深浅交替逻辑:
// 只依据「记忆」区已有的构词拆解完整拼回单词, 不从拼写猜测词根。

const LINK_ONLY_RE = /连接(?:元音|字母|成分)|双写/;
const LINK_MEANING_RE = /连接(?:元音|字母|成分)|双写|所有格|复数/;
const isConnector = ({ word, meaning }) => !word || /词:/.test(meaning || "") || LINK_MEANING_RE.test(meaning || "") || /→/.test(word);
const isDashed = ({ word }) => word.startsWith("-") || word.endsWith("-");

function rootForms(word) {
  const expand = (form) => {
    const m = form.match(/\(\p{Script=Latin}+\)/u);
    if (!m) return /^\p{Script=Latin}+$/u.test(form) ? [form.toLowerCase()] : [];
    return ["", m[0].slice(1, -1)].flatMap((value) =>
      expand(form.slice(0, m.index) + value + form.slice(m.index + m[0].length))
    );
  };
  return [...new Set(String(word || "").split(/[,/]/).flatMap((form) => expand(form.trim().replace(/^-+|-+$/g, ""))))];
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
      parts.push(cur.replace(/^[,\s]+/, "").trim());
      cur = "";
    }
  }
  const rest = cur.replace(/^[,\s]+/, "").trim();
  if (rest) parts.push(rest);
  return parts;
}

function memoryParts(line) {
  const parts = /^[A-Za-z(\-]/.test(line) && line.includes("(") ? splitParts(line) : null;
  const ok = (p) => /\(.*\)$/.test(p) || /^-?[a-z]{1,3}-?$/.test(p);
  return parts && parts.every(ok) && parts.some((p) => p.includes("(")) ? parts : null;
}

function splitMemory(text = "") {
  const decomposition = [];
  const lines = String(text || "").replace(/<br\s*\/?>/gi, "\n").split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  for (const line of lines) {
    const bare = line.replace(/\*\*|==/g, "").trim();
    if (memoryParts(bare)) decomposition.push(bare);
  }
  return decomposition;
}

function pickRoots(parts) {
  if (parts.length === 1 && !isDashed(parts[0])) return [null];
  return parts.map((part) => (isConnector(part) || isDashed(part) || /-/.test(part.word) || !rootForms(part.word).length
    ? null
    : { word: part.word, meaning: part.meaning || "", kind: "root" }));
}

function partCandidates(forms, isLast) {
  const out = [];
  const seen = new Set();
  const add = (form, cost) => {
    if (!form || seen.has(form)) return;
    seen.add(form);
    out.push({ form, cost });
  };
  for (const form of forms) add(form, 0);
  if (!isLast) {
    for (const form of forms) {
      if (form.length >= 2 && form.endsWith("e")) add(form.slice(0, -1), 1);
      if (form.length >= 3 && form.endsWith("le")) add(form.slice(0, -2), 1);
      if (form.length >= 2 && form.endsWith("y")) {
        add(form.slice(0, -1) + "i", 1);
        add(form.slice(0, -1), 1);
      }
      if (form.length >= 2 && /[bcdfglmnprstz]$/.test(form)) add(form + form.slice(-1), 1);
    }
  }
  return out;
}

function alignParts(word, parts) {
  const lower = String(word || "").toLowerCase();
  const rawOptions = parts.map((part) => rootForms(part.word.split("→").pop().replace(/^-+|-+$/g, "")));
  const options = rawOptions.map((forms, i) => partCandidates(forms, i === parts.length - 1));
  let best = null;
  let bestCost = Infinity;

  const walk = (i, offset, spans, cost) => {
    if (cost >= bestCost) return;
    while (offset < lower.length && /[\s\-’']/.test(lower[offset])) offset++;
    if (i === parts.length) {
      if (offset === lower.length) {
        best = spans;
        bestCost = cost;
      } else if (offset === lower.length - 1 && lower[offset] === "e" && cost + 1 < bestCost) {
        best = spans;
        bestCost = cost + 1;
      }
      return;
    }
    const nextForms = i < parts.length - 1 ? options[i + 1] : null;
    for (const { form, cost: stepCost } of options[i]) {
      if (lower.startsWith(form, offset)) {
        walk(i + 1, offset + form.length, [...spans, { start: offset, end: offset + form.length }], cost + stepCost);
      }
      if (nextForms && form.length >= 2 && lower.startsWith(form.slice(0, -1), offset)) {
        const shared = form.slice(-1);
        if (nextForms.some((nf) => nf.form.startsWith(shared))) {
          walk(i + 1, offset + form.length - 1, [...spans, { start: offset, end: offset + form.length - 1 }], cost + stepCost + 2);
        }
      }
    }
  };
  walk(0, 0, [], 0);
  return best;
}

function resolveMorphemeRanges(word, decompText) {
  if (!word || !decompText) return [];
  const lines = splitMemory(decompText);
  for (const line of lines) {
    const parts = splitParts(line).map(memoryPart);
    if (parts.length <= 1) continue;
    const matched = pickRoots(parts);
    const spans = alignParts(word, parts);
    if (!spans) continue;
    const ranges = [];
    for (let i = 0; i < spans.length; i++) {
      const span = spans[i];
      const root = matched[i];
      let end = span.end;
      let next = i + 1;
      if (root) {
        const forms = rootForms(root.word);
        for (let j = i + 1; j < parts.length && LINK_MEANING_RE.test(parts[j].meaning || ""); j++) {
          const combined = word.slice(span.start, spans[j].end).toLowerCase();
          if (!forms.some((form) => form.startsWith(combined))) break;
          if (forms.includes(combined)) { end = spans[j].end; next = j + 1; }
        }
      }
      const part = parts[i];
      const kind = LINK_ONLY_RE.test(part.meaning || "") ? "link"
        : part.word.startsWith("-") ? "suffix"
        : part.word.endsWith("-") ? "prefix"
        : LINK_MEANING_RE.test(part.meaning || "") ? "link"
        : "root";
      ranges.push({ start: span.start, end, kind });
      i = next - 1;
    }
    return ranges;
  }
  return [];
}

function selectRanges(rootRanges, wordLength) {
  let end = 0;
  return (rootRanges || []).filter((range) => {
    const ok = range.start >= end && range.end <= wordLength && range.end > range.start;
    if (ok) end = range.end;
    return ok;
  });
}

/**
 * 把单词按构词成分切分成深浅交替的片段。
 * 连续紧邻的成分归为一组: 以第一个词根(kind === "root")为深色基准向左右交替 (无词根时以首段为基准)。
 */
function morphemeSegments(word, decompText) {
  const text = String(word || "");
  if (!text) return [];
  const ranges = selectRanges(resolveMorphemeRanges(text, decompText), text.length);
  if (!ranges.length) return [{ text, isPart: false, isAlt: false }];
  const segments = [];
  let offset = 0;
  for (let i = 0; i < ranges.length;) {
    if (ranges[i].start > offset) {
      segments.push({ text: text.slice(offset, ranges[i].start), isPart: false, isAlt: false });
    }
    let j = i + 1;
    while (j < ranges.length && ranges[j].start === ranges[j - 1].end) j++;
    let anchor = i;
    for (let k = i; k < j; k++) {
      if (ranges[k].kind === "root") { anchor = k; break; }
    }
    for (let k = i; k < j; k++) {
      segments.push({
        text: text.slice(ranges[k].start, ranges[k].end),
        isPart: true,
        isAlt: Math.abs(k - anchor) % 2 === 1,
        kind: ranges[k].kind,
      });
    }
    offset = ranges[j - 1].end;
    i = j;
  }
  if (offset < text.length) {
    segments.push({ text: text.slice(offset), isPart: false, isAlt: false });
  }
  return segments;
}

function appendMorphemeHeadword(parent, word, decompText) {
  const segments = morphemeSegments(word, decompText);
  if (segments.length === 1 && !segments[0].isPart) {
    parent.appendText(segments[0].text);
    return;
  }
  for (const seg of segments) {
    if (seg.isPart) {
      parent.createSpan({ cls: seg.isAlt ? "hd-word-part is-alt" : "hd-word-part", text: seg.text });
    } else {
      parent.appendText(seg.text);
    }
  }
}

module.exports = { resolveMorphemeRanges, morphemeSegments, appendMorphemeHeadword };
