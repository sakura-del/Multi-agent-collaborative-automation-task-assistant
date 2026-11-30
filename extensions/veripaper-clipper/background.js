/**
 * VeriPaper Clipper —— Service Worker：题录保存、PDF 上传与批量加入任务清单
 * 是三个独立动作（v1.3.0）。
 *
 * ## 三个独立入口
 *
 * 1. `VERIPAPER_SAVE` → `POST /api/v1/reference-library`（JSON）把题录取进引用库；
 * 2. `VERIPAPER_UPLOAD_PDF` → `POST /api/v1/knowledge/documents`（multipart）
 *    只上传用户选中的 PDF；有当前题录时带 `ref_id`（DOI 优先，否则题名派生）
 *    自动关联引用库条目，没有题录时仍允许上传但不关联。
 * 3. `VERIPAPER_ADD_CORPUS`（v1.3.0）→ `POST /api/v1/tasks/{task_id}/corpus/items`
 *    （JSON）把知网检索结果页**勾选行**的题录批量加入任务的「待下载清单」；
 *    任务语料阶段只收集元数据，**不上传 PDF**。
 *
 * 三个请求都从 Service Worker 发出（popup 只负责读文件/展示结果），这样页面关闭、
 * popup 失焦都不会打断请求。popup 与 SW 之间只能传 JSON，所以 PDF 先由 popup
 * 读成 data URL 再随消息传过来，这里还原成 Blob 组 multipart。
 *
 * ## 为什么用 `X-API-Key`
 *
 * VeriPaper 的双通道鉴权（`backend/app/api/deps.py`）对开放 API 使用
 * **`X-API-Key` 头**，不是 `Authorization: Bearer` —— 把 Key 塞进 Bearer
 * 会被 JWT 解析器拒绝（401）。这是设计方案的笔误，落地以代码为准。
 * Key 只在请求头里出现，**不写日志、不持久化到 service worker**。
 *
 * 任务语料接口要求 Key 具备 `tasks:write` scope；缺 scope / 任务不存在会返回
 * 401/403/404，原样交给 popup 提示，不做猜测性重试。
 *
 * ## 权限说明
 *
 * fetch 目标域名在 `manifest.json` 的 `host_permissions` 里，
 * 扩展 Service Worker 才能跨域读取响应（MV3 下不是网页 CORS 语义）。
 */

const DEFAULT_API_BASE = "https://veripaper.me";
const LIBRARY_PATH = "/api/v1/reference-library";
const DOCUMENTS_PATH = "/api/v1/knowledge/documents";
/** 与后端 `/knowledge/documents` 的上传上限保持一致（默认 30 MB）。 */
const MAX_ATTACHMENT_BYTES = 30 * 1024 * 1024;
/** 任务语料清单接口前缀：`POST /api/v1/tasks/{task_id}/corpus/items`。 */
const CORPUS_TASK_PATH = "/api/v1/tasks";
/** 后端 `CorpusAddRequest.items` 单次上限（min 1 / max 100）。 */
const MAX_CORPUS_ITEMS = 100;

function normalizeBase(apiBase) {
  return (apiBase || DEFAULT_API_BASE).replace(/\/+$/, "");
}

async function readJson(response) {
  try {
    return await response.json();
  } catch {
    return null;
  }
}

/** 题录 JSON POST（旧 `saveItem` 的行为保持兼容，额外返回 `ref_id` 供上传关联）。 */
async function postLibrary({ item, base, apiKey }) {
  const response = await fetch(`${base}${LIBRARY_PATH}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-API-Key": apiKey,
    },
    body: JSON.stringify({ items: [item] }),
  });
  return { ok: response.ok, status: response.status, body: await readJson(response) };
}

/**
 * 本地题录 id 作为 `ref_id`：优先 `item.id`（content.js 生成 `doi:` / `title:` 前缀），
 * 再退回 DOI / 题名派生；后端 `ref_id` 表单字段上限 200 字符。
 */
function resolveRefId(item) {
  const localId = typeof item?.id === "string" ? item.id.trim() : "";
  if (localId) {
    return localId.slice(0, 200);
  }
  if (item?.doi) {
    return `doi:${String(item.doi).trim()}`.slice(0, 200);
  }
  const slug = String(item?.title || "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 120);
  return slug ? `title:${slug}`.slice(0, 200) : "";
}

/** `title` 表单字段：必填、1~256 字符；缺题名时用一个明确占位，不编造。 */
function documentTitle(item) {
  const title = String(item?.title || "").trim();
  return (title || "剪藏文献 PDF").slice(0, 256);
}

/**
 * multipart 的文件名：去掉引号/换行/反斜杠等会破坏 multipart 头部的字符，
 * 其余（含中文原名）保留，后端会再清洗落盘。
 */
function safeFilename(name) {
  const cleaned = String(name || "attachment.pdf")
    .replace(/["\r\n\\]/g, "_")
    .trim();
  return (cleaned || "attachment.pdf").slice(-120);
}

/** data URL → Blob（popup 用 FileReader 读 PDF，消息只能传 JSON）。 */
function dataUrlToBlob(dataUrl) {
  const text = String(dataUrl || "");
  const comma = text.indexOf(",");
  if (comma < 0) {
    throw new Error("附件数据不完整（缺少 data URL 头）");
  }
  const mimeMatch = /^data:([^;,]+)/.exec(text.slice(0, comma));
  const binary = atob(text.slice(comma + 1));
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return new Blob([bytes], { type: mimeMatch?.[1] || "application/pdf" });
}

/** 上传全文并关联引用库条目。`Content-Type` 交给浏览器生成（带 boundary），不手写。 */
async function uploadDocument({ item, attachment, refId, base, apiKey }) {
  const blob = dataUrlToBlob(attachment.dataUrl);
  if (blob.size > MAX_ATTACHMENT_BYTES) {
    return {
      ok: false,
      status: 0,
      body: null,
      error: `PDF 超过 ${MAX_ATTACHMENT_BYTES / 1024 / 1024} MB，后端会拒绝`,
    };
  }

  const form = new FormData();
  form.append("file", blob, safeFilename(attachment.name));
  form.append("title", documentTitle(item));
  if (refId) {
    form.append("ref_id", refId);
  }

  const response = await fetch(`${base}${DOCUMENTS_PATH}`, {
    method: "POST",
    headers: { "X-API-Key": apiKey },
    body: form,
  });
  return { ok: response.ok, status: response.status, body: await readJson(response) };
}

/**
 * 「保存到引用库」：只发题录，不带文件（v1.2.3 与 PDF 上传解耦）。
 *
 * 返回值保持 `{ok, status, body}`，body 为题录接口的 `{created, skipped, ...}`。
 */
async function saveLibrary({ item, apiBase, apiKey }) {
  const base = normalizeBase(apiBase);
  return postLibrary({ item, base, apiKey });
}

/**
 * 「上传 PDF 到知识库」：只发 multipart，不保存题录。
 *
 * - 有当前题录时用 `resolveRefId(item)` 作为 `ref_id`，后端会自动关联引用库条目；
 * - 没有题录（用户没点提取/当前页不是详情页）时仍允许上传，`ref_id` 省略，
 *   文档落进知识库但不关联，由用户之后手动处理。
 */
async function uploadPdf({ item, attachment, apiBase, apiKey }) {
  const base = normalizeBase(apiBase);
  if (!attachment?.dataUrl) {
    return { ok: false, status: 0, body: null, error: "附件数据缺失，请重新选择 PDF", refId: null };
  }
  const refId = item ? resolveRefId(item) : "";
  const fallbackTitle = String(attachment.name || "")
    .replace(/\.pdf$/i, "")
    .trim();
  const targetItem = item || { title: fallbackTitle || "剪藏文献 PDF" };
  try {
    const document = await uploadDocument({ item: targetItem, attachment, refId, base, apiKey });
    return { ...document, refId: refId || null };
  } catch (error) {
    return {
      ok: false,
      status: 0,
      body: null,
      error: String(error?.message || error),
      refId: refId || null,
    };
  }
}

/* ------------------------------------------------------------------ *
 * v1.3.0：知网检索结果批量加入任务「待下载清单」
 * ------------------------------------------------------------------ */

/** `POST /api/v1/tasks/{task_id}/corpus/items`（task_id 走路径，必须 encode）。 */
function corpusItemsPath(taskId) {
  return `${CORPUS_TASK_PATH}/${encodeURIComponent(taskId)}/corpus/items`;
}

/**
 * 把 content.js 的「CslItem + 语料字段」裁剪成后端 `CorpusItemIn` 契约。
 *
 * 后端模型 `extra="forbid"`：多带 `id` / `type` / `container_title` / `issued_year`
 * 等 CslItem 字段会直接 422，所以这里做一次**显式白名单映射**，只保留：
 * `title`（必填）、`authors`、`year`、`journal`、`doi`、`url`、`abstract`。
 * 超出后端长度/范围上限的值截断或丢弃，缺失字段不编造。
 */
function toCorpusItem(item) {
  const source = item || {};
  const title = String(source.title || "").trim();
  if (!title) {
    return null;
  }

  const rawAuthors = Array.isArray(source.authors)
    ? source.authors
    : Array.isArray(source.author)
      ? source.author.map((entry) => {
          if (typeof entry === "string") {
            return entry;
          }
          const name = [entry?.family, entry?.given].filter(Boolean).join(" ").trim();
          return name || String(entry?.literal || "");
        })
      : [];
  const authors = rawAuthors
    .map((name) => String(name || "").trim())
    .filter(Boolean)
    .slice(0, 20);

  const yearCandidate = Number.isFinite(source.year)
    ? source.year
    : Number.isFinite(source.issued_year)
      ? source.issued_year
      : null;
  const year =
    Number.isInteger(yearCandidate) && yearCandidate >= 1900 && yearCandidate <= 2100
      ? yearCandidate
      : null;

  const journal = String(source.journal || source.container_title || "").trim();
  const doi = String(source.doi || "").trim();

  const payload = { title: title.slice(0, 500) };
  if (authors.length > 0) {
    payload.authors = authors;
  }
  if (year !== null) {
    payload.year = year;
  }
  if (journal) {
    payload.journal = journal.slice(0, 200);
  }
  if (doi) {
    payload.doi = doi.slice(0, 200);
  }
  if (source.url) {
    payload.url = String(source.url).slice(0, 1024);
  }
  if (source.abstract) {
    payload.abstract = String(source.abstract).slice(0, 4000);
  }
  return payload;
}

/**
 * 「一键加入任务待下载清单」：`POST /api/v1/tasks/{task_id}/corpus/items`。
 *
 * 批量语料阶段只传题录元数据（不传 PDF），鉴权仍是 `X-API-Key`。
 * 返回统一 `{ok, status, body}`（成功时额外带 `count`，body 是后端 `CorpusListOut`；
 * 后端 422 时 body 为校验错误 detail），失败时 `status=0` + 可读 `error`。
 */
async function addCorpus({ taskId, items, apiBase, apiKey }) {
  const base = normalizeBase(apiBase);
  const task = String(taskId || "").trim();
  if (!task) {
    return { ok: false, status: 0, body: null, error: "缺少任务 ID，请先在弹窗里填写" };
  }
  const normalized = (Array.isArray(items) ? items : [])
    .map(toCorpusItem)
    .filter(Boolean)
    .slice(0, MAX_CORPUS_ITEMS);
  if (normalized.length === 0) {
    return { ok: false, status: 0, body: null, error: "没有可发送的题录（缺少题名）" };
  }

  const response = await fetch(`${base}${corpusItemsPath(task)}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-API-Key": apiKey,
    },
    body: JSON.stringify({ items: normalized }),
  });
  const result = {
    ok: response.ok,
    status: response.status,
    body: await readJson(response),
    count: normalized.length,
  };
  return result;
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.type === "VERIPAPER_SAVE") {
    saveLibrary(message)
      .then((result) => sendResponse(result))
      .catch((error) =>
        sendResponse({ ok: false, status: 0, body: null, error: String(error?.message || error) })
      );
    return true; // 异步 sendResponse
  }
  if (message?.type === "VERIPAPER_UPLOAD_PDF") {
    uploadPdf(message)
      .then((result) => sendResponse(result))
      .catch((error) =>
        sendResponse({
          ok: false,
          status: 0,
          body: null,
          error: String(error?.message || error),
          refId: null,
        })
      );
    return true;
  }
  if (message?.type === "VERIPAPER_ADD_CORPUS") {
    addCorpus(message)
      .then((result) => sendResponse(result))
      .catch((error) =>
        sendResponse({ ok: false, status: 0, body: null, error: String(error?.message || error) })
      );
    return true;
  }
  return false;
});
