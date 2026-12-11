"""账号设置 HTTP Schema（Issue #170：自助注销）。

契约要点：

- ``extra="forbid"``：字段集合即契约，拼写错误不被静默忽略；
- 注销请求必须同时提交 ``confirm_username``（与当前用户名完全一致）；
- ``password`` 是可选加强项：提供且账号有密码时必须正确；验证码/免密账号可只提交用户名。
"""

from __future__ import annotations

from pydantic import BaseModel, ConfigDict, Field

__all__ = ["AccountDeleteRequest", "AccountDeletionOut"]


class AccountDeleteRequest(BaseModel):
    """注销请求：用户名强制二次确认 + 可选的密码加强确认。"""

    model_config = ConfigDict(extra="forbid")

    confirm_username: str = Field(
        min_length=1,
        max_length=64,
        description="输入当前用户名以确认注销（必须完全一致）",
    )
    password: str | None = Field(
        default=None,
        max_length=128,
        description="当前账号密码（可选加强项；提供时必须正确）",
    )


class AccountDeletionOut(BaseModel):
    """注销结果：回显清理统计，便于用户与验收核对。"""

    model_config = ConfigDict(extra="forbid")

    message: str
    deleted_documents: int = Field(description="删除的知识库文档数")
    deleted_files: int = Field(description="删除的本地文件数")
    deleted_bytes: int = Field(description="删除的本地文件总字节数")
    removed_vectors: int = Field(description="删除的向量分块数")
