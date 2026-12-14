<script setup lang="ts">
import rosetteSealUrl from "@/assets/glass/verified-rosette-seal.webp";

withDefaults(
  defineProps<{
    size?: number;
  }>(),
  {
    size: 52,
  },
);
</script>

<template>
  <!-- 全息花瓣锯齿防伪圆章（Banana 高清透明 WebP 资产） -->
  <img
    :src="rosetteSealUrl"
    :width="size"
    :height="size"
    alt=""
    aria-hidden="true"
    class="shrink-0 object-contain select-none"
    :style="{ width: `${size}px`, height: `${size}px` }"
  />
</template>
