<script setup lang="ts">
import { computed, onBeforeUnmount, ref } from "vue";
import {
  ArrowRight,
  Check,
  CheckCircle2,
  Circle,
  Download,
  FileCheck2,
  HelpCircle,
  Loader2,
  Pause,
  Play,
  Quote,
  Sparkles,
  Table2,
  X,
} from "lucide-vue-next";

import { Button } from "@/components/ui/button";
import { toastInfo } from "@/lib/toast";
import {
  DEMO_AGENT_STAGES,
  DEMO_CITATIONS,
  DEMO_CSL_OPTIONS,
  DEMO_MATRIX_ROWS,
  DEMO_SCREENING_PAPERS,
  type DemoCslStyle,
  type DemoVerdict,
} from "./landing-demo-data";

export type ShowcaseTab = "prisma" | "matrix" | "review";

const props = withDefaults(
  defineProps<{
    activeTab?: ShowcaseTab;
  }>(),
  {
    activeTab: "review",
  },
);

const emit = defineEmits<{
  (event: "update:activeTab", value: ShowcaseTab): void;
  (event: "start"): void;
}>();

const currentTab = computed({
  get: () => props.activeTab,
  set: (value: ShowcaseTab) => emit("update:activeTab", value),
});

const TABS: { id: ShowcaseTab; label: string; icon: typeof FileCheck2 }[] = [
  { id: "prisma", label: "PRISMA 2020 智能筛选", icon: Sparkles },
  { id: "matrix", label: "矩阵提取与智能体", icon: Table2 },
  { id: "review", label: "可溯源综述与 CSL 导出", icon: FileCheck2 },
];

// ===== Tab 1：PRISMA 2020 实时交互状态 =====
// 基础背景已纳入 16 篇 + 示范列表中初始纳入的 2 篇 = 默认展示「最终纳入 18 篇」
const BASE_INCLUDED_OFFSET = 16;
const verdicts = ref<Record<string, DemoVerdict>>(
  Object.fromEntries(DEMO_SCREENING_PAPERS.map((paper) => [paper.id, paper.initialVerdict])),
);

const includedCount = computed(() => {
  const inDemo = Object.values(verdicts.value).filter((v) => v === "include").length;
  return BASE_INCLUDED_OFFSET + inDemo;
});

function setVerdict(paperId: string, next: DemoVerdict) {
  stopReplay();
  verdicts.value = { ...verdicts.value, [paperId]: next };
}

// ===== Tab 2：矩阵单元格原文定位状态 =====
interface SelectedCell {
  paperTitle: string;
  columnLabel: string;
  section: string;
  quote: string;
}
const selectedCell = ref<SelectedCell | null>(null);

function inspectCell(paperTitle: string, columnLabel: string, cell: { section: string; quote: string }) {
  stopReplay();
  selectedCell.value = {
    paperTitle,
    columnLabel,
    section: cell.section,
    quote: cell.quote,
  };
}

// ===== Tab 3：可溯源综述 & CSL 样式内联切换 =====
const selectedCsl = ref<DemoCslStyle>("gbt7714");
const activeCitationIndex = ref<number>(1);
const exportNotice = ref(false);

const activeCitation = computed(
  () => DEMO_CITATIONS.find((item) => item.index === activeCitationIndex.value) ?? DEMO_CITATIONS[0],
);

function triggerExportHint() {
  stopReplay();
  exportNotice.value = true;
  toastInfo("示范模式仅预览，注册后可上传并导出自定义 .docx 模板");
}

// ===== 自动流程回放（真实研究流程 4 步演示，用户随时可接管） =====
const replaying = ref(false);
const replayStep = ref(0);
let replayTimer: ReturnType<typeof setInterval> | null = null;

const REPLAY_STEPS: { label: string; apply: () => void }[] = [
  {
    label: "1/4 · PRISMA 多库初筛纳入文献",
    apply: () => {
      currentTab.value = "prisma";
      verdicts.value = {
        ...verdicts.value,
        p3: "include",
      };
    },
  },
  {
    label: "2/4 · 四阶段 Agent 提取结构化证据",
    apply: () => {
      currentTab.value = "matrix";
      const row = DEMO_MATRIX_ROWS[0];
      selectedCell.value = {
        paperTitle: row.title,
        columnLabel: "主要结论",
        section: row.finding.section,
        quote: row.finding.quote,
      };
    },
  },
  {
    label: "3/4 · 句级引用绑定与 Crossref 核验",
    apply: () => {
      currentTab.value = "review";
      activeCitationIndex.value = 1;
      selectedCsl.value = "gbt7714";
    },
  },
  {
    label: "4/4 · 切换引用标准并锚定第 [2] 条证据",
    apply: () => {
      currentTab.value = "review";
      activeCitationIndex.value = 2;
      selectedCsl.value = "apa";
    },
  },
];

function stopReplay() {
  if (!replaying.value) return;
  replaying.value = false;
  if (replayTimer) {
    clearInterval(replayTimer);
    replayTimer = null;
  }
}

function toggleReplay() {
  if (replaying.value) {
    stopReplay();
    return;
  }
  replaying.value = true;
  replayStep.value = 0;
  REPLAY_STEPS[0].apply();
  replayTimer = setInterval(() => {
    const next = (replayStep.value + 1) % REPLAY_STEPS.length;
    replayStep.value = next;
    REPLAY_STEPS[next].apply();
  }, 2800);
}

function selectTabManual(tab: ShowcaseTab) {
  stopReplay();
  currentTab.value = tab;
}

onBeforeUnmount(() => {
  if (replayTimer) {
    clearInterval(replayTimer);
    replayTimer = null;
  }
});
</script>

<template>
  <!-- 双层磨砂交互式工作台展示托盘（外层 .vp-glass-tray 22px，内层子卡 .vp-glass-card 14px） -->
  <div
    data-test="landing-showcase"
    class="vp-glass-tray mx-auto w-full max-w-[1160px] p-4 text-left sm:p-5"
  >
    <!-- 顶部标题行与播放演示按钮 -->
    <div class="flex flex-wrap items-start justify-between gap-3">
      <div>
        <h2 class="text-base leading-snug font-bold tracking-tight text-slate-900 dark:text-slate-50">
          交互式实景工作台预览
        </h2>
        <p class="mt-0.5 text-xs text-slate-600 dark:text-slate-400">
          可溯源综述与证据合成 · 实时交互沙盒
        </p>
      </div>

      <button
        type="button"
        data-test="showcase-replay-toggle"
        :aria-pressed="replaying"
        class="inline-flex h-8 items-center gap-1.5 rounded-[10px] border px-3 text-xs font-semibold transition-colors"
        :class="
          replaying
            ? 'border-emerald-400/70 bg-emerald-500/12 text-emerald-700 dark:border-emerald-400/50 dark:bg-emerald-500/15 dark:text-emerald-300'
            : 'border-slate-200/90 bg-white/85 text-slate-800 shadow-2xs hover:bg-white dark:border-white/15 dark:bg-slate-800/80 dark:text-slate-100 dark:hover:bg-slate-800'
        "
        @click="toggleReplay"
      >
        <Pause v-if="replaying" :size="12" aria-hidden="true" />
        <Play v-else :size="12" aria-hidden="true" />
        <span>{{ replaying ? REPLAY_STEPS[replayStep].label : "播放流程演示" }}</span>
      </button>
    </div>

    <!-- 三胶囊分段切换槽（默认激活第 3 个：可溯源综述与 CSL 导出） -->
    <div
      class="mt-3.5 inline-flex max-w-full flex-wrap items-center gap-1 rounded-2xl border border-white/80 bg-slate-200/60 p-1 sm:rounded-full dark:border-white/10 dark:bg-slate-900/75"
      role="tablist"
      aria-label="产品能力交互预览"
    >
      <button
        v-for="tab in TABS"
        :key="tab.id"
        type="button"
        role="tab"
        :data-test="`showcase-tab-${tab.id}`"
        :aria-selected="currentTab === tab.id"
        class="relative inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-medium transition-all"
        :class="
          currentTab === tab.id
            ? 'bg-white font-semibold text-slate-900 shadow-xs ring-1 ring-emerald-400/50 dark:bg-slate-800 dark:text-slate-50 dark:ring-emerald-400/45'
            : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100'
        "
        @click="selectTabManual(tab.id)"
      >
        <span
          v-if="currentTab === tab.id"
          class="size-2 shrink-0 rounded-full bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.85)]"
          aria-hidden="true"
        />
        <component :is="tab.icon" v-else :size="13" aria-hidden="true" />
        <span>{{ tab.label }}</span>
      </button>
    </div>

    <!-- ==================== TAB 1：PRISMA 2020 智能筛选 ==================== -->
    <div
      v-if="currentTab === 'prisma'"
      key="panel-prisma"
      data-test="showcase-panel-prisma"
      class="mt-4 space-y-3"
    >
      <div class="vp-glass-card flex flex-wrap items-center gap-2 px-3.5 py-2.5 text-xs">
        <span class="text-slate-600 dark:text-slate-300">
          多库检索 <strong class="font-semibold text-slate-900 tabular-nums dark:text-slate-50">1,248</strong> 篇
        </span>
        <ArrowRight :size="12" class="text-slate-400 dark:text-slate-500" aria-hidden="true" />
        <span class="text-slate-600 dark:text-slate-300">
          自动去重 <strong class="font-semibold text-slate-900 tabular-nums dark:text-slate-50">892</strong> 篇
        </span>
        <ArrowRight :size="12" class="text-slate-400 dark:text-slate-500" aria-hidden="true" />
        <span class="text-slate-600 dark:text-slate-300">
          标题/摘要初筛 <strong class="font-semibold text-slate-900 tabular-nums dark:text-slate-50">64</strong> 篇
        </span>
        <ArrowRight :size="12" class="text-slate-400 dark:text-slate-500" aria-hidden="true" />
        <span
          data-test="prisma-included-counter"
          class="vp-state-verified inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 font-semibold tabular-nums"
        >
          最终纳入 {{ includedCount }} 篇
        </span>
        <span class="ml-auto hidden text-[11px] text-slate-500 sm:inline dark:text-slate-400">
          试着点击右侧「纳入 / 排除」按钮，观察计数实时联动
        </span>
      </div>

      <ul class="vp-glass-card divide-y divide-slate-200/75 overflow-hidden dark:divide-white/8">
        <li
          v-for="paper in DEMO_SCREENING_PAPERS"
          :key="paper.id"
          :data-test="`demo-paper-${paper.id}`"
          class="flex flex-col justify-between gap-3 px-4 py-3 transition-colors hover:bg-sky-500/[0.03] sm:flex-row sm:items-center dark:hover:bg-white/[0.02]"
        >
          <div class="min-w-0 flex-1">
            <div class="flex flex-wrap items-center gap-2">
              <span
                class="vp-state-validated inline-flex items-center rounded-md px-1.5 py-0.5 text-[11px] font-semibold tabular-nums"
              >
                优先级 {{ paper.score }}%
              </span>
              <span class="text-sm font-semibold text-slate-900 dark:text-slate-100">
                {{ paper.title }}
              </span>
            </div>
            <div class="mt-1 flex flex-wrap items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
              <span class="tabular-nums">{{ paper.year }}</span>
              <span>·</span>
              <span>{{ paper.venue }}</span>
              <span
                class="rounded border border-slate-200/90 bg-slate-50 px-1.5 py-0.2 text-[10px] font-medium text-slate-700 dark:border-white/10 dark:bg-slate-800/80 dark:text-slate-300"
              >
                {{ paper.source }}
              </span>
            </div>
            <p class="mt-1.5 text-xs leading-relaxed text-slate-600 dark:text-slate-300">
              <span class="font-semibold text-sky-700 dark:text-sky-300">AI 初筛理由：</span>{{ paper.reason }}
            </p>
          </div>

          <div class="flex shrink-0 items-center gap-1.5" role="group" :aria-label="`筛选决策：${paper.title}`">
            <button
              type="button"
              :data-test="`demo-verdict-${paper.id}-include`"
              :aria-pressed="verdicts[paper.id] === 'include'"
              class="inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-xs font-medium transition-colors"
              :class="
                verdicts[paper.id] === 'include'
                  ? 'border-emerald-700 bg-emerald-700 text-white dark:border-emerald-400 dark:bg-emerald-500 dark:text-slate-950'
                  : 'border-slate-200/90 bg-white text-slate-700 hover:border-emerald-500/45 hover:text-emerald-700 dark:border-white/12 dark:bg-slate-800/85 dark:text-slate-300 dark:hover:border-emerald-400/50 dark:hover:text-emerald-300'
              "
              @click="setVerdict(paper.id, 'include')"
            >
              <Check :size="12" aria-hidden="true" />
              纳入
            </button>
            <button
              type="button"
              :data-test="`demo-verdict-${paper.id}-maybe`"
              :aria-pressed="verdicts[paper.id] === 'maybe'"
              class="inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-xs font-medium transition-colors"
              :class="
                verdicts[paper.id] === 'maybe'
                  ? 'border-[#F6C87A] bg-[#FEF4E2] text-[#92400E] dark:border-amber-400/45 dark:bg-amber-500/20 dark:text-amber-200'
                  : 'border-slate-200/90 bg-white text-slate-700 hover:border-amber-400/50 hover:text-amber-800 dark:border-white/12 dark:bg-slate-800/85 dark:text-slate-300 dark:hover:border-amber-400/45 dark:hover:text-amber-200'
              "
              @click="setVerdict(paper.id, 'maybe')"
            >
              <HelpCircle :size="12" aria-hidden="true" />
              待定
            </button>
            <button
              type="button"
              :data-test="`demo-verdict-${paper.id}-exclude`"
              :aria-pressed="verdicts[paper.id] === 'exclude'"
              class="inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-xs font-medium transition-colors"
              :class="
                verdicts[paper.id] === 'exclude'
                  ? 'border-rose-300 bg-rose-50 text-rose-800 dark:border-rose-400/45 dark:bg-rose-500/20 dark:text-rose-200'
                  : 'border-slate-200/90 bg-white text-slate-700 hover:border-rose-300 hover:text-rose-700 dark:border-white/12 dark:bg-slate-800/85 dark:text-slate-300 dark:hover:border-rose-400/45 dark:hover:text-rose-200'
              "
              @click="setVerdict(paper.id, 'exclude')"
            >
              <X :size="12" aria-hidden="true" />
              排除
            </button>
          </div>
        </li>
      </ul>
    </div>

    <!-- ==================== TAB 2：文献提取表格 & 多智能体编排 ==================== -->
    <div
      v-else-if="currentTab === 'matrix'"
      key="panel-matrix"
      data-test="showcase-panel-matrix"
      class="mt-4 space-y-3"
    >
      <div class="vp-glass-card flex flex-wrap items-center gap-2 px-3.5 py-2.5 text-xs">
        <template v-for="(stage, idx) in DEMO_AGENT_STAGES" :key="stage.id">
          <span
            class="inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 font-medium"
            :class="
              stage.status === 'done'
                ? 'vp-state-verified'
                : stage.status === 'active'
                  ? 'vp-state-conflicting'
                  : 'border border-slate-200/80 bg-slate-100/80 text-slate-600 dark:border-white/12 dark:bg-slate-800/80 dark:text-slate-300'
            "
          >
            <CheckCircle2 v-if="stage.status === 'done'" :size="12" aria-hidden="true" />
            <Loader2
              v-else-if="stage.status === 'active'"
              :size="12"
              class="animate-spin motion-reduce:animate-none"
              aria-hidden="true"
            />
            <Circle v-else :size="11" aria-hidden="true" />
            {{ stage.label }}
          </span>
          <ArrowRight
            v-if="idx < DEMO_AGENT_STAGES.length - 1"
            :size="12"
            class="text-slate-400 dark:text-slate-500"
            aria-hidden="true"
          />
        </template>
      </div>

      <div class="vp-glass-card overflow-x-auto">
        <table class="w-full min-w-[780px] border-collapse text-left text-xs">
          <thead>
            <tr class="border-b border-slate-200/80 bg-slate-50/75 text-slate-700 dark:border-white/10 dark:bg-slate-800/50 dark:text-slate-200">
              <th class="w-60 px-3.5 py-2.5 font-semibold">文献标题 &amp; 来源库</th>
              <th class="px-3.5 py-2.5 font-semibold">核心方法</th>
              <th class="px-3.5 py-2.5 font-semibold">样本 / 数据集</th>
              <th class="px-3.5 py-2.5 font-semibold">主要结论</th>
              <th class="px-3.5 py-2.5 font-semibold">局限性</th>
            </tr>
          </thead>
          <tbody class="divide-y divide-slate-200/75 dark:divide-white/8">
            <tr v-for="row in DEMO_MATRIX_ROWS" :key="row.id">
              <td class="px-3.5 py-3 align-top">
                <p class="font-semibold text-slate-900 dark:text-slate-100">{{ row.title }}</p>
                <div class="mt-1 flex items-center gap-1.5 text-[11px] text-slate-500 dark:text-slate-400">
                  <span class="rounded border border-slate-200/90 bg-slate-50 px-1.5 py-0.2 font-medium text-slate-700 dark:border-white/10 dark:bg-slate-800 dark:text-slate-300">
                    {{ row.source }}
                  </span>
                  <span class="tabular-nums">{{ row.year }}</span>
                </div>
              </td>

              <td
                v-for="col in [
                  { key: 'method', label: '核心方法', data: row.method },
                  { key: 'sample', label: '样本 / 数据集', data: row.sample },
                  { key: 'finding', label: '主要结论', data: row.finding },
                  { key: 'limitation', label: '局限性', data: row.limitation },
                ] as const"
                :key="col.key"
                class="group relative px-3.5 py-3 align-top"
              >
                <button
                  type="button"
                  :data-test="`matrix-cell-${row.id}-${col.key}`"
                  class="block w-full rounded-lg p-1.5 text-left leading-relaxed text-slate-700 transition-colors hover:bg-sky-500/8 focus-visible:outline-2 focus-visible:outline-sky-500 dark:text-slate-200 dark:hover:bg-sky-400/10"
                  @click="inspectCell(row.title, col.label, col.data)"
                >
                  {{ col.data.text }}
                  <span
                    class="pointer-events-none mt-1.5 inline-flex items-center gap-1 rounded bg-slate-900 px-1.5 py-0.5 text-[10px] font-medium text-white opacity-80 transition-opacity [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover:opacity-100 [@media(hover:hover)]:group-focus-within:opacity-100 motion-reduce:transition-none dark:bg-slate-100 dark:text-slate-900"
                  >
                    点击定位至原文片段
                  </span>
                </button>
              </td>
            </tr>
          </tbody>
        </table>
      </div>

      <div
        v-if="selectedCell"
        data-test="matrix-quote-panel"
        class="vp-state-audited flex items-start justify-between gap-3 rounded-[14px] px-3.5 py-2.5 text-xs"
      >
        <div class="min-w-0">
          <p class="font-semibold">
            原文定位 · {{ selectedCell.paperTitle }}（{{ selectedCell.columnLabel }} · {{ selectedCell.section }}）
          </p>
          <p class="mt-1 rounded-lg border border-sky-200/80 bg-white/85 px-2.5 py-1.5 font-mono text-[11px] leading-relaxed text-slate-800 dark:border-cyan-400/25 dark:bg-slate-900/80 dark:text-slate-200">
            “{{ selectedCell.quote }}”
          </p>
        </div>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label="关闭原文片段"
          class="shrink-0 text-slate-600 hover:bg-black/5 hover:text-slate-900 dark:text-slate-300 dark:hover:bg-white/10"
          @click="selectedCell = null"
        >
          <X :size="14" aria-hidden="true" />
        </Button>
      </div>
    </div>

    <!-- ==================== TAB 3：可溯源综述与 CSL 导出（默认激活，1:1 对齐图 2） ==================== -->
    <div
      v-else
      key="panel-review"
      data-test="showcase-panel-review"
      class="mt-4 space-y-3"
    >
      <div
        v-if="exportNotice"
        data-test="demo-export-notice"
        class="vp-state-verified flex flex-wrap items-center justify-between gap-2 rounded-[14px] px-3.5 py-2 text-xs"
      >
        <span>
          已按 <strong>{{ DEMO_CSL_OPTIONS.find((o) => o.value === selectedCsl)?.label }}</strong> 样式就绪。免费注册后可上传任意高校/期刊 Word 模板并一键导出成稿。
        </span>
        <div class="flex items-center gap-2">
          <button
            type="button"
            class="font-semibold underline underline-offset-2"
            @click="emit('start')"
          >
            去免费体验 →
          </button>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label="关闭导出提示"
            data-test="demo-export-notice-close"
            class="hover:bg-emerald-500/15"
            @click="exportNotice = false"
          >
            <X :size="14" aria-hidden="true" />
          </Button>
        </div>
      </div>

      <!-- 左学术综述正文框 + 右证据溯源与 CSL 内联样式切换框 -->
      <div class="grid gap-4 lg:grid-cols-[1.12fr_1fr] lg:items-stretch">
        <article class="vp-glass-card flex flex-col justify-between p-4 sm:p-5">
          <div>
            <h3 class="text-sm font-bold text-slate-900 dark:text-slate-50">
              学术综述与句级引文溯源
            </h3>

            <div
              class="mt-3 rounded-[12px] border border-slate-200/85 bg-white p-4 text-[13.5px] leading-7 text-slate-800 shadow-2xs dark:border-white/10 dark:bg-[#0F172A]/85 dark:text-slate-200"
            >
              <p>
                近年来，基于大语言模型的自动化文献综述在生成流畅度上取得显著进展，但缺乏证据约束的自由生成仍面临严重的引文幻觉问题。实证评估显示，将双阶段混合检索与句级证据绑定相结合，并在成稿前接入 Crossref 与 OpenAlex 外部题录核验后，不可追溯引用率可由 18.6% 显著压降至 1.2%<button
                  type="button"
                  data-test="citation-marker-1"
                  :aria-pressed="activeCitationIndex === 1"
                  class="mx-0.5 inline-flex items-center rounded-md border px-1.5 py-0.2 align-baseline font-sans text-[11px] font-bold transition-all"
                  :class="
                    activeCitationIndex === 1
                      ? 'border-emerald-500/70 bg-emerald-500/15 text-emerald-700 shadow-[0_0_10px_rgba(16,185,129,0.28)] dark:border-emerald-400/60 dark:bg-emerald-500/20 dark:text-emerald-300'
                      : 'border-emerald-300/60 bg-emerald-500/8 text-emerald-700 hover:bg-emerald-500/15 dark:border-emerald-400/30 dark:text-emerald-300'
                  "
                  @click="activeCitationIndex = 1"
                >[1]⁺</button>。
              </p>
              <p class="mt-2.5">
                在文献筛选阶段，遵循 PRISMA 2020 规范的透明纳排流程同样是学术合规的核心前提。针对 12 项临床系统综述共 14,380 条候选记录的回溯实验表明，采用多智能体分工辩论与主动学习优先排序策略，可在维持 97.4% 高召回率的同时将人工审阅工作量降低 68.2%<button
                  type="button"
                  data-test="citation-marker-2"
                  :aria-pressed="activeCitationIndex === 2"
                  class="mx-0.5 inline-flex items-center rounded-md border px-1.5 py-0.2 align-baseline font-sans text-[11px] font-bold transition-all"
                  :class="
                    activeCitationIndex === 2
                      ? 'border-emerald-500/70 bg-emerald-500/15 text-emerald-700 shadow-[0_0_10px_rgba(16,185,129,0.28)] dark:border-emerald-400/60 dark:bg-emerald-500/20 dark:text-emerald-300'
                      : 'border-emerald-300/60 bg-emerald-500/8 text-emerald-700 hover:bg-emerald-500/15 dark:border-emerald-400/30 dark:text-emerald-300'
                  "
                  @click="activeCitationIndex = 2"
                >[2]⁺</button>，为高质量综述的规模化产出提供了可复现的工程路径。
              </p>
            </div>
          </div>

          <div class="mt-3.5 flex flex-wrap items-center justify-between gap-2">
            <button
              type="button"
              data-test="demo-export-docx"
              class="inline-flex h-8 items-center gap-2 rounded-[10px] border border-slate-200/90 bg-white px-3 text-xs font-semibold text-slate-800 shadow-2xs transition-colors hover:bg-slate-50 dark:border-white/15 dark:bg-slate-800 dark:text-slate-100 dark:hover:bg-slate-700"
              @click="triggerExportHint"
            >
              <span
                class="inline-flex size-4 items-center justify-center rounded-[4px] bg-blue-600 text-[9px] font-extrabold text-white"
                aria-hidden="true"
              >
                W
              </span>
              <span>.docx 模板导出</span>
              <Download :size="12" class="text-slate-500 dark:text-slate-400" aria-hidden="true" />
            </button>

            <span class="text-[11px] text-slate-500 dark:text-slate-400">
              点击 [1]⁺ / [2]⁺ 实时切换右侧原文证据
            </span>
          </div>
        </article>

        <!-- 右侧：来源溯源核验侧边栏（完全去除原生 <select>） -->
        <aside
          data-test="citation-verifier-panel"
          class="vp-glass-card flex flex-col justify-between p-4 sm:p-5"
        >
          <div>
            <div class="flex items-center justify-between gap-2">
              <span class="vp-state-verified inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-semibold">
                <Check :size="12" :stroke-width="2.4" aria-hidden="true" />
                DOI / Crossref 已核验
              </span>
              <span class="text-[11px] font-semibold text-slate-500 tabular-nums dark:text-slate-400">
                证据溯源
              </span>
            </div>

            <!-- 浅青蓝原文高亮引述盒 -->
            <div
              class="mt-3 rounded-[12px] border border-cyan-300/75 bg-cyan-50/75 p-3 text-xs dark:border-cyan-400/35 dark:bg-cyan-950/35"
            >
              <p class="flex items-center gap-1 text-[11px] font-bold text-slate-900 dark:text-cyan-200">
                <Quote :size="11" class="text-cyan-700 dark:text-cyan-300" aria-hidden="true" />
                原文高亮引述 [{{ activeCitation.index }}] · {{ activeCitation.locator }}
              </p>
              <p class="mt-1.5 leading-relaxed text-slate-800 dark:text-slate-200">
                “{{ activeCitation.quote }}”
              </p>
              <p class="mt-1.5 font-mono text-[10.5px] text-cyan-800 dark:text-cyan-300">
                — {{ activeCitation.authors }} · DOI: {{ activeCitation.doi }}
              </p>
            </div>
          </div>

          <!-- 下部内联竖线可点击 CSL 样式切换框 -->
          <div class="mt-3 rounded-[12px] border border-slate-200/85 bg-white/90 p-3 dark:border-white/10 dark:bg-slate-900/75">
            <div class="flex flex-wrap items-center gap-x-1.5 gap-y-1 text-[11px]">
              <span class="font-semibold text-slate-700 dark:text-slate-200">CSL 样式：</span>
              <div class="inline-flex flex-wrap items-center gap-x-1.5 gap-y-0.5" role="group" aria-label="CSL 引用格式切换">
                <template v-for="(opt, idx) in DEMO_CSL_OPTIONS" :key="opt.value">
                  <button
                    type="button"
                    :data-test="`demo-csl-btn-${opt.value}`"
                    :aria-pressed="selectedCsl === opt.value"
                    class="rounded px-0.5 transition-colors focus-visible:outline-2 focus-visible:outline-emerald-500"
                    :class="
                      selectedCsl === opt.value
                        ? 'font-bold text-emerald-700 dark:text-emerald-400'
                        : 'font-medium text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100'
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

            <p
              data-test="demo-csl-output"
              class="mt-2 font-mono text-[11px] leading-relaxed break-words text-slate-700 dark:text-slate-300"
            >
              {{ activeCitation.formatted[selectedCsl] }}
            </p>
          </div>
        </aside>
      </div>
    </div>
  </div>
</template>
