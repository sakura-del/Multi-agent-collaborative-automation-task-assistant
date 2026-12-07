"""Idea Card 构建器与 extract 三元组解析（Issue #85）单元测试。

覆盖：
- 模型 ``extra="forbid"``；
- 引用越界 / 伪造编号过滤（卡片必须绑定合法 ``E#``）；
- locators 白名单（不透出模型返回的任意键）；
- 空白矩阵与三元组聚合、旧任务降级；
- LLM 输出非法时的重试与最终失败；
- reviewer 侧三元组解析（局部编号 → 全局编号）。
"""

from __future__ import annotations

import json
from types import SimpleNamespace
from typing import Any

import pytest
from pydantic import ValidationError

from app.tools.literature.idea_card_builder import (
    IdeaCard,
    IdeaCardGenerationError,
    build_idea_cards,
    collect_context,
    normalize_cards,
    parse_extract_insights,
)

VALID_REFS = {1: "Ragas", 2: "RAGTruth"}


def _raw_card(
    *,
    title: str = "融合论断核验的检索增强",
    refs: list[str] | None = None,
    locators: list[dict[str, Any]] | None = None,
    **overrides: Any,
) -> dict[str, Any]:
    card: dict[str, Any] = {
        "card_id": "idea-1",
        "title": title,
        "problem": "现有综述系统只核验书目，不核验论断。",
        "insight": "引用可靠性的瓶颈在论断级证据链。",
        "proposed_mechanism": "在写节点前插入论断-证据对齐闸门。",
        "validation_plan": "在 120-run 消融上对比错误引用率。",
        "cited_ref_ids": ["E1", "E99", "1"] if refs is None else refs,
        "locators": [{"page_start": 3, "evil": "x"}] if locators is None else locators,
        "novelty_rationale": "首次把四态核验前置到生成期。",
    }
    card.update(overrides)
    return card


class FakeLLM:
    def __init__(self, outputs: list[str]) -> None:
        self.outputs = list(outputs)
        self.calls = 0

    async def chat(self, messages: list[Any], **kwargs: Any) -> SimpleNamespace:
        self.calls += 1
        index = min(self.calls - 1, len(self.outputs) - 1)
        return SimpleNamespace(content=self.outputs[index])


class TestIdeaCardModel:
    def test_extra_fields_forbidden(self) -> None:
        with pytest.raises(ValidationError):
            IdeaCard(
                card_id="idea-1",
                title="t",
                problem="p",
                insight="i",
                proposed_mechanism="m",
                validation_plan="v",
                cited_ref_ids=["E1"],
                hacked="x",  # type: ignore[call-arg]
            )


class TestNormalizeCards:
    def test_filters_unknown_refs(self) -> None:
        cards = normalize_cards([_raw_card()], valid_refs=VALID_REFS)

        assert len(cards) == 1
        # "E99" 不在 bibliography、"1" 不是 E# 形态 → 只保留 E1
        assert cards[0].cited_ref_ids == ["E1"]

    def test_drops_cards_without_valid_refs(self) -> None:
        cards = normalize_cards(
            [_raw_card(refs=["E99"]), _raw_card(title="第二张", refs=["E2"])],
            valid_refs=VALID_REFS,
        )

        assert [card.title for card in cards] == ["第二张"]

    def test_dedupes_titles(self) -> None:
        cards = normalize_cards(
            [_raw_card(), _raw_card(card_id="idea-2", refs=["E2"])], valid_refs=VALID_REFS
        )

        assert len(cards) == 1

    def test_locators_whitelist_only(self) -> None:
        cards = normalize_cards(
            [
                _raw_card(
                    locators=[
                        {"page_start": 3, "section_title": "方法", "evil": "x"},
                        {"page_start": 0},
                        {"table_ref": "表 3"},
                    ]
                )
            ],
            valid_refs=VALID_REFS,
        )

        locators = cards[0].locators
        assert len(locators) == 2
        dumped = [item.model_dump() for item in locators]
        assert dumped[0] == {
            "page_start": 3,
            "page_end": None,
            "section_title": "方法",
            "table_ref": None,
        }
        assert dumped[1] == {
            "page_start": None,
            "page_end": None,
            "section_title": None,
            "table_ref": "表 3",
        }

    def test_missing_required_text_drops_card(self) -> None:
        cards = normalize_cards([_raw_card(insight="  ")], valid_refs=VALID_REFS)

        assert cards == []


class TestCollectContext:
    def test_collects_gaps_and_insights(self) -> None:
        review_report = {
            "evidence_matrix": {
                "questions": ["论断核验", "检索召回"],
                "cells": [
                    {"question_index": 0, "bucket": "gap", "summary": "缺少论断级证据"},
                    {"question_index": 1, "bucket": "strong", "summary": "证据充分"},
                    {"question_index": 1, "bucket": "weak_or_caveat", "summary": "单数据集"},
                ],
            },
            "stats": {
                "extract_insights": [
                    {
                        "ref_index": 1,
                        "effective_mechanism": "对齐闸门",
                        "failure_condition": "长文",
                        "open_problem": "跨语言",
                    }
                ]
            },
        }

        refs, gaps, insights = collect_context(
            review_report=review_report,
            bibliography=[{"index": 1, "title": "A"}, {"title": "B"}, {"index": "2", "title": "C"}],
        )

        # 非法/缺失 index 按列表顺序补位（历史任务兼容）
        assert refs == {1: "A", 2: "B", 3: "C"}
        assert [gap["bucket"] for gap in gaps] == ["gap", "weak_or_caveat"]
        assert gaps[0]["question"] == "论断核验"
        assert len(insights) == 1

    def test_legacy_report_degrades_to_empty(self) -> None:
        refs, gaps, insights = collect_context(
            review_report={"final_markdown": "旧报告"},
            bibliography=[{"index": 1, "title": "A"}],
        )

        assert refs == {1: "A"}
        assert gaps == [] and insights == []


class TestParseExtractInsights:
    def test_maps_local_to_global_and_remap(self) -> None:
        results = [
            {
                "node_id": "n4",
                "node_type": "extract",
                "content": (
                    "| 文献编号 | ... |\n\n"
                    "- [E1] 有效机制：对齐闸门；失效条件：长文；开放瓶颈：跨语言\n"
                    "- [E2] 没有分隔符的行应被忽略\n"
                ),
            },
            {
                "node_id": "n9",
                "node_type": "write",
                "content": "- [E1] 有效机制：x；失效条件：y；开放瓶颈：z",
            },
        ]

        insights = parse_extract_insights(
            results,
            {("n4", 1): 2},
            {2: 5},
        )

        assert len(insights) == 1
        assert insights[0]["ref_index"] == 5
        assert insights[0]["effective_mechanism"] == "对齐闸门"
        assert insights[0]["failure_condition"] == "长文"
        assert insights[0]["open_problem"] == "跨语言"

    def test_unmapped_reference_kept_as_none(self) -> None:
        results = [
            {
                "node_id": "n4",
                "node_type": "extract",
                "content": "- [E3] 有效机制：m；失效条件：f；开放瓶颈：p\n",
            }
        ]

        insights = parse_extract_insights(results, {})

        assert insights[0]["ref_index"] is None


class TestBuildIdeaCards:
    def _report(self) -> dict[str, Any]:
        return {
            "final_markdown": "## 引言\n\n正文。",
            "bibliography": [{"index": 1, "title": "A"}, {"index": 2, "title": "B"}],
            "evidence_matrix": {
                "questions": ["论断核验"],
                "cells": [{"question_index": 0, "bucket": "gap", "summary": "缺少论断证据"}],
            },
        }

    @pytest.mark.asyncio
    async def test_requires_bibliography(self) -> None:
        llm = FakeLLM([json.dumps({"cards": []})])

        with pytest.raises(IdeaCardGenerationError):
            await build_idea_cards(
                task_id="t1",
                topic="主题",
                review_report={"bibliography": []},
                bibliography=[],
                llm=llm,  # type: ignore[arg-type]
            )

        assert llm.calls == 0

    @pytest.mark.asyncio
    async def test_bibliography_without_index_uses_position(self) -> None:
        """历史/种子数据缺 ``index`` 时按列表顺序补位（#85 E2E 暴露的真实场景）。"""
        llm = FakeLLM([json.dumps({"cards": [_raw_card(refs=["E2"])]}, ensure_ascii=False)])

        response = await build_idea_cards(
            task_id="t1",
            topic="主题",
            review_report={"final_markdown": "## 引言\n\n正文。"},
            bibliography=[{"title": "A"}, {"title": "B"}],
            llm=llm,  # type: ignore[arg-type]
        )

        assert response.cards[0].cited_ref_ids == ["E2"]

    @pytest.mark.asyncio
    async def test_retries_invalid_then_succeeds(self) -> None:
        valid = json.dumps(
            {
                "cards": [
                    _raw_card(card_id="idea-1"),
                    _raw_card(card_id="idea-2", title="第二张", refs=["E2"]),
                    _raw_card(card_id="idea-3", title="第三张", refs=["E1"]),
                ]
            },
            ensure_ascii=False,
        )
        llm = FakeLLM(["不是 JSON", f"```json\n{valid}\n```"])

        response = await build_idea_cards(
            task_id="t1",
            topic="主题",
            review_report=self._report(),
            bibliography=[{"index": 1, "title": "A"}, {"index": 2, "title": "B"}],
            llm=llm,  # type: ignore[arg-type]
        )

        assert llm.calls == 2
        assert len(response.cards) == 3
        assert response.cards[0].cited_ref_ids == ["E1"]
        assert response.task_id == "t1"

    @pytest.mark.asyncio
    async def test_all_invalid_raises(self) -> None:
        llm = FakeLLM([json.dumps({"cards": [_raw_card(refs=["E99"])]})])

        with pytest.raises(IdeaCardGenerationError):
            await build_idea_cards(
                task_id="t1",
                topic="主题",
                review_report=self._report(),
                bibliography=[{"index": 1, "title": "A"}],
                llm=llm,  # type: ignore[arg-type]
            )

        assert llm.calls == 2
