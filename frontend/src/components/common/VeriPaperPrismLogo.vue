<script setup lang="ts">
import prismLogoUrl from "@/assets/glass/veripaper-prism-logo.webp";

withDefaults(
  defineProps<{
    size?: number;
  }>(),
  {
    size: 28,
  },
);
</script>

<template>
  <!-- 六面体粉紫青绿 3D 水晶折射棱镜徽标（Banana 高清透明 WebP 资产） -->
  <img
    :src="prismLogoUrl"
    :width="size"
    :height="size"
    alt=""
    aria-hidden="true"
    class="shrink-0 object-contain select-none"
    :style="{ width: `${size}px`, height: `${size}px` }"
  />
</template>
