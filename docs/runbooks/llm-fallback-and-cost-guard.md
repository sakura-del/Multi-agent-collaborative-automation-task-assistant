# LLM 跨厂商降级链与成本护栏（运维手册）

> 对应 Issue #165。目标：平台模型网关（OpenCode Go）整体不可用时，系统自动切换到
> **另一家厂商**的模型继续服务；平台额度耗尽或上游限流时，API 返回明确业务错误码，
> 前端引导用户切换 BYOK，而不是 500 崩溃。

## 1. 拓扑与选型

| 角色 | Provider | 模型 | 说明 |
| --- | --- | --- | --- |
| 主模型 | `deepseek`（OpenCode Go 网关） | `deepseek-v4.1-flash` | 需 `x-opencode-session` 请求头 |
| 降级 ① | `siliconflow` | `Qwen/Qwen2.5-72B-Instruct` | 异构厂商，实测可用 |
| 降级 ② | `siliconflow` | `deepseek-ai/DeepSeek-V3` | 同厂商不同模型，作为第二档 |

**选型依据（2026-12-10 容器内实测首响应耗时）**：Qwen2.5-72B ≈ 2.0s、
DeepSeek-V3 ≈ 3.1s，均适合作为平台模型的备用通道；7B 级模型在中长文任务上
质量不足，思考型模型（Qwen3-8B）延迟过高，均未采用。

## 2. 配置

```dotenv
# 主模型（平台网关）
LLM__DEFAULT_PROVIDER=deepseek
LLM__DEFAULT_MODEL=deepseek-v4.1-flash
LLM__DEEPSEEK_API_KEY=<平台网关 key>
LLM__DEEPSEEK_BASE_URL=https://opencode.ai/inference/go/openai/v1
LLM__PROVIDER_EXTRA_HEADERS={"deepseek":{"x-opencode-session":"<session>"}}

# 跨厂商降级（Issue #165）
LLM__SILICONFLOW_API_KEY=<siliconflow key>
LLM__SILICONFLOW_BASE_URL=https://api.siliconflow.cn/v1
LLM__FALLBACK_CHAIN=[{"provider":"siliconflow","model":"Qwen/Qwen2.5-72B-Instruct"},{"provider":"siliconflow","model":"deepseek-ai/DeepSeek-V3"}]
```

规则（改配置前必读）：

1. **降级项不能与主模型相同**：`(provider, model)` 与主模型一致的项会被
   `LLMManager._apply_config` 过滤掉（否则「降级」仍打同一个网关，等于没有兜底）。
2. **只有可重试错误才降级**：404（模型下架）/429（限流）/5xx/超时 → 换下一个候选；
   401/403/400/422 属于「请求或凭据本身不合法」，换厂商也不会成功，直接失败。
3. **provider 必须有适配器**：`_ADAPTER_REGISTRY` 已支持 `openai/glm/qwen/deepseek/
   siliconflow/moonshot/custom`；新增厂商需先注册适配器并为其补 `*_api_key`/`*_base_url`。
4. **流式接口不中途降级**：`stream_chat()` 一旦开始输出就不再切换厂商（已输出的内容
   无法回滚）；降级只覆盖非流式的规划/执行调用。会话式流式回答遇到网关故障会以
   `LLM_ERROR` 结束，前端提示重试或切换 BYOK。
5. 生产 `.env` 改动后需重启 backend 容器生效；**先备份 `.env`**。

## 3. 行为契约（错误码）

| 场景 | HTTP | `error_code` | 前端表现 |
| --- | --- | --- | --- |
| 平台 token 日预算耗尽（Redis） | 429 | `TOKEN_BUDGET_EXCEEDED` | 提示「明日再试」+ 引导切换 BYOK |
| 套餐篇数月配额耗尽 | 429 | `PLAN_QUOTA_EXCEEDED` | 提示升级套餐或切换 BYOK |
| 全部 LLM 候选失败 | 502 | `LLM_ERROR` | 提示稍后重试或切换 BYOK（`details` 含 candidates/last_error） |
| 普通参数校验失败 | 422 | `VALIDATION_ERROR` | 原样展示，不引导 BYOK |

前端建任务（`TaskListView.vue` 的 `handleCreate`）与全局入口
（`GlobalPromptEntry.vue`）统一走 `frontend/src/lib/task-create-error.ts` 做映射：
上述三种错误码会附带「我的模型（BYOK）」入口，其余错误原样透传。

## 4. 部署后验证

```bash
# 1) 容器内确认降级链已生效（不打印 key）
docker compose exec -T backend python3 - <<'PY'
from app.core.config import get_settings
from app.llm.factory import LLMManager
m = LLMManager(get_settings().llm)
print([f"{p}/{x}" for p, x in m._fallback_chain])
PY

# 2) 降级演练：主模型强制不可达 → 应落到 SiliconFlow 候选
docker compose exec -T backend python3 - < backend/scripts/drill_llm_fallback.py
```

演练通过判据：退出码 0、`ok=true`、`response_model` 属于 `fallback_chain`，
且 backend 日志出现 `llm_fallback_triggered` / `llm_fallback_succeeded`。

**2026-12-10 生产实测**：`ok=true`、`response_model=Qwen/Qwen2.5-72B-Instruct`、
`elapsed_seconds=1.02`；主模型 `Connection error` → `llm_fallback_triggered` → `llm_fallback_succeeded`。
注意演练脚本以仓库版本为准——早期版本存在「消息用 dict」「`_max_retries=0`」两处缺陷，
已在 PR #178 修复。

## 5. 成本护栏现状（**已知限制，别误以为已全量生效**）

- **已生效**：Redis 日 token 成本护栏（`LLM__...` 平台额度，默认 1,000,000 tokens/日、
  按 UTC 自然日窗口），超限返回 429 `TOKEN_BUDGET_EXCEEDED`；套餐篇数配额（数据库）
  超限返回 429 `PLAN_QUOTA_EXCEEDED`。
- **未实现**：`LLMCostBudget.monthly` 与 `alert_threshold` 目前只在配置里存在，
  **没有代码路径强制执行**。月度预算与阈值告警属于后续任务，不要对外承诺。

## 6. 告警

`uptime.yml` 工作流支持手动 `workflow_dispatch` 指定 `api_url` 做链路演练：
探测失败会开 Issue，恢复后自动关闭。演练步骤与记录见内部容量手册。

## 7. 回滚

- 降级链配置有误导致响应变慢/失败：把 `LLM__FALLBACK_CHAIN` 改回上一版并重启 backend。
- 完全回退跨厂商兜底：删除 `LLM__FALLBACK_CHAIN` 与 `LLM__SILICONFLOW_*` 后重启，
  行为恢复到「主模型失败即 502」（**不建议长期如此**）。
- 生产配置改动前先备份 `.env`，回滚时按备份恢复并重启。
