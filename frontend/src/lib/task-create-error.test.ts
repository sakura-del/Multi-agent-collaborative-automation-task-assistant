import { describe, expect, it } from "vitest";

import type { ApiError } from "@/api/client";

import { describeTaskCreateError } from "./task-create-error";

function apiError(code: string, message: string): ApiError {
  const err = new Error(message) as ApiError;
  err.code = code;
  return err;
}

describe("describeTaskCreateError", () => {
  it("token 日预算耗尽：保留后端原因并引导 BYOK", () => {
    const hint = describeTaskCreateError(
      apiError("TOKEN_BUDGET_EXCEEDED", "今日 token 预算已用尽，请明天再试"),
    );
    expect(hint.suggestByok).toBe(true);
    expect(hint.message).toContain("今日 token 预算已用尽");
    expect(hint.message).toContain("BYOK");
  });

  it("篇数月配额耗尽：提示升级套餐或 BYOK", () => {
    const hint = describeTaskCreateError(
      apiError("PLAN_QUOTA_EXCEEDED", "本月免费额度已用完"),
    );
    expect(hint.suggestByok).toBe(true);
    expect(hint.message).toContain("升级套餐");
    expect(hint.message).toContain("BYOK");
  });

  it("平台模型不可用（LLM_ERROR）：提示稍后重试或 BYOK，不暴露 500 语义", () => {
    const hint = describeTaskCreateError(
      apiError("LLM_ERROR", "所有 LLM 模型均调用失败"),
    );
    expect(hint.suggestByok).toBe(true);
    expect(hint.message).toContain("稍后重试");
    expect(hint.message).toContain("BYOK");
  });

  it("普通错误：原样透传，不强行引导 BYOK", () => {
    const hint = describeTaskCreateError(new Error("研究主题不能为空"));
    expect(hint.suggestByok).toBe(false);
    expect(hint.message).toBe("研究主题不能为空");
  });

  it("无 message 的未知错误：给出兜底文案", () => {
    const hint = describeTaskCreateError(undefined);
    expect(hint.suggestByok).toBe(false);
    expect(hint.message).toBe("任务创建失败，请稍后重试");
  });
});
