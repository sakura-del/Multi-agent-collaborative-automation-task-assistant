<script setup lang="ts">
import { computed, useId } from "vue";
import { useRoute } from "vue-router";
import {
  ArrowRight,
  Check,
  FileCheck2,
  Filter,
  Moon,
  ShieldCheck,
  Sparkles,
  Sun,
} from "lucide-vue-next";

import agentBiasUrl from "@/assets/glass/agents/agent-bias-detector.webp";
import agentCitationUrl from "@/assets/glass/agents/agent-citation-validator.webp";
import agentClaimUrl from "@/assets/glass/agents/agent-claim-extractor.webp";
import agentSynthesisUrl from "@/assets/glass/agents/agent-synthesis-weaver.webp";
import constellationMeshUrl from "@/assets/glass/auth-constellation-mesh.webp";
import AgentProgressBadge, { type AgentBadgeKind } from "@/components/auth/AgentProgressBadge.vue";
import VeriPaperPrismLogo from "@/components/common/VeriPaperPrismLogo.vue";
import { useTheme } from "@/composables/useTheme";

withDefaults(
  defineProps<{
    mode?: "islands" | "workbench-window" | "compact";
  }>(),
  {
    mode: "islands",
  },
);

const route = useRoute();
const currentPath = computed(() => route?.path ?? "");
const { isDark, toggleTheme } = useTheme();
const toggleTitle = computed(() =>
  isDark.value ? "深色模式 · 切换到浅色模式" : "浅色模式 · 切换到深色模式",
);

const uid = useId();
const arrowGrad1 = `${uid}-arrow-1`;
const arrowGrad2 = `${uid}-arrow-2`;
const arrowGrad3 = `${uid}-arrow-3`;

const AGENT_PILLS = ["论点抽取器", "引文核验器", "偏倚检测器", "综述编织器"] as const;

const WORKBENCH_AGENTS: ReadonlyArray<{
  kind: AgentBadgeKind;
  badgeUrl: string;
  name: string;
  percent: number;
  progressClass: string;
  subtitle: string;
}> = [
  {
    kind: "claim",
    badgeUrl: agentClaimUrl,
    name: "论点抽取器",
    percent: 84,
    progressClass: "text-emerald-600 dark:text-emerald-400",
    subtitle: "扫描文献分块 · 已抽取 18 条论点",
  },
  {
    kind: "citation",
    badgeUrl: agentCitationUrl,
    name: "引文核验器",
    percent: 62,
    progressClass: "text-sky-600 dark:text-sky-400",
    subtitle: "交叉核对 PubMed & Crossref",
  },
  {
    kind: "bias",
    badgeUrl: agentBiasUrl,
    name: "偏倚冲突检测",
    percent: 45,
    progressClass: "text-amber-600 dark:text-amber-400",
    subtitle: "评估方法学异质性风险",
  },
  {
    kind: "synthesis",
    badgeUrl: agentSynthesisUrl,
    name: "综述编织器",
    percent: 20,
    progressClass: "text-violet-600 dark:text-violet-400",
    subtitle: "起草结构化文献综述",
  },
];
</script>

<template>
  <div class="vp-aurora-canvas relative min-h-dvh text-slate-900 dark:text-slate-50">
    <!-- 页面右下角低调半透主题微胶囊（保留单测与手动切肤能力，不破坏图 1 顶栏与图 2 总窗舱构图） -->
    <button
      type="button"
      data-test="auth-theme-toggle"
      :aria-label="toggleTitle"
      :title="toggleTitle"
      class="fixed right-4 bottom-4 z-40 inline-flex size-9 cursor-pointer items-center justify-center rounded-full border border-slate-300/60 bg-white/60 text-slate-600 opacity-60 shadow-xs backdrop-blur-md transition-all hover:opacity-100 hover:text-slate-950 focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-sky-500 focus-visible:outline-none dark:border-white/14 dark:bg-slate-900/65 dark:text-slate-300 dark:hover:text-white"
      @click="toggleTheme"
    >
      <Sun v-if="isDark" :size="15" aria-hidden="true" />
      <Moon v-else :size="15" aria-hidden="true" />
    </button>

    <!-- 顶部悬浮胶囊导航栏（仅 Step 1 双岛 / compact 态显示；Step 2 一体式工作台总窗舱隐藏） -->
    <header
      v-if="mode !== 'workbench-window'"
      key="auth-navbar"
      class="sticky top-0 z-30 hidden px-4 pt-4 sm:block sm:px-6"
    >
      <div
        class="vp-glass-navbar mx-auto flex h-14 max-w-[1120px] items-center justify-between gap-3 px-5"
      >
        <RouterLink
          to="/"
          data-test="brand-home"
          aria-label="VeriPaper 首页"
          class="flex shrink-0 items-center gap-2 rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-sky-500"
        >
          <VeriPaperPrismLogo :size="26" />
          <span class="text-[15px] font-bold tracking-tight text-slate-900 dark:text-slate-50">
            VeriPaper
          </span>
        </RouterLink>

        <nav
          aria-label="产品核心能力"
          class="hidden items-center gap-3.5 text-xs font-medium text-slate-700 md:flex dark:text-slate-300"
        >
          <RouterLink
            to="/#showcase"
            class="transition-colors hover:text-sky-700 dark:hover:text-emerald-300"
          >
            PRISMA 筛选
          </RouterLink>
          <span aria-hidden="true" class="text-slate-400 dark:text-slate-600">·</span>
          <RouterLink
            to="/#showcase"
            class="transition-colors hover:text-sky-700 dark:hover:text-emerald-300"
          >
            矩阵提取
          </RouterLink>
          <span aria-hidden="true" class="text-slate-400 dark:text-slate-600">·</span>
          <RouterLink
            to="/#showcase"
            class="transition-colors hover:text-sky-700 dark:hover:text-emerald-300"
          >
            引文审计
          </RouterLink>
          <span aria-hidden="true" class="text-slate-400 dark:text-slate-600">·</span>
          <RouterLink
            to="/demo"
            class="transition-colors hover:text-sky-700 dark:hover:text-emerald-300"
          >
            在线示例
          </RouterLink>
        </nav>

        <div class="flex shrink-0 items-center gap-2">
          <RouterLink
            to="/login"
            class="inline-flex h-9 shrink-0 items-center whitespace-nowrap rounded-[10px] px-3.5 text-xs transition-colors"
            :class="
              currentPath === '/login'
                ? 'border border-slate-300/65 bg-slate-200/70 font-semibold text-slate-800 shadow-[inset_0_1px_0_rgba(255,255,255,0.9)] dark:border-white/14 dark:bg-slate-800/80 dark:text-white dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.12)]'
                : 'font-medium text-slate-700 hover:bg-slate-900/5 hover:text-slate-950 dark:text-slate-200 dark:hover:bg-white/10 dark:hover:text-white'
            "
          >
            登录
          </RouterLink>

          <RouterLink
            to="/register"
            class="vp-cta-btn inline-flex h-9 shrink-0 items-center gap-1 whitespace-nowrap rounded-[10px] px-4 text-xs font-semibold"
          >
            <span>免费开始</span>
            <ArrowRight :size="13" aria-hidden="true" />
          </RouterLink>
        </div>
      </div>
    </header>

    <main
      v-if="mode === 'islands'"
      key="mode-islands"
      class="mx-auto flex min-h-dvh max-w-[1120px] items-center px-4 py-6 sm:min-h-[calc(100dvh-4.75rem)] sm:px-6 sm:py-8"
    >
      <!-- 布局变体 A：图 1 左右等宽对角高通透磨砂悬浮岛 -->
      <div class="grid w-full gap-6 lg:grid-cols-2 lg:items-stretch lg:gap-7">
        <section
          data-test="auth-glass-showcase"
          class="vp-glass-tray vp-auth-island-left relative hidden p-7 sm:p-9 lg:flex lg:flex-col lg:justify-between lg:p-10"
        >
          <div class="pointer-events-none absolute inset-0 overflow-hidden rounded-[inherit]" aria-hidden="true">
            <img
              :src="constellationMeshUrl"
              width="380"
              height="308"
              alt=""
              class="pointer-events-none absolute top-0 right-0 w-[350px] select-none opacity-95 xl:w-[380px] dark:opacity-65"
            />
            <img
              :src="constellationMeshUrl"
              width="230"
              height="186"
              alt=""
              class="pointer-events-none absolute -bottom-3 -left-3 w-[230px] rotate-180 select-none opacity-60 dark:opacity-35"
            />
          </div>

          <div class="relative">
            <div class="flex items-center gap-3">
              <VeriPaperPrismLogo :size="44" />
              <div>
                <p class="text-lg font-extrabold tracking-tight text-slate-900 dark:text-slate-50">
                  VeriPaper
                </p>
                <p class="text-xs text-slate-600 dark:text-slate-300">证据驱动的学术合成平台</p>
              </div>
            </div>

            <p
              class="mt-6 text-2xl leading-[1.22] font-extrabold tracking-tight text-slate-900 xl:text-[30px] dark:text-slate-50"
            >
              <span class="block">证据驱动的综述合成，</span><span class="block">零虚构学术引文。</span>
            </p>
            <p class="mt-3 text-sm leading-6 text-slate-600 dark:text-slate-300">
              专为循证科研打造的自主系统文献综述与句级引文审计引擎。
            </p>
          </div>

          <div class="relative mt-7 space-y-3">
            <div class="vp-glass-card bg-white/80 p-4 backdrop-blur-sm dark:bg-slate-900/55">
              <div class="flex items-start gap-3">
                <span
                  class="inline-flex size-9 shrink-0 items-center justify-center rounded-xl border border-sky-200/90 bg-sky-50/90 text-sky-700 dark:border-sky-400/25 dark:bg-sky-500/15 dark:text-sky-300"
                  aria-hidden="true"
                >
                  <Sparkles :size="17" />
                </span>
                <div class="min-w-0 flex-1">
                  <p class="text-sm font-bold text-slate-900 dark:text-slate-50">
                    四智能体自主交叉核验
                  </p>
                  <p class="mt-0.5 text-xs text-slate-600 dark:text-slate-300">
                    自主交叉校验与多源文献协同编排
                  </p>
                  <div class="mt-2.5 flex flex-wrap gap-1.5">
                    <span
                      v-for="pill in AGENT_PILLS"
                      :key="pill"
                      class="rounded-full border border-slate-200/85 bg-slate-50/90 px-2.5 py-0.5 text-[10.5px] font-medium text-slate-700 dark:border-white/12 dark:bg-slate-800/80 dark:text-slate-200"
                    >
                      {{ pill }}
                    </span>
                  </div>
                </div>
              </div>
            </div>

            <div class="vp-glass-card bg-white/80 p-4 backdrop-blur-sm dark:bg-slate-900/55">
              <div class="flex items-start gap-3">
                <span
                  class="inline-flex size-9 shrink-0 items-center justify-center rounded-xl border border-emerald-200/90 bg-emerald-50/90 text-emerald-700 dark:border-emerald-400/25 dark:bg-emerald-500/15 dark:text-emerald-300"
                  aria-hidden="true"
                >
                  <ShieldCheck :size="17" />
                </span>
                <div class="min-w-0 flex-1">
                  <p class="text-sm font-bold text-slate-900 dark:text-slate-50">
                    98.6% Crossref &amp; OpenAlex DOI 审计
                  </p>
                  <p class="mt-0.5 text-xs text-slate-600 dark:text-slate-300">
                    对照全球权威学术 DOI 索引实施句级引文核验
                  </p>
                  <span
                    data-test="proof-traceable-tag"
                    class="vp-state-verified mt-2.5 inline-flex cursor-default items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-semibold"
                  >
                    <Check :size="11" :stroke-width="2.5" aria-hidden="true" />
                    <span>98.6% 核验准确率</span>
                  </span>
                </div>
              </div>
            </div>

            <div class="vp-glass-card bg-white/80 p-4 backdrop-blur-sm dark:bg-slate-900/55">
              <div class="flex items-start gap-3">
                <span
                  class="inline-flex size-9 shrink-0 items-center justify-center rounded-xl border border-cyan-200/90 bg-cyan-50/90 text-cyan-700 dark:border-cyan-400/25 dark:bg-cyan-500/15 dark:text-cyan-300"
                  aria-hidden="true"
                >
                  <Filter :size="17" />
                </span>
                <div class="min-w-0 flex-1">
                  <p class="text-sm font-bold text-slate-900 dark:text-slate-50">
                    PRISMA 2020 与 GB/T 7714-2025 就绪
                  </p>
                  <p class="mt-0.5 text-xs text-slate-600 dark:text-slate-300">
                    合规系统综述筛选管线与国家标准引文格式直出
                  </p>
                  <span
                    class="mt-2.5 inline-flex items-center gap-1 rounded-md border border-slate-200/85 bg-slate-50/90 px-2 py-0.5 text-[10.5px] font-medium text-slate-700 dark:border-white/12 dark:bg-slate-800/80 dark:text-slate-200"
                  >
                    <FileCheck2 :size="11" aria-hidden="true" />
                    <span>PRISMA 2020 合规</span>
                  </span>
                </div>
              </div>
            </div>
          </div>
        </section>

        <section
          class="vp-glass-tray vp-auth-island-right relative flex flex-col justify-center p-7 sm:p-9 lg:p-10"
        >
          <div class="mb-5 flex flex-col items-center text-center lg:hidden">
            <RouterLink
              to="/"
              aria-label="VeriPaper 首页"
              class="inline-flex items-center gap-2 rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-sky-500"
            >
              <VeriPaperPrismLogo :size="28" />
              <span class="text-base font-extrabold tracking-tight text-slate-900 dark:text-slate-50">
                VeriPaper
              </span>
            </RouterLink>
          </div>

          <div class="mx-auto w-full max-w-[440px]">
            <slot />
          </div>
        </section>
      </div>
    </main>

    <main
      v-else-if="mode === 'workbench-window'"
      key="mode-workbench-window"
      class="mx-auto flex min-h-dvh max-w-[1188px] items-center justify-center px-4 py-6 sm:px-6 sm:py-8"
    >
      <!-- 布局变体 B：图 2 Step 2 专属一体式工作台毛玻璃总窗舱 -->
      <section data-test="auth-workbench-window" class="vp-workbench-window w-full max-w-[1140px]">
        <!-- 窗舱顶栏三圆点细节 -->
        <div class="flex h-10 items-center border-b border-slate-200/65 px-5 dark:border-white/10">
          <div class="flex items-center gap-2" aria-hidden="true">
            <span class="size-2.5 rounded-full bg-[#FF5F56]" />
            <span class="size-2.5 rounded-full bg-[#FFBD2E]" />
            <span class="size-2.5 rounded-full bg-[#27C93F]" />
          </div>
        </div>

        <div
          class="grid items-center gap-7 p-4 sm:p-8 lg:grid-cols-[1.08fr_0.92fr] lg:gap-10 lg:px-10 lg:py-9"
        >
          <!-- 左半区：1:1 复刻图 2 工作台实时合成动态预览 -->
          <div data-test="auth-workbench-preview" class="hidden min-w-0 lg:block">
            <RouterLink
              to="/"
              data-test="brand-home"
              aria-label="VeriPaper 首页"
              class="inline-flex items-center gap-3.5 rounded-xl outline-none focus-visible:ring-2 focus-visible:ring-sky-500"
            >
              <VeriPaperPrismLogo
                :size="48"
                class="drop-shadow-[0_0_18px_rgba(96,165,250,0.45)]"
              />
              <span>
                <span
                  class="block text-2xl leading-tight font-extrabold tracking-tight text-slate-900 dark:text-slate-50"
                >
                  VeriPaper
                </span>
                <span class="block text-xs text-slate-600 dark:text-slate-400">
                  可信多智能体文献综述工作台
                </span>
              </span>
            </RouterLink>

            <div class="my-5 h-px bg-slate-200/70 dark:bg-white/10" />

            <p class="text-[24px] leading-tight font-extrabold tracking-tight text-slate-900 dark:text-white">
              多智能体学术综述合成
            </p>
            <div class="mt-2.5">
              <span
                class="inline-flex items-center gap-1.5 rounded-full border border-emerald-400/35 bg-emerald-500/14 px-3 py-1 text-xs font-semibold text-emerald-700 dark:text-emerald-300"
              >
                <span class="size-1.5 rounded-full bg-emerald-500 dark:bg-emerald-400" aria-hidden="true" />
                <span>实时工作台预览</span>
              </span>
            </div>

            <!-- 上看板：四态引文实时审计（4 枚 3D 发光圆形智能体徽章 2×2 排布） -->
            <div
              class="mt-5 rounded-[16px] border border-slate-200/80 bg-white/65 p-5 shadow-xs dark:border-white/10 dark:bg-[#131D31]/78"
            >
              <p class="text-sm font-bold text-slate-900 dark:text-slate-100">
                四态引文实时审计
              </p>

              <div class="mt-3.5 grid grid-cols-2 gap-x-4 gap-y-4">
                <div
                  v-for="agent in WORKBENCH_AGENTS"
                  :key="agent.name"
                  class="flex items-center gap-3"
                >
                  <AgentProgressBadge
                    :kind="agent.kind"
                    :percent="agent.percent"
                    :icon-url="agent.badgeUrl"
                  />
                  <div class="min-w-0">
                    <p class="truncate text-[13px] font-bold text-slate-900 dark:text-slate-100">
                      <span>{{ agent.name }}</span>
                      <span class="mx-1 text-slate-400 dark:text-slate-500">·</span>
                      <span :class="agent.progressClass" class="tabular-nums">{{ agent.percent }}%</span>
                    </p>
                    <p class="mt-0.5 truncate text-[11px] text-slate-600 dark:text-slate-400">
                      {{ agent.subtitle }}
                    </p>
                  </div>
                </div>
              </div>
            </div>

            <!-- 下看板：PRISMA 2020 标准流程与合成漏斗 -->
            <div
              class="mt-4 rounded-[16px] border border-slate-200/80 bg-white/65 p-5 shadow-xs dark:border-white/10 dark:bg-[#131D31]/78"
            >
              <p class="text-sm font-bold text-slate-900 dark:text-slate-100">
                PRISMA 2020 标准流程与合成漏斗
              </p>

              <div class="mt-3.5 flex items-stretch gap-1">
                <div
                  class="min-w-0 flex-1 rounded-[12px] border border-slate-200/80 bg-white/75 px-2.5 py-2.5 dark:border-white/10 dark:bg-white/[0.04]"
                >
                  <p class="text-xs font-bold text-slate-900 dark:text-slate-100">检索识别</p>
                  <p class="mt-1 text-[10px] leading-snug whitespace-nowrap text-slate-600 xl:text-[10.5px] dark:text-slate-400">
                    数据库初检
                  </p>
                  <p class="mt-0.5 text-[10px] font-medium whitespace-nowrap text-slate-700 tabular-nums xl:text-[10.5px] dark:text-slate-300">
                    (n = 3,420)
                  </p>
                </div>

                <div class="flex shrink-0 items-center justify-center" aria-hidden="true">
                  <svg
                    width="18"
                    height="14"
                    viewBox="0 0 18 14"
                    fill="none"
                    class="drop-shadow-[0_0_6px_rgba(99,102,241,0.55)]"
                  >
                    <defs>
                      <linearGradient :id="arrowGrad1" x1="0" y1="7" x2="18" y2="7" gradientUnits="userSpaceOnUse">
                        <stop offset="0%" stop-color="#3B82F6" />
                        <stop offset="100%" stop-color="#6366F1" />
                      </linearGradient>
                    </defs>
                    <path
                      d="M1 7H15M15 7L10.5 2.5M15 7L10.5 11.5"
                      :stroke="`url(#${arrowGrad1})`"
                      stroke-width="1.6"
                      stroke-linecap="round"
                      stroke-linejoin="round"
                    />
                  </svg>
                </div>

                <div
                  class="min-w-0 flex-1 rounded-[12px] border border-slate-200/80 bg-white/75 px-2.5 py-2.5 dark:border-white/10 dark:bg-white/[0.04]"
                >
                  <p class="text-xs font-bold text-slate-900 dark:text-slate-100">初筛去重</p>
                  <p class="mt-1 text-[10px] leading-snug whitespace-nowrap text-slate-600 tabular-nums xl:text-[10.5px] dark:text-slate-400">
                    已筛 (n = 1,840)
                  </p>
                  <p class="mt-0.5 text-[10px] whitespace-nowrap text-slate-500 tabular-nums xl:text-[10.5px] dark:text-slate-400">
                    · 排除 (n = 1,420)
                  </p>
                </div>

                <div class="flex shrink-0 items-center justify-center" aria-hidden="true">
                  <svg
                    width="18"
                    height="14"
                    viewBox="0 0 18 14"
                    fill="none"
                    class="drop-shadow-[0_0_6px_rgba(6,182,212,0.55)]"
                  >
                    <defs>
                      <linearGradient :id="arrowGrad2" x1="0" y1="7" x2="18" y2="7" gradientUnits="userSpaceOnUse">
                        <stop offset="0%" stop-color="#6366F1" />
                        <stop offset="100%" stop-color="#06B6D4" />
                      </linearGradient>
                    </defs>
                    <path
                      d="M1 7H15M15 7L10.5 2.5M15 7L10.5 11.5"
                      :stroke="`url(#${arrowGrad2})`"
                      stroke-width="1.6"
                      stroke-linecap="round"
                      stroke-linejoin="round"
                    />
                  </svg>
                </div>

                <div
                  class="min-w-0 flex-1 rounded-[12px] border border-slate-200/80 bg-white/75 px-2.5 py-2.5 dark:border-white/10 dark:bg-white/[0.04]"
                >
                  <p class="text-xs font-bold text-slate-900 dark:text-slate-100">全文评估</p>
                  <p class="mt-1 text-[10px] leading-snug whitespace-nowrap text-slate-600 tabular-nums xl:text-[10.5px] dark:text-slate-400">
                    评估 (n = 420)
                  </p>
                  <p class="mt-0.5 text-[10px] whitespace-nowrap text-slate-500 tabular-nums xl:text-[10.5px] dark:text-slate-400">
                    · 排除 (n = 368)
                  </p>
                </div>

                <div class="flex shrink-0 items-center justify-center" aria-hidden="true">
                  <svg
                    width="18"
                    height="14"
                    viewBox="0 0 18 14"
                    fill="none"
                    class="drop-shadow-[0_0_6px_rgba(16,185,129,0.65)]"
                  >
                    <defs>
                      <linearGradient :id="arrowGrad3" x1="0" y1="7" x2="18" y2="7" gradientUnits="userSpaceOnUse">
                        <stop offset="0%" stop-color="#06B6D4" />
                        <stop offset="100%" stop-color="#10B981" />
                      </linearGradient>
                    </defs>
                    <path
                      d="M1 7H15M15 7L10.5 2.5M15 7L10.5 11.5"
                      :stroke="`url(#${arrowGrad3})`"
                      stroke-width="1.6"
                      stroke-linecap="round"
                      stroke-linejoin="round"
                    />
                  </svg>
                </div>

                <div
                  class="min-w-0 flex-1 rounded-[12px] border border-emerald-400/70 bg-emerald-500/12 px-2.5 py-2.5 shadow-[0_0_20px_rgba(16,185,129,0.22),inset_0_0_12px_rgba(16,185,129,0.12)]"
                >
                  <p class="text-xs font-bold text-emerald-700 dark:text-emerald-300">最终纳入</p>
                  <p class="mt-1 text-[10px] leading-snug whitespace-nowrap text-emerald-700/90 xl:text-[10.5px] dark:text-emerald-200/90">
                    纳入综述合成
                  </p>
                  <p class="mt-0.5 text-[10px] font-semibold whitespace-nowrap text-emerald-700 tabular-nums xl:text-[10.5px] dark:text-emerald-200">
                    (n = 52)
                  </p>
                </div>
              </div>
            </div>
          </div>

          <!-- 右半区：内嵌独立高立体度 6 格验证码毛玻璃卡 -->
          <div class="vp-workbench-otp-card min-w-0 w-full p-5 sm:p-8 lg:px-9 lg:py-9">
            <div class="mb-5 flex flex-col items-center text-center lg:hidden">
              <RouterLink
                to="/"
                aria-label="VeriPaper 首页"
                class="inline-flex items-center gap-2 rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-sky-500"
              >
                <VeriPaperPrismLogo :size="28" />
                <span class="text-base font-extrabold tracking-tight text-slate-900 dark:text-slate-50">
                  VeriPaper
                </span>
              </RouterLink>
            </div>

            <slot />
          </div>
        </div>
      </section>
    </main>

    <main
      v-else
      key="mode-compact"
      class="mx-auto flex min-h-dvh max-w-[480px] items-center justify-center px-4 py-8 sm:min-h-[calc(100dvh-4.75rem)] sm:py-12"
    >
      <!-- 布局变体 C：居中单高通透磨砂岛（邮箱验证独立页 / OAuth 回调） -->
      <section class="vp-glass-tray vp-auth-island-right relative w-full p-6 sm:p-8">
        <div class="mb-5 flex flex-col items-center text-center sm:hidden">
          <RouterLink
            to="/"
            aria-label="VeriPaper 首页"
            class="inline-flex items-center gap-2 rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-sky-500"
          >
            <VeriPaperPrismLogo :size="28" />
            <span class="text-base font-extrabold tracking-tight text-slate-900 dark:text-slate-50">
              VeriPaper
            </span>
          </RouterLink>
        </div>

        <slot />
      </section>
    </main>
  </div>
</template>
