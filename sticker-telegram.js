// Telegram management stays outside the AI's conversation. A normal sticker
// message still enters the conversation; only explicit commands are intercepted.
const HELP = "发一张贴纸，再回复它「入库:名字」，也可以发完后十分钟内直接命名。\n" +
  "表情包 关键词：查找和预览\n改名表情:编号 新名字\n删除贴纸:编号\n停用表情:编号 / 启用表情:编号：控制 AI 是否能用。\n" +
  "你可以从 Telegram 自带的贴纸面板发送；这里收藏的表情也能由 AI 自主选择。";

export function createStickerTelegram({ library, api, sendText, sendSticker, getChatId, appUrl = "", now = Date.now }) {
  let pending = null;
  let searchState = null;
  const sendPanel = async (query = "", offset = 0, messageId = 0) => {
    const result = library.search(query, { limit: 8, offset });
    const lines = result.items.map(e => `${e.emoji || "▫️"} ${e.name}${e.ai_enabled ? "" : "（仅自己用）"}\n${e.id}`);
    const text = (result.total ? `表情包 · ${result.total} 张\n\n${lines.join("\n\n")}` : "没有找到表情包。") + "\n\n点名字预览。发送「表情包帮助」查看管理方式。";
    const inline_keyboard = result.items.map(e => [{ text: `👀 ${e.name}`, callback_data: "stk:view:" + e.id }]);
    const nav = [];
    if (offset > 0) nav.push({ text: "上一页", callback_data: "stk:page:" + Math.max(0, offset - 8) });
    if (result.next_offset !== null) nav.push({ text: "下一页", callback_data: "stk:page:" + result.next_offset });
    if (nav.length) inline_keyboard.push(nav);
    const payload = { chat_id: getChatId(), text, reply_markup: { inline_keyboard } };
    const response = await api(messageId ? "editMessageText" : "sendMessage", messageId ? { ...payload, message_id: messageId } : payload);
    if (!response?.ok) throw new Error("表情包面板没能打开，请再试一次。");
    searchState = { query, messageId: messageId || response.result.message_id };
  };

  const manage = async (m, text) => {
    if (!getChatId() || m.chat?.id !== getChatId() || m.chat.type !== "private") return false;
    if (m.sticker?.file_id) pending = { sticker: m.sticker, at: now() };
    if (!text) return false;
    try {
      if (/^(?:表情包帮助|贴纸帮助|\/stickerhelp(?:@\w+)?)$/.test(text)) { await sendText(HELP); return true; }
      const browse = /^(?:表情包|贴纸清单|\/stickers(?:@\w+)?)(?:\s+(.{1,64}))?$/.exec(text);
      if (browse) {
        if (appUrl && !browse[1]) await api("sendMessage", { chat_id: getChatId(), text: "我们的表情包都在这里，点＋就能添加。",
          reply_markup: { inline_keyboard: [[{ text: "打开表情包", web_app: { url: appUrl } }]] } });
        else await sendPanel(browse[1] || "");
        return true;
      }
      const add = /^(?:入库|收录|存|\/savesticker(?:@\w+)?)\s*[:：]?\s*(.{1,64})$/.exec(text);
      if (add) {
        const sticker = m.reply_to_message?.sticker || (pending && now() - pending.at <= 10 * 60e3 ? pending.sticker : null);
        const item = library.add(add[1], sticker);
        pending = null;
        await sendText(`已入库「${item.name}」\n${item.id}`);
        return true;
      }
      const rename = /^(?:改名表情|改名贴纸|\/renamesticker(?:@\w+)?)\s*[:：]?\s*(\S+)\s+(.{1,64})$/.exec(text);
      if (rename) {
        const item = library.rename(rename[1], rename[2]);
        await sendText(`已改名为「${item.name}」\n${item.id}`); return true;
      }
      const remove = /^(?:删除贴纸|删贴纸|删除表情|\/delsticker(?:@\w+)?)\s*[:：]?\s*(.{1,64})$/.exec(text);
      if (remove) {
        const item = library.remove(remove[1].trim());
        await sendText(`已从表情包库移除「${item.name}」。`); return true;
      }
      const enabled = /^(启用表情|停用表情)\s*[:：]?\s*(.{1,64})$/.exec(text);
      if (enabled) {
        const item = library.update(enabled[2].trim(), { ai_enabled: enabled[1] === "启用表情" });
        await sendText(`「${item.name}」${item.ai_enabled ? "已允许 AI 使用" : "已设为仅自己使用"}。`); return true;
      }
      if (/^\/(?:savesticker|renamesticker|delsticker)(?:@\w+)?(?:\s|$)/.test(text)
        || /^(?:改名表情|改名贴纸|删除贴纸|删贴纸|删除表情|启用表情|停用表情)\s*[:：]/.test(text)) {
        await sendText(HELP); return true;
      }
      return false;
    } catch (e) { await sendText(e.message || "表情包管理失败，原数据已保留。"); return true; }
  };

  const callback = async (q) => {
    if (!q?.data?.startsWith("stk:")) return false;
    if (!getChatId() || q.from?.id !== getChatId() || q.message?.chat?.id !== getChatId() || q.message.chat.type !== "private") {
      await api("answerCallbackQuery", { callback_query_id: q.id, text: "这不是你的表情包库。" }); return true;
    }
    // Acknowledge first so the client spinner doesn't wait for media delivery.
    await api("answerCallbackQuery", { callback_query_id: q.id });
    try {
      const preview = /^stk:view:(s-[a-f0-9]{12})$/.exec(q.data);
      if (preview) {
        const item = library.find(preview[1]);
        if (!item) { await sendText("这张表情包已经移除了。"); return true; }
        if (!await sendSticker(item.id, { aiOnly: false })) throw new Error("这张表情包暂时没能发出。");
        return true;
      }
      const page = /^stk:page:(\d{1,6})$/.exec(q.data);
      if (page && searchState?.messageId === q.message.message_id) await sendPanel(searchState.query, +page[1], q.message.message_id);
      else await sendText("这个面板已过期，发送「表情包」重新打开。");
    } catch (e) { await sendText(e.message || "表情包暂时没能打开。"); }
    return true;
  };
  return { manage, callback };
}
