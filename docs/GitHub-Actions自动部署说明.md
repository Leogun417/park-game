# GitHub Actions 多人协作自动构建与部署说明

仓库已内置完整的 CI/CD 工作流 [.github/workflows/park-game.yml](../.github/workflows/park-game.yml) 与服务器发布脚本 [scripts/deploy-park-game.sh](../scripts/deploy-park-game.sh)，支持：

- **提 PR 到 `main`**：自动运行类型检查、TypeScript 编译、JS 语法校验与全部 `node --test` 单元测试，红灯拦截合入。
- **合并到 `main`**：自动打包运行文件（`server.js`、`storage.js`、`releases.js`、`backup.js`、`public/`，**绝不包含线上 `data/` 存档**）并上传 Artifact。
- **平滑接入自动发布**：无需反复改 YAML，按下面 4 步即可从「验证 SSH → 手动发布 → 合入 `main` 全自动发布」。

---

## 第一步：服务器准备专用部署账号与发布脚本（一次性）

在生产服务器执行（假设程序目录为 `/opt/park-game`，systemd 服务名为 `parkgame`）：

```bash
# 1. 创建专用部署账号（已有可跳过）
sudo useradd -m -s /bin/bash parkdeploy
sudo -u parkdeploy mkdir -p /home/parkdeploy/.ssh /home/parkdeploy/incoming
sudo chmod 700 /home/parkdeploy/.ssh

# 2. 让部署账号对 /opt/park-game 具备读写权限（保持 data/ 归属一致）
sudo chown -R parkdeploy:parkdeploy /opt/park-game

# 3. 仅放行重启与查看 parkgame 日志的免密 sudo 权限（最小权限原则）
sudo tee /etc/sudoers.d/parkdeploy >/dev/null <<'EOF'
parkdeploy ALL=(root) NOPASSWD: /usr/bin/systemctl restart parkgame, /usr/bin/systemctl status parkgame, /usr/bin/journalctl -u parkgame *
EOF
sudo chmod 440 /etc/sudoers.d/parkdeploy
sudo visudo -cf /etc/sudoers.d/parkdeploy

# 4. 安装发布脚本（从仓库 scripts/deploy-park-game.sh 复制到 /usr/local/bin/deploy-park-game）
sudo install -m 755 scripts/deploy-park-game.sh /usr/local/bin/deploy-park-game
```

> 若服务器 `systemctl` 路径是 `/bin/systemctl`（可用 `command -v systemctl` 确认），请同步调整 `/etc/sudoers.d/parkdeploy` 中的路径。

---

## 第二步：生成自动化专用 SSH 密钥对

在本地或服务器上生成一对**无密码短语**的专用部署密钥：

```bash
ssh-keygen -t ed25519 -C "github-actions-park-game" -f ./park-deploy-key -N ""
```

1. 把 `park-deploy-key.pub` 的内容追加到服务器 `/home/parkdeploy/.ssh/authorized_keys`（权限 `600`）。
2. 在服务器执行下面命令，获取主机指纹（用于 `DEPLOY_KNOWN_HOSTS`）：
   ```bash
   echo "<服务器公网IP> $(cat /etc/ssh/ssh_host_ed25519_key.pub)"
   ```
   （如果 SSH 端口不是 `22`，格式改为 `[<服务器公网IP>]:<端口> $(cat /etc/ssh/ssh_host_ed25519_key.pub)`）

---

## 第三步：在 GitHub 仓库配置 Environment 与 Secrets

1. 打开 GitHub 仓库 **Settings → Environments → New environment**，名称填 **`production`**。
2. 在 `production` 环境的 **Deployment branches and tags** 中勾选 **Selected branches and tags**，仅允许 **`main`** 分支。
3. 在 `production` 环境中添加 **Environment secrets**：
   - `DEPLOY_HOST`：服务器公网 IP 或域名
   - `DEPLOY_USER`：`parkdeploy`（或你创建的专用部署账号）
   - `DEPLOY_SSH_KEY`：`park-deploy-key` 私钥文件完整内容
   - `DEPLOY_KNOWN_HOSTS`：第二步获取的主机公钥行
   - `DEPLOY_PORT`（可选）：SSH 非 22 端口时填写，不填默认 `22`

---

## 第四步：分阶段验收与开启全自动发布

1. **验证 SSH 连通（不动线上代码）**：
   - 进入 **Actions → Park Game CI → Run workflow**，分支选 `main`，`deploy_mode` 选 **`check-ssh`**，点击运行。
   - 看到 `Deploy to production` 绿灯输出 `SSH connection verified.` 即连通成功。
2. **手动跑通首次真实发布**：
   - 再次点击 **Run workflow**，分支选 `main`，`deploy_mode` 选 **`deploy`**。
   - 脚本会自动完成：**校验语法 → `backup.js` 热备 `park.sqlite` → 替换代码（保留 `data/`）→ 重启 `parkgame` → 健康检查（失败自动回滚）**。
3. **开启「合入 `main` 自动发布」**：
   - 首次手动发布验收无误后，进入 **Settings → Secrets and variables → Actions → Variables**（注意是 Repository variables）。
   - 新增变量：**Name = `AUTO_DEPLOY`**，**Value = `true`**。
   - 从此以后，任何朋友提 PR 合入 `main` 后，GitHub Actions 都会自动完成「编译 → 测试 → 打包 → 备份 → 发布 → 健康检查」，无需人工登录服务器！如需临时暂停自动发布，把 `AUTO_DEPLOY` 改为 `false` 即可。
