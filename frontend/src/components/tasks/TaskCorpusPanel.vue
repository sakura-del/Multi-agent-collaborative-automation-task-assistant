<script setup lang="ts">
import { computed, onMounted, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import {
  ChevronDown,
  ClipboardCopy,
  ExternalLink,
  FileUp,
  FolderUp,
  Loader2,
  PackageCheck,
  RefreshCw,
  Search,
  Trash2,
  Undo2,
  Upload,
} from "lucide-vue-next";

import { knowledgeApi } from "@/api/knowledge";
import { importReferences } from "@/api/references";
import { taskApi } from "@/api/tasks";
import type {
  CorpusItem,
  CorpusItemInput,
  CorpusListOut,
  ImportedReferenceItem,
  ReferenceImportFormat,
} from "@/api/types";
import AnimatedCollapse from "@/components/common/AnimatedCollapse.vue";
import ErrorBanner from "@/components/common/ErrorBanner.vue";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Select, type SelectOption } from "@/components/ui/select";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { toastInfo, toastSuccess } from "@/lib/toast";
import {
  buildCnkiQueries,
  cnkiUrl,
  type CnkiQueryOption,
} from "@/utils/cnki-query";
import { useKnowledgeStore } from "@/stores/knowledge";
import {
  collectFilesFromDataTransfer,
  defaultTitleFromFile,
  filterSupportedFiles,
  MAX_BATCH_FILES,
  type SkippedFile,
} from "@/utils/file-drop";
import { decodeReferenceFile, MAX_IMPORT_FILE_BYTES } from "@/utils/reference-file";

/**
 * 语料锁定面板（自主收集文献模式，2026-11-30 语料锁定计划 §5）。
 *
 * 任务以 `corpus_mode: "manual_collect"` 创建后会直接进入
 * `waiting_human`（`waiting_reason === "corpus_upload"`），**不启动规划**；
 * 用户在这里完成三步：
 *
 * 1. 导入题录（知网/维普导出的 `.ris` / `.net`）生成待上传清单；
 * 2. 上传全文 PDF，上传完成后自动调用 `match-docs` 与题录配对；
 * 3. 逐条处理剩余项（手动关联 / 仅用摘要 / 移除），确认锁定后开始撰写。
 *
 * ## 两个实现取舍
 *
 * - **上传用 `knowledgeApi.upload` 顺序循环，而不是 `useKnowledgeStore().uploadBatch()`**：
 *   `uploadBatch` 只返回成功/失败计数，拿不到新建文档 ID，而 `match-docs`
 *   必须传文档 ID。循环能收集 ID，且仍复用知识库既有上传管线（分块 + 嵌入）。
 * - **「移除 / 改仅用摘要」是本地暂存**：后端只提供一次性 `confirm`
 *   （`remove_item_ids` / `allow_abstract_only_ids`），没有单条 PATCH 端点。
 *   刷新页面后暂存操作丢弃，清单重新以服务端状态为准——这是刻意的，
 *   避免「看起来删掉了其实没提交」的假成功。
 *
 * 「复制知网检索词」/「在知网检索」使用的是**任务创建时的关键词**（后端
 * `CorpusListOut.search_terms` 下发），而不是任务标题：标题是完整研究主题，
 * 直接粘到知网检索框会得到完全不相关的结果；manual_collect 任务虽然不启动规划，
 * 但创建任务时的关键词在写入 config 时就已经确定，不编造检索式。
 */
const props = defineProps<{
  /** 任务 ID（语料接口按它定位） */
  taskId: string;
  /** 任务主题：后端没有关键词时不再冒充检索词，仅保留给父组件展示用 */
  topic?: string;
}>();

const emit = defineEmits<{
  /** 语料已锁定、任务回到规划阶段（父组件据此重拉快照） */
  (event: "confirmed"): void;
}>();

const { t, locale } = useI18n();
const isEn = computed(() => locale.value === "en");
const knowledge = useKnowledgeStore();

/** 全文上传接受的格式（与知识库上传页保持一致；中文模式提示知网 CAJ 需先转 PDF） */
const ACCEPTED = [".pdf", ".docx", ".md", ".markdown", ".txt"] as const;
const MAX_BYTES = 30 * 1024 * 1024;
/** 题录导入接受的扩展名（按扩展名决定解析格式，其余交给后端 auto 探测） */
const IMPORT_ACCEPT = ".ris,.net,.bib,.txt";
/** 后端 `CorpusAddRequest.items` 上限 100：超过时分批提交，避免 422 */
const MAX_ITEMS_PER_REQUEST = 100;

// ===== 服务端状态 =====

const loading = ref(true);
const loadError = ref<string | null>(null);
const corpus = ref<CorpusListOut | null>(null);

// ===== 本地暂存（确认时才提交）=====

/** 暂存「改仅用摘要」的条目 ID */
const abstractIds = ref<Set<string>>(new Set());
/** 暂存「移除」的条目 ID */
const removedIds = ref<Set<string>>(new Set());

// ===== 题录导入 =====

const importInput = ref<HTMLInputElement | null>(null);
const importing = ref(false);
const importError = ref<string | null>(null);
const importNotice = ref<string | null>(null);

// ===== 全文上传 =====

const fileInput = ref<HTMLInputElement | null>(null);
const folderInput = ref<HTMLInputElement | null>(null);
const uploading = ref(false);
const uploadPhase = ref<"uploading" | "indexing">("uploading");
const uploadProgress = ref(0);
const indexingDone = ref(0);
const indexingTotal = ref(0);
const uploadError = ref<string | null>(null);
const uploadNotice = ref<string | null>(null);
const skippedFiles = ref<SkippedFile[]>([]);
const dragActive = ref(false);
let dragDepth = 0;
const listFilter = ref<"all" | "pending_pdf">("all");
/** 本会话刚上传的文档（供「手动关联 PDF」下拉即时可选） */
const uploadedDocs = ref<Array<{ id: string; title: string }>>([]);
const bindingItemId = ref<string | null>(null);
const bindingDocTitle = ref<string>("");
const bindingError = ref<string | null>(null);

// ===== 确认锁定 =====

const confirming = ref(false);
const confirmError = ref<string | null>(null);

const items = computed<CorpusItem[]>(() => corpus.value?.items ?? []);

/** 知网/维普检索词：任务创建时的关键词（后端下发），不是标题 */
const searchTerms = computed(() =>
  (corpus.value?.search_terms ?? []).map((term) => term.trim()).filter(Boolean),
);

/**
 * 三档知网检索式（2026-11-30 在真实知网逐条实测后确定，构造逻辑见
 * `@/utils/cnki-query`）：
 * - 精确：关键词带技术锚点（STM32/BERT 等）→ 篇关摘 `锚点 * (概念1 + 概念2)`；
 * - 宽泛：主题字段全关键词或运算（无锚点时默认）；
 * - 子维度：后端下发的分面检索式（AI 拆解的垂直子方向），每条单独检索。
 */
const cnkiOptions = computed<CnkiQueryOption[]>(() =>
  buildCnkiQueries(searchTerms.value, corpus.value?.search_queries ?? []),
);

/** 默认展示/打开第一档（有锚点时是精确检索，否则是宽泛检索） */
const primaryCnkiQuery = computed<CnkiQueryOption | null>(() => cnkiOptions.value[0] ?? null);

function cnkiFieldLabel(field: CnkiQueryOption["field"]): string {
  return field === "TKA" ? t("tasks.corpus.cnkiFieldTka") : t("tasks.corpus.cnkiFieldSu");
}

/** 未被暂存移除的条目 */
const keptItems = computed(() => items.value.filter((item) => !removedIds.value.has(item.item_id)));

/** 待传 PDF 数（排除已暂存「仅用摘要」的条目） */
const pendingCount = computed(
  () =>
    keptItems.value.filter(
      (item) => item.status === "pending_pdf" && !abstractIds.value.has(item.item_id),
    ).length,
);

const fulltextCount = computed(
  () => keptItems.value.filter((item) => item.status === "fulltext_ready").length,
);

/** 仅用摘要数：服务端已是 abstract_only，或本次暂存标记（且带摘要） */
const abstractCount = computed(
  () =>
    keptItems.value.filter(
      (item) =>
        item.status === "abstract_only" ||
        (abstractIds.value.has(item.item_id) && Boolean(item.abstract?.trim())),
    ).length,
);

const removedCount = computed(() => items.value.length - keptItems.value.length);

const filteredListItems = computed(() =>
  listFilter.value === "pending_pdf"
    ? items.value.filter(
        (item) =>
          !removedIds.value.has(item.item_id) &&
          item.status === "pending_pdf" &&
          !abstractIds.value.has(item.item_id),
      )
    : items.value,
);

const step1Collapsed = ref(false);
const step1AutoCollapsedOnce = ref(false);

watch(
  () => items.value.length,
  (len) => {
    if (len > 0 && !step1AutoCollapsedOnce.value) {
      step1Collapsed.value = true;
      step1AutoCollapsedOnce.value = true;
    }
  },
);

/** 「手动关联 PDF」下拉候选：本次上传优先，其次知识库已有文档（排除已被别的条目占用） */
const docOptions = computed(() => {
  const usedByOthers = new Set(
    items.value
      .filter((item) => item.item_id !== bindingItemId.value && item.doc_id)
      .map((item) => item.doc_id as string),
  );
  const map = new Map<string, string>();
  for (const doc of uploadedDocs.value) {
    if (!usedByOthers.has(doc.id)) map.set(doc.id, doc.title);
  }
  for (const doc of knowledge.documents) {
    if (!usedByOthers.has(doc.id)) map.set(doc.id, doc.title);
  }
  return [...map.entries()].map(([id, title]) => ({ id, title }));
});
const corpusBindOptions = computed<SelectOption[]>(() =>
  docOptions.value.map((doc) => ({ value: doc.id, label: doc.title })),
);

const confirmAbstractIds = computed(() =>
  keptItems.value
    .filter(
      (item) =>
        (item.status === "abstract_only" || abstractIds.value.has(item.item_id)) &&
        (item.status === "abstract_only" || Boolean(item.abstract?.trim())),
    )
    .map((item) => item.item_id),
);

/** 确认按钮禁用原因（空字符串 = 可确认） */
const confirmDisabledReason = computed(() => {
  if (!corpus.value) return t("tasks.corpus.disabledReasons.loading");
  if (items.value.length === 0) {
    return isEn.value
      ? t("tasks.corpus.disabledReasons.emptyGeneric")
      : t("tasks.corpus.disabledReasons.emptyCn");
  }
  if (uploading.value) return t("tasks.corpus.disabledReasons.uploading");
  if (confirming.value) return t("tasks.corpus.disabledReasons.confirming");
  if (pendingCount.value > 0) {
    return t("tasks.corpus.disabledReasons.pending", { count: pendingCount.value });
  }
  if (fulltextCount.value + abstractCount.value === 0) {
    return t("tasks.corpus.disabledReasons.needOne");
  }
  return "";
});

const confirmEnabled = computed(() => confirmDisabledReason.value === "");

const confirmLabel = computed(() =>
  t("tasks.corpus.confirmLabel", {
    fulltext: fulltextCount.value,
    abstract: abstractCount.value,
  }),
);

const summaryLabel = computed(() =>
  t("tasks.corpus.summaryLabel", {
    total: corpus.value?.total ?? 0,
    pending: pendingCount.value,
    fulltext: fulltextCount.value,
    abstract: abstractCount.value,
  }),
);

// ===== 数据加载 =====

function pruneStaged(list: CorpusListOut) {
  const alive = new Set(list.items.map((item) => item.item_id));
  abstractIds.value = new Set([...abstractIds.value].filter((id) => alive.has(id)));
  removedIds.value = new Set([...removedIds.value].filter((id) => alive.has(id)));
}

/** 拉取语料清单（也用于配对后刷新状态计数） */
async function loadCorpus() {
  loadError.value = null;
  try {
    const data = await taskApi.getTaskCorpus(props.taskId);
    corpus.value = data;
    pruneStaged(data);
  } catch (error) {
    loadError.value = (error as Error).message || t("tasks.corpus.loadFailed");
  } finally {
    loading.value = false;
  }
}

/** 尽力拉一次知识库文档，让「手动关联」下拉能选到历史文档（失败不阻塞主流程） */
async function ensureKnowledgeDocuments() {
  try {
    await knowledge.loadAll();
  } catch {
    // 下拉候选缺省只影响便利性，不影响语料锁定
  }
}

onMounted(() => {
  void loadCorpus();
  void ensureKnowledgeDocuments();
});

// ===== 复制能力 =====

async function copyText(text: string, successMessage: string) {
  const value = text.trim();
  if (!value) {
    toastInfo(t("tasks.corpus.noCopyContent"));
    return;
  }
  try {
    if (!navigator.clipboard?.writeText) {
      throw new Error("clipboard unavailable");
    }
    await navigator.clipboard.writeText(value);
    toastSuccess(successMessage);
  } catch {
    toastInfo(t("tasks.corpus.clipboardFallback", { value }));
  }
}

function copyTaskId() {
  void copyText(props.taskId, t("tasks.corpus.taskIdCopied"));
}

function copyCnkiTerm(term: string) {
  void copyText(term, t("tasks.corpus.cnkiTermCopied", { term }));
}

function copySearchTerms(option?: CnkiQueryOption) {
  if (!searchTerms.value.length) {
    toastInfo(t("tasks.corpus.noKeywordsToast"));
    return;
  }
  const query = option ?? primaryCnkiQuery.value;
  if (!query) {
    toastInfo(t("tasks.corpus.noCnkiQueryToast"));
    return;
  }
  void copyText(
    query.expression,
    t("tasks.corpus.cnkiExprCopied", { expr: query.expression, label: query.label }),
  );
}

/**
 * 待下载清单题名（排除暂存移除项、去空、去重保序）。
 * 用户常需要把题名逐条/整批粘贴到文献检索站点下载 PDF，
 * 比在页面里逐条手抄省事。
 */
function downloadableTitles(): string[] {
  const seen = new Set<string>();
  const titles: string[] = [];
  for (const item of keptItems.value) {
    const title = (item.title ?? "").trim();
    if (!title || seen.has(title.toLowerCase())) continue;
    seen.add(title.toLowerCase());
    titles.push(title);
  }
  return titles;
}

function copyAllTitles() {
  const titles = downloadableTitles();
  if (!titles.length) {
    toastInfo(t("tasks.corpus.noTitlesToCopy"));
    return;
  }
  void copyText(
    titles.join("\n"),
    isEn.value
      ? t("tasks.corpus.allTitlesCopiedGeneric", { count: titles.length })
      : t("tasks.corpus.allTitlesCopiedCn", { count: titles.length }),
  );
}

function copyItemTitle(item: CorpusItem) {
  void copyText(
    item.title,
    isEn.value ? t("tasks.corpus.itemTitleCopiedGeneric") : t("tasks.corpus.itemTitleCopiedCn"),
  );
}

/**
 * 用任务关键词直接打开知网检索（按知网规则构造检索式，已在真实知网验证命中）。
 * 有关键词含技术锚点（STM32/BERT 等）时用篇关摘字段做「锚点 * 概念组合」，
 * 否则用主题字段或运算；传入 option 可打开其余档位（宽泛/子维度）。
 * 校园网代理用户请在代理站粘贴同一检索式。
 */
function openCnkiSearch(option?: CnkiQueryOption) {
  if (!searchTerms.value.length) {
    toastInfo(t("tasks.corpus.noKeywordsToast"));
    return;
  }
  const query = option ?? primaryCnkiQuery.value;
  if (!query) {
    toastInfo(t("tasks.corpus.noCnkiQueryToast"));
    return;
  }
  window.open(cnkiUrl(query), "_blank", "noopener,noreferrer");
  toastInfo(
    t("tasks.corpus.cnkiOpenedToast", {
      field: cnkiFieldLabel(query.field),
      expr: query.expression,
    }),
  );
}

// ===== 题录导入 =====

function openImportPicker() {
  importInput.value?.click();
}

/** 按扩展名决定解析格式：`.ris` → ris，`.net` → noteexpress，其余交给后端 auto 探测 */
function importFormatFor(fileName: string): ReferenceImportFormat {
  const lower = fileName.toLowerCase();
  if (lower.endsWith(".ris")) return "ris";
  if (lower.endsWith(".net")) return "noteexpress";
  return "auto";
}

/** 把后端解析出的题录映射成语料条目（只保留契约内字段，长度按后端约束截断） */
function toCorpusItemInput(record: ImportedReferenceItem): CorpusItemInput | null {
  const title = (record.title ?? "").trim();
  if (!title) return null;
  const authors = (record.authors ?? [])
    .map((author) => author.trim())
    .filter(Boolean)
    .slice(0, 20);
  return {
    title: title.slice(0, 500),
    authors,
    year: record.year ?? null,
    journal: record.container_title?.trim().slice(0, 200) || null,
    doi: record.doi?.trim().slice(0, 200) || null,
    url: record.url?.trim().slice(0, 1024) || null,
    abstract: record.abstract?.trim().slice(0, 4000) || null,
  };
}

async function importFiles(files: File[]) {
  if (!files.length) return;
  importing.value = true;
  importError.value = null;
  importNotice.value = null;

  const collected: CorpusItemInput[] = [];
  const failures: string[] = [];
  const seen = new Set<string>();

  for (const file of files) {
    if (file.size > MAX_IMPORT_FILE_BYTES) {
      failures.push(t("tasks.corpus.fileTooLargeError", { name: file.name }));
      continue;
    }
    try {
      // .net/.ris 在 Windows 上常为 GBK：复用既有解码工具（UTF-8 严格优先 → GB18030）
      const content = decodeReferenceFile(await file.arrayBuffer());
      const parsed = await importReferences({
        content,
        format: importFormatFor(file.name),
      });
      for (const record of parsed.items) {
        const mapped = toCorpusItemInput(record);
        if (!mapped) continue;
        // 同一次导入里同题名只提交一条（后端也会按题名/DOI 幂等去重，这里减少无效请求）
        const key = mapped.title.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        collected.push(mapped);
      }
    } catch (error) {
      failures.push(
        t("tasks.corpus.fileFailedItem", {
          name: file.name,
          reason: (error as Error).message || t("tasks.corpus.parseFailedFallback"),
        }),
      );
    }
  }

  const sep = isEn.value ? "; " : "；";
  if (collected.length === 0) {
    importError.value = failures.length
      ? failures.join(sep)
      : t("tasks.corpus.noParsedItems");
    importing.value = false;
    return;
  }

  try {
    let data: CorpusListOut | null = null;
    for (let start = 0; start < collected.length; start += MAX_ITEMS_PER_REQUEST) {
      data = await taskApi.addTaskCorpusItems(
        props.taskId,
        collected.slice(start, start + MAX_ITEMS_PER_REQUEST),
      );
    }
    if (data) {
      corpus.value = data;
      pruneStaged(data);
    }
    const parts = [t("tasks.corpus.importedCount", { count: collected.length })];
    if (failures.length) parts.push(t("tasks.corpus.importFailedFiles", { count: failures.length }));
    if ((data?.total ?? 0) < collected.length) parts.push(t("tasks.corpus.importDeduped"));
    importNotice.value = parts.join(sep);
  } catch (error) {
    importError.value = (error as Error).message || t("tasks.corpus.importFailed");
  } finally {
    importing.value = false;
  }
}

function onImportChange(event: Event) {
  const input = event.target as HTMLInputElement;
  const files = Array.from(input.files ?? []);
  input.value = "";
  void importFiles(files);
}

// ===== 全文上传 =====

function openFilePicker() {
  fileInput.value?.click();
}

function openFolderPicker() {
  folderInput.value?.click();
}

function onDragEnter() {
  dragDepth += 1;
  dragActive.value = true;
}

function onDragLeave() {
  dragDepth = Math.max(0, dragDepth - 1);
  if (dragDepth === 0) dragActive.value = false;
}

async function onDrop(event: DragEvent) {
  dragDepth = 0;
  dragActive.value = false;
  const files = await collectFilesFromDataTransfer(event.dataTransfer);
  await uploadFiles(files);
}

function onFilesPicked(event: Event) {
  const input = event.target as HTMLInputElement;
  const files = Array.from(input.files ?? []);
  input.value = "";
  void uploadFiles(files);
}

function extensionOf(fileName: string): string {
  const index = fileName.lastIndexOf(".");
  return index >= 0 ? fileName.slice(index).toLowerCase() : "";
}

/** 上传完成后自动配对（配对失败只提示，不回滚已上传文档） */
async function matchUploadedDocuments(documentIds: string[]) {
  if (!documentIds.length) return;
  const sep = isEn.value ? "; " : "；";
  try {
    const result = await taskApi.matchTaskCorpusDocs(props.taskId, documentIds, {});
    await loadCorpus();
    const parts = [t("tasks.corpus.matchedUploadedCount", { count: documentIds.length })];
    const fulltext = corpus.value?.fulltext_ready ?? 0;
    parts.push(t("tasks.corpus.matchedFulltextCount", { count: fulltext }));
    if (result.unmatched_document_ids.length > 0) {
      parts.push(
        t("tasks.corpus.matchedUnmatchedCount", { count: result.unmatched_document_ids.length }),
      );
    }
    uploadNotice.value = parts.join(sep);
  } catch (error) {
    uploadError.value = t("tasks.corpus.matchFailed", {
      reason: (error as Error).message || t("tasks.corpus.unknownError"),
    });
  }
}

async function uploadFiles(rawFiles: File[]) {
  if (!rawFiles.length || uploading.value) return;
  uploadError.value = null;
  uploadNotice.value = null;

  const remainingSlots = Math.max(1, MAX_BATCH_FILES - uploadedDocs.value.length);
  const { valid, skipped } = filterSupportedFiles(rawFiles, ACCEPTED, MAX_BYTES, remainingSlots);
  // 中文模式下知网 CAJ 替换为明确指引；英文模式不展示 CAJ 专属说明
  skippedFiles.value = skipped.map((item) =>
    !isEn.value && extensionOf(item.name) === ".caj"
      ? { ...item, reason: t("tasks.corpus.cajHint") }
      : item,
  );

  if (valid.length === 0) {
    uploadError.value = skippedFiles.value.length
      ? t("tasks.corpus.skippedCountError", { count: skippedFiles.value.length })
      : t("tasks.corpus.noUploadableFiles");
    return;
  }

  uploading.value = true;
  uploadPhase.value = "uploading";
  uploadProgress.value = 0;
  indexingDone.value = 0;
  indexingTotal.value = 0;
  uploadError.value = null;
  const accepted: Array<{ id: string; title: string; indexStatus: string }> = [];
  const failures: string[] = [];

  // 阶段 1：只负责把文件传上去（后端立即 201，解析/建索引在后台跑）
  for (let index = 0; index < valid.length; index += 1) {
    const file = valid[index];
    const title = defaultTitleFromFile(file);
    try {
      const doc = await knowledgeApi.upload(file, title, "recursive", (percent) => {
        uploadProgress.value = Math.round(((index + percent / 100) / valid.length) * 100);
      });
      accepted.push({ id: doc.id, title: doc.title || title, indexStatus: doc.index_status });
    } catch (error) {
      failures.push(
        t("tasks.corpus.fileFailedItem", {
          name: file.name,
          reason: (error as Error).message || t("tasks.corpus.uploadFailedFallback"),
        }),
      );
    }
    uploadProgress.value = Math.round(((index + 1) / valid.length) * 100);
  }

  // 阶段 2：等后台解析/建索引完成（并发等待，不然 50 个文件会串行数十分钟）
  const uploaded: Array<{ id: string; title: string }> = [];
  if (accepted.length > 0) {
    uploadPhase.value = "indexing";
    indexingDone.value = 0;
    indexingTotal.value = accepted.length;
    uploadProgress.value = 0;
    uploadNotice.value = t("tasks.corpus.indexingBackgroundNotice", { count: accepted.length });
    const settled = await Promise.allSettled(
      accepted.map(async (doc) => {
        try {
          if (doc.indexStatus === "ready") {
            return { id: doc.id, title: doc.title };
          }
          try {
            const ready = await knowledgeApi.waitForReady(doc.id);
            return { id: ready.id, title: ready.title || doc.title };
          } catch (error) {
            // 轮询断网/超时后先核对：后台可能已成功入库，不能把已成功的文档报成失败
            const recovered = await knowledgeApi.findRecentUpload(doc.title);
            if (recovered && recovered.index_status === "ready") {
              return { id: recovered.id, title: recovered.title || doc.title };
            }
            throw error;
          }
        } finally {
          indexingDone.value += 1;
          uploadProgress.value = Math.round((indexingDone.value / Math.max(1, indexingTotal.value)) * 100);
        }
      }),
    );
    settled.forEach((outcome, index) => {
      if (outcome.status === "fulfilled") {
        uploaded.push(outcome.value);
      } else {
        failures.push(
          t("tasks.corpus.fileFailedItem", {
            name: accepted[index].title,
            reason: outcome.reason?.message || t("tasks.corpus.parseFailedFallback"),
          }),
        );
      }
    });
  }

  if (uploaded.length > 0) {
    const known = new Set(uploaded.map((doc) => doc.id));
    uploadedDocs.value = [...uploaded, ...uploadedDocs.value.filter((doc) => !known.has(doc.id))];
    await ensureKnowledgeDocuments();
    uploadNotice.value =
      t("tasks.corpus.uploadedDoneNotice", { count: uploaded.length }) +
      (failures.length ? t("tasks.corpus.uploadedFailedSuffix", { count: failures.length }) : "");
  }

  uploading.value = false;

  if (failures.length > 0) {
    uploadError.value = failures.join(isEn.value ? "; " : "；");
  }
  if (uploaded.length > 0) {
    await matchUploadedDocuments(uploaded.map((doc) => doc.id));
  }
}

// ===== 逐条操作 =====

/** 状态徽标：绑定中 / 本地暂存优先于服务端状态 */
function statusMeta(item: CorpusItem): {
  label: string;
  variant: "success" | "warning" | "secondary" | "muted";
} {
  if (bindingItemId.value === item.item_id) {
    return {
      label: bindingDocTitle.value
        ? t("tasks.corpus.status.bindingWithTitle", { title: bindingDocTitle.value })
        : t("tasks.corpus.status.binding"),
      variant: "secondary",
    };
  }
  if (removedIds.value.has(item.item_id)) {
    return { label: t("tasks.corpus.status.removed"), variant: "muted" };
  }
  if (item.status === "fulltext_ready") {
    return { label: t("tasks.corpus.status.fulltextReady"), variant: "success" };
  }
  if (item.status === "abstract_only" || abstractIds.value.has(item.item_id)) {
    return { label: t("tasks.corpus.status.abstractOnly"), variant: "secondary" };
  }
  return { label: t("tasks.corpus.status.pendingPdf"), variant: "warning" };
}

function authorsLabel(item: CorpusItem): string {
  const authors = item.authors?.filter((author) => author.trim()) ?? [];
  return authors.length ? authors.join(", ") : t("tasks.corpus.authorsEmpty");
}

function canMarkAbstract(item: CorpusItem): boolean {
  return item.status !== "abstract_only" && Boolean(item.abstract?.trim());
}

function markAbstract(item: CorpusItem) {
  if (!canMarkAbstract(item)) return;
  abstractIds.value = new Set([...abstractIds.value, item.item_id]);
  toastInfo(t("tasks.corpus.markedAbstractToast", { title: item.title }));
}

function undoAbstract(item: CorpusItem) {
  const next = new Set(abstractIds.value);
  next.delete(item.item_id);
  abstractIds.value = next;
}

function removeItem(item: CorpusItem) {
  removedIds.value = new Set([...removedIds.value, item.item_id]);
}

function undoRemove(item: CorpusItem) {
  const next = new Set(removedIds.value);
  next.delete(item.item_id);
  removedIds.value = next;
}

/** 手动关联 PDF：把选中文档与该条目绑定（后端手动绑定优先于自动匹配） */
async function onBindDocument(item: CorpusItem, documentId: string) {
  if (!documentId) return;
  const matchedDoc = docOptions.value.find((doc) => doc.id === documentId);
  bindingItemId.value = item.item_id;
  bindingDocTitle.value = matchedDoc?.title ?? "";
  bindingError.value = null;
  try {
    await taskApi.matchTaskCorpusDocs(props.taskId, [documentId], {
      [item.item_id]: documentId,
    });
    await loadCorpus();
    toastSuccess(t("tasks.corpus.boundSuccessToast", { title: item.title }));
  } catch (error) {
    bindingError.value = (error as Error).message || t("tasks.corpus.boundFailed");
  } finally {
    bindingItemId.value = null;
    bindingDocTitle.value = "";
  }
}

// ===== 确认锁定 =====

async function confirmCorpus() {
  if (!confirmEnabled.value || confirming.value) return;
  confirming.value = true;
  confirmError.value = null;
  try {
    await taskApi.confirmTaskCorpus(props.taskId, confirmAbstractIds.value, [
      ...removedIds.value,
    ]);
    toastSuccess(t("tasks.corpus.confirmedToast"));
    emit("confirmed");
  } catch (error) {
    confirmError.value = (error as Error).message || t("tasks.corpus.confirmFailed");
  } finally {
    confirming.value = false;
  }
}
</script>

<template>
  <Card data-test="task-corpus-panel" :aria-busy="loading" class="min-w-0">
    <CardHeader>
      <div class="flex flex-wrap items-start justify-between gap-2">
        <div class="min-w-0">
          <CardTitle>{{ t("tasks.corpus.title") }}</CardTitle>
          <CardDescription class="mt-0.5">
            {{ isEn ? t("tasks.corpus.descGeneric") : t("tasks.corpus.descCn") }}
          </CardDescription>
        </div>
        <Badge variant="warning" data-test="corpus-summary">{{ summaryLabel }}</Badge>
      </div>
    </CardHeader>

    <CardContent class="grid gap-4">
      <!-- 步骤 1：导入题录（导入完成后默认收敛为单行摘要，保留常驻 DOM 可一键展开） -->
      <section
        class="grid gap-2 rounded-md border border-border bg-muted/20 px-3 py-3"
        data-test="corpus-step-import"
      >
        <div class="flex flex-wrap items-center justify-between gap-2 text-sm font-medium text-foreground">
          <div class="flex items-center gap-2">
            <span
              class="inline-flex size-5 items-center justify-center rounded-full bg-primary/10 text-[11px] text-primary"
              aria-hidden="true"
              >1</span
            >
            <span>{{ t("tasks.corpus.step1Title") }}</span>
            <span
              v-if="step1Collapsed && items.length > 0"
              data-test="corpus-step1-summary"
              class="rounded-full bg-success/10 px-2 py-0.5 text-[11px] font-normal text-success tabular-nums"
            >
              {{ t("tasks.corpus.step1Done", { count: items.length }) }}
            </span>
          </div>
          <Button
            v-if="items.length > 0"
            type="button"
            variant="ghost"
            size="sm"
            class="h-7 px-2 text-xs text-muted-foreground"
            data-test="corpus-step1-toggle"
            :aria-expanded="!step1Collapsed"
            @click="step1Collapsed = !step1Collapsed"
          >
            <span>{{ step1Collapsed ? t("tasks.corpus.step1Expand") : t("tasks.corpus.step1Collapse") }}</span>
            <ChevronDown
              :size="13"
              aria-hidden="true"
              class="ml-1 transition-transform duration-150 motion-reduce:transition-none"
              :class="step1Collapsed ? '' : 'rotate-180'"
            />
          </Button>
        </div>
        <AnimatedCollapse :open="!step1Collapsed" keep-mounted>
          <div class="grid gap-2 pt-1">
            <div class="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            data-test="corpus-copy-task-id"
            @click="copyTaskId"
          >
            <ClipboardCopy :size="14" aria-hidden="true" />
            <span>{{ t("tasks.corpus.copyTaskId") }}</span>
          </Button>
          <Button
            v-if="!isEn"
            type="button"
            variant="outline"
            size="sm"
            data-test="corpus-copy-search-terms"
            :disabled="!primaryCnkiQuery"
            @click="copySearchTerms()"
          >
            <Search :size="14" aria-hidden="true" />
            <span>{{ t("tasks.corpus.copySearchTerms") }}</span>
          </Button>
          <Button
            v-if="!isEn"
            type="button"
            variant="outline"
            size="sm"
            data-test="corpus-open-search"
            :disabled="!primaryCnkiQuery"
            @click="openCnkiSearch()"
          >
            <ExternalLink :size="14" aria-hidden="true" />
            <span>{{ t("tasks.corpus.openSearch") }}</span>
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            data-test="corpus-import-pick"
            :disabled="importing || loading"
            @click="openImportPicker"
          >
            <Loader2 v-if="importing" class="animate-spin motion-reduce:animate-none" :size="14" aria-hidden="true" />
            <FileUp v-else :size="14" aria-hidden="true" />
            <span>{{ importing ? t("tasks.corpus.importing") : t("tasks.corpus.importPick") }}</span>
          </Button>
          <input
            ref="importInput"
            type="file"
            class="hidden"
            multiple
            :accept="IMPORT_ACCEPT"
            data-test="corpus-import-input"
            @change="onImportChange"
          />
        </div>
        <div
          v-if="!isEn && searchTerms.length"
          class="flex flex-wrap items-center gap-1.5 text-xs leading-5 text-muted-foreground"
          data-test="corpus-search-terms"
        >
          <span>{{ t("tasks.corpus.searchTermsLabel") }}</span>
          <button
            v-for="term in searchTerms"
            :key="term"
            type="button"
            class="rounded-full border border-border bg-background px-2 py-0.5 text-foreground transition-colors hover:bg-muted"
            :data-test="`corpus-search-term-${term}`"
            :title="t('tasks.corpus.clickCopyTitle', { term })"
            @click="void copyText(term, t('tasks.corpus.termCopiedSimple', { term }))"
          >
            {{ term }}
          </button>
        </div>
        <div
          v-if="!isEn && cnkiOptions.length"
          class="grid gap-1.5 text-xs leading-5 text-muted-foreground"
          data-test="corpus-cnki-expression"
        >
          <p>{{ t("tasks.corpus.cnkiExprHeading") }}</p>
          <div
            v-for="option in cnkiOptions"
            :key="option.id"
            class="grid gap-1"
            :data-test="`corpus-cnki-option-${option.id}`"
          >
            <div class="flex flex-wrap items-center gap-2">
              <Badge variant="secondary" class="shrink-0">{{ option.label }}</Badge>
              <code class="break-all text-foreground">{{ option.expression }}</code>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                class="h-6 px-2"
                :data-test="`corpus-cnki-open-${option.id}`"
                @click="openCnkiSearch(option)"
              >
                <ExternalLink :size="12" aria-hidden="true" />
                <span>{{ t("tasks.corpus.openSearch") }}</span>
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                class="h-6 px-2"
                :data-test="`corpus-cnki-copy-${option.id}`"
                @click="copySearchTerms(option)"
              >
                <ClipboardCopy :size="12" aria-hidden="true" />
                <span>{{ t("tasks.corpus.cnkiCopyExpr") }}</span>
              </Button>
            </div>
            <div
              v-if="option.terms.length"
              class="flex flex-wrap items-center gap-1"
              :data-test="`corpus-cnki-terms-${option.id}`"
            >
              <span class="text-[11px] text-muted-foreground">{{ t("tasks.corpus.cnkiTermsLabel") }}</span>
              <button
                v-for="(word, index) in option.terms"
                :key="`${option.id}-${word}`"
                type="button"
                class="rounded border border-border bg-muted/40 px-1.5 py-0.5 text-[11px] text-foreground transition-colors hover:bg-muted"
                :data-test="`corpus-cnki-term-${option.id}-${index}`"
                :title="t('tasks.corpus.cnkiCopyWordTitle', { word })"
                @click="copyCnkiTerm(word)"
              >
                {{ word }}
              </button>
            </div>
          </div>
        </div>
        <p class="text-xs leading-5 text-muted-foreground">
          {{ isEn ? t("tasks.corpus.step1GuideGeneric") : t("tasks.corpus.step1GuideCn") }}
        </p>
        <p
          v-if="importNotice"
          data-test="corpus-import-notice"
          class="text-xs leading-5 text-success"
        >
          {{ importNotice }}
        </p>
        <ErrorBanner
          v-if="importError"
          testid="corpus-import-error"
          :message="importError"
        />
          </div>
        </AnimatedCollapse>
      </section>

      <!-- 步骤 2：上传全文 PDF -->
      <section class="grid gap-2" data-test="corpus-step-upload">
        <div class="flex items-center gap-2 text-sm font-medium text-foreground">
          <span
            class="inline-flex size-5 items-center justify-center rounded-full bg-primary/10 text-[11px] text-primary"
            aria-hidden="true"
            >2</span
          >
          <span>{{ t("tasks.corpus.step2Title") }}</span>
        </div>
        <div
          data-test="corpus-dropzone"
          class="grid justify-items-center gap-2 rounded-md border border-dashed px-4 py-6 text-center transition-colors"
          :class="dragActive ? 'border-primary bg-primary/5' : 'border-border bg-muted/20'"
          @dragenter.prevent="onDragEnter"
          @dragover.prevent
          @dragleave="onDragLeave"
          @drop.stop.prevent="onDrop"
        >
          <template v-if="uploading">
            <Loader2 class="animate-spin text-primary motion-reduce:animate-none" :size="20" aria-hidden="true" />
            <p data-test="corpus-upload-phase" class="text-xs text-muted-foreground tabular-nums">
              {{
                uploadPhase === "indexing"
                  ? t("tasks.corpus.indexingProgress", { done: indexingDone, total: indexingTotal })
                  : t("tasks.corpus.uploadProgress", { percent: uploadProgress })
              }}
            </p>
            <div
              class="h-1.5 w-full max-w-sm overflow-hidden rounded-full bg-muted"
              role="progressbar"
              :aria-valuenow="uploadProgress"
              aria-valuemin="0"
              aria-valuemax="100"
              data-test="corpus-upload-progress"
            >
              <div class="h-full bg-primary transition-[width] duration-200 ease-out motion-reduce:transition-none" :style="{ width: `${uploadProgress}%` }" />
            </div>
          </template>
          <template v-else>
            <p class="text-xs text-muted-foreground">
              {{ t("tasks.corpus.dropzoneHint") }}
            </p>
            <div class="flex flex-wrap items-center justify-center gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                data-test="corpus-upload-pick"
                @click="openFilePicker"
              >
                <Upload :size="14" aria-hidden="true" />
                <span>{{ t("tasks.corpus.pickPdf") }}</span>
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                data-test="corpus-upload-folder"
                @click="openFolderPicker"
              >
                <FolderUp :size="14" aria-hidden="true" />
                <span>{{ t("tasks.corpus.pickFolder") }}</span>
              </Button>
            </div>
            <p class="text-[11px] text-muted-foreground">
              {{ t("tasks.corpus.uploadLimitHint", { max: MAX_BATCH_FILES }) }}
            </p>
          </template>
          <input
            ref="fileInput"
            type="file"
            class="hidden"
            multiple
            :accept="ACCEPTED.join(',')"
            data-test="corpus-file-input"
            @change="onFilesPicked"
          />
          <input
            ref="folderInput"
            type="file"
            class="hidden"
            webkitdirectory
            directory
            multiple
            data-test="corpus-folder-input"
            @change="onFilesPicked"
          />
        </div>
        <p
          v-if="uploadNotice"
          data-test="corpus-upload-notice"
          class="text-xs leading-5 text-success"
        >
          {{ uploadNotice }}
        </p>
        <ul v-if="skippedFiles.length" class="space-y-1" data-test="corpus-skipped">
          <li
            v-for="file in skippedFiles"
            :key="file.name"
            class="text-xs leading-5 text-muted-foreground"
          >
            {{ t("tasks.corpus.skippedLine", { name: file.name, reason: file.reason }) }}
          </li>
        </ul>
        <ErrorBanner v-if="uploadError" testid="corpus-upload-error" :message="uploadError" />
        <ErrorBanner v-if="bindingError" testid="corpus-binding-error" :message="bindingError" />
      </section>

      <!-- 清单 -->
      <section class="grid gap-2" data-test="corpus-step-list">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div class="flex flex-wrap items-center gap-2">
            <h4 class="text-sm font-medium text-foreground">{{ t("tasks.corpus.listTitle") }}</h4>
            <div
              v-if="pendingCount > 0 || listFilter === 'pending_pdf'"
              class="inline-flex rounded-md border border-border bg-muted/40 p-0.5 text-xs"
              role="group"
              :aria-label="t('tasks.corpus.filterAria')"
            >
              <button
                type="button"
                data-test="corpus-filter-all"
                :aria-pressed="listFilter === 'all'"
                class="rounded px-2 py-0.5 transition-colors tabular-nums"
                :class="listFilter === 'all' ? 'bg-background font-medium text-foreground' : 'text-muted-foreground hover:text-foreground'"
                @click="listFilter = 'all'"
              >
                {{ t("tasks.corpus.filterAll", { count: items.length }) }}
              </button>
              <button
                type="button"
                data-test="corpus-filter-pending"
                :aria-pressed="listFilter === 'pending_pdf'"
                class="rounded px-2 py-0.5 transition-colors tabular-nums"
                :class="listFilter === 'pending_pdf' ? 'bg-background font-medium text-warning' : 'text-muted-foreground hover:text-foreground'"
                @click="listFilter = 'pending_pdf'"
              >
                {{ t("tasks.corpus.filterPending", { count: pendingCount }) }}
              </button>
            </div>
          </div>
          <div class="flex flex-wrap items-center gap-2">
            <span v-if="removedCount > 0" class="text-xs text-muted-foreground">
              {{ t("tasks.corpus.removedStagedHint", { count: removedCount }) }}
            </span>
            <Button
              v-if="keptItems.length"
              type="button"
              variant="outline"
              size="sm"
              data-test="corpus-copy-all-titles"
              :title="isEn ? t('tasks.corpus.copyAllTitlesTitleGeneric') : t('tasks.corpus.copyAllTitlesTitleCn')"
              @click="copyAllTitles"
            >
              <ClipboardCopy :size="14" aria-hidden="true" />
              <span>{{ t("tasks.corpus.copyAllTitles") }}</span>
            </Button>
          </div>
        </div>

        <p v-if="loading" data-test="corpus-loading" class="text-xs text-muted-foreground">
          {{ t("tasks.corpus.loadingList") }}
        </p>
        <div v-else-if="loadError" class="grid justify-items-start gap-2">
          <ErrorBanner testid="corpus-load-error" :message="loadError" />
          <Button type="button" variant="outline" size="sm" data-test="corpus-retry" @click="loadCorpus">
            <RefreshCw :size="14" aria-hidden="true" />
            <span>{{ t("tasks.corpus.reload") }}</span>
          </Button>
        </div>
        <p
          v-else-if="items.length === 0"
          data-test="corpus-empty"
          class="rounded-md border border-dashed border-border px-3 py-6 text-center text-xs text-muted-foreground"
        >
          {{ isEn ? t("tasks.corpus.emptyGeneric") : t("tasks.corpus.emptyCn") }}
        </p>
        <div
          v-else-if="filteredListItems.length === 0"
          data-test="corpus-filter-empty"
          class="rounded-md border border-dashed border-border px-3 py-6 text-center text-xs text-muted-foreground"
        >
          <span>{{ t("tasks.corpus.filterEmptyText") }}</span>
          <button
            type="button"
            class="ml-1 text-primary underline underline-offset-2"
            @click="listFilter = 'all'"
          >
            {{ t("tasks.corpus.viewAll", { count: items.length }) }}
          </button>
        </div>
        <div v-else class="overflow-x-auto">
          <table class="w-full min-w-[42rem] border-collapse text-left text-sm">
            <thead>
              <tr class="border-b border-border text-xs text-muted-foreground">
                <th class="py-2 pr-3 font-medium">{{ t("tasks.corpus.columns.title") }}</th>
                <th class="w-32 py-2 pr-3 font-medium">{{ t("tasks.corpus.columns.authorsYear") }}</th>
                <th class="w-24 py-2 pr-3 font-medium">{{ t("tasks.corpus.columns.status") }}</th>
                <th class="py-2 font-medium">{{ t("tasks.corpus.columns.actions") }}</th>
              </tr>
            </thead>
            <tbody>
              <tr
                v-for="(item, index) in filteredListItems"
                :key="item.item_id"
                class="border-b border-border/60 align-top"
                :class="removedIds.has(item.item_id) ? 'opacity-50' : ''"
                :data-test="`corpus-row-${item.item_id}`"
              >
                <td class="py-2 pr-3">
                  <div class="flex items-start gap-1">
                    <div class="min-w-0 flex-1">
                      <a
                        v-if="item.url"
                        :href="item.url"
                        target="_blank"
                        rel="noopener noreferrer"
                        class="break-words font-medium text-foreground underline decoration-border underline-offset-2 hover:text-primary"
                        data-test="corpus-title-link"
                      >{{ item.title }}</a>
                      <span v-else class="break-words font-medium text-foreground">{{ item.title }}</span>
                    </div>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      class="h-6 shrink-0 px-1"
                      :data-test="`corpus-copy-title-${item.item_id}`"
                      :title="isEn ? t('tasks.corpus.copyItemTitleGeneric') : t('tasks.corpus.copyItemTitleCn')"
                      @click="copyItemTitle(item)"
                    >
                      <ClipboardCopy :size="12" aria-hidden="true" />
                    </Button>
                  </div>
                  <p v-if="item.journal" class="mt-0.5 text-xs text-muted-foreground">
                    {{ item.journal }}
                  </p>
                  <p
                    v-if="item.doc_title"
                    class="mt-0.5 text-xs text-muted-foreground"
                    data-test="corpus-bound-doc"
                  >
                    {{ t("tasks.corpus.boundDoc", { title: item.doc_title }) }}
                  </p>
                </td>
                <td class="py-2 pr-3 text-xs text-muted-foreground">
                  <span :title="authorsLabel(item)">{{ authorsLabel(item) }}</span>
                  <span class="ml-1">/ {{ item.year ?? "—" }}</span>
                </td>
                <td class="py-2 pr-3">
                  <Badge :variant="statusMeta(item).variant" data-test="corpus-status">
                    <Loader2
                      v-if="bindingItemId === item.item_id"
                      :size="11"
                      class="mr-1 animate-spin motion-reduce:animate-none"
                      aria-hidden="true"
                    />
                    {{ statusMeta(item).label }}
                  </Badge>
                </td>
                <td class="py-2">
                  <div class="flex flex-wrap items-center gap-1">
                    <Button
                      v-if="removedIds.has(item.item_id)"
                      type="button"
                      variant="ghost"
                      size="sm"
                      data-test="corpus-undo-remove"
                      @click="undoRemove(item)"
                    >
                      <Undo2 :size="14" aria-hidden="true" />
                      <span>{{ t("tasks.corpus.undoRemove") }}</span>
                    </Button>
                    <div v-else class="flex flex-wrap items-center gap-1">
                      <Select
                        v-if="item.status === 'pending_pdf' && !abstractIds.has(item.item_id)"
                        model-value=""
                        :options="corpusBindOptions"
                        :placeholder="
                          bindingItemId === item.item_id
                            ? t('tasks.corpus.status.binding')
                            : t('tasks.corpus.bindPlaceholder')
                        "
                        :test-id="`corpus-bind-${item.item_id}`"
                        :disabled="bindingItemId === item.item_id || docOptions.length === 0"
                        :title="
                          docOptions.length === 0
                            ? t('tasks.corpus.bindDisabledTitle')
                            : t('tasks.corpus.bindTitle')
                        "
                        :aria-label="t('tasks.corpus.bindAria')"
                        size="sm"
                        align="right"
                        :placement="index >= filteredListItems.length - 2 && filteredListItems.length > 2 ? 'top' : 'bottom'"
                        class="w-44 max-w-44"
                        menu-class="min-w-[220px]"
                        @change="onBindDocument(item, $event)"
                      />
                      <Button
                        v-if="abstractIds.has(item.item_id)"
                        type="button"
                        variant="ghost"
                        size="sm"
                        data-test="corpus-undo-abstract"
                        @click="undoAbstract(item)"
                      >
                        <Undo2 :size="14" aria-hidden="true" />
                        <span>{{ t("tasks.corpus.undoAbstract") }}</span>
                      </Button>
                      <Button
                        v-else-if="item.status !== 'abstract_only'"
                        type="button"
                        variant="ghost"
                        size="sm"
                        data-test="corpus-mark-abstract"
                        :disabled="!canMarkAbstract(item)"
                        :title="
                          canMarkAbstract(item)
                            ? t('tasks.corpus.markAbstractTitle')
                            : t('tasks.corpus.markAbstractDisabledTitle')
                        "
                        @click="markAbstract(item)"
                      >
                        <span>{{ t("tasks.corpus.markAbstract") }}</span>
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        data-test="corpus-remove"
                        @click="removeItem(item)"
                      >
                        <Trash2 :size="14" aria-hidden="true" />
                        <span>{{ t("tasks.corpus.remove") }}</span>
                      </Button>
                    </div>
                  </div>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>
    </CardContent>

    <CardFooter class="flex-col items-stretch gap-2 border-t border-border">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <p class="text-xs text-muted-foreground">
          {{
            t("tasks.corpus.footerStats", {
              fulltext: fulltextCount,
              abstract: abstractCount,
              pending: pendingCount,
            })
          }}
        </p>
        <Button
          type="button"
          data-test="corpus-confirm"
          class="h-auto py-2 whitespace-normal text-left"
          :disabled="!confirmEnabled"
          @click="confirmCorpus"
        >
          <Loader2
            v-if="confirming"
            class="animate-spin motion-reduce:animate-none"
            :size="14"
            aria-hidden="true"
          />
          <PackageCheck v-else :size="14" aria-hidden="true" />
          <span>{{ confirming ? t("tasks.corpus.confirming") : confirmLabel }}</span>
        </Button>
      </div>
      <p
        v-if="!confirmEnabled && confirmDisabledReason"
        data-test="corpus-confirm-hint"
        class="text-xs leading-5 text-muted-foreground"
      >
        {{ confirmDisabledReason }}
      </p>
      <ErrorBanner v-if="confirmError" testid="corpus-confirm-error" :message="confirmError" />
    </CardFooter>
  </Card>
</template>
