# Issue #79 验收证据

- 日期：2026-12-02
- 环境：测试机 10.0.10.2 隔离栈（`scripts/e2e-isolated.sh`，nginx `:49084`），Playwright chromium + mobile-chrome 双 project，Node 20，LLM deterministic
- 修复基线：125 passed / 10 failed / 7 skipped（2026-12-01 全量）
- 修复后全量：159 passed / 7 skipped / 0 failed（7.3m，双 project，无 429）
- UX Matrix：3045/3045 项对比度检查通过（minRatio 4.55）
- 定向 HTML 报告复跑：13 passed / 1 skipped
- 本机 `npx vue-tsc -b`：PASS

## 文件

- `01-report-overview.png`：Playwright HTML 报告总览（定向 5 个 spec 双 project）
- `02-report-list.png`：用例列表
- `03-report-issue79.png`：Issue #79 用例详情
- `issue79.mp4`：报告浏览录屏
- `full-run-summary.txt`：最终全量 E2E 日志尾部（含 `159 passed` / `7 skipped` 与 UX matrix 摘要）

## 覆盖的修复与新增用例

1. `backend/scripts/seed_e2e_data.py`：免费版「额度用尽」账号动态读取 `free.monthly_reviews`（替代硬编码 `reviews_used=1`）。
2. `frontend/e2e/template.spec.ts` / `phase1-pages.spec.ts`：适配内置只读母版（`builtin:` 前缀、无删除按钮），校验/下载/删除操作改用临时自定义模板。
3. `frontend/e2e/ux-matrix.spec.ts`：公开页补 `/demo`、`/privacy`、`/terms`；对比度失败改为收集后统一断言（不再首个失败即中断）。
4. 新增 `extraction-table.spec.ts`：原文抽屉 + 页码定位、CSV 导出 UTF-8 BOM、新增自定义列。
5. 新增 `workflow-presets.spec.ts`：5 类预设切换与开题报告创建链路。
6. 新增 `auth-permissions.spec.ts`：API Key 作用域（`tasks:read`）与 `/admin` 路由权限、免费版配额拦截（429）。
7. 新增 `knowledge-dedupe.spec.ts`：同名文档连续上传只保留一条（复用同一 id）。
8. `model-settings.spec.ts`：追加万方 BYOK（保存后只回显脱敏掩码、删除恢复未配置）。
