// 录音: 只播放 20. resource/<笔记路径>/audio/ 里已有的文件。缺失或损坏就跳过, 不合成语音, 不朗读释义。
// 目录清单每个卡组只列一次 (vault.adapter.list, 桌面与手机都可用), 之后的查找全在内存里。

const { SCOPE_PREFIX, AUDIO_ROOT, AUDIO_EXTENSIONS, LISTENING_CENTRAL, AUDIO_ITEM_TIMEOUT } = require("./constants");
const { slugVariants } = require("./text");

const key = (name) => name.normalize("NFC").toLowerCase();

class AudioLibrary {
  constructor(app) {
    this.app = app;
    this.listings = new Map(); // dir -> Promise<Map<小写文件名, vault 路径>>
  }

  clear() { this.listings.clear(); }

  list(dir) {
    if (!this.listings.has(dir)) this.listings.set(dir, this.readDir(dir));
    return this.listings.get(dir);
  }

  async readDir(dir) {
    const files = new Map();
    try {
      const adapter = this.app.vault.adapter;
      if (!(await adapter.exists(dir))) return files;
      for (const path of (await adapter.list(dir)).files) {
        const name = path.split("/").pop();
        if (AUDIO_EXTENSIONS.some((ext) => name.toLowerCase().endsWith(ext))) files.set(key(name), path);
      }
    } catch (e) { /* 读不到就当没有音频 */ }
    return files;
  }

  /** 笔记路径 → 音频目录。集中听力词块按行来源; 阅读笔记额外试去掉 (Cxx-Test x-Passage x) 的标题。 */
  directoriesFor(deckPath, card) {
    const owner = (card && card.sourcePath) || deckPath;
    let note = owner;
    if (card.source) note = card.source;
    else if (LISTENING_CENTRAL.test(owner) && card.h1 && card.h1 !== "音义词块") note = `05. listening/${card.h1}.md`;
    const rel = note.replace(new RegExp(`^${SCOPE_PREFIX.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`), "").replace(/\.md$/i, "");
    const dirs = [`${AUDIO_ROOT}/${rel}/audio`];
    if (/^(06\. reading|10\. practice\/reading|11\. passages)\//.test(rel)) {
      const clean = rel.replace(/\s+\([^/]*\)$/, "");
      if (clean !== rel) dirs.push(`${AUDIO_ROOT}/${clean}/audio`);
    }
    return dirs;
  }

  async find(dirs, text) {
    const raw = (text || "").trim().replace(/^\/+|\/+$/g, "").trim();
    const slugs = slugVariants(text);
    for (const dir of dirs) {
      const files = await this.list(dir);
      if (!files.size) continue;
      if (raw) {
        // 先试原样文件名 (如音标 iː.mp3 / eɪ.mp3 / tʃ.mp3), 避免 toSlug 丢失 IPA 字符后误命中 e.mp3 / t.mp3
        const rawNorm = raw.replace(/ɡ/g, "g").replace(/:/g, "ː");
        const rawCandidates = rawNorm === raw ? [raw] : [raw, rawNorm];
        for (const cand of rawCandidates) {
          for (const ext of AUDIO_EXTENSIONS) {
            const hit = files.get(key(cand + ext));
            if (hit) return hit;
          }
        }
      }
      for (const slug of slugs) {
        // 单词录音优先; 短语词条的录音按 chunk_ 命名, 作为后备
        const bases = [slug, `chunk_${slug}`, `cs_${slug}`];
        for (const base of bases) {
          for (const ext of AUDIO_EXTENSIONS) {
            const hit = files.get(key(base + ext));
            if (hit) return hit;
          }
        }
      }
    }
    return null;
  }

  /** 把复合音标 (如 eɪk / kw / bl) 贪心拆成目录中已有的单音标录音序列。 */
  splitPhonemes(raw, files) {
    const clean = (raw || "").replace(/[ˈˌ()\s]/g, "").replace(/ɡ/g, "g").replace(/:/g, "ː");
    if (!clean) return [];
    const hits = [];
    let pos = 0;
    while (pos < clean.length) {
      let matched = null;
      let step = 0;
      for (const len of [2, 1]) {
        if (pos + len > clean.length) continue;
        const part = clean.slice(pos, pos + len);
        for (const ext of AUDIO_EXTENSIONS) {
          const hit = files.get(key(part + ext));
          if (hit) { matched = hit; step = len; break; }
        }
        if (matched) break;
      }
      if (!matched) return [];
      hits.push(matched);
      pos += step;
    }
    return hits;
  }

  async findMany(dirs, text) {
    const exact = await this.find(dirs, text);
    if (exact) return [exact];
    const raw = (text || "").trim().replace(/^\/+|\/+$/g, "").trim();
    if (!raw) return [];
    for (const dir of dirs) {
      const files = await this.list(dir);
      if (!files.size) continue;
      const parts = this.splitPhonemes(raw, files);
      if (parts.length) return parts;
    }
    return [];
  }

  /** 只播单词本身的录音 (中英反面卡播英文格; 多音标卡依次播放全部音标)。返回可直接给 <audio> 的资源地址, 没有录音时为空数组。 */
  async urlsFor(deckPath, card) {
    const dirs = this.directoriesFor(deckPath, card);
    if (Array.isArray(card.audioItems) && card.audioItems.length) {
      const paths = [];
      for (const item of card.audioItems) {
        const found = await this.findMany(dirs, item);
        for (const p of found) paths.push(p);
      }
      return paths.map((p) => this.app.vault.adapter.getResourcePath(p));
    }
    const path = await this.find(dirs, card.audioText || card.word);
    return path ? [this.app.vault.adapter.getResourcePath(path)] : [];
  }
}

let activePlayer = null;

class Player {
  constructor() {
    this.audio = null;
    this.generation = 0;
    this.abort = null;
  }

  ensureAudio() {
    if (!this.audio) {
      this.audio = new Audio();
      this.audio.preload = "auto";
    }
    return this.audio;
  }

  stop() {
    if (activePlayer === this) activePlayer = null;
    this.generation++;
    if (this.abort) { this.abort(); this.abort = null; }
    if (this.audio) {
      try { this.audio.pause(); } catch (e) { /* ignore */ }
    }
  }

  /** 依次播放; 全部结束 (坏文件跳过) 返回 true, 被 stop() 打断返回 false。 */
  async play(urls) {
    if (activePlayer && activePlayer !== this) activePlayer.stop();
    this.stop();
    if (!urls || !urls.length) return true;
    activePlayer = this;
    const generation = this.generation;
    for (const url of urls) {
      if (generation !== this.generation) return false;
      await this.playOne(url);
    }
    if (activePlayer === this && generation === this.generation) activePlayer = null;
    return generation === this.generation;
  }

  playOne(url) {
    return new Promise((resolve) => {
      const audio = this.ensureAudio();
      let timer = null;
      const finish = () => {
        clearTimeout(timer);
        audio.onended = audio.onerror = null;
        if (this.abort === finish) this.abort = null;
        try { audio.pause(); } catch (e) { /* ignore */ }
        resolve();
      };
      timer = setTimeout(finish, AUDIO_ITEM_TIMEOUT);
      audio.onended = finish;
      audio.onerror = finish;
      this.abort = finish;
      if (audio.src !== url) audio.src = url;
      else audio.currentTime = 0;
      audio.play().catch(finish);
    });
  }
}

module.exports = { AudioLibrary, Player };
