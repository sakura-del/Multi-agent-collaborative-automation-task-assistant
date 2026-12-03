"""实验运行脚本的知识库初始化（2026-10-22 实验矩阵，实测缺陷回归）。

## 缺陷（pilot-8 首跑抓到）

`scripts/run_experiments.py` 装配了 `KnowledgeSearchProvider` 但**没有调用
`init_kb()`**。后果：

| 画像 | 是否检索 | 结果 |
| --- | --- | --- |
| `single_agent_no_rag` | ❌ | ✅ completed |
| `multi_agent_no_rag` | ❌ | ✅ completed |
| `multi_agent_vector_rag` | ✅ | ❌ waiting_human（重试耗尽） |
| `multi_agent_hybrid_rerank` | ✅ | ❌ waiting_human |

错误：`知识库未初始化：请先在应用生命周期中调用 init_kb()（测试可用 force_mock 参数）`

**这个缺陷特别危险**：恰好只有需要检索的两组失败，看起来像「画像差异」，
很容易被当成实验结论写进论文。实际上四组里两组根本没跑成。

## 为什么这个测试是静态检查

真实初始化需要 Chroma + 语料 + 模型。单测里只验证「脚本里确实调了
init_kb，且**在**构造 KnowledgeSearchProvider 之前」—— 这是那个缺陷的
充要条件（应用侧在 app/main.py:58 也做同样的事）。
"""

from __future__ import annotations

import pathlib

SCRIPT = pathlib.Path(__file__).resolve().parents[1] / "scripts" / "run_experiments.py"


def _source() -> str:
    return SCRIPT.read_text(encoding="utf-8")


def _call_line_numbers() -> list[int]:
    """返回 `init_kb()` 作为**独立语句**出现的行号（1-based）。

    ⚠️ 不能简单 `"init_kb()" in source`：注释与文档字符串里也有这个词，
    删掉真正的调用后测试**仍然绿** —— 首版就是这样写的假测试
    （回退验证时抓到）。必须逐行判断「去掉缩进后正好是 `init_kb()`」。
    """
    lines = SCRIPT.read_text(encoding="utf-8").splitlines()
    return [index for index, line in enumerate(lines, start=1) if line.strip() == "init_kb()"]


class TestInitKbCalled:
    def test_init_kb_is_called(self) -> None:
        """脚本必须**实际调用** `init_kb()`（否则检索画像全废）。"""
        assert _call_line_numbers(), (
            "run_experiments.py 必须实际调用 init_kb()（独立语句），否则 "
            "KnowledgeSearchProvider 在检索时抛「知识库未初始化」，"
            "vector / hybrid_rerank 画像全部失败"
        )

    def test_init_kb_imported_from_factory(self) -> None:
        """`init_kb` 必须从 `app.knowledge.services.factory` 导入。

        注意：导入可能写成单行或**多行括号**形式（black 按行长重排），
        所以这里检查「模块路径 + 名称」都出现，不锁具体格式。
        """
        source = _source()

        assert "from app.knowledge.services.factory import" in source
        assert "init_kb" in source

    def test_init_kb_called_before_search_provider(self) -> None:
        """顺序也重要：初始化必须在构造检索提供者**之前**。

        provider 是惰性的（先构造后 init 也能工作），但把 init 放前面能保证
        「一旦 init 失败就立刻退出」，不会跑到第 40 个 run 才发现。
        """
        calls = _call_line_numbers()
        assert calls, "init_kb() 未被调用"
        source_lines = _source().splitlines()
        provider_line = next(
            index
            for index, line in enumerate(source_lines, start=1)
            if "KnowledgeSearchProvider()" in line and "knowledge_query=" in line
        )

        assert calls[0] < provider_line, (
            f"init_kb()（第 {calls[0]} 行）应在构造 KnowledgeSearchProvider()"
            f"（第 {provider_line} 行）之前调用"
        )

    def test_dry_run_does_not_init_unless_ensure_corpora(self) -> None:
        """`--dry-run` 不该初始化知识库，**除非显式 `--ensure-corpora`**。

        Issue #48 Phase 2A 起，`--ensure-corpora --dry-run` 必须在 dry-run 退出前
        完成「下载 + 入库」（否则永远无法用它补齐语料），因此 init_kb 允许出现在
        `if args.ensure_corpora:` 分支内；无该开关时仍必须晚于 dry-run 分支。
        静态契约：ensure 分支行 < init_kb 行 < dry-run 分支行。
        """
        calls = _call_line_numbers()
        assert calls, "init_kb() 未被调用"
        source_lines = _source().splitlines()
        dry_line = next(
            index for index, line in enumerate(source_lines, start=1) if "if args.dry_run:" in line
        )
        ensure_line = next(
            (
                index
                for index, line in enumerate(source_lines, start=1)
                if "if args.ensure_corpora:" in line
            ),
            None,
        )

        if ensure_line is not None:
            assert ensure_line < calls[0] < dry_line, (
                f"init_kb()（第 {calls[0]} 行）必须位于 ensure-corpora 分支"
                f"（第 {ensure_line} 行）之后、dry-run 分支（第 {dry_line} 行）之前"
            )
        else:  # 兼容未来若移除 --ensure-corpora 内联分支的旧口径
            assert dry_line < calls[0], (
                f"dry-run 分支（第 {dry_line} 行）应在 init_kb()（第 {calls[0]} 行）之前"
                " —— 否则 dry-run 也会加载全部分块"
            )


class TestVectorBackendLock:
    """#48 Fix2：评测检索必须硬锁 pgvector，并对 DocChunk↔vector 做差集对账。

    进程内 Chroma 会让「入库进程写了 DB、运行进程向量为空」伪装成
    「检索效果差」（冒烟实测 recall=0）。脚本必须在 preflight 拒绝非 pgvector，
    并提供可幂等补写的对账函数。
    """

    def test_preflight_rejects_non_pgvector_with_readable_hint(self) -> None:
        source = _source()
        assert "RAG__VECTOR_BACKEND=pgvector" in source, (
            "preflight 必须给出可读的 RAG__VECTOR_BACKEND=pgvector 修正提示，"
            "否则运维只会看到「检索指标全 0」"
        )
        assert "vector_backend" in source and '"pgvector"' in source

    def test_vector_reconcile_helper_is_wired_into_ensure_corpora(self) -> None:
        source = _source()
        assert "async def _reconcile_vector_index" in source
        assert "vector_store.add_chunks" in source or "add_chunks(missing" in source
        assert (
            "_reconcile_vector_index(AsyncSessionLocal" in source
        ), "--ensure-corpora 后必须实际调用向量对账，否则切 pgvector 的历史文档永远不会补写"

    def test_kb_is_initialized_before_preflight(self) -> None:
        """pgvector 硬锁在 preflight 里读向量索引，必须先 init_kb()。

        2026-12-02 实测：`smoke-live-v22` 首跑在 preflight 直接报
        「无法核对向量后端（KnowledgeBaseNotInitializedError）」并中止；
        原因是 `_preflight()` 早于 `init_kb()`。init_kb() 幂等，提前调用无副作用。
        """
        source = _source()
        init_pos = source.index("_ensure_kb_for_preflight()")
        preflight_pos = source.index("user = await _preflight(")
        assert init_pos < preflight_pos, "preflight 之前必须先初始化知识库单例"


class TestModelDeviationOverride:
    """冻结模型网关闭时，允许显式声明原因的冒烟偏离，但必须留痕。

    2026-12-02 实测：`model.rhzy.ai` 对冻结模型返回
    `403 SUBSCRIPTION_NOT_FOUND`。严格红线不变（未声明原因仍失败），
    声明原因后继续并在 run-set 目录写 `MODEL_DEVIATION.md`。
    """

    def test_deviation_env_is_documented_and_written(self) -> None:
        source = _source()
        assert (
            "EVALUATION_MODEL_DEVIATION_REASON" in source
        ), "模型偏离通道必须由 EVALUATION_MODEL_DEVIATION_REASON 显式开启"
        assert "MODEL_DEVIATION.md" in source, (
            "偏离运行必须在 run-set 目录写 MODEL_DEVIATION.md 留痕，" "否则冒烟产物会被误当论文数据"
        )

    def test_preflight_checks_provider_too(self) -> None:
        """2026-12-03：冻结配置同时包含 provider 与 model，只查 model 会漏。"""
        source = _source()
        assert "FROZEN_PROVIDER" in source
        assert "default_provider" in source
        assert "configured_provider" in source


class TestVectorReconcilePlan:
    """`_plan_vector_reconcile`：按 chroma_id 判重并识别重复 UUID 副本。

    2026-12-03 实测：28 篇 7,930 分块的库里有 15,860 条向量（2 倍）。原因是
    入库用 `VectorIndex.chroma_id`（16 位 hex）作 pgvector 主键，而对账用
    `DocChunk.id`（36 位 UUID）比对，交集恒为 0 → 全量重复插一遍。重复副本
    会占满 rank_k=16 的召回窗口，把检索指标人为压低。
    """

    @staticmethod
    def _chunk(chunk_id: str, *, chroma_id: str | None, owner: str = "u1") -> object:
        from types import SimpleNamespace

        return SimpleNamespace(
            id=chunk_id,
            doc_id="doc-1",
            content="测试分块内容",
            chunk_index=0,
            position={"page": 1},
            chunk_meta=None,
            owner=owner,
            chroma_id=chroma_id,
        )

    def _rows(self, *chunks: object) -> list[tuple[object, str, str | None]]:
        return [(c, "u1", c.chroma_id) for c in chunks]

    def test_chroma_id_present_does_not_duplicate(self) -> None:
        from scripts.run_experiments import _plan_vector_reconcile

        chunk = self._chunk("uuid-1", chroma_id="hex-1")
        duplicates, missing = _plan_vector_reconcile(self._rows(chunk), {"hex-1"})
        assert duplicates == []
        assert missing == []

    def test_duplicate_uuid_copy_is_flagged_when_chroma_id_present(self) -> None:
        from scripts.run_experiments import _plan_vector_reconcile

        chunk = self._chunk("uuid-1", chroma_id="hex-1")
        duplicates, missing = _plan_vector_reconcile(self._rows(chunk), {"hex-1", "uuid-1"})
        assert duplicates == ["uuid-1"], "同时存在 chroma_id 与 UUID 副本时必须清理 UUID 副本"
        assert missing == []

    def test_missing_chunk_is_planned_with_canonical_id(self) -> None:
        from scripts.run_experiments import _plan_vector_reconcile

        chunk = self._chunk("uuid-1", chroma_id="hex-1")
        duplicates, missing = _plan_vector_reconcile(self._rows(chunk), set())
        assert duplicates == []
        assert [item.chunk_id for item in missing] == [
            "hex-1"
        ], "补写必须沿用入库时的规范主键 chroma_id，否则会再次制造双主键"

    def test_chunk_without_vector_index_row_falls_back_to_uuid(self) -> None:
        from scripts.run_experiments import _plan_vector_reconcile

        chunk = self._chunk("uuid-2", chroma_id=None)
        _, missing = _plan_vector_reconcile(self._rows(chunk), set())
        assert [item.chunk_id for item in missing] == ["uuid-2"]

    def test_remove_chunks_is_wired(self) -> None:
        source = _source()
        assert "VectorIndex.chroma_id" in source
        assert "remove_chunks" in source
