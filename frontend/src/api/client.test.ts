import axios, { AxiosError, AxiosHeaders, type AxiosResponse } from "axios";
import { afterEach, describe, expect, it } from "vitest";

import api, { normalizeError } from "./client";

function makeAxiosError(
  status: number,
  data: unknown,
  code?: string,
  message = `Request failed with status code ${status}`,
): AxiosError {
  const headers = new AxiosHeaders();
  const response: AxiosResponse = {
    data,
    status,
    statusText: "Error",
    headers,
    config: { headers },
  };
  return new AxiosError(message, code, { headers }, undefined, response);
}

describe("api/client normalizeError 错误归一化", () => {
  it("优先提取后端统一 data.message 并保留 error_code 与 details", () => {
    const err = makeAxiosError(403, {
      error_code: "EMAIL_NOT_VERIFIED",
      message: "请先完成邮箱验证",
      details: { email: "u@example.com" },
      detail: "ignored detail",
    });

    const normalized = normalizeError(err);
    expect(normalized.message).toBe("请先完成邮箱验证");
    expect(normalized.code).toBe("EMAIL_NOT_VERIFIED");
    expect(normalized.details).toEqual({ email: "u@example.com" });
    expect(normalized.status).toBe(403);
  });

  it("保留 HTTP status，供 404/410 等语义分支使用（分享链接已撤销）", () => {
    const err = makeAxiosError(404, {
      error_code: "NOT_FOUND",
      message: "分享链接不存在或已失效",
      details: {},
    });

    const normalized = normalizeError(err);
    expect(normalized.status).toBe(404);
    expect(normalized.code).toBe("NOT_FOUND");
  });

  it("data.message 缺失或为空字符串时回退提取字符串 data.detail", () => {
    const err1 = makeAxiosError(404, { detail: "任务不存在" });
    expect(normalizeError(err1).message).toBe("任务不存在");

    const err2 = makeAxiosError(400, { message: "   ", detail: "参数有误" });
    expect(normalizeError(err2).message).toBe("参数有误");
  });

  it("解析 FastAPI 422 data.detail 数组提取首条可读中文提示", () => {
    const err = makeAxiosError(422, {
      detail: [
        {
          loc: ["body", "topic"],
          msg: "Field required",
          type: "missing",
        },
      ],
    });

    const normalized = normalizeError(err);
    expect(normalized.message).not.toContain("Request failed with status code 422");
    expect(normalized.message).toContain("topic");
    expect(normalized.message).toContain("必填");
  });

  it("解析带 Value error 前缀或嵌套对象格式的 data.detail", () => {
    const errValidation = makeAxiosError(422, {
      detail: [
        {
          loc: ["body", "date_to"],
          msg: "Value error, 结束年份不能早于开始年份",
          type: "value_error",
        },
      ],
    });
    const msg = normalizeError(errValidation).message;
    expect(msg).not.toContain("Value error,");
    expect(msg).toContain("date_to");
    expect(msg).toContain("结束年份不能早于开始年份");

    const errObj = makeAxiosError(400, { detail: { message: "模型凭据已失效" } });
    expect(normalizeError(errObj).message).toBe("模型凭据已失效");
  });

  it("请求超时 ECONNABORTED 返回可读中文提示，非 AxiosError 保底返回", () => {
    const timeoutErr = new AxiosError("timeout of 15000ms exceeded", "ECONNABORTED");
    expect(normalizeError(timeoutErr).message).toBe("请求超时，请稍后重试");

    const plainErr = new Error("普通错误");
    expect(normalizeError(plainErr)).toBe(plainErr);
    expect(normalizeError("字符串异常").message).toBe("字符串异常");
  });

  it("ERR_NETWORK 无响应时返回可读中文排查提示，不透出裸英文 Network Error", () => {
    const netErr = new AxiosError("Network Error", "ERR_NETWORK");
    const msg = normalizeError(netErr).message;
    expect(msg).not.toBe("Network Error");
    expect(msg).toContain("网络连接中断");
  });

  it("502 HTML、空 422 数组、状态码兜底绝不透出 Request failed with status code", () => {
    const html502 = makeAxiosError(
      502,
      "<!DOCTYPE html><html><head><title>502 Bad Gateway</title></head><body>502</body></html>",
    );
    const msg502 = normalizeError(html502).message;
    expect(msg502).not.toMatch(/Request failed with status code/i);
    expect(msg502).toContain("服务暂时不可用");

    const empty422 = makeAxiosError(422, { detail: [] });
    const msg422 = normalizeError(empty422).message;
    expect(msg422).not.toMatch(/Request failed with status code/i);
    expect(msg422).toContain("校验");

    const empty401 = makeAxiosError(401, {});
    expect(normalizeError(empty401).message).toContain("登录状态已失效");

    const empty403 = makeAxiosError(403, null);
    expect(normalizeError(empty403).message).toContain("没有权限");

    const other418 = makeAxiosError(418, {});
    expect(normalizeError(other418).message).toBe("请求失败（HTTP 418）");
  });

  it("支持 3 层嵌套 detail 对象提取，超限则回退可读中文状态映射", () => {
    const deep3 = makeAxiosError(400, {
      detail: {
        detail: {
          message: "deep",
        },
      },
    });
    expect(normalizeError(deep3).message).toBe("deep");

    const tooDeep = makeAxiosError(400, {
      detail: {
        detail: {
          detail: {
            detail: {
              message: "level5",
            },
          },
        },
      },
    });
    const tooDeepMsg = normalizeError(tooDeep).message;
    expect(tooDeepMsg).not.toMatch(/Request failed with status code/i);
    expect(tooDeepMsg).toBe("请求参数有误");
  });

  it("保留请求取消信号 ERR_CANCELED 与 axios.isCancel 语义（C8）", () => {
    const canceledErr = new axios.CanceledError("canceled by caller");
    const normalizedCanceled = normalizeError(canceledErr);
    expect(normalizedCanceled.code).toBe("ERR_CANCELED");
    expect(axios.isCancel(normalizedCanceled)).toBe(true);

    const axiosCanceled = new AxiosError("canceled", "ERR_CANCELED");
    const normalizedAxios = normalizeError(axiosCanceled);
    expect(normalizedAxios.code).toBe("ERR_CANCELED");
    expect(axios.isCancel(normalizedAxios)).toBe(true);
  });
});

describe("api/client 401 拦截器：凭据类请求不触发令牌刷新", () => {
  const originalAdapter = api.defaults.adapter;

  afterEach(() => {
    api.defaults.adapter = originalAdapter;
    localStorage.clear();
  });

  function install401Adapter(data: unknown): string[] {
    const calls: string[] = [];
    api.defaults.adapter = async (config) => {
      calls.push(String(config.url ?? ""));
      const response: AxiosResponse = {
        data,
        status: 401,
        statusText: "Unauthorized",
        headers: new AxiosHeaders(),
        config,
      };
      throw new AxiosError(
        "Request failed with status code 401",
        undefined,
        config,
        undefined,
        response,
      );
    };
    return calls;
  }

  // 回归（2026-12-01）：登录页密码错误返回 401 时，旧拦截器会尝试刷新令牌，
  // 本地没有 refresh_token 就抛「缺少 refresh_token，请重新登录」，
  // 把真正的「账号或密码错误」覆盖掉。
  it("登录 401 不走令牌刷新，保留后端「账号或密码错误」", async () => {
    const calls = install401Adapter({ error_code: "UNAUTHORIZED", message: "账号或密码错误" });

    await expect(
      api.post("/auth/login", { account: "Lingrov", password: "wrong" }),
    ).rejects.toMatchObject({ message: "账号或密码错误" });
    expect(calls).toEqual(["/auth/login"]);
  });

  it("邮箱验证码校验 401 也保留原始错误，不被「缺少 refresh_token」覆盖", async () => {
    install401Adapter({ message: "验证码无效或已过期" });

    await expect(
      api.post("/auth/email-otp/verify", { email: "a@b.c", code: "000000" }),
    ).rejects.toMatchObject({ message: "验证码无效或已过期" });
  });

  it("登录请求失败前本地残留 refresh_token 时，也绝不触发 /auth/refresh", async () => {
    localStorage.setItem("refresh_token", "stale-refresh");
    const calls = install401Adapter({ message: "账号或密码错误" });

    await expect(
      api.post("/auth/login", { account: "x", password: "y" }),
    ).rejects.toMatchObject({ message: "账号或密码错误" });
    expect(calls).toEqual(["/auth/login"]);
  });
});
