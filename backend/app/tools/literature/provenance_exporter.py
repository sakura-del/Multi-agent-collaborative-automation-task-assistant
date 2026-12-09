"""可审计溯源包导出（Issue #74）。

把任务已完成/待人工裁定状态下的**既有持久化记录**聚合为导师抽查、投稿
Supplementary Material 可用的溯源包：任务与模型复现信息、PRISMA 检索与筛选审计、
外部书目四态核验摘要、论断级证据溯源表。

设计红线（与方案一致）：

- **零数据库迁移**：只读 ``search_log`` / ``screening_record`` / ``task.review_report``；
- **白名单脱敏**：所有字段显式挑选，绝不透传 ``task.config`` 原文或异常堆栈；
- **确定性指纹**：``content_sha256`` 只覆盖除 ``exported_at`` / ``content_sha256``
  之外的 payload，同一任务重复导出逐字节一致（与论文第 5 章的可复现口径对齐）。
"""

from __future__ import annotations

import hashlib
import json
from collections.abc import Mapping, Sequence
from datetime import UTC, datetime
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field

SCHEMA_VERSION: Literal["1.0"] = "1.0"

#: 模型快照允许暴露的字段：只保留复现所需信息，凭据类字段一律不进入溯源包。
MODEL_SNAPSHOT_WHITELIST: tuple[str, ...] = (
    "provider",
    "model",
    "fallback_model",
    "temperature",
    "seed",
    "prompt_version",
    "retrieval_mode",
)

#: 包含这些子串的键一律丢弃（双保险：即使未来白名单误加也不会泄露凭据）。
SENSITIVE_KEY_MARKERS: tuple[str, ...] = (
    "key",
    "secret",
    "token",
    "credential",
    "url",
    "traceback",
)

#: 原文定位只保留 Issue #35 定义的四个字段。
LOCATOR_WHITELIST: tuple[str, ...] = ("page_start", "page_end", "section_title", "table_ref")

#: 外部书目核验摘要中允许导出的计数键（与 ReferenceVerificationSummary 对齐）。
REFERENCE_STATUS_WHITELIST: tuple[str, ...] = (
    "verified",
    "metadata_mismatch",
    "not_found",
    "unverified",
    "cn_source_unverified",
    "cached_hits",
    "dropped",
    "retracted",
    "preprint",
    "low_citation",
    "intercepted",
)

#: 论断汇总中允许导出的键（与 summarize_claim_checks 对齐）。
CLAIM_SUMMARY_WHITELIST: tuple[str, ...] = ("total", "supported", "flagged", "supported_rate")

_REFERENCE_STATUS_LABELS: dict[str, str] = {
    "verified": "verified（核验通过）",
    "metadata_mismatch": "metadata_mismatch（元数据不一致）",
    "not_found": "not_found（未找到）",
    "unverified": "unverified（无法核验）",
    "cn_source_unverified": "cn_source_unverified（中文源未核验）",
    "cached_hits": "cached_hits（缓存命中）",
    "dropped": "dropped（拦截剔除）",
    "retracted": "retracted（撤稿预警）",
    "preprint": "preprint（预印本预警）",
    "low_citation": "low_citation（低被引预警）",
    "intercepted": "intercepted（已拦截）",
}


class ProvenanceTaskMeta(BaseModel):
    """任务与模型复现快照（白名单脱敏）。"""

    model_config = ConfigDict(extra="forbid")

    task_id: str
    title: str
    status: str
    workflow_preset: str | None = None
    model_snapshot: dict[str, Any] = Field(default_factory=dict)
    duration_ms: int | None = None
    used_tokens: int = 0
    partial: bool = False


class ProvenanceSearchLogItem(BaseModel):
    """一次检索调用的审计记录（来自 ``search_log`` 表）。"""

    model_config = ConfigDict(extra="forbid")

    query: str
    sources: list[str] = Field(default_factory=list)
    hits_total: int = 0
    hits_by_source: dict[str, int] = Field(default_factory=dict)
    hits_deduped: int = 0
    executed_at: str | None = None


class ProvenanceScreeningSummary(BaseModel):
    """PRISMA 筛选记录按阶段聚合。"""

    model_config = ConfigDict(extra="forbid")

    total_records: int = 0
    by_stage: dict[str, int] = Field(default_factory=dict)


class ProvenanceReferenceAudit(BaseModel):
    """外部书目四态核验摘要与预警清单。"""

    model_config = ConfigDict(extra="forbid")

    available: bool = False
    counts_by_status: dict[str, int] = Field(default_factory=dict)
    flagged_references: list[dict[str, Any]] = Field(default_factory=list)


class ProvenanceClaimItem(BaseModel):
    """一条论断级证据溯源记录（来自 ``review_report.claim_checks``）。"""

    model_config = ConfigDict(extra="forbid")

    claim_id: str
    section: str = ""
    sentence_text: str
    cited_ref_ids: list[str] = Field(default_factory=list)
    verdict: str
    confidence: float | None = None
    evidence_scope: str | None = None
    evidence_quote: str | None = None
    locator: dict[str, Any] | None = None


class ProvenanceBundle(BaseModel):
    """可审计溯源包（JSON 契约）。"""

    model_config = ConfigDict(extra="forbid")

    schema_version: Literal["1.0"] = SCHEMA_VERSION
    exported_at: str
    content_sha256: str
    task: ProvenanceTaskMeta
    search_logs: list[ProvenanceSearchLogItem] = Field(default_factory=list)
    screening: ProvenanceScreeningSummary = Field(default_factory=ProvenanceScreeningSummary)
    reference_audit: ProvenanceReferenceAudit = Field(default_factory=ProvenanceReferenceAudit)
    claim_checks: list[ProvenanceClaimItem] = Field(default_factory=list)
    claim_summary: dict[str, Any] = Field(default_factory=dict)


def _escape_md_cell(text: str | None, max_len: int = 160) -> str:
    """Markdown 表格单元格转义：换行压平、``|`` 转义、超长截断、空值占位。"""
    if text is None:
        return "—"
    value = str(text).replace("\r\n", " ").replace("\r", " ").replace("\n", " ")
    value = value.replace("|", "\\|").strip()
    if not value:
        return "—"
    if len(value) > max_len:
        value = value[: max_len - 1] + "…"
    return value


def _sanitize_model_snapshot(raw: Mapping[str, Any] | None) -> dict[str, Any]:
    """模型快照白名单脱敏：只保留复现字段，剔除敏感键。"""
    source = raw if isinstance(raw, Mapping) else {}
    snapshot: dict[str, Any] = {}
    for key, value in source.items():
        name = str(key)
        lowered = name.lower()
        if any(marker in lowered for marker in SENSITIVE_KEY_MARKERS):
            continue
        if name not in MODEL_SNAPSHOT_WHITELIST:
            continue
        if value is None or isinstance(value, (str, int, float, bool)):
            snapshot[name] = value
        else:  # 复杂结构只保留可读字符串，避免把整段内部负载透传出去
            snapshot[name] = str(value)[:200]
    return snapshot


def _sanitize_locator(raw: Mapping[str, Any] | None) -> dict[str, Any] | None:
    """原文定位白名单：只保留页码/章节/图表四个字段。"""
    if not isinstance(raw, Mapping):
        return None
    locator: dict[str, Any] = {}
    for key in LOCATOR_WHITELIST:
        value = raw.get(key)
        if value is None:
            continue
        if key in {"page_start", "page_end"}:
            if isinstance(value, int) and value >= 1:
                locator[key] = value
        elif isinstance(value, str) and value.strip():
            locator[key] = value[:200]
    return locator or None


def _int_or_zero(value: Any) -> int:
    return value if isinstance(value, int) and value >= 0 else 0


def _sanitize_claim_items(raw_checks: Any) -> list[ProvenanceClaimItem]:
    """把 ``review_report.claim_checks`` 转成白名单后的溯源条目。"""
    items: list[ProvenanceClaimItem] = []
    if not isinstance(raw_checks, Sequence) or isinstance(raw_checks, (str, bytes)):
        return items
    for index, raw in enumerate(raw_checks):
        if not isinstance(raw, Mapping):
            continue
        claim_id = str(raw.get("claim_id") or f"claim-{index + 1}")
        section = str(raw.get("section") or "")
        if not section and ":" in claim_id:
            section = claim_id.split(":", 1)[0]
        cited = raw.get("cited_ref_ids")
        cited_ref_ids = [str(item) for item in cited] if isinstance(cited, Sequence) else []
        confidence = raw.get("confidence")
        items.append(
            ProvenanceClaimItem(
                claim_id=claim_id,
                section=section[:120],
                sentence_text=str(raw.get("sentence_text") or ""),
                cited_ref_ids=[item[:64] for item in cited_ref_ids][:20],
                verdict=str(raw.get("verdict") or "unverified"),
                confidence=float(confidence) if isinstance(confidence, (int, float)) else None,
                evidence_scope=(
                    str(raw["evidence_scope"]) if raw.get("evidence_scope") is not None else None
                ),
                evidence_quote=(
                    str(raw["evidence_quote"])[:1000]
                    if raw.get("evidence_quote") is not None
                    else None
                ),
                locator=_sanitize_locator(raw.get("locator")),
            )
        )
    return items


def _sanitize_claim_summary(raw_summary: Any) -> dict[str, Any]:
    """论断汇总白名单：只保留 4 个计数键与 ``by_verdict``。"""
    if not isinstance(raw_summary, Mapping):
        return {}
    summary: dict[str, Any] = {}
    for key in CLAIM_SUMMARY_WHITELIST:
        value = raw_summary.get(key)
        if isinstance(value, (int, float, bool)):
            summary[key] = value
    by_verdict = raw_summary.get("by_verdict")
    if isinstance(by_verdict, Mapping):
        summary["by_verdict"] = {str(key): _int_or_zero(value) for key, value in by_verdict.items()}
    return summary


def _build_reference_audit(report: Mapping[str, Any]) -> ProvenanceReferenceAudit:
    """从 ``review_report.stats.reference_verification`` 与 bibliography 提取核验摘要。"""
    stats = report.get("stats")
    raw_summary = stats.get("reference_verification") if isinstance(stats, Mapping) else None
    counts: dict[str, int] = {}
    available = False
    if isinstance(raw_summary, Mapping):
        available = _int_or_zero(raw_summary.get("total")) > 0
        for key in REFERENCE_STATUS_WHITELIST:
            value = raw_summary.get(key)
            if isinstance(value, int) and value > 0:
                counts[key] = value

    flagged: list[dict[str, Any]] = []
    bibliography = report.get("bibliography")
    if isinstance(bibliography, Sequence) and not isinstance(bibliography, (str, bytes)):
        for entry in bibliography:
            if not isinstance(entry, Mapping):
                continue
            status = str(entry.get("verification_status") or "unverified")
            flags = entry.get("quality_flags")
            quality_flags = (
                [str(flag) for flag in flags if isinstance(flag, str)]
                if isinstance(flags, list)
                else []
            )
            if entry.get("is_retracted") is True and "retracted" not in quality_flags:
                quality_flags.append("retracted")
            if status == "verified" and not quality_flags:
                continue
            ref_id = entry.get("index")
            reference_key = entry.get("reference_key") or entry.get("ref_id")
            flagged.append(
                {
                    "ref_id": str(ref_id if ref_id is not None else (reference_key or "")),
                    "title": str(entry.get("title") or "")[:300],
                    "status": status[:32],
                    "flags": quality_flags[:10],
                }
            )
    return ProvenanceReferenceAudit(
        available=available,
        counts_by_status=counts,
        flagged_references=flagged,
    )


def build_provenance_bundle(
    *,
    task_id: str,
    title: str,
    status: str,
    workflow_preset: str | None = None,
    model_snapshot: Mapping[str, Any] | None = None,
    started_at: datetime | None = None,
    completed_at: datetime | None = None,
    used_tokens: int = 0,
    search_logs: Sequence[Mapping[str, Any]] = (),
    screening_by_stage: Mapping[str, int] | None = None,
    review_report: Mapping[str, Any] | None = None,
) -> ProvenanceBundle:
    """聚合既有持久化记录生成溯源包（纯函数，便于单测与确定性校验）。"""
    report = review_report if isinstance(review_report, Mapping) else {}

    logs: list[ProvenanceSearchLogItem] = []
    for raw in search_logs:
        if not isinstance(raw, Mapping):
            continue
        sources = raw.get("sources")
        source_list = [str(item) for item in sources] if isinstance(sources, Sequence) else []
        hits_by_source = raw.get("hits_by_source")
        by_source = (
            {str(key): _int_or_zero(value) for key, value in hits_by_source.items()}
            if isinstance(hits_by_source, Mapping)
            else {}
        )
        executed_at = raw.get("executed_at")
        logs.append(
            ProvenanceSearchLogItem(
                query=str(raw.get("query") or ""),
                sources=source_list[:20],
                hits_total=_int_or_zero(raw.get("hits_total")),
                hits_by_source=by_source,
                hits_deduped=_int_or_zero(raw.get("hits_deduped")),
                executed_at=(
                    executed_at.isoformat() if isinstance(executed_at, datetime) else executed_at
                ),
            )
        )

    stage_counts = {
        str(key): _int_or_zero(value) for key, value in (screening_by_stage or {}).items()
    }
    screening = ProvenanceScreeningSummary(
        total_records=sum(stage_counts.values()), by_stage=stage_counts
    )

    claim_items = _sanitize_claim_items(report.get("claim_checks"))
    claim_summary = _sanitize_claim_summary(
        report.get("claim_stats") or report.get("claim_summary")
    )
    reference_audit = _build_reference_audit(report)

    duration_ms: int | None = None
    if started_at is not None and completed_at is not None:
        duration_ms = max(0, int((completed_at - started_at).total_seconds() * 1000))

    partial = status != "completed" or not claim_items or not reference_audit.available
    task_meta = ProvenanceTaskMeta(
        task_id=str(task_id),
        title=str(title or ""),
        status=str(status or ""),
        workflow_preset=str(workflow_preset) if workflow_preset else None,
        model_snapshot=_sanitize_model_snapshot(model_snapshot),
        duration_ms=duration_ms,
        used_tokens=_int_or_zero(used_tokens),
        partial=partial,
    )

    payload: dict[str, Any] = {
        "schema_version": SCHEMA_VERSION,
        "task": task_meta.model_dump(mode="json"),
        "search_logs": [item.model_dump(mode="json") for item in logs],
        "screening": screening.model_dump(mode="json"),
        "reference_audit": reference_audit.model_dump(mode="json"),
        "claim_checks": [item.model_dump(mode="json") for item in claim_items],
        "claim_summary": claim_summary,
    }
    fingerprint = hashlib.sha256(
        json.dumps(payload, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode(
            "utf-8"
        )
    ).hexdigest()
    return ProvenanceBundle(
        exported_at=datetime.now(UTC).isoformat(),
        content_sha256=fingerprint,
        **payload,
    )


def render_provenance_json(bundle: ProvenanceBundle) -> str:
    """JSON 导出（UTF-8、中文不转义、缩进 2）。"""
    return json.dumps(bundle.model_dump(mode="json"), ensure_ascii=False, indent=2)


def _render_search_section(bundle: ProvenanceBundle) -> list[str]:
    lines = ["## 2. PRISMA 检索日志与纳排统计", ""]
    if bundle.search_logs:
        lines.extend(
            ["| 检索时间 | 检索式 | 来源 | 命中 | 去重后 |", "| --- | --- | --- | --- | --- |"]
        )
        for item in bundle.search_logs:
            lines.append(
                "| "
                + " | ".join(
                    [
                        _escape_md_cell(item.executed_at, 40),
                        _escape_md_cell(item.query, 80),
                        _escape_md_cell(", ".join(item.sources) or None, 60),
                        str(item.hits_total),
                        str(item.hits_deduped),
                    ]
                )
                + " |"
            )
        lines.append("")
    else:
        lines.extend(["该任务未启用 PRISMA 检索日志（如离线语料或旧版任务）。", ""])

    if bundle.screening.total_records:
        lines.extend(["| 筛选阶段 | 记录数 |", "| --- | --- |"])
        for stage, count in sorted(bundle.screening.by_stage.items()):
            lines.append(f"| {_escape_md_cell(stage, 40)} | {count} |")
        lines.append(f"| **合计** | **{bundle.screening.total_records}** |")
    else:
        lines.append("该任务未产生 PRISMA 筛选记录。")
    lines.append("")
    return lines


def _render_reference_section(bundle: ProvenanceBundle) -> list[str]:
    audit = bundle.reference_audit
    lines = ["## 3. 外部书目四态核验摘要", ""]
    if not audit.available:
        lines.extend(
            [
                "该任务未包含外部书目核验结果（可能为旧版任务、未启用核验或离线语料）。",
                "",
            ]
        )
    else:
        lines.extend(["| 核验状态 | 数量 |", "| --- | --- |"])
        for key, count in audit.counts_by_status.items():
            lines.append(f"| {_REFERENCE_STATUS_LABELS.get(key, key)} | {count} |")
        lines.append("")
        if audit.flagged_references:
            lines.extend(["**撤稿 / 预印本 / 低被引 / 异常预警清单**：", ""])
            lines.extend(
                [
                    "| 编号 | 题名 | 状态 | 标记 |",
                    "| --- | --- | --- | --- |",
                ]
            )
            for item in audit.flagged_references:
                flags = ", ".join(str(flag) for flag in item.get("flags") or []) or "—"
                lines.append(
                    "| "
                    + " | ".join(
                        [
                            _escape_md_cell(item.get("ref_id"), 20),
                            _escape_md_cell(item.get("title"), 80),
                            _escape_md_cell(item.get("status"), 30),
                            _escape_md_cell(flags, 40),
                        ]
                    )
                    + " |"
                )
            lines.append("")
        else:
            lines.extend(["无撤稿 / 预印本 / 低被引预警。", ""])
    return lines


def _render_claim_section(bundle: ProvenanceBundle) -> list[str]:
    lines = ["## 4. 论断级证据溯源表", ""]
    if not bundle.claim_checks:
        lines.extend(["该任务未包含论断级核验明细（旧版任务或未启用论断核验）。", ""])
        return lines
    lines.extend(
        [
            "| Claim ID | 章节 | 论断原文 | 引用 | 判定 | 置信度 | 证据口径 | 原文定位 | 原文引语 |",
            "| --- | --- | --- | --- | --- | --- | --- | --- | --- |",
        ]
    )
    for claim in bundle.claim_checks:
        locator = claim.locator or {}
        locator_text = ""
        if locator.get("page_start") is not None:
            locator_text = f"p.{locator['page_start']}"
            if locator.get("page_end") is not None and locator["page_end"] != locator["page_start"]:
                locator_text += f"–{locator['page_end']}"
        elif locator.get("section_title"):
            locator_text = str(locator["section_title"])
        if locator.get("table_ref"):
            locator_text = f"{locator_text} / {locator['table_ref']}".strip(" /")
        lines.append(
            "| "
            + " | ".join(
                [
                    _escape_md_cell(claim.claim_id, 40),
                    _escape_md_cell(claim.section, 20),
                    _escape_md_cell(claim.sentence_text, 160),
                    _escape_md_cell(", ".join(claim.cited_ref_ids) or None, 40),
                    _escape_md_cell(claim.verdict, 30),
                    f"{claim.confidence:.2f}" if claim.confidence is not None else "—",
                    _escape_md_cell(claim.evidence_scope, 20),
                    _escape_md_cell(locator_text or None, 40),
                    _escape_md_cell(claim.evidence_quote, 120),
                ]
            )
            + " |"
        )
    lines.append("")
    return lines


def render_provenance_markdown(bundle: ProvenanceBundle) -> str:
    """Markdown 溯源报告（导师抽查 / Supplementary Material 可读版）。"""
    task = bundle.task
    lines: list[str] = [
        "# 可审计溯源报告（Provenance Bundle）",
        "",
        f"- schema_version：`{bundle.schema_version}`",
        f"- content_sha256：`{bundle.content_sha256}`",
        f"- exported_at：{bundle.exported_at}",
    ]
    if task.partial:
        lines.extend(
            [
                "",
                "> ⚠️ 该任务处于待人工裁定状态，或核验段不完整：本溯源包标记为 **partial**，",
                "> 部分内容可能缺失，不构成完整审计结论。",
            ]
        )
    lines.extend(
        [
            "",
            "## 1. 任务与模型复现快照",
            "",
            f"- 任务 ID：`{task.task_id}`",
            f"- 主题：{_escape_md_cell(task.title, 300)}",
            f"- 状态：{task.status}",
            f"- 工作流预设：{task.workflow_preset or '—'}",
            f"- 模型快照：`{json.dumps(task.model_snapshot, ensure_ascii=False, sort_keys=True)}`",
            f"- 耗时：{task.duration_ms if task.duration_ms is not None else '—'} ms",
            f"- Token 消耗：{task.used_tokens}",
            "",
        ]
    )
    lines.extend(_render_search_section(bundle))
    lines.extend(_render_reference_section(bundle))
    lines.extend(_render_claim_section(bundle))
    lines.extend(
        [
            "---",
            "",
            "> 本溯源包由 VeriPaper 自动生成；同一任务重复导出的 `content_sha256` 应逐字节一致。",
            "",
        ]
    )
    return "\n".join(lines)
