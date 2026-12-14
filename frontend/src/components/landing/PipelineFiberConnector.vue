<script setup lang="ts">
import docFiberUrl from "@/assets/glass/pipeline-doc-fiber.webp";
</script>

<template>
  <!-- 悬浮立体微缩文档 + 交叉发光光纤流线（Banana 高清透明 WebP 资产） -->
  <div class="relative flex h-14 w-12 shrink-0 items-center justify-center select-none" aria-hidden="true">
    <img
      :src="docFiberUrl"
      width="48"
      height="40"
      alt=""
      class="h-11 w-12 object-contain select-none dark:brightness-85 dark:contrast-105"
    />
  </div>
</template>
