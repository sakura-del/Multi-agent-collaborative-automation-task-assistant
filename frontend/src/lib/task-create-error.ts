// 任务创建失败的「用户可行动」文案（Issue #165）。
//
// 背景：平台模型额度耗尽（TOKEN_BUDGET_EXCEEDED / PLAN_QUOTA_EXCEEDED）或平台模型
// 整体不可用（LLM_ERROR，HTTP 502）时，后端返回的是业务错误码而不是 500。前端如果
// 只透传 message，用户看到「已用尽 / 所有 LLM 模型均调用失败」却不知道下一步能做什么。
//
// 这里统一把错误码翻译成带下一步动作的文案，并标记是否引导到「我的模型」切换 BYOK：
// - 平台 token 日预算耗尽：明天再试或改用自带模型（买套餐也没用）；
// - 篇数月配额耗尽：升级套餐或改用自带模型；
// - 平台模型不可用：稍后重试或改用自带模型。

import type { ApiError } from "@/api/client";
import { t } from "@/i18n";

export interface TaskCreateErrorHint {
  /** 给用户看的完整文案（已包含下一步动作，可直接放进错误横幅） */
  message: string;
  /** 是否引导用户去「我的模型」设置页切换 BYOK */
  suggestByok: boolean;
}

function isApiError(err: unknown): err is ApiError {
  return typeof err === "object" && err !== null && "message" in err;
}

/**
 * 把任务创建失败的错误归一化成「错误原因 + 下一步动作」。
 *
 * 与后端错误码契约保持一致：
 * - `TOKEN_BUDGET_EXCEEDED`：Redis 日 token 成本护栏（429）；
 * - `PLAN_QUOTA_EXCEEDED`：套餐篇数月配额（429）；
 * - `LLM_ERROR`：LLM 全部候选失败（502，不是 500）。
 */
export function describeTaskCreateError(err: unknown): TaskCreateErrorHint {
  const raw = isApiError(err) ? (err.message || "").trim() : "";
  const code = isApiError(err) ? err.code : undefined;
  const byok = t("tasks.errors.byokGuide");

  switch (code) {
    case "TOKEN_BUDGET_EXCEEDED":
      return {
        message: t("tasks.errors.tokenBudgetHint", {
          raw: raw || t("tasks.errors.tokenBudgetDefault"),
          byok,
        }),
        suggestByok: true,
      };
    case "PLAN_QUOTA_EXCEEDED":
      return {
        message: t("tasks.errors.planQuotaHint", {
          raw: raw || t("tasks.errors.planQuotaDefault"),
          byok,
        }),
        suggestByok: true,
      };
    case "LLM_ERROR":
      return {
        message: t("tasks.errors.llmErrorHint", {
          raw: raw || t("tasks.errors.llmErrorDefault"),
          byok,
        }),
        suggestByok: true,
      };
    default:
      return {
        message: raw || t("tasks.errors.genericFallback"),
        suggestByok: false,
      };
  }
}
