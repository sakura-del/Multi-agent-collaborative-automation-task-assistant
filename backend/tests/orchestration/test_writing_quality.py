"""写作质量确定性闸门（paper quality v2）。

覆盖三类契约：
1. 连续「作者(年份)」逐篇罗列 → 拦截；
2. 主题综合/横向对比段落 → 通过；
3. 工作流 `validate_node` 只对 `write` 节点追加该闸门，命中后置 retryable + feedback。
"""

from __future__ import annotations

import uuid
from typing import Any

import pytest

from app.orchestration.contracts import ExecutionResult, PlanNode, TaskPlan
from app.orchestration.validation.writing_quality import audit_writing_quality
from app.orchestration.workflows.literature_review import LiteratureReviewWorkflow

# 4 句连续「作者(年份)」开头（每句 >= 12 字），模拟逐篇流水账
_LAUNDRY = (
    "张三等（2024）提出了基于注意力机制的多模态融合方法，将准确率提升至 92.3%。"
    "李四等（2024）构建了跨域知识图谱，在公开数据集上取得 88.5% 的 F1。"
    "王五等（2025）引入对比学习目标，使小样本场景的召回率提高到 85.1%。"
    "赵六等（2025）设计了轻量化推理框架，把端到端延迟压缩到 12ms。"
)

# 按技术路线横向综合（没有连续作者年份开头），应通过
_THEMATIC = (
    "多模态融合方法可归纳为注意力对齐与对比学习两条技术路线：前者以 [E1] 为代表，"
    "在精度上更优但显存开销较大；后者 [E2][E3] 在小样本场景召回更高、训练更稳定。"
    "早期工作多依赖单模态特征拼接，近期研究转向统一表征空间下的跨模态对齐，"
    "但两条路线在长尾分布上的性能仍缺少系统对比，构成可进一步研究的方向。"
)


class TestAuditWritingQuality:
    def test_consecutive_author_year_laundry_is_flagged(self) -> None:
        audit = audit_writing_quality(_LAUNDRY)

        assert audit.passed is False
        assert audit.laundry_list_streak >= 4
        assert "流水账" in audit.feedback

    def test_thematic_comparison_passes(self) -> None:
        audit = audit_writing_quality(_THEMATIC)

        assert audit.passed is True
        assert audit.laundry_list_streak == 0
        assert audit.has_robot_tag is False
        assert audit.feedback == ""

    def test_robot_tag_is_flagged(self) -> None:
        audit = audit_writing_quality("现有研究对该维度的长期评估仍不足，该结论为模型推断。")

        assert audit.passed is False
        assert audit.has_robot_tag is True
        assert "模型推断" in audit.feedback

    def test_author_year_in_table_or_list_is_ignored(self) -> None:
        """表格行、列表项和标题不算正文句子，不应误伤结构化输出。"""
        content = "## 对比\n\n| 张三等（2024） | 92.3% |\n| 李四等（2024） | 88.5% |\n\n- 张三等（2024）方法\n- 李四等（2024）方法"

        assert audit_writing_quality(content).passed is True


class _StubValidator:
    """校验 Agent 替身：总是返回通过，用于隔离写作质量闸门。"""

    def __init__(self) -> None:
        self.calls = 0

    async def execute(self, request: dict[str, Any]) -> dict[str, Any]:
        self.calls += 1
        return {
            "passed": True,
            "score": 90.0,
            "checks": [{"name": "evidence_is_cited", "passed": True, "message": "ok"}],
            "retryable": False,
            "feedback": "ok",
        }


class _FakeTask:
    def __init__(self, **config: Any) -> None:
        self.id = uuid.uuid4()
        self.title = "检索增强生成综述"
        self.config = config
        self.user_id = uuid.uuid4()


def _workflow() -> LiteratureReviewWorkflow:
    return LiteratureReviewWorkflow(validator=_StubValidator())


def _result(content: str, *, node_type: str | None = "write") -> ExecutionResult:
    return ExecutionResult(node_id="n4", content=content, duration_ms=0, node_type=node_type)


class TestWritingQualityGateInWorkflow:
    @pytest.mark.asyncio
    async def test_write_node_with_laundry_list_is_blocked_and_retryable(self) -> None:
        workflow = _workflow()

        report = await workflow.validate_node(_FakeTask(validation_enabled=True), _result(_LAUNDRY))

        assert report.passed is False
        assert report.retryable is True
        check = next(item for item in report.checks if item.name == "writing_quality")
        assert check.passed is False
        assert "流水账" in report.feedback

    @pytest.mark.asyncio
    async def test_write_node_with_robot_tag_is_blocked(self) -> None:
        workflow = _workflow()

        report = await workflow.validate_node(
            _FakeTask(validation_enabled=True), _result("此处为模型推断，现有证据未覆盖。")
        )

        assert report.passed is False
        assert report.retryable is True

    @pytest.mark.asyncio
    async def test_thematic_write_node_passes(self) -> None:
        workflow = _workflow()

        report = await workflow.validate_node(
            _FakeTask(validation_enabled=True), _result(_THEMATIC)
        )

        assert report.passed is True
        check = next(item for item in report.checks if item.name == "writing_quality")
        assert check.passed is True

    @pytest.mark.asyncio
    async def test_non_write_node_is_not_gated(self) -> None:
        """extract 的结构化矩阵（可能含作者年份）不应被写作闸门拦截。"""
        workflow = _workflow()

        report = await workflow.validate_node(
            _FakeTask(validation_enabled=True), _result(_LAUNDRY, node_type="extract")
        )

        assert report.passed is True
        assert all(item.name != "writing_quality" for item in report.checks)


class TestWriteScopeInjection:
    """write 节点描述必须带 scope / exclude 与其他章节标题（MECE 互斥）。"""

    def _plan(self) -> TaskPlan:
        return TaskPlan(
            version=1,
            topic="检索增强生成综述方法",
            research_questions=["RAG 的评估方法有哪些"],
            search_queries=["RAG evaluation"],
            acceptance_criteria=["覆盖主要方法"],
            nodes=[
                PlanNode(id="n1", type="extract", title="抽取证据矩阵"),
                PlanNode(
                    id="n2",
                    type="write",
                    title="研究背景与问题演进",
                    input={"scope": "背景与问题演进", "exclude": "不展开方法细节"},
                ),
                PlanNode(id="n3", type="write", title="技术路线横向对比"),
                PlanNode(id="n4", type="review", title="复盘"),
            ],
        )

    def test_write_description_contains_scope_exclude_and_other_titles(self) -> None:
        plan = self._plan()
        workflow = _workflow()

        description = workflow._write_description(plan.nodes[1], plan)

        assert "研究背景与问题演进" in description
        assert "本节范围（scope）：背景与问题演进" in description
        assert "明确不展开（exclude）：不展开方法细节" in description
        assert "其他章节已覆盖（本节勿重复）：技术路线横向对比" in description

    def test_write_description_without_scope_keeps_titles(self) -> None:
        plan = self._plan()
        workflow = _workflow()

        description = workflow._write_description(plan.nodes[2], plan)

        assert "其他章节已覆盖（本节勿重复）：研究背景与问题演进" in description
