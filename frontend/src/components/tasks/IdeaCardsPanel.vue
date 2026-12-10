<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { Lightbulb, Loader2, Sparkles } from "lucide-vue-next";

import { taskApi, type IdeaCard } from "@/api/tasks";
import { Button } from "@/components/ui/button";
import { toastError, toastSuccess } from "@/lib/toast";

/**
 * 选题构思卡片（Issue #85）。
 *
 * 综述的终点不是报告，而是「下一步能做什么」：这里把研究空白矩阵里的
 * gap/弱证据区、抽取阶段的机制三元组、参考文献表聚合成 3–5 张可追溯卡片，
 * 每张卡片都能一键带入「开题报告」任务（痛点/机制/验证思路作为初始上下文）。
 *
 * 组件只负责「读缓存 / 触发生成 / 展示」三件事：生成动作本身是幂等的，
 * 结果由后端缓存到任务报告里，刷新页面不会重复消耗模型调用。
 */
const props = defineProps<{
  taskId: string;
}>();

const emit = defineEmits<{
  useCard: [card: IdeaCard];
  openCitation: [refId: string];
}>();

const cards = ref<IdeaCard[]>([]);
const loading = ref(true);
const generating = ref(false);
const errorMessage = ref<string | null>(null);
const generatedAt = ref<string | null>(null);

let loadSeq = 0;

const hasCards = computed(() => cards.value.length > 0);
const buttonLabel = computed(() => {
  if (generating.value) return "生成中…";
  return hasCards.value ? "重新生成" : "生成选题构思";
});

async function loadCards(): Promise<void> {
  const seq = ++loadSeq;
  const targetTaskId = props.taskId;
  loading.value = true;
  cards.value = [];
  generatedAt.value = null;
  errorMessage.value = null;
  generating.value = false;
  try {
    const response = await taskApi.getIdeaCards(targetTaskId);
    if (seq !== loadSeq || targetTaskId !== props.taskId) return;
    cards.value = response.cards;
    generatedAt.value = response.generated_at ?? null;
  } catch {
    if (seq !== loadSeq || targetTaskId !== props.taskId) return;
    // 旧任务/无权限等情况静默降级为「未生成」，不打断结果页主内容。
    cards.value = [];
  } finally {
    if (seq === loadSeq) {
      loading.value = false;
    }
  }
}

watch(
  () => props.taskId,
  () => {
    void loadCards();
  },
  { immediate: true },
);

async function generate(): Promise<void> {
  if (generating.value) return;
  const targetTaskId = props.taskId;
  generating.value = true;
  errorMessage.value = null;
  try {
    const response = await taskApi.generateIdeaCards(targetTaskId, hasCards.value);
    if (targetTaskId !== props.taskId) return;
    cards.value = response.cards;
    generatedAt.value = response.generated_at ?? null;
    toastSuccess(response.cards.length ? "已生成选题构思卡片" : "暂未生成有效卡片");
  } catch (error) {
    if (targetTaskId !== props.taskId) return;
    // 思考型模型单次生成可达 60–90s，可能被网关（如 Cloudflare 100s 上限）
    // 提前断开连接，而此时后端往往已经生成成功并落库。这里先回读缓存：
    // 有卡片就当作成功展示，避免「服务端成功、用户却看到报错」的假失败。
    try {
      const cached = await taskApi.getIdeaCards(targetTaskId);
      if (targetTaskId !== props.taskId) return;
      if (cached.cards.length > 0) {
        cards.value = cached.cards;
        generatedAt.value = cached.generated_at ?? null;
        toastSuccess("生成完成，已加载最新选题构思卡片");
        return;
      }
    } catch {
      // 缓存回读也失败时，退回展示原始错误。
    }
    if (targetTaskId !== props.taskId) return;
    errorMessage.value =
      error instanceof Error && error.message ? error.message : "选题构思卡片生成失败，请稍后重试";
    toastError(errorMessage.value);
  } finally {
    if (targetTaskId === props.taskId) {
      generating.value = false;
    }
  }
}

function locatorText(card: IdeaCard): string {
  const parts: string[] = [];
  for (const locator of card.locators ?? []) {
    if (locator.page_start) {
      parts.push(
        locator.page_end && locator.page_end !== locator.page_start
          ? `第 ${locator.page_start}–${locator.page_end} 页`
          : `第 ${locator.page_start} 页`,
      );
    }
    if (locator.section_title) parts.push(locator.section_title);
    if (locator.table_ref) parts.push(`表 ${locator.table_ref}`);
  }
  return parts.join(" · ");
}
</script>

<template>
  <section class="@container rounded-xl border border-border bg-card p-4" data-test="idea-cards-panel">
    <header class="mb-3 flex flex-wrap items-center justify-between gap-2">
      <div class="flex items-center gap-2">
        <Lightbulb class="h-4 w-4 text-warning" aria-hidden="true" />
        <h3 class="text-sm font-medium">选题构思卡片</h3>
        <span class="text-[9px] tracking-wider text-muted-foreground">空白矩阵 → 创新点</span>
      </div>
      <Button
        size="sm"
        variant="outline"
        type="button"
        data-test="generate-idea-cards-btn"
        :disabled="generating"
        @click="generate"
      >
        <Loader2 v-if="generating" class="mr-1 h-3.5 w-3.5 animate-spin motion-reduce:animate-none" aria-hidden="true" />
        <Sparkles v-else class="mr-1 h-3.5 w-3.5" aria-hidden="true" />
        {{ buttonLabel }}
      </Button>
    </header>

    <div
      v-if="loading"
      role="status"
      aria-busy="true"
      aria-label="正在读取选题构思"
      class="grid gap-3 @2xl:grid-cols-2"
      data-test="idea-cards-loading"
    >
      <span class="sr-only">正在读取选题构思…</span>
      <div
        v-for="idx in 2"
        :key="`idea-skeleton-${idx}`"
        class="space-y-3 rounded-lg border border-border bg-background p-3.5"
      >
        <div class="flex items-center justify-between gap-2">
          <div class="h-4 w-3/5 animate-pulse rounded bg-muted/50 motion-reduce:animate-none" />
          <div class="h-4 w-12 animate-pulse rounded bg-muted/40 motion-reduce:animate-none" />
        </div>
        <div class="space-y-2">
          <div class="h-3 w-full animate-pulse rounded bg-muted/40 motion-reduce:animate-none" />
          <div class="h-3 w-5/6 animate-pulse rounded bg-muted/40 motion-reduce:animate-none" />
          <div class="h-3 w-4/5 animate-pulse rounded bg-muted/40 motion-reduce:animate-none" />
        </div>
        <div class="h-8 w-32 animate-pulse rounded bg-muted/40 motion-reduce:animate-none" />
      </div>
    </div>

    <p
      v-else-if="errorMessage"
      class="rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-xs text-destructive"
      data-test="idea-cards-error"
    >
      {{ errorMessage }}
    </p>

    <p
      v-else-if="!hasCards"
      class="text-xs leading-5 text-muted-foreground"
      data-test="idea-cards-empty"
    >
      还没有选题构思。点击「生成选题构思」，将从研究空白矩阵、抽取阶段的机制/边界/共识与参考文献中，
      提炼 3–5 个可落地、可追溯的研究选题。
    </p>

    <template v-else>
      <p v-if="generatedAt" class="mb-3 text-[11px] text-muted-foreground tabular-nums">
        生成于 {{ new Date(generatedAt).toLocaleString() }}
      </p>
      <ul class="grid gap-3 @2xl:grid-cols-2" data-test="idea-cards-list">
        <li
          v-for="card in cards"
          :key="card.card_id"
          class="flex min-w-0 flex-col justify-between rounded-lg border border-border bg-background p-3.5"
          data-test="idea-card"
        >
          <div class="min-w-0">
            <div class="mb-2 flex flex-wrap items-start justify-between gap-2">
              <h4 class="min-w-0 flex-1 text-sm font-medium leading-snug" data-test="idea-card-title">
                {{ card.title }}
              </h4>
              <div class="flex shrink-0 flex-wrap items-center gap-1">
                <button
                  v-for="refId in card.cited_ref_ids"
                  :key="refId"
                  type="button"
                  :title="`核验来源 [${refId}]`"
                  class="cursor-pointer rounded bg-muted px-1.5 py-0.5 font-mono text-[10px] text-primary transition-colors hover:bg-primary/15 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  data-test="idea-card-ref"
                  @click="emit('openCitation', refId)"
                >
                  [{{ refId }}]
                </button>
              </div>
            </div>
            <dl class="flex flex-col gap-1.5 text-xs leading-5">
              <div>
                <dt class="inline font-medium text-muted-foreground">痛点：</dt>
                <dd class="inline" data-test="idea-card-problem">{{ card.problem }}</dd>
              </div>
              <div>
                <dt class="inline font-medium text-muted-foreground">洞见：</dt>
                <dd class="inline" data-test="idea-card-insight">{{ card.insight }}</dd>
              </div>
              <div>
                <dt class="inline font-medium text-muted-foreground">拟方案：</dt>
                <dd class="inline" data-test="idea-card-mechanism">{{ card.proposed_mechanism }}</dd>
              </div>
              <div>
                <dt class="inline font-medium text-muted-foreground">验证思路：</dt>
                <dd class="inline" data-test="idea-card-validation">{{ card.validation_plan }}</dd>
              </div>
            </dl>
            <p v-if="locatorText(card)" class="mt-2 text-[11px] text-muted-foreground tabular-nums">
              出处定位：{{ locatorText(card) }}
            </p>
          </div>
          <div class="mt-3 flex flex-wrap items-end justify-between gap-2 border-t border-border/60 pt-2.5">
            <p v-if="card.novelty_rationale" class="min-w-0 flex-1 text-[11px] leading-relaxed text-muted-foreground">
              新颖性：{{ card.novelty_rationale }}
            </p>
            <Button
              size="sm"
              type="button"
              class="ml-auto shrink-0"
              data-test="use-idea-card-proposal-btn"
              @click="emit('useCard', card)"
            >
              以此选题生成开题报告
            </Button>
          </div>
        </li>
      </ul>
    </template>
  </section>
</template>
