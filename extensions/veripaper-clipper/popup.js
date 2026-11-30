/**
 * VeriPaper Clipper —— 弹窗逻辑。
 *
 * 流程：读取设置 → 向内容脚本要当前页题录 → 预览（含「摘要 / DOI / 正文」标记）
 * → 用户可**分别**执行两个独立动作（v1.2.3）：
 *   - 「保存到引用库」：只发题录 `POST /api/v1/reference-library`（JSON），不带文件；
 *   - 「上传 PDF 到知识库」：只发选中的 PDF `POST /api/v1/knowledge/documents`（multipart，
 *     有题录时带 `ref_id` 自动关联），**不会**顺便保存题录。
 *
 * 所有网络请求都在 background.js 里；弹窗只负责 UI、chrome.storage 与读取本地 PDF
 * （pdf 读成 data URL 后才能放进扩展消息，Service Worker 再还原成 Blob 上传）。
 */

const DEFAULT_API_BASE = "https://veripaper.me";
const SETTINGS_KEY = "veripaper_clipper_settings";
/** 与后端 `/knowledge/documents` 的上传上限保持一致（默认 30 MB）。 */
const MAX_PDF_BYTES = 30 * 1024 * 1024;

const els = {
  settings: document.getElementById("settings"),
  siteInfo: document.getElementById("site-info"),
  apiBase: document.getElementById("api-base"),
  apiKey: document.getElementById("api-key"),
  saveSettings: document.getElementById("save-settings"),
  extract: document.getElementById("extract"),
  save: document.getElementById("save"),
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
let selectedFile = null;
// 质量护栏命中后禁止保存；setBusy(false) 不能把这个禁用状态覆盖掉。
let qualityBlocked = false;
let settings = { apiBase: DEFAULT_API_BASE, apiKey: "" };

function setStatus(message, kind) {
  els.status.textContent = message || "";
  els.status.className = `status${kind ? ` ${kind}` : ""}`;
}

function setBusy(busy) {
  els.extract.disabled = busy;
  els.save.disabled = busy || !current || qualityBlocked;
  els.saveSettings.disabled = busy;
  els.attachPdf.disabled = busy;
  els.uploadPdf.disabled = busy || !selectedFile;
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
    const builtin = /(^|\.)(wanfangdata\.com\.cn|cqvip\.com|cnki\.net)$/i.test(host);
    els.siteInfo.textContent = builtin
      ? `已识别内置站点：${host}`
      : `自定义网页：${host}（点「提取题录」时会临时注入读取，仅当前标签页）`;
  } catch {
    els.siteInfo.textContent = "";
  }
}

async function extract() {
  setBusy(true);
  setStatus("正在读取当前页题录…");
  current = null;
  currentSource = null;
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
          "当前页面无法读取题录：请打开文献详情页后重试（列表/首页没有题录结构）"
        );
      }
    }
    if (!response?.ok) {
      throw new Error(response?.error || "提取失败");
    }
    current = response.item;
    currentSource = response.source || {};
    const extractedText =
      typeof currentSource.extracted_text === "string" ? currentSource.extracted_text : "";

    els.previewTitle.textContent = current.title || "（无题名）";
    const metaParts = [current.container_title, current.issued_year].filter(Boolean);
    if (extractedText) {
      metaParts.push(`正文 ${extractedText.length} 字`);
    }
    els.previewMeta.textContent = metaParts.join(" · ") || current.url || "";
    els.badgeDoi.style.display = currentSource.has_doi ? "inline-block" : "none";
    els.badgeAbstract.style.display = currentSource.has_abstract
      ? "inline-block"
      : "none";
    els.badgeFulltext.style.display = extractedText ? "inline-block" : "none";
    els.preview.classList.add("visible");

    // 质量护栏：列表页 / 首页 / 帮助页没有作者、DOI、期刊，不能当文献保存。
    if (currentSource.likely_detail === false) {
      qualityBlocked = true;
      els.save.disabled = true;
      setStatus(
        "这看起来不是文献详情页（未识别到作者 / DOI / 期刊）：请在检索结果里点开某篇文献的详情页，再点提取。",
        "error",
      );
      return;
    }
    if (currentSource.title_ok === false) {
      qualityBlocked = true;
      els.save.disabled = true;
      setStatus(
        "没读到可用题名（可能是检索列表 / 导出页）：请在检索结果里点开某篇文献的详情页后再提取。",
        "error",
      );
      return;
    }
    els.save.disabled = false;
    const uploadHint = selectedFile ? "；已选 PDF，可再点「上传 PDF 到知识库」" : "";
    setStatus(
      `已提取题录${
        extractedText ? `（含正文 ${extractedText.length} 字）` : ""
      }，点「保存到引用库」只保存题录${uploadHint}`,
      "ok",
    );
  } catch (error) {
    setStatus(String(error?.message || error), "error");
  } finally {
    setBusy(false);
  }
}

/** 清空已选 PDF 与提示（文件不合法时用）。 */
function clearAttachment() {
  selectedFile = null;
  els.attachPdf.value = "";
  els.attachInfo.textContent = "";
  els.attachInfo.className = "attach-info";
  els.uploadPdf.disabled = true;
}

function handleFileChange() {
  const file = els.attachPdf.files?.[0] || null;
  selectedFile = null;
  els.attachInfo.textContent = "";
  els.attachInfo.className = "attach-info";
  if (!file) {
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
  els.uploadPdf.disabled = false;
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

/** 只保存题录到引用库，不带任何文件（v1.2.3：与 PDF 上传完全解耦）。 */
async function save() {
  if (!current) {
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
      const detail = describeDetail(
        result?.body,
        result?.error || `HTTP ${result?.status}`
      );
      throw new Error(detail);
    }

    const counts = result.body || {};
    setStatus(
      `已保存题录：新增 ${counts.created ?? 0} 条，已存在 ${counts.skipped ?? 0} 条`,
      "ok"
    );
  } catch (error) {
    setStatus(
      `保存失败：${String(error?.message || error)}（如提示 401，请检查 API Key；提示 403，请确认套餐含开放 API）`,
      "error"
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
      const detail = describeDetail(
        result?.body,
        result?.error || `HTTP ${result?.status}`
      );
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
      "error"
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

void loadSettings();
void (async () => {
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    await renderSiteInfo(tab);
  } catch {
    // 站点提示只是辅助信息，失败不影响主流程
  }
})();
