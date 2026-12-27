# AGENTS.md — 抢车位 · 朋友局 协作开发与自动部署指南

本仓库（`Leogun417/park-game`）已接入 GitHub Actions 全自动构建、测试与生产部署，**协作者与 AI 无需服务器密码、无需 SSH 密钥、无需手动登录服务器**。

## 1. 标准开发与发布流程

1. **先同步最新 `main` 再开功能分支**：
   ```bash
   git fetch origin
   git switch -c feat/<功能名> origin/main
   ```
2. **提交前本地必跑验证（全部通过后才可提交）**：
   - macOS / Linux：
     ```bash
     npm run typecheck
     npm run build
     node --test
     ```
   - Windows PowerShell（如遇 `npm.ps1` 策略拦截）：
     ```powershell
     npm.cmd run typecheck
     npm.cmd run build
     node --test
     ```
   - **构建产物**：TypeScript 源码位于 `src/`。运行 `npm ci` 安装开发依赖后，用 `npm start` 自动构建并启动本地服务。`public/generated/` 和 `runtime/` 由构建生成，Git 只跟踪源码与构建配置。CI 编译后测试并验证发布包。
3. **推送分支并提 PR 到 `main`**：
   ```bash
   git push -u origin feat/<功能名>
   gh pr create --base main --fill   # 若未安装 gh，可在 GitHub 网页创建 PR
   ```
   PR 打开后，GitHub Actions（`Park Game CI`）会自动运行类型检查、编译、语法校验与全部单元测试。
4. **合入 `main` 即全自动部署上线**：
   - 仓库已开启 `AUTO_DEPLOY = true`；PR 合并进 `main`（或拥有写权限直接推送到 `main`）后，GitHub Actions 自动依次完成：
     `构建与全量单测 → 打包发布包 → 上传至生产服 → 容器内 SQLite 在线热备 → 替换代码（保留线上 data/）→ 重启 parkgame 服务 → HTTP 健康检查（失败自动回滚）`。
   - 查看部署进度与日志：
     ```bash
     gh run list --repo Leogun417/park-game --limit 5
     gh run watch <run-id> --repo Leogun417/park-game --compact
     ```
   - 如需手动重跑发布（需仓库 Write 权限）：
     ```bash
     gh workflow run park-game.yml --repo Leogun417/park-game --ref main -f deploy_mode=deploy
     ```

## 2. 项目架构与硬约束（红线）

- **零运行时依赖**：禁止添加运行时 `npm` 依赖（`package.json` 仅保留 `devDependencies` 中的 `typescript`），继续使用 Node 22 内置 `node:sqlite`。
- **禁止提交敏感数据**：绝不提交 `data/` 存档、`backup/`、任何口令、Token 或私钥。
- **服务端 TypeScript**：服务端模块放在 `src/server/`，前后端共用的纯逻辑放在 `src/shared/`。`tsconfig.server.json` 将它们编译进 `runtime/`，CI 打包整个目录。新增服务端入口依赖时，同步更新部署脚本的文件校验清单。
- **新增根目录运行期 `.js` 文件必须同步打包清单**：如果 `server.js` 新 `require` 了根目录下的 `.js` 模块，**必须同步加进**：
  1. `.github/workflows/park-game.yml` 的发布包清单与校验；
  2. `scripts/deploy-park-game.sh` 的必需文件校验、备份快照、回滚与替换列表。
  （`public/` 与后端生成目录按目录整体发布，新模块随构建进入发布包。）
- **数据库 Schema 变更必须无损迁移**：改动表结构时须在 `storage.js` 递增 `PRAGMA user_version`，在 `BEGIN IMMEDIATE` 单事务内完成老库平滑升级，并在 `test/storage.test.js` 补充迁移回归测试。
- **版本更新公告复用**：若本次更新包含玩家需要感知的新规则/新玩法，在 `releases.js` 的 `RELEASES` 数组第 0 位新增一条更高版本号（如 `3.1.0`）的公告对象；上线后所有玩家首次进入会自动弹出一次公告，并可随时点击顶部 `📢` 按钮回看。若活动提前开发上线，可在该公告对象加上 `showFrom`（如 `'2027-01-01T00:00:00+08:00'`），未到时间前游戏内公告弹窗、历史列表及微信版本推送均自动隐藏，到点后自动生效推送。

## Agent skills

### Issue tracker

读写议题或发布规格时，使用 Leogun417/park-game 的 GitHub Issues。见 [议题跟踪](docs/agents/issue-tracker.md)。

### Triage labels

分诊议题时，使用五个默认角色与同名标签的映射。见 [分诊标签](docs/agents/triage-labels.md)。

### Domain docs

探索代码或讨论领域术语时，按单上下文布局查阅根目录的 `CONTEXT.md` 与 `docs/adr/`。见 [领域文档](docs/agents/domain.md)。
