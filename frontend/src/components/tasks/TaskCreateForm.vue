<script setup lang="ts">
/**
 * 界面 5-1：新建课题深度配置工坊（左右双岛极光液态水晶布局）。
 *
 * 按 §3.4 定稿参考图 1 原则彻底移除首屏旧版关键词、文献数步进器、四选一与模型选择框，
 * 将次要后端字段自动映射或默认值化，保证 1440×900 首屏左右双岛顶底齐平。
 */
import { computed, inject, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { routerKey } from "vue-router";
import {
    ArrowDown,
    ArrowLeft,
    ArrowRight,
    Check,
    FileCode2,
    FileText,
    Loader2,
    Search,
    ShieldCheck,
    Upload,
    Zap,
} from "lucide-vue-next";
import { useReducedMotion } from "motion-v";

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
    toCloudDraftPayload,
    type TaskCreateDraft,
    type TaskCreateDraftValues,
} from "@/lib/task-draft";
import { getBillingUsage } from "@/api/billing";
import { listCitationStyles } from "@/api/citation-styles";
import { getLibrarySummary } from "@/api/reference-library";
import { taskApi, type TaskDraftOut } from "@/api/tasks";
import { DEFAULT_WORKFLOW_PRESET } from "@/config/workflow-presets";
import type { CitationStyleSource, TaskCreate, WorkflowPreset } from "@/api/types";

const props = withDefaults(
    defineProps<{
        pending?: boolean;
        error?: string | null;
        showByokHint?: boolean;
        documents?: Array<{ id: string; title: string }>;
        draftUserId?: string | null;
        initialPreset?: string | null;
        initialSourceTaskId?: string | null;
        initialTopic?: string | null;
        initialIdeaSummary?: string | null;
        initialDocumentIds?: string[];
        initialUseReferenceLibrary?: boolean;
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
const DOC_MIN = 1;
const DOC_MAX = 50;
const SEED_MAX = 5;

const STUDIO_PRESETS: ReadonlyArray<{
    id: WorkflowPreset;
    label: string;
    subtitle: string;
    topicPlaceholder: string;
}> = [
    {
        id: "literature_review",
        label: "文献综述",
        subtitle: "多智能体系统综述合成",
        topicPlaceholder: "图增强多智能体协同系统在科学发现中的机制研究",
    },
    {
        id: "research_gaps",
        label: "研究空白",
        subtitle: "识别领域争议、证据薄弱点与创新假设",
        topicPlaceholder: "多模态大语言模型在临床诊断中的研究空白与争议",
    },
    {
        id: "verify_citations",
        label: "引文核验",
        subtitle: "交叉比对多源数据库、核验引文真伪",
        topicPlaceholder: "论文初稿第 2 章引文真实性与论断支撑度核验",
    },
    {
        id: "citation_snowballing",
        label: "引文滚雪球",
        subtitle: "基于种子论文双向追踪施引与引文网络",
        topicPlaceholder: "以 Lewis et al. (2020) 为种子追踪 RAG 方法演进",
    },
    {
        id: "thesis_proposal",
        label: "开题报告",
        subtitle: "按高校规范生成研究现状、技术路线与引文",
        topicPlaceholder: "基于 STM32 的低功耗运动手环心率监测系统设计",
    },
];

const STUDIO_SOURCE_CARDS = [
    { value: "arxiv", label: "arXiv", meta: "502 篇" },
    { value: "pubmed", label: "PubMed", meta: "2.8K 文献" },
    { value: "openalex", label: "OpenAlex", meta: "1.2K 开放库" },
    { value: "semantic_scholar", label: "Semantic Scholar", meta: "全文索引" },
] as const;

const STUDIO_PIPELINE_NODES = [
    { id: "claim", label: "论点抽取", badge: "活跃", toneClass: "bg-emerald-500/12 text-emerald-700 dark:text-emerald-300" },
    { id: "citation", label: "引文核验", badge: "84%", toneClass: "bg-sky-500/12 text-sky-700 dark:text-sky-300" },
    { id: "bias", label: "偏倚与冲突检测", badge: "62%", toneClass: "bg-amber-500/14 text-amber-800 dark:text-amber-300" },
    { id: "synthesis", label: "综述编织", badge: "20%", toneClass: "bg-violet-500/12 text-violet-700 dark:text-violet-300" },
] as const;

const SAMPLE_CORPUS_PLACEHOLDERS = [
    { name: "multi_agent_scientific_discovery_survey.pdf", meta: "1.4 MB · PDF", ext: "PDF" },
    { name: "graph_neural_networks_literature.bib", meta: "42 篇文献 · BibTeX", ext: "BIB" },
    { name: "pubmed_citations_extract.ris", meta: "12 篇文献 · RIS", ext: "RIS" },
] as const;

interface StyleOption {
    style_id: string;
    title: string;
    source: CitationStyleSource;
}

const BUILT_IN_STYLES: StyleOption[] = [
    { style_id: "gbt7714", title: "GB/T 7714-2025 · 高校标准学术 .docx 模板", source: "preset" },
    { style_id: "apa", title: "APA 7th · 英文国际期刊标准格式", source: "preset" },
];

const SCOPE_PLACEHOLDER = [
    "综合图神经网络与多智能体共识框架的最新进展，实现自动化的假设生成、协议验证与基于文献的科学发现。",
    "核心关注领域：",
    "• 图神经网络如何对引用与知识网络建模以引导智能体推理？",
    "• 何种多智能体共识协议能最大程度减少合成过程中的幻觉？",
].join("\n");

const workflowPreset = ref<WorkflowPreset>(DEFAULT_WORKFLOW_PRESET);
const activePreset = computed(
    () => STUDIO_PRESETS.find((item) => item.id === workflowPreset.value) ?? STUDIO_PRESETS[0],
);
const isVerifyCitations = computed(() => workflowPreset.value === "verify_citations");
const isCitationSnowballing = computed(() => workflowPreset.value === "citation_snowballing");

const sourceTaskId = ref<string | null>(
    props.initialSourceTaskId?.trim() ? props.initialSourceTaskId.trim() : null,
);
const ideaSummary = ref<string | null>(
    props.initialIdeaSummary?.trim() ? props.initialIdeaSummary.trim().slice(0, 2000) : null,
);
const ideaScopeText = ref<string>(ideaSummary.value ?? "");

const topic = ref("");
const keywords = ref<string[]>([]);
const draftText = ref("");
const seedDois = ref<string[]>([]);
const seedDraft = ref("");
const citationStyle = ref<string>("gbt7714");
const styleOptions = ref<StyleOption[] | null>(null);
const effectiveStyles = computed<StyleOption[]>(() => styleOptions.value ?? BUILT_IN_STYLES);

const platformDocLimit = ref<number>(30);
const libraryCount = ref<number>(0);
const useReferenceLibrary = ref(Boolean(props.initialUseReferenceLibrary));
const localLockedCorpus = ref(false);
const selectedDocuments = ref<string[]>([]);
const selectedSources = ref<string[]>(["arxiv", "pubmed", "openalex", "semantic_scholar"]);

const hasRouter = Boolean(inject(routerKey, null));
const reduced = useReducedMotion();

const validationMessages = ref<string[]>([]);
const validationErrorFields = ref<Set<string>>(new Set());
const formBannerRef = ref<HTMLElement | null>(null);

const studioUploadInput = ref<HTMLInputElement | null>(null);
const studioUploading = ref(false);
const studioDragging = ref(false);

const draftSavedRecently = ref(false);
let draftSavedTimer: ReturnType<typeof setTimeout> | null = null;

function isSafeExternalPreset(raw: string | null | undefined): raw is WorkflowPreset {
    return STUDIO_PRESETS.some((p) => p.id === raw);
}

const PRESET_TO_INITIAL_DOC_LIMIT: Record<WorkflowPreset, number> = {
    literature_review: 25,
    research_gaps: 25,
    verify_citations: 20,
    citation_snowballing: 30,
    thesis_proposal: 20,
};

const VALID_SOURCE_IDS = new Set<string>(STUDIO_SOURCE_CARDS.map((card) => card.value));

function draftValues(): TaskCreateDraftValues {
    return {
        workflowPreset: workflowPreset.value,
        topic: topic.value,
        keywords: [...keywords.value],
        keywordDraft: "",
        maxDocuments: Math.min(platformDocLimit.value, PRESET_TO_INITIAL_DOC_LIMIT[workflowPreset.value]),
        dateFrom: "",
        dateTo: "",
        language: "zh",
        synthesisStyle: "thematic",
        citationStyle: citationStyle.value,
        offlineDataset: false,
        useReferenceLibrary: useReferenceLibrary.value,
        manualCollect: localLockedCorpus.value,
        fullText: true,
        literatureSources: [...selectedSources.value],
        verifyReferences: true,
        modelSource: "platform",
        selectedCredential: "",
        selectedDocuments: [...selectedDocuments.value],
        draftText: draftText.value,
        seedDois: [...seedDois.value],
        seedDraft: seedDraft.value,
        snowballDirection: "both",
    };
}

function applyDraft(values: TaskCreateDraftValues): void {
    workflowPreset.value = isSafeExternalPreset(values.workflowPreset)
        ? values.workflowPreset
        : DEFAULT_WORKFLOW_PRESET;
    topic.value = values.topic ?? "";
    keywords.value = [...(values.keywords ?? [])];
    citationStyle.value = values.citationStyle || "gbt7714";
    useReferenceLibrary.value = Boolean(values.useReferenceLibrary);
    localLockedCorpus.value = Boolean(values.manualCollect);
    const filteredSources = (values.literatureSources ?? []).filter((s) => VALID_SOURCE_IDS.has(s));
    selectedSources.value = filteredSources.length
        ? filteredSources
        : STUDIO_SOURCE_CARDS.map((c) => c.value);
    selectedDocuments.value = [...(values.selectedDocuments ?? [])];
    draftText.value = values.draftText ?? "";
    seedDois.value = [...(values.seedDois ?? [])];
    seedDraft.value = values.seedDraft ?? "";
}

const hasExternalIntent = Boolean(
    props.initialPreset ||
        props.initialSourceTaskId ||
        props.initialTopic ||
        props.initialIdeaSummary ||
        (props.initialDocumentIds?.length ?? 0) > 0 ||
        props.initialUseReferenceLibrary,
);

const initialDraft = loadTaskDraft(props.draftUserId);
const stashedDraft = ref<TaskCreateDraft | null>(
    hasExternalIntent && initialDraft && !isDraftEmpty(initialDraft.values) ? initialDraft : null,
);
const restoredFromDraft = ref(!hasExternalIntent && initialDraft !== null);
const restoredSource = ref<"local" | "cloud">("local");
const draftDirty = ref(Boolean(initialDraft?.dirty && !hasExternalIntent));
const syncedRevision = ref<number>(initialDraft?.syncedRevision ?? 0);
const lastSyncedFingerprint = ref<string>(
    initialDraft && !initialDraft.dirty ? draftFingerprint(initialDraft.values) : "",
);
const draftConflict = ref<TaskDraftOut | null>(null);
const draftEpoch = ref(0);
let formUnmounted = false;
let cloudSyncInFlight = false;
let cloudSyncTimer: ReturnType<typeof setTimeout> | null = null;
let pendingDiscardPromise: Promise<void> | null = null;

if (!hasExternalIntent && initialDraft) {
    applyDraft(initialDraft.values);
} else {
    if (isSafeExternalPreset(props.initialPreset)) {
        workflowPreset.value = props.initialPreset;
    }
    if (props.initialTopic?.trim()) {
        topic.value = props.initialTopic.trim().slice(0, TOPIC_MAX);
    }
    if (props.initialDocumentIds?.length) {
        selectedDocuments.value = [...props.initialDocumentIds];
        localLockedCorpus.value = true;
    }
    if (props.initialUseReferenceLibrary) {
        useReferenceLibrary.value = true;
    }
}

watch(
    () => [props.initialDocumentIds, props.initialUseReferenceLibrary] as const,
    ([docIds, useLib]) => {
        if (docIds?.length) {
            selectedDocuments.value = [...docIds];
            localLockedCorpus.value = true;
        }
        if (useLib) {
            useReferenceLibrary.value = true;
        }
    },
    { deep: true },
);

function stopCloudSyncTimer(): void {
    if (cloudSyncTimer) {
        clearTimeout(cloudSyncTimer);
        cloudSyncTimer = null;
    }
}

async function safeGetCloudDraft(): Promise<TaskDraftOut | null> {
    try {
        return await taskApi.getDraft();
    } catch {
        return null;
    }
}

async function safeDeleteCloudDraft(): Promise<void> {
    try {
        await taskApi.deleteDraft();
    } catch {
        // 忽略草稿删除网络异常
    }
}

function extractDraftConflict(err: unknown): TaskDraftOut | null {
    const maybe = err as { status?: number; response?: { status?: number; data?: TaskDraftOut } } | null;
    const status = maybe?.status ?? maybe?.response?.status;
    if (status === 409 && maybe?.response?.data) {
        return maybe.response.data;
    }
    return null;
}

async function flushCloudSync(options: { force?: boolean; expectedEpoch?: number } = {}): Promise<void> {
    const epoch = options.expectedEpoch ?? draftEpoch.value;
    if (!props.draftUserId || formUnmounted || cloudSyncInFlight || epoch !== draftEpoch.value) return;
    const currentValues = draftValues();
    if (isDraftEmpty(currentValues)) {
        if (syncedRevision.value > 0) {
            clearTaskDraft(props.draftUserId);
            await safeDeleteCloudDraft();
            if (formUnmounted || epoch !== draftEpoch.value) return;
            syncedRevision.value = 0;
            draftDirty.value = false;
            restoredFromDraft.value = false;
            lastSyncedFingerprint.value = "";
        }
        return;
    }

    const fp = draftFingerprint(currentValues);
    if (!options.force && fp === lastSyncedFingerprint.value && !draftDirty.value) return;

    cloudSyncInFlight = true;
    try {
        const saved = await taskApi.saveDraft(
            toCloudDraftPayload(currentValues),
            options.force ? null : syncedRevision.value > 0 ? syncedRevision.value : null,
        );
        if (formUnmounted || !saved || epoch !== draftEpoch.value) return;
        syncedRevision.value = saved.revision;
        draftDirty.value = false;
        draftConflict.value = null;
        lastSyncedFingerprint.value = fp;
        saveTaskDraft(props.draftUserId, currentValues, {
            syncedRevision: saved.revision,
            dirty: false,
        });
    } catch (err) {
        if (epoch !== draftEpoch.value) return;
        const conflict = extractDraftConflict(err);
        if (conflict) draftConflict.value = conflict;
    } finally {
        cloudSyncInFlight = false;
    }
}

function scheduleCloudSync(): void {
    if (!props.draftUserId || draftConflict.value) return;
    stopCloudSyncTimer();
    cloudSyncTimer = setTimeout(() => {
        cloudSyncTimer = null;
        void flushCloudSync();
    }, 1500);
}

function markDraftDirty(event?: Event): void {
    if (
        event?.target instanceof Element &&
        event.target.closest(
            '[data-test="draft-stashed-notice"], [data-test="draft-conflict-banner"], [data-test="draft-restored"], [data-test="draft-discard"], [data-test="save-draft-btn"]',
        )
    ) {
        return;
    }
    stashedDraft.value = null;
    draftDirty.value = true;
}

function persistDraft(): void {
    if (!draftDirty.value) return;
    saveTaskDraft(props.draftUserId, draftValues(), {
        syncedRevision: syncedRevision.value,
        dirty: true,
    });
    scheduleCloudSync();
}

function restoreStashedDraft(): void {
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

function resolveConflictUseCloud(): void {
    if (!draftConflict.value) return;
    const cloud = draftConflict.value;
    const cloudValues = fromCloudDraftPayload(cloud.payload ?? {});
    applyDraft(cloudValues);
    syncedRevision.value = cloud.revision;
    lastSyncedFingerprint.value = draftFingerprint(cloudValues);
    draftDirty.value = false;
    restoredFromDraft.value = true;
    restoredSource.value = "cloud";
    draftConflict.value = null;
    saveTaskDraft(props.draftUserId, cloudValues, {
        syncedRevision: cloud.revision,
        dirty: false,
    });
    toastInfo("已采用云端最新草稿");
}

function resolveConflictUseLocal(): void {
    draftConflict.value = null;
    draftDirty.value = true;
    void flushCloudSync({ force: true });
}

function clearDraft(): void {
    draftEpoch.value += 1;
    stopCloudSyncTimer();
    clearTaskDraft(props.draftUserId);
    restoredFromDraft.value = false;
    draftDirty.value = false;
    draftConflict.value = null;
    syncedRevision.value = 0;
    lastSyncedFingerprint.value = "";
    pendingDiscardPromise = safeDeleteCloudDraft();
    void pendingDiscardPromise;
}

function discardDraft(): void {
    clearDraft();
    workflowPreset.value = DEFAULT_WORKFLOW_PRESET;
    topic.value = "";
    keywords.value = [];
    ideaScopeText.value = "";
    draftText.value = "";
    seedDois.value = [];
    seedDraft.value = "";
    selectedDocuments.value = [];
    localLockedCorpus.value = false;
    useReferenceLibrary.value = false;
    selectedSources.value = STUDIO_SOURCE_CARDS.map((c) => c.value);
    validationMessages.value = [];
    validationErrorFields.value = new Set();
    toastInfo("草稿已清空");
}

function handleSaveDraftExplicit(): void {
    const values = draftValues();
    draftDirty.value = true;
    saveTaskDraft(props.draftUserId, values, {
        syncedRevision: syncedRevision.value,
        dirty: true,
    });
    void flushCloudSync({ force: true });
    draftSavedRecently.value = true;
    if (draftSavedTimer) clearTimeout(draftSavedTimer);
    draftSavedTimer = setTimeout(() => {
        draftSavedRecently.value = false;
    }, 2400);
    toastSuccess("✓ 草稿已保存到本地与工作区");
}

defineExpose({ clearDraft });

let autoSaveTimer: ReturnType<typeof setTimeout> | null = null;
watch(
    [
        workflowPreset,
        topic,
        ideaScopeText,
        citationStyle,
        localLockedCorpus,
        useReferenceLibrary,
        selectedSources,
        selectedDocuments,
        draftText,
        seedDois,
        seedDraft,
    ],
    () => {
        if (autoSaveTimer) clearTimeout(autoSaveTimer);
        autoSaveTimer = setTimeout(persistDraft, 300);
    },
    { deep: true },
);

function selectPreset(preset: WorkflowPreset): void {
    if (workflowPreset.value === preset) return;
    workflowPreset.value = preset;
    validationMessages.value = [];
    validationErrorFields.value = new Set();
}

function toggleSource(id: string): void {
    if (localLockedCorpus.value) return;
    const set = new Set(selectedSources.value);
    if (set.has(id)) {
        if (set.size <= 1) return;
        set.delete(id);
    } else {
        set.add(id);
    }
    selectedSources.value = Array.from(set);
}

function toggleDocumentSelection(docId: string): void {
    const idx = selectedDocuments.value.indexOf(docId);
    if (idx >= 0) {
        selectedDocuments.value = selectedDocuments.value.filter((id) => id !== docId);
    } else if (selectedDocuments.value.length < DOC_MAX) {
        selectedDocuments.value = [...selectedDocuments.value, docId];
    } else {
        toastWarning(`最多挂载 ${DOC_MAX} 篇参考文档`);
    }
}

function isBibOrRisDoc(title: string): boolean {
    return /\.(bib|bibtex|ris|net)$/i.test(title);
}

function docFormatBadge(title: string): string {
    const lower = title.toLowerCase();
    if (lower.endsWith(".bib") || lower.endsWith(".bibtex")) return "BibTeX";
    if (lower.endsWith(".ris")) return "RIS";
    if (lower.endsWith(".net")) return "题录";
    return "PDF";
}

function openStudioFilePicker(): void {
    studioUploadInput.value?.click();
}

async function processStudioFiles(fileList: FileList | null | undefined): Promise<void> {
    if (!fileList || fileList.length === 0 || studioUploading.value) return;
    const files = Array.from(fileList);
    studioUploading.value = true;
    let uploadedCount = 0;
    try {
        for (const file of files) {
            const title = defaultTitleFromFile(file);
            const doc = await knowledgeApi.upload(file, title);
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

async function syncCloudDraftOnMount(mountEpoch: number): Promise<void> {
    if (!props.draftUserId) return;
    const cloud = await safeGetCloudDraft();
    if (formUnmounted || mountEpoch !== draftEpoch.value || !cloud) return;

    const cloudValues = fromCloudDraftPayload(cloud.payload ?? {});
    if (!isDraftEmpty(cloudValues)) {
        const localNow = loadTaskDraft(props.draftUserId);
        if (!localNow || (!localNow.dirty && cloud.revision > localNow.syncedRevision)) {
            applyDraft(cloudValues);
            syncedRevision.value = cloud.revision;
            lastSyncedFingerprint.value = draftFingerprint(cloudValues);
            draftDirty.value = false;
            restoredFromDraft.value = true;
            restoredSource.value = "cloud";
            saveTaskDraft(props.draftUserId, cloudValues, {
                syncedRevision: cloud.revision,
                dirty: false,
            });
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
    }
}

function handleVisibilityChange(): void {
    if (document.visibilityState === "hidden") persistDraft();
}

function handleWindowStorage(event: StorageEvent): void {
    if (event.key !== `vp:task-draft:${props.draftUserId || "anonymous"}` || !event.newValue) return;
    try {
        const parsed = JSON.parse(event.newValue) as TaskCreateDraft;
        if (parsed?.values && !draftDirty.value) applyDraft(parsed.values);
    } catch {
        // 忽略非法存储变更
    }
}

onMounted(async () => {
    document.addEventListener("visibilitychange", handleVisibilityChange);
    window.addEventListener("storage", handleWindowStorage);

    const mountEpoch = draftEpoch.value;
    if (!hasExternalIntent) {
        void syncCloudDraftOnMount(mountEpoch);
    }

    const [stylesResult, summaryResult, usageResult] = await Promise.allSettled([
        listCitationStyles(),
        getLibrarySummary(),
        getBillingUsage(),
    ]);

    if (
        usageResult.status === "fulfilled" &&
        typeof usageResult.value?.max_documents_per_task === "number" &&
        usageResult.value.max_documents_per_task >= DOC_MIN
    ) {
        platformDocLimit.value = Math.min(DOC_MAX, usageResult.value.max_documents_per_task);
    }

    if (stylesResult.status === "fulfilled" && Array.isArray(stylesResult.value?.styles)) {
        const opts: StyleOption[] = stylesResult.value.styles.map((style) => ({
            style_id: style.style_id,
            title: style.title,
            source: style.source,
        }));
        if (opts.length) {
            styleOptions.value = opts;
            const preferred = opts.find((o) => o.style_id === stylesResult.value?.default_style_id);
            if (!opts.some((o) => o.style_id === citationStyle.value)) {
                citationStyle.value = preferred ? preferred.style_id : opts[0].style_id;
            }
        }
    }

    if (
        summaryResult.status === "fulfilled" &&
        typeof summaryResult.value?.usable_as_source === "number"
    ) {
        libraryCount.value = summaryResult.value.usable_as_source;
        if (libraryCount.value === 0 && useReferenceLibrary.value) {
            useReferenceLibrary.value = false;
        }
    }
});

onBeforeUnmount(() => {
    formUnmounted = true;
    document.removeEventListener("visibilitychange", handleVisibilityChange);
    window.removeEventListener("storage", handleWindowStorage);
    if (autoSaveTimer) clearTimeout(autoSaveTimer);
    if (draftSavedTimer) clearTimeout(draftSavedTimer);
    stopCloudSyncTimer();
    persistDraft();
});

function mergeBatchItems(existing: string[], raw: string): string[] {
    const items = [...existing];
    for (const part of raw.split(/[,，;；\n]+/)) {
        const cleaned = part.trim();
        if (cleaned && !items.includes(cleaned)) items.push(cleaned);
    }
    return items;
}

/** 从课题及范围描述自动推导检索关键词（满足后端 TaskCreate keywords 非空契约）。 */
function deriveKeywordsFromTopic(topicText: string, scopeText: string): string[] {
    const raw = `${topicText} ${scopeText}`.trim();
    if (!raw) return [];
    const tokens = raw
        .split(/[\s，,。；;：:、/（）()【】[\]•\n]+/)
        .map((s) => s.trim())
        .filter((s) => s.length >= 2);
    const unique: string[] = [];
    for (const token of tokens) {
        if (!unique.includes(token)) unique.push(token.slice(0, 40));
        if (unique.length >= 5) break;
    }
    if (unique.length === 0) {
        return [topicText.trim().slice(0, 40)];
    }
    return unique;
}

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
            mark("draft", "引文核验模式请粘贴待核验草稿，或挂载至少一篇参考文档");
        }
        const trimmedTopic = topic.value.trim();
        if (trimmedTopic && (trimmedTopic.length < TOPIC_MIN || trimmedTopic.length > TOPIC_MAX)) {
            mark("topic", `研究课题需为 ${TOPIC_MIN}–${TOPIC_MAX} 个字符`);
        }
        return { messages, fields, firstField };
    }

    const trimmedTopic = topic.value.trim();
    if (trimmedTopic.length < TOPIC_MIN || trimmedTopic.length > TOPIC_MAX) {
        mark("topic", `研究课题需为 ${TOPIC_MIN}–${TOPIC_MAX} 个字符`);
    }
    const effectiveSeeds = mergeBatchItems(seedDois.value, seedDraft.value);
    if (isCitationSnowballing.value && effectiveSeeds.length > SEED_MAX) {
        mark("seed", `种子论文最多 ${SEED_MAX} 篇`);
    }
    return { messages, fields, firstField };
}

function resolveVerifyTopic(): string {
    const manual = topic.value.trim();
    if (manual.length >= TOPIC_MIN) return manual;
    const firstLine = draftText.value.trim().split(/\r?\n/)[0]?.replace(/^#+\s*/, "").trim();
    if (firstLine && firstLine.length >= TOPIC_MIN) return firstLine.slice(0, 60);
    return "草稿引用核验任务";
}

async function handleSubmit(): Promise<void> {
    if (props.pending) return;
    const result = validate();
    validationMessages.value = result.messages;
    validationErrorFields.value = result.fields;
    if (result.messages.length > 0) {
        await nextTick();
        formBannerRef.value?.scrollIntoView?.({
            block: "nearest",
            behavior: reduced.value ? "auto" : "smooth",
        });
        if (result.firstField === "topic") {
            document.querySelector<HTMLElement>('[data-test="topic"]')?.focus?.({ preventScroll: true });
        } else if (result.firstField === "draft") {
            document.querySelector<HTMLElement>('[data-test="draft-text"]')?.focus?.({ preventScroll: true });
        } else if (result.firstField === "seed") {
            document.querySelector<HTMLElement>('[data-test="seed-doi-input"]')?.focus?.({ preventScroll: true });
        }
        return;
    }

    if (isVerifyCitations.value) {
        emit("submit", {
            topic: resolveVerifyTopic(),
            keywords: ["引用核验"],
            workflow_preset: "verify_citations",
            draft_text: draftText.value.trim() || null,
            document_ids: [...selectedDocuments.value],
            verify_references: true,
        });
        return;
    }

    const resolvedIdeaSummary = ideaScopeText.value.trim().slice(0, 2000) || ideaSummary.value;
    const effectiveSeeds = mergeBatchItems(seedDois.value, seedDraft.value).slice(0, SEED_MAX);
    const explicitKeywords = keywords.value.length ? keywords.value : [];
    const derivedKeywords =
        explicitKeywords.length > 0
            ? explicitKeywords
            : effectiveSeeds.length > 0
              ? effectiveSeeds.slice(0, SEED_MAX)
              : deriveKeywordsFromTopic(topic.value, ideaScopeText.value);

    const lockedManual = localLockedCorpus.value && selectedDocuments.value.length > 0;
    const useLibOnly = localLockedCorpus.value && !lockedManual && useReferenceLibrary.value;

    const payload: TaskCreate = {
        topic: topic.value.trim(),
        keywords: derivedKeywords,
        workflow_preset: workflowPreset.value,
        ...(workflowPreset.value === "literature_review" ? { synthesis_style: "thematic" } : {}),
        max_documents: Math.min(platformDocLimit.value, PRESET_TO_INITIAL_DOC_LIMIT[workflowPreset.value]),
        output_language: "zh",
        citation_style: citationStyle.value,
        offline_dataset: false,
        reference_library: useLibOnly || (useReferenceLibrary.value && !localLockedCorpus.value),
        corpus_mode: lockedManual ? "manual_collect" : "auto_search",
        full_text: true,
        document_ids: [...selectedDocuments.value],
        verify_references: true,
        ...(sourceTaskId.value ? { source_task_id: sourceTaskId.value } : {}),
        ...(resolvedIdeaSummary ? { idea_summary: resolvedIdeaSummary } : {}),
        ...(!localLockedCorpus.value && !useReferenceLibrary.value && selectedSources.value.length > 0
            ? { literature_sources: [...selectedSources.value] }
            : {}),
        ...(isCitationSnowballing.value
            ? { seed_dois: effectiveSeeds, snowball_direction: "both" as const }
            : {}),
    };
    emit("submit", payload);
}

function onFormKeydown(event: KeyboardEvent): void {
    if ((event.ctrlKey || event.metaKey) && event.key === "Enter") {
        event.preventDefault();
        void handleSubmit();
    }
}

const displayedLibraryDocs = computed(() => props.documents.slice(0, 6));
const remainingDocCount = computed(() =>
    Math.max(0, props.documents.length - displayedLibraryDocs.value.length),
);
</script>

<template>
    <form
        class="grid min-w-0 gap-4 lg:grid-cols-[minmax(0,1.42fr)_minmax(340px,1fr)] lg:items-stretch"
        @submit.prevent
        @keydown="onFormKeydown"
        @input.capture="markDraftDirty"
        @change.capture="markDraftDirty"
        @click.capture="markDraftDirty"
    >
        <!-- 左大岛：新建研究任务（1440×900 单屏齐平，彻底去旧壳） -->
        <section
            data-test="studio-left-island"
            class="vp-glass-tray vp-command-hub-surface flex min-w-0 flex-col justify-between gap-3.5 rounded-[24px] p-5"
        >
            <div class="flex flex-col gap-3.5">
                <header class="flex flex-wrap items-start justify-between gap-3">
                    <div>
                        <h1 class="text-[20px] font-bold tracking-tight text-foreground">
                            新建研究任务
                        </h1>
                        <p class="mt-0.5 text-[12px] text-muted-foreground">
                            配置多智能体系统综述、证据抽取与引文核验协议
                        </p>
                    </div>
                    <button
                        v-if="showCloseButton"
                        type="button"
                        data-test="close-create-form"
                        class="inline-flex items-center gap-1.5 rounded-full border border-slate-200/85 bg-white/88 px-3 py-1.5 text-xs font-medium text-foreground shadow-2xs transition-colors hover:bg-white dark:border-white/14 dark:bg-white/[0.06] dark:hover:bg-white/12"
                        @click="emit('close')"
                    >
                        <ArrowLeft class="size-3.5" aria-hidden="true" />
                        <span>返回指挥台</span>
                    </button>
                </header>

                <!-- 条件告警与草稿横幅（默认折叠为零高度） -->
                <div ref="formBannerRef" class="space-y-2 empty:hidden">
                    <ErrorBanner
                        v-if="validationMessages.length"
                        data-test="validation-error"
                        :message="validationMessages.join('；')"
                        @dismiss="validationMessages = []"
                    />
                    <ErrorBanner
                        v-if="props.error"
                        data-test="form-error"
                        :message="props.error"
                        @dismiss="emit('dismissError')"
                    />
                    <div
                        v-if="props.error && props.showByokHint"
                        class="rounded-xl border border-amber-400/35 bg-amber-500/10 px-3 py-1.5 text-xs text-foreground"
                    >
                        <span>平台模型额度已达上限，可前往 </span>
                        <RouterLink
                            v-if="hasRouter"
                            to="/settings/models"
                            data-test="form-error-byok-link"
                            class="font-medium text-primary underline underline-offset-4"
                        >
                            模型配置（BYOK）
                        </RouterLink>
                        <span> 添加自有 API Key。</span>
                    </div>

                    <div
                        v-if="draftConflict"
                        data-test="draft-conflict-banner"
                        class="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-400/45 bg-amber-500/10 px-3 py-2 text-xs text-foreground"
                    >
                        <span>检测到另一设备更新的草稿，请选择保留版本：</span>
                        <div class="flex items-center gap-2">
                            <Button type="button" size="sm" variant="outline" class="h-7 px-2.5 text-xs" data-test="draft-conflict-use-cloud" @click="resolveConflictUseCloud">
                                采用云端
                            </Button>
                            <Button type="button" size="sm" variant="outline" class="h-7 px-2.5 text-xs" data-test="draft-conflict-use-local" @click="resolveConflictUseLocal">
                                保留当前
                            </Button>
                        </div>
                    </div>

                    <div
                        v-if="stashedDraft"
                        data-test="draft-stashed-notice"
                        class="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-sky-400/35 bg-sky-500/10 px-3 py-2 text-xs text-foreground"
                    >
                        <span>存在一份上次未提交的本地草稿。</span>
                        <div class="flex items-center gap-2">
                            <Button type="button" size="sm" variant="outline" class="h-7 px-2.5 text-xs" data-test="draft-restore-stashed" @click="restoreStashedDraft">
                                恢复旧草稿
                            </Button>
                            <Button type="button" size="sm" variant="ghost" class="h-7 px-2 text-xs" data-test="draft-dismiss-stashed" @click="stashedDraft = null">
                                忽略
                            </Button>
                        </div>
                    </div>

                    <div
                        v-else-if="restoredFromDraft"
                        data-test="draft-restored"
                        class="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-emerald-400/35 bg-emerald-500/10 px-3 py-1.5 text-xs text-foreground"
                    >
                        <span>已从{{ restoredSource === "cloud" ? "云端同步" : "本地" }}恢复未提交草稿</span>
                        <button type="button" data-test="draft-discard" class="font-medium text-muted-foreground underline underline-offset-4 hover:text-foreground" @click="discardDraft">
                            清空重填
                        </button>
                    </div>

                    <div
                        v-if="sourceTaskId"
                        data-test="proposal-inherit-hint"
                        class="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-primary/30 bg-primary/8 px-3 py-1.5 text-xs text-foreground"
                    >
                        <span>已绑定上级文献综述任务，将自动继承研究空白与证据基线</span>
                        <button type="button" data-test="proposal-detach" class="text-xs font-medium text-primary underline underline-offset-4" @click="sourceTaskId = null">
                            取消继承
                        </button>
                    </div>
                </div>

                <!-- 1. 工作流预设 3×2 紧凑微晶矩阵 -->
                <div class="grid gap-1.5">
                    <Label class="text-[12.5px] font-semibold text-foreground">工作流预设</Label>
                    <div
                        class="grid grid-cols-2 gap-2.5 sm:grid-cols-3"
                        role="radiogroup"
                        aria-label="工作流预设"
                    >
                        <button
                            v-for="preset in STUDIO_PRESETS"
                            :key="preset.id"
                            type="button"
                            role="radio"
                            :data-test="`preset-${preset.id}`"
                            :aria-checked="workflowPreset === preset.id"
                            :class="[
                                'group relative flex items-start gap-2.5 rounded-[14px] border px-3 py-2.5 text-left transition-all',
                                workflowPreset === preset.id
                                    ? 'vp-studio-preset-active'
                                    : 'border-slate-200/85 bg-white/86 hover:border-slate-300/90 hover:bg-white/95 dark:border-white/10 dark:bg-white/[0.04] dark:hover:bg-white/[0.08]',
                            ]"
                            @click="selectPreset(preset.id)"
                        >
                            <span
                                v-if="workflowPreset === preset.id"
                                class="absolute top-2 right-2 flex size-4 items-center justify-center rounded-full bg-emerald-500 text-white shadow-xs"
                                aria-hidden="true"
                            >
                                <Check class="size-2.5 stroke-[2.8]" />
                            </span>
                            <CommandHubTileIcon :tile-id="preset.id" class="mt-0.5 shrink-0" />
                            <div class="min-w-0 flex-1 pr-3">
                                <p class="text-[12.5px] font-semibold leading-snug text-foreground">
                                    {{ preset.label }}
                                </p>
                                <p class="mt-0.5 line-clamp-2 text-[11px] leading-[1.35] text-muted-foreground">
                                    {{ preset.subtitle }}
                                </p>
                            </div>
                        </button>

                        <!-- 第 6 枚磁贴：外文精译（去掉右上多余斜线，平滑唤起 AI 翻译会话） -->
                        <button
                            type="button"
                            data-test="preset-paper_translation"
                            class="group relative flex items-start gap-2.5 rounded-[14px] border border-slate-200/85 bg-white/86 px-3 py-2.5 text-left transition-all hover:border-sky-400/50 hover:bg-white/95 dark:border-white/10 dark:bg-white/[0.04] dark:hover:bg-white/[0.08]"
                            @click="emit('openTranslation')"
                        >
                            <CommandHubTileIcon tile-id="paper_translation" class="mt-0.5 shrink-0" />
                            <div class="min-w-0 flex-1">
                                <p class="text-[12.5px] font-semibold leading-snug text-foreground">
                                    外文精译
                                </p>
                                <p class="mt-0.5 line-clamp-2 text-[11px] leading-[1.35] text-muted-foreground">
                                    多语种学术论文语义精译与术语对齐
                                </p>
                            </div>
                        </button>
                    </div>
                </div>

                <!-- 2. 研究课题 -->
                <div class="grid gap-1.5">
                    <Label for="task-topic" class="text-[12.5px] font-semibold text-foreground">
                        研究课题
                    </Label>
                    <Input
                        id="task-topic"
                        v-model="topic"
                        data-test="topic"
                        type="text"
                        maxlength="200"
                        :placeholder="activePreset.topicPlaceholder"
                        :class="[
                            'h-10 rounded-[11px] border bg-white/96 px-3.5 text-[13px] shadow-[inset_0_1px_2px_rgba(15,23,42,0.05)] dark:bg-[#111B2E]/88',
                            validationErrorFields.has('topic')
                                ? 'border-destructive focus-visible:ring-destructive'
                                : 'border-slate-300/85 dark:border-white/14',
                        ]"
                    />
                </div>

                <!-- 3. 研究范围与核心问题（定稿图标准 4 行高度，无选填后缀） -->
                <div class="grid gap-1.5">
                    <Label for="studio-scope-textarea" class="text-[12.5px] font-semibold text-foreground">
                        研究范围与核心问题
                    </Label>
                    <textarea
                        id="studio-scope-textarea"
                        v-model="ideaScopeText"
                        data-test="studio-scope"
                        rows="4"
                        maxlength="2000"
                        :placeholder="SCOPE_PLACEHOLDER"
                        class="w-full resize-none rounded-[12px] border border-slate-300/85 bg-white/96 px-3.5 py-2.5 text-[12.5px] leading-relaxed text-foreground shadow-[inset_0_1px_2px_rgba(15,23,42,0.05)] placeholder:text-muted-foreground/75 focus:border-primary focus:ring-2 focus:ring-primary/20 focus:outline-none dark:border-white/14 dark:bg-[#111B2E]/88"
                    />
                </div>

                <!-- 按需展开的专属输入区：仅在选择「引文核验」或「引文滚雪球」时显式出现 -->
                <div
                    v-if="isVerifyCitations"
                    class="grid gap-1.5 rounded-[14px] border border-slate-200/85 bg-white/88 p-3 dark:border-white/10 dark:bg-white/[0.04]"
                >
                    <Label for="verify-draft" class="text-xs font-semibold text-foreground">
                        待核验草稿文本（或直接从右侧勾选知识库文档）
                    </Label>
                    <textarea
                        id="verify-draft"
                        v-model="draftText"
                        data-test="draft-text"
                        rows="3"
                        placeholder="粘贴含 [1] [2] 或作者年份引用的论文草稿片段…"
                        class="w-full rounded-[10px] border border-slate-200/90 bg-white px-3 py-2 text-xs text-foreground placeholder:text-muted-foreground/75 focus:border-primary focus:outline-none dark:border-white/12 dark:bg-[#0D1525]/80"
                    />
                </div>

                <div
                    v-if="isCitationSnowballing"
                    class="grid gap-1.5 rounded-[14px] border border-slate-200/85 bg-white/88 p-3 dark:border-white/10 dark:bg-white/[0.04]"
                >
                    <Label for="seed-dois" class="text-xs font-semibold text-foreground">
                        种子论文 DOI / OpenAlex ID（选填，逗号分隔，最多 5 篇）
                    </Label>
                    <Input
                        id="seed-dois"
                        v-model="seedDraft"
                        data-test="seed-doi-input"
                        type="text"
                        placeholder="例如：10.48550/arXiv.2005.11401"
                        class="h-8 rounded-[9px] bg-white px-3 text-xs dark:bg-[#0D1525]/80"
                    />
                </div>
            </div>

            <!-- 4. 学术数据库与文献源（无外层大框，单排 4 库微晶卡 + 本地锁定语料 Switch） -->
            <div class="grid gap-2 pt-0.5">
                <Label class="text-[12.5px] font-semibold text-foreground">
                    学术数据库与文献源
                </Label>
                <div class="grid gap-2.5 xl:grid-cols-[minmax(0,1fr)_auto] xl:items-center">
                    <div
                        class="grid grid-cols-2 gap-2 sm:grid-cols-[minmax(0,0.82fr)_minmax(0,0.86fr)_minmax(0,0.94fr)_minmax(0,1.38fr)]"
                        role="group"
                        aria-label="学术数据库卡片"
                    >
                        <button
                            v-for="card in STUDIO_SOURCE_CARDS"
                            :key="card.value"
                            type="button"
                            :data-test="`source-option-${card.value}`"
                            :disabled="localLockedCorpus"
                            :aria-pressed="selectedSources.includes(card.value)"
                            :class="[
                                'flex flex-col items-start rounded-[11px] border border-slate-200/90 bg-white/90 px-2.5 py-2 text-left shadow-2xs transition-colors hover:bg-white dark:border-white/12 dark:bg-white/[0.045] dark:hover:bg-white/[0.08]',
                                localLockedCorpus ? 'cursor-not-allowed opacity-50' : '',
                            ]"
                            @click="toggleSource(card.value)"
                        >
                            <span class="inline-flex items-center gap-1 text-[11.5px] font-semibold text-foreground">
                                <span class="truncate">{{ card.label }}</span>
                                <Check
                                    v-if="selectedSources.includes(card.value) && !localLockedCorpus"
                                    class="size-3.5 shrink-0 text-emerald-500"
                                    aria-hidden="true"
                                />
                            </span>
                            <span class="mt-0.5 truncate text-[10.5px] text-muted-foreground tabular-nums">
                                {{ card.meta }}
                            </span>
                        </button>
                    </div>

                    <div class="flex items-center justify-between gap-3 rounded-[12px] border border-slate-200/85 bg-white/88 px-3 py-2 dark:border-white/10 dark:bg-white/[0.04]">
                        <div class="grid gap-0.5">
                            <span class="text-[12px] font-semibold text-foreground whitespace-nowrap">
                                仅限本地锁定语料
                            </span>
                            <span class="text-[10.5px] text-muted-foreground whitespace-nowrap">
                                仅在已挂载本地参考文件中检索
                            </span>
                        </div>
                        <Switch
                            data-test="local-locked-corpus-switch"
                            :model-value="localLockedCorpus"
                            aria-label="仅限本地锁定语料"
                            @update:model-value="(val: boolean) => (localLockedCorpus = val)"
                        />
                    </div>
                </div>
            </div>
        </section>

        <!-- 右窄岛：语料保险库与输出规范（去多余白框与模型说明块，与左岛同高底对齐） -->
        <aside
            data-test="studio-right-island"
            class="vp-glass-tray vp-command-hub-surface flex min-w-0 flex-col justify-between gap-3.5 rounded-[24px] p-5"
        >
            <div class="flex flex-col gap-3.5">
                <header>
                    <h2 class="text-[18px] font-bold tracking-tight text-foreground">
                        语料保险库与输出规范
                    </h2>
                    <p class="mt-0.5 text-[11.5px] text-muted-foreground">
                        参考文件、引用格式与管线智能体配置
                    </p>
                </header>

                <!-- 1. 已挂载参考文献与拖放上传区（单个轻透白晶内舱） -->
                <div class="grid gap-2.5 rounded-[16px] border border-slate-200/85 bg-white/88 p-3.5 dark:border-white/10 dark:bg-white/[0.045]">
                    <p class="text-[12px] font-semibold text-foreground">
                        已挂载 {{ selectedDocuments.length }} 篇参考文献 · 支持拖拽 PDF / .ris / .bib / .net
                    </p>

                    <ul v-if="displayedLibraryDocs.length > 0" class="grid gap-1" data-test="studio-mounted-docs">
                        <li v-for="doc in displayedLibraryDocs" :key="doc.id">
                            <button
                                type="button"
                                :data-test="`doc-${doc.id}`"
                                :aria-pressed="selectedDocuments.includes(doc.id)"
                                :class="[
                                    'flex w-full items-center gap-2.5 rounded-[9px] px-1.5 py-1.5 text-left transition-colors',
                                    selectedDocuments.includes(doc.id)
                                        ? 'bg-emerald-500/10 ring-1 ring-emerald-400/45 dark:bg-emerald-500/14'
                                        : 'hover:bg-slate-100/75 dark:hover:bg-white/[0.04]',
                                ]"
                                @click="toggleDocumentSelection(doc.id)"
                            >
                                <span
                                    :class="[
                                        'flex size-7 shrink-0 items-center justify-center rounded-lg',
                                        docFormatBadge(doc.title) === 'BibTeX'
                                            ? 'bg-sky-500/12 text-sky-600 dark:bg-sky-500/18 dark:text-sky-300'
                                            : docFormatBadge(doc.title) === 'RIS'
                                              ? 'bg-emerald-500/12 text-emerald-600 dark:bg-emerald-500/18 dark:text-emerald-300'
                                              : 'bg-rose-500/12 text-rose-600 dark:bg-rose-500/18 dark:text-rose-300',
                                    ]"
                                >
                                    <FileCode2 v-if="isBibOrRisDoc(doc.title)" class="size-3.5" aria-hidden="true" />
                                    <FileText v-else class="size-3.5" aria-hidden="true" />
                                </span>
                                <span class="min-w-0 flex-1">
                                    <span class="block truncate text-[12px] font-medium text-slate-800 dark:text-slate-100">
                                        {{ doc.title }}
                                    </span>
                                    <span class="block text-[10.5px] text-muted-foreground">
                                        {{ docFormatBadge(doc.title) }} · 点击{{ selectedDocuments.includes(doc.id) ? "取消挂载" : "挂载到本课题" }}
                                    </span>
                                </span>
                                <Check
                                    v-if="selectedDocuments.includes(doc.id)"
                                    class="size-3.5 shrink-0 text-emerald-500"
                                    aria-hidden="true"
                                />
                            </button>
                        </li>
                        <li v-if="remainingDocCount > 0" class="px-1 text-[11px] text-muted-foreground">
                            + 其余 {{ remainingDocCount }} 篇库内参考文件…
                        </li>
                    </ul>

                    <!-- 空知识库时的只读格式示意行（去外圈套框 + 彩色矢量徽标 + 清晰字色） -->
                    <ul v-else class="grid gap-1" data-test="studio-sample-formats">
                        <li
                            v-for="sample in SAMPLE_CORPUS_PLACEHOLDERS"
                            :key="sample.name"
                            class="flex items-center gap-2.5 rounded-[9px] px-1.5 py-1.5"
                        >
                            <span
                                :class="[
                                    'flex size-7 shrink-0 items-center justify-center rounded-lg',
                                    sample.ext === 'BIB'
                                        ? 'bg-sky-500/12 text-sky-600 dark:bg-sky-500/18 dark:text-sky-300'
                                        : sample.ext === 'RIS'
                                          ? 'bg-emerald-500/12 text-emerald-600 dark:bg-emerald-500/18 dark:text-emerald-300'
                                          : 'bg-rose-500/12 text-rose-600 dark:bg-rose-500/18 dark:text-rose-300',
                                ]"
                            >
                                <FileCode2 v-if="sample.ext !== 'PDF'" class="size-3.5" aria-hidden="true" />
                                <FileText v-else class="size-3.5" aria-hidden="true" />
                            </span>
                            <div class="min-w-0 flex-1">
                                <p class="truncate text-[11.5px] font-medium text-slate-700 dark:text-slate-200">
                                    {{ sample.name }}
                                </p>
                                <p class="text-[10px] text-slate-500 dark:text-slate-400">
                                    {{ sample.meta }}
                                </p>
                            </div>
                            <span class="shrink-0 rounded-md bg-slate-100/90 px-1.5 py-0.5 text-[10px] text-slate-500 dark:bg-white/[0.06] dark:text-slate-400">
                                格式示例
                            </span>
                        </li>
                    </ul>

                    <input
                        ref="studioUploadInput"
                        type="file"
                        accept=".pdf,.txt,.md,.markdown,.bib,.bibtex,.ris"
                        multiple
                        class="sr-only"
                        @change="onStudioFileChange"
                    />
                    <button
                        type="button"
                        data-test="studio-dropzone"
                        :disabled="studioUploading"
                        :class="[
                            'flex w-full items-center justify-center gap-2 rounded-[11px] border border-dashed px-3 py-2 text-[11.5px] font-medium transition-colors',
                            studioDragging
                                ? 'border-primary bg-sky-50/75 text-primary dark:bg-sky-500/15'
                                : 'border-slate-300/90 bg-white/60 text-muted-foreground hover:border-primary/50 hover:text-foreground dark:border-white/18 dark:bg-white/[0.02]',
                        ]"
                        @click="openStudioFilePicker"
                        @dragover.prevent="studioDragging = true"
                        @dragleave.prevent="studioDragging = false"
                        @drop.prevent="onStudioDrop"
                    >
                        <Loader2 v-if="studioUploading" class="size-3.5 animate-spin" aria-hidden="true" />
                        <Upload v-else class="size-3.5" aria-hidden="true" />
                        <span>{{ studioUploading ? "正在上传并解析参考文件…" : "+ 拖拽研究论文或题录文件至此" }}</span>
                    </button>
                </div>

                <!-- 2. 引用格式与排版模板（去掉外层套框与模型块，补左侧文稿图标 + 夜间深蓝灰底） -->
                <div class="grid gap-1.5">
                    <Label for="citation-style-select" class="text-[12.5px] font-semibold text-foreground">
                        引用格式与排版模板
                    </Label>
                    <div class="relative flex items-center">
                        <FileText
                            class="pointer-events-none absolute left-3 size-3.5 text-slate-500 dark:text-slate-300"
                            aria-hidden="true"
                        />
                        <select
                            id="citation-style-select"
                            v-model="citationStyle"
                            data-test="style-select"
                            aria-label="引用格式与排版模板"
                            class="h-10 w-full rounded-[11px] border border-slate-300/85 bg-white/95 pr-8 pl-8 text-[12.5px] font-medium text-slate-800 shadow-2xs focus:border-primary focus:ring-2 focus:ring-primary/20 focus:outline-none dark:border-white/14 dark:bg-[#152033]/92 dark:text-slate-100"
                        >
                            <option
                                v-for="style in effectiveStyles"
                                :key="style.style_id"
                                :value="style.style_id"
                                :data-test="`style-${style.style_id}`"
                                class="bg-white text-slate-800 dark:bg-[#152033] dark:text-slate-100"
                            >
                                {{ style.title }}
                            </option>
                        </select>
                    </div>
                </div>

                <!-- 3. 多智能体协同管线预览（无外层白框，4 枚 26x26 微晶图标 + 2×2 流向箭头 → / ↓ →） -->
                <div class="grid gap-1.5" data-test="studio-pipeline-preview">
                    <p class="text-[12.5px] font-semibold text-foreground">
                        多智能体协同管线预览（4 智能体）
                    </p>
                    <div class="grid grid-cols-[minmax(0,1fr)_18px_minmax(0,1fr)] items-center gap-y-1">
                        <!-- 第 1 节点 -->
                        <div class="flex items-center justify-between gap-1.5 rounded-[10px] border border-slate-200/85 bg-white/88 px-2 py-1.5 dark:border-white/10 dark:bg-white/[0.045]">
                            <span class="flex min-w-0 items-center gap-1.5">
                                <span class="flex size-[26px] shrink-0 items-center justify-center rounded-[7px] bg-sky-500/12 text-sky-600 dark:bg-sky-500/20 dark:text-sky-300">
                                    <FileText class="size-3.5" aria-hidden="true" />
                                </span>
                                <span class="truncate text-[11.5px] font-medium text-foreground">
                                    {{ STUDIO_PIPELINE_NODES[0].label }}
                                </span>
                            </span>
                            <span :class="['shrink-0 rounded-full px-1.5 py-0.5 text-[10px] font-semibold tabular-nums', STUDIO_PIPELINE_NODES[0].toneClass]">
                                {{ STUDIO_PIPELINE_NODES[0].badge }}
                            </span>
                        </div>
                        <div class="flex items-center justify-center text-muted-foreground/75" aria-hidden="true">
                            <ArrowRight class="size-3.5" />
                        </div>
                        <!-- 第 2 节点 -->
                        <div class="flex items-center justify-between gap-1.5 rounded-[10px] border border-slate-200/85 bg-white/88 px-2 py-1.5 dark:border-white/10 dark:bg-white/[0.045]">
                            <span class="flex min-w-0 items-center gap-1.5">
                                <span class="flex size-[26px] shrink-0 items-center justify-center rounded-[7px] bg-cyan-500/12 text-cyan-600 dark:bg-cyan-500/20 dark:text-cyan-300">
                                    <Search class="size-3.5" aria-hidden="true" />
                                </span>
                                <span class="truncate text-[11.5px] font-medium text-foreground">
                                    {{ STUDIO_PIPELINE_NODES[1].label }}
                                </span>
                            </span>
                            <span :class="['shrink-0 rounded-full px-1.5 py-0.5 text-[10px] font-semibold tabular-nums', STUDIO_PIPELINE_NODES[1].toneClass]">
                                {{ STUDIO_PIPELINE_NODES[1].badge }}
                            </span>
                        </div>

                        <!-- 垂直流向箭头 ↓ -->
                        <div class="flex justify-start pl-4 text-muted-foreground/75" aria-hidden="true">
                            <ArrowDown class="size-3.5" />
                        </div>
                        <div aria-hidden="true" />
                        <div aria-hidden="true" />

                        <!-- 第 3 节点 -->
                        <div class="flex items-center justify-between gap-1.5 rounded-[10px] border border-slate-200/85 bg-white/88 px-2 py-1.5 dark:border-white/10 dark:bg-white/[0.045]">
                            <span class="flex min-w-0 items-center gap-1.5">
                                <span class="flex size-[26px] shrink-0 items-center justify-center rounded-[7px] bg-amber-500/14 text-amber-600 dark:bg-amber-500/20 dark:text-amber-300">
                                    <ShieldCheck class="size-3.5" aria-hidden="true" />
                                </span>
                                <span class="truncate text-[11.5px] font-medium text-foreground">
                                    {{ STUDIO_PIPELINE_NODES[2].label }}
                                </span>
                            </span>
                            <span :class="['shrink-0 rounded-full px-1.5 py-0.5 text-[10px] font-semibold tabular-nums', STUDIO_PIPELINE_NODES[2].toneClass]">
                                {{ STUDIO_PIPELINE_NODES[2].badge }}
                            </span>
                        </div>
                        <div class="flex items-center justify-center text-muted-foreground/75" aria-hidden="true">
                            <ArrowRight class="size-3.5" />
                        </div>
                        <!-- 第 4 节点 -->
                        <div class="flex items-center justify-between gap-1.5 rounded-[10px] border border-slate-200/85 bg-white/88 px-2 py-1.5 dark:border-white/10 dark:bg-white/[0.045]">
                            <span class="flex min-w-0 items-center gap-1.5">
                                <span class="flex size-[26px] shrink-0 items-center justify-center rounded-[7px] bg-violet-500/12 text-violet-600 dark:bg-violet-500/20 dark:text-violet-300">
                                    <Zap class="size-3.5" aria-hidden="true" />
                                </span>
                                <span class="truncate text-[11.5px] font-medium text-foreground">
                                    {{ STUDIO_PIPELINE_NODES[3].label }}
                                </span>
                            </span>
                            <span :class="['shrink-0 rounded-full px-1.5 py-0.5 text-[10px] font-semibold tabular-nums', STUDIO_PIPELINE_NODES[3].toneClass]">
                                {{ STUDIO_PIPELINE_NODES[3].badge }}
                            </span>
                        </div>
                    </div>
                </div>
            </div>

            <!-- 4. 底栏双按钮：电光钴蓝至青翠流光主按钮 + 保存草稿 -->
            <div class="flex items-center gap-2.5 pt-1">
                <button
                    type="button"
                    data-test="submit"
                    :disabled="props.pending"
                    class="vp-studio-cta-btn flex flex-1 items-center justify-center gap-2 px-4 py-2.5 text-[13px] disabled:cursor-not-allowed disabled:opacity-60"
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
