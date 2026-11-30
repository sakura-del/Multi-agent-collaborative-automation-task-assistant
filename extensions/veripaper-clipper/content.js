/**
 * VeriPaper Clipper —— 内容脚本：从文献详情页提取 **题录元数据（含摘要）**。
 *
 * ## 设计红线（Issue #67 Step 2）
 *
 * 1. **零爬虫**：只读当前用户主动打开的详情页 DOM / `<meta>`，
 *    不发起任何站内请求、不翻页、不批量抓取。
 * 2. **不造假**：拿不到 URL / 年份就留空（后端会拒绝入库，绝不编造）。
 * 3. **摘要只是题录摘要**：标记 `abstract_only` 语义，后端不会把它当全文分片。
 * 4. **开放 HTML 正文单独存放**：页面没有 `citation_*` 时，只读 `<article>` / `<main>`
 *    内 `<p>` 文本作为 `source.extracted_text`（≤20000 字），**不冒充摘要**；
 *    正文只用于 popup 预览与随保存消息透传，不写回题录字段。
 *
 * 提取顺序：`citation_*` 标准 meta 优先（Google Scholar 等通用方案），
 * 缺失字段再用知网/维普/万方的 DOM 选择器补；都没有时题名退回 `document.title` / `<h1>`。
 *
 * ## v1.3.0 新增：知网检索结果列表页批量提取（任务待下载清单）
 *
 * 用户在知网检索结果页勾选若干行后，只读当前页**已勾选行**的 DOM（不翻页、不发请求），
 * 返回 `{ mode: "batch", items: [...] }`；未勾选或非知网列表页仍走既有单篇详情页逻辑
 * `{ mode: "single", items: [{ item, source }] }`。
 */

// 非内置站点（校园网代理、第三方数据库、自定义页面）由 popup 借助 activeTab
// 权限按需注入本脚本；已注入过则整块跳过，避免 `const` 重复声明与监听器叠加。
if (!globalThis.__veripaperClipperInjected) {
  globalThis.__veripaperClipperInjected = true;

const MAX_ABSTRACT_LENGTH = 4000;
/** 开放 HTML 页正文上限，避免把超长页面整个塞进扩展消息体。 */
const MAX_EXTRACTED_TEXT_LENGTH = 20000;
/** 正文达到这个长度才认为页面确实有全文；否则仍按 `abstract_only` 处理。 */
const MIN_OPEN_ACCESS_TEXT_LENGTH = 200;

function metaContents(name) {
  return Array.from(document.querySelectorAll(`meta[name="${name}"], meta[property="${name}"]`))
    .map((node) => (node.getAttribute("content") || "").trim())
    .filter(Boolean);
}

function firstMeta(...names) {
  for (const name of names) {
    const value = metaContents(name)[0];
    if (value) {
      return value;
    }
  }
  return "";
}

function textOf(selectors) {
  for (const selector of selectors) {
    const node = document.querySelector(selector);
    const text = node?.textContent?.trim();
    if (text) {
      return text;
    }
  }
  return "";
}

/** 页面是否带标准 `citation_*` 题录 meta（开放 HTML 正文页通常没有）。 */
function hasCitationMeta() {
  return document.querySelector('meta[name^="citation_"]') !== null;
}

/**
 * 开放 HTML 页正文提取：`<article>` / `<main>` 内 `<p>` 文本按段落拼接。
 *
 * 只读当前页 DOM（不请求站内接口、不翻页），与题录提取同一条零爬虫红线；
 * 只用于 `source.extracted_text`，不写进 `item.abstract`（摘要与正文语义分开）。
 */
function extractOpenAccessBody() {
  const container = document.querySelector("article, main");
  if (!container) {
    return "";
  }
  return Array.from(container.querySelectorAll("p"))
    .map((node) => (node.textContent || "").replace(/\s+/g, " ").trim())
    .filter((text) => text.length >= 10)
    .join("\n\n")
    .slice(0, MAX_EXTRACTED_TEXT_LENGTH);
}

/** 列表页 / 站点框架里的通用文案，不能当题名（v1.2.1 质量护栏）。 */
const GENERIC_TITLES = [
  "使用帮助",
  "帮助中心",
  "帮助",
  "登录",
  "自动登录",
  "请登录",
  "注册",
  "首页",
  "检索结果",
  "高级检索",
  "搜索结果",
  "检索",
  "文献知网节",
  "选文说明",
  "导出文献",
  "参考文献格式",
  "中国知网",
  "知网",
  "万方数据",
  "万方",
  "维普",
  "数据库导航",
  "关于我们",
  "版权声明",
  "联系我们",
  "English",
  "期刊导航",
];

function isGenericTitle(title) {
  const raw = (title || "").replace(/\s+/g, " ").trim();
  if (!raw || raw.length < 4) {
    return true;
  }
  // 「选文说明:」「摘要：」这类带尾冒号的标签不是论文题名，直接判定为通用文案。
  if (/[：:]\s*$/.test(raw)) {
    return true;
  }
  const text = raw.replace(/[：:]\s*$/, "").trim();
  return GENERIC_TITLES.some(
    (item) => text === item || (text.length <= item.length + 6 && text.includes(item)),
  );
}

/** 题名是否像真的论文题名（非空、非通用文案、不带尾冒号）。 */
function titleLooksUsable(title) {
  return !isGenericTitle(title);
}

/** 站点标题后缀（「xxx_知网」）先剥掉，再判断是否可用。 */
function cleanDocumentTitle() {
  const raw = (document.title || "").trim();
  if (!raw) {
    return "";
  }
  const stripped = raw
    .replace(/\s*[_\-|]\s*(中国知网|知网|万方数据|维普|CNKI|CQVIP)\s*$/i, "")
    .replace(/\s*[（(]?附视频[)）]?\s*$/, "")
    .trim();
  return stripped || raw;
}

/** 页面里可能有多枚 h1（登录浮层、模块标题），取「最长的非通用文案」。 */
function longestUsableH1() {
  const texts = Array.from(document.querySelectorAll("h1"))
    .map((node) => (node.textContent || "").replace(/\s+/g, " ").trim())
    .map((text) => text.replace(/\s*[（(]?附视频[)）]?\s*$/, "").trim())
    .filter((text) => text && !isGenericTitle(text));
  if (!texts.length) {
    return "";
  }
  return texts.sort((a, b) => b.length - a.length)[0];
}

/** 按可信度依次取第一个「像论文题名」的候选；都不合格时返回可读兜底并标记不可用。 */
function firstUsableTitle() {
  const candidates = [
    firstMeta("citation_title", "dc.title"),
    textOf(["h1.title", ".detail-title", "#ChDivTitle", ".wr-title"]),
    longestUsableH1(),
    textOf(["h1", ".title", "#title"]),
    cleanDocumentTitle(),
  ];
  for (const candidate of candidates) {
    if (candidate && titleLooksUsable(candidate)) {
      return { title: candidate, usable: true };
    }
  }
  return { title: cleanDocumentTitle() || "", usable: false };
}

/**
 * 知网 kcms2 详情页作者写法：「李康慧1 汝楠2,3 王忠静1,2zj.wang@... 」——
 * 名字后粘作者机构序号，再往后可能粘邮箱或整段机构地址，需要逐个清洗。
 */
function parseCnkiAuthorText(raw) {
  const text = (raw || "")
    .replace(/\s+/g, " ")
    .split(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+/)[0]
    .trim();
  return text
    .split(/\s+/)
    .map((token) => token.replace(/[0-9,，]+$/g, "").trim())
    .filter((token) => {
      if (!token || token.length < 2) {
        return false;
      }
      if (/大学|学院|中心|研究所|医院|公司|实验室|系$|部$|院$/.test(token)) {
        return false;
      }
      // 姓名里出现标点说明是机构或拼接残片，宁可丢弃也不存错作者
      return !/[.。;；:：]/.test(token);
    });
}

function normalizeDoi(raw) {
  const text = (raw || "").trim();
  const match = text.match(/10\.\d{4,9}\/[^\s"'<>]+/i);
  return match ? match[0].replace(/[.,;]+$/, "") : "";
}

function normalizePage(raw) {
  const match = (raw || "").match(/([A-Za-z]?\d+)\s*[-–—]\s*([A-Za-z]?\d+)/);
  return match ? `${match[1]}-${match[2]}` : (raw || "").trim();
}

function parseYear(raw) {
  const match = (raw || "").match(/(19|20)\d{2}/);
  return match ? Number(match[0]) : null;
}

function splitAuthors(raw) {
  return (raw || "")
    .split(/[;；]|(?<=\.)\s+/)
    .map((part) => part.trim())
    .filter(Boolean);
}

function toCslName(raw) {
  const text = (raw || "").trim();
  if (!text) {
    return null;
  }
  const comma = text.indexOf(",");
  if (comma > 0) {
    return { family: text.slice(0, comma).trim(), given: text.slice(comma + 1).trim() };
  }
  return { family: text, given: "" };
}

function slugify(title) {
  return (title || "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 120);
}

function inferType(sourceHost) {
  const declared = firstMeta("citation_type");
  if (declared) {
    return declared;
  }
  if (/thesis|学位论文/.test(document.title)) {
    return "thesis";
  }
  if (sourceHost.includes("cnki") && /dissertation|cdmd/i.test(location.pathname)) {
    return "thesis";
  }
  if (sourceHost.includes("cnki") && /conference|cpfd/i.test(location.pathname)) {
    return "paper-conference";
  }
  return "article-journal";
}

/** 提取当前页面题录；返回 **CslItem 形态**（后端保存接口要求 `extra=forbid` 的精确字段名）。 */
function extractItem() {
  const sourceHost = location.hostname;
  const titlePick = firstUsableTitle();
  const titleUsable = titlePick.usable && titleLooksUsable(titlePick.title);
  // 一个可用的题名都取不到时（列表页 / 导出页 / 代理页标签栏），不要把兜底文案当题名下发：
  // 空题名 + generic_title 会让 popup 明确拒绝保存，而不是把「选文说明:」存进引用库。
  const title = titleUsable ? titlePick.title : "";
  const warnings = [];
  if (!titleUsable) {
    warnings.push("generic_title");
  }

  const cnkiAuthorRaw =
    !metaContents("citation_author").length && /cnki|cnki\.net/.test(sourceHost)
      ? textOf(["h3.author", ".author", "#authorList", "#ChDivAuthor"])
      : "";
  const authorRaw =
    metaContents("citation_author").join("; ") ||
    cnkiAuthorRaw ||
    textOf([".author", ".authors", "#authorList", "#ChDivAuthor", ".journal-author"]);
  const authors = (
    cnkiAuthorRaw && !metaContents("citation_author").length
      ? parseCnkiAuthorText(cnkiAuthorRaw)
      : splitAuthors(authorRaw)
  )
    .map(toCslName)
    .filter(Boolean);

  const abstract =
    firstMeta("citation_abstract", "dc.description", "description") ||
    textOf([
      ".abstract-text",
      ".abstract",
      "#abstract",
      ".abstract-content",
      "#ChDivSummary",
      ".summary",
      "[class*='abstract']",
    ]);
  const containerTitle =
    firstMeta("citation_journal_title", "citation_conference_title", "dc.source") ||
    textOf([
      ".journal-title",
      ".source-title",
      ".periodical-title",
      ".top-tip .top-tip-title",
    ]);

  const doi = normalizeDoi(
    firstMeta("citation_doi", "dc.identifier") ||
      textOf(["meta[name='citation_doi']", ".doi"]) ||
      document.body.innerText.match(/10\.\d{4,9}\/[^\s"'<>]+/)?.[0]
  );
  const year = parseYear(
    firstMeta("citation_publication_date", "citation_date", "citation_year", "dc.date") ||
      textOf([".year", ".publish-year", ".date"]) ||
      (document.body.innerText.match(/(?:网络首发时间|在线公开时间|发表时间)[：:\s]*((?:19|20)\d{2})/)?.[1] ??
        "")
  );
  const url = location.href;
  const type = inferType(sourceHost);

  // 开放 HTML 正文页（无 citation_*）：只读 DOM 拼正文，达到阈值才算「有全文」。
  // 有 citation_* 的详情页保持旧语义（abstract_only=true），不把页面其他段落当正文。
  const extractedText = hasCitationMeta() ? "" : extractOpenAccessBody();
  const hasExtractedText = extractedText.length >= MIN_OPEN_ACCESS_TEXT_LENGTH;

  const id = doi ? `doi:${doi}` : `title:${slugify(title)}`;

  /** CslItem 形态；字段名必须与后端 `CslItem` 完全一致（`extra=forbid`）。 */
  const item = {
    id,
    type,
    title: title.trim(),
    author: authors,
    url,
    language: /[\u4e00-\u9fff]/.test(title) ? "zh-CN" : "en",
  };
  if (containerTitle) {
    item.container_title = containerTitle;
  }
  if (abstract) {
    item.abstract = abstract.slice(0, MAX_ABSTRACT_LENGTH);
  }
  if (year) {
    item.issued_year = year;
  }
  if (doi) {
    item.doi = doi;
  }

  // 详情页置信度（v1.2.3 收紧）：除了「标准 meta / DOI」，还要求作者与摘要/期刊成对出现，
  // 避免检索列表页、导出页把某条结果的第一作者 + 侧栏文案拼成一条假题录。
  const hasStrongMetadata =
    hasCitationMeta() ||
    Boolean(doi) ||
    (authors.length > 0 && (Boolean(abstract) || Boolean(containerTitle))) ||
    (Boolean(containerTitle) && Boolean(abstract));
  const likelyDetail = titleUsable && hasStrongMetadata;
  if (!likelyDetail) {
    warnings.push("not_detail_page");
  }

  const source = {
    host: sourceHost,
    url,
    has_doi: Boolean(doi),
    has_abstract: Boolean(abstract),
    abstract_only: !hasExtractedText,
    likely_detail: likelyDetail,
    title_ok: titleUsable,
    warnings,
  };
  if (hasExtractedText) {
    source.extracted_text = extractedText;
  }

  return { item, source };
}

/* ------------------------------------------------------------------ *
 * v1.3.0：知网检索结果列表页批量提取（任务待下载清单）
 *
 * 只读当前页 DOM，不翻页、不发请求；仅收集用户**已勾选**的行。
 * ------------------------------------------------------------------ */

/**
 * 知网主站 / 子域名 / WebVPN 代理域名（如 kns-cnki-net-443.wvpn.sjlib.cn）统一识别。
 * 代理域名的 host 里没有 `cnki.net` 后缀，只能靠 `-cnki-` 这类分隔片段判断。
 */
function isCnkiLikeHost(host) {
  return /(^|[.-])cnki([.-]|$)/i.test(host || "");
}

/** 列表页单元格文本：压成单行，避免换行 / 制表符混进题名与作者。 */
function cleanCellText(raw) {
  return (raw || "").replace(/\s+/g, " ").trim();
}

/**
 * 知网检索结果列表页作者单元格拆分。
 *
 * 列表页作者通常是「张三;李四」「张三；李四」或带机构序号的「张三1;李四2」；
 * 英文姓名（含空格）不按空格拆，整体作为一位作者；中文整段兜底复用详情页的
 * 作者清洗逻辑（会剥掉名字后面的机构序号）。
 */
function splitListAuthorCell(raw) {
  const text = cleanCellText(raw);
  if (!text) {
    return [];
  }
  const direct = text
    .split(/[;；、]/)
    .map((part) => part.replace(/[0-9,，]+$/g, "").trim())
    .filter(Boolean);
  if (direct.length > 1) {
    return direct;
  }
  if (/[\u4e00-\u9fff]/.test(text)) {
    return parseCnkiAuthorText(text);
  }
  return [text];
}

/** 列表页作者：优先取每个作者链接的文本（知网通常一位作者一个 `<a>`），否则拆整段文本。 */
function listAuthorNames(row) {
  const cell = row.querySelector("td.author");
  if (!cell) {
    return [];
  }
  const linked = Array.from(cell.querySelectorAll("a"))
    .map((node) => cleanCellText(node.textContent || "").replace(/[0-9,，]+$/g, "").trim())
    .filter(Boolean);
  if (linked.length > 1) {
    return linked;
  }
  return splitListAuthorCell(cell.textContent || "");
}

/**
 * 列表页条目类型推断：优先看链接里的 dbcode（CDMD 硕博 / CPFD 会议），
 * 再看行内类型文案。列表页 URL 是检索页，不能照搬详情页按 pathname 判断的 `inferType`。
 */
function inferListType(rowText, url) {
  const haystack = `${url || ""} ${rowText || ""}`.toLowerCase();
  if (/dbcode=cdmd|dbcode=cdfd|\/cdmd\/|\/cdfd\/|硕士|博士|学位论文/.test(haystack)) {
    return "thesis";
  }
  if (/dbcode=cpfd|dbcode=ipfd|\/cpfd\/|会议/.test(haystack)) {
    return "paper-conference";
  }
  return "article-journal";
}

/**
 * 知网检索结果列表页批量提取。
 *
 * 返回 `null` 表示「不是可批量提取的列表页」（非知网域名 / 没有结果表 / 没勾选任何行），
 * 由 `extractPage` 回落到既有单篇详情页逻辑。每项同时带 CslItem 字段与任务语料字段
 * （`authors` / `journal` / `year`），由 background.js 发送前裁剪成后端 CorpusItemIn 白名单。
 */
function collectCnkiBatchItems() {
  if (!isCnkiLikeHost(location.hostname)) {
    return null;
  }
  const rows = Array.from(document.querySelectorAll("table.result-table-list tbody tr"));
  if (rows.length === 0) {
    return null;
  }
  const checkedRows = rows.filter((row) =>
    row.querySelector('input[type="checkbox"]:checked'),
  );
  if (checkedRows.length === 0) {
    return null;
  }

  const items = [];
  for (const row of checkedRows) {
    const link = row.querySelector("a.fz14");
    const title = cleanCellText(link?.textContent || "");
    if (!title || !titleLooksUsable(title)) {
      continue;
    }
    let url = "";
    const href = link?.getAttribute("href") || "";
    if (href) {
      try {
        url = new URL(href, location.href).href;
      } catch {
        url = "";
      }
    }
    // `javascript:void(0)` / 空链接都不是可追溯的文献地址，宁可跳过也不存假 URL
    if (!/^https?:/i.test(url)) {
      continue;
    }

    const rowText = cleanCellText(row.textContent || "");
    const authors = listAuthorNames(row);
    const journal = cleanCellText(row.querySelector("td.source")?.textContent || "");
    const dateText = cleanCellText(row.querySelector("td.date")?.textContent || "");
    const year = parseYear(dateText) ?? parseYear(rowText);
    const doi = normalizeDoi(`${url} ${rowText}`);
    const type = inferListType(rowText, url);

    /** CslItem 形态 + 任务语料字段；字段名与 content.js 单篇保持一致。 */
    const item = {
      id: doi ? `doi:${doi}` : `title:${slugify(title)}`,
      type,
      title,
      author: authors.map(toCslName).filter(Boolean),
      url,
      language: /[\u4e00-\u9fff]/.test(title) ? "zh-CN" : "en",
      // 任务语料清单（后端 CorpusItemIn）直接要字符串数组，列表页作者已是字符串，无需再拆
      authors,
    };
    if (journal) {
      item.container_title = journal;
      item.journal = journal;
    }
    if (year) {
      item.issued_year = year;
      item.year = year;
    }
    if (doi) {
      item.doi = doi;
    }
    items.push(item);
  }
  return items;
}

/**
 * 页面级提取入口（v1.3.0）：
 * - 知网检索结果页且勾选了文献行 → `{ mode: "batch", items: [...] }`；
 * - 其余页面（详情页 / 开放 HTML / 代理页 / 未勾选的列表页）→
 *   `{ mode: "single", items: [{ item, source }] }`，与 v1.2.x 的 `extractItem` 结构一致。
 */
function extractPage() {
  const batchItems = collectCnkiBatchItems();
  if (batchItems !== null) {
    return { mode: "batch", items: batchItems };
  }
  return { mode: "single", items: [extractItem()] };
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.type === "VERIPAPER_EXTRACT") {
    try {
      const page = extractPage();
      if (page.mode === "batch") {
        sendResponse({ ok: true, mode: "batch", items: page.items });
        return false;
      }
      const single = page.items[0] || { item: null, source: {} };
      // 兼容 v1.2.x popup：字段直接平铺在响应上（`item` / `source` 仍可读），
      // 同时补 `mode` 与 `items` 供 v1.3.0 popup 统一处理。
      sendResponse({ ok: true, mode: "single", ...single, items: [single.item] });
    } catch (error) {
      sendResponse({ ok: false, error: String(error?.message || error) });
    }
  }
  return false;
});

} // end: __veripaperClipperInjected 首次注入守卫
