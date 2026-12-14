<script setup lang="ts">
// 24 齿波浪花瓣外缘 SVG 路径（围绕 (32, 32) 生成半径 27.5 ± 2.2 的全息防伪锯齿花边）
const ROSETTE_PATH = (() => {
  const cx = 32;
  const cy = 32;
  const lobes = 24;
  const rOuter = 29.2;
  const rInner = 25.4;
  const parts: string[] = [];
  for (let i = 0; i < lobes; i++) {
    const a0 = (i / lobes) * Math.PI * 2;
    const aMid = ((i + 0.5) / lobes) * Math.PI * 2;
    const a1 = ((i + 1) / lobes) * Math.PI * 2;
    const x0 = cx + rInner * Math.cos(a0);
    const y0 = cy + rInner * Math.sin(a0);
    const xm = cx + rOuter * Math.cos(aMid);
    const ym = cy + rOuter * Math.sin(aMid);
    const x1 = cx + rInner * Math.cos(a1);
    const y1 = cy + rInner * Math.sin(a1);
    if (i === 0) {
      parts.push(`M ${x0.toFixed(2)} ${y0.toFixed(2)}`);
    }
    parts.push(`Q ${xm.toFixed(2)} ${ym.toFixed(2)} ${x1.toFixed(2)} ${y1.toFixed(2)}`);
  }
  return `${parts.join(" ")} Z`;
})();
</script>

<template>
  <!-- 花瓣锯齿全息防伪圆章（外圈 24 齿波浪花边 + 双环文字 + 中心核验对勾） -->
  <svg class="size-12 shrink-0 select-none" viewBox="0 0 64 64" fill="none" aria-hidden="true">
    <defs>
      <linearGradient id="rosetteEdgeGrad" x1="6" y1="6" x2="58" y2="58" gradientUnits="userSpaceOnUse">
        <stop offset="0%" stop-color="#818CF8" stop-opacity="0.85" />
        <stop offset="50%" stop-color="#38BDF8" stop-opacity="0.85" />
        <stop offset="100%" stop-color="#34D399" stop-opacity="0.85" />
      </linearGradient>
    </defs>

    <!-- 24 齿全息波浪花瓣外轮廓 -->
    <path
      :d="ROSETTE_PATH"
      class="fill-blue-500/10 dark:fill-cyan-400/12"
      stroke="url(#rosetteEdgeGrad)"
      stroke-width="1.35"
      stroke-linejoin="round"
    />
    <circle
      cx="32"
      cy="32"
      r="22"
      class="fill-white/85 stroke-indigo-300/80 dark:fill-slate-900/85 dark:stroke-cyan-400/45"
      stroke-width="1.2"
    />
    <circle cx="32" cy="32" r="13.5" class="fill-gradient-seal stroke-teal-400/70" stroke-width="1" />
    <path
      d="M26.5 32.2l3.6 3.6 7.6-7.8"
      stroke="#0EA5E9"
      stroke-width="2.4"
      stroke-linecap="round"
      stroke-linejoin="round"
    />
    <text
      x="32"
      y="15.5"
      text-anchor="middle"
      class="fill-slate-600 dark:fill-slate-300 font-bold"
      font-size="4.6"
      letter-spacing="0.7"
    >
      VERIPAPER
    </text>
    <text
      x="32"
      y="51.5"
      text-anchor="middle"
      class="fill-emerald-700 dark:fill-emerald-300 font-bold"
      font-size="4.3"
      letter-spacing="0.5"
    >
      98.6% VERIFIED
    </text>
  </svg>
</template>

<style scoped>
/* 补齐内圈水蓝微光填充，避免 SVG 默认黑色回退 */
.fill-gradient-seal {
  fill: rgba(186, 230, 253, 0.42);
}

:global(.dark) .fill-gradient-seal {
  fill: rgba(56, 189, 248, 0.16);
}
</style>
