#!/usr/bin/env bash
# move.sh — 从 Zeabur 旧服务器把三个服务的「变量 + 数据」直接搬到这台新服务器。
# 在新服务器上、/opt/annan 目录里以 root 运行。连旧服务器用 SSH 钥匙(不用密码):
# Zeabur 不给看密码,只给网页终端;安安在那个终端里把新服务器的公钥装进
# ubuntu 用户的 authorized_keys,一次即可(./move.sh key 会打印要粘贴的那行)。
#
# 用法:
#   ./move.sh key        生成钥匙,打印要在 Zeabur 网页终端里粘贴的那一行
#   ./move.sh check      试连旧服务器,看三个服务在不在
#   ./move.sh env        只搬变量(写进 env/*.env,权限 600;屏幕上只显示变量名,不显示值)
#   ./move.sh data       只搬数据(/persona ×2 + 记忆库;旧数据先留一份 .prev 备份)
#   ./move.sh retarget   把数据和变量里的旧 zeabur.app 地址换成新地址
#   ./move.sh stop-old   把 Zeabur 上的三个服务停下(副本数调成 0)—— 正式切换那一刻才用
#   ./move.sh start-old  反悔用:把 Zeabur 上的三个服务重新拉起来
#   以上都可以在末尾点名服务,只处理它们:./move.sh data gege
set -euo pipefail
cd "$(dirname "$0")"

OLD="${OLD:-43.153.195.98}"
OLD_USER="${OLD_USER:-ubuntu}"   # Zeabur 专用服务器的登录用户是 ubuntu,kubectl 走 sudo
SOCK=/tmp/annan-old-ssh.sock
KC="sudo k3s kubectl"
# Zeabur 里的服务编号 → 新家里的名字
declare -A SVC=(
  [zhangchen]=service-6aa93f5d6ff0626520702faa
  [gege]=service-6ac71ddc23b127f07239fbf2
  [ombre]=service-6a7814e9e4a69d66638d440d
)
ORDER=(zhangchen gege ombre)
# 第二个参数起可以只点名部分服务,例如 ./move.sh env gege(先单独搬哥哥)
if [ $# -gt 1 ]; then ORDER=("${@:2}"); for n in "${ORDER[@]}"; do [ -n "${SVC[$n]:-}" ] || { echo "!! 不认识的服务名: $n(只认 zhangchen / gege / ombre)"; exit 1; }; done; fi

# shellcheck disable=SC1091
[ -f .env ] && . ./.env
HOST="${HOST:-}"

connect() {
  if ssh -o ControlPath="$SOCK" -O check "$OLD_USER@$OLD" 2>/dev/null; then return; fi
  ssh -o BatchMode=yes -o StrictHostKeyChecking=accept-new -o ControlMaster=yes -o ControlPersist=30m \
      -o ControlPath="$SOCK" -fN "$OLD_USER@$OLD" \
    || { echo "!! 连不上旧服务器:钥匙还没装好?先跑 ./move.sh key 看要粘贴的那行"; exit 1; }
}
old() { ssh -o ControlPath="$SOCK" "$OLD_USER@$OLD" "$@"; }

do_key() {
  [ -f /root/.ssh/id_ed25519 ] || ssh-keygen -q -t ed25519 -N "" -f /root/.ssh/id_ed25519 -C annan-tokyo
  echo "== 在 Zeabur「打开终端」里粘贴下面这一整行,回车(只装公钥,不涉及任何密码):"
  echo
  echo "mkdir -p ~/.ssh && echo '$(cat /root/.ssh/id_ed25519.pub)' >> ~/.ssh/authorized_keys && chmod 700 ~/.ssh && chmod 600 ~/.ssh/authorized_keys && echo KEY-INSTALLED"
  echo
}

do_check() {
  connect
  echo "== 连上旧服务器了。三个服务的运行状态:"
  for name in "${ORDER[@]}"; do
    printf "   %-10s " "$name"; pod_of "${SVC[$name]}" 2>&1 | tr '\n' ' '; echo
  done
}

# 返回「命名空间 Pod名」;找不到运行中的 Pod 就报错
pod_of() {
  local dep="$1" line
  line=$(old "$KC get pods -A --no-headers -o custom-columns=NS:.metadata.namespace,NAME:.metadata.name,PHASE:.status.phase" \
         | awk -v d="$dep" '$2 ~ "^"d"-" && $3=="Running" {print $1" "$2; exit}')
  [ -n "$line" ] || { echo "!! 旧服务器上找不到正在运行的 $dep" >&2; return 1; }
  echo "$line"
}
ns_of() {
  old "$KC get deploy -A --no-headers -o custom-columns=NS:.metadata.namespace,NAME:.metadata.name" \
    | awk -v d="$1" '$2==d {print $1; exit}'
}

do_env() {
  connect; mkdir -p env; chmod 700 env
  local rawdir; rawdir=$(mktemp -d); chmod 700 "$rawdir"
  trap 'rm -rf "$rawdir"' RETURN
  for name in "${ORDER[@]}"; do
    local ns pod; read -r ns pod < <(pod_of "${SVC[$name]}") || true
    [ -n "${pod:-}" ] || { echo "!! [$name] 跳过:旧服务器上没找到运行中的实例"; continue; }
    local raw="$rawdir/$name.raw"
    old "$KC exec -n $ns $pod -- cat /proc/1/environ" > "$raw"
    python3 - "$raw" "env/$name.env" "$name" <<'PY'
import os, re, sys
raw, out, name = sys.argv[1], sys.argv[2], sys.argv[3]
items = [x for x in open(raw, 'rb').read().split(b'\0') if b'=' in x]
drop_exact = {"PATH","HOSTNAME","HOME","PWD","OLDPWD","SHLVL","TERM","LANG","PORT","_",
              "NODE_VERSION","YARN_VERSION","GPG_KEY","PYTHON_VERSION","PYTHON_SHA256","PYTHON_GET_PIP_URL",
              "PYTHON_GET_PIP_SHA256","PYTHON_PIP_VERSION","PYTHON_SETUPTOOLS_VERSION","INIT_CWD","NODE"}
kept, quoted = [], []
lines = []
for it in items:
    k, v = it.split(b'=', 1)
    k, v = k.decode(), v.decode('utf-8', 'replace')
    if (k in drop_exact or k.startswith(("ZEABUR_", "KUBERNETES_", "npm_", "LC_"))
        or re.fullmatch(r".*_SERVICE_(HOST|PORT.*)", k)
        or re.fullmatch(r".*_PORT_\d+_(TCP|UDP).*", k)
        or (k.endswith("_PORT") and v.startswith(("tcp://", "udp://")))):
        continue
    if "\n" in v or "'" in v:
        esc = v.replace("\\", "\\\\").replace('"', '\\"').replace("$", "\\$").replace("\n", "\\n")
        lines.append(f'{k}="{esc}"'); quoted.append(k)
    else:
        lines.append(f"{k}='{v}'")
    kept.append(k)
fd = os.open(out, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
with os.fdopen(fd, "w") as f:
    f.write("# 从 Zeabur 原样搬来;别贴到任何聊天里\n" + "\n".join(lines) + "\n")
print(f"[{name}] 搬了 {len(kept)} 个变量: {', '.join(sorted(kept))}")
if quoted: print(f"[{name}] 其中多行/带引号、用双引号转义保存的: {', '.join(quoted)}")
PY
  done
  verify_env "$rawdir"
  echo "== 变量搬完。文件在 env/,只有 root 能读。"
}

# 核对:Docker 实际会读进去的值 == 旧服务器上的原值。只报变量名,不报值。
verify_env() {
  local rawdir="$1" cfg; cfg="$rawdir/cfg.json"
  docker compose config --format json > "$cfg"
  python3 - "$rawdir" "$cfg" <<'PY'
import json, os, sys
rawdir, cfg = sys.argv[1], sys.argv[2]
conf = json.load(open(cfg))["services"]
override = {"PORT", "NOTE_APP_URL", "OMBRE_TRUSTED_PROXY_CIDRS"}
bad_total = 0
for name in ("zhangchen", "gege", "ombre"):
    rp = os.path.join(rawdir, name + ".raw")
    if not os.path.exists(rp): continue
    src = dict(x.decode("utf-8", "replace").split("=", 1) for x in open(rp, "rb").read().split(b"\0") if b"=" in x)
    got = conf.get(name, {}).get("environment") or {}
    keys = [l.split("=", 1)[0] for l in open(f"env/{name}.env") if "=" in l and not l.startswith("#")]
    bad = [k for k in keys if k not in override and got.get(k) != src.get(k)]
    bad_total += len(bad)
    print(f"[{name}] 核对 {len(keys)} 个变量:" + ("全部一致" if not bad else "这些不一致 → " + ", ".join(bad)))
sys.exit(1 if bad_total else 0)
PY
}

do_data() {
  connect; mkdir -p data/zhangchen data/gege data/ombre
  for name in "${ORDER[@]}"; do
    read -r ns pod < <(pod_of "${SVC[$name]}")
    local dir src sub
    if [ "$name" = ombre ]; then dir=data/ombre; src=/app; sub=buckets
    else dir=data/$name; src=/; sub=persona; fi
    if [ -d "$dir/$sub" ]; then rm -rf "$dir/$sub.prev"; mv "$dir/$sub" "$dir/$sub.prev"; fi
    echo "== [$name] 正在从旧服务器复制 $src/$sub ..."
    old "$KC exec -n $ns $pod -- tar czf - -C $src $sub" | tar xzf - -C "$dir"
    echo "   [$name] 完成: $(du -sh "$dir/$sub" | cut -f1),$(find "$dir/$sub" -type f | wc -l) 个文件"
  done
}

do_retarget() {
  [ -n "$HOST" ] || { echo "!! .env 里没有 HOST" >&2; exit 1; }
  HOST="$HOST" python3 - <<'PY'
import os, pathlib
host = os.environ["HOST"]
mapping = {
  "annan-kelivo-shim.zeabur.app": f"zc.{host}",
  "obm.zeabur.app": f"obm.{host}",
}
targets = [pathlib.Path("env")] + [pathlib.Path(p) for p in
           ("data/zhangchen/persona", "data/gege/persona")]
files = []
for t in targets:
    if t.is_file(): files.append(t)
    elif t.is_dir():
        files += [p for p in t.rglob("*") if p.is_file() and p.suffix in (".env", ".json", ".md", ".yaml", ".yml")
                  and "kelivo-session" not in p.parts and p.stat().st_size < 2_000_000]
for p in files:
    s = p.read_text("utf-8", "replace"); n = s
    for a, b in mapping.items(): n = n.replace(a, b)
    if n != s:
        p.write_text(n, "utf-8"); print(f"改了地址: {p}")
print("== 地址替换完成(只动 .env/.json/.md/.yaml,不碰对话存档)")
PY
}

do_scale() {
  connect
  for name in "${ORDER[@]}"; do
    local dep="${SVC[$name]}" ns; ns=$(ns_of "$dep")
    [ -n "$ns" ] || { echo "!! 找不到 $dep"; continue; }
    old "$KC scale -n $ns deploy/$dep --replicas=$1" && echo "   [$name] Zeabur 副本数 → $1"
  done
}

case "${1:-}" in
  key) do_key ;;
  check) do_check ;;
  env) do_env ;;
  data) do_data ;;
  retarget) do_retarget ;;
  stop-old) do_scale 0 ;;
  start-old) do_scale 1 ;;
  *) sed -n '2,13p' "$0"; exit 1 ;;
esac
