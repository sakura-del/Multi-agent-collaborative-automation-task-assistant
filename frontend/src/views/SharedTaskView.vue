<script setup lang="ts">
/**
 * 界面 5-4：只读综述公开学术分享页（`/share/:token`）。
 *
 * 采用全屏极光画布 + 悬浮分享水晶顶栏 + 居中 980px 珍珠冷白/烟熏黑曜石水晶学术长卷，
 * 100% 保留 shared-task-page / shared-task-title / shared-task-markdown /
 * shared-prisma / shared-claims / shared-claim-item / shared-references 等测试契约。
 */
import { computed, onMounted, ref } from "vue";
import { useRoute } from "vue-router";
import {
  AlertTriangle,
  ArrowRight,
  Bookmark,
  BookOpen,
  Check,
  GitBranch,
  Lock,
  Printer,
  ShieldCheck,
} from "lucide-vue-next";

import StatusBadge from "@/components/common/StatusBadge.vue";
import VeriPaperPrismLogo from "@/components/common/VeriPaperPrismLogo.vue";
import { getSharedTask } from "@/api/share";
import type { SharedClaim, SharedTask } from "@/api/types";
import { renderMarkdown } from "@/utils/markdown";

const route = useRoute();
const token = computed(() => String(route.params.token ?? ""));

const data = ref<SharedTask | null>(null);
const loading = ref(true);
const notFound = ref(false);
const error = ref<string | null>(null);

const bodyHtml = computed(() => {
  const safeHtml = renderMarkdown(data.value?.final_output ?? "");
  return safeHtml.replace(
    /(>[^<]*?)(\[\d{1,3}\])/g,
    (_, prefix: string, cite: string) =>
      `${prefix}<span class="font-semibold text-emerald-600 dark:text-emerald-400">${cite}</span>`,
  );
});

const CLAIM_STAT_LABELS: Record<string, string> = {
  total: "核验论断",
  supported: "有据",
  partially_supported: "部分支撑",
  unsupported: "无据",
  uncertain: "存疑",
};

const PRISMA_LABELS: Record<string, string> = {
  identified_total: "识别记录",
  duplicates_removed: "去重剔除",
  screened_total: "题录初筛",
  title_abstract_screened: "题录筛选",
  title_abstract_excluded: "题录剔除",
  excluded_screening: "初筛排除",
  eligible_total: "全文评估",
  full_text_assessed: "全文评估",
  fulltext_screened: "全文评估",
  fulltext_excluded: "全文剔除",
  excluded_full_text: "全文排除",
  excluded_total: "已排除文献",
  included: "最终纳入",
  included_total: "最终纳入",
  corpus_locked: "锁定语料",
};

const claimStats = computed(() =>
  Object.entries(data.value?.claim_stats ?? {}).filter(([, value]) => typeof value === "number"),
);

const prismaRows = computed(() =>
  Object.entries(data.value?.prisma ?? {})
    .filter(([, value]) => typeof value === "number")
    .map(([key, value]) => ({ key, label: PRISMA_LABELS[key] ?? key, value: value as number })),
);

function claimBadgeMeta(verdict: string): {
  visualLabel: string;
  srLegacyLabel: string | null;
  pillClass: string;
  kind: "verified" | "partial" | "unsupported" | "uncertain";
} {
  switch (verdict) {
    case "supported":
      return {
        visualLabel: "原文已证实",
        srLegacyLabel: "有据可依",
        pillClass: "vp-state-verified",
        kind: "verified",
      };
    case "partially_supported":
      return {
        visualLabel: "部分支撑",
        srLegacyLabel: null,
        pillClass: "vp-state-conflicting",
        kind: "partial",
      };
    case "unsupported":
      return {
        visualLabel: "无据可查",
        srLegacyLabel: null,
        pillClass: "border-rose-500/35 bg-rose-500/12 text-rose-700 dark:border-rose-400/40 dark:text-rose-300",
        kind: "unsupported",
      };
    default:
      return {
        visualLabel: "证据不足",
        srLegacyLabel: null,
        pillClass: "border-slate-200/90 bg-slate-100/90 text-muted-foreground dark:border-white/12 dark:bg-white/[0.06]",
        kind: "uncertain",
      };
  }
}

function refIds(claim: SharedClaim): string[] {
  return claim.cited_ref_ids ?? [];
}

function printPage(): void {
  if (typeof window !== "undefined" && typeof window.print === "function") {
    window.print();
  }
}

async function load(): Promise<void> {
  loading.value = true;
  notFound.value = false;
  error.value = null;
  try {
    data.value = await getSharedTask(token.value);
  } catch (err) {
    const status = (err as { status?: number }).status;
    if (status === 404 || status === 410) {
      notFound.value = true;
    } else {
      error.value = err instanceof Error ? err.message : "加载分享内容失败";
    }
  } finally {
    loading.value = false;
  }
}

onMounted(load);
</script>

<template>
  <div class="vp-aurora-canvas min-h-screen pt-3 pb-10 text-foreground">
    <!-- 顶部全宽悬浮分享水晶栏（与工作台顶栏一致 mx-4 全宽拉满） -->
    <header class="vp-glass-navbar mx-4 flex flex-wrap items-center justify-between gap-3 rounded-2xl px-5 py-2.5 print:hidden">
      <div class="flex flex-wrap items-center gap-2.5">
        <router-link to="/" class="inline-flex items-center gap-2 font-semibold tracking-tight text-foreground">
          <VeriPaperPrismLogo :size="24" />
          <span class="text-[15px]">VeriPaper</span>
        </router-link>
        <span
          class="inline-flex items-center gap-1.5 rounded-full border border-sky-400/35 bg-sky-500/10 px-2.5 py-0.5 text-[11px] font-medium text-sky-700 dark:border-sky-400/40 dark:bg-sky-400/12 dark:text-sky-200"
        >
          <Lock :size="11" aria-hidden="true" />
          <span>
            只读学术分享
            <template v-if="data?.expires_at"> · 有效期至 {{ data.expires_at.slice(0, 10) }}</template>
          </span>
        </span>
      </div>

      <div class="flex flex-wrap items-center gap-2">
        <button
          type="button"
          data-test="shared-print-btn"
          class="inline-flex items-center gap-1.5 rounded-[10px] border border-slate-200/90 bg-white/90 px-3 py-1.5 text-xs font-medium text-foreground shadow-2xs transition-colors hover:bg-white dark:border-white/14 dark:bg-white/[0.06] dark:hover:bg-white/12"
          @click="printPage"
        >
          <Printer :size="13.5" aria-hidden="true" />
          <span>打印 / 导出 PDF</span>
        </button>

        <router-link
          to="/"
          class="inline-flex items-center gap-1.5 rounded-full bg-gradient-to-r from-[#5694F7] via-[#757BF6] to-[#986BFF] px-3.5 py-1.5 text-xs font-semibold text-white shadow-[0_6px_16px_-4px_rgba(99,102,241,0.45)] transition-opacity hover:opacity-95"
        >
          <span>使用 VeriPaper 开始研究</span>
          <ArrowRight :size="13" aria-hidden="true" />
        </router-link>
      </div>
    </header>

    <main class="mx-auto max-w-[980px] px-4">
      <!-- 加载态骨架（非转圈） -->
      <div
        v-if="loading"
        class="vp-glass-tray vp-command-hub-surface my-6 grid gap-4 rounded-[26px] p-6 sm:p-9"
        data-test="shared-task-loading"
      >
        <div class="h-8 w-2/3 animate-pulse rounded-md bg-slate-200/75 motion-reduce:animate-none dark:bg-white/[0.06]" />
        <div class="h-4 w-1/3 animate-pulse rounded-md bg-slate-200/65 motion-reduce:animate-none dark:bg-white/[0.05]" />
        <div class="h-64 animate-pulse rounded-[18px] bg-slate-200/60 motion-reduce:animate-none dark:bg-white/[0.04]" />
      </div>

      <!-- 链接无效 / 已撤销 -->
      <div
        v-else-if="notFound"
        data-test="shared-not-found"
        class="vp-glass-tray vp-command-hub-surface mx-auto mt-14 max-w-md rounded-[26px] px-6 py-10 text-center"
      >
        <Lock :size="28" class="mx-auto text-muted-foreground" aria-hidden="true" />
        <h1 class="mt-3 text-lg font-semibold text-foreground">链接无效或已撤销</h1>
        <p class="mt-2 text-sm text-muted-foreground">
          分享链接可能已过期、被作者撤销，或从未存在。请联系分享者重新生成。
        </p>
      </div>

      <div
        v-else-if="error"
        data-test="shared-task-error"
        class="vp-glass-tray vp-command-hub-surface mx-auto mt-14 max-w-md rounded-[24px] p-5"
      >
        <div class="flex items-start gap-2 rounded-[14px] border border-destructive/30 bg-destructive/8 px-4 py-3 text-sm text-destructive">
          <AlertTriangle :size="16" class="mt-0.5 shrink-0" aria-hidden="true" />
          <span>{{ error }}</span>
        </div>
      </div>

      <!-- 居中 980px 珍珠冷白/烟熏黑曜石水晶学术长卷 -->
      <article
        v-else-if="data"
        data-test="shared-task-page"
        class="vp-glass-tray vp-command-hub-surface mx-auto my-6 grid gap-6 rounded-[26px] p-6 sm:p-9"
      >
        <header class="grid gap-3 border-b border-slate-200/80 pb-4 dark:border-white/10">
          <h1 data-test="shared-task-title" class="text-2xl font-bold leading-snug tracking-tight text-foreground sm:text-[26px]">
            {{ data.title }}
          </h1>
          <div class="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            <StatusBadge :status="data.status" />
            <span v-if="data.created_at" class="tabular-nums">
              创建于 {{ data.created_at.slice(0, 10) }}
            </span>
            <span v-if="data.references.length" class="tabular-nums">
              · 纳入 {{ data.references.length }} 篇核心文献
            </span>
            <span v-if="data.expires_at" class="inline-flex items-center gap-1 tabular-nums">
              · 链接到期 {{ data.expires_at.slice(0, 10) }}
            </span>
          </div>
        </header>

        <!-- PRISMA 2020 筛选统计 -->
        <section v-if="prismaRows.length" data-test="shared-prisma" class="grid gap-2.5">
          <h2 class="flex items-center gap-1.5 text-sm font-semibold text-foreground">
            <GitBranch :size="14" class="text-slate-500 dark:text-slate-300" aria-hidden="true" />
            <span>PRISMA 2020 筛选统计</span>
          </h2>
          <dl class="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <div
              v-for="(row, rIdx) in prismaRows"
              :key="row.key"
              :data-test="`shared-prisma-card-${rIdx}`"
              class="rounded-[14px] border border-slate-200/85 bg-white/90 px-4 py-3 dark:border-white/10 dark:bg-white/[0.045]"
            >
              <dt class="text-[11px] font-medium text-muted-foreground">{{ row.label }}</dt>
              <dd class="mt-0.5 text-xl font-bold text-foreground tabular-nums">
                {{ row.value.toLocaleString() }} <span class="text-xs font-normal text-muted-foreground">篇</span>
              </dd>
            </div>
          </dl>
        </section>

        <!-- 综述正文：去多余外框，融入主水晶舱学术排版 -->
        <section class="grid gap-2.5">
          <h2 class="flex items-center gap-1.5 text-sm font-semibold text-foreground">
            <Bookmark :size="14" class="text-slate-500 dark:text-slate-300" aria-hidden="true" />
            <span>综述正文</span>
          </h2>
          <div
            class="md-body w-full max-w-none font-display [&_p]:max-w-none [&_li]:max-w-none [&_blockquote]:max-w-none [&_h2]:border-b-0 [&_h2]:pb-0"
            data-test="shared-task-markdown"
            v-html="bodyHtml"
          />
        </section>

        <!-- 句级四态证据核验摘录（双列微晶卡） -->
        <section v-if="data.claims.length" data-test="shared-claims" class="grid gap-3">
          <div class="flex flex-wrap items-baseline justify-between gap-2">
            <h2 class="flex items-center gap-1.5 text-sm font-semibold text-foreground">
              <ShieldCheck :size="14" class="text-slate-500 dark:text-slate-300" aria-hidden="true" />
              <span>句级四态证据核验摘录</span>
            </h2>
            <p class="text-[11.5px] text-muted-foreground tabular-nums">
              <template v-for="(stat, index) in claimStats" :key="stat[0]">
                <span v-if="index > 0"> · </span>{{ CLAIM_STAT_LABELS[stat[0]] ?? stat[0] }}
                {{ stat[1] }}
              </template>
            </p>
          </div>
          <ul class="grid gap-3 md:grid-cols-2">
            <li
              v-for="(claim, index) in data.claims"
              :key="index"
              class="flex flex-col gap-2.5 rounded-[16px] border border-slate-200/85 bg-white/90 px-4 py-3.5 dark:border-white/10 dark:bg-white/[0.045]"
              data-test="shared-claim-item"
            >
              <div>
                <span
                  data-test="shared-claim-pill"
                  class="inline-flex flex-wrap items-center gap-1.5 rounded-full border px-3 py-0.5 text-[11px] font-semibold tabular-nums"
                  :class="claimBadgeMeta(claim.verdict).pillClass"
                >
                  <Check v-if="claimBadgeMeta(claim.verdict).kind === 'verified'" :size="11.5" aria-hidden="true" />
                  <AlertTriangle v-else-if="claimBadgeMeta(claim.verdict).kind === 'partial' || claimBadgeMeta(claim.verdict).kind === 'unsupported'" :size="11.5" aria-hidden="true" />
                  <span>{{ claimBadgeMeta(claim.verdict).visualLabel }}</span>
                  <span v-if="typeof claim.confidence === 'number'">· 置信度 {{ Math.round(claim.confidence * 100) }}%</span>
                  <span v-if="refIds(claim).length">· 出处 [{{ refIds(claim).join("、") }}]</span>
                  <span v-if="claimBadgeMeta(claim.verdict).srLegacyLabel" class="sr-only">
                    {{ claimBadgeMeta(claim.verdict).srLegacyLabel }}
                  </span>
                </span>
              </div>

              <div class="space-y-1">
                <p class="text-[11px] font-semibold text-foreground">引用原句</p>
                <blockquote class="border-l-2 border-sky-400/60 pl-3 text-[13px] leading-relaxed text-foreground">
                  {{ claim.sentence_text }}
                </blockquote>
              </div>

              <div v-if="claim.rationale" class="space-y-1 border-t border-slate-200/75 pt-2 dark:border-white/10">
                <p class="text-[11px] font-semibold text-foreground">核验依据</p>
                <p class="text-xs leading-relaxed text-muted-foreground">
                  {{ claim.rationale }}
                </p>
              </div>
            </li>
          </ul>
        </section>

        <!-- 参考文献 -->
        <section v-if="data.references.length" data-test="shared-references" class="grid gap-2.5">
          <h2 class="flex items-center gap-1.5 text-sm font-semibold text-foreground">
            <BookOpen :size="14" class="text-slate-500 dark:text-slate-300" aria-hidden="true" />
            <span>参考文献</span>
          </h2>
          <ol class="grid list-decimal gap-1.5 rounded-[16px] border border-slate-200/85 bg-white/88 py-3.5 pr-4 pl-8 text-xs leading-relaxed text-muted-foreground dark:border-white/10 dark:bg-white/[0.04]">
            <li v-for="(reference, index) in data.references" :key="index">
              <span class="font-medium text-foreground">{{ reference.title }}</span>
              <span v-if="reference.authors?.length"> · {{ reference.authors.join("，") }}</span>
              <span v-if="reference.year"> · {{ reference.year }}</span>
              <span v-if="reference.venue"> · {{ reference.venue }}</span>
              <span v-if="reference.doi" class="font-mono"> · DOI {{ reference.doi }}</span>
            </li>
          </ol>
        </section>

        <footer class="border-t border-slate-200/80 pt-4 text-[11px] leading-relaxed text-muted-foreground dark:border-white/10">
          本页为作者自愿公开的只读学术快照，仅展示综述正文、参考文献、句级核验与 PRISMA 统计；
          不包含账号信息、任务配置、配额、模型凭据或任何 API 密钥。分享链接可被作者随时撤销。
        </footer>
      </article>
    </main>
  </div>
</template>
