<script setup lang="ts">
import { computed } from "vue";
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

import constellationMeshUrl from "@/assets/glass/auth-constellation-mesh.webp";
import VeriPaperPrismLogo from "@/components/common/VeriPaperPrismLogo.vue";
import { useTheme } from "@/composables/useTheme";

withDefaults(
  defineProps<{
    variant?: "split" | "compact";
  }>(),
  {
    variant: "split",
  },
);

const route = useRoute();
const currentPath = computed(() => route?.path ?? "");
const { isDark, toggleTheme } = useTheme();
const toggleTitle = computed(() =>
  isDark.value ? "深色模式 · 切换到浅色模式" : "浅色模式 · 切换到深色模式",
);

const AGENT_PILLS = ["论点抽取器", "引文核验器", "偏倚检测器", "综述编织器"] as const;
</script>

<template>
  <div class="vp-aurora-canvas min-h-dvh text-slate-900 dark:text-slate-50">
    <!-- 顶部悬浮毛玻璃胶囊顶栏（与下方双岛严格 1120px 外缘对齐） -->
    <header class="sticky top-0 z-30 hidden px-4 pt-4 sm:block sm:px-6">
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
          class="hidden items-center gap-3.5 text-xs font-medium text-slate-600 md:flex dark:text-slate-300"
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
          <button
            type="button"
            data-test="auth-theme-toggle"
            :aria-label="toggleTitle"
            :title="toggleTitle"
            class="inline-flex size-8 items-center justify-center rounded-[10px] text-slate-600 transition-colors hover:bg-slate-900/5 hover:text-slate-950 dark:text-slate-300 dark:hover:bg-white/10 dark:hover:text-white"
            @click="toggleTheme"
          >
            <Sun v-if="isDark" :size="15" aria-hidden="true" />
            <Moon v-else :size="15" aria-hidden="true" />
          </button>

          <RouterLink
            to="/login"
            class="inline-flex h-9 shrink-0 items-center whitespace-nowrap rounded-[10px] px-3 text-xs font-medium transition-colors"
            :class="
              currentPath === '/login'
                ? 'border border-slate-200/80 bg-slate-100/80 font-semibold text-slate-900 dark:border-white/12 dark:bg-slate-800/80 dark:text-white'
                : 'text-slate-700 hover:bg-slate-900/5 hover:text-slate-950 dark:text-slate-200 dark:hover:bg-white/10 dark:hover:text-white'
            "
          >
            登录
          </RouterLink>

          <RouterLink
            to="/register"
            class="vp-cta-btn inline-flex h-9 shrink-0 items-center gap-1 whitespace-nowrap rounded-[10px] px-3.5 text-xs font-semibold"
          >
            <span>免费开始</span>
            <ArrowRight :size="13" aria-hidden="true" />
          </RouterLink>
        </div>
      </div>
    </header>

    <!-- 布局变体 A：左右等宽双冰白毛玻璃悬浮岛（严格与顶栏 1120px 外缘齐平） -->
    <main
      v-if="variant === 'split'"
      class="mx-auto flex min-h-dvh max-w-[1120px] items-center px-4 py-6 sm:min-h-[calc(100dvh-4.75rem)] sm:px-6 sm:py-8"
    >
      <div class="grid w-full gap-6 lg:grid-cols-2 lg:items-stretch lg:gap-7">
        <!-- 左岛：对角星座节点暗纹 + 品牌头 + 垂直对齐 3 张能力子卡 -->
        <section
          data-test="auth-glass-showcase"
          class="vp-glass-tray relative hidden overflow-hidden !bg-white/80 p-7 sm:p-9 lg:flex lg:flex-col lg:justify-between lg:p-10 dark:!bg-[#111928]/80"
        >
          <img
            :src="constellationMeshUrl"
            width="350"
            height="292"
            alt=""
            aria-hidden="true"
            class="pointer-events-none absolute top-0 right-0 w-[320px] select-none opacity-75 xl:w-[350px] dark:opacity-40"
          />
          <img
            :src="constellationMeshUrl"
            width="220"
            height="183"
            alt=""
            aria-hidden="true"
            class="pointer-events-none absolute -bottom-4 -left-4 w-[220px] rotate-180 select-none opacity-40 dark:opacity-20"
          />

          <div class="relative">
            <div class="flex items-center gap-3">
              <VeriPaperPrismLogo :size="42" />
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
            <!-- 子卡 1：胶囊组全部收拢在 flex-1 右列，与子卡 2/3 标签严格同列左对齐 -->
            <div class="vp-glass-card p-4">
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

            <!-- 子卡 2：98.6% Crossref & OpenAlex DOI 审计 -->
            <div class="vp-glass-card p-4">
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

            <!-- 子卡 3：PRISMA 2020 与 GB/T 7714-2025 就绪 -->
            <div class="vp-glass-card p-4">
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

        <!-- 右岛：高净度冰白磨砂底，内部 max-w-[436px] 舒展居中 -->
        <section
          class="vp-glass-tray relative flex flex-col justify-center !bg-white/80 p-7 sm:p-9 lg:p-10 dark:!bg-[#111928]/80"
        >
          <button
            type="button"
            :aria-label="toggleTitle"
            :title="toggleTitle"
            class="absolute top-4 right-4 inline-flex size-8 items-center justify-center rounded-[10px] text-slate-600 transition-colors hover:bg-slate-900/5 hover:text-slate-950 sm:hidden dark:text-slate-300 dark:hover:bg-white/10 dark:hover:text-white"
            @click="toggleTheme"
          >
            <Sun v-if="isDark" :size="15" aria-hidden="true" />
            <Moon v-else :size="15" aria-hidden="true" />
          </button>

          <!-- 手机端顶部极简居中品牌头（不再重复渲染多余额度胶囊） -->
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

          <div class="mx-auto w-full max-w-[436px]">
            <slot />
          </div>
        </section>
      </div>
    </main>

    <!-- 布局变体 B：居中单毛玻璃岛（邮箱验证独立页 / OAuth 回调） -->
    <main
      v-else
      class="mx-auto flex min-h-dvh max-w-[480px] items-center justify-center px-4 py-8 sm:min-h-[calc(100dvh-4.75rem)] sm:py-12"
    >
      <section class="vp-glass-tray relative w-full !bg-white/80 p-6 sm:p-8 dark:!bg-[#111928]/80">
        <button
          type="button"
          :aria-label="toggleTitle"
          :title="toggleTitle"
          class="absolute top-4 right-4 inline-flex size-8 items-center justify-center rounded-[10px] text-slate-600 transition-colors hover:bg-slate-900/5 hover:text-slate-950 sm:hidden dark:text-slate-300 dark:hover:bg-white/10 dark:hover:text-white"
          @click="toggleTheme"
        >
          <Sun v-if="isDark" :size="15" aria-hidden="true" />
          <Moon v-else :size="15" aria-hidden="true" />
        </button>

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
