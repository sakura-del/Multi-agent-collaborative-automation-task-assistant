<script setup lang="ts">
import { computed, inject, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { routerKey } from "vue-router";
import { Check, ChevronDown, Loader2, Plus, Sparkles, X } from "lucide-vue-next";
import { useReducedMotion } from "motion-v";

import AnimatedCollapse from "@/components/common/AnimatedCollapse.vue";
import ErrorBanner from "@/components/common/ErrorBanner.vue";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, type SelectOption } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { toastInfo, toastWarning } from "@/lib/toast";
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
    }>(),
    {
        pending: false,
        error: null,
        showByokHint: false,
        documents: () => [],
        initialDocumentIds: () => [],
        initialUseReferenceLibrary: false,
    },
);

const emit = defineEmits<{ submit: [payload: TaskCreate]; cancel: []; dismissError: [] }>();
const { t, locale } = useI18n();
const isEn = computed(() => locale.value === "en");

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

const sourceOptions = computed<SourceOption[]>(() => [
    {
        value: "wanfang",
        label: t("tasks.create.wanfangLabel"),
        hint: t("tasks.create.wanfangHint"),
        requiresWanfangKey: true,
    },
    { value: "openalex", label: "OpenAlex", hint: t("tasks.create.sourceHints.openalex") },
    { value: "arxiv", label: "arXiv", hint: t("tasks.create.sourceHints.arxiv") },
    { value: "pubmed", label: "PubMed", hint: t("tasks.create.sourceHints.pubmed") },
    {
        value: "semantic_scholar",
        label: "Semantic Scholar",
        hint: t("tasks.create.sourceHints.semantic_scholar"),
    },
]);

/** 英文界面隐藏「万方中文」检索源开关及其提示（决策 4.B），切回中文即恢复。 */
const visibleSourceOptions = computed(() =>
    isEn.value
        ? sourceOptions.value.filter((option) => option.value !== "wanfang")
        : sourceOptions.value,
);

const PRESET_DICT_KEY: Record<WorkflowPreset, string> = {
    literature_review: "literature_review",
    research_gaps: "gap_analysis",
    verify_citations: "citation_verification",
    citation_snowballing: "citation_snowball",
    thesis_proposal: "thesis_proposal",
};

function presetTabLabel(id: WorkflowPreset): string {
    return t(`tasks.presets.${PRESET_DICT_KEY[id]}.tabLabel`);
}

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
const languageManuallySet = ref(false);
const styleManuallySet = ref(false);
const language = ref<"zh" | "en">(isEn.value ? "en" : "zh");
// null = 列表未加载成功 → 渲染内置两项（降级）；非 null = 渲染动态下拉
const styleOptions = ref<StyleOption[] | null>(null);
const serverDefaultStyleId = ref<string | null>(null);
const citationStyle = ref(isEn.value ? "apa" : "gbt7714");

function pickPreferredStyle(
    options: readonly StyleOption[],
    defaultStyleId: string | null | undefined,
    preferEnglish: boolean,
): string {
    if (preferEnglish) {
        const apa7 = options.find((option) => option.style_id.toLowerCase() === "apa-7th");
        if (apa7) return apa7.style_id;
        const apaExact = options.find((option) => option.style_id.toLowerCase() === "apa");
        if (apaExact) return apaExact.style_id;
        const apaAny = options.find((option) => /^apa\b/i.test(option.style_id));
        if (apaAny) return apaAny.style_id;
    }
    const preferred = options.find((option) => option.style_id === defaultStyleId);
    return preferred ? preferred.style_id : options[0].style_id;
}

function selectOutputLanguage(next: "zh" | "en") {
    language.value = next;
    languageManuallySet.value = true;
}

function selectCitationStyle(next: string) {
    citationStyle.value = next;
    styleManuallySet.value = true;
}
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
const sourceMode = computed<"online" | "library" | "manual" | "offline">(() => {
    if (offlineDataset.value) return "offline";
    if (manualCollect.value) return "manual";
    if (useReferenceLibrary.value) return "library";
    return "online";
});

function selectSourceMode(mode: "online" | "library" | "manual") {
    if (mode === "library" && libraryCount.value === 0) return;
    offlineDataset.value = false;
    useReferenceLibrary.value = mode === "library";
    manualCollect.value = mode === "manual";
}

const sourceModeLabel = computed(() => {
    if (manualCollect.value) return t("tasks.create.sourceModeSummaries.manual");
    if (useReferenceLibrary.value) return t("tasks.create.sourceModeSummaries.library");
    if (offlineDataset.value) return t("tasks.create.sourceModeSummaries.offline");
    return t("tasks.create.sourceModeSummaries.online");
});
watch(
    () => selectedDocuments.value.length,
    (len, prev) => {
        if (len > 0 && prev === 0) {
            documentsExpanded.value = true;
            advancedOpen.value = true;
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
const KNOWN_CREDENTIAL_PROVIDERS = new Set([
    "deepseek",
    "openai",
    "moonshot",
    "qwen",
    "siliconflow",
    "glm",
    "custom",
]);

function credentialProviderLabel(item: LLMCredentialInfo): string {
    if (isEn.value && KNOWN_CREDENTIAL_PROVIDERS.has(item.provider)) {
        return t(`settings.providerSelect.fallbackLabels.${item.provider}`);
    }
    return item.provider_label;
}

const usableCredentialOptions = computed<SelectOption[]>(() =>
    usableCredentials.value.map((item) => ({
        value: item.credential_id,
        label: isEn.value
            ? `${item.name} (${credentialProviderLabel(item)} · ${item.model})`
            : `${item.name}（${item.provider_label} · ${item.model}）`,
    })),
);
const styleSelectOptions = computed<SelectOption[]>(() =>
    (styleOptions.value ?? []).map((style) => ({
        value: style.style_id,
        label: `${style.title}${style.source === "custom" ? t("tasks.create.customStyleSuffix") : ""}`,
    })),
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
        languageManuallySet.value = true;
    }
    if (values.citationStyle) {
        citationStyle.value = values.citationStyle;
        styleManuallySet.value = true;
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
    const knownSourceValues = new Set(sourceOptions.value.map((option) => option.value));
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
    applyDraft(saved.values);
    restoredFromDraft.value = true;
    restoredSource.value = "local";
    syncedRevision.value = saved.syncedRevision;
    lastSyncedFingerprint.value = saved.dirty ? "" : draftFingerprint(saved.values);
    draftDirty.value = saved.dirty;
    toastInfo(t("tasks.create.draftStashedRestoredToast"));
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
    toastInfo(t("tasks.create.draftCloudLoadedToast"));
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
    const option = sourceOptions.value.find((item) => item.value === value);
    if (!option) return;
    if (option.requiresWanfangKey && !hasWanfangKey.value) {
        toastInfo(t("tasks.create.wanfangNeedKeyToast"));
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
    languageManuallySet.value = false;
    styleManuallySet.value = false;
    language.value = isEn.value ? "en" : "zh";
    citationStyle.value = styleOptions.value
        ? pickPreferredStyle(styleOptions.value, serverDefaultStyleId.value, isEn.value)
        : isEn.value
          ? "apa"
          : "gbt7714";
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
    toastInfo(t("tasks.create.draftRestoredToast"));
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
    toastInfo(t("tasks.create.draftClearedToast"), {
        duration: DISCARD_UNDO_MS,
        action: {
            label: t("tasks.create.draftUndo"),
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
            serverDefaultStyleId.value = data.default_style_id ?? options[0].style_id;
            // 草稿恢复或用户已手动选择的引用格式优先；否则按当前语言选默认项（英文优先 apa/apa-7th）
            const restoredStyleStillValid =
                restoredFromDraft.value &&
                options.some((option) => option.style_id === citationStyle.value);
            if (!restoredStyleStillValid && !styleManuallySet.value) {
                citationStyle.value = pickPreferredStyle(
                    options,
                    data.default_style_id,
                    isEn.value,
                );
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

// 界面语言运行时热切换：若未恢复草稿且用户未手动改过输出语言/引文样式，则自动跟随（决策 4.B）
watch(isEn, (en) => {
    if (!restoredFromDraft.value && !languageManuallySet.value) {
        language.value = en ? "en" : "zh";
    }
    if (!restoredFromDraft.value && !styleManuallySet.value) {
        citationStyle.value = styleOptions.value
            ? pickPreferredStyle(styleOptions.value, serverDefaultStyleId.value, en)
            : en
              ? "apa"
              : "gbt7714";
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
        toastInfo(t("tasks.create.docsRestoredToast"));
        return;
    }
    const clamped = Math.min(cap, Math.max(DOC_MIN, Math.round(raw)));
    if (clamped !== raw) {
        maxDocuments.value = clamped;
        toastInfo(t("tasks.create.docsClampedToast", { min: DOC_MIN, max: cap }));
    }
}

/** 更多设置摘要标签：未展开时也能一眼确认核心生效配置 */
const advancedSummary = computed(() => {
    if (isVerifyCitations.value) {
        const modelLabel =
            modelSource.value === "byok" && selectedCredentialInfo.value
                ? t("tasks.create.summary.byokPrefix", { name: selectedCredentialInfo.value.name })
                : t("tasks.create.platformModel");
        const docsLabel = selectedDocuments.value.length
            ? t("tasks.create.summary.kbDocs", { count: selectedDocuments.value.length })
            : t("tasks.create.summary.kbAny");
        return `${modelLabel} · ${docsLabel}`;
    }
    const langLabel = language.value === "zh" ? t("tasks.create.langZh") : t("tasks.create.langEn");
    const styleTitle =
        styleOptions.value?.find((item) => item.style_id === citationStyle.value)
            ?.title ??
        BUILT_IN_STYLES.find((item) => item.style_id === citationStyle.value)
            ?.title ??
        citationStyle.value;
    const modelLabel =
        modelSource.value === "byok" && selectedCredentialInfo.value
            ? t("tasks.create.summary.byokPrefix", { name: selectedCredentialInfo.value.name })
            : t("tasks.create.platformModel");
    const parts: string[] = [];
    if (!fullTextDisabled.value) {
        parts.push(
            fullText.value ? t("tasks.create.summary.fullTextOn") : t("tasks.create.summary.fullTextOff"),
        );
    }
    parts.push(modelLabel, langLabel, styleTitle);
    if (selectedDocuments.value.length > 0) {
        parts.push(t("tasks.create.summary.kbDocs", { count: selectedDocuments.value.length }));
    }
    if (verifyReferences.value) {
        parts.push(t("tasks.create.summary.verify"));
    }
    if (dateFrom.value || dateTo.value) {
        parts.push(
            `${dateFrom.value || t("tasks.create.summary.dateOpenStart")} ~ ${dateTo.value || t("tasks.create.summary.dateOpenEnd")}`,
        );
    }
    if (offlineDataset.value) {
        parts.push(t("tasks.create.summary.offline"));
    }
    return parts.join(" · ");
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
        toastWarning(t("tasks.create.keywordsTooManyToast", { max: KEYWORD_MAX }));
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
            (err as Error).message || t("tasks.create.aiSplitFailed");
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
        suggestError.value = t("tasks.create.aiMaxKeywords", { max: KEYWORD_MAX });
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
        toastWarning(t("tasks.create.seedsTooManyToast", { max: SEED_MAX }));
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
            mark("draft", t("tasks.create.validation.verifyDraftRequired"));
        }
        const trimmedTopic = topic.value.trim();
        if (
            trimmedTopic &&
            (trimmedTopic.length < TOPIC_MIN || trimmedTopic.length > TOPIC_MAX)
        ) {
            mark("topic", t("tasks.create.validation.topicLength", { min: TOPIC_MIN, max: TOPIC_MAX }));
        }
        if (selectedDocuments.value.length > DOC_MAX) {
            messages.push(t("tasks.create.validation.maxKbDocs", { max: DOC_MAX }));
        }
        if (modelSource.value === "byok" && !selectedCredentialInfo.value) {
            mark("model", t("tasks.create.validation.byokRequired"));
        }
        return { messages, fields, firstField };
    }

    const trimmedTopic = topic.value.trim();
    if (trimmedTopic.length < TOPIC_MIN || trimmedTopic.length > TOPIC_MAX) {
        mark("topic", t("tasks.create.validation.topicLength", { min: TOPIC_MIN, max: TOPIC_MAX }));
    }
    const effectiveKeywords = mergeBatchItems(keywords.value, keywordDraft.value);
    const effectiveSeeds = mergeBatchItems(seedDois.value, seedDraft.value);
    if (isCitationSnowballing.value && effectiveSeeds.length > SEED_MAX) {
        mark("seed", t("tasks.create.validation.maxSeeds", { max: SEED_MAX }));
    }
    if (effectiveKeywords.length > KEYWORD_MAX) {
        mark("keyword", t("tasks.create.validation.maxKeywords", { max: KEYWORD_MAX }));
    }
    const documents = Number(maxDocuments.value);
    const maxAllowed = effectiveDocMax.value;
    if (
        !Number.isFinite(documents) ||
        documents < DOC_MIN ||
        documents > maxAllowed
    ) {
        mark("maxDocuments", t("tasks.create.validation.maxDocsRange", { min: DOC_MIN, max: maxAllowed }));
    }
    if (dateFrom.value && dateTo.value && dateFrom.value > dateTo.value) {
        mark("dateRange", t("tasks.create.validation.dateOrder"));
    }
    if (selectedDocuments.value.length > DOC_MAX) {
        messages.push(t("tasks.create.validation.maxKbDocs", { max: DOC_MAX }));
    }
    // 显式选了「自带模型」就必须选到具体一把：不让它静默回退平台（违背 BYOK 原则）
    if (modelSource.value === "byok" && !selectedCredentialInfo.value) {
        mark("model", t("tasks.create.validation.byokRequired"));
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
    return t("tasks.create.verifyDefaultTopic");
}

async function handleSubmit() {
    if (props.pending) return;
    const result = validate();
    validationMessages.value = result.messages;
    validationErrorFields.value = result.fields;
    if (result.messages.length > 0) {
        if ((result.firstField === "dateRange" || result.firstField === "model") && !advancedOpen.value) {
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
            keywords: [t("tasks.create.verifyDefaultKeyword")],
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

    const effectiveKeywords = mergeBatchItems(keywords.value, keywordDraft.value);
    const effectiveSeeds = mergeBatchItems(seedDois.value, seedDraft.value).slice(0, SEED_MAX);
    // 关键词留空时自动用研究课题（或种子/衍生模式空数组）兜底，不拦截创建流程
    const resolvedKeywords =
        effectiveKeywords.length > 0
            ? effectiveKeywords
            : isCitationSnowballing.value && effectiveSeeds.length > 0
              ? effectiveSeeds
              : sourceTaskId.value
                ? []
                : [topic.value.trim().slice(0, 60)];
    const payload: TaskCreate = {
        topic: topic.value.trim(),
        keywords: resolvedKeywords,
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
        ...(ideaSummary.value ? { idea_summary: ideaSummary.value } : {}),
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
        data-test="task-create-form"
        class="flex max-h-[min(88vh,760px)] min-w-0 flex-col"
        @submit.prevent
        @keydown="onFormKeydown"
        @input.capture="markDraftDirty"
        @change.capture="markDraftDirty"
        @click.capture="markDraftDirty"
    >
        <!-- Sticky 顶栏 -->
        <header class="flex shrink-0 items-center justify-between gap-3 border-b border-border/70 px-5 py-3.5 dark:border-white/[0.07]">
            <h2 class="text-[15px] font-semibold tracking-tight text-foreground">
                {{ t("tasks.create.dialogTitle") }}
            </h2>
            <button
                type="button"
                data-test="task-create-close"
                :aria-label="t('tasks.create.closeAria')"
                class="inline-flex size-7 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                @click="emit('cancel')"
            >
                <X :size="15" aria-hidden="true" />
            </button>
        </header>

        <!-- 可滚动表单主体 -->
        <div class="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-4">
            <!-- 校验/提交错误横幅 -->
            <div ref="formBannerRef" class="scroll-mt-4">
                <ErrorBanner
                    v-if="validationMessages.length"
                    :message="validationMessages.join(isEn ? '; ' : '；')"
                    testid="validation-error"
                    @dismiss="validationMessages = []"
                />
                <ErrorBanner
                    :message="props.error"
                    testid="form-error"
                    @dismiss="emit('dismissError')"
                />
                <p
                    v-if="props.showByokHint && props.error"
                    data-test="form-error-byok-link"
                    class="mt-1.5 flex flex-wrap items-center gap-1 text-xs text-muted-foreground"
                >
                    <span>{{ t("tasks.create.byokHintPrefix") }}</span>
                    <a
                        href="/settings/models"
                        class="font-medium text-primary underline underline-offset-2 hover:opacity-85"
                    >
                        {{ t("tasks.create.byokHintLink") }}
                    </a>
                    <span>{{ t("tasks.create.byokHintSuffix") }}</span>
                </p>
            </div>

            <!-- 跨设备草稿冲突提示条（Issue #68） -->
            <div
                v-if="draftConflict"
                data-test="draft-conflict-banner"
                role="alert"
                class="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-warning/40 bg-warning/10 px-3 py-2 text-xs text-foreground"
            >
                <span>{{ t("tasks.create.draftConflictBanner", { revision: draftConflict.revision }) }}</span>
                <div class="flex items-center gap-2">
                    <button
                        type="button"
                        data-test="draft-conflict-use-cloud"
                        class="font-medium text-primary underline underline-offset-2 hover:opacity-85"
                        @click="resolveConflictUseCloud"
                    >
                        {{ t("tasks.create.draftUseCloud") }}
                    </button>
                    <button
                        type="button"
                        data-test="draft-conflict-use-local"
                        class="font-medium text-foreground underline underline-offset-2 hover:opacity-85"
                        @click="resolveConflictUseLocal"
                    >
                        {{ t("tasks.create.draftUseLocal") }}
                    </button>
                </div>
            </div>

            <!-- 外部选题/开题意图进入时暂存旧草稿提示 -->
            <div
                v-if="stashedDraft"
                data-test="draft-stashed-notice"
                role="status"
                class="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-muted/40 px-3 py-2 text-xs text-muted-foreground"
            >
                <span>{{ t("tasks.create.draftStashedBanner") }}</span>
                <div class="flex items-center gap-3">
                    <button
                        type="button"
                        data-test="draft-restore-stashed"
                        class="text-primary underline underline-offset-2 hover:opacity-85"
                        @click="restoreStashedDraft"
                    >
                        {{ t("tasks.create.draftRestoreStashed") }}
                    </button>
                    <button
                        type="button"
                        data-test="draft-dismiss-stashed"
                        class="text-muted-foreground underline underline-offset-2 hover:text-foreground"
                        @click="stashedDraft = null"
                    >
                        {{ t("tasks.create.draftIgnoreStashed") }}
                    </button>
                </div>
            </div>

            <!-- 草稿恢复提示 -->
            <div
                v-if="restoredFromDraft"
                data-test="draft-restored"
                role="status"
                class="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-muted/40 px-3 py-2 text-xs text-muted-foreground"
            >
                <span>
                    {{
                        restoredSource === "cloud"
                            ? t("tasks.create.draftRestoredCloud")
                            : t("tasks.create.draftRestoredLocal")
                    }}
                </span>
                <button
                    type="button"
                    data-test="draft-discard"
                    class="text-primary underline underline-offset-2 hover:opacity-85"
                    @click="discardDraft"
                >
                    {{ t("tasks.create.draftDiscard") }}
                </button>
            </div>

            <!-- 开题报告衍生提示（Phase 2） -->
            <div
                v-if="sourceTaskId"
                data-test="proposal-inherit-hint"
                role="status"
                class="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-primary/30 bg-primary/5 px-3 py-2 text-xs text-foreground"
            >
                <span>{{ t("tasks.create.proposalInheritBanner") }}</span>
                <button
                    type="button"
                    data-test="proposal-detach"
                    class="text-primary underline underline-offset-2 hover:opacity-85"
                    @click="sourceTaskId = null"
                >
                    {{ t("tasks.create.proposalDetach") }}
                </button>
            </div>

            <!-- ① 工作流模式（1 行分段 Tab + 单行说明） -->
            <div class="space-y-1.5">
                <div
                    role="radiogroup"
                    :aria-label="t('tasks.create.workflowLabel')"
                    class="grid grid-cols-2 gap-1 rounded-xl border border-border/80 bg-muted/45 p-1 sm:grid-cols-5 dark:border-white/[0.07] dark:bg-white/[0.03]"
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
                            'inline-flex h-8 items-center justify-center gap-1.5 rounded-lg px-2 text-xs font-medium whitespace-nowrap transition-[background-color,color,box-shadow] duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                            workflowPreset === preset.id
                                ? 'bg-background text-foreground shadow-xs ring-1 ring-primary/35 dark:bg-[#1C2230] dark:ring-[#4F7DF3]/45'
                                : 'text-muted-foreground hover:text-foreground',
                        ]"
                        @click="selectPreset(preset.id)"
                        @keydown="onPresetKeydown($event, index)"
                    >
                        <span
                            v-if="workflowPreset === preset.id"
                            class="size-1.5 shrink-0 rounded-full bg-primary"
                            aria-hidden="true"
                        />
                        <span>{{ presetTabLabel(preset.id) }}</span>
                    </button>
                </div>
                <p class="px-0.5 text-xs leading-relaxed text-muted-foreground">
                    {{ activePreset.description }}
                </p>
            </div>

            <!-- ② 研究课题 -->
            <div class="grid gap-1.5">
                <Label for="task-topic" class="text-xs font-medium text-foreground">
                    {{ isVerifyCitations ? t("tasks.create.verifyTopicLabel") : t("tasks.create.topicFieldLabel") }}
                </Label>
                <Input
                    id="task-topic"
                    v-model="topic"
                    data-test="topic"
                    type="text"
                    :minlength="TOPIC_MIN"
                    :maxlength="TOPIC_MAX"
                    :placeholder="activePreset.topicPlaceholder"
                    :class="[
                        'h-10 rounded-lg text-sm dark:bg-[#0B0D12]',
                        validationErrorFields.has('topic') ? ERROR_RING_CLASS : '',
                    ]"
                />
                <p
                    v-if="ideaSummary"
                    class="rounded-lg border border-primary/20 bg-primary/5 px-3 py-2 text-xs leading-5 text-muted-foreground"
                    data-test="idea-summary-hint"
                >
                    <span class="font-medium text-foreground">{{ t("tasks.create.ideaSummaryPrefix") }}</span>
                    <span class="line-clamp-3">{{ ideaSummary }}</span>
                </p>
            </div>

            <!-- 验证引用专属：待核验草稿 -->
            <div v-if="isVerifyCitations" class="grid gap-1.5">
                <Label for="task-draft-text" class="text-xs font-medium text-foreground">
                    {{ t("tasks.create.draftTextLabel") }}
                </Label>
                <textarea
                    id="task-draft-text"
                    v-model="draftText"
                    data-test="draft-text"
                    rows="7"
                    maxlength="30000"
                    :placeholder="t('tasks.create.draftTextPlaceholder')"
                    :class="[
                        'flex min-h-[10rem] w-full rounded-lg border border-input bg-background px-3 py-2 text-sm shadow-2xs transition-colors placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring dark:bg-[#0B0D12]',
                        validationErrorFields.has('draft') ? ERROR_RING_CLASS : '',
                    ]"
                />
                <p class="text-xs text-muted-foreground">
                    {{ t("tasks.create.draftTextHint") }}
                </p>
            </div>

            <template v-if="!isVerifyCitations">
                <!-- 引文滚雪球专属：种子论文与扩展方向 -->
                <div
                    v-if="isCitationSnowballing"
                    class="grid gap-2.5 rounded-xl border border-border/80 bg-muted/20 p-3 dark:bg-[#0D1016]"
                >
                    <div class="grid gap-1.5" @keydown.capture="onSeedDoiKeydown">
                        <Label for="task-seed-doi" class="text-xs font-medium text-foreground">
                            {{ t("tasks.create.seedDoiLabel", { max: SEED_MAX }) }}
                        </Label>
                        <div class="flex items-center gap-2">
                            <Input
                                id="task-seed-doi"
                                v-model="seedDraft"
                                data-test="seed-doi-input"
                                type="text"
                                :placeholder="t('tasks.create.seedDoiPlaceholder')"
                                :class="['h-9 flex-1 rounded-lg text-sm dark:bg-[#0B0D12]', validationErrorFields.has('seed') ? ERROR_RING_CLASS : '']"
                                @blur="addSeedDoi"
                            />
                            <Button
                                type="button"
                                variant="outline"
                                size="sm"
                                data-test="seed-doi-add-btn"
                                class="h-9 shrink-0 rounded-lg"
                                @click="addSeedDoi"
                            >
                                <Plus :size="14" aria-hidden="true" />
                                <span>{{ t("tasks.create.addBtn") }}</span>
                            </Button>
                        </div>
                        <ul v-if="seedDois.length" class="flex flex-wrap gap-1.5 pt-0.5">
                            <li
                                v-for="seed in seedDois"
                                :key="seed"
                                class="inline-flex items-center gap-1 rounded-md bg-secondary px-2 py-0.5 text-xs text-secondary-foreground"
                            >
                                <span>{{ seed }}</span>
                                <button
                                    type="button"
                                    class="rounded-sm text-muted-foreground transition-colors hover:text-foreground"
                                    :aria-label="t('tasks.create.removeSeedAria', { seed })"
                                    @click="removeSeedDoi(seed)"
                                >
                                    <X :size="12" aria-hidden="true" />
                                </button>
                            </li>
                        </ul>
                    </div>

                    <div class="flex flex-wrap items-center justify-between gap-2">
                        <span class="text-xs font-medium text-foreground">{{ t("tasks.create.snowballDirectionLabel") }}</span>
                        <div
                            class="inline-flex flex-wrap gap-1 rounded-lg border border-border/70 bg-muted/45 p-0.5"
                            role="group"
                            :aria-label="t('tasks.create.snowballDirectionAria')"
                        >
                            <button
                                v-for="option in [
                                    { value: 'both', label: t('tasks.create.snowballDirections.both') },
                                    { value: 'backward', label: t('tasks.create.snowballDirections.backward') },
                                    { value: 'forward', label: t('tasks.create.snowballDirections.forward') },
                                ] as const"
                                :key="option.value"
                                type="button"
                                :data-test="`snowball-dir-${option.value}`"
                                :aria-pressed="snowballDirection === option.value"
                                :class="[
                                    'rounded-md px-2.5 py-1 text-xs font-medium transition-colors',
                                    snowballDirection === option.value
                                        ? 'bg-background text-foreground shadow-xs'
                                        : 'text-muted-foreground hover:text-foreground',
                                ]"
                                @click="snowballDirection = option.value"
                            >
                                {{ option.label }}
                            </button>
                        </div>
                    </div>
                </div>

                <!-- ③ 关键词一体化标签输入盒（选填，留空按课题自动检索） -->
                <div class="grid gap-1.5">
                    <div class="flex items-baseline justify-between gap-2">
                        <Label for="task-keyword" class="text-xs font-medium text-foreground">
                            {{ t("tasks.create.keywordsFieldLabel") }}
                            <span class="ml-1 font-normal text-muted-foreground">
                                {{ t("tasks.create.keywordsOptionalHint", { max: KEYWORD_MAX }) }}
                            </span>
                        </Label>
                    </div>
                    <div
                        :class="[
                            'flex min-h-10 flex-wrap items-center gap-1.5 rounded-lg border border-input bg-background px-2.5 py-1.5 shadow-2xs transition-[border-color,box-shadow] focus-within:border-primary/60 focus-within:ring-2 focus-within:ring-primary/15 dark:bg-[#0B0D12]',
                            validationErrorFields.has('keyword') ? ERROR_RING_CLASS : '',
                        ]"
                        @keydown.capture="onKeywordKeydown"
                    >
                        <span
                            v-for="keyword in keywords"
                            :key="keyword"
                            class="inline-flex items-center gap-1 rounded-md border border-border/80 bg-muted/65 px-2 py-0.5 text-xs text-foreground dark:bg-white/[0.07]"
                        >
                            <span>{{ keyword }}</span>
                            <button
                                type="button"
                                class="rounded-sm text-muted-foreground transition-colors hover:text-foreground"
                                :aria-label="t('tasks.create.removeKeywordAria', { keyword })"
                                @click="removeKeyword(keyword)"
                            >
                                <X :size="11" aria-hidden="true" />
                            </button>
                        </span>
                        <input
                            id="task-keyword"
                            v-model="keywordDraft"
                            data-test="keyword-input"
                            type="text"
                            :placeholder="keywords.length ? t('tasks.create.keywordsInputMore') : t('tasks.create.keywordsInputEmpty')"
                        :class="[
                            'min-w-[140px] flex-1 border-0 bg-transparent py-0.5 text-sm text-foreground outline-none placeholder:text-muted-foreground/70',
                            validationErrorFields.has('keyword') ? ERROR_RING_CLASS : '',
                        ]"
                            @blur="addKeyword"
                        />
                        <div class="ml-auto flex shrink-0 items-center gap-1.5">
                            <button
                                v-if="keywordDraft.trim()"
                                type="button"
                                data-test="keyword-add-btn"
                                :title="t('tasks.create.addKeywordAria')"
                                :aria-label="t('tasks.create.addKeywordAria')"
                                class="inline-flex h-6 items-center gap-0.5 rounded-md border border-border px-1.5 text-[11px] font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                                @click="addKeyword"
                            >
                                <Plus :size="12" aria-hidden="true" />
                                <span>{{ t("tasks.create.addBtn") }}</span>
                            </button>
                            <button
                                v-else
                                type="button"
                                data-test="keyword-add-btn"
                                :aria-label="t('tasks.create.addKeywordAria')"
                                :title="t('tasks.create.addKeywordAria')"
                                class="inline-flex size-6 items-center justify-center rounded-md text-muted-foreground/70 transition-colors hover:bg-muted hover:text-foreground"
                                @click="addKeyword"
                            >
                                <Plus :size="13" aria-hidden="true" />
                            </button>
                            <button
                                type="button"
                                data-test="suggest-keywords-btn"
                                :disabled="!canSuggestKeywords"
                                class="inline-flex h-6 items-center gap-1 rounded-md border border-primary/30 bg-primary/10 px-2 text-xs font-medium text-primary transition-colors hover:bg-primary/15 disabled:cursor-not-allowed disabled:opacity-45"
                                @click="handleSuggestKeywords(false)"
                            >
                                <Loader2
                                    v-if="suggestingKeywords"
                                    class="size-3 animate-spin motion-reduce:animate-none"
                                    aria-hidden="true"
                                />
                                <Sparkles v-else class="size-3" aria-hidden="true" />
                                <span>{{ suggestingKeywords ? t("tasks.create.aiSplitting") : t("tasks.create.aiSplitShort") }}</span>
                            </button>
                        </div>
                    </div>

                    <!-- AI 候选关键词芯片区（Issue #70） -->
                    <div
                        v-if="suggestedKeywords.length"
                        data-test="suggested-keywords-panel"
                        class="rounded-lg border border-border/70 bg-muted/30 p-2.5 dark:bg-[#0D1016]"
                    >
                        <div class="mb-2 flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
                            <span>{{ t("tasks.create.aiSuggestBanner") }}</span>
                            <div class="flex items-center gap-2">
                                <button
                                    type="button"
                                    data-test="apply-all-suggestions"
                                    class="font-medium text-primary hover:underline"
                                    @click="applyAllSuggestions"
                                >
                                    {{ t("tasks.create.applyAllSuggestions") }}
                                </button>
                                <button
                                    type="button"
                                    data-test="refresh-suggestions"
                                    class="hover:text-foreground disabled:opacity-50"
                                    :disabled="suggestingKeywords"
                                    @click="handleSuggestKeywords(true)"
                                >
                                    {{ t("tasks.create.refreshSuggestions") }}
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
                                        : 'border-border bg-background text-foreground hover:bg-muted'
                                "
                                @click="toggleSuggestedKeyword(item.term)"
                            >
                                <Check v-if="isKeywordSelected(item.term)" class="size-3" aria-hidden="true" />
                                <span>{{ item.term }}</span>
                                <span class="text-[10px] opacity-60">{{ item.lang === "en" ? t("tasks.create.langChipEn") : t("tasks.create.langChipZh") }}</span>
                            </button>
                        </div>
                        <p
                            v-if="suggestedSearchQueries.length"
                            data-test="suggested-search-queries"
                            class="mt-2 text-[11px] text-muted-foreground"
                        >
                            {{ t("tasks.create.suggestedQueriesSummary", { count: suggestedSearchQueries.length }) }}
                        </p>
                    </div>
                    <p v-if="suggestError" data-test="suggest-error" class="text-xs text-destructive">
                        {{ suggestError }}
                    </p>
                </div>

                <!-- ④ 左右并排「文献来源（3 选 1）」与「文献数（5 / 10 / 20 篇 + 自定义数值）」 -->
                <div class="grid gap-3 sm:grid-cols-[1fr_auto] sm:items-start">
                    <div class="grid min-w-0 gap-1.5">
                        <div class="flex items-center justify-between gap-2">
                            <span class="text-xs font-medium text-foreground">{{ t("tasks.create.sourceLabel") }}</span>
                            <span
                                v-if="offlineDataset"
                                class="inline-flex items-center gap-1.5 rounded-full border border-warning/35 bg-warning/10 px-2 py-0.5 text-[11px] text-warning"
                            >
                                <span>{{ t("tasks.create.sourceModeOfflineBadge") }}</span>
                                <button
                                    type="button"
                                    class="font-medium underline underline-offset-2 hover:opacity-80"
                                    @click="selectSourceMode('online')"
                                >
                                    {{ t("tasks.create.switchToOnline") }}
                                </button>
                            </span>
                        </div>
                        <div
                            role="radiogroup"
                            :aria-label="t('tasks.create.sourceLabel')"
                            class="grid h-9 grid-cols-3 gap-1 rounded-lg border border-border/80 bg-muted/40 p-1 dark:border-white/[0.07] dark:bg-[#0B0D12]"
                        >
                            <button
                                type="button"
                                role="radio"
                                data-test="source-mode-online"
                                :aria-checked="sourceMode === 'online'"
                                :class="[
                                    'flex items-center justify-center rounded-md px-2 text-xs font-medium whitespace-nowrap transition-colors',
                                    sourceMode === 'online'
                                        ? 'bg-background text-primary shadow-2xs ring-1 ring-primary/35 dark:bg-[#1B2231] dark:text-foreground dark:ring-[#4F7DF3]/55'
                                        : 'text-muted-foreground hover:text-foreground',
                                ]"
                                @click="selectSourceMode('online')"
                            >
                                {{ t("tasks.create.sourceModes.online") }}
                            </button>
                            <button
                                type="button"
                                role="radio"
                                data-test="source-mode-library"
                                :disabled="libraryCount === 0"
                                :aria-checked="sourceMode === 'library'"
                                :title="libraryCount === 0 ? t('tasks.create.sourceModeTitles.libraryEmpty') : t('tasks.create.sourceModeTitles.libraryReady')"
                                :class="[
                                    'flex items-center justify-center gap-1 rounded-md px-2 text-xs font-medium whitespace-nowrap transition-colors disabled:cursor-not-allowed disabled:opacity-45',
                                    sourceMode === 'library'
                                        ? 'bg-background text-primary shadow-2xs ring-1 ring-primary/35 dark:bg-[#1B2231] dark:text-foreground dark:ring-[#4F7DF3]/55'
                                        : 'text-muted-foreground hover:text-foreground',
                                ]"
                                @click="selectSourceMode('library')"
                            >
                                <span>{{ t("tasks.create.sourceModes.library") }}</span>
                                <span
                                    v-if="libraryCount !== null && libraryCount > 0"
                                    class="text-[10px] opacity-70 tabular-nums"
                                >
                                    {{ libraryCount }}
                                </span>
                            </button>
                            <button
                                type="button"
                                role="radio"
                                data-test="source-mode-manual"
                                :aria-checked="sourceMode === 'manual'"
                                :class="[
                                    'flex items-center justify-center rounded-md px-2 text-xs font-medium whitespace-nowrap transition-colors',
                                    sourceMode === 'manual'
                                        ? 'bg-background text-primary shadow-2xs ring-1 ring-primary/35 dark:bg-[#1B2231] dark:text-foreground dark:ring-[#4F7DF3]/55'
                                        : 'text-muted-foreground hover:text-foreground',
                                ]"
                                @click="selectSourceMode('manual')"
                            >
                                {{ t("tasks.create.sourceModes.manual") }}
                            </button>
                        </div>

                        <!-- 按所选来源展示极简状态或引导提示（保留既有契约 hook） -->
                        <p
                            v-if="sourceMode === 'library' || libraryCount === 0"
                            data-test="reference-library-label"
                            class="text-xs leading-relaxed text-muted-foreground"
                        >
                            <template v-if="libraryCount === 0">
                                {{ t("tasks.create.libraryEmptyHint") }}
                                <a
                                    href="/references/import"
                                    class="text-primary underline underline-offset-2 hover:opacity-85"
                                    @click.prevent="goToImport()"
                                >
                                    {{ t("tasks.create.goToImportLink") }}
                                </a>
                                <span data-test="import-draft-hint">{{ t("tasks.create.importDraftHint") }}</span>
                            </template>
                            <template v-else>
                                {{
                                    t("tasks.create.libraryReadyHint", {
                                        count:
                                            libraryCount === null
                                                ? t("tasks.create.libraryCountLoading")
                                                : t("tasks.create.libraryCountItems", { count: libraryCount }),
                                    })
                                }}
                            </template>
                        </p>
                        <p
                            v-else-if="sourceMode === 'manual'"
                            data-test="manual-collect-exclusive-hint"
                            class="text-xs leading-relaxed text-muted-foreground"
                        >
                            {{ t("tasks.create.manualCollectHint") }}
                        </p>
                        <p
                            data-test="source-mode-summary"
                            class="sr-only"
                        >
                            {{ sourceModeLabel }}
                        </p>
                    </div>

                    <div class="grid gap-1.5">
                        <div class="flex items-baseline justify-between gap-2">
                            <Label for="task-documents" class="text-xs font-medium text-foreground">
                                {{ t("tasks.create.maxDocsFieldLabel") }}
                            </Label>
                            <span
                                v-if="effectiveDocMax < DOC_MAX"
                                data-test="platform-doc-limit-hint"
                                class="text-[11px] text-muted-foreground tabular-nums"
                            >
                                {{ t("tasks.create.maxDocsLimitHint", { max: effectiveDocMax }) }}
                            </span>
                        </div>
                        <div
                            class="inline-flex h-9 items-center gap-1 rounded-lg border border-border/80 bg-muted/40 p-1 dark:border-white/[0.07] dark:bg-[#0B0D12]"
                            role="group"
                            :aria-label="t('tasks.create.maxDocsPresetAria')"
                        >
                            <button
                                v-for="presetCount in maxDocPresets"
                                :key="presetCount"
                                type="button"
                                :data-test="`max-docs-chip-${presetCount}`"
                                :aria-pressed="Number(maxDocuments) === presetCount"
                                :class="[
                                    'h-7 rounded-md px-2.5 text-xs font-medium whitespace-nowrap tabular-nums transition-colors',
                                    Number(maxDocuments) === presetCount
                                        ? 'bg-background text-primary shadow-2xs ring-1 ring-primary/35 dark:bg-[#1B2231] dark:text-foreground dark:ring-[#4F7DF3]/55'
                                        : 'text-muted-foreground hover:text-foreground',
                                ]"
                                @click="maxDocuments = presetCount"
                            >
                                {{ t("tasks.create.docsUnit", { n: presetCount }) }}
                            </button>
                            <span class="mx-0.5 h-4 w-px bg-border/80" aria-hidden="true" />
                            <input
                                id="task-documents"
                                v-model="maxDocuments"
                                data-test="max-documents"
                                type="number"
                                min="1"
                                :max="effectiveDocMax"
                                :aria-label="t('tasks.create.maxDocsCustomAria')"
                                :class="[
                                    'h-7 w-12 rounded-md border border-transparent bg-transparent px-1 text-center text-xs font-medium text-foreground tabular-nums outline-none transition-colors hover:bg-muted/60 focus:border-input focus:bg-background',
                                    validationErrorFields.has('maxDocuments') ? ERROR_RING_CLASS : '',
                                ]"
                                @blur="clampMaxDocuments"
                            />
                        </div>
                    </div>
                </div>
            </template>

            <!-- ⑤ 底部单行折叠「更多设置」（keep-mounted 常驻 DOM 保证草稿与无障碍兼容） -->
            <div class="rounded-xl border border-border/80 bg-muted/20 dark:border-white/[0.08] dark:bg-[#0F1218]">
                <button
                    type="button"
                    data-test="toggle-advanced-options"
                    :aria-expanded="advancedOpen"
                    class="flex w-full items-center justify-between gap-3 rounded-xl px-3.5 py-2.5 text-left text-xs transition-colors hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    @click="advancedOpen = !advancedOpen"
                >
                    <span class="shrink-0 font-medium text-foreground">
                        {{ isVerifyCitations ? t("tasks.create.moreSettingsVerify") : t("tasks.create.moreSettings") }}
                    </span>
                    <span class="flex min-w-0 items-center gap-1.5 text-muted-foreground">
                        <span
                            :class="[
                                'truncate',
                                verifyReferences || dateFrom || dateTo || offlineDataset
                                    ? 'font-medium text-primary'
                                    : '',
                            ]"
                        >
                            {{ advancedSummary }}
                        </span>
                        <ChevronDown
                            :size="14"
                            class="shrink-0 transition-transform duration-150 motion-reduce:transition-none"
                            :class="advancedOpen ? 'rotate-180' : 'rotate-0'"
                            aria-hidden="true"
                        />
                    </span>
                </button>

                <AnimatedCollapse :open="advancedOpen" keep-mounted>
                    <div class="space-y-4 border-t border-border/70 px-3.5 py-3.5 dark:border-white/[0.07]">
                        <!-- 分组 1：检索源与全文（仅非验证引用模式） -->
                        <div v-if="!isVerifyCitations" class="space-y-3">
                            <div
                                v-if="!useReferenceLibrary && !offlineDataset && !manualCollect"
                                class="grid gap-1.5"
                            >
                                <span class="text-xs font-medium text-foreground">{{ t("tasks.create.searchSourcesLabel") }}</span>
                                <div class="flex flex-wrap gap-1.5" role="group" :aria-label="t('tasks.create.searchSourcesAria')">
                                    <button
                                        v-for="option in visibleSourceOptions"
                                        :key="option.value"
                                        type="button"
                                        :data-test="`source-option-${option.value}`"
                                        :disabled="Boolean(option.requiresWanfangKey) && !hasWanfangKey"
                                        :aria-pressed="selectedSources.includes(option.value)"
                                        :title="option.hint"
                                        :class="[
                                            'rounded-md border px-2.5 py-1 text-xs transition-colors',
                                            selectedSources.includes(option.value)
                                                ? 'border-primary bg-primary/10 text-foreground'
                                                : 'border-border bg-background text-muted-foreground hover:text-foreground',
                                            Boolean(option.requiresWanfangKey) && !hasWanfangKey
                                                ? 'cursor-not-allowed opacity-50'
                                                : '',
                                        ]"
                                        @click="toggleSource(option.value)"
                                    >
                                        {{ option.label }}
                                    </button>
                                </div>
                                <template v-if="!isEn">
                                    <p
                                        v-if="hasWanfangKey"
                                        data-test="wanfang-key-hint"
                                        class="text-[11px] text-muted-foreground"
                                    >
                                        {{ t("tasks.create.wanfangKeyConfigured") }}
                                    </p>
                                    <p
                                        v-else
                                        data-test="wanfang-key-missing"
                                        class="text-[11px] text-muted-foreground"
                                    >
                                        {{ t("tasks.create.wanfangKeyMissingPrefix") }}
                                        <a
                                            href="/settings/models#literature-sources"
                                            class="text-primary underline underline-offset-2 hover:opacity-85"
                                            @click.prevent="goTo('/settings/models#literature-sources')"
                                        >
                                            {{ t("tasks.create.wanfangGoSettings") }}
                                        </a>
                                        <span class="mx-1">·</span>
                                        <a
                                            href="https://www.wfdata.com/skill-api?tab=mine"
                                            target="_blank"
                                            rel="noopener noreferrer"
                                            data-test="wanfang-get-key-link"
                                            class="text-primary underline underline-offset-2 hover:opacity-85"
                                        >
                                            {{ t("tasks.create.wanfangGetKey") }}
                                        </a>
                                    </p>
                                </template>
                            </div>

                            <div class="flex items-start gap-2.5">
                                <Switch
                                    id="task-full-text"
                                    v-model="fullText"
                                    data-test="full-text-toggle"
                                    :disabled="fullTextDisabled"
                                    aria-describedby="task-full-text-hint"
                                    class="mt-0.5"
                                />
                                <div class="grid gap-0.5">
                                    <label for="task-full-text" class="text-xs font-medium text-foreground">
                                        {{ t("tasks.create.fullTextLabel") }}
                                    </label>
                                    <p
                                        id="task-full-text-hint"
                                        class="text-[11px] leading-relaxed text-muted-foreground"
                                    >
                                        {{ t("tasks.create.fullTextDesc") }}
                                    </p>
                                    <p
                                        v-if="fullTextDisabled"
                                        data-test="full-text-disabled-reason"
                                        class="text-[11px] text-muted-foreground"
                                    >
                                        {{
                                            manualCollect
                                                ? t("tasks.create.fullTextDisabledManual")
                                                : t("tasks.create.fullTextDisabledOffline")
                                        }}
                                    </p>
                                </div>
                            </div>
                        </div>

                        <!-- 分组 2：推理模型 -->
                        <div class="grid gap-2 border-t border-border/60 pt-3 first:border-t-0 first:pt-0 dark:border-white/[0.06]">
                            <div class="flex flex-wrap items-center justify-between gap-2">
                                <span class="text-xs font-medium text-foreground">{{ t("tasks.create.modelSourceLabel") }}</span>
                                <div class="inline-flex w-fit gap-1 rounded-lg bg-muted p-0.5" role="group">
                                    <button
                                        type="button"
                                        data-test="model-source-platform"
                                        :aria-pressed="modelSource === 'platform'"
                                        :class="[
                                            'rounded-md px-2.5 py-1 text-xs font-medium transition-colors',
                                            modelSource === 'platform'
                                                ? 'bg-background text-foreground shadow-xs'
                                                : 'text-muted-foreground hover:text-foreground',
                                        ]"
                                        @click="modelSource = 'platform'"
                                    >
                                        {{ t("tasks.create.platformModel") }}
                                    </button>
                                    <button
                                        type="button"
                                        data-test="model-source-byok"
                                        :aria-pressed="modelSource === 'byok'"
                                        :disabled="usableCredentials.length === 0"
                                        :title="
                                            usableCredentials.length === 0
                                                ? t('tasks.create.byokDisabledTitle')
                                                : undefined
                                        "
                                        :class="[
                                            'rounded-md px-2.5 py-1 text-xs font-medium transition-colors',
                                            modelSource === 'byok'
                                                ? 'bg-background text-foreground shadow-xs'
                                                : 'text-muted-foreground hover:text-foreground',
                                            usableCredentials.length === 0
                                                ? 'cursor-not-allowed opacity-50 hover:text-muted-foreground'
                                                : '',
                                        ]"
                                        @click="usableCredentials.length > 0 && (modelSource = 'byok')"
                                    >
                                        {{ t("tasks.create.byokModel") }}
                                    </button>
                                </div>
                            </div>

                            <div v-if="modelSource === 'byok'" class="grid gap-1">
                                <Select
                                    id="task-model"
                                    v-model="selectedCredential"
                                    :options="usableCredentialOptions"
                                    :placeholder="t('tasks.create.byokPlaceholder')"
                                    test-id="model-select"
                                    :aria-label="t('tasks.create.byokAria')"
                                    size="md"
                                    class="w-full"
                                    :trigger-class="
                                        validationErrorFields.has('model')
                                            ? ['text-xs', ERROR_RING_CLASS]
                                            : 'text-xs'
                                    "
                                />
                                <p class="text-[11px] text-muted-foreground">
                                    {{ t("tasks.create.byokDesc") }}
                                </p>
                            </div>
                            <p v-else class="text-[11px] text-muted-foreground">
                                {{ t("tasks.create.platformModelPrefix") }}
                                <a
                                    v-if="usableCredentials.length === 0"
                                    href="/settings/models"
                                    class="text-primary underline underline-offset-2 hover:opacity-85"
                                    @click.prevent="goTo('/settings/models')"
                                >
                                    {{ t("tasks.create.platformModelAddKey") }}
                                </a>
                                <span v-else>{{ t("tasks.create.platformModelSwitchHint") }}</span>
                            </p>
                        </div>

                        <!-- 分组 3：指定知识库文档（仅库内有文档时显示） -->
                        <fieldset
                            v-if="props.documents.length"
                            data-test="task-documents-fieldset"
                            class="grid min-w-0 rounded-lg border border-border/80 bg-background/60 p-0 dark:bg-[#0B0D12]/80"
                        >
                            <button
                                type="button"
                                data-test="toggle-documents-picker"
                                :aria-expanded="documentsExpanded"
                                class="flex w-full flex-wrap items-center justify-between gap-2 px-3 py-2 text-left text-xs transition-colors hover:bg-muted/40"
                                @click="documentsExpanded = !documentsExpanded"
                            >
                                <span class="font-medium text-foreground">
                                    {{ t("tasks.create.kbDocsLabel") }}
                                    <span class="ml-1 font-normal text-muted-foreground tabular-nums">
                                        {{
                                            t("tasks.create.kbDocsSelectedCount", {
                                                selected: selectedDocuments.length,
                                                total: props.documents.length,
                                            })
                                        }}
                                    </span>
                                </span>
                                <span class="ml-auto flex items-center gap-1.5 text-[11px] text-muted-foreground">
                                    <span>{{ t("tasks.create.kbDocsHint") }}</span>
                                    <ChevronDown
                                        :size="13"
                                        aria-hidden="true"
                                        class="transition-transform duration-150 motion-reduce:transition-none"
                                        :class="documentsExpanded ? 'rotate-180' : ''"
                                    />
                                </span>
                            </button>
                            <AnimatedCollapse :open="documentsExpanded" keep-mounted>
                                <div class="grid gap-2 border-t border-border/70 p-2.5">
                                    <Input
                                        v-model="documentSearch"
                                        data-test="task-documents-search"
                                        :placeholder="t('tasks.create.kbDocsSearchPlaceholder')"
                                        class="h-8 text-xs"
                                    />
                                    <div class="grid max-h-40 gap-1 overflow-y-auto pr-1">
                                        <label
                                            v-for="document in filteredDocuments"
                                            :key="document.id"
                                            class="flex min-w-0 items-start gap-2 rounded px-1 py-0.5 text-xs hover:bg-muted/40"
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
                                            {{ t("tasks.create.kbDocsNoMatch", { query: documentSearch.trim() }) }}
                                        </p>
                                    </div>
                                </div>
                            </AnimatedCollapse>
                        </fieldset>

                        <!-- 分组 4：日期、语言、引用格式、组织模式与核验 -->
                        <div v-if="!isVerifyCitations" class="grid gap-3 border-t border-border/60 pt-3 dark:border-white/[0.06]">
                            <div class="grid gap-2.5 sm:grid-cols-2">
                                <div class="grid gap-1">
                                    <Label for="task-date-from" class="text-xs text-muted-foreground">{{ t("tasks.create.dateFromLabel") }}</Label>
                                    <Input
                                        id="task-date-from"
                                        v-model="dateFrom"
                                        data-test="date-from"
                                        type="date"
                                        class="h-8 text-xs"
                                    />
                                </div>
                                <div class="grid gap-1">
                                    <Label for="task-date-to" class="text-xs text-muted-foreground">{{ t("tasks.create.dateToLabel") }}</Label>
                                    <Input
                                        id="task-date-to"
                                        v-model="dateTo"
                                        data-test="date-to"
                                        type="date"
                                        :class="['h-8 text-xs', validationErrorFields.has('dateRange') ? ERROR_RING_CLASS : '']"
                                    />
                                </div>
                            </div>

                            <div class="grid gap-2.5 sm:grid-cols-2">
                                <div class="grid gap-1">
                                    <span class="text-xs text-muted-foreground">{{ t("tasks.create.languageLabel") }}</span>
                                    <div class="inline-flex w-fit gap-1 rounded-lg bg-muted p-0.5" role="group">
                                        <button
                                            v-for="option in [
                                                { value: 'zh', label: t('tasks.create.langZh') },
                                                { value: 'en', label: t('tasks.create.langEn') },
                                            ] as const"
                                            :key="option.value"
                                            type="button"
                                            :data-test="`lang-${option.value}`"
                                            :aria-pressed="language === option.value"
                                            :class="[
                                                'rounded-md px-2.5 py-1 text-xs font-medium transition-colors',
                                                language === option.value
                                                    ? 'bg-background text-foreground shadow-xs'
                                                    : 'text-muted-foreground hover:text-foreground',
                                            ]"
                                            @click="selectOutputLanguage(option.value)"
                                        >
                                            {{ option.label }}
                                        </button>
                                    </div>
                                </div>

                                <div class="grid gap-1">
                                    <Label v-if="styleOptions" for="task-citation-style" class="text-xs text-muted-foreground">
                                        {{ t("tasks.create.citationStyleLabel") }}
                                    </Label>
                                    <span v-else class="text-xs text-muted-foreground">{{ t("tasks.create.citationStyleLabel") }}</span>
                                    <Select
                                        v-if="styleOptions"
                                        id="task-citation-style"
                                        :model-value="citationStyle"
                                        :options="styleSelectOptions"
                                        test-id="style-select"
                                        :aria-label="t('tasks.create.citationStyleLabel')"
                                        size="sm"
                                        class="w-full"
                                        @update:model-value="selectCitationStyle($event)"
                                    />
                                    <div v-else class="inline-flex w-fit gap-1 rounded-lg bg-muted p-0.5" role="group">
                                        <button
                                            v-for="style in BUILT_IN_STYLES"
                                            :key="style.style_id"
                                            type="button"
                                            :data-test="`style-${style.style_id}`"
                                            :aria-pressed="citationStyle === style.style_id"
                                            :class="[
                                                'rounded-md px-2.5 py-1 text-xs font-medium transition-colors',
                                                citationStyle === style.style_id
                                                    ? 'bg-background text-foreground shadow-xs'
                                                    : 'text-muted-foreground hover:text-foreground',
                                            ]"
                                            @click="selectCitationStyle(style.style_id)"
                                        >
                                            {{ style.title }}
                                        </button>
                                    </div>
                                </div>
                            </div>

                            <div v-if="workflowPreset === 'literature_review'" class="grid gap-1">
                                <span class="text-xs text-muted-foreground">{{ t("tasks.create.synthesisStyleLabel") }}</span>
                                <div
                                    class="inline-flex w-fit gap-1 rounded-lg bg-muted p-0.5"
                                    role="group"
                                    data-test="task-synthesis-style"
                                >
                                    <button
                                        v-for="option in [
                                            { value: 'thematic', label: t('tasks.create.synthesisStyles.thematic') },
                                            { value: 'consensus_debate', label: t('tasks.create.synthesisStyles.consensus_debate') },
                                        ] as const"
                                        :key="option.value"
                                        type="button"
                                        :data-test="`task-synthesis-style-${option.value}`"
                                        :aria-pressed="synthesisStyle === option.value"
                                        :class="[
                                            'rounded-md px-2.5 py-1 text-xs font-medium transition-colors',
                                            synthesisStyle === option.value
                                                ? 'bg-background text-foreground shadow-xs'
                                                : 'text-muted-foreground hover:text-foreground',
                                        ]"
                                        @click="synthesisStyle = option.value"
                                    >
                                        {{ option.label }}
                                    </button>
                                </div>
                            </div>

                            <label class="flex items-start gap-2 text-xs text-foreground" data-test="verify-references-label">
                                <input
                                    v-model="verifyReferences"
                                    data-test="verify-references"
                                    type="checkbox"
                                    class="mt-0.5 size-3.5 rounded border-input accent-primary"
                                />
                                <span>{{ t("tasks.create.verifyRefLabel") }}</span>
                            </label>
                        </div>

                        <!-- 分组 5：演示与测试选项（已从主界面移出） -->
                        <div v-if="!isVerifyCitations" class="border-t border-border/60 pt-3 dark:border-white/[0.06]">
                            <label class="flex items-center gap-2 text-xs text-muted-foreground">
                                <input
                                    v-model="offlineDataset"
                                    data-test="offline"
                                    type="checkbox"
                                    class="size-3.5 rounded border-input accent-primary"
                                />
                                <span>{{ t("tasks.create.offlineLabel") }}</span>
                            </label>
                        </div>
                    </div>
                </AnimatedCollapse>
            </div>
        </div>

        <!-- Sticky 吸底栏 -->
        <footer class="flex shrink-0 items-center justify-between gap-3 border-t border-border/70 bg-muted/15 px-5 py-3 dark:border-white/[0.07] dark:bg-[#0E1117]/80">
            <span class="text-xs text-muted-foreground">
                {{ draftDirty ? t("tasks.create.draftAutoSaved") : t("tasks.create.draftAutoSaveReady") }}
            </span>
            <div class="flex items-center gap-2">
                <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    data-test="task-create-cancel"
                    class="h-8 px-3 text-xs"
                    @click="emit('cancel')"
                >
                    {{ t("common.actions.cancel") }}
                </Button>
                <!-- 使用 type="button" + @click 显式提交，禁用原生回车隐式提交（Issue #58） -->
                <Button
                    data-test="submit"
                    type="button"
                    size="sm"
                    :title="t('tasks.create.submitTitle')"
                    class="h-8 px-3.5 text-xs"
                    :disabled="!canSubmit"
                    @click="handleSubmit"
                >
                    <span>{{ props.pending ? t("tasks.create.submitting") : t("tasks.create.submit") }}</span>
                    <kbd class="ml-1 hidden rounded bg-primary-foreground/15 px-1 py-0.5 font-mono text-[10px] sm:inline">
                        ⌘↵
                    </kbd>
                </Button>
            </div>
        </footer>
    </form>
</template>
