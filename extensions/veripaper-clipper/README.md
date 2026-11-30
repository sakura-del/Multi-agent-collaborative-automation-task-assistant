# VeriPaper Clipper（浏览器剪藏扩展）

把知网（CNKI）/ 维普（CQVIP）/ 万方（Wanfang）**文献详情页**的题录（含摘要）一键保存到
[VeriPaper](https://veripaper.me) 引用库；PDF 全文上传是**独立按钮**，由你决定要不要真的上传
（v1.2.3 起「保存到引用库」只保存题录，不会顺带把文件传上去）。

> Issue #67 Step 2：**零爬虫、100% 合规** —— 只读用户自己打开的页面 DOM 与 `<meta>`，
> 不站内翻页、不批量抓取、不请求第三方接口。保存走用户自己的 API Key（BYOK）。
> 附带的 PDF 是用户**自己下载**的文件，扩展只上传、不代下。

## 支持的页面

- 内置站点（打开即自动识别）：知网 `kns.cnki.net`、维普 `qikan.cqvip.com`、万方 `*.wanfangdata.com.cn`
- **自定义站点**：校园网 / 机构代理（如 `cnki.ccki.top` 这类镜像域名）、第三方数据库、
  开放获取平台等，**任意文献详情页**都可以——点「提取题录」时扩展会借 `activeTab`
  临时权限把读取脚本注入当前标签页，只读取这一页，不申请「所有网站」常驻权限。

## 快速安装（一键加载，推荐）

不需要克隆仓库、不需要找目录，下载打包好的 zip 即可：

1. 下载 [`release/veripaper-clipper-1.2.3.zip`](release/veripaper-clipper-1.2.3.zip)（本仓库内直接下载）
2. 解压到任意固定位置（解压后应看到 `veripaper-clipper-1.2.3/` 目录，里面有 `manifest.json`）
3. Chrome 打开 `chrome://extensions`（Edge 为 `edge://extensions`）
4. 打开右上角「开发者模式」→「加载已解压的扩展程序」→ 选择**解压后的目录**（选到含 `manifest.json` 的那一层）
5. 点扩展图标 →「连接设置」配置 VeriPaper 地址与 API Key（见下）

> zip 打包与维护者更新流程见文末「维护者：打包与冒烟」。
> 也可以不走 zip，直接把 `extensions/veripaper-clipper/` 源码目录当作「已解压的扩展程序」加载（开发调试用）。

## 安装后配置

1. 点扩展图标 →「连接设置」：
   - **VeriPaper 地址**：`https://veripaper.me`（本地开发填 `http://localhost:5173` 等）
   - **API Key**：在 [VeriPaper 设置 · 开放 API](https://veripaper.me/settings/api-keys)
     生成（格式 `maa_...`）。Key 只保存在本机 `chrome.storage.local`，不会上传任何第三方。

## 使用

1. 在**任意**文献详情页（内置站点，或校园网代理/第三方数据库）打开扩展
   - 弹窗会显示「已识别内置站点」或「自定义网页：<域名>（点提取时临时注入读取）」；
2. 点「提取当前页题录」→ 预览题名 / 期刊 / 年份，并显示「含摘要」「DOI」「含正文」标记
   - 列表页 / 首页没有题录结构，需要在文献**详情页**操作；
3. 点「保存到引用库（仅题录）」→ 只保存题录，**不会**上传任何文件；提示「已保存题录：新增 N 条 / 已存在 N 条」；
4. （可选）想同时入库全文：在官网点「PDF 下载」，回到扩展选择该 PDF，再点**「上传 PDF 到知识库」** →
   提示「PDF 已上传到知识库，N 个分块，已关联到这条题录」；
   - 两个按钮互相独立：只存题录不传文件、只传文件不存题录都可以；
   - 先提取/保存题录再上传 PDF 时，扩展会自动带上 `ref_id` 关联到这条题录；
5. 回到 VeriPaper「导入文献」页或「引用库」页即可看到条目；全文关联后可在「知识库」页看到对应文档，
   创建任务时勾选「我的引用库」即可让综述引用全文分片

## 自定义站点 / 校园网代理（v1.2.0）

不需要任何配置，也不需要在设置里填域名：

1. 在任意文献详情页点扩展图标 →「提取当前页题录」；
2. 若该域名不在内置站点里，popup 会用 `activeTab` 临时权限
   `chrome.scripting.executeScript({ files: ["content.js"] })` 注入一次读取脚本，然后再提取；
3. 注入是**一次性、仅当前标签页、仅在你点击扩展按钮时**发生（Chrome 的 `activeTab` 语义），
   关闭页面即失效；manifest 没有新增「读取所有网站」常驻权限。

注意：扩展只读取你当前打开的页面（零爬虫红线不变）；列表页/检索结果页无法提取，
请先点进某篇文献的详情页。

## 列表页 / 代理页质量护栏（v1.2.1，v1.2.3 增强）

在检索结果列表页或校园网代理站直接点提取时，扩展不再把侧栏 / 标签文案当成题名保存：

- 题名候选会先过滤通用站点文案（使用帮助 / 检索结果 / 中国知网 / **选文说明:** 等），
  并剥离「_知网」「_中国知网」「附视频」等站点后缀；**以冒号结尾的标签文案一律视为通用**；
- 没有作者 / DOI / 期刊等详情页特征、且题名候选都不可用时，弹窗提示
  「这看起来不是文献详情页」或「没读到可用题名」并**禁用保存**；
- 需要保存时请先在检索结果里点开某篇文献的详情页。

## 知网 kcms2 详情页适配（v1.2.2）

知网新版详情页（`kns.cnki.net/kcms2/article/abstract`）**没有 `citation_*` meta**，
标题和作者都在页面 DOM 里，已针对性适配：

- 跳过页面里的「自动登录」隐藏标题，取最长且非通用文案的 `h1`（并剥离「附视频」）；
- 作者读取 `h3.author`，自动清洗姓名后粘的作者机构序号与末尾邮箱
  （如「李康慧1 汝楠2,3 王忠静1,2zj.wang@…」→ 李康慧 / 汝楠 / 王忠静）；
- 摘要读取 `.abstract-text`；年份可从「网络首发时间 / 在线公开时间」兜底。

## 题录保存与 PDF 全文上传（两个独立按钮，v1.2.3）

弹窗里是两个互不影响的动作，由你决定要不要真的上传文件：

| 动作 | 按钮 | 请求 | 说明 |
| --- | --- | --- | --- |
| 只存题录 | 「保存到引用库（仅题录）」 | `POST /api/v1/reference-library`（JSON，`X-API-Key`） | 不会上传任何文件；提示「已保存题录：新增 N 条 / 已存在 N 条」 |
| 入库全文 | 「上传 PDF 到知识库」 | `POST /api/v1/knowledge/documents`（`multipart/form-data`，`X-API-Key`） | 只有点这个按钮才会读文件并上传；提示「PDF 已上传到知识库，N 个分块，已关联到这条题录」 |

实现要点：

- 两个动作各自独立：只存题录不传文件、只传文件不存题录都可以（只传文件时用文件名作标题、不带 `ref_id`）；
- 先提取/保存题录再上传 PDF 时，扩展会自动带上 `ref_id`（DOI 优先，否则题名派生）关联到这条题录；
- PDF 由弹窗读成 data URL 后交给 Service Worker，再由 SW 还原成文件上传 —— 弹窗关闭/popup 失焦
  不会打断上传；`Content-Type: multipart/form-data; boundary=...` 由浏览器生成，不手写；
- 文件大小上限 **30 MB**（与后端 `/knowledge/documents` 一致），超限在弹窗内直接提示；
- **`.caj` 不支持**：请先在知网/维普官网把 CAJ 转成 PDF 再选择，弹窗会明确提示且保持上传按钮禁用；
- 上传失败不影响已保存的题录，可稍后到 VeriPaper 知识库页手动上传；
- 未新增任何权限：仍是 `activeTab` + 既有 `host_permissions`（VeriPaper 地址）；
- 不写日志、不持久化 API Key；PDF 只发送到用户自己填的 VeriPaper 地址。

## 抓取哪些字段

优先读标准 `<meta name="citation_*">`（Google Scholar 方案），缺失字段再用各站 DOM 选择器补：

| 字段 | 来源 |
| --- | --- |
| 题名 | `citation_title` → 页面标题选择器 |
| 作者 | `citation_author`（多个） |
| 期刊 / 会议 | `citation_journal_title` / `citation_conference_title` |
| 年份 | `citation_publication_date` / `citation_year` |
| DOI | `citation_doi` / 页面文本正则 |
| 摘要 | `citation_abstract` → 摘要容器选择器（截断 4000 字） |
| 正文（开放 HTML 页） | 页面无 `citation_*` 时，`<article>` / `<main>` 内 `<p>` 文本拼接（截断 20000 字） |
| URL | 当前页面地址（不伪造） |

- **拿不到年份或 URL/DOI 的条目**由后端准入逻辑拒绝（不会编造数据）；
- 摘要只作为**题录摘要证据**（`abstract_only`）入库，不会被当成全文分片；
- 抓取不到摘要时不填，避免把页面导航文本当摘要；
- 开放 HTML 正文单独放在 `source.extracted_text`（≥200 字才认为有全文，`abstract_only=false`），
  不冒充摘要；当前版本用于弹窗预览并随保存消息透传，全文入库走用户附带 PDF 的链路。

## 鉴权

扩展使用 VeriPaper 的**开放 API 通道**，请求头统一是 **`X-API-Key: maa_...`**
（不是 `Authorization: Bearer`）：

- `POST /api/v1/reference-library`（题录，JSON）；
- `POST /api/v1/knowledge/documents`（附带 PDF，multipart，带 `ref_id` 关联）。

其他说明：

- Key 由用户自己生成、可随时在设置页吊销；
- 保存结果按 `ref_id`（DOI 优先，否则题名派生）幂等 —— 重复剪藏不会产生重复条目；
- 套餐不含「开放 API」时返回 403，扩展会提示检查套餐。

## 隐私

- 扩展只把**当前页题录 / 你选择的 PDF / 你配置的 API Key**发送到你自己填的 VeriPaper 地址；
- PDF 上传是独立按钮：没点「上传 PDF 到知识库」就不会读取或上传任何本地文件；`.caj` 与超过 30 MB 的文件不会被上传；
- 无遥测、无第三方请求、无远程代码；
- 卸载扩展即清除本机 Key（`chrome.storage.local`）。

## 维护者：打包与冒烟

打包（生成可一键加载的 zip，含版本号与 sha256）：

```bash
node extensions/veripaper-clipper/scripts/package.mjs
# 产物：extensions/veripaper-clipper/release/veripaper-clipper-<version>.zip
```

自动化冒烟（不触真实知网/维普，不发真实请求；只在测试机 10.0.10.2 跑）：

```bash
PLAYWRIGHT_ROOT=$HOME/vp-test/frontend \
  xvfb-run -a /tmp/node22/bin/node extensions/veripaper-clipper/test/verify-extension.mjs
# 期望输出：RESULT=PASS
```

冒烟做法：用 Playwright 加载真实 Chromium + 已解压的扩展，`context.route` 把
`kns.cnki.net` / `qikan.cqvip.com` / `med.wanfangdata.com.cn` /
`search.example.edu.cn` / 校园网代理域名 `kns-cnki-net-*.wvpn.sjlib.cn` 的请求替换成本地
fixture 页面（分别覆盖 `citation_*` meta 路径、DOM 兜底路径、无 `citation_*` 的开放 HTML
正文页 `test/fixture-open-access.html`、不在 `content_scripts` 里的自定义站点、知网 kcms2
真实详情页形状、代理页「选文说明:」标签形状），再用本地 mock 服务同时接收
`POST /api/v1/reference-library`（题录 JSON）与 `POST /api/v1/knowledge/documents`
（PDF multipart），校验 `X-API-Key`、`{created,skipped,merged,rejected}` 响应链路、
`VERIPAPER_SAVE` 与 `VERIPAPER_UPLOAD_PDF` 两个独立入口、`ref_id` + `file` 表单字段、
浏览器生成的 multipart boundary；并回归「保存题录不传文件」「上传 PDF 不存题录」
「选 `.caj` 提示转 PDF」「自定义站点按需注入后提取」「列表页/代理页拒绝保存」
五条弹窗路径。真实站点冒烟需要用户自己的知网/维普账号，未在此自动化内跑。

## 文件结构

```
extensions/veripaper-clipper/
├── manifest.json                  Manifest V3（v1.2.3）
├── content.js                     页面题录提取 + 开放 HTML 页正文提取（只读 DOM/meta）
├── background.js                  Service Worker：题录 POST（VERIPAPER_SAVE）+ PDF multipart 上传（VERIPAPER_UPLOAD_PDF）
├── popup.html                     弹窗 UI（「保存到引用库」与「上传 PDF 到知识库」两个独立按钮）
├── popup.js                       设置 + 提取 + 保存题录 / 上传 PDF 两条独立流程
├── README.md
├── scripts/package.mjs            打包脚本（生成 release/*.zip）
├── test/verify-extension.mjs      自动化冒烟（Playwright + fixture 站点 + mock 后端）
├── test/fixture-open-access.html  开放 HTML 正文页 fixture（无 citation_*）
└── release/                       打包产物（*.zip，可一键加载）
```
