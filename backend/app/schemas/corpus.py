"""语料锁定（人工收集文献）HTTP 契约（2026-11-30 语料锁定计划 §3.2）。

设计要点：
- **条目是用户录入的元数据**，不是检索结果；缺 URL/DOI 的条目允许存在，
  但真正进入证据池时由 ``LockedCorpusSource`` 跳过并记 warning（绝不编造）；
- 条目状态三态：``pending_pdf``（只有题录）/ ``fulltext_ready``（已配对全文）/
  ``abstract_only``（用户显式接受仅摘要，证据强度较低）；
- 请求模型全部 ``extra="forbid"``，与任务契约同一风格：拼写错误直接 422，
  而不是被静默忽略后让用户以为生效了。
"""

from __future__ import annotations

from typing import Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field

#: 语料条目状态：待补全文 / 全文就绪 / 仅摘要（用户显式接受）
CorpusItemStatus = Literal["pending_pdf", "fulltext_ready", "abstract_only"]

__all__ = [
    "CorpusAddRequest",
    "CorpusConfirmRequest",
    "CorpusItem",
    "CorpusItemIn",
    "CorpusItemStatus",
    "CorpusListOut",
    "CorpusMatchDocsRequest",
    "CorpusMatchResultOut",
]


class CorpusItemIn(BaseModel):
    """用户录入的一条语料题录（仅元数据，不含正文）。"""

    model_config = ConfigDict(extra="forbid")

    title: str = Field(min_length=1, max_length=500, description="题名（必填）")
    authors: list[str] = Field(default_factory=list, max_length=20, description="作者列表")
    year: int | None = Field(default=None, ge=1900, le=2100, description="出版年份")
    journal: str | None = Field(default=None, max_length=200, description="期刊/会议名")
    doi: str | None = Field(default=None, max_length=200, description="DOI（可带 URL 前缀）")
    url: str | None = Field(default=None, max_length=1024, description="可访问链接")
    abstract: str | None = Field(default=None, max_length=4000, description="摘要（仅摘要证据用）")


class CorpusItem(CorpusItemIn):
    """服务端持久化的语料条目（条目 ID + 配对状态 + 绑定文档）。"""

    item_id: str = Field(min_length=1, max_length=64, description="服务端生成的条目 ID")
    status: CorpusItemStatus = Field(default="pending_pdf", description="条目配对状态")
    doc_id: str | None = Field(default=None, description="已配对的知识库文档 ID")
    doc_title: str | None = Field(default=None, description="已配对文档标题（展示用快照）")


class CorpusAddRequest(BaseModel):
    """追加语料条目（按归一化题名/DOI 幂等去重，重复条目静默跳过）。"""

    model_config = ConfigDict(extra="forbid")

    items: list[CorpusItemIn] = Field(min_length=1, max_length=100)


class CorpusMatchDocsRequest(BaseModel):
    """把已上传的知识库文档与语料条目配对。

    ``manual_bindings`` 优先级最高（item_id → document_id），其余条目按
    DOI → 题名 → 文件名相似度自动配对。
    """

    model_config = ConfigDict(extra="forbid")

    document_ids: list[UUID] = Field(min_length=1, max_length=50)
    manual_bindings: dict[str, UUID] = Field(default_factory=dict)


class CorpusConfirmRequest(BaseModel):
    """确认锁定语料并启动规划。"""

    model_config = ConfigDict(extra="forbid")

    allow_abstract_only_ids: list[str] = Field(
        default_factory=list, description="允许以「仅摘要」状态进入锁定的条目 ID"
    )
    remove_item_ids: list[str] = Field(default_factory=list, description="确认前剔除的条目 ID")


class CorpusListOut(BaseModel):
    """语料清单（含分状态计数与建议检索词，前端不用自己再统计）。

    ``search_terms`` 取创建任务时用户/意图服务给出的关键词（``config["keywords"]``），
    是「去知网/维普检索」的真实依据；**不是任务标题** —— 标题是完整研究主题，
    直接粘到知网检索框会得到完全不相关的结果。
    """

    items: list[CorpusItem] = Field(default_factory=list)
    total: int = 0
    pending_pdf: int = 0
    fulltext_ready: int = 0
    abstract_only: int = 0
    search_terms: list[str] = Field(
        default_factory=list,
        description="建议的知网/维普检索词（来自创建任务时的关键词，保持原顺序去重）",
    )
    search_queries: list[str] = Field(
        default_factory=list,
        description="分面检索式（来自创建任务时的 AI 分面，如 'agent orchestration' 等，最多 5 条）",
    )


class CorpusMatchResultOut(BaseModel):
    """配对结果：已配对条目 + 本次传入但未配上的文档 ID。"""

    matched: list[CorpusItem] = Field(default_factory=list)
    unmatched_document_ids: list[UUID] = Field(default_factory=list)
