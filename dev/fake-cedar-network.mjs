// Test-only network boundary: no Telegram or CedarToy requests leave the process.
import fs from "node:fs";
const realFetch = globalThis.fetch;
globalThis.fetch = async (input, options = {}) => {
  const url = String(input);
  if (url.startsWith("https://api.telegram.org/")) {
    if (url.includes("/getUpdates")) {
      await new Promise(r => setTimeout(r, 100));
      return Response.json({ ok: true, result: [] });
    }
    return Response.json({ ok: true, result: { message_id: 1 } });
  }
  if (url === "https://cedar.invalid/") {
    const request = JSON.parse(options.body);
    if (request.params?.arguments?.action === "cancel_wait") return Response.json({ result: {
      content: [{ type: "text", text: JSON.stringify({ ok: true, status: "wait_cancelled" }) }],
    } });
    if (request.params?.arguments?.action !== "rooms") throw new Error("unexpected_test_action");
    const rooms = JSON.parse(fs.readFileSync(process.env.FAKE_CEDAR_ROOMS, "utf8"));
    if (process.env.FAKE_CEDAR_POLLS) fs.appendFileSync(process.env.FAKE_CEDAR_POLLS, "poll\n");
    return Response.json({ jsonrpc: "2.0", result: { content: [
      { type: "text", text: JSON.stringify({ ok: true, rooms }) },
    ] } });
  }
  if (/^http:\/\/(127\.0\.0\.1|localhost):/.test(url)) return realFetch(input, options);
  throw new Error("external_network_disabled_in_test");
};
