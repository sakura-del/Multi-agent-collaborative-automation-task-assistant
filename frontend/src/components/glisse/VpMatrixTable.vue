<script lang="ts">
/** 矩阵列定义 */
export interface VpMatrixColumn {
  /** 列唯一键 */
  key: string;
  /** 单行表头显示文案 */
  label: string;
  /** 可选说明，仅写入原生 title 属性，严禁渲染第二行截断副标 */
  tooltip?: string;
  /** 列宽样式类 */
  widthClass?: string;
  /** 对齐方式 */
  align?: "left" | "right" | "center";
  /** 是否作为吸顶左侧固定列 */
  stickyLeft?: boolean;
}

/** 学术抽取矩阵配套样式类常量 */
export const VP_MATRIX_CLASSES = {
  /** 吸顶固定首列单元格（100% 不透明实底 + 禁用 backdrop-filter） */
  stickyCol: "vp-glisse-sticky-col z-10",
  /** 矩阵激活单元格冰蓝双层聚焦框 */
  cellActive: "vp-glisse-cell-active",
  /** 全文溯源低饱和鼠尾草青灰字 */
  provenanceFull: "text-[var(--vp-glisse-provenance-full)]",
  /** 仅摘要溯源低饱和暖褐灰字 */
  provenanceAbstract: "text-[var(--vp-glisse-provenance-abs)]",
} as const;

const ALIGN_CLASS_MAP: Record<"left" | "right" | "center", string> = {
  left: "text-left",
  right: "text-right",
  center: "text-center",
};
</script>

<script setup lang="ts">
import { cn } from "@/lib/utils";

/**
 * 单行不透明吸顶表头 + 冰蓝聚焦格学术矩阵母组件。
 *
 * 表头 `<th>` 严格单行（`h-10 max-h-[42px] whitespace-nowrap`）且底色
 * 使用 100% 不透明的 `--vp-glisse-sticky-bg`，零 `backdrop-blur`；
 * 全表数值自动开启 `tabular-nums`。
 */
const props = withDefaults(
  defineProps<{
    /** 矩阵列配置 */
    columns: readonly VpMatrixColumn[];
    /** 是否启用表头纵向吸顶（默认 true） */
    stickyHeader?: boolean;
    /** table 节点 data-test 钩子 */
    tableTestId?: string;
    /** 滚动容器 data-test 钩子 */
    scrollTestId?: string;
    /** 首个表头 th 的 data-test 钩子 */
    firstHeaderTestId?: string;
  }>(),
  {
    stickyHeader: true,
    tableTestId: undefined,
    scrollTestId: undefined,
    firstHeaderTestId: undefined,
  },
);
</script>

<template>
  <div
    :data-test="props.scrollTestId"
    class="relative min-h-0 w-full overflow-auto"
  >
    <table
      :data-test="props.tableTestId"
      class="w-full border-separate border-spacing-0 text-left text-[12.5px] tabular-nums"
    >
      <thead>
        <tr>
          <th
            v-for="(col, index) in props.columns"
            :key="col.key"
            scope="col"
            :title="col.tooltip"
            :data-test="index === 0 ? props.firstHeaderTestId : undefined"
            :class="
              cn(
                'h-10 max-h-[42px] border-b border-[var(--vp-glisse-hairline)] bg-[var(--vp-glisse-sticky-bg)] px-3.5 text-[11.5px] font-semibold tracking-tight whitespace-nowrap text-[var(--vp-glisse-text-secondary)]',
                ALIGN_CLASS_MAP[col.align ?? 'left'],
                props.stickyHeader && 'sticky top-0 z-20',
                col.stickyLeft && 'sticky left-0 z-30',
                col.widthClass,
              )
            "
          >
            <span class="inline-block max-w-full truncate align-middle">
              {{ col.label }}
            </span>
          </th>
        </tr>
      </thead>
      <tbody>
        <slot />
      </tbody>
    </table>
  </div>
</template>
