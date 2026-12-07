# VeriPaper 与 Google PaperOrchestra 竞品对照（Issue #106，衍生自 #81）

> 用途：记录 #81（Google PaperOrchestra）评审结论，说明 VeriPaper 借鉴了哪些能力、为什么不做代码执行绘图沙箱。
> PaperOrchestra 仓库：<https://github.com/google-research/paper-orchestra>（Apache-2.0，2026-05-01 创建，巡检时 6,891 stars）。
> 对应实现：Issue #106 Phase 1（Overleaf-ready LaTeX 工程包直出）与 Phase 2（零沙箱声明式综述配图）。

## 1. 定位对比

| 维度 | **VeriPaper**（本项目） | **PaperOrchestra** |
| --- | --- | --- |
| 一句话定位 | 证据约束、引用可核验、可直接交付的**文献综述工作台** | 多智能体**论文写作流水线**：想法 + 实验日志 → 可投稿 LaTeX 稿件 |
| 核心产物 | Markdown / DOCX / 溯源包，本 Issue 增加 LaTeX 工程包与综述配图 | LaTeX 稿件（含自动生成图表） |
| 证据形态 | 检索原文片段 + 书目元数据 + 双栏 PDF 页码级定位 | 文献综合结果 + 由代码生成的实验结果与图表 |
| 目标用户 | 研究生 / 科研人员写综述、开题、答辩 | 已有实验数据、需要快速成稿的论文作者 |

## 2. 流水线对比

PaperOrchestra 由五类专职 agent 组成：Outline（大纲）、Literature Review（文献综合）、Section Writing（分节写作）、Content Refinement（内容精炼）、Plotting（绘图）。VeriPaper 的 DAG 四角色（Planner / Executor / Validator / Reviewer）与其「先检索排序综合、再分节写作」的编排高度同构，差异在**证据闸门的位置**：

| 能力 | VeriPaper | PaperOrchestra |
| --- | --- | --- |
| 大纲规划 | Planner 生成 DAG + 研究问题/检索式，人工确认后执行 | Outline agent 生成稿件大纲 |
| 文献检索与综合 | 多源检索（OpenAlex/arXiv/PubMed/…）→ PRISMA 筛选 → 抽取—综合解耦 → 写作质量闸门 | Literature Review agent 检索、排序、综合后写入正文 |
| 引用核验 | 书目四态核验（verified / metadata_mismatch / not_found / unverified）+ 论断六态批量核验 + 双向引用一致性审计 | 无引用级核验；以成稿质量与自动评审（autoraters）为主 |
| 图表生成 | **声明式数据（timeline / heatmap / Mermaid taxonomy）→ 前端 SVG 渲染**，零代码执行 | Plotting agent **生成并执行 Python/matplotlib 代码**出图 |
| 交付格式 | Markdown / DOCX / **LaTeX 工程包（.zip，本 Issue）** | LaTeX 源文件 |
| 可复现 | 冻结实验资产 + 固定模型 + 可审计溯源包（内容指纹） | 依赖代码执行轨迹与模型调用记录 |

## 3. 本 Issue 借鉴与不借鉴的边界

**借鉴（已落地）**

1. **LaTeX 工程包直出**（Phase 1）：`main.tex` + `references.bib` + `README.txt` 打包为 `.zip`，正文 `[n]` 引用自动映射为 `\cite{key}`，用户可直接上传 Overleaf 编译——面向英文会议 / SCI 投稿与硕博用户。
2. **综述配图能力**（Phase 2）：从既有 `review_report.bibliography`、`evidence_matrix` 与章节结构生成研究演进时间轴、证据强度热力图、方法分类树（Mermaid）；前端可交互预览并导出 PNG，可嵌入 Word / LaTeX 交付件。
3. **自动评审思路**：其 autoraters 评估脚本作为后续评测基线候选（不在本 Issue 范围）。

**不借鉴（明确不做）**

1. **LLM 生成代码 + 后端执行绘图沙箱**：攻击面包括任意代码执行、依赖供应链、资源耗尽与不可复现输出；与本项目「可核验交付」的定位不匹配。
2. **端到端替代作者写作**：VeriPaper 的差异化在每条论断可回溯到原文与页码，而非一次生成整篇可投稿稿件。

## 4. 成本与风险对比

| 维度 | VeriPaper | PaperOrchestra |
| --- | --- | --- |
| 单次任务成本 | 平台模型调用约 ¥1–3 / 次（120-run 冻结实验按实际 token 统计） | 未公开；含绘图代码生成与多轮精炼，成本随迭代轮数上升 |
| 主要风险 | 幻觉引用、论断漂移、证据溯源断链 | 生成图表代码执行失败、结果不可复现、样式不可控 |
| 缓解方式 | 四态核验 + 六态论断核验 + 引用审计 + 溯源包 | 人工复核生成的代码与图表 |

## 5. 结论与 Issue 收口

- PaperOrchestra 验证了「多智能体 + 分节写作 + LaTeX 直出」的产品方向，但其绘图依赖代码执行；VeriPaper 选择**声明式配图 + LaTeX 工程包**，在不引入执行沙箱的前提下覆盖同样的交付场景。
- 本 Issue（#106）交付 Phase 1 与 Phase 2 后，#81 的「LaTeX 直出」与「绘图 agent 思路」两项借鉴点均已落地，**可关闭 #81**（保留本文档作为评审记录）。

## 6. 引用

1. Google Research. PaperOrchestra. <https://github.com/google-research/paper-orchestra>（Apache-2.0）
2. Issue #81：[借鉴] Google PaperOrchestra：多智能体论文写作框架……<https://github.com/sakura-del/Multi-agent-collaborative-automation-task-assistant/issues/81>
3. Issue #106：LaTeX 工程包直出与声明式综述配图。实现：`backend/app/tools/literature/latex_exporter.py`、`backend/app/tools/literature/diagram_builder.py`。
