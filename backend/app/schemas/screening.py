"""筛选工作台 HTTP 契约（Phase 2 · PRISMA）。

约定与既有端点一致：`extra="forbid"`（多余字段直接 422，避免前端拼错字段被静默忽略），
枚举字段用真实枚举类型（Pydantic 自动校验，OpenAPI 里也能看到合法取值）。
"""

from __future__ import annotations

import uuid
from datetime import datetime
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field

from app.db.models.screening import DecisionStage, ScreeningVerdict

#: 命中数必须非负：负数会让 PRISMA 流程图的数字自相矛盾。
_NonNegativeInt = Annotated[int, Field(ge=0)]


class LiteratureRecordIn(BaseModel):
    """检索结果（客户端提交的最小字段集）。

    `doi` **必须**保留并参与落库——DOI 是跨源去重的最高优先级键。
    本类不暴露 `source_url`/`pdf_url`：上层来源的 URL 形式各异，
    对外契约只收「标识 + 内容」，URL 由适配层按来源规范生成。
    """

    model_config = ConfigDict(extra="forbid")

    source_id: str = Field(min_length=1, max_length=64)
    title: str = Field(min_length=1, max_length=500)
    authors: list[str] = Field(default_factory=list, max_length=50)
    abstract: str = Field(default="", max_length=20_000)
    doi: str | None = Field(default=None, max_length=256)


class SearchLogCreate(BaseModel):
    """记录一次检索。

    `sources` 是本次检索的库；`hits_by_source` 是**去重前**各库命中数
    （PRISMA「识别」阶段依据）。`hits_total` 可显式给出——上游分页/限流
    只回传部分样本时，识别数字不能退化成样本条数。
    """

    model_config = ConfigDict(extra="forbid")

    task_id: uuid.UUID
    query: str = Field(min_length=2, max_length=2000)
    sources: list[str] = Field(min_length=1, max_length=10)
    hits_by_source: dict[str, _NonNegativeInt] = Field(default_factory=dict)
    hits_total: _NonNegativeInt | None = None
    records: list[LiteratureRecordIn] = Field(default_factory=list, max_length=500)


class SearchLogOut(BaseModel):
    model_config = ConfigDict(extra="forbid")

    search_log_id: uuid.UUID
    task_id: uuid.UUID
    query: str
    sources: list[str]
    hits_total: int
    hits_by_source: dict[str, int] = Field(default_factory=dict)
    hits_deduped: int
    executed_at: datetime


class ScreeningRecordOut(BaseModel):
    model_config = ConfigDict(extra="forbid")

    record_id: uuid.UUID
    source: str
    source_id: str
    title: str
    authors: list[str]
    abstract: str
    doi: str | None = None
    fulltext_status: str
    current_stage: str
    #: 当前筛选者在该阶段的**最新结论**（`None` 表示还没筛过）。
    #: 前端据此隐藏「已排除」记录的决策按钮——排除是终态，
    #: 再点只会拿到 400，不如不显示。
    current_verdict: str | None = None
    #: 当前筛选者给出的排除理由（便于筛选者回顾自己为何排除）。
    current_exclusion_reason: str | None = None


class ScreeningRecordListOut(BaseModel):
    model_config = ConfigDict(extra="forbid")

    items: list[ScreeningRecordOut] = Field(default_factory=list)


class DecisionCreate(BaseModel):
    """追加一条筛选决策。

    `stage`/`verdict` 用枚举：非法取值由 Pydantic 直接转 422，
    不必在端点里手写字符串正则。
    """

    model_config = ConfigDict(extra="forbid")

    stage: DecisionStage
    verdict: ScreeningVerdict
    exclusion_reason: str | None = Field(default=None, max_length=256)
    note: str = Field(default="", max_length=2000)


class DecisionOut(BaseModel):
    model_config = ConfigDict(extra="forbid")

    record_id: uuid.UUID
    current_stage: str


class UndoDecisionOut(BaseModel):
    """撤回最新筛选决策后的记录最新状态快照。"""

    model_config = ConfigDict(extra="forbid")

    record_id: uuid.UUID
    current_stage: str
    current_verdict: str | None = None
    current_exclusion_reason: str | None = None


class ScreeningPriorityItemOut(BaseModel):
    """一条推荐排序结果。

    只暴露 `rank`（1 起），**不暴露模型概率**：概率不是可解释证据，
    展示它会让筛选者以为系统在做判断，而本功能只排顺序、不自动决策。
    """

    model_config = ConfigDict(extra="forbid")

    record_id: uuid.UUID
    rank: int = Field(ge=1)


class ScreeningPriorityLabelsOut(BaseModel):
    """训练标签计数（任务全员口径），供前端解释「为什么排不出来」。"""

    model_config = ConfigDict(extra="forbid")

    positive: int = Field(ge=0)
    negative: int = Field(ge=0)
    ignored: int = Field(ge=0)


class ScreeningPriorityOut(BaseModel):
    """主动排序结果（只读）：排序状态、算法版本与有序记录 id。

    `status` 是枚举而非布尔：`insufficient_labels`（冷启动）与
    `no_candidates`（没有未筛记录）对用户是两种不同的下一步指引。
    """

    model_config = ConfigDict(extra="forbid")

    status: Literal["ready", "insufficient_labels", "no_candidates"]
    algorithm: str
    stage: str
    items: list[ScreeningPriorityItemOut] = Field(default_factory=list)
    labels: ScreeningPriorityLabelsOut
    candidates: int = Field(ge=0)
    message: str


class PrismaOut(BaseModel):
    """PRISMA 2020 计数 + 可直接进论文的渲染结果（Markdown / Mermaid）。"""

    model_config = ConfigDict(extra="forbid")

    identified_by_source: dict[str, int] = Field(default_factory=dict)
    identified_total: int
    duplicates_removed: int
    records_screened: int
    title_abstract: dict[str, int] = Field(default_factory=dict)
    fulltext: dict[str, int] = Field(default_factory=dict)
    included: int
    exclusion_reasons: dict[str, int] = Field(default_factory=dict)
    corpus_locked: bool = False
    corpus_locked_total: int = 0
    markdown: str
    mermaid: str
