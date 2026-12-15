import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const mainCssPath = path.resolve(__dirname, "./main.css");
const mainCss = fs.readFileSync(mainCssPath, "utf-8");

describe("assets/main.css 全局 Token 与 GPU 动画规则", () => {
  it("浅色 :root、深色 .dark 与 @theme inline 完整包含 --chart-1..6 及语义色", () => {
    const rootBlock = mainCss.match(/:root\s*\{[\s\S]*?\n\}/)?.[0] ?? "";
    const darkBlock = mainCss.match(/\.dark\s*\{[\s\S]*?\n\}/)?.[0] ?? "";
    const themeBlock = mainCss.match(/@theme inline\s*\{[\s\S]*?\n\}/)?.[0] ?? "";

    for (const n of [1, 2, 3, 4, 5, 6]) {
      expect(rootBlock).toMatch(new RegExp(`--chart-${n}:\\s*oklch\\(`));
      expect(darkBlock).toMatch(new RegExp(`--chart-${n}:\\s*oklch\\(`));
      expect(themeBlock).toContain(`--color-chart-${n}: var(--chart-${n});`);
    }

    expect(rootBlock).toContain("--success:");
    expect(rootBlock).toContain("--warning:");
    expect(darkBlock).toContain("--success:");
    expect(darkBlock).toContain("--warning:");
  });

  it("在 @layer components 中收拢 .chat-markdown 并移除 :deep() 与无效 hsl(var(...))", () => {
    expect(mainCss).toContain(".chat-markdown");
    expect(mainCss).toContain(".chat-markdown--user");
    expect(mainCss).not.toContain(":deep(");
    expect(mainCss).not.toContain("hsl(var(");
  });

  it("在 @layer components 中包含 GPU 合成层 .funnel-particles 动画且无布局重排属性", () => {
    expect(mainCss).toContain(".funnel-particles");
    expect(mainCss).toContain("container-type: size;");
    expect(mainCss).toContain(".funnel-particle");
    expect(mainCss).toContain(".funnel-particle.exit-0::after");
    expect(mainCss).toContain("translate3d(");

    const keyframesMatches = mainCss.match(/@keyframes\s+funnel-[\s\S]*?\n\s*\}/g) ?? [];
    expect(keyframesMatches.length).toBeGreaterThanOrEqual(4);
    for (const block of keyframesMatches) {
      expect(block).not.toMatch(/\b(top|left|right|bottom|width|height|background):/);
    }
  });

  it("保留 prefers-reduced-motion 全局与粒子兜底降级", () => {
    const reduceIdx = mainCss.indexOf("@media (prefers-reduced-motion: reduce)");
    expect(reduceIdx).toBeGreaterThan(-1);
    expect(mainCss).toMatch(/\.funnel-particles\s*\{\s*display:\s*none;/);
  });

  it("在 @layer components 中包含 GPU 流动极光 ::before/::after 且具备无障碍降级", () => {
    expect(mainCss).toContain(".vp-aurora-canvas::before");
    expect(mainCss).toContain(".vp-aurora-canvas::after");
    expect(mainCss).toContain("will-change: transform;");

    const auroraKeyframes =
      mainCss.match(/@keyframes\s+vp-aurora-drift-[ab][\s\S]*?\r?\n\}/g) ?? [];
    expect(auroraKeyframes).toHaveLength(2);
    for (const block of auroraKeyframes) {
      expect(block).toContain("translate3d(");
      expect(block).not.toMatch(/\b(top|left|right|bottom|width|height|background):/);
    }

    expect(mainCss).toMatch(
      /\.vp-aurora-canvas::before,\s*\.vp-aurora-canvas::after[\s\S]*animation:\s*none\s*!important;/,
    );
  });

  it("包含首页 v2.1 双核 vp-* 流光关键帧（禁用 funnel- 命名）并在减动效下静默", () => {
    for (const kfName of [
      "vp-fiber-flow",
      "vp-doc-breathe",
      "vp-prisma-flow",
      "vp-prisma-stage-breathe",
    ]) {
      expect(mainCss).toContain(`@keyframes ${kfName}`);
    }

    const reduceIdx = mainCss.lastIndexOf("@media (prefers-reduced-motion: reduce)");
    const reduceBlock = mainCss.slice(reduceIdx);
    for (const cls of [
      ".vp-fiber-pulse",
      ".vp-fiber-doc-float",
      ".vp-prisma-pulse",
      ".vp-prisma-stage-glow",
    ]) {
      expect(reduceBlock).toContain(cls);
    }
  });

  it("包含 Glisse v2.2 9-Slice 水晶框体接管规则、squircle 与完整无障碍降级兜底", () => {
    expect(mainCss).toContain("[data-vp-rim]::after");
    expect(mainCss).toContain("[data-vp-rim].overflow-hidden");
    expect(mainCss).toContain("overflow-clip-margin: border-box;");
    expect(mainCss).toContain("corner-shape: squircle;");
    expect(mainCss).toContain("brightness(1.02)");
    expect(mainCss).toContain("backdrop-filter: blur(var(--vp-blur)) var(--vp-filter, var(--vp-finish));");
    expect(mainCss).toContain("@media (prefers-reduced-transparency: reduce)");
    expect(mainCss).toContain("@media (prefers-contrast: more)");

    const reduceIdx = mainCss.lastIndexOf("@media (prefers-reduced-motion: reduce)");
    expect(mainCss.slice(reduceIdx)).toContain("[data-vp-interactive]::before");
  });
});
