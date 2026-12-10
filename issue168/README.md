# Issue #168 生产验收证据（增长闭环与前端异常监控）

> 验收环境：**生产** `https://veripaper.me` / `https://api.veripaper.me`
> 代码基线：`main@093a524`（后端运行时 `eb5b3f3`，alembic head `e5f1a8c2d3b7`）
> 验收时间：2026-12-10T15:26:54Z – 15:27:21Z（UTC）
> 执行方式：测试机 10.0.10.2 上 Playwright（Chromium）驱动真实浏览器，连接生产 API
> 脚本：`frontend/issue168/issue168-verify.mjs`（本次验收专用，未提交仓库）
> 汇总：**17/17 checks PASSED**（`verify-result.json`）

## 一、验收范围与结果

### A. UTM 渠道归因落库（生产 API + DB 实证）
| # | 检查 | 结果 |
| --- | --- | --- |
| 1 | 落地页带 `?utm_source=zhihu&utm_medium=social&utm_campaign=launch_issue168` 后 `landing_view` 事件落库并携带完整 UTM | ✅ |
| 2 | 已登录态事件（`auth_success` / `task_created`）继续携带 UTM（同会话延续） | ✅ 3/3 事件含 UTM |
| 3 | UI 建任务（真实表单）→ `task_created` 携带 UTM 且 `is_demo=false` | ✅ |

### B. 后台渠道漏斗 API + UI
| # | 检查 | 结果 |
| --- | --- | --- |
| 4 | `GET /admin/console/funnel?days=7` → 200，含 `channels[]` 拆分 | ✅ |
| 5 | `zhihu` 渠道链路：`visitors=8 / registered_users=1 / task_creators=1` | ✅ |
| 6 | 直接访问（无归因）独立成行 | ✅ `["direct","zhihu"]` |
| 7 | `/admin` → 增长页签 → 渠道拆分表渲染（`data-test=admin-funnel-channel-row` × 2） | ✅ |

### C. 前端异常上报 / 聚合 / 脱敏
| # | 检查 | 结果 |
| --- | --- | --- |
| 8 | 浏览器注入 `window.onerror` + `unhandledrejection`（含 `sk-*` / `ghp_*` token 与本地绝对路径）→ `POST /telemetry/errors` 落库 | ✅ `202` |
| 9 | `GET /admin/console/errors?days=7` → 200，前端来源分组，`fingerprint/count/first_seen/last_seen/route/app_version` 齐全 | ✅ |
| 10 | 服务端脱敏：`sk-*` / `ghp_*` / `AIza*` / PRIVATE KEY 全部替换，本地路径（`C:\Users` / `/home/ylin`）删除 | ✅ |
| 11 | 管理台异常面板渲染（`data-test=admin-error-row` × 2，含「全部/前端/后端」筛选） | ✅ |

`api-funnel.json` / `api-errors.json` 为验收时生产 API 原始响应（已脱敏为验收专用数据）。

## 二、媒体清单

| 文件 | 内容 |
| --- | --- |
| `01-landing-with-utm.png` | 落地页（URL 已带 UTM，浏览器上下文 A） |
| `02-probe-task-detail.png` | UI 创建的任务详情（`00c174ac-…`，随后已取消并清理） |
| `03-admin-growth-overview.png` | 管理台 · 增长页签总览（漏斗主链路 + 渠道拆分入口） |
| `04-admin-funnel-channels.png` | 渠道拆分表：`direct` / `zhihu` 两行（8 访客 / 1 注册 / 1 建任务） |
| `05-admin-errors-panel.png` | 前端异常聚合面板（2 组，`Issue #168 验收用…`） |
| `06-admin-errors-frontend-filter.png` | 异常面板「仅前端」筛选视图 |
| `issue168-flow-a.mp4` | 16.8s 录屏：UTM 落地 → 账号密码登录 → UI 建任务 → 取消 → 注入异常 |
| `issue168-flow-b.mp4` | 12.0s 录屏：admin 登录 → `/admin` 增长页签 → 渠道拆分表 → 异常面板 |

视频由 Playwright WebM 录制转 H.264 MP4（16:8s / 12.0s）。

## 三、勘误与偏差

1. **前端部署链路**：Cloudflare Pages 项目 `multi-agent-assistant` 已接 GitHub Actions 自动构建；本次合并后曾出现边缘缓存把
   `LoginView-kSIo_OiS.js` 的请求回退成 `index.html`（`Content-Type: text/html`，动态 import 报 MIME 错误），
   `purge_everything` 后恢复。**结论：以后前端改动只需 push main，由 Git 集成构建部署；不要再手动直传 Pages**（直传不会被自定义域识别为新生产）。
2. 验收期间产生的探针任务、`analytics_event`、`error_report` 已在评论后清理（仅保留生产真实数据）。

## 四、复现命令

```bash
# 测试机（10.0.10.2）上的只读复跑（需 production admin 凭据）
cd ~/vp-test/frontend/issue168
set -a; . ./evidence.env; set +a
node issue168-verify.mjs
```
