"""Idea Card（选题构思卡片）构建器（Issue #85）。

文献综述的终点不是一份报告，而是「下一步能做什么」。本模块把已完成综述的
三个现成产物——研究空白矩阵、抽取阶段的「机制 / 边界 / 开放瓶颈」三元组、
参考文献表——聚合成 3–5 张可追溯的选题构思卡片，供前端「以此选题生成开题
报告」直接复用。

设计约束（与 Issue #85 方案一致）：

- **零迁移**：卡片缓存写进 ``review_report["idea_cards"]``，不新增表/列；
- **强契约**：全部 Pydantic 模型 ``extra="forbid"``，LLM 输出必须逐字段校验；
- **可追溯**：每张卡片至少绑定 1 条合法 ``cited_ref_ids``（``E#`` 全局编号），
  引用越界一律剔除；``locators`` 只保留白名单键（页码 / 章节 / 表号），
  不把模型返回的任意 dict 原样透出；
- **降级优先**：证据矩阵缺失、抽取三元组缺失、旧任务无缓存时都返回可用结果，
  不阻断主流程。
"""

from __future__ import annotations

import json
import re
from collections.abc import Mapping, Sequence
from datetime import UTC, datetime
from typing import Any

from pydantic import BaseModel, ConfigDict, Field, ValidationError

from app.core.logging import get_logger
from app.llm.base import BaseLLM
from app.llm.models import Message, MessageRole

logger = get_logger(__name__)

#: 卡片数量：理想 3–5 张；模型偶尔少给时接受 1–2 张，但一次都不给视为失败。
MAX_CARDS = 5
MIN_CARDS = 1
#: 单张卡片各字段的字符上限（与前端展示宽度匹配）。
MAX_TITLE_CHARS = 80
MAX_PROBLEM_CHARS = 300
MAX_INSIGHT_CHARS = 300
MAX_MECHANISM_CHARS = 400
MAX_VALIDATION_CHARS = 400
MAX_NOVELTY_CHARS = 300
#: 单次 LLM 输入里的参考文献条目上限，避免长综述撑爆输入预算。
MAX_CONTEXT_REFS = 40
#: 送给模型的空白矩阵条目上限。
MAX_CONTEXT_GAPS = 12
#: 送给模型的抽取三元组上限。
MAX_CONTEXT_INSIGHTS = 20
#: 输出 token 上限：思考型模型会把大量 token 花在 reasoning 上，
#: 2200 会在 JSON 中途截断（生产实测 finish_reason=length、content 仅 101 字符）；
#: 8000 可稳定产出 5 张完整卡片（实测 completion_tokens≈3048）。
MAX_OUTPUT_TOKENS = 8000
#: 低温减少字段漂移；卡片要求的是归纳而非发散。
LLM_TEMPERATURE = 0.2
#: LLM 输出不合法时最多尝试次数。
MAX_ATTEMPTS = 2

#: locator 只允许这四个键（与 ``EvidenceLocator`` 契约一致）。
LOCATOR_KEYS: frozenset[str] = frozenset({"page_start", "page_end", "section_title", "table_ref"})

_REF_ID_RE = re.compile(r"^E(\d+)$")
_CARD_ID_RE = re.compile(r"[^A-Za-z0-9_-]+")
_TRIAD_LINE_RE = re.compile(r"^\s*[-*]\s*\[E(\d+)\]\s*(.+?)\s*$")
_INSIGHT_FIELDS = (
    ("有效机制", "effective_mechanism"),
    ("失效条件", "failure_condition"),
    ("开放瓶颈", "open_problem"),
)
_INSIGHT_MAX_CHARS = 200


class IdeaCardLocator(BaseModel):
    """卡片引用的原文定位（白名单字段，其余一律不收）。"""

    model_config = ConfigDict(extra="forbid")

    page_start: int | None = Field(default=None, ge=1)
    page_end: int | None = Field(default=None, ge=1)
    section_title: str | None = Field(default=None, max_length=160)
    table_ref: str | None = Field(default=None, max_length=64)


class IdeaCard(BaseModel):
    """一张可落地、可追溯的选题构思卡片。"""

    model_config = ConfigDict(extra="forbid")

    card_id: str = Field(min_length=1, max_length=64)
    title: str = Field(min_length=1, max_length=MAX_TITLE_CHARS)
    problem: str = Field(min_length=1, max_length=MAX_PROBLEM_CHARS)
    insight: str = Field(min_length=1, max_length=MAX_INSIGHT_CHARS)
    proposed_mechanism: str = Field(min_length=1, max_length=MAX_MECHANISM_CHARS)
    validation_plan: str = Field(min_length=1, max_length=MAX_VALIDATION_CHARS)
    cited_ref_ids: list[str] = Field(min_length=1, max_length=8)
    locators: list[IdeaCardLocator] = Field(default_factory=list, max_length=8)
    novelty_rationale: str = Field(default="", max_length=MAX_NOVELTY_CHARS)


class IdeaCardsResponse(BaseModel):
    """``GET/POST /tasks/{task_id}/idea-cards`` 的响应契约。"""

    model_config = ConfigDict(extra="forbid")

    task_id: str
    cards: list[IdeaCard] = Field(default_factory=list, max_length=MAX_CARDS)
    generated_at: datetime


class IdeaCardGenerationError(RuntimeError):
    """模型输出无法通过校验（调用方转成 400，由用户稍后重试）。"""


def _as_text(value: Any, *, max_chars: int) -> str:
    """把任意模型返回值压成单行字符串并截断。"""
    if value is None:
        return ""
    if isinstance(value, str):
        text = " ".join(value.split())
    else:
        try:
            text = json.dumps(value, ensure_ascii=False)
        except (TypeError, ValueError):
            text = str(value)
        text = " ".join(text.split())
    return text[:max_chars].strip()


def _valid_ref_indexes(bibliography: Sequence[Mapping[str, Any]] | None) -> dict[int, str]:
    """bibliography → ``{index: title}``，只收正整数 index（越界引用据此过滤）。

    历史任务（尤其 E2E 种子数据）的 bibliography 条目可能没有 ``index`` 字段；
    此时按列表顺序补位，保证 ``[E#]`` 与正文展示顺序一致，而不是直接判定无文献。
    """
    refs: dict[int, str] = {}
    for position, entry in enumerate(bibliography or (), start=1):
        if not isinstance(entry, Mapping):
            continue
        index = entry.get("index", position)
        if not isinstance(index, int) or isinstance(index, bool) or index <= 0:
            index = position
        refs.setdefault(index, _as_text(entry.get("title"), max_chars=160))
    return refs


def _normalize_locators(raw: Any) -> list[IdeaCardLocator]:
    """只保留白名单键，且必须至少有一个非空值。"""
    if not isinstance(raw, list):
        return []
    locators: list[IdeaCardLocator] = []
    for item in raw[:8]:
        if not isinstance(item, Mapping):
            continue
        payload: dict[str, Any] = {}
        for key in LOCATOR_KEYS:
            if key not in item:
                continue
            value = item[key]
            if key in {"page_start", "page_end"}:
                if isinstance(value, int) and not isinstance(value, bool) and value >= 1:
                    payload[key] = value
            elif isinstance(value, str) and value.strip():
                payload[key] = value.strip()[: (160 if key == "section_title" else 64)]
        if not payload:
            continue
        try:
            locators.append(IdeaCardLocator(**payload))
        except ValidationError:  # pragma: no cover - 白名单内不可能失败
            continue
    return locators


def _safe_card_id(raw: Any, index: int) -> str:
    """卡片 id：模型给的清洗后可用就用，否则按序生成 ``idea-<n>``。"""
    candidate = _CARD_ID_RE.sub("-", _as_text(raw, max_chars=64)).strip("-")
    return candidate or f"idea-{index}"


def normalize_cards(
    raw_cards: Sequence[Any],
    *,
    valid_refs: Mapping[int, str],
) -> list[IdeaCard]:
    """逐字段校验并过滤卡片；引用越界 / 无合法引用的卡片直接丢弃。

    这是本模块唯一的「模型输出 → 契约对象」入口，单元测试直接覆盖。
    """
    cards: list[IdeaCard] = []
    seen_titles: set[str] = set()
    for position, raw in enumerate(raw_cards):
        if not isinstance(raw, Mapping):
            continue
        title = _as_text(raw.get("title"), max_chars=MAX_TITLE_CHARS)
        problem = _as_text(raw.get("problem"), max_chars=MAX_PROBLEM_CHARS)
        insight = _as_text(raw.get("insight"), max_chars=MAX_INSIGHT_CHARS)
        mechanism = _as_text(raw.get("proposed_mechanism"), max_chars=MAX_MECHANISM_CHARS)
        validation = _as_text(raw.get("validation_plan"), max_chars=MAX_VALIDATION_CHARS)
        if not (title and problem and insight and mechanism and validation):
            continue
        # cited_ref_ids 允许模型写 "E3"、"3"、"[3]"：统一成 E# 后过滤越界。
        refs: list[str] = []
        raw_refs = raw.get("cited_ref_ids")
        for item in raw_refs if isinstance(raw_refs, list) else []:
            match = _REF_ID_RE.match(_as_text(item, max_chars=16))
            if match is None:
                continue
            ref_id = f"E{int(match.group(1))}"
            if int(match.group(1)) in valid_refs and ref_id not in refs:
                refs.append(ref_id)
        if not refs:
            continue
        key = title.casefold()
        if key in seen_titles:
            continue
        seen_titles.add(key)
        cards.append(
            IdeaCard(
                card_id=_safe_card_id(raw.get("card_id"), position + 1),
                title=title,
                problem=problem,
                insight=insight,
                proposed_mechanism=mechanism,
                validation_plan=validation,
                cited_ref_ids=refs[:8],
                locators=_normalize_locators(raw.get("locators")),
                novelty_rationale=_as_text(
                    raw.get("novelty_rationale"), max_chars=MAX_NOVELTY_CHARS
                ),
            )
        )
        if len(cards) >= MAX_CARDS:
            break
    return cards


SYSTEM_PROMPT = """你是科研选题构思助手。基于给定的「研究空白矩阵」「文献抽取三元组」与
「参考文献列表」，提出可落地、可验证、可追溯的研究选题卡片，输出严格 JSON。

要求：
- 输出 3–5 张卡片，每张聚焦一个具体的技术方案，不要泛泛而谈「进一步研究」；
- problem 说明现有方法的具体缺陷；insight 说明从文献中提炼出的关键机制洞察；
  proposed_mechanism 说明拟采用的技术方案；validation_plan 说明如何用实验/评测验证；
  novelty_rationale 说明相较已列文献的新颖性来源；
- cited_ref_ids 只能使用用户提供的参考文献编号（形如 "E3"），每张卡至少 1 条，
  严禁编造不存在的编号或文献；
- locators 可选，只允许 page_start/page_end/section_title/table_ref 四个键；
- 只输出 JSON，不要 Markdown 代码块，不要解释。结构：
{"cards": [{"card_id": "idea-1", "title": "...", "problem": "...", "insight": "...",
 "proposed_mechanism": "...", "validation_plan": "...", "cited_ref_ids": ["E1"],
 "locators": [{"page_start": 3}], "novelty_rationale": "..."}]}"""


def _build_user_prompt(
    *,
    task_id: str,
    topic: str,
    refs: Mapping[int, str],
    gaps: Sequence[Mapping[str, Any]],
    insights: Sequence[Mapping[str, Any]],
) -> str:
    """把空白矩阵 / 三元组 / 文献表压成一段可读的上下文。"""
    lines: list[str] = [f"综述任务编号：{task_id}"]
    if topic:
        lines.append(f"综述主题：{topic}")
    ref_lines = [f"- E{index}：{title or '（无标题）'}" for index, title in refs.items()]
    lines.append("参考文献列表（只能引用这些编号）：")
    lines.extend(ref_lines or ["- （无可用参考文献，请直接返回空 cards 数组）"])
    gap_lines: list[str] = []
    for gap in gaps[:MAX_CONTEXT_GAPS]:
        summary = _as_text(gap.get("summary"), max_chars=200)
        question = _as_text(gap.get("question"), max_chars=200)
        bucket = _as_text(gap.get("bucket"), max_chars=32)
        if not (summary or question):
            continue
        gap_lines.append(f"- [{bucket or 'gap'}] {question or summary}：{summary}")
    if gap_lines:
        lines.append("研究空白 / 弱证据区：")
        lines.extend(gap_lines)
    insight_lines: list[str] = []
    for item in insights[:MAX_CONTEXT_INSIGHTS]:
        ref_index = item.get("ref_index")
        prefix = f"E{ref_index}" if isinstance(ref_index, int) and ref_index > 0 else "（未映射）"
        mechanism = _as_text(item.get("effective_mechanism"), max_chars=160)
        failure = _as_text(item.get("failure_condition"), max_chars=160)
        problem = _as_text(item.get("open_problem"), max_chars=160)
        if not (mechanism or failure or problem):
            continue
        insight_lines.append(
            f"- {prefix}：有效机制={mechanism}；失效条件={failure}；开放瓶颈={problem}"
        )
    if insight_lines:
        lines.append("抽取阶段机制三元组：")
        lines.extend(insight_lines)
    return "\n".join(lines)


def _extract_json_object(raw: str) -> dict[str, Any] | None:
    """宽松解析：容忍围栏与前后废话，但顶层必须是 JSON 对象。"""
    text = (raw or "").strip()
    start = text.find("{")
    end = text.rfind("}")
    if start < 0 or end <= start:
        return None
    try:
        parsed = json.loads(text[start : end + 1])
    except json.JSONDecodeError:
        return None
    return parsed if isinstance(parsed, dict) else None


def collect_context(
    *,
    review_report: Mapping[str, Any],
    bibliography: Sequence[Mapping[str, Any]],
) -> tuple[dict[int, str], list[dict[str, Any]], list[dict[str, Any]]]:
    """从报告里取出三份材料：文献表、空白矩阵条目、抽取三元组。

    旧任务没有 ``evidence_matrix`` / ``extract_insights`` 时返回空列表，
    由调用方决定「降级生成」还是直接报错。
    """
    refs = _valid_ref_indexes(bibliography)
    gaps: list[dict[str, Any]] = []
    matrix = review_report.get("evidence_matrix")
    if isinstance(matrix, Mapping):
        questions = matrix.get("questions")
        question_list = [str(item) for item in questions] if isinstance(questions, list) else []
        cells = matrix.get("cells")
        for cell in cells if isinstance(cells, list) else []:
            if not isinstance(cell, Mapping):
                continue
            bucket = str(cell.get("bucket") or "")
            if bucket not in {"gap", "weak_or_caveat"}:
                continue
            raw_index = cell.get("question_index")
            question = ""
            if isinstance(raw_index, int) and 0 <= raw_index < len(question_list):
                question = question_list[raw_index]
            gaps.append(
                {
                    "bucket": bucket,
                    "question": question,
                    "summary": str(cell.get("summary") or ""),
                }
            )
    stats = review_report.get("stats")
    insights: list[dict[str, Any]] = []
    if isinstance(stats, Mapping):
        raw_insights = stats.get("extract_insights")
        if isinstance(raw_insights, list):
            insights = [dict(item) for item in raw_insights if isinstance(item, Mapping)]
    return refs, gaps, insights


async def build_idea_cards(
    *,
    task_id: str,
    topic: str,
    review_report: Mapping[str, Any],
    bibliography: Sequence[Mapping[str, Any]],
    llm: BaseLLM,
) -> IdeaCardsResponse:
    """调用一次（失败重试一次）LLM 生成卡片；无可用参考文献时抛错。"""
    refs, gaps, insights = collect_context(review_report=review_report, bibliography=bibliography)
    if not refs:
        raise IdeaCardGenerationError("该任务没有可追溯的参考文献，无法生成选题构思卡片")
    user_prompt = _build_user_prompt(
        task_id=task_id, topic=topic, refs=refs, gaps=gaps, insights=insights
    )
    messages = [
        Message(role=MessageRole.SYSTEM, content=SYSTEM_PROMPT),
        Message(role=MessageRole.USER, content=user_prompt),
    ]
    last_error = "模型输出无法通过校验"
    for attempt in range(1, MAX_ATTEMPTS + 1):
        response = await llm.chat(
            messages,
            temperature=LLM_TEMPERATURE,
            max_tokens=MAX_OUTPUT_TOKENS,
        )
        raw = str(getattr(response, "content", "") or "")
        parsed = _extract_json_object(raw)
        raw_cards = parsed.get("cards") if parsed is not None else None
        if isinstance(raw_cards, list):
            cards = normalize_cards(raw_cards, valid_refs=refs)
            if len(cards) >= MIN_CARDS:
                return IdeaCardsResponse(
                    task_id=task_id,
                    cards=cards,
                    generated_at=datetime.now(UTC),
                )
            last_error = "模型未产出至少一张引用合法的卡片"
        logger.warning(
            "idea_cards_invalid_output",
            task_id=task_id,
            attempt=attempt,
            output_chars=len(raw),
        )
    raise IdeaCardGenerationError(last_error)


def parse_extract_insights(
    results: Sequence[Any],
    local_to_global: Mapping[tuple[str, int], int],
    bibliography_remap: Mapping[int, int] | None = None,
) -> list[dict[str, Any]]:
    """从 extract 节点正文里解析「机制 / 边界 / 开放瓶颈」三元组。

    reviewer 在生成复盘报告时调用，结果写进 ``stats["extract_insights"]``：

        [{"ref_index": 3, "effective_mechanism": "...",
          "failure_condition": "...", "open_problem": "..."}]

    ``ref_index`` 为最终 bibliography 的全局编号（无法映射时为 ``None``）。
    解析是纯函数、绝不抛异常；格式不符的行直接跳过（向后兼容旧提示词）。
    """
    remap = bibliography_remap or {}
    insights: list[dict[str, Any]] = []
    seen: set[tuple[Any, str]] = set()
    for result in results:
        node_type = _result_field(result, "node_type")
        if str(node_type or "") != "extract":
            continue
        node_id = str(_result_field(result, "node_id") or "")
        content = str(_result_field(result, "content") or "")
        for line in content.splitlines():
            parsed = _parse_triad_line(line)
            if parsed is None:
                continue
            local_index, triad = parsed
            global_index = local_to_global.get((node_id, local_index))
            if global_index is not None:
                global_index = remap.get(global_index, global_index)
            key = (global_index, triad["effective_mechanism"])
            if key in seen:
                continue
            seen.add(key)
            insights.append({"ref_index": global_index, **triad})
            if len(insights) >= 40:
                return insights
    return insights


def _result_field(result: Any, name: str) -> Any:
    """兼容 ExecutionResult 对象与 dict 两种形态（单测里用 dict 更轻）。"""
    if isinstance(result, Mapping):
        return result.get(name)
    return getattr(result, name, None)


def _parse_triad_line(line: str) -> tuple[int, dict[str, str]] | None:
    """解析形如 ``- [E1] 有效机制：…；失效条件：…；开放瓶颈：…`` 的行。"""
    match = _TRIAD_LINE_RE.match(line)
    if match is None:
        return None
    local_index = int(match.group(1))
    rest = match.group(2)
    segments = re.split(r"[；;]", rest)
    values: dict[str, str] = {}
    for segment in segments:
        segment = segment.strip()
        for label, field in _INSIGHT_FIELDS:
            if segment.startswith(label):
                value = segment[len(label) :].lstrip("：: ").strip()
                if value:
                    values[field] = value[:_INSIGHT_MAX_CHARS]
                break
    if not values:
        return None
    return local_index, {
        "effective_mechanism": values.get("effective_mechanism", ""),
        "failure_condition": values.get("failure_condition", ""),
        "open_problem": values.get("open_problem", ""),
    }
