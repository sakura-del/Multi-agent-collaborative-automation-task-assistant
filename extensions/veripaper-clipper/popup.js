/**
 * VeriPaper Clipper —— 弹窗逻辑。
 *
 * 流程：读取设置与「发送到」选择 → 向内容脚本要当前页题录（详情页单篇 /
 * 知网检索结果页批量）→ 预览 → 按目标执行动作：
 *
 *   - 个人引用库（v1.2.3，两个独立动作）：
 *       「保存到引用库」：只发题录 `POST /api/v1/reference-library`（JSON），不带文件；
 *       「上传 PDF 到知识库」：只发选中的 PDF `POST /api/v1/knowledge/documents`
 *       （multipart，有题录时带 `ref_id` 自动关联），**不会**顺便保存题录。
 *   - 指定任务清单（v1.3.0）：
 *       「一键加入任务待下载清单」：把当前提取到的题录
 *       `POST /api/v1/tasks/{task_id}/corpus/items`，只收集元数据，不上传 PDF；
 *       知网检索结果页勾选多行时按批量发送。
 *
 * 所有网络请求都在 background.js 里；弹窗只负责 UI、chrome.storage 与读取本地 PDF
 * （pdf 读成 data URL 后才能放进扩展消息，Service Worker 再还原成 Blob 上传）。
 */

const DEFAULT_API_BASE = "https://veripaper.me";
const SETTINGS_KEY = "veripaper_clipper_settings";
/** 「发送到」目标与任务 ID 的记忆键（v1.3.0）。 */
const TARGET_KEY = "veripaper_clipper_target";
const TASK_ID_KEY = "veripaper_clipper_task_id";
/** 与后端 `/knowledge/documents` 的上传上限保持一致（默认 30 MB）。 */
const MAX_PDF_BYTES = 30 * 1024 * 1024;
/** 任务 ID 白名单：避免把整段 URL / 带斜杠的字符串直接拼进接口路径。 */
const TASK_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

const els = {
  settings: document.getElementById("settings"),
  siteInfo: document.getElementById("site-info"),
  targetLibrary: document.getElementById("target-library"),
  targetTask: document.getElementById("target-task"),
  taskRow: document.getElementById("task-row"),
  taskId: document.getElementById("task-id"),
  apiBase: document.getElementById("api-base"),
  apiKey: document.getElementById("api-key"),
  saveSettings: document.getElementById("save-settings"),
  extract: document.getElementById("extract"),
  save: document.getElementById("save"),
  attach: document.getElementById("attach"),
  attachPdf: document.getElementById("attach-pdf"),
  attachInfo: document.getElementById("attach-info"),
  uploadPdf: document.getElementById("upload-pdf"),
  status: document.getElementById("status"),
  preview: document.getElementById("preview"),
  previewTitle: document.getElementById("preview-title"),
  previewMeta: document.getElementById("preview-meta"),
  badgeDoi: document.getElementById("badge-doi"),
  badgeAbstract: document.getElementById("badge-abstract"),
  badgeFulltext: document.getElementById("badge-fulltext"),
};

// `var`：题录状态挂到 window，便于自动化冒烟在「提取已单独覆盖」的前提下
// 直接注入等价状态、专测「附带 PDF 保存」链路（见 test/verify-extension.mjs）。
var current = null;
let currentSource = null;
/** 最近一次页面提取结果：`{ mode: "single" | "batch", items: [...] }`（v1.3.0）。 */
let currentPage = { mode: "single", items: [] };
/** 当前是否为知网检索结果页批量模式（批量题录只能进任务清单）。 */
let batchMode = false;
let selectedFile = null;
// 质量护栏命中后禁止保存；setBusy(false) 不能把这个禁用状态覆盖掉。
let qualityBlocked = false;
let busy = false;
let settings = { apiBase: DEFAULT_API_BASE, apiKey: "" };
/** 发送目标："library"（个人引用库）或 "task"（指定任务清单）。 */
let target = "library";

function setStatus(message, kind) {
  els.status.textContent = message || "";
  els.status.className = `status${kind ? ` ${kind}` : ""}`;
}

/** 当前要发送的题录列表：批量模式是勾选的多条，单篇模式是当前一条。 */
function currentTargetItems() {
  if (batchMode) {
    return Array.isArray(currentPage.items) ? currentPage.items : [];
  }
  return current ? [current] : [];
}

/** 任务 ID 白名单校验：空串 / 非法格式都视为未填。 */
function normalizeTaskId(raw) {
  const value = String(raw || "").trim().replace(/\/+$/, "");
  return TASK_ID_PATTERN.test(value) ? value : "";
}

/** 状态文案里的任务标识：没填时明确提示，不显示空。 */
function taskLabel() {
  return normalizeTaskId(els.taskId.value) || "（请先填任务 ID）";
}

/**
 * 按「发送目标 / 提取结果 / 忙碌状态」统一刷新按钮与附件区（v1.3.0）。
 *
 * - 任务清单模式：主按钮文案改为「一键加入任务待下载清单」，隐藏 PDF 附件区；
 * - 批量题录只能进任务清单，个人引用库模式下主按钮保持禁用；
 * - 单篇 + 个人引用库模式与 v1.2.3 行为一致（提取到可用题录后主按钮才可点）。
 */
function refreshActionButtons() {
  const taskMode = target === "task";
  const items = currentTargetItems();
  const canPrimary = !busy && !qualityBlocked && items.length > 0 && (taskMode || !batchMode);
  els.extract.disabled = busy;
  els.saveSettings.disabled = busy;
  els.save.disabled = !canPrimary;
  els.save.textContent = taskMode ? "一键加入任务待下载清单" : "保存到引用库（仅题录）";
  els.taskRow.hidden = !taskMode;
  els.attach.hidden = taskMode || batchMode;
  els.attachPdf.disabled = busy || taskMode || batchMode;
  els.uploadPdf.disabled = busy || taskMode || batchMode || !selectedFile;
}

/** 统一的忙碌态：所有动作按钮与附件选择一起禁用/恢复。 */
function setBusy(value) {
  busy = value;
  refreshActionButtons();
}

function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) {
    return "0 B";
  }
  if (bytes < 1024 * 1024) {
    return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  }
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

/** 后端 4xx/5xx 的 detail 可能是字符串，也可能是 FastAPI 校验错误数组。 */
function describeDetail(payload, fallback) {
  const detail = payload?.detail ?? payload?.message;
  if (typeof detail === "string" && detail.trim()) {
    return detail.trim();
  }
  if (Array.isArray(detail)) {
    const parts = detail
      .map((entry) => entry?.msg || (typeof entry === "string" ? entry : JSON.stringify(entry)))
      .filter(Boolean);
    if (parts.length > 0) {
      return parts.join("；");
    }
  }
  return fallback;
}

async function loadSettings() {
  const stored = await chrome.storage.local.get(SETTINGS_KEY);
  const value = stored[SETTINGS_KEY] || {};
  settings = {
    apiBase: (value.apiBase || DEFAULT_API_BASE).replace(/\/+$/, ""),
    apiKey: value.apiKey || "",
  };
  els.apiBase.value = settings.apiBase;
  els.apiKey.value = settings.apiKey;
  if (!settings.apiKey) {
    els.settings.open = true;
    setStatus("请先填写 API Key（在 VeriPaper 设置 · 开放 API 生成）", "error");
  }
}

/** 读取「发送到」目标与上次填过的任务 ID（v1.3.0，仅存本机）。 */
async function loadTargetSettings() {
  try {
    const stored = await chrome.storage.local.get([TARGET_KEY, TASK_ID_KEY]);
    target = stored[TARGET_KEY] === "task" ? "task" : "library";
    els.taskId.value = typeof stored[TASK_ID_KEY] === "string" ? stored[TASK_ID_KEY] : "";
  } catch {
    target = "library";
  }
  els.targetLibrary.checked = target === "library";
  els.targetTask.checked = target === "task";
  refreshActionButtons();
}

/** 记住当前目标与任务 ID，下次打开弹窗不用重填。 */
async function persistTargetSettings() {
  try {
    await chrome.storage.local.set({
      [TARGET_KEY]: target,
      [TASK_ID_KEY]: els.taskId.value.trim(),
    });
  } catch {
    // 记忆失败不影响主流程
  }
}

async function saveSettings() {
  const apiBase = (els.apiBase.value || DEFAULT_API_BASE).trim().replace(/\/+$/, "");
  const apiKey = els.apiKey.value.trim();
  if (!apiBase || !apiKey) {
    setStatus("请同时填写 VeriPaper 地址与 API Key", "error");
    return;
  }
  if (!/^maa_[A-Za-z0-9_-]+$/.test(apiKey)) {
    setStatus("API Key 格式看起来不对（应以 maa_ 开头），请重新复制", "error");
    return;
  }
  settings = { apiBase, apiKey };
  await chrome.storage.local.set({ [SETTINGS_KEY]: settings });
  els.settings.open = false;
  setStatus("设置已保存（仅存于本机浏览器）", "ok");
}

async function activeTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id) {
    throw new Error("拿不到当前标签页");
  }
  return tab;
}

/**
 * 非内置站点（校园网代理 / 第三方数据库 / 自定义文献页）兜底：
 * 打开弹窗即获得 activeTab 临时权限，可按需把 content.js 注入当前标签页
 * （脚本自带重复注入守卫）；不申请「所有网站」常驻权限。
 */
async function injectContentScript(tabId) {
  await chrome.scripting.executeScript({ target: { tabId }, files: ["content.js"] });
}

/** 当前页面来源提示（让用户知道是内置站点还是按需注入的自定义网页）。 */
async function renderSiteInfo(tab) {
  if (!els.siteInfo) {
    return;
  }
  try {
    const url = new URL(tab?.url || "");
    const host = url.hostname;
    const cnkiLike = /(^|[.-])cnki([.-]|$)/i.test(host);
    const builtin = cnkiLike || /(^|\.)(wanfangdata\.com\.cn|cqvip\.com)$/i.test(host);
    if (!builtin) {
      els.siteInfo.textContent = `自定义网页：${host}（点「提取题录」时会临时注入读取，仅当前标签页）`;
    } else if (cnkiLike && !/(^|\.)cnki\.net$/i.test(host)) {
      // kns-cnki-net-443.wvpn.sjlib.cn 这类 WebVPN 代理域名，host 里没有 cnki.net 后缀
      els.siteInfo.textContent = `已识别知网代理/镜像站点：${host}`;
    } else {
      els.siteInfo.textContent = `已识别内置站点：${host}`;
    }
  } catch {
    els.siteInfo.textContent = "";
  }
}

/** 切换发送目标：刷新按钮/附件区，已有的提取结果保留但提示随目标变化。 */
async function handleTargetChange() {
  target = els.targetTask.checked ? "task" : "library";
  refreshActionButtons();
  if (!qualityBlocked && currentTargetItems().length > 0) {
    renderExtractStatus();
  }
  await persistTargetSettings();
}

/** 单篇提取的状态文案（个人引用库 / 任务清单两种目标）。 */
function renderExtractStatus() {
  const items = currentTargetItems();
  if (items.length === 0 || qualityBlocked) {
    return;
  }
  if (batchMode) {
    if (target === "task") {
      setStatus(
        `已提取 ${items.length} 篇，点「一键加入任务待下载清单」发送到任务 ${taskLabel()}`,
        "ok",
      );
    } else {
      setStatus(
        `已提取 ${items.length} 篇批量题录；批量题录只能发送到「指定任务清单」，请切换「发送到」后再确认`,
        "error",
      );
    }
    return;
  }

  const extractedText =
    typeof currentSource?.extracted_text === "string" ? currentSource.extracted_text : "";
  if (target === "task") {
    setStatus(
      `已提取 1 篇${
        extractedText ? `（含正文 ${extractedText.length} 字）` : ""
      }，点「一键加入任务待下载清单」发送到任务 ${taskLabel()}`,
      "ok",
    );
    return;
  }
  const uploadHint = selectedFile ? "；已选 PDF，可再点「上传 PDF 到知识库」" : "";
  setStatus(
    `已提取题录${
      extractedText ? `（含正文 ${extractedText.length} 字）` : ""
    }，点「保存到引用库」只保存题录${uploadHint}`,
    "ok",
  );
}

/** 批量提取结果渲染（v1.3.0：知网检索结果页勾选行）。 */
function renderBatchExtract(response) {
  const items = (Array.isArray(response.items) ? response.items : []).filter(
    (entry) => entry && typeof entry.title === "string" && entry.title.trim(),
  );
  currentPage = { mode: "batch", items };
  batchMode = true;
  qualityBlocked = items.length === 0;

  els.previewTitle.textContent =
    items.length === 1 ? items[0].title : `已勾选 ${items.length} 篇文献`;
  const firstMeta = items
    .slice(0, 2)
    .map((entry) =>
      [
        entry.journal || entry.container_title,
        entry.year || entry.issued_year,
        Array.isArray(entry.authors) ? entry.authors[0] : "",
      ]
        .filter(Boolean)
        .join(" · "),
    )
    .filter(Boolean);
  els.previewMeta.textContent = firstMeta.join(" ｜ ") || "批量题录只收集元数据（不上传 PDF）";
  els.badgeDoi.style.display = "none";
  els.badgeAbstract.style.display = "none";
  els.badgeFulltext.style.display = "none";
  els.preview.classList.add("visible");
  refreshActionButtons();

  if (items.length === 0) {
    setStatus(
      "检测到勾选结果，但没读到可用题名：请确认当前页是知网检索结果页，且勾选了文献行",
      "error",
    );
    return;
  }
  renderExtractStatus();
}

async function extract() {
  setBusy(true);
  setStatus("正在读取当前页题录…");
  current = null;
  currentSource = null;
  currentPage = { mode: "single", items: [] };
  batchMode = false;
  qualityBlocked = false;
  els.preview.classList.remove("visible");

  try {
    const tab = await activeTab();
    let response;
    try {
      response = await chrome.tabs.sendMessage(tab.id, { type: "VERIPAPER_EXTRACT" });
    } catch {
      // 自定义/代理站点没有常驻内容脚本：用 activeTab 权限注入后重试一次。
      try {
        await injectContentScript(tab.id);
        response = await chrome.tabs.sendMessage(tab.id, { type: "VERIPAPER_EXTRACT" });
      } catch {
        throw new Error(
          "当前页面无法读取题录：请打开文献详情页后重试（列表/首页没有题录结构）",
        );
      }
    }
    if (!response?.ok) {
      throw new Error(response?.error || "提取失败");
    }

    if (response.mode === "batch") {
      renderBatchExtract(response);
      return;
    }

    // 单篇：兼容 v1.2.x（直接给 item/source）与 v1.3.0（items[0] = { item, source }）
    const singleEntry = response.item ? response : response.items?.[0] || {};
    const singleItem = singleEntry.item || null;
    if (!singleItem) {
      throw new Error("提取失败：页面没有返回题录");
    }
    current = singleItem;
    currentSource = singleEntry.source || {};
    currentPage = { mode: "single", items: [current] };
    const extractedText =
      typeof currentSource.extracted_text === "string" ? currentSource.extracted_text : "";

    els.previewTitle.textContent = current.title || "（无题名）";
    const metaParts = [current.container_title, current.issued_year].filter(Boolean);
    if (extractedText) {
      metaParts.push(`正文 ${extractedText.length} 字`);
    }
    els.previewMeta.textContent = metaParts.join(" · ") || current.url || "";
    els.badgeDoi.style.display = currentSource.has_doi ? "inline-block" : "none";
    els.badgeAbstract.style.display = currentSource.has_abstract ? "inline-block" : "none";
    els.badgeFulltext.style.display = extractedText ? "inline-block" : "none";
    els.preview.classList.add("visible");

    // 质量护栏：列表页 / 首页 / 帮助页没有作者、DOI、期刊，不能当文献保存。
    if (currentSource.likely_detail === false) {
      qualityBlocked = true;
      setStatus(
        "这看起来不是文献详情页（未识别到作者 / DOI / 期刊）：请在检索结果里点开某篇文献的详情页，再点提取。",
        "error",
      );
      return;
    }
    if (currentSource.title_ok === false) {
      qualityBlocked = true;
      setStatus(
        "没读到可用题名（可能是检索列表 / 导出页）：请在检索结果里点开某篇文献的详情页后再提取。",
        "error",
      );
      return;
    }
    renderExtractStatus();
  } catch (error) {
    setStatus(String(error?.message || error), "error");
  } finally {
    setBusy(false);
  }
}

/** 清空已选 PDF 与提示（文件不合法 / 上传成功后用）。 */
function clearAttachment() {
  selectedFile = null;
  els.attachPdf.value = "";
  els.attachInfo.textContent = "";
  els.attachInfo.className = "attach-info";
  refreshActionButtons();
}

function handleFileChange() {
  const file = els.attachPdf.files?.[0] || null;
  selectedFile = null;
  els.attachInfo.textContent = "";
  els.attachInfo.className = "attach-info";
  if (!file) {
    refreshActionButtons();
    return;
  }

  const name = file.name || "未命名文件";
  const lower = name.toLowerCase();
  if (lower.endsWith(".caj")) {
    clearAttachment();
    els.attachInfo.textContent = "检测到 .caj 文件：请先在官网转成 PDF 再选择";
    els.attachInfo.className = "attach-info error";
    setStatus("检测到 .caj 文件：请先在官网转成 PDF 再上传（扩展只接收 PDF）", "error");
    return;
  }
  if (!lower.endsWith(".pdf")) {
    clearAttachment();
    els.attachInfo.textContent = "仅支持 PDF 文件（.caj 请先在官网转成 PDF）";
    els.attachInfo.className = "attach-info error";
    setStatus("仅支持 PDF 文件；.caj 请先在官网转成 PDF", "error");
    return;
  }
  if (file.size > MAX_PDF_BYTES) {
    clearAttachment();
    els.attachInfo.textContent = `PDF 超过 ${MAX_PDF_BYTES / 1024 / 1024} MB 上限`;
    els.attachInfo.className = "attach-info error";
    setStatus(`PDF 超过 ${MAX_PDF_BYTES / 1024 / 1024} MB（后端上限），请压缩后再上传`, "error");
    return;
  }

  selectedFile = file;
  els.attachInfo.textContent = `已选择：${name}（${formatBytes(
    file.size,
  )}），点「上传 PDF 到知识库」才会上传；保存题录不会带上该文件`;
  refreshActionButtons();
}

/** File → data URL（扩展消息只能传 JSON，PDF 二进制走 base64）。 */
async function fileToAttachment(file) {
  const dataUrl = await new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ""));
    reader.onerror = () => reject(reader.error || new Error("读取文件失败"));
    reader.readAsDataURL(file);
  });
  if (!dataUrl.startsWith("data:")) {
    throw new Error("读取文件失败");
  }
  return {
    name: file.name || "attachment.pdf",
    type: file.type || "application/pdf",
    dataUrl,
  };
}

/** 主按钮：按「发送到」目标分派——个人引用库写题录 / 任务清单加待下载清单。 */
async function save() {
  if (target === "task") {
    await addToTaskCorpus();
    return;
  }
  await saveToLibrary();
}

/** 只保存题录到引用库，不带任何文件（v1.2.3：与 PDF 上传完全解耦）。 */
async function saveToLibrary() {
  if (!current) {
    return;
  }
  if (batchMode) {
    setStatus("批量题录只能发送到「指定任务清单」，请切换「发送到」后再试", "error");
    return;
  }
  if (!settings.apiKey) {
    els.settings.open = true;
    setStatus("保存前请先填写 API Key", "error");
    return;
  }

  setBusy(true);
  setStatus("正在保存到引用库…");
  try {
    const result = await chrome.runtime.sendMessage({
      type: "VERIPAPER_SAVE",
      item: current,
      apiBase: settings.apiBase,
      apiKey: settings.apiKey,
    });
    if (!result?.ok) {
      const detail = describeDetail(result?.body, result?.error || `HTTP ${result?.status}`);
      throw new Error(detail);
    }

    const counts = result.body || {};
    setStatus(
      `已保存题录：新增 ${counts.created ?? 0} 条，已存在 ${counts.skipped ?? 0} 条`,
      "ok",
    );
  } catch (error) {
    setStatus(
      `保存失败：${String(error?.message || error)}（如提示 401，请检查 API Key；提示 403，请确认套餐含开放 API）`,
      "error",
    );
  } finally {
    setBusy(false);
  }
}

/**
 * 「一键加入任务待下载清单」（v1.3.0）：只发题录，不选 / 不传 PDF。
 *
 * 批量模式发送知网检索结果页勾选的全部条目；单篇模式发送当前详情页题录。
 * 任务 ID 来自输入框（按 `TASK_ID_PATTERN` 校验，避免把整段 URL 拼进接口）。
 */
async function addToTaskCorpus() {
  const items = currentTargetItems();
  if (items.length === 0) {
    return;
  }
  if (!settings.apiKey) {
    els.settings.open = true;
    setStatus("加入任务清单前请先填写 API Key", "error");
    return;
  }
  const taskId = normalizeTaskId(els.taskId.value);
  if (!taskId) {
    els.taskRow.hidden = false;
    els.taskId.focus();
    setStatus("请先填写任务 ID（在 VeriPaper 任务详情页复制）", "error");
    return;
  }

  setBusy(true);
  setStatus(`正在加入任务待下载清单（${items.length} 篇）…`);
  try {
    const result = await chrome.runtime.sendMessage({
      type: "VERIPAPER_ADD_CORPUS",
      taskId,
      items,
      apiBase: settings.apiBase,
      apiKey: settings.apiKey,
    });
    if (!result?.ok) {
      const detail = describeDetail(result?.body, result?.error || `HTTP ${result?.status}`);
      throw new Error(detail);
    }

    const body = result.body || {};
    const total = Number.isFinite(body.total) ? body.total : (result.count ?? items.length);
    const pending = Number.isFinite(body.pending_pdf) ? body.pending_pdf : null;
    const suffix = pending === null ? "" : `（待传 PDF ${pending} 篇）`;
    setStatus(
      `已加入任务待下载清单：共 ${total} 篇${suffix}；回任务页下载 PDF 后整夹拖回`,
      "ok",
    );
  } catch (error) {
    setStatus(
      `加入任务清单失败：${String(error?.message || error)}（如提示 401/403，请检查 API Key 与 tasks:write 权限；404 请确认任务 ID）`,
      "error",
    );
  } finally {
    setBusy(false);
  }
}

/** 只上传选中的 PDF 到知识库；不保存题录。有当前题录时用同一 ref_id 自动关联。 */
async function uploadPdf() {
  if (!selectedFile) {
    return;
  }
  if (target === "task" || batchMode) {
    setStatus("任务清单模式只收集题录，不上传 PDF；如需上传请切换回「个人引用库」", "error");
    return;
  }
  if (!settings.apiKey) {
    els.settings.open = true;
    setStatus("上传前请先填写 API Key", "error");
    return;
  }

  let attachment;
  try {
    attachment = await fileToAttachment(selectedFile);
  } catch (error) {
    setStatus(`读取 PDF 失败：${String(error?.message || error)}`, "error");
    return;
  }

  setBusy(true);
  setStatus("正在上传 PDF 到知识库…");
  try {
    const result = await chrome.runtime.sendMessage({
      type: "VERIPAPER_UPLOAD_PDF",
      item: current,
      attachment,
      apiBase: settings.apiBase,
      apiKey: settings.apiKey,
    });
    if (!result?.ok) {
      const detail = describeDetail(result?.body, result?.error || `HTTP ${result?.status}`);
      throw new Error(detail);
    }

    const body = result.body || {};
    const parts = ["PDF 已上传到知识库"];
    if (Number.isFinite(body.chunk_count)) {
      parts.push(`${body.chunk_count} 个分块`);
    }
    if (result.refId) {
      parts.push("已关联到这条题录");
    } else {
      parts.push("未关联题录（先提取/保存题录再上传即可自动关联）");
    }
    clearAttachment();
    setStatus(parts.join("，"), "ok");
  } catch (error) {
    setStatus(
      `PDF 上传失败：${String(error?.message || error)}（如提示 401，请检查 API Key；提示 403，请确认 Key 含 knowledge:write 权限）`,
      "error",
    );
  } finally {
    setBusy(false);
  }
}

els.saveSettings.addEventListener("click", () => {
  void saveSettings();
});
els.extract.addEventListener("click", () => {
  void extract();
});
els.save.addEventListener("click", () => {
  void save();
});
els.uploadPdf.addEventListener("click", () => {
  void uploadPdf();
});
els.attachPdf.addEventListener("change", () => {
  handleFileChange();
});
els.targetLibrary.addEventListener("change", () => {
  void handleTargetChange();
});
els.targetTask.addEventListener("change", () => {
  void handleTargetChange();
});
els.taskId.addEventListener("change", () => {
  void persistTargetSettings();
});

void loadSettings();
void loadTargetSettings();
void (async () => {
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    await renderSiteInfo(tab);
  } catch {
    // 站点提示只是辅助信息，失败不影响主流程
  }
})();
