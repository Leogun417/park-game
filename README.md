# 抢车位 · 朋友局

零依赖 Node 实现，单进程 + 一个 JSON 文件，适合 2 核 2G 小主机、20 来个朋友玩。

## 服务器约束（开发红线）

目标主机固定为 **2 vCPU / 2GB RAM / 3Mbps 带宽 / 单机单进程**，设计规模 20–30 人。当前架构就是按这个上限写的，**不要在现有基础上继续堆重功能**：

| 维度 | 硬上限 |
|---|---|
| 依赖 | 0 npm 依赖，仅 Node 内置模块 |
| 服务 | 1 个 Node 进程，不引入数据库 / Redis / MQ / Docker / Nginx |
| 内存 | Node 常驻 < 100MB |
| CPU | 全量结算 < 1s；不做服务端图片处理、bcrypt、复杂搜索 |
| 存储 | 单个 `data.json` < 5MB/年；不本地存图片/视频/附件 |
| 带宽 | 首屏本地资源 < 300KB；车型图片由浏览器直连 Wikimedia |
| 规模 | 30 玩家 / 90 个车位 |

如果新需求突破上表，**先升级主机（至少 4C4G）或换数据库架构**，不要直接加依赖硬扛。完整约束和禁止项见 [`docs/抢车位-需求文档.md`](docs/抢车位-需求文档.md)。

## 文件

```
park-game/
├── server.js          # 全部后端逻辑 + 静态文件托管
├── public/
│   ├── index.html     # 登录与页面骨架
│   ├── app.js         # 前端交互
│   └── style.css      # 样式
├── docs/
│   └── 抢车位-需求文档.md  # 完整需求与服务器硬约束
└── data/
    └── data.json      # 首次启动时自动生成（含初始邀请码）
```

## 本地启动

```bash
cd park-game
node server.js
```

浏览器打开 `http://localhost:8080`。

首次启动会在控制台打印 **8 个初始邀请码**和**随机生成的管理员口令**（只在控制台显示，前端没有默认值）。新朋友填「邀请码 + 昵称」注册一次，以后只填昵称就能进。如果想自己指定管理员口令，可用环境变量：

```bash
ADMIN_PIN=你的口令 node server.js
```

**管理台**：登录页切到「管理员」页签，输入口令即可进入，**不需要玩家账号**。主功能是生成邀请码（点一下即可复制）；另含玩家总览、补偿金币、重置玩家、立即结算。已在游戏内登录的管理员，可在「设置 → 进入管理台」直达。

## 部署到云主机

> 目标服务器 `117.72.101.237:22` 的完整命令见 [`docs/部署到服务器.md`](docs/部署到服务器.md)。

1. 安装 Node.js 18+（推荐 20/22）：

   ```bash
   curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
   sudo apt-get install -y nodejs
   ```

2. 上传目录：

   ```bash
   scp -r park-game root@服务器IP:/opt/
   ```

3. 启动：

   ```bash
   cd /opt/park-game
   node server.js
   ```

4. 安全组放行 **8080**，朋友访问 `http://服务器IP:8080`。

5. 如果嫌 `:8080` 难看，可以把 80 转发到 8080（依然没有 HTTPS）：

   ```bash
   sudo iptables -t nat -A PREROUTING -p tcp --dport 80 -j REDIRECT --to-port 8080
   ```

### 用 systemd 守护（可选）

`/etc/systemd/system/parkgame.service`：

```ini
[Unit]
Description=Park Game
After=network.target

[Service]
Type=simple
WorkingDirectory=/opt/park-game
Environment=ADMIN_PIN=改成你自己的口令
ExecStart=/usr/bin/node /opt/park-game/server.js
Restart=always
RestartSec=3

[Install]
WantedBy=multi-user.target
```

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now parkgame
sudo systemctl status parkgame
```

## 数据备份

所有数据都在 `/opt/park-game/data/data.json`。加一条 crontab 每天备份、保留 7 天：

```bash
0 3 * * * mkdir -p /opt/park-game/backup && cp /opt/park-game/data/data.json /opt/park-game/backup/data.$(date +\%F).json && find /opt/park-game/backup -name 'data.*.json' -mtime +7 -delete
```

恢复时停服务，把备份文件复制回 `data/data.json`，再启动即可。

## 安全提醒

- 没有域名、没有 HTTPS，**不要用公共 WiFi 登录**。
- 玩家没有口令，输入昵称即可进入，别用别人猜得到的昵称。
- 管理员口令首次启动随机生成并存在 `data.json`，只打印到控制台；不要写进前端或公开渠道。
- 建议 SSH 改端口、密钥登录、禁密码登录，安全组只开必要端口。
- 邀请码一次性、30 天有效，别发到公开群里。
- 车型图片来自 Wikimedia Commons（多为 CC BY-SA），远程引用，加载需要服务器能访问外网。
