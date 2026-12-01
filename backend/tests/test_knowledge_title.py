"""知识文档标题清洗（Issue #78 #1）。

产线问题：CNKI/万方下载下来的文件名（`2024_论文.pdf`、`Attention_Is_All_You_Need.pdf`）
被原样当标题入库，最终污染参考文献条目。这里锁住「哪些该洗、哪些不能动」的边界。
"""

from __future__ import annotations

import pytest

from app.knowledge.services.document_service import (
    _usable_embedded_title,
    clean_filename_title,
    looks_like_filename_title,
)


class TestCleanFilenameTitle:
    def test_strips_download_index_prefix_and_extension(self) -> None:
        assert (
            clean_filename_title("2024_基于深度学习的文本分类方法研究.pdf")
            == "基于深度学习的文本分类方法研究"
        )

    def test_underscores_become_spaces(self) -> None:
        assert clean_filename_title("Attention_Is_All_You_Need.pdf") == "Attention Is All You Need"

    def test_strips_trailing_download_id(self) -> None:
        assert clean_filename_title("文献综述_2024.12345") == "文献综述"

    def test_keeps_normal_titles_untouched(self) -> None:
        for title in ("基于STM32的智能手环设计", "2024 年综述：大模型进展", "RAG 综述"):
            assert clean_filename_title(title) == title

    def test_falls_back_when_nothing_left(self) -> None:
        assert clean_filename_title("____.pdf", fallback="未命名文档") == "未命名文档"
        assert clean_filename_title("   ", fallback="未命名文档") == "未命名文档"

    def test_truncates_to_256(self) -> None:
        assert len(clean_filename_title("a" * 400)) == 256


class TestFilenameHeuristic:
    def test_filename_like(self) -> None:
        assert looks_like_filename_title("2024_论文.pdf") is True
        assert looks_like_filename_title("Attention_Is_All_You_Need") is True
        assert looks_like_filename_title("论文_2024.12345") is True

    def test_not_filename_like(self) -> None:
        assert looks_like_filename_title("基于STM32的智能手环设计") is False
        # 数字开头的正常标题不能被误判成下载序号
        assert looks_like_filename_title("2024 年大模型综述") is False


class TestUsableEmbeddedTitle:
    def test_accepts_plain_paper_title(self) -> None:
        assert _usable_embedded_title("基于深度学习的文本分类方法研究") is True
        assert _usable_embedded_title("Attention Is All You Need") is True

    @pytest.mark.parametrize(
        "value",
        [
            "",
            "   ",
            "Untitled",
            "Microsoft Word - 论文",
            "2024_论文.pdf",
            "123456",
        ],
    )
    def test_rejects_useless_titles(self, value: str) -> None:
        assert _usable_embedded_title(value) is False
