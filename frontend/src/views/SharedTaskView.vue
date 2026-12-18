<script setup lang="ts">
// 公开只读分享页（Issue #172）。
//
// 该页面不经过 AppLayout，也不会读取登录态：后端只返回白名单字段
// （标题、状态、正文、参考文献、句级核验、PRISMA 统计），因此前端无需任何脱敏逻辑。
import { computed, onMounted, ref } from "vue";
import { useI18n } from "vue-i18n";
import { getActivePinia } from "pinia";
import { useRoute } from "vue-router";
import { AlertTriangle, BookOpen, Lock } from "lucide-vue-next";

import LocaleSwitcher from "@/components/common/LocaleSwitcher.vue";
import StatusBadge from "@/components/common/StatusBadge.vue";
import { getSharedTask } from "@/api/share";
import type { SharedClaim, SharedTask } from "@/api/types";
import { resolvePublicLocalePath, type AppLocale } from "@/i18n";
import { renderMarkdown } from "@/utils/markdown";

const { t, locale } = useI18n();
const isEn = computed(() => locale.value === "en");
const hasActivePinia = Boolean(getActivePinia());

function resolvePath(path: string): string {
  return resolvePublicLocalePath(path, locale.value as AppLocale) ?? path;
}

const route = useRoute();
const token = computed(() => String(route.params.token ?? ""));

const data = ref<SharedTask | null>(null);
const loading = ref(true);
const notFound = ref(false);
const error = ref<string | null>(null);

const bodyHtml = computed(() => renderMarkdown(data.value?.final_output ?? ""));

function verdictLabel(verdict: string): string {
  const known = ["supported", "partially_supported", "unsupported", "uncertain"];
  return known.includes(verdict) ? t(`public.shared.verdicts.${verdict}`) : verdict;
}

function claimStatLabel(key: string): string {
  const known = ["total", "supported", "partially_supported", "unsupported", "uncertain"];
  return known.includes(key) ? t(`public.shared.claimStats.${key}`) : key;
}

function prismaLabel(key: string): string {
  const known = [
    "identified_total",
    "duplicates_removed",
    "title_abstract_screened",
    "title_abstract_excluded",
    "fulltext_screened",
    "fulltext_excluded",
    "included",
    "corpus_locked",
  ];
  return known.includes(key) ? t(`public.shared.prismaLabels.${key}`) : key;
}

const claimStats = computed(() =>
  Object.entries(data.value?.claim_stats ?? {}).filter(([, value]) => typeof value === "number"),
);

const prismaRows = computed(() =>
  Object.entries(data.value?.prisma ?? {})
    .filter(([, value]) => typeof value === "number")
    .map(([key, value]) => ({ key, label: prismaLabel(key), value: value as number })),
);

function claimTone(verdict: string): string {
  switch (verdict) {
    case "supported":
      return "border-emerald-600/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300";
    case "partially_supported":
      return "border-amber-600/30 bg-amber-500/10 text-amber-700 dark:text-amber-300";
    case "unsupported":
      return "border-destructive/30 bg-destructive/10 text-destructive";
    default:
      return "border-border bg-muted/40 text-muted-foreground";
  }
}

function refIds(claim: SharedClaim): string[] {
  return claim.cited_ref_ids ?? [];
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
      error.value = err instanceof Error ? err.message : t("public.shared.loadError");
    }
  } finally {
    loading.value = false;
  }
}

onMounted(load);
</script>

<template>
  <div class="min-h-screen bg-background text-foreground">
    <header class="border-b border-border/70 bg-background/90 backdrop-blur">
      <div class="mx-auto flex max-w-4xl items-center justify-between gap-3 px-5 py-3">
        <div class="flex items-center gap-2">
          <span class="text-base font-semibold tracking-tight">VeriPaper</span>
          <span
            class="inline-flex items-center gap-1 rounded-full border border-border bg-muted/50 px-2 py-0.5 text-[11px] text-muted-foreground"
          >
            <Lock :size="11" aria-hidden="true" />
            {{ t("public.shared.badge") }}
          </span>
        </div>
        <div class="flex items-center gap-3">
          <router-link
            :to="resolvePath('/')"
            class="text-xs text-muted-foreground underline-offset-2 hover:underline"
          >
            {{ t("public.shared.learnMore") }}
          </router-link>
          <LocaleSwitcher
            v-if="hasActivePinia"
            variant="pill"
            placement="bottom-end"
            test-prefix="shared-locale"
          />
        </div>
      </div>
    </header>

    <main class="mx-auto max-w-4xl px-5 py-8">
      <!-- 加载态：骨架而非转圈 -->
      <div v-if="loading" class="grid gap-4" data-test="shared-task-loading">
        <div class="h-8 w-2/3 animate-pulse rounded-md bg-muted" />
        <div class="h-4 w-1/3 animate-pulse rounded-md bg-muted" />
        <div class="h-64 animate-pulse rounded-lg bg-muted" />
      </div>

      <!-- 链接无效 / 已撤销 -->
      <div
        v-else-if="notFound"
        data-test="shared-not-found"
        class="mx-auto mt-16 max-w-md rounded-xl border border-border bg-card px-6 py-10 text-center"
      >
        <Lock :size="28" class="mx-auto text-muted-foreground" aria-hidden="true" />
        <h1 class="mt-3 text-lg font-semibold">{{ t("public.shared.invalidTitle") }}</h1>
        <p class="mt-2 text-sm text-muted-foreground">
          {{ t("public.shared.invalidDesc") }}
        </p>
      </div>

      <div v-else-if="error" data-test="shared-task-error" class="mx-auto mt-16 max-w-md">
        <div class="flex items-start gap-2 rounded-lg border border-destructive/30 bg-destructive/5 px-4 py-3 text-sm text-destructive">
          <AlertTriangle :size="16" class="mt-0.5 shrink-0" aria-hidden="true" />
          <span>{{ error }}</span>
        </div>
      </div>

      <article v-else-if="data" data-test="shared-task-page" class="grid gap-8">
        <header class="grid gap-3">
          <h1 data-test="shared-task-title" class="text-2xl font-semibold leading-snug tracking-tight">
            {{ data.title }}
          </h1>
          <div class="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            <StatusBadge :status="data.status" />
            <span v-if="data.created_at">
              {{ t("public.shared.createdAt", { time: data.created_at.slice(0, 19).replace("T", " ") }) }}
            </span>
            <span v-if="data.expires_at" class="inline-flex items-center gap-1">
              {{ t("public.shared.expiresAt", { date: data.expires_at.slice(0, 10) }) }}
            </span>
          </div>
        </header>

        <!-- 正文（renderMarkdown = marked + DOMPurify 安全链） -->
        <section
          class="md-body rounded-lg border border-border bg-card px-5 py-6 font-display sm:px-8"
          data-test="shared-task-markdown"
          v-html="bodyHtml"
        />

        <!-- PRISMA 筛选统计 -->
        <section v-if="prismaRows.length" data-test="shared-prisma" class="grid gap-2">
          <h2 class="text-sm font-semibold text-foreground">{{ t("public.shared.prismaTitle") }}</h2>
          <dl class="grid grid-cols-2 gap-2 sm:grid-cols-4">
            <div
              v-for="row in prismaRows"
              :key="row.key"
              class="rounded-lg border border-border bg-card px-3 py-2"
            >
              <dt class="text-[11px] text-muted-foreground">{{ row.label }}</dt>
              <dd class="mt-0.5 text-lg font-semibold tabular-nums">{{ row.value }}</dd>
            </div>
          </dl>
        </section>

        <!-- 句级证据核验 -->
        <section v-if="data.claims.length" data-test="shared-claims" class="grid gap-2">
          <div class="flex flex-wrap items-baseline justify-between gap-2">
            <h2 class="text-sm font-semibold text-foreground">{{ t("public.shared.citationsTitle") }}</h2>
            <p class="text-[11px] text-muted-foreground">
              <template v-for="(stat, index) in claimStats" :key="stat[0]">
                <span v-if="index > 0"> · </span>{{ claimStatLabel(stat[0]) }}
                {{ stat[1] }}
              </template>
            </p>
          </div>
          <ul class="grid gap-2">
            <li
              v-for="(claim, index) in data.claims"
              :key="index"
              class="rounded-lg border border-border bg-card px-4 py-3"
              data-test="shared-claim-item"
            >
              <div class="flex flex-wrap items-center gap-2">
                <span
                  class="rounded-full border px-2 py-0.5 text-[11px] font-medium"
                  :class="claimTone(claim.verdict)"
                >
                  {{ verdictLabel(claim.verdict) }}
                </span>
                <span v-if="typeof claim.confidence === 'number'" class="text-[11px] text-muted-foreground">
                  {{ t("public.shared.confidence", { pct: Math.round(claim.confidence * 100) }) }}
                </span>
                <span v-if="refIds(claim).length" class="text-[11px] text-muted-foreground">
                  {{ t("public.shared.sources", { refs: refIds(claim).join(isEn ? ", " : "、") }) }}
                </span>
              </div>
              <blockquote class="mt-2 border-l-2 border-border pl-3 text-sm leading-relaxed">
                {{ claim.sentence_text }}
              </blockquote>
              <p v-if="claim.rationale" class="mt-2 text-xs leading-relaxed text-muted-foreground">
                {{ claim.rationale }}
              </p>
            </li>
          </ul>
        </section>

        <!-- 参考文献 -->
        <section v-if="data.references.length" data-test="shared-references" class="grid gap-2">
          <h2 class="flex items-center gap-1.5 text-sm font-semibold text-foreground">
            <BookOpen :size="14" aria-hidden="true" />
            {{ t("public.shared.referencesTitle") }}
          </h2>
          <ol class="grid list-decimal gap-1.5 pl-5 text-xs leading-relaxed text-muted-foreground">
            <li v-for="(reference, index) in data.references" :key="index">
              <span class="text-foreground">{{ reference.title }}</span>
              <span v-if="reference.authors?.length"> · {{ reference.authors.join(isEn ? ", " : "，") }}</span>
              <span v-if="reference.year"> · {{ reference.year }}</span>
              <span v-if="reference.venue"> · {{ reference.venue }}</span>
              <span v-if="reference.doi" class="font-mono"> · DOI {{ reference.doi }}</span>
            </li>
          </ol>
        </section>

        <footer class="border-t border-border/70 pt-4 text-[11px] leading-relaxed text-muted-foreground">
          {{ t("public.shared.footerNote") }}
        </footer>
      </article>
    </main>
  </div>
</template>
