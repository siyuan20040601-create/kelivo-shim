// Authenticated Telegram Mini App: one shared static-picture drawer for both sides.
import fs from "node:fs";
import { randomBytes, createHash } from "node:crypto";
import { validateInitData } from "./note-app.js";

export function stickerAppUrl(raw) {
  if (!raw) return "";
  const url = new URL(raw);
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash || url.pathname.replace(/\/$/, "") !== "/sticker-app") {
    throw new Error("STICKER_APP_URL must be an HTTPS /sticker-app URL");
  }
  return url.origin + "/sticker-app";
}

export function mountStickerApp(app, { library, images, botToken, getChatId, api, getImage, onSelected,
  publicUrl = "", now = Date.now, log = () => {} }) {
  const sessions = new Map(), shares = new Map(), deliveries = new Map();
  const prune = () => {
    for (const map of [sessions, shares, deliveries]) for (const [key, value] of map) if (value.expiresAt < now()) map.delete(key);
  };
  app.use("/sticker-app", (_req, res, next) => {
    res.set({ "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer",
      "Content-Security-Policy": "default-src 'none'; script-src 'self' https://telegram.org; style-src 'self'; connect-src 'self'; img-src 'self' blob: data:; base-uri 'none'; form-action 'none'; frame-ancestors https://web.telegram.org https://*.telegram.org" });
    next();
  });
  for (const [route, filename, type] of [["", "sticker-app.html", "html"], ["/app.js", "sticker-app.js", "application/javascript"], ["/app.css", "sticker-app.css", "text/css"]]) {
    app.get("/sticker-app" + route, (_req, res) => res.type(type).send(fs.readFileSync(new URL("./web/" + filename, import.meta.url), "utf8")));
  }

  app.post("/sticker-app/api/session", (req, res) => {
    const initData = req.body?.initData;
    const v = validateInitData(initData, botToken, { now: now(), maxAgeMs: 3600e3 });
    if (!v.ok) return res.status(401).json({ error: "请从 Telegram 的表情包按钮重新打开。" });
    if (!getChatId() || v.userId !== getChatId()) return res.status(403).json({ error: "这不是你的表情包库。" });
    prune();
    if (sessions.size >= 1000) return res.status(429).json({ error: "打开次数太多，请稍后再试。" });
    const token = randomBytes(24).toString("hex");
    sessions.set(token, { queryId: new URLSearchParams(initData).get("query_id"), userId: v.userId, expiresAt: now() + 30 * 60e3 });
    res.json({ token, can_send: !!publicUrl && !!sessions.get(token).queryId });
  });

  const auth = (req, res) => {
    const token = (req.get("authorization") || "").replace(/^Bearer /, "");
    const session = sessions.get(token);
    if (!session || session.expiresAt < now() || session.userId !== getChatId()) {
      sessions.delete(token); res.status(401).json({ error: "打开时间有些久了，请回聊天里重新打开。" }); return null;
    }
    return session;
  };
  const route = (method, suffix, handler) => app[method]("/sticker-app/api/" + suffix, async (req, res) => {
    const session = auth(req, res); if (!session) return;
    try { await handler(req, res, session); }
    catch (e) {
      log("[sticker-app] action failed", e.code || "invalid_action");
      res.status(400).json({ error: e.code ? "这次操作没有完成，请稍后再试。" : e.message });
    }
  });
  const itemOf = id => {
    const item = library.find(id);
    if (!item) throw new Error("这张表情包已被移除。");
    return item;
  };
  route("get", "library", (req, res) => {
    const query = typeof req.query.query === "string" ? req.query.query : "";
    res.json(library.search(query, { limit: 20, offset: +req.query.offset || 0 }));
  });
  route("get", "image/:id", async (req, res) => {
    const image = await getImage(itemOf(req.params.id));
    if (!image) return res.status(404).json({ error: "图片暂时无法读取。" });
    res.type(image.mediaType).send(image.raw);
  });
  route("post", "add", (req, res) => {
    const item = images.add(req.body || {});
    res.status(201).json(library.public(item));
  });
  route("post", "edit", (req, res) => {
    const { id, name, description, ai_enabled } = req.body || {};
    res.json(library.public(library.edit(id, { name, description, ai_enabled })));
  });
  route("post", "delete", (req, res) => {
    const item = library.remove(req.body?.id);
    if (item.kind === "image") {
      try { images.remove(item); } catch (e) { log("[sticker-app] unused image cleanup failed", e.code || "cleanup_failed"); }
    }
    res.json({ ok: true });
  });

  // Only Telegram's photo fetch receives a short-lived capability URL. Normal
  // catalogue/image access always requires the owner session; no token in URLs.
  app.get("/sticker-app/share/:cap", (req, res) => {
    prune(); const share = shares.get(req.params.cap);
    if (!share) return res.status(404).end();
    try { const image = images.read(itemOf(share.id), { photo: true }); res.type("image/jpeg").send(image.raw); }
    catch { res.status(404).end(); }
  });

  route("post", "send", async (req, res, session) => {
    if (!publicUrl || !session.queryId) throw new Error("请回聊天里，从机器人的「表情包」菜单重新打开后发送。");
    const item = itemOf(req.body?.id);
    if (item.is_animated || item.is_video) throw new Error("基础版先只发送静态图片。");
    prune();
    const previous = deliveries.get(session.queryId);
    if (previous && previous.id !== item.id) throw new Error("本次已经发送，请重新打开面板选择下一张。");
    if (!previous) {
      if (deliveries.size >= 1000) throw new Error("发送任务有些多，请稍后再试。");
      const delivery = { id: item.id, expiresAt: now() + 30 * 60e3 };
      delivery.promise = Promise.resolve().then(async () => {
        const actualImage = await getImage(item);
        if (!actualImage) throw new Error("原图暂时无法读取，这次没有发送。");
        let result;
        if (item.kind === "image") {
          const cap = randomBytes(24).toString("hex");
          shares.set(cap, { id: item.id, expiresAt: now() + 5 * 60e3 });
          const url = publicUrl + "/share/" + cap;
          result = { type: "photo", id: item.id, photo_url: url, thumbnail_url: url };
        } else {
          if (!item.file_id) throw new Error("这张旧贴纸需要先在聊天里发一次，再重新打开面板。");
          result = { type: "sticker", id: item.id, sticker_file_id: item.file_id };
        }
        const sent = await api("answerWebAppQuery", { web_app_query_id: session.queryId, result });
        if (!sent?.ok) throw new Error("Telegram 未确认发送，请回到聊天查看后再重新打开面板。");
        const receipt = createHash("sha256").update(session.queryId).digest("hex");
        // The model receives the original pixels, independently of metadata.
        await onSelected(item, { type: "image", source: { type: "base64", media_type: actualImage.mediaType,
          data: actualImage.raw.toString("base64") } }, receipt);
        return { ok: true, id: item.id };
      });
      deliveries.set(session.queryId, delivery);
    }
    res.json(await deliveries.get(session.queryId).promise);
  });
}
