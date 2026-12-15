<script setup lang="ts">
/**
 * 科研指挥台六大工作流 22×22 精工双细节学术矢量图标：
 * 主轮廓 stroke-width="1.65" + 内部细节纹理 stroke-width="1.35" opacity="0.65"。
 */
import type { CommandHubTileId } from "@/config/workflow-presets";

defineProps<{
  tileId: CommandHubTileId;
}>();
</script>

<template>
  <svg
    width="22"
    height="22"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    stroke-linecap="round"
    stroke-linejoin="round"
    class="size-[22px] shrink-0 text-slate-700 dark:text-slate-200"
    aria-hidden="true"
  >
    <!-- 1. 文献综述：摊开双页精装典籍 + 中缝弧形书脊 + 左右书页各两条横纹 -->
    <template v-if="tileId === 'literature_review'">
      <path
        d="M2.5 5.5C2.5 4.67 3.17 4 4 4H9.2C10.75 4 12 5.25 12 6.8V19.5C11.15 18.75 10.05 18.35 8.85 18.35H4C3.17 18.35 2.5 17.68 2.5 16.85V5.5Z"
        stroke-width="1.65"
      />
      <path
        d="M21.5 5.5C21.5 4.67 20.83 4 20 4H14.8C13.25 4 12 5.25 12 6.8V19.5C12.85 18.75 13.95 18.35 15.15 18.35H20C20.83 18.35 21.5 17.68 21.5 16.85V5.5Z"
        stroke-width="1.65"
      />
      <path d="M5.5 8.5H9.2M5.5 12H8.8" stroke-width="1.35" opacity="0.65" />
      <path d="M14.8 8.5H18.5M15.2 12H18.5" stroke-width="1.35" opacity="0.65" />
    </template>

    <!-- 2. 研究空白：外圈缺口双同心靶环 + 右上斜射入靶心的带尾羽箭矢 -->
    <template v-else-if="tileId === 'research_gaps'">
      <path d="M20.5 12A8.5 8.5 0 1 1 12 3.5" stroke-width="1.65" />
      <path d="M16.8 12A4.8 4.8 0 1 1 12 7.2" stroke-width="1.35" opacity="0.65" />
      <circle cx="12" cy="12" r="1.35" fill="currentColor" stroke="none" />
      <path d="M19.8 4.2L12.9 11.1" stroke-width="1.65" />
      <path d="M17.2 4.2H19.8V6.8" stroke-width="1.35" opacity="0.65" />
    </template>

    <!-- 3. 引文核验：圆润八瓣波浪学术火漆核验章外廓 + 中心精准对勾 -->
    <template v-else-if="tileId === 'verify_citations'">
      <path
        d="M12 2.4L14.3 4.2L17.2 3.8L18.4 6.5L21 7.8L20.4 10.7L22 13.1L20 15.3L20.3 18.2L17.6 19.3L16.2 21.8L13.3 21.1L10.8 22.5L8.7 20.4L5.8 20.6L4.8 17.9L2.4 16.4L3.2 13.6L1.8 11.1L3.9 9L3.7 6.1L6.4 5.1L7.9 2.6L10.7 3.4L12 2.4Z"
        stroke-width="1.65"
      />
      <circle cx="12" cy="12.2" r="5.6" stroke-width="1.35" opacity="0.65" />
      <path d="M9.4 12.4L11.3 14.3L15.1 10.3" stroke-width="1.65" />
    </template>

    <!-- 4. 引文滚雪球：左一主种子圆节点向右分叉有向连线至上下两枚圆节点（节点带微核） -->
    <template v-else-if="tileId === 'citation_snowballing'">
      <circle cx="5.5" cy="12" r="2.7" stroke-width="1.65" />
      <circle cx="5.5" cy="12" r="0.9" fill="currentColor" stroke="none" opacity="0.65" />
      <circle cx="18.2" cy="6.2" r="2.5" stroke-width="1.65" />
      <circle cx="18.2" cy="6.2" r="0.85" fill="currentColor" stroke="none" opacity="0.65" />
      <circle cx="18.2" cy="17.8" r="2.5" stroke-width="1.65" />
      <circle cx="18.2" cy="17.8" r="0.85" fill="currentColor" stroke="none" opacity="0.65" />
      <path d="M8.1 10.8C10.8 9.6 12.2 6.8 15.5 6.4" stroke-width="1.35" opacity="0.65" />
      <path d="M8.1 13.2C10.8 14.4 12.2 17.2 15.5 17.6" stroke-width="1.35" opacity="0.65" />
    </template>

    <!-- 5. 开题报告：右上折角学术卷宗外框 + 中心五角星徽标 + 底部摘要横线 -->
    <template v-else-if="tileId === 'thesis_proposal'">
      <path
        d="M5.5 3.5H14.5L18.5 7.5V19C18.5 19.83 17.83 20.5 17 20.5H5.5C4.67 20.5 4 19.83 4 19V5C4 4.17 4.67 3.5 5.5 3.5Z"
        stroke-width="1.65"
      />
      <path d="M14.2 3.5V7.8H18.5" stroke-width="1.35" opacity="0.65" />
      <path
        d="M11.25 9.1L12.15 10.9L14.1 11.18L12.68 12.55L13.02 14.5L11.25 13.56L9.48 14.5L9.82 12.55L8.4 11.18L10.35 10.9L11.25 9.1Z"
        stroke-width="1.35"
        opacity="0.65"
      />
      <path d="M7.5 17.2H15" stroke-width="1.35" opacity="0.65" />
    </template>

    <!-- 6. 外文精译：精密经纬网格球体（外圆 + 椭圆子午线 + 赤道/回归线） -->
    <template v-else>
      <circle cx="12" cy="12" r="8.8" stroke-width="1.65" />
      <ellipse cx="12" cy="12" rx="4.1" ry="8.8" stroke-width="1.35" opacity="0.65" />
      <path d="M3.5 12H20.5" stroke-width="1.35" opacity="0.65" />
      <path d="M4.9 7.8C7.2 8.7 16.8 8.7 19.1 7.8" stroke-width="1.35" opacity="0.65" />
      <path d="M4.9 16.2C7.2 15.3 16.8 15.3 19.1 16.2" stroke-width="1.35" opacity="0.65" />
    </template>
  </svg>
</template>
