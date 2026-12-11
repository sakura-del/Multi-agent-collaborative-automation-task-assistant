"""只读分享链接的请求/响应契约（Issue #172）。"""

from __future__ import annotations

from datetime import datetime
from typing import Any

from pydantic import BaseModel, ConfigDict, Field


class ShareLinkCreateRequest(BaseModel):
    """创建分享链接时的可选配置。"""

    model_config = ConfigDict(extra="forbid")

    #: 有效期（天）；缺省永不过期。上限一年，防止"一次性链接"变永久公开。
    expires_days: int | None = Field(default=None, ge=1, le=365)


class ShareLinkOut(BaseModel):
    """创建分享链接的响应：明文 token 只在此刻返回一次（库里只存哈希）。"""

    model_config = ConfigDict(extra="forbid")

    token: str
    #: 前端路由路径；由前端拼 `window.location.origin` 得到完整可复制链接
    share_path: str
    expires_at: datetime | None = None


class SharedReferenceOut(BaseModel):
    """公开快照里的参考文献条目（只暴露可公开的学术元数据）。"""

    model_config = ConfigDict(extra="forbid")

    index: int | None = None
    title: str = ""
    authors: list[str] = Field(default_factory=list)
    year: int | None = None
    venue: str | None = None
    doi: str | None = None
    url: str | None = None


class SharedClaimOut(BaseModel):
    """公开快照里的句级核验结果（不暴露内部任务/用户标识）。"""

    model_config = ConfigDict(extra="forbid")

    sentence_text: str = ""
    verdict: str = ""
    confidence: float | None = None
    rationale: str = ""
    cited_ref_ids: list[str] = Field(default_factory=list)
    locator: dict[str, object] | None = None


class SharedTaskOut(BaseModel):
    """公开只读快照：不返回用户 ID、内部状态、配额等私有信息。"""

    model_config = ConfigDict(extra="forbid")

    token: str
    title: str
    status: str
    created_at: datetime | None = None
    updated_at: datetime | None = None
    expires_at: datetime | None = None
    #: 最终综述正文（Markdown）；任务未完成时为空串
    final_output: str = ""
    references: list[SharedReferenceOut] = Field(default_factory=list)
    #: 句级核验（分享页「句级证据」抽屉）；review_report 缺失时为空
    claims: list[SharedClaimOut] = Field(default_factory=list)
    claim_stats: dict[str, int] = Field(default_factory=dict)
    #: PRISMA 筛选计数（任务有筛选数据时由服务端填充，缺失为 None）
    prisma: dict[str, Any] | None = None


class SharedTaskMetaOut(BaseModel):
    """活跃分享链接的元信息（所有者在任务详情页查看）。"""

    model_config = ConfigDict(extra="forbid")

    exists: bool
    expires_at: datetime | None = None
    created_at: datetime | None = None
    view_count: int = 0
