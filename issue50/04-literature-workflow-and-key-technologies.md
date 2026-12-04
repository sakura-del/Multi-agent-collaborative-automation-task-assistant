# 第 4 章 多智能体文献综述工作流与可信核验关键技术

围绕“证据约束下的高可信文献综述自动化”核心目标，本章详细阐述 VeriPaper 在多智能体任务编排、自适应混合检索、抽取—综合解耦写作、多级真实性核验与学术标准导出五个环节的关键技术实现。本章所有算法机制、模块类名与阈值参数均严格对齐冻结版本 `thesis-exp-v2.4`（提交 `44d2f50`）。

## 4.1 四角色 DAG 编排与规划契约

### 4.1.1 结构化规划契约与五类标准节点

传统单轮提示词流水线将检索、阅读、对比与写作耦合在同一上下文窗口内，不仅极易触发长文本注意力退化与幻觉漂移，而且任一步骤失败均需整篇重跑。VeriPaper 在 `app/orchestration/workflows/literature_review.py` 中将文献综述抽象为受严格契约约束的有向无环图（DAG），由四个职责隔离的智能体角色协同驱动：

1. **PlannerAgent（规划者）**：接收结构化请求 `LiteratureReviewRequest`（包含课题、中英文关键词、语料模式与消融开关），输出符合 Pydantic `ConfigDict(extra="forbid")` 强契约的 `TaskDAG` 计划图；
2. **ExecutorAgent（执行者）**：按节点类型调用检索工具、结构化抽取器或综述撰写提示词，产出带 Token 统计与证据绑定的 `ExecutionResult`；
3. **ValidatorAgent（校验者）**：对节点产物执行结构完整性、写作质量正则闸门、引用一致性审计与论断事实核验；
4. **ReviewerAgent（复盘者）**：在所有上游节点收束后执行全局段落去重、结构连贯性润色与最终 `review_report` 汇总。

为防止规划阶段遗漏核心环节，工作流通过 `LiteraturePlanContractError` 强制校验计划图必须包含五类核心节点（`REQUIRED_NODE_TYPES`）：`search`（检索/拉取候选文献）、`extract`（全文分块检索与结构化抽取）、`write`（主题综合撰写）、`validate`（多维核验）与 `review`（全局复盘）。同时，系统将节点划分为两类证据角色：**证据生产/消费节点**（`EVIDENCE_NODE_TYPES = {"extract", "write"}`）与**聚合节点**（`AGGREGATE_NODE_TYPES = {"search", "validate", "review"}`）。当 `write` 节点的前驱经过聚合节点时，编排器递归穿透聚合层向上继承原始分块证据池，从机制上避免了下游写节点因证据池丢失而发生引用断链。

### 4.1.2 人工审批闸门、DAG 调度与异常降级闭环

规划完成后，任务并不立即消耗大规模生成额度，而是主动进入 **`waiting_approval`** 人工审批闸门：研究者可在线审阅或微调节点划分与检索范围（每次修改递增 `plan_version`），确认放行后方由 `TaskScheduler`（`app/orchestration/scheduler.py`）接管执行；若研究者取消，则直接收敛至 `cancelled` 终态。

执行期由 `TaskDAG`（`app/orchestration/dag_engine.py`）维护拓扑前驱依赖，调度主循环按层扫描入度为零的就绪节点集合（`ready`），在并发上限控制下通过异步协程并行调度，单分支异常不会阻塞无关分支推进。当节点触发网络超时（`_is_timeout_error`）、格式校验失败或语义一致性冲突时，状态机遵循如下容错闭环：

- **可恢复重试**：若 `retry_count < max_retry`（默认校验重生成上限 `max_regeneration = 2`），由 `RetryExecutor` 按指数退避序列（`RetryPolicy.backoff_times`）将节点转入 `retrying → ready` 重新入队，并把上轮校验失败原因注入重试提示词；
- **人机协同兜底**：若重试耗尽或遇到不可自动消解的证据冲突，子任务状态切换至 **`waiting_human`**，完整保留已落盘事件流、中间产物与失败诊断上下文，交由人工裁定修改后恢复入队（`resume → ready`）或显式终止（任务级 `failed` / 子任务级 `terminated`）。



图 4-1　任务 DAG 编排、审批与重试降级（源文件：`academic_assets/diagrams/fig-4-1-dag-orchestration.drawio`）

> **[算法引用]**：调度器拓扑释放、并发控制与校验失败闭环的具体执行步骤见**算法 4-1**（`academic_assets/pseudocode/algo-4-1-dag-scheduler.md`，源码锚点 `backend/app/orchestration/scheduler.py::TaskScheduler.run` 与 `_execute_node`）。

## 4.2 自适应多轮与混合重排检索

面向真实科研场景下“单次检索召回不足、多源结果重复、噪声文献混杂”的问题，VeriPaper 设计了「外部文献自适应多轮发现 + 本地全文混合重排」双层检索架构。

### 4.2.1 三轮自适应发现与边界带 LLM 精判

在外部学术数据源发现阶段，`AdaptiveRetriever`（`app/orchestration/services/adaptive_retrieval.py`）摒弃了固定单次 Top-K 检索策略，改为按需触发的三轮渐进式扩检与分级配额机制：

1. **R1（过采样初检）**：围绕课题中英文扩展查询（`BilingualSearcher`），面向 arXiv、OpenAlex（及按需启用的 Semantic Scholar / PubMed）执行过采样检索，经 `dedupe_records` 按规范化 DOI 与标题指纹去重；
2. **R2（欠覆盖扩检）**：当 R1 命中高相关文献数量低于目标配额阈值时，自动提取初检高分论文的高频主题词与同义变体发起第二轮扩检；
3. **R3（引文滚雪球）**：针对核心种子文献沿引文网络补充关键前置经典与后续改进工作，防止单纯依靠关键词遗漏重要奠基文献；
4. **边界带 LLM 精判**：在 `retrieval_relevance.py` 中，系统对初排得分处于高置信度区间与低置信度区间之间的“灰色边界带”文献调用轻量级相关性精判，仅保留与研究问题直接契合的文献进入下游抽取池，避免把无关文献带入长文写作窗口。

### 4.2.2 `pgvector` HNSW + 内存 BM25 RRF 融合与重排

针对用户上传 PDF 或冻结离线语料（`strict_corpus` / `manual_collect`），`HybridRetriever`（`app/knowledge/services/hybrid_retriever.py`）提供三档可配置检索模式（`none` / `vector` / `hybrid_rerank`）：

- **稠密向量路**：基于 PostgreSQL 17 + `pgvector` HNSW 索引与 BGE-M3 嵌入模型计算余弦相似度，捕获跨措辞语义相关性；
- **稀疏词面路**：在应用启动与实验脚本预热阶段通过 `rebuild_bm25()` 将用户就绪分块加载至进程内存 `BM25Index`，弥补向量检索在专有名词、方法缩写与模型版本号上的精确匹配短板；
- **倒数排序融合（RRF）与重排**：当启用 `hybrid_rerank` 时，系统对向量路与 BM25 路候选集按倒数排序融合公式计算综合得分：

$$\text{Score}_{\text{RRF}}(d) = \sum_{r \in \{\text{vec}, \text{bm25}\}} \frac{1}{k + \text{rank}_r(d)}$$

随后将融合候选集送入交叉编码器重排器（支持 SiliconFlow 在线重排接口与本地 BGE Reranker 双实现），输出最终有序分块列表与文档级 `retrieved_doc_ids`（供评测模块与 `qrels` 键空间对齐）。第 5 章实证对比进一步检验了 `vector` 与 `hybrid_rerank` 在不同语料规模下的真实权衡。

## 4.3 抽取—综合解耦与写作质量闸门

v1 基线暴露出的核心写作病灶在于“逐篇摘要式流水账”与“并行写节点内容重复”。VeriPaper v2 通过提示词架构解耦与零成本确定性闸门彻底重构了生成链路。

### 4.3.1 `extract` / `write` 双模板解耦与量化指标补检

系统将原有单一写作提示词拆分为 `literature_extract_system.j2` 与 `literature_executor_system.j2` 两套专用模板，并严格保留 `\n---\n` 静态系统指令与动态任务上下文边界，以最大化推理网关的前缀缓存（Prefix Cache）命中率：

- **抽取阶段（`extract`）**：强制模型不写连贯散文，而是针对每篇候选文献产出结构化证据条目（研究问题、核心方法、数据集、量化指标与局限性），并在缺少关键实验数值时触发量化指标补检，将原始分块证据池与 `records` 完整透传至下游；
- **综合阶段（`write`）**：以主题维度而非单篇文献维度组织论述。Planner 在生成多写节点计划时，为每个写节点注入 **MECE 职责边界**（`scope` 定义本节负责的子主题，`exclude` 显式排除归属其他节点的重叠议题），并结合 `include_table` 开关仅在具备可比横向维度时按需生成 Markdown 三线对比表，避免为凑篇幅强行堆砌空洞表格。

### 4.3.2 零 LLM 成本写作质量闸门与双向引用一致性审计

为避免在校验环节引入额外大模型开销与不确定性，`writing_quality.py` 实现了零 LLM 成本的确定性正则闸门（`audit_writing_quality`）：

- **逐篇流水账拦截**：通过模式匹配统计段落内连续“文献 [i] 提出了……文献 [j] 研究了……”的线性罗列次数，一旦达到阈值（`LAUNDRY_LIST_THRESHOLD = 4`）即判定未通过并退回重写；
- **机器味残留清洗**：拦截常见模板化过渡语、空洞元叙述与未替换占位符。

在此基础上，`citation_consistency.py` 执行正文与参考文献表的**双向一致性审计**（`audit_citation_alignment`）：首先通过 `extract_cited_claims()` 解析正文全部 `[E#]` 引用标记与对应断言句段，再与任务登记文献索引 `_entry_index` 及允许证据池 `allowed_chunk_ids` 进行集合比对，精准识别越界/幻觉引用与孤儿参考文献，产出 `CitationAudit` 结构化报告驱动重写或阻断导出。

> **[算法引用]**：正文引用标记抽取与双向一致性审计的完整步骤见**算法 4-4**（`academic_assets/pseudocode/algo-4-4-citation-audit.md`，源码锚点 `backend/app/orchestration/validation/citation_consistency.py::extract_cited_claims` 与 `audit_citation_alignment`）。

## 4.4 外部书目四态核验与 PDF 页码级论断溯源

确保综述“每条文献真实存在、每句论断有原文页码可查”是 VeriPaper 区别于通用大模型写作工具的核心护城河，其整体核验双链路如图 4-2 所示。



图 4-2　引用一致性审计与页码级论断核验（源文件：`academic_assets/diagrams/fig-4-2-citation-claim-verification.drawio`）

### 4.4.1 外部书目四态真实性核验

在书目元数据层，`ReferenceVerifier`（`app/knowledge/services/reference_verifier.py`）依次对接 Crossref、OpenAlex 等权威外部学术索引，采用「DOI 精确匹配优先 + 规范化标题相似度回退（`DEFAULT_SIMILARITY_THRESHOLD = 0.90`）+ 第一作者与发表年份交叉校验」的多级匹配策略，并叠加撤稿标记检查与低被引预警（发表满 `MIN_YEARS_FOR_LOW_CITATION = 2` 年且被引低于 `LOW_CITATION_THRESHOLD = 5` 时提示审慎采信）。核验结果收敛为四态结论（已验证、部分不符/待复核、未查证/疑似幻觉、已撤稿），并通过 Redis 缓存（连续故障 `CACHE_REDIS_FAILURE_THRESHOLD = 2` 次自动降级为本地内存容错）避免重复外部请求。

### 4.4.2 PDF 双栏版面清洗与页码级 `EvidenceLocator` 解析

传统 PDF 文本提取器直接按字符流顺序拼接双栏学术论文，常导致左右两栏文字错行混排，且丢弃页码与章节层级信息。VeriPaper 在 `CleanFullTextParser`（`app/knowledge/services/fulltext_parser.py`）中实现了面向学术 PDF 的结构化解析管线：

1. 逐页提取带边界框（bounding box）的文本块，调用 `_filter_blocks()` 过滤页眉、页脚与页码噪声；
2. 通过 `_has_two_columns()` 检测单/双栏版式，若为双栏则执行 `_split_columns()` 与 `_ordered_lines()` 按自然阅读顺序（左栏自上而下、再右栏自上而下）重排文本行；
3. 借助 `role_for_title()` 识别摘要、引言、方法、实验与结论等章节角色，并在递归分块时将页码区间、章节标题与图表编号写入 `doc_chunk.position` 与 `doc_chunk.chunk_meta`；
4. 检索命中后，由 `document_service.py::extract_locator_metadata()` 将原始位置字典规范化为强类型契约 `EvidenceLocator`（`page_start` / `page_end` / `section_title` / `table_ref`），透传至写节点与前端证据抽屉实现一键高亮回溯（界面实效见附录 B 图 4-3）。

> **[算法引用]**：PDF 双栏版面清洗与 `EvidenceLocator` 构建流程见**算法 4-3**（`academic_assets/pseudocode/algo-4-3-locator-parsing.md`，源码锚点 `fulltext_parser.py::CleanFullTextParser.parse_pdf` 与 `document_service.py::extract_locator_metadata`）。

### 4.4.3 论断级六态批量核验与降级容错

即便引用文献本身真实存在，大语言模型仍可能出现“夸大结论、曲解限定条件或断章取义”的隐性幻觉。为此，`ClaimVerifier`（`app/orchestration/validation/claim_verification.py`）在写节点完成后执行细粒度论断—证据核验：

1. 调用 `build_claim_evidence_list()` 将每条含 `[E#]` 的正文断言与其绑定的原文分块片段组装为 `ClaimEvidence` 对象（单条论断最多拼接 `MAX_PASSAGES_PER_CLAIM = 3` 段、每段上限 `MAX_PASSAGE_CHARS = 600` 字符、总计不超过 `MAX_EVIDENCE_CHARS_PER_CLAIM = 1200` 字符），并基于内容摘要生成幂等 `cache_key` 实现同义去重；
2. 按 `DEFAULT_BATCH_SIZE = 6` 分批、`DEFAULT_MAX_CONCURRENCY = 5` 并发调用判定模型，将每条论断归入严格的 **六态枚举 `ClaimVerdict`**：`supported`（直接支持）、`weakly_supported`（弱支持）、`overstated`（夸大范围）、`misrepresented`（曲解原意）、`contradicted`（与原文矛盾）与 `unverifiable`（证据不足无法验证）；
3. 若单批次遭遇上游接口超时或 JSON 解析异常，系统通过 `_fallback()` 将该批次安全降级标注为 `unverifiable` 而不中断主任务，最终由 `summarize_claim_checks()` 汇总写入 `review_report.claim_checks`，驱动前端证据抽屉按色标展示核验把握度与原文高亮片段。

> **[算法引用]**：论断—证据组装、缓存去重与六态批量核验逻辑见**算法 4-2**（`academic_assets/pseudocode/algo-4-2-claim-verification.md`，源码锚点 `backend/app/orchestration/validation/claim_verification.py::build_claim_evidence` 与 `ClaimVerifier.verify`）。

## 4.5 研究空白矩阵与 GB/T 7714 标准 `.docx` 渲染

为打通“综述阅读 → 选题立项 → 规范成稿”的科研闭环，VeriPaper 在正文生成之外构建了结构化研究分析与高校标准导出能力。

### 4.5.1 研究空白矩阵与自定义论文抽取表

- **研究空白矩阵（Issue #32）**：`evidence_matrix.py`（`build_evidence_matrix` / `merge_gap_records_into_matrix`）以“研究子问题 $\times$ 证据强度桶（由 `verdict_to_bucket` 映射）”构建二维矩阵，自动定位证据稀疏区与冲突区，并为每个空白单元格生成可执行补检建议（`build_suggested_query`），辅助研究者发现具备发表价值的切入点。
- **自定义论文抽取表（Issue #36）**：`TableExtractor`（`app/knowledge/services/table_extractor.py`）允许研究者自定义列维度（如基线模型、数据集、评价指标、开源链接），针对知识库或任务文献池并发执行按列检索抽取（每列精选 `TOP_CHUNKS_PER_COLUMN = 3` 片段，单源上下文上限 `MAX_CONTEXT_CHARS = 6000` 字符，默认并发 `DEFAULT_MAX_CONCURRENCY = 4`）。每个单元格（`extraction_cell`）均强制保留原文引语（`quote`）、页码定位（`locator`）与置信度，并在导出 CSV 时通过 `_safe_csv_cell()` 对 `=` / `+` / `-` / `@` 开头单元格自动转义，防范电子表格公式注入风险（界面见附录 B 图 4-4）。

### 4.5.2 GB/T 7714—2025 双语 CSL 渲染与高校标准 `.docx` 导出

在学术排版导出环节，系统通过 `CitationStyleService` 与 `TemplateService` 实现样式与内容解耦：

1. **双语 CSL 去重与重映射**：内置 GB/T 7714—2025 顺序编码制等标准样式，同时支持用户上传自定义 `.csl` 文件（大小上限 `MAX_STYLE_BYTES = 256 KB` 并执行 XML 安全准入）。导出前统一对中英文混合参考文献按 DOI/规范化标题去重，并同步重映射正文内所有上标引用编号，确保文末参考文献与正文编号严格连续、零孤儿条目；
2. **高校标准 `.docx` 模板体系**：`TemplateService`（`app/knowledge/services/template_service.py`）内置两套标准母版——`builtin:literature_review_cn_standard`（高校标准文献综述母版）与 `builtin:thesis_proposal_cn_standard`（高校标准开题报告母版），同时支持用户上传自有学院 `.docx` 母版（上限 `MAX_TEMPLATE_BYTES = 5 MB`）。渲染引擎解析 `advisor / author / body / college / major / references / title` 7 类标准占位符，自动完成中仿宋 + Times New Roman 字体映射、三线表边框渲染（顶底线 1.5pt、栏目线 0.75pt）、技术路线图插图定位与奇数页起章分页，并提供“示例文本校验模板”功能以便在正式导出前预览版式（界面见附录 B 图 4-6）。

## 4.6 本章小结

本章系统阐述了 VeriPaper 文献综述工作流与可信核验体系的五项关键技术：以四角色 DAG 编排与人工审批/降级闭环保障长流程可控性；以三轮自适应发现配合 `pgvector` + BM25 混合检索提升证据获取覆盖度；以 `extract`/`write` 解耦和零成本正则闸门根治流水账与重复段落；以四态外部书目核验、PDF 双栏页码级 `EvidenceLocator` 定位与六态 `ClaimVerdict` 批量核验构筑多层次反幻觉防线；最终通过研究空白矩阵、自定义抽取表与高校标准 `.docx` 渲染闭环交付可直接用于学术写作的结构化成果。上述机制的端到端消融表现已在第 5 章实证实验中得到量化检验。
