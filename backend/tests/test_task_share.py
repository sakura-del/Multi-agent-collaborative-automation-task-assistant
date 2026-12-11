"""只读分享链接契约测试（Issue #172）。

覆盖：

- 所有者创建链接 → 匿名 GET 快照（标题/正文/参考文献，白名单字段）；
- 非所有者/匿名管理请求 → 404/401；不存在任务 → 404；
- 重复创建轮换旧链接（旧 token 立即失效）；
- 吊销后立即 404；
- 有效期：过期链接 404（将 expires_at 改到过去模拟）；非法 expires_days → 422；
- 活跃链接元信息与浏览计数；
- 任务删除时分享行随外键级联清理。

铁律：零真实外部依赖；临时文件 SQLite + 显式 ``PRAGMA foreign_keys=ON``。
"""

from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator, Iterator
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any
from uuid import UUID, uuid4

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import text
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

import app.db.models  # noqa: F401  确保全部 ORM 注册到 Base.metadata
from app.db.base import Base
from app.db.models.task import Task
from app.db.session import get_db

API = "/api/v1/auth"
TASKS_API = "/api/v1/tasks"
SHARE_API = "/api/v1/share"
USERNAME = "sharer"
EMAIL = "sharer@example.com"
PASSWORD = "password123"
OTHER_USERNAME = "other"
OTHER_EMAIL = "other@example.com"


@dataclass
class Env:
    client: TestClient
    session_factory: async_sessionmaker[Any]
    app: FastAPI


@pytest.fixture
def env(tmp_path: Path) -> Iterator[Env]:
    """真实应用（create_app）+ 临时 SQLite（每连接开 FK 级联）。"""
    from app.main import create_app

    db_path = (tmp_path / "share.db").as_posix()
    engine = create_async_engine(f"sqlite+aiosqlite:///{db_path}", connect_args={"timeout": 10})
    session_factory = async_sessionmaker(engine, expire_on_commit=False)
    init_engine = create_async_engine(
        f"sqlite+aiosqlite:///{db_path}", connect_args={"timeout": 10}
    )

    async def _create_schema() -> None:
        async with init_engine.begin() as connection:
            await connection.run_sync(Base.metadata.create_all)
        await init_engine.dispose()

    asyncio.run(_create_schema())

    async def override_get_db() -> AsyncIterator[Any]:
        async with session_factory() as session:
            await session.execute(text("PRAGMA foreign_keys=ON"))
            yield session

    app: FastAPI = create_app()
    app.dependency_overrides[get_db] = override_get_db
    client = TestClient(app)
    client.__enter__()
    try:
        yield Env(client=client, session_factory=session_factory, app=app)
    finally:
        client.__exit__(None, None, None)
        app.dependency_overrides.clear()
        asyncio.run(engine.dispose())


# ===== 工具 =====


def _register(client: TestClient, *, username: str, email: str) -> None:
    resp = client.post(
        f"{API}/register",
        json={"username": username, "email": email, "password": PASSWORD},
    )
    assert resp.status_code == 201, resp.text


def _login(client: TestClient, *, account: str) -> str:
    resp = client.post(f"{API}/login", json={"account": account, "password": PASSWORD})
    assert resp.status_code == 200, resp.text
    return str(resp.json()["access_token"])


def _auth(token: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {token}"}


def _run(env: Env, coro_fn: Any) -> Any:
    async def runner() -> Any:
        async with env.session_factory() as session:
            await session.execute(text("PRAGMA foreign_keys=ON"))
            return await coro_fn(session)

    return env.client.portal.call(runner)


def _user_id(env: Env, email: str) -> UUID:
    async def fetch(session: Any) -> UUID:
        result = await session.execute(
            text("SELECT id FROM user WHERE email = :email"), {"email": email}
        )
        return UUID(str(result.scalar_one()))

    return _run(env, fetch)


def _seed_task(env: Env, user_id: UUID, *, title: str = "分享测试任务") -> UUID:
    async def run(session: Any) -> UUID:
        task = Task(
            user_id=user_id,
            title=title,
            description="测试分享",
            final_output="# 综述正文\n\n这是[E1]引用。",
            review_report={
                "bibliography": [
                    {
                        "title": "A Study of Multi-Agent Systems",
                        "authors": ["张三", "李四"],
                        "year": 2024,
                        "venue": "J. Test",
                        "doi": "10.1234/test.2024",
                        "url": "https://example.org/paper",
                    }
                ]
            },
        )
        session.add(task)
        await session.flush()
        task_id = task.id
        await session.commit()
        return task_id

    return _run(env, run)


# ===== 创建与公开读取 =====


class TestShareLinkLifecycle:
    def test_create_and_read_public_snapshot(self, env: Env) -> None:
        _register(env.client, username=USERNAME, email=EMAIL)
        token = _login(env.client, account=USERNAME)
        user_id = _user_id(env, EMAIL)
        task_id = _seed_task(env, user_id)

        resp = env.client.post(f"{TASKS_API}/{task_id}/share", json={}, headers=_auth(token))
        assert resp.status_code == 201, resp.text
        payload = resp.json()
        assert payload["token"]
        assert payload["share_path"] == f"/share/{payload['token']}"
        assert payload["expires_at"] is None

        public = env.client.get(f"{SHARE_API}/{payload['token']}")
        assert public.status_code == 200, public.text
        snapshot = public.json()
        assert snapshot["title"] == "分享测试任务"
        assert "综述正文" in snapshot["final_output"]
        assert snapshot["references"][0]["title"] == "A Study of Multi-Agent Systems"
        assert snapshot["references"][0]["authors"] == ["张三", "李四"]
        # 白名单：不泄露私有字段
        assert "user_id" not in snapshot
        assert "config" not in snapshot

    def test_create_requires_authentication(self, env: Env) -> None:
        _register(env.client, username=USERNAME, email=EMAIL)
        user_id = _user_id(env, EMAIL)
        task_id = _seed_task(env, user_id)
        resp = env.client.post(f"{TASKS_API}/{task_id}/share", json={})
        assert resp.status_code in (401, 403), resp.text

    def test_non_owner_gets_404(self, env: Env) -> None:
        _register(env.client, username=USERNAME, email=EMAIL)
        _register(env.client, username=OTHER_USERNAME, email=OTHER_EMAIL)
        other_token = _login(env.client, account=OTHER_USERNAME)
        owner_id = _user_id(env, EMAIL)
        task_id = _seed_task(env, owner_id)
        resp = env.client.post(f"{TASKS_API}/{task_id}/share", json={}, headers=_auth(other_token))
        assert resp.status_code == 404, resp.text
        # 不存在任务同样 404
        missing = env.client.post(
            f"{TASKS_API}/{uuid4()}/share", json={}, headers=_auth(other_token)
        )
        assert missing.status_code == 404, missing.text

    def test_rotate_invalidates_old_token(self, env: Env) -> None:
        _register(env.client, username=USERNAME, email=EMAIL)
        token = _login(env.client, account=USERNAME)
        user_id = _user_id(env, EMAIL)
        task_id = _seed_task(env, user_id)

        first = env.client.post(
            f"{TASKS_API}/{task_id}/share", json={}, headers=_auth(token)
        ).json()["token"]
        second = env.client.post(
            f"{TASKS_API}/{task_id}/share", json={}, headers=_auth(token)
        ).json()["token"]
        assert first != second
        assert env.client.get(f"{SHARE_API}/{first}").status_code == 404
        assert env.client.get(f"{SHARE_API}/{second}").status_code == 200

    def test_revoke_makes_token_unreadable(self, env: Env) -> None:
        _register(env.client, username=USERNAME, email=EMAIL)
        token = _login(env.client, account=USERNAME)
        user_id = _user_id(env, EMAIL)
        task_id = _seed_task(env, user_id)
        share_token = env.client.post(
            f"{TASKS_API}/{task_id}/share", json={}, headers=_auth(token)
        ).json()["token"]

        revoked = env.client.delete(f"{TASKS_API}/{task_id}/share", headers=_auth(token))
        assert revoked.status_code == 204, revoked.text
        assert env.client.get(f"{SHARE_API}/{share_token}").status_code == 404
        # 幂等：再次吊销仍 204
        again = env.client.delete(f"{TASKS_API}/{task_id}/share", headers=_auth(token))
        assert again.status_code == 204

    def test_meta_reports_active_link_and_views(self, env: Env) -> None:
        _register(env.client, username=USERNAME, email=EMAIL)
        token = _login(env.client, account=USERNAME)
        user_id = _user_id(env, EMAIL)
        task_id = _seed_task(env, user_id)

        empty = env.client.get(f"{TASKS_API}/{task_id}/share", headers=_auth(token))
        assert empty.status_code == 200
        assert empty.json()["exists"] is False

        share_token = env.client.post(
            f"{TASKS_API}/{task_id}/share", json={"expires_days": 7}, headers=_auth(token)
        ).json()["token"]
        env.client.get(f"{SHARE_API}/{share_token}")

        meta = env.client.get(f"{TASKS_API}/{task_id}/share", headers=_auth(token))
        assert meta.status_code == 200
        data = meta.json()
        assert data["exists"] is True
        assert data["view_count"] == 1
        assert data["expires_at"] is not None


class TestShareLinkExpiry:
    def test_invalid_expires_days_rejected(self, env: Env) -> None:
        _register(env.client, username=USERNAME, email=EMAIL)
        token = _login(env.client, account=USERNAME)
        user_id = _user_id(env, EMAIL)
        task_id = _seed_task(env, user_id)
        for days in (0, -1, 366):
            resp = env.client.post(
                f"{TASKS_API}/{task_id}/share",
                json={"expires_days": days},
                headers=_auth(token),
            )
            assert resp.status_code == 422, (days, resp.text)

    def test_expired_token_returns_404(self, env: Env) -> None:
        _register(env.client, username=USERNAME, email=EMAIL)
        token = _login(env.client, account=USERNAME)
        user_id = _user_id(env, EMAIL)
        task_id = _seed_task(env, user_id)
        share_token = env.client.post(
            f"{TASKS_API}/{task_id}/share", json={}, headers=_auth(token)
        ).json()["token"]

        async def expire(session: Any) -> None:
            result = await session.execute(
                text("UPDATE task_share_link SET expires_at = :past " "WHERE revoked_at IS NULL"),
                {"past": datetime.now(UTC) - timedelta(days=1)},
            )
            assert result.rowcount == 1
            await session.commit()

        _run(env, expire)
        assert env.client.get(f"{SHARE_API}/{share_token}").status_code == 404

    def test_unknown_or_malformed_token_returns_404(self, env: Env) -> None:
        assert env.client.get(f"{SHARE_API}/not-a-real-token").status_code == 404
        assert env.client.get(f"{SHARE_API}/{'x' * 300}").status_code == 404


class TestShareLinkCascade:
    def test_deleting_task_removes_share_row(self, env: Env) -> None:
        _register(env.client, username=USERNAME, email=EMAIL)
        token = _login(env.client, account=USERNAME)
        user_id = _user_id(env, EMAIL)
        task_id = _seed_task(env, user_id)
        share_token = env.client.post(
            f"{TASKS_API}/{task_id}/share", json={}, headers=_auth(token)
        ).json()["token"]

        async def delete_task(session: Any) -> None:
            task = await session.get(Task, task_id)
            assert task is not None
            await session.delete(task)
            await session.commit()

        _run(env, delete_task)
        assert env.client.get(f"{SHARE_API}/{share_token}").status_code == 404

        async def count_rows(session: Any) -> int:
            result = await session.execute(text("SELECT COUNT(*) FROM task_share_link"))
            return int(result.scalar_one())

        assert _run(env, count_rows) == 0
