<script setup lang="ts">
import BeContextMeter from "@/components/motion/BeContextMeter.vue";
import {
  ROUTABLE_NODE_TYPES,
  listNodeRouting,
  updateNodeRouting,
} from "@/api/llm-routing";
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import {
    ChevronDown,
    Cpu,
    Ellipsis,
    ExternalLink,
    Eye,
    EyeOff,
    FileJson,
    HelpCircle,
    History,
    Loader2,
    Lock,
    Pencil,
    Plus,
    Search,
    ShieldCheck,
    Star,
    Trash2,
    X,
    Zap,
} from "lucide-vue-next";

import AnimatedCollapse from "@/components/common/AnimatedCollapse.vue";
import ConfirmBar from "@/components/common/ConfirmBar.vue";
import ErrorBanner from "@/components/common/ErrorBanner.vue";
import ProviderIcon from "@/components/models/ProviderIcon.vue";
import ProviderSelect from "@/components/models/ProviderSelect.vue";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { MotionDialog } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, type SelectOption } from "@/components/ui/select";
import { useDebouncedRef } from "@/composables/useDebouncedRef";
import { useDelayedLoading } from "@/composables/useDelayedLoading";
import { useSearchShortcut } from "@/composables/useSearchShortcut";
import { toastError, toastSuccess } from "@/lib/toast";
import {
    deleteDataSourceCredential,
    listDataSourceCredentials,
    saveDataSourceCredential,
} from "@/api/data-source-credentials";
import {
    createLLMCredential,
    deleteLLMCredential,
    listLLMCredentials,
    listLLMProviders,
    probeGeneration,
    probeLLMCredential,
    testLLMCredential,
    updateLLMCredential,
} from "@/api/llm-credentials";
import type {
    DataSourceCredentialInfo,
    LLMCredentialInfo,
    LLMProbeResult,
    LLMProviderKey,
    LLMProviderOption,
} from "@/api/types";

/**
 * 我的模型（Issue #15 BYOK）。
 *
 * ## 三条必须让用户理解的事
 *
 * 1. **key 只进不出**：保存后只显示 `sk-…abcd`，平台也解不出原始值给前端；
 *    要换只能重新填一把。
 * 2. **失败不会自动改用平台模型**：用户 key 401 时任务直接失败并说明原因，
 *    不会在用户不知情时花平台的钱。这条必须写在界面上，否则用户会以为是 bug。
 * 3. **删除凭据不影响历史任务**：任务里存的是模型快照，仍能看到当时用的模型。
 *
 * ⚠️ 测试契约：`models-empty` / `models-error` / `models-list` /
 * `model-row-<id>` / `model-create-open` / `model-form` / `model-name` /
 * `model-provider` / `model-id` / `model-key` / `model-base-url` /
 * `model-submit` / `model-cancel` / `model-edit-<id>` / `model-set-default-<id>` /
 * `model-delete-<id>` / `model-confirm-delete-<id>` /
 * `model-probe` / `model-probe-result` / `model-probe-error` / `model-test-<id>` /
 * `model-search` / `model-count` / `models-no-match`。
 */
const credentials = ref<LLMCredentialInfo[]>([]);

/** 默认把全部可路由节点初始化为空串（跟随任务勾选），避免加载态下拉框显示空白（Issue #56）。 */
function emptyRouteDraft(): Record<string, string> {
  return Object.fromEntries(ROUTABLE_NODE_TYPES.map((item) => [item.value, ""]));
}

const routeDraft = ref<Record<string, string>>(emptyRouteDraft());
const routingLoaded = ref(false);
const routeLoading = ref(false);
const routeLoadError = ref<string | null>(null);
const routeSaving = ref(false);
const routeSuccess = ref<string | null>(null);
const routeError = ref<string | null>(null);

async function loadRouting() {
  routeLoading.value = true;
  routeLoadError.value = null;
  try {
    const routes = await listNodeRouting();
    const draft = emptyRouteDraft();
    for (const route of routes) {
      draft[route.node_type] = route.credential_id;
    }
    routeDraft.value = draft;
    routingLoaded.value = true;
  } catch (err) {
    // 路由加载失败不能静默置空后仍允许保存，否则用户一点保存会误清空库里已有路由
    routeDraft.value = emptyRouteDraft();
    routingLoaded.value = false;
    routeLoadError.value = (err as Error).message || "节点路由配置加载失败";
  } finally {
    routeLoading.value = false;
  }
}

const routingMeterCategories = computed(() =>
    ROUTABLE_NODE_TYPES.map((node) => {
        const credentialId = routeDraft.value[node.value] || "";
        const credential = credentials.value.find(
            (item) => item.credential_id === credentialId,
        );
        return {
            id: node.value,
            label: node.label,
            // 展示模型名而不是凭据 ID（ID 只用于提交）
            model: credential ? `${credential.name} · ${credential.model}` : "",
        };
    }),
);

async function saveRouting() {
  if (!routingLoaded.value || routeLoadError.value) return;
  routeSaving.value = true;
  routeSuccess.value = null;
  routeError.value = null;
  try {
    const routes = Object.entries(routeDraft.value)
      .filter(([, credentialId]) => credentialId !== "")
      .map(([nodeType, credentialId]) => ({ node_type: nodeType, credential_id: credentialId }));
    const saved = await updateNodeRouting(routes);
    const msg = saved.length
      ? `已保存 ${saved.length} 条节点路由；未配置的节点继续使用任务勾选的模型。`
      : "已清空全部节点路由；所有节点继续使用任务勾选的模型。";
    routeSuccess.value = msg;
    toastSuccess(msg);
  } catch (err) {
    routeError.value = (err as Error).message || "节点路由保存失败";
  } finally {
    routeSaving.value = false;
  }
}
const providers = ref<LLMProviderOption[]>([]);
const loading = ref(true);
const showSkeleton = useDelayedLoading(loading);
const error = ref<string | null>(null);

const showForm = ref(false);
const editingId = ref<string | null>(null);
const submitting = ref(false);
const showApiKey = ref(false);
const openActionMenuId = ref<string | null>(null);
let skipProviderWatch = false;

interface QuickProviderItem {
    provider: LLMProviderKey;
    label: string;
    subtitle: string;
}

const QUICK_PROVIDERS: readonly QuickProviderItem[] = [
    { provider: "deepseek", label: "DeepSeek", subtitle: "推理与长文" },
    { provider: "openai", label: "OpenAI", subtitle: "GPT 系列模型" },
    { provider: "moonshot", label: "Kimi", subtitle: "超长上下文" },
    { provider: "qwen", label: "通义千问", subtitle: "中文学术友好" },
    { provider: "siliconflow", label: "硅基流动", subtitle: "开源模型聚合" },
    { provider: "custom", label: "自定义兼容", subtitle: "OpenAI 兼容接口" },
];

const routedStageCount = computed(
    () => ROUTABLE_NODE_TYPES.filter((node) => Boolean(routeDraft.value[node.value])).length,
);

const PROVIDER_MODEL_PLACEHOLDERS: Partial<Record<LLMProviderKey, string>> = {
    deepseek: "例如：deepseek-chat / deepseek-reasoner",
    openai: "例如：gpt-4o-mini / gpt-4.1",
    moonshot: "例如：kimi-k2-0905-preview",
    siliconflow: "例如：Qwen/Qwen3-32B",
    glm: "例如：glm-4.6",
    qwen: "例如：qwen-plus",
    custom: "输入 OpenAI 兼容模型 ID",
};

const modelPlaceholder = computed(
    () =>
        PROVIDER_MODEL_PLACEHOLDERS[formProvider.value] ??
        "例如：deepseek-chat / gpt-4o-mini",
);

const rowFeedback = ref<Record<string, { ok: boolean; message: string }>>({});

const formName = ref("");
const formProvider = ref<LLMProviderKey>("deepseek");
const formModel = ref("");
const formApiKey = ref("");
const formBaseUrl = ref("");
const formDefault = ref(false);
/** 容量声明：保持字符串原样，提交时再解析（清空要能区分「未填」与 0）。 */
const formContextWindow = ref("");
const formMaxOutput = ref("");
// 能力声明（参照 DeepSeek Harness 模型目录）：输入类型 + 推理等级档位
const formSupportsText = ref(true);
const formSupportsImage = ref(false);
const formTiers = ref<{ label: string; value: string }[]>([]);
// 失败回退平台（Issue #28）：默认关——静默烧平台钱必须由用户显式选择
const formAllowFallback = ref(false);
// json_mode 只由「生成能力探测」写入，表单里不可勾选；编辑时原样带回，避免整体替换把它抹掉
const formJsonMode = ref(false);

function addTier() {
    if (formTiers.value.length >= 4) return;
    formTiers.value.push({ label: "", value: "" });
}

const busyId = ref<string | null>(null);
const confirmDeleteId = ref<string | null>(null);
/** 列表内搜索（凭据上限 20，客户端过滤足够；300ms 防抖，清空时立即恢复全量）。 */
const search = ref("");
const { debounced: debouncedSearch } = useDebouncedRef(search, {
    delay: 300,
    immediateOnEmpty: true,
});
useSearchShortcut('[data-test="model-search"]');

/**
 * 测试连接状态（Issue #15 P1）。
 *
 * 刻意分成表单态与列表态两套：表单里测的是「还没保存的配置」，
 * 列表里测的是「库里的凭据」。混用一个 ref 会让结果串台。
 */
const probeBusy = ref(false);
const probeResult = ref<LLMProbeResult | null>(null);
const probeError = ref<string | null>(null);
const modelOptions = ref<string[]>([]);
/** 下拉里选中「自定义」后切回输入框：厂商 /models 不一定列全所有可用模型。 */
const customModel = ref(false);
const testingId = ref<string | null>(null);

/**
 * 模型预设（2026-11-17）：上下文窗口 / 最大输出是**模型本身的属性**，
 * 放在设置模型的地方随模型一起保存，不是给用户看的展示项。
 * 快捷值按厂商常见规格成对给出，一键填两框；仍可手改。
 */
const MODEL_PRESETS = [
    { label: "1M / 128K", context: 1_000_000, output: 128_000 },
    { label: "200K / 64K", context: 200_000, output: 64_000 },
    { label: "128K / 16K", context: 128_000, output: 16_384 },
    { label: "64K / 8K", context: 65_536, output: 8_192 },
] as const;

function applyPreset(preset: (typeof MODEL_PRESETS)[number]) {
    formContextWindow.value = String(preset.context);
    formMaxOutput.value = String(preset.output);
}

const isEditing = computed(() => editingId.value !== null);
const selectedProvider = computed(
    () =>
        providers.value.find((item) => item.provider === formProvider.value) ??
        null,
);
const requiresBaseUrl = computed(
    () => selectedProvider.value?.requires_base_url ?? false,
);
const isEmpty = computed(() => credentials.value.length === 0);
const filteredCredentials = computed(() => {
    const query = debouncedSearch.value.trim().toLowerCase();
    if (!query) {
        return credentials.value;
    }
    return credentials.value.filter((credential) =>
        [credential.name, credential.provider_label, credential.model].some(
            (value) => value.toLowerCase().includes(query),
        ),
    );
});

function onDocumentPointerDown(event: Event) {
    if (!openActionMenuId.value) return;
    const target = event.target as HTMLElement | null;
    if (target?.closest('[data-test^="model-row-actions-container-"]')) return;
    openActionMenuId.value = null;
}

function onWindowKeydown(event: KeyboardEvent) {
    if (!openActionMenuId.value || event.isComposing || event.keyCode === 229) return;
    if (event.key === "Escape") {
        openActionMenuId.value = null;
    }
}

onMounted(() => {
    void refresh();
    void loadWanfangCredential();
    if (typeof document !== "undefined") {
        document.addEventListener("pointerdown", onDocumentPointerDown);
    }
    if (typeof window !== "undefined") {
        window.addEventListener("keydown", onWindowKeydown);
    }
});

onBeforeUnmount(() => {
    if (typeof document !== "undefined") {
        document.removeEventListener("pointerdown", onDocumentPointerDown);
    }
    if (typeof window !== "undefined") {
        window.removeEventListener("keydown", onWindowKeydown);
    }
});

/** 下拉里「自定义」的哨兵值：不能与真实模型名冲突。 */
const CUSTOM_MODEL = "__custom__";

/** 把输入框里的字符串解析成正整数；空串 = 未填写（null）。 */
function parseTokens(raw: string): number | null {
    const text = raw.trim();
    if (!text) {
        return null;
    }
    const value = Number(text);
    if (!Number.isFinite(value) || !Number.isInteger(value) || value <= 0) {
        return null;
    }
    return value;
}

/**
 * 人类可读的 token 数。
 *
 * 1000000 写成「1M」、128000 写成「128K」—— 这是用户在厂商文档里看到的写法，
 * 写成一串零要靠数才知道是多大。
 */
const advancedModelOpen = ref(false);

const advancedSummary = computed(() => {
    const ctx = parseTokens(formContextWindow.value);
    const out = parseTokens(formMaxOutput.value);
    const capText =
        ctx !== null || out !== null
            ? `${formatTokens(ctx)} / ${formatTokens(out)}`
            : "默认容量";
    const extras: string[] = [capText];
    if (formSupportsImage.value) extras.push("支持图片");
    if (formTiers.value.length > 0) extras.push(`${formTiers.value.length} 档推理`);
    extras.push(formAllowFallback.value ? "允许回退" : "不回退平台");
    return extras.join(" · ");
});

function routingOptionLabel(cred: LLMCredentialInfo, nodeValue: string): string {
    const base = `${cred.name}（${cred.model}）`;
    if (cred.status !== "active") {
        return `${base}（已失效）`;
    }
    if (nodeValue === "planner" && !cred.capabilities?.json_mode) {
        return `${base}（需先探测 JSON）`;
    }
    return base;
}

function isRoutingOptionDisabled(cred: LLMCredentialInfo, nodeValue: string): boolean {
    if (routeDraft.value[nodeValue] === cred.credential_id) {
        return false;
    }
    if (cred.status !== "active") {
        return true;
    }
    if (nodeValue === "planner" && !cred.capabilities?.json_mode) {
        return true;
    }
    return false;
}

/** 构造各执行阶段模型的自定义下拉选项列表。 */
function routingSelectOptions(nodeValue: string): SelectOption[] {
    return [
        { value: "", label: "跟随任务勾选的模型" },
        ...credentials.value.map((cred) => ({
            value: cred.credential_id,
            label: routingOptionLabel(cred, nodeValue),
            disabled: isRoutingOptionDisabled(cred, nodeValue),
        })),
    ];
}

const probeModelSelectOptions = computed<SelectOption[]>(() => [
    ...modelOptions.value.map((item) => ({ value: item, label: item })),
    { value: CUSTOM_MODEL, label: "自定义…" },
]);

function formatTokens(value: number | null | undefined): string {
    if (value === null || value === undefined) {
        return "未设置";
    }
    if (value >= 1_000_000) {
        const millions = value / 1_000_000;
        return `${Number.isInteger(millions) ? millions : millions.toFixed(1)}M`;
    }
    if (value >= 1_000) {
        const thousands = value / 1_000;
        return `${Number.isInteger(thousands) ? thousands : thousands.toFixed(1)}K`;
    }
    return String(value);
}

/** 下拉选中真实模型 or 切到自定义输入。 */
function selectModel(value: string) {
    if (value === CUSTOM_MODEL) {
        customModel.value = true;
        formModel.value = "";
        return;
    }
    customModel.value = false;
    formModel.value = value;
}

async function refresh() {
    loading.value = true;
    error.value = null;
    // 两个接口独立失败：厂商目录挂了不该让「已保存的凭据」也消失
    void loadRouting();
    const [listResult, providerResult] = await Promise.allSettled([
        listLLMCredentials(),
        listLLMProviders(),
    ]);
    if (listResult.status === "fulfilled") {
        credentials.value = listResult.value;
    } else {
        error.value =
            (listResult.reason as Error)?.message || "模型凭据加载失败";
    }
    if (providerResult.status === "fulfilled") {
        providers.value = providerResult.value;
    }
    loading.value = false;
}

function resetForm() {
    editingId.value = null;
    showApiKey.value = false;
    advancedModelOpen.value = false;
    formName.value = "";
    skipProviderWatch = true;
    formProvider.value = "deepseek";
    skipProviderWatch = false;
    formModel.value = "";
    formApiKey.value = "";
    formBaseUrl.value = "";
    formDefault.value = false;
    formContextWindow.value = "";
    formMaxOutput.value = "";
    formSupportsText.value = true;
    formSupportsImage.value = false;
    formAllowFallback.value = false;
    formJsonMode.value = false;
    formTiers.value = [];
    probeResult.value = null;
    probeError.value = null;
    modelOptions.value = [];
    customModel.value = false;
}

watch(formProvider, () => {
    if (skipProviderWatch || isEditing.value) return;
    modelOptions.value = [];
    probeResult.value = null;
    probeError.value = null;
    customModel.value = false;
});

function openCreate(presetProvider?: LLMProviderKey) {
    resetForm();
    openActionMenuId.value = null;
    if (presetProvider) {
        const matched = providers.value.find((item) => item.provider === presetProvider);
        skipProviderWatch = true;
        formProvider.value = matched ? matched.provider : presetProvider;
        skipProviderWatch = false;
    } else if (providers.value.length > 0) {
        skipProviderWatch = true;
        formProvider.value = providers.value[0].provider;
        skipProviderWatch = false;
    }
    formDefault.value = credentials.value.length === 0;
    showForm.value = true;
}

function openEdit(credential: LLMCredentialInfo) {
    openActionMenuId.value = null;
    showApiKey.value = false;
    editingId.value = credential.credential_id;
    formName.value = credential.name;
    skipProviderWatch = true;
    formProvider.value = credential.provider;
    skipProviderWatch = false;
    formModel.value = credential.model;
    formApiKey.value = "";
    formBaseUrl.value =
        credential.provider === "custom" ? credential.base_url : "";
    formDefault.value = credential.is_default;
    formContextWindow.value = credential.context_window?.toString() ?? "";
    formMaxOutput.value = credential.max_output_tokens?.toString() ?? "";
    const caps = (credential.capabilities ?? {}) as {
        text?: boolean;
        image?: boolean;
        json_mode?: boolean;
        reasoning_tiers?: { label: string; value: string }[];
    };
    formSupportsText.value = caps.text !== false;
    formSupportsImage.value = caps.image === true;
    formAllowFallback.value = credential.allow_platform_fallback;
    formJsonMode.value = caps.json_mode === true;
    formTiers.value = Array.isArray(caps.reasoning_tiers)
        ? caps.reasoning_tiers.map((tier) => ({
              label: String(tier.label ?? ""),
              value: String(tier.value ?? ""),
          }))
        : [];
    probeResult.value = null;
    probeError.value = null;
    modelOptions.value = [];
    customModel.value = false;
    showForm.value = true;
}

function closeForm() {
    showForm.value = false;
    resetForm();
}

function validate(): string | null {
    if (!formName.value.trim()) {
        return "请填写名称（用于辨认是哪把 key）";
    }
    if (!formModel.value.trim()) {
        return "请填写模型名，例如 deepseek-chat";
    }
    if (!isEditing.value && !formApiKey.value.trim()) {
        return "请填写 API Key";
    }
    if (requiresBaseUrl.value && !formBaseUrl.value.trim()) {
        return "自定义端点必须填写 base_url（OpenAI 兼容）";
    }
    if (
        formContextWindow.value.trim() &&
        parseTokens(formContextWindow.value) === null
    ) {
        return "上下文窗口需为正整数（token）";
    }
    if (
        formMaxOutput.value.trim() &&
        parseTokens(formMaxOutput.value) === null
    ) {
        return "最大输出需为正整数（token）";
    }
    const context = parseTokens(formContextWindow.value);
    const output = parseTokens(formMaxOutput.value);
    if (context !== null && output !== null && output > context) {
        return "最大输出不能大于上下文窗口";
    }
    return null;
}

/**
 * 测试连接（表单态）。
 *
 * 编辑已有凭据且 key 留空时，只能测库里的那份（前端拿不到明文），
 * 因此走 `credential_id`；否则测用户刚填的配置，**不落库**。
 */
async function probeForm() {
    probeResult.value = null;
    probeError.value = null;
    modelOptions.value = [];

    const editing = editingId.value;
    const useSaved = editing !== null && !formApiKey.value.trim();
    if (!useSaved) {
        if (!formApiKey.value.trim()) {
            probeError.value = "请先填写 API Key 再测试";
            return;
        }
        if (requiresBaseUrl.value && !formBaseUrl.value.trim()) {
            probeError.value = "自定义端点必须先填写 base_url";
            return;
        }
    }

    probeBusy.value = true;
    try {
        const result = await probeLLMCredential(
            useSaved
                ? { credential_id: editing }
                : {
                      provider: formProvider.value,
                      api_key: formApiKey.value.trim(),
                      ...(requiresBaseUrl.value
                          ? { base_url: formBaseUrl.value.trim() }
                          : {}),
                  },
        );
        probeResult.value = result;
        if (result.ok) {
            modelOptions.value = result.models;
            customModel.value = false;
            // 模型名还空着就替用户填第一个，省掉手打错名字导致的 404
            if (!formModel.value.trim() && result.models.length > 0) {
                formModel.value = result.models[0];
            }
        }
    } catch (err) {
        // 4xx/5xx 与「连通性失败」是两件事：这里只可能是请求本身被拒
        probeError.value = (err as Error).message || "测试请求失败";
    } finally {
        probeBusy.value = false;
    }
}

/** 测试已保存凭据（列表态）；失败会累加计数，达阈值自动标为 invalid。 */
async function probeSaved(credential: LLMCredentialInfo) {
    testingId.value = credential.credential_id;
    error.value = null;
    try {
        const result = await testLLMCredential(credential.credential_id);
        // 必须先刷新再写消息：refresh() 会清空 error，顺序反了消息就没了
        await refresh();
        if (result.ok) {
            const msg = `连接正常（${result.latency_ms}ms，${result.models.length} 个模型）`;
            rowFeedback.value = {
                ...rowFeedback.value,
                [credential.credential_id]: { ok: true, message: msg },
            };
            toastSuccess(
                `「${credential.name}」连接正常（${result.latency_ms}ms，${
                    result.models.length
                } 个模型）`,
            );
        } else {
            const msg = `测试失败：${result.error ?? "未知错误"}`;
            rowFeedback.value = {
                ...rowFeedback.value,
                [credential.credential_id]: { ok: false, message: msg },
            };
            error.value = `「${credential.name}」${msg}`;
        }
    } catch (err) {
        const msg = (err as Error).message || "测试失败";
        rowFeedback.value = {
            ...rowFeedback.value,
            [credential.credential_id]: { ok: false, message: msg },
        };
        error.value = msg;
    } finally {
        testingId.value = null;
    }
}

/**
 * 生成能力探测（Issue #28）：planner 门禁依赖 capabilities.json_mode。
 * ⚠️ 用用户 key 发一次真实请求（约 100 token），按钮文案已注明。
 */
const probingGenId = ref<string | null>(null);
const genProbeResult = ref<{ ok: boolean; error: string | null } | null>(null);

async function probeGenerationFor(credential: LLMCredentialInfo) {
    probingGenId.value = credential.credential_id;
    genProbeResult.value = null;
    error.value = null;
    try {
        const result = await probeGeneration(credential.credential_id);
        await refresh();
        genProbeResult.value = { ok: result.ok, error: result.error };
        if (result.ok) {
            rowFeedback.value = {
                ...rowFeedback.value,
                [credential.credential_id]: {
                    ok: true,
                    message: `结构化输出探测通过（${result.latency_ms}ms）`,
                },
            };
            toastSuccess(
                `「${credential.name}」通过结构化输出探测（${result.latency_ms}ms），可固定为规划模型`,
            );
        } else {
            const msg = `生成探测未通过：${result.error ?? "未知错误"}`;
            rowFeedback.value = {
                ...rowFeedback.value,
                [credential.credential_id]: { ok: false, message: msg },
            };
            error.value = `「${credential.name}」${msg}`;
        }
    } catch (err) {
        const msg = (err as Error).message || "生成探测失败";
        rowFeedback.value = {
            ...rowFeedback.value,
            [credential.credential_id]: { ok: false, message: msg },
        };
        error.value = msg;
    } finally {
        probingGenId.value = null;
    }
}

/** 能力徽章文案：文本 · 图片 · N 档推理 */
function capabilitiesLabel(credential: LLMCredentialInfo): string {
    const caps = (credential.capabilities ?? {}) as {
        text?: boolean;
        image?: boolean;
        json_mode?: boolean;
        reasoning_tiers?: unknown[];
    };
    const parts = [caps.text !== false ? "文本" : "", caps.image ? "图片" : ""].filter(
        Boolean,
    );
    if (caps.json_mode) parts.push("JSON");
    const tiers = Array.isArray(caps.reasoning_tiers) ? caps.reasoning_tiers.length : 0;
    if (tiers) parts.push(`${tiers} 档推理`);
    return parts.length ? parts.join(" · ") : "未声明能力";
}

async function submitForm() {
    const problem = validate();
    if (problem) {
        error.value = problem;
        return;
    }
    submitting.value = true;
    error.value = null;
    // 空输入 = 清除声明（update 显式传 null，后端按「清除」处理）
    const contextWindow = parseTokens(formContextWindow.value);
    const maxOutput = parseTokens(formMaxOutput.value);
    // 能力声明：只提交填写完整的档位（空 label/value 行视为未填）
    const capabilities = {
        text: formSupportsText.value,
        image: formSupportsImage.value,
        json_mode: formJsonMode.value,
        reasoning_tiers: formTiers.value
            .map((tier) => ({ label: tier.label.trim(), value: tier.value.trim() }))
            .filter((tier) => tier.label && tier.value),
    };
    try {
        if (editingId.value) {
            await updateLLMCredential(editingId.value, {
                name: formName.value.trim(),
                model: formModel.value.trim(),
                context_window: contextWindow,
                max_output_tokens: maxOutput,
                allow_platform_fallback: formAllowFallback.value,
                capabilities,
                ...(formApiKey.value.trim()
                    ? { api_key: formApiKey.value.trim() }
                    : {}),
                ...(requiresBaseUrl.value
                    ? { base_url: formBaseUrl.value.trim() }
                    : {}),
            });
            toastSuccess(`已更新「${formName.value.trim()}」`);
        } else {
            await createLLMCredential({
                name: formName.value.trim(),
                provider: formProvider.value,
                model: formModel.value.trim(),
                api_key: formApiKey.value.trim(),
                context_window: contextWindow,
                max_output_tokens: maxOutput,
                allow_platform_fallback: formAllowFallback.value,
                capabilities,
                ...(requiresBaseUrl.value
                    ? { base_url: formBaseUrl.value.trim() }
                    : {}),
                is_default: formDefault.value,
            });
            toastSuccess(`已添加「${formName.value.trim()}」`);
        }
        closeForm();
        await refresh();
    } catch (err) {
        error.value = (err as Error).message || "保存失败";
    } finally {
        submitting.value = false;
    }
}

async function setDefault(credential: LLMCredentialInfo) {
    if (credential.is_default) {
        return;
    }
    busyId.value = credential.credential_id;
    error.value = null;
    const prevDefaults = new Map(
        credentials.value.map((item) => [item.credential_id, item.is_default]),
    );
    credentials.value = credentials.value.map((item) => ({
        ...item,
        is_default: item.credential_id === credential.credential_id,
    }));
    try {
        const updated = await updateLLMCredential(credential.credential_id, {
            is_default: true,
        });
        if (updated && typeof updated === "object" && "credential_id" in updated) {
            credentials.value = credentials.value.map((item) =>
                item.credential_id === updated.credential_id
                    ? { ...updated, is_default: true }
                    : { ...item, is_default: false },
            );
        }
        toastSuccess(`「${credential.name}」已设为默认模型`);
    } catch (err) {
        credentials.value = credentials.value.map((item) => ({
            ...item,
            is_default: prevDefaults.get(item.credential_id) ?? item.is_default,
        }));
        const msg = (err as Error).message || "设置默认失败";
        error.value = msg;
        toastError(msg);
    } finally {
        busyId.value = null;
    }
}

function requestRemoveCredential(credential: LLMCredentialInfo) {
    openActionMenuId.value = null;
    confirmDeleteId.value = credential.credential_id;
}

async function confirmRemoveCredential(credential: LLMCredentialInfo) {
    busyId.value = credential.credential_id;
    error.value = null;
    try {
        await deleteLLMCredential(credential.credential_id);
        confirmDeleteId.value = null;
        toastSuccess(`已删除「${credential.name}」`);
        await refresh();
    } catch (err) {
        error.value = (err as Error).message || "删除失败";
    } finally {
        busyId.value = null;
    }
}

// ===== 万方中文文献源（Issue #67 BYOK）=====
// 万方按基础检索次数计费（约 ¥0.01/次），Key 由用户自带并加密存储；
// 不配置也能用免费的 arXiv / OpenAlex，只是中文文献覆盖会差一些。
const wanfangCredential = ref<DataSourceCredentialInfo | null>(null);
const wanfangKeyInput = ref("");
const wanfangSaving = ref(false);
const wanfangError = ref<string | null>(null);
const wanfangMessage = ref<string | null>(null);
const confirmRemoveWanfang = ref(false);
const wanfangReplacing = ref(false);
const wanfangGuideOpen = ref(false);

async function loadWanfangCredential() {
    try {
        const list = await listDataSourceCredentials();
        wanfangCredential.value =
            list.find((item) => item.provider === "wanfang") ?? null;
    } catch {
        // 数据源状态加载失败不阻塞模型凭据页：卡片按「未配置」展示
        wanfangCredential.value = null;
    }
}

async function saveWanfangKey() {
    const apiKey = wanfangKeyInput.value.trim();
    if (!apiKey) {
        wanfangError.value = "请填写万方 App Key";
        return;
    }
    wanfangSaving.value = true;
    wanfangError.value = null;
    wanfangMessage.value = null;
    try {
        wanfangCredential.value = await saveDataSourceCredential("wanfang", apiKey);
        wanfangKeyInput.value = "";
        wanfangReplacing.value = false;
        wanfangMessage.value = "已保存，密钥加密存储（只显示脱敏掩码）";
        toastSuccess("万方 Key 已保存");
    } catch (err) {
        wanfangError.value = (err as Error).message || "保存失败";
    } finally {
        wanfangSaving.value = false;
    }
}

async function removeWanfangKey() {
    wanfangSaving.value = true;
    wanfangError.value = null;
    wanfangMessage.value = null;
    try {
        await deleteDataSourceCredential("wanfang");
        confirmRemoveWanfang.value = false;
        wanfangCredential.value = null;
        wanfangMessage.value = "已删除万方 Key，后续任务回落免费源";
        toastSuccess("已删除万方 Key");
    } catch (err) {
        wanfangError.value = (err as Error).message || "删除失败";
    } finally {
        wanfangSaving.value = false;
    }
}

function statusOf(credential: LLMCredentialInfo): {
    label: string;
    variant: "success" | "warning" | "muted";
} {
    if (credential.status === "disabled") {
        return { label: "已停用", variant: "muted" };
    }
    if (credential.status === "invalid") {
        return { label: "校验失败", variant: "warning" };
    }
    return { label: "可用", variant: "success" };
}
</script>

<template>
    <section class="space-y-5">
        <!-- 顶部页眉：左标题 + 单行副标，右主动作 -->
        <header class="flex flex-wrap items-center justify-between gap-3">
            <div class="min-w-0">
                <h1 class="text-lg font-semibold tracking-tight text-foreground">
                    我的模型
                </h1>
                <p class="mt-0.5 text-xs text-muted-foreground">
                    自带模型与学术数据源配置 · 密钥加密存储、只进不出
                </p>
            </div>
            <Button
                size="sm"
                data-test="model-create-open"
                class="h-8 gap-1.5 rounded-lg px-3 text-xs"
                @click="openCreate()"
            >
                <Plus :size="14" aria-hidden="true" />
                <span>添加模型</span>
            </Button>
        </header>

        <!-- 页面级错误横幅（弹窗关闭时展示在此，避免与弹窗内错误条重复） -->
        <ErrorBanner
            v-if="!showForm"
            :message="error"
            testid="models-error"
            :retryable="true"
            :retrying="loading"
            @dismiss="error = null"
            @retry="refresh()"
        />

        <!-- 方案 B：2:1 Bento 宽屏双列配置面板 -->
        <div class="grid gap-5 xl:grid-cols-[minmax(0,1.9fr)_minmax(320px,1fr)] xl:items-start">
            <!-- ===== 左主列：自定义模型 + 阶段模型路由 ===== -->
            <div class="min-w-0 space-y-5">
                <!-- Bento 卡 1：自定义模型 -->
                <section class="rounded-2xl border border-border/85 bg-card p-5 dark:border-white/[0.08] dark:bg-[#11141B]">
                    <div class="flex flex-wrap items-center justify-between gap-3">
                        <div class="flex items-center gap-2">
                            <h2 class="text-[15px] font-semibold tracking-tight text-foreground">
                                自定义模型
                            </h2>
                            <span
                                data-test="model-count"
                                class="inline-flex h-5 items-center rounded-full border border-border/80 bg-muted/60 px-2 text-[11px] font-medium text-muted-foreground tabular-nums dark:border-white/[0.08] dark:bg-white/[0.05]"
                            >
                                {{ credentials.length ? `共 ${credentials.length} 把` : "0" }}
                            </span>
                        </div>

                        <div v-if="!loading && !isEmpty" class="relative w-full sm:w-56">
                            <Search
                                :size="13"
                                class="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-muted-foreground"
                                aria-hidden="true"
                            />
                            <Input
                                v-model="search"
                                data-test="model-search"
                                class="h-8 rounded-lg pl-8 text-xs dark:bg-[#0D1016]"
                                placeholder="搜索名称 / 厂商 / 模型…"
                                aria-label="搜索模型凭据"
                            />
                        </div>
                    </div>

                    <!-- 骨架屏 -->
                    <div v-if="showSkeleton" class="mt-4 space-y-2.5" aria-busy="true" aria-label="加载中">
                        <div class="h-14 animate-pulse rounded-xl border border-border/60 bg-muted/40 motion-reduce:animate-none" />
                        <div class="h-14 animate-pulse rounded-xl border border-border/60 bg-muted/40 motion-reduce:animate-none" />
                    </div>

                    <!-- 空态：精致说明 + 6 厂商快捷接入网格 -->
                    <div
                        v-else-if="!loading && !showSkeleton && isEmpty && !error"
                        data-test="models-empty"
                        class="mt-4 rounded-xl border border-dashed border-border/80 bg-muted/15 p-4 dark:border-white/[0.08] dark:bg-[#0D1016]/70"
                    >
                        <div class="flex flex-wrap items-start justify-between gap-3">
                            <div class="min-w-0">
                                <p class="text-sm font-medium text-foreground">
                                    还没有接入自己的模型
                                </p>
                                <p class="mt-1 text-xs leading-relaxed text-muted-foreground">
                                    添加一把 API Key 后，建任务时就能选择它；不添加则一切照旧使用平台默认模型。
                                </p>
                            </div>
                        </div>

                        <div class="mt-3.5 grid grid-cols-2 gap-2 sm:grid-cols-3">
                            <button
                                v-for="item in QUICK_PROVIDERS"
                                :key="item.provider"
                                type="button"
                                :data-test="`quick-provider-${item.provider}`"
                                class="group flex items-center gap-2.5 rounded-xl border border-border/80 bg-background/80 px-3 py-2.5 text-left transition-colors hover:border-primary/45 hover:bg-primary/[0.04] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring dark:border-white/[0.07] dark:bg-[#141821] dark:hover:border-[#4F7DF3]/45"
                                @click="openCreate(item.provider)"
                            >
                                <span class="flex size-8 shrink-0 items-center justify-center rounded-lg border border-border/80 bg-muted/40 dark:border-white/[0.08] dark:bg-[#191E2A]">
                                    <ProviderIcon :provider="item.provider" :size="18" />
                                </span>
                                <span class="min-w-0 flex-1">
                                    <span class="block truncate text-xs font-medium text-foreground group-hover:text-primary">
                                        {{ item.label }}
                                    </span>
                                    <span class="block truncate text-[11px] text-muted-foreground">
                                        {{ item.subtitle }}
                                    </span>
                                </span>
                            </button>
                        </div>
                    </div>

                    <!-- 已接入凭据列表 -->
                    <template v-else-if="!loading && !showSkeleton">
                        <ul
                            v-if="filteredCredentials.length > 0"
                            class="mt-4 divide-y divide-border/70 rounded-xl border border-border/75 bg-background/50 dark:divide-white/[0.06] dark:border-white/[0.07] dark:bg-[#0D1016]/80"
                            data-test="models-list"
                        >
                            <li
                                v-for="credential in filteredCredentials"
                                :key="credential.credential_id"
                                :class="[
                                    'flex flex-col gap-2.5 px-4 py-3.5 text-sm transition-colors first:rounded-t-xl last:rounded-b-xl',
                                    showForm && editingId === credential.credential_id
                                        ? 'bg-primary/[0.06] ring-1 ring-inset ring-primary/35'
                                        : 'hover:bg-muted/25 dark:hover:bg-white/[0.02]',
                                ]"
                                :data-test="`model-row-${credential.credential_id}`"
                            >
                                <div class="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                                    <div class="flex min-w-0 flex-1 items-start gap-3">
                                        <span
                                            class="mt-0.5 flex size-9 shrink-0 items-center justify-center rounded-xl border border-border/80 bg-muted/35 dark:border-white/[0.08] dark:bg-[#161B26]"
                                            aria-hidden="true"
                                        >
                                            <ProviderIcon :provider="credential.provider" :size="20" />
                                        </span>
                                        <div class="min-w-0 flex-1">
                                            <div class="flex flex-wrap items-center gap-1.5">
                                                <span class="truncate text-sm font-medium text-foreground">
                                                    {{ credential.name }}
                                                </span>
                                                <Badge
                                                    v-if="showForm && editingId === credential.credential_id"
                                                    variant="secondary"
                                                    data-test="model-editing-badge"
                                                >
                                                    编辑中
                                                </Badge>
                                                <Badge v-if="credential.is_default" variant="default">
                                                    默认
                                                </Badge>
                                                <span
                                                    :class="[
                                                        'inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium',
                                                        statusOf(credential).variant === 'success'
                                                            ? 'bg-success/10 text-success'
                                                            : statusOf(credential).variant === 'warning'
                                                              ? 'bg-warning/10 text-warning'
                                                              : 'bg-muted text-muted-foreground',
                                                    ]"
                                                >
                                                    <span
                                                        :class="[
                                                            'size-1.5 rounded-full',
                                                            statusOf(credential).variant === 'success'
                                                                ? 'bg-success'
                                                                : statusOf(credential).variant === 'warning'
                                                                  ? 'bg-warning'
                                                                  : 'bg-muted-foreground',
                                                        ]"
                                                        aria-hidden="true"
                                                    />
                                                    {{ statusOf(credential).label }}
                                                </span>
                                            </div>
                                            <div class="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
                                                <span class="font-medium text-foreground/85">
                                                    {{ credential.provider_label }}
                                                </span>
                                                <span aria-hidden="true">·</span>
                                                <span class="font-mono text-[11px]">{{ credential.model }}</span>
                                                <span
                                                    data-test="model-capabilities-badge"
                                                    class="inline-flex items-center rounded bg-muted/70 px-1.5 py-0.5 text-[10px] text-muted-foreground"
                                                >
                                                    {{ capabilitiesLabel(credential) }}
                                                </span>
                                                <span
                                                    v-if="credential.context_window || credential.max_output_tokens"
                                                    data-test="model-capacity-badge"
                                                    class="inline-flex items-center rounded bg-muted/70 px-1.5 py-0.5 text-[10px] text-muted-foreground tabular-nums"
                                                >
                                                    {{ formatTokens(credential.context_window) }} / {{ formatTokens(credential.max_output_tokens) }}
                                                </span>
                                                <span
                                                    v-if="credential.allow_platform_fallback"
                                                    data-test="model-fallback-badge"
                                                    class="inline-flex items-center rounded border border-warning/30 bg-warning/10 px-1.5 py-0.5 text-[10px] text-warning"
                                                >
                                                    允许回退平台
                                                </span>
                                                <code class="rounded bg-muted/70 px-1.5 py-0.5 font-mono text-[11px]">
                                                    {{ credential.masked_key }}
                                                </code>
                                            </div>
                                            <div
                                                v-if="credential.provider === 'custom'"
                                                class="mt-1 break-all text-[11px] text-muted-foreground"
                                                :title="credential.base_url"
                                            >
                                                {{ credential.base_url }}
                                            </div>
                                            <p v-if="credential.last_error" class="mt-1 text-xs text-warning">
                                                {{ credential.last_error }}
                                            </p>
                                        </div>
                                    </div>

                                    <!-- 精简操作区：仅保留「测试」+「⋯ 更多」 -->
                                    <div
                                        :data-test="`model-row-actions-container-${credential.credential_id}`"
                                        class="relative flex shrink-0 items-center justify-end gap-1.5"
                                    >
                                        <Button
                                            variant="outline"
                                            size="sm"
                                            class="h-7 gap-1 rounded-lg px-2.5 text-xs"
                                            :disabled="testingId === credential.credential_id"
                                            :data-test="`model-test-${credential.credential_id}`"
                                            @click="probeSaved(credential)"
                                        >
                                            <Loader2
                                                v-if="testingId === credential.credential_id"
                                                :size="12"
                                                class="animate-spin motion-reduce:animate-none"
                                                aria-hidden="true"
                                            />
                                            <Zap v-else :size="12" :stroke-width="1.75" aria-hidden="true" />
                                            <span>
                                                {{ testingId === credential.credential_id ? "测试中…" : "测试" }}
                                            </span>
                                        </Button>

                                        <button
                                            type="button"
                                            :data-test="`model-actions-${credential.credential_id}`"
                                            aria-label="更多操作"
                                            aria-haspopup="menu"
                                            :aria-expanded="openActionMenuId === credential.credential_id"
                                            class="inline-flex size-7 items-center justify-center rounded-lg border border-border/80 bg-background text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                                            @click="
                                                openActionMenuId =
                                                    openActionMenuId === credential.credential_id
                                                        ? null
                                                        : credential.credential_id
                                            "
                                        >
                                            <Ellipsis :size="14" aria-hidden="true" />
                                        </button>

                                        <Transition name="vp-fade-micro">
                                            <div
                                                v-if="openActionMenuId === credential.credential_id"
                                                role="menu"
                                                aria-label="模型凭据操作"
                                                class="absolute top-full right-0 z-30 mt-1.5 w-44 rounded-xl border border-border-strong bg-popover p-1 text-xs text-popover-foreground shadow-raised dark:border-white/[0.11] dark:bg-[#151922]"
                                            >
                                                <button
                                                    v-if="!credential.is_default"
                                                    type="button"
                                                    role="menuitem"
                                                    class="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-foreground transition-colors hover:bg-muted disabled:opacity-50"
                                                    :disabled="busyId === credential.credential_id"
                                                    :data-test="`model-set-default-${credential.credential_id}`"
                                                    @click="
                                                        openActionMenuId = null;
                                                        void setDefault(credential);
                                                    "
                                                >
                                                    <Star :size="13" aria-hidden="true" />
                                                    <span>设为默认</span>
                                                </button>
                                                <button
                                                    type="button"
                                                    role="menuitem"
                                                    class="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-foreground transition-colors hover:bg-muted disabled:opacity-50"
                                                    :disabled="probingGenId === credential.credential_id"
                                                    :data-test="`model-probe-gen-${credential.credential_id}`"
                                                    title="用你的 key 发一次约 100 token 的真实请求，验证能否按指令输出 JSON"
                                                    @click="
                                                        openActionMenuId = null;
                                                        void probeGenerationFor(credential);
                                                    "
                                                >
                                                    <FileJson :size="13" aria-hidden="true" />
                                                    <span>
                                                        {{ probingGenId === credential.credential_id ? "探测中…" : "探测 JSON" }}
                                                    </span>
                                                </button>
                                                <button
                                                    type="button"
                                                    role="menuitem"
                                                    class="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-foreground transition-colors hover:bg-muted"
                                                    :data-test="`model-edit-${credential.credential_id}`"
                                                    @click="openEdit(credential)"
                                                >
                                                    <Pencil :size="13" aria-hidden="true" />
                                                    <span>编辑</span>
                                                </button>
                                                <div
                                                    v-if="confirmDeleteId !== credential.credential_id"
                                                    class="my-1 border-t border-border/70"
                                                />
                                                <button
                                                    v-if="confirmDeleteId !== credential.credential_id"
                                                    type="button"
                                                    role="menuitem"
                                                    class="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-destructive transition-colors hover:bg-destructive/10 disabled:opacity-50"
                                                    :disabled="busyId === credential.credential_id"
                                                    :data-test="`model-delete-${credential.credential_id}`"
                                                    @click="requestRemoveCredential(credential)"
                                                >
                                                    <Trash2 :size="13" :stroke-width="1.6" aria-hidden="true" />
                                                    <span>删除</span>
                                                </button>
                                            </div>
                                        </Transition>
                                    </div>
                                </div>

                                <p
                                    v-if="rowFeedback[credential.credential_id]"
                                    :data-test="`model-row-feedback-${credential.credential_id}`"
                                    :class="[
                                        'rounded-lg border px-2.5 py-1.5 text-xs',
                                        rowFeedback[credential.credential_id].ok
                                            ? 'border-success/30 bg-success/10 text-success'
                                            : 'border-destructive/30 bg-destructive/10 text-destructive',
                                    ]"
                                >
                                    {{ rowFeedback[credential.credential_id].message }}
                                </p>

                                <ConfirmBar
                                    v-if="confirmDeleteId === credential.credential_id"
                                    title="确认删除该模型凭据？"
                                    consequence="删除后无法恢复该密钥，但不影响历史任务中已保存的模型快照。"
                                    confirm-label="确认删除"
                                    cancel-label="取消"
                                    :confirm-testid="`model-confirm-delete-${credential.credential_id}`"
                                    :cancel-testid="`model-cancel-delete-${credential.credential_id}`"
                                    :loading="busyId === credential.credential_id"
                                    @confirm="confirmRemoveCredential(credential)"
                                    @cancel="confirmDeleteId = null"
                                />
                            </li>
                        </ul>

                        <div
                            v-if="filteredCredentials.length === 0"
                            data-test="models-no-match"
                            class="mt-4 flex flex-wrap items-center gap-2 rounded-xl border border-dashed border-border px-4 py-6 text-xs text-muted-foreground"
                        >
                            <span>没有匹配「{{ debouncedSearch.trim() }}」的凭据。</span>
                            <Button
                                type="button"
                                variant="outline"
                                size="sm"
                                class="h-7 text-xs"
                                data-test="models-clear-search"
                                @click="search = ''"
                            >
                                清除搜索
                            </Button>
                        </div>

                        <!-- 底行极轻快捷接入条 -->
                        <div class="mt-3.5 flex flex-wrap items-center gap-2 text-[11px] text-muted-foreground">
                            <span>+ 快速接入：</span>
                            <button
                                v-for="(item, idx) in QUICK_PROVIDERS"
                                :key="item.provider"
                                type="button"
                                :data-test="`quick-provider-link-${item.provider}`"
                                class="inline-flex items-center gap-1.5 rounded-md px-1.5 py-0.5 transition-colors hover:bg-muted/60 hover:text-foreground"
                                @click="openCreate(item.provider)"
                            >
                                <ProviderIcon :provider="item.provider" :size="12" />
                                <span>{{ item.label }}</span>
                                <span v-if="idx < QUICK_PROVIDERS.length - 1" aria-hidden="true" class="ml-0.5 opacity-40">·</span>
                            </button>
                        </div>
                    </template>
                </section>

                <!-- Bento 卡 2：阶段模型路由（3×2 紧凑宫格） -->
                <section
                    data-test="node-routing"
                    class="rounded-2xl border border-border/85 bg-card p-5 dark:border-white/[0.08] dark:bg-[#11141B]"
                >
                    <div class="flex flex-wrap items-start justify-between gap-3">
                        <div class="min-w-0">
                            <div class="flex items-center gap-2">
                                <h2 class="text-[15px] font-semibold tracking-tight text-foreground">
                                    阶段模型路由
                                </h2>
                                <span
                                    v-if="credentials.length > 0"
                                    class="inline-flex h-5 items-center rounded-full border border-border/80 bg-muted/60 px-2 text-[11px] text-muted-foreground tabular-nums dark:border-white/[0.08] dark:bg-white/[0.05]"
                                >
                                    已指定 {{ routedStageCount }} / {{ ROUTABLE_NODE_TYPES.length }}
                                </span>
                            </div>
                            <p class="mt-0.5 text-xs text-muted-foreground">
                                给不同执行阶段分配独立模型；未配置阶段继续使用任务勾选模型。
                            </p>
                        </div>
                        <Button
                            v-if="loading || credentials.length > 0"
                            data-test="routing-save"
                            type="button"
                            variant="outline"
                            size="sm"
                            class="h-8 rounded-lg px-3 text-xs"
                            :disabled="routeSaving || !routingLoaded || Boolean(routeLoadError)"
                            @click="saveRouting"
                        >
                            {{ routeSaving ? "保存中…" : "保存路由" }}
                        </Button>
                    </div>

                    <div
                        v-if="!loading && credentials.length === 0"
                        data-test="node-routing-empty"
                        class="mt-3.5 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-dashed border-border/80 bg-muted/15 px-3.5 py-3 text-xs text-muted-foreground dark:border-white/[0.08] dark:bg-[#0D1016]/70"
                    >
                        <span>先添加至少一把自定义模型凭据，即可按规划、抽取、写作等 6 个阶段独立分配模型。</span>
                        <button
                            type="button"
                            class="shrink-0 font-medium text-primary hover:underline"
                            @click="openCreate()"
                        >
                            添加模型 →
                        </button>
                    </div>

                    <template v-else>
                        <BeContextMeter
                            class="mt-3.5"
                            :capacity="ROUTABLE_NODE_TYPES.length"
                            :categories="routingMeterCategories"
                            model="按执行阶段独立指定模型"
                        />
                        <ErrorBanner
                            :message="routeLoadError || routeError"
                            testid="routing-error"
                            class="mt-3 mb-0"
                            :retryable="Boolean(routeLoadError)"
                            :retrying="routeLoading"
                            @dismiss="routeLoadError = null; routeError = null"
                            @retry="loadRouting()"
                        />
                        <p
                            v-if="routeSuccess"
                            data-test="routing-message"
                            class="mt-2 text-xs text-muted-foreground"
                        >
                            {{ routeSuccess }}
                        </p>

                        <!-- 3×2 精致阶段小卡宫格 -->
                        <div class="mt-3.5 grid gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
                            <div
                                v-for="node in ROUTABLE_NODE_TYPES"
                                :key="node.value"
                                :data-test="`routing-${node.value}`"
                                class="flex flex-col justify-between gap-2 rounded-xl border border-border/80 bg-muted/20 p-3 dark:border-white/[0.07] dark:bg-[#0D1016]"
                            >
                                <div>
                                    <div class="flex items-center justify-between gap-2">
                                        <label
                                            :for="`routing-select-${node.value}`"
                                            class="text-xs font-medium text-foreground"
                                        >
                                            {{ node.label }}
                                        </label>
                                        <span
                                            :class="[
                                                'rounded px-1.5 py-0.5 text-[10px] font-medium',
                                                routeDraft[node.value]
                                                    ? 'bg-primary/12 text-primary'
                                                    : 'bg-muted/70 text-muted-foreground',
                                            ]"
                                        >
                                            {{ routeDraft[node.value] ? "已指定" : "默认" }}
                                        </span>
                                    </div>
                                    <p class="mt-0.5 line-clamp-1 text-[11px] text-muted-foreground" :title="node.hint">
                                        {{ node.hint }}
                                    </p>
                                </div>
                                <div>
                                    <Select
                                        :id="`routing-select-${node.value}`"
                                        v-model="routeDraft[node.value]"
                                        :options="routingSelectOptions(node.value)"
                                        :test-id="`routing-select-${node.value}`"
                                        :aria-label="`${node.label}节点模型`"
                                        size="sm"
                                        class="w-full"
                                    />
                                    <span
                                        v-if="node.value === 'planner'"
                                        data-test="routing-planner-hint"
                                        class="mt-1 block text-[10px] leading-4 text-muted-foreground"
                                    >
                                        需通过「探测 JSON」才可选作规划模型
                                    </span>
                                </div>
                            </div>
                        </div>
                    </template>
                </section>
            </div>

            <!-- ===== 右辅列：文献数据源连接器 + 安全与计费约定 ===== -->
            <aside class="min-w-0 space-y-5">
                <!-- Bento 卡 3：文献数据源连接器 -->
                <section
                    id="literature-sources"
                    data-test="wanfang-byok-card"
                    class="rounded-2xl border border-border/85 bg-card p-5 dark:border-white/[0.08] dark:bg-[#11141B]"
                >
                    <div class="flex items-center justify-between gap-2">
                        <h2 class="text-[15px] font-semibold tracking-tight text-foreground">
                            文献数据源
                        </h2>
                        <span class="text-[11px] text-muted-foreground">检索源连接器</span>
                    </div>

                    <!-- 万方中文（BYOK）连接器子卡 -->
                    <div class="mt-3.5 rounded-xl border border-border/80 bg-muted/20 p-3.5 dark:border-white/[0.07] dark:bg-[#0D1016]">
                        <div class="flex items-center justify-between gap-2">
                            <span class="text-xs font-semibold text-foreground">万方中文文献源（BYOK）</span>
                            <span
                                :class="[
                                    'inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium',
                                    wanfangCredential?.configured
                                        ? 'bg-success/12 text-success'
                                        : 'bg-muted text-muted-foreground',
                                ]"
                            >
                                <span
                                    v-if="wanfangCredential?.configured"
                                    class="size-1.5 rounded-full bg-success"
                                    aria-hidden="true"
                                />
                                {{ wanfangCredential?.configured ? "已配置" : "未配置" }}
                            </span>
                        </div>

                        <ErrorBanner
                            :message="wanfangError"
                            testid="wanfang-error"
                            class="mt-2.5 mb-0"
                            @dismiss="wanfangError = null"
                        />
                        <p
                            v-if="wanfangMessage"
                            data-test="wanfang-message"
                            class="mt-2 text-xs text-muted-foreground"
                        >
                            {{ wanfangMessage }}
                        </p>

                        <!-- 已配置态：只露脱敏掩码 + 更换/移除，零教程堆砌 -->
                        <div v-if="wanfangCredential?.configured" class="mt-3 space-y-2.5">
                            <div class="flex flex-wrap items-center justify-between gap-2">
                                <code class="rounded-md border border-border/70 bg-background px-2 py-1 font-mono text-xs text-foreground">
                                    {{ wanfangCredential.key_mask }}
                                </code>
                                <span v-if="wanfangCredential.updated_at" class="text-[11px] text-muted-foreground tabular-nums">
                                    更新于 {{ wanfangCredential.updated_at.slice(0, 10) }}
                                </span>
                            </div>

                            <div class="flex flex-wrap items-center gap-1.5">
                                <Button
                                    type="button"
                                    variant="outline"
                                    size="sm"
                                    data-test="wanfang-replace-toggle"
                                    class="h-7 rounded-lg px-2.5 text-xs"
                                    @click="wanfangReplacing = !wanfangReplacing"
                                >
                                    {{ wanfangReplacing ? "收起更换" : "更换 Key" }}
                                </Button>
                                <Button
                                    v-if="!confirmRemoveWanfang"
                                    data-test="wanfang-delete"
                                    type="button"
                                    variant="ghost"
                                    size="sm"
                                    class="h-7 rounded-lg px-2 text-xs text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                                    :disabled="wanfangSaving"
                                    @click="confirmRemoveWanfang = true"
                                >
                                    <Trash2 :size="12" :stroke-width="1.6" aria-hidden="true" />
                                    <span>移除</span>
                                </Button>
                                <button
                                    type="button"
                                    data-test="wanfang-guide-toggle"
                                    class="ml-auto inline-flex items-center gap-1 text-[11px] text-muted-foreground transition-colors hover:text-foreground"
                                    @click="wanfangGuideOpen = !wanfangGuideOpen"
                                >
                                    <HelpCircle :size="12" aria-hidden="true" />
                                    <span>指引与计费</span>
                                </button>
                            </div>

                            <ConfirmBar
                                v-if="confirmRemoveWanfang"
                                data-test="wanfang-confirm-delete"
                                title="确认删除万方 Key？"
                                consequence="删除后任务不再调用万方，中文主题自动回落 arXiv + OpenAlex。"
                                confirm-label="确认删除"
                                :loading="wanfangSaving"
                                confirm-testid="wanfang-confirm-delete-confirm"
                                cancel-testid="wanfang-confirm-delete-cancel"
                                @cancel="confirmRemoveWanfang = false"
                                @confirm="removeWanfangKey"
                            />

                            <div v-if="wanfangReplacing" class="flex items-center gap-1.5 pt-1">
                                <Input
                                    id="wanfang-key-replace"
                                    v-model="wanfangKeyInput"
                                    data-test="wanfang-key"
                                    type="password"
                                    placeholder="粘贴新的万方 App Key"
                                    class="h-8 flex-1 text-xs"
                                />
                                <Button
                                    data-test="wanfang-save"
                                    type="button"
                                    size="sm"
                                    class="h-8 shrink-0 px-3 text-xs"
                                    :disabled="wanfangSaving"
                                    @click="saveWanfangKey"
                                >
                                    {{ wanfangSaving ? "保存中…" : "保存" }}
                                </Button>
                            </div>
                        </div>

                        <!-- 未配置态：直接简洁录入框 + 外链 + 折叠计费 -->
                        <div v-else class="mt-2.5 space-y-2.5">
                            <p class="text-xs leading-relaxed text-muted-foreground">
                                配置万方 App Key 后，中文课题自动加入万方期刊、学位与会议论文检索。
                            </p>
                            <div class="flex items-center gap-1.5">
                                <Input
                                    v-model="wanfangKeyInput"
                                    data-test="wanfang-key"
                                    type="password"
                                    placeholder="粘贴万方 App Key（如 38704_xxxx）"
                                    class="h-8 flex-1 text-xs"
                                />
                                <Button
                                    data-test="wanfang-save"
                                    type="button"
                                    size="sm"
                                    class="h-8 shrink-0 px-3 text-xs"
                                    :disabled="wanfangSaving"
                                    @click="saveWanfangKey"
                                >
                                    {{ wanfangSaving ? "保存中…" : "保存" }}
                                </Button>
                            </div>
                            <div class="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                                <a
                                    href="https://www.wfdata.com/skill-api?tab=mine"
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    data-test="wanfang-get-key-link"
                                    class="inline-flex items-center gap-1 text-primary underline-offset-2 hover:underline"
                                >
                                    <span>前往万方 AI HUB 获取 App Key</span>
                                    <ExternalLink :size="11" aria-hidden="true" />
                                </a>
                                <button
                                    type="button"
                                    data-test="wanfang-guide-toggle"
                                    class="inline-flex items-center gap-1 text-muted-foreground transition-colors hover:text-foreground"
                                    @click="wanfangGuideOpen = !wanfangGuideOpen"
                                >
                                    <HelpCircle :size="12" aria-hidden="true" />
                                    <span>指引与计费</span>
                                </button>
                            </div>
                        </div>

                        <!-- 按需展开的获取步骤与计费说明 -->
                        <AnimatedCollapse :open="wanfangGuideOpen">
                            <div class="mt-3 space-y-2 border-t border-border/70 pt-2.5 text-[11px] leading-relaxed text-muted-foreground">
                                <ol class="list-decimal space-y-0.5 pl-4">
                                    <li>打开万方 AI HUB「我的订阅」查看或创建 App Key（形如 <code>38704_xxxxxxxx</code>）。</li>
                                    <li>保存后系统加密存储，建任务时中文主题自动启用万方 + OpenAlex。</li>
                                </ol>
                                <p>
                                    计费：基础检索约 ¥0.01/次，单任务最多 5 次（封顶 ¥0.05）；全文向量检索不额外调用。
                                </p>
                                <a
                                    v-if="wanfangCredential?.configured"
                                    href="https://www.wfdata.com/skill-api?tab=mine"
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    data-test="wanfang-get-key-link"
                                    class="inline-flex items-center gap-1 text-primary underline-offset-2 hover:underline"
                                >
                                    <span>前往万方 AI HUB 获取 App Key</span>
                                    <ExternalLink :size="11" aria-hidden="true" />
                                </a>
                            </div>
                        </AnimatedCollapse>
                    </div>

                    <!-- 内置免费学术源 -->
                    <div class="mt-3.5 flex items-center justify-between gap-2 border-t border-border/70 pt-3.5 dark:border-white/[0.06]">
                        <div class="min-w-0">
                            <p class="text-xs font-medium text-foreground">免费学术检索源</p>
                            <p class="mt-0.5 truncate text-[11px] text-muted-foreground">
                                arXiv · OpenAlex · PubMed · Semantic Scholar
                            </p>
                        </div>
                        <span class="shrink-0 rounded-full border border-border/80 bg-muted/50 px-2 py-0.5 text-[11px] text-muted-foreground">
                            自动就绪
                        </span>
                    </div>
                </section>

                <!-- Bento 卡 4：安全与计费约定微卡 -->
                <section class="rounded-2xl border border-border/80 bg-card/70 p-4 dark:border-white/[0.07] dark:bg-[#11141B]/75">
                    <h2 class="text-xs font-semibold tracking-tight text-foreground">
                        安全与计费约定
                    </h2>
                    <ul class="mt-2.5 space-y-2 text-xs text-muted-foreground">
                        <li class="flex items-start gap-2">
                            <Lock :size="13" class="mt-0.5 shrink-0 text-primary/80" aria-hidden="true" />
                            <span>密钥加密存储、只进不出，保存后仅显示脱敏掩码。</span>
                        </li>
                        <li class="flex items-start gap-2">
                            <ShieldCheck :size="13" class="mt-0.5 shrink-0 text-success/80" aria-hidden="true" />
                            <span>默认不回退平台模型，Key 失效时直接提示原因而不误扣额度。</span>
                        </li>
                        <li class="flex items-start gap-2">
                            <History :size="13" class="mt-0.5 shrink-0 text-muted-foreground" aria-hidden="true" />
                            <span>删除凭据不影响历史任务：历史记录保留当时的模型快照。</span>
                        </li>
                    </ul>
                </section>
            </aside>
        </div>

        <!-- ===== 居中聚焦弹窗：添加 / 编辑模型凭据 ===== -->
        <MotionDialog
            v-model:open="showForm"
            :title="isEditing ? '编辑模型凭据' : '添加模型凭据'"
            initial-focus='[data-test="model-name"]'
            backdrop-class="bg-black/60 p-3 backdrop-blur-[2px] sm:p-6"
            class="max-w-[580px] overflow-hidden rounded-2xl border border-border-strong/90 bg-card p-0 shadow-raised dark:border-white/[0.11] dark:bg-[#12151C] dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.07),0_28px_70px_-14px_rgba(0,0,0,0.85)]"
            :panel-attrs="{ 'data-test': 'model-form-dialog' }"
            @close="closeForm"
        >
            <form
                class="flex max-h-[min(86vh,720px)] min-w-0 flex-col"
                data-test="model-form"
                @submit.prevent="submitForm"
            >
                <header class="flex shrink-0 items-center justify-between gap-3 border-b border-border/70 px-5 py-3.5 dark:border-white/[0.07]">
                    <div class="flex items-center gap-2">
                        <Cpu :size="15" class="text-primary" aria-hidden="true" />
                        <h2 class="text-[15px] font-semibold tracking-tight text-foreground">
                            {{ isEditing ? "编辑模型凭据" : "添加模型凭据" }}
                        </h2>
                    </div>
                    <button
                        type="button"
                        aria-label="关闭弹窗"
                        class="inline-flex size-7 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                        @click="closeForm"
                    >
                        <X :size="15" aria-hidden="true" />
                    </button>
                </header>

                <div class="min-h-0 flex-1 space-y-3.5 overflow-y-auto px-5 py-4">
                    <ErrorBanner
                        :message="error"
                        testid="models-error"
                        @dismiss="error = null"
                    />

                    <div class="grid gap-3 sm:grid-cols-2">
                        <div class="grid gap-1.5">
                            <Label for="model-name" class="text-xs">名称（用于辨认）</Label>
                            <Input
                                id="model-name"
                                v-model="formName"
                                data-test="model-name"
                                placeholder="例如：我的 DeepSeek"
                                maxlength="64"
                                class="h-9 rounded-lg text-sm"
                            />
                        </div>
                        <div class="grid gap-1.5">
                            <Label for="model-provider" class="text-xs">厂商</Label>
                            <ProviderSelect
                                id="model-provider"
                                v-model="formProvider"
                                :options="providers"
                                :disabled="isEditing"
                            />
                            <p v-if="isEditing" class="text-[11px] text-muted-foreground">
                                厂商不可修改；换厂商请新建一把。
                            </p>
                        </div>
                    </div>

                    <div class="grid gap-1.5">
                        <Label for="model-key" class="text-xs">
                            API Key
                            <span v-if="isEditing" class="font-normal text-muted-foreground">
                                （留空不更换）
                            </span>
                        </Label>
                        <div class="relative">
                            <Input
                                id="model-key"
                                v-model="formApiKey"
                                data-test="model-key"
                                :type="showApiKey ? 'text' : 'password'"
                                autocomplete="off"
                                class="h-9 rounded-lg pr-9 text-sm"
                                :placeholder="
                                    isEditing ? '留空则保持原 key' : '粘贴厂商控制台的 API Key'
                                "
                            />
                            <button
                                type="button"
                                data-test="model-key-toggle"
                                :aria-label="showApiKey ? '隐藏 API Key' : '显示 API Key'"
                                class="absolute top-1/2 right-2 inline-flex size-6 -translate-y-1/2 items-center justify-center rounded text-muted-foreground transition-colors hover:text-foreground"
                                @click="showApiKey = !showApiKey"
                            >
                                <EyeOff v-if="showApiKey" :size="14" aria-hidden="true" />
                                <Eye v-else :size="14" aria-hidden="true" />
                            </button>
                        </div>
                    </div>

                    <div v-if="requiresBaseUrl" class="grid gap-1.5">
                        <Label for="model-base-url" class="text-xs">Base URL（OpenAI 兼容）</Label>
                        <Input
                            id="model-base-url"
                            v-model="formBaseUrl"
                            data-test="model-base-url"
                            placeholder="https://your-relay.example.com/v1"
                            maxlength="512"
                            class="h-9 rounded-lg text-sm"
                        />
                        <p class="text-[11px] text-muted-foreground">
                            仅支持 https、443 端口；不能指向内网或本机地址。
                        </p>
                    </div>

                    <div class="grid content-start gap-1.5">
                        <Label for="model-id" class="text-xs">模型名</Label>
                        <Select
                            v-if="modelOptions.length > 0 && !customModel"
                            id="model-id"
                            :model-value="modelOptions.includes(formModel) ? formModel : ''"
                            :options="probeModelSelectOptions"
                            placeholder="请选择模型…"
                            test-id="model-select"
                            aria-label="选择模型名"
                            class="w-full"
                            menu-class="max-h-52"
                            @change="selectModel"
                        />
                        <div v-if="customModel || modelOptions.length === 0" class="grid gap-1.5">
                            <Input
                                v-if="customModel"
                                id="model-id"
                                v-model="formModel"
                                data-test="model-id"
                                placeholder="手动输入模型名，例如 glm-4.6"
                                maxlength="160"
                                class="h-9 rounded-lg text-sm"
                            />
                            <Input
                                v-else
                                id="model-id"
                                v-model="formModel"
                                data-test="model-id"
                                :placeholder="modelPlaceholder"
                                maxlength="160"
                                class="h-9 rounded-lg text-sm"
                            />
                            <Button
                                v-if="customModel"
                                type="button"
                                variant="link"
                                size="sm"
                                class="h-auto justify-self-start px-0 text-xs"
                                data-test="model-back-to-select"
                                @click="customModel = false"
                            >
                                返回下拉选择
                            </Button>
                        </div>
                        <p v-if="modelOptions.length > 0" class="text-[11px] text-muted-foreground">
                            已从厂商拉到 {{ modelOptions.length }} 个模型；先「测试连接」可刷新列表。
                        </p>
                    </div>

                    <!-- 渐进式披露：默认折叠低频高级能力声明与回退配置，保留 DOM 挂载 -->
                    <div class="rounded-xl border border-border/80 bg-muted/20">
                        <button
                            type="button"
                            data-test="model-advanced-toggle"
                            :aria-expanded="advancedModelOpen"
                            class="flex w-full flex-wrap items-center justify-between gap-2 px-3 py-2 text-left text-xs transition-colors hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                            @click="advancedModelOpen = !advancedModelOpen"
                        >
                            <span class="font-medium text-foreground">高级能力与容错配置（可选）</span>
                            <span class="ml-auto flex items-center gap-1.5 text-muted-foreground">
                                <span data-test="model-advanced-summary" class="tabular-nums">{{ advancedSummary }}</span>
                                <ChevronDown
                                    :size="14"
                                    aria-hidden="true"
                                    class="transition-transform duration-150 motion-reduce:transition-none"
                                    :class="advancedModelOpen ? 'rotate-180' : ''"
                                />
                            </span>
                        </button>
                        <AnimatedCollapse :open="advancedModelOpen" keep-mounted>
                            <div class="grid gap-3 border-t border-border/70 px-3 py-3 sm:grid-cols-2">
                                <div class="sm:col-span-2">
                                    <div class="flex flex-wrap items-center gap-1.5 text-xs">
                                        <span class="text-muted-foreground">上下文</span>
                                        <Input
                                            id="model-context"
                                            v-model="formContextWindow"
                                            data-test="model-context"
                                            inputmode="numeric"
                                            placeholder="留空 = 厂商默认"
                                            class="h-7 w-28 px-2 text-xs"
                                        />
                                        <span class="text-muted-foreground">最大输出</span>
                                        <Input
                                            id="model-output"
                                            v-model="formMaxOutput"
                                            data-test="model-output"
                                            inputmode="numeric"
                                            placeholder="留空 = 厂商默认"
                                            class="h-7 w-28 px-2 text-xs"
                                        />
                                        <span class="ml-1 text-muted-foreground">预设：</span>
                                        <Button
                                            v-for="(preset, index) in MODEL_PRESETS"
                                            :key="preset.label"
                                            type="button"
                                            variant="outline"
                                            size="sm"
                                            class="h-6 px-1.5 text-xs font-normal text-muted-foreground hover:border-primary hover:text-primary"
                                            :data-test="`model-preset-${index}`"
                                            :title="`上下文 ${preset.context} · 输出 ${preset.output}`"
                                            @click="applyPreset(preset)"
                                        >
                                            {{ preset.label }}
                                        </Button>
                                    </div>

                                    <div class="mt-3 grid gap-3 sm:grid-cols-2">
                                        <div>
                                            <span class="text-xs text-muted-foreground">输入类型</span>
                                            <div class="mt-1 flex items-center gap-3 text-xs">
                                                <label class="flex items-center gap-1.5">
                                                    <input
                                                        v-model="formSupportsText"
                                                        data-test="model-cap-text"
                                                        type="checkbox"
                                                        class="size-3.5 rounded border-input accent-primary"
                                                    />
                                                    <span>文本</span>
                                                </label>
                                                <label class="flex items-center gap-1.5">
                                                    <input
                                                        v-model="formSupportsImage"
                                                        data-test="model-cap-image"
                                                        type="checkbox"
                                                        class="size-3.5 rounded border-input accent-primary"
                                                    />
                                                    <span>图片</span>
                                                </label>
                                            </div>
                                            <p class="mt-1 text-[10px] leading-4 text-muted-foreground">
                                                勾了「图片」才允许在会话中传图（需视觉模型）
                                            </p>
                                        </div>
                                        <div>
                                            <div class="flex items-center justify-between">
                                                <span class="text-xs text-muted-foreground">结构化输出（生成探测）</span>
                                                <span
                                                    class="rounded-full border px-1.5 py-0.5 text-[10px]"
                                                    :class="
                                                        formJsonMode
                                                            ? 'border-success/40 bg-success/10 text-success'
                                                            : 'border-border bg-muted text-muted-foreground'
                                                    "
                                                    data-test="model-json-mode"
                                                >
                                                    {{ formJsonMode ? "已通过" : "未探测" }}
                                                </span>
                                            </div>
                                            <p class="mt-1 text-[10px] leading-4 text-muted-foreground">
                                                由「探测 JSON」写入，不能手填；不通过的凭据不能固定为规划（planner）
                                            </p>
                                        </div>
                                        <div class="sm:col-span-2">
                                            <div class="flex items-center justify-between">
                                                <span class="text-xs text-muted-foreground">推理等级档位</span>
                                                <Button
                                                    type="button"
                                                    variant="outline"
                                                    size="sm"
                                                    data-test="model-tier-add"
                                                    class="h-6 px-1.5 text-[10px] font-normal text-muted-foreground hover:border-primary hover:text-primary"
                                                    :disabled="formTiers.length >= 4"
                                                    @click="addTier"
                                                >
                                                    + 添加档位
                                                </Button>
                                            </div>
                                            <div
                                                v-for="(tier, index) in formTiers"
                                                :key="index"
                                                class="mt-1 flex items-center gap-1.5"
                                            >
                                                <Input
                                                    v-model="tier.label"
                                                    :data-test="`model-tier-label-${index}`"
                                                    placeholder="low"
                                                    class="h-7 w-20 px-2 text-xs"
                                                    maxlength="24"
                                                />
                                                <span class="text-xs text-muted-foreground">→</span>
                                                <Input
                                                    v-model="tier.value"
                                                    :data-test="`model-tier-value-${index}`"
                                                    placeholder="low"
                                                    class="h-7 flex-1 px-2 text-xs"
                                                    maxlength="64"
                                                />
                                                <Button
                                                    type="button"
                                                    variant="ghost"
                                                    size="icon-sm"
                                                    class="text-muted-foreground hover:text-destructive"
                                                    :aria-label="`删除档位 ${index + 1}`"
                                                    @click="formTiers.splice(index, 1)"
                                                >
                                                    <X class="size-3.5" aria-hidden="true" />
                                                </Button>
                                            </div>
                                            <p v-if="!formTiers.length" class="mt-1 text-[10px] leading-4 text-muted-foreground">
                                                留空 = 不支持推理参数（会话中不展示思考档位）
                                            </p>
                                        </div>
                                    </div>
                                </div>
                                <div class="sm:col-span-2">
                                    <label class="flex items-start gap-2 rounded-lg border border-border bg-muted/40 px-3 py-2.5">
                                        <input
                                            v-model="formAllowFallback"
                                            data-test="model-allow-fallback"
                                            type="checkbox"
                                            class="mt-0.5 size-3.5 rounded border-input accent-primary"
                                        />
                                        <span class="text-xs leading-5">
                                            <span class="font-medium">凭据不可用时回退平台模型</span>
                                            <span class="block text-[10px] leading-4 text-muted-foreground">
                                                仅在 key 被拒（401/402/403，欠费或失效）时改走平台模型并<strong>按平台计费</strong>；
                                                限流（429）与超时不会回退。默认关闭：任务失败并提示原因。
                                            </span>
                                        </span>
                                    </label>
                                </div>
                            </div>
                        </AnimatedCollapse>
                    </div>

                    <label v-if="!isEditing" class="flex items-center gap-2 text-xs text-foreground">
                        <input
                            v-model="formDefault"
                            data-test="model-default"
                            type="checkbox"
                            class="size-3.5 rounded border-input accent-primary"
                        />
                        <span>设为默认模型（首个凭据会自动成为默认）</span>
                    </label>

                    <div
                        v-if="probeError"
                        class="rounded-lg border border-destructive/40 bg-destructive/5 px-3 py-2 text-xs text-destructive"
                        data-test="model-probe-error"
                    >
                        {{ probeError }}
                    </div>
                    <div
                        v-else-if="probeResult"
                        class="rounded-lg border border-border bg-muted px-3 py-2 text-xs"
                        :class="probeResult.ok ? 'text-foreground' : 'text-destructive'"
                        data-test="model-probe-result"
                    >
                        <template v-if="probeResult.ok">
                            连接成功（{{ probeResult.latency_ms }}ms），拉到 {{ probeResult.models.length }} 个模型。
                        </template>
                        <template v-else>
                            连接失败：{{ probeResult.error ?? "未知错误" }}
                        </template>
                    </div>

                    <p
                        data-test="model-fallback-notice"
                        class="rounded-lg bg-muted/60 px-3 py-2 text-[11px] leading-relaxed text-muted-foreground"
                    >
                        「测试连接」会真实请求厂商的 <code>/models</code>；保存本身<strong>不做</strong>联网校验。
                        <template v-if="formAllowFallback">
                            已启用失败回退：仅当 key 鉴权被拒（401/402/403）时改走平台模型并按平台计费；限流（429）与超时仍直接报错。
                        </template>
                        <template v-else>
                            任务调用时若 key 无效，会直接失败并提示厂商错误，不会自动改用平台模型。
                        </template>
                    </p>
                </div>

                <footer class="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-border/70 bg-muted/15 px-5 py-3 dark:border-white/[0.07] dark:bg-[#0E1117]/80">
                    <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        class="h-8 gap-1.5 rounded-lg px-3 text-xs"
                        :disabled="probeBusy"
                        data-test="model-probe"
                        @click="probeForm"
                    >
                        <Loader2
                            v-if="probeBusy"
                            :size="13"
                            class="animate-spin motion-reduce:animate-none"
                            aria-hidden="true"
                        />
                        <Zap v-else :size="13" :stroke-width="1.75" aria-hidden="true" />
                        <span>{{ probeBusy ? "测试中…" : "测试连接" }}</span>
                    </Button>
                    <div class="flex items-center gap-2">
                        <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            class="h-8 px-3 text-xs"
                            data-test="model-cancel"
                            @click="closeForm"
                        >
                            取消
                        </Button>
                        <Button
                            type="submit"
                            size="sm"
                            class="h-8 rounded-lg px-3.5 text-xs"
                            :disabled="submitting"
                            data-test="model-submit"
                        >
                            {{ submitting ? "保存中…" : isEditing ? "保存修改" : "保存" }}
                        </Button>
                    </div>
                </footer>
            </form>
        </MotionDialog>
    </section>
</template>
