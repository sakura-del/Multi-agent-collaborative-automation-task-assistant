"""实验 runner（Plan 5 Task 6）——resume-safe 的 120-run 矩阵执行。

设计要点：
- 每次运行一个目录：`runs/<run-set-id>/<profile>/<topic-id>/<repetition>/`，含
  `config.json` / `task.json` / `events.jsonl` / `result.md` / `review.json` /
  `metrics.json`；**全部文件齐全且任务状态终态**才视为完成，resume 时跳过；
- 写入是原子的：先写 `.tmp` 再 `replace()`，中途崩溃不会留下"看起来完整"的半成品；
- 失败运行**保留日志且不覆盖**，需显式 `--retry-failed` 才重跑；
- 执行器可注入（`fixed` 适配器用于离线演练；`live` 走真实模型），
  实验专用开关只在本模块内生效，不暴露到公开 API。
"""

from __future__ import annotations

import json
import os
import shutil
import time
import uuid
from collections.abc import Callable, Iterable, Mapping, Sequence
from dataclasses import dataclass, field
from datetime import UTC, datetime
from pathlib import Path
from typing import Any, Protocol

from evaluation.metrics import summarize_run
from evaluation.models import EvaluationTopic, ExperimentConfig
from evaluation.qrels import load_qrels_by_topic, relevant_and_graded_for_topic

# 一次运行必须落齐的文件（判定"完成"的依据）
REQUIRED_ARTIFACTS = (
    "config.json",
    "task.json",
    "events.jsonl",
    "result.md",
    "review.json",
    "metrics.json",
)
TERMINAL_STATUSES = {"completed", "failed", "cancelled", "waiting_human"}


@dataclass
class RunSpec:
    """一次运行的完整标识与输入。"""

    run_id: str
    profile: ExperimentConfig
    topic: EvaluationTopic
    repetition: int

    @property
    def relative_dir(self) -> Path:
        return Path(self.profile.name) / self.topic.topic_id / f"rep-{self.repetition}"


@dataclass
class RunOutcome:
    """一次运行的结果（缓存到磁盘供指标汇总）。"""

    status: str
    record: dict[str, Any] = field(default_factory=dict)
    error: str | None = None


class RunExecutor(Protocol):
    """执行器协议：给定画像与课题，返回一次运行的结果。"""

    async def execute(self, spec: RunSpec) -> RunOutcome: ...


# ===== 矩阵构造 =====


def build_matrix(
    profiles: Sequence[ExperimentConfig],
    topics: Sequence[EvaluationTopic],
    repetitions: int,
) -> list[RunSpec]:
    """构造 4 组 × 15 课题 × N 次的运行矩阵（顺序稳定，便于复现与断点续跑）。"""
    if repetitions < 1:
        raise ValueError("repetitions 必须 ≥ 1")
    run_set_id = datetime.now(UTC).strftime("rs-%Y%m%dT%H%M%SZ")
    specs: list[RunSpec] = []
    for profile in profiles:
        for topic in topics:
            for repetition in range(1, repetitions + 1):
                specs.append(
                    RunSpec(
                        run_id=f"{run_set_id}:{profile.name}:{topic.topic_id}:{repetition}",
                        profile=profile,
                        topic=topic,
                        repetition=repetition,
                    )
                )
    return specs


# ===== 原子写入 =====


def write_json_atomic(path: Path, payload: Any) -> None:
    """先写临时文件再替换，避免半成品被误判为完成。"""
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
    os.replace(tmp, path)


def write_text_atomic(path: Path, text: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_text(text, encoding="utf-8")
    os.replace(tmp, path)


def write_events_atomic(path: Path, events: Iterable[dict[str, Any]]) -> None:
    """写 JSONL 事件流。

    无事件的运行会写入一个占位事件，保证 `events.jsonl` 非空——
    这样"文件存在且非空"才是可靠的完成判据（空文件可能是中途崩溃）。
    """
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + ".tmp")
    with tmp.open("w", encoding="utf-8") as handle:
        count = 0
        for event in events:
            handle.write(json.dumps(event, ensure_ascii=False) + "\n")
            count += 1
        if count == 0:
            handle.write(json.dumps({"event_type": "no_events"}, ensure_ascii=False) + "\n")
    os.replace(tmp, path)


# ===== 完成判定 =====


def run_is_complete(run_dir: Path) -> bool:
    """目录内必需文件齐全且 metrics.json 可解析 → 视为已完成。"""
    for name in REQUIRED_ARTIFACTS:
        candidate = run_dir / name
        if not candidate.is_file() or candidate.stat().st_size == 0:
            return False
    try:
        json.loads((run_dir / "metrics.json").read_text(encoding="utf-8"))
    except (json.JSONDecodeError, OSError):
        return False
    return True


# ===== Runner =====


@dataclass
class RunReport:
    """一次 run-set 的执行摘要。"""

    run_set_id: str
    root: Path
    completed: int = 0
    skipped: int = 0
    failed: int = 0
    total: int = 0
    failed_runs: list[str] = field(default_factory=list)

    @property
    def ok(self) -> bool:
        return self.failed == 0 and (self.completed + self.skipped) == self.total

    def as_dict(self) -> dict[str, Any]:
        return {
            "run_set_id": self.run_set_id,
            "root": str(self.root),
            "total": self.total,
            "completed": self.completed,
            "skipped": self.skipped,
            "failed": self.failed,
            "ok": self.ok,
        }


class ExperimentRunner:
    """按矩阵执行并落盘；resume 与失败重试语义见模块文档。"""

    def __init__(
        self,
        executor: RunExecutor,
        *,
        output_root: Path,
        run_set_id: str | None = None,
        logger: Callable[[str], None] | None = None,
    ) -> None:
        self.executor = executor
        self.run_set_id = run_set_id or datetime.now(UTC).strftime("rs-%Y%m%dT%H%M%SZ")
        self.root = Path(output_root) / self.run_set_id
        self._log = logger or (lambda message: None)

    def run_dir(self, spec: RunSpec) -> Path:
        return self.root / spec.relative_dir

    async def run_one(self, spec: RunSpec, *, retry_failed: bool = False) -> str:
        """执行单次运行，返回 `completed` / `skipped` / `failed`。"""
        target = self.run_dir(spec)
        complete = run_is_complete(target)
        if complete and not retry_failed:
            self._log(f"skip {spec.run_id}")
            return "skipped"
        if target.exists() and (retry_failed or not complete):
            # 已有现场（失败残留或显式重试）：归档上次结果到 attempts/，绝不覆盖
            stale = [
                candidate
                for candidate in target.iterdir()
                if candidate.is_file() and candidate.name != "config.json"
            ]
            if stale:
                archive = target / "attempts" / datetime.now(UTC).strftime("retry-%Y%m%dT%H%M%S%f")
                archive.mkdir(parents=True, exist_ok=True)
                for candidate in stale:
                    shutil.move(str(candidate), str(archive / candidate.name))

        started = time.perf_counter()
        write_json_atomic(target / "config.json", spec.profile.model_dump(mode="json"))
        write_json_atomic(
            target / "task.json",
            {
                "run_id": spec.run_id,
                "run_set_id": self.run_set_id,
                "profile": spec.profile.name,
                "topic_id": spec.topic.topic_id,
                "domain": spec.topic.domain.value,
                "topic_zh": spec.topic.topic_zh,
                "query_en": spec.topic.query_en,
                "repetition": spec.repetition,
                "started_at": datetime.now(UTC).isoformat(),
            },
        )

        try:
            outcome = await self.executor.execute(spec)
        except Exception as exc:
            write_text_atomic(target / "error.txt", f"{type(exc).__name__}: {exc}\n")
            write_json_atomic(
                target / "metrics.json",
                {"run_id": spec.run_id, "status": "failed", "error": str(exc)},
            )
            write_events_atomic(target / "events.jsonl", [])
            write_text_atomic(target / "result.md", "")
            write_json_atomic(target / "review.json", {})
            self._log(f"failed {spec.run_id}: {exc}")
            return "failed"

        record = dict(outcome.record or {})
        record.setdefault("duration_ms", (time.perf_counter() - started) * 1000.0)
        record["status"] = outcome.status
        if outcome.error:
            record["error"] = outcome.error

        write_events_atomic(target / "events.jsonl", record.get("events") or [])
        write_text_atomic(target / "result.md", str(record.get("markdown") or ""))
        write_json_atomic(target / "review.json", record.get("review") or {})
        write_json_atomic(
            target / "metrics.json", {**summarize_run(record), **strip_payload(record)}
        )

        if outcome.status == "completed":
            self._log(f"completed {spec.run_id}")
            return "completed"
        self._log(f"failed {spec.run_id}: {outcome.error or outcome.status}")
        return "failed"

    async def run(
        self,
        specs: Sequence[RunSpec],
        *,
        retry_failed: bool = False,
        on_progress: Callable[[int, int, str], None] | None = None,
    ) -> RunReport:
        """执行整个矩阵；单个 run 失败不中断其余 run。"""
        report = RunReport(run_set_id=self.run_set_id, root=self.root, total=len(specs))
        for index, spec in enumerate(specs, start=1):
            result = await self.run_one(spec, retry_failed=retry_failed)
            if result == "completed":
                report.completed += 1
            elif result == "skipped":
                report.skipped += 1
            else:
                report.failed += 1
                report.failed_runs.append(spec.run_id)
            if on_progress is not None:
                on_progress(index, len(specs), result)

        write_json_atomic(
            self.root / "run_set.json",
            {
                **report.as_dict(),
                "finished_at": datetime.now(UTC).isoformat(),
            },
        )
        return report


def strip_payload(record: dict[str, Any]) -> dict[str, Any]:
    """metrics.json 只保留标量与摘要，避免把整篇正文再存一份。"""
    keep = {
        "status",
        "duration_ms",
        "prompt_tokens",
        "completion_tokens",
        "attempts",
        "error",
        "evidence_count",
        "node_count",
        "event_count",
        "document_count",
    }
    return {key: record.get(key) for key in keep if key in record}


# ===== 命令行可用的执行器 =====


class FixedAdapterExecutor:
    """离线确定性执行器：不调用真实模型，供 dry run / CI 使用。

    产出的正文含可解析引用（`[E1]`），因此指标链路能被真实打通。
    """

    def __init__(self, *, delay_ms: int = 0) -> None:
        self.delay_ms = delay_ms
        self.calls: list[str] = []

    async def execute(self, spec: RunSpec) -> RunOutcome:
        import asyncio

        self.calls.append(spec.run_id)
        if self.delay_ms:
            await asyncio.sleep(self.delay_ms / 1000.0)

        evidence_count = 3
        markdown = (
            f"## 摘要\n针对「{spec.topic.topic_zh}」的离线演练输出 [E1][E2]。\n\n"
            "## 主要发现\n证据表明相关方法在评估维度上存在差异 [E1]。\n\n"
            "## 局限性\n仅覆盖离线语料，未做跨语言验证。\n"
        )
        events = [
            {"event_type": "task_created", "status": "created", "event_id": 1},
            {
                "event_type": "node_result",
                "status": "completed",
                "node_id": "n1",
                "event_id": 2,
                "attempts": 1,
            },
            {"event_type": "task_completed", "status": "completed", "event_id": 3},
        ]
        # 四种画像的检索能力不同：无 RAG 的两组没有检索命中
        retrieved = ["doc-a", "doc-b"] if spec.profile.retrieval_mode.value != "none" else []
        record: dict[str, Any] = {
            "markdown": markdown,
            "evidence_count": evidence_count,
            "cited_chunk_ids": ["chunk-1", "chunk-2"],
            "allowed_chunk_ids": ["chunk-1", "chunk-2", "chunk-3"],
            "retrieved_ids": retrieved,
            "relevant_ids": ["doc-a", "doc-c"],
            "qrels": {"doc-a": 2.0, "doc-c": 1.0},
            "prompt_tokens": 120,
            "completion_tokens": 80,
            "attempts": 1,
            "events": events,
            "review": {"final_markdown": markdown, "scores": {"citation_traceability": 1.0}},
            "node_count": 5,
            "event_count": len(events),
            "document_count": 10,
        }
        return RunOutcome(status="completed", record=record)


class TaskExecutionExecutor:
    """真实执行器：通过 TaskExecution 跑完整文献综述任务。

    需要注入已启动的 `TaskExecution` 与演示用户；语料须事先入库。
    实验专用开关（validation_enabled / review_enabled / retrieval_mode）
    以 `config` 形式传给任务，由 runner 侧决定是否启用对应能力。
    """

    def __init__(
        self,
        execution: Any,
        *,
        user_id: uuid.UUID,
        poll_interval: float = 1.0,
        timeout: float = 1800.0,
        qrels_path: str | Path | None = None,
        doc_to_source_id: Mapping[str, str] | None = None,
        qrels_by_topic: Mapping[str, Mapping[str, float]] | None = None,
    ) -> None:
        self.execution = execution
        self.user_id = user_id
        self.poll_interval = poll_interval
        self.timeout = timeout
        # Issue #48 Phase 2A：`doc_to_source_id` 把知识库 UUID 映射到评测键空间
        # （qrels / 语料 source_id）。缺省空表时原样保留 doc_id，兼容既有单测。
        self.doc_to_source_id: dict[str, str] = dict(doc_to_source_id or {})
        # qrels 可注入（单测用合成标注）；缺省从冻结标注文件加载。
        self.qrels_by_topic: dict[str, dict[str, float]] = (
            {key: dict(value) for key, value in qrels_by_topic.items()}
            if qrels_by_topic is not None
            else load_qrels_by_topic(qrels_path)
        )

    async def execute(self, spec: RunSpec) -> RunOutcome:
        import asyncio

        from app.orchestration.contracts import LiteratureReviewRequest, TaskStatus

        # **画像开关必须传给请求**，否则四组实验走同一条路径（消融失效）。
        # 这些值来自 `ExperimentConfig`（每个 run 的 config.json 已记录）。
        request = LiteratureReviewRequest(
            topic=spec.topic.topic_zh,
            keywords=[spec.topic.query_en],
            max_documents=10,
            offline_dataset=True,
            # Issue #48 Phase 2A：`corpus_manifest` 指向评测语料（ai / se / edu），
            # 不再让所有课题共用产品内置的 AI 演示清单 —— 否则 se/edu 课题
            # 会在 ai.json 里检索，跨领域串台，指标没有意义。
            offline_manifest=spec.topic.corpus_manifest,
            retrieval_mode=spec.profile.retrieval_mode.value,
            validation_enabled=spec.profile.validation_enabled,
            review_enabled=spec.profile.review_enabled,
        )
        task_id = await self.execution.submit(self.user_id, request)
        deadline = time.monotonic() + self.timeout

        # 规划是**异步**的：submit 返回时状态通常是 `planning`，
        # 需要轮询等到 `waiting_approval` 才能审批。
        #
        # ⚠️ 首版写成「先取一次快照，若已是 waiting_approval 才审批，然后 break」，
        # 结果：submit 后快照是 planning → while 不成立 → 从不审批 →
        # 任务永远停在 waiting_approval（实测卡了 8 分钟才发现）。
        # 正确做法：审批并入主轮询循环，见到 waiting_approval 就批，且**只批一次**。
        approved = False
        snapshot = await self.execution.get_snapshot(self.user_id, task_id)
        while time.monotonic() < deadline:
            if snapshot.status == TaskStatus.WAITING_APPROVAL.value and not approved:
                await self.execution.approve_plan(self.user_id, task_id, snapshot.revision)
                approved = True
            if snapshot.status in TERMINAL_STATUSES:
                break
            await asyncio.sleep(self.poll_interval)
            snapshot = await self.execution.get_snapshot(self.user_id, task_id)

        events = await self.execution.events_after(self.user_id, task_id, 0)
        review = snapshot.review_report or {}
        # `review_enabled=False` 的画像（如 baseline_a）没有复盘节点，任务仍以
        # 写节点正文收尾并写入 `final_output`；此前只读 review_report → markdown
        # 为空，引用可解析率/证据覆盖率等指标被错误记为 null。
        markdown = str(review.get("final_markdown") or snapshot.final_output or "")
        evidence_count = 0
        attempts = 0

        # 指标采集（2026-10-27 修）。载荷形状照抄
        # `app/orchestration/services/task_execution.py::sum_actual_tokens` 的文档：
        # token / evidence / node_type 都在 `output["execution_result"]` **里面**
        # （`execution_result` 是 `contracts.ExecutionResult` 的序列化）。
        # 旧实现一个都不填，导致 60 个真实 run 的
        # total_tokens / recall_at_5 / ndcg_at_5 / error_citation_rate 全为 null。
        prompt_tokens_total = 0
        completion_tokens_total = 0
        saw_token_usage = False
        allowed_chunk_ids: list[str] = []
        cited_chunk_ids: list[str] = []
        seen_chunk_ids: set[str] = set()
        seen_cited_chunk_ids: set[str] = set()
        raw_retrieved_doc_ids: list[str] = []
        evidence_retrieved_doc_ids: list[str] = []
        seen_evidence_doc_ids: set[str] = set()
        retrieval_mode = str(
            getattr(spec.profile.retrieval_mode, "value", spec.profile.retrieval_mode)
        )

        for subtask in snapshot.subtasks:
            output = subtask.output or {}
            execution_payload = output.get("execution_result") or {}
            evidence = execution_payload.get("evidence") or []
            evidence_count = max(evidence_count, len(evidence))
            attempts = max(attempts, int(subtask.retry_count or 0) + 1)
            node_type = str(execution_payload.get("node_type") or "")

            if "prompt_tokens" in execution_payload or "completion_tokens" in execution_payload:
                saw_token_usage = True
                prompt_tokens_total += int(execution_payload.get("prompt_tokens") or 0)
                completion_tokens_total += int(execution_payload.get("completion_tokens") or 0)

            # Issue #48 Phase 2A：检索事实由工作流写入 `execution_result.stats`。
            stats = execution_payload.get("stats") or {}

            # 检索排名：取**首个**含非空 retrieved_doc_ids 的节点（通常是 extract
            # 主检索）。即使后续节点失败或任务停在 waiting_human，只要主检索完成，
            # 原始文档级排名就完整保留。
            if not raw_retrieved_doc_ids:
                raw_retrieved_doc_ids = [
                    str(item) for item in (stats.get("retrieved_doc_ids") or []) if item
                ]

            stats_allowed = [str(item) for item in (stats.get("allowed_chunk_ids") or []) if item]
            if stats_allowed:
                for chunk_id in stats_allowed:
                    if chunk_id not in seen_chunk_ids:
                        seen_chunk_ids.add(chunk_id)
                        allowed_chunk_ids.append(chunk_id)
            else:
                # 旧记录没有 stats：回退到证据池分块（兼容既有 run-set 目录）。
                for item in evidence:
                    if not isinstance(item, dict):
                        continue
                    raw_chunk_id = item.get("chunk_id")
                    if raw_chunk_id and str(raw_chunk_id) not in seen_chunk_ids:
                        seen_chunk_ids.add(str(raw_chunk_id))
                        allowed_chunk_ids.append(str(raw_chunk_id))

            # 引用分块只认写节点的 evidence：`executor.result.evidence` 恰为
            # 被正文引用的分块，`error_citation_rate` 依赖这一口径。
            if node_type == "write":
                for item in evidence:
                    if not isinstance(item, dict):
                        continue
                    raw_cited_id = item.get("chunk_id")
                    if raw_cited_id and str(raw_cited_id) not in seen_cited_chunk_ids:
                        seen_cited_chunk_ids.add(str(raw_cited_id))
                        cited_chunk_ids.append(str(raw_cited_id))

            # 兼容回退：旧记录没有 stats 时，仅搜索节点的 evidence.doc_id 视为检索结果。
            if node_type == "search":
                for item in evidence:
                    if not isinstance(item, dict):
                        continue
                    doc_id = item.get("doc_id")
                    if doc_id and str(doc_id) not in seen_evidence_doc_ids:
                        seen_evidence_doc_ids.add(str(doc_id))
                        evidence_retrieved_doc_ids.append(str(doc_id))

        # 把知识库 UUID 映射到评测键空间（qrels / corpora 的 source_id）。
        raw_ranked = raw_retrieved_doc_ids or evidence_retrieved_doc_ids
        if retrieval_mode == "none":
            # 无 RAG 画像没有检索：检索指标必须是「不适用」（None），绝不记 0。
            retrieved_doc_ids: list[str] = []
            relevant_ids: list[str] = []
            qrels: dict[str, float] = {}
        else:
            retrieved_doc_ids = []
            seen_sources: set[str] = set()
            for doc_id in raw_ranked:
                source_id = self.doc_to_source_id.get(doc_id, doc_id)
                if source_id and source_id not in seen_sources:
                    seen_sources.add(source_id)
                    retrieved_doc_ids.append(source_id)
            relevant_ids, qrels = relevant_and_graded_for_topic(
                self.qrels_by_topic, spec.topic.topic_id
            )

        return RunOutcome(
            status=snapshot.status,
            record={
                "markdown": markdown,
                "evidence_count": evidence_count,
                "status": snapshot.status,
                "attempts": attempts,
                "events": [event.model_dump(mode="json") for event in events],
                "review": review,
                "node_count": len(snapshot.subtasks),
                "event_count": len(events),
                "document_count": int((review.get("stats") or {}).get("documents") or 0),
                # 没有用量时**不写 0**：0 会被下游读成「真的没消耗」，
                # None 才是「未测量」（metrics.summarize_run 据此产出 null）。
                "prompt_tokens": prompt_tokens_total if saw_token_usage else None,
                "completion_tokens": completion_tokens_total if saw_token_usage else None,
                "retrieved_ids": retrieved_doc_ids,
                "cited_chunk_ids": cited_chunk_ids,
                "relevant_ids": relevant_ids,
                "qrels": qrels,
                "allowed_chunk_ids": allowed_chunk_ids,
            },
            error=None if snapshot.status == "completed" else f"最终状态 {snapshot.status}",
        )
