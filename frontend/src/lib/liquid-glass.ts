/**
 * VeriPaper 流体水晶框体光学内核（v2.2）
 *
 * 原生 TypeScript 移植自 Kelvin Zhang 的 Glisse (`0kzh/glisse`, MIT License) 核心框体光学工艺：
 * Copyright (c) Kelvin Zhang (0kzh/glisse), MIT License
 *
 * 职责范围（仅作用于玻璃框体自身，绝不修改页面背景或排版）：
 * 1. 超椭圆 SDF 与梯度归一化外法线 (`edgeOf`)；
 * 2. 高分屏 9-Slice 4 层水晶框体贴图合成器 (`sampleRimPixel` / `rimMap` / `paintRim` / `slicedRim`)；
 * 3. Chromium 斯涅尔定律 (n=1.5) 双纯灰度置换图 + RGB 三通道微色散 SVG 滤镜 (`fitBackdropLens`)；
 * 4. 全站框体自动接管与交互局部追光 (`installLiquidGlassAutoObserver`)。
 */

export const VAST = 115_000;
const CACHE_LIMIT = 96;
const RIM_BAND_PAD = 7;
const REFRACTIVE_INDEX = 1.5;
const DEFAULT_DISPERSION = 0.55;
const GLISSE_SVG_DEFS_ID = "vp-glisse-defs";

export type GlassRimMode = "diagonal" | "along";

export interface EdgeSample {
  /** 到框体边界的有向距离（框内为负，框外为正） */
  distance: number;
  /** 归一化外法线 X 分量 */
  nx: number;
  /** 归一化外法线 Y 分量 */
  ny: number;
}

export interface RimRgba {
  r: number;
  g: number;
  b: number;
  a: number;
}

export interface RimMapOptions {
  width: number;
  height: number;
  radius: number;
  exponent: 2 | 4;
  mode: GlassRimMode;
  dark: boolean;
}

/**
 * 预计算 256 阶折射率 n=1.5 超椭圆倒角斯涅尔折射曲线：
 * t = depth / bezelWidth ∈ [0, 1]；t=0 为最外唇缘（斜率最陡，折偏最强），t=1 为倒角内底（平直区归零）。
 */
export const BEZEL: Float32Array = (() => {
  const table = new Float32Array(256);
  let maxVal = 0;

  for (let i = 0; i < 256; i++) {
    const t = i / 255;
    const clampedT = Math.max(1e-4, Math.min(1, t));
    const oneMinusT = 1 - clampedT;
    const s = Math.pow(1 - Math.pow(oneMinusT, 4), 0.25);

    if (s <= 1e-6 || oneMinusT <= 1e-6) {
      table[i] = 0;
      continue;
    }

    const thetaI = Math.atan(Math.pow(oneMinusT, 3) / Math.pow(s, 3));
    const sinThetaR = Math.min(1, Math.sin(thetaI) / REFRACTIVE_INDEX);
    const thetaR = Math.asin(sinThetaR);
    // 随贴近物理外唇单调增强并平滑收敛至平底 0
    const deflection = Math.tan(Math.max(0, thetaI - thetaR)) * (1 - clampedT * 0.25);
    table[i] = Number.isFinite(deflection) ? deflection : 0;
    if (table[i]! > maxVal) {
      maxVal = table[i]!;
    }
  }

  if (maxVal > 0) {
    for (let i = 0; i < 256; i++) {
      table[i] = table[i]! / maxVal;
    }
  }
  table[255] = 0;
  return table;
})();

function clampByte(value: number): number {
  if (value <= 0) return 0;
  if (value >= 255) return 255;
  return Math.round(value);
}

function clampUnit(value: number): number {
  if (value <= 0) return 0;
  if (value >= 1) return 1;
  return value;
}

/** 平滑窄带包络，在 [start, start + span] 区间先升后降 */
function smoothBand(value: number, start: number, span: number): number {
  if (span <= 0) return 0;
  const t = (value - start) / span;
  if (t <= 0 || t >= 1) return 0;
  return Math.sin(t * Math.PI);
}

/** Alpha 合成叠层（src-over 非预乘） */
function blendLayer(
  dstR: number,
  dstG: number,
  dstB: number,
  dstA: number,
  srcR: number,
  srcG: number,
  srcB: number,
  srcA: number,
): RimRgba {
  const sa = clampUnit(srcA);
  if (sa <= 0) {
    return { r: dstR, g: dstG, b: dstB, a: dstA };
  }
  const da = clampUnit(dstA);
  const outA = sa + da * (1 - sa);
  if (outA <= 1e-6) {
    return { r: 0, g: 0, b: 0, a: 0 };
  }
  const outR = (srcR * sa + dstR * da * (1 - sa)) / outA;
  const outG = (srcG * sa + dstG * da * (1 - sa)) / outA;
  const outB = (srcB * sa + dstB * da * (1 - sa)) / outA;
  return { r: outR, g: outG, b: outB, a: outA };
}

/**
 * 超椭圆有向距离与归一化外法线采样。
 * 支持标准圆角 (e=2) 与 CSS `corner-shape: squircle` 超椭圆 (e=4)，
 * 在 e=4 下使用一阶隐式梯度归一化校正距离误差 (< 0.03px)。
 */
export function edgeOf(
  x: number,
  y: number,
  hw: number,
  hh: number,
  radius: number,
  exponent: 2 | 4 = 2,
): EdgeSample {
  const safeHw = Math.max(0.5, hw);
  const safeHh = Math.max(0.5, hh);
  const r = Math.max(0, Math.min(radius, safeHw, safeHh));

  const sx = x < 0 ? -1 : 1;
  const sy = y < 0 ? -1 : 1;
  const ax = Math.abs(x);
  const ay = Math.abs(y);
  const qx = ax - (safeHw - r);
  const qy = ay - (safeHh - r);

  // 角部圆角 / 超椭圆区域
  if (r > 0.5 && qx > 0 && qy > 0) {
    if (exponent === 4) {
      // Glisse 原版 C2 连续水平集缓和公式：保证直边-圆角交界 qx=0+ / qy=0+ 零断层
      const most = Math.max(qx, qy);
      const across = qx / most;
      const down = qy / most;
      const level = most * Math.pow(Math.pow(across, 4) + Math.pow(down, 4), 0.25);
      const nxRaw = Math.pow(across, 3);
      const nyRaw = Math.pow(down, 3);
      const len = Math.hypot(nxRaw, nyRaw);
      if (len > 1e-6 && level > 1e-6) {
        const slope = len / Math.pow(level / most, 3);
        const rawDepth = r - level;
        const eased = rawDepth > 0 ? slope + ((1 - slope) * rawDepth) / r : slope;
        const distance = -Math.min(r, rawDepth / eased);
        return {
          distance,
          nx: (sx * nxRaw) / len,
          ny: (sy * nyRaw) / len,
        };
      }
    }

    const len = Math.hypot(qx, qy);
    if (len > 1e-6) {
      return {
        distance: len - r,
        nx: (sx * qx) / len,
        ny: (sy * qy) / len,
      };
    }
  }

  // 直边或内部区域
  const distance = Math.max(qx, qy) - r;
  if (qx >= qy) {
    return { distance, nx: sx, ny: 0 };
  }
  return { distance, nx: 0, ny: sy };
}

/**
 * 计算玻璃框体边缘单个像素的 4 层物理 RGBA（0~255）。
 * diagonal 模式：外切线 → 对角消隐镜面棱（左上峰值/右下反射/右上与左下归零）→ 水晶侧壁折射槽 → 内倒角二次微回光。
 * along 模式：上下水平唇边镜面高光 + 向内 6.5px 指数焦散柔光（左右侧边平滑消隐）。
 */
export function sampleRimPixel(
  depth: number,
  nx: number,
  ny: number,
  mode: GlassRimMode,
  dark: boolean,
): RimRgba {
  if (depth < 0 || depth > 7.5) {
    return { r: 0, g: 0, b: 0, a: 0 };
  }

  let r = 0;
  let g = 0;
  let b = 0;
  let a = 0;

  if (mode === "diagonal") {
    // 1. 第 1 层：0 ~ 0.6px 亚像素物理外切线（画在镜面高光之下）
    const outerBand = smoothBand(depth, 0, 0.58);
    if (outerBand > 0) {
      const cutAlpha = outerBand * (dark ? 0.11 : 0.15);
      const cutRgb = dark ? 255 : 15;
      const cutG = dark ? 255 : 23;
      const cutB = dark ? 255 : 42;
      ({ r, g, b, a } = blendLayer(r, g, b, a, cutRgb, cutG, cutB, cutAlpha));
    }

    // 主受光（左上 -45°）与反射光（右下 +135°），右上及左下对角严格归 0
    const key = Math.max(0, -(nx + ny) * Math.SQRT1_2);
    const fill = Math.max(0, (nx + ny) * Math.SQRT1_2);
    const shine = Math.pow(key, 1.4) + 0.55 * Math.pow(fill, 1.6);

    // 2. 第 2 层：0.2 ~ 1.45px 对角消隐镜面亮棱（1.22px 锐利白棱）
    if (depth >= 0.12 && depth <= 1.48 && shine > 0) {
      const rise = clampUnit((depth - 0.12) / 0.22);
      const along = clampUnit((depth - 0.18) / 1.25);
      const profile = rise * (1 - Math.pow(along, 1.5));
      const specAlpha = Math.min(1, shine * profile * (dark ? 0.54 : 0.96));
      ({ r, g, b, a } = blendLayer(r, g, b, a, 255, 255, 255, specAlpha));
    }

    // 3. 第 3 层：1.5 ~ 4.2px 水晶侧壁内倒角折射槽（冷冰青/烟熏冷青 + ±0.35px 微色散偏置）
    if (depth >= 1.2 && depth <= 4.45) {
      const wallWeight = 0.35 + 0.65 * clampUnit(key + 0.5 * fill);
      const bandBase = smoothBand(depth, 1.45, 2.75);
      const bandR = smoothBand(depth - 0.35, 1.45, 2.75);
      const bandB = smoothBand(depth + 0.35, 1.45, 2.75);
      const wallPeak = Math.max(bandBase, bandR * 0.5, bandB * 0.5);
      if (wallPeak > 0) {
        const wallAlpha = wallPeak * wallWeight * (dark ? 0.12 : 0.24);
        const wallR = dark ? 115 + bandR * 20 : 118 + bandR * 24;
        const wallG = dark ? 205 : 172;
        const wallB = dark ? 250 : 222 + bandB * 22;
        ({ r, g, b, a } = blendLayer(r, g, b, a, wallR, wallG, wallB, wallAlpha));
      }
    }

    // 4. 第 4 层：4.2 ~ 5.0px 内倒角交界处二次微回光
    if (depth >= 4.15 && depth <= 5.05 && shine > 0) {
      const innerLip = smoothBand(depth, 4.15, 0.85);
      const innerAlpha = innerLip * 0.18 * shine * (dark ? 0.65 : 1.0);
      ({ r, g, b, a } = blendLayer(r, g, b, a, 255, 255, 255, innerAlpha));
    }
  } else {
    // along 模式（胶囊顶栏 / 搜索舱 / OAuth 按钮 / 水晶键帽）
    const outerBand = smoothBand(depth, 0, 0.55);
    if (outerBand > 0) {
      const cutAlpha = outerBand * (dark ? 0.11 : 0.09);
      ({ r, g, b, a } = blendLayer(
        r,
        g,
        b,
        a,
        dark ? 255 : 15,
        dark ? 255 : 23,
        dark ? 255 : 42,
        cutAlpha,
      ));
    }

    const facing = Math.pow(Math.abs(ny), 3);
    const lipWeight = ny <= 0 ? 1.0 : 0.65;
    const lipStrength = facing * lipWeight;

    // 上下水平唇边 1.22px 锐利镜面高光
    if (depth >= 0.14 && depth <= 1.4 && lipStrength > 0) {
      const along = clampUnit((depth - 0.15) / 1.22);
      const specProfile = 1 - Math.pow(along, 1.5);
      const specAlpha = lipStrength * specProfile * (dark ? 0.55 : 0.96);
      ({ r, g, b, a } = blendLayer(r, g, b, a, 255, 255, 255, specAlpha));
    }

    // 向内延伸 6.5px 的指数衰减焦散柔光 + 内侧微冷水晶厚度环
    if (depth >= 1.1 && depth <= 6.8 && lipStrength > 0) {
      const causticAlpha = 0.30 * Math.exp(-depth / 2.1) * lipStrength * (dark ? 0.52 : 0.92);
      ({ r, g, b, a } = blendLayer(r, g, b, a, 255, 255, 255, causticAlpha));
    }

    if (depth >= 1.5 && depth <= 4.1 && facing > 0.05) {
      const innerRing = smoothBand(depth, 1.5, 2.5);
      const innerAlpha = innerRing * facing * (dark ? 0.10 : 0.13);
      ({ r, g, b, a } = blendLayer(
        r,
        g,
        b,
        a,
        dark ? 125 : 135,
        dark ? 211 : 185,
        dark ? 252 : 232,
        innerAlpha,
      ));
    }
  }

  return {
    r: clampByte(r),
    g: clampByte(g),
    b: clampByte(b),
    a: clampByte(a * 255),
  };
}

/**
 * 批量计算矩形区域的 4 层水晶框体 RGBA 像素缓冲区（可供单测与 Canvas 瓦片共用）。
 */
export function rimMap(options: RimMapOptions): Uint8ClampedArray {
  const w = Math.max(1, Math.round(options.width));
  const h = Math.max(1, Math.round(options.height));
  const out = new Uint8ClampedArray(w * h * 4);
  const hw = w / 2;
  const hh = h / 2;

  for (let py = 0; py < h; py++) {
    const cy = py + 0.5 - hh;
    for (let px = 0; px < w; px++) {
      const cx = px + 0.5 - hw;
      const edge = edgeOf(cx, cy, hw, hh, options.radius, options.exponent);
      const depth = -edge.distance;
      const rgba = sampleRimPixel(depth, edge.nx, edge.ny, options.mode, options.dark);
      const idx = (py * w + px) * 4;
      out[idx] = rgba.r;
      out[idx + 1] = rgba.g;
      out[idx + 2] = rgba.b;
      out[idx + 3] = rgba.a;
    }
  }
  return out;
}

// ============================================================
// 高分屏 9-Slice 瓦片合成与 LRU 96 项缓存
// ============================================================

const tilePngCache = new Map<string, string>();
const slicedSvgCache = new Map<string, string>();

function lruGet(cache: Map<string, string>, key: string): string | undefined {
  const hit = cache.get(key);
  if (hit !== undefined) {
    cache.delete(key);
    cache.set(key, hit);
  }
  return hit;
}

function lruSet(cache: Map<string, string>, key: string, value: string): void {
  if (cache.has(key)) {
    cache.delete(key);
  } else if (cache.size >= CACHE_LIMIT) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) {
      cache.delete(oldest);
    }
  }
  cache.set(key, value);
}

function getSafeDensity(): number {
  if (typeof window === "undefined") return 1;
  return Math.max(1, Math.min(window.devicePixelRatio || 1, 3));
}

function hasCanvas2d(): boolean {
  if (typeof document === "undefined") return false;
  try {
    const probe = document.createElement("canvas");
    probe.width = 1;
    probe.height = 1;
    return probe.getContext("2d") !== null;
  } catch {
    return false;
  }
}

/**
 * 绘制最小九宫格母版瓦片（仅 2*(radius+7)+2 大小）并输出高分屏 PNG Data URL。
 */
export function paintRim(
  radius: number,
  exponent: 2 | 4,
  mode: GlassRimMode,
  dark: boolean,
  density = getSafeDensity(),
): string | null {
  const safeRadius = Math.max(4, Math.min(Math.round(radius), 48));
  const safeDpr = Math.max(1, Math.min(Number(density.toFixed(2)), 3));
  const band = safeRadius + RIM_BAND_PAD;
  const tileCss = 2 * band + 2;
  const cacheKey = `${tileCss}|${safeRadius}|${exponent}|${mode}|${dark ? 1 : 0}|${safeDpr}`;

  const cached = lruGet(tilePngCache, cacheKey);
  if (cached !== undefined) return cached;

  if (typeof document === "undefined") return null;
  const canvas = document.createElement("canvas");
  const pxSize = Math.max(4, Math.round(tileCss * safeDpr));
  canvas.width = pxSize;
  canvas.height = pxSize;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;

  const pixels = new Uint8ClampedArray(pxSize * pxSize * 4);
  const hw = tileCss / 2;
  const hh = tileCss / 2;

  for (let py = 0; py < pxSize; py++) {
    const cy = (py + 0.5) / safeDpr - hh;
    for (let px = 0; px < pxSize; px++) {
      const cx = (px + 0.5) / safeDpr - hw;
      const edge = edgeOf(cx, cy, hw, hh, safeRadius, exponent);
      const rgba = sampleRimPixel(-edge.distance, edge.nx, edge.ny, mode, dark);
      if (rgba.a === 0) continue;
      const idx = (py * pxSize + px) * 4;
      pixels[idx] = rgba.r;
      pixels[idx + 1] = rgba.g;
      pixels[idx + 2] = rgba.b;
      pixels[idx + 3] = rgba.a;
    }
  }

  const imageData = ctx.createImageData(pxSize, pxSize);
  imageData.data.set(pixels);
  ctx.putImageData(imageData, 0, 0);

  const dataUrl = canvas.toDataURL("image/png");
  lruSet(tilePngCache, cacheKey, dataUrl);
  return dataUrl;
}

/**
 * 基于最小瓦片生成 SVG 9-Slice CSS background `url(...)`：
 * 四角 1:1 保持物理曲率无变形，四条直边通过 preserveAspectRatio="none" 无损拉伸。
 */
export function slicedRim(
  width: number,
  height: number,
  radius: number,
  exponent: 2 | 4,
  mode: GlassRimMode,
  dark: boolean,
): string | null {
  const w = Math.max(4, Math.round(width));
  const h = Math.max(4, Math.round(height));
  const safeRadius = Math.max(4, Math.min(Math.round(radius), Math.floor(Math.min(w, h) / 2), 48));
  const dpr = getSafeDensity();
  const band = safeRadius + RIM_BAND_PAD;
  const slice = Math.min(band, Math.floor(w / 2), Math.floor(h / 2));
  const tileCss = 2 * band + 2;

  const cacheKey = `${w}x${h}|${safeRadius}|${exponent}|${mode}|${dark ? 1 : 0}|${dpr.toFixed(2)}`;
  const cached = lruGet(slicedSvgCache, cacheKey);
  if (cached !== undefined) return cached;

  const tilePng = paintRim(safeRadius, exponent, mode, dark, dpr);
  if (!tilePng) return null;

  const midW = Math.max(0, w - 2 * slice);
  const midH = Math.max(0, h - 2 * slice);
  const rightTileX = tileCss - slice;
  const bottomTileY = tileCss - slice;

  const parts: string[] = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">`,
    `<defs><image id="t" width="${tileCss}" height="${tileCss}" href="${tilePng}" /></defs>`,
    // 四角 1:1 无变形裁切
    `<svg x="0" y="0" width="${slice}" height="${slice}" viewBox="0 0 ${slice} ${slice}" preserveAspectRatio="none"><use href="#t" /></svg>`,
    `<svg x="${w - slice}" y="0" width="${slice}" height="${slice}" viewBox="${rightTileX} 0 ${slice} ${slice}" preserveAspectRatio="none"><use href="#t" /></svg>`,
    `<svg x="0" y="${h - slice}" width="${slice}" height="${slice}" viewBox="0 ${bottomTileY} ${slice} ${slice}" preserveAspectRatio="none"><use href="#t" /></svg>`,
    `<svg x="${w - slice}" y="${h - slice}" width="${slice}" height="${slice}" viewBox="${rightTileX} ${bottomTileY} ${slice} ${slice}" preserveAspectRatio="none"><use href="#t" /></svg>`,
  ];

  // 上下左右直边 9-Slice 无损拉伸
  if (midW > 0) {
    parts.push(
      `<svg x="${slice}" y="0" width="${midW}" height="${slice}" viewBox="${band} 0 2 ${slice}" preserveAspectRatio="none"><use href="#t" /></svg>`,
      `<svg x="${slice}" y="${h - slice}" width="${midW}" height="${slice}" viewBox="${band} ${bottomTileY} 2 ${slice}" preserveAspectRatio="none"><use href="#t" /></svg>`,
    );
  }
  if (midH > 0) {
    parts.push(
      `<svg x="0" y="${slice}" width="${slice}" height="${midH}" viewBox="0 ${band} ${slice} 2" preserveAspectRatio="none"><use href="#t" /></svg>`,
      `<svg x="${w - slice}" y="${slice}" width="${slice}" height="${midH}" viewBox="${rightTileX} ${band} ${slice} 2" preserveAspectRatio="none"><use href="#t" /></svg>`,
    );
  }

  parts.push("</svg>");
  const svgStr = parts.join("");
  const cssUrl = `url("data:image/svg+xml;base64,${btoa(svgStr)}")`;
  lruSet(slicedSvgCache, cacheKey, cssUrl);
  return cssUrl;
}

// ============================================================
// Chromium 实时框缘斯涅尔折射滤镜（双纯灰度 P3 安全 + RGB 三路微色散）
// ============================================================

const SVG_NS = "http://www.w3.org/2000/svg";
const TRANSPARENT_1PX_PNG =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";

const displacementCache = new Map<string, string>();
const lensFilterRefs = new Map<string, number>();
const elementLensKey = new WeakMap<HTMLElement, string>();

let lensCounter = 0;
const keyToFilterId = new Map<string, string>();

function isChromiumBackdropSupported(): boolean {
  if (typeof navigator === "undefined") return false;
  const ua = navigator.userAgent;
  // 排除 Firefox 与非 Chromium 内核 Safari，仅在 Chromium 系启用 SVG backdrop-filter 折射
  return /Chrome|Chromium|Edg/i.test(ua) && !/Firefox/i.test(ua);
}

/**
 * 生成 P3 广色域安全的一维纯灰度置换图（R=G=B, Alpha=128 正交锁定）。
 */
function createAxisDisplacementPng(
  width: number,
  height: number,
  radius: number,
  exponent: 2 | 4,
  axis: "across" | "down",
): string {
  const w = Math.max(4, Math.round(width));
  const h = Math.max(4, Math.round(height));
  const safeR = Math.max(4, Math.min(Math.round(radius), Math.floor(Math.min(w, h) / 2), 48));
  const key = `${axis}|${w}x${h}|${safeR}|${exponent}`;

  const cached = lruGet(displacementCache, key);
  if (cached !== undefined) return cached;

  if (!hasCanvas2d()) {
    return TRANSPARENT_1PX_PNG;
  }

  // 在一半 CSS 尺寸栅格下计算足够平滑的折射向量场，降低 CPU 开销并保证无锯齿
  const scale = Math.min(1, Math.max(0.5, 220 / Math.max(w, h)));
  const gw = Math.max(8, Math.round(w * scale));
  const gh = Math.max(8, Math.round(h * scale));
  const canvas = document.createElement("canvas");
  canvas.width = gw;
  canvas.height = gh;
  const ctx = canvas.getContext("2d");
  if (!ctx) return TRANSPARENT_1PX_PNG;

  const imgData = ctx.createImageData(gw, gh);
  const data = imgData.data;
  const hw = w / 2;
  const hh = h / 2;
  const bezelWidth = Math.min(18, Math.max(8, safeR * 0.65));

  for (let py = 0; py < gh; py++) {
    const cy = ((py + 0.5) / gh) * h - hh;
    for (let px = 0; px < gw; px++) {
      const cx = ((px + 0.5) / gw) * w - hw;
      const edge = edgeOf(cx, cy, hw, hh, safeR, exponent);
      const depth = -edge.distance;

      let gray = 128;
      if (depth >= 0 && depth < bezelWidth) {
        const bezelIdx = Math.min(255, Math.max(0, Math.round((depth / bezelWidth) * 255)));
        const strength = BEZEL[bezelIdx] ?? 0;
        // 向内法线折偏，纯灰度 R=G=B 编码
        const dir = axis === "across" ? -edge.nx : -edge.ny;
        gray = clampByte(128 + dir * strength * 124);
      }

      const offset = (py * gw + px) * 4;
      data[offset] = gray;
      data[offset + 1] = gray;
      data[offset + 2] = gray;
      // Alpha 置 255 避免经过 SVG feColorMatrix 预乘变换时产生 0.5x 灰度偏移（R=G=B 纯灰保真 P3）
      data[offset + 3] = 255;
    }
  }

  ctx.putImageData(imgData, 0, 0);
  const url = canvas.toDataURL("image/png");
  lruSet(displacementCache, key, url);
  return url;
}

function createSvgElement<K extends keyof SVGElementTagNameMap>(
  tag: K,
  attrs: Record<string, string>,
): SVGElementTagNameMap[K] {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    node.setAttribute(k, v);
  }
  return node;
}

/**
 * 构建 Glisse 斯涅尔定律双灰度置换 + RGB 三通道微色散 `<filter>` 节点。
 * 供运行时挂载及单元测试验证 DOM 结构。
 */
export function buildBackdropLensFilter(
  id: string,
  width: number,
  height: number,
  radius: number,
  exponent: 2 | 4,
  dispersion = DEFAULT_DISPERSION,
): SVGFilterElement {
  const w = Math.max(4, Math.round(width));
  const h = Math.max(4, Math.round(height));
  const baseScale = Math.min(11, Math.max(5.5, radius * 0.48));
  const scales: readonly [number, number, number] = [
    baseScale * (1 + 0.2 * dispersion),
    baseScale * (1 + 0.1 * dispersion),
    baseScale * 1.0,
  ];

  const acrossUrl = createAxisDisplacementPng(w, h, radius, exponent, "across");
  const downUrl = createAxisDisplacementPng(w, h, radius, exponent, "down");

  const filter = createSvgElement("filter", {
    id,
    x: "0",
    y: "0",
    width: "100%",
    height: "100%",
    filterUnits: "objectBoundingBox",
    primitiveUnits: "userSpaceOnUse",
    "color-interpolation-filters": "sRGB",
  });

  // 1. 双纯灰度置换源（P3 安全）
  filter.appendChild(
    createSvgElement("feImage", {
      href: acrossUrl,
      x: "0",
      y: "0",
      width: String(w),
      height: String(h),
      preserveAspectRatio: "none",
      result: "vpAcross",
    }),
  );
  filter.appendChild(
    createSvgElement("feImage", {
      href: downUrl,
      x: "0",
      y: "0",
      width: String(w),
      height: String(h),
      preserveAspectRatio: "none",
      result: "vpDown",
    }),
  );

  // 将两张纯灰度图合成为双轴置换源（R=across, G=down，均保留 A=1 并用 screen 零溢出合并）
  filter.appendChild(
    createSvgElement("feColorMatrix", {
      in: "vpAcross",
      type: "matrix",
      values: "1 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 0 1",
      result: "vpAcrossR",
    }),
  );
  filter.appendChild(
    createSvgElement("feColorMatrix", {
      in: "vpDown",
      type: "matrix",
      values: "0 0 0 0 0  0 1 0 0 0  0 0 0 0 0  0 0 0 0 1",
      result: "vpDownG",
    }),
  );
  filter.appendChild(
    createSvgElement("feBlend", {
      in: "vpAcrossR",
      in2: "vpDownG",
      mode: "screen",
      result: "vpMap",
    }),
  );

  // 2. R/G/B 三路按 [1 + 0.2*d, 1 + 0.1*d, 1.0] 进行斯涅尔位移与通道分离（三路均保留原 Alpha，防止预乘归零染色）
  const channelMatrices = [
    "1 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 1 0",
    "0 0 0 0 0  0 1 0 0 0  0 0 0 0 0  0 0 0 1 0",
    "0 0 0 0 0  0 0 0 0 0  0 0 1 0 0  0 0 0 1 0",
  ];
  const results = ["vpChanR", "vpChanG", "vpChanB"];

  for (let c = 0; c < 3; c++) {
    const dispRes = `vpDisp${c}`;
    filter.appendChild(
      createSvgElement("feDisplacementMap", {
        in: "SourceGraphic",
        in2: "vpMap",
        scale: scales[c]!.toFixed(2),
        xChannelSelector: "R",
        yChannelSelector: "G",
        result: dispRes,
      }),
    );
    filter.appendChild(
      createSvgElement("feColorMatrix", {
        in: dispRes,
        type: "matrix",
        values: channelMatrices[c]!,
        result: results[c]!,
      }),
    );
  }

  // 3. 正交 RGB 通道使用 screen 无损合并（在互斥单色通道下严格等于 R + G + B 且不溢出 Alpha）
  filter.appendChild(
    createSvgElement("feBlend", {
      in: "vpChanR",
      in2: "vpChanG",
      mode: "screen",
      result: "vpChanRG",
    }),
  );
  filter.appendChild(
    createSvgElement("feBlend", {
      in: "vpChanRG",
      in2: "vpChanB",
      mode: "screen",
    }),
  );

  return filter;
}

function ensureGlisseDefs(): SVGDefsElement | null {
  if (typeof document === "undefined") return null;
  const existing = document.getElementById(GLISSE_SVG_DEFS_ID);
  if (existing instanceof SVGDefsElement) {
    return existing;
  }
  const svg = createSvgElement("svg", {
    width: "0",
    height: "0",
    "aria-hidden": "true",
    style:
      "position:fixed;left:-9999px;top:-9999px;width:0;height:0;pointer-events:none;overflow:hidden",
  });
  const defs = createSvgElement("defs", { id: GLISSE_SVG_DEFS_ID });
  svg.appendChild(defs);
  document.body.appendChild(svg);
  return defs;
}

function releaseElementLens(el: HTMLElement): void {
  const prevKey = elementLensKey.get(el);
  if (!prevKey) return;
  elementLensKey.delete(el);

  const count = (lensFilterRefs.get(prevKey) ?? 1) - 1;
  if (count <= 0) {
    lensFilterRefs.delete(prevKey);
    const id = keyToFilterId.get(prevKey);
    if (id && typeof document !== "undefined") {
      document.getElementById(id)?.remove();
    }
    keyToFilterId.delete(prevKey);
  } else {
    lensFilterRefs.set(prevKey, count);
  }
}

/**
 * 为面积 <= VAST (115,000 CSS px²) 的中小型玻璃框体挂载 Chromium 斯涅尔 SVG 折射滤镜；
 * 超出预算或非 Chromium 浏览器自动清理行内 `--vp-filter`，回退至纯 9-Slice + 校准磨砂。
 */
export function fitBackdropLens(
  el: HTMLElement,
  width: number,
  height: number,
  radius: number,
  exponent: 2 | 4,
): void {
  const w = Math.round(width);
  const h = Math.round(height);
  const area = w * h;

  if (
    !isChromiumBackdropSupported() ||
    !hasCanvas2d() ||
    isReducedTransparencyActive() ||
    isHighContrastActive() ||
    area <= 0 ||
    area > VAST
  ) {
    releaseElementLens(el);
    el.style.removeProperty("--vp-filter");
    return;
  }

  // 对宽高做 4px 量化复用，降低微调期滤镜重建频率
  const qw = Math.max(8, Math.round(w / 4) * 4);
  const qh = Math.max(8, Math.round(h / 4) * 4);
  const qr = Math.max(4, Math.round(radius));
  const key = `${qw}x${qh}|${qr}|${exponent}`;

  const currentKey = elementLensKey.get(el);
  if (currentKey === key) {
    return;
  }

  releaseElementLens(el);
  const defs = ensureGlisseDefs();
  if (!defs) return;

  let filterId = keyToFilterId.get(key);
  if (!filterId) {
    lensCounter += 1;
    filterId = `vp-glisse-lens-${lensCounter}`;
    keyToFilterId.set(key, filterId);
    const filterEl = buildBackdropLensFilter(filterId, qw, qh, qr, exponent);
    defs.appendChild(filterEl);
  }

  lensFilterRefs.set(key, (lensFilterRefs.get(key) ?? 0) + 1);
  elementLensKey.set(el, key);
  el.style.setProperty("--vp-filter", `url("#${filterId}") var(--vp-finish)`);
}

// ============================================================
// 全站自动接管与交互局部追光 Observer
// ============================================================

const GLASS_SELECTOR = [
  ".vp-glass-navbar",
  ".vp-search-shell",
  ".vp-glass-tray",
  ".vp-glass-card",
  ".vp-auth-island-left",
  ".vp-auth-island-right",
  "[data-vp-glass]",
].join(",");

/** 检测元素是否嵌套在父级玻璃 Backdrop Root 内，防止 Chromium 二次滤镜黑底预乘变灰。 */
export function isNestedInsideGlass(el: HTMLElement): boolean {
  return Boolean(el.parentElement?.closest(GLASS_SELECTOR));
}

const ALONG_CLASSES = ["vp-glass-navbar", "vp-search-shell"];

function resolveMode(el: HTMLElement): GlassRimMode {
  const explicit = el.getAttribute("data-vp-glass");
  if (explicit === "along") return "along";
  if (explicit === "diagonal") return "diagonal";
  for (const cls of ALONG_CLASSES) {
    if (el.classList.contains(cls)) return "along";
  }
  return "diagonal";
}

/**
 * 从元素计算样式 `corner-shape` 字符串解析超椭圆指数：
 * - `round` / `superellipse(1)` → `2`（纯正半圆弧，用于胶囊组件）
 * - `squircle` / `superellipse(2)` → `4`（超椭圆，用于 Bento 与主岛框体）
 * - 未识别或空值时按浏览器是否支持 squircle 兜底。
 */
export function parseCornerShapeExponent(
  rawCornerShape: string,
  supportsSquircle: boolean,
): 2 | 4 {
  const normalized = rawCornerShape.trim().toLowerCase();
  if (/\bround\b|superellipse\(\s*1(?:\.0+)?\s*\)/.test(normalized)) {
    return 2;
  }
  if (/\bsquircle\b|superellipse\(\s*2(?:\.0+)?\s*\)/.test(normalized)) {
    return 4;
  }
  return supportsSquircle ? 4 : 2;
}

function resolveExponent(el: HTMLElement): 2 | 4 {
  let supportsSquircle = false;
  if (typeof CSS !== "undefined" && typeof CSS.supports === "function") {
    try {
      supportsSquircle = CSS.supports("corner-shape", "squircle");
    } catch {
      supportsSquircle = false;
    }
  }
  const rawCornerShape = window.getComputedStyle(el).getPropertyValue("corner-shape") || "";
  return parseCornerShapeExponent(rawCornerShape, supportsSquircle);
}

function readBorderRadiusPx(el: HTMLElement): number {
  const style = window.getComputedStyle(el);
  const raw = Number.parseFloat(style.borderTopLeftRadius || "14");
  if (!Number.isFinite(raw) || raw <= 0) return 14;
  return raw;
}

function isHighContrastActive(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return false;
  }
  return window.matchMedia("(prefers-contrast: more)").matches;
}

function isReducedTransparencyActive(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return false;
  }
  return window.matchMedia("(prefers-reduced-transparency: reduce)").matches;
}

function isReducedMotionActive(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return false;
  }
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function isDarkTheme(): boolean {
  if (typeof document === "undefined") return false;
  return document.documentElement.classList.contains("dark");
}

/**
 * 清理单个玻璃框体上挂载的 9-Slice 棱边、斯涅尔滤镜与交互坐标变量。
 */
export function cleanupLiquidGlassElement(el: HTMLElement): void {
  el.removeAttribute("data-vp-rim");
  el.style.removeProperty("--vp-rim");
  el.style.removeProperty("--vp-rim-offset");
  el.style.removeProperty("--vp-filter");
  el.style.removeProperty("--vp-gx");
  el.style.removeProperty("--vp-gy");
  releaseElementLens(el);
}

/**
 * 计算并刷新单个玻璃框体的 9-Slice 水晶棱贴图与斯涅尔折射滤镜。
 */
export function applyLiquidGlassToElement(el: HTMLElement): void {
  if (!el.isConnected) return;
  if (!hasCanvas2d()) {
    if (isNestedInsideGlass(el)) {
      releaseElementLens(el);
      el.style.removeProperty("--vp-filter");
    }
    return;
  }
  if (isHighContrastActive()) {
    cleanupLiquidGlassElement(el);
    return;
  }

  const rect = el.getBoundingClientRect();
  if (rect.width < 8 || rect.height < 8) {
    cleanupLiquidGlassElement(el);
    return;
  }

  const mode = resolveMode(el);
  const exponent = resolveExponent(el);
  const radius = readBorderRadiusPx(el);
  const dark = isDarkTheme();

  const borderWidth = Number.parseFloat(window.getComputedStyle(el).borderTopWidth || "0") || 0;
  const rimUrl = slicedRim(rect.width, rect.height, radius, exponent, mode, dark);
  if (rimUrl) {
    el.setAttribute("data-vp-rim", mode);
    el.style.setProperty("--vp-rim", rimUrl);
    el.style.setProperty("--vp-rim-offset", borderWidth > 0 ? `-${borderWidth}px` : "0px");
  }

  if (isNestedInsideGlass(el)) {
    releaseElementLens(el);
    el.style.removeProperty("--vp-filter");
    return;
  }
  fitBackdropLens(el, rect.width, rect.height, radius, exponent);
}

/**
 * 启动全局玻璃框体自动接管器（`MutationObserver` + `ResizeObserver` + `.dark` 换肤 + `[data-vp-interactive]` 追光）。
 * 在 `jsdom` 等无 Canvas 环境下自动安全静默退出。
 */
export function installLiquidGlassAutoObserver(): () => void {
  if (typeof window === "undefined" || typeof document === "undefined" || !hasCanvas2d()) {
    return () => {};
  }

  const tracked = new Set<HTMLElement>();
  const interactiveListeners = new WeakMap<
    HTMLElement,
    { move: (e: PointerEvent) => void; leave: () => void }
  >();
  const dirtyQueue = new Set<HTMLElement>();
  let rafId = 0;

  const scheduleUpdate = (el: HTMLElement) => {
    dirtyQueue.add(el);
    if (rafId !== 0) return;
    rafId = window.requestAnimationFrame(() => {
      rafId = 0;
      const batch = Array.from(dirtyQueue);
      dirtyQueue.clear();
      for (const item of batch) {
        if (item.isConnected && tracked.has(item)) {
          applyLiquidGlassToElement(item);
        } else {
          cleanupLiquidGlassElement(item);
          tracked.delete(item);
        }
      }
    });
  };

  const resizeObserver =
    typeof ResizeObserver !== "undefined"
      ? new ResizeObserver((entries) => {
          for (const entry of entries) {
            if (entry.target instanceof HTMLElement) {
              scheduleUpdate(entry.target);
            }
          }
        })
      : null;

  const syncInteractiveBinding = (el: HTMLElement) => {
    const wantsInteractive = el.hasAttribute("data-vp-interactive") && !isReducedMotionActive();
    const bound = interactiveListeners.get(el);

    if (wantsInteractive && !bound) {
      const move = (e: PointerEvent) => {
        if (e.pointerType === "touch") return;
        const rect = el.getBoundingClientRect();
        el.style.setProperty("--vp-gx", `${(e.clientX - rect.left).toFixed(1)}px`);
        el.style.setProperty("--vp-gy", `${(e.clientY - rect.top).toFixed(1)}px`);
      };
      const leave = () => {
        el.style.removeProperty("--vp-gx");
        el.style.removeProperty("--vp-gy");
      };
      el.addEventListener("pointermove", move, { passive: true });
      el.addEventListener("pointerleave", leave, { passive: true });
      interactiveListeners.set(el, { move, leave });
    } else if (!wantsInteractive && bound) {
      el.removeEventListener("pointermove", bound.move);
      el.removeEventListener("pointerleave", bound.leave);
      interactiveListeners.delete(el);
      el.style.removeProperty("--vp-gx");
      el.style.removeProperty("--vp-gy");
    }
  };

  const trackElement = (el: HTMLElement) => {
    syncInteractiveBinding(el);
    if (!el.matches(GLASS_SELECTOR)) {
      if (tracked.has(el)) {
        tracked.delete(el);
        resizeObserver?.unobserve(el);
        cleanupLiquidGlassElement(el);
      }
      return;
    }

    if (!tracked.has(el)) {
      tracked.add(el);
      resizeObserver?.observe(el);
    }
    scheduleUpdate(el);
  };

  const scanRoot = (root: ParentNode) => {
    if (root instanceof HTMLElement) {
      if (root.matches(GLASS_SELECTOR) || root.hasAttribute("data-vp-interactive")) {
        trackElement(root);
      }
    }
    const candidates = root.querySelectorAll(`${GLASS_SELECTOR}, [data-vp-interactive]`);
    for (const node of candidates) {
      if (node instanceof HTMLElement) {
        trackElement(node);
      }
    }
  };

  const untrackSubtree = (root: ParentNode) => {
    if (root instanceof HTMLElement) {
      const bound = interactiveListeners.get(root);
      if (bound) {
        root.removeEventListener("pointermove", bound.move);
        root.removeEventListener("pointerleave", bound.leave);
        interactiveListeners.delete(root);
      }
      if (tracked.has(root)) {
        tracked.delete(root);
        resizeObserver?.unobserve(root);
        cleanupLiquidGlassElement(root);
      }
    }
    const descendants = root.querySelectorAll("[data-vp-rim], [data-vp-interactive]");
    for (const node of descendants) {
      if (node instanceof HTMLElement) {
        const bound = interactiveListeners.get(node);
        if (bound) {
          node.removeEventListener("pointermove", bound.move);
          node.removeEventListener("pointerleave", bound.leave);
          interactiveListeners.delete(node);
        }
        if (tracked.has(node)) {
          tracked.delete(node);
          resizeObserver?.unobserve(node);
          cleanupLiquidGlassElement(node);
        }
      }
    }
  };

  const refreshAllTracked = () => {
    for (const el of tracked) {
      syncInteractiveBinding(el);
      scheduleUpdate(el);
    }
  };

  // 初次扫描挂载
  scanRoot(document.body);

  // 监听 DOM 变化与动态属性切换（例如 OtpSixBoxInput 状态变化）
  const bodyObserver = new MutationObserver((mutations) => {
    for (const m of mutations) {
      if (m.type === "childList") {
        for (const added of m.addedNodes) {
          if (added instanceof HTMLElement) {
            scanRoot(added);
          }
        }
        for (const removed of m.removedNodes) {
          if (removed instanceof HTMLElement) {
            untrackSubtree(removed);
          }
        }
      } else if (m.type === "attributes" && m.target instanceof HTMLElement) {
        trackElement(m.target);
      }
    }
  });
  bodyObserver.observe(document.body, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ["class", "data-vp-glass", "data-vp-interactive"],
  });

  // 监听 .dark 主题切换，立即从 LRU 缓存换肤全部框体
  const themeObserver = new MutationObserver(() => {
    refreshAllTracked();
  });
  themeObserver.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["class"],
  });

  // 监听无障碍媒体查询变化
  const mediaQueries = [
    "(prefers-reduced-transparency: reduce)",
    "(prefers-contrast: more)",
    "(prefers-reduced-motion: reduce)",
  ].map((q) => window.matchMedia(q));
  const onMediaChange = () => refreshAllTracked();
  for (const mq of mediaQueries) {
    mq.addEventListener("change", onMediaChange);
  }

  return () => {
    if (rafId !== 0) {
      window.cancelAnimationFrame(rafId);
      rafId = 0;
    }
    bodyObserver.disconnect();
    themeObserver.disconnect();
    resizeObserver?.disconnect();
    for (const mq of mediaQueries) {
      mq.removeEventListener("change", onMediaChange);
    }
    for (const el of tracked) {
      const bound = interactiveListeners.get(el);
      if (bound) {
        el.removeEventListener("pointermove", bound.move);
        el.removeEventListener("pointerleave", bound.leave);
        interactiveListeners.delete(el);
      }
      cleanupLiquidGlassElement(el);
    }
    tracked.clear();
  };
}
