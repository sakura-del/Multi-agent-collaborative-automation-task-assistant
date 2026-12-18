<script setup lang="ts">
defineOptions({ inheritAttrs: false });
/**
 * 会话外壳（Issue #8 P0）：三形态统一入口 —— 小窗 / 侧边 dock / 全屏页。
 *
 * 三种形态共用同一个 Pinia store（`useChatStore`）与同一套子组件，
 * 形态/开关记忆在 localStorage（`vp:chat:*`）——切形态不丢会话与草稿。
 */
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { useRoute, useRouter } from "vue-router";
import { AnimatePresence, Motion, useReducedMotion } from "motion-v";
import {
  Archive,
  ArrowUp,
  ArrowUpRight,
  FileText,
  Loader2,
  Maximize2,
  Mic,
  MicOff,
  MessageSquare,
  Minimize2,
  PanelRight,
  Paperclip,
  Pencil,
  Plus,
  RotateCcw,
  Sparkles,
  Square,
  Wrench,
  X,
} from "lucide-vue-next";

import AnimatedCollapse from "@/components/common/AnimatedCollapse.vue";
import DeleteIconButton from "@/components/common/DeleteIconButton.vue";
import ChatMessageItem from "@/components/chat/ChatMessageItem.vue";
import { useDeferredUndo } from "@/composables/useDeferredUndo";
import { getDefaultChatSeedPrompts, usePageContext } from "@/composables/usePageContext";
import { getCurrentLocale } from "@/i18n";
import { DURATION, EASE_DRAWER, EASE_IN, EASE_OUT } from "@/lib/ease";
import { isTopOverlay, pushOverlay, removeOverlay } from "@/lib/overlay";
import { toastError, toastInfo, toastSuccess } from "@/lib/toast";
import { useChatStore } from "@/stores/chat";
import { knowledgeApi } from "@/api/knowledge";
import {
  conversationApi,
  type ChatAttachment,
  type ChatConversation,
  type ChatMessage,
  type ConversationCapabilities,
} from "@/api/conversations";

const props = withDefaults(
  defineProps<{
    /** 初始形态；`full` 用于 /chat 页 */
    variant?: "floating" | "dock" | "full";
  }>(),
  { variant: "floating" },
);

const { t } = useI18n();
const BIBTEX_TEMPLATE = computed(
  () => `@article{example2024,
  title = {${t("common.chat.bibtexPlaceholder")}},
  author = {Author, A.},
  journal = {Journal Name},
  year = {2024}
}`,
);

const router = useRouter();
const route = useRoute();
const store = useChatStore();
const reduced = useReducedMotion();
const pageContext = usePageContext();
const dismissedContextKey = ref<string | null>(null);
const activeContext = computed(() =>
  pageContext.value && pageContext.value.key !== dismissedContextKey.value
    ? pageContext.value
    : null,
);
const activeSeedPrompts = computed(
  () => pageContext.value?.seedPrompts ?? getDefaultChatSeedPrompts(),
);

const isFull = computed(() => props.variant === "full");
const open = computed({
  get: () => isFull.value || store.shellOpen,
  set: (value: boolean) => {
    if (value) store.openShell();
    else store.closeShell();
  },
});

const chatOverlayToken = Symbol("ChatShellOverlay");
let chatOverlayRegistered = false;

function syncChatOverlay(shouldRegister: boolean) {
  if (shouldRegister && !chatOverlayRegistered) {
    pushOverlay(chatOverlayToken);
    chatOverlayRegistered = true;
  } else if (!shouldRegister && chatOverlayRegistered) {
    removeOverlay(chatOverlayToken);
    chatOverlayRegistered = false;
  }
}

function onShellKeydown(event: KeyboardEvent) {
  if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
  if (event.key !== "Escape") return;
  if (isFull.value || !open.value || !isTopOverlay(chatOverlayToken)) return;
  event.preventDefault();
  event.stopPropagation();
  if (editingConvId.value !== null) {
    cancelRename();
    return;
  }
  if (showList.value) {
    showList.value = false;
    return;
  }
  store.closeShell();
}
const activeVariant = computed<"floating" | "dock" | "full">(() =>
  isFull.value ? "full" : store.shellVariant,
);
const showList = ref(false);
const draft = computed({
  get: () => store.draft,
  set: (value: string) => {
    store.draft = value;
  },
});
const composerFocused = ref(false);
const textareaEl = ref<HTMLTextAreaElement | null>(null);
let growRafId: number | null = null;

function applyComposerGrow() {
  const el = textareaEl.value;
  if (!el) return;
  const rawMin = typeof window !== "undefined" ? getComputedStyle(el).minHeight : "";
  const minPx = rawMin.endsWith("px") ? Number.parseFloat(rawMin) || 44 : 44;
  el.style.height = "auto";
  const nextHeight = Math.max(el.scrollHeight, minPx);
  el.style.height = `${nextHeight}px`;
}

function scheduleComposerGrow() {
  if (typeof window === "undefined" || typeof requestAnimationFrame !== "function") {
    applyComposerGrow();
    return;
  }
  if (growRafId !== null) cancelAnimationFrame(growRafId);
  growRafId = requestAnimationFrame(() => {
    growRafId = null;
    applyComposerGrow();
  });
}

watch(draft, () => {
  scheduleComposerGrow();
});

const hasDraft = computed(() => draft.value.trim().length > 0);
const deferredUndo = useDeferredUndo();
const editingConvId = ref<string | null>(null);
const editingTitle = ref("");
const renameInputRef = ref<HTMLInputElement | HTMLInputElement[] | null>(null);

// ===== 流式滚底与上滚打断 =====
const messagesEl = ref<HTMLElement | null>(null);
const autoFollow = ref(true);
const showScrollBottom = ref(false);
let scrollRafId: number | null = null;

function onMessagesScroll() {
  const el = messagesEl.value;
  if (!el) return;
  const distanceToBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
  if (distanceToBottom > 48) {
    autoFollow.value = false;
    showScrollBottom.value = true;
  } else if (distanceToBottom <= 16) {
    autoFollow.value = true;
    showScrollBottom.value = false;
  }
}

function scheduleScrollBottom() {
  if (!autoFollow.value) return;
  const apply = () => {
    const el = messagesEl.value;
    if (!el || !autoFollow.value) return;
    el.scrollTop = el.scrollHeight;
  };
  if (typeof window === "undefined" || typeof requestAnimationFrame !== "function") {
    apply();
    return;
  }
  if (scrollRafId !== null) cancelAnimationFrame(scrollRafId);
  scrollRafId = requestAnimationFrame(() => {
    scrollRafId = null;
    apply();
  });
}

function scrollToBottom() {
  autoFollow.value = true;
  showScrollBottom.value = false;
  const el = messagesEl.value;
  if (!el) return;
  const behavior: ScrollBehavior = reduced.value ? "auto" : "smooth";
  if (typeof el.scrollTo === "function") {
    el.scrollTo({ top: el.scrollHeight, behavior });
  } else {
    el.scrollTop = el.scrollHeight;
  }
}

watch(
  [() => store.streamingText, () => store.activePath.length, () => store.streamingTools.length],
  () => {
    if (!autoFollow.value) return;
    scheduleScrollBottom();
  },
  { flush: "post" },
);

watch(showList, (visible) => {
  if (!visible) {
    editingConvId.value = null;
  }
});

// 跨路由时按 pathname 收起浮窗与会话列表（忽略 ?tab= 等同页 query 切换）；
// dock / full 是用户显式选择的工作区形态，保持。
const currentPathname = computed(() => {
  const path = typeof route.path === "string" && route.path ? route.path : "";
  if (path) return path;
  const full = typeof route.fullPath === "string" ? route.fullPath : "";
  return full.split(/[?#]/)[0] ?? "";
});

watch(currentPathname, (next, prev) => {
  if (next === prev) return;
  showList.value = false;
  editingConvId.value = null;
  if (activeVariant.value === "floating") store.closeShell();
});

// 「基于当前需求发起任务」（issue #77）：把当前草稿（或最近一条用户消息）作为 topic
// 带到 /tasks，由任务页的 ?topic= 预填新建表单——补上会话→任务的显式衔接。
const lastUserMessage = computed(() =>
  [...store.activePath].reverse().find((message) => message.role === "user"),
);

const startTaskTopic = computed(() =>
  (draft.value.trim() || lastUserMessage.value?.content || store.detail?.title || "")
    .trim()
    .replace(/\s+/g, " "),
);

const lastAssistantModel = computed(() => {
  const messages = store.activePath.length
    ? store.activePath
    : (store.detail?.messages ?? []);
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const m = messages[i];
    if (m.role === "assistant" && m.model) {
      return m.model;
    }
  }
  return "";
});

function startTaskFromChat() {
  const topic = startTaskTopic.value;
  if (!topic) {
    toastError(t("common.chat.startTaskEmptyToast"));
    return;
  }
  const docIds = store.attachments.map((item) => item.document_id).filter(Boolean);
  void router.push({
    name: "tasks",
    query: {
      topic: topic.slice(0, 200),
      ...(docIds.length ? { docIds: docIds.join(",") } : {}),
    },
  });
}

// ===== 附件（P2）：文档上传走知识库管线，消息只带引用 =====
const DEFAULT_MAX_ATTACHMENTS = 5;
const DEFAULT_MAX_FILE_MB = 30;
const DOC_EXTENSIONS = [".pdf", ".docx", ".md", ".markdown", ".txt"];
const IMAGE_EXTENSIONS = [".png", ".jpg", ".jpeg", ".webp", ".gif"];
const capabilities = ref<ConversationCapabilities | null>(null);
const attachments = computed({
  get: () => store.attachments,
  set: (value: ChatAttachment[]) => {
    store.attachments = value;
  },
});
const uploadingCount = ref(0);
const attachmentError = ref<string | null>(null);
const fileInput = ref<HTMLInputElement | null>(null);
const dragActive = ref(false);

function isSupportedDocument(name: string): boolean {
  const lower = name.toLowerCase();
  return DOC_EXTENSIONS.some((extension) => lower.endsWith(extension));
}

async function addFiles(files: FileList | File[]): Promise<void> {
  attachmentError.value = null;
  for (const file of Array.from(files)) {
    const maxAttachments = capabilities.value?.max_attachments ?? DEFAULT_MAX_ATTACHMENTS;
    const maxFileMb = capabilities.value?.max_file_mb ?? DEFAULT_MAX_FILE_MB;
    if (attachments.value.length + uploadingCount.value >= maxAttachments) {
      attachmentError.value = t("common.chat.errors.maxAttachments", { max: maxAttachments });
      break;
    }
    const lowerName = file.name.toLowerCase();
    if (IMAGE_EXTENSIONS.some((extension) => lowerName.endsWith(extension))) {
      attachmentError.value =
        capabilities.value?.image_reason ?? t("common.chat.errors.imageUnsupported");
      continue;
    }
    if (!isSupportedDocument(file.name)) {
      attachmentError.value = t("common.chat.errors.unsupportedDoc", { name: file.name });
      continue;
    }
    if (file.size > maxFileMb * 1024 * 1024) {
      attachmentError.value = t("common.chat.errors.fileTooLarge", {
        max: maxFileMb,
        name: file.name,
      });
      continue;
    }
    uploadingCount.value += 1;
    try {
      const doc = await knowledgeApi.upload(
        file,
        file.name.replace(/\.[^.]+$/, "").slice(0, 200) || file.name,
      );
      attachments.value.push({
        kind: "document",
        document_id: doc.id,
        title: doc.title,
      });
    } catch (err) {
      attachmentError.value =
        (err as Error).message || t("common.chat.errors.uploadFailed", { name: file.name });
    } finally {
      uploadingCount.value -= 1;
    }
  }
  if (fileInput.value) fileInput.value.value = "";
}

function onFilePicked(event: Event): void {
  const input = event.target as HTMLInputElement;
  if (input.files?.length) void addFiles(input.files);
}

function onDrop(event: DragEvent): void {
  dragActive.value = false;
  if (event.dataTransfer?.files?.length) void addFiles(event.dataTransfer.files);
}

function removeAttachment(index: number): void {
  attachments.value.splice(index, 1);
}

// ===== 语音输入（P2）：浏览器 Web Speech API，不上传音频 =====
interface RecognitionResultLike {
  readonly isFinal: boolean;
  readonly 0: { transcript: string };
}
interface RecognitionEventLike {
  readonly resultIndex: number;
  readonly results: ArrayLike<RecognitionResultLike>;
}
interface RecognitionLike {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  start(): void;
  stop(): void;
  onresult: ((event: RecognitionEventLike) => void) | null;
  onerror: ((event: { error?: string }) => void) | null;
  onend: (() => void) | null;
}
type RecognitionCtor = new () => RecognitionLike;

const voiceSupported = ref(false);
const listening = ref(false);
let recognition: RecognitionLike | null = null;

function getRecognitionCtor(): RecognitionCtor | null {
  const scope = window as unknown as {
    SpeechRecognition?: RecognitionCtor;
    webkitSpeechRecognition?: RecognitionCtor;
  };
  return scope.SpeechRecognition ?? scope.webkitSpeechRecognition ?? null;
}

function toggleVoice(): void {
  if (listening.value) {
    recognition?.stop();
    return;
  }
  const Ctor = getRecognitionCtor();
  if (!Ctor) return;
  attachmentError.value = null;
  const instance = new Ctor();
  instance.lang = getCurrentLocale() === "en" ? "en-US" : "zh-CN";
  instance.interimResults = false;
  instance.continuous = false;
  instance.onresult = (event) => {
    let transcript = "";
    for (let index = event.resultIndex; index < event.results.length; index += 1) {
      const result = event.results[index];
      if (result?.isFinal) transcript += result[0]?.transcript ?? "";
    }
    if (transcript) draft.value = `${draft.value}${transcript}`.trim();
  };
  instance.onerror = (event) => {
    attachmentError.value =
      event.error === "not-allowed"
        ? t("common.chat.voicePermissionDenied")
        : t("common.chat.voiceFailed");
    listening.value = false;
  };
  instance.onend = () => {
    listening.value = false;
    recognition = null;
  };
  recognition = instance;
  listening.value = true;
  try {
    instance.start();
  } catch {
    listening.value = false;
    recognition = null;
    attachmentError.value = t("common.chat.voiceStartFailed");
  }
}

watch(
  [open, isFull],
  async ([isOpen, full]) => {
    syncChatOverlay(isOpen && !full);
    if (isOpen) {
      if (!store.detail && !store.loading) {
        const target = store.conversations[0]?.id;
        if (target) void store.open(target);
      }
      await nextTick();
      textareaEl.value?.focus();
    }
  },
  { immediate: true },
);

onMounted(async () => {
  if (typeof window !== "undefined") {
    window.addEventListener("keydown", onShellKeydown);
  }
  voiceSupported.value = getRecognitionCtor() !== null;
  void conversationApi
    .capabilities()
    .then((value) => (capabilities.value = value))
    .catch(() => undefined);
  await store.loadConversations();
  if (open.value) {
    const target = store.conversations[0]?.id;
    if (target && !store.detail) void store.open(target);
  }
});

onBeforeUnmount(() => {
  if (typeof window !== "undefined") {
    window.removeEventListener("keydown", onShellKeydown);
  }
  syncChatOverlay(false);
  recognition?.stop();
  if (scrollRafId !== null && typeof cancelAnimationFrame === "function") {
    cancelAnimationFrame(scrollRafId);
  }
  if (growRafId !== null && typeof cancelAnimationFrame === "function") {
    cancelAnimationFrame(growRafId);
  }
});

const streamingId = computed(() => store.streamingMessageId);
const isStreaming = computed(() => Boolean(streamingId.value));
/** 覆盖 ensureConversation() 建会话窗口，与 store.sending 组成全链路并发互斥锁（Issue #56）。 */
const submittingLock = ref(false);
const isBusy = computed(() => submittingLock.value || store.sending || isStreaming.value);

function isStreamingMessage(message: ChatMessage): boolean {
  return streamingId.value === message.id;
}

async function ensureConversation(): Promise<string | null> {
  if (store.detail) return store.detail.id;
  return store.create();
}

async function submit(value: string) {
  const text = value.trim();
  if (!text || isBusy.value) return;
  if (uploadingCount.value > 0) {
    attachmentError.value = t("common.chat.errors.waitUpload");
    return;
  }
  autoFollow.value = true;
  showScrollBottom.value = false;
  const pendingText = text;
  const pendingAttachments = store.attachments.slice();
  const prefix = activeContext.value?.promptPrefix;
  const outgoingText =
    prefix && !pendingText.startsWith("[页面上下文：") && !pendingText.startsWith("[Page Context:") // i18n-ignore
      ? `${prefix}\n\n${pendingText}`
      : pendingText;
  store.draft = "";
  store.attachments = [];
  attachmentError.value = null;
  submittingLock.value = true;
  try {
    const conversationId = await ensureConversation();
    if (!conversationId) {
      store.draft = store.draft.trim() ? `${pendingText}\n${store.draft}` : pendingText;
      if (!store.attachments.length && pendingAttachments.length) {
        store.attachments = pendingAttachments;
      }
      return;
    }
    const ok = await store.send(outgoingText, undefined, pendingAttachments);
    if (ok === false) {
      store.draft = store.draft.trim() ? `${pendingText}\n${store.draft}` : pendingText;
      if (!store.attachments.length && pendingAttachments.length) {
        store.attachments = pendingAttachments;
      }
    }
  } finally {
    submittingLock.value = false;
  }
}

function onComposerKeydown(event: KeyboardEvent) {
  if (event.isComposing || event.keyCode === 229) return;
  const isCtrlEnter = (event.ctrlKey || event.metaKey) && event.key === "Enter";
  const isBareEnter = event.key === "Enter" && !event.shiftKey;
  if (isCtrlEnter || isBareEnter) {
    event.preventDefault();
    void submit(draft.value);
  }
}

async function handleSeed(seed: { label: string; action: "submit" | "prefill" }) {
  if (seed.action === "prefill") {
    draft.value = BIBTEX_TEMPLATE.value;
    await nextTick();
    textareaEl.value?.focus();
    return;
  }
  await submit(seed.label);
}

function editResend(messageId: string, content: string) {
  if (isBusy.value) return;
  const target = store.detail?.messages.find((m) => m.id === messageId);
  if (!target) return;
  autoFollow.value = true;
  showScrollBottom.value = false;
  void store.send(content, target.parent_id, target.attachments ?? []);
}

function retryAssistant(assistantId: string) {
  if (isBusy.value) return;
  const assistant = store.detail?.messages.find((m) => m.id === assistantId);
  const userMessage = store.detail?.messages.find((m) => m.id === assistant?.parent_id);
  if (!assistant || !userMessage) return;
  autoFollow.value = true;
  showScrollBottom.value = false;
  void store.send(
    userMessage.content,
    userMessage.parent_id,
    userMessage.attachments ?? [],
  );
}

async function openConversation(conversationId: string) {
  showList.value = false;
  autoFollow.value = true;
  showScrollBottom.value = false;
  await store.open(conversationId);
}

async function newConversation() {
  showList.value = false;
  autoFollow.value = true;
  showScrollBottom.value = false;
  await store.create();
}

function restoreConversation(
  item: ChatConversation,
  index: number,
  wasActiveDetail: typeof store.detail,
  prevLeaf: string | null,
) {
  if (!store.conversations.some((c) => c.id === item.id)) {
    const next = store.conversations.slice();
    next.splice(Math.min(index, next.length), 0, item);
    store.conversations = next;
  }
  if (wasActiveDetail && !store.detail) {
    store.detail = wasActiveDetail;
    store.activeLeafId = prevLeaf;
  }
}

function deleteConversationWithUndo(item: ChatConversation) {
  const index = store.conversations.findIndex((c) => c.id === item.id);
  const wasActiveDetail = store.detail?.id === item.id ? store.detail : null;
  const prevLeaf = wasActiveDetail ? store.activeLeafId : null;

  store.conversations = store.conversations.filter((c) => c.id !== item.id);
  if (wasActiveDetail) {
    store.detail = null;
    store.activeLeafId = null;
  }

  const handle = deferredUndo.schedule({
    key: item.id,
    delayMs: 5000,
    commit: () => store.remove(item.id),
    onUndo: () => {
      restoreConversation(item, Math.max(0, index), wasActiveDetail, prevLeaf);
    },
    onCommitError: (err) => {
      restoreConversation(item, Math.max(0, index), wasActiveDetail, prevLeaf);
      toastError((err as Error).message || t("common.chat.deleteFailed"));
    },
  });

  toastInfo(t("common.chat.deleteSuccess", { title: item.title }), {
    duration: 5000,
    action: {
      label: t("common.actions.undo"),
      onClick: () => {
        handle.undo();
      },
    },
  });
}

async function startRename(item: ChatConversation) {
  editingConvId.value = item.id;
  editingTitle.value = item.title;
  await nextTick();
  const raw = renameInputRef.value;
  const input = Array.isArray(raw) ? raw[0] : raw;
  input?.focus();
  input?.select();
}

function cancelRename() {
  editingConvId.value = null;
  editingTitle.value = "";
}

async function submitRename(item: ChatConversation) {
  const next = editingTitle.value.trim();
  const currentId = editingConvId.value;
  editingConvId.value = null;
  if (!currentId || !next || next === item.title) return;
  await store.rename(item.id, next);
}

async function archiveConversation(item: ChatConversation) {
  const ok = await store.archive(item.id);
  if (ok) toastSuccess(t("common.chat.archiveSuccess"));
}

function retryLastError() {
  if (store.lastFailedOpenId) {
    void store.open(store.lastFailedOpenId);
    return;
  }
  const lastFailedAsst = [...store.activePath]
    .reverse()
    .find(
      (m) =>
        m.role === "assistant" &&
        (m.status === "failed" || m.status === "interrupted"),
    );
  if (lastFailedAsst) {
    retryAssistant(lastFailedAsst.id);
    return;
  }
  store.error = null;
}

const canRetryError = computed(() => {
  if (store.lastFailedOpenId) return true;
  return store.activePath.some(
    (m) =>
      m.role === "assistant" &&
      (m.status === "failed" || m.status === "interrupted"),
  );
});

async function goFullscreen() {
  store.rememberNonChatRoute(route.fullPath);
  await router.push("/chat");
}

function toDock() {
  if (isFull.value) {
    store.setShellVariant("dock");
    store.openShell();
    void router.push(store.lastNonChatRoute || "/tasks");
    return;
  }
  store.setShellVariant(store.shellVariant === "dock" ? "floating" : "dock");
}

const panelClass = computed(() => {
  // ⚠️ 只有 full 需要 `relative` 作为拖放遮罩的定位基准；
  // floating/dock 靠 `fixed` 自身就建立了定位上下文，绝不追加 relative；显式带上 text-foreground 保障 Teleport 在深色模式文字高对比。
  if (activeVariant.value === "full") {
    return "relative flex min-h-0 h-full w-full flex-1 flex-col bg-background text-foreground";
  }
  if (activeVariant.value === "dock") {
    return "fixed right-0 top-0 z-40 flex h-svh w-full md:w-[360px] xl:w-[440px] flex-col border-l border-border-strong bg-background text-foreground shadow-raised";
  }
  return "fixed bottom-[calc(1rem+env(safe-area-inset-bottom))] right-4 z-40 flex h-[min(640px,calc(100svh-2rem))] max-h-[min(640px,calc(100svh-2rem))] w-[min(420px,calc(100vw-2rem))] flex-col overflow-hidden rounded-2xl border border-border-strong bg-background text-foreground shadow-raised";
});

const panelInitial = computed(() => {
  if (activeVariant.value === "full") return false;
  if (reduced.value) return { opacity: 0 };
  if (activeVariant.value === "dock") return { opacity: 0, x: "100%" };
  return { opacity: 0, scale: 0.94, y: 12 };
});

const panelExit = computed(() => {
  if (activeVariant.value === "full") return undefined;
  if (reduced.value) {
    return { opacity: 0, transition: { duration: DURATION.micro, ease: EASE_IN } };
  }
  if (activeVariant.value === "dock") {
    return { opacity: 0, x: "100%", transition: { duration: 0.16, ease: EASE_IN } };
  }
  return { opacity: 0, scale: 0.96, y: 8, transition: { duration: 0.16, ease: EASE_IN } };
});

const panelTransition = computed(() => {
  if (reduced.value) return { duration: DURATION.micro, ease: EASE_OUT };
  if (activeVariant.value === "dock") return { duration: DURATION.panel, ease: EASE_DRAWER };
  return { duration: 0.22, ease: EASE_OUT };
});
</script>

<template>
  <!--
    ⚠️ 全局浮层 Teleport 到 body：聊天入口不能被页面布局/层叠上下文困住。
    full 形态属于 /chat 页面内容，保持原位（disabled）。
  -->
  <Teleport to="body" :disabled="props.variant === 'full'">
    <!-- FAB（仅 floating 且未打开） -->
    <AnimatePresence :initial="false">
      <Motion
        v-if="props.variant !== 'full' && activeVariant !== 'full' && !open"
        key="chat-fab"
        as="button"
        type="button"
        data-test="chat-fab"
        :initial="{ opacity: 0, scale: reduced ? 1 : 0.9 }"
        :animate="{ opacity: 1, scale: 1 }"
        :exit="{ opacity: 0, scale: reduced ? 1 : 0.9 }"
        :transition="{ duration: reduced ? DURATION.micro : DURATION.fast, ease: EASE_OUT }"
        class="fixed bottom-[calc(1.25rem+env(safe-area-inset-bottom))] right-5 z-30 flex size-12 items-center justify-center rounded-full bg-primary text-primary-foreground shadow-raised transition-transform hover:scale-105 active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none motion-reduce:hover:scale-100 motion-reduce:active:scale-100"
        :aria-label="t('common.chat.fabLabel')"
        :title="t('common.chat.fabLabel')"
        @click="open = true"
      >
        <MessageSquare class="size-5" />
        <span
          v-if="store.conversations.length && store.conversations[0]?.message_count"
          class="absolute -right-0.5 -top-0.5 size-2.5 rounded-full border-2 border-background bg-success"
        />
      </Motion>
    </AnimatePresence>

    <!-- 面板（严禁把 :key 设为 variant，否则 floating ↔ dock 会短暂双实例冲突） -->
    <AnimatePresence :initial="props.variant !== 'full'">
      <Motion
        v-if="open"
        key="chat-shell"
        as="section"
        :initial="panelInitial"
        :animate="{ opacity: 1, scale: 1, x: 0, y: 0 }"
        :exit="panelExit"
        :transition="panelTransition"
        :class="panelClass"
        data-test="chat-shell"
        @dragover.prevent="dragActive = true"
        @dragleave.prevent="dragActive = false"
        @drop.prevent="onDrop"
      >
        <!-- 拖放遮罩（P2）：松手即上传到知识库 -->
        <div
          v-if="dragActive"
          data-test="chat-dropzone"
          class="pointer-events-none absolute inset-0 z-20 flex items-center justify-center rounded-2xl border-2 border-dashed border-primary bg-background/90 text-sm font-medium text-primary"
        >
          {{ t("common.chat.dropzoneOverlay") }}
        </div>

        <!-- 头部 -->
        <header
          class="flex h-12 shrink-0 items-center gap-1.5 border-b border-border/80 bg-background/95 px-3.5"
        >
          <button
            type="button"
            data-test="chat-toggle-list"
            class="inline-flex size-8 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
            :aria-label="t('common.chat.listAria')"
            :title="t('common.chat.historyTitle')"
            @click="showList = !showList"
          >
            <MessageSquare class="size-4" />
          </button>
          <h2 class="min-w-0 flex-1 truncate text-[13.5px] font-semibold tracking-tight text-foreground">
            {{ store.detail?.title ?? t("common.chat.newSession") }}
          </h2>
          <span
            v-if="isStreaming"
            class="inline-flex items-center gap-1 rounded-full bg-primary/10 px-2 py-0.5 text-[10.5px] font-medium text-primary"
          >
            <Loader2 class="size-3 animate-spin motion-reduce:animate-none" />
            {{ t("common.chat.streamingBadge") }}
          </span>
          <button
            type="button"
            data-test="chat-header-new"
            class="inline-flex size-8 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:opacity-40"
            :aria-label="t('common.chat.newChatAria')"
            :title="t('common.chat.newChatTitle')"
            :disabled="store.creating"
            @click="newConversation"
          >
            <Plus class="size-4" />
          </button>
          <button
            type="button"
            data-test="chat-start-task"
            :disabled="!startTaskTopic"
            class="inline-flex size-8 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:cursor-not-allowed disabled:opacity-40"
            :aria-label="t('common.chat.startTaskAria')"
            :title="
              startTaskTopic
                ? t('common.chat.startTaskTitleWithTopic', { topic: startTaskTopic.slice(0, 24) })
                : t('common.chat.startTaskTitleEmpty')
            "
            @click="startTaskFromChat"
          >
            <Sparkles class="size-3.5" />
          </button>
          <button
            type="button"
            data-test="chat-variant-toggle"
            class="inline-flex size-8 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
            :aria-label="
              isFull
                ? t('common.chat.toDockFromFull')
                : activeVariant === 'dock'
                  ? t('common.chat.toFloatFromDock')
                  : t('common.chat.toDockFromFloat')
            "
            :title="
              isFull
                ? t('common.chat.toDockFromFull')
                : activeVariant === 'dock'
                  ? t('common.chat.toFloatFromDock')
                  : t('common.chat.toDockTitleFromFloat')
            "
            @click="toDock"
          >
            <Minimize2 v-if="activeVariant === 'dock'" class="size-3.5" />
            <PanelRight v-else class="size-3.5" />
          </button>
          <button
            v-if="activeVariant !== 'full'"
            type="button"
            data-test="chat-fullscreen"
            class="inline-flex size-8 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
            :aria-label="t('common.chat.expandFull')"
            :title="t('common.chat.expandFull')"
            @click="goFullscreen"
          >
            <Maximize2 class="size-3.5" />
          </button>
          <button
            v-if="activeVariant !== 'full'"
            type="button"
            data-test="chat-close"
            class="inline-flex size-8 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
            :aria-label="t('common.chat.closeChatAria')"
            :title="t('common.chat.collapseBtn')"
            @click="open = false"
          >
            <X class="size-3.5" />
          </button>
        </header>

        <!-- 会话列表覆盖层 -->
        <AnimatedCollapse :open="showList">
          <div data-test="chat-conversation-list" class="shrink-0 border-b border-border bg-muted/30 p-2">
            <div class="mb-1.5 flex items-center gap-1.5">
              <button
                type="button"
                data-test="chat-new-conversation"
                class="inline-flex flex-1 items-center justify-center gap-1 rounded-lg border border-border bg-background px-2 py-1.5 text-xs transition-colors hover:bg-muted disabled:opacity-50"
                :disabled="store.creating"
                @click="newConversation"
              >
                <Plus class="size-3.5" /> {{ t("common.chat.newSession") }}
              </button>
            </div>
            <div
              v-if="store.listLoading && !store.conversations.length"
              data-test="chat-list-skeleton"
              class="space-y-1.5 px-1 py-1"
              aria-busy="true"
            >
              <div
                v-for="i in 3"
                :key="i"
                class="h-6 animate-pulse rounded bg-muted/60 motion-reduce:animate-none"
              />
            </div>
            <div
              v-else-if="store.listError && !store.conversations.length"
              data-test="chat-list-error"
              class="flex items-center justify-between gap-2 rounded-md border border-destructive/25 bg-destructive/5 px-2 py-1.5 text-[11px] text-destructive"
            >
              <span class="min-w-0 flex-1 break-words">{{ store.listError }}</span>
              <button
                type="button"
                data-test="chat-list-retry"
                class="inline-flex shrink-0 items-center gap-1 rounded border border-destructive/30 px-1.5 py-0.5 text-[10px] font-medium hover:bg-destructive/10"
                @click="store.loadConversations()"
              >
                <RotateCcw class="size-2.5" /> {{ t("common.actions.retry") }}
              </button>
            </div>
            <ul v-else class="max-h-[min(40vh,16rem)] overflow-y-auto overscroll-contain">
              <li v-for="item in store.conversations" :key="item.id" class="group flex items-center gap-1">
                <input
                  v-if="editingConvId === item.id"
                  ref="renameInputRef"
                  v-model="editingTitle"
                  data-test="chat-rename-input"
                  type="text"
                  class="min-w-0 flex-1 rounded-md border border-primary bg-background px-2 py-1 text-xs text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  :aria-label="t('common.chat.renameInputAria')"
                  @keydown.enter.prevent="submitRename(item)"
                  @keydown.esc.prevent="cancelRename"
                  @blur="cancelRename"
                />
                <template v-else>
                  <button
                    type="button"
                    class="min-w-0 flex-1 truncate rounded-md px-2 py-1.5 text-left text-xs transition-colors hover:bg-muted"
                    :class="store.detail?.id === item.id ? 'bg-muted font-medium' : ''"
                    :title="item.title"
                    @click="openConversation(item.id)"
                  >
                    {{ item.title }}
                    <span class="ml-1 font-mono text-[10px] tabular-nums text-muted-foreground">{{
                      item.message_count
                    }}</span>
                  </button>
                  <button
                    type="button"
                    data-test="chat-rename-btn"
                    class="shrink-0 rounded p-1 text-muted-foreground opacity-60 transition-opacity hover:text-foreground hover:opacity-100 focus-visible:opacity-100"
                    :aria-label="t('common.chat.renameAria')"
                    :title="t('common.chat.renameShort')"
                    @click="startRename(item)"
                  >
                    <Pencil class="size-3" />
                  </button>
                  <button
                    type="button"
                    data-test="chat-archive-btn"
                    class="shrink-0 rounded p-1 text-muted-foreground opacity-60 transition-opacity hover:text-foreground hover:opacity-100 focus-visible:opacity-100"
                    :aria-label="t('common.chat.archiveAria')"
                    :title="t('common.chat.archiveShort')"
                    @click="archiveConversation(item)"
                  >
                    <Archive class="size-3" />
                  </button>
                  <DeleteIconButton
                    size="xs"
                    :icon-size="12"
                    data-test="chat-delete-btn"
                    class="opacity-60 group-hover:opacity-100 focus-visible:opacity-100"
                    :aria-label="t('common.chat.deleteAria')"
                    :title="t('common.chat.deleteAria')"
                    @click="deleteConversationWithUndo(item)"
                  />
                </template>
              </li>
              <li
                v-if="store.listLoaded && !store.listLoading && !store.conversations.length"
                class="px-2 py-2 text-xs text-muted-foreground"
              >
                {{ t("common.chat.emptyList") }}
              </li>
            </ul>
          </div>
        </AnimatedCollapse>

        <!-- 消息区（含上滚打断与回到最新胶囊） -->
        <div class="relative flex min-h-0 flex-1 flex-col">
          <div
            ref="messagesEl"
            data-test="chat-messages"
            class="flex min-h-0 flex-1 flex-col overflow-y-auto px-4 py-4"
            @scroll.passive="onMessagesScroll"
          >
            <div
              class="flex min-h-full flex-col gap-4"
              :class="activeVariant === 'full' ? 'mx-auto w-full max-w-3xl' : 'w-full'"
            >
              <div
                v-if="store.loading && !store.activePath.length"
                data-test="chat-loading-skeleton"
                class="flex flex-1 flex-col items-center justify-center gap-3"
                aria-busy="true"
              >
                <div class="h-8 w-8 animate-pulse rounded-full bg-muted/60 motion-reduce:animate-none" />
                <div class="h-3.5 w-40 animate-pulse rounded bg-muted/60 motion-reduce:animate-none" />
                <div class="h-3 w-64 animate-pulse rounded bg-muted/60 motion-reduce:animate-none" />
              </div>
              <div
                v-else-if="!store.activePath.length"
                class="flex flex-1 flex-col items-center justify-center gap-3 py-4 text-center"
              >
                <div class="grid size-11 place-items-center rounded-2xl border border-primary/20 bg-primary/10 text-primary">
                  <Sparkles class="size-5" aria-hidden="true" />
                </div>
                <div class="space-y-1">
                  <p class="text-[15px] font-semibold tracking-tight text-foreground">
                    {{ t("common.chat.heroTitle") }}
                  </p>
                  <p class="max-w-[24rem] text-xs leading-5 text-muted-foreground">
                    {{ t("common.chat.emptySubtitle") }}
                  </p>
                </div>
                <div class="mt-1 flex w-full max-w-[24rem] flex-col gap-1.5">
                  <button
                    v-for="seed in activeSeedPrompts"
                    :key="seed.label"
                    type="button"
                    :disabled="isBusy"
                    class="group/seed flex items-center justify-between gap-2 rounded-xl border border-border/80 bg-card/60 px-3.5 py-2.5 text-left text-xs text-foreground/90 transition-colors hover:border-border-strong hover:bg-muted/65 hover:text-foreground disabled:opacity-50"
                    @click="handleSeed(seed)"
                  >
                    <span class="min-w-0 flex-1 truncate">{{ seed.label }}</span>
                    <ArrowUpRight
                      class="size-3.5 shrink-0 text-muted-foreground/70 transition-transform duration-150 group-hover/seed:translate-x-0.5 group-hover/seed:-translate-y-0.5 group-hover/seed:text-foreground motion-reduce:transition-none"
                      aria-hidden="true"
                    />
                  </button>
                </div>
              </div>

              <ChatMessageItem
                v-for="message in store.activePath"
                :key="message.id"
                :message="message"
                :branch="store.branchInfo(message.id)"
                :streaming-text="isStreamingMessage(message) ? store.streamingText : null"
                :streaming-tools="isStreamingMessage(message) ? store.streamingTools : null"
                :editable="message.role === 'user' && !isStreaming"
                :confirming-tool="store.isConfirmingTool(message.id)"
                @switch-branch="store.switchBranch"
                @edit-resend="editResend"
                @retry="retryAssistant"
                @confirm-tool="store.confirmTool"
              />
            </div>
          </div>

          <AnimatePresence :initial="false">
            <div
              v-if="showScrollBottom"
              class="pointer-events-none absolute inset-x-0 bottom-2 z-10 flex justify-center"
            >
              <Motion
                as="button"
                type="button"
                data-test="chat-scroll-bottom"
                :initial="{ opacity: 0, y: reduced ? 0 : 6 }"
                :animate="{ opacity: 1, y: 0 }"
                :exit="{
                  opacity: 0,
                  y: reduced ? 0 : 6,
                  transition: { duration: reduced ? DURATION.micro : 0.12, ease: EASE_IN },
                }"
                :transition="{ duration: reduced ? DURATION.micro : 0.16, ease: EASE_OUT }"
                class="pointer-events-auto rounded-full border border-border-strong bg-popover px-3 py-1 text-[11px] font-medium text-popover-foreground shadow-raised transition-colors hover:bg-muted"
                @click="scrollToBottom"
              >
                {{ t("common.chat.scrollBottom") }}
              </Motion>
            </div>
          </AnimatePresence>
        </div>

        <!-- 恢复中提示 -->
        <p
          v-if="store.streamRecovering"
          data-test="chat-stream-recovering"
          role="status"
          class="mx-3 mb-1 flex items-center gap-1.5 rounded-md bg-warning/10 px-2.5 py-1 text-[11px] text-warning"
        >
          <Loader2 class="size-3 shrink-0 animate-spin motion-reduce:animate-none" />
          <span>{{ t("common.chat.streamRecovering") }}</span>
        </p>

        <!-- 错误 -->
        <div
          v-if="store.error"
          data-test="chat-error"
          role="alert"
          class="mx-3 mb-1 flex items-start justify-between gap-2 rounded-md border border-destructive/25 bg-destructive/5 px-2.5 py-1.5 text-[11px] leading-4 text-destructive"
        >
          <span class="min-w-0 flex-1 line-clamp-3 break-words" :title="store.error">{{
            store.error
          }}</span>
          <div class="flex shrink-0 items-center gap-1">
            <button
              v-if="canRetryError"
              type="button"
              data-test="chat-error-retry"
              class="inline-flex items-center gap-0.5 rounded border border-destructive/30 px-1.5 py-0.5 text-[10px] font-medium hover:bg-destructive/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              @click="retryLastError"
            >
              <RotateCcw class="size-2.5" /> {{ t("common.actions.retry") }}
            </button>
            <button
              type="button"
              data-test="chat-error-dismiss"
              class="rounded p-0.5 text-destructive/80 transition-colors hover:bg-destructive/10 hover:text-destructive focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              :aria-label="t('common.chat.errorDismissAria')"
              @click="store.error = null"
            >
              <X class="size-3" />
            </button>
          </div>
        </div>

        <!-- 统一集成输入底座（Claude / ChatGPT / Cursor 风格） -->
        <div class="shrink-0 px-3 pt-1.5 pb-3">
          <div :class="activeVariant === 'full' ? 'mx-auto w-full max-w-3xl' : 'w-full'">
            <div
              data-test="prompt-input"
              class="min-w-0 w-full overflow-hidden rounded-2xl border bg-card/85 transition-[border-color,box-shadow] duration-150"
              :class="
                composerFocused
                  ? 'border-ring/70 ring-2 ring-ring/20'
                  : 'border-border-strong/70 hover:border-border-strong'
              "
            >
              <!-- 顶槽：页面上下文与文档附件 -->
              <div
                v-if="activeContext || attachments.length || uploadingCount || attachmentError"
                class="flex flex-col gap-1.5 border-b border-border/60 px-3 py-2"
              >
                <div
                  v-if="activeContext"
                  data-test="chat-page-context"
                  class="flex items-center justify-between gap-1.5 rounded-lg bg-primary/8 px-2 py-1 text-[11px] text-primary"
                >
                  <span class="min-w-0 flex-1 truncate" :title="activeContext.badgeLabel">
                    {{ activeContext.badgeLabel }}
                  </span>
                  <button
                    type="button"
                    data-test="chat-page-context-dismiss"
                    class="shrink-0 rounded p-0.5 text-primary/80 transition-colors hover:bg-primary/15 hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    :aria-label="t('common.chat.contextDismissAria')"
                    :title="t('common.chat.contextDismissTitle')"
                    @click="dismissedContextKey = activeContext.key"
                  >
                    <X class="size-3" />
                  </button>
                </div>

                <div v-if="attachments.length || uploadingCount" class="flex flex-wrap gap-1">
                  <span
                    v-for="(attachment, index) in attachments"
                    :key="attachment.document_id"
                    data-test="chat-attachment-chip"
                    class="inline-flex max-w-full items-center gap-1 rounded-md bg-muted px-2 py-0.5 text-[11px] text-foreground/85"
                    :title="attachment.title"
                  >
                    <FileText class="size-3 shrink-0 text-muted-foreground" />
                    <span class="truncate">{{ attachment.title }}</span>
                    <button
                      type="button"
                      class="ml-0.5 text-muted-foreground hover:text-destructive"
                      :aria-label="
                        t('common.chat.removeAttachmentAria', { title: attachment.title })
                      "
                      @click="removeAttachment(index)"
                    >
                      <X class="size-3" />
                    </button>
                  </span>
                  <span v-if="uploadingCount" class="inline-flex items-center gap-1 text-[11px] text-muted-foreground">
                    <Loader2 class="size-3 animate-spin motion-reduce:animate-none" />
                    {{ t("common.chat.uploadingCount", { count: uploadingCount }) }}
                  </span>
                </div>

                <div
                  v-if="attachmentError"
                  data-test="chat-attachment-error"
                  role="alert"
                  class="flex items-start justify-between gap-1.5 rounded-lg border border-destructive/25 bg-destructive/8 px-2 py-1 text-[11px] leading-4 text-destructive"
                >
                  <span class="min-w-0 flex-1 line-clamp-3 break-words" :title="attachmentError">{{
                    attachmentError
                  }}</span>
                  <button
                    type="button"
                    data-test="chat-attachment-error-dismiss"
                    class="shrink-0 rounded p-0.5 text-destructive/80 transition-colors hover:bg-destructive/15 hover:text-destructive focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    :aria-label="t('common.chat.attachmentErrorDismissAria')"
                    @click="attachmentError = null"
                  >
                    <X class="size-3" />
                  </button>
                </div>
              </div>

              <!-- 中区：自适应纯净输入域 -->
              <textarea
                ref="textareaEl"
                v-model="draft"
                data-test="chat-input"
                :placeholder="t('common.chat.composerPlaceholder')"
                :disabled="isBusy"
                class="block max-h-40 min-h-[48px] w-full resize-none overflow-y-auto bg-transparent px-3.5 pt-3 pb-1.5 text-[13.5px] leading-6 text-foreground placeholder:text-muted-foreground/70 focus:outline-none disabled:opacity-50"
                spellcheck="false"
                @focus="composerFocused = true"
                @blur="composerFocused = false"
                @keydown="onComposerKeydown"
              />

              <!-- 底栏：精简工具胶囊 + 圆形主发送/停止键 -->
              <div class="flex items-center justify-between gap-2 px-2.5 pt-1 pb-2">
                <div class="flex items-center gap-1">
                  <input
                    ref="fileInput"
                    data-test="chat-file-input"
                    type="file"
                    class="hidden"
                    multiple
                    accept=".pdf,.docx,.md,.markdown,.txt"
                    @change="onFilePicked"
                  />
                  <button
                    type="button"
                    data-test="chat-attach"
                    class="inline-flex size-7 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:opacity-40"
                    :disabled="isStreaming || uploadingCount > 0"
                    :aria-label="t('common.chat.attachAria')"
                    :title="t('common.chat.attachTitle')"
                    @click="fileInput?.click()"
                  >
                    <Paperclip class="size-3.5" />
                  </button>
                  <button
                    type="button"
                    data-test="chat-tools-toggle"
                    class="inline-flex h-7 items-center gap-1 rounded-lg px-2 text-[11px] font-medium transition-colors"
                    :class="
                      store.toolsEnabled
                        ? 'bg-primary/12 text-primary hover:bg-primary/18'
                        : 'text-muted-foreground hover:bg-muted hover:text-foreground'
                    "
                    :aria-pressed="store.toolsEnabled"
                    :title="
                      store.toolsEnabled
                        ? t('common.chat.toolsOnTitle')
                        : t('common.chat.toolsOffTitle')
                    "
                    @click="store.toolsEnabled = !store.toolsEnabled"
                  >
                    <Wrench class="size-3" />
                    <span>{{
                      store.toolsEnabled ? t("common.chat.toolsOn") : t("common.chat.toolsOff")
                    }}</span>
                  </button>
                  <button
                    v-if="voiceSupported"
                    type="button"
                    data-test="chat-voice"
                    class="inline-flex size-7 items-center justify-center rounded-lg transition-colors disabled:opacity-40"
                    :class="
                      listening
                        ? 'bg-destructive/12 text-destructive'
                        : 'text-muted-foreground hover:bg-muted hover:text-foreground'
                    "
                    :disabled="isStreaming"
                    :aria-pressed="listening"
                    :aria-label="
                      listening ? t('common.chat.voiceStopAria') : t('common.chat.voiceStartAria')
                    "
                    :title="
                      listening
                        ? t('common.chat.voiceStopTitle')
                        : t('common.chat.voiceStartTitle')
                    "
                    @click="toggleVoice"
                  >
                    <MicOff v-if="listening" class="size-3.5" />
                    <Mic v-else class="size-3.5" />
                    <span class="sr-only">{{ t("common.chat.voiceLocalHint") }}</span>
                  </button>
                </div>

                <div class="flex shrink-0 items-center gap-2">
                  <span
                    data-test="chat-footer-model"
                    class="max-w-[148px] truncate font-mono text-[10.5px] tabular-nums text-muted-foreground/75"
                    :title="lastAssistantModel || t('common.chat.platformModel')"
                  >
                    {{
                      t("common.chat.msgCount", {
                        count: store.detail?.message_count ?? 0,
                        model: lastAssistantModel || t("common.chat.platformModel"),
                      })
                    }}
                  </span>
                  <button
                    v-if="isStreaming"
                    type="button"
                    data-test="chat-stop"
                    :aria-label="t('common.chat.stopAria')"
                    :title="t('common.chat.stopAria')"
                    class="inline-flex size-7 shrink-0 items-center justify-center rounded-full bg-foreground text-background transition-opacity hover:opacity-90"
                    @click="store.stopStream"
                  >
                    <Square class="size-3 fill-current" />
                  </button>
                  <button
                    v-else
                    type="button"
                    data-test="chat-send"
                    :aria-label="t('common.chat.sendAria')"
                    :title="t('common.chat.shortcutHint')"
                    :disabled="!hasDraft || isBusy"
                    class="inline-flex size-7 shrink-0 items-center justify-center rounded-full transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    :class="
                      hasDraft && !isBusy
                        ? 'bg-primary text-primary-foreground shadow-sm hover:opacity-90'
                        : 'cursor-not-allowed bg-muted text-muted-foreground/60'
                    "
                    @click="submit(draft)"
                  >
                    <Loader2 v-if="isBusy" class="size-3.5 animate-spin motion-reduce:animate-none" />
                    <ArrowUp v-else class="size-3.5" />
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      </Motion>
    </AnimatePresence>
  </Teleport>
</template>
