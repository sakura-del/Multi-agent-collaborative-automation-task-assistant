#!/usr/bin/env node
/**
 * VeriPaper Clipper 自动化冒烟（不依赖知网/维普账号）：
 *
 * 在真实 Chromium + 已加载扩展的环境里，用本地 fixture 页面模拟：
 *   - 知网（`citation_*` meta 路径）
 *   - 维普（DOM 兜底路径）
 *   - 开放 HTML 正文页（无 `citation_*`，正文取 `<article>` / `<main>` 内 `<p>`）
 *   - 知网 kcms2 真实详情页形状（无 meta，登录浮层 h1 + h3.author + .abstract-text）
 *   - 校园网代理页误提取形状（「选文说明:」标签 + 2026 + 作者挂件）
 * 并用本地 mock 服务同时模拟三个后端入口：
 *   - `POST /api/v1/reference-library`（题录 JSON）
 *   - `POST /api/v1/knowledge/documents`（PDF multipart，字段 `ref_id` + `file`）
 *   - `POST /api/v1/tasks/{task_id}/corpus/items`（v1.3.0 任务待下载清单 JSON）
 *
 * 验证（v1.3.0：在 v1.2.3「题录保存 / PDF 上传」两独立动作之上新增知网批量 + 任务清单）：
 *   1. Manifest V3 扩展能正常加载、Service Worker 启动；
 *   2. content.js 能提取 CslItem（题录/摘要），开放 HTML 页还能给出 `source.extracted_text`；
 *   3. 知网检索结果页勾选文献行 → `mode=batch`（含 WebVPN 代理域名），未勾选仍走 `mode=single`；
 *   4. `VERIPAPER_SAVE` 只 POST 题录、`VERIPAPER_UPLOAD_PDF` 只 POST multipart 并带 `ref_id`；
 *   5. `VERIPAPER_ADD_CORPUS` 只 POST `{items}` 到任务 corpus 路径（X-API-Key + 字段白名单）；
 *   6. popup 的「保存到引用库」「上传 PDF 到知识库」「一键加入任务待下载清单」三条路径互不影响；
 *   7. 列表页 / 代理页的「使用帮助」「选文说明:」不会被当成题名保存。
 *
 * 运行（需要 Playwright + Linux 无头环境用 Xvfb）：
 *   PLAYWRIGHT_ROOT=/home/ylin/vp-test/frontend \
 *   xvfb-run -a /tmp/node22/bin/node extensions/veripaper-clipper/test/verify-extension.mjs
 *
 * 只在测试机（10.0.10.2）运行；本机不跑测试。
 */

import { createRequire } from "node:module";
import { createServer } from "node:http";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const extensionRoot = resolve(here, "..");
const playwrightRoot = process.env.PLAYWRIGHT_ROOT || process.cwd();
const requireFromPlaywrightRoot = createRequire(pathToFileURL(join(playwrightRoot, "package.json")));
const { chromium } = requireFromPlaywrightRoot("playwright");

const LIBRARY_PATH = "/api/v1/reference-library";
const DOCUMENTS_PATH = "/api/v1/knowledge/documents";
// v1.3.0：任务待下载清单（请求体由 background.js 裁剪成后端 CorpusItemIn 白名单）
const CORPUS_TASK_ID = "task-smoke-123";
const CORPUS_ITEMS_PATH = `/api/v1/tasks/${CORPUS_TASK_ID}/corpus/items`;

const CNKI_URL = "https://kns.cnki.net/kcms2/article/abstract?v=ext-smoke";
const CQVIP_URL = "https://qikan.cqvip.com/Qikan/Article/Detail?id=ext-smoke";
// 开放 HTML 正文页 fixture：无 citation_*；域名在 content_scripts 的 `*.wanfangdata.com.cn` 匹配里。
const OPEN_ACCESS_URL = "https://med.wanfangdata.com.cn/Paper/Detail?id=ext-open-access";
const OPEN_ACCESS_HTML = readFileSync(join(here, "fixture-open-access.html"), "utf8");
const OPEN_ACCESS_TITLE = "大语言模型在代码审查中的实证研究（开放获取冒烟）";

// 自定义站点 fixture（不在 content_scripts matches 里，模拟校园网代理 / 第三方数据库）：
// 内容脚本不会自动注入，popup 必须借 activeTab 权限按需注入后才能提取。
const CUSTOM_URL = "https://search.example.edu.cn/article/detail?id=custom-smoke";
const LIST_URL = "https://kns.cnki.net/kns8s/defaultresult/index?kw=smoke";
const LIST_HTML = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8" />
<title>检索结果_中国知网</title>
</head><body>
<aside><h1>使用帮助</h1><div class="year">2025</div></aside>
<table><tr><td>大语言模型评估方法综述</td><td>宋佳磊</td></tr></table>
</body></html>`;
const CUSTOM_HTML = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8" />
<title>自定义站点文献（剪藏冒烟）</title>
<meta name="citation_title" content="自定义站点文献（剪藏冒烟）" />
<meta name="citation_author" content="周七" />
<meta name="citation_journal_title" content="自定义数据库学报" />
<meta name="citation_publication_date" content="2026-01-08" />
<meta name="citation_doi" content="10.5678/custom.smoke.2026" />
<meta name="citation_abstract" content="自定义站点摘要：用于验证非内置站点按需注入后的题录提取。" />
</head><body><h1 class="title">自定义站点文献（剪藏冒烟）</h1></body></html>`;

const CNKI_HTML = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8" />
<title>检索增强生成在软件工程中的应用综述（扩展冒烟）_知网</title>
<meta name="citation_title" content="检索增强生成在软件工程中的应用综述（扩展冒烟）" />
<meta name="citation_author" content="张犬俊" />
<meta name="citation_author" content="李四" />
<meta name="citation_journal_title" content="软件学报" />
<meta name="citation_publication_date" content="2026-03-15" />
<meta name="citation_doi" content="10.13328/j.cnki.jos.009999" />
<meta name="citation_abstract" content="扩展冒烟摘要：检索增强生成（RAG）已成为大语言模型落地软件工程的重要范式，本文覆盖代码生成、缺陷修复与测试三个方向。" />
</head><body><h1 class="title">检索增强生成在软件工程中的应用综述（扩展冒烟）</h1></body></html>`;

// 知网 kcms2 真实详情页形状（2026-11-30 从生产页面抓的结构）：
// 没有任何 citation_* meta；标题在第三枚 h1（前两枚是登录浮层「自动登录」）；
// 作者在 h3.author，姓后粘机构序号、末尾粘邮箱；摘要在 .abstract-text。
const CNKI_DETAIL_URL = "https://kcms.example.cnki.net/kcms2/article/abstract?v=ext-detail";
const CNKI_DETAIL_HTML = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8" />
<title>基于大语言模型的大型科研项目智能监督与预审方法 - 中国知网</title>
</head><body>
<h1>自动登录</h1><h1>自动登录</h1>
<h1>基于大语言模型的大型科研项目智能监督与预审方法 附视频</h1>
<h3 class="author">李康慧1 汝楠2,3 王忠静1,2zj.wang@tsinghua.edu.cn 祁湘平1 石怡煊1 张震中2,4</h3>
<h3 class="author">1.宁夏大学土木与水利工程学院 2.清华大学土木水利学院 3.水利部技术推广中心</h3>
<div class="abstract-text">大型科研项目验收中，经常面临超长科技报告人工审查认知负荷过载、证据链核查遗漏及评价尺度主观化等问题。针对此，本文开展大语言模型辅助智能预审与量化评价研究。</div>
</body></html>`;

// 校园网代理页（kns-cnki-net-443.wvpn.sjlib.cn 形状）：页面上有「选文说明:」标签、
// 一个年份和一个作者挂件，但没有真正的题录结构（v1.2.3 质量护栏必须拦住）。
const PROXY_URL = "https://kns-cnki-net-443.wvpn.sjlib.cn/kcms2/article/abstract?v=proxy-smoke";
const PROXY_HTML = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8" />
<title>选文说明:_中国知网</title>
</head><body>
<div class="title">选文说明:</div>
<div class="year">2026</div>
<div class="author">李四</div>
</body></html>`;

// 知网检索结果列表页 fixture（v1.3.0）：`table.result-table-list` + 行首勾选复选框。
// 只收集已勾选行（第 1、2 行）；第 3 行未勾选，必须被忽略；链接是相对地址，提取时须绝对化。
const BATCH_URL = "https://kns.cnki.net/kns8s/defaultresult/index?kw=batch-smoke";
// 同一张结果表放到校园网 WebVPN 代理域名下：content.js 必须同样识别（域名里含 `-cnki-` 片段）。
const BATCH_PROXY_URL =
  "https://kns-cnki-net-443.wvpn.sjlib.cn/kns8s/defaultresult/index?kw=batch-proxy-smoke";
const BATCH_HTML = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8" />
<title>检索结果_中国知网</title>
</head><body>
<table class="result-table-list">
  <thead><tr><th>选择</th><th>题名</th><th>作者</th><th>来源</th><th>发表时间</th></tr></thead>
  <tbody>
    <tr>
      <td class="checkbox"><input type="checkbox" checked /></td>
      <td class="name"><a class="fz14" href="/kcms2/article/abstract?v=batch-item-1&amp;uniplatform=NZKPT">大语言模型在软件工程中的应用研究</a></td>
      <td class="author"><a href="/knavi/defaultresult?author=张三">张三</a><a href="/knavi/defaultresult?author=李四">李四</a></td>
      <td class="source">软件学报</td>
      <td class="date">2025-03-15</td>
    </tr>
    <tr>
      <td class="checkbox"><input type="checkbox" checked /></td>
      <td class="name"><a class="fz14" href="/kcms2/article/abstract?v=batch-item-2&amp;uniplatform=NZKPT">检索增强生成综述（批量冒烟）</a></td>
      <td class="author">王五;赵六</td>
      <td class="source">计算机学报</td>
      <td class="date">2024-11-02</td>
    </tr>
    <tr>
      <td class="checkbox"><input type="checkbox" /></td>
      <td class="name"><a class="fz14" href="/kcms2/article/abstract?v=batch-item-3&amp;uniplatform=NZKPT">未勾选的文献不应被批量收集</a></td>
      <td class="author">赵七</td>
      <td class="source">自动化学报</td>
      <td class="date">2023</td>
    </tr>
  </tbody>
</table>
</body></html>`;

const CQVIP_HTML = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8" />
<title>维普 DOM 兜底冒烟页</title>
</head><body>
<h1 class="title">基于大模型的代码缺陷修复方法研究</h1>
<div class="author">王五;赵六</div>
<div class="journal-title">计算机工程与应用</div>
<div class="year">2025</div>
<div class="doi">10.3778/j.issn.1002-8331.2509-0001</div>
<div id="abstract">维普 DOM 兜底摘要：面向自动化缺陷修复的大模型方法综述。</div>
</body></html>`;

/** 冒烟用最小 PDF（mock 不解析 PDF，只断言 multipart 里的字段与文件名）。 */
const FAKE_PDF = Buffer.from(
  [
    "%PDF-1.4",
    "1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj",
    "2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj",
    "3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]>>endobj",
    "trailer<</Root 1 0 R>>",
    "%%EOF",
    "",
  ].join("\n"),
  "utf8",
);

const failures = [];

function check(name, condition, detail) {
  const ok = Boolean(condition);
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail === undefined ? "" : ` :: ${detail}`}`);
  if (!ok) {
    failures.push(name);
  }
}

function withTimeout(promise, ms, label) {
  return Promise.race([
    promise,
    new Promise((_, reject) => setTimeout(() => reject(new Error(`timeout: ${label}`)), ms)),
  ]);
}

function capturesOf(captured, path) {
  return captured.filter((entry) => entry.path === path);
}

/**
 * 取当前活动标签页 id。
 *
 * 扩展没有把知网/维普/万方写进 host_permissions（真实使用靠 popup 的 activeTab
 * 临时授权），所以 chrome.tabs.query 对这三个站点拿不到 url/title；tab id
 * 本身始终可读。这里统一用「把目标页 bringToFront 后查当前窗口的活动标签」。
 */
async function activeTabId(serviceWorker) {
  return serviceWorker.evaluate(async () => {
    const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    return tab?.id;
  });
}

async function sendExtract(serviceWorker, tabId, attempts = 20) {
  let lastError;
  for (let index = 0; index < attempts; index += 1) {
    try {
      return await withTimeout(
        serviceWorker.evaluate(
          async (id) => chrome.tabs.sendMessage(id, { type: "VERIPAPER_EXTRACT" }),
          tabId,
        ),
        5000,
        "extract",
      );
    } catch (error) {
      lastError = error;
      await new Promise((done) => setTimeout(done, 300));
    }
  }
  throw lastError;
}

async function main() {
  // ---- 本地 mock：题录 JSON + PDF multipart 两个入口 ----
  const captured = [];
  const server = createServer((request, response) => {
    const path = (request.url || "").split("?")[0];
    const isLibrary = path === LIBRARY_PATH;
    const isDocuments = path === DOCUMENTS_PATH;
    const isCorpus = path === CORPUS_ITEMS_PATH;
    if (request.method !== "POST" || (!isLibrary && !isDocuments && !isCorpus)) {
      response.writeHead(404, { "Content-Type": "application/json" });
      response.end(JSON.stringify({ detail: "not found" }));
      return;
    }
    const chunks = [];
    request.on("data", (chunk) => chunks.push(Buffer.from(chunk)));
    request.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8");
      let body = null;
      if (isLibrary || isCorpus) {
        try {
          body = JSON.parse(raw);
        } catch {
          body = null;
        }
      }
      captured.push({ path, headers: request.headers, raw, body });

      if (request.headers["x-api-key"] !== "maa_smoke_test") {
        response.writeHead(401, { "Content-Type": "application/json" });
        response.end(JSON.stringify({ detail: "invalid api key" }));
        return;
      }

      response.writeHead(201, { "Content-Type": "application/json" });
      if (isCorpus) {
        const items = Array.isArray(body?.items) ? body.items : [];
        response.end(
          JSON.stringify({
            items,
            total: items.length,
            pending_pdf: items.length,
            fulltext_ready: 0,
            abstract_only: items.length,
          }),
        );
        return;
      }
      if (isDocuments) {
        response.end(
          JSON.stringify({
            id: "doc-smoke-0001",
            title: "剪藏 PDF",
            doc_type: "pdf",
            index_status: "ready",
            chunk_count: 3,
            created_at: "2026-11-27T00:00:00Z",
            source: "upload",
            original_name: "paper.pdf",
            failure_reason: null,
          }),
        );
        return;
      }
      response.end(JSON.stringify({ created: 1, skipped: 0, merged: 0, rejected: [] }));
    });
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  const mockPort = server.address().port;
  const apiBase = `http://127.0.0.1:${mockPort}`;

  const pageErrors = [];
  const watchPage = (page) => {
    page.on("pageerror", (error) => pageErrors.push(String(error)));
    return page;
  };

  const userDataDir = mkdtempSync(join(tmpdir(), "vp-clipper-smoke-"));
  let context;
  try {
    context = await chromium.launchPersistentContext(userDataDir, {
      headless: false,
      viewport: { width: 1280, height: 900 },
      args: [`--disable-extensions-except=${extensionRoot}`, `--load-extension=${extensionRoot}`],
    });

    // fixture 页面路由：真实域名 + 本地 HTML，content_scripts 才会注入
    await context.route("https://kns.cnki.net/**", (route) =>
      route.fulfill({ status: 200, contentType: "text/html; charset=utf-8", body: CNKI_HTML }),
    );
    await context.route("https://qikan.cqvip.com/**", (route) =>
      route.fulfill({ status: 200, contentType: "text/html; charset=utf-8", body: CQVIP_HTML }),
    );
    await context.route("https://med.wanfangdata.com.cn/**", (route) =>
      route.fulfill({
        status: 200,
        contentType: "text/html; charset=utf-8",
        body: OPEN_ACCESS_HTML,
      }),
    );
    await context.route("https://search.example.edu.cn/**", (route) =>
      route.fulfill({
        status: 200,
        contentType: "text/html; charset=utf-8",
        body: CUSTOM_HTML,
      }),
    );
    await context.route("https://kns.cnki.net/kns8s/**", (route) =>
      route.fulfill({
        status: 200,
        contentType: "text/html; charset=utf-8",
        body: LIST_HTML,
      }),
    );
    // 具体 URL 的路由要在泛域名路由之后注册（Playwright 后注册者优先匹配）
    await context.route(CNKI_DETAIL_URL, (route) =>
      route.fulfill({
        status: 200,
        contentType: "text/html; charset=utf-8",
        body: CNKI_DETAIL_HTML,
      }),
    );
    await context.route(PROXY_URL, (route) =>
      route.fulfill({
        status: 200,
        contentType: "text/html; charset=utf-8",
        body: PROXY_HTML,
      }),
    );
    // v1.3.0：知网检索结果列表页（普通域名 + WebVPN 代理域名）。
    // 具体 URL 路由在 `kns.cnki.net/kns8s/**` 泛路由之后注册，按 Playwright「后注册者优先」覆盖它。
    await context.route(BATCH_URL, (route) =>
      route.fulfill({
        status: 200,
        contentType: "text/html; charset=utf-8",
        body: BATCH_HTML,
      }),
    );
    await context.route(BATCH_PROXY_URL, (route) =>
      route.fulfill({
        status: 200,
        contentType: "text/html; charset=utf-8",
        body: BATCH_HTML,
      }),
    );

    // ---- 1. 扩展加载 ----
    let serviceWorker = context.serviceWorkers()[0];
    if (!serviceWorker) {
      serviceWorker = await withTimeout(
        context.waitForEvent("serviceworker"),
        15000,
        "serviceworker",
      );
    }
    const extensionId = new URL(serviceWorker.url()).host;
    check("extension service worker loaded", Boolean(extensionId), extensionId);

    // ---- 2. 知网 meta 路径提取 ----
    const cnkiPage = watchPage(await context.newPage());
    await cnkiPage.goto(CNKI_URL, { waitUntil: "load" });
    await cnkiPage.bringToFront();
    const cnkiTabId = await activeTabId(serviceWorker);
    check("cnki fixture tab visible to extension", Boolean(cnkiTabId), String(cnkiTabId));

    const cnkiResult = await sendExtract(serviceWorker, cnkiTabId);
    check("cnki extract ok", cnkiResult?.ok === true, JSON.stringify(cnkiResult?.error));
    const cnkiItem = cnkiResult?.item || {};
    check(
      "cnki title from meta",
      cnkiItem.title === "检索增强生成在软件工程中的应用综述（扩展冒烟）",
      cnkiItem.title,
    );
    check("cnki doi normalized", cnkiItem.doi === "10.13328/j.cnki.jos.009999", cnkiItem.doi);
    check("cnki authors count", (cnkiItem.author || []).length === 2, JSON.stringify(cnkiItem.author));
    check(
      "cnki abstract captured",
      typeof cnkiItem.abstract === "string" &&
        cnkiItem.abstract.includes("扩展冒烟摘要") &&
        cnkiItem.abstract.length <= 4000,
      cnkiItem.abstract?.slice(0, 30),
    );
    check("cnki journal", cnkiItem.container_title === "软件学报", cnkiItem.container_title);
    check("cnki year", cnkiItem.issued_year === 2026, cnkiItem.issued_year);
    check(
      "cnki source flags",
      cnkiResult?.source?.has_doi === true &&
        cnkiResult?.source?.has_abstract === true &&
        cnkiResult?.source?.abstract_only === true,
      JSON.stringify(cnkiResult?.source),
    );
    check(
      "cnki meta page has no extracted body",
      cnkiResult?.source?.extracted_text === undefined,
      JSON.stringify(cnkiResult?.source?.extracted_text),
    );

    // ---- 3. 维普 DOM 兜底路径提取 ----
    const cqvipPage = watchPage(await context.newPage());
    await cqvipPage.goto(CQVIP_URL, { waitUntil: "load" });
    await cqvipPage.bringToFront();
    const cqvipTabId = await activeTabId(serviceWorker);
    check("cqvip fixture tab visible", Boolean(cqvipTabId), String(cqvipTabId));
    const cqvipResult = await sendExtract(serviceWorker, cqvipTabId);
    check("cqvip extract ok", cqvipResult?.ok === true, JSON.stringify(cqvipResult?.error));
    const cqvipItem = cqvipResult?.item || {};
    check(
      "cqvip title from dom",
      cqvipItem.title === "基于大模型的代码缺陷修复方法研究",
      cqvipItem.title,
    );
    check("cqvip authors from dom", (cqvipItem.author || []).length === 2, JSON.stringify(cqvipItem.author));
    check("cqvip doi from dom", cqvipItem.doi === "10.3778/j.issn.1002-8331.2509-0001", cqvipItem.doi);
    check(
      "cqvip abstract from dom",
      typeof cqvipItem.abstract === "string" && cqvipItem.abstract.includes("维普 DOM 兜底摘要"),
      cqvipItem.abstract?.slice(0, 20),
    );

    // ---- 4. 开放 HTML 正文页：无 citation_* 也能提题录 + 提取正文 ----
    const openPage = watchPage(await context.newPage());
    await openPage.goto(OPEN_ACCESS_URL, { waitUntil: "load" });
    await openPage.bringToFront();
    const openTabId = await activeTabId(serviceWorker);
    check("open access fixture tab visible", Boolean(openTabId), String(openTabId));
    const openResult = await sendExtract(serviceWorker, openTabId);
    check("open access extract ok", openResult?.ok === true, JSON.stringify(openResult?.error));
    const openItem = openResult?.item || {};
    check("open access title from h1", openItem.title === OPEN_ACCESS_TITLE, openItem.title);
    check("open access url kept", openItem.url === OPEN_ACCESS_URL, openItem.url);
    const openText = openResult?.source?.extracted_text;
    check(
      "open access body extracted",
      typeof openText === "string" &&
        openText.includes("正文标记BETA") &&
        openText.length <= 20000 &&
        openText.length >= 200,
      typeof openText === "string" ? `${openText.length} chars` : String(openText),
    );
    check(
      "open access abstract_only false",
      openResult?.source?.abstract_only === false,
      JSON.stringify(openResult?.source?.abstract_only),
    );

    // ---- 5. popup 页面与控件 ----
    const extPage = watchPage(await context.newPage());
    await extPage.goto(`chrome-extension://${extensionId}/popup.html`);
    check(
      "popup page renders controls",
      (await extPage.locator("#extract").count()) === 1 &&
        (await extPage.locator("#save").count()) === 1 &&
        (await extPage.locator("#upload-pdf").count()) === 1 &&
        (await extPage.locator("#api-base").count()) === 1 &&
        (await extPage.locator("#attach-pdf").count()) === 1 &&
        (await extPage.locator("#badge-fulltext").count()) === 1,
    );

    // ---- 6. background.js 保存路径：X-API-Key + 只发题录（v1.2.3 与 PDF 解耦） ----
    const saveResult = await extPage.evaluate(
      async ({ item, base }) =>
        chrome.runtime.sendMessage({
          type: "VERIPAPER_SAVE",
          item,
          apiBase: base,
          apiKey: "maa_smoke_test",
        }),
      { item: cnkiItem, base: apiBase },
    );
    check("background save ok", saveResult?.ok === true, JSON.stringify(saveResult));
    check("background save status 201", saveResult?.status === 201, String(saveResult?.status));
    check(
      "background save created count",
      saveResult?.body?.created === 1,
      JSON.stringify(saveResult?.body),
    );
    check(
      "background save does not upload any document",
      capturesOf(captured, DOCUMENTS_PATH).length === 0,
      String(capturesOf(captured, DOCUMENTS_PATH).length),
    );
    check(
      "mock server received X-API-Key",
      capturesOf(captured, LIBRARY_PATH).length === 1 &&
        capturesOf(captured, LIBRARY_PATH)[0].headers["x-api-key"] === "maa_smoke_test",
      JSON.stringify(capturesOf(captured, LIBRARY_PATH)[0]?.headers?.["x-api-key"]),
    );
    const posted = capturesOf(captured, LIBRARY_PATH)[0]?.body?.items?.[0] || {};
    check(
      "posted payload keeps abstract and doi",
      posted.title === cnkiItem.title &&
        posted.doi === cnkiItem.doi &&
        typeof posted.abstract === "string" &&
        posted.abstract.includes("扩展冒烟摘要"),
      JSON.stringify({ title: posted.title, doi: posted.doi, abstract: Boolean(posted.abstract) }),
    );
    check(
      "mock server rejected path not used",
      captured.every((entry) => entry.headers["x-api-key"] === "maa_smoke_test"),
    );

    // ---- 7. 失败路径：无 API Key 时 mock 返回 401，扩展应回传 status 401 ----
    const unauthorized = await extPage.evaluate(
      async ({ item, base }) =>
        chrome.runtime.sendMessage({
          type: "VERIPAPER_SAVE",
          item,
          apiBase: base,
          apiKey: "maa_wrong_key",
        }),
      { item: cnkiItem, base: apiBase },
    );
    check(
      "unauthorized save surfaces 401",
      unauthorized?.ok === false && unauthorized?.status === 401,
      JSON.stringify(unauthorized),
    );

    // ---- 8. background.js 上传 PDF：独立入口，只发 multipart 并带 ref_id ----
    const documentCapturesBefore = capturesOf(captured, DOCUMENTS_PATH).length;
    const libraryCapturesBeforeUpload = capturesOf(captured, LIBRARY_PATH).length;
    const uploadResult = await extPage.evaluate(
      async ({ item, base, attachment }) =>
        chrome.runtime.sendMessage({
          type: "VERIPAPER_UPLOAD_PDF",
          item,
          apiBase: base,
          apiKey: "maa_smoke_test",
          attachment,
        }),
      {
        item: cnkiItem,
        base: apiBase,
        attachment: {
          name: "paper.pdf",
          type: "application/pdf",
          dataUrl: `data:application/pdf;base64,${FAKE_PDF.toString("base64")}`,
        },
      },
    );
    check(
      "background upload pdf ok",
      uploadResult?.ok === true && uploadResult?.status === 201,
      JSON.stringify({ ok: uploadResult?.ok, status: uploadResult?.status, body: uploadResult?.body }),
    );
    check(
      "background upload pdf refId matches item id",
      uploadResult?.refId === cnkiItem.id,
      String(uploadResult?.refId),
    );
    check(
      "background upload pdf does not save library",
      capturesOf(captured, LIBRARY_PATH).length === libraryCapturesBeforeUpload,
      String(capturesOf(captured, LIBRARY_PATH).length - libraryCapturesBeforeUpload),
    );
    check(
      "background upload pdf response ready",
      uploadResult?.body?.index_status === "ready",
      JSON.stringify(uploadResult?.body),
    );
    const backgroundDoc =
      capturesOf(captured, DOCUMENTS_PATH)[documentCapturesBefore] || {};
    check(
      "document multipart includes ref_id and file",
      typeof backgroundDoc.raw === "string" &&
        backgroundDoc.raw.includes('name="ref_id"') &&
        backgroundDoc.raw.includes('name="file"; filename="paper.pdf"'),
      backgroundDoc.raw?.slice(0, 260),
    );
    check(
      "document multipart ref_id matches item id",
      typeof backgroundDoc.raw === "string" && backgroundDoc.raw.includes(cnkiItem.id),
      cnkiItem.id,
    );
    check(
      "document multipart carries title and pdf mime",
      typeof backgroundDoc.raw === "string" &&
        backgroundDoc.raw.includes('name="title"') &&
        backgroundDoc.raw.includes("application/pdf"),
    );
    check(
      "document request keeps X-API-Key",
      backgroundDoc.headers?.["x-api-key"] === "maa_smoke_test",
      JSON.stringify(backgroundDoc.headers?.["x-api-key"]),
    );
    check(
      "document request lets browser build multipart boundary",
      typeof backgroundDoc.headers?.["content-type"] === "string" &&
        backgroundDoc.headers["content-type"].startsWith("multipart/form-data; boundary="),
      backgroundDoc.headers?.["content-type"],
    );

    // ---- 9. popup：「上传 PDF 到知识库」是独立动作（不触发题录保存） ----
    await extPage.evaluate(
      async ({ base, key }) => {
        await chrome.storage.local.set({
          veripaper_clipper_settings: { apiBase: base, apiKey: key },
        });
      },
      { base: apiBase, key: "maa_smoke_test" },
    );
    await extPage.evaluate(async () => {
      await loadSettings();
    });
    const seeded = await extPage.evaluate((item) => {
      window.current = item;
      document.getElementById("preview").classList.add("visible");
      document.getElementById("preview-title").textContent = item.title || "（无题名）";
      document.getElementById("save").disabled = false;
      return Boolean(window.current);
    }, cnkiItem);
    check("popup state seeded from extract result", seeded === true);

    const libraryBeforeUi = capturesOf(captured, LIBRARY_PATH).length;
    const documentsBeforeUi = capturesOf(captured, DOCUMENTS_PATH).length;
    await extPage.bringToFront();
    await extPage.setInputFiles("#attach-pdf", {
      name: "paper.pdf",
      mimeType: "application/pdf",
      buffer: FAKE_PDF,
    });
    const attachInfo = await extPage.locator("#attach-info").textContent();
    check(
      "popup shows selected pdf",
      typeof attachInfo === "string" && attachInfo.includes("paper.pdf"),
      attachInfo,
    );
    const uploadEnabled = await extPage.evaluate(
      () => !document.getElementById("upload-pdf").disabled,
    );
    check(
      "popup enables upload button when pdf selected",
      uploadEnabled === true,
      String(uploadEnabled),
    );

    await extPage.click("#upload-pdf");
    await extPage.waitForFunction(
      () => /PDF 已上传到知识库/.test(document.getElementById("status").textContent || ""),
      null,
      { timeout: 20000 },
    );
    const statusAfterUpload = await extPage.locator("#status").textContent();
    check(
      "popup upload result shows chunks and association",
      /3 个分块/.test(statusAfterUpload || "") &&
        /已关联到这条题录/.test(statusAfterUpload || ""),
      statusAfterUpload,
    );
    check(
      "popup upload does not save record",
      capturesOf(captured, LIBRARY_PATH).length === libraryBeforeUi,
      String(capturesOf(captured, LIBRARY_PATH).length - libraryBeforeUi),
    );
    check(
      "popup upload posted document once",
      capturesOf(captured, DOCUMENTS_PATH).length === documentsBeforeUi + 1,
      String(capturesOf(captured, DOCUMENTS_PATH).length - documentsBeforeUi),
    );
    const uiDoc = capturesOf(captured, DOCUMENTS_PATH)[documentsBeforeUi] || {};
    check(
      "popup document multipart has ref_id + pdf",
      typeof uiDoc.raw === "string" &&
        uiDoc.raw.includes('name="ref_id"') &&
        uiDoc.raw.includes(cnkiItem.id) &&
        uiDoc.raw.includes('name="file"; filename="paper.pdf"'),
      cnkiItem.id,
    );
    const clearedAfterUpload = await extPage.evaluate(() => ({
      info: document.getElementById("attach-info").textContent || "",
      uploadDisabled: document.getElementById("upload-pdf").disabled,
    }));
    check(
      "popup clears attachment after upload",
      clearedAfterUpload.info === "" && clearedAfterUpload.uploadDisabled === true,
      JSON.stringify(clearedAfterUpload),
    );

    // ---- 10. popup：「保存到引用库」只保存题录（不选 / 选了 PDF 都不上传文件） ----
    await extPage.setInputFiles("#attach-pdf", []);
    const documentsBeforeNoPdf = capturesOf(captured, DOCUMENTS_PATH).length;
    const libraryBeforeNoPdf = capturesOf(captured, LIBRARY_PATH).length;
    await extPage.click("#save");
    await extPage.waitForFunction(
      () => /^已保存题录：新增 \d+ 条/.test(document.getElementById("status").textContent || ""),
      null,
      { timeout: 20000 },
    );
    const statusNoPdf = await extPage.locator("#status").textContent();
    check(
      "popup save only reports record counts",
      /已保存题录：新增 1 条，已存在 0 条/.test(statusNoPdf || "") &&
        !/PDF 已上传/.test(statusNoPdf || ""),
      statusNoPdf,
    );
    check(
      "popup save posts library once and no document",
      capturesOf(captured, LIBRARY_PATH).length === libraryBeforeNoPdf + 1 &&
        capturesOf(captured, DOCUMENTS_PATH).length === documentsBeforeNoPdf,
      JSON.stringify({
        library: capturesOf(captured, LIBRARY_PATH).length - libraryBeforeNoPdf,
        documents: capturesOf(captured, DOCUMENTS_PATH).length - documentsBeforeNoPdf,
      }),
    );

    // ---- 11. popup：选 .caj 时提示先转 PDF，且不把 .caj 当附件保存 ----
    await extPage.setInputFiles("#attach-pdf", {
      name: "论文.caj",
      mimeType: "application/octet-stream",
      buffer: Buffer.from("CAJ-FIXTURE", "utf8"),
    });
    await extPage.waitForFunction(
      () => /\.caj/.test(document.getElementById("status").textContent || ""),
      null,
      { timeout: 5000 },
    );
    const statusCaj = await extPage.locator("#status").textContent();
    check(
      "caj selection prompts convert to pdf",
      /\.caj/.test(statusCaj || "") && /转成 PDF|转 PDF/.test(statusCaj || ""),
      statusCaj,
    );
    const uploadAfterCaj = await extPage.evaluate(
      () => document.getElementById("upload-pdf").disabled,
    );
    check(
      "caj keeps upload button disabled",
      uploadAfterCaj === true,
      String(uploadAfterCaj),
    );
    await extPage.setInputFiles("#attach-pdf", []);

    // ---- 12. 自定义站点：内容脚本不自动注入，popup 借 activeTab 按需注入后提取 ----
    const customPage = watchPage(await context.newPage());
    await customPage.goto(CUSTOM_URL, { waitUntil: "load" });
    await customPage.bringToFront();
    const autoInjected = await customPage.evaluate(
      () => Boolean(globalThis.__veripaperClipperInjected),
    );
    check("custom site not auto-injected", autoInjected === false, String(autoInjected));

    const popupForCustom = watchPage(await context.newPage());
    await popupForCustom.goto(`chrome-extension://${extensionId}/popup.html`, {
      waitUntil: "load",
    });
    const stubbed = await popupForCustom.evaluate(async () => {
      window.__fallbackProbe = { injected: null, attempts: 0 };
      window.__customTab = {
        id: 4242,
        url: "https://search.example.edu.cn/article/detail?id=custom-smoke",
      };
      chrome.tabs.query = async () => [window.__customTab];
      let firstAttempt = true;
      chrome.tabs.sendMessage = async () => {
        window.__fallbackProbe.attempts += 1;
        if (firstAttempt) {
          firstAttempt = false;
          throw new Error("Could not establish connection. Receiving end does not exist.");
        }
        return {
          ok: true,
          item: {
            id: "doi:10.5678/custom.smoke.2026",
            type: "article",
            title: "自定义站点文献（剪藏冒烟）",
            author: [{ family: "周七" }],
            url: "https://search.example.edu.cn/article/detail?id=custom-smoke",
            language: "zh-CN",
            doi: "10.5678/custom.smoke.2026",
          },
          source: {
            host: "search.example.edu.cn",
            url: "https://search.example.edu.cn/article/detail?id=custom-smoke",
            has_doi: true,
            has_abstract: false,
            abstract_only: true,
          },
        };
      };
      chrome.scripting.executeScript = async (args) => {
        window.__fallbackProbe.injected = args;
        return [{ result: null }];
      };
      return true;
    });
    check("custom site popup api stubs installed", stubbed === true);
    await popupForCustom.click("#extract");
    await popupForCustom.waitForFunction(
      () => /已提取题录/.test(document.getElementById("status").textContent || ""),
      null,
      { timeout: 10000 },
    );
    const fallbackResult = await popupForCustom.evaluate(async () => {
      // popup 加载时真实活动页是扩展页本身，这里用桩标签页再渲染一次站点提示，
      // 验证「自定义网页」识别逻辑（renderSiteInfo 是 popup.js 的顶层函数）。
      await renderSiteInfo(window.__customTab);
      return {
        injected: window.__fallbackProbe.injected,
        attempts: window.__fallbackProbe.attempts,
        title: document.getElementById("preview-title").textContent,
        siteInfo: document.getElementById("site-info").textContent,
        previewVisible: document.getElementById("preview").classList.contains("visible"),
      };
    });
    check(
      "custom site injects content script via activeTab",
      fallbackResult.injected?.target?.tabId === 4242 &&
        (fallbackResult.injected?.files || []).includes("content.js"),
      JSON.stringify(fallbackResult.injected),
    );
    check(
      "custom site retries extract after injection",
      fallbackResult.attempts === 2,
      String(fallbackResult.attempts),
    );
    check(
      "custom site preview shows extracted title",
      fallbackResult.previewVisible === true &&
        fallbackResult.title === "自定义站点文献（剪藏冒烟）",
      String(fallbackResult.title),
    );
    check(
      "custom site hint marks custom webpage",
      /自定义网页/.test(fallbackResult.siteInfo || "") &&
        /search\.example\.edu\.cn/.test(fallbackResult.siteInfo || ""),
      String(fallbackResult.siteInfo),
    );
    await popupForCustom.close();

    // ---- 13. 列表页护栏：通用文案不当题名，popup 明确拒绝保存 ----
    const listPage = watchPage(await context.newPage());
    await listPage.goto(LIST_URL, { waitUntil: "load" });
    await listPage.bringToFront();
    const listTabId = await activeTabId(serviceWorker);
    const listResult = await sendExtract(serviceWorker, listTabId);
    check("list page extract ok", listResult?.ok === true, JSON.stringify(listResult?.error));
    check(
      "list page generic title filtered",
      !/使用帮助/.test(listResult?.item?.title || ""),
      String(listResult?.item?.title),
    );
    check(
      "list page marked not detail",
      listResult?.source?.likely_detail === false &&
        (listResult?.source?.warnings || []).includes("not_detail_page"),
      JSON.stringify({ likely: listResult?.source?.likely_detail, warnings: listResult?.source?.warnings }),
    );

    const popupForList = watchPage(await context.newPage());
    await popupForList.goto(`chrome-extension://${extensionId}/popup.html`, { waitUntil: "load" });
    await popupForList.evaluate(async (result) => {
      chrome.tabs.query = async () => [{ id: 5252, url: "https://kns.cnki.net/kns8s/defaultresult/index" }];
      chrome.tabs.sendMessage = async () => result;
    }, listResult);
    await popupForList.click("#extract");
    await popupForList.waitForFunction(
      () => /不是文献详情页/.test(document.getElementById("status").textContent || ""),
      null,
      { timeout: 10000 },
    );
    const listGuard = await popupForList.evaluate(() => ({
      status: document.getElementById("status").textContent,
      saveDisabled: document.getElementById("save").disabled,
    }));
    check(
      "popup blocks saving list page",
      /不是文献详情页/.test(listGuard.status || "") && listGuard.saveDisabled === true,
      JSON.stringify(listGuard),
    );
    await popupForList.close();

    // ---- 14. 知网 kcms2 真实详情页形状（无 citation_* meta）----
    const detailPage = watchPage(await context.newPage());
    await detailPage.goto(CNKI_DETAIL_URL, { waitUntil: "load" });
    await detailPage.bringToFront();
    const detailTabId = await activeTabId(serviceWorker);
    const detailResult = await sendExtract(serviceWorker, detailTabId);
    check("kcms2 detail extract ok", detailResult?.ok === true, JSON.stringify(detailResult?.error));
    check(
      "kcms2 title ignores login h1",
      detailResult?.item?.title === "基于大语言模型的大型科研项目智能监督与预审方法",
      String(detailResult?.item?.title),
    );
    const detailFamilies = (detailResult?.item?.author || []).map((a) => a.family);
    check(
      "kcms2 authors cleaned",
      detailFamilies.length === 3 &&
        detailFamilies.includes("李康慧") &&
        detailFamilies.includes("汝楠") &&
        detailFamilies.includes("王忠静"),
      JSON.stringify(detailFamilies),
    );
    check(
      "kcms2 abstract extracted",
      /大型科研项目验收中/.test(detailResult?.item?.abstract || ""),
      (detailResult?.item?.abstract || "").slice(0, 40),
    );
    check(
      "kcms2 detail accepted as detail page",
      detailResult?.source?.likely_detail === true &&
        !(detailResult?.source?.warnings || []).includes("not_detail_page"),
      JSON.stringify(detailResult?.source?.warnings),
    );
    await detailPage.close();

    // ---- 15. 校园网代理页：把「选文说明:」等标签当题名的防回归 ----
    // 代理站域名不在 content_scripts.matches 里，真实环境由 popup 用 activeTab 注入；
    // 这里直接在 fixture 页面里注入 content.js 并驱动它注册的消息监听，验证提取结果本身。
    const proxyPage = watchPage(await context.newPage());
    await proxyPage.addInitScript(() => {
      const runtimeStub = {
        onMessage: {
          addListener: (fn) => {
            window.__vpListener = fn;
          },
        },
      };
      try {
        Object.defineProperty(window, "chrome", {
          configurable: true,
          value: { runtime: runtimeStub },
        });
      } catch {
        window.chrome = { runtime: runtimeStub };
      }
    });
    await proxyPage.goto(PROXY_URL, { waitUntil: "load" });
    await proxyPage.addScriptTag({
      content: readFileSync(join(extensionRoot, "content.js"), "utf8"),
    });
    const proxyResult = await proxyPage.evaluate(
      () =>
        new Promise((resolvePromise) => {
          if (typeof window.__vpListener !== "function") {
            resolvePromise({ ok: false, error: "content script listener not registered" });
            return;
          }
          window.__vpListener({ type: "VERIPAPER_EXTRACT" }, {}, resolvePromise);
        }),
    );
    check("proxy page extract ok", proxyResult?.ok === true, JSON.stringify(proxyResult?.error));
    check(
      "proxy generic label not used as title",
      !/选文说明/.test(proxyResult?.item?.title || ""),
      String(proxyResult?.item?.title),
    );
    check(
      "proxy page marked not detail",
      proxyResult?.source?.title_ok === false &&
        proxyResult?.source?.likely_detail === false &&
        (proxyResult?.source?.warnings || []).includes("not_detail_page"),
      JSON.stringify({
        title_ok: proxyResult?.source?.title_ok,
        likely: proxyResult?.source?.likely_detail,
        warnings: proxyResult?.source?.warnings,
      }),
    );

    const popupForProxy = watchPage(await context.newPage());
    await popupForProxy.goto(`chrome-extension://${extensionId}/popup.html`, { waitUntil: "load" });
    await popupForProxy.evaluate(async (result) => {
      chrome.tabs.query = async () => [
        {
          id: 6363,
          url: "https://kns-cnki-net-443.wvpn.sjlib.cn/kcms2/article/abstract?v=proxy-smoke",
        },
      ];
      chrome.tabs.sendMessage = async () => result;
    }, proxyResult);
    await popupForProxy.click("#extract");
    await popupForProxy.waitForFunction(
      () => /不是文献详情页/.test(document.getElementById("status").textContent || ""),
      null,
      { timeout: 10000 },
    );
    const proxyGuard = await popupForProxy.evaluate(() => ({
      status: document.getElementById("status").textContent,
      saveDisabled: document.getElementById("save").disabled,
    }));
    check(
      "popup blocks proxy page save",
      /不是文献详情页/.test(proxyGuard.status || "") && proxyGuard.saveDisabled === true,
      JSON.stringify(proxyGuard),
    );
    await popupForProxy.close();
    await proxyPage.close();

    // ---- 16. 知网检索结果页：勾选行批量提取（v1.3.0，含 WebVPN 代理域名） ----
    check(
      "single extract keeps mode=single",
      cnkiResult?.mode === "single" &&
        Array.isArray(cnkiResult?.items) &&
        cnkiResult.items.length === 1,
      JSON.stringify({ mode: cnkiResult?.mode, items: cnkiResult?.items?.length }),
    );

    const batchPage = watchPage(await context.newPage());
    await batchPage.goto(BATCH_URL, { waitUntil: "load" });
    await batchPage.bringToFront();
    const batchTabId = await activeTabId(serviceWorker);
    check("batch fixture tab visible", Boolean(batchTabId), String(batchTabId));
    const batchResult = await sendExtract(serviceWorker, batchTabId);
    check("batch extract ok", batchResult?.ok === true, JSON.stringify(batchResult?.error));
    check("batch mode reported", batchResult?.mode === "batch", String(batchResult?.mode));
    const batchItems = Array.isArray(batchResult?.items) ? batchResult.items : [];
    check(
      "batch collects only checked rows",
      batchItems.length === 2,
      JSON.stringify(batchItems.map((item) => item.title)),
    );
    check(
      "batch title from a.fz14",
      batchItems[0]?.title === "大语言模型在软件工程中的应用研究" &&
        batchItems[1]?.title === "检索增强生成综述（批量冒烟）",
      JSON.stringify(batchItems.map((item) => item.title)),
    );
    check(
      "batch url resolved absolute",
      batchItems[0]?.url ===
        "https://kns.cnki.net/kcms2/article/abstract?v=batch-item-1&uniplatform=NZKPT",
      String(batchItems[0]?.url),
    );
    check(
      "batch authors from td.author anchors",
      JSON.stringify(batchItems[0]?.authors) === '["张三","李四"]',
      JSON.stringify(batchItems[0]?.authors),
    );
    check(
      "batch authors split by semicolon",
      JSON.stringify(batchItems[1]?.authors) === '["王五","赵六"]',
      JSON.stringify(batchItems[1]?.authors),
    );
    check(
      "batch journal from td.source",
      batchItems[0]?.journal === "软件学报" && batchItems[1]?.journal === "计算机学报",
      JSON.stringify(batchItems.map((item) => item.journal)),
    );
    check(
      "batch year parsed from td.date",
      batchItems[0]?.year === 2025 && batchItems[1]?.year === 2024,
      JSON.stringify(batchItems.map((item) => item.year)),
    );
    check(
      "batch csl fields assembled",
      typeof batchItems[0]?.id === "string" &&
        batchItems[0].id.length > 0 &&
        batchItems[0]?.type === "article-journal" &&
        batchItems[0]?.language === "zh-CN" &&
        (batchItems[0]?.author || []).length === 2 &&
        batchItems[0]?.container_title === "软件学报" &&
        batchItems[0]?.issued_year === 2025,
      JSON.stringify({
        id: batchItems[0]?.id,
        type: batchItems[0]?.type,
        author: batchItems[0]?.author,
        container_title: batchItems[0]?.container_title,
        issued_year: batchItems[0]?.issued_year,
      }),
    );

    // 16b. WebVPN 代理域名：真实环境由 popup 借 activeTab 注入 content.js，
    // 这里直接注入并驱动它注册的消息监听（沿用第 15 段的做法）。
    const proxyBatchPage = watchPage(await context.newPage());
    await proxyBatchPage.addInitScript(() => {
      const runtimeStub = {
        onMessage: {
          addListener: (fn) => {
            window.__vpListener = fn;
          },
        },
      };
      try {
        Object.defineProperty(window, "chrome", {
          configurable: true,
          value: { runtime: runtimeStub },
        });
      } catch {
        window.chrome = { runtime: runtimeStub };
      }
    });
    await proxyBatchPage.goto(BATCH_PROXY_URL, { waitUntil: "load" });
    await proxyBatchPage.addScriptTag({
      content: readFileSync(join(extensionRoot, "content.js"), "utf8"),
    });
    const proxyBatchResult = await proxyBatchPage.evaluate(
      () =>
        new Promise((resolvePromise) => {
          if (typeof window.__vpListener !== "function") {
            resolvePromise({ ok: false, error: "content script listener not registered" });
            return;
          }
          window.__vpListener({ type: "VERIPAPER_EXTRACT" }, {}, resolvePromise);
        }),
    );
    check(
      "proxy batch extract ok",
      proxyBatchResult?.ok === true,
      JSON.stringify(proxyBatchResult?.error),
    );
    check(
      "proxy batch mode reported",
      proxyBatchResult?.mode === "batch",
      String(proxyBatchResult?.mode),
    );
    const proxyBatchItems = Array.isArray(proxyBatchResult?.items) ? proxyBatchResult.items : [];
    check(
      "proxy batch items keep proxy host urls",
      proxyBatchItems.length === 2 &&
        proxyBatchItems.every((item) =>
          String(item.url).startsWith("https://kns-cnki-net-443.wvpn.sjlib.cn/"),
        ),
      JSON.stringify(proxyBatchItems.map((item) => item.url)),
    );
    await batchPage.close();
    await proxyBatchPage.close();

    // ---- 17. popup 任务清单模式：批量结果 → 一键加入任务待下载清单（v1.3.0） ----
    const popupForTask = watchPage(await context.newPage());
    await popupForTask.goto(`chrome-extension://${extensionId}/popup.html`, { waitUntil: "load" });
    await popupForTask.evaluate(
      async ({ result, base, key, taskId }) => {
        chrome.tabs.query = async () => [
          { id: 7373, url: "https://kns.cnki.net/kns8s/defaultresult/index?kw=batch-smoke" },
        ];
        chrome.tabs.sendMessage = async () => result;
        await chrome.storage.local.set({
          veripaper_clipper_settings: { apiBase: base, apiKey: key },
          veripaper_clipper_target: "task",
          veripaper_clipper_task_id: taskId,
        });
        // 让 popup 加载时的初始 loadSettings / loadTargetSettings 先落地，
        // 再按「记忆值」重放一次，避免两者竞态。
        await new Promise((resolvePromise) => setTimeout(resolvePromise, 150));
        await loadSettings();
        await loadTargetSettings();
      },
      { result: batchResult, base: apiBase, key: "maa_smoke_test", taskId: CORPUS_TASK_ID },
    );
    check(
      "popup v1.3.0 target controls render",
      (await popupForTask.locator("#target-library").count()) === 1 &&
        (await popupForTask.locator("#target-task").count()) === 1 &&
        (await popupForTask.locator("#task-id").count()) === 1,
    );
    const rememberedTask = await popupForTask.evaluate(() => ({
      target: document.getElementById("target-task").checked,
      taskId: document.getElementById("task-id").value,
      taskRowHidden: document.getElementById("task-row").hidden,
      saveText: document.getElementById("save").textContent,
    }));
    check(
      "popup remembers task target and id from storage",
      rememberedTask.target === true &&
        rememberedTask.taskId === "task-smoke-123" &&
        rememberedTask.taskRowHidden === false &&
        /一键加入任务待下载清单/.test(rememberedTask.saveText || ""),
      JSON.stringify(rememberedTask),
    );

    await popupForTask.bringToFront();
    await popupForTask.click("#extract");
    await popupForTask.waitForFunction(
      () => /已提取 2 篇/.test(document.getElementById("status").textContent || ""),
      null,
      { timeout: 10000 },
    );
    const taskExtractState = await popupForTask.evaluate(() => ({
      status: document.getElementById("status").textContent,
      saveText: document.getElementById("save").textContent,
      saveDisabled: document.getElementById("save").disabled,
      attachHidden: document.getElementById("attach").hidden,
      taskRowHidden: document.getElementById("task-row").hidden,
    }));
    check(
      "popup task mode shows extracted count",
      /已提取 2 篇/.test(taskExtractState.status || ""),
      taskExtractState.status,
    );
    check(
      "popup task mode button wording",
      /加入任务/.test(taskExtractState.saveText || ""),
      taskExtractState.saveText,
    );
    check(
      "popup task mode hides pdf area",
      taskExtractState.attachHidden === true && taskExtractState.saveDisabled === false,
      JSON.stringify(taskExtractState),
    );

    const corpusCapturesBefore = capturesOf(captured, CORPUS_ITEMS_PATH).length;
    await popupForTask.click("#save");
    await popupForTask.waitForFunction(
      () => /已加入任务待下载清单/.test(document.getElementById("status").textContent || ""),
      null,
      { timeout: 20000 },
    );
    const taskStatus = await popupForTask.locator("#status").textContent();
    check(
      "popup task success message shows total",
      /共 2 篇/.test(taskStatus || "") && /待传 PDF 2 篇/.test(taskStatus || ""),
      taskStatus,
    );
    const corpusCaptures = capturesOf(captured, CORPUS_ITEMS_PATH);
    const corpusCapture = corpusCaptures[corpusCapturesBefore] || {};
    check(
      "popup task posts to task corpus path",
      corpusCaptures.length === corpusCapturesBefore + 1 &&
        corpusCapture.path === "/api/v1/tasks/task-smoke-123/corpus/items",
      corpusCapture.path,
    );
    check(
      "corpus request keeps X-API-Key",
      corpusCapture.headers?.["x-api-key"] === "maa_smoke_test",
      JSON.stringify(corpusCapture.headers?.["x-api-key"]),
    );
    check(
      "corpus body carries two whitelisted items",
      Array.isArray(corpusCapture.body?.items) &&
        corpusCapture.body.items.length === 2 &&
        corpusCapture.body.items[0].title === "大语言模型在软件工程中的应用研究" &&
        JSON.stringify(corpusCapture.body.items[0].authors) === '["张三","李四"]' &&
        corpusCapture.body.items[0].year === 2025 &&
        corpusCapture.body.items[0].journal === "软件学报" &&
        !("author" in corpusCapture.body.items[0]) &&
        !("id" in corpusCapture.body.items[0]),
      JSON.stringify(corpusCapture.body?.items),
    );

    // 切回「个人引用库」：批量结果禁用保存（不产生 corpus 请求），单篇仍只 POST 引用库。
    await popupForTask.evaluate(
      () =>
        new Promise((resolvePromise) => {
          document.getElementById("target-library").click();
          setTimeout(resolvePromise, 150);
        }),
    );
    const libraryModeBatch = await popupForTask.evaluate(() => ({
      status: document.getElementById("status").textContent,
      saveDisabled: document.getElementById("save").disabled,
      saveText: document.getElementById("save").textContent,
    }));
    check(
      "popup library mode blocks batch save",
      libraryModeBatch.saveDisabled === true &&
        /批量题录只能发送到/.test(libraryModeBatch.status || ""),
      JSON.stringify(libraryModeBatch),
    );

    const corpusBeforeLibrary = capturesOf(captured, CORPUS_ITEMS_PATH).length;
    const libraryBeforeLibrary = capturesOf(captured, LIBRARY_PATH).length;
    await popupForTask.evaluate(async (single) => {
      chrome.tabs.sendMessage = async () => single;
    }, cnkiResult);
    await popupForTask.click("#extract");
    await popupForTask.waitForFunction(
      () => /已提取题录/.test(document.getElementById("status").textContent || ""),
      null,
      { timeout: 10000 },
    );
    const librarySaveText = await popupForTask.evaluate(
      () => document.getElementById("save").textContent,
    );
    check(
      "popup library mode restores save wording",
      /保存到引用库/.test(librarySaveText || ""),
      librarySaveText,
    );
    await popupForTask.click("#save");
    await popupForTask.waitForFunction(
      () => /已保存题录/.test(document.getElementById("status").textContent || ""),
      null,
      { timeout: 20000 },
    );
    check(
      "popup library mode does not post corpus",
      capturesOf(captured, CORPUS_ITEMS_PATH).length === corpusBeforeLibrary &&
        capturesOf(captured, LIBRARY_PATH).length === libraryBeforeLibrary + 1,
      JSON.stringify({
        corpus: capturesOf(captured, CORPUS_ITEMS_PATH).length - corpusBeforeLibrary,
        library: capturesOf(captured, LIBRARY_PATH).length - libraryBeforeLibrary,
      }),
    );
    await popupForTask.close();

    // 关闭浏览器前核对页面异常
    check("no page errors", pageErrors.length === 0, JSON.stringify(pageErrors));
  } finally {
    if (context) {
      await context.close();
    }
    server.close();
    rmSync(userDataDir, { recursive: true, force: true });
  }

  if (failures.length > 0) {
    console.log(`RESULT=FAIL (${failures.length} failed)`);
    process.exitCode = 1;
    return;
  }
  console.log("RESULT=PASS");
}

main().catch((error) => {
  console.error("RESULT=ERROR", error);
  process.exitCode = 1;
});
