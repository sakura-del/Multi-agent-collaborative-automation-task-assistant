<script setup lang="ts">
import { computed, defineAsyncComponent, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useRouter } from "vue-router";
import {
  ArrowRight,
  BookOpenCheck,
  Check,
  ChevronDown,
  Github,
  Monitor,
  Moon,
  Search,
  Sun,
  Upload,
} from "lucide-vue-next";

import VeriPaperPrismLogo from "@/components/common/VeriPaperPrismLogo.vue";
import LandingBentoGrid from "@/components/landing/LandingBentoGrid.vue";
import LandingShowcase, { type ShowcaseTab } from "@/components/landing/LandingShowcase.vue";
import ScholarSourceEmblems from "@/components/landing/ScholarSourceEmblems.vue";
import { TRUST_SOURCES } from "@/components/landing/landing-demo-data";
import { trackEvent } from "@/api/growth";
import { useTheme, type ThemeMode } from "@/composables/useTheme";
import { SUPPORT_EMAIL, SUPPORT_EMAIL_HREF } from "@/config/site";
import { APP_VERSION_LABEL } from "@/lib/app-version";
import { useAuthStore } from "@/stores/auth";

const LandingReportDrawer = defineAsyncComponent(
  () => import("@/components/landing/LandingReportDrawer.vue"),
);

const GITHUB_REPO_URL =
  "https://github.com/sakura-del/Multi-agent-collaborative-automation-task-assistant";

const router = useRouter();
const { mode, isDark, setTheme, toggleTheme } = useTheme();
// Issue #78 #5：已登录用户访问落地页时不再展示「登录/注册」，直接给工作台入口。
const auth = useAuthStore();
const isAuthenticated = computed(() => auth.authenticated);

const topicInput = ref("");
const primaryCtaTo = computed(() => {
  const trimmed = topicInput.value.trim();
  if (isAuthenticated.value) {
    return trimmed ? { name: "tasks", query: { topic: trimmed } } : { name: "tasks" };
  }
  return trimmed ? { name: "register", query: { topic: trimmed } } : { name: "register" };
});

function handleTopicSubmit() {
  void router.push(primaryCtaTo.value);
}

const themeMenuOpen = ref(false);
const themeMenuWrap = ref<HTMLElement | null>(null);
const themeModeTrigger = ref<HTMLButtonElement | null>(null);

const THEME_OPTIONS: { value: ThemeMode; label: string }[] = [
  { value: "light", label: "浅色" },
  { value: "dark", label: "深色" },
  { value: "system", label: "跟随系统" },
];

const themeModeLabel = computed(() => {
  if (mode.value === "system") return "跟随系统";
  return mode.value === "dark" ? "深色" : "浅色";
});

const toggleTitle = computed(() => {
  const currentText =
    mode.value === "system"
      ? `跟随系统（当前${isDark.value ? "深色" : "浅色"}）`
      : isDark.value
        ? "深色模式"
        : "浅色模式";
  const nextText = isDark.value ? "切换到浅色模式" : "切换到深色模式";
  return `${currentText} · ${nextText}`;
});

function selectThemeMode(next: ThemeMode) {
  setTheme(next);
  themeMenuOpen.value = false;
  themeModeTrigger.value?.focus({ preventScroll: true });
}

watch(themeMenuOpen, (open) => {
  if (!open) return;
  void nextTick(() => {
    const activeBtn = themeMenuWrap.value?.querySelector<HTMLButtonElement>(
      `[data-test="landing-theme-mode-${mode.value}"]`,
    );
    activeBtn?.focus?.({ preventScroll: true });
  });
});

function onListboxKeydown(event: KeyboardEvent) {
  if (!themeMenuOpen.value || event.isComposing || event.keyCode === 229) return;
  const buttons = Array.from(
    themeMenuWrap.value?.querySelectorAll<HTMLButtonElement>('[data-test^="landing-theme-mode-"]') ?? [],
  );
  if (!buttons.length) return;
  const activeEl = document.activeElement as HTMLElement | null;
  const currentIdx = buttons.findIndex((btn) => btn === activeEl);
  let nextIdx = -1;
  if (event.key === "ArrowDown") {
    nextIdx = currentIdx < 0 ? 0 : (currentIdx + 1) % buttons.length;
  } else if (event.key === "ArrowUp") {
    nextIdx = currentIdx < 0 ? buttons.length - 1 : (currentIdx - 1 + buttons.length) % buttons.length;
  } else if (event.key === "Home") {
    nextIdx = 0;
  } else if (event.key === "End") {
    nextIdx = buttons.length - 1;
  }
  if (nextIdx >= 0) {
    event.preventDefault();
    buttons[nextIdx]?.focus?.({ preventScroll: true });
  }
}

function onDocumentPointerDown(event: Event) {
  if (!themeMenuOpen.value) return;
  const target = event.target as Node | null;
  if (target && themeMenuWrap.value?.contains(target)) return;
  themeMenuOpen.value = false;
}

function onThemeMenuKeydown(event: KeyboardEvent) {
  if (!themeMenuOpen.value || event.isComposing || event.keyCode === 229) return;
  if (event.key === "Escape") {
    event.preventDefault();
    event.stopPropagation();
    themeMenuOpen.value = false;
    themeModeTrigger.value?.focus({ preventScroll: true });
  }
}

onMounted(() => {
  trackEvent("landing_view");
  if (typeof document !== "undefined") {
    document.addEventListener("pointerdown", onDocumentPointerDown);
    window.addEventListener("keydown", onThemeMenuKeydown);
  }
});

onBeforeUnmount(() => {
  if (typeof document !== "undefined") {
    document.removeEventListener("pointerdown", onDocumentPointerDown);
    window.removeEventListener("keydown", onThemeMenuKeydown);
  }
});

const activeTab = ref<ShowcaseTab>("prisma");
const reportOpen = ref(false);
const showcaseAnchor = ref<HTMLElement | null>(null);

const ONLINE_DB_PILLS = ["arXiv", "PubMed", "OpenAlex", "Semantic Scholar"] as const;
const CNKI_PIPELINE_PILLS = [
  { label: "BibTeX", source: "" },
  { label: "RIS", source: "" },
  { label: "NoteExpress (.net)", source: "" },
  { label: "本地 PDF 知识库", source: "Vault" },
  { label: "GB/T 7714-2025", source: "" },
] as const;

function goRegister() {
  void router.push({ name: "register" });
}

function jumpToShowcase(tab: ShowcaseTab) {
  activeTab.value = tab;
  const prefersReduced =
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  showcaseAnchor.value?.scrollIntoView({
    behavior: prefersReduced ? "auto" : "smooth",
    block: "center",
  });
}
</script>

<template>
  <div class="vp-aurora-canvas min-h-dvh text-slate-900 dark:text-slate-50">
    <!-- 区块 1：悬浮毛玻璃胶囊顶栏 -->
    <header class="sticky top-0 z-30 px-4 pt-3 sm:px-6">
      <div
        class="vp-glass-navbar mx-auto flex h-14 max-w-[1160px] items-center justify-between gap-2 px-3 sm:gap-3 sm:px-5"
      >
        <RouterLink
          to="/"
          data-test="landing-brand"
          class="flex shrink-0 items-center gap-2 rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-sky-500"
        >
          <VeriPaperPrismLogo :size="26" />
          <span class="text-[15px] font-bold tracking-tight text-slate-900 dark:text-slate-50">
            VeriPaper
          </span>
        </RouterLink>

        <nav
          aria-label="产品特性快速预览"
          class="hidden items-center gap-2.5 text-[12.5px] font-medium text-[#334155] md:flex dark:text-[#CBD5E1]"
        >
          <button
            type="button"
            class="transition-colors hover:text-sky-600 dark:hover:text-emerald-300"
            @click="jumpToShowcase('prisma')"
          >
            PRISMA 筛选
          </button>
          <span aria-hidden="true" class="text-slate-400 dark:text-slate-600">·</span>
          <button
            type="button"
            class="transition-colors hover:text-sky-600 dark:hover:text-emerald-300"
            @click="jumpToShowcase('matrix')"
          >
            结构化矩阵提取
          </button>
          <span aria-hidden="true" class="text-slate-400 dark:text-slate-600">·</span>
          <button
            type="button"
            class="transition-colors hover:text-sky-600 dark:hover:text-emerald-300"
            @click="jumpToShowcase('review')"
          >
            可溯源综述与导出
          </button>
          <span aria-hidden="true" class="text-slate-400 dark:text-slate-600">·</span>
          <RouterLink
            to="/demo"
            data-test="landing-nav-demo"
            class="transition-colors hover:text-sky-600 dark:hover:text-emerald-300"
          >
            完整示例
          </RouterLink>
        </nav>

        <div class="flex shrink-0 items-center gap-1 sm:gap-2">
          <a
            :href="GITHUB_REPO_URL"
            target="_blank"
            rel="noopener noreferrer"
            data-test="landing-github"
            aria-label="GitHub 开源仓库"
            title="GitHub 开源仓库"
            class="hidden size-8 items-center justify-center rounded-lg text-slate-600 transition-colors hover:bg-slate-900/5 hover:text-slate-900 sm:inline-flex dark:text-slate-300 dark:hover:bg-white/10 dark:hover:text-white"
          >
            <Github :size="15" aria-hidden="true" />
          </a>

          <button
            type="button"
            data-test="landing-theme-toggle"
            :aria-label="toggleTitle"
            :title="toggleTitle"
            class="inline-flex size-8 items-center justify-center rounded-lg text-slate-600 transition-colors hover:bg-slate-900/5 hover:text-slate-900 dark:text-slate-300 dark:hover:bg-white/10 dark:hover:text-white"
            @click="toggleTheme"
          >
            <Transition name="vp-fade-micro" mode="out-in">
              <Sun v-if="isDark" key="sun" :size="15" aria-hidden="true" />
              <Moon v-else key="moon" :size="15" aria-hidden="true" />
            </Transition>
          </button>

          <!-- 三态主题模式选择：浅色 / 深色 / 跟随系统 -->
          <div ref="themeMenuWrap" class="relative">
            <button
              ref="themeModeTrigger"
              type="button"
              data-test="landing-theme-mode-select"
              aria-haspopup="listbox"
              :aria-expanded="themeMenuOpen"
              :aria-label="`主题模式：${themeModeLabel}`"
              :title="`主题模式：${themeModeLabel}`"
              class="inline-flex h-8 items-center gap-1 rounded-lg border border-slate-200/90 bg-white/85 px-2 text-[11px] font-medium text-slate-700 transition-colors hover:bg-white hover:text-slate-900 dark:border-white/15 dark:bg-slate-800/75 dark:text-slate-200 dark:hover:bg-slate-800 dark:hover:text-white"
              @click="themeMenuOpen = !themeMenuOpen"
            >
              <Monitor v-if="mode === 'system'" :size="12" aria-hidden="true" />
              <Moon v-else-if="mode === 'dark'" :size="12" aria-hidden="true" />
              <Sun v-else :size="12" aria-hidden="true" />
              <span class="hidden sm:inline">{{ themeModeLabel }}</span>
              <ChevronDown :size="11" aria-hidden="true" />
            </button>

            <Transition name="vp-fade-micro">
              <ul
                v-if="themeMenuOpen"
                key="landing-theme-menu"
                role="listbox"
                aria-label="选择主题模式"
                class="vp-glass-card absolute right-0 top-full z-40 mt-1.5 w-32 p-1 text-slate-900 shadow-raised dark:text-slate-100"
                @keydown="onListboxKeydown"
              >
                <li
                  v-for="option in THEME_OPTIONS"
                  :key="option.value"
                  role="option"
                  :aria-selected="mode === option.value"
                >
                  <button
                    type="button"
                    :data-test="`landing-theme-mode-${option.value}`"
                    class="flex w-full items-center justify-between rounded-lg px-2 py-1.5 text-left text-xs transition-colors"
                    :class="
                      mode === option.value
                        ? 'bg-emerald-500/12 font-semibold text-emerald-700 dark:bg-emerald-400/15 dark:text-emerald-300'
                        : 'text-slate-700 hover:bg-slate-900/5 dark:text-slate-200 dark:hover:bg-white/10'
                    "
                    @click="selectThemeMode(option.value)"
                  >
                    <span>{{ option.label }}</span>
                    <Check v-if="mode === option.value" :size="12" aria-hidden="true" />
                  </button>
                </li>
              </ul>
            </Transition>
          </div>

          <template v-if="isAuthenticated">
            <RouterLink
              :to="{ name: 'tasks' }"
              data-test="landing-dashboard"
              class="vp-cta-btn inline-flex h-9 shrink-0 items-center gap-1 whitespace-nowrap rounded-[11px] px-3.5 text-xs font-semibold"
            >
              进入工作台
            </RouterLink>
          </template>
          <template v-else>
            <RouterLink
              :to="{ name: 'login' }"
              data-test="landing-login"
              class="inline-flex h-9 shrink-0 items-center whitespace-nowrap rounded-[11px] px-2.5 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-900/5 hover:text-slate-950 sm:px-3 dark:text-slate-200 dark:hover:bg-white/10 dark:hover:text-white"
            >
              登录
            </RouterLink>

            <RouterLink
              :to="{ name: 'register' }"
              data-test="landing-register"
              class="vp-cta-btn inline-flex h-9 shrink-0 items-center gap-1 whitespace-nowrap rounded-[11px] px-3.5 text-xs font-semibold sm:px-4"
            >
              <span>免费开始</span>
              <ArrowRight :size="13" aria-hidden="true" />
            </RouterLink>
          </template>
        </div>
      </div>
    </header>

    <main class="mx-auto max-w-[1160px] px-4 pt-5 pb-10 sm:px-6 sm:pt-5 sm:pb-12">
      <!-- ==================== 区块 2：Hero 四段式与凹陷磨砂体验舱 ==================== -->
      <section class="mx-auto max-w-4xl text-center">
        <!-- 1. Eyebrow Badge（禁用外层 flex-wrap，避免窄屏下微标孤立独占首行，Issue #63） -->
        <p
          data-test="landing-eyebrow"
          class="inline-flex max-w-full items-center gap-2 rounded-full border border-[#99E2D8] bg-[#EAF6F6]/90 px-3.5 py-0.5 text-left text-xs leading-snug font-medium text-teal-900 shadow-[0_2px_12px_rgba(45,212,191,0.16)] sm:text-center dark:border-teal-400/35 dark:bg-teal-950/50 dark:text-teal-200"
        >
          <span
            data-test="landing-eyebrow-dot"
            class="inline-flex size-3.5 shrink-0 items-center justify-center text-teal-600 dark:text-teal-300"
            aria-hidden="true"
          >
            <svg viewBox="0 0 16 16" class="size-3.5" fill="currentColor">
              <path d="M8 1.2L9.6 6.4L14.8 8L9.6 9.6L8 14.8L6.4 9.6L1.2 8L6.4 6.4L8 1.2Z" />
            </svg>
          </span>
          <span data-test="landing-eyebrow-text" class="min-w-0">
            四智能体自主综述合成 · arXiv · PubMed · OpenAlex · GB/T 7714-2025
          </span>
        </p>

        <!-- 2. 主标题 -->
        <h1
          data-test="landing-title"
          class="mx-auto mt-3 max-w-3xl text-3xl leading-[1.14] font-extrabold tracking-tight text-[#0F172A] sm:text-[40px] lg:text-[42px] dark:text-[#F8FAFC]"
        >
          <span class="block">证据驱动的文献综述，</span>
          <span class="block">每一句综述皆有出处。</span>
        </h1>

        <!-- 3. 副标题（保留 mx-auto mt-5 max-w-3xl text-balance 以通过 LandingView.test.ts 断言） -->
        <p
          class="mx-auto mt-5 max-w-3xl text-balance text-sm leading-5 text-slate-600 sm:text-[14.5px] dark:text-slate-300"
        >
          四智能体学术编排 · PRISMA 2020 · Crossref &amp; OpenAlex DOI 审计 · GB/T 7714-2025
        </p>

        <!-- 4. 凹陷双层搜索/快启体验舱（外 20px - 内距 7px = 内 13px 同心圆角） -->
        <form
          class="vp-search-shell mx-auto mt-3.5 flex max-w-[740px] flex-col items-stretch gap-2 p-[6px] sm:flex-row sm:items-center"
          @submit.prevent="handleTopicSubmit"
        >
          <label
            class="flex h-10 flex-1 items-center gap-2.5 rounded-[13px] border border-slate-200/90 bg-white/95 px-3.5 shadow-2xs transition-colors focus-within:border-sky-400/80 dark:border-white/10 dark:bg-[#131C2E]/95"
          >
            <Search :size="15" class="shrink-0 text-slate-400 dark:text-slate-500" aria-hidden="true" />
            <input
              v-model="topicInput"
              type="text"
              placeholder="输入研究课题或体验示范…（如：LLMs in Radiology）"
              aria-label="输入研究课题"
              class="min-w-0 flex-1 bg-transparent text-xs text-slate-900 placeholder:text-slate-500 focus:outline-none sm:text-[13px] dark:text-slate-100 dark:placeholder:text-slate-400"
            />
            <button
              type="submit"
              aria-label="提交课题并开始综述"
              title="提交课题并开始综述"
              class="inline-flex size-7 shrink-0 items-center justify-center rounded-lg text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-800 dark:text-slate-400 dark:hover:bg-white/10 dark:hover:text-slate-200"
            >
              <Upload :size="14" aria-hidden="true" />
            </button>
          </label>

          <RouterLink
            :to="primaryCtaTo"
            data-test="landing-cta-primary"
            class="vp-cta-btn inline-flex h-10 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-[13px] px-5 text-sm font-semibold"
          >
            <span>开始综述</span>
            <ArrowRight :size="15" aria-hidden="true" />
          </RouterLink>
        </form>

        <!-- 5. 学术源彩色徽标信任条 + 轻量示范报告/成品示例入口 -->
        <div
          data-test="landing-trust-bar"
          aria-label="聚合数据源与引文标准"
          class="mt-2.5 flex flex-col items-center gap-1.5"
        >
          <p class="sr-only text-xs font-medium text-slate-700 dark:text-slate-300">
            聚合全球主流学术数据源与引文标准
          </p>
          <ul
            class="flex flex-wrap items-center justify-center gap-x-2.5 gap-y-1.5 text-xs font-medium text-slate-700 dark:text-slate-300"
          >
            <li
              v-for="(source, idx) in TRUST_SOURCES"
              :key="source"
              class="inline-flex items-center gap-1.5 select-none"
            >
              <ScholarSourceEmblems :source="source" />
              <span>{{ source }}</span>
              <span
                v-if="idx < TRUST_SOURCES.length - 1"
                aria-hidden="true"
                class="ml-1 text-slate-400 dark:text-slate-600"
              >
                ·
              </span>
            </li>
          </ul>

          <div class="flex flex-wrap items-center justify-center gap-2 text-xs">
            <button
              type="button"
              data-test="landing-cta-demo"
              class="inline-flex h-7 items-center gap-1.5 rounded-full border border-slate-200/90 bg-white/75 px-3 font-medium text-slate-700 shadow-2xs backdrop-blur-md transition-colors hover:bg-white hover:text-slate-950 dark:border-white/12 dark:bg-slate-800/70 dark:text-slate-200 dark:hover:bg-slate-800"
              @click="reportOpen = true"
            >
              <BookOpenCheck :size="13" class="text-sky-600 dark:text-emerald-400" aria-hidden="true" />
              <span>阅读示范报告</span>
            </button>

            <RouterLink
              to="/demo"
              data-test="landing-cta-demo-page"
              class="inline-flex h-7 items-center gap-1 rounded-full px-2.5 font-medium text-sky-700 transition-colors hover:bg-sky-500/10 dark:text-emerald-300 dark:hover:bg-emerald-400/10"
            >
              <span>先看成品示例</span>
              <ArrowRight :size="13" aria-hidden="true" />
            </RouterLink>
          </div>
        </div>
      </section>

      <!-- ==================== 区块 3：首屏非对称 2×2 四核能力 Bento 矩阵 ==================== -->
      <LandingBentoGrid />

      <!-- ==================== 区块 4：下半屏交互式实景工作台演示窗 ==================== -->
      <section ref="showcaseAnchor" class="mt-6" aria-label="可交互产品工作台预览">
        <LandingShowcase v-model:active-tab="activeTab" @start="goRegister" />
      </section>

      <!-- ==================== 区块 5：中英文双源数据库与知网合规方案双 Bento 岛 ==================== -->
      <section
        data-test="landing-sources-faq"
        aria-label="支持的文献数据库与中文文献方案"
        class="mt-6 grid gap-4 md:grid-cols-2"
      >
        <div class="vp-glass-tray flex flex-col justify-between p-5">
          <div>
            <p class="text-[11px] font-bold tracking-wider text-emerald-700 uppercase dark:text-emerald-400">
              ONLINE DATABASES
            </p>
            <h2 class="mt-1 text-base font-bold text-slate-900 dark:text-slate-50">
              全球开放学术库直连检索
            </h2>
            <p class="mt-1.5 text-xs leading-6 text-slate-600 dark:text-slate-300">
              实时联合查询 <strong class="text-slate-900 dark:text-slate-100">arXiv</strong>、<strong class="text-slate-900 dark:text-slate-100">PubMed</strong>、<strong class="text-slate-900 dark:text-slate-100">OpenAlex</strong> 与 <strong class="text-slate-900 dark:text-slate-100">Semantic Scholar</strong>，并由 Crossref + OpenAlex 自动完成 DOI 引文核验。
            </p>

            <div class="mt-3.5 flex flex-wrap gap-2">
              <span
                v-for="db in ONLINE_DB_PILLS"
                :key="db"
                class="vp-glass-card inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-medium text-slate-800 dark:text-slate-200"
              >
                <ScholarSourceEmblems :source="db" />
                <span>{{ db }}</span>
              </span>
            </div>
          </div>

          <p class="mt-4 text-[11px] text-slate-500 dark:text-slate-400">
            2.4 亿+ 索引文献 · 跨库实时去重 · DOI 直连解析
          </p>
        </div>

        <div class="vp-glass-tray flex flex-col justify-between p-5">
          <div>
            <p class="text-[11px] font-bold tracking-wider text-emerald-700 uppercase dark:text-emerald-400">
              CNKI &amp; CHINESE LITERATURE
            </p>
            <h2 class="mt-1 text-base font-bold text-slate-900 dark:text-slate-50">
              知网 / 万方中文文献合规全文与题录链路
            </h2>
            <p class="mt-1.5 text-xs leading-6 text-slate-600 dark:text-slate-300">
              已支持自带 <strong class="text-slate-900 dark:text-slate-100">万方 App Key（BYOK）</strong>直连检索中文期刊、学位与会议论文；知网（CNKI）/ 维普支持导出 <strong class="text-slate-900 dark:text-slate-100">BibTeX / RIS / NoteExpress (.net)</strong>（自动识别 GB18030 / UTF-8）导入个人引用库，或上传 <strong class="text-slate-900 dark:text-slate-100">中文 PDF 全文</strong>至知识库，同样支持句级溯源与 <strong class="text-slate-900 dark:text-slate-100">GB/T 7714-2025</strong> 导出。
            </p>

            <div class="mt-3.5 flex flex-wrap gap-2">
              <span
                v-for="pill in CNKI_PIPELINE_PILLS"
                :key="pill.label"
                class="vp-glass-card inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-medium text-slate-800 dark:text-slate-200"
              >
                <ScholarSourceEmblems v-if="pill.source" :source="pill.source" />
                <span>{{ pill.label }}</span>
              </span>
            </div>
          </div>

          <p class="mt-4 text-[11px] text-slate-500 dark:text-slate-400">
            全文索引 · 中英文交叉引用 · 本地 PDF 解析
          </p>
        </div>
      </section>

      <!-- ==================== 区块 6：底部转化召唤胶囊条 ==================== -->
      <section
        aria-label="立即开始文献综述"
        class="vp-glass-tray mt-6 flex flex-wrap items-center justify-between gap-3 px-5 py-3.5 sm:px-6"
      >
        <div class="flex items-center gap-2.5 text-xs sm:text-[13px]">
          <span
            class="size-2.5 shrink-0 rounded-full bg-emerald-400 shadow-[0_0_10px_rgba(52,211,153,0.9)]"
            aria-hidden="true"
          />
          <p class="font-semibold text-slate-800 dark:text-slate-100">
            准备好撰写零虚构引文的文献综述了吗？
            <span class="font-normal text-slate-600 dark:text-slate-300">
              · 新账号每月赠 3 篇免费额度
            </span>
          </p>
        </div>

        <div class="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            class="vp-glass-card inline-flex h-9 items-center gap-1.5 rounded-[11px] px-3.5 text-xs font-semibold text-slate-800 transition-colors hover:bg-white dark:text-slate-100 dark:hover:bg-slate-800"
            @click="reportOpen = true"
          >
            阅读示范报告
          </button>
          <RouterLink
            :to="{ name: 'register' }"
            class="vp-cta-btn inline-flex h-9 items-center gap-1.5 whitespace-nowrap rounded-[11px] px-4 text-xs font-semibold"
          >
            <span>免费开始综述</span>
            <ArrowRight :size="13" aria-hidden="true" />
          </RouterLink>
        </div>
      </section>
    </main>

    <!-- 极简透明页脚（悬浮于极光画布之上） -->
    <footer class="border-t border-slate-200/60 py-5 dark:border-white/10">
      <div
        class="mx-auto flex max-w-[1160px] flex-wrap items-center justify-between gap-3 px-4 text-xs text-slate-600 sm:px-6 dark:text-slate-400"
      >
        <div class="flex items-center gap-2">
          <VeriPaperPrismLogo :size="20" />
          <span class="font-semibold text-slate-800 dark:text-slate-200">VeriPaper</span>
          <span aria-hidden="true">·</span>
          <span>证据驱动的文献综述工作台</span>
        </div>

        <div class="flex flex-wrap items-center gap-4">
          <RouterLink to="/demo" data-test="landing-footer-demo" class="hover:text-slate-950 dark:hover:text-white">
            示例报告
          </RouterLink>
          <RouterLink to="/privacy" data-test="landing-footer-privacy" class="hover:text-slate-950 dark:hover:text-white">
            隐私政策
          </RouterLink>
          <RouterLink to="/terms" data-test="landing-footer-terms" class="hover:text-slate-950 dark:hover:text-white">
            用户协议
          </RouterLink>
          <a
            :href="SUPPORT_EMAIL_HREF"
            data-test="landing-footer-support"
            class="hover:text-slate-950 dark:hover:text-white"
            :aria-label="`联系支持邮箱 ${SUPPORT_EMAIL}`"
          >
            联系支持
          </a>
          <a
            :href="GITHUB_REPO_URL"
            target="_blank"
            rel="noopener noreferrer"
            class="inline-flex items-center gap-1 hover:text-slate-950 dark:hover:text-white"
          >
            <Github :size="13" aria-hidden="true" />
            <span>GitHub</span>
          </a>
          <RouterLink :to="{ name: 'login' }" class="hover:text-slate-950 dark:hover:text-white">
            登录账号
          </RouterLink>
          <RouterLink :to="{ name: 'register' }" class="hover:text-slate-950 dark:hover:text-white">
            免费注册
          </RouterLink>
          <span
            data-test="landing-footer-version"
            class="tabular-nums opacity-75"
            title="构建版本 · 提交 SHA"
          >
            {{ APP_VERSION_LABEL }}
          </span>
        </div>
      </div>
    </footer>

    <LandingReportDrawer v-model:open="reportOpen" @start="goRegister" />
  </div>
</template>
