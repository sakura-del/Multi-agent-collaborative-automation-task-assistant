# 第 3 章 系统总体架构与工程底座实现

在明确文献综述自动化的核心痛点与相关研究边界后，本章从工程系统视角阐述 VeriPaper 的总体分层架构、零破坏关系与向量混合数据模型、双层任务状态机与人机协同恢复机制、`pgvector` 持久化迁移与双模合规语料摄入管线，以及面向生产部署的凭据加密、限流治理与可观测性底座。本章所有模块边界、表结构与工程约束均严格对应冻结版本 `thesis-exp-v2.4`（提交 `44d2f50`）。

## 3.1 设计目标与总体约束及五层架构

### 3.1.1 核心设计目标与工程约束

区别于面向闲聊问答的通用大模型套壳应用，学术文献综述工作台属于典型的**长周期、多阶段、强事实约束**的复杂任务系统。为此，VeriPaper 在架构设计阶段确立四项顶层工程约束：

1. **证据优先与可追溯**：系统所有生成论断必须绑定结构化证据对象（含原文分块或文献元数据指纹），从架构层阻断脱离证据池的自由发散；
2. **状态可观测与可恢复**：综述任务通常持续数分钟至十余分钟且跨越数十次外部模型调用，任务计划、子任务节点、事件流与中间产物必须持久化落盘，支持异常退避重试、人工审批与断点恢复；
3. **契约严格与向后兼容**：所有跨层传输契约（API 请求/响应、智能体计划图、执行结果与核验报告）均基于 Pydantic v2 启用 `ConfigDict(extra="forbid")`，拒绝静默丢弃未知字段，同时在数据库模式演进中贯彻向后兼容的零破坏原则；
4. **中文学术合规边界**：针对国内付费文献数据库（如知网、维普等），系统严禁在服务端直接爬取受版权保护的付费全文，转而通过标准题录导入、浏览器本地剪藏与用户自有 PDF 全文注入构筑合规闭环。

### 3.1.2 五层总体系统架构

基于上述目标，VeriPaper 采用前后端分离的五层分层架构（如图 3-1 所示），自顶向下依次为表现与接入层、API 网关与治理层、多智能体编排与核验层、知识检索与文献合规层以及持久化存储与外部模型层：



图 3-1　系统总体五层架构（源文件：`academic_assets/diagrams/fig-3-1-system-architecture.drawio`）

1. **表现与接入层**：前端基于 Vue 3、TypeScript 与 Tailwind CSS v4 构建单页应用（SPA），涵盖综述任务工作台（`/tasks/:taskId`）、分支对话内核（`/chat`）、PRISMA 2020 文献筛选工作台（`/tasks/:taskId/screening`）、个人知识库与自定义抽取表（`/knowledge`、`/extractions`）、参考文献库与导入（`/references/library`、`/references/import`）以及引用样式与高校 `.docx` 模板页（`/styles`、`/templates`）。另配套 Manifest V3（MV3）浏览器剪藏扩展，支持在用户本地浏览器会话中合规采集题录与摘要。前后端通过 HTTPS REST 完成控制面交互，并通过 WebSocket（`/api/v1/ws` 与 `/api/v1/tasks/{id}/ws`）实时推送任务状态跃迁与流式事件。
2. **API 网关与治理层**：后端基于 FastAPI（Python 3.12）在统一前缀 `/api/v1` 下聚合业务路由（`backend/app/api/v1/router.py`），划分为任务编排、知识与文献、导出与模板、账户与工作区四大路由组。所有入口统一经过 JWT / OAuth（Google、GitHub）及 API Key 鉴权依赖（`deps.py`）、速率限制中间件（`rate_limit_middleware.py`）与请求指标采集中间件（`metrics_middleware.py`）。
3. **多智能体编排与核验层**：由 `RuntimeContainer` 与 `TaskExecution` 承载异步运行时，通过 `TaskDAG`（`dag_engine.py`）与 `TaskScheduler`（`scheduler.py`）驱动 `PlannerAgent`、`ExecutorAgent`、`ValidatorAgent` 与 `ReviewerAgent` 四类角色协作，并辅以 `RoutineScheduler` 实现跨期定时刷新与增量记忆维护；校验侧挂载 `ClaimVerifier`、`audit_citation_alignment`、`writing_quality` 与 `evidence_matrix` 四道质量闸门（详述见第 4 章）。
4. **知识检索与文献合规层**：统一封装外部开放学术源（arXiv、OpenAlex、Crossref）、NoteExpress `.net` / RIS / BibTeX 导入器、`CleanFullTextParser` 双栏 PDF 解析器、递归分块与 `EvidenceLocator` 提取器、`HybridRetriever`（`pgvector` 持久化向量检索 + 进程内存 `BM25Index` + 重排器），以及 GB/T 7714—2025 CSL 样式与高校 `.docx` 模板渲染引擎。
5. **持久化存储与外部模型层**：采用 **PostgreSQL 17 + `pgvector`** 作为关系数据与稠密向量统一持久化底座，消除多库同步分裂；使用 **Redis 7** 承担分布式限流计数、外部核验结果缓存与事件缓冲；原始 PDF/DOCX 文件交由对象/本地文件存储（`document_storage.py`）托管；大语言模型推理、BGE-M3 向量嵌入与交叉编码器重排均通过可配置网关抽象接入，支持按用户与实验画像无侵入切换。

## 3.2 零破坏数据模型

为支撑“多智能体任务追踪 + 树形分支对话 + 页码级知识检索 + 结构化抽取”四类核心业务，VeriPaper 基于 SQLAlchemy 2.0 异步 ORM 与 Alembic 迁移机制设计了以 UUID 为主键的关系与 JSONB 混合数据模型。在系统持续迭代中，数据层坚持**零破坏演进约束**：新增可选业务属性优先通过带默认值的向后兼容列或受 Pydantic 强校验的 JSONB 负载承载，删除父级实体时通过 `ON DELETE CASCADE` 维护引用完整性，而跨领域松耦合引用（如 `extraction_table.task_id`、`task.workspace_id`）采用 `ON DELETE SET NULL` 防止级联误删。

系统的 7 张核心实体表及强关联附属子表的设计要点汇总见表 3.1，实体间主外键与基数关系如图 3-2 所示。

表 3.1　VeriPaper 核心关系数据模型与关键字段设计（对应 `backend/app/db/models/`）

| 实体表名 | 所属子域 | 主键与核心外键 | 关键结构与设计意图 |
| :--- | :--- | :--- | :--- |
| `task` | 任务编排 | PK `id`；FK `user_id → user.id`（CASCADE）、`workspace_id → workspace.id`（SET NULL） | 记录任务状态 `status`、计划版本号 `plan_version`、运行配置 `config`（JSONB）、模型快照 `model_snapshot`、最终复盘报告 `review_report` 与累计 `used_tokens` |
| `subtask` / `task_dag` *(附属)* | 任务编排 | `subtask.task_id → task.id`（N:1）；`task_dag.task_id → task.id`（1:1） | `task_dag.graph` 存储完整 DAG 拓扑；`subtask` 记录各节点 `node_id`、状态、`retry_count`/`max_retry` 及 `input_data`/`output_data`（含 `execution_result` 证据与用量） |
| `conversation` / `message` | 对话内核 | `conversation.leaf_id → message.id`（0..1）；`message.parent_id → message.id`（自引用树） | 采用**父指针树形结构**取代线性消息表，天然支持对话分叉、编辑重生成与 `leaf_id` 活跃分支切换，同时留存 `tool_calls` 与 Token 统计 |
| `knowledge_doc` / `doc_chunk` | 知识库 | `doc_chunk.doc_id → knowledge_doc.id`（N:1, CASCADE） | `knowledge_doc` 维护文档元数据 `meta_info`（含 `source_id` 映射）、索引状态 `index_status` 与共享标记；`doc_chunk` 存储分块正文、`position` 与 `chunk_meta`（页码/章节定位源数据） |
| `vector_index` *(附属)* | 检索索引 | `chunk_id → doc_chunk.id`（1:1）；`doc_id → knowledge_doc.id`（N:1） | 桥接关系分块与 `pgvector` 向量表，以 16 位规范主键 `chroma_id` 锚定唯一向量记录，并登记 `embedding_model`、`vector_dim` 与 `has_bm25_index` |
| `extraction_table` / `extraction_cell` | 抽取分析 | `extraction_table.task_id → task.id`（SET NULL）；`cell.table_id → table.id`（N:1） | 表级保存自定义列定义 `columns` 与文献源 `sources`；单元格级落盘抽取结果 `value`、原文引语 `quote`、结构化 `locator` 与置信度 `confidence` |
| `reference_library_item` | 文献管理 | PK `id`；FK `user_id → user.id`（CASCADE） | 持久化用户导入的 BibTeX/RIS/NoteExpress 题录，保留规范化 `ref_id`、`doi`、`issued_year` 与完整 CSL-JSON `payload`，可作为综述任务直连语料源 |



图 3-2　核心数据模型 E-R（源文件：`academic_assets/diagrams/fig-3-2-core-er.drawio`）

## 3.3 任务状态机与人机协同恢复

长周期多智能体任务的可靠性高度依赖清晰的状态转移边界。VeriPaper 将状态管理拆分为**任务级状态机**（`contracts.py::TaskStatus`）与**子任务级状态机**（`task_state.py::SubtaskStatus`）两层协同运作：

- **任务级生命周期**：涵盖 `planning → waiting_approval → running → completed` 主链路，以及 `paused`、`waiting_human`、`failed` 与 `cancelled` 异常与人工协同分支。其中 `paused_from_status` 字段用于记录暂停前所处阶段，确保用户恢复暂停任务时精准回到原状态机节点。
- **子任务级生命周期**：遵循 `pending → ready → running → validating → completed` 的严格有向跃迁；异常分支允许 `running / validating → failed → retrying → ready` 闭环重试，或经 `failed → waiting_human` 挂起等待人工介入；终态集合严格收敛为 `TERMINAL_STATUSES = {completed, terminated, cancelled}`，任何非法跨态跃迁均会被状态机守卫直接拒绝。

围绕人机协同恢复与资源防泄漏，系统实现了两项关键底座保障：

1. **事件溯源与原子快照**：任务执行过程中的每次状态切换、节点结果、重试记录均作为有序事件持久化，前端与实验执行器（`TaskExecutionExecutor`）可通过 `events_after(task_id, cursor)` 增量拉取完整执行轨迹，实现断线重连零丢失与事后全量审计。
2. **全终态与人工挂起配额结算**：早期原型仅在 `completed` 路径结算用户已消耗 Token 与任务配额，导致频繁取消或中途失败的异常任务存在配额漏计风险。当前冻结版本在 `completed`、`failed`、`cancelled` 与 `waiting_human` 四条出口统一触发用量聚合（`sum_actual_tokens`）与配额结算，既保证了资源治理闭环，也确保用户在人工介入恢复后能看到精确的累计成本账单。

## 3.4 `pgvector` 存储迁移与双模合规语料摄入

### 3.4.1 从进程内 Chroma 到持久化 `pgvector` 的存储迁移与双主键自愈

VeriPaper 早期原型曾采用嵌入式 Chroma 作为向量检索后端，但在多进程部署与自动化评测中暴露出两类结构性缺陷：一是进程内模式在“语料入库进程 → 任务运行进程”切换时索引随内存丢失，极易造成“零命中伪装成检索效果差”的静默故障；二是独立向量文件与 PostgreSQL 事务隔离，删除文档或回滚事务时容易产生脏向量残留。

为此，系统在 `backend/app/knowledge/services/vector_backends/pgvector_backend.py` 中实现了 `PgVectorBackend`，将向量存储全面迁移至 PostgreSQL 17 + `pgvector`（HNSW 索引），并与关系表 `knowledge_doc`、`doc_chunk`、`vector_index` 共享同一数据库事务边界。此外，针对迁移过渡期排查出的「`VectorIndex.chroma_id`（16 位十六进制）与 `DocChunk.id`（36 位 UUID）双主键重复写入导致向量数翻倍（15,860 vs 7,930）并腰斩 Top-K 有效召回窗口」的工程缺陷，系统在 `_plan_vector_reconcile()` 与 `_reconcile_vector_index()` 中建立了**规范主键对账自愈机制**：启动校验时统一以 `VectorIndex.chroma_id` 为规范主键，自动补写缺失分块并幂等清理历史重复 UUID 副本，同时在评测脚本中对 `RAG__VECTOR_BACKEND=pgvector` 施加硬锁，彻底消除索引漂移。

### 3.4.2 双模合规语料摄入链路

针对中文学术文献（如知网 CNKI、维普、万方）受限于商业数据库付费墙与反爬协议、无法在服务端直接拉取全文的现实约束，VeriPaper 设计了「开放元数据源 + 用户本地合规语料」双模摄入体系：

1. **多格式题录导入与浏览器剪藏**：支持 NoteExpress `.net`、RIS、BibTeX 带摘要批量解析入库（`reference_library_item`），并配套 MV3 浏览器扩展，由研究者在已授权的本地浏览器页面主动点击剪藏元数据与摘要，服务端绝不发起针对付费数据库的越权抓取；
2. **`manual_collect` / `strict_corpus` 锁定语料与全文自动配对**：当任务开启手工语料锁定模式时，`TaskCorpusService`（`backend/app/orchestration/services/task_corpus.py`）将待综述文献清单固化在 `corpus_items` 中，并通过 DOI 精确比对、规范化标题相似度与文件名词干匹配（`MATCH_THRESHOLD = 0.72`），将用户后续上传至个人知识库的本地 PDF 自动配对至对应题录；进入写节点前，`UserFulltextEvidenceService` 将已就绪全文分块与页码定位注入证据池，使中文付费文献在不触碰任何版权红线的前提下同样享有页码级论断溯源能力。

## 3.5 BYOK 加密、限流配额、前缀缓存与可观测性

在生产治理层面，系统摒弃与学术主线无关的复杂商业运营逻辑，将工程重心收敛于以下四项核心基础设施机制（套餐配额分档与开放 API 门禁策略仅作为上层业务规则复用底层计数接口，不占用正文篇幅）：

1. **BYOK 凭据 AES-256-GCM 认证加密**：针对用户自带大模型 API Key（`llm_credential`）与文献数据源凭据（`data_source_credential`），`CredentialCipher`（`backend/app/security/credential_cipher.py`）采用 **AES-256-GCM（AEAD）** 算法进行落盘加密，并将所属用户的 `user_id` 绑定为关联认证数据（Associated Authenticated Data, AAD）。该设计一方面确保明文密钥“只进不出”（接口仅返回脱敏尾号），另一方面从密码学上阻断了跨租户密文替换攻击。
2. **多维度速率限制与防刷治理**：`RateLimitMiddleware`（`backend/app/api/rate_limit_middleware.py`）基于 Redis 对认证入口、任务提交与重资源导出端点实施按路由标签（`route_rule_label`）与客户端身份隔离的速率限制（例如登录接口严格限制为 5 次 / 3600 s，防止暴力破解与恶意刷量），并在超限时返回标准 `429 Too Many Requests` 与重试窗口提示。
3. **提示词前缀缓存优化**：鉴于多智能体工作流在同一任务内会高频复调同类系统提示词，系统在所有 `literature_*_system.j2` 模板中强制保留 `\n---\n` 静态指令区与动态上下文区分隔边界，保证上游推理网关对静态前缀实现稳定 KV-Cache 命中，降低长文综述的输入 Token 延迟与计费开销。
4. **Owner-Scoped 可观测性看板**：`backend/app/api/v1/endpoints/observability.py` 为每个租户提供隔离的任务健康与成本总览端点，实时聚合 8 项核心运行指标——任务总数、各状态分布（`completed` / `failed` / `cancelled` / `waiting_human` 及动态 `by_status`）、终态任务数、真实成功率、累计 Token 消耗、有效任务均耗 Token、前缀缓存命中 Token 数与前缀缓存命中率（以总输入 Token 为分母），为性能调优与实验诊断提供直接数据支撑。

## 3.6 本章小结

本章完成了 VeriPaper 系统总体架构与工程底座的阐述。通过五层职责清晰的分层设计、支持树形对话与页码定位的零破坏关系模型、任务/子任务双层状态机与全终态配额结算，系统为长周期多智能体协作提供了稳定的运行环境；通过 `Chroma → pgvector` 持久化迁移、规范主键对账自愈以及面向中文文献的双模合规摄入链路，系统在保证检索可复现性的同时严守学术版权边界；辅以 AES-256-GCM 租户绑定加密、Redis 速率限制、提示词前缀缓存与可观测性指标体系，构筑了可支撑第 4 章核心算法与第 5 章 120-run 大规模受控实验的坚实工程底座。
