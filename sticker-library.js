// Private, independently persisted Telegram sticker catalogue. Legacy name -> entry
// registries remain readable; stable IDs survive renames and process restarts.
import fs from "node:fs";
import path from "node:path";
import { createHash, randomBytes } from "node:crypto";

const ID = /^s-[a-f0-9]{12}$/;
const own = (o, k) => Object.hasOwn(o, k);
const normalized = (s) => String(s).normalize("NFKC").toLowerCase().replace(/[\s\p{P}\p{S}]/gu, "");
const clone = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, { ...v, aliases: [...(v.aliases || [])] }]));

export function stickerName(value) {
  if (typeof value !== "string") throw new Error("名字需要是文字。");
  const name = value.normalize("NFC").trim();
  if (!name || [...name].length > 32 || /[\[\]【】\r\n\x00-\x1f\x7f]/u.test(name) || ID.test(name) || /^\d+$/.test(name)) {
    throw new Error("名字请用 1–32 个字，不含方括号、换行或保留编号。");
  }
  return name;
}

function similarity(a, b) {
  a = [...a]; b = [...b];
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) row[j] = Math.min(row[j - 1] + 1, prev[j] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = row;
  }
  return 1 - prev[b.length] / Math.max(a.length, b.length, 1);
}

export class StickerLibrary {
  constructor({ file, log = () => {} }) {
    this.file = file;
    this.log = log;
    this.entries = {};
    this.error = null;
    this.reload();
  }

  reload() {
    try {
      let entries;
      try { entries = JSON.parse(fs.readFileSync(this.file, "utf8")); }
      catch (e) { if (e.code !== "ENOENT") throw e; entries = {}; }
      if (!entries || typeof entries !== "object" || Array.isArray(entries)) throw new Error("invalid registry");
      const converted = {};
      const used = new Set();
      const numbers = new Set();
      let nextNumber = Math.max(0, ...Object.values(entries).map(e => Number.isSafeInteger(e?.number) ? e.number : 0)) + 1;
      let migrated = false;
      for (const [name, raw] of Object.entries(entries)) {
        const item = typeof raw === "string" ? { file_id: raw } : raw;
        if (!item || typeof item !== "object" || Array.isArray(item)) throw new Error("invalid sticker entry");
        let id = item.id;
        if (!ID.test(id || "") || used.has(id)) {
          id = "s-" + createHash("sha256").update(name + "\0" + (item.file_unique_id || item.file_id || item.file || "")).digest("hex").slice(0, 12);
          while (used.has(id)) id = "s-" + randomBytes(6).toString("hex");
          migrated = true;
        }
        used.add(id);
        let number = item.number;
        if (!Number.isSafeInteger(number) || number < 1 || numbers.has(number)) {
          number = nextNumber++; migrated = true;
        }
        numbers.add(number);
        Object.defineProperty(converted, name, { value: { ...item, id,
          number, description: typeof item.description === "string" ? item.description.slice(0, 160) : "",
          aliases: Array.isArray(item.aliases) ? item.aliases.filter(x => typeof x === "string") : [],
          ai_enabled: item.ai_enabled !== false }, enumerable: true, configurable: true, writable: true });
      }
      // Persist the migration before exposing IDs. A bad/unwritable registry is
      // never replaced by an empty catalogue on the next management operation.
      if (migrated) this.commit(converted);
      else this.entries = converted;
      if (numbers.size) this.reserveNumber(Math.max(...numbers));
      this.error = null;
      return true;
    } catch (e) {
      this.error = "表情包库暂时读写失败，请检查存储；原文件没有被清空。";
      this.log("[sticker] registry unavailable", e.code || "invalid_data");
      return false;
    }
  }

  check() { if (this.error) throw new Error(this.error); }

  reserveNumber(atLeast) {
    let sequence = 0;
    try { sequence = +fs.readFileSync(this.file + ".sequence", "utf8"); }
    catch (e) { if (e.code !== "ENOENT") throw e; }
    if (!Number.isSafeInteger(sequence) || sequence < 0) throw new Error("表情编号记录损坏，请检查存储。");
    if (sequence >= atLeast) return sequence;
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = this.file + ".sequence." + randomBytes(6).toString("hex") + ".tmp";
    try {
      fs.writeFileSync(tmp, String(atLeast), { mode: 0o600, flag: "wx" });
      fs.renameSync(tmp, this.file + ".sequence");
    } finally { try { fs.unlinkSync(tmp); } catch {} }
    return atLeast;
  }

  commit(entries) {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = this.file + "." + randomBytes(6).toString("hex") + ".tmp";
    try {
      fs.writeFileSync(tmp, JSON.stringify(entries, null, 2) + "\n", { mode: 0o600, flag: "wx" });
      fs.renameSync(tmp, this.file);
      this.entries = entries;
    } catch (e) {
      try { fs.unlinkSync(tmp); } catch {}
      throw e;
    }
  }

  records({ aiOnly = false } = {}) {
    this.check();
    return Object.entries(this.entries).filter(([, e]) => !aiOnly || e.ai_enabled).map(([name, e]) => ({ ...e, name }));
  }

  find(identifier, { aiOnly = false } = {}) {
    this.check();
    if (typeof identifier !== "string" || !identifier.trim()) return null;
    const query = identifier.trim();
    const rows = this.records({ aiOnly });
    return rows.find(e => e.id === query || (/^\d+$/.test(query) && e.number === Number(query))) || rows.find(e => e.name === query)
      || rows.find(e => e.aliases.includes(query)) || null;
  }

  byFile(sticker) {
    return this.records().find(e => (sticker.file_unique_id && e.file_unique_id === sticker.file_unique_id)
      || (sticker.file_id && e.file_id === sticker.file_id)) || null;
  }

  public(item) {
    return { id: item.id, number: String(item.number).padStart(3, "0"), name: item.name,
      description: item.description || "", kind: item.kind || "sticker", emoji: item.emoji || "", ai_enabled: !!item.ai_enabled,
      animated: !!(item.is_animated || item.is_video) };
  }

  search(query = "", { limit = 12, offset = 0, aiOnly = false } = {}) {
    this.check();
    if (typeof query !== "string" || [...query].length > 64) throw new Error("搜索词最多 64 个字。");
    limit = Math.min(20, Math.max(1, Number.isInteger(limit) ? limit : 12));
    offset = Math.max(0, Number.isInteger(offset) ? offset : 0);
    const q = normalized(query);
    let rows = this.records({ aiOnly }).map(item => {
      const labels = [item.name, ...item.aliases, item.description || ""].map(normalized);
      const score = !query.trim() ? 1 : item.id === query.trim() || (/^\d+$/.test(query.trim()) && item.number === Number(query.trim())) ? 2 : Math.max(...labels.map(n =>
        n === q ? 1.5 : q && n.includes(q) ? 1.1 + Math.min(q.length / Math.max(n.length, 1), 1) / 10 : q ? similarity(q, n) : 0));
      return { item, score };
    }).filter(x => x.score >= 0.4);
    rows.sort((a, b) => b.score - a.score);
    return { total: rows.length, offset, items: rows.slice(offset, offset + limit).map(x => this.public(x.item)),
      next_offset: offset + limit < rows.length ? offset + limit : null };
  }

  assertFree(name, exceptId = "") {
    const other = this.records().find(e => e.id !== exceptId && (e.name === name || e.aliases.includes(name)));
    if (other) throw new Error(`「${name}」已被 ${other.id} 使用，请换一个名字。`);
  }

  add(name, sticker) {
    this.check(); name = stickerName(name); this.assertFree(name);
    if (!sticker?.file_id || typeof sticker.file_id !== "string") throw new Error("请先发一张 Telegram 贴纸，再回复它起名字。");
    const duplicate = this.byFile(sticker);
    if (duplicate) throw new Error(`这张已收藏为「${duplicate.name}」(${duplicate.id})，可以给它改名。`);
    if (this.records().length >= 1000) throw new Error("表情包库已满 1000 张，请先整理。");
    return this.insert(name, { file_id: sticker.file_id,
      file_unique_id: sticker.file_unique_id || "", emoji: sticker.emoji || "",
      is_animated: !!sticker.is_animated, is_video: !!sticker.is_video });
  }

  insert(name, fields) {
    this.check(); name = stickerName(name); this.assertFree(name);
    if (this.records().length >= 1000) throw new Error("表情包库已满 1000 张，请先整理。");
    const entries = clone(this.entries);
    const ids = new Set(this.records().map(x => x.id));
    let id;
    do { id = "s-" + randomBytes(6).toString("hex"); } while (ids.has(id));
    const maxNumber = Math.max(0, ...this.records().map(x => x.number || 0));
    const sequence = this.reserveNumber(maxNumber);
    const number = Math.max(sequence, maxNumber) + 1;
    // Reserve first; failed saves may leave a gap, but deleted IDs are never reused.
    this.reserveNumber(number);
    Object.defineProperty(entries, name, { value: { ...fields, id, number, description: fields.description || "",
      ai_enabled: fields.ai_enabled !== false, aliases: [], added: new Date().toISOString() }, enumerable: true, configurable: true, writable: true });
    this.commit(entries);
    return this.find(id);
  }

  edit(identifier, { name, description, ai_enabled }) {
    const item = this.find(identifier);
    if (!item) throw new Error("没有这张表情包。");
    const nextName = name === undefined ? item.name : stickerName(name);
    this.assertFree(nextName, item.id);
    if (description !== undefined && (typeof description !== "string" || [...description].length > 160)) throw new Error("描述最多 160 个字。");
    if (ai_enabled !== undefined && typeof ai_enabled !== "boolean") throw new Error("AI 使用开关不正确。");
    const entries = clone(this.entries), record = entries[item.name];
    delete entries[item.name];
    Object.defineProperty(entries, nextName, { value: { ...record,
      aliases: [...new Set([...record.aliases, item.name])].filter(x => x !== nextName),
      description: description === undefined ? record.description : description.trim(),
      ai_enabled: ai_enabled === undefined ? record.ai_enabled : ai_enabled,
    }, enumerable: true, configurable: true, writable: true });
    this.commit(entries);
    return this.find(item.id);
  }

  rename(identifier, value) {
    const item = this.find(identifier);
    if (!item) throw new Error("没有这张表情包，请先按编号或名字查找。");
    const name = stickerName(value); this.assertFree(name, item.id);
    const entries = clone(this.entries);
    const record = entries[item.name];
    delete entries[item.name];
    Object.defineProperty(entries, name, { value: { ...record,
      aliases: [...new Set([...record.aliases, item.name])].filter(x => x !== name) }, enumerable: true, configurable: true, writable: true });
    this.commit(entries);
    return this.find(item.id);
  }

  remove(identifier) {
    const item = this.find(identifier);
    if (!item) throw new Error("没有这张表情包。");
    const entries = clone(this.entries); delete entries[item.name]; this.commit(entries);
    return item;
  }

  update(identifier, patch) {
    const item = this.find(identifier);
    if (!item) throw new Error("没有这张表情包。");
    const entries = clone(this.entries);
    for (const key of ["file_id", "ai_enabled"]) if (own(patch, key)) entries[item.name][key] = patch[key];
    this.commit(entries);
    return this.find(item.id);
  }
}
