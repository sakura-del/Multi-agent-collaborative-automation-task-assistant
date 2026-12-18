<script setup lang="ts">
import { computed, ref } from "vue";
import { useI18n } from "vue-i18n";
import { Check, ShieldCheck } from "lucide-vue-next";

import { useCursorSpotlight } from "@/composables/useCursorSpotlight";
import { resolvePublicLocalePath, type AppLocale } from "@/i18n";
import "@/assets/paper-spotlight.css";

/**
 * 认证流共用左侧品牌展示面板（登录 / 注册 / 密码重置统一使用，Issue #39）。
 *
 * `headingTag` 默认为 `"h1"`；当右侧表单页本身将页面标题设为 `<h1>`（如密码重置页
 * E2E / 单测依赖 `h1 = 重置密码`）时，可传入 `"p"` 保持单页唯一主标题语义。
 */
withDefaults(
  defineProps<{
    headingTag?: "h1" | "p";
  }>(),
  {
    headingTag: "h1",
  },
);

const { t, locale } = useI18n();
const isEn = computed(() => locale.value === "en");
const homePath = computed(() => resolvePublicLocalePath("/", locale.value as AppLocale) ?? "/");

const authProofs = computed(() => ({
  1: {
    source: t("public.auth.proof1Source"),
    badge: t("public.auth.proof1Badge"),
    citation: t("public.auth.proof1Citation"),
  },
  2: {
    source: t("public.auth.proof2Source"),
    badge: t("public.auth.proof2Badge"),
    citation: t("public.auth.proof2Citation"),
  },
}));

const activeProofIndex = ref<1 | 2>(1);
const activeProof = computed(() => authProofs.value[activeProofIndex.value]);

const trustItems = computed(() =>
  isEn.value
    ? (["arXiv", "PubMed", "OpenAlex", "PRISMA 2020", "CSL 1.0"] as const)
    : (["arXiv", "PubMed", "OpenAlex", "PRISMA 2020", "GB/T 7714-2025"] as const),
);

const panelRef = ref<HTMLElement | null>(null);
const cursorGlowRef = ref<HTMLElement | null>(null);
const { onPointerMove, onPointerLeave } = useCursorSpotlight(panelRef, cursorGlowRef);
</script>

<template>
  <!-- 左侧：学术纸背点阵 + 鼠标阻尼显影微光 + 双层可交互溯源卡（窄屏隐藏） -->
  <section
    ref="panelRef"
    data-test="auth-brand-panel"
    class="vp-paper-grid relative hidden flex-col justify-between overflow-hidden border-r border-[#E5E7EB] bg-[#FAF9F6] px-10 py-8 lg:flex xl:px-14 dark:border-white/[0.08] dark:bg-[#08090A]"
    @pointermove="onPointerMove"
    @pointerleave="onPointerLeave"
  >
    <!-- 显影点阵微光层（z-0，天然位于文字与实底卡片之后） -->
    <div
      ref="cursorGlowRef"
      data-test="auth-cursor-spotlight"
      aria-hidden="true"
      class="vp-cursor-spotlight pointer-events-none absolute inset-0 z-0"
    />
    <!-- 顶部克制聚光晕（浅色淡松石 / 深色淡靛蓝天光） -->
    <div
      aria-hidden="true"
      class="pointer-events-none absolute inset-x-0 top-0 z-0 h-80 bg-[radial-gradient(ellipse_75%_60%_at_50%_0%,rgba(16,185,129,0.065),transparent_72%)] dark:bg-[radial-gradient(ellipse_75%_55%_at_50%_0%,rgba(110,149,255,0.095),transparent_74%)]"
    />

    <RouterLink
      :to="homePath"
      data-test="brand-home"
      :aria-label="t('public.auth.homeAria')"
      class="relative z-10 flex w-fit items-center gap-2.5 rounded-md outline-none focus-visible:ring-2 focus-visible:ring-[#0F4C3A] dark:focus-visible:ring-ring"
    >
      <img src="/logo.svg" alt="" aria-hidden="true" class="size-7" />
      <span class="text-sm font-semibold tracking-tight text-[#111827] dark:text-foreground">
        VeriPaper
      </span>
    </RouterLink>

    <div class="relative z-10 my-auto max-w-lg py-6">
      <component
        :is="headingTag"
        class="font-display text-4xl leading-[1.24] font-semibold tracking-tight xl:text-[2.75rem]"
      >
        <span class="block text-[#111827] dark:text-foreground">{{ t("public.auth.headlineLine1") }}</span>
        <span class="block text-[#0F4C3A] dark:text-primary">{{ t("public.auth.headlineLine2") }}</span>
      </component>
      <p class="mt-4 max-w-md text-sm leading-7 text-[#4B5563] dark:text-muted-foreground">
        {{ t("public.auth.brandSubtitle") }}
      </p>

      <!-- 双层可交互溯源证据卡 -->
      <div
        data-test="login-evidence-proof"
        class="mt-8 overflow-hidden rounded-xl border border-[#E5E7EB] bg-white shadow-[0_12px_32px_-16px_rgba(15,76,58,0.12)] dark:border-border dark:bg-card"
      >
        <div class="p-4 sm:p-5">
          <div class="flex items-center justify-between gap-2 text-[11px] text-[#6B7280] dark:text-muted-foreground">
            <span class="font-medium">{{ t("public.auth.brandSnippetLabel") }}</span>
            <span
              data-test="proof-traceable-tag"
              class="inline-flex items-center gap-1 rounded-full border border-[#E5E7EB] bg-[#FAF9F6] px-2 py-0.5 text-[10px] text-[#4B5563] dark:border-border dark:bg-muted dark:text-muted-foreground"
            >
              <ShieldCheck :size="11" aria-hidden="true" />
              {{ t("public.auth.brandBadge") }}
            </span>
          </div>
          <p class="mt-3 font-display text-sm leading-7 text-[#1F2937] dark:text-card-foreground">
            {{ t("public.auth.snippetPrefix") }}<button
              type="button"
              data-test="login-proof-marker-1"
              :aria-pressed="activeProofIndex === 1"
              class="mx-0.5 inline-flex items-center rounded px-1.5 py-0.2 align-baseline font-sans text-xs font-semibold transition-colors"
              :class="
                activeProofIndex === 1
                  ? 'bg-[#0F4C3A] text-white dark:bg-primary dark:text-primary-foreground'
                  : 'bg-[#0F4C3A]/10 text-[#0F4C3A] hover:bg-[#0F4C3A]/20 dark:bg-primary/15 dark:text-primary dark:hover:bg-primary/25'
              "
              @click="activeProofIndex = 1"
            >[1]</button>{{ t("public.auth.snippetMiddle") }}<button
              type="button"
              data-test="login-proof-marker-2"
              :aria-pressed="activeProofIndex === 2"
              class="mx-0.5 inline-flex items-center rounded px-1.5 py-0.2 align-baseline font-sans text-xs font-semibold transition-colors"
              :class="
                activeProofIndex === 2
                  ? 'bg-[#0F4C3A] text-white dark:bg-primary dark:text-primary-foreground'
                  : 'bg-[#0F4C3A]/10 text-[#0F4C3A] hover:bg-[#0F4C3A]/20 dark:bg-primary/15 dark:text-primary dark:hover:bg-primary/25'
              "
              @click="activeProofIndex = 2"
            >[2]</button>{{ t("public.auth.snippetSuffix") }}
          </p>
        </div>

        <div
          data-test="login-proof-footer"
          class="border-t border-[#E5E7EB] bg-[#F9FAFB] px-4 py-3 text-xs dark:border-border dark:bg-muted/40"
        >
          <Transition name="vp-fade-micro" mode="out-in">
            <div :key="activeProofIndex">
              <div class="flex flex-wrap items-center justify-between gap-2">
                <span class="font-medium text-[#374151] dark:text-foreground">
                  [{{ activeProofIndex }}] {{ activeProof.source }}
                </span>
                <span class="inline-flex items-center gap-1 rounded-full bg-[#0F4C3A]/10 px-2 py-0.5 text-[11px] font-medium text-[#0F4C3A] dark:bg-success/15 dark:text-success">
                  <Check :size="11" :stroke-width="2.4" aria-hidden="true" />
                  {{ activeProof.badge }}
                </span>
              </div>
              <p class="mt-1.5 font-mono text-[10.5px] leading-relaxed break-words text-[#6B7280] dark:text-muted-foreground">
                {{ activeProof.citation }}
              </p>
            </div>
          </Transition>
        </div>
      </div>
    </div>

    <div class="relative z-10 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-neutral-500 dark:text-muted-foreground">
      <template v-for="(item, idx) in trustItems" :key="item">
        <span>{{ item }}</span>
        <span v-if="idx < trustItems.length - 1" aria-hidden="true">·</span>
      </template>
    </div>
  </section>
</template>
