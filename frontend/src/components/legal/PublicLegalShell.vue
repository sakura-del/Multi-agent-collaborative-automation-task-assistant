<script setup lang="ts">
import { computed } from "vue";
import {
  ArrowLeft,
  ArrowRight,
  Database,
  KeyRound,
  LockKeyhole,
  Moon,
  Scale,
  ShieldCheck,
  Sparkles,
  Sun,
} from "lucide-vue-next";

import legalShieldUrl from "@/assets/glass/legal-shield-crystal.webp";
import VeriPaperPrismLogo from "@/components/common/VeriPaperPrismLogo.vue";
import { useTheme } from "@/composables/useTheme";
import { APP_VERSION_LABEL } from "@/lib/app-version";
import { useAuthStore } from "@/stores/auth";

export type LegalPageKey = "privacy" | "terms";
export type LegalTone = "verified" | "validated" | "audited";
export type LegalIconKey = "shield" | "database" | "key" | "scale" | "sparkles" | "lock";

export interface LegalHighlight {
  title: string;
  description: string;
  tone: LegalTone;
  icon: LegalIconKey;
}

defineProps<{
  activePage: LegalPageKey;
  eyebrow: string;
  eyebrowTone: "verified" | "validated";
  title: string;
  meta: string;
  highlights: LegalHighlight[];
}>();

const ICON_MAP = {
  shield: ShieldCheck,
  database: Database,
  key: KeyRound,
  scale: Scale,
  sparkles: Sparkles,
  lock: LockKeyhole,
} as const;

const TONE_CLASS: Record<LegalTone, string> = {
  verified: "vp-state-verified",
  validated: "vp-state-validated",
  audited: "vp-state-audited",
};

const { isDark, toggleTheme } = useTheme();
const auth = useAuthStore();
const isAuthenticated = computed(() => auth.authenticated);
const ctaTo = computed(() => (isAuthenticated.value ? "/tasks" : "/register"));
const toggleTitle = computed(() =>
  isDark.value ? "深色模式 · 切换到浅色模式" : "浅色模式 · 切换到深色模式",
);
</script>

<template>
  <div class="vp-aurora-canvas min-h-dvh text-slate-900 dark:text-slate-50">
    <!-- 区块 1：悬浮毛玻璃胶囊顶栏（与首页 /、示范页 /demo 等宽 1160px） -->
    <header class="sticky top-0 z-30 px-4 pt-3 sm:px-6">
      <div
        class="vp-glass-navbar mx-auto flex h-14 max-w-[1160px] items-center justify-between gap-2 px-3 sm:gap-3 sm:px-5"
      >
        <div class="flex min-w-0 items-center gap-1.5 sm:gap-3">
          <RouterLink
            to="/"
            :data-test="`${activePage}-back-home`"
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
            data-test="legal-brand"
            class="flex shrink-0 items-center gap-1.5 rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-sky-500 sm:gap-2"
          >
            <VeriPaperPrismLogo :size="26" />
            <span class="text-sm font-bold tracking-tight text-slate-900 sm:text-[15px] dark:text-slate-50">
              VeriPaper
            </span>
          </RouterLink>

          <!-- 桌面端内联双胶囊协议切换槽 -->
          <nav
            aria-label="公开法务条款切换"
            class="hidden items-center gap-0.5 rounded-full border border-white/80 bg-slate-200/60 p-0.5 shadow-[inset_0_1px_2px_rgba(15,23,42,0.06)] md:inline-flex dark:border-white/10 dark:bg-slate-900/75"
          >
            <RouterLink
              to="/privacy"
              data-test="legal-switch-privacy"
              class="inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs transition-all"
              :class="
                activePage === 'privacy'
                  ? 'bg-white font-semibold text-slate-900 shadow-2xs ring-1 ring-emerald-400/45 dark:bg-slate-800 dark:text-slate-50 dark:ring-emerald-400/40'
                  : 'font-medium text-slate-600 hover:text-slate-950 dark:text-slate-300 dark:hover:text-white'
              "
            >
              <span
                v-if="activePage === 'privacy'"
                class="size-1.5 shrink-0 rounded-full bg-emerald-400 shadow-[0_0_6px_rgba(52,211,153,0.9)]"
                aria-hidden="true"
              />
              <span>隐私政策</span>
            </RouterLink>
            <RouterLink
              to="/terms"
              data-test="legal-switch-terms"
              class="inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs transition-all"
              :class="
                activePage === 'terms'
                  ? 'bg-white font-semibold text-slate-900 shadow-2xs ring-1 ring-emerald-400/45 dark:bg-slate-800 dark:text-slate-50 dark:ring-emerald-400/40'
                  : 'font-medium text-slate-600 hover:text-slate-950 dark:text-slate-300 dark:hover:text-white'
              "
            >
              <span
                v-if="activePage === 'terms'"
                class="size-1.5 shrink-0 rounded-full bg-emerald-400 shadow-[0_0_6px_rgba(52,211,153,0.9)]"
                aria-hidden="true"
              />
              <span>用户协议</span>
            </RouterLink>
          </nav>
        </div>

        <div data-test="legal-nav-actions" class="flex shrink-0 items-center gap-1 sm:gap-2">
          <button
            type="button"
            data-test="legal-theme-toggle"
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
            to="/login"
            data-test="legal-login"
            class="inline-flex h-8 shrink-0 items-center whitespace-nowrap rounded-[10px] px-1.5 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-900/5 hover:text-slate-950 sm:h-9 sm:rounded-[11px] sm:px-2.5 dark:text-slate-200 dark:hover:bg-white/10 dark:hover:text-white"
          >
            登录
          </RouterLink>

          <RouterLink
            :to="ctaTo"
            data-test="legal-top-cta"
            class="vp-cta-btn inline-flex h-8 shrink-0 items-center gap-1 whitespace-nowrap rounded-[10px] px-2.5 text-xs font-semibold sm:h-9 sm:rounded-[11px] sm:px-3.5"
          >
            <span class="sm:hidden">{{ isAuthenticated ? "工作台" : "免费开始" }}</span>
            <span class="hidden sm:inline">{{ isAuthenticated ? "进入工作台" : "免费开始" }}</span>
            <ArrowRight :size="13" aria-hidden="true" />
          </RouterLink>
        </div>
      </div>
    </header>

    <main class="mx-auto max-w-[920px] space-y-4 px-4 pt-5 pb-10 sm:px-6 sm:pt-7 sm:pb-12">
      <!-- 移动端协议互切胶囊条（390px 窄屏独立居中，不挤压顶栏） -->
      <div data-test="legal-mobile-switcher" class="flex justify-center md:hidden">
        <nav
          aria-label="法务文档切换"
          class="inline-flex items-center gap-1 rounded-full border border-white/80 bg-slate-200/60 p-1 shadow-[inset_0_1px_2px_rgba(15,23,42,0.06)] dark:border-white/10 dark:bg-slate-900/75"
        >
          <RouterLink
            to="/privacy"
            class="inline-flex items-center gap-1.5 rounded-full px-3.5 py-1 text-xs transition-all"
            :class="
              activePage === 'privacy'
                ? 'bg-white font-semibold text-slate-900 shadow-2xs ring-1 ring-emerald-400/45 dark:bg-slate-800 dark:text-slate-50 dark:ring-emerald-400/40'
                : 'font-medium text-slate-600 hover:text-slate-950 dark:text-slate-300 dark:hover:text-white'
            "
          >
            <span
              v-if="activePage === 'privacy'"
              class="size-1.5 shrink-0 rounded-full bg-emerald-400 shadow-[0_0_6px_rgba(52,211,153,0.9)]"
              aria-hidden="true"
            />
            <span>隐私政策</span>
          </RouterLink>
          <RouterLink
            to="/terms"
            class="inline-flex items-center gap-1.5 rounded-full px-3.5 py-1 text-xs transition-all"
            :class="
              activePage === 'terms'
                ? 'bg-white font-semibold text-slate-900 shadow-2xs ring-1 ring-emerald-400/45 dark:bg-slate-800 dark:text-slate-50 dark:ring-emerald-400/40'
                : 'font-medium text-slate-600 hover:text-slate-950 dark:text-slate-300 dark:hover:text-white'
            "
          >
            <span
              v-if="activePage === 'terms'"
              class="size-1.5 shrink-0 rounded-full bg-emerald-400 shadow-[0_0_6px_rgba(52,211,153,0.9)]"
              aria-hidden="true"
            />
            <span>用户协议</span>
          </RouterLink>
        </nav>
      </div>

      <!-- 区块 2~4：居中 920px 双层磨砂阅读主舱 -->
      <article class="vp-glass-tray p-5 sm:p-8">
        <!-- 主舱头部：语义眉标 + 标题 + 版本 + 3D 冰晶防护盾 -->
        <div class="flex items-start justify-between gap-4">
          <div class="min-w-0 flex-1">
            <p
              class="inline-flex items-center gap-1.5 rounded-full px-3 py-0.5 text-[11px] font-semibold tracking-wide"
              :class="eyebrowTone === 'verified' ? 'vp-state-verified' : 'vp-state-validated'"
            >
              <span
                class="size-1.5 shrink-0 rounded-full"
                :class="
                  eyebrowTone === 'verified'
                    ? 'bg-emerald-500 shadow-[0_0_6px_rgba(16,185,129,0.75)]'
                    : 'bg-sky-500 shadow-[0_0_6px_rgba(56,189,248,0.75)]'
                "
                aria-hidden="true"
              />
              <span>{{ eyebrow }}</span>
            </p>

            <h1
              :data-test="`${activePage}-title`"
              class="mt-2.5 text-2xl leading-tight font-extrabold tracking-tight text-slate-900 sm:text-[28px] dark:text-slate-50"
            >
              {{ title }}
            </h1>

            <p class="mt-1.5 text-xs text-slate-600 dark:text-slate-300">
              {{ meta }}
            </p>
          </div>

          <img
            :src="legalShieldUrl"
            width="60"
            height="60"
            alt=""
            aria-hidden="true"
            class="hidden size-[60px] shrink-0 object-contain select-none dark:brightness-90 dark:contrast-105 sm:block"
          />
        </div>

        <!-- 区块 3：三列核心要点 Bento 承诺子卡 -->
        <div class="mt-5 grid gap-3 sm:grid-cols-3">
          <div v-for="item in highlights" :key="item.title" class="vp-glass-card p-4">
            <span
              class="inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[11px] font-semibold"
              :class="TONE_CLASS[item.tone]"
            >
              <component :is="ICON_MAP[item.icon]" :size="12" aria-hidden="true" />
              <span>{{ item.title }}</span>
            </span>
            <p class="mt-2.5 text-xs leading-relaxed text-slate-700 dark:text-slate-200">
              {{ item.description }}
            </p>
          </div>
        </div>

        <!-- 区块 4：内层高净度条款正文卡 + 停靠式青蓝联系条 -->
        <div
          class="vp-glass-card mt-5 space-y-6 p-5 text-sm leading-7 text-slate-800 sm:p-7 dark:text-slate-200"
        >
          <slot />

          <section
            v-if="$slots.contact"
            class="vp-state-audited rounded-[14px] p-4 text-xs leading-relaxed text-slate-900 dark:text-slate-100"
          >
            <slot name="contact" />
          </section>
        </div>
      </article>
    </main>

    <!-- 区块 5：极简透明页脚 -->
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
          <RouterLink to="/demo" class="hover:text-slate-950 dark:hover:text-white">
            示例报告
          </RouterLink>
          <RouterLink to="/privacy" class="hover:text-slate-950 dark:hover:text-white">
            隐私政策
          </RouterLink>
          <RouterLink to="/terms" class="hover:text-slate-950 dark:hover:text-white">
            用户协议
          </RouterLink>
          <span data-test="legal-footer-version" class="tabular-nums" title="构建版本 · 提交 SHA">
            {{ APP_VERSION_LABEL }}
          </span>
        </div>
      </div>
    </footer>
  </div>
</template>
