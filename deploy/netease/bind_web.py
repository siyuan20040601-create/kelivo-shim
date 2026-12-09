"""Short-lived, owner-authorized binding page; never returns or logs cookies."""
import hashlib
import hmac
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import importlib.util
import json
import os
from pathlib import Path
import re
import secrets
import threading
import time
from urllib.parse import quote


def normalize_cookie(raw):
    if not isinstance(raw, str) or not raw.strip() or len(raw) > 32768:
        raise ValueError("请复制 Cookie 后面的完整值。")
    raw = re.sub(r"(?i)^cookie\s*:\s*", "", raw.strip())
    raw = re.sub(r"[\r\n]+[ \t]*", " ", raw)
    pairs = []
    names = set()
    for piece in raw.split(";"):
        if not piece.strip():
            continue
        key, sep, value = piece.strip().partition("=")
        key, value = key.strip(), value.strip()
        if not sep or not re.fullmatch(r"[A-Za-z0-9_!#$%&*+.^`|~-]+", key):
            raise ValueError("格式不正确，请只复制 Cookie 的值。")
        if key in names or any(ord(c) < 32 for c in value):
            raise ValueError("Cookie 包含重复字段或控制字符。")
        names.add(key)
        if key in {"MUSIC_U", "__csrf"} and (not value.isascii() or any(c.isspace() for c in value)):
            raise ValueError("认证字段格式不正确，请重新复制原始值。")
        if key == "MUSIC_U" and not value:
            raise ValueError("缺少登录凭据 MUSIC_U。")
        if not value.isascii():
            value = quote(value, safe="/%:=+@!$&'()*,-._~")
        pairs.append(key + "=" + value)
    if "MUSIC_U" not in names:
        raise ValueError("缺少 MUSIC_U，请确认网页版已登录后复制完整 Cookie。")
    return "; ".join(pairs)


def atomic_private_json(path, data):
    path = Path(path)
    temp = path.with_suffix(".tmp")
    fd = os.open(temp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w") as out:
        json.dump(data, out, ensure_ascii=False)
    os.replace(temp, path)
    path.chmod(0o600)


class Binder:
    def __init__(self, private, origin, verify, now=time.time):
        self.private, self.origin, self.verify, self.now = Path(private), origin, verify, now
        self.lock = threading.Lock()
        self.attempts = 0
        self.current_digest = None

    def bind(self, token, cookie, origin):
        if origin != self.origin:
            return 403, {"message": "来源不匹配，请从自己的绑定链接打开。"}
        with self.lock:
            try:
                grant = json.loads((self.private / "binding-grant.json").read_text())
            except (OSError, ValueError):
                return 403, {"message": "绑定入口尚未启用。"}
            digest = hashlib.sha256(str(token).encode()).hexdigest()
            if not hmac.compare_digest(digest, grant.get("digest", "")):
                return 403, {"message": "绑定链接无效，请使用 Telegram 中的完整链接。"}
            if grant.get("used") or grant.get("expires", 0) <= self.now():
                return 403, {"message": "绑定链接已使用或过期，请通知我重新生成。"}
            if self.current_digest != digest:
                self.current_digest, self.attempts = digest, 0
            if self.attempts >= 4:
                return 429, {"message": "已暂停重复验证，请通知我查看错误。"}
            if (self.private / "account.json").exists():
                return 409, {"message": "服务器已保存账号，请先检查现有绑定。"}
            try:
                cookie = normalize_cookie(cookie)
            except ValueError as e:
                return 422, {"message": str(e)}
            self.attempts += 1
            try:
                result = self.verify(cookie)
            except Exception:
                return 502, {"message": "验证请求失败，尚未判定为未登录。请通知我检查。"}
            if result.get("logged_in") is not True:
                detail = result.get("detail") or {}
                if detail.get("code") == -1:
                    message = "验证请求发生网络或编码错误，尚不能判断登录状态。"
                elif detail.get("http_status") == 403 or detail.get("code") in (403, 460, -460):
                    message = "网易云拒绝了服务器验证请求，请通知我检查，暂时不用重新登录。"
                else:
                    message = "未取得已登录的账号资料，凭据可能过期或复制不完整。"
                return 422, {"message": message}
            atomic_private_json(self.private / "account.json", {"cookie": cookie})
            grant["used"] = True
            atomic_private_json(self.private / "binding-grant.json", grant)
            return 200, {"ok": True, "nickname": result.get("nickname", ""),
                         "message": "账号已验证并保存。回到 ChatGPT 告诉我「好了」，我继续接入张辰。"}


HTML = r"""<!doctype html><html lang="zh-CN"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>网易云账号绑定</title>
<style nonce="NONCE">body{margin:0;background:#f5f5f7;color:#242424;font:16px system-ui}
main{max-width:480px;margin:8vh auto;padding:28px;background:white;border-radius:20px}
h1{font-size:24px}p{line-height:1.7;color:#555}input,button{box-sizing:border-box;width:100%;padding:15px;font:inherit;border-radius:10px;margin-top:12px}
input{border:1px solid #bbb}button{border:0;background:#cf3346;color:white;cursor:pointer}button:disabled{opacity:.5}
#result{white-space:pre-wrap}small{display:block;line-height:1.7;color:#777}</style>
<main><h1>绑定你的网易云</h1><p>把刚才复制的 Cookie 粘贴到下面。这里只绑定到你自己的音乐服务。</p>
<form id="binding" method="post" action="/music-bind/bind"><label for="cookie">网易云 Cookie</label>
<input id="cookie" name="cookie" type="password" autocomplete="off" spellcheck="false" required placeholder="在这里按 ⌘V 粘贴">
<button id="save" type="submit">验证并绑定</button></form>
<p id="result" role="status"></p><small>凭据不会显示或发到聊天里。验证成功后保存在你的服务器，仅用于网易云音乐功能。</small></main>
<script nonce="NONCE">
let token=location.hash.slice(1);history.replaceState(null,'',location.pathname);
const form=document.querySelector('#binding'),field=document.querySelector('#cookie'),button=document.querySelector('#save'),out=document.querySelector('#result');
if(!token){button.disabled=true;out.textContent='请从 Telegram 中的一次性绑定链接打开此页。';}
form.addEventListener('submit',async e=>{e.preventDefault();button.disabled=true;out.textContent='正在验证，请稍候…';
try{const r=await fetch(location.pathname+'/bind',{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+token},body:JSON.stringify({cookie:field.value})});
const d=await r.json();out.textContent=(d.nickname?'账号：'+d.nickname+'\n':'')+d.message;
if(r.ok){field.value='';field.disabled=true;token='';form.hidden=true;}else{button.disabled=false;}}
catch{out.textContent='连接中断，尚未确认是否保存。请告诉我检查，不要反复提交。';}});
</script></html>"""


def handler_for(binder):
    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *args):
            pass

        def reply(self, code, data, html=False, nonce=""):
            body = (data if html else json.dumps(data, ensure_ascii=False)).encode()
            self.send_response(code)
            self.send_header("Content-Type", "text/html; charset=utf-8" if html else "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.send_header("Referrer-Policy", "no-referrer")
            self.send_header("X-Content-Type-Options", "nosniff")
            self.send_header("Content-Security-Policy", "default-src 'none'; connect-src 'self'; style-src 'nonce-" + nonce + "'; script-src 'nonce-" + nonce + "'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'")
            self.end_headers()
            self.wfile.write(body)

        def do_GET(self):
            if self.path != "/music-bind":
                return self.reply(404, {"message": "Not found"})
            nonce = secrets.token_urlsafe(20)
            self.reply(200, HTML.replace("NONCE", nonce), html=True, nonce=nonce)

        def do_POST(self):
            if self.path != "/music-bind/bind":
                return self.reply(404, {"message": "Not found"})
            try:
                size = int(self.headers.get("Content-Length", "0"))
                if not 0 < size <= 65536:
                    return self.reply(413, {"message": "输入内容过长。"})
                data = json.loads(self.rfile.read(size))
                if not isinstance(data, dict):
                    raise ValueError()
            except (ValueError, UnicodeError):
                return self.reply(400, {"message": "输入格式不正确。"})
            scheme, _, token = self.headers.get("Authorization", "").partition(" ")
            if scheme != "Bearer":
                return self.reply(403, {"message": "请使用完整绑定链接。"})
            try:
                code, result = binder.bind(token, data.get("cookie"), self.headers.get("Origin"))
                self.reply(code, result)
            except Exception:
                self.reply(500, {"message": "保存未完成，请通知我检查。"})
    return Handler


def main():
    spec = importlib.util.spec_from_file_location("music", "/app/upstream/server/mcp-server/server.py")
    upstream = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(upstream)
    def verify(cookie):
        with upstream.using_cookie(cookie):
            return upstream.account_status({})
    binder = Binder("/private", os.environ["BIND_ORIGIN"], verify)
    ThreadingHTTPServer(("0.0.0.0", 3457), handler_for(binder)).serve_forever()


if __name__ == "__main__":
    main()
