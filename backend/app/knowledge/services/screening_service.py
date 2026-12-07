"""筛选服务（Phase 2 · PRISMA 深模块）。

职责：
1. `record_search`：把一次检索落成**可复现日志 + 结果快照**（跨源去重）；
2. `decide`：追加一条决策，按结论推进 `current_stage`；
3. `prisma_counts`：由明细**派生** PRISMA 各阶段计数（不落库）；
4. `ensure_task_owned` / `get_owned_record`：筛选数据的**归属校验**。

去重口径与 `app.tools.literature.source_registry._merge_deduped` **完全一致**：
`DOI → source_id → 归一化题名`。跨源同一条文献只落一条快照，否则 PRISMA 的
「去重后记录数」会失真。

事务边界：本层负责 `commit`（Repository 只 flush），与 `citation_style_service`
等既有服务一致——端点层不碰私有 session。
"""

from __future__ import annotations

import re
import unicodedata
import uuid
from datetime import UTC, datetime
from typing import Any

from sqlalchemy.ext.asyncio import AsyncSession

from app.core.exceptions import NotFoundException
from app.core.logging import get_logger
from app.db.models.screening import (
    DecisionStage,
    FulltextStatus,
    ScreeningRecord,
    ScreeningVerdict,
    SearchLog,
)
from app.db.models.task import Task
from app.db.repositories.screening import ScreeningRepository
from app.db.repositories.task import TaskRepository
from app.knowledge.services.screening_priority import (
    LabeledText,
    PriorityCandidate,
    PriorityRanking,
    PriorityUnavailableError,
    rank_candidates,
)
from app.tools.literature.models import LiteratureRecord

logger = get_logger(__name__)

#: 从 `source_url` 提取规范 DOI 链接（与 `source_registry` 同正则）。
_DOI_URL_PATTERN = re.compile(r"^https?://(?:dx\.)?doi\.org/(?P<doi>.+)$", re.IGNORECASE)

#: 阶段推进顺序：标题摘要 → 全文 → 纳入（纳入为终态，不再前进）。
_NEXT_STAGE: dict[DecisionStage, DecisionStage] = {
    DecisionStage.TITLE_ABSTRACT: DecisionStage.FULLTEXT,
    DecisionStage.FULLTEXT: DecisionStage.INCLUDED,
}

#: 已知来源前缀（`source_id` 形如 `openalex:W123` / `doi:10.xxx` / `library:xxx`）；其余按 arxiv 处理。
_KNOWN_SOURCE_PREFIXES = frozenset(
    {"arxiv", "openalex", "semantic_scholar", "s2", "pubmed", "doi", "library", "reference_library"}
)


def _normalize_title(title: str) -> str:
    """题名归一：NFKC + 折叠空白 + casefold（与 `source_registry` 一致）。"""
    normalized = unicodedata.normalize("NFKC", title)
    return " ".join(normalized.split()).casefold()


def _record_doi(record: LiteratureRecord) -> str | None:
    """从 `source_url` 提取归一化 DOI（只有 `https://doi.org/...` 规范链接才算）。"""
    match = _DOI_URL_PATTERN.match(str(record.source_url))
    if match is None:
        return None
    return match.group("doi").strip().strip("/").casefold() or None


def source_of(record: LiteratureRecord) -> str:
    """从 `source_id` 前缀推断来源（`openalex:W123` → `openalex`；无前缀 → arxiv）。"""
    prefix, separator, _ = record.source_id.partition(":")
    if separator and prefix.casefold() in _KNOWN_SOURCE_PREFIXES:
        return prefix.casefold()
    return "arxiv"


def dedupe_records(records: list[LiteratureRecord]) -> list[LiteratureRecord]:
    """跨源去重：`DOI → source_id → 归一化题名`，保留首次出现者。

    与 `source_registry._merge_deduped` 同口径——两处若不一致，
    PRISMA 的「去重后记录数」就会与实际筛选对象矛盾。
    """
    seen_dois: set[str] = set()
    seen_source_ids: set[str] = set()
    seen_titles: set[str] = set()
    kept: list[LiteratureRecord] = []

    for record in records:
        doi = _record_doi(record)
        source_id = record.source_id.strip().casefold()
        title = _normalize_title(record.title)
        if (doi is not None and doi in seen_dois) or source_id in seen_source_ids:
            continue
        if title and title in seen_titles:
            continue
        if doi is not None:
            seen_dois.add(doi)
        seen_source_ids.add(source_id)
        if title:
            seen_titles.add(title)
        kept.append(record)
    return kept


class ScreeningService:
    """筛选工作台业务逻辑（HTTP 层只做校验与响应映射）。"""

    def __init__(self, db: AsyncSession) -> None:
        self._db = db
        self._repo = ScreeningRepository(db)

    # ===== 检索落库 =====

    async def record_search(
        self,
        task_id: uuid.UUID,
        *,
        query: str,
        sources: list[str],
        records: list[LiteratureRecord],
        hits_by_source: dict[str, int] | None = None,
        hits_total: int | None = None,
    ) -> SearchLog:
        """把一次检索落成日志 + 快照，并返回日志（含去重后计数）。

        **快照而非实时重查**：上游源内容会变，若筛选时重查则 PRISMA 数字无法复现。

        `hits_by_source` 是 PRISMA「识别」阶段的原始各源命中数（**去重前**）。
        未提供时按记录的来源分布推断——单源场景够用；多源（尤其含跨源重复）时
        应显式传入，否则「各源合计」可能与 `hits_total` 不一致。

        `hits_total` 是各源命中总和（去重前）。**未提供时**取
        `sum(hits_by_source)`（显式给了各源）或 `len(records)`（都没给）。
        显式传入可支持「上游只回了前 N 条、但实际命中更多」的真实场景
        （分页检索时 `records` 只是样本，命中总数由上游报告）。
        """
        deduped_batch = dedupe_records(records)
        # 跨检索节点去重（Issue #59）：同一任务下多个并发/串行 search 节点可能命中同一批文献
        # （例如引用库模式下 n1/n2 各自拉回相同 2 篇）。过滤掉任务内已存在的记录，
        # 避免筛选列表翻倍，同时让 SearchLog.hits_deduped 反映真实新增条数，保持 PRISMA 计数自洽。
        existing_records = await self._repo.list_records(task_id, limit=1000)
        seen_dois: set[str] = {
            row.doi.strip().casefold() for row in existing_records if row.doi and row.doi.strip()
        }
        seen_source_ids: set[str] = {
            row.source_id.strip().casefold()
            for row in existing_records
            if row.source_id and row.source_id.strip()
        }
        seen_titles: set[str] = {
            _normalize_title(row.title) for row in existing_records if row.title
        }
        deduped: list[LiteratureRecord] = []
        for item in deduped_batch:
            doi = _record_doi(item)
            source_id = item.source_id.strip().casefold()
            title = _normalize_title(item.title)
            if (doi is not None and doi in seen_dois) or source_id in seen_source_ids:
                continue
            if title and title in seen_titles:
                continue
            if doi is not None:
                seen_dois.add(doi)
            seen_source_ids.add(source_id)
            if title:
                seen_titles.add(title)
            deduped.append(item)
        if hits_by_source is None:
            inferred: dict[str, int] = {}
            for record in records:
                source = source_of(record)
                inferred[source] = inferred.get(source, 0) + 1
            hits_by_source = inferred

        if hits_total is None:
            # 显式给了各源命中时以它为准；否则按实际记录数
            provided_by_source = sum(int(value) for value in hits_by_source.values())
            hits_total = provided_by_source if provided_by_source else len(records)

        log = await self._repo.add_search_log(
            SearchLog(
                task_id=task_id,
                query=query,
                sources=list(sources),
                hits_total=int(hits_total),
                hits_by_source=dict(hits_by_source),
                hits_deduped=len(deduped),
                executed_at=datetime.now(UTC),
            )
        )
        for item in deduped:
            await self._repo.add_record(
                ScreeningRecord(
                    search_log_id=log.id,
                    task_id=task_id,
                    source=source_of(item),
                    source_id=item.source_id,
                    title=item.title,
                    authors=list(item.authors),
                    abstract=item.abstract,
                    doi=_record_doi(item),
                    fulltext_status=FulltextStatus.UNAVAILABLE.value,
                    current_stage=DecisionStage.TITLE_ABSTRACT.value,
                )
            )
        # 事务边界在本层（Repository 只 flush）：日志与快照必须原子落库
        await self._db.commit()
        return log

    # ===== 归属校验（筛选数据跟着任务走，任务跟着用户走）=====

    async def ensure_task_owned(self, user_id: uuid.UUID, task_id: uuid.UUID) -> None:
        """校验任务属于该用户；否则抛 `NotFoundException`。

        **用 404 而不是 403**：403 等于告诉调用方「这个 id 存在」，
        会泄漏他人任务的存在性（与既有模板/样式端点的口径一致）。
        """
        task = await TaskRepository(self._db).get_for_user(user_id, task_id)
        if task is None:
            raise NotFoundException("任务不存在")

    async def get_owned_record(self, user_id: uuid.UUID, record_id: uuid.UUID) -> ScreeningRecord:
        """取记录并校验其所属任务归该用户；不通过时 404。"""
        record = await self.get_record(record_id)
        await self.ensure_task_owned(user_id, record.task_id)
        return record

    async def latest_verdicts(
        self, records: list[ScreeningRecord], reviewer_id: uuid.UUID
    ) -> dict[uuid.UUID, tuple[str, str | None]]:
        """取每条记录「该筛选者在该记录**当前阶段**的最新决策」。

        返回 `{record_id: (verdict, exclusion_reason)}`；尚未筛过的记录不在结果里。

        为什么只看当前阶段：记录推进到全文后，标题/摘要阶段的结论已成历史；
        前端要回答的是「我现在还能对它做什么」，而不是「它曾经怎样」。
        也正因如此，已纳入（`included`，非筛选阶段）的记录不返回任何结论。
        """
        result: dict[uuid.UUID, tuple[str, str | None]] = {}
        for record in records:
            try:
                stage = DecisionStage(record.current_stage)
            except ValueError:
                continue
            decision = await self._repo.latest_decision(record.id, stage, reviewer_id)
            if decision is not None:
                result[record.id] = (decision.verdict, decision.exclusion_reason)
        return result

    # ===== 查询 =====

    async def list_records(
        self, task_id: uuid.UUID, *, stage: DecisionStage | None = None
    ) -> list[ScreeningRecord]:
        return await self._repo.list_records(task_id, stage=stage)

    async def list_search_logs(self, task_id: uuid.UUID) -> list[SearchLog]:
        return await self._repo.list_search_logs(task_id)

    async def has_search_log(self, task_id: uuid.UUID, query: str) -> bool:
        """同一任务 + 同一检索式是否已落库（检索节点重试时用于幂等）。"""
        return await self._repo.has_search_log(task_id, query)

    async def priority(self, task_id: uuid.UUID) -> PriorityRanking:
        """按任务全员标签排序未筛的标题/摘要记录。

        标签规则：
        - 任一 include → 正样本（保护召回）；
        - 无 include 且有 exclude → 负样本；
        - 只有 maybe → 忽略；
        - 候选必须是 title_abstract 且任务内无任何该阶段决策。
        """
        records = await self._repo.list_records(task_id, limit=1000)
        decisions = await self._repo.list_decisions_for_task(task_id, DecisionStage.TITLE_ABSTRACT)
        by_record: dict[uuid.UUID, list[Any]] = {}
        for decision in decisions:
            by_record.setdefault(decision.record_id, []).append(decision)

        labeled: list[LabeledText] = []
        candidates: list[PriorityCandidate] = []
        ignored = 0
        for record in records:
            text = f"{record.title}\n{record.abstract}"
            record_decisions = by_record.get(record.id, [])
            if not record_decisions:
                if record.current_stage == DecisionStage.TITLE_ABSTRACT.value:
                    candidates.append(PriorityCandidate(record_id=str(record.id), text=text))
                continue
            verdicts = {decision.verdict for decision in record_decisions}
            if ScreeningVerdict.INCLUDE.value in verdicts:
                labeled.append(LabeledText(text=text, label="positive"))
            elif ScreeningVerdict.EXCLUDE.value in verdicts:
                labeled.append(LabeledText(text=text, label="negative"))
            else:
                ignored += 1

        try:
            return rank_candidates(labeled, candidates, ignored=ignored)
        except (ValueError, RuntimeError) as exc:
            logger.warning("screening_priority_unavailable", error=str(exc))
            raise PriorityUnavailableError("主动排序暂不可用，请稍后重试") from exc

    async def get_record(self, record_id: uuid.UUID) -> ScreeningRecord:
        record = await self._repo.get(record_id)
        if record is None:
            raise NotFoundException("筛选记录不存在")
        return record

    # ===== 决策 =====

    async def decide(
        self,
        record_id: uuid.UUID,
        *,
        stage: DecisionStage,
        verdict: ScreeningVerdict,
        reviewer_id: uuid.UUID,
        exclusion_reason: str | None = None,
        note: str = "",
    ) -> ScreeningRecord:
        """追加决策并按结论推进阶段。

        推进规则（PRISMA）：
        - `include` → 进入下一阶段（标题摘要→全文→纳入；纳入阶段为终态）；
        - `maybe` → 停在当前阶段（待复核）；
        - `exclude` → 停在当前阶段（已排除，不再前进，但仍保留供计数）。

        **排除是终态（按人）**：某筛选者把记录在某阶段判为 `exclude` 后，
        该筛选者不能再对同一阶段给出别的结论。原因：PRISMA 的排除数与排除理由
        取「每位筛选者的**最新**决策」，若允许覆盖，一次误点「待定」就会让
        已排除的记录从流程图里消失、理由一并丢失，数字凭空减少且无痕迹。
        （真实缺陷由 Task 7 服务器验收暴露：exclude → maybe 之后
        `title_abstract.excluded` 从 1 变回 0。）

        双人筛选不受影响：校验只看**同一筛选者**在同一阶段的历史。
        """
        record = await self.get_record(record_id)
        if verdict is not ScreeningVerdict.EXCLUDE:
            previous = await self._repo.latest_decision(record_id, stage, reviewer_id)
            if previous is not None and previous.verdict == ScreeningVerdict.EXCLUDE.value:
                raise ValueError(
                    "该记录在此阶段已被你排除（排除是终态）："
                    "如需恢复请让任务重新检索，或由另一位筛选者独立判断"
                )
        await self._repo.append_decision(
            record_id,
            stage=stage,
            verdict=verdict,
            reviewer_id=reviewer_id,
            exclusion_reason=exclusion_reason,
            note=note,
        )
        if verdict is ScreeningVerdict.INCLUDE:
            next_stage = _NEXT_STAGE.get(stage)
            if next_stage is not None:
                record.current_stage = next_stage.value
                await self._db.flush()
        # 事务边界在本层：决策行与阶段推进必须一起落库，否则会出现
        # 「决策已记录但阶段没前进」的不一致状态
        await self._db.commit()
        return record

    async def undo_latest_decision(
        self,
        record_id: uuid.UUID,
        *,
        reviewer_id: uuid.UUID,
    ) -> tuple[ScreeningRecord, str | None, str | None]:
        """撤回当前筛选者对某记录的最近一条决策，并重算当前阶段与结论快照。"""
        record = await self.get_record(record_id)
        latest = await self._repo.latest_decision_for_reviewer(record_id, reviewer_id)
        if latest is None:
            raise ValueError("当前记录没有可撤回的筛选决策")

        await self._repo.delete_decision(latest)
        remaining = await self._repo.list_decisions(record_id)
        stage = DecisionStage.TITLE_ABSTRACT
        for decision in remaining:
            if decision.verdict == ScreeningVerdict.INCLUDE.value and decision.stage == stage.value:
                stage = _NEXT_STAGE.get(stage, stage)

        record.current_stage = stage.value
        await self._db.flush()
        await self._db.commit()

        if stage is DecisionStage.INCLUDED:
            return record, None, None
        prev = await self._repo.latest_decision(record_id, stage, reviewer_id)
        return (
            record,
            prev.verdict if prev is not None else None,
            prev.exclusion_reason if prev is not None else None,
        )

    # ===== PRISMA 计数（派生，不落库）=====

    async def prisma_counts(self, task_id: uuid.UUID) -> dict[str, Any]:
        """派生 PRISMA 2020 各阶段计数。

        全部由明细实时计算——不落汇总数字，避免与明细不一致。
        「识别」阶段用 `search_log.hits_by_source`（**去重前**原始命中数），
        不能从快照反推：快照已去重，反推会让各源合计小于 `identified_total`。
        """
        logs = await self._repo.list_search_logs(task_id)
        records = await self._repo.list_records(task_id, limit=1000)

        # 识别：各源原始命中数（去重前）
        identified_by_source: dict[str, int] = {}
        for log in logs:
            for source, hits in (log.hits_by_source or {}).items():
                identified_by_source[source] = identified_by_source.get(source, 0) + int(hits)
        identified_total = sum(int(log.hits_total) for log in logs)
        duplicates_removed = sum(
            max(0, int(log.hits_total) - int(log.hits_deduped)) for log in logs
        )

        title_screened = 0
        title_excluded = 0
        fulltext_assessed = 0
        fulltext_excluded = 0
        included = 0
        exclusion_reasons: dict[str, int] = {}

        for record in records:
            for stage in (DecisionStage.TITLE_ABSTRACT, DecisionStage.FULLTEXT):
                decisions = await self._repo.list_decisions(record.id, stage)
                if not decisions:
                    continue
                latest = decisions[-1]  # 按 seq 正序，末尾即最新
                is_excluded = latest.verdict == ScreeningVerdict.EXCLUDE.value
                if stage is DecisionStage.TITLE_ABSTRACT:
                    title_screened += 1
                    if is_excluded:
                        title_excluded += 1
                else:
                    fulltext_assessed += 1
                    if is_excluded:
                        fulltext_excluded += 1
                if is_excluded and latest.exclusion_reason:
                    reason = latest.exclusion_reason
                    exclusion_reasons[reason] = exclusion_reasons.get(reason, 0) + 1

            if record.current_stage == DecisionStage.INCLUDED.value:
                included += 1

        counts: dict[str, Any] = {
            "identified_by_source": identified_by_source,
            "identified_total": identified_total,
            "duplicates_removed": duplicates_removed,
            "records_screened": len(records),
            "title_abstract": {"screened": title_screened, "excluded": title_excluded},
            "fulltext": {"assessed": fulltext_assessed, "excluded": fulltext_excluded},
            "included": included,
            "exclusion_reasons": exclusion_reasons,
            "corpus_locked": False,
            "corpus_locked_total": 0,
        }

        # 自主锁定语料（manual_collect + strict_corpus）：这些文献没有检索记录，
        # 也不会经过 PRISMA 筛选流程 —— 若不标注，面板会误导性地显示「纳入 0」。
        # P1-5：把它们按「直接纳入」补进识别/纳入计数，并给出独立标记供前端提示。
        task = await self._db.get(Task, task_id)
        config = getattr(task, "config", None) if task is not None else None
        if isinstance(config, dict) and (
            config.get("corpus_mode") == "manual_collect" or config.get("strict_corpus")
        ):
            items = config.get("corpus_items") or []
            locked_total = sum(
                1
                for item in items
                if isinstance(item, dict)
                and item.get("status") in {"fulltext_ready", "abstract_only"}
            )
            if locked_total > 0:
                counts["identified_by_source"] = {
                    **identified_by_source,
                    "manual_collect": locked_total,
                }
                counts["identified_total"] = identified_total + locked_total
                counts["included"] = included + locked_total
                counts["corpus_locked"] = True
                counts["corpus_locked_total"] = locked_total
        return counts


__all__ = [
    "ScreeningService",
    "dedupe_records",
    "source_of",
]
