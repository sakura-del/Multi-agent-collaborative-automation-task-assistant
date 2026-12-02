"""盲审 5 项修复（2026-12-02，v2 交付前收口）回归测试。

覆盖：
- Fix 1：参考文献按「题名 + 第一作者/DOI」去重、正文 [E#] 同步重映射、编号 1..N 连续；
- Fix 2：摘要不再用正文首段冒充、半句截断到完整句、空摘要整节剔除；
- Fix 3：表题识别支持「表格：」，未给表题时用「所在节标题 + 核心对比」兜底；
- Fix 5：Word 成稿一/二级标题统一为 `1.` / `1.1` 编号。
"""

from __future__ import annotations

import re
from pathlib import Path
from uuid import UUID

import pytest
from docx import Document

from app.core.exceptions import ValidationException
from app.orchestration.agents.reviewer import _dedupe_bibliography, _prune_orphan_bibliography
from app.tools.literature.exporter import (
    LiteratureExporter,
    _assert_numeric_reference_sequence,
    _dedupe_report_bibliography,
    _finalize_abstract_section,
    _normalize_export_headings,
)
from app.tools.templates.rich_blocks import TableBlock, insert_three_line_table, parse_rich_blocks

USER_A = UUID("44444444-4444-4444-4444-444444444444")
TASK_ID = UUID("66666666-6666-6666-6666-666666666666")


def _report(markdown: str, *, bibliography: list[dict], abstract: str = ""):
    from app.orchestration.contracts import ReviewReport

    return ReviewReport.model_validate(
        {
            "final_markdown": markdown,
            "bibliography": bibliography,
            "scores": {"citation_traceability": 1.0},
            "issues": [],
            "stats": {
                "node_count": 4,
                "event_count": 20,
                "total_tokens": 1000,
                "title": "检索增强生成评估综述",
                "abstract": abstract,
            },
        }
    )


DUPLICATED_WANG = [
    {
        "index": 3,
        "title": "Multi-Agent Collaborative RAG",
        "authors": ["Wang J"],
        "source_url": "https://arxiv.org/abs/2412.05838v1",
        "year": 2024,
    },
    {
        "index": 4,
        "title": "Multi-Agent Collaborative RAG",
        "authors": ["Wang J"],
        "source_id": "doc:2412.05838",
        "year": 2024,
        "journal": "arXiv",
    },
]


class TestFix1BibliographyDedupe:
    def test_dedupe_report_bibliography_merges_duplicates_and_renumbers(self) -> None:
        entries = [
            {"index": 1, "title": "Ragas 评估", "authors": ["Es S"]},
            {"index": 2, "title": "自动文献综述", "authors": ["Ali N F"]},
            *DUPLICATED_WANG,
            {"index": 5, "title": "FAIR-RAG", "authors": ["Asl M A"], "doi": "10.1/fair"},
        ]

        merged, remap = _dedupe_report_bibliography(entries)

        assert [entry["index"] for entry in merged] == [1, 2, 3, 4]
        assert len(merged) == 4
        # 同一篇 Wang J 的两条合并到 [3]，FAIR-RAG 前移为 [4]
        assert remap[3] == 3
        assert remap[4] == 3
        assert remap[5] == 4
        # 后续条目的非空字段补齐首条
        assert merged[2]["journal"] == "arXiv"

    def test_reviewer_dedupe_helper_uses_same_semantics(self) -> None:
        entries = [
            {"index": 1, "title": "Ragas 评估", "authors": ["Es S"]},
            *DUPLICATED_WANG,
            {"index": 5, "title": "FAIR-RAG", "authors": ["Asl M A"]},
        ]

        merged, remap = _dedupe_bibliography(entries)

        assert [entry["index"] for entry in merged] == [1, 2, 3]
        assert remap[3] == 2 and remap[4] == 2 and remap[5] == 3

    def test_docx_reference_numbers_are_contiguous(self, tmp_path: Path) -> None:
        markdown = (
            "# 检索增强生成评估综述\n\n"
            "## 摘要\n本文综述了评估方法 [E1][E2][E3][E4][E5]。\n\n"
            "## 一、研究背景\n现有评估缺乏统一口径 [E3][E4]。\n\n"
            "## 参考文献\n"
            "- [1] Ragas 评估\n- [2] 自动文献综述\n"
            "- [3] Multi-Agent Collaborative RAG\n- [4] Multi-Agent Collaborative RAG\n"
            "- [5] FAIR-RAG\n"
        )
        bibliography = [
            {"index": 1, "title": "Ragas 评估", "authors": ["Es S"], "year": 2023},
            {"index": 2, "title": "自动文献综述", "authors": ["Ali N F"], "year": 2024},
            *DUPLICATED_WANG,
            {"index": 5, "title": "FAIR-RAG", "authors": ["Asl M A"], "year": 2025},
        ]
        exporter = LiteratureExporter(tmp_path / "artifacts")
        artifact = exporter.export_docx(
            USER_A,
            TASK_ID,
            _report(markdown, bibliography=bibliography),
            citation_style="gbt7714",
        )
        target = exporter.resolve_for_user(USER_A, TASK_ID, artifact.artifact_id)
        doc = Document(str(target))
        numbers = [
            int(match.group(1))
            for paragraph in doc.paragraphs
            if (match := re.match(r"^\[(\d+)\]", paragraph.text.strip()))
        ]
        # 4 篇唯一文献 × 1 条编号行，且必须严格连续（1..4）
        assert numbers == [1, 2, 3, 4]

    def test_numeric_reference_gap_is_rejected(self) -> None:
        with pytest.raises(ValidationException):
            _assert_numeric_reference_sequence("## 参考文献\n[1] 甲\n[3] 乙")

    def test_contiguous_numeric_reference_passes(self) -> None:
        _assert_numeric_reference_sequence("## 参考文献\n- [1] 甲\n- [2] 乙")


class TestFix2Abstract:
    def test_half_sentence_abstract_is_trimmed_to_complete_sentence(self) -> None:
        document = (
            "## 摘要\n本文对比了多种评估方法。结果显示现有指标仍不完整以何种结"
            "\n\n## 一、研究背景\n正文。"
        )

        finalized = _finalize_abstract_section(document)

        assert "以何种结" not in finalized
        assert "## 摘要\n本文对比了多种评估方法。" in finalized
        assert "## 一、研究背景" in finalized

    def test_missing_complete_sentence_drops_abstract_section(self) -> None:
        document = "## 摘要\n这是一段没有句末标点的残句以何种结\n\n## 一、研究背景\n正文。"

        finalized = _finalize_abstract_section(document)

        assert "## 摘要" not in finalized
        assert "## 一、研究背景" in finalized

    def test_complete_abstract_is_kept(self) -> None:
        document = "## 摘要\n本文系统综述了 RAG 评估方法。\n\n## 一、研究背景\n正文。"

        finalized = _finalize_abstract_section(document)

        assert "## 摘要\n本文系统综述了 RAG 评估方法。" in finalized

    def test_overlong_abstract_is_trimmed_to_350_at_sentence_boundary(self) -> None:
        sentences = [
            f"第{index}项评估结论的描述较为完整，覆盖了方法与指标层面的差异，并给出了可复现的实验设置。"
            for index in range(1, 13)
        ]
        abstract = "".join(sentences)
        assert len(abstract) > 350
        document = f"## 摘要\n{abstract}\n\n## 一、研究背景\n正文。"

        finalized = _finalize_abstract_section(document)

        body = finalized.split("## 摘要\n", 1)[1].split("\n\n", 1)[0]
        assert 180 <= len(body) <= 350
        assert body[-1] in "。！？.!?"


class TestFix3TableCaption:
    def test_parse_rich_blocks_absorbs_biao_caption(self) -> None:
        blocks = parse_rich_blocks("表 3.2 方法对比\n| 方法 | 指标 |\n| --- | --- |\n| A | 0.9 |")

        tables = [block for block in blocks if isinstance(block, TableBlock)]
        assert len(tables) == 1
        assert tables[0].caption == "表 3.2 方法对比"

    def test_parse_rich_blocks_absorbs_gezi_caption(self) -> None:
        blocks = parse_rich_blocks("表格：方法对比\n| 方法 | 指标 |\n| --- | --- |\n| A | 0.9 |")

        tables = [block for block in blocks if isinstance(block, TableBlock)]
        assert len(tables) == 1
        assert tables[0].caption == "表格：方法对比"

    def test_insert_table_uses_section_default_caption(self) -> None:
        doc = Document()
        anchor = doc.add_paragraph("anchor")
        insert_three_line_table(
            doc,
            anchor._p,
            TableBlock(headers=["方法", "指标"], rows=[["A", "0.9"]]),
            chapter_no=1,
            table_no=1,
            default_caption="RAG 评估方法核心对比",
        )

        joined = "\n".join(paragraph.text for paragraph in doc.paragraphs)
        assert "RAG 评估方法核心对比" in joined
        assert "文献方法与核心结果对比" not in joined


class TestFix3WriteDescription:
    def test_include_table_switch_is_explicit(self) -> None:
        from app.orchestration.contracts import PlanNode, TaskPlan
        from app.orchestration.workflows.literature_review import LiteratureReviewWorkflow

        plan = TaskPlan(
            version=1,
            topic="检索增强生成评估",
            research_questions=["q1"],
            search_queries=["q1"],
            acceptance_criteria=["a1"],
            nodes=[
                PlanNode(
                    id="n1",
                    type="write",
                    title="方法对比",
                    input={"scope": "对比核心方法", "exclude": "背景", "include_table": True},
                ),
                PlanNode(
                    id="n2",
                    type="write",
                    title="应用评估",
                    input={"scope": "应用场景"},
                ),
            ],
        )
        workflow = LiteratureReviewWorkflow()

        table_desc = workflow._write_description(plan.nodes[0], plan)
        no_table_desc = workflow._write_description(plan.nodes[1], plan)

        assert "include_table）：是" in table_desc
        assert "本表专属表题" in table_desc
        assert "其他章节已覆盖" in table_desc and "应用评估" in table_desc
        assert "include_table）：否" in no_table_desc
        assert "禁止输出横向对比表" in no_table_desc


class TestFix5HeadingNormalization:
    def test_headings_are_renumbered_without_chinese_prefixes(self) -> None:
        document = (
            "## 第 1 节 研究背景与问题演进\n"
            "### 2.1 评估指标\n"
            "## 2 RAG 评估方法对比\n"
            "### 2.2 数据集\n"
            "## 摘要\n摘要正文。\n"
            "## 参考文献\n- [1] 甲"
        )

        normalized = _normalize_export_headings(document)

        assert "## 1. 研究背景与问题演进" in normalized
        assert "### 1.1 评估指标" in normalized
        assert "## 2. RAG 评估方法对比" in normalized
        assert "### 2.1 数据集" in normalized
        # 摘要/参考文献不编号
        assert "## 摘要" in normalized
        assert "## 参考文献" in normalized

    def test_h3_only_sections_are_promoted_to_chapter_level(self) -> None:
        """模型全用 `###` 输出章节时，章节应仍按 1./2. 章级编号（Word 二级标题）。"""
        document = (
            "### 研究背景与问题演进\n正文。\n"
            "### 核心技术路线与方法对比\n正文。\n"
            "## 摘要\n摘要正文。\n"
            "## 参考文献\n- [1] 甲"
        )

        normalized = _normalize_export_headings(document)

        assert "## 1. 研究背景与问题演进" in normalized
        assert "## 2. 核心技术路线与方法对比" in normalized
        assert "## 摘要" in normalized


class TestOrphanBibliographyPruning:
    """任务级引用一致性审计要求「正文引用 ↔ 参考文献」双向一致（#48 冒烟）。"""

    def test_unused_entries_are_pruned_and_remapped(self) -> None:
        bibliography = [
            {"index": 1, "title": "甲"},
            {"index": 2, "title": "乙（未被正文引用）"},
            {"index": 3, "title": "丙"},
        ]

        pruned, remap = _prune_orphan_bibliography("正文引用甲 [E1] 与丙 [E3]。", bibliography)

        assert [entry["index"] for entry in pruned] == [1, 2]
        assert [entry["title"] for entry in pruned] == ["甲", "丙"]
        assert remap == {1: 1, 3: 2}

    def test_no_citations_prunes_every_entry(self) -> None:
        bibliography = [{"index": 1, "title": "甲"}, {"index": 2, "title": "乙"}]

        pruned, remap = _prune_orphan_bibliography("正文没有任何引用标记。", bibliography)

        assert pruned == []
        assert remap == {}

    def test_all_cited_keeps_identity_remap(self) -> None:
        bibliography = [{"index": 1, "title": "甲"}, {"index": 2, "title": "乙"}]

        pruned, remap = _prune_orphan_bibliography("甲 [E1]，乙 [E2]。", bibliography)

        assert [entry["index"] for entry in pruned] == [1, 2]
        assert remap == {1: 1, 2: 2}
