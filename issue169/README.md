# Issue #169 验收证据：注册登录邮件送达 + 冷启动全链路 + 搜索框 `/` 快捷键

- **验收环境**：生产 https://veripaper.me（API https://api.veripaper.me），代码提交 `df91116968`（`feat(issue-169)` 合并后），2026-12-11 10:15–10:49（Asia/Shanghai）。
- **执行方式**：Playwright（Chrome，1440×1000，生产真实后端 + 真实邮件通道 + 真实 LLM），脚本与逐项断言 JSON 一并归档。
- **测试账号**：临时邮箱自助注册用户（`vp169d2b29f7d18@euploading.com`）+ 管理员 `Lingrove`（仅进入 `/admin` 验证快捷键页）。验收结束后测试账号、任务、分析事件已全部清理，见 §四。

## 一、邮件送达与认证（验收项 1）

| 检查项 | 结果 | 证据 |
| --- | --- | --- |
| 生产注册/登录验证码真实送达收件箱 | ✅ 发出后 **4.29s** 收到 | `coldstart/coldstart-result.json` → `timings.mail_delivery_seconds` |
| 真实收件箱 | ✅ mail.tm 收件箱显示 `VeriPaper <noreply@mail.veripaper.me>`「VeriPaper 登录验证码」 | `email/inbox-mailtm-list.png`、`email/inbox-mailtm-open.png` |
| 邮件原文 | ✅ 含 6 位验证码 + 一键登录链接 + 未收到提示 | `email/veripaper-otp.eml` |
| 邮件头 | ✅ `Date`、`Message-ID`、`Return-Path`（bounce 子域）、`DKIM d=mail.veripaper.me s=resend`、SPF 通过 | `email/mailtester-headers.txt` |
| 第三方送达评分（DMARC p=none 阶段） | ✅ **10/10**，SpamAssassin 通过、发件 IP 无黑名单 | `email/mailtester-report.png`、`email/mailtester-result.json` |
| 第三方送达评分（DMARC 升级 p=quarantine 后复测） | ✅ 仍 **10/10**；报告页 DNS 段显示 `p=quarantine`，但接收端 `Authentication-Results` 仍为缓存值 `dmarc=none (p=none)`，如实记录 | `email/mailtester2-report.png`、`email/mailtester2-result.json` |
| 发信域 DNS 配置 | ✅ SPF（`v=spf1 include:amazonses.com ~all`）、DKIM（Resend 1024-bit）、DMARC（`v=DMARC1; p=quarantine; adkim=r; aspf=r; fo=1`）、MX（Amazon SES 反馈地址） | `email/dns-evidence.json` |

> 说明：Issue 中「QQ/163/教育邮箱/Gmail 四类收件箱实测」一项，按用户在 Issue #169 的指示（m12519「这个邮箱是没问题的……这个可以不测」）未执行，改为 SPF/DKIM/DMARC + mail-tester 双次评分 + 真实临时收件箱送达作为替代证据。

## 二、冷启动全链路（验收项 2）

临时邮箱注册 → 收验证码 → 登录 → 新建任务 → 确认规划 → 执行 → 结果页导出 DOCX，共 **13/13 项断言通过**（`coldstart/coldstart-result.json`，`failed: 0`）：

| 阶段 | 实测 |
| --- | --- |
| 验证码邮件送达 | 4.29s |
| 注册 → 可进入工作台 | 10.44s |
| 新建「文献综述」任务 → 规划 `waiting_approval` | 29s |
| 确认规划 → 首次终态 | 10:38:55 `waiting_human`（子节点 n2 extract 返回空 content + `no_evidence_marker`） |
| 重试节点 1 次 → `completed` | 10:48:47 |
| 结果页下载 DOCX | ✅ `literature_review_0a109cac-….docx`，46,597 B（归档于 `coldstart/coldstart-thesis.docx`） |
| 浏览器 console/pageerror | 0 |

> 诚实记录：首次终态为 `waiting_human`，是 LLM 抽取节点偶发空输出（非链路缺陷），点击「重试节点」后完成；register→docx 总耗时 825.64s（含重试等待）。截图与录屏完整覆盖该过程：`cold-01-otp-waiting.png` … `cold-06-result-docx.png`、`coldstart-flow.mp4`。

## 三、搜索框 `/` 快捷键（验收项 3）

生产环境逐页验证「按 `/` 后焦点进入搜索框且输入框为空」，共 5 个页面 **8/8 断言通过、0 失败、0 页面错误**，连续两轮一致（`slash/slash-verify-result.json`）：

| 页面 | 焦点元素（`data-test`） | 截图 |
| --- | --- | --- |
| `/tasks` 任务列表 | `task-search` | `slash/slash-tasks.png` |
| `/references/library` 引用库 | `library-search` | `slash/slash-references-library.png` |
| `/knowledge` 知识库 | `kb-search` | `slash/slash-knowledge.png` |
| `/settings/models` 我的模型 | `model-search` | `slash/slash-settings-models.png` |
| `/admin` 管理控制台 | `admin-task-search` | `slash/slash-admin-console.png`、`slash/admin-console-tasks.png` |

实现修复：`useSearchShortcut` 选 `preventDefault()` 同步执行、焦点改为 `requestAnimationFrame` 延后（避免浏览器把本次按键当成输入框内容），并补充了「/ 不应泄漏到页面内容」的回归测试；录屏 `slash/slash-flow.mp4`。

## 四、清理与收尾

- 删除测试用户 3 个（级联任务/工作区）、`analytics_event` 9 条；复核 `users_total=7`、无 `vp169%` 用户/任务残留（`tasks_total=171`）。
- 验收用临时 BYOK 凭据已删除，`GET /settings/llm-credentials` 列表为空。
- 临时邮件箱仅用于收信，不含任何生产账号口令；仓库与本证据目录不含凭据明文。
