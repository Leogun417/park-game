# 抢车位 · 朋友局

一个 Node 进程和一个本地 SQLite 数据库，供 20–30 位朋友游玩。玩家可以拜访停车场，点空位停车，主动取车或给占位的朋友贴条。停车和离场动画在浏览器里播放，金币和车位状态由服务端结算。

## 本地启动

使用 Node.js 22.16+，推荐 Node.js 24 LTS。仓库包含编译后的前端文件，启动游戏不需要安装 npm 依赖。

```bash
node server.js
```

打开 `http://localhost:8080`。空库首次启动时，控制台会显示 8 个初始邀请码和生成的管理员口令。也可通过 `ADMIN_PIN` 指定管理口令。管理台支持独立登录。玩家第一次用邀请码和昵称注册，以后按昵称进入。

可用环境变量为 `ADMIN_PIN`（管理口令）、`PORT`（默认 `8080`）、`HOST`（默认监听 `0.0.0.0`）和 `DATA_DIR`（默认项目下的 `data`）。本地独立试玩可以设置临时数据目录。使用下面的命令时，SQLite 文件会创建在临时目录，而项目内的存档保持原样。

```bash
HOST=127.0.0.1 DATA_DIR="$(mktemp -d)" node server.js
```

## 开发

```bash
npm ci
npm run typecheck
npm run build
npm test
```

停车场组件位于 `src/parking-scene.ts`，编译到 `public/parking-scene.js`。修改组件后同时提交源码和编译产物，服务器直接托管生成的 JavaScript。原有页面逻辑在 `public/app.js`，服务端入口是 `server.js`，SQLite 表和旧存档迁移在 `storage.js`。

原创新画面和 25 张车型贴图位于 `public/art`，使用内置 ImageGen 生成后打包为 WebP。场景提示词为「原创中式社区停车场，俯视、暖色院落和绿植，路面留空，右侧为入口，无车辆和文字」。车型提示词为「同一俯视角度的 Q 版车，5 行 5 列透明图集，25 个独立车型、统一轮廓风格、无品牌标记」。游戏按需加载图片，服务器只提供静态文件。

## 存档与备份

第一次启动时，如果 `data/park.sqlite` 尚未初始化且同目录有旧 `data.json`，会自动导入。玩家、余额、有效停车、邀请码、有效会话、留言和流水会保留。旧 JSON 原样保留，后续启动以 SQLite 为准。旧数据若有双向关系断裂的停车记录，相关车辆会回到空闲，已入账金币保持原值。JSON 无法读取或导入失败时服务退出，可修复旧文件后重试。

```bash
mkdir -p backup
node backup.js "backup/park-$(date +%F-%H%M%S).sqlite"
```

备份命令可以在应用运行时执行。恢复前先停止服务并备份现库，再用已核验的备份替换 `data/park.sqlite`。不要将存档、备份、口令或会话提交到 Git。

## 部署

目标资源仍是 2 vCPU / 2 GB RAM / 3 Mbps，单机单进程，最多 30 位新注册玩家和 49 条 SSE 连接。首次加载应用界面的本地资源目标为 300 KB，车市图片按可见范围加载。无需独立数据库服务。

现有线上环境是 CentOS 7 / Node 16，需先准备支持新版 Node 的环境再部署本分支。部署和迁移步骤见 [部署说明](docs/部署到服务器.md)。
