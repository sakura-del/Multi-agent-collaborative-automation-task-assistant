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

from app.orchestration.agents.reviewer import ReviewerAgent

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


def compose(citation_style: str | None, entries: list[dict[str, object]] | None = None) -> str:
    return ReviewerAgent._compose_review_markdown(
        topic="基于STM32运动手环设计与实现的智能健康监测系统",
        abstract="摘要 [E1]。",
        body="正文 [E1]。",
        limitations=["样本有限"],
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
