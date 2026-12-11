"""账号设置 HTTP Schema（Issue #170：自助注销）。

契约要点：

- ``extra="forbid"``：字段集合即契约，拼写错误不被静默忽略；
- 注销请求必须同时提交 ``confirm_username``（与当前用户名完全一致）；
- 设置了密码的账号还必须提交正确 ``password``（OAuth/免密账号无密码，仅用户名确认）。
"""

from __future__ import annotations

from pydantic import BaseModel, ConfigDict, Field

__all__ = ["AccountDeleteRequest", "AccountDeletionOut"]


class AccountDeleteRequest(BaseModel):
    """注销请求：用户名二次确认 + 有密码账号的密码复核。"""

    model_config = ConfigDict(extra="forbid")

    confirm_username: str = Field(
        min_length=1,
        max_length=64,
        description="输入当前用户名以确认注销（必须完全一致）",
    )
    password: str | None = Field(
        default=None,
        max_length=128,
        description="当前账号密码；账号设置过密码时必填",
    )


class AccountDeletionOut(BaseModel):
    """注销结果：回显清理统计，便于用户与验收核对。"""

    model_config = ConfigDict(extra="forbid")

    message: str
    deleted_documents: int = Field(description="删除的知识库文档数")
    deleted_files: int = Field(description="删除的本地文件数")
    deleted_bytes: int = Field(description="删除的本地文件总字节数")
    removed_vectors: int = Field(description="删除的向量分块数")
