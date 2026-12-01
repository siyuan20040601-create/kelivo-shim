import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { StickerLibrary } from "../sticker-library.js";

function setup(t, data) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sticker-library-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "stickers.json");
  if (data !== undefined) fs.writeFileSync(file, typeof data === "string" ? data : JSON.stringify(data));
  return { file, library: new StickerLibrary({ file }) };
}
const sticker = (id, extra = {}) => ({ file_id: "file-" + id, file_unique_id: "unique-" + id, emoji: "🥰", ...extra });

test("legacy registry migrates without losing file handles; IDs and aliases survive renames/restart", t => {
  const { file, library } = setup(t, { 抱抱: { file_id: "old", file: "hug.webp", custom: 7 }, 晚安: "old-night" });
  const id = library.find("抱抱").id;
  assert.match(id, /^s-[a-f0-9]{12}$/);
  assert.equal(library.find("晚安").file_id, "old-night");
  library.rename(id, "抱紧你");
  const restarted = new StickerLibrary({ file });
  assert.equal(restarted.find("抱紧你").id, id);
  assert.equal(restarted.find("抱抱").id, id);
  assert.equal(restarted.find(id).file, "hug.webp");
  assert.equal(restarted.find(id).custom, 7);
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
});

test("keyword/typo candidates are ranked, paginated and cannot resolve to a send by accident", t => {
  const { library } = setup(t);
  const hug = library.add("抱抱", sticker(1));
  library.add("开心抱抱", sticker(2));
  library.add("晚安", sticker(3));
  assert.equal(library.search(hug.id).items[0].id, hug.id);
  assert.equal(library.search("抱抱").items[0].id, hug.id);
  assert.equal(library.search("抱保").items[0].id, hug.id);
  assert.equal(library.find("抱保"), null);
  const first = library.search("", { limit: 2 });
  assert.equal(first.total, 3); assert.equal(first.next_offset, 2);
  assert.equal(library.search("", { limit: 2, offset: 2 }).items.length, 1);
  library.update(hug.id, { ai_enabled: false });
  assert.equal(library.find(hug.id, { aiOnly: true }), null);
  assert.ok(!library.search("抱抱", { aiOnly: true }).items.some(x => x.id === hug.id));
  assert.ok(library.find(hug.id), "user can still access their own sticker");
});

test("duplicate names/media never overwrite; unusual object keys remain data", t => {
  const { library } = setup(t);
  library.add("抱抱", sticker(1));
  assert.throws(() => library.add("抱抱", sticker(2)), /已被/);
  assert.throws(() => library.add("另一个名字", sticker(1)), /已收藏/);
  const special = library.add("__proto__", sticker(4));
  assert.equal(library.find(special.id).name, "__proto__");
  library.rename(special.id, "constructor");
  assert.equal(library.find(special.id).name, "constructor");
  library.remove(special.id);
  assert.equal(library.find(special.id), null);
  assert.equal(library.find("toString"), null);
});

test("bad data is never silently replaced and failed writes never change the active catalogue", t => {
  const { file, library } = setup(t, "{broken");
  assert.ok(library.error);
  assert.throws(() => library.add("抱抱", sticker(1)), /读写失败/);
  assert.equal(fs.readFileSync(file, "utf8"), "{broken");
  fs.writeFileSync(file, "{}"); assert.equal(library.reload(), true);
  const item = library.add("抱抱", sticker(1));
  fs.unlinkSync(file); fs.mkdirSync(file);
  assert.throws(() => library.rename(item.id, "抱紧你"));
  assert.equal(library.find(item.id).name, "抱抱");
  assert.ok(fs.readdirSync(path.dirname(file)).every(name => ["stickers.json", "stickers.json.sequence"].includes(name)));
});

test("animated/video stickers are retained and removed IDs are not reused", t => {
  const { library } = setup(t);
  const a = library.add("跳舞", sticker(1, { is_video: true }));
  assert.equal(library.public(a).animated, true);
  library.remove(a.id);
  assert.notEqual(library.add("跳舞", sticker(1, { is_animated: true })).id, a.id);
  for (const bad of ["", "x\ny", "[名字]", "好".repeat(33), "s-123456789abc"]) assert.throws(() => library.add(bad, sticker(9)));
});
