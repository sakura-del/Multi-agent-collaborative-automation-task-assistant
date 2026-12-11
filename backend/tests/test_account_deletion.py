"""账号自助注销契约测试（Issue #170）。

覆盖：

- 正常注销：业务行（任务/知识库/分块）随外键级联删除，上传/产物文件整目录删除，
  审计记录保留但 actor 置空；
- 二次确认：用户名不符 / 密码错误（可选加强项提供时不符）→ 422 且**零副作用**；
- 无密码账号（OAuth/免密）：仅用户名确认即可注销；
- 注销后原 access_token 立即失效（下一次请求 401）；
- 服务层：向量/对象存储/索引清理被调用（fake 依赖），计数正确。

铁律：零真实 PostgreSQL / SMTP；临时文件 SQLite + 显式 ``PRAGMA foreign_keys=ON``
（SQLite 默认不级联，不开这个 PRAGMA 测试会「假绿」）。
"""

from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator, Iterator
from dataclasses import dataclass
from pathlib import Path
from typing import Any
from uuid import UUID

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import text
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

import app.db.models  # noqa: F401  确保全部 ORM 注册到 Base.metadata
from app.core.config import settings
from app.core.security import create_access_token
from app.db.base import Base
from app.db.models.knowledge import DocChunk, KnowledgeDoc
from app.db.models.task import Task
from app.db.models.user import User
from app.db.session import get_db
from app.services.account_deletion import delete_user_account

API = "/api/v1/auth"
ACCOUNT_API = "/api/v1/account"
USERNAME = "deleter"
EMAIL = "deleter@example.com"
PASSWORD = "password123"


@dataclass
class Env:
    client: TestClient
    session_factory: async_sessionmaker[Any]
    app: FastAPI
    upload_root: Path
    artifact_root: Path


@pytest.fixture
def env(tmp_path: Path) -> Iterator[Env]:
    """真实应用（create_app）+ 临时 SQLite（每连接开 FK 级联）+ 临时存储根。"""
    from app.main import create_app

    engine = create_async_engine(
        f"sqlite+aiosqlite:///{(tmp_path / 'account.db').as_posix()}",
        connect_args={"timeout": 10},
    )
    session_factory = async_sessionmaker(engine, expire_on_commit=False)
    # 建表放在独立短命引擎里先做完：避免首个请求前直接写库时「no such table」，
    # 也避免跨事件循环复用 aiosqlite 连接。
    init_engine = create_async_engine(
        f"sqlite+aiosqlite:///{(tmp_path / 'account.db').as_posix()}",
        connect_args={"timeout": 10},
    )

    async def _create_schema() -> None:
        async with init_engine.begin() as connection:
            await connection.run_sync(Base.metadata.create_all)
        await init_engine.dispose()

    asyncio.run(_create_schema())

    async def override_get_db() -> AsyncIterator[Any]:
        async with session_factory() as session:
            # 关键：SQLite 外键默认关闭，不开启则 user 删除不会级联
            await session.execute(text("PRAGMA foreign_keys=ON"))
            yield session

    upload_root = tmp_path / "uploads"
    artifact_root = tmp_path / "artifacts"
    original_upload_root = settings.app.upload_root
    original_artifact_root = settings.app.artifact_root
    settings.app.upload_root = str(upload_root)
    settings.app.artifact_root = str(artifact_root)

    app: FastAPI = create_app()
    app.dependency_overrides[get_db] = override_get_db
    client = TestClient(app)
    client.__enter__()
    try:
        yield Env(
            client=client,
            session_factory=session_factory,
            app=app,
            upload_root=upload_root,
            artifact_root=artifact_root,
        )
    finally:
        settings.app.upload_root = original_upload_root
        settings.app.artifact_root = original_artifact_root
        client.__exit__(None, None, None)
        app.dependency_overrides.clear()
        asyncio.run(engine.dispose())


# ===== 工具 =====


def _register(client: TestClient, *, username: str = USERNAME, email: str = EMAIL) -> None:
    resp = client.post(
        f"{API}/register",
        json={"username": username, "email": email, "password": PASSWORD},
    )
    assert resp.status_code == 201, resp.text


def _login(client: TestClient, *, account: str = USERNAME) -> str:
    resp = client.post(f"{API}/login", json={"account": account, "password": PASSWORD})
    assert resp.status_code == 200, resp.text
    return str(resp.json()["access_token"])


def _auth(token: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {token}"}


def _delete(env: Env, payload: dict[str, Any], *, token: str | None = None) -> Any:
    """httpx 的 ``delete`` 简写不接受 json 请求体，统一走 ``request``。"""
    headers = _auth(token) if token is not None else {}
    return env.client.request("DELETE", ACCOUNT_API, json=payload, headers=headers)


def _run(env: Env, coro_fn: Any) -> Any:
    async def runner() -> Any:
        async with env.session_factory() as session:
            await session.execute(text("PRAGMA foreign_keys=ON"))
            return await coro_fn(session)

    return env.client.portal.call(runner)


def _scalar(env: Env, sql: str, **params: Any) -> Any:
    rows = _run(env, lambda session: _fetch(session, sql, params))
    assert rows, f"期望至少一行：{sql}"
    return next(iter(rows[0].values()))


async def _fetch(session: Any, sql: str, params: dict[str, Any]) -> list[dict[str, Any]]:
    result = await session.execute(text(sql), params)
    return [dict(row) for row in result.mappings()]


def _user_id(env: Env, *, email: str = EMAIL) -> UUID:
    value = _scalar(env, "SELECT id FROM user WHERE email = :email", email=email)
    return UUID(str(value))


def _seed_user_data(env: Env, user_id: UUID) -> None:
    """造两条业务行（task + knowledge_doc + doc_chunk）代表级联链。"""

    async def run(session: Any) -> None:
        session.add(Task(user_id=user_id, title="注销测试任务", description="desc"))
        doc = KnowledgeDoc(
            user_id=user_id,
            title="注销测试文档",
            doc_type="pdf",
            file_path=f"{user_id}/paper.pdf",
        )
        session.add(doc)
        await session.flush()
        session.add(DocChunk(doc_id=doc.id, chunk_index=0, content="hello", char_count=5))
        await session.commit()

    _run(env, run)


def _touch_user_files(env: Env, user_id: UUID) -> None:
    uploads = env.upload_root / str(user_id)
    uploads.mkdir(parents=True, exist_ok=True)
    (uploads / "paper.pdf").write_bytes(b"%PDF-1.4 test")
    artifacts = env.artifact_root / str(user_id) / "task-1"
    artifacts.mkdir(parents=True, exist_ok=True)
    (artifacts / "review.md").write_text("# 产物", encoding="utf-8")
    templates = env.artifact_root.parent / "templates" / str(user_id)
    templates.mkdir(parents=True, exist_ok=True)
    (templates / "thesis.docx").write_bytes(b"PK\x03\x04")


# ===== 正常注销 =====


def test_delete_account_removes_rows_vectors_and_files(env: Env) -> None:
    _register(env.client)
    user_id = _user_id(env)
    token = _login(env.client)
    _seed_user_data(env, user_id)
    _touch_user_files(env, user_id)

    resp = _delete(env, {"confirm_username": USERNAME, "password": PASSWORD}, token=token)
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["message"] == "账号已注销，全部数据已删除"
    assert body["deleted_documents"] == 1
    assert body["deleted_files"] >= 3

    assert _scalar(env, "SELECT COUNT(*) FROM user WHERE id = :uid", uid=str(user_id)) == 0
    # 外键级联：任务、文档、分块全部随 user 行消失
    assert _scalar(env, "SELECT COUNT(*) FROM task WHERE user_id = :uid", uid=str(user_id)) == 0
    assert _scalar(env, "SELECT COUNT(*) FROM knowledge_doc") == 0
    assert _scalar(env, "SELECT COUNT(*) FROM doc_chunk") == 0
    # 审计保留、actor 置空（ON DELETE SET NULL）
    audit = _scalar(
        env,
        "SELECT COUNT(*) FROM audit_log WHERE action = 'account.delete' AND actor_id IS NULL",
    )
    assert audit == 1
    # 文件目录已删除
    assert not (env.upload_root / str(user_id)).exists()
    assert not (env.artifact_root / str(user_id)).exists()
    assert not (env.artifact_root.parent / "templates" / str(user_id)).exists()

    # 原 token 立即失效：鉴权每次查库，user 行已不存在
    assert env.client.get(f"{API}/me", headers=_auth(token)).status_code == 401


def test_delete_account_requires_matching_username(env: Env) -> None:
    _register(env.client)
    token = _login(env.client)

    resp = _delete(env, {"confirm_username": "someone-else", "password": PASSWORD}, token=token)
    assert resp.status_code == 422
    assert resp.json()["error_code"] == "VALIDATION_ERROR"
    # 零副作用（按 username 查：SQLite 的 Uuid 存储为 32 位 hex，与带连字符的 str 不同）
    assert _scalar(env, "SELECT COUNT(*) FROM user WHERE username = :name", name=USERNAME) == 1


def test_delete_account_requires_correct_optional_password(env: Env) -> None:
    """用户名确认是必需项；密码只是可选加强项，提供时必须正确（Issue #170「或」语义）。"""
    _register(env.client)
    token = _login(env.client)

    wrong = _delete(env, {"confirm_username": USERNAME, "password": "wrong-password"}, token=token)
    assert wrong.status_code == 422
    assert _scalar(env, "SELECT COUNT(*) FROM user WHERE username = :name", name=USERNAME) == 1

    # 不提供密码时，仅用户名确认即可完成注销（兼容随机密码的验证码/免密账号）。
    ok = _delete(env, {"confirm_username": USERNAME}, token=token)
    assert ok.status_code == 200, ok.text
    assert _scalar(env, "SELECT COUNT(*) FROM user WHERE username = :name", name=USERNAME) == 0


def test_delete_account_requires_login(env: Env) -> None:
    resp = _delete(env, {"confirm_username": USERNAME, "password": PASSWORD})
    assert resp.status_code == 401


def test_passwordless_account_can_delete_with_username_only(env: Env) -> None:
    """OAuth/免密账号没有 password_hash：仅用户名确认即可注销。"""
    user_id = UUID("bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb")

    async def create(session: Any) -> None:
        session.add(User(id=user_id, username="oauth-only", email="oauth@example.com"))
        await session.commit()

    _run(env, create)
    token = create_access_token(user_id)

    resp = _delete(env, {"confirm_username": "oauth-only"}, token=token)
    assert resp.status_code == 200, resp.text
    assert _scalar(env, "SELECT COUNT(*) FROM user WHERE username = :name", name="oauth-only") == 0


# ===== 服务层：向量 / 对象存储 / 索引清理 =====


class FakeVectorStore:
    def __init__(self) -> None:
        self.removed: list[str] = []

    def remove_doc(self, doc_id: str) -> int:
        self.removed.append(doc_id)
        return 3


class FakeIndexManager:
    def __init__(self) -> None:
        self.removed: list[str] = []

    def remove_document(self, doc_id: str) -> int:
        self.removed.append(doc_id)
        return 1


class FakeStorage:
    def __init__(self) -> None:
        self.deleted: list[tuple[UUID, str]] = []

    def delete(self, user_id: UUID, path: str) -> None:
        self.deleted.append((user_id, path))


def test_service_cleans_vectors_index_and_object_storage(env: Env) -> None:
    _register(env.client)
    user_id = _user_id(env)
    _seed_user_data(env, user_id)
    vector_store = FakeVectorStore()
    index_manager = FakeIndexManager()
    storage = FakeStorage()

    async def run(session: Any) -> Any:
        user = await session.get(User, user_id)
        assert user is not None
        return await delete_user_account(
            session,
            user,
            vector_store=vector_store,
            index_manager=index_manager,
            storage=storage,
        )

    stats = _run(env, run)
    assert stats.deleted_documents == 1
    assert stats.removed_vectors == 3
    assert len(vector_store.removed) == 1
    assert len(index_manager.removed) == 1
    assert storage.deleted == [(user_id, f"{user_id}/paper.pdf")]
    assert _scalar(env, "SELECT COUNT(*) FROM user WHERE username = :name", name=USERNAME) == 0
