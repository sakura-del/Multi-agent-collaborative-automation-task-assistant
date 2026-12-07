# VeriPaper 与 OpenScientist 竞品对照（Issue #74）

> 用途：说明 VeriPaper 与 OpenScientist 的能力边界与互补关系，回答评审/导师“为什么不做自主实验”的问题。
> OpenScientist 论文：*Nature Medicine* 2026，DOI [10.1038/s41591-026-04808-6](https://doi.org/10.1038/s41591-026-04808-6)。

## 1. 定位对比

| 维度 | **VeriPaper**（本项目） | **OpenScientist** |
| --- | --- | --- |
| 一句话定位 | 证据约束、引用可核验、可直接交付的**文献综述工作台** | 端到端**自主科学发现**系统：假设生成 → 代码执行 → 结果分析 |
| 证据形态 | 检索到的原文片段 + 书目元数据 + 双栏 PDF 页码级定位 | 可执行的代码与运行时实验输出 |
| 核心风险 | 幻觉引用、论断漂移、证据溯源断链 | 代码执行错误、实验不可复现、成本不可控 |
| 目标用户 | 研究生/科研人员写综述、开题、答辩 | 需要自动化实验探索的科研团队 |

## 2. 架构对比

| 维度 | VeriPaper | OpenScientist |
| --- | --- | --- |
| 技术栈 | FastAPI + Vue 3 五层架构，PostgreSQL 17 + pgvector 持久化 | LLM 规划器 + 代码执行沙箱 + 结果分析闭环 |
| 编排 | 有向无环图（DAG）四角色（Planner / Executor / Validator / Reviewer）+ 人工审批/降级恢复 | 以「生成并运行代码」为唯一推进手段 |
| 检索与写作 | 多源检索（OpenAlex/arXiv/PubMed/…）→ PRISMA 筛选 → 抽取—综合解耦 → 写作质量闸门 | 检索用于补充上下文，主体是实验循环 |
| 引文防线 | 书目四态核验（verified / metadata_mismatch / not_found / unverified）+ 论断六态批量核验 + 双向引用一致性审计 | 不提供引用级审计——其证据是代码执行结果 |
| 可复现 | 冻结实验资产 + 固定模型 + 120-run 消融 + **可审计溯源包（JSON/Markdown，内容指纹）** | 论文报告 + 代码执行轨迹 |

## 3. 成本对比

| 维度 | VeriPaper | OpenScientist |
| --- | --- | --- |
| 单次任务成本 | 平台模型调用约 **¥1–3 / 次**（120-run 冻结实验按实际 token 统计） | 论文报告**中位 $11.30 / 次**（区间 $0.72–117.07） |
| 成本驱动 | 模型 token（规划/抽取/写作/核验） | 代码执行时长 + 迭代轮数 + 模型调用 |
| 适用场景 | 高频、低成本的文献综述与开题 | 低频、高价值的自主实验探索 |

## 4. 互补结论

- **OpenScientist 解决“发现”**：让 LLM 自己写代码跑实验，证据是运行结果；
- **VeriPaper 解决“可信交付”**：不追求自主实验，而是把「综述里每一句话能否在原文中找到出处」做成可核验、可审计、可提交的工作流；
- 两者可组合：OpenScientist 产出的实验结论，进入 VeriPaper 的引用核验与溯源包体系，形成“发现 → 核验 → 交付”的闭环。
- 本项目**不引入重型代码执行沙箱**（安全面过大、与交付目标不匹配），Issue #74 只借鉴其“报告可复现”的思路，以溯源包替代执行轨迹。

## 5. 引用

1. OpenScientist: *Nature Medicine* 2026. https://doi.org/10.1038/s41591-026-04808-6
2. VeriPaper 评测报告：`docs/evaluation-runs/rs-thesis-v2-official/report.md`
3. 溯源包契约：`backend/app/tools/literature/provenance_exporter.py`（schema_version 1.0）
