"""文献工具的结构化契约（Plan 3 Task 1）。

严格模型（`extra="forbid"`）：上游 Atom 字段与离线清单都必须先通过 schema 校验，
不允许把未知字段静默带入后续证据链。
"""

from __future__ import annotations

from datetime import UTC, date, datetime
from enum import StrEnum
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, HttpUrl, field_validator

#: 单次检索允许请求的最大结果数。
#:
#: 为什么需要这个常量：`LiteratureSearch.max_results` 的上限是 `le=50`，但**检索节点
#: 的参数由 LLM 规划自由生成**，它会写 60/100（用户说"找 60 篇"时很自然）。
#: 过去这类值直接触发 pydantic 校验错 → 节点重试 4 次（换策略也改不了这个数字）
#: → 转 `waiting_human`，用户在界面上只看到"任务卡住"。
#: 调用方（`literature_review._execute_search`）必须用它把 LLM 给的值**夹紧**。
MAX_SEARCH_RESULTS = 50

#: 检索条数的下限（0/负数夹到 1）。
MIN_SEARCH_RESULTS = 1


class LiteratureSearch(BaseModel):
    """arXiv 检索请求。"""

    model_config = ConfigDict(extra="forbid")

    query: str = Field(min_length=2, max_length=300)
    max_results: int = Field(default=10, ge=MIN_SEARCH_RESULTS, le=MAX_SEARCH_RESULTS)
    date_from: date | None = None
    date_to: date | None = None
    #: 「只要窗口内的新文献」模式（增量刷新用）。
    #:
    #: 打开后检索式**限定在 [date_from, date_to] 内**，仍按相关度排序：
    #: 只按时间倒序取最新，会把「最近上传但完全不相关」的论文当成新证据
    #: （实测：RAG 评估主题刷新出洪水救援、共聚焦显微镜的论文）。
    fresh_only: bool = False


class LiteratureRecord(BaseModel):
    """归一化后的文献记录（arXiv 或离线清单）。"""

    model_config = ConfigDict(extra="forbid")

    source_id: str = Field(min_length=1, max_length=64)
    title: str = Field(min_length=1, max_length=500)
    authors: list[str] = Field(default_factory=list)
    abstract: str = ""
    published_at: datetime
    source_url: HttpUrl
    pdf_url: HttpUrl
    categories: list[str] = Field(default_factory=list)
    #: 被引次数（OpenAlex 提供；其它源自知为 None，不臆造 0）。
    #:
    #: 自适应检索的质量分级用它判断「是否被同行引用」；缺省 None 表示
    #: 来源没有提供该指标，打分侧按「不参与引用加权」处理。
    cited_by_count: int | None = Field(default=None, ge=0)
    #: 撤稿标记（OpenAlex 提供；None 表示来源未知）。
    #:
    #: 注意：None 不等于「未撤稿」——只能确认「没拿到撤稿信息」，
    #: 自适应检索不得把 None 当作安全信号，也不会据此淘汰文献。
    is_retracted: bool | None = None

    @field_validator("published_at")
    @classmethod
    def _to_utc(cls, value: datetime) -> datetime:
        """统一为 UTC：naive 时间按 UTC 解释，带时区的时间转换为 UTC。"""
        if value.tzinfo is None:
            return value.replace(tzinfo=UTC)
        return value.astimezone(UTC)


class Artifact(BaseModel):
    """服务端生成的导出产物元数据（Plan 3 Task 5）。

    `artifact_id` 由服务端 uuid4 生成，客户端只能用它做查找；
    真实路径固定为 `<artifact_root>/<user_id>/<task_id>/<artifact_id><suffix>`。
    """

    model_config = ConfigDict(extra="forbid")

    artifact_id: str = Field(pattern=r"^[0-9a-f]{32}$")
    kind: Literal["markdown", "docx"]
    filename: str = Field(min_length=1, max_length=128)
    download_name: str = Field(min_length=1, max_length=200)
    size: int = Field(ge=0)
    sha256: str = Field(pattern=r"^[0-9a-f]{64}$")
    created_at: datetime


# ===== 引用真实性校验契约（Issue #3，Lead 冻结：实现方不得改字段名/语义）=====

#: 来源质量标记（Issue #31）：只允许这三种取值，避免前端与导出侧各造一套词表。
QualityFlag = Literal["retracted", "preprint", "low_citation"]

#: 来源类型：同行评审 / 预印本 / 其他（无法判定时一律 other，不猜）。
SourceType = Literal["peer_reviewed", "preprint", "other"]


class MetadataRecord(BaseModel):
    """外部元数据源（CrossRef / OpenAlex）归一化后的单条文献元数据。

    只取元数据，不取全文（版权约束）。
    """

    model_config = ConfigDict(extra="forbid")

    source: Literal["crossref", "openalex"]
    doi: str | None = None
    """归一化 DOI：小写、去掉 `https://doi.org/` 前缀；无 DOI 时为 None。"""

    title: str = Field(min_length=1, max_length=1000)
    authors: list[str] = Field(default_factory=list)
    """作者姓名原样保留（如 `"Zhang, Wei"` 或 `"Wei Zhang"`），比对时再归一化。"""

    year: int | None = Field(default=None, ge=1000, le=2999)
    container_title: str | None = None
    """期刊 / 会议 / 预印本平台名。"""

    cited_by_count: int | None = Field(default=None, ge=0)
    is_open_access: bool | None = None
    is_retracted: bool | None = None
    """撤稿标记：True=明确撤稿，False=未标记撤稿，None=未知。"""
    retraction_reason: str | None = None
    """撤稿原因（来源给出时才有，如 CrossRef 的更新说明）。"""
    retraction_notice_doi: str | None = None
    """撤稿声明自身的 DOI（用于把用户引到声明原文）。"""
    source_type: SourceType = "other"
    """来源类型：同行评审 / 预印本 / 其他；无法判定时保持 other，不猜。"""
    quality_flags: list[QualityFlag] = Field(default_factory=list)
    """来源质量标记（Issue #31）：由核验层统一计算，适配器一般不填。"""
    source_url: HttpUrl | None = None


class ReferenceCandidate(BaseModel):
    """待核验的本地参考文献（来自检索节点 artifacts 或 bibliography 条目）。"""

    model_config = ConfigDict(extra="forbid")

    key: str = Field(min_length=1, max_length=200)
    """稳定标识：有 DOI 用归一化 DOI，否则用标题归一化值（由调用方构造）。"""

    title: str = Field(min_length=1, max_length=500)
    authors: list[str] = Field(default_factory=list)
    year: int | None = Field(default=None, ge=1000, le=2999)
    doi: str | None = None
    source_url: str | None = None


class ReferenceVerdict(StrEnum):
    """核验结论五态：四种判定态 + 一类「中文源」跳过态。

    ``CN_SOURCE_UNVERIFIED`` 与 ``NOT_FOUND`` 有本质区别：中文题录/万方详情页
    本就不在 CrossRef/OpenAlex 的覆盖范围内，查不到不代表文献不存在，因此
    直接跳过外部核验、也不参与「拦截未核验引用」。
    """

    VERIFIED = "verified"
    """DOI/标题可解析，且标题/作者/年份与外部元数据吻合。"""

    METADATA_MISMATCH = "metadata_mismatch"
    """文献存在，但标题相似度不足、作者或年份偏差超阈值。"""

    NOT_FOUND = "not_found"
    """DOI 不存在（或无效），且标题检索在外部源无命中。"""

    UNVERIFIED = "unverified"
    """外部源超时/限流/不可用导致无法判定：不得据此判失败或阻塞任务。"""

    CN_SOURCE_UNVERIFIED = "cn_source_unverified"
    """中文源（万方详情页 / 中文题录）：不属于外部 DOI 核验的适用范围，跳过核验。"""


class ReferenceVerification(BaseModel):
    """单条参考文献的核验结论（Issue #3 的核心输出契约）。"""

    model_config = ConfigDict(extra="forbid")

    reference_key: str = Field(min_length=1, max_length=200)
    title: str = Field(min_length=1, max_length=500)
    verdict: ReferenceVerdict
    reason: str = ""
    """人类可读判定理由（进入校验报告 feedback 与导出报告）。"""

    similarity: float = Field(default=0.0, ge=0.0, le=1.0)
    is_retracted: bool | None = None
    """与四态核验正交的撤稿状态；True/False/None 分别对应已撤稿/未标记/未知。"""
    quality_flags: list[QualityFlag] = Field(default_factory=list)
    """来源质量标记：retracted / preprint / low_citation（可能同时存在多个）。"""
    source_type: SourceType = "other"
    cited_by_count: int | None = Field(default=None, ge=0)
    retraction_reason: str | None = None
    retraction_notice_doi: str | None = None
    matched: MetadataRecord | None = None
    cached: bool = False
    """是否来自核验缓存（缓存命中不得再次外呼）。"""


class ReferenceVerificationSummary(BaseModel):
    """核验统计汇总：供校验报告与导出报告展示。"""

    model_config = ConfigDict(extra="forbid")

    total: int = Field(default=0, ge=0)
    verified: int = Field(default=0, ge=0)
    metadata_mismatch: int = Field(default=0, ge=0)
    not_found: int = Field(default=0, ge=0)
    unverified: int = Field(default=0, ge=0)
    cn_source_unverified: int = Field(default=0, ge=0)
    """中文源（万方详情页 / 中文题录）跳过外部核验的条数（Issue #67）。"""
    cached_hits: int = Field(default=0, ge=0)
    dropped: int = Field(default=0, ge=0)
    """因「拦截未核验引用」开关被剔出参考文献列表的条数。"""

    retracted: int = Field(default=0, ge=0)
    """命中来源质量标记的条数（Issue #31；三项互不排斥，可能重叠）。"""
    preprint: int = Field(default=0, ge=0)
    low_citation: int = Field(default=0, ge=0)

    intercepted: bool = False
    """拦截开关是否生效。"""
