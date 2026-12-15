import { describe, expect, it } from "vitest";
import {
  BEZEL,
  VAST,
  applyLiquidGlassToElement,
  buildBackdropLensFilter,
  cleanupLiquidGlassElement,
  edgeOf,
  fitBackdropLens,
  installLiquidGlassAutoObserver,
  isNestedInsideGlass,
  parseCornerShapeExponent,
  rimMap,
  sampleRimPixel,
} from "./liquid-glass";

describe("lib/liquid-glass Glisse 框体光学内核", () => {
  it("预计算 256 阶斯涅尔曲线 BEZEL：外缘高折偏并单调收敛至平底 0", () => {
    expect(BEZEL).toBeInstanceOf(Float32Array);
    expect(BEZEL).toHaveLength(256);
    expect(BEZEL[0]).toBeGreaterThan(0.9);
    expect(BEZEL[255]).toBe(0);

    for (let i = 1; i < BEZEL.length; i++) {
      const prev = BEZEL[i - 1]!;
      const curr = BEZEL[i]!;
      expect(Number.isFinite(curr)).toBe(true);
      expect(curr).toBeGreaterThanOrEqual(0);
      expect(curr).toBeLessThanOrEqual(prev + 1e-6);
    }
  });

  it("edgeOf 计算 e=2 与 e=4 (squircle) 的有向距离与单位外法线", () => {
    const hw = 100;
    const hh = 60;
    const radius = 20;

    // 1. 盒内中心深度应为负距离，直边正交法线单位化
    const topEdge = edgeOf(0, -hh, hw, hh, radius, 4);
    expect(Math.abs(topEdge.distance)).toBeLessThan(0.05);
    expect(topEdge.nx).toBe(0);
    expect(topEdge.ny).toBe(-1);

    const inner = edgeOf(0, 0, hw, hh, radius, 4);
    expect(inner.distance).toBeLessThan(-10);

    // 2. 四角处 e=4 超椭圆比 e=2 更饱满（相同对角角点坐标下更靠近内部）
    const cornerX = -(hw - radius) - radius * Math.SQRT1_2;
    const cornerY = -(hh - radius) - radius * Math.SQRT1_2;
    const circleCorner = edgeOf(cornerX, cornerY, hw, hh, radius, 2);
    const squircleCorner = edgeOf(cornerX, cornerY, hw, hh, radius, 4);

    expect(Math.abs(circleCorner.distance)).toBeLessThan(0.05);
    expect(Math.hypot(circleCorner.nx, circleCorner.ny)).toBeCloseTo(1, 5);
    expect(Math.hypot(squircleCorner.nx, squircleCorner.ny)).toBeCloseTo(1, 5);
    expect(squircleCorner.distance).toBeLessThan(circleCorner.distance);

    // 3. 回归验证：直边与 e=4 超椭圆圆角交界处 (qx=-0.001 vs qx=+0.001, depth=4px) C2 连续零断层
    const yAtDepth4 = -(hh - radius) - (radius - 4);
    const straightSide = edgeOf(hw - radius - 0.001, yAtDepth4, hw, hh, radius, 4);
    const cornerSide = edgeOf(hw - radius + 0.001, yAtDepth4, hw, hh, radius, 4);
    expect(straightSide.distance).toBeCloseTo(-4, 2);
    expect(Math.abs(cornerSide.distance - straightSide.distance)).toBeLessThan(0.005);
  });

  it("rimMap / sampleRimPixel 在 diagonal 模式下呈现左上亮棱与右上/左下自然消隐及 4 层水晶壁厚", () => {
    // 1. 验证逐像素对角分布：depth=0.5px 位于第 2 层镜面高光带
    const invSqrt2 = Math.SQRT1_2;
    const topLeft = sampleRimPixel(0.5, -invSqrt2, -invSqrt2, "diagonal", false);
    const bottomRight = sampleRimPixel(0.5, invSqrt2, invSqrt2, "diagonal", false);
    const topRight = sampleRimPixel(0.5, invSqrt2, -invSqrt2, "diagonal", false);
    const bottomLeft = sampleRimPixel(0.5, -invSqrt2, invSqrt2, "diagonal", false);

    // 左上主受光角 Alpha 峰值远高于右上/左下消隐角（仅余极淡物理外切线）
    expect(topLeft.a).toBeGreaterThan(180);
    expect(bottomRight.a).toBeGreaterThan(80);
    expect(topLeft.a).toBeGreaterThan(bottomRight.a);
    expect(topRight.a).toBeLessThan(48);
    expect(bottomLeft.a).toBeLessThan(48);

    // 2. 验证第 3 层水晶侧壁折射槽 (2.6px) 与第 4 层内倒角二次微回光 (4.5px) 非零 Alpha
    const wallSlot = sampleRimPixel(2.6, -invSqrt2, -invSqrt2, "diagonal", false);
    const innerLip = sampleRimPixel(4.5, -invSqrt2, -invSqrt2, "diagonal", false);
    expect(wallSlot.a).toBeGreaterThan(15);
    expect(wallSlot.b).toBeGreaterThanOrEqual(wallSlot.r); // 冷冰青微偏蓝
    expect(innerLip.a).toBeGreaterThan(10);

    // 3. 验证高分屏 2x 栅格下 rimMap 缓冲区：左上亮棱显著高于右上消隐角
    const w = 128;
    const h = 128;
    const buf = rimMap({ width: w, height: h, radius: 36, exponent: 4, mode: "diagonal", dark: false });
    expect(buf).toHaveLength(w * h * 4);

    // 2x 栅格下左上 45° 圆弧角部 [4..7, 4..7] 命中 0.3~0.6px 高光峰，右上对称位 [120..123, 4..7] 平滑消隐
    let maxTopLeft = 0;
    let maxTopRight = 0;
    for (let y = 4; y <= 7; y++) {
      for (let x = 4; x <= 7; x++) {
        maxTopLeft = Math.max(maxTopLeft, buf[(y * w + x) * 4 + 3]!);
        const rx = w - 1 - x;
        maxTopRight = Math.max(maxTopRight, buf[(y * w + rx) * 4 + 3]!);
      }
    }
    expect(maxTopLeft).toBeGreaterThan(180);
    expect(maxTopRight).toBeLessThan(48);
  });

  it("sampleRimPixel 在 along 模式下呈现上下唇边高光与指数焦散，左右侧边平滑消隐", () => {
    const topLipSpec = sampleRimPixel(0.35, 0, -1, "along", false);
    const bottomLipSpec = sampleRimPixel(0.35, 0, 1, "along", false);
    const leftSideSpec = sampleRimPixel(0.35, -1, 0, "along", false);

    expect(topLipSpec.a).toBeGreaterThan(bottomLipSpec.a);
    expect(bottomLipSpec.a).toBeGreaterThan(100);
    expect(leftSideSpec.a).toBeLessThan(30);

    // 焦散向内随深度衰减
    const nearCaustic = sampleRimPixel(1.8, 0, -1, "along", false);
    const farCaustic = sampleRimPixel(5.2, 0, -1, "along", false);
    expect(nearCaustic.a).toBeGreaterThan(farCaustic.a);
  });

  it("buildBackdropLensFilter 构建双灰度 <feImage> 与 RGB [1+0.2d, 1+0.1d, 1.0] 三路 <feDisplacementMap>", () => {
    const filter = buildBackdropLensFilter("vp-test-lens", 320, 56, 20, 4, 0.3);
    expect(filter.tagName.toLowerCase()).toBe("filter");
    expect(filter.getAttribute("id")).toBe("vp-test-lens");
    expect(filter.getAttribute("color-interpolation-filters")).toBe("sRGB");

    const feImages = filter.querySelectorAll("feImage");
    const feDisps = filter.querySelectorAll("feDisplacementMap");
    const feColorMatrices = filter.querySelectorAll("feColorMatrix");

    expect(feImages).toHaveLength(2);
    expect(feImages[0]?.getAttribute("result")).toBe("vpAcross");
    expect(feImages[1]?.getAttribute("result")).toBe("vpDown");

    expect(feDisps).toHaveLength(3);
    const rScale = Number(feDisps[0]?.getAttribute("scale"));
    const gScale = Number(feDisps[1]?.getAttribute("scale"));
    const bScale = Number(feDisps[2]?.getAttribute("scale"));
    expect(rScale).toBeGreaterThan(gScale);
    expect(gScale).toBeGreaterThan(bScale);
    expect(bScale).toBeGreaterThan(0);

    expect(feColorMatrices.length).toBeGreaterThanOrEqual(3);
  });

  it("遵循 VAST=115_000 面积闸门并在无 Canvas 的测试环境安全静默退出", () => {
    expect(VAST).toBe(115_000);

    const el = document.createElement("div");
    el.className = "vp-glass-tray";
    el.style.setProperty("--vp-filter", 'url("#vp-stale")');
    document.body.appendChild(el);

    // 超出 VAST 预算或无 Chromium Canvas 时自动清理滤镜
    fitBackdropLens(el, 600, 300, 22, 4);
    expect(el.style.getPropertyValue("--vp-filter")).toBe("");

    applyLiquidGlassToElement(el);
    cleanupLiquidGlassElement(el);
    expect(el.hasAttribute("data-vp-rim")).toBe(false);

    // installLiquidGlassAutoObserver 在 jsdom/happy-dom 下不应抛错且可安全清理
    const stop = installLiquidGlassAutoObserver();
    expect(typeof stop).toBe("function");
    stop();

    el.remove();
  });

  it("parseCornerShapeExponent 对 round / superellipse(1) 返回 2，对 squircle / superellipse(2) 返回 4", () => {
    expect(parseCornerShapeExponent("round", true)).toBe(2);
    expect(parseCornerShapeExponent("superellipse(1)", true)).toBe(2);
    expect(parseCornerShapeExponent("squircle", false)).toBe(4);
    expect(parseCornerShapeExponent("superellipse(2)", false)).toBe(4);
    expect(parseCornerShapeExponent("", true)).toBe(4);
    expect(parseCornerShapeExponent("", false)).toBe(2);
  });

  it("嵌套在父级玻璃容器内的子框体不挂载 --vp-filter（防止 Backdrop Root 黑底变灰）", () => {
    const parent = document.createElement("section");
    parent.className = "vp-glass-tray";
    const child = document.createElement("button");
    child.className = "vp-glass-card";
    child.style.setProperty("--vp-filter", 'url("#vp-stale")');
    parent.appendChild(child);
    document.body.appendChild(parent);

    expect(isNestedInsideGlass(parent)).toBe(false);
    expect(isNestedInsideGlass(child)).toBe(true);

    applyLiquidGlassToElement(child);
    expect(child.style.getPropertyValue("--vp-filter")).toBe("");

    parent.remove();
  });
});
