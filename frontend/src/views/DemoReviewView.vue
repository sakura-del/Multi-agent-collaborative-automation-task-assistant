<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import {
  ArrowLeft,
  ArrowRight,
  Check,
  Clock,
  Download,
  Eye,
  Moon,
  Sun,
  TrendingUp,
  XCircle,
} from "lucide-vue-next";

import auroraSparkleUrl from "@/assets/glass/aurora-sparkle-crystal.webp";
import VeriPaperPrismLogo from "@/components/common/VeriPaperPrismLogo.vue";
import ScholarSourceEmblems from "@/components/landing/ScholarSourceEmblems.vue";
import VerifiedRosetteSeal from "@/components/landing/VerifiedRosetteSeal.vue";
import {
  DEMO_CITATIONS,
  DEMO_CSL_OPTIONS,
  DEMO_FULL_REPORT,
  DEMO_MATRIX_ROWS,
  DEMO_SCREENING_PAPERS,
  type DemoCslStyle,
  type DemoMatrixRow,
} from "@/components/landing/landing-demo-data";
import { trackEvent } from "@/api/growth";
import { useTheme } from "@/composables/useTheme";
import { APP_VERSION_LABEL } from "@/lib/app-version";
import { toastInfo } from "@/lib/toast";
import { useAuthStore } from "@/stores/auth";

type DemoSectionTab = "report" | "prisma" | "matrix";
type MatrixColKey = "method" | "sample" | "finding" | "limitation";

interface ReportTextToken {
  type: "text";
  text: string;
}

interface ReportCiteToken {
  type: "cite";
  index: number;
  testId?: string;
}

type ReportToken = ReportTextToken | ReportCiteToken;

const activeSection = ref<DemoSectionTab>("report");
const selectedCsl = ref<DemoCslStyle>("gbt7714");
const activeCitationIndex = ref<number>(1);
const exportNotice = ref(false);

const { isDark, toggleTheme } = useTheme();
const auth = useAuthStore();
const isAuthenticated = computed(() => auth.authenticated);

const ctaTarget = computed(() => (isAuthenticated.value ? { name: "tasks" } : { name: "register" }));
const toggleTitle = computed(() =>
  isDark.value ? "深色模式 · 切换到浅色模式" : "浅色模式 · 切换到深色模式",
);

const activeCitation = computed(
  () => DEMO_CITATIONS.find((item) => item.index === activeCitationIndex.value) ?? DEMO_CITATIONS[0],
);

const verificationCounts = computed(() => DEMO_FULL_REPORT.verification);
const verificationTotal = computed(() => {
  const v = verificationCounts.value;
  return v.verified + v.partial + v.dubious + v.unverified;
});
const verificationTitle = computed(() => {
  const v = verificationCounts.value;
  return `四态核验（共 ${verificationTotal.value} 条）：核验通过 ${v.verified}、部分匹配 ${v.partial}、存疑拦截 ${v.dubious}、未核验 ${v.unverified}`;
});

const DEMO_TABS: { id: DemoSectionTab; label: string }[] = [
  { id: "report", label: "综述正文与引文溯源" },
  { id: "prisma", label: "PRISMA 初筛记录" },
  { id: "matrix", label: "结构化提取矩阵" },
];

const PRISMA_FUNNEL_STEPS = [
  { label: "多库检索", count: "1,248 篇", highlighted: false },
  { label: "自动去重", count: "892 篇", highlighted: false },
  { label: "标题/摘要初筛", count: "64 篇", highlighted: false },
  { label: "最终纳入", count: `${DEMO_FULL_REPORT.includedCount} 篇`, highlighted: true },
] as const;

const MATRIX_COLUMNS: { key: MatrixColKey; label: string }[] = [
  { key: "method", label: "核心方法" },
  { key: "sample", label: "样本 / 数据集" },
  { key: "finding", label: "主要结论" },
  { key: "limitation", label: "局限性" },
];

const VERDICT_LABEL: Record<string, string> = {
  include: "已纳入",
  maybe: "待定复核",
  exclude: "已排除",
};

// 将示范正文按句内引文编号 [1]/[2] 拆分为响应式文本与胶囊按钮，避免 v-html 与重复试听框
const parsedSections = (() => {
  const seen = new Set<number>();
  const markerRe = /\s*(?<!E)\[(\d+)\]/g;

  return DEMO_FULL_REPORT.sections.map((section) => ({
    heading: section.heading === "摘要" ? "【摘要】" : section.heading,
    paragraphs: section.paragraphs.map((paragraph) => {
      const tokens: ReportToken[] = [];
      let lastIndex = 0;
      for (const match of paragraph.matchAll(markerRe)) {
        const matchIndex = match.index ?? 0;
        if (matchIndex > lastIndex) {
          tokens.push({ type: "text", text: paragraph.slice(lastIndex, matchIndex) });
        }
        const citeIndex = Number(match[1]);
        const isFirst = !seen.has(citeIndex);
        if (isFirst) {
          seen.add(citeIndex);
        }
        tokens.push({
          type: "cite",
          index: citeIndex,
          testId: isFirst ? `demo-page-marker-${citeIndex}` : undefined,
        });
        lastIndex = matchIndex + match[0].length;
      }
      if (lastIndex < paragraph.length) {
        tokens.push({ type: "text", text: paragraph.slice(lastIndex) });
      }
      return tokens;
    }),
  }));
})();

// 结构化提取矩阵：默认预选中首行「主要结论」，切入矩阵视角即刻展示原文定位条
const selectedMatrixKey = ref<{ rowId: string; colKey: MatrixColKey }>({
  rowId: DEMO_MATRIX_ROWS[0].id,
  colKey: "finding",
});

const selectedMatrixCell = computed(() => {
  const row =
    DEMO_MATRIX_ROWS.find((item) => item.id === selectedMatrixKey.value.rowId) ??
    DEMO_MATRIX_ROWS[0];
  const col =
    MATRIX_COLUMNS.find((item) => item.key === selectedMatrixKey.value.colKey) ??
    MATRIX_COLUMNS[2];
  const cell = row[col.key];
  return {
    paperTitle: row.title,
    columnLabel: col.label,
    section: cell.section,
    quote: cell.quote,
  };
});

function selectMatrixCell(row: DemoMatrixRow, colKey: MatrixColKey): void {
  selectedMatrixKey.value = { rowId: row.id, colKey };
}

function handleExportDocx(): void {
  exportNotice.value = true;
  toastInfo("示范模式仅只读预览，免费注册后可上传任意高校/期刊 .docx 模板并一键导出");
}

onMounted(() => {
  trackEvent("demo_view");
});
</script>

<template>
  <div class="vp-aurora-canvas min-h-dvh text-slate-900 dark:text-slate-50">
    <!-- 区块 1：悬浮毛玻璃胶囊顶栏 -->
    <header class="sticky top-0 z-30 px-4 pt-3 sm:px-6">
      <div
        class="vp-glass-navbar mx-auto flex h-14 max-w-[1160px] items-center justify-between gap-2 px-3 sm:gap-3 sm:px-5"
      >
        <div class="flex min-w-0 items-center gap-1 sm:gap-3">
          <RouterLink
            to="/"
            data-test="demo-back-home"
            aria-label="返回首页"
            class="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg px-1.5 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-900/5 hover:text-slate-950 sm:px-2 dark:text-slate-200 dark:hover:bg-white/10 dark:hover:text-white"
          >
            <ArrowLeft :size="14" aria-hidden="true" />
            <span class="hidden sm:inline">返回首页</span>
          </RouterLink>

          <span
            class="hidden h-4 w-px bg-slate-200/90 sm:inline-block dark:bg-white/12"
            aria-hidden="true"
          />

          <RouterLink
            to="/"
            data-test="demo-brand"
            class="flex shrink-0 items-center gap-1.5 rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-sky-500 sm:gap-2"
          >
            <VeriPaperPrismLogo :size="26" />
            <span class="text-sm font-bold tracking-tight text-slate-900 sm:text-[15px] dark:text-slate-50">
              VeriPaper
            </span>
          </RouterLink>

          <span
            data-test="demo-readonly-badge"
            class="vp-state-verified hidden shrink-0 items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-semibold sm:inline-flex"
          >
            <Eye :size="11" aria-hidden="true" />
            免登录只读示例
          </span>
        </div>

        <div data-test="demo-nav-actions" class="flex shrink-0 items-center gap-1 sm:gap-2">
          <button
            type="button"
            data-test="demo-theme-toggle"
            :aria-label="toggleTitle"
            :title="toggleTitle"
            class="inline-flex size-7 items-center justify-center rounded-lg text-slate-600 transition-colors hover:bg-slate-900/5 hover:text-slate-950 sm:size-8 dark:text-slate-300 dark:hover:bg-white/10 dark:hover:text-white"
            @click="toggleTheme"
          >
            <Sun v-if="isDark" :size="15" aria-hidden="true" />
            <Moon v-else :size="15" aria-hidden="true" />
          </button>

          <span
            class="hidden h-4 w-px bg-slate-200/90 sm:inline-block dark:bg-white/12"
            aria-hidden="true"
          />

          <RouterLink
            v-if="!isAuthenticated"
            :to="{ name: 'login' }"
            data-test="demo-login"
            class="inline-flex h-8 shrink-0 items-center whitespace-nowrap rounded-[10px] px-1.5 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-900/5 hover:text-slate-950 sm:h-9 sm:rounded-[11px] sm:px-2.5 dark:text-slate-200 dark:hover:bg-white/10 dark:hover:text-white"
          >
            登录
          </RouterLink>

          <RouterLink
            :to="ctaTarget"
            data-test="demo-top-cta"
            class="vp-cta-btn inline-flex h-8 shrink-0 items-center gap-1 whitespace-nowrap rounded-[10px] px-2.5 text-xs font-semibold sm:h-9 sm:rounded-[11px] sm:px-3.5"
          >
            <span class="sm:hidden">{{ isAuthenticated ? "工作台" : "免费生成" }}</span>
            <span class="hidden sm:inline">{{ isAuthenticated ? "进入工作台" : "用我的课题生成" }}</span>
            <ArrowRight :size="13" aria-hidden="true" />
          </RouterLink>
        </div>
      </div>
    </header>

    <main class="mx-auto max-w-[1160px] space-y-5 px-4 pt-5 pb-10 sm:px-6 sm:pt-6 sm:pb-12">
      <!-- 区块 2：任务概览双层磨砂主舱 -->
      <section class="vp-glass-tray p-5 sm:p-6">
        <div class="flex items-start justify-between gap-4">
          <div class="min-w-0 flex-1">
            <div
              class="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs text-slate-600 dark:text-slate-300"
            >
              <span
                class="vp-state-validated inline-flex items-center rounded-full px-2.5 py-0.5 text-[11px] font-semibold"
              >
                已完成综述示范
              </span>
              <span class="break-all">任务 ID：{{ DEMO_FULL_REPORT.taskId }}</span>
              <span>模型：{{ DEMO_FULL_REPORT.model }}</span>
              <span class="tabular-nums">耗时 {{ DEMO_FULL_REPORT.durationText }}</span>
            </div>

            <h1
              data-test="demo-report-title"
              class="mt-2.5 text-xl leading-snug font-extrabold tracking-tight text-slate-900 sm:text-[22px] dark:text-slate-50"
            >
              {{ DEMO_FULL_REPORT.title }}
            </h1>
          </div>

          <VerifiedRosetteSeal
            :size="64"
            class="hidden dark:brightness-90 dark:contrast-105 sm:block"
          />
        </div>

        <div class="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <div class="vp-glass-card flex items-end justify-between gap-2 px-4 py-3">
            <div class="min-w-0">
              <p class="text-[11px] font-medium text-slate-600 dark:text-slate-300">
                多库检索 / 去重
              </p>
              <p class="mt-1 text-lg font-extrabold tracking-tight text-slate-900 tabular-nums dark:text-slate-50">
                {{ DEMO_FULL_REPORT.searchedCount.toLocaleString() }} → 892 篇
              </p>
            </div>
            <TrendingUp
              :size="17"
              class="mb-0.5 shrink-0 text-slate-500 dark:text-slate-400"
              aria-hidden="true"
            />
          </div>

          <div class="vp-glass-card flex items-end justify-between gap-2 px-4 py-3">
            <div class="min-w-0">
              <p class="text-[11px] font-medium text-slate-600 dark:text-slate-300">
                PRISMA 最终纳入
              </p>
              <p class="mt-1 text-lg font-extrabold tracking-tight text-slate-900 tabular-nums dark:text-slate-50">
                {{ DEMO_FULL_REPORT.includedCount }} 篇
              </p>
            </div>
            <span
              class="vp-state-verified shrink-0 rounded-full px-2 py-0.5 text-[10.5px] font-semibold"
            >
              PRISMA 2020 流程
            </span>
          </div>

          <div
            class="vp-glass-card flex items-end justify-between gap-2 px-4 py-3"
            :title="verificationTitle"
          >
            <div class="min-w-0">
              <p class="text-[11px] font-medium text-slate-600 dark:text-slate-300">
                严格核验通过
              </p>
              <p class="mt-1 text-lg font-extrabold tracking-tight text-slate-900 tabular-nums dark:text-slate-50">
                {{ verificationCounts.verified }} / {{ verificationTotal }} 条
              </p>
            </div>
            <span
              class="vp-state-verified shrink-0 rounded-full px-2 py-0.5 text-[10.5px] font-semibold"
            >
              100% 句子级可追溯
            </span>
          </div>

          <div
            class="vp-glass-card flex items-end justify-between gap-2 px-4 py-3"
            :title="verificationTitle"
          >
            <div class="min-w-0">
              <p class="text-[11px] font-medium text-slate-600 dark:text-slate-300">
                部分匹配 / 存疑拦截
              </p>
              <p class="mt-1 text-lg font-extrabold tracking-tight text-slate-900 tabular-nums dark:text-slate-50">
                <span class="text-amber-700 dark:text-amber-400">{{ verificationCounts.partial }}</span>
                /
                <span class="text-emerald-700 dark:text-emerald-400">{{ verificationCounts.dubious }}</span>
                条
              </p>
            </div>
            <span
              class="shrink-0 rounded-full border border-slate-300/80 bg-slate-100/80 px-2 py-0.5 text-[10.5px] font-medium text-slate-700 tabular-nums dark:border-white/12 dark:bg-slate-800/80 dark:text-slate-300"
            >
              {{ verificationCounts.partial }} 条补充 · {{ verificationCounts.dubious }} 条虚假
            </span>
          </div>
        </div>
      </section>

      <!-- 区块 3：居中凹陷三胶囊视角切换槽 -->
      <div class="flex justify-center">
        <div
          role="tablist"
          aria-label="示范任务视角切换"
          class="inline-flex max-w-full flex-wrap items-center justify-center gap-1 rounded-2xl border border-white/80 bg-slate-200/60 p-1 shadow-[inset_0_1px_2px_rgba(15,23,42,0.06)] sm:rounded-full dark:border-white/10 dark:bg-slate-900/75"
        >
          <button
            v-for="tab in DEMO_TABS"
            :key="tab.id"
            type="button"
            role="tab"
            :data-test="`demo-tab-${tab.id}`"
            :aria-selected="activeSection === tab.id"
            class="inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-medium transition-all"
            :class="
              activeSection === tab.id
                ? 'bg-white font-semibold text-slate-900 shadow-xs ring-1 ring-emerald-400/50 dark:bg-slate-800 dark:text-slate-50 dark:ring-emerald-400/45'
                : 'text-slate-600 hover:text-slate-950 dark:text-slate-300 dark:hover:text-white'
            "
            @click="activeSection = tab.id"
          >
            <span
              v-if="activeSection === tab.id"
              class="size-2 shrink-0 rounded-full bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.85)]"
              aria-hidden="true"
            />
            <span>{{ tab.label }}</span>
          </button>
        </div>
      </div>

      <!-- 区块 4A：综述正文与引文溯源 -->
      <section
        v-if="activeSection === 'report'"
        data-test="demo-panel-report"
        class="grid gap-5 lg:grid-cols-[1.58fr_1fr] lg:items-start"
      >
        <!-- 左栏：综述正文与参考文献毛玻璃主舱 -->
        <article class="vp-glass-tray min-w-0 p-5 sm:p-6">
          <h2 class="text-sm font-bold text-slate-900 dark:text-slate-50">
            综述正文（阅读模式）
          </h2>

          <div class="vp-glass-card mt-3 space-y-4 p-4 sm:p-6">
            <section v-for="section in parsedSections" :key="section.heading" class="space-y-1.5">
              <h3 class="text-[13.5px] font-bold text-slate-900 dark:text-slate-50">
                {{ section.heading }}
              </h3>
              <p
                v-for="(para, pIdx) in section.paragraphs"
                :key="pIdx"
                class="text-[13.5px] leading-7 text-slate-800 dark:text-slate-200"
              >
                <template v-for="(token, tIdx) in para" :key="tIdx">
                  <template v-if="token.type === 'text'">{{ token.text }}</template>
                  <button
                    v-else
                    type="button"
                    :data-cite="token.index"
                    :data-test="token.testId"
                    :aria-pressed="activeCitationIndex === token.index"
                    :aria-label="`查看第 ${token.index} 条引文原文证据`"
                    class="mx-0.5 inline-flex cursor-pointer items-center rounded-md border px-1.5 py-0.2 align-baseline font-sans text-[11px] font-bold transition-all focus-visible:outline-2 focus-visible:outline-emerald-500"
                    :class="
                      activeCitationIndex === token.index
                        ? 'border-emerald-500/75 bg-emerald-500/18 text-emerald-800 shadow-[0_0_10px_rgba(16,185,129,0.28)] dark:border-emerald-400/65 dark:bg-emerald-500/22 dark:text-emerald-300'
                        : 'border-emerald-300/70 bg-emerald-500/10 text-emerald-800 hover:bg-emerald-500/18 dark:border-emerald-400/35 dark:text-emerald-300 dark:hover:bg-emerald-500/20'
                    "
                    @click="activeCitationIndex = token.index"
                  >[{{ token.index }}]⁺</button>
                </template>
              </p>
            </section>
          </div>

          <!-- 底部内嵌参考文献子卡（无原生下拉框） -->
          <div class="vp-glass-card mt-4 p-4">
            <div class="flex flex-wrap items-center justify-between gap-2">
              <h3 class="text-xs font-bold text-slate-900 dark:text-slate-50">参考文献</h3>

              <div class="flex flex-wrap items-center gap-x-1.5 gap-y-1 text-[11px]">
                <span class="font-medium text-slate-600 dark:text-slate-300">CSL 样式：</span>
                <div
                  class="inline-flex flex-wrap items-center gap-x-1 gap-y-0.5"
                  role="group"
                  aria-label="CSL 引用格式切换"
                >
                  <template v-for="(opt, idx) in DEMO_CSL_OPTIONS" :key="opt.value">
                    <button
                      type="button"
                      :data-test="`demo-csl-btn-${opt.value}`"
                      :aria-pressed="selectedCsl === opt.value"
                      class="rounded-md px-1.5 py-0.5 transition-colors focus-visible:outline-2 focus-visible:outline-sky-500"
                      :class="
                        selectedCsl === opt.value
                          ? 'bg-sky-100/90 font-bold text-sky-800 dark:bg-sky-500/20 dark:text-sky-300'
                          : 'font-medium text-slate-600 hover:text-slate-950 dark:text-slate-300 dark:hover:text-white'
                      "
                      @click="selectedCsl = opt.value"
                    >
                      {{ opt.label }}
                    </button>
                    <span
                      v-if="idx < DEMO_CSL_OPTIONS.length - 1"
                      aria-hidden="true"
                      class="text-slate-300 dark:text-slate-600"
                    >
                      |
                    </span>
                  </template>
                </div>
              </div>
            </div>

            <ol class="mt-3 space-y-2.5 text-xs">
              <li
                v-for="item in DEMO_CITATIONS"
                :key="item.index"
                class="flex flex-col justify-between gap-2 rounded-xl border px-3 py-2.5 transition-colors sm:flex-row sm:items-start"
                :class="
                  activeCitationIndex === item.index
                    ? 'border-emerald-300/80 bg-emerald-50/45 dark:border-emerald-400/35 dark:bg-emerald-950/25'
                    : 'border-slate-200/80 bg-slate-50/70 hover:border-slate-300 dark:border-white/8 dark:bg-slate-900/45 dark:hover:border-white/20'
                "
              >
                <button
                  type="button"
                  class="min-w-0 flex-1 text-left focus-visible:outline-2 focus-visible:outline-sky-500"
                  @click="activeCitationIndex = item.index"
                >
                  <p
                    data-test="demo-page-citation-text"
                    class="font-mono text-[11px] leading-relaxed break-words text-slate-700 dark:text-slate-200"
                  >
                    {{ item.formatted[selectedCsl] }}
                  </p>
                </button>
                <span
                  class="vp-state-verified inline-flex w-fit shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[10.5px] font-semibold"
                >
                  <Check :size="11" :stroke-width="2.4" aria-hidden="true" />
                  已核验
                </span>
              </li>
            </ol>
          </div>
        </article>

        <!-- 右栏：粘性分体双舱 -->
        <aside class="min-w-0 space-y-4 lg:sticky lg:top-20">
          <!-- 右上舱：原文证据与核验详情 -->
          <div data-test="demo-page-verifier" class="vp-glass-tray p-5">
            <div class="flex flex-wrap items-center justify-between gap-2">
              <h2 class="text-sm font-bold text-slate-900 dark:text-slate-50">
                原文证据与核验详情
              </h2>
              <div class="flex items-center gap-1.5">
                <span
                  class="vp-state-verified inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-semibold"
                >
                  <Check :size="11" :stroke-width="2.5" aria-hidden="true" />
                  DOI / Crossref 已核验
                </span>
                <span
                  class="inline-flex items-center rounded-md border border-slate-200/90 bg-white/85 px-1.5 py-0.5 text-[11px] font-bold text-slate-700 tabular-nums dark:border-white/15 dark:bg-slate-800/80 dark:text-slate-200"
                >
                  [{{ activeCitation.index }}]
                </span>
              </div>
            </div>

            <div class="mt-3.5 space-y-3 text-xs">
              <div>
                <p class="text-[13px] font-bold leading-snug text-slate-900 dark:text-slate-50">
                  {{ activeCitation.title }}
                </p>
                <p class="mt-1 text-[11px] text-slate-600 dark:text-slate-300">
                  {{ activeCitation.authors }} · {{ activeCitation.venue }} ({{ activeCitation.year }})
                </p>
                <p class="mt-1 font-mono text-[10.5px] break-all text-sky-700 dark:text-sky-300">
                  DOI: {{ activeCitation.doi }}
                </p>
              </div>

              <div
                class="rounded-[14px] border border-cyan-300/75 bg-cyan-50/75 p-3.5 dark:border-cyan-400/35 dark:bg-cyan-950/35"
              >
                <p class="text-[11px] font-bold text-cyan-900 dark:text-cyan-200">
                  原文支撑片段（{{ activeCitation.locator }}）
                </p>
                <p class="mt-1.5 leading-relaxed text-slate-800 dark:text-slate-100">
                  “{{ activeCitation.quote }}”
                </p>
              </div>

              <div class="space-y-1.5 pt-0.5">
                <div class="flex items-center justify-between gap-2 text-[11px]">
                  <span class="font-medium text-slate-600 dark:text-slate-300">
                    {{ activeCitation.source }}
                  </span>
                  <span class="font-bold text-emerald-700 dark:text-emerald-400">
                    句级证据强支撑
                  </span>
                </div>
                <div class="h-1.5 w-full overflow-hidden rounded-full bg-slate-200/80 dark:bg-slate-800">
                  <div
                    class="h-full w-[96%] rounded-full bg-gradient-to-r from-sky-500 via-teal-400 to-emerald-400"
                  />
                </div>
              </div>
            </div>
          </div>

          <!-- 右下舱：.docx 模板导出独立转化卡 -->
          <div class="vp-glass-tray p-4 sm:p-5">
            <h3 class="text-sm font-bold text-slate-900 dark:text-slate-50">.docx 模板导出</h3>
            <p class="mt-1 text-xs leading-relaxed text-slate-600 dark:text-slate-300">
              注册后每月免费获得 3 篇额度，支持高校/期刊 Word 模板一键导出
            </p>
            <button
              type="button"
              data-test="demo-export-docx"
              class="vp-glass-card mt-3 inline-flex h-10 w-full cursor-pointer items-center justify-center gap-2 text-xs font-semibold text-slate-800 transition-colors hover:bg-white dark:text-slate-100 dark:hover:bg-slate-800"
              @click="handleExportDocx"
            >
              <Download :size="14" aria-hidden="true" />
              <span>导出为 Word (.docx) 报告</span>
            </button>

            <div
              v-if="exportNotice"
              data-test="demo-export-feedback"
              class="vp-state-verified mt-2.5 flex items-center justify-between gap-2 rounded-xl px-3 py-2 text-[11px]"
            >
              <span>当前为只读示例模式，注册即可上传模板导出。</span>
              <RouterLink
                :to="ctaTarget"
                class="shrink-0 font-bold underline underline-offset-2"
              >
                {{ isAuthenticated ? "去工作台 →" : "去注册 →" }}
              </RouterLink>
            </div>
          </div>
        </aside>
      </section>

      <!-- 区块 4B：PRISMA 初筛记录 -->
      <section
        v-else-if="activeSection === 'prisma'"
        data-test="demo-panel-prisma"
        class="vp-glass-tray p-5 sm:p-6"
      >
        <div class="flex flex-wrap items-center justify-between gap-3">
          <div class="flex items-center gap-2">
            <span
              class="size-2 shrink-0 rounded-full bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.85)]"
              aria-hidden="true"
            />
            <h2 class="text-sm font-bold text-slate-900 dark:text-slate-50">
              PRISMA 2020 候选文献初筛记录（节选）
            </h2>
          </div>

          <div class="flex flex-wrap items-center gap-1.5 text-[11px]">
            <template v-for="(step, idx) in PRISMA_FUNNEL_STEPS" :key="step.label">
              <span
                class="inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 font-semibold tabular-nums"
                :class="
                  step.highlighted
                    ? 'vp-state-verified'
                    : 'border border-slate-200/85 bg-white/85 text-slate-700 dark:border-white/12 dark:bg-slate-800/80 dark:text-slate-200'
                "
              >
                <span>{{ step.label }}</span>
                <span>{{ step.count }}</span>
              </span>
              <ArrowRight
                v-if="idx < PRISMA_FUNNEL_STEPS.length - 1"
                :size="11"
                class="text-slate-400 dark:text-slate-500"
                aria-hidden="true"
              />
            </template>
          </div>
        </div>

        <ul class="mt-4 space-y-2.5">
          <li
            v-for="paper in DEMO_SCREENING_PAPERS"
            :key="paper.id"
            class="vp-glass-card flex flex-col justify-between gap-3 px-4 py-3.5 sm:flex-row sm:items-center"
          >
            <div class="min-w-0 flex-1">
              <div class="flex flex-wrap items-center gap-2">
                <span
                  class="inline-flex items-center rounded-md px-2 py-0.5 text-[11px] font-bold tabular-nums"
                  :class="
                    paper.score >= 90
                      ? 'vp-state-verified'
                      : paper.score >= 80
                        ? 'vp-state-conflicting'
                        : 'border border-rose-300/80 bg-rose-50/90 text-rose-800 dark:border-rose-400/40 dark:bg-rose-500/18 dark:text-rose-200'
                  "
                >
                  优先级 {{ paper.score }}%
                </span>
                <span class="text-sm font-bold text-slate-900 dark:text-slate-50">
                  {{ paper.title }}
                </span>
              </div>

              <div
                class="mt-1.5 flex flex-wrap items-center gap-2 text-xs text-slate-600 dark:text-slate-300"
              >
                <span
                  class="inline-flex items-center gap-1 rounded-md border border-slate-200/90 bg-white/90 px-1.5 py-0.2 text-[11px] font-medium text-slate-700 dark:border-white/12 dark:bg-slate-800/85 dark:text-slate-200"
                >
                  <ScholarSourceEmblems :source="paper.source" />
                  <span>{{ paper.source }}</span>
                </span>
                <span class="tabular-nums">{{ paper.year }}</span>
                <span>·</span>
                <span>{{ paper.venue }}</span>
              </div>

              <p class="mt-1.5 text-xs leading-relaxed text-slate-600 dark:text-slate-300">
                <span class="font-semibold text-sky-700 dark:text-sky-300">AI 初筛理由：</span
                >{{ paper.reason }}
              </p>
            </div>

            <span
              class="inline-flex w-fit shrink-0 items-center gap-1 rounded-full px-2.5 py-1 text-xs font-semibold"
              :class="
                paper.initialVerdict === 'include'
                  ? 'vp-state-verified'
                  : paper.initialVerdict === 'maybe'
                    ? 'vp-state-conflicting'
                    : 'border border-rose-300/80 bg-rose-50/90 text-rose-800 dark:border-rose-400/40 dark:bg-rose-500/18 dark:text-rose-200'
              "
            >
              <Check v-if="paper.initialVerdict === 'include'" :size="12" aria-hidden="true" />
              <Clock v-else-if="paper.initialVerdict === 'maybe'" :size="12" aria-hidden="true" />
              <XCircle v-else :size="12" aria-hidden="true" />
              {{ VERDICT_LABEL[paper.initialVerdict] }}
            </span>
          </li>
        </ul>
      </section>

      <!-- 区块 4C：结构化提取矩阵 -->
      <section
        v-else
        data-test="demo-panel-matrix"
        class="vp-glass-tray p-5 sm:p-6"
      >
        <div class="flex flex-wrap items-start justify-between gap-3">
          <div>
            <div class="flex items-center gap-2">
              <span
                class="size-2 shrink-0 rounded-full bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.85)]"
                aria-hidden="true"
              />
              <h2 class="text-sm font-bold text-slate-900 dark:text-slate-50">
                结构化文献对比矩阵
              </h2>
            </div>
            <p class="mt-1 text-xs text-slate-600 dark:text-slate-300">
              点击任意提取单元格，下方实时回溯原文锚点片段
            </p>
          </div>

          <div class="flex flex-wrap items-center gap-1.5 text-[11px] font-semibold tabular-nums">
            <span class="vp-state-audited rounded-full px-2.5 py-0.5">68.2% 审阅工时降幅</span>
            <span class="vp-state-validated rounded-full px-2.5 py-0.5">
              18.6% → 1.2% 幻觉压降
            </span>
            <span class="vp-state-verified rounded-full px-2.5 py-0.5">99.1% 跨库去重 F1</span>
          </div>
        </div>

        <div class="vp-glass-card mt-4 overflow-x-auto">
          <table class="w-full min-w-[760px] border-collapse text-left text-xs">
            <thead>
              <tr
                class="border-b border-slate-200/80 bg-slate-50/75 text-slate-700 dark:border-white/10 dark:bg-slate-800/50 dark:text-slate-200"
              >
                <th class="w-60 px-3.5 py-2.5 font-semibold">文献标题 &amp; 来源库</th>
                <th
                  v-for="col in MATRIX_COLUMNS"
                  :key="col.key"
                  class="px-3.5 py-2.5 font-semibold"
                >
                  {{ col.label }}
                </th>
              </tr>
            </thead>
            <tbody class="divide-y divide-slate-200/75 dark:divide-white/8">
              <tr v-for="row in DEMO_MATRIX_ROWS" :key="row.id">
                <td class="px-3.5 py-3 align-top">
                  <p class="font-semibold text-slate-900 dark:text-slate-100">{{ row.title }}</p>
                  <div
                    class="mt-1.5 flex items-center gap-1.5 text-[11px] text-slate-600 dark:text-slate-300"
                  >
                    <span
                      class="inline-flex items-center gap-1 rounded border border-slate-200/90 bg-white px-1.5 py-0.2 font-medium text-slate-700 dark:border-white/12 dark:bg-slate-800 dark:text-slate-200"
                    >
                      <ScholarSourceEmblems :source="row.source" />
                      <span>{{ row.source }}</span>
                    </span>
                    <span class="tabular-nums">{{ row.year }}</span>
                  </div>
                </td>

                <td v-for="col in MATRIX_COLUMNS" :key="col.key" class="px-2.5 py-2.5 align-top">
                  <button
                    type="button"
                    :data-test="`demo-matrix-cell-${row.id}-${col.key}`"
                    :aria-pressed="
                      selectedMatrixKey.rowId === row.id && selectedMatrixKey.colKey === col.key
                    "
                    class="block w-full cursor-pointer rounded-lg p-1.5 text-left leading-relaxed text-slate-700 transition-colors focus-visible:outline-2 focus-visible:outline-sky-500 dark:text-slate-200"
                    :class="
                      selectedMatrixKey.rowId === row.id && selectedMatrixKey.colKey === col.key
                        ? 'bg-cyan-50/90 ring-1 ring-cyan-400/70 dark:bg-cyan-950/50 dark:ring-cyan-400/50'
                        : 'hover:bg-sky-500/8 dark:hover:bg-sky-400/10'
                    "
                    @click="selectMatrixCell(row, col.key)"
                  >
                    {{ row[col.key].text }}
                  </button>
                </td>
              </tr>
            </tbody>
          </table>
        </div>

        <!-- 底部停靠式原文定位青蓝玻璃条 -->
        <div data-test="demo-matrix-provenance" class="vp-state-audited mt-4 rounded-[14px] p-3.5">
          <div class="flex flex-wrap items-center justify-between gap-2 text-xs">
            <p class="font-bold">
              原文定位 · {{ selectedMatrixCell.paperTitle }}（{{ selectedMatrixCell.columnLabel }} ·
              {{ selectedMatrixCell.section }}）
            </p>
            <span
              class="vp-state-verified inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-semibold"
            >
              <Check :size="11" :stroke-width="2.5" aria-hidden="true" />
              溯源锚点已锁定
            </span>
          </div>
          <p
            class="mt-2 font-mono text-[11.5px] leading-relaxed break-words text-slate-900 dark:text-slate-100"
          >
            “{{ selectedMatrixCell.quote }}”
          </p>
        </div>
      </section>

      <!-- 区块 5A：底部转化毛玻璃窄岛 -->
      <section
        aria-label="立即创建综述"
        class="vp-glass-tray flex flex-col items-center justify-between gap-3 px-5 py-3.5 sm:flex-row"
      >
        <div class="flex items-center gap-2.5 text-xs sm:text-[13px]">
          <img
            :src="auroraSparkleUrl"
            width="24"
            height="24"
            alt=""
            aria-hidden="true"
            class="size-6 shrink-0 object-contain select-none dark:brightness-95"
          />
          <p class="font-medium text-slate-800 dark:text-slate-100">
            准备好用你自己的研究课题生成句级可溯源综述了吗？新账号每月免费获得 3 篇完整额度。
          </p>
        </div>

        <RouterLink
          :to="ctaTarget"
          data-test="demo-bottom-cta"
          class="vp-cta-btn inline-flex h-9 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-[11px] px-4 text-xs font-semibold"
        >
          <span>{{ isAuthenticated ? "进入工作台" : "免费创建我的综述" }}</span>
          <ArrowRight :size="13" aria-hidden="true" />
        </RouterLink>
      </section>
    </main>

    <!-- 区块 5B：极简透明页脚 -->
    <footer class="border-t border-slate-200/60 py-5 dark:border-white/10">
      <div
        class="mx-auto flex max-w-[1160px] flex-wrap items-center justify-between gap-3 px-4 text-xs text-slate-600 sm:px-6 dark:text-slate-300"
      >
        <div class="flex items-center gap-2">
          <VeriPaperPrismLogo :size="20" />
          <span class="font-semibold text-slate-800 dark:text-slate-100">VeriPaper</span>
          <span aria-hidden="true">·</span>
          <span>证据驱动的文献综述工作台</span>
        </div>

        <div class="flex flex-wrap items-center gap-4">
          <RouterLink to="/" class="hover:text-slate-950 dark:hover:text-white">首页</RouterLink>
          <RouterLink :to="{ name: 'privacy' }" class="hover:text-slate-950 dark:hover:text-white">
            隐私政策
          </RouterLink>
          <RouterLink :to="{ name: 'terms' }" class="hover:text-slate-950 dark:hover:text-white">
            用户协议
          </RouterLink>
          <span data-test="demo-footer-version" class="tabular-nums" title="构建版本 · 提交 SHA">
            {{ APP_VERSION_LABEL }}
          </span>
        </div>
      </div>
    </footer>
  </div>
</template>
