<script setup lang="ts">
withDefaults(
  defineProps<{
    size?: number;
  }>(),
  {
    size: 26,
  },
);
</script>

<template>
  <!-- 六面体粉紫青绿水晶棱镜徽标（含中心留白六边形晶核） -->
  <svg
    :width="size"
    :height="size"
    viewBox="0 0 36 36"
    fill="none"
    class="shrink-0 select-none drop-shadow-[0_2px_6px_rgba(99,102,241,0.25)]"
    aria-hidden="true"
  >
    <defs>
      <linearGradient id="vpPrismTop" x1="8" y1="2" x2="29" y2="14" gradientUnits="userSpaceOnUse">
        <stop offset="0%" stop-color="#A855F7" />
        <stop offset="55%" stop-color="#EC4899" />
        <stop offset="100%" stop-color="#FB7185" />
      </linearGradient>
      <linearGradient id="vpPrismLeft" x1="4" y1="9" x2="18" y2="33" gradientUnits="userSpaceOnUse">
        <stop offset="0%" stop-color="#6366F1" />
        <stop offset="55%" stop-color="#3B82F6" />
        <stop offset="100%" stop-color="#0EA5E9" />
      </linearGradient>
      <linearGradient id="vpPrismRight" x1="18" y1="15" x2="32" y2="29" gradientUnits="userSpaceOnUse">
        <stop offset="0%" stop-color="#38BDF8" />
        <stop offset="55%" stop-color="#2DD4BF" />
        <stop offset="100%" stop-color="#34D399" />
      </linearGradient>
      <linearGradient id="vpPrismEdge" x1="5" y1="3" x2="31" y2="33" gradientUnits="userSpaceOnUse">
        <stop offset="0%" stop-color="#FFFFFF" stop-opacity="0.92" />
        <stop offset="100%" stop-color="#93C5FD" stop-opacity="0.7" />
      </linearGradient>
    </defs>

    <!-- 顶部粉紫切面 -->
    <polygon points="18,2.5 31.5,10.2 24.5,14.2 18,10.5 11.5,14.2 4.5,10.2" fill="url(#vpPrismTop)" />
    <!-- 左侧靛蓝切面 -->
    <polygon points="4.5,10.2 11.5,14.2 11.5,21.8 18,25.5 18,33.5 4.5,25.8" fill="url(#vpPrismLeft)" />
    <!-- 右侧青绿切面 -->
    <polygon points="31.5,10.2 31.5,25.8 18,33.5 18,25.5 24.5,21.8 24.5,14.2" fill="url(#vpPrismRight)" />

    <!-- 晶体切面高光棱线 -->
    <path
      d="M18 2.5L31.5 10.2V25.8L18 33.5L4.5 25.8V10.2L18 2.5Z"
      stroke="url(#vpPrismEdge)"
      stroke-width="1"
      stroke-linejoin="round"
    />
    <path
      d="M18 2.5V10.5M4.5 10.2L11.5 14.2M31.5 10.2L24.5 14.2M18 25.5V33.5M4.5 25.8L11.5 21.8M31.5 25.8L24.5 21.8"
      stroke="#FFFFFF"
      stroke-opacity="0.45"
      stroke-width="0.9"
    />

    <!-- 中心留白六边形晶核 -->
    <polygon
      points="18,10.5 24.5,14.2 24.5,21.8 18,25.5 11.5,21.8 11.5,14.2"
      fill="#FFFFFF"
      fill-opacity="0.95"
      stroke="#E2E8F0"
      stroke-width="0.7"
    />
  </svg>
</template>
