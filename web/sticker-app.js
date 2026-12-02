(() => {
  "use strict";
  const $ = id => document.getElementById(id);
  const tg = window.Telegram?.WebApp;
  let token = "", canSend = false, editing = false, items = [], nextOffset = null, generation = 0;
  let current = null, selected = null, pendingUpload = null, busy = false, searchTimer, editorGeneration = 0;
  const urls = new Set();
  const status = text => { $("status").textContent = text; };

  async function request(route, { method = "GET", data, blob = false } = {}) {
    const response = await fetch("/sticker-app/api/" + route, { method,
      headers: { ...(token ? { Authorization: "Bearer " + token } : {}), ...(data ? { "Content-Type": "application/json" } : {}) },
      ...(data ? { body: JSON.stringify(data) } : {}) });
    if (!response.ok) {
      const result = await response.json().catch(() => ({}));
      throw new Error(result.error || "暂时没能完成，请稍后再试。");
    }
    return blob ? response.blob() : response.json();
  }

  function releaseImages() { for (const url of urls) URL.revokeObjectURL(url); urls.clear(); }
  async function putImage(img, item) {
    try {
      const image = await request("image/" + encodeURIComponent(item.id), { blob: true });
      if (!img.isConnected) return;
      const url = URL.createObjectURL(image); urls.add(url); img.src = url;
    } catch { img.alt = "图片暂时无法读取"; }
  }

  function render() {
    releaseImages(); $("grid").replaceChildren();
    const add = document.createElement("button"); add.type = "button"; add.className = "tile add"; add.disabled = !token;
    add.setAttribute("aria-label", "添加表情包");
    const plus = document.createElement("span"); plus.className = "image"; plus.textContent = "+";
    const addLabel = document.createElement("span"); addLabel.className = "label"; addLabel.textContent = "添加";
    add.append(plus, addLabel); add.addEventListener("click", () => $("file").click()); $("grid").append(add);
    for (const item of items) {
      const button = document.createElement("button"); button.type = "button"; button.className = "tile";
      button.setAttribute("aria-label", (editing ? "编辑 " : "选择 ") + item.name);
      const picture = document.createElement("span"); picture.className = "image";
      const img = document.createElement("img"); img.alt = item.name; img.loading = "lazy"; picture.append(img);
      const label = document.createElement("span"); label.className = "label"; label.textContent = item.name;
      const number = document.createElement("span"); number.className = "number"; number.textContent = item.number + (item.ai_enabled ? "" : " · 仅自己用");
      button.append(picture, label, number);
      if (editing) { const badge = document.createElement("span"); badge.className = "badge"; badge.textContent = "编辑"; button.append(badge); }
      button.addEventListener("click", () => editing ? openEditor(item) : openChoice(item));
      $("grid").append(button); putImage(img, item);
    }
    if (token && !items.length) {
      const empty = document.createElement("p"); empty.className = "empty";
      empty.textContent = $("search").value.trim() ? "没有找到，换个名字或描述试试。" : "点＋添加第一张表情包，之后我们都能用。";
      $("grid").append(empty);
    }
    $("more").hidden = nextOffset === null;
    $("edit").textContent = editing ? "完成" : "编辑";
  }

  async function load(append = false) {
    const seq = ++generation;
    const query = $("search").value.trim();
    try {
      const result = await request("library?query=" + encodeURIComponent(query) + "&offset=" + (append ? nextOffset || 0 : 0));
      if (seq !== generation) return;
      items = append ? [...items, ...result.items] : result.items; nextOffset = result.next_offset;
      $("count").textContent = (query ? "找到 " : "共 ") + result.total + " 张 · 我们一起用";
      status(""); render();
    } catch (e) { if (seq === generation) status(e.message); }
  }

  function openEditor(item = null) {
    editorGeneration++;
    current = item; pendingUpload = null;
    $("form-title").textContent = item ? "编辑表情包 · " + item.number : "添加表情包";
    $("name").value = item?.name || ""; $("description").value = item?.description || "";
    $("ai-enabled").checked = item?.ai_enabled !== false; $("delete").hidden = !item;
    $("form-error").textContent = ""; $("preview").removeAttribute("src"); $("save").disabled = false;
    $("form").showModal(); if (item) putImage($("preview"), item);
  }

  function openChoice(item) {
    selected = item; $("choice-name").textContent = item.name;
    $("choice-description").textContent = item.description || "";
    $("choice-error").textContent = canSend ? "" : "请从聊天里的表情包菜单重新打开后发送。";
    $("send").disabled = !canSend; $("choice-preview").removeAttribute("src");
    $("choice").showModal(); putImage($("choice-preview"), item);
  }

  function containsAnimation(bytes) {
    const ascii = (at, length) => String.fromCharCode(...bytes.subarray(at, at + length));
    if (ascii(0, 4) === "RIFF" && ascii(8, 4) === "WEBP") {
      const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      for (let at = 12; at + 8 <= bytes.length;) {
        const chunk = ascii(at, 4), size = view.getUint32(at + 4, true);
        if (chunk === "ANIM" || chunk === "ANMF" || (chunk === "VP8X" && (bytes[at + 8] & 2))) return true;
        at += 8 + size + (size % 2);
      }
    } else if (bytes[0] === 137 && ascii(1, 3) === "PNG") {
      const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      for (let at = 8; at + 12 <= bytes.length;) {
        if (ascii(at + 4, 4) === "acTL") return true;
        at += view.getUint32(at, false) + 12;
      }
    }
    return false;
  }

  const toBlob = (canvas, type, quality) => new Promise((resolve, reject) => canvas.toBlob(b => b ? resolve(b) : reject(new Error("图片没能处理，请重新选一次。")), type, quality));
  const toDataUrl = blob => new Promise((resolve, reject) => { const reader = new FileReader(); reader.onload = () => resolve(reader.result); reader.onerror = reject; reader.readAsDataURL(blob); });
  async function prepare(file) {
    if (!["image/png", "image/jpeg", "image/webp"].includes(file.type)) throw new Error("基础版先只收 PNG、JPG 和静态 WebP。");
    if (file.size > 5 * 1024 * 1024) throw new Error("请选择 5MB 以内的图片。");
    if (containsAnimation(new Uint8Array(await file.arrayBuffer()))) throw new Error("这张是动图，先换一张静态图片吧。");
    const sourceUrl = URL.createObjectURL(file), img = new Image();
    try {
      img.src = sourceUrl; await img.decode();
      if (img.naturalWidth * img.naturalHeight > 25000000) throw new Error("图片尺寸有些大，请先缩小再上传。");
      const scale = 512 / Math.max(img.naturalWidth, img.naturalHeight);
      const canvas = document.createElement("canvas"); canvas.width = Math.max(1, Math.round(img.naturalWidth * scale)); canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
      const ctx = canvas.getContext("2d"); ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      let original = await toBlob(canvas, "image/webp", 0.9);
      for (const quality of [0.82, 0.74, 0.66]) {
        if (original.size <= 10 * 1024 || original.type !== "image/webp") break;
        original = await toBlob(canvas, "image/webp", quality);
      }
      const jpeg = document.createElement("canvas"); jpeg.width = canvas.width; jpeg.height = canvas.height;
      const flat = jpeg.getContext("2d"); flat.fillStyle = "#ffffff"; flat.fillRect(0, 0, jpeg.width, jpeg.height); flat.drawImage(canvas, 0, 0);
      const photo = await toBlob(jpeg, "image/jpeg", 0.88);
      if (original.size > 512 * 1024 || photo.size > 512 * 1024) throw new Error("处理后的图片仍然有些大，请换一张较小的图片。");
      return { image: await toDataUrl(original), photo: await toDataUrl(photo) };
    } finally { URL.revokeObjectURL(sourceUrl); }
  }

  $("file").addEventListener("change", async () => {
    const file = $("file").files?.[0]; $("file").value = ""; if (!file) return;
    openEditor(); const seq = editorGeneration; $("save").disabled = true; $("form-error").textContent = "正在整理图片…";
    try {
      const upload = await prepare(file);
      if (seq !== editorGeneration || !$("form").open) return;
      pendingUpload = upload; $("preview").src = pendingUpload.image;
      $("name").value = file.name.replace(/\.[^.]+$/, "").slice(0, 32); $("form-error").textContent = "";
    } catch (e) { if (seq === editorGeneration) $("form-error").textContent = e.message; }
    finally { if (seq === editorGeneration) $("save").disabled = !pendingUpload; }
  });
  $("editor").addEventListener("submit", async event => {
    event.preventDefault(); if (busy || (!current && !pendingUpload)) return;
    busy = true; $("save").disabled = true; $("cancel").disabled = true; $("delete").disabled = true;
    try {
      await request(current ? "edit" : "add", { method: "POST", data: { ...(current ? { id: current.id } : pendingUpload),
        name: $("name").value.trim(), description: $("description").value.trim(), ai_enabled: $("ai-enabled").checked } });
      $("form").close(); $("search").value = ""; await load();
    } catch (e) { $("form-error").textContent = e.message; }
    finally { busy = false; $("save").disabled = false; $("cancel").disabled = false; $("delete").disabled = false; }
  });
  $("delete").addEventListener("click", async () => {
    if (!current || busy || !window.confirm("从共用图库删除「" + current.name + "」？")) return;
    busy = true; $("delete").disabled = true;
    try { await request("delete", { method: "POST", data: { id: current.id } }); $("form").close(); await load(); }
    catch (e) { $("form-error").textContent = e.message; }
    finally { busy = false; $("delete").disabled = false; }
  });
  $("send").addEventListener("click", async () => {
    if (!selected || busy || !canSend) return;
    busy = true; $("send").disabled = true; $("choice-cancel").disabled = true;
    try { await request("send", { method: "POST", data: { id: selected.id } }); tg?.close(); $("choice").close(); status("已发送"); }
    catch (e) { $("choice-error").textContent = e.message; }
    finally { busy = false; $("send").disabled = false; $("choice-cancel").disabled = false; }
  });
  $("cancel").addEventListener("click", () => { if (!busy) $("form").close(); });
  $("choice-cancel").addEventListener("click", () => { if (!busy) $("choice").close(); });
  for (const id of ["form", "choice"]) $(id).addEventListener("cancel", event => { if (busy) event.preventDefault(); });
  $("edit").addEventListener("click", () => { editing = !editing; render(); });
  $("close").addEventListener("click", () => tg?.close());
  $("more").addEventListener("click", () => load(true));
  $("search").addEventListener("input", () => { clearTimeout(searchTimer); searchTimer = setTimeout(() => load(), 220); });
  window.addEventListener("pagehide", releaseImages);
  async function start() {
    tg?.ready(); render();
    if (!tg?.initData) { status("请从 Telegram 聊天里的「表情包」按钮打开。" ); $("edit").disabled = true; $("search").disabled = true; return; }
    try {
      const session = await request("session", { method: "POST", data: { initData: tg.initData } });
      token = session.token; canSend = session.can_send; await load();
    } catch (e) { status(e.message); }
  }
  start();
})();
