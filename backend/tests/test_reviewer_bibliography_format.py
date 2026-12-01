"""复盘成稿「参考文献」渲染格式回归（用户反馈 2026-12-01）。

背景：任务 bf0c014e 的结果页里，参考文献第 1 条把知网详情页 URL 原样拼进了
Markdown（`- [1] 题名 — https://kns.cnki.net/kcms2/article/abstract?v=...`）。
引用格式（GB/T 7714 等）不应出现裸链接，也不应让超长 URL 破坏阅读。

本文件锁定三点：
1. 参考文献按 CSL 样式渲染，**章节里不出现 http(s) 链接**；
2. 编号契约不变（行首仍是 `- [n] `，前端/摘录脚本依赖该形状）；
3. 样式未知或渲染器异常时降级为纯题名，绝不回退到裸 URL，也不抛出。
"""

from __future__ import annotations

import pytest

from app.orchestration.agents.reviewer import (
    ReviewerAgent,
    _apply_corpus_metadata,
    _normalize_corpus_metadata,
)

CNKI_URL = (
    "https://kns.cnki.net/kcms2/article/abstract"
    "?v=V7R2jvplk-7KGPS4lFfG6MyU9w6CzVeFcv887Bz3KN9V1iR4pbmW8vZD4I-u_4GIDtunugi"
)

BIBLIOGRAPHY: list[dict[str, object]] = [
    {
        "index": 1,
        "title": "基于STM32的智能运动健康监测手环设计",
        "source_url": CNKI_URL,
        "authors": ["李佳阳"],
        "year": 2026,
        "language": "zh-CN",
    },
    {
        "index": 2,
        "title": "Evidence Tracing for Retrieval Augmented Generation",
        "source_url": "https://arxiv.org/abs/2401.12341v1",
        "authors": ["Alice Zhang"],
        "year": 2024,
        "language": "en-US",
    },
]


def compose(
    citation_style: str | None,
    entries: list[dict[str, object]] | None = None,
    limitations: list[str] | None = None,
) -> str:
    return ReviewerAgent._compose_review_markdown(
        topic="基于STM32运动手环设计与实现的智能健康监测系统",
        abstract="摘要 [E1]。",
        body="正文 [E1]。",
        limitations=list(limitations if limitations is not None else ["样本有限"]),
        bibliography=list(entries if entries is not None else BIBLIOGRAPHY),
        citation_style=citation_style,
    )


def references_section(markdown: str) -> str:
    assert "## 参考文献" in markdown
    return markdown.split("## 参考文献", 1)[1]


class TestBibliographyRendering:
    @pytest.mark.parametrize("style", [None, "gbt7714-2025-numeric"])
    def test_no_raw_url_and_numbering_kept(self, style: str | None) -> None:
        markdown = compose(style)
        section = references_section(markdown)

        # 核心断言：裸链接不得出现（知网详情 URL 尤其明显）
        assert "http://" not in section
        assert "https://" not in section
        assert "kns.cnki.net" not in section
        # 编号契约：`- [n] ` 仍可被既有解析器识别
        assert "- [1]" in section
        assert "- [2]" in section
        # 题名仍在（渲染失败时也必须保留可读信息）
        assert "基于STM32的智能运动健康监测手环设计" in section
        assert "Evidence Tracing for Retrieval Augmented Generation" in section

    def test_verification_mark_still_appended(self) -> None:
        entries: list[dict[str, object]] = [
            {
                "index": 1,
                "title": "RAG Evaluation Survey",
                "source_url": "https://example.org/rag-survey",
                "authors": ["Bob"],
                "year": 2024,
                "verification_status": "verified",
            }
        ]
        section = references_section(compose("gbt7714-2025-numeric", entries))

        assert "- [1]" in section
        assert section.count("（核验：") == 1

    def test_unknown_style_falls_back_without_url(self) -> None:
        section = references_section(compose("no-such-style-2026"))

        assert "- [1]" in section
        assert "https://" not in section
        assert "基于STM32的智能运动健康监测手环设计" in section

    def test_entry_without_title_falls_back(self) -> None:
        section = references_section(compose("gbt7714-2025-numeric", [{"index": 1}]))

        assert "- [1]" in section
        assert "https://" not in section


# ===== 语料元数据回填与空局限性（用户反馈 2026-12-01） =====

DOC_ID = "1f2e68b9-bee0-4663-b753-f9363144131f"

#: 任务语料快照（与 `config.corpus_items` 同形状的最小集）：year 为空但 DOI 可推断
CORPUS_METADATA: list[dict[str, object]] = [
    {
        "doc_id": DOC_ID,
        "title": "一种具有健康护理功能的智能可穿戴产品的设计与开发",
        "authors": ["王世豪"],
        "year": None,
        "journal": None,
        "doi": "10.27390/d.cnki.gxbfc.2023.000046",
        "url": "https://kns.cnki.net/kcms2/article/abstract?v=fake",
    }
]


def literature_input(
    *,
    validations: list[dict[str, object]],
    corpus_metadata: list[dict[str, object]] | None = None,
) -> dict[str, object]:
    """单写节点输入：证据只有 doc_id +「题名-作者连写」的 doc_title（复现生产形状）。"""
    payload: dict[str, object] = {
        "trace_id": "trace-corpus",
        "topic": "智能可穿戴设备文献综述",
        "citation_style": "gbt7714-2025-numeric",
        "validations": validations,
        "results": [
            {
                "node_id": "n5",
                "node_type": "write",
                "content": "## 研究现状\n\n健康护理服装可以监测心率血氧 [E1]。",
                "evidence": [
                    {
                        "doc_id": DOC_ID,
                        "doc_title": "一种具有健康护理功能的智能可穿戴产品的设计与开发-王世豪",
                        "excerpt": "……",
                        "kind": "excerpt",
                    }
                ],
                "cited_indices": [1],
                "duration_ms": 10,
                "prompt_tokens": 10,
                "completion_tokens": 5,
            }
        ],
    }
    if corpus_metadata is not None:
        payload["corpus_metadata"] = corpus_metadata
    return payload


class TestCorpusMetadataEnrichment:
    async def test_bibliography_uses_corpus_authors_year_and_clean_title(self) -> None:
        report = await ReviewerAgent().execute(
            literature_input(validations=[], corpus_metadata=CORPUS_METADATA)
        )

        entries = report["bibliography"]
        assert len(entries) == 1
        entry = entries[0]
        assert entry["doc_id"] == DOC_ID
        # 文件名式后缀被语料权威题名覆盖
        assert entry["title"] == "一种具有健康护理功能的智能可穿戴产品的设计与开发"
        assert entry["authors"] == ["王世豪"]
        # 语料 year 为空，但 DOI 里的 .2023. 可确定出版年（与检索记录同口径，不编造）
        assert entry["year"] == 2023
        assert entry["doi"] == "10.27390/d.cnki.gxbfc.2023.000046"

        section = references_section(report["final_markdown"])
        assert "王世豪" in section
        assert "设计与开发-王世豪" not in section

    async def test_without_corpus_metadata_suffix_remains(self) -> None:
        """对照：没有语料元数据时仍是旧行为——证明上面的断言确实落在修复上。"""
        report = await ReviewerAgent().execute(literature_input(validations=[]))

        title = report["bibliography"][0]["title"]
        assert title.endswith("-王世豪")

    def test_apply_skips_entries_without_matching_doc_id(self) -> None:
        bibliography: list[dict[str, object]] = [
            {
                "index": 1,
                "title": "外部检索文献",
                "source_url": "https://example.org/x",
                "doc_id": None,
            }
        ]
        applied = _apply_corpus_metadata(bibliography, _normalize_corpus_metadata(CORPUS_METADATA))

        assert applied == 0
        assert bibliography[0]["title"] == "外部检索文献"

    def test_normalize_skips_incomplete_items(self) -> None:
        normalized = _normalize_corpus_metadata(
            [
                {"title": "没有 doc_id 的条目"},
                {"doc_id": "no-title"},  # 缺题名 → 无法渲染，跳过
                {"doc_id": "x", "title": "有效题名", "authors": ["甲"], "year": 2025},
            ]
        )

        assert normalized == {"x": {"title": "有效题名", "authors": ["甲"], "year": 2025}}

    def test_workflow_payload_only_carries_reference_fields(self) -> None:
        from app.orchestration.workflows.literature_review import LiteratureReviewWorkflow

        payload = LiteratureReviewWorkflow._review_corpus_metadata(
            {
                "corpus_items": [
                    {
                        "doc_id": DOC_ID,
                        "title": "题名",
                        "doc_title": "题名-某某",
                        "authors": ["某某"],
                        "year": 2025,
                        "journal": "期刊",
                        "doi": "10.1/x",
                        "url": "https://example.org/a",
                        "abstract": "摘要正文不应进入复盘 payload",
                    },
                    {"title": "没有 doc_id 的条目"},
                ]
            }
        )

        assert payload == [
            {
                "doc_id": DOC_ID,
                "title": "题名",
                "authors": ["某某"],
                "year": 2025,
                "journal": "期刊",
                "doi": "10.1/x",
                "url": "https://example.org/a",
            }
        ]


class TestEmptyLimitations:
    async def test_placeholder_limitations_section_omitted(self) -> None:
        """没有校验反馈时不得输出「## 局限性（无）」（用户反馈第二项）。"""
        report = await ReviewerAgent().execute(literature_input(validations=[]))

        markdown = report["final_markdown"]
        assert "## 局限性" not in markdown
        assert "（无）" not in markdown
        assert report["stats"]["limitations"] == []

    async def test_real_limitation_kept(self) -> None:
        report = await ReviewerAgent().execute(
            literature_input(
                validations=[
                    {
                        "passed": True,
                        "score": 88.0,
                        "checks": [],
                        "retryable": False,
                        "feedback": "样本仅覆盖 4 篇中文文献。",
                    }
                ]
            )
        )

        assert "## 局限性" in report["final_markdown"]
        assert report["stats"]["limitations"] == ["样本仅覆盖 4 篇中文文献。"]

    @pytest.mark.parametrize("placeholders", [["（无）"], ["(无)", "  "], ["暂无", "- 无"]])
    def test_compose_filters_placeholder_items(self, placeholders: list[str]) -> None:
        markdown = compose("gbt7714-2025-numeric", limitations=placeholders)

        assert "## 局限性" not in markdown

    def test_compose_keeps_real_limitation(self) -> None:
        markdown = compose("gbt7714-2025-numeric", limitations=["样本仅覆盖 4 篇中文文献。"])

        assert "## 局限性" in markdown
        assert "样本仅覆盖 4 篇中文文献。" in markdown
