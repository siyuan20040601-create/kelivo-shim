// Static uploads keep the actual pixels; labels never replace the image sent to AI.
import fs from "node:fs";
import path from "node:path";
import { createHash, randomBytes } from "node:crypto";
import { stickerName } from "./sticker-library.js";

export const MAX_STICKER_IMAGE_BYTES = 512 * 1024;

export function inspectStaticImage(raw) {
  if (!Buffer.isBuffer(raw) || raw.length < 24 || raw.length > MAX_STICKER_IMAGE_BYTES) throw new Error("图片为空或超过 512KB。");
  let width, height, mediaType, extension;
  if (raw.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) {
    if (raw.toString("ascii", 12, 16) !== "IHDR") throw new Error("PNG 文件不完整。");
    width = raw.readUInt32BE(16); height = raw.readUInt32BE(20); mediaType = "image/png"; extension = "png";
    let at = 8, ended = false, pixels = false;
    while (at + 12 <= raw.length) {
      const size = raw.readUInt32BE(at), name = raw.toString("ascii", at + 4, at + 8);
      if (at + size + 12 > raw.length) throw new Error("PNG 文件不完整。");
      if (name === "acTL") throw new Error("基础版先只收静态图片。");
      if (name === "IDAT") pixels = true;
      at += size + 12;
      if (name === "IEND") { ended = true; break; }
    }
    if (!ended || !pixels) throw new Error("PNG 文件不完整。");
  } else if (raw[0] === 255 && raw[1] === 216 && raw.at(-2) === 255 && raw.at(-1) === 217) {
    mediaType = "image/jpeg"; extension = "jpg";
    for (let at = 2; at + 4 <= raw.length;) {
      if (raw[at++] !== 255) throw new Error("JPEG 文件不完整。");
      while (raw[at] === 255) at++;
      const marker = raw[at++];
      if (marker === 218 || marker === 217) break;
      const size = raw.readUInt16BE(at);
      if (size < 2 || at + size > raw.length) throw new Error("JPEG 文件不完整。");
      if ([192, 193, 194, 195, 197, 198, 199, 201, 202, 203, 205, 206, 207].includes(marker)) {
        if (size < 8) throw new Error("JPEG 文件不完整。");
        height = raw.readUInt16BE(at + 3); width = raw.readUInt16BE(at + 5); break;
      }
      at += size;
    }
  } else if (raw.toString("ascii", 0, 4) === "RIFF" && raw.toString("ascii", 8, 12) === "WEBP") {
    mediaType = "image/webp"; extension = "webp";
    if (raw.readUInt32LE(4) + 8 !== raw.length) throw new Error("WebP 文件不完整。");
    const chunk = raw.toString("ascii", 12, 16);
    if (chunk === "VP8X" && raw.length >= 30) {
      if (raw[20] & 2) throw new Error("基础版先只收静态图片。");
      width = raw.readUIntLE(24, 3) + 1; height = raw.readUIntLE(27, 3) + 1;
    } else if (chunk === "VP8 " && raw.length >= 30 && raw[23] === 157 && raw[24] === 1 && raw[25] === 42) {
      width = raw.readUInt16LE(26) & 16383; height = raw.readUInt16LE(28) & 16383;
    } else if (chunk === "VP8L" && raw.length >= 25 && raw[20] === 47) {
      width = (raw[21] | ((raw[22] & 63) << 8)) + 1;
      height = ((raw[22] >> 6) | (raw[23] << 2) | ((raw[24] & 15) << 10)) + 1;
    }
    let at = 12, frame = false;
    while (at + 8 <= raw.length) {
      const name = raw.toString("ascii", at, at + 4), size = raw.readUInt32LE(at + 4);
      if (at + 8 + size > raw.length) throw new Error("WebP 文件不完整。");
      if (name === "ANIM" || name === "ANMF") throw new Error("基础版先只收静态图片。");
      if (name === "VP8 " || name === "VP8L") frame = true;
      at += 8 + size + (size % 2);
    }
    if (!frame || at !== raw.length) throw new Error("WebP 文件不完整。");
  } else throw new Error("请选择 PNG、JPG 或静态 WebP 图片。");
  if (!(width > 0 && height > 0 && width <= 512 && height <= 512)) throw new Error("图片请先缩放到 512 像素以内。");
  return { width, height, mediaType, extension };
}

export function decodeImageData(value) {
  if (typeof value !== "string" || value.length > 720000) throw new Error("图片数据不正确或过大。");
  const match = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/]+={0,2})$/.exec(value);
  if (!match) throw new Error("图片数据不正确。");
  const raw = Buffer.from(match[2], "base64"), info = inspectStaticImage(raw);
  if (info.mediaType !== match[1] || raw.toString("base64") !== match[2]) throw new Error("图片类型不正确。");
  return { raw, ...info };
}

export class StaticStickerImages {
  constructor({ directory, library }) { this.directory = directory; this.library = library; }

  file(name) {
    if (!/^[a-f0-9]{64}\.(?:webp|png|jpg)$/.test(name || "")) throw new Error("图片不存在。");
    return path.join(this.directory, name);
  }

  add({ name, description = "", image, photo, ai_enabled = true }) {
    name = stickerName(name); this.library.assertFree(name);
    if (typeof description !== "string" || [...description].length > 160) throw new Error("描述最多 160 个字。");
    if (typeof ai_enabled !== "boolean") throw new Error("AI 使用开关不正确。");
    const original = decodeImageData(image), jpeg = decodeImageData(photo);
    if (original.mediaType === "image/jpeg" || jpeg.mediaType !== "image/jpeg") throw new Error("需要静态 PNG/WebP 原图和 JPEG 聊天预览。");
    if (original.width !== jpeg.width || original.height !== jpeg.height) throw new Error("原图和聊天预览的尺寸不一致。");
    if (Math.max(original.width, original.height) !== 512) throw new Error("表情图的长边需要是 512 像素。");
    const digest = createHash("sha256").update(original.raw).digest("hex");
    const duplicate = this.library.records().find(x => x.image_hash === digest);
    if (duplicate) throw new Error(`这张已收藏为「${duplicate.name}」。`);
    const imageFile = digest + "." + original.extension;
    const photoHash = createHash("sha256").update(jpeg.raw).digest("hex"), photoFile = photoHash + ".jpg";
    fs.mkdirSync(this.directory, { recursive: true });
    const created = [];
    try {
      for (const [file, raw] of [[imageFile, original.raw], [photoFile, jpeg.raw]]) {
        const target = this.file(file);
        if (fs.existsSync(target)) continue;
        const tmp = target + "." + randomBytes(6).toString("hex") + ".tmp";
        try { fs.writeFileSync(tmp, raw, { mode: 0o600, flag: "wx" }); fs.renameSync(tmp, target); created.push(target); }
        finally { try { fs.unlinkSync(tmp); } catch {} }
      }
      return this.library.insert(name, { kind: "image", description: description.trim(), image_hash: digest, ai_enabled,
        image_file: imageFile, photo_file: photoFile, media_type: original.mediaType,
        width: original.width, height: original.height });
    } catch (e) { for (const file of created) { try { fs.unlinkSync(file); } catch {} } throw e; }
  }

  read(item, { photo = false } = {}) {
    const raw = fs.readFileSync(this.file(photo ? item.photo_file : item.image_file));
    const info = inspectStaticImage(raw);
    return { raw, ...info };
  }

  remove(item) {
    for (const name of [item.image_file, item.photo_file].filter(Boolean)) {
      if (this.library.records().some(e => e.image_file === name || e.photo_file === name)) continue;
      try { fs.unlinkSync(this.file(name)); } catch (e) { if (e.code !== "ENOENT") throw e; }
    }
  }
}
