import { describe, expect, it } from "vitest";

import { formatDuration } from "./duration";

describe("formatDuration（Issue #200 统一耗时单位）", () => {
  it("小于 60 秒一律用秒并保留一位小数，不再出现 ms 与 s 混排", () => {
    expect(formatDuration(0)).toBe("0.0s");
    expect(formatDuration(250)).toBe("0.3s");
    expect(formatDuration(800)).toBe("0.8s");
    expect(formatDuration(2_000)).toBe("2.0s");
    expect(formatDuration(45_600)).toBe("45.6s");
    expect(formatDuration(96_900)).toBe("1m 36.9s");
  });

  it("达到或超过 60 秒改用分钟+秒，避免三位数秒", () => {
    expect(formatDuration(60_000)).toBe("1m 0.0s");
    expect(formatDuration(625_400)).toBe("10m 25.4s");
  });

  it("缺失或非法值返回占位符，不臆造 0", () => {
    expect(formatDuration(null)).toBe("—");
    expect(formatDuration(undefined)).toBe("—");
    expect(formatDuration(Number.NaN)).toBe("—");
    expect(formatDuration(-1)).toBe("—");
    expect(formatDuration(null, "0s")).toBe("0s");
  });
});
