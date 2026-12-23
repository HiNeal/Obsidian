// 纯函数单元测试：node test.js
// 这些函数不碰 DOM，却是最容易藏隐蔽 bug 的地方（slug 归一化、设置解析）。
const Module = require("module");

// main.js 顶部 require("obsidian")，在 node 里跑需要一个最小桩。
const obsidianStub = {
  MarkdownView: class {},
  TFile: class {},
  Platform: { isMobile: false },
  Plugin: class { },
  PluginSettingTab: class { },
  Setting: class { },
  Notice: class { },
  setIcon: () => {},
};
const originalLoad = Module._load;
Module._load = function (request) {
  if (request === "obsidian") return obsidianStub;
  return originalLoad.apply(this, arguments);
};

const {
  extractTargetWord, toSlug, parseCsvList, serializeCsvList,
  parseGroupedText, serializeGroupedText,
  parseListText,
  DEFAULT_SETTINGS, AUDIO_COLUMN_TYPES, pairChunkColumnWithWord,
  VAULT_PREFIX, AUDIO_ROOT,
  readingNotePath, senseContext, chunkMatchesContext, parseTables, parseSlotTables,
  readingSenseMatches, bindReadingSenses, sourceHighlights, appendMeaningInline,
  libraryKind, morphemeSegments,
  definitionOnly, hoverElement, contextCardColumn, sortTableByScore, locateScoreRow, rewriteScoreLine, isScoreMeaningCell, scoreDeltaForPoint, TableScoreEditMethods, mutationHasExternalDomChange, vocabPlan, markTable,
} = require("./main.js").__test__;
const { nearestSense, parseSenseId, parseEnglishSenseId, englishSenseTarget } = require("./main.js").__test__;

let passed = 0;
const failures = [];

function check(name, actual, expected) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a === e) { passed++; return; }
  failures.push(`  ✗ ${name}\n      期望: ${e}\n      实际: ${a}`);
}

// Context cards belong to word / phrase libraries; grammar keeps its examples.
check("单词表意群进入卡片", contextCardColumn(["单词", "释义", "意群", "拆解"], "02. word/example.md"), 2);
check("短语表意群直接显示不进卡片", contextCardColumn(["短语", "释义", "意群"], "03. phrase/example.md"), -1);
check("未整理短语意群直接显示不进卡片", contextCardColumn(["短语", "释义", "意群"], "03. phrase/未整理短语.md"), -1);
check("兼容意群在首列与库内父目录", contextCardColumn(["意群", "单词", "释义"], "a. language/02. word/example.md"), 0);
check("兼容旧词表的短语列", contextCardColumn(["单词", "短语", "释义"], "02. word/example.md"), 1);
check("不隐藏语法表意群", contextCardColumn(["语法词条", "意群", "释义"], "04. grammer/example.md"), -1);
check("文章单词表意群同词表进入卡片", contextCardColumn(["单词", "释义", "意群"], "06. reading/example.md"), 2);
check("文章短语表意群同短语库直接显示", contextCardColumn(["短语", "释义", "意群"], "06. reading/example.md"), -1);
check("不把词头当成意群", contextCardColumn(["短语", "释义"], "03. phrase/example.md"), -1);
check("无独立释义列时保持旧显示", contextCardColumn(["单词", "短语", "拆解"], "02. word/example.md"), -1);

// Mobile shows the current row's definition, without IPA, anchors or English.
check("手机释义跳过音标和后续拆解", definitionOnly('/wɜːd/<br><br>n. 词; 话语<br>v. 措辞<br><br>记忆锚点<br><br>n. a unit of language'), 'n. 词; 话语<br>v. 措辞');
check("无音标时保留首段释义", definitionOnly('n. 地图<br><br>记忆锚点'), 'n. 地图');
check("兼容释义后的音标", definitionOnly('n. 小艇<br><br>/bəʊt/'), 'n. 小艇');
check("空释义不借用其他词条", definitionOnly(''), '');
check("只有音标时不冒充释义", definitionOnly('/wɜːd/'), '');
check("兼容大小写与自闭合换行", definitionOnly('/wɜːd/<BR /><BR />n. 词'), 'n. 词');

// ---- toSlug：文件名归一化 ----
check("小写化并下划线", toSlug("Life Jacket"), "life_jacket");
check("剥离 Markdown 记号", toSlug("**rough**"), "rough");
check("撇号转下划线", toSlug("don't"), "don_t");
check("折叠连续下划线", toSlug("a   b"), "a_b");
check("去掉首尾下划线", toSlug(" _word_ "), "word");
check("空输入", toSlug(""), "");
check("重音折叠 é→e", toSlug("sauté diced onions"), "saute_diced_onions");
check("重音折叠 ñ→n", toSlug("el niño phenomenon"), "el_nino_phenomenon");
check("连字符保留", toSlug("co-founder"), "co-founder");
check("连字符不生成多余下划线", toSlug("multiple-choice questions"), "multiple-choice_questions");

// ---- extractTargetWord：词头提取 ----
{
  const cell = (html) => ({ innerHTML: html, textContent: html,
    cloneNode: () => ({ innerHTML: html, textContent: html, querySelectorAll: () => [] }) });
  check("普通词头", extractTargetWord(cell("**instructor**<br><br>n. 教练")), "instructor");
  // 中文括注是词形说明，不能拼进词头，否则会去找 dinghies_dinghy.mp3 这种不存在的文件
  check("丢弃单数括注", extractTargetWord(cell("**dinghies** (单数 dinghy)<br><br>n. 小艇")), "dinghies");
  check("丢弃原形括注", extractTargetWord(cell("**cleansed** (原形 cleanse)<br><br>v. 清洁")), "cleansed");
  check("多词短语", extractTargetWord(cell("travel expenses<br><br>phr. 差旅费")), "travel expenses");
  check("丢弃英文括注", extractTargetWord(cell("**expenses** (travel expenses)<br><br>n. 开支")), "expenses");
  check("丢弃复数括注", extractTargetWord(cell("fungus (复数 fungi)<br><br>n. 真菌")), "fungus");
  check("释义不混入词头", extractTargetWord(cell("café<br><br>n. 咖啡馆")), "café");
}

// ---- 耳机在拆解/短语列时仍从单词列取词头并组成连播队列 ----
{
  const PluginClass = require("./main.js").TableSound;
  const plugin = new PluginClass();
  const cell = (html) => ({ innerHTML: html, textContent: html,
    cloneNode: () => ({ innerHTML: html, textContent: html, querySelectorAll: () => [] }) });
  const root = `${VAULT_PREFIX}${AUDIO_ROOT}/02. word/test/audio`;
  const wordPath = `${root}/helpful.mp3`;
  const chunkPath = `${root}/chunk_a_helpful_person.mp3`;
  const files = new Set([wordPath, chunkPath, `${root}/help,_-ful.mp3`]);
  plugin.app = {
    workspace: { getActiveFile: () => ({ path: `${VAULT_PREFIX}02. word/test.md` }) },
    vault: { getAbstractFileByPath: (path) => files.has(path) ? { path } : null },
  };
  const wordCell = cell("**helpful**<br><br>/ˈhelpfəl/<br><br>adj. 有帮助的");
  const chunkCell = cell("a <strong>helpful</strong> person");
  const decompositionCell = cell("help(词: 帮助), -ful(充满…的)<br>给人帮助");
  const context = { wordCell, chunkCell };
  check("拆解耳机标签使用单词词头",
    plugin.resolveAudioMetadataForCell(decompositionCell, "word", context).label, "helpful");
  check("拆解耳机先单词后短语，忽略同名拆解音频",
    plugin.resolveAudioForCell(decompositionCell, "word", context).paths, [wordPath, chunkPath]);
  check("双列表短语耳机也先单词后短语",
    plugin.resolveAudioForCell(chunkCell, "word", context).paths, [wordPath, chunkPath]);
  check("无配对单词格仍可直接播放词头",
    plugin.resolveAudioForCell(wordCell, "word", null).paths, [wordPath]);
  files.delete(wordPath);
  check("单词音频缺失时仍播放可用短语",
    plugin.resolveAudioForCell(decompositionCell, "word", context).paths, [chunkPath]);
  check("空单词格不误播拆解里的词根",
    plugin.resolveAudioForCell(decompositionCell, "word", { wordCell: cell(""), chunkCell }), null);

  // Real DOM cells have closest(); ordinary vocabulary tables must never infer
  // a listening source from an empty or unrelated preceding heading.
  files.add(wordPath);
  const inTable = (html, title = "") => {
    const table = { tagName: "TABLE", closest: () => root };
    const root = { querySelectorAll: () => title ? [{ tagName: "H1", textContent: title }, table] : [table] };
    return { ...cell(html), closest: () => table };
  };
  const vocabularyFile = { path: `${VAULT_PREFIX}02. word/test.md` };
  for (const title of ["", "02. 咨询办理/Accommodation Options"]) {
    const word = inTable("helpful", title);
    check(`普通词库不被分节标题重定向到听力目录: ${title || "无标题"}`,
      plugin.resolveAudioForCell(word, "word", { wordCell: word, chunkCell, file: vocabularyFile }).paths,
      [wordPath, chunkPath]);
  }
  const listeningWord = `${AUDIO_ROOT}/05. listening/02. Part One/Accommodation Options/audio/helpful.mp3`;
  const listeningChunk = `${AUDIO_ROOT}/05. listening/02. Part One/Accommodation Options/audio/chunk_a_helpful_person.mp3`;
  files.add(listeningWord);
  files.add(listeningChunk);
  const listeningCell = inTable("helpful", "02. Part One/Accommodation Options");
  check("听力集中词库仍按真实篇章分节定位原声目录",
    plugin.resolveAudioForCell(listeningCell, "word", {
      wordCell: listeningCell, chunkCell, file: { path: "02. word/m. 剑雅听力真题/音义词块.md" }
    }).paths, [listeningWord, listeningChunk]);
  const { sectionSourceOf } = require("./src/shared/notes");
  check("无标题表格不生成空的听力文章路径", sectionSourceOf(inTable("helpful")), "");
  const { extractTargetSentence } = require("./src/audio/extract");
  check("短语内加粗不拆开连字符词", extractTargetSentence(cell("a market-<strong>oriented</strong> economy")), "a market-oriented economy");
  check("短语内加粗不添加连字符前空格", extractTargetSentence(cell("an <strong>eco</strong>-friendly policy")), "an eco-friendly policy");

  // 短语表音频解析：短语表中第一列短语的音频文件使用 chunk_${slug}.mp3
  const phraseRoot = `${AUDIO_ROOT}/03. phrase/a. 剑雅通用短语/02-动作/audio`;
  const goForPath = `${phraseRoot}/chunk_go_for.mp3`;
  const meetDemandsPath = `${phraseRoot}/chunk_meet_someone_s_demands.mp3`;
  files.add(goForPath);
  files.add(meetDemandsPath);
  const phraseFile = { path: "03. phrase/a. 剑雅通用短语/02-动作.md" };
  const goForCell = cell("go for ...");
  check("短语表查找以 chunk_ 开头的短语音频",
    plugin.resolveAudioForCell(goForCell, "word", { wordCell: goForCell, file: phraseFile }).paths,
    [goForPath]);
  const meetCell = cell("meet ...'s demands");
  check("短语表带 ...'s 占位符匹配 someone_s 音频",
    plugin.resolveAudioForCell(meetCell, "word", { wordCell: meetCell, file: phraseFile }).paths,
    [meetDemandsPath]);
}

// ---- 设置文本序列化：往返一致 ----
check("逗号列表解析", parseCsvList("单词, 词汇 , 核心词"), ["单词", "词汇", "核心词"]);
check("逗号列表兼容中文逗号", parseCsvList("单词，词汇"), ["单词", "词汇"]);
check("逗号列表跳过空项", parseCsvList("a,,  ,b"), ["a", "b"]);
check("逗号列表往返", parseCsvList(serializeCsvList(["a", "b"])), ["a", "b"]);

// ---- 分组列名配置：类型 -> 名称数组 ----
check("分组解析", parseGroupedText("word: 单词, 词汇\nchunk: 短语"),
  { word: ["单词", "词汇"], chunk: ["短语"] });
check("分组忽略未知类型", parseGroupedText("word: 单词\n乱写: x\nnope: y"), { word: ["单词"] });
check("分组往返",
  parseGroupedText(serializeGroupedText(DEFAULT_SETTINGS.audioColumns)),
  DEFAULT_SETTINGS.audioColumns);
check("分组覆盖全部类型",
  Object.keys(DEFAULT_SETTINGS.audioColumns).sort(),
  [...AUDIO_COLUMN_TYPES].sort());
{
  // 反向索引不应出现同名列归属两个类型的情况。
  const seen = new Map();
  const dupes = [];
  for (const type of AUDIO_COLUMN_TYPES) {
    for (const name of DEFAULT_SETTINGS.audioColumns[type]) {
      if (seen.has(name)) dupes.push(name);
      seen.set(name, type);
    }
  }
  check("列名无跨类型重复", dupes, []);
  check("列名总数", seen.size, 39);
}

check("列表跳过空行", parseListText("a\n\n  b  \n"), ["a", "b"]);

// ---- 默认设置的形状 ----
check("揭示模式固定为悬停", Object.hasOwn(DEFAULT_SETTINGS, "revealMode"), false);
check("展示释义开关已移除", Object.hasOwn(DEFAULT_SETTINGS, "showMeaning"), false);
check("旧的单词表第二列选项已移除", "secondColumn" in DEFAULT_SETTINGS, false);
check("顺序播放条目间隔已移出设置", Object.hasOwn(DEFAULT_SETTINGS, "clipGapMs"), false);
check("音频根目录常量", AUDIO_ROOT, "20. resource");
check("库内路径前缀常量", VAULT_PREFIX, "a. language/");
// 这四项已固化为代码常量，不该再回流成可编辑设置
for (const key of ["legacyAudioRoots", "vaultPrefix", "audioRoot", "listeningPathPrefix",
                   "strictAudioMatch", "logMatchTier"]) {
  check(`${key} 已移出设置`, Object.hasOwn(DEFAULT_SETTINGS, key), false);
}

// 短语列不再自带耳机，其原声接在单词列之后连播；配对只看音频类型，不看表头字面。
check("词汇表 单词|短语|拆解", pairChunkColumnWithWord(["word", "chunk", null]),
      { wordColIndex: 0, chunkColIndex: 1 });
check("听力表 短语|音义词块", pairChunkColumnWithWord(["chunk", "word"]),
      { wordColIndex: 1, chunkColIndex: 0 });
check("无单词列时短语保留耳机", pairChunkColumnWithWord(["chunk", null]),
      { wordColIndex: -1, chunkColIndex: -1 });
check("无短语列不受影响", pairChunkColumnWithWord(["word", "phonetic"]),
      { wordColIndex: 0, chunkColIndex: -1 });

// 释义遮罩已整体移除（改由 highlight-decompose 的悬浮卡片显示），配置里不该再有遮罩项。
for (const key of ["maskColumns", "maskGap", "maskModes", "maskAllVisibleLeaves"]) {
  check(`${key} 已移出设置`, Object.hasOwn(DEFAULT_SETTINGS, key), false);
}

// 阅读语境直接来自当前行中文释义里的 ==...==, 不依赖插件 JSON。
{
  const PluginClass = require("./main.js");
  const path = "06. reading/example.md";
  const entry = { path, word: "figure", chunk: "was a major figure in American art" };
  const meaning = "n. 数字(数码, 金额); 身材(人影, 塑像); ==人物==<br>v. 认为; 描绘";
  check("阅读路径兼容库内父目录", readingNotePath("a. language/" + path), path);
  check("阅读练习路径", readingNotePath("a. language/10. practice/reading/example.md"), "10. practice/reading/example.md");
  check("非阅读目录不启用", readingNotePath("02. word/example.md"), "");
  check("短语忽略高亮、标点和大小写", senseContext("A **major** figure, in art"), "a major figure in art");
  check("原句中完整短语匹配", chunkMatchesContext(entry, "She was a major figure in American art."), true);
  check("其他句子不套用短语", chunkMatchesContext(entry, "He drew a figure."), false);
  check("匹配以单词为边界", chunkMatchesContext({ chunk: "art" }, "cart"), false);
  const plugin = new PluginClass();
  plugin.fileEntries = new Map([[path, [
    { ...entry, decomp: meaning, keys: new Set(["figure", "figures"]) },
    { ...entry, chunk: "a reclining figure", decomp: "n. 身材(人影, ==塑像==); 人物", keys: new Set(["figure", "figures"]) },
  ]]]);
  check("原文同词多行按所在句选行", plugin.lookup("figures", path, "I see a reclining figure here.").chunk, "a reclining figure");
  check("原文词头还原兼容", plugin.lookup("figures", path, "She was a major figure in American art.").chunk, entry.chunk);
  check("不跨笔记查卡片", plugin.lookup("figure", "06. reading/other.md"), null);

  class Element {
    constructor(tag = "div", options = {}) { this.tag = tag; this.cls = options.cls; this.children = []; this.attributes = {}; if (options.text) this.children.push(options.text); }
    createDiv(options) { return this.createEl("div", options); }
    createEl(tag, options) { const child = new Element(tag, options); this.children.push(child); return child; }
    appendText(text) { this.children.push(text); }
    setAttribute(key, value) { this.attributes[key] = value; }
    get textContent() { return this.children.map(c => typeof c === "string" ? c : c.textContent).join(""); }
  }
  {
    const originalElement = global.Element;
    global.Element = Element;
    try {
      const target = new Element("mark"), row = new Element("tr");
      let inTable = true, inTooltip = false;
      target.closest = selector => selector === ".hd-tooltip" ? (inTooltip ? {} : null)
        : selector === "tr.hd-row" ? (inTable ? row : null)
        : selector === "mark, .cm-highlight" ? target : null;
      check("进阶词头的高亮仍使用当前行卡片", hoverElement(target) === row, true);
      inTable = false;
      check("正文高亮仍使用当前文章的卡片", hoverElement(target) === target, true);
      inTable = true;
      inTooltip = true;
      check("卡片内高亮不触发另一张卡片", hoverElement(target), null);
    } finally {
      if (originalElement === undefined) delete global.Element;
      else global.Element = originalElement;
    }
  }
  {
    const marked = (root, tag) => root.children.flatMap(child => typeof child === "string" ? []
      : [...(child.tag === tag ? [child.textContent] : []), ...marked(child, tag)]);
    const definition = "n. ==数字==, 数码; **==人物==**; ==**塑像**==";
    plugin.tip = new Element();
    plugin.renderMeaning(definition);
    check("单词卡片保留全部阅读考过的译词", marked(plugin.tip, "mark"), ["数字", "人物", "塑像"]);
    check("释义高亮不显示 Markdown 标记", plugin.tip.textContent, "n. 数字, 数码; 人物; 塑像");
    check("释义高亮保留用户的嵌套加粗", marked(plugin.tip, "strong"), ["人物", "塑像"]);
    const mobile = new Element();
    appendMeaningInline(mobile, definition);
    check("移动端释义保留同一组阅读高亮", marked(mobile, "mark"), ["数字", "人物", "塑像"]);
    plugin.tip = new Element();
    plugin.renderMeaning(definition, { word: "figure", gloss: "zh#n99" });
    check("阅读编号无效时不回退累计高亮", marked(plugin.tip, "mark"), []);
    plugin.tip = new Element();
    plugin.renderMeaning(definition, { word: "figure", gloss: "en#n1" });
    check("阅读英文义项不附带中文累计高亮", marked(plugin.tip, "mark"), []);
    plugin.tip = new Element();
    plugin.renderMeaning(definition, null, false);
    check("文章无语境义或主词条参见其他词时不附带累计高亮", marked(plugin.tip, "mark"), []);
    check("文章隐藏累计高亮仍保留加粗", marked(plugin.tip, "strong"), ["人物", "塑像"]);
    plugin.tip = new Element();
    plugin.renderMeaning("n. 数字(数码); ==人物==<br>v. 认为", null, "context");
    check("文章原文卡片高亮本篇语境义项", marked(plugin.tip, "mark"), ["人物"]);
    plugin.tip = new Element();
    plugin.renderMeaning("n. 数字, 数码; 人物");
    check("未标注的释义不会自动扩展高亮", marked(plugin.tip, "mark"), []);
    const { senseLeadRanges, frontContextSense } = require("./src/hd/reading");
    check("最佳释义所在词性行提到最前并保持加粗", frontContextSense("n. 数字(数码); **人物**<br>v. 认为"), "n. **人物**; 数字(数码)<br>v. 认为");
    check("最佳释义已在行首时顺序不变", frontContextSense("n. **理解, 解释**; 演绎<br>v. 表演"), "n. **理解, 解释**; 演绎<br>v. 表演");
    check("最佳释义在中间行时其余词性行按原序", frontContextSense("n. 甲<br>v. 乙; **丙**; 丁<br>adj. 戊"), "v. **丙**; 乙; 丁<br>n. 甲<br>adj. 戊");
    check("旧写法 ==...== 同样排到最前并改为加粗", frontContextSense("n. 甲; ==乙=="), "n. **乙**; 甲");
    check("最佳释义连同括号补充整个义项一起前移", frontContextSense("n. 银行存款; **定金**(押金, 竞选保证金); 沉积物(矿床); 放置<br>v. 放下"), "n. **定金**(押金, 竞选保证金); 银行存款; 沉积物(矿床); 放置<br>v. 放下");
    check("第三个词性的第二个义项: 整行提前, 其余词性按原序", frontContextSense("n. 甲; 乙<br>v. 丙; 丁<br>adj. 戊; **己**(补充); 庚"), "adj. **己**(补充); 戊; 庚<br>n. 甲; 乙<br>v. 丙; 丁");
    check("无最佳释义标记时释义原样返回", frontContextSense("n. 甲; 乙"), "n. 甲; 乙");
    const leads = (s) => senseLeadRanges(s, true).map(([a, b]) => s.slice(a, b));
    check("单义项多译法高亮第一个中文语义", leads("n. 岩石圈, 岩石层"), ["岩石圈"]);
    check("单义项单译法高亮唯一中文语义", leads("n. 氧化物"), ["氧化物"]);
    check("多义项分别高亮各方向第一个中文语义", leads("v. 掩埋; (秘密等)隐藏, 埋藏"), ["掩埋", "(秘密等)隐藏"]);
    check("comb. 词性前缀不计入首义项高亮", leads("comb. 表示“水”, 液态"), ["表示“水”"]);
    const spansByCls = (root, cls) => root.children.flatMap(child => typeof child === "string" ? []
      : [...(child.cls === cls ? [child.textContent] : []), ...spansByCls(child, cls)]);
    plugin.tip = new Element();
    plugin.renderMeaning("n. ==理解, 解释, 说明==; 演绎, 演奏方式, 表演方式", null, "context");
    check("绿底语境义包含完整义项", marked(plugin.tip, "mark"), ["理解, 解释, 说明"]);
    check("绿底语境义内仍只把第一个中文释义标紫", spansByCls(plugin.tip, "hd-sense-lead"), ["理解", "演绎"]);
  }
  {
    const g = [{ pos: "n.", rows: ["main", "sub", "main"] }, { pos: "v.", rows: ["main", "sub", "sub", "main"] }];
    check("英文编号解析", parseEnglishSenseId("en#v1.2"), { pos: "v", main: 1, sub: 2 });
    check("裸 # 与 zh# 都按中文编号", [parseSenseId("#v1"), parseSenseId("zh#v1.2")], [{ pos: "v", main: 1, sub: 0 }, { pos: "v", main: 1, sub: 2 }]);
    check("中文编号不被当作英文编号", parseEnglishSenseId("zh#v1"), null);
    check("英文无词性编号跨词性累计", englishSenseTarget(g, parseEnglishSenseId("en#3")), { group: 1, row: 0 });
    check("英文带词性主项", englishSenseTarget(g, parseEnglishSenseId("en#v2")), { group: 1, row: 3 });
    check("英文子项", englishSenseTarget(g, parseEnglishSenseId("en#v1.2")), { group: 1, row: 2 });
    check("英文子项越界", englishSenseTarget(g, parseEnglishSenseId("en#v2.1")), null);
    check("英文主项越界", englishSenseTarget(g, parseEnglishSenseId("en#n3")), null);
  }
  check("可标主项", readingSenseMatches(["n. 数字", "n. 人物"], "人物").length, 1);
  check("括号内文字作为普通文字可标", readingSenseMatches(["v. 依偎(半隐半现地坐落)"], "半隐半现地坐落").length, 1);
  check("可按词性区分义项", readingSenseMatches(["n. 描绘", "v. 描绘"], "v. 描绘").map(h => h.lineIndex), [1]);
  check("未收录义项不误选", readingSenseMatches(["n. 画笔; 漆刷"], "不存在的义项").length, 0);
  check("无匹配时选字面最接近的义项", nearestSense(["adj. 空心的(凹陷的, 空洞的); 无意义的"], "中空的"), { lineIndex: 0, from: 5, to: 8 });
  check("完全无重合时不选义项", nearestSense(["n. 画笔; 漆刷"], "步枪"), null);
  const idLines = ["adj. 令人向往的(引起欲望的, 诱人的); 理想的", "n. 理想的人或物", "v. 依偎(半隐半现地坐落)"];
  const idAt = (id) => { const h = readingSenseMatches(idLines, id)[0]; return h && idLines[h.lineIndex].slice(h.from, h.to); };
  check("编号选词性主项", idAt("#adj1"), "令人向往的(引起欲望的, 诱人的)");
  check("编号选第二主项", idAt("#adj2"), "理想的");
  check("括号内分号也切分主项", idAt("#v2"), undefined);
  check("译词编号越界不回退主项", idAt("#adj1.2"), undefined);
  const caneLines = ["n. 茎; 藤条, 竹竿, 甘蔗; 主茎", "v. 用笞条打; 打败"];
  const caneAt = id => { const h = readingSenseMatches(caneLines, id)[0]; return h && caneLines[h.lineIndex].slice(h.from, h.to); };
  check("甘蔗只选组内第三个译词", caneAt("#n2.3"), "甘蔗");
  check("藤条与竹竿可以各自精确定位", [caneAt("#n2.1"), caneAt("#n2.2")], ["藤条", "竹竿"]);
  check("未指定译词时不高亮整个多译词组", caneAt("#n2"), undefined);
  check("译词越界不退回整组或近义匹配", caneAt("#n2.4"), undefined);
  check("无词性编号也能精确选译词", caneAt("#2.3"), "甘蔗");
  check("编号按词性区分", idAt("#n1"), "理想的人或物");
  check("编号越界不高亮", readingSenseMatches(idLines, "#adj3").length, 0);
  check("编号不走最接近匹配", nearestSense(idLines, "#adj1"), null);
  check("空注释安全返回空匹配", readingSenseMatches(["n. 画笔"], "").length, 0);
  check("未传注释安全返回空匹配", readingSenseMatches(["n. 画笔"], undefined).length, 0);

  // 文章不写 search 注释: 本篇查得到即为词条高亮, 查不到保持纯高亮。
  check("文章无注释时按本篇词条判断", plugin.hasReadingEntry("figures", null, path), true);
  check("注释为空时同样按本篇词条判断", plugin.hasReadingEntry("figures", { word: "figure", gloss: "  " }, path), true);
  check("带注释且收录的词能对上", plugin.hasReadingEntry("figures", { word: "figure", gloss: "人物" }, path), true);
  check("词库中未收录的词找不到", plugin.hasReadingEntry("unrecordedword", null, path), false);
  check("带注释但未收录的词找不到", plugin.hasReadingEntry("unrecordedword", { word: "unrecordedword", gloss: "假义" }, path), false);
  const classEl = text => { const el = { textContent: text, cls: {}, closest: () => null, dataset: {} }; el.classList = { toggle: (c, v) => { el.cls[c] = v; } }; return el; };
  const matchedEl = classEl("figures");
  bindReadingSenses({ matches: () => false, querySelectorAll: () => [matchedEl] }, "==figures==", path, (t, a) => plugin.hasReadingEntry(t, a, path));
  check("无注释但本篇收录即为词条高亮", [matchedEl.cls["hd-reading-word"], matchedEl.cls["hd-plain-highlight"]], [true, false]);
  const unrecordedEl = classEl("unrecordedword");
  bindReadingSenses({ matches: () => false, querySelectorAll: () => [unrecordedEl] }, "==unrecordedword==", path, (t, a) => plugin.hasReadingEntry(t, a, path));
  check("本篇未收录保持纯高亮", [unrecordedEl.cls["hd-reading-word"], unrecordedEl.cls["hd-plain-highlight"]], [false, true]);
  bindReadingSenses({ matches: () => false, querySelectorAll: () => [matchedEl] }, "==figures==<!--search: figure | -->", path, (t, a) => plugin.hasReadingEntry(t, a, path));
  check("清空注释后仍按本篇词条判断", matchedEl.cls["hd-reading-word"], true);

  const plainEl = { textContent: "plain", classList: { toggle: (cls, val) => { plainEl[cls] = val; } }, closest: () => null, dataset: {} };
  bindReadingSenses({ matches: () => false, querySelectorAll: () => [plainEl] }, "==plain==", path, (t, a) => plugin.hasReadingEntry(t, a, path));
  check("纯高亮不带 search 标记为 hd-plain-highlight", plainEl["hd-plain-highlight"], true);
  const annotatedEl = { textContent: "figures", classList: { toggle: (cls, val) => { annotatedEl[cls] = val; } }, closest: () => null, dataset: {} };
  bindReadingSenses({ matches: () => false, querySelectorAll: () => [annotatedEl] }, "==figures==<!--search: figure | 人物-->", path, (t, a) => plugin.hasReadingEntry(t, a, path));
  check("带注释的高亮不标记为 hd-plain-highlight", annotatedEl["hd-plain-highlight"], false);

  const table = "| 单词 | 短语 | 拆解 |\n| --- | --- | --- |\n| **==figure==** | major **figures** | /ˈfɪgə/<br><br>" + meaning + "<br><br>记忆锚点 |";
  const entries = parseTables(table, path);
  check("词形仍关联原形行", entries[0].keys.has("figures"), true);
  check("单词等级与释义标记互不干扰", entries[0].word, "figure");

  // 记忆列(第三列)在卡片里排回「音标 / 释义 / 记忆锚点 / 英文释义」。
  const memoryTable = "| 单词 | 释义 | 记忆 | 意群 | 拆解 |\n| --- | --- | --- | --- | --- |\n| weave | v. 织 | 线来回交错穿插 | **woven** into the literature | /wiːv/<br><br>v. form fabric |";
  check("记忆列插回释义之后", parseTables(memoryTable, path)[0].decomp, "/wiːv/<br><br>v. 织<br><br>线来回交错穿插<br><br>v. form fabric");
  // 同义词列只进 entry.syn, 不混进 decomp (否则会被当成英文释义块)。
  const synTable = "| 单词 | 释义 | 记忆 | 英意 | 意群 | 同义词 | 评分 |\n| --- | --- | --- | --- | --- | --- | --- |\n| curtail<br>/kɜːˈteɪl/ | v. 削减 | 截短 | v. reduce | **curtail** spending | v. reduce, shorten | 0 |";
  const synEntry = parseTables(synTable, path)[0];
  check("同义词列写入 syn", synEntry.syn, "v. reduce, shorten");
  check("同义词不混进卡片正文", synEntry.decomp.includes("shorten"), false);
  // 现行版式: 音标在单词格第二行, 「英意」列(原拆解)在意群之前。
  const englishTable = "| 单词 | 释义 | 记忆 | 英意 | 意群 |\n| --- | --- | --- | --- | --- |\n| weave<br>/wiːv/ | v. 织 | 线来回交错穿插 | v. form fabric | **woven** into the literature |";
  const english = parseTables(englishTable, path)[0];
  check("英意表头等同拆解", english.decomp, "v. 织<br><br>线来回交错穿插<br><br>v. form fabric");
  check("单词格第二行音标进卡片", english.ph, "wiːv");
  check("单词格音标不进词头", english.word, "weave");
  // 现行列序: 单词|音标|释义|英意|记忆|语块|同义词|评分 (英意在记忆之前), 与旧列序解析结果一致。
  const newOrder = "| 单词 | 音标 | 释义 | 英意 | 记忆 | 语块 | 同义词 | 评分 |\n| --- | :--- | --- | --- | --- | --- | --- | --- |\n| weave | /wiːv/ | v. 织 | v. form fabric | 线来回交错穿插 | **woven** into the literature | v. twist | 0 |";
  const oldOrder = "| 单词 | 音标 | 释义 | 记忆 | 英意 | 语块 | 同义词 | 评分 |\n| --- | :--- | --- | --- | --- | --- | --- | --- |\n| weave | /wiːv/ | v. 织 | 线来回交错穿插 | v. form fabric | **woven** into the literature | v. twist | 0 |";
  const newEntry = parseTables(newOrder, path)[0];
  const oldEntry = parseTables(oldOrder, path)[0];
  check("新列序解析结果同旧列序", [newEntry.decomp, newEntry.syn, newEntry.word], [oldEntry.decomp, oldEntry.syn, oldEntry.word]);
}

// Passage marks must respect source annotations and code block boundaries.
{
  const content = `# 原文
Some people think that ==fairy==<!--search: fairy | 仙女--> ==tales==<!--search: tale | 故事--> are just stories to ==amuse== children.
\`\`\`mermaid
flowchart TD
==skip==
\`\`\`
`;
  const ranges = sourceHighlights(content);
  check("正确提取正文高亮及注释数量", ranges.length, 3);
  check("提取注释原形", ranges[0].annotation.word, "fairy");
  check("提取注释词义", ranges[0].annotation.gloss, "仙女");
  check("两项注释无需词形备份", ranges[0].annotation.surface, null);
  check("无注释高亮仍提取文字", ranges[2].text, "amuse");
  check("无注释高亮annotation为null", ranges[2].annotation, null);
  check("跳过代码块内的高亮", ranges.every(r => r.text !== "skip"), true);

  const q = "- ==one of the worst problems==<!--para: among the greatest threats / a major danger【反】--> here\n- ==plain== word";
  const pr = sourceHighlights(q);
  check("题目同义改写提取原文表达", pr[0].para, "among the greatest threats / a major danger【反】");
  check("题目同义改写不当作词义注释", pr[0].annotation, null);
  check("题目同义改写注释范围可隐藏", q.slice(pr[0].annotationRange.from, pr[0].annotationRange.to).startsWith("<!--para:"), true);
  check("普通高亮不带 para", pr[1].para, undefined);
  const sections = sourceHighlights("# 原文\n==source==\n# 题目\n==question==\n# 分析\n==review==");
  check("仅题目章节高亮始终采用悬停模式", sections.map(r => !!r.question), [false, true, false]);
  check("同义改写标记使用题目悬停模式", pr[0].question, true);
  const { questionBlanks } = require("./src/hd/reading");
  const blanks = "# 原文\n________\n# 题目\nfill " + "\\_".repeat(8) + " here\n`________` <!-- ________ -->\n```\n________\n```\n# 分析\n________";
  check("实线填空仅替换题目正文并跳过代码与注释", questionBlanks(blanks).map(r => blanks.slice(r.from, r.to)), ["\\_".repeat(8)]);
}

// 填空横线的编号读取(保留; 做题辅助的卡片与对错标记已移除)。
{
  const fill = "# 题目\n**Questions 31–32**: Complete the notes.\n- Pollution <!--q: 31-->" + "\\_".repeat(8) + " here\n- Other <!--q: 32-->" + "\\_".repeat(8) + "\n**答案**: yes, no\n";
  const { questionBlanks } = require("./src/hd/reading");
  check("填空渲染读取原试卷编号", questionBlanks(fill).map(r => r.number), ["31", "32"]);
  check("隐藏题号注释范围保持原文位置", questionBlanks(fill).map(r => fill.slice(r.labelFrom, r.labelTo)), ["<!--q: 31-->", "<!--q: 32-->"]);
  const trailing = "# 题目\n- " + "\\_".repeat(8) + "<!--q: 31--> is a problem";
  check("后置题号不影响Markdown列表解析", questionBlanks(trailing).map(r => [r.number, trailing.slice(r.labelFrom, r.labelTo)]), [["31", "<!--q: 31-->"]]);
}

async function checkCentralLibraries() {
  const PluginClass = require("./main.js");
  const plugin = new PluginClass();
  const path = "06. reading/example.md";
  const wordPath = "02. word/b. 剑雅阅读真题/03-动物保护.md";
  const phrasePath = "03. phrase/a. 剑雅通用短语/01-剑雅短语.md";
  const contextPath = "03. phrase/未整理短语.md";
  const table = (header, rows) => `| ${header} |\n| --- | --- | --- |\n${rows}`;
  const words = parseTables(table("单词 | 短语 | 拆解", "| cling | **cling** to life | v. ==紧握==; ==坚持== |"), wordPath);
  const phrases = parseTables(table("短语 | 短语 | 释义", "| put together | **putting together** reports | 汇编 |"), phrasePath);
  const contextPhrases = parseTables(table("短语 | 短语 | 释义", "| wild population | these **wild populations** | 野生种群 |"), contextPath);
  const local = parseTables(table("原文语境短语 | 短语 | 释义", "| coral reef | a **coral reef** | 珊瑚礁 |"), path);
  plugin.fileEntries = new Map([[path, local], [wordPath, words], [phrasePath, phrases], [contextPath, contextPhrases], ["06. reading/other.md", parseTables(table("单词 | 短语 | 拆解", "| absent | **absent** | 缺席 |"), "06. reading/other.md")]]);
  // 意群列在首列的新版式: `意群 | 单词 | 释义 | 拆解` 与 `意群 | 短语 | 释义`
  {
    const swappedWords = parseTables("| 意群 | 单词 | 释义 | 拆解 |\n| --- | --- | --- | --- |\n| **cling** to life | cling | v. ==紧握== | /klɪŋ/<br><br>v. ==紧握==<br><br>anchor |", wordPath);
    check("意群首列的单词表词头取第 2 列", swappedWords.map(e => e.word), ["cling"]);
    check("意群首列的单词表释义取拆解列", swappedWords[0].decomp.startsWith("/klɪŋ/"), true);
    check("意群首列的单词表仍收录意群里的加粗词形", swappedWords[0].keys.has("cling"), true);
    const swappedPhrases = parseTables("| 意群 | 短语 | 释义 |\n| --- | --- | --- |\n| **putting together** reports | put together | 汇编 |", phrasePath);
    check("意群首列的短语表词头取第 2 列", swappedPhrases.map(e => e.word), ["put together"]);
    check("意群首列的短语表释义取释义列", swappedPhrases[0].decomp, "汇编");
  }
  const libNote = "99. notes/example.md";
  check("文章不再查询中央词库", plugin.lookup("put together", path), null);
  check("本篇查询不借用中央单词", plugin.lookup("cling", path, "", true), null);
  check("阅读卡片不再回退 02. word 词库", plugin.lookup("cling", path), null);
  check("中央词库支持原文不规则过去式", plugin.lookup("clung", libNote).word, "cling");
  check("中央词库保留多个语境义高亮", plugin.lookup("cling", libNote).decomp, "v. ==紧握==; ==坚持==");
  check("中央短语库可直接查询", plugin.lookup("put together", libNote).word, "put together");
  check("迁出的语境短语库可直接查询", plugin.lookup("wild population", libNote).decomp, "野生种群");
  check("语境短语原文变形可查询", plugin.lookup("wild populations", libNote).word, "wild population");
  check("语境短语库路径识别", libraryKind(contextPath), "context");
  check("语境短语库兼容父目录", libraryKind("a. language/" + contextPath), "context");
  check("本文语境短语仍可查询", plugin.lookup("coral reef", path).word, "coral reef");
  check("不借用其他阅读文章", plugin.lookup("absent", path), null);
  plugin.fileEntries.delete(phrasePath);
  plugin.libraryRevision++;
  check("删除短语分册立即撤销查询", plugin.lookup("put together", libNote), null);
  plugin.fileEntries.set(phrasePath, phrases);
  plugin.fileEntries.set(contextPath, [...contextPhrases, ...parseTables(table("短语 | 短语 | 释义", "| put together | **putting together** reports | 语境库释义 |"), contextPath)]);
  plugin.libraryRevision++;
  check("迁移后语境短语仍优先于通用同词短语", plugin.lookup("put together", libNote).decomp, "语境库释义");
  plugin.fileEntries.delete(contextPath);
  plugin.libraryRevision++;
  check("删除语境短语文件撤销查询", plugin.lookup("wild population", libNote), null);
  plugin.fileEntries.set(contextPath, contextPhrases);
  plugin.libraryRevision++;
  check("集中库路径兼容父目录", libraryKind("a. language/" + wordPath), "word");
  check("02.word词书均参与全局检索", libraryKind("02. word/a. 雅思词汇真经/03-动物保护.md"), "word");

  plugin.fileEntries = new Map();
  plugin.sourceContents = new Map();
  plugin.libraryReady = false;
  const calls = [];
  plugin.app = { vault: { getMarkdownFiles: () => [{ path: wordPath }, { path: phrasePath }, { path: contextPath }, { path: "02. word/other.md" }, { path: "99. unrelated/other.md" }] } };
  plugin.reindex = async file => { calls.push(file.path); plugin.fileEntries.set(file.path, []); plugin.sourceContents.set(file.path, ""); };
  await Promise.all([plugin.ensureIndex({ path }), plugin.ensureIndex({ path })]);
  check("预加载词书、短语库和当前文章", calls.slice().sort(), [wordPath, contextPath, phrasePath, "02. word/other.md", path].sort());
  await plugin.ensureIndex({ path });
  check("词库和当前文章只加载一次", calls.length, 5);

  const SoundClass = require("./main.js").TableSound;
  const sound = new SoundClass();
  const audioRoot = `${AUDIO_ROOT}/${wordPath.replace(/\.md$/, "")}/audio`;
  const expected = [`${audioRoot}/cling.mp3`, `${audioRoot}/chunk_cling_to_life.mp3`];
  sound.app = { workspace: { getActiveFile: () => ({ path }) }, vault: { getAbstractFileByPath: p => expected.includes(p) ? { path: p } : null } };
  const cell = html => ({ innerHTML: html, textContent: html, cloneNode: () => ({ innerHTML: html, textContent: html, querySelectorAll: () => [] }) });
  check("分屏词库耳机使用所在笔记目录", sound.resolveAudioForCell(cell("cling"), "word", { wordCell: cell("cling"), chunkCell: cell("cling to life"), file: { path: wordPath } }).paths, expected);
  const contextRoot = `${AUDIO_ROOT}/${contextPath.replace(/\.md$/, "")}/audio`;
  const contextAudio = [`${contextRoot}/wild_population.mp3`, `${contextRoot}/chunk_these_wild_populations.mp3`];
  expected.push(...contextAudio);
  check("语境短语耳机按迁移后路径连播词条与短语", sound.resolveAudioForCell(cell("wild population"), "word", { wordCell: cell("wild population"), chunkCell: cell("these wild populations"), file: { path: contextPath } }).paths, contextAudio);
}

async function checkCardSources() {
  const PluginClass = require("./main.js");
  const plugin = new PluginClass();
  // 非文章的阅读笔记: 文章卡片(12. books 等)不显示来源, 见 articleNotePath。
  const path = "a. language/10. practice/reading/example.md";
  const wordPath = "02. word/b. 剑雅阅读真题/03-动物保护.md";
  const otherPath = "02. word/a. 雅思词汇真经/03-动物保护.md";
  const phrasePath = "03. phrase/未整理短语.md";
  const entry = (word, source) => ({ word, path: source, decomp: "n. 释义", keys: new Set([word]) });
  const word = entry("cling", wordPath);
  const phrase = entry("put together", phrasePath);
  plugin.fileEntries = new Map([
    [wordPath, [word, { ...word }]],
    [otherPath, [entry("cling", otherPath), entry("cling to", otherPath)]],
    [phrasePath, [phrase]],
    ["06. reading/other.md", [entry("cling", "06. reading/other.md")]],
  ]);
  const node = (options = {}) => ({
    cls: options.cls, children: options.text ? [options.text] : [],
    createDiv(options) { const child = node(options); this.children.push(child); return child; },
    createEl(_, options) { const child = node(options); this.children.push(child); return child; },
    appendText(text) { this.children.push(text); },
    empty() { this.children = []; }, hide() {}, show() {},
    get textContent() { return this.children.map(child => typeof child === "string" ? child : child.textContent).join(""); },
  });
  plugin.tip = node();
  plugin.tip.createDiv({ text: "卡片内容" });
  plugin.appendEntrySources(word, path);
  let footer = plugin.tip.children.at(-1);
  check("来源置于卡片最后", footer.cls, "hd-entry-sources");
  check("来源去重且每个来源独占一行, 不添加前缀", footer.children.map(child => child.textContent),
    [wordPath.replace(/\.md$/, ""), otherPath.replace(/\.md$/, "")]);
  check("多个来源分别使用独立行元素", footer.children.length, 2);
  plugin.tip.empty();
  plugin.appendEntrySources(entry("cling", otherPath), path);
  check("当前卡片实际采用的来源排在首位", plugin.tip.children[0].children[0].textContent, otherPath.replace(/\.md$/, ""));
  plugin.tip.empty();
  plugin.appendEntrySources(phrase, path);
  check("短语卡片也显示来源", plugin.tip.textContent, phrasePath.replace(/\.md$/, ""));
  plugin.tip.empty();
  plugin.appendEntrySources(null, path);
  plugin.appendEntrySources(word, wordPath);
  check("无匹配词条及非阅读卡片不添加来源", plugin.tip.children.length, 0);

  plugin.tip.empty();
  plugin.fileEntries.set("06. reading/example.md", [entry("cling", "06. reading/example.md")]);
  plugin.appendEntrySources(plugin.lookup("cling", "06. reading/example.md"), "06. reading/example.md");
  check("文章卡片不显示来源", plugin.tip.children.length, 0);
  plugin.fileEntries.set("06. reading/example.md", [entry("cling", "06. reading/example.md"), entry("weave", "06. reading/example.md")]);
  check("文章改动后立即查到新词条", plugin.lookup("weave", "06. reading/example.md")?.word, "weave");
  plugin.fileEntries.delete("06. reading/example.md");

  // Exercise the actual asynchronous card rendering path, including clearing
  // the previous card when the next occurrence has no library entry.
  plugin.hoverToken = 0;
  plugin.fileFor = () => ({ path });
  plugin.ensureIndex = async () => {};
  plugin.readingOccurrence = () => null;
  plugin.clearReadingHighlight = () => {};
  plugin.highlightReadingOccurrence = () => {};
  plugin.position = () => {};
  const mark = text => ({ textContent: text, matches: selector => selector === "mark, .cm-highlight", closest: () => ({ textContent: text }) });
  await plugin.show(mark("cling"));
  check("阅读卡片完整渲染后底部显示来源", plugin.tip.children.at(-1).cls, "hd-entry-sources");
  await plugin.show(mark("put together"));
  check("切换到短语卡片更新来源", plugin.tip.children.at(-1).textContent, phrasePath.replace(/\.md$/, ""));
  plugin.readingOccurrence = () => ({ annotation: { word: "unknown", gloss: "待核对" } });
  await plugin.show(mark("unknown"));
  check("无词条的本文义卡片不残留前词来源", plugin.tip.children.some(child => child.cls === "hd-entry-sources"), false);
  plugin.fileFor = () => ({ path: "b. agent/example.md" });
  plugin.tip.empty();
  await plugin.show(mark("cling"));
  check("作用域外笔记不弹出卡片", plugin.tip.children.length, 0);
}

async function checkListeningCards() {
  const PluginClass = require("./main.js");
  const first = "05. listening/b. Part One/First.md";
  const second = "05. listening/b. Part One/Second.md";
  const head = "| 单词 | 释义 | 意群 | 评分 |\n| :--- | :--- | :--- | --- |\n";
  const entries = parseTables(`# 单词\n\n${head}`
    + "| weather | 天气 | the **weather** today | 0 |\n"
    + "| harbour / harbor | 港口 | the **harbour** | 0 |\n\n"
    + "# 短语\n\n| 短语 | 释义 | 意群 | 评分 |\n| :--- | :--- | :--- | --- |\n"
    + "| life jacket | 救生衣 | bring **life jackets** | 0 |", first);
  const secondEntries = parseTables(`# 单词\n\n${head}| weather | 恶劣天气 | bad **weather** | 0 |`, second);
  const scored = " ==weather== ";
  const marks = PluginClass.__test__.splitMarks(scored);
  check("听力词头等级", marks.level, 1);
  check("切换等级只操作词头", marks.core, "weather");
  const plugin = new PluginClass();
  plugin.fileEntries.set(first, entries);
  plugin.fileEntries.set(second, secondEntries);
  plugin.fileEntries.set("02. word/example.md", parseTables("| 单词 | 释义 | 意群 | 评分 |\n| --- | --- | --- | --- |\n| weather | 词库天气 | **weather** | 0 |", "02. word/example.md"));
  check("听力本篇行以本篇为来源", entries[0].sourcePath, first);
  check("听力原文只查询本篇释义", plugin.lookup("weather", second).decomp, "恶劣天气");
  check("听力原文不借用其他文章", plugin.lookup("weather", "05. listening/other.md"), null);
  check("听力支持词块的复数词形", plugin.lookup("life jackets", first).word, "life jacket");
  check("听力支持英美拼写词头", plugin.lookup("harbor", first).decomp, "港口");
  check("听力不查询 02. word", plugin.lookup("weather", "05. listening/other.md"), null);
  check("阅读本篇查询不借用听力笔记", plugin.lookup("weather", "06. reading/example.md", "", true), null);
  const sound = new PluginClass.TableSound();
  const root = `${AUDIO_ROOT}/${first.replace(/\.md$/, "")}/audio`;
  const files = new Set([`${root}/weather.mp3`, `${root}/chunk_the_weather_today.mp3`]);
  sound.app = { vault: { getAbstractFileByPath: path => files.has(path) ? { path } : null } };
  check("悬浮音频按本篇单词再短语顺序", sound.resolveListeningAudio(entries[0]).paths, [...files]);
  check("缺失音频不跨篇借用", sound.resolveListeningAudio(secondEntries[0]).paths, []);
  check("非来源词条不启动听力音频", sound.resolveListeningAudio({ word: "weather" }), null);
  files.delete(`${root}/weather.mp3`);
  check("缺单词音频仍播放已有短语", sound.resolveListeningAudio(entries[0]).paths, [`${root}/chunk_the_weather_today.mp3`]);

  let stops = 0, plays = [];
  plugin.tableSound = { settings: { listeningHoverAudio: true }, stopCurrentAudio: () => { stops++; }, resolveListeningAudio: entry => ({ label: entry.word, paths: ["word.mp3", "chunk.mp3"], word: "word.mp3", chunk: "chunk.mp3" }), playResolvedAudio: (el, audio) => plays.push(audio.paths) };
  class Box {
    constructor(options = {}) { this.children = []; this.cls = options.cls; this.text = options.text || ""; }
    createDiv(options) { return this.createEl("div", options); }
    createEl(tag, options) { const child = new Box(options); this.children.push(child); return child; }
    appendText(text) { this.text += text; }
    empty() { this.children = []; this.text = ""; }
    show() {} hide() {}
    get textContent() { return this.text + this.children.map(c => c.textContent).join(""); }
  }
  plugin.tip = new Box();
  plugin.hoverToken = 0;
  plugin.fileFor = () => ({path: first});
  plugin.ensureIndex = async () => {};
  plugin.position = () => {};
  plugin.readingOccurrence = () => null;
  plugin.clearReadingHighlight = () => {};
  const mark = { textContent: "weather", matches: selector => selector === "mark, .cm-highlight", closest: () => ({ textContent: "the weather today" }) };
  await plugin.show(mark);
  check("听力悬浮卡片仅显示中文释义", plugin.tip.textContent, "天气");
  check("听力悬浮自动连播", plays, [["word.mp3", "chunk.mp3"]]);
  plugin.hide();
  check("移开立即停止听力悬浮音频", stops, 2);
  check("移开清除悬浮状态", plugin.listeningHoverAudio, false);
  plugin.tableSound.settings.listeningHoverAudio = false;
  await plugin.show(mark);
  check("听力悬浮朗读开关关闭时不播放", plays.length, 1);
  plugin.hide();
  plugin.tableSound.settings.listeningHoverAudio = true;
}

async function checkInitialHighlightSettings() {
  const PluginClass = require("./main.js");
  // node 没有 DOM: 设置变化时 refreshHighlightSettings 会查询工具栏按钮, 这里给空列表即可。
  globalThis.document ??= { querySelectorAll: () => [] };
  for (const shown of [false, true]) {
    const plugin = new PluginClass();
    const sound = new PluginClass.TableSound();
    const handlers = new Map();
    const classes = new Set();
    let refreshed = 0, resolveData;
    const view = {
      file: { path: "06. reading/example.md" },
      containerEl: { classList: { toggle(name, on) { on ? classes.add(name) : classes.delete(name); } } },
      editor: { cm: { dispatch() { refreshed++; } } },
    };
    const workspace = {
      on(name, handler) { handlers.set(name, handler); },
      onLayoutReady(handler) { handler(); },
      trigger(name) { handlers.get(name)?.(); },
      getLeavesOfType() { return [{ view }]; },
    };
    plugin.app = sound.app = { workspace };
    plugin.tableSound = sound;
    plugin.registerEvent = () => {};
    sound.loadData = () => new Promise(resolve => { resolveData = resolve; });
    // Match addChild(): async settings loading starts before the parent mounts views.
    const loading = sound.loadSettings();
    plugin.setupHighlightVisibility();
    resolveData({ showReadingHighlights: shown, showReadingQuestionHighlights: shown });
    await loading;
    check(`默认不隐藏原文高亮 ${shown}`, classes.has("hd-highlight-hidden"), false);
    check(`题目高亮交给原生样式 ${shown}`, classes.has("hd-question-shown"), false);
    check(`配置读完自动重算编辑器 ${shown}`, refreshed, 1);
  }
}

function checkWritingSpeaking() {
  const PluginClass = require("./main.js");
  const { articleNotePath, articleHighlightSetting } = require("./src/shared/notes");
  const plugin = new PluginClass();
  const libraryPath = "02. word/example.md";
  plugin.fileEntries.set(libraryPath, parseTables("| 单词 | 释义 |\n| --- | --- |\n| outside | 外部 |", libraryPath));
  const modules = ["06. reading", "07. writing", "09. speaking"];
  const views = modules.map(root => {
    const path = `${root}/example.md`;
    const classes = new Set();
    return { file: { path }, classes, containerEl: { classList: { toggle(key, value) { value ? classes.add(key) : classes.delete(key); } } } };
  });
  plugin.app = { workspace: { getLeavesOfType: () => views.map(view => ({ view })) } };
  plugin.tableSound = { settings: {} };
  for (const view of views) {
    const path = view.file.path;
    check(`${path} 篇章路径兼容父目录`, articleNotePath(`a. language/${path}`), path);
    check(`${path} 正文交互启用`, readingNotePath(path), path);
    plugin.fileEntries.set(path, parseTables("# 单词\n| 单词 | 释义 | 意群 | 评分 |\n| --- | --- | --- | --- |\n| pupil | n. 学生 | **pupils** at school | 0 |\n\n# 短语\n| 短语 | 释义 | 意群 | 评分 |\n| --- | --- | --- | --- |\n| take part in | 参加 | **take part in** activities | 0 |", path));
    check(`${path} 无注释词形匹配`, plugin.lookup("pupils", path)?.word, "pupil");
    check(`${path} 短语匹配`, plugin.lookup("take part in", path)?.decomp, "参加");
    check(`${path} 本篇查询不回退全库`, plugin.lookup("outside", path, "", true), null);
    check(`${path} 未收录不误认`, plugin.hasReadingEntry("outside", null, path), false);
    check(`${path} 单词意群进入卡片`, contextCardColumn(["单词", "释义", "意群", "评分"], path), 2);
    plugin.tableSound.settings = { [articleHighlightSetting(path)]: true };
    plugin.syncHighlightVisibility();
    check(`${path} 独立隐藏高亮`, views.map(v => v.classes.has("hd-highlight-hidden")), views.map(v => v === view));
    check(`${path} 写说隐藏未收录正文高亮`, view.classes.has("hd-hide-unlisted-highlights"), !path.startsWith("06. reading/"));
    plugin.tableSound.settings = {};
    plugin.syncHighlightVisibility();
    check(`${path} 取消隐藏`, view.classes.has("hd-highlight-hidden"), false);
    check(`${path} 取消隐藏恢复未收录词底色`, view.classes.has("hd-hide-unlisted-highlights"), false);
  }
  const path = "09. speaking/example.md";
  plugin.fileEntries.set(path, parseTables("| 表达 | 释义 | 类型 |\n| --- | --- | --- |\n| **a piece of cake** | 小菜一碟 | 口语 |", path));
  check("口语旧表达表按本篇查询", plugin.lookup("a piece of cake", path)?.decomp, "小菜一碟");
  const barronPath = "02. word/d. 巴朗1100词汇/Week 01-05.md";
  check("巴朗 1100 篇章路径放行", articleNotePath(`a. language/${barronPath}`), barronPath);
  check("巴朗 1100 正文交互放行", readingNotePath(`a. language/${barronPath}`), barronPath);
  check("巴朗 1100 复用阅读隐藏高亮开关", articleHighlightSetting(barronPath), "hideReadingArticleHighlights");

  const { previewHighlightChanges, toggleHighlightChange, selectionChanges } = require("./src/hd/features/doubleClickHighlight");
  const apply = (text, changes) => changes.slice().sort((a, b) => b.from - a.from).reduce((s, c) => s.slice(0, c.from) + c.insert + s.slice(c.to), text);
  for (const text of ["He is brilliant.", "He is **brilliant**.", "**He is brilliant.**"]) {
    const spec = [{ visible: "He is brilliant.", offset: 6, length: 9 }];
    const marked = apply(text, previewHighlightChanges(text, spec));
    check(`阅读视图双击加高亮 ${text}`, marked, text.replace("brilliant", "==brilliant=="));
    check(`阅读视图双击取消保留加粗 ${text}`, apply(marked, previewHighlightChanges(marked, spec)), text);
  }
  const phrase = "He is **a piece of cake**.";
  check("阅读视图选中多词短语加下划线并保留加粗", apply(phrase, previewHighlightChanges(phrase, [{visible: "He is a piece of cake.", offset: 6, length: 15}], true)), "He is **<u>a piece of cake</u>**.");
  check("重复段落不会误改", previewHighlightChanges("He is brilliant.\n\nHe is brilliant.", [{visible: "He is brilliant.", offset: 6, length: 9}]), []);
  const marked = "He is **==a piece of cake==**.";
  check("双击短语内单词取消整个高亮", apply(marked, [toggleHighlightChange(marked, {from: marked.indexOf("piece"), to: marked.indexOf("piece") + 5})]), phrase);
  check("已高亮选区不重复加标记", selectionChanges(marked, {from: marked.indexOf("piece"), to: marked.indexOf("piece") + 5}), []);
  // 短语下划线 <u>...</u> 与单词高亮 ==...== 正交嵌套测试
  const baseLine = "Manufacturers closely guarded the recipes.";
  const wordFirst = apply(baseLine, previewHighlightChanges(baseLine, [{visible: baseLine, offset: 22, length: 7}], false));
  check("先双击单词标 ==", wordFirst, "Manufacturers closely ==guarded== the recipes.");
  const nested1 = apply(wordFirst, previewHighlightChanges(wordFirst, [{visible: baseLine, offset: 14, length: 15}], true));
  check("再拖选含生词短语外包 <u>", nested1, "Manufacturers <u>closely ==guarded==</u> the recipes.");
  const phraseFirst = apply(baseLine, previewHighlightChanges(baseLine, [{visible: baseLine, offset: 14, length: 15}], true));
  check("先拖选短语标 <u>", phraseFirst, "Manufacturers <u>closely guarded</u> the recipes.");
  const nestedBySelect = apply(phraseFirst, previewHighlightChanges(phraseFirst, [{visible: baseLine, offset: 22, length: 7}], true));
  check("拖选短语内单词内嵌 ==", nestedBySelect, "Manufacturers <u>closely ==guarded==</u> the recipes.");
  const dblclickWordInNested = apply(nested1, previewHighlightChanges(nested1, [{visible: baseLine, offset: 22, length: 7}], false));
  check("双击嵌套内的高亮单词只取消 ==", dblclickWordInNested, phraseFirst);
  const dblclickPhraseInNested = apply(nested1, previewHighlightChanges(nested1, [{visible: baseLine, offset: 14, length: 7}], false));
  check("双击嵌套内的短语区域只取消 <u>", dblclickPhraseInNested, wordFirst);
  const dblclickPurePhrase = apply(phraseFirst, previewHighlightChanges(phraseFirst, [{visible: baseLine, offset: 14, length: 7}], false));
  check("双击纯短语取消整个 <u>", dblclickPurePhrase, baseLine);
  const untogglePhrase = apply(nested1, previewHighlightChanges(nested1, [{visible: baseLine, offset: 14, length: 15}], true));
  check("拖选取消嵌套短语保留 ==", untogglePhrase, wordFirst);
}
checkWritingSpeaking();

async function checkArticleRefresh() {
  const PluginClass = require("./main.js");
  for (const root of ["07. writing", "09. speaking"]) {
    const plugin = new PluginClass();
    const file = Object.assign(new obsidianStub.TFile(), {path: `${root}/example.md`, extension: "md"});
    let content = '| 表达 | 释义 |\n| --- | --- |\n| brilliant | 聪明的 |';
    let refreshes = 0;
    plugin.app = {vault: {cachedRead: async () => content}, workspace: {getLeavesOfType: () => [{view: {file, editor: {cm: {dispatch() {refreshes++;}}}}}]}};
    plugin.hide = () => {};
    await plugin.reindex(file);
    check(`${root} 首次索引刷新实时预览`, refreshes, 1);
    check(`${root} 首次索引后识别本篇高亮`, plugin.hasReadingEntry("brilliant", null, file.path), true);
    content += '\n| familiar | 熟悉的 |';
    await plugin.reindex(file);
    check(`${root} 更新词表后刷新实时预览`, refreshes, 2);
    check(`${root} 更新后识别新增词条`, plugin.hasReadingEntry("familiar", null, file.path), true);
    await plugin.reindex(file);
    check(`${root} 相同内容不重复刷新`, refreshes, 2);

    const audioPath = `20. resource/${root}/example/audio/brilliant.mp3`;
    plugin.app.vault.getAbstractFileByPath = path => path === audioPath ? {path} : null;
    plugin.fileFor = () => file;
    plugin.readingOccurrence = () => ({text: "brilliant", annotation: null});
    let plays = [];
    const kind = root.split('. ')[1];
    plugin.tableSound = {settings: {readingHoverAudio: true, [`${kind}HoverAudio`]: false}, stopCurrentAudio() {}, playResolvedAudio(el, resolved) {plays.push(resolved.paths);}};
    plugin.hoverReadingAudio({closest: () => ({textContent: "brilliant"})});
    check(`${root} 不借用阅读朗读开关`, plays, []);
    plugin.tableSound.settings[`${kind}HoverAudio`] = true;
    plugin.hoverReadingAudio({closest: () => ({textContent: "brilliant"})});
    check(`${root} 朗读只取所属篇章音频`, plays, [[audioPath]]);
  }
}

function checkExampleColumn() {
  const { parseTables } = require("./src/hd/library");
  const { TooltipMethods } = require("./src/hd/features/tooltip");
  const { hiddenColumnsFor } = require("./src/hd/columns");
  const md = "| 单词 | 音标 | 释义 | 英意 | 记忆 | 语块 | 同义词 | 例句 | 评分 |\n| --- | --- | --- | --- | --- | --- | --- | --- | --- |\n| deed | /diːd/ | n. 行为; 契约 | n. an act<br>a legal document | mem | good **deed** | n. act | n. do a good deed; evil deeds<br>- | 0 |\n";
  const entries = parseTables(md, "02. word/test.md");
  check("parseTables 提取例句列", entries[0]?.examples, "n. do a good deed; evil deeds<br>-");

  const node = (options = {}) => ({
    cls: options.cls, children: options.text ? [options.text] : [],
    classList: { contains: (c) => String(options.cls || "").split(/\s+/).includes(c) },
    createDiv(opts) { const child = node(opts); this.children.push(child); return child; },
    createSpan(opts) { const child = node(opts); this.children.push(child); return child; },
    createEl(_, opts) { const child = node(opts); this.children.push(child); return child; },
    get textContent() { return this.children.map(c => typeof c === "string" ? c : c.textContent).join(""); },
  });
  const container = node();
  TooltipMethods.prototype.renderEnglishBlock.call(
    { highlightEnglishSense() {} },
    "n. an act<br>a legal document",
    container,
    null,
    "n. do a good deed; evil deeds<br>-"
  );
  const body = container.children[0].children[1];
  check("英意后紧跟对应例句与下一条释义", body.children.map(c => c.cls), ["hd-en-main", "hd-en-examples", "hd-en-main"]);
  check("同义项多条例句拆成独立条目", body.children[1].children.map(c => c.textContent), ["do a good deed", "evil deeds"]);
  const h = (textContent) => ({ textContent, querySelector: () => null });
  check("例句列参与 hiddenColumnsFor 忽略", hiddenColumnsFor([h("单词"), h("释义"), h("例句"), h("评分")]), [1]);

  const { frontContextEnglish } = require("./src/hd/reading");
  const singleRes = frontContextEnglish(
    "adj. 地震的; **影响深远的**",
    "adj. connected with earthquakes<br>having a very great effect",
    "adj. seismic waves<br>a seismic shift"
  );
  check("单词性加粗义项重排英意", singleRes.en, "adj. having a very great effect<br>connected with earthquakes");
  check("单词性加粗义项重排例句", singleRes.examples, "adj. a seismic shift<br>seismic waves");

  const multiRes = frontContextEnglish(
    "v. 转让<br>n. 行为; **契约**",
    "v. transfer property<br>n. an act<br>a legal document",
    "v. He deeded the house.<br>n. do a good deed<br>The deeds are missing."
  );
  check("多词性加粗义项重排英意并重挂词性前缀", multiRes.en, "n. a legal document<br>an act<br>v. transfer property");
  check("多词性加粗义项重排例句并重挂词性前缀", multiRes.examples, "n. The deeds are missing.<br>do a good deed<br>v. He deeded the house.");
  check("多词性加粗义项返回对应英文命中标记", multiRes.marked, [true, false, false]);

  const splitVerbRes = frontContextEnglish(
    "n. 压力; 品系<br><br>vt. 损伤; **过度使用**; 过滤<br><br>vb. 尽力<br><br>vi. 用力推",
    "n. pressure<br>type<br>v. [T] injure<br>[I, T] make an effort<br>[T] try to make something do more<br>[I] push hard<br>[T] pour food"
  );
  check("vt/vb/vi 分块动词按及物标签对齐并置顶", splitVerbRes.en.split("<br>")[0], "v. [T] try to make something do more");
  check("vt/vb/vi 分块动词返回对应英文命中标记", splitVerbRes.marked, [true, false, false, false, false, false, false]);

  const boldContainer = node();
  TooltipMethods.prototype.renderEnglishBlock.call(
    { highlightEnglishSense() {} },
    multiRes.en,
    boldContainer,
    null,
    multiRes.examples,
    multiRes.marked
  );
  const boldBody = boldContainer.children[0].children[1];
  check("命中英文义项在悬浮卡片中加粗渲染", boldBody.children[0].children[0].textContent, "a legal document");
  check("未命中英文义项保持普通文本", typeof boldBody.children[2].children[0], "string");
}
checkExampleColumn();

function checkMobileReadingDoubleTapGuard() {
  const { createMobileReadingDoubleTapState, DoubleClickHighlightMethods } = require("./src/hd/features/doubleClickHighlight");
  const previewA = { id: "A" };
  const previewB = { id: "B" };

  // 1. 纯状态机: 单击放行、双击拦截并高亮、pointerup+touchend 去重、3/4 连击防误判、滚动/长按放行
  const st = createMobileReadingDoubleTapState();
  // Tap 1 (pointerdown -> touchstart -> pointerup -> touchend)
  st.start({ previewEl: previewA, x: 100, y: 200, time: 0 });
  st.start({ previewEl: previewA, x: 100, y: 200, time: 1 });
  check("移动端阅读视图第1次轻点 pointerup 放行", st.end({ previewEl: previewA, x: 100, y: 200, time: 50, isTouchEnd: false }), { block: false, highlight: false, coords: null });
  check("移动端阅读视图第1次轻点 touchend 放行", st.end({ previewEl: previewA, x: 100, y: 200, time: 51, isTouchEnd: true }), { block: false, highlight: false, coords: null });

  // Tap 2 (double tap)
  st.start({ previewEl: previewA, x: 104, y: 198, time: 200 });
  st.start({ previewEl: previewA, x: 104, y: 198, time: 201 });
  check("移动端阅读视图第2次轻点 pointerup 拦截并触发高亮", st.end({ previewEl: previewA, x: 104, y: 198, time: 240, isTouchEnd: false }), { block: true, highlight: true, coords: { x: 104, y: 198 } });
  check("移动端阅读视图第2次轻点 touchend 同样拦截但不重复高亮", st.end({ previewEl: previewA, x: 104, y: 198, time: 241, isTouchEnd: true }), { block: true, highlight: false, coords: null });
  check("拦截双击后短时间吞掉后续鼠标兼容事件", st.shouldSwallowFollowup(previewA, 400), true);
  check("拦截双击不影响其他预览容器", st.shouldSwallowFollowup(previewB, 400), false);

  // Tap 3 (rapid 3rd tap within 500ms of Tap 1): swallow so Obsidian cannot pair Tap 1 + Tap 3
  st.start({ previewEl: previewA, x: 104, y: 198, time: 360 });
  check("快速3连击第3下吞掉且不高亮", st.end({ previewEl: previewA, x: 104, y: 198, time: 390, isTouchEnd: false }), { block: true, highlight: false, coords: null });
  check("快速3连击第3下 touchend 同步拦截", st.end({ previewEl: previewA, x: 104, y: 198, time: 391, isTouchEnd: true }), { block: true, highlight: false, coords: null });

  // Tap 4 (rapid 4th tap pairs with Tap 3 to toggle highlight back)
  st.start({ previewEl: previewA, x: 104, y: 198, time: 510 });
  check("快速4连击第4下拦截并再次切换高亮", st.end({ previewEl: previewA, x: 104, y: 198, time: 540, isTouchEnd: false }), { block: true, highlight: true, coords: { x: 104, y: 198 } });
  st.end({ previewEl: previewA, x: 104, y: 198, time: 541, isTouchEnd: true });

  // Tapping a different word far away right after Tap 1 should NOT be blocked
  const stFar = createMobileReadingDoubleTapState();
  stFar.start({ previewEl: previewA, x: 100, y: 200, time: 0 });
  stFar.end({ previewEl: previewA, x: 100, y: 200, time: 40, isTouchEnd: true });
  stFar.start({ previewEl: previewA, x: 260, y: 320, time: 180 });
  check("短时间内改点远处其他词不误拦截", stFar.end({ previewEl: previewA, x: 260, y: 320, time: 220, isTouchEnd: true }), { block: false, highlight: false, coords: null });

  // Scroll after Tap 1 should NOT be blocked
  const stScroll = createMobileReadingDoubleTapState();
  stScroll.start({ previewEl: previewA, x: 100, y: 200, time: 0 });
  stScroll.end({ previewEl: previewA, x: 100, y: 200, time: 40, isTouchEnd: true });
  stScroll.start({ previewEl: previewA, x: 100, y: 200, time: 180 });
  stScroll.move({ x: 100, y: 150 });
  check("轻点后立即滑动滚动不拦截", stScroll.end({ previewEl: previewA, x: 100, y: 150, time: 240, isTouchEnd: true }), { block: false, highlight: false, coords: null });

  // Long press after Tap 1 should NOT be blocked
  const stLong = createMobileReadingDoubleTapState();
  stLong.start({ previewEl: previewA, x: 100, y: 200, time: 0 });
  stLong.end({ previewEl: previewA, x: 100, y: 200, time: 40, isTouchEnd: true });
  stLong.start({ previewEl: previewA, x: 100, y: 200, time: 180 });
  check("轻点后长按选字不拦截", stLong.end({ previewEl: previewA, x: 100, y: 200, time: 600, isTouchEnd: true }), { block: false, highlight: false, coords: null });

  // 2. 端到端注册检查: 桌面端完全不注册移动端守卫; 移动端阅读视图全局拦截且仅作用域内触发高亮, 编辑模式不受影响
  const origWindow = global.window;
  const origDocument = global.document;
  const origIsMobile = obsidianStub.Platform.isMobile;
  try {
    const winListeners = [];
    const docListeners = [];
    global.window = {};
    global.document = {};

    const makeHarness = (isMobile, mode, filePath) => {
      winListeners.length = 0;
      docListeners.length = 0;
      obsidianStub.Platform.isMobile = isMobile;
      let highlights = 0;
      let hides = 0;
      let clearedSel = 0;
      const previewEl = {
        nodeType: 1,
        ownerDocument: { defaultView: { getSelection: () => ({ removeAllRanges() { clearedSel++; } }) } },
        closest(sel) { return sel.includes(".markdown-preview-view") ? previewEl : null; },
      };
      const sourceEl = {
        nodeType: 1,
        closest(sel) { return sel.includes(".markdown-source-view") ? sourceEl : null; },
      };
      const view = {
        file: { path: filePath },
        getMode: () => mode,
        containerEl: { contains: (el) => el === previewEl || el === sourceEl },
      };
      const inst = Object.assign(Object.create(DoubleClickHighlightMethods.prototype), {
        app: { workspace: { getLeavesOfType: () => [{ view }] } },
        register() {},
        registerDomEvent(target, type, fn, opts) {
          if (target === global.window) winListeners.push({ type, fn, opts });
          else docListeners.push({ type, fn, opts });
        },
        hide() { hides++; },
        async highlightDoubleClickedWord() { highlights++; },
      });
      inst.setupDoubleClickHighlight();
      return {
        previewEl, sourceEl,
        getHighlights: () => highlights,
        getHides: () => hides,
        getClearedSel: () => clearedSel,
        fireWin(type, ev) {
          for (const l of winListeners) if (l.type === type) l.fn(ev);
        },
        winCount: () => winListeners.length,
      };
    };

    const desktop = makeHarness(false, "source", "a. language/06. reading/test.md");
    check("桌面端不注册任何移动端阅读守卫监听", desktop.winCount(), 0);

    const makeEv = (target, extra = {}) => ({
      target,
      defaultPrevented: false,
      stopped: false,
      stoppedImm: false,
      preventDefault() { this.defaultPrevented = true; },
      stopPropagation() { this.stopped = true; },
      stopImmediatePropagation() { this.stoppedImm = true; },
      ...extra,
    });

    // 移动端: 库里任意非语言笔记在阅读视图双击 -> 拦截不进编辑, 但不触发高亮
    const otherNote = makeHarness(true, "preview", "z. personal/diary.md");
    const pNode = { nodeType: 1, closest(sel) { return sel.includes(".markdown-preview-view") ? otherNote.previewEl : null; } };
    const t1Down = makeEv(pNode, { pointerType: "touch", clientX: 50, clientY: 60 });
    const t1Up = makeEv(pNode, { pointerType: "touch", clientX: 50, clientY: 60 });
    otherNote.fireWin("pointerdown", t1Down);
    otherNote.fireWin("pointerup", t1Up);
    otherNote.fireWin("touchend", makeEv(pNode, { changedTouches: [{ clientX: 50, clientY: 60 }] }));
    check("非语言笔记第1次轻点放行", t1Up.defaultPrevented, false);

    const t2Down = makeEv(pNode, { pointerType: "touch", clientX: 52, clientY: 61 });
    const t2PtrUp = makeEv(pNode, { pointerType: "touch", clientX: 52, clientY: 61 });
    const t2TouchEnd = makeEv(pNode, { changedTouches: [{ clientX: 52, clientY: 61 }] });
    otherNote.fireWin("pointerdown", t2Down);
    otherNote.fireWin("pointerup", t2PtrUp);
    otherNote.fireWin("touchend", t2TouchEnd);
    check("非语言笔记阅读视图双击拦截 pointerup 防进编辑", [t2PtrUp.defaultPrevented, t2PtrUp.stoppedImm], [true, true]);
    check("非语言笔记阅读视图双击拦截 touchend 防进编辑", [t2TouchEnd.defaultPrevented, t2TouchEnd.stoppedImm], [true, true]);
    check("非语言笔记阅读视图双击不改动高亮", otherNote.getHighlights(), 0);

    // 移动端: a. language/ 文章在阅读视图双击 -> 拦截防进编辑 + 触发高亮一次
    const langNote = makeHarness(true, "preview", "a. language/06. reading/test.md");
    const langP = { nodeType: 1, closest(sel) { return sel.includes(".markdown-preview-view") ? langNote.previewEl : null; } };
    langNote.fireWin("pointerdown", makeEv(langP, { pointerType: "touch", clientX: 80, clientY: 90 }));
    langNote.fireWin("pointerup", makeEv(langP, { pointerType: "touch", clientX: 80, clientY: 90 }));
    langNote.fireWin("touchend", makeEv(langP, { changedTouches: [{ clientX: 80, clientY: 90 }] }));
    const l2Up = makeEv(langP, { pointerType: "touch", clientX: 81, clientY: 91 });
    const l2End = makeEv(langP, { changedTouches: [{ clientX: 81, clientY: 91 }] });
    const l2Dbl = makeEv(langP, { clientX: 81, clientY: 91 });
    langNote.fireWin("pointerdown", makeEv(langP, { pointerType: "touch", clientX: 81, clientY: 91 }));
    langNote.fireWin("pointerup", l2Up);
    langNote.fireWin("touchend", l2End);
    langNote.fireWin("dblclick", l2Dbl);
    check("语言文章阅读视图双击拦截进编辑并触发1次高亮", [l2Up.defaultPrevented, l2End.defaultPrevented, l2Dbl.defaultPrevented, langNote.getHighlights(), langNote.getHides()], [true, true, true, 1, 1]);

    // 移动端: 切到编辑模式后守卫完全不拦截
    const editNote = makeHarness(true, "source", "a. language/06. reading/test.md");
    const editNode = { nodeType: 1, closest(sel) { return sel.includes(".markdown-source-view") ? editNote.sourceEl : null; } };
    const e1 = makeEv(editNode, { pointerType: "touch", clientX: 80, clientY: 90 });
    const e2 = makeEv(editNode, { pointerType: "touch", clientX: 80, clientY: 90 });
    editNote.fireWin("pointerdown", makeEv(editNode, { pointerType: "touch", clientX: 80, clientY: 90 }));
    editNote.fireWin("pointerup", e1);
    editNote.fireWin("pointerdown", makeEv(editNode, { pointerType: "touch", clientX: 80, clientY: 90 }));
    editNote.fireWin("pointerup", e2);
    check("移动端编辑模式不被阅读守卫拦截", [e1.defaultPrevented, e2.defaultPrevented], [false, false]);

    // 移动端: 链接 / 表格点读行不被阅读守卫拦截
    const linkNode = { nodeType: 1, closest(sel) { if (sel.includes(".markdown-preview-view")) return langNote.previewEl; if (sel.includes("a")) return linkNode; return null; } };
    const lk2 = makeEv(linkNode, { pointerType: "touch", clientX: 10, clientY: 10 });
    langNote.fireWin("pointerdown", makeEv(linkNode, { pointerType: "touch", clientX: 10, clientY: 10 }));
    langNote.fireWin("pointerup", makeEv(linkNode, { pointerType: "touch", clientX: 10, clientY: 10 }));
    langNote.fireWin("pointerdown", makeEv(linkNode, { pointerType: "touch", clientX: 10, clientY: 10 }));
    langNote.fireWin("pointerup", lk2);
    check("阅读视图里的链接不被守卫拦截", lk2.defaultPrevented, false);

    // 移动端: 选中多个词后单击选区 -> 即使 iOS 在抬手前清空选区也能高亮该短语
    const makeSelHarness = (filePath) => {
      winListeners.length = 0;
      docListeners.length = 0;
      obsidianStub.Platform.isMobile = true;
      const calls = [];
      let currentRange = null;
      const selection = {
        get rangeCount() { return currentRange ? 1 : 0; },
        get isCollapsed() { return !currentRange; },
        getRangeAt() { return currentRange; },
        removeAllRanges() { currentRange = null; },
      };
      const previewEl = {
        nodeType: 1,
        ownerDocument: { defaultView: { getSelection: () => selection } },
        contains: () => true,
        closest(sel) { return sel.includes(".markdown-preview-view") ? previewEl : null; },
      };
      const view = { file: { path: filePath }, getMode: () => "preview", containerEl: { contains: (el) => el === previewEl } };
      const inst = Object.assign(Object.create(DoubleClickHighlightMethods.prototype), {
        app: { workspace: { getLeavesOfType: () => [{ view }] } },
        register() {},
        registerDomEvent(target, type, fn, opts) { if (target === global.window) winListeners.push({ type, fn, opts }); },
        hide() {},
        async highlightDoubleClickedWord(ev, ctx, selected) { calls.push({ ev, selected }); },
      });
      inst.setupDoubleClickHighlight();
      return {
        previewEl, calls,
        setRange(r) { currentRange = r; },
        fireWin(type, ev) { for (const l of winListeners) if (l.type === type) l.fn(ev); },
      };
    };

    const selNote = makeSelHarness("a. language/06. reading/test.md");
    const selTarget = { nodeType: 1, closest(sel) { return sel.includes(".markdown-preview-view") ? selNote.previewEl : null; } };
    const mkRange = (endOffset) => ({
      commonAncestorContainer: selTarget,
      startContainer: selTarget, startOffset: 0,
      endContainer: selTarget, endOffset,
      getClientRects: () => [{ left: 40, right: 200, top: 100, bottom: 120 }],
      cloneRange() { return { cloned: true, endOffset }; },
    });
    // 1) 选中短语后轻点选区内 -> 触发选区高亮, 不重复触发
    selNote.setRange(mkRange(15));
    selNote.fireWin("pointerdown", makeEv(selTarget, { pointerType: "touch", clientX: 120, clientY: 110 }));
    selNote.fireWin("touchstart", makeEv(selTarget, { touches: [{ clientX: 120, clientY: 110 }] }));
    // 模拟 iOS 在 pointerup 前就清掉选区
    selNote.setRange(null);
    const sUp = makeEv(selTarget, { pointerType: "touch", clientX: 122, clientY: 112 });
    const sEnd = makeEv(selTarget, { changedTouches: [{ clientX: 122, clientY: 112 }] });
    selNote.fireWin("pointerup", sUp);
    selNote.fireWin("touchend", sEnd);
    check("移动端阅读视图选中多词后轻点即高亮", [sUp.defaultPrevented, sEnd.defaultPrevented, selNote.calls.length, selNote.calls[0]?.selected?.cloned, selNote.calls[0]?.selected?.endOffset], [true, true, 1, true, 15]);

    // 2) 拖动 iOS 选区手柄改变了选区终点 -> 不误触发高亮
    selNote.setRange(mkRange(10));
    selNote.fireWin("pointerdown", makeEv(selTarget, { pointerType: "touch", clientX: 120, clientY: 110 }));
    selNote.setRange(mkRange(18));
    const rUp = makeEv(selTarget, { pointerType: "touch", clientX: 124, clientY: 110 });
    selNote.fireWin("pointerup", rUp);
    selNote.fireWin("touchend", makeEv(selTarget, { changedTouches: [{ clientX: 124, clientY: 110 }] }));
    check("拖动选区手柄调整范围时不误触发高亮", [rUp.defaultPrevented, selNote.calls.length], [false, 1]);

    // 3) 点击选区外部 -> 不触发高亮
    selNote.setRange(mkRange(15));
    selNote.fireWin("pointerdown", makeEv(selTarget, { pointerType: "touch", clientX: 10, clientY: 10 }));
    const oUp = makeEv(selTarget, { pointerType: "touch", clientX: 10, clientY: 10 });
    selNote.fireWin("pointerup", oUp);
    selNote.fireWin("touchend", makeEv(selTarget, { changedTouches: [{ clientX: 10, clientY: 10 }] }));
    check("点击选区外部不触发高亮", [oUp.defaultPrevented, selNote.calls.length], [false, 1]);

    // 4) iOS 在 pointerdown 之前就通过 selectionchange 清空了选区 -> 仍能凭快照完成高亮 + 悬浮「高亮」按钮生效
    const makeIosSelHarness = () => {
      winListeners.length = 0;
      docListeners.length = 0;
      const btnListeners = [];
      obsidianStub.Platform.isMobile = true;
      const calls = [];
      let currentRange = null;
      const selection = {
        get rangeCount() { return currentRange ? 1 : 0; },
        get isCollapsed() { return !currentRange; },
        getRangeAt() { return currentRange; },
        removeAllRanges() { currentRange = null; },
      };
      const btnClasses = new Set();
      let createdBtn = null;
      global.window = { innerWidth: 390, innerHeight: 844, getSelection: () => selection };
      global.document = {
        defaultView: global.window,
        body: { appendChild(el) { createdBtn = el; } },
        createElement() {
          return {
            style: {}, offsetWidth: 56, offsetHeight: 30,
            classList: {
              add: (c) => btnClasses.add(c),
              remove: (c) => btnClasses.delete(c),
              contains: (c) => btnClasses.has(c),
            },
            remove() { createdBtn = null; },
          };
        },
      };
      const previewEl = {
        nodeType: 1,
        ownerDocument: global.document,
        contains: () => true,
        closest(sel) { return sel.includes(".markdown-preview-view") ? previewEl : null; },
      };
      const view = { file: { path: "a. language/06. reading/test.md" }, getMode: () => "preview", containerEl: { contains: (el) => el === previewEl } };
      const inst = Object.assign(Object.create(DoubleClickHighlightMethods.prototype), {
        app: { workspace: { getLeavesOfType: () => [{ view }] } },
        register() {},
        registerDomEvent(target, type, fn, opts) {
          if (target === global.window) winListeners.push({ type, fn, opts });
          else if (target === global.document) docListeners.push({ type, fn, opts });
          else btnListeners.push({ target, type, fn, opts });
        },
        hide() {},
        async highlightDoubleClickedWord(ev, ctx, selected) { calls.push({ ev, selected }); },
      });
      inst.setupDoubleClickHighlight();
      return {
        previewEl, calls, btnClasses,
        hasBtn: () => Boolean(createdBtn),
        setRange(r) { currentRange = r; },
        fireDoc(type, ev = {}) { for (const l of docListeners) if (l.type === type) l.fn(ev); },
        fireWin(type, ev) { for (const l of winListeners) if (l.type === type) l.fn(ev); },
        fireBtn(type, ev) { for (const l of btnListeners) if (l.type === type) l.fn(ev); },
      };
    };

    const ios = makeIosSelHarness();
    const iosTarget = { nodeType: 1, closest(sel) { return sel.includes(".markdown-preview-view") ? ios.previewEl : null; } };
    const mkIosRange = (endOffset) => ({
      commonAncestorContainer: iosTarget,
      startContainer: iosTarget, startOffset: 0,
      endContainer: iosTarget, endOffset,
      toString: () => "small pieces of metal",
      getClientRects: () => [{ left: 40, right: 200, top: 100, bottom: 120, width: 160, height: 20 }],
      cloneRange() { return mkIosRange(endOffset); },
    });
    // selectionchange 建立快照并显示悬浮「高亮」按钮
    ios.setRange(mkIosRange(21));
    ios.fireDoc("selectionchange");
    check("移动端选区出现时显示悬浮高亮按钮", [ios.hasBtn(), ios.btnClasses.has("is-visible")], [true, true]);

    // iOS 在 pointerdown 之前先清空选区 -> 随后点选区内仍触发高亮
    ios.setRange(null);
    ios.fireDoc("selectionchange");
    check("选区被清空后悬浮按钮隐藏", ios.btnClasses.has("is-visible"), false);
    ios.fireWin("pointerdown", makeEv(iosTarget, { pointerType: "touch", clientX: 120, clientY: 110 }));
    const iUp = makeEv(iosTarget, { pointerType: "touch", clientX: 121, clientY: 110 });
    ios.fireWin("pointerup", iUp);
    ios.fireWin("touchend", makeEv(iosTarget, { changedTouches: [{ clientX: 121, clientY: 110 }] }));
    check("iOS 提前清空选区后轻点原选区仍完成高亮", [iUp.defaultPrevented, ios.calls.length, ios.calls[0]?.selected?.endOffset], [true, 1, 21]);

    // 再次选中并直接点击悬浮「高亮」按钮 -> 稳定高亮且隐藏按钮
    ios.setRange(mkIosRange(12));
    ios.fireDoc("selectionchange");
    const bEnd = makeEv({}, {});
    ios.fireBtn("touchend", bEnd);
    check("点击悬浮高亮按钮完成短语高亮并隐藏按钮", [bEnd.defaultPrevented, ios.btnClasses.has("is-visible"), ios.calls.length, ios.calls[1]?.selected?.endOffset], [true, false, 2, 12]);
  } finally {
    global.window = origWindow;
    global.document = origDocument;
    obsidianStub.Platform.isMobile = origIsMobile;
  }
}
checkMobileReadingDoubleTapGuard();

async function checkAdverbLookup() {
  const { candidates } = require("./src/hd/library");
  for (const adv of ["rapidly", "steadily", "dramatically", "regrettably", "simply", "duly", "hardly", "lately"]) {
    check(`副词 ${adv} 不转为形容词候选`, candidates(adv), [adv]);
  }
  const PluginClass = require("./main.js");
  const plugin = new PluginClass();
  const path = "06. reading/example.md";
  const wordPath = "02. word/a. test.md";
  const table = (header, rows) => `| ${header} |\n| --- | --- | --- |\n${rows}`;
  plugin.fileEntries = new Map([
    [path, parseTables(table("单词 | 短语 | 释义", "| rapid | a **rapid** rise | adj. 迅速的 |"), path)],
    [wordPath, parseTables(table("单词 | 短语 | 拆解", "| rapid | **rapid** growth | adj. ==迅速的== |"), wordPath)],
  ]);
  check("副词高亮不借用本篇形容词", plugin.lookup("rapidly", path, "Prices rose rapidly.", true), null);
  check("副词高亮不借用中央词库形容词", plugin.lookup("rapidly", path, "Prices rose rapidly."), null);

  const dictPlugin = new PluginClass();
  dictPlugin.app = {
    vault: {
      adapter: {
        exists: async () => true,
        read: async (p) => {
          if (p.includes("01. 牛津高阶") && p.endsWith("/r.json")) {
            return JSON.stringify({
              rapid: { ph: "ˈræpɪd", zh: "adj. 迅速的", en: "adj. happening quickly" },
              rapidly: { ph: "ˈræpɪdli", zh: "adv. 迅速地", en: "adv. very quickly" },
            });
          }
          if (p.includes("01. 牛津高阶") && p.endsWith("/d.json")) {
            return JSON.stringify({
              due: { ph: "djuː", zh: "adj. 应得的", en: "adj. expected" },
              duly: { ph: "ˈdjuːli", zh: "adv. 适当地; 按时地", en: "adv. in the correct way" },
            });
          }
          return "{}";
        },
      },
    },
  };
  const rapidRes = await dictPlugin.lookupDictionary("rapidly");
  check("词典查询 -ly 副词直接命中副词词条", rapidRes?.word, "rapidly");
  check("牛津高阶词典来源徽标名称", rapidRes?.fromDictionary, "牛津高阶");
  const dulyRes = await dictPlugin.lookupDictionary("duly");
  check("词典查询 duly 直接命中副词词条", dulyRes?.word, "duly");
}

function checkScoreSort() {
  check("默认关闭按评分排序", DEFAULT_SETTINGS.sortTablesByScore, false);

  const makeCell = (text, tagName = "TD") => ({
    tagName,
    textContent: String(text),
    querySelector: () => null,
  });
  const makeRow = (word, score, tagName = "TD") => {
    const cells = [makeCell(word, tagName), makeCell(score, tagName)];
    return { tagName: "TR", cells, querySelectorAll: () => cells };
  };
  const makeTable = (headers, dataRows, { hasEditor = false } = {}) => {
    const headerCells = headers.map((h) => makeCell(h, "TH"));
    const headerRow = { tagName: "TR", cells: headerCells, querySelectorAll: () => headerCells };
    let moveCalls = 0;
    const tbody = {
      children: [...dataRows],
      insertBefore(node, ref) {
        moveCalls++;
        this.children = this.children.filter((c) => c !== node);
        if (!ref) { this.children.push(node); return node; }
        const idx = this.children.indexOf(ref);
        if (idx < 0) this.children.push(node);
        else this.children.splice(idx, 0, node);
        return node;
      },
      appendChild(node) {
        moveCalls++;
        this.children = this.children.filter((c) => c !== node);
        this.children.push(node);
      },
    };
    const table = {
      dataset: {},
      tBodies: [tbody],
      querySelector(sel) {
        if (sel === "thead tr, tr") return headerRow;
        if (sel === "tbody") return tbody;
        if (sel === ".cm-editor.cm-focused") return hasEditor ? {} : null;
        return null;
      },
    };
    return {
      table,
      tbody,
      words: () => tbody.children.map((r) => r.cells[0].textContent),
      moveCalls: () => moveCalls,
    };
  };

  // 1. 5 → 0 降序且同分保持原顺序 (LIS 仅搬移最少行数)
  const t1 = makeTable(["单词", "评分"], [
    makeRow("act", "0"),
    makeRow("deed", "5"),
    makeRow("accustom", "2"),
    makeRow("react", "0"),
    makeRow("fruitless", "5"),
  ]);
  check("开启按评分排序返回 true", sortTableByScore(t1.table, true), true);
  check("按 5→0 降序且同分保持原顺序", t1.words(), ["deed", "fruitless", "accustom", "act", "react"]);
  check("标记表格含评分列", t1.table.dataset.hdHasScore, "1");
  check("标记表格已重排", t1.table._hdScoreSorted, true);
  check("LIS 最小搬移数 (5 行中保留 3 行, 仅搬移 2 行)", t1.moveCalls(), 2);
  check("排序瞬间忽略自身 DOM 变更通知", mutationHasExternalDomChange({
    target: t1.tbody,
    addedNodes: [t1.tbody.children[0]],
    removedNodes: [],
  }), false);

  // 2. 幂等性: 已排好序再次调用不触碰 DOM
  check("重复排序零 DOM 写入", [sortTableByScore(t1.table, true), t1.moveCalls()], [false, 2]);

  // 2.5 仅单行评分变化时只搬移 1 行
  t1.tbody.children[4].cells[1].textContent = "5"; // react: 0 → 5
  check("单行改分仅搬移 1 次 DOM", [sortTableByScore(t1.table, true), t1.moveCalls(), t1.words()], [true, 3, ["deed", "react", "fruitless", "accustom", "act"]]);

  // 3. 关闭开关恢复原顺序, 且再次关闭零 DOM 写入
  const movesBeforeOff = t1.moveCalls();
  check("关闭排序恢复原顺序", [sortTableByScore(t1.table, false), t1.words(), t1.table._hdScoreSorted], [true, ["act", "deed", "accustom", "react", "fruitless"], false]);
  const movesAfterOff = t1.moveCalls();
  check("关闭后重复调用 O(1) 零写入", [sortTableByScore(t1.table, false), t1.moveCalls()], [false, movesAfterOff]);
  check("恢复原顺序搬移数不超过行数", movesAfterOff - movesBeforeOff <= 3, true);

  // 4. 分数全部相同 (原本就有序) 零 DOM 写入
  const tZero = makeTable(["单词", "评分"], [makeRow("a", "0"), makeRow("b", "0")]);
  check("全 0 分表格不触碰 DOM", [sortTableByScore(tZero.table, true), tZero.moveCalls(), tZero.table._hdScoreSorted], [false, 0, false]);

  // 5. 无评分列表格不受影响
  const tNoScore = makeTable(["单词", "释义"], [makeRow("a", "1"), makeRow("b", "5")]);
  check("无评分列表格不排序", [sortTableByScore(tNoScore.table, true), tNoScore.words(), tNoScore.table.dataset.hdHasScore], [false, ["a", "b"], undefined]);

  // 6. 编辑态 (.cm-editor.cm-focused) 跳过重排
  const tEditing = makeTable(["单词", "评分"], [makeRow("a", "0"), makeRow("b", "5")], { hasEditor: true });
  check("实时预览编辑单元格时跳过重排", [sortTableByScore(tEditing.table, true), tEditing.words()], [false, ["a", "b"]]);

  // 7. 正在通过方向键调分时 (_hdScoreAdjusting) 不跳行
  const tAdjusting = makeTable(["单词", "评分"], [makeRow("a", "0"), makeRow("b", "5")]);
  tAdjusting.table._hdScoreAdjusting = true;
  check("调分期间暂缓重排防止光标下跳行", [sortTableByScore(tAdjusting.table, true), tAdjusting.words()], [false, ["a", "b"]]);

  // 8. Markdown 评分定位与无损写回
  const mdLines = [
    "# 词表",
    "| 单词 | 释义 | 评分 |",
    "| --- | --- | --- |",
    "| act | v. 做事 \\| 行动 | 0 |",
    "| deed | n. 行为 | 5 |",
    "",
    "| 短语 | 释义 | 评分 |",
    "| --- | --- | --- |",
    "| act on | 根据…行动 | 2 |",
  ];
  check("按表头行号与 origIdx 精确定位行", locateScoreRow(mdLines, { headerLine: 1, origIdx: 1, headword: "deed" }), 4);
  check("按表序号定位第二张表", locateScoreRow(mdLines, { tableIndex: 1, origIdx: 0, headword: "act on" }), 8);
  check("外部插行偏移后按词头在同表就近兜底定位", locateScoreRow(mdLines, { headerLine: 1, origIdx: 0, headword: "deed" }), 4);
  check("虚拟滚动导致 tableIndex 错位时跨表按词头兜底定位", locateScoreRow(mdLines, { tableIndex: 0, origIdx: 0, headword: "act on" }), 8);
  check("外部编辑导致 headerLine 与 tableIndex 同时失效时跨表兜底定位", locateScoreRow(mdLines, { headerLine: 3, tableIndex: 0, origIdx: 0, headword: "act on" }), 8);
  const dupLines = [
    "| 对象 | 释义 | 语块 | 评分 |",
    "| --- | --- | --- | --- |",
    "| act | 行动 | an **act** | 0 |",
    "",
    "| 单词 | 音标 | 释义 | 评分 |",
    "| --- | --- | --- | --- |",
    "| act | /ækt/ | v. 行动 | 1 |",
  ];
  check("多表存在同名词头时按首列表头消歧定位", locateScoreRow(dupLines, { tableIndex: 9, origIdx: 0, headword: "act", firstHeader: "单词" }), 6);
  check("多表存在同名词头且无法消歧时拒绝误改返回 -1", locateScoreRow(dupLines, { tableIndex: 9, origIdx: 0, headword: "act" }), -1);
  check("词头不存在时拒绝误改返回 -1", locateScoreRow(mdLines, { headerLine: 1, origIdx: 99, headword: "missing" }), -1);
  check("改写评分格保留转义竖线与其余列", rewriteScoreLine(mdLines[3], 2, 4), "| act | v. 做事 \\| 行动 | 4 |");
  check("评分值自动夹紧在 0–5", [rewriteScoreLine(mdLines[4], 2, 9), rewriteScoreLine(mdLines[4], 2, -2)], ["| deed | n. 行为 | 5 |", "| deed | n. 行为 | 0 |"]);
}
checkScoreSort();

async function checkVocabColumn2Memory() {
  const names = ["单词", "音标", "释义", "英意", "记忆", "语块", "同义词", "评分"];
  check("第二列选记忆时指向记忆列", vocabPlan(names, 0, { vocabColumn1: "word", vocabColumn2: "memory", vocabColumn3: "none" }), {
    zh: 2,
    chunk: -1,
    col2Kind: "memory",
    col2Source: 4,
    third: -1,
    thirdKind: null,
    thirdSource: -1,
  });
  check("第二列选记忆且第三列选同义词", vocabPlan(names, 0, { vocabColumn1: "word", vocabColumn2: "memory", vocabColumn3: "synonym" }), {
    zh: 2,
    chunk: -1,
    col2Kind: "memory",
    col2Source: 4,
    third: 4,
    thirdKind: "synonym",
    thirdSource: 6,
  });
  check("第二列选记忆且第三列选中文释义", vocabPlan(names, 0, { vocabColumn1: "word", vocabColumn2: "memory", vocabColumn3: "zh" }), {
    zh: 2,
    chunk: -1,
    col2Kind: "memory",
    col2Source: 4,
    third: 4,
    thirdKind: "zh",
    thirdSource: 2,
  });
  check("无记忆列时第三列选中文释义回退到英意列宿主", vocabPlan(["单词", "释义", "英意", "语块"], 0, { vocabColumn2: "en", vocabColumn3: "zh" }), {
    zh: 1,
    chunk: -1,
    col2Kind: "en",
    col2Source: 2,
    third: 2,
    thirdKind: "zh",
    thirdSource: 1,
  });
  check("无记忆列时第二列选记忆保持释义", vocabPlan(["单词", "释义", "英意", "语块"], 0, { vocabColumn2: "memory" }), {
    zh: 1,
    chunk: -1,
    col2Kind: null,
    col2Source: -1,
    third: -1,
    thirdKind: null,
    thirdSource: -1,
  });
  check("第二列选英文释义指向英意列", vocabPlan(names, 0, { vocabColumn2: "en", vocabColumn3: "none" }), {
    zh: 2,
    chunk: -1,
    col2Kind: "en",
    col2Source: 3,
    third: -1,
    thirdKind: null,
    thirdSource: -1,
  });

  // 设置读写校验允许 vocabColumn2 = "memory" 与 vocabColumn3 = "zh"
  const TableSound = require("./main.js").TableSound;
  const ts = new TableSound();
  ts.app = { workspace: { trigger: () => {} } };
  ts.loadData = async () => ({ vocabColumn2: "memory", vocabColumn3: "zh" });
  await ts.loadSettings();
  check("设置加载保留 vocabColumn2=memory 与 vocabColumn3=zh", [ts.settings.vocabColumn2, ts.settings.vocabColumn3], ["memory", "zh"]);
  ts.loadData = async () => ({ vocabColumn2: "invalid", vocabColumn3: "invalid" });
  await ts.loadSettings();
  check("非法 vocabColumn2/3 回退默认值", [ts.settings.vocabColumn2, ts.settings.vocabColumn3], ["zh", "none"]);

  // DOM 级验证: 第二列切换到记忆、空记忆格显示空白、第三列释义/同义词组合、切回释义恢复原文
  const origDocument = global.document;
  try {
    const flattenNodes = (nodes) => nodes.flatMap((n) => (n && n.tagName === "FRAGMENT" ? n.childNodes.slice() : [n]));
    const mkText = (val) => ({
      nodeType: 3,
      nodeValue: String(val),
      parentElement: null,
      get textContent() { return this.nodeValue; },
      replaceWith(...nodes) {
        if (!this.parentElement) return;
        const p = this.parentElement;
        const idx = p.childNodes.indexOf(this);
        if (idx < 0) return;
        const flat = flattenNodes(nodes);
        p.childNodes.splice(idx, 1, ...flat);
        for (const n of flat) n.parentElement = p;
        this.parentElement = null;
      },
    });
    const mkEl = (tag) => {
      const classes = new Set();
      const el = {
        nodeType: 1,
        tagName: tag.toUpperCase(),
        nodeName: tag.toUpperCase(),
        dataset: {},
        childNodes: [],
        parentElement: null,
        classList: {
          add: (...cs) => cs.forEach((c) => c && classes.add(c)),
          remove: (...cs) => cs.forEach((c) => classes.delete(c)),
          toggle: (c, force) => (force === undefined ? (classes.has(c) ? classes.delete(c) : classes.add(c)) : (force ? classes.add(c) : classes.delete(c))),
          contains: (c) => classes.has(c),
        },
        get className() { return [...classes].join(" "); },
        set className(v) { classes.clear(); String(v || "").split(/\s+/).filter(Boolean).forEach((c) => classes.add(c)); },
        get textContent() { return this.childNodes.map((c) => c.textContent || "").join(""); },
        set textContent(v) {
          this.childNodes = [];
          if (v) this.append(mkText(v));
        },
        hasAttribute(name) { return Boolean(this._attrs && name in this._attrs); },
        setAttribute(name, val) { (this._attrs ||= {})[name] = String(val); },
        append(...nodes) {
          for (const n of flattenNodes(nodes)) {
            if (n.parentElement) n.parentElement.childNodes = n.parentElement.childNodes.filter((c) => c !== n);
            n.parentElement = this;
            this.childNodes.push(n);
          }
        },
        prepend(...nodes) {
          const flat = flattenNodes(nodes);
          for (let i = flat.length - 1; i >= 0; i--) {
            const n = flat[i];
            if (n.parentElement) n.parentElement.childNodes = n.parentElement.childNodes.filter((c) => c !== n);
            n.parentElement = this;
            this.childNodes.unshift(n);
          }
        },
        appendChild(n) { this.append(n); return n; },
        replaceChildren(...nodes) { this.childNodes = []; this.append(...nodes); },
        remove() {
          if (!this.parentElement) return;
          this.parentElement.childNodes = this.parentElement.childNodes.filter((c) => c !== this);
          this.parentElement = null;
        },
        replaceWith(...nodes) {
          if (!this.parentElement) return;
          const p = this.parentElement;
          const idx = p.childNodes.indexOf(this);
          if (idx < 0) return;
          const flat = flattenNodes(nodes);
          p.childNodes.splice(idx, 1, ...flat);
          for (const n of flat) n.parentElement = p;
          this.parentElement = null;
        },
        matches(sel) {
          return sel.split(",").map((s) => s.trim()).some((part) => {
            if (part.startsWith(".")) return classes.has(part.slice(1));
            return part.toUpperCase() === this.tagName;
          });
        },
        querySelectorAll(sel) {
          const direct = sel.startsWith(":scope > ");
          const inner = direct ? sel.slice(9) : sel;
          const out = [];
          const walk = (node, depth) => {
            for (const c of node.childNodes) {
              if (c.nodeType !== 1) continue;
              if (c.matches(inner)) out.push(c);
              if (!direct) walk(c, depth + 1);
            }
          };
          walk(this, 0);
          return out;
        },
        querySelector(sel) {
          if (sel === "thead tr, tr") return this.querySelectorAll("tr")[0] || null;
          return this.querySelectorAll(sel)[0] || null;
        },
      };
      return el;
    };
    global.document = {
      createElement: mkEl,
      createTextNode: mkText,
      createDocumentFragment: () => {
        const frag = mkEl("fragment");
        frag.childNodes = [];
        return frag;
      },
    };
    const mkCell = (tag, nodes) => {
      const cell = mkEl(tag);
      for (const n of nodes) cell.append(typeof n === "string" ? mkText(n) : n);
      return cell;
    };
    const mkRow = (tag, specs) => {
      const tr = mkEl(tag === "th" ? "tr" : "tr");
      tr.cells = specs.map((nodes) => {
        const c = mkCell(tag, nodes);
        tr.append(c);
        return c;
      });
      return tr;
    };
    const bold = (text) => { const s = mkEl("strong"); s.textContent = text; return s; };
    const table = mkEl("table");
    const headerRow = mkRow("th", [["单词"], ["释义"], ["英意"], ["记忆"], ["语块"], ["同义词"]]);
    const row1 = mkRow("td", [
      ["extensible"],
      ["adj. 可延伸的, 可扩展的; 广泛的"],
      ["adj. able to be extended"],
      ["ex-(向外), ", bold("tens(伸)"), mkEl("br"), mkEl("br"), "能向外拉长的结构"],
      ["an ", bold("extensible"), " system"],
      ["adj. scalable"],
    ]);
    const row2 = mkRow("td", [
      ["plain"],
      ["adj. 朴素的"],
      ["adj. simple"],
      [],
      ["a ", bold("plain"), " dress"],
      ["adj. simple"],
    ]);
    table.append(headerRow, row1, row2);

    markTable(table, "02. word/sample.md", { vocabColumn1: "word", vocabColumn2: "memory", vocabColumn3: "none" });
    check("第二列选记忆时表头切换为记忆", headerRow.cells[1].dataset.hdSlotLabel, "记忆");
    check("第二列选记忆时隐藏原记忆列", row1.cells[3].classList.contains("hd-hidden-col"), true);
    const disp1 = row1.cells[1].querySelector(":scope > .hd-slot-display");
    check("第二列展示记忆文字内容", disp1?.textContent, "ex-(向外), tens(伸)能向外拉长的结构");
    check("第二列记忆保留加粗与空行", [disp1?.querySelectorAll(".hd-slot-bold").length, disp1?.querySelectorAll("br").length], [1, 2]);
    const disp2 = row2.cells[1].querySelector(":scope > .hd-slot-display");
    check("记忆格为空时第二列显示空白不回退中文释义", disp2?.textContent, "");

    // 第二列记忆 + 第三列中文释义（互换）
    markTable(table, "02. word/sample.md", { vocabColumn1: "word", vocabColumn2: "memory", vocabColumn3: "zh" });
    check("第二列记忆+第三列释义表头正确", [headerRow.cells[1].dataset.hdSlotLabel, headerRow.cells[3].dataset.hdSlotLabel], ["记忆", "释义"]);
    check("第二列记忆+第三列释义样式类正确", [row1.cells[1].classList.contains("hd-meaning-cell"), row1.cells[3].classList.contains("hd-meaning-cell")], [false, true]);
    const col3Zh = row1.cells[3].querySelector(":scope > .hd-slot-display");
    check("第三列展示中文释义并保留词性与首义样式", [
      col3Zh?.textContent,
      col3Zh?.querySelector(".hd-meaning-pos")?.textContent,
      col3Zh?.querySelectorAll(".hd-sense-lead").map((el) => el.textContent),
    ], ["adj. 可延伸的, 可扩展的; 广泛的", "adj.", ["可延伸的", "广泛的"]]);
    // 幂等重扫: 再次扫描不串台
    markTable(table, "02. word/sample.md", { vocabColumn1: "word", vocabColumn2: "memory", vocabColumn3: "zh" });
    check("互换状态下重复扫描仍各自保持正确内容", [
      row1.cells[1].querySelector(":scope > .hd-slot-display")?.textContent,
      row1.cells[3].querySelector(":scope > .hd-slot-display")?.textContent,
    ], ["ex-(向外), tens(伸)能向外拉长的结构", "adj. 可延伸的, 可扩展的; 广泛的"]);

    markTable(table, "02. word/sample.md", { vocabColumn1: "word", vocabColumn2: "memory", vocabColumn3: "synonym" });
    check("第二列记忆与第三列同义词组合时两列均可见", [row1.cells[1].classList.contains("hd-hidden-col"), row1.cells[3].classList.contains("hd-hidden-col")], [false, false]);
    check("第三列切为同义词时移除释义样式类", row1.cells[3].classList.contains("hd-meaning-cell"), false);
    check("第三列同义词表头与内容正确", [headerRow.cells[3].dataset.hdSlotLabel, row1.cells[3].querySelector(":scope > .hd-slot-display")?.textContent], ["同义词", "adj. scalable"]);
    check("同义词组合下第二列仍读取原记忆内容", row1.cells[1].querySelector(":scope > .hd-slot-display")?.textContent, "ex-(向外), tens(伸)能向外拉长的结构");

    markTable(table, "02. word/sample.md", { vocabColumn1: "word", vocabColumn2: "zh", vocabColumn3: "none" });
    check("切回中文释义时清除表头覆盖并恢复原释义", [headerRow.cells[1].dataset.hdSlotLabel, row1.cells[1].querySelector(":scope > .hd-slot-display"), row1.cells[1].textContent, row1.cells[1].classList.contains("hd-meaning-cell")], [undefined, null, "adj. 可延伸的, 可扩展的; 广泛的", true]);
  } finally {
    global.document = origDocument;
  }
}

async function checkWritingSlotHover() {
  const sample = [
    "- 📝 **范例**：==The line graph==<!--slot: 图表类型 | 主语--> ==depicts the amounts of CO₂==<!--slot: 核心指标 | 动宾结构--> ==across four countries==<!--slot: 对比范围-->.",
    "",
    "| 图表类型 | 释义 |",
    "| :--- | :--- |",
    "| the line chart | 线图 |",
    "| the bar chart | 柱状图 |",
    "",
    "| 核心指标 | 释义 |",
    "| :--- | :--- |",
    "| depict the number of ... | 描述 ... 的数量 |",
    "| depict the proportion of ... | 描述 ... 的占比 |",
  ].join("\n");

  const highlights = sourceHighlights(sample);
  check("slot 注释解析出全部 3 处卡槽高亮", highlights.map(h => h.slot), [
    { name: "图表类型", role: "主语" },
    { name: "核心指标", role: "动宾结构" },
    { name: "对比范围", role: "" },
  ]);
  check("slot 注释范围准确覆盖 HTML 注释", sample.slice(highlights[1].annotationRange.from, highlights[1].annotationRange.to), "<!--slot: 核心指标 | 动宾结构-->");

  const slotMap = parseSlotTables(sample);
  check("parseSlotTables 索引出同名卡槽表", [...slotMap.keys()], ["图表类型", "核心指标"]);
  check("parseSlotTables 解析卡槽条目与释义", slotMap.get("核心指标"), [
    { phrase: "depict the number of ...", meaning: "描述 ... 的数量" },
    { phrase: "depict the proportion of ...", meaning: "描述 ... 的占比" },
  ]);

  const origDocument = global.document;
  const mkEl = (tag, text = "") => {
    const classes = new Set();
    const el = {
      tagName: tag.toUpperCase(),
      children: [],
      dataset: {},
      style: {},
      textContent: text,
      classList: {
        add(...cs) { cs.forEach(c => classes.add(c)); },
        remove(...cs) { cs.forEach(c => classes.delete(c)); },
        contains(c) { return classes.has(c); },
        toggle(c, force) {
          const on = force === undefined ? !classes.has(c) : Boolean(force);
          if (on) classes.add(c); else classes.delete(c);
          return on;
        },
      },
      matches(sel) {
        return sel.split(",").map(s => s.trim()).some(s =>
          (s === tag) || (s.startsWith(".") && classes.has(s.slice(1)))
          || (s === "[data-hd-slot-name]" && Boolean(el.dataset.hdSlotName))
        );
      },
      closest(sel) { return el.matches(sel) ? el : null; },
      querySelector(sel) {
        for (const ch of el.children) {
          if (ch.matches(sel)) return ch;
          const hit = ch.querySelector(sel);
          if (hit) return hit;
        }
        return null;
      },
      querySelectorAll(sel) {
        const out = [];
        for (const ch of el.children) {
          if (ch.matches(sel)) out.push(ch);
          out.push(...ch.querySelectorAll(sel));
        }
        return out;
      },
      createDiv({ cls = "", text: t = "" } = {}) {
        const d = mkEl("div", t);
        if (cls) cls.split(/\s+/).filter(Boolean).forEach(c => d.classList.add(c));
        el.children.push(d);
        return d;
      },
      createSpan({ cls = "", text: t = "" } = {}) {
        const s = mkEl("span", t);
        if (cls) cls.split(/\s+/).filter(Boolean).forEach(c => s.classList.add(c));
        el.children.push(s);
        return s;
      },
      empty() { el.children = []; el.textContent = ""; },
      show() { el.shown = true; },
      hide() { el.shown = false; },
    };
    return el;
  };
  try {
    const root = mkEl("div");
    const m1 = mkEl("mark", "The line graph");
    const m2 = mkEl("mark", "depicts the amounts of CO₂");
    const m3 = mkEl("mark", "across four countries");
    root.children.push(m1, m2, m3);
    bindReadingSenses(root, sample.split("\n")[0], "a. language/07. writing/01. 方法总论/小作文.md", null, false, (name) => Boolean(slotMap.get(name)?.length));
    check("阅读模式绑定 hd-slot-word 类、卡槽名及有无表格样式类", [
      m2.classList.contains("hd-slot-word"),
      m2.classList.contains("hd-slot-has-table"),
      m2.classList.contains("hd-slot-no-table"),
      m3.classList.contains("hd-slot-has-table"),
      m3.classList.contains("hd-slot-no-table"),
      m2.dataset.hdSlotName,
      m2.dataset.hdSlotRole,
    ], [true, true, false, false, true, "核心指标", "动宾结构"]);

    const PluginCtor = require("./main.js");
    const plugin = Object.create(PluginCtor.prototype);
    const tip = mkEl("div");
    const file = Object.assign(new obsidianStub.TFile(), { path: "a. language/07. writing/01. 方法总论/小作文.md", extension: "md" });
    plugin.tip = tip;
    plugin.hoverToken = 0;
    plugin.slotTables = new Map([[file.path, slotMap]]);
    plugin.app = { workspace: { getLeavesOfType: () => [{ view: { file, containerEl: { contains: () => true } } }] } };
    plugin.fileFor = () => file;
    plugin.position = () => {};
    plugin.stopListeningHover = () => {};
    plugin.clearReadingHighlight = () => {};
    plugin.cancelHide = () => {};
    plugin.ensureIndex = async () => {};
    await plugin.show(m2, m2);
    check("悬停 slot 卡槽仅展示卡槽名与句法成分，不展开表格条目", [
      tip.shown,
      tip.querySelector(".hd-slot-name")?.textContent,
      tip.querySelector(".hd-slot-role")?.textContent,
      tip.querySelectorAll(".hd-slot-phrase").length,
    ], [true, "核心指标", "动宾结构", 0]);

    // 写作三列表（| 卡槽名 | 释义 | 例句 |）: 隐藏「例句」列，悬停行时以卡片展示例句并高亮对应短语
    const mkNode = (tag, text = "", childNodes = []) => {
      const classes = new Set();
      const node = {
        nodeType: 1, tagName: tag.toUpperCase(), textContent: text, childNodes, parentElement: null,
        classList: {
          add: (...cs) => cs.forEach(c => classes.add(c)),
          remove: (...cs) => cs.forEach(c => classes.delete(c)),
          contains: (c) => classes.has(c),
          toggle: (c, f) => (f === undefined ? (classes.has(c) ? classes.delete(c) : classes.add(c)) : (f ? classes.add(c) : classes.delete(c))),
        },
        matches(sel) {
          return sel.split(",").some((s) => {
            s = s.trim();
            if (s === "tr.hd-row") return node.tagName === "TR" && classes.has("hd-row");
            if (s === "tr") return node.tagName === "TR";
            if (s === "strong" || s === "b") return node.tagName === s.toUpperCase();
            if (s === "mark" || s === ".cm-highlight") return node.tagName === "MARK" || classes.has("cm-highlight");
            if (s.startsWith(".")) return classes.has(s.slice(1));
            return node.tagName === s.toUpperCase();
          });
        },
        closest(sel) {
          let cur = node;
          while (cur) {
            if (cur.matches && cur.matches(sel)) return cur;
            cur = cur.parentElement;
          }
          return null;
        },
        querySelector: () => null,
        querySelectorAll: () => [],
      };
      for (const c of childNodes) c.parentElement = node;
      return node;
    };
    const mkText = (val) => ({ nodeType: 3, nodeValue: val });
    const th1 = mkNode("th", "图表类型", [mkText("图表类型")]);
    const th2 = mkNode("th", "释义", [mkText("释义")]);
    const th3 = mkNode("th", "例句", [mkText("例句")]);
    const headRow = mkNode("tr", "", [th1, th2, th3]);
    headRow.cells = [th1, th2, th3];
    const strongEl = mkNode("strong", "The line graph", [mkText("The line graph")]);
    const td1 = mkNode("td", "the line chart", [mkText("the line chart")]);
    const td2 = mkNode("td", "线图", [mkText("线图")]);
    const td3 = mkNode("td", "The line graph depicts CO₂.", [strongEl, mkText(" depicts CO₂.")]);
    const dataRow = mkNode("tr", "", [td1, td2, td3]);
    dataRow.cells = [td1, td2, td3];
    dataRow.classList.add("hd-row");
    const exTable = mkNode("table", "", [headRow, dataRow]);
    exTable.classList.add("hd-writing-example-table");
    exTable.querySelector = (sel) => (sel.includes("tr") ? headRow : null);
    headRow.parentElement = exTable;
    dataRow.parentElement = exTable;
    const origAppendText = tip.appendText;
    const attachAppendText = (el) => {
      el.appendText = (t) => { el.textContent += t; el.children.push({ textContent: t }); };
      const origCreateDiv = el.createDiv;
      el.createDiv = (opts) => attachAppendText(origCreateDiv(opts));
      return el;
    };
    attachAppendText(tip);
    await plugin.show(dataRow, td1);
    check("写作三列表悬停行时弹出例句卡片并高亮对应短语", [
      tip.shown,
      Boolean(tip.querySelector(".hd-writing-example-card")),
      tip.querySelector(".hd-writing-ex-hl")?.textContent,
      tip.querySelector(".hd-writing-example-line")?.textContent,
    ], [true, true, "The line graph", " depicts CO₂."]);
    tip.appendText = origAppendText;
  } finally {
    global.document = origDocument;
  }
}

async function checkMeaningClickAndMobileScore() {
  const mkClassList = () => {
    const set = new Set();
    return {
      add: (...cs) => cs.forEach((c) => set.add(c)),
      remove: (...cs) => cs.forEach((c) => set.delete(c)),
      contains: (c) => set.has(c),
      toggle: (c, force) => (force === undefined ? (set.has(c) ? (set.delete(c), false) : (set.add(c), true)) : (force ? (set.add(c), true) : (set.delete(c), false))),
    };
  };
  const mkEl = (tag, text = "", { rect = { left: 100, right: 300, width: 200, top: 40, bottom: 80, height: 40 }, attrs = {} } = {}) => {
    const el = {
      nodeType: 1,
      tagName: tag.toUpperCase(),
      textContent: text,
      style: {},
      dataset: {},
      classList: mkClassList(),
      children: [],
      childNodes: [],
      parentElement: null,
      isConnected: true,
      attributes: { ...attrs },
      getBoundingClientRect: () => rect,
      hasAttribute: (k) => k in el.attributes,
      getAttribute: (k) => el.attributes[k] ?? null,
      appendChild: (c) => { c.parentElement = el; el.children.push(c); el.childNodes.push(c); return c; },
      createDiv: ({ cls = "" } = {}) => {
        const d = mkEl("div", "");
        for (const c of cls.split(/\s+/).filter(Boolean)) d.classList.add(c);
        el.appendChild(d);
        return d;
      },
      remove: () => { el.isConnected = false; },
      contains: (other) => {
        for (let cur = other; cur; cur = cur.parentElement) if (cur === el) return true;
        return false;
      },
      matches: (sel) => sel.split(",").map((s) => s.trim()).some((part) => {
        if (part.startsWith(".")) return el.classList.contains(part.slice(1));
        if (part.includes(".")) {
          const [t, ...cls] = part.split(".");
          return (!t || el.tagName === t.toUpperCase()) && cls.every((c) => el.classList.contains(c));
        }
        if (part.includes("[")) {
          const [t, rest] = part.split("[");
          const attr = rest.replace("]", "");
          return (!t || el.tagName === t.toUpperCase()) && el.hasAttribute(attr);
        }
        return el.tagName === part.toUpperCase();
      }),
      closest: (sel) => {
        for (let cur = el; cur; cur = cur.parentElement) {
          if (cur.matches && cur.matches(sel)) return cur;
        }
        return null;
      },
      querySelector: (sel) => el.querySelectorAll(sel)[0] || null,
      querySelectorAll: (sel) => {
        const out = [];
        const walk = (n) => {
          for (const c of n.children || []) {
            if (c.matches && c.matches(sel)) out.push(c);
            walk(c);
          }
        };
        walk(el);
        return out;
      },
    };
    return el;
  };

  const buildTable = (headers, values, { withAudio = false, livePreview = false } = {}) => {
    const viewRoot = mkEl("div");
    viewRoot.classList.add(livePreview ? "markdown-source-view" : "markdown-preview-view");
    const table = mkEl("table");
    const thead = mkEl("thead");
    const headRow = mkEl("tr");
    const ths = headers.map((h, i) => {
      const th = mkEl("th", h);
      th.cellIndex = i;
      headRow.appendChild(th);
      return th;
    });
    headRow.cells = ths;
    thead.appendChild(headRow);
    table.appendChild(thead);
    const tbody = mkEl("tbody");
    const row = mkEl("tr");
    const tds = values.map((v, i) => {
      const td = mkEl("td", v, { rect: { left: 100 + i * 200, right: 300 + i * 200, width: 200, top: 40, bottom: 80, height: 40 } });
      td.cellIndex = i;
      row.appendChild(td);
      return td;
    });
    if (withAudio) {
      tds[0].attributes["data-audio-bound"] = "1";
    }
    row.cells = tds;
    tbody.appendChild(row);
    table.appendChild(tbody);
    table.tBodies = [tbody];
    viewRoot.appendChild(table);
    return { viewRoot, table, thead, tbody, headRow, row, tds, ths };
  };

  // 1. isScoreMeaningCell & scoreDeltaForPoint
  {
    const tScore = buildTable(["单词", "释义", "拆解", "评分"], ["apple", "n. 苹果", "a fruit", "2"]);
    tScore.tds[1].classList.add("hd-meaning-cell");
    check("含评分表的释义格识别成功", isScoreMeaningCell(tScore.table, tScore.tds[1]), true);
    check("含评分表的词头格不识别为释义评分格", isScoreMeaningCell(tScore.table, tScore.tds[0]), false);
    check("表头格不识别为释义评分格", isScoreMeaningCell(tScore.table, tScore.ths[1]), false);

    // 切换第二列为英意（无 hd-meaning-cell），表头仍为释义 -> 依然识别
    tScore.tds[1].classList.remove("hd-meaning-cell");
    check("第二列切为英意时仍按释义列识别", isScoreMeaningCell(tScore.table, tScore.tds[1]), true);

    // 第三列挂 hd-meaning-cell 时也能识别
    tScore.tds[2].classList.add("hd-meaning-cell");
    check("第三列显示释义时也能识别", isScoreMeaningCell(tScore.table, tScore.tds[2]), true);

    const tNoScore = buildTable(["单词", "释义", "拆解"], ["apple", "n. 苹果", "a fruit"]);
    tNoScore.tds[1].classList.add("hd-meaning-cell");
    check("无评分列时不识别为释义评分格", isScoreMeaningCell(tNoScore.table, tNoScore.tds[1]), false);

    check("点击左半区为 -1", scoreDeltaForPoint(tScore.tds[1], 350), -1);
    check("点击右半区为 +1", scoreDeltaForPoint(tScore.tds[1], 450), 1);
    check("点击正中线为 +1", scoreDeltaForPoint(tScore.tds[1], 400), 1);
  }

  // 2. 桌面端点击释义列左右加减分 + 实时预览拦截 + Alt+Click 放行 + 移动端轻点评分与发音分离
  const origDoc = global.document;
  const origWin = global.window;
  const origEl = global.Element;
  try {
    const docListeners = new Map();
    const winListeners = new Map();
    const addListener = (map, type, fn) => {
      if (!map.has(type)) map.set(type, []);
      map.get(type).push(fn);
    };
    const dispatch = (map, type, evt) => {
      for (const fn of (map.get(type) || [])) {
        fn(evt);
        if (evt._stopImmediate) break;
      }
    };
    const mkEvt = (extra = {}) => ({
      button: 0,
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      shiftKey: false,
      _defaultPrevented: false,
      _stopped: false,
      _stopImmediate: false,
      preventDefault() { this._defaultPrevented = true; },
      stopPropagation() { this._stopped = true; },
      stopImmediatePropagation() { this._stopImmediate = true; },
      ...extra,
    });

    const body = mkEl("body");
    global.Element = Object;
    global.window = {
      innerWidth: 1000,
      innerHeight: 800,
      getSelection: () => ({ toString: () => "" }),
    };
    global.document = {
      body,
      activeElement: null,
      querySelector: () => null,
    };

    const { viewRoot, table, row, tds } = buildTable(["单词", "释义", "拆解", "评分"], ["apple", "n. 苹果", "a fruit", "2"], { withAudio: true, livePreview: true });
    tds[1].classList.add("hd-meaning-cell");
    body.appendChild(viewRoot);

    const view = { file: { path: "a. language/20. resource/02. word/test.md" }, containerEl: viewRoot };
    const host = Object.assign(Object.create(TableScoreEditMethods.prototype), {
      app: {
        workspace: {
          getLeavesOfType: () => [{ view }],
          getActiveViewOfType: () => view,
          on: () => ({}),
        },
        vault: { getAbstractFileByPath: () => null, on: () => ({}) },
      },
      registerDomEvent: (target, type, fn) => addListener(target === global.window ? winListeners : docListeners, type, fn),
      registerEvent: () => {},
    });
    host.setupTableScoreEdit();

    // 桌面端 Live Preview：第一次右半区点击只显示当前分 (2)，并阻止 mousedown 进入编辑
    const md1 = mkEvt({ target: tds[1], clientX: 460, clientY: 60 });
    dispatch(docListeners, "mousedown", md1);
    check("实时预览普通点击释义格阻止 mousedown 进编辑", md1._defaultPrevented && md1._stopped, true);
    dispatch(docListeners, "click", mkEvt({ target: tds[1], clientX: 460, clientY: 60 }));
    check("首次点击释义格仅显示当前分数不改分", [host.scoreBadgeEl.classList.contains("is-visible"), host.scoreBadgeNumEl.textContent, tds[3].textContent], [true, "2", "2"]);

    // 第二次右半区点击 -> +1 (3)
    dispatch(docListeners, "mousedown", mkEvt({ target: tds[1], clientX: 460, clientY: 60 }));
    dispatch(docListeners, "click", mkEvt({ target: tds[1], clientX: 460, clientY: 60 }));
    check("二次点击释义格右半区加分", [host.scoreBadgeNumEl.textContent, tds[3].textContent], ["3", "3"]);

    // 第三次左半区点击 -> -1 (2)
    dispatch(docListeners, "mousedown", mkEvt({ target: tds[1], clientX: 340, clientY: 60 }));
    dispatch(docListeners, "click", mkEvt({ target: tds[1], clientX: 340, clientY: 60 }));
    check("再次点击释义格左半区减分", [host.scoreBadgeNumEl.textContent, tds[3].textContent], ["2", "2"]);

    // Alt+Click 放行以便在实时预览进入编辑
    const mdAlt = mkEvt({ target: tds[1], clientX: 460, clientY: 60, altKey: true });
    dispatch(docListeners, "mousedown", mdAlt);
    check("Alt+Click 放行实时预览编辑", mdAlt._defaultPrevented, false);

    // 拖拽超过 6px 不触发评分
    dispatch(docListeners, "mousedown", mkEvt({ target: tds[1], clientX: 460, clientY: 60 }));
    dispatch(docListeners, "click", mkEvt({ target: tds[1], clientX: 480, clientY: 60 }));
    check("拖拽选字不改分", tds[3].textContent, "2");

    // 移动端：同时挂载 TableSoundPlugin，验证轻点释义格只评分不发音、轻点词头格只发音不评分
    body.classList.add("is-mobile");
    host.hideTableScoreBadge();
    let audioPlayCount = 0;
    tds[0].__tableSoundPlayFn = () => { audioPlayCount++; };

    const TableSound = require("./main.js").TableSound;
    const ts = new TableSound();
    ts.app = host.app;
    ts.manifest = {};
    ts.loadSettings = async () => {};
    ts.addSettingTab = () => {};
    ts.addCommand = () => {};
    ts.register = () => {};
    ts.registerEvent = () => {};
    ts.registerDomEvent = (target, type, fn) => addListener(target === global.window ? winListeners : docListeners, type, fn);
    ts.getManagedContexts = () => [];
    ts.syncViewObservers = () => {};
    ts.requestUpdate = () => {};
    await ts.onload();

    // 移动端轻点释义格右半区：先显分，再点加分，期间不发音
    dispatch(docListeners, "touchstart", mkEvt({ target: tds[1], touches: [{ clientX: 460, clientY: 60 }] }));
    dispatch(docListeners, "touchend", mkEvt({ target: tds[1], changedTouches: [{ clientX: 460, clientY: 60 }] }));
    check("移动端首次轻点释义格显分且不发音", [host.scoreBadgeNumEl.textContent, tds[3].textContent, audioPlayCount], ["2", "2", 0]);

    dispatch(docListeners, "touchstart", mkEvt({ target: tds[1], touches: [{ clientX: 460, clientY: 60 }] }));
    dispatch(docListeners, "touchend", mkEvt({ target: tds[1], changedTouches: [{ clientX: 460, clientY: 60 }] }));
    check("移动端二次轻点释义格右半区加分且不发音", [host.scoreBadgeNumEl.textContent, tds[3].textContent, audioPlayCount], ["3", "3", 0]);

    dispatch(docListeners, "touchstart", mkEvt({ target: tds[1], touches: [{ clientX: 340, clientY: 60 }] }));
    dispatch(docListeners, "touchend", mkEvt({ target: tds[1], changedTouches: [{ clientX: 340, clientY: 60 }] }));
    check("移动端轻点释义格左半区减分且不发音", [host.scoreBadgeNumEl.textContent, tds[3].textContent, audioPlayCount], ["2", "2", 0]);

    // 移动端滑动释义格不触发评分
    dispatch(docListeners, "touchstart", mkEvt({ target: tds[1], touches: [{ clientX: 460, clientY: 60 }] }));
    dispatch(docListeners, "touchmove", mkEvt({ target: tds[1], touches: [{ clientX: 460, clientY: 85 }] }));
    dispatch(docListeners, "touchend", mkEvt({ target: tds[1], changedTouches: [{ clientX: 460, clientY: 85 }] }));
    check("移动端滑动释义格不改分", tds[3].textContent, "2");

    // 移动端轻点词头格依然发音、不改分，同时展示/切换/收起悬浮卡片
    const HighlightDecompose = require("./main.js");
    row.classList.add("hd-row");
    const cardEvents = [];
    host.activeEl = null;
    host.activeCell = null;
    host.show = (el, cell) => {
      host.activeEl = el;
      host.activeCell = cell;
      cardEvents.push(["show", el === row, cell === tds[0]]);
    };
    host.hide = () => {
      host.activeEl = null;
      host.activeCell = null;
      cardEvents.push(["hide"]);
    };
    host.handleMobileWordTap = HighlightDecompose.prototype.handleMobileWordTap;
    ts.onMobileTableTap = (td) => host.handleMobileWordTap(td);

    dispatch(docListeners, "touchstart", mkEvt({ target: tds[0], touches: [{ clientX: 150, clientY: 60 }] }));
    dispatch(docListeners, "touchend", mkEvt({ target: tds[0], changedTouches: [{ clientX: 150, clientY: 60 }] }));
    check("移动端轻点词头格仍触发发音且不改分", [audioPlayCount, tds[3].textContent], [1, "2"]);
    check("移动端轻点词头格发音同时展示悬浮卡片", cardEvents, [["show", true, true]]);

    // 再次轻点同一词头格：继续发音，并收起当前悬浮卡片
    dispatch(docListeners, "touchstart", mkEvt({ target: tds[0], touches: [{ clientX: 150, clientY: 60 }] }));
    dispatch(docListeners, "touchend", mkEvt({ target: tds[0], changedTouches: [{ clientX: 150, clientY: 60 }] }));
    check("移动端再次轻点同一词头格继续发音并收起卡片", [audioPlayCount, cardEvents[cardEvents.length - 1]], [2, ["hide"]]);

    // 轻点词头格打开卡片后，轻点释义格调分会自动收起卡片
    dispatch(docListeners, "touchstart", mkEvt({ target: tds[0], touches: [{ clientX: 150, clientY: 60 }] }));
    dispatch(docListeners, "touchend", mkEvt({ target: tds[0], changedTouches: [{ clientX: 150, clientY: 60 }] }));
    dispatch(docListeners, "touchstart", mkEvt({ target: tds[1], touches: [{ clientX: 460, clientY: 60 }] }));
    dispatch(docListeners, "touchend", mkEvt({ target: tds[1], changedTouches: [{ clientX: 460, clientY: 60 }] }));
    check("移动端打开卡片后轻点释义格收起卡片", [host.activeEl, cardEvents[cardEvents.length - 1]], [null, ["hide"]]);

    // 轻点非词头格（如无评分表里的释义格）不展示卡片且收起已有卡片
    host.activeEl = row;
    host.activeCell = tds[0];
    host.handleMobileWordTap(tds[1]);
    check("移动端轻点非词头格不展示卡片", [host.activeEl, cardEvents[cardEvents.length - 1]], [null, ["hide"]]);

    host.cleanupTableScoreEdit();
  } finally {
    global.document = origDoc;
    global.window = origWin;
    global.Element = origEl;
  }
}

async function checkArticleCardArrowScore() {
  const { TableScoreEditMethods } = require("./src/hd/features/tableScoreEdit");
  const { parseTables } = require("./src/hd/library");
  const { TFile } = require("obsidian");
  const origDoc = global.document;
  const origWin = global.window;
  const origEl = global.Element;
  try {
    const winListeners = new Map();
    const docListeners = new Map();
    const addListener = (map, type, fn) => {
      if (!map.has(type)) map.set(type, []);
      map.get(type).push(fn);
    };
    const dispatch = (map, type, evt) => {
      for (const fn of map.get(type) || []) fn(evt);
    };
    const mkClassList = () => {
      const set = new Set();
      return {
        add(...cs) { cs.forEach((c) => set.add(c)); },
        remove(...cs) { cs.forEach((c) => set.delete(c)); },
        toggle(c, force) {
          if (force === undefined) { if (set.has(c)) { set.delete(c); return false; } set.add(c); return true; }
          if (force) set.add(c); else set.delete(c);
          return !!force;
        },
        contains(c) { return set.has(c); },
      };
    };
    const mkEl = (tag, { cls = "", rect = null } = {}) => {
      const el = {
        nodeType: 1,
        tagName: tag.toUpperCase(),
        parentElement: null,
        children: [],
        style: { display: "" },
        classList: mkClassList(),
        textContent: "",
        isConnected: true,
        _rect: rect || { left: 100, right: 200, top: 80, bottom: 100, width: 100, height: 20 },
        getBoundingClientRect() { return this._rect; },
        appendChild(child) { child.parentElement = this; this.children.push(child); return child; },
        createDiv(opts = {}) {
          const d = mkEl("div", { cls: opts.cls || "" });
          if (opts.text) d.textContent = opts.text;
          return this.appendChild(d);
        },
        closest() { return null; },
        querySelector() { return null; },
        querySelectorAll() { return []; },
        remove() { this.isConnected = false; },
      };
      if (cls) cls.split(/\s+/).filter(Boolean).forEach((c) => el.classList.add(c));
      return el;
    };
    const mkEvt = (extra = {}) => ({
      key: "",
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      shiftKey: false,
      _defaultPrevented: false,
      _stopped: false,
      preventDefault() { this._defaultPrevented = true; },
      stopPropagation() { this._stopped = true; },
      ...extra,
    });

    const articlePath = "a. language/06. reading/04. 分项说明/Manatees.md";
    let fileContent = [
      "# 原文",
      "",
      "Manatees, <u>also known as</u> sea cows, are ==aquatic== mammals.",
      "",
      "# 语块",
      "",
      "| 修饰 | 释义 | 语块 | 评分 |",
      "| --- | --- | --- | --- |",
      "| also known as ... | 也被称为... | Manatees, **also known as** sea cows | 0 |",
      "",
      "# 单词",
      "",
      "| 单词 | 音标 | 释义 | 英意 | 记忆 | 语块 | 评分 |",
      "| --- | --- | --- | --- | --- | --- | --- |",
      "| aquatic | /əˈkwætɪk/ | adj. **水生的** | adj. living in water | aqua(水) | **aquatic** mammals | 1 |",
      "| flipper | /ˈflɪpə(r)/ | n. 鳍肢 | n. a flat body part | flipp | flexible **flippers** | 5 |",
    ].join("\n");

    const parsed = parseTables(fileContent, articlePath);
    const phraseEntry = parsed.find((e) => e.word === "also known as ...");
    const wordEntry = parsed.find((e) => e.word === "aquatic");
    const maxEntry = parsed.find((e) => e.word === "flipper");

    check("parseTables 提取短语表评分与定位元数据", [phraseEntry?.score, phraseEntry?.scoreMeta?.tableIndex, phraseEntry?.scoreMeta?.origIdx, phraseEntry?.scoreMeta?.scoreCol], [0, 0, 0, 3]);
    check("parseTables 提取单词表评分与定位元数据", [wordEntry?.score, wordEntry?.scoreMeta?.tableIndex, wordEntry?.scoreMeta?.origIdx, wordEntry?.scoreMeta?.scoreCol], [1, 1, 0, 6]);

    const body = mkEl("body");
    global.Element = Object;
    global.window = { innerWidth: 1000, innerHeight: 800 };
    global.document = {
      body,
      activeElement: null,
      querySelector: () => null,
      elementFromPoint: () => null,
    };

    const mockFile = Object.assign(Object.create(TFile.prototype), { path: articlePath });
    const view = { file: mockFile, containerEl: mkEl("div") };
    const tip = mkEl("div", { cls: "hd-tooltip", rect: { left: 100, right: 700, top: 120, bottom: 260, width: 600, height: 140 } });
    const markEl = mkEl("mark", { rect: { left: 260, right: 320, top: 96, bottom: 118, width: 60, height: 22 } });
    const phraseEl = mkEl("u", { rect: { left: 160, right: 240, top: 96, bottom: 118, width: 80, height: 22 } });

    const host = Object.assign(Object.create(TableScoreEditMethods.prototype), {
      tip,
      activeEl: markEl,
      activeCell: markEl,
      activeEntry: wordEntry,
      fileEntries: new Map([[articlePath, parsed]]),
      lastMouse: { x: 280, y: 105 },
      app: {
        workspace: {
          getLeavesOfType: () => [{ view }],
          getActiveViewOfType: () => view,
          on: () => ({}),
        },
        vault: {
          getAbstractFileByPath: (p) => (p === articlePath ? mockFile : null),
          process: async (file, fn) => {
            if (file === mockFile) fileContent = fn(fileContent);
          },
        },
      },
      registerDomEvent: (target, type, fn) => addListener(target === global.window ? winListeners : docListeners, type, fn),
      registerEvent: () => {},
    });
    host.setupTableScoreEdit();

    // 1. 悬浮单词显示卡片，首次按 ↑ 只显分 (1) 不改分，且阻止默认滚动
    const up1 = mkEvt({ key: "ArrowUp" });
    dispatch(winListeners, "keydown", up1);
    check("文章悬浮单词卡片首次按上键显分并拦截事件", [up1._defaultPrevented, up1._stopped, host.scoreBadgeEl.classList.contains("is-visible"), host.scoreBadgeNumEl.textContent, wordEntry.score], [true, true, true, "1", 1]);

    // 2. 弹窗可见期间再按 ↑ -> 加分到 2，并写回 Markdown 源码
    const up2 = mkEvt({ key: "ArrowUp" });
    dispatch(winListeners, "keydown", up2);
    check("文章悬浮单词卡片再次按上键加分", [up2._defaultPrevented, host.scoreBadgeNumEl.textContent, wordEntry.score], [true, "2", 2]);
    await host.flushTableScores(articlePath);
    check("文章悬浮单词加分准确写回单词表评分列", fileContent.includes("| aquatic | /əˈkwætɪk/ | adj. **水生的** | adj. living in water | aqua(水) | **aquatic** mammals | 2 |"), true);

    // 3. 按 ↓ -> 减分回到 1
    const dn1 = mkEvt({ key: "ArrowDown" });
    dispatch(winListeners, "keydown", dn1);
    check("文章悬浮单词卡片按下键减分", [host.scoreBadgeNumEl.textContent, wordEntry.score], ["1", 1]);

    // 4. 切换到短语卡片：虽然徽章仍可见，但切换目标后第一下只显分 (0) 不改分
    host.activeEl = phraseEl;
    host.activeCell = phraseEl;
    host.activeEntry = phraseEntry;
    dispatch(winListeners, "keydown", mkEvt({ key: "ArrowUp" }));
    check("切换悬浮短语后首次按上键只显分不改分", [host.scoreBadgeNumEl.textContent, phraseEntry.score], ["0", 0]);
    dispatch(winListeners, "keydown", mkEvt({ key: "ArrowUp" }));
    check("悬浮短语再次按上键加分到 1", [host.scoreBadgeNumEl.textContent, phraseEntry.score], ["1", 1]);
    await host.flushTableScores(articlePath);
    check("文章悬浮短语加分准确写回短语表评分列", fileContent.includes("| also known as ... | 也被称为... | Manatees, **also known as** sea cows | 1 |"), true);

    // 5. 最高分上限提示
    host.activeEl = markEl;
    host.activeCell = markEl;
    host.activeEntry = maxEntry;
    dispatch(winListeners, "keydown", mkEvt({ key: "ArrowUp" }));
    dispatch(winListeners, "keydown", mkEvt({ key: "ArrowUp" }));
    check("文章悬浮卡片达最高分时拦截并提示已是最高分", [host.scoreBadgeNumEl.textContent, host.scoreBadgeHintEl.textContent, maxEntry.score], ["5", "已是最高分", 5]);

    // 6. 词典回退卡片（无 scoreMeta）或卡片隐藏时不拦截上下键
    host.activeEntry = { word: "unknown", decomp: "n. 未知", fromDictionary: "牛津高阶" };
    const dictKey = mkEvt({ key: "ArrowUp" });
    dispatch(winListeners, "keydown", dictKey);
    check("词典回退卡片不拦截上下键", dictKey._defaultPrevented, false);

    host.activeEntry = wordEntry;
    tip.style.display = "none";
    const hiddenKey = mkEvt({ key: "ArrowDown" });
    dispatch(winListeners, "keydown", hiddenKey);
    check("卡片隐藏时不拦截上下键", hiddenKey._defaultPrevented, false);

    host.cleanupTableScoreEdit();
  } finally {
    global.document = origDoc;
    global.window = origWin;
    global.Element = origEl;
  }
}

function checkMorphemeHeadword() {
  const segs = morphemeSegments("conundrum", "**con(共同缠绕)**, **undr(≈ wonder 迷惑)**, -um(名词后缀)<br>难解的谜语、棘手难题");
  check("conundrum 按词根锚点深浅交替", segs.map(s => [s.text, s.isAlt]), [["con", false], ["undr", true], ["um", false]]);

  const dilemma = morphemeSegments("dilemma", "di-(两, 双), **lemma(命题)**<br>进退两难的窘境");
  check("dilemma 前缀为浅词根为深", dilemma.map(s => [s.text, s.isAlt]), [["di", true], ["lemma", false]]);

  const mystery = morphemeSegments("mystery", "**myst(神秘; 关闭)**, -ery(场所, 行为, 行业)<br>神秘莫测的谜团");
  check("mystery 词根为深后缀为浅", mystery.map(s => [s.text, s.isAlt]), [["myst", false], ["ery", true]]);

  const fallback = morphemeSegments("conundrums", "**con(共同缠绕)**, **undr(≈ wonder 迷惑)**, -um(名词后缀)");
  check("屈折变化无法完整拼回时保持纯文本", fallback, [{ text: "conundrums", isPart: false, isAlt: false }]);

  const empty = morphemeSegments("simple", "");
  check("无记忆拆解时保持纯文本", empty, [{ text: "simple", isPart: false, isAlt: false }]);
}

checkArticleRefresh().then(checkCentralLibraries).then(checkCardSources).then(checkListeningCards).then(checkInitialHighlightSettings).then(checkAdverbLookup).then(checkVocabColumn2Memory).then(checkWritingSlotHover).then(checkMeaningClickAndMobileScore).then(checkArticleCardArrowScore).then(checkMorphemeHeadword).then(() => {
if (failures.length) {
  console.error(`\n✗ ${failures.length} 个用例失败（共 ${passed + failures.length} 个）：\n`);
  console.error(failures.join("\n"));
  process.exit(1);
}
console.log(`✓ 全部 ${passed} 个用例通过`);
}).catch(error => { console.error(error); process.exitCode = 1; });
