"""文献综述场景编排（Plan 3 Task 3）。

五个外部缝（供 TaskExecution / 测试使用）：

    plan(task) -> TaskPlan                    规划 + 文献契约校验（一次修复）
    prepare_node(task, node) -> dict          证据上下文与查询准备
    execute_node(task, node) -> ExecutionResult  search 走 arXiv；extract/write 走证据约束执行
    validate_node(task, result) -> ValidationReport
    review(task, results) -> ReviewReport       只基于已持久化结果组装

约束：
- 计划必须含五类节点、至少一个终端 review、每个 write 依赖 extract、3–10 个研究问题；
- 契约不满足只做一次修复请求，仍失败抛 `HumanActionRequiredError`（转 WAITING_HUMAN）；
- validate/review 节点不调用任意工具；
- 证据只来自 `LiteratureContextBuilder`（owner-scoped），引用标记必须落在证据范围内。
"""

from __future__ import annotations

import inspect
import re
from collections.abc import Awaitable, Callable
from typing import Any
from uuid import UUID

from pydantic import ValidationError as PydanticValidationError

from app.core.config import get_settings
from app.core.exceptions import HumanActionRequiredError, UpstreamTemporaryError
from app.core.logging import get_logger
from app.knowledge.services.citation_validator import ContentRole
from app.knowledge.services.reference_verifier import candidates_from_artifacts
from app.llm.router import node_type_scope
from app.orchestration.agents.planner import PlannerAgent, PlannerPlanInvalidError
from app.orchestration.base_agent import BaseAgent
from app.orchestration.contracts import (
    Evidence,
    ExecutionResult,
    PlanNode,
    ReviewReport,
    TaskPlan,
    ValidationCheck,
    ValidationReport,
)
from app.orchestration.dag_engine import DAGCycleError, TaskDAG
from app.orchestration.services.adaptive_retrieval import (
    AdaptiveRetriever,
    BilingualSearcher,
    dedupe_records,
)
from app.orchestration.services.literature_evidence import metadata_evidence
from app.orchestration.services.retrieval_relevance import RelevanceScorer
from app.orchestration.services.user_fulltext_evidence import UserFulltextEvidenceService
from app.orchestration.validation.writing_quality import audit_writing_quality
from app.orchestration.workflows.prompts import (
    render_executor_prompt,
    render_planner_prompt,
)
from app.tools.literature.locked_corpus_source import corpus_item_to_record
from app.tools.literature.models import (
    MAX_SEARCH_RESULTS,
    MIN_SEARCH_RESULTS,
    LiteratureRecord,
    LiteratureSearch,
)

logger = get_logger(__name__)

#: 判题名/检索词是否含中文（锁定语料多为中文文献，英文查询命不中）
_CJK_RE = re.compile(r"[\u4e00-\u9fff]")

#: 检索节点未指定条数时的默认值（与 `LiteratureSearch.max_results` 默认一致）
DEFAULT_SEARCH_RESULTS = 10


def _find_openalex_source(source: Any) -> Any | None:
    """从单源或 MultiSourceLiteratureSource 中提取支持引文图谱遍历的 OpenAlex 源。"""
    if source is None:
        return None
    if all(
        callable(getattr(source, attr, None))
        for attr in ("resolve_work", "fetch_references", "fetch_citing_works")
    ):
        return source
    nested = getattr(source, "sources", None)
    if isinstance(nested, list):
        for item in nested:
            found = _find_openalex_source(item)
            if found is not None:
                return found
    return None


def clamp_max_results(raw: Any) -> int:
    """把 LLM 给的 `max_results` **夹到** `LiteratureSearch` 的合法区间。

    为什么需要夹紧而不是直接报错：检索节点参数由**规划模型自由生成**，
    `max_results=60` 这类值很常见（用户说"找 60 篇文献"时尤其自然）。
    直接把它传给 `LiteratureSearch` 会触发 `le=50` 校验错 → 执行器重试 4 次
    （换策略也改变不了这个数字）→ 节点转 `waiting_human`，
    用户在界面上只看到"任务卡住"（2026-10-21 浏览器 E2E 实测踩到）。

    语义：能解析成整数的夹到 `[1, 50]`；解析不了（None/字符串/布尔）
    退回默认 10 —— 宁可少取几条，也不要让整篇综述失败。
    """
    if isinstance(raw, bool):  # bool 是 int 子类，必须先排除
        return DEFAULT_SEARCH_RESULTS
    if isinstance(raw, int):
        value = raw
    elif isinstance(raw, float) and raw.is_integer():
        value = int(raw)
    elif isinstance(raw, str):
        try:
            value = int(raw.strip())
        except ValueError:
            return DEFAULT_SEARCH_RESULTS
    else:
        return DEFAULT_SEARCH_RESULTS
    return max(MIN_SEARCH_RESULTS, min(MAX_SEARCH_RESULTS, value))


def _dedupe_queries(queries: list[str], limit: int) -> list[str]:
    """检索式去重保序并截断（大小写不敏感去重，避免同一查询重复外呼）。"""
    cleaned: list[str] = []
    seen: set[str] = set()
    for query in queries:
        text = str(query).strip()
        key = text.casefold()
        if not text or key in seen:
            continue
        seen.add(key)
        cleaned.append(text)
        if len(cleaned) >= limit:
            break
    return cleaned


def _openalex_work_id(record: LiteratureRecord) -> str:
    """从记录取出 OpenAlex work id（`openalex:W...` 形式）。"""
    source_id = str(getattr(record, "source_id", "") or "")
    if not source_id.casefold().startswith("openalex:"):
        return ""
    return source_id.split(":", 1)[1].strip()


def clamp_plan_for_reference_library(plan: TaskPlan, library_count: int) -> TaskPlan:
    """引用库模式下，把计划中所有节点的目标文献数与 required_evidence 钳制到引用库真实条数。

    用户勾选「使用我的引用库（N 篇）」时，检索源只从该 N 篇里取数；若规划模型仍生成
    required_evidence=12 / target_count=12 等高于 N 的阈值，会导致后续节点与校验器误判
    文献不足（Issue #58）。这里做确定性后置钳制，保证落库计划始终与可用文献上限一致。
    """
    if library_count <= 0:
        return plan
    clamped_nodes: list[PlanNode] = []
    for node in plan.nodes:
        new_required = (
            min(node.required_evidence, library_count) if node.required_evidence > 0 else 0
        )
        new_input = dict(node.input)
        for key in ("max_results", "target_count", "total_target", "reference_count"):
            raw = new_input.get(key)
            if isinstance(raw, int) and not isinstance(raw, bool) and raw > library_count:
                new_input[key] = library_count
        clamped_nodes.append(
            node.model_copy(
                update={
                    "required_evidence": new_required,
                    "input": new_input,
                }
            )
        )
    return plan.model_copy(update={"nodes": clamped_nodes})


#: 文献场景允许的节点类型（与 PlanNode.type 一致）
REQUIRED_NODE_TYPES = frozenset({"search", "extract", "write", "validate", "review"})
#: 需要证据上下文的节点类型
EVIDENCE_NODE_TYPES = frozenset({"extract", "write"})

#: 输出为机械汇总/检索结果的节点类型（Issue #6）：其 content 不是作者文本
AGGREGATE_NODE_TYPES = frozenset({"search", "validate", "review"})

#: 检索节点的 OA 全文抓取统计键（全文获取 Phase A · Task 7），随节点 output 落库。
FULLTEXT_SUMMARY_KEY = "fulltext_summary"
#: 全文抓取整体不可用（服务缺失/异常/全部降级）时的 warning；节点仍按元数据证据继续。
FULLTEXT_WARNING_FAILED = "fulltext_failed"
#: 部分文献抓到全文、其余回退元数据证据时的 warning。
FULLTEXT_WARNING_PARTIAL = "fulltext_partial"
#: 全部文献都回退元数据证据时的 warning（计划 Task 7 Step 1 场景 2）。
FULLTEXT_WARNING_ALL_FAILED = "fulltext_all_failed"


def content_role_for_node(node_type: str) -> ContentRole:
    """节点类型 → 内容角色（Issue #6）。

    `extract` / `write` 由模型在有证据约束下创作正文，属 `authored`；
    `search`（检索结果列表）与 `validate` / `review`（依赖输出机械汇总）都不是作者文本，
    作者级文本质量检查（裸断言、重复段落比例）对它们没有意义——跨节点复述是固有形态，
    且重试无法修复（实测约 40% 运行因此转人工）。

    未知类型（含空串）一律按 **authored** 从严处理：宁可多查，不可在无法判定时静默放宽。
    """
    return "authored" if node_type not in AGGREGATE_NODE_TYPES else "aggregated"


#: 研究问题数量区间
MIN_RESEARCH_QUESTIONS = 3
MAX_RESEARCH_QUESTIONS = 10


def review_corpus_metadata(config: dict[str, Any]) -> list[dict[str, Any]]:
    """复盘用任务语料元数据（doc_id → 题名/作者/年份/期刊/DOI）。

    只取参考文献渲染需要的字段：摘要等大字段不进复盘 payload，避免无谓放大。
    缺 doc_id 的条目录不进参考文献，直接跳过。

    放在模块级是因为**两个调用点**都要用：工作流自身的 ``review()``，以及
    ``TaskExecution._finish_reviewing``（生产执行链路的实际复盘入口，它直接调
    reviewer Agent，不经过 ``review()`` —— 只改工作流会出现「测试绿、线上照旧」）。
    """
    items = config.get("corpus_items")
    if not isinstance(items, list):
        return []
    picked: list[dict[str, Any]] = []
    for item in items:
        if not isinstance(item, dict):
            continue
        doc_id = str(item.get("doc_id") or "").strip()
        if not doc_id:
            continue
        picked.append(
            {
                "doc_id": doc_id,
                "title": item.get("title") or item.get("doc_title"),
                "authors": item.get("authors") or [],
                "year": item.get("year"),
                "journal": item.get("journal"),
                "doi": item.get("doi"),
                "url": item.get("url"),
            }
        )
    return picked


class LiteraturePlanContractError(ValueError):
    """计划不满足文献综述契约（五类节点 / 终端 review / write 依赖 extract）。"""


class LiteratureReviewWorkflow:
    """文献综述场景编排：把规划、证据检索、执行、校验、复盘串成一条链路。"""

    def __init__(
        self,
        *,
        planner: Any | None = None,
        executor: Any | None = None,
        validator: Any | None = None,
        reviewer: Any | None = None,
        context_builder: Any | None = None,
        source: Any | None = None,
        reference_verifier: Any | None = None,
        knowledge_query: Any | None = None,
        screening_recorder: Any | None = None,
        fulltext_service: Any | None = None,
        user_fulltext_evidence: Any | None = None,
        top_k: int = 8,
    ) -> None:
        self._planner = planner
        self._executor = executor
        self._validator = validator
        self._reviewer = reviewer
        self._context_builder = context_builder
        self._source = source
        # 引用真实性核验器（Issue #3 / 计划 §2.6）：None 表示不核验，校验节点保持原行为
        self._reference_verifier = reference_verifier
        # 检索后端（2026-10-22 实验矩阵）：`retrieval_mode=none` 时不触碰它。
        # 与 `_context_builder` 分开是因为实验需要**显式区分**「没有检索」与
        # 「检索了但没命中」—— 前者不调用后端，后者调用后返回空。
        self._knowledge_query = knowledge_query
        # 检索结果 -> 筛选表（PRISMA「识别」阶段）。None 表示不落（测试/实验可关）。
        self._screening_recorder = screening_recorder
        # OA 全文抓取（全文获取 Phase A · Task 7）：None 表示不抓取
        # （离线数据集 / 引用库 / 显式关闭 / 未注入），检索节点只产出元数据证据。
        self._fulltext_service = fulltext_service
        # 用户已关联全文 → excerpt 证据（全文获取 Phase B · Task B2）：None 表示
        # 未显式注入，此时从检索后端的 DB 会话工厂懒建服务；两者都没有则跳过。
        self._user_fulltext_evidence = user_fulltext_evidence
        self._top_k = top_k
        self._plan: TaskPlan | None = None
        # 节点证据缓存：重生成时复用同一证据集（Plan 3 Task 4）
        self._prepared: dict[str, dict[str, Any]] = {}

    # ===== 计划管理 =====

    def use_plan(self, plan: TaskPlan) -> LiteratureReviewWorkflow:
        """绑定当前计划并返回工作流自身（便于链式构造）。

        重启恢复或执行期由 TaskExecution 注入已持久化计划。
        """
        self._plan = plan
        return self

    def _node_title(self, node_id: str) -> str:
        """取节点标题；计划未绑定时退回 node_id（校验器只用于日志/提示）。"""
        if self._plan is None:
            return node_id
        for node in self._plan.nodes:
            if node.id == node_id:
                return node.title
        return node_id

    def _node_type(self, node_id: str) -> str:
        """取节点类型：先查已备好的上下文，再查绑定计划；都查不到返回空串。

        （Issue #6 用：`validate`/`review` 节点在 `execute_node` 里不会走 `prepare_node`，
        故不能只依赖 `prepared_for`。）
        """
        prepared = self.prepared_for(node_id) or {}
        node_type = str(prepared.get("node_type") or "")
        if node_type:
            return node_type
        if self._plan is not None:
            for node in self._plan.nodes:
                if node.id == node_id:
                    return node.type
        return ""

    def _write_description(self, node: PlanNode, plan: TaskPlan | None = None) -> str:
        """write 节点描述：注入本节 scope/exclude 与其余章节标题（MECE 互斥）。

        规划器被要求给每个 write 节点写 `input.scope` / `input.exclude`（见
        literature_planner_system.j2），这里把边界显式转成执行器可见的说明；
        同时附上其他 write 章节标题，避免多节反复展开同一内容。
        """
        data = node.input if isinstance(node.input, dict) else {}
        scope = str(data.get("scope") or "").strip()
        exclude = str(data.get("exclude") or "").strip()
        include_table = bool(data.get("include_table"))
        lines = [f"write: {node.title}"]
        if scope:
            lines.append(f"本节范围（scope）：{scope}")
        if exclude:
            lines.append(f"明确不展开（exclude）：{exclude}")
        # 盲审 Fix 3：全篇只让 1-2 个章节输出横向对比表，执行器按此开关执行
        lines.append(
            "本节是否输出横向对比表（include_table）："
            + (
                "是。输出 1 张 4–5 列 Markdown 对比表，表格正上方单独一行写"
                "本表专属表题「表 X.Y <本表主题名称>」。"
                if include_table
                else "否。禁止输出横向对比表，避免与其他章节重复同一批文献。"
            )
        )
        active_plan = plan or self._plan
        if active_plan is not None:
            others = [
                other.title
                for other in active_plan.nodes
                if other.type == "write" and other.id != node.id
            ]
            if others:
                lines.append("其他章节已覆盖（本节勿重复）：" + "；".join(others))
        return "\n".join(lines)

    def require_node(self, node_id: str) -> PlanNode:
        """按 node_id 取计划节点；计划缺失时要求人工介入。"""
        if self._plan is None:
            raise HumanActionRequiredError("工作流尚未绑定计划")
        for node in self._plan.nodes:
            if node.id == node_id:
                return node
        raise HumanActionRequiredError(f"计划中不存在节点 {node_id}")

    # ===== 缝 1：规划 =====

    async def plan(
        self,
        task: Any,
        *,
        repair: dict[str, Any] | None = None,
        on_progress: Callable[[str, str], Awaitable[None]] | None = None,
    ) -> TaskPlan:
        """生成并校验文献计划；失败时只做一次修复请求，再失败要求人工介入。"""
        requirement = self._requirement(task)
        if not requirement:
            raise HumanActionRequiredError("任务缺少可规划的需求描述")

        try:
            # 节点级模型路由（混合处理）：规划按 "planner" 选路
            with node_type_scope("planner"):
                plan = await self._request_plan(task, requirement, repair)
            if on_progress is not None:
                try:
                    await on_progress("validating_contract", "正在校验研究问题数量与 DAG 依赖关系…")
                except Exception:
                    pass
            self.validate_plan_contract(plan)
        except (
            PlannerPlanInvalidError,
            LiteraturePlanContractError,
            DAGCycleError,
            PydanticValidationError,
            ValueError,
        ) as first_error:
            logger.warning("literature_plan_repair", error=str(first_error))
            if on_progress is not None:
                try:
                    await on_progress(
                        "repairing_plan",
                        "首次规划未通过格式契约校验，正在自动修复（第 1/1 次）…",
                    )
                except Exception:
                    pass
            repair_payload = {
                "error": str(first_error),
                "previous_output": getattr(first_error, "raw_output", ""),
            }
            try:
                plan = await self._request_plan(task, requirement, repair_payload)
                self.validate_plan_contract(plan)
            except (
                PlannerPlanInvalidError,
                LiteraturePlanContractError,
                DAGCycleError,
                PydanticValidationError,
                ValueError,
            ) as second_error:
                raise HumanActionRequiredError(
                    f"规划修复后仍未满足文献契约: {second_error}"
                ) from second_error

        config = getattr(task, "config", None) or {}
        if isinstance(config, dict) and config.get("reference_library"):
            raw_count = config.get("reference_library_count")
            if isinstance(raw_count, int) and raw_count > 0:
                plan = clamp_plan_for_reference_library(plan, raw_count)

        self._plan = plan
        logger.info(
            "literature_plan_ready",
            topic=plan.topic,
            node_count=len(plan.nodes),
        )
        return plan

    async def _request_plan(
        self,
        task: Any,
        requirement: str,
        repair: dict[str, Any] | None,
    ) -> TaskPlan:
        planner = self._planner
        if planner is None:
            raise HumanActionRequiredError("缺少规划 Agent")
        result = await planner.execute(
            {
                "requirement": requirement,
                "trace_id": self._trace_id(task),
                "plan_contract": "literature_review",
                "repair": repair,
            }
        )
        if not isinstance(result, dict) or not isinstance(result.get("plan"), dict):
            raise PlannerPlanInvalidError("规划输出缺少 plan", raw_output=str(result)[:2000])
        try:
            return TaskPlan.model_validate(result["plan"])
        except PydanticValidationError as exc:
            raise PlannerPlanInvalidError(
                f"规划未通过 TaskPlan schema 校验: {exc.errors()[:3]}",
                raw_output=str(result["plan"])[:2000],
            ) from exc

    @staticmethod
    def validate_plan_contract(plan: TaskPlan) -> None:
        """校验文献契约：研究问题数量、五类节点、终端 review、write 依赖 extract。"""
        question_count = len(plan.research_questions)
        if not MIN_RESEARCH_QUESTIONS <= question_count <= MAX_RESEARCH_QUESTIONS:
            raise LiteraturePlanContractError(
                f"research_questions 必须为 {MIN_RESEARCH_QUESTIONS}-"
                f"{MAX_RESEARCH_QUESTIONS} 条，当前 {question_count} 条"
            )

        dag = PlannerAgent.build_dag(plan)
        missing = REQUIRED_NODE_TYPES - {node.type for node in plan.nodes}
        if missing:
            raise LiteraturePlanContractError(f"缺少节点类型: {sorted(missing)}")

        review_nodes = [node for node in plan.nodes if node.type == "review"]
        if not any(not dag.get_successors(node.id) for node in review_nodes):
            raise LiteraturePlanContractError("缺少终端 review 节点（无后继）")

        for node in plan.nodes:
            if node.type != "write":
                continue
            predecessors = LiteratureReviewWorkflow._transitive_predecessors(dag, node.id)
            if not any(dag.get_node(pred).get("type") == "extract" for pred in predecessors):
                raise LiteraturePlanContractError(f"write 节点 {node.id} 未依赖 extract 节点")

    @staticmethod
    def _transitive_predecessors(dag: TaskDAG, node_id: str) -> set[str]:
        seen: set[str] = set()
        stack = list(dag.get_predecessors(node_id))
        while stack:
            current = stack.pop()
            if current in seen:
                continue
            seen.add(current)
            stack.extend(dag.get_predecessors(current))
        return seen

    # ===== 缝 2：节点准备 =====

    async def prepare_node(
        self,
        task: Any,
        node: PlanNode | dict[str, Any],
        *,
        dependency_outputs: dict[str, Any] | None = None,
        plan: TaskPlan | None = None,
    ) -> dict[str, Any]:
        """准备节点执行上下文：证据节点检索 owner-scoped 证据，其余只带依赖输出。"""
        plan_node = self._as_node(node)
        prepared: dict[str, Any] = {
            "node_id": plan_node.id,
            "node_type": plan_node.type,
            "title": plan_node.title,
            "description": f"{plan_node.type}: {plan_node.title}",
            "query": self._query_for(task, plan_node, plan),
            "evidence_context": "",
            "evidence": [],
            "insufficient_evidence": False,
            "warnings": [],
        }
        # write 节点带上 scope/exclude 与其他章节标题：防止多节车轱辘重复。
        if plan_node.type == "write":
            prepared["description"] = self._write_description(plan_node, plan)
        if dependency_outputs:
            prepared["dependency_outputs"] = dependency_outputs

        if plan_node.type in EVIDENCE_NODE_TYPES:
            # ① 先收检索记录：全文证据与元数据证据都从同一批记录派生
            records, bad_artifacts = self._literature_records_from(dependency_outputs or {})
            if bad_artifacts:
                # 形状不对的 artifact 不能静默丢弃 —— 留一条可观测痕迹，
                # 否则「检索到了但没进证据池」会变成查不出的问题
                prepared["warnings"].append("invalid_search_artifact")
            # ①' 锁定语料：写/抽取节点往往不直接依赖检索节点（检索→抽取→写作），
            # 直接依赖里没有 artifacts 时元数据证据会整批丢失（生产事故 bd3303f4：
            # 成稿只引用 1 篇）。锁定清单本身就是权威记录来源，按 source_id 去重补齐。
            if self._flag(task, "strict_corpus", default=False):
                seen_sources = {record.source_id for record in records}
                for record in self._corpus_records(task):
                    if record.source_id not in seen_sources:
                        seen_sources.add(record.source_id)
                        records.append(record)

            # #48 Fix2：检索记录（LiteratureRecord JSON）随 prepare 结果留存。
            # extract 节点执行完把这份 records 写进 ExecutionResult.artifacts，
            # 下游 write 节点经 `_literature_records_from` 继承同一批元数据证据
            # ——否则 write 只依赖 extract 时证据池为空，正文里上游的 [E#]
            # 无法在新证据池中解析，引用一致性校验会把任务打成 waiting_human。
            prepared["records_dump"] = [record.model_dump(mode="json") for record in records]

            retrieval_disabled = self._retrieval_mode(task) == "none"
            seen_keys: set[tuple[str, str, str]] = set()

            # ② 用户已关联全文 → 带页码 locator 的 excerpt 证据（全文获取 Phase B ·
            # Task B2）。排在元数据之前：有原文时它比书目信息更能支撑「作者指出……」。
            # `retrieval_mode=none`（实验画像 no_rag）不读知识库，这里同样跳过 ——
            # 全文证据与检索证据来自同一个 DB，开关语义必须一致。
            if retrieval_disabled:
                prepared["warnings"].append("retrieval_disabled")
                # 显式空召回：no_rag 画像没有做任何知识库检索，不能把检索记录
                # 的 source_id 冒充成「检索到了」（#48 Fix2 的假召回）。
                prepared["retrieved_doc_ids"] = []
            else:
                # ②' 锁定语料：用户已配对全文的文档按 doc_id 直接注入 excerpt 证据
                # （P1-4）。manual_collect 的标题/DOI 常与知识库文档不一致，只靠
                # 标题反查会永远退回 abstract_only、没有页码定位。
                if self._flag(task, "strict_corpus", default=False):
                    locked_ids = self._locked_document_ids(task) or []
                    for item in await self._locked_fulltext_evidence_for(task, locked_ids):
                        self._append_evidence(prepared, item, seen_keys=seen_keys)
                for item in await self._user_fulltext_evidence_for(task, records):
                    self._append_evidence(prepared, item, seen_keys=seen_keys)

            # ②'' #48 Fix2 / 120-run：write 节点继承上游节点实际引用的证据。
            # 多智能体计划里 write 常依赖 **validate 聚合节点** 而不是 extract
            # 本身；validate 的内容是上游拼接，改造前既不带 `execution_result.
            # evidence`，`_summarize_dependencies` 也会把 [E#] 全部剥掉。于是
            # write 证据池为空、模型却仍按上游正文习惯写出 `[E#]`，
            # `citation_markers_resolve` 必然失败（120-run Wave1 的 4 例主因）。
            # 这里沿 plan 依赖**递归穿透 validate/review 等聚合节点**，从证据型
            # 祖先（extract/search）的已准备证据与执行输出里收集证据，按身份键
            # 去重后并入 write 证据池；与是否启用检索无关（no_rag 画像的
            # extract 仍有元数据证据，同样需要继承）。
            if plan_node.type == "write":
                for inherited in self._write_inherited_evidence(
                    plan_node, plan, dependency_outputs
                ):
                    self._append_evidence(prepared, inherited, seen_keys=seen_keys)

            # ③ 文献元数据证据（用户显式选择的文献，写作必须覆盖它们）
            for record in records:
                self._append_evidence(prepared, metadata_evidence(record), seen_keys=seen_keys)

            # ④ 知识库原文证据（补充材料：用户自己的笔记/PDF）
            if not retrieval_disabled:
                # 锁定语料多为中文文献，而规划期 search_queries 可能是英文
                # （生产事故 bd3303f4：英文查询只召回一篇论文的英文参考文献段）。
                # 有中文主题/检索词时优先用它做上下文检索，保证中文正文能被命中。
                #
                # Issue #48 Phase 2A：文档级 Recall@5 / MRR / nDCG@5 需要至少 5 篇
                # 文档进入排名；单篇长文档可能占满前 8 个 chunk，因此主检索召回取
                # `rank_k = max(top_k*2, 16)`。**注入给 LLM 的分块仍截断为前
                # `self._top_k` 条**，不增加 Prompt Token 消耗；完整文档级原始排名
                # 只写进 stats，供评测计算检索指标。
                rank_k = max(self._top_k * 2, 16)
                context = await self._build_context(
                    task,
                    self._context_query(task, plan, prepared["query"]),
                    top_k=rank_k,
                )
                for item in context.evidence[: self._top_k]:
                    self._append_evidence(prepared, item, seen_keys=seen_keys)
                ranked_doc_ids = list(
                    dict.fromkeys(
                        str(item.doc_id) for item in context.evidence if item.doc_id is not None
                    )
                )
                # 文档级检索排名必须如实反映本次检索结果（即使为空）。
                # 旧实现「非空才写 + 末尾用 records.source_id 兜底」会让检索 0
                # 命中的画像看起来召回 10 篇（#48 Fix2 的假召回，vector 画像
                # recall 假高）。
                prepared["retrieved_doc_ids"] = ranked_doc_ids
                prepared["insufficient_evidence"] = context.insufficient
                if context.insufficient:
                    prepared["warnings"].append("insufficient_evidence")

                # ④' 盲审 Fix 4：extract 的「关键量化指标」列需要 PDF 的
                # Experiments/Results 段落，而主检索词多是主题词，召回偏向引言与
                # 相关工作。这里补发一次轻量量化检索，只并入前 4 条新证据
                # （去重后计数），让真实指标进入证据矩阵而不是整列「未披露」。
                if plan_node.type == "extract":
                    metrics_query = (
                        f"{self._context_query(task, plan, prepared['query'])} "
                        "experiments dataset metrics results evaluation accuracy "
                        "latency 实验 数据集 指标 结果"
                    )
                    metrics_context = await self._build_context(task, metrics_query, top_k=4)
                    added = 0
                    for item in metrics_context.evidence:
                        if added >= 4:
                            break
                        before_count = len(prepared["evidence"])
                        self._append_evidence(prepared, item, seen_keys=seen_keys)
                        if len(prepared["evidence"]) > before_count:
                            added += 1

            # ⑤ 证据足够就不再报「不足」：有 ≥2 条（含元数据）即视为够用
            if len(prepared["evidence"]) >= 2:
                prepared["insufficient_evidence"] = False
                if "insufficient_evidence" in prepared["warnings"]:
                    prepared["warnings"].remove("insufficient_evidence")

            prepared["evidence_context"] = self._evidence_text(prepared["evidence"])

            # Issue #48 Phase 2A：把「检索/证据池」事实留给节点执行层写进
            # ExecutionResult.stats，供 evaluation.runner 计算 recall/mrr/引用覆盖率。
            # - retrieved_doc_ids：本次知识库检索的文档级排名（no_rag 画像为 []）
            # - allowed_chunk_ids：实际进入证据池的知识库分块（error_citation_rate 分母）
            prepared["allowed_chunk_ids"] = [
                str(item["chunk_id"])
                for item in prepared["evidence"]
                if isinstance(item, dict) and item.get("chunk_id")
            ]
        self._prepared[plan_node.id] = prepared
        return prepared

    # ===== 证据构造（2026-10-26 引用库遗留计划 §3.3）=====

    @staticmethod
    def _execution_evidence_of(output: Any) -> list[Any]:
        """从节点输出里取 `execution_result.evidence`（兼容扁平形态）。

        生产形状：`{"result": ..., "execution_result": {"evidence": [...]}}`；
        测试/部分调用方直接传 `ExecutionResult.model_dump()`（evidence 在顶层）。
        """
        if not isinstance(output, dict):
            return []
        execution_result = output.get("execution_result")
        if isinstance(execution_result, dict):
            evidence = execution_result.get("evidence")
            if isinstance(evidence, list):
                return evidence
        evidence = output.get("evidence")
        return evidence if isinstance(evidence, list) else []

    def _write_inherited_evidence(
        self,
        plan_node: PlanNode,
        plan: TaskPlan | None,
        dependency_outputs: dict[str, Any] | None,
    ) -> list[Evidence]:
        """收集 write 节点可继承的上游证据（沿依赖递归穿透聚合节点）。

        ## 为什么必须递归（#48 120-run Wave1，2026-12-03）

        生产计划里 write 的依赖常常是 `validate`（“文献筛选与证据质量校验”）
        而不是 `extract`：validate 的输出是上游内容的机械汇总，
        `_summarize_dependencies` 会剥掉其中的 `[E#]`，节点本身也不产生
        `execution_result.evidence`。只看直接依赖时 write 证据池为空，
        而模型仍会按上游正文习惯输出 `[E#]`，`citation_markers_resolve`
        必然失败并重试到 waiting_human（Wave1 共 4 例）。

        这里从 write 的直接依赖出发，向外遍历 plan 的祖先节点：
        - 依赖节点的执行输出（`execution_result.evidence`）；
        - 依赖节点 `prepare_node` 阶段已准备并去重的证据
          （`self.prepared_for(node_id)`），包含 extract 的元数据证据；
        再按 `_evidence_identity_key` 去重返回，顺序保持从近到远。

        `dependency_outputs` 缺失（独立调用 prepare_node）时只查已准备证据，
        不吞异常；坏数据跳过即可（证据池是增强项，不能阻塞节点）。
        """
        nodes = {}
        if plan is not None:
            nodes = {node.id: node for node in plan.nodes}
        outputs = dependency_outputs or {}

        inherited: list[Evidence] = []
        seen: set[tuple[str, str, str]] = set()
        queue: list[str] = list(getattr(plan_node, "dependencies", None) or [])
        visited: set[str] = set()
        while queue:
            node_id = queue.pop(0)
            if node_id in visited:
                continue
            visited.add(node_id)

            raw_items: list[Any] = list(self._execution_evidence_of(outputs.get(node_id)))
            prepared = self.prepared_for(node_id)
            if prepared is not None:
                raw_items.extend(prepared.get("evidence") or [])

            for raw in raw_items:
                if not isinstance(raw, dict):
                    continue
                try:
                    item = Evidence.model_validate(raw)
                except PydanticValidationError:
                    continue
                key = self._evidence_identity_key(item)
                if key in seen:
                    continue
                seen.add(key)
                inherited.append(item)

            parent = nodes.get(node_id)
            if parent is not None:
                queue.extend(getattr(parent, "dependencies", None) or [])
        return inherited

    @staticmethod
    def _artifacts_of(output: Any) -> list[Any] | None:
        """从节点输出里取出 artifacts 列表（兼容生产形状与扁平形状）。

        ## 为什么必须兼容两种形状（AGENTS §5 #16 的教训）

        `scheduler._completed_outputs[nid] = nr.output`，而 `nr.output` 的
        **生产形状**是：

            {"result": ..., "status": ..., "execution_result": {"artifacts": [...]}}

        artifacts 在 `execution_result` **里面**，不在顶层。

        第一版实现只读顶层 `output["artifacts"]`，单元测试也用扁平形状当夹具，
        于是测试全绿、真实任务里 metadata 证据 **一条都取不到**
        （真实任务 `evidence_pool` 里 metadata = 0 才暴露）。

        所以这里两种都认，并且**优先读生产形状** —— 扁平形状只作为兼容路径。
        """
        if not isinstance(output, dict):
            return None
        # ① 生产形状：artifacts 在 execution_result 里
        execution_result = output.get("execution_result")
        if isinstance(execution_result, dict):
            artifacts = execution_result.get("artifacts")
            if isinstance(artifacts, list):
                return artifacts
        # ② 兼容扁平形状（部分调用方直接传 ExecutionResult.model_dump()）
        artifacts = output.get("artifacts")
        if isinstance(artifacts, list):
            return artifacts
        return None

    @classmethod
    def _metadata_evidence_from(
        cls,
        dependency_outputs: dict[str, Any],
    ) -> tuple[list[Evidence], int]:
        """从依赖节点的 search artifacts 提取文献元数据证据。

        为什么从这里取：检索节点已经把文献取回来了（`_execute_search` 的
        `artifacts`），此前这些 artifacts **从不进入证据池** —— 证据只从
        用户知识库构造，两条线互不相干。引用库任务因此有文献却没证据。

        返回 `(证据列表, 坏 artifact 数)`。形状不对的 artifact 跳过而不抛异常
        （一个坏 artifact 不该炸掉整个节点），但**必须计数**，
        否则「检索到了却没进证据池」会变成查不出的问题。

        保留原签名（2 元组）：全文证据（Task B2）复用 `_literature_records_from`
        抽出的记录，这里只是它的薄封装，既有调用方/测试不用改。
        """
        records, bad = cls._literature_records_from(dependency_outputs)
        return [metadata_evidence(record) for record in records], bad

    @classmethod
    def _literature_records_from(
        cls,
        dependency_outputs: dict[str, Any],
    ) -> tuple[list[LiteratureRecord], int]:
        """从依赖节点的 search artifacts 提取**可追溯的文献记录**。

        与 `_metadata_evidence_from` 的差别只是「先出记录、再出证据」：同一批
        记录既用来生成 metadata 证据，也用来反查用户已关联全文（Task B2）。
        解析失败的 artifact 计入坏数（调用方记 warning），不抛异常。
        """
        records: list[LiteratureRecord] = []
        bad = 0
        for output in dependency_outputs.values():
            artifacts = cls._artifacts_of(output)
            if artifacts is None:
                continue
            for artifact in artifacts:
                if not isinstance(artifact, dict):
                    bad += 1
                    continue
                try:
                    records.append(LiteratureRecord.model_validate(artifact))
                except PydanticValidationError:
                    # 不是文献记录（可能是别的节点产出的 artifact）
                    bad += 1
        return records, bad

    @staticmethod
    def _evidence_identity_key(item: Evidence | dict[str, Any]) -> tuple[str, str, str]:
        """证据身份键：分块证据用 (doc_id, chunk_id)，元数据证据用 (url, 题名)。

        ## 为什么不能只用 (doc_id, chunk_id)（#48 Fix2 冒烟缺陷）

        `execution_results` 里的元数据证据没有 doc_id/chunk_id，旧索引把所有
        metadata 都映射到 `("None", "None")` 同一个槽位 → 上游正文的 `[E1]..[E9]`
        全部被改写成同一个编号，引用可追溯性直接坏掉。身份键必须区分两类证据；
        元数据证据以来源 URL + 题名为身份（同一篇文献重复登记时按同一篇处理）。
        """
        if isinstance(item, Evidence):
            doc_id = str(item.doc_id) if item.doc_id is not None else ""
            chunk_id = str(item.chunk_id) if item.chunk_id is not None else ""
            source_url = str(item.source_url or "")
            doc_title = str(item.doc_title or "")
            excerpt = str(item.excerpt or "")
        else:
            raw_doc = item.get("doc_id")
            raw_chunk = item.get("chunk_id")
            doc_id = str(raw_doc) if raw_doc is not None else ""
            chunk_id = str(raw_chunk) if raw_chunk is not None else ""
            source_url = str(item.get("source_url") or "")
            doc_title = str(item.get("doc_title") or "")
            excerpt = str(item.get("excerpt") or "")
        if doc_id or chunk_id:
            return ("chunk", doc_id, chunk_id)
        return ("meta", source_url, doc_title or excerpt[:80])

    @staticmethod
    def _append_evidence(
        prepared: dict[str, Any],
        item: Evidence,
        *,
        seen_keys: set[tuple[str, str, str]] | None = None,
    ) -> None:
        """追加证据（JSON 形态），并按 `_evidence_identity_key` 去重。

        全文证据与知识库检索证据可能命中同一分块（同一篇 PDF 既可能来自用户
        已关联全文、也可能被检索命中），重复进证据池既浪费 token 又让 `[E{n}]`
        编号虚高。元数据证据同样可能重复（检索节点产出记录 → extract 与 write
        各自派生一次），统一按身份键去重，保证 `[E{n}]` 编号稳定可回溯。
        """
        if seen_keys is not None:
            key = LiteratureReviewWorkflow._evidence_identity_key(item)
            if key in seen_keys:
                return
            seen_keys.add(key)
        prepared["evidence"].append(item.model_dump(mode="json"))

    def _knowledge_session_factory(self) -> Callable[[], Any] | None:
        """取检索后端持有的 DB 会话工厂；没有则返回 None。

        生产链路（`task_execution._literature_execution_workflow`）把
        `container.knowledge_query` 包进 `LiteratureContextBuilder(knowledge)`，
        而 `KnowledgeSearchProvider` 持有 `_session_factory` —— 这是工作流内部
        唯一能打开 DB 的入口，本任务不改构造参数，故从这里取。测试替身没有
        `knowledge` 属性（或没有工厂），返回 None 即跳过全文查询、保持离线。
        """
        candidates = (getattr(self._context_builder, "knowledge", None), self._knowledge_query)
        for owner in candidates:
            factory = getattr(owner, "_session_factory", None)
            if callable(factory):
                return factory
        return None

    async def _user_fulltext_evidence_for(
        self,
        task: Any,
        records: list[LiteratureRecord],
    ) -> list[Evidence]:
        """用户已关联全文 → excerpt 证据；无用户 / 无记录 / 未接 DB 时返回空列表。

        全文证据是**增强项**：任何失败都退化为「没有全文证据」，不能阻塞写作
        节点（元数据证据与知识库检索证据仍照常可用）。
        """
        user_id = self._user_id(task)
        if user_id is None or not records:
            return []
        try:
            if self._user_fulltext_evidence is not None:
                return list(await self._user_fulltext_evidence.evidence_for(user_id, records))
            session_factory = self._knowledge_session_factory()
            if session_factory is None:
                return []
            async with session_factory() as session:
                service = UserFulltextEvidenceService(session)
                return list(await service.evidence_for(user_id, records))
        except Exception as exc:  # 增强项失败不得让证据节点失败
            logger.warning(
                "user_fulltext_evidence_failed",
                node_id=str(getattr(task, "id", "")),
                error=str(exc),
            )
            return []

    async def _locked_fulltext_evidence_for(
        self,
        task: Any,
        document_ids: list[UUID],
    ) -> list[Evidence]:
        """锁定语料已配对全文 → excerpt 证据；失败退化为「没有全文证据」。"""
        user_id = self._user_id(task)
        if user_id is None or not document_ids:
            return []
        try:
            if self._user_fulltext_evidence is not None:
                method = getattr(self._user_fulltext_evidence, "evidence_for_documents", None)
                if method is None:
                    return []
                return list(await method(user_id, document_ids))
            session_factory = self._knowledge_session_factory()
            if session_factory is None:
                return []
            async with session_factory() as session:
                service = UserFulltextEvidenceService(session)
                return list(await service.evidence_for_documents(user_id, document_ids))
        except Exception as exc:  # 增强项失败不得让证据节点失败
            logger.warning(
                "locked_fulltext_evidence_failed",
                node_id=str(getattr(task, "id", "")),
                documents=len(document_ids),
                error=str(exc),
            )
            return []

    @staticmethod
    def _evidence_text(items: list[dict[str, Any]]) -> str:
        """证据上下文文本：按类型标注，避免下游把元数据当原文。

        格式 `[E1 metadata] ...` / `[E2 excerpt] ...` —— 类型必须出现在文本里，
        因为写作 Agent 只读这段文本，读不到结构化字段。
        """
        lines: list[str] = []
        for index, item in enumerate(items, start=1):
            kind = item.get("kind", "excerpt")
            if kind == "metadata":
                lines.append(f"[E{index} metadata] {item['excerpt']}")
            else:
                lines.append(
                    f"[E{index}] doc={item.get('doc_id')} chunk={item.get('chunk_id')}\n"
                    f"{item['excerpt']}"
                )
        return "\n\n".join(lines)

    # ===== 实验画像开关（2026-10-22 实验矩阵）=====

    @staticmethod
    def _retrieval_mode(task: Any) -> str:
        """读检索模式；缺省 `hybrid_rerank`（与契约默认一致）。"""
        config = getattr(task, "config", None) or {}
        value = str(config.get("retrieval_mode") or "hybrid_rerank")
        return value if value in {"none", "vector", "hybrid_rerank"} else "hybrid_rerank"

    @staticmethod
    def _flag(task: Any, name: str, *, default: bool = True) -> bool:
        """读布尔开关；缺省 `default`（与契约默认一致）。

        同时兼容 `task.config` 是 dict 与 Pydantic 对象两种情况 ——
        实验脚本传 dict，HTTP 路径传契约对象。
        """
        config = getattr(task, "config", None)
        if config is None:
            return default
        if isinstance(config, dict):
            value = config.get(name)
        else:
            value = getattr(config, name, None)
        if value is None:
            return default
        return bool(value)

    @staticmethod
    def _user_id(task: Any) -> UUID | None:
        """任务所属用户；缺失或非 UUID 时返回 None（全文抓取要按用户挂载知识库）。"""
        user_id = getattr(task, "user_id", None)
        return user_id if isinstance(user_id, UUID) else None

    def _fulltext_requested(self, task: Any) -> bool:
        """是否需要在检索后抓取 OA 全文（全文获取 Phase A · Task 7）。

        零外呼约束：显式 ``full_text=false``、离线数据集（``offline_dataset``）、
        引用库模式（``reference_library``）、锁定语料（``strict_corpus``）一律
        不触发 —— 这些场景的证据必须完全来自本地/既有来源（规范 §5.6 / §7）。
        """
        if self._fulltext_service is None:
            return False
        if not self._flag(task, "full_text", default=True):
            return False
        if self._flag(task, "offline_dataset", default=False):
            return False
        if self._flag(task, "strict_corpus", default=False):
            return False
        return not self._flag(task, "reference_library", default=False)

    async def _enrich_search_records(
        self,
        task: Any,
        result: ExecutionResult,
    ) -> ExecutionResult:
        """检索结果 → OA 全文抓取，并把统计与降级 warning 合入节点结果。

        抓取/解析/入库/Paper Card/知识库挂载全部由 ``FulltextService.enrich``
        完成（Task 5，逐篇隔离异常）；本方法只负责「是否抓」以及把统计写进
        ``ExecutionResult.stats``，让节点 output 落库后能被复盘/前端读到。

        证据升级**不**在这里做：全文入库后，后续证据节点的既有
        ``LiteratureContextBuilder.build`` 会自然检索到该用户新增的 chunk
        （kind="excerpt" 带 doc_id/chunk_id），无需改写证据装配逻辑。
        """
        service = self._fulltext_service
        if service is None:
            return result
        user_id = self._user_id(task)
        if user_id is None:
            return result
        records = [LiteratureRecord.model_validate(item) for item in result.artifacts or []]
        if not records:
            return result
        stats = await service.enrich(user_id, records)
        summary = stats.as_dict()
        result.stats[FULLTEXT_SUMMARY_KEY] = summary
        succeeded = int(summary.get("succeeded", 0))
        degraded = (
            int(summary.get("failed", 0))
            + int(summary.get("fallback_metadata", 0))
            + int(summary.get("scanned_skipped", 0))
        )
        if degraded > 0:
            result.warnings.append(
                FULLTEXT_WARNING_ALL_FAILED if succeeded <= 0 else FULLTEXT_WARNING_PARTIAL
            )
        return result

    def prepared_for(self, node_id: str) -> dict[str, Any] | None:
        """返回节点上次准备的上下文（重生成时复用同一证据集）。"""
        return self._prepared.get(node_id)

    async def _build_context(
        self,
        task: Any,
        query: str,
        *,
        top_k: int | None = None,
    ) -> Any:
        if self._context_builder is None:
            raise HumanActionRequiredError("缺少证据上下文构建器")
        user_id = getattr(task, "user_id", None)
        if not isinstance(user_id, UUID):
            raise HumanActionRequiredError("任务缺少 user_id，无法检索证据")
        locked_ids = self._locked_document_ids(task)
        kwargs: dict[str, Any] = {"top_k": top_k or self._top_k}
        if locked_ids is not None:
            kwargs["doc_ids"] = locked_ids
        # Issue #48 Phase 2A：把画像检索模式透传到知识库（vector 画像必须真的
        # 不跑 BM25/重排，否则消融实验两画像同源）。构建器实现可能是旧签名
        # 的测试替身，因此按 signature 过滤，只传它认识的参数。
        retrieval_mode = self._retrieval_mode(task)
        if retrieval_mode in {"vector", "hybrid_rerank"}:
            kwargs["retrieval_mode"] = retrieval_mode
        accepted = inspect.signature(self._context_builder.build).parameters
        filtered = {key: value for key, value in kwargs.items() if key in accepted}
        return await self._context_builder.build(user_id, query, **filtered)

    @staticmethod
    def _config_value(task: Any, name: str) -> Any:
        """读任务 config 里的原始值（兼容 dict 与 Pydantic 对象）。"""
        config = getattr(task, "config", None)
        if config is None:
            return None
        if isinstance(config, dict):
            return config.get(name)
        return getattr(config, name, None)

    def _context_query(self, task: Any, plan: TaskPlan | None, fallback: str) -> str:
        """选择知识库上下文检索用的查询。

        优先含中文的候选（任务主题 → 规划检索式），否则退回节点查询。锁定语料以
        中文文献为主时，规划期生成的英文检索式会把中文正文全部漏掉，只命中个别
        文档里的英文参考文献段（生产事故 bd3303f4）。

        离线评测（Issue #48 Phase 2A）：topic 是中文、语料全英文，只拿中文主题去
        检索会命中率很低（BGE-M3 虽多语，但英文 PDF 的标题/摘要词面与中文主题重合
        有限）。这里拼上画像的英文 `keywords`（= query_en），保证中英双通道。
        """
        if self._flag(task, "offline_dataset", default=False):
            topic = str(self._config_value(task, "topic") or "").strip()
            raw_keywords = self._config_value(task, "keywords") or []
            keywords = [
                str(item).strip()
                for item in raw_keywords
                if isinstance(item, str | int | float) and str(item).strip()
            ]
            if topic and keywords:
                return " ".join([topic, *keywords])
        candidates: list[str] = [str(self._config_value(task, "topic") or "")]
        if plan is not None:
            candidates.extend(str(query) for query in getattr(plan, "search_queries", []) or [])
        candidates.append(str(fallback or ""))
        for candidate in candidates:
            text = candidate.strip()
            if text and _CJK_RE.search(text):
                return text
        return fallback

    def _corpus_records(self, task: Any) -> list[LiteratureRecord]:
        """把锁定语料清单转成文献记录（供证据节点补齐元数据证据）。

        与 `LockedCorpusSource` 共用 `corpus_item_to_record`：缺年份/URL+DOI 的
        条目仍然跳过（不编造），但年份可从 DOI/URL 推断时不再丢文献。
        """
        if not self._flag(task, "strict_corpus", default=False):
            return []
        items = self._config_value(task, "corpus_items") or []
        records: list[LiteratureRecord] = []
        skipped = 0
        for item in items:
            record = corpus_item_to_record(item)
            if record is None:
                skipped += 1
                continue
            records.append(record)
        if skipped:
            logger.warning(
                "locked_corpus_records_skipped",
                skipped=skipped,
                total=len(items),
            )
        return records

    def _locked_document_ids(self, task: Any) -> list[UUID] | None:
        """锁定语料任务的知识库证据范围（`None` = 不限制）。

        ``strict_corpus=True`` 时证据只允许来自用户确认过的文档；返回空列表是
        有意义的状态（只锁定摘要条目，没有全文文档）——上层会得到空证据并标记
        ``insufficient``，绝不能退化成检索整个知识库。
        """
        if not self._flag(task, "strict_corpus", default=False):
            return None
        raw = self._config_value(task, "locked_document_ids") or []
        document_ids: list[UUID] = []
        for value in raw:
            try:
                document_ids.append(UUID(str(value)))
            except (ValueError, TypeError) as exc:
                # 锁定清单是本地配置；坏了说明数据异常，绝不静默丢弃后扩大检索范围
                raise HumanActionRequiredError(
                    "锁定语料清单包含非法的文档 ID，请重新确认语料"
                ) from exc
        return document_ids

    # ===== 缝 3：节点执行 =====

    async def execute_node(
        self,
        task: Any,
        node: PlanNode | dict[str, Any],
        *,
        dependency_outputs: dict[str, Any] | None = None,
        plan: TaskPlan | None = None,
        validation_feedback: str = "",
        prepared: dict[str, Any] | None = None,
    ) -> ExecutionResult:
        """执行单个节点：search 走文献源；extract/write 走证据约束执行；其余只汇总。

        传 `prepared`（或工作流内已有缓存）时复用同一证据集，满足定向重做要求。
        """
        plan_node = self._as_node(node)

        if plan_node.type == "search":
            search_result = await self._execute_search(task, plan_node, plan)
            # Issue #48 Phase 2A：检索节点把命中文献的 source_id 写进 stats，
            # runner 以此计算 recall@5 / mrr（qrels 的键空间就是 source_id）。
            if isinstance(search_result.artifacts, list):
                search_result.stats.setdefault(
                    "retrieved_doc_ids",
                    [
                        str(artifact.get("source_id"))
                        for artifact in search_result.artifacts
                        if isinstance(artifact, dict) and artifact.get("source_id")
                    ],
                )
            return search_result

        if plan_node.type in EVIDENCE_NODE_TYPES:
            prepared_node = (
                prepared
                or self.prepared_for(plan_node.id)
                or await self.prepare_node(
                    task, plan_node, dependency_outputs=dependency_outputs, plan=plan
                )
            )
            if self._executor is None:
                raise HumanActionRequiredError("缺少执行 Agent")
            evidence = [Evidence.model_validate(item) for item in prepared_node["evidence"]]
            # Issue #87 主线 B：写作阶段综合组织模式（task.config 可选，默认 thematic）
            raw_synthesis_style = self._config_value(task, "synthesis_style")
            synthesis_style = (
                "consensus_debate" if raw_synthesis_style == "consensus_debate" else "thematic"
            )
            # 节点级模型路由（混合处理）：声明当前节点类型，供 LLM 层选路
            with node_type_scope(plan_node.type):
                result = await self._executor.execute_result(
                    node_id=plan_node.id,
                    title=plan_node.title,
                    description=prepared_node["description"],
                    evidence=evidence,
                    evidence_text=prepared_node["evidence_context"],
                    dependency_outputs=self._rebased_dependency_outputs(
                        dependency_outputs or {}, evidence
                    ),
                    validation_feedback=validation_feedback,
                    trace_id=self._trace_id(task),
                    node_type=plan_node.type,
                    synthesis_style=synthesis_style,
                )
            # Issue #7：标注节点类型，供复盘区分作者正文与机械汇总
            result.node_type = plan_node.type
            # Issue #48 Phase 2A：检索证据事实落 stats（见 prepare_node ⑤ 注）。
            # cited_chunk_ids 只统计**最终被节点引用**的证据分块，用来衡量
            # citation 是否落在证据池内。
            result.stats.setdefault(
                "retrieved_doc_ids", list(prepared_node.get("retrieved_doc_ids") or [])
            )
            result.stats.setdefault(
                "allowed_chunk_ids", list(prepared_node.get("allowed_chunk_ids") or [])
            )
            result.stats.setdefault(
                "cited_chunk_ids",
                [str(item.chunk_id) for item in result.evidence if item.chunk_id is not None],
            )
            # #48 Fix2：extract 输出「检索记录」证据，供下游 write 继承。
            # extract 的正文是 Markdown 证据矩阵，本身不带检索 artifacts；
            # 不显式透传时 write 的 `_literature_records_from` 永远为空。
            if plan_node.type == "extract":
                records_dump = prepared_node.get("records_dump")
                if isinstance(records_dump, list) and records_dump:
                    result.artifacts = [*result.artifacts, *records_dump]
            return result

        # validate / review：不调用任何工具，只汇总依赖输出
        content = self._summarize_dependencies(dependency_outputs or {})
        warnings = [] if content else ["missing_dependency_output"]
        return ExecutionResult(
            node_id=plan_node.id,
            content=content,
            warnings=warnings,
            duration_ms=0,
            node_type=plan_node.type,
        )

    async def _execute_search(
        self,
        task: Any,
        node: PlanNode,
        plan: TaskPlan | None,
    ) -> ExecutionResult:
        if self._source is None:
            raise HumanActionRequiredError("缺少文献检索源（arXiv 或离线清单）")
        query = self._query_for(task, node, plan)
        max_results = clamp_max_results(node.input.get("max_results"))
        config = getattr(task, "config", None) or {}
        preset = config.get("workflow_preset") if isinstance(config, dict) else None
        warnings: list[str] = []

        if preset == "citation_snowballing":
            records, snow_warnings = await self._execute_snowball_search(
                query=query,
                config=config if isinstance(config, dict) else {},
                max_results=max_results,
            )
            warnings.extend(snow_warnings)
            await self._record_screening(task, query, records)
            return await self._maybe_enrich_fulltext(
                task, self._search_result(node, records, warnings=warnings)
            )

        if self._adaptive_search_enabled(task, plan):
            try:
                return await self._execute_adaptive_search(task, node, plan)
            except UpstreamTemporaryError:
                # 全部检索式失败：保留调用方（离线兜底/重试）的既有语义，不静默吞掉
                raise
            except Exception as exc:  # 自适应不可用时不阻塞评综述，退回单次检索
                logger.warning(
                    "adaptive_retrieval_failed",
                    task_id=str(getattr(task, "id", "")),
                    error=str(exc),
                )
                warnings.append("adaptive_retrieval_failed")

        records = await self._source.search(LiteratureSearch(query=query, max_results=max_results))
        await self._record_screening(task, query, records)
        return await self._maybe_enrich_fulltext(
            task, self._search_result(node, records, warnings=warnings)
        )

    def _search_result(
        self,
        node: PlanNode,
        records: list[LiteratureRecord],
        *,
        warnings: list[str],
        stats: dict[str, Any] | None = None,
    ) -> ExecutionResult:
        """检索记录 → 节点执行结果（legacy 与自适应两条路径共用）。"""
        content = "\n".join(
            f"- {record.title} ({record.source_id}) {record.source_url}" for record in records
        )
        result = ExecutionResult(
            node_id=node.id,
            content=content,
            artifacts=[record.model_dump(mode="json") for record in records],
            warnings=warnings,
            duration_ms=0,
            node_type=node.type,
        )
        if stats:
            result.stats = dict(stats)
        return result

    async def _maybe_enrich_fulltext(self, task: Any, result: ExecutionResult) -> ExecutionResult:
        """全文增强；抓取失败只降级为纯元数据证据，绝不拖垮检索节点。"""
        if not self._fulltext_requested(task):
            return result
        try:
            return await self._enrich_search_records(task, result)
        except Exception as exc:
            logger.warning(
                "fulltext_enrich_failed",
                task_id=str(getattr(task, "id", "")),
                error=str(exc),
            )
            result.warnings.append(FULLTEXT_WARNING_FAILED)
            return result

    def _adaptive_search_enabled(self, task: Any, plan: TaskPlan | None) -> bool:
        """自适应检索启用条件：全局开关 + 非离线/锁定语料 + 有可用检索式。"""
        if not get_settings().adaptive_retrieval.enabled:
            return False
        config = getattr(task, "config", None) or {}
        if not isinstance(config, dict):
            return False
        if (
            config.get("offline_dataset")
            or config.get("reference_library")
            or config.get("strict_corpus")
        ):
            return False
        if config.get("workflow_preset") == "citation_snowballing":
            return False
        if plan is not None and plan.search_queries:
            return True
        raw = config.get("search_queries")
        return isinstance(raw, list) and any(str(item).strip() for item in raw)

    async def _execute_adaptive_search(
        self, task: Any, node: PlanNode, plan: TaskPlan | None
    ) -> ExecutionResult:
        """三轮自适应检索（R1 分面主检 → R2 子维度拆检 → R3 引文滚雪球）。"""
        settings = get_settings().adaptive_retrieval
        config = getattr(task, "config", None) or {}
        if not isinstance(config, dict):
            config = {}
        plan_queries = [
            str(item).strip()
            for item in (plan.search_queries if plan is not None else [])
            if str(item).strip()
        ]
        configured = [
            str(item).strip() for item in config.get("search_queries") or [] if str(item).strip()
        ]
        primary = _dedupe_queries(configured or plan_queries, settings.max_primary_queries)
        remaining = [item for item in plan_queries if item not in primary]
        subtopics = _dedupe_queries(remaining, 3)
        node_max = clamp_max_results(node.input.get("max_results"))
        raw_target = config.get("max_documents")
        target = int(raw_target) if isinstance(raw_target, int) and raw_target > 0 else node_max
        target = max(1, min(target, MAX_SEARCH_RESULTS))
        topic = str(config.get("topic") or getattr(task, "title", "") or "").strip()

        retriever = AdaptiveRetriever(
            searcher=self._build_adaptive_searcher(),
            scorer=RelevanceScorer(settings=settings),
            settings=settings,
            snowballer=self._build_adaptive_snowballer(),
            on_query=lambda query, records: self._record_screening(task, query, records),
        )
        outcome = await retriever.run(
            topic=topic,
            primary_queries=primary,
            subtopic_queries=subtopics,
            target_count=target,
        )
        records = [item.record for item in outcome.selections]
        warnings = list(outcome.warnings)
        if not records:
            warnings.append("adaptive_retrieval_empty")
        result = self._search_result(
            node,
            records,
            warnings=warnings,
            stats={"adaptive_retrieval": outcome.stats},
        )
        logger.info(
            "adaptive_retrieval_done",
            task_id=str(getattr(task, "id", "")),
            selected=outcome.stats.get("selected"),
            candidates=outcome.stats.get("candidates"),
            rounds=outcome.stats.get("rounds"),
        )
        return await self._maybe_enrich_fulltext(task, result)

    def _build_adaptive_searcher(self) -> BilingualSearcher:
        """按语言拆源：中文查询走万方（若存在），英文走其余源的聚合。"""
        from app.tools.literature.source_registry import MultiSourceLiteratureSource

        source = self._source
        assert source is not None
        nested = getattr(source, "sources", None)
        chinese: Any | None = None
        others: list[Any] = []
        if isinstance(nested, list) and nested:
            for item in nested:
                if "wanfang" in type(item).__name__.casefold():
                    chinese = item
                else:
                    others.append(item)
        english = (
            MultiSourceLiteratureSource(others, per_source_limit=MAX_SEARCH_RESULTS)
            if others
            else None
        )
        return BilingualSearcher(chinese=chinese, english=english, fallback=source)

    def _build_adaptive_snowballer(
        self,
    ) -> Callable[[list[LiteratureRecord], int], Awaitable[list[LiteratureRecord]]] | None:
        """1 跳引文滚雪球：OpenAlex 向后（参考文献）+ 向前（被引）。"""
        openalex = _find_openalex_source(self._source)
        if openalex is None:
            return None

        async def _snowball(seeds: list[LiteratureRecord], limit: int) -> list[LiteratureRecord]:
            collected: list[LiteratureRecord] = []
            for record in seeds:
                if len(collected) >= limit:
                    break
                work_id = _openalex_work_id(record)
                if not work_id:
                    try:
                        resolved = await openalex.resolve_work(record.title)
                    except Exception:
                        resolved = None
                    if resolved is not None:
                        work_id = resolved[0]
                if not work_id:
                    continue
                for fetch in (openalex.fetch_references, openalex.fetch_citing_works):
                    if len(collected) >= limit:
                        break
                    try:
                        fetched = await fetch(work_id, max_results=limit)
                    except Exception as exc:
                        logger.warning(
                            "adaptive_retrieval_snowball_fetch_failed",
                            work_id=work_id,
                            error=str(exc),
                        )
                        continue
                    collected.extend(fetched)
            return dedupe_records(collected)[:limit]

        return _snowball

    async def _execute_snowball_search(
        self,
        *,
        query: str,
        config: dict[str, Any],
        max_results: int,
    ) -> tuple[list[LiteratureRecord], list[str]]:
        """引文滚雪球（Issue #32 Phase 2B）：1 跳向后/向前扩展 + 三键去重。"""
        from app.orchestration.services.task_refresh import record_keys

        warnings: list[str] = []
        openalex = _find_openalex_source(self._source)
        if openalex is None:
            warnings.append("当前文献源不含 OpenAlex，引文滚雪球已降级为普通检索。")
            assert self._source is not None
            records = await self._source.search(
                LiteratureSearch(query=query, max_results=max_results)
            )
            return records, warnings

        raw_seeds = config.get("seed_dois") or []
        seed_inputs = [str(item).strip() for item in raw_seeds if str(item).strip()][:5]
        direction = str(config.get("snowball_direction") or "both")
        if direction not in {"both", "backward", "forward"}:
            direction = "both"

        # 上限遵循节点 max_results 与任务 max_documents
        task_max_docs = config.get("max_documents")
        cap = (
            min(max_results, int(task_max_docs))
            if isinstance(task_max_docs, int) and task_max_docs > 0
            else max_results
        )

        seeds: list[tuple[str, LiteratureRecord]] = []
        for seed_text in seed_inputs:
            try:
                resolved = await openalex.resolve_work(seed_text)
            except Exception as exc:
                warnings.append(f"种子论文解析失败（{seed_text}）：{exc}")
                continue
            if resolved is not None:
                seeds.append(resolved)

        # 未提供种子或全部解析失败时，先精准检索取 Top 3 作为种子论文
        if not seeds:
            assert self._source is not None
            initial = await self._source.search(LiteratureSearch(query=query, max_results=5))
            for record in initial[:3]:
                if record.source_id.lower().startswith("openalex:"):
                    wid = record.source_id.split(":", 1)[1].strip()
                    if wid:
                        seeds.append((wid, record))
                        continue
                try:
                    resolved = await openalex.resolve_work(record.title)
                except Exception:
                    resolved = None
                if resolved is not None:
                    seeds.append(resolved)

        merged: list[LiteratureRecord] = []
        seen_keys: set[str] = set()

        def _add_unique(record: LiteratureRecord) -> bool:
            keys = record_keys(record)
            if keys and (keys & seen_keys):
                return False
            seen_keys.update(keys)
            merged.append(record)
            return True

        for _, seed_record in seeds:
            if len(merged) >= cap:
                break
            _add_unique(seed_record)

        per_hop = max(5, cap)
        for work_id, _ in seeds:
            if len(merged) >= cap:
                break
            if direction in {"both", "backward"}:
                try:
                    refs = await openalex.fetch_references(work_id, max_results=per_hop)
                except Exception as exc:
                    warnings.append(f"向后引文扩展失败（{work_id}）：{exc}")
                    refs = []
                for rec in refs:
                    if len(merged) >= cap:
                        break
                    _add_unique(rec)
            if direction in {"both", "forward"} and len(merged) < cap:
                try:
                    citings = await openalex.fetch_citing_works(work_id, max_results=per_hop)
                except Exception as exc:
                    warnings.append(f"向前施引扩展失败（{work_id}）：{exc}")
                    citings = []
                for rec in citings:
                    if len(merged) >= cap:
                        break
                    _add_unique(rec)

        return merged[:cap], warnings

    async def _record_screening(
        self,
        task: Any,
        query: str,
        records: list[LiteratureRecord],
    ) -> None:
        """把检索结果写进筛选表（PRISMA 的「识别」阶段）。

        ## 为什么必须在这里写

        检索结果此前只落在节点 artifacts 里，`screening_record` 一直是空的 ——
        用户跑完检索打开筛选页只看到「还没有候选记录」，PRISMA 全 0。
        筛选页与 PRISMA 都读 screening 表，不落库就等于功能没启用。

        ## 失败不阻断检索

        筛选是附加能力（用户可以不筛直接看结果）。落库失败只记 warning，
        不能让检索节点因此重试——否则外部检索会被重复调用。
        """
        if self._screening_recorder is None or not records:
            return
        task_id = getattr(task, "id", None)
        if task_id is None:
            return
        try:
            await self._screening_recorder(task_id, query, records)
        except Exception:  # 落库异常不升级：不能让检索因此重试
            logger.warning(
                "screening_record_failed", task_id=str(task_id), query=query, exc_info=True
            )

    # ===== 缝 4/5：校验与复盘 ====

    async def validate_node(self, task: Any, result: ExecutionResult) -> ValidationReport:
        """委托校验 Agent；返回类型化 `ValidationReport`。

        引用真实性核验（Issue #3 / 计划 §2.6）：核验器存在且能从检索 artifacts 解析出候选时，
        先执行 `verify_many`，再把结论以 `reference_verifications` 随载荷交给校验 Agent。
        核验依赖外部元数据源，异常只降级为「无核验结论」，不得让校验节点失败。

        ## `validation_enabled=False`（实验画像）

        **不调用校验 Agent**（省一次 LLM 调用），直接返回通过。
        必须在 `issues` 里留痕 —— 否则事后无法区分「真通过」与「压根没校验」，
        实验数据会失真。
        """
        if not self._flag(task, "validation_enabled"):
            return ValidationReport(
                passed=True,
                score=100.0,
                checks=[],
                retryable=False,
                feedback="校验已跳过（validation_enabled=False，实验画像）",
            )
        if self._validator is None:
            raise HumanActionRequiredError("缺少校验 Agent")
        prepared = self.prepared_for(result.node_id) or {}
        request: dict[str, Any] = {
            "node_id": result.node_id,
            "title": self._node_title(result.node_id),
            "result": result.content,
            "evidence": [item.model_dump(mode="json") for item in result.evidence],
            "evidence_pool": prepared.get("evidence", []),
            "execution_result": result.model_dump(mode="json"),
            "task_id": str(getattr(task, "id", "")),
            "trace_id": self._trace_id(task),
            # Issue #6：search/validate/review 的 content 是机械汇总（依赖输出拼接），
            # 跨节点复述属固有形态，须与作者正文区分，否则会触发无法通过重试修复的失败
            "content_role": content_role_for_node(self._node_type(result.node_id)),
        }
        verifications = await self._verify_artifacts(result)
        if verifications:
            request["reference_verifications"] = [
                verification.model_dump(mode="json") for verification in verifications
            ]
        # 节点级模型路由（混合处理）：校验节点按 "validate" 选路
        with node_type_scope("validate"):
            payload = await self._validator.execute(request)
        if isinstance(payload, ValidationReport):
            report = payload
        else:
            known_fields = set(ValidationReport.model_fields)
            report = ValidationReport.model_validate(
                {key: value for key, value in payload.items() if key in known_fields}
            )
        return self._apply_writing_quality_gate(result, report)

    def _apply_writing_quality_gate(
        self, result: ExecutionResult, report: ValidationReport
    ) -> ValidationReport:
        """`write` 节点追加确定性写作质量检查（0 LLM 成本）。

        两类坏味道由 `audit_writing_quality` 正则识别：连续「作者(年份)」逐篇罗列、
        「模型推断」机器标签。命中时把报告判为不通过并置 `retryable=True`，
        调度器会按既有机制重做当前节点，并把 feedback 注入执行 Prompt 的
        修订要求段（见 `prompts.render_executor_prompt` 的 validation_feedback_section）。

        只在节点类型明确为 `write` 时生效：离线/降级路径的占位正文、
        extract 的结构化矩阵都不应被本闸门误伤。
        """
        node_type = result.node_type or self._node_type(result.node_id)
        if node_type != "write":
            return report
        audit = audit_writing_quality(result.content)
        check = ValidationCheck(
            name="writing_quality",
            passed=audit.passed,
            message=audit.feedback or "ok",
            advisory=False,
        )
        checks = [*report.checks, check]
        if audit.passed:
            return report.model_copy(update={"checks": checks})
        feedback = report.feedback.strip()
        merged = f"{feedback}；{audit.feedback}" if feedback else audit.feedback
        logger.info(
            "writing_quality_gate_failed",
            node_id=result.node_id,
            laundry_list_streak=audit.laundry_list_streak,
            has_robot_tag=audit.has_robot_tag,
        )
        return report.model_copy(
            update={
                "passed": False,
                "checks": checks,
                "retryable": True,
                "feedback": merged,
            }
        )

    async def _verify_artifacts(self, result: ExecutionResult) -> list[Any]:
        """对检索节点 artifacts 做引用真实性核验；无核验器 / 无候选 / 异常时返回空列表。"""
        if self._reference_verifier is None or not result.artifacts:
            return []
        try:
            candidates = candidates_from_artifacts(result.artifacts)
            if not candidates:
                return []
            return list(await self._reference_verifier.verify_many(candidates))
        except Exception as exc:  # 外部核验失败不得让校验节点失败
            logger.warning("reference_verification_failed", node_id=result.node_id, error=str(exc))
            return []

    async def review(self, task: Any, results: list[ExecutionResult]) -> ReviewReport:
        """只基于已持久化结果组装复盘报告；不调用外部工具。"""
        if not results:
            raise HumanActionRequiredError("复盘缺少节点结果")
        if self._reviewer is None:
            raise HumanActionRequiredError("缺少复盘 Agent")
        config = getattr(task, "config", None) or {}
        if not isinstance(config, dict):
            config = {}
        payload = await self._reviewer.execute(
            {
                "task_id": str(getattr(task, "id", "")),
                "trace_id": self._trace_id(task),
                # 综述标题与引用样式：复盘据此渲染「参考文献」（用户反馈 2026-12-01：
                # 不得把 source_url 原样拼进成稿，按任务选择的引用样式输出）。
                "topic": str(config.get("topic") or getattr(task, "title", "") or "文献综述"),
                "citation_style": config.get("citation_style"),
                # 锁定语料的权威题录（用户反馈 2026-12-01）：写节点证据只有 doc_id，
                # 复盘靠它补作者/年份并去掉「题名-作者连写」的文件名式题名。
                "corpus_metadata": self._review_corpus_metadata(config),
                "results": [item.model_dump(mode="json") for item in results],
            }
        )
        if isinstance(payload, ReviewReport):
            return payload
        return ReviewReport.model_validate(payload)

    # ===== 辅助 =====

    @staticmethod
    def _requirement(task: Any) -> str:
        description = str(getattr(task, "description", "") or "").strip()
        title = str(getattr(task, "title", "") or "").strip()
        base = description or title
        config = getattr(task, "config", None) or {}
        if isinstance(config, dict) and config.get("reference_library"):
            raw_count = config.get("reference_library_count")
            if isinstance(raw_count, int) and raw_count > 0 and "required_evidence" not in base:
                base = (
                    f"{base}；仅使用用户引用库（共 {raw_count} 篇，不访问外部检索源），"
                    f"所有节点目标文献数与 required_evidence 不得超过 {raw_count}"
                )
        return base

    @staticmethod
    def _trace_id(task: Any) -> str:
        config = getattr(task, "config", None) or {}
        if isinstance(config, dict) and config.get("trace_id"):
            return str(config["trace_id"])
        return f"literature-{getattr(task, 'id', 'unknown')}"

    @staticmethod
    def _review_corpus_metadata(config: dict[str, Any]) -> list[dict[str, Any]]:
        """兼容入口：实现见模块级 ``review_corpus_metadata``。"""
        return review_corpus_metadata(config)

    @staticmethod
    def _as_node(node: PlanNode | dict[str, Any]) -> PlanNode:
        if isinstance(node, PlanNode):
            return node
        return PlanNode.model_validate(node)

    def _query_for(
        self,
        task: Any,
        node: PlanNode,
        plan: TaskPlan | None,
    ) -> str:
        query = str(node.input.get("query", "")).strip()
        if query:
            return query
        current_plan = plan or self._plan
        if current_plan is not None and current_plan.search_queries:
            return current_plan.search_queries[0]
        return str(getattr(task, "title", "") or "")[:300] or "literature review"

    def _rebased_dependency_outputs(
        self,
        dependency_outputs: dict[str, Any],
        target_evidence: list[Evidence],
    ) -> dict[str, str]:
        """把依赖输出中的 `[E{n}]` 重定位到当前节点证据池（保持本地编号可解析）。"""
        index = {
            self._evidence_identity_key(item): position
            for position, item in enumerate(target_evidence, start=1)
        }
        rebased: dict[str, str] = {}
        for dep_id, output in dependency_outputs.items():
            if isinstance(output, dict):
                text = str(output.get("result", "") or output.get("content", ""))
            else:
                text = str(output)
            rebased[dep_id] = self._rebase_markers(text, dep_id, index)
        return rebased

    def _summarize_dependencies(
        self,
        dependency_outputs: dict[str, Any],
        target_evidence: list[Evidence] | None = None,
    ) -> str:
        """汇总依赖输出；把各依赖节点的局部 `[E{n}]` 重定位到当前节点的证据池。

        证据按 (doc_id, chunk_id) 归一：能在当前节点证据池中找到的保留并改为本地编号，
        找不到的标记直接去掉——否则汇总文本会出现无法解析的引用（Plan 3 引用可回溯要求）。
        """
        target = target_evidence or []
        index = {
            self._evidence_identity_key(item): position
            for position, item in enumerate(target, start=1)
        }
        lines = []
        for dep_id, output in dependency_outputs.items():
            if isinstance(output, dict):
                text = str(output.get("result", "") or output.get("content", ""))
            else:
                text = str(output)
            lines.append(f"[{dep_id}] {self._rebase_markers(text, dep_id, index)}".strip())
        return "\n".join(lines)

    def _rebase_markers(
        self,
        text: str,
        source_node_id: str,
        index: dict[tuple[str, str, str], int],
    ) -> str:
        """按来源节点的证据清单重写 `[E{n}]`。

        证据身份用 `_evidence_identity_key`：元数据证据（无 doc/chunk）按
        「来源 URL + 题名」匹配。旧实现只认 `(doc_id, chunk_id)`，所有 metadata
        都落到 `("None", "None")` 同一个槽位 —— 来源正文的 9 条元数据引用会被
        改写成同一个编号，引用可追溯性被静默破坏（#48 Fix2 冒烟缺陷）。
        """
        prepared = self.prepared_for(source_node_id) or {}
        source = [Evidence.model_validate(item) for item in prepared.get("evidence", [])]

        def replace(match: re.Match[str]) -> str:
            number = int(match.group(1))
            if number < 1 or number > len(source):
                return ""
            evidence = source[number - 1]
            local = index.get(self._evidence_identity_key(evidence))
            return f"[E{local}]" if local else ""

        rebased = re.sub(r"\[E(\d+)\]", replace, text)
        return re.sub(r"[ \t]{2,}", " ", rebased).strip()


class LiteratureNodeExecutor(BaseAgent):
    """把 `LiteratureReviewWorkflow.execute_node` 适配成调度器可用的 executor。"""

    def __init__(self, workflow: LiteratureReviewWorkflow, task: Any) -> None:
        super().__init__()
        self._workflow = workflow
        self._task = task

    @property
    def agent_type(self) -> str:
        return "executor"

    async def _run(self, input_data: dict[str, Any]) -> dict[str, Any]:
        node = self._workflow.require_node(str(input_data.get("node_id", "")))
        # 重生成：复用首次准备好的证据集，并把校验反馈传给执行器
        prepared = self._workflow.prepared_for(node.id)
        execution = await self._workflow.execute_node(
            self._task,
            node,
            dependency_outputs=input_data.get("dependency_outputs"),
            validation_feedback=str(input_data.get("validation_feedback", "")),
            prepared=prepared,
        )
        prepared_after = self._workflow.prepared_for(node.id) or {}
        return {
            "node_id": node.id,
            "result": execution.content,
            "status": "completed",
            "used_tools": [],
            "warnings": execution.warnings,
            "execution_result": execution.model_dump(mode="json"),
            "evidence_pool": prepared_after.get("evidence", []),
        }


class LiteratureNodeValidator(BaseAgent):
    """把 `LiteratureReviewWorkflow.validate_node` 适配成调度器可用的 validator。"""

    def __init__(self, workflow: LiteratureReviewWorkflow, task: Any) -> None:
        super().__init__()
        self._workflow = workflow
        self._task = task

    @property
    def agent_type(self) -> str:
        return "validator"

    async def _run(self, input_data: dict[str, Any]) -> dict[str, Any]:
        payload = input_data.get("execution_result")
        if isinstance(payload, dict):
            try:
                result = ExecutionResult.model_validate(payload)
            except PydanticValidationError:
                result = None
        else:
            result = None
        if result is None:
            result = ExecutionResult(
                node_id=str(input_data.get("node_id", "")),
                content=str(input_data.get("result", "")),
                duration_ms=0,
            )
        report = await self._workflow.validate_node(self._task, result)
        return report.model_dump(mode="json")


__all__ = [
    "EVIDENCE_NODE_TYPES",
    "REQUIRED_NODE_TYPES",
    "LiteratureNodeExecutor",
    "LiteratureNodeValidator",
    "LiteraturePlanContractError",
    "LiteratureReviewWorkflow",
    "clamp_plan_for_reference_library",
    "render_executor_prompt",
    "render_planner_prompt",
]
