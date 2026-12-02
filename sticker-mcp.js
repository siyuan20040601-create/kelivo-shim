// Two AI actions: look up the shared catalogue, or send an exact, existing sticker.
// The reverse proxy may itself connect from loopback, so loopback alone is NOT auth.
import fs from "node:fs";
import path from "node:path";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { isLoopback } from "./status-mcp.js";

const equal = (a, b) => {
  const x = Buffer.from(a || ""), y = Buffer.from(b || "");
  return x.length === y.length && timingSafeEqual(x, y);
};

export function stickerMcpConfig(source, { port, token }) {
  // Derive a private runtime copy; never rewrite the original memory/persona MCP
  // configuration or add credentials to source control.
  let config;
  try { config = JSON.parse(fs.readFileSync(source, "utf8")); }
  catch (e) { if (e.code !== "ENOENT") throw e; config = {}; }
  if (!config || typeof config !== "object" || Array.isArray(config)
    || (config.mcpServers && (typeof config.mcpServers !== "object" || Array.isArray(config.mcpServers)))) throw new Error("invalid MCP config");
  config.mcpServers = { ...(config.mcpServers || {}), stickers: { type: "http",
    url: `http://127.0.0.1:${port}/mcp/stickers`, headers: { Authorization: `Bearer ${token}` } } };
  const target = path.resolve(source + ".stickers-runtime.json");
  const tmp = target + "." + randomBytes(6).toString("hex") + ".tmp";
  try {
    fs.writeFileSync(tmp, JSON.stringify(config, null, 2) + "\n", { mode: 0o600, flag: "wx" });
    fs.renameSync(tmp, target);
  } finally { try { fs.unlinkSync(tmp); } catch {} }
  return target;
}

const TOOLS = [
  { name: "look", description: "看双方共用的表情包库。query 可留空，或填编号（如001）、名字、描述关键词；名字记错时返回相近候选。" +
      "返回编号、名称和描述，不等于看过图片。对方发来的表情会作为真实图片交给你。用 next_offset 翻页。只在想发表情时查一次，不要每轮查。",
    inputSchema: { type: "object", properties: { query: { type: "string", maxLength: 64 },
      limit: { type: "integer", minimum: 1, maximum: 20 }, offset: { type: "integer", minimum: 0 } }, additionalProperties: false } },
  { name: "send", description: "把一张表情包作为 Telegram 原生贴纸直接发给对方。identifier 填 look 返回的准确编号或完整名字。" +
      "不猜相近名字；没有匹配时返回候选。可根据聊天内容自主选择，适量使用。成功就已经送出，不要再写贴纸标记、复述名称或重复调用；失败不代表送达。",
    inputSchema: { type: "object", properties: { identifier: { type: "string", minLength: 1, maxLength: 64 } }, required: ["identifier"], additionalProperties: false } },
];

export function createTurnStickerSender({ getTurn, send }) {
  return async (item) => {
    const turn = getTurn();
    if (!turn || turn.done || turn.committing) throw new Error("当前没有可发送的聊天轮次。");
    turn.stickerSends ||= new Map();
    // Repeated or concurrent tool calls in the same turn share one delivery.
    if (!turn.stickerSends.has(item.id)) {
      const delivery = Promise.resolve().then(async () => {
        if (!await send(item.id)) throw new Error("Telegram 未确认这张表情包送达，请不要声称已经发出。");
        turn.stickerDelivered = true;
        return {};
      });
      turn.stickerSends.set(item.id, delivery);
    }
    return turn.stickerSends.get(item.id);
  };
}

export async function stickerRpc(msg, { library, send }) {
  if (!msg || typeof msg !== "object" || msg.id === undefined || msg.id === null) return null;
  const reply = result => ({ jsonrpc: "2.0", id: msg.id, result });
  const text = (value, isError = false) => reply({ content: [{ type: "text", text: typeof value === "string" ? value : JSON.stringify(value) }], isError });
  if (msg.method === "initialize") return reply({ protocolVersion: msg.params?.protocolVersion || "2025-03-26",
    capabilities: { tools: {} }, serverInfo: { name: "stickers", version: "1.0.0" } });
  if (msg.method === "ping") return reply({});
  if (msg.method === "tools/list") return reply({ tools: TOOLS });
  if (msg.method !== "tools/call") return { jsonrpc: "2.0", id: msg.id, error: { code: -32601, message: "method not found" } };
  const tool = msg.params?.name;
  if (!TOOLS.some(t => t.name === tool)) return { jsonrpc: "2.0", id: msg.id, error: { code: -32602, message: "unknown tool" } };
  try {
    const args = msg.params.arguments || {};
    if (!args || typeof args !== "object" || Array.isArray(args)) throw new Error("参数需要是对象。");
    const allowed = tool === "look" ? ["query", "limit", "offset"] : ["identifier"];
    if (Object.keys(args).some(k => !allowed.includes(k))) throw new Error("包含未知参数。");
    if (tool === "look") {
      if ((args.limit !== undefined && (!Number.isInteger(args.limit) || args.limit < 1 || args.limit > 20))
        || (args.offset !== undefined && (!Number.isInteger(args.offset) || args.offset < 0))) throw new Error("翻页参数不正确。");
      return text(library.search(args.query ?? "", { limit: args.limit, offset: args.offset, aiOnly: true }));
    }
    if (typeof args.identifier !== "string" || !args.identifier.trim() || [...args.identifier].length > 64) throw new Error("请提供准确的编号或名字。");
    const item = library.find(args.identifier, { aiOnly: true });
    if (!item) return text({ sent: false, message: "没有准确匹配；请从候选中重新选择编号。",
      candidates: library.search(args.identifier, { limit: 5, aiOnly: true }).items }, true);
    const result = await send(item);
    return text({ sent: true, id: item.id, name: item.name, ...(result || {}) });
  } catch (e) { return text({ sent: false, message: e.message || "表情包没有送出。" }, true); }
}

export function mountStickerMcp(app, { library, send, token, log = () => {} }) {
  app.post("/mcp/stickers", async (req, res) => {
    res.set("Cache-Control", "no-store");
    if (!token || !isLoopback(req.socket.remoteAddress) || !equal(req.get("authorization"), `Bearer ${token}`)) {
      return res.status(403).json({ error: "forbidden" });
    }
    const messages = Array.isArray(req.body) ? req.body : [req.body];
    if (!messages.length || messages.length > 20) return res.status(400).json({ error: "invalid batch" });
    const replies = [];
    // Preserve order even when a client batches multiple tool calls.
    for (const m of messages) {
      const reply = await stickerRpc(m, { library, send });
      if (reply) replies.push(reply);
      if (m?.method === "tools/call") log("[sticker] 表情包");
    }
    if (!replies.length) return res.status(202).end();
    res.json(Array.isArray(req.body) ? replies : replies[0]);
  });
  app.get("/mcp/stickers", (_req, res) => res.status(405).end());
}
