# Issue #171 验收证据 — 前端 Pages Direct Upload 纳入 GitHub Actions CD

- 日期：2026-12-11
- 主分支：`897213b5f40ad411fcba3106974c8cdd42af836e`（PR #196 merge commit）
- 生产地址：https://veripaper.me/ ｜ API：https://api.veripaper.me/api/v1/health/ready
- 变更：`.github/workflows/deploy.yml` 新增 `Deploy Frontend (Cloudflare Pages)` job（runner 构建 → `wrangler@4.157.0 pages deploy` Direct Upload → 部署后探活），并新增 `workflow_dispatch` 的 `target`（auto/both/backend/frontend）与 `ref` 参数；Cloudflare Pages 项目关闭「自动生产构建」（`production_deployments_enabled=false`，GitHub 集成与 PR 预览保留）。
- 私有运维文档同步（不公开）：`docs/ops-private/docs/runbooks/ecs-deployment.md` §13.1、`docs/ops-private/docs/runbooks/cloudflare-pages.md` §4。

## 验收项

| # | 验收点 | 结果 | 证据 |
| --- | --- | --- | --- |
| 1 | CI 绿后自动同时部署后端 + 前端 | ✅ Deploy run 48734632528（workflow_run，main，897213b）双 job 成功：Frontend 149811946839 / Backend 149811947231；生产 canonical = 175b481b（ad_hoc，commit 897213b） | 03-actions-auto-deploy.png、04-actions-auto-frontend-steps.png、03-auto-deploy-run.json |
| 2 | 可手动重部署 / 回滚 | ✅ 合并后 dispatch run 48735707452（target=frontend, ref=897213b）成功：backend skipped、frontend success；新生产部署 81187c06（ad_hoc，commit 897213b） | 05-actions-dispatch-main.png、06-actions-dispatch-main-steps.png、02-dispatch-main-run.json |
| 3 | 前端不再依赖人工 `deploy-pages.mjs` | ✅ Pages 自动生产构建已关闭：merge push 产生的 github:push 生产记录 d5da6f90 停留 `queued/idle` 未构建、未上线；canonical 始终是 Actions ad_hoc 部署 | 06-pages-project.json（production_deployments_enabled=false）、07-deployments-detail.json、10-pages-deployments-final.json |
| 4 | 生产冒烟 | ✅ 首页 200，`assets/index-04BbVWqn.js` 200（102,269 B）；`/health/ready` = ready（db/redis/vector/llm_credentials ok）；服务器 HEAD = 897213b5f4 | 08-production-home-final.png、09-production-asset-final.json、12-production-server-sha.txt |

## 回滚方式（已写入私有 runbook）

`Actions → Deploy → Run workflow`：`target=frontend` + `ref=<上一个已验证提交 SHA>`；后端回滚仍走原镜像回滚逻辑（Deploy workflow 内自动回滚）。紧急情况可在 Cloudflare Dashboard 将历史 production 部署 Promote 回滚。

## 文件清单

- 截图：01-actions-dispatch-frontend.png（合并前前端-only dispatch）、02-actions-frontend-steps.png、03-actions-auto-deploy.png、04-actions-auto-frontend-steps.png、05-actions-dispatch-main.png、06-actions-dispatch-main-steps.png、07-actions-deploy-workflow-list.png、08-production-home-final.png
- 视频：issue171-actions-cd.mp4（录屏：dispatch 前端-only → 自动双 job 部署 → 生产首页）
- JSON：01-dispatch-prerelease-run.json、02-dispatch-main-run.json、03-auto-deploy-run.json、04-pages-deployments-after-merge.json、06-pages-project.json、07-deployments-detail.json、09-production-asset-final.json、10-pages-deployments-final.json、11-deploy-runs-list.json、pr-merge.json、pages-source-before/after.json
- 其他：merge-sha.txt、12-production-server-sha.txt

## 部署时间线（UTC）

- 06:58:15 Pages production ad_hoc eab3147c04（合并前验证 dispatch）
- 07:06:12 PR #196 merge → 897213b
- 07:06:14 github:push 生产记录 d5da6f90（idle，未构建）
- 07:15:06 Pages production ad_hoc 175b481b（自动 CD 部署 897213b）
- 07:23:14 Pages production ad_hoc 81187c06（合并后手动 dispatch 部署 897213b）

## 遗留观察

- Pages GitHub 集成在关闭自动生产后仍会在 push 时创建一条 production 占位部署记录（d5da6f90，stages 全 idle），不影响线上（canonical 不指向它）；PR 预览部署保持可用。
- Actions runner 对 Node 20 目标 action 打印弃用告警（Node 24 forced），暂不影响运行。
- main CI 会对 `deploy-frontend` 的构建产物做 Cloudflare Pages PR 预览检查（保留）。
