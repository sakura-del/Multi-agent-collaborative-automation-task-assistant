import { describe, expect, it } from "vitest";

import { scrubContext, scrubValue } from "@/utils/error-scrub";

describe("前端错误脱敏（Issue #168）", () => {
  it("替换 JWT / Bearer / 前缀密钥 / PEM 私钥", () => {
    const jwt =
      "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.signature1234567890";
    const pem =
      "-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEA\n-----END RSA PRIVATE KEY-----";
    const text = String(
      scrubValue(
        `Authorization: Bearer ${jwt} sk-abcdef123456 ghp_${"a".repeat(30)} ${pem}`,
      ),
    );

    expect(text).not.toContain(jwt);
    expect(text).not.toContain("sk-abcdef123456");
    expect(text).not.toContain("MIIEowIBAAKCAQEA");
    expect(text).toContain("[REDACTED]");
  });

  it("替换 URL 查询串中的敏感键并保留键名与其他参数", () => {
    const scrubbed = String(
      scrubValue("https://x.test/cb?token=abc123&password=secret&next=/home"),
    );

    expect(scrubbed).not.toContain("abc123");
    expect(scrubbed).not.toContain("secret");
    expect(scrubbed).toContain("token=[REDACTED]");
    expect(scrubbed).toContain("password=[REDACTED]");
    expect(scrubbed).toContain("next=/home");
  });

  it("context 中敏感键整值替换、普通键保留且深度受限", () => {
    const scrubbed = scrubContext({
      password: "p@ssw0rd",
      api_key: "key-123",
      route: "/tasks",
      nested: { token: "t0ken", ok: 1 },
      deep: { a: { b: { c: { d: { e: { f: { g: 1 } } } } } } },
    });

    expect(scrubbed.password).toBe("[REDACTED]");
    expect(scrubbed.api_key).toBe("[REDACTED]");
    expect(scrubbed.route).toBe("/tasks");
    expect((scrubbed.nested as Record<string, unknown>).token).toBe("[REDACTED]");
    expect((scrubbed.nested as Record<string, unknown>).ok).toBe(1);
    expect(JSON.stringify(scrubbed.deep)).toContain("[depth-limit]");
  });

  it("超长文本截断，避免异常 context 撑爆上报体", () => {
    const longText = "x".repeat(5000);
    const scrubbed = String(scrubValue(longText));
    expect(scrubbed.length).toBeLessThan(5000);
    expect(scrubbed.endsWith("…")).toBe(true);
  });
});
