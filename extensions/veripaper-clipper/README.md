# VeriPaper Clipper（浏览器剪藏扩展）

把知网（CNKI）/ 维普（CQVIP）/ 万方（Wanfang）**文献详情页**的题录（含摘要）一键保存到
[VeriPaper](https://veripaper.me) 引用库；PDF 全文上传是**独立按钮**，由你决定要不要真的上传
（v1.2.3 起「保存到引用库」只保存题录，不会顺带把文件传上去）。

v1.3.0 起还可以**自主收集文献**：在知网**检索结果页勾选**若干条 → 批量「加入任务待下载清单」，
由任务页按清单下载 PDF 后整夹拖回（见 [「自主收集文献」](#自主收集文献把知网检索结果批量加入任务清单v130)）。
任务清单阶段同样只收集题录，零爬虫红线不变。

> Issue #67 Step 2：**零爬虫、100% 合规** —— 只读用户自己打开的页面 DOM 与 `<meta>`，
> 不站内翻页、不批量抓取、不请求第三方接口。保存走用户自己的 API Key（BYOK）。
> 附带的 PDF 是用户**自己下载**的文件，扩展只上传、不代下。

## 支持的页面

- 内置站点（打开即自动识别）：知网 `kns.cnki.net`、维普 `qikan.cqvip.com`、万方 `*.wanfangdata.com.cn`
- **知网检索结果列表页**（v1.3.0）：`table.result-table-list` 结果表里**勾选**若干行后可批量提取
  （只读勾选行的标题 / 作者 / 期刊 / 年份 / 链接，不翻页、不发请求），用于「加入任务待下载清单」
- **自定义站点**：校园网 / 机构代理（如 `cnki.ccki.top` 这类镜像域名）、第三方数据库、
  开放获取平台等，**任意文献详情页**都可以——点「提取题录」时扩展会借 `activeTab`
  临时权限把读取脚本注入当前标签页，只读取这一页，不申请「所有网站」常驻权限。

## 快速安装（一键加载，推荐）

不需要克隆仓库、不需要找目录，下载打包好的 zip 即可：

1. 下载 [`release/veripaper-clipper-1.3.0.zip`](release/veripaper-clipper-1.3.0.zip)（本仓库内直接下载）
2. 解压到任意固定位置（解压后应看到 `veripaper-clipper-1.3.0/` 目录，里面有 `manifest.json`）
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
   - 顶部「发送到」默认是**个人引用库**（v1.2.3 的保存行为不变）；要批量收集文献给某个任务时
     改选「指定任务清单」（见下一节）；
2. 点「提取当前页题录」→ 预览题名 / 期刊 / 年份，并显示「含摘要」「DOI」「含正文」标记
   - 列表页 / 首页没有题录结构，需要在文献**详情页**操作（知网检索结果页勾选后走批量模式，例外）；
3. 点「保存到引用库（仅题录）」→ 只保存题录，**不会**上传任何文件；提示「已保存题录：新增 N 条 / 已存在 N 条」；
4. （可选）想同时入库全文：在官网点「PDF 下载」，回到扩展选择该 PDF，再点**「上传 PDF 到知识库」** →
   提示「PDF 已上传到知识库，N 个分块，已关联到这条题录」；
   - 两个按钮互相独立：只存题录不传文件、只传文件不存题录都可以；
   - 先提取/保存题录再上传 PDF 时，扩展会自动带上 `ref_id` 关联到这条题录；
5. 回到 VeriPaper「导入文献」页或「引用库」页即可看到条目；全文关联后可在「知识库」页看到对应文档，
   创建任务时勾选「我的引用库」即可让综述引用全文分片

## 自主收集文献：把知网检索结果批量加入任务清单（v1.3.0）

适用于「任务需要一批文献、但想自己挑」的场景：在知网检索结果页勾选文献 → 批量加入任务的
**待下载清单** → 回任务页按清单下载 PDF → 整夹拖回。扩展在这一步**只收集题录**，不代下、不代传 PDF。

前置条件：

- 任务创建时选择「自主收集文献」（任务详情页有「文献收集」面板，可一键复制**任务 ID**）；
- API Key 需要 `tasks:write` 权限（开放 API 的默认 scope 已包含；缺权限时请求返回 403）。

使用步骤：

1. 打开知网检索结果页（`kns.cnki.net` 或校园网 WebVPN 代理域名均可），在结果表
   `table.result-table-list` 里**勾选**想要的文献行（可多选，单次最多 100 条）；
2. 打开扩展，顶部「发送到」选**「指定任务清单」**，在「任务 ID」里粘贴任务详情页复制的 ID
   （只需填一次，之后由 `chrome.storage.local` 记住，下次打开自动带出）；
3. 点「提取当前页题录」→ 状态显示「已提取 N 篇」，主按钮变成**「一键加入任务待下载清单」**；
   - 只采集**已勾选**的行：标题取 `a.fz14`、作者取 `td.author`、期刊取 `td.source`、
     年份取 `td.date`（缺失时用正则兜底）；链接按当前域名解析成绝对地址；
   - 未勾选任何行、或当前页不是结果表时，仍按原有单篇详情页逻辑提取（不会误报批量）；
4. 点「一键加入任务待下载清单」→ 提示「已加入任务待下载清单：共 N 篇（待传 PDF N 篇）」
   （请求 `POST /api/v1/tasks/{task_id}/corpus/items`，`X-API-Key`，body 为 `{items: [...]}`）；
5. 回 VeriPaper 任务详情页「文献收集」面板，按清单逐条下载 PDF，再**整夹拖回**完成全文入库。

任务清单模式的界面差异：

- PDF 选择 / 上传区域会**自动隐藏**（批量阶段只收集题录，不上传 PDF）；
- 批量题录**只能**发到「指定任务清单」：在「个人引用库」目标下即使提取到批量结果，主按钮也保持禁用并提示切换；
- 切换「发送到」不会丢失已提取结果；单篇详情页 + 个人引用库模式与 v1.2.3 完全一致；
- 加入失败会给出原因：401/403 检查 API Key 与 `tasks:write` 权限，404 检查任务 ID，
  400 表示任务状态已不允许收集（例如已开始执行 / 已结束）。

### WebVPN / 校园网代理兼容

- 代理域名（如 `kns-cnki-net-443.wvpn.sjlib.cn`）不在 `content_scripts` 的内置匹配里，
  点「提取题录」时仍由 `activeTab` 临时注入 `content.js`（仅当前标签页、关闭即失效）；
- 列表页识别**不依赖 `cnki.net` 后缀**：域名里出现 `-cnki-` / `.cnki.` 这类分隔片段即视为知网站点，
  因此 `kns-cnki-net-443.wvpn.sjlib.cn` 与 `cnki.ccki.top` 之类的镜像也能批量提取；
- 链接按**当前代理域名**解析成绝对地址（如 `https://kns-cnki-net-443.wvpn.sjlib.cn/kcms2/article/abstract?v=...`），
  后续在同一个代理会话里下载 PDF 即可；任务清单里存的是题录元数据，不依赖代理链接长期有效；
- 代理站若已登录过期，页面可能跳登录页：此时结果表不存在，扩展会回落到单篇逻辑并提示
  「看起来不是文献详情页」，重新登录后再勾选即可。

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
- **v1.3.0 例外**：知网检索结果页（`table.result-table-list`）里如果**勾选了文献行**，
  会走批量提取 + 任务清单流程，不再报「不是详情页」；没有勾选时行为不变（仍拒绝保存到引用库）；
- 需要保存到引用库时请先在检索结果里点开某篇文献的详情页。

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
- `POST /api/v1/knowledge/documents`（附带 PDF，multipart，带 `ref_id` 关联）；
- `POST /api/v1/tasks/{task_id}/corpus/items`（v1.3.0，批量题录加入任务待下载清单，JSON `{items: [...]}`）。

其他说明：

- Key 由用户自己生成、可随时在设置页吊销；
- 保存结果按 `ref_id`（DOI 优先，否则题名派生）幂等 —— 重复剪藏不会产生重复条目；
- 套餐不含「开放 API」时返回 403，扩展会提示检查套餐；
- 任务清单接口额外要求 Key 具备 `tasks:write` scope（缺权限 403）；任务不存在 404、
  任务状态已不允许收集 400，扩展会把后端 detail 原样提示，不做猜测性重试。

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
真实详情页形状、代理页「选文说明:」标签形状、知网检索结果表 `table.result-table-list`
勾选/未勾选两种形状），再用本地 mock 服务同时接收 `POST /api/v1/reference-library`
（题录 JSON）、`POST /api/v1/knowledge/documents`（PDF multipart）与
`POST /api/v1/tasks/{task_id}/corpus/items`（v1.3.0 任务清单 JSON），校验 `X-API-Key`、
`{created,skipped,merged,rejected}` 响应链路、`VERIPAPER_SAVE` / `VERIPAPER_UPLOAD_PDF` /
`VERIPAPER_ADD_CORPUS` 三个独立入口、`ref_id` + `file` 表单字段、浏览器生成的 multipart
boundary、任务清单请求的路径与 `{items}` 长度；并回归「保存题录不传文件」「上传 PDF 不存题录」
「选 `.caj` 提示转 PDF」「自定义站点按需注入后提取」「列表页/代理页拒绝保存」
「知网结果页勾选 2 行 → mode=batch 且字段正确」「WebVPN 代理域名同样批量提取」
「popup 任务清单模式：已提取 2 篇 + 一键加入 → mock 收到 corpus 请求且 X-API-Key 正确」
「个人引用库模式不产生 corpus 请求」等路径。真实站点冒烟需要用户自己的知网/维普账号，
未在此自动化内跑。

## 文件结构

```
extensions/veripaper-clipper/
├── manifest.json                  Manifest V3（v1.3.0）
├── content.js                     页面题录提取 + 开放 HTML 页正文提取 + 知网检索结果页批量提取（只读 DOM/meta）
├── background.js                  Service Worker：题录 POST（VERIPAPER_SAVE）+ PDF multipart 上传（VERIPAPER_UPLOAD_PDF）+ 任务清单 POST（VERIPAPER_ADD_CORPUS，v1.3.0）
├── popup.html                     弹窗 UI（「发送到」单选 + 「保存到引用库」/「上传 PDF 到知识库」两个独立按钮 + 任务 ID 输入）
├── popup.js                       设置 + 提取（单篇/批量）+ 保存题录 / 上传 PDF / 一键加入任务待下载清单三条流程
├── README.md
├── scripts/package.mjs            打包脚本（生成 release/*.zip）
├── test/verify-extension.mjs      自动化冒烟（Playwright + fixture 站点 + mock 后端，含批量/任务清单场景）
├── test/fixture-open-access.html  开放 HTML 正文页 fixture（无 citation_*）
└── release/                       打包产物（*.zip，可一键加载）
```
