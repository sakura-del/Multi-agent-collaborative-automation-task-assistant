# Issue #172 验收证据：可靠执行架构（队列 + 独立 Worker）与只读分享链接

- 验收时间：2026-12-11 18:26–19:06（Asia/Shanghai）
- 环境：生产 `https://veripaper.me` / API `https://api.veripaper.me`（Cloudflare Pages + ECS 自托管）
- 代码：`main` 提交 **`23c83dd`**（PR #197 后端队列/Worker/分享 + PR #198 分享页 404 状态修复，均 squash 合并）
- 部署：Actions `Deploy` run [48769528267](https://github.com/sakura-del/Multi-agent-collaborative-automation-task-assistant/actions/runs/48769528267)，`Deploy Backend (ECS)` 与 `Deploy Frontend (Cloudflare Pages)` 均 success；此前 main CI run 48768639461 success
- 账号：管理员 `Lingrove`（口令仅存服务器私有文件，不入仓库）；验收脚本使用 API 登录态，不写入任何口令
- 录屏：Playwright `record_video_dir` 录制 webm，ffmpeg 转 mp4（H.264, CRF 30, faststart）

## 场景与预期 vs 实际

| # | 场景 | 预期 | 实际 | 证据 |
| --- | --- | --- | --- | --- |
| 1 | 停掉 Worker（0 副本）后创建任务 A、B | 任务立即入库并显示排队位次与预计等待；不依赖 Web 进程执行 | A `status=planning`、`queue_position=1`、预计 0s；B `position=2`、预计 60s；页面横幅文案正确；`task_job` 2 条 `queued` | `shots/01-queue-task-1.png`、`shots/01-queue-task-2.png`、`videos/acceptance-queue.mp4`、`logs/queue.log` |
| 2 | `docker compose up -d --scale worker=2` 水平扩容 | 两个 Worker 并行认领两个排队任务 | 新副本启动即认领；A 进入规划、B 随后进入待确认；页面可正常确认规划 | `shots/02-plan-waiting-approval.png`、`videos/acceptance-approval.mp4`、`logs/approval.log` |
| 3 | 任务运行中重启 Worker（两次重启，落到不同副本） | 任务不丢失、不重复执行，自动继续 | 重启前 `running` → 重启后仍 `running`（attempts 1→2）→ 最终 `completed`，正文 7130 字符 | `shots/03-running.png`、`shots/03b-running-before-restart.png`、`shots/03c-after-restart-running.png`、`videos/acceptance-restart.mp4`、`logs/restart.log` |
| 4 | 任务完成态展示 | 详情页展示完成横幅与完整正文 | `04-completed.png` 显示完成状态与正文；`task.status=completed`、`final_output` 7130 字符 | `shots/04-completed.png`、`videos/acceptance-completed.mp4`、`logs/completed.log` |
| 5 | 生成只读分享链接并匿名访问 | 匿名可读正文/PRISMA/句级证据，零私密信息；公开 API 白名单字段 | 匿名打开 `https://veripaper.me/share/<token>` 直接渲染标题、正文 Markdown、PRISMA 与句级核验区块；快照仅含 `title/status/final_output/references/claims/claim_stats/prisma/token/created_at/updated_at/expires_at`；页面无账号、任务 ID、user_id、token 泄漏 | `shots/05-share-page.png`、`shots/06-share-page-full.png`、`videos/acceptance-share.mp4`、`logs/share.log` |
| 6 | 吊销分享链接 | 旧链接立即失效：页面「链接无效」、公开 API 404 | 吊销接口 204；匿名访问旧链接显示 `data-test="shared-not-found"`（「链接不存在或已失效」）；公开 API 返回 404 | `shots/07-share-revoked-404.png`、`logs/share.log` |

## 验收中发现并修复的真实缺陷

1. **已吊销分享链接展示通用错误而非「链接无效」**（阻塞场景 6）：`frontend/src/api/client.ts` 的 `normalizeError()` 未保留 HTTP `status`，`SharedTaskView.vue` 依赖 `status===404` 的判断永不成立。修复为 `ApiError` 携带 `status` 并补单测，PR #198（`aa0b1a2`）合并后重新部署，场景 6 全绿。
2. **验收脚本自身的选择器错误**：完成态断言使用了只在状态跃迁瞬间出现的 `task-completed-banner`，刷新后不存在；改为断言完成后的正文与状态 API 后通过。该问题只影响验收脚本，不影响产品。

## 清理

- 验收创建的任务 A/B 已在生产库删除（级联 `task_job`/`task_share_link`），清理后基线恢复：completed 115 / waiting_approval 5 / cancelled 28 / waiting_human 19 / failed 2 / paused 2；`task_job=0`、`task_share_link=0`（见 `logs/cleanup.log`）。
- 测试产生的限流键已清理：`ratelimit:*` 3 → 0（见 `logs/cleanup-redis.log`）。
- Worker 已恢复为生产常用副本数（2），健康检查正常。

## 证据文件

- `shots/01-queue-task-1.png` / `01-queue-task-2.png`：0 副本时排队位次与预计等待
- `shots/02-plan-waiting-approval.png`：扩容后任务进入待确认规划
- `shots/03-running.png` / `03b-running-before-restart.png` / `03c-after-restart-running.png`：运行中→重启→继续运行
- `shots/04-completed.png`：完成态正文
- `shots/05-share-page.png` / `06-share-page-full.png`：匿名分享页（含 PRISMA/句级核验、全页长图）
- `shots/07-share-revoked-404.png`：吊销后「链接无效」
- `videos/acceptance-queue.mp4`、`acceptance-approval.mp4`、`acceptance-restart.mp4`、`acceptance-completed.mp4`、`acceptance-share.mp4`：对应场景操作录屏
- `logs/queue.log`、`approval.log`、`restart.log`、`completed.log`、`share.log`：每项 PASS 明细与时间戳
- `logs/state.json`、`result.json`：任务状态轨迹（队列位置→待确认→运行→完成）与分享 API 断言结果
- `logs/cleanup.log`、`cleanup-redis.log`：生产数据清理与基线核对
