# Issue #170 验收证据：SEO 基础资产 + 用户自助注销

> 关联 Issue：[#170](https://github.com/sakura-del/Multi-agent-collaborative-automation-task-assistant/issues/170)
> 关联 PR：[#193](https://github.com/sakura-del/Multi-agent-collaborative-automation-task-assistant/pull/193)（主体）
> 关联 PR：[#195](https://github.com/sakura-del/Multi-agent-collaborative-automation-task-assistant/pull/195)（验收中发现的「免密账号无法注销」热修）
> 采集时间：2026-12-11 13:21（Asia/Shanghai）
> 生产 HEAD：`eab3147c04`（主体 `28db94aa` 合并后 + 热修）
> 采集环境：Chromium 160.0.8195.19（Playwright 1.64，headless），生产域名 `https://veripaper.me` / `https://api.veripaper.me/api/v1`

## 1. 本轮交付范围

1. **SEO 基础资产**
   - `frontend/public/robots.txt`：允许 `/`、`/demo`、`/privacy`、`/terms`；屏蔽登录、任务、知识库、引用、设置、admin、工作区等私有路由；带 `Sitemap:` 声明。
   - `frontend/public/sitemap.xml`：4 个公开 URL（`/`、`/demo`、`/privacy`、`/terms`）。
   - 分路由 Meta：`router/index.ts` 维护 `meta.title/description/robots/canonical`，`afterEach` 统一写入 `document.title`、`meta[name=description]`、`meta[name=robots]`、`link[rel=canonical]`、`og:title/og:description`。
   - 首页 JSON-LD `SoftwareApplication`（含 `name`、`applicationCategory`、`offers`、`url` 等字段）。
2. **合规与支持入口**
   - 全站支持邮箱 `support@veripaper.me`：落地页页脚「联系支持」、隐私政策/服务条款「联系我们」、账号设置页删除卡片。
   - 隐私政策更新至 v1.1：明确「支持自助彻底注销账号」，删除原「通过反馈/Issue 申请删除」的旧路径。
3. **用户自助注销**
   - 后端 `DELETE /api/v1/account`：用户名二次确认 + 密码可选加强（邮箱验证码注册的免密账号无需密码）；先校验 → 删除 `user` 行（PostgreSQL 外键级联）→ 清理向量索引与本地/对象存储文件 → 返回删除统计。
   - 前端 `/settings/account`「账号设置」页：账号信息卡 + 危险操作区（用户名输入 + 密码可选输入 + 二次确认）。
   - 注销成功后清空本地 token、跳转落地页，原 access token 立即失效（401）。

## 2. 验收结果（17/17 PASS）

| # | 检查项 | 结果 | 证据 |
| --- | --- | --- | --- |
| 1 | `robots.txt` 200 且含 `Disallow: /tasks` | PASS | `api/robots.txt` |
| 2 | `sitemap.xml` 200 且含 `/privacy` | PASS | `api/sitemap.xml` |
| 3 | 首页含 `SoftwareApplication` JSON-LD 与 robots meta | PASS | `api/homepage.html` |
| 4 | 隐私政策 title 含「隐私政策」 | PASS（`隐私政策 · VeriPaper`） | `screenshots/seo-privacy-meta.png` |
| 5 | 隐私政策 `robots=index,follow` | PASS | 同上 |
| 6 | 隐私政策 canonical 正确 | PASS（`https://veripaper.me/privacy`） | 同上 |
| 7 | 落地页页脚展示「联系支持」 | PASS | `screenshots/seo-landing-footer.png` |
| 8 | 临时邮箱 OTP 登录成功 | PASS | `email/verification-email.sanitized.json` |
| 9 | API 创建任务 | PASS（HTTP 201） | `api/pre-delete-api-lists.json` |
| 10 | API 导入引用库文献 | PASS（HTTP 200） | 同上 |
| 11 | API Key 创建（免费档 403 套餐门禁符合预期） | PASS（HTTP 403） | 同上 |
| 12 | API 上传知识库文档 | PASS（HTTP 201） | 同上 |
| 13 | 账号设置页展示用户名 | PASS | `screenshots/account-settings-profile.png` |
| 14 | 账号设置页展示支持邮箱 | PASS（`support@veripaper.me`） | `screenshots/account-settings-profile.png` |
| 15 | `DELETE /account` 返回 200 | PASS | `api/delete-response.json` |
| 16 | 注销后跳转落地页且本地登录态清空 | PASS | `screenshots/account-deleted-landing.png` |
| 17 | 注销后原 access token 失效（401） | PASS | `api/post-delete.json` |

**注销响应（生产实测）**

```json
{
  "message": "账号已注销，全部数据已删除",
  "deleted_documents": 1,
  "deleted_files": 0,
  "deleted_bytes": 0,
  "removed_vectors": 0
}
```

> `deleted_files=0`/`removed_vectors=0` 的原因：验收账号在上传知识库文档后立即注销，文档仍处于 `indexing`（索引尚未落盘分块/向量），上传原文按产品流程在处理后不保留；因此磁盘无该用户目录（`audit/storage-absence.txt` 四项均 ABSENT）。数据库级联删除证据见下节。

## 3. 注销后数据审计（PostgreSQL 生产库直查）

- 被注销账号 `user_id = bc8ce7de-d2b1-46d2-91a9-57bd0cf22905`。
- **含 `user_id` 列的 27 张业务表全部 0 行**；被级联子表 `doc_chunk`、`vector_index`、`subtask`、`task_dag`、`execution_log` 亦全部 0 行；`user` 行 0。
- 生产基线（注销前后一致，证明无残留）：`users=7`、`tasks=171`、`knowledge_docs=30`、`library_refs=6`、`api_keys=12`、`subscriptions=4`。
- 详见 `audit/post-delete-db-audit.txt`、`audit/prod-totals-after.txt`、`audit/storage-absence.txt`。

## 4. 验收流程录屏

- `video/issue170-account-deletion-flow.mp4`（27.6s，H.264，1280 宽）：
  临时邮箱注册登录 → 账号设置页 → 危险操作区 → 输入用户名二次确认 → 确认注销 → 跳转落地页（登录态清空）。

## 5. 部署与回归

- 主体 PR #193 合并 `28db94aa`，main CI（48709224777）与 Deploy（48713453521）全绿；Pages 生产部署 `2d774b03` 对应 `28db94aa`。
- 验收中发现「免密注册账号无法注销」缺陷（`auth_unified.py` 为 OTP 注册写入不可知随机密码，注销端点却强制要求密码），当日热修：
  - 分支 `fix/issue-170-delete-password-optional`；`DELETE /account` 改为「用户名必填 + 密码可选加强」；新增回归测试 `tests/test_account_deletion.py::TestAccountDeletionApi::test_delete_account_requires_correct_optional_password`。
  - 测试机（10.0.10.2）`./run-tests.sh tests/test_account_deletion.py`：**6 passed**；CI 全绿后 PR #195 合并 `eab3147c`，Deploy（48719581277）成功，生产 HEAD 更新。
- 首轮验收失败的测试账号已通过产品注销服务清理，直查 `vp170-%` 相关表全部 0 行。

## 6. 说明与遗留

- `robots.txt` 生产响应前 3836 字节为 **Cloudflare Managed Content Signals** 前缀（Zone 级特性自动注入），其后为仓库内 origin `robots.txt` 规则；两者并存不冲突。
- `/sitemap.xml` 为仓库内静态文件，4 个公开 URL 均为 200。
- 仓库说明：`docs/` 在本轮公开仓库脱敏中保持不入库；证据仅保存于 `evidence` 分支。
