# 搬家:Zeabur → 腾讯云东京(2026-10-22)

新服务器 `43.165.187.221`(轻量 2核4G,Docker CE 镜像),三个服务同机:

| 服务 | 代码 | 对外地址 |
|---|---|---|
| 张辰 | kelivo-shim `main` | `https://zc.43-165-187-221.sslip.io` |
| 哥哥 | kelivo-shim `myle` | `https://gg.43-165-187-221.sslip.io` |
| ombre-brain | Ombre-Brain `main` | `https://obm.43-165-187-221.sslip.io` |

## 一、搭架子(不影响 Zeabur 上的线上服务)

```bash
mkdir -p /opt/annan && cd /opt/annan
git clone --depth 1 -b deploy-tokyo https://github.com/siyuan20040601-create/kelivo-shim.git kit
cp kit/deploy/tokyo/{docker-compose.yml,Caddyfile,move.sh} . && chmod +x move.sh
echo 'HOST=43-165-187-221.sslip.io' > .env
mkdir -p env data/zhangchen/persona data/gege/persona data/ombre/buckets && chmod 700 env
touch env/zhangchen.env env/gege.env env/ombre.env && chmod 600 env/*.env
docker compose build            # 第一次要几分钟
docker compose up -d caddy      # 先只起 Caddy,验证证书能签下来
```

⚠️ 正式切换之前**不要**启动 zhangchen / gege:它们一启动就去拉 Telegram 消息,
会和 Zeabur 上还在跑的同一个机器人抢消息。

## 二、正式切换(安安不聊天的十几分钟)

```bash
cd /opt/annan
./move.sh env         # 搬变量(会问一次 Zeabur 服务器 root 密码,由安安输入)
./move.sh data        # 搬 /persona ×2 和记忆库(此刻别聊天)
./move.sh retarget    # 旧 zeabur.app 地址 → 新地址
./move.sh stop-old    # Zeabur 三个服务停下(Telegram 让给新家)
docker compose up -d  # 新家全部启动
docker compose logs -f --tail=50 zhangchen gege
```

反悔:`docker compose stop zhangchen gege ombre && ./move.sh start-old`。

## 三、切换后要改的外部指向

- Kelivo 里张辰的 API 地址 → `https://zc.43-165-187-221.sslip.io`
- 手机主屏幕的投递页 / 家门口书签 → 新的 zc 地址
- claude.ai 里连 ombre 记忆库的连接器(obm)→ `https://obm.43-165-187-221.sslip.io/mcp`
- `/persona/.mcp.json` 里的地址由 `move.sh retarget` 自动改好

## 日常

- 看日志:`docker compose logs -f --tail=100 <服务>`
- 改了代码:push 对应分支后 `docker compose build <服务> && docker compose up -d <服务>`
- 腾讯云到期日在控制台;**过期不续费会删机器和数据**。
