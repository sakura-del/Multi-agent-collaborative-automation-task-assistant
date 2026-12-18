<script setup lang="ts">
/**
 * 单条会话消息（Issue #8 P0）：Markdown + KaTeX + Mermaid + 分支切换 + 编辑重发。
 *
 * 渲染走 `chat-markdown.ts` 的两段式安全链（marked → DOMPurify），
 * 样式统一挂载在 `main.css` `.chat-markdown`（零 scoped CSS）。
 */
import { computed, inject, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { routerKey } from "vue-router";
import { AnimatePresence, Motion, useReducedMotion } from "motion-v";
import {
  ArrowUpRight,
  Check,
  ChevronLeft,
  ChevronRight,
  CircleAlert,
  Copy,
  FileText,
  Loader2,
  Pencil,
  RotateCcw,
  ShieldCheck,
  Sparkles,
  Wrench,
} from "lucide-vue-next";

import type { ChatMessage, ChatToolCall } from "@/api/conversations";
import { DURATION, EASE_OUT } from "@/lib/ease";
import { toastSuccess } from "@/lib/toast";
import { renderChatMarkdown, renderMermaidBlocks } from "@/utils/chat-markdown";

const props = defineProps<{
  message: ChatMessage;
  /** 分支信息：同一父节点下第几条 / 共几条 */
  branch?: { index: number; total: number; siblings: string[] };
  /** 是否为当前分支正在查看的消息 */
  active?: boolean;
  /** 流式中的实时文本（仅 assistant 且正在生成时传入） */
  streamingText?: string | null;
  /** 流式中的工具轨迹（与 streamingText 同生命周期） */
  streamingTools?: ChatToolCall[] | null;
  /** 是否可以编辑重发（user 消息且非流式中） */
  editable?: boolean;
  /** 是否正在服务端执行写工具确认（由 store 真实请求生命周期控制） */
  confirmingTool?: boolean;
}>();

const emit = defineEmits<{
  switchBranch: [messageId: string];
  editResend: [messageId: string, content: string];
  retry: [messageId: string];
  confirmTool: [messageId: string, approve: boolean];
}>();

const { t } = useI18n();
const reduced = useReducedMotion();

const KNOWN_TOOLS = new Set([
  "get_quota",
  "search_web",
  "search_knowledge",
  "list_knowledge_documents",
  "search_references",
  "import_references",
  "list_tasks",
  "get_task",
  "create_task",
  "approve_task_plan",
  "cancel_task",
  "retry_task_node",
]);

function toolLabel(name: string): string {
  return KNOWN_TOOLS.has(name) ? t(`common.chat.message.tools.${name}`) : name;
}

const KNOWN_CONSEQUENCES = new Set([
  "create_task",
  "approve_task_plan",
  "cancel_task",
  "retry_task_node",
  "import_references",
]);

const KNOWN_ARG_KEYS = new Set([
  "topic",
  "task_id",
  "workflow_preset",
  "max_documents",
  "node_id",
  "query",
  "format",
]);

const pendingToolArgsPreview = computed<Array<{ label: string; value: string }>>(() => {
  const args = props.message.pending_tool?.arguments;
  if (!args || typeof args !== "object") return [];
  return Object.entries(args)
    .filter(([, val]) => val !== null && val !== undefined && val !== "")
    .slice(0, 5)
    .map(([key, val]) => ({
      label: KNOWN_ARG_KEYS.has(key) ? t(`common.chat.message.toolArgs.${key}`) : key,
      value:
        typeof val === "string"
          ? val.length > 80
            ? `${val.slice(0, 77)}…`
            : val
          : JSON.stringify(val),
    }));
});

const pendingToolConsequence = computed(() => {
  const name = props.message.pending_tool?.name ?? "";
  return KNOWN_CONSEQUENCES.has(name)
    ? t(`common.chat.message.toolConsequences.${name}`)
    : t("common.chat.message.defaultConsequence");
});

const pendingToolRawJson = computed(() => {
  const args = props.message.pending_tool?.arguments;
  if (!args || Object.keys(args).length === 0) return "";
  try {
    return JSON.stringify(args, null, 2);
  } catch {
    return "";
  }
});

const toolRecords = computed<ChatToolCall[]>(
  () => props.streamingTools ?? props.message.tool_calls ?? [],
);
const router = inject(routerKey, null);
const editTextareaRef = ref<HTMLTextAreaElement | null>(null);
let copyTimer: number | null = null;
let isUnmounted = false;

onBeforeUnmount(() => {
  isUnmounted = true;
  if (copyTimer !== null) {
    window.clearTimeout(copyTimer);
    copyTimer = null;
  }
});

function decideTool(approve: boolean): void {
  if (props.confirmingTool) return;
  emit("confirmTool", props.message.id, approve);
}

const root = ref<HTMLElement | null>(null);
const copied = ref(false);
const editing = ref(false);
const draft = ref("");

const isUser = computed(() => props.message.role === "user");
const isStreaming = computed(() => props.streamingText !== null && props.streamingText !== undefined);
const displayContent = computed(() =>
  isStreaming.value ? (props.streamingText ?? "") : props.message.content,
);
const html = computed(() => renderChatMarkdown(displayContent.value));

const MERMAID_FENCE_RE = /```[^\S\r\n]*mermaid\b/i;
let mermaidGeneration = 0;

async function hydrateMermaid() {
  if (isStreaming.value || !MERMAID_FENCE_RE.test(displayContent.value)) {
    return;
  }
  const gen = ++mermaidGeneration;
  await nextTick();
  if (isUnmounted || !root.value || gen !== mermaidGeneration || isStreaming.value) {
    return;
  }
  await renderMermaidBlocks(root.value);
}

onMounted(() => {
  void hydrateMermaid();
});

watch([displayContent, isStreaming], () => {
  void hydrateMermaid();
});

async function copyContent() {
  try {
    await navigator.clipboard.writeText(displayContent.value);
    if (isUnmounted) return;
    copied.value = true;
    toastSuccess(t("common.actions.copied"));
    if (copyTimer !== null) window.clearTimeout(copyTimer);
    copyTimer = window.setTimeout(() => {
      copied.value = false;
      copyTimer = null;
    }, 1500);
  } catch {
    // 剪贴板不可用（非 https / 无权限）：静默，不做假成功提示
  }
}

async function startEdit() {
  draft.value = props.message.content;
  editing.value = true;
  await nextTick();
  editTextareaRef.value?.focus();
}

function submitEdit() {
  const text = draft.value.trim();
  if (!text) return;
  editing.value = false;
  emit("editResend", props.message.id, text);
}

function onEditKeydown(event: KeyboardEvent) {
  if (event.isComposing || event.keyCode === 229) return;
  if ((event.ctrlKey || event.metaKey) && event.key === "Enter") {
    event.preventDefault();
    submitEdit();
    return;
  }
  if (event.key === "Escape") {
    event.preventDefault();
    event.stopPropagation();
    editing.value = false;
  }
}

interface ToolActionCard {
  id: string;
  label: string;
  to: string;
}

const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
const TASK_ID_JSON_RE = /"task_id"\s*:\s*"([0-9a-f-]{8,36})"/i;

function extractTaskId(record: ChatToolCall): string | null {
  const fromArg = record.arguments?.task_id;
  if (typeof fromArg === "string" && fromArg.trim()) return fromArg.trim();
  const preview = record.result_preview ?? "";
  const match = TASK_ID_JSON_RE.exec(preview) ?? UUID_RE.exec(preview);
  return match ? (match[1] ?? match[0]) : null;
}

const toolActions = computed<ToolActionCard[]>(() => {
  const list: ToolActionCard[] = [];
  const seenTargets = new Set<string>();
  for (const record of toolRecords.value) {
    if (record.status !== "ok") continue;
    if (
      record.name === "create_task" ||
      record.name === "get_task" ||
      record.name === "approve_task_plan" ||
      record.name === "retry_task_node"
    ) {
      const taskId = extractTaskId(record);
      if (taskId) {
        const to = `/tasks/${taskId}`;
        if (!seenTargets.has(to)) {
          seenTargets.add(to);
          list.push({
            id: `task-${record.id}`,
            label:
              record.name === "create_task"
                ? t("common.chat.message.actionViewTaskPlan")
                : t("common.chat.message.actionOpenTask"),
            to,
          });
        }
      }
    } else if (record.name === "import_references") {
      const to = "/references/library";
      if (!seenTargets.has(to)) {
        seenTargets.add(to);
        list.push({
          id: `lib-${record.id}`,
          label: t("common.chat.message.actionOpenLibrary"),
          to,
        });
      }
    }
  }
  return list;
});

function navigateAction(to: string) {
  if (router && typeof router.push === "function") {
    void router.push(to);
  }
}
</script>

<template>
  <article
    ref="root"
    :data-test="`chat-message-${message.role}`"
    class="group flex flex-col gap-1.5"
    :class="isUser ? 'items-end' : 'items-start'"
  >
    <!-- 元信息行 -->
    <div class="flex items-center gap-1.5 px-1 text-[11px] text-muted-foreground">
      <span
        v-if="!isUser"
        class="inline-flex size-4 items-center justify-center rounded-md bg-primary/12 text-primary"
        aria-hidden="true"
      >
        <Sparkles class="size-2.5" />
      </span>
      <span class="font-medium" :class="!isUser ? 'text-foreground/85' : ''">
        {{
          isUser
            ? t("common.chat.message.userLabel")
            : (message.model ?? t("common.chat.message.assistantLabel"))
        }}
      </span>
      <span
        v-if="message.status === 'interrupted'"
        class="rounded bg-warning/10 px-1 text-[10px] text-warning"
        >{{ t("common.chat.message.interrupted") }}</span
      >
      <span
        v-else-if="message.status === 'failed'"
        class="rounded bg-destructive/10 px-1 text-[10px] text-destructive"
        >{{ t("common.chat.message.failed") }}</span
      >
    </div>

    <!-- 消息主体：用户用克制圆角轻气泡，助手采用大厂级去框化全文排版流 -->
    <div
      :class="
        isUser
          ? 'max-w-[86%] rounded-2xl rounded-br-md bg-secondary px-3.5 py-2.5 text-sm leading-6 text-secondary-foreground dark:bg-muted dark:text-foreground'
          : 'w-full max-w-full px-1 py-0.5 text-sm leading-[1.68] text-foreground'
      "
    >
      <!-- 编辑态（user 消息） -->
      <template v-if="editing">
        <textarea
          ref="editTextareaRef"
          v-model="draft"
          data-test="chat-edit-input"
          class="w-full resize-y rounded-lg border border-border bg-background p-2 font-mono text-xs text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          rows="4"
          @keydown="onEditKeydown"
        />
        <div class="mt-1.5 flex items-center gap-2">
          <button
            type="button"
            data-test="chat-edit-submit"
            class="rounded-md bg-primary px-2.5 py-1 text-xs text-primary-foreground"
            @click="submitEdit"
          >
            {{ t("common.chat.message.resend") }}
          </button>
          <button
            type="button"
            class="text-xs text-muted-foreground"
            @click="editing = false"
          >
            {{ t("common.actions.cancel") }}
          </button>
        </div>
      </template>

      <!-- 渲染态 -->
      <template v-else>
        <!-- 工具执行过程（P3）：可折叠，让用户看到「查了什么」 -->
        <details
          v-if="toolRecords.length"
          data-test="chat-tool-timeline"
          class="mb-2.5 rounded-xl border border-border/80 bg-muted/35 px-3 py-2"
          :open="Boolean(message.pending_tool)"
        >
          <summary class="cursor-pointer select-none text-[11.5px] font-medium text-muted-foreground transition-colors hover:text-foreground">
            {{ t("common.chat.message.executionSteps", { count: toolRecords.length }) }}
          </summary>
          <ul class="mt-1 space-y-1">
            <li
              v-for="record in toolRecords"
              :key="record.id"
              data-test="chat-tool-step"
              class="flex items-start gap-1.5 text-[11px] leading-4"
            >
              <Loader2
                v-if="record.status === 'pending_approval' && message.status === 'waiting_approval'"
                class="mt-0.5 size-3 shrink-0 animate-spin text-warning motion-reduce:animate-none"
              />
              <CircleAlert
                v-else-if="record.status === 'error'"
                class="mt-0.5 size-3 shrink-0 text-destructive"
              />
              <Check
                v-else
                class="mt-0.5 size-3 shrink-0 text-success"
              />
              <span class="min-w-0">
                <span class="font-medium text-foreground">{{ toolLabel(record.name) }}</span>
                <span class="ml-1 text-muted-foreground">{{ record.summary }}</span>
                <span
                  v-if="record.result_preview"
                  class="mt-0.5 block truncate font-mono text-[10px] text-muted-foreground"
                  :title="record.result_preview"
                >
                  {{ record.result_preview }}
                </span>
              </span>
            </li>
          </ul>
        </details>

        <!-- 写操作确认卡（P3）：模型只能提议，用户点确认才执行 -->
        <div
          v-if="message.pending_tool && message.status === 'waiting_approval'"
          data-test="chat-tool-approval"
          class="mb-2 rounded-lg border border-warning/40 bg-warning/8 px-2.5 py-2"
        >
          <p class="flex items-center gap-1 text-[11px] font-medium text-warning">
            <ShieldCheck class="size-3.5" /> {{ t("common.chat.message.approvalRequired") }}
          </p>
          <p class="mt-0.5 text-[11px] leading-4 text-muted-foreground">
            {{ message.pending_tool.summary }}
          </p>
          <dl
            v-if="pendingToolArgsPreview.length"
            data-test="chat-tool-args"
            class="mt-1.5 grid gap-1 rounded border border-border/60 bg-background/70 px-2 py-1.5 text-[11px]"
          >
            <div v-for="arg in pendingToolArgsPreview" :key="arg.label" class="flex gap-1.5 min-w-0">
              <dt class="shrink-0 font-medium text-muted-foreground">{{ arg.label }}：</dt>
              <dd class="min-w-0 truncate text-foreground" :title="arg.value">{{ arg.value }}</dd>
            </div>
          </dl>
          <p data-test="chat-tool-consequence" class="mt-1 text-[10px] leading-4 text-warning">
            {{ t("common.chat.message.impactLabel", { text: pendingToolConsequence }) }}
          </p>
          <details v-if="pendingToolRawJson" class="mt-1 text-[10px] text-muted-foreground">
            <summary class="cursor-pointer select-none hover:text-foreground">
              {{ t("common.chat.message.rawArgsJson") }}
            </summary>
            <pre class="mt-1 max-h-28 overflow-auto rounded bg-muted p-1.5 font-mono text-[10px]">{{ pendingToolRawJson }}</pre>
          </details>
          <div class="mt-1.5 flex items-center gap-1.5">
            <button
              type="button"
              data-test="chat-tool-approve"
              class="inline-flex h-7 items-center gap-1 rounded-md bg-primary px-2 text-[11px] font-medium text-primary-foreground disabled:opacity-50"
              :disabled="confirmingTool"
              @click="decideTool(true)"
            >
              <Loader2
                v-if="confirmingTool"
                class="size-3 animate-spin motion-reduce:animate-none"
              />
              <Wrench v-else class="size-3" />
              {{
                confirmingTool
                  ? t("common.chat.message.executingTool", {
                      tool: toolLabel(message.pending_tool.name),
                    })
                  : t("common.chat.toolApprove")
              }}
            </button>
            <button
              type="button"
              data-test="chat-tool-reject"
              class="inline-flex h-7 items-center rounded-md border border-border px-2 text-[11px] text-muted-foreground transition-colors hover:text-foreground disabled:opacity-50"
              :disabled="confirmingTool"
              @click="decideTool(false)"
            >
              {{ t("common.actions.cancel") }}
            </button>
          </div>
        </div>

        <!-- 附件（P2）：用户消息携带的知识库文档；只展示标题快照 -->
        <div
          v-if="message.attachments?.length"
          data-test="chat-attachments"
          class="mb-1.5 flex flex-wrap gap-1"
        >
          <span
            v-for="attachment in message.attachments"
            :key="attachment.document_id"
            data-test="chat-attachment"
            class="inline-flex max-w-full items-center gap-1 rounded-md bg-background/60 px-2 py-0.5 text-[11px] text-foreground/85 ring-1 ring-border/60"
            :title="attachment.title"
          >
            <FileText class="size-3 shrink-0 text-muted-foreground" />
            <span class="truncate">{{ attachment.title }}</span>
          </span>
        </div>
        <div
          v-if="displayContent"
          :data-test="`chat-body-${message.role}`"
          class="chat-markdown"
          :class="isUser ? 'chat-markdown--user' : ''"
          v-html="html"
        />
        <span
          v-if="isStreaming"
          data-test="chat-streaming-cursor"
          class="ml-1 inline-block h-4 w-0.5 animate-pulse rounded-full bg-primary align-middle motion-reduce:animate-none"
        />
        <p
          v-else-if="!displayContent && !isUser && message.status === 'pending'"
          data-test="chat-thinking-placeholder"
          class="inline-flex items-center gap-1.5 text-xs text-muted-foreground"
        >
          <Loader2 class="size-3 animate-spin motion-reduce:animate-none" />
          {{ t("common.chat.message.thinkingPlaceholder") }}
        </p>
        <div
          v-else-if="
            !displayContent &&
            !isUser &&
            (message.status === 'failed' || message.status === 'interrupted')
          "
          data-test="chat-empty-failed"
          class="flex flex-wrap items-center gap-2 text-xs text-muted-foreground"
        >
          <span>{{ t("common.chat.message.emptyFailed") }}</span>
          <button
            type="button"
            data-test="chat-empty-retry"
            class="inline-flex items-center gap-1 rounded border border-border px-2 py-0.5 text-[11px] font-medium text-foreground transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            @click="emit('retry', message.id)"
          >
            <RotateCcw class="size-3" /> {{ t("common.chat.message.retryGenerate") }}
          </button>
        </div>
        <p v-else-if="!displayContent" class="text-xs text-muted-foreground">
          {{ t("common.chat.message.emptyContent") }}
        </p>

        <!-- 工具执行成功后的快捷跳转 Action Cards（#148 #6） -->
        <div
          v-if="toolActions.length && !isStreaming"
          data-test="chat-tool-actions"
          class="mt-2 flex flex-wrap gap-1.5"
        >
          <button
            v-for="action in toolActions"
            :key="action.id"
            type="button"
            data-test="chat-tool-action"
            class="inline-flex items-center gap-1 rounded-md border border-primary/30 bg-primary/8 px-2.5 py-1 text-[11px] font-medium text-primary transition-colors hover:bg-primary/15 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            @click="navigateAction(action.to)"
          >
            <span>{{ action.label }}</span>
            <ArrowUpRight class="size-3 shrink-0" aria-hidden="true" />
          </button>
        </div>
      </template>

      <!-- 失败原因 -->
      <p
        v-if="message.error"
        data-test="chat-message-error"
        class="mt-1 text-[11px] leading-4 text-destructive"
      >
        {{ message.error }}
      </p>
    </div>

    <!-- 工具条（触屏常显柔和态，桌面悬停或聚焦强化） -->
    <div
      class="flex items-center gap-1.5 px-1 opacity-75 transition-opacity [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover:opacity-100 [@media(hover:hover)]:group-focus-within:opacity-100 motion-reduce:transition-none"
    >
      <!-- 分支切换 -->
      <template v-if="branch && branch.total > 1">
        <button
          type="button"
          data-test="chat-branch-prev"
          class="rounded p-1 text-muted-foreground hover:text-foreground disabled:opacity-30 sm:p-0.5"
          :disabled="branch.index <= 1"
          :aria-label="
            t('common.chat.message.prevBranch', { index: branch.index, total: branch.total })
          "
          @click="emit('switchBranch', branch.siblings[branch.index - 2] ?? message.id)"
        >
          <ChevronLeft class="size-3.5" />
        </button>
        <span data-test="chat-branch-count" class="font-mono text-[10px] tabular-nums"
          >{{ branch.index }}/{{ branch.total }}</span
        >
        <button
          type="button"
          data-test="chat-branch-next"
          class="rounded p-1 text-muted-foreground hover:text-foreground disabled:opacity-30 sm:p-0.5"
          :disabled="branch.index >= branch.total"
          :aria-label="
            t('common.chat.message.nextBranch', { index: branch.index, total: branch.total })
          "
          @click="emit('switchBranch', branch.siblings[branch.index] ?? message.id)"
        >
          <ChevronRight class="size-3.5" />
        </button>
      </template>

      <button
        type="button"
        data-test="chat-copy"
        class="rounded p-1 text-muted-foreground hover:text-foreground sm:p-0.5"
        :aria-label="t('common.actions.copy')"
        @click="copyContent"
      >
        <AnimatePresence mode="wait" :initial="false">
          <Motion
            v-if="copied"
            key="copied"
            as="span"
            class="inline-flex items-center justify-center text-success"
            :initial="{ opacity: 0, scale: reduced ? 1 : 0.85 }"
            :animate="{ opacity: 1, scale: 1 }"
            :exit="{ opacity: 0, scale: reduced ? 1 : 0.85 }"
            :transition="{ duration: DURATION.micro, ease: EASE_OUT }"
          >
            <Check class="size-3.5" />
          </Motion>
          <Motion
            v-else
            key="copy"
            as="span"
            class="inline-flex items-center justify-center"
            :initial="{ opacity: 0, scale: reduced ? 1 : 0.85 }"
            :animate="{ opacity: 1, scale: 1 }"
            :exit="{ opacity: 0, scale: reduced ? 1 : 0.85 }"
            :transition="{ duration: DURATION.micro, ease: EASE_OUT }"
          >
            <Copy class="size-3.5" />
          </Motion>
        </AnimatePresence>
      </button>

      <button
        v-if="isUser && editable"
        type="button"
        data-test="chat-edit"
        class="rounded p-1 text-muted-foreground hover:text-foreground sm:p-0.5"
        :aria-label="t('common.chat.message.editResend')"
        @click="startEdit"
      >
        <Pencil class="size-3.5" />
      </button>

      <button
        v-if="!isUser && message.status !== 'streaming'"
        type="button"
        data-test="chat-retry"
        class="rounded p-1 text-muted-foreground hover:text-foreground sm:p-0.5"
        :aria-label="t('common.chat.message.regenerate')"
        @click="emit('retry', message.id)"
      >
        <RotateCcw class="size-3.5" />
      </button>
    </div>
  </article>
</template>
