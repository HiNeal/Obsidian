// 意群列的表头: 现在写「语块」, 旧表头「意群」仍认 (两种表头在插件里等价)。
const CHUNK_HEADERS = ["语块", "意群"];
const PHRASE_CATEGORY_HEADERS = ["对象", "动作", "修饰", "关系", "句型"];

const isChunkHeader = (name) => CHUNK_HEADERS.includes(name);
const isPhraseCategoryHeader = (name) => PHRASE_CATEGORY_HEADERS.includes(name);
const isPhraseHeadHeader = (name) => name === "短语" || name === "表达" || isPhraseCategoryHeader(name);

module.exports = { CHUNK_HEADERS, PHRASE_CATEGORY_HEADERS, isChunkHeader, isPhraseCategoryHeader, isPhraseHeadHeader };
