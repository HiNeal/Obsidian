// 意群列的表头: 现在写「语块」, 旧表头「意群」仍认 (两种表头在插件里等价)。
const CHUNK_HEADERS = ["语块", "意群"];

const isChunkHeader = (name) => CHUNK_HEADERS.includes(name);

module.exports = { CHUNK_HEADERS, isChunkHeader };
