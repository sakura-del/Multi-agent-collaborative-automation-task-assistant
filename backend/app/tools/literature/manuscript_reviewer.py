"""草稿智能预审与分级修改计划（Issue #87 主线 A）。

定位：面向**用户自己的手稿**（学位论文章节/期刊投稿草稿），在提交前给出一份
「同行审稿意见 + 可执行修改清单」。与站内「文献综述任务」的区别是：这里没有
检索证据链，输入是完整草稿，输出是审稿报告。

## 三层流水线（全部无状态，零数据库迁移）

1. **确定性硬审计（零 LLM）**：复用既有写作质检（流水账/机器标签）与引用一致性
   审计（正文引用 ↔ 参考文献双向对齐），结果稳定可复现；
2. **四态书目核验**：复用 `ReferenceVerifier`（已有缓存/降级/并发控制），只核验
   前 `MAX_REVIEW_REFERENCE_CHECKS` 条，外部源不可用时整体降级而不是报错；
3. **审稿人 LLM 诊断**：平台默认模型结合前两层发现，从论证逻辑/结构平衡/
   方法与实验缺口/可复现性四维补充分级意见；失败或超时时**平滑降级**，
   仍返回确定性层结果并标记 `llm_degraded=True`。

输出契约（前端/导出共用）：`ManuscriptReviewReport`，`extra="forbid"`。
"""

from __future__ import annotations

import json
import os
import re
import tempfile
from datetime import UTC, datetime
from pathlib import Path
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field

from app.core.logging import get_logger
from app.orchestration.validation.citation_consistency import audit_citation_alignment
from app.orchestration.validation.writing_quality import audit_writing_quality

logger = get_logger(__name__)

#: 手稿字节上限（与知识库上传的 30MB 区分：预审要整篇进 LLM，10MB 已经足够）
MAX_MANUSCRIPT_BYTES = 10 * 1024 * 1024
#: 单次预审最多核验的参考文献条数（外部源有配额，不因一篇草稿打爆）
MAX_REVIEW_REFERENCE_CHECKS = 30
#: 送进 LLM 的手稿正文字符上限（头尾截断并显式告知模型，不静默丢内容）
MAX_LLM_MANUSCRIPT_CHARS = 18_000
#: 审稿人 LLM 输出预算（#109 教训：推理模型思考 token 计入 max_tokens）
LLM_MAX_TOKENS = 8_000
#: JSON 解析失败时的尝试次数
LLM_ATTEMPTS = 2
LLM_TEMPERATURE = 0.2

SUPPORTED_SUFFIXES = frozenset({".md", ".markdown", ".txt", ".docx", ".pdf"})

_SEVERITY_ORDER = {"critical": 0, "major": 1, "minor": 2}
_CATEGORY_ORDER = (
    "citation",
    "evidence",
    "structure",
    "writing_quality",
    "methodology",
    "reproducibility",
)
_READINESS_ORDER = {"ready": 0, "minor_revision": 1, "major_revision": 2}

_BIBLIOGRAPHY_HEADING_RE = re.compile(
    r"^\s{0,3}(?:#{1,6}\s*)?(?:参考文献|references)\s*:?\s*$", re.I
)
_REFERENCE_ENTRY_RE = re.compile(r"^\s*\[?(\d{1,3})\]?[.、\s]\s*(.+)$")
_DOI_RE = re.compile(r"10\.\d{4,9}/[^\s，。；;)\]]+", re.I)
_FENCE_RE = re.compile(r"```.*?```", re.DOTALL)
_NUMERIC_CITATION_RE = re.compile(r"\[(\d+(?:\s*[-,，]\s*\d+)*)\]")
_HEADING_RE = re.compile(r"^\s{0,3}#{1,6}\s+(.+?)\s*$")

ReviewSeverity = Literal["critical", "major", "minor"]
ReviewCategory = Literal[
    "citation", "evidence", "structure", "writing_quality", "methodology", "reproducibility"
]
ReviewSource = Literal["deterministic_audit", "reference_verifier", "llm_reviewer"]
ReviewReadiness = Literal["ready", "minor_revision", "major_revision"]
ReviewFocus = Literal["general", "thesis", "journal"]


class ReviewFinding(BaseModel):
    """单条审稿意见（确定性审计与 LLM 诊断共用同一契约）。"""

    model_config = ConfigDict(extra="forbid")

    finding_id: str = Field(min_length=1, max_length=48)
    severity: ReviewSeverity
    category: ReviewCategory
    location: str = Field(default="", max_length=300)
    issue: str = Field(min_length=1, max_length=1200)
    evidence_excerpt: str | None = Field(default=None, max_length=1200)
    suggestion: str = Field(min_length=1, max_length=1200)
    source: ReviewSource


class ManuscriptReviewReport(BaseModel):
    """一次草稿预审的完整结果（JSON 响应与 Markdown 导出共用）。"""

    model_config = ConfigDict(extra="forbid")

    review_id: str = Field(min_length=1, max_length=48)
    filename: str = Field(min_length=1, max_length=300)
    char_count: int = Field(ge=0)
    reviewed_at: datetime
    summary: str = Field(default="", max_length=2000)
    overall_readiness: ReviewReadiness
    counts_by_severity: dict[str, int] = Field(default_factory=dict)
    reference_audit_summary: dict[str, Any] = Field(default_factory=dict)
    findings: list[ReviewFinding] = Field(default_factory=list)
    revision_checklist: list[str] = Field(default_factory=list)
    llm_degraded: bool = False


class ManuscriptReviewError(Exception):
    """预审失败（文件不可解析/为空等）；API 层转 HTTP 400。"""

    def __init__(self, message: str) -> None:
        super().__init__(message)
        self.message = message


# ===== 文档解析 =====


def parse_manuscript_bytes(*, data: bytes, filename: str) -> tuple[str, str]:
    """把上传字节解析成 Markdown 文本。

    复用 `DocumentParser`（pdf/docx/md/txt 同一套解析路径）；返回（正文, 文档类型）。
    解析失败或正文为空时抛 `ManuscriptReviewError`（API 层 400），不返回空报告。
    """
    suffix = Path(filename).suffix.lower()
    if suffix not in SUPPORTED_SUFFIXES:
        raise ManuscriptReviewError(
            f"不支持的文件类型 {suffix or '（无后缀）'}；仅支持 .docx/.pdf/.md/.txt"
        )
    if not data:
        raise ManuscriptReviewError("上传文件为空")
    if len(data) > MAX_MANUSCRIPT_BYTES:
        raise ManuscriptReviewError(f"文件超过 {MAX_MANUSCRIPT_BYTES // (1024 * 1024)}MB 上限")

    # DocumentParser 按文件路径后缀分派；用临时文件承接字节（解析后立即删除）
    tmp_path = ""
    try:
        with tempfile.NamedTemporaryFile(suffix=suffix, delete=False) as handle:
            handle.write(data)
            tmp_path = handle.name
        from app.knowledge.services.document_parser import DocumentParser

        parsed = DocumentParser().parse(tmp_path)
        text = parsed.text or ""
    except ManuscriptReviewError:
        raise
    except Exception as exc:
        logger.warning("manuscript_parse_failed", filename=filename, error=str(exc))
        raise ManuscriptReviewError("文档解析失败，请确认文件未损坏且有可提取文本") from exc
    finally:
        if tmp_path:
            try:
                os.unlink(tmp_path)
            except OSError:  # pragma: no cover - 清理失败不影响结果
                pass

    if not text.strip():
        raise ManuscriptReviewError("未能从文档中提取到正文（可能是扫描版 PDF）")
    return text, parsed.doc_type


# ===== 参考文献与引用审计 =====


def extract_bibliography(markdown: str) -> tuple[list[dict[str, Any]], str]:
    """从手稿中切出正文与参考文献列表。

    返回（bibliography 条目列表, 去掉参考文献段后的正文）。条目只保留
    `index` / `title` / `doi` / `url`（核验器需要的字段），不做作者/年份
    的二次解析——解析不准比不解析更糟。
    """
    lines = markdown.replace("\r\n", "\n").split("\n")
    heading_index: int | None = None
    for line_index, line in enumerate(lines):
        if _BIBLIOGRAPHY_HEADING_RE.match(line.strip()):
            heading_index = line_index
            break
    if heading_index is None:
        return [], markdown

    entries: list[dict[str, Any]] = []
    for line in lines[heading_index + 1 :]:
        match = _REFERENCE_ENTRY_RE.match(line)
        if not match:
            continue
        index = int(match.group(1))
        body = match.group(2).strip()
        if not body:
            continue
        doi_match = _DOI_RE.search(body)
        doi = doi_match.group(0).rstrip(".") if doi_match else None
        title = _DOI_RE.sub("", body).strip(" ，。;；")
        entries.append(
            {
                "index": index,
                "title": title or body,
                "doi": doi,
                "url": f"https://doi.org/{doi}" if doi else None,
            }
        )
    body_text = "\n".join(lines[:heading_index])
    return entries, body_text


def _normalize_citations(text: str) -> str:
    """把数字引用 `[1]` / `[2, 3]` / `[1-3]` 归一成审计器认识的 `[E#]`。

    只处理正文（参考文献段已被切走），并剔除代码块，避免把代码里的数组下标
    当成引用。
    """

    def _replace(match: re.Match[str]) -> str:
        raw = match.group(1)
        numbers: list[int] = []
        for part in re.split(r"\s*[,，]\s*", raw):
            if not part:
                continue
            if re.fullmatch(r"\d+\s*-\s*\d+", part):
                start, end = (int(value) for value in part.split("-"))
                numbers.extend(range(min(start, end), max(start, end) + 1))
            elif part.isdigit():
                numbers.append(int(part))
        if not numbers:
            return match.group(0)
        return "".join(f"[E{number}]" for number in sorted(set(numbers)))

    without_code = _FENCE_RE.sub(" ", text)
    return _NUMERIC_CITATION_RE.sub(_replace, without_code)


def _citation_findings(body_text: str, bibliography: list[dict[str, Any]]) -> list[ReviewFinding]:
    """确定性引用一致性审计 → 分级意见（缺条目 critical / 孤儿 major）。"""
    if not bibliography:
        return []
    audit = audit_citation_alignment(_normalize_citations(body_text), bibliography)
    findings: list[ReviewFinding] = []
    if audit.missing_entries:
        shown = "、".join(f"[{index}]" for index in audit.missing_entries[:8])
        findings.append(
            ReviewFinding(
                finding_id="F-cite-missing",
                severity="critical",
                category="citation",
                location="正文引用",
                issue=f"正文引用了参考文献中不存在的条目：{shown}。",
                suggestion="补齐对应参考文献条目，或删除/改写这些引用，确保编号可追溯。",
                source="deterministic_audit",
            )
        )
    if audit.orphan_entries:
        shown = "、".join(f"[{index}]" for index in audit.orphan_entries[:8])
        findings.append(
            ReviewFinding(
                finding_id="F-cite-orphan",
                severity="major",
                category="citation",
                location="参考文献列表",
                issue=f"参考文献中的 {shown} 在正文从未被引用（孤儿条目）。",
                suggestion="在正文相应位置补引，或删除未使用的条目；学位论文评审会逐条核对。",
                source="deterministic_audit",
            )
        )
    return findings


def _writing_findings(text: str) -> list[ReviewFinding]:
    """复用写作质检：流水账段落与机器标签。"""
    audit = audit_writing_quality(text)
    findings: list[ReviewFinding] = []
    if audit.laundry_list_streak >= 4:
        findings.append(
            ReviewFinding(
                finding_id="F-writing-laundry",
                severity="major",
                category="writing_quality",
                location="相关研究/文献综述段落",
                issue=(
                    f"检测到连续 {audit.laundry_list_streak} 句以上的「逐篇流水账」式罗列"
                    "（以作者/年份开头），缺少按技术流派或论点的横向综合。"
                ),
                suggestion=(
                    "把逐篇罗列改写为「观点 → 多篇证据对照 → 本文立场」的结构，"
                    "对同一维度上的文献做横向比较。"
                ),
                source="deterministic_audit",
            )
        )
    if audit.has_robot_tag:
        findings.append(
            ReviewFinding(
                finding_id="F-writing-robot",
                severity="major",
                category="writing_quality",
                location="正文",
                issue="正文出现「模型推断 / AI 推测」等机器标签，不符合学术写作规范。",
                suggestion="删除机器标签，改为基于证据的学术表述；确无证据时明确写为研究空白。",
                source="deterministic_audit",
            )
        )
    return findings


async def _verify_references(
    bibliography: list[dict[str, Any]], *, verifier: Any | None
) -> tuple[dict[str, Any], list[ReviewFinding]]:
    """四态书目核验（外部源不可用时降级为 available=False，不阻断预审）。"""
    if verifier is None:
        return {"available": False, "reason": "核验能力未启用或不可用"}, []
    try:
        from app.knowledge.services.reference_verifier import (
            candidates_from_bibliography,
            summarize_verifications,
        )

        candidates = candidates_from_bibliography(bibliography)[:MAX_REVIEW_REFERENCE_CHECKS]
        verifications = [await verifier.verify(candidate) for candidate in candidates]
        summary = summarize_verifications(verifications)
    except Exception as exc:
        logger.warning("manuscript_reference_verification_failed", error=str(exc))
        return {"available": False, "reason": "书目核验暂时不可用"}, []

    payload = summary.model_dump(mode="json")
    payload["available"] = True
    payload["checked"] = len(verifications)

    findings: list[ReviewFinding] = []
    flagged = [item for item in verifications if item.verdict.value != "verified"]
    for position, item in enumerate(flagged[:8]):
        verdict = item.verdict.value
        severity: ReviewSeverity
        if verdict == "not_found" or item.is_retracted is True:
            severity = "critical"
        elif verdict == "metadata_mismatch":
            severity = "major"
        else:  # unverified / cn_source_unverified
            severity = "minor"
        detail = item.reason or f"核验结论：{verdict}"
        findings.append(
            ReviewFinding(
                finding_id=f"F-ref-{position + 1}",
                severity=severity,
                category="evidence",
                location=f"参考文献（{item.title[:120]}）",
                issue=f"书目核验：{detail}",
                suggestion=(
                    "核对 DOI/作者/年份与原文一致；若为中文源或数据库未收录，"
                    "请人工确认后在文中如实标注，避免被评审判为疑似虚构引用。"
                ),
                source="reference_verifier",
            )
        )
    return payload, findings


# ===== 审稿人 LLM =====


def _build_llm_prompt(
    *,
    filename: str,
    text: str,
    focus: ReviewFocus,
    deterministic_findings: list[ReviewFinding],
    references_available: bool,
) -> list[Any]:
    """构造审稿人 LLM 消息；手稿超长时头尾截断并显式告知。"""
    from app.llm.models.messages import Message, MessageRole

    focus_label = {"general": "通用学术评审", "thesis": "学位论文评审", "journal": "期刊投稿评审"}[
        focus
    ]
    truncated = len(text) > MAX_LLM_MANUSCRIPT_CHARS
    excerpt = text
    if truncated:
        head = MAX_LLM_MANUSCRIPT_CHARS - 4000
        excerpt = (
            text[:head]
            + f"\n\n…（中间 {len(text) - MAX_LLM_MANUSCRIPT_CHARS} 字符因长度限制省略）…\n\n"
            + text[-4000:]
        )
    system = (
        "你是资深学术期刊审稿人与学位论文评阅专家。请对用户提交的手稿给出"
        "严格、可执行的同行评审意见，只输出 JSON（不要 Markdown 代码围栏）。\n"
        "JSON 结构：\n"
        '{"summary": "总体评价（200 字内）", '
        '"overall_readiness": "ready|minor_revision|major_revision", '
        '"findings": [{"severity": "critical|major|minor", '
        '"category": "citation|evidence|structure|writing_quality|methodology|reproducibility", '
        '"location": "章节/位置", "issue": "问题描述", '
        '"evidence_excerpt": "手稿原文摘录或 null", "suggestion": "可执行修改建议"}], '
        '"revision_checklist": ["按优先级排列的修改动作"]}\n'
        "要求：\n"
        "- critical 仅用于不修改无法送审的问题（虚构引用/核心论证断裂/数据不可复现）；\n"
        "- 每条意见必须给出可执行的修改动作，禁止泛泛而谈；\n"
        "- 不要重复下方已给出的确定性审计发现，只补充它们覆盖不到的维度；\n"
        "- findings 最多 12 条，按 critical→major→minor 排列。"
    )
    known = (
        "\n".join(f"- [{item.severity}] {item.issue}" for item in deterministic_findings[:10])
        or "（无）"
    )
    user = (
        f"评审口径：{focus_label}\n文件名：{filename}\n"
        f"篇幅：{len(text)} 字符{'（已截断展示）' if truncated else ''}\n"
        f"确定性审计已发现：\n{known}\n"
        f"书目核验可用：{'是' if references_available else '否'}\n\n"
        f"手稿全文：\n{excerpt}"
    )
    return [
        Message(role=MessageRole.SYSTEM, content=system),
        Message(role=MessageRole.USER, content=user),
    ]


def _extract_json_object(raw: str) -> dict[str, Any] | None:
    """从模型输出中提取第一个 JSON 对象（容忍噪声与代码围栏）。"""
    text = raw.strip()
    if text.startswith("```"):
        text = re.sub(r"^```[a-zA-Z]*\s*", "", text)
        text = re.sub(r"\s*```$", "", text)
    start = text.find("{")
    if start < 0:
        return None
    depth = 0
    in_string = False
    escape = False
    for index in range(start, len(text)):
        char = text[index]
        if in_string:
            if escape:
                escape = False
            elif char == "\\":
                escape = True
            elif char == '"':
                in_string = False
            continue
        if char == '"':
            in_string = True
        elif char == "{":
            depth += 1
        elif char == "}":
            depth -= 1
            if depth == 0:
                try:
                    payload = json.loads(text[start : index + 1])
                except json.JSONDecodeError:
                    return None
                return payload if isinstance(payload, dict) else None
    return None


def _coerce_llm_finding(raw: Any, index: int) -> ReviewFinding | None:
    """把模型返回的 finding 收敛到契约内；非法项丢弃而不是让整份报告失败。"""
    if not isinstance(raw, dict):
        return None
    severity = str(raw.get("severity", "")).strip().lower()
    category = str(raw.get("category", "structure")).strip().lower()
    issue = str(raw.get("issue", "")).strip()
    suggestion = str(raw.get("suggestion", "")).strip()
    if severity not in _SEVERITY_ORDER or not issue or not suggestion:
        return None
    if category not in _CATEGORY_ORDER:
        category = "structure"
    excerpt = raw.get("evidence_excerpt")
    excerpt_text = str(excerpt).strip() if excerpt else None
    location = str(raw.get("location", "") or "")[:300]
    return ReviewFinding(
        finding_id=f"F-llm-{index}",
        severity=severity,  # type: ignore[arg-type]
        category=category,  # type: ignore[arg-type]
        location=location,
        issue=issue[:1200],
        evidence_excerpt=excerpt_text[:1200] if excerpt_text else None,
        suggestion=suggestion[:1200],
        source="llm_reviewer",
    )


async def _llm_review(
    *,
    filename: str,
    text: str,
    focus: ReviewFocus,
    deterministic_findings: list[ReviewFinding],
    references_available: bool,
    llm: Any | None,
) -> tuple[str, ReviewReadiness | None, list[ReviewFinding], list[str], bool]:
    """调用平台 LLM 做分级诊断；任何失败都降级为 `(空摘要, None, [], [], True)`。"""
    if llm is None:
        return "", None, [], [], True
    messages = _build_llm_prompt(
        filename=filename,
        text=text,
        focus=focus,
        deterministic_findings=deterministic_findings,
        references_available=references_available,
    )
    last_error = ""
    for attempt in range(1, LLM_ATTEMPTS + 1):
        try:
            response = await llm.chat(
                messages,
                temperature=LLM_TEMPERATURE,
                max_tokens=LLM_MAX_TOKENS,
            )
            payload = _extract_json_object(response.content or "")
            if payload is None:
                last_error = "模型输出不是合法 JSON"
                continue
            summary = str(payload.get("summary", "")).strip()[:2000]
            readiness_raw = str(payload.get("overall_readiness", "")).strip().lower()
            readiness_map: dict[str, ReviewReadiness] = {
                "ready": "ready",
                "minor_revision": "minor_revision",
                "major_revision": "major_revision",
            }
            readiness = readiness_map.get(readiness_raw)
            findings: list[ReviewFinding] = []
            for index, item in enumerate(payload.get("findings") or []):
                finding = _coerce_llm_finding(item, index + 1)
                if finding is not None:
                    findings.append(finding)
            checklist_raw = payload.get("revision_checklist") or []
            checklist = [str(item).strip()[:500] for item in checklist_raw if str(item).strip()][
                :15
            ]
            return summary, readiness, findings, checklist, False
        except Exception as exc:
            last_error = str(exc)
            logger.warning("manuscript_review_llm_failed", attempt=attempt, error=last_error)
    logger.warning("manuscript_review_llm_degraded", reason=last_error)
    return "", None, [], [], True


# ===== 组装报告 =====


def _count_by_severity(findings: list[ReviewFinding]) -> dict[str, int]:
    counts = {"critical": 0, "major": 0, "minor": 0}
    for finding in findings:
        counts[finding.severity] += 1
    return counts


def _sort_findings(findings: list[ReviewFinding]) -> list[ReviewFinding]:
    return sorted(
        findings,
        key=lambda item: (
            _SEVERITY_ORDER[item.severity],
            _CATEGORY_ORDER.index(item.category) if item.category in _CATEGORY_ORDER else 99,
        ),
    )


def _readiness_from_counts(counts: dict[str, int]) -> ReviewReadiness:
    if counts["critical"] > 0:
        return "major_revision"
    if counts["major"] > 0:
        return "minor_revision"
    return "ready"


def _stricter_readiness(left: ReviewReadiness, right: ReviewReadiness) -> ReviewReadiness:
    return left if _READINESS_ORDER[left] >= _READINESS_ORDER[right] else right


def _default_verifier() -> Any | None:
    """构造四态核验器；配置关闭或依赖异常时返回 None（降级不阻断）。"""
    try:
        from app.core.config import get_settings

        config = get_settings().reference_verification
        if not config.enabled:
            return None
        import httpx
        import redis.asyncio as aioredis

        from app.knowledge.services.reference_verifier import (
            ReferenceVerificationCache,
            ReferenceVerifier,
        )
        from app.tools.literature.crossref import CrossrefClient
        from app.tools.literature.openalex import OpenAlexClient

        timeout = httpx.Timeout(config.request_timeout_seconds)
        crossref = CrossrefClient(
            mailto=config.contact_email,
            user_agent=config.user_agent,
            timeout=timeout,
            max_retries=config.max_retries,
        )
        openalex = OpenAlexClient(
            mailto=config.contact_email,
            user_agent=config.user_agent,
            timeout=timeout,
            max_retries=config.max_retries,
        )
        redis_client = aioredis.from_url(
            get_settings().redis.url,
            decode_responses=True,
            socket_connect_timeout=1.0,
            socket_timeout=1.0,
        )
        cache = ReferenceVerificationCache(redis_client=redis_client, ttl=config.cache_ttl_seconds)
        return ReferenceVerifier(
            crossref=crossref,
            openalex=openalex,
            cache=cache,
            similarity_threshold=config.similarity_threshold,
            year_tolerance=config.year_tolerance,
            max_concurrency=config.max_concurrency,
            intercept_unverified=config.intercept_unverified,
            total_timeout=config.total_timeout_seconds,
        )
    except Exception as exc:
        logger.warning("manuscript_review_verifier_build_failed", error=str(exc))
        return None


async def build_manuscript_review(
    *,
    filename: str,
    data: bytes,
    verify_references: bool = True,
    focus: ReviewFocus = "general",
    llm: Any | None = None,
    verifier: Any | None = None,
) -> ManuscriptReviewReport:
    """执行一次草稿预审（解析 → 确定性审计 → 书目核验 → LLM 诊断 → 汇总）。"""
    text, _doc_type = parse_manuscript_bytes(data=data, filename=filename)
    char_count = len(text)
    bibliography, body_text = extract_bibliography(text)

    findings: list[ReviewFinding] = []
    findings.extend(_writing_findings(text))
    findings.extend(_citation_findings(body_text, bibliography))

    if verify_references:
        reference_summary, refer_findings = await _verify_references(
            bibliography, verifier=verifier if verifier is not None else _default_verifier()
        )
        findings.extend(refer_findings)
    else:
        reference_summary = {"available": False, "reason": "本次预审未启用书目核验"}

    try:
        from app.llm.factory import get_llm_manager

        platform_llm: Any | None = llm if llm is not None else get_llm_manager().get_primary()
    except Exception:
        platform_llm = llm

    summary, llm_readiness, llm_findings, checklist, degraded = await _llm_review(
        filename=filename,
        text=text,
        focus=focus,
        deterministic_findings=findings,
        references_available=bool(reference_summary.get("available")),
        llm=platform_llm,
    )
    findings.extend(llm_findings)
    findings = _sort_findings(findings)
    counts = _count_by_severity(findings)
    readiness = _readiness_from_counts(counts)
    if llm_readiness is not None:
        readiness = _stricter_readiness(readiness, llm_readiness)

    report = ManuscriptReviewReport(
        review_id=f"MR-{datetime.now(UTC).strftime('%Y%m%d%H%M%S')}-{char_count:06d}",
        filename=filename[:300],
        char_count=char_count,
        reviewed_at=datetime.now(UTC),
        summary=summary,
        overall_readiness=readiness,
        counts_by_severity=counts,
        reference_audit_summary=reference_summary,
        findings=findings,
        revision_checklist=checklist,
        llm_degraded=degraded,
    )
    logger.info(
        "manuscript_review_completed",
        filename=filename,
        char_count=char_count,
        critical=counts["critical"],
        major=counts["major"],
        minor=counts["minor"],
        llm_degraded=degraded,
    )
    return report


# ===== Markdown 导出 =====


def _escape_md_text(text: str) -> str:
    """行内文本转义：换行压平、`|` 转义（避免把 Markdown 表格/列表撑破）。"""
    collapsed = re.sub(r"\s+", " ", text).strip()
    return collapsed.replace("|", "\\|")


def _escape_md_cell(text: str, *, max_len: int = 160) -> str:
    """表格单元格转义：换行压平、`|` 转义、超长截断（与 Idea Cards 一致）。"""
    collapsed = re.sub(r"\s+", " ", text).strip()
    if len(collapsed) > max_len:
        collapsed = collapsed[: max_len - 1] + "…"
    return collapsed.replace("|", "\\|")


def render_review_markdown(report: ManuscriptReviewReport) -> str:
    """把预审报告渲染成可直接贴进文档/Issue 的 Markdown。"""
    readiness_label = {
        "ready": "可提交（Ready）",
        "minor_revision": "小修后提交（Minor Revision）",
        "major_revision": "大修后提交（Major Revision）",
    }[report.overall_readiness]
    lines = [
        f"# 草稿预审报告：{report.filename}",
        "",
        f"- 预审编号：{report.review_id}",
        f"- 预审时间：{report.reviewed_at.strftime('%Y-%m-%d %H:%M UTC')}",
        f"- 篇幅：{report.char_count} 字符",
        f"- 总体结论：**{readiness_label}**",
        f"- 问题统计：Critical {report.counts_by_severity.get('critical', 0)} / "
        f"Major {report.counts_by_severity.get('major', 0)} / "
        f"Minor {report.counts_by_severity.get('minor', 0)}",
        f"- 审稿人模型：{'已降级（仅确定性审计）' if report.llm_degraded else '平台默认模型'}",
        "",
    ]
    if report.summary:
        lines.extend(["## 总体评价", "", report.summary, ""])
    reference = report.reference_audit_summary
    if reference.get("available"):
        lines.extend(
            [
                "## 书目核验摘要",
                "",
                "| 核验总数 | 已验证 | 元数据不符 | 查无 | 无法判定 | 中文源 | 撤稿 |",
                "| --- | --- | --- | --- | --- | --- | --- |",
                f"| {reference.get('total', 0)} | {reference.get('verified', 0)} | "
                f"{reference.get('metadata_mismatch', 0)} | {reference.get('not_found', 0)} | "
                f"{reference.get('unverified', 0)} | {reference.get('cn_source_unverified', 0)} | "
                f"{reference.get('retracted', 0)} |",
                "",
            ]
        )
    lines.extend(["## 分级修改意见", ""])
    if not report.findings:
        lines.extend(["未发现需要修改的问题。", ""])
    for severity, title in (
        ("critical", "Critical（必须修改）"),
        ("major", "Major（建议修改）"),
        ("minor", "Minor（可选优化）"),
    ):
        subset = [item for item in report.findings if item.severity == severity]
        if not subset:
            continue
        lines.extend([f"### {title}", ""])
        for index, finding in enumerate(subset, 1):
            location = f"（{_escape_md_text(finding.location)}）" if finding.location else ""
            lines.append(
                f"{index}. **[{finding.category}]** {_escape_md_text(finding.issue)}{location}"
            )
            if finding.evidence_excerpt:
                lines.append(f"   - 原文摘录：> {_escape_md_cell(finding.evidence_excerpt)}")
            lines.append(f"   - 修改建议：{_escape_md_text(finding.suggestion)}")
        lines.append("")
    if report.revision_checklist:
        lines.extend(["## 修改清单", ""])
        lines.extend(f"- [ ] {_escape_md_text(item)}" for item in report.revision_checklist)
        lines.append("")
    lines.extend(
        [
            "---",
            "_本报告由 VeriPaper 草稿预审生成；确定性审计结果可复现，LLM 意见仅供修改参考，"
            "最终学术判断以作者与导师为准。_",
        ]
    )
    return "\n".join(lines)
