<script setup lang="ts">
import { computed, ref, useId } from "vue";

import PipelineFiberConnector, { type FiberVariant } from "./PipelineFiberConnector.vue";
import VerifiedRosetteSeal from "./VerifiedRosetteSeal.vue";

interface AgentCardItem {
  title: string;
  progress: string;
  progressClass: string;
  desc: string;
}

const AGENT_CARDS: AgentCardItem[] = [
  {
    title: "论点抽取",
    progress: "84%",
    progressClass: "text-emerald-600 dark:text-emerald-400",
    desc: "扫描文献分块，抽取核心论点",
  },
  {
    title: "引文核验",
    progress: "62%",
    progressClass: "text-blue-600 dark:text-sky-400",
    desc: "交叉比对 Crossref 与 PubMed",
  },
  {
    title: "偏倚冲突检测",
    progress: "45%",
    progressClass: "text-amber-600 dark:text-amber-400",
    desc: "评估方法学异质性风险",
  },
  {
    title: "综述编织",
    progress: "20%",
    progressClass: "text-violet-600 dark:text-violet-400",
    desc: "起草结构化文献综述",
  },
];

const FIBER_VARIANTS: readonly FiberVariant[] = ["braid-a", "parallel", "braid-b"];

interface PrismaStageItem {
  title: string;
  line1: string;
  line2: string;
  summary: string;
  isFinal?: boolean;
}

const PRISMA_STAGES: PrismaStageItem[] = [
  {
    title: "检索识别",
    line1: "数据库初检",
    line2: "(n = 3,420)",
    summary: "4 库并发初检 · 3,420 篇 (100%)",
  },
  {
    title: "初筛去重",
    line1: "摘要 (1,840)",
    line2: "· 排除 (1,420)",
    summary: "跨库去重留存 · 1,840 篇 (53.8%)",
  },
  {
    title: "全文评估",
    line1: "核验 (420)",
    line2: "· 排除 (368)",
    summary: "全文资格精筛 · 420 篇 (12.3%)",
  },
  {
    title: "最终纳入",
    line1: "纳入证据合成",
    line2: "(n = 52)",
    summary: "证据合成纳入 · 52 篇 (精选 1.5%)",
    isFinal: true,
  },
];

interface PrismaBridgeItem {
  paths: readonly string[];
  gradStart: string;
  gradEnd: string;
  isFinalBridge?: boolean;
}

const PRISMA_BRIDGES: PrismaBridgeItem[] = [
  {
    paths: ["M 0 20 L 24 20", "M 0 28 L 24 28", "M 0 36 L 24 36"],
    gradStart: "#60A5FA",
    gradEnd: "#38BDF8",
  },
  {
    paths: ["M 0 24 L 24 24", "M 0 32 L 24 32"],
    gradStart: "#38BDF8",
    gradEnd: "#06B6D4",
  },
  {
    paths: ["M 0 28 L 24 28"],
    gradStart: "#22D3EE",
    gradEnd: "#10B981",
    isFinalBridge: true,
  },
];

const uid = useId();
const bridgeGradIds = PRISMA_BRIDGES.map((_, idx) => `${uid}-prisma-bridge-${idx}`);

const activePrismaStage = ref<number | null>(null);
const prismaSummary = computed(() =>
  activePrismaStage.value === null
    ? "3,420 → 52 篇纳入"
    : PRISMA_STAGES[activePrismaStage.value]!.summary,
);

interface GapMatrixRow {
  theme: string;
  evidence: string;
  gap: string;
  statusLabel: string;
  statusType: "verified" | "conflicting" | "validated" | "weaving";
}

const GAP_MATRIX_ROWS: GapMatrixRow[] = [
  {
    theme: "临床影像大语言模型诊断效能",
    evidence: "18 篇核心实证研究",
    gap: "2 项边界反例结论",
    statusLabel: "✓ 已核验 (94% 共识)",
    statusType: "verified",
  },
  {
    theme: "跨院区泛化性与域偏移控制",
    evidence: "12 项多中心临床试验",
    gap: "3 项冲突待复核研究",
    statusLabel: "▲ 需人工复核",
    statusType: "conflicting",
  },
  {
    theme: "盲法协议与偏倚风险缓解",
    evidence: "84 条句级论断已审计",
    gap: "0 虚构引文",
    statusLabel: "✦ 荟萃分析已验证",
    statusType: "validated",
  },
  {
    theme: "可复现性与诊断置信区间对齐",
    evidence: "OpenAlex & Crossref 审计",
    gap: "方法学异质性已评估",
    statusLabel: "◌ 综述编织 (20%)",
    statusType: "weaving",
  },
];
</script>

<template>
  <!-- 首屏非对称 2×2 四核能力 Bento 矩阵（严格遵守外 22px - 内距 8px = 内 14px 同心圆角公式） -->
  <section
    data-test="landing-bento-grid"
    aria-label="核心科研编排与核验能力总览"
    class="mx-auto mt-4 max-w-[1160px] space-y-3.5 text-left"
  >
    <!-- 第一行：7:5 非对称双托盘 -->
    <div class="grid grid-cols-1 gap-3.5 lg:grid-cols-12">
      <!-- 左上卡：4-Agent Pipeline（四智能体协同流水线 · 3 股差异化无缝流光光纤） -->
      <article class="vp-glass-tray p-3.5 sm:p-4 lg:col-span-7">
        <div class="flex flex-wrap items-start justify-between gap-2">
          <div>
            <h2 class="text-[14.5px] leading-snug font-bold tracking-tight text-slate-900 dark:text-slate-50">
              四智能体协同流水线
            </h2>
            <p class="mt-0.5 text-[11px] text-slate-600 dark:text-slate-400">
              自主文献合成与交叉核验 · 实时进度
            </p>
          </div>
          <span
            class="vp-state-verified inline-flex shrink-0 items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[11px] font-semibold"
          >
            <span class="size-1.5 rounded-full bg-emerald-500 shadow-[0_0_8px_rgba(16,185,129,0.85)]" aria-hidden="true" />
            实时合成
          </span>
        </div>

        <!-- 桌面/平板端：gap-0 无缝三线流光光纤系统 + 尾端成稿微缩卡 -->
        <div class="mt-2.5 hidden items-center justify-between gap-0 sm:flex">
          <template v-for="(agent, idx) in AGENT_CARDS" :key="agent.title">
            <div class="vp-glass-card flex min-h-[84px] min-w-0 flex-1 flex-col justify-between p-2.5">
              <div>
                <p class="text-[11.5px] leading-tight font-bold text-slate-900 dark:text-slate-100">
                  {{ agent.title }}
                </p>
                <p class="mt-0.5 text-[11.5px] font-bold tabular-nums" :class="agent.progressClass">
                  {{ agent.progress }}
                </p>
              </div>
              <p class="mt-1 text-[10px] leading-snug text-slate-600 dark:text-slate-400">
                {{ agent.desc }}
              </p>
            </div>
            <PipelineFiberConnector
              v-if="idx < AGENT_CARDS.length - 1"
              :variant="FIBER_VARIANTS[idx]"
              :stage-index="idx"
            />
          </template>

          <PipelineFiberConnector variant="tail" :stage-index="3" />

          <!-- 第 4 张卡片尾端微缩成稿文档指示（无缝接住 tail 流光丝） -->
          <div
            class="vp-glass-card flex h-12 w-8 shrink-0 flex-col justify-center gap-1 rounded-[8px] px-1.5 py-2 select-none"
            aria-hidden="true"
          >
            <span class="h-0.5 w-full rounded-full bg-slate-200 dark:bg-slate-600" />
            <span class="h-0.5 w-4/5 rounded-full bg-slate-200 dark:bg-slate-600" />
            <span class="h-0.5 w-full rounded-full bg-slate-200 dark:bg-slate-600" />
            <span class="h-0.5 w-3/5 rounded-full bg-emerald-400/70 dark:bg-emerald-400/60" />
          </div>
        </div>

        <!-- 移动端 390px：2×2 卡片流式网格，避免横向溢出 -->
        <div class="mt-3 grid grid-cols-2 gap-2.5 sm:hidden">
          <div
            v-for="agent in AGENT_CARDS"
            :key="`${agent.title}-mobile`"
            class="vp-glass-card flex flex-col justify-between p-3"
          >
            <div class="flex items-baseline justify-between gap-1">
              <p class="text-xs font-bold text-slate-900 dark:text-slate-100">{{ agent.title }}</p>
              <span class="text-xs font-bold tabular-nums" :class="agent.progressClass">{{ agent.progress }}</span>
            </div>
            <p class="mt-1.5 text-[11px] leading-snug text-slate-600 dark:text-slate-400">
              {{ agent.desc }}
            </p>
          </div>
        </div>
      </article>

      <!-- 右上卡：Interactive PRISMA Funnel（宽进严出 3→2→1 流光桥 + 悬停/聚焦留存率联动） -->
      <article class="vp-glass-tray p-3.5 sm:p-4 lg:col-span-5">
        <div class="flex flex-wrap items-start justify-between gap-2">
          <div>
            <h2 class="text-[14.5px] leading-snug font-bold tracking-tight text-slate-900 dark:text-slate-50">
              交互式 PRISMA 筛选漏斗
            </h2>
            <p class="mt-0.5 text-[11px] text-slate-600 dark:text-slate-400">
              PRISMA 2020 标准流程图 · 系统综述漏斗
            </p>
          </div>
          <span
            data-test="prisma-funnel-summary"
            class="text-[12px] font-bold tracking-tight tabular-nums transition-colors"
            :class="
              activePrismaStage === null
                ? 'text-slate-800 dark:text-emerald-300'
                : 'text-sky-700 dark:text-emerald-300'
            "
          >
            {{ prismaSummary }}
          </span>
        </div>

        <div class="mt-2.5 grid grid-cols-2 gap-2 sm:flex sm:items-stretch sm:gap-0">
          <template v-for="(stage, idx) in PRISMA_STAGES" :key="stage.title">
            <div
              data-test="prisma-stage-card"
              data-vp-interactive
              tabindex="0"
              class="relative flex min-h-[84px] flex-1 cursor-default flex-col justify-between overflow-hidden rounded-[14px] p-2 transition-all outline-none focus-visible:ring-2 focus-visible:ring-sky-500"
              :class="[
                stage.isFinal
                  ? 'border border-[#5EEAD4] bg-[#E8FBF3] shadow-[0_0_20px_rgba(16,185,129,0.18)] dark:border-emerald-400/60 dark:bg-emerald-950/45 dark:shadow-[0_0_24px_rgba(16,185,129,0.25)]'
                  : 'vp-glass-card',
                activePrismaStage !== null && idx <= activePrismaStage
                  ? stage.isFinal
                    ? '!border-emerald-400 shadow-[0_0_24px_rgba(16,185,129,0.34)]'
                    : '!border-sky-400/80 shadow-[0_0_16px_rgba(56,189,248,0.24)] dark:!border-sky-400/60'
                  : '',
              ]"
              @mouseenter="activePrismaStage = idx"
              @mouseleave="activePrismaStage = null"
              @focusin="activePrismaStage = idx"
              @focusout="activePrismaStage = null"
            >
              <!-- 阶段卡顶棱周期微光（仅驱动 opacity，零重排） -->
              <span
                class="vp-prisma-stage-glow pointer-events-none absolute inset-x-2 top-0 h-[2px] rounded-full"
                :class="stage.isFinal ? 'bg-emerald-400/90' : 'bg-sky-400/85 dark:bg-cyan-300/80'"
                :style="{ '--stage-delay': `${idx * 1.1}s` }"
                aria-hidden="true"
              />
              <span
                v-if="stage.isFinal"
                class="vp-prisma-stage-glow pointer-events-none absolute inset-0 rounded-[14px] bg-emerald-400/12"
                :style="{ '--stage-delay': `${idx * 1.1}s` }"
                aria-hidden="true"
              />

              <p
                class="relative text-[11.5px] font-bold"
                :class="
                  stage.isFinal
                    ? 'text-[#065F46] dark:text-[#6EE7B7]'
                    : 'text-slate-900 dark:text-slate-100'
                "
              >
                {{ stage.title }}
              </p>
              <p
                class="relative mt-1 text-[10px] leading-snug"
                :class="
                  stage.isFinal
                    ? 'text-[#047857] dark:text-emerald-200'
                    : 'text-slate-600 dark:text-slate-400'
                "
              >
                <span class="block whitespace-nowrap">{{ stage.line1 }}</span>
                <span class="block whitespace-nowrap tabular-nums" :class="stage.isFinal ? 'font-semibold' : ''">
                  {{ stage.line2 }}
                </span>
              </p>
            </div>

            <!-- 宽进严出 3 → 2 → 1 流光筛选桥（sm 以上无缝连接卡片） -->
            <div
              v-if="idx < PRISMA_BRIDGES.length"
              data-test="prisma-flow-bridge"
              class="relative hidden w-6 shrink-0 items-center justify-center sm:flex"
              aria-hidden="true"
            >
              <svg viewBox="0 0 24 56" preserveAspectRatio="none" class="pointer-events-none absolute inset-0 size-full">
                <defs>
                  <linearGradient :id="bridgeGradIds[idx]" x1="0%" y1="50%" x2="100%" y2="50%">
                    <stop offset="0%" :stop-color="PRISMA_BRIDGES[idx]!.gradStart" />
                    <stop offset="100%" :stop-color="PRISMA_BRIDGES[idx]!.gradEnd" />
                  </linearGradient>
                </defs>

                <path
                  v-for="(d, lineIdx) in PRISMA_BRIDGES[idx]!.paths"
                  :key="`track-${lineIdx}`"
                  :d="d"
                  fill="none"
                  :stroke="`url(#${bridgeGradIds[idx]})`"
                  stroke-width="1.4"
                  :stroke-opacity="activePrismaStage !== null && idx < activePrismaStage ? '0.65' : '0.28'"
                />

                <path
                  v-for="(d, lineIdx) in PRISMA_BRIDGES[idx]!.paths"
                  :key="`pulse-${lineIdx}`"
                  data-test="prisma-bridge-pulse"
                  class="vp-prisma-pulse"
                  :d="d"
                  fill="none"
                  :stroke="`url(#${bridgeGradIds[idx]})`"
                  pathLength="36"
                  stroke-width="2"
                  stroke-linecap="round"
                  stroke-dasharray="10 26"
                  :style="{ '--prisma-delay': `${(idx * 0.45 - lineIdx * 0.55).toFixed(2)}s` }"
                />
              </svg>

              <span
                class="relative z-10 inline-flex size-4.5 items-center justify-center rounded-full border backdrop-blur-xs transition-all"
                :class="[
                  PRISMA_BRIDGES[idx]!.isFinalBridge
                    ? 'border-emerald-300/85 bg-emerald-50/90 text-emerald-700 shadow-[0_0_10px_rgba(16,185,129,0.28)] dark:border-emerald-400/45 dark:bg-emerald-950/75 dark:text-emerald-300'
                    : 'border-sky-200/90 bg-white/88 text-sky-600 shadow-[0_0_8px_rgba(56,189,248,0.22)] dark:border-sky-400/35 dark:bg-slate-900/75 dark:text-sky-300',
                  activePrismaStage !== null && idx < activePrismaStage ? 'scale-105 brightness-110' : '',
                ]"
              >
                <svg width="9" height="9" viewBox="0 0 12 12" fill="none">
                  <path
                    d="M2.5 6h6.8M6.8 3.5L9.5 6 6.8 8.5"
                    stroke="currentColor"
                    stroke-width="1.7"
                    stroke-linecap="round"
                    stroke-linejoin="round"
                  />
                </svg>
              </span>
            </div>
          </template>
        </div>
      </article>
    </div>

    <!-- 第二行：4:8 非对称双托盘 -->
    <div class="grid grid-cols-1 gap-3.5 lg:grid-cols-12">
      <!-- 左下卡：4-State Citation Verification Seal（四态引文核验印章） -->
      <article class="vp-glass-tray flex flex-col justify-between p-3.5 sm:p-4 lg:col-span-4">
        <div class="flex items-start justify-between gap-2">
          <div>
            <h2 class="text-[14.5px] leading-snug font-bold tracking-tight text-slate-900 dark:text-slate-50">
              四态引文核验印章
            </h2>
            <p class="mt-0.5 text-[12.5px] font-bold text-slate-800 tabular-nums dark:text-slate-200">
              <span class="dark:text-emerald-400">98.6% 已核验</span> · 0 虚构 DOI
            </p>
            <p class="mt-0.5 text-[10.5px] text-slate-600 dark:text-slate-400">
              句级引文真实性审计
            </p>
          </div>
          <VerifiedRosetteSeal />
        </div>

        <div class="mt-2.5 flex flex-col gap-1.5">
          <div class="grid grid-cols-2 gap-1.5">
            <div class="vp-state-verified rounded-[10px] px-2.5 py-1.5">
              <p class="text-[10.5px] leading-snug font-bold">✓ 已核验 (94% 共识)</p>
              <p class="mt-0.5 text-[9.5px] opacity-85">[陈林 等, 2025 #12]</p>
            </div>
            <div class="vp-state-conflicting rounded-[10px] px-2.5 py-1.5">
              <p class="text-[10.5px] leading-snug font-bold">⚠ 存在冲突 (3 项研究)</p>
              <p class="mt-0.5 text-[9.5px] opacity-85">[赵与金, 2024 #24]</p>
            </div>
            <div class="vp-state-validated rounded-[10px] px-2.5 py-1.5">
              <p class="text-[10.5px] leading-snug font-bold">✦ 荟萃分析已验证</p>
              <p class="mt-0.5 text-[9.5px] opacity-85">[Lancet DH 2025]</p>
            </div>
            <div class="vp-state-audited rounded-[10px] px-2.5 py-1.5">
              <p class="text-[10.5px] leading-snug font-bold">✓ Crossref &amp; OpenAlex</p>
              <p class="mt-0.5 text-[9.5px] opacity-85">[DOI 双源审计通过]</p>
            </div>
          </div>

          <div
            class="rounded-t-[8px] rounded-b-[13px] border border-slate-200/80 bg-white/95 px-2.5 py-1.5 text-[10.5px] leading-snug text-slate-700 shadow-2xs dark:border-white/10 dark:bg-slate-900/80 dark:text-slate-300"
          >
            <span class="font-semibold text-slate-900 dark:text-slate-100">[论点 1]</span>
            大语言模型在跨临床场景识别急性颅内病灶时达到 91.4% 诊断敏感度…
          </div>
        </div>
      </article>

      <!-- 右下卡：Structured Gap Matrix（结构化研究空白矩阵） -->
      <article class="vp-glass-tray p-3.5 sm:p-4 lg:col-span-8">
        <div>
          <h2 class="text-[14.5px] leading-snug font-bold tracking-tight text-slate-900 dark:text-slate-50">
            结构化研究空白矩阵
          </h2>
          <p class="mt-0.5 text-[11px] text-slate-600 dark:text-slate-400">
            自动化证据合成与领域研究空白对齐
          </p>
        </div>

        <div
          class="mt-2.5 overflow-x-auto rounded-[14px] border border-slate-200/80 bg-white/88 shadow-[0_3px_10px_-3px_rgba(15,23,42,0.06)] dark:border-white/10 dark:bg-[#111B2E]/75"
        >
          <table class="w-full min-w-[600px] border-collapse text-left text-[11px]">
            <thead>
              <tr class="border-b border-slate-200/80 bg-slate-50/80 text-slate-700 dark:border-white/10 dark:bg-slate-800/55 dark:text-slate-200">
                <th class="px-3.5 py-1.5 font-semibold">研究主题 / 核心论点</th>
                <th class="px-3 py-1.5 font-semibold">支撑证据</th>
                <th class="px-3 py-1.5 font-semibold">冲突 / 研究空白</th>
                <th class="px-3 py-1.5 font-semibold">合成状态</th>
              </tr>
            </thead>
            <tbody class="divide-y divide-slate-200/70 dark:divide-white/8">
              <tr v-for="row in GAP_MATRIX_ROWS" :key="row.theme" class="transition-colors hover:bg-slate-50/70 dark:hover:bg-white/[0.03]">
                <td class="px-3.5 py-1.5 font-medium text-slate-900 dark:text-slate-100">
                  {{ row.theme }}
                </td>
                <td class="px-3 py-1.5 text-slate-600 dark:text-slate-300">
                  {{ row.evidence }}
                </td>
                <td class="px-3 py-1.5 text-slate-600 dark:text-slate-300">
                  {{ row.gap }}
                </td>
                <td class="px-3 py-1.5">
                  <span
                    class="inline-flex items-center rounded-full px-2 py-0.5 text-[10px] font-semibold whitespace-nowrap"
                    :class="{
                      'vp-state-verified': row.statusType === 'verified',
                      'vp-state-conflicting': row.statusType === 'conflicting',
                      'vp-state-validated': row.statusType === 'validated',
                      'border border-slate-300/80 bg-slate-100/90 text-slate-700 dark:border-white/15 dark:bg-slate-800/80 dark:text-slate-300':
                        row.statusType === 'weaving',
                    }"
                  >
                    {{ row.statusLabel }}
                  </span>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </article>
    </div>
  </section>
</template>
