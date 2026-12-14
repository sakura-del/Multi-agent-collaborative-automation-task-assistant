<script setup lang="ts">
import { ref } from "vue";
import { ArrowRight, CheckCircle2, FileText, ShieldCheck, X } from "lucide-vue-next";

import { Button } from "@/components/ui/button";
import { MotionDrawer } from "@/components/ui/drawer";
import {
  DEMO_CITATIONS,
  DEMO_CSL_OPTIONS,
  DEMO_FULL_REPORT,
  type DemoCslStyle,
} from "./landing-demo-data";

const props = defineProps<{
  open: boolean;
}>();

const emit = defineEmits<{
  (event: "update:open", value: boolean): void;
  (event: "start"): void;
}>();

const selectedCsl = ref<DemoCslStyle>("gbt7714");

function close() {
  emit("update:open", false);
}
</script>

<template>
  <MotionDrawer
    :open="props.open"
    side="right"
    width-class="w-full max-w-2xl"
    aria-label="真实示范综述报告"
    :backdrop-attrs="{ 'data-test': 'landing-report-backdrop' }"
    :panel-attrs="{ 'data-test': 'landing-report-drawer' }"
    class="vp-aurora-canvas border-white/80 text-slate-900 dark:border-white/15 dark:text-slate-50"
    @update:open="emit('update:open', $event)"
  >
    <!-- 抽屉顶栏 -->
    <header class="flex items-start justify-between gap-3 border-b border-slate-200/80 bg-white/85 px-5 py-4 backdrop-blur-xl dark:border-white/10 dark:bg-slate-900/85">
      <div class="min-w-0">
        <div class="flex flex-wrap items-center gap-2 text-[11px] text-slate-500 dark:text-slate-400">
          <span class="vp-state-verified inline-flex items-center gap-1 rounded px-1.5 py-0.5 font-medium">
            <FileText :size="11" aria-hidden="true" />
            示范任务快照
          </span>
          <span class="tabular-nums">检索 {{ DEMO_FULL_REPORT.searchedCount }} 篇</span>
          <span>·</span>
          <span class="tabular-nums">纳入 {{ DEMO_FULL_REPORT.includedCount }} 篇</span>
          <span>·</span>
          <span class="tabular-nums">耗时 {{ DEMO_FULL_REPORT.durationText }}</span>
        </div>
        <h2 class="mt-1.5 font-display text-base leading-snug font-semibold text-slate-900 dark:text-slate-50">
          {{ DEMO_FULL_REPORT.title }}
        </h2>
      </div>

      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        data-test="close-report-drawer"
        aria-label="关闭示范报告"
        class="shrink-0 text-slate-500 hover:bg-black/5 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-white/10 dark:hover:text-white"
        @click="close"
      >
        <X :size="15" aria-hidden="true" />
      </Button>
    </header>

    <!-- 主体滚动区 -->
    <div class="min-h-0 flex-1 space-y-4 overflow-y-auto p-5">
      <!-- 四态引用核验统计条 -->
      <div
        data-test="report-verification-summary"
        class="vp-glass-tray p-4"
      >
        <div class="flex flex-wrap items-center justify-between gap-2">
          <span class="inline-flex items-center gap-1.5 text-xs font-semibold text-emerald-700 dark:text-emerald-400">
            <ShieldCheck :size="14" aria-hidden="true" />
            Crossref / OpenAlex 四态引文核验报告
          </span>
          <span class="text-[11px] text-slate-500 dark:text-slate-400">
            {{ DEMO_FULL_REPORT.model }}
          </span>
        </div>
        <div class="mt-2.5 grid grid-cols-2 gap-2 text-xs sm:grid-cols-4">
          <div class="vp-state-verified rounded-[12px] px-2.5 py-1.5">
            <span class="text-[11px] opacity-85">核验通过</span>
            <p class="mt-0.5 font-semibold tabular-nums">
              {{ DEMO_FULL_REPORT.verification.verified }} 条
            </p>
          </div>
          <div class="vp-state-conflicting rounded-[12px] px-2.5 py-1.5">
            <span class="text-[11px] opacity-85">部分匹配</span>
            <p class="mt-0.5 font-semibold tabular-nums">
              {{ DEMO_FULL_REPORT.verification.partial }} 条
            </p>
          </div>
          <div class="vp-glass-card px-2.5 py-1.5">
            <span class="text-[11px] text-slate-500 dark:text-slate-400">存疑拦截</span>
            <p class="mt-0.5 font-semibold tabular-nums">
              {{ DEMO_FULL_REPORT.verification.dubious }} 条
            </p>
          </div>
          <div class="vp-glass-card px-2.5 py-1.5">
            <span class="text-[11px] text-slate-500 dark:text-slate-400">未核验</span>
            <p class="mt-0.5 font-semibold tabular-nums">
              {{ DEMO_FULL_REPORT.verification.unverified }} 条
            </p>
          </div>
        </div>
      </div>

      <!-- 综述成稿正文 -->
      <article class="vp-glass-card p-5">
        <div class="md-body font-display">
          <template v-for="section in DEMO_FULL_REPORT.sections" :key="section.heading">
            <h2>{{ section.heading }}</h2>
            <p v-for="(para, idx) in section.paragraphs" :key="idx">
              {{ para }}
            </p>
          </template>
        </div>

        <!-- 参考文献区块（支持切换 CSL 格式） -->
        <div class="mt-6 border-t border-slate-200/80 pt-4 dark:border-white/10">
          <div class="mb-3 flex flex-wrap items-center justify-between gap-2">
            <h3 class="text-sm font-semibold text-slate-900 dark:text-slate-50">
              参考文献（节选）
            </h3>
            <div class="flex items-center gap-1.5 text-xs">
              <span class="text-slate-500 dark:text-slate-400">格式：</span>
              <select
                v-model="selectedCsl"
                data-test="drawer-csl-select"
                aria-label="切换示范报告引用格式"
                class="h-7 rounded-md border border-slate-200 bg-white px-2 text-xs font-medium text-slate-900 outline-none focus-visible:border-sky-500 dark:border-white/15 dark:bg-slate-800 dark:text-slate-100"
              >
                <option v-for="opt in DEMO_CSL_OPTIONS" :key="opt.value" :value="opt.value">
                  {{ opt.label }}
                </option>
              </select>
            </div>
          </div>

          <ol class="space-y-2.5 text-xs leading-relaxed text-slate-700 dark:text-slate-300">
            <li
              v-for="item in DEMO_CITATIONS"
              :key="item.index"
              class="rounded-xl border border-slate-200/80 bg-slate-50/80 p-3 dark:border-white/10 dark:bg-slate-900/60"
            >
              <p class="font-mono text-[11px] break-words">{{ item.formatted[selectedCsl] }}</p>
              <p class="mt-1 inline-flex items-center gap-1 text-[10px] font-medium text-emerald-700 dark:text-emerald-400">
                <CheckCircle2 :size="11" aria-hidden="true" />
                {{ item.source }} · DOI {{ item.doi }}
              </p>
            </li>
          </ol>
        </div>
      </article>
    </div>

    <!-- 抽屉底栏 -->
    <footer class="flex flex-wrap items-center justify-between gap-3 border-t border-slate-200/80 bg-white/85 px-5 py-3 backdrop-blur-xl dark:border-white/10 dark:bg-slate-900/85">
      <RouterLink
        to="/demo"
        data-test="drawer-open-demo-page"
        class="text-xs font-medium text-sky-700 underline-offset-4 hover:underline dark:text-emerald-300"
        @click="close"
      >
        在新页面打开完整示例 →
      </RouterLink>
      <button
        type="button"
        data-test="drawer-start-cta"
        class="vp-cta-btn inline-flex h-8 items-center gap-1.5 rounded-[10px] px-3.5 text-xs font-semibold"
        @click="
          close();
          emit('start');
        "
      >
        <span>用我的课题开始综述</span>
        <ArrowRight :size="13" aria-hidden="true" />
      </button>
    </footer>
  </MotionDrawer>
</template>
