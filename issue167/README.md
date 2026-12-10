# Issue #167 Phase A · 兑换码自助核销 生产验收证据

- **场景**：免费用户在「我的套餐」页输入管理员发放的兑换码，自助升级到学生版；覆盖成功、落库、重复核销拒绝、无效码拒绝四个状态。
- **环境**：生产 `https://veripaper.me` / `https://api.veripaper.me/api/v1`，页面页脚版本 `v0.6.0 · e78cafa`。
- **被测提交**：`e78cafab169b9530c22bbb87fa539ac1b5d22178`（main，含 PR #181 `created_at` 默认值修复）。
- **数据库迁移版本**：`b3e7f1a9c4d2`（`redemption_code.created_at` 已带 `now()` 默认值）。
- **验收时间**：2026-12-10 20:23（Asia/Shanghai）。
- **账号**：临时验收账号 `issue167accept@example.com`（验收后已删除）；管理员 `Lingrove`。
- **执行方式**：测试机 `10.0.10.2` 上 Playwright（chromium headless，1440×900，recordVideo）驱动真实生产页面；纯 API 断言用于生成兑换码与复核套餐。原始断言结果见 `verify-report.json`。

## 预期 vs 实际

| # | 步骤 | 预期 | 实际 |
| --- | --- | --- | --- |
| 1 | 免费用户打开「我的套餐」 | 兑换码卡片可见；当前套餐=免费版 | ✅ 卡片可见，当前套餐「免费版」，0/3 篇 |
| 2 | 管理员生成学生版 30 天码（明文只在生成响应出现一次），用户在页面输入并核销 | 页面提示兑换成功，套餐即时变为学生版 | ✅ 「兑换成功：学生版，有效期至 2027/1/9」，当前套餐变为学生版 ¥19，10 篇/月，到期 2027/1/9 |
| 3 | 刷新页面 | 仍是学生版（数据已落库，不是前端内存假象） | ✅ 刷新后仍显示学生版与到期日 |
| 4 | 同一张码再次核销 | 明确拒绝，不重复加时长 | ✅ 显示「兑换码已被使用」 |
| 5 | 输入无效码 `VP-AAAA-BBBB-CCCC` | 明确拒绝 | ✅ 显示「兑换码无效，请核对后重试」 |
| 6 | API 复核 `GET /billing/usage` | `plan_id=student`、`monthly_reviews=10`、`reviews_remaining=10`、到期日存在 | ✅ 全部符合，`period_end=2027-01-09T12:23:37Z` |
| 7 | 浏览器 console / pageerror | 无意外错误 | ✅ 无（重复核销 409、无效码 400 的网络日志属预期负例） |

## 附件

| 文件 | 内容 |
| --- | --- |
| `01-plan-before-redeem.png` | 兑换前：当前免费版 + 兑换码卡片 |
| `02-plan-after-redeem.png` | 兑换成功：学生版已生效、成功提示 |
| `03-plan-after-reload.png` | 刷新后仍为学生版（落库证据） |
| `04-duplicate-redeem-rejected.png` | 同一码重复核销被拒 |
| `05-invalid-code-rejected.png` | 无效码被拒 |
| `issue167-redeem-flow.mp4` | 完整操作录屏（11.4s，H.264，1440×900） |
| `verify-report.json` | Playwright 断言原始结果 |

## 验收过程中发现并修复的生产缺陷

首轮验收时「管理员生成兑换码」返回 500 `REDEMPTION_CODE_GENERATION_FAILED`。容器内复现真实异常：

```
asyncpg.exceptions.NotNullViolationError: null value in column "created_at" of relation "redemption_code" violates not-null constraint
```

根因：迁移 `f7c2d4e6a8b1` 建表时 `created_at` 缺少 `server_default`，而 ORM INSERT 不写该列；SQLite 单测按 ORM 建表（带默认值）因此未暴露。

修复 PR：<https://github.com/sakura-del/Multi-agent-collaborative-automation-task-assistant/pull/181>（`f7c2d4e6a8b1` 直接修正 + `b3e7f1a9c4d2` 幂等补救迁移 + 迁移一致性回归测试）。上表结果为本修复部署后重跑所得。
