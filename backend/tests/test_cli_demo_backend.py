"""离线演示 CLI 的向量后端选择（Issue #78 发版体检 P0-1 补强）。"""

from __future__ import annotations

from types import SimpleNamespace

from app.cli import demo_chroma_persist_dir


class TestDemoChromaPersistDir:
    def test_pgvector_backend_lets_vector_store_follow_config(self) -> None:
        settings = SimpleNamespace(rag=SimpleNamespace(vector_backend="pgvector"))
        assert demo_chroma_persist_dir(settings) is None

    def test_chroma_backend_keeps_in_memory_mode(self) -> None:
        settings = SimpleNamespace(rag=SimpleNamespace(vector_backend="chroma"))
        assert demo_chroma_persist_dir(settings) == ""

    def test_blank_backend_falls_back_to_in_memory_chroma(self) -> None:
        settings = SimpleNamespace(rag=SimpleNamespace(vector_backend=""))
        assert demo_chroma_persist_dir(settings) == ""

    def test_missing_rag_settings_falls_back_to_in_memory_chroma(self) -> None:
        assert demo_chroma_persist_dir(SimpleNamespace()) == ""
