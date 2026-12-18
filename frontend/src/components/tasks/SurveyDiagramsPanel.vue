<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { Copy, Download, Maximize2, RefreshCw, TriangleAlert, X } from "lucide-vue-next";

import { taskApi, type SurveyDiagramItem } from "@/api/tasks";
import { Button } from "@/components/ui/button";
import { MotionDialog } from "@/components/ui/dialog";
import { useTheme } from "@/composables/useTheme";
import { toastError, toastSuccess } from "@/lib/toast";

/**
 * 声明式综述配图面板（Issue #106 Phase 2）。
 *
 * 后端只返回确定性数据（chart_data / 合法 Mermaid 文本），**零代码沙箱**；
 * 本组件负责把它们渲染成 SVG（时间轴、证据热力图）或 Mermaid（分类树），
 * 并支持导出 PNG 与复制 Mermaid 源码。
 */
const props = defineProps<{
  taskId: string;
  /** 测试钩子：跳过 Mermaid 动态渲染（避免 E2E 等 mermaid 资源）。 */
  disableMermaid?: boolean;
}>();

type MermaidModule = typeof import("mermaid").default;

/** 分类树渲染最多尝试次数（首次 + 一次重试，覆盖动态 chunk 偶发加载失败）。 */
const TAXONOMY_RENDER_ATTEMPTS = 2;
const TAXONOMY_RENDER_RETRY_DELAY_MS = 250;
let mermaidLoader: Promise<MermaidModule> | null = null;

/**
 * 动态加载 mermaid 模块（体积较大，按需加载）。
 *
 * 失败时清掉缓存的 rejected promise，否则一次网络抖动会让后续重试永远失败。
 */
function loadMermaid(): Promise<MermaidModule> {
  if (!mermaidLoader) {
    mermaidLoader = import("mermaid")
      .then((module) => module.default)
      .catch((caught: unknown) => {
        mermaidLoader = null;
        throw caught;
      });
  }
  return mermaidLoader;
}

function renderErrorMessage(caught: unknown, fallback: string): string {
  const message = caught instanceof Error ? caught.message : String(caught ?? "");
  const normalized = message.replace(/\s+/g, " ").trim();
  return normalized.length > 160 ? `${normalized.slice(0, 159)}…` : normalized || fallback;
}

interface TimelineItem {
  label: string;
  ref_id: string;
  year: number;
}

interface TimelineBucket {
  year: number;
  count: number;
  items: TimelineItem[];
}

interface TimelineData {
  available?: boolean;
  total?: number;
  min_year?: number | null;
  max_year?: number | null;
  buckets?: TimelineBucket[];
}

interface HeatmapCell {
  question_index: number;
  bucket: string;
  count: number;
  claim_ids?: string[];
  summary?: string;
}

interface HeatmapData {
  available?: boolean;
  questions?: string[];
  buckets?: string[];
  bucket_labels?: Record<string, string>;
  cells?: HeatmapCell[];
  empty_hint?: string;
}

const { isDark } = useTheme();
const { t, locale } = useI18n();
const loading = ref(true);
const error = ref<string | null>(null);
const diagrams = ref<SurveyDiagramItem[]>([]);
const taxonomySvg = ref<string | null>(null);
const taxonomyRenderFailed = ref(false);
const taxonomyRenderError = ref<string | null>(null);
let loadSeq = 0;
let mermaidSeq = 0;

const timeline = computed(
  () => diagrams.value.find((item) => item.kind === "timeline") ?? null,
);
const heatmap = computed(
  () => diagrams.value.find((item) => item.kind === "evidence_heatmap") ?? null,
);
const taxonomy = computed(
  () => diagrams.value.find((item) => item.kind === "taxonomy_mermaid") ?? null,
);

const timelineData = computed<TimelineData>(
  () => (timeline.value?.chart_data ?? {}) as TimelineData,
);
const heatmapData = computed<HeatmapData>(
  () => (heatmap.value?.chart_data ?? {}) as HeatmapData,
);

const timelineSvg = computed(() => buildTimelineSvg(timelineData.value, isDark.value));
const heatmapSvg = computed(() => buildHeatmapSvg(heatmapData.value, isDark.value));
const exportTimelineSvg = computed(() => buildTimelineSvg(timelineData.value, false));
const exportHeatmapSvg = computed(() => buildHeatmapSvg(heatmapData.value, false));

// 禁用按钮的提示必须说清「为什么不能点」：无数据 ≠ 渲染失败（Issue #190）。
const timelineEmptyHint = computed(() => t("tasks.diagrams.timelineEmptyHint"));
const heatmapEmptyHint = computed(
  () => heatmapData.value.empty_hint || t("tasks.diagrams.heatmapEmptyHint"),
);
const taxonomyActionHint = computed(() => {
  if (taxonomySvg.value) return undefined;
  if (!taxonomy.value?.mermaid_code) return t("tasks.diagrams.taxonomyEmptyHint");
  return taxonomyRenderFailed.value
    ? t("tasks.diagrams.taxonomyFailedHint")
    : t("tasks.diagrams.taxonomyRenderingHint");
});

type DiagramKind = "timeline" | "heatmap" | "taxonomy";

/** 放大查看的图种；null 表示弹窗关闭。 */
const zoomKind = ref<DiagramKind | null>(null);
const zoomTitle = computed(() =>
  zoomKind.value ? t(`tasks.diagrams.titles.${zoomKind.value}`) : "",
);
const zoomSvg = computed(() => {
  switch (zoomKind.value) {
    case "timeline":
      return timelineSvg.value;
    case "heatmap":
      return heatmapSvg.value;
    case "taxonomy":
      return taxonomySvg.value ?? "";
    default:
      return "";
  }
});

const BUCKET_FILL: Record<string, string> = {
  strong: "#0F4C3A",
  weak_or_caveat: "#B45309",
  conflicting: "#B91C1C",
  gap: "#CBD5E1",
};
const BUCKET_TEXT: Record<string, string> = {
  strong: "#FFFFFF",
  weak_or_caveat: "#FFFFFF",
  conflicting: "#FFFFFF",
  gap: "#334155",
};

function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function truncate(value: string, limit: number): string {
  return value.length <= limit ? value : `${value.slice(0, limit - 1)}…`;
}

/** 热力图标签列宽（px）：给研究问题留出换行空间，不再 22 字硬截断。 */
const HEATMAP_LABEL_WIDTH = 250;
/** 热力图单元格宽（px）：四列合计不超过宽幅卡片内容宽，默认不出现横向滚动。 */
const HEATMAP_CELL_WIDTH = 120;
const HEATMAP_LABEL_MAX_LINES = 4;
/** 每行可容纳的半角字符数（中文字符按 2 计）。 */
const HEATMAP_LABEL_LINE_UNITS = 36;

function labelUnits(char: string): number {
  return /[\u2e80-\u9fff\uf900-\ufaff\uff00-\uffef]/.test(char) ? 2 : 1;
}

/**
 * 把长文本按词（英文）/ 字符（中文）折成多行，供 SVG `<tspan>` 渲染。
 *
 * 目的：避免热力图行标签被硬截断成「What are the primary …」。
 * 超过 `maxLines` 时最后一行以省略号收尾；完整文本另由 `<title>` 提供悬停提示。
 */
function wrapLabel(value: string, maxUnits: number, maxLines: number): string[] {
  const text = value.replace(/\s+/g, " ").trim();
  if (!text) {
    return [""];
  }
  const lines: string[] = [];
  let current = "";
  let currentUnits = 0;

  const pushCurrent = () => {
    if (current) {
      lines.push(current);
      current = "";
      currentUnits = 0;
    }
  };

  for (const token of text.split(" ")) {
    const tokenUnits = Array.from(token).reduce((sum, char) => sum + labelUnits(char), 0);
    const withSpace = current ? 1 : 0;
    if (currentUnits + withSpace + tokenUnits <= maxUnits) {
      current = current ? `${current} ${token}` : token;
      currentUnits += withSpace + tokenUnits;
      continue;
    }
    pushCurrent();
    if (tokenUnits <= maxUnits) {
      current = token;
      currentUnits = tokenUnits;
      continue;
    }
    // 单个词本身超宽（如无空格的中文长句）：按字符硬折。
    let chunk = "";
    let chunkUnits = 0;
    for (const char of Array.from(token)) {
      const charUnits = labelUnits(char);
      if (chunkUnits + charUnits > maxUnits) {
        lines.push(chunk);
        chunk = "";
        chunkUnits = 0;
      }
      chunk += char;
      chunkUnits += charUnits;
    }
    current = chunk;
    currentUnits = chunkUnits;
  }
  pushCurrent();
  if (lines.length <= maxLines) {
    return lines;
  }
  const kept = lines.slice(0, maxLines);
  kept[maxLines - 1] = `${kept[maxLines - 1].trimEnd()}…`;
  return kept;
}

function buildTimelineSvg(data: TimelineData, dark = false): string {
  const buckets = data.buckets ?? [];
  if (!data.available || buckets.length === 0) {
    return "";
  }
  const bg = dark ? "#0F172A" : "#FFFFFF";
  const titleColor = dark ? "#F8FAFC" : "#111827";
  const metaColor = dark ? "#94A3B8" : "#64748B";
  const lineColor = dark ? "#334155" : "#CBD5E1";
  const accentColor = dark ? "#34D399" : "#0F4C3A";
  const countColor = dark ? "#E2E8F0" : "#334155";
  const itemColor = dark ? "#CBD5E1" : "#475569";
  const rowHeight = 58;
  // 760px 可在 840px 宽幅面板内 1:1 展示；窄屏仍保留横向滚动。
  const width = 760;
  const top = 52;
  const height = top + buckets.length * rowHeight + 16;
  const timelineTitle = t("tasks.diagrams.titles.timeline");
  const timelineMeta = t("tasks.diagrams.timelineMeta", {
    total: data.total ?? 0,
    min: data.min_year ?? "—",
    max: data.max_year ?? "—",
  });
  const itemSep = locale.value === "en" ? "; " : "；";
  const parts: string[] = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-label="${escapeXml(timelineTitle)}">`,
    `<rect width="${width}" height="${height}" fill="${bg}"/>`,
    `<text x="24" y="30" font-family="Arial, 'Microsoft YaHei', sans-serif" font-size="18" font-weight="700" fill="${titleColor}">${escapeXml(timelineTitle)}</text>`,
    `<text x="24" y="48" font-family="Arial, 'Microsoft YaHei', sans-serif" font-size="11" fill="${metaColor}">${escapeXml(timelineMeta)}</text>`,
    `<line x1="112" y1="${top - 6}" x2="112" y2="${height - 16}" stroke="${lineColor}" stroke-width="2"/>`,
  ];
  buckets.forEach((bucket, index) => {
    const y = top + index * rowHeight;
    parts.push(
      `<circle cx="112" cy="${y + 18}" r="7" fill="${accentColor}"/>`,
      `<text x="24" y="${y + 23}" font-family="Arial, 'Microsoft YaHei', sans-serif" font-size="16" font-weight="700" fill="${accentColor}">${bucket.year}</text>`,
      `<text x="140" y="${y + 23}" font-family="Arial, 'Microsoft YaHei', sans-serif" font-size="12" fill="${countColor}">${escapeXml(t("tasks.diagrams.timelineBucketCount", { count: bucket.count }))}</text>`,
    );
    const labels = bucket.items
      .slice(0, 2)
      .map((item) => truncate(item.label, 40))
      .join(itemSep);
    if (labels) {
      parts.push(
        `<text x="190" y="${y + 23}" font-family="Arial, 'Microsoft YaHei', sans-serif" font-size="12" fill="${itemColor}">${escapeXml(labels)}</text>`,
      );
    }
  });
  parts.push("</svg>");
  return parts.join("");
}

function buildHeatmapSvg(data: HeatmapData, dark = false): string {
  const questions = data.questions ?? [];
  const buckets = data.buckets ?? [];
  if (!data.available || questions.length === 0 || buckets.length === 0) {
    return "";
  }
  const bg = dark ? "#0F172A" : "#FFFFFF";
  const titleColor = dark ? "#F8FAFC" : "#111827";
  const labelColor = dark ? "#CBD5E1" : "#334155";
  const emptyFill = dark ? "#1E293B" : "#F1F5F9";
  const emptyText = dark ? "#64748B" : "#94A3B8";
  const emptyStroke = dark ? "#334155" : "#E2E8F0";
  const headerHeight = 46;
  const labelRows = questions.map((question) => ({
    question,
    lines: wrapLabel(question, HEATMAP_LABEL_LINE_UNITS, HEATMAP_LABEL_MAX_LINES),
  }));
  const maxLines = Math.max(1, ...labelRows.map((row) => row.lines.length));
  const rowHeight = maxLines >= 4 ? 70 : maxLines === 3 ? 62 : maxLines === 2 ? 56 : 54;
  const width = HEATMAP_LABEL_WIDTH + buckets.length * HEATMAP_CELL_WIDTH + 24;
  const height = headerHeight + questions.length * rowHeight + 20;
  const second = new Map<string, HeatmapCell>();
  for (const cell of data.cells ?? []) {
    second.set(`${cell.question_index}:${cell.bucket}`, cell);
  }
  const labels = data.bucket_labels ?? {};
  const heatmapTitle = t("tasks.diagrams.titles.heatmap");
  const parts: string[] = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-label="${escapeXml(heatmapTitle)}">`,
    `<rect width="${width}" height="${height}" fill="${bg}"/>`,
    `<text x="24" y="28" font-family="Arial, 'Microsoft YaHei', sans-serif" font-size="18" font-weight="700" fill="${titleColor}">${escapeXml(heatmapTitle)}</text>`,
  ];
  buckets.forEach((bucket, index) => {
    const x = 24 + HEATMAP_LABEL_WIDTH + index * HEATMAP_CELL_WIDTH;
    parts.push(
      `<text x="${x + 8}" y="${headerHeight - 10}" font-family="Arial, 'Microsoft YaHei', sans-serif" font-size="12" font-weight="700" fill="${labelColor}">${escapeXml(labels[bucket] ?? bucket)}</text>`,
    );
  });
  labelRows.forEach(({ question, lines }, row) => {
    const y = headerHeight + row * rowHeight;
    const lineHeight = 15;
    const firstBaseline = y + rowHeight / 2 - ((lines.length - 1) * lineHeight) / 2 + 4;
    const tspans = lines
      .map(
        (line, index) =>
          `<tspan x="24" dy="${index === 0 ? 0 : lineHeight}">${escapeXml(line)}</tspan>`,
      )
      .join("");
    parts.push(
      `<text y="${firstBaseline}" font-family="Arial, 'Microsoft YaHei', sans-serif" font-size="12" fill="${labelColor}"><title>${escapeXml(question)}</title>${tspans}</text>`,
    );
    buckets.forEach((bucket, column) => {
      const cell = second.get(`${row}:${bucket}`);
      const count = cell?.count ?? 0;
      const x = 24 + HEATMAP_LABEL_WIDTH + column * HEATMAP_CELL_WIDTH;
      const fill = count > 0 ? BUCKET_FILL[bucket] ?? "#CBD5E1" : emptyFill;
      const textColor = count > 0 ? BUCKET_TEXT[bucket] ?? "#FFFFFF" : emptyText;
      parts.push(
        `<rect x="${x + 4}" y="${y + 4}" width="${HEATMAP_CELL_WIDTH - 8}" height="${rowHeight - 8}" rx="6" fill="${fill}" ${count > 0 ? "" : `stroke="${emptyStroke}"`}/>`,
        `<text x="${x + 16}" y="${y + rowHeight / 2 + 5}" font-family="Arial, 'Microsoft YaHei', sans-serif" font-size="13" font-weight="700" fill="${textColor}">${count > 0 ? escapeXml(t("tasks.diagrams.heatmapCellCount", { count })) : "—"}</text>`,
      );
    });
  });
  parts.push("</svg>");
  return parts.join("");
}

async function renderTaxonomyMermaid(): Promise<void> {
  const code = taxonomy.value?.mermaid_code;
  const currentSeq = ++mermaidSeq;
  if (!code || props.disableMermaid) {
    return;
  }
  taxonomyRenderFailed.value = false;
  taxonomyRenderError.value = null;
  for (let attempt = 1; attempt <= TAXONOMY_RENDER_ATTEMPTS; attempt += 1) {
    try {
      const mermaid = await loadMermaid();
      if (currentSeq !== mermaidSeq) return;
      mermaid.initialize({
        startOnLoad: false,
        theme: isDark.value ? "dark" : "neutral",
        securityLevel: "strict",
        fontFamily: "Arial, 'Microsoft YaHei', sans-serif",
      });
      const rendered = await mermaid.render(`survey-taxonomy-${Date.now()}-${currentSeq}`, code);
      if (currentSeq !== mermaidSeq) return;
      taxonomySvg.value = rendered.svg;
      taxonomyRenderFailed.value = false;
      taxonomyRenderError.value = null;
      return;
    } catch (caught) {
      if (currentSeq !== mermaidSeq) return;
      if (attempt < TAXONOMY_RENDER_ATTEMPTS) {
        // 首次失败多为动态 chunk 加载/瞬时解析异常，短暂等待后重试一次。
        await new Promise((resolve) => setTimeout(resolve, TAXONOMY_RENDER_RETRY_DELAY_MS));
        if (currentSeq !== mermaidSeq) return;
        continue;
      }
      taxonomyRenderFailed.value = true;
      taxonomyRenderError.value = renderErrorMessage(caught, t("tasks.diagrams.unknownError"));
      taxonomySvg.value = null;
    }
  }
}

async function load(): Promise<void> {
  const seq = ++loadSeq;
  const targetTaskId = props.taskId;
  loading.value = true;
  error.value = null;
  diagrams.value = [];
  taxonomySvg.value = null;
  taxonomyRenderFailed.value = false;
  zoomKind.value = null;
  try {
    const response = await taskApi.getSurveyDiagrams(targetTaskId);
    if (seq !== loadSeq || targetTaskId !== props.taskId) return;
    diagrams.value = response.diagrams;
    void renderTaxonomyMermaid();
  } catch (caught) {
    if (seq !== loadSeq || targetTaskId !== props.taskId) return;
    error.value = (caught as Error).message || t("tasks.diagrams.loadFailed");
  } finally {
    if (seq === loadSeq) {
      loading.value = false;
    }
  }
}

function svgSize(svgText: string): { width: number; height: number } {
  const width = Number(/width="(\d+(?:\.\d+)?)"/.exec(svgText)?.[1] ?? 0);
  const height = Number(/height="(\d+(?:\.\d+)?)"/.exec(svgText)?.[1] ?? 0);
  if (width > 0 && height > 0) {
    return { width, height };
  }
  const viewBox = /viewBox="0 0 ([\d.]+) ([\d.]+)"/.exec(svgText);
  return {
    width: Number(viewBox?.[1] ?? 920),
    height: Number(viewBox?.[2] ?? 520),
  };
}

async function downloadSvgAsPng(svgText: string, filename: string): Promise<void> {
  if (!svgText) {
    toastError(t("tasks.diagrams.exportEmptyToast"));
    return;
  }
  const url = URL.createObjectURL(new Blob([svgText], { type: "image/svg+xml;charset=utf-8" }));
  try {
    const image = new Image();
    await new Promise<void>((resolve, reject) => {
      image.onload = () => resolve();
      image.onerror = () => reject(new Error(t("tasks.diagrams.svgRenderError")));
      image.src = url;
    });
    const { width, height } = svgSize(svgText);
    const scale = 2;
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(width * scale);
    canvas.height = Math.round(height * scale);
    const context = canvas.getContext("2d");
    if (!context) {
      throw new Error(t("tasks.diagrams.canvasNotSupported"));
    }
    context.fillStyle = "#FFFFFF";
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob((value) => resolve(value), "image/png"),
    );
    if (!blob) {
      throw new Error(t("tasks.diagrams.pngFailed"));
    }
    const href = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = href;
    anchor.download = filename;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(href), 1000);
    toastSuccess(t("tasks.diagrams.exportedPngToast"));
  } catch (caught) {
    toastError((caught as Error).message || t("tasks.diagrams.exportPngFailedToast"));
  } finally {
    URL.revokeObjectURL(url);
  }
}

async function copyMermaid(): Promise<void> {
  const code = taxonomy.value?.mermaid_code;
  if (!code) {
    toastError(t("tasks.diagrams.noMermaidToast"));
    return;
  }
  try {
    await navigator.clipboard.writeText(code);
    toastSuccess(t("tasks.diagrams.copiedMermaidToast"));
  } catch {
    toastError(t("tasks.diagrams.copyFailedToast"));
  }
}

watch(
  () => props.taskId,
  () => {
    void load();
  },
  { immediate: true },
);

watch(isDark, () => {
  if (taxonomy.value?.mermaid_code) {
    void renderTaxonomyMermaid();
  }
});
</script>

<template>
  <section class="@container rounded-xl border border-border bg-card p-4" data-test="survey-diagrams">
    <div class="mb-3 flex flex-wrap items-center justify-between gap-2">
      <h3 class="text-sm font-medium">{{ t("tasks.diagrams.title") }}</h3>
      <span class="text-[11px] text-muted-foreground">{{ t("tasks.diagrams.subtitle") }}</span>
    </div>

    <div
      v-if="loading"
      role="status"
      aria-busy="true"
      :aria-label="t('tasks.diagrams.loadingAria')"
      data-test="diagrams-skeleton"
      class="grid gap-3"
    >
      <span class="sr-only">{{ t("tasks.diagrams.loadingSr") }}</span>
      <div
        v-for="idx in 3"
        :key="`diagram-skeleton-${idx}`"
        class="min-w-0 space-y-2.5 rounded-lg border border-border bg-background p-3.5"
      >
        <div class="h-4 w-28 animate-pulse rounded bg-muted/50 motion-reduce:animate-none" />
        <div class="h-44 w-full animate-pulse rounded bg-muted/40 motion-reduce:animate-none" />
        <div class="h-8 w-24 animate-pulse rounded bg-muted/40 motion-reduce:animate-none" />
      </div>
    </div>
    <div
      v-else-if="error"
      class="flex flex-wrap items-center justify-between gap-2 rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-xs text-destructive"
      data-test="diagrams-error"
    >
      <span class="flex items-center gap-1.5">
        <TriangleAlert class="size-3.5 shrink-0" aria-hidden="true" /> {{ error }}
      </span>
      <Button
        type="button"
        variant="outline"
        size="sm"
        data-test="diagrams-retry"
        @click="load()"
      >
        <RefreshCw class="mr-1 size-3.5" aria-hidden="true" />
        {{ t("common.actions.retry") }}
      </Button>
    </div>

    <div v-else class="grid gap-3">
      <!-- 演进时间轴 -->
      <div
        class="flex min-w-0 flex-col justify-between overflow-hidden rounded-lg border border-border bg-background p-3.5"
        data-test="diagram-timeline"
      >
        <div class="min-w-0">
          <p class="mb-2 text-xs font-medium">{{ t("tasks.diagrams.titles.timeline") }}</p>
          <div class="min-w-0 overflow-x-auto [&_svg]:h-auto">
            <div v-if="timelineSvg" v-html="timelineSvg" />
            <p v-else class="text-xs text-muted-foreground" data-test="timeline-empty">
              {{ t("tasks.diagrams.timelineEmptyText") }}
            </p>
          </div>
        </div>
        <div class="mt-3 flex flex-wrap gap-1.5">
          <Button
            variant="outline"
            size="sm"
            type="button"
            data-test="download-diagram-timeline"
            :disabled="!exportTimelineSvg"
            :title="!exportTimelineSvg ? timelineEmptyHint : undefined"
            @click="downloadSvgAsPng(exportTimelineSvg, 'timeline.png')"
          >
            <Download :size="14" aria-hidden="true" /> {{ t("tasks.diagrams.downloadPng") }}
          </Button>
          <Button
            variant="outline"
            size="sm"
            type="button"
            data-test="zoom-diagram-timeline"
            :disabled="!timelineSvg"
            :title="!timelineSvg ? timelineEmptyHint : undefined"
            @click="zoomKind = 'timeline'"
          >
            <Maximize2 :size="14" aria-hidden="true" /> {{ t("tasks.diagrams.zoom") }}
          </Button>
        </div>
      </div>

      <!-- 证据热力图 -->
      <div
        class="flex min-w-0 flex-col justify-between overflow-hidden rounded-lg border border-border bg-background p-3.5"
        data-test="diagram-heatmap"
      >
        <div class="min-w-0">
          <p class="mb-2 text-xs font-medium">{{ t("tasks.diagrams.titles.heatmap") }}</p>
          <div class="min-w-0 overflow-x-auto [&_svg]:h-auto">
            <div v-if="heatmapSvg" v-html="heatmapSvg" />
            <p v-else class="text-xs text-muted-foreground">
              {{ heatmapData.empty_hint || t("tasks.diagrams.heatmapEmptyHint") }}
            </p>
          </div>
        </div>
        <div class="mt-3 flex flex-wrap gap-1.5">
          <Button
            variant="outline"
            size="sm"
            type="button"
            data-test="download-diagram-heatmap"
            :disabled="!exportHeatmapSvg"
            :title="!exportHeatmapSvg ? heatmapEmptyHint : undefined"
            @click="downloadSvgAsPng(exportHeatmapSvg, 'evidence-heatmap.png')"
          >
            <Download :size="14" aria-hidden="true" /> {{ t("tasks.diagrams.downloadPng") }}
          </Button>
          <Button
            variant="outline"
            size="sm"
            type="button"
            data-test="zoom-diagram-heatmap"
            :disabled="!heatmapSvg"
            :title="!heatmapSvg ? heatmapEmptyHint : undefined"
            @click="zoomKind = 'heatmap'"
          >
            <Maximize2 :size="14" aria-hidden="true" /> {{ t("tasks.diagrams.zoom") }}
          </Button>
        </div>
      </div>

      <!-- 方法分类树 -->
      <div
        class="flex min-w-0 flex-col justify-between overflow-hidden rounded-lg border border-border bg-background p-3.5"
        data-test="diagram-taxonomy"
      >
        <div class="min-w-0">
          <p class="mb-2 text-xs font-medium">{{ t("tasks.diagrams.titles.taxonomy") }}</p>
          <div class="min-w-0 overflow-x-auto [&_svg]:h-auto">
            <div v-if="taxonomySvg" v-html="taxonomySvg" />
            <pre
              v-else-if="taxonomy?.mermaid_code"
              class="max-h-64 overflow-auto whitespace-pre-wrap break-all rounded bg-muted/40 p-2 text-[11px] leading-4"
              data-test="taxonomy-mermaid-source"
            >{{ taxonomy.mermaid_code }}</pre>
            <p v-else class="text-xs text-muted-foreground">{{ t("tasks.diagrams.taxonomyEmptyText") }}</p>
            <div
              v-if="taxonomyRenderFailed"
              class="mt-1 flex flex-wrap items-center gap-2 text-[11px] text-warning"
            >
              <p data-test="taxonomy-render-error">
                {{
                  t("tasks.diagrams.taxonomyRenderError", {
                    detail: taxonomyRenderError
                      ? (locale === "en" ? `: ${taxonomyRenderError}` : `：${taxonomyRenderError}`)
                      : "",
                  })
                }}
              </p>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                data-test="taxonomy-render-retry"
                class="h-6 px-2 text-[11px]"
                @click="renderTaxonomyMermaid()"
              >
                <RefreshCw class="mr-1 size-3" aria-hidden="true" />
                {{ t("tasks.diagrams.taxonomyRetryRender") }}
              </Button>
            </div>
          </div>
        </div>
        <div class="mt-3 flex flex-wrap gap-1.5">
          <Button
            variant="outline"
            size="sm"
            type="button"
            data-test="download-diagram-taxonomy"
            :disabled="!taxonomySvg"
            :title="taxonomyActionHint"
            @click="
              downloadSvgAsPng(
                taxonomySvg ?? '',
                'taxonomy.png',
              )
            "
          >
            <Download :size="14" aria-hidden="true" /> {{ t("tasks.diagrams.downloadPng") }}
          </Button>
          <Button
            variant="outline"
            size="sm"
            type="button"
            data-test="copy-taxonomy-mermaid"
            :disabled="!taxonomy?.mermaid_code"
            @click="copyMermaid"
          >
            <Copy :size="14" aria-hidden="true" /> {{ t("tasks.diagrams.copyMermaid") }}
          </Button>
          <Button
            variant="outline"
            size="sm"
            type="button"
            data-test="zoom-diagram-taxonomy"
            :disabled="!taxonomySvg"
            :title="taxonomyActionHint"
            @click="zoomKind = 'taxonomy'"
          >
            <Maximize2 :size="14" aria-hidden="true" /> {{ t("tasks.diagrams.zoom") }}
          </Button>
        </div>
      </div>
    </div>

    <MotionDialog
      :open="zoomKind !== null"
      :title="zoomTitle"
      :aria-label="t('tasks.diagrams.zoomAria', { title: zoomTitle })"
      :panel-attrs="{
        'data-test': 'diagram-zoom-dialog',
        class: 'max-w-[min(94vw,1400px)] p-4',
      }"
      @close="zoomKind = null"
    >
      <div class="mb-3 flex items-center justify-between gap-3">
        <p class="text-sm font-medium">{{ zoomTitle }}</p>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          data-test="diagram-zoom-close"
          @click="zoomKind = null"
        >
          <X :size="16" aria-hidden="true" />
          <span class="sr-only">{{ t("common.actions.close") }}</span>
        </Button>
      </div>
      <div class="max-h-[78vh] overflow-auto rounded-md border border-border bg-background p-3">
        <div v-if="zoomSvg" :data-test="`zoom-diagram-${zoomKind}`" v-html="zoomSvg" />
        <p v-else class="text-xs text-muted-foreground">{{ t("tasks.diagrams.zoomEmpty") }}</p>
      </div>
    </MotionDialog>
  </section>
</template>
