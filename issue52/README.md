# Issue #52 证据包（V2 · 统稿 + 官方模板对齐 + DOCX/PDF 排版门禁）

> 本证据包只归档**可公开的校验结果与预览图**。论文全文（`docs/thesis/*.md`、`VeriPaper-thesis-v2.docx`、`VeriPaper-thesis-v2.pdf`）受 `.gitignore:159` 保护，**不进入本仓库任何分支**；2026-12-04 早先把 V1 docx/pdf 误推到 `evidence` 分支的文件已在本版提交中删除（history 未重写，见下）。

## 1. 产物（本地，不公开）

| 产物 | 路径 | 规模/校验和 |
| --- | --- | --- |
| 学位论文 DOCX（rev2） | `docs/thesis/VeriPaper-thesis-v2.docx` | 4,045,909 B；SHA-256 `99ed84e88a82a6c1dc42d68c8cc309c729070867227c773aff122788e1565903` |
| 学位论文 PDF（rev2） | `docs/thesis/VeriPaper-thesis-v2.pdf` | 70 页，3,078,438 B；SHA-256 `426e25090f41732e80632e2e9238450d4e520fdb1defc348b2b7282ffc57d39a` |
| 合稿 Markdown | `docs/thesis/thesis-v2-merged.md` | 中文 24,056 字 + 英文 3,603 词（约 27,659 字当量） |
| 构建/门禁原始报告 | `C:\Users\Lenovo\AppData\Local\Temp\issue52_v2\` | `build-report.json`、`v2-consistency.json`、`v2-audit.json`（本包已副本） |

> 归档说明：V2 构建于 2026-12-04；`docs/thesis/` 为 gitignore 目录，论文正文只存在于本地工作区，未推送任何公开分支。
>
> **rev2（2026-12-04 终审反馈后重建）**：修复 4 项正则副作用——参考文献条目编号/访问日期不再上标、集合与代码花括号 `{vec, bm25}`/`{ n }`/`{prefix}` 保留、封面信息栏仅单元格底边框（无 `＿` 字符）、英文关键词标签 `KEY WORDS:`；qa 13/13 复跑通过，页数与字数不变。

## 2. 门禁结果（全部确定性，可复跑）

| 门禁 | 脚本 | 结果 |
| --- | --- | --- |
| 六项内容一致性 | `docs/thesis/scripts/check_thesis_consistency.py` | **6/6 PASS**（旧数据关键词零残留、占位零命中、术语一致、9 图+4 截图+4 算法引用、摘要数字、git 纯净） |
| 引用重排 | `docs/thesis/scripts/renumber_citations.py` | **32/32 条全部实引、零孤儿、零未知令牌** |
| V2 排版终检 | `docs/thesis/scripts/qa_docx_audit2.py` | **13/13 PASS**（见 `docx-audit-v2.json`） |
| 合稿构建 | `docs/thesis/scripts/build_thesis_v2.py` | DOCX 13 图 / 7 表；PDF **70 页**，page_map 85 条，孤页 `[]` |

`qa_docx_audit2.py` 的 13 项：title / headings / headings_black / superscript_citations / references / three_line_tables / figures / text_leaks / sections / headers / required_text / toc / pdf_pages。

## 3. 官方模板对齐（附件 A 格式规范）

- 封面 + 诚信责任书（声明原文逐字、签名/日期行）；
- 分节页码：封面/诚信书/目录无页码，中英文摘要大写罗马（I、II），正文至附录阿拉伯从 1；
- 页眉「[校徽] 贵阳信息科技学院本科毕业设计（论文） 第 X 页」宋体五号 + 底边框；页边距 30/25/30/20 mm；A4；
- 一级黑体小三 / 二级黑体四号 / 三级黑体小四 / 正文宋体小四；西文 Times New Roman；
- 目录写到三级、点号前导符、85 条真实页码（两遍构建）；
- 图序表序点号（图 3.1 / 表 5.4）、图题居下、表题居上、7 张三线表；正文引用 47 处右上角上标 [n]；
- §4.2.2 RRF 公式居中 + 右侧编号 (4.1) + 「式中」说明；
- 附录 A 4 段算法伪代码、附录 B 4 张界面截图。

## 4. 预览图（`previews/`）

| 文件 | 内容 |
| --- | --- |
| `v2-page-cover.png` | 封面（rev2：信息栏只有单元格底边框，无 `＿` 字符） |
| `v2-page-abstract-zh.png` | 中文摘要页（罗马页码 I） |
| `v2-page-abstract-en.png` | 英文摘要页（rev2：`KEY WORDS:` 全大写） |
| `v2-page-toc.png` | 目录（三级条目 + 真实页码） |
| `v2-page-formula-4-2-2.png` | §4.2.2 RRF 公式 (4.1) 与式中说明（rev2：`{vec, bm25}` 花括号保留） |
| `v2-page-table-5-4.png` | 表 5.4 三线表 |
| `v2-page-references.png` | 参考文献（rev2：条目序号与访问日期保持正常基线五号，不再上标） |
| `v2-page-appendix-a.png` | 附录 A 算法伪代码（rev2：`{ n }` 花括号保留） |

均为 pypdfium2 由 PDF 以 scale=2 渲染（1191×1684），未做任何修饰。

## 5. 复跑命令（本地）

```powershell
C:\Users\Lenovo\AppData\Local\Programs\Python\Python311\python.exe docs\thesis\scripts\build_thesis_v2.py
C:\Users\Lenovo\AppData\Local\Programs\Python\Python311\python.exe docs\thesis\scripts\check_thesis_consistency.py --json C:\Users\Lenovo\AppData\Local\Temp\issue52_v2\v2-consistency.json
C:\Users\Lenovo\AppData\Local\Programs\Python\Python311\python.exe docs\thesis\scripts\qa_docx_audit2.py --json C:\Users\Lenovo\AppData\Local\Temp\issue52_v2\v2-audit.json
```

## 6. 剩余人工步骤（未关闭 #52 的原因）

- [ ] 按学院官方规范逐条核准（封面、边距、字号、页眉、参考文献标点）；
- [ ] 查重预检（**≤20%**）；
- [ ] AIGC 检测（**≤40%**）；
- [ ] 指导教师审阅与修改闭环。

## 7. 历史文件

- `consistency-check.json`、`docx-audit.json`：2026-12-04 早先 V1 门禁报告（保留作对比）；
- V1 docx/pdf 曾于 2026-12-04 误推入本分支，已在本提交删除；论文正文不再进入本仓库。
