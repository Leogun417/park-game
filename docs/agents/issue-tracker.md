# Issue tracker

在 [Leogun417/park-game](https://github.com/Leogun417/park-game/issues) 的 GitHub Issues 中跟踪议题和规格。使用 `gh` CLI，在仓库内运行命令。需要显式指定目标时用 `--repo Leogun417/park-game`。

## 议题操作

- 发布议题或规格时，运行 `gh issue create --title "<标题>" --body-file <文件>`。
- 读取指定议题时，运行 `gh issue view <编号> --comments`。需要结构化结果时，用 `gh issue view <编号> --json number,title,body,labels,comments`。
- 查看待分诊议题时，运行 `gh issue list --state open --json number,title,body,labels,comments`，按需加 `--label` 或调整 `--state`。
- 回复用 `gh issue comment <编号> --body-file <文件>`。增删标签用 `gh issue edit <编号> --add-label "<标签>"` 或 `--remove-label "<标签>"`。关闭议题用 `gh issue close <编号> --comment "<原因>"`。
- 根据 [分诊标签](triage-labels.md) 将分诊角色转换为实际标签。

## Pull requests as a triage surface

**PRs as a request surface: no.**

将此项改为 `yes` 时，外部 PR 使用与议题相同的分诊角色和状态。通过 GitHub API 列出打开的 PR，保留作者身份为 `CONTRIBUTOR`、`FIRST_TIME_CONTRIBUTOR` 或 `NONE` 的 PR。用 `gh pr view <编号> --comments` 和 `gh pr diff <编号>` 查看讨论与变更，用 `gh pr comment`、`gh pr edit`、`gh pr close` 更新。GitHub Issues 和 PR 共用编号，启用 PR 分诊后，先用 `gh pr view <编号>` 解析单独给出的编号，再到 Issues 查找。

## Wayfinder

- **地图**保存 Notes、Decisions-so-far 和 Fog，创建时加 `wayfinder:map` 标签。
- **子议题**使用 `wayfinder:<type>` 标签，类型为 `research`、`prototype`、`grilling` 或 `task`。通过 GitHub API 把子议题关联到地图。如果仓库未启用子议题，在地图正文中添加任务列表，并在子议题开头写 `Part of #<地图编号>`。
- **阻塞关系**使用 GitHub issue dependencies。调用 `gh api --method POST repos/Leogun417/park-game/issues/<子议题编号>/dependencies/blocked_by -F issue_id=<阻塞议题数据库 ID>`，数据库 ID 通过 `gh api repos/Leogun417/park-game/issues/<编号> --jq .id` 获取。依赖功能不可用时，在正文开头使用 `Blocked by: #<编号>, #<编号>`。
- **领取与完成**从该地图下选择已打开、无阻塞、未分配且编号最小的子议题。开工前运行 `gh issue edit <编号> --add-assignee @me`。完成后用 `gh issue close <编号> --comment "<答案>"` 记录答案，并把结论摘要和议题链接写入地图的 Decisions-so-far。
