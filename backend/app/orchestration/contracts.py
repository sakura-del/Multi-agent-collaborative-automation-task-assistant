"""编排运行时共享契约（Plan 2 Task 1）。

这些模型是 HTTP 层、编排层与持久化层之间的唯一定义：
- 任务状态与命令枚举
- 结构化规划（TaskPlan / PlanNode）
- 节点执行结果、校验报告、复盘报告
- 证据引用与任务事件

约束：所有模型 `extra="forbid"`，避免上游静默丢弃未知字段。
"""

from __future__ import annotations

from datetime import date, datetime
from enum import StrEnum
from typing import Any, Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, HttpUrl, model_validator


class TaskStatus(StrEnum):
    """任务生命周期状态，对齐 TASK.status。"""

    CREATED = "created"
    PLANNING = "planning"
    WAITING_APPROVAL = "waiting_approval"
    RUNNING = "running"
    REVIEWING = "reviewing"
    COMPLETED = "completed"
    PAUSED = "paused"
    RETRYING = "retrying"
    WAITING_HUMAN = "waiting_human"
    FAILED = "failed"
    CANCELLED = "cancelled"


#: 任务列表的状态分组（**必须与前端 `utils/task-status.ts` 完全一致**）。
#:
#: HTTP 列表端点与 Agent 工具共用这一份：两边各写一份会让
#: 「待我确认 3」与筛出来的条数对不上（历史真实缺陷）。
STATUS_GROUPS: dict[str, tuple[str, ...] | None] = {
    "all": None,
    "needs_me": ("waiting_approval", "waiting_human", "paused"),
    # active = 非终态且不需要用户操作（与前端 isActive 同义）
    "active": ("created", "planning", "running", "reviewing", "retrying"),
    "done": ("completed",),
    # ended = 终态但未成功（执行失败 / 已终止）。
    # 四个分组必须**覆盖全部状态**：缺了 ended，「全部」就比各分组之和多出
    # 失败/取消的任务，用户查不到这些任务的去向（Issue #188：166 vs 138）。
    "ended": ("failed", "cancelled"),
}


class TaskCommand(StrEnum):
    """人工控制命令。"""

    PAUSE = "pause"
    RESUME = "resume"
    CANCEL = "cancel"
    RETRY_NODE = "retry_node"
    SUPPLY_INPUT = "supply_input"
    REPLAN = "replan"
    """退回规划阶段重新生成规划（规划失败、或想换一版规划时用）。

    与 `retry_node` 的区别：`retry_node` 要求子任务已存在，所以**规划失败
    （还没有 DAG）时它只能 404**；`replan` 不依赖任何节点，是「重新规划」的唯一入口。
    """


class EvidenceLocator(BaseModel):
    """原文细粒度定位（Issue #35）：仅对全文分片有效，外部题录/摘要保持 None。"""

    model_config = ConfigDict(extra="forbid")

    page_start: int | None = Field(default=None, ge=1)
    page_end: int | None = Field(default=None, ge=1)
    section_title: str | None = Field(default=None, max_length=160)
    table_ref: str | None = Field(default=None, max_length=64)


class Evidence(BaseModel):
    """一条可回溯证据：绑定文档/分块/来源 URL 与原文片段。

    ## 两类证据不能混用（2026-10-26 引用库遗留计划 §3.1）

    - ``excerpt``：来自知识库分块的**原文片段**，可支撑「作者指出……」这类陈述；
    - ``metadata``：来自文献检索结果的**书目元数据**（题名/作者/年份/URL），
      **不含原文**，只能支撑「存在这样一篇文献」这类陈述。

    引入 ``metadata`` 的原因：文献源（引用库/arXiv）检索到的记录此前从不进入
    证据池 —— 证据只从用户知识库构造。结果引用库任务即使有 20 篇文献，
    ``extract``/``write`` 节点仍在没有证据的情况下写作。

    为什么不给 ``metadata`` 编一个摘要：CSL 条目里没有摘要字段，编出来就是假数据
    （AGENTS §5 #28：契约能防「少填」，防不住「填假的」）。
    """

    model_config = ConfigDict(extra="forbid")

    doc_id: UUID | None = None
    chunk_id: UUID | None = None
    source_url: HttpUrl | None = None
    doc_title: str | None = None
    """来源文档标题（知识库 `KnowledgeDoc.title` 或检索题名，用于去重归并参考文献，P0-5）。"""
    excerpt: str = Field(min_length=1, max_length=2000)
    kind: Literal["excerpt", "metadata"] = "excerpt"
    """证据类型；默认 ``excerpt`` 以保持既有知识库证据 100% 向后兼容。"""
    locator: EvidenceLocator | None = None
    """原文页码/章节/图表定位（Issue #35）；仅 kind='excerpt' 时填充。"""


class EvidenceContext(BaseModel):
    """owner-scoped 证据上下文：稳定标记文本 + 结构化证据列表（Plan 3 Task 2）。"""

    model_config = ConfigDict(extra="forbid")

    text: str
    evidence: list[Evidence]
    insufficient: bool
    query: str


class PlanNode(BaseModel):
    """规划出的 DAG 节点。"""

    model_config = ConfigDict(extra="forbid")

    id: str = Field(pattern=r"^[a-z][a-z0-9_-]{0,31}$")
    type: Literal["search", "extract", "write", "validate", "review"]
    title: str = Field(min_length=1, max_length=256)
    dependencies: list[str] = Field(default_factory=list)
    input: dict[str, Any] = Field(default_factory=dict)
    required_evidence: int = Field(default=1, ge=0, le=50)


class TaskPlan(BaseModel):
    """结构化任务规划：用户确认后按此生成 DAG。"""

    model_config = ConfigDict(extra="forbid")

    version: int = Field(ge=1)
    topic: str = Field(min_length=5, max_length=200)
    research_questions: list[str] = Field(min_length=1, max_length=10)
    search_queries: list[str] = Field(min_length=1, max_length=20)
    acceptance_criteria: list[str] = Field(min_length=1, max_length=20)
    nodes: list[PlanNode] = Field(min_length=1, max_length=50)


class ExecutionResult(BaseModel):
    """单个 DAG 节点的执行结果。"""

    model_config = ConfigDict(extra="forbid")

    node_id: str
    content: str
    evidence: list[Evidence] = Field(default_factory=list)
    #: 与 ``evidence`` 一一对应的**节点局部**引用编号（Issue #17）。
    #:
    #: executor 只保留被正文引用的证据，但正文里的 [E#] 是局部编号——
    #: 复盘要把它重写成全局编号，就必须知道每条证据在节点证据池里的原编号。
    #: 空列表 = 历史负载（复盘退化为按列表顺序编号）。
    cited_indices: list[int] = Field(default_factory=list)
    artifacts: list[dict[str, Any]] = Field(default_factory=list)
    warnings: list[str] = Field(default_factory=list)
    duration_ms: int = Field(ge=0)
    prompt_tokens: int = Field(default=0, ge=0)
    completion_tokens: int = Field(default=0, ge=0)
    node_type: str = ""
    """节点类型（search/extract/write/validate/review），Issue #7 起由工作流填写。

    复盘用它区分**作者正文**（extract/write）与**机械汇总**（search/validate/review）：
    后者内容是其他节点输出的拼接，若并入正文会造成大面积重复。
    历史持久化负载没有该键，缺省空串表示「无法判定」，复盘保持既有行为。
    """

    content_role: str = ""
    """内容角色（authored/aggregated，Issue #7）：显式标注时优先于 `node_type` 推断。

    缺省空串表示未标注，由复盘按 `node_type` 判定。
    """

    stats: dict[str, Any] = Field(default_factory=dict)
    """节点级附加统计（全文获取 Phase A · Task 7）。

    检索节点写 ``{"fulltext_summary": {...}}``：全文抓取的 attempted / succeeded /
    fallback_metadata / scanned_skipped / failed 五个计数。缺省空字典保证历史
    持久化负载（无该键）仍可反序列化。
    """


class ValidationCheck(BaseModel):
    """单条校验项。"""

    model_config = ConfigDict(extra="forbid")

    name: str
    passed: bool
    message: str
    advisory: bool = False
    """true 表示「仅供参考」：结论写入报告供审计，但不参与 passed / score 判定。

    Issue #3 引用真实性核验默认走 advisory（外部源不可用时避免误伤任务），
    历史持久化负载没有该键，缺省 false 保持既有语义。
    """


#: 论断级核验结论（Issue #31 Phase 2）。
#:
#: 六种判定：有证据直接支持 / 支持但偏弱 / 表述夸大 / 曲解原意 /
#: 与证据矛盾 / 无法核验（含只有题录或摘要、看不到该细节）。
ClaimVerdict = Literal[
    "supported",
    "weakly_supported",
    "overstated",
    "misrepresented",
    "contradicted",
    "unverifiable",
]


class ClaimCheckResult(BaseModel):
    """单条论断的核验结论（Issue #31 Phase 2）。

    `claim_id` 由抽取阶段生成、带节点前缀（``{node_id}:c{n}``），
    复盘把它重写成最终正文的全局引用编号后仍保持稳定，前端据此定位。
    """

    model_config = ConfigDict(extra="forbid")

    claim_id: str = Field(min_length=1, max_length=80)
    sentence_text: str = Field(min_length=1, max_length=2000)
    #: 引用编号（``E3`` 形式，与正文 ``[E3]`` 对应；不带方括号）
    cited_ref_ids: list[str] = Field(default_factory=list, max_length=20)
    verdict: ClaimVerdict
    confidence: float = Field(ge=0.0, le=1.0)
    #: 原文中最相关的精确子句，供前端高亮（找不到时为空）
    evidence_quote: str | None = Field(default=None, max_length=1000)
    rationale: str = Field(default="", max_length=1000)
    suggested_fix: str | None = Field(default=None, max_length=1000)
    #: ``abstract_only`` = 只有题录/摘要、没有全文分片（此时「看不出该细节」只能判 unverifiable）
    evidence_scope: Literal["full_text", "abstract_only"] | None = None
    #: 命中 quote 所在的完整片段（前端据此展示上下文并做模糊高亮）
    evidence_passage: str | None = Field(default=None, max_length=2000)
    #: 命中片段在原文中的页码/章节/图表定位（Issue #35）
    locator: EvidenceLocator | None = None


class ValidationReport(BaseModel):
    """校验 Agent 输出：是否通过、评分、重试建议。"""

    model_config = ConfigDict(extra="forbid")

    passed: bool
    score: float = Field(ge=0, le=100)
    checks: list[ValidationCheck]
    retryable: bool
    feedback: str
    #: 论断级核验明细（Issue #31 Phase 2）；空列表 = 未执行（无引用/未启用 LLM）
    claim_checks: list[ClaimCheckResult] = Field(default_factory=list)
    #: 完全支持率（0–1）；None = 没有可核验的论断
    supported_rate: float | None = Field(default=None, ge=0.0, le=1.0)
    #: 非 supported 的论断数（weakly/overstated/misrepresented/contradicted/unverifiable）
    flagged_claims_count: int = Field(default=0, ge=0)
    #: 参考文献中带撤稿标记的条数（Issue #31 Phase 1 的 quality_flags）
    retracted_refs_count: int = Field(default=0, ge=0)


#: 研究空白矩阵的证据强度分桶（Issue #32 Phase 3）。
EvidenceStrengthBucket = Literal["strong", "weak_or_caveat", "conflicting", "gap"]


class EvidenceMatrixCell(BaseModel):
    """研究空白矩阵单个格子：某研究子问题 × 某证据强度桶的聚合结论。"""

    model_config = ConfigDict(extra="forbid")

    question_index: int = Field(ge=0)
    bucket: EvidenceStrengthBucket
    claim_ids: list[str] = Field(default_factory=list)
    ref_indices: list[int] = Field(default_factory=list)
    evidence_kind: Literal["excerpt", "metadata", "none"] = "none"
    summary: str = Field(default="", max_length=400)
    suggested_query: str | None = Field(default=None, max_length=300)


class EvidenceMatrix(BaseModel):
    """研究空白矩阵（子问题行 × 四档证据强度列）。"""

    model_config = ConfigDict(extra="forbid")

    questions: list[str] = Field(default_factory=list)
    cells: list[EvidenceMatrixCell] = Field(default_factory=list)


class ReviewReport(BaseModel):
    """复盘 Agent 输出：最终报告、参考文献、评分与统计。"""

    model_config = ConfigDict(extra="forbid")

    final_markdown: str
    bibliography: list[dict[str, Any]]
    scores: dict[str, float]
    issues: list[str]
    stats: dict[str, Any]
    #: 论断级核验明细（Issue #31 Phase 2），引用编号已重写为最终正文的全局编号
    claim_checks: list[ClaimCheckResult] = Field(default_factory=list)
    claim_stats: dict[str, Any] = Field(default_factory=dict)
    #: 研究空白矩阵（Issue #32 Phase 3）；旧报告缺省为 None，保持零破坏兼容
    evidence_matrix: EvidenceMatrix | None = None


class TaskEvent(BaseModel):
    """对客户端可见的任务事件（按 event_id 递增回放）。"""

    model_config = ConfigDict(extra="forbid")

    event_id: int
    task_id: UUID
    subtask_id: UUID | None = None
    event_type: str
    status: str
    occurred_at: datetime
    payload: dict[str, Any] = Field(default_factory=dict)


#: 预设工作流标识（Issue #32）：文献综述 / 研究空白分析 / 验证引用 / 引文滚雪球。
#: Phase 2（2026-11-27）新增开题报告：可独立创建，也可从已完成的文献综述一键衍生。
WorkflowPreset = Literal[
    "literature_review",
    "research_gaps",
    "verify_citations",
    "citation_snowballing",
    "thesis_proposal",
]
#: 引文滚雪球扩展方向：双向 / 向后查参考文献 / 向前查施引文献
SnowballDirection = Literal["both", "backward", "forward"]


# ===== 任务调用契约（HTTP 层映射，编排层不依赖 app.schemas）=====


class LiteratureReviewRequest(BaseModel):
    """文献综述任务提交请求（HTTP TaskCreate 映射到此）。"""

    model_config = ConfigDict(extra="forbid")

    topic: str = Field(min_length=5, max_length=200)
    keywords: list[str] = Field(default_factory=list, max_length=10)
    search_queries: list[str] = Field(default_factory=list, max_length=5)
    """AI 生成的分面检索式（2026-11-30 自适应检索计划 §3.1）。

    非空时检索节点直接用它做 R1/R2 的检索式来源（不再只取计划里的第一条）；
    为空时沿用计划 LLM 给出的 ``search_queries``（历史行为）。
    """
    workflow_preset: WorkflowPreset = "literature_review"
    #: Issue #87 主线 B：写作阶段综合组织模式。
    #: `thematic`（默认）保持既有「按技术流派/主题综合」；`consensus_debate` 要求每个
    #: 主题小节按「领域共识 → 核心分歧 → 开放问题与失效边界」三段组织。
    synthesis_style: Literal["thematic", "consensus_debate"] = "thematic"
    #: 开题报告（thesis_proposal）的衍生来源：已完成的文献综述任务 ID（Phase 2）。
    #: 提交时校验归属与完成态；非空时把源综述的研究空白与基线摘要写入
    #: `task.config["inherited_context"]`，规划期作为继承上下文注入。
    source_task_id: UUID | None = None
    #: 验证引用模式（verify_citations）下的待核验草稿正文（含 [E#] 或参考文献列表）
    draft_text: str | None = Field(default=None, max_length=30000)
    #: Issue #85：从「选题构思卡片」带入开题报告的任务上下文（痛点/机制/验证思路摘要）。
    #: 只作为规划期需求文本的一部分，不改变任务契约的其它语义。
    idea_summary: str | None = Field(default=None, max_length=2000)
    #: 引文滚雪球模式（citation_snowballing）下的种子论文 DOI 或标题（选填，最多 5 篇）
    seed_dois: list[str] = Field(default_factory=list, max_length=5)
    snowball_direction: SnowballDirection = "both"
    date_from: date | None = None
    date_to: date | None = None
    max_documents: int = Field(default=20, ge=1, le=50)
    output_language: Literal["zh", "en"] = "zh"
    # Issue #4：引用样式在**渲染期**生效（不再只是提示词）。取值由
    # `app.tools.csl.styles.StyleRegistry` 提供（含 "gbt7714" 别名 → "gbt7714-2025-numeric"）；
    # 这里放宽为字符串以便新增样式不必改契约，未知样式在渲染时给出明确错误。
    citation_style: str = Field(default="gbt7714", min_length=1, max_length=64)
    document_ids: list[UUID] = Field(default_factory=list, max_length=50)
    offline_dataset: bool = False
    offline_manifest: str | None = Field(default=None, max_length=300)
    """离线语料清单路径（Issue #48 Phase 2A）。

    仅当 ``offline_dataset=True`` 时生效。允许值必须在
    ``backend/evaluation/datasets/corpora/`` 目录内（服务端白名单校验），用于
    消融实验的跨领域语料（ai / software_engineering / education_technology）。
    为 ``None`` 时沿用产品内置演示语料（``demo_data/literature_review/manifest.json``）。
    """
    reference_library: bool = False
    """是否用**用户自己的引用库**作为文献源（2026-10-26 引用库计划 §3.3）。

    ``True`` 时检索节点从 `reference_library_item` 取文献，**完全不外呼** ——
    天然可复现，且引用的都是用户自己挑过的文献。

    与 ``offline_dataset`` 的区别：离线清单是**产品内置的演示语料**（固定 10 篇），
    引用库是**用户导入的**（BibTeX/RIS）。两者同时为真时以引用库为准
    （用户显式选择优先），并在日志里记 warning。
    """
    literature_sources: list[str] | None = Field(default=None, max_length=6)
    """本次任务使用的文献检索源（Issue #67）。

    ``None`` / 空 = 平台默认（中文任务且配置 WFDATA_APP_KEY 时「万方 + OpenAlex」，
    否则「arXiv + OpenAlex」）。允许值见
    ``app.tools.literature.source_registry.SOURCE_ALIASES``。
    """
    verify_references: bool | None = None
    """本任务是否做外部引用核验（Issue #3）。

    - ``None``（默认）：沿用全局配置——离线清单任务零外呼（R6），在线任务核验；
    - ``True``：本任务强制核验，**即使离线**（核验结论有 7 天缓存兜底），
      用于让「引用可核验」在离线演示中可见；
    - ``False``：本任务强制跳过核验。
    """
    full_text: bool = True
    """是否自动抓取 OA 正文（Issue #73）。离线任务 / reference_library 模式自动跳过。"""

    corpus_mode: Literal["auto_search", "manual_collect"] = "auto_search"
    """文献来源模式（2026-11-30 语料锁定计划 §3.1）。

    - ``auto_search``（默认）：按检索源自动检索文献（原有行为）；
    - ``manual_collect``：用户**手工收集**文献清单并在任务里锁定 ——
      创建后任务直接停在 ``waiting_human``（``_waiting_reason="corpus_upload"``），
      用户在「语料」面板补充条目、上传并配对全文后再确认启动规划。
    """

    strict_corpus: bool = False
    """是否严格锁定语料（语料锁定计划 §3.2，确认后由服务端置真）。

    为 ``True`` 时：检索节点只用 ``task.config["corpus_items"]`` 构造的
    ``LockedCorpusSource``（零外呼、绝不回退外部源），知识库证据严格限定
    ``task.config["locked_document_ids"]``，且不抓取 OA 正文、不做外部引用核验。
    创建请求允许显式传 ``True`` 以便脚本化预置清单；正常流程由
    ``POST /tasks/{task_id}/corpus/confirm`` 写入。
    """

    # ===== 实验画像开关（2026-10-22 实验矩阵）=====
    #
    # ## 为什么放在请求契约而不是全局配置
    #
    # 120 次实验要跑四种画像。若用全局配置，每次切换都要重启进程，
    # 且并发跑不同画像会互相污染。放契约里，每个 run 的 `config.json`
    # 天然记录了开关取值 —— 可复现、可并发、可追溯。
    #
    # ## 为什么默认全开
    #
    # 网页用户不传这些字段时必须得到**完整能力**（检索 + 校验 + 复盘），
    # 与改造前一致。任一默认关闭都会让既有用户静默降级。

    retrieval_mode: Literal["none", "vector", "hybrid_rerank"] = "hybrid_rerank"
    """检索模式（实验消融维度）。

    - ``none``：不检索，仅用冻结清单（对应 `single_agent_no_rag` / `multi_agent_no_rag`）；
    - ``vector``：向量检索（`multi_agent_vector_rag`）；
    - ``hybrid_rerank``：向量 + 关键词混合 + 重排（`multi_agent_hybrid_rerank`，默认）。
    """

    validation_enabled: bool = True
    """是否执行 `validate` 节点（引用校验与完整性检查）。

    关闭后 `validate` 节点仍会被**规划**（`REQUIRED_NODE_TYPES` 契约要求），
    但执行期直接返回通过、不调用 LLM。这样 DAG 结构一致，只改变执行行为 ——
    实验对比才干净。
    """

    review_enabled: bool = True
    """是否执行 `review` 节点（复盘与最终正文生成）。

    关闭后 `review` 节点用上游 `write` 节点的输出作为最终正文，不调用 LLM。
    同上：仍被规划，只跳过执行。
    """

    @model_validator(mode="after")
    def _validate_preset_inputs(self) -> LiteratureReviewRequest:
        """按预设校验必填输入：verify_citations 需草稿或知识库文档，其余模式需至少 1 个关键词。"""
        if self.offline_manifest and not self.offline_dataset:
            raise ValueError("offline_manifest 仅在 offline_dataset=true 时可用")
        if self.workflow_preset == "verify_citations":
            has_draft = bool((self.draft_text or "").strip())
            if not has_draft and not self.document_ids:
                raise ValueError("验证引用模式需提供待核验草稿（draft_text）或至少一篇知识库文档")
            if not self.keywords:
                self.keywords = ["引用核验"]
        elif self.workflow_preset == "citation_snowballing":
            self.seed_dois = [item.strip() for item in self.seed_dois if item.strip()][:5]
            if not self.keywords and self.seed_dois:
                self.keywords = list(self.seed_dois[:5])
            if len(self.keywords) < 1:
                raise ValueError("keywords 或 seed_dois 至少需要提供 1 项")
        elif self.workflow_preset == "thesis_proposal":
            # 开题报告：全新选题需关键词；从已完成综述衍生时关键词可省略（由继承上下文补足）
            if len(self.keywords) < 1 and self.source_task_id is None:
                raise ValueError(
                    "开题报告需提供 keywords，或从已完成的文献综述衍生（source_task_id）"
                )
        elif len(self.keywords) < 1:
            raise ValueError("keywords 至少需要 1 个关键词")
        return self


class TaskControlRequest(BaseModel):
    """人工控制命令（HTTP TaskControl 映射到此）。"""

    model_config = ConfigDict(extra="forbid")

    command: TaskCommand
    node_id: str | None = None
    input: dict[str, Any] | None = None

    @model_validator(mode="after")
    def _validate_command_payload(self) -> TaskControlRequest:
        if self.command is TaskCommand.RETRY_NODE and not self.node_id:
            raise ValueError("retry_node 需要 node_id")
        if self.command is TaskCommand.SUPPLY_INPUT and not self.input:
            raise ValueError("supply_input 需要非空 input")
        return self


class SubtaskSnapshot(BaseModel):
    """任务快照中的子任务条目。"""

    model_config = ConfigDict(extra="forbid")

    node_id: str
    title: str
    status: str
    retry_count: int = 0
    started_at: datetime | None = None
    completed_at: datetime | None = None
    output: dict[str, Any] | None = None
    error: str | None = None


class TaskListSummary(BaseModel):
    """任务列表条目：**只有**列表页需要的列。

    为什么不复用 TaskSnapshot：构造快照会连带取 subtasks / plan /
    final_output，列表页全部用不上，却把一次列表变成 ~90 条 SQL ——
    迁移到 Supabase 后每条 SQL 有 ~380ms 网络往返，实测 34s（前端 15s 超时）。
    """

    model_config = ConfigDict(extra="forbid")

    task_id: UUID
    status: str
    title: str
    plan_version: int = 0
    revision: int = 0
    created_at: datetime | None = None
    updated_at: datetime | None = None


class ModelSelectionSnapshot(BaseModel):
    """任务创建时选择的模型快照（Issue #15 BYOK）。

    存快照而不是只存外键：用户删掉凭据后外键变 NULL，历史任务仍然要能回答
    「这篇综述是用什么模型写的」——这是可复现性的一部分。
    """

    model_config = ConfigDict(extra="forbid")

    credential_id: UUID | None = None
    name: str
    provider: str
    model: str
    base_url: str | None = None
    context_window: int | None = None
    """创建任务时的上下文窗口声明（token）；None = 当时未填写。"""
    max_output_tokens: int | None = None
    """创建任务时的单次输出上限（token）；None = 当时沿用厂商默认。"""
    is_byok: bool = True


class TaskSnapshot(BaseModel):
    """任务状态快照：供查询、断线重连与前端轮询使用。"""

    model_config = ConfigDict(extra="forbid")

    task_id: UUID
    status: str
    title: str
    plan_version: int = 0
    revision: int = 0
    plan: dict[str, Any] | None = None
    subtasks: list[SubtaskSnapshot] = Field(default_factory=list)
    artifacts: list[dict[str, Any]] = Field(default_factory=list)
    review_report: dict[str, Any] | None = None
    model: ModelSelectionSnapshot | None = None
    """本任务使用的模型；None = 平台模型（存量任务的默认值）。"""
    actual_provider: str | None = None
    """回退平台后实际使用的厂商（Issue #28）；None = 未发生过回退。"""
    actual_model: str | None = None
    """回退平台后实际使用的模型名（Issue #28）；None = 未发生过回退。"""
    #: 综述正文（Markdown）。**必须随快照下发** —— 开放 API / MCP 直接消费它：
    #: `app/mcp/tools.py::get_task_output` 读 `snapshot["final_output"]`，
    #: `get_task_status` 用 `bool(final_output)` 判断「有没有产出」。
    #:
    #: 曾经漏掉过：执行层会**写入** `task.final_output`，但契约里没有这个字段
    #: （且 `extra="forbid"`），序列化时被静默丢弃 → MCP 永远返回 `markdown: null`、
    #: 永远提示「尚无产出」。既有测试用手写 dict 替身伪造了这个字段，所以全绿。
    #:
    #: `None`（而非空串）表示「还没产出」，调用方靠它区分状态。
    final_output: str | None = None
    error: str | None = None
    """任务级失败原因（仅 status == 'failed' 时填充，其余为 None）。"""
    waiting_reason: str | None = None
    """任务等待人工介入原因（仅 status == 'waiting_human' 时填充，其余为 None）。"""
    workflow_preset: str | None = None
    """工作流预设标识（来自 task.config['workflow_preset']）。"""
    queue_position: int | None = None
    """排队位次（Issue #172）：1 = 队首；不在持久队列中为 None。"""
    queue_estimated_wait_seconds: int | None = None
    """按位次粗估的等待秒数（Issue #172）；排错/无位次时为 None。"""
    created_at: datetime | None = None
    updated_at: datetime | None = None
