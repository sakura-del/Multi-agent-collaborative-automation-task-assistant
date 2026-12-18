<script setup lang="ts">
import { computed } from "vue";
import { useI18n } from "vue-i18n";
import { ChevronLeft, ChevronRight, LocateFixed, X } from "lucide-vue-next";

import { Button } from "@/components/ui/button";
import { MotionDrawer } from "@/components/ui/drawer";
import type { BibliographyEntry, ClaimCheckResult } from "@/api/types";
import { highlightQuote } from "@/utils/claim-highlight";
import {
  CLAIM_VERDICT_LABELS,
  CLAIM_VERDICT_TONES,
  claimSeverity,
  formatEvidenceLocator,
} from "@/utils/claim-verdict";
import { QUALITY_FLAG_LABELS, parseQualityFlags, stripCitationMarkers } from "@/utils/citation-quality";

// 点击正文 [En] 打开的「来源核验」抽屉（Issue #31 Phase 2）。
//
// 只读、不改正文：用户在这里看到「这句话被判定成什么 + 依据是哪段原文」，
// 再回到正文自己改。判定结论缺失时明确说「尚未核验」，不拿空格子冒充通过。
const props = defineProps<{
  open: boolean;
  index: number | null;
  entry: BibliographyEntry | null;
  claims: ClaimCheckResult[];
  /** 证据矩阵格子打开时的自定义标题（不传时沿用「来源核验 · [E#]」） */
  title?: string | null;
  subtitle?: string | null;
  /** 全部可切换的引用序号列表，供抽屉内「上一条 / 下一条」连续查看（#142 #5） */
  availableIndices?: number[];
  /** 可跳回正文定位的目标引用序号 */
  locateIndex?: number | null;
}>();

const emit = defineEmits<{
  close: [];
  selectCitation: [index: number];
  locateInPaper: [index: number];
}>();

const { t } = useI18n();

const orderedIndices = computed(() => props.availableIndices ?? []);
const currentPos = computed(() =>
  props.index === null ? -1 : orderedIndices.value.indexOf(props.index),
);
const canSwitchCitations = computed(
  () => props.index !== null && orderedIndices.value.length > 1 && currentPos.value >= 0,
);
const hasPrevCitation = computed(() => canSwitchCitations.value && currentPos.value > 0);
const hasNextCitation = computed(
  () => canSwitchCitations.value && currentPos.value < orderedIndices.value.length - 1,
);
const effectiveLocateIndex = computed(() => props.index ?? props.locateIndex ?? null);

function goPrevCitation() {
  if (!hasPrevCitation.value) return;
  const target = orderedIndices.value[currentPos.value - 1];
  if (typeof target === "number") emit("selectCitation", target);
}

function goNextCitation() {
  if (!hasNextCitation.value) return;
  const target = orderedIndices.value[currentPos.value + 1];
  if (typeof target === "number") emit("selectCitation", target);
}

const sortedClaims = computed(() =>
  [...props.claims].sort((a, b) => claimSeverity(a.verdict) - claimSeverity(b.verdict)),
);

const qualityFlags = computed(() => parseQualityFlags(props.entry?.quality_flags));

const safeUrl = computed(() => {
  const url = props.entry?.url ?? null;
  return url && /^https?:\/\//i.test(url) ? url : null;
});

/** 每条论断的原文高亮结果：quote 不在片段里时不标红，并给出明确提示。 */
const renderedClaims = computed(() =>
  sortedClaims.value.map((claim) => {
    // 内部证据编号（`[E1]`）在抽屉里没有联动意义，展示前先移除（Issue #78 #3）
    const passage = stripCitationMarkers(claim.evidence_passage ?? "");
    const highlighted = passage
      ? highlightQuote(passage, claim.evidence_quote)
      : { html: "", matched: false };
    return {
      claim,
      label: CLAIM_VERDICT_LABELS[claim.verdict],
      tone: CLAIM_VERDICT_TONES[claim.verdict],
      confidence: Math.round(claim.confidence * 100),
      passageHtml: highlighted.html,
      quoteMissing: Boolean(claim.evidence_quote) && !highlighted.matched,
      locatorLabel: formatEvidenceLocator(claim.locator),
    };
  }),
);
</script>

<template>
  <MotionDrawer
    :open="props.open"
    side="right"
    width-class="w-[26rem] max-w-full"
    :aria-label="t('tasks.claimDrawer.ariaLabel')"
    initial-focus="[data-test='claim-drawer-close']"
    :backdrop-attrs="{ 'data-test': 'claim-drawer' }"
    :panel-attrs="{ class: 'bg-card overflow-y-auto' }"
    @close="emit('close')"
  >
    <header class="flex items-start justify-between gap-3 border-b border-border px-4 py-3">
      <div class="min-w-0">
        <p class="text-[9px] font-semibold tracking-[0.16em] text-primary">
          {{ t("tasks.claimDrawer.eyebrow") }}
        </p>
        <h2 class="mt-1 truncate text-sm font-semibold">
          {{ title || t("tasks.claimDrawer.defaultTitle", { index: index ?? "?" }) }}
        </h2>
      </div>
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        data-test="claim-drawer-close"
        :aria-label="t('tasks.claimDrawer.closeAria')"
        @click="emit('close')"
      >
        <X class="size-4" />
      </Button>
    </header>

    <div
      v-if="canSwitchCitations || effectiveLocateIndex !== null"
      class="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-muted/30 px-4 py-2"
    >
      <div v-if="canSwitchCitations" class="flex items-center gap-1">
        <Button
          type="button"
          variant="outline"
          size="sm"
          class="h-7 px-2 text-xs"
          data-test="claim-prev-citation"
          :disabled="!hasPrevCitation"
          @click="goPrevCitation"
        >
          <ChevronLeft class="size-3.5" aria-hidden="true" />
          <span>{{ t("tasks.claimDrawer.prev") }}</span>
        </Button>
        <span class="px-1.5 text-[11px] text-muted-foreground tabular-nums">
          {{ currentPos + 1 }} / {{ orderedIndices.length }}
        </span>
        <Button
          type="button"
          variant="outline"
          size="sm"
          class="h-7 px-2 text-xs"
          data-test="claim-next-citation"
          :disabled="!hasNextCitation"
          @click="goNextCitation"
        >
          <span>{{ t("tasks.claimDrawer.next") }}</span>
          <ChevronRight class="size-3.5" aria-hidden="true" />
        </Button>
      </div>
      <Button
        v-if="effectiveLocateIndex !== null"
        type="button"
        variant="ghost"
        size="sm"
        class="ml-auto h-7 px-2 text-xs text-primary hover:bg-primary/10"
        data-test="claim-locate-paper"
        @click="emit('locateInPaper', effectiveLocateIndex)"
      >
        <LocateFixed class="mr-1 size-3.5" aria-hidden="true" />
        <span>{{ t("tasks.claimDrawer.locateInPaper") }}</span>
      </Button>
    </div>

        <div class="flex flex-col gap-4 px-4 py-4">
          <!-- 文献信息 + 来源质量 -->
          <section class="flex flex-col gap-2">
            <p class="text-sm font-medium leading-snug" data-test="claim-source-title">
              {{
                subtitle ||
                entry?.title ||
                t("tasks.claimDrawer.missingRefEntry")
              }}
            </p>
            <a
              v-if="safeUrl"
              :href="safeUrl"
              target="_blank"
              rel="noopener noreferrer"
              class="truncate text-xs text-primary underline-offset-2 hover:underline"
            >
              {{ safeUrl }}
            </a>
            <div v-if="qualityFlags.length" class="flex flex-wrap gap-1.5">
              <span
                v-for="flag in qualityFlags"
                :key="flag"
                class="rounded-full border px-2 py-0.5 text-[10px]"
                :class="
                  flag === 'retracted'
                    ? 'border-destructive/30 bg-destructive/10 text-destructive'
                    : flag === 'preprint'
                      ? 'border-warning/30 bg-warning/10 text-warning'
                      : 'border-border bg-muted text-muted-foreground'
                "
              >
                {{ QUALITY_FLAG_LABELS[flag] }}
              </span>
            </div>
            <p
              v-if="entry?.retraction_reason"
              class="rounded border border-destructive/30 bg-destructive/5 px-2 py-1 text-[11px] leading-relaxed text-destructive"
            >
              {{ t("tasks.claimDrawer.retractionReason", { reason: entry.retraction_reason }) }}
            </p>
          </section>

          <!-- 论断核验 -->
          <section class="flex flex-col gap-3">
            <h3 class="text-xs font-semibold tracking-wide text-muted-foreground">
              {{ t("tasks.claimDrawer.claimsHeading", { count: renderedClaims.length }) }}
            </h3>

            <p
              v-if="!renderedClaims.length"
              class="rounded border border-dashed border-border px-3 py-4 text-xs leading-relaxed text-muted-foreground"
              data-test="claim-empty"
            >
              {{ t("tasks.claimDrawer.empty") }}
            </p>

            <article
              v-for="item in renderedClaims"
              :key="item.claim.claim_id"
              class="flex flex-col gap-2 rounded-lg border border-border p-3"
              data-test="claim-card"
            >
              <div class="flex items-center justify-between gap-2">
                <span
                  class="rounded-full border px-2 py-0.5 text-[10px] font-medium"
                  :class="item.tone"
                  data-test="claim-verdict"
                >
                  {{ item.label }}
                </span>
                <span class="text-[10px] text-muted-foreground">{{
                  t("tasks.claimDrawer.confidence", { percent: item.confidence })
                }}</span>
              </div>

              <p class="text-xs leading-relaxed text-foreground" data-test="claim-sentence">
                {{ item.claim.sentence_text }}
              </p>

              <p
                v-if="item.claim.evidence_scope === 'abstract_only'"
                class="text-[10px] text-warning"
              >
                {{ t("tasks.claimDrawer.abstractOnlyHint") }}
              </p>

              <p class="text-[11px] leading-relaxed text-muted-foreground" data-test="claim-rationale">
                {{ item.claim.rationale || t("tasks.claimDrawer.noRationale") }}
              </p>

              <p
                v-if="item.claim.suggested_fix"
                class="rounded bg-muted px-2 py-1.5 text-[11px] leading-relaxed text-foreground"
                data-test="claim-fix"
              >
                {{ t("tasks.claimDrawer.suggestedFix", { fix: item.claim.suggested_fix }) }}
              </p>

              <p
                v-if="item.locatorLabel"
                class="inline-flex w-fit items-center rounded border border-border bg-muted/60 px-2 py-0.5 text-[10px] font-medium text-muted-foreground"
                data-test="claim-locator"
              >
                {{ t("tasks.claimDrawer.locator", { locator: item.locatorLabel }) }}
              </p>

              <div v-if="item.passageHtml" class="flex flex-col gap-1">
                <p class="text-[10px] font-medium tracking-wide text-muted-foreground">
                  {{ t("tasks.claimDrawer.passageTitle") }}
                </p>
                <!-- highlightQuote 内部转义全部文本，只插入固定 class 的 <mark> -->
                <p
                  class="rounded bg-muted/60 px-2 py-1.5 text-[11px] leading-relaxed"
                  data-test="claim-passage"
                  v-html="item.passageHtml"
                />
                <p v-if="item.quoteMissing" class="text-[10px] text-muted-foreground">
                  {{ t("tasks.claimDrawer.quoteMissing") }}
                </p>
              </div>
            </article>
          </section>
    </div>
  </MotionDrawer>
</template>
