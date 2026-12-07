# Issue #74 验收证据：可审计溯源包（Provenance Bundle）导出

- **代码**：`feat/issue-74-provenance-bundle` @ `0b9cb47`（PR #105）
- **采集时间**：2026-12-07 04:06 UTC
- **采集环境**：测试机 10.0.10.2 的隔离 E2E 栈 `vp-e2e`（独立 compose project；`RATE_LIMIT__ENABLED=false`、`CAPTCHA__ENABLED=false`、LLM deterministic；由 `scripts/e2e-isolated.sh` 起栈并注入种子数据）
- **演示任务**：`[E2E-Seed] 多智能体文献综述长篇测试任务`（completed，15 个 DAG 节点、20 条参考文献、PRISMA 检索日志与 80 条筛选记录）——全部为隔离栈内的脱敏种子数据，非生产库
- **视口**：chromium 1440×900；全程录屏

## 文件

| 文件 | 说明 |
| --- | --- |
| `01-result-page.png` | 任务结果页（导出与交付入口所在页面） |
| `02-export-buttons.png` | 「导出与交付」新增「溯源附录 (MD) / (JSON)」按钮 |
| `03-md-toast.png` | 点击 Markdown 溯源附录后的成功 Toast |
| `04-json-preview.png` | 实际下载的 `provenance.json` 内容（前 1.8KB） |
| `acceptance.mp4` | 全流程操作录屏（打开任务 → 结果页 → 导出 MD → 导出 JSON） |
| `provenance.md` / `provenance.json` | 该演示任务实际导出的两个溯源包文件 |

## 复现命令

```bash
cd ~/vp-test
EVIDENCE_DIR=/tmp/issue74-evidence \
  bash scripts/e2e-isolated.sh --config=playwright.evidence.config.ts e2e/provenance-evidence.spec.ts
```

（`frontend/e2e/provenance-evidence.spec.ts` 与 `frontend/playwright.evidence.config.ts` 为证据采集专用临时文件，未并入正式 E2E 套件。）

## 脱敏说明

- 账号为隔离栈种子账号 `demo`（`demo@example.com`），任务与引用均为脚本生成的演示数据；
- 导出内容不包含 API Key、访问令牌、真实邮箱或生产库标识；`model_snapshot` 为空、`workflow_preset` 为 `null`，走的是旧任务降级路径（`partial: true`），与后端单测覆盖的降级断言一致。
