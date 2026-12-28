const { scanTables } = require("./parse");
const { FILE_SCOPE_PREFIX, isFileScope } = require("./multiDeck");

const HEADING_PREFIX = "heading:";
const HEADINGS_PREFIX = "headings:";
const headingScopeKey = (heading) => `${HEADING_PREFIX}${heading}`;
const isHeadingScope = (key) => typeof key === "string" && key.startsWith(HEADING_PREFIX);
const isHeadingsScope = (key) => typeof key === "string" && key.startsWith(HEADINGS_PREFIX);
const isAnyHeadingScope = (key) => isHeadingScope(key) || isHeadingsScope(key);

function decodeHeadingScopes(key) {
  if (isHeadingScope(key)) return [key.slice(HEADING_PREFIX.length)];
  if (isHeadingsScope(key)) {
    try {
      const list = JSON.parse(key.slice(HEADINGS_PREFIX.length));
      if (Array.isArray(list)) return list.filter((s) => typeof s === "string" && s);
    } catch { /* ignore */ }
  }
  return [];
}

function encodeHeadingScopes(headings) {
  const unique = [...new Set(headings.filter(Boolean))];
  if (!unique.length) return null;
  if (unique.length === 1) return headingScopeKey(unique[0]);
  return `${HEADINGS_PREFIX}${JSON.stringify(unique)}`;
}

// 表格身份来自标题、首列表头与同名表顺序; 不依赖渲染出的表格数量。
function tableScopes(cards) {
  const groups = new Map();
  for (const card of cards) {
    if (!groups.has(card.tableKey)) groups.set(card.tableKey, {
      key: card.tableKey, heading: card.tableHeading, header: card.tableHeader,
      line: card.tableStart, end: card.line, count: 0,
    });
    const group = groups.get(card.tableKey);
    group.count++;
    group.end = Math.max(group.end, card.line);
  }
  const tables = [...groups.values()];
  for (const table of tables) {
    const siblings = tables.filter(t => t.heading === table.heading);
    table.label = table.heading || table.header;
    if (table.heading && siblings.length > 1) table.label += ` · ${table.header}`;
    const same = siblings.filter(t => t.header === table.header);
    if (same.length > 1) table.label += ` ${same.indexOf(table) + 1}`;
  }
  return tables;
}

// 按标题合并: 同一标题下的所有表格作为一个卡片组。
function headingScopes(cards) {
  const groups = new Map();
  for (const card of cards) {
    if (!card.tableHeading) continue;
    const key = headingScopeKey(card.tableHeading);
    if (!groups.has(key)) groups.set(key, {
      key,
      heading: card.tableHeading,
      label: card.tableHeading,
      line: card.tableStart,
      end: card.line,
      count: 0,
      tables: new Set(),
    });
    const group = groups.get(key);
    group.count++;
    group.end = Math.max(group.end, card.line);
    if (card.tableKey) group.tables.add(card.tableKey);
  }
  return [...groups.values()].map(({ tables, ...group }) => ({ ...group, tableCount: tables.size }));
}

const scanTableScopes = (markdown, opts) => tableScopes(scanTables(markdown, opts));

function scopeCards(cards, key) {
  if (key == null) return cards;
  if (isFileScope(key)) {
    const path = key.slice(FILE_SCOPE_PREFIX.length);
    return cards.filter(c => c.sourcePath === path);
  }
  if (isHeadingScope(key)) {
    const heading = key.slice(HEADING_PREFIX.length);
    return cards.filter(c => c.tableHeading === heading);
  }
  if (isHeadingsScope(key)) {
    const set = new Set(decodeHeadingScopes(key));
    return cards.filter(c => set.has(c.tableHeading));
  }
  return cards.filter(c => c.tableKey === key);
}

module.exports = {
  tableScopes,
  headingScopes,
  headingScopeKey,
  isHeadingScope,
  isHeadingsScope,
  isAnyHeadingScope,
  decodeHeadingScopes,
  encodeHeadingScopes,
  scanTableScopes,
  scopeCards,
};
