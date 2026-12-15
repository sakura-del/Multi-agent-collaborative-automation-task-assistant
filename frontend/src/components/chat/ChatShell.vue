<script setup lang="ts">
defineOptions({ inheritAttrs: false });
/**
 * 会话外壳（Issue #8 P0）：三形态统一入口 —— 小窗 / 侧边 dock / 全屏页。
 *
 * 三种形态共用同一个 Pinia store（`useChatStore`）与同一套子组件，
 * 形态/开关记忆在 localStorage（`vp:chat:*`）——切形态不丢会话与草稿。
 */
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import { AnimatePresence, Motion, useReducedMotion } from "motion-v";
import {
  Archive,
  ChevronDown,
  ChevronRight,
  Compass,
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
  Scale,
  Send,
  ShieldCheck,
  Sparkles,
  Square,
  Trash2,
  Wrench,
  X,
} from "lucide-vue-next";

import AnimatedCollapse from "@/components/common/AnimatedCollapse.vue";
import BePromptInput from "@/components/motion/BePromptInput.vue";
import ChatMessageItem from "@/components/chat/ChatMessageItem.vue";
import { useDeferredUndo } from "@/composables/useDeferredUndo";
import { DEFAULT_CHAT_SEED_PROMPTS, usePageContext } from "@/composables/usePageContext";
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
    /** 由外部微胶囊接管折叠态触发器时置为 true */
    hideTrigger?: boolean;
  }>(),
  { variant: "floating", hideTrigger: false },
);

const BIBTEX_TEMPLATE = `@article{example2024,
  title = {请替换为论文标题},
  author = {Author, A.},
  journal = {Journal Name},
  year = {2024}
}`;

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
  () => pageContext.value?.seedPrompts ?? DEFAULT_CHAT_SEED_PROMPTS,
);

const FLOATING_ROUTE_LABELS: Record<string, string> = {
  tasks: "科研任务大厅",
  "task-detail": "任务详情",
  "task-screening": "PRISMA 筛选",
  knowledge: "知识库",
  "manuscript-review": "草稿预审",
  "reference-library": "引用库",
  "reference-import": "导入文献",
  extractions: "抽取矩阵",
  workspaces: "团队空间",
  "workspace-detail": "团队空间",
  styles: "引用样式",
  templates: "Word 模板",
  models: "模型配置",
  observability: "用量监控",
};

const floatingPageLabel = computed(() => {
  const name = typeof route.name === "string" ? route.name : "tasks";
  return FLOATING_ROUTE_LABELS[name] ?? "科研任务大厅";
});

const FLOATING_SEED_ITEMS = [
  {
    label: "核验某条临床敏感度论断的原始 DOI 出处",
    action: "prefill" as const,
    prefillText: "请核验以下论断的原始 DOI 出处与临床敏感度证据：",
    icon: ShieldCheck,
  },
  {
    label: "对比进行中综述的核心方法学分歧",
    action: "submit" as const,
    icon: Scale,
  },
  {
    label: "提炼当前领域尚未验证的研究空白",
    action: "submit" as const,
    icon: Compass,
  },
];

const floatingDisplaySeeds = computed(() => {
  if (activeContext.value?.seedPrompts?.length) {
    const icons = [ShieldCheck, Scale, Compass];
    return activeContext.value.seedPrompts.map((item, idx) => ({
      ...item,
      prefillText: undefined as string | undefined,
      icon: icons[idx % icons.length],
    }));
  }
  return FLOATING_SEED_ITEMS;
});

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
const promptInputRef = ref<{ focus: () => void } | null>(null);
const floatingTextareaRef = ref<HTMLTextAreaElement | null>(null);

function focusActiveInput() {
  if (activeVariant.value === "floating") {
    floatingTextareaRef.value?.focus();
    return;
  }
  promptInputRef.value?.focus();
}

function autoResizeFloatingTextarea() {
  const el = floatingTextareaRef.value;
  if (!el) return;
  el.style.height = "auto";
  el.style.height = `${Math.min(el.scrollHeight, 112)}px`;
}

function onFloatingInputKeydown(event: KeyboardEvent) {
  if (event.isComposing || event.keyCode === 229) return;
  if (event.key === "Enter" && !event.shiftKey) {
    event.preventDefault();
    void submit(draft.value);
  }
}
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
    toastError("先输入一句研究需求，或发送一条消息后再发起任务");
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
      attachmentError.value = `最多 ${maxAttachments} 个附件`;
      break;
    }
    const lowerName = file.name.toLowerCase();
    if (IMAGE_EXTENSIONS.some((extension) => lowerName.endsWith(extension))) {
      attachmentError.value =
        capabilities.value?.image_reason ??
        "当前模型不支持图片输入；请改用文档附件（PDF/DOCX/MD/TXT）";
      continue;
    }
    if (!isSupportedDocument(file.name)) {
      attachmentError.value = `不支持的文件类型：${file.name}（支持 PDF/DOCX/MD/TXT）`;
      continue;
    }
    if (file.size > maxFileMb * 1024 * 1024) {
      attachmentError.value = `文件超过 ${maxFileMb}MB：${file.name}`;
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
      attachmentError.value = (err as Error).message || `上传失败：${file.name}`;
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
  instance.lang = "zh-CN";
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
      event.error === "not-allowed" ? "麦克风权限被拒绝" : "语音识别失败，请重试";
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
    attachmentError.value = "语音识别启动失败";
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
      focusActiveInput();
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
    attachmentError.value = "附件还在上传，请稍候再发送";
    return;
  }
  autoFollow.value = true;
  showScrollBottom.value = false;
  const pendingText = text;
  const pendingAttachments = store.attachments.slice();
  const prefix = activeContext.value?.promptPrefix;
  const outgoingText =
    prefix && !pendingText.startsWith("[页面上下文：")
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

async function handleSeed(seed: { label: string; action: "submit" | "prefill"; prefillText?: string }) {
  if (seed.action === "prefill") {
    draft.value = seed.prefillText ?? BIBTEX_TEMPLATE;
    await nextTick();
    autoResizeFloatingTextarea();
    focusActiveInput();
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
      toastError((err as Error).message || "删除会话失败");
    },
  });

  toastInfo(`已删除会话「${item.title}」`, {
    duration: 5000,
    action: {
      label: "撤回",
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
  if (ok) toastSuccess("已归档会话");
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

const isFloatingCompact = computed(
  () =>
    activeVariant.value === "floating" &&
    store.activePath.length === 0 &&
    !showList.value &&
    !store.loading,
);

const panelClass = computed(() => {
  // ⚠️ 只有 full 需要 `relative` 作为拖放遮罩的定位基准；
  // floating/dock 靠 `fixed` 自身就建立了定位上下文，绝不追加 relative；
  // Glisse 铁律：.vp-glass-tray 自身绝不加 overflow-hidden，内部子层承担裁剪。
  if (activeVariant.value === "full") return "relative flex min-h-0 h-full w-full flex-1 flex-col";
  if (activeVariant.value === "dock") {
    return "fixed right-0 top-0 z-40 flex h-svh w-full md:w-[360px] xl:w-[440px] flex-col border-l border-border-strong bg-background/92 backdrop-blur-xl shadow-raised";
  }
  const heightCls = isFloatingCompact.value
    ? "max-h-[340px]"
    : "h-[min(500px,calc(100svh-5.5rem))] max-h-[min(500px,calc(100svh-5.5rem))]";
  return `vp-glass-tray vp-chat-floating-cabin fixed bottom-[calc(0.8rem+env(safe-area-inset-bottom))] left-1/2 -translate-x-1/2 md:left-[calc(50%+48px)] z-40 flex ${heightCls} w-[min(640px,calc(100vw-1.5rem))] flex-col rounded-[24px] shadow-2xl`;
});

const panelInitial = computed(() => {
  if (activeVariant.value === "full") return false;
  if (reduced.value) return { opacity: 0 };
  if (activeVariant.value === "dock") return { opacity: 0, x: "100%" };
  return { opacity: 0, scale: 0.92, y: 14 };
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
    <!-- FAB（未接管外部触发器且 floating 收起时展示，兼容 ChatShell.test.ts） -->
    <AnimatePresence :initial="false">
      <Motion
        v-if="!props.hideTrigger && props.variant !== 'full' && activeVariant !== 'full' && !open"
        key="chat-fab"
        as="button"
        type="button"
        data-test="chat-fab"
        :initial="{ opacity: 0, scale: reduced ? 1 : 0.9 }"
        :animate="{ opacity: 1, scale: 1 }"
        :exit="{ opacity: 0, scale: reduced ? 1 : 0.9 }"
        :transition="{ duration: reduced ? DURATION.micro : DURATION.fast, ease: EASE_OUT }"
        class="fixed bottom-[calc(1.25rem+env(safe-area-inset-bottom))] right-5 z-30 flex size-12 items-center justify-center rounded-full bg-primary text-primary-foreground shadow-raised transition-transform hover:scale-105 active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none motion-reduce:hover:scale-100 motion-reduce:active:scale-100"
        aria-label="打开会话"
        title="打开会话"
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
        <div
          class="relative flex min-h-0 flex-1 flex-col overflow-hidden"
          :class="activeVariant === 'floating' ? 'rounded-[23px]' : ''"
        >
        <!-- 拖放遮罩（P2）：松手即上传到知识库 -->
        <div
          v-if="dragActive"
          data-test="chat-dropzone"
          class="pointer-events-none absolute inset-0 z-20 flex items-center justify-center rounded-2xl border-2 border-dashed border-primary bg-background/90 text-sm font-medium text-primary"
        >
          松开上传到知识库
        </div>

        <!-- 头部：floating 采用定稿图 3 液态水晶专属顶栏；dock/full 保持标准顶栏 -->
        <header
          v-if="activeVariant === 'floating'"
          class="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-slate-200/75 px-3.5 py-2.5 dark:border-white/10"
        >
          <div class="flex min-w-0 flex-1 items-center gap-2">
            <Sparkles class="size-4 shrink-0 text-sky-500 dark:text-cyan-400" aria-hidden="true" />
            <h2 class="shrink-0 text-[13px] font-semibold tracking-tight text-foreground">
              AI 科研核验助手
            </h2>
            <span
              v-if="activeContext"
              data-test="chat-page-context"
              class="inline-flex min-w-0 items-center gap-1 rounded-full border border-slate-200/80 bg-white/70 px-2 py-0.5 text-[11px] text-slate-600 dark:border-white/12 dark:bg-white/[0.08] dark:text-slate-300"
            >
              <span class="truncate" :title="activeContext.badgeLabel">
                {{ activeContext.badgeLabel }}
              </span>
              <button
                type="button"
                data-test="chat-page-context-dismiss"
                class="shrink-0 rounded p-0.5 text-slate-500 transition-colors hover:bg-black/5 hover:text-foreground dark:text-slate-300 dark:hover:bg-white/10"
                aria-label="本次不使用页面上下文"
                title="本次不附带页面上下文"
                @click="dismissedContextKey = activeContext.key"
              >
                <X class="size-2.5" />
              </button>
            </span>
            <span
              v-else
              class="inline-flex min-w-0 items-center truncate rounded-full border border-slate-200/80 bg-white/70 px-2 py-0.5 text-[11px] text-slate-600 dark:border-white/12 dark:bg-white/[0.08] dark:text-slate-300"
            >
              当前上下文：{{ floatingPageLabel }}
            </span>
            <span
              v-if="isStreaming"
              class="inline-flex shrink-0 items-center gap-1 text-[10.5px] text-sky-600 dark:text-sky-300"
            >
              <Loader2 class="size-3 animate-spin motion-reduce:animate-none" /> 生成中
            </span>
          </div>

          <div class="flex shrink-0 items-center gap-1">
            <button
              type="button"
              data-test="chat-toggle-list"
              class="inline-flex h-6 items-center gap-1 rounded-md px-2 text-[11px] font-medium text-muted-foreground transition-colors hover:bg-black/5 hover:text-foreground dark:hover:bg-white/10"
              aria-label="会话列表"
              @click="showList = !showList"
            >
              <span>会话历史</span>
            </button>
            <button
              type="button"
              data-test="chat-variant-toggle"
              class="inline-flex h-6 items-center gap-1 rounded-md px-2 text-[11px] font-medium text-muted-foreground transition-colors hover:bg-black/5 hover:text-foreground dark:hover:bg-white/10"
              aria-label="展开为右侧面板"
              title="右侧停靠模式"
              @click="toDock"
            >
              <span>右侧停靠</span>
            </button>
            <button
              type="button"
              data-test="chat-close"
              class="inline-flex h-6 items-center gap-0.5 rounded-md px-2 text-[11px] font-medium text-muted-foreground transition-colors hover:bg-black/5 hover:text-foreground dark:hover:bg-white/10"
              aria-label="收起会话"
              title="收起"
              @click="open = false"
            >
              <span>收起</span>
              <ChevronDown class="size-3" aria-hidden="true" />
            </button>
          </div>
        </header>

        <header
          v-else
          class="flex items-center gap-1.5 border-b border-border px-3 py-2"
          :class="activeVariant === 'full' ? 'shrink-0' : ''"
        >
          <button
            type="button"
            data-test="chat-toggle-list"
            class="inline-flex size-7 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
            aria-label="会话列表"
            @click="showList = !showList"
          >
            <MessageSquare class="size-4" />
          </button>
          <h2 class="min-w-0 flex-1 truncate text-sm font-medium">
            {{ store.detail?.title ?? "新会话" }}
          </h2>
          <span
            v-if="isStreaming"
            class="inline-flex items-center gap-1 text-[10px] text-muted-foreground"
          >
            <Loader2 class="size-3 animate-spin motion-reduce:animate-none" /> 生成中
          </span>
          <button
            type="button"
            data-test="chat-start-task"
            :disabled="!startTaskTopic"
            class="inline-flex size-7 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:cursor-not-allowed disabled:opacity-40"
            aria-label="基于当前需求发起任务"
            :title="
              startTaskTopic
                ? `以「${startTaskTopic.slice(0, 24)}」发起任务`
                : '输入研究需求或发送消息后可发起任务'
            "
            @click="startTaskFromChat"
          >
            <Sparkles class="size-3.5" />
          </button>
          <button
            type="button"
            data-test="chat-variant-toggle"
            class="inline-flex size-7 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
            :aria-label="
              isFull ? '切回右侧面板' : activeVariant === 'dock' ? '切回浮窗' : '展开为右侧面板'
            "
            :title="
              isFull ? '切回右侧面板' : activeVariant === 'dock' ? '切回浮窗' : '右侧面板模式'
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
            class="inline-flex size-7 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
            aria-label="全屏打开"
            title="全屏打开"
            @click="goFullscreen"
          >
            <Maximize2 class="size-3.5" />
          </button>
          <button
            v-if="activeVariant !== 'full'"
            type="button"
            data-test="chat-close"
            class="inline-flex size-7 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
            aria-label="收起会话"
            title="收起"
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
                <Plus class="size-3.5" /> 新会话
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
                <RotateCcw class="size-2.5" /> 重试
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
                  aria-label="会话名称"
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
                    aria-label="重命名会话"
                    title="重命名"
                    @click="startRename(item)"
                  >
                    <Pencil class="size-3" />
                  </button>
                  <button
                    type="button"
                    data-test="chat-archive-btn"
                    class="shrink-0 rounded p-1 text-muted-foreground opacity-60 transition-opacity hover:text-foreground hover:opacity-100 focus-visible:opacity-100"
                    aria-label="归档会话"
                    title="归档"
                    @click="archiveConversation(item)"
                  >
                    <Archive class="size-3" />
                  </button>
                  <button
                    type="button"
                    data-test="chat-delete-btn"
                    class="shrink-0 rounded p-1 text-muted-foreground opacity-60 transition-opacity hover:text-destructive hover:opacity-100 focus-visible:opacity-100"
                    aria-label="删除会话"
                    @click="deleteConversationWithUndo(item)"
                  >
                    <Trash2 class="size-3" />
                  </button>
                </template>
              </li>
              <li
                v-if="store.listLoaded && !store.listLoading && !store.conversations.length"
                class="px-2 py-2 text-xs text-muted-foreground"
              >
                还没有会话，说一句开始吧。
              </li>
            </ul>
          </div>
        </AnimatedCollapse>

        <!-- 消息区（含上滚打断与回到最新胶囊） -->
        <div class="relative flex min-h-0 flex-1 flex-col">
          <div
            ref="messagesEl"
            data-test="chat-messages"
            class="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-3 py-3"
            @scroll.passive="onMessagesScroll"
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
              v-else-if="!store.activePath.length && activeVariant === 'floating'"
              data-test="chat-floating-seeds"
              class="flex flex-1 flex-col justify-center gap-2 py-0.5"
            >
              <button
                v-for="seed in floatingDisplaySeeds"
                :key="seed.label"
                type="button"
                :disabled="isBusy"
                class="group flex w-full items-center justify-between gap-2.5 rounded-xl border border-slate-200/80 bg-white/65 px-3.5 py-2 text-left text-[12.5px] font-medium text-foreground transition-colors hover:border-sky-400/50 hover:bg-white/90 disabled:opacity-50 dark:border-white/12 dark:bg-white/[0.06] dark:hover:border-sky-400/40 dark:hover:bg-white/[0.11]"
                @click="handleSeed(seed)"
              >
                <span class="flex min-w-0 items-center gap-2.5">
                  <component
                    :is="seed.icon"
                    class="size-3.5 shrink-0 text-slate-500 dark:text-slate-300"
                    aria-hidden="true"
                  />
                  <span class="truncate">{{ seed.label }}</span>
                </span>
                <ChevronRight
                  class="size-3.5 shrink-0 text-muted-foreground/70 transition-transform group-hover:translate-x-0.5"
                  aria-hidden="true"
                />
              </button>
            </div>
            <div
              v-else-if="!store.activePath.length"
              class="flex flex-1 flex-col items-center justify-center gap-2 text-center"
            >
              <MessageSquare class="size-8 text-muted-foreground/50" />
              <p class="text-sm font-medium">说一句话开始</p>
              <p class="max-w-[26rem] text-xs leading-5 text-muted-foreground">
                可以直接让我写一篇文献综述（会自动检索、规划并执行），也可以问检索方法、查配额、管理引用库。
              </p>
              <div class="mt-1 flex flex-wrap justify-center gap-1.5">
                <button
                  v-for="seed in activeSeedPrompts"
                  :key="seed.label"
                  type="button"
                  :disabled="isBusy"
                  class="rounded-full border border-border px-2.5 py-1 text-[11px] text-muted-foreground transition-colors hover:border-primary hover:text-primary disabled:opacity-50"
                  @click="handleSeed(seed)"
                >
                  {{ seed.label }}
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
                回到最新 ↓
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
          <span>网络抖动，正在同步最新回复…</span>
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
              <RotateCcw class="size-2.5" /> 重试
            </button>
            <button
              type="button"
              data-test="chat-error-dismiss"
              class="rounded p-0.5 text-destructive/80 transition-colors hover:bg-destructive/10 hover:text-destructive focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              aria-label="关闭错误提示"
              @click="store.error = null"
            >
              <X class="size-3" />
            </button>
          </div>
        </div>

        <!-- 输入区：floating 启用全透明一体式无边框液态水晶输入舱；dock/full 保留 BePromptInput -->
        <div
          v-if="activeVariant === 'floating'"
          data-test="chat-floating-input-cabin"
          class="border-t border-slate-200/75 bg-white/40 px-3.5 py-2.5 dark:border-white/10 dark:bg-white/[0.03]"
        >
          <input
            ref="fileInput"
            data-test="chat-file-input"
            type="file"
            class="hidden"
            multiple
            accept=".pdf,.docx,.md,.markdown,.txt"
            @change="onFilePicked"
          />

          <!-- 已选附件 / 上传状态 / 错误 -->
          <div v-if="attachments.length || uploadingCount || attachmentError" class="mb-2">
            <div v-if="attachments.length || uploadingCount" class="flex flex-wrap gap-1">
              <span
                v-for="(attachment, index) in attachments"
                :key="attachment.document_id"
                data-test="chat-attachment-chip"
                class="inline-flex max-w-full items-center gap-1 rounded-md bg-white/75 px-1.5 py-0.5 text-[10px] text-slate-700 dark:bg-white/10 dark:text-slate-200"
                :title="attachment.title"
              >
                <FileText class="size-3 shrink-0" />
                <span class="truncate">{{ attachment.title }}</span>
                <button
                  type="button"
                  class="ml-0.5 text-muted-foreground hover:text-destructive"
                  :aria-label="`移除附件 ${attachment.title}`"
                  @click="removeAttachment(index)"
                >
                  <X class="size-3" />
                </button>
              </span>
              <span v-if="uploadingCount" class="inline-flex items-center gap-1 text-[10px] text-muted-foreground">
                <Loader2 class="size-3 animate-spin motion-reduce:animate-none" /> 上传中 {{ uploadingCount }}
              </span>
            </div>
            <div
              v-if="attachmentError"
              data-test="chat-attachment-error"
              role="alert"
              class="mt-1 flex items-start justify-between gap-1.5 rounded-md border border-destructive/25 bg-destructive/5 px-2 py-1 text-[10px] leading-4 text-destructive"
            >
              <span class="min-w-0 flex-1 line-clamp-3 break-words" :title="attachmentError">{{
                attachmentError
              }}</span>
              <button
                type="button"
                data-test="chat-attachment-error-dismiss"
                class="shrink-0 rounded p-0.5 text-destructive/80 transition-colors hover:bg-destructive/10 hover:text-destructive"
                aria-label="关闭附件错误提示"
                @click="attachmentError = null"
              >
                <X class="size-3" />
              </button>
            </div>
          </div>

          <textarea
            ref="floatingTextareaRef"
            v-model="draft"
            data-test="chat-input"
            rows="1"
            placeholder="向 VeriPaper 提问或粘贴待核验论断…"
            aria-label="向 VeriPaper 提问"
            class="max-h-28 min-h-[30px] w-full resize-none overflow-y-auto bg-transparent text-[13px] leading-relaxed text-foreground placeholder:text-muted-foreground/80 focus:outline-none"
            @keydown="onFloatingInputKeydown"
            @input="autoResizeFloatingTextarea"
          />

          <div class="mt-2 flex flex-wrap items-center justify-between gap-2">
            <button
              type="button"
              data-test="chat-tools-toggle"
              class="inline-flex items-center gap-1.5 rounded-full px-1 py-0.5 text-[11px] font-medium transition-colors"
              :class="
                store.toolsEnabled
                  ? 'text-sky-600 dark:text-sky-400'
                  : 'text-muted-foreground hover:text-foreground'
              "
              :aria-pressed="store.toolsEnabled"
              :title="
                store.toolsEnabled
                  ? '工具已开启：可查询/建任务，写操作会先请你确认'
                  : '工具已关闭：纯聊天（更快）'
              "
              @click="store.toolsEnabled = !store.toolsEnabled"
            >
              <Sparkles class="size-3.5 shrink-0" aria-hidden="true" />
              <span>综述合成与句级核验 · 工具已{{ store.toolsEnabled ? "开启" : "关闭" }}</span>
            </button>

            <div class="flex shrink-0 items-center gap-1.5">
              <button
                type="button"
                data-test="chat-quick-verify"
                class="inline-flex h-7 items-center rounded-lg border border-slate-200/80 bg-white/70 px-2.5 text-[11px] font-medium text-foreground/90 transition-colors hover:border-sky-400/50 hover:bg-white dark:border-white/12 dark:bg-white/[0.08] dark:hover:bg-white/[0.14]"
                @click="
                  draft = '请核验以下学术论断的真实文献出处与证据强度：\n';
                  nextTick(() => {
                    autoResizeFloatingTextarea();
                    focusActiveInput();
                  });
                "
              >
                核验论断
              </button>
              <button
                type="button"
                data-test="chat-quick-synthesize"
                class="inline-flex h-7 items-center rounded-lg border border-slate-200/80 bg-white/70 px-2.5 text-[11px] font-medium text-foreground/90 transition-colors hover:border-emerald-400/50 hover:bg-white dark:border-white/12 dark:bg-white/[0.08] dark:hover:bg-white/[0.14]"
                @click="
                  draft = '请基于当前研究任务与知识库文献，综合提炼核心共识、主要分歧与尚未验证的研究空白：';
                  nextTick(() => {
                    autoResizeFloatingTextarea();
                    focusActiveInput();
                  });
                "
              >
                综合提炼
              </button>
              <button
                type="button"
                data-test="chat-attach"
                class="inline-flex size-7 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-black/5 hover:text-foreground disabled:opacity-40 dark:hover:bg-white/10"
                :disabled="isStreaming || uploadingCount > 0"
                aria-label="上传文档附件"
                title="上传文档到知识库（也可直接拖进窗口）"
                @click="fileInput?.click()"
              >
                <Paperclip class="size-3.5" />
              </button>
              <button
                v-if="voiceSupported"
                type="button"
                data-test="chat-voice"
                class="inline-flex size-7 items-center justify-center rounded-lg transition-colors disabled:opacity-40"
                :class="
                  listening
                    ? 'text-destructive'
                    : 'text-muted-foreground hover:bg-black/5 hover:text-foreground dark:hover:bg-white/10'
                "
                :disabled="isStreaming"
                :aria-pressed="listening"
                :aria-label="listening ? '停止语音输入' : '语音输入'"
                :title="listening ? '停止语音输入' : '语音输入（本机识别）'"
                @click="toggleVoice"
              >
                <MicOff v-if="listening" class="size-3.5" />
                <Mic v-else class="size-3.5" />
              </button>
              <button
                v-if="isStreaming"
                type="button"
                data-test="chat-stop"
                aria-label="停止生成"
                class="inline-flex size-8 items-center justify-center rounded-full border border-destructive/40 bg-destructive/15 text-destructive transition-colors hover:bg-destructive/25"
                @click="store.stopStream"
              >
                <Square class="size-3.5" />
              </button>
              <button
                v-else
                type="button"
                data-test="chat-send"
                aria-label="发送消息"
                :disabled="isBusy || !draft.trim()"
                class="inline-flex size-8 items-center justify-center rounded-full bg-gradient-to-tr from-[#3B82F6] to-[#6366F1] text-white shadow-[0_4px_12px_rgba(59,130,246,0.45)] transition-all hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-45"
                @click="submit(draft)"
              >
                <Send class="size-3.5 -translate-x-[0.5px] translate-y-[0.5px]" :stroke-width="2" />
              </button>
            </div>
          </div>
        </div>

        <div v-else class="border-t border-border p-2">
          <!-- 当前页面上下文感知胶囊（#147 #1） -->
          <div
            v-if="activeContext"
            data-test="chat-page-context"
            class="mb-1.5 flex items-center justify-between gap-1.5 rounded-md border border-primary/25 bg-primary/6 px-2 py-1 text-[10px] text-primary"
          >
            <span class="min-w-0 flex-1 truncate" :title="activeContext.badgeLabel">
              {{ activeContext.badgeLabel }}
            </span>
            <button
              type="button"
              data-test="chat-page-context-dismiss"
              class="shrink-0 rounded p-0.5 text-primary/80 transition-colors hover:bg-primary/15 hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              aria-label="本次不使用页面上下文"
              title="本次不附带页面上下文"
              @click="dismissedContextKey = activeContext.key"
            >
              <X class="size-3" />
            </button>
          </div>
          <!-- 已选附件 / 上传状态 / 错误（P2） -->
          <div v-if="attachments.length || uploadingCount || attachmentError" class="mb-1.5 px-1">
            <div v-if="attachments.length || uploadingCount" class="flex flex-wrap gap-1">
              <span
                v-for="(attachment, index) in attachments"
                :key="attachment.document_id"
                data-test="chat-attachment-chip"
                class="inline-flex max-w-full items-center gap-1 rounded-md bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground"
                :title="attachment.title"
              >
                <FileText class="size-3 shrink-0" />
                <span class="truncate">{{ attachment.title }}</span>
                <button
                  type="button"
                  class="ml-0.5 text-muted-foreground hover:text-destructive"
                  :aria-label="`移除附件 ${attachment.title}`"
                  @click="removeAttachment(index)"
                >
                  <X class="size-3" />
                </button>
              </span>
              <span v-if="uploadingCount" class="inline-flex items-center gap-1 text-[10px] text-muted-foreground">
                <Loader2 class="size-3 animate-spin motion-reduce:animate-none" /> 上传中 {{ uploadingCount }}
              </span>
            </div>
            <div
              v-if="attachmentError"
              data-test="chat-attachment-error"
              role="alert"
              class="mt-1 flex items-start justify-between gap-1.5 rounded-md border border-destructive/25 bg-destructive/5 px-2 py-1 text-[10px] leading-4 text-destructive"
            >
              <span class="min-w-0 flex-1 line-clamp-3 break-words" :title="attachmentError">{{
                attachmentError
              }}</span>
              <button
                type="button"
                data-test="chat-attachment-error-dismiss"
                class="shrink-0 rounded p-0.5 text-destructive/80 transition-colors hover:bg-destructive/10 hover:text-destructive focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                aria-label="关闭附件错误提示"
                @click="attachmentError = null"
              >
                <X class="size-3" />
              </button>
            </div>
          </div>

          <div class="mb-1 flex items-center gap-1 px-1">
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
              class="inline-flex items-center gap-1 rounded-lg border border-border px-1.5 py-1 text-[10px] text-muted-foreground transition-colors hover:text-foreground disabled:opacity-40"
              :disabled="isStreaming || uploadingCount > 0"
              title="上传文档到知识库（也可直接拖进窗口）"
              @click="fileInput?.click()"
            >
              <Paperclip class="size-3" /> 附件
            </button>
            <button
              type="button"
              data-test="chat-tools-toggle"
              class="inline-flex items-center gap-1 rounded-lg border px-1.5 py-1 text-[10px] transition-colors"
              :class="
                store.toolsEnabled
                  ? 'border-primary/50 bg-primary/10 text-primary'
                  : 'border-border text-muted-foreground hover:text-foreground'
              "
              :aria-pressed="store.toolsEnabled"
              :title="
                store.toolsEnabled
                  ? '工具已开启：可查询/建任务，写操作会先请你确认'
                  : '工具已关闭：纯聊天（更快）'
              "
              @click="store.toolsEnabled = !store.toolsEnabled"
            >
              <Wrench class="size-3" /> 工具{{ store.toolsEnabled ? "开" : "关" }}
            </button>
            <button
              v-if="voiceSupported"
              type="button"
              data-test="chat-voice"
              class="inline-flex items-center gap-1 rounded-lg border px-1.5 py-1 text-[10px] transition-colors disabled:opacity-40"
              :class="
                listening
                  ? 'border-destructive text-destructive'
                  : 'border-border text-muted-foreground hover:text-foreground'
              "
              :disabled="isStreaming"
              :aria-pressed="listening"
              :title="listening ? '停止语音输入' : '语音输入（浏览器识别，不上传音频）'"
              @click="toggleVoice"
            >
              <MicOff v-if="listening" class="size-3" />
              <Mic v-else class="size-3" />
              {{ listening ? "停止" : "语音" }}
            </button>
            <button
              type="button"
              data-test="chat-quick-verify"
              class="inline-flex items-center gap-1 rounded-lg border border-border px-1.5 py-1 text-[10px] text-muted-foreground transition-colors hover:border-sky-400/50 hover:text-foreground"
              @click="
                draft = '请核验以下学术论断的真实文献出处与证据强度：\n';
                focusActiveInput();
              "
            >
              核验论断
            </button>
            <button
              type="button"
              data-test="chat-quick-synthesize"
              class="inline-flex items-center gap-1 rounded-lg border border-border px-1.5 py-1 text-[10px] text-muted-foreground transition-colors hover:border-emerald-400/50 hover:text-foreground"
              @click="
                draft = '请基于当前研究任务与知识库文献，综合提炼核心共识、主要分歧与尚未验证的研究空白：';
                focusActiveInput();
              "
            >
              综合提炼
            </button>
            <span v-if="voiceSupported" class="text-[10px] text-muted-foreground">
              语音仅本机识别
            </span>
          </div>

          <BePromptInput
            ref="promptInputRef"
            v-model="draft"
            data-test="chat-input"
            placeholder="说一句话…"
            hint="Enter 发送 · Shift+Enter 换行"
            min-height="4rem"
            :submit-on-enter="true"
            :submitting="isBusy"
            @submit="submit"
          />
          <div class="mt-1.5 flex items-center justify-between px-1">
            <span
              data-test="chat-footer-model"
              class="font-mono text-[10px] tabular-nums text-muted-foreground"
            >
              {{ store.detail?.message_count ?? 0 }} 条 · {{ lastAssistantModel || "平台模型" }}
            </span>
            <button
              v-if="isStreaming"
              type="button"
              data-test="chat-stop"
              class="inline-flex items-center gap-1 rounded-lg border border-border px-2 py-1 text-[11px] text-muted-foreground transition-colors hover:text-foreground"
              @click="store.stopStream"
            >
              <Square class="size-3" /> 停止
            </button>
          </div>
        </div>
        </div>
      </Motion>
    </AnimatePresence>
  </Teleport>
</template>
