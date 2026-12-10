import api from "./client";
import type {
  BillingPlan,
  BillingUsage,
  ModelCost,
  RedeemCodeResult,
  SubscriptionInfo,
} from "./types";

/**
 * 计费套餐 API（Phase 2 最后一项）。
 *
 * ⚠️ 后端区分两类 429：
 * - `PLAN_QUOTA_EXCEEDED` → 本月篇数用尽（**升级套餐**或等下月）
 * - `TOKEN_BUDGET_EXCEEDED` → 今日 token 预算用尽（**明天再试**，买套餐也没用）
 *
 * 前端必须按 `error_code` 分别提示，不能都显示「额度不足」。
 */

/** 我的套餐与本月用量。 */
export async function getBillingUsage(): Promise<BillingUsage> {
  const response = await api.get<BillingUsage>("/billing/usage");
  return response.data;
}

/** 套餐列表（**公开**，登录前也可调用）。 */
export async function listBillingPlans(): Promise<BillingPlan[]> {
  const response = await api.get<BillingPlan[]>("/billing/plans");
  return response.data;
}

/** 按模型单价估算本月成本（USD，估算值）。 */
export async function getBillingUsageCost(period?: string): Promise<ModelCost> {
  const response = await api.get<ModelCost>("/billing/usage/cost", {
    params: period ? { period } : undefined,
  });
  return response.data;
}

/**
 * 导出某月用量账单（CSV，含汇总与逐任务明细）。
 *
 * 用 blob 而不是 `<a href>`：端点需要 `Authorization` 头，直接跳转带不上。
 * 后端返回 UTF-8 BOM，中文 Excel 双击不乱码。
 */
export async function exportBillingUsageCsv(period: string): Promise<Blob> {
  const response = await api.get("/billing/usage/export", {
    params: { period },
    responseType: "blob",
  });
  return response.data as Blob;
}

/** 手工开通/变更套餐（**仅管理员**）。 */
export async function subscribePlan(payload: {
  user_id: string;
  plan_id: string;
  note?: string;
  days?: number;
  seats?: number;
}): Promise<SubscriptionInfo> {
  const response = await api.post<SubscriptionInfo>("/billing/subscribe", payload);
  return response.data;
}

/**
 * 自助核销套餐兑换码（Issue #167 Phase A）。
 *
 * 兑换码为一次性凭据，明文只在生成时展示；失败按 `error_code` 区分：
 * `REDEMPTION_CODE_INVALID` / `REDEMPTION_CODE_EXPIRED` /
 * `REDEMPTION_CODE_USED` / `REDEMPTION_CODE_REVOKED`。
 */
export async function redeemBillingCode(code: string): Promise<RedeemCodeResult> {
  const response = await api.post<RedeemCodeResult>("/billing/redeem", { code });
  return response.data;
}
