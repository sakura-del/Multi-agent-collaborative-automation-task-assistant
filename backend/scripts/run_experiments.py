"""实验矩阵运行脚本（2026-10-22 实验矩阵 Task 3）。

## 为什么需要独立脚本而不是扩展 CLI

`python -m evaluation.cli run --adapter live` 需要**装配真实依赖**：
数据库会话、模型客户端、知识检索、演示用户。若塞进 CLI：

- `--help` 也会连带初始化数据库（慢且可能失败）；
- CI 跑 `validate` 时不该碰数据库。

所以 CLI 保持轻量，真实运行走本脚本。

## 用法

```bash
cd backend
# 小样（1 主题 × 4 画像 × 2 重复 = 8 runs）
python -m scripts.run_experiments --topic ai-rag-eval --repetitions 2

# 全量（15 主题 × 4 画像 × 2 重复 = 120 runs）
python -m scripts.run_experiments --profiles all --repetitions 2
```

## 前置条件

1. **数据库可达**（`DATABASE__URL`）；
2. **语料已入库**（`python -m evaluation.prepare_corpora` 或网页导入）；
3. **模型密钥有效**（`.env` 的 `LLM__API_KEY`）；
4. **演示用户存在**（默认 `--user demo`）。

任一缺失，脚本会**在启动时**给出可读错误，而不是跑到第 40 个 run 才炸。

## 为什么强制串行

实验指标（token 用量、耗时、并发度）必须可比。并行跑会让不同画像互相争抢
CPU/模型配额，耗时数据失去意义。`max_concurrency` 固定 1。
"""

from __future__ import annotations

import argparse
import asyncio
import os
import sys
from collections.abc import Sequence
from pathlib import Path
from typing import Any

# 允许 `python -m scripts.run_experiments` 与直接执行两种方式
BACKEND_DIR = Path(__file__).resolve().parents[1]
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))


def _parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        prog="scripts.run_experiments",
        description="跑实验矩阵（真实模型 + 真实数据库）",
    )
    parser.add_argument(
        "--profiles",
        default="all",
        help="all 或逗号分隔（baseline_a,baseline_b,baseline_c,full）",
    )
    parser.add_argument("--topic", default=None, help="只跑指定 topic_id（小样验证用）")
    parser.add_argument("--repetitions", type=int, default=2, help="每个 (画像,主题) 重复次数")
    parser.add_argument("--user", default="demo", help="任务归属账号（默认 demo）")
    parser.add_argument(
        "--output-root",
        default=None,
        help="结果目录（默认 evaluation/runs）",
    )
    parser.add_argument("--run-set-id", default=None, help="续跑时指定已有 run-set")
    parser.add_argument("--retry-failed", action="store_true", help="只重跑失败/未完成的 run")
    parser.add_argument("--poll-interval", type=float, default=5.0, help="轮询间隔秒（默认 5）")
    parser.add_argument("--timeout", type=float, default=1800.0, help="单 run 超时秒（默认 1800）")
    parser.add_argument(
        "--dry-run",
        action="store_true",
        help="只装配依赖并打印将要跑的数量，不真正执行",
    )
    parser.add_argument(
        "--ensure-corpora",
        action="store_true",
        help="启动前核对并补齐评测语料（缺失时自动下载 arXiv PDF 并写 sha256 清单）",
    )
    return parser.parse_args()


async def _lookup_user(session_factory: Any, username: str) -> Any:
    """按用户名查用户（实验任务需要 owner）。"""
    from sqlalchemy import select

    from app.db.models.user import User

    async with session_factory() as session:
        return await session.scalar(select(User).where(User.username == username))


async def _preflight(session_factory: Any, username: str) -> Any:
    """启动前检查：数据库、用户、语料、模型密钥。

    一次性报出**所有**缺失项，而不是修一个再发现下一个。
    """
    problems: list[str] = []

    # ① 数据库 + 演示用户
    user = None
    try:
        user = await _lookup_user(session_factory, username)
        if user is None:
            problems.append(
                f"演示用户 {username!r} 不存在 → 请先在网页注册该账号，或 --user 指定已有账号"
            )
    except Exception as exc:
        problems.append(f"数据库不可达（{type(exc).__name__}: {exc}）→ 检查 DATABASE__URL")

    # ② 语料
    try:
        from sqlalchemy import func, select

        from app.db.models.knowledge import KnowledgeDoc

        async with session_factory() as session:
            doc_count = await session.scalar(select(func.count()).select_from(KnowledgeDoc))
        if not doc_count:
            problems.append(
                "知识库为空 → 请先导入语料（python -m evaluation.prepare_corpora 或网页导入）"
            )
    except Exception as exc:
        problems.append(f"无法检查知识库（{type(exc).__name__}: {exc}）")

    # ③ 模型密钥
    try:
        from app.core.config import get_settings

        llm = get_settings().llm
        # 字段名是 `openai_api_key` / `deepseek_api_key` 等（不是统一的 api_key）。
        # 任一 provider 有 key 即可 —— 实际用哪个由 default_provider + fallback_chain 决定。
        provider_keys = {
            "openai": getattr(llm, "openai_api_key", None),
            "glm": getattr(llm, "glm_api_key", None),
            "qwen": getattr(llm, "qwen_api_key", None),
            "deepseek": getattr(llm, "deepseek_api_key", None),
        }
        if not any(provider_keys.values()):
            problems.append(
                "LLM 密钥全部缺失 → 在 .env 配置 LLM__OPENAI_API_KEY"
                "（或 LLM__DEEPSEEK_API_KEY 作为保底）"
            )

        # ③' 模型红线（Issue #48 Phase 2A）：评测必须固定冻结模型。
        # 生产默认模型是 qwen3.8-27b（网关频繁 502），一旦混入，同一组画像
        # 会在不同 run 上经历不同降级路径，指标不可复现。
        from evaluation.models import FROZEN_MODEL, FROZEN_PROVIDER

        configured_model = str(getattr(llm, "default_model", "") or "")
        configured_provider = str(getattr(llm, "default_provider", "") or "").lower()
        if (configured_provider, configured_model) != (FROZEN_PROVIDER, FROZEN_MODEL):
            # 冻结模型网关不可用时的**显式偏离通道**（2026-12-02 冒烟实测：
            # model.rhzy.ai 返回 403 SUBSCRIPTION_NOT_FOUND）。默认严格失败；
            # 仅在调用方显式声明原因时继续，并由 _main 在 run-set 目录写
            # ``MODEL_DEVIATION.md`` 留痕，防止「声明值 ≠ 实际值」进入论文数据。
            deviation_reason = os.environ.get("EVALUATION_MODEL_DEVIATION_REASON", "").strip()
            if deviation_reason:
                print(
                    f"[模型偏离] 实际模型 {configured_provider}/{configured_model!r} ≠ "
                    f"冻结模型 {FROZEN_PROVIDER}/{FROZEN_MODEL!r}；原因：{deviation_reason}",
                    file=sys.stderr,
                )
            else:
                mismatches: list[str] = []
                if configured_provider != FROZEN_PROVIDER:
                    mismatches.append(f"provider {configured_provider!r} ≠ {FROZEN_PROVIDER!r}")
                if configured_model != FROZEN_MODEL:
                    mismatches.append(f"model {configured_model!r} ≠ {FROZEN_MODEL!r}")
                problems.append(
                    f"实际模型与冻结模型不一致（{'；'.join(mismatches)}）→ "
                    "实验环境必须显式设置 LLM__DEFAULT_PROVIDER / LLM__DEFAULT_MODEL "
                    "为冻结模型；若端点不可用，需设置 EVALUATION_MODEL_DEVIATION_REASON "
                    "说明原因（偏离 run 仅用于冒烟，不得作为论文数据）"
                )

        # ③'' 重排器可用性（BGE 依赖缺失 / SiliconFlow 缺 key 都会在检索时静默退化）
        from app.core.config import get_settings as _get_settings
        from app.knowledge.services.reranker import create_reranker

        rag = _get_settings().rag
        provider = str(getattr(rag, "reranker_provider", "bge") or "bge").lower()
        if provider == "siliconflow" and not getattr(rag, "siliconflow_api_key", None):
            problems.append(
                "重排器 provider=siliconflow 但 RAG__SILICONFLOW_API_KEY 缺失 → "
                "在 .env 配置密钥或改用 RAG__RERANKER_PROVIDER=bge"
            )
        elif provider == "bge" and create_reranker() is None:
            problems.append(
                "重排器 provider=bge 但 FlagEmbedding/模型不可用 → "
                "安装 sentence-transformers extras、改用 RAG__RERANKER_PROVIDER=siliconflow，"
                "或显式设置 RAG__RERANKER_MOCK=1 做离线锚定（会显著改变指标）"
            )
    except Exception as exc:
        problems.append(f"无法读取配置（{type(exc).__name__}: {exc}）")

    # ④ 评测语料完整性（Issue #48 Phase 2A）
    try:
        from evaluation.prepare_corpora import verify_corpora

        problems.extend(verify_corpora())

        # 数据库侧：语料清单去重后的篇数必须全部 ready。
        # 三份清单各 10 条，但同一篇论文可能同时属于两个领域（如 RAG 评测
        # 既在 ai 也在 software_engineering），去重后为 28 条；写死 30 会把
        # 合法全集误判为缺失（2026-12-02 测试机冒烟实测）。
        from sqlalchemy import func, select

        from app.db.models.knowledge import KnowledgeDoc
        from evaluation.qrels import load_corpus_records

        expected_docs = len(load_corpus_records())
        async with session_factory() as session:
            ready_count = await session.scalar(
                select(func.count())
                .select_from(KnowledgeDoc)
                .where(KnowledgeDoc.index_status == "ready")
            )
        if int(ready_count or 0) < expected_docs:
            problems.append(
                f"知识库 ready 文档仅 {ready_count} 篇（语料清单去重后需 ≥{expected_docs} 篇）→ "
                "先用网页导入或 prepare_corpora 产物入库"
            )
    except Exception as exc:
        problems.append(f"无法核对评测语料（{type(exc).__name__}: {exc}）")

    # ⑤ qrels 标注（Issue #48 Phase 2A）：检索指标的唯一依据
    try:
        from evaluation.qrels import load_qrels_by_topic

        qrels = load_qrels_by_topic()
        pair_count = sum(len(mapping) for mapping in qrels.values())
        positive_count = sum(
            1 for mapping in qrels.values() for grade in mapping.values() if grade > 0
        )
        if not qrels:
            problems.append(
                "qrels 缺失（evaluation/datasets/qrels/qrels.tsv）→ recall_at_5/mrr/ndcg_at_5 将全为 null"
            )
        elif positive_count == 0:
            problems.append("qrels 无正例 → 检索指标无法计算")
        print(f"qrels：{len(qrels)} 个课题 / {pair_count} 对标注 / {positive_count} 条正例")
    except Exception as exc:
        problems.append(f"无法加载 qrels（{type(exc).__name__}: {exc}）")

    # ⑥ 文档映射（Issue #48 Phase 2A）：检索结果里是知识库 doc_id，
    #    而 qrels 的键空间是语料 source_id。映射不上 → recall/mrr/nDCG 全 null。
    try:
        from evaluation.qrels import CorpusDocMapper

        async with session_factory() as session:
            mapper = await CorpusDocMapper.from_session(session, user.id)
        if mapper.missing_source_ids:
            preview = "、".join(mapper.missing_source_ids[:3])
            problems.append(
                f"知识库缺少 {len(mapper.missing_source_ids)} 篇评测语料（如 {preview}）→ "
                "先运行本脚本加 --ensure-corpora，或手工导入 evaluation/datasets/corpora"
            )
        print(
            f"文档映射：已入库 {len(mapper.doc_to_source)} 篇"
            f"（缺失 {len(mapper.missing_source_ids)}）"
        )
    except Exception as exc:
        problems.append(f"无法构建文档映射（{type(exc).__name__}: {exc}）")

    # ⑦ 向量后端硬锁（Issue #48 Fix2）：评测必须使用持久化 pgvector。
    # Chroma 进程内模式在「入库进程 → 运行进程」之间没有向量，且与 pgvector
    # 的 id 空间不同；一旦误用，检索画像会把「索引缺失」伪装成「检索效果差」。
    try:
        from app.core.config import get_settings as _get_settings

        rag = _get_settings().rag
        vector_backend = str(getattr(rag, "vector_backend", "") or "").strip().lower()
        if vector_backend != "pgvector":
            problems.append(
                f"评测要求 RAG__VECTOR_BACKEND=pgvector（当前 {vector_backend!r}）→ "
                "Chroma 进程内索引会随进程丢失，检索指标不可复现"
            )
        else:
            from app.knowledge.services.factory import get_vector_store

            vector_size = int(get_vector_store().size)
            if vector_size <= 0:
                problems.append(
                    "pgvector 向量索引为空 → 先加 --ensure-corpora 对语料入库并补写向量"
                )
            else:
                print(f"向量索引：pgvector 共 {vector_size} 个分块")
    except Exception as exc:
        problems.append(f"无法核对向量后端（{type(exc).__name__}: {exc}）")

    if problems:
        raise SystemExit(
            "启动前检查未通过：\n"
            + "\n".join(f"  - {item}" for item in problems)
            + "\n\n修正后重试。"
        )
    return user


async def _ingest_corpora(session_factory: Any, user_id: Any) -> int:
    """把评测语料 PDF 逐篇入库并回写 ``meta_info.source_id``（Issue #48 Phase 2A）。

    `--ensure-corpora` 只保证 ``evaluation/datasets/corpora/*.json`` 与 PDF 齐全；
    实验还需要知识库里有对应文档（检索画像依赖向量库 + BM25）。清单里的
    ``source_id`` 是 qrels 的键空间，因此入库后必须写回 ``meta_info``，供
    ``CorpusDocMapper`` 把知识库 ``doc_id`` 映射回 ``source_id``。

    幂等：``meta_info.source_id`` 已存在的文档跳过；重复标题由
    ``submit_upload`` 的同名去重兜底（但不同领域可能同名，仍以 source_id 为准）。
    """
    from io import BytesIO

    from starlette.datastructures import UploadFile

    from app.knowledge.models.document import ChunkStrategy
    from app.knowledge.services.document_service import KnowledgeDocumentService
    from app.knowledge.services.factory import get_index_manager, get_kb, get_storage
    from evaluation.prepare_corpora import CORPORA_DIR
    from evaluation.qrels import load_corpus_records

    records = load_corpus_records()
    if not records:
        return 0
    ingested = 0
    async with session_factory() as session:
        service = KnowledgeDocumentService(
            session,
            storage=get_storage(),
            index_manager=get_index_manager(),
            kb=get_kb(),
        )
        existing = {
            str((doc.meta_info or {}).get("source_id"))
            for doc in await service.list_documents(user_id)
        }
        for source_id, record in records.items():
            if source_id in existing:
                continue
            raw_path = str(record.get("local_path") or "")
            path = (CORPORA_DIR / raw_path).resolve()
            if not path.is_file():
                print(f"  跳过 {source_id}：PDF 不存在 {path}")
                continue
            upload = UploadFile(file=BytesIO(path.read_bytes()), filename=path.name)
            title = str(record.get("title") or source_id)
            doc = await service.ingest(
                user_id,
                upload,
                title=title,
                strategy=ChunkStrategy.RECURSIVE,
            )
            meta = dict(doc.meta_info or {})
            meta.update(
                {
                    "source_id": source_id,
                    "source_url": record.get("source_url"),
                    "doc_title": title,
                }
            )
            doc.meta_info = meta
            await session.commit()
            ingested += 1
            print(f"  入库 {source_id}（chunks={doc.chunk_count}）")
    return ingested


def _plan_vector_reconcile(
    rows: Sequence[tuple[Any, Any, str | None]],
    existing_ids: set[str],
) -> tuple[list[str], list[Any]]:
    """计算向量对账计划：返回（需清理的重复 UUID id，需补写的 TextChunk）。

    ## 为什么按 `VectorIndex.chroma_id` 判重（2026-12-03）

    `document_service.ingest()` 写入 pgvector 的向量主键是
    `VectorIndex.chroma_id`（16 位 hex），而早期对账用 36 位 UUID
    `DocChunk.id` 与 `existing_ids` 比对——两者交集恒为 0，于是把全部分块
    用 UUID 又插了一遍：28 篇 × 7,930 分块变成 **15,860 条向量**，检索
    `rank_k=16` 时一半槽位被同文副本占满，有效文档召回被人为腰斩。

    这里以 `chroma_id` 为规范主键；若同一分块同时存在 `chroma_id` 与
    `str(chunk.id)` 两条向量，则把 UUID 副本列入待清理列表（幂等自愈）。
    """
    from app.knowledge.models.document import TextChunk
    from app.knowledge.services.document_service import extract_locator_metadata

    duplicate_uuid_ids: list[str] = []
    missing: list[TextChunk] = []
    for chunk, owner_id, chroma_id in rows:
        chunk_uuid = str(chunk.id)
        canonical_id = str(chroma_id) if chroma_id else chunk_uuid
        has_canonical = canonical_id in existing_ids
        has_uuid = chunk_uuid in existing_ids
        if canonical_id != chunk_uuid and has_canonical and has_uuid:
            duplicate_uuid_ids.append(chunk_uuid)
            continue
        if has_canonical or has_uuid:
            continue
        meta: dict[str, Any] = {"user_id": str(owner_id), "chunk_index": chunk.chunk_index}
        meta.update(extract_locator_metadata(chunk.position, chunk.chunk_meta))
        missing.append(
            TextChunk(
                chunk_id=canonical_id,
                doc_id=str(chunk.doc_id),
                text=chunk.content,
                metadata=meta,
            )
        )
    return duplicate_uuid_ids, missing


async def _reconcile_vector_index(session_factory: Any, user_id: Any) -> int:
    """按 VectorIndex.chroma_id（回退 DocChunk.id）对账补写，并清理重复 UUID 副本。

    ## 为什么必须对账

    上一轮冒烟用进程内 Chroma：`--ensure-corpora` 入库进程写入了 `knowledge_doc`
    并标 ``ready``，但向量只存在该进程内存；正式运行是新进程、新空索引 →
    检索 0 命中，检索画像的 recall/mrr/nDCG 全为 0（看起来像「真消融差异」，
    实际是索引漂移）。切 pgvector 后同样存在「历史文档只灌了 DB 没灌向量」的
    迁移场景；另有 2026-12-03 发现的「chroma_id / UUID 双主键」双倍向量问题。
    因此这里按规范主键对账，既补缺失，也清理重复 UUID 副本。
    """
    from sqlalchemy import select

    from app.db.models.knowledge import DocChunk, KnowledgeDoc, VectorIndex
    from app.knowledge.services.factory import get_vector_store

    vector_store = get_vector_store()
    existing_ids = set(vector_store.list_ids())
    async with session_factory() as session:
        rows = (
            await session.execute(
                select(DocChunk, KnowledgeDoc.user_id, VectorIndex.chroma_id)
                .join(KnowledgeDoc, KnowledgeDoc.id == DocChunk.doc_id)
                .outerjoin(VectorIndex, VectorIndex.chunk_id == DocChunk.id)
                .where(
                    KnowledgeDoc.user_id == user_id,
                    KnowledgeDoc.index_status == "ready",
                )
            )
        ).all()

    duplicate_uuid_ids, missing = _plan_vector_reconcile(rows, existing_ids)
    if duplicate_uuid_ids:
        removed = await asyncio.to_thread(vector_store.remove_chunks, duplicate_uuid_ids)
        print(f"向量对账：已清理历史重复 UUID 向量 {removed} 条")
    if not missing:
        print(f"向量对账：无缺失（当前向量总数 {vector_store.size}）")
        return 0
    added = await asyncio.to_thread(vector_store.add_chunks, missing)
    print(f"向量对账：补写 {added} 个分块（当前向量总数 {vector_store.size}）")
    return int(added)


async def _main() -> int:
    args = _parse_args()

    # Issue #48 Phase 2A：语料缺失时显式补齐（--ensure-corpora），而不是跑到一半炸。
    # 1) 下载缺失 PDF 并写 sha256 清单；2) 逐篇入库并回写 meta_info.source_id。
    if args.ensure_corpora:
        from evaluation.prepare_corpora import DOMAIN_QUERIES, prepare, verify_corpora

        pending = verify_corpora()
        if pending:
            print(f"语料不完整（{len(pending)} 项），开始续补：")
            for item in pending:
                print(f"  - {item}")
            await prepare(list(DOMAIN_QUERIES))
            remaining = verify_corpora()
            if remaining:
                raise SystemExit(
                    "语料补齐失败（可能 arXiv 不可达）：\n"
                    + "\n".join(f"  - {item}" for item in remaining)
                )
            print("语料补齐完成。")
        else:
            print("语料核验通过。")
        # 入库依赖知识库单例（知识库未初始化时 ingest 无法写索引）
        from app.db.session import AsyncSessionLocal
        from app.knowledge.services.factory import init_kb

        init_kb()
        ensure_user = await _lookup_user(AsyncSessionLocal, args.user)
        if ensure_user is None:
            raise SystemExit(f"演示用户 {args.user!r} 不存在，无法入库语料")
        ingested = await _ingest_corpora(AsyncSessionLocal, ensure_user.id)
        print(f"语料入库：本次新增 {ingested} 篇")
        # #48 Fix2：切换 pgvector / 历史文档只灌 DB 未灌向量时，按分块差集补写。
        await _reconcile_vector_index(AsyncSessionLocal, ensure_user.id)

    from app.db.session import AsyncSessionLocal
    from app.knowledge.services.factory import init_kb as _ensure_kb_for_preflight
    from app.knowledge.services.search_provider import KnowledgeSearchProvider
    from app.orchestration.runtime import RuntimeContainer
    from app.orchestration.services.task_execution import TaskExecution
    from evaluation.cli import (
        _load_selected_profiles,
        _load_selected_topics,
        build_live_executor,
    )
    from evaluation.runner import ExperimentRunner, build_matrix

    # Issue #48 Fix2：preflight 的 pgvector 硬锁会读 `get_vector_store().size`，
    # 必须先初始化知识库单例，否则会误报「知识库未初始化」而拦住整个 run-set
    # （首跑 smoke-live-v22 即因此中止）。init_kb() 幂等，后面的正式初始化可复用。
    _ensure_kb_for_preflight()
    user = await _preflight(AsyncSessionLocal, args.user)
    profiles = _load_selected_profiles(args.profiles)
    topics = _load_selected_topics(args.topic)
    specs = build_matrix(profiles, topics, args.repetitions)

    print(
        f"准备就绪：{len(specs)} runs"
        f"（{len(profiles)} 画像 × {len(topics)} 主题 × {args.repetitions} 次）"
    )
    print(f"任务归属：{args.user}（{user.id}）")
    if args.dry_run:
        print("--dry-run：不执行，退出。")
        return 0

    # ⚠️ 必须先 `init_kb()`：`KnowledgeSearchProvider` 依赖全局知识库单例，
    # 未初始化时任何检索都会抛「知识库未初始化：请先在应用生命周期中调用 init_kb()」。
    #
    # 实测后果（pilot-8 首跑）：`no_rag` 画像不检索所以能过，
    # `vector` / `hybrid_rerank` 画像全部重试耗尽转 waiting_human ——
    # **恰好只有需要检索的两组失败**，很容易误判成「画像差异」。
    # 应用侧在 lifespan 里做同样的事（app/main.py:58），本脚本必须自己补上。
    from app.knowledge.services.document_service import KnowledgeDocumentService
    from app.knowledge.services.factory import (
        get_index_manager,
        get_kb,
        get_storage,
        init_kb,
    )

    init_kb()

    # ⚠️ 还必须**重建 BM25 索引**（第二轮实测抓到的缺陷）。
    #
    # BM25 索引是**进程内存**结构，`init_kb()` 只建向量库客户端，不灌数据。
    # 应用侧 lifespan 会调 `rebuild_bm25()`（app/main.py:67），独立脚本不调 →
    # 检索时 `bm25_hits=0`，混合检索退化（只剩向量一路，召回率大幅下降）。
    #
    # 实测证据：pilot 日志 `hybrid_search_done bm25_hits=0 fused=0 vector_hits=0`，
    # 而库里 demo 有 2835 个分块 —— 索引根本没灌进去。
    async with AsyncSessionLocal() as session:
        bm25_service = KnowledgeDocumentService(
            session,
            storage=get_storage(),
            index_manager=get_index_manager(),
            kb=get_kb(),
        )
        try:
            rebuilt = await bm25_service.rebuild_bm25()
            print(f"BM25 索引已重建：{rebuilt} 个分块")
        except Exception as exc:  # 空库/表缺失不阻塞（与 lifespan 同策略）
            print(f"BM25 重建跳过：{type(exc).__name__}: {exc}")

    container = RuntimeContainer(knowledge_query=KnowledgeSearchProvider())
    await container.start()
    try:
        execution = TaskExecution(container)
        # Issue #48 Phase 2A：doc_id → source_id 映射注入 runner，检索指标
        # (recall@5/mrr/nDCG@5) 才能与 qrels 的 source_id 键空间对齐。
        from evaluation.qrels import CorpusDocMapper

        async with AsyncSessionLocal() as session:
            corpus_mapper = await CorpusDocMapper.from_session(session, user.id)
        executor = build_live_executor(
            execution=execution,
            user_id=user.id,
            poll_interval=args.poll_interval,
            timeout=args.timeout,
            doc_to_source_id=corpus_mapper.doc_to_source,
        )

        output_root = (
            Path(args.output_root).expanduser().resolve()
            if args.output_root
            else (BACKEND_DIR / "evaluation" / "runs")
        )
        runner = ExperimentRunner(
            executor,
            output_root=output_root,
            run_set_id=args.run_set_id,
            logger=lambda message: print(f"  {message}", flush=True),
        )
        print(f"run-set {runner.run_set_id}")

        # 显式模型偏离留痕：冻结端点在冒烟环境不可用时，run 目录必须能看出
        # 「实际用了什么模型」，避免把冒烟产物误当论文数据（#47 §7 双轨口径）。
        deviation_reason = os.environ.get("EVALUATION_MODEL_DEVIATION_REASON", "").strip()
        if deviation_reason:
            from app.core.config import get_settings as _settings
            from evaluation.models import FROZEN_MODEL as _FROZEN_MODEL

            llm_now = _settings().llm
            run_dir = output_root / runner.run_set_id
            run_dir.mkdir(parents=True, exist_ok=True)
            (run_dir / "MODEL_DEVIATION.md").write_text(
                "# 模型偏离记录（冒烟用，非最终论文数据）\n\n"
                f"- 冻结模型：`{_FROZEN_MODEL}`\n"
                f"- 实际模型：`{llm_now.default_model}`（provider=`{llm_now.default_provider}`）\n"
                f"- 实际 base_url：`{getattr(llm_now, 'deepseek_base_url', '')}"
                f"{getattr(llm_now, 'openai_base_url', '')}`\n"
                f"- 生成时间：{__import__('datetime').datetime.now().isoformat(timespec='seconds')}\n\n"
                f"{deviation_reason}\n",
                encoding="utf-8",
            )
            print(f"⚠️ 模型偏离已记录：{run_dir / 'MODEL_DEVIATION.md'}", flush=True)

        def _progress(index: int, total: int, result: str) -> None:
            print(f"[{index}/{total}] {result}", flush=True)

        report = await runner.run(specs, on_progress=_progress, retry_failed=args.retry_failed)
        print(report.as_dict())
        return 0 if report.ok else 1
    finally:
        await container.close()


def main() -> None:
    raise SystemExit(asyncio.run(_main()))


if __name__ == "__main__":
    main()
