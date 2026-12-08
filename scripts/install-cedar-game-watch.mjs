// Add only the game hooks to a deployment's existing server, preserving its fixes.
import fs from "node:fs";
import { pathToFileURL } from "node:url";

export function patchCedarGameWatch(source) {
  if (source.includes('// CEDAR_GAME_WATCH_WIRING_V1')) return source;
  function replaceOnce(old, replacement) {
    if (source.split(old).length !== 2) throw new Error("game_watch_anchor_not_unique");
    source = source.replace(old, replacement);
  }
  const imp = 'import { mountSessionAdmin } from "./session-admin.js";';
  replaceOnce(imp, imp + '\nimport { CedarGameWatcher, gamePrompt } from "./cedar-game-watch.js";');
  replaceOnce('async function handleTgMessage(m) {', 'let cedarGameWatch = null;\n\nasync function handleTgMessage(m) {');
  const tg = '  if (await handsControl(text)) return;';
  replaceOnce(tg, '  const gameControlReply = cedarGameWatch?.control(text) ?? null;\n  if (gameControlReply !== null) { lastUserAt = Date.now(); await tgSend(gameControlReply); return; }\n' + tg);
  const kelivo = '    const ctl = images.length ? null : await handsControlText(text);';
  replaceOnce(kelivo, '    const gameControlReply = images.length ? null : cedarGameWatch?.control(text) ?? null;\n    if (gameControlReply !== null) {\n      lastUserAt = Date.now(); sse.text(gameControlReply); sse.finish(undefined, gameControlReply); return;\n    }\n' + kelivo);
  replaceOnce('(turn.kind === "wake" || turn.kind === "lookup") && isSilentReply(said)',
    '(turn.kind === "wake" || turn.kind === "lookup" || turn.kind === "game") && isSilentReply(said)');
  const listen = 'app.listen(PORT, () => log(`kelivo-shim on :${PORT} model=${MODEL} thinking=${FORWARD_THINKING}`));';
  const wiring = `// CEDAR_GAME_WATCH_WIRING_V1
function canCedarGameWake() {
  return !!(TG_TOKEN && tgChatId) && internalReady() && !controlIsBusy();
}
function queueCedarGameTurn(event) {
  if (!canCedarGameWake()) return Promise.resolve(false);
  return new Promise(resolve => {
    let settled = false;
    const done = ok => { if (!settled) { settled = true; resolve(ok); } };
    const sink = {
      text() {}, thinking() {},
      error() { done(false); },
      finish(_usage, fullText) {
        const text = (fullText || "").replace(/‖/g, "\\n").trim();
        if (text && !isSilentReply(text)) {
          lastSpokeAt = Date.now();
          tgSendReply(text).catch(() => log("[cedar-game] reply_delivery_failed"));
        }
        done(true);
      },
    };
    enqueue({ kind: "game", text: gamePrompt(event), images: [], system: spawnedSystem,
      model: spawnedModel, newWindow: false, sse: sink,
      key: requestKey({}, "cedar-game:" + event.id) });
  });
}
cedarGameWatch = new CedarGameWatcher({
  file: process.env.CEDAR_GAME_WATCH_FILE || "/persona/cedartoy-game-watch.json",
  mcpConfig: MCP_CONFIG, canWake: canCedarGameWake, wake: queueCedarGameTurn,
  intervalMs: +(process.env.CEDAR_GAME_WATCH_INTERVAL_MS || 10000),
  notify: text => tgChatId ? tgSend(text) : Promise.resolve(),
});
cedarGameWatch.start();
// END_CEDAR_GAME_WATCH_WIRING_V1
`;
  replaceOnce(listen, wiring + '\n' + listen);
  return source;
}

if (import.meta.url === pathToFileURL(process.argv[1] || "").href) {
  const target = process.argv[2];
  if (!target) throw new Error("server_path_required");
  const source = fs.readFileSync(target, "utf8"), patched = patchCedarGameWatch(source);
  fs.writeFileSync(target, patched);
  console.log(JSON.stringify({ patched: source !== patched }));
}
