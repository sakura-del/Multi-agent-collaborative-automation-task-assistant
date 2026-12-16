<script setup lang="ts">
import { computed, inject, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { routerKey } from "vue-router";
import {
    ArrowLeft,
    ArrowRight,
    Check,
    ChevronDown,
    FileCode2,
    FileText,
    Loader2,
    Plus,
    Sparkles,
    Upload,
    X,
} from "lucide-vue-next";
import { useReducedMotion } from "motion-v";

import AnimatedCollapse from "@/components/common/AnimatedCollapse.vue";
import ErrorBanner from "@/components/common/ErrorBanner.vue";
import CommandHubTileIcon from "@/components/tasks/CommandHubTileIcon.vue";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { toastError, toastInfo, toastSuccess, toastWarning } from "@/lib/toast";
import { knowledgeApi } from "@/api/knowledge";
import { defaultTitleFromFile } from "@/utils/file-drop";
import {
    clearTaskDraft,
    draftFingerprint,
    fromCloudDraftPayload,
    isDraftEmpty,
    loadTaskDraft,
    saveTaskDraft,
    taskDraftStorageKey,
    toCloudDraftPayload,
    type TaskCreateDraft,
    type TaskCreateDraftValues,
} from "@/lib/task-draft";
import { getBillingUsage } from "@/api/billing";
import { listCitationStyles } from "@/api/citation-styles";
import { listDataSourceCredentials } from "@/api/data-source-credentials";
import { suggestKeywords, type KeywordSuggestion } from "@/api/intent";
import { listLLMCredentials } from "@/api/llm-credentials";
import { getLibrarySummary } from "@/api/reference-library";
import { taskApi, type TaskDraftOut } from "@/api/tasks";
import {
    DEFAULT_WORKFLOW_PRESET,
    WORKFLOW_PRESETS,
    getWorkflowPreset,
} from "@/config/workflow-presets";
import type {
    CitationStyleSource,
    LLMCredentialInfo,
    SnowballDirection,
    TaskCreate,
    WorkflowPreset,
} from "@/api/types";

// 创建表单：只做校验与 payload 组装，提交动作由父组件负责（保持可测）
const props = withDefaults(
    defineProps<{
        pending?: boolean;
        error?: string | null;
        /** Issue #165：额度耗尽/平台模型不可用时，在错误横幅下给出「我的模型（BYOK）」入口 */
        showByokHint?: boolean;
        documents?: Array<{ id: string; title: string }>;
        // 草稿按用户隔离（localStorage 命名空间）；父组件传 auth.user?.id，
        // 未登录/单测未注入时为 undefined → 落 anonymous 命名空间
        draftUserId?: string | null;
        // Phase 2：从任务结果页「生成开题报告」跳转时，父组件从路由 query 注入；
        // 无 query 时为 undefined，表单行为与原来完全一致。
        initialPreset?: string | null;
        initialSourceTaskId?: string | null;
        initialTopic?: string | null;
        // Issue #85：从任务结果页的选题构思卡片跳转时带入的开题思路
        initialIdeaSummary?: string | null;
        /** 从知识库勾选跳转带入的预选文档 ID 列表 */
        initialDocumentIds?: string[];
        /** 从引用库/导入页跳转带入「使用我的引用库」 */
        initialUseReferenceLibrary?: boolean;
        /** 是否在左岛右上角展示「← 返回指挥台」返回按钮 */
        showCloseButton?: boolean;
    }>(),
    {
        pending: false,
        error: null,
        showByokHint: false,
        documents: () => [],
        initialDocumentIds: () => [],
        initialUseReferenceLibrary: false,
        showCloseButton: false,
    },
);

const emit = defineEmits<{
    submit: [payload: TaskCreate];
    dismissError: [];
    close: [];
    openTranslation: [];
    uploadedDocument: [];
}>();

const TOPIC_MIN = 5;
const TOPIC_MAX = 200;
const KEYWORD_MAX = 10;
const DOC_MIN = 1;
const DOC_MAX = 50;

// 检索文献源（Issue #67）：万方中文源需用户自带 App Key（BYOK），
// 其余免费源无 Key 也可用。不勾选 = 由后端按语言与万方 Key 自动决定。
interface SourceOption {
    value: string;
    label: string;
    hint: string;
    requiresWanfangKey?: boolean;
}

const SOURCE_OPTIONS: SourceOption[] = [
    {
        value: "wanfang",
        label: "万方中文",
        hint: "中文期刊 / 学位论文 / 会议（需自带万方 Key；每次检索约 ¥0.01，单任务最多 5 次）",
        requiresWanfangKey: true,
    },
    { value: "openalex", label: "OpenAlex", hint: "免费开放学术元数据" },
    { value: "arxiv", label: "arXiv", hint: "预印本（免费）" },
    { value: "pubmed", label: "PubMed", hint: "生物医学文献（免费）" },
    { value: "semantic_scholar", label: "Semantic Scholar", hint: "免费开放学术元数据" },
];

const STUDIO_SOURCE_CARDS = [
    { value: "arxiv", label: "arXiv", meta: "预印本与前沿全文" },
    { value: "pubmed", label: "PubMed", meta: "生物医学与临床库" },
    { value: "openalex", label: "OpenAlex", meta: "开放学术元数据图谱" },
    { value: "semantic_scholar", label: "Semantic Scholar", meta: "高影响语义全文索引" },
] as const;

const STUDIO_PIPELINE_PREVIEW = [
    { id: "claim", label: "论点抽取", badge: "活跃", toneClass: "bg-emerald-500/12 text-emerald-700 dark:text-emerald-300" },
    { id: "citation", label: "引文核验", badge: "就绪", toneClass: "bg-sky-500/12 text-sky-700 dark:text-sky-300" },
    { id: "bias", label: "偏倚与冲突检测", badge: "就绪", toneClass: "bg-amber-500/14 text-amber-800 dark:text-amber-300" },
    { id: "synthesis", label: "综述编织", badge: "就绪", toneClass: "bg-violet-500/12 text-violet-700 dark:text-violet-300" },
] as const;

const LAYOUT_TEMPLATE_OPTIONS = [
    { value: "gbt7714_cn_standard", label: "GB/T 7714-2025 · 高校标准学术 .docx 模板" },
    { value: "thesis_proposal_cn", label: "开题报告规范 · 含技术路线图与三线表母版" },
    { value: "latex_overleaf", label: "Overleaf LaTeX · IEEE / ACL 双栏工程包" },
] as const;

interface StyleOption {
    style_id: string;
    title: string;
    source: CitationStyleSource;
}

// 列表接口不可用时的内置降级项：表单必须始终可用（Issue #4 M2 §1.5）
const BUILT_IN_STYLES: StyleOption[] = [
    { style_id: "gbt7714", title: "GB/T 7714", source: "preset" },
    { style_id: "apa", title: "APA", source: "preset" },
];

const workflowPreset = ref<WorkflowPreset>(DEFAULT_WORKFLOW_PRESET);
const activePreset = computed(() => getWorkflowPreset(workflowPreset.value));
const isVerifyCitations = computed(
    () => workflowPreset.value === "verify_citations",
);
const isCitationSnowballing = computed(
    () => workflowPreset.value === "citation_snowballing",
);
// 开题报告衍生来源（Phase 2）：只有从已完成综述跳转时才非空，让后端继承研究空白与基线。
const sourceTaskId = ref<string | null>(
    props.initialSourceTaskId?.trim() ? props.initialSourceTaskId.trim() : null,
);
// Issue #85：选题构思卡片带入的开题思路（只读展示 + 随任务创建透传后端）
const ideaSummary = ref<string | null>(
    props.initialIdeaSummary?.trim() ? props.initialIdeaSummary.trim().slice(0, 2000) : null,
);
const ideaScopeText = ref<string>(ideaSummary.value ?? "");
// Issue #87 主线 B：综述写作组织模式（默认主题式；三段式=共识—分歧—开放问题）
const synthesisStyle = ref<"thematic" | "consensus_debate">("thematic");

const topic = ref("");
const draftText = ref("");
const seedDois = ref<string[]>([]);
const seedDraft = ref("");
const snowballDirection = ref<SnowballDirection>("both");
const SEED_MAX = 5;
const keywords = ref<string[]>([]);
const keywordDraft = ref("");
const maxDocuments = ref(activePreset.value.defaults.maxDocuments);
const dateFrom = ref("");
const dateTo = ref("");
const language = ref<"zh" | "en">("zh");
// null = 列表未加载成功 → 渲染内置两项（降级）；非 null = 渲染动态下拉
const styleOptions = ref<StyleOption[] | null>(null);
const citationStyle = ref("gbt7714");
const offlineDataset = ref(false);
// 引用库作为文献源（2026-10-26 引用库计划）：默认关，开启后完全不外呼检索
// null 表示摘要请求仍在加载中，避免数据尚未返回前误报「0 篇 / 引用库为空」
const useReferenceLibrary = ref(false);
const libraryCount = ref<number | null>(null);
// 检索源选择（Issue #67）：空数组 = 交给后端自动决定；万方芯片依赖用户已配置 App Key
const selectedSources = ref<string[]>([]);
const hasWanfangKey = ref(false);
// 引用核验默认关闭：与全局默认一致，避免用户无感知地引入外呼延迟（Issue #3 遗留项）
const verifyReferences = ref(activePreset.value.defaults.verifyReferences);
// 自动获取全文（全文获取 Phase B）：默认开——开放获取抓取是证据强度的主要提升手段；
// 离线语料 / 引用库 / 自主收集文献任务完全不外呼，由 fullTextDisabled 禁用并给出原因。
const fullText = ref(true);
// 自主收集文献（2026-11-30 语料锁定计划 §3.1）：创建后任务停在 waiting_human，
// 用户在任务详情页先挑选文献并回传 PDF、确认语料后才开始规划；此时不自动外呼检索。
const manualCollect = ref(false);
const fullTextDisabled = computed(
    () => offlineDataset.value || useReferenceLibrary.value || manualCollect.value,
);

function selectPreset(presetId: WorkflowPreset) {
    workflowPreset.value = presetId;
    const preset = getWorkflowPreset(presetId);
    maxDocuments.value = preset.defaults.maxDocuments;
    verifyReferences.value = preset.defaults.verifyReferences;
}
const selectedDocuments = ref<string[]>([]);
const documentsExpanded = ref(false);
const documentSearch = ref("");
const filteredDocuments = computed(() => {
    const q = documentSearch.value.trim().toLowerCase();
    if (!q) return props.documents;
    return props.documents.filter((doc) => doc.title.toLowerCase().includes(q));
});
const sourceModeLabel = computed(() => {
    if (manualCollect.value) return "自主收集上传 PDF（停在导入/传 PDF 步骤，不自动检索）";
    if (useReferenceLibrary.value) return "我的引用库（仅使用已导入题录，不外呼检索）";
    if (offlineDataset.value) return "离线演示语料（冻结 10 篇演示数据）";
    return "在线自动检索（默认 · 按主题检索外部文献库）";
});
watch(
    () => selectedDocuments.value.length,
    (len, prev) => {
        if (len > 0 && prev === 0) {
            documentsExpanded.value = true;
        }
    },
    { immediate: true },
);
const validationMessages = ref<string[]>([]);
const validationErrorFields = ref<Set<string>>(new Set());
// Issue #78 #4：校验/提交错误横幅移到表单顶部，这里持有引用以便滚动到可见位置。
const formBannerRef = ref<HTMLElement | null>(null);
const advancedOpen = ref(false);
const reduced = useReducedMotion();
const optionalRouter = inject(routerKey, null);

const ERROR_RING_CLASS =
    "border-destructive ring-2 ring-destructive/20 transition-[border-color,box-shadow] duration-150";

/** 安全导航：无 Vue Router 实例的单测环境下退回浏览器原生跳转 */
function goTo(path: string) {
    if (optionalRouter) {
        void optionalRouter.push(path);
    } else {
        window.location.assign(path);
    }
}

// 套餐对平台模型单次文献篇数的上限（默认 50，免费版从 /billing/usage 读取为 15）
const platformDocLimit = ref(DOC_MAX);
const effectiveDocMax = computed(() =>
    modelSource.value === "platform" ? platformDocLimit.value : DOC_MAX,
);
const maxDocPresets = computed(() => {
    const cap = effectiveDocMax.value;
    if (cap < 20) {
        return [5, 10, cap].filter((n, idx, arr) => n <= cap && arr.indexOf(n) === idx);
    }
    return [5, 10, 20];
});

// BYOK（Issue #15）：显式二选一——「平台模型」还是「自带模型」。
// 2026-11-17 用户要求：选择必须摆在明面上，不能藏在下拉第一项里。
// 列表失败静默降级为「只有平台模型」——建任务不能被模型列表拖垮。
const credentials = ref<LLMCredentialInfo[]>([]);
const modelSource = ref<"platform" | "byok">("platform");
const selectedCredential = ref("");

/** 可选的自带模型：只列 active 的；停用/校验失败的选了必失败。 */
const usableCredentials = computed(() =>
    credentials.value.filter((item) => item.status === "active"),
);
const selectedCredentialInfo = computed(
    () =>
        usableCredentials.value.find(
            (item) => item.credential_id === selectedCredential.value,
        ) ?? null,
);

// ===== 草稿保留（2026-11-26 用户反馈：去导入文献再回来，填好的内容全丢了）=====
// 表单挂在 AnimatedCollapse 里且未 keepMounted：收起表单、点「前往导入文献」、
// 甚至误刷新都会把已填内容连同组件一起丢掉。这里按用户命名空间落 localStorage，
// 恢复后「自动展开表单」由父组件（TaskListView）负责，避免表单直接操作父状态。
const restoredFromDraft = ref(false);
const draftDirty = ref(false);

/** 当前表单快照（白名单字段，与 task-draft 的 sanitize 对齐） */
function draftValues(): TaskCreateDraftValues {
    return {
        workflowPreset: workflowPreset.value,
        topic: topic.value,
        draftText: draftText.value,
        seedDois: [...seedDois.value],
        seedDraft: seedDraft.value,
        snowballDirection: snowballDirection.value,
        keywords: [...keywords.value],
        keywordDraft: keywordDraft.value,
        maxDocuments: maxDocuments.value,
        dateFrom: dateFrom.value,
        dateTo: dateTo.value,
        language: language.value,
        citationStyle: citationStyle.value,
        offlineDataset: offlineDataset.value,
        useReferenceLibrary: useReferenceLibrary.value,
        manualCollect: manualCollect.value,
        fullText: fullText.value,
        verifyReferences: verifyReferences.value,
        synthesisStyle: synthesisStyle.value,
        modelSource: modelSource.value,
        selectedCredential: selectedCredential.value,
        selectedDocuments: [...selectedDocuments.value],
        literatureSources: [...selectedSources.value],
    };
}

/** 把草稿写回表单；越界/非法值直接忽略，保持表单自身默认值 */ 
function applyDraft(values: TaskCreateDraftValues) {
    const presetIds = WORKFLOW_PRESETS.map((preset) => preset.id);
    if (presetIds.includes(values.workflowPreset as WorkflowPreset)) {
        workflowPreset.value = values.workflowPreset as WorkflowPreset;
    }
    topic.value = values.topic;
    draftText.value = values.draftText;
    seedDois.value = values.seedDois.slice(0, SEED_MAX);
    seedDraft.value = values.seedDraft;
    if (
        values.snowballDirection === "both" ||
        values.snowballDirection === "backward" ||
        values.snowballDirection === "forward"
    ) {
        snowballDirection.value = values.snowballDirection;
    }
    keywords.value = values.keywords;
    keywordDraft.value = values.keywordDraft;
    const documents = Number(values.maxDocuments);
    if (Number.isFinite(documents) && documents >= DOC_MIN) {
        maxDocuments.value = documents;
    }
    dateFrom.value = values.dateFrom;
    dateTo.value = values.dateTo;
    if (values.language === "zh" || values.language === "en") {
        language.value = values.language;
    }
    if (values.citationStyle) {
        citationStyle.value = values.citationStyle;
    }
    offlineDataset.value = values.offlineDataset;
    useReferenceLibrary.value = values.useReferenceLibrary;
    manualCollect.value = Boolean(values.manualCollect);
    fullText.value = values.fullText !== false;
    verifyReferences.value = values.verifyReferences;
    synthesisStyle.value =
        values.synthesisStyle === "consensus_debate" ? "consensus_debate" : "thematic";
    if (values.modelSource === "platform" || values.modelSource === "byok") {
        modelSource.value = values.modelSource;
    }
    selectedCredential.value = values.selectedCredential;
    selectedDocuments.value = values.selectedDocuments;
    const knownSourceValues = new Set(SOURCE_OPTIONS.map((option) => option.value));
    selectedSources.value = values.literatureSources.filter((name) =>
        knownSourceValues.has(name),
    );
}

// 挂载即恢复：恢复过程本身不标记 dirty（onMounted 里的接口默认值调整也不会
// 把草稿改成「用户没写过」的内容）。
const CLOUD_SYNC_DEBOUNCE_MS = 1500;
const DISCARD_UNDO_MS = 5000;
const restoredSource = ref<"local" | "cloud">("local");
const syncedRevision = ref<number>(0);
const lastSyncedFingerprint = ref<string>("");
const draftConflict = ref<TaskDraftOut | null>(null);
const stashedDraft = ref<TaskCreateDraft | null>(null);
let cloudSyncTimer: ReturnType<typeof setTimeout> | null = null;
let pendingDiscardTimer: ReturnType<typeof setTimeout> | null = null;
let discardedSnapshot: {
    values: TaskCreateDraftValues;
    restoredFromDraft: boolean;
    restoredSource: "local" | "cloud";
    syncedRevision: number;
    lastSyncedFingerprint: string;
} | null = null;
let formUnmounted = false;
let cloudSyncInFlight = false;
let draftEpoch = 0;

// 外部显式跳转意图（如「以此选题生成开题报告」）：不得与本地旧草稿参数缝合。
const hasExternalIntent = Boolean(
    props.initialPreset?.trim() ||
    props.initialSourceTaskId?.trim() ||
    props.initialIdeaSummary?.trim(),
);

const initialDraft = loadTaskDraft(props.draftUserId);
if (initialDraft && !hasExternalIntent) {
    applyDraft(initialDraft.values);
    restoredFromDraft.value = true;
    restoredSource.value = "local";
    syncedRevision.value = initialDraft.syncedRevision;
    if (!initialDraft.dirty) {
        lastSyncedFingerprint.value = draftFingerprint(initialDraft.values);
    }
} else {
    if (initialDraft && hasExternalIntent) {
        stashedDraft.value = initialDraft;
    }
    if (props.initialPreset) {
        const presetIds = WORKFLOW_PRESETS.map((preset) => preset.id);
        if (presetIds.includes(props.initialPreset as WorkflowPreset)) {
            selectPreset(props.initialPreset as WorkflowPreset);
        }
    }
    const initialTopicValue = (props.initialTopic ?? "").trim();
    if (initialTopicValue && !topic.value.trim()) {
        topic.value = initialTopicValue.slice(0, TOPIC_MAX);
    }
}

function stopCloudSyncTimer() {
    if (cloudSyncTimer !== null) {
        clearTimeout(cloudSyncTimer);
        cloudSyncTimer = null;
    }
}

function extractDraftConflict(err: unknown): TaskDraftOut | null {
    if (!err || typeof err !== "object") return null;
    const apiErr = err as {
        code?: string;
        details?: { cloud?: TaskDraftOut };
        response?: { status?: number; data?: { detail?: { code?: string; cloud?: TaskDraftOut } } };
    };
    if (apiErr.code === "DRAFT_CONFLICT" && apiErr.details?.cloud) {
        return apiErr.details.cloud;
    }
    const detail = apiErr.response?.data?.detail;
    if (detail?.code === "DRAFT_CONFLICT" && detail.cloud) {
        return detail.cloud;
    }
    return null;
}

async function safeGetCloudDraft(): Promise<TaskDraftOut | null> {
    if (!props.draftUserId) return null;
    try {
        return (await taskApi.getDraft()) ?? null;
    } catch {
        return null;
    }
}

async function safeDeleteCloudDraft(): Promise<void> {
    if (!props.draftUserId) return;
    try {
        await taskApi.deleteDraft();
    } catch {
        /* 断网或无后端草稿接口时不阻断前端表单 */
    }
}

/** 根据当前传入的知识库文档列表，静默移除已失效（被删除）的文档 ID。 */
function pruneStaleDocuments(docs: Array<{ id: string }>) {
    if (!docs.length || !selectedDocuments.value.length) return;
    const validIds = new Set(docs.map((item) => item.id));
    const filtered = selectedDocuments.value.filter((id) => validIds.has(id));
    if (filtered.length !== selectedDocuments.value.length) {
        selectedDocuments.value = filtered;
    }
}

watch(
    () => props.documents,
    (docs) => pruneStaleDocuments(docs),
    { immediate: true },
);

function applyInitialSources() {
    if (props.initialDocumentIds.length) {
        const merged = new Set([...selectedDocuments.value, ...props.initialDocumentIds]);
        selectedDocuments.value = [...merged];
    }
    if (props.initialUseReferenceLibrary) {
        offlineDataset.value = false;
        manualCollect.value = false;
        useReferenceLibrary.value = true;
    }
}

applyInitialSources();

watch(
    () => [props.initialDocumentIds, props.initialUseReferenceLibrary] as const,
    () => applyInitialSources(),
    { deep: true },
);

/** 将表单现状异步推送至云端（指纹去重 + 乐观锁 + 空草稿即删）。 */
async function flushCloudSync(options: { force?: boolean; expectedEpoch?: number } = {}) {
    const epoch = options.expectedEpoch ?? draftEpoch;
    if (!props.draftUserId || formUnmounted || cloudSyncInFlight || epoch !== draftEpoch) return;
    const currentValues = draftValues();
    if (isDraftEmpty(currentValues)) {
        if (syncedRevision.value > 0) {
            clearTaskDraft(props.draftUserId);
            await safeDeleteCloudDraft();
            if (formUnmounted || epoch !== draftEpoch) return;
            syncedRevision.value = 0;
            draftDirty.value = false;
            restoredFromDraft.value = false;
            lastSyncedFingerprint.value = "";
        }
        return;
    }

    const fp = draftFingerprint(currentValues);
    if (!options.force && fp === lastSyncedFingerprint.value && !draftDirty.value) {
        return;
    }

    cloudSyncInFlight = true;
    try {
        const baseRev = options.force
            ? null
            : syncedRevision.value > 0
              ? syncedRevision.value
              : null;
        const saved = await taskApi.saveDraft(toCloudDraftPayload(currentValues), baseRev);
        if (formUnmounted || !saved || epoch !== draftEpoch) return;
        syncedRevision.value = saved.revision;
        draftDirty.value = false;
        draftConflict.value = null;
        lastSyncedFingerprint.value = fp;
        saveTaskDraft(props.draftUserId, currentValues, {
            syncedRevision: saved.revision,
            dirty: false,
        });
    } catch (err) {
        if (epoch !== draftEpoch) return;
        const conflict = extractDraftConflict(err);
        if (conflict) {
            draftConflict.value = conflict;
        }
    } finally {
        cloudSyncInFlight = false;
    }
}

function scheduleCloudSync() {
    if (!props.draftUserId || draftConflict.value) return;
    stopCloudSyncTimer();
    cloudSyncTimer = setTimeout(() => {
        cloudSyncTimer = null;
        void flushCloudSync();
    }, CLOUD_SYNC_DEBOUNCE_MS);
}

/** 只有真实交互才算「有草稿」：避免打开表单就被保存一份空草稿 */
function markDraftDirty(event?: Event) {
    // 草稿管理条（暂存提示/跨设备冲突/恢复提示）及清除按钮本身的点击不算编辑表单内容，
    // 否则捕获阶段会先清空 stashedDraft 或提前 flush 待决删除，导致「恢复旧草稿」失效
    if (
        event?.target instanceof Element &&
        event.target.closest(
            '[data-test="draft-stashed-notice"], [data-test="draft-conflict-banner"], [data-test="draft-restored"], [data-test="draft-discard"]',
        )
    ) {
        return;
    }
    flushPendingDiscardIfAny();
    stashedDraft.value = null;
    draftDirty.value = true;
}

/** 恢复被外部跳转暂存的本地旧草稿，同时清掉新意图注入的继承上下文，避免参数缝合。 */
function restoreStashedDraft() {
    if (!stashedDraft.value) return;
    const saved = stashedDraft.value;
    stashedDraft.value = null;
    sourceTaskId.value = null;
    ideaSummary.value = null;
    ideaScopeText.value = "";
    applyDraft(saved.values);
    restoredFromDraft.value = true;
    restoredSource.value = "local";
    syncedRevision.value = saved.syncedRevision;
    lastSyncedFingerprint.value = saved.dirty ? "" : draftFingerprint(saved.values);
    draftDirty.value = saved.dirty;
    toastInfo("已恢复上次未提交的草稿");
}

function persistDraft() {
    if (!draftDirty.value) return;
    const current = draftValues();
    saveTaskDraft(props.draftUserId, current, {
        syncedRevision: syncedRevision.value,
        dirty: true,
    });
    scheduleCloudSync();
}

watch(() => draftValues(), persistDraft);

/** 若参考元数据已先返回，对恢复后的草稿执行失效引用与源清洗。 */
function reconcileRestoredReferences() {
    pruneStaleDocuments(props.documents);
    if (libraryCount.value === 0 && useReferenceLibrary.value) {
        useReferenceLibrary.value = false;
    }
    if (credentials.value.length > 0 && modelSource.value === "byok") {
        const activeIds = new Set(
            credentials.value
                .filter((item) => item.status === "active")
                .map((item) => item.credential_id),
        );
        if (!activeIds.has(selectedCredential.value)) {
            modelSource.value = "platform";
            selectedCredential.value = "";
        }
    }
    if (!hasWanfangKey.value && selectedSources.value.includes("wanfang")) {
        selectedSources.value = selectedSources.value.filter((name) => name !== "wanfang");
    }
}

/** 冲突或云端更新时，将云端草稿落回表单并对齐 syncedRevision。 */
function applyCloudSnapshot(cloud: TaskDraftOut, showRestoredBanner = true) {
    stopCloudSyncTimer();
    draftDirty.value = false;
    const nextValues = fromCloudDraftPayload(cloud.payload ?? {});
    applyDraft(nextValues);
    reconcileRestoredReferences();
    syncedRevision.value = cloud.revision;
    draftConflict.value = null;
    restoredSource.value = "cloud";
    restoredFromDraft.value = showRestoredBanner;
    const applied = draftValues();
    lastSyncedFingerprint.value = draftFingerprint(applied);
    saveTaskDraft(props.draftUserId, applied, {
        syncedRevision: cloud.revision,
        dirty: false,
    });
}

function resolveConflictUseCloud() {
    if (!draftConflict.value) return;
    applyCloudSnapshot(draftConflict.value, true);
    toastInfo("已载入云端草稿版本");
}

async function resolveConflictUseLocal() {
    draftConflict.value = null;
    draftDirty.value = true;
    await flushCloudSync({ force: true });
}

function handleVisibilityChange() {
    if (document.visibilityState === "hidden" && draftDirty.value && props.draftUserId) {
        stopCloudSyncTimer();
        void flushCloudSync();
    }
}

function handleWindowStorage(event: StorageEvent) {
    if (!props.draftUserId || event.key !== taskDraftStorageKey(props.draftUserId)) return;
    if (event.newValue === null) {
        stopCloudSyncTimer();
        draftDirty.value = false;
        restoredFromDraft.value = false;
        draftConflict.value = null;
        syncedRevision.value = 0;
        lastSyncedFingerprint.value = "";
        resetToDefaults();
        return;
    }
    const latest = loadTaskDraft(props.draftUserId);
    if (latest && !draftDirty.value) {
        applyDraft(latest.values);
        syncedRevision.value = latest.syncedRevision;
        if (!latest.dirty) {
            lastSyncedFingerprint.value = draftFingerprint(latest.values);
        }
    }
}

/** 去导入文献前先落盘：导入页没有返回入口时用户至少不会丢内容 */
function goToImport() {
    draftDirty.value = true;
    persistDraft();
    goTo("/references/import");
}

/** 切换检索源；万方无 Key 时不可选（按钮已禁用，这里兜底防程序化选中） */
function toggleSource(value: string) {
    const option = SOURCE_OPTIONS.find((item) => item.value === value);
    if (!option) return;
    if (option.requiresWanfangKey && !hasWanfangKey.value) {
        toastInfo("万方中文源需要先在「我的模型」设置页填写万方 App Key");
        return;
    }
    selectedSources.value = selectedSources.value.includes(value)
        ? selectedSources.value.filter((name) => name !== value)
        : [...selectedSources.value, value];
}

/** 回到表单初始状态（不含接口派生值：styleOptions/libraryCount 等） */
function resetToDefaults() {
    workflowPreset.value = DEFAULT_WORKFLOW_PRESET;
    topic.value = "";
    draftText.value = "";
    seedDois.value = [];
    seedDraft.value = "";
    snowballDirection.value = "both";
    keywords.value = [];
    keywordDraft.value = "";
    maxDocuments.value = activePreset.value.defaults.maxDocuments;
    dateFrom.value = "";
    dateTo.value = "";
    language.value = "zh";
    citationStyle.value = "gbt7714";
    offlineDataset.value = false;
    useReferenceLibrary.value = false;
    manualCollect.value = false;
    verifyReferences.value = activePreset.value.defaults.verifyReferences;
    fullText.value = true;
    selectedDocuments.value = [];
    selectedSources.value = [];
    modelSource.value = "platform";
    selectedCredential.value = "";
    validationMessages.value = [];
    validationErrorFields.value = new Set();
}

function flushPendingDiscardIfAny() {
    if (pendingDiscardTimer !== null) {
        clearTimeout(pendingDiscardTimer);
        pendingDiscardTimer = null;
        discardedSnapshot = null;
        void safeDeleteCloudDraft();
    }
}

function undoDiscardDraft() {
    if (!discardedSnapshot) return;
    if (pendingDiscardTimer !== null) {
        clearTimeout(pendingDiscardTimer);
        pendingDiscardTimer = null;
    }
    const snap = discardedSnapshot;
    discardedSnapshot = null;
    draftEpoch += 1;
    applyDraft(snap.values);
    restoredFromDraft.value = snap.restoredFromDraft;
    restoredSource.value = snap.restoredSource;
    syncedRevision.value = snap.syncedRevision;
    lastSyncedFingerprint.value = snap.lastSyncedFingerprint;
    draftDirty.value = true;
    saveTaskDraft(props.draftUserId, snap.values, {
        syncedRevision: snap.syncedRevision,
        dirty: true,
    });
    scheduleCloudSync();
    toastInfo("已撤回，草稿内容已恢复");
}

/** 放弃草稿：先清表单与本地缓存，延迟 5 秒执行云端删除并提供一键撤回 */
function discardDraft() {
    if (pendingDiscardTimer !== null) {
        clearTimeout(pendingDiscardTimer);
        pendingDiscardTimer = null;
    }
    discardedSnapshot = {
        values: draftValues(),
        restoredFromDraft: restoredFromDraft.value,
        restoredSource: restoredSource.value,
        syncedRevision: syncedRevision.value,
        lastSyncedFingerprint: lastSyncedFingerprint.value,
    };
    draftEpoch += 1;
    stopCloudSyncTimer();
    draftDirty.value = false;
    restoredFromDraft.value = false;
    restoredSource.value = "local";
    draftConflict.value = null;
    syncedRevision.value = 0;
    lastSyncedFingerprint.value = "";
    clearTaskDraft(props.draftUserId);
    resetToDefaults();
    pendingDiscardTimer = setTimeout(() => {
        pendingDiscardTimer = null;
        discardedSnapshot = null;
        void safeDeleteCloudDraft();
    }, DISCARD_UNDO_MS);
    toastInfo("草稿已清除", {
        duration: DISCARD_UNDO_MS,
        action: {
            label: "撤回",
            onClick: undoDiscardDraft,
        },
    });
}

/** 提交成功后由父组件调用：清掉已提交的草稿，避免下次进来回填旧内容 */
function clearDraft() {
    if (pendingDiscardTimer !== null) {
        clearTimeout(pendingDiscardTimer);
        pendingDiscardTimer = null;
        discardedSnapshot = null;
    }
    draftEpoch += 1;
    stopCloudSyncTimer();
    draftDirty.value = false;
    restoredFromDraft.value = false;
    restoredSource.value = "local";
    draftConflict.value = null;
    syncedRevision.value = 0;
    lastSyncedFingerprint.value = "";
    clearTaskDraft(props.draftUserId);
}

defineExpose({ clearDraft });

const canSubmit = computed(() => !props.pending);

const layoutTemplatePreset = ref<(typeof LAYOUT_TEMPLATE_OPTIONS)[number]["value"]>("gbt7714_cn_standard");
const draftSavedRecently = ref(false);
let draftSavedTimer: ReturnType<typeof setTimeout> | null = null;
const studioDropInputRef = ref<HTMLInputElement | null>(null);
const studioDragging = ref(false);
const studioUploading = ref(false);

const previewDocuments = computed(() => {
    const selectedSet = new Set(selectedDocuments.value);
    const chosen = props.documents.filter((doc) => selectedSet.has(doc.id));
    if (chosen.length > 0) return chosen.slice(0, 4);
    return props.documents.slice(0, 3);
});

const remainingPreviewCount = computed(() => {
    const total = selectedDocuments.value.length || props.documents.length;
    return Math.max(0, total - previewDocuments.value.length);
});

function inferDocTag(title: string): string {
    const lower = title.toLowerCase();
    if (lower.endsWith(".bib")) return "BibTeX";
    if (lower.endsWith(".ris")) return "RIS";
    if (lower.endsWith(".net")) return "NoteExpress";
    if (lower.endsWith(".docx")) return "DOCX";
    return "PDF";
}

function isSourceCardChecked(value: string): boolean {
    if (useReferenceLibrary.value || offlineDataset.value || manualCollect.value) return false;
    return selectedSources.value.length === 0 || selectedSources.value.includes(value);
}

async function handleSaveDraftExplicit(): Promise<void> {
    const current = draftValues();
    draftDirty.value = true;
    saveTaskDraft(props.draftUserId, current, {
        syncedRevision: syncedRevision.value,
        dirty: true,
    });
    if (props.draftUserId) {
        await flushCloudSync({ force: true });
    }
    draftSavedRecently.value = true;
    if (draftSavedTimer !== null) clearTimeout(draftSavedTimer);
    draftSavedTimer = setTimeout(() => {
        draftSavedRecently.value = false;
        draftSavedTimer = null;
    }, 2400);
    toastSuccess("已保存研究配置草稿");
}

async function processStudioFiles(fileList: FileList | null | undefined): Promise<void> {
    const files = fileList ? Array.from(fileList) : [];
    if (!files.length || studioUploading.value) return;
    const hasBibOrRis = files.some((f) => /\.(ris|net|bib)$/i.test(f.name));
    if (hasBibOrRis && files.every((f) => /\.(ris|net|bib|txt)$/i.test(f.name))) {
        goToImport();
        return;
    }
    const uploadable = files.filter((f) => /\.(pdf|docx|md|markdown|txt)$/i.test(f.name));
    if (!uploadable.length) {
        toastWarning("请上传 PDF / DOCX / Markdown，或拖拽 .bib / .ris 题录前往导入");
        return;
    }
    studioUploading.value = true;
    try {
        let uploadedCount = 0;
        for (const file of uploadable) {
            const doc = await knowledgeApi.upload(file, defaultTitleFromFile(file), "recursive");
            if (doc?.id && !selectedDocuments.value.includes(doc.id)) {
                selectedDocuments.value = [...selectedDocuments.value, doc.id];
            }
            uploadedCount += 1;
        }
        if (uploadedCount > 0) {
            toastSuccess(`已上传并挂载 ${uploadedCount} 份参考文件`);
            emit("uploadedDocument");
        }
    } catch (err) {
        toastError((err as Error)?.message || "文件上传失败，请稍后重试");
    } finally {
        studioUploading.value = false;
    }
}

function onStudioFileChange(event: Event): void {
    const input = event.target as HTMLInputElement;
    void processStudioFiles(input.files);
    input.value = "";
}

function onStudioDrop(event: DragEvent): void {
    studioDragging.value = false;
    void processStudioFiles(event.dataTransfer?.files);
}

/** 挂载时独立与云端草稿合并，不被其他选项接口阻塞，且通过 epoch 防止清除后复活。 */
async function syncCloudDraftOnMount(mountEpoch: number) {
    if (!props.draftUserId) return;
    const cloud = await safeGetCloudDraft();
    if (formUnmounted || mountEpoch !== draftEpoch) return;

    if (cloud) {
        const cloudValues = fromCloudDraftPayload(cloud.payload ?? {});
        if (!isDraftEmpty(cloudValues)) {
            const localNow = loadTaskDraft(props.draftUserId);
            if (!localNow) {
                applyCloudSnapshot(cloud, true);
                return;
            }
            if (!localNow.dirty && cloud.revision > localNow.syncedRevision) {
                applyCloudSnapshot(cloud, true);
                return;
            }
            if (localNow.dirty && cloud.revision <= localNow.syncedRevision) {
                syncedRevision.value = cloud.revision;
                await flushCloudSync({ expectedEpoch: mountEpoch });
                return;
            }
            if (
                localNow.dirty &&
                cloud.revision > localNow.syncedRevision &&
                draftFingerprint(localNow.values) !== draftFingerprint(cloudValues)
            ) {
                draftConflict.value = cloud;
            }
            return;
        }
    }

    if (initialDraft?.dirty && !isDraftEmpty(initialDraft.values)) {
        await flushCloudSync({ expectedEpoch: mountEpoch });
    }
}

onMounted(async () => {
    document.addEventListener("visibilitychange", handleVisibilityChange);
    window.addEventListener("storage", handleWindowStorage);

    // 云端草稿合并独立并行执行，避免等待样式/额度等较慢接口
    // 若当前由外部选题/开题跳转进入，跳过静默覆盖表单（保留 stashedDraft 提示供用户手动恢复）。
    const mountEpoch = draftEpoch;
    if (!hasExternalIntent) {
        void syncCloudDraftOnMount(mountEpoch);
    }

    // 四个初始化接口彼此独立，并行加载并单独容错：
    // 避免引用样式列表慢或为空时阻塞/跳过引用库条数与自带模型列表（Issue #55）
    const [stylesResult, summaryResult, credentialsResult, usageResult, sourcesResult] =
        await Promise.allSettled([
            listCitationStyles(),
            getLibrarySummary(),
            listLLMCredentials(),
            getBillingUsage(),
            listDataSourceCredentials(),
        ]);

    if (
        usageResult.status === "fulfilled" &&
        typeof usageResult.value?.max_documents_per_task === "number" &&
        usageResult.value.max_documents_per_task >= DOC_MIN
    ) {
        platformDocLimit.value = Math.min(DOC_MAX, usageResult.value.max_documents_per_task);
        if (modelSource.value === "platform" && maxDocuments.value > platformDocLimit.value) {
            maxDocuments.value = platformDocLimit.value;
        }
    }

    if (
        stylesResult.status === "fulfilled" &&
        Array.isArray(stylesResult.value?.styles)
    ) {
        const data = stylesResult.value;
        const options: StyleOption[] = data.styles.map((style) => ({
            style_id: style.style_id,
            title: style.title,
            source: style.source,
        }));
        if (options.length) {
            styleOptions.value = options;
            // 草稿恢复的引用格式优先；只有它已不在当前选项里才退回默认项
            const restoredStyleStillValid =
                restoredFromDraft.value &&
                options.some((option) => option.style_id === citationStyle.value);
            if (!restoredStyleStillValid) {
                const preferred = options.find(
                    (option) => option.style_id === data.default_style_id,
                );
                citationStyle.value = preferred
                    ? preferred.style_id
                    : options[0].style_id;
            }
        }
    } else {
        // 列表不可用时静默降级为内置两项：创建任务不能被引用样式接口拖垮
        styleOptions.value = null;
    }

    // 引用库摘要：只为提示「将有 N 篇可用」，失败不影响表单（局部失败不连坐）
    if (
        summaryResult.status === "fulfilled" &&
        typeof summaryResult.value?.usable_as_source === "number"
    ) {
        libraryCount.value = summaryResult.value.usable_as_source;
        // 草稿里勾了「使用我的引用库」，但引用库其实是空的：禁用态却勾选
        // 会让提交必然失败（reference_library=true 空库），恢复时直接取消
        if (libraryCount.value === 0 && useReferenceLibrary.value) {
            useReferenceLibrary.value = false;
        }
    } else {
        libraryCount.value = 0;
    }

    // 自带模型列表：失败就只剩「平台模型」，同样不阻塞建任务
    if (
        credentialsResult.status === "fulfilled" &&
        Array.isArray(credentialsResult.value)
    ) {
        const list = credentialsResult.value;
        credentials.value = list;
        // 用户把某把凭据标成「默认」，建任务就该显式选中「自带模型」：
        // 否则会静默走平台模型，平台密钥缺失时任务直接卡在规划阶段
        //（实测「Missing credentials」）。草稿恢复时尊重用户当时的选择。
        if (!restoredFromDraft.value && modelSource.value === "platform") {
            const preferred = list.find(
                (item) => item.is_default && item.status === "active",
            );
            if (preferred) {
                modelSource.value = "byok";
                selectedCredential.value = preferred.credential_id;
            }
        }
        // 草稿里选的凭据已失效（被删除/停用）→ 回平台模型，避免提交必失败
        const activeIds = new Set(
            list.filter((item) => item.status === "active").map((item) => item.credential_id),
        );
        if (modelSource.value === "byok" && !activeIds.has(selectedCredential.value)) {
            modelSource.value = "platform";
            selectedCredential.value = "";
        }
    } else {
        credentials.value = [];
    }

    // 万方 BYOK 状态：接口失败一律按「没有 Key」处理（只是少一个可选源，不阻塞建任务）
    if (sourcesResult.status === "fulfilled") {
        const sourceRows = Array.isArray(sourcesResult.value)
            ? sourcesResult.value
            : [];
        const wanfang = sourceRows.find(
            (item) => item.provider === "wanfang",
        );
        hasWanfangKey.value = Boolean(wanfang?.configured);
    } else {
        hasWanfangKey.value = false;
    }
    // 草稿里勾过万方但 Key 已被删除/失效 → 剔除，避免提交一个必然被后端剔除的源
    if (!hasWanfangKey.value && selectedSources.value.includes("wanfang")) {
        selectedSources.value = selectedSources.value.filter((name) => name !== "wanfang");
    }
});

onBeforeUnmount(() => {
    formUnmounted = true;
    stopCloudSyncTimer();
    flushPendingDiscardIfAny();
    if (draftSavedTimer !== null) {
        clearTimeout(draftSavedTimer);
        draftSavedTimer = null;
    }
    if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", handleVisibilityChange);
    }
    if (typeof window !== "undefined") {
        window.removeEventListener("storage", handleWindowStorage);
    }
});

// 勾选「使用我的引用库」时，互斥清空离线演示语料，并同步可用条数（Issue #58 / UX-P1-03）
watch([useReferenceLibrary, libraryCount], ([enabled, count]) => {
    if (enabled) {
        offlineDataset.value = false;
    }
    // 引用库为空时不允许保持勾选（禁用态却勾选 → 提交 reference_library=true 必失败）
    if (enabled && count === 0) {
        useReferenceLibrary.value = false;
        return;
    }
    if (enabled && count !== null && count > 0 && Number(maxDocuments.value) > count) {
        maxDocuments.value = count;
    }
});

// 自主收集文献与「离线演示语料 / 引用库」互斥：勾选后另两者置灰不可用，
// 并关闭自动全文抓取——全文来自用户回传的 PDF，不再外呼检索/抓取。
watch(manualCollect, (enabled) => {
    if (enabled) {
        offlineDataset.value = false;
        useReferenceLibrary.value = false;
        selectedSources.value = [];
        fullText.value = false;
    } else {
        fullText.value = true;
    }
});

// 反向互斥：草稿恢复或程序化勾选离线语料/引用库时，取消自主收集，避免提交矛盾组合。
watch([offlineDataset, useReferenceLibrary], ([offline, library]) => {
    if ((offline || library) && manualCollect.value) {
        manualCollect.value = false;
    }
});

// 切回平台模型时，若篇数超过平台套餐单次上限则自动对齐
watch(modelSource, (source) => {
    if (source === "platform" && Number(maxDocuments.value) > platformDocLimit.value) {
        maxDocuments.value = platformDocLimit.value;
    }
});

/** 失焦时对文献数做安全夹紧，避免打断正在输入或拦截测试边界断言 */
function clampMaxDocuments() {
    const cap = effectiveDocMax.value;
    const raw = Number(maxDocuments.value);
    if (!Number.isFinite(raw)) {
        maxDocuments.value = Math.min(cap, activePreset.value.defaults.maxDocuments);
        toastInfo("文献数已恢复为预设值");
        return;
    }
    const clamped = Math.min(cap, Math.max(DOC_MIN, Math.round(raw)));
    if (clamped !== raw) {
        maxDocuments.value = clamped;
        toastInfo(`文献数已调整至 ${DOC_MIN}–${cap} 之间`);
    }
}

/** 高级设置摘要标签：展示当前非显性默认值 */
const advancedSummary = computed(() => {
    const langLabel = language.value === "zh" ? "中文" : "英文";
    const styleTitle =
        styleOptions.value?.find((item) => item.style_id === citationStyle.value)
            ?.title ??
        BUILT_IN_STYLES.find((item) => item.style_id === citationStyle.value)
            ?.title ??
        citationStyle.value;
    const verifyLabel = verifyReferences.value ? "已开启引用核验" : "未开启引用核验";
    const dateLabel =
        dateFrom.value || dateTo.value
            ? ` · ${dateFrom.value || "不限"} ~ ${dateTo.value || "至今"}`
            : "";
    return `${langLabel} · ${styleTitle} · ${verifyLabel}${dateLabel}`;
});

function isEnterKey(event: KeyboardEvent): boolean {
    return event.key === "Enter" || event.code === "Enter" || event.keyCode === 13;
}

/** 关键词输入框按键处理：按 Enter 只添加标签，绝不触发外层表单隐式提交（Issue #58）。 */
function onKeywordKeydown(event: KeyboardEvent) {
    if (!isEnterKey(event)) return;
    event.preventDefault();
    event.stopPropagation();
    if (event.isComposing) return;
    addKeyword();
}

/** 种子论文输入框按键处理：按 Enter 只添加种子，绝不触发外层表单隐式提交（Issue #58）。 */
function onSeedDoiKeydown(event: KeyboardEvent) {
    if (!isEnterKey(event)) return;
    event.preventDefault();
    event.stopPropagation();
    if (event.isComposing) return;
    addSeedDoi();
}

/**
 * 表单级键盘处理：
 * 1) 支持 `Ctrl/Cmd + Enter` 快捷提交创建任务；
 * 2) 拦截来自关键词/种子输入框的普通 Enter，防止误触整表提交。
 */
function onFormKeydown(event: KeyboardEvent) {
    if (event.isComposing || event.keyCode === 229) return;
    if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && event.key === "Enter") {
        event.preventDefault();
        if (canSubmit.value) {
            void handleSubmit();
        }
        return;
    }
    if (!isEnterKey(event)) return;
    const target = event.target as HTMLElement | null;
    if (target?.id === "task-keyword" || target?.id === "task-seed-doi") {
        event.preventDefault();
    }
}

/** WAI-ARIA radiogroup 方向键切换工作流预设并同步焦点。 */
function onPresetKeydown(event: KeyboardEvent, currentIndex: number) {
    if (event.isComposing || event.keyCode === 229) return;
    const total = WORKFLOW_PRESETS.length;
    if (total === 0) return;
    let nextIndex = -1;
    if (event.key === "ArrowRight" || event.key === "ArrowDown") {
        nextIndex = (currentIndex + 1) % total;
    } else if (event.key === "ArrowLeft" || event.key === "ArrowUp") {
        nextIndex = (currentIndex - 1 + total) % total;
    } else if (event.key === "Home") {
        nextIndex = 0;
    } else if (event.key === "End") {
        nextIndex = total - 1;
    }
    if (nextIndex < 0) return;
    event.preventDefault();
    const targetPreset = WORKFLOW_PRESETS[nextIndex];
    if (!targetPreset) return;
    selectPreset(targetPreset.id);
    const groupEl = (event.currentTarget as HTMLElement | null)?.closest('[role="radiogroup"]');
    const radios = groupEl?.querySelectorAll<HTMLButtonElement>('[role="radio"]');
    radios?.[nextIndex]?.focus?.();
}

/** 将批量输入按常见逗号/分号拆分、去空白并保序去重 */
function splitBatchInput(raw: string): string[] {
    const seen = new Set<string>();
    const items: string[] = [];
    for (const part of raw.split(/[,，;；]+/)) {
        const trimmed = part.trim();
        if (trimmed && !seen.has(trimmed)) {
            seen.add(trimmed);
            items.push(trimmed);
        }
    }
    return items;
}

/** 合并已有条目列表与未失焦草稿拆分结果（保序去重） */
function mergeBatchItems(existing: string[], draft: string): string[] {
    const seen = new Set(existing);
    const next = [...existing];
    for (const part of splitBatchInput(draft)) {
        if (!seen.has(part)) {
            seen.add(part);
            next.push(part);
        }
    }
    return next;
}

function addKeyword() {
    const parts = splitBatchInput(keywordDraft.value);
    if (!parts.length) {
        keywordDraft.value = "";
        return;
    }
    const next = mergeBatchItems(keywords.value, keywordDraft.value);
    keywords.value = next;
    keywordDraft.value = "";
    if (next.length > KEYWORD_MAX) {
        toastWarning(`关键词最多 ${KEYWORD_MAX} 个，请删减超出部分`);
    } else {
        validationErrorFields.value.delete("keyword");
    }
}

function removeKeyword(keyword: string) {
    keywords.value = keywords.value.filter((item) => item !== keyword);
    if (keywords.value.length >= 1 && keywords.value.length <= KEYWORD_MAX) {
        validationErrorFields.value.delete("keyword");
    }
}

const suggestedKeywords = ref<KeywordSuggestion[]>([]);
/** AI 拆出的分面检索式（提交任务时随 payload 下发，后端用于 R2 子维度扩检/知网多档） */
const suggestedSearchQueries = ref<string[]>([]);
const suggestingKeywords = ref(false);
const suggestError = ref<string | null>(null);

const canSuggestKeywords = computed(
    () => topic.value.trim().length >= TOPIC_MIN && !suggestingKeywords.value,
);

function isKeywordSelected(term: string): boolean {
    const key = term.trim().toLowerCase();
    return keywords.value.some((k) => k.trim().toLowerCase() === key);
}

/** 请求 AI 根据主题与语言拆分中英互补学术检索关键词（Issue #70）。 */
async function handleSuggestKeywords(refresh = false) {
    const trimmed = topic.value.trim();
    if (trimmed.length < TOPIC_MIN || suggestingKeywords.value) return;
    suggestingKeywords.value = true;
    suggestError.value = null;
    try {
        const rawExisting = refresh
            ? [...keywords.value, ...suggestedKeywords.value.map((s) => s.term)]
            : [...keywords.value];
        const dedupedExisting: string[] = [];
        const seen = new Set<string>();
        for (const item of rawExisting) {
            const clean = item.trim();
            const key = clean.toLowerCase();
            if (!clean || seen.has(key)) continue;
            seen.add(key);
            dedupedExisting.push(clean);
            if (dedupedExisting.length >= KEYWORD_MAX) break;
        }
        const res = await suggestKeywords({
            topic: trimmed,
            output_language: language.value,
            existing_keywords: dedupedExisting,
            max_keywords: 8,
        });
        suggestedKeywords.value = res.suggestions;
        suggestedSearchQueries.value = (res.search_queries ?? []).filter(
            (item) => typeof item === "string" && item.trim().length > 0,
        );
    } catch (err) {
        suggestError.value =
            (err as Error).message || "AI 拆分失败，请手动输入关键词";
    } finally {
        suggestingKeywords.value = false;
    }
}

function toggleSuggestedKeyword(term: string) {
    if (isKeywordSelected(term)) {
        keywords.value = keywords.value.filter(
            (k) => k.trim().toLowerCase() !== term.trim().toLowerCase(),
        );
        return;
    }
    if (keywords.value.length >= KEYWORD_MAX) {
        suggestError.value = `最多选择 ${KEYWORD_MAX} 个关键词`;
        return;
    }
    suggestError.value = null;
    keywords.value = [...keywords.value, term];
    validationErrorFields.value.delete("keyword");
}

function applyAllSuggestions() {
    const next = [...keywords.value];
    for (const item of suggestedKeywords.value) {
        if (next.length >= KEYWORD_MAX) break;
        if (!next.some((k) => k.trim().toLowerCase() === item.term.toLowerCase())) {
            next.push(item.term);
        }
    }
    suggestError.value = null;
    keywords.value = next;
    if (next.length >= 1 && next.length <= KEYWORD_MAX) {
        validationErrorFields.value.delete("keyword");
    }
}

function addSeedDoi() {
    const parts = splitBatchInput(seedDraft.value);
    if (!parts.length) {
        seedDraft.value = "";
        return;
    }
    const next = [...seedDois.value];
    let truncated = false;
    for (const part of parts) {
        if (next.includes(part)) continue;
        if (next.length >= SEED_MAX) {
            truncated = true;
            break;
        }
        next.push(part);
    }
    seedDois.value = next;
    seedDraft.value = "";
    if (truncated) {
        toastWarning(`种子论文最多 ${SEED_MAX} 篇，已截断超出部分`);
    }
}

function removeSeedDoi(seed: string) {
    seedDois.value = seedDois.value.filter((item) => item !== seed);
}

function toggleDocument(id: string, checked: boolean) {
    selectedDocuments.value = checked
        ? [...new Set([...selectedDocuments.value, id])]
        : selectedDocuments.value.filter((item) => item !== id);
}

const FIELD_SELECTORS: Record<string, string> = {
    topic: '[data-test="topic"]',
    draft: '[data-test="draft-text"]',
    keyword: '[data-test="keyword-input"]',
    seed: '[data-test="seed-doi-input"]',
    maxDocuments: '[data-test="max-documents"]',
    dateRange: '[data-test="date-to"]',
    model: '[data-test="model-select"]',
};

function validate(): { messages: string[]; fields: Set<string>; firstField: string | null } {
    const messages: string[] = [];
    const fields = new Set<string>();
    let firstField: string | null = null;
    const mark = (field: string, message: string) => {
        messages.push(message);
        fields.add(field);
        if (!firstField) firstField = field;
    };

    if (isVerifyCitations.value) {
        const trimmedDraft = draftText.value.trim();
        if (!trimmedDraft && selectedDocuments.value.length === 0) {
            mark("draft", "验证引用模式请粘贴待核验草稿，或至少勾选一篇知识库文档");
        }
        const trimmedTopic = topic.value.trim();
        if (
            trimmedTopic &&
            (trimmedTopic.length < TOPIC_MIN || trimmedTopic.length > TOPIC_MAX)
        ) {
            mark("topic", `主题需为 ${TOPIC_MIN}–${TOPIC_MAX} 个字符`);
        }
        if (selectedDocuments.value.length > DOC_MAX) {
            messages.push(`最多选择 ${DOC_MAX} 篇知识库文档`);
        }
        if (modelSource.value === "byok" && !selectedCredentialInfo.value) {
            mark("model", "已选择自带模型，请从列表中选出一把可用凭据");
        }
        return { messages, fields, firstField };
    }

    const trimmedTopic = topic.value.trim();
    if (trimmedTopic.length < TOPIC_MIN || trimmedTopic.length > TOPIC_MAX) {
        mark("topic", `主题需为 ${TOPIC_MIN}–${TOPIC_MAX} 个字符`);
    }
    const effectiveKeywords = mergeBatchItems(keywords.value, keywordDraft.value);
    const effectiveSeeds = mergeBatchItems(seedDois.value, seedDraft.value);
    if (isCitationSnowballing.value) {
        if (effectiveSeeds.length > SEED_MAX) {
            mark("seed", `种子论文最多 ${SEED_MAX} 篇`);
        }
        if (effectiveKeywords.length < 1 && effectiveSeeds.length < 1) {
            mark("keyword", "关键词或种子论文至少填写 1 项");
        }
    } else if (effectiveKeywords.length < 1 && !sourceTaskId.value) {
        mark("keyword", "关键词至少 1 个");
    }
    if (effectiveKeywords.length > KEYWORD_MAX) {
        mark("keyword", `关键词最多 ${KEYWORD_MAX} 个`);
    }
    const documents = Number(maxDocuments.value);
    const maxAllowed = effectiveDocMax.value;
    if (
        !Number.isFinite(documents) ||
        documents < DOC_MIN ||
        documents > maxAllowed
    ) {
        mark("maxDocuments", `文献数需在 ${DOC_MIN}–${maxAllowed} 之间`);
    }
    if (dateFrom.value && dateTo.value && dateFrom.value > dateTo.value) {
        mark("dateRange", "起始日期不能晚于结束日期");
    }
    if (selectedDocuments.value.length > DOC_MAX) {
        messages.push(`最多选择 ${DOC_MAX} 篇知识库文档`);
    }
    // 显式选了「自带模型」就必须选到具体一把：不让它静默回退平台（违背 BYOK 原则）
    if (modelSource.value === "byok" && !selectedCredentialInfo.value) {
        mark("model", "已选择自带模型，请从列表中选出一把可用凭据");
    }
    return { messages, fields, firstField };
}

function resolveVerifyTopic(): string {
    const manual = topic.value.trim();
    if (manual.length >= TOPIC_MIN) {
        return manual;
    }
    const firstLine = draftText.value
        .trim()
        .split(/\r?\n/)[0]
        ?.replace(/^#+\s*/, "")
        .trim();
    if (firstLine && firstLine.length >= TOPIC_MIN) {
        return firstLine.slice(0, 60);
    }
    return "草稿引用核验任务";
}

async function handleSubmit() {
    if (props.pending) return;
    const result = validate();
    validationMessages.value = result.messages;
    validationErrorFields.value = result.fields;
    if (result.messages.length > 0) {
        if (result.firstField === "dateRange" && !advancedOpen.value) {
            advancedOpen.value = true;
        }
        await nextTick();
        formBannerRef.value?.scrollIntoView?.({
            block: "nearest",
            behavior: reduced.value ? "auto" : "smooth",
        });
        if (result.firstField) {
            const selector = FIELD_SELECTORS[result.firstField];
            const el = selector ? (document.querySelector(selector) as HTMLElement | null) : null;
            if (el) {
                el.scrollIntoView?.({
                    block: "center",
                    behavior: reduced.value ? "auto" : "smooth",
                });
                el.focus?.({ preventScroll: true });
            }
        }
        return;
    }
    if (isVerifyCitations.value) {
        const payload: TaskCreate = {
            topic: resolveVerifyTopic(),
            keywords: ["引用核验"],
            workflow_preset: "verify_citations",
            draft_text: draftText.value.trim() || null,
            document_ids: [...selectedDocuments.value],
            verify_references: true,
            ...(modelSource.value === "byok" && selectedCredentialInfo.value
                ? { llm_credential_id: selectedCredential.value }
                : {}),
        };
        emit("submit", payload);
        return;
    }

    const resolvedIdeaSummary = ideaScopeText.value.trim().slice(0, 2000) || ideaSummary.value;
    const effectiveKeywords = mergeBatchItems(keywords.value, keywordDraft.value);
    const effectiveSeeds = mergeBatchItems(seedDois.value, seedDraft.value).slice(0, SEED_MAX);
    const payload: TaskCreate = {
        topic: topic.value.trim(),
        keywords:
            effectiveKeywords.length > 0
                ? effectiveKeywords
                : effectiveSeeds.slice(0, SEED_MAX),
        workflow_preset: workflowPreset.value,
        // Issue #87 主线 B：三段式综合仅对文献综述任务生效
        ...(workflowPreset.value === "literature_review"
            ? { synthesis_style: synthesisStyle.value }
            : {}),
        max_documents: Number(maxDocuments.value),
        date_from: dateFrom.value || null,
        date_to: dateTo.value || null,
        output_language: language.value,
        citation_style: citationStyle.value,
        offline_dataset: offlineDataset.value,
        reference_library: useReferenceLibrary.value,
        // 自主收集文献：创建后停在语料上传步骤（waiting_human/corpus_upload），不启动规划
        corpus_mode: manualCollect.value ? "manual_collect" : "auto_search",
        // AI 分面检索式：自适应检索的 R1/R2 与知网多档检索直接复用，避免只用第一条规划检索式
        ...(suggestedSearchQueries.value.length
            ? { search_queries: [...suggestedSearchQueries.value] }
            : {}),
        // 全景全文开关（Phase B）：离线/引用库任务后端会忽略，但 payload 始终显式带上，
        // 避免「用户看到的开关」与「后端实际行为」出现两份缺省值。
        full_text: fullText.value,
        document_ids: [...selectedDocuments.value],
        verify_references: verifyReferences.value,
        // Phase 2：开题报告可从已完成综述衍生，后端据此继承研究空白与基线
        ...(sourceTaskId.value ? { source_task_id: sourceTaskId.value } : {}),
        // Issue #85：选题构思卡片带入的开题思路（痛点/洞见/方案/验证），并入任务描述
        ...(resolvedIdeaSummary ? { idea_summary: resolvedIdeaSummary } : {}),
        // 引用库/离线语料/自主收集模式不传检索源；不选 = 后端按语言与万方 Key 自动决定
        ...(!useReferenceLibrary.value &&
        !offlineDataset.value &&
        !manualCollect.value &&
        selectedSources.value.length > 0
            ? { literature_sources: [...selectedSources.value] }
            : {}),
        ...(isCitationSnowballing.value
            ? {
                  seed_dois: effectiveSeeds,
                  snowball_direction: snowballDirection.value,
              }
            : {}),
        ...(modelSource.value === "byok" && selectedCredentialInfo.value
            ? { llm_credential_id: selectedCredential.value }
            : {}),
    };
    emit("submit", payload);
}
</script>

<template>
    <form
        class="grid min-w-0 gap-4 lg:grid-cols-[minmax(0,1.42fr)_minmax(340px,1fr)] lg:items-start"
        @submit.prevent
        @keydown="onFormKeydown"
        @input.capture="markDraftDirty"
        @change.capture="markDraftDirty"
        @click.capture="markDraftDirty"
    >
        <!-- 左大岛：新建研究任务（低饱和珍珠冷白/烟熏黑曜石水晶舱） -->
        <section
            data-test="studio-left-island"
            class="vp-glass-tray vp-command-hub-surface flex min-w-0 flex-col gap-4 rounded-[24px] p-5"
        >
            <header class="flex flex-wrap items-start justify-between gap-3">
                <div class="min-w-0">
                    <h2 class="text-[19px] font-semibold tracking-tight text-foreground">
                        新建研究任务
                    </h2>
                    <p class="mt-0.5 text-xs text-muted-foreground">
                        配置多智能体系统综述、证据抽取与引文核验协议
                    </p>
                </div>
                <button
                    v-if="props.showCloseButton"
                    type="button"
                    data-test="close-create-form"
                    class="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-slate-200/90 bg-white/92 px-3 py-1.5 text-xs font-medium text-foreground shadow-2xs transition-colors hover:bg-white dark:border-white/14 dark:bg-white/[0.06] dark:hover:bg-white/12"
                    @click="emit('close')"
                >
                    <ArrowLeft class="size-3.5" aria-hidden="true" />
                    <span>返回指挥台</span>
                </button>
            </header>

            <!-- Issue #78 #4：校验/提交错误横幅放在表单顶部，避免反馈出现在按钮下方被忽略 -->
            <div ref="formBannerRef" class="scroll-mt-20 space-y-2">
                <ErrorBanner
                    v-if="validationMessages.length"
                    :message="validationMessages.join('；')"
                    testid="validation-error"
                    @dismiss="validationMessages = []"
                />
                <ErrorBanner
                    :message="props.error"
                    testid="form-error"
                    @dismiss="emit('dismissError')"
                />
                <!-- Issue #165：额度耗尽 / 平台模型不可用 → 引导切换 BYOK，而不是只报错 -->
                <p
                    v-if="props.showByokHint && props.error"
                    data-test="form-error-byok-link"
                    class="flex flex-wrap items-center gap-1 text-xs text-muted-foreground"
                >
                    <span>也可在</span>
                    <a
                        href="/settings/models"
                        class="font-medium text-primary underline underline-offset-2 hover:opacity-85"
                    >
                        我的模型
                    </a>
                    <span>添加自带 API Key（BYOK）后继续。</span>
                </p>
            </div>

            <!-- 跨设备草稿冲突提示条（Issue #68） -->
            <div
                v-if="draftConflict"
                data-test="draft-conflict-banner"
                role="alert"
                class="flex flex-wrap items-center justify-between gap-2 rounded-[12px] border border-warning/40 bg-warning/10 px-3 py-2 text-xs text-foreground"
            >
                <span>云端存在更新的草稿版本（v{{ draftConflict.revision }}），请选择保留哪一份：</span>
                <div class="flex items-center gap-2">
                    <button
                        type="button"
                        data-test="draft-conflict-use-cloud"
                        class="font-medium text-primary underline underline-offset-2 hover:opacity-85"
                        @click="resolveConflictUseCloud"
                    >
                        载入云端版本
                    </button>
                    <button
                        type="button"
                        data-test="draft-conflict-use-local"
                        class="font-medium text-foreground underline underline-offset-2 hover:opacity-85"
                        @click="resolveConflictUseLocal"
                    >
                        用当前覆盖云端
                    </button>
                </div>
            </div>

            <!-- 外部选题/开题意图进入时暂存旧草稿提示（避免参数缝合污染） -->
            <div
                v-if="stashedDraft"
                data-test="draft-stashed-notice"
                role="status"
                class="flex flex-wrap items-center justify-between gap-2 rounded-[12px] border border-slate-200/85 bg-white/88 px-3 py-2 text-xs text-muted-foreground dark:border-white/12 dark:bg-white/[0.045]"
            >
                <span>已按新选题预填；你还有一份上次未提交的草稿。</span>
                <div class="flex items-center gap-3">
                    <button
                        type="button"
                        data-test="draft-restore-stashed"
                        class="text-primary underline underline-offset-2 hover:opacity-85"
                        @click="restoreStashedDraft"
                    >
                        恢复旧草稿
                    </button>
                    <button
                        type="button"
                        data-test="draft-dismiss-stashed"
                        class="text-muted-foreground underline underline-offset-2 hover:text-foreground"
                        @click="stashedDraft = null"
                    >
                        忽略
                    </button>
                </div>
            </div>

            <!-- 草稿恢复提示 -->
            <div
                v-if="restoredFromDraft"
                data-test="draft-restored"
                role="status"
                class="flex flex-wrap items-center justify-between gap-2 rounded-[12px] border border-slate-200/85 bg-white/88 px-3 py-2 text-xs text-muted-foreground dark:border-white/12 dark:bg-white/[0.045]"
            >
                <span>
                    {{
                        restoredSource === "cloud"
                            ? "已恢复云端草稿（跨设备同步，随时可修改或清除）"
                            : "已恢复上次未提交的草稿（离开本页或收起表单都不会丢失）"
                    }}
                </span>
                <button
                    type="button"
                    data-test="draft-discard"
                    class="text-primary underline underline-offset-2 hover:opacity-85"
                    @click="discardDraft"
                >
                    清除草稿
                </button>
            </div>

            <!-- 开题报告衍生提示（Phase 2） -->
            <div
                v-if="sourceTaskId"
                data-test="proposal-inherit-hint"
                role="status"
                class="flex flex-wrap items-center justify-between gap-2 rounded-[12px] border border-primary/30 bg-primary/5 px-3 py-2 text-xs text-foreground"
            >
                <span>已关联前置文献综述，将继承其研究空白与参考文献基线。</span>
                <button
                    type="button"
                    data-test="proposal-detach"
                    class="text-primary underline underline-offset-2 hover:opacity-85"
                    @click="sourceTaskId = null"
                >
                    取消继承
                </button>
            </div>

            <!-- 工作流预设：3×2 微晶磁贴矩阵 -->
            <div class="grid gap-2">
                <span class="text-xs font-semibold tracking-tight text-foreground">工作流预设</span>
                <div
                    role="radiogroup"
                    aria-label="工作流预设"
                    class="grid grid-cols-2 gap-2.5 sm:grid-cols-3"
                >
                    <button
                        v-for="(preset, index) in WORKFLOW_PRESETS"
                        :key="preset.id"
                        type="button"
                        role="radio"
                        :data-test="`preset-${preset.id}`"
                        :aria-checked="workflowPreset === preset.id"
                        :tabindex="workflowPreset === preset.id ? 0 : -1"
                        :class="[
                            'relative flex items-start gap-2.5 rounded-[14px] border px-3 py-2.5 text-left transition-[box-shadow,border-color,background-color] duration-150',
                            workflowPreset === preset.id
                                ? 'vp-studio-preset-active text-foreground'
                                : 'border-slate-200/90 bg-white/88 text-muted-foreground hover:border-slate-300 hover:bg-white hover:text-foreground dark:border-white/10 dark:bg-white/[0.045] dark:hover:bg-white/[0.08]',
                        ]"
                        @click="selectPreset(preset.id)"
                        @keydown="onPresetKeydown($event, index)"
                    >
                        <CommandHubTileIcon :tile-id="preset.id" class="mt-0.5" />
                        <div class="min-w-0 flex-1 pr-3">
                            <span class="block truncate text-[13px] font-semibold text-foreground">
                                {{ preset.label }}
                            </span>
                            <span class="mt-0.5 line-clamp-2 block text-[11px] leading-snug text-muted-foreground">
                                {{ preset.description }}
                            </span>
                        </div>
                        <span
                            v-if="workflowPreset === preset.id"
                            class="absolute top-2 right-2 inline-flex size-4 items-center justify-center rounded-full bg-emerald-500 text-white shadow-2xs"
                            aria-hidden="true"
                        >
                            <Check class="size-2.5 stroke-[3]" />
                        </span>
                    </button>

                    <!-- 第 6 枚磁贴：外文精译快捷唤起底部 AI 精译舱 -->
                    <button
                        type="button"
                        data-test="preset-paper_translation"
                        class="relative flex items-start gap-2.5 rounded-[14px] border border-slate-200/90 bg-white/88 px-3 py-2.5 text-left text-muted-foreground transition-colors duration-150 hover:border-sky-400/50 hover:bg-white hover:text-foreground dark:border-white/10 dark:bg-white/[0.045] dark:hover:bg-white/[0.08]"
                        @click="emit('openTranslation')"
                    >
                        <CommandHubTileIcon tile-id="paper_translation" class="mt-0.5" />
                        <div class="min-w-0 flex-1">
                            <span class="flex items-center justify-between gap-1 text-[13px] font-semibold text-foreground">
                                <span class="truncate">外文精译</span>
                                <span class="text-[10px] font-normal text-sky-600 dark:text-cyan-400">↗</span>
                            </span>
                            <span class="mt-0.5 line-clamp-2 block text-[11px] leading-snug text-muted-foreground">
                                多语种学术论文语义精译与专业术语对齐
                            </span>
                        </div>
                    </button>
                </div>
            </div>

            <!-- 研究课题 -->
            <div class="grid gap-1.5">
                <Label for="task-topic" class="text-xs font-semibold text-foreground">{{
                    isVerifyCitations ? "任务标题（可选）" : "研究课题"
                }}</Label>
                <Input
                    id="task-topic"
                    v-model="topic"
                    data-test="topic"
                    type="text"
                    :minlength="TOPIC_MIN"
                    :maxlength="TOPIC_MAX"
                    :placeholder="activePreset.topicPlaceholder"
                    :class="[
                        'h-10 rounded-[11px] border-slate-200/90 bg-white/94 px-3.5 text-[13.5px] shadow-2xs dark:border-white/12 dark:bg-[#0D1525]/78',
                        validationErrorFields.has('topic') ? ERROR_RING_CLASS : '',
                    ]"
                />
                <p
                    v-if="ideaSummary"
                    class="rounded-[11px] border border-primary/20 bg-primary/5 px-3 py-2 text-xs leading-5 text-muted-foreground"
                    data-test="idea-summary-hint"
                >
                    <span class="font-medium text-foreground">已带入选题构思：</span>
                    <span class="line-clamp-3">{{ ideaSummary }}</span>
                </p>
            </div>

            <div v-if="isVerifyCitations" class="grid gap-1.5">
                <Label for="task-draft-text" class="text-xs font-semibold text-foreground">
                    待核验草稿（含 [E#] 或 [1] 引用与文末参考文献列表）
                </Label>
                <textarea
                    id="task-draft-text"
                    v-model="draftText"
                    data-test="draft-text"
                    rows="7"
                    maxlength="30000"
                    placeholder="粘贴待核验段落及文末 ## 参考文献 列表，系统将直接核验每条引用的真实性、撤稿状态与论断支撑度…"
                    :class="[
                        'flex min-h-[10rem] w-full rounded-[12px] border border-slate-200/90 bg-white/94 px-3.5 py-2.5 text-[13px] shadow-2xs transition-colors placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring dark:border-white/12 dark:bg-[#0D1525]/78',
                        validationErrorFields.has('draft') ? ERROR_RING_CLASS : '',
                    ]"
                />
                <p class="text-xs text-muted-foreground">
                    若同时勾选右侧知识库文档，系统将基于原文分块做全文级论断核验；未勾选时按题录/摘要级核验。
                </p>
            </div>

            <template v-else>
                <!-- 研究范围与核心问题（多行白晶输入舱） -->
                <div class="grid gap-1.5">
                    <Label for="task-idea-scope" class="text-xs font-semibold text-foreground">
                        研究范围与核心问题（选填）
                    </Label>
                    <textarea
                        id="task-idea-scope"
                        v-model="ideaScopeText"
                        data-test="idea-scope-input"
                        rows="3"
                        maxlength="2000"
                        placeholder="描述拟围绕的综述方法范围、核心比较维度、重点关注的研究问题与边界限制…"
                        class="flex min-h-[96px] w-full rounded-[12px] border border-slate-200/90 bg-white/94 px-3.5 py-2.5 text-[13px] leading-relaxed shadow-2xs transition-colors placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring dark:border-white/12 dark:bg-[#0D1525]/78"
                    />
                </div>

                <!-- 滚雪球种子 DOI -->
                <div
                    v-if="isCitationSnowballing"
                    class="grid gap-3 rounded-[14px] border border-slate-200/85 bg-white/86 p-3.5 dark:border-white/10 dark:bg-white/[0.04]"
                >
                    <div class="grid gap-1.5" @keydown.capture="onSeedDoiKeydown">
                        <Label for="task-seed-doi" class="text-xs font-semibold">
                            种子论文 DOI / 标题（选填，支持逗号或分号批量拆分，最多 {{ SEED_MAX }} 篇）
                        </Label>
                        <div class="flex items-center gap-2">
                            <Input
                                id="task-seed-doi"
                                v-model="seedDraft"
                                data-test="seed-doi-input"
                                type="text"
                                placeholder="例如：10.1145/3442381.3450000（支持逗号批量粘贴）"
                                :class="['flex-1 rounded-[10px] bg-white/94 dark:bg-[#0D1525]/78', validationErrorFields.has('seed') ? ERROR_RING_CLASS : '']"
                                @blur="addSeedDoi"
                            />
                            <Button
                                type="button"
                                variant="outline"
                                size="sm"
                                data-test="seed-doi-add-btn"
                                class="shrink-0 rounded-[10px] bg-white/90 dark:bg-white/[0.06]"
                                @click="addSeedDoi"
                            >
                                <Plus :size="14" aria-hidden="true" />
                                <span>添加</span>
                            </Button>
                        </div>
                        <ul v-if="seedDois.length" class="flex flex-wrap gap-1.5 pt-1">
                            <li
                                v-for="seed in seedDois"
                                :key="seed"
                                class="inline-flex items-center gap-1 rounded-md bg-secondary px-2 py-0.5 text-xs text-secondary-foreground"
                            >
                                <span>{{ seed }}</span>
                                <button
                                    type="button"
                                    class="rounded-sm text-muted-foreground transition-colors hover:text-foreground"
                                    :aria-label="`移除种子 ${seed}`"
                                    @click="removeSeedDoi(seed)"
                                >
                                    <X :size="12" aria-hidden="true" />
                                </button>
                            </li>
                        </ul>
                    </div>

                    <div class="grid gap-1.5">
                        <span class="text-xs font-semibold leading-none">扩展方向</span>
                        <div
                            class="inline-flex w-fit flex-wrap gap-1 rounded-lg bg-slate-100/90 p-1 dark:bg-white/[0.06]"
                            role="group"
                            aria-label="引文滚雪球扩展方向"
                        >
                            <button
                                v-for="option in [
                                    { value: 'both', label: '双向扩展' },
                                    { value: 'backward', label: '查参考文献（向后）' },
                                    { value: 'forward', label: '查施引文献（向前）' },
                                ] as const"
                                :key="option.value"
                                type="button"
                                :data-test="`snowball-dir-${option.value}`"
                                :aria-pressed="snowballDirection === option.value"
                                :class="[
                                    'rounded-md px-3 py-1 text-xs font-medium transition-colors',
                                    snowballDirection === option.value
                                        ? 'bg-white text-foreground shadow-xs dark:bg-white/15'
                                        : 'text-muted-foreground hover:text-foreground',
                                ]"
                                @click="snowballDirection = option.value"
                            >
                                {{ option.label }}
                            </button>
                        </div>
                    </div>
                </div>

                <!-- 检索关键词 -->
                <div class="grid gap-1.5">
                    <div class="flex items-center justify-between gap-2">
                        <Label for="task-keyword" class="text-xs font-semibold text-foreground">
                            关键词（回车或点击添加，支持逗号/分号批量拆分，1–10 个）
                        </Label>
                        <button
                            type="button"
                            data-test="suggest-keywords-btn"
                            :disabled="!canSuggestKeywords"
                            class="inline-flex shrink-0 items-center gap-1 rounded-[9px] border border-sky-400/35 bg-sky-500/8 px-2.5 py-1 text-xs font-medium text-sky-700 transition-colors hover:bg-sky-500/14 disabled:cursor-not-allowed disabled:opacity-50 dark:text-sky-300"
                            @click="handleSuggestKeywords(false)"
                        >
                            <Loader2
                                v-if="suggestingKeywords"
                                class="size-3.5 animate-spin motion-reduce:animate-none"
                                aria-hidden="true"
                            />
                            <Sparkles v-else class="size-3.5" aria-hidden="true" />
                            <span>{{ suggestingKeywords ? "拆分中…" : "AI 拆分关键词" }}</span>
                        </button>
                    </div>
                    <div class="flex items-center gap-2" @keydown.capture="onKeywordKeydown">
                        <Input
                            id="task-keyword"
                            v-model="keywordDraft"
                            data-test="keyword-input"
                            type="text"
                            placeholder="输入关键词后按回车或点添加"
                            :class="[
                                'flex-1 rounded-[10px] border-slate-200/90 bg-white/94 dark:border-white/12 dark:bg-[#0D1525]/78',
                                validationErrorFields.has('keyword') ? ERROR_RING_CLASS : '',
                            ]"
                            @blur="addKeyword"
                        />
                        <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            data-test="keyword-add-btn"
                            class="shrink-0 rounded-[10px] bg-white/90 dark:bg-white/[0.06]"
                            @click="addKeyword"
                        >
                            <Plus :size="14" aria-hidden="true" />
                            <span>添加</span>
                        </Button>
                    </div>
                    <ul v-if="keywords.length" class="flex flex-wrap gap-1.5 pt-1">
                        <li
                            v-for="keyword in keywords"
                            :key="keyword"
                            class="inline-flex items-center gap-1 rounded-[8px] border border-slate-200/85 bg-white/90 px-2.5 py-0.5 text-xs font-medium text-slate-700 dark:border-white/12 dark:bg-white/[0.06] dark:text-slate-200"
                        >
                            <span>{{ keyword }}</span>
                            <button
                                type="button"
                                class="rounded-sm text-muted-foreground transition-colors hover:text-foreground"
                                :aria-label="`移除 ${keyword}`"
                                @click="removeKeyword(keyword)"
                            >
                                <X :size="12" aria-hidden="true" />
                            </button>
                        </li>
                    </ul>
                    <!-- AI 候选关键词芯片区（Issue #70） -->
                    <div
                        v-if="suggestedKeywords.length"
                        data-test="suggested-keywords-panel"
                        class="rounded-[12px] border border-slate-200/85 bg-white/88 p-2.5 dark:border-white/10 dark:bg-white/[0.04]"
                    >
                        <div class="mb-2 flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
                            <span>点击候选词直接填入（含中英检索词，提升跨库召回）</span>
                            <div class="flex items-center gap-2">
                                <button
                                    type="button"
                                    data-test="apply-all-suggestions"
                                    class="font-medium text-primary hover:underline"
                                    @click="applyAllSuggestions"
                                >
                                    全部填入
                                </button>
                                <button
                                    type="button"
                                    data-test="refresh-suggestions"
                                    class="hover:text-foreground disabled:opacity-50"
                                    :disabled="suggestingKeywords"
                                    @click="handleSuggestKeywords(true)"
                                >
                                    换一批
                                </button>
                            </div>
                        </div>
                        <div class="flex flex-wrap gap-1.5">
                            <button
                                v-for="item in suggestedKeywords"
                                :key="item.term"
                                type="button"
                                data-test="suggested-keyword-chip"
                                :aria-pressed="isKeywordSelected(item.term)"
                                class="inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-xs transition-colors"
                                :class="
                                    isKeywordSelected(item.term)
                                        ? 'border-primary bg-primary/10 font-medium text-primary'
                                        : 'border-slate-200/90 bg-white text-foreground hover:bg-slate-50 dark:border-white/12 dark:bg-white/[0.05]'
                                "
                                @click="toggleSuggestedKeyword(item.term)"
                            >
                                <Check v-if="isKeywordSelected(item.term)" class="size-3" aria-hidden="true" />
                                <span>{{ item.term }}</span>
                                <span class="text-[10px] opacity-60">{{ item.lang === "en" ? "EN" : "中" }}</span>
                            </button>
                        </div>
                        <p
                            v-if="suggestedSearchQueries.length"
                            data-test="suggested-search-queries"
                            class="mt-2 text-[11px] text-muted-foreground"
                        >
                            AI 已生成 {{ suggestedSearchQueries.length }} 条分面检索式（创建后自动用于多轮扩检与知网多档检索）
                        </p>
                    </div>
                    <p v-if="suggestError" data-test="suggest-error" class="text-xs text-destructive">
                        {{ suggestError }}
                    </p>
                </div>

            <!-- 学术数据库与文献源（4 库微晶卡 + 本地锁定语料拨动开关 + 控制微晶条） -->
            <div class="grid gap-3 rounded-[16px] border border-slate-200/85 bg-white/86 p-3.5 dark:border-white/10 dark:bg-white/[0.04]">
                <div class="grid gap-3 lg:grid-cols-[minmax(0,1fr)_auto] lg:items-center">
                    <div class="grid gap-1.5">
                        <span class="text-xs font-semibold text-foreground">学术数据库与文献源</span>
                        <div class="grid grid-cols-2 gap-2 sm:grid-cols-[minmax(0,0.85fr)_minmax(0,0.88fr)_minmax(0,0.95fr)_minmax(0,1.32fr)]" role="group" aria-label="学术数据库卡片">
                            <button
                                v-for="card in STUDIO_SOURCE_CARDS"
                                :key="card.value"
                                type="button"
                                :data-test="`source-option-${card.value}`"
                                :disabled="useReferenceLibrary || offlineDataset || manualCollect"
                                :aria-pressed="selectedSources.includes(card.value)"
                                :class="[
                                    'flex flex-col items-start rounded-[11px] border px-2 py-2 text-left transition-colors',
                                    selectedSources.includes(card.value) || isSourceCardChecked(card.value)
                                        ? 'border-emerald-400/55 bg-white/95 text-foreground shadow-2xs dark:border-emerald-400/40 dark:bg-white/[0.08]'
                                        : 'border-slate-200/85 bg-white/75 text-muted-foreground hover:text-foreground dark:border-white/10 dark:bg-white/[0.03]',
                                    useReferenceLibrary || offlineDataset || manualCollect
                                        ? 'cursor-not-allowed opacity-50'
                                        : '',
                                ]"
                                @click="toggleSource(card.value)"
                            >
                                <span class="flex w-full items-center justify-between gap-1 text-[11.5px] font-semibold text-foreground">
                                    <span class="truncate">{{ card.label }}</span>
                                    <Check
                                        v-if="selectedSources.includes(card.value) || isSourceCardChecked(card.value)"
                                        class="size-3 shrink-0 text-emerald-500"
                                        aria-hidden="true"
                                    />
                                </span>
                                <span class="mt-0.5 truncate text-[10.5px] text-muted-foreground">
                                    {{ card.meta }}
                                </span>
                            </button>
                        </div>
                    </div>

                    <div class="flex items-center justify-between gap-3 rounded-[12px] border border-slate-200/85 bg-white/90 px-3 py-2.5 dark:border-white/10 dark:bg-white/[0.045]">
                        <div class="grid gap-0.5">
                            <span class="text-xs font-semibold text-foreground">仅限本地锁定语料</span>
                            <span class="text-[10.5px] text-muted-foreground">仅在已挂载本地参考文件中检索</span>
                        </div>
                        <Switch
                            :model-value="manualCollect"
                            aria-label="仅限本地锁定语料"
                            @update:model-value="(val: boolean) => (manualCollect = val)"
                        />
                    </div>
                </div>

                <!-- 文献数 + 来源模式与互斥控制组（默认直接可见，保障既有单测与 E2E 契约） -->
                <div class="grid gap-2.5 border-t border-slate-200/80 pt-3 dark:border-white/10">
                    <div class="flex flex-wrap items-end gap-3">
                        <div class="grid gap-1">
                            <Label for="task-documents" class="text-xs">文献数（1–{{ effectiveDocMax }}）</Label>
                            <Input
                                id="task-documents"
                                v-model="maxDocuments"
                                data-test="max-documents"
                                type="number"
                                min="1"
                                :max="effectiveDocMax"
                                :class="['h-8 w-24 rounded-[9px] bg-white/95 dark:bg-[#0D1525]/78', validationErrorFields.has('maxDocuments') ? ERROR_RING_CLASS : '']"
                                @blur="clampMaxDocuments"
                            />
                        </div>
                        <div class="flex flex-wrap items-center gap-1.5" role="group" aria-label="常用文献数量预设">
                            <Button
                                v-for="presetCount in maxDocPresets"
                                :key="presetCount"
                                type="button"
                                size="sm"
                                :variant="Number(maxDocuments) === presetCount ? 'secondary' : 'outline'"
                                :data-test="`max-docs-chip-${presetCount}`"
                                class="h-8 rounded-[9px]"
                                @click="maxDocuments = presetCount"
                            >
                                {{ presetCount }} 篇
                            </Button>
                        </div>
                    </div>
                    <p
                        v-if="effectiveDocMax < DOC_MAX"
                        data-test="platform-doc-limit-hint"
                        class="text-xs text-muted-foreground"
                    >
                        当前套餐使用平台模型单次最多支持 {{ effectiveDocMax }} 篇文献；切换「自带模型」或升级套餐可设至 {{ DOC_MAX }} 篇。
                    </p>

                    <div
                        data-test="source-mode-summary"
                        class="rounded-[10px] border border-slate-200/85 bg-white/92 px-3 py-1.5 text-xs text-muted-foreground dark:border-white/10 dark:bg-white/[0.04]"
                    >
                        <span class="font-medium text-foreground">当前文献来源（四选一互斥）：</span>
                        <span>{{ sourceModeLabel }}</span>
                    </div>

                    <div class="grid gap-1.5 text-xs">
                        <label
                            class="flex items-start gap-2 text-sm"
                            data-test="reference-library-label"
                        >
                            <input
                                v-model="useReferenceLibrary"
                                data-test="reference-library"
                                type="checkbox"
                                :disabled="libraryCount === 0 || manualCollect"
                                class="mt-0.5 size-4 rounded border-input accent-primary disabled:cursor-not-allowed disabled:opacity-50"
                            />
                            <span>
                                使用我的引用库（{{
                                    libraryCount === null
                                        ? "加载中…"
                                        : `${libraryCount} 篇`
                                }}，不访问外部检索源）
                                <span v-if="libraryCount === 0" class="text-muted-foreground">
                                    —— 引用库为空，
                                    <a
                                        href="/references/import"
                                        class="text-primary underline underline-offset-2 hover:opacity-85"
                                        @click.prevent="goToImport()"
                                    >
                                        前往导入文献 →
                                    </a>
                                    <span data-test="import-draft-hint" class="text-muted-foreground">
                                        （导入后返回本页，草稿会自动恢复）
                                    </span>
                                </span>
                            </span>
                        </label>

                        <label class="flex items-center gap-2 text-sm">
                            <input
                                v-model="offlineDataset"
                                data-test="offline"
                                type="checkbox"
                                :disabled="useReferenceLibrary || manualCollect"
                                class="size-4 rounded border-input accent-primary"
                            />
                            <span>使用离线演示语料（冻结 10 篇，不访问 arXiv）</span>
                        </label>

                        <label class="flex items-start gap-2 text-sm" data-test="manual-collect-label">
                            <input
                                v-model="manualCollect"
                                data-test="manual-collect"
                                type="checkbox"
                                class="mt-0.5 size-4 rounded border-input accent-primary"
                            />
                            <span class="grid gap-0.5">
                                <span class="font-medium leading-snug">
                                    自主收集文献（先从知网/维普挑选文献并回传 PDF，不自动外呼检索）
                                </span>
                                <span
                                    v-if="manualCollect"
                                    data-test="manual-collect-exclusive-hint"
                                    class="text-xs leading-relaxed text-muted-foreground"
                                >
                                    自主收集模式下「使用我的引用库」与「离线演示语料」不可用（文献来源三选一）。
                                </span>
                            </span>
                        </label>

                        <div class="flex items-start gap-2.5 pt-1">
                            <Switch
                                id="task-full-text"
                                v-model="fullText"
                                data-test="full-text-toggle"
                                :disabled="fullTextDisabled"
                                aria-describedby="task-full-text-hint"
                                class="mt-0.5"
                            />
                            <div class="grid gap-0.5">
                                <label for="task-full-text" class="text-xs font-medium leading-none">
                                    自动获取全文（开放获取）
                                </label>
                                <p id="task-full-text-hint" class="text-[11px] text-muted-foreground">
                                    从开放获取源自动抓取 PDF / HTML 全文，提升证据强度；关闭后只用题录与摘要。
                                </p>
                                <p
                                    v-if="fullTextDisabled"
                                    data-test="full-text-disabled-reason"
                                    class="text-[11px] text-muted-foreground"
                                >
                                    {{
                                        manualCollect
                                            ? "自主收集模式下全文来自你回传的 PDF，不发起外部全文抓取"
                                            : "离线/引用库任务不发起外部全文抓取"
                                    }}
                                </p>
                            </div>
                        </div>
                    </div>

                    <!-- 万方中文源（BYOK）补充芯片 -->
                    <div
                        v-if="!useReferenceLibrary && !offlineDataset && !manualCollect"
                        class="flex flex-wrap items-center gap-2 border-t border-slate-200/80 pt-2 text-xs dark:border-white/10"
                    >
                        <button
                            type="button"
                            data-test="source-option-wanfang"
                            :disabled="!hasWanfangKey"
                            :aria-pressed="selectedSources.includes('wanfang')"
                            :class="[
                                'rounded-[8px] border px-2.5 py-1 text-xs transition-colors',
                                selectedSources.includes('wanfang')
                                    ? 'border-primary bg-primary/10 text-foreground'
                                    : 'border-slate-200/90 bg-white/90 text-muted-foreground hover:text-foreground dark:border-white/12 dark:bg-white/[0.06]',
                                !hasWanfangKey ? 'cursor-not-allowed opacity-50' : '',
                            ]"
                            @click="toggleSource('wanfang')"
                        >
                            万方中文
                        </button>
                        <span v-if="hasWanfangKey" data-test="wanfang-key-hint" class="text-muted-foreground">
                            已检测到你的万方 Key，中文综述将自动启用万方 + OpenAlex。
                        </span>
                        <span v-else data-test="wanfang-key-missing" class="text-muted-foreground">
                            万方中文源需自带 App Key：
                            <a
                                href="/settings/models#literature-sources"
                                class="text-primary underline underline-offset-2 hover:opacity-85"
                                @click.prevent="goTo('/settings/models#literature-sources')"
                            >
                                去设置填写 Key
                            </a>
                            <span class="mx-1">·</span>
                            <a
                                href="https://www.wfdata.com/skill-api?tab=mine"
                                target="_blank"
                                rel="noopener noreferrer"
                                data-test="wanfang-get-key-link"
                                class="text-primary underline underline-offset-2 hover:opacity-85"
                            >
                                获取万方 Key ↗
                            </a>
                        </span>
                    </div>
                </div>
            </div>
            </template>

            <!-- 二级折叠区：默认收起但 keep-mounted 常驻 DOM，保证单测与无障碍查询不丢失 -->
            <div
                v-if="!isVerifyCitations"
                class="rounded-[14px] border border-slate-200/85 bg-white/88 dark:border-white/10 dark:bg-white/[0.045]"
            >
                <button
                    type="button"
                    data-test="toggle-advanced-options"
                    :aria-expanded="advancedOpen"
                    class="flex w-full flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 text-left text-xs transition-colors hover:bg-slate-50/70 dark:hover:bg-white/[0.04]"
                    @click="advancedOpen = !advancedOpen"
                >
                    <span class="font-semibold text-foreground">
                        高级设置：时间范围、输出语言与核验开关（可选）
                    </span>
                    <span class="ml-auto flex items-center gap-2 text-xs text-muted-foreground">
                        <span :class="verifyReferences || dateFrom || dateTo ? 'font-medium text-primary' : ''">
                            {{ advancedSummary }}
                        </span>
                        <ChevronDown
                            class="size-4 shrink-0 transition-transform duration-150 motion-reduce:transition-none"
                            :class="advancedOpen ? 'rotate-180' : 'rotate-0'"
                            aria-hidden="true"
                        />
                    </span>
                </button>

                <AnimatedCollapse :open="advancedOpen" keep-mounted>
                    <div class="grid gap-3 border-t border-slate-200/80 px-3.5 py-3 dark:border-white/10">
                        <div class="grid gap-3 sm:grid-cols-2">
                            <div class="grid gap-1.5">
                                <Label for="task-date-from">起始日期</Label>
                                <Input
                                    id="task-date-from"
                                    v-model="dateFrom"
                                    data-test="date-from"
                                    type="date"
                                    class="bg-white/94 dark:bg-[#0D1525]/78"
                                />
                            </div>
                            <div class="grid gap-1.5">
                                <Label for="task-date-to">结束日期</Label>
                                <Input
                                    id="task-date-to"
                                    v-model="dateTo"
                                    data-test="date-to"
                                    type="date"
                                    :class="['bg-white/94 dark:bg-[#0D1525]/78', validationErrorFields.has('dateRange') ? ERROR_RING_CLASS : '']"
                                />
                            </div>
                        </div>

                        <div class="grid gap-1.5">
                            <span class="text-sm font-medium leading-none">输出语言</span>
                            <div class="inline-flex w-fit gap-1 rounded-lg bg-slate-100/90 p-1 dark:bg-white/[0.06]" role="group">
                                <button
                                    v-for="option in [
                                        { value: 'zh', label: '中文' },
                                        { value: 'en', label: '英文' },
                                    ] as const"
                                    :key="option.value"
                                    type="button"
                                    :data-test="`lang-${option.value}`"
                                    :aria-pressed="language === option.value"
                                    :class="[
                                        'rounded-md px-3 py-1 text-sm font-medium transition-colors',
                                        language === option.value
                                            ? 'bg-white text-foreground shadow-xs dark:bg-white/15'
                                            : 'text-muted-foreground hover:text-foreground',
                                    ]"
                                    @click="language = option.value"
                                >
                                    {{ option.label }}
                                </button>
                            </div>
                        </div>

                        <div v-if="workflowPreset === 'literature_review'" class="grid gap-1.5">
                            <span class="text-sm font-medium leading-none">综合组织模式</span>
                            <div
                                class="inline-flex w-fit gap-1 rounded-lg bg-slate-100/90 p-1 dark:bg-white/[0.06]"
                                role="group"
                                data-test="task-synthesis-style"
                            >
                                <button
                                    v-for="option in [
                                        { value: 'thematic', label: '标准主题式' },
                                        { value: 'consensus_debate', label: '共识—分歧—开放问题' },
                                    ] as const"
                                    :key="option.value"
                                    type="button"
                                    :data-test="`task-synthesis-style-${option.value}`"
                                    :aria-pressed="synthesisStyle === option.value"
                                    :class="[
                                        'rounded-md px-3 py-1 text-sm font-medium transition-colors',
                                        synthesisStyle === option.value
                                            ? 'bg-white text-foreground shadow-xs dark:bg-white/15'
                                            : 'text-muted-foreground hover:text-foreground',
                                    ]"
                                    @click="synthesisStyle = option.value"
                                >
                                    {{ option.label }}
                                </button>
                            </div>
                            <p class="text-xs text-muted-foreground">
                                三段式会按「领域共识 → 核心分歧（正反方与实证对照）→ 开放问题与失效边界」组织每个主题小节。
                            </p>
                        </div>

                        <label class="flex items-start gap-2 text-sm" data-test="verify-references-label">
                            <input
                                v-model="verifyReferences"
                                data-test="verify-references"
                                type="checkbox"
                                class="mt-0.5 size-4 rounded border-input accent-primary"
                            />
                            <span>引用核验：与 CrossRef/OpenAlex 比对文献元数据，可能增加任务耗时</span>
                        </label>
                    </div>
                </AnimatedCollapse>
            </div>
        </section>

        <!-- 右窄岛：语料保险库与输出规范 -->
        <aside
            data-test="studio-right-island"
            class="vp-glass-tray vp-command-hub-surface flex min-w-0 flex-col justify-between gap-4 rounded-[24px] p-5"
        >
            <div class="space-y-4">
                <header>
                    <h2 class="text-[17px] font-semibold tracking-tight text-foreground">
                        语料保险库与输出规范
                    </h2>
                    <p class="mt-0.5 text-xs text-muted-foreground">
                        参考文件、引用格式与管线智能体配置
                    </p>
                </header>

                <!-- 语料保险库舱 -->
                <div class="grid gap-2.5 rounded-[16px] border border-slate-200/85 bg-white/88 p-3.5 dark:border-white/10 dark:bg-white/[0.045]">
                    <div class="flex flex-wrap items-center justify-between gap-2 text-xs">
                        <span class="font-medium text-foreground">
                            已挂载 {{ selectedDocuments.length }} 篇参考文献 · 支持拖拽 PDF / .ris / .bib / .net
                        </span>
                    </div>

                    <!-- 已挂载或库内前几篇参考文献列表预览 -->
                    <ul v-if="previewDocuments.length" class="grid gap-1.5">
                        <li
                            v-for="doc in previewDocuments"
                            :key="`preview-${doc.id}`"
                            class="flex items-center gap-2 rounded-[10px] border border-slate-200/80 bg-white/94 px-2.5 py-1.5 text-xs dark:border-white/10 dark:bg-white/[0.04]"
                        >
                            <FileText class="size-3.5 shrink-0 text-slate-500 dark:text-slate-300" aria-hidden="true" />
                            <div class="min-w-0 flex-1">
                                <p class="truncate font-medium text-foreground">{{ doc.title }}</p>
                                <p class="text-[10.5px] text-muted-foreground">{{ inferDocTag(doc.title) }}</p>
                            </div>
                            <span
                                v-if="selectedDocuments.includes(doc.id)"
                                class="shrink-0 rounded-full bg-emerald-500/12 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-700 dark:text-emerald-300"
                            >
                                已挂载
                            </span>
                        </li>
                    </ul>
                    <p v-if="remainingPreviewCount > 0" class="text-[11px] text-muted-foreground">
                        + 其余 {{ remainingPreviewCount }} 篇参考文件可在下方列表检索勾选
                    </p>

                    <!-- 既有知识库文档选择器契约（无文档时不渲染；未选文档时默认折叠但 keep-mounted） -->
                    <fieldset
                        v-if="props.documents.length"
                        data-test="task-documents-fieldset"
                        class="grid min-w-0 rounded-[12px] border border-slate-200/85 bg-white/80 p-0 dark:border-white/10 dark:bg-white/[0.03]"
                    >
                        <button
                            type="button"
                            data-test="toggle-documents-picker"
                            :aria-expanded="documentsExpanded"
                            class="flex w-full flex-wrap items-center justify-between gap-2 px-3 py-2 text-left text-xs transition-colors hover:bg-slate-50/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring dark:hover:bg-white/[0.04]"
                            @click="documentsExpanded = !documentsExpanded"
                        >
                            <span class="font-medium text-foreground">
                                指定知识库文档（可选）
                                <span class="ml-1 font-normal text-muted-foreground tabular-nums">
                                    已选 {{ selectedDocuments.length }} / 共 {{ props.documents.length }} 篇
                                </span>
                            </span>
                            <ChevronDown
                                :size="14"
                                aria-hidden="true"
                                class="ml-auto transition-transform duration-150 motion-reduce:transition-none"
                                :class="documentsExpanded ? 'rotate-180' : ''"
                            />
                        </button>
                        <AnimatedCollapse :open="documentsExpanded" keep-mounted>
                            <div class="grid gap-2 border-t border-slate-200/80 p-2.5 dark:border-white/10">
                                <Input
                                    v-model="documentSearch"
                                    data-test="task-documents-search"
                                    placeholder="按文档标题筛选…"
                                    class="h-8 bg-white/95 text-xs dark:bg-[#0D1525]/78"
                                />
                                <div class="grid max-h-40 gap-1 overflow-y-auto pr-1">
                                    <label
                                        v-for="document in filteredDocuments"
                                        :key="document.id"
                                        class="flex min-w-0 items-start gap-2 rounded px-1 py-0.5 text-xs hover:bg-slate-100/70 dark:hover:bg-white/[0.05]"
                                    >
                                        <input
                                            type="checkbox"
                                            :checked="selectedDocuments.includes(document.id)"
                                            :data-test="`doc-${document.id}`"
                                            class="mt-0.5 size-3.5 shrink-0 rounded border-input accent-primary"
                                            @change="
                                                toggleDocument(
                                                    document.id,
                                                    ($event.target as HTMLInputElement).checked,
                                                )
                                            "
                                        />
                                        <span class="min-w-0 flex-1 break-all leading-snug">{{ document.title }}</span>
                                    </label>
                                    <p
                                        v-if="filteredDocuments.length === 0"
                                        data-test="task-documents-no-match"
                                        class="py-1.5 text-xs text-muted-foreground"
                                    >
                                        没有匹配「{{ documentSearch.trim() }}」的文档
                                    </p>
                                </div>
                            </div>
                        </AnimatedCollapse>
                    </fieldset>

                    <!-- 虚线拖拽上传槽 -->
                    <div
                        data-test="studio-dropzone"
                        role="button"
                        tabindex="0"
                        :class="[
                            'flex cursor-pointer items-center justify-center gap-2 rounded-[12px] border border-dashed px-3 py-2.5 text-xs transition-colors',
                            studioDragging
                                ? 'border-sky-500 bg-sky-50/80 text-sky-700 dark:bg-sky-500/15 dark:text-sky-200'
                                : 'border-slate-300/90 bg-slate-50/70 text-muted-foreground hover:border-slate-400 hover:text-foreground dark:border-white/15 dark:bg-white/[0.03]',
                        ]"
                        @click="studioDropInputRef?.click()"
                        @keydown.enter.prevent="studioDropInputRef?.click()"
                        @keydown.space.prevent="studioDropInputRef?.click()"
                        @dragover.prevent="studioDragging = true"
                        @dragleave.prevent="studioDragging = false"
                        @drop.prevent="onStudioDrop"
                    >
                        <Loader2 v-if="studioUploading" class="size-3.5 animate-spin" aria-hidden="true" />
                        <Upload v-else class="size-3.5" aria-hidden="true" />
                        <span>{{ studioUploading ? "正在解析并挂载参考文件…" : "+ 拖拽研究论文或题录文件至此" }}</span>
                        <input
                            ref="studioDropInputRef"
                            type="file"
                            multiple
                            accept=".pdf,.docx,.md,.markdown,.txt,.bib,.ris,.net"
                            class="hidden"
                            @change="onStudioFileChange"
                        />
                    </div>
                </div>

                <!-- 引用格式、排版模板与推理模型 -->
                <div class="grid gap-3 rounded-[16px] border border-slate-200/85 bg-white/88 p-3.5 dark:border-white/10 dark:bg-white/[0.045]">
                    <div class="grid gap-1.5">
                        <Label v-if="styleOptions" for="task-citation-style" class="text-xs font-semibold">
                            引用格式与排版模板
                        </Label>
                        <span v-else class="text-xs font-semibold text-foreground">引用格式与排版模板</span>

                        <select
                            v-if="styleOptions"
                            id="task-citation-style"
                            v-model="citationStyle"
                            data-test="style-select"
                            class="flex h-9 w-full rounded-[10px] border border-slate-200/90 bg-white/95 px-3 py-1 text-xs shadow-2xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring dark:border-white/12 dark:bg-[#0D1525]/78"
                        >
                            <option
                                v-for="style in styleOptions"
                                :key="style.style_id"
                                :value="style.style_id"
                            >
                                {{ style.title }}{{ style.source === "custom" ? "（自定义）" : "" }}
                            </option>
                        </select>
                        <div
                            v-else
                            class="inline-flex w-fit gap-1 rounded-lg bg-slate-100/90 p-1 dark:bg-white/[0.06]"
                            role="group"
                        >
                            <button
                                v-for="style in BUILT_IN_STYLES"
                                :key="style.style_id"
                                type="button"
                                :data-test="`style-${style.style_id}`"
                                :aria-pressed="citationStyle === style.style_id"
                                :class="[
                                    'rounded-md px-3 py-1 text-xs font-medium transition-colors',
                                    citationStyle === style.style_id
                                        ? 'bg-white text-foreground shadow-xs dark:bg-white/15'
                                        : 'text-muted-foreground hover:text-foreground',
                                ]"
                                @click="citationStyle = style.style_id"
                            >
                                {{ style.title }}
                            </button>
                        </div>

                        <select
                            v-model="layoutTemplatePreset"
                            data-test="template-preset-select"
                            aria-label="排版母版样式"
                            class="flex h-9 w-full rounded-[10px] border border-slate-200/90 bg-white/95 px-3 py-1 text-xs shadow-2xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring dark:border-white/12 dark:bg-[#0D1525]/78"
                        >
                            <option
                                v-for="tpl in LAYOUT_TEMPLATE_OPTIONS"
                                :key="tpl.value"
                                :value="tpl.value"
                            >
                                {{ tpl.label }}
                            </option>
                        </select>
                    </div>

                    <div class="grid gap-1.5 border-t border-slate-200/80 pt-2.5 dark:border-white/10">
                        <span class="text-xs font-semibold leading-none text-foreground">推理模型</span>
                        <div class="inline-flex w-fit gap-1 rounded-lg bg-slate-100/90 p-1 dark:bg-white/[0.06]" role="group">
                            <button
                                type="button"
                                data-test="model-source-platform"
                                :aria-pressed="modelSource === 'platform'"
                                :class="[
                                    'rounded-md px-3 py-1 text-xs font-medium transition-colors',
                                    modelSource === 'platform'
                                        ? 'bg-white text-foreground shadow-xs dark:bg-white/15'
                                        : 'text-muted-foreground hover:text-foreground',
                                ]"
                                @click="modelSource = 'platform'"
                            >
                                平台模型
                            </button>
                            <button
                                type="button"
                                data-test="model-source-byok"
                                :aria-pressed="modelSource === 'byok'"
                                :disabled="usableCredentials.length === 0"
                                :title="usableCredentials.length === 0 ? '先到「我的模型」添加一把 API Key' : undefined"
                                :class="[
                                    'rounded-md px-3 py-1 text-xs font-medium transition-colors',
                                    modelSource === 'byok'
                                        ? 'bg-white text-foreground shadow-xs dark:bg-white/15'
                                        : 'text-muted-foreground hover:text-foreground',
                                    usableCredentials.length === 0 ? 'cursor-not-allowed opacity-50 hover:text-muted-foreground' : '',
                                ]"
                                @click="usableCredentials.length > 0 && (modelSource = 'byok')"
                            >
                                自带模型
                            </button>
                        </div>

                        <div v-if="modelSource === 'byok'" class="grid gap-1">
                            <select
                                id="task-model"
                                v-model="selectedCredential"
                                data-test="model-select"
                                :class="[
                                    'flex h-9 w-full rounded-[10px] border border-slate-200/90 bg-white/95 px-3 py-1 text-xs shadow-2xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring dark:border-white/12 dark:bg-[#0D1525]/78',
                                    validationErrorFields.has('model') ? ERROR_RING_CLASS : '',
                                ]"
                            >
                                <option value="" disabled>请选择一把自带模型…</option>
                                <option
                                    v-for="item in usableCredentials"
                                    :key="item.credential_id"
                                    :value="item.credential_id"
                                >
                                    {{ item.name }}（{{ item.provider_label }} · {{ item.model }}）
                                </option>
                            </select>
                            <p class="text-[11px] text-muted-foreground">
                                规划与写作都会走这把凭据；key 失效会直接失败并说明原因，不会自动改用平台模型。
                            </p>
                        </div>
                        <p v-else class="text-[11px] text-muted-foreground">
                            任务将使用平台配置的模型。要用自己的 API Key，请先
                            <a
                                v-if="usableCredentials.length === 0"
                                href="/settings/models"
                                class="text-primary underline underline-offset-2 hover:opacity-85"
                                @click.prevent="goTo('/settings/models')"
                            >
                                前往我的模型添加 →
                            </a>
                            <span v-else>切到「自带模型」。</span>
                        </p>
                    </div>
                </div>

                <!-- 多智能体协同管线预览（4 智能体 2×2 微晶卡） -->
                <div class="grid gap-2 rounded-[16px] border border-slate-200/85 bg-white/88 p-3.5 dark:border-white/10 dark:bg-white/[0.045]">
                    <span class="text-xs font-semibold text-foreground">多智能体协同管线预览（4 智能体）</span>
                    <div class="grid grid-cols-2 gap-2">
                        <div
                            v-for="node in STUDIO_PIPELINE_PREVIEW"
                            :key="node.id"
                            class="flex items-center justify-between gap-2 rounded-[10px] border border-slate-200/80 bg-white/95 px-2.5 py-2 text-xs dark:border-white/10 dark:bg-white/[0.04]"
                        >
                            <span class="inline-flex min-w-0 items-center gap-1.5 font-medium text-foreground">
                                <FileCode2 class="size-3.5 shrink-0 text-slate-500 dark:text-slate-300" aria-hidden="true" />
                                <span class="truncate">{{ node.label }}</span>
                            </span>
                            <span :class="['shrink-0 rounded-full px-1.5 py-0.5 text-[10px] font-semibold', node.toneClass]">
                                {{ node.badge }}
                            </span>
                        </div>
                    </div>
                </div>
            </div>

            <!-- 底栏双按钮 -->
            <div class="flex flex-wrap items-center gap-2.5 pt-1">
                <!-- 使用 type="button" + @click 显式提交，彻底禁用浏览器原生回车隐式提交（Issue #58） -->
                <button
                    data-test="submit"
                    type="button"
                    title="生成研究规划（Ctrl/Cmd + Enter）"
                    :disabled="!canSubmit"
                    class="vp-studio-cta-btn inline-flex flex-1 items-center justify-center gap-1.5 px-4 py-2.5 text-[13px] disabled:cursor-not-allowed disabled:opacity-55"
                    @click="handleSubmit"
                >
                    <span>{{ props.pending ? "创建中…" : "生成研究规划" }}</span>
                    <ArrowRight v-if="!props.pending" class="size-3.5" aria-hidden="true" />
                    <Loader2 v-else class="size-3.5 animate-spin" aria-hidden="true" />
                </button>
                <button
                    type="button"
                    data-test="save-draft-btn"
                    class="inline-flex shrink-0 items-center justify-center gap-1 rounded-[12px] border border-slate-200/90 bg-white/92 px-3.5 py-2.5 text-[13px] font-semibold text-foreground shadow-2xs transition-colors hover:bg-white dark:border-white/14 dark:bg-white/[0.06] dark:hover:bg-white/12"
                    @click="handleSaveDraftExplicit"
                >
                    <span>{{ draftSavedRecently ? "✓ 草稿已保存" : "保存草稿" }}</span>
                </button>
            </div>
        </aside>
    </form>
</template>
