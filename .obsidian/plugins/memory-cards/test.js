// node test.js —— 测纯逻辑 (解析、排牌、slug), 并用真实笔记做冒烟测试。无第三方依赖。
const assert = require("assert");
const fs = require("fs");
const path = require("path");
const { parseDeck, hasDeckCards, scanTables } = require("./src/parse");
const { arrangeDeck, StudySession, scoreMinOf } = require("./src/session");
const { toSlug, slugVariants, meaningHtml, frontBestSense, multiline, englishHtml, phraseHtml, memoryHtml, splitParts, spellKey } = require("./src/text");
const { rewriteRow, cellSpans, clampScore } = require("./src/score");
const { removeCardRow } = require("./src/delete");
const { createRootIndex, resolveRootHints } = require("./src/roots");
const { exampleWords } = require("./src/text");

let passed = 0;
const test = (name, fn) => {
  try { fn(); passed++; } catch (e) { console.error(`✗ ${name}\n  ${e.message}`); process.exitCode = 1; }
};

const WORD_TABLE = `# 未整理单词

| 单词 | 释义 | 记忆 | 英意 | 意群 |
| :--- | --- | :--- | :--- | :--- |
| ==outcry==<br>/ˈaʊtkraɪ/ | n. 呼喊(==强烈抗议==) | 记忆 | n. an exclamation | elicit huge **outcries** |
| juggernaut<br>/ˈdʒʌgənɔːt/ | n. 不可抗拒的力量<br><br>v. 碾压 | 记忆 | n. a huge force | a policy **juggernaut** |
| **legacy** | n. 遗产 | | | |
`;

test("删除卡片: 整行移除, 其余内容逐字保留", () => {
  const cards = parseDeck(WORD_TABLE);
  const expected = WORD_TABLE.split("\n").filter((_, i) => i !== cards[0].line).join("\n");
  assert.strictEqual(removeCardRow(WORD_TABLE, cards[0], cards), expected);
});

test("划线范围: 每个成分 (含前缀、后缀、连接成分) 都画, 不比对 Base", () => {
  const range = (memory, word) => resolveRootHints(memory, word).rootRanges.map(r => [r.start, r.end]);
  assert.deepStrictEqual(range("speci(种类), -al(…的), -ise(…化, 使成)", "specialise"), [[0, 5], [5, 7], [7, 10]]);
  assert.deepStrictEqual(range("vent(风), -il(连接成分), -at(做, 使), -ion(行为, 结果)", "ventilation"), [[0, 4], [4, 6], [6, 8], [8, 11]]);
  assert.deepStrictEqual(range("ap-(到), plic, ply(折, 折叠), -ation(行为)", "application"), [[0, 2], [2, 6], [6, 11]]);
  assert.deepStrictEqual(range("rain(雨), coat(外衣)", "raincoat"), [[0, 4], [4, 8]]);
  assert.deepStrictEqual(range("calcul(词: 计算), -ate(做)", "calculate"), [[0, 6], [6, 9]]);
  assert.deepStrictEqual(range("core(基础词)", "core"), []);
  assert.deepStrictEqual(resolveRootHints("只描述词义", "calculus").roots, []);
});

test("划线范围: 兼容去尾 e、连字符/空格、共用字母与末尾哑音 e", () => {
  const rootRanges = (memory, word) => resolveRootHints(memory, word).rootRanges
    .filter(r => r.kind === "root")
    .map(r => word.slice(r.start, r.end));
  assert.deepStrictEqual(rootRanges("**cap(t)(抓夺; 容纳)**, -ive(…的), -ate(做, 使)", "captivate"), ["capt"]);
  assert.deepStrictEqual(rootRanges("ac-(到), com-(共同), **mod(方式)**, -ate(使), -ing(…的)", "accommodating"), ["mod"]);
  assert.deepStrictEqual(rootRanges("ab-(脱离), **sent(存在)**, **mind(心思)**, -ed(…的)", "absent-minded"), ["sent", "mind"]);
  assert.deepStrictEqual(rootRanges("dis-(分开), **spers(散)**, -ant(物)", "dispersant"), ["spers"]);
  assert.deepStrictEqual(rootRanges("**aer(o)(空气)**, **bi(o)(生命)**, -ic(…的)", "aerobic"), ["aero", "b"]);
  assert.deepStrictEqual(rootRanges("dif-(分开), **fus(流)**", "diffuse"), ["fus"]);
  assert.deepStrictEqual(rootRanges("**air(空气)**, **condition(状态)**, -ing(名词后缀)", "air conditioning"), ["air", "condition"]);
  assert.deepStrictEqual(rootRanges("dis-(分开, 分离), **sert(插入, 连接)**, -ation(行为, 结果)", "dissertation"), ["sert"]);
});
test("删除卡片: 同名词只删除当前表的当前一行", () => {
  const table = "| 单词 | 释义 | 评分 |\n| --- | --- | --- |\n| same | 甲 | 0 |\n| same | 甲 | 0 |\n";
  const text = "# 一\n" + table + "\n# 二\n" + table;
  const cards = parseDeck(text);
  const result = removeCardRow(text, cards[1], cards);
  const expected = text.split("\n");
  expected.splice(cards[1].line, 1);
  assert.strictEqual(result, expected.join("\n"));
  assert.strictEqual(parseDeck(result).filter(c => c.tableKey === cards[2].tableKey).length, 2);
});

test("删除卡片: 外部插行与待写评分不影响定位", () => {
  const cards = parseDeck(WORD_TABLE);
  const lines = WORD_TABLE.split("\n");
  lines[cards[0].line] = lines[cards[0].line].replace("==outcry==", "outcry");
  const fresh = "前言\n" + lines.join("\n");
  assert.deepStrictEqual(parseDeck(removeCardRow(fresh, cards[0], cards)).map(c => c.word), ["juggernaut", "legacy"]);
});

test("删除卡片: 同名行被增删或内容变化时拒绝误删", () => {
  const cards = parseDeck(WORD_TABLE);
  assert.strictEqual(removeCardRow(WORD_TABLE.replace("n. 呼喊", "n. 修改"), cards[0], cards), null);
  assert.strictEqual(removeCardRow(WORD_TABLE.replace("| juggernaut", "| outcry"), cards[0], cards), null);
  const removed = removeCardRow(WORD_TABLE, cards[0], cards);
  assert.strictEqual(removeCardRow(removed, cards[0], cards), null);
});

test("删除卡片: 无评分表最后一行与 CRLF 保持正确", () => {
  const text = "# 短语\r\n| 短语 | 释义 |\r\n| --- | --- |\r\n| in fact | 事实上 |";
  const cards = parseDeck(text);
  const result = removeCardRow(text, cards[0], cards);
  assert.strictEqual(result, text.slice(0, text.lastIndexOf("\n")));
  assert.deepStrictEqual(parseDeck(result), []);
});

test("单词表: 独立音标列", () => {
  const text = "# 单词\n\n| 单词 | 音标 | 释义 | 记忆 | 英意 | 意群 | 同义词 | 评分 |\n| :--- | :--- | :--- | :--- | :--- | :--- | :--- | --- |\n| ==outcry== | /ˈaʊtkraɪ/ | n. 呼喊 | 记忆 | n. a loud cry | public **outcry** | | 2 |\n| force | | n. 力 | | n. strength | **force** | | 0 |";
  const cards = parseDeck(text);
  assert.strictEqual(cards.length, 2);
  assert.deepStrictEqual([cards[0].word, cards[0].score, cards[0].phonetic, cards[0].meaning], ["outcry", 2, "/ˈaʊtkraɪ/", "n. 呼喊"]);
  assert.strictEqual(cards[0].memory, "记忆");
  assert.strictEqual(cards[1].phonetic, "");
  assert.strictEqual(cards[0].scoreCol, 7);
});

test("单词表: 词头、音标、进阶、释义", () => {
  const cards = parseDeck(WORD_TABLE);
  assert.strictEqual(cards.length, 3);
  assert.deepStrictEqual(
    [cards[0].word, cards[0].focus, cards[0].phonetic],
    ["outcry", 1, "/ˈaʊtkraɪ/"],
  );
  assert.strictEqual(cards[0].meaning, "n. 呼喊(==强烈抗议==)");
  assert.strictEqual(cards[1].focus, 0);
  assert.strictEqual(cards[1].meaning, "n. 不可抗拒的力量\n\nv. 碾压");
  assert.strictEqual(cards[2].focus, 1, "旧整格加粗按进阶");
  assert.strictEqual(cards[0].h1, "未整理单词");
  assert.strictEqual(cards[0].line, 4);
});

test("悬浮: 英意与意群", () => {
  const cards = parseDeck(WORD_TABLE);
  assert.strictEqual(cards[0].english, "n. an exclamation");
  assert.strictEqual(cards[0].phrase, "elicit huge **outcries**");
  assert.strictEqual(cards[2].english, "");
  const en = parseDeck("| 单词 | 释义 | 英意 |\n| --- | --- | --- |\n| a | x | n. one<br>&emsp;• sub <b> |\n")[0].english;
  assert.strictEqual(en, "n. one\n• sub");
  assert.ok(englishHtml(en).includes('class="mc-en is-sub">sub'));
  assert.strictEqual(phraseHtml("elicit huge **outcries**"), '<div class="mc-phrase-line">elicit huge <strong>outcries</strong></div>');
  const g = parseDeck("| 语法词条 | 意群 | 释义 |\n| --- | --- | --- |\n| at | **at** home | 在 |\n")[0];
  assert.strictEqual(g.phrase, "**at** home");
});

test("悬浮: 记忆列与构词切分", () => {
  const cards = parseDeck(WORD_TABLE);
  assert.strictEqual(cards[0].memory, "记忆");
  assert.deepStrictEqual(splitParts("muscl, muscul(根: 肌肉), -ar(…的)"), ["muscl, muscul(根: 肌肉)", "-ar(…的)"]);
  const html = memoryHtml("out(词: 向外), cry(词: 喊叫)\n\n向外猛然喊出一声");
  assert.ok(html.includes('<b>out</b><span>词: 向外</span>'));
  assert.ok(html.includes('<div class="mc-mem-line">向外猛然喊出一声</div>'));
  assert.ok(memoryHtml("以某一点为中心(比喻)").includes("mc-mem-line"), "中文开头的行不当构词");
});

test("构词分段: 以首个词根为深色基准向左右交替, 无词根时首段深色", () => {
  const { selectUnderlineRanges } = require("./src/view/cardFace");
  const format = (memory, word) => {
    const ranges = selectUnderlineRanges(resolveRootHints(memory, word).rootRanges, word.length);
    const out = [];
    let offset = 0;
    for (let i = 0; i < ranges.length; ) {
      const gap = word.slice(offset, ranges[i].start);
      if (gap) out.push(gap);
      let j = i + 1;
      while (j < ranges.length && ranges[j].start === ranges[j - 1].end) j++;
      let anchor = i;
      for (let k = i; k < j; k++) {
        if (ranges[k].kind === "root") { anchor = k; break; }
      }
      for (let k = i; k < j; k++) {
        out.push(`${word.slice(ranges[k].start, ranges[k].end)}:${Math.abs(k - anchor) % 2 === 1 ? "浅" : "深"}`);
      }
      offset = ranges[j - 1].end;
      i = j;
    }
    if (offset < word.length) out.push(word.slice(offset));
    return out.join("|");
  };
  assert.strictEqual(format("quadru-(四), -ple(…倍的)", "quadruple"), "quadru:深|ple:浅");
  assert.strictEqual(format("tri-(三, 三次), -ple(…倍的)", "triple"), "tri:深|ple:浅");
  assert.strictEqual(format("ex-(出, 向外), **tens(伸)**, -ible(可…的)", "extensible"), "ex:浅|tens:深|ible:浅");
  assert.strictEqual(format("dis-(分开), **spers(散)**, -ant(物)", "dispersant"), "di:浅|spers:深|ant:浅");
  assert.strictEqual(format("com-(共同), pro-(向前), **mis(投放, 发送)**, -ed(…的)", "compromised"), "com:深|pro:浅|mis:深|ed:浅");
  assert.strictEqual(format("**cyber(网络)**, **café(咖啡馆)**", "cybercafé"), "cyber:深|café:浅");
  assert.strictEqual(format("pro-(向前), **gram(写)**, m(双写字母), -er(人)", "programmer"), "pro:浅|gram:深|m:浅|er:深");
  assert.strictEqual(format("vent(风), -il(连接成分), -at(做, 使), -ion(行为, 结果)", "ventilation"), "vent:深|il:浅|at:深|ion:浅");
  assert.strictEqual(format("**meteor(气象)**, o(连接元音), -logy(学科)", "meteorology"), "meteor:深|o:浅|logy:深");
  assert.strictEqual(format("ab-(脱离), **s(存在)**, -ence(性质, 状态)", "absence"), "ab:浅|s:深|ence:浅");
  assert.strictEqual(format("e-(出), **rupt(破)**", "erupt"), "e:浅|rupt:深");
  assert.strictEqual(format("**trop(转)**, -ics(复数名词)", "tropics"), "trop:深|ics:浅");
  assert.strictEqual(format("ab-(脱离), **sent(存在)**, **mind(心思)**, -ed(…的)", "absent-minded"), "ab:浅|sent:深|-|mind:深|ed:浅");
  assert.strictEqual(format("**air(空气)**, **condition(状态)**, -ing(名词后缀)", "air conditioning"), "air:深| |condition:深|ing:浅");
});

test("自动播放停顿在构词渐变动画播放完后才开始计算", () => {
  const { CardFace } = require("./src/view/cardFace");
  const { WORD_HINT_MOTION } = require("./src/constants");
  const face = { memoryHints: true, hintAltCount: 2, hintReadyAt: 1000 + WORD_HINT_MOTION.delay + WORD_HINT_MOTION.stagger + WORD_HINT_MOTION.duration };
  assert.strictEqual(CardFace.prototype.hintRemainingSec.call(face, 1600), (1000 + 600 + 60 + 450 - 1600) / 1000);
  assert.strictEqual(CardFace.prototype.hintRemainingSec.call(face, 3000), 0);
  assert.strictEqual(CardFace.prototype.hintImmediateDurationSec.call(face), (60 + 450) / 1000);
  assert.strictEqual(CardFace.prototype.hintRemainingSec.call({ ...face, memoryHints: false }, 1600), 0);
  assert.strictEqual(CardFace.prototype.hintRemainingSec.call({ ...face, hintAltCount: 0 }, 1600), 0);
});

test("词根释义定位不读取翻页变换后的屏幕坐标", () => {
  const { CardFace } = require("./src/view/cardFace");
  const parent = {};
  const node = (left, top, width, height, offsetParent) => ({
    offsetLeft: left, offsetTop: top, offsetWidth: width, offsetHeight: height, offsetParent,
    style: {},
    getBoundingClientRect() { throw new Error("翻页中的屏幕坐标不可用于释义布局"); },
  });
  let ready = false;
  const annotationEl = Object.assign(node(22, 0, 396, 420, parent), {
    clientWidth: 396, removeClass() {}, addClass() { ready = true; },
  });
  const makeEntry = (left, above, width) => {
    const mark = node(left, 293, 104, 58, parent);
    mark.ownerDocument = { defaultView: { getComputedStyle: () => ({ borderBottomWidth: "5px", top: "-4.4px", bottom: "-4.4px" }) } };
    return { mark, label: node(0, 0, width, 18, annotationEl), above };
  };
  const lower = makeEntry(104, false, 110), upper = makeEntry(208, true, 22);
  CardFace.prototype.placeRootMeanings.call({
    annotationEl, rootAnnotations: [lower, upper], memoryHints: true, wordEl: { style: {} }, fitRootLines() {},
  });
  assert.ok(ready);
  assert.ok(parseFloat(lower.label.style.top) > lower.mark.offsetTop + lower.mark.offsetHeight + 4.4);
  assert.ok(parseFloat(upper.label.style.top) + upper.label.offsetHeight < upper.mark.offsetTop - 4.4);
  for (const { mark, label } of [lower, upper]) {
    assert.strictEqual(parseFloat(label.style.left) + label.offsetWidth / 2 + annotationEl.offsetLeft, mark.offsetLeft + mark.offsetWidth / 2);
  }
});

test("词根词缀卡对应单词: 保留原词形和顺序, 去掉释义与重复词头", () => {
  assert.deepStrictEqual(exampleWords("**acupuncture**  n. 针灸<br><br>acute adj.敏锐的\nACUTE adj. 急性的\ngood-hearted adj. 好心的\nin front of prep. 在前面\n仅有说明文字\nbareword"), [
    "acupuncture", "acute", "good-hearted", "in front of", "bareword",
  ]);
  assert.deepStrictEqual(exampleWords(), []);
});

test("词根与记忆开关: 默认开启, 关闭后可持久化并恢复", () => {
  const { PrefsStore } = require("./src/store");
  let saved;
  const plugin = { saveData: data => { saved = JSON.parse(JSON.stringify(data)); } };
  const store = new PrefsStore(plugin, { prefsVersion: 2 });
  assert.strictEqual(store.memoryHints, true);
  store.memoryHints = false;
  store.flush();
  const loaded = new PrefsStore(plugin, saved);
  assert.strictEqual(loaded.memoryHints, false);
  loaded.memoryHints = true;
  loaded.flush();
  assert.strictEqual(new PrefsStore(plugin, saved).memoryHints, true);
});

test("局部高亮不算进阶", () => {
  const cards = parseDeck("| 单词 | 释义 |\n| --- | --- |\n| a ==b== c | x |\n");
  assert.strictEqual(cards[0].focus, 0);
});

test("没有释义列的表不上卡, 代码块里的表忽略", () => {
  const md = "| 词根 | 例子 |\n| --- | --- |\n| ac | acid |\n\n```\n| 单词 | 释义 |\n| --- | --- |\n| x | y |\n```\n";
  assert.strictEqual(parseDeck(md).length, 0);
});

test("集中听力表: 释义末尾音标不上卡, h1 记录来源", () => {
  const md = "# 02. 咨询办理/Accommodation Options\n\n| 单词 | 释义 | 意群 |\n| :--- | :--- | :--- |\n| cross | n. 叉形<br><br>/krɒs/ | **cross** road |\n";
  const [card] = parseDeck(md);
  assert.strictEqual(card.meaning, "n. 叉形");
  assert.strictEqual(card.h1, "02. 咨询办理/Accommodation Options");
});

test("语法表 (意群在第二列) 与同义改写表", () => {
  const grammar = parseDeck("| 语法词条 | 意群 | 释义 |\n| --- | --- | --- |\n| **as** | as **as** | 像 |\n");
  assert.deepStrictEqual([grammar[0].word, grammar[0].meaning], ["as", "像"]);
  const para = parseDeck("| 题目表达 | 原文表达 |\n| --- | --- |\n| decline | fall |\n");
  assert.deepStrictEqual([para[0].word, para[0].meaning, para[0].paired], ["decline", "fall", true]);
});

test("单元格内转义竖线", () => {
  const [card] = parseDeck("| 单词 | 释义 |\n| --- | --- |\n| either \\| or | 或者 |\n");
  assert.strictEqual(card.word, "either | or");
});

test("智能播放: 按评分 5 → 0, 同分保持笔记顺序", () => {
  const cards = [0, 3, 1, 5, 3, 0].map((score, id) => ({ id, score, focus: score >= 1 ? 1 : 0 }));
  const { deck } = arrangeDeck(cards, { order: "smart", focus: false });
  assert.deepStrictEqual(deck.map((c) => c.id), [3, 1, 4, 2, 0, 5]);
});

test("智能播放: 按表格隔离, 各表内按评分排", () => {
  const md = `# 单词

| 单词 | 释义 | 记忆 | 英意 | 意群 | 评分 |
| --- | --- | --- | --- | --- | --- |
| alpha | n. 甲 | | | | 0 |
| ==beta== | n. 乙 | | | | 2 |

# 短语

| 短语 | 释义 | 意群 | 评分 |
| --- | --- | --- | --- |
| a lot of ... | 许多 ... | | 1 |
| ==in terms of ...== | 就 ... 而言 | | 5 |

# 同义改写

| 题目表达 | 原文表达 | 评分 |
| --- | --- | --- |
| big | large | 0 |
| quick | rapid | 3 |

# 单词二

| 单词 | 释义 | 评分 |
| --- | --- | --- |
| gamma | n. 丙 | 0 |
| ==delta== | n. 丁 | 4 |
`;
  const cards = parseDeck(md);
  assert.deepStrictEqual(cards.map((c) => c.table), [0, 0, 1, 1, 2, 2, 3, 3]);
  const { deck } = arrangeDeck(cards, { order: "smart", focus: false });
  assert.deepStrictEqual(deck.map((c) => c.word), ["beta", "alpha", "in terms of ...", "a lot of ...", "quick", "big", "delta", "gamma"]);
});

test("评分列: 数字为准, 缺失时按高亮推导, 超界截断", () => {
  const md = "| 单词 | 释义 | 评分 |\n| --- | --- | --- |\n| a | x | 3 |\n| ==b== | y |  |\n| c | z | 9 |\n";
  const cards = parseDeck(md);
  assert.deepStrictEqual(cards.map((c) => [c.score, c.focus, c.scoreCol]), [[3, 1, 2], [1, 1, 2], [5, 1, 2]]);
  assert.strictEqual(parseDeck("| 单词 | 释义 |\n| --- | --- |\n| a | x |\n")[0].scoreCol, -1);
  assert.deepStrictEqual([clampScore(-2), clampScore(7), clampScore("2")], [0, 5, 2]);
});

test("写回评分: 只改评分格, 词头与其余格原样", () => {
  const row = "| outcry<br>/ˈaʊtkraɪ/ | n. 呼喊 | 记忆 | eng | elicit **outcries** | 0 |";
  const up = rewriteRow(row, { wordCol: 0, scoreCol: 5, score: 3 });
  assert.strictEqual(up, "| outcry<br>/ˈaʊtkraɪ/ | n. 呼喊 | 记忆 | eng | elicit **outcries** | 3 |");
  assert.strictEqual(rewriteRow(up, { wordCol: 0, scoreCol: 5, score: 0 }), row);
  // 短语库的用户加粗不动
  assert.strictEqual(rewriteRow("| **at all** | 哪怕 | x | 0 |", { wordCol: 0, scoreCol: 3, score: 1 }), "| **at all** | 哪怕 | x | 1 |");
  // 转义竖线不算列分隔
  assert.strictEqual(cellSpans("| a \\| b | c |").length, 2);
  assert.strictEqual(rewriteRow("| a | b |", { wordCol: 0, scoreCol: 5, score: 1 }), null, "列数不够时放弃写盘");
});

test("进阶模式已移除: 旧偏好里的 focus: true 不再过滤牌堆", () => {
  const cards = [{ id: 0, score: 0, focus: 0 }, { id: 1, score: 2, focus: 1 }];
  assert.deepStrictEqual(arrangeDeck(cards, { order: "loop", focus: true }).deck.map((c) => c.id), [0, 1]);
  assert.deepStrictEqual(arrangeDeck(cards, { order: "smart", focus: true }).deck.map((c) => c.id), [1, 0]);
});

test("牌堆首尾循环与编辑后留在原词", () => {
  const cards = ["a", "b", "c"].map((word, id) => ({ id, word, focus: 0 }));
  const s = new StudySession().arrange(cards, { order: "loop", focus: false }, { index: 2 });
  assert.strictEqual(s.offset(1), 0);
  s.index = 0;
  assert.strictEqual(s.offset(-1), 2);
  s.index = 1;
  s.arrange([{ id: 9, word: "z", focus: 0 }, ...cards], { order: "loop", focus: false }, { keepWord: "b" });
  assert.strictEqual(s.card.word, "b");
  assert.strictEqual(new StudySession().arrange(cards, {}, { index: 99 }).index, 2);
});

test("智能播放刷到头循环时按最新评分重排", () => {
  const prefs = { order: "smart", focus: false };
  const cards = [1, 3, 0].map((score, id) => ({ id, word: String(id), score, focus: score >= 1 ? 1 : 0 }));
  const s = new StudySession().arrange(cards, prefs);
  assert.deepStrictEqual(s.deck.map((c) => c.id), [1, 0, 2]);
  cards[2].score = 5; // 打分: 当前这一轮不重排
  s.advance(1, prefs);
  assert.deepStrictEqual([s.index, s.deck.map((c) => c.id)], [1, [1, 0, 2]]);
  s.advance(1, prefs);
  s.advance(1, prefs); // 走到头循环 → 重排
  assert.deepStrictEqual([s.index, s.deck.map((c) => c.id)], [0, [2, 1, 0]]);
  s.advance(-1, prefs); // 往回越过开头同样重排, 落在最后一张
  assert.strictEqual(s.card.id, 0);
  const loop = new StudySession().arrange(cards, { order: "loop" }, { index: 2 });
  loop.advance(1, { order: "loop" });
  assert.deepStrictEqual([loop.index, loop.deck.map((c) => c.id)], [0, [0, 1, 2]]);
});

test("笔记内容变了但表格结构没变: 原地更新, 牌堆顺序不动", () => {
  const prefs = { order: "smart", focus: false };
  const make = (scores) => scores.map((score, id) => ({ id, word: String(id), table: 0, score, focus: score >= 1 ? 1 : 0 }));
  const s = new StudySession().arrange(make([1, 3, 0]), prefs);
  s.advance(1, prefs);
  const pending = new Set([s.cards[0]]);
  s.cards[0].score = 4; // 还没写盘的评分
  assert.strictEqual(s.refresh(make([1, 3, 5]), pending), true);
  assert.deepStrictEqual([s.index, s.deck.map((c) => c.id)], [1, [1, 0, 2]]);
  assert.deepStrictEqual(s.cards.map((c) => c.score), [4, 3, 5]);
  s.advance(1, prefs);
  s.advance(1, prefs); // 回到第一张才按新分数重排
  assert.deepStrictEqual([s.index, s.deck.map((c) => c.id)], [0, [2, 0, 1]]);
  assert.strictEqual(s.refresh(make([1, 3]), null), false); // 少了一行: 交给调用方重排
});

test("听写判分: 忽略大小写、空格与连字符", () => {
  assert.strictEqual(spellKey("Well Known"), spellKey("well-known"));
  assert.strictEqual(spellKey("part\u2013time"), spellKey("part time"));
  assert.strictEqual(spellKey("  "), "");
  assert.strictEqual(spellKey("  Take  Off "), spellKey("take off"));
  assert.strictEqual(spellKey("don\u2019t"), "don't");
  assert.notStrictEqual(spellKey("recieve"), spellKey("receive"));
});

test("只重刷一部分卡: 刷到头回到整副牌", () => {
  const cards = ["a", "b", "c", "d"].map((word) => ({ word, focus: 0, score: 0 }));
  const s = new StudySession().arrange(cards, { order: "loop", focus: false });
  assert.strictEqual(s.drill([]), false);
  assert.strictEqual(s.drill([cards[1], cards[3]]), true);
  assert.deepStrictEqual([s.size, s.card.word, s.drilling], [2, "b", true]);
  s.advance(1, { order: "loop", focus: false });
  assert.strictEqual(s.card.word, "d");
  s.advance(1, { order: "loop", focus: false });
  assert.deepStrictEqual([s.size, s.card.word, s.drilling], [4, "a", false]);
});

test("slug 与 tts-audio-engine 一致", () => {
  assert.strictEqual(toSlug("the **vicissitudes** of life"), "the_vicissitudes_of_life");
  assert.strictEqual(toSlug("don't"), "don_t");
  assert.strictEqual(toSlug("naïve café"), "naive_cafe");
  assert.deepStrictEqual(slugVariants("one's own"), ["one_s_own", "one_someone_s_own"]);
});

test("释义 HTML: 词性单独成列、转义、最佳释义加粗、空行分段与首义项高亮", () => {
  assert.strictEqual(
    meaningHtml(multiline("n. 地球 **泥土**<br><br>adj. 土的, 泥土的<br>v. 掩埋; 隐藏, 埋藏")),
    '<div class="mc-sense"><span class="mc-pos">n.</span><span class="mc-def"><span class="mc-sense-lead">地球 </span><strong class="mc-best"><span class="mc-sense-lead">泥土</span></strong></span></div>'
    + '<div class="mc-sense is-gap"><span class="mc-pos">adj.</span><span class="mc-def"><span class="mc-sense-lead">土的</span>, 泥土的</span></div>'
    + '<div class="mc-sense"><span class="mc-pos">v.</span><span class="mc-def"><span class="mc-sense-lead">掩埋</span>; <span class="mc-sense-lead">隐藏</span>, 埋藏</span></div>',
  );
  assert.strictEqual(
    meaningHtml("n. **理解, 解释, 说明**; 演绎, 演奏方式, 表演方式"),
    '<div class="mc-sense"><span class="mc-pos">n.</span><span class="mc-def"><strong class="mc-best"><span class="mc-sense-lead">理解</span>, 解释, 说明</strong>; <span class="mc-sense-lead">演绎</span>, 演奏方式, 表演方式</span></div>',
  );
  // 最佳释义所在词性行提到最前, 整个义项 (含括号补充) 排到第一位, 空行按行保留; 旧写法 == 改为加粗。
  assert.strictEqual(frontBestSense("n. 甲; 乙\n\nv. 丙; 丁\nadj. 戊; **己**(补充); 庚"), "adj. **己**(补充); 戊; 庚\nn. 甲; 乙\n\nv. 丙; 丁");
  assert.strictEqual(frontBestSense("n. 甲\n\nv. 乙; ==丙=="), "v. **丙**; 乙\n\nn. 甲");
  assert.strictEqual(frontBestSense("n. 甲; 乙"), "n. 甲; 乙");
  // parseDeck → meaningHtml 端到端: 释义列保留 **...** 供提前与加粗, 记忆/英意/同义词列仍剥离 **。
  const [ctxCard] = parseDeck([
    "| 单词 | 释义 | 记忆 | 英意 | 同义词 | 评分 |",
    "| --- | --- | --- | --- | --- | --- |",
    "| cause | n. 原因; 理由<br><br>v. **使发生, 造成**<br><br>conj. 因为 | **caus(原因)** | v. **make** happen | v. **lead** to | 0 |",
  ].join("\n"));
  assert.strictEqual(ctxCard.meaning, "n. 原因; 理由\n\nv. **使发生, 造成**\n\nconj. 因为");
  assert.strictEqual(ctxCard.memory, "caus(原因)");
  assert.strictEqual(ctxCard.english, "v. make happen");
  assert.strictEqual(ctxCard.synonyms, "v. lead to");
  assert.strictEqual(
    meaningHtml(ctxCard.meaning),
    '<div class="mc-sense"><span class="mc-pos">v.</span><span class="mc-def"><strong class="mc-best"><span class="mc-sense-lead">使发生</span>, 造成</strong></span></div>'
    + '<div class="mc-sense is-gap"><span class="mc-pos">n.</span><span class="mc-def"><span class="mc-sense-lead">原因</span>; <span class="mc-sense-lead">理由</span></span></div>'
    + '<div class="mc-sense is-gap"><span class="mc-pos">conj.</span><span class="mc-def"><span class="mc-sense-lead">因为</span></span></div>',
  );
  assert.strictEqual(
    meaningHtml("comb. 表示“水”, 液态"),
    '<div class="mc-sense"><span class="mc-pos">comb.</span><span class="mc-def"><span class="mc-sense-lead">表示“水”</span>, 液态</span></div>',
  );
  assert.strictEqual(meaningHtml("a < b", { highlightLeads: false }), '<div class="mc-sense is-plain"><span class="mc-def">a &lt; b</span></div>');
});

test("短语/词块/表达卡释义不标紫色首词 (plainMeaning)", () => {
  const phraseMd = [
    "| 短语 | 释义 | 意群 | 评分 |",
    "| --- | --- | --- | --- |",
    "| take it easy | 放松, 别紧张; 慢慢来 | take it easy | 0 |",
  ].join("\n");
  const [pCard] = parseDeck(phraseMd);
  assert.strictEqual(pCard.plainMeaning, true);
  assert.ok(!meaningHtml(pCard.meaning, { highlightLeads: !pCard.plainMeaning }).includes("mc-sense-lead"));

  const pathPhraseMd = [
    "| 搭配 | 释义 |",
    "| --- | --- |",
    "| heavy rain | 大雨, 暴雨 |",
  ].join("\n");
  const [pathCard] = parseDeck(pathPhraseMd, { path: "a. language/03. phrase/b. 高级英语搭配/01. What is a collocation.md" });
  assert.strictEqual(pathCard.plainMeaning, true);
  assert.ok(!meaningHtml(pathCard.meaning, { highlightLeads: !pathCard.plainMeaning }).includes("mc-sense-lead"));

  const wordMd = [
    "| 单词 | 释义 | 评分 |",
    "| --- | --- | --- |",
    "| earth | n. 地球, 泥土 | 0 |",
  ].join("\n");
  const [wCard] = parseDeck(wordMd, { path: "a. language/02. word/未整理单词.md" });
  assert.strictEqual(wCard.plainMeaning, false);
  assert.ok(meaningHtml(wCard.meaning, { highlightLeads: !wCard.plainMeaning }).includes("mc-sense-lead"));
});

// 真实笔记冒烟: 每张卡都有词头和释义
const vault = path.resolve(__dirname, "../../..");
for (const rel of ["02. word/未整理单词.md", "03. phrase/未整理短语.md", "02. word/m. 剑雅听力真题/音义词块.md"]) {
  const file = path.join(vault, rel);
  if (!fs.existsSync(file)) continue;
  test(`真实笔记 ${rel}`, () => {
    const cards = parseDeck(fs.readFileSync(file, "utf8"));
    assert.ok(cards.length > 0, "没有解析出卡片");
    for (const c of cards) {
      assert.ok(c.word && !/[<>*=]/.test(c.word), `词头不干净: ${c.word}`);
      assert.ok(!/<br|<!--/.test(c.meaning), `释义残留标签: ${c.word}`);
    }
  });
}

// Base 评分必须可写回, 且不能把例子或释义当成评分格。
for (const name of ["x.word-prefix", "y.word-root", "z.word-suffix"]) {
  test(`Base 评分往返: ${name}`, () => {
    const text = fs.readFileSync(path.join(vault, "a. language", "01. base", name + ".md"), "utf8");
    const lines = text.split("\n");
    const cards = parseDeck(text);
    assert.ok(cards.length > 0);
    for (const card of cards) {
      assert.strictEqual(card.scoreCol, 3);
      for (const score of [5, 0]) {
        const rewritten = rewriteRow(lines[card.line], { ...card, score });
        const changed = lines.slice();
        changed[card.line] = rewritten;
        const result = parseDeck(changed.join("\n"))[card.id];
        assert.deepStrictEqual([result.word, result.meaning, result.score, result.focus],
          [card.word, card.meaning, score, score > 0 ? 1 : 0]);
        const spans = cellSpans(lines[card.line]), next = cellSpans(rewritten);
        for (const col of [1, 2]) assert.strictEqual(rewritten.slice(...next[col]), lines[card.line].slice(...spans[col]));
      }
    }
  });
}

test("单表范围: 同标题分表、重复表名、源码定位与独立评分", () => {
  const { tableScopes, scopeCards } = require("./src/tableScopes");
  const text = "# 练习\n\n| 总览 | 内容 |\n| --- | --- |\n| a | b |\n\n## 词汇\n\n| 单词 | 释义 | 评分 |\n| --- | --- | --- |\n| same | 第一表 | 0 |\n\n| 短语 | 释义 | 评分 |\n| --- | --- | --- |\n| same | 第二表 | 2 |\n\n| 单词 | 释义 | 评分 |\n| --- | --- | --- |\n| third | 第三表 | 0 |";
  const cards = parseDeck(text), tables = tableScopes(cards);
  assert.deepStrictEqual(tables.map(t => t.label), ["词汇 · 单词 1", "词汇 · 短语", "词汇 · 单词 2"]);
  assert.strictEqual(scopeCards(cards, null).length, 3);
  assert.strictEqual(scopeCards(cards, "missing").length, 0);
  const selected = scopeCards(cards, tables[1].key);
  assert.strictEqual(selected.length, 1);
  const lines = text.split("\n");
  lines[selected[0].line] = rewriteRow(lines[selected[0].line], {...selected[0], score: 5});
  assert.deepStrictEqual(parseDeck(lines.join("\n")).map(c => c.score), [0, 5, 0]);
  assert.deepStrictEqual(tableScopes(parseDeck("前言\n" + text)).map(t=>t.key), tables.map(t=>t.key));
  assert.strictEqual(lines[tables[1].line], "| 短语 | 释义 | 评分 |");
});

test("进度书签: 排序变化后仍回到同表同词, 删除时安全回退", () => {
  const { makeBookmark, restorePosition } = require("./src/progress");
  const cards = [
    { word: "same", tableKey: "A", table: 0, score: 0 },
    { word: "other", tableKey: "A", table: 0, score: 3 },
    { word: "same", tableKey: "B", table: 1, score: 1 },
  ];
  const session = new StudySession();
  session.arrange(cards, {order: "loop", focus: false}, {index: 2});
  const bookmark = makeBookmark(session);
  session.arrange([{word: "new", tableKey: "A", table: 0, score: 5}, ...cards], {order: "smart", focus: false});
  session.index = restorePosition(session, bookmark, 2);
  assert.strictEqual(session.card, cards[2]);
  session.arrange(cards.slice(0, 2), {order: "loop", focus: false});
  assert.strictEqual(restorePosition(session, bookmark, 99), 1);
  assert.strictEqual(restorePosition(session, null, 0), 0);
});

test("进度写入: 整篇与单表互不覆盖, 临时错词练习不保存进度", () => {
  const { progressPatch } = require("./src/progress");
  const cards = [{word: "a", tableKey: "A", table: 0}, {word: "b", tableKey: "A", table: 0}];
  const session = new StudySession();
  session.arrange(cards, {order: "loop", focus: false}, {index: 1});
  let prefs = { progress: 40, tableProgress: { B: 8 }, tableBookmarks: { B: {word: "old"} } };
  prefs = {...prefs, ...progressPatch(prefs, "A", session)};
  assert.strictEqual(prefs.progress, 40);
  assert.deepStrictEqual(prefs.tableProgress, {B: 8, A: 1});
  assert.strictEqual(prefs.tableBookmarks.A.word, "b");
  const whole = progressPatch(prefs, null, session);
  assert.strictEqual(whole.progress, 1);
  assert.strictEqual(whole.tableProgress, undefined);
  session.drill([cards[0]]);
  assert.strictEqual(progressPatch(prefs, "A", session), null);
});

test("写作、口语卡组包含未高亮词且不改用户偏好", () => {
  const Module = require("module");
  const originalLoad = Module._load;
  let CardView;
  try {
    Module._load = function(name) {
      if (name === "obsidian") return {ItemView: class {}, Modal: class {}};
      return originalLoad.apply(this, arguments);
    };
    CardView = require("./src/view/CardView").CardView;
  } finally { Module._load = originalLoad; }
  const { DECK_ROOTS } = require("./src/constants");
  const cards = parseDeck(WORD_TABLE);
  for (const root of ["a. language/06. reading/", "a. language/07. writing/", "a. language/09. speaking/"]) {
    assert.ok(DECK_ROOTS.includes(root));
    const prefs = {focus: true, order: "loop"};
    const effective = CardView.prototype.arrangePrefs.call({deckPath: root + "example.md", prefs});
    assert.strictEqual(arrangeDeck(cards, effective).deck.length, cards.length);
    assert.strictEqual(prefs.focus, true);
  }
  const prefs = {focus: true, order: "loop"};
  assert.strictEqual(CardView.prototype.arrangePrefs.call({deckPath: "a. language/02. word/example.md", prefs}), prefs);
  assert.strictEqual(DECK_ROOTS.some(r => "b. agent/test.md".startsWith(r)), false);
});

test("轻量表范围扫描与完整解析结果一致", () => {
  const { hasDeckCards } = require("./src/parse");
  const { tableScopes, scanTableScopes } = require("./src/tableScopes");
  const md = "# 练习\n\n| 总览 | 内容 |\n| --- | --- |\n| a | b |\n\n## 词汇\n\n| 单词 | 释义 | 评分 |\n| --- | --- | --- |\n| same | 第一表 | 0 |\n| | 空词头跳过 | 0 |\n\n| 短语 | 释义 | 评分 |\n| --- | --- | --- |\n| same | 第二表 | 2 |\n";
  assert.deepStrictEqual(scanTableScopes(md), tableScopes(parseDeck(md)));
  assert.strictEqual(hasDeckCards(md), true);
  assert.strictEqual(hasDeckCards("| 词根 | 例子 |\n| --- | --- |\n| ac | acid |\n"), false);
  const real = path.join(vault, "05. listening/01. 听力词汇/13. 答案词.md");
  if (fs.existsSync(real)) {
    const content = fs.readFileSync(real, "utf8");
    assert.deepStrictEqual(scanTableScopes(content), tableScopes(parseDeck(content)));
  }
});

test("音标总表的元音区与辅音区生成 44 张卡片并匹配发音技巧与录音", () => {
  const { hasDeckCards } = require("./src/parse");
  const { tableScopes, scanTableScopes } = require("./src/tableScopes");
  const { removeCardRow } = require("./src/delete");
  const { AudioLibrary } = require("./src/audio");
  const phonemesPath = path.join(vault, "01. base/a.phonemes.md");
  if (!fs.existsSync(phonemesPath)) return;
  const content = fs.readFileSync(phonemesPath, "utf8");
  assert.strictEqual(hasDeckCards(content), true);
  const cards = parseDeck(content);
  assert.strictEqual(cards.length, 44);
  assert.deepStrictEqual(cards.map(c => c.word), [
    "/iː/", "/ɪ/", "/ʊ/", "/uː/",
    "/e/", "/ə/", "/ɜː/", "/ɔː/",
    "/æ/", "/ʌ/", "/ɑː/", "/ɒ/",
    "/ɪə/", "/ʊə/", "/eə/", "/eɪ/", "/ɔɪ/", "/aɪ/", "/əʊ/", "/aʊ/",
    "/p/", "/b/", "/t/", "/d/", "/tʃ/", "/dʒ/", "/k/", "/g/",
    "/f/", "/v/", "/θ/", "/ð/", "/s/", "/z/", "/ʃ/", "/ʒ/",
    "/m/", "/n/", "/ŋ/", "/h/", "/l/", "/r/", "/w/", "/j/",
  ]);
  const scopes = tableScopes(cards);
  assert.deepStrictEqual(scanTableScopes(content), scopes);
  assert.deepStrictEqual(scopes.map(s => [s.label, s.count]), [
    ["音标表 · 元音区", 20],
    ["音标表 · 辅音区", 24],
  ]);
  assert.ok(cards.every(c => c.grid && c.scoreCol === -1 && c.meaning && c.meaning !== c.tableHeader));
  assert.strictEqual(removeCardRow(content, cards[0], cards), null);
  const lib = new AudioLibrary({
    vault: {
      adapter: {
        exists: async () => true,
        list: async () => ({ files: ["a/e.mp3", "a/eɪ.mp3", "a/t.mp3", "a/tʃ.mp3", "a/iː.mp3"] }),
        getResourcePath: (p) => p,
      },
    },
  });
  return Promise.all([
    lib.find(["a"], "/eɪ/").then(hit => assert.strictEqual(hit, "a/eɪ.mp3")),
    lib.find(["a"], "/tʃ/").then(hit => assert.strictEqual(hit, "a/tʃ.mp3")),
    lib.find(["a"], "/iː/").then(hit => assert.strictEqual(hit, "a/iː.mp3")),
  ]);
});

test("b.connected.md 的全部解释表生成卡片且不影响 a.phonemes.md", () => {
  const { hasDeckCards } = require("./src/parse");
  const { tableScopes, scanTableScopes } = require("./src/tableScopes");
  const connectedPath = path.join(vault, "01. base/b.connected.md");
  if (!fs.existsSync(connectedPath)) return;
  const content = fs.readFileSync(connectedPath, "utf8");
  const opts = { path: "a. language/01. base/b.connected.md" };
  assert.strictEqual(hasDeckCards(content, opts), true);
  const cards = parseDeck(content, opts);
  const scopes = tableScopes(cards);
  assert.strictEqual(scopes.length, 51);
  assert.strictEqual(cards.length, 484);
  assert.deepStrictEqual(scanTableScopes(content, opts), scopes);
  assert.strictEqual(cards[0].word, "I have a question");
  assert.ok(cards[0].meaning.includes("辅元相拼"));
  const phonemesPath = path.join(vault, "01. base/a.phonemes.md");
  if (fs.existsSync(phonemesPath)) {
    const pCards = parseDeck(fs.readFileSync(phonemesPath, "utf8"), { path: "a. language/01. base/a.phonemes.md" });
    assert.strictEqual(pCards.length, 44);
  }
  const prosodyPath = path.join(vault, "01. base/c.prosody.md");
  if (fs.existsSync(prosodyPath)) {
    const prContent = fs.readFileSync(prosodyPath, "utf8");
    const prOpts = { path: "a. language/01. base/c.prosody.md" };
    assert.strictEqual(hasDeckCards(prContent, prOpts), true);
    const prCards = parseDeck(prContent, prOpts);
    const prScopes = tableScopes(prCards);
    assert.strictEqual(prScopes.length, 10);
    assert.strictEqual(prCards.length, 64);
    assert.deepStrictEqual(scanTableScopes(prContent, prOpts), prScopes);
    assert.ok(prCards.every(c => !c.word.includes("&#124;") && c.plainMeaning));
    assert.ok(!meaningHtml(prCards[0].meaning, { highlightLeads: !prCards[0].plainMeaning }).includes("mc-sense-lead"));
  }
});

test("语块显示: 默认悬浮卡片, 非法值忽略, 保存后可读回", () => {
  const { PrefsStore } = require("./src/store");
  const { TOP_LINE_MODES, DEFAULT_TOP_LINE } = require("./src/constants");
  assert.strictEqual(DEFAULT_TOP_LINE, "word");
  assert.deepStrictEqual(Object.keys(TOP_LINE_MODES), ["word", "phrase"]);
  const plugin = { saveData: () => Promise.resolve() };
  const store = new PrefsStore(plugin, {});
  assert.strictEqual(store.topLine, "word");
  store.topLine = "phrase";
  assert.strictEqual(store.topLine, "phrase");
  store.topLine = "bogus";
  assert.strictEqual(store.topLine, "phrase");
  clearTimeout(store.timer);
  const stored = new PrefsStore(plugin, { topLine: "phrase" });
  assert.strictEqual(stored.topLine, "phrase");
  clearTimeout(stored.timer);
  const broken = new PrefsStore(plugin, { topLine: "nope" });
  assert.strictEqual(broken.topLine, "word");
  clearTimeout(broken.timer);
});

test("删除卡片时先弹出确认弹窗, 取消不删、确认后才删除", () => {
  const Module = require("module");
  const originalLoad = Module._load;
  const origWindow = global.window;
  const makeEl = (tag = "div") => {
    const listeners = new Map();
    const el = {
      tagName: tag.toUpperCase(),
      classes: new Set(),
      attrs: {},
      children: [],
      textContent: "",
      scrollTop: 0,
      addClass(c) { c.split(/\s+/).filter(Boolean).forEach(x => this.classes.add(x)); },
      toggleClass(c, on) { if (on) this.classes.add(c); else this.classes.delete(c); },
      setAttr(k, v) { this.attrs[k] = v; },
      empty() { this.children = []; },
      remove() { this.removed = true; },
      focus() { this.focused = true; },
      addEventListener(type, fn) { (listeners.get(type) || listeners.set(type, []).get(type)).push(fn); },
      dispatch(type, evt = {}) { (listeners.get(type) || []).forEach(fn => fn(evt)); },
      createEl(t, opts = {}) {
        const child = makeEl(t);
        if (typeof opts === "string") child.addClass(opts);
        else {
          if (opts.cls) child.addClass(opts.cls);
          if (opts.text) child.textContent = opts.text;
          if (opts.attr) Object.assign(child.attrs, opts.attr);
        }
        this.children.push(child);
        return child;
      },
      createDiv(opts) { return this.createEl("div", opts); },
      createSpan(opts) { return this.createEl("span", opts); },
      appendChild(child) { this.children.push(child); return child; },
      findAll(pred) {
        const out = [];
        const walk = (node) => {
          if (pred(node)) out.push(node);
          node.children.forEach(walk);
        };
        walk(this);
        return out;
      },
      querySelector(sel) {
        if (sel === ".mc-confirm-btn.is-danger") {
          return this.findAll(n => n.classes.has("mc-confirm-btn") && n.classes.has("is-danger"))[0] || null;
        }
        return null;
      },
    };
    return el;
  };
  const winListeners = [];
  global.window = {
    addEventListener(type, fn) { winListeners.push([type, fn]); },
    removeEventListener(type, fn) {
      const idx = winListeners.findIndex(([t, f]) => t === type && f === fn);
      if (idx >= 0) winListeners.splice(idx, 1);
    },
  };
  let CardView;
  try {
    Module._load = function(name) {
      if (name === "obsidian") return { ItemView: class {}, TFile: class {}, Notice: class {}, Platform: { isMobile: false } };
      return originalLoad.apply(this, arguments);
    };
    delete require.cache[require.resolve("./src/view/CardView")];
    CardView = require("./src/view/CardView").CardView;
  } finally {
    Module._load = originalLoad;
  }
  try {
    const card = { word: "outcry", grid: false };
    let removedCards = [];
    let focusCount = 0;
    const view = Object.assign(Object.create(CardView.prototype), {
      app: {},
      deckPath: "a. language/02. word/example.md",
      contentEl: makeEl("div"),
      session: { card },
      loading: false,
      deleting: false,
      transitioning: false,
      closed: false,
      autoplay: { stop() {} },
      player: { stop() {} },
      clearReveal() {},
      face: { dismissPeek() {} },
      renderChrome() {},
      focusDict() { focusCount++; },
      removeCurrentRow(c) { removedCards.push(c); return Promise.resolve(); },
    });

    // 1. 触发删除仅弹出确认框，不直接删除
    view.deleteCurrentCard();
    assert.strictEqual(removedCards.length, 0);
    assert.ok(view.contentEl.mcSheet && view.contentEl.mcSheet.isOpen);
    const msg = view.contentEl.mcSheet.body.findAll(n => n.classes.has("mc-confirm-msg"))[0];
    assert.ok(msg && msg.textContent.includes("outcry"));
    const btns1 = view.contentEl.mcSheet.body.findAll(n => n.classes.has("mc-confirm-btn"));
    assert.strictEqual(btns1.length, 2);
    assert.strictEqual(btns1[0].textContent, "取消");
    assert.strictEqual(btns1[1].textContent, "确认");

    // 2. 点击取消不删除，并恢复听写焦点
    btns1[0].dispatch("click");
    assert.strictEqual(removedCards.length, 0);
    assert.strictEqual(view.contentEl.mcSheet, null);
    assert.strictEqual(focusCount, 1);

    // 3. 再次触发并点击确认删除
    view.deleteCurrentCard();
    const btns2 = view.contentEl.mcSheet.body.findAll(n => n.classes.has("mc-confirm-btn"));
    assert.ok(btns2[1].classes.has("is-danger"));
    btns2[1].dispatch("click");
    assert.strictEqual(view.contentEl.mcSheet, null);
    assert.deepStrictEqual(removedCards, [card]);
  } finally {
    global.window = origWindow;
  }
});

test("单词表: 解析例句列并在英意网格交错展示", () => {
  const md = [
    "| 单词 | 音标 | 释义 | 英意 | 记忆 | 语块 | 同义词 | 例句 | 评分 |",
    "| --- | --- | --- | --- | --- | --- | --- | --- | --- |",
    "| deed | /diːd/ | n. 行为; 契约<br><br>v. 转让 | n. an act<br>a legal document<br>v. transfer property | mem | good **deed** | n. act | n. do a good deed; evil deeds<br>-<br>v. He deeded the house. | 1 |",
  ].join("\n");
  const cards = parseDeck(md);
  assert.strictEqual(cards.length, 1);
  assert.strictEqual(cards[0].examples, "");
  assert.strictEqual(cards[0].sentences, "n. do a good deed; evil deeds\n-\nv. He deeded the house.");
  const html = englishHtml(cards[0].english, cards[0].sentences);
  assert.ok(html.includes('<div class="mc-en is-main">an act</div><span class="mc-en-pos"></span><div class="mc-en-ex"><div class="mc-en-ex-item">do a good deed</div><div class="mc-en-ex-item">evil deeds</div></div>'));
  assert.ok(html.includes('<div class="mc-en is-main">a legal document</div><span class="mc-en-pos is-main">v.</span>'));
  assert.ok(html.includes('<div class="mc-en is-main">transfer property</div><span class="mc-en-pos"></span><div class="mc-en-ex"><div class="mc-en-ex-item">He deeded the house.</div></div>'));

  const reorderedHtml = englishHtml(
    cards[0].english,
    "n. do a good deed; evil deeds\nThe deeds are missing.\nv. He deeded the house.",
    "v. 转让\n\nn. 行为; **契约**"
  );
  const posA = reorderedHtml.indexOf("a legal document");
  const posB = reorderedHtml.indexOf("The deeds are missing.");
  const posC = reorderedHtml.indexOf("an act");
  const posD = reorderedHtml.indexOf("do a good deed");
  const posE = reorderedHtml.indexOf("He deeded the house.");
  assert.ok(posA > 0 && posB > posA && posC > posB && posD > posC && posE > posD, "加粗义项与对应例句应排在英意首位");
  assert.ok(reorderedHtml.includes('<div class="mc-en is-main"><strong class="mc-best">a legal document</strong></div>'), "命中的英文义项应加粗");
  assert.ok(reorderedHtml.includes('<div class="mc-en is-main">an act</div>'), "未命中的英文义项不加粗");

  const splitVerbHtml = englishHtml(
    "n. pressure\ntype\nv. [T] injure\n[I, T] make an effort\n[T] try to make something do more\n[I] push hard\n[T] pour food",
    "",
    "n. 压力; 品系\n\nvt. 损伤; **过度使用**; 过滤\n\nvb. 尽力\n\nvi. 用力推"
  );
  assert.ok(splitVerbHtml.includes('<div class="mc-en is-main"><strong class="mc-best">[T] try to make something do more</strong></div>'), "vt/vb/vi 分块动词对应的英文义项应置顶并加粗");
});

test("评分模式: 五分/四分/三分/二分/一分按对应阈值筛选并按表隔离排序", () => {
  assert.deepStrictEqual(
    ["loop", "smart", "score5", "score4", "score3", "score2", "score1", "score0", "score6"].map(scoreMinOf),
    [0, 0, 5, 4, 3, 2, 1, 0, 0],
  );
  const cards = [
    { id: "t0-0", table: 0, score: 0, focus: 0 },
    { id: "t0-3", table: 0, score: 3, focus: 1 },
    { id: "t0-5a", table: 0, score: 5, focus: 1 },
    { id: "t0-1", table: 0, score: 1, focus: 1 },
    { id: "t0-4", table: 0, score: 4, focus: 1 },
    { id: "t0-5b", table: 0, score: 5, focus: 1 },
    { id: "t1-2", table: 1, score: 2, focus: 1 },
    { id: "t1-5", table: 1, score: 5, focus: 1 },
    { id: "t1-4", table: 1, score: 4, focus: 1 },
  ];
  const ids = (order, focus = false) => arrangeDeck(cards, { order, focus }).deck.map((c) => c.id);
  assert.deepStrictEqual(ids("score5"), ["t0-5a", "t0-5b", "t1-5"]);
  assert.deepStrictEqual(ids("score4"), ["t0-5a", "t0-5b", "t0-4", "t1-5", "t1-4"]);
  assert.deepStrictEqual(ids("score3"), ["t0-5a", "t0-5b", "t0-4", "t0-3", "t1-5", "t1-4"]);
  assert.deepStrictEqual(ids("score2"), ["t0-5a", "t0-5b", "t0-4", "t0-3", "t1-5", "t1-4", "t1-2"]);
  assert.deepStrictEqual(ids("score1"), ["t0-5a", "t0-5b", "t0-4", "t0-3", "t0-1", "t1-5", "t1-4", "t1-2"]);
  // 评分模式返回对应的 scoreMin
  assert.strictEqual(arrangeDeck(cards, { order: "score4" }).scoreMin, 4);
  // 无匹配词时返回空牌堆而非回退到 0 分词
  assert.deepStrictEqual(arrangeDeck([{ id: "low", table: 0, score: 2, focus: 1 }], { order: "score5", focus: false }).deck, []);
});

test("评分模式: 刷到头循环时按最新评分重新筛选与排序", () => {
  const prefs = { order: "score4", focus: false };
  const cards = [
    { id: "a", word: "a", table: 0, score: 5, focus: 1 },
    { id: "b", word: "b", table: 0, score: 4, focus: 1 },
    { id: "c", word: "c", table: 0, score: 3, focus: 1 },
  ];
  const s = new StudySession().arrange(cards, prefs);
  assert.deepStrictEqual(s.deck.map((c) => c.id), ["a", "b"]);
  // 本轮降分不打乱当前轮
  cards[0].score = 2;
  cards[2].score = 5;
  s.advance(1, prefs);
  assert.deepStrictEqual([s.index, s.deck.map((c) => c.id)], [1, ["a", "b"]]);
  // 刷完一轮循环 → 重新按 ≥ 4 筛选并排 5 → 4
  s.advance(1, prefs);
  assert.deepStrictEqual([s.index, s.deck.map((c) => c.id)], [0, ["c", "b"]]);
  // 全部降到阈值以下, 刷到头后牌堆为空
  cards[1].score = 1;
  cards[2].score = 2;
  s.advance(1, prefs);
  s.advance(1, prefs);
  assert.strictEqual(s.size, 0);
  assert.strictEqual(s.card, null);
});

test("播放顺序弹窗: 包含循环、智能与五分到一分模式并正确展示数量与切换", () => {
  const Module = require("module");
  const originalLoad = Module._load;
  const origWindow = global.window;
  const makeEl = (tag = "div") => {
    const listeners = new Map();
    const el = {
      tagName: tag.toUpperCase(),
      classes: new Set(),
      attrs: {},
      children: [],
      textContent: "",
      scrollTop: 0,
      addClass(c) { c.split(/\s+/).filter(Boolean).forEach((x) => this.classes.add(x)); },
      toggleClass(c, on) { if (on) this.classes.add(c); else this.classes.delete(c); },
      setAttr(k, v) { this.attrs[k] = v; },
      empty() { this.children = []; },
      remove() { this.removed = true; },
      addEventListener(type, fn) { (listeners.get(type) || listeners.set(type, []).get(type)).push(fn); },
      dispatch(type, evt = {}) { (listeners.get(type) || []).forEach((fn) => fn(evt)); },
      createEl(t, opts = {}) {
        const child = makeEl(t);
        if (typeof opts === "string") child.addClass(opts);
        else {
          if (opts.cls) child.addClass(opts.cls);
          if (opts.text) child.textContent = opts.text;
          if (opts.attr) Object.assign(child.attrs, opts.attr);
        }
        this.children.push(child);
        return child;
      },
      createDiv(opts) { return this.createEl("div", opts); },
      createSpan(opts) { return this.createEl("span", opts); },
      appendChild(child) { this.children.push(child); return child; },
      findAll(pred) {
        const out = [];
        const walk = (node) => { if (pred(node)) out.push(node); node.children.forEach(walk); };
        walk(this);
        return out;
      },
    };
    return el;
  };
  global.window = { addEventListener() {}, removeEventListener() {} };
  let OrderSheet;
  try {
    Module._load = function (name) {
      if (name === "obsidian") return { Platform: { isMobile: false } };
      return originalLoad.apply(this, arguments);
    };
    delete require.cache[require.resolve("./src/ui/sheets")];
    OrderSheet = require("./src/ui/sheets").OrderSheet;
  } finally {
    Module._load = originalLoad;
  }
  try {
    let chosen = null;
    const view = {
      contentEl: makeEl("div"),
      prefs: { order: "smart" },
      session: { cards: [{ score: 4 }, { score: 3 }, { score: 1 }, { score: 0 }] },
      setOrder(order) { chosen = order; },
    };
    const sheet = new OrderSheet({}, view);
    sheet.open();
    const rows = sheet.body.findAll((n) => n.classes.has("mc-row"));
    const titles = rows.map((r) => r.findAll((n) => n.classes.has("mc-row-title"))[0].textContent);
    const descs = rows.map((r) => r.findAll((n) => n.classes.has("mc-row-desc"))[0].textContent);
    assert.deepStrictEqual(titles, ["五分模式", "四分模式", "三分模式", "二分模式", "一分模式", "循环播放", "智能播放"]);
    assert.strictEqual(descs[0], "还没有 5 分的词");
    assert.strictEqual(rows[0].classes.has("is-disabled"), true);
    assert.strictEqual(descs[1], "只刷 4 分及以上的 1 个词");
    assert.strictEqual(rows[1].classes.has("is-disabled"), false);
    assert.strictEqual(descs[2], "只刷 3 分及以上的 2 个词");
    assert.strictEqual(descs[3], "只刷 2 分及以上的 2 个词");
    assert.strictEqual(descs[4], "只刷 1 分及以上的 3 个词");
    rows[2].dispatch("click");
    assert.strictEqual(chosen, "score3");
    assert.strictEqual(sheet.isOpen, false);

    // 多标题笔记展示「按标题」分组, 点击后切换到对应标题卡片组
    let chosenScope = "unset";
    const multiView = {
      contentEl: makeEl("div"),
      prefs: { order: "smart" },
      tableKey: null,
      allCards: [{ score: 5 }, { score: 4 }, { score: 1 }, { score: 0 }],
      headings: [
        { key: "heading:单词", label: "单词", count: 3, tableCount: 2 },
        { key: "heading:短语", label: "短语", count: 1, tableCount: 1 },
      ],
      tables: [],
      session: { cards: [{ score: 5 }, { score: 4 }, { score: 1 }, { score: 0 }] },
      setOrder(order) { chosen = order; },
      selectScope(key) { chosenScope = key; },
    };
    const sheet2 = new OrderSheet({}, multiView);
    sheet2.open();
    const rows2 = sheet2.body.findAll((n) => n.classes.has("mc-row"));
    const titles2 = rows2.map((r) => r.findAll((n) => n.classes.has("mc-row-title"))[0].textContent);
    const descs2 = rows2.map((r) => r.findAll((n) => n.classes.has("mc-row-desc"))[0].textContent);
    assert.deepStrictEqual(titles2.slice(7), ["整篇笔记", "单词", "短语"]);
    assert.deepStrictEqual(descs2.slice(7), ["共 4 个词", "2 张表 · 3 个词", "1 个词"]);
    assert.strictEqual(rows2[7].classes.has("is-selected"), true);
    rows2[8].dispatch("click");
    assert.strictEqual(chosenScope, "heading:单词");
    assert.strictEqual(sheet2.isOpen, false);
  } finally {
    global.window = origWindow;
  }
});

test("按标题分组: 同一标题下多张表合并为一个卡片组, 且与单表范围互不冲突", () => {
  const { headingScopes, headingScopeKey, isHeadingScope, tableScopes, scopeCards } = require("./src/tableScopes");
  const md = [
    "# 单词",
    "| 答案词 | 释义 | 评分 |",
    "| --- | --- | --- |",
    "| alpha | 甲 | 5 |",
    "",
    "| 单词 | 释义 | 评分 |",
    "| --- | --- | --- |",
    "| beta | 乙 | 2 |",
    "| gamma | 丙 | 0 |",
    "",
    "# 短语",
    "| 短语 | 释义 | 评分 |",
    "| --- | --- | --- |",
    "| in fact | 事实上 | 3 |",
  ].join("\n");
  const cards = parseDeck(md);
  const headings = headingScopes(cards);
  const tables = tableScopes(cards);
  assert.strictEqual(headings.length, 2);
  assert.deepStrictEqual(headings.map((h) => [h.key, h.label, h.count, h.tableCount]), [
    [headingScopeKey("单词"), "单词", 3, 2],
    [headingScopeKey("短语"), "短语", 1, 1],
  ]);
  assert.strictEqual(isHeadingScope(headings[0].key), true);
  assert.strictEqual(isHeadingScope(tables[0].key), false);
  assert.deepStrictEqual(scopeCards(cards, headings[0].key).map((c) => c.word), ["alpha", "beta", "gamma"]);
  assert.deepStrictEqual(scopeCards(cards, headings[1].key).map((c) => c.word), ["in fact"]);
  assert.deepStrictEqual(scopeCards(cards, tables[0].key).map((c) => c.word), ["alpha"]);
  assert.strictEqual(scopeCards(cards, null).length, 4);
});

test("控制栏顺序按钮: 在循环、智能与评分模式间切换图标与徽章", () => {
  const origDoc = global.document;
  const makeNode = (tag) => {
    const node = {
      tagName: tag.toUpperCase(),
      classes: new Set(),
      attrs: {},
      children: [],
      textContent: "",
      innerHTML: "",
      addClass(c) { c.split(/\s+/).filter(Boolean).forEach((x) => this.classes.add(x)); },
      toggleClass(c, on) { if (on) this.classes.add(c); else this.classes.delete(c); },
      setAttribute(k, v) {
        this.attrs[k] = v;
        if (k === "class") { this.classes = new Set(v.split(/\s+/).filter(Boolean)); }
      },
      addEventListener() {},
      remove() {
        if (this.parent) this.parent.children = this.parent.children.filter((c) => c !== this);
      },
      appendChild(child) { child.parent = this; this.children.push(child); return child; },
      prepend(child) { child.parent = this; this.children.unshift(child); return child; },
      createEl(t, opts = {}) {
        const child = makeNode(t);
        if (typeof opts === "string") child.addClass(opts);
        else {
          if (opts.cls) child.addClass(opts.cls);
          if (opts.text) child.textContent = opts.text;
          if (opts.attr) Object.assign(child.attrs, opts.attr);
        }
        return this.appendChild(child);
      },
      createDiv(opts) { return this.createEl("div", opts); },
      createSpan(opts) { return this.createEl("span", opts); },
      querySelectorAll(sel) {
        if (sel === ":scope > svg.mc-svg") return this.children.filter((c) => c.tagName === "SVG" && c.classes.has("mc-svg"));
        if (sel === ":scope > .mc-order-badge") return this.children.filter((c) => c.classes.has("mc-order-badge"));
        return [];
      },
    };
    return node;
  };
  global.document = { createElementNS: (_, tag) => makeNode(tag) };
  try {
    const { ControlBar } = require("./src/view/controls");
    const bar = new ControlBar(makeNode("div"), { order() {}, prev() {}, play() {}, next() {}, settings() {} });
    bar.setOrder("score5");
    assert.strictEqual(bar.orderBtn.classes.has("is-score"), true);
    assert.strictEqual(bar.orderBtn.classes.has("is-smart"), false);
    assert.strictEqual(bar.orderBtn.children.length, 1);
    assert.strictEqual(bar.orderBtn.children[0].textContent, "5");
    bar.setOrder("score3");
    assert.strictEqual(bar.orderBtn.children.length, 1);
    assert.strictEqual(bar.orderBtn.children[0].textContent, "3+");
    bar.setOrder("smart");
    assert.strictEqual(bar.orderBtn.classes.has("is-score"), false);
    assert.strictEqual(bar.orderBtn.classes.has("is-smart"), true);
    assert.strictEqual(bar.orderBtn.children.length, 1);
    assert.strictEqual(bar.orderBtn.children[0].tagName, "SVG");
    assert.strictEqual(bar.orderBtn.children[0].classes.has("mc-svg-smart"), true);
    bar.setOrder("loop");
    assert.strictEqual(bar.orderBtn.classes.has("is-smart"), false);
    assert.strictEqual(bar.orderBtn.children[0].classes.has("mc-svg-loop"), true);
    // 同值重复调用不重建节点
    const prevChild = bar.orderBtn.children[0];
    bar.setOrder("loop");
    assert.strictEqual(bar.orderBtn.children[0], prevChild);
  } finally {
    global.document = origDoc;
  }
});

test("评分写回后跳过自身 modify 的重复整篇读盘, 外部编辑仍正常重载", async () => {
  const Module = require("module");
  const originalLoad = Module._load;
  class TFile {}
  let CardView;
  try {
    Module._load = function (name) {
      if (name === "obsidian") return { ItemView: class {}, TFile, Notice: class {}, Platform: { isMobile: false } };
      return originalLoad.apply(this, arguments);
    };
    delete require.cache[require.resolve("./src/view/CardView")];
    CardView = require("./src/view/CardView").CardView;
  } finally {
    Module._load = originalLoad;
  }
  const file = Object.assign(new TFile(), { path: "a. language/02. word/demo.md", stat: { mtime: 1000 } });
  let disk = "| 单词 | 释义 | 评分 |\n| --- | --- | --- |\n| alpha | 甲 | 0 |\n";
  let reads = 0;
  let renders = 0;
  const card = parseDeck(disk)[0];
  const view = Object.assign(Object.create(CardView.prototype), {
    app: {
      vault: {
        getAbstractFileByPath: () => file,
        process: async (_f, fn) => { disk = fn(disk); file.stat.mtime = 2000; return disk; },
        read: async () => { reads++; return disk; },
      },
    },
    deckPath: file.path,
    tableKey: null,
    loadToken: 1,
    reloadSeq: 0,
    appliedSeq: 0,
    loading: false,
    deleting: false,
    closed: false,
    pendingScores: new Map([[card, 4]]),
    scoreSaveTimer: null,
    ownWriteHash: null,
    ownWriteMtime: 0,
    session: new StudySession().arrange([card], { order: "loop" }),
    store: { deck: () => ({ order: "loop" }) },
    render() { renders++; },
  });
  await view.flushScores();
  assert.strictEqual(view.ownWriteMtime, 2000);
  // 自身写盘后的 reload 直接按 mtime 跳过, 0 次 read
  await view.reload();
  assert.strictEqual(reads, 0);
  assert.strictEqual(renders, 0);
  // 外部编辑更新了 mtime 与内容: 正常读取并更新
  disk = disk.replace("甲", "甲2");
  file.stat.mtime = 3000;
  await view.reload();
  assert.strictEqual(reads, 1);
  assert.strictEqual(renders, 1);
  assert.strictEqual(view.session.cards[0].meaning, "甲2");
});

test("中英反面表 (中文 | 英文) 上卡: 上中文、下英文、保留例句/补充说明、按英文找录音", () => {
  const md = [
    "# 001–100",
    "| 中文 | 英文 | 例句 |",
    "| --- | --- | --- |",
    "| 你好/怎么啦？ | What's up? | Hey, what's up?<br>嘿, 最近怎么样？ |",
    "",
    "# 补充",
    "| 中文 | 英文 | 补充说明 |",
    "| --- | --- | --- |",
    "| 感觉 | Vibe | 举例：Good vibes only |",
  ].join("\n");
  assert.strictEqual(hasDeckCards(md, { path: "a. language/09. speaking/常用口语/a. 常用英语500句.md" }), true);
  assert.strictEqual(scanTables(md, { path: "a. language/09. speaking/常用口语/a. 常用英语500句.md" }).length, 2);
  const cards = parseDeck(md, { path: "a. language/09. speaking/常用口语/a. 常用英语500句.md" });
  assert.strictEqual(cards.length, 2);
  assert.strictEqual(cards[0].word, "你好/怎么啦？");
  assert.strictEqual(cards[0].meaning, "What's up?");
  assert.strictEqual(cards[0].zhEn, true);
  assert.strictEqual(cards[0].paired, true);
  assert.strictEqual(cards[0].audioText, "What's up?");
  assert.strictEqual(cards[0].sentences, "Hey, what's up?\n嘿, 最近怎么样？");
  assert.strictEqual(cards[1].word, "感觉");
  assert.strictEqual(cards[1].meaning, "Vibe");
  assert.strictEqual(cards[1].note, "举例：Good vibes only");
});

(async () => {
  const { AudioLibrary } = require("./src/audio");
  const card = parseDeck("| 中文 | 英文 |\n| --- | --- |\n| 你好/怎么啦？ | What's up? |\n")[0];
  const audioPath = "a. language/20. resource/09. speaking/常用口语/a. 常用英语500句/audio/chunk_what_s_up.mp3";
  const lib = new AudioLibrary({
    vault: {
      adapter: {
        exists: async () => true,
        list: async () => ({ files: [audioPath] }),
        getResourcePath: (p) => `app://${p}`,
      },
    },
  });
  const urls = await lib.urlsFor("a. language/09. speaking/常用口语/a. 常用英语500句.md", card);
  assert.deepStrictEqual(urls, [`app://${audioPath}`]);
})().catch((e) => { console.error("✗ 中英反面表录音查找\n ", e.message); process.exitCode = 1; });

test("中文第一列卡片: fit() 让上下中英文字号一致, 切回普通卡后清除内联字号", () => {
  const { CardFace } = require("./src/view/cardFace");
  const upper = { clientHeight: 260 };
  const wordEl = {
    isConnected: true,
    clientWidth: 340,
    parentElement: upper,
    ownerDocument: { defaultView: { getComputedStyle: () => ({ paddingTop: "36px", paddingBottom: "22px" }) } },
    style: {},
    hasClass: () => true,
    get scrollWidth() { return 200; },
    get scrollHeight() { return parseFloat(this.style.fontSize) * 3; },
  };
  const meaningEl = { style: {} };
  const face = {
    el: { clientWidth: 380 },
    wordEl,
    meaningEl,
    card: { zhEn: true, tableHeader: "中文" },
    placeRootMeanings() {},
  };
  CardFace.prototype.fit.call(face);
  assert.strictEqual(wordEl.style.fontSize, "15px");
  assert.strictEqual(meaningEl.style.fontSize, "15px");

  // 切回普通英文单词卡后, meaningEl 内联字号应清空
  face.card = { zhEn: false, tableHeader: "单词" };
  CardFace.prototype.fit.call(face);
  assert.strictEqual(meaningEl.style.fontSize, "");
  assert.strictEqual(wordEl.style.fontSize, "30px");
});

test("写作卡槽表与重复子标题: 同名二级标题按一级标题消歧且释义不标紫色首词", () => {
  const { hasDeckCards } = require("./src/parse");
  const { headingScopes, tableScopes, scanTableScopes, scopeCards } = require("./src/tableScopes");
  const md = [
    "# 动态图",
    "## Introduction",
    "| 图表类型 | 释义 |",
    "| :--- | :--- |",
    "| line chart | 线图 |",
    "# 静态图",
    "## Introduction",
    "| 图表类型 | 释义 |",
    "| :--- | :--- |",
    "| provided bar chart | 所给柱状图 |",
    "",
    "| 单词 | 释义 |",
    "| :--- | :--- |",
    "| depict | v. 描绘 |",
  ].join("\n");
  const opts = { path: "a. language/07. writing/01. 方法总论/小作文.md" };
  const cards = parseDeck(md, opts);
  assert.strictEqual(cards.length, 3);
  assert.strictEqual(cards[0].plainMeaning, true);
  assert.strictEqual(cards[1].plainMeaning, true);
  assert.strictEqual(cards[2].plainMeaning, false);
  const headings = headingScopes(cards);
  const tables = tableScopes(cards);
  assert.deepStrictEqual(headings.map((h) => h.label), ["动态图 · Introduction", "静态图 · Introduction"]);
  assert.deepStrictEqual(tables.map((t) => t.label), [
    "动态图 · Introduction",
    "静态图 · Introduction · 图表类型",
    "静态图 · Introduction · 单词",
  ]);
  assert.deepStrictEqual(scanTableScopes(md, opts), tables);
  assert.deepStrictEqual(scopeCards(cards, headings[0].key).map((c) => c.word), ["line chart"]);
  assert.deepStrictEqual(scopeCards(cards, headings[1].key).map((c) => c.word), ["provided bar chart", "depict"]);

  const real = path.join(vault, "07. writing/01. 方法总论/小作文.md");
  if (fs.existsSync(real)) {
    const content = fs.readFileSync(real, "utf8");
    assert.strictEqual(hasDeckCards(content, opts), true);
    const realCards = parseDeck(content, opts);
    assert.ok(realCards.length > 100);
    assert.ok(realCards.every((c) => c.plainMeaning && c.word && c.meaning));
    const realHeadings = headingScopes(realCards);
    assert.strictEqual(realHeadings.length, 16);
    assert.strictEqual(realHeadings[0].label, "动态图 · Introduction");
    assert.strictEqual(realHeadings[4].label, "静态图 · Introduction");
    assert.deepStrictEqual(scanTableScopes(content, opts), tableScopes(realCards));
  }
});

test("主卡音标: 单词卡展示音标, 无音标/对仗卡/语块模式隐藏, 悬停命中区包含音标", () => {
  const { CardFace } = require("./src/view/cardFace");
  const makeEl = () => {
    const classes = new Set();
    const el = {
      classes,
      children: [],
      text: "",
      innerHTML: "",
      style: {},
      scrollTop: 0,
      parentElement: { scrollTop: 0 },
      toggleClass(cls, on) { if (on) classes.add(cls); else classes.delete(cls); },
      addClass(cls) { classes.add(cls); },
      removeClass(...list) { for (const c of list) classes.delete(c); },
      hasClass(cls) { return classes.has(cls); },
      setText(t) { this.text = t; },
      empty() { this.text = ""; this.innerHTML = ""; this.children = []; },
      createSpan(opts) {
        const child = makeEl();
        if (typeof opts === "string") child.addClass(opts);
        else if (opts) {
          if (opts.cls) child.addClass(opts.cls);
          if (opts.text) child.setText(opts.text);
        }
        this.children.push(child);
        return child;
      },
      appendText(t) { this.text += t; },
      contains() { return false; },
    };
    return el;
  };
  const face = {
    el: makeEl(),
    scoreEl: makeEl(),
    wordEl: makeEl(),
    dividerEl: makeEl(),
    phoneticEl: makeEl(),
    annotationEl: makeEl(),
    meaningEl: makeEl(),
    examplesEl: makeEl(),
    exampleWordsEl: makeEl(),
    hintEl: makeEl(),
    topLine: "word",
    dismissPeek() {},
    schedulePeek() {},
  };

  CardFace.prototype.render.call(face, {
    word: "atmosphere",
    phonetic: "/ˈætməsfɪə(r)/ /ˈætməsfɪr/",
    meaning: "n. 大气层",
    paired: false,
    rootRanges: [],
  }, { dictation: false, review: false });
  assert.deepStrictEqual(face.phoneticEl.children.map((c) => c.text), ["/ˈætməsfɪə(r)/", "/ˈætməsfɪr/"]);
  assert.strictEqual(face.phoneticEl.hasClass("is-hidden"), false);
  assert.strictEqual(face.dividerEl.hasClass("has-phonetic"), true);

  // 无音标时隐藏并退回普通分隔线
  CardFace.prototype.render.call(face, {
    word: "take off",
    phonetic: "",
    meaning: "起飞",
    paired: false,
    rootRanges: [],
  }, { dictation: false, review: false });
  assert.deepStrictEqual(face.phoneticEl.children, []);
  assert.strictEqual(face.phoneticEl.hasClass("is-hidden"), true);
  assert.strictEqual(face.dividerEl.hasClass("has-phonetic"), false);

  // 第一行切到语块模式且有语块时隐藏音标
  face.topLine = "phrase";
  CardFace.prototype.render.call(face, {
    word: "jeopardise",
    phonetic: "/ˈdʒepədaɪz/",
    phrase: "seriously **jeopardise** the future",
    meaning: "v. 危及",
    paired: false,
    rootRanges: [],
  }, { dictation: false, review: false });
  assert.deepStrictEqual(face.phoneticEl.children, []);
  assert.strictEqual(face.phoneticEl.hasClass("is-hidden"), true);
  assert.strictEqual(face.dividerEl.hasClass("has-phonetic"), false);

  // 关闭「显示音标」开关时隐藏并退回普通分隔线
  face.topLine = "word";
  CardFace.prototype.setShowPhonetic.call(face, false);
  CardFace.prototype.render.call(face, {
    word: "atmosphere",
    phonetic: "/ˈætməsfɪə(r)/",
    meaning: "n. 大气层",
    paired: false,
    rootRanges: [],
  }, { dictation: false, review: false });
  assert.deepStrictEqual(face.phoneticEl.children, []);
  assert.strictEqual(face.phoneticEl.hasClass("is-hidden"), true);
  assert.strictEqual(face.dividerEl.hasClass("has-phonetic"), false);

  // 悬停触发区包含 .mc-phonetic
  assert.strictEqual(CardFace.prototype.inTrigger.call(face, { closest: (sel) => sel === ".mc-phonetic" }), true);
});

test("删卡片同步取消正文所有对应高亮, 嵌套与特殊注释互不误伤", () => {
  const path = "a. language/06. reading/06. 研究报道/How to make wise decisions.md";
  const doc = [
    "# 原文",
    "",
    "Recent ==examining== and ==examined== studies show <u>==given==</u> the right ==context==. Situations <u>require</u> us <u>to</u> act, and ==extra==<!--para: more--> stays.",
    "",
    "# 题目",
    "",
    "Do not touch ==examine== in questions.",
    "",
    "# 语块",
    "",
    "| 修饰 | 释义 | 语块 | 评分 |",
    "| --- | --- | --- | --- |",
    "| given ... | 考虑到 | **given** the right context | 1 |",
    "",
    "| 句型 | 释义 | 语块 | 评分 |",
    "| --- | --- | --- | --- |",
    "| require AAA to do BBB | 要求 AAA 做 BBB | Situations **require** us **to** act | 1 |",
    "",
    "| 待整理 | 释义 | 语块 | 评分 |",
    "| --- | --- | --- | --- |",
    "| right context |  |  | 1 |",
    "",
    "# 单词",
    "",
    "| 单词 | 音标 | 释义 | 评分 |",
    "| --- | --- | --- | --- |",
    "| examine | /ɪɡˈzæmɪn/ | vt. 考察 | 1 |",
    "| given | /ˈɡɪvn/ | prep. 考虑到 | 1 |",
  ].join("\n");

  // 1. 删单词卡 examine → 取消正文 examining 和 examined 两处高亮, 但保留 # 题目 里的 ==examine== 和 para 注释
  const cards1 = parseDeck(doc, { path });
  const examineCard = cards1.find(c => c.word === "examine");
  const meta1 = { removedHighlights: 0 };
  const after1 = removeCardRow(doc, examineCard, cards1, { path, meta: meta1 });
  assert.strictEqual(meta1.removedHighlights, 2);
  assert.ok(after1.includes("Recent examining and examined studies"));
  assert.ok(after1.includes("==extra==<!--para: more-->"));
  assert.ok(after1.includes("Do not touch ==examine== in questions."));
  assert.ok(!after1.includes("| examine |"));

  // 2. 删嵌套单词卡 given → 只拆 ==given==, 保留外层 <u>given</u>
  const cards2 = parseDeck(after1, { path });
  const givenWordCard = cards2.find(c => c.word === "given" && c.tableHeader === "单词");
  const after2 = removeCardRow(after1, givenWordCard, cards2, { path });
  assert.ok(after2.includes("<u>given</u> the right ==context=="));

  // 3. 删短语卡 given ... → 拆掉 <u>given</u>
  const cards3 = parseDeck(after2, { path });
  const givenPhraseCard = cards3.find(c => c.word === "given ...");
  const after3 = removeCardRow(after2, givenPhraseCard, cards3, { path });
  assert.ok(after3.includes("show given the right ==context=="));

  // 4. 删分段句型卡 require AAA to do BBB → 同时拆掉 <u>require</u> 和 <u>to</u>
  const cards4 = parseDeck(after3, { path });
  const reqCard = cards4.find(c => c.word === "require AAA to do BBB");
  const after4 = removeCardRow(after3, reqCard, cards4, { path });
  assert.ok(after4.includes("Situations require us to act"));

  // 5. 删掉「待整理」表最后一条卡 → 连带移除空「待整理」表
  const cards5 = parseDeck(after4, { path });
  const todoCard = cards5.find(c => c.tableHeader === "待整理");
  const after5 = removeCardRow(after4, todoCard, cards5, { path });
  assert.ok(!after5.includes("| 待整理 |"));
});

test("多篇文章合集: 键编解码、改名迁移、打通排序、按文章范围与书签", () => {
  const {
    normalizeDeckPaths, encodeDeckKey, decodeDeckKey, renameDeckKey, deckDisplayTitle, fileScopes, fileScopeKey,
  } = require("./src/multiDeck");
  const { scopeCards } = require("./src/tableScopes");
  const { makeBookmark, restorePosition } = require("./src/progress");
  const { AudioLibrary } = require("./src/audio");
  const { PrefsStore } = require("./src/store");

  const pA = "a. language/06. reading/Passage A.md";
  const pB = "a. language/06. reading/Passage B.md";
  const pC = "a. language/06. reading/Passage C.md";

  // 1. 路径归一化与键编解码 (顺序无关、单篇向后兼容)
  assert.deepStrictEqual(normalizeDeckPaths([pA, pB, pA]), [pA, pB]);
  assert.strictEqual(encodeDeckKey([pA]), pA);
  assert.strictEqual(encodeDeckKey([pA, pB]), encodeDeckKey([pB, pA]));
  assert.deepStrictEqual(decodeDeckKey(encodeDeckKey([pB, pA])), [pA, pB]);
  assert.strictEqual(deckDisplayTitle([pA]), "Passage A");
  assert.strictEqual(deckDisplayTitle([pA, pB]), "合集");

  // 2. 改名迁移 (同时覆盖 PrefsStore 的 decks / lastDeck / recent)
  const keyAB = encodeDeckKey([pA, pB]);
  const keyAC = encodeDeckKey([pA, pC]);
  assert.strictEqual(renameDeckKey(keyAB, pB, pC), keyAC);
  const store = new PrefsStore({ saveData: () => {} }, {
    prefsVersion: 2,
    lastDeck: keyAB,
    recent: [keyAB, pB],
    decks: { [keyAB]: { order: "score4", progress: 3 } },
  });
  store.rename(pB, pC);
  assert.strictEqual(store.lastDeck, keyAC);
  assert.deepStrictEqual(store.recent, [keyAC, pC]);
  assert.strictEqual(store.deck(keyAC).order, "score4");
  assert.strictEqual(store.deck(keyAC).progress, 3);
  clearTimeout(store.timer);

  // 3. 多篇合并按大类 (单词与单词合并、语块与语块合并) 排序 + 按文章筛选 + 同名词跨文章书签
  const mdA = [
    "| 对象 | 释义 | 语块 | 评分 |",
    "| --- | --- | --- | --- |",
    "| chunkA | 块A | a **chunkA** | 2 |",
    "",
    "| 单词 | 释义 | 评分 |",
    "| --- | --- | --- |",
    "| alpha | 甲 | 2 |",
    "| shared | 共A | 5 |",
  ].join("\n");
  const mdB = [
    "| 动作 | 释义 | 语块 | 评分 |",
    "| --- | --- | --- | --- |",
    "| chunkB | 块B | **chunkB** it | 5 |",
    "",
    "| 单词 | 释义 | 评分 |",
    "| --- | --- | --- |",
    "| beta | 乙 | 5 |",
    "| shared | 共B | 3 |",
  ].join("\n");
  const cardsA = parseDeck(mdA, { path: pA }).map((c) => Object.assign(c, { sourcePath: pA }));
  const cardsB = parseDeck(mdB, { path: pB }).map((c) => Object.assign(c, { sourcePath: pB }));
  const all = [...cardsA, ...cardsB];

  // groupByKind 循环播放: 语块和语块合并、单词和单词合并
  const { deck: loopDeck } = arrangeDeck(all, { order: "loop", groupByKind: true });
  assert.deepStrictEqual(
    loopDeck.map((c) => c.word),
    ["chunkA", "chunkB", "alpha", "shared", "beta", "shared"],
  );

  // groupByKind 智能排序: 语块组内 5→0, 单词组内 5→0, 两者不混排
  const { deck: smartDeck } = arrangeDeck(all, { order: "smart", groupByKind: true });
  assert.deepStrictEqual(
    smartDeck.map((c) => `${c.word}:${c.score}:${c.sourcePath === pA ? "A" : "B"}`),
    ["chunkB:5:B", "chunkA:2:A", "shared:5:A", "beta:5:B", "shared:3:B", "alpha:2:A"],
  );

  // 评分筛选: 4 分及以上, 同样语块归语块、单词归单词
  const { deck: score4Deck } = arrangeDeck(all, { order: "score4", groupByKind: true });
  assert.deepStrictEqual(score4Deck.map((c) => c.word), ["chunkB", "shared", "beta"]);

  // 按文章分组与筛选
  const scopes = fileScopes(all);
  assert.strictEqual(scopes.length, 2);
  assert.strictEqual(scopes[0].label, "Passage A");
  assert.strictEqual(scopes[0].count, 3);
  const onlyB = scopeCards(all, fileScopeKey(pB));
  assert.deepStrictEqual(onlyB.map((c) => c.word), ["chunkB", "beta", "shared"]);

  // 书签精确区分不同文章里的同名单词 shared
  const sess = new StudySession();
  sess.arrange(all, { order: "smart", groupByKind: true });
  sess.index = sess.deck.findIndex((c) => c.word === "shared" && c.sourcePath === pB);
  const bm = makeBookmark(sess);
  assert.strictEqual(bm.sourcePath, pB);
  const sess2 = new StudySession();
  sess2.arrange(all, { order: "loop" });
  const restored = restorePosition(sess2, bm, 0);
  assert.strictEqual(sess2.deck[restored].sourcePath, pB);
  assert.strictEqual(sess2.deck[restored].meaning, "共B");

  // 音频目录按 card.sourcePath 解析到各自文章的镜像目录
  const audioLib = new AudioLibrary({});
  assert.deepStrictEqual(
    audioLib.directoriesFor("", cardsB[0]),
    ["a. language/20. resource/06. reading/Passage B/audio"],
  );

  // 合并标题实时统计单词与语块数
  const { countCardKinds, formatMergeTitle } = require("./src/multiDeck");
  const mixedMd = [
    "| 对象 | 释义 | 语块 | 评分 |",
    "| --- | --- | --- | --- |",
    "| study | 研究 | a **study** | 1 |",
    "",
    "| 动作 | 释义 | 语块 | 评分 |",
    "| --- | --- | --- | --- |",
    "| carry out | 执行 | **carry out** a test | 1 |",
    "",
    "| 单词 | 释义 | 评分 |",
    "| --- | --- | --- |",
    "| examine | 考察 | 1 |",
  ].join("\n");
  const mixedCounts = countCardKinds(parseDeck(mixedMd, { path: pA }));
  assert.deepStrictEqual(mixedCounts, { words: 1, chunks: 2, total: 3 });
  assert.strictEqual(formatMergeTitle(mixedCounts), "合并文章 (1 词 · 2 语块)");

  // 多篇合集去重: 同大类同名单词只保留一张 (高分优先, 同分保留首次出现, 大小写不敏感, 单词与语块不互相吞并)
  const { dedupeCards } = require("./src/multiDeck");
  const dedupedAB = dedupeCards(all);
  assert.deepStrictEqual(
    dedupedAB.map((c) => `${c.word}:${c.score}:${c.sourcePath === pA ? "A" : "B"}`),
    ["chunkA:2:A", "alpha:2:A", "shared:5:A", "chunkB:5:B", "beta:5:B"],
  );
  // 后出现的重复词评分更高时, 替换到首次出现位置并保留高分项
  const mdLow = "| 单词 | 释义 | 评分 |\n| --- | --- | --- |\n| Shared | 共低 | 1 |\n| unique | 独 | 2 |";
  const mdHigh = "| 单词 | 释义 | 评分 |\n| --- | --- | --- |\n| shared | 共高 | 4 |\n\n| 对象 | 释义 | 语块 | 评分 |\n| --- | --- | --- | --- |\n| shared | 块 | a **shared** | 1 |";
  const lowCards = parseDeck(mdLow, { path: pA }).map((c) => Object.assign(c, { sourcePath: pA }));
  const highCards = parseDeck(mdHigh, { path: pB }).map((c) => Object.assign(c, { sourcePath: pB }));
  const dedupedLH = dedupeCards([...lowCards, ...highCards]);
  assert.deepStrictEqual(
    dedupedLH.map((c) => `${c.word}:${c.score}:${c.sourcePath === pA ? "A" : "B"}`),
    ["shared:4:B", "unique:2:A", "shared:1:B"],
  );
  assert.deepStrictEqual(countCardKinds(dedupedLH), { words: 2, chunks: 1, total: 3 });
});

console.log(process.exitCode ? `有失败, 通过 ${passed} 项` : `全部通过 ${passed} 项`);
