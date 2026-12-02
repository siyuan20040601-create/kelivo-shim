// Local functional preview only. No real Telegram token, chat or model is used.
import express from "express";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHmac, randomUUID } from "node:crypto";
import { StickerLibrary } from "../sticker-library.js";
import { StaticStickerImages } from "../sticker-images.js";
import { mountStickerApp } from "../sticker-app.js";
import { upload } from "./sticker-fixtures.mjs";

const directory = fs.mkdtempSync(path.join(os.tmpdir(), "sticker-ui-preview-"));
const library = new StickerLibrary({ file: path.join(directory, "stickers.json") });
const images = new StaticStickerImages({ directory: path.join(directory, "images"), library });
images.add(upload("示例：星星眼"));
const token = "local-preview-only", app = express();
app.use(express.json({ limit: "2mb" }));
app.get("/", (_req, res) => res.redirect("/sticker-app"));
app.get("/mobile", (_req, res) => res.type("html").send(`<!doctype html><html lang="zh"><meta charset="utf-8"><title>手机表情包预览</title>
<style>body{margin:0;background:#dedde4;display:flex;justify-content:center;padding:16px;font-family:sans-serif}iframe{width:390px;height:844px;border:1px solid #ccc;border-radius:24px;background:#f5f5f7}</style>
<iframe title="手机表情包面板" src="/sticker-app"></iframe></html>`));
app.get("/sticker-app", (_req, res) => {
  const page = fs.readFileSync(new URL("../web/sticker-app.html", import.meta.url), "utf8")
    .replace("https://telegram.org/js/telegram-web-app.js", "/preview-telegram.js")
    .replace("<main>", "<main><p class=\"status\">功能预览 · 不连接真实机器人</p>");
  res.type("html").send(page);
});
app.get("/preview-telegram.js", (_req, res) => {
  const params = new URLSearchParams({ user: JSON.stringify({ id: 123 }), auth_date: String(Math.floor(Date.now() / 1000)), query_id: randomUUID() });
  const secret = createHmac("sha256", "WebAppData").update(token).digest();
  params.set("hash", createHmac("sha256", secret).update([...params.entries()].map(([k, v]) => k + "=" + v).sort().join("\n")).digest("hex"));
  res.type("js").send("window.Telegram={WebApp:{initData:" + JSON.stringify(params.toString()) + ",ready(){},close(){}}};");
});
mountStickerApp(app, { library, images, botToken: token, getChatId: () => 123,
  publicUrl: "https://preview.invalid/sticker-app", getImage: item => images.read(item),
  api: async () => ({ ok: true }), onSelected: () => {} });
const arg = name => { const i = process.argv.indexOf(name); return i < 0 ? "" : process.argv[i + 1]; };
app.listen(Number(arg("--port") || process.env.PORT || 8787), arg("--host") || "127.0.0.1", () => console.log("Static sticker drawer preview ready"));
const cleanup = () => { fs.rmSync(directory, { recursive: true, force: true }); process.exit(); };
process.on("SIGTERM", cleanup); process.on("SIGINT", cleanup);
